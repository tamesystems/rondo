import { classifyReply, isInvalidAisTokenReply, redactInlineSecrets } from '@tamesystems/jde-wire'

import { AisSessionExpiredError, OutcomeUnknownError } from './errors.ts'
import {
  DEFAULT_TIMEOUT_MS,
  RESPONSE_CHARS_MAX,
  withTimeout,
  type AISBinaryDownloadResult,
} from './orchestration.ts'
import {
  createAbortController,
  isPlainRecord,
  parseContentDispositionFilename,
  readBoundedBinary,
  readBoundedResponseChars,
  resolveFetch,
  utf8Decode,
} from './runtime.ts'
import type {
  AbortSignalLike,
  FetchCredentialsLike,
  FetchInitLike,
  FetchLike,
  FetchResponseLike,
} from './transport-types.ts'

/**
 * Options for `sendAisJsonRequest`.
 *
 * @public
 */
export interface AisJsonRequestOptions {
  readonly url: string
  readonly method?: 'GET' | 'POST' | 'PUT' | 'DELETE' | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly body?: unknown
  readonly label: string
  readonly timeoutMs?: number | undefined
  readonly maxResponseChars?: number | undefined
  readonly credentials?: FetchCredentialsLike | undefined
  readonly fetch?: FetchLike | undefined
  readonly onSessionExpired?: (() => void) | undefined
  /** Synchronous final authority check run after building request headers/body, right before `fetch`. */
  readonly beforeSend?: (() => void) | undefined
}

class UnreadableResponseError extends OutcomeUnknownError {
  readonly code = 'uncertain'
  readonly dispatch = 'sent'
}

export function isExpiredBody(parsed: unknown): boolean {
  return isInvalidAisTokenReply(parsed) || hasExpiryCode(parsed)
}

function hasExpiryCode(parsed: unknown): boolean {
  if (!isPlainRecord(parsed)) {
    return false
  }
  return parsed['errorCode'] === 'SESSION_EXPIRED' || parsed['code'] === 'SESSION_EXPIRED'
}

async function readBoundedJsonText(
  response: FetchResponseLike,
  maxChars: number,
  label: string,
): Promise<string> {
  const { text, complete } = await readBoundedResponseChars(response, maxChars).catch(
    (cause: unknown) => {
      throw new UnreadableResponseError(
        `Could not read the response for ${label}. Check JD Edwards before retrying.`,
        { cause },
      )
    },
  )
  if (!complete) {
    throw new UnreadableResponseError(
      `Response for ${label} exceeded ${maxChars} characters; check JD Edwards before retrying.`,
    )
  }
  return text
}

function parseJsonSafely(text: string, label: string): unknown {
  try {
    return JSON.parse(text) as unknown
  } catch (caught: unknown) {
    throw new UnreadableResponseError(
      `Returned invalid JSON for ${label}; check JD Edwards before retrying.`,
      { cause: caught },
    )
  }
}

function buildJsonRequestInit(
  options: AisJsonRequestOptions,
  signal: AbortSignalLike,
): FetchInitLike {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...options.headers,
  }
  if (options.body !== undefined && headers['Content-Type'] === undefined) {
    headers['Content-Type'] = 'application/json'
  }
  return {
    method: options.method ?? 'POST',
    headers,
    signal,
    ...(options.credentials !== undefined ? { credentials: options.credentials } : {}),
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  }
}

function extractHttpErrorText(parsed: unknown, label: string, status: number): string {
  if (isPlainRecord(parsed)) {
    const msg = parsed['message']
    if (typeof msg === 'string' && msg.trim() !== '') {
      return redactInlineSecrets(msg)
    }
  }
  return `${label} failed with HTTP ${status}.`
}

// Observer failures cannot change the evidence about whether a write was sent.
export function reportExpiry(
  error: AisSessionExpiredError,
  observer?: (error: AisSessionExpiredError) => void,
): never {
  const notify = async () => observer?.(error)
  void notify().catch(() => undefined)
  throw error
}

