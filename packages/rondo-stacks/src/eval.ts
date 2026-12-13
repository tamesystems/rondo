import { assertNever, jdeEquals, type EnterpriseUser } from '@tamesystems/rondo-host'

import type { TagQuality, TagSnapshot } from './ignition-tags.ts'
import type { BindingExpr, PredicateExpr, TagBindingSpec } from './spec.ts'

// Zero-dependency, strict-CSP-safe evaluator for Tier 1 declarative bindings and predicates.
// Never uses `eval` or `new Function`, and blocks prototype-chain traversal on every path lookup.

export interface EvalContext {
  readonly state: Readonly<Record<string, unknown>>
  readonly user: EnterpriseUser
  readonly roles?: readonly string[] | undefined
  readonly item?: Readonly<Record<string, unknown>> | undefined
  readonly lastResponse?: unknown
  /** Live OPC-UA / PLC tag values & quality codes supplied by Ignition Perspective or Studio simulator. */
  readonly tags?: TagSnapshot | undefined
  /** Declared tag metadata from `StackSpec.tags` (used to enforce `requireGoodQuality`). */
  readonly tagSpecs?: Readonly<Record<string, TagBindingSpec>> | undefined
  /** Completed durable transaction step outputs addressable via `{ $step: 'stepId.field' }`. */
  readonly steps?: Readonly<Record<string, unknown>> | undefined
  /** Optional clock override for deterministic `$today` / `{{today}}` evaluation in tests. */
  readonly now?: Date | undefined
}

const FORBIDDEN_SEGMENTS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype'])
const TEMPLATE_TOKEN = /\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g

/** Reads a dot-separated path safely without crossing prototype properties. */
export function readPath(source: unknown, path: string): unknown {
  if (path.trim() === '') {
    return source
  }
  let current: unknown = source
  for (const segment of path.split('.')) {
    if (FORBIDDEN_SEGMENTS.has(segment) || current === null || current === undefined) {
      return undefined
    }
    if (Array.isArray(current)) {
      const index = Number(segment)
      if (!Number.isInteger(index) || index < 0 || index >= current.length) {
        return undefined
      }
      current = current[index]
    } else if (typeof current === 'object') {
      const record = current as Record<string, unknown>
      if (!Object.hasOwn(record, segment)) {
        return undefined
      }
      current = record[segment]
    } else {
      return undefined
    }
  }
  return current
}

function isEmptyValue(value: unknown): boolean {
  if (value === undefined || value === null) {
    return true
  }
  if (typeof value === 'string') {
    return value.trim() === ''
  }
  if (Array.isArray(value)) {
    return value.length === 0
  }
  return false
}

