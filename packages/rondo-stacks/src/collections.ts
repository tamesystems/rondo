import { evaluateExpr, evaluatePredicate, evaluateText, type EvalContext } from './eval.ts'
import { buildRowIdentityKey } from './identity-key.ts'
import type { StackAction } from './spec.ts'
import { decimalAdd, parseDecimalNumber } from './values.ts'

export { buildRowIdentityKey }

// Pure keyed collection reducer (`append`, `upsert`, `patch`, `remove`, `clear`) for declarative
// shop-floor staging carts, pick lists, receipts, and cycle counts. Preserves leading zeros on
// composite identity keys and performs decimal-safe merges without mutating caller arrays.

export type CollectionAction = Extract<StackAction, { type: 'collection' }>

export interface CollectionMutationResult {
  readonly ok: boolean
  readonly rows: readonly Record<string, unknown>[]
  readonly changed: boolean
  readonly matchedIndex?: number | undefined
  readonly error?: string | undefined
}

const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype'])

function evaluateRowValues(
  values: Readonly<Record<string, import('./spec.ts').BindingExpr>> | undefined,
  ctx: EvalContext,
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (values === undefined) {
    return out
  }
  for (const [key, expr] of Object.entries(values)) {
    if (FORBIDDEN_KEYS.has(key)) {
      continue
    }
    out[key] = evaluateExpr(expr, ctx)
  }
  return out
}

function findMatchingRowIndex(
  rows: readonly Record<string, unknown>[],
  identity: readonly string[] | undefined,
  candidate: Readonly<Record<string, unknown>>,
): number {
  if (identity === undefined || identity.length === 0) {
    return -1
  }
  const targetKey = buildRowIdentityKey(candidate, identity)
  if (targetKey === undefined) {
    return -1
  }
  return rows.findIndex((row) => buildRowIdentityKey(row, identity) === targetKey)
}

function mergeRowValues(
  existing: Readonly<Record<string, unknown>>,
  incoming: Readonly<Record<string, unknown>>,
  mergeSumKeys: readonly string[] | undefined,
): Record<string, unknown> {
  const sumSet = new Set(mergeSumKeys ?? [])
  const merged: Record<string, unknown> = { ...existing }
  for (const [key, value] of Object.entries(incoming)) {
    if (FORBIDDEN_KEYS.has(key)) {
      continue
    }
    if (sumSet.has(key)) {
      const prevNum = parseDecimalNumber(existing[key]) ?? 0
      const addNum = parseDecimalNumber(value) ?? 0
      merged[key] = decimalAdd(prevNum, addNum)
    } else {
      merged[key] = value
    }
  }
  return merged
}

function matchesSelection(
  row: Readonly<Record<string, unknown>>,
  action: CollectionAction,
  candidate: Readonly<Record<string, unknown>>,
  ctx: EvalContext,
): boolean {
  if (action.where !== undefined) {
    return evaluatePredicate(action.where, { ...ctx, item: row })
  }
  if (action.identity !== undefined && action.identity.length > 0) {
    const targetKey = buildRowIdentityKey(candidate, action.identity)
    return targetKey !== undefined && buildRowIdentityKey(row, action.identity) === targetKey
  }
  return false
}

function validateRequiredIdentity(
  incoming: Readonly<Record<string, unknown>>,
  identity: readonly string[] | undefined,
): string | undefined {
  if (identity === undefined || identity.length === 0) {
    return undefined
  }
  return buildRowIdentityKey(incoming, identity) === undefined
    ? `Item is missing required identity field(s): ${identity.join(', ')}.`
    : undefined
}

function applyAppendOrUpsert(
  currentRows: readonly Record<string, unknown>[],
  action: CollectionAction,
  ctx: EvalContext,
): CollectionMutationResult {
  const incoming = evaluateRowValues(action.values, ctx)
  const missingIdentityError = validateRequiredIdentity(incoming, action.identity)
  if (missingIdentityError !== undefined) {
    return {
      ok: false,
      rows: currentRows,
      changed: false,
      error: missingIdentityError,
    }
  }
  const matchedIndex = findMatchingRowIndex(currentRows, action.identity, incoming)
  if (matchedIndex >= 0) {
    const duplicateMode = action.onDuplicate ?? (action.op === 'upsert' ? 'merge' : 'reject')
    if (duplicateMode === 'reject') {
      const customMsg = action.duplicateMessage
        ? evaluateText(action.duplicateMessage, ctx).trim()
        : ''
      return {
        ok: false,
        rows: currentRows,
        changed: false,
        matchedIndex,
        error: customMsg || 'That item is already in the list.',
      }
    }
    const existing = currentRows[matchedIndex] ?? {}
    const merged = mergeRowValues(existing, incoming, action.mergeSumKeys)
    const nextRows = currentRows.map((row, idx) => (idx === matchedIndex ? merged : row))
    return { ok: true, rows: nextRows, changed: true, matchedIndex }
  }
  if (action.max !== undefined && action.max >= 0 && currentRows.length >= action.max) {
    return {
      ok: false,
      rows: currentRows,
      changed: false,
      error: `Cannot add more than ${action.max} rows.`,
    }
  }
  return {
    ok: true,
    rows: [...currentRows, incoming],
    changed: true,
    matchedIndex: currentRows.length,
  }
}

function applyPatchOrRemove(
  currentRows: readonly Record<string, unknown>[],
  action: CollectionAction,
  ctx: EvalContext,
): CollectionMutationResult {
  const evaluatedValues = evaluateRowValues(action.values, ctx)
  const candidate =
    action.values !== undefined && Object.keys(action.values).length > 0
      ? evaluatedValues
      : (ctx.item ?? {})
  if (action.op === 'remove') {
    const nextRows = currentRows.filter((row) => !matchesSelection(row, action, candidate, ctx))
    return { ok: true, rows: nextRows, changed: nextRows.length !== currentRows.length }
  }
  let changed = false
  const nextRows = currentRows.map((row) => {
    if (!matchesSelection(row, action, candidate, ctx)) {
      return row
    }
    changed = true
    const patchVals = evaluateRowValues(action.values, { ...ctx, item: row })
    return mergeRowValues(row, patchVals, action.mergeSumKeys)
  })
  return { ok: true, rows: nextRows, changed }
}

/** Applies a declarative `collection` action (`append`, `upsert`, `patch`, `remove`, `clear`) purely. */
export function applyCollectionAction(
  currentRows: readonly Record<string, unknown>[],
  action: CollectionAction,
  ctx: EvalContext,
): CollectionMutationResult {
  if (action.op === 'clear') {
    return { ok: true, rows: [], changed: currentRows.length > 0 }
  }
  if (action.op === 'append' || action.op === 'upsert') {
    return applyAppendOrUpsert(currentRows, action, ctx)
  }
  return applyPatchOrRemove(currentRows, action, ctx)
}
