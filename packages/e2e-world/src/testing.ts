import { existsSync, readFileSync, statSync } from 'node:fs'
import { TRUST_MANIFEST_FILE } from '@tamesystems/rondo-host'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { extname, isAbsolute, relative, resolve } from 'node:path'

import { routeAis } from './ais.ts'
import {
  injectClassicPageTrustManifestTag,
  renderClassicPageTrustManifestScript,
  renderJasShellHtml,
} from './jas-shell.ts'
import { listWorldBehaviors } from './provenance.ts'
import type { WorldBehaviorProvenance } from './provenance.ts'
import { WorldState } from './state.ts'
import {
  WorldRequestError,
  WorldStrictnessError,
  type JasHostOptions,
  type RouteReply,
  type WorldCommitDetails,
  type WorldEventFilterOptions,
  type WorldEventKind,
  type WorldFaultSpec,
  type WorldPageKind,
  type WorldTrustConfig,
  type WorldViolation,
  type WorldWireEvent,
} from './types.ts'

export type {
  WorldCommitDetails,
  WorldFaultSpec,
  WorldPageKind,
  WorldWireEvent,
  WorldViolation,
} from './types.ts'
export type {
  CatalogRow,
  F4211Row,
  InsertF4211RowInput,
  MediaObjectRecord,
  RollbackCatalogResult,
  SeedPublishedStackInput,
} from './state.ts'
export {
  createWorldCatalogClient,
  type WorldCatalogClient,
  type WorldCatalogClientOptions,
} from './catalog-client.ts'
export {
  behaviorProvenance,
  listWorldBehaviors,
  WORLD_BEHAVIORS,
  type WorldBehaviorId,
  type WorldBehaviorProvenance,
  type WorldProvenance,
} from './provenance.ts'
export { WorldState } from './state.ts'
export { WorldRequestError, WorldStrictnessError } from './types.ts'

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.css': 'text/css',
  '.gif': 'image/gif',
  '.html': 'text/html',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.xml': 'application/xml',
}

const BODY_SUMMARY_MAX = 240

export interface CreateWorldOptions {
  readonly dist?: Partial<Readonly<Record<WorldPageKind, string>>> | undefined
  readonly environment?: string | undefined
  readonly userId?: string | undefined
  readonly role?: string | undefined
  readonly trust?: WorldTrustConfig | undefined
  readonly trustScript?: string | undefined
}

export interface World {
  readonly origin: string
  readonly state: WorldState
  readonly wireLog: readonly WorldWireEvent[]
  readonly violations: readonly WorldViolation[]
  readonly provenance: readonly WorldBehaviorProvenance[]
  url(path?: string): string
  jasUrl(page: WorldPageKind, options?: Omit<JasHostOptions, 'page'>): string
  setTrust(trust: WorldTrustConfig | undefined): void
  setTrustScript(script: string | undefined): void
  armFault(fault: WorldFaultSpec): void
  clearFaults(): void
  waitForEvent(
    kind: WorldEventKind,
    predicate?: (event: WorldWireEvent) => boolean,
    options?: WorldEventFilterOptions,
  ): Promise<WorldWireEvent>
  assertNoViolations(): void
  close(): Promise<void>
}

interface ArmedFault {
  readonly kind: WorldFaultSpec['kind']
  readonly path: string
  remaining: number
}

interface WorldRuntime {
  readonly options: CreateWorldOptions
  readonly state: WorldState
  readonly log: WorldWireEvent[]
  readonly violations: WorldViolation[]
  readonly waiters: Set<Waiter>
  readonly faults: ArmedFault[]
  readonly dist: {
    readonly studio: string
    readonly player: string
    readonly baked?: string | undefined
  }
  trust: WorldTrustConfig | undefined
  trustScript: string | undefined
  seq: number
  requestSeq: number
  closed: boolean
}

