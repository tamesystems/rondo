import {
  isInvalidAisTokenReply,
  parseAisEndpoint,
  type ParseAisEndpointOptions,
} from '@tamesystems/jde-wire'

import { AisAuthError } from './errors.ts'
import type { EnterpriseUser } from './orchestration.ts'
import {
  cancelTimer,
  createAbortController,
  isPlainRecord,
  readBoundedResponseBytesAsText,
  readTrimmedText,
  resolveFetch,
  scheduleTimer,
  utf8ByteLength,
} from './runtime.ts'
import type { AbortSignalLike, FetchLike } from './transport-types.ts'

/**
 * Default timeout in milliseconds for AIS `/v2/tokenrequest` auth requests.
 *
 * @public
 */
export const AIS_AUTH_TIMEOUT_MS: number = 20_000

/**
 * Maximum request payload size in bytes accepted for AIS authentication calls.
 *
 * @public
 */
export const AIS_AUTH_REQUEST_BYTES_MAX: number = 16_384

/**
 * Maximum response payload size in bytes accepted for AIS authentication calls.
 *
 * @public
 */
export const AIS_AUTH_RESPONSE_BYTES_MAX: number = 65_536

/**
 * Identity verification policy for AIS token login and restored session parsing.
 *
 * @public
 */
export type AisIdentityPolicy = 'standard' | 'strict'

/**
 * Configuration for `createAisTokenAuthClient`.
 *
 * @public
 */
export interface AisTokenAuthConfig extends ParseAisEndpointOptions {
  /** Base AIS server URL (for example `https://ais.example.com` or `https://ais.example.com/jderest`). */
  readonly baseUrl: string
  /** Optional default JDE environment (for example `JDV920`, `JPD920`). */
  readonly environment?: string | undefined
  /** Optional default JDE role (for example `*ALL`). */
  readonly role?: string | undefined
  /** Identity verification policy for login responses (`'standard'` by default). */
  readonly identityPolicy?: AisIdentityPolicy | undefined
  /** Required AIS device identifier (for example `e1-handheld-01`). */
  readonly deviceName: string
  /** Optional application version tag reported to AIS. */
  readonly appVersion?: string | undefined
  readonly timeoutMs?: number | undefined
  readonly fetch?: FetchLike | undefined
}

/**
 * Options for `parseAisTokenSession`.
 *
 * @public
 */
export interface ParseAisTokenSessionOptions extends ParseAisEndpointOptions {
  /** Identity verification policy for restored sessions (`'standard'` by default). */
  readonly identityPolicy?: AisIdentityPolicy | undefined
  /** Optional JDE environment that the restored session must match. */
  readonly expectedEnvironment?: string | undefined
  /** Optional JDE role that the restored session must match. */
  readonly expectedRole?: string | undefined
}

/**
 * Credentials submitted to `AisTokenAuthClient.login`.
 *
 * @public
 */
export interface AisLoginCredentials {
  readonly username: string
  readonly password: string
  readonly environment?: string | undefined
  readonly role?: string | undefined
}

/**
 * Serializable AIS token session suitable for secure keystore persistence.
 *
 * @public
 */
export interface AisTokenSession {
  readonly version: 1
  readonly endpoint: string
  readonly deviceName: string
  readonly token: string
  readonly user: EnterpriseUser
  readonly passwordExpiryNotice?: string | undefined
}

/**
 * Direct AIS v2 token authentication client (`/jderest/v2/tokenrequest`, `/validate`, `/logout`).
 *
 * @public
 */
export interface AisTokenAuthClient {
  readonly endpoint: string
  readonly deviceName: string
  login(credentials: AisLoginCredentials, signal?: AbortSignalLike): Promise<AisTokenSession>
  validate(session: AisTokenSession, signal?: AbortSignalLike): Promise<boolean>
  logout(session: AisTokenSession, signal?: AbortSignalLike): Promise<void>
}

interface BoundedJsonReply {
  readonly status: number
  readonly body: unknown
  readonly validJson: boolean
}

function normalizeJderestBase(baseUrl: string, options?: ParseAisEndpointOptions): string {
  const endpoint = parseAisEndpoint(baseUrl, options).replace(/\/$/, '')
  return endpoint.endsWith('/jderest') ? endpoint : `${endpoint}/jderest`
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
  if (utf8ByteLength(body) > AIS_AUTH_REQUEST_BYTES_MAX) {
    throw new AisAuthError('protocol', 'AIS authentication payload exceeds size limit.', {
      dispatch: 'not-sent',
    })
  }
  return body
}

