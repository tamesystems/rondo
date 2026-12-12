import {
  computeSourceFingerprint,
  diffOrchestrationDocuments,
  parseOrchestrationMetadata,
  type OrchestrationDiffEntry,
} from './graph-ir.ts'
import { createOfflineStudioClient } from './sample-studio.ts'
import type { StudioReadClient, StudioSingleUdoResponse } from './studio-client.ts'
import type { StudioUdoType, UdoDependencyRef, UdoLifecycleState } from './udo-catalog.ts'

// Multi-environment recursive UDO dependency-closure comparator & OMW Promotion Manifest builder
// (DV920 ↔ PY920 ↔ PD920) — Phase W4.

export type EnvUdoDiffStatus = 'identical' | 'modified' | 'missing_in_target' | 'missing_in_source'

export interface EnvDriftHazard {
  readonly severity: 'error' | 'warning'
  readonly code: string
  readonly udoName: string
  readonly message: string
}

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

export interface OmwPromotionManifest {
  readonly generatedAt: string
  readonly sourceEnv: string
  readonly targetEnv: string
  readonly rootOmwObjectName: string
  readonly rootName: string
  readonly totalObjects: number
  readonly objectsToPromote: readonly {
    readonly omwObjectName: string
    readonly name: string
    readonly udoType: string
    readonly action: 'create' | 'update' | 'skip'
  }[]
  readonly rollbackSnapshots: Readonly<Record<string, Readonly<Record<string, unknown>>>>
}

export interface EnvComparisonReport {
  readonly sourceEnv: string
  readonly targetEnv: string
  readonly rootOmwObjectName: string
  readonly entries: readonly EnvClosureDiffEntry[]
  readonly hazards: readonly EnvDriftHazard[]
  readonly readyToPromote: boolean
  readonly manifest: OmwPromotionManifest
}

const DV_HOST_RE = /\b(dv920|jdv920|localhost|127\.0\.0\.1|dev-ais|dev\.internal)\b/i

function scanHardcodedEnvHazards(
  source: StudioSingleUdoResponse,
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

async function safeFetchUdo(
  client: StudioReadClient,
  udoType: string,
  omwId: string,
): Promise<StudioSingleUdoResponse | undefined> {
  try {
    return await client.getSingleUdo(udoType as StudioUdoType, omwId)
  } catch {
    return undefined
  }
}

function comparePair(
  source: StudioSingleUdoResponse,
  target: StudioSingleUdoResponse | undefined,
  targetEnv: string,
  hazards: EnvDriftHazard[],
): EnvClosureDiffEntry {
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
    }
  }

  const targetFp = computeSourceFingerprint(target.metaData)
  if (sourceFp === targetFp) {
    return {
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
  }
}

async function collectClosureNodes(
  sourceClient: StudioReadClient,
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
 * Compares a UDO and its entire recursive dependency closure across two AIS environments
 * (e.g., `JDV920` vs `JPY920` or `JPD920`) and builds an OMW Promotion Manifest + rollback pack.
 */
export async function compareEnvironmentClosure(options: {
  readonly sourceClient: StudioReadClient
  readonly targetClient: StudioReadClient
  readonly rootUdoType: StudioUdoType
  readonly rootOmwObjectName: string
}): Promise<EnvComparisonReport> {
  const { sourceClient, targetClient, rootUdoType, rootOmwObjectName } = options
  const closure = await collectClosureNodes(sourceClient, rootUdoType, rootOmwObjectName)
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
    entries.push(comparePair(src, tgt, targetClient.environment, hazards))
  }

  const rollbackSnapshots: Record<string, Readonly<Record<string, unknown>>> = {}
  const objectsToPromote = entries.map((e) => {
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
      generatedAt: new Date().toISOString(),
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

/**
 * Offline simulated target environment (`JPY920` or `JPD920`) with realistic baseline drift so
 * teams can preview DV ↔ PY ↔ PD promotion diffs without connecting to two live AIS servers.
 */
export function createOfflineTargetEnvClient(
  targetEnv: 'JPY920' | 'JPD920' = 'JPY920',
): StudioReadClient {
  const base = createOfflineStudioClient()
  return {
    ...base,
    environment: targetEnv,
    async getSingleUdo(udoType, omwObjectName) {
      // Simulate new UDOs that haven't been promoted to PY/PD yet
      if (omwObjectName === 'LEX_260101030' || omwObjectName === 'SREQ_260101025') {
        throw new Error(`${omwObjectName} not found in ${targetEnv}`)
      }
      if (targetEnv === 'JPD920' && omwObjectName === 'NTF_260101012') {
        throw new Error(`${omwObjectName} not found in ${targetEnv}`)
      }
      const orig = await base.getSingleUdo(udoType, omwObjectName)
      // Simulate realistic drift on P4113 Form Request or main Orchestration in PY/PD
      if (omwObjectName === 'SREQ_260101011' || omwObjectName === 'ORCH_260101001') {
        return {
          ...orig,
          description: `${orig.description} (${targetEnv} prior release baseline)`,
          metaData: {
            ...orig.metaData,
            description: `${orig.description} (${targetEnv} prior release baseline)`,
          },
        }
      }
      return orig
    },
  }
}
