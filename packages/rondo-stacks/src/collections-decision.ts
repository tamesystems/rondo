import { buildRowIdentityKey } from './identity-key.ts'
import { addDecimal } from './values.ts'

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
const DEFAULT_DUPLICATE_MESSAGE = 'That item is already in the list.'

type MergeRowResult =
  | { readonly ok: true; readonly row: Record<string, unknown> }
  | { readonly ok: false; readonly error: string }

interface EditPlan {
  readonly rows: readonly Record<string, unknown>[]
  readonly modifiedIndices: ReadonlySet<number>
  readonly identity: readonly string[]
  readonly duplicateMessage: string
  readonly changed: boolean
  readonly matchedIndex?: number | undefined
  readonly failureMatchedIndex?: number | undefined
}

type PlanResult =
  | { readonly ok: true; readonly plan: EditPlan }
  | { readonly ok: false; readonly error: string; readonly matchedIndex?: number | undefined }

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
): MergeRowResult {
  const sumSet = new Set(mergeSumKeys ?? [])
  const merged: Record<string, unknown> = { ...existing }
  for (const [key, value] of Object.entries(incoming)) {
    if (FORBIDDEN_KEYS.has(key)) {
      continue
    }
    if (sumSet.has(key)) {
      const sum = addDecimal(existing[key], value, { allowCurrencyAndCommas: true })
      if (!sum.ok) {
        return {
          ok: false,
          error:
            sum.reason === 'non-finite'
              ? `Cannot sum non-finite value for "${key}".`
              : `Cannot sum non-numeric value for "${key}".`,
        }
      }
      merged[key] = sum.value
    } else {
      merged[key] = value
    }
  }
  return { ok: true, row: merged }
}

function validatePostWriteKeys(
  nextRows: readonly Record<string, unknown>[],
  modifiedIndices: ReadonlySet<number>,
  identity: readonly string[],
  duplicateError: string,
): string | undefined {
  if (identity.length === 0 || modifiedIndices.size === 0) {
    return undefined
  }
  const seen = new Set<string>()
  for (let idx = 0; idx < nextRows.length; idx += 1) {
    const row = nextRows[idx]
    if (row === undefined) {
      continue
    }
    const key = buildRowIdentityKey(row, identity)
    if (key === undefined) {
      if (modifiedIndices.has(idx)) {
        return `Item is missing required identity field(s): ${identity.join(', ')}.`
      }
      continue
    }
    if (seen.has(key)) {
      return duplicateError
    }
    seen.add(key)
  }
  return undefined
}

