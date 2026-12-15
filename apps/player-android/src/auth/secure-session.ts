import {
  connectAisRest,
  createAisTokenAuthClient,
  createOidcTokenManager,
  decodeJwtClaims,
  discoverOidcProvider,
  exchangeOidcAuthorizationCode,
  parseAisEndpoint,
  type AisSessionExpiredError,
  type AisTokenSession,
  type EnterpriseOne,
  type EnterpriseUser,
  type OidcTokenSet,
} from '@tamesystems/rondo-host'

import type { AndroidOidcConfig } from '../config/mdm-config.ts'

export type AuthMode = 'token' | 'oidc'

export interface StoredAndroidSession {
  readonly mode: AuthMode
  readonly baseUrl: string
  readonly deviceName: string
  readonly token: string
  readonly user: EnterpriseUser
  readonly oidcTokenEndpoint?: string | undefined
  readonly oidcClientId?: string | undefined
  readonly oidcScope?: string | undefined
  readonly refreshToken?: string | undefined
  readonly idToken?: string | undefined
  readonly expiresAt?: number | undefined
}

export interface SecureKeyValueStore {
  getItemAsync(key: string): Promise<string | null>
  setItemAsync(key: string, value: string): Promise<void>
  deleteItemAsync(key: string): Promise<void>
}

export interface ConnectSessionOptions {
  readonly store?: SecureKeyValueStore | undefined
  readonly onSessionExpired?: ((error: AisSessionExpiredError) => void) | undefined
  readonly onSessionUpdated?: ((session: StoredAndroidSession) => void) | undefined
  readonly onRefreshBearer?: (() => Promise<string>) | undefined
  readonly fetch?: typeof globalThis.fetch | undefined
  readonly now?: (() => number) | undefined
  readonly allowInsecureHttp?: boolean | undefined
}

const SESSION_STORAGE_KEY = 'e1_player_ais_session_v1'
const PENDING_PKCE_STORAGE_KEY = 'e1_player_oidc_pkce_pending_v1'
const DEFAULT_DEVICE_NAME = 'E1PlayerAndroid'
const PKCE_RANDOM_BYTES = 32

export type OidcPkceErrorCode =
  | 'state-missing'
  | 'state-mismatch'
  | 'state-replayed'
  | 'nonce-missing'
  | 'nonce-mismatch'

/** Typed refusal for a missing, mismatched or replayed OIDC PKCE state or nonce. */
export class OidcPkceError extends Error {
  readonly code: OidcPkceErrorCode

  constructor(code: OidcPkceErrorCode, message: string) {
    super(message)
    this.name = 'OidcPkceError'
    this.code = code
  }
}

export function isOidcPkceError(value: unknown): value is OidcPkceError {
  return value instanceof OidcPkceError
}

interface PendingPkceRequest {
  readonly state: string
  readonly nonce: string
}

export interface OidcAuthorizationLaunchOptions {
  readonly authorizeEndpoint: string
  readonly clientId: string
  readonly scope?: string | undefined
  readonly redirectScheme?: string | undefined
  readonly state: string
  readonly nonce: string
}

export interface OidcAuthorizationLaunchResult {
  readonly code: string
  readonly codeVerifier: string
  readonly redirectUri: string
  readonly state?: string | undefined
}

async function defaultSecureStore(): Promise<SecureKeyValueStore> {
  return await import('expo-secure-store')
}

function readOptionalString(rec: Record<string, unknown>, key: string): string | undefined {
  const val = rec[key]
  return typeof val === 'string' && val.trim() !== '' ? val : undefined
}

function readOptionalNumber(rec: Record<string, unknown>, key: string): number | undefined {
  const val = rec[key]
  return typeof val === 'number' && Number.isFinite(val) ? val : undefined
}

function parseAuthMode(raw: unknown): AuthMode | undefined {
  if (raw === 'oidc') {
    return 'oidc'
  }
  return raw === 'token' ? 'token' : undefined
}

