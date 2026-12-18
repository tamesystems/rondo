import { JdeConfigurationError, parseAisEndpoint } from '@tamesystems/jde-wire'

import type {
  AbortControllerLike,
  AbortSignalLike,
  FetchLike,
  FetchResponseLike,
} from './transport-types.ts'

// Internal ES2022-only runtime helpers. Resolves optional platform globals (`fetch`, `setTimeout`,
// `AbortController`, `TextEncoder`, `TextDecoder`, `FormData`, `Blob`) safely via `globalThis`
// without pulling DOM or Node types into `.d.mts`.

interface RuntimeGlobals {
  readonly fetch?: FetchLike
  readonly setTimeout?: (callback: () => void, ms: number) => unknown
  readonly clearTimeout?: (handle: unknown) => void
  readonly AbortController?: new () => AbortControllerLike
  readonly TextEncoder?: new () => { encode(input: string): Uint8Array }
  readonly TextDecoder?: new () => { decode(input: Uint8Array): string }
  readonly FormData?: new () => {
    append(name: string, value: unknown, fileName?: string): void
  }
  readonly Blob?: new (parts: readonly Uint8Array[], options?: { type?: string }) => unknown
  readonly location?: { readonly href?: string }
  readonly window?: { readonly location?: { readonly href?: string } }
}

function runtimeGlobals(): RuntimeGlobals {
  return globalThis as unknown as RuntimeGlobals
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function readTrimmedText(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed !== '' ? trimmed : undefined
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value)
  }
  return undefined
}

const DISPLAY_WRAPPERS_MAX = 32

export function readDisplayString(value: unknown): string {
  // The same limit covers cycles from structural hosts and deeply nested JSON.
  for (let depth = 0; depth < DISPLAY_WRAPPERS_MAX && isPlainRecord(value); depth += 1) {
    value = value['value'] ?? value['internalValue']
  }
  return readTrimmedText(value) ?? ''
}

export function readFiniteNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : undefined
  }
  return undefined
}

export function firstDisplayString(
  record: Record<string, unknown> | undefined,
  keys: readonly string[],
): string {
  if (record === undefined) {
    return ''
  }
  for (const key of keys) {
    const val = readDisplayString(record[key])
    if (val !== '') {
      return val
    }
  }
  return ''
}

export function resolveFetch(provided?: FetchLike): FetchLike {
  if (provided !== undefined) {
    return provided
  }
  const globalFetch = runtimeGlobals().fetch
  if (typeof globalFetch !== 'function') {
    throw new JdeConfigurationError(
      'No fetch implementation is available in this runtime; pass options.fetch explicitly.',
    )
  }
  return (input, init) => globalFetch.call(globalThis, input, init)
}

export function scheduleTimer(callback: () => void, delayMs: number): unknown {
  const fn = runtimeGlobals().setTimeout
  if (typeof fn !== 'function') {
    return undefined
  }
  return fn(callback, delayMs)
}

export function cancelTimer(handle: unknown): void {
  if (handle === undefined) {
    return
  }
  const fn = runtimeGlobals().clearTimeout
  if (typeof fn === 'function') {
    fn(handle)
  }
}

export function createAbortController(): AbortControllerLike {
  const Ctor = runtimeGlobals().AbortController
  if (typeof Ctor === 'function') {
    return new Ctor()
  }
  let aborted = false
  let reason: unknown
  const listeners = new Set<() => void>()
  const signal: AbortSignalLike = {
    get aborted() {
      return aborted
    },
    get reason() {
      return reason
    },
    addEventListener(_type, listener) {
      if (aborted) {
        listener()
        return
      }
      listeners.add(listener)
    },
    removeEventListener(_type, listener) {
      listeners.delete(listener)
    },
  }
  return {
    signal,
    abort(nextReason?: unknown) {
      if (aborted) {
        return
      }
      aborted = true
      reason = nextReason ?? new Error('Aborted')
      const snapshot = Array.from(listeners)
      listeners.clear()
      for (const listener of snapshot) {
        listener()
      }
    },
  }
}

