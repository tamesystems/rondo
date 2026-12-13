// Canonical JD Edwards wire normalization and date/text codec (zero dependencies).
// Handles JDE fixed-width CHAR trailing spaces, blank `' '` UDC codes, 5/6-digit CYYDDD Julian
// dates, compact YYYYMMDD dates, zero/unset dates (`0`, `'000000'`), and MDY/DMY/YMD date order.

export type JdeDateOrder = 'MDY' | 'DMY' | 'YMD'

export interface JdeDateParts {
  readonly year: number
  readonly month: number
  readonly day: number
}

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/
const COMPACT_DATE_RE = /^((?:19|20)\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])$/
const SLASH_DATE_RE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/
const YMD_SLASH_RE = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/
const JULIAN_DATE_RE = /^([012]?)(\d{2})(\d{3})$/
const ZERO_DATE_RE = /^0+$/

function asRawString(raw: unknown): string {
  if (typeof raw === 'string') {
    return raw
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return String(raw)
  }
  return ''
}

/** Returns true when a JDE wire value is missing or whitespace-only. */
export function isJdeBlank(raw: unknown): boolean {
  if (raw === null || raw === undefined) {
    return true
  }
  return typeof raw === 'string' && raw.trim() === ''
}

/** Trims JDE fixed-width CHAR trailing/leading spaces cleanly. */
export function normalizeJdeText(raw: unknown): string {
  return asRawString(raw).trim()
}

/** Compares two JDE values while ignoring fixed-width CHAR trailing space padding on strings. */
export function jdeEquals(left: unknown, right: unknown): boolean {
  if (typeof left === 'string' && typeof right === 'string') {
    return left.trim() === right.trim()
  }
  return left === right
}

/** Returns true when a JDE date value is unset (`0`, `'0'`, `'000000'`, `'00000000'`, or blank). */
export function isJdeUnsetDate(raw: unknown): boolean {
  if (raw === null || raw === undefined || raw === 0) {
    return true
  }
  const text = asRawString(raw).trim()
  return text === '' || ZERO_DATE_RE.test(text)
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (year < 1000 || year > 2999 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false
  }
  const dt = new Date(Date.UTC(year, month - 1, day))
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day
}

function parseJulianParts(text: string): JdeDateParts | undefined {
  const match = JULIAN_DATE_RE.exec(text)
  if (!match) {
    return undefined
  }
  const century = match[1] === '' ? 0 : Number(match[1])
  const yearOffset = Number(match[2])
  const dayOfYear = Number(match[3])
  const fullYear = 1900 + century * 100 + yearOffset
  const isLeap = (fullYear % 4 === 0 && fullYear % 100 !== 0) || fullYear % 400 === 0
  if (dayOfYear < 1 || dayOfYear > (isLeap ? 366 : 365)) {
    return undefined
  }
  const date = new Date(Date.UTC(fullYear, 0, dayOfYear))
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  }
}

function parseSlashParts(text: string, dateFormat: JdeDateOrder): JdeDateParts | undefined {
  const ymd = YMD_SLASH_RE.exec(text)
  if (ymd) {
    const year = Number(ymd[1])
    const month = Number(ymd[2])
    const day = Number(ymd[3])
    return isValidCalendarDate(year, month, day) ? { year, month, day } : undefined
  }
  const slash = SLASH_DATE_RE.exec(text)
  if (!slash) {
    return undefined
  }
  const first = Number(slash[1])
  const second = Number(slash[2])
  const year = Number(slash[3])
  const month = dateFormat === 'DMY' ? second : first
  const day = dateFormat === 'DMY' ? first : second
  return isValidCalendarDate(year, month, day) ? { year, month, day } : undefined
}

/** Parses ISO, compact `YYYYMMDD`, `CYYDDD` Julian, or slash dates into validated calendar parts. */
export function parseJdeDateParts(
  raw: unknown,
  dateFormat: JdeDateOrder = 'MDY',
): JdeDateParts | undefined {
  if (isJdeUnsetDate(raw)) {
    return undefined
  }
  const text = asRawString(raw).trim()
  const iso = ISO_DATE_RE.exec(text) ?? COMPACT_DATE_RE.exec(text)
  if (iso) {
    const year = Number(iso[1])
    const month = Number(iso[2])
    const day = Number(iso[3])
    return isValidCalendarDate(year, month, day) ? { year, month, day } : undefined
  }
  return parseSlashParts(text, dateFormat) ?? parseJulianParts(text)
}

/** Parses any JDE/ISO date representation into HTML `<input type="date">` `YYYY-MM-DD` form. */
export function parseJdeDateIso(
  raw: unknown,
  dateFormat: JdeDateOrder = 'MDY',
): string | undefined {
  const parts = parseJdeDateParts(raw, dateFormat)
  if (!parts) {
    return undefined
  }
  const yyyy = String(parts.year).padStart(4, '0')
  const mm = String(parts.month).padStart(2, '0')
  const dd = String(parts.day).padStart(2, '0')
  return `${yyyy}-${mm}-${dd}`
}

/** Parses a JDE date or ISO timestamp into UTC milliseconds, returning `NaN` for unset/invalid dates. */
export function parseJdeDateUtcMs(raw: unknown, dateFormat: JdeDateOrder = 'MDY'): number {
  if (isJdeUnsetDate(raw)) {
    return Number.NaN
  }
  const text = asRawString(raw).trim()
  // Preserve sub-day ISO timestamps (e.g. `2026-04-11T14:30:00Z`) when time component is present.
  if (text.includes('T') || text.includes(':')) {
    const exact = Date.parse(text)
    if (Number.isFinite(exact)) {
      return exact
    }
  }
  const parts = parseJdeDateParts(text, dateFormat)
  if (parts) {
    return Date.UTC(parts.year, parts.month - 1, parts.day)
  }
  return Date.parse(text)
}

/** Formats an ISO `YYYY-MM-DD` date string according to JDE user date order (`MDY`, `DMY`, or `YMD`). */
export function formatJdeDateOrder(iso: string, dateFormat: JdeDateOrder = 'MDY'): string {
  const match = ISO_DATE_RE.exec(iso.trim())
  if (!match) {
    return iso
  }
  const yyyy = match[1] ?? ''
  const mm = match[2] ?? ''
  const dd = match[3] ?? ''
  if (dateFormat === 'DMY') {
    return `${dd}/${mm}/${yyyy}`
  }
  if (dateFormat === 'YMD') {
    return `${yyyy}/${mm}/${dd}`
  }
  return `${mm}/${dd}/${yyyy}`
}
