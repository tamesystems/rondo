import { computeSourceFingerprint, parseOrchestrationMetadata } from '@tamesystems/jde-orchestrator'
import {
  readStudioDependencies,
  type StudioReadClient,
  type StudioReadCoverage,
  type StudioSingleUdoResponse,
  type StudioUdoType,
  type UdoDependencyRef,
} from '@tamesystems/jde-orchestrator/studio'

import {
  effectsOf,
  extractEffectTouchpoints,
  foldEffects,
  type Effect,
  type EffectDependencyEdge,
  type EffectTouchpoint,
  type ExecutionRiskAssessment,
} from './effects.ts'
import {
  buildCatalogReverseDependencyIndex,
  extractJdeFootprint,
  type CatalogCaller,
  type CatalogReverseDependencyIndex,
  type JdeObjectTouchpoint,
} from './explorer.ts'
import {
  buildImpactMap,
  formatImpactManualChecklistMarkdown,
  type ImpactMap,
} from './impact-map.ts'
import type { StepKey } from './step-index.ts'
import { matchComponentByUdo, type StudioComponentId } from './udo-catalog.ts'

// GC-12.1 & GC-12.2 (SOL-11): Unified `createUnderstandEngine` shared across Studio UI, CLI, and
// MCP with a 6-tag Epistemic Provenance Lattice, definition-derived reverse callers, single-UDO
// 403 permission isolation, and CAB-grade JSON/CSV/Markdown exports.

export type EvidenceStrength = 'ObservedWire' | 'DerivedCallGraph' | 'HeuristicText'

export type OpenClosureReason = 'OpaqueScript' | 'UnscannedExternal' | 'ReadDenied'

export type AnalysisCompleteness =
  | { readonly kind: 'closed' }
  | {
      readonly kind: 'open'
      readonly reasons: readonly OpenClosureReason[]
      readonly details: readonly string[]
    }

export interface EpistemicProvenance {
  readonly strength: EvidenceStrength
  readonly completeness: AnalysisCompleteness
}

export interface EpistemicClaim<T> {
  readonly value: T
  readonly provenance: EpistemicProvenance
  /** True ONLY when `provenance.completeness.kind === 'closed'` (fail-closed `must` gate). */
  readonly must: boolean
}

export const UNSCANNED_EXTERNAL_CALLER_CLASSES = [
  'CafeOne',
  'Form Extensions',
  'JDE Scheduler',
  'Published F55STACKS',
] as const

export type UnscannedExternalCallerClass = (typeof UNSCANNED_EXTERNAL_CALLER_CLASSES)[number]

export interface IsolatedUdoReadSuccess {
  readonly status: 'ok'
  readonly single: StudioSingleUdoResponse
}

export interface IsolatedUdoReadDenied {
  readonly status: 'read-denied'
  readonly udoType: StudioUdoType
  readonly omwObjectName: string
  readonly message: string
}

export interface IsolatedUdoReadError {
  readonly status: 'error'
  readonly udoType: StudioUdoType
  readonly omwObjectName: string
  readonly message: string
}

export type IsolatedUdoReadResult =
  | IsolatedUdoReadSuccess
  | IsolatedUdoReadDenied
  | IsolatedUdoReadError

export interface UnderstandTarget {
  readonly udoType: StudioUdoType
  readonly omwObjectName: string
}

export interface DefinitionDerivedCaller extends CatalogCaller {
  readonly evidence: EvidenceStrength
}

export interface UnderstandCallersResult {
  readonly target: UnderstandTarget
  readonly callers: readonly DefinitionDerivedCaller[]
  readonly unscannedExternalCallers: readonly UnscannedExternalCallerClass[]
  readonly incompleteFamilies: readonly string[]
  readonly incompleteDependencies: readonly string[]
  readonly provenance: EpistemicProvenance
  /** Always false unless external callers are explicitly certified closed. */
  readonly mustNoCallers: boolean
}

