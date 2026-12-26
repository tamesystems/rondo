import { parseAisEndpoint, type ParseAisEndpointOptions } from '@tamesystems/jde-wire'

import { AIS_AUTH_RESPONSE_BYTES_MAX, AIS_AUTH_TIMEOUT_MS } from './ais-auth.ts'
import { AisAuthError, AisSessionExpiredError, isAisSessionExpiredError } from './errors.ts'
import {
  cancelTimer,
  createAbortController,
  encodeFormUrlEncoded,
  isPlainRecord,
  readBoundedResponseBytesAsText,
  resolveFetch,
  scheduleTimer,
  utf8Decode,
} from './runtime.ts'
import type {
  AbortSignalLike,
  FetchInitLike,
  FetchLike,
  FetchResponseLike,
} from './transport-types.ts'

const DEFAULT_REFRESH_SKEW_MS = 60_000
const DEFAULT_EXPIRES_IN_SECONDS = 3_600

/**
 * Normalized OpenID Connect discovery metadata loaded from `/.well-known/openid-configuration`.
 *
 * @public
 */
export interface OidcDiscoveryDocument {
  readonly issuer: string
  readonly authorizationEndpoint: string
  readonly tokenEndpoint: string
  readonly jwksUri?: string | undefined
  readonly userinfoEndpoint?: string | undefined
}

/**
 * OAuth 2.0 / OIDC token set returned by PKCE exchange or refresh rotation.
 *
 * @public
 */
export interface OidcTokenSet {
  readonly accessToken: string
  readonly tokenType: string
  readonly expiresAt: number
  readonly refreshToken?: string | undefined
  readonly idToken?: string | undefined
  readonly scope?: string | undefined
}

/**
 * Common HTTP and timing options for OIDC discovery, code exchange, and token refresh calls.
 *
 * @public
 */
export interface OidcHttpOptions extends ParseAisEndpointOptions {
  readonly timeoutMs?: number | undefined
  readonly fetch?: FetchLike | undefined
  readonly now?: (() => number) | undefined
  readonly signal?: AbortSignalLike | undefined
}

/**
 * Request parameters for `exchangeOidcAuthorizationCode`.
 *
 * @public
 */
export interface OidcCodeExchangeRequest extends OidcHttpOptions {
  readonly tokenEndpoint: string
  readonly clientId: string
  readonly code: string
  readonly codeVerifier: string
  readonly redirectUri: string
}

/**
 * Request parameters for `refreshOidcTokens`.
 *
 * @public
 */
export interface OidcRefreshRequest extends OidcHttpOptions {
  readonly tokenEndpoint: string
  readonly clientId: string
  readonly refreshToken: string
  readonly scope?: string | undefined
}

/**
 * Options for `createOidcTokenManager`.
 *
 * @public
 */
export interface OidcTokenManagerOptions extends OidcHttpOptions {
  readonly tokenEndpoint: string
  readonly clientId: string
  readonly initialTokens: OidcTokenSet
  readonly refreshSkewMs?: number | undefined
  readonly onTokensUpdated?: ((tokens: OidcTokenSet) => void | Promise<void>) | undefined
  readonly onSessionExpired?: ((error: AisSessionExpiredError) => void) | undefined
}

/**
 * Single-flight OIDC access token provider with automatic refresh-token rotation.
 *
 * @public
 */
export interface OidcTokenManager {
  readonly getAccessToken: () => Promise<string>
  readonly currentTokens: () => OidcTokenSet
}

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

function readNonEmptyString(rec: Record<string, unknown>, key: string): string | undefined {
  const value = rec[key]
  if (typeof value !== 'string') {
    return undefined
  }
  const trimmed = value.trim()
  return trimmed !== '' ? trimmed : undefined
}

