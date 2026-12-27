// GC-14.1 (SOL-09 / SOL-16 / M4): BigInt-scaled exact decimals, algebraic tri-state FieldState,
// strict bidirectional FieldCodec (decimal, currency, strict DMY/MDY/ISO/Julian JDE dates), and
// SHA-256-verified chunked base64 Classic Page PDF assembly.

export interface ExactDecimal {
  /** Signed scaled integer value (`value = unscaled * 10^-scale`). */
  readonly unscaled: bigint
  readonly scale: number
}

export type FieldState<T> =
  | { readonly kind: 'blank' }
  | { readonly kind: 'valid'; readonly value: T }
  | { readonly kind: 'invalid'; readonly raw: string; readonly reason: string }

const STRICT_EXACT_RE = /^([+-])?(?:(\d+)(?:\.(\d+))?|\.(\d+))$/
const CURRENCY_EXACT_RE = /^([+-])?[$€£¥]?\s*(?:(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?|\.(\d+))$/

function pow10(exp: number): bigint {
  return exp <= 0 ? 1n : 10n ** BigInt(exp)
}

function normalizeExactDecimal(unscaled: bigint, scale: number): ExactDecimal {
  if (unscaled === 0n) {
    return { unscaled: 0n, scale: Math.max(0, scale) }
  }
  return { unscaled, scale: Math.max(0, scale) }
}

function safeScalarRawText(raw: unknown): string {
  if (typeof raw === 'string') {
    return raw
  }
  if (typeof raw === 'number' || typeof raw === 'boolean' || typeof raw === 'bigint') {
    return String(raw)
  }
  return JSON.stringify(raw) ?? ''
}

function parseTrimmedExactDecimal(
  trimmed: string,
  options?: {
    readonly allowCurrencyAndCommas?: boolean | undefined
    readonly maxScale?: number | undefined
  },
): FieldState<ExactDecimal> {
  const re = options?.allowCurrencyAndCommas === true ? CURRENCY_EXACT_RE : STRICT_EXACT_RE
  const match = re.exec(trimmed)
  if (match === null) {
    return { kind: 'invalid', raw: trimmed, reason: 'Invalid decimal syntax' }
  }
  const sign = match[1] === '-' ? -1n : 1n
  const intPart = (match[2] ?? '0').replaceAll(',', '')
  const fracPart = match[3] ?? match[4] ?? ''
  if (options?.maxScale !== undefined && fracPart.length > options.maxScale) {
    return {
      kind: 'invalid',
      raw: trimmed,
      reason: `Exceeds maximum decimal scale (${options.maxScale}).`,
    }
  }
  const combined = BigInt(`${intPart}${fracPart}`) * sign
  return { kind: 'valid', value: normalizeExactDecimal(combined, fracPart.length) }
}

/**
 * Parses a raw string or number into a tri-state `FieldState<ExactDecimal>` backed by `BigInt`.
 * Never fabricates `0` for blank values and preserves full arbitrary precision without float drift.
 */
export function parseExactDecimal(
  raw: unknown,
  options?: {
    readonly allowCurrencyAndCommas?: boolean | undefined
    readonly maxScale?: number | undefined
  },
): FieldState<ExactDecimal> {
  if (raw === undefined || raw === null) {
    return { kind: 'blank' }
  }
  if (typeof raw === 'number') {
    return Number.isFinite(raw)
      ? parseTrimmedExactDecimal(String(raw), options)
      : { kind: 'invalid', raw: String(raw), reason: 'Non-finite number' }
  }
  if (typeof raw !== 'string') {
    return { kind: 'invalid', raw: safeScalarRawText(raw), reason: 'Expected numeric string' }
  }
  const trimmed = raw.trim()
  return trimmed === '' ? { kind: 'blank' } : parseTrimmedExactDecimal(trimmed, options)
}

function alignScales(a: ExactDecimal, b: ExactDecimal): readonly [bigint, bigint, number] {
  const scale = Math.max(a.scale, b.scale)
  const ua = a.unscaled * pow10(scale - a.scale)
  const ub = b.unscaled * pow10(scale - b.scale)
  return [ua, ub, scale]
}

export function addExactDecimals(a: ExactDecimal, b: ExactDecimal): ExactDecimal {
  const [ua, ub, scale] = alignScales(a, b)
  return normalizeExactDecimal(ua + ub, scale)
}

export function subExactDecimals(a: ExactDecimal, b: ExactDecimal): ExactDecimal {
  const [ua, ub, scale] = alignScales(a, b)
  return normalizeExactDecimal(ua - ub, scale)
}

export function multiplyExactDecimals(a: ExactDecimal, b: ExactDecimal): ExactDecimal {
  return normalizeExactDecimal(a.unscaled * b.unscaled, a.scale + b.scale)
}

export function compareExactDecimals(a: ExactDecimal, b: ExactDecimal): -1 | 0 | 1 {
  const [ua, ub] = alignScales(a, b)
  if (ua < ub) {
    return -1
  }
  return ua > ub ? 1 : 0
}

export function sumExactDecimals(values: readonly ExactDecimal[]): ExactDecimal {
  return values.reduce((acc, item) => addExactDecimals(acc, item), { unscaled: 0n, scale: 0 })
}

function roundScaledBigInt(unscaled: bigint, fromScale: number, toScale: number): bigint {
  if (toScale === fromScale) {
    return unscaled
  }
  if (toScale > fromScale) {
    return unscaled * pow10(toScale - fromScale)
  }
  const factor = pow10(fromScale - toScale)
  const half = factor / 2n
  const negative = unscaled < 0n
  const abs = negative ? -unscaled : unscaled
  const q = abs / factor
  const r = abs % factor
  const rounded = r >= half ? q + 1n : q
  return negative ? -rounded : rounded
}

function addGroupingCommas(digits: string): string {
  let out = ''
  let count = 0
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    if (count > 0 && count % 3 === 0) {
      out = `,${out}`
    }
    out = `${digits[i]}${out}`
    count += 1
  }
  return out
}