function parseAuthReplyText(status: number, text: string | undefined): BoundedJsonReply {
  if (text === undefined) {
    return { status, body: undefined, validJson: false }
  }
  if (text.trim() === '') {
    return { status, body: {}, validJson: true }
  }
  try {
    return { status, body: JSON.parse(text) as unknown, validJson: true }
  } catch {
    return { status, body: undefined, validJson: false }
  }
}

async function postBoundedAuthJson(
  fetcher: FetchLike,
  url: string,
  payload: unknown,
  timeoutMs: number,
  externalSignal?: AbortSignalLike,
): Promise<BoundedJsonReply> {
  const body = serializeBoundedJson(payload)
  if (externalSignal?.aborted) {
    throw new AisAuthError('cancelled', 'Authentication request was cancelled.', {
      dispatch: 'not-sent',
    })
  }
  const controller = createAbortController()
  let abortedBy: 'timeout' | 'cancelled' | undefined
  const onExternalAbort = () => {
    abortedBy = 'cancelled'
    controller.abort()
  }
  externalSignal?.addEventListener?.('abort', onExternalAbort, { once: true })
  const timer = scheduleTimer(() => {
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
    const text = await readBoundedResponseBytesAsText(response, AIS_AUTH_RESPONSE_BYTES_MAX)
    return parseAuthReplyText(response.status, text)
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
    cancelTimer(timer)
    externalSignal?.removeEventListener?.('abort', onExternalAbort)
  }
}

const OPTIONAL_USER_FIELDS = [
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
] as const

function nonblankText(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined
}

function configError(message: string): never {
  throw new AisAuthError('configuration', message, { dispatch: 'not-sent' })
}

function parseIdentityPolicy(policy: unknown): AisIdentityPolicy {
  if (policy === undefined || policy === 'standard' || policy === 'strict') {
    return policy ?? 'standard'
  }
  configError('AIS identityPolicy must be "standard" or "strict".')
}

function parseIdentityField(
  value: unknown,
  label: string,
  rejectBlank: boolean,
): string | undefined {
  if (value === undefined) {
    return undefined
  }
  if (typeof value !== 'string') {
    configError(`${label} must be a string.`)
  }
  const trimmed = value.trim()
  if (trimmed === '') {
    return rejectBlank ? configError(`${label} must be a non-empty string.`) : undefined
  }
  return trimmed
}

function matchesIdentity(
  actual: string | undefined,
  expected: string,
  policy: AisIdentityPolicy,
): boolean {
  if (actual === undefined) {
    return false
  }
  const fold = (text: string) =>
    policy === 'strict'
      ? text.trim().replace(/[a-z]/g, (char) => char.toUpperCase())
      : text.trim().toUpperCase()
  return fold(actual) === fold(expected)
}

function firstTextFrom(
  record: Record<string, unknown>,
  keys: readonly string[],
): string | undefined {
  for (const key of keys) {
    const value = key === 'addressNumber' ? readTrimmedText(record[key]) : nonblankText(record[key])
    if (value !== undefined) {
      return value
    }
  }
  return undefined
}

function buildEnterpriseUserFromTokenReply(
  reply: Record<string, unknown>,
  userId: string,
): EnterpriseUser {
  const info = isPlainRecord(reply['userInfo']) ? reply['userInfo'] : {}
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
  if (reply['passwordAboutToExpire'] !== true) {
    return undefined
  }
  const explicit = readTrimmedText(reply['passwordExpirationMessage'])
  if (explicit !== undefined) {
    return explicit
  }
  const days =
    typeof reply['daysUntilPasswordExpiration'] === 'number'
      ? reply['daysUntilPasswordExpiration']
      : undefined
  if (days === undefined) {
    return 'Your EnterpriseOne password will expire soon.'
  }
  return `Your EnterpriseOne password expires in ${days} ${days === 1 ? 'day' : 'days'}.`
}

function readErrorMessage(body: unknown): string | undefined {
  if (!isPlainRecord(body)) {
    return undefined
  }
  return (
    readTrimmedText(body['message']) ??
    readTrimmedText(body['jde__simpleMessage']) ??
    readTrimmedText(body['exception'])
  )
}

function parseSessionEndpoint(endpointRaw: string, options?: ParseAisEndpointOptions): string {
  try {
    return normalizeJderestBase(endpointRaw, options)
  } catch (cause: unknown) {
    throw new AisAuthError(
      'configuration',
      cause instanceof Error ? cause.message : 'Saved EnterpriseOne endpoint is invalid.',
      { dispatch: 'not-sent', cause },
    )
  }
}

function invalidSavedIdentity(): never {
  throw new AisAuthError('configuration', 'Saved EnterpriseOne identity is invalid.', {
    dispatch: 'not-sent',
  })
}

function savedTextFields(raw: unknown, keys: readonly string[]): Record<string, string> {
  if (!isPlainRecord(raw)) {
    return invalidSavedIdentity()
  }
  const fields: Record<string, string> = {}
  for (const key of keys) {
    const value = raw[key]
    if (value !== undefined) {
      if (typeof value !== 'string') {
        return invalidSavedIdentity()
      }
      fields[key] = value
    }
  }
  return fields
}

function parseSavedAuthority(raw: unknown): NonNullable<EnterpriseUser['udoAuthority']> {
  if (
    !isPlainRecord(raw) ||
    typeof raw['canCreate'] !== 'boolean' ||
    typeof raw['canPublish'] !== 'boolean' ||
    typeof raw['canReserve'] !== 'boolean'
  ) {
    return invalidSavedIdentity()
  }
  return {
    canCreate: raw['canCreate'],
    canPublish: raw['canPublish'],
    canReserve: raw['canReserve'],
  }
}

function parseSavedRoles(raw: unknown): readonly string[] {
  if (!Array.isArray(raw)) {
    return invalidSavedIdentity()
  }
  const roles: string[] = []
  for (const role of raw) {
    if (typeof role !== 'string') {
      return invalidSavedIdentity()
    }
    roles.push(role)
  }
  return roles
}

function trimSavedIdentityFields(user: EnterpriseUser): void {
  for (const key of ['environment', 'role'] as const) {
    const trimmed = user[key]?.trim()
    if (trimmed === '') {
      delete user[key]
    } else if (trimmed !== undefined) {
      user[key] = trimmed
    }
  }
}

function parseSavedUser(raw: unknown): EnterpriseUser {
  if (!isPlainRecord(raw) || raw['displayOnly'] !== undefined) {
    return invalidSavedIdentity()
  }
  const userId = nonblankText(raw['userId'])
  if (!userId) {
    return invalidSavedIdentity()
  }
  const user: EnterpriseUser = {
    userId,
    ...savedTextFields(
      raw,
      OPTIONAL_USER_FIELDS.map(([key]) => key),
    ),
  }
  trimSavedIdentityFields(user)
  for (const key of ['isRtl', 'accessibilityMode'] as const) {
    const field = raw[key]
    if (field === undefined) {
      continue
    }
    if (typeof field !== 'boolean') {
      return invalidSavedIdentity()
    }
    user[key] = field
  }
  if (raw['roles'] !== undefined) {
    user.roles = parseSavedRoles(raw['roles'])
  }
  if (raw['udoAuthority'] !== undefined) {
    user.udoAuthority = parseSavedAuthority(raw['udoAuthority'])
  }
  if (raw['activePage'] !== undefined) {
    user.activePage = savedTextFields(raw['activePage'], ['omwObjectName', 'prodCode', 'name'])
  }
  return user
}

function assertSavedSessionIdentity(
  user: EnterpriseUser,
  expectedEnv: string | undefined,
  expectedRole: string | undefined,
  policy: AisIdentityPolicy,
): void {
  if (policy === 'strict' && user.environment === undefined) {
    configError('Saved EnterpriseOne session is missing its signed-in environment.')
  }
  if (expectedEnv !== undefined && !matchesIdentity(user.environment, expectedEnv, policy)) {
    configError(`Saved EnterpriseOne session does not match expected environment ${expectedEnv}.`)
  }
  if (expectedRole !== undefined && !matchesIdentity(user.role, expectedRole, policy)) {
    configError(`Saved EnterpriseOne session does not match expected role ${expectedRole}.`)
  }
}

/**
 * Validates and freezes a restored serialized `AisTokenSession`.
 *
 * @public
 */
export function parseAisTokenSession(
  raw: unknown,
  options?: ParseAisTokenSessionOptions,
): AisTokenSession {
  const policy = parseIdentityPolicy(options?.identityPolicy)
  const strict = policy === 'strict'
  const expectedEnv = parseIdentityField(
    options?.expectedEnvironment,
    'Expected environment',
    strict,
  )
  const expectedRole = parseIdentityField(options?.expectedRole, 'Expected role', strict)
  if (!isPlainRecord(raw) || raw['version'] !== 1) {
    throw new AisAuthError('configuration', 'Saved EnterpriseOne session is invalid.', {
      dispatch: 'not-sent',
    })
  }
  const endpointRaw = nonblankText(raw['endpoint'])
  const deviceName = nonblankText(raw['deviceName'])
  const token = nonblankText(raw['token'])
  if (!endpointRaw || !deviceName || !token) {
    throw new AisAuthError('configuration', 'Saved EnterpriseOne session is incomplete.', {
      dispatch: 'not-sent',
    })
  }
  const endpoint = parseSessionEndpoint(endpointRaw, options)
  const user = parseSavedUser(raw['user'])
  assertSavedSessionIdentity(user, expectedEnv, expectedRole, policy)
  const notice = nonblankText(raw['passwordExpiryNotice'])
  return Object.freeze({
    version: 1,
    endpoint,
    deviceName,
    token,
    user,
    ...(notice !== undefined ? { passwordExpiryNotice: notice } : {}),
  })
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

function protocolError(message: string, status: number): never {
  throw new AisAuthError('protocol', message, { dispatch: 'sent', status })
}

function assertLoginEnvAndRole(
  body: Record<string, unknown>,
  expectedEnv: string | undefined,
  expectedRole: string | undefined,
  policy: AisIdentityPolicy,
  status: number,
): void {
  const returnedEnv = nonblankText(body['environment'])
  if (policy === 'strict' && returnedEnv === undefined) {
    protocolError('EnterpriseOne did not return the signed-in environment.', status)
  }
  if (expectedEnv && !matchesIdentity(returnedEnv, expectedEnv, policy)) {
    protocolError(`EnterpriseOne did not confirm the requested environment ${expectedEnv}.`, status)
  }
  if (
    policy === 'strict' &&
    expectedRole &&
    !matchesIdentity(nonblankText(body['role']), expectedRole, policy)
  ) {
    protocolError(`EnterpriseOne did not confirm the requested role ${expectedRole}.`, status)
  }
}

function assertLoginIdentityMatch(
  body: Record<string, unknown>,
  username: string,
  expectedEnv: string | undefined,
  expectedRole: string | undefined,
  policy: AisIdentityPolicy,
  status: number,
): { token: string; userId: string } {
  const info = isPlainRecord(body['userInfo']) ? body['userInfo'] : undefined
  const token = nonblankText(info?.['token'])
  const returnedUser = nonblankText(body['username'])
  if (!token || !returnedUser || !matchesIdentity(returnedUser, username, policy)) {
    throw new AisAuthError('protocol', 'EnterpriseOne returned an invalid authentication reply.', {
      dispatch: 'sent',
      status,
    })
  }
  assertLoginEnvAndRole(body, expectedEnv, expectedRole, policy, status)
  return { token, userId: returnedUser }
}

function parseLoginResponse(
  reply: BoundedJsonReply,
  username: string,
  expectedEnv: string | undefined,
  expectedRole: string | undefined,
  policy: AisIdentityPolicy,
  endpoint: string,
  deviceName: string,
): AisTokenSession {
  const body = assertLoginHttpSuccess(reply)
  const { token, userId } = assertLoginIdentityMatch(
    body,
    username,
    expectedEnv,
    expectedRole,
    policy,
    reply.status,
  )
  const passwordExpiryNotice = extractPasswordExpiryNotice(body)
  return Object.freeze({
    version: 1,
    endpoint,
    deviceName,
    token,
    user: buildEnterpriseUserFromTokenReply(body, userId),
    ...(passwordExpiryNotice !== undefined ? { passwordExpiryNotice } : {}),
  })
}

/**
 * Creates a direct AIS v2 token authentication client (`/jderest/v2/tokenrequest`).
 *
 * @public
 */
export function createAisTokenAuthClient(config: AisTokenAuthConfig): AisTokenAuthClient {
  const deviceName = config.deviceName.trim()
  if (deviceName === '') {
    throw new AisAuthError('configuration', 'AIS deviceName must be a non-empty string.', {
      dispatch: 'not-sent',
    })
  }
  const policy = parseIdentityPolicy(config.identityPolicy)
  const strict = policy === 'strict'
  const defaultEnv = parseIdentityField(config.environment, 'AIS environment', strict)
  const defaultRole = parseIdentityField(config.role, 'AIS role', strict)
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
  const fetcher = resolveFetch(config.fetch)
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
      const environment =
        parseIdentityField(credentials.environment, 'AIS environment', false) ?? defaultEnv
      const role = parseIdentityField(credentials.role, 'AIS role', false) ?? defaultRole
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
      return parseLoginResponse(reply, username, environment, role, policy, endpoint, deviceName)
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
      return isPlainRecord(reply.body) && reply.body['isValidSession'] === true
    },

    async logout(session, signal) {
      const reply = await postBoundedAuthJson(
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
      if (reply.status < 200 || reply.status >= 300) {
        throw new AisAuthError('protocol', 'EnterpriseOne did not confirm sign-out.', {
          dispatch: 'sent',
          status: reply.status,
        })
      }
    },
  }
}
