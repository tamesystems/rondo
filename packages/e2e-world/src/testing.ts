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
  type WorldBarrierHandle,
  type WorldBarrierPhase,
  type WorldBarrierReleaseOptions,
  type WorldBarrierSpec,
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
  WorldBarrierHandle,
  WorldBarrierPhase,
  WorldBarrierReleaseOptions,
  WorldBarrierSpec,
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
  armBarrier(spec: WorldBarrierSpec): WorldBarrierHandle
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
  readonly spec: WorldFaultSpec
  skipRemaining: number
  remaining: number
}

interface ArmedBarrier {
  readonly path: string
  readonly phase: WorldBarrierPhase
  skipRemaining: number
  remaining: number
  enteredEvent: WorldWireEvent | undefined
  enteredWaiters: {
    readonly resolve: (event: WorldWireEvent) => void
    readonly reject: (error: Error) => void
    readonly timer: ReturnType<typeof setTimeout>
  }[]
  released: boolean
  releaseOptions: WorldBarrierReleaseOptions | undefined
  releaseResolvers: ((options: WorldBarrierReleaseOptions | undefined) => void)[]
}

interface WorldRuntime {
  readonly options: CreateWorldOptions
  readonly state: WorldState
  readonly log: WorldWireEvent[]
  readonly violations: WorldViolation[]
  readonly waiters: Set<Waiter>
  readonly faults: ArmedFault[]
  readonly barriers: ArmedBarrier[]
  readonly activeBarriers: Set<ArmedBarrier>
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

const EMPTY_PKZIP_BYTES = new Uint8Array([
  0x50, 0x4b, 0x05, 0x06, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
])

interface WorldStudioOrchFixture {
  readonly omwObjectName: string
  readonly name: string
  readonly description: string
  readonly productCode: string
  readonly category: string
  readonly metaData: Readonly<Record<string, unknown>>
  readonly liveResponse: Readonly<Record<string, unknown>>
}

const STUDIO_ORCH_FIXTURES: readonly WorldStudioOrchFixture[] = [
  {
    omwObjectName: 'ORCH_260101003',
    name: 'ORCH_CustomerLookup',
    description: 'Reads F0101 Address Book customer details.',
    productCode: '01',
    category: 'Order Management',
    metaData: {
      name: 'ORCH_CustomerLookup',
      description: 'Reads F0101 Address Book customer details.',
      productCode: '01',
      category: 'Order Management',
      version: 'v3',
      inputTypes: [{ name: 'AddressNumber', type: 'String', required: true, defaultValue: '4242' }],
      outputs: [{ name: 'AlphaName', source: 'F0101.ALPH', type: 'String' }],
      orchestrationSteps: [
        {
          id: 'step_ab_read',
          name: 'Query F0101 Address Book',
          type: 'ServiceRequest',
          subType: 'DATA_REQUEST',
          omwObjectName: 'SREQ_F0101_Lookup',
          transformations: [{ input: 'AddressNumber', output: 'F0101.AN8' }],
        },
      ],
    },
    liveResponse: {
      jde__status: 'SUCCESS',
      AlphaName: 'ACME_CUSTOMER_ORCH_A',
      CreditLimit: 50000,
    },
  },
  {
    omwObjectName: 'ORCH_260101004',
    name: 'ORCH_ItemAvailability',
    description: 'Reads F41021 item location availability.',
    productCode: '41',
    category: 'Warehouse',
    metaData: {
      name: 'ORCH_ItemAvailability',
      description: 'Reads F41021 item location availability.',
      productCode: '41',
      category: 'Warehouse',
      version: 'v3',
      inputTypes: [{ name: 'ItemNumber', type: 'String', required: true, defaultValue: '210' }],
      outputs: [{ name: 'QuantityOnHand', source: 'F41021.PQOH', type: 'Numeric' }],
      orchestrationSteps: [
        {
          id: 'step_f41021_read',
          name: 'Query F41021 Item Location',
          type: 'ServiceRequest',
          subType: 'DATA_REQUEST',
          omwObjectName: 'SREQ_F41021_Availability',
          transformations: [{ input: 'ItemNumber', output: 'F41021.LITM' }],
        },
      ],
    },
    liveResponse: {
      jde__status: 'SUCCESS',
      ItemNumber: '210',
      QuantityOnHand: 42,
    },
  },
]

function studioJson(payload: unknown): RouteReply {
  return {
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(payload),
    provenanceId: 'studio.udo.read',
  }
}

const STUDIO_EXACT_ROUTES: Readonly<Record<string, () => RouteReply>> = {
  '/jderest/studio/getStudioVersion': () =>
    studioJson({ version: '9.2.26.2', defaultThreads: '10', maxThreads: '50' }),
  '/jderest/studio/getE1LaunchUrl': () =>
    studioJson({ genericInput: 'http://127.0.0.1/jde/E1Menu.maf' }),
  '/jderest/studio/scheduler/getSchedulerData': () =>
    studioJson({ autoStartScheduler: false, services: [] }),
  '/jderest/studio/orchestrator/getStepInputs': () => studioJson({ inputs: [] }),
  '/jderest/studio/udo/getTreeList/ORCH': () =>
    studioJson([
      {
        text: 'Shared',
        groupId: '4',
        id: '4',
        children: STUDIO_ORCH_FIXTURES.map((fixture) => ({
          attr: {
            id: `4:${fixture.omwObjectName}`,
            omwObjectName: fixture.omwObjectName,
            name: fixture.name,
            description: fixture.description,
            prodCode: fixture.productCode,
            category: fixture.category,
            group: '4',
          },
        })),
      },
    ]),
}

function findStudioOrchFixture(id: string): WorldStudioOrchFixture | undefined {
  const upper = id.toUpperCase()
  return STUDIO_ORCH_FIXTURES.find(
    (fixture) =>
      fixture.omwObjectName.toUpperCase() === upper || fixture.name.toUpperCase() === upper,
  )
}

function routeStudioUdoPattern(pathname: string): RouteReply | undefined {
  if (/^\/jderest\/studio\/udo\/getActionSecurity\/[^/]+$/.test(pathname)) {
    const udoType = decodeURIComponent(pathname.split('/').at(-1) ?? 'ORCH')
    return studioJson({
      udoType,
      objectTypeEnabled: true,
      createAuthority: true,
      reserveAuthority: true,
      publishAuthority: true,
    })
  }
  if (/^\/jderest\/studio\/udo\/getcategories\/[^/]+$/.test(pathname)) {
    return studioJson({ categories: ['Order Management', 'Warehouse'] })
  }
  if (
    /^\/jderest\/studio\/udo\/getTreeList(?:ForSubType)?\/.+$/.test(pathname) ||
    /^\/jderest\/studio\/udo\/dependencies\/.+$/.test(pathname)
  ) {
    return studioJson([])
  }
  if (/^\/jderest\/studio\/udo\/getnotes\/.+$/.test(pathname)) {
    return studioJson({ notes: [] })
  }
  if (/^\/jderest\/studio\/importexport\/export\/(?:true|false)$/.test(pathname)) {
    return {
      status: 200,
      contentType: 'application/zip',
      body: EMPTY_PKZIP_BYTES,
      provenanceId: 'studio.udo.export-zip',
    }
  }
  return undefined
}

const STUDIO_SREQ_FIXTURES: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  SREQ_F0101_Lookup: {
    omwObjectName: 'SREQ_F0101_Lookup',
    name: 'SREQ_F0101_Lookup',
    udoType: 'SREQ',
    subType: 'DATA_REQUEST',
    description: 'Reads F0101 Address Book.',
    productCode: '01',
    group: '4',
    metaData: {
      name: 'SREQ_F0101_Lookup',
      type: 'DataRequest',
      dataRequest: { targetName: 'F0101', targetType: 'table', dataServiceType: 'BROWSE' },
    },
  },
  SREQ_F41021_Availability: {
    omwObjectName: 'SREQ_F41021_Availability',
    name: 'SREQ_F41021_Availability',
    udoType: 'SREQ',
    subType: 'DATA_REQUEST',
    description: 'Reads F41021 Item Location.',
    productCode: '41',
    group: '4',
    metaData: {
      name: 'SREQ_F41021_Availability',
      type: 'DataRequest',
      dataRequest: { targetName: 'F41021', targetType: 'table', dataServiceType: 'BROWSE' },
    },
  },
}