export function formatDisplayValue(value: unknown): string {
  if (value === undefined || value === null) {
    return ''
  }
  if (typeof value === 'string') {
    return value
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  return JSON.stringify(value)
}

/** Formats today (plus optional day offset) as ISO `YYYY-MM-DD` or JD Edwards 6-digit `CYYDDD` Julian. */
export function formatRelativeDate(
  offsetDays = 0,
  format: 'iso' | 'jdeJulian' = 'iso',
  now?: Date,
): string {
  const base = now ?? new Date()
  const shifted = new Date(base.getFullYear(), base.getMonth(), base.getDate() + offsetDays)
  const year = shifted.getFullYear()
  if (format === 'jdeJulian') {
    const startOfYear = new Date(year, 0, 1)
    const dayOfYear = Math.round((shifted.getTime() - startOfYear.getTime()) / 86_400_000) + 1
    const cyy = year - 1900
    return `${cyy}${String(dayOfYear).padStart(3, '0')}`
  }
  const mm = String(shifted.getMonth() + 1).padStart(2, '0')
  const dd = String(shifted.getDate()).padStart(2, '0')
  return `${year}-${mm}-${dd}`
}

function resolveTagQuality(tagKey: string, ctx: EvalContext): TagQuality {
  return ctx.tags?.[tagKey]?.quality ?? 'unknown'
}

function resolveTagValue(tagKey: string, ctx: EvalContext): unknown {
  const entry = ctx.tags?.[tagKey]
  if (entry === undefined) {
    return null
  }
  const requireGood = ctx.tagSpecs?.[tagKey]?.requireGoodQuality !== false
  if (requireGood && entry.quality !== 'good') {
    return null
  }
  return entry.value ?? null
}

function resolveTemplateToken(token: string, ctx: EvalContext): string {
  if (token === 'today') {
    return formatRelativeDate(0, 'iso', ctx.now)
  }
  if (token === 'today.julian') {
    return formatRelativeDate(0, 'jdeJulian', ctx.now)
  }
  if (token.startsWith('state.')) {
    return formatDisplayValue(readPath(ctx.state, token.slice('state.'.length)))
  }
  if (token.startsWith('item.')) {
    return formatDisplayValue(readPath(ctx.item, token.slice('item.'.length)))
  }
  if (token.startsWith('user.')) {
    return formatDisplayValue(readPath(ctx.user, token.slice('user.'.length)))
  }
  if (token.startsWith('response.')) {
    return formatDisplayValue(readPath(ctx.lastResponse, token.slice('response.'.length)))
  }
  if (token.startsWith('tag.')) {
    return formatDisplayValue(resolveTagValue(token.slice('tag.'.length), ctx))
  }
  if (token.startsWith('tagQuality.')) {
    return resolveTagQuality(token.slice('tagQuality.'.length), ctx)
  }
  if (token.startsWith('step.')) {
    return formatDisplayValue(readPath(ctx.steps, token.slice('step.'.length)))
  }
  return formatDisplayValue(readPath(ctx.state, token))
}

function compareNumbers(op: 'gt' | 'gte' | 'lt' | 'lte', left: unknown, right: unknown): boolean {
  const a = Number(left)
  const b = Number(right)
  if (Number.isNaN(a) || Number.isNaN(b)) {
    return false
  }
  switch (op) {
    case 'gt':
      return a > b
    case 'gte':
      return a >= b
    case 'lt':
      return a < b
    case 'lte':
      return a <= b
    default:
      return assertNever(op)
  }
}

function evaluateComputedObjectExpr(
  expr: Exclude<
    BindingExpr,
    | string
    | number
    | boolean
    | null
    | { readonly $state: string }
    | { readonly $user: string }
    | { readonly $item: string }
    | { readonly $template: string }
  >,
  ctx: EvalContext,
): unknown {
  if ('$count' in expr) {
    const target = readPath(ctx.state, expr.$count)
    return Array.isArray(target) ? target.length : 0
  }
  if ('$today' in expr) {
    return formatRelativeDate(expr.$today.offsetDays ?? 0, expr.$today.format ?? 'iso', ctx.now)
  }
  if ('$tag' in expr) {
    return resolveTagValue(expr.$tag, ctx)
  }
  if ('$tagQuality' in expr) {
    return resolveTagQuality(expr.$tagQuality, ctx)
  }
  if ('$step' in expr) {
    return readPath(ctx.steps, expr.$step)
  }
  if ('$cond' in expr) {
    return evaluatePredicate(expr.$cond, ctx)
      ? evaluateExpr(expr.whenTrue, ctx)
      : evaluateExpr(expr.whenFalse, ctx)
  }
  return assertNever(expr)
}

function evaluateObjectExpr(
  expr: Exclude<BindingExpr, string | number | boolean | null>,
  ctx: EvalContext,
): unknown {
  if ('$state' in expr) {
    return readPath(ctx.state, expr.$state)
  }
  if ('$user' in expr) {
    return ctx.user[expr.$user]
  }
  if ('$item' in expr) {
    return readPath(ctx.item, expr.$item)
  }
  if ('$template' in expr) {
    return expr.$template.replaceAll(TEMPLATE_TOKEN, (_, token: string) =>
      resolveTemplateToken(token, ctx),
    )
  }
  return evaluateComputedObjectExpr(expr, ctx)
}

export function evaluateExpr(expr: BindingExpr, ctx: EvalContext): unknown {
  if (expr === null || typeof expr !== 'object') {
    return expr
  }
  return evaluateObjectExpr(expr, ctx)
}

export function evaluateText(expr: BindingExpr, ctx: EvalContext): string {
  return formatDisplayValue(evaluateExpr(expr, ctx))
}

function evaluateBinaryPredicate(
  predicate: Extract<PredicateExpr, { readonly left: BindingExpr }>,
  ctx: EvalContext,
): boolean {
  if (predicate.op === 'eq') {
    return jdeEquals(evaluateExpr(predicate.left, ctx), evaluateExpr(predicate.right, ctx))
  }
  if (predicate.op === 'ne') {
    return !jdeEquals(evaluateExpr(predicate.left, ctx), evaluateExpr(predicate.right, ctx))
  }
  if (predicate.op === 'contains') {
    return evaluateText(predicate.left, ctx)
      .toLowerCase()
      .includes(evaluateText(predicate.right, ctx).toLowerCase())
  }
  if (predicate.op === 'startsWith') {
    return evaluateText(predicate.left, ctx)
      .toLowerCase()
      .startsWith(evaluateText(predicate.right, ctx).toLowerCase())
  }
  if (predicate.op === 'endsWith') {
    return evaluateText(predicate.left, ctx)
      .toLowerCase()
      .endsWith(evaluateText(predicate.right, ctx).toLowerCase())
  }
  return compareNumbers(
    predicate.op,
    evaluateExpr(predicate.left, ctx),
    evaluateExpr(predicate.right, ctx),
  )
}

function matchesJdeRole(requiredRole: string, activeRoles?: readonly string[]): boolean {
  const clean = requiredRole.trim().toUpperCase()
  if (clean === '' || clean === '*ALL') {
    return true
  }
  if (activeRoles === undefined || activeRoles.length === 0) {
    return false
  }
  return activeRoles.some((entry) => {
    const upper = entry.trim().toUpperCase()
    return upper === '*ALL' || upper === clean
  })
}

export function evaluatePredicate(predicate: PredicateExpr, ctx: EvalContext): boolean {
  if ('left' in predicate) {
    return evaluateBinaryPredicate(predicate, ctx)
  }
  switch (predicate.op) {
    case 'in': {
      const target = evaluateExpr(predicate.value, ctx)
      return predicate.list.some((candidate) => candidate === target)
    }
    case 'empty':
      return isEmptyValue(evaluateExpr(predicate.value, ctx))
    case 'nonEmpty':
      return !isEmptyValue(evaluateExpr(predicate.value, ctx))
    case 'hasRole':
      return matchesJdeRole(predicate.role, ctx.roles)
    case 'tagGood':
      return resolveTagQuality(predicate.tag, ctx) === 'good'
    case 'and':
      return predicate.clauses.every((clause) => evaluatePredicate(clause, ctx))
    case 'or':
      return predicate.clauses.some((clause) => evaluatePredicate(clause, ctx))
    case 'not':
      return !evaluatePredicate(predicate.clause, ctx)
    default:
      return assertNever(predicate)
  }
}
