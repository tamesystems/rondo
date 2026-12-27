import { parseAisEndpoint, redactInlineSecrets } from '@tamesystems/jde-wire'

import { AIS_AUTH_RESPONSE_BYTES_MAX, AIS_AUTH_TIMEOUT_MS } from './ais-auth.ts'
import { AisAuthError } from './errors.ts'
import type { OidcHttpOptions } from './oidc.ts'
import {
  cancelTimer,
  createAbortController,
  isPlainRecord,
  readBoundedResponseBytesAsText,
  resolveFetch,
  scheduleTimer,
  utf8Decode,
  utf8Encode,
} from './runtime.ts'

const DEFAULT_CLOCK_SKEW_MS = 60_000
const MAX_JWKS_KEYS = 64
const ALLOWED_ALGS: ReadonlySet<string> = new Set(['RS256', 'ES256', 'EdDSA'])
const FORBIDDEN_HEADER_KEYS = ['jwk', 'jku', 'x5u', 'x5c'] as const
const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const USER_ID_CLAIM_KEYS = ['jde_user', 'preferred_username', 'upn', 'email', 'sub'] as const

/**
 * Single JSON Web Key entry parsed from an OIDC provider JWKS document.
 *
 * @public
 */
export interface OidcJwk {
  readonly kty: string
  readonly kid?: string | undefined
  readonly use?: string | undefined
  readonly alg?: string | undefined
  readonly crv?: string | undefined
  readonly n?: string | undefined
  readonly e?: string | undefined
  readonly x?: string | undefined
  readonly y?: string | undefined
}

/**
 * JSON Web Key Set document fetched from an OIDC provider's `jwks_uri`.
 *
 * @public
 */
export interface OidcJwkSet {
  readonly keys: readonly OidcJwk[]
}

/**
 * Options for cryptographic OIDC ID Token verification (`verifyOidcIdToken`).
 *
 * @public
 */
export interface OidcIdTokenVerifyOptions extends OidcHttpOptions {
  readonly idToken: string | undefined
  readonly expectedIssuer: string
  readonly expectedAudience: string
  readonly expectedNonce?: string | undefined
  readonly jwksUri?: string | undefined
  readonly jwks?: OidcJwkSet | undefined
  readonly clockSkewMs?: number | undefined
}

/**
 * Cryptographically verified OIDC identity extracted from a signature-validated ID Token.
 *
 * @remarks Distinct from `DisplayOnlyIdentity` (unverified JWT decode) and from AIS-server-confirmed `EnterpriseUser`.
 * @public
 */
export interface VerifiedOidcIdentity {
  readonly verifiedOidc: true
  readonly issuer: string
  readonly subject: string
  readonly userId: string
  readonly userName?: string | undefined
  readonly nonce?: string | undefined
  readonly expiresAt: number
  readonly claims: Readonly<Record<string, unknown>>
}

function readString(rec: Record<string, unknown>, key: string): string | undefined {
  const val = rec[key]
  return typeof val === 'string' && val.trim() !== '' ? val.trim() : undefined
}

function decodeBase64Url(input: string): Uint8Array | undefined {
  if (input === '' || /[^A-Za-z0-9_-]/.test(input)) {
    return undefined
  }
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

function constantTimeEquals(a: string, b: string): boolean {
  const len = Math.max(a.length, b.length)
  let diff = a.length ^ b.length
  for (let i = 0; i < len; i += 1) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0)
  }
  return diff === 0
}

function authFail(
  message: string,
  code: 'credentials' | 'protocol' | 'configuration' = 'credentials',
): never {
  throw new AisAuthError(code, message, { dispatch: 'not-sent' })
}

function parseJwtSegmentJson(segment: string, label: string): Record<string, unknown> {
  const bytes = decodeBase64Url(segment)
  if (bytes === undefined) {
    authFail(`OIDC ID token ${label} is not valid base64url.`)
  }
  try {
    const parsed: unknown = JSON.parse(utf8Decode(bytes))
    if (!isPlainRecord(parsed)) {
      authFail(`OIDC ID token ${label} must be a JSON object.`)
    }
    return parsed
  } catch (caught: unknown) {
    if (caught instanceof AisAuthError) {
      throw caught
    }
    authFail(`OIDC ID token ${label} is not valid JSON.`)
  }
}

function validateJwtHeader(header: Record<string, unknown>): {
  readonly alg: string
  readonly kid?: string | undefined
} {
  for (const forbidden of FORBIDDEN_HEADER_KEYS) {
    if (header[forbidden] !== undefined) {
      authFail(`OIDC ID token header must not embed ${forbidden}.`)
    }
  }
  const alg = readString(header, 'alg')
  if (alg === undefined || !ALLOWED_ALGS.has(alg)) {
    authFail(`OIDC ID token uses an unsupported signing algorithm (${alg ?? 'missing'}).`)
  }
  return { alg, kid: readString(header, 'kid') }
}

