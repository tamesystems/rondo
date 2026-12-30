import { createHash, randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'

import {
  classifyStudioRoute,
  type StudioRouteDescriptor,
} from '@tamesystems/jde-orchestrator/studio'
import { assert, parseAisEndpoint, type ParseAisEndpointOptions } from '@tamesystems/rondo-host'

// Same-origin EnterpriseOne Orchestrator Studio Gateway middleware (Phase O-3).
// Keeps AIS/Studio credentials, JSESSIONID/aisSessionCookie affinity, and connector secrets
// strictly server-side, enforces canonical route allowlisting + DV environment write/execute
// gating, preserves binary ZIP bytes verbatim, and emits request-ID audit records without ever
// logging wire bodies or tokens.

const DEFAULT_DV_ENV_RE = /^(?:J?DV|DEV|SANDBOX)/i
const REQUEST_BYTES_MAX = 2 * 1024 * 1024
const STUDIO_AUTH_DEVICE = 'JDE__Studio'
const DEFAULT_CALLER_SESSION_TTL_MS = 8 * 60 * 60 * 1000
const DEFAULT_MAX_CALLER_SESSIONS = 512
const LOOPBACK_ADDRESSES: ReadonlySet<string> = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

export interface StudioGatewayDevAuth {
  readonly username: string
  readonly password: string
  readonly environment?: string | undefined
  readonly role?: string | undefined
  readonly deviceName?: string | undefined
}

export interface StudioGatewayAuditRecord {
  readonly requestId: string
  readonly method: string
  readonly upstreamPath: string
  readonly environment: string
  readonly writeOperation: boolean
  readonly status: number
  readonly durationMs: number
}

export interface StudioGatewayOptions extends ParseAisEndpointOptions {
  /** Upstream JDE AIS origin (e.g. `https://ais.example.com`). */
  readonly upstreamBaseUrl: string
  /** Target JDE environment name enforced for write policy gating (e.g. `JDV920`). */
  readonly environment: string
  /** Mount prefix stripped before forwarding (default: `/api/studio`). */
  readonly mountPath?: string | undefined
  /** Enables guarded write routes only when environment also matches `allowedEnvironmentPattern`. */
  readonly allowWrites?: boolean | undefined
  readonly allowedEnvironmentPattern?: RegExp | undefined
  /** Dev-only server-side Studio login credentials (never exposed to browser bundles). */
  readonly devAuth?: StudioGatewayDevAuth | undefined
  /** How long a caller Studio sign-in stays bound, from sign-in (default: 8 hours). */
  readonly callerSessionTtlMs?: number | undefined
  /** Most caller sign-ins kept at once; the oldest is dropped first (default: 512). */
  readonly maxCallerSessions?: number | undefined
  readonly fetch?: typeof globalThis.fetch | undefined
  /** Structured audit sink (guaranteed free of wire bodies, tokens, cookies, and passwords). */
  readonly onAudit?: ((record: StudioGatewayAuditRecord) => void) | undefined
}

export interface StudioGatewayRequest {
  readonly method: string
  readonly url: string
  readonly headers: Readonly<Record<string, string | string[] | undefined>>
  readonly body?: string | Uint8Array | undefined
  /** Socket peer address. Non-loopback peers never use `devAuth` to send non-GET requests. */
  readonly remoteAddress?: string | undefined
}

export interface StudioGatewayResponse {
  readonly status: number
  readonly headers: Readonly<Record<string, string>>
  readonly body: string | Uint8Array
}

interface BoundStudioSession {
  readonly environment: string | undefined
  readonly token: string
  readonly username: string | undefined
  readonly deviceName: string | undefined
  readonly cookie: string | undefined
}

const RAW_CONTROL_OR_HASH_RE = /[\p{Cc}#]/u
const RAW_UNSAFE_PATH_RE = /[%\\;\s]|\/\/|\.\.|(?:^|\/)\.(?:\/|$)/

type ResolvedGatewayTarget =
  | { readonly kind: 'status'; readonly auditPath: string }
  | { readonly kind: 'denied'; readonly auditPath: string }
  | {
      readonly kind: StudioRouteDescriptor['kind']
      readonly route: StudioRouteDescriptor
      readonly url: URL
      readonly auditPath: string
    }

function hashSessionToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

function stripMountPrefix(url: string, mountPath: string): string {
  if (url === mountPath) {
    return '/'
  }
  return mountPath !== '' && url.startsWith(`${mountPath}/`) ? url.slice(mountPath.length) : url
}

function isUnsafeRawUpstreamPath(upstreamPath: string, rawPath: string): boolean {
  return (
    RAW_CONTROL_OR_HASH_RE.test(upstreamPath) ||
    rawPath[0] !== '/' ||
    RAW_UNSAFE_PATH_RE.test(rawPath)
  )
}

function resolveGatewayTarget(
  upstreamPath: string,
  method: string,
  origin: string,
  expectedOrigin: string,
): ResolvedGatewayTarget {
  const rawPath = upstreamPath.split('?', 1)[0] ?? ''
  if (isUnsafeRawUpstreamPath(upstreamPath, rawPath)) {
    return { kind: 'denied', auditPath: rawPath }
  }
  let url: URL
  try {
    url = new URL(upstreamPath, origin)
  } catch {
    return { kind: 'denied', auditPath: rawPath }
  }
  if (url.origin !== expectedOrigin) {
    return { kind: 'denied', auditPath: rawPath }
  }
  if (url.pathname === '/__status' && method === 'GET') {
    return { kind: 'status', auditPath: url.pathname }
  }
  const route = classifyStudioRoute(url.pathname, method)
  return route === undefined
    ? { kind: 'denied', auditPath: url.pathname }
    : { kind: route.kind, route, url, auditPath: url.pathname }
}

function isBinaryContentType(contentType: string | undefined): boolean {
  const mime = (contentType ?? '').split(';', 1)[0]?.trim().toLowerCase() ?? ''
  return (
    mime === 'application/zip' ||
    mime === 'application/octet-stream' ||
    mime === 'application/x-zip-compressed' ||
    mime === 'multipart/form-data'
  )
}

function shouldForwardBinaryResponse(
  route: StudioRouteDescriptor,
  upstreamRes: Response,
  contentType: string,
): boolean {
  if (!upstreamRes.ok) {
    return false
  }
  return route.body === 'binary' || isBinaryContentType(contentType)
}

function headerValue(
  headers: Readonly<Record<string, string | string[] | undefined>>,
  name: string,
): string | undefined {
  const target = name.toLowerCase()
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) {
      return Array.isArray(v) ? v[0] : v
    }
  }
  return undefined
}

