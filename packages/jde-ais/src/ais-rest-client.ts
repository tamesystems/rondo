import {
  buildAisOrchestrationUrl,
  createSecretString,
  isSensitiveFieldKey,
  JdeError,
  mapAisServiceUrl,
  parseAisEndpoint,
  redactInlineSecrets,
  type AisOrchestrationVersion,
  type ParseAisEndpointOptions,
  type SecretString,
} from '@tamesystems/jde-wire'

import type { AisTokenSession } from './ais-auth.ts'
import { isExpiredBody, readBinaryBody, reportExpiry } from './ais-json-transport.ts'
import { attachRootOrchestrationClient, createDispatchDeadline } from './client-middleware.ts'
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
  isAisAuthError,
  isAisSessionExpiredError,
  OutcomeUnknownError,
  outcomeUnknown,
} from './errors.ts'
import {
  DEFAULT_TIMEOUT_MS,
  parseResponse,
  RESPONSE_CHARS_MAX,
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

// Provider status describes refresh. The operation itself has not left this client.
class BearerExpiredError extends AisSessionExpiredError {
  override readonly dispatch = 'not-sent' as const
}

async function resolveBearerHeader(
  auth: Extract<AisRestAuth, { readonly mode: 'bearer' }>,
): Promise<string> {
  let token: string
  try {
    token = (await auth.getAccessToken()).trim()
  } catch (cause: unknown) {
    if (isAisAuthError(cause)) {
      if (cause.code === 'expired') {
        throw new BearerExpiredError(cause.message, cause.status)
      }
      throw new AisAuthError(cause.code, cause.message, {
        dispatch: 'not-sent',
        status: cause.status,
        cause,
      })
    }
    throw new AisAuthError('network', 'Could not obtain an OAuth access token for EnterpriseOne.', {
      dispatch: 'not-sent',
      cause,
    })
  }
  if (token === '') {
    throw new BearerExpiredError('OAuth access token for EnterpriseOne is empty.')
  }
  return `Bearer ${token}`
}

function attachAuthFields(
  payload: unknown,
  auth: AisRestAuth,
  tokenSecret?: SecretString,
): unknown {
  if (!isPlainRecord(payload)) {
    return payload
  }
  if (auth.mode === 'token') {
    return {
      ...payload,
      token: tokenSecret !== undefined ? tokenSecret.exposeSecret() : auth.session.token,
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
  // GC-11.3 (M8 / SOL-06): Never place AIS session tokens in GET URL query strings (proxy/browser logs).
  const base = isPlainRecord(payload) ? payload : {}
  const fields: Record<string, unknown> =
    auth.mode === 'token'
      ? { ...base, deviceName: auth.session.deviceName }
      : (attachAuthFields(base, auth) as Record<string, unknown>)
  for (const [key, val] of Object.entries(fields)) {
    if (isSensitiveFieldKey(key)) {
      continue
    }
    if (val !== undefined && val !== null) {
      params[key] = typeof val === 'string' ? val : JSON.stringify(val)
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

async function readErrorSummary(
  response: FetchResponseLike,
  max?: number,
  knownSecrets?: readonly string[],
): Promise<string> {
  const text =
    max === undefined
      ? await readBoundedResponseChars(response, ERROR_BODY_CHARS_MAX)
          .then((body) => body.text)
          .catch(() => '')
      : (await readOperationResponseText(response, max)).slice(0, ERROR_BODY_CHARS_MAX)
  return redactInlineSecrets(
    `HTTP ${response.status} ${response.statusText ?? ''} ${text}`.trim(),
    knownSecrets,
  )
}

async function assertHttpResponseOk(
  response: FetchResponseLike,
  authMode: AisRestAuth['mode'],
  onExpired?: (error: AisSessionExpiredError) => void,
  max?: number,
  knownSecrets?: readonly string[],
): Promise<void> {
  if (response.status === 444 || (authMode === 'bearer' && response.status === 401)) {
    reportExpiry(new AisSessionExpiredError(undefined, response.status), onExpired)
  }
  if (!response.ok) {
    const detail = await readErrorSummary(response, max, knownSecrets)
    throw response.status >= 500 ? new OutcomeUnknownError(detail) : new Error(detail)
  }
}

async function handleHttpResponse(
  response: FetchResponseLike,
  label: string,
  authMode: AisRestAuth['mode'],
  onExpired?: (error: AisSessionExpiredError) => void,
  responseBytesMax?: number,
  knownSecrets?: readonly string[],
): Promise<unknown> {
  await assertHttpResponseOk(response, authMode, onExpired, responseBytesMax, knownSecrets)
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
    parsed = response.status === 204 && raw === '' ? {} : parseResponse(raw)
  } catch (cause: unknown) {
    throw outcomeUnknown(`Unreadable response from ${label}.`, cause)
  }
  if (isExpiredBody(parsed)) {
    reportExpiry(
      new AisSessionExpiredError(
        'Your EnterpriseOne session token is no longer valid. Sign in again.',
        response.status,
      ),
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
  const endpoint = parseAisEndpoint(raw, options).replace(/\/+$/, '')
  return endpoint.endsWith('/jderest') ? endpoint : `${endpoint}/jderest`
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
  sendRequest(
    url: string,
    method: 'GET' | 'POST',
    payload: unknown,
    label: string,
    dispatchOptions?: AISServiceOptions,
  ): Promise<unknown>
  sendMultipartParts(
    url: string,
    payload: unknown,
    payloadField: string,
    parts: readonly AISBinaryUploadPart[],
    label: string,
    dispatchOptions?: AISServiceOptions,
  ): Promise<unknown>
  sendFiles(
    url: string,
    payload: OrchestrationPayload,
    files: readonly (BinaryFileLike | AISBinaryUploadPart)[] | null,
    label: string,
    dispatchOptions?: OrchestrationFileOptions,
  ): Promise<unknown>
}

function buildJsonOrGetInit(
  auth: AisRestAuth,
  url: string,
  method: 'GET' | 'POST',
  payload: unknown,
  headers: Record<string, string>,
  signal: AbortSignalLike,
  tokenSecret?: SecretString,
): { readonly url: string; readonly init: FetchInitLike } {
  if (method === 'GET') {
    if (auth.mode === 'token') {
      const rawToken = (
        tokenSecret !== undefined ? tokenSecret.exposeSecret() : auth.session.token
      ).trim()
      if (rawToken !== '') {
        headers['jde-AIS-Auth'] = rawToken
      }
    }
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
      body: JSON.stringify(attachAuthFields(payload, auth, tokenSecret)),
      cache: 'no-store',
      credentials: 'omit',
      signal,
    },
  }
}

type PreparedRequest = { readonly url: string; readonly init: FetchInitLike }
type BuildInit = (
  headers: Record<string, string>,
  signal: AbortSignalLike,
) => PreparedRequest | Promise<PreparedRequest>

function createRequestExecutor(
  auth: AisRestAuth,
  fetcher: FetchLike,
  timeoutMs: number,
  onSessionExpired?: (error: AisSessionExpiredError) => void,
): RequestExecutor {
  // Wrap AIS session tokens in an opaque SecretString container so they are only exposed
  // at the wire AuthSink boundaries and automatically scrubbed from any echoed HTTP errors.
  const tokenSecret: SecretString | undefined =
    auth.mode === 'token' && auth.session.token !== ''
      ? createSecretString(auth.session.token)
      : undefined
  const knownSecrets: readonly string[] | undefined =
    tokenSecret !== undefined ? [tokenSecret.exposeSecret()] : undefined

  async function executeRawFetch<T>(
    label: string,
    accept: string,
    buildInit: BuildInit,
    parse: (response: FetchResponseLike) => Promise<T>,
    dispatchOptions?: OrchestrationDispatchOptions,
  ): Promise<T> {
    const controller = createAbortController()
    const deadline = createDispatchDeadline(label, timeoutMs)
    const request = (async () => {
      const headers: Record<string, string> = { Accept: accept }
      if (auth.mode === 'bearer') {
        headers['Authorization'] = await resolveBearerHeader(auth)
        deadline.check()
      }
      const { url, init } = await buildInit(headers, controller.signal)
      deadline.check()
      dispatchOptions?.beforeSend?.()
      deadline.handOff()
      let response: FetchResponseLike
      try {
        response = await fetcher(url, init)
      } catch (cause: unknown) {
        throw outcomeUnknown(`No response from ${label}.`, cause)
      }
      return parse(response)
    })()
    try {
      return await deadline.wait(request)
    } catch (cause) {
      if (cause instanceof BearerExpiredError) {
        reportExpiry(cause, onSessionExpired)
      }
      throw cause
    } finally {
      controller.abort()
    }
  }

  function executeFetch(
    label: string,
    buildInit: BuildInit,
    dispatchOptions?: OrchestrationDispatchOptions,
    download = false,
  ): Promise<unknown> {
    const max = dispatchOptions?.responseBytesMax
    return executeRawFetch(
      label,
      download ? '*/*' : 'application/json',
      buildInit,
      async (response) => {
        if (download) {
          await assertHttpResponseOk(response, auth.mode, onSessionExpired, max, knownSecrets)
          return readBinaryBody(response, label, max, onSessionExpired)
        }
        return handleHttpResponse(response, label, auth.mode, onSessionExpired, max, knownSecrets)
      },
      dispatchOptions,
    )
  }

  return {
    sendRequest(url, method, payload, label, dispatchOptions) {
      return executeFetch(
        label,
        (headers, signal) =>
          buildJsonOrGetInit(auth, url, method, payload, headers, signal, tokenSecret),
        dispatchOptions,
        dispatchOptions?.responseType === 'binary',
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
            JSON.stringify(attachAuthFields(payload, auth, tokenSecret)),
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
        dispatchOptions?.responseType === 'binary',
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
        dispatchOptions?.isDownload,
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
  return createRestClient(options, resolveEndpoint(options))
}

function createRestClient(options: AisRestClientOptions, endpoint: string): OrchestrationClient {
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
    return exec.sendRequest(url, method, payload, service, serviceOptions)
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
      return exec.sendRequest(url, 'POST', payload, orchestration, dispatchOptions)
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
  const endpoint = resolveEndpoint(options)
  return {
    user,
    client: createRestClient(options, endpoint),
    targetIdentity: `ais:${endpoint}`,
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
      reportExpiry(caught, onExpired)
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
    supportsDispatchBarrier: inner.supportsDispatchBarrier,
    supportsResponseByteLimit: inner.supportsResponseByteLimit,
    supportsOrchestrationVersion: inner.supportsOrchestrationVersion,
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
  return { ...enterpriseOne, client: attachRootOrchestrationClient(client, inner) }
}
