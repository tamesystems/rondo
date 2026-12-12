import { AisAuthError, AisSessionExpiredError, type AisTokenSession } from './ais-auth.ts'
import {
  buildAisOrchestrationUrl,
  isInvalidAisTokenReply,
  mapAisServiceUrl,
  parseAisEndpoint,
  type AisOrchestrationVersion,
  type ParseAisEndpointOptions,
} from './ais-wire.ts'
import {
  CAPABILITIES_SERVICE,
  DISCOVER_SERVICE,
  SERVICE_VERSION_2,
  parseCapabilitiesResponse,
  parseDiscoverResponse,
} from './discover.ts'
import {
  DEFAULT_TIMEOUT_MS,
  OutcomeUnknownError,
  RESPONSE_CHARS_MAX,
  outcomeUnknown,
  parseResponse,
  withTimeout,
  type AISBinaryDownloadResult,
  type AISBinaryUploadPart,
  type AISServiceOptions,
  type EnterpriseOne,
  type EnterpriseUser,
  type OrchestrationClient,
  type OrchestrationFileOptions,
  type OrchestrationPayload,
} from './orchestration.ts'

// Direct JD Edwards AIS REST transport for standalone non-JAS targets (Android rugged handhelds,
// Node CLI, desktop). Implements the full `OrchestrationClient` contract over `/jderest/v2/*` and
// `/jderest/v3/orchestrator/*` with either AIS token auth or OAuth 2.0 / OIDC Bearer JWTs.

const ERROR_BODY_CHARS_MAX = 2_000
const BINARY_BYTES_MAX = 25 * 1024 * 1024

export type AisRestAuth =
  | {
      readonly mode: 'token'
      readonly session: AisTokenSession
    }
  | {
      readonly mode: 'bearer'
      readonly getAccessToken: () => string | Promise<string>
      readonly user: EnterpriseUser
      readonly deviceName?: string | undefined
      readonly environment?: string | undefined
      readonly role?: string | undefined
    }

