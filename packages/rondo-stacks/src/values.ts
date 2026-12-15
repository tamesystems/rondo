import type { MetricAggregate } from './spec.ts'

// Canonical value parsing, decimal-safe arithmetic, and aggregation engine for `@tamesystems/rondo-stacks`.
// Distinguishes blank values (`undefined`, `null`, `''`, whitespace) from `0` and invalid input,
// preserves leading zeros on string identifiers (never coercing non-numeric text), and shares one
// aggregation contract across KPI metrics, charts, table subtotals, and expressions.

export type ParsedDecimal =
  | { readonly kind: 'blank' }
  | { readonly kind: 'number'; readonly value: number }
  | { readonly kind: 'invalid' }

export interface ParseDecimalOptions {
  /**
   * When true, accepts formatted display strings with currency symbols (`$`) and
   * comma thousands separators (`1,234.56`) in addition to strict decimal strings.
   */
  readonly allowCurrencyAndCommas?: boolean | undefined
}

const STRICT_DECIMAL_RE = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/
const FORMATTED_DECIMAL_RE = /^[+-]?\$?\s*(?:\d{1,3}(?:,\d{3})*(?:\.\d+)?|\d+(?:\.\d+)?|\.\d+)$/
const DECIMAL_SCALE_FACTOR = 1e10

function parseDecimalString(trimmed: string, allowCurrencyAndCommas: boolean): ParsedDecimal {
  const pattern = allowCurrencyAndCommas ? FORMATTED_DECIMAL_RE : STRICT_DECIMAL_RE
  if (!pattern.test(trimmed)) {
    return { kind: 'invalid' }
  }
  const normalized = allowCurrencyAndCommas ? trimmed.replaceAll(/[$,\s]/g, '') : trimmed
  const parsed = Number(normalized)
  return Number.isFinite(parsed) ? { kind: 'number', value: parsed } : { kind: 'invalid' }
}

/**
 * Parses a raw value into a tri-state `ParsedDecimal` (`blank` | `number` | `invalid`).
 * Never treats blank strings, `null`, `undefined`, or booleans as `0`.
 */
export function parseDecimal(raw: unknown, options?: ParseDecimalOptions): ParsedDecimal {
  if (raw === undefined || raw === null) {
    return { kind: 'blank' }
  }
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? { kind: 'number', value: raw } : { kind: 'invalid' }
  }
  if (typeof raw !== 'string') {
    return { kind: 'invalid' }
  }
  const trimmed = raw.trim()
  if (trimmed === '') {
    return { kind: 'blank' }
  }
  return parseDecimalString(trimmed, options?.allowCurrencyAndCommas === true)
}

/** Convenience wrapper returning the parsed finite number, or `undefined` for blank/invalid values. */
export function parseDecimalNumber(
  raw: unknown,
  options?: ParseDecimalOptions,
): number | undefined {
  const parsed = parseDecimal(raw, options)
  return parsed.kind === 'number' ? parsed.value : undefined
}

/** Rounds IEEE-754 binary noise (e.g. `0.1 + 0.2`) to clean decimal precision up to 10 fractional digits. */
export function normalizeDecimal(value: number): number {
  const scaled = value * DECIMAL_SCALE_FACTOR
  if (!Number.isFinite(scaled)) {
    return value
  }
  const rounded = Math.round(scaled) / DECIMAL_SCALE_FACTOR
  return Object.is(rounded, -0) ? 0 : rounded
}

/** Decimal-safe addition (`0.1 + 0.2 === 0.3`). */
export function decimalAdd(left: number, right: number): number {
  return normalizeDecimal(left + right)
}

export type DecimalAddResult =
  | { readonly ok: true; readonly value: number }
  | { readonly ok: false; readonly reason: 'non-numeric' | 'non-finite' }

/**
 * Parses and adds two raw decimal values (blank counts as `0`), failing closed with a typed
 * result for non-numeric input or a sum outside the finite IEEE-754 range.
 */
export function addDecimal(
  left: unknown,
  right: unknown,
  options?: ParseDecimalOptions,
): DecimalAddResult {
  const parsedLeft = parseDecimal(left, options)
  const parsedRight = parseDecimal(right, options)
  if (parsedLeft.kind === 'invalid' || parsedRight.kind === 'invalid') {
    return { ok: false, reason: 'non-numeric' }
  }
  const leftNum = parsedLeft.kind === 'number' ? parsedLeft.value : 0
  const rightNum = parsedRight.kind === 'number' ? parsedRight.value : 0
  const sum = normalizeDecimal(leftNum + rightNum)
  if (!Number.isFinite(sum)) {
    return { ok: false, reason: 'non-finite' }
  }
  return { ok: true, value: sum }
}

/** Decimal-safe subtraction. */
export function decimalSub(left: number, right: number): number {
  return normalizeDecimal(left - right)
}

/** Decimal-safe multiplication. */
export function decimalMul(left: number, right: number): number {
  return normalizeDecimal(left * right)
}

/** Decimal-safe division; returns `undefined` when dividing by zero. */
export function decimalDiv(left: number, right: number): number | undefined {
  if (right === 0) {
    return undefined
  }
  return normalizeDecimal(left / right)
}

/**
 * Canonical aggregation engine (`count`, `sum`, `avg`, `min`, `max`) shared by metrics,
 * charts, table subtotals, and declarative expressions.
 *
 * Semantics:
 * - `'count'` returns `rows.length`.
 * - Numeric ops skip `blank` and `invalid` values and return `0` when no numeric values exist.
 * - `'avg'` divides by the count of valid numeric rows (never counting blanks as `0`).
 */
export function aggregate<T>(
  rows: readonly T[],
  op: MetricAggregate,
  selector?: (row: T) => unknown,
  options?: ParseDecimalOptions,
): number {
  if (op === 'count') {
    return rows.length
  }
  if (selector === undefined) {
    return 0
  }
  let count = 0
  let sum = 0
  let min = Number.POSITIVE_INFINITY
  let max = Number.NEGATIVE_INFINITY
  for (const row of rows) {
    const num = parseDecimalNumber(selector(row), options)
    if (num === undefined) {
      continue
    }
    count += 1
    sum = decimalAdd(sum, num)
    min = Math.min(min, num)
    max = Math.max(max, num)
  }
  if (count === 0) {
    return 0
  }
  if (op === 'sum') {
    return sum
  }
  if (op === 'avg') {
    return normalizeDecimal(sum / count)
  }
  return op === 'min' ? min : max
}

/** Formats an arbitrary value as a canonical display string (preserving leading zeros on strings). */
export function formatDisplayValue(value: unknown): string {
  if (value === undefined || value === null) {
    return ''
  }
  if (typeof value === 'string') {
    return value
  }
  if (typeof value === 'number') {
    return String(value)
  }
  return JSON.stringify(value)
}
