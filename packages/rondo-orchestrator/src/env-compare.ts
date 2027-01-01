import { createAisTokenAuthClient, type AisSessionExpiredError } from '@tamesystems/rondo-host'
import {
  compareEnvironmentClosure,
  type EnvClosureDiffEntry,
  type EnvCompareSource,
  type EnvComparisonReport,
  type EnvDriftHazard,
  type EnvUdoDiffStatus,
  type OmwPromotionManifest,
  type UdoSnapshotRecord,
} from '@tamesystems/jde-orchestrator'

import { createOfflineStudioClient } from './sample-studio.ts'
import {
  createStudioReadClient,
  STUDIO_AUTH_DEVICE,
  type FetchLike,
  type StudioReadClient,
} from './studio-client.ts'
import { normalizeLifecycleState, type StudioUdoType } from './udo-catalog.ts'

export {
  compareEnvironmentClosure,
  compareUdoSnapshotPair,
  type CompareEnvironmentClosureOptions,
  type EnvClosureDiffEntry,
  type EnvCompareSource,
  type EnvComparisonReport,
  type EnvDependencyRead,
  type EnvDependencyNode,
  type EnvDriftHazard,
  type EnvSupplementalDependency,
  type EnvUdoDiffStatus,
  type OmwPromotionManifest,
  type OmwPromotionObject,
  type UdoSnapshotRecord,
} from '@tamesystems/jde-orchestrator'

export type EnvCompareProvenance = 'live-ais' | 'snapshot' | 'offline-sample'

export interface ConnectLiveTargetEnvOptions {
  readonly endpoint: string
  readonly environment: string
  readonly username: string
  readonly password?: string | undefined
  readonly token?: string | undefined
  readonly role?: string | undefined
  readonly deviceName?: string | undefined
  readonly timeoutMs?: number | undefined
  readonly allowInsecureHttp?: boolean | undefined
  readonly fetch?: FetchLike | undefined
  readonly onSessionExpired?: ((error: AisSessionExpiredError) => void) | undefined
}

export interface LiveTargetEnvConnection {
  readonly client: StudioReadClient
  readonly disconnect: () => Promise<void>
  readonly requestedEnvironment: string
  readonly confirmedEnvironment: string | undefined
  readonly environmentConfirmed: boolean
}

export interface TargetEnvSnapshotBundle {
  readonly environment: string
  readonly objects:
    | readonly UdoSnapshotRecord[]
    | Readonly<Record<string, UdoSnapshotRecord | Readonly<Record<string, unknown>>>>
}

export interface SnapshotTargetEnvClient extends EnvCompareSource {
  readonly objectCount: number
  readonly format: 'bundle' | 'manifest'
}

const isRec = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v)
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')
function req(cond: unknown, msg: string): asserts cond {
  if (!cond) {
    throw new Error(msg)
  }
}

const ENVELOPE_STRING_FIELDS = ['description', 'productCode', 'category', 'udoSubtype'] as const

function pickEnvelopeStrings(info: Record<string, unknown> | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  if (!info) {
    return out
  }
  for (const key of ENVELOPE_STRING_FIELDS) {
    const val = info[key]
    if (typeof val === 'string') {
      out[key] = val
    }
  }
  return out
}

function toRecord(
  id: string,
  metaData: Record<string, unknown>,
  info?: Record<string, unknown>,
  explicitType?: string,
): UdoSnapshotRecord {
  const lc = info?.['lifecycle']
  return {
    omwObjectName: id,
    name: str(info?.['name']) || str(metaData['name']) || id,
    udoType: explicitType || str(info?.['udoType']) || str(metaData['udoType']) || 'ORCH',
    lifecycle: normalizeLifecycleState(
      typeof lc === 'string' || typeof lc === 'number' ? lc : 'shared',
    ),
    metaData,
    ...pickEnvelopeStrings(info),
  } as UdoSnapshotRecord
}

function splitRollbackKey(rawKey: string): { explicitType: string; id: string } {
  const trimmed = rawKey.trim()
  const sep = trimmed.indexOf(':')
  if (sep > 0 && sep < trimmed.length - 1) {
    return { explicitType: trimmed.slice(0, sep).trim(), id: trimmed.slice(sep + 1).trim() }
  }
  return { explicitType: '', id: trimmed }
}