export interface AisRestClientOptions extends ParseAisEndpointOptions {
  /** Base AIS server URL (`https://ais.example.com` or `https://ais.example.com/jderest`). Defaults to `auth.session.endpoint` in token mode. */
  readonly baseUrl?: string | undefined
  readonly auth: AisRestAuth
  readonly orchestrationVersion?: AisOrchestrationVersion | undefined
  readonly timeoutMs?: number | undefined
  readonly fetch?: typeof globalThis.fetch | undefined
  /** Invoked whenever AIS rejects the session (HTTP 444 or expired token envelope) so the host can prompt re-auth. */
  readonly onSessionExpired?: ((error: AisSessionExpiredError) => void) | undefined
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

async function readBoundedChars(
  response: Response,
  charsMax: number,
): Promise<{ text: string; complete: boolean }> {
  const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader()
  if (reader === undefined) {
    const text = await response.text()
    return { text: text.slice(0, charsMax), complete: text.length <= charsMax }
  }
  let text = ''
  try {
    while (text.length <= charsMax) {
      const { done, value } = await reader.read()
      if (done) {
        return { text, complete: true }
      }
      text += value
    }
    await reader.cancel().catch(() => undefined)
    return { text: text.slice(0, charsMax), complete: false }
  } finally {
    reader.releaseLock()
  }
}

async function resolveBearerHeader(
  auth: Extract<AisRestAuth, { mode: 'bearer' }>,
): Promise<string> {
  let token: string
  try {
    token = (await auth.getAccessToken()).trim()
  } catch (cause: unknown) {
    throw new AisAuthError('expired', 'Could not obtain an OAuth access token for EnterpriseOne.', {
      dispatch: 'not-sent',
      cause,
    })
  }
  if (token === '') {
    throw new AisAuthError('expired', 'OAuth access token for EnterpriseOne is empty.', {
      dispatch: 'not-sent',
    })
  }
  return `Bearer ${token}`
}

function attachAuthFields(payload: unknown, auth: AisRestAuth): unknown {
  if (!isPlainRecord(payload)) {
    return payload
  }
  if (auth.mode === 'token') {
    return {
      ...payload,
      token: auth.session.token,
      deviceName: auth.session.deviceName,
    }
  }
  return {
    ...payload,
    ...(auth.deviceName ? { deviceName: auth.deviceName } : {}),
    ...(auth.environment ? { environment: auth.environment } : {}),
    ...(auth.role ? { role: auth.role } : {}),
  }
}

function appendQueryParams(url: string, payload: unknown, auth: AisRestAuth): string {
  const parsed = new URL(url)
  if (isPlainRecord(payload)) {
    for (const [key, val] of Object.entries(payload)) {
      if (val !== undefined && val !== null && !parsed.searchParams.has(key)) {
        parsed.searchParams.set(key, typeof val === 'string' ? val : JSON.stringify(val))
      }
    }
  }
  if (auth.mode === 'token') {
    if (!parsed.searchParams.has('token')) {
      parsed.searchParams.set('token', auth.session.token)
    }
    if (!parsed.searchParams.has('deviceName')) {
      parsed.searchParams.set('deviceName', auth.session.deviceName)
    }
  }
  return parsed.href
}

async function readErrorSummary(response: Response): Promise<string> {
  const { text } = await readBoundedChars(response, ERROR_BODY_CHARS_MAX).catch(() => ({
    text: '',
    complete: false,
  }))
  return `HTTP ${response.status} ${response.statusText} ${text}`.trim()
}

function raiseExpired(
  message: string,
  status: number | undefined,
  onExpired?: (error: AisSessionExpiredError) => void,
): never {
  const error = new AisSessionExpiredError(message, status)
  onExpired?.(error)
  throw error
}

async function assertHttpResponseOk(
  response: Response,
  authMode: AisRestAuth['mode'],
  onExpired?: (error: AisSessionExpiredError) => void,
): Promise<void> {
  if (response.status === 444 || (authMode === 'bearer' && response.status === 401)) {
    const detail = await readErrorSummary(response)
    raiseExpired(
      `Your EnterpriseOne session expired (${detail}). Sign in again.`,
      response.status,
      onExpired,
    )
  }
  if (!response.ok) {
    const detail = await readErrorSummary(response)
    // 5xx may have executed on the AIS/EnterpriseOne server; 4xx was refused prior to execution.
    throw response.status >= 500 ? new OutcomeUnknownError(detail) : new Error(detail)
  }
}

async function handleHttpResponse(
  response: Response,
  label: string,
  authMode: AisRestAuth['mode'],
  onExpired?: (error: AisSessionExpiredError) => void,
): Promise<unknown> {
  await assertHttpResponseOk(response, authMode, onExpired)
  let parsed: unknown
  try {
    const { text, complete } = await readBoundedChars(response, RESPONSE_CHARS_MAX)
    if (!complete) {
      throw new Error('The response is too large to read')
    }
    parsed = text.trim() === '' ? {} : parseResponse(text)
  } catch (cause: unknown) {
    throw outcomeUnknown(`Unreadable response from ${label}.`, cause)
  }
  if (isInvalidAisTokenReply(parsed)) {
    raiseExpired(
      'Your EnterpriseOne session token is no longer valid. Sign in again.',
      response.status,
      onExpired,
    )
  }
  return parsed
}

function resolveEndpoint(options: AisRestClientOptions): string {
  const raw =
    options.baseUrl ?? (options.auth.mode === 'token' ? options.auth.session.endpoint : '')
  if (raw.trim() === '') {
    throw new AisAuthError('configuration', 'AIS baseUrl is required for Bearer authentication.', {
      dispatch: 'not-sent',
    })
  }
  return parseAisEndpoint(raw, options)
}

function parseContentDispositionFilename(header: string | null): string {
  if (!header) {
    return 'attachment.bin'
  }
  const utf8Match = /filename\*=UTF-8''([^;\s]+)/i.exec(header)
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1])
    } catch {
      return utf8Match[1]
    }
  }
  const plainMatch = /filename="?([^";\r\n]+)"?/i.exec(header)
  return plainMatch?.[1]?.trim() || 'attachment.bin'
}

async function handleBinaryHttpResponse(
  response: Response,
  label: string,
  authMode: AisRestAuth['mode'],
  onExpired?: (error: AisSessionExpiredError) => void,
): Promise<AISBinaryDownloadResult> {
  await assertHttpResponseOk(response, authMode, onExpired)
  const buf = await response.arrayBuffer()
  if (buf.byteLength > BINARY_BYTES_MAX) {
    throw new Error(`Binary response from ${label} exceeds the 25 MB safety limit.`)
  }
  const mimeType =
    response.headers.get('content-type')?.split(';')[0]?.trim() || 'application/octet-stream'
  const fileName = parseContentDispositionFilename(response.headers.get('content-disposition'))
  return { bytes: new Uint8Array(buf), mimeType, fileName }
}

