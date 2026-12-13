import {
  computeSourceFingerprint,
  diffOrchestrationDocuments,
  parseOrchestrationMetadata,
  type OrchestrationDiffEntry,
} from './graph-ir.ts'
import type { StudioUdoType, UdoDependencyRef, UdoLifecycleState } from './udo-catalog.ts'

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
 * OMW promotion manifest with target-environment rollback snapshots.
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

  const targetFp = computeSourceFingerprint(target.metaData)
  if (sourceFp === targetFp) {
    return {
      entry: {
        omwObjectName: source.omwObjectName,
        name: source.name,
        udoType: source.udoType,
        status: 'identical',
        sourceFingerprint: sourceFp,
        targetFingerprint: targetFp,
        sourceLifecycle: source.lifecycle,
        targetLifecycle: target.lifecycle,
        fieldDiffs: [],
        targetRollbackSnapshot: target.metaData,
      },
      hazards,
    }
  }

  const srcDoc = parseOrchestrationMetadata(source.metaData, {
    omwObjectName: source.omwObjectName,
    name: source.name,
  })
  const tgtDoc = parseOrchestrationMetadata(target.metaData, {
    omwObjectName: target.omwObjectName,
    name: target.name,
  })
  const rawDiffs = diffOrchestrationDocuments(tgtDoc, srcDoc)
  const fieldDiffs: readonly OrchestrationDiffEntry[] =
    rawDiffs.length > 0
      ? rawDiffs
      : [
          {
            kind: 'changed',
            path: source.omwObjectName,
            summary: `Metadata checksum changed (${targetFp.slice(0, 8)} → ${sourceFp.slice(0, 8)})`,
          },
        ]

  return {
    entry: {
      omwObjectName: source.omwObjectName,
      name: source.name,
      udoType: source.udoType,
      status: 'modified',
      sourceFingerprint: sourceFp,
      targetFingerprint: targetFp,
      sourceLifecycle: source.lifecycle,
      targetLifecycle: target.lifecycle,
      fieldDiffs,
      targetRollbackSnapshot: target.metaData,
    },
    hazards,
  }
}

async function safeFetchUdo(
  client: EnvCompareSource,
  udoType: string,
  omwId: string,
): Promise<UdoSnapshotRecord | undefined> {
  try {
    return await client.getSingleUdo(udoType as StudioUdoType, omwId)
  } catch {
    return undefined
  }
}

async function collectClosureNodes(
  sourceClient: EnvCompareSource,
  rootType: string,
  rootOmwId: string,
  maxDepth = 4,
): Promise<readonly { readonly udoType: string; readonly omwId: string }[]> {
  const visited = new Set<string>()
  const ordered: { udoType: string; omwId: string }[] = []
  const queue: { udoType: string; omwId: string; depth: number }[] = [
    { udoType: rootType, omwId: rootOmwId, depth: 0 },
  ]

  while (queue.length > 0) {
    const next = queue.shift()
    if (!next) {
      break
    }
    const key = `${next.udoType}:${next.omwId}`
    if (visited.has(key)) {
      continue
    }
    visited.add(key)
    ordered.push({ udoType: next.udoType, omwId: next.omwId })
    if (next.depth >= maxDepth) {
      continue
    }
    let deps: readonly UdoDependencyRef[] = []
    try {
      deps = await sourceClient.getDependencies(next.udoType as StudioUdoType, next.omwId)
    } catch {
      deps = []
    }
    for (const dep of deps) {
      if (dep.direction === 'uses') {
        queue.push({ udoType: dep.udoType, omwId: dep.omwObjectName, depth: next.depth + 1 })
      }
    }
  }
  return ordered
}

/**
 * Compares a UDO and its entire recursive dependency closure across two environments
 * (e.g., `JDV920` vs `JPY920` or `JPD920`) and builds an `OmwPromotionManifest` with rollback snapshots.
 *
 * @public
 */
export async function compareEnvironmentClosure(
  options: CompareEnvironmentClosureOptions,
): Promise<EnvComparisonReport> {
  const { sourceClient, targetClient, rootUdoType, rootOmwObjectName } = options
  const closure = await collectClosureNodes(
    sourceClient,
    rootUdoType,
    rootOmwObjectName,
    options.maxDepth ?? 4,
  )
  const hazards: EnvDriftHazard[] = []
  const entries: EnvClosureDiffEntry[] = []

  for (const node of closure) {
    const [src, tgt] = await Promise.all([
      safeFetchUdo(sourceClient, node.udoType, node.omwId),
      safeFetchUdo(targetClient, node.udoType, node.omwId),
    ])
    if (!src) {
      continue
    }
    const compared = compareUdoSnapshotPair(src, tgt, targetClient.environment)
    entries.push(compared.entry)
    hazards.push(...compared.hazards)
  }

  const rollbackSnapshots: Record<string, Readonly<Record<string, unknown>>> = {}
  const objectsToPromote: OmwPromotionObject[] = entries.map((e) => {
    if (e.targetRollbackSnapshot) {
      rollbackSnapshots[e.omwObjectName] = e.targetRollbackSnapshot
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

  const rootEntry = entries[0]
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
      rootName: rootEntry?.name ?? rootOmwObjectName,
      totalObjects: entries.length,
      objectsToPromote,
      rollbackSnapshots,
    },
  }
}