function validateAudienceAndAzp(claims: Record<string, unknown>, expectedAudience: string): void {
  const rawAud = claims['aud']
  if (typeof rawAud === 'string') {
    if (!constantTimeEquals(rawAud, expectedAudience)) {
      authFail('OIDC ID token audience does not match this client.')
    }
    return
  }
  if (!Array.isArray(rawAud) || rawAud.length === 0) {
    authFail('OIDC ID token is missing an audience claim.')
  }
  const audiences = rawAud.filter((item): item is string => typeof item === 'string')
  if (
    audiences.length !== rawAud.length ||
    !audiences.some((aud) => constantTimeEquals(aud, expectedAudience))
  ) {
    authFail('OIDC ID token audience does not include this client.')
  }
  if (audiences.length > 1) {
    const azp = readString(claims, 'azp')
    if (azp === undefined || !constantTimeEquals(azp, expectedAudience)) {
      authFail('OIDC ID token with multiple audiences must declare a matching azp claim.')
    }
  }
}

function validateTimeClaims(
  claims: Record<string, unknown>,
  nowMs: number,
  clockSkewMs: number,
): number {
  const exp = claims['exp']
  if (typeof exp !== 'number' || !Number.isFinite(exp)) {
    authFail('OIDC ID token is missing a numeric expiration claim.')
  }
  const expiresAt = exp * 1_000
  if (expiresAt + clockSkewMs <= nowMs) {
    authFail('OIDC ID token has expired.')
  }
  const nbf = claims['nbf']
  if (nbf !== undefined) {
    if (typeof nbf !== 'number' || !Number.isFinite(nbf)) {
      authFail('OIDC ID token nbf claim must be numeric.')
    }
    if (nbf * 1_000 - clockSkewMs > nowMs) {
      authFail('OIDC ID token is not valid yet.')
    }
  }
  return expiresAt
}

function validateIdTokenClaims(
  claims: Record<string, unknown>,
  options: OidcIdTokenVerifyOptions,
  nowMs: number,
): VerifiedOidcIdentity {
  const iss = readString(claims, 'iss')
  if (iss === undefined || !constantTimeEquals(iss, options.expectedIssuer)) {
    authFail('OIDC ID token issuer does not match the configured identity provider.')
  }
  validateAudienceAndAzp(claims, options.expectedAudience)
  const expiresAt = validateTimeClaims(claims, nowMs, options.clockSkewMs ?? DEFAULT_CLOCK_SKEW_MS)
  const subject = readString(claims, 'sub')
  if (subject === undefined) {
    authFail('OIDC ID token is missing a subject claim.')
  }
  const nonce = readString(claims, 'nonce')
  if (options.expectedNonce !== undefined) {
    if (nonce === undefined) {
      authFail('OIDC ID token is missing the expected nonce claim.')
    }
    if (!constantTimeEquals(nonce, options.expectedNonce)) {
      authFail('OIDC ID token nonce does not match this sign-in request.')
    }
  }
  let userId = subject
  for (const key of USER_ID_CLAIM_KEYS) {
    const candidate = readString(claims, key)
    if (candidate !== undefined) {
      userId = candidate
      break
    }
  }
  const userName = readString(claims, 'name')
  return {
    verifiedOidc: true,
    issuer: iss,
    subject,
    userId,
    ...(userName ? { userName } : {}),
    ...(nonce ? { nonce } : {}),
    expiresAt,
    claims,
  }
}

interface WebCryptoSubtleLike {
  importKey(
    format: 'jwk',
    keyData: OidcJwk,
    algorithm: string | Readonly<Record<string, unknown>>,
    extractable: boolean,
    keyUsages: readonly string[],
  ): Promise<unknown>
  verify(
    algorithm: string | Readonly<Record<string, unknown>>,
    key: unknown,
    signature: ArrayBuffer,
    data: ArrayBuffer,
  ): Promise<boolean>
}

function subtleCrypto(): WebCryptoSubtleLike {
  const cryptoObj = (
    globalThis as { readonly crypto?: { readonly subtle?: WebCryptoSubtleLike } | undefined }
  ).crypto
  const subtle = cryptoObj?.subtle
  if (subtle === undefined) {
    authFail(
      'WebCrypto subtle API is required to verify OIDC ID token signatures.',
      'configuration',
    )
  }
  return subtle
}

function matchesAsymmetricJwk(key: OidcJwk, alg: string): boolean {
  if (alg === 'RS256') {
    return key.kty === 'RSA' && typeof key.n === 'string' && typeof key.e === 'string'
  }
  if (alg === 'ES256') {
    return (
      key.kty === 'EC' &&
      key.crv === 'P-256' &&
      typeof key.x === 'string' &&
      typeof key.y === 'string'
    )
  }
  if (alg === 'EdDSA') {
    return key.kty === 'OKP' && key.crv === 'Ed25519' && typeof key.x === 'string'
  }
  return false
}