interface RequestExecutor {
  sendJson(url: string, method: 'GET' | 'POST', payload: unknown, label: string): Promise<unknown>
  sendBinary(
    url: string,
    method: 'GET' | 'POST',
    payload: unknown,
    label: string,
  ): Promise<AISBinaryDownloadResult>
  sendMultipartParts(
    url: string,
    payload: unknown,
    payloadField: string,
    parts: readonly AISBinaryUploadPart[],
    label: string,
  ): Promise<unknown>
  sendFiles(
    url: string,
    payload: OrchestrationPayload,
    files: readonly File[] | null,
    label: string,
  ): Promise<unknown>
}

function createRequestExecutor(
  auth: AisRestAuth,
  fetcher: typeof globalThis.fetch,
  timeoutMs: number,
  onSessionExpired?: (error: AisSessionExpiredError) => void,
): RequestExecutor {
  async function executeRawFetch<T>(
    label: string,
    accept: string,
    buildInit: (
      headers: Record<string, string>,
      signal: AbortSignal,
    ) => { url: string; init: RequestInit },
    parse: (response: Response) => Promise<T>,
  ): Promise<T> {
    const headers: Record<string, string> = { Accept: accept }
    if (auth.mode === 'bearer') {
      headers.Authorization = await resolveBearerHeader(auth)
    }
    const controller = new AbortController()
    const request = (async () => {
      const { url, init } = buildInit(headers, controller.signal)
      let response: Response
      try {
        response = await fetcher(url, init)
      } catch (cause: unknown) {
        throw outcomeUnknown(`No response from ${label}.`, cause)
      }
      return parse(response)
    })()
    try {
      return await withTimeout(request, label, timeoutMs)
    } finally {
      controller.abort()
    }
  }

  function executeFetch(
    label: string,
    buildInit: (
      headers: Record<string, string>,
      signal: AbortSignal,
    ) => { url: string; init: RequestInit },
  ): Promise<unknown> {
    return executeRawFetch(label, 'application/json', buildInit, (response) =>
      handleHttpResponse(response, label, auth.mode, onSessionExpired),
    )
  }

  return {
    sendJson(url, method, payload, label) {
      return executeFetch(label, (headers, signal) => {
        if (method === 'GET') {
          return {
            url: appendQueryParams(url, payload, auth),
            init: { method: 'GET', headers, cache: 'no-store', credentials: 'omit', signal },
          }
        }
        headers['Content-Type'] = 'application/json'
        return {
          url,
          init: {
            method: 'POST',
            headers,
            body: JSON.stringify(attachAuthFields(payload, auth)),
            cache: 'no-store',
            credentials: 'omit',
            signal,
          },
        }
      })
    },

    sendBinary(url, method, payload, label) {
      return executeRawFetch(
        label,
        '*/*',
        (headers, signal) => {
          if (method === 'GET') {
            return {
              url: appendQueryParams(url, payload, auth),
              init: { method: 'GET', headers, cache: 'no-store', credentials: 'omit', signal },
            }
          }
          headers['Content-Type'] = 'application/json'
          return {
            url,
            init: {
              method: 'POST',
              headers,
              body: JSON.stringify(attachAuthFields(payload, auth)),
              cache: 'no-store',
              credentials: 'omit',
              signal,
            },
          }
        },
        (response) => handleBinaryHttpResponse(response, label, auth.mode, onSessionExpired),
      )
    },

    sendMultipartParts(url, payload, payloadField, parts, label) {
      return executeFetch(label, (headers, signal) => {
        const form = new FormData()
        form.append(payloadField, JSON.stringify(attachAuthFields(payload, auth)))
        for (const part of parts) {
          const copy = new Uint8Array(part.bytes.byteLength)
          copy.set(part.bytes)
          const blob = new Blob([copy], { type: part.mimeType })
          form.append(part.fieldName ?? 'file', blob, part.fileName)
        }
        return {
          url,
          init: {
            method: 'POST',
            headers,
            body: form,
            cache: 'no-store',
            credentials: 'omit',
            signal,
          },
        }
      })
    },

    sendFiles(url, payload, files, label) {
      return executeFetch(label, (headers, signal) => {
        const form = new FormData()
        form.append('input', JSON.stringify(attachAuthFields(payload, auth)))
        for (const file of files ?? []) {
          form.append('file', file, file.name)
        }
        return {
          url,
          init: {
            method: 'POST',
            headers,
            body: form,
            cache: 'no-store',
            credentials: 'omit',
            signal,
          },
        }
      })
    },
  }
}

