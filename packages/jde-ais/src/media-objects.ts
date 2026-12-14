import {
  SERVICE_VERSION_2,
  type AisCapabilities,
  type DiscoveredInput,
  type DiscoveredInputFormat,
  type DiscoveredOrchestration,
  type DiscoveredOutput,
} from './discover.ts'
import {
  requireAisService,
  type AISBinaryDownloadResult,
  type AISBinaryUploadPart,
  type AISServiceOptions,
  type OrchestrationClient,
  type OrchestrationFileOptions,
  type OrchestrationPayload,
} from './orchestration.ts'
import {
  isPlainRecord,
  normalizeBinaryReply,
  readDisplayString,
  readFiniteNumber,
} from './runtime.ts'
import type { BinaryFileLike } from './transport-types.ts'
import { classifyMutationOutcome, type InputsPayload, type NameValue } from '@tamesystems/jde-wire'

/**
 * AIS v2 Media Object list servlet path (`/file/list.ais`).
 *
 * @public
 */
export const MEDIA_OBJECT_LIST_SERVICE: string = '/file/list.ais'

/**
 * AIS v2 Media Object GetText servlet path (`/file/gettext.ais`).
 *
 * @public
 */
export const MEDIA_OBJECT_TEXT_SERVICE: string = '/file/gettext.ais'

/**
 * AIS v2 Media Object AddText servlet path (`/file/addtext.ais`).
 *
 * @public
 */
export const MEDIA_OBJECT_ADDTEXT_SERVICE: string = '/file/addtext.ais'

/**
 * AIS v2 Media Object binary upload servlet path (`/file/upload.ais`).
 *
 * @public
 */
export const MEDIA_OBJECT_UPLOAD_SERVICE: string = '/file/upload.ais'

/**
 * AIS v2 Media Object binary download servlet path (`/file/download.ais`).
 *
 * @public
 */
export const MEDIA_OBJECT_DOWNLOAD_SERVICE: string = '/file/download.ais'

/**
 * Normalized JD Edwards Media Object (`F00165`) list entry.
 *
 * @public
 */
export interface MediaObjectItem {
  readonly sequence: number
  readonly name: string
  readonly type: string
  readonly text?: string | undefined
  readonly link?: string | undefined
}

/**
 * Request payload for `uploadMediaObjectFile`.
 *
 * @public
 */
export interface MediaObjectUploadRequest {
  readonly moStructure: string
  readonly moKey: readonly string[]
  readonly fileName: string
  readonly mimeType: string
  readonly bytes: Uint8Array
  readonly itemName?: string | undefined
}

/**
 * Positive-evidence write classification for Media Object upload and note mutations.
 *
 * @public
 */
export interface MediaObjectWriteOutcome {
  readonly outcome: 'confirmed' | 'rejected' | 'uncertain'
  readonly sequence?: number | undefined
  readonly message?: string | undefined
}

/**
 * Normalized result returned by `uploadMediaObjectFile`.
 *
 * @public
 */
export interface MediaObjectUploadResult {
  readonly outcome: 'confirmed' | 'rejected' | 'uncertain'
  readonly message?: string | undefined
  readonly sequence?: number | undefined
  readonly fileName: string
  readonly itemName: string
  readonly raw: unknown
}

/**
 * Request payload for `downloadMediaObjectFile`.
 *
 * @public
 */
export interface MediaObjectDownloadRequest {
  readonly moStructure: string
  readonly moKey: readonly string[]
  readonly sequence: number
  readonly fileName?: string | undefined
}

/**
 * Normalized result returned by `downloadMediaObjectFile`, including a ready-to-render data URI.
 *
 * @public
 */
export interface MediaObjectDownloadResult extends AISBinaryDownloadResult {
  readonly sequence: number
  readonly dataUri: string
}

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/**
 * Pure JavaScript base64 encoder safe in browsers, Node, and React Native Hermes without `Buffer`.
 *
 * @public
 */
export function bytesToBase64(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0
    const b = bytes[i + 1] ?? 0
    const c = bytes[i + 2] ?? 0
    const triple = (a << 16) | (b << 8) | c
    out += BASE64_CHARS[(triple >> 18) & 0x3f] ?? ''
    out += BASE64_CHARS[(triple >> 12) & 0x3f] ?? ''
    out += i + 1 < bytes.length ? (BASE64_CHARS[(triple >> 6) & 0x3f] ?? '') : '='
    out += i + 2 < bytes.length ? (BASE64_CHARS[triple & 0x3f] ?? '') : '='
  }
  return out
}