interface Waiter {
  readonly kind: WorldEventKind
  readonly predicate: (event: WorldWireEvent) => boolean
  readonly sinceSeq: number
  readonly resolve: (event: WorldWireEvent) => void
  readonly reject: (error: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
}

function summarizeBody(rawBody: string): string {
  const compact = rawBody.replaceAll(/\s+/g, ' ').trim()
  if (compact === '') {
    return '<empty>'
  }
  if (compact.length <= BODY_SUMMARY_MAX) {
    return compact
  }
  return `${compact.slice(0, BODY_SUMMARY_MAX)}… (${rawBody.length} chars)`
}

function summarizeReply(body: string | Uint8Array): string {
  if (typeof body === 'string') {
    return summarizeBody(body)
  }
  return `<binary ${body.byteLength} bytes>`
}

function readRequestBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')))
    request.on('error', rejectBody)
  })
}

function appendEvent(runtime: WorldRuntime, event: Omit<WorldWireEvent, 'seq'>): WorldWireEvent {
  runtime.seq += 1
  const full: WorldWireEvent = { seq: runtime.seq, ...event }
  runtime.log.push(full)
  for (const waiter of Array.from(runtime.waiters)) {
    if (full.seq > waiter.sinceSeq && full.kind === waiter.kind && waiter.predicate(full)) {
      clearTimeout(waiter.timer)
      runtime.waiters.delete(waiter)
      waiter.resolve(full)
    }
  }
  return full
}

function failureMessage(method: string, path: string, bodySummary: string, detail: string): string {
  return `${detail} (${method} ${path}, body: ${bodySummary})`
}

function recordViolation(
  runtime: WorldRuntime,
  requestId: string,
  method: string,
  path: string,
  bodySummary: string,
  detail: string,
): WorldViolation {
  const message = failureMessage(method, path, bodySummary, detail)
  const violation: WorldViolation = { requestId, method, path, bodySummary, message }
  runtime.violations.push(violation)
  return violation
}

function resolveStaticFile(
  distDir: string,
  relativePath: string,
): { readonly bytes: Uint8Array; readonly contentType: string } | undefined {
  const root = resolve(distDir)
  let decoded: string
  try {
    decoded = decodeURIComponent(relativePath)
  } catch {
    return undefined
  }
  const filePath = resolve(root, decoded)
  const rel = relative(root, filePath)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    return undefined
  }
  if (!existsSync(filePath) || !statSync(filePath).isFile()) {
    return undefined
  }
  const bytes = new Uint8Array(readFileSync(filePath))
  const contentType = CONTENT_TYPES[extname(filePath).toLowerCase()] ?? 'application/octet-stream'
  return { bytes, contentType }
}

const JAS_QUERY_KEYS: ReadonlySet<string> = new Set([
  'environment',
  'userId',
  'role',
  'stack',
  'embed',
])

function readQueryText(url: URL, key: string, fallback: string): string {
  const value = url.searchParams.get(key)?.trim()
  return value === undefined || value === '' ? fallback : value
}

function validateJasQueryKeys(url: URL): void {
  for (const key of url.searchParams.keys()) {
    if (!JAS_QUERY_KEYS.has(key)) {
      throw new WorldRequestError(`Unexpected JAS shell query parameter "${key}".`)
    }
  }
}