function routeStudioSingleOrch(method: string, pathname: string): RouteReply | undefined {
  const singleMatch = /^\/jderest\/studio\/udo\/(?:getSingle|readSingle)\/([^/]+)\/([^/]+)$/.exec(
    pathname,
  )
  if (singleMatch !== null) {
    const omwId = decodeURIComponent(singleMatch[2] ?? '')
    const foundSreq = STUDIO_SREQ_FIXTURES[omwId]
    if (foundSreq !== undefined) {
      return studioJson(foundSreq)
    }
    const found = findStudioOrchFixture(omwId)
    if (found !== undefined) {
      return studioJson({
        omwObjectName: found.omwObjectName,
        name: found.name,
        udoType: 'ORCH',
        description: found.description,
        productCode: found.productCode,
        category: found.category,
        group: '4',
        metaData: found.metaData,
      })
    }
  }
  const orchMatch = /^\/jderest\/(?:v3\/)?orchestrator\/([^/]+)$/.exec(pathname)
  if (orchMatch !== null && method === 'POST') {
    const found = findStudioOrchFixture(decodeURIComponent(orchMatch[1] ?? ''))
    if (found !== undefined) {
      return {
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(found.liveResponse),
        provenanceId: 'demo.query.customer-lookup',
      }
    }
  }
  return undefined
}