function encodeUtf8CodePoint(codePoint: number, out: number[]): void {
  if (codePoint < 0x80) {
    out.push(codePoint)
  } else if (codePoint < 0x800) {
    out.push(0xc0 | (codePoint >> 6), 0x80 | (codePoint & 0x3f))
  } else if (codePoint < 0x10000) {
    out.push(0xe0 | (codePoint >> 12), 0x80 | ((codePoint >> 6) & 0x3f), 0x80 | (codePoint & 0x3f))
  } else {
    out.push(
      0xf0 | (codePoint >> 18),
      0x80 | ((codePoint >> 12) & 0x3f),
      0x80 | ((codePoint >> 6) & 0x3f),
      0x80 | (codePoint & 0x3f),
    )
  }
}

export function utf8Encode(text: string): Uint8Array {
  const Encoder = runtimeGlobals().TextEncoder
  if (typeof Encoder === 'function') {
    return new Encoder().encode(text)
  }
  const out: number[] = []
  for (let i = 0; i < text.length; i += 1) {
    const code = text.codePointAt(i) ?? 0
    encodeUtf8CodePoint(code >= 0xd800 && code <= 0xdfff ? 0xfffd : code, out)
    if (code > 0xffff) {
      i += 1
    }
  }
  return new Uint8Array(out)
}

export function utf8ByteLength(text: string): number {
  return utf8Encode(text).byteLength
}

// Restrict the first continuation to exclude overlong forms, surrogates and values above U+10FFFF.
function utf8Sequence(lead: number): { width: number; lower: number; upper: number } {
  if (lead < 0xe0) {
    return { width: 2, lower: 0x80, upper: 0xbf }
  }
  if (lead < 0xf0) {
    return { width: 3, lower: lead === 0xe0 ? 0xa0 : 0x80, upper: lead === 0xed ? 0x9f : 0xbf }
  }
  return { width: 4, lower: lead === 0xf0 ? 0x90 : 0x80, upper: lead === 0xf4 ? 0x8f : 0xbf }
}

function decodeUtf8Step(
  bytes: Uint8Array,
  i: number,
): { readonly char: string; readonly advance: number } {
  const lead = bytes[i] ?? 0
  if (lead < 0x80) {
    return { char: String.fromCharCode(lead), advance: 1 }
  }
  if (lead < 0xc2 || lead > 0xf4) {
    return { char: '\uFFFD', advance: 1 }
  }

  const { width, lower, upper } = utf8Sequence(lead)
  let code = lead & (0x7f >> width)
  for (let advance = 1; advance < width; advance += 1) {
    const byte = bytes[i + advance] ?? 0
    if (byte < (advance === 1 ? lower : 0x80) || byte > (advance === 1 ? upper : 0xbf)) {
      // Replace the valid prefix once and reprocess the offending byte as a new lead.
      return { char: '\uFFFD', advance }
    }
    code = (code << 6) | (byte & 0x3f)
  }
  return { char: String.fromCodePoint(code), advance: width }
}

function decodeUtf8Pure(bytes: Uint8Array): string {
  let out = ''
  let i = 0
  while (i < bytes.length) {
    const step = decodeUtf8Step(bytes, i)
    if (i !== 0 || step.char !== '\uFEFF') {
      out += step.char
    }
    i += step.advance
  }
  return out
}

export function utf8Decode(bytes: Uint8Array): string {
  const Decoder = runtimeGlobals().TextDecoder
  if (typeof Decoder === 'function') {
    return new Decoder().decode(bytes)
  }
  return decodeUtf8Pure(bytes)
}

export function encodeFormUrlEncoded(entries: readonly (readonly [string, string])[]): string {
  return entries
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join('&')
}

