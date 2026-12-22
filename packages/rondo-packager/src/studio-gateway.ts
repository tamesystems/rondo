import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'

import {
  STUDIO_EXECUTE_ROUTE_PREFIXES,
  STUDIO_GATEWAY_READ_ROUTE_PREFIXES,
  STUDIO_GATEWAY_WRITE_ROUTE_PREFIXES,
} from '@tamesystems/jde-orchestrator/studio'
import { parseAisEndpoint, type ParseAisEndpointOptions } from '@tamesystems/rondo-host'

// Same-origin EnterpriseOne Orchestrator Studio Gateway middleware (Phase O-3).
// Keeps AIS/Studio credentials, JSESSIONID/aisSessionCookie affinity, and connector secrets
// strictly server-side, enforces canonical route allowlisting + DV environment write/execute
// gating, preserves binary ZIP bytes verbatim, and emits request-ID audit records without ever
// logging wire bodies or tokens.

const DEFAULT_DV_ENV_RE = /^(?:J?DV|DEV|SANDBOX)/i
const REQUEST_BYTES_MAX = 2 * 1024 * 1024
const STUDIO_AUTH_DEVICE = 'JDE__Studio'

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
  readonly fetch?: typeof globalThis.fetch | undefined
  /** Structured audit sink (guaranteed free of wire bodies, tokens, cookies, and passwords). */
  readonly onAudit?: ((record: StudioGatewayAuditRecord) => void) | undefined
}

export interface StudioGatewayRequest {
  readonly method: string
  readonly url: string
  readonly headers: Readonly<Record<string, string | string[] | undefined>>
  readonly body?: string | Uint8Array | undefined
}

export interface StudioGatewayResponse {
  readonly status: number
  readonly headers: Readonly<Record<string, string>>
  readonly body: string | Uint8Array
}

interface CachedDevSession {
  readonly environment: string | undefined
  readonly token: string
  readonly username: string
  readonly deviceName: string
  readonly cookie?: string | undefined
}

function matchesPrefix(path: string, prefixes: readonly string[]): boolean {
  if (path.includes('..') || path.includes('\\') || /[\r\n]/.test(path)) {
    return false
  }
  return prefixes.some((p) => path === p || (p.endsWith('/') && path.startsWith(p)))
}

type StudioGatewayRouteKind = 'status' | 'read' | 'write' | 'execute' | 'denied'

function classifyGatewayPath(upstreamPath: string): StudioGatewayRouteKind {
  const pathOnly = upstreamPath.split('?', 1)[0] ?? ''
  if (pathOnly === '/__status') {
    return 'status'
  }
  if (matchesPrefix(pathOnly, STUDIO_EXECUTE_ROUTE_PREFIXES)) {
    return 'execute'
  }
  if (matchesPrefix(pathOnly, STUDIO_GATEWAY_WRITE_ROUTE_PREFIXES)) {
    return 'write'
  }
  if (matchesPrefix(pathOnly, STUDIO_GATEWAY_READ_ROUTE_PREFIXES)) {
    return 'read'
  }
  return 'denied'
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
  upstreamPath: string,
  upstreamRes: Response,
  contentType: string,
): boolean {
  if (!upstreamRes.ok) {
    return false
  }
  if (isBinaryContentType(contentType)) {
    return true
  }
  const pathOnly = upstreamPath.split('?', 1)[0] ?? ''
  const mime = contentType.split(';', 1)[0]?.trim().toLowerCase() ?? ''
  return (
    pathOnly.startsWith('/jderest/studio/importexport/export/') &&
    !mime.includes('json') &&
    !mime.startsWith('text/')
  )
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
    return { token, cookie, environment: readNonEmptyString(rec.environment) }
  } catch {
    return {}
  }
}

function buildUpstreamHeaders(
  req: StudioGatewayRequest,
  storedCookie: string | undefined,
  devSession: CachedDevSession | undefined,
): Record<string, string> {
  const out: Record<string, string> = {
    Accept: 'application/json',
    'Accept-Encoding': 'identity',
  }
  const passthrough = ['content-type', 'jde-ais-auth', 'jde-ais-auth-device', 'jde-user-name']
  for (const name of passthrough) {
    const val = headerValue(req.headers, name)
    if (val) {
      out[name] = val
    }
  }
  if (!out['jde-ais-auth'] && devSession !== undefined) {
    out['jde-ais-auth'] = devSession.token
    out['jde-ais-auth-device'] = devSession.deviceName
    out['jde-user-name'] = devSession.username
  }
  const cookie = storedCookie ?? devSession?.cookie
  if (cookie) {
    out['Cookie'] = cookie
  }
  return out
}

