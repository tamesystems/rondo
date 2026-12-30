import { assert } from '@tamesystems/rondo-host'
import {
  lintBindingModeFootprint,
  type LintFinding,
  type OrchestrationBinding,
  type OrchestrationFootprint,
} from '@tamesystems/rondo-stacks/core'

import {
  deploymentScopeKey,
  effectsOf,
  extractEffectTouchpoints,
  foldEffects,
  type Effect,
  type EffectDependencyEdge,
  type EffectTouchpoint,
  type ExecutionRiskAssessment,
} from './effects.ts'
import {
  getStepKindSpec,
  walkOrchestrationSteps,
  type OrchestrationDocument,
  type OrchestrationStepNode,
} from './graph-ir.ts'
import type { StackOrchestrationUsage } from './impact.ts'
import type { StepKey } from './step-index.ts'
import {
  readStudioComponentTree,
  readStudioDependencies,
  type StudioReadClient,
  type StudioReadCoverage,
} from './studio-client.ts'
import {
  findComponentDescriptor,
  matchComponentByUdo,
  STUDIO_COMPONENTS,
  type StudioComponentId,
  type StudioUdoType,
  type UdoCatalogItem,
  type UdoDependencyRef,
  type UdoLifecycleState,
} from './udo-catalog.ts'

// Plain-English Narrative Explorer, JDE Object Footprint Extractor, Variable Data-Lineage Tracer,
// & Faceted Cross-UDO Catalog Search (`@tamesystems/rondo-orchestrator/core`).

export type { ExecutionRiskAssessment }
export type OrchestrationRiskProfile = ExecutionRiskAssessment['riskProfile']

/**
 * Full execution risk level including fail-closed `'unknown-unverified'` for unresolved, missing,
 * malformed, or cyclic dependency graphs. Legacy `OrchestrationRiskProfile` consumers map
 * `'unknown-unverified'` conservatively to `'mutates-jde'` so confirmation is never bypassed.
 */
export type ExecutionRiskLevel = ExecutionRiskAssessment['riskLevel']

type DeploymentView = Readonly<Record<string, unknown>>
export type ResolvedComponentLookup = ReadonlyMap<string, DeploymentView>

export interface ClassifyExecutionRiskOptions {
  readonly deploymentScope?: DeploymentGraphScope | undefined
  readonly resolvedComponents?: ResolvedComponentLookup | undefined
  readonly componentId?: StudioComponentId | undefined
}

export interface ResolveExecutionRiskAsyncOptions {
  readonly client: StudioReadClient
  readonly componentId?: StudioComponentId | undefined
  readonly initialResolved?: ResolvedComponentLookup | undefined
  readonly maxDepth?: number | undefined
}

export interface OrchestrationNarrativeSummary {
  readonly headline: string
  readonly riskProfile: OrchestrationRiskProfile
  readonly riskLevel: ExecutionRiskLevel
  readonly requiresConfirmation: boolean
  readonly riskReason: string
  readonly unresolvedRefs: readonly string[]
  readonly hasCycle: boolean
  readonly plainSteps: readonly string[]
  readonly blastRadius: string
}

export type JdeTouchpointKind =
  | 'table'
  | 'application'
  | 'view'
  | 'report'
  | 'connector'
  | 'bsfn'
  | 'workflow'
export type JdeTouchpointAccess = 'read' | 'write' | 'external'
/** `observed` comes from a structured metadata field, `inferred` only from text or a script. */
export type JdeTouchpointEvidence = 'observed' | 'inferred'

export interface JdeObjectTouchpoint {
  readonly objectId: string
  readonly kind: JdeTouchpointKind
  readonly access: JdeTouchpointAccess
  readonly evidence: JdeTouchpointEvidence
  readonly sources: readonly string[]
}

export interface VariableConsumerRef {
  readonly stepKey: StepKey
  readonly stepName: string
  readonly targetInput: string
  readonly sourceExpr: string
}

export interface VariableLineageEntry {
  readonly variableName: string
  readonly origin: 'input' | 'step'
  readonly consumers: readonly VariableConsumerRef[]
}

export type CatalogLifecycleFilter = 'all' | 'shared' | 'reserved' | 'draft'

export interface CatalogFilterCriteria {
  readonly search: string
  readonly lifecycle: CatalogLifecycleFilter
  readonly productCode: string
}

