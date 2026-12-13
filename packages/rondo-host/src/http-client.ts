import { extractAisErrorMessage, mapAisServiceUrl } from './ais-wire.ts'
import {
  CAPABILITIES_SERVICE,
  DISCOVER_SERVICE,
  parseCapabilitiesResponse,
  parseDiscoverResponse,
  SERVICE_VERSION_2,
} from './discover.ts'
import {
  DEFAULT_TIMEOUT_MS,
  OutcomeUnknownError,
  outcomeUnknown,
  parseResponse,
  RESPONSE_CHARS_MAX,
  withTimeout,
  type AISBinaryDownloadResult,
  type AISBinaryUploadPart,
  type AISServiceOptions,
  type OrchestrationClient,
} from './orchestration.ts'

// Development transport: routes orchestrations to `<baseUrl>/<orchestration>` and AIS v2/v3
// servlets to `<baseUrl>/__jderest/<service>`. In dev the base URL is a same-origin Vite proxy
// path, and the proxy adds AIS credentials server-side.

/** Enough of an AIS error page to diagnose it during development. */
const ERROR_BODY_CHARS_MAX = 2_000
const BINARY_BYTES_MAX = 25 * 1024 * 1024
const ENDPOINT_NOT_DEFINED_RE = /^Endpoint not defined:/i

/** Reads a body up to a limit, stopping the download there rather than buffering all of it. */
async function readText(response: Response, charsMax: number) {
  const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader()
  let text = ''
  while (reader !== undefined && text.length <= charsMax) {
    const { done, value } = await reader.read()
    if (done) {
      return { text, complete: true }
    }
    text += value
  }
  await reader?.cancel()
  return { text: text.slice(0, charsMax), complete: reader === undefined }
}

/** A successful status with an unreadable body may still have done the work. */
async function readBody(response: Response, label: string): Promise<unknown> {
  try {
    const { text, complete } = await readText(response, RESPONSE_CHARS_MAX)
    if (!complete) {
      throw new Error('The response is too large to read')
    }
    return parseResponse(text)
  } catch (error: unknown) {
    throw outcomeUnknown(`Unreadable response from ${label}.`, error)
  }
}