function parseStoredUser(raw: unknown): EnterpriseUser | undefined {
  if (raw === null || typeof raw !== 'object') {
    return undefined
  }
  const rec = raw as Record<string, unknown>
  const userId = readOptionalString(rec, 'userId')
  if (userId === undefined) {
    return undefined
  }
  const userName = readOptionalString(rec, 'userName')
  const environment = readOptionalString(rec, 'environment')
  const role = readOptionalString(rec, 'role')
  return {
    userId,
    ...(userName ? { userName } : {}),
    ...(environment ? { environment } : {}),
    ...(role ? { role } : {}),
  }
}

function extractOidcSessionFields(
  rec: Record<string, unknown>,
): Pick<
  StoredAndroidSession,
  'oidcTokenEndpoint' | 'oidcClientId' | 'oidcScope' | 'refreshToken' | 'idToken' | 'expiresAt'
> {
  const oidcTokenEndpoint = readOptionalString(rec, 'oidcTokenEndpoint')
  const oidcClientId = readOptionalString(rec, 'oidcClientId')
  const oidcScope = readOptionalString(rec, 'oidcScope')
  const refreshToken = readOptionalString(rec, 'refreshToken')
  const idToken = readOptionalString(rec, 'idToken')
  const expiresAt = readOptionalNumber(rec, 'expiresAt')
  return {
    ...(oidcTokenEndpoint ? { oidcTokenEndpoint } : {}),
    ...(oidcClientId ? { oidcClientId } : {}),
    ...(oidcScope ? { oidcScope } : {}),
    ...(refreshToken ? { refreshToken } : {}),
    ...(idToken ? { idToken } : {}),
    ...(expiresAt !== undefined ? { expiresAt } : {}),
  }
}

function buildStoredSessionFromRecord(
  rec: Record<string, unknown>,
): StoredAndroidSession | undefined {
  const mode = parseAuthMode(rec.mode)
  const baseUrl = readOptionalString(rec, 'baseUrl')
  const token = readOptionalString(rec, 'token')
  const user = parseStoredUser(rec.user)
  if (mode === undefined || baseUrl === undefined || token === undefined || user === undefined) {
    return undefined
  }
  return {
    mode,
    baseUrl,
    deviceName: readOptionalString(rec, 'deviceName') ?? DEFAULT_DEVICE_NAME,
    token,
    user,
    ...extractOidcSessionFields(rec),
  }
}

function parseStoredSession(raw: string | null): StoredAndroidSession | undefined {
  if (raw === null || raw.trim() === '') {
    return undefined
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (parsed === null || typeof parsed !== 'object') {
      return undefined
    }
    return buildStoredSessionFromRecord(parsed as Record<string, unknown>)
  } catch {
    return undefined
  }
}

export async function loadStoredAndroidSession(
  store?: SecureKeyValueStore,
): Promise<StoredAndroidSession | undefined> {
  const s = store ?? (await defaultSecureStore())
  return parseStoredSession(await s.getItemAsync(SESSION_STORAGE_KEY))
}

export async function saveStoredAndroidSession(
  session: StoredAndroidSession,
  store?: SecureKeyValueStore,
): Promise<void> {
  const s = store ?? (await defaultSecureStore())
  await s.setItemAsync(SESSION_STORAGE_KEY, JSON.stringify(session))
}

export async function clearStoredAndroidSession(store?: SecureKeyValueStore): Promise<void> {
  const s = store ?? (await defaultSecureStore())
  await s.deleteItemAsync(SESSION_STORAGE_KEY)
}

export interface TokenSignInRequest {
  readonly baseUrl: string
  readonly username: string
  readonly password: string
  readonly environment?: string | undefined
  readonly role?: string | undefined
  readonly deviceName?: string | undefined
}