export interface FacetedCatalogResult {
  readonly items: readonly UdoCatalogItem[]
  readonly totalCount: number
  readonly productCodes: readonly string[]
  readonly lifecycleCounts: Readonly<Record<CatalogLifecycleFilter, number>>
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonEmptyString(val: unknown): string | undefined {
  if (typeof val !== 'string') {
    return undefined
  }
  const trimmed = val.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

export interface DeploymentGraphScope {
  readonly connectionOrigin: string
  readonly environment: string
  readonly udoType: StudioUdoType
  readonly omwObjectName: string
}

export interface DeploymentGraphNode {
  readonly scopeKey: string
  readonly udoType: StudioUdoType
  readonly omwObjectName: string
  readonly componentId?: StudioComponentId | undefined
  readonly effects: readonly Effect[]
  readonly edges: readonly EffectDependencyEdge[]
}

export interface DeploymentGraphSnapshot {
  readonly scope: DeploymentGraphScope
  readonly scopeKey: string
  readonly generation: number
  readonly nodes: ReadonlyMap<string, DeploymentGraphNode>
  readonly effects: readonly Effect[]
  readonly edges: readonly EffectDependencyEdge[]
  readonly risk: ExecutionRiskAssessment
  readonly touchpoints: readonly EffectTouchpoint[]
  readonly resolvedByScopeKey: ResolvedComponentLookup
}

type UdoRef = Pick<DeploymentGraphScope, 'udoType' | 'omwObjectName'>

function deploymentKeyFor(scope: Pick<DeploymentGraphScope, 'connectionOrigin' | 'environment'>) {
  return (ref: UdoRef) =>
    deploymentScopeKey(scope.connectionOrigin, scope.environment, ref.udoType, ref.omwObjectName)
}

function dependencyEdges(effects: readonly Effect[]): EffectDependencyEdge[] {
  return effects.flatMap((effect) =>
    effect.kind === 'dependency-edge' && effect.edge ? [effect.edge] : [],
  )
}

export function buildDeploymentGraphSnapshot(options: {
  readonly scope: DeploymentGraphScope
  readonly generation: number
  readonly rootView: DeploymentView
  readonly componentId?: StudioComponentId | undefined
  readonly label?: string | undefined
  // An explicit failure (null) blocks even an edge whose inline effects are known.
  readonly resolveNode: (
    scopeKey: string,
    edge: EffectDependencyEdge,
  ) => DeploymentView | undefined | null
}): DeploymentGraphSnapshot {
  const { scope, generation, resolveNode } = options
  const keyFor = deploymentKeyFor(scope)
  const scopeKey = keyFor(scope)
  const nodes = new Map<string, DeploymentGraphNode>()
  const resolvedByScopeKey = new Map<string, DeploymentView>()
  const activeStack = new Set<string>()
  const unresolvedRefs: string[] = []
  let hasCycle = false

  function visit(
    key: string,
    { udoType, omwObjectName }: DeploymentGraphScope | EffectDependencyEdge,
    view: DeploymentView,
    componentId: StudioComponentId | undefined,
    label = omwObjectName,
  ): void {
    const effects = effectsOf(componentId, componentView(view, componentId), label)
    const edges = dependencyEdges(effects)
    nodes.set(key, { scopeKey: key, udoType, omwObjectName, componentId, effects, edges })
    activeStack.add(key)
    for (const edge of edges) {
      const edgeScopeKey = keyFor(edge)
      if (activeStack.has(edgeScopeKey)) {
        hasCycle = true
      } else if (!nodes.has(edgeScopeKey)) {
        const child = resolveNode(edgeScopeKey, edge)
        if (child !== undefined && child !== null) {
          resolvedByScopeKey.set(edgeScopeKey, child)
          visit(edgeScopeKey, edge, child, edge.componentId)
        } else if (child === null || edge.requiresResolution) {
          unresolvedRefs.push(edge.omwObjectName)
        }
      }
    }
    activeStack.delete(key)
  }

  visit(scopeKey, scope, options.rootView, options.componentId, options.label)
  const ordered = [...nodes.values()]
  const effects = ordered.flatMap((node) => node.effects)
  return {
    scope: { ...scope },
    scopeKey,
    generation,
    nodes,
    effects,
    edges: ordered.flatMap((node) => node.edges),
    risk: foldEffects(effects, { hasCycle, unresolvedRefs }),
    touchpoints: extractEffectTouchpoints(effects),
    resolvedByScopeKey,
  }
}

// Studio adds empty step lists to standalone components. They must not mask flat service effects.
function componentView(view: DeploymentView, componentId?: StudioComponentId): DeploymentView {
  if (componentId === 'orchestration' || 'exceptionProcess' in view || 'errorHandler' in view) {
    return view
  }
  const { orchestrationSteps, steps, ...component } = view
  const list = orchestrationSteps ?? steps
  return Array.isArray(list) && list.length === 0 ? component : view
}

function isOrchestrationDoc(
  value: OrchestrationDocument | Readonly<Record<string, unknown>>,
): value is OrchestrationDocument {
  return (
    Array.isArray((value as OrchestrationDocument).steps) &&
    isPlainRecord((value as OrchestrationDocument).rawSnapshot) &&
    typeof (value as OrchestrationDocument).omwObjectName === 'string'
  )
}

function deploymentRoot(target: OrchestrationDocument | DeploymentView, omwObjectName: string) {
  const rootView = isOrchestrationDoc(target) ? target.rawSnapshot : target
  return { rootView, label: nonEmptyString(target.name) ?? omwObjectName }
}

/**
 * Fail-closed recursive dependency-graph risk classifier for orchestrations and Studio components.
 * Unresolved, missing, malformed, or cyclic references ALWAYS require confirmation.
 */
export function classifyExecutionRisk(
  target: OrchestrationDocument | Readonly<Record<string, unknown>>,
  options: ClassifyExecutionRiskOptions = {},
): ExecutionRiskAssessment {
  const { resolvedComponents, deploymentScope } = options
  const componentId =
    options.componentId ?? (deploymentScope?.udoType === 'ORCH' ? 'orchestration' : undefined)
  const omwObjectName = nonEmptyString(target.omwObjectName) ?? 'UNKNOWN_UDO'
  const udoType = componentId ? findComponentDescriptor(componentId).udoType : 'ORCH'
  return buildDeploymentGraphSnapshot({
    scope: deploymentScope ?? { connectionOrigin: '', environment: '', udoType, omwObjectName },
    generation: 0,
    ...deploymentRoot(target, omwObjectName),
    componentId,
    resolveNode: (key, edge) =>
      resolvedComponents?.get(key) ??
      (deploymentScope ? null : resolvedComponents?.get(edge.omwObjectName)),
  }).risk
}

function orchestrationFootprint(
  doc: OrchestrationDocument,
  resolvedComponents: ResolvedComponentLookup | undefined,
): OrchestrationFootprint {
  const { riskLevel } = classifyExecutionRisk(doc, { resolvedComponents })
  return riskLevel === 'mutates-jde' ? 'mutates' : riskLevel
}

/**
 * Footprints for `lintStackSpec`'s `orchestrationFootprints`, keyed by orchestration and OMW object
 * name. When two definitions claim one name, the footprint that is not read-only wins.
 */
export function buildOrchestrationFootprintMap(
  docs: readonly OrchestrationDocument[],
  resolvedComponents?: ResolvedComponentLookup,
): ReadonlyMap<string, OrchestrationFootprint> {
  const footprints = new Map<string, OrchestrationFootprint>()
  for (const doc of docs) {
    const footprint = orchestrationFootprint(doc, resolvedComponents)
    for (const name of [doc.name.trim(), doc.omwObjectName.trim()]) {
      const existing = footprints.get(name)
      if (existing === undefined || existing === 'read-only') {
        footprints.set(name, footprint)
      }
    }
  }
  return footprints
}

/** Checks one Stack binding's declared `mode` against the definition of the service it calls. */
export function checkDeclaredBindingMode(
  bindingKey: string,
  binding: OrchestrationBinding,
  doc: OrchestrationDocument,
  resolvedComponents?: ResolvedComponentLookup,
): LintFinding | undefined {
  const footprint = orchestrationFootprint(doc, resolvedComponents)
  return lintBindingModeFootprint(bindingKey, binding, footprint)
}

async function fetchDeploymentView(
  client: StudioReadClient,
  edge: EffectDependencyEdge,
): Promise<DeploymentView | undefined> {
  const single = await client.getSingleUdo(edge.udoType, edge.omwObjectName)
  // The offline client represents a missing UDO with an empty placeholder orchestration.
  if (
    client.mode === 'offline' &&
    single.lifecycle === 'unknown' &&
    Array.isArray(single.metaData.orchestrationSteps) &&
    single.metaData.orchestrationSteps.length === 0 &&
    Object.keys(single.rawEnvelope).length === 0
  ) {
    return undefined
  }
  return single.metaData
}

/** Fetch each scoped dependency at its shortest distance from the root. */
export async function resolveDeploymentGraphAsync(
  target: OrchestrationDocument | DeploymentView,
  options: ResolveExecutionRiskAsyncOptions & {
    readonly scope: DeploymentGraphScope
    readonly generation: number
  },
): Promise<DeploymentGraphSnapshot> {
  const { client, scope, generation, componentId, maxDepth = 10 } = options
  const { rootView, label } = deploymentRoot(target, scope.omwObjectName)
  const keyFor = deploymentKeyFor(scope)
  const rootKey = keyFor(scope)
  const initial = new Map(options.initialResolved)
  const resolved = new Map<string, DeploymentView | null>()
  let pending = dependencyEdges(effectsOf(componentId, componentView(rootView, componentId), label))

  for (let depth = 1; pending.length > 0 && depth <= maxDepth; depth++) {
    const next: EffectDependencyEdge[] = []
    for (const edge of pending) {
      const key = keyFor(edge)
      if (key === rootKey || resolved.has(key)) {
        continue
      }
      let view: DeploymentView | undefined
      try {
        view = initial.get(key) ?? (await fetchDeploymentView(client, edge))
      } catch {
        resolved.set(key, null)
        continue
      }
      if (!isPlainRecord(view) || Object.keys(view).length === 0) {
        resolved.set(key, null)
        continue
      }
      resolved.set(key, view)
      const child = componentView(view, edge.componentId)
      next.push(...dependencyEdges(effectsOf(edge.componentId, child, edge.omwObjectName)))
    }
    pending = next
  }

  return buildDeploymentGraphSnapshot({
    scope,
    generation,
    rootView,
    componentId,
    label,
    // Only reached entries qualify. Even a cached dependency can exceed the depth limit.
    resolveNode: (key) => resolved.get(key) ?? null,
  })
}

export async function resolveExecutionRiskAsync(
  doc: OrchestrationDocument,
  options: ResolveExecutionRiskAsyncOptions,
): Promise<ExecutionRiskAssessment> {
  const { client, componentId } = options
  const snapshot = await resolveDeploymentGraphAsync(doc, {
    ...options,
    scope: {
      connectionOrigin: client.endpoint ?? '',
      environment: client.environment ?? '',
      udoType: componentId ? findComponentDescriptor(componentId).udoType : 'ORCH',
      omwObjectName: doc.omwObjectName,
    },
    generation: 0,
  })
  return snapshot.risk
}

const STEP_PLAIN_LABELS: Readonly<Partial<Record<OrchestrationStepNode['type'], string>>> = {
  DataRequest: 'Query JDE data',
  FormRequest: 'Update JDE form',
  Rule: 'Evaluate business rule',
  Notification: 'Send alert/message',
  Message: 'Send alert/message',
  Connector: 'Call external system',
  Custom: 'Run custom script',
  LogicExtension: 'Run Logic Extension',
  Report: 'Submit UBE report',
  Orchestration: 'Call sub-orchestration',
}

function describeStepPlainly(step: OrchestrationStepNode): string {
  const ref = step.udoName ? ` (${step.udoName})` : ''
  const prefix = STEP_PLAIN_LABELS[step.type] ?? step.type
  return `${prefix}: ${step.name}${ref}`
}

function appendNarrativeSteps(
  steps: readonly OrchestrationStepNode[],
  indent: string,
  out: string[],
): void {
  for (const step of steps) {
    const iterNote = step.iterateOver ? ` (for each item in ${step.iterateOver})` : ''
    out.push(`${indent}${describeStepPlainly(step)}${iterNote}`)
    if (step.type === 'Rule') {
      if (step.trueActions.length > 0) {
        out.push(`${indent}  If TRUE:`)
        appendNarrativeSteps(step.trueActions, `${indent}    `, out)
      }
      if (step.falseActions.length > 0) {
        out.push(`${indent}  If FALSE:`)
        appendNarrativeSteps(step.falseActions, `${indent}    `, out)
      }
    }
  }
}

function pluralCount(count: number, singular: string, pluralForm = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : pluralForm}`
}

/** Produces an executive plain-English explanation of an orchestration for BAs and developers. */
export function summarizeOrchestrationNarrative(
  doc: OrchestrationDocument,
  dependencies: readonly UdoDependencyRef[] = [],
  usages: readonly StackOrchestrationUsage[] = [],
  componentId?: StudioComponentId,
  deployment?: DeploymentGraphSnapshot | ResolvedComponentLookup,
): OrchestrationNarrativeSummary {
  const assessment =
    deployment && 'risk' in deployment
      ? deployment.risk
      : classifyExecutionRisk(doc, { componentId, resolvedComponents: deployment })
  const plainSteps: string[] = []
  appendNarrativeSteps(doc.steps, '', plainSteps)
  let totalStepCount = 0
  let ruleCount = 0
  walkOrchestrationSteps(doc.steps, (s) => {
    totalStepCount += 1
    if (s.type === 'Rule') {
      ruleCount += 1
    }
  })

  const rulePhrase =
    ruleCount > 0 ? ` with ${pluralCount(ruleCount, 'decision branch', 'decision branches')}` : ''
  const headline =
    totalStepCount === 0
      ? `Component definition "${doc.name}" (${pluralCount(doc.inputs.length, 'input')}, ${pluralCount(doc.outputs.length, 'output')}).`
      : `Accepts ${pluralCount(doc.inputs.length, 'input')}, runs ${pluralCount(totalStepCount, 'step')}${rulePhrase}, and returns ${pluralCount(doc.outputs.length, 'output')}.`

  const depUsesCount = dependencies.filter((d) => d.direction === 'uses').length
  const blastRadius =
    usages.length === 0
      ? `Depends on ${pluralCount(depUsesCount, 'UDO')}. No workspace E1 Stacks currently bind to this orchestration.`
      : `Depends on ${pluralCount(depUsesCount, 'UDO')} and powers ${pluralCount(usages.length, 'workspace Stack app')}: ${usages.map((u) => u.stackTitle).join(', ')}.`

  return {
    headline,
    riskProfile: assessment.riskProfile,
    riskLevel: assessment.riskLevel,
    requiresConfirmation: assessment.requiresConfirmation,
    riskReason: assessment.riskReason,
    unresolvedRefs: assessment.unresolvedRefs,
    hasCycle: assessment.hasCycle,
    plainSteps,
    blastRadius,
  }
}

const JDE_TABLE_RE = /\b(F\d{4,6}[A-Z0-9]{0,2})\b/g
const JDE_APP_RE = /\b(P\d{4,6})(?:_W\d{4,6}[A-Z]?)?\b/g
const JDE_VIEW_RE = /\b(V\d{4,6}[A-Z]{0,2})\b/g
const JDE_REPORT_RE = /\b(R\d{4,6}[A-Z0-9]{0,2})\b/g
const JDE_BSFN_RE = /\b(B\d{2}[A-Z0-9]{1,2}\d{2,4}[A-Z]?)\b/g

interface MutableTouchpoint {
  readonly objectId: string
  readonly kind: JdeTouchpointKind
  access: JdeTouchpointAccess
  evidence: JdeTouchpointEvidence
  readonly sources: Set<string>
}

function recordTouchpoint(
  map: Map<string, MutableTouchpoint>,
  objectId: string,
  kind: JdeTouchpointKind,
  access: JdeTouchpointAccess,
  evidence: JdeTouchpointEvidence,
  sourceLabel: string,
): void {
  const key = `${kind}:${objectId}`
  const existing = map.get(key)
  if (existing !== undefined) {
    existing.sources.add(sourceLabel)
    if (evidence === 'observed') {
      existing.evidence = evidence
    }
    if (access === 'write' || (access === 'external' && existing.access === 'read')) {
      existing.access = access
    }
    return
  }
  map.set(key, {
    objectId,
    kind,
    access,
    evidence,
    sources: new Set([sourceLabel]),
  })
}

function scanTextForJdeObjects(
  text: string,
  defaultAccess: JdeTouchpointAccess,
  sourceLabel: string,
  map: Map<string, MutableTouchpoint>,
): void {
  for (const [kind, pattern] of [
    ['table', JDE_TABLE_RE],
    ['application', JDE_APP_RE],
    ['view', JDE_VIEW_RE],
    ['report', JDE_REPORT_RE],
    ['bsfn', JDE_BSFN_RE],
  ] as const) {
    for (const match of text.matchAll(pattern)) {
      if (match[1]) {
        recordTouchpoint(map, match[1], kind, defaultAccess, 'inferred', sourceLabel)
      }
    }
  }
}

/** Joins every string in a JSON value, so escapes such as `\n` cannot hide a name. */
function textInside(value: unknown): string {
  if (typeof value === 'string') {
    return value
  }
  return typeof value === 'object' && value !== null
    ? Object.values(value).map(textInside).join('\n')
    : ''
}

/** Infers the business functions named anywhere in a step or component, scripts included. */
function scanBodyForBusinessFunctions(
  body: unknown,
  access: JdeTouchpointAccess,
  sourceLabel: string,
  map: Map<string, MutableTouchpoint>,
): void {
  for (const [, objectId] of textInside(body).matchAll(JDE_BSFN_RE)) {
    if (objectId) {
      recordTouchpoint(map, objectId, 'bsfn', access, 'inferred', sourceLabel)
    }
  }
}

function recordEffects(
  effects: readonly Effect[],
  map: Map<string, MutableTouchpoint>,
): JdeTouchpointAccess {
  mergeTouchpoints(map, extractEffectTouchpoints(effects))
  return accessOf(effects)
}

function accessOf(effects: readonly Effect[]): JdeTouchpointAccess {
  if (effects.some((e) => e.kind === 'write-jde')) {
    return 'write'
  }
  return effects.some((e) => e.kind === 'external-io' || e.kind === 'notification')
    ? 'external'
    : 'read'
}

function mergeTouchpoints(
  map: Map<string, MutableTouchpoint>,
  points: readonly EffectTouchpoint[],
): void {
  for (const point of points) {
    for (const source of point.sources) {
      recordTouchpoint(map, point.objectId, point.kind, point.access, 'observed', source)
    }
  }
}

function dependencyBody(dep: UdoDependencyRef, resolved?: ResolvedComponentLookup): DeploymentView {
  return resolved?.get(dep.omwObjectName) ?? resolved?.get(dep.name) ?? {}
}

function dependencyEffects(dep: UdoDependencyRef, body: DeploymentView): readonly Effect[] {
  const family = matchComponentByUdo(dep.udoType, dep.udoSubtype)?.id
  return effectsOf(family, componentView(body, family), dep.name)
}

function recordStepTouchpoints(
  step: OrchestrationStepNode,
  map: Map<string, MutableTouchpoint>,
  dependencies: readonly UdoDependencyRef[],
  resolved?: ResolvedComponentLookup,
): readonly UdoDependencyRef[] {
  const ref = nonEmptyString(step.udoName) ?? nonEmptyString(step.extra.omwObjectName)
  const family = getStepKindSpec(step.type)?.componentId
  const raw = { ...step.extra, type: step.type, name: step.name, udoName: ref }
  const effects = [...effectsOf(family, raw, step.name)]
  const bodies: DeploymentView[] = [step.extra]
  // The step can reference a catalog name while the resolved metadata is keyed by OMW ID.
  const called = dependencies.filter(
    (dep) => dep.direction === 'uses' && (dep.name === ref || dep.omwObjectName === ref),
  )
  if (called.length === 0 && ref) {
    const component = resolved?.get(ref)
    if (component) {
      effects.push(...effectsOf(family, componentView(component, family), step.name))
      bodies.push(component)
    }
  }
  for (const dep of called) {
    const body = dependencyBody(dep, resolved)
    effects.push(...dependencyEffects(dep, body))
    bodies.push(body)
  }
  const access = recordEffects(effects, map)
  const stepText = [
    step.name,
    step.udoName ?? '',
    step.description ?? '',
    ...step.transformations.map((t) => `${t.target} ${t.source}`),
  ].join(' ')
  scanTextForJdeObjects(stepText, access, step.name, map)
  scanBodyForBusinessFunctions(bodies, access, step.name, map)
  for (const dep of called) {
    scanTextForJdeObjects(`${dep.name} ${dep.description ?? ''}`, access, dep.name, map)
  }
  return called
}

function sortedTouchpoints(
  map: ReadonlyMap<string, MutableTouchpoint>,
): readonly JdeObjectTouchpoint[] {
  return Array.from(map.values())
    .map((entry) => ({
      objectId: entry.objectId,
      kind: entry.kind,
      access: entry.access,
      evidence: entry.evidence,
      sources: Array.from(entry.sources),
    }))
    .sort((a, b) => a.kind.localeCompare(b.kind) || a.objectId.localeCompare(b.objectId))
}

/**
 * Extracts every JD Edwards Table (`F*`), Interactive Application (`P*`), Business View (`V*`),
 * Batch Report (`R*`), Business Function (`B*`), and external Connector touched by an orchestration
 * or UDO component.
 */
export function extractJdeFootprint(
  doc: OrchestrationDocument,
  dependencies: readonly UdoDependencyRef[] = [],
  deployment?: DeploymentGraphSnapshot | ResolvedComponentLookup,
): readonly JdeObjectTouchpoint[] {
  const map = new Map<string, MutableTouchpoint>()
  let resolvedComponents: ResolvedComponentLookup | undefined
  if (deployment && 'touchpoints' in deployment) {
    mergeTouchpoints(map, deployment.touchpoints)
    for (const [key, body] of deployment.resolvedByScopeKey) {
      const node = deployment.nodes.get(key)
      assert(node !== undefined, `Resolved component ${key} is not in its own graph`)
      scanBodyForBusinessFunctions(body, accessOf(node.effects), node.omwObjectName, map)
    }
  } else {
    resolvedComponents = deployment
  }
  const docText = `${doc.name} ${doc.description} ${JSON.stringify(doc.rawSnapshot)}`
  scanTextForJdeObjects(docText, 'read', doc.name, map)
  const rawUdoType = nonEmptyString(doc.rawSnapshot['udoType'])
  const rawUdoSubtype = nonEmptyString(doc.rawSnapshot['udoSubtype'])
  const rootFamily =
    (rawUdoType !== undefined ? matchComponentByUdo(rawUdoType, rawUdoSubtype)?.id : undefined) ??
    (doc.steps.length > 0 ? 'orchestration' : undefined)
  recordEffects(effectsOf(rootFamily, componentView(doc.rawSnapshot, rootFamily), doc.name), map)
  const remaining = new Set(dependencies)
  walkOrchestrationSteps(doc.steps, (step) => {
    for (const dep of recordStepTouchpoints(step, map, dependencies, resolvedComponents)) {
      remaining.delete(dep)
    }
  })
  for (const dep of remaining) {
    const body = dependencyBody(dep, resolvedComponents)
    const access = recordEffects(dependencyEffects(dep, body), map)
    scanBodyForBusinessFunctions(body, access, dep.name, map)
    scanTextForJdeObjects(`${dep.name} ${dep.description ?? ''}`, access, dep.name, map)
  }
  return sortedTouchpoints(map)
}

/** The JD Edwards objects one step names, in its own text or in the component it calls. */
export function extractStepFootprint(
  step: OrchestrationStepNode,
  dependencies: readonly UdoDependencyRef[],
  resolvedComponents?: ResolvedComponentLookup,
): readonly JdeObjectTouchpoint[] {
  const map = new Map<string, MutableTouchpoint>()
  recordStepTouchpoints(step, map, dependencies, resolvedComponents)
  return sortedTouchpoints(map)
}

/**
 * Traces data-flow lineage for every orchestration input and step output across transformations,
 * enabling interactive variable highlighting inside `<FlowCanvas />`.
 */
export function traceVariableLineage(
  doc: OrchestrationDocument,
  stepKeyOf: (step: OrchestrationStepNode) => StepKey | undefined,
): readonly VariableLineageEntry[] {
  const inputNames = new Set(doc.inputs.map((i) => i.name))
  const byVar = new Map<string, { origin: 'input' | 'step'; consumers: VariableConsumerRef[] }>()
  for (const input of doc.inputs) {
    byVar.set(input.name, { origin: 'input', consumers: [] })
  }

  walkOrchestrationSteps(doc.steps, (step) => {
    for (const tr of step.transformations) {
      const rootVar = tr.source.split('.')[0]?.trim() ?? ''
      if (rootVar === '') {
        continue
      }
      const stepKey = stepKeyOf(step)
      assert(stepKey !== undefined, `Step ${step.id} has no StepKey`)
      const existing = byVar.get(rootVar)
      const ref: VariableConsumerRef = {
        stepKey,
        stepName: step.name,
        targetInput: tr.target,
        sourceExpr: tr.source,
      }
      if (existing !== undefined) {
        existing.consumers.push(ref)
      } else {
        byVar.set(rootVar, {
          origin: inputNames.has(rootVar) ? 'input' : 'step',
          consumers: [ref],
        })
      }
    }
  })

  return Array.from(byVar.entries()).map(([variableName, entry]) => ({
    variableName,
    origin: entry.origin,
    consumers: entry.consumers,
  }))
}

function lifecycleBucket(lifecycle: UdoLifecycleState): CatalogLifecycleFilter {
  if (lifecycle === 'shared') {
    return 'shared'
  }
  if (lifecycle === 'reserved' || lifecycle === 'pendingApproval') {
    return 'reserved'
  }
  return 'draft'
}

function catalogText(item: UdoCatalogItem): string {
  return `${item.name} ${item.omwObjectName} ${item.description} ${item.category ?? ''} ${item.productCode} ${item.udoType} ${item.udoSubtype ?? ''}`.toLowerCase()
}

/** Faceted filtering over Studio UDO catalog items (search, lifecycle pill, and JDE product code). */
export function filterCatalogFaceted(
  items: readonly UdoCatalogItem[],
  criteria: CatalogFilterCriteria,
): FacetedCatalogResult {
  const query = criteria.search.trim().toLowerCase()
  const productSet = new Set<string>()
  const lifecycleCounts: Record<CatalogLifecycleFilter, number> = {
    all: 0,
    shared: 0,
    reserved: 0,
    draft: 0,
  }

  const textMatched = items.filter((item) => {
    if (item.productCode.trim() !== '') {
      productSet.add(item.productCode.trim())
    }
    if (query === '') {
      return true
    }
    return catalogText(item).includes(query)
  })

  for (const item of textMatched) {
    lifecycleCounts.all += 1
    lifecycleCounts[lifecycleBucket(item.lifecycle)] += 1
  }

  const filtered = textMatched.filter((item) => {
    if (criteria.lifecycle !== 'all' && lifecycleBucket(item.lifecycle) !== criteria.lifecycle) {
      return false
    }
    if (criteria.productCode !== 'all' && item.productCode.trim() !== criteria.productCode.trim()) {
      return false
    }
    return true
  })

  return {
    items: filtered,
    totalCount: items.length,
    productCodes: Array.from(productSet).sort(),
    lifecycleCounts,
  }
}

const CATALOG_FAMILIES = STUDIO_COMPONENTS.map((component) => component.id)

function clientKeyFor(client: StudioReadClient) {
  return deploymentKeyFor({ connectionOrigin: client.endpoint, environment: client.environment })
}

function isIncomplete({ status }: StudioReadCoverage): boolean {
  return status !== 'ok' && status !== 'empty'
}

function incompleteKeys<K>(reads: ReadonlyMap<K, StudioReadCoverage>): readonly K[] {
  return [...reads].filter(([, coverage]) => isIncomplete(coverage)).map(([key]) => key)
}

export interface StudioCatalogSearchResult {
  readonly items: readonly UdoCatalogItem[]
  readonly familyCoverage: ReadonlyMap<StudioComponentId, StudioReadCoverage>
  /** Families whose items may be missing because the read was denied, malformed or truncated. */
  readonly incompleteFamilies: readonly StudioComponentId[]
}

/** Searches Studio component families in parallel and reports how completely each was read. */
export async function searchAcrossStudioCatalogWithCoverage(
  client: StudioReadClient,
  rawQuery: string,
  families: readonly StudioComponentId[] = CATALOG_FAMILIES,
): Promise<StudioCatalogSearchResult> {
  const query = rawQuery.trim().toLowerCase()
  const keyFor = clientKeyFor(client)
  const reads = await Promise.all(
    families.map(async (family) => ({
      family,
      ...(await readStudioComponentTree(client, family)),
    })),
  )
  const byKey = new Map<string, UdoCatalogItem>()
  for (const item of reads.flatMap((read) => read.items)) {
    const key = keyFor(item)
    if (!byKey.has(key)) {
      byKey.set(key, item)
    }
  }
  const familyCoverage = new Map(reads.map((read) => [read.family, read.coverage]))
  return {
    items: [...byKey.values()].filter((item) => catalogText(item).includes(query)),
    familyCoverage,
    incompleteFamilies: incompleteKeys(familyCoverage),
  }
}

/** Searches across all Studio component families, for callers that do not report coverage. */
export async function searchAcrossStudioCatalog(
  client: StudioReadClient,
  rawQuery: string,
): Promise<readonly UdoCatalogItem[]> {
  return (await searchAcrossStudioCatalogWithCoverage(client, rawQuery)).items
}

export interface CatalogCaller extends UdoRef {
  readonly scopeKey: string
  readonly componentId?: StudioComponentId | undefined
  readonly name: string
}

export interface CatalogReverseDependencyIndex {
  /** Known callers of a UDO. The list may be partial while either `incomplete` list has entries. */
  readonly getCallersOf: (target: UdoRef) => readonly CatalogCaller[]
  readonly familyCoverage: StudioCatalogSearchResult['familyCoverage']
  readonly incompleteFamilies: StudioCatalogSearchResult['incompleteFamilies']
  /** Dependency reads by the deployment scope key of the UDO that was read. */
  readonly dependencyCoverage: ReadonlyMap<string, StudioReadCoverage>
  readonly incompleteDependencies: readonly string[]
}

const DEPENDENCY_READ_LIMIT = 8

/** Runs one read per item, a few at a time, so a large catalog does not flood the Studio server. */
async function readEach<T, R>(items: readonly T[], read: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = []
  const queue = items.entries()
  async function drain(): Promise<void> {
    for (const [index, item] of queue) {
      results[index] = await read(item)
    }
  }
  await Promise.all(Array.from({ length: DEPENDENCY_READ_LIMIT }, drain))
  return results
}

function dependencyTarget(dep: UdoDependencyRef): UdoRef | undefined {
  const type = dep.udoType.trim().toUpperCase()
  const udoType = STUDIO_COMPONENTS.find((component) => component.udoType === type)?.udoType
  return udoType && { udoType, omwObjectName: dep.omwObjectName }
}

function withUnknownTypes(coverage: StudioReadCoverage, count: number): StudioReadCoverage {
  if (count === 0) {
    return coverage
  }
  const skippedCount = coverage.skippedCount + count
  if (isIncomplete(coverage)) {
    return { ...coverage, skippedCount }
  }
  const diagnostic = 'Studio listed a dependency with an unknown component type.'
  return { ...coverage, status: 'malformed', skippedCount, diagnostic }
}

/** Reads every accessible UDO's dependencies and indexes who calls what across the catalog. */
export async function buildCatalogReverseDependencyIndex(
  client: StudioReadClient,
): Promise<CatalogReverseDependencyIndex> {
  const catalog = await searchAcrossStudioCatalogWithCoverage(client, '')
  const { items, familyCoverage, incompleteFamilies } = catalog
  const keyFor = clientKeyFor(client)
  const itemsByKey = new Map(items.map((item) => [keyFor(item), item]))
  const callers = new Map<string, Map<string, CatalogCaller>>()
  const dependencyCoverage = new Map<string, StudioReadCoverage>()
  const reads = await readEach(items, async (item) => ({
    item,
    read: await readStudioDependencies(client, item.udoType, item.omwObjectName),
  }))
  for (const { item, read } of reads) {
    let unknownTypes = 0
    for (const dep of read.items) {
      const other = dependencyTarget(dep)
      if (other === undefined) {
        unknownTypes += 1
        continue
      }
      const [caller, callee] = dep.direction === 'uses' ? [item, other] : [other, item]
      const scopeKey = keyFor(caller)
      const known = itemsByKey.get(scopeKey)
      const calleeKey = keyFor(callee)
      const found = callers.get(calleeKey) ?? new Map<string, CatalogCaller>()
      callers.set(calleeKey, found)
      found.set(scopeKey, {
        scopeKey,
        udoType: caller.udoType,
        omwObjectName: caller.omwObjectName,
        componentId: known?.componentId ?? matchComponentByUdo(dep.udoType, dep.udoSubtype)?.id,
        name: known?.name ?? dep.name,
      })
    }
    dependencyCoverage.set(keyFor(item), withUnknownTypes(read.coverage, unknownTypes))
  }
  return {
    getCallersOf: (target) => [...(callers.get(keyFor(target))?.values() ?? [])],
    familyCoverage,
    incompleteFamilies,
    dependencyCoverage,
    incompleteDependencies: incompleteKeys(dependencyCoverage),
  }
}
