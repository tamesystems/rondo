// JD Edwards EnterpriseOne Orchestrator Studio UDO catalog domain types & component registry.
// Derived from EnterpriseOne 9.2.26.2 Orchestrator Studio component mappings.

/**
 * Top-level EnterpriseOne User Defined Object (UDO) type codes managed by Orchestrator Studio.
 *
 * @public
 */
export type StudioUdoType =
  | 'ORCH'
  | 'NTF'
  | 'SCHEDULE'
  | 'SREQ'
  | 'CONNECTIONS'
  | 'XREF'
  | 'RULE'
  | 'WORKFLOW'
  | 'WIDGET'
  | 'LEX'
  | 'WLST'

/**
 * EnterpriseOne UDO subtype codes refining composite UDO types such as `SREQ` and `WLST`.
 *
 * @public
 */
export type StudioUdoSubtype =
  | 'FORM_REQUEST'
  | 'DATA_REQUEST'
  | 'CONNECTOR'
  | 'CUSTOM'
  | 'REPORT'
  | 'MESSAGE'
  | 'CONNECTION'
  | 'RULE'
  | 'WORKFLOW'
  | 'WATCHLISTS'
  | 'ATTACHMENTS'

/**
 * Canonical identifiers for all 19 EnterpriseOne Orchestrator Studio component families.
 *
 * @public
 */
export type StudioComponentId =
  | 'orchestration'
  | 'notification'
  | 'schedule'
  | 'form_request'
  | 'data_request'
  | 'connector'
  | 'custom_request'
  | 'report'
  | 'message'
  | 'connection'
  | 'cross_reference'
  | 'rule'
  | 'workflow'
  | 'widget'
  | 'logic_extension'
  | 'whitelist'
  | 'watchlist_request'
  | 'attachment_request'
  | 'jet_development'

/**
 * Registry metadata describing a single Orchestrator Studio component family.
 *
 * @public
 */
export interface StudioComponentDescriptor {
  readonly id: StudioComponentId
  readonly label: string
  readonly shortLabel: string
  readonly udoType: StudioUdoType
  readonly udoSubtype?: StudioUdoSubtype | undefined
  readonly studioModule: string
  readonly group: 'core' | 'service_request' | 'integration' | 'governance'
}

/**
 * Complete registry of all 19 EnterpriseOne 9.2.26.2 Orchestrator Studio component families.
 *
 * @public
 */