function routeStudioOrchExtras(method: string, pathname: string): RouteReply | undefined {
  if (method === 'GET' && pathname === '/jderest/v3/open-api-catalog3') {
    return studioJson({ paths: {} })
  }
  const exact = STUDIO_EXACT_ROUTES[pathname]
  if (exact !== undefined) {
    return exact()
  }
  return routeStudioUdoPattern(pathname) ?? routeStudioSingleOrch(method, pathname)
}

function appendStudioDiscoverEntries(reply: RouteReply): RouteReply {
  if (typeof reply.body !== 'string') {
    return reply
  }
  try {
    const parsed = JSON.parse(reply.body) as { orchestrations?: Record<string, unknown>[] }
    if (!Array.isArray(parsed.orchestrations)) {
      return reply
    }
    const extra = STUDIO_ORCH_FIXTURES.map((fixture) => ({
      name: fixture.name,
      omwObjectName: fixture.omwObjectName,
      description: fixture.description,
      inputFormat: 'JDE Standard',
      inputs: [],
    }))
    return {
      ...reply,
      body: JSON.stringify({ ...parsed, orchestrations: [...parsed.orchestrations, ...extra] }),
    }
  } catch {
    return reply
  }
}

function executeGetRoute(
  runtime: WorldRuntime,
  url: URL,
  recordCommit: (details: WorldCommitDetails) => void,
): RouteReply | undefined {
  const shell = shellRoute(url, runtime)
  if (shell !== undefined) {
    return shell.reply
  }
  const asset = staticRoute(url.pathname, runtime)
  if (asset !== undefined) {
    return asset.reply
  }
  if (url.pathname === '/jderest/discover') {
    const discovered = routeAis({
      method: 'POST',
      pathname: url.pathname,
      parsedBody: {},
      state: runtime.state,
      recordCommit,
    })
    return discovered === undefined ? undefined : appendStudioDiscoverEntries(discovered)
  }
  if (url.pathname === '/jderest/v2/defaultconfig') {
    return routeAis({
      method: 'POST',
      pathname: url.pathname,
      parsedBody: {},
      state: runtime.state,
      recordCommit,
    })
  }
  return undefined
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
    const getReply = executeGetRoute(runtime, url, input.recordCommit)
    if (getReply !== undefined) {
      return getReply
    }
  }
  if (!url.pathname.startsWith('/jderest/')) {
    return undefined
  }
  const studioReply = routeStudioOrchExtras(method, url.pathname)
  if (studioReply !== undefined) {
    return studioReply
  }
  if (method !== 'POST') {
    return undefined
  }
  if (input.hasInvalidJson) {
    throw new WorldRequestError(
      `AIS request body is not valid JSON: ${input.parseErrorMessage ?? ''}`,
    )
  }
  const aisReply = routeAis({
    method,
    pathname: url.pathname,
    parsedBody: input.parsedBody,
    state: runtime.state,
    recordCommit: input.recordCommit,
    consumeFault: (kind) => consumeArmedFault(runtime, kind, url.pathname) !== undefined,
  })
  return aisReply !== undefined && url.pathname === '/jderest/discover'
    ? appendStudioDiscoverEntries(aisReply)
    : aisReply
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
): WorldFaultSpec | undefined {
  const index = runtime.faults.findIndex(
    (fault) => fault.spec.kind === kind && fault.spec.path === pathname && fault.remaining > 0,
  )
  if (index < 0) {
    return undefined
  }
  const hit = runtime.faults[index]
  if (hit === undefined) {
    return undefined
  }
  if (hit.skipRemaining > 0) {
    hit.skipRemaining -= 1
    return undefined
  }
  hit.remaining -= 1
  if (hit.remaining <= 0) {
    runtime.faults.splice(index, 1)
  }
  return hit.spec
}

