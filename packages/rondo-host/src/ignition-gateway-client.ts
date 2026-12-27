import {
  DEFAULT_TIMEOUT_MS,
  OutcomeUnknownError,
  RESPONSE_CHARS_MAX,
  sendAisJsonRequest,
  type AISBinaryUploadPart,
  type AISServiceOptions,
  type BinaryFileLike,
  type EnterpriseOne,
  type EnterpriseUser,
  type OrchestrationClient,
  type OrchestrationDispatchOptions,
  type OrchestrationFileOptions,
  type OrchestrationPayload,
  type TransportLockFence,
} from '@tamesystems/jde-ais'
import { AisSessionExpiredError } from '@tamesystems/jde-ais/auth'
import { JdeError } from '@tamesystems/jde-wire'

/** Active Ignition Gateway station lock lease forwarded on AIS invoke and checkpoint requests. */
export interface IgnitionLockLease {
  readonly lockName: string
  readonly ownerId: string
  readonly fenceToken: string
  readonly scopeKey?: string | undefined
  readonly attemptId?: string | undefined
  readonly revision?: string | undefined
  readonly signal?: { readonly aborted: boolean; readonly reason?: unknown } | undefined
}

// Browser-side transport for Ignition 8.3 Gateway RouteGroup proxy (`/data/e1-stacks/*`).
// All browser-to-AIS calls pass through the Ignition Gateway so credentials stay server-side,
// browser CORS is eliminated, and Gateway SQLite checkpoints survive HMI disconnects.

export interface IgnitionGatewayClientOptions {
  /** Ignition Gateway RouteGroup base path (default `/data/e1-stacks`). */
  readonly basePath?: string | undefined
  /** Named JDE AIS connection profile configured in Ignition 8.3 Gateway config. */
  readonly connectionProfile?: string | undefined
  /** Station / panel identifier used for per-station mutex & SQLite checkpoint scoping. */
  readonly stationKey?: string | undefined
  /** Initial Perspective / JDE user identity. */
  readonly user: EnterpriseUser
  /** CSRF token string or getter (defaults to reading Ignition's `XSRF-TOKEN` / `CSRF-TOKEN` cookie). */
  readonly csrfToken?: string | (() => string | undefined) | undefined
  /** Gateway-minted Perspective session token binding HTTP station fences to the active Perspective WebSocket session. */
  readonly perspectiveSessionToken?: string | (() => string | undefined) | undefined
  /** End-to-end I/O timeout in milliseconds (default 30_000). */
  readonly timeoutMs?: number | undefined
  /** Maximum response text length to read before failing safely (default `RESPONSE_CHARS_MAX`). */
  readonly maxResponseChars?: number | undefined
  /** Custom `fetch` implementation for tests or non-browser harnesses. */
  readonly fetch?: typeof fetch | undefined
  /** Called immediately when the Gateway returns HTTP 444 / 401 (`SESSION_EXPIRED`). */
  readonly onSessionExpired?: (() => void) | undefined
}

export interface IgnitionGatewayHealth {
  readonly ok: boolean
  readonly gatewayVersion?: string | undefined
  readonly connectionProfile: string
  readonly aisReachable: boolean
  readonly sqliteReady: boolean
  readonly authMode?: 'oidc' | 'token' | 'serviceAccount' | undefined
  readonly environment?: string | undefined
  readonly userId?: string | undefined
  readonly role?: string | undefined
  readonly message?: string | undefined
}

export interface IgnitionReauthCredentials {
  readonly username: string
  readonly password: string
  readonly environment?: string | undefined
  readonly role?: string | undefined
}

export interface IgnitionStationFenceRecord {
  readonly stationKey: string
  readonly sessionId: string
  readonly generation: number
  readonly updatedAtMs: number
}

