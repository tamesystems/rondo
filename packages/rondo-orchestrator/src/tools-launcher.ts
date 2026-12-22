import { parseAisEndpoint } from '@tamesystems/rondo-host'

import type { EnvCompareProvenance, SnapshotTargetEnvClient } from './env-compare.ts'
import { buildJasLaunchUrl, type JasLaunchTarget, type StudioReadClient } from './studio-client.ts'

export interface ToolsLauncherItem {
  readonly id: JasLaunchTarget | 'scheduler' | 'zipImport' | 'zipExport'
  readonly label: string
  readonly href: string | undefined
  readonly enabled: boolean
  readonly unavailableReason: string | undefined
}

const tools = [
  ['e1Home', 'EnterpriseOne home'],
  ['monitor', 'Orchestrator Monitor'],
  ['stateful', 'Stateful Orchestrations'],
  ['workflow', 'Workflow Monitor'],
  ['udoManagement', 'User Defined Object Management'],
  ['crossReference', 'Cross Reference'],
  ['whiteList', 'White List'],
  ['scheduler', 'Scheduler'],
  ['zipImport', 'Import Studio ZIP'],
  ['zipExport', 'Export Studio ZIP'],
] as const

export function buildToolsLauncherMenu(input: {
  readonly mode: StudioReadClient['mode']
  readonly e1LaunchBaseUrl?: string | undefined
  readonly capabilities?: readonly string[] | undefined
}): readonly ToolsLauncherItem[] {
  const capabilities = input.capabilities?.map((value) => value.trim().toLowerCase())
  return tools.map(([id, label]) => {
    let href: string | undefined
    let unavailableReason: string | undefined
    if (
      (id === 'workflow' || id === 'stateful' || id === 'scheduler') &&
      capabilities !== undefined &&
      !capabilities.includes(id)
    ) {
      unavailableReason = 'This server does not support this tool.'
    } else if (id !== 'scheduler' && id !== 'zipImport' && id !== 'zipExport') {
      if (input.mode !== 'live') {
        unavailableReason = 'Connect to a live EnterpriseOne environment.'
      } else {
        href = buildJasLaunchUrl(input.e1LaunchBaseUrl ?? '', id)
        if (!href) {
          unavailableReason = 'Studio did not provide a valid EnterpriseOne address.'
        }
      }
    }
    return { id, label, href, enabled: unavailableReason === undefined, unavailableReason }
  })
}

export interface LiveCompareEndpointSpec {
  readonly sourceMode: StudioReadClient['mode']
  readonly sourceEndpoint: string | undefined
  readonly sourceEnvironment: string | undefined
  readonly targetSource: EnvCompareProvenance
  /** For a snapshot, pass the client returned by createSnapshotTargetEnvClient. */
  readonly targetEndpoint: string | SnapshotTargetEnvClient | undefined
  readonly targetEnvironment: string | undefined
}

export type LiveCompareValidationResult =
  | { readonly ok: false; readonly reason: string }
  | {
      readonly ok: true
      readonly provenance: EnvCompareProvenance
      readonly sourceSummary: string
      readonly targetSummary: string
    }

function compareServer(
  endpoint: string | undefined,
  mode: StudioReadClient['mode'],
): string | undefined {
  if (!endpoint) {
    return undefined
  }
  if (mode === 'offline') {
    return /^offline:\/\/[\w.-]+$/i.test(endpoint) ? 'Offline sample' : undefined
  }
  if (mode !== 'live') {
    return undefined
  }
  // Match the Studio client's base path, including gateway prefixes, and canonicalize IP literals.
  const parsed = parseAisEndpoint(endpoint, { allowInsecureHttp: true })
  const url = new URL(parsed)
  return url.origin + url.pathname.replace(/\/+$/, '').replace(/\/jderest$/i, '')
}

function compareEnvironment(raw: string | undefined): string | undefined {
  const environment = raw?.trim().toUpperCase()
  return environment && !/[\s\p{Cc}]/u.test(environment) ? environment : undefined
}

function compareTarget(input: LiveCompareEndpointSpec, environment: string): string | undefined {
  const target = input.targetEndpoint
  if (input.targetSource === 'snapshot') {
    return target &&
      typeof target !== 'string' &&
      compareEnvironment(target.environment) === environment
      ? 'Snapshot'
      : undefined
  }
  if (typeof target !== 'string') {
    return undefined
  }
  if (input.targetSource === 'live-ais' && input.sourceMode === 'live') {
    return compareServer(target, 'live')
  }
  if (input.targetSource === 'offline-sample' && input.sourceMode === 'offline') {
    return compareServer(target, 'offline')
  }
  return undefined
}

export function validateLiveCompareEndpoints(
  input: LiveCompareEndpointSpec,
): LiveCompareValidationResult {
  const sourceEnv = compareEnvironment(input.sourceEnvironment)
  const targetEnv = compareEnvironment(input.targetEnvironment)
  if (!sourceEnv || !targetEnv) {
    return { ok: false, reason: 'Specify both the source and target environments.' }
  }
  if (input.sourceMode === 'live' && input.targetSource === 'offline-sample') {
    return {
      ok: false,
      reason: 'Choose a live target or a snapshot to compare with a live source.',
    }
  }
  let source: string | undefined
  let target: string | undefined
  try {
    source = compareServer(input.sourceEndpoint, input.sourceMode)
    target = compareTarget(input, targetEnv)
  } catch {
    return {
      ok: false,
      reason: 'Enter valid server addresses without credentials, query parameters or fragments.',
    }
  }
  if (!source) {
    return { ok: false, reason: 'Connect to a source server before comparing environments.' }
  }
  if (!target) {
    return {
      ok: false,
      reason: 'Connect to a target server or load a snapshot for the target environment.',
    }
  }
  if (source === target && sourceEnv === targetEnv) {
    return { ok: false, reason: 'Choose a different target server or environment.' }
  }
  return {
    ok: true,
    provenance: input.targetSource,
    sourceSummary: `${sourceEnv} · ${source}`,
    targetSummary: `${targetEnv} · ${target}`,
  }
}
