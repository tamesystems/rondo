import type { StudioComponentId, StudioReadClient } from '@tamesystems/jde-orchestrator/studio'

// GC-13.1 (SOL-12): Tools-versioned evidence-gated wire schema registry & Studio capability probes.
// Replaces static `verified` booleans with explicit Tools-versioned evidence envelopes backed by
// isolated-DV probe receipts, negative controls, and sanitized fixtures. Unknown Tools versions
// fail closed to read-only with an actionable operator notice.

export interface WirePathEvidenceReceipt {
  readonly componentId: StudioComponentId
  readonly path: string
  readonly minToolsVersion: string
  readonly maxToolsVersion?: string | undefined
  readonly probeReceiptSha256: string
  readonly negativeControlTested: boolean
  readonly fixturePath: string
  readonly negativeControlFixturePath?: string | undefined
  readonly negativeControlSha256?: string | undefined
}

export type WirePathEditability =
  | {
      readonly editable: true
      readonly receipt: WirePathEvidenceReceipt
      readonly toolsVersion: string
    }
  | {
      readonly editable: false
      readonly reason:
        | 'unknown-tools-version'
        | 'unverified-wire-path'
        | 'missing-negative-control'
        | 'unsupported-tools-version'
      readonly guidance: string
    }

const SHA256_HEX_RE = /^[0-9a-f]{64}$/i

const LIVE_SINGLE_ORCH_FIXTURE =
  'fixtures/jde/orchestrator--studio-single-udo-orch-live--ordinary--success.json'
const LIVE_SINGLE_ORCH_SHA256 = 'fb4de74b8d6ac61ae837c4be7a7fcdbfe83d3c9fc6ac51d46336eb80a247be73'
const LIVE_NEGATIVE_CONTROL_FIXTURE =
  'fixtures/jde/orchestrator--studio-invalid-step-type-live--ordinary--unknown.json'
const LIVE_NEGATIVE_CONTROL_SHA256 =
  '7fa4eaad176a5de698c8ef673c5df4c17e4eeec6b18a74e70b6a3c45b0117dc3'

/**
 * Only wire paths whose field names are genuinely present in committed live 9.2.26.2 fixtures
 * and backed by a committed negative-control capture are unlocked here. All uncaptured UDO
 * families (`connector`, `workflow`, `rule`, `data_request`, `form_request`, etc.) remain
 * honestly locked read-only until real live DV captures exist.
 */
export const DEFAULT_WIRE_EVIDENCE_REGISTRY: readonly WirePathEvidenceReceipt[] = [
  {
    componentId: 'orchestration',
    path: 'variableTypes',
    minToolsVersion: '9.2.26.0',
    probeReceiptSha256: LIVE_SINGLE_ORCH_SHA256,
    negativeControlTested: true,
    fixturePath: LIVE_SINGLE_ORCH_FIXTURE,
    negativeControlFixturePath: LIVE_NEGATIVE_CONTROL_FIXTURE,
    negativeControlSha256: LIVE_NEGATIVE_CONTROL_SHA256,
  },
  {
    componentId: 'orchestration',
    path: 'inputTypes',
    minToolsVersion: '9.2.26.0',
    probeReceiptSha256: LIVE_SINGLE_ORCH_SHA256,
    negativeControlTested: true,
    fixturePath: LIVE_SINGLE_ORCH_FIXTURE,
    negativeControlFixturePath: LIVE_NEGATIVE_CONTROL_FIXTURE,
    negativeControlSha256: LIVE_NEGATIVE_CONTROL_SHA256,
  },
  {
    componentId: 'orchestration',
    path: 'orchestrationSteps',
    minToolsVersion: '9.2.26.0',
    probeReceiptSha256: LIVE_SINGLE_ORCH_SHA256,
    negativeControlTested: true,
    fixturePath: LIVE_SINGLE_ORCH_FIXTURE,
    negativeControlFixturePath: LIVE_NEGATIVE_CONTROL_FIXTURE,
    negativeControlSha256: LIVE_NEGATIVE_CONTROL_SHA256,
  },
  {
    componentId: 'orchestration',
    path: 'shortDesc',
    minToolsVersion: '9.2.26.0',
    probeReceiptSha256: LIVE_SINGLE_ORCH_SHA256,
    negativeControlTested: true,
    fixturePath: LIVE_SINGLE_ORCH_FIXTURE,
    negativeControlFixturePath: LIVE_NEGATIVE_CONTROL_FIXTURE,
    negativeControlSha256: LIVE_NEGATIVE_CONTROL_SHA256,
  },
  {
    componentId: 'orchestration',
    path: 'scheduleUDOName',
    minToolsVersion: '9.2.26.0',
    probeReceiptSha256: LIVE_SINGLE_ORCH_SHA256,
    negativeControlTested: true,
    fixturePath: LIVE_SINGLE_ORCH_FIXTURE,
    negativeControlFixturePath: LIVE_NEGATIVE_CONTROL_FIXTURE,
    negativeControlSha256: LIVE_NEGATIVE_CONTROL_SHA256,
  },
]

