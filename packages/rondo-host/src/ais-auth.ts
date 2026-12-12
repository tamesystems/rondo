import {
  parseAisEndpoint,
  isInvalidAisTokenReply,
  type ParseAisEndpointOptions,
} from './ais-wire.ts'
import type { EnterpriseUser } from './orchestration.ts'

// Direct JD Edwards AIS REST authentication client (`/jderest/v2/tokenrequest`, `/validate`,
// `/logout`) for standalone non-JAS runtimes (Android rugged handhelds, desktop, Node).
// Strictly vendor-neutral: relies only on standard EnterpriseOne AIS token APIs and `userInfo`.

export const AIS_AUTH_TIMEOUT_MS = 20_000
export const AIS_AUTH_REQUEST_BYTES_MAX = 16_384
export const AIS_AUTH_RESPONSE_BYTES_MAX = 65_536

export type AisAuthErrorCode =
  | 'configuration'
  | 'credentials'
  | 'expired'
  | 'network'
  | 'protocol'
  | 'cancelled'

export type AisDispatchState = 'not-sent' | 'sent'

export interface AisAuthErrorDetails {
  readonly dispatch: AisDispatchState
  readonly status?: number | undefined
  readonly cause?: unknown
}

/** Typed error for AIS authentication and token lifecycle failures. */
export class AisAuthError extends Error {
  readonly code: AisAuthErrorCode
  readonly dispatch: AisDispatchState
  readonly status: number | undefined

  constructor(code: AisAuthErrorCode, message: string, details: AisAuthErrorDetails) {
    super(message, details.cause === undefined ? undefined : { cause: details.cause })
    this.name = 'AisAuthError'
    this.code = code
    this.dispatch = details.dispatch
    this.status = details.status
  }
}

/**
 * Thrown when AIS explicitly rejects a session token (HTTP 444 or invalid/expired token reply).
 * Never extends `OutcomeUnknownError`: AIS refused the request before running the orchestration,
 * so the app should prompt for re-authentication without auto-replaying any mutation.
 */
export class AisSessionExpiredError extends AisAuthError {
  constructor(
    message = 'Your EnterpriseOne session expired. Sign in again to continue.',
    status?: number,
  ) {
    super('expired', message, { dispatch: 'sent', status })
    this.name = 'AisSessionExpiredError'
  }
}

export interface AisTokenAuthConfig extends ParseAisEndpointOptions {
  /** Base AIS server URL (e.g. `https://ais.example.com` or `https://ais.example.com/jderest`). */
  readonly baseUrl: string
  /** Optional default JDE environment (e.g. `JDV920`, `JPD920`). */
  readonly environment?: string | undefined
  /** Optional default JDE role (e.g. `*ALL`). */
  readonly role?: string | undefined
  /** Required AIS device identifier (e.g. `e1-android-tc58`). */
  readonly deviceName: string
  /** Optional app version tag reported to AIS. */
  readonly appVersion?: string | undefined
  readonly timeoutMs?: number | undefined
  readonly fetch?: typeof globalThis.fetch | undefined
}

export interface AisLoginCredentials {
  readonly username: string
  readonly password: string
  readonly environment?: string | undefined
  readonly role?: string | undefined
}

/** Serializable AIS token session suitable for Android Keystore / `expo-secure-store`. */
export interface AisTokenSession {
  readonly version: 1
  readonly endpoint: string
  readonly deviceName: string
  readonly token: string
  readonly user: EnterpriseUser
  readonly passwordExpiryNotice?: string | undefined
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function readText(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed !== '' ? trimmed : undefined
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value)
  }
  return undefined
}

function normalizeJderestBase(baseUrl: string, options?: ParseAisEndpointOptions): string {
  const endpoint = parseAisEndpoint(baseUrl, options)
  return endpoint.endsWith('/jderest') ? endpoint : `${endpoint}/jderest`
}

