import {
  decideCollectionAction,
  type CollectionMutationResult,
  type ResolvedCollectionInput,
} from './collections-decision.ts'
import { evaluateExpr, evaluatePredicate, evaluateText, type EvalContext } from './eval.ts'
import { buildRowIdentityKey } from './identity-key.ts'
import type { BindingExpr, StackAction } from './spec.ts'

export {
  buildRowIdentityKey,
  decideCollectionAction,
  type CollectionMutationResult,
  type ResolvedCollectionInput,
}

// Expression-evaluating `resolve*` adapter for declarative `collection` actions.
// Evaluates value expressions, duplicate messages, and `where` predicates via `./eval.ts`, then
// delegates all identity validation, duplicate handling, decimal-safe merges, and row caps to the
// pure Tier-0 kernel `decideCollectionAction` (`./collections-decision.ts`).

export type CollectionAction = Extract<StackAction, { type: 'collection' }>

function evaluateRowValues(
  values: Readonly<Record<string, BindingExpr>> | undefined,
  ctx: EvalContext,
): Record<string, unknown> {
  if (values === undefined) {
    return {}
  }
  return Object.fromEntries(
    Object.entries(values).map(([key, expr]) => [key, evaluateExpr(expr, ctx)] as const),
  )
}

function resolveCandidate(
  action: CollectionAction,
  ctx: EvalContext,
): Readonly<Record<string, unknown>> {
  return action.values !== undefined && Object.keys(action.values).length > 0
    ? evaluateRowValues(action.values, ctx)
    : (ctx.item ?? {})
}

/** Evaluates `collection` action expressions and predicates into a pure `ResolvedCollectionInput`. */
export function resolveCollectionInput(
  currentRows: readonly Record<string, unknown>[],
  action: CollectionAction,
  ctx: EvalContext,
): ResolvedCollectionInput {
  if (action.op === 'clear') {
    return { op: 'clear' }
  }
  if (action.op === 'append' || action.op === 'upsert') {
    return {
      op: action.op,
      incoming: evaluateRowValues(action.values, ctx),
      identity: action.identity,
      onDuplicate: action.onDuplicate,
      duplicateMessage: action.duplicateMessage
        ? evaluateText(action.duplicateMessage, ctx).trim()
        : undefined,
      mergeSumKeys: action.mergeSumKeys,
      max: action.max,
    }
  }
  const where = action.where
  const predicateMatches =
    where !== undefined
      ? currentRows.map((row) => evaluatePredicate(where, { ...ctx, item: row }))
      : undefined
  const candidate = resolveCandidate(action, ctx)
  if (action.op === 'remove') {
    return {
      op: 'remove',
      identity: action.identity,
      candidate,
      predicateMatches,
    }
  }
  return {
    op: 'patch',
    identity: action.identity,
    candidate,
    predicateMatches,
    rowPatches: currentRows.map((row) => evaluateRowValues(action.values, { ...ctx, item: row })),
    mergeSumKeys: action.mergeSumKeys,
  }
}

/** Applies a declarative `collection` action (`append`, `upsert`, `patch`, `remove`, `clear`) purely. */
export function applyCollectionAction(
  currentRows: readonly Record<string, unknown>[],
  action: CollectionAction,
  ctx: EvalContext,
): CollectionMutationResult {
  return decideCollectionAction(currentRows, resolveCollectionInput(currentRows, action, ctx))
}
