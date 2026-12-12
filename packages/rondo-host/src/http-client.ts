import {
  DEFAULT_TIMEOUT_MS,
  OutcomeUnknownError,
  outcomeUnknown,
  parseResponse,
  RESPONSE_CHARS_MAX,
  withTimeout,
  type OrchestrationClient,
} from './orchestration.ts'

// Development transport: POST JSON to `<baseUrl>/<orchestration>`. In dev the base URL
// is a same-origin Vite proxy path, and the proxy adds AIS credentials server-side.

/** Enough of an AIS error page to diagnose it during development. */
const ERROR_BODY_CHARS_MAX = 2_000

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
async function readBody(response: Response, orchestration: string): Promise<unknown> {
  try {
    const { text, complete } = await readText(response, RESPONSE_CHARS_MAX)
    if (!complete) {
      throw new Error('The response is too large to read')
    }
    return parseResponse(text)
  } catch (error: unknown) {
    throw outcomeUnknown(`Unreadable response from ${orchestration}.`, error)
  }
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

/** One encoded path segment, so a catalog value can't point this anywhere but the endpoint. */
function endpoint(base: string, orchestration: string): URL {
  if (orchestration === '.' || orchestration === '..') {
    throw new Error(`Invalid orchestration name: ${orchestration}`)
  }
  const target = `${base}${encodeURIComponent(orchestration)}`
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

/** A dropped connection says nothing about whether the request arrived. */
async function post(url: URL, payload: unknown, signal: AbortSignal, orchestration: string) {
  try {
    return await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    })
  } catch (error: unknown) {
    throw outcomeUnknown(`No response from ${orchestration}.`, error)
  }
}

export function createHttpOrchestrationClient(
  baseUrl: string,
  { timeoutMs = DEFAULT_TIMEOUT_MS } = {},
): OrchestrationClient {
  const base = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`
  return {
    async invoke(orchestration, payload) {
      // One deadline covers the request and reading its body; expiry aborts the fetch.
      const controller = new AbortController()
      const request = (async () => {
        const url = endpoint(base, orchestration)
        const response = await post(url, payload, controller.signal, orchestration)
        if (!response.ok) {
          const { text: detail } = await readText(response, ERROR_BODY_CHARS_MAX).catch(() => ({
            text: '',
          }))
          const message = `HTTP ${response.status} ${response.statusText} ${detail}`.trim()
          // A gateway or server error can come after the work was done; a 4xx means it was refused.
          throw response.status >= 500 ? new OutcomeUnknownError(message) : new Error(message)
        }
        return readBody(response, orchestration)
      })()
      try {
        return await withTimeout(request, orchestration, timeoutMs)
      } finally {
        controller.abort()
      }
    },
  }
}
