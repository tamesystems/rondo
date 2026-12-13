import { DATA_SERVICE, SERVICE_VERSION_2, SERVICE_VERSION_3 } from './discover.ts'
import type { AISServiceOptions } from './orchestration.ts'

// Generic JD Edwards AIS REST wire utilities (zero dependencies, browser/Node/React Native safe).
// Ported and generalized from proven handheld JDE transport invariants: canonical HTTPS endpoints,
// bounded envelope inspection, grid truncation (`moreRecords`/`summary.records`) enforcement, and
// JDE calendar/Julian date formatting.

const GRID_ROWS_MAX = 2_000
const GRID_PATH_MAX = 16
const REPLY_DEPTH_MAX = 12
const REPLY_NODES_MAX = 2_048

function hasControlChar(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) {
      return true
    }
  }
  return false
}

const INVALID_TOKEN_PATTERN =
  /\b(?:token(?:[ _-]+(?:is|has))?[ _-]+(?:invalid|expired)|(?:invalid|expired)[ _-]+(?:session[ _-]+)?token|jas session (?:is )?invalid|session (?:has |is )?expired)\b/i

const CONTINUED_ON_ERROR_PATTERN = /\bcontinu(?:e|ed|ing)[ _-]+on[ _-]+error\b/i

const LEGACY_DATA_SERVICE = '/v2/dataservice'

export interface ParseAisEndpointOptions {
  /** Only enable for local dev proxies or simulators; production Android requires HTTPS. */
  readonly allowInsecureHttp?: boolean | undefined
  /** Permit same-origin relative proxy paths such as `/api/studio` or `/ais`. */
  readonly allowRelative?: boolean | undefined
}

function parseUrlOrThrow(raw: string): URL {
  try {
    return new URL(raw)
  } catch {
    throw new Error('AIS endpoint is not a valid URL.')
  }
}

function parseRelativeEndpoint(trimmed: string): string {
  if (trimmed.includes('..')) {
    throw new Error('AIS endpoint must not contain path traversal segments.')
  }
  return trimmed.replace(/\/+$/, '') || '/'
}

function validateAbsoluteEndpoint(parsed: URL, options: ParseAisEndpointOptions): string {
  const allowedProtocol =
    parsed.protocol === 'https:' ||
    (options.allowInsecureHttp === true && parsed.protocol === 'http:')
  if (!allowedProtocol) {
    throw new Error('AIS endpoint must use HTTPS.')
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new Error('AIS endpoint must not embed credentials.')
  }
  if (parsed.search !== '' || parsed.hash !== '') {
    throw new Error('AIS endpoint must not include query parameters or fragments.')
  }
  return parsed.href.replace(/\/+$/, '')
}