/**
 * Builds a `data:<mime>;base64,...` URI suitable for image/document previews.
 *
 * @public
 */
export function buildBinaryDataUri(bytes: Uint8Array, mimeType: string): string {
  const safeMime = mimeType.trim() || 'application/octet-stream'
  return `data:${safeMime};base64,${bytesToBase64(bytes)}`
}

function buildMediaObjectPayload(
  moStructure: string,
  moKey: readonly string[],
): {
  readonly moStructure: string
  readonly moKey: string[]
} {
  return {
    moStructure: moStructure.trim().toUpperCase(),
    moKey: moKey.map((part) => part.trim()),
  }
}

function extractNamedArray(reply: unknown, keys: readonly string[]): unknown[] {
  if (Array.isArray(reply)) {
    return reply
  }
  if (!isPlainRecord(reply)) {
    return []
  }
  for (const key of keys) {
    const candidate = reply[key]
    if (Array.isArray(candidate)) {
      return candidate
    }
  }
  return []
}

/**
 * Lists native JD Edwards Media Object (`F00165`) attachments for a record key.
 *
 * @public
 */
export async function listMediaObjects(
  client: OrchestrationClient,
  moStructure: string,
  moKey: readonly string[],
): Promise<MediaObjectItem[]> {
  const callService = requireAisService(client, 'Media Object List')
  const reply = await callService(
    MEDIA_OBJECT_LIST_SERVICE,
    buildMediaObjectPayload(moStructure, moKey),
    { version: SERVICE_VERSION_2 },
  )
  const rawList = extractNamedArray(reply, ['mediaObjects', 'attachments'])
  return rawList.filter(isPlainRecord).map((item, idx) => {
    const text = readDisplayString(item['text'])
    const link = readDisplayString(item['link'] ?? item['url'])
    return {
      sequence: readFiniteNumber(item['sequence']) ?? idx + 1,
      name:
        readDisplayString(item['itemName'] ?? item['name'] ?? item['file']) ||
        `Attachment ${idx + 1}`,
      type: readDisplayString(item['moType'] ?? item['type']) || 'FILE',
      ...(text === '' ? {} : { text }),
      ...(link === '' ? {} : { link }),
    }
  })
}

/**
 * Reads plain-text Media Object notes (`F00165`) via AIS Media Object GetText.
 *
 * @public
 */
export async function getMediaObjectText(
  client: OrchestrationClient,
  moStructure: string,
  moKey: readonly string[],
): Promise<string> {
  const callService = requireAisService(client, 'Media Object Text')
  const reply = await callService(
    MEDIA_OBJECT_TEXT_SERVICE,
    buildMediaObjectPayload(moStructure, moKey),
    { version: SERVICE_VERSION_2 },
  )
  if (!isPlainRecord(reply)) {
    return ''
  }
  return readDisplayString(reply['text'] ?? reply['moText'])
}

/**
 * Adds a new plain-text Media Object note (`F00165`) via AIS Media Object AddText.
 *
 * @public
 */
export async function addMediaObjectText(
  client: OrchestrationClient,
  moStructure: string,
  moKey: readonly string[],
  inputText: string,
): Promise<unknown> {
  const callService = requireAisService(client, 'Media Object Add Text')
  return callService(
    MEDIA_OBJECT_ADDTEXT_SERVICE,
    { ...buildMediaObjectPayload(moStructure, moKey), inputText },
    { version: SERVICE_VERSION_2 },
  )
}

function extractPositiveSequence(reply: unknown): number | undefined {
  if (!isPlainRecord(reply)) {
    return undefined
  }
  const sequence = readFiniteNumber(reply['sequence'])
  return sequence !== undefined && Number.isInteger(sequence) && sequence >= 1
    ? sequence
    : undefined
}

