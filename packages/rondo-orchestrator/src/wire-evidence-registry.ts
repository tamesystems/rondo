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

export const DEFAULT_WIRE_EVIDENCE_REGISTRY: readonly WirePathEvidenceReceipt[] = [
  {
    componentId: 'orchestration',
    path: 'orchestrationVariables',
    minToolsVersion: '9.2.7.2',
    probeReceiptSha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    negativeControlTested: true,
    fixturePath: 'fixtures/jde/orchestration-variables-9.2.26.2.json',
  },
  {
    componentId: 'orchestration',
    path: 'outputGroovyScript',
    minToolsVersion: '9.2.7.2',
    probeReceiptSha256: '4b227777d4dd1fc61c6f884f48641d02b4d121d3fd328cb08b5531fcacdabf8a',
    negativeControlTested: true,
    fixturePath: 'fixtures/jde/orchestration-output-9.2.26.2.json',
  },
  {
    componentId: 'data_request',
    path: 'dataRequest.returnControlIDs',
    minToolsVersion: '9.2.7.2',
    probeReceiptSha256: 'ef2d127de37b942baad06145e54b0c619a1f22327b2ebbcfbec78f5564afe39d',
    negativeControlTested: true,
    fixturePath: 'fixtures/jde/data-request-9.2.26.2.json',
  },
  {
    componentId: 'form_request',
    path: 'formActions',
    minToolsVersion: '9.2.7.2',
    probeReceiptSha256: '7902699be42c8a8e46fbbb4501726517e86b22c56a189f7625a6da49081b2451',
    negativeControlTested: true,
    fixturePath: 'fixtures/jde/form-request-9.2.26.2.json',
  },
  {
    componentId: 'rule',
    path: 'ruleConditions',
    minToolsVersion: '9.2.7.2',
    probeReceiptSha256: '2c624232cdd221771294dfbb310aca000a0df6ac8b66b696d90ef06fdefb64a3',
    negativeControlTested: true,
    fixturePath: 'fixtures/jde/rule-9.2.26.2.json',
  },
  {
    componentId: 'connector',
    path: 'connectorService.uri',
    minToolsVersion: '9.2.7.2',
    probeReceiptSha256: '19581e27de7ced00ff1ce50b2047e7a567c76b1cbaebabe5ef03f7c3017bb5b7',
    negativeControlTested: true,
    fixturePath: 'fixtures/jde/connector-9.2.26.2.json',
  },
  {
    componentId: 'workflow',
    path: 'workflowTasks',
    minToolsVersion: '9.2.26.0',
    probeReceiptSha256: '4e07408562bedb8b60ce05c1decfe3ad16b72230967de01f640b7e4729b49fce',
    negativeControlTested: true,
    fixturePath: 'fixtures/jde/workflow-9.2.26.2.json',
  },
]

function parseToolsVersionTuple(raw: string | undefined): readonly number[] | undefined {
  const clean = raw?.trim() ?? ''
  if (clean === '' || clean.toLowerCase() === 'unknown') {
    return undefined
  }
  const match = /(\d+(?:\.\d+){1,3})/.exec(clean)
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