/**
 * Formats an `ExactDecimal` without IEEE-754 float conversion.
 * Returns `''` for blank `FieldState` (never fabricating `$0.00` for empty currency cells).
 */
export function formatExactDecimal(
  value: ExactDecimal,
  options?: {
    readonly scale?: number | undefined
    readonly groupThousands?: boolean | undefined
    readonly currencySymbol?: string | undefined
  },
): string {
  const targetScale = options?.scale ?? value.scale
  const scaled = roundScaledBigInt(value.unscaled, value.scale, targetScale)
  const negative = scaled < 0n
  const absStr = (negative ? -scaled : scaled).toString()
  let intStr: string
  let fracStr: string
  if (targetScale === 0) {
    intStr = absStr
    fracStr = ''
  } else {
    const padded = absStr.padStart(targetScale + 1, '0')
    intStr = padded.slice(0, padded.length - targetScale)
    fracStr = padded.slice(padded.length - targetScale)
  }
  const groupedInt = options?.groupThousands === true ? addGroupingCommas(intStr) : intStr
  const numberPart = fracStr !== '' ? `${groupedInt}.${fracStr}` : groupedInt
  const prefix = options?.currencySymbol ?? ''
  return `${negative ? '-' : ''}${prefix}${numberPart}`
}

export interface CalendarDateValue {
  readonly year: number
  readonly month: number
  readonly day: number
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    return false
  }
  if (year < 1900 || year > 2999 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false
  }
  const check = new Date(Date.UTC(year, month - 1, day))
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  )
}

function parseJdeJulianDate(sixDigits: string): FieldState<CalendarDateValue> {
  const century = Number.parseInt(sixDigits.slice(0, 1), 10)
  const yy = Number.parseInt(sixDigits.slice(1, 3), 10)
  const ddd = Number.parseInt(sixDigits.slice(3, 6), 10)
  const year = 1900 + century * 100 + yy
  const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
  const maxDay = isLeap ? 366 : 365
  if (ddd < 1 || ddd > maxDay) {
    return {
      kind: 'invalid',
      raw: sixDigits,
      reason: `Invalid JDE Julian day ${ddd} for year ${year}.`,
    }
  }
  const d = new Date(Date.UTC(year, 0, ddd))
  return {
    kind: 'valid',
    value: { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() },
  }
}

function parseCalendarMatch(
  year: number,
  month: number,
  day: number,
  trimmed: string,
  label: string,
): FieldState<CalendarDateValue> {
  return isValidCalendarDate(year, month, day)
    ? { kind: 'valid', value: { year, month, day } }
    : { kind: 'invalid', raw: trimmed, reason: `Impossible ${label} calendar date "${trimmed}".` }
}