function parseManifest(raw: Record<string, unknown>) {
  req(raw['status'] === undefined || raw['status'] === 'ready', 'Use a ready promotion manifest.')
  const environment = str(raw['targetEnv'])
  const rollback = raw['rollbackSnapshots']
  req(environment !== '' && isRec(rollback), 'Manifest requires targetEnv and rollbackSnapshots.')
  const promo = Array.isArray(raw['objectsToPromote']) ? raw['objectsToPromote'].filter(isRec) : []
  const records = new Map<string, UdoSnapshotRecord>()
  const bare = new Map<string, UdoSnapshotRecord>()
  for (const [k, meta] of Object.entries(rollback)) {
    const { explicitType, id } = splitRollbackKey(k)
    req(id !== '' && isRec(meta), `Invalid rollbackSnapshot "${k}".`)
    const promoMatch = promo.find(
      (o) =>
        str(o['omwObjectName']) === id && (!explicitType || str(o['udoType']) === explicitType),
    )
    const rec = toRecord(id, meta, promoMatch, explicitType || undefined)
    records.set(`${rec.udoType}:${rec.omwObjectName}`, rec)
    if (!explicitType) {
      bare.set(id, rec)
    }
  }
  return { environment, format: 'manifest' as const, records, bare }
}

function addBundleEntry(
  records: Map<string, UdoSnapshotRecord>,
  bare: Map<string, UdoSnapshotRecord>,
  label: string,
  item: unknown,
  fromArray: boolean,
): void {
  req(isRec(item), `Snapshot object "${label}" must be a JSON object.`)
  const id = str(item['omwObjectName']) || (fromArray ? '' : label.trim())
  req(id !== '', `Snapshot object at ${label} is missing omwObjectName.`)
  const hasMeta = fromArray || Object.hasOwn(item, 'metaData')
  const rawMeta = hasMeta ? item['metaData'] : item
  const meta: unknown = typeof rawMeta === 'string' ? JSON.parse(rawMeta) : rawMeta
  req(isRec(meta), `Snapshot "${id}" is missing a valid metaData object.`)
  const rec = toRecord(id, meta, hasMeta ? item : undefined)
  records.set(`${rec.udoType}:${rec.omwObjectName}`, rec)
  if (!str(item['udoType'])) {
    bare.set(id, rec)
  }
}

function parseBundle(raw: Record<string, unknown>) {
  const environment = str(raw['environment'])
  const rawObjects = raw['objects']
  req(
    Object.hasOwn(raw, 'objects') &&
      environment !== '' &&
      (Array.isArray(rawObjects) || isRec(rawObjects)),
    'Expected { environment, objects } bundle or OMW manifest with rollbackSnapshots.',
  )
  const list = Array.isArray(rawObjects)
    ? rawObjects.map((item: unknown, i) => [`index ${i}`, item, true] as const)
    : Object.entries(rawObjects as Record<string, unknown>).map(([k, v]) => [k, v, false] as const)
  const records = new Map<string, UdoSnapshotRecord>()
  const bare = new Map<string, UdoSnapshotRecord>()
  for (const [label, item, fromArray] of list) {
    addBundleEntry(records, bare, label, item, fromArray)
  }
  return { environment, format: 'bundle' as const, records, bare }
}

async function loginTargetSession(
  options: ConnectLiveTargetEnvOptions,
  params: {
    readonly endpoint: string
    readonly environment: string
    readonly username: string
    readonly role: string | undefined
    readonly deviceName: string
    readonly allowInsecureHttp: boolean
  },
) {
  const password = options.password ?? ''
  req(password !== '', 'Enter the EnterpriseOne password for the target.')
  const auth = createAisTokenAuthClient({
    baseUrl: params.endpoint,
    environment: params.environment,
    role: params.role,
    deviceName: params.deviceName,
    timeoutMs: options.timeoutMs,
    allowInsecureHttp: params.allowInsecureHttp,
    fetch: options.fetch,
  })
  const logged = await auth.login({
    username: params.username,
    password,
    environment: params.environment,
    role: params.role,
  })
  let loggedOut = false
  const confirmedEnvironment = logged.user.environment?.trim() || undefined
  return {
    session: {
      endpoint: logged.endpoint,
      token: logged.token,
      username: logged.user.userId,
      environment: confirmedEnvironment ?? params.environment,
      role: logged.user.role ?? params.role ?? '*ALL',
      deviceName: logged.deviceName,
    },
    disconnect: async () => {
      if (!loggedOut) {
        loggedOut = true
        await auth.logout(logged).catch((e: unknown) => {
          loggedOut = false
          throw e
        })
      }
    },
    requestedEnvironment: params.environment,
    confirmedEnvironment,
    environmentConfirmed: confirmedEnvironment !== undefined,
  }
}