function checkMediaObjectWirePrecondition(
  reply: unknown,
  rejectFallback: string,
  uncertainFallback: string,
):
  | { readonly settled: MediaObjectWriteOutcome }
  | { readonly wireConfirmed: boolean; readonly wireMessage?: string | undefined } {
  const wire = classifyMutationOutcome(reply)
  if (wire.outcome === 'rejected') {
    return { settled: { outcome: 'rejected', message: wire.message ?? rejectFallback } }
  }
  if (wire.replyStatus !== 'ok') {
    return { settled: { outcome: 'uncertain', message: wire.message ?? uncertainFallback } }
  }
  return { wireConfirmed: wire.outcome === 'confirmed', wireMessage: wire.message }
}

function buildConfirmedMediaOutcome(
  sequence: number | undefined,
  message: string | undefined,
): MediaObjectWriteOutcome {
  return {
    outcome: 'confirmed',
    ...(sequence !== undefined ? { sequence } : {}),
    ...(message !== undefined ? { message } : {}),
  }
}

const EXPLICIT_MEDIA_FAILURE_STATUSES: ReadonlySet<string> = new Set([
  'fail',
  'failed',
  'failure',
  'error',
  'false',
  'rejected',
])

function classifyExplicitMediaStatusFlag(
  raw: unknown,
  fallbackReject: string,
  fallbackUncertain: string,
): 'positive' | 'absent' | MediaObjectWriteOutcome {
  if (raw === undefined) {
    return 'absent'
  }
  if (raw === true) {
    return 'positive'
  }
  if (raw === false) {
    return { outcome: 'rejected', message: fallbackReject }
  }
  if (typeof raw === 'string') {
    const normalized = raw.trim().toLowerCase()
    if (normalized === 'success' || normalized === 'ok' || normalized === 'true') {
      return 'positive'
    }
    if (EXPLICIT_MEDIA_FAILURE_STATUSES.has(normalized)) {
      return { outcome: 'rejected', message: fallbackReject }
    }
  }
  return { outcome: 'uncertain', message: fallbackUncertain }
}

/**
 * Classifies a `/file/upload.ais` reply fail-closed: requires positive confirmation evidence
 * (a 1-based F00165 `sequence`, `fileUploaded: true`, or an explicit JDE mutation ack) with no
 * error, warning, truncation, expiry, or contradictory `fileUploaded` signals.
 *
 * @public
 */
export function classifyMediaObjectUploadReply(reply: unknown): MediaObjectWriteOutcome {
  const pre = checkMediaObjectWirePrecondition(
    reply,
    'JD Edwards rejected the Media Object upload.',
    'JD Edwards did not confirm the Media Object upload.',
  )
  if ('settled' in pre) {
    return pre.settled
  }
  const rec = isPlainRecord(reply) ? reply : undefined
  const uploadStatus = classifyExplicitMediaStatusFlag(
    rec?.['fileUploaded'],
    readDisplayString(rec?.['message']) ||
      'JD Edwards reported that the Media Object file was not uploaded.',
    'JD Edwards returned an ambiguous Media Object upload status.',
  )
  if (typeof uploadStatus === 'object') {
    return uploadStatus
  }
  const sequence = extractPositiveSequence(reply)
  if (pre.wireConfirmed || sequence !== undefined || uploadStatus === 'positive') {
    return buildConfirmedMediaOutcome(sequence, pre.wireMessage)
  }
  return {
    outcome: 'uncertain',
    message:
      pre.wireMessage ??
      'JD Edwards returned a reply without Media Object upload confirmation evidence.',
  }
}

/**
 * Classifies a `/file/addtext.ais` reply fail-closed: requires positive confirmation evidence
 * (`addTextStatus: "Success"`, a 1-based `sequence`, or an explicit JDE mutation ack) with no
 * error, warning, truncation, expiry, or contradictory `addTextStatus` signals.
 *
 * @public
 */
