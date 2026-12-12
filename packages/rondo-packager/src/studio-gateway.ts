import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'

import { parseAisEndpoint, type ParseAisEndpointOptions } from '@tamesystems/rondo-host'

// Same-origin EnterpriseOne Orchestrator Studio Gateway middleware (Phase O-3).
// Keeps AIS/Studio credentials, JSESSIONID/aisSessionCookie affinity, and connector secrets
// strictly server-side, enforces route allowlisting + DV environment write gating, and emits
// request-ID audit records without ever logging wire bodies or tokens.

const GATEWAY_READ_PREFIXES: readonly string[] = [
  '/jderest/v2/defaultconfig',
  '/jderest/discover',
  '/jderest/v3/open-api-catalog3',
  '/jderest/studio/login',
  '/jderest/studio/getStudioVersion',
  '/jderest/studio/getAllSecurity',
  '/jderest/studio/getProductCodes',
  '/jderest/studio/getE1LaunchUrl',
  '/jderest/studio/udo/getActionSecurity/',
  '/jderest/studio/udo/getcategories/',
  '/jderest/studio/udo/getList/',
  '/jderest/studio/udo/getTreeList/',
  '/jderest/studio/udo/getTreeListForSubType/',
  '/jderest/studio/udo/getSingle/',
  '/jderest/studio/udo/readSingle/',
  '/jderest/studio/udo/dependencies/',
  '/jderest/studio/udo/getnotes/',
  '/jderest/studio/datarequest/getTableOrView/',
  '/jderest/studio/formrequest/getFormList/',
  '/jderest/studio/formrequest/getVersionList/',
  '/jderest/studio/formrequest/getFormSpecs/',
]

const GATEWAY_WRITE_PREFIXES: readonly string[] = [
  '/jderest/studio/udo/reserve/',
  '/jderest/studio/udo/unreserve/',
  '/jderest/studio/udo/save/',
  '/jderest/studio/udo/saveas/',
  '/jderest/studio/udo/requestpublish/',
  '/jderest/studio/udo/updatenote/',
  '/jderest/studio/udo/deletenote/',
  '/jderest/studio/importexport/export/',
  '/jderest/studio/importexport/uploadFile/',
  '/jderest/studio/importexport/saveUploadedFile/',
]

const DEFAULT_DV_ENV_RE = /^(?:J?DV|DEV|SANDBOX)/i
const REQUEST_BYTES_MAX = 2 * 1024 * 1024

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
  readonly fetch?: typeof globalThis.fetch | undefined
  /** Structured audit sink (guaranteed free of wire bodies, tokens, cookies, and passwords). */
  readonly onAudit?: ((record: StudioGatewayAuditRecord) => void) | undefined
}

export interface StudioGatewayRequest {
  readonly method: string
  readonly url: string
  readonly headers: Readonly<Record<string, string | string[] | undefined>>
  readonly body?: string | undefined
}

export interface StudioGatewayResponse {
  readonly status: number
  readonly headers: Readonly<Record<string, string>>
  readonly body: string
}

function matchesPrefix(path: string, prefixes: readonly string[]): boolean {
  if (path.includes('..') || path.includes('\\') || /[\r\n]/.test(path)) {
    return false
  }
  return prefixes.some((p) => path === p || (p.endsWith('/') && path.startsWith(p)))
}

function classifyGatewayPath(upstreamPath: string): 'read' | 'write' | 'denied' {
  const pathOnly = upstreamPath.split('?', 1)[0] ?? ''
  if (matchesPrefix(pathOnly, GATEWAY_READ_PREFIXES)) {
    return 'read'
  }
  if (matchesPrefix(pathOnly, GATEWAY_WRITE_PREFIXES)) {
    return 'write'
  }
  return 'denied'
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

function buildUpstreamHeaders(
  req: StudioGatewayRequest,
  storedCookie: string | undefined,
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
  if (storedCookie) {
    out['Cookie'] = storedCookie
  }
  return out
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
  const writesAllowed = options.allowWrites === true && envPattern.test(options.environment.trim())
  const cookieJar = new Map<string, string>()

  return {
    async handle(req: StudioGatewayRequest): Promise<StudioGatewayResponse> {
      const requestId = randomUUID()
      const start = Date.now()
      const upstreamPath = req.url.startsWith(mountPath)
        ? req.url.slice(mountPath.length) || '/'
        : req.url
      const kind = classifyGatewayPath(upstreamPath)
      const emit = (status: number) => {
        options.onAudit?.({
          requestId,
          method: req.method.toUpperCase(),
          upstreamPath: upstreamPath.split('?', 1)[0] ?? upstreamPath,
          environment: options.environment,
          writeOperation: kind === 'write',
          status,
          durationMs: Date.now() - start,
        })
      }

      if (kind === 'denied') {
        emit(403)
        return {
          status: 403,
          headers: { 'content-type': 'application/json', 'x-e1-request-id': requestId },
          body: JSON.stringify({ error: 'Route is not allowlisted by Studio Gateway.' }),
        }
      }
      if (kind === 'write' && !writesAllowed) {
        emit(403)
        return {
          status: 403,
          headers: { 'content-type': 'application/json', 'x-e1-request-id': requestId },
          body: JSON.stringify({
            error: `Studio write routes are disabled for environment "${options.environment}".`,
          }),
        }
      }

      const userKey = headerValue(req.headers, 'jde-user-name') ?? 'default'
      const upstreamHeaders = buildUpstreamHeaders(req, cookieJar.get(userKey))
      const method = req.method.toUpperCase()
      const init: RequestInit =
        method === 'GET' || method === 'HEAD'
          ? { method, headers: upstreamHeaders }
          : { method, headers: upstreamHeaders, body: req.body ?? '' }
      const upstreamRes = await fetchFn(`${origin}${upstreamPath}`, init)
      const cookiePair = extractCookiePair(upstreamRes.headers.get('set-cookie'))
      if (cookiePair) {
        cookieJar.set(userKey, cookiePair)
      }
      const body = await upstreamRes.text()
      emit(upstreamRes.status)
      return {
        status: upstreamRes.status,
        headers: {
          'content-type': upstreamRes.headers.get('content-type') ?? 'application/json',
          'x-e1-request-id': requestId,
        },
        body,
      }
    },
  }
}

async function readNodeRequestBody(req: IncomingMessage): Promise<string> {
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
  return Buffer.concat(chunks).toString('utf8')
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
