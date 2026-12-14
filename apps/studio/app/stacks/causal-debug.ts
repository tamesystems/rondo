import type { EnterpriseOne } from '@tamesystems/rondo-host'
import {
  evaluatePredicate,
  getBlockChildLists,
  type BindingExpr,
  type EvalContext,
  type PredicateExpr,
  type StackBlock,
  type StackCard,
  type StackSelection,
  type StackSpec,
} from '@tamesystems/rondo-stacks'

import type { SimulatorCallTrace } from './RunSimulatorBar.tsx'

// Pure causal-debugging, predicate explanation, state-diff, and payload-redaction helpers for
// Studio's Run-mode Debugger and Selection-Aware Copilot.

export interface PredicateTraceEntry {
  readonly id: string
  readonly targetLabel: string
  readonly kind: 'visible' | 'disabled' | 'cardGuard' | 'resourceEnabled'
  readonly matched: boolean
  readonly summary: string
  readonly selection: StackSelection
}

export interface StateDiffEntry {
  readonly key: string
  readonly change: 'added' | 'changed' | 'removed'
  readonly summary: string
}

const MAX_DIFF_KEYS = 8

function formatObjectExprShort(
  expr: Exclude<BindingExpr, string | number | boolean | null>,
): string {
  const keys: readonly (readonly [string, (v: unknown) => string])[] = [
    ['$state', (v) => String(v)],
    ['$item', (v) => `item.${String(v)}`],
    ['$user', (v) => `user.${String(v)}`],
    ['$template', (v) => String(v)],
    ['$count', (v) => `count(${typeof v === 'string' ? v : (v as { from: string }).from})`],
    [
      '$sum',
      (v) =>
        `sum(${(v as { from: string; field: string }).from}.${(v as { from: string; field: string }).field})`,
    ],
    ['$find', (v) => `find(${(v as { from: string }).from})`],
    ['$math', (v) => `math(${(v as { op: string }).op})`],
    ['$derived', (v) => `derived.${String(v)}`],
    ['$tag', (v) => `tag(${String(v)})`],
    ['$tagQuality', (v) => `tagQuality(${String(v)})`],
    ['$step', (v) => `step.${String(v)}`],
  ]
  const record = expr as Readonly<Record<string, unknown>>
  for (const [key, fmt] of keys) {
    if (key in record) {
      return fmt(record[key])
    }
  }
  return '$today' in record ? 'today()' : 'cond(…)'
}

function formatExprShort(expr: BindingExpr): string {
  if (expr === null) {
    return 'null'
  }
  if (typeof expr === 'string') {
    return `"${expr}"`
  }
  if (typeof expr === 'number' || typeof expr === 'boolean') {
    return String(expr)
  }
  return formatObjectExprShort(expr)
}

function describeLeafPredicate(
  pred: Exclude<
    PredicateExpr,
    | { readonly left: BindingExpr }
    | { readonly clauses: readonly PredicateExpr[] }
    | { readonly clause: PredicateExpr }
  >,
): string {
  switch (pred.op) {
    case 'empty':
      return `${formatExprShort(pred.value)} is empty`
    case 'nonEmpty':
      return `${formatExprShort(pred.value)} is non-empty`
    case 'hasRole':
      return `user has role "${pred.role}"`
    case 'hasEntitlement':
      return `operator has entitlement "${pred.entitlement}"`
    case 'tagGood':
      return `PLC tag "${pred.tag}" quality is Good`
    case 'in':
      return `${formatExprShort(pred.value)} in [${pred.list.map(String).join(', ')}]`
    case 'some':
      return `some(${pred.from}: ${describePredicate(pred.where)})`
    case 'every':
      return `every(${pred.from}: ${describePredicate(pred.where)})`
  }
}

export function describePredicate(pred: PredicateExpr): string {
  if ('left' in pred) {
    return `${formatExprShort(pred.left)} ${pred.op} ${formatExprShort(pred.right)}`
  }
  if ('clauses' in pred) {
    return pred.clauses.map(describePredicate).join(pred.op === 'and' ? ' AND ' : ' OR ')
  }
  if ('clause' in pred) {
    return `NOT (${describePredicate(pred.clause)})`
  }
  return describeLeafPredicate(pred)
}

function explainPredicateWithStatus(pred: PredicateExpr, matched: boolean): string {
  if (!('left' in pred)) {
    if (pred.op === 'nonEmpty') {
      const target = formatExprShort(pred.value)
      return matched ? `${target} is set` : `Needs ${target} · currently empty`
    }
    if (pred.op === 'empty') {
      const target = formatExprShort(pred.value)
      return matched ? `${target} is empty (matches rule)` : `Shown only when ${target} is empty`
    }
  }
  return describePredicate(pred)
}

