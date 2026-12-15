import type {
  AISBinaryUploadPart,
  AisCapabilities,
  AISServiceOptions,
  BinaryFileLike,
  DiscoveredOrchestration,
  FetchHeadersInitLike,
  FetchInitLike,
  FetchLike,
  FetchResponseLike,
  HeadersLike,
  OrchestrationClient,
  OrchestrationFileOptions,
  OrchestrationPayload,
} from '@tamesystems/jde-ais'
import { parseCapabilitiesResponse, parseDiscoverResponse } from '@tamesystems/jde-ais/discover'

/**
 * Single orchestration invocation recorded by `createFakeOrchestrationClient`.
 *
 * @public
 */
export interface RecordedCall {
  readonly orchestration: string
  readonly payload: OrchestrationPayload
}

/**
 * Handler invoked by `createFakeOrchestrationClient` for each orchestration call.
 *
 * @public
 */
export type FakeHandler = (call: RecordedCall) => unknown

/**
 * Single AIS service call recorded by fake clients or fake EnterpriseOne hosts.
 *
 * @public
 */
export interface RecordedServiceCall {
  readonly service: string
  readonly payload: unknown
  readonly version?: string | undefined
  readonly method?: string | undefined
  readonly path?: readonly string[] | null | undefined
}

/**
 * Configuration options for `createFakeOrchestrationClient`.
 *
 * @public
 */
export interface FakeClientOptions {
  readonly discovered?: readonly DiscoveredOrchestration[] | undefined
  readonly capabilities?: AisCapabilities | undefined
  readonly serviceHandler?:
    | ((service: string, payload: unknown, options?: AISServiceOptions) => unknown)
    | undefined
  readonly fileHandler?:
    | ((
        orchestration: string,
        payload: OrchestrationPayload,
        files: readonly (BinaryFileLike | AISBinaryUploadPart)[] | null,
        options?: OrchestrationFileOptions,
      ) => unknown)
    | undefined
}

/**
 * Handle returned by `createFakeOrchestrationClient`.
 *
 * @public
 */
export interface FakeOrchestrationClientHandle {
  readonly client: OrchestrationClient
  readonly calls: RecordedCall[]
  readonly serviceCalls: RecordedServiceCall[]
}

/**
 * Creates a controlled `OrchestrationClient` double that records every orchestration and
 * optional AIS service invocation.
 *
 * @public
 */
export function createFakeOrchestrationClient(
  handler: FakeHandler,
  options: FakeClientOptions = {},
): FakeOrchestrationClientHandle {
  const calls: RecordedCall[] = []
  const serviceCalls: RecordedServiceCall[] = []

  const client: OrchestrationClient = {
    supportsDispatchBarrier: true,
    async invoke(orchestration, payload, dispatchOptions) {
      dispatchOptions?.beforeSend?.()
      const call: RecordedCall = { orchestration, payload }
      calls.push(call)
      return handler(call)
    },
    ...(options.serviceHandler === undefined
      ? {}
      : {
          async callAISService(service, payload, serviceOptions) {
            serviceOptions?.beforeSend?.()
            serviceCalls.push({
              service,
              payload,
              ...(serviceOptions?.version !== undefined ? { version: serviceOptions.version } : {}),
              ...(serviceOptions?.method !== undefined ? { method: serviceOptions.method } : {}),
              ...(serviceOptions?.path !== undefined ? { path: serviceOptions.path } : {}),
            })
            return options.serviceHandler?.(service, payload, serviceOptions)
          },
        }),
    ...(options.discovered === undefined
      ? {}
      : {
          async discover() {
            return [...(options.discovered ?? [])]
          },
        }),
    ...(options.capabilities === undefined
      ? {}
      : {
          async capabilities() {
            return options.capabilities ?? { capabilities: [] }
          },
        }),
    ...(options.fileHandler === undefined
      ? {}
      : {
          async invokeWithFiles(orchestration, payload, files, fileOptions) {
            fileOptions?.beforeSend?.()
            return options.fileHandler?.(orchestration, payload, files, fileOptions)
          },
        }),
  }

  return { client, calls, serviceCalls }
}

/**
 * Optional metadata included when building a synthetic AIS browse response via `browseResponse`.
 *
 * @public
 */
export interface BrowseResponseOptions {
  readonly serviceIndex?: number | undefined
  readonly summaryRecords?: number | undefined
  readonly moreRecords?: boolean | undefined
}

