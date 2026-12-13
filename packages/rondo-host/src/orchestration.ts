import type { AISCapabilities, DiscoveredOrchestration } from './discover.ts'

// AIS orchestration boundary. Production delegates to the EnterpriseOne host bridge;
// development POSTs JSON through the dev-server proxy. Endpoint and credentials are deployment
// config and are never bundled.

export interface NameValue {
  name: string
  value: string
}

/**
 * Ordinary request shape: Oracle's standard input format. Grouped and email
 * payloads use its generic format.
 * @see https://docs.oracle.com/en/applications/jd-edwards/cross-product/9.2/eotos/supported-input-message-formats.html
 */
export interface InputsPayload {
  inputs: NameValue[]
}

/** Any JSON body accepted by an orchestration. Grouped and email payloads are flat objects. */
export type OrchestrationPayload = InputsPayload | Record<string, unknown>

export interface AISBinaryUploadPart {
  readonly fileName: string
  readonly mimeType: string
  readonly bytes: Uint8Array
  readonly fieldName?: string | undefined
}

export interface AISBinaryDownloadResult {
  readonly bytes: Uint8Array
  readonly mimeType: string
  readonly fileName: string
}

export interface AISServiceOptions {
  readonly version?: string | undefined
  readonly method?: 'GET' | 'POST' | undefined
  readonly path?: readonly string[] | undefined
  /** Optional multipart binary files (e.g. Media Object `/file/upload.ais`). */
  readonly files?: readonly AISBinaryUploadPart[] | undefined
  /** Optional multipart JSON payload field name (defaults to `'input'`, Media Object uses `'moAdd'`). */
  readonly payloadField?: string | undefined
  /** Set to `'binary'` for binary responses (Media Object `/file/download.ais`, UBE PDFs). */
  readonly responseType?: 'json' | 'binary' | undefined
}

export interface OrchestrationFileOptions {
  readonly isDownload?: boolean | undefined
}

export interface OrchestrationClient {
  invoke(orchestration: string, payload: OrchestrationPayload): Promise<unknown>
  /** Optional AIS service call (e.g. `DISCOVER_SERVICE = '/discover.ais'`, `DATA_SERVICE = '/dataservice.ais'`). */
  callAISService?(service: string, payload: unknown, options?: AISServiceOptions): Promise<unknown>
  /** Optional orchestration discovery via `/discover.ais`; Stacks never depend on it. */
  discover?(): Promise<DiscoveredOrchestration[]>
  /** Optional AIS server capability discovery via `/capabilities.ais`. */
  capabilities?(): Promise<AISCapabilities>
  /** Optional multipart file upload / binary download via `top.AISProxy.callOrchestrationHandleFiles`. */
  invokeWithFiles?(
    orchestration: string,
    payload: OrchestrationPayload,
    files: readonly File[] | null,
    options?: OrchestrationFileOptions,
  ): Promise<unknown>
}

export interface E1AppLaunchRequest {
  readonly appId: string
  readonly formId: string
  readonly version?: string | undefined
  readonly params?: Readonly<Record<string, string>> | undefined
  /** Optional JAS launch mode for 8-argument `top.runE1App` (defaults to `1`). */
  readonly mode?: number | undefined
  /** Optional saved query UDO name (`runE1AppWithQuery` / `runE1AppWithUDO`). */
  readonly queryId?: string | undefined
  /** Optional personal form UDO name (`runE1AppWithUDO`). */
  readonly personalFormId?: string | undefined
  /** Optional dynamic AIS ad-hoc query JSON forwarded to `runE1AppWithQuery`. */
  readonly adhocQueryJSON?: string | Readonly<Record<string, unknown>> | undefined
  /** Optional Watchlist UDO ID forwarded to `runE1AppFromWatchlist`. */
  readonly watchlistId?: string | undefined
}

export interface E1UbeLaunchRequest {
  readonly ubeId: string
  readonly version?: string | undefined
  readonly launchAction?: string | undefined
  readonly promptPO?: string | undefined
}

const E1_OBJECT_ID = /^[A-Za-z][A-Za-z0-9_]{1,15}$/
const E1_VERSION_ID = /^[A-Za-z0-9_]{1,15}$/

export function isValidE1AppId(value: string): boolean {
  return E1_OBJECT_ID.test(value.trim())
}

export function isValidE1FormId(value: string): boolean {
  return E1_OBJECT_ID.test(value.trim())
}

export function isValidE1Version(value: string): boolean {
  return E1_VERSION_ID.test(value.trim())
}