async function loginDevStudioSession(
  origin: string,
  devAuth: StudioGatewayDevAuth,
  environment: string,
  fetchFn: typeof globalThis.fetch,
): Promise<CachedDevSession | undefined> {
  const deviceName = devAuth.deviceName?.trim() || STUDIO_AUTH_DEVICE
  const res = await fetchFn(`${origin}/jderest/studio/login`, {
    method: 'POST',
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
    return { method, headers }
  }
  const payload = body instanceof Uint8Array ? new Uint8Array(body) : (body ?? '')
  return { method, headers, body: payload }
}

async function buildGatewayResponse(
  upstreamPath: string,
  upstreamRes: Response,
  requestId: string,
): Promise<StudioGatewayResponse> {
  const contentType = upstreamRes.headers.get('content-type') ?? 'application/json'
  const body = shouldForwardBinaryResponse(upstreamPath, upstreamRes, contentType)
    ? Buffer.from(await upstreamRes.arrayBuffer())
    : await upstreamRes.text()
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

/**
 * Pure request handler for the same-origin Studio Gateway. Keeps cookies server-side in memory,
 * blocks non-allowlisted or non-DV write routes, and emits body-free audit records.
 */
export function createStudioGatewayHandler(options: StudioGatewayOptions): {
  handle(req: StudioGatewayRequest): Promise<StudioGatewayResponse>
} {
  const origin = parseAisEndpoint(options.upstreamBaseUrl, options).replace(/\/jderest$/i, '')
  const mountPath = (options.mountPath ?? '/api/studio').replace(/\/+$/, '')
  const fetchFn = options.fetch ?? globalThis.fetch
  const envPattern = options.allowedEnvironmentPattern ?? DEFAULT_DV_ENV_RE
  const environment = options.environment.trim().toUpperCase()
  const writesAllowed =
    options.allowWrites === true &&
    environment !== '' &&
    envPattern.test(options.environment.trim()) &&
    (options.devAuth?.environment?.trim().toUpperCase() || environment) === environment
  const confirmedTokens = new Map<string, string>()
  const cookieJar = new Map<string, string>()
  let cachedDevSession: CachedDevSession | undefined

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

  async function rememberLogin(userKey: string, res: Response) {
    confirmedTokens.delete(userKey)
    const login = parseStudioLoginToken(await res.clone().text())
    if (res.ok && login.token && login.environment?.toUpperCase() === environment) {
      confirmedTokens.set(userKey, login.token)
    }
  }

  async function forwardRequest(
    req: StudioGatewayRequest,
    upstreamPath: string,
    write: boolean,
  ): Promise<Response> {
    const method = req.method.toUpperCase()
    const hasCallerAuth = Boolean(headerValue(req.headers, 'jde-ais-auth'))
    let devSession = await resolveDevSession(req)
    const userKey = headerValue(req.headers, 'jde-user-name') ?? devSession?.username ?? 'default'
    function send(cookie: string | undefined) {
      const callerToken = headerValue(req.headers, 'jde-ais-auth')
      const confirmed = callerToken
        ? confirmedTokens.get(userKey) === callerToken
        : devSession?.environment?.toUpperCase() === environment
      if (write && !confirmed) {
        return Response.json(
          { error: 'Sign in to confirm the Studio environment before making changes.' },
          { status: 403 },
        )
      }
      const headers = buildUpstreamHeaders(req, cookie, devSession)
      return fetchFn(`${origin}${upstreamPath}`, buildUpstreamInit(method, headers, req.body))
    }
    let res = await send(cookieJar.get(userKey))
    if (res.status === 444 && !write && !hasCallerAuth && options.devAuth !== undefined) {
      devSession = await resolveDevSession(req, true)
      res = await send(undefined)
    }
    if (upstreamPath.split('?')[0] === '/jderest/studio/login') {
      await rememberLogin(userKey, res)
    }
    const cookiePair = extractCookiePair(res.headers.get('set-cookie'))
    if (cookiePair) {
      cookieJar.set(userKey, cookiePair)
    }
    return res
  }

  return {
    async handle(req: StudioGatewayRequest): Promise<StudioGatewayResponse> {
      const requestId = randomUUID()
      const start = Date.now()
      const upstreamPath = req.url.startsWith(mountPath)
        ? req.url.slice(mountPath.length) || '/'
        : req.url
      const kind = classifyGatewayPath(upstreamPath)
      const isMutating = kind === 'write' || kind === 'execute'
      const emit = (status: number) => {
        options.onAudit?.({
          requestId,
          method: req.method.toUpperCase(),
          upstreamPath: upstreamPath.split('?', 1)[0] ?? upstreamPath,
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
      if (isMutating && !writesAllowed) {
        emit(403)
        return jsonGatewayResponse(403, requestId, {
          error: `Studio ${kind} routes are disabled for environment "${options.environment}".`,
        })
      }

      const upstreamRes = await forwardRequest(req, upstreamPath, isMutating)
      const response = await buildGatewayResponse(upstreamPath, upstreamRes, requestId)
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
    void readNodeRequestBody(req)
      .then((body) =>
        gateway.handle({
          method: req.method ?? 'GET',
          url,
          headers: req.headers,
          body,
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