/**
 * Builds an AIS data-browse envelope holding `rowset` under `ServiceRequest<n>.<form>.data.gridData`.
 *
 * @public
 */
export function browseResponse(
  form: string,
  rowset: readonly unknown[],
  options: BrowseResponseOptions = {},
): Readonly<Record<string, unknown>> {
  const serviceKey = `ServiceRequest${options.serviceIndex ?? 1}`
  const summary: Record<string, unknown> = {}
  if (options.summaryRecords !== undefined) {
    summary['records'] = options.summaryRecords
  }
  if (options.moreRecords !== undefined) {
    summary['moreRecords'] = options.moreRecords
  }
  const hasSummary = Object.keys(summary).length > 0
  const gridData: Record<string, unknown> = {
    rowset: [...rowset],
    ...(hasSummary ? { summary } : {}),
  }
  return { [serviceKey]: { [form]: { data: { gridData } } } }
}

/**
 * Callback invoked by a fake EnterpriseOne `AISProxy` to deliver a reply.
 *
 * @public
 */
export type HostCallback = (response: unknown) => void

/**
 * Recorded interactive E1 application launch (`top.runE1App`).
 *
 * @public
 */
export interface RecordedAppLaunch {
  readonly appId: string
  readonly formId: string
  readonly version: string
  readonly menuSysCode: string
  readonly taskName: string
  readonly formDSTmpl: string
  readonly formDSData: string
  readonly mode: number | undefined
}

/**
 * Recorded batch report (UBE) launch (`top.runE1UBE`).
 *
 * @public
 */
export interface RecordedUbeLaunch {
  readonly ubeId: string
  readonly launchAction: string
  readonly version: string
  readonly promptPO: string
}

/**
 * Recorded Classic Page navigation launch (`top.launchE1Page`).
 *
 * @public
 */
export interface RecordedPageLaunch {
  readonly pageKey: string
  readonly pageNav: string
}

/**
 * Configuration options for `createFakeHost`.
 *
 * @public
 */
export interface FakeHostOptions {
  readonly userId?: string | undefined
  readonly userName?: string | undefined
  readonly environment?: string | undefined
  readonly role?: string | undefined
  readonly userInfo?: Readonly<Record<string, unknown>> | undefined
  readonly respond?:
    | ((callback: HostCallback, orchestration: string, payload: unknown) => void)
    | undefined
  readonly respondService?:
    | ((
        callback: HostCallback,
        service: string,
        payload: unknown,
        version?: string,
        method?: string,
        path?: readonly string[] | null,
      ) => void)
    | undefined
  readonly respondFiles?:
    | ((
        callback: HostCallback,
        orchestration: string,
        payload: unknown,
        files: readonly BinaryFileLike[] | null,
        isDownload: boolean,
      ) => void)
    | undefined
  readonly enableRunE1App?: boolean | undefined
  readonly enableRunE1UBE?: boolean | undefined
  readonly enableLaunchE1Page?: boolean | undefined
  readonly enableFastPath?: boolean | undefined
}

/**
 * Structural `top.AISProxy` double matching live EnterpriseOne JAS Tools 9.2.26.2.
 *
 * @public
 */
export interface FakeAisProxy {
  callOrchestration(
    orchestration: string,
    input: unknown,
    callback: HostCallback,
    version?: string,
  ): void
  callService?:
    | ((
        input: unknown,
        service: string,
        callback: HostCallback,
        version?: string,
        method?: string,
        path?: readonly string[] | null,
      ) => void)
    | undefined
  callOrchestrationHandleFiles?:
    | ((
        input: unknown,
        filesIn: readonly BinaryFileLike[] | null,
        isDownload: boolean,
        orchestration: string,
        callback: HostCallback,
      ) => void)
    | undefined
}

/**
 * Structural EnterpriseOne top window double compatible with `@tamesystems/jde-jas` without
 * requiring DOM `Window` globals.
 *
 * @public
 */