function consumeArmedBarrier(
  runtime: WorldRuntime,
  phase: WorldBarrierPhase,
  pathname: string,
): ArmedBarrier | undefined {
  const index = runtime.barriers.findIndex(
    (barrier) => barrier.phase === phase && barrier.path === pathname && barrier.remaining > 0,
  )
  if (index < 0) {
    return undefined
  }
  const hit = runtime.barriers[index]
  if (hit === undefined) {
    return undefined
  }
  if (hit.skipRemaining > 0) {
    hit.skipRemaining -= 1
    return undefined
  }
  hit.remaining -= 1
  if (hit.remaining <= 0) {
    runtime.barriers.splice(index, 1)
  }
  return hit
}

function awaitBarrierRelease(
  runtime: WorldRuntime,
  barrier: ArmedBarrier,
  enteredEvent: WorldWireEvent,
): Promise<WorldBarrierReleaseOptions | undefined> {
  barrier.enteredEvent = enteredEvent
  for (const waiter of barrier.enteredWaiters.splice(0)) {
    clearTimeout(waiter.timer)
    waiter.resolve(enteredEvent)
  }
  if (barrier.released) {
    return Promise.resolve(barrier.releaseOptions)
  }
  runtime.activeBarriers.add(barrier)
  return new Promise((resolveRelease) => {
    barrier.releaseResolvers.push((opts) => {
      runtime.activeBarriers.delete(barrier)
      resolveRelease(opts)
    })
  })
}

function sendDropReply(
  runtime: WorldRuntime,
  response: ServerResponse,
  info: {
    readonly requestId: string
    readonly method: string
    readonly path: string
    readonly provenanceId: RouteReply['provenanceId']
    readonly bodySummary: string
    readonly replySummary: string
  },
): void {
  appendEvent(runtime, {
    kind: 'reply',
    requestId: info.requestId,
    method: info.method,
    path: info.path,
    provenanceId: info.provenanceId,
    bodySummary: info.bodySummary,
    replySummary: info.replySummary,
  })
  response.destroy()
}

function serializeOverrideBody(body: unknown, fallback: string | Uint8Array): string | Uint8Array {
  if (body === undefined) {
    return fallback
  }
  if (typeof body === 'string' || body instanceof Uint8Array) {
    return body
  }
  return JSON.stringify(body)
}

