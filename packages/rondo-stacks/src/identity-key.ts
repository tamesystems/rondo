// Single Tier-0 authority for canonical key scalars and strict, collision-free,
// leading-zero-preserving composite row identity keys. Rejects non-scalars (objects/arrays),
// non-finite numbers (`NaN`/`±Infinity`), blank values, and ill-formed UTF-16 surrogates
// (`!isWellFormed()` → `undefined`, never folding to `\uFFFD`).

export interface CanonicalKeyScalarOptions {
  /** Fold well-formed scalar text to uppercase (e.g., JDE environments and barcode tokens). */
  readonly uppercase?: boolean | undefined
  /**
   * When true, `undefined`, `null`, and whitespace-only strings return `''` instead of `undefined`.
   * Non-scalars (objects/arrays), non-finite numbers (`NaN`/`±Infinity`), and ill-formed UTF-16
   * surrogates are still rejected (`undefined`).
   */
  readonly allowBlank?: boolean | undefined
}

function extractScalarText(value: unknown, allowBlank: boolean): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed === '') {
      return allowBlank ? '' : undefined
    }
    return trimmed.isWellFormed() ? trimmed : undefined
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : undefined
  }
  if (typeof value === 'boolean') {
    return String(value)
  }
  return undefined
}

/**
 * Normalizes a key/match scalar (`string | finite number | boolean`) to a canonical string.
 * Rejects non-scalars (objects/arrays), `NaN`/`±Infinity`, and ill-formed UTF-16 surrogates
 * (`!isWellFormed()` → `undefined`, never folding to `\uFFFD`) while preserving deliberate
 * cross-source numeric/text matching and leading zeros.
 */
export function canonicalKeyScalar(
  value: unknown,
  options?: CanonicalKeyScalarOptions,
): string | undefined {
  const allowBlank = options?.allowBlank === true
  if (value === undefined || value === null) {
    return allowBlank ? '' : undefined
  }
  const text = extractScalarText(value, allowBlank)
  if (text === undefined) {
    return undefined
  }
  return options?.uppercase === true ? text.toUpperCase() : text
}

/**
 * Builds a strict, collision-free, leading-zero-preserving composite identity key for a row.
 * Returns `undefined` when `identity` is empty or any key field is missing, blank, non-scalar,
 * non-finite, or contains ill-formed UTF-16 surrogates.
 */
export function buildRowIdentityKey(
  row: Readonly<Record<string, unknown>>,
  identity: readonly string[],
): string | undefined {
  if (identity.length === 0) {
    return undefined
  }
  const parts: string[] = []
  for (const key of identity) {
    const value = canonicalKeyScalar(row[key])
    if (value === undefined) {
      return undefined
    }
    parts.push(encodeURIComponent(value))
  }
  return parts.join('|')
}
