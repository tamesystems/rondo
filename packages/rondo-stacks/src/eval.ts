import { assertNever, jdeEquals, type EnterpriseUser } from '@tamesystems/rondo-host'

import { classifyTemplateToken, TEMPLATE_TOKEN_RE } from './binding-refs.ts'
import {
  addExactDecimals,
  compareExactDecimals,
  formatExactDecimal,
  multiplyExactDecimals,
  parseExactDecimal,
  subExactDecimals,
  sumExactDecimals,
  type ExactDecimal,
} from './exact-field-codec.ts'
import type { HostOperatingContext } from './host-controller.ts'
import type { TagQuality, TagSnapshot } from './ignition-tags.ts'
import type { BindingExpr, PredicateExpr, TagBindingSpec, TodayExprSpec } from './spec.ts'
import {
  aggregate,
  decimalAdd,
  decimalDiv,
  decimalMul,
  decimalSub,
  formatDisplayValue,
  parseDecimal,
} from './values.ts'

export { formatDisplayValue }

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
  /** Named pure derived expressions declared in `StackSpec.derived`. */
  readonly derivedDefs?: Readonly<Record<string, BindingExpr>> | undefined
  /** Host-owned operating context (`branchPlant` preserving leading zeros, employee entitlements, workCenter). */
  readonly operatingContext?: HostOperatingContext | undefined
  /** Optional clock override for deterministic `$today` / `{{today}}` evaluation in tests. */
  readonly now?: Date | undefined
}

const FORBIDDEN_SEGMENTS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype'])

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

function resolveUserBindingField(field: string, ctx: EvalContext): unknown {
  if (field === 'branchPlant') {
    return ctx.operatingContext?.branchPlant?.trim() ?? ''
  }
  return readPath(ctx.user, field)
}

function resolveTemplateToken(token: string, ctx: EvalContext): string {
  const ref = classifyTemplateToken(token)
  switch (ref.kind) {
    case 'today':
      return formatRelativeDate(0, ref.julian ? 'jdeJulian' : 'iso', ctx.now)
    case 'state':
      return formatDisplayValue(readPath(ctx.state, ref.path))
    case 'item':
      return formatDisplayValue(readPath(ctx.item, ref.path))
    case 'user':
      return formatDisplayValue(resolveUserBindingField(ref.path, ctx))
    case 'response':
      return formatDisplayValue(readPath(ctx.lastResponse, ref.path))
    case 'step':
      return formatDisplayValue(readPath(ctx.steps, ref.path))
    case 'derived':
      return formatDisplayValue(evaluateDerived(ref.name, ctx))
    case 'tag':
      return formatDisplayValue(resolveTagValue(ref.key, ctx))
    case 'tagQuality':
      return resolveTagQuality(ref.key, ctx)
    default:
      return assertNever(ref)
  }
}

function applyOrderingOp(op: 'gt' | 'gte' | 'lt' | 'lte', cmp: number): boolean {
  switch (op) {
    case 'gt':
      return cmp > 0
    case 'gte':
      return cmp >= 0
    case 'lt':
      return cmp < 0
    case 'lte':
      return cmp <= 0
    default:
      return assertNever(op)
  }
}

function compareNumbers(op: 'gt' | 'gte' | 'lt' | 'lte', left: unknown, right: unknown): boolean {
  const exactLeft = parseExactDecimal(left, { allowCurrencyAndCommas: true })
  const exactRight = parseExactDecimal(right, { allowCurrencyAndCommas: true })
  if (exactLeft.kind === 'valid' && exactRight.kind === 'valid') {
    return applyOrderingOp(op, compareExactDecimals(exactLeft.value, exactRight.value))
  }
  const a = parseDecimal(left, { allowCurrencyAndCommas: true })
  const b = parseDecimal(right, { allowCurrencyAndCommas: true })
  if (a.kind !== 'number' || b.kind !== 'number') {
    return false
  }
  return applyOrderingOp(op, a.value - b.value)
}