async function resolveTargetSession(
  options: ConnectLiveTargetEnvOptions,
  allowInsecureHttp: boolean,
) {
  const endpoint = options.endpoint.trim()
  const environment = options.environment.trim()
  const username = options.username.trim()
  const role = options.role?.trim() || undefined
  const deviceName = options.deviceName?.trim() || STUDIO_AUTH_DEVICE
  if (options.token !== undefined) {
    const token = options.token.trim()
    req(token !== '', 'Enter a pre-issued EnterpriseOne AIS session token.')
    return {
      session: { endpoint, token, username, environment, role: role ?? '*ALL', deviceName },
      disconnect: async () => {},
      requestedEnvironment: environment,
      confirmedEnvironment: undefined,
      environmentConfirmed: false,
    }
  }
  return loginTargetSession(options, {
    endpoint,
    environment,
    username,
    role,
    deviceName,
    allowInsecureHttp,
  })
}

/** Authenticates read-only against a live AIS target via tokenrequest or a pre-issued token. */
export async function connectLiveTargetEnvClient(
  options: ConnectLiveTargetEnvOptions,
): Promise<LiveTargetEnvConnection> {
  req(
    options.endpoint.trim() !== '' &&
      options.environment.trim() !== '' &&
      options.username.trim() !== '',
    'Enter target AIS URL, environment, and EnterpriseOne user ID.',
  )
  const allowInsecureHttp =
    options.allowInsecureHttp ??
    /^http:\/\/(?:localhost|127\.0\.0\.1)\b/i.test(options.endpoint.trim())
  const { session, disconnect, requestedEnvironment, confirmedEnvironment, environmentConfirmed } =
    await resolveTargetSession(options, allowInsecureHttp)
  const client = createStudioReadClient({
    session,
    timeoutMs: options.timeoutMs,
    allowInsecureHttp,
    fetch: options.fetch,
    onSessionExpired: options.onSessionExpired,
  })
  return {
    client,
    disconnect,
    requestedEnvironment,
    confirmedEnvironment,
    environmentConfirmed,
  }
}

/** Parses a target snapshot bundle or OmwPromotionManifest JSON into an offline EnvCompareSource. */
export function createSnapshotTargetEnvClient(
  input: string | TargetEnvSnapshotBundle | OmwPromotionManifest,
): SnapshotTargetEnvClient {
  let raw: unknown = input
  if (typeof input === 'string') {
    req(input.trim() !== '', 'Paste a target snapshot or OMW promotion manifest JSON.')
    try {
      raw = JSON.parse(input) as unknown
    } catch (e: unknown) {
      throw new Error(
        `Malformed target snapshot JSON: ${e instanceof Error ? e.message : String(e)}`,
      )
    }
  }
  req(isRec(raw), 'Target snapshot JSON must be a bundle or OMW manifest object.')
  const parsed = Object.hasOwn(raw, 'rollbackSnapshots') ? parseManifest(raw) : parseBundle(raw)
  return {
    environment: parsed.environment,
    objectCount: parsed.records.size,
    format: parsed.format,
    async getSingleUdo(udoType: StudioUdoType, omwObjectName: string): Promise<UdoSnapshotRecord> {
      const found =
        parsed.records.get(`${udoType}:${omwObjectName}`) ?? parsed.bare.get(omwObjectName)
      if (found === undefined) {
        throw Object.assign(
          new Error(`${omwObjectName} not found in snapshot (${parsed.environment})`),
          { code: 'UDO_NOT_FOUND', udoType, omwObjectName },
        )
      }
      return {
        ...found,
        udoType,
        metaData: structuredClone(found.metaData),
      }
    },
    async getDependencies() {
      return []
    },
    async getDependenciesWithCoverage(type, id) {
      return {
        items: [],
        coverage: {
          provenance: 'snapshot',
          status: 'truncated',
          scope: `${type}/${id}`,
          skippedCount: 0,
          diagnostic:
            'The snapshot does not include a dependency list. Check dependencies in Studio before promotion.',
        },
      }
    },
  }
}