function readJasOptions(
  url: URL,
  runtime: WorldRuntime,
): {
  readonly page: WorldPageKind
  readonly environment: string
  readonly userId: string
  readonly role: string
  readonly stackId?: string | undefined
  readonly embed?: boolean | undefined
} {
  validateJasQueryKeys(url)
  let page: WorldPageKind = 'player'
  if (url.pathname === '/jas/studio') {
    page = 'studio'
  } else if (url.pathname === '/jas/baked') {
    page = 'baked'
  }
  const stackId = url.searchParams.get('stack')?.trim()
  return {
    page,
    environment: readQueryText(url, 'environment', runtime.options.environment ?? 'JPD920'),
    userId: readQueryText(url, 'userId', runtime.options.userId ?? 'E2EUSER'),
    role: readQueryText(url, 'role', runtime.options.role ?? '*ALL'),
    ...(stackId ? { stackId } : {}),
    ...(url.searchParams.get('embed') === '1' ? { embed: true } : {}),
  }
}
function staticRoute(
  pathname: string,
  runtime: WorldRuntime,
): { readonly reply: RouteReply } | undefined {
  const match = /^\/jde\/e1pages\/(studio|player|baked)\/(.+)$/.exec(pathname)
  if (match === null) {
    return undefined
  }
  const page = match[1] as WorldPageKind
  const distDir = runtime.dist[page]
  if (distDir === undefined) {
    return undefined
  }
  const relativePath = match[2] ?? ''
  if (relativePath === TRUST_MANIFEST_FILE) {
    if (runtime.trustScript !== undefined) {
      return {
        reply: {
          status: 200,
          contentType: 'text/javascript; charset=utf-8',
          body: runtime.trustScript,
          provenanceId: 'jas.trust-config',
        },
      }
    }
    if (runtime.trust !== undefined) {
      return {
        reply: {
          status: 200,
          contentType: 'text/javascript; charset=utf-8',
          body: renderClassicPageTrustManifestScript(runtime.trust),
          provenanceId: 'jas.trust-config',
        },
      }
    }
  }
  const file = resolveStaticFile(distDir, relativePath)
  if (file === undefined) {
    return undefined
  }
  if (
    relativePath === 'home.html' &&
    (runtime.trust !== undefined || runtime.trustScript !== undefined)
  ) {
    const html = new TextDecoder().decode(file.bytes)
    const deployed = injectClassicPageTrustManifestTag(html)
    return {
      reply: {
        status: 200,
        contentType: file.contentType,
        body: new TextEncoder().encode(deployed),
        provenanceId: 'jas.trust-config',
      },
    }
  }
  return {
    reply: {
      status: 200,
      contentType: file.contentType,
      body: file.bytes,
      provenanceId: 'jas.static-dist',
    },
  }
}

function shellRoute(url: URL, runtime: WorldRuntime): { readonly reply: RouteReply } | undefined {
  if (!/^\/jas\/(?:studio|player|baked)$/.test(url.pathname)) {
    return undefined
  }
  if (url.pathname === '/jas/baked' && runtime.dist.baked === undefined) {
    return undefined
  }
  const options = readJasOptions(url, runtime)
  const html = renderJasShellHtml({
    ...options,
    pagePath: `/jde/e1pages/${options.page}/`,
  })
  return {
    reply: {
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: html,
      provenanceId: 'jas.host-shell',
    },
  }
}

function executeKnownRoute(input: {
  readonly runtime: WorldRuntime
  readonly method: string
  readonly url: URL
  readonly parsedBody: unknown
  readonly hasInvalidJson: boolean
  readonly parseErrorMessage: string | undefined
  readonly bodySummary: string
  readonly requestId: string
  readonly recordCommit: (details: WorldCommitDetails) => void
}): RouteReply | undefined {
  const { runtime, method, url } = input
  if (method === 'GET') {
    const shell = shellRoute(url, runtime)
    if (shell !== undefined) {
      return shell.reply
    }
    const asset = staticRoute(url.pathname, runtime)
    if (asset !== undefined) {
      return asset.reply
    }
  }
  if (url.pathname.startsWith('/jderest/') && method === 'POST') {
    if (input.hasInvalidJson) {
      throw new WorldRequestError(
        `AIS request body is not valid JSON: ${input.parseErrorMessage ?? ''}`,
      )
    }
    return routeAis({
      method,
      pathname: url.pathname,
      parsedBody: input.parsedBody,
      state: runtime.state,
      recordCommit: input.recordCommit,
    })
  }
  return undefined
}

function violationReply(message: string): RouteReply {
  return {
    status: 500,
    contentType: 'application/json',
    body: JSON.stringify({ status: 'ERROR', message }),
    provenanceId: 'strictness.unknown-request',
  }
}

interface ParsedRequestBody {
  readonly parsedBody: unknown
  readonly hasInvalidJson: boolean
  readonly parseErrorMessage: string | undefined
}

function parseRequestBody(rawBody: string): ParsedRequestBody {
  if (rawBody.trim() === '') {
    return { parsedBody: undefined, hasInvalidJson: false, parseErrorMessage: undefined }
  }
  try {
    return {
      parsedBody: JSON.parse(rawBody) as unknown,
      hasInvalidJson: false,
      parseErrorMessage: undefined,
    }
  } catch (caught: unknown) {
    return {
      parsedBody: undefined,
      hasInvalidJson: true,
      parseErrorMessage: caught instanceof Error ? caught.message : String(caught),
    }
  }
}