export interface UnderstandFootprintResult {
  readonly target: UnderstandTarget
  readonly name: string
  readonly environment?: string | undefined
  readonly fingerprint: string
  readonly footprint: readonly JdeObjectTouchpoint[]
  readonly effectTouchpoints: readonly EffectTouchpoint[]
  readonly risk: ExecutionRiskAssessment
  readonly mustReadOnly: boolean
  readonly readDeniedUdos: readonly string[]
  readonly opaqueScripts: readonly string[]
  readonly coverage: readonly StudioReadCoverage[]
  readonly provenance: EpistemicProvenance
}

export interface UnderstandImpactResult {
  readonly target: UnderstandTarget
  readonly name: string
  readonly environment?: string | undefined
  readonly fingerprint: string
  readonly map: ImpactMap | undefined
  readonly callers: readonly DefinitionDerivedCaller[]
  readonly unscannedExternalCallers: readonly UnscannedExternalCallerClass[]
  readonly risk: ExecutionRiskAssessment
  readonly mustReadOnly: boolean
  readonly readDeniedUdos: readonly string[]
  readonly coverage: readonly StudioReadCoverage[]
  readonly provenance: EpistemicProvenance
  readonly manualChecklistMarkdown: string
}

export interface UnderstandNarrativeResult {
  readonly target: UnderstandTarget
  readonly headline: string
  readonly summary: string
  readonly provenance: EpistemicProvenance
  readonly caveats: readonly string[]
}

export interface UnderstandEngineOptions {
  readonly environment?: string | undefined
  readonly maxDepth?: number | undefined
  readonly concurrency?: number | undefined
  /** Optional pre-loaded UDO snapshots used to derive definition-based reverse caller edges. */
  readonly knownDefinitions?: readonly StudioSingleUdoResponse[] | undefined
}

export interface UnderstandEngine {
  readUdoIsolated(target: UnderstandTarget): Promise<IsolatedUdoReadResult>
  scanReverseDependencyIndex(): Promise<CatalogReverseDependencyIndex>
  callers(target: UnderstandTarget): Promise<UnderstandCallersResult>
  footprint(target: UnderstandTarget): Promise<UnderstandFootprintResult>
  impact(
    target: UnderstandTarget,
    options?: { readonly focusStepId?: string | undefined },
  ): Promise<UnderstandImpactResult>
  narrative(target: UnderstandTarget): Promise<UnderstandNarrativeResult>
}

const HTTP_403_RE = /\b403\b|forbidden|access\s+denied|not\s+authorized|permission/i

function isPermissionDeniedError(caught: unknown): boolean {
  if (typeof caught === 'object' && caught !== null) {
    const rec = caught as Readonly<Record<string, unknown>>
    if (rec['status'] === 403 || rec['code'] === 'ENV_READ_DENIED') {
      return true
    }
  }
  const msg = caught instanceof Error ? caught.message : String(caught)
  return HTTP_403_RE.test(msg)
}

/**
 * Reads a single UDO while isolating HTTP 403 permission denials into a typed `read-denied`
 * result so denied siblings never poison an active selection or masquerade as absent.
 */
export async function loadUdoWithPermissionIsolation(
  client: StudioReadClient,
  target: UnderstandTarget,
): Promise<IsolatedUdoReadResult> {
  try {
    const single = await client.getSingleUdo(target.udoType, target.omwObjectName)
    return { status: 'ok', single }
  } catch (caught: unknown) {
    const message = caught instanceof Error ? caught.message : String(caught)
    if (isPermissionDeniedError(caught)) {
      return {
        status: 'read-denied',
        udoType: target.udoType,
        omwObjectName: target.omwObjectName,
        message,
      }
    }
    return {
      status: 'error',
      udoType: target.udoType,
      omwObjectName: target.omwObjectName,
      message,
    }
  }
}