async function readBoundedText(response: Response, bytesMax: number): Promise<string | undefined> {
  const advertised = response.headers.get('content-length')
  if (advertised !== null && Number(advertised) > bytesMax) {
    void response.body?.cancel().catch(() => undefined)
    return undefined
  }
  if (response.body === null) {
    const text = await response.text()
    return new TextEncoder().encode(text).byteLength <= bytesMax ? text : undefined
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) {
        break
      }
      total += value.byteLength
      if (total > bytesMax) {
        await reader.cancel().catch(() => undefined)
        return undefined
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const combined = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    combined.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(combined)
}

interface BoundedJsonReply {
  readonly status: number
  readonly body: unknown
  readonly validJson: boolean
}

function serializeBoundedJson(payload: unknown): string {
  let body: string
  try {
    body = JSON.stringify(payload)
  } catch (cause: unknown) {
    throw new AisAuthError('protocol', 'AIS authentication payload could not be serialized.', {
      dispatch: 'not-sent',
      cause,
    })
  }
  if (new TextEncoder().encode(body).byteLength > AIS_AUTH_REQUEST_BYTES_MAX) {
    throw new AisAuthError('protocol', 'AIS authentication payload exceeds size limit.', {
      dispatch: 'not-sent',
    })
  }
  return body
}

async function postBoundedAuthJson(
  fetcher: typeof globalThis.fetch,
  url: string,
  payload: unknown,
  timeoutMs: number,
  externalSignal?: AbortSignal,
): Promise<BoundedJsonReply> {
  const body = serializeBoundedJson(payload)
  if (externalSignal?.aborted) {
    throw new AisAuthError('cancelled', 'Authentication request was cancelled.', {
      dispatch: 'not-sent',
    })
  }
  const controller = new AbortController()
  let abortedBy: 'timeout' | 'cancelled' | undefined
  const onExternalAbort = () => {
    abortedBy = 'cancelled'
    controller.abort()
  }
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true })
  const timer = setTimeout(() => {
    abortedBy = 'timeout'
    controller.abort()
  }, timeoutMs)

  try {
    const response = await fetcher(url, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body,
      cache: 'no-store',
      credentials: 'omit',
      signal: controller.signal,
    })
    const text = await readBoundedText(response, AIS_AUTH_RESPONSE_BYTES_MAX)
    if (text === undefined) {
      return { status: response.status, body: undefined, validJson: false }
    }
    if (text.trim() === '') {
      return { status: response.status, body: {}, validJson: true }
    }
    try {
      return { status: response.status, body: JSON.parse(text) as unknown, validJson: true }
    } catch {
      return { status: response.status, body: undefined, validJson: false }
    }
  } catch (cause: unknown) {
    if (abortedBy === 'cancelled') {
      throw new AisAuthError('cancelled', 'Authentication request was cancelled.', {
        dispatch: 'sent',
        cause,
      })
    }
    throw new AisAuthError(
      'network',
      abortedBy === 'timeout'
        ? 'EnterpriseOne AIS did not respond before the authentication timeout.'
        : 'Could not reach the EnterpriseOne AIS server.',
      { dispatch: 'sent', cause },
    )
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer)
    }
    externalSignal?.removeEventListener('abort', onExternalAbort)
  }
}

const OPTIONAL_USER_FIELDS: readonly (readonly [
  keyof EnterpriseUser,
  'reply' | 'info',
  readonly string[],
])[] = [
  ['userName', 'info', ['alphaName', 'fullName']],
  ['environment', 'reply', ['environment']],
  ['role', 'reply', ['role']],
  ['addressNumber', 'info', ['addressNumber']],
  ['locale', 'info', ['locale']],
  ['country', 'info', ['country']],
  ['language', 'info', ['langPref', 'language']],
  ['dateFormat', 'info', ['simpleDateFormat', 'dateFormat']],
  ['dateSeparator', 'info', ['dateSeperator', 'dateSeparator']],
  ['decimalFormat', 'info', ['decimalFormat']],
  ['timeZone', 'info', ['userTimeZone', 'timeZone']],
  ['servicePack', 'reply', ['servicePack']],
]

function firstTextFrom(
  record: Record<string, unknown>,
  keys: readonly string[],
): string | undefined {
  for (const key of keys) {
    const value = readText(record[key])
    if (value !== undefined) {
      return value
    }
  }
  return undefined
}