function applyBarrierOverride(
  reply: RouteReply,
  override: WorldBarrierReleaseOptions | undefined,
): RouteReply {
  if (override === undefined || (override.status === undefined && override.body === undefined)) {
    return reply
  }
  return {
    status: override.status ?? reply.status,
    contentType: reply.contentType,
    body: serializeOverrideBody(override.body, reply.body),
    provenanceId: 'fault.barrier-hold',
  }
}

interface RequestMeta {
  readonly requestId: string
  readonly method: string
  readonly path: string
  readonly bodySummary: string
}

async function runPreRouteFaults(
  runtime: WorldRuntime,
  response: ServerResponse,
  meta: RequestMeta,
  acceptEvent: WorldWireEvent,
): Promise<boolean> {
  const preBarrier = consumeArmedBarrier(runtime, 'before-route', meta.path)
  if (preBarrier !== undefined) {
    const override = await awaitBarrierRelease(runtime, preBarrier, acceptEvent)
    if (override?.drop === true) {
      sendDropReply(runtime, response, {
        ...meta,
        provenanceId: 'fault.barrier-hold',
        replySummary: '<dropped at before-route barrier>',
      })
      return true
    }
  }
  if (consumeArmedFault(runtime, 'drop-before-route', meta.path) !== undefined) {
    sendDropReply(runtime, response, {
      ...meta,
      provenanceId: 'fault.drop-before-route',
      replySummary: '<dropped before route>',
    })
    return true
  }
  const statusFault = consumeArmedFault(runtime, 'http-status', meta.path)
  if (statusFault !== undefined && statusFault.kind === 'http-status') {
    const fallback = JSON.stringify({
      status: statusFault.status,
      message: `HTTP ${statusFault.status}`,
    })
    const faultBody = serializeOverrideBody(statusFault.body, fallback)
    appendEvent(runtime, {
      kind: 'reply',
      requestId: meta.requestId,
      method: meta.method,
      path: meta.path,
      provenanceId: 'fault.http-status',
      status: statusFault.status,
      bodySummary: meta.bodySummary,
      replySummary: summarizeReply(faultBody),
    })
    response.writeHead(statusFault.status, {
      'Content-Type': 'application/json',
      Connection: 'close',
    })
    response.end(faultBody)
    return true
  }
  return false
}