function parseToolsVersionTuple(raw: string | undefined): readonly number[] | undefined {
  const clean = raw?.trim() ?? ''
  if (clean === '' || clean.toLowerCase() === 'unknown') {
    return undefined
  }
  const match = /^(\d+(?:\.\d+){1,3})(?:\s*\([^)]+\))?$/.exec(clean)
  if (match?.[1] === undefined) {
    return undefined
  }
  const parts = match[1].split('.').map((p) => Number.parseInt(p, 10))
  return parts.every((n) => Number.isFinite(n) && n >= 0) ? parts : undefined
}

/** Compares two JDE Tools Release tuples (e.g. `9.2.26.2` vs `9.2.7.2`). */
export function compareToolsVersions(a: readonly number[], b: readonly number[]): number {
  const len = Math.max(a.length, b.length)
  for (let i = 0; i < len; i += 1) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0)
    if (diff !== 0) {
      return diff > 0 ? 1 : -1
    }
  }
  return 0
}

function isWithinToolsWindow(
  parsedTools: readonly number[],
  receipt: WirePathEvidenceReceipt,
): boolean {
  const minTuple = parseToolsVersionTuple(receipt.minToolsVersion)
  if (minTuple === undefined || compareToolsVersions(parsedTools, minTuple) < 0) {
    return false
  }
  const maxTuple =
    receipt.maxToolsVersion !== undefined
      ? parseToolsVersionTuple(receipt.maxToolsVersion)
      : undefined
  return maxTuple === undefined || compareToolsVersions(parsedTools, maxTuple) <= 0
}

/**
 * Evaluates whether a UDO wire path may be edited against a target JDE Tools version.
 * Fails closed to read-only whenever Tools version is unknown, receipt is missing, negative
 * control was not run, or the target Tools version falls outside the verified window.
 */
export function isWirePathEditable(
  componentId: StudioComponentId,
  path: string,
  toolsVersion: string | undefined,
  registry: readonly WirePathEvidenceReceipt[] = DEFAULT_WIRE_EVIDENCE_REGISTRY,
): WirePathEditability {
  const parsedTools = parseToolsVersionTuple(toolsVersion)
  if (parsedTools === undefined) {
    return {
      editable: false,
      reason: 'unknown-tools-version',
      guidance: `Tools version "${toolsVersion ?? 'unknown'}" could not be verified; "${componentId}.${path}" stays read-only until Studio reports a supported Tools Release.`,
    }
  }
  const cleanPath = path.trim()
  const receipt = registry.find(
    (entry) => entry.componentId === componentId && entry.path === cleanPath,
  )
  if (receipt === undefined || !SHA256_HEX_RE.test(receipt.probeReceiptSha256)) {
    return {
      editable: false,
      reason: 'unverified-wire-path',
      guidance: `Wire path "${componentId}.${cleanPath}" has no verified DV probe receipt and remains locked read-only.`,
    }
  }
  if (!receipt.negativeControlTested || receipt.fixturePath.trim() === '') {
    return {
      editable: false,
      reason: 'missing-negative-control',
      guidance: `Wire path "${componentId}.${cleanPath}" is missing negative-control or fixture evidence and remains locked read-only.`,
    }
  }
  if (!isWithinToolsWindow(parsedTools, receipt)) {
    const windowLabel = receipt.maxToolsVersion
      ? `${receipt.minToolsVersion}–${receipt.maxToolsVersion}`
      : `${receipt.minToolsVersion}+`
    return {
      editable: false,
      reason: 'unsupported-tools-version',
      guidance: `Wire path "${componentId}.${cleanPath}" is verified for Tools ${windowLabel}, not "${toolsVersion}".`,
    }
  }
  return {
    editable: true,
    receipt,
    toolsVersion: parsedTools.join('.'),
  }
}