export function buildEpistemicCompleteness(
  reasons: readonly OpenClosureReason[],
  details: readonly string[],
): AnalysisCompleteness {
  const uniqueReasons = [...new Set(reasons)]
  if (uniqueReasons.length === 0) {
    return { kind: 'closed' }
  }
  return {
    kind: 'open',
    reasons: uniqueReasons,
    details: [...new Set(details.filter((d) => d.trim() !== ''))],
  }
}

export function makeEpistemicClaim<T>(
  value: T,
  strength: EvidenceStrength,
  completeness: AnalysisCompleteness,
): EpistemicClaim<T> {
  return {
    value,
    provenance: { strength, completeness },
    must: completeness.kind === 'closed',
  }
}

function udoKey(udoType: string, omwObjectName: string): string {
  return `${udoType.trim().toUpperCase()}/${omwObjectName.trim()}`
}

/**
 * Extracts definition-derived reverse caller edges across any set of loaded UDO snapshots
 * (covering all 19 UDO families) using `effectsOf` dependency edges.
 */
export function buildDefinitionDerivedReverseIndex(
  definitions: readonly StudioSingleUdoResponse[],
): ReadonlyMap<string, readonly DefinitionDerivedCaller[]> {
  const reverse = new Map<string, Map<string, DefinitionDerivedCaller>>()
  for (const def of definitions) {
    const componentId = matchComponentByUdo(def.udoType, def.udoSubtype)?.id
    const effects = effectsOf(componentId, def.metaData, def.name)
    for (const eff of effects) {
      if (eff.kind !== 'dependency-edge' || eff.edge === undefined) {
        continue
      }
      const calleeKey = udoKey(eff.edge.udoType, eff.edge.omwObjectName)
      const callerKey = udoKey(def.udoType, def.omwObjectName)
      if (calleeKey === callerKey) {
        continue
      }
      let bucket = reverse.get(calleeKey)
      if (bucket === undefined) {
        bucket = new Map<string, DefinitionDerivedCaller>()
        reverse.set(calleeKey, bucket)
      }
      bucket.set(callerKey, {
        udoType: def.udoType as StudioUdoType,
        omwObjectName: def.omwObjectName,
        name: def.name,
        scopeKey: callerKey,
        evidence: 'DerivedCallGraph',
      })
    }
  }
  const out = new Map<string, readonly DefinitionDerivedCaller[]>()
  for (const [k, v] of reverse.entries()) {
    out.set(k, [...v.values()])
  }
  return out
}

function extractOpaqueScriptFindings(effects: readonly Effect[]): readonly string[] {
  const out: string[] = []
  for (const eff of effects) {
    const detailLower = eff.detail.toLowerCase()
    if (
      eff.kind === 'unverified' &&
      (detailLower.includes('groovy') ||
        detailLower.includes('script') ||
        detailLower.includes('custom'))
    ) {
      out.push(`${eff.label}: ${eff.detail}`)
    }
  }
  return [...new Set(out)]
}

interface ResolvedClosureState {
  readonly allEffects: Effect[]
  readonly resolvedComponents: Map<string, Readonly<Record<string, unknown>>>
  readonly readDeniedUdos: string[]
  readonly unresolvedRefs: string[]
  hasCycle: boolean
  readonly coverage: StudioReadCoverage[]
}

function enqueueInitialEdges(
  rootEffects: readonly Effect[],
  rootDeps: readonly UdoDependencyRef[],
  enqueueEdge: (edge: EffectDependencyEdge, depth: number) => void,
): void {
  for (const eff of rootEffects) {
    if (eff.kind === 'dependency-edge' && eff.edge !== undefined) {
      enqueueEdge(eff.edge, 1)
    }
  }
  for (const dep of rootDeps) {
    enqueueEdge(
      {
        udoType: dep.udoType as StudioUdoType,
        omwObjectName: dep.omwObjectName,
        reason: 'step',
        requiresResolution: true,
      },
      1,
    )
  }
}