const MAX_DERIVED_DEPTH = 16

function toEvalRowRecords(raw: unknown): readonly Readonly<Record<string, unknown>>[] {
  if (!Array.isArray(raw)) {
    return []
  }
  return raw.filter(
    (entry): entry is Readonly<Record<string, unknown>> =>
      typeof entry === 'object' && entry !== null && !Array.isArray(entry),
  )
}

function evaluateDerived(name: string, ctx: EvalContext, visiting?: ReadonlySet<string>): unknown {
  const def = ctx.derivedDefs?.[name]
  if (def === undefined) {
    return undefined
  }
  if (visiting?.has(name) || (visiting?.size ?? 0) >= MAX_DERIVED_DEPTH) {
    return undefined
  }
  const nextVisiting = new Set(visiting)
  nextVisiting.add(name)
  return evaluateExprInternal(def, ctx, nextVisiting)
}

function exactNumericResult(res: ExactDecimal): number | string | undefined {
  const formatted = formatExactDecimal(res)
  const num = Number(formatted)
  if (!Number.isFinite(num)) {
    return formatted
  }
  const normalized = Object.is(num, -0) ? 0 : num
  const roundTripped = parseExactDecimal(String(normalized))
  if (roundTripped.kind === 'valid' && compareExactDecimals(roundTripped.value, res) === 0) {
    return normalized
  }
  // Preserve exact decimal string whenever IEEE-754 number conversion would lose precision
  // (e.g. integers beyond Number.MAX_SAFE_INTEGER such as 9007199254740992 + 1).
  return formatted
}

function tryExactMath(
  op: 'add' | 'sub' | 'mul',
  leftRaw: unknown,
  rightRaw: unknown,
): number | string | undefined {
  const a = parseExactDecimal(leftRaw, { allowCurrencyAndCommas: true })
  const b = parseExactDecimal(rightRaw, { allowCurrencyAndCommas: true })
  if (a.kind !== 'valid' || b.kind !== 'valid') {
    return undefined
  }
  let res: ExactDecimal
  if (op === 'add') {
    res = addExactDecimals(a.value, b.value)
  } else if (op === 'sub') {
    res = subExactDecimals(a.value, b.value)
  } else {
    res = multiplyExactDecimals(a.value, b.value)
  }
  return exactNumericResult(res)
}

function tryExactSumRows(
  rows: readonly Readonly<Record<string, unknown>>[],
  field: string,
): number | string | undefined {
  const exactValues: ExactDecimal[] = []
  for (const row of rows) {
    const parsed = parseExactDecimal(readPath(row, field), { allowCurrencyAndCommas: true })
    if (parsed.kind === 'valid') {
      exactValues.push(parsed.value)
    } else if (parsed.kind === 'invalid') {
      return undefined
    }
  }
  return exactNumericResult(sumExactDecimals(exactValues))
}

const MAX_EXACT_DIV_EXTRA_SCALE = 12

function tryExactDiv(leftRaw: unknown, rightRaw: unknown): number | string | undefined {
  const a = parseExactDecimal(leftRaw, { allowCurrencyAndCommas: true })
  const b = parseExactDecimal(rightRaw, { allowCurrencyAndCommas: true })
  if (a.kind !== 'valid' || b.kind !== 'valid' || b.value.unscaled === 0n) {
    return undefined
  }
  // Align scales so (num / den) / 10^baseScale equals the exact rational value of a / b.
  let num = a.value.unscaled
  let den = b.value.unscaled
  if (den < 0n) {
    num = -num
    den = -den
  }
  if (a.value.scale < b.value.scale) {
    num *= 10n ** BigInt(b.value.scale - a.value.scale)
  }
  const baseScale = Math.max(0, a.value.scale - b.value.scale)
  for (let extra = 0; extra <= MAX_EXACT_DIV_EXTRA_SCALE; extra += 1) {
    const scaledNum = num * 10n ** BigInt(extra)
    if (scaledNum % den === 0n) {
      return exactNumericResult({ unscaled: scaledNum / den, scale: baseScale + extra })
    }
  }
  return undefined
}