export const STUDIO_COMPONENTS: readonly StudioComponentDescriptor[] = [
  {
    id: 'orchestration',
    label: 'Orchestrations',
    shortLabel: 'Orch',
    udoType: 'ORCH',
    studioModule: 'orchestrations',
    group: 'core',
  },
  {
    id: 'form_request',
    label: 'Form Requests',
    shortLabel: 'Form',
    udoType: 'SREQ',
    udoSubtype: 'FORM_REQUEST',
    studioModule: 'formrequests',
    group: 'service_request',
  },
  {
    id: 'data_request',
    label: 'Data Requests',
    shortLabel: 'Data',
    udoType: 'SREQ',
    udoSubtype: 'DATA_REQUEST',
    studioModule: 'datarequests',
    group: 'service_request',
  },
  {
    id: 'rule',
    label: 'Rules',
    shortLabel: 'Rule',
    udoType: 'RULE',
    udoSubtype: 'RULE',
    studioModule: 'rules',
    group: 'core',
  },
  {
    id: 'logic_extension',
    label: 'Logic Extensions',
    shortLabel: 'LEX',
    udoType: 'LEX',
    studioModule: 'logicextensions',
    group: 'core',
  },
  {
    id: 'connector',
    label: 'Connectors',
    shortLabel: 'Conn',
    udoType: 'SREQ',
    udoSubtype: 'CONNECTOR',
    studioModule: 'connectors',
    group: 'integration',
  },
  {
    id: 'custom_request',
    label: 'Custom Requests',
    shortLabel: 'Custom',
    udoType: 'SREQ',
    udoSubtype: 'CUSTOM',
    studioModule: 'customs',
    group: 'service_request',
  },
  {
    id: 'report',
    label: 'Reports (UBE)',
    shortLabel: 'UBE',
    udoType: 'SREQ',
    udoSubtype: 'REPORT',
    studioModule: 'reports',
    group: 'service_request',
  },
  {
    id: 'message',
    label: 'Messages',
    shortLabel: 'Msg',
    udoType: 'SREQ',
    udoSubtype: 'MESSAGE',
    studioModule: 'messages',
    group: 'service_request',
  },
  {
    id: 'notification',
    label: 'Notifications',
    shortLabel: 'Notify',
    udoType: 'NTF',
    studioModule: 'notifications',
    group: 'core',
  },
  {
    id: 'schedule',
    label: 'Schedules',
    shortLabel: 'Sched',
    udoType: 'SCHEDULE',
    studioModule: 'schedules',
    group: 'governance',
  },
  {
    id: 'connection',
    label: 'Connections',
    shortLabel: 'Endpoint',
    udoType: 'CONNECTIONS',
    udoSubtype: 'CONNECTION',
    studioModule: 'connections',
    group: 'integration',
  },
  {
    id: 'cross_reference',
    label: 'Cross References',
    shortLabel: 'XRef',
    udoType: 'XREF',
    studioModule: 'crossreferences',
    group: 'integration',
  },
  {
    id: 'whitelist',
    label: 'White Lists',
    shortLabel: 'Allow',
    udoType: 'WLST',
    studioModule: 'whitelists',
    group: 'integration',
  },
  {
    id: 'watchlist_request',
    label: 'Watchlist Requests',
    shortLabel: 'Watch',
    udoType: 'SREQ',
    udoSubtype: 'WATCHLISTS',
    studioModule: 'watchlists',
    group: 'service_request',
  },
  {
    id: 'attachment_request',
    label: 'Attachment Requests',
    shortLabel: 'Attach',
    udoType: 'SREQ',
    udoSubtype: 'ATTACHMENTS',
    studioModule: 'attachments',
    group: 'service_request',
  },
  {
    id: 'workflow',
    label: 'Workflows',
    shortLabel: 'WF',
    udoType: 'WORKFLOW',
    udoSubtype: 'WORKFLOW',
    studioModule: 'workflows',
    group: 'governance',
  },
  {
    id: 'widget',
    label: 'Widgets',
    shortLabel: 'Widget',
    udoType: 'WIDGET',
    studioModule: 'widgets',
    group: 'governance',
  },
  {
    id: 'jet_development',
    label: 'JET Development',
    shortLabel: 'JET',
    udoType: 'WLST',
    udoSubtype: 'FORM_REQUEST',
    studioModule: 'jetdevs',
    group: 'governance',
  },
] as const

/**
 * Normalized UDO lifecycle status across EnterpriseOne OMW and Orchestrator Studio.
 *
 * @public
 */
export type UdoLifecycleState =
  | 'inactive'
  | 'draft'
  | 'personal'
  | 'reserved'
  | 'pendingApproval'
  | 'rework'
  | 'shared'
  | 'unknown'

/**
 * Normalized catalog entry for a single UDO returned by Orchestrator Studio tree listings.
 *
 * @public
 */
export interface UdoCatalogItem {
  readonly componentId: StudioComponentId
  readonly udoType: StudioUdoType
  readonly udoSubtype?: StudioUdoSubtype | undefined
  readonly omwObjectName: string
  readonly name: string
  readonly description: string
  readonly productCode: string
  readonly category?: string | undefined
  readonly group: string
  readonly lifecycle: UdoLifecycleState
  readonly updatedAt?: string | undefined
  readonly owner?: string | undefined
  readonly isDuplicate?: boolean | undefined
}

/**
 * EnterpriseOne UDO action security permissions returned by `/udo/getActionSecurity`.
 *
 * @public
 */
export interface UdoActionSecurity {
  readonly udoType: string
  readonly objectTypeEnabled: boolean
  readonly createAuthority: boolean
  readonly reserveAuthority: boolean
  readonly publishAuthority: boolean
}

/**
 * Directed dependency edge between two EnterpriseOne UDOs (`uses` or `usedBy`).
 *
 * @public
 */
export interface UdoDependencyRef {
  readonly direction: 'uses' | 'usedBy'
  readonly omwObjectName: string
  readonly name: string
  readonly udoType: string
  readonly udoSubtype?: string | undefined
  readonly description?: string | undefined
  readonly lifecycle?: UdoLifecycleState | undefined
}

/**
 * Studio server release and thread-pool metadata returned by `/getStudioVersion`.
 *
 * @public
 */
export interface StudioVersionInfo {
  readonly version: string
  readonly defaultThreads?: string | undefined
  readonly maxThreads?: string | undefined
}

/**
 * Summary of an AIS OpenAPI v3 operation extracted from `/jderest/v3/open-api-catalog3`.
 *
 * @public
 */