function parseFilenameHeader(contentDisposition: string | null): string {
  if (!contentDisposition) {
    return 'download'
  }
  const match = /filename\*?=(?:UTF-8''|"?)([^";\r\n"]+)/i.exec(contentDisposition)
  if (!match?.[1]) {
    return 'download'
  }
  try {
    return decodeURIComponent(match[1].trim())
  } catch {
    return match[1].trim()
  }
}

async function readBinaryBody(response: Response, label: string): Promise<AISBinaryDownloadResult> {
  try {
    const buf = await response.arrayBuffer()
    if (buf.byteLength > BINARY_BYTES_MAX) {
      throw new Error('Binary response exceeded size limit.')
    }
    const mimeType =
      response.headers.get('content-type')?.split(';', 1)[0]?.trim() || 'application/octet-stream'
    return {
      bytes: new Uint8Array(buf),
      mimeType,
      fileName: parseFilenameHeader(response.headers.get('content-disposition')),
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

const HTTP_SCHEME = /^https?:\/\//i

function resolveBrowserOrigin(): string | undefined {
  if (
    typeof window !== 'undefined' &&
    typeof window.location?.href === 'string' &&
    window.location.href !== ''
  ) {
    return window.location.href
  }
  if (typeof globalThis.location?.href === 'string' && globalThis.location.href !== '') {
    return globalThis.location.href
  }
  return undefined
}

function resolveTargetUrl(target: string, base: string): URL {
  if (HTTP_SCHEME.test(target)) {
    return new URL(target)
  }
  const origin = resolveBrowserOrigin()
  if (origin === undefined) {
    throw new Error(
      `Relative AIS base URL "${base}" requires a browser origin or an absolute http(s) URL.`,
    )
  }
  return new URL(target, origin)
}

/** One encoded path segment, so a catalog value can't point this anywhere but the endpoint. */
function endpoint(base: string, orchestration: string): URL {
  if (orchestration === '.' || orchestration === '..') {
    throw new Error(`Invalid orchestration name: ${orchestration}`)
  }
  return resolveTargetUrl(`${base}${encodeURIComponent(orchestration)}`, base)
}

/** Maps an AIS servlet path (e.g. `/dataservice.ais`) onto `<base>__jderest/<path>`. */
function serviceEndpoint(base: string, service: string, options?: AISServiceOptions): URL {
  const mapped = new URL(mapAisServiceUrl('https://ais-proxy.local', service, options))
  const relative = mapped.pathname.replace(/^\/jderest\//, '')
  return resolveTargetUrl(`${base}__jderest/${relative}`, base)
}

function appendQueryParams(url: URL, payload: unknown): URL {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    return url
  }
  const copy = new URL(url.href)
  for (const [key, value] of Object.entries(payload as Record<string, unknown>)) {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      copy.searchParams.set(key, String(value))
    }
  }
  return copy
}

function buildMultipartBody(
  payload: unknown,
  payloadField: string,
  files: readonly AISBinaryUploadPart[],
): FormData {
  const form = new FormData()
  form.append(payloadField, JSON.stringify(payload ?? {}))
  for (const part of files) {
    const copy = new Uint8Array(part.bytes.byteLength)
    copy.set(part.bytes)
    form.append(part.fieldName ?? 'file', new Blob([copy], { type: part.mimeType }), part.fileName)
  }
  return form
}

/** A dropped connection says nothing about whether the request arrived. */
async function sendRequest(
  url: URL,
  method: 'GET' | 'POST',
  payload: unknown,
  signal: AbortSignal,
  label: string,
  options?: AISServiceOptions,
) {
  const hasFiles = options?.files !== undefined && options.files.length > 0
  const targetUrl = method === 'GET' ? appendQueryParams(url, payload) : url
  let init: RequestInit
  if (hasFiles && options?.files !== undefined) {
    init = {
      method: 'POST',
      body: buildMultipartBody(payload, options.payloadField ?? 'input', options.files),
      signal,
    }
  } else if (method === 'GET') {
    init = { method: 'GET', signal }
  } else {
    init = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    }
  }
  try {
    return await fetch(targetUrl, init)
  } catch (error: unknown) {
    throw outcomeUnknown(`No response from ${label}.`, error)
  }
}

async function throwHttpError(response: Response): Promise<never> {
  const { text: detail } = await readText(response, ERROR_BODY_CHARS_MAX).catch(() => ({
    text: '',
  }))
  const message = extractHttpErrorMessage(response.status, response.statusText, detail)
  // EnterpriseOne returns HTTP 500 with "Endpoint not defined:" before invoking any logic.
  if (response.status === 500 && ENDPOINT_NOT_DEFINED_RE.test(message)) {
    throw new Error(message)
  }
  // Any other gateway or server error can come after the work was done; a 4xx means it was refused.
  throw response.status >= 500 ? new OutcomeUnknownError(message) : new Error(message)
}

async function executeRequest(
  url: URL,
  method: 'GET' | 'POST',
  payload: unknown,
  label: string,
  timeoutMs: number,
  options?: AISServiceOptions,
): Promise<unknown> {
  // One deadline covers the request and reading its body; expiry aborts the fetch.
  const controller = new AbortController()
  const request = (async () => {
    const response = await sendRequest(url, method, payload, controller.signal, label, options)
    if (!response.ok) {
      await throwHttpError(response)
    }
    return options?.responseType === 'binary'
      ? readBinaryBody(response, label)
      : readBody(response, label)
  })()
  try {
    return await withTimeout(request, label, timeoutMs)
  } finally {
    controller.abort()
  }
}

export function createHttpOrchestrationClient(
  baseUrl: string,
  { timeoutMs = DEFAULT_TIMEOUT_MS } = {},
): OrchestrationClient {
  const base = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`
  const callAISService: NonNullable<OrchestrationClient['callAISService']> = async (
    service,
    payload,
    options,
  ) => {
    const url = serviceEndpoint(base, service, options)
    const method = options?.method ?? 'POST'
    return executeRequest(url, method, payload, service, timeoutMs, options)
  }
  return {
    async invoke(orchestration, payload) {
      const url = endpoint(base, orchestration)
      return executeRequest(url, 'POST', payload, orchestration, timeoutMs)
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