function keyMatchesAlg(key: OidcJwk, alg: string): boolean {
  if (key.use !== undefined && key.use !== 'sig') {
    return false
  }
  if (key.alg !== undefined && key.alg !== alg) {
    return false
  }
  return matchesAsymmetricJwk(key, alg)
}

function importAlgorithmFor(alg: string): string | Readonly<Record<string, unknown>> {
  if (alg === 'RS256') {
    return { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }
  }
  if (alg === 'ES256') {
    return { name: 'ECDSA', namedCurve: 'P-256' }
  }
  return 'Ed25519'
}

function verifyAlgorithmFor(alg: string): string | Readonly<Record<string, unknown>> {
  if (alg === 'RS256') {
    return 'RSASSA-PKCS1-v1_5'
  }
  if (alg === 'ES256') {
    return { name: 'ECDSA', hash: 'SHA-256' }
  }
  return 'Ed25519'
}

async function verifySignatureWithKey(
  subtle: WebCryptoSubtleLike,
  jwk: OidcJwk,
  alg: string,
  signingInput: Uint8Array,
  signature: Uint8Array,
): Promise<boolean> {
  try {
    const key = await subtle.importKey('jwk', jwk, importAlgorithmFor(alg), false, ['verify'])
    const inputBuf = signingInput.buffer.slice(
      signingInput.byteOffset,
      signingInput.byteOffset + signingInput.byteLength,
    ) as ArrayBuffer
    const sigBuf = signature.buffer.slice(
      signature.byteOffset,
      signature.byteOffset + signature.byteLength,
    ) as ArrayBuffer
    return await subtle.verify(verifyAlgorithmFor(alg), key, sigBuf, inputBuf)
  } catch {
    return false
  }
}

function parseJwkSetBody(body: unknown): OidcJwkSet {
  if (!isPlainRecord(body) || !Array.isArray(body['keys'])) {
    authFail('OIDC JWKS response is missing a keys array.', 'protocol')
  }
  if (body['keys'].length === 0 || body['keys'].length > MAX_JWKS_KEYS) {
    authFail('OIDC JWKS key count is outside allowed bounds.', 'protocol')
  }
  const keys: OidcJwk[] = []
  for (const item of body['keys']) {
    if (isPlainRecord(item) && typeof item['kty'] === 'string') {
      keys.push(item as unknown as OidcJwk)
    }
  }
  if (keys.length === 0) {
    authFail('OIDC JWKS response contains no usable keys.', 'protocol')
  }
  return { keys }
}

/**
 * Fetches and validates an OIDC provider's JWKS document from its HTTPS `jwks_uri`.
 *
 * @public
 */
export async function fetchOidcJwks(
  jwksUri: string,
  options: OidcHttpOptions = {},
): Promise<OidcJwkSet> {
  const url = parseAisEndpoint(jwksUri, options)
  const fetcher = resolveFetch(options.fetch)
  const timeoutMs = options.timeoutMs ?? AIS_AUTH_TIMEOUT_MS
  const controller = createAbortController()
  const timer = scheduleTimer(() => controller.abort(), timeoutMs)
  try {
    const response = await fetcher(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    })
    if (response.status < 200 || response.status >= 300) {
      authFail(`Could not load OIDC signing keys (HTTP ${response.status}).`, 'configuration')
    }
    const text = await readBoundedResponseBytesAsText(response, AIS_AUTH_RESPONSE_BYTES_MAX)
    if (text === undefined) {
      authFail('OIDC JWKS response exceeded size limit.', 'protocol')
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(text) as unknown
    } catch {
      authFail('OIDC JWKS response is not valid JSON.', 'protocol')
    }
    return parseJwkSetBody(parsed)
  } catch (caught: unknown) {
    if (caught instanceof AisAuthError) {
      throw caught
    }
    const detail = redactInlineSecrets(caught instanceof Error ? caught.message : String(caught))
    throw new AisAuthError('network', `Could not fetch OIDC signing keys (${detail}).`, {
      dispatch: 'sent',
      cause: caught,
    })
  } finally {
    cancelTimer(timer)
  }
}

function splitCompactJws(idToken: string | undefined): readonly [string, string, string] {
  const raw = idToken?.trim()
  if (!raw) {
    authFail('OIDC sign-in response did not include an ID token.')
  }
  const parts = raw.split('.')
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    authFail('OIDC ID token must be a 3-part compact JWS.')
  }
  return [parts[0], parts[1], parts[2]]
}

