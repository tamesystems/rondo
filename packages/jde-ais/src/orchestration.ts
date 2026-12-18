import { JdeConfigurationError, type InputsPayload, type NameValue } from '@tamesystems/jde-wire'

import type { AisCapabilities, DiscoveredOrchestration } from './discover.ts'
import { OrchestrationTimeoutError } from './errors.ts'
import { cancelTimer, scheduleTimer } from './runtime.ts'
import type { BinaryFileLike } from './transport-types.ts'

/**
 * Any JSON body accepted by an EnterpriseOne orchestration.
 *
 * @public
 */
export type OrchestrationPayload = InputsPayload | Readonly<Record<string, unknown>>

/**
 * Binary upload part passed to AIS multipart endpoints such as `/file/upload.ais`.
 *
 * @public
 */
export interface AISBinaryUploadPart {
  readonly fileName: string
  readonly mimeType: string
  readonly bytes: Uint8Array
  readonly fieldName?: string | undefined
}

/**
 * Decoded binary response returned by AIS download endpoints (`/file/download.ais`, UBE PDFs).
 *
 * @public
 */
export interface AISBinaryDownloadResult {
  readonly bytes: Uint8Array
  readonly mimeType: string
  readonly fileName: string
}

/**
 * Explicit backend lock/lease fencing handle forwarded on fenced transport writes
 * (such as Ignition Gateway AIS proxy invokes).
 *
 * @public
 */
export interface TransportLockFence {
  readonly lockName: string
  readonly ownerId: string
  readonly fenceToken: string
  readonly scopeKey?: string | undefined
  readonly attemptId?: string | undefined
  readonly revision?: string | undefined
  readonly signal?: { readonly aborted: boolean; readonly reason?: unknown } | undefined
}

/**
 * Transport-handoff dispatch options passed on durable write calls so the transport prepares
 * credentials, multipart uploads, and request payloads FIRST, then synchronously invokes
 * `beforeSend` immediately before handing the request to `fetch` or the host bridge.
 *
 * @public
 */
export interface OrchestrationDispatchOptions {
  /** Explicit version requested for an orchestration invocation. */
  readonly orchestrationVersion?: 'v3' | undefined
  /** Maximum response body bytes accepted before parsing an orchestration reply. */
  readonly responseBytesMax?: number | undefined
  /** Synchronous final authority check & single-use permit consumption run immediately before transport handoff. */
  readonly beforeSend?: (() => void) | undefined
  /** Explicit server-side lock lease fencing token bound to this specific attempt. */
  readonly fence?: TransportLockFence | undefined
  /** Explicit invocation intent forwarded to fencing proxies (`'read'` vs. `'mutation'`). */
  readonly mode?: 'read' | 'mutation' | undefined
}

/**
 * Options for `OrchestrationClient.callAISService`.
 *
 * @public
 */
export interface AISServiceOptions extends OrchestrationDispatchOptions {
  readonly version?: string | undefined
  readonly method?: 'GET' | 'POST' | undefined
  readonly path?: readonly string[] | undefined
  /** Optional multipart binary files (for example Media Object `/file/upload.ais`). */
  readonly files?: readonly AISBinaryUploadPart[] | undefined
  /** Optional multipart JSON payload field name (defaults to `'input'`, Media Object uses `'moAdd'`). */
  readonly payloadField?: string | undefined
  /** Set to `'binary'` for binary responses (Media Object `/file/download.ais`, UBE PDFs). */
  readonly responseType?: 'json' | 'binary' | undefined
}

/**
 * Options for `OrchestrationClient.invokeWithFiles`.
 *
 * @public
 */
export interface OrchestrationFileOptions extends OrchestrationDispatchOptions {
  readonly isDownload?: boolean | undefined
}

/**
 * Transport port implemented by direct AIS REST, JAS Classic Page (`@tamesystems/jde-jas`),
 * dev-server HTTP proxy, and test doubles.
 *
 * @public
 */
