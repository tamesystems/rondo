import { diffComponentDocuments, parseComponentDocument } from './component-codecs.ts'
import { isPlainRecord } from './contract-sim.ts'
import { classifyFailureKind, isConfirmedNotFoundError } from './env-failure.ts'
import { getFamilySchema, type FamilyFieldSpec } from './family-schema.ts'
import {
  computeSourceFingerprint,
  diffOrchestrationDocuments,
  getStepKindSpec,
  parseOrchestrationMetadata,
  walkOrchestrationSteps,
  type OrchestrationDiffEntry,
  type OrchestrationStepNode,
} from './graph-ir.ts'
import {
  findComponentDescriptor,
  matchComponentByUdo,
  STUDIO_COMPONENTS,
  type StudioComponentId,
  type StudioReadCoverage,
  type StudioReadProvenance,
  type StudioUdoType,
  type UdoDependencyRef,
  type UdoLifecycleState,
} from './udo-catalog.ts'
import { applyWirePatches, diffWireTrees } from './wire-patch.ts'

// Multi-environment recursive UDO dependency-closure comparator & OMW Promotion Manifest builder
// (DV920 ↔ PY920 ↔ PD920). Pure offline structural port — accepts any StudioReadClient or
// in-memory snapshot source without requiring network or AIS runtime dependencies.

/**
 * Minimal UDO snapshot shape required for cross-environment diffing and promotion manifests.
 * Structurally compatible with `StudioSingleUdoResponse` from `@tamesystems/jde-orchestrator/studio`.
 *
 * @public
 */
export interface UdoSnapshotRecord {
  readonly omwObjectName: string
  readonly name: string
  readonly udoType: string
  readonly udoSubtype?: string | undefined
  readonly lifecycle: UdoLifecycleState
  readonly metaData: Readonly<Record<string, unknown>>
}

/**
 * Dependency evidence from Studio or an imported environment snapshot.
 * @public
 */
export interface EnvDependencyRead {
  readonly items: readonly UdoDependencyRef[]
  readonly coverage: Omit<StudioReadCoverage, 'provenance' | 'status'> & {
    readonly status: StudioReadCoverage['status'] | 'timeout'
    readonly provenance: StudioReadProvenance | 'snapshot'
  }
}

/**
 * Structural environment read source accepted by `compareEnvironmentClosure`.
 * Structurally compatible with `StudioReadClient` from `@tamesystems/jde-orchestrator/studio`.
 * For confirmed absence only, reject `getSingleUdo` with an Error carrying code `UDO_NOT_FOUND`
 * and the requested `udoType` and `omwObjectName`. All other failures block promotion.
 *
 * @public
 */
export interface EnvCompareSource {
  readonly environment: string
  getSingleUdo(udoType: StudioUdoType, omwObjectName: string): Promise<UdoSnapshotRecord>
  getDependenciesWithCoverage?(
    udoType: StudioUdoType,
    omwObjectName: string,
  ): Promise<EnvDependencyRead>
  getDependencies(
    udoType: StudioUdoType,
    omwObjectName: string,
  ): Promise<readonly UdoDependencyRef[]>
}

/**
 * Comparison status of a single UDO between source and target environments.
 *
 * @public
 */
export type EnvUdoDiffStatus =
  | 'identical'
  | 'modified'
  | 'missing_in_target'
  | 'missing_in_source'
  | 'unverified'

/** @public */
export type EnvUnresolvedCause =
  | 'denied'
  | 'timeout'
  | 'incomplete_closure'
  | 'identity_mismatch'
  | 'read_failed'

/** @public */
export interface EnvUnresolvedEvidence {
  readonly environment: string
  readonly udoType: string
  readonly omwObjectName: string
  readonly code: string
  readonly cause: EnvUnresolvedCause
}

/**
 * Promotion hazard detected during environment comparison (e.g., hardcoded DV hosts or unshared UDOs).
 *
 * @public
 */
export interface EnvDriftHazard {
  readonly severity: 'error' | 'warning'
  readonly code: string
  readonly udoName: string
  readonly message: string
}

/**
 * Diff result for a single UDO in a dependency-closure comparison.
 *
 * @public
 */
export interface EnvClosureDiffEntry {
  readonly omwObjectName: string
  readonly name: string
  readonly udoType: string
  readonly status: EnvUdoDiffStatus
  readonly sourceFingerprint?: string | undefined
  readonly targetFingerprint?: string | undefined
  readonly sourceLifecycle?: UdoLifecycleState | undefined
  readonly targetLifecycle?: UdoLifecycleState | undefined
  readonly fieldDiffs: readonly OrchestrationDiffEntry[]
  readonly targetRollbackSnapshot?: Readonly<Record<string, unknown>> | undefined
}

/**
 * Single promotion action entry in an `OmwPromotionManifest`.
 *
 * @public
 */
export interface OmwPromotionObject {
  readonly omwObjectName: string
  readonly name: string
  readonly udoType: string
  readonly action: 'create' | 'update' | 'skip'
}

/**
 * OMW promotion manifest with detached target metadata in `rollbackSnapshots`, keyed by `udoType:omwObjectName`.
 *
 * @public
 */
export interface OmwPromotionManifest {
  readonly status: 'ready' | 'withheld'
  readonly generatedAt: string
  readonly sourceEnv: string
  readonly targetEnv: string
  readonly rootOmwObjectName: string
  readonly rootName: string
  readonly totalObjects: number
  readonly objectsToPromote: readonly OmwPromotionObject[]
  readonly rollbackSnapshots: Readonly<Record<string, Readonly<Record<string, unknown>>>>
}

/** Identity of an endpoint of a supplied forward dependency. @public */
export interface EnvDependencyNode {
  readonly udoType: StudioUdoType
  readonly omwObjectName: string
}

/**
 * A verified source dependency. Complete coverage requires the same fingerprint on
 * every edge from this object and must account for all of its metadata references.
 * @public
 */
export type EnvSupplementalDependency = {
  readonly from: EnvDependencyNode
  readonly to: EnvDependencyNode
  readonly source: string
  readonly verifiedBy: string
  readonly verifiedAt: string
} & (
  | { readonly scope: 'edge'; readonly sourceFingerprint?: string | undefined }
  | { readonly scope: 'complete-forward'; readonly sourceFingerprint: string }
)

/**
 * Complete multi-environment comparison report produced by `compareEnvironmentClosure`.
 *
 * @public
 */
export interface EnvComparisonReport {
  readonly sourceEnv: string
  readonly targetEnv: string
  readonly rootOmwObjectName: string
  readonly entries: readonly EnvClosureDiffEntry[]
  /** Applied source edges, kept separate from Studio's dependency reads. */
  readonly supplementedEdges: readonly EnvSupplementalDependency[]
  readonly hazards: readonly EnvDriftHazard[]
  readonly unresolved: readonly EnvUnresolvedEvidence[]
  readonly truncated: boolean
  readonly truncationNotices: readonly string[]
  readonly readyToPromote: boolean
  readonly manifest: OmwPromotionManifest
}

/**
 * Options for `compareEnvironmentClosure`.
 *
 * @public
 */
export interface CompareEnvironmentClosureOptions {
  readonly sourceClient: EnvCompareSource
  readonly targetClient: EnvCompareSource
  readonly rootUdoType: StudioUdoType
  readonly rootOmwObjectName: string
  readonly maxDepth?: number | undefined
  /** Verified source edges. Only complete-forward evidence can replace missing source coverage. */
  readonly supplementalDependencies?: readonly EnvSupplementalDependency[] | undefined
  readonly generatedAt?: string | undefined
  /** When true, missing-in-target objects and unshared PD sources fail `readyToPromote` closed. */
  readonly strictReadiness?: boolean | undefined
}

