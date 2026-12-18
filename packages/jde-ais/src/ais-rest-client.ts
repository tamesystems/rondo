import {
  buildAisOrchestrationUrl,
  isInvalidAisTokenReply,
  JdeError,
  mapAisServiceUrl,
  parseAisEndpoint,
  type AisOrchestrationVersion,
  type ParseAisEndpointOptions,
} from '@tamesystems/jde-wire'

import type { AisTokenSession } from './ais-auth.ts'
import {
  CAPABILITIES_SERVICE,
  DISCOVER_SERVICE,
  parseCapabilitiesResponse,
  parseDiscoverResponse,
  SERVICE_VERSION_2,
} from './discover.ts'
import {
  AisAuthError,
  AisSessionExpiredError,
  isAisSessionExpiredError,
  OutcomeUnknownError,
  outcomeUnknown,
} from './errors.ts'
import {
  DEFAULT_TIMEOUT_MS,
  parseResponse,
  RESPONSE_CHARS_MAX,
  withTimeout,
  type AISBinaryDownloadResult,
  type AISBinaryUploadPart,
  type AISServiceOptions,
  type EnterpriseOne,
  type EnterpriseUser,
  type OrchestrationClient,
  type OrchestrationDispatchOptions,
  type OrchestrationFileOptions,
  type OrchestrationPayload,
} from './orchestration.ts'
import {
  appendQueryParams,
  buildMultipartPayload,
  createAbortController,
  isPlainRecord,
  parseContentDispositionFilename,
  readBoundedResponseBytesAsText,
  readBoundedResponseChars,
  resolveFetch,
  type MultipartPartInput,
} from './runtime.ts'
import type {
  AbortSignalLike,
  BinaryFileLike,
  FetchInitLike,
  FetchLike,
  FetchResponseLike,
} from './transport-types.ts'

const ERROR_BODY_CHARS_MAX = 2_000
const BINARY_BYTES_MAX = 25 * 1024 * 1024

/**
 * Authentication strategy for `createAisRestClient`: direct AIS v2 token session or
 * OAuth 2.0 / OIDC Bearer access token provider.
 *
 * @public
 */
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

/**
 * Configuration options for `createAisRestClient` and `connectAisRest`.
 *
 * @public
 */
export interface AisRestClientOptions extends ParseAisEndpointOptions {
  /** Base AIS server URL (`https://ais.example.com` or `https://ais.example.com/jderest`). Defaults to `auth.session.endpoint` in token mode. */
  readonly baseUrl?: string | undefined
  readonly auth: AisRestAuth
  readonly orchestrationVersion?: AisOrchestrationVersion | undefined
  readonly timeoutMs?: number | undefined
  readonly fetch?: FetchLike | undefined
  /** Invoked whenever AIS rejects the session (HTTP 444 or expired token envelope) so the host can prompt re-auth. */
  readonly onSessionExpired?: ((error: AisSessionExpiredError) => void) | undefined
}

