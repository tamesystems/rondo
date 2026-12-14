import {
  evaluatePredicate,
  evaluateText,
  formatDisplayValue,
  readPath,
  type EvalContext,
} from './eval.ts'
import type { StackAction } from './spec.ts'
import { parseDecimalNumber } from './values.ts'

// Pure context-aware scan-to-line matcher (`scanMatch`) supporting multi-key barcode lookup,
// optional pack/UPC conversion tables, row filter predicates, and `first` vs `unique` pick rules.

export type ScanMatchAction = Extract<StackAction, { type: 'scanMatch' }>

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

function toRecordRows(raw: unknown): readonly Readonly<Record<string, unknown>>[] {
  if (!Array.isArray(raw)) {
    return []
  }
  return raw.filter(
    (entry): entry is Readonly<Record<string, unknown>> =>
      typeof entry === 'object' && entry !== null && !Array.isArray(entry),
  )
}

function normalizeScanToken(raw: unknown): string {
  return formatDisplayValue(raw).trim().toUpperCase()
}

type PackConversionResult =
  | {
      readonly status: 'resolved'
      readonly lookupValue: string
      readonly packQty?: number | undefined
    }
  | { readonly status: 'ambiguous'; readonly matchCount: number }

function resolvePackConversion(
  barcode: string,
  action: ScanMatchAction,
  ctx: EvalContext,
): PackConversionResult {
  const { packTablePath, packBarcodeKey, packItemKey, packQtyKey } = action
  if (!packTablePath || !packBarcodeKey || !packItemKey) {
    return { status: 'resolved', lookupValue: barcode }
  }
  const needle = normalizeScanToken(barcode)
  const packs = toRecordRows(readPath(ctx.state, packTablePath))
  const hits = packs.filter((pack) => normalizeScanToken(readPath(pack, packBarcodeKey)) === needle)
  const hit = hits[0]
  if (hit === undefined) {
    return { status: 'resolved', lookupValue: barcode }
  }
  if (action.pick === 'unique' && hits.length > 1) {
    return { status: 'ambiguous', matchCount: hits.length }
  }
  const mappedItem = formatDisplayValue(readPath(hit, packItemKey)).trim()
  const packQty = packQtyKey
    ? parseDecimalNumber(readPath(hit, packQtyKey), { allowCurrencyAndCommas: true })
    : undefined
  return {
    status: 'resolved',
    lookupValue: mappedItem !== '' ? mappedItem : barcode,
    packQty,
  }
}

function findMatchingKey(
  row: Readonly<Record<string, unknown>>,
  keys: readonly string[],
  normalizedNeedle: string,
): string | undefined {
  for (const key of keys) {
    if (normalizeScanToken(readPath(row, key)) === normalizedNeedle) {
      return key
    }
  }
  return undefined
}

function collectScanMatches(
  rows: readonly Readonly<Record<string, unknown>>[],
  action: ScanMatchAction,
  normalizedNeedle: string,
  ctx: EvalContext,
): readonly { readonly row: Readonly<Record<string, unknown>>; readonly key: string }[] {
  const matches: { readonly row: Readonly<Record<string, unknown>>; readonly key: string }[] = []
  for (const row of rows) {
    const matchedKey = findMatchingKey(row, action.keys, normalizedNeedle)
    if (matchedKey === undefined) {
      continue
    }
    if (action.where !== undefined && !evaluatePredicate(action.where, { ...ctx, item: row })) {
      continue
    }
    matches.push({ row, key: matchedKey })
  }
  return matches
}

/** Matches a scanned barcode against loaded rows (and optional pack conversion table) purely. */
export function evaluateScanMatch(
  action: ScanMatchAction,
  ctx: EvalContext,
  fallbackBarcode?: string,
): ScanMatchResult {
  const rawBarcode =
    action.value !== undefined
      ? evaluateText(action.value, ctx).trim()
      : (fallbackBarcode?.trim() ?? '')
  if (rawBarcode === '') {
    return { status: 'noMatch', reason: 'Scanned barcode is empty.', matchCount: 0 }
  }
  const packConversion = resolvePackConversion(rawBarcode, action, ctx)
  if (packConversion.status === 'ambiguous') {
    return {
      status: 'ambiguous',
      reason: `Scanned value "${rawBarcode}" matched ${packConversion.matchCount} pack conversions; select the exact line.`,
      matchCount: packConversion.matchCount,
    }
  }
  const { lookupValue, packQty } = packConversion
  const matches = collectScanMatches(
    toRecordRows(readPath(ctx.state, action.rowsPath)),
    action,
    normalizeScanToken(lookupValue),
    ctx,
  )
  const winner = matches[0]
  if (winner === undefined) {
    return {
      status: 'noMatch',
      reason: `No line matched scanned value "${rawBarcode}".`,
      matchCount: 0,
    }
  }
  if (action.pick === 'unique' && matches.length > 1) {
    return {
      status: 'ambiguous',
      reason: `Scanned value "${rawBarcode}" matched ${matches.length} lines; select the exact line.`,
      matchCount: matches.length,
    }
  }
  const fromRowQty =
    packQty === undefined && action.quantityFrom !== undefined
      ? parseDecimalNumber(readPath(winner.row, action.quantityFrom), {
          allowCurrencyAndCommas: true,
        })
      : undefined
  return {
    status: 'matched',
    row: winner.row,
    matchedKey: winner.key,
    resolvedBarcode: lookupValue,
    quantity: packQty ?? fromRowQty,
  }
}
