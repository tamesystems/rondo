import { formatDisplayValue } from './values.ts'

// Single Tier-0 authority for strict, collision-free, leading-zero-preserving composite row
// identity keys. Rejects empty key lists and missing/blank field values (`undefined`) so blank
// rows never collide in reconciliation, keyed collections, or transactional forEach units.

/**
 * Builds a strict, collision-free, leading-zero-preserving composite identity key for a row.
 * Returns `undefined` when `identity` is empty or any key field is missing, null, or blank.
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
    const value = formatDisplayValue(row[key]).trim()
    if (value === '') {
      return undefined
    }
    parts.push(encodeURIComponent(value.toWellFormed()))
  }
  return parts.join('|')
}