function parseIsoOrSlashDate(
  trimmed: string,
  order: 'ISO' | 'DMY' | 'MDY',
): FieldState<CalendarDateValue> {
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed)
  if (iso !== null) {
    return parseCalendarMatch(Number(iso[1]), Number(iso[2]), Number(iso[3]), trimmed, 'ISO')
  }
  const slash = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(trimmed)
  if (slash !== null && order !== 'ISO') {
    const first = Number(slash[1])
    const second = Number(slash[2])
    return parseCalendarMatch(
      Number(slash[3]),
      order === 'DMY' ? second : first,
      order === 'DMY' ? first : second,
      trimmed,
      order,
    )
  }
  return { kind: 'invalid', raw: trimmed, reason: `Unrecognized date format "${trimmed}".` }
}

/**
 * Strict JDE date parser validating calendar existence across ISO (`YYYY-MM-DD`), DMY (`DD/MM/YYYY`),
 * MDY (`MM/DD/YYYY`), and 6-digit JDE Julian (`CYYDDD`). Rejects impossible dates like `31/02/2026`.
 */
export function parseStrictJdeDate(
  raw: unknown,
  order: 'ISO' | 'DMY' | 'MDY' = 'ISO',
): FieldState<CalendarDateValue> {
  if (raw === undefined || raw === null) {
    return { kind: 'blank' }
  }
  const trimmed = safeScalarRawText(raw).trim()
  if (trimmed === '') {
    return { kind: 'blank' }
  }
  if (/^\d{6}$/.test(trimmed)) {
    return parseJdeJulianDate(trimmed)
  }
  return parseIsoOrSlashDate(trimmed, order)
}