function extractCookiePair(setCookieHeader: string | null): string | undefined {
  if (!setCookieHeader) {
    return undefined
  }
  const pair = setCookieHeader.split(';', 1)[0]?.trim()
  return pair && pair.includes('=') ? pair : undefined
}

function readNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function parseStudioLoginToken(body: string): {
  readonly environment?: string | undefined
  readonly token?: string | undefined
  readonly cookie?: string | undefined
  readonly username?: string | undefined
  readonly deviceName?: string | undefined
} {
  try {
    const parsed: unknown = JSON.parse(body)
    if (typeof parsed !== 'object' || parsed === null) {
      return {}
    }
    const rec = parsed as Record<string, unknown>
    const userInfo =
      typeof rec.userInfo === 'object' && rec.userInfo !== null
        ? (rec.userInfo as Record<string, unknown>)
        : undefined
    const token = readNonEmptyString(userInfo?.token) ?? readNonEmptyString(rec.token)
    const cookie = readNonEmptyString(rec.aisSessionCookie)
    const username =
      readNonEmptyString(userInfo?.username) ??
      readNonEmptyString(rec.username) ??
      readNonEmptyString(userInfo?.user)
    const deviceName = readNonEmptyString(rec.deviceName)
    return { token, cookie, environment: readNonEmptyString(rec.environment), username, deviceName }
  } catch {
    return {}
  }
}

function isSessionUserMismatch(req: StudioGatewayRequest, username: string): boolean {
  const reqUser = readNonEmptyString(headerValue(req.headers, 'jde-user-name'))
  return reqUser !== undefined && reqUser.toLowerCase() !== username.toLowerCase()
}

interface CallerSessionEntry {
  readonly session: BoundStudioSession
  readonly expiresAt: number
}

