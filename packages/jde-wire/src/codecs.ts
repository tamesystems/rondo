import { assertNever } from './assert.ts'

/**
 * JD Edwards user profile calendar date order.
 *
 * @public
 */
export type JdeDateOrder = 'MDY' | 'DMY' | 'YMD'

/**
 * Validated calendar date parts independent of local time zone.
 *
 * @public
 */
export interface JdeDateParts {
  readonly year: number
  readonly month: number
  readonly day: number
}

/**
 * Wire date formats accepted by JD Edwards EnterpriseOne orchestrations and forms.
 *
 * @public
 */
export type JdeDateFormat = 'MMDDYYYY' | 'MM/DD/YY' | 'MM/DD/YYYY' | 'julian'

/**
 * Wire time formats accepted by JD Edwards EnterpriseOne orchestrations and forms.
 *
 * @public
 */
export type JdeTimeFormat = 'HHmm' | 'HHmmss'

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/
const ISO_TIME_RE =
  /^[T ](?:(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?|24:00(?::00(?:\.0+)?)?)(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?$/
const COMPACT_DATE_RE = /^(\d{4})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])$/
const SLASH_DATE_RE = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/
const YMD_SLASH_RE = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/
const JULIAN_DATE_RE = /^(\d?)(\d{2})(\d{3})$/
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

function twoDigits(value: number): string {
  return String(value).padStart(2, '0')
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (year < 1000 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) {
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

function expandSlashYear(rawYear: string): number {
  const parsed = Number(rawYear)
  if (rawYear.length !== 2) {
    return parsed
  }
  return parsed >= 50 ? 1900 + parsed : 2000 + parsed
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
  const year = expandSlashYear(slash[3] ?? '')
  const month = dateFormat === 'DMY' ? second : first
  const day = dateFormat === 'DMY' ? first : second
  return isValidCalendarDate(year, month, day) ? { year, month, day } : undefined
}

/**
 * Returns true when a JDE wire value is missing or whitespace-only.
 *
 * @public
 */
export function isJdeBlank(raw: unknown): boolean {
  if (raw === null || raw === undefined) {
    return true
  }
  return typeof raw === 'string' && raw.trim() === ''
}

/**
 * Trims leading and trailing spaces from a JDE fixed-width CHAR or numeric wire value.
 *
 * @public
 */
export function normalizeJdeText(raw: unknown): string {
  return asRawString(raw).trim()
}

/**
 * Trims leading and trailing whitespace from a JDE string field.
 *
 * @public
 */
export function jdeTrim(value: string): string {
  return value.trim()
}

/**
 * Normalizes a nullable JDE lot/serial number to a trimmed string.
 *
 * @public
 */
export function jdeNormalizedLot(value: string | null | undefined): string {
  return jdeTrim(value ?? '')
}

/**
 * Compares two JDE values while ignoring fixed-width CHAR space padding on strings.
 *
 * @public
 */
export function jdeEquals(left: unknown, right: unknown): boolean {
  if (typeof left === 'string' && typeof right === 'string') {
    return left.trim() === right.trim()
  }
  return left === right
}

/**
 * Returns true when a JDE date value is unset (`0`, `'0'`, `'000000'`, `'00000000'`, nullish, or blank).
 *
 * @public
 */
export function isJdeUnsetDate(raw: unknown): boolean {
  return isJdeBlank(raw) || raw === 0 || (typeof raw === 'string' && ZERO_DATE_RE.test(raw.trim()))
}

/**
 * Parses ISO (`YYYY-MM-DD`), compact `YYYYMMDD`, `CYYDDD` / `YYDDD` Julian, or slash dates
 * into validated calendar parts.
 *
 * @public
 */
export function parseJdeDateParts(
  raw: unknown,
  dateFormat: JdeDateOrder = 'MDY',
): JdeDateParts | undefined {
  if (isJdeUnsetDate(raw)) {
    return undefined
  }
  const text = asRawString(raw).trim()
  if (text.length > 10 && !ISO_TIME_RE.test(text.slice(10))) {
    return undefined
  }
  const iso = ISO_DATE_RE.exec(text) ?? COMPACT_DATE_RE.exec(text)
  if (iso) {
    const year = Number(iso[1])
    const month = Number(iso[2])
    const day = Number(iso[3])
    return isValidCalendarDate(year, month, day) ? { year, month, day } : undefined
  }
  return (
    parseSlashParts(text, dateFormat) ??
    parseJulianParts(typeof raw === 'number' ? text.padStart(6, '0') : text)
  )
}

/**
 * Parses any supported JDE or ISO date representation into canonical `YYYY-MM-DD` form.
 *
 * @public
 */
export function parseJdeDateIso(
  raw: unknown,
  dateFormat: JdeDateOrder = 'MDY',
): string | undefined {
  const parts = parseJdeDateParts(raw, dateFormat)
  if (!parts) {
    return undefined
  }
  const yyyy = String(parts.year).padStart(4, '0')
  const mm = twoDigits(parts.month)
  const dd = twoDigits(parts.day)
  return `${yyyy}-${mm}-${dd}`
}

/**
 * Parses a JDE date or ISO timestamp into UTC milliseconds, returning `NaN` for unset/invalid dates.
 *
 * @public
 */
export function parseJdeDateUtcMs(raw: unknown, dateFormat: JdeDateOrder = 'MDY'): number {
  const parts = parseJdeDateParts(raw, dateFormat)
  if (!parts) {
    return Number.NaN
  }
  const text = asRawString(raw).trim()
  if (text.length > 10) {
    return Date.parse(text.replace(' ', 'T'))
  }
  return Date.UTC(parts.year, parts.month - 1, parts.day)
}

/**
 * Parses a strict `MM/DD/YYYY` calendar date without rolling invalid days (for example `02/30/2026` returns `null`).
 *
 * @public
 */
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

/**
 * Formats a local calendar `Date` for JD Edwards (`MMDDYYYY`, `MM/DD/YY`, `MM/DD/YYYY`, or `CYYDDD` Julian).
 *
 * @public
 */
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
    default:
      return assertNever(format)
  }
}

/**
 * Formats a local time for JD Edwards (`HHmm` or `HHmmss`).
 *
 * @public
 */
export function formatJdeTime(date: Date, format: JdeTimeFormat): string {
  if (!Number.isFinite(date.getTime())) {
    throw new RangeError('Invalid JDE time.')
  }
  const hhmm = `${twoDigits(date.getHours())}${twoDigits(date.getMinutes())}`
  switch (format) {
    case 'HHmm':
      return hhmm
    case 'HHmmss':
      return `${hhmm}${twoDigits(date.getSeconds())}`
    default:
      return assertNever(format)
  }
}

/**
 * Formats an ISO `YYYY-MM-DD` date string according to JDE user date order (`MDY`, `DMY`, or `YMD`).
 *
 * @public
 */
export function formatJdeDateOrder(iso: string, dateFormat: JdeDateOrder = 'MDY'): string {
  const match = ISO_DATE_RE.exec(iso.trim())
  if (!match) {
    return iso
  }
  const yyyy = match[1] ?? ''
  const mm = match[2] ?? ''
  const dd = match[3] ?? ''
  switch (dateFormat) {
    case 'DMY':
      return `${dd}/${mm}/${yyyy}`
    case 'YMD':
      return `${yyyy}/${mm}/${dd}`
    case 'MDY':
      return `${mm}/${dd}/${yyyy}`
    default:
      return assertNever(dateFormat)
  }
}