function caughtDetail(caught: unknown): string {
  if (caught instanceof WorldRequestError || caught instanceof WorldStrictnessError) {
    return caught.message
  }
  return caught instanceof Error ? caught.message : String(caught)
}

function consumeArmedFault(
  runtime: WorldRuntime,
  kind: WorldFaultSpec['kind'],
  pathname: string,
): boolean {
  const index = runtime.faults.findIndex(
    (fault) => fault.kind === kind && fault.path === pathname && fault.remaining > 0,
  )
  if (index < 0) {
    return false
  }
  const hit = runtime.faults[index]
  if (hit === undefined) {
    return false
  }
  hit.remaining -= 1
  if (hit.remaining <= 0) {
    runtime.faults.splice(index, 1)
  }
  return true
}

async function handleRequest(
  runtime: WorldRuntime,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  runtime.requestSeq += 1
  const requestId = `req-${runtime.requestSeq}`
  const method = (request.method ?? 'GET').toUpperCase()
  const url = new URL(request.url ?? '/', 'http://world.local')
  const rawBody = method === 'GET' ? '' : await readRequestBody(request)
  const bodySummary = summarizeBody(rawBody)
  const { parsedBody, hasInvalidJson, parseErrorMessage } = parseRequestBody(rawBody)
  appendEvent(runtime, {
    kind: 'accept',
    requestId,
    method,
    path: url.pathname,
    bodySummary,
    ...(parsedBody !== undefined ? { body: parsedBody } : {}),
  })
  let reply: RouteReply
  let committed = false
  try {
    const recordCommit = (details: WorldCommitDetails): void => {
      committed = true
      appendEvent(runtime, {
        kind: 'commit',
        requestId,
        method,
        path: url.pathname,
        commit: details,
      })
    }
    const known = executeKnownRoute({
      runtime,
      method,
      url,
      parsedBody,
      hasInvalidJson,
      parseErrorMessage,
      bodySummary,
      requestId,
      recordCommit,
    })
    if (known === undefined) {
      const violation = recordViolation(
        runtime,
        requestId,
        method,
        url.pathname,
        bodySummary,
        `Unexpected request ${method} ${url.pathname}`,
      )
      reply = violationReply(violation.message)
    } else {
      reply = known
    }
  } catch (caught: unknown) {
    const detail = caughtDetail(caught)
    const violation = recordViolation(
      runtime,
      requestId,
      method,
      url.pathname,
      bodySummary,
      `Unexpected request ${method} ${url.pathname}: ${detail}`,
    )
    reply = violationReply(violation.message)
  }
  if (committed && consumeArmedFault(runtime, 'drop-reply-after-commit', url.pathname)) {
    appendEvent(runtime, {
      kind: 'reply',
      requestId,
      method,
      path: url.pathname,
      provenanceId: 'fault.drop-reply-after-commit',
      bodySummary,
      replySummary: '<dropped after commit>',
    })
    response.destroy()
    return
  }
  appendEvent(runtime, {
    kind: 'reply',
    requestId,
    method,
    path: url.pathname,
    provenanceId: reply.provenanceId,
    status: reply.status,
    bodySummary,
    replySummary: summarizeReply(reply.body),
  })
  response.writeHead(reply.status, {
    'Content-Type': reply.contentType,
    Connection: 'close',
  })
  response.end(reply.body)
}

function createWaitForEvent(runtime: WorldRuntime): World['waitForEvent'] {
  return (kind, predicate = () => true, options = {}) => {
    const sinceSeq = options.sinceSeq ?? Number.NEGATIVE_INFINITY
    const existing = runtime.log.find(
      (event) => event.seq > sinceSeq && event.kind === kind && predicate(event),
    )
    if (existing !== undefined) {
      return Promise.resolve(existing)
    }
    if (runtime.closed) {
      return Promise.reject(new Error(`World is closed; cannot wait for ${kind} event.`))
    }
    const timeoutMs = options.timeoutMs ?? 15_000
    return new Promise<WorldWireEvent>((resolveEvent, rejectEvent) => {
      const waiter: Waiter = {
        kind,
        predicate,
        sinceSeq,
        resolve: resolveEvent,
        reject: rejectEvent,
        timer: setTimeout(() => {
          runtime.waiters.delete(waiter)
          const recent = runtime.log
            .slice(-8)
            .map((event) => `${event.kind}:${event.method} ${event.path}`)
            .join(', ')
          rejectEvent(
            new Error(
              `Timed out after ${timeoutMs}ms waiting for World ${kind} event. Recent: ${recent}`,
            ),
          )
        }, timeoutMs),
      }
      runtime.waiters.add(waiter)
    })
  }
}