export interface IgnitionGatewayEnterpriseOne extends EnterpriseOne {
  readonly connectionProfile: string
  readonly stationKey: string
  readonly targetIdentity: string
  /** Re-authenticates a kiosk / per-session AIS token on the Gateway without unmounting StackSession. */
  authenticateSession(credentials: IgnitionReauthCredentials): Promise<EnterpriseUser>
  /** Reads Gateway AIS + Secrets + SQLite diagnostics from `GET /data/e1-stacks/health`. */
  checkHealth(): Promise<IgnitionGatewayHealth>
  /** Updates the active user metadata (e.g. when Perspective `session.props.auth` refreshes). */
  setUser(user: EnterpriseUser): void
  /** Acquires the Gateway-authoritative monotonic station fence lease (`POST /stations/:station/fence`). */
  acquireStationFence?(this: void): Promise<IgnitionStationFenceRecord>
  /** Returns the currently acquired Gateway station fence generation, if any. */
  getStationFenceGeneration?(this: void): number | undefined
  /** Updates the active Gateway station fence generation forwarded on mutation dispatches. */
  setStationFenceGeneration?(this: void, generation: number | undefined): void
}

function readBrowserCsrfCookie(): string | undefined {
  if (typeof document === 'undefined' || typeof document.cookie !== 'string') {
    return undefined
  }
  const parts = document.cookie.split(';')
  for (const part of parts) {
    const eq = part.indexOf('=')
    if (eq <= 0) {
      continue
    }
    const name = part.slice(0, eq).trim()
    if (name === 'XSRF-TOKEN' || name === 'CSRF-TOKEN' || name === 'ignition-csrf-token') {
      return decodeURIComponent(part.slice(eq + 1).trim())
    }
  }
  return undefined
}

function resolveCsrfToken(
  csrfOption: string | (() => string | undefined) | undefined,
): string | undefined {
  if (typeof csrfOption === 'function') {
    return csrfOption()
  }
  if (typeof csrfOption === 'string' && csrfOption.trim() !== '') {
    return csrfOption.trim()
  }
  return readBrowserCsrfCookie()
}

function normalizeBasePath(raw: string | undefined): string {
  const clean = (raw ?? '/data/e1-stacks').trim()
  if (clean === '' || clean === '/') {
    return '/data/e1-stacks'
  }
  return clean.endsWith('/') ? clean.slice(0, -1) : clean
}

async function readBoundedText(response: Response, maxChars: number): Promise<string> {
  const text = await response.text()
  if (text.length > maxChars) {
    throw new OutcomeUnknownError(
      `Ignition Gateway response exceeded ${maxChars} characters; check JD Edwards before retrying.`,
    )
  }
  return text
}

function parseGatewayJson(text: string, label: string): unknown {
  if (text.trim() === '') {
    return {}
  }
  try {
    return JSON.parse(text) as unknown
  } catch (caught: unknown) {
    throw new OutcomeUnknownError(
      `Ignition Gateway returned invalid JSON for ${label}; check JD Edwards before retrying.`,
      { cause: caught },
    )
  }
}

interface GatewayPostConfig {
  readonly basePath: string
  readonly connectionProfile: string
  readonly stationKey: string
  readonly csrfToken: string | (() => string | undefined) | undefined
  readonly perspectiveSessionToken: string | (() => string | undefined) | undefined
  readonly timeoutMs: number
  readonly maxResponseChars: number
  readonly fetchFn: typeof fetch
  readonly onSessionExpired: (() => void) | undefined
  readonly getStationFenceGeneration: () => number | undefined
  readonly clearStationFenceGeneration: (
    expectedEpoch?: number,
    expectedGeneration?: number,
  ) => void
}

async function fetchWithTimeout(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  label: string,
): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetchFn(url, { ...init, signal: controller.signal })
  } catch (caught: unknown) {
    throw new OutcomeUnknownError(
      `Could not confirm ${label} from Ignition Gateway (${caught instanceof Error ? caught.message : String(caught)}). Check JD Edwards before retrying.`,
      { cause: caught },
    )
  } finally {
    clearTimeout(timer)
  }
}

function appendLeaseHeaders(
  headers: Record<string, string>,
  lease: IgnitionLockLease | undefined,
): void {
  if (lease === undefined) {
    return
  }
  headers['X-E1-Lock-Name'] = lease.lockName
  headers['X-E1-Lock-Owner'] = lease.ownerId
  headers['X-E1-Lock-Fence'] = lease.fenceToken
  if (lease.scopeKey !== undefined && lease.scopeKey !== '') {
    headers['X-E1-Scope-Key'] = lease.scopeKey
  }
  if (lease.attemptId !== undefined && lease.attemptId !== '') {
    headers['X-E1-Attempt-Id'] = lease.attemptId
  }
  if (lease.revision !== undefined && lease.revision !== '') {
    headers['X-E1-Revision'] = lease.revision
  }
}