/** Authenticates directly against JDE AIS `/jderest/v2/tokenrequest` and persists the token in SecureStore. */
export async function signInWithAisToken(
  req: TokenSignInRequest,
  store?: SecureKeyValueStore,
  connectOptions?: Omit<ConnectSessionOptions, 'store'>,
): Promise<{ readonly session: StoredAndroidSession; readonly enterpriseOne: EnterpriseOne }> {
  const endpoint = parseAisEndpoint(req.baseUrl, {
    allowInsecureHttp: connectOptions?.allowInsecureHttp,
  })
  const deviceName = req.deviceName?.trim() || DEFAULT_DEVICE_NAME
  const authClient = createAisTokenAuthClient({
    baseUrl: endpoint,
    deviceName,
    fetch: connectOptions?.fetch,
    allowInsecureHttp: connectOptions?.allowInsecureHttp,
  })
  const tokenSession: AisTokenSession = await authClient.login({
    username: req.username,
    password: req.password,
    environment: req.environment,
    role: req.role,
  })
  const session: StoredAndroidSession = {
    mode: 'token',
    baseUrl: tokenSession.endpoint,
    deviceName: tokenSession.deviceName,
    token: tokenSession.token,
    user: tokenSession.user,
  }
  await saveStoredAndroidSession(session, store)
  return {
    session,
    enterpriseOne: connectSessionToEnterpriseOne(session, { ...connectOptions, store }),
  }
}

/** Signs in with an OAuth 2.0 / OIDC Bearer JWT (manual or MDM-provided) and persists it in SecureStore. */
export async function signInWithOidcBearer(
  params: {
    readonly baseUrl: string
    readonly accessToken: string
    readonly user: EnterpriseUser
    readonly refreshToken?: string | undefined
    readonly oidcTokenEndpoint?: string | undefined
    readonly oidcClientId?: string | undefined
    readonly expiresAt?: number | undefined
  },
  store?: SecureKeyValueStore,
  connectOptions?: Omit<ConnectSessionOptions, 'store'>,
): Promise<{ readonly session: StoredAndroidSession; readonly enterpriseOne: EnterpriseOne }> {
  const endpoint = parseAisEndpoint(params.baseUrl, {
    allowInsecureHttp: connectOptions?.allowInsecureHttp,
  })
  const session: StoredAndroidSession = {
    mode: 'oidc',
    baseUrl: endpoint,
    deviceName: DEFAULT_DEVICE_NAME,
    token: params.accessToken,
    user: params.user,
    ...(params.refreshToken ? { refreshToken: params.refreshToken } : {}),
    ...(params.oidcTokenEndpoint ? { oidcTokenEndpoint: params.oidcTokenEndpoint } : {}),
    ...(params.oidcClientId ? { oidcClientId: params.oidcClientId } : {}),
    ...(params.expiresAt !== undefined ? { expiresAt: params.expiresAt } : {}),
  }
  await saveStoredAndroidSession(session, store)
  return {
    session,
    enterpriseOne: connectSessionToEnterpriseOne(session, { ...connectOptions, store }),
  }
}

export interface OidcPkceSignInRequest {
  readonly baseUrl: string
  readonly oidc: AndroidOidcConfig
  readonly environment?: string | undefined
  readonly role?: string | undefined
  readonly launchAuth?:
    | ((options: OidcAuthorizationLaunchOptions) => Promise<OidcAuthorizationLaunchResult>)
    | undefined
}

function encodeHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

async function generatePkceRandomToken(): Promise<string> {
  const webCrypto = globalThis.crypto
  if (webCrypto !== undefined && typeof webCrypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(PKCE_RANDOM_BYTES)
    webCrypto.getRandomValues(bytes)
    return encodeHex(bytes)
  }
  const expoCrypto = await import('expo-crypto')
  const randomBytes = await expoCrypto.getRandomBytesAsync(PKCE_RANDOM_BYTES)
  return encodeHex(new Uint8Array(randomBytes))
}

function constantTimeStringEquals(left: string, right: string): boolean {
  if (left.length !== right.length) {
    return false
  }
  let difference = 0
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index)
  }
  return difference === 0
}

function parsePendingPkceRequest(raw: string | null): PendingPkceRequest | undefined {
  if (raw === null || raw.trim() === '') {
    return undefined
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (parsed === null || typeof parsed !== 'object') {
      return undefined
    }
    const rec = parsed as Record<string, unknown>
    const state = readOptionalString(rec, 'state')
    const nonce = readOptionalString(rec, 'nonce')
    return state !== undefined && nonce !== undefined ? { state, nonce } : undefined
  } catch {
    return undefined
  }
}

async function readPendingPkceRequest(
  store: SecureKeyValueStore,
): Promise<PendingPkceRequest | undefined> {
  return parsePendingPkceRequest(await store.getItemAsync(PENDING_PKCE_STORAGE_KEY))
}

