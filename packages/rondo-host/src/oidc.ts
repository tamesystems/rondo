import {
  AIS_AUTH_RESPONSE_BYTES_MAX,
  AIS_AUTH_TIMEOUT_MS,
  AisAuthError,
  AisSessionExpiredError,
} from './ais-auth.ts'
import { parseAisEndpoint, type ParseAisEndpointOptions } from './ais-wire.ts'
import type { EnterpriseUser } from './orchestration.ts'

// Vendor-neutral OAuth 2.0 / OIDC PKCE discovery, token exchange, JWT claims parsing, and
// single-flight refresh-token rotation for standalone EnterpriseOne runtimes (Android handhelds,
// standalone Studio, Node). Enforces HTTPS endpoints and bounded response reads.

const DEFAULT_REFRESH_SKEW_MS = 60_000
const DEFAULT_EXPIRES_IN_SECONDS = 3_600

export interface OidcDiscoveryDocument {
  readonly issuer: string
  readonly authorizationEndpoint: string
  readonly tokenEndpoint: string
  readonly userinfoEndpoint?: string | undefined
}

export interface OidcTokenSet {
  readonly accessToken: string
  readonly tokenType: string
  readonly expiresAt: number
  readonly refreshToken?: string | undefined
  readonly idToken?: string | undefined
  readonly scope?: string | undefined
}

export interface OidcHttpOptions extends ParseAisEndpointOptions {
  readonly timeoutMs?: number | undefined
  readonly fetch?: typeof globalThis.fetch | undefined
  readonly now?: (() => number) | undefined
  readonly signal?: AbortSignal | undefined
}

export interface OidcCodeExchangeRequest extends OidcHttpOptions {
  readonly tokenEndpoint: string
  readonly clientId: string
  readonly code: string
  readonly codeVerifier: string
  readonly redirectUri: string
}

export interface OidcRefreshRequest extends OidcHttpOptions {
  readonly tokenEndpoint: string
  readonly clientId: string
  readonly refreshToken: string
  readonly scope?: string | undefined
}

export interface OidcTokenManagerOptions extends OidcHttpOptions {
  readonly tokenEndpoint: string
  readonly clientId: string
  readonly initialTokens: OidcTokenSet
  readonly refreshSkewMs?: number | undefined
  readonly onTokensUpdated?: ((tokens: OidcTokenSet) => void | Promise<void>) | undefined
  readonly onSessionExpired?: ((error: AisSessionExpiredError) => void) | undefined
}

export interface OidcTokenManager {
  readonly getAccessToken: () => Promise<string>
  readonly currentTokens: () => OidcTokenSet
}

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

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

/** Pure base64url JWT payload decoder (works in Node, browsers, and React Native Hermes). */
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
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes))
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