function readPositiveWholeNumber(value: number | undefined, fallback: number, name: string) {
  const resolved = value ?? fallback
  assert(Number.isSafeInteger(resolved) && resolved > 0, `${name} must be a positive whole number.`)
  return resolved
}

// Caller sign-ins expire a fixed time after sign-in, and the oldest is dropped at the cap.
function createCallerSessionStore(ttlMs: number, maxEntries: number) {
  const entries = new Map<string, CallerSessionEntry>()
  return {
    get(key: string): BoundStudioSession | undefined {
      const entry = entries.get(key)
      if (entry !== undefined && entry.expiresAt <= Date.now()) {
        entries.delete(key)
        return undefined
      }
      return entry?.session
    },
    remember(key: string, session: BoundStudioSession): void {
      const now = Date.now()
      entries.delete(key)
      for (const [k, entry] of entries) {
        if (entry.expiresAt <= now) {
          entries.delete(k)
        }
      }
      for (const oldest of entries.keys()) {
        if (entries.size < maxEntries) {
          break
        }
        entries.delete(oldest)
      }
      entries.set(key, { session, expiresAt: now + ttlMs })
    },
    update(key: string, session: BoundStudioSession): void {
      const entry = entries.get(key)
      if (entry !== undefined) {
        entries.set(key, { session, expiresAt: entry.expiresAt })
      }
    },
    delete(key: string): void {
      entries.delete(key)
    },
  }
}

type CallerSessionStore = ReturnType<typeof createCallerSessionStore>

function callerSessionStoreFor(options: StudioGatewayOptions): CallerSessionStore {
  return createCallerSessionStore(
    readPositiveWholeNumber(
      options.callerSessionTtlMs,
      DEFAULT_CALLER_SESSION_TTL_MS,
      'callerSessionTtlMs',
    ),
    readPositiveWholeNumber(
      options.maxCallerSessions,
      DEFAULT_MAX_CALLER_SESSIONS,
      'maxCallerSessions',
    ),
  )
}

// A bound session sends only its own user, so it must have one and the caller must not claim another.
function sessionRefusal(
  req: StudioGatewayRequest,
  session: BoundStudioSession | undefined,
  write: boolean,
  environment: string,
): Response | undefined {
  if (write && session?.environment?.toUpperCase() !== environment) {
    return Response.json(
      { error: 'Sign in to confirm the Studio environment before making changes.' },
      { status: 403 },
    )
  }
  if (session === undefined) {
    return undefined
  }
  if (session.username === undefined) {
    return Response.json(
      { error: 'Sign in to Studio again so the gateway can confirm your user.' },
      { status: 401 },
    )
  }
  return isSessionUserMismatch(req, session.username)
    ? Response.json({ error: 'Studio session user mismatch.' }, { status: 403 })
    : undefined
}

function buildUpstreamHeaders(
  req: StudioGatewayRequest,
  boundSession: BoundStudioSession | undefined,
): Record<string, string> {
  const out: Record<string, string> = {
    Accept: 'application/json',
    'Accept-Encoding': 'identity',
  }
  // `jde-user-name` is never passed through: only a bound session's own user is sent.
  const passthrough = ['content-type', 'jde-ais-auth', 'jde-ais-auth-device']
  for (const name of passthrough) {
    const val = headerValue(req.headers, name)
    if (val) {
      out[name] = val
    }
  }
  if (boundSession !== undefined) {
    out['jde-ais-auth'] = boundSession.token
    if (boundSession.deviceName) {
      out['jde-ais-auth-device'] = boundSession.deviceName
    }
    if (boundSession.username) {
      out['jde-user-name'] = boundSession.username
    }
    if (boundSession.cookie) {
      out['Cookie'] = boundSession.cookie
    }
  }
  return out
}

// A custom header forces a CORS preflight, so another site cannot make the browser send it.
function isLocalStudioRequest(req: StudioGatewayRequest): boolean {
  const site = headerValue(req.headers, 'sec-fetch-site')
  return (
    headerValue(req.headers, 'x-rondo-studio-request')?.trim() === '1' &&
    (site === undefined || site === 'same-origin' || site === 'none') &&
    req.remoteAddress !== undefined &&
    LOOPBACK_ADDRESSES.has(req.remoteAddress)
  )
}