export function formatIsoCalendarDate(date: CalendarDateValue): string {
  const y = String(date.year).padStart(4, '0')
  const m = String(date.month).padStart(2, '0')
  const d = String(date.day).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export interface BidirectionalFieldCodec<T> {
  readonly kind: 'decimal' | 'currency' | 'date'
  readonly decode: (raw: unknown) => FieldState<T>
  readonly formatDisplay: (state: FieldState<T>) => string
  readonly encodeWire: (state: FieldState<T>) => string | null
  readonly formatExport: (state: FieldState<T>) => string
}

const LEADING_FOREIGN_CURRENCY_RE = /^([+-])?\s*[$€£¥]/

function stripConfiguredCurrencyPrefix(
  raw: string,
  currencySymbol: string,
): { readonly ok: true; readonly value: string } | { readonly ok: false; readonly reason: string } {
  const trimmed = raw.trim()
  if (trimmed === '') {
    return { ok: true, value: '' }
  }
  const sign = trimmed.startsWith('-') || trimmed.startsWith('+') ? trimmed.slice(0, 1) : ''
  const rest = sign !== '' ? trimmed.slice(1).trimStart() : trimmed
  const stripped = rest.startsWith(currencySymbol)
    ? rest.slice(currencySymbol.length).trimStart()
    : rest
  if (stripped.includes(currencySymbol) || LEADING_FOREIGN_CURRENCY_RE.test(stripped)) {
    return {
      ok: false,
      reason: `Unexpected currency symbol in "${trimmed}" (expected "${currencySymbol}").`,
    }
  }
  return { ok: true, value: `${sign}${stripped}` }
}

/** Creates a single bidirectional `FieldCodec` shared across Web, Native, and Ignition ViewModels. */
export function createExactDecimalFieldCodec(options?: {
  readonly kind?: 'decimal' | 'currency' | undefined
  readonly scale?: number | undefined
  readonly currencySymbol?: string | undefined
}): BidirectionalFieldCodec<ExactDecimal> {
  const kind = options?.kind ?? 'decimal'
  const scale = options?.scale ?? (kind === 'currency' ? 2 : undefined)
  const currencySymbol = kind === 'currency' ? (options?.currencySymbol ?? '$') : undefined
  return {
    kind,
    decode: (raw) => {
      let normalized: unknown = raw
      if (typeof raw === 'string' && currencySymbol !== undefined && currencySymbol !== '') {
        const prefixCheck = stripConfiguredCurrencyPrefix(raw, currencySymbol)
        if (!prefixCheck.ok) {
          return { kind: 'invalid', raw, reason: prefixCheck.reason }
        }
        normalized = prefixCheck.value
      }
      return parseExactDecimal(normalized, {
        allowCurrencyAndCommas: true,
        ...(scale !== undefined ? { maxScale: scale } : {}),
      })
    },
    formatDisplay: (state) => {
      if (state.kind === 'blank') {
        return ''
      }
      if (state.kind === 'invalid') {
        return state.raw
      }
      return formatExactDecimal(state.value, {
        ...(scale !== undefined ? { scale } : {}),
        groupThousands: true,
        ...(currencySymbol !== undefined ? { currencySymbol } : {}),
      })
    },
    encodeWire: (state) =>
      state.kind === 'valid'
        ? formatExactDecimal(state.value, scale !== undefined ? { scale } : {})
        : null,
    formatExport: (state) =>
      state.kind === 'valid'
        ? formatExactDecimal(state.value, scale !== undefined ? { scale } : {})
        : '',
  }
}

export interface Base64PdfChunk {
  readonly index: number
  readonly totalChunks: number
  readonly base64Data: string
}

export type VerifiedPdfAssemblyResult =
  | {
      readonly ok: true
      readonly bytes: Uint8Array
      readonly sha256Hex: string
      readonly dataUri: string
    }
  | {
      readonly ok: false
      readonly reason:
        | 'empty-chunks'
        | 'sequence-mismatch'
        | 'invalid-base64'
        | 'invalid-pdf-header'
        | 'sha256-mismatch'
      readonly message: string
    }

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

function decodeBase64Quartet(quartet: string, out: number[]): boolean {
  const vals = [0, 1, 2, 3].map((idx) => {
    const ch = quartet[idx] ?? ''
    return ch === '=' ? 0 : BASE64_ALPHABET.indexOf(ch)
  })
  if (vals.some((v) => v < 0)) {
    return false
  }
  const triple =
    ((vals[0] ?? 0) << 18) | ((vals[1] ?? 0) << 12) | ((vals[2] ?? 0) << 6) | (vals[3] ?? 0)
  out.push((triple >> 16) & 0xff)
  if (quartet[2] !== '=') {
    out.push((triple >> 8) & 0xff)
  }
  if (quartet[3] !== '=') {
    out.push(triple & 0xff)
  }
  return true
}

function decodeBase64Strict(input: string): Uint8Array | undefined {
  const clean = input.replaceAll(/\s+/g, '')
  if (clean.length === 0 || clean.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(clean)) {
    return undefined
  }
  const out: number[] = []
  for (let i = 0; i < clean.length; i += 4) {
    if (!decodeBase64Quartet(clean.slice(i, i + 4), out)) {
      return undefined
    }
  }
  return new Uint8Array(out)
}

async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  const digest = await globalThis.crypto.subtle.digest('SHA-256', copy)
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

/**
 * Reassembles chunked base64 UBE/PDF delivery inside EnterpriseOne Classic Pages, verifying
 * contiguous sequence order, `%PDF-` header magic bytes, and exact SHA-256 digest.
 */
export async function assembleVerifiedBase64PdfChunks(options: {
  readonly chunks: readonly Base64PdfChunk[]
  readonly expectedSha256Hex: string
}): Promise<VerifiedPdfAssemblyResult> {
  if (options.chunks.length === 0) {
    return { ok: false, reason: 'empty-chunks', message: 'No PDF chunks were received.' }
  }
  const sorted = [...options.chunks].sort((a, b) => a.index - b.index)
  const total = sorted[0]?.totalChunks ?? 0
  if (total !== sorted.length) {
    return {
      ok: false,
      reason: 'sequence-mismatch',
      message: `Expected ${total} PDF chunk(s), received ${sorted.length}.`,
    }
  }
  for (let i = 0; i < sorted.length; i += 1) {
    const chunk = sorted[i]
    if (chunk === undefined || chunk.index !== i || chunk.totalChunks !== total) {
      return {
        ok: false,
        reason: 'sequence-mismatch',
        message: `Missing or out-of-order PDF chunk at index ${i}.`,
      }
    }
  }
  const joinedBase64 = sorted.map((c) => c.base64Data.trim()).join('')
  const bytes = decodeBase64Strict(joinedBase64)
  if (bytes === undefined) {
    return { ok: false, reason: 'invalid-base64', message: 'PDF payload contains invalid base64.' }
  }
  const header = new TextDecoder().decode(bytes.slice(0, 5))
  if (header !== '%PDF-') {
    return {
      ok: false,
      reason: 'invalid-pdf-header',
      message: 'Assembled binary payload does not start with %PDF-.',
    }
  }
  const actualSha = await computeSha256Hex(bytes)
  if (actualSha.toLowerCase() !== options.expectedSha256Hex.trim().toLowerCase()) {
    return {
      ok: false,
      reason: 'sha256-mismatch',
      message: `PDF SHA-256 mismatch (expected ${options.expectedSha256Hex}, got ${actualSha}).`,
    }
  }
  return {
    ok: true,
    bytes,
    sha256Hex: actualSha,
    dataUri: `data:application/pdf;base64,${joinedBase64}`,
  }
}
