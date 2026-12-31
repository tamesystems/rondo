// Strict, non-coercing shop-floor quantity and unit-of-measure parsing and formatting.

/**
 * Result of parsing a plain, nonnegative shop-floor quantity string.
 * @public
 */
export type QuantityResult =
  | { readonly kind: 'empty' }
  | { readonly kind: 'invalid'; readonly message?: string }
  | { readonly kind: 'valid'; readonly value: number }

/** Syntax, scale and bounds for an operation's quantity input. @public */
export interface QuantityRule {
  readonly syntax: 'integer' | 'decimal'
  /** Maximum decimal places, defaulting to 0 for integer and 6 for decimal. */
  readonly precision?: number | undefined
  readonly allowZero: boolean
  readonly min?: number | undefined
  readonly max?: number | undefined
}

/** The operator's original text, trimmed submission text and validation outcome. @public */
export type QuantityRuleResult = {
  readonly rawValue: string
  readonly normalizedValue: string
} & (
  | { readonly kind: 'empty' }
  | { readonly kind: 'valid'; readonly value: number }
  | {
      readonly kind: 'invalid'
      readonly reason:
        | 'syntax'
        | 'integer-only'
        | 'precision-exceeded'
        | 'zero-not-allowed'
        | 'below-min'
        | 'above-max'
        | 'out-of-range'
      readonly message: string
    }
)

/**
 * Standard operator-facing validation message when a positive quantity is required.
 * @public
 */
export const positiveQuantityMessage: string = 'Enter a quantity greater than 0.'

function scaledDigits(decimal: string, precision: number): bigint {
  const [whole = '', fraction = ''] = decimal.split('.')
  return BigInt(whole + fraction.padEnd(precision, '0'))
}

function validatePrecision(precision: number): void {
  if (!Number.isInteger(precision) || precision < 0 || precision > 6) {
    throw new RangeError('Quantity precision must be an integer from zero to six.')
  }
}

function readQuantityValue(
  text: string,
  precision: number,
): Exclude<QuantityResult, { kind: 'empty' }> {
  const value = Number(text)
  if (!Number.isFinite(value) || value > Number.MAX_SAFE_INTEGER) {
    return { kind: 'invalid' }
  }

  const scaled = scaledDigits(text, precision)
  if (scaled > BigInt(Number.MAX_SAFE_INTEGER)) {
    return { kind: 'invalid' }
  }

  // Fixed-point rounding and the displayed shortest decimal can differ near the scaled limit.
  if (
    scaledDigits(value.toFixed(precision), precision) !== scaled ||
    scaledDigits(String(value), precision) !== scaled
  ) {
    return { kind: 'invalid', message: 'Enter a smaller quantity to preserve the decimal places.' }
  }

  return { kind: 'valid', value }
}

/**
 * Parses a plain, nonnegative decimal quantity without coercing partial edits or exponent notation.
 * `precision` must be an integer from `0` to `6`.
 * @public
 */
export function parseQuantity(input: string, precision: number): QuantityResult {
  validatePrecision(precision)
  const text = input.trim()
  if (text === '') {
    return { kind: 'empty' }
  }
  const pattern = precision === 0 ? /^\d+$/ : new RegExp(`^\\d+(?:\\.\\d{1,${precision}})?$`)
  return pattern.test(text) ? readQuantityValue(text, precision) : { kind: 'invalid' }
}

function validateQuantityRule(rule: QuantityRule): number {
  if (rule === null || typeof rule !== 'object') {
    throw new RangeError('A quantity rule must be an object.')
  }
  if (rule.syntax !== 'integer' && rule.syntax !== 'decimal') {
    throw new RangeError('Quantity syntax must be integer or decimal.')
  }
  if (typeof rule.allowZero !== 'boolean') {
    throw new RangeError('Quantity allowZero must be a boolean.')
  }
  const defaultPrecision = rule.syntax === 'integer' ? 0 : 6
  const precision = rule.precision === undefined ? defaultPrecision : rule.precision
  validatePrecision(precision)
  if (rule.syntax === 'integer' && precision !== 0) {
    throw new RangeError('Integer quantity precision must be zero.')
  }
  return precision
}