function validateFiniteEdit(
  nextRows: readonly Record<string, unknown>[],
  modifiedIndices: ReadonlySet<number>,
): string | undefined {
  for (const idx of modifiedIndices) {
    const row = nextRows[idx]
    if (row === undefined) {
      continue
    }
    for (const [key, value] of Object.entries(row)) {
      if (typeof value === 'number' && !Number.isFinite(value)) {
        return `Cannot store a non-finite value for "${key}".`
      }
    }
  }
  return undefined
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

function resolveDuplicateError(message: string | undefined): string {
  const trimmed = message?.trim() ?? ''
  return trimmed !== '' ? trimmed : DEFAULT_DUPLICATE_MESSAGE
}

function planFailure(error: string, matchedIndex?: number): PlanResult {
  return matchedIndex === undefined ? { ok: false, error } : { ok: false, error, matchedIndex }
}

function failureResult(
  currentRows: readonly Record<string, unknown>[],
  error: string,
  matchedIndex?: number,
): CollectionMutationResult {
  return {
    ok: false,
    rows: currentRows,
    changed: false,
    ...(matchedIndex === undefined ? {} : { matchedIndex }),
    error,
  }
}

function planMatchedRow(
  currentRows: readonly Record<string, unknown>[],
  existing: Readonly<Record<string, unknown>>,
  matchedIndex: number,
  incoming: Readonly<Record<string, unknown>>,
  identity: readonly string[],
  duplicateMessage: string,
  input: Extract<ResolvedCollectionInput, { readonly op: 'append' | 'upsert' }>,
): PlanResult {
  const duplicateMode = input.onDuplicate ?? (input.op === 'upsert' ? 'merge' : 'reject')
  if (duplicateMode === 'reject') {
    return planFailure(duplicateMessage, matchedIndex)
  }
  const merged = mergeRowValues(existing, incoming, input.mergeSumKeys)
  if (!merged.ok) {
    return planFailure(merged.error, matchedIndex)
  }
  return {
    ok: true,
    plan: {
      rows: currentRows.map((row, idx) => (idx === matchedIndex ? merged.row : row)),
      modifiedIndices: new Set([matchedIndex]),
      identity,
      duplicateMessage,
      changed: true,
      matchedIndex,
      failureMatchedIndex: matchedIndex,
    },
  }
}

function planAppendOrUpsert(
  currentRows: readonly Record<string, unknown>[],
  input: Extract<ResolvedCollectionInput, { readonly op: 'append' | 'upsert' }>,
): PlanResult {
  const incoming = sanitizeRowRecord(input.incoming)
  const identity = input.identity ?? []
  const duplicateMessage = resolveDuplicateError(input.duplicateMessage)
  let targetKey: string | undefined
  if (identity.length > 0) {
    targetKey = buildRowIdentityKey(incoming, identity)
    if (targetKey === undefined) {
      return planFailure(`Item is missing required identity field(s): ${identity.join(', ')}.`)
    }
  }
  const matchedIndex =
    targetKey !== undefined
      ? currentRows.findIndex((row) => buildRowIdentityKey(row, identity) === targetKey)
      : -1
  const existing = matchedIndex >= 0 ? currentRows[matchedIndex] : undefined
  if (existing !== undefined) {
    return planMatchedRow(
      currentRows,
      existing,
      matchedIndex,
      incoming,
      identity,
      duplicateMessage,
      input,
    )
  }
  if (input.max !== undefined && input.max >= 0 && currentRows.length >= input.max) {
    return planFailure(`Cannot add more than ${input.max} rows.`)
  }
  return {
    ok: true,
    plan: {
      rows: [...currentRows, incoming],
      modifiedIndices: new Set([currentRows.length]),
      identity,
      duplicateMessage,
      changed: true,
      matchedIndex: currentRows.length,
    },
  }
}

function planPatchOrRemove(
  currentRows: readonly Record<string, unknown>[],
  input: Extract<ResolvedCollectionInput, { readonly op: 'patch' | 'remove' }>,
): PlanResult {
  const selected = resolveRowSelection(
    currentRows,
    input.identity,
    input.candidate,
    input.predicateMatches,
  )
  if (input.op === 'remove') {
    const nextRows = currentRows.filter((_, idx) => !selected[idx])
    return {
      ok: true,
      plan: {
        rows: nextRows,
        modifiedIndices: new Set<number>(),
        identity: [],
        duplicateMessage: DEFAULT_DUPLICATE_MESSAGE,
        changed: nextRows.length !== currentRows.length,
      },
    }
  }
  const modifiedIndices = new Set<number>()
  const nextRows: Record<string, unknown>[] = []
  for (let idx = 0; idx < currentRows.length; idx += 1) {
    const row = currentRows[idx]
    if (row === undefined) {
      continue
    }
    if (!selected[idx]) {
      nextRows.push(row)
      continue
    }
    const merged = mergeRowValues(row, input.rowPatches[idx] ?? {}, input.mergeSumKeys)
    if (!merged.ok) {
      return planFailure(merged.error)
    }
    modifiedIndices.add(idx)
    nextRows.push(merged.row)
  }
  return {
    ok: true,
    plan: {
      rows: modifiedIndices.size === 0 ? currentRows : nextRows,
      modifiedIndices,
      identity: input.identity ?? [],
      duplicateMessage: DEFAULT_DUPLICATE_MESSAGE,
      changed: modifiedIndices.size > 0,
    },
  }
}

function planCollectionAction(
  currentRows: readonly Record<string, unknown>[],
  input: ResolvedCollectionInput,
): PlanResult {
  switch (input.op) {
    case 'clear':
      return {
        ok: true,
        plan: {
          rows: [],
          modifiedIndices: new Set<number>(),
          identity: [],
          duplicateMessage: DEFAULT_DUPLICATE_MESSAGE,
          changed: currentRows.length > 0,
        },
      }
    case 'append':
    case 'upsert':
      return planAppendOrUpsert(currentRows, input)
    case 'patch':
    case 'remove':
      return planPatchOrRemove(currentRows, input)
  }
}

function finalizeEdit(
  currentRows: readonly Record<string, unknown>[],
  plan: EditPlan,
): CollectionMutationResult {
  const validationError =
    validatePostWriteKeys(plan.rows, plan.modifiedIndices, plan.identity, plan.duplicateMessage) ??
    validateFiniteEdit(plan.rows, plan.modifiedIndices)
  if (validationError !== undefined) {
    return failureResult(currentRows, validationError, plan.failureMatchedIndex)
  }
  return {
    ok: true,
    rows: plan.rows,
    changed: plan.changed,
    ...(plan.matchedIndex === undefined ? {} : { matchedIndex: plan.matchedIndex }),
  }
}

/** Purely decides a keyed collection mutation (`append`, `upsert`, `patch`, `remove`, `clear`). */
export function decideCollectionAction(
  currentRows: readonly Record<string, unknown>[],
  input: ResolvedCollectionInput,
): CollectionMutationResult {
  const planned = planCollectionAction(currentRows, input)
  if (!planned.ok) {
    return failureResult(currentRows, planned.error, planned.matchedIndex)
  }
  return finalizeEdit(currentRows, planned.plan)
}