function decodeBase64UrlToBytes(input: string): Uint8Array | undefined {
  const normalized = input.replaceAll('-', '+').replaceAll('_', '/')
  const padLen = (4 - (normalized.length % 4)) % 4
  const padded = `${normalized}${'='.repeat(padLen)}`
  const out: number[] = []
  let buffer = 0
  let bits = 0
  for (let i = 0; i < padded.length; i += 1) {
    const ch = padded[i] ?? ''
    if (ch === '=') {
      break
    }
    const idx = BASE64_ALPHABET.indexOf(ch)
    if (idx < 0) {
      return undefined
    }
    buffer = (buffer << 6) | idx
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out.push((buffer >> bits) & 0xff)
    }
  }
  return new Uint8Array(out)
}

/**
 * Pure base64url JWT payload decoder (works in Node, browsers, and React Native Hermes).
 *
 * @public
 */
export function decodeJwtClaims(token: string | undefined): Record<string, unknown> | undefined {
  if (token === undefined) {
    return undefined
  }
  const parts = token.split('.')
  if (parts.length < 2 || !parts[1]) {
    return undefined
  }
  const bytes = decodeBase64UrlToBytes(parts[1])
  if (bytes === undefined) {
    return undefined
  }
  try {
    const parsed: unknown = JSON.parse(utf8Decode(bytes))
    return isPlainRecord(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

const USER_ID_CLAIM_KEYS = ['jde_user', 'preferred_username', 'upn', 'email', 'sub'] as const

function firstClaimString(
  claims: Record<string, unknown>,
  keys: readonly string[],
): string | undefined {
  for (const key of keys) {
    const val = readNonEmptyString(claims, key)
    if (val !== undefined) {
      return val
    }
  }
  return undefined
}

/**
 * Display-only identity derived from unverified OIDC `idToken` or `accessToken` JWT claims.
 *
 * @remarks Never use this identity for authorization, permission, role, environment or trust decisions. It is branded so it cannot be passed where a verified `EnterpriseUser` is required.
 * @public
 */
export interface DisplayOnlyIdentity {
  /** Brand preventing assignment to `EnterpriseUser`. */
  readonly displayOnly: true
  readonly userId: string
  readonly userName?: string | undefined
  readonly environment?: string | undefined
}

/**
 * Extracts a display-only identity from OIDC `idToken` or `accessToken` JWT claims.
 *
 * @remarks The JWT claims are not signature-verified. Use this result for display only; never drive authorization, permission, role, environment or trust decisions from it.
 * @public
 */
export function extractOidcUser(
  tokens: Pick<OidcTokenSet, 'idToken' | 'accessToken'>,
  fallback?: { readonly userId?: string | undefined; readonly environment?: string | undefined },
): DisplayOnlyIdentity {
  const claims = decodeJwtClaims(tokens.idToken) ?? decodeJwtClaims(tokens.accessToken) ?? {}
  const fallbackId = fallback?.userId?.trim()
  const candidateId = firstClaimString(claims, USER_ID_CLAIM_KEYS) ?? (fallbackId || undefined)
  const userName = readNonEmptyString(claims, 'name')
  const env = fallback?.environment?.trim()
  return {
    displayOnly: true,
    userId: candidateId ?? 'OIDC_USER',
    ...(userName ? { userName } : {}),
    ...(env ? { environment: env } : {}),
  }
}

async function parseOidcResponseBody(
  response: FetchResponseLike,
): Promise<{ readonly status: number; readonly body: unknown; readonly validJson: boolean }> {
  const text = await readBoundedResponseBytesAsText(response, AIS_AUTH_RESPONSE_BYTES_MAX)
  if (text === undefined) {
    throw new AisAuthError('protocol', 'Identity provider response exceeded size limit.', {
      dispatch: 'sent',
      status: response.status,
    })
  }
  try {
    return { status: response.status, body: JSON.parse(text) as unknown, validJson: true }
  } catch {
    return { status: response.status, body: text, validJson: false }
  }
}

function classifyOidcFetchError(
  abortedBy: 'timeout' | 'cancelled' | undefined,
  cause: unknown,
): AisAuthError {
  if (abortedBy === 'cancelled') {
    return new AisAuthError('cancelled', 'OIDC request was cancelled.', {
      dispatch: 'sent',
      cause,
    })
  }
  const message =
    abortedBy === 'timeout'
      ? 'Identity provider request timed out.'
      : 'Could not reach the identity provider.'
  return new AisAuthError('network', message, { dispatch: 'sent', cause })
}

async function fetchBoundedJson(
  url: string,
  init: FetchInitLike,
  options: OidcHttpOptions,
): Promise<{ readonly status: number; readonly body: unknown; readonly validJson: boolean }> {
  const fetcher = resolveFetch(options.fetch)
  const timeoutMs = options.timeoutMs ?? AIS_AUTH_TIMEOUT_MS
  if (options.signal?.aborted) {
    throw new AisAuthError('cancelled', 'OIDC request was cancelled.', { dispatch: 'not-sent' })
  }
  const controller = createAbortController()
  let abortedBy: 'timeout' | 'cancelled' | undefined
  const interrupted = new Promise<never>((_, reject) => {
    controller.signal.addEventListener?.('abort', () => reject(controller.signal.reason), {
      once: true,
    })
  })
  const onExternalAbort = () => {
    abortedBy = 'cancelled'
    controller.abort()
  }
  options.signal?.addEventListener?.('abort', onExternalAbort, { once: true })
  const timer = scheduleTimer(() => {
    abortedBy = 'timeout'
    controller.abort()
  }, timeoutMs)
  try {
    const request = fetcher(url, { ...init, signal: controller.signal }).then(parseOidcResponseBody)
    return await Promise.race([request, interrupted])
  } catch (cause: unknown) {
    if (cause instanceof AisAuthError && cause.code === 'protocol') {
      throw cause
    }
    throw classifyOidcFetchError(abortedBy, cause)
  } finally {
    cancelTimer(timer)
    options.signal?.removeEventListener?.('abort', onExternalAbort)
  }
}

function tokenErrorCode(status: number, error: string | undefined) {
  if (status >= 500) {
    return 'network'
  }
  if (status === 401 || status === 403 || error === 'invalid_grant' || error === 'invalid_client') {
    return 'credentials'
  }
  return 'protocol'
}

function raiseTokenHttpError(
  status: number,
  rec: Record<string, unknown> | undefined,
  isRefresh: boolean,
): never {
  const errDesc = rec ? readNonEmptyString(rec, 'error_description') : undefined
  const errCode = rec ? readNonEmptyString(rec, 'error') : undefined
  const detail = errDesc ?? errCode ?? `HTTP ${status}`
  if (isRefresh && errCode === 'invalid_grant' && (status === 400 || status === 401)) {
    throw new AisSessionExpiredError(
      `Your SSO session expired (${detail}). Sign in again to continue.`,
      status,
    )
  }
  const code = tokenErrorCode(status, errCode)
  throw new AisAuthError(code, `OIDC token request failed: ${detail}.`, {
    dispatch: 'sent',
    status,
  })
}

function resolveTokenExpiryMs(
  accessToken: string,
  rec: Record<string, unknown>,
  nowMs: number,
): number {
  if (rec['expires_in'] === 0) {
    return nowMs
  }
  const claimsExp = decodeJwtClaims(accessToken)?.['exp']
  if (typeof claimsExp === 'number' && Number.isFinite(claimsExp)) {
    return claimsExp * 1_000
  }
  const rawExpires = rec['expires_in']
  const expiresSec =
    typeof rawExpires === 'number' && Number.isFinite(rawExpires) && rawExpires > 0
      ? rawExpires
      : DEFAULT_EXPIRES_IN_SECONDS
  return nowMs + expiresSec * 1_000
}

function buildTokenSetFromRecord(
  accessToken: string,
  rec: Record<string, unknown>,
  nowMs: number,
  fallbackRefreshToken?: string,
): OidcTokenSet {
  const refreshToken = readNonEmptyString(rec, 'refresh_token') ?? fallbackRefreshToken
  const idToken = readNonEmptyString(rec, 'id_token')
  const scope = readNonEmptyString(rec, 'scope')
  return {
    accessToken,
    tokenType: readNonEmptyString(rec, 'token_type') ?? 'Bearer',
    expiresAt: resolveTokenExpiryMs(accessToken, rec, nowMs),
    ...(refreshToken ? { refreshToken } : {}),
    ...(idToken ? { idToken } : {}),
    ...(scope ? { scope } : {}),
  }
}

function parseTokenReply(
  reply: { readonly status: number; readonly body: unknown; readonly validJson: boolean },
  nowMs: number,
  fallbackRefreshToken?: string,
  isRefresh = false,
): OidcTokenSet {
  const rec = reply.validJson && isPlainRecord(reply.body) ? reply.body : undefined
  if (reply.status < 200 || reply.status >= 300) {
    raiseTokenHttpError(reply.status, rec, isRefresh)
  }
  const accessToken = rec ? readNonEmptyString(rec, 'access_token') : undefined
  if (rec === undefined || accessToken === undefined) {
    throw new AisAuthError('protocol', 'Identity provider reply did not contain an access_token.', {
      dispatch: 'sent',
      status: reply.status,
    })
  }
  return buildTokenSetFromRecord(accessToken, rec, nowMs, fallbackRefreshToken)
}

/**
 * Fetches `/.well-known/openid-configuration` from an HTTPS OIDC issuer.
 *
 * @public
 */
export async function discoverOidcProvider(
  issuerUrl: string,
  options: OidcHttpOptions = {},
): Promise<OidcDiscoveryDocument> {
  const issuer = parseAisEndpoint(issuerUrl, options)
  const wellKnown = `${issuer}/.well-known/openid-configuration`
  const reply = await fetchBoundedJson(
    wellKnown,
    { method: 'GET', headers: { Accept: 'application/json' } },
    options,
  )
  if (reply.status < 200 || reply.status >= 300 || !reply.validJson || !isPlainRecord(reply.body)) {
    throw new AisAuthError(
      'configuration',
      `Could not load OIDC discovery document (HTTP ${reply.status}).`,
      { dispatch: 'sent', status: reply.status },
    )
  }
  if (reply.body['issuer'] !== issuerUrl) {
    throw new AisAuthError(
      'configuration',
      'OIDC discovery issuer does not match the configured issuer.',
      {
        dispatch: 'sent',
        status: reply.status,
      },
    )
  }
  const authEp = readNonEmptyString(reply.body, 'authorization_endpoint')
  const tokenEp = readNonEmptyString(reply.body, 'token_endpoint')
  if (authEp === undefined || tokenEp === undefined) {
    throw new AisAuthError(
      'configuration',
      'OIDC discovery document is missing authorization_endpoint or token_endpoint.',
      { dispatch: 'sent', status: reply.status },
    )
  }
  const userinfoEp = readNonEmptyString(reply.body, 'userinfo_endpoint')
  const jwksEp = readNonEmptyString(reply.body, 'jwks_uri')
  return {
    issuer: issuerUrl,
    authorizationEndpoint: parseAisEndpoint(authEp, options),
    tokenEndpoint: parseAisEndpoint(tokenEp, options),
    ...(jwksEp ? { jwksUri: parseAisEndpoint(jwksEp, options) } : {}),
    ...(userinfoEp ? { userinfoEndpoint: parseAisEndpoint(userinfoEp, options) } : {}),
  }
}

/**
 * Exchanges an OAuth 2.0 / OIDC PKCE authorization code for access, refresh, and ID tokens.
 *
 * @public
 */
export async function exchangeOidcAuthorizationCode(
  request: OidcCodeExchangeRequest,
): Promise<{ readonly tokens: OidcTokenSet; readonly user: DisplayOnlyIdentity }> {
  const tokenEndpoint = parseAisEndpoint(request.tokenEndpoint, request)
  const body = encodeFormUrlEncoded([
    ['grant_type', 'authorization_code'],
    ['client_id', request.clientId],
    ['code', request.code],
    ['code_verifier', request.codeVerifier],
    ['redirect_uri', request.redirectUri],
  ])
  const reply = await fetchBoundedJson(
    tokenEndpoint,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body,
    },
    request,
  )
  const tokens = parseTokenReply(reply, (request.now ?? Date.now)())
  return { tokens, user: extractOidcUser(tokens) }
}

/**
 * Rotates an OAuth 2.0 / OIDC `refresh_token` before expiry; raises `AisSessionExpiredError`
 * on invalid grant.
 *
 * @public
 */
export async function refreshOidcTokens(request: OidcRefreshRequest): Promise<OidcTokenSet> {
  const tokenEndpoint = parseAisEndpoint(request.tokenEndpoint, request)
  const pairs: [string, string][] = [
    ['grant_type', 'refresh_token'],
    ['client_id', request.clientId],
    ['refresh_token', request.refreshToken],
  ]
  if (request.scope) {
    pairs.push(['scope', request.scope])
  }
  const reply = await fetchBoundedJson(
    tokenEndpoint,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: encodeFormUrlEncoded(pairs),
    },
    request,
  )
  return parseTokenReply(reply, (request.now ?? Date.now)(), request.refreshToken, true)
}

/**
 * Single-flight OIDC token manager that automatically rotates refresh tokens before expiry
 * and invokes `onSessionExpired` when refresh fails or no refresh token is available.
 *
 * @public
 */
export function createOidcTokenManager(options: OidcTokenManagerOptions): OidcTokenManager {
  let tokens = options.initialTokens
  let pendingSave: OidcTokenSet | undefined
  let inflight: Promise<string> | undefined
  const skewMs = options.refreshSkewMs ?? DEFAULT_REFRESH_SKEW_MS
  const now = options.now ?? Date.now

  const refresh = async (): Promise<OidcTokenSet> => {
    const refreshToken = tokens.refreshToken
    if (refreshToken === undefined || refreshToken.trim() === '') {
      const expired = new AisSessionExpiredError(
        'Your SSO access token expired and cannot be refreshed automatically. Sign in again.',
        401,
      )
      options.onSessionExpired?.(expired)
      throw expired
    }
    try {
      return await refreshOidcTokens({
        tokenEndpoint: options.tokenEndpoint,
        clientId: options.clientId,
        refreshToken,
        scope: tokens.scope,
        fetch: options.fetch,
        timeoutMs: options.timeoutMs,
        now,
        signal: options.signal,
        allowRelative: options.allowRelative,
        allowInsecureHttp: options.allowInsecureHttp,
      })
    } catch (caught: unknown) {
      if (isAisSessionExpiredError(caught)) {
        options.onSessionExpired?.(caught)
      }
      throw caught
    }
  }

  const rotateAndSave = async (): Promise<string> => {
    pendingSave ??= await refresh()
    await options.onTokensUpdated?.(pendingSave)
    tokens = pendingSave
    pendingSave = undefined
    if (now() >= tokens.expiresAt) {
      throw new AisSessionExpiredError('Your SSO access token expired.', 401)
    }
    return tokens.accessToken
  }

  return {
    currentTokens: () => tokens,
    getAccessToken: async () => {
      if (inflight) {
        return await inflight
      }
      const refreshAt = tokens.expiresAt - (tokens.refreshToken?.trim() ? skewMs : 0)
      if (!pendingSave && now() < refreshAt) {
        return tokens.accessToken
      }
      inflight = Promise.resolve()
        .then(rotateAndSave)
        .finally(() => {
          inflight = undefined
        })
      return await inflight
    },
  }
}