/** Extracts an `EnterpriseUser` identity from OIDC `id_token` or `access_token` JWT claims. */
export function extractOidcUser(
  tokens: Pick<OidcTokenSet, 'idToken' | 'accessToken'>,
  fallback?: { readonly userId?: string | undefined; readonly environment?: string | undefined },
): EnterpriseUser {
  const claims = decodeJwtClaims(tokens.idToken) ?? decodeJwtClaims(tokens.accessToken) ?? {}
  const fallbackId = fallback?.userId?.trim()
  const candidateId = firstClaimString(claims, USER_ID_CLAIM_KEYS) ?? (fallbackId || undefined)
  const userName = readNonEmptyString(claims, 'name')
  const env = fallback?.environment?.trim()
  return {
    userId: candidateId ?? 'OIDC_USER',
    ...(userName ? { userName } : {}),
    ...(env ? { environment: env } : {}),
  }
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string | undefined> {
  const advertised = response.headers.get('content-length')
  if (advertised !== null && Number(advertised) > maxBytes) {
    void response.body?.cancel().catch(() => undefined)
    return undefined
  }
  if (response.body === null) {
    const text = await response.text()
    return new TextEncoder().encode(text).byteLength <= maxBytes ? text : undefined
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
      if (total > maxBytes) {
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

async function fetchBoundedJson(
  url: string,
  init: RequestInit,
  options: OidcHttpOptions,
): Promise<{ readonly status: number; readonly body: unknown; readonly validJson: boolean }> {
  const fetcher = options.fetch ?? globalThis.fetch
  const timeoutMs = options.timeoutMs ?? AIS_AUTH_TIMEOUT_MS
  if (options.signal?.aborted) {
    throw new AisAuthError('cancelled', 'OIDC request was cancelled.', { dispatch: 'not-sent' })
  }
  const controller = new AbortController()
  let abortedBy: 'timeout' | 'cancelled' | undefined
  const onExternalAbort = () => {
    abortedBy = 'cancelled'
    controller.abort()
  }
  options.signal?.addEventListener('abort', onExternalAbort, { once: true })
  const timer = setTimeout(() => {
    abortedBy = 'timeout'
    controller.abort()
  }, timeoutMs)
  let response: Response
  try {
    response = await fetcher(url, { ...init, signal: controller.signal })
  } catch (cause: unknown) {
    if (abortedBy === 'cancelled') {
      throw new AisAuthError('cancelled', 'OIDC request was cancelled.', {
        dispatch: 'sent',
        cause,
      })
    }
    if (abortedBy === 'timeout') {
      throw new AisAuthError('network', 'Identity provider request timed out.', {
        dispatch: 'sent',
        cause,
      })
    }
    throw new AisAuthError('network', 'Could not reach the identity provider.', {
      dispatch: 'sent',
      cause,
    })
  } finally {
    clearTimeout(timer)
    options.signal?.removeEventListener('abort', onExternalAbort)
  }
  const text = await readBoundedText(response, AIS_AUTH_RESPONSE_BYTES_MAX)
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

function raiseTokenHttpError(
  status: number,
  rec: Record<string, unknown> | undefined,
  treatClientErrorAsExpired: boolean,
): never {
  const errDesc = rec ? readNonEmptyString(rec, 'error_description') : undefined
  const errCode = rec ? readNonEmptyString(rec, 'error') : undefined
  const detail = errDesc ?? errCode ?? `HTTP ${status}`
  if (treatClientErrorAsExpired && (status === 400 || status === 401)) {
    throw new AisSessionExpiredError(
      `Your SSO session expired (${detail}). Sign in again to continue.`,
      status,
    )
  }
  throw new AisAuthError('credentials', `OIDC token request failed: ${detail}.`, {
    dispatch: 'sent',
    status,
  })
}

function resolveTokenExpiryMs(
  accessToken: string,
  rec: Record<string, unknown>,
  nowMs: number,
): number {
  const claimsExp = decodeJwtClaims(accessToken)?.exp
  if (typeof claimsExp === 'number' && Number.isFinite(claimsExp)) {
    return claimsExp * 1_000
  }
  const rawExpires = rec.expires_in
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
  treatClientErrorAsExpired = false,
): OidcTokenSet {
  const rec = reply.validJson && isPlainRecord(reply.body) ? reply.body : undefined
  if (reply.status < 200 || reply.status >= 300) {
    raiseTokenHttpError(reply.status, rec, treatClientErrorAsExpired)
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

/** Fetches `/.well-known/openid-configuration` from an HTTPS OIDC issuer. */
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
  return {
    issuer: readNonEmptyString(reply.body, 'issuer') ?? issuer,
    authorizationEndpoint: parseAisEndpoint(authEp, options),
    tokenEndpoint: parseAisEndpoint(tokenEp, options),
    ...(userinfoEp ? { userinfoEndpoint: parseAisEndpoint(userinfoEp, options) } : {}),
  }
}

/** Exchanges an OAuth 2.0 / OIDC PKCE authorization code for access, refresh, and ID tokens. */
export async function exchangeOidcAuthorizationCode(
  request: OidcCodeExchangeRequest,
): Promise<{ readonly tokens: OidcTokenSet; readonly user: EnterpriseUser }> {
  const tokenEndpoint = parseAisEndpoint(request.tokenEndpoint, request)
  const form = new URLSearchParams()
  form.set('grant_type', 'authorization_code')
  form.set('client_id', request.clientId)
  form.set('code', request.code)
  form.set('code_verifier', request.codeVerifier)
  form.set('redirect_uri', request.redirectUri)
  const reply = await fetchBoundedJson(
    tokenEndpoint,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: form.toString(),
    },
    request,
  )
  const tokens = parseTokenReply(reply, (request.now ?? Date.now)())
  return { tokens, user: extractOidcUser(tokens) }
}

/** Rotates an OAuth 2.0 / OIDC `refresh_token` before expiry; raises `AisSessionExpiredError` on invalid grant. */
export async function refreshOidcTokens(request: OidcRefreshRequest): Promise<OidcTokenSet> {
  const tokenEndpoint = parseAisEndpoint(request.tokenEndpoint, request)
  const form = new URLSearchParams()
  form.set('grant_type', 'refresh_token')
  form.set('client_id', request.clientId)
  form.set('refresh_token', request.refreshToken)
  if (request.scope) {
    form.set('scope', request.scope)
  }
  const reply = await fetchBoundedJson(
    tokenEndpoint,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: form.toString(),
    },
    request,
  )
  return parseTokenReply(reply, (request.now ?? Date.now)(), request.refreshToken, true)
}

/**
 * Single-flight OIDC token manager that automatically rotates refresh tokens before expiry
 * and invokes `onSessionExpired` when refresh fails or no refresh token is available.
 */
export function createOidcTokenManager(options: OidcTokenManagerOptions): OidcTokenManager {
  let tokens = options.initialTokens
  let inflight: Promise<string> | undefined
  const skewMs = options.refreshSkewMs ?? DEFAULT_REFRESH_SKEW_MS
  const now = options.now ?? Date.now

  const runRefresh = async (): Promise<string> => {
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
      const next = await refreshOidcTokens({
        tokenEndpoint: options.tokenEndpoint,
        clientId: options.clientId,
        refreshToken,
        scope: tokens.scope,
        fetch: options.fetch,
        timeoutMs: options.timeoutMs,
        now,
        allowInsecureHttp: options.allowInsecureHttp,
      })
      tokens = next
      await options.onTokensUpdated?.(next)
      return next.accessToken
    } catch (caught: unknown) {
      if (caught instanceof AisSessionExpiredError) {
        options.onSessionExpired?.(caught)
      }
      throw caught
    }
  }

  return {
    currentTokens: () => tokens,
    getAccessToken: async () => {
      if (now() < tokens.expiresAt - skewMs) {
        return tokens.accessToken
      }
      if (inflight === undefined) {
        inflight = runRefresh().finally(() => {
          inflight = undefined
        })
      }
      return await inflight
    },
  }
}