function evaluateMathExpr(
  math: {
    readonly op: 'add' | 'sub' | 'mul' | 'div'
    readonly left: BindingExpr
    readonly right: BindingExpr
  },
  ctx: EvalContext,
  visiting?: ReadonlySet<string>,
): number | string | null {
  const leftVal = evaluateExprInternal(math.left, ctx, visiting)
  const rightVal = evaluateExprInternal(math.right, ctx, visiting)
  if (math.op === 'div') {
    const exactDiv = tryExactDiv(leftVal, rightVal)
    if (exactDiv !== undefined) {
      return exactDiv
    }
  } else {
    const exact = tryExactMath(math.op, leftVal, rightVal)
    if (exact !== undefined) {
      return exact
    }
  }
  const left = parseDecimal(leftVal, { allowCurrencyAndCommas: true })
  const right = parseDecimal(rightVal, { allowCurrencyAndCommas: true })
  if (left.kind !== 'number' || right.kind !== 'number') {
    return null
  }
  switch (math.op) {
    case 'add':
      return decimalAdd(left.value, right.value)
    case 'sub':
      return decimalSub(left.value, right.value)
    case 'mul':
      return decimalMul(left.value, right.value)
    case 'div':
      return decimalDiv(left.value, right.value) ?? null
    default:
      return assertNever(math.op)
  }
}

function evaluateCollectionExpr(
  expr: Extract<
    BindingExpr,
    { readonly $count: unknown } | { readonly $sum: unknown } | { readonly $find: unknown }
  >,
  ctx: EvalContext,
): unknown {
  if ('$count' in expr) {
    if (typeof expr.$count === 'string') {
      const target = readPath(ctx.state, expr.$count)
      return Array.isArray(target) ? target.length : 0
    }
    const rows = toEvalRowRecords(readPath(ctx.state, expr.$count.from))
    const where = expr.$count.where
    if (where === undefined) {
      return rows.length
    }
    return rows.filter((row) => evaluatePredicate(where, { ...ctx, item: row })).length
  }
  if ('$sum' in expr) {
    const rows = toEvalRowRecords(readPath(ctx.state, expr.$sum.from))
    const where = expr.$sum.where
    const matched =
      where !== undefined
        ? rows.filter((row) => evaluatePredicate(where, { ...ctx, item: row }))
        : rows
    const exactSum = tryExactSumRows(matched, expr.$sum.field)
    if (exactSum !== undefined) {
      return exactSum
    }
    return aggregate(matched, 'sum', (row) => readPath(row, expr.$sum.field), {
      allowCurrencyAndCommas: true,
    })
  }
  const rows = toEvalRowRecords(readPath(ctx.state, expr.$find.from))
  const found = rows.find((row) => evaluatePredicate(expr.$find.where, { ...ctx, item: row }))
  if (found === undefined) {
    return undefined
  }
  return expr.$find.field !== undefined ? readPath(found, expr.$find.field) : found
}

function evaluateHostComputedExpr(
  expr: Extract<
    BindingExpr,
    | { readonly $today: TodayExprSpec }
    | { readonly $tag: string }
    | { readonly $tagQuality: string }
    | { readonly $step: string }
    | { readonly $cond: PredicateExpr }
  >,
  ctx: EvalContext,
  visiting?: ReadonlySet<string>,
): unknown {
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
      ? evaluateExprInternal(expr.whenTrue, ctx, visiting)
      : evaluateExprInternal(expr.whenFalse, ctx, visiting)
  }
  return assertNever(expr)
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
  visiting?: ReadonlySet<string>,
): unknown {
  if ('$count' in expr || '$sum' in expr || '$find' in expr) {
    return evaluateCollectionExpr(expr, ctx)
  }
  if ('$math' in expr) {
    return evaluateMathExpr(expr.$math, ctx, visiting)
  }
  if ('$derived' in expr) {
    return evaluateDerived(expr.$derived, ctx, visiting)
  }
  return evaluateHostComputedExpr(expr, ctx, visiting)
}