function buildGatewayHeaders(
  cfg: GatewayPostConfig,
  isJson: boolean,
  lease?: IgnitionLockLease,
): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'X-E1-Connection-Profile': cfg.connectionProfile,
    'X-E1-Station-Key': cfg.stationKey,
  }
  if (isJson) {
    headers['Content-Type'] = 'application/json'
  }
  const csrf = resolveCsrfToken(cfg.csrfToken)
  if (csrf !== undefined && csrf !== '') {
    headers['X-CSRF-Token'] = csrf
  }
  const perspectiveToken =
    typeof cfg.perspectiveSessionToken === 'function'
      ? cfg.perspectiveSessionToken()
      : cfg.perspectiveSessionToken
  if (typeof perspectiveToken === 'string' && perspectiveToken.trim() !== '') {
    headers['X-E1-Perspective-Token'] = perspectiveToken.trim()
  }
  appendLeaseHeaders(headers, lease)
  return headers
}

function assertExplicitLeaseAlive(lease: TransportLockFence | undefined): void {
  if (lease === undefined) {
    return
  }
  if (lease.signal?.aborted === true) {
    const detail =
      lease.signal.reason instanceof Error
        ? lease.signal.reason.message
        : `Station lock '${lease.lockName}' lease was lost before dispatch.`
    throw new JdeError('rejected', {
      message: detail,
      status: 409,
      domainCode: 'LOCK_LOST',
      dispatch: 'not-sent',
    })
  }
}

function extractLeaseBodyFields(lease: TransportLockFence): Record<string, unknown> {
  const out: Record<string, unknown> = {
    lockName: lease.lockName,
    lockOwnerId: lease.ownerId,
    lockFenceToken: lease.fenceToken,
  }
  if (lease.scopeKey !== undefined && lease.scopeKey !== '') {
    out['scopeKey'] = lease.scopeKey
  }
  if (lease.attemptId !== undefined && lease.attemptId !== '') {
    out['attemptId'] = lease.attemptId
  }
  if (lease.revision !== undefined && lease.revision !== '') {
    out['revision'] = lease.revision
  }
  return out
}

function withLeaseFields(
  body: Readonly<Record<string, unknown>>,
  lease: TransportLockFence | undefined,
  mode?: 'read' | 'mutation',
  stationFenceGeneration?: number,
): Record<string, unknown> {
  const effectiveMode = mode ?? (lease !== undefined ? 'mutation' : undefined)
  return {
    ...body,
    ...(effectiveMode !== undefined ? { mode: effectiveMode } : {}),
    ...(stationFenceGeneration !== undefined && stationFenceGeneration > 0
      ? { stationFenceGeneration }
      : {}),
    ...(lease !== undefined ? extractLeaseBodyFields(lease) : {}),
  }
}

const NOT_SENT_GATEWAY_CONFLICT_CODES: ReadonlySet<string> = new Set([
  'LOCK_LOST',
  'ATTEMPT_CONFLICT',
  'DISPATCH_ALREADY_ADMITTED',
  'STALE_FENCE_TOKEN',
  'STATION_FENCE_HELD',
  'STATIC_HEARTBEAT',
])