function pushPredicateEntry(
  out: PredicateTraceEntry[],
  entry: Omit<PredicateTraceEntry, 'matched' | 'summary'>,
  pred: PredicateExpr | undefined,
  ctx: EvalContext,
): void {
  if (pred === undefined) {
    return
  }
  const matched = evaluatePredicate(pred, ctx)
  out.push({
    ...entry,
    matched,
    summary: explainPredicateWithStatus(pred, matched),
  })
}

function collectButtonPredicates(
  cardId: string,
  blockId: string,
  buttons: readonly {
    readonly id: string
    readonly label: string
    readonly visible?: PredicateExpr | undefined
    readonly disabled?: PredicateExpr | undefined
  }[],
  ctx: EvalContext,
  out: PredicateTraceEntry[],
): void {
  for (const btn of buttons) {
    const selection: StackSelection = { kind: 'action', cardId, blockId, buttonId: btn.id }
    pushPredicateEntry(
      out,
      {
        id: `${blockId}:${btn.id}:vis`,
        targetLabel: `Button "${btn.label}"`,
        kind: 'visible',
        selection,
      },
      btn.visible,
      ctx,
    )
    pushPredicateEntry(
      out,
      {
        id: `${blockId}:${btn.id}:dis`,
        targetLabel: `Button "${btn.label}"`,
        kind: 'disabled',
        selection,
      },
      btn.disabled,
      ctx,
    )
  }
}

function collectBlockPredicates(
  cardId: string,
  blocks: readonly StackBlock[],
  ctx: EvalContext,
  out: PredicateTraceEntry[],
): void {
  for (const block of blocks) {
    const blockSel: StackSelection = { kind: 'block', cardId, blockId: block.id }
    const rawTitle = 'title' in block ? block.title : undefined
    const label = typeof rawTitle === 'string' && rawTitle.trim() !== '' ? rawTitle : block.kind
    pushPredicateEntry(
      out,
      {
        id: `${block.id}:vis`,
        targetLabel: `Block "${label}"`,
        kind: 'visible',
        selection: blockSel,
      },
      block.visible,
      ctx,
    )
    if (block.kind === 'form') {
      collectButtonPredicates(cardId, block.id, block.actions, ctx, out)
      for (const field of block.fields) {
        const fieldSel: StackSelection = {
          kind: 'field',
          cardId,
          formId: block.id,
          fieldId: field.id,
        }
        pushPredicateEntry(
          out,
          {
            id: `${block.id}:${field.id}:vis`,
            targetLabel: `Field "${field.label}"`,
            kind: 'visible',
            selection: fieldSel,
          },
          field.visible,
          ctx,
        )
        pushPredicateEntry(
          out,
          {
            id: `${block.id}:${field.id}:dis`,
            targetLabel: `Field "${field.label}"`,
            kind: 'disabled',
            selection: fieldSel,
          },
          field.disabled,
          ctx,
        )
      }
    } else if (block.kind === 'actions') {
      collectButtonPredicates(cardId, block.id, block.buttons, ctx, out)
    } else {
      for (const child of getBlockChildLists(block)) {
        collectBlockPredicates(cardId, child.blocks, ctx, out)
      }
    }
  }
}

/** Evaluates all visible, disabled, card guard, and resource predicates on the active card. */
export function collectCardPredicateTraces(options: {
  readonly spec: StackSpec
  readonly cardId?: string | undefined
  readonly state: Readonly<Record<string, unknown>>
  readonly user: EnterpriseOne['user']
  readonly roles?: readonly string[] | undefined
}): readonly PredicateTraceEntry[] {
  const card: StackCard | undefined =
    options.spec.cards.find((c) => c.id === options.cardId) ??
    options.spec.cards.find((c) => c.id === options.spec.initialCard) ??
    options.spec.cards[0]
  if (card === undefined) {
    return []
  }
  const ctx: EvalContext = {
    state: options.state,
    user: options.user,
    roles: options.roles,
    tagSpecs: options.spec.tags,
  }
  const out: PredicateTraceEntry[] = []
  for (const c of options.spec.cards) {
    pushPredicateEntry(
      out,
      {
        id: `card:${c.id}:guard`,
        targetLabel: `Card "${c.title}" guard`,
        kind: 'cardGuard',
        selection: { kind: 'card', cardId: c.id },
      },
      c.guard?.allow,
      ctx,
    )
  }
  for (const [resKey, res] of Object.entries(options.spec.resources ?? {})) {
    pushPredicateEntry(
      out,
      {
        id: `res:${resKey}:enabled`,
        targetLabel: `Resource "${resKey}"`,
        kind: 'resourceEnabled',
        selection: { kind: 'stack' },
      },
      res.enabled,
      ctx,
    )
  }
  collectBlockPredicates(card.id, card.blocks, ctx, out)
  return out
}

