import { formatDisplayValue, parseDecimalNumber } from './values.ts'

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
  readonly rawBarcode: string
  readonly pick: 'first' | 'unique'
  readonly packEntries: readonly ResolvedPackConversionEntry[]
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
  | {
      readonly status: 'resolved'
      readonly lookupValue: string
      readonly packQty?: number | undefined
    }
  | { readonly status: 'ambiguous'; readonly matchCount: number }

function normalizeScanToken(raw: unknown): string {
  return formatDisplayValue(raw).trim().toUpperCase()
}

function decidePackConversion(
  rawBarcode: string,
  pick: 'first' | 'unique',
  packEntries: readonly ResolvedPackConversionEntry[],
): PackConversionResult {
  const needle = normalizeScanToken(rawBarcode)
  const hits = packEntries.filter((pack) => normalizeScanToken(pack.barcode) === needle)
  const hit = hits[0]
  if (hit === undefined) {
    return { status: 'resolved', lookupValue: rawBarcode }
  }
  if (pick === 'unique' && hits.length > 1) {
    return { status: 'ambiguous', matchCount: hits.length }
  }
  const mappedItem = formatDisplayValue(hit.item).trim()
  const packQty = parseDecimalNumber(hit.quantity, { allowCurrencyAndCommas: true })
  return {
    status: 'resolved',
    lookupValue: mappedItem !== '' ? mappedItem : rawBarcode,
    packQty,
  }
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

/** Purely decides barcode-to-row match, pack conversion, quantity resolution, and ambiguity. */
export function decideScanMatch(input: ResolvedScanMatchInput): ScanMatchResult {
  const rawBarcode = input.rawBarcode.trim()
  if (rawBarcode === '') {
    return { status: 'noMatch', reason: 'Scanned barcode is empty.', matchCount: 0 }
  }
  const packConversion = decidePackConversion(rawBarcode, input.pick, input.packEntries)
  if (packConversion.status === 'ambiguous') {
    return {
      status: 'ambiguous',
      reason: `Scanned value "${rawBarcode}" matched ${packConversion.matchCount} pack conversions; select the exact line.`,
      matchCount: packConversion.matchCount,
    }
  }
  const { lookupValue, packQty } = packConversion
  const matches = collectScanMatches(input.rows, normalizeScanToken(lookupValue))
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
  const fromRowQty =
    packQty === undefined
      ? parseDecimalNumber(winner.candidate.quantity, { allowCurrencyAndCommas: true })
      : undefined
  return {
    status: 'matched',
    row: winner.candidate.row,
    matchedKey: winner.key,
    resolvedBarcode: lookupValue,
    quantity: packQty ?? fromRowQty,
  }
}