async function postGatewayJson(
  cfg: GatewayPostConfig,
  subpath: string,
  body: Readonly<Record<string, unknown>>,
  label: string,
  dispatchOptions?: OrchestrationDispatchOptions,
  sentFence?: { readonly epoch: number; readonly generation: number | undefined },
): Promise<unknown> {
  const lease = dispatchOptions?.fence
  assertExplicitLeaseAlive(lease)
  const payloadBody = withLeaseFields(
    body,
    lease,
    dispatchOptions?.mode,
    sentFence !== undefined ? sentFence.generation : cfg.getStationFenceGeneration(),
  )
  let conflictRejection: { readonly code: string; readonly message: string } | undefined
  const interceptingFetch: typeof fetch = async (input, init) => {
    const res = await cfg.fetchFn(input, init)
    if (res.status === 409) {
      const cloned = res.clone()
      const text = await cloned.text().catch(() => '')
      try {
        const parsed = JSON.parse(text) as { readonly error?: unknown; readonly message?: unknown }
        if (typeof parsed.error === 'string' && NOT_SENT_GATEWAY_CONFLICT_CODES.has(parsed.error)) {
          conflictRejection = {
            code: parsed.error,
            message:
              typeof parsed.message === 'string' && parsed.message.trim() !== ''
                ? parsed.message
                : `Station lock '${lease?.lockName ?? ''}' is no longer held; dispatch aborted.`,
          }
        }
      } catch {
        // Non-JSON 409 body falls through to standard HTTP error handling.
      }
    }
    return res
  }
  try {
    return await sendAisJsonRequest({
      url: `${cfg.basePath}${subpath}`,
      method: 'POST',
      credentials: 'same-origin',
      headers: buildGatewayHeaders(cfg, true, lease),
      body: payloadBody,
      label,
      timeoutMs: cfg.timeoutMs,
      maxResponseChars: cfg.maxResponseChars,
      fetch: interceptingFetch,
      onSessionExpired: cfg.onSessionExpired,
      beforeSend: () => {
        assertExplicitLeaseAlive(lease)
        dispatchOptions?.beforeSend?.()
      },
    })
  } catch (caught: unknown) {
    if (conflictRejection !== undefined) {
      if (conflictRejection.code === 'STALE_FENCE_TOKEN') {
        cfg.clearStationFenceGeneration(sentFence?.epoch, sentFence?.generation)
      }
      throw new JdeError('rejected', {
        message: conflictRejection.message,
        status: 409,
        domainCode: conflictRejection.code,
        dispatch: 'not-sent',
        cause: caught,
      })
    }
    throw caught
  }
}

async function appendUploadPart(
  form: FormData,
  part: BinaryFileLike | AISBinaryUploadPart,
): Promise<void> {
  if (typeof Blob !== 'undefined' && part instanceof Blob) {
    const fileName = 'name' in part && typeof part.name === 'string' ? part.name : 'upload.bin'
    form.append('file', part, fileName)
    return
  }
  if ('fileName' in part) {
    const copy = new Uint8Array(part.bytes.byteLength)
    copy.set(part.bytes)
    form.append('file', new Blob([copy], { type: part.mimeType }), part.fileName)
    return
  }
  let bytes: Uint8Array
  if (part.bytes instanceof Uint8Array) {
    bytes = part.bytes
  } else if (typeof part.bytes === 'function') {
    bytes = await part.bytes()
  } else if (typeof part.arrayBuffer === 'function') {
    bytes = new Uint8Array(await part.arrayBuffer())
  } else {
    bytes = new Uint8Array(0)
  }
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  form.append(
    'file',
    new Blob([copy], { type: part.type ?? 'application/octet-stream' }),
    part.name,
  )
}

function throwIfGatewayLockLost(
  status: number,
  parsed: unknown,
  lease: IgnitionLockLease | undefined,
  clearStationFenceGeneration?: () => void,
): void {
  if (status !== 409 || typeof parsed !== 'object' || parsed === null) {
    return
  }
  const rec = parsed as Record<string, unknown>
  if (typeof rec['error'] !== 'string' || !NOT_SENT_GATEWAY_CONFLICT_CODES.has(rec['error'])) {
    return
  }
  if (rec['error'] === 'STALE_FENCE_TOKEN') {
    clearStationFenceGeneration?.()
  }
  const msg =
    typeof rec['message'] === 'string' && rec['message'].trim() !== ''
      ? rec['message']
      : `Station lock '${lease?.lockName ?? ''}' is no longer held; dispatch aborted.`
  throw new JdeError('rejected', {
    message: msg,
    status: 409,
    domainCode: rec['error'],
    dispatch: 'not-sent',
  })
}

async function buildGatewayFilesForm(
  cfg: GatewayPostConfig,
  name: string,
  payload: OrchestrationPayload,
  files: readonly (BinaryFileLike | AISBinaryUploadPart)[] | null,
  fileOptions?: OrchestrationFileOptions,
  sentFence?: { readonly epoch: number; readonly generation: number | undefined },
): Promise<FormData> {
  const form = new FormData()
  const fenceGen = sentFence !== undefined ? sentFence.generation : cfg.getStationFenceGeneration()
  form.append(
    'request',
    JSON.stringify(
      withLeaseFields(
        {
          connectionProfile: cfg.connectionProfile,
          stationKey: cfg.stationKey,
          name,
          payload,
          isDownload: fileOptions?.isDownload,
        },
        fileOptions?.fence,
        fileOptions?.mode,
        fenceGen,
      ),
    ),
  )
  for (const file of files ?? []) {
    await appendUploadPart(form, file)
  }
  return form
}