function defaultDist(page: 'studio' | 'player'): string {
  return resolve(process.cwd(), 'apps', page, 'dist')
}

export async function createWorld(options: CreateWorldOptions = {}): Promise<World> {
  const runtime: WorldRuntime = {
    options,
    state: new WorldState(),
    log: [],
    violations: [],
    waiters: new Set(),
    faults: [],
    dist: {
      studio: options.dist?.studio ?? defaultDist('studio'),
      player: options.dist?.player ?? defaultDist('player'),
      ...(options.dist?.baked !== undefined ? { baked: options.dist.baked } : {}),
    },
    trust: options.trust,
    trustScript: options.trustScript,
    seq: 0,
    requestSeq: 0,
    closed: false,
  }
  const server: Server = createServer(
    (request: IncomingMessage, response: ServerResponse): void => {
      void handleRequest(runtime, request, response).catch((caught: unknown) => {
        if (!response.headersSent) {
          response.writeHead(500, { 'Content-Type': 'text/plain' })
        }
        response.end(caught instanceof Error ? caught.message : String(caught))
      })
    },
  )
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(0, '127.0.0.1', () => resolveListen())
  })
  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0
  const origin = `http://127.0.0.1:${port}`
  const waitForEvent = createWaitForEvent(runtime)
  return {
    origin,
    state: runtime.state,
    get wireLog(): readonly WorldWireEvent[] {
      return [...runtime.log]
    },
    get violations(): readonly WorldViolation[] {
      return [...runtime.violations]
    },
    get provenance(): readonly WorldBehaviorProvenance[] {
      return listWorldBehaviors()
    },
    url(path = '/'): string {
      return `${origin}${path.startsWith('/') ? path : `/${path}`}`
    },
    jasUrl(page, options = {}): string {
      const params = new URLSearchParams()
      if (options.environment !== undefined) {
        params.set('environment', options.environment)
      }
      if (options.userId !== undefined) {
        params.set('userId', options.userId)
      }
      if (options.role !== undefined) {
        params.set('role', options.role)
      }
      if (options.stackId !== undefined) {
        params.set('stack', options.stackId)
      }
      if (options.embed === true) {
        params.set('embed', '1')
      }
      const query = params.toString()
      return `${origin}/jas/${page}${query === '' ? '' : `?${query}`}`
    },
    setTrust(trust: WorldTrustConfig | undefined): void {
      runtime.trust = trust
      runtime.trustScript = undefined
    },
    setTrustScript(script: string | undefined): void {
      runtime.trustScript = script
      runtime.trust = undefined
    },
    armFault(fault: WorldFaultSpec): void {
      const remaining = Math.max(1, fault.times ?? 1)
      runtime.faults.push({ kind: fault.kind, path: fault.path, remaining })
    },
    clearFaults(): void {
      runtime.faults.length = 0
    },
    waitForEvent,
    assertNoViolations(): void {
      if (runtime.violations.length === 0) {
        return
      }
      const lines = runtime.violations.map((violation) => violation.message)
      throw new WorldStrictnessError(
        `E2E World recorded ${runtime.violations.length} unexpected request(s):\n- ${lines.join('\n- ')}`,
      )
    },
    async close(): Promise<void> {
      runtime.closed = true
      for (const waiter of Array.from(runtime.waiters)) {
        clearTimeout(waiter.timer)
        runtime.waiters.delete(waiter)
        waiter.reject(new Error(`World closed while waiting for ${waiter.kind} event.`))
      }
      server.closeAllConnections?.()
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()))
    },
  }
}
