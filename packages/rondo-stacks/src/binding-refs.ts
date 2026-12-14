import { assertNever } from '@tamesystems/rondo-host'

import type { BindingExpr, PredicateExpr } from './spec.ts'

// Single shared tokenizer and classifier for `{{...}}` template tokens and declarative
// `BindingExpr` references. Used across runtime evaluation (`eval.ts`), static data-flow
// lineage (`data-flow.ts`), IR compilation (`stack-ir.ts`), and SCADA tag analysis
// (`ignition-tags.ts`) so runtime resolution and static tooling can never drift.

export const TEMPLATE_TOKEN_RE = /\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g

export type TemplateTokenRef =
  | { readonly kind: 'today'; readonly julian: boolean }
  | { readonly kind: 'state'; readonly path: string; readonly rootKey: string }
  | { readonly kind: 'item'; readonly path: string }
  | { readonly kind: 'user'; readonly path: string }
  | { readonly kind: 'response'; readonly path: string }
  | { readonly kind: 'step'; readonly path: string }
  | { readonly kind: 'derived'; readonly name: string }
  | { readonly kind: 'tag'; readonly key: string }
  | { readonly kind: 'tagQuality'; readonly key: string }

function rootStateKeyOf(path: string): string {
  const dot = path.indexOf('.')
  return dot >= 0 ? path.slice(0, dot) : path
}

/** Classifies a raw token inside `{{...}}` using the exact runtime prefix rules. */
export function classifyTemplateToken(rawToken: string): TemplateTokenRef {
  if (rawToken === 'today') {
    return { kind: 'today', julian: false }
  }
  if (rawToken === 'today.julian') {
    return { kind: 'today', julian: true }
  }
  if (rawToken.startsWith('state.')) {
    const path = rawToken.slice('state.'.length)
    return { kind: 'state', path, rootKey: rootStateKeyOf(path) }
  }
  if (rawToken.startsWith('item.')) {
    return { kind: 'item', path: rawToken.slice('item.'.length) }
  }
  if (rawToken.startsWith('user.')) {
    return { kind: 'user', path: rawToken.slice('user.'.length) }
  }
  if (rawToken.startsWith('response.')) {
    return { kind: 'response', path: rawToken.slice('response.'.length) }
  }
  if (rawToken.startsWith('step.')) {
    return { kind: 'step', path: rawToken.slice('step.'.length) }
  }
  if (rawToken.startsWith('derived.')) {
    return { kind: 'derived', name: rawToken.slice('derived.'.length) }
  }
  if (rawToken.startsWith('tag.')) {
    return { kind: 'tag', key: rawToken.slice('tag.'.length) }
  }
  if (rawToken.startsWith('tagQuality.')) {
    return { kind: 'tagQuality', key: rawToken.slice('tagQuality.'.length) }
  }
  return { kind: 'state', path: rawToken, rootKey: rootStateKeyOf(rawToken) }
}

/** Extracts and classifies every `{{...}}` token in a template string. */
export function extractTemplateRefs(template: string): readonly TemplateTokenRef[] {
  const refs: TemplateTokenRef[] = []
  for (const match of template.matchAll(TEMPLATE_TOKEN_RE)) {
    const token = match[1]
    if (token !== undefined && token !== '') {
      refs.push(classifyTemplateToken(token))
    }
  }
  return refs
}

function extractSimpleObjectExprRef(
  expr: Exclude<BindingExpr, string | number | boolean | null>,
): TemplateTokenRef | undefined {
  if ('$state' in expr) {
    return { kind: 'state', path: expr.$state, rootKey: rootStateKeyOf(expr.$state) }
  }
  if ('$count' in expr && typeof expr.$count === 'string') {
    return { kind: 'state', path: expr.$count, rootKey: rootStateKeyOf(expr.$count) }
  }
  if ('$derived' in expr) {
    return { kind: 'derived', name: expr.$derived }
  }
  if ('$item' in expr) {
    return { kind: 'item', path: expr.$item }
  }
  if ('$user' in expr) {
    return { kind: 'user', path: expr.$user }
  }
  if ('$step' in expr) {
    return { kind: 'step', path: expr.$step }
  }
  if ('$tag' in expr) {
    return { kind: 'tag', key: expr.$tag }
  }
  if ('$tagQuality' in expr) {
    return { kind: 'tagQuality', key: expr.$tagQuality }
  }
  if ('$today' in expr) {
    return { kind: 'today', julian: expr.$today.format === 'jdeJulian' }
  }
  return undefined
}

function extractCollectionExprRefs(
  expr: Exclude<BindingExpr, string | number | boolean | null>,
): readonly TemplateTokenRef[] {
  if ('$count' in expr && typeof expr.$count === 'object') {
    return [
      { kind: 'state', path: expr.$count.from, rootKey: rootStateKeyOf(expr.$count.from) },
      ...extractPredicateExprRefs(expr.$count.where),
    ]
  }
  if ('$sum' in expr) {
    return [
      { kind: 'state', path: expr.$sum.from, rootKey: rootStateKeyOf(expr.$sum.from) },
      ...extractPredicateExprRefs(expr.$sum.where),
    ]
  }
  if ('$find' in expr) {
    return [
      { kind: 'state', path: expr.$find.from, rootKey: rootStateKeyOf(expr.$find.from) },
      ...extractPredicateExprRefs(expr.$find.where),
    ]
  }
  if ('$math' in expr) {
    return [...extractBindingExprRefs(expr.$math.left), ...extractBindingExprRefs(expr.$math.right)]
  }
  return []
}

/** Extracts normalized references from any `PredicateExpr` (recursing into `and`/`or`/`not` and operands). */
export function extractPredicateExprRefs(
  pred: PredicateExpr | undefined,
): readonly TemplateTokenRef[] {
  if (pred === undefined) {
    return []
  }
  if ('clauses' in pred) {
    return pred.clauses.flatMap((child) => extractPredicateExprRefs(child))
  }
  if ('clause' in pred) {
    return extractPredicateExprRefs(pred.clause)
  }
  if ('left' in pred) {
    return [...extractBindingExprRefs(pred.left), ...extractBindingExprRefs(pred.right)]
  }
  if ('value' in pred) {
    return extractBindingExprRefs(pred.value)
  }
  if ('from' in pred) {
    return [
      { kind: 'state', path: pred.from, rootKey: rootStateKeyOf(pred.from) },
      ...extractPredicateExprRefs(pred.where),
    ]
  }
  switch (pred.op) {
    case 'tagGood':
      return [{ kind: 'tag', key: pred.tag }]
    case 'hasRole':
    case 'hasEntitlement':
      return []
    default:
      return assertNever(pred)
  }
}

/** Extracts normalized references from any `BindingExpr` (including `$cond` predicates and branches). */
export function extractBindingExprRefs(expr: BindingExpr | undefined): readonly TemplateTokenRef[] {
  if (expr === undefined || expr === null) {
    return []
  }
  if (typeof expr === 'string') {
    return expr.includes('{{') ? extractTemplateRefs(expr) : []
  }
  if (typeof expr !== 'object') {
    return []
  }
  const simple = extractSimpleObjectExprRef(expr)
  if (simple !== undefined) {
    return [simple]
  }
  if ('$template' in expr) {
    return extractTemplateRefs(expr.$template)
  }
  if ('$cond' in expr) {
    return [
      ...extractPredicateExprRefs(expr.$cond),
      ...extractBindingExprRefs(expr.whenTrue),
      ...extractBindingExprRefs(expr.whenFalse),
    ]
  }
  return extractCollectionExprRefs(expr)
}