function decodeQueryComponent(raw: string): string {
  const withSpaces = raw.replaceAll('+', ' ')
  try {
    return decodeURIComponent(withSpaces)
  } catch {
    return withSpaces
  }
}

export function parseQueryString(query: string): Record<string, string> {
  const trimmed = query.startsWith('?') ? query.slice(1) : query
  const out: Record<string, string> = {}
  if (trimmed === '') {
    return out
  }
  for (const pair of trimmed.split('&')) {
    if (pair === '') {
      continue
    }
    const eq = pair.indexOf('=')
    const key = eq >= 0 ? decodeQueryComponent(pair.slice(0, eq)) : decodeQueryComponent(pair)
    const value = eq >= 0 ? decodeQueryComponent(pair.slice(eq + 1)) : ''
    if (key !== '') {
      out[key] = value
    }
  }
  return out
}

export function appendQueryParams(url: string, params: Readonly<Record<string, string>>): string {
  const hashIdx = url.indexOf('#')
  const baseWithQuery = hashIdx >= 0 ? url.slice(0, hashIdx) : url
  const fragment = hashIdx >= 0 ? url.slice(hashIdx) : ''
  const queryIdx = baseWithQuery.indexOf('?')
  const basePath = queryIdx >= 0 ? baseWithQuery.slice(0, queryIdx) : baseWithQuery
  const existingQuery = queryIdx >= 0 ? baseWithQuery.slice(queryIdx + 1) : ''
  const existingMap = parseQueryString(existingQuery)
  const additions: string[] = []
  for (const [key, value] of Object.entries(params)) {
    if (!Object.hasOwn(existingMap, key)) {
      additions.push(`${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    }
  }
  if (additions.length === 0) {
    return url
  }
  const combined =
    existingQuery !== '' ? `${existingQuery}&${additions.join('&')}` : additions.join('&')
  return `${basePath}?${combined}${fragment}`
}

async function readStreamChunksBounded(
  response: FetchResponseLike,
  maxBytes: number,
): Promise<Uint8Array | undefined> {
  const body = response.body
  if (body === undefined || body === null) {
    return undefined
  }
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) {
        break
      }
      if (value === undefined) {
        continue
      }
      total += value.byteLength
      if (total > maxBytes) {
        void reader.cancel?.().catch(() => undefined)
        return undefined
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock?.()
  }
  const combined = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    combined.set(chunk, offset)
    offset += chunk.byteLength
  }
  return combined
}

function advertisedSizeExceedsLimit(response: FetchResponseLike, maxBytes: number): boolean {
  const advertised = response.headers.get('content-length')
  if (advertised !== null && Number(advertised) > maxBytes) {
    void response.body?.cancel?.().catch(() => undefined)
    return true
  }
  return false
}

export async function readBoundedBinary(
  response: FetchResponseLike,
  maxBytes: number,
): Promise<Uint8Array | undefined> {
  if (advertisedSizeExceedsLimit(response, maxBytes)) {
    return undefined
  }
  if (response.body !== undefined && response.body !== null) {
    return readStreamChunksBounded(response, maxBytes)
  }
  // Streamless fetch ports can only enforce unadvertised sizes after buffering.
  if (!response.arrayBuffer) {
    throw new Error('Binary response reader unavailable.')
  }
  const buffer = await response.arrayBuffer()
  return buffer.byteLength <= maxBytes ? new Uint8Array(buffer) : undefined
}

export async function readBoundedResponseBytesAsText(
  response: FetchResponseLike,
  maxBytes: number,
): Promise<string | undefined> {
  if (advertisedSizeExceedsLimit(response, maxBytes)) {
    return undefined
  }
  if (response.body === undefined || response.body === null) {
    const text = await response.text()
    return utf8ByteLength(text) <= maxBytes ? text : undefined
  }
  const bytes = await readStreamChunksBounded(response, maxBytes)
  return bytes === undefined ? undefined : utf8Decode(bytes)
}

export async function readBoundedResponseChars(
  response: FetchResponseLike,
  maxChars: number,
): Promise<{ readonly text: string; readonly complete: boolean }> {
  // UTF-8 takes at most four bytes per character. Check the decoded length too.
  const maxBytes = maxChars * 4
  if (advertisedSizeExceedsLimit(response, maxBytes)) {
    return { text: '', complete: false }
  }
  if (response.body === undefined || response.body === null) {
    const text = await response.text()
    return { text: text.slice(0, maxChars), complete: text.length <= maxChars }
  }
  const bytes = await readStreamChunksBounded(response, maxBytes)
  if (bytes === undefined) {
    return { text: '', complete: false }
  }
  const text = utf8Decode(bytes)
  return { text: text.slice(0, maxChars), complete: text.length <= maxChars }
}

export function parseContentDispositionFilename(
  header: string | null,
  fallback = 'attachment.bin',
): string {
  if (header === null || header.trim() === '') {
    return fallback
  }
  const utf8Match = /filename\*=UTF-8''([^;\s]+)/i.exec(header)
  if (utf8Match?.[1] !== undefined) {
    try {
      return decodeURIComponent(utf8Match[1])
    } catch {
      return utf8Match[1]
    }
  }
  const plainMatch = /filename="?([^";\r\n]+)"?/i.exec(header)
  return plainMatch?.[1]?.trim() || fallback
}

export interface MultipartPartInput {
  readonly fieldName: string
  readonly fileName: string
  readonly mimeType: string
  readonly bytes: Uint8Array
}

function validateMultipartName(name: string): void {
  if (typeof name !== 'string' || name.trim() === '') {
    throw new JdeConfigurationError('Enter a field or file name for the attachment.')
  }
  for (const char of name) {
    const code = char.charCodeAt(0)
    if (code < 32 || (code >= 127 && code <= 159) || /["\\\u2028\u2029]/.test(char)) {
      throw new JdeConfigurationError(
        'Use a field or file name without quotes, backslashes or control characters.',
      )
    }
  }
}

const MIME_TOKEN = "[!#$%&'*+.^_`|~A-Za-z0-9-]+"
const MIME_QUOTED = String.raw`"(?:[ !#-\x5b\x5d-~]|\\[ -~])*"`
const MIME_TYPE = new RegExp(
  `^${MIME_TOKEN}/${MIME_TOKEN}(?: *; *${MIME_TOKEN}=(?:${MIME_TOKEN}|${MIME_QUOTED}))*$`,
)

function containsBoundary(bytes: Uint8Array, boundary: string): boolean {
  const first = boundary.charCodeAt(0)
  for (let i = bytes.indexOf(first); i >= 0; i = bytes.indexOf(first, i + 1)) {
    let j = 1
    while (j < boundary.length && bytes[i + j] === boundary.charCodeAt(j)) {
      j += 1
    }
    if (j === boundary.length) {
      return true
    }
  }
  return false
}

function multipartBoundary(parts: readonly Uint8Array[][]): string {
  const prefix = '----jdeAisBoundary7MA4YWxkTrZu0gW'
  let candidate = prefix
  let attempt = 0
  while (parts.some((part) => part.some((segment) => containsBoundary(segment, candidate)))) {
    attempt += 1
    // Vary the suffix to avoid repeated scans for inputs containing consecutive candidates.
    candidate = `${prefix}-${attempt}-${Math.random().toString(36).slice(2, 14)}`
  }
  return candidate
}

function buildManualMultipart(
  payloadField: string,
  payloadJson: string,
  parts: readonly MultipartPartInput[],
): { readonly body: Uint8Array; readonly contentType: string } {
  validateMultipartName(payloadField)
  const encoded = [
    [
      utf8Encode(
        `Content-Disposition: form-data; name="${payloadField}"\r\nContent-Type: application/json\r\n\r\n${payloadJson}`,
      ),
    ],
  ]
  for (const part of parts) {
    validateMultipartName(part.fieldName)
    validateMultipartName(part.fileName)
    if (typeof part.mimeType !== 'string' || !MIME_TYPE.test(part.mimeType)) {
      throw new JdeConfigurationError('Use a valid media type for the attachment.')
    }
    encoded.push([
      utf8Encode(
        `Content-Disposition: form-data; name="${part.fieldName}"; filename="${part.fileName}"\r\nContent-Type: ${part.mimeType}\r\n\r\n`,
      ),
      part.bytes,
    ])
  }

  const boundary = multipartBoundary(encoded)
  const delimiter = utf8Encode(`--${boundary}\r\n`)
  const newline = utf8Encode('\r\n')
  const segments = encoded.flatMap((part) => [delimiter, ...part, newline])
  segments.push(utf8Encode(`--${boundary}--\r\n`))
  let total = 0
  for (const seg of segments) {
    total += seg.byteLength
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const seg of segments) {
    out.set(seg, offset)
    offset += seg.byteLength
  }
  return { body: out, contentType: `multipart/form-data; boundary=${boundary}` }
}

export function buildMultipartPayload(
  payloadField: string,
  payloadJson: string,
  parts: readonly MultipartPartInput[],
): { readonly body: unknown; readonly contentType?: string | undefined } {
  const globals = runtimeGlobals()
  if (typeof globals.FormData === 'function' && typeof globals.Blob === 'function') {
    const form = new globals.FormData()
    form.append(payloadField, payloadJson)
    for (const part of parts) {
      const copy = new Uint8Array(part.bytes.byteLength)
      copy.set(part.bytes)
      const blob = new globals.Blob([copy], { type: part.mimeType })
      form.append(part.fieldName, blob, part.fileName)
    }
    return { body: form }
  }
  return buildManualMultipart(payloadField, payloadJson, parts)
}

export function getRuntimeOrigin(): string | undefined {
  const globals = runtimeGlobals()
  const winHref = globals.window?.location?.href
  if (typeof winHref === 'string' && winHref !== '') {
    return winHref
  }
  const globalHref = globals.location?.href
  if (typeof globalHref === 'string' && globalHref !== '') {
    return globalHref
  }
  return undefined
}

const HTTP_URL_RE = /^(https?:\/\/[^/\s?#]+)(?:\/[^\s#]*)?(?:\?[^\s#]*)?(?:#[^\s]*)?$/i

export function isValidHttpUrl(text: string): boolean {
  const origin = HTTP_URL_RE.exec(text)?.[1]
  if (!origin) {
    return false
  }
  try {
    // Links may include a path, query and fragment. Only the origin follows AIS endpoint rules.
    parseAisEndpoint(origin, { allowInsecureHttp: true })
    return true
  } catch (error) {
    if (error instanceof JdeConfigurationError) {
      return false
    }
    throw error
  }
}

export function normalizeBinaryReply(
  reply: unknown,
  fallbackFileName: string,
  fallbackMime: string,
): { readonly bytes: Uint8Array; readonly mimeType: string; readonly fileName: string } {
  if (isPlainRecord(reply) && reply['bytes'] instanceof Uint8Array) {
    return {
      bytes: reply['bytes'],
      mimeType: readDisplayString(reply['mimeType']) || fallbackMime,
      fileName: readDisplayString(reply['fileName']) || fallbackFileName,
    }
  }
  if (reply instanceof Uint8Array) {
    return { bytes: reply, mimeType: fallbackMime, fileName: fallbackFileName }
  }
  if (isPlainRecord(reply) && typeof reply['data'] === 'string') {
    return {
      bytes: utf8Encode(reply['data']),
      mimeType: readDisplayString(reply['mimeType']) || fallbackMime,
      fileName: readDisplayString(reply['fileName']) || fallbackFileName,
    }
  }
  throw new Error('AIS binary download did not return readable file bytes.')
}