function validateQuantityBounds(min: number | undefined, max: number | undefined): void {
  if (
    (min !== undefined && !Number.isFinite(min)) ||
    (max !== undefined && !Number.isFinite(max))
  ) {
    throw new RangeError('Quantity bounds must be finite numbers.')
  }
  if (min !== undefined && max !== undefined && min > max) {
    throw new RangeError('The minimum quantity must be at or below the maximum.')
  }
}

type QuantityRuleError = Extract<QuantityRuleResult, { kind: 'invalid' }>

function quantitySyntaxError(
  text: string,
  syntax: QuantityRule['syntax'],
  precision: number,
): Pick<QuantityRuleError, 'reason' | 'message'> | undefined {
  const match = /^\d+(?:\.(\d+))?$/.exec(text)
  if (match === null) {
    const message =
      syntax === 'integer' ? 'Enter a whole number.' : 'Enter a quantity, such as 12 or 12.5.'
    return { reason: 'syntax', message }
  }
  const places = match[1]?.length ?? 0
  if (syntax === 'integer' && places > 0) {
    return { reason: 'integer-only', message: 'Enter a whole number.' }
  }
  if (places > precision) {
    const message =
      precision === 0
        ? 'Enter a quantity with no decimal places.'
        : `Enter a quantity with at most ${precision} decimal ${precision === 1 ? 'place' : 'places'}.`
    return { reason: 'precision-exceeded', message }
  }
  return undefined
}

function formatQuantityBound(value: number): string {
  const text = String(value)
  const [mantissa = '', exponent] = text.split('e')
  if (exponent === undefined) {
    return text
  }
  const sign = value < 0 ? '-' : ''
  const digits = mantissa.slice(sign.length).replace('.', '')
  // Number emits exponential notation with exactly one digit before the dot.
  const point = 1 + Number(exponent)
  return point < 1 ? `${sign}0.${'0'.repeat(-point)}${digits}` : sign + digits.padEnd(point, '0')
}

/**
 * Validates a quantity against an operation rule. Malformed rules throw RangeError.
 * The normalized text trims whitespace and preserves leading and fractional zeroes.
 * @public
 */
export function parseQuantityWithRule(input: string, rule: QuantityRule): QuantityRuleResult {
  const precision = validateQuantityRule(rule)
  const { syntax, allowZero, min, max } = rule
  validateQuantityBounds(min, max)
  const normalizedValue = input.trim()
  const text = { rawValue: input, normalizedValue }
  if (normalizedValue === '') {
    return { kind: 'empty', ...text }
  }

  const syntaxError = quantitySyntaxError(normalizedValue, syntax, precision)
  if (syntaxError !== undefined) {
    return { kind: 'invalid', ...text, ...syntaxError }
  }
  const invalid = (reason: QuantityRuleError['reason'], message: string): QuantityRuleError => ({
    kind: 'invalid',
    ...text,
    reason,
    message,
  })
  const parsed = readQuantityValue(normalizedValue, precision)
  if (parsed.kind === 'invalid') {
    return invalid('out-of-range', parsed.message ?? 'Enter a smaller quantity.')
  }
  const { value } = parsed
  if (value === 0 && !allowZero) {
    return invalid('zero-not-allowed', positiveQuantityMessage)
  }
  if (min !== undefined && value < min) {
    return invalid('below-min', `Enter a quantity of at least ${formatQuantityBound(min)}.`)
  }
  if (max !== undefined && value > max) {
    return invalid('above-max', `Enter a quantity of at most ${formatQuantityBound(max)}.`)
  }
  return { kind: 'valid', ...text, value }
}

/**
 * Formats a quantity and optional unit of measure separated by a non-breaking space so they stay
 * together when text wraps (for example, `24\u00A0EA`).
 * @public
 */
export function formatQuantity(value: number | string, unit?: string): string {
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new RangeError('A displayed quantity must be a finite number.')
  }

  const text = String(value).trim()
  const suffix = unit?.trim()

  return suffix ? `${text}\u00A0${suffix}` : text
}
