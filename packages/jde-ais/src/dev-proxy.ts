import {
  extractAisErrorMessage,
  mapAisServiceUrl,
  type InputsPayload,
  type NameValue,
} from '@tamesystems/jde-wire'

import {
  CAPABILITIES_SERVICE,
  DISCOVER_SERVICE,
  parseCapabilitiesResponse,
  parseDiscoverResponse,
  SERVICE_VERSION_2,
  type AisCapabilities,
  type DiscoveredInput,
  type DiscoveredInputFormat,
  type DiscoveredOrchestration,
  type DiscoveredOutput,
} from './discover.ts'
import { OutcomeUnknownError, outcomeUnknown } from './errors.ts'
import {
  DEFAULT_TIMEOUT_MS,
  parseResponse,
  RESPONSE_CHARS_MAX,
  withTimeout,
  type AISBinaryDownloadResult,
  type AISBinaryUploadPart,
  type AISServiceOptions,
  type OrchestrationClient,
  type OrchestrationFileOptions,
  type OrchestrationPayload,
} from './orchestration.ts'
import {
  appendQueryParams,
  buildMultipartPayload,
  createAbortController,
  getRuntimeOrigin,
  isPlainRecord,
  isValidHttpUrl,
  parseContentDispositionFilename,
  readBoundedResponseChars,
  resolveFetch,
  type MultipartPartInput,
} from './runtime.ts'
import type {
  AbortSignalLike,
  BinaryFileLike,
  FetchCacheLike,
  FetchCredentialsLike,
  FetchHeadersInitLike,
  FetchInitLike,
  FetchLike,
  FetchResponseLike,
  HeadersLike,
  ReadableStreamLike,
  ReadableStreamReaderLike,
} from './transport-types.ts'

const PROXY_PATH_RE = /^(\/[\w-]+)+$/
const ERROR_BODY_CHARS_MAX = 2_000
const BINARY_BYTES_MAX = 25 * 1024 * 1024
const ENDPOINT_NOT_DEFINED_RE = /^Endpoint not defined:/i
const HTTP_SCHEME_RE = /^https?:\/\//i

/**
 * Key-value map of environment variables parsed by dev-proxy configuration helpers.
 *
 * @public
 */
export type Environment = Readonly<Record<string, string | undefined>>

/**
 * Validated server-side dev proxy configuration returned by `parseDevProxy`.
 *
 * @public
 */
export interface DevProxy {
  readonly path: string
  readonly target: string
  readonly insecureTls: boolean
  readonly auth: string | undefined
}

/**
 * Options for `createHttpOrchestrationClient`.
 *
 * @public
 */
export interface HttpOrchestrationClientOptions {
  readonly timeoutMs?: number | undefined
  readonly fetch?: FetchLike | undefined
  /** Optional origin used to resolve relative `baseUrl` paths in non-browser runtimes. */
  readonly baseOrigin?: string | undefined
}

/**
 * Reads and trims an environment variable, returning `undefined` when unset or blank.
 *
 * @public
 */
export function readSetting(environment: Environment, name: string): string | undefined {
  const text = environment[name]?.trim()
  return text === '' ? undefined : text
}

/**
 * Validates an optional HTTP/HTTPS URL setting from `environment`.
 *
 * @public
 */
export function parseLink(environment: Environment, name: string): string | undefined {
  const text = readSetting(environment, name)
  if (text === undefined) {
    return undefined
  }
  if (!isValidHttpUrl(text)) {
    throw new Error(`${name} must be an http or https URL`)
  }
  return text
}

/**
 * Validates `VITE_AIS_PROXY_PATH` (for example `/ais`, with no trailing slash).
 *
 * @public
 */
export function parseProxyPath(environment: Environment): string | undefined {
  const path = readSetting(environment, 'VITE_AIS_PROXY_PATH')
  if (path !== undefined && !PROXY_PATH_RE.test(path)) {
    throw new Error('VITE_AIS_PROXY_PATH must look like /ais, with no trailing slash')
  }
  return path
}

/**
 * Parses server-side AIS dev-proxy settings (`VITE_AIS_PROXY_PATH`, `AIS_URL`,
 * `AIS_USERNAME`, `AIS_PASSWORD`, `AIS_INSECURE_TLS`).
 *
 * @public
 */