export interface FakeHostWindow {
  readonly AISProxy: FakeAisProxy
  getUserId(): unknown
  getUserName?: (() => unknown) | undefined
  getEnvironment?: (() => unknown) | undefined
  getRole?: (() => unknown) | undefined
  getUserInfo?: (() => Readonly<Record<string, unknown>>) | undefined
  runE1App?:
    | ((
        appId: string,
        formId: string,
        version: string,
        menuSysCode: string,
        taskName: string,
        formDSTmpl: string,
        formDSData: string,
        mode?: number,
      ) => void)
    | undefined
  runE1UBE?:
    | ((ubeId: string, launchAction: string, version: string, promptPO: string) => void)
    | undefined
  launchE1Page?: ((pageKey: string, pageNav: string) => void) | undefined
  doFastPath?: ((command: string) => void) | undefined
}

/**
 * Structural embedded page window exposing `top` pointing at a `FakeHostWindow`.
 *
 * @public
 */
export interface FakeEmbeddedWindow {
  readonly top: FakeHostWindow
}

/**
 * Wraps a `FakeHostWindow` as an embedded page window (`{ top }`) suitable for injecting into
 * `@tamesystems/jde-jas` `findHost` / `connectHost` without patching globals.
 *
 * @public
 */
export function embeddedHostWindow(top: FakeHostWindow): FakeEmbeddedWindow {
  return { top }
}

/**
 * Complete test handle returned by `createFakeHost`, pairing a `jde-jas`-compatible `hostWindow`
 * and an `OrchestrationClient` backed by the same `AISProxy`.
 *
 * @public
 */
export interface FakeHostHandle {
  readonly host: FakeHostWindow
  readonly hostWindow: FakeEmbeddedWindow
  readonly client: OrchestrationClient
  readonly calls: unknown[][]
  readonly serviceCalls: RecordedServiceCall[]
  readonly appLaunches: RecordedAppLaunch[]
  readonly ubeLaunches: RecordedUbeLaunch[]
  readonly pageLaunches: RecordedPageLaunch[]
  readonly fastPathCalls: string[]
  readonly parseDiscoverResponse: (response: unknown) => DiscoveredOrchestration[]
  readonly parseCapabilitiesResponse: (response: unknown) => AisCapabilities
}

function buildFakeProxy(
  options: FakeHostOptions,
  calls: unknown[][],
  serviceCalls: RecordedServiceCall[],
): FakeAisProxy {
  const respond = options.respond ?? ((callback: HostCallback) => callback({}))
  const proxy: FakeAisProxy = {
    callOrchestration(
      orchestration: string,
      input: unknown,
      callback: HostCallback,
      version?: string,
    ) {
      const recorded: unknown[] =
        version === undefined ? [orchestration, input] : [orchestration, input, version]
      calls.push(recorded)
      respond(callback, orchestration, input)
    },
  }
  if (options.respondService !== undefined) {
    const respondService = options.respondService
    proxy.callService = (input, service, callback, version, method, path) => {
      serviceCalls.push({ service, payload: input, version, method, path })
      respondService(callback, service, input, version, method, path)
    }
  }
  if (options.respondFiles !== undefined) {
    const respondFiles = options.respondFiles
    proxy.callOrchestrationHandleFiles = (input, files, isDownload, orchestration, callback) => {
      respondFiles(callback, orchestration, input, files, isDownload)
    }
  }
  return proxy
}

function buildFakeLaunchers(
  options: FakeHostOptions,
  appLaunches: RecordedAppLaunch[],
  ubeLaunches: RecordedUbeLaunch[],
  pageLaunches: RecordedPageLaunch[],
  fastPathCalls: string[],
): Pick<FakeHostWindow, 'runE1App' | 'runE1UBE' | 'launchE1Page' | 'doFastPath'> {
  return {
    ...(options.enableRunE1App === true
      ? {
          runE1App(
            appId: string,
            formId: string,
            version: string,
            menuSysCode: string,
            taskName: string,
            formDSTmpl: string,
            formDSData: string,
            mode?: number,
          ) {
            appLaunches.push({
              appId,
              formId,
              version,
              menuSysCode,
              taskName,
              formDSTmpl,
              formDSData,
              mode,
            })
          },
        }
      : {}),
    ...(options.enableRunE1UBE === true
      ? {
          runE1UBE(ubeId: string, launchAction: string, version: string, promptPO: string) {
            ubeLaunches.push({ ubeId, launchAction, version, promptPO })
          },
        }
      : {}),
    ...(options.enableLaunchE1Page === true
      ? {
          launchE1Page(pageKey: string, pageNav: string) {
            pageLaunches.push({ pageKey, pageNav })
          },
        }
      : {}),
    ...(options.enableFastPath === true
      ? {
          doFastPath(command: string) {
            fastPathCalls.push(command)
          },
        }
      : {}),
  }
}

