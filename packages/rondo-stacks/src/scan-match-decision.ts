import { canonicalKeyScalar } from './identity-key.ts'
import { parseDecimalNumber } from './values.ts'

// Pure Tier-0 decision kernel for `scanMatch` barcode-to-line matching.
// Zero `eval.ts`, host, or wall-clock dependencies: callers evaluate expressions/paths in
// `resolveScanMatchInput` (`./scan-match.ts`) and pass resolved values into `decideScanMatch`.

export interface ResolvedPackConversionEntry {
  readonly barcode: unknown
  readonly item: unknown
  readonly quantity?: unknown
}

export interface ResolvedScanKeyValue {
  readonly key: string
  readonly value: unknown
}

export interface ResolvedScanCandidateRow {
  readonly row: Readonly<Record<string, unknown>>
  /** Pre-read key/value pairs in exact configured `keys` order. */
  readonly keyValues: readonly ResolvedScanKeyValue[]
  /** Result of evaluating `action.where` for this row (`true` when no filter predicate). */
  readonly eligible: boolean
  /** Pre-read `quantityFrom` value for this row, if configured. */
  readonly quantity?: unknown
}

export interface ResolvedScanMatchInput {
  readonly rawBarcode: unknown
  readonly pick: 'first' | 'unique'
  readonly packEntries: readonly ResolvedPackConversionEntry[]
  /**
   * True when the action names a pack multiplier field (`packQtyKey`); when true every matched
   * pack entry must carry a quantity greater than zero at that field, and a missing, blank,
   * malformed, zero, or negative value fails closed instead of falling back to the row quantity.
   */
  readonly packQuantityConfigured: boolean
  /**
   * True when the action names a row quantity field (`quantityFrom`); when true the matched row
   * must carry a quantity greater than zero, and a missing, blank, malformed, zero, or negative
   * value fails closed instead of defaulting to 1. When false, row quantities are ignored and
   * the caller may apply its unconfigured default.
   */
  readonly rowQuantityConfigured: boolean
  readonly rows: readonly ResolvedScanCandidateRow[]
}

export type ScanMatchResult =
  | {
      readonly status: 'matched'
      readonly row: Readonly<Record<string, unknown>>
      readonly matchedKey: string
      readonly resolvedBarcode: string
      readonly quantity?: number | undefined
    }
  | {
      readonly status: 'noMatch' | 'ambiguous'
      readonly reason: string
      readonly matchCount: number
    }

type PackConversionResult =
  | { readonly lookupValue: string; readonly packQty?: number | undefined }
  | { readonly ambiguousCount: number }
  | { readonly invalidPackReason: string }

function normalizeScanToken(raw: unknown): string | undefined {
  return canonicalKeyScalar(raw, { uppercase: true })
}

function decidePackConversion(
  rawBarcode: string,
  pick: 'first' | 'unique',
  packEntries: readonly ResolvedPackConversionEntry[],
  packQuantityConfigured: boolean,
): PackConversionResult {
  const needle = rawBarcode.toUpperCase()
  const hits = packEntries.filter((pack) => normalizeScanToken(pack.barcode) === needle)
  const hit = hits[0]
  if (hit === undefined) {
    return { lookupValue: rawBarcode }
  }
  if (pick === 'unique' && hits.length > 1) {
    return { ambiguousCount: hits.length }
  }
  const mappedItem = canonicalKeyScalar(hit.item)
  if (mappedItem === undefined) {
    return {
      invalidPackReason: `The pack table has no valid item for "${rawBarcode}". Fix the pack table or scan the item barcode.`,
    }
  }
  if (!packQuantityConfigured) {
    return { lookupValue: mappedItem }
  }
  const packQty = parseDecimalNumber(hit.quantity, { allowCurrencyAndCommas: true })
  if (packQty === undefined || packQty <= 0) {
    return {
      invalidPackReason: `Pack quantity for "${rawBarcode}" must be a number greater than zero. Fix the pack table or scan the item barcode.`,
    }
  }
  return { lookupValue: mappedItem, packQty }
}

function findMatchingKey(
  keyValues: readonly ResolvedScanKeyValue[],
  normalizedNeedle: string,
): string | undefined {
  for (const entry of keyValues) {
    if (normalizeScanToken(entry.value) === normalizedNeedle) {
      return entry.key
    }
  }
  return undefined
}

function collectScanMatches(
  rows: readonly ResolvedScanCandidateRow[],
  normalizedNeedle: string,
): readonly { readonly candidate: ResolvedScanCandidateRow; readonly key: string }[] {
  const matches: { readonly candidate: ResolvedScanCandidateRow; readonly key: string }[] = []
  for (const candidate of rows) {
    if (!candidate.eligible) {
      continue
    }
    const matchedKey = findMatchingKey(candidate.keyValues, normalizedNeedle)
    if (matchedKey === undefined) {
      continue
    }
    matches.push({ candidate, key: matchedKey })
  }
  return matches
}

function isBlankScanValue(raw: unknown): boolean {
  return raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')
}

/** Purely decides barcode-to-row match, pack conversion, quantity resolution, and ambiguity. */
export function decideScanMatch(input: ResolvedScanMatchInput): ScanMatchResult {
  if (isBlankScanValue(input.rawBarcode)) {
    return { status: 'noMatch', reason: 'Scanned barcode is empty.', matchCount: 0 }
  }
  const rawBarcode = canonicalKeyScalar(input.rawBarcode)
  if (rawBarcode === undefined) {
    return {
      status: 'noMatch',
      reason: 'Scanned barcode is not a valid scalar value.',
      matchCount: 0,
    }
  }
  const packConversion = decidePackConversion(
    rawBarcode,
    input.pick,
    input.packEntries,
    input.packQuantityConfigured,
  )
  if ('ambiguousCount' in packConversion) {
    return {
      status: 'ambiguous',
      reason: `Scanned value "${rawBarcode}" matched ${packConversion.ambiguousCount} pack conversions; select the exact line.`,
      matchCount: packConversion.ambiguousCount,
    }
  }
  if ('invalidPackReason' in packConversion) {
    return {
      status: 'noMatch',
      reason: packConversion.invalidPackReason,
      matchCount: 0,
    }
  }
  const { lookupValue, packQty } = packConversion
  const matches = collectScanMatches(input.rows, lookupValue.toUpperCase())
  const winner = matches[0]
  if (winner === undefined) {
    return {
      status: 'noMatch',
      reason: `No line matched scanned value "${rawBarcode}".`,
      matchCount: 0,
    }
  }
  if (input.pick === 'unique' && matches.length > 1) {
    return {
      status: 'ambiguous',
      reason: `Scanned value "${rawBarcode}" matched ${matches.length} lines; select the exact line.`,
      matchCount: matches.length,
    }
  }
  let quantity = packQty
  if (packQty === undefined && input.rowQuantityConfigured) {
    const rowQty = parseDecimalNumber(winner.candidate.quantity, { allowCurrencyAndCommas: true })
    if (rowQty === undefined || rowQty <= 0) {
      return {
        status: 'noMatch',
        reason: `Row quantity for "${rawBarcode}" must be a number greater than zero. Fix the row data or scan again.`,
        matchCount: 0,
      }
    }
    quantity = rowQty
  }
  return {
    status: 'matched',
    row: winner.candidate.row,
    matchedKey: winner.key,
    resolvedBarcode: lookupValue,
    quantity,
  }
}