export function parseDevProxy(environment: Environment): DevProxy | undefined {
  const path = parseProxyPath(environment)
  if (path === undefined) {
    return undefined
  }
  const target = parseLink(environment, 'AIS_URL')
  if (target === undefined) {
    throw new Error('VITE_AIS_PROXY_PATH needs AIS_URL, or requests go nowhere')
  }
  const username = readSetting(environment, 'AIS_USERNAME')
  const password = environment['AIS_PASSWORD']
  const hasPassword = password !== undefined && password !== ''
  if (username !== undefined && !hasPassword) {
    throw new Error('AIS_USERNAME needs AIS_PASSWORD')
  }
  if (username === undefined && hasPassword) {
    throw new Error('AIS_PASSWORD needs AIS_USERNAME')
  }
  const tls = readSetting(environment, 'AIS_INSECURE_TLS') ?? 'false'
  if (tls !== 'true' && tls !== 'false') {
    throw new Error('AIS_INSECURE_TLS must be true or false')
  }
  const auth = username === undefined ? undefined : `${username}:${password}`
  return { path, target, insecureTls: tls === 'true', auth }
}

function extractOriginBase(originHref: string): string {
  const match = /^(https?:\/\/[^/\s?#]+)/i.exec(originHref)
  return match?.[1] ?? originHref.replace(/\/+$/, '')
}

function resolveTargetUrl(target: string, base: string, baseOrigin?: string): string {
  if (HTTP_SCHEME_RE.test(target)) {
    return target
  }
  const origin = baseOrigin ?? getRuntimeOrigin()
  if (origin === undefined) {
    throw new Error(
      `Relative AIS base URL "${base}" requires a browser origin or an absolute http(s) URL.`,
    )
  }
  const originBase = extractOriginBase(origin)
  const normalizedTarget = target.startsWith('/') ? target : `/${target}`
  return `${originBase}${normalizedTarget}`
}

function buildOrchestrationUrl(base: string, orchestration: string, baseOrigin?: string): string {
  if (orchestration === '.' || orchestration === '..') {
    throw new Error(`Invalid orchestration name: ${orchestration}`)
  }
  return resolveTargetUrl(`${base}${encodeURIComponent(orchestration)}`, base, baseOrigin)
}

function buildServiceUrl(
  base: string,
  service: string,
  options?: AISServiceOptions,
  baseOrigin?: string,
): string {
  const mapped = mapAisServiceUrl('https://ais-proxy.local', service, options)
  const relative = mapped.replace(/^https:\/\/ais-proxy\.local\/jderest\//, '')
  return resolveTargetUrl(`${base}__jderest/${relative}`, base, baseOrigin)
}

function collectQueryParams(payload: unknown): Record<string, string> {
  const params: Record<string, string> = {}
  if (!isPlainRecord(payload)) {
    return params
  }
  for (const [key, value] of Object.entries(payload)) {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      params[key] = String(value)
    }
  }
  return params
}

async function readJsonBody(response: FetchResponseLike, label: string): Promise<unknown> {
  try {
    const { text, complete } = await readBoundedResponseChars(response, RESPONSE_CHARS_MAX)
    if (!complete) {
      throw new Error('The response is too large to read')
    }
    return parseResponse(text)
  } catch (error: unknown) {
    throw outcomeUnknown(`Unreadable response from ${label}.`, error)
  }
}

async function readBinaryBody(
  response: FetchResponseLike,
  label: string,
): Promise<AISBinaryDownloadResult> {
  try {
    if (typeof response.arrayBuffer !== 'function') {
      throw new Error('Binary response reader unavailable.')
    }
    const buf = await response.arrayBuffer()
    if (buf.byteLength > BINARY_BYTES_MAX) {
      throw new Error('Binary response exceeded size limit.')
    }
    const mimeType =
      response.headers.get('content-type')?.split(';', 1)[0]?.trim() || 'application/octet-stream'
    return {
      bytes: new Uint8Array(buf),
      mimeType,
      fileName: parseContentDispositionFilename(
        response.headers.get('content-disposition'),
        'download',
      ),
    }
  } catch (error: unknown) {
    throw outcomeUnknown(`Unreadable binary response from ${label}.`, error)
  }
}

function extractHttpErrorMessage(status: number, statusText: string, detail: string): string {
  const trimmed = detail.trim()
  if (trimmed.startsWith('{')) {
    try {
      const extracted = extractAisErrorMessage(JSON.parse(trimmed))
      if (extracted !== undefined) {
        return extracted
      }
    } catch {
      // Fall through to raw HTTP status message.
    }
  }
  return `HTTP ${status} ${statusText} ${detail}`.trim()
}

async function throwHttpError(response: FetchResponseLike): Promise<never> {
  const { text: detail } = await readBoundedResponseChars(response, ERROR_BODY_CHARS_MAX).catch(
    () => ({ text: '', complete: false }),
  )
  const message = extractHttpErrorMessage(response.status, response.statusText ?? '', detail)
  if (response.status === 500 && ENDPOINT_NOT_DEFINED_RE.test(message)) {
    throw new Error(message)
  }
  throw response.status >= 500 ? new OutcomeUnknownError(message) : new Error(message)
}

function buildRequestInit(
  method: 'GET' | 'POST',
  payload: unknown,
  signal: AbortSignalLike,
  options?: AISServiceOptions,
): FetchInitLike {
  if (options?.files !== undefined && options.files.length > 0) {
    const parts: MultipartPartInput[] = options.files.map((part) => ({
      fieldName: part.fieldName ?? 'file',
      fileName: part.fileName,
      mimeType: part.mimeType,
      bytes: part.bytes,
    }))
    const built = buildMultipartPayload(
      options.payloadField ?? 'input',
      JSON.stringify(payload ?? {}),
      parts,
    )
    return {
      method: 'POST',
      ...(built.contentType !== undefined
        ? { headers: { 'Content-Type': built.contentType } }
        : {}),
      body: built.body,
      signal,
    }
  }
  if (method === 'GET') {
    return { method: 'GET', signal }
  }
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  }
}

async function executeHttpRequest(
  fetcher: FetchLike,
  url: string,
  method: 'GET' | 'POST',
  payload: unknown,
  label: string,
  timeoutMs: number,
  options?: AISServiceOptions,
): Promise<unknown> {
  const controller = createAbortController()
  const targetUrl = method === 'GET' ? appendQueryParams(url, collectQueryParams(payload)) : url
  const init = buildRequestInit(method, payload, controller.signal, options)
  const request = (async () => {
    options?.beforeSend?.()
    let response: FetchResponseLike
    try {
      response = await fetcher(targetUrl, init)
    } catch (error: unknown) {
      throw outcomeUnknown(`No response from ${label}.`, error)
    }
    if (!response.ok) {
      await throwHttpError(response)
    }
    return options?.responseType === 'binary'
      ? readBinaryBody(response, label)
      : readJsonBody(response, label)
  })()
  try {
    return await withTimeout(request, label, timeoutMs)
  } finally {
    controller.abort()
  }
}

/**
 * Creates a development HTTP proxy `OrchestrationClient` routing orchestrations to
 * `<baseUrl>/<orchestration>` and AIS v2/v3 servlets to `<baseUrl>/__jderest/<service>`.
 *
 * @public
 */
export function createHttpOrchestrationClient(
  baseUrl: string,
  options: HttpOrchestrationClientOptions = {},
): OrchestrationClient {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const fetcher = resolveFetch(options.fetch)
  const base = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`

  const callAISService: NonNullable<OrchestrationClient['callAISService']> = async (
    service,
    payload,
    serviceOptions,
  ) => {
    const url = buildServiceUrl(base, service, serviceOptions, options.baseOrigin)
    const method = serviceOptions?.method ?? 'POST'
    return executeHttpRequest(fetcher, url, method, payload, service, timeoutMs, serviceOptions)
  }

  return {
    supportsDispatchBarrier: true,
    async invoke(orchestration, payload, dispatchOptions) {
      const url = buildOrchestrationUrl(base, orchestration, options.baseOrigin)
      return executeHttpRequest(
        fetcher,
        url,
        'POST',
        payload,
        orchestration,
        timeoutMs,
        dispatchOptions,
      )
    },
    callAISService,
    async discover() {
      const response = await callAISService(DISCOVER_SERVICE, {}, { version: SERVICE_VERSION_2 })
      return parseDiscoverResponse(response)
    },
    async capabilities() {
      const response = await callAISService(
        CAPABILITIES_SERVICE,
        {},
        { version: SERVICE_VERSION_2, method: 'GET' },
      )
      return parseCapabilitiesResponse(response)
    },
  }
}

export type {
  AbortSignalLike,
  AISBinaryUploadPart,
  AisCapabilities,
  AISServiceOptions,
  BinaryFileLike,
  DiscoveredInput,
  DiscoveredInputFormat,
  DiscoveredOrchestration,
  DiscoveredOutput,
  FetchCacheLike,
  FetchCredentialsLike,
  FetchHeadersInitLike,
  FetchInitLike,
  FetchLike,
  FetchResponseLike,
  HeadersLike,
  InputsPayload,
  NameValue,
  OrchestrationClient,
  OrchestrationFileOptions,
  OrchestrationPayload,
  ReadableStreamLike,
  ReadableStreamReaderLike,
}