async function clearPendingPkceRequestIfOwned(
  store: SecureKeyValueStore,
  expectedState: string,
): Promise<void> {
  const pending = await readPendingPkceRequest(store)
  if (pending === undefined || pending.state === expectedState) {
    await store.deleteItemAsync(PENDING_PKCE_STORAGE_KEY)
  }
}

function assertPkceResponseState(
  returnedState: string | undefined,
  expectedState: string,
  expectedNonce: string,
  pending: PendingPkceRequest | undefined,
): void {
  if (returnedState === undefined || returnedState.trim() === '') {
    throw new OidcPkceError(
      'state-missing',
      'Sign-in could not be verified because the authorization response did not include a state value. Try signing in again.',
    )
  }
  if (pending === undefined) {
    throw new OidcPkceError(
      'state-replayed',
      'Sign-in could not be verified because this sign-in request is no longer active. Try signing in again.',
    )
  }
  const matchesRequest =
    constantTimeStringEquals(returnedState, expectedState) &&
    constantTimeStringEquals(pending.state, expectedState) &&
    constantTimeStringEquals(pending.nonce, expectedNonce)
  if (!matchesRequest) {
    throw new OidcPkceError(
      'state-mismatch',
      'Sign-in could not be verified because the authorization response did not match this sign-in request. Try signing in again.',
    )
  }
}

function assertIdTokenNonceMatches(tokens: OidcTokenSet, expectedNonce: string): void {
  const returnedNonce = decodeJwtClaims(tokens.idToken)?.['nonce']
  if (typeof returnedNonce !== 'string' || returnedNonce.trim() === '') {
    throw new OidcPkceError(
      'nonce-missing',
      'Sign-in could not be verified because the identity token did not include a nonce value. Try signing in again.',
    )
  }
  if (!constantTimeStringEquals(returnedNonce, expectedNonce)) {
    throw new OidcPkceError(
      'nonce-mismatch',
      'Sign-in could not be verified because the identity token did not match this sign-in request. Try signing in again.',
    )
  }
}

async function resolveOidcEndpoints(
  oidc: AndroidOidcConfig,
  opts?: ConnectSessionOptions,
): Promise<{ readonly authorizeEndpoint: string; readonly tokenEndpoint: string }> {
  if (oidc.authorizeEndpoint && oidc.tokenEndpoint) {
    return {
      authorizeEndpoint: parseAisEndpoint(oidc.authorizeEndpoint, {
        allowInsecureHttp: opts?.allowInsecureHttp,
      }),
      tokenEndpoint: parseAisEndpoint(oidc.tokenEndpoint, {
        allowInsecureHttp: opts?.allowInsecureHttp,
      }),
    }
  }
  if (!oidc.issuer) {
    throw new Error('OIDC configuration requires either an issuer URL or explicit endpoints.')
  }
  const discovery = await discoverOidcProvider(oidc.issuer, {
    fetch: opts?.fetch,
    allowInsecureHttp: opts?.allowInsecureHttp,
  })
  return {
    authorizeEndpoint: oidc.authorizeEndpoint ?? discovery.authorizationEndpoint,
    tokenEndpoint: oidc.tokenEndpoint ?? discovery.tokenEndpoint,
  }
}

function buildOidcStoredSession(params: {
  readonly baseUrl: string
  readonly tokenEndpoint: string
  readonly clientId: string
  readonly tokens: OidcTokenSet
  readonly user: { readonly userId: string; readonly userName?: string | undefined }
  readonly environment?: string | undefined
  readonly role?: string | undefined
}): StoredAndroidSession {
  const env = params.environment?.trim()
  const role = params.role?.trim()
  const user: EnterpriseUser = {
    userId: params.user.userId,
    ...(params.user.userName ? { userName: params.user.userName } : {}),
    ...(env ? { environment: env } : {}),
    ...(role ? { role } : {}),
  }
  return {
    mode: 'oidc',
    baseUrl: params.baseUrl,
    deviceName: DEFAULT_DEVICE_NAME,
    token: params.tokens.accessToken,
    user,
    oidcTokenEndpoint: params.tokenEndpoint,
    oidcClientId: params.clientId,
    ...(params.tokens.scope ? { oidcScope: params.tokens.scope } : {}),
    ...(params.tokens.refreshToken ? { refreshToken: params.tokens.refreshToken } : {}),
    ...(params.tokens.idToken ? { idToken: params.tokens.idToken } : {}),
    expiresAt: params.tokens.expiresAt,
  }
}