/** Validates an EnterpriseOne Form Interconnect target before calling `runE1App`. */
export function validateE1AppLaunch(request: E1AppLaunchRequest): string | undefined {
  if (!isValidE1AppId(request.appId)) {
    return 'Application ID must be a valid JD Edwards object name (for example P4210).'
  }
  if (!isValidE1FormId(request.formId)) {
    return 'Form ID must be a valid JD Edwards form name (for example W4210E).'
  }
  if (
    request.version !== undefined &&
    request.version.trim() !== '' &&
    !isValidE1Version(request.version)
  ) {
    return 'Version must contain only letters, numbers, and underscores (for example ZJDE0001).'
  }
  return undefined
}

/** Validates an EnterpriseOne batch report (UBE) target before calling `runE1UBE`. */
export function validateE1UbeLaunch(request: E1UbeLaunchRequest): string | undefined {
  if (!isValidE1AppId(request.ubeId)) {
    return 'Batch application ID must be a valid JD Edwards UBE name (for example R014021).'
  }
  if (
    request.version !== undefined &&
    request.version.trim() !== '' &&
    !isValidE1Version(request.version)
  ) {
    return 'Version must contain only letters, numbers, and underscores (for example XJDE0001).'
  }
  return undefined
}

/** Validates an EnterpriseOne Fast Path command before calling `top.doFastPath`. */
export function validateFastPathCommand(command: string): string | undefined {
  const clean = command.trim()
  if (!/^[A-Za-z0-9_./ -]{1,40}$/.test(clean)) {
    return 'Fast Path command must be a valid JD Edwards command (for example P4210, BV, or WSJ).'
  }
  return undefined
}

export interface UdoAuthority {
  readonly canCreate: boolean
  readonly canPublish: boolean
  readonly canReserve: boolean
}

export interface ActiveE1PageInfo {
  readonly omwObjectName?: string | undefined
  readonly prodCode?: string | undefined
  readonly name?: string | undefined
}

/** The host supplies the current user and optional EnterpriseOne profile preferences. */
export interface EnterpriseUser {
  userId: string
  userName?: string | undefined
  environment?: string | undefined
  /** Sign-in role reported by `top.getUserInfo().role` or `top.getLoginRole()` when available. */
  role?: string | undefined
  /** Effective JDE roles hydrated from `F95921` (`RLTOROLE`) for UI visibility ergonomics. */
  roles?: readonly string[] | undefined
  /** Address Book Number (AN8) reported by `top.getUserInfo().addressNumber`. */
  addressNumber?: string | undefined
  /** EnterpriseOne Tools Release / service pack reported by `top.getUserInfo().servicePack`. */
  servicePack?: string | undefined
  /** User locale, language, and display formatting preferences from `top.getUserInfo()`. */
  locale?: string | undefined
  country?: string | undefined
  language?: string | undefined
  dateFormat?: string | undefined
  dateSeparator?: string | undefined
  decimalFormat?: string | undefined
  timeZone?: string | undefined
  /** Right-to-left display preference reported by the EnterpriseOne shell. */
  isRtl?: boolean | undefined
  /** Accessibility mode reported by `jdeMenuParent` or `notificationsModel`. */
  accessibilityMode?: boolean | undefined
  /** Classic Page UDO authoring authority reported by `top.CHP_SP` (UI ergonomics only). */
  udoAuthority?: UdoAuthority | undefined
  /** Active Classic Page UDO identity reported by `top.CHP_SP.activeE1page`. */
  activePage?: ActiveE1PageInfo | undefined
}

/**
 * Verified EnterpriseOne Tools 9.2.26.2 `top.sendEmailRequest(emailJSON)` payload (`/jde/js/Form.js:10255`).
 * `recipients` is translated to Oracle's exact `emailReceipients` wire key by `@tamesystems/rondo-host`.
 */
export interface E1EmailRequest {
  readonly formTitle: string
  readonly parameterizedURL: string
  readonly recipients?: string | undefined
  readonly showParameterizedURL?: boolean | undefined
  readonly mailtoInNewWindow?: boolean | undefined
}

/**
 * Verified EnterpriseOne Tools 9.2.26.2 `top.sendMeetingInviteRequest(meetingInviteJSON)` payload
 * (`/jde/js/Form.js:10321`), which requests an `.ics` iCalendar invite from `/jde/SendMeetingInvite`.
 * `recipients` is translated to Oracle's exact `meetingInviteReceipients` wire key.
 */
export interface E1MeetingInviteRequest {
  readonly formTitle: string
  readonly parameterizedURL: string
  readonly recipients?: string | undefined
  readonly showParameterizedURL?: boolean | undefined
  readonly useThunderbird?: boolean | undefined
}