async function resolveChildDependencies(options: {
  readonly client: StudioReadClient
  readonly root: StudioSingleUdoResponse
  readonly rootDeps: readonly UdoDependencyRef[]
  readonly maxDepth: number
}): Promise<ResolvedClosureState> {
  const { client, root, rootDeps, maxDepth } = options
  const rootComponentId = matchComponentByUdo(root.udoType, root.udoSubtype)?.id
  const rootEffects = [...effectsOf(rootComponentId, root.metaData, root.name)]
  const state: ResolvedClosureState = {
    allEffects: rootEffects,
    resolvedComponents: new Map<string, Readonly<Record<string, unknown>>>(),
    readDeniedUdos: [],
    unresolvedRefs: [],
    hasCycle: false,
    coverage: [],
  }
  const rootKey = udoKey(root.udoType, root.omwObjectName)
  const visited = new Set<string>([rootKey])
  const queue: { readonly edge: EffectDependencyEdge; readonly depth: number }[] = []

  const enqueueEdge = (edge: EffectDependencyEdge, depth: number) => {
    const key = udoKey(edge.udoType, edge.omwObjectName)
    if (visited.has(key)) {
      if (key === rootKey) {
        state.hasCycle = true
      }
      return
    }
    if (depth > maxDepth) {
      state.unresolvedRefs.push(`${key} (max depth reached)`)
      return
    }
    visited.add(key)
    queue.push({ edge, depth })
  }

  enqueueInitialEdges(rootEffects, rootDeps, enqueueEdge)

  while (queue.length > 0) {
    const next = queue.shift()
    if (next === undefined) {
      break
    }
    const key = udoKey(next.edge.udoType, next.edge.omwObjectName)
    const loaded = await loadUdoWithPermissionIsolation(client, {
      udoType: next.edge.udoType,
      omwObjectName: next.edge.omwObjectName,
    })
    if (loaded.status === 'read-denied') {
      state.readDeniedUdos.push(key)
      state.unresolvedRefs.push(`${key} (403 read denied)`)
      continue
    }
    if (loaded.status === 'error') {
      state.unresolvedRefs.push(`${key} (${loaded.message})`)
      continue
    }
    const child = loaded.single
    state.resolvedComponents.set(child.omwObjectName, child.metaData)
    const childComponentId: StudioComponentId | undefined =
      next.edge.componentId ?? matchComponentByUdo(child.udoType, child.udoSubtype)?.id
    const childEffects = effectsOf(childComponentId, child.metaData, child.name)
    state.allEffects.push(...childEffects)
    for (const eff of childEffects) {
      if (eff.kind === 'dependency-edge' && eff.edge !== undefined) {
        enqueueEdge(eff.edge, next.depth + 1)
      }
    }
  }
  return state
}

function evaluateFootprintProvenance(options: {
  readonly opaqueScripts: readonly string[]
  readonly readDeniedUdos: readonly string[]
  readonly risk: ExecutionRiskAssessment
  readonly depsDiagnostic: string
}): EpistemicProvenance {
  const reasons: OpenClosureReason[] = []
  const details: string[] = []
  if (options.opaqueScripts.length > 0) {
    reasons.push('OpaqueScript')
    details.push(...options.opaqueScripts)
  }
  if (options.readDeniedUdos.length > 0) {
    reasons.push('ReadDenied')
    details.push(...options.readDeniedUdos.map((id) => `Read denied on ${id}`))
  }
  if (options.depsDiagnostic !== '') {
    reasons.push('UnscannedExternal')
    details.push(options.depsDiagnostic)
  }
  if (options.risk.hasUnresolvedDependencies && reasons.length === 0) {
    reasons.push('OpaqueScript')
    details.push(...options.risk.unresolvedRefs, ...options.risk.findings)
  }
  const completeness = buildEpistemicCompleteness(reasons, details)
  return {
    strength: options.risk.hasUnresolvedDependencies ? 'DerivedCallGraph' : 'ObservedWire',
    completeness,
  }
}