export interface OpenApiOperationSummary {
  readonly path: string
  readonly method: string
  readonly summary?: string | undefined
  readonly description?: string | undefined
  readonly requestProperties: readonly string[]
  readonly responseProperties: readonly string[]
}

const DEFAULT_COMPONENT: StudioComponentDescriptor = {
  id: 'orchestration',
  label: 'Orchestrations',
  shortLabel: 'Orch',
  udoType: 'ORCH',
  studioModule: 'orchestrations',
  group: 'core',
}

/**
 * Looks up a `StudioComponentDescriptor` by canonical `StudioComponentId`.
 *
 * @public
 */
export function findComponentDescriptor(id: StudioComponentId): StudioComponentDescriptor {
  return STUDIO_COMPONENTS.find((c) => c.id === id) ?? DEFAULT_COMPONENT
}

/**
 * Matches an EnterpriseOne `udoType` and optional `udoSubtype` to a registered Studio component family.
 *
 * @public
 */
export function matchComponentByUdo(
  udoType: string,
  udoSubtype?: string,
): StudioComponentDescriptor | undefined {
  const normType = udoType.trim().toUpperCase()
  const normSub = udoSubtype?.trim().toUpperCase()
  const candidates = STUDIO_COMPONENTS.filter((c) => c.udoType === normType)
  return (
    candidates.find((c) => c.udoSubtype === (normSub || undefined)) ??
    candidates.find((c) => c.udoSubtype === undefined) ??
    (candidates.length === 1 ? candidates[0] : undefined)
  )
}

const LIFECYCLE_PATTERNS: readonly (readonly [RegExp, UdoLifecycleState])[] = [
  [/inactive|disabled/, 'inactive'],
  [/draft|local/, 'draft'],
  [/personal|in progress/, 'personal'],
  [/reserv/, 'reserved'],
  [/rework|reject/, 'rework'],
  [/pending|approval|request/, 'pendingApproval'],
  [/shared|public|approved/, 'shared'],
]

const NUMERIC_LIFECYCLE_MAP: Readonly<Record<string, UdoLifecycleState>> = {
  '0': 'personal',
  '1': 'pendingApproval',
  '2': 'rework',
  '3': 'reserved',
  '4': 'shared',
}

/**
 * Normalizes a numeric or text EnterpriseOne UDO group/status into a canonical `UdoLifecycleState`.
 *
 * @public
 */
export function normalizeLifecycleState(
  groupOrStatus: string | number | undefined,
): UdoLifecycleState {
  const raw = (groupOrStatus === undefined ? '' : String(groupOrStatus)).trim().toLowerCase()
  if (raw === '' || raw === 'unknown') {
    return 'unknown'
  }
  const numeric = Object.hasOwn(NUMERIC_LIFECYCLE_MAP, raw) ? NUMERIC_LIFECYCLE_MAP[raw] : undefined
  if (numeric !== undefined) {
    return numeric
  }
  for (const [pattern, state] of LIFECYCLE_PATTERNS) {
    if (pattern.test(raw)) {
      return state
    }
  }
  return 'unknown'
}

/**
 * Formats a `UdoLifecycleState` as a human-readable label.
 *
 * @public
 */
export function formatLifecycleLabel(state: UdoLifecycleState): string {
  switch (state) {
    case 'inactive':
      return 'Inactive'
    case 'draft':
      return 'Local Draft'
    case 'personal':
      return 'Personal'
    case 'reserved':
      return 'Reserved'
    case 'pendingApproval':
      return 'Pending Approval'
    case 'rework':
      return 'Rework'
    case 'shared':
      return 'Shared'
    case 'unknown':
      return 'Unknown'
  }
}

/** @public */
export type StudioReadCoverageStatus =
  | 'ok'
  | 'empty'
  | 'denied'
  | 'unreachable'
  | 'malformed'
  | 'truncated'
/** @public */
export type StudioReadProvenance = 'live' | 'sample'
/** @public */
export interface StudioReadCoverage {
  readonly status: StudioReadCoverageStatus
  readonly skippedCount: number
  readonly diagnostic: string
  readonly scope: string
  readonly provenance: StudioReadProvenance
  readonly direction?: 'forward' | 'reverse' | 'both' | undefined
}
/** @public */
export interface StudioReadCoverageResult<T> {
  readonly items: readonly T[]
  readonly coverage: StudioReadCoverage
}
