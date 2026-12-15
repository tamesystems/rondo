import { evaluateExpr, evaluatePredicate, readPath, type EvalContext } from './eval.ts'
import {
  decideScanMatch,
  type ResolvedPackConversionEntry,
  type ResolvedScanCandidateRow,
  type ResolvedScanKeyValue,
  type ResolvedScanMatchInput,
  type ScanMatchResult,
} from './scan-match-decision.ts'
import type { StackAction } from './spec.ts'

export {
  decideScanMatch,
  type ResolvedPackConversionEntry,
  type ResolvedScanCandidateRow,
  type ResolvedScanKeyValue,
  type ResolvedScanMatchInput,
  type ScanMatchResult,
}

// Expression-evaluating `resolve*` adapter for `scanMatch` actions.
// Resolves state paths, text bindings, and `where` predicates via `./eval.ts`, then delegates
// all barcode normalization, pack conversion, pick-uniqueness, and quantity decisions to
// the pure Tier-0 kernel `decideScanMatch` (`./scan-match-decision.ts`).

export type ScanMatchAction = Extract<StackAction, { type: 'scanMatch' }>

function toRecordRows(raw: unknown): readonly Readonly<Record<string, unknown>>[] {
  if (!Array.isArray(raw)) {
    return []
  }
  return raw.filter(
    (entry): entry is Readonly<Record<string, unknown>> =>
      typeof entry === 'object' && entry !== null && !Array.isArray(entry),
  )
}

function resolvePackEntries(
  action: ScanMatchAction,
  ctx: EvalContext,
): readonly ResolvedPackConversionEntry[] {
  const { packTablePath, packBarcodeKey, packItemKey, packQtyKey } = action
  if (!packTablePath || !packBarcodeKey || !packItemKey) {
    return []
  }
  return toRecordRows(readPath(ctx.state, packTablePath)).map((pack) => ({
    barcode: readPath(pack, packBarcodeKey),
    item: readPath(pack, packItemKey),
    quantity: packQtyKey ? readPath(pack, packQtyKey) : undefined,
  }))
}

/** Evaluates `scanMatch` expressions and paths into a pure `ResolvedScanMatchInput`. */
export function resolveScanMatchInput(
  action: ScanMatchAction,
  ctx: EvalContext,
  fallbackBarcode?: string,
): ResolvedScanMatchInput {
  const rawBarcode: unknown =
    action.value !== undefined ? evaluateExpr(action.value, ctx) : fallbackBarcode
  const packEntries = resolvePackEntries(action, ctx)
  const rows: ResolvedScanCandidateRow[] = toRecordRows(readPath(ctx.state, action.rowsPath)).map(
    (row) => ({
      row,
      keyValues: action.keys.map((key) => ({ key, value: readPath(row, key) })),
      eligible:
        action.where === undefined ? true : evaluatePredicate(action.where, { ...ctx, item: row }),
      quantity: action.quantityFrom !== undefined ? readPath(row, action.quantityFrom) : undefined,
    }),
  )
  return {
    rawBarcode,
    pick: action.pick ?? 'first',
    packEntries,
    packQuantityConfigured: action.packQtyKey !== undefined,
    rowQuantityConfigured: action.quantityFrom !== undefined,
    rows,
  }
}

/** Matches a scanned barcode against loaded rows (and optional pack conversion table) purely. */
export function evaluateScanMatch(
  action: ScanMatchAction,
  ctx: EvalContext,
  fallbackBarcode?: string,
): ScanMatchResult {
  return decideScanMatch(resolveScanMatchInput(action, ctx, fallbackBarcode))
}