async function handleAisJsonResponse(
  response: FetchResponseLike,
  options: AisJsonRequestOptions,
): Promise<unknown> {
  if (response.status === 444 || response.status === 401) {
    reportExpiry(
      new AisSessionExpiredError(
        `Session expired during ${options.label}. Sign in again to continue.`,
        response.status,
      ),
      () => options.onSessionExpired?.(),
    )
  }
  if (response.status >= 500) {
    throw new OutcomeUnknownError(
      `Server returned HTTP ${response.status} for ${options.label}. Check JD Edwards before retrying.`,
    )
  }
  const text = await readBoundedJsonText(
    response,
    options.maxResponseChars ?? RESPONSE_CHARS_MAX,
    options.label,
  )
  const parsed = response.status === 204 && text === '' ? {} : parseJsonSafely(text, options.label)
  if (isExpiredBody(parsed)) {
    reportExpiry(
      new AisSessionExpiredError(
        `Session expired during ${options.label}. Sign in again to continue.`,
        response.status,
      ),
      () => options.onSessionExpired?.(),
    )
  }
  if (!response.ok) {
    throw new Error(extractHttpErrorText(parsed, options.label, response.status))
  }
  return parsed
}

/**
 * Executes a single bounded JSON HTTP request with JD Edwards safety semantics:
 * - HTTP 444 / 401 or AIS invalid-token JSON throws `AisSessionExpiredError`
 * - Network drop / timeout / HTTP 5xx / oversized or invalid JSON throws `OutcomeUnknownError`
 * - HTTP 4xx throws a descriptive `Error`
 *
 * @public
 */
export async function sendAisJsonRequest(options: AisJsonRequestOptions): Promise<unknown> {
  const fetchFn = resolveFetch(options.fetch)
  const controller = createAbortController()
  const init = buildJsonRequestInit(options, controller.signal)
  // Run synchronous final dispatch authority check after building request init, right before fetch.
  options.beforeSend?.()
  const request = (async () => {
    let response: FetchResponseLike
    try {
      response = await fetchFn(options.url, init)
    } catch (cause: unknown) {
      throw new OutcomeUnknownError(
        `Could not confirm ${options.label} (${cause instanceof Error ? cause.message : String(cause)}). Check JD Edwards before retrying.`,
        { cause },
      )
    }
    return handleAisJsonResponse(response, options)
  })()
  try {
    return await withTimeout(request, options.label, options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  } finally {
    controller.abort()
  }
}

const BINARY_BYTES_MAX = 25 * 1024 * 1024

// Some AIS endpoints send a JSON error with the requested file's MIME type.
function downloadEnvelope(bytes: Uint8Array, mimeType: string, label: string): unknown {
  if (/[/+]json$/i.test(mimeType)) {
    return parseJsonSafely(utf8Decode(bytes), label)
  }
  const first = bytes.find((byte) => byte !== 32 && byte !== 9 && byte !== 10 && byte !== 13)
  if (first !== 123) {
    return undefined
  }
  try {
    return JSON.parse(utf8Decode(bytes)) as unknown
  } catch (cause) {
    // A binary file can also start with an opening brace.
    if (cause instanceof SyntaxError) {
      return undefined
    }
    throw new UnreadableResponseError(`Could not read the download for ${label}.`, { cause })
  }
}

function checkDownloadEnvelope(
  parsed: unknown,
  label: string,
  status: number,
  onExpired?: (error: AisSessionExpiredError) => void,
): void {
  if (isPlainRecord(parsed) || typeof parsed === 'string') {
    const reply = classifyReply(parsed)
    if (reply.status === 'expired' || hasExpiryCode(parsed)) {
      reportExpiry(new AisSessionExpiredError(undefined, status), onExpired)
    }
    if (reply.status !== 'ok') {
      throw new UnreadableResponseError(
        reply.message ?? `JD Edwards did not confirm the download for ${label}.`,
      )
    }
  }
}

export async function readBinaryBody(
  response: FetchResponseLike,
  label: string,
  max: number = BINARY_BYTES_MAX,
  onExpired?: (error: AisSessionExpiredError) => void,
  fallbackName?: string,
): Promise<AISBinaryDownloadResult> {
  const limit = Number.isNaN(max) ? 0 : Math.min(max, BINARY_BYTES_MAX)
  const bytes = await readBoundedBinary(response, limit).catch((cause: unknown) => {
    throw new UnreadableResponseError(
      `Could not read the download for ${label}. Check JD Edwards before retrying.`,
      { cause },
    )
  })
  if (bytes === undefined) {
    throw new UnreadableResponseError(
      `The download for ${label} exceeds the ${limit} byte limit. Check JD Edwards before retrying.`,
    )
  }
  const mimeType =
    response.headers.get('content-type')?.split(';')[0]?.trim() || 'application/octet-stream'
  checkDownloadEnvelope(downloadEnvelope(bytes, mimeType, label), label, response.status, onExpired)
  const fileName = parseContentDispositionFilename(
    response.headers.get('content-disposition'),
    fallbackName,
  )
  return { bytes, mimeType, fileName }
}