function buildEnterpriseUserFromTokenReply(
  reply: Record<string, unknown>,
  fallbackUserId: string,
): EnterpriseUser {
  const info = isPlainRecord(reply.userInfo) ? reply.userInfo : {}
  const userId = readText(reply.username) ?? readText(info.username) ?? fallbackUserId
  const extras: Record<string, string> = {}
  for (const [target, source, keys] of OPTIONAL_USER_FIELDS) {
    const val = firstTextFrom(source === 'reply' ? reply : info, keys)
    if (val !== undefined) {
      extras[target] = val
    }
  }
  return { userId, ...(extras as Partial<EnterpriseUser>) }
}

function extractPasswordExpiryNotice(reply: Record<string, unknown>): string | undefined {
  if (reply.passwordAboutToExpire !== true) {
    return undefined
  }
  const explicit = readText(reply.passwordExpirationMessage)
  if (explicit !== undefined) {
    return explicit
  }
  const days =
    typeof reply.daysUntilPasswordExpiration === 'number'
      ? reply.daysUntilPasswordExpiration
      : undefined
  return days === undefined
    ? 'Your EnterpriseOne password will expire soon.'
    : `Your EnterpriseOne password expires in ${days} ${days === 1 ? 'day' : 'days'}.`
}

function readErrorMessage(body: unknown): string | undefined {
  if (!isPlainRecord(body)) {
    return undefined
  }
  return readText(body.message) ?? readText(body.jde__simpleMessage) ?? readText(body.exception)
}

/** Validates a restored serialized session (e.g. from Android Keystore / `expo-secure-store`). */
export function parseAisTokenSession(
  raw: unknown,
  options?: ParseAisEndpointOptions,
): AisTokenSession {
  if (!isPlainRecord(raw) || raw.version !== 1) {
    throw new AisAuthError('configuration', 'Saved EnterpriseOne session is invalid.', {
      dispatch: 'not-sent',
    })
  }
  const endpointRaw = readText(raw.endpoint)
  const deviceName = readText(raw.deviceName)
  const token = readText(raw.token)
  const rawUser = isPlainRecord(raw.user) ? raw.user : undefined
  const userId = rawUser ? readText(rawUser.userId) : undefined
  if (!endpointRaw || !deviceName || !token || !rawUser || !userId) {
    throw new AisAuthError('configuration', 'Saved EnterpriseOne session is incomplete.', {
      dispatch: 'not-sent',
    })
  }
  const endpoint = normalizeJderestBase(endpointRaw, options)
  const notice = readText(raw.passwordExpiryNotice)
  return Object.freeze({
    version: 1,
    endpoint,
    deviceName,
    token,
    user: { ...(rawUser as unknown as EnterpriseUser), userId },
    ...(notice !== undefined ? { passwordExpiryNotice: notice } : {}),
  })
}

export interface AisTokenAuthClient {
  readonly endpoint: string
  readonly deviceName: string
  login(credentials: AisLoginCredentials, signal?: AbortSignal): Promise<AisTokenSession>
  validate(session: AisTokenSession, signal?: AbortSignal): Promise<boolean>
  logout(session: AisTokenSession, signal?: AbortSignal): Promise<void>
}

function assertLoginHttpSuccess(reply: BoundedJsonReply): Record<string, unknown> {
  if (reply.status === 401 || reply.status === 403) {
    throw new AisAuthError(
      'credentials',
      readErrorMessage(reply.body) ?? 'Invalid EnterpriseOne username, password, or environment.',
      { dispatch: 'sent', status: reply.status },
    )
  }
  if (reply.status < 200 || reply.status >= 300 || !reply.validJson || !isPlainRecord(reply.body)) {
    throw new AisAuthError(
      'protocol',
      readErrorMessage(reply.body) ?? `EnterpriseOne sign-in failed (HTTP ${reply.status}).`,
      { dispatch: 'sent', status: reply.status },
    )
  }
  return reply.body
}