/**
 * Full OAuth 2.0 / OIDC PKCE sign-in flow:
 * 1. Resolves discovery endpoints (or uses MDM-configured overrides).
 * 2. Launches interactive PKCE S256 browser auth (`expo-web-browser`).
 * 3. Exchanges `code` + `code_verifier` at `token_endpoint`.
 * 4. Persists access + refresh tokens in `expo-secure-store` and returns an auto-refreshing `EnterpriseOne` client.
 */
export async function signInWithOidcPkce(
  req: OidcPkceSignInRequest,
  store?: SecureKeyValueStore,
  connectOptions?: Omit<ConnectSessionOptions, 'store'>,
): Promise<{ readonly session: StoredAndroidSession; readonly enterpriseOne: EnterpriseOne }> {
  const endpoint = parseAisEndpoint(req.baseUrl, {
    allowInsecureHttp: connectOptions?.allowInsecureHttp,
  })
  const secureStore = store ?? (await defaultSecureStore())
  const { authorizeEndpoint, tokenEndpoint } = await resolveOidcEndpoints(req.oidc, connectOptions)
  const launcher = req.launchAuth ?? launchOidcAuthorizationUrl
  const state = await generatePkceRandomToken()
  const nonce = await generatePkceRandomToken()
  await secureStore.setItemAsync(
    PENDING_PKCE_STORAGE_KEY,
    JSON.stringify({ state, nonce } satisfies PendingPkceRequest),
  )
  try {
    const authResult = await launcher({
      authorizeEndpoint,
      clientId: req.oidc.clientId,
      scope: req.oidc.scope ?? 'openid profile offline_access',
      redirectScheme: req.oidc.redirectScheme,
      state,
      nonce,
    })
    const pending = await readPendingPkceRequest(secureStore)
    assertPkceResponseState(authResult.state, state, nonce, pending)
    await secureStore.deleteItemAsync(PENDING_PKCE_STORAGE_KEY)
    const exchanged = await exchangeOidcAuthorizationCode({
      tokenEndpoint,
      clientId: req.oidc.clientId,
      code: authResult.code,
      codeVerifier: authResult.codeVerifier,
      redirectUri: authResult.redirectUri,
      fetch: connectOptions?.fetch,
      now: connectOptions?.now,
      allowInsecureHttp: connectOptions?.allowInsecureHttp,
    })
    assertIdTokenNonceMatches(exchanged.tokens, nonce)
    const session = buildOidcStoredSession({
      baseUrl: endpoint,
      tokenEndpoint,
      clientId: req.oidc.clientId,
      tokens: exchanged.tokens,
      user: exchanged.user,
      environment: req.environment,
      role: req.role,
    })
    await saveStoredAndroidSession(session, secureStore)
    return {
      session,
      enterpriseOne: connectSessionToEnterpriseOne(session, {
        ...connectOptions,
        store: secureStore,
      }),
    }
  } catch (caught: unknown) {
    await clearPendingPkceRequestIfOwned(secureStore, state)
    throw caught
  }
}

function buildBearerAccessTokenProvider(
  session: StoredAndroidSession,
  opts: ConnectSessionOptions,
): () => string | Promise<string> {
  if (opts.onRefreshBearer !== undefined) {
    return opts.onRefreshBearer
  }
  if (session.oidcTokenEndpoint && session.oidcClientId && session.expiresAt !== undefined) {
    const initialTokens: OidcTokenSet = {
      accessToken: session.token,
      tokenType: 'Bearer',
      expiresAt: session.expiresAt,
      ...(session.refreshToken ? { refreshToken: session.refreshToken } : {}),
      ...(session.idToken ? { idToken: session.idToken } : {}),
      ...(session.oidcScope ? { scope: session.oidcScope } : {}),
    }
    const manager = createOidcTokenManager({
      tokenEndpoint: session.oidcTokenEndpoint,
      clientId: session.oidcClientId,
      initialTokens,
      fetch: opts.fetch,
      now: opts.now,
      allowInsecureHttp: opts.allowInsecureHttp,
      onSessionExpired: opts.onSessionExpired,
      onTokensUpdated: async (next) => {
        const updated: StoredAndroidSession = {
          ...session,
          token: next.accessToken,
          expiresAt: next.expiresAt,
          ...(next.refreshToken ? { refreshToken: next.refreshToken } : {}),
          ...(next.idToken ? { idToken: next.idToken } : {}),
          ...(next.scope ? { oidcScope: next.scope } : {}),
        }
        await saveStoredAndroidSession(updated, opts.store)
        opts.onSessionUpdated?.(updated)
      },
    })
    return () => manager.getAccessToken()
  }
  return () => session.token
}