async function computeCallersForTarget(
  client: StudioReadClient,
  derivedIndex: ReadonlyMap<string, readonly DefinitionDerivedCaller[]>,
  target: UnderstandTarget,
): Promise<UnderstandCallersResult> {
  const index = await buildCatalogReverseDependencyIndex(client)
  const observed = index.getCallersOf(target)
  const merged = new Map<string, DefinitionDerivedCaller>()
  for (const c of observed) {
    merged.set(udoKey(c.udoType, c.omwObjectName), { ...c, evidence: 'ObservedWire' })
  }
  for (const derived of derivedIndex.get(udoKey(target.udoType, target.omwObjectName)) ?? []) {
    const k = udoKey(derived.udoType, derived.omwObjectName)
    if (!merged.has(k)) {
      merged.set(k, derived)
    }
  }
  const reasons: OpenClosureReason[] = ['UnscannedExternal']
  const details: string[] = [
    `External caller classes not scanned by Studio API: ${UNSCANNED_EXTERNAL_CALLER_CLASSES.join(', ')}.`,
  ]
  if (index.incompleteFamilies.length > 0) {
    reasons.push('ReadDenied')
    details.push(`Incomplete families: ${index.incompleteFamilies.join(', ')}`)
  }
  if (index.incompleteDependencies.length > 0) {
    reasons.push('ReadDenied')
    details.push(`Incomplete dependency scans: ${index.incompleteDependencies.join(', ')}`)
  }
  return {
    target,
    callers: [...merged.values()],
    unscannedExternalCallers: [...UNSCANNED_EXTERNAL_CALLER_CLASSES],
    incompleteFamilies: index.incompleteFamilies,
    incompleteDependencies: index.incompleteDependencies,
    provenance: {
      strength: observed.length > 0 ? 'ObservedWire' : 'DerivedCallGraph',
      completeness: buildEpistemicCompleteness(reasons, details),
    },
    mustNoCallers: false,
  }
}

interface AnalyzedTargetBundle {
  readonly result: UnderstandFootprintResult
  readonly single?: StudioSingleUdoResponse | undefined
  readonly deps?: readonly UdoDependencyRef[] | undefined
  readonly closure?: ResolvedClosureState | undefined
}

async function computeFootprintBundle(
  client: StudioReadClient,
  target: UnderstandTarget,
  environment: string | undefined,
  maxDepth: number,
): Promise<AnalyzedTargetBundle> {
  const isolated = await loadUdoWithPermissionIsolation(client, target)
  if (isolated.status === 'read-denied') {
    const key = udoKey(target.udoType, target.omwObjectName)
    const risk = foldEffects([], { hasCycle: false, unresolvedRefs: [`${key} (403 read denied)`] })
    return {
      result: {
        target,
        name: target.omwObjectName,
        ...(environment !== undefined ? { environment } : {}),
        fingerprint: '',
        footprint: [],
        effectTouchpoints: [],
        risk,
        mustReadOnly: false,
        readDeniedUdos: [key],
        opaqueScripts: [],
        coverage: [],
        provenance: {
          strength: 'ObservedWire',
          completeness: buildEpistemicCompleteness(['ReadDenied'], [isolated.message]),
        },
      },
    }
  }
  if (isolated.status === 'error') {
    throw new Error(isolated.message)
  }
  const single = isolated.single
  const deps = await readStudioDependencies(client, target.udoType, target.omwObjectName)
  const closure = await resolveChildDependencies({
    client,
    root: single,
    rootDeps: deps.items,
    maxDepth,
  })
  const doc = parseOrchestrationMetadata(single.metaData, single)
  const jdeFootprint = extractJdeFootprint(doc, deps.items, closure.resolvedComponents)
  const effectTouchpoints = extractEffectTouchpoints(closure.allEffects)
  const risk = foldEffects(closure.allEffects, {
    hasCycle: closure.hasCycle,
    unresolvedRefs: closure.unresolvedRefs,
  })
  const opaqueScripts = extractOpaqueScriptFindings(closure.allEffects)
  const provenance = evaluateFootprintProvenance({
    opaqueScripts,
    readDeniedUdos: closure.readDeniedUdos,
    risk,
    depsDiagnostic: deps.coverage.diagnostic,
  })
  return {
    single,
    deps: deps.items,
    closure,
    result: {
      target,
      name: single.name,
      ...(environment !== undefined ? { environment } : {}),
      fingerprint: computeSourceFingerprint(single.metaData),
      footprint: jdeFootprint,
      effectTouchpoints,
      risk,
      mustReadOnly: risk.riskLevel === 'read-only' && provenance.completeness.kind === 'closed',
      readDeniedUdos: closure.readDeniedUdos,
      opaqueScripts,
      coverage: [deps.coverage, ...closure.coverage],
      provenance,
    },
  }
}