async function postGatewayFiles(
  cfg: GatewayPostConfig,
  name: string,
  payload: OrchestrationPayload,
  files: readonly (BinaryFileLike | AISBinaryUploadPart)[] | null,
  fileOptions?: OrchestrationFileOptions,
  sentFence?: { readonly epoch: number; readonly generation: number | undefined },
): Promise<unknown> {
  const lease = fileOptions?.fence
  assertExplicitLeaseAlive(lease)
  const form = await buildGatewayFilesForm(cfg, name, payload, files, fileOptions, sentFence)
  // Prepare multipart body FIRST, then enforce explicit lease liveness & dispatch permit
  // consumption synchronously immediately before handing off to `fetchWithTimeout`.
  assertExplicitLeaseAlive(lease)
  fileOptions?.beforeSend?.()
  const response = await fetchWithTimeout(
    cfg.fetchFn,
    `${cfg.basePath}/ais/invoke-files`,
    {
      method: 'POST',
      credentials: 'same-origin',
      headers: buildGatewayHeaders(cfg, false, lease),
      body: form,
    },
    cfg.timeoutMs,
    name,
  )
  if (response.status === 444 || response.status === 401) {
    cfg.onSessionExpired?.()
    throw new AisSessionExpiredError(
      'Your JD Edwards session on the Ignition Gateway expired. Sign in again to continue.',
      response.status,
    )
  }
  if (response.status >= 500) {
    throw new OutcomeUnknownError(
      `Ignition Gateway returned HTTP ${response.status} for ${name}. Check JD Edwards before retrying.`,
    )
  }
  const text = await readBoundedText(response, cfg.maxResponseChars)
  const parsed = parseGatewayJson(text, name)
  throwIfGatewayLockLost(response.status, parsed, lease, () =>
    cfg.clearStationFenceGeneration(sentFence?.epoch, sentFence?.generation),
  )
  return parsed
}

function readNonEmptyRecString(rec: Record<string, unknown>, key: string): string | undefined {
  const val = rec[key]
  return typeof val === 'string' && val.trim() !== '' ? val.trim() : undefined
}

function parseGatewayAuthMode(raw: unknown): 'oidc' | 'token' | 'serviceAccount' | undefined {
  return raw === 'oidc' || raw === 'token' || raw === 'serviceAccount' ? raw : undefined
}

async function fetchGatewayHealth(cfg: GatewayPostConfig): Promise<IgnitionGatewayHealth> {
  const response = await fetchWithTimeout(
    cfg.fetchFn,
    `${cfg.basePath}/health?profile=${encodeURIComponent(cfg.connectionProfile)}`,
    {
      method: 'GET',
      credentials: 'same-origin',
      headers: buildGatewayHeaders(cfg, false),
    },
    cfg.timeoutMs,
    'Gateway health check',
  )
  const text = await readBoundedText(response, cfg.maxResponseChars)
  const parsed = parseGatewayJson(text, 'Gateway health check')
  const rec =
    typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {}
  return {
    ok: response.ok && rec.ok !== false,
    gatewayVersion: typeof rec.gatewayVersion === 'string' ? rec.gatewayVersion : undefined,
    connectionProfile: cfg.connectionProfile,
    aisReachable: rec.aisReachable === true,
    sqliteReady: rec.sqliteReady === true,
    authMode: parseGatewayAuthMode(rec.authMode),
    environment: readNonEmptyRecString(rec, 'environment'),
    userId: readNonEmptyRecString(rec, 'userId'),
    role: readNonEmptyRecString(rec, 'role'),
    message: typeof rec.message === 'string' ? rec.message : undefined,
  }
}

function readConfirmedRolesList(rec: Record<string, unknown>): readonly string[] | undefined {
  if (!Array.isArray(rec['roles'])) {
    return undefined
  }
  return rec['roles']
    .filter((item): item is string => typeof item === 'string' && item.trim() !== '')
    .map((item) => item.trim())
}