async function resolveBearerHeader(
  auth: Extract<AisRestAuth, { readonly mode: 'bearer' }>,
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

function buildQueryParams(payload: unknown, auth: AisRestAuth): Record<string, string> {
  const params: Record<string, string> = {}
  if (isPlainRecord(payload)) {
    for (const [key, val] of Object.entries(payload)) {
      if (val !== undefined && val !== null) {
        params[key] = typeof val === 'string' ? val : JSON.stringify(val)
      }
    }
  }
  if (auth.mode === 'token') {
    if (!Object.hasOwn(params, 'token')) {
      params['token'] = auth.session.token
    }
    if (!Object.hasOwn(params, 'deviceName')) {
      params['deviceName'] = auth.session.deviceName
    }
  }
  return params
}

async function readOperationResponseText(
  response: FetchResponseLike,
  max: number,
): Promise<string> {
  const raw = await readBoundedResponseBytesAsText(response, max).catch((cause: unknown) => {
    throw outcomeUnknown('Unreadable operation response.', cause)
  })
  if (raw === undefined) {
    throw new JdeError('uncertain', {
      dispatch: 'sent',
      message: 'The response exceeds the operation byte limit.',
    })
  }
  return raw
}

async function readErrorSummary(response: FetchResponseLike, max?: number): Promise<string> {
  const text =
    max === undefined
      ? await readBoundedResponseChars(response, ERROR_BODY_CHARS_MAX)
          .then((body) => body.text)
          .catch(() => '')
      : (await readOperationResponseText(response, max)).slice(0, ERROR_BODY_CHARS_MAX)
  return `HTTP ${response.status} ${response.statusText ?? ''} ${text}`.trim()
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
  response: FetchResponseLike,
  authMode: AisRestAuth['mode'],
  onExpired?: (error: AisSessionExpiredError) => void,
  max?: number,
): Promise<void> {
  if (response.status === 444 || (authMode === 'bearer' && response.status === 401)) {
    const detail = await readErrorSummary(response, max)
    raiseExpired(
      `Your EnterpriseOne session expired (${detail}). Sign in again.`,
      response.status,
      onExpired,
    )
  }
  if (!response.ok) {
    const detail = await readErrorSummary(response, max)
    throw response.status >= 500 ? new OutcomeUnknownError(detail) : new Error(detail)
  }
}

async function handleHttpResponse(
  response: FetchResponseLike,
  label: string,
  authMode: AisRestAuth['mode'],
  onExpired?: (error: AisSessionExpiredError) => void,
  responseBytesMax?: number,
): Promise<unknown> {
  await assertHttpResponseOk(response, authMode, onExpired, responseBytesMax)
  const bounded =
    responseBytesMax === undefined
      ? undefined
      : await readOperationResponseText(response, responseBytesMax)
  let parsed: unknown
  try {
    const { text: raw, complete } =
      bounded === undefined
        ? await readBoundedResponseChars(response, RESPONSE_CHARS_MAX)
        : { text: bounded, complete: true }
    if (!complete) {
      throw new Error('The response is too large to read')
    }
    parsed = raw.trim() === '' ? {} : parseResponse(raw)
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

async function handleBinaryHttpResponse(
  response: FetchResponseLike,
  label: string,
  authMode: AisRestAuth['mode'],
  onExpired?: (error: AisSessionExpiredError) => void,
): Promise<AISBinaryDownloadResult> {
  await assertHttpResponseOk(response, authMode, onExpired)
  if (typeof response.arrayBuffer !== 'function') {
    throw outcomeUnknown(`Binary response reader unavailable for ${label}.`)
  }
  const buf = await response.arrayBuffer()
  if (buf.byteLength > BINARY_BYTES_MAX) {
    throw new Error(`Binary response from ${label} exceeds the 25 MB safety limit.`)
  }
  const mimeType =
    response.headers.get('content-type')?.split(';')[0]?.trim() || 'application/octet-stream'
  const fileName = parseContentDispositionFilename(response.headers.get('content-disposition'))
  return { bytes: new Uint8Array(buf), mimeType, fileName }
}

function isBinaryUploadPart(
  item: BinaryFileLike | AISBinaryUploadPart,
): item is AISBinaryUploadPart {
  return 'fileName' in item && 'bytes' in item && item.bytes instanceof Uint8Array
}

async function normalizeFileEntries(
  files: readonly (BinaryFileLike | AISBinaryUploadPart)[] | null,
): Promise<MultipartPartInput[]> {
  const parts: MultipartPartInput[] = []
  for (const file of files ?? []) {
    if (isBinaryUploadPart(file)) {
      parts.push({
        fieldName: file.fieldName ?? 'file',
        fileName: file.fileName,
        mimeType: file.mimeType,
        bytes: file.bytes,
      })
      continue
    }
    let bytes: Uint8Array
    if (file.bytes instanceof Uint8Array) {
      bytes = file.bytes
    } else if (typeof file.bytes === 'function') {
      bytes = await file.bytes()
    } else if (typeof file.arrayBuffer === 'function') {
      bytes = new Uint8Array(await file.arrayBuffer())
    } else {
      throw new Error(`File "${file.name}" does not provide readable bytes or arrayBuffer().`)
    }
    parts.push({
      fieldName: 'file',
      fileName: file.name,
      mimeType: file.type ?? 'application/octet-stream',
      bytes,
    })
  }
  return parts
}

interface RequestExecutor {
  sendJson(
    url: string,
    method: 'GET' | 'POST',
    payload: unknown,
    label: string,
    dispatchOptions?: OrchestrationDispatchOptions,
  ): Promise<unknown>
  sendBinary(
    url: string,
    method: 'GET' | 'POST',
    payload: unknown,
    label: string,
    dispatchOptions?: OrchestrationDispatchOptions,
  ): Promise<AISBinaryDownloadResult>
  sendMultipartParts(
    url: string,
    payload: unknown,
    payloadField: string,
    parts: readonly AISBinaryUploadPart[],
    label: string,
    dispatchOptions?: OrchestrationDispatchOptions,
  ): Promise<unknown>
  sendFiles(
    url: string,
    payload: OrchestrationPayload,
    files: readonly (BinaryFileLike | AISBinaryUploadPart)[] | null,
    label: string,
    dispatchOptions?: OrchestrationDispatchOptions,
  ): Promise<unknown>
}

function buildJsonOrGetInit(
  auth: AisRestAuth,
  url: string,
  method: 'GET' | 'POST',
  payload: unknown,
  headers: Record<string, string>,
  signal: AbortSignalLike,
): { readonly url: string; readonly init: FetchInitLike } {
  if (method === 'GET') {
    return {
      url: appendQueryParams(url, buildQueryParams(payload, auth)),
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
}

function createRequestExecutor(
  auth: AisRestAuth,
  fetcher: FetchLike,
  timeoutMs: number,
  onSessionExpired?: (error: AisSessionExpiredError) => void,
): RequestExecutor {
  async function executeRawFetch<T>(
    label: string,
    accept: string,
    buildInit: (
      headers: Record<string, string>,
      signal: AbortSignalLike,
    ) =>
      | Promise<{ readonly url: string; readonly init: FetchInitLike }>
      | {
          readonly url: string
          readonly init: FetchInitLike
        },
    parse: (response: FetchResponseLike) => Promise<T>,
    dispatchOptions?: OrchestrationDispatchOptions,
  ): Promise<T> {
    const headers: Record<string, string> = { Accept: accept }
    if (auth.mode === 'bearer') {
      headers['Authorization'] = await resolveBearerHeader(auth)
    }
    const controller = createAbortController()
    const request = (async () => {
      const { url, init } = await buildInit(headers, controller.signal)
      // Prepare credentials & multipart/JSON payload FIRST, then run final synchronous authority
      // check and permit consumption immediately before handing off to `fetcher`.
      dispatchOptions?.beforeSend?.()
      let response: FetchResponseLike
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
      signal: AbortSignalLike,
    ) =>
      | Promise<{ readonly url: string; readonly init: FetchInitLike }>
      | {
          readonly url: string
          readonly init: FetchInitLike
        },
    dispatchOptions?: OrchestrationDispatchOptions,
  ): Promise<unknown> {
    const max = dispatchOptions?.responseBytesMax
    return executeRawFetch(
      label,
      'application/json',
      buildInit,
      (response) => handleHttpResponse(response, label, auth.mode, onSessionExpired, max),
      dispatchOptions,
    )
  }

  return {
    sendJson(url, method, payload, label, dispatchOptions) {
      return executeFetch(
        label,
        (headers, signal) => buildJsonOrGetInit(auth, url, method, payload, headers, signal),
        dispatchOptions,
      )
    },

    sendBinary(url, method, payload, label, dispatchOptions) {
      return executeRawFetch(
        label,
        '*/*',
        (headers, signal) => buildJsonOrGetInit(auth, url, method, payload, headers, signal),
        (response) => handleBinaryHttpResponse(response, label, auth.mode, onSessionExpired),
        dispatchOptions,
      )
    },

    sendMultipartParts(url, payload, payloadField, parts, label, dispatchOptions) {
      return executeFetch(
        label,
        (headers, signal) => {
          const mapped: MultipartPartInput[] = parts.map((part) => ({
            fieldName: part.fieldName ?? 'file',
            fileName: part.fileName,
            mimeType: part.mimeType,
            bytes: part.bytes,
          }))
          const built = buildMultipartPayload(
            payloadField,
            JSON.stringify(attachAuthFields(payload, auth)),
            mapped,
          )
          if (built.contentType !== undefined) {
            headers['Content-Type'] = built.contentType
          }
          return {
            url,
            init: {
              method: 'POST',
              headers,
              body: built.body,
              cache: 'no-store',
              credentials: 'omit',
              signal,
            },
          }
        },
        dispatchOptions,
      )
    },

    sendFiles(url, payload, files, label, dispatchOptions) {
      return executeFetch(
        label,
        async (headers, signal) => {
          const parts = await normalizeFileEntries(files)
          const built = buildMultipartPayload(
            'input',
            JSON.stringify(attachAuthFields(payload, auth)),
            parts,
          )
          if (built.contentType !== undefined) {
            headers['Content-Type'] = built.contentType
          }
          return {
            url,
            init: {
              method: 'POST',
              headers,
              body: built.body,
              cache: 'no-store',
              credentials: 'omit',
              signal,
            },
          }
        },
        dispatchOptions,
      )
    },
  }
}

/**
 * Creates a direct JD Edwards AIS REST `OrchestrationClient` supporting `/jderest/v2/*`
 * servlets and `/jderest/orchestrator/*` or `/jderest/v3/orchestrator/*` calls with AIS token
 * or OAuth 2.0 Bearer authentication.
 *
 * @public
 */
export function createAisRestClient(options: AisRestClientOptions): OrchestrationClient {
  const endpoint = resolveEndpoint(options)
  const fetcher = resolveFetch(options.fetch)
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
        serviceOptions,
      )
    }
    if (serviceOptions?.responseType === 'binary') {
      return exec.sendBinary(url, method, payload, service, serviceOptions)
    }
    return exec.sendJson(url, method, payload, service, serviceOptions)
  }

  return {
    supportsDispatchBarrier: true,
    supportsResponseByteLimit: true,
    supportsOrchestrationVersion: true,
    invoke(orchestration, payload, dispatchOptions) {
      const url = buildAisOrchestrationUrl(
        endpoint,
        orchestration,
        dispatchOptions?.orchestrationVersion ?? orchVersion,
      )
      return exec.sendJson(url, 'POST', payload, orchestration, dispatchOptions)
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
    invokeWithFiles(orchestration, payload, files, fileOptions?: OrchestrationFileOptions) {
      const url = buildAisOrchestrationUrl(endpoint, orchestration, orchVersion)
      return exec.sendFiles(url, payload, files, orchestration, fileOptions)
    },
  }
}

/**
 * Connects a standalone non-JAS runtime (handheld, Node, desktop) directly to AIS REST,
 * returning an `EnterpriseOne` handle.
 *
 * @public
 */
export function connectAisRest(options: AisRestClientOptions): EnterpriseOne {
  const user: EnterpriseUser =
    options.auth.mode === 'token' ? options.auth.session.user : options.auth.user
  const rawEndpoint =
    options.baseUrl?.trim() || (options.auth.mode === 'token' ? options.auth.session.endpoint : '')
  const normalizedTarget = rawEndpoint.trim().replace(/\/+$/, '')
  return {
    user,
    client: createAisRestClient(options),
    ...(normalizedTarget !== '' ? { targetIdentity: `ais:${normalizedTarget}` } : {}),
  }
}

async function watchExpiry<T>(
  task: () => Promise<T>,
  onExpired: (error: AisSessionExpiredError) => void,
): Promise<T> {
  try {
    return await task()
  } catch (caught: unknown) {
    if (isAisSessionExpiredError(caught)) {
      onExpired(caught)
    }
    throw caught
  }
}

/**
 * Wraps any `EnterpriseOne` handle so `AisSessionExpiredError` (HTTP 444 / 401) notifies
 * `onExpired` without unmounting the active session.
 *
 * @public
 */
export function observeEnterpriseOneExpiry(
  enterpriseOne: EnterpriseOne,
  onExpired: (error: AisSessionExpiredError) => void,
): EnterpriseOne {
  const inner = enterpriseOne.client
  const callService = inner.callAISService?.bind(inner)
  const discover = inner.discover?.bind(inner)
  const capabilities = inner.capabilities?.bind(inner)
  const invokeWithFiles = inner.invokeWithFiles?.bind(inner)
  const client: OrchestrationClient = {
    ...(inner.supportsDispatchBarrier === true ? { supportsDispatchBarrier: true as const } : {}),
    invoke: (orchestration, payload, dispatchOptions) =>
      watchExpiry(() => inner.invoke(orchestration, payload, dispatchOptions), onExpired),
    ...(callService !== undefined
      ? {
          callAISService: (service, payload, opts) =>
            watchExpiry(() => callService(service, payload, opts), onExpired),
        }
      : {}),
    ...(discover !== undefined ? { discover: () => watchExpiry(() => discover(), onExpired) } : {}),
    ...(capabilities !== undefined
      ? { capabilities: () => watchExpiry(() => capabilities(), onExpired) }
      : {}),
    ...(invokeWithFiles !== undefined
      ? {
          invokeWithFiles: (orchestration, payload, files, opts) =>
            watchExpiry(() => invokeWithFiles(orchestration, payload, files, opts), onExpired),
        }
      : {}),
  }
  return { ...enterpriseOne, client }
}