// The login route sends the caller's own credentials, never `devAuth`.
function usesDevAuth(req: StudioGatewayRequest, pathname: string): boolean {
  const method = req.method.toUpperCase()
  return (
    method !== 'GET' &&
    method !== 'HEAD' &&
    pathname !== '/jderest/studio/login' &&
    readNonEmptyString(headerValue(req.headers, 'jde-ais-auth')) === undefined
  )
}

function routeRefusal(
  req: StudioGatewayRequest,
  { route, url }: { readonly route: StudioRouteDescriptor; readonly url: URL },
  writeBlocked: boolean,
  options: StudioGatewayOptions,
): string | undefined {
  if (writeBlocked) {
    return `Studio ${route.kind} routes are disabled for environment "${options.environment}".`
  }
  if (
    options.devAuth !== undefined &&
    usesDevAuth(req, url.pathname) &&
    !isLocalStudioRequest(req)
  ) {
    return 'Studio Gateway uses its development sign-in only for Studio on this computer.'
  }
  return undefined
}

function isUpstreamRedirect(res: Response): boolean {
  return res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)
}

// A redirect could send credentials or a body to another origin or route.
function refuseUpstreamRedirect(res: Response): Response {
  return isUpstreamRedirect(res)
    ? Response.json(
        { error: 'Studio Gateway refused an upstream redirect response.' },
        { status: 502 },
      )
    : res
}

async function loginDevStudioSession(
  origin: string,
  devAuth: StudioGatewayDevAuth,
  environment: string,
  fetchFn: typeof globalThis.fetch,
): Promise<BoundStudioSession | undefined> {
  const deviceName = devAuth.deviceName?.trim() || STUDIO_AUTH_DEVICE
  const loginUrl = new URL('/jderest/studio/login', origin)
  const res = await fetchFn(loginUrl.href, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      Accept: 'application/json',
      'Accept-Encoding': 'identity',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      username: devAuth.username,
      password: devAuth.password,
      deviceName,
      environment: devAuth.environment?.trim() || environment,
      role: devAuth.role?.trim() || '*ALL',
    }),
  })
  // Also refuses redirects: neither a 3xx nor an opaque redirect is `ok`.
  if (!res.ok) {
    return undefined
  }
  const { token, cookie, environment: confirmed } = parseStudioLoginToken(await res.text())
  if (!token) {
    return undefined
  }
  return {
    token,
    environment: confirmed,
    username: devAuth.username,
    deviceName,
    cookie: extractCookiePair(res.headers.get('set-cookie')) ?? cookie,
  }
}

function jsonGatewayResponse(
  status: number,
  requestId: string,
  payload: unknown,
): StudioGatewayResponse {
  return {
    status,
    headers: { 'content-type': 'application/json', 'x-e1-request-id': requestId },
    body: JSON.stringify(payload),
  }
}

function buildUpstreamInit(
  method: string,
  headers: Record<string, string>,
  body: string | Uint8Array | undefined,
): RequestInit {
  if (method === 'GET' || method === 'HEAD') {
    return { method, headers, redirect: 'manual' }
  }
  const payload = body instanceof Uint8Array ? new Uint8Array(body) : (body ?? '')
  return { method, headers, body: payload, redirect: 'manual' }
}

async function buildGatewayResponse(
  route: StudioRouteDescriptor,
  upstreamRes: Response,
  requestId: string,
): Promise<StudioGatewayResponse> {
  const rawContentType = upstreamRes.headers.get('content-type')?.trim() ?? ''
  const binary = shouldForwardBinaryResponse(route, upstreamRes, rawContentType)
  const fallbackType = binary ? 'application/octet-stream' : 'application/json'
  const contentType = rawContentType || fallbackType
  const body = binary ? Buffer.from(await upstreamRes.arrayBuffer()) : await upstreamRes.text()
  const headers: Record<string, string> = {
    'content-type': contentType,
    'x-e1-request-id': requestId,
  }
  const disposition = upstreamRes.headers.get('content-disposition')
  if (disposition) {
    headers['content-disposition'] = disposition
  }
  return { status: upstreamRes.status, headers, body }
}