function buildConfirmedReauthUser(
  _currentUser: EnterpriseUser,
  reply: unknown,
  credentials: IgnitionReauthCredentials,
): EnterpriseUser {
  const rec = typeof reply === 'object' && reply !== null ? (reply as Record<string, unknown>) : {}
  const confirmedUserId = readNonEmptyRecString(rec, 'userId')
  if (confirmedUserId === undefined) {
    throw new Error(
      'Ignition Gateway re-authentication reply did not include a server-confirmed JD Edwards userId.',
    )
  }
  const environment = readNonEmptyRecString(rec, 'environment') ?? credentials.environment
  // Never inherit role/roles from the previous operator or caller-requested credentials;
  // only accept the server-confirmed role/roles returned by the Gateway.
  // Keep `*ALL` unset on `roles` so catalog/entitlement loaders query F95921 concrete roles.
  const role = readNonEmptyRecString(rec, 'role')
  const explicitRoles = readConfirmedRolesList(rec)
  const concreteScalarRole =
    role !== undefined && role.toUpperCase() !== '*ALL' ? [role] : undefined
  const roles = explicitRoles ?? concreteScalarRole
  return {
    userId: confirmedUserId,
    ...(environment !== undefined ? { environment } : {}),
    ...(role !== undefined ? { role } : {}),
    ...(roles !== undefined ? { roles } : {}),
  }
}

/**
 * Creates an `EnterpriseOne` client backed by the Ignition 8.3 Gateway `RouteGroup` proxy
 * (`/data/e1-stacks/*`), preserving `X-CSRF-Token` auth, `444` expiry handling, and
 * `OutcomeUnknownError` semantics on uncertain writes.
 */
function parseStationFenceResponse(
  responseStatus: number,
  responseOk: boolean,
  parsed: unknown,
  stationKey: string,
): IgnitionStationFenceRecord {
  throwIfGatewayLockLost(responseStatus, parsed, undefined)
  if (!responseOk || typeof parsed !== 'object' || parsed === null) {
    throw new JdeError('rejected', {
      message: `Ignition Gateway refused station fence acquisition (HTTP ${responseStatus}).`,
      status: responseStatus,
      domainCode: 'STATION_FENCE_HELD',
      dispatch: 'not-sent',
    })
  }
  const rec = parsed as Record<string, unknown>
  const generation = typeof rec['generation'] === 'number' ? rec['generation'] : 0
  if (!Number.isFinite(generation) || generation <= 0) {
    throw new JdeError('rejected', {
      message: 'Ignition Gateway returned an invalid station fence generation.',
      status: responseStatus,
      domainCode: 'STALE_FENCE_TOKEN',
      dispatch: 'not-sent',
    })
  }
  return {
    stationKey: readNonEmptyRecString(rec, 'stationKey') ?? stationKey,
    sessionId: readNonEmptyRecString(rec, 'sessionId') ?? '',
    generation,
    updatedAtMs: typeof rec['updatedAtMs'] === 'number' ? rec['updatedAtMs'] : Date.now(),
  }
}

const CLIENT_STATION_FENCE_MAX_AGE_MS = 90_000

function currentFreshStationFenceGeneration(
  generation: number | undefined,
  touchedAtMs: number,
): number | undefined {
  if (generation === undefined || generation <= 0) {
    return undefined
  }
  if (touchedAtMs > 0 && Date.now() - touchedAtMs >= CLIENT_STATION_FENCE_MAX_AGE_MS) {
    return undefined
  }
  return generation
}

function readOptionalPerspectiveToken(
  tokenProvider: string | (() => string | undefined) | undefined,
): string | undefined {
  const raw = typeof tokenProvider === 'function' ? tokenProvider() : tokenProvider
  const clean = raw?.trim()
  return clean !== undefined && clean !== '' ? clean : undefined
}

