import {
  computeSourceFingerprint,
  diffOrchestrationDocuments,
  parseOrchestrationMetadata,
  type OrchestrationDiffEntry,
} from './graph-ir.ts'
import type { StudioUdoType, UdoDependencyRef, UdoLifecycleState } from './udo-catalog.ts'
import { applyWirePatches } from './wire-patch.ts'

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
  readonly lifecycle: UdoLifecycleState
  readonly metaData: Readonly<Record<string, unknown>>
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
export type EnvUdoDiffStatus = 'identical' | 'modified' | 'missing_in_target' | 'missing_in_source'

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
  readonly generatedAt: string
  readonly sourceEnv: string
  readonly targetEnv: string
  readonly rootOmwObjectName: string
  readonly rootName: string
  readonly totalObjects: number
  readonly objectsToPromote: readonly OmwPromotionObject[]
  readonly rollbackSnapshots: Readonly<Record<string, Readonly<Record<string, unknown>>>>
}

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
  readonly hazards: readonly EnvDriftHazard[]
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
  readonly generatedAt?: string | undefined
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

  const targetFp = computeSourceFingerprint(target.metaData)
  let fieldDiffs = envelopeDiffs(source, target)
  if (sourceFp !== targetFp) {
    const srcDoc = parseOrchestrationMetadata(source.metaData, source)
    const tgtDoc = parseOrchestrationMetadata(target.metaData, target)
    const rawDiffs = diffOrchestrationDocuments(tgtDoc, srcDoc)
    if (rawDiffs.length > 0) {
      fieldDiffs = fieldDiffs.concat(rawDiffs)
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
    if (
      error instanceof Error &&
      'code' in error &&
      error.code === 'UDO_NOT_FOUND' &&
      'udoType' in error &&
      error.udoType === node.udoType &&
      'omwObjectName' in error &&
      error.omwObjectName === node.omwObjectName
    ) {
      return { status: 'absent' }
    }
    return {
      status: 'failed',
      hazard: failure(
        node,
        'ENV_READ_FAILED',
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

async function collectClosureNodes(
  sourceClient: EnvCompareSource,
  root: Identity,
  hazards: EnvDriftHazard[],
  maxDepth: number,
): Promise<readonly Identity[]> {
  const visited = new Set([objectKey(root)])
  const queue = [{ ...root, depth: 0 }]
  let edges = 0
  for (const node of queue) {
    let deps: readonly UdoDependencyRef[]
    try {
      deps = await sourceClient.getDependencies(node.udoType as StudioUdoType, node.omwObjectName)
    } catch {
      hazards.push(
        failure(
          node,
          'ENV_DEPENDENCIES_FAILED',
          `Could not read dependencies for ${objectKey(node)} in ${sourceClient.environment}. Check access and try again.`,
        ),
      )
      continue
    }
    let hasForward = false
    for (const dep of deps) {
      if (++edges > MAX_EDGES) {
        hazards.push(limitReached(node, 'dependency'))
        return queue
      }
      if (dep.direction !== 'uses') {
        continue
      }
      hasForward = true
      const key = objectKey(dep)
      if (visited.has(key)) {
        continue
      }
      if (node.depth >= maxDepth || queue.length >= MAX_NODES) {
        const limit = node.depth >= maxDepth ? 'depth' : 'object'
        hazards.push(limitReached(node, limit))
        return queue
      }
      visited.add(key)
      queue.push({ udoType: dep.udoType, omwObjectName: dep.omwObjectName, depth: node.depth + 1 })
    }
    if (deps.length && !hasForward) {
      hazards.push(
        failure(
          node,
          'ENV_REVERSE_ONLY',
          `${sourceClient.environment} returned only callers for ${objectKey(node)}. Check which objects it uses before promotion.`,
        ),
      )
    }
  }
  return queue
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
  const closure = await collectClosureNodes(
    sourceClient,
    root,
    hazards,
    comparisonDepth(options.maxDepth),
  )
  const entries: EnvClosureDiffEntry[] = []
  let rootName = rootOmwObjectName

  for (const node of closure) {
    const [src, tgt] = await Promise.all([readUdo(sourceClient, node), readUdo(targetClient, node)])
    if (src.status === 'failed') {
      hazards.push(src.hazard)
    } else if (src.status === 'absent') {
      hazards.push(
        failure(
          node,
          'ENV_MISSING_IN_SOURCE',
          `${objectKey(node)} is missing in ${sourceClient.environment}. Check the source dependencies.`,
        ),
      )
    }
    if (tgt.status === 'failed') {
      hazards.push(tgt.hazard)
    }
    if (src.status !== 'found') {
      continue
    }
    if (sameIdentity(root, node)) {
      rootName = src.record.name
    }
    if (tgt.status === 'failed') {
      scanHardcodedEnvHazards(src.record, targetClient.environment, hazards)
      continue
    }
    const compared = compareUdoSnapshotPair(
      src.record,
      tgt.status === 'found' ? tgt.record : undefined,
      targetClient.environment,
    )
    entries.push(compared.entry)
    hazards.push(...compared.hazards)
  }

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

  return {
    sourceEnv: sourceClient.environment,
    targetEnv: targetClient.environment,
    rootOmwObjectName,
    entries,
    hazards,
    readyToPromote: hazards.every((h) => h.severity !== 'error'),
    manifest: {
      generatedAt: options.generatedAt ?? new Date().toISOString(),
      sourceEnv: sourceClient.environment,
      targetEnv: targetClient.environment,
      rootOmwObjectName,
      rootName,
      totalObjects: entries.length,
      objectsToPromote,
      rollbackSnapshots,
    },
  }
}