/** Validates and normalizes an AIS server base URL (no credentials, query, fragment, or trailing slash). */
export function parseAisEndpoint(raw: string, options: ParseAisEndpointOptions = {}): string {
  const trimmed = raw.trim()
  if (trimmed === '' || hasControlChar(raw) || /[\\?#]/.test(trimmed)) {
    throw new Error(
      'AIS endpoint must be an HTTPS URL without credentials, query parameters, or fragments.',
    )
  }
  if (options.allowRelative === true && trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return parseRelativeEndpoint(trimmed)
  }
  return validateAbsoluteEndpoint(parseUrlOrThrow(trimmed), options)
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownField(value: unknown, key: string): unknown {
  if (!isPlainRecord(value)) {
    return undefined
  }
  return Object.getOwnPropertyDescriptor(value, key)?.value
}

function hasMoreRecords(value: unknown, depth = 0): boolean {
  if (depth > 8 || !isPlainRecord(value)) {
    return false
  }
  for (const [key, child] of Object.entries(value)) {
    if (key === 'moreRecords') {
      if (child !== undefined && child !== false && child !== 'false') {
        return true
      }
    } else if (hasMoreRecords(child, depth + 1)) {
      return true
    }
  }
  return false
}

export interface ExtractJdeGridOptions {
  readonly maxRows?: number | undefined
  readonly allowMoreRecords?: boolean | undefined
  readonly matchRecords?: boolean | undefined
}

function isTruthyMoreRecords(flag: unknown): boolean {
  return flag !== undefined && flag !== false && flag !== 'false'
}

function walkGridPath(
  payload: unknown,
  gridPath: readonly string[],
  allowMoreRecords: boolean,
): unknown {
  let form = payload
  for (const key of gridPath) {
    if (!allowMoreRecords && isTruthyMoreRecords(ownField(form, 'moreRecords'))) {
      throw new RangeError('Incomplete JDE grid (moreRecords is true).')
    }
    form = ownField(form, key)
  }
  return form
}

function assertRecordCountMatches(containers: readonly unknown[], rowCount: number): void {
  for (const container of containers) {
    const records = ownField(ownField(container, 'summary'), 'records')
    if (records !== undefined && records !== rowCount && records !== String(rowCount)) {
      throw new RangeError('Incomplete JDE grid (summary.records mismatch).')
    }
  }
}

function resolveRowset(form: unknown, grid: unknown, maxRows: number): readonly unknown[] {
  const rows = Array.isArray(form) ? form : (ownField(form, 'rowset') ?? ownField(grid, 'rowset'))
  if (!Array.isArray(rows) || rows.length > maxRows) {
    throw new RangeError('Missing or oversized JDE grid.')
  }
  return rows
}

/**
 * Extracts a JDE Data/Form Service grid rowset while refusing silent truncation (`moreRecords` or
 * `summary.records` mismatch) and oversized payloads.
 */
export function extractJdeGridRows(
  payload: unknown,
  gridPath: readonly string[],
  options: ExtractJdeGridOptions = {},
): readonly unknown[] {
  const maxRows = options.maxRows ?? GRID_ROWS_MAX
  const allowMoreRecords = options.allowMoreRecords ?? false
  if (gridPath.length > GRID_PATH_MAX || !Number.isSafeInteger(maxRows) || maxRows < 0) {
    throw new RangeError('Invalid JDE grid bounds.')
  }
  const form = walkGridPath(payload, gridPath, allowMoreRecords)
  const grid = ownField(ownField(form, 'data'), 'gridData')
  if (!allowMoreRecords && hasMoreRecords(form)) {
    throw new RangeError('Incomplete JDE grid (nested moreRecords is true).')
  }
  const rows = resolveRowset(form, grid, maxRows)
  if (options.matchRecords ?? true) {
    assertRecordCountMatches([form, grid], rows.length)
  }
  return rows
}

function enqueueEnvelopeChildren(
  work: { readonly depth: number; readonly value: unknown }[],
  value: unknown,
  nextDepth: number,
): void {
  if (Array.isArray(value)) {
    for (const child of value) {
      work.push({ depth: nextDepth, value: child })
    }
    return
  }
  if (!isPlainRecord(value)) {
    return
  }
  for (const [key, child] of Object.entries(value)) {
    // Never scan grid row business text as envelope errors/token messages.
    if (key !== 'rowset' && key !== 'gridData') {
      work.push({ depth: nextDepth, value: child })
    }
  }
}

function scanReplyEnvelope(value: unknown, matcher: RegExp): boolean {
  const work: { readonly depth: number; readonly value: unknown }[] = [{ depth: 0, value }]
  let budget = REPLY_NODES_MAX
  while (work.length > 0) {
    const node = work.pop()
    if (node === undefined || node.depth > REPLY_DEPTH_MAX || --budget < 0) {
      return false
    }
    if (typeof node.value === 'string') {
      if (matcher.test(node.value)) {
        return true
      }
      continue
    }
    enqueueEnvelopeChildren(work, node.value, node.depth + 1)
  }
  return false
}

/** Detects expired or invalid AIS/JAS token messages inside an AIS JSON envelope. */
export function isInvalidAisTokenReply(response: unknown): boolean {
  return scanReplyEnvelope(response, INVALID_TOKEN_PATTERN)
}

/** Detects Continue-on-Error warning markers inside an AIS JSON envelope. */
export function hasContinueOnErrorWarning(response: unknown): boolean {
  return scanReplyEnvelope(response, CONTINUED_ON_ERROR_PATTERN)
}

const twoDigits = (value: number) => String(value).padStart(2, '0')

export type JdeDateFormat = 'MMDDYYYY' | 'MM/DD/YY' | 'MM/DD/YYYY' | 'julian'

/** Formats a local calendar date for JDE orchestrations (`MMDDYYYY`, `MM/DD/YY`, `MM/DD/YYYY`, or `CYYDDD` Julian). */
export function formatJdeDate(date: Date, format: JdeDateFormat): string {
  const year = date.getFullYear()
  if (!Number.isInteger(year) || year < 1000 || year > 9999) {
    throw new RangeError('Invalid JDE calendar date.')
  }
  const month = twoDigits(date.getMonth() + 1)
  const day = twoDigits(date.getDate())
  switch (format) {
    case 'MMDDYYYY':
      return `${month}${day}${year}`
    case 'MM/DD/YY':
      return `${month}/${day}/${twoDigits(year % 100)}`
    case 'MM/DD/YYYY':
      return `${month}/${day}/${year}`
    case 'julian': {
      if (year < 1900 || year > 2899) {
        throw new RangeError('Date outside JDE CYYDDD range.')
      }
      const ordinal =
        1 + (Date.UTC(year, date.getMonth(), date.getDate()) - Date.UTC(year, 0, 1)) / 86_400_000
      return `${String(year - 1900).padStart(3, '0')}${String(ordinal).padStart(3, '0')}`
    }
  }
}

/** Formats a local time for JDE (`HHmm` or `HHmmss`). */
export function formatJdeTime(date: Date, format: 'HHmm' | 'HHmmss'): string {
  if (!Number.isFinite(date.getTime())) {
    throw new RangeError('Invalid JDE time.')
  }
  const hhmm = `${twoDigits(date.getHours())}${twoDigits(date.getMinutes())}`
  return format === 'HHmm' ? hhmm : `${hhmm}${twoDigits(date.getSeconds())}`
}

/** Parses strict `MM/DD/YYYY` calendar dates without rolling invalid days (e.g. `02/30/2026` -> `null`). */
export function parseJdeCalendarDate(value: string): Date | null {
  if (value.length !== 10 || !/^\d{2}\/\d{2}\/\d{4}$/.test(value)) {
    return null
  }
  const month = Number(value.slice(0, 2))
  const day = Number(value.slice(3, 5))
  const year = Number(value.slice(6))
  const date = new Date(year, month - 1, day)
  if (
    year < 1000 ||
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return null
  }
  return date
}

function normalizeEndpointPrefix(baseUrl: string): string {
  return baseUrl.endsWith('/jderest') ? baseUrl : `${baseUrl}/jderest`
}

function normalizeServiceSlug(service: string): {
  readonly slug: string
  readonly inferredVersion?: string
  readonly unversioned?: boolean
} {
  const trimmed = service.trim()
  if (trimmed === LEGACY_DATA_SERVICE) {
    return { slug: 'dataservice', inferredVersion: SERVICE_VERSION_2 }
  }
  const withoutPrefix = trimmed.replace(/^\/+/, '').replace(/\.ais$/i, '')
  if (withoutPrefix.toLowerCase() === 'discover') {
    // Direct AIS REST exposes orchestration discovery at POST /jderest/discover (unversioned).
    return { slug: 'discover', unversioned: true }
  }
  if (withoutPrefix.toLowerCase() === 'capabilities') {
    // Direct AIS REST exposes aisVersion & capabilityList at GET /jderest/v2/defaultconfig.
    return { slug: 'defaultconfig', inferredVersion: SERVICE_VERSION_2 }
  }
  const versionMatch = /^(v[23])\/(.+)$/i.exec(withoutPrefix)
  if (versionMatch?.[1] && versionMatch[2]) {
    return { slug: versionMatch[2], inferredVersion: versionMatch[1].toLowerCase() }
  }
  return { slug: withoutPrefix }
}

function encodePathSegments(segments: readonly string[] | undefined): string[] {
  return (segments ?? [])
    .map((segment) => segment.trim())
    .filter((segment) => segment !== '')
    .map((segment) => {
      if (segment === '.' || segment === '..') {
        throw new Error(`Invalid AIS path segment: ${segment}`)
      }
      return encodeURIComponent(segment)
    })
}

const VALID_VERSIONS = new Set<string>(['v1', SERVICE_VERSION_2, SERVICE_VERSION_3])

/**
 * Maps a JAS `AISProxy` logical service path (e.g. `/dataservice.ais`, `/jargonservice.ais`,
 * `/discover.ais`, `/capabilities.ais`, `/file/list.ais`) and optional version/path segments
 * to a direct AIS REST URL under `/jderest/`.
 */
export function mapAisServiceUrl(
  baseUrl: string,
  service: string,
  options?: AISServiceOptions,
): string {
  const prefix = normalizeEndpointPrefix(baseUrl.replace(/\/+$/, ''))
  const { slug, inferredVersion, unversioned } = normalizeServiceSlug(service)
  if (slug === '' || slug.includes('..') || hasControlChar(slug)) {
    throw new Error(`Invalid AIS service path: ${service}`)
  }
  const extraSegments = encodePathSegments(options?.path)
  if (unversioned) {
    const basePath = `${prefix}/${slug}`
    return extraSegments.length > 0 ? `${basePath}/${extraSegments.join('/')}` : basePath
  }
  const version = options?.version ?? inferredVersion ?? SERVICE_VERSION_2
  if (!VALID_VERSIONS.has(version)) {
    throw new Error(`Unsupported AIS service version: ${version}`)
  }
  const basePath = `${prefix}/${version}/${slug}`
  return extraSegments.length > 0 ? `${basePath}/${extraSegments.join('/')}` : basePath
}

export type AisOrchestrationVersion = 'auto' | 'v2' | 'v3'

/** Extracts a concise human-readable error message from a JDE AIS or Studio Gateway JSON body. */
export function extractAisErrorMessage(parsed: unknown): string | undefined {
  if (!isPlainRecord(parsed)) {
    return undefined
  }
  for (const key of ['message', 'jde__simpleMessage', 'error', 'exception'] as const) {
    const val = ownField(parsed, key)
    if (typeof val === 'string' && val.trim() !== '') {
      return val.trim()
    }
  }
  const sysErrors = ownField(parsed, 'sysErrors')
  if (Array.isArray(sysErrors)) {
    for (const item of sysErrors) {
      if (!isPlainRecord(item)) {
        continue
      }
      const desc = ownField(item, 'DESC') ?? ownField(item, 'TITLE') ?? ownField(item, 'message')
      if (typeof desc === 'string' && desc.trim() !== '') {
        return desc.trim()
      }
    }
  }
  return undefined
}

/**
 * Builds a direct AIS orchestration URL. Defaults to `'auto'` (`/jderest/orchestrator/<name>`),
 * which EnterpriseOne AIS routes cleanly for both v2 and v3 orchestrations.
 */
export function buildAisOrchestrationUrl(
  baseUrl: string,
  orchestration: string,
  version: AisOrchestrationVersion = 'auto',
): string {
  const clean = orchestration.trim()
  if (
    clean === '' ||
    clean === '.' ||
    clean === '..' ||
    hasControlChar(clean) ||
    /[/\\?#]/.test(clean)
  ) {
    throw new Error(`Invalid orchestration name: ${orchestration}`)
  }
  const prefix = normalizeEndpointPrefix(baseUrl.replace(/\/+$/, ''))
  if (version === 'auto') {
    return `${prefix}/orchestrator/${encodeURIComponent(clean)}`
  }
  return `${prefix}/${version}/orchestrator/${encodeURIComponent(clean)}`
}

export { DATA_SERVICE }