async function acquireGatewayStationFence(
  cfg: GatewayPostConfig,
): Promise<IgnitionStationFenceRecord> {
  const response = await fetchWithTimeout(
    cfg.fetchFn,
    `${cfg.basePath}/stations/${encodeURIComponent(cfg.stationKey)}/fence`,
    {
      method: 'POST',
      credentials: 'same-origin',
      headers: buildGatewayHeaders(cfg, true),
      body: JSON.stringify({ stationKey: cfg.stationKey }),
    },
    cfg.timeoutMs,
    'station fence acquisition',
  )
  if (response.status === 444 || response.status === 401) {
    cfg.onSessionExpired?.()
    throw new AisSessionExpiredError(
      'Your JD Edwards session on the Ignition Gateway expired. Sign in again to continue.',
      response.status,
    )
  }
  const text = await readBoundedText(response, cfg.maxResponseChars)
  const parsed = parseGatewayJson(text, 'station fence acquisition')
  return parseStationFenceResponse(response.status, response.ok, parsed, cfg.stationKey)
}

function createGatewayFenceTracker(getCfg: () => GatewayPostConfig) {
  let generation: number | undefined
  let resetEpoch = 0
  let generationEpoch = 0
  let touchedAtMs = 0
  return {
    get(): number | undefined {
      return currentFreshStationFenceGeneration(generation, touchedAtMs)
    },
    snapshot(): { readonly epoch: number; readonly generation: number | undefined } {
      return {
        epoch: generationEpoch,
        generation: currentFreshStationFenceGeneration(generation, touchedAtMs),
      }
    },
    set(next: number | undefined): void {
      resetEpoch += 1
      generationEpoch += 1
      generation = next
      touchedAtMs = next !== undefined && next > 0 ? Date.now() : 0
    },
    touch(expectedEpoch: number, expectedGeneration: number | undefined): void {
      // Only refresh local TTL when the exact generation used for the admitted mutation is
      // still the active, unexpired cache entry (never extend a replacement or expired fence).
      if (
        expectedGeneration !== undefined &&
        generationEpoch === expectedEpoch &&
        generation === expectedGeneration &&
        currentFreshStationFenceGeneration(generation, touchedAtMs) === expectedGeneration
      ) {
        touchedAtMs = Date.now()
      }
    },
    reset(expectedEpoch?: number, expectedGeneration?: number): void {
      // A delayed STALE_FENCE_TOKEN from an older generation must not wipe a freshly acquired
      // replacement generation.
      if (
        expectedEpoch !== undefined &&
        (generationEpoch !== expectedEpoch || generation !== expectedGeneration)
      ) {
        return
      }
      resetEpoch += 1
      generationEpoch += 1
      generation = undefined
      touchedAtMs = 0
    },
    async acquire(): Promise<IgnitionStationFenceRecord> {
      const cfg = getCfg()
      const startToken = readOptionalPerspectiveToken(cfg.perspectiveSessionToken)
      if (typeof cfg.perspectiveSessionToken === 'function' && startToken === undefined) {
        throw new JdeError('rejected', {
          message: 'Perspective session token is not ready; deferring station fence acquisition.',
          domainCode: 'STALE_FENCE_TOKEN',
          dispatch: 'not-sent',
        })
      }
      const startResetEpoch = resetEpoch
      const startTimeMs = Date.now()
      const record = await acquireGatewayStationFence(cfg)
      if (
        resetEpoch !== startResetEpoch ||
        readOptionalPerspectiveToken(cfg.perspectiveSessionToken) !== startToken
      ) {
        throw new JdeError('rejected', {
          message: 'Perspective session rotated while acquiring station fence; retry required.',
          domainCode: 'STALE_FENCE_TOKEN',
          dispatch: 'not-sent',
        })
      }
      if (generation !== undefined && record.generation < generation) {
        throw new JdeError('rejected', {
          message: 'Out-of-order station fence acquisition response discarded.',
          domainCode: 'STALE_FENCE_TOKEN',
          dispatch: 'not-sent',
        })
      }
      if (generation === record.generation) {
        touchedAtMs = Math.max(touchedAtMs, startTimeMs)
      } else {
        generationEpoch += 1
        generation = record.generation
        touchedAtMs = Date.now()
      }
      return record
    },
  }
}