/**
 * Offline simulated target environment (`JPY920`, `JPD920`, or custom env code) with realistic baseline drift so
 * teams can preview DV ↔ PY ↔ PD promotion diffs without connecting to two live AIS servers.
 */
export function createOfflineTargetEnvClient(targetEnv = 'JPY920'): StudioReadClient {
  const base = createOfflineStudioClient()
  return {
    ...base,
    environment: targetEnv,
    async getSingleUdo(udoType, omwObjectName) {
      // Simulate new UDOs that haven't been promoted to PY/PD yet
      if (
        omwObjectName === 'LEX_260101030' ||
        omwObjectName === 'SREQ_260101025' ||
        (targetEnv === 'JPD920' && omwObjectName === 'NTF_260101013')
      ) {
        throw Object.assign(new Error(`${omwObjectName} not found in ${targetEnv}`), {
          code: 'UDO_NOT_FOUND',
          udoType,
          omwObjectName,
        })
      }
      const orig = await base.getSingleUdo(udoType, omwObjectName)
      // Simulate realistic drift on P4113 Form Request or main Orchestration in PY/PD
      if (omwObjectName === 'SREQ_260101012' || omwObjectName === 'ORCH_260101001') {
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

export interface CompareEnvironmentChainOptions {
  readonly stages: readonly EnvCompareSource[]
  readonly rootUdoType: StudioUdoType
  readonly rootOmwObjectName: string
  readonly maxDepth?: number | undefined
  readonly strictReadiness?: boolean | undefined
  readonly generatedAt?: string | undefined
}

export interface EnvChainMatrixRow {
  readonly omwObjectName: string
  readonly name: string
  readonly udoType: string
  readonly byHop: Readonly<Record<string, EnvUdoDiffStatus>>
}

export interface EnvChainComparisonReport {
  readonly kind: 'chain'
  readonly rootOmwObjectName: string
  readonly stages: readonly string[]
  readonly hops: readonly EnvComparisonReport[]
  readonly matrix: readonly EnvChainMatrixRow[]
  readonly hazards: readonly EnvDriftHazard[]
  readonly readyToPromote: boolean
  readonly markdownReport: string
}

function isChainReport(
  report: EnvComparisonReport | EnvChainComparisonReport,
): report is EnvChainComparisonReport {
  return 'kind' in report && report.kind === 'chain'
}

function formatPairCncMarkdown(report: EnvComparisonReport): string {
  const lines = [
    `# CNC Environment Comparison Report — ${report.manifest.rootName} (${report.rootOmwObjectName})`,
    '',
    `- **Route:** \`${report.sourceEnv}\` → \`${report.targetEnv}\``,
    `- **Generated:** \`${report.manifest.generatedAt}\``,
    `- **Promotion readiness:** ${report.readyToPromote ? 'READY' : 'BLOCKED'}`,
    `- **Truncated:** ${report.truncated ? 'YES' : 'NO'}`,
    `- **Total objects compared:** ${report.entries.length}`,
    '',
    '## Hazards',
    ...(report.hazards.length === 0
      ? ['- None']
      : report.hazards.map(
          (h) => `- **[${h.severity.toUpperCase()}] ${h.code}** (\`${h.udoName}\`): ${h.message}`,
        )),
    '',
    '## Object Diff Summary',
    '| OMW ID | Name | Type | Status | OMW Action | Changes |',
    '|---|---|---|---|---|---|',
    ...report.entries.map((e) => {
      if (e.status === 'unverified') {
        return `| \`${e.omwObjectName}\` | ${e.name} | ${e.udoType} | unverified | withheld | Not verified |`
      }
      const action =
        report.manifest.objectsToPromote.find((o) => o.omwObjectName === e.omwObjectName)?.action ??
        'skip'
      const changes = e.fieldDiffs.map((d) => d.summary).join('; ') || 'None'
      return `| \`${e.omwObjectName}\` | ${e.name} | ${e.udoType} | ${e.status} | ${action} | ${changes.replaceAll('|', '\\|')} |`
    }),
  ]
  return lines.join('\n')
}

/** Formats either a pairwise or multi-stage (DV → PY → PD) comparison report as a CNC Markdown change-control document. */
export function formatCncCompareReportMarkdown(
  report: EnvComparisonReport | EnvChainComparisonReport,
): string {
  if (!isChainReport(report)) {
    return formatPairCncMarkdown(report)
  }
  const hopKeys = report.hops.map((h) => `${h.sourceEnv}->${h.targetEnv}`)
  const lines = [
    `# CNC Multi-Environment Chain Report — ${report.rootOmwObjectName}`,
    '',
    `- **Promotion chain:** \`${report.stages.join('` → `')}\``,
    `- **Chain readiness:** ${report.readyToPromote ? 'READY' : 'BLOCKED'}`,
    `- **Total hazards:** ${report.hazards.length}`,
    '',
    '## Stage Matrix',
    `| OMW ID | Name | Type | ${hopKeys.join(' | ')} |`,
    `|---|---|---|${hopKeys.map(() => '---').join('|')}|`,
    ...report.matrix.map(
      (row) =>
        `| \`${row.omwObjectName}\` | ${row.name} | ${row.udoType} | ${hopKeys.map((k) => row.byHop[k] ?? '—').join(' | ')} |`,
    ),
    '',
    '## Hazards Across Chain',
    ...(report.hazards.length === 0
      ? ['- None']
      : report.hazards.map(
          (h) => `- **[${h.severity.toUpperCase()}] ${h.code}** (\`${h.udoName}\`): ${h.message}`,
        )),
  ]
  return lines.join('\n')
}

function buildChainMatrix(hops: readonly EnvComparisonReport[]): readonly EnvChainMatrixRow[] {
  const byKey = new Map<
    string,
    {
      omwObjectName: string
      name: string
      udoType: string
      byHop: Record<string, EnvUdoDiffStatus>
    }
  >()
  for (const hop of hops) {
    const hopKey = `${hop.sourceEnv}->${hop.targetEnv}`
    for (const entry of hop.entries as readonly EnvClosureDiffEntry[]) {
      const key = `${entry.udoType}:${entry.omwObjectName}`
      const existing = byKey.get(key) ?? {
        omwObjectName: entry.omwObjectName,
        name: entry.name,
        udoType: entry.udoType,
        byHop: {},
      }
      existing.byHop[hopKey] = entry.status
      byKey.set(key, existing)
    }
  }
  return [...byKey.values()].sort((a, b) => a.omwObjectName.localeCompare(b.omwObjectName))
}

/** Compares a UDO closure across an ordered environment chain (e.g. DV → PY → PD) and builds a unified stage matrix and CNC report. */
export async function compareEnvironmentChain(
  options: CompareEnvironmentChainOptions,
): Promise<EnvChainComparisonReport> {
  req(options.stages.length >= 2, 'Chain comparison requires at least 2 environments.')
  const hops: EnvComparisonReport[] = []
  for (let i = 0; i < options.stages.length - 1; i++) {
    const sourceClient = options.stages[i]
    const targetClient = options.stages[i + 1]
    if (!sourceClient || !targetClient) {
      continue
    }
    hops.push(
      await compareEnvironmentClosure({
        sourceClient,
        targetClient,
        rootUdoType: options.rootUdoType,
        rootOmwObjectName: options.rootOmwObjectName,
        maxDepth: options.maxDepth,
        strictReadiness: options.strictReadiness,
        generatedAt: options.generatedAt,
      }),
    )
  }
  const matrix = buildChainMatrix(hops)
  const hazards = hops.flatMap((h) => h.hazards)
  const stages = options.stages.map((s) => s.environment)
  const readyToPromote = hops.every((h) => h.readyToPromote)
  const base: Omit<EnvChainComparisonReport, 'markdownReport'> = {
    kind: 'chain',
    rootOmwObjectName: options.rootOmwObjectName,
    stages,
    hops,
    matrix,
    hazards,
    readyToPromote,
  }
  return {
    ...base,
    markdownReport: formatCncCompareReportMarkdown({ ...base, markdownReport: '' }),
  }
}