const DV_HOST_RE = /\b(dv920|jdv920|localhost|127\.0\.0\.1|dev-ais|dev\.internal)\b/i

function scanHardcodedEnvHazards(
  source: UdoSnapshotRecord,
  targetEnv: string,
  hazards: EnvDriftHazard[],
): void {
  const isHigherEnv = /py|pd|prod|qa|ua/i.test(targetEnv)
  if (!isHigherEnv) {
    return
  }
  const serialized = JSON.stringify(source.metaData)
  const match = DV_HOST_RE.exec(serialized)
  if (match) {
    hazards.push({
      severity: 'error',
      code: 'ENV_HARDCODED_DV_REF',
      udoName: source.name,
      message: `Contains hardcoded development reference "${match[0]}" while promoting to ${targetEnv}.`,
    })
  }
  if (/pd|prod/i.test(targetEnv) && source.lifecycle !== 'shared') {
    hazards.push({
      severity: 'warning',
      code: 'ENV_UNSHARED_FOR_PROD',
      udoName: source.name,
      message: `UDO lifecycle is "${source.lifecycle}" in source; OMW promotion to ${targetEnv} typically requires Shared status.`,
    })
  }
}

type Identity = Pick<UdoSnapshotRecord, 'udoType' | 'omwObjectName'>

function objectKey(object: Identity): string {
  return `${object.udoType}:${object.omwObjectName}`
}

function nonblank(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

function dependencyNode(value: unknown): EnvDependencyNode {
  if (!isPlainRecord(value)) {
    throw new TypeError('Supply a dependency object with a type and an ID.')
  }
  const { udoType, omwObjectName } = value
  const component = STUDIO_COMPONENTS.find((entry) => entry.udoType === udoType)
  if (!component || !nonblank(omwObjectName)) {
    throw new TypeError('Supply a valid Studio object type and a nonblank object ID.')
  }
  return { udoType: component.udoType, omwObjectName }
}

const isoTimestamp =
  /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)$/

function verifiedTimestamp(value: unknown): value is string {
  if (!nonblank(value) || !isoTimestamp.test(value)) {
    return false
  }
  const day = value.slice(0, 10)
  return Number.isFinite(Date.parse(day)) && new Date(day).toISOString().startsWith(day)
}

function parseSupplement(value: unknown): EnvSupplementalDependency {
  if (!isPlainRecord(value)) {
    throw new TypeError('Supply a dependency with verification details.')
  }
  const { source, verifiedBy, verifiedAt, scope, sourceFingerprint } = value
  if (!nonblank(source) || !nonblank(verifiedBy) || !verifiedTimestamp(verifiedAt)) {
    throw new TypeError('Supply the dependency source, verifier and ISO verification timestamp.')
  }
  const edge = {
    from: dependencyNode(value.from),
    to: dependencyNode(value.to),
    source,
    verifiedBy,
    verifiedAt,
  }
  if (scope === 'edge' && sourceFingerprint === undefined) {
    return { ...edge, scope }
  }
  if ((scope !== 'edge' && scope !== 'complete-forward') || !nonblank(sourceFingerprint)) {
    throw new TypeError('Check the dependency scope and source fingerprint.')
  }
  return { ...edge, scope, sourceFingerprint }
}

type Supplements = Map<string, [EnvSupplementalDependency, ...EnvSupplementalDependency[]]>

function groupSupplements(values: unknown = []): Supplements {
  if (!Array.isArray(values)) {
    throw new TypeError('Supply supplemental dependencies as an array.')
  }
  const groups: Supplements = new Map()
  for (const value of values) {
    const edge = parseSupplement(value)
    const key = objectKey(edge.from)
    const group = groups.get(key)
    if (!group) {
      groups.set(key, [edge])
      continue
    }
    const [first] = group
    if (first.scope !== edge.scope || first.sourceFingerprint !== edge.sourceFingerprint) {
      throw new TypeError(
        `Use the same scope and source fingerprint for every dependency from ${key}.`,
      )
    }
    group.push(edge)
  }
  return groups
}

function reportUnreached(groups: Supplements, hazards: EnvDriftHazard[]): void {
  for (const [key, edges] of groups) {
    hazards.push({
      severity: 'warning',
      code: 'ENV_SUPPLEMENT_UNREACHED',
      udoName: edges[0].from.omwObjectName,
      message: `The source comparison did not reach ${key}. Check the supplied dependency list.`,
    })
  }
}

function sameIdentity(a: Identity, b: Identity): boolean {
  return a.udoType === b.udoType && a.omwObjectName === b.omwObjectName
}

// Studio records can carry additional promotable fields beyond the minimal snapshot.
const envelopeFields = ['name', 'description', 'productCode', 'category', 'udoSubtype'] as const
type Envelope = UdoSnapshotRecord &
  Partial<Record<(typeof envelopeFields)[number], string | undefined>>

function envelopeDiffs(source: Envelope, target: Envelope): OrchestrationDiffEntry[] {
  return envelopeFields
    .filter((field) => source[field] !== target[field])
    .map((field) => ({
      kind: 'changed',
      path: `envelope.${field}`,
      summary: `UDO ${field} changed`,
      before: target[field],
      after: source[field],
    }))
}

function fieldLabel(
  fields: readonly FamilyFieldSpec[],
  segments: readonly (string | number)[],
): string | undefined {
  for (const field of fields) {
    const path = field.paths.find((candidate) => candidate.every((key, i) => key === segments[i]))
    if (path) {
      const label = field.editorHint?.label ?? field.id
      const nested =
        field.items && typeof segments[path.length] === 'number'
          ? fieldLabel(field.items, segments.slice(path.length + 1))
          : undefined
      return nested ? `${label} › ${nested}` : label
    }
  }
  return undefined
}

