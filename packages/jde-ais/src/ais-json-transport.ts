import { isInvalidAisTokenReply } from '@tamesystems/jde-wire'

import { AisSessionExpiredError, OutcomeUnknownError } from './errors.ts'
import { DEFAULT_TIMEOUT_MS, RESPONSE_CHARS_MAX } from './orchestration.ts'
import {
  cancelTimer,
  createAbortController,
  isPlainRecord,
  readBoundedResponseChars,
  resolveFetch,
  scheduleTimer,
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

function isExpiredBody(parsed: unknown): boolean {
  if (isInvalidAisTokenReply(parsed)) {
    return true
  }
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
  const { text, complete } = await readBoundedResponseChars(response, maxChars)
  if (!complete) {
    throw new OutcomeUnknownError(
      `Response for ${label} exceeded ${maxChars} characters; check JD Edwards before retrying.`,
    )
  }
  return text
}

function parseJsonSafely(text: string, label: string): unknown {
  if (text.trim() === '') {
    return {}
  }
  try {
    return JSON.parse(text) as unknown
  } catch (caught: unknown) {
    throw new OutcomeUnknownError(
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
      return msg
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
  const parsed = parseJsonSafely(text, options.label)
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
  const timer = scheduleTimer(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  let response: FetchResponseLike
  try {
    response = await fetchFn(options.url, init)
  } catch (caught: unknown) {
    throw new OutcomeUnknownError(
      `Could not confirm ${options.label} (${caught instanceof Error ? caught.message : String(caught)}). Check JD Edwards before retrying.`,
      { cause: caught },
    )
  } finally {
    cancelTimer(timer)
  }
  return handleAisJsonResponse(response, options)
}