function summarizeDiffVal(val: unknown): string {
  if (Array.isArray(val)) {
    return `[${val.length} ${val.length === 1 ? 'row' : 'rows'}]`
  }
  if (typeof val === 'object' && val !== null) {
    return `{${Object.keys(val as Record<string, unknown>).length} keys}`
  }
  if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
    const str = String(val)
    return str.length > 24 ? `${str.slice(0, 23)}…` : str || '(empty)'
  }
  return '(empty)'
}

/** Computes a bounded top-level state diff between two live state snapshots. */
export function computeStateDiff(
  before: Readonly<Record<string, unknown>> | undefined,
  after: Readonly<Record<string, unknown>> | undefined,
): readonly StateDiffEntry[] {
  const prev = before ?? {}
  const next = after ?? {}
  const keys = new Set([...Object.keys(prev), ...Object.keys(next)])
  const diffs: StateDiffEntry[] = []
  for (const key of keys) {
    if (key.startsWith('__')) {
      continue
    }
    const hadPrev = Object.prototype.hasOwnProperty.call(prev, key)
    const hasNext = Object.prototype.hasOwnProperty.call(next, key)
    if (!hadPrev && hasNext) {
      diffs.push({ key, change: 'added', summary: summarizeDiffVal(next[key]) })
    } else if (hadPrev && !hasNext) {
      diffs.push({ key, change: 'removed', summary: 'removed' })
    } else if (JSON.stringify(prev[key]) !== JSON.stringify(next[key])) {
      diffs.push({ key, change: 'changed', summary: summarizeDiffVal(next[key]) })
    }
    if (diffs.length >= MAX_DIFF_KEYS) {
      break
    }
  }
  return diffs
}

const SAFE_META_KEYS = new Set([
  'jde__status',
  'status',
  'mode',
  'orchestration',
  'durationMs',
  'rowCount',
  'code',
  'severity',
  'exception',
  'dryRun',
  'targetName',
  'targetType',
])

function redactObjectRecord(record: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(record)) {
    out[k] = redactBusinessValue(v, k)
  }
  return out
}

/** Recursively redacts live JDE row/business values while preserving schema keys, types, and status codes. */
export function redactBusinessValue(value: unknown, keyHint?: string): unknown {
  if (value === null || value === undefined || typeof value === 'boolean') {
    return value
  }
  if (keyHint !== undefined && SAFE_META_KEYS.has(keyHint)) {
    return value
  }
  if (typeof value === 'number') {
    return 0
  }
  if (typeof value === 'string') {
    return value === '' ? '' : `<redacted:${keyHint ?? 'string'}>`
  }
  if (Array.isArray(value)) {
    return value.slice(0, 2).map((item) => redactBusinessValue(item))
  }
  if (typeof value === 'object') {
    return redactObjectRecord(value as Record<string, unknown>)
  }
  return '<redacted>'
}

/** Builds a safe, redacted replayable JSON fixture from traces + state (zero live business values). */
export function buildRedactedReplayFixture(options: {
  readonly specId: string
  readonly cardId?: string | undefined
  readonly traces: readonly SimulatorCallTrace[]
  readonly liveState?: Readonly<Record<string, unknown>> | undefined
}): Readonly<Record<string, unknown>> {
  return {
    schema: 'rondo.replay-fixture.v1',
    redacted: true,
    specId: options.specId,
    ...(options.cardId ? { cardId: options.cardId } : {}),
    stateShape: redactBusinessValue(options.liveState ?? {}),
    traces: options.traces.slice(0, 10).map((trace) => ({
      time: trace.time,
      orchestration: trace.orchestration,
      mode: trace.mode,
      status: trace.status,
      durationMs: trace.durationMs,
      rowCount: trace.rowCount,
      inputs: redactBusinessValue(trace.inputs),
      reply: trace.reply !== undefined ? redactBusinessValue(trace.reply) : undefined,
      errorMessage: trace.errorMessage ? 'Redacted runtime error' : undefined,
    })),
  }
}
