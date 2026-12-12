import { AisSessionExpiredError } from './ais-auth.ts'
import { isInvalidAisTokenReply } from './ais-wire.ts'
import { DEFAULT_TIMEOUT_MS, OutcomeUnknownError, RESPONSE_CHARS_MAX } from './orchestration.ts'

// Shared bounded JSON-over-HTTP transport for JD Edwards AIS, Studio, Scheduler, and Ignition Gateway.
// Centralizes AbortController timeouts, bounded body reads, HTTP 444/401 expiry detection,
// and HTTP 5xx / dropped-socket `OutcomeUnknownError` semantics in one place.

export interface AisJsonRequestOptions {
  readonly url: string
  readonly method?: 'GET' | 'POST' | 'PUT' | 'DELETE' | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly body?: unknown
  readonly label: string
  readonly timeoutMs?: number | undefined
  readonly maxResponseChars?: number | undefined
  readonly credentials?: RequestCredentials | undefined
  readonly fetch?: typeof fetch | undefined
  readonly onSessionExpired?: (() => void) | undefined
}

function isExpiredBody(parsed: unknown): boolean {
  if (isInvalidAisTokenReply(parsed)) {
    return true
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return false
  }
  const rec = parsed as Record<string, unknown>
  return rec.errorCode === 'SESSION_EXPIRED' || rec.code === 'SESSION_EXPIRED'
}

async function readBoundedResponseText(
  response: Response,
  maxChars: number,
  label: string,
): Promise<string> {
  const text = await response.text()
  if (text.length > maxChars) {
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

function buildJsonRequestInit(options: AisJsonRequestOptions, signal: AbortSignal): RequestInit {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...options.headers,
  }
  if (options.body !== undefined && headers['Content-Type'] === undefined) {
    headers['Content-Type'] = 'application/json'
  }
  const init: RequestInit = {
    method: options.method ?? 'POST',
    headers,
    signal,
  }
  if (options.credentials !== undefined) {
    init.credentials = options.credentials
  }
  if (options.body !== undefined) {
    init.body = JSON.stringify(options.body)
  }
  return init
}

function extractErrorMessage(parsed: unknown, label: string, status: number): string {
  if (typeof parsed === 'object' && parsed !== null) {
    const msg = (parsed as Record<string, unknown>).message
    if (typeof msg === 'string' && msg.trim() !== '') {
      return msg
    }
  }
  return `${label} failed with HTTP ${status}.`
}

async function handleAisJsonResponse(
  response: Response,
  options: AisJsonRequestOptions,
): Promise<unknown> {
  if (response.status === 444 || response.status === 401) {
    options.onSessionExpired?.()
    throw new AisSessionExpiredError(
      `Session expired during ${options.label}. Sign in again to continue.`,
      response.status,
    )
  }
  if (response.status >= 500) {
    throw new OutcomeUnknownError(
      `Server returned HTTP ${response.status} for ${options.label}. Check JD Edwards before retrying.`,
    )
  }
  const text = await readBoundedResponseText(
    response,
    options.maxResponseChars ?? RESPONSE_CHARS_MAX,
    options.label,
  )
  const parsed = parseJsonSafely(text, options.label)
  if (isExpiredBody(parsed)) {
    options.onSessionExpired?.()
    throw new AisSessionExpiredError(
      `Session expired during ${options.label}. Sign in again to continue.`,
      444,
    )
  }
  if (!response.ok) {
    throw new Error(extractErrorMessage(parsed, options.label, response.status))
  }
  return parsed
}

/**
 * Executes a single bounded JSON HTTP request with JD Edwards safety semantics:
 * - HTTP 444 / 401 or AIS invalid-token JSON -> `AisSessionExpiredError`
 * - Network drop / timeout / HTTP 5xx / oversized or invalid JSON -> `OutcomeUnknownError`
 * - HTTP 4xx -> descriptive `Error`
 */
export async function sendAisJsonRequest(options: AisJsonRequestOptions): Promise<unknown> {
  const fetchFn = options.fetch ?? globalThis.fetch.bind(globalThis)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  let response: Response
  try {
    response = await fetchFn(options.url, buildJsonRequestInit(options, controller.signal))
  } catch (caught: unknown) {
    throw new OutcomeUnknownError(
      `Could not confirm ${options.label} (${caught instanceof Error ? caught.message : String(caught)}). Check JD Edwards before retrying.`,
      { cause: caught },
    )
  } finally {
    clearTimeout(timer)
  }
  return handleAisJsonResponse(response, options)
}