/**
 * Creates a direct JD Edwards AIS REST `OrchestrationClient` supporting all `/jderest/v2/*`
 * servlets and `/jderest/v3/orchestrator/*` calls with token or OAuth 2.0 Bearer auth.
 */
export function createAisRestClient(options: AisRestClientOptions): OrchestrationClient {
  const endpoint = resolveEndpoint(options)
  const fetcher = options.fetch ?? globalThis.fetch
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const orchVersion: AisOrchestrationVersion = options.orchestrationVersion ?? 'auto'
  const exec = createRequestExecutor(options.auth, fetcher, timeoutMs, options.onSessionExpired)

  const callAISService: NonNullable<OrchestrationClient['callAISService']> = (
    service,
    payload,
    serviceOptions?: AISServiceOptions,
  ) => {
    const url = mapAisServiceUrl(endpoint, service, serviceOptions)
    const method = serviceOptions?.method ?? 'POST'
    if (serviceOptions?.files !== undefined && serviceOptions.files.length > 0) {
      return exec.sendMultipartParts(
        url,
        payload,
        serviceOptions.payloadField ?? 'input',
        serviceOptions.files,
        service,
      )
    }
    if (serviceOptions?.responseType === 'binary') {
      return exec.sendBinary(url, method, payload, service)
    }
    return exec.sendJson(url, method, payload, service)
  }

  return {
    invoke(orchestration, payload) {
      const url = buildAisOrchestrationUrl(endpoint, orchestration, orchVersion)
      return exec.sendJson(url, 'POST', payload, orchestration)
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
    invokeWithFiles(orchestration, payload, files, _fileOptions?: OrchestrationFileOptions) {
      const url = buildAisOrchestrationUrl(endpoint, orchestration, orchVersion)
      return exec.sendFiles(url, payload, files, orchestration)
    },
  }
}

/** Connects a standalone non-JAS runtime (Android handheld / Node / desktop) directly to AIS REST. */
export function connectAisRest(options: AisRestClientOptions): EnterpriseOne {
  const user: EnterpriseUser =
    options.auth.mode === 'token' ? options.auth.session.user : options.auth.user
  return {
    user,
    client: createAisRestClient(options),
  }
}

async function watchExpiry<T>(
  task: () => Promise<T>,
  onExpired: (error: AisSessionExpiredError) => void,
): Promise<T> {
  try {
    return await task()
  } catch (caught: unknown) {
    if (caught instanceof AisSessionExpiredError) {
      onExpired(caught)
    }
    throw caught
  }
}

/**
 * Wraps any `EnterpriseOne` handle so `AisSessionExpiredError` (HTTP 444 / 401) notifies
 * the host UI (e.g. inline re-authentication modal) without unmounting the active session.
 */
export function observeEnterpriseOneExpiry(
  enterpriseOne: EnterpriseOne,
  onExpired: (error: AisSessionExpiredError) => void,
): EnterpriseOne {
  const inner = enterpriseOne.client
  const client: OrchestrationClient = {
    invoke: (orchestration, payload) =>
      watchExpiry(() => inner.invoke(orchestration, payload), onExpired),
    ...(inner.callAISService !== undefined
      ? {
          callAISService: (service, payload, opts) =>
            watchExpiry(
              () =>
                inner.callAISService
                  ? inner.callAISService(service, payload, opts)
                  : Promise.reject(new Error('AIS service transport is unavailable.')),
              onExpired,
            ),
        }
      : {}),
    ...(inner.discover !== undefined
      ? {
          discover: () =>
            watchExpiry(
              () =>
                inner.discover
                  ? inner.discover()
                  : Promise.reject(new Error('Discovery transport is unavailable.')),
              onExpired,
            ),
        }
      : {}),
    ...(inner.capabilities !== undefined
      ? {
          capabilities: () =>
            watchExpiry(
              () =>
                inner.capabilities
                  ? inner.capabilities()
                  : Promise.reject(new Error('Capabilities transport is unavailable.')),
              onExpired,
            ),
        }
      : {}),
    ...(inner.invokeWithFiles !== undefined
      ? {
          invokeWithFiles: (orchestration, payload, files, opts) =>
            watchExpiry(
              () =>
                inner.invokeWithFiles
                  ? inner.invokeWithFiles(orchestration, payload, files, opts)
                  : Promise.reject(new Error('File upload transport is unavailable.')),
              onExpired,
            ),
        }
      : {}),
  }
  return { ...enterpriseOne, client }
}