function toBinaryFileLike(part: BinaryFileLike | AISBinaryUploadPart): BinaryFileLike {
  if ('name' in part) {
    return part
  }
  return {
    name: part.fileName,
    type: part.mimeType,
    size: part.bytes.byteLength,
    bytes: part.bytes,
  }
}

function createHostBackedClient(proxy: FakeAisProxy): OrchestrationClient {
  return {
    supportsDispatchBarrier: true,
    invoke(orchestration, payload, dispatchOptions) {
      dispatchOptions?.beforeSend?.()
      return new Promise<unknown>((resolve) => {
        proxy.callOrchestration(orchestration, payload, resolve)
      })
    },
    ...(proxy.callService === undefined
      ? {}
      : {
          callAISService(service, payload, serviceOptions) {
            serviceOptions?.beforeSend?.()
            const callService = proxy.callService
            return new Promise<unknown>((resolve) => {
              callService?.(
                payload,
                service,
                resolve,
                serviceOptions?.version,
                serviceOptions?.method,
                serviceOptions?.path,
              )
            })
          },
        }),
    ...(proxy.callOrchestrationHandleFiles === undefined
      ? {}
      : {
          invokeWithFiles(orchestration, payload, files, fileOptions) {
            const handleFiles = proxy.callOrchestrationHandleFiles
            const mappedFiles = files === null ? null : files.map(toBinaryFileLike)
            fileOptions?.beforeSend?.()
            return new Promise<unknown>((resolve) => {
              handleFiles?.(
                payload,
                mappedFiles,
                fileOptions?.isDownload === true,
                orchestration,
                resolve,
              )
            })
          },
        }),
  }
}

/**
 * Creates a fake EnterpriseOne JAS top window (`top.AISProxy` + identity getters + optional
 * shell launchers), an embedded `hostWindow` (`{ top: host }`) compatible with `@tamesystems/jde-jas`,
 * and an `OrchestrationClient` backed by the same proxy.
 *
 * @public
 */
export function createFakeHost(options: FakeHostOptions = {}): FakeHostHandle {
  const userId = options.userId ?? 'DEMO_USER'
  const userName = options.userName ?? 'Demo Operator'
  const environment = options.environment ?? 'JDV920'
  const role = options.role ?? '*ALL'
  const calls: unknown[][] = []
  const serviceCalls: RecordedServiceCall[] = []
  const appLaunches: RecordedAppLaunch[] = []
  const ubeLaunches: RecordedUbeLaunch[] = []
  const pageLaunches: RecordedPageLaunch[] = []
  const fastPathCalls: string[] = []

  const proxy = buildFakeProxy(options, calls, serviceCalls)
  const host: FakeHostWindow = {
    AISProxy: proxy,
    getUserId: () => userId,
    getUserName: () => userName,
    getEnvironment: () => environment,
    getRole: () => role,
    ...(options.userInfo === undefined ? {} : { getUserInfo: () => ({ ...options.userInfo }) }),
    ...buildFakeLaunchers(options, appLaunches, ubeLaunches, pageLaunches, fastPathCalls),
  }

  return {
    host,
    hostWindow: embeddedHostWindow(host),
    client: createHostBackedClient(proxy),
    calls,
    serviceCalls,
    appLaunches,
    ubeLaunches,
    pageLaunches,
    fastPathCalls,
    parseDiscoverResponse,
    parseCapabilitiesResponse,
  }
}

/**
 * Recorded HTTP request passed to a `MockFetchHandler`.
 *
 * @public
 */
export interface MockFetchRequest {
  readonly url: string
  readonly method: string
  readonly headers: Readonly<Record<string, string>>
  readonly body: unknown
  readonly rawBody: string | undefined
}

/**
 * Declarative HTTP response returned by a `MockFetchHandler`.
 *
 * @public
 */
export interface MockFetchResponseSpec {
  readonly status?: number | undefined
  readonly statusText?: string | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly body?: unknown
}

/**
 * Handler invoked by `createMockFetch` for each HTTP request.
 *
 * @public
 */
export type MockFetchHandler = (
  request: MockFetchRequest,
) => MockFetchResponseSpec | Promise<MockFetchResponseSpec>