const JWKS_CACHE_TTL_MS = 300_000
const JWKS_CACHE_MAX_ENTRIES = 32
const jwksCache = new Map<string, { readonly jwks: OidcJwkSet; readonly expiresAt: number }>()

function readCachedJwks(jwksUri: string, nowMs: number): OidcJwkSet | undefined {
  const entry = jwksCache.get(jwksUri)
  if (entry === undefined) {
    return undefined
  }
  if (nowMs >= entry.expiresAt) {
    jwksCache.delete(jwksUri)
    return undefined
  }
  return entry.jwks
}

function writeCachedJwks(jwksUri: string, jwks: OidcJwkSet, nowMs: number): void {
  if (jwksCache.size >= JWKS_CACHE_MAX_ENTRIES) {
    const oldest = jwksCache.keys().next().value
    if (oldest !== undefined) {
      jwksCache.delete(oldest)
    }
  }
  jwksCache.set(jwksUri, { jwks, expiresAt: nowMs + JWKS_CACHE_TTL_MS })
}

async function resolveSigningJwks(
  options: OidcIdTokenVerifyOptions,
  forceRefresh = false,
): Promise<{ readonly jwks: OidcJwkSet; readonly fromCache: boolean }> {
  if (options.jwks !== undefined) {
    return { jwks: options.jwks, fromCache: false }
  }
  if (options.jwksUri !== undefined) {
    const nowMs = (options.now ?? Date.now)()
    const useCache = options.fetch === undefined
    if (useCache && !forceRefresh) {
      const cached = readCachedJwks(options.jwksUri, nowMs)
      if (cached !== undefined) {
        return { jwks: cached, fromCache: true }
      }
    }
    const fetched = await fetchOidcJwks(options.jwksUri, options)
    if (useCache) {
      writeCachedJwks(options.jwksUri, fetched, nowMs)
    }
    return { jwks: fetched, fromCache: false }
  }
  authFail('OIDC JWKS URI or key set is required to verify ID tokens.', 'configuration')
}

async function verifySignatureAgainstJwks(options: {
  readonly jwks: OidcJwkSet
  readonly alg: string
  readonly kid: string | undefined
  readonly subtle: WebCryptoSubtleLike
  readonly signingInput: Uint8Array
  readonly signature: Uint8Array
}): Promise<'verified' | 'no-key' | 'invalid-sig'> {
  const candidates = options.jwks.keys.filter(
    (key) =>
      keyMatchesAlg(key, options.alg) && (options.kid === undefined || key.kid === options.kid),
  )
  if (candidates.length === 0) {
    return 'no-key'
  }
  for (const key of candidates) {
    if (
      await verifySignatureWithKey(
        options.subtle,
        key,
        options.alg,
        options.signingInput,
        options.signature,
      )
    ) {
      return 'verified'
    }
  }
  return 'invalid-sig'
}

/**
 * Cryptographically verifies an OIDC ID Token per OpenID Connect Core §3.1.3.7 and RFC 9700:
 * pinned asymmetric signature (`RS256`/`ES256`/`EdDSA`) verified BEFORE claim validation,
 * no embedded keys, JWKS caching + key-rotation refresh, exact `iss`, `aud`/`azp`,
 * `exp`/`nbf`, `sub`, and optional `nonce`.
 *
 * @public
 */
export async function verifyOidcIdToken(
  options: OidcIdTokenVerifyOptions,
): Promise<VerifiedOidcIdentity> {
  const [headerPart, payloadPart, sigPart] = splitCompactJws(options.idToken)
  const { alg, kid } = validateJwtHeader(parseJwtSegmentJson(headerPart, 'header'))
  const signature = decodeBase64Url(sigPart)
  if (signature === undefined || signature.length === 0) {
    authFail('OIDC ID token signature is not valid base64url.')
  }
  const subtle = subtleCrypto()
  const signingInput = utf8Encode(`${headerPart}.${payloadPart}`)
  const initial = await resolveSigningJwks(options, false)
  let sigResult = await verifySignatureAgainstJwks({
    jwks: initial.jwks,
    alg,
    kid,
    subtle,
    signingInput,
    signature,
  })
  if (sigResult !== 'verified' && initial.fromCache && options.jwksUri !== undefined) {
    const refreshed = await resolveSigningJwks(options, true)
    sigResult = await verifySignatureAgainstJwks({
      jwks: refreshed.jwks,
      alg,
      kid,
      subtle,
      signingInput,
      signature,
    })
  }
  if (sigResult === 'no-key') {
    authFail('No matching signing key was found in the OIDC provider JWKS.')
  }
  if (sigResult !== 'verified') {
    authFail('OIDC ID token signature verification failed.')
  }
  const claims = parseJwtSegmentJson(payloadPart, 'payload')
  return validateIdTokenClaims(claims, options, (options.now ?? Date.now)())
}