export interface OrchestrationClient {
  /** The client routes invoke to the requested orchestration version. */
  readonly supportsOrchestrationVersion?: true | undefined
  /** The transport enforces the supplied response byte limit before decoding the body. */
  readonly supportsResponseByteLimit?: true | undefined
  /**
   * Set to `true` by transports that prepare credentials and request payloads before synchronously
   * running `options.beforeSend()` immediately prior to the actual network or host handoff.
   */
  readonly supportsDispatchBarrier?: true | undefined
  invoke(
    orchestration: string,
    payload: OrchestrationPayload,
    options?: OrchestrationDispatchOptions,
  ): Promise<unknown>
  /** Optional AIS service call (for example `/discover.ais`, `/dataservice.ais`). */
  callAISService?(service: string, payload: unknown, options?: AISServiceOptions): Promise<unknown>
  /** Optional orchestration discovery via `/discover.ais`. */
  discover?(): Promise<DiscoveredOrchestration[]>
  /** Optional AIS server capability discovery via `/capabilities.ais`. */
  capabilities?(): Promise<AisCapabilities>
  /** Optional multipart file upload / binary download for orchestrations accepting files. */
  invokeWithFiles?(
    orchestration: string,
    payload: OrchestrationPayload,
    files: readonly (BinaryFileLike | AISBinaryUploadPart)[] | null,
    options?: OrchestrationFileOptions,
  ): Promise<unknown>
}

/**
 * EnterpriseOne interactive application launch request (`runE1App` and UDO/Query variants).
 *
 * @public
 */
export interface E1AppLaunchRequest {
  readonly appId: string
  readonly formId: string
  readonly version?: string | undefined
  readonly params?: Readonly<Record<string, string>> | undefined
  readonly mode?: number | undefined
  readonly queryId?: string | undefined
  readonly personalFormId?: string | undefined
  readonly adhocQueryJSON?: string | Readonly<Record<string, unknown>> | undefined
  readonly watchlistId?: string | undefined
}

/**
 * EnterpriseOne batch report (UBE) launch request.
 *
 * @public
 */
export interface E1UbeLaunchRequest {
  readonly ubeId: string
  readonly version?: string | undefined
  readonly launchAction?: string | undefined
  readonly promptPO?: string | undefined
}

const E1_OBJECT_ID = /^[A-Za-z][A-Za-z0-9_]{1,15}$/
const E1_VERSION_ID = /^[A-Za-z0-9_]{1,15}$/

/**
 * Returns true if `value` is a valid JD Edwards application or UBE object ID (for example `P4210`).
 *
 * @public
 */
export function isValidE1AppId(value: string): boolean {
  return E1_OBJECT_ID.test(value.trim())
}

/**
 * Returns true if `value` is a valid JD Edwards form ID (for example `W4210E`).
 *
 * @public
 */
export function isValidE1FormId(value: string): boolean {
  return E1_OBJECT_ID.test(value.trim())
}

/**
 * Returns true if `value` is a valid JD Edwards version name (for example `ZJDE0001`).
 *
 * @public
 */
export function isValidE1Version(value: string): boolean {
  return E1_VERSION_ID.test(value.trim())
}

/**
 * Validates an EnterpriseOne Form Interconnect launch target, returning a message on failure.
 *
 * @public
 */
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

/**
 * Validates an EnterpriseOne batch report (UBE) launch target, returning a message on failure.
 *
 * @public
 */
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

/**
 * Validates an EnterpriseOne Fast Path command, returning a message on failure.
 *
 * @public
 */
export function validateFastPathCommand(command: string): string | undefined {
  const clean = command.trim()
  if (!/^[A-Za-z0-9_./ -]{1,40}$/.test(clean)) {
    return 'Fast Path command must be a valid JD Edwards command (for example P4210, BV, or WSJ).'
  }
  return undefined
}

/**
 * Classic Page UDO authoring authority flags reported by the host shell.
 *
 * @public
 */
export interface UdoAuthority {
  readonly canCreate: boolean
  readonly canPublish: boolean
  readonly canReserve: boolean
}

/**
 * Active Classic Page UDO identity reported by the EnterpriseOne shell.
 *
 * @public
 */
export interface ActiveE1PageInfo {
  readonly omwObjectName?: string | undefined
  readonly prodCode?: string | undefined
  readonly name?: string | undefined
}

/**
 * Authenticated EnterpriseOne user identity and optional display preferences.
 *
 * @public
 */
export interface EnterpriseUser {
  userId: string
  userName?: string | undefined
  environment?: string | undefined
  role?: string | undefined
  roles?: readonly string[] | undefined
  addressNumber?: string | undefined
  servicePack?: string | undefined
  locale?: string | undefined
  country?: string | undefined
  language?: string | undefined
  dateFormat?: string | undefined
  dateSeparator?: string | undefined
  decimalFormat?: string | undefined
  timeZone?: string | undefined
  isRtl?: boolean | undefined
  accessibilityMode?: boolean | undefined
  udoAuthority?: UdoAuthority | undefined
  activePage?: ActiveE1PageInfo | undefined
  /** Compile-time brand conflict: display-only unverified OIDC claims are never an EnterpriseUser. */
  readonly displayOnly?: never
}