async function rememberCallerLogin(
  callerSessions: CallerSessionStore,
  req: StudioGatewayRequest,
  callerToken: string | undefined,
  res: Response,
): Promise<void> {
  const login = parseStudioLoginToken(await res.clone().text())
  if (!res.ok) {
    if (callerToken) {
      callerSessions.delete(hashSessionToken(callerToken))
    }
    if (login.token) {
      callerSessions.delete(hashSessionToken(login.token))
    }
    return
  }
  if (!login.token) {
    return
  }
  const reqLogin = typeof req.body === 'string' ? parseStudioLoginToken(req.body) : {}
  callerSessions.remember(hashSessionToken(login.token), {
    token: login.token,
    environment: login.environment,
    cookie: extractCookiePair(res.headers.get('set-cookie')) ?? login.cookie,
    username: login.username ?? reqLogin.username,
    deviceName:
      login.deviceName ??
      reqLogin.deviceName ??
      readNonEmptyString(headerValue(req.headers, 'jde-ais-auth-device')),
  })
}

/**
 * Pure request handler for the same-origin Studio Gateway. Keeps cookies server-side in memory,
 * blocks non-allowlisted or non-DV write routes, and emits body-free audit records.
 */
export function createStudioGatewayHandler(options: StudioGatewayOptions): {
  handle(req: StudioGatewayRequest): Promise<StudioGatewayResponse>
} {
  const origin = parseAisEndpoint(options.upstreamBaseUrl, options).replace(/\/jderest$/i, '')
  const expectedOrigin = new URL(origin).origin
  const mountPath = (options.mountPath ?? '/api/studio').replace(/\/+$/, '')
  const fetchFn = options.fetch ?? globalThis.fetch
  const envPattern = options.allowedEnvironmentPattern ?? DEFAULT_DV_ENV_RE
  const environment = options.environment.trim().toUpperCase()
  const writesAllowed =
    options.allowWrites === true &&
    environment !== '' &&
    envPattern.test(options.environment.trim()) &&
    (options.devAuth?.environment?.trim().toUpperCase() || environment) === environment
  const callerSessions = callerSessionStoreFor(options)
  let cachedDevSession: BoundStudioSession | undefined

  async function resolveDevSession(req: StudioGatewayRequest, forceRefresh = false) {
    if (headerValue(req.headers, 'jde-ais-auth') || options.devAuth === undefined) {
      return undefined
    }
    if (forceRefresh || cachedDevSession === undefined) {
      cachedDevSession = await loginDevStudioSession(
        origin,
        options.devAuth,
        options.environment,
        fetchFn,
      )
    }
    return cachedDevSession
  }

  async function resolveBoundSession(
    req: StudioGatewayRequest,
    isLoginRoute: boolean,
    callerKey: string | undefined,
  ): Promise<BoundStudioSession | undefined> {
    if (isLoginRoute) {
      return undefined
    }
    if (callerKey !== undefined) {
      return callerSessions.get(callerKey)
    }
    return resolveDevSession(req)
  }

  function persistSessionCookie(
    res: Response,
    session: BoundStudioSession | undefined,
    callerKey: string | undefined,
  ): void {
    const cookiePair = extractCookiePair(res.headers.get('set-cookie'))
    if (!cookiePair || session === undefined) {
      return
    }
    const updated: BoundStudioSession = { ...session, cookie: cookiePair }
    if (callerKey !== undefined) {
      callerSessions.update(callerKey, updated)
    } else {
      cachedDevSession = updated
    }
  }

  async function forwardRequest(
    req: StudioGatewayRequest,
    route: StudioRouteDescriptor,
    url: URL,
    write: boolean,
  ): Promise<Response> {
    const method = req.method.toUpperCase()
    const isLoginRoute = url.pathname === '/jderest/studio/login'
    const callerToken = readNonEmptyString(headerValue(req.headers, 'jde-ais-auth'))
    const callerKey = callerToken !== undefined ? hashSessionToken(callerToken) : undefined
    let boundSession = await resolveBoundSession(req, isLoginRoute, callerKey)

    async function send(session: BoundStudioSession | undefined): Promise<Response> {
      const refusal = sessionRefusal(req, session, write, environment)
      if (refusal !== undefined) {
        return refusal
      }
      const headers = buildUpstreamHeaders(req, session)
      return refuseUpstreamRedirect(
        await fetchFn(url.href, buildUpstreamInit(method, headers, req.body)),
      )
    }

    let res = await send(boundSession)
    const canReplay444 =
      res.status === 444 && !write && route.idempotent && callerToken === undefined
    if (canReplay444 && options.devAuth !== undefined) {
      boundSession = await resolveDevSession(req, true)
      res = await send(boundSession)
    }
    if (isLoginRoute) {
      await rememberCallerLogin(callerSessions, req, callerToken, res)
      return res
    }
    persistSessionCookie(res, boundSession, callerKey)
    return res
  }

  return {
    async handle(req: StudioGatewayRequest): Promise<StudioGatewayResponse> {
      const requestId = randomUUID()
      const start = Date.now()
      const method = req.method.toUpperCase()
      const upstreamPath = stripMountPrefix(req.url, mountPath)
      const resolved = resolveGatewayTarget(upstreamPath, method, origin, expectedOrigin)
      const { kind } = resolved
      const isMutating = kind === 'write' || kind === 'execute'
      const emit = (status: number) => {
        options.onAudit?.({
          requestId,
          method,
          upstreamPath: resolved.auditPath,
          environment: options.environment,
          writeOperation: isMutating,
          status,
          durationMs: Date.now() - start,
        })
      }

      if (kind === 'status') {
        const canWrite =
          writesAllowed &&
          (await resolveDevSession(req))?.environment?.toUpperCase() === environment
        emit(200)
        return jsonGatewayResponse(200, requestId, {
          configured: true,
          environment: options.environment,
          writesAllowed: canWrite,
          hasDevAuth: options.devAuth !== undefined,
          username: options.devAuth?.username,
        })
      }
      if (kind === 'denied') {
        emit(403)
        return jsonGatewayResponse(403, requestId, {
          error: 'Route is not allowlisted by Studio Gateway.',
        })
      }
      const refusal = routeRefusal(req, resolved, isMutating && !writesAllowed, options)
      if (refusal !== undefined) {
        emit(403)
        return jsonGatewayResponse(403, requestId, { error: refusal })
      }

      const upstreamRes = await forwardRequest(req, resolved.route, resolved.url, isMutating)
      const response = await buildGatewayResponse(resolved.route, upstreamRes, requestId)
      emit(upstreamRes.status)
      return response
    },
  }
}

