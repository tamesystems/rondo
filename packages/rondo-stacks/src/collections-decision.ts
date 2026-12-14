import { buildRowIdentityKey } from './identity-key.ts'
import { decimalAdd, parseDecimalNumber } from './values.ts'

// Pure Tier-0 decision kernel for keyed collection reducers (`append`, `upsert`, `patch`,
// `remove`, `clear`). Zero `eval.ts`, host, or wall-clock dependencies: callers evaluate
// expressions and predicates in `resolveCollectionInput` (`./collections.ts`) and pass resolved
// values into `decideCollectionAction`.

export interface CollectionMutationResult {
  readonly ok: boolean
  readonly rows: readonly Record<string, unknown>[]
  readonly changed: boolean
  readonly matchedIndex?: number | undefined
  readonly error?: string | undefined
}

export type ResolvedCollectionInput =
  | { readonly op: 'clear' }
  | {
      readonly op: 'append' | 'upsert'
      readonly incoming: Readonly<Record<string, unknown>>
      readonly identity?: readonly string[] | undefined
      readonly onDuplicate?: 'reject' | 'merge' | undefined
      readonly duplicateMessage?: string | undefined
      readonly mergeSumKeys?: readonly string[] | undefined
      readonly max?: number | undefined
    }
  | {
      readonly op: 'remove'
      readonly identity?: readonly string[] | undefined
      readonly candidate?: Readonly<Record<string, unknown>> | undefined
      readonly predicateMatches?: readonly boolean[] | undefined
    }
  | {
      readonly op: 'patch'
      readonly identity?: readonly string[] | undefined
      readonly candidate?: Readonly<Record<string, unknown>> | undefined
      readonly predicateMatches?: readonly boolean[] | undefined
      readonly rowPatches: readonly Readonly<Record<string, unknown>>[]
      readonly mergeSumKeys?: readonly string[] | undefined
    }

const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype'])

function sanitizeRowRecord(record: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(record)) {
    if (!FORBIDDEN_KEYS.has(key)) {
      out[key] = value
    }
  }
  return out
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

function resolveRowSelection(
  currentRows: readonly Record<string, unknown>[],
  identity: readonly string[] | undefined,
  candidate: Readonly<Record<string, unknown>> | undefined,
  predicateMatches: readonly boolean[] | undefined,
): readonly boolean[] {
  if (predicateMatches !== undefined) {
    return currentRows.map((_, idx) => predicateMatches[idx] === true)
  }
  const keys = identity ?? []
  if (keys.length === 0 || candidate === undefined) {
    return currentRows.map(() => false)
  }
  const targetKey = buildRowIdentityKey(candidate, keys)
  if (targetKey === undefined) {
    return currentRows.map(() => false)
  }
  return currentRows.map((row) => buildRowIdentityKey(row, keys) === targetKey)
}

function decideDuplicateRow(
  currentRows: readonly Record<string, unknown>[],
  existing: Readonly<Record<string, unknown>>,
  matchedIndex: number,
  incoming: Readonly<Record<string, unknown>>,
  input: Extract<ResolvedCollectionInput, { readonly op: 'append' | 'upsert' }>,
): CollectionMutationResult {
  const duplicateMode = input.onDuplicate ?? (input.op === 'upsert' ? 'merge' : 'reject')
  if (duplicateMode === 'reject') {
    const customMsg = input.duplicateMessage?.trim() ?? ''
    return {
      ok: false,
      rows: currentRows,
      changed: false,
      matchedIndex,
      error: customMsg !== '' ? customMsg : 'That item is already in the list.',
    }
  }
  const merged = mergeRowValues(existing, incoming, input.mergeSumKeys)
  const nextRows = currentRows.map((row, idx) => (idx === matchedIndex ? merged : row))
  return { ok: true, rows: nextRows, changed: true, matchedIndex }
}

function decideAppendOrUpsert(
  currentRows: readonly Record<string, unknown>[],
  input: Extract<ResolvedCollectionInput, { readonly op: 'append' | 'upsert' }>,
): CollectionMutationResult {
  const incoming = sanitizeRowRecord(input.incoming)
  const identity = input.identity ?? []
  let targetKey: string | undefined
  if (identity.length > 0) {
    targetKey = buildRowIdentityKey(incoming, identity)
    if (targetKey === undefined) {
      return {
        ok: false,
        rows: currentRows,
        changed: false,
        error: `Item is missing required identity field(s): ${identity.join(', ')}.`,
      }
    }
  }
  const matchedIndex =
    targetKey !== undefined
      ? currentRows.findIndex((row) => buildRowIdentityKey(row, identity) === targetKey)
      : -1
  const existing = matchedIndex >= 0 ? currentRows[matchedIndex] : undefined
  if (existing !== undefined) {
    return decideDuplicateRow(currentRows, existing, matchedIndex, incoming, input)
  }
  if (input.max !== undefined && input.max >= 0 && currentRows.length >= input.max) {
    return {
      ok: false,
      rows: currentRows,
      changed: false,
      error: `Cannot add more than ${input.max} rows.`,
    }
  }
  return {
    ok: true,
    rows: [...currentRows, incoming],
    changed: true,
    matchedIndex: currentRows.length,
  }
}

function decidePatchOrRemove(
  currentRows: readonly Record<string, unknown>[],
  input: Extract<ResolvedCollectionInput, { readonly op: 'patch' | 'remove' }>,
): CollectionMutationResult {
  const selected = resolveRowSelection(
    currentRows,
    input.identity,
    input.candidate,
    input.predicateMatches,
  )
  if (input.op === 'remove') {
    const nextRows = currentRows.filter((_, idx) => !selected[idx])
    return { ok: true, rows: nextRows, changed: nextRows.length !== currentRows.length }
  }
  let changed = false
  const nextRows = currentRows.map((row, idx) => {
    if (!selected[idx]) {
      return row
    }
    changed = true
    return mergeRowValues(row, input.rowPatches[idx] ?? {}, input.mergeSumKeys)
  })
  return { ok: true, rows: nextRows, changed }
}

/** Purely decides a keyed collection mutation (`append`, `upsert`, `patch`, `remove`, `clear`). */
export function decideCollectionAction(
  currentRows: readonly Record<string, unknown>[],
  input: ResolvedCollectionInput,
): CollectionMutationResult {
  switch (input.op) {
    case 'clear':
      return { ok: true, rows: [], changed: currentRows.length > 0 }
    case 'append':
    case 'upsert':
      return decideAppendOrUpsert(currentRows, input)
    case 'patch':
    case 'remove':
      return decidePatchOrRemove(currentRows, input)
  }
}
