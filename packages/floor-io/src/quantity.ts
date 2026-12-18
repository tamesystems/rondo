// Strict, non-coercing shop-floor quantity and unit-of-measure parsing and formatting.

/**
 * Result of parsing a plain, nonnegative shop-floor quantity string.
 * @public
 */
export type QuantityResult =
  | { readonly kind: 'empty' }
  | { readonly kind: 'invalid'; readonly message?: string }
  | { readonly kind: 'valid'; readonly value: number }

/**
 * Standard operator-facing validation message when a positive quantity is required.
 * @public
 */
export const positiveQuantityMessage: string = 'Enter a quantity greater than 0.'

function scaledDigits(decimal: string, precision: number): bigint {
  const [whole = '', fraction = ''] = decimal.split('.')
  return BigInt(whole + fraction.padEnd(precision, '0'))
}

/**
 * Parses a plain, nonnegative decimal quantity without coercing partial edits or exponent notation.
 * `precision` must be an integer from `0` to `6`.
 * @public
 */
export function parseQuantity(input: string, precision: number): QuantityResult {
  if (!Number.isInteger(precision) || precision < 0 || precision > 6) {
    throw new RangeError('Quantity precision must be an integer from zero to six.')
  }

  const text = input.trim()
  if (text === '') {
    return { kind: 'empty' }
  }

  const pattern = precision === 0 ? /^\d+$/ : new RegExp(`^\\d+(?:\\.\\d{1,${precision}})?$`)
  const value = Number(text)

  if (!pattern.test(text) || !Number.isFinite(value) || value > Number.MAX_SAFE_INTEGER) {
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