export interface EnterpriseOne {
  client: OrchestrationClient
  user: EnterpriseUser
  /** Optional native EnterpriseOne Form Interconnect launcher (`runE1App` / `runE1AppWithUDO` / `runE1AppWithQuery` / `runE1AppFromWatchlist`). */
  openApp?: ((request: E1AppLaunchRequest) => boolean) | undefined
  /** Optional native EnterpriseOne batch report launcher (`runE1UBE`). */
  runUbe?: ((request: E1UbeLaunchRequest) => boolean) | undefined
  /** Optional native EnterpriseOne Classic Page switcher (`launchE1Page`). */
  openPage?: ((pageKey: string, pageNav?: string) => boolean) | undefined
  /** Optional native EnterpriseOne Fast Path launcher (`doFastPath`). */
  openFastPath?: ((command: string) => boolean) | undefined
  /** Optional native EnterpriseOne Work Center / Message Center launcher (`openMessageCenter`). */
  openMessageCenter?: (() => boolean) | undefined
  /** Optional native EnterpriseOne Collaborate email request (`sendEmailRequest`, `/jde/js/Form.js:10255`). */
  sendE1Email?: ((request: E1EmailRequest) => boolean) | undefined
  /** Optional native EnterpriseOne iCalendar meeting invite (`sendMeetingInviteRequest`, `/jde/js/Form.js:10321`). */
  sendE1MeetingInvite?: ((request: E1MeetingInviteRequest) => boolean) | undefined
  /** Optional refresh for the shell's Recent Reports (submitted UBE jobs) menu (`syncRecentReports`). */
  syncRecentReports?: ((forceGoToDb?: boolean) => boolean) | undefined
  /** Optional outer-shell close guard (`setCloseMainWin`) paired with `beforeunload` during active batch writes. */
  setCloseGuard?: ((allowClose: boolean) => void) | undefined
  /** Optional CafeOne / Composite Page Form Interconnect reader (`getFormInterconnectById` / `ByDesc`). */
  readCafeOneInterconnect?:
    | ((keyOrId: string, byDescription?: boolean) => string | undefined)
    | undefined
  /**
   * Optional live CafeOne / Composite Page parent-row change subscription.
   * Fires whenever a same-origin EnterpriseOne parent frame posts updated Form Interconnect values
   * so embedded Stacks can refresh reactive resources without reloading the iframe.
   */
  subscribeCafeOneInterconnect?:
    | ((listener: (params: Readonly<Record<string, string>>) => void) => () => void)
    | undefined
}

export function toInputs(values: Record<string, string>): OrchestrationPayload {
  return { inputs: Object.entries(values).map(([name, value]) => ({ name, value })) }
}

/** Far more than any real orchestration returns, and short of what would stall the page. */
export const RESPONSE_CHARS_MAX = 10_000_000

/** How long to wait for any orchestration before treating its outcome as unknown. */
export const DEFAULT_TIMEOUT_MS = 120_000

/** The request may have reached JD Edwards, but the page can't tell what happened to it. */
export class OutcomeUnknownError extends Error {}

const MAY_HAVE_RUN = 'The request may still have been processed by EnterpriseOne.'

/** `problem` says what went wrong; the rest says why that doesn't mean the request failed. */
export function outcomeUnknown(problem: string, cause?: unknown): OutcomeUnknownError {
  return new OutcomeUnknownError(`${problem} ${MAY_HAVE_RUN}`, { cause })
}

export class OrchestrationTimeoutError extends OutcomeUnknownError {
  constructor(orchestration: string, timeoutMs: number) {
    const seconds = Math.round(timeoutMs / 1000)
    super(`No response from ${orchestration} after ${seconds} seconds. ${MAY_HAVE_RUN}`)
  }
}

/** Rejects with `OrchestrationTimeoutError` if `promise` doesn't settle in time. */
export function withTimeout<T>(promise: Promise<T>, orchestration: string, timeoutMs: number) {
  return withDeadline(
    promise,
    timeoutMs,
    () => new OrchestrationTimeoutError(orchestration, timeoutMs),
  )
}

/** Rejects with `onExpiry()` if `promise` doesn't settle in time. */
export function withDeadline<T>(promise: Promise<T>, timeoutMs: number, onExpiry: () => Error) {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(onExpiry()), timeoutMs)
    promise.then(resolve, reject).finally(() => clearTimeout(timer))
  })
}

/** The host bridge may deliver either a JSON string or an already-parsed object. */
export function parseResponse(response: unknown): unknown {
  if (typeof response !== 'string') {
    return response
  }
  if (response.length > RESPONSE_CHARS_MAX) {
    throw new Error('The response is too large to read')
  }
  return JSON.parse(response)
}