/**
 * Builds the single unified Understand engine shared across Studio UI, CLI, and MCP.
 */
export function createUnderstandEngine(
  client: StudioReadClient,
  options: UnderstandEngineOptions = {},
): UnderstandEngine {
  const maxDepth = options.maxDepth ?? 4
  const derivedIndex = buildDefinitionDerivedReverseIndex(options.knownDefinitions ?? [])

  const callers = (target: UnderstandTarget) =>
    computeCallersForTarget(client, derivedIndex, target)

  const footprint = async (target: UnderstandTarget) =>
    (await computeFootprintBundle(client, target, options.environment, maxDepth)).result

  async function impact(
    target: UnderstandTarget,
    impactOptions?: { readonly focusStepId?: string | undefined },
  ): Promise<UnderstandImpactResult> {
    const [bundle, callerRes] = await Promise.all([
      computeFootprintBundle(client, target, options.environment, maxDepth),
      callers(target),
    ])
    const fp = bundle.result
    if (bundle.single === undefined || bundle.closure === undefined) {
      return {
        target,
        name: fp.name,
        ...(fp.environment !== undefined ? { environment: fp.environment } : {}),
        fingerprint: '',
        map: undefined,
        callers: callerRes.callers,
        unscannedExternalCallers: callerRes.unscannedExternalCallers,
        risk: fp.risk,
        mustReadOnly: false,
        readDeniedUdos: fp.readDeniedUdos,
        coverage: fp.coverage,
        provenance: fp.provenance,
        manualChecklistMarkdown: `- [ ] **Read denied (403)** — Cannot inspect ${target.udoType}/${target.omwObjectName} with current JDE role.`,
      }
    }
    const doc = parseOrchestrationMetadata(bundle.single.metaData, bundle.single)
    const componentId = matchComponentByUdo(bundle.single.udoType, bundle.single.udoSubtype)?.id
    const map = buildImpactMap({
      doc,
      dependencies: bundle.deps ?? [],
      usages: [],
      componentId,
      resolvedComponents: bundle.closure.resolvedComponents,
      coverage: fp.coverage,
      stepKeyOf: (step) => step.id as StepKey,
      focusKey: impactOptions?.focusStepId as StepKey | undefined,
    })
    return {
      target,
      name: bundle.single.name,
      ...(fp.environment !== undefined ? { environment: fp.environment } : {}),
      fingerprint: fp.fingerprint,
      map,
      callers: callerRes.callers,
      unscannedExternalCallers: callerRes.unscannedExternalCallers,
      risk: fp.risk,
      mustReadOnly: fp.mustReadOnly,
      readDeniedUdos: fp.readDeniedUdos,
      coverage: fp.coverage,
      provenance: fp.provenance,
      manualChecklistMarkdown: map ? formatImpactManualChecklistMarkdown(map) : '',
    }
  }

  async function narrative(target: UnderstandTarget): Promise<UnderstandNarrativeResult> {
    const res = await impact(target)
    const caveats =
      res.provenance.completeness.kind === 'open' ? res.provenance.completeness.details : []
    const headline = `${res.name} (${target.udoType}/${target.omwObjectName}) — ${res.mustReadOnly ? 'verified read-only' : res.risk.riskLevel}`
    const summary = `Touches ${res.map?.objects.length ?? 0} JD Edwards object(s), has ${res.callers.length} known Studio caller(s), and ${res.map?.trailStops.length ?? 0} trail stop(s). Provenance: ${res.provenance.strength} (${res.provenance.completeness.kind}).`
    return { target, headline, summary, provenance: res.provenance, caveats }
  }

  return {
    readUdoIsolated: (target) => loadUdoWithPermissionIsolation(client, target),
    scanReverseDependencyIndex: () => buildCatalogReverseDependencyIndex(client),
    callers,
    footprint,
    impact,
    narrative,
  }
}

function escapeCsvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value
  return `"${safe.replaceAll('"', '""')}"`
}

function formatCabCsv(result: UnderstandImpactResult): string {
  const header = [
    'environment',
    'udoType',
    'omwObjectName',
    'fingerprint',
    'provenanceStrength',
    'completeness',
    'recordKind',
    'itemId',
    'detail',
  ].join(',')
  const base = [
    result.environment ?? 'unknown',
    result.target.udoType,
    result.target.omwObjectName,
    result.fingerprint,
    result.provenance.strength,
    result.provenance.completeness.kind,
  ]
  const rows: string[] = [header]
  for (const obj of result.map?.objects ?? []) {
    rows.push(
      [...base, 'object', `${obj.kind}:${obj.objectId}`, obj.access].map(escapeCsvCell).join(','),
    )
  }
  for (const caller of result.callers) {
    rows.push(
      [
        ...base,
        'caller',
        `${caller.udoType}/${caller.omwObjectName}`,
        `${caller.name} (${caller.evidence})`,
      ]
        .map(escapeCsvCell)
        .join(','),
    )
  }
  for (const stop of result.map?.trailStops ?? []) {
    rows.push(
      [...base, 'trail-stop', stop.reason ?? 'unresolved', stop.detail ?? stop.label]
        .map(escapeCsvCell)
        .join(','),
    )
  }
  return `${rows.join('\n')}\n`
}

/**
 * Exports a CAB-grade impact & provenance report in JSON, CSV, or Markdown carrying environment,
 * fingerprint, epistemic provenance, callers, unscanned external classes, objects, and trail stops.
 */
export function exportCabImpactReport(
  result: UnderstandImpactResult,
  format: 'json' | 'csv' | 'markdown',
): string {
  if (format === 'json') {
    return JSON.stringify(
      {
        schemaVersion: 1,
        environment: result.environment ?? 'unknown',
        target: result.target,
        name: result.name,
        fingerprint: result.fingerprint,
        riskLevel: result.risk.riskLevel,
        mustReadOnly: result.mustReadOnly,
        provenance: result.provenance,
        callers: result.callers,
        unscannedExternalCallers: result.unscannedExternalCallers,
        readDeniedUdos: result.readDeniedUdos,
        objects: result.map?.objects ?? [],
        trailStops: result.map?.trailStops ?? [],
      },
      null,
      2,
    )
  }
  if (format === 'csv') {
    return formatCabCsv(result)
  }
  const lines = [
    `# CAB Impact Report — ${result.name}`,
    '',
    `- **Environment:** ${result.environment ?? 'unknown'}`,
    `- **Target:** \`${result.target.udoType}/${result.target.omwObjectName}\``,
    `- **Fingerprint:** \`${result.fingerprint || 'unavailable'}\``,
    `- **Risk:** ${result.risk.riskLevel} (mustReadOnly=${result.mustReadOnly})`,
    `- **Provenance:** ${result.provenance.strength} · Completeness: ${result.provenance.completeness.kind}`,
    `- **Known Callers:** ${result.callers.length}`,
    `- **Unscanned External Caller Classes:** ${result.unscannedExternalCallers.join(', ')}`,
    '',
    result.manualChecklistMarkdown,
  ]
  return `${lines.join('\n')}\n`
}