async function applyPostRouteBarriers(options: {
  readonly runtime: WorldRuntime
  readonly response: ServerResponse
  readonly meta: RequestMeta
  readonly committed: boolean
  readonly triggerEvent: WorldWireEvent
  readonly initialReply: RouteReply
}): Promise<RouteReply | undefined> {
  const { runtime, response, meta, committed, triggerEvent } = options
  let reply = options.initialReply
  const phases: readonly WorldBarrierPhase[] = committed
    ? ['after-commit', 'before-reply']
    : ['before-reply']
  for (const phase of phases) {
    const barrier = consumeArmedBarrier(runtime, phase, meta.path)
    if (barrier === undefined) {
      continue
    }
    const override = await awaitBarrierRelease(runtime, barrier, triggerEvent)
    if (override?.drop === true) {
      sendDropReply(runtime, response, {
        ...meta,
        provenanceId: 'fault.barrier-hold',
        replySummary: `<dropped at ${phase} barrier>`,
      })
      return undefined
    }
    reply = applyBarrierOverride(reply, override)
  }
  if (committed && consumeArmedFault(runtime, 'drop-reply-after-commit', meta.path) !== undefined) {
    sendDropReply(runtime, response, {
      ...meta,
      provenanceId: 'fault.drop-reply-after-commit',
      replySummary: '<dropped after commit>',
    })
    return undefined
  }
  return reply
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
  const meta: RequestMeta = { requestId, method, path: url.pathname, bodySummary }
  const { parsedBody, hasInvalidJson, parseErrorMessage } = parseRequestBody(rawBody)
  const acceptEvent = appendEvent(runtime, {
    kind: 'accept',
    requestId,
    method,
    path: url.pathname,
    bodySummary,
    ...(parsedBody !== undefined ? { body: parsedBody } : {}),
  })
  if (await runPreRouteFaults(runtime, response, meta, acceptEvent)) {
    return
  }
  let initialReply: RouteReply
  let committed = false
  let lastCommitEvent: WorldWireEvent | undefined
  try {
    const recordCommit = (details: WorldCommitDetails): void => {
      committed = true
      lastCommitEvent = appendEvent(runtime, {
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
      initialReply = violationReply(violation.message)
    } else {
      initialReply = known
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
    initialReply = violationReply(violation.message)
  }
  const reply = await applyPostRouteBarriers({
    runtime,
    response,
    meta,
    committed,
    triggerEvent: lastCommitEvent ?? acceptEvent,
    initialReply,
  })
  if (reply === undefined) {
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
    barriers: [],
    activeBarriers: new Set(),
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
      const skipRemaining = Math.max(0, fault.skipCount ?? 0)
      runtime.faults.push({ spec: fault, skipRemaining, remaining })
    },
    armBarrier(spec: WorldBarrierSpec): WorldBarrierHandle {
      const barrier: ArmedBarrier = {
        path: spec.path,
        phase: spec.phase,
        skipRemaining: Math.max(0, spec.skipCount ?? 0),
        remaining: Math.max(1, spec.times ?? 1),
        enteredEvent: undefined,
        enteredWaiters: [],
        released: false,
        releaseOptions: undefined,
        releaseResolvers: [],
      }
      runtime.barriers.push(barrier)
      return {
        waitEntered(timeoutMs = 15_000): Promise<WorldWireEvent> {
          if (barrier.enteredEvent !== undefined) {
            return Promise.resolve(barrier.enteredEvent)
          }
          if (runtime.closed) {
            return Promise.reject(
              new Error(`World is closed; barrier for ${spec.path} never entered.`),
            )
          }
          return new Promise<WorldWireEvent>((resolveEntered, rejectEntered) => {
            const entry = {
              resolve: resolveEntered,
              reject: rejectEntered,
              timer: setTimeout(() => {
                const idx = barrier.enteredWaiters.indexOf(entry)
                if (idx >= 0) {
                  barrier.enteredWaiters.splice(idx, 1)
                }
                rejectEntered(
                  new Error(
                    `Timed out after ${timeoutMs}ms waiting for barrier (${spec.phase} ${spec.path}).`,
                  ),
                )
              }, timeoutMs),
            }
            barrier.enteredWaiters.push(entry)
          })
        },
        release(releaseOptions?: WorldBarrierReleaseOptions): void {
          if (barrier.released) {
            return
          }
          barrier.released = true
          barrier.releaseOptions = releaseOptions
          for (const resolveRelease of barrier.releaseResolvers.splice(0)) {
            resolveRelease(releaseOptions)
          }
        },
      }
    },
    clearFaults(): void {
      runtime.faults.length = 0
      for (const barrier of [...runtime.barriers.splice(0), ...runtime.activeBarriers]) {
        if (!barrier.released) {
          barrier.released = true
          barrier.releaseOptions = { drop: true }
          for (const resolveRelease of barrier.releaseResolvers.splice(0)) {
            resolveRelease({ drop: true })
          }
        }
      }
      runtime.activeBarriers.clear()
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
      for (const barrier of [...runtime.barriers.splice(0), ...runtime.activeBarriers]) {
        for (const waiter of barrier.enteredWaiters.splice(0)) {
          clearTimeout(waiter.timer)
          waiter.reject(new Error(`World closed while waiting for barrier ${barrier.path}.`))
        }
        if (!barrier.released) {
          barrier.released = true
          barrier.releaseOptions = { drop: true }
          for (const resolveRelease of barrier.releaseResolvers.splice(0)) {
            resolveRelease({ drop: true })
          }
        }
      }
      runtime.activeBarriers.clear()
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