function evaluateObjectExpr(
  expr: Exclude<BindingExpr, string | number | boolean | null>,
  ctx: EvalContext,
  visiting?: ReadonlySet<string>,
): unknown {
  if ('$state' in expr) {
    return readPath(ctx.state, expr.$state)
  }
  if ('$user' in expr) {
    return resolveUserBindingField(expr.$user, ctx)
  }
  if ('$item' in expr) {
    return readPath(ctx.item, expr.$item)
  }
  if ('$template' in expr) {
    return expr.$template.replaceAll(TEMPLATE_TOKEN_RE, (_, token: string) =>
      resolveTemplateToken(token, ctx),
    )
  }
  return evaluateComputedObjectExpr(expr, ctx, visiting)
}

function evaluateExprInternal(
  expr: BindingExpr,
  ctx: EvalContext,
  visiting?: ReadonlySet<string>,
): unknown {
  if (expr === null || typeof expr !== 'object') {
    return expr
  }
  return evaluateObjectExpr(expr, ctx, visiting)
}

export function evaluateExpr(expr: BindingExpr, ctx: EvalContext): unknown {
  return evaluateExprInternal(expr, ctx)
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

function matchesEntitlement(
  requiredEntitlement: string,
  grantedEntitlements?: readonly string[],
): boolean {
  const clean = requiredEntitlement.trim().toUpperCase()
  if (clean === '') {
    return true
  }
  if (grantedEntitlements === undefined || grantedEntitlements.length === 0) {
    return false
  }
  return grantedEntitlements.some((entry) => entry.trim().toUpperCase() === clean)
}

function evaluateLeafPredicate(
  predicate: Exclude<
    PredicateExpr,
    | { readonly left: BindingExpr }
    | { readonly clauses: readonly PredicateExpr[] }
    | { readonly clause: PredicateExpr }
  >,
  ctx: EvalContext,
): boolean {
  switch (predicate.op) {
    case 'in': {
      const target = evaluateExpr(predicate.value, ctx)
      return predicate.list.some((candidate) => candidate === target)
    }
    case 'empty':
      return isEmptyValue(evaluateExpr(predicate.value, ctx))
    case 'nonEmpty':
      return !isEmptyValue(evaluateExpr(predicate.value, ctx))
    case 'some': {
      const rows = toEvalRowRecords(readPath(ctx.state, predicate.from))
      return rows.some((row) => evaluatePredicate(predicate.where, { ...ctx, item: row }))
    }
    case 'every': {
      const rows = toEvalRowRecords(readPath(ctx.state, predicate.from))
      return rows.every((row) => evaluatePredicate(predicate.where, { ...ctx, item: row }))
    }
    case 'hasRole':
      return matchesJdeRole(predicate.role, ctx.roles)
    case 'hasEntitlement':
      return matchesEntitlement(predicate.entitlement, ctx.operatingContext?.entitlements)
    case 'tagGood':
      return resolveTagQuality(predicate.tag, ctx) === 'good'
    default:
      return assertNever(predicate)
  }
}

export function evaluatePredicate(predicate: PredicateExpr, ctx: EvalContext): boolean {
  if ('left' in predicate) {
    return evaluateBinaryPredicate(predicate, ctx)
  }
  if ('clauses' in predicate) {
    return predicate.op === 'and'
      ? predicate.clauses.every((clause) => evaluatePredicate(clause, ctx))
      : predicate.clauses.some((clause) => evaluatePredicate(clause, ctx))
  }
  if ('clause' in predicate) {
    return !evaluatePredicate(predicate.clause, ctx)
  }
  return evaluateLeafPredicate(predicate, ctx)
}