export function classifyMediaObjectTextReply(reply: unknown): MediaObjectWriteOutcome {
  const pre = checkMediaObjectWirePrecondition(
    reply,
    'JD Edwards rejected the Media Object note.',
    'JD Edwards did not confirm the Media Object note.',
  )
  if ('settled' in pre) {
    return pre.settled
  }
  const rec = isPlainRecord(reply) ? reply : undefined
  const addTextStatus = classifyExplicitMediaStatusFlag(
    rec?.['addTextStatus'],
    readDisplayString(rec?.['message']) ||
      'JD Edwards reported that the Media Object note was not saved.',
    'JD Edwards returned an ambiguous Media Object note status.',
  )
  if (typeof addTextStatus === 'object') {
    return addTextStatus
  }
  const sequence = extractPositiveSequence(reply)
  if (pre.wireConfirmed || sequence !== undefined || addTextStatus === 'positive') {
    return buildConfirmedMediaOutcome(sequence, pre.wireMessage)
  }
  return {
    outcome: 'uncertain',
    message:
      pre.wireMessage ??
      'JD Edwards returned a reply without Media Object note confirmation evidence.',
  }
}

/**
 * Uploads a binary photo or document directly to JD Edwards Media Objects (`F00165`)
 * via `/file/upload.ais`.
 *
 * @public
 */
export async function uploadMediaObjectFile(
  client: OrchestrationClient,
  request: MediaObjectUploadRequest,
): Promise<MediaObjectUploadResult> {
  const callService = requireAisService(client, 'Media Object Upload (/file/upload.ais)')
  const cleanFileName = request.fileName.trim() || 'attachment.jpg'
  const itemName = request.itemName?.trim() || cleanFileName
  const payload = {
    moStructure: request.moStructure.trim().toUpperCase(),
    moKey: request.moKey.map((part) => part.trim()),
    file: { itemName, fileName: cleanFileName },
  }
  const reply = await callService(MEDIA_OBJECT_UPLOAD_SERVICE, payload, {
    version: SERVICE_VERSION_2,
    payloadField: 'moAdd',
    files: [
      {
        fieldName: 'file',
        fileName: cleanFileName,
        mimeType: request.mimeType.trim() || 'application/octet-stream',
        bytes: request.bytes,
      },
    ],
  })
  const classified = classifyMediaObjectUploadReply(reply)
  return {
    outcome: classified.outcome,
    ...(classified.message !== undefined ? { message: classified.message } : {}),
    ...(classified.sequence !== undefined ? { sequence: classified.sequence } : {}),
    fileName: cleanFileName,
    itemName,
    raw: reply,
  }
}

const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
}

function inferMimeFromFileName(fileName: string | undefined, fallback: string): string {
  if (fileName === undefined) {
    return fallback
  }
  const lower = fileName.trim().toLowerCase()
  for (const [ext, mime] of Object.entries(MIME_BY_EXTENSION)) {
    if (lower.endsWith(ext)) {
      return mime
    }
  }
  return fallback
}

/**
 * Downloads a binary Media Object (`F00165`) attachment via `/file/download.ais` with a
 * ready-to-render data URI.
 *
 * @public
 */
export async function downloadMediaObjectFile(
  client: OrchestrationClient,
  request: MediaObjectDownloadRequest,
): Promise<MediaObjectDownloadResult> {
  const callService = requireAisService(client, 'Media Object Download (/file/download.ais)')
  const payload = {
    moStructure: request.moStructure.trim().toUpperCase(),
    moKey: request.moKey.map((part) => part.trim()),
    sequence: request.sequence,
  }
  const reply = await callService(MEDIA_OBJECT_DOWNLOAD_SERVICE, payload, {
    version: SERVICE_VERSION_2,
    responseType: 'binary',
  })
  const fallbackMime = inferMimeFromFileName(request.fileName, 'application/octet-stream')
  const binary = normalizeBinaryReply(
    reply,
    request.fileName ?? `attachment-${request.sequence}.bin`,
    fallbackMime,
  )
  const resolvedMime =
    binary.mimeType === 'application/octet-stream' && fallbackMime !== 'application/octet-stream'
      ? fallbackMime
      : binary.mimeType
  return {
    ...binary,
    mimeType: resolvedMime,
    sequence: request.sequence,
    dataUri: buildBinaryDataUri(binary.bytes, resolvedMime),
  }
}

export type {
  AISBinaryDownloadResult,
  AISBinaryUploadPart,
  AisCapabilities,
  AISServiceOptions,
  BinaryFileLike,
  DiscoveredInput,
  DiscoveredInputFormat,
  DiscoveredOrchestration,
  DiscoveredOutput,
  InputsPayload,
  NameValue,
  OrchestrationClient,
  OrchestrationFileOptions,
  OrchestrationPayload,
}