export function createIgnitionGatewayClient(
  options: IgnitionGatewayClientOptions,
): IgnitionGatewayEnterpriseOne {
  const basePath = normalizeBasePath(options.basePath)
  const connectionProfile = options.connectionProfile?.trim() || 'default'
  const stationKey = options.stationKey?.trim() || 'hmi-station'
  const fetchFn = options.fetch ?? globalThis.fetch.bind(globalThis)
  const fence = createGatewayFenceTracker(() => cfg)
  const cfg: GatewayPostConfig = {
    basePath,
    connectionProfile,
    stationKey,
    csrfToken: options.csrfToken,
    perspectiveSessionToken: options.perspectiveSessionToken,
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    maxResponseChars: options.maxResponseChars ?? RESPONSE_CHARS_MAX,
    fetchFn,
    onSessionExpired: options.onSessionExpired,
    getStationFenceGeneration: () => fence.get(),
    clearStationFenceGeneration: (expectedEpoch?: number, expectedGeneration?: number) =>
      fence.reset(expectedEpoch, expectedGeneration),
  }
  let currentUser: EnterpriseUser = { ...options.user }

  const client: OrchestrationClient = {
    supportsDispatchBarrier: true,
    async invoke(
      name: string,
      payload: OrchestrationPayload,
      dispatchOptions?: OrchestrationDispatchOptions,
    ): Promise<unknown> {
      const startFence = fence.snapshot()
      const reply = await postGatewayJson(
        cfg,
        '/ais/invoke',
        { kind: 'orchestration', connectionProfile, stationKey, name, payload },
        name,
        dispatchOptions,
        startFence,
      )
      // Gateway only refreshes station fence updated_at_ms on admitted durable mutations, not reads.
      if (dispatchOptions?.mode === 'mutation' || dispatchOptions?.fence !== undefined) {
        fence.touch(startFence.epoch, startFence.generation)
      }
      return reply
    },
    async callAISService(
      service: string,
      payload?: unknown,
      serviceOptions?: AISServiceOptions,
    ): Promise<unknown> {
      const startFence = fence.snapshot()
      const reply = await postGatewayJson(
        cfg,
        '/ais/invoke',
        {
          kind: 'service',
          connectionProfile,
          stationKey,
          service,
          payload: payload ?? {},
          version: serviceOptions?.version,
        },
        service,
        serviceOptions,
        startFence,
      )
      if (serviceOptions?.mode === 'mutation' || serviceOptions?.fence !== undefined) {
        fence.touch(startFence.epoch, startFence.generation)
      }
      return reply
    },
    async invokeWithFiles(
      name: string,
      payload: OrchestrationPayload,
      files: readonly (BinaryFileLike | AISBinaryUploadPart)[] | null,
      fileOptions?: OrchestrationFileOptions,
    ): Promise<unknown> {
      const startFence = fence.snapshot()
      const reply = await postGatewayFiles(cfg, name, payload, files, fileOptions, startFence)
      const isReadOnlyDownload =
        (files === null || files.length === 0) &&
        fileOptions?.mode === 'read' &&
        fileOptions?.isDownload === true &&
        fileOptions?.fence === undefined
      if (!isReadOnlyDownload) {
        fence.touch(startFence.epoch, startFence.generation)
      }
      return reply
    },
  }

  return {
    connectionProfile,
    stationKey,
    targetIdentity: `ignition:${basePath}|${connectionProfile}|${stationKey}`,
    client,
    get user(): EnterpriseUser {
      return currentUser
    },
    setUser(user: EnterpriseUser): void {
      currentUser = { ...user }
    },
    async authenticateSession(credentials: IgnitionReauthCredentials): Promise<EnterpriseUser> {
      const reply = await postGatewayJson(
        cfg,
        '/ais/reauth',
        {
          connectionProfile,
          stationKey,
          username: credentials.username,
          password: credentials.password,
          environment: credentials.environment,
          role: credentials.role,
        },
        'session re-authentication',
      )
      const nextUser = buildConfirmedReauthUser(currentUser, reply, credentials)
      currentUser = nextUser
      return nextUser
    },
    checkHealth(): Promise<IgnitionGatewayHealth> {
      return fetchGatewayHealth(cfg)
    },
    getStationFenceGeneration(): number | undefined {
      return fence.get()
    },
    setStationFenceGeneration(generation: number | undefined): void {
      fence.set(generation)
    },
    acquireStationFence(): Promise<IgnitionStationFenceRecord> {
      return fence.acquire()
    },
  }
}