/**
 * Handle returned by `createMockFetch` pairing a DOM-free `FetchLike` implementation with
 * the recorded request log.
 *
 * @public
 */
export interface MockFetchHandle {
  readonly fetch: FetchLike
  readonly requests: MockFetchRequest[]
}

function normalizeHeaders(input: FetchHeadersInitLike | undefined): Record<string, string> {
  const result: Record<string, string> = {}
  if (input === undefined) {
    return result
  }
  if (Array.isArray(input)) {
    for (const pair of input as readonly (readonly string[])[]) {
      const key = pair[0]
      const val = pair[1]
      if (typeof key === 'string' && typeof val === 'string') {
        result[key.toLowerCase()] = val
      }
    }
    return result
  }
  if (typeof (input as HeadersLike).get === 'function') {
    const known = ['content-type', 'authorization', 'accept']
    for (const key of known) {
      const val = (input as HeadersLike).get(key)
      if (val !== null) {
        result[key] = val
      }
    }
    return result
  }
  for (const [key, val] of Object.entries(input as Readonly<Record<string, string>>)) {
    result[key.toLowerCase()] = val
  }
  return result
}

function parseMockBody(body: unknown): {
  readonly body: unknown
  readonly rawBody: string | undefined
} {
  if (typeof body !== 'string') {
    return { body, rawBody: undefined }
  }
  try {
    return { body: JSON.parse(body) as unknown, rawBody: body }
  } catch {
    return { body, rawBody: body }
  }
}

function pushCodePoint(bytes: number[], cp: number): void {
  if (cp < 0x80) {
    bytes.push(cp)
  } else if (cp < 0x800) {
    bytes.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f))
  } else if (cp < 0x10000) {
    bytes.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f))
  } else {
    bytes.push(
      0xf0 | (cp >> 18),
      0x80 | ((cp >> 12) & 0x3f),
      0x80 | ((cp >> 6) & 0x3f),
      0x80 | (cp & 0x3f),
    )
  }
}

function encodeUtf8(text: string): Uint8Array {
  const bytes: number[] = []
  for (const ch of text) {
    const cp = ch.codePointAt(0)
    if (cp !== undefined) {
      pushCodePoint(bytes, cp)
    }
  }
  return new Uint8Array(bytes)
}

function createHeadersLike(headers: Readonly<Record<string, string>>): HeadersLike {
  const lower = new Map<string, string>()
  for (const [key, value] of Object.entries(headers)) {
    lower.set(key.toLowerCase(), value)
  }
  return {
    get(name: string): string | null {
      return lower.get(name.toLowerCase()) ?? null
    },
  }
}

function toResponseText(body: unknown): string {
  if (body === undefined) {
    return ''
  }
  if (typeof body === 'string') {
    return body
  }
  return JSON.stringify(body)
}

function buildMockResponse(spec: MockFetchResponseSpec): FetchResponseLike {
  const status = spec.status ?? 200
  const text = toResponseText(spec.body)
  const headers = createHeadersLike({
    'content-type': 'application/json',
    ...spec.headers,
  })
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: spec.statusText ?? (status >= 200 && status < 300 ? 'OK' : 'Error'),
    headers,
    async text() {
      return text
    },
    async arrayBuffer(): Promise<ArrayBuffer> {
      const bytes = encodeUtf8(text)
      const buffer = new ArrayBuffer(bytes.byteLength)
      new Uint8Array(buffer).set(bytes)
      return buffer
    },
  }
}

/**
 * Creates a DOM-free `FetchLike` test double compatible with `@tamesystems/jde-ais` transports
 * that records every request and builds spec-compliant responses.
 *
 * @public
 */
export function createMockFetch(handler: MockFetchHandler): MockFetchHandle {
  const requests: MockFetchRequest[] = []
  const mockFetch: FetchLike = async (input: string, init?: FetchInitLike) => {
    const parsed = parseMockBody(init?.body)
    const request: MockFetchRequest = {
      url: input,
      method: (init?.method ?? 'GET').toUpperCase(),
      headers: normalizeHeaders(init?.headers),
      body: parsed.body,
      rawBody: parsed.rawBody,
    }
    requests.push(request)
    const spec = await handler(request)
    return buildMockResponse(spec)
  }
  return { fetch: mockFetch, requests }
}