/** A path nobody labelled, in plain words: `retryLimit[1].unit` reads as "Retry limit 2 unit". */
function plainPath(path: string): string {
  const words = path
    .replace(/\[(\d+)\]/g, (_, index) => ` ${Number(index) + 1}`)
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replaceAll('.', ' ')
    .toLowerCase()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

const QUOTED_SEG = /^\[("(?:[^"\\]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*")\](.*)$/s
function parseIdSegment(path: string): readonly [string, string] | undefined {
  const q = QUOTED_SEG.exec(path)
  if (q?.[1] !== undefined && Array.from(q[1], (c) => c.charCodeAt(0)).every((n) => n >= 32)) {
    return [JSON.parse(q[1]) as string, q[2] ?? '']
  }
  const b = /^\.?([^.[]+)(.*)$/s.exec(path)
  return b?.[1] !== undefined ? [b[1], b[2] ?? ''] : undefined
}

function matchStep(
  list: readonly OrchestrationStepNode[],
  token: string,
  prefix: string,
): OrchestrationStepNode | undefined {
  const exact = list.find((s) => s.id === token)
  const [, n] = exact ? [] : (/^step_(\d+)_*$/.exec(token) ?? [])
  const c = n ? list[Number(n) - 1] : undefined
  const base = `${prefix}_${n ?? ''}`
  return exact ?? (c?.id.startsWith(base) && /^_*$/.test(c.id.slice(base.length)) ? c : undefined)
}

type StepLists = readonly (readonly OrchestrationStepNode[])[]
function stepNameAt(
  stepLists: StepLists,
  path: string,
  prefix = 'step',
): readonly [string, string] | undefined {
  const seg = parseIdSegment(path)
  const matches = seg
    ? stepLists
        .map((l) => matchStep(l, seg[0], prefix))
        .filter((s): s is OrchestrationStepNode => s !== undefined)
    : []
  const [step] = matches
  if (!seg || !step) {
    return undefined
  }
  const field = seg[1].replace(/^\./, '')
  const [, branch, rest = ''] = /^(true|false)(?:\.|(?=\[))(.*)$/s.exec(field) ?? []
  if (!branch) {
    return [step.name, field]
  }
  const next = matches.map((m) => (branch === 'true' ? m.trueActions : m.falseActions))
  return stepNameAt(next, rest, `${step.id}_${branch === 'true' ? 'T' : 'F'}`)
}

const ROW_NOUNS: Readonly<Record<string, string>> = {
  inputs: 'Input',
  outputs: 'Output',
  inputsToOutputMappings: 'Output',
  variablesToOutputMappings: 'Output',
  systemValuesToOutputMappings: 'Output',
}

function stepLabel(rest: string, tail: string, lists: StepLists): string {
  const found = stepNameAt(lists, rest)
  const [, part] = /^(transformations|outputMappings)(?![^.[])/.exec(found?.[1] ?? '') ?? []
  const noun = part === 'transformations' ? ' input mapping' : ' output mapping'
  return `Step "${found?.[0] ?? parseIdSegment(rest)?.[0] ?? tail}"${part ? noun : ''}`
}

/** Names an orchestration change by what it is called, such as `Step "Post receipt"`. */
function orchestrationLabel(path: string, lists: StepLists): string {
  const seg = parseIdSegment(path)
  if (!seg) {
    return plainPath(path)
  }
  const [group, rest] = seg
  const tail = rest.replace(/^\./, '')
  if (group === 'steps') {
    return stepLabel(rest, tail, lists)
  }
  if (group === 'meta') {
    return `Orchestration ${tail}`
  }
  const noun = ROW_NOUNS[group]
  return noun ? `${noun} "${parseIdSegment(rest)?.[0] ?? tail}"` : plainPath(tail)
}

function displayValue(value: unknown): string | undefined {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return text?.length > 100 ? text.slice(0, 97) + '...' : text
}

type DiffWithRaw = readonly [OrchestrationDiffEntry, unknown, unknown]
const metaRaw = (rec: UdoSnapshotRecord, path: string, fallback: unknown): unknown => {
  const desc = 'shortDesc' in rec.metaData ? rec.metaData['shortDesc'] : rec.metaData['description']
  const byPath: Readonly<Record<string, unknown>> = {
    'meta.name': rec.metaData['name'],
    'meta.description': desc,
  }
  return Object.hasOwn(byPath, path) ? byPath[path] : fallback
}

function metadataDiffs(
  source: UdoSnapshotRecord,
  target: UdoSnapshotRecord,
): readonly DiffWithRaw[] {
  const family = matchComponentByUdo(source.udoType, source.udoSubtype)?.id
  if (family === 'orchestration') {
    const before = parseOrchestrationMetadata(target.metaData, target)
    const after = parseOrchestrationMetadata(source.metaData, source)
    return diffOrchestrationDocuments(before, after).map((diff) => {
      const lists =
        diff.kind === 'removed' ? [before.steps, after.steps] : [after.steps, before.steps]
      return [
        { ...diff, summary: `${orchestrationLabel(diff.path, lists)} ${diff.kind}` },
        metaRaw(target, diff.path, diff.before),
        metaRaw(source, diff.path, diff.after),
      ]
    })
  }

  const previous = matchComponentByUdo(target.udoType, target.udoSubtype)?.id
  const fields = family ? getFamilySchema(family).fields : []
  const componentDiffs =
    previous && family
      ? diffComponentDocuments(
          parseComponentDocument(previous, target.metaData, target.name),
          parseComponentDocument(family, source.metaData, source.name),
        )
      : []
  const diffs = componentDiffs.length
    ? componentDiffs
    : diffWireTrees(target.metaData, source.metaData)
  return diffs.map(({ kind, path, segments, before, after }) => [
    {
      kind,
      path,
      summary: `${fieldLabel(fields, segments) ?? plainPath(path)} ${kind}`,
      before: displayValue(before),
      after: displayValue(after),
    },
    before,
    after,
  ])
}

const BLOCKED_TARGET_LIFECYCLES: ReadonlySet<UdoLifecycleState> = new Set([
  'personal',
  'reserved',
  'pendingApproval',
])

function isScheduleInactive(meta: Readonly<Record<string, unknown>>): boolean {
  if (meta['active'] === false || meta['enabled'] === false || meta['autoStart'] === false) {
    return true
  }
  const status = typeof meta['status'] === 'string' ? meta['status'].trim().toLowerCase() : ''
  return (
    status === 'paused' || status === 'stopped' || status === 'inactive' || status === 'disabled'
  )
}

function scanTargetReadinessHazards(
  source: UdoSnapshotRecord,
  target: UdoSnapshotRecord,
  targetEnv: string,
  hazards: EnvDriftHazard[],
): void {
  const isHigherEnv = /py|pd|prod|qa|ua/i.test(targetEnv)
  if (isHigherEnv && BLOCKED_TARGET_LIFECYCLES.has(target.lifecycle)) {
    hazards.push({
      severity: 'error',
      code: 'ENV_TARGET_LIFECYCLE_BLOCKED',
      udoName: target.name,
      message: `${target.omwObjectName} has lifecycle "${target.lifecycle}" in ${targetEnv}; resolve or share it before promotion.`,
    })
  }
  if (
    target.udoType === 'SCHEDULE' &&
    isScheduleInactive(target.metaData) &&
    !isScheduleInactive(source.metaData)
  ) {
    hazards.push({
      severity: 'error',
      code: 'ENV_TARGET_SCHEDULE_INACTIVE',
      udoName: target.name,
      message: `Schedule ${target.omwObjectName} is inactive or disabled in ${targetEnv}.`,
    })
  }
}

/**
 * Synchronously compares a single source UDO snapshot against an optional target snapshot,
 * returning both the structural diff entry and any promotion hazards detected.
 *
 * @public
 */
export function compareUdoSnapshotPair(
  source: UdoSnapshotRecord,
  target: UdoSnapshotRecord | undefined,
  targetEnv: string,
): { readonly entry: EnvClosureDiffEntry; readonly hazards: readonly EnvDriftHazard[] } {
  const hazards: EnvDriftHazard[] = []
  const sourceFp = computeSourceFingerprint(source.metaData)
  scanHardcodedEnvHazards(source, targetEnv, hazards)

  if (!target) {
    hazards.push({
      severity: 'warning',
      code: 'ENV_MISSING_IN_TARGET',
      udoName: source.name,
      message: `${source.omwObjectName} does not exist in ${targetEnv} yet — include in OMW package.`,
    })
    return {
      entry: {
        omwObjectName: source.omwObjectName,
        name: source.name,
        udoType: source.udoType,
        status: 'missing_in_target',
        sourceFingerprint: sourceFp,
        sourceLifecycle: source.lifecycle,
        fieldDiffs: [
          {
            kind: 'added',
            path: source.omwObjectName,
            summary: `New UDO to create in ${targetEnv}`,
          },
        ],
      },
      hazards,
    }
  }

  if (!sameIdentity(source, target)) {
    throw new TypeError('The object type and ID must match for comparison.')
  }
  scanTargetReadinessHazards(source, target, targetEnv, hazards)

  const targetFp = computeSourceFingerprint(target.metaData)
  let fieldDiffs = envelopeDiffs(source, target)
  if (sourceFp !== targetFp) {
    const rawDiffs = metadataDiffs(source, target)
    if (rawDiffs.length > 0) {
      // The UDO record and its metadata usually carry the same name and description. A side the
      // metadata leaves out still repeats the record when the other side matches on the full value.
      const agrees = (mine: unknown, record?: string) => mine === undefined || mine === record
      const repeats = ([entry, rawBefore, rawAfter]: DiffWithRaw) =>
        fieldDiffs.some(
          (row) =>
            entry.path.replace(/^meta\./, '') === row.path.replace('envelope.', '') &&
            agrees(rawBefore, row.before) &&
            agrees(rawAfter, row.after),
        )
      fieldDiffs = fieldDiffs.concat(rawDiffs.filter((item) => !repeats(item)).map(([e]) => e))
    } else {
      fieldDiffs.push({
        kind: 'changed',
        path: source.omwObjectName,
        summary: `Metadata checksum changed (${targetFp.slice(0, 8)} → ${sourceFp.slice(0, 8)})`,
      })
    }
  }

  return {
    entry: {
      omwObjectName: source.omwObjectName,
      name: source.name,
      udoType: source.udoType,
      status: fieldDiffs.length ? 'modified' : 'identical',
      sourceFingerprint: sourceFp,
      targetFingerprint: targetFp,
      sourceLifecycle: source.lifecycle,
      targetLifecycle: target.lifecycle,
      fieldDiffs,
      targetRollbackSnapshot: applyWirePatches(target.metaData, []),
    },
    hazards,
  }
}

type ReadResult =
  | { status: 'found'; record: UdoSnapshotRecord }
  | { status: 'absent' }
  | { status: 'failed'; hazard: EnvDriftHazard }

function failure(node: Identity, code: string, message: string): EnvDriftHazard {
  return { severity: 'error', code, udoName: node.omwObjectName, message }
}

async function readUdo(client: EnvCompareSource, node: Identity): Promise<ReadResult> {
  try {
    const record = await client.getSingleUdo(node.udoType as StudioUdoType, node.omwObjectName)
    if (sameIdentity(record, node)) {
      return { status: 'found', record }
    }
    return {
      status: 'failed',
      hazard: failure(
        node,
        'ENV_IDENTITY_MISMATCH',
        `${client.environment} returned a different object for ${objectKey(node)}. Check the object type and ID.`,
      ),
    }
  } catch (error) {
    if (isConfirmedNotFoundError(error, node.udoType, node.omwObjectName)) {
      return { status: 'absent' }
    }
    return {
      status: 'failed',
      hazard: failure(
        node,
        `ENV_READ_${classifyFailureKind(error)}`,
        `Could not read ${objectKey(node)} in ${client.environment}. Check access and try again.`,
      ),
    }
  }
}

const MAX_NODES = 256
const MAX_EDGES = 4096

function comparisonDepth(requested: number | undefined): number {
  const maxDepth = requested ?? 4
  if (!Number.isSafeInteger(maxDepth) || maxDepth < 0) {
    throw new RangeError('Comparison depth must be a non-negative safe integer.')
  }
  return maxDepth
}

function limitReached(node: Identity, limit: 'dependency' | 'depth' | 'object'): EnvDriftHazard {
  return failure(
    node,
    'ENV_CLOSURE_LIMIT',
    `The comparison reached its ${limit} limit at ${objectKey(node)}. Check the remaining dependencies before promotion.`,
  )
}

interface Traversal {
  readonly maxDepth: number
  readonly nodes: Map<string, Identity>
  readonly hazards: EnvDriftHazard[]
  readonly unresolved: EnvUnresolvedEvidence[]
  readonly notices: string[]
  readonly supplementedEdges: EnvSupplementalDependency[]
  edges: number
}

const causes: Record<string, EnvUnresolvedCause> = {
  DENIED: 'denied',
  TIMEOUT: 'timeout',
  FAILED: 'read_failed',
  MISMATCH: 'identity_mismatch',
}

function unresolved(node: Identity, environment: string, code: string): EnvUnresolvedEvidence {
  const { udoType, omwObjectName } = node
  const cause = causes[code.slice(code.lastIndexOf('_') + 1)] ?? 'incomplete_closure'
  return { udoType, omwObjectName, environment, cause, code }
}

function reverseOnlyHazard(environment: string, node: Identity): EnvDriftHazard {
  return failure(
    node,
    'ENV_REVERSE_ONLY',
    `${environment} returned only callers for ${objectKey(node)}. Check which objects it uses before promotion.`,
  )
}

function hasReverseOnlyItems(
  items: readonly UdoDependencyRef[],
  direction: StudioReadCoverage['direction'],
): boolean {
  return direction !== 'both' && items.length > 0 && items.every((d) => d.direction !== 'uses')
}

type ClosureNode = Identity & { readonly udoSubtype?: string | undefined }

const LEAF_FAMILIES: ReadonlySet<StudioComponentId> = new Set([
  'form_request',
  'data_request',
  'rule',
  'report',
  'message',
  'connection',
  'cross_reference',
  'whitelist',
  'watchlist_request',
  'attachment_request',
])

function addForwardEdge(
  edges: UdoDependencyRef[],
  seen: Set<string>,
  omwObjectName: string | undefined,
  udoType: StudioUdoType,
  udoSubtype?: string,
  name?: string,
): void {
  const id = omwObjectName?.trim() ?? ''
  const key = `${udoType}:${id}`
  if (id === '' || seen.has(key)) {
    return
  }
  seen.add(key)
  edges.push({
    direction: 'uses',
    omwObjectName: id,
    name: name?.trim() || id,
    udoType,
    ...(udoSubtype ? { udoSubtype } : {}),
  })
}

const isEmptyLoop = (val: unknown, allowBool: boolean): boolean =>
  val === undefined ||
  val === null ||
  (allowBool && typeof val === 'boolean') ||
  (Array.isArray(val) && val.length === 0)

function optStr(meta: Readonly<Record<string, unknown>>, key: string): string | undefined {
  const raw = meta[key]
  if (raw === undefined || raw === null) {
    return ''
  }
  return typeof raw === 'string' ? raw.trim() : undefined
}

function mergeIds(a: string | undefined, b: string | undefined): string | undefined {
  if (a === undefined || b === undefined || (a !== '' && b !== '' && a !== b)) {
    return undefined
  }
  return a || b
}

function validSteps(rows: unknown): rows is unknown[] {
  return (
    Array.isArray(rows) &&
    rows.every(
      (row: unknown) =>
        isPlainRecord(row) &&
        isEmptyLoop(row.whileActions, false) &&
        isEmptyLoop(row.whileLoop, true) &&
        (row.udoName === undefined ||
          row.omwObjectName === undefined ||
          row.udoName === row.omwObjectName) &&
        (row.trueActions === undefined || validSteps(row.trueActions)) &&
        (row.falseActions === undefined || validSteps(row.falseActions)),
    )
  )
}

const HANDLER_ID_KEYS = new Set(['omwObjectName', 'udoName', 'name'])

function extractHandlerRecordId(val: Record<string, unknown>): string | undefined {
  const id = mergeIds(optStr(val, 'omwObjectName'), optStr(val, 'udoName'))
  const name = optStr(val, 'name')
  if (id === undefined || name === undefined) {
    return undefined
  }
  if (id || name) {
    return id || name
  }
  return Object.keys(val).some((k) => !HANDLER_ID_KEYS.has(k)) ? undefined : ''
}

function extractHandlerId(val: unknown): string | undefined {
  if (val === undefined || val === null) {
    return ''
  }
  if (typeof val === 'string') {
    return val.trim()
  }
  return isPlainRecord(val) ? extractHandlerRecordId(val) : undefined
}

function collectSingleRawStepHandler(
  row: Record<string, unknown>,
  edges: UdoDependencyRef[],
  seen: Set<string>,
): boolean {
  const handlerId = mergeIds(
    extractHandlerId(row.errorHandler),
    extractHandlerId(row.exceptionProcess),
  )
  const rawType = row.exceptionProcessType
  if (
    handlerId === undefined ||
    (rawType !== undefined && rawType !== null && typeof rawType !== 'string')
  ) {
    return false
  }
  const typeCode = typeof rawType === 'string' ? rawType.trim().toUpperCase() : ''
  if (handlerId === '') {
    return typeCode === '' || typeCode === 'NONE'
  }
  const comp = STUDIO_COMPONENTS.find((entry) => entry.udoType === typeCode)
  if (!comp) {
    return false
  }
  addForwardEdge(edges, seen, handlerId, comp.udoType)
  return true
}

function collectRawStepHandlers(
  rows: readonly unknown[],
  edges: UdoDependencyRef[],
  seen: Set<string>,
): boolean {
  return rows.every(
    (row) =>
      isPlainRecord(row) &&
      collectSingleRawStepHandler(row, edges, seen) &&
      (!Array.isArray(row.trueActions) || collectRawStepHandlers(row.trueActions, edges, seen)) &&
      (!Array.isArray(row.falseActions) || collectRawStepHandlers(row.falseActions, edges, seen)),
  )
}

function addScheduleEdge(
  meta: Readonly<Record<string, unknown>>,
  edges: UdoDependencyRef[],
  seen: Set<string>,
): boolean {
  const udo = optStr(meta, 'scheduleUDOName')
  const name = optStr(meta, 'scheduleName')
  if (udo === undefined || name === undefined || (udo === '' && name !== '')) {
    return false
  }
  addForwardEdge(edges, seen, udo, 'SCHEDULE')
  return true
}

const ALL_DEP_KEYS = [
  'orchestrationSteps',
  'steps',
  'lexDefinition',
  'statements',
  'serviceRequestSteps',
  'connectorRequest',
  'connectionKey',
  'connectionName',
  'endpointOMWObjectName',
  'orchestrationName',
  'scheduleUDOName',
  'scheduleName',
  'watchlistUDOName',
  'watchlistName',
  'watchlist',
  'watchlistRequest',
  'ruleUDOName',
  'ruleObjectName',
  'ruleName',
  'inputOrchestration',
  'workflowTasks',
  'tasks',
  'exceptionProcess',
  'errorHandler',
  'whileActions',
  'whileLoop',
] as const

const hasNonEmptyDep = (val: unknown): boolean =>
  val !== undefined &&
  val !== null &&
  val !== false &&
  !(typeof val === 'string' && val.trim() === '') &&
  !(Array.isArray(val) && val.length === 0) &&
  !(isPlainRecord(val) && Object.keys(val).length === 0)

function hasUnexpectedDeps(
  meta: Readonly<Record<string, unknown>>,
  allowed: ReadonlySet<string>,
): boolean {
  return ALL_DEP_KEYS.some((k) => !allowed.has(k) && hasNonEmptyDep(meta[k]))
}

const ORCH_ALLOWED = new Set([
  'orchestrationSteps',
  'steps',
  'scheduleUDOName',
  'scheduleName',
  'exceptionProcess',
  'errorHandler',
  'whileActions',
  'whileLoop',
])

function deriveOrchestrationForwardDeps(
  record: UdoSnapshotRecord,
): readonly UdoDependencyRef[] | undefined {
  const { orchestrationSteps, steps, whileActions, whileLoop } = record.metaData
  const raw =
    orchestrationSteps !== undefined && steps !== undefined
      ? undefined
      : (orchestrationSteps ?? steps)
  if (
    hasUnexpectedDeps(record.metaData, ORCH_ALLOWED) ||
    !validSteps(raw) ||
    !isEmptyLoop(whileActions, false) ||
    !isEmptyLoop(whileLoop, true)
  ) {
    return undefined
  }
  const doc = parseOrchestrationMetadata(record.metaData, record)
  const edges: UdoDependencyRef[] = []
  const seen = new Set<string>()
  let opaque = false
  walkOrchestrationSteps(doc.steps, (step) => {
    if (opaque || step.type === 'Pause') {
      return
    }
    const spec = getStepKindSpec(step.type)
    if (!spec?.componentId || !step.udoName?.trim()) {
      opaque = true
      return
    }
    const desc = findComponentDescriptor(spec.componentId)
    addForwardEdge(edges, seen, step.udoName, desc.udoType, desc.udoSubtype, step.name)
  })
  if (
    opaque ||
    !collectSingleRawStepHandler(record.metaData, edges, seen) ||
    !collectRawStepHandlers(raw, edges, seen) ||
    !addScheduleEdge(record.metaData, edges, seen)
  ) {
    return undefined
  }
  return edges
}

function readOptionalMetaString(
  meta: Readonly<Record<string, unknown>>,
  keys: readonly string[],
): string | undefined {
  for (const key of keys) {
    if (typeof meta[key] === 'string' && meta[key].trim() !== '') {
      return meta[key]
    }
  }
  return undefined
}

const WORKFLOW_ALLOWED = new Set(['workflowTasks', 'tasks'])

function deriveWorkflowForwardDeps(
  meta: Readonly<Record<string, unknown>>,
): readonly UdoDependencyRef[] | undefined {
  const { workflowTasks, tasks } = meta
  const rawTasks =
    workflowTasks !== undefined && tasks !== undefined ? undefined : (workflowTasks ?? tasks)
  if (hasUnexpectedDeps(meta, WORKFLOW_ALLOWED) || !Array.isArray(rawTasks)) {
    return undefined
  }
  const edges: UdoDependencyRef[] = []
  const seen = new Set<string>()
  for (const task of rawTasks) {
    const orch = isPlainRecord(task) && readOptionalMetaString(task, ['orchestrationName'])
    if (!orch) {
      return undefined
    }
    addForwardEdge(edges, seen, orch, 'ORCH')
  }
  return edges
}

const EXTERNAL_CONNECTOR_TYPES = new Set(['rest', 'ftp', 'database', 'openApi'])
const CONN_REQ_ALLOWED = new Set([
  'connectionName',
  'connectionKey',
  'endpointOMWObjectName',
  'orchestrationName',
])
const CONN_STEP_ALLOWED = new Set([...CONN_REQ_ALLOWED, 'connectorRequest'])
const CONN_ALLOWED = new Set([...CONN_STEP_ALLOWED, 'serviceRequestSteps'])
const NTF_ALLOWED = new Set([
  'scheduleUDOName',
  'scheduleName',
  'watchlistUDOName',
  'watchlistName',
  'watchlist',
  'watchlistRequest',
  'ruleUDOName',
  'ruleObjectName',
  'ruleName',
  'inputOrchestration',
])
const SCHEDULE_ALLOWED = new Set(['orchestrationName'])
const SREQ_LEAF_FAMILIES: ReadonlySet<StudioComponentId> = new Set([
  'form_request',
  'data_request',
  'report',
  'message',
  'watchlist_request',
  'attachment_request',
])
const EMPTY_ALLOWED: ReadonlySet<string> = new Set()
const WL_STEP_ALLOWED = new Set(['watchlistRequest', 'watchlistName'])

function addConnectorRequestBlock(
  owner: Readonly<Record<string, unknown>>,
  blocks: Readonly<Record<string, unknown>>[],
): boolean {
  if (!hasNonEmptyDep(owner.connectorRequest)) {
    return true
  }
  if (
    !isPlainRecord(owner.connectorRequest) ||
    hasUnexpectedDeps(owner.connectorRequest, CONN_REQ_ALLOWED)
  ) {
    return false
  }
  blocks.push(owner.connectorRequest)
  return true
}

function collectConnectorBlocks(
  meta: Readonly<Record<string, unknown>>,
): readonly Readonly<Record<string, unknown>>[] | undefined {
  const blocks: Readonly<Record<string, unknown>>[] = [meta]
  if (hasUnexpectedDeps(meta, CONN_ALLOWED) || !addConnectorRequestBlock(meta, blocks)) {
    return undefined
  }
  if (!hasNonEmptyDep(meta.serviceRequestSteps)) {
    return blocks
  }
  const srSteps = meta.serviceRequestSteps
  if (!Array.isArray(srSteps) || srSteps.length > 1 || !isPlainRecord(srSteps[0])) {
    return undefined
  }
  const row = srSteps[0]
  if (hasUnexpectedDeps(row, CONN_STEP_ALLOWED)) {
    return undefined
  }
  blocks.push(row)
  return addConnectorRequestBlock(row, blocks) ? blocks : undefined
}

function mergeBlockIds(
  blocks: readonly Readonly<Record<string, unknown>>[],
  keys: readonly string[],
  initial: string,
): string | undefined {
  let acc: string | undefined = initial
  for (const block of blocks) {
    for (const key of keys) {
      acc = mergeIds(acc, optStr(block, key))
    }
  }
  return acc
}

const CONNECTOR_TYPE_KEYS = ['connectorType', 'connectionType', 'endpointType'] as const

function normalizeConnectorKind(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed === '') {
    return ''
  }
  if (/^(?:orch|orchestration|local|notification)$/i.test(trimmed)) {
    return 'orchestration'
  }
  if (/^(?:s?ftp|ftps)$/i.test(trimmed)) {
    return 'ftp'
  }
  if (/^(?:db|data|database)$/i.test(trimmed)) {
    return 'database'
  }
  if (/^(?:openapi|swagger)$/i.test(trimmed)) {
    return 'openApi'
  }
  return /^rest$/i.test(trimmed) ? 'rest' : trimmed.toLowerCase()
}

function resolveConnectorType(
  blocks: readonly Readonly<Record<string, unknown>>[],
  docType: string | undefined,
): string | undefined {
  let acc: string | undefined = docType ? normalizeConnectorKind(docType) : ''
  for (const block of blocks) {
    for (const key of CONNECTOR_TYPE_KEYS) {
      const raw = optStr(block, key)
      if (raw === undefined) {
        return undefined
      }
      acc = mergeIds(acc, normalizeConnectorKind(raw))
    }
  }
  return acc
}

function deriveConnectorForwardDeps(
  doc: Extract<ReturnType<typeof parseComponentDocument>, { kind: 'connector' }>,
  meta: Readonly<Record<string, unknown>>,
): readonly UdoDependencyRef[] | undefined {
  const blocks = collectConnectorBlocks(meta)
  if (!blocks) {
    return undefined
  }
  const connId = mergeBlockIds(
    blocks,
    ['connectionName', 'connectionKey'],
    doc.connectionName.trim(),
  )
  const targetOrch = mergeBlockIds(
    blocks,
    ['endpointOMWObjectName', 'orchestrationName'],
    doc.endpointOMWObjectName?.trim() ?? '',
  )
  const resolvedType = resolveConnectorType(blocks, doc.connectorType)
  if (!connId || targetOrch === undefined || resolvedType === undefined) {
    return undefined
  }
  const hasEndpoint =
    doc.endpointPath.trim() !== '' ||
    blocks.some((b) => ['endpoint', 'endpointPath', 'uri'].some((k) => hasNonEmptyDep(b[k])))
  const externalOk = EXTERNAL_CONNECTOR_TYPES.has(resolvedType) || !hasEndpoint
  const modeOk =
    resolvedType === 'orchestration' ? targetOrch !== '' : targetOrch === '' && externalOk
  if (!modeOk) {
    return undefined
  }
  const edges: UdoDependencyRef[] = []
  const seen = new Set<string>()
  addForwardEdge(edges, seen, connId, 'CONNECTIONS', 'CONNECTION')
  addForwardEdge(edges, seen, targetOrch, 'ORCH')
  return edges
}

function deriveNotificationForwardDeps(
  meta: Readonly<Record<string, unknown>>,
): readonly UdoDependencyRef[] | undefined {
  if (hasUnexpectedDeps(meta, NTF_ALLOWED)) {
    return undefined
  }
  const edges: UdoDependencyRef[] = []
  const seen = new Set<string>()
  const [wlUdo, wlName, wl, r1, r2, rName, orch] = [
    'watchlistUDOName',
    'watchlistName',
    'watchlist',
    'ruleUDOName',
    'ruleObjectName',
    'ruleName',
    'inputOrchestration',
  ].map((k) => optStr(meta, k))
  const wlReq = extractHandlerId(meta.watchlistRequest)
  const ruleId = mergeIds(r1, r2)
  if (
    !addScheduleEdge(meta, edges, seen) ||
    [wlUdo, wlName, wl, wlReq, ruleId, rName, orch].includes(undefined) ||
    (!ruleId && rName !== '')
  ) {
    return undefined
  }
  for (const id of [wlUdo || wlName, wl, wlReq]) {
    addForwardEdge(edges, seen, id, 'SREQ', 'WATCHLIST_REQUEST')
  }
  addForwardEdge(edges, seen, ruleId, 'RULE')
  addForwardEdge(edges, seen, orch, 'ORCH')
  return edges
}

function isOwnWatchlistPayload(record: UdoSnapshotRecord, raw: unknown): boolean {
  if (raw === undefined || raw === null) {
    return true
  }
  if (!isPlainRecord(raw)) {
    return false
  }
  const omw = optStr(raw, 'omwObjectName')
  const name = optStr(raw, 'name')
  return (
    omw !== undefined &&
    name !== undefined &&
    (omw === '' || omw === record.omwObjectName) &&
    (name === '' || name === record.name || name === record.omwObjectName)
  )
}

function deriveLeafForwardDeps(
  record: UdoSnapshotRecord,
  family: StudioComponentId,
): readonly UdoDependencyRef[] | undefined {
  const isSreq = SREQ_LEAF_FAMILIES.has(family)
  const isWl = family === 'watchlist_request'
  const rootAllowed = new Set<string>([
    ...(isSreq ? ['serviceRequestSteps'] : []),
    ...(isWl ? ['watchlistRequest', 'watchlistName'] : []),
    ...(family === 'connection' ? ['connectionName'] : []),
  ])
  if (
    hasUnexpectedDeps(record.metaData, rootAllowed) ||
    (isWl && !isOwnWatchlistPayload(record, record.metaData.watchlistRequest))
  ) {
    return undefined
  }
  if (!isSreq || !hasNonEmptyDep(record.metaData.serviceRequestSteps)) {
    return []
  }
  const srSteps = record.metaData.serviceRequestSteps
  const rowAllowed = isWl ? WL_STEP_ALLOWED : EMPTY_ALLOWED
  const valid =
    Array.isArray(srSteps) &&
    srSteps.every(
      (row) =>
        isPlainRecord(row) &&
        !hasUnexpectedDeps(row, rowAllowed) &&
        (!isWl || isOwnWatchlistPayload(record, row.watchlistRequest)),
    )
  return valid ? [] : undefined
}

function deriveForwardDependenciesFromUdo(
  record: UdoSnapshotRecord,
  hintSubtype?: string,
): readonly UdoDependencyRef[] | undefined {
  const family = matchComponentByUdo(record.udoType, record.udoSubtype ?? hintSubtype)?.id
  if (family === undefined) {
    return undefined
  }
  if (family === 'orchestration') {
    return deriveOrchestrationForwardDeps(record)
  }
  if (LEAF_FAMILIES.has(family)) {
    return deriveLeafForwardDeps(record, family)
  }
  if (family === 'workflow') {
    return deriveWorkflowForwardDeps(record.metaData)
  }
  const edges: UdoDependencyRef[] = []
  const seen = new Set<string>()
  const doc = parseComponentDocument(family, record.metaData, record.name)
  if (doc.kind === 'connector') {
    return deriveConnectorForwardDeps(doc, record.metaData)
  }
  if (doc.kind === 'notification') {
    return deriveNotificationForwardDeps(record.metaData)
  }
  if (doc.kind === 'schedule' && !hasUnexpectedDeps(record.metaData, SCHEDULE_ALLOWED)) {
    addForwardEdge(edges, seen, doc.orchestrationName, 'ORCH')
    return edges.length > 0 ? edges : undefined
  }
  return undefined
}

async function readUdoCached(
  client: EnvCompareSource,
  node: Identity,
  cache: Map<string, ReadResult>,
): Promise<ReadResult> {
  const key = objectKey(node)
  const cached = cache.get(key)
  if (cached !== undefined) {
    return cached
  }
  const result = await readUdo(client, node)
  cache.set(key, result)
  return result
}

async function verifySupplements(
  client: EnvCompareSource,
  node: ClosureNode,
  cache: Map<string, ReadResult>,
  groups: Supplements | undefined,
  incomplete: (hazard: EnvDriftHazard) => void,
): Promise<{
  edges: readonly EnvSupplementalDependency[]
  derived?: ReadonlyMap<string, UdoDependencyRef>
}> {
  const key = objectKey(node)
  const edges = groups?.get(key) ?? []
  groups?.delete(key)
  const first = edges[0]
  if (first?.scope !== 'complete-forward') {
    return { edges }
  }
  const read = await readUdoCached(client, node, cache)
  if (
    read.status === 'found' &&
    computeSourceFingerprint(read.record.metaData) === first.sourceFingerprint
  ) {
    const derived = deriveForwardDependenciesFromUdo(read.record, node.udoSubtype)
    const supplied = new Set(edges.map((edge) => objectKey(edge.to)))
    if (derived?.every((dep) => supplied.has(objectKey(dep)))) {
      return { edges, derived: new Map(derived.map((dep) => [objectKey(dep), dep])) }
    }
  }
  incomplete(
    failure(
      node,
      'ENV_SUPPLEMENT_REJECTED',
      `Could not verify all dependencies for ${key} in ${client.environment}. Check the source version and dependency list.`,
    ),
  )
  return { edges: [] }
}

async function resolveReverseDependencyFallback(
  client: EnvCompareSource,
  node: ClosureNode,
  items: readonly UdoDependencyRef[],
  edgeOnly: boolean,
  cache: Map<string, ReadResult>,
  incomplete: (hazard: EnvDriftHazard) => void,
): Promise<readonly UdoDependencyRef[]> {
  const read = await readUdoCached(client, node, cache)
  if (read.status === 'absent') {
    return items
  }
  const derived =
    read.status === 'found'
      ? deriveForwardDependenciesFromUdo(read.record, node.udoSubtype)
      : undefined
  if (edgeOnly || derived === undefined) {
    incomplete(reverseOnlyHazard(client.environment, node))
  }
  return derived?.length ? [...items, ...derived] : items
}

function needsForwardMetadata(
  items: readonly UdoDependencyRef[],
  direction: StudioReadCoverage['direction'],
): boolean {
  return (direction !== 'forward' && direction !== 'both') || hasReverseOnlyItems(items, direction)
}

async function readDependencies(
  client: EnvCompareSource,
  node: ClosureNode,
  scope: EnvSupplementalDependency['scope'] | undefined,
  cache: Map<string, ReadResult>,
  incomplete: (hazard: EnvDriftHazard) => void,
): Promise<readonly UdoDependencyRef[]> {
  const type = node.udoType as StudioUdoType
  try {
    if (!client.getDependenciesWithCoverage) {
      const items = await client.getDependencies(type, node.omwObjectName)
      incomplete(
        hasReverseOnlyItems(items, undefined)
          ? reverseOnlyHazard(client.environment, node)
          : failure(
              node,
              'ENV_DEPENDENCIES_INCOMPLETE',
              `${client.environment} did not report forward dependency coverage for ${objectKey(node)}. Check which objects it uses before promotion.`,
            ),
      )
      return items
    }
    const { items, coverage } = await client.getDependenciesWithCoverage(type, node.omwObjectName)
    if (scope === 'complete-forward') {
      return items
    }
    if ((coverage.status !== 'ok' && coverage.status !== 'empty') || coverage.skippedCount > 0) {
      const kind = ['denied', 'timeout', 'unreachable'].includes(coverage.status)
        ? classifyFailureKind(coverage.status)
        : 'INCOMPLETE'
      const origin = coverage.provenance === 'snapshot' ? ' snapshot' : ''
      incomplete(
        failure(
          node,
          `ENV_DEPENDENCIES_${kind}`,
          `Dependency coverage for ${objectKey(node)} in ${client.environment}${origin} is ${coverage.status} (${coverage.skippedCount} skipped). Check the remaining dependencies before promotion.`,
        ),
      )
      return items
    }
    if (needsForwardMetadata(items, coverage.direction)) {
      return await resolveReverseDependencyFallback(
        client,
        node,
        items,
        scope === 'edge',
        cache,
        incomplete,
      )
    }
    return items
  } catch (error) {
    incomplete(
      failure(
        node,
        `ENV_DEPENDENCIES_${classifyFailureKind(error)}`,
        `Could not read dependencies for ${objectKey(node)} in ${client.environment}. Check access and try again.`,
      ),
    )
    return []
  }
}

async function collectClosureNodes(
  client: EnvCompareSource,
  root: ClosureNode,
  cache: Map<string, ReadResult>,
  traversal: Traversal,
  groups?: Supplements,
): Promise<ReadonlySet<string>> {
  const { nodes, maxDepth } = traversal
  const visited = new Set([objectKey(root)])
  const queue: (ClosureNode & { readonly depth: number })[] = [{ ...root, depth: 0 }]
  function incomplete(node: Identity, hazard: EnvDriftHazard): void {
    traversal.unresolved.push(unresolved(node, client.environment, hazard.code))
    traversal.hazards.push(hazard)
    traversal.notices.push(
      hazard.code === 'ENV_CLOSURE_LIMIT'
        ? `${client.environment} — ${hazard.message}`
        : hazard.message,
    )
  }

  for (const node of queue) {
    const block = (hazard: EnvDriftHazard) => incomplete(node, hazard)
    const { edges, derived } = await verifySupplements(client, node, cache, groups, block)
    const scope = edges[0]?.scope
    const deps = await readDependencies(client, node, scope, cache, (hazard) => {
      if (scope !== 'complete-forward') {
        block(hazard)
      }
    })
    function visit(dep: ClosureNode | undefined): boolean {
      if (++traversal.edges > MAX_EDGES) {
        block(limitReached(node, 'dependency'))
        return false
      }
      if (!dep) {
        return true
      }
      const key = objectKey(dep)
      if (visited.has(key)) {
        return true
      }
      if (node.depth >= maxDepth || (!nodes.has(key) && nodes.size >= MAX_NODES)) {
        const limit = node.depth >= maxDepth ? 'depth' : 'object'
        block(limitReached(node, limit))
        return false
      }
      visited.add(key)
      nodes.set(key, dep)
      const udoSubtype = dep.udoSubtype ?? derived?.get(key)?.udoSubtype
      queue.push({
        udoType: dep.udoType,
        omwObjectName: dep.omwObjectName,
        udoSubtype,
        depth: node.depth + 1,
      })
      return true
    }
    for (const dep of deps) {
      if (!visit(dep.direction === 'uses' ? dep : undefined)) {
        return visited
      }
    }
    const seenApplied = new Set<string>()
    for (const edge of edges) {
      if (!visit(edge.to)) {
        return visited
      }
      const dedupKey = `${objectKey(edge.from)}->${objectKey(edge.to)}|${edge.scope}|${edge.source}|${edge.verifiedBy}|${edge.verifiedAt}|${edge.sourceFingerprint ?? ''}`
      if (!seenApplied.has(dedupKey)) {
        seenApplied.add(dedupKey)
        traversal.supplementedEdges.push(edge)
      }
    }
  }
  return visited
}

function targetOnlyEntry(target: UdoSnapshotRecord, environment: string): EnvClosureDiffEntry {
  return {
    omwObjectName: target.omwObjectName,
    name: target.name,
    udoType: target.udoType,
    status: 'missing_in_source',
    targetFingerprint: computeSourceFingerprint(target.metaData),
    targetLifecycle: target.lifecycle,
    targetRollbackSnapshot: applyWirePatches(target.metaData, []),
    fieldDiffs: [
      { kind: 'removed', path: target.omwObjectName, summary: `UDO exists only in ${environment}` },
    ],
  }
}

function checkReads(
  node: Identity,
  src: ReadResult,
  tgt: ReadResult,
  required: boolean,
  options: CompareEnvironmentClosureOptions,
  traversal: Traversal,
): void {
  const { hazards } = traversal
  if (src.status === 'failed') {
    traversal.unresolved.push(unresolved(node, options.sourceClient.environment, src.hazard.code))
    hazards.push(src.hazard)
  } else if (src.status === 'absent' && required) {
    hazards.push(
      failure(
        node,
        'ENV_MISSING_IN_SOURCE',
        `${objectKey(node)} is missing in ${options.sourceClient.environment}. Check the source dependencies.`,
      ),
    )
  } else if (src.status === 'absent' && tgt.status === 'absent') {
    hazards.push(
      failure(
        node,
        'ENV_MISSING_IN_TARGET',
        `${objectKey(node)} is missing in ${options.targetClient.environment}. Check the target dependencies.`,
      ),
    )
  }
  if (tgt.status === 'failed') {
    traversal.unresolved.push(unresolved(node, options.targetClient.environment, tgt.hazard.code))
    hazards.push(tgt.hazard)
  }
}

function applyStrictHazards(
  comparedHazards: readonly EnvDriftHazard[],
  strictReadiness: boolean | undefined,
  hazards: EnvDriftHazard[],
): void {
  for (const hazard of comparedHazards) {
    const shouldFailClosed =
      strictReadiness === true &&
      (hazard.code === 'ENV_MISSING_IN_TARGET' || hazard.code === 'ENV_UNSHARED_FOR_PROD')
    hazards.push(shouldFailClosed ? { ...hazard, severity: 'error' } : hazard)
  }
}

const manifestStatus = (ready: boolean) => (ready ? 'ready' : 'withheld')

function buildPromotionObjectsAndRollbacks(entries: readonly EnvClosureDiffEntry[]) {
  const rollbackSnapshots: Record<string, Readonly<Record<string, unknown>>> = {}
  const objectsToPromote: OmwPromotionObject[] = entries.map((e) => {
    if (e.targetRollbackSnapshot) {
      rollbackSnapshots[objectKey(e)] = e.targetRollbackSnapshot
    }
    let action: 'create' | 'update' | 'skip' = 'skip'
    if (e.status === 'missing_in_target') {
      action = 'create'
    } else if (e.status === 'modified') {
      action = 'update'
    }
    return {
      omwObjectName: e.omwObjectName,
      name: e.name,
      udoType: e.udoType,
      action,
    }
  })
  return { rollbackSnapshots, objectsToPromote }
}

/**
 * Compares a UDO and its entire recursive dependency closure across two environments
 * (e.g., `JDV920` vs `JPY920` or `JPD920`) and builds an `OmwPromotionManifest` with rollback snapshots.
 * Traversal checks up to 256 objects and 4096 dependency references. Check `readyToPromote`
 * before using the manifest, which may be partial if reads fail or traversal reaches a limit.
 *
 * @public
 */
export async function compareEnvironmentClosure(
  options: CompareEnvironmentClosureOptions,
): Promise<EnvComparisonReport> {
  const { sourceClient, targetClient, rootUdoType, rootOmwObjectName } = options
  const root = { udoType: rootUdoType, omwObjectName: rootOmwObjectName }
  const hazards: EnvDriftHazard[] = []
  const truncationNotices: string[] = []
  const traversal: Traversal = {
    maxDepth: comparisonDepth(options.maxDepth),
    nodes: new Map([[objectKey(root), root]]),
    edges: 0,
    supplementedEdges: [],
    hazards,
    notices: truncationNotices,
    unresolved: [],
  }
  const sourceCache = new Map<string, ReadResult>()
  const targetCache = sourceClient === targetClient ? sourceCache : new Map<string, ReadResult>()
  const groups = groupSupplements(options.supplementalDependencies)
  const required = await collectClosureNodes(sourceClient, root, sourceCache, traversal, groups)
  reportUnreached(groups, hazards)
  if (sourceClient !== targetClient && traversal.edges <= MAX_EDGES) {
    await collectClosureNodes(targetClient, root, targetCache, traversal)
  }
  const entries: EnvClosureDiffEntry[] = []
  let rootName = rootOmwObjectName

  for (const node of traversal.nodes.values()) {
    const [src, tgt] = await Promise.all([
      readUdoCached(sourceClient, node, sourceCache),
      readUdoCached(targetClient, node, targetCache),
    ])
    checkReads(node, src, tgt, required.has(objectKey(node)), options, traversal)
    if (src.status === 'absent' && tgt.status === 'found') {
      entries.push(targetOnlyEntry(tgt.record, targetClient.environment))
    }
    if (src.status !== 'found') {
      continue
    }
    if (sameIdentity(root, node)) {
      rootName = src.record.name
    }
    if (tgt.status === 'failed') {
      scanHardcodedEnvHazards(src.record, targetClient.environment, hazards)
      const { udoType, omwObjectName, name, lifecycle, metaData } = src.record
      entries.push({
        udoType,
        omwObjectName,
        name,
        status: 'unverified',
        fieldDiffs: [],
        sourceLifecycle: lifecycle,
        sourceFingerprint: computeSourceFingerprint(metaData),
      })
      continue
    }
    const compared = compareUdoSnapshotPair(
      src.record,
      tgt.status === 'found' ? tgt.record : undefined,
      targetClient.environment,
    )
    entries.push(compared.entry)
    applyStrictHazards(compared.hazards, options.strictReadiness, hazards)
  }

  const verified = entries.filter((e) => e.status !== 'unverified')
  const { rollbackSnapshots, objectsToPromote } = buildPromotionObjectsAndRollbacks(verified)
  const readyToPromote = hazards.every((h) => h.severity !== 'error')

  return {
    sourceEnv: sourceClient.environment,
    targetEnv: targetClient.environment,
    rootOmwObjectName,
    entries,
    hazards,
    truncated: truncationNotices.length > 0,
    truncationNotices,
    readyToPromote,
    unresolved: traversal.unresolved,
    supplementedEdges: traversal.supplementedEdges,
    manifest: {
      status: manifestStatus(readyToPromote),
      generatedAt: options.generatedAt ?? new Date().toISOString(),
      sourceEnv: sourceClient.environment,
      targetEnv: targetClient.environment,
      rootOmwObjectName,
      rootName,
      totalObjects: verified.length,
      objectsToPromote,
      rollbackSnapshots,
    },
  }
}