async function readNodeRequestBody(req: IncomingMessage): Promise<string | Uint8Array> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
    total += buf.byteLength
    if (total > REQUEST_BYTES_MAX) {
      throw new Error('Studio gateway request body exceeded maximum size.')
    }
    chunks.push(buf)
  }
  const combined = Buffer.concat(chunks)
  return isBinaryContentType(headerValue(req.headers, 'content-type'))
    ? combined
    : combined.toString('utf8')
}

/** Connects `createStudioGatewayHandler` to Node `http.Server` / Connect / Vite middleware. */
export function createStudioConnectMiddleware(
  options: StudioGatewayOptions,
): (req: IncomingMessage, res: ServerResponse, next: () => void) => void {
  const mountPath = (options.mountPath ?? '/api/studio').replace(/\/+$/, '')
  const gateway = createStudioGatewayHandler(options)
  return (req, res, next) => {
    const url = req.url ?? ''
    if (!url.startsWith(`${mountPath}/`) && url !== mountPath) {
      next()
      return
    }
    // Read now: a client that disconnects before the body is read loses its address.
    const remoteAddress = req.socket?.remoteAddress
    void readNodeRequestBody(req)
      .then((body) =>
        gateway.handle({
          method: req.method ?? 'GET',
          url,
          headers: req.headers,
          body,
          remoteAddress,
        }),
      )
      .then((out) => {
        res.statusCode = out.status
        for (const [k, v] of Object.entries(out.headers)) {
          res.setHeader(k, v)
        }
        res.end(out.body)
      })
      .catch((caught: unknown) => {
        res.statusCode = 502
        res.setHeader('content-type', 'application/json')
        res.end(
          JSON.stringify({
            error: caught instanceof Error ? caught.message : 'Studio gateway error',
          }),
        )
      })
  }
}