/** CI audit ensuring every unlocked wire registry entry carries a SHA-256 receipt, negative control, and fixture path. */
export function auditWireEvidenceRegistry(
  registry: readonly WirePathEvidenceReceipt[] = DEFAULT_WIRE_EVIDENCE_REGISTRY,
): readonly string[] {
  const problems: string[] = []
  const seen = new Set<string>()
  for (const entry of registry) {
    const key = `${entry.componentId}:${entry.path}`
    if (seen.has(key)) {
      problems.push(`Duplicate wire evidence entry "${key}".`)
    }
    seen.add(key)
    if (!SHA256_HEX_RE.test(entry.probeReceiptSha256)) {
      problems.push(`${key}: invalid SHA-256 probeReceiptSha256.`)
    }
    if (!entry.negativeControlTested) {
      problems.push(`${key}: negativeControlTested must be true before unlocking.`)
    }
    if (entry.fixturePath.trim() === '') {
      problems.push(`${key}: fixturePath must be non-empty.`)
    }
    if (parseToolsVersionTuple(entry.minToolsVersion) === undefined) {
      problems.push(`${key}: invalid minToolsVersion "${entry.minToolsVersion}".`)
    }
  }
  return problems
}

export const ORACLE_ONLY_OMW_ACTIONS = ['Approve', 'Share', 'Unshare', 'Publish'] as const

export interface StudioCapabilityReport {
  readonly toolsVersion: string
  readonly toolsVersionKnown: boolean
  readonly debuggerSupported: boolean
  readonly omwCreateAuthority: boolean
  readonly omwReserveAuthority: boolean
  readonly omwPublishAuthority: boolean
  readonly oracleOnlyActions: readonly (typeof ORACLE_ONLY_OMW_ACTIONS)[number][]
  readonly notes: readonly string[]
}

/**
 * Probes live Orchestrator Studio version & action security capabilities and explicitly labels
 * Oracle-only OMW promotion actions (`Approve`, `Share`, `Unshare`, `Publish`).
 */
export async function probeStudioCapabilities(
  client: Pick<StudioReadClient, 'getStudioVersion' | 'getActionSecurity'>,
): Promise<StudioCapabilityReport> {
  const notes: string[] = []
  let toolsVersion = 'unknown'
  try {
    const ver = await client.getStudioVersion()
    toolsVersion = ver.version.trim() || 'unknown'
  } catch (caught: unknown) {
    notes.push(
      `Studio version probe failed (${caught instanceof Error ? caught.message : String(caught)}); wire editors fail closed to read-only.`,
    )
  }
  const parsed = parseToolsVersionTuple(toolsVersion)
  const toolsVersionKnown = parsed !== undefined
  const debuggerSupported = parsed !== undefined && compareToolsVersions(parsed, [9, 2, 7, 0]) >= 0

  let omwCreateAuthority = false
  let omwReserveAuthority = false
  let omwPublishAuthority = false
  try {
    const sec = await client.getActionSecurity('ORCH')
    omwCreateAuthority = sec.createAuthority
    omwReserveAuthority = sec.reserveAuthority
    omwPublishAuthority = sec.publishAuthority
  } catch (caught: unknown) {
    notes.push(
      `Action security probe unavailable (${caught instanceof Error ? caught.message : String(caught)}); OMW write capabilities default to false.`,
    )
  }
  notes.push(
    `Oracle-only OMW actions (${ORACLE_ONLY_OMW_ACTIONS.join(', ')}) are performed in EnterpriseOne OMW Web / Orchestrator Studio.`,
  )
  return {
    toolsVersion,
    toolsVersionKnown,
    debuggerSupported,
    omwCreateAuthority,
    omwReserveAuthority,
    omwPublishAuthority,
    oracleOnlyActions: [...ORACLE_ONLY_OMW_ACTIONS],
    notes,
  }
}