function assertLoginIdentityMatch(
  body: Record<string, unknown>,
  username: string,
  expectedEnv: string | undefined,
  status: number,
): string {
  const info = isPlainRecord(body.userInfo) ? body.userInfo : undefined
  const token = readText(info?.token)
  const returnedUser = readText(body.username)
  if (!token || !returnedUser || returnedUser.toUpperCase() !== username.toUpperCase()) {
    throw new AisAuthError('protocol', 'EnterpriseOne returned an invalid authentication reply.', {
      dispatch: 'sent',
      status,
    })
  }
  const returnedEnv = readText(body.environment)
  if (expectedEnv && returnedEnv && returnedEnv.toUpperCase() !== expectedEnv.toUpperCase()) {
    throw new AisAuthError(
      'protocol',
      `EnterpriseOne signed into ${returnedEnv} instead of ${expectedEnv}.`,
      { dispatch: 'sent', status },
    )
  }
  return token
}

function parseLoginResponse(
  reply: BoundedJsonReply,
  username: string,
  expectedEnv: string | undefined,
  endpoint: string,
  deviceName: string,
): AisTokenSession {
  const body = assertLoginHttpSuccess(reply)
  const token = assertLoginIdentityMatch(body, username, expectedEnv, reply.status)
  const passwordExpiryNotice = extractPasswordExpiryNotice(body)
  return Object.freeze({
    version: 1,
    endpoint,
    deviceName,
    token,
    user: buildEnterpriseUserFromTokenReply(body, username),
    ...(passwordExpiryNotice !== undefined ? { passwordExpiryNotice } : {}),
  })
}

/** Creates a direct AIS v2 token authentication client (`/jderest/v2/tokenrequest`). */
export function createAisTokenAuthClient(config: AisTokenAuthConfig): AisTokenAuthClient {
  const deviceName = config.deviceName.trim()
  if (deviceName === '') {
    throw new AisAuthError('configuration', 'AIS deviceName must be a non-empty string.', {
      dispatch: 'not-sent',
    })
  }
  let endpoint: string
  try {
    endpoint = normalizeJderestBase(config.baseUrl, config)
  } catch (cause: unknown) {
    throw new AisAuthError(
      'configuration',
      cause instanceof Error ? cause.message : 'Invalid AIS endpoint.',
      { dispatch: 'not-sent', cause },
    )
  }
  const fetcher = config.fetch ?? globalThis.fetch
  const timeoutMs = config.timeoutMs ?? AIS_AUTH_TIMEOUT_MS

  return {
    endpoint,
    deviceName,
    async login(credentials, signal) {
      const username = credentials.username.trim()
      if (username === '' || credentials.password === '') {
        throw new AisAuthError('credentials', 'Enter your EnterpriseOne username and password.', {
          dispatch: 'not-sent',
        })
      }
      const environment = credentials.environment?.trim() || config.environment?.trim()
      const role = credentials.role?.trim() || config.role?.trim()
      const payload: Record<string, string> = {
        deviceName,
        username,
        password: credentials.password,
        ...(environment ? { environment } : {}),
        ...(role ? { role } : {}),
        ...(config.appVersion ? { appVersion: config.appVersion } : {}),
      }
      const reply = await postBoundedAuthJson(
        fetcher,
        `${endpoint}/v2/tokenrequest`,
        payload,
        timeoutMs,
        signal,
      )
      return parseLoginResponse(reply, username, environment, endpoint, deviceName)
    },

    async validate(session, signal) {
      const reply = await postBoundedAuthJson(
        fetcher,
        `${session.endpoint}/v2/tokenrequest/validate`,
        { deviceName: session.deviceName, token: session.token, touch: false },
        timeoutMs,
        signal,
      )
      if (reply.status === 444 || reply.status === 401 || reply.status === 403) {
        return false
      }
      if (reply.status < 200 || reply.status >= 300 || !reply.validJson) {
        throw new AisAuthError('protocol', `Session validation failed (HTTP ${reply.status}).`, {
          dispatch: 'sent',
          status: reply.status,
        })
      }
      if (isInvalidAisTokenReply(reply.body)) {
        return false
      }
      return isPlainRecord(reply.body) ? reply.body.isValidSession !== false : true
    },

    async logout(session, signal) {
      await postBoundedAuthJson(
        fetcher,
        `${session.endpoint}/v2/tokenrequest/logout`,
        {
          deviceName: session.deviceName,
          token: session.token,
          ...(config.appVersion ? { appVersion: config.appVersion } : {}),
        },
        timeoutMs,
        signal,
      )
    },
  }
}