/** Creates an `@tamesystems/rondo-host` `EnterpriseOne` handle from a stored token or auto-refreshing OIDC session. */
export function connectSessionToEnterpriseOne(
  session: StoredAndroidSession,
  options?: ConnectSessionOptions | (() => Promise<string>),
): EnterpriseOne {
  const opts: ConnectSessionOptions =
    typeof options === 'function' ? { onRefreshBearer: options } : (options ?? {})
  if (session.mode === 'oidc') {
    return connectAisRest({
      baseUrl: session.baseUrl,
      fetch: opts.fetch,
      allowInsecureHttp: opts.allowInsecureHttp,
      onSessionExpired: opts.onSessionExpired,
      auth: {
        mode: 'bearer',
        getAccessToken: buildBearerAccessTokenProvider(session, opts),
        user: session.user,
        deviceName: session.deviceName,
        environment: session.user.environment,
        role: session.user.role,
      },
    })
  }
  const aisSession: AisTokenSession = {
    version: 1,
    endpoint: session.baseUrl,
    deviceName: session.deviceName,
    token: session.token,
    user: session.user,
  }
  return connectAisRest({
    baseUrl: session.baseUrl,
    fetch: opts.fetch,
    allowInsecureHttp: opts.allowInsecureHttp,
    onSessionExpired: opts.onSessionExpired,
    auth: { mode: 'token', session: aisSession },
  })
}

/** Launches an interactive OAuth 2.0 / OIDC PKCE authorization session via `expo-web-browser`. */
export async function launchOidcAuthorizationUrl(
  options: OidcAuthorizationLaunchOptions,
): Promise<OidcAuthorizationLaunchResult> {
  const cryptoMod = await import('expo-crypto')
  const linking = await import('expo-linking')
  const webBrowser = await import('expo-web-browser')

  const randomBytes = await cryptoMod.getRandomBytesAsync(32)
  const codeVerifier = Array.from(randomBytes, (b) => b.toString(16).padStart(2, '0')).join('')
  const codeChallenge = await cryptoMod.digestStringAsync(
    cryptoMod.CryptoDigestAlgorithm.SHA256,
    codeVerifier,
    { encoding: cryptoMod.CryptoEncoding.BASE64 },
  )
  const challengeUrlSafe = codeChallenge
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '')
  const redirectUri = linking.createURL('auth/callback', {
    scheme: options.redirectScheme ?? 'e1player',
  })
  const url = new URL(options.authorizeEndpoint)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('client_id', options.clientId)
  url.searchParams.set('redirect_uri', redirectUri)
  url.searchParams.set('scope', options.scope ?? 'openid profile offline_access')
  url.searchParams.set('code_challenge', challengeUrlSafe)
  url.searchParams.set('code_challenge_method', 'S256')
  url.searchParams.set('state', options.state)
  url.searchParams.set('nonce', options.nonce)

  const result = await webBrowser.openAuthSessionAsync(url.toString(), redirectUri)
  if (result.type !== 'success') {
    throw new Error('Sign-in was canceled before completion.')
  }
  const parsed = linking.parse(result.url)
  const code = parsed.queryParams?.code
  if (typeof code !== 'string' || code.trim() === '') {
    throw new Error('Identity provider did not return an authorization code.')
  }
  const returnedState = parsed.queryParams?.state
  return {
    code,
    codeVerifier,
    redirectUri,
    ...(typeof returnedState === 'string' ? { state: returnedState } : {}),
  }
}