/**
 * Payload for EnterpriseOne Collaborate email launch (`sendEmailRequest`).
 *
 * @public
 */
export interface E1EmailRequest {
  readonly formTitle: string
  readonly parameterizedURL: string
  readonly recipients?: string | undefined
  readonly showParameterizedURL?: boolean | undefined
  readonly mailtoInNewWindow?: boolean | undefined
}

/**
 * Payload for EnterpriseOne iCalendar meeting invite launch (`sendMeetingInviteRequest`).
 *
 * @public
 */
export interface E1MeetingInviteRequest {
  readonly formTitle: string
  readonly parameterizedURL: string
  readonly recipients?: string | undefined
  readonly showParameterizedURL?: boolean | undefined
  readonly useThunderbird?: boolean | undefined
}

/**
 * Connected EnterpriseOne host handle pairing an `OrchestrationClient` with user identity
 * and optional JAS shell capabilities.
 *
 * @public
 */
export interface EnterpriseOne {
  client: OrchestrationClient
  user: EnterpriseUser
  /** Optional host-provided target identity (e.g., AIS endpoint URL or Ignition connection profile). */
  readonly targetIdentity?: string | undefined
  openApp?: ((request: E1AppLaunchRequest) => boolean) | undefined
  runUbe?: ((request: E1UbeLaunchRequest) => boolean) | undefined
  openPage?: ((pageKey: string, pageNav?: string) => boolean) | undefined
  openFastPath?: ((command: string) => boolean) | undefined
  openMessageCenter?: (() => boolean) | undefined
  sendE1Email?: ((request: E1EmailRequest) => boolean) | undefined
  sendE1MeetingInvite?: ((request: E1MeetingInviteRequest) => boolean) | undefined
  syncRecentReports?: ((forceGoToDb?: boolean) => boolean) | undefined
  setCloseGuard?: ((allowClose: boolean) => void) | undefined
  readCafeOneInterconnect?:
    | ((keyOrId: string, byDescription?: boolean) => string | undefined)
    | undefined
  subscribeCafeOneInterconnect?:
    | ((listener: (params: Readonly<Record<string, string>>) => void) => () => void)
    | undefined
}

/**
 * Maximum JSON response length accepted before rejecting as oversized (10 million characters).
 *
 * @public
 */
export const RESPONSE_CHARS_MAX: number = 10_000_000

/**
 * Default timeout in milliseconds before treating an orchestration call as outcome-unknown.
 *
 * @public
 */
export const DEFAULT_TIMEOUT_MS: number = 120_000

/**
 * Rejects with `onExpiry()` if `promise` does not settle within `timeoutMs`.
 *
 * @public
 */
export function withDeadline<T>(
  promise: Promise<T>,
  timeoutMs: number,
  onExpiry: () => Error,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = scheduleTimer(() => reject(onExpiry()), timeoutMs)
    promise.then(resolve, reject).finally(() => cancelTimer(timer))
  })
}

/**
 * Rejects with `OrchestrationTimeoutError` if `promise` does not settle within `timeoutMs`.
 *
 * @public
 */
export function withTimeout<T>(
  promise: Promise<T>,
  orchestration: string,
  timeoutMs: number,
): Promise<T> {
  return withDeadline(
    promise,
    timeoutMs,
    () => new OrchestrationTimeoutError(orchestration, timeoutMs),
  )
}

/**
 * Parses a raw string or already-parsed JSON response with bounded character length enforcement.
 *
 * @public
 */
export function parseResponse(response: unknown): unknown {
  if (typeof response !== 'string') {
    return response
  }
  if (response.length > RESPONSE_CHARS_MAX) {
    throw new Error('The response is too large to read')
  }
  return JSON.parse(response) as unknown
}

/**
 * Internal pre-dispatch capability guard ensuring `callAISService` is available before calling
 * an AIS v2/v3 servlet. Throws `JdeConfigurationError` (`dispatch: 'not-sent'`) when absent.
 */
export function requireAisService(
  client: OrchestrationClient,
  label: string,
): NonNullable<OrchestrationClient['callAISService']> {
  if (client.callAISService === undefined) {
    throw new JdeConfigurationError(`AIS ${label} is not exposed in this environment.`)
  }
  return client.callAISService.bind(client)
}

export type { InputsPayload, NameValue }
