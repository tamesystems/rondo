import { assertNever } from '@tamesystems/rondo-host'

import { transactionStepBindingKey } from './action-descriptors.ts'
import { extractBindingExprRefs, extractTemplateRefs } from './binding-refs.ts'
import { getBlockChildLists } from './block-descriptors.ts'
import { isLeafBlock, leafInputsOf, type BespokeKind, type LeafBlock } from './leaves/index.ts'
import type {
  ActionButtonSpec,
  ApprovalPolicySpec,
  BindingExpr,
  FormFieldSpec,
  PredicateExpr,
  ResourceSpec,
  SignalBindingSpec,
  StackAction,
  StackBlock,
  StackCard,
  StackScript,
  StackSpec,
  TransactionSpec,
} from './spec.ts'

// Single exhaustive, `assertNever`-verified AST walker & semantic IR compiler for `StackSpec`.
// Covers both cards/blocks/actions AND top-level `resources`, `signals`, `transactions`,
// `approvals`, and `scripts` so linting, drift checking, role discovery, OPC-UA tag auditing,
// Orchestrator impact tracing, and card flow graph analysis stay 100% consistent.

export type ActionTriggerKind =
  | 'manual'
  | 'onEnter'
  | 'onChange'
  | 'onScan'
  | 'resource'
  | 'transaction'
  | 'approval'
  | 'script'

export interface StackExprContext {
  readonly card?: StackCard | undefined
  readonly location: string
}

export interface StackWalkContext extends StackExprContext {
  readonly card: StackCard
}

export type StackStateAccess = 'read' | 'write'

/** One concrete state reference emitted by the walker with its source location. */
export type StackStateRef =
  | {
      readonly kind: StackStateAccess
      readonly via: 'expr'
      readonly path: string
      readonly expr: BindingExpr
      readonly at: string
    }
  | {
      readonly kind: StackStateAccess
      readonly via: 'state'
      readonly path: string
      readonly at: string
    }

export interface StackSpecVisitor {
  readonly onCard?: ((card: StackCard) => void) | undefined
  readonly onBlock?: ((block: StackBlock, ctx: StackWalkContext) => void) | undefined
  readonly onField?:
    | ((field: FormFieldSpec, formId: string, ctx: StackWalkContext) => void)
    | undefined
  readonly onButton?: ((button: ActionButtonSpec, ctx: StackWalkContext) => void) | undefined
  readonly onAction?:
    | ((action: StackAction, trigger: ActionTriggerKind, ctx: StackWalkContext) => void)
    | undefined
  readonly onExpr?: ((expr: BindingExpr, ctx: StackExprContext) => void) | undefined
  readonly onPredicate?: ((predicate: PredicateExpr, ctx: StackExprContext) => void) | undefined
  readonly onStateRef?: ((ref: StackStateRef, ctx: StackExprContext) => void) | undefined
  readonly onResource?:
    | ((key: string, resource: ResourceSpec, location: string) => void)
    | undefined
  readonly onSignal?:
    | ((key: string, signal: SignalBindingSpec, location: string) => void)
    | undefined
  readonly onTransaction?:
    | ((key: string, tx: TransactionSpec, location: string) => void)
    | undefined
  readonly onApproval?:
    | ((key: string, policy: ApprovalPolicySpec, location: string) => void)
    | undefined
  readonly onScript?: ((key: string, script: StackScript, location: string) => void) | undefined
}

function isLeafBindingExpr(expr: Exclude<BindingExpr, string | number | boolean | null>): boolean {
  return (
    '$state' in expr ||
    '$user' in expr ||
    '$item' in expr ||
    '$template' in expr ||
    '$derived' in expr ||
    '$today' in expr ||
    '$tag' in expr ||
    '$tagQuality' in expr ||
    '$step' in expr
  )
}

function emitStatePath(
  visitor: StackSpecVisitor,
  ctx: StackExprContext,
  kind: StackStateAccess,
  rawPath: string | undefined,
  at: string,
): void {
  if (rawPath === undefined) {
    return
  }
  const path = rawPath.trim()
  if (path === '') {
    return
  }
  visitor.onStateRef?.({ kind, via: 'state', path, at }, { ...ctx, location: at })
}

function emitExprStateReads(
  expr: BindingExpr,
  ctx: StackExprContext,
  visitor: StackSpecVisitor,
): void {
  for (const ref of extractBindingExprRefs(expr)) {
    if (ref.kind !== 'state') {
      continue
    }
    visitor.onStateRef?.({ kind: 'read', via: 'expr', path: ref.path, expr, at: ctx.location }, ctx)
  }
}

function visitObjectBindingExpr(
  expr: Exclude<BindingExpr, string | number | boolean | null>,
  ctx: StackExprContext,
  visitor: StackSpecVisitor,
): void {
  if ('$cond' in expr) {
    walkPredicateNode(expr.$cond, ctx, visitor, false)
    walkBindingExprOperand(expr.whenTrue, ctx, visitor, false)
    walkBindingExprOperand(expr.whenFalse, ctx, visitor, false)
    return
  }
  if ('$count' in expr) {
    if (typeof expr.$count === 'object') {
      walkPredicateNode(expr.$count.where, ctx, visitor, false)
    }
    return
  }
  if ('$sum' in expr) {
    walkPredicateNode(expr.$sum.where, ctx, visitor, false)
    return
  }
  if ('$find' in expr) {
    walkPredicateNode(expr.$find.where, ctx, visitor, false)
    return
  }
  if ('$math' in expr) {
    walkBindingExprOperand(expr.$math.left, ctx, visitor, false)
    walkBindingExprOperand(expr.$math.right, ctx, visitor, false)
    return
  }
  if (isLeafBindingExpr(expr)) {
    return
  }
}

function walkBindingExprOperand(
  expr: BindingExpr | undefined,
  ctx: StackExprContext,
  visitor: StackSpecVisitor,
  emitState: boolean,
): void {
  if (expr === undefined) {
    return
  }
  visitor.onExpr?.(expr, ctx)
  if (emitState) {
    emitExprStateReads(expr, ctx, visitor)
  }
  if (expr !== null && typeof expr === 'object') {
    visitObjectBindingExpr(expr, ctx, visitor)
  }
}

/** Exhaustively walks a `BindingExpr` tree, including nested `$cond` predicates and branches. */
export function walkBindingExpr(
  expr: BindingExpr | undefined,
  ctx: StackExprContext,
  visitor: StackSpecVisitor,
): void {
  walkBindingExprOperand(expr, ctx, visitor, true)
}

function emitPredicateSourceRead(
  predicate: Extract<PredicateExpr, { readonly op: 'some' | 'every' }>,
  ctx: StackExprContext,
  visitor: StackSpecVisitor,
  emitState: boolean,
): void {
  if (emitState) {
    emitStatePath(visitor, ctx, 'read', predicate.from, ctx.location)
  }
}

function visitNonBinaryPredicate(
  predicate: Exclude<PredicateExpr, { readonly left: BindingExpr }>,
  ctx: StackExprContext,
  visitor: StackSpecVisitor,
  emitState: boolean,
): void {
  if ('clauses' in predicate) {
    for (const clause of predicate.clauses) {
      walkPredicateNode(clause, ctx, visitor, emitState)
    }
    return
  }
  if ('clause' in predicate) {
    walkPredicateNode(predicate.clause, ctx, visitor, emitState)
    return
  }
  switch (predicate.op) {
    case 'in':
    case 'empty':
    case 'nonEmpty':
      walkBindingExprOperand(predicate.value, ctx, visitor, emitState)
      return
    case 'some':
    case 'every':
      emitPredicateSourceRead(predicate, ctx, visitor, emitState)
      walkPredicateNode(predicate.where, ctx, visitor, emitState)
      return
    case 'hasRole':
    case 'hasEntitlement':
    case 'tagGood':
      return
    default:
      assertNever(predicate)
  }
}

function walkPredicateNode(
  predicate: PredicateExpr | undefined,
  ctx: StackExprContext,
  visitor: StackSpecVisitor,
  emitState: boolean,
): void {
  if (predicate === undefined) {
    return
  }
  visitor.onPredicate?.(predicate, ctx)
  if ('left' in predicate) {
    walkBindingExprOperand(predicate.left, ctx, visitor, emitState)
    walkBindingExprOperand(predicate.right, ctx, visitor, emitState)
    return
  }
  visitNonBinaryPredicate(predicate, ctx, visitor, emitState)
}

/** Exhaustively walks a `PredicateExpr` tree and all embedded `BindingExpr` operands. */
export function walkPredicateExpr(
  predicate: PredicateExpr | undefined,
  ctx: StackExprContext,
  visitor: StackSpecVisitor,
): void {
  walkPredicateNode(predicate, ctx, visitor, true)
}

function walkExprRecord(
  record: Readonly<Record<string, BindingExpr>> | undefined,
  ctx: StackExprContext,
  visitor: StackSpecVisitor,
): void {
  if (record === undefined) {
    return
  }
  for (const expr of Object.values(record)) {
    walkBindingExpr(expr, ctx, visitor)
  }
}

const ACTION_CHILD_WALKERS: {
  readonly [K in StackAction['type']]: (
    action: Extract<StackAction, { type: K }>,
    trigger: ActionTriggerKind,
    ctx: StackWalkContext,
    visitor: StackSpecVisitor,
  ) => void
} = {
  setState: (action, _t, ctx, visitor) => {
    emitStatePath(visitor, ctx, 'write', action.key, `${ctx.location}.key`)
    walkBindingExpr(action.value, ctx, visitor)
  },
  writeTag: (action, _t, ctx, visitor) => walkBindingExpr(action.value, ctx, visitor),
  callOrchestration: (action, trigger, ctx, visitor) => {
    emitStatePath(
      visitor,
      ctx,
      'read',
      action.repeatingRowsPath,
      `${ctx.location}.repeatingRowsPath`,
    )
    emitStatePath(visitor, ctx, 'write', action.targetStateKey, `${ctx.location}.targetStateKey`)
    walkExprRecord(action.inputs, ctx, visitor)
    walkExprRecord(action.repeatingInputs, ctx, visitor)
    for (const keyExpr of action.mediaObject?.keyInputs ?? []) {
      walkBindingExpr(keyExpr, ctx, visitor)
    }
    walkStackActions(action.onSuccess, trigger, ctx, visitor)
    walkStackActions(action.onFailure, trigger, ctx, visitor)
  },
  openE1App: (action, _t, ctx, visitor) => walkExprRecord(action.params, ctx, visitor),
  printLabel: (action, _t, ctx, visitor) => {
    walkBindingExpr(
      action.zplTemplate,
      { ...ctx, location: `${ctx.location}.zplTemplate` },
      visitor,
    )
    walkBindingExpr(action.printerEndpoint, ctx, visitor)
    walkBindingExpr(action.copies, ctx, visitor)
    walkExprRecord(action.inputs, ctx, visitor)
  },
  navigate: () => {},
  closeDrawer: () => {},
  runScript: () => {},
  openE1Ube: () => {},
  openFastPath: () => {},
  openMessageCenter: () => {},
  sendE1Email: (action, _t, ctx, visitor) => {
    walkBindingExpr(action.formTitle, ctx, visitor)
    walkBindingExpr(action.parameterizedURL, ctx, visitor)
    walkBindingExpr(action.recipients, ctx, visitor)
  },
  sendE1MeetingInvite: (action, _t, ctx, visitor) => {
    walkBindingExpr(action.formTitle, ctx, visitor)
    walkBindingExpr(action.parameterizedURL, ctx, visitor)
    walkBindingExpr(action.recipients, ctx, visitor)
  },
  runUbe: (action, _t, ctx, visitor) => {
    emitStatePath(visitor, ctx, 'write', action.targetStateKey, `${ctx.location}.targetStateKey`)
  },
  runTransaction: (action, trigger, ctx, visitor) => {
    walkStackActions(action.onSuccess, trigger, ctx, visitor)
    walkStackActions(action.onFailure, trigger, ctx, visitor)
  },
  collection: (action, _t, ctx, visitor) => {
    emitStatePath(visitor, ctx, 'write', action.target, `${ctx.location}.target`)
    walkExprRecord(action.values, ctx, visitor)
    walkPredicateExpr(action.where, ctx, visitor)
    walkBindingExpr(action.duplicateMessage, ctx, visitor)
  },
  scanMatch: (action, trigger, ctx, visitor) => {
    emitStatePath(visitor, ctx, 'read', action.rowsPath, `${ctx.location}.rowsPath`)
    emitStatePath(visitor, ctx, 'read', action.packTablePath, `${ctx.location}.packTablePath`)
    emitStatePath(visitor, ctx, 'write', action.targetStateKey, `${ctx.location}.targetStateKey`)
    emitStatePath(
      visitor,
      ctx,
      'write',
      action.quantityStateKey,
      `${ctx.location}.quantityStateKey`,
    )
    walkBindingExpr(action.value, ctx, visitor)
    walkPredicateExpr(action.where, ctx, visitor)
    walkStackActions(action.onMatch, trigger, ctx, visitor)
    walkStackActions(action.onNoMatch, trigger, ctx, visitor)
  },
  if: (action, trigger, ctx, visitor) => {
    walkPredicateExpr(action.when, ctx, visitor)
    walkStackActions(action.onTrue, trigger, ctx, visitor)
    walkStackActions(action.onFalse, trigger, ctx, visitor)
  },
  assert: (action, _t, ctx, visitor) => {
    walkPredicateExpr(action.when, ctx, visitor)
    walkBindingExpr(action.message, ctx, visitor)
    walkBindingExpr(action.title, ctx, visitor)
  },
  confirm: (action, trigger, ctx, visitor) => {
    walkBindingExpr(action.title, ctx, visitor)
    walkBindingExpr(action.message, ctx, visitor)
    walkStackActions(action.onConfirm, trigger, ctx, visitor)
  },
  feedback: (action, _t, ctx, visitor) => {
    walkBindingExpr(action.message, ctx, visitor)
    walkBindingExpr(action.speak, ctx, visitor)
  },
  focusField: () => {},
  freshnessCheck: (action, _t, ctx, visitor) => {
    emitStatePath(visitor, ctx, 'read', action.stagedRowsPath, `${ctx.location}.stagedRowsPath`)
    emitStatePath(visitor, ctx, 'write', action.targetStateKey, `${ctx.location}.targetStateKey`)
    walkExprRecord(action.inputs, ctx, visitor)
    walkBindingExpr(action.message, ctx, visitor)
  },
  resetState: () => {},
}

function walkSingleActionChildren(
  action: StackAction,
  trigger: ActionTriggerKind,
  ctx: StackWalkContext,
  visitor: StackSpecVisitor,
): void {
  const fn = ACTION_CHILD_WALKERS[action.type] as (
    a: StackAction,
    t: ActionTriggerKind,
    c: StackWalkContext,
    v: StackSpecVisitor,
  ) => void
  fn(action, trigger, ctx, visitor)
}

/** Exhaustively walks a `StackAction` list, nested `onSuccess` chains, and all action expressions. */
export function walkStackActions(
  actions: readonly StackAction[] | undefined,
  trigger: ActionTriggerKind,
  ctx: StackWalkContext,
  visitor: StackSpecVisitor,
): void {
  if (actions === undefined) {
    return
  }
  for (const action of actions) {
    visitor.onAction?.(action, trigger, ctx)
    walkSingleActionChildren(action, trigger, ctx, visitor)
  }
}

function walkButtons(
  buttons: readonly ActionButtonSpec[] | undefined,
  ctx: StackWalkContext,
  visitor: StackSpecVisitor,
): void {
  for (const button of buttons ?? []) {
    const btnCtx: StackWalkContext = { card: ctx.card, location: `${ctx.location}.${button.id}` }
    visitor.onButton?.(button, btnCtx)
    walkPredicateExpr(button.visible, btnCtx, visitor)
    walkPredicateExpr(button.disabled, btnCtx, visitor)
    walkStackActions(button.actions, 'manual', btnCtx, visitor)
  }
}

function walkFormBlock(
  block: Extract<StackBlock, { kind: 'form' }>,
  ctx: StackWalkContext,
  visitor: StackSpecVisitor,
): void {
  for (const field of block.fields) {
    const fieldCtx: StackWalkContext = { card: ctx.card, location: `${ctx.location}.${field.id}` }
    visitor.onField?.(field, block.id, fieldCtx)
    walkPredicateExpr(field.visible, fieldCtx, visitor)
    walkPredicateExpr(field.disabled, fieldCtx, visitor)
    walkPredicateExpr(field.requiredWhen, fieldCtx, visitor)
    walkBindingExpr(field.minExpr, fieldCtx, visitor)
    walkBindingExpr(field.maxExpr, fieldCtx, visitor)
    walkStackActions(field.onChange, 'onChange', fieldCtx, visitor)
    walkStackActions(
      field.onScan,
      'onScan',
      { card: ctx.card, location: `${fieldCtx.location}.onScan` },
      visitor,
    )
    for (const rule of field.scanRules ?? []) {
      walkStackActions(
        rule.onMatch,
        'onScan',
        { card: ctx.card, location: `${fieldCtx.location}.scanRules.${rule.id}` },
        visitor,
      )
    }
  }
  for (const rule of block.validations ?? []) {
    const ruleCtx: StackWalkContext = {
      card: ctx.card,
      location: `${ctx.location}.validations.${rule.id}`,
    }
    walkPredicateExpr(rule.when, ruleCtx, visitor)
    walkBindingExpr(rule.message, ruleCtx, visitor)
  }
  walkButtons(block.actions, ctx, visitor)
}

function walkTableBlock(
  block: Extract<StackBlock, { kind: 'table' }>,
  ctx: StackWalkContext,
  visitor: StackSpecVisitor,
): void {
  walkPredicateExpr(block.rowActionDisabled, ctx, visitor)
  walkStackActions(
    block.rowActions,
    'manual',
    { card: ctx.card, location: `${ctx.location}.rowActions` },
    visitor,
  )
  walkButtons(block.rowButtons, { card: ctx.card, location: `${ctx.location}.rowButtons` }, visitor)
  walkButtons(
    block.groupHeader?.actions,
    { card: ctx.card, location: `${ctx.location}.groupHeader.actions` },
    visitor,
  )
  for (const rule of block.rowRules ?? []) {
    walkPredicateExpr(
      rule.when,
      { card: ctx.card, location: `${ctx.location}.rowRules.${rule.id}` },
      visitor,
    )
  }
  for (const column of block.columns) {
    const colCtx: StackWalkContext = {
      card: ctx.card,
      location: `${ctx.location}.columns.${column.key}`,
    }
    walkPredicateExpr(column.requiredWhen, colCtx, visitor)
    walkBindingExpr(column.minExpr, colCtx, visitor)
    walkBindingExpr(column.maxExpr, colCtx, visitor)
  }
  if (block.bulkAction !== undefined) {
    const bulkCtx: StackWalkContext = { card: ctx.card, location: `${ctx.location}.bulkAction` }
    const syntheticCall: StackAction = {
      type: 'callOrchestration',
      binding: block.bulkAction.binding,
      inputs: block.bulkAction.inputs,
      confirm: block.bulkAction.confirm,
      onSuccess: block.bulkAction.onSuccess,
    }
    walkStackActions([syntheticCall], 'manual', bulkCtx, visitor)
  }
}

function walkMetricsBlock(
  block: Extract<StackBlock, { kind: 'metrics' }>,
  ctx: StackWalkContext,
  visitor: StackSpecVisitor,
): void {
  for (const item of block.items) {
    const itemCtx: StackWalkContext = { card: ctx.card, location: `${ctx.location}.${item.id}` }
    walkPredicateExpr(item.where, itemCtx, visitor)
    walkStackActions(item.onClick, 'manual', itemCtx, visitor)
  }
}

function walkAttachmentsBlock(
  block: Extract<StackBlock, { kind: 'attachments' }>,
  ctx: StackWalkContext,
  visitor: StackSpecVisitor,
): void {
  walkExprRecord(block.inputs, ctx, visitor)
  for (const keyExpr of block.mediaObject?.keyInputs ?? []) {
    walkBindingExpr(keyExpr, ctx, visitor)
  }
}

const BLOCK_CHILD_WALKERS: {
  readonly [K in BespokeKind]: (
    block: Extract<StackBlock, { kind: K }>,
    ctx: StackWalkContext,
    visitor: StackSpecVisitor,
  ) => void
} = {
  facts: (block, ctx, visitor) => {
    block.items.forEach((item, idx) => {
      walkBindingExpr(
        item.value,
        { card: ctx.card, location: `${ctx.location}.items.${idx}` },
        visitor,
      )
    })
  },
  metrics: walkMetricsBlock,
  form: walkFormBlock,
  table: walkTableBlock,
  actions: (block, ctx, visitor) => walkButtons(block.buttons, ctx, visitor),
  attachments: walkAttachmentsBlock,
  section: () => {},
  split: () => {},
  tabs: (block, ctx, visitor) => {
    for (const pane of block.tabs) {
      walkBindingExpr(
        pane.countExpr,
        { ...ctx, location: `${ctx.location}.${pane.key}.countExpr` },
        visitor,
      )
    }
  },
  chart: () => {},
  fileUpload: () => {},
  rawResponse: () => {},
  decisionBar: (block, ctx, visitor) => {
    walkBindingExpr(block.submittedAtExpr, ctx, visitor)
  },
}

function emitFormStatePaths(
  block: Extract<StackBlock, { kind: 'form' }>,
  ctx: StackWalkContext,
  visitor: StackSpecVisitor,
): void {
  for (const field of block.fields) {
    const fieldLoc = `${ctx.location}.${field.id}`
    const fieldCtx: StackWalkContext = { card: ctx.card, location: fieldLoc }
    emitStatePath(visitor, fieldCtx, 'write', field.stateKey, `${fieldLoc}.stateKey`)
    emitStatePath(
      visitor,
      fieldCtx,
      'read',
      field.optionsSource?.rowsPath,
      `${fieldLoc}.optionsSource.rowsPath`,
    )
    emitStatePath(visitor, fieldCtx, 'read', field.unitKey, `${fieldLoc}.unitKey`)
    for (const [ai, target] of Object.entries(field.gs1Map ?? {})) {
      emitStatePath(visitor, fieldCtx, 'write', target, `${fieldLoc}.gs1Map.${ai}`)
    }
    for (const rule of field.scanRules ?? []) {
      const ruleLoc = `${fieldLoc}.scanRules.${rule.id}`
      emitStatePath(
        visitor,
        { card: ctx.card, location: ruleLoc },
        'write',
        rule.targetStateKey,
        `${ruleLoc}.targetStateKey`,
      )
    }
  }
}

function emitTableStatePaths(
  block: Extract<StackBlock, { kind: 'table' }>,
  ctx: StackWalkContext,
  visitor: StackSpecVisitor,
): void {
  emitStatePath(visitor, ctx, 'read', block.rowsPath, `${ctx.location}.rowsPath`)
  if (block.allowAddRow) {
    emitStatePath(visitor, ctx, 'write', block.rowsPath, `${ctx.location}.allowAddRow`)
  }
  emitStatePath(visitor, ctx, 'write', block.selectStateKey, `${ctx.location}.selectStateKey`)
  emitStatePath(visitor, ctx, 'write', block.filterStateKey, `${ctx.location}.filterStateKey`)
}

function emitMetricsStatePaths(
  block: Extract<StackBlock, { kind: 'metrics' }>,
  ctx: StackWalkContext,
  visitor: StackSpecVisitor,
): void {
  for (const item of block.items) {
    const itemLoc = `${ctx.location}.${item.id}`
    const itemCtx: StackWalkContext = { card: ctx.card, location: itemLoc }
    emitStatePath(visitor, itemCtx, 'read', item.rowsPath, `${itemLoc}.rowsPath`)
    emitStatePath(visitor, itemCtx, 'write', item.filterStateKey, `${itemLoc}.filterStateKey`)
  }
}

function emitChartStatePaths(
  block: Extract<StackBlock, { kind: 'chart' }>,
  ctx: StackWalkContext,
  visitor: StackSpecVisitor,
): void {
  emitStatePath(visitor, ctx, 'read', block.rowsPath, `${ctx.location}.rowsPath`)
  emitStatePath(visitor, ctx, 'write', block.filterStateKey, `${ctx.location}.filterStateKey`)
}

function emitTabsStatePaths(
  block: Extract<StackBlock, { kind: 'tabs' }>,
  ctx: StackWalkContext,
  visitor: StackSpecVisitor,
): void {
  if (block.stateKey !== undefined) {
    emitStatePath(visitor, ctx, 'write', block.stateKey, `${ctx.location}.stateKey`)
  }
}

/** Exhaustive per-kind direct state path emissions; `visible` expressions are emitted by the walker. */
const BLOCK_STATE_PATH_WALKERS: {
  readonly [K in BespokeKind]: (
    block: Extract<StackBlock, { kind: K }>,
    ctx: StackWalkContext,
    visitor: StackSpecVisitor,
  ) => void
} = {
  facts: () => {},
  metrics: emitMetricsStatePaths,
  form: emitFormStatePaths,
  table: emitTableStatePaths,
  actions: () => {},
  attachments: () => {},
  section: () => {},
  split: () => {},
  tabs: emitTabsStatePaths,
  chart: emitChartStatePaths,
  fileUpload: (block, ctx, visitor) => {
    emitStatePath(visitor, ctx, 'write', block.targetStateKey, `${ctx.location}.targetStateKey`)
  },
  rawResponse: (block, ctx, visitor) => {
    emitStatePath(visitor, ctx, 'read', block.valuePath, `${ctx.location}.valuePath`)
  },
  decisionBar: () => {},
}

function walkLeafBlockInputs(
  block: LeafBlock,
  ctx: StackWalkContext,
  visitor: StackSpecVisitor,
): void {
  for (const input of leafInputsOf(block)) {
    const at = `${ctx.location}.${input.at}`
    const inputCtx: StackWalkContext = { ...ctx, location: at }
    if (input.via === 'expr') {
      walkBindingExpr(input.expr, inputCtx, visitor)
    } else {
      emitStatePath(visitor, inputCtx, 'read', input.path, at)
    }
  }
}

function walkBlockChildren(
  block: StackBlock,
  ctx: StackWalkContext,
  visitor: StackSpecVisitor,
): void {
  if (isLeafBlock(block)) {
    walkLeafBlockInputs(block, ctx, visitor)
    return
  }
  const fn = BLOCK_CHILD_WALKERS[block.kind] as (
    b: StackBlock,
    c: StackWalkContext,
    v: StackSpecVisitor,
  ) => void
  fn(block, ctx, visitor)
  const emitPaths = BLOCK_STATE_PATH_WALKERS[block.kind] as (
    b: StackBlock,
    c: StackWalkContext,
    v: StackSpecVisitor,
  ) => void
  emitPaths(block, ctx, visitor)
  for (const child of getBlockChildLists(block)) {
    const childLoc = child.slot === 'blocks' ? ctx.location : `${ctx.location}.${child.slot}`
    walkStackBlocks(child.blocks, ctx.card, childLoc, visitor)
  }
}

/** Exhaustively walks a list of blocks inside a card. */
export function walkStackBlocks(
  blocks: readonly StackBlock[],
  card: StackCard,
  parentLocation: string,
  visitor: StackSpecVisitor,
): void {
  for (const block of blocks) {
    const ctx: StackWalkContext = { card, location: `${parentLocation}.${block.id}` }
    visitor.onBlock?.(block, ctx)
    walkPredicateExpr(block.visible, ctx, visitor)
    walkBlockChildren(block, ctx, visitor)
  }
}

const SCRIPT_CALL_RE = /\bcall\s*\(\s*['"]([A-Za-z0-9_.-]+)['"]/g
const SCRIPT_SET_STATE_RE = /\bsetState\s*\(\s*['"]([A-Za-z0-9_.-]+)['"]/g

function walkResources(spec: StackSpec, visitor: StackSpecVisitor): void {
  for (const [resKey, resource] of Object.entries(spec.resources ?? {})) {
    const loc = `resources.${resKey}`
    const ctx = { location: loc }
    visitor.onResource?.(resKey, resource, loc)
    emitStatePath(
      visitor,
      ctx,
      'write',
      resource.targetStateKey?.trim() || resKey,
      `${loc}.targetStateKey`,
    )
    walkExprRecord(resource.params, { location: `${loc}.params` }, visitor)
    walkPredicateExpr(resource.enabled, { location: `${loc}.enabled` }, visitor)
    resource.mediaObject?.keyInputs.forEach((expr, idx) =>
      walkBindingExpr(expr, { location: `${loc}.mediaObject.keyInputs.${idx}` }, visitor),
    )
  }
}

function walkTransactions(spec: StackSpec, visitor: StackSpecVisitor): void {
  for (const [txKey, tx] of Object.entries(spec.transactions ?? {})) {
    const txLoc = `transactions.${txKey}`
    visitor.onTransaction?.(txKey, tx, txLoc)
    tx.steps.forEach((step, idx) => {
      const stepLoc = `${txLoc}.steps.${idx}`
      const stepCtx = { location: stepLoc }
      switch (step.kind) {
        case 'orchestration':
          emitStatePath(
            visitor,
            stepCtx,
            'read',
            step.repeatingRowsPath,
            `${stepLoc}.repeatingRowsPath`,
          )
          emitStatePath(visitor, stepCtx, 'write', step.targetStateKey, `${stepLoc}.targetStateKey`)
          walkExprRecord(step.inputs, { location: `${stepLoc}.inputs` }, visitor)
          walkExprRecord(step.repeatingInputs, { location: `${stepLoc}.repeatingInputs` }, visitor)
          break
        case 'mediaUpload':
          emitStatePath(visitor, stepCtx, 'read', step.filesStateKey, `${stepLoc}.filesStateKey`)
          step.keyInputs.forEach((expr, keyIdx) =>
            walkBindingExpr(expr, { location: `${stepLoc}.keyInputs.${keyIdx}` }, visitor),
          )
          break
        case 'forEach':
          emitStatePath(visitor, stepCtx, 'read', step.rowsPath, `${stepLoc}.rowsPath`)
          emitStatePath(visitor, stepCtx, 'read', step.childRowsPath, `${stepLoc}.childRowsPath`)
          walkExprRecord(step.inputs, { location: `${stepLoc}.inputs` }, visitor)
          walkExprRecord(step.repeatingInputs, { location: `${stepLoc}.repeatingInputs` }, visitor)
          break
        case 'printLabel':
          walkBindingExpr(step.zplTemplate, { location: `${stepLoc}.zplTemplate` }, visitor)
          walkBindingExpr(step.copies, { location: `${stepLoc}.copies` }, visitor)
          walkBindingExpr(step.printerEndpoint, { location: `${stepLoc}.printerEndpoint` }, visitor)
          break
        case 'freshness':
          emitStatePath(visitor, stepCtx, 'read', step.stagedRowsPath, `${stepLoc}.stagedRowsPath`)
          walkExprRecord(step.inputs, { location: `${stepLoc}.inputs` }, visitor)
          walkBindingExpr(step.message, { location: `${stepLoc}.message` }, visitor)
          break
      }
    })
  }
}

function walkApprovals(spec: StackSpec, visitor: StackSpecVisitor): void {
  for (const [policyKey, policy] of Object.entries(spec.approvals ?? {})) {
    const polLoc = `approvals.${policyKey}`
    visitor.onApproval?.(policyKey, policy, polLoc)
    emitStatePath(
      visitor,
      { location: polLoc },
      'write',
      policy.reasonStateKey,
      `${polLoc}.reasonStateKey`,
    )
    walkBindingExpr(policy.amountExpr, { location: `${polLoc}.amountExpr` }, visitor)
    walkExprRecord(policy.approveInputs, { location: `${polLoc}.approveInputs` }, visitor)
    walkExprRecord(policy.rejectInputs, { location: `${polLoc}.rejectInputs` }, visitor)
  }
}

function emitSeededSpecWrites(spec: StackSpec, visitor: StackSpecVisitor): void {
  for (const [index, param] of (spec.urlParams ?? []).entries()) {
    const at = `urlParams.${index}`
    emitStatePath(visitor, { location: at }, 'write', param, at)
  }
  for (const key of Object.keys(spec.cafeOneParams ?? {})) {
    const at = `cafeOneParams.${key}`
    emitStatePath(visitor, { location: at }, 'write', key, at)
  }
  for (const [key, value] of Object.entries(spec.initialState)) {
    if (Array.isArray(value) && value.length > 0) {
      const at = `initialState.${key}`
      emitStatePath(visitor, { location: at }, 'write', key, at)
    }
  }
}

function emitScriptWrites(script: StackScript, scriptKey: string, visitor: StackSpecVisitor): void {
  const at = `scripts.${scriptKey}`
  for (const match of script.code.matchAll(SCRIPT_SET_STATE_RE)) {
    const targetKey = match[1]
    if (targetKey) {
      emitStatePath(visitor, { location: at }, 'write', targetKey, at)
    }
  }
}

function walkTopLevelSpecSections(spec: StackSpec, visitor: StackSpecVisitor): void {
  emitSeededSpecWrites(spec, visitor)
  walkResources(spec, visitor)
  for (const [sigKey, signal] of Object.entries(spec.signals ?? {})) {
    const loc = `signals.${sigKey}`
    visitor.onSignal?.(sigKey, signal, loc)
    emitStatePath(
      visitor,
      { location: loc },
      'write',
      signal.targetStateKey,
      `${loc}.targetStateKey`,
    )
  }
  walkTransactions(spec, visitor)
  walkApprovals(spec, visitor)
  for (const [scriptKey, script] of Object.entries(spec.scripts ?? {})) {
    visitor.onScript?.(scriptKey, script, `scripts.${scriptKey}`)
    emitScriptWrites(script, scriptKey, visitor)
  }
  for (const [derivedKey, expr] of Object.entries(spec.derived ?? {})) {
    walkBindingExpr(expr, { location: `derived.${derivedKey}` }, visitor)
  }
}

/** Exhaustively walks cards AND top-level resources, signals, transactions, approvals, and scripts. */
export function walkStackSpec(spec: StackSpec, visitor: StackSpecVisitor): void {
  walkTopLevelSpecSections(spec, visitor)
  for (const card of spec.cards) {
    visitor.onCard?.(card)
    const cardLoc = `cards.${card.id}`
    if (card.guard !== undefined) {
      const guardCtx: StackWalkContext = { card, location: `${cardLoc}.guard` }
      walkPredicateExpr(card.guard.allow, guardCtx, visitor)
      walkBindingExpr(card.guard.message, guardCtx, visitor)
    }
    walkStackActions(card.onEnter, 'onEnter', { card, location: `${cardLoc}.onEnter` }, visitor)
    walkStackBlocks(card.blocks, card, cardLoc, visitor)
  }
}

export interface CompiledTagRef {
  readonly tagKey: string
  readonly kind: 'read' | 'quality' | 'write'
  readonly location: string
}

export interface CompiledOrchestrationCallSite {
  readonly bindingKey: string
  readonly cardId: string
  readonly location: string
  readonly trigger: ActionTriggerKind
  readonly mappedInputs: readonly string[]
  readonly targetStateKey?: string | undefined
}

export interface CompiledTableSite {
  readonly cardId: string
  readonly cardTitle: string
  readonly block: Extract<StackBlock, { kind: 'table' }>
  readonly location: string
}

export interface CompiledCardEdge {
  readonly fromCardId: string
  readonly toCardId: string
  readonly presentation: 'card' | 'drawer'
  readonly location: string
}

export interface CompiledStackIR {
  readonly referencedRoles: readonly string[]
  readonly tagRefs: readonly CompiledTagRef[]
  readonly stateRefs: readonly StackStateRef[]
  readonly orchestrationCalls: readonly CompiledOrchestrationCallSite[]
  readonly tables: readonly CompiledTableSite[]
  readonly cardEdges: readonly CompiledCardEdge[]
  readonly reachableCardIds: ReadonlySet<string>
  readonly unreachableCardIds: readonly string[]
}

function collectExprTagRefs(expr: BindingExpr, location: string, out: CompiledTagRef[]): void {
  if (expr === null || typeof expr !== 'object') {
    return
  }
  if ('$tag' in expr) {
    out.push({ tagKey: expr.$tag, kind: 'read', location })
  } else if ('$tagQuality' in expr) {
    out.push({ tagKey: expr.$tagQuality, kind: 'quality', location })
  } else if ('$template' in expr) {
    for (const ref of extractTemplateRefs(expr.$template)) {
      if ((ref.kind === 'tag' || ref.kind === 'tagQuality') && ref.key !== '') {
        out.push({
          tagKey: ref.key,
          kind: ref.kind === 'tagQuality' ? 'quality' : 'read',
          location,
        })
      }
    }
  }
}

function computeReachableCards(
  spec: StackSpec,
  edges: readonly CompiledCardEdge[],
): ReadonlySet<string> {
  const reachable = new Set<string>()
  const cardIds = new Set(spec.cards.map((c) => c.id))
  if (!cardIds.has(spec.initialCard)) {
    return reachable
  }
  const queue: string[] = [spec.initialCard]
  reachable.add(spec.initialCard)
  while (queue.length > 0) {
    const current = queue.shift()
    if (current === undefined) {
      break
    }
    for (const edge of edges) {
      if (
        edge.fromCardId === current &&
        cardIds.has(edge.toCardId) &&
        !reachable.has(edge.toCardId)
      ) {
        reachable.add(edge.toCardId)
        queue.push(edge.toCardId)
      }
    }
  }
  return reachable
}

/**
 * Compiles a `StackSpec` in a single exhaustive pass into an indexed Semantic IR
 * for linting, role hydration, OPC-UA tag auditing, drift checking, Orchestrator impact,
 * and card reachability analysis.
 */
function collectTransactionOrchestrationCalls(
  tx: NonNullable<StackSpec['transactions']>[string],
  location: string,
  out: CompiledOrchestrationCallSite[],
): void {
  tx.steps.forEach((step, idx) => {
    switch (step.kind) {
      case 'orchestration':
      case 'forEach':
      case 'freshness': {
        const bindingKey = transactionStepBindingKey(step)
        if (bindingKey === undefined) {
          return
        }
        out.push({
          bindingKey,
          cardId: '',
          location: `${location}.steps.${idx}`,
          trigger: 'transaction',
          mappedInputs: Object.keys(step.inputs),
          ...(step.kind === 'orchestration' ? { targetStateKey: step.targetStateKey } : {}),
        })
        break
      }
      case 'mediaUpload':
      case 'printLabel':
        break
    }
  })
}

/** Collects every state read and write emitted by the exhaustive AST walker, with locations. */
export function collectStackStateRefs(spec: StackSpec): readonly StackStateRef[] {
  const refs: StackStateRef[] = []
  walkStackSpec(spec, {
    onStateRef(ref) {
      refs.push(ref)
    },
  })
  return refs
}

export function compileStackIR(spec: StackSpec): CompiledStackIR {
  const roles = new Set<string>()
  const tagRefs: CompiledTagRef[] = []
  const stateRefs: StackStateRef[] = []
  const orchestrationCalls: CompiledOrchestrationCallSite[] = []
  const tables: CompiledTableSite[] = []
  const cardEdges: CompiledCardEdge[] = []

  walkStackSpec(spec, {
    onStateRef(ref) {
      stateRefs.push(ref)
    },
    onBlock(block, ctx) {
      if (block.kind === 'table') {
        tables.push({
          cardId: ctx.card.id,
          cardTitle: ctx.card.title,
          block,
          location: ctx.location,
        })
      } else if (block.kind === 'attachments') {
        orchestrationCalls.push({
          bindingKey: block.binding,
          cardId: ctx.card.id,
          location: ctx.location,
          trigger: 'manual',
          mappedInputs: Object.keys(block.inputs),
        })
      }
    },
    onAction(action, trigger, ctx) {
      if (action.type === 'callOrchestration') {
        orchestrationCalls.push({
          bindingKey: action.binding,
          cardId: ctx.card.id,
          location: ctx.location,
          trigger,
          mappedInputs: [
            ...Object.keys(action.inputs),
            ...Object.keys(action.repeatingInputs ?? {}),
          ],
          targetStateKey: action.targetStateKey,
        })
      } else if (action.type === 'writeTag') {
        tagRefs.push({ tagKey: action.tag, kind: 'write', location: ctx.location })
      } else if (action.type === 'navigate') {
        cardEdges.push({
          fromCardId: ctx.card.id,
          toCardId: action.cardId,
          presentation: action.presentation ?? 'card',
          location: ctx.location,
        })
      }
    },
    onExpr(expr, ctx) {
      collectExprTagRefs(expr, ctx.location, tagRefs)
    },
    onPredicate(predicate, ctx) {
      if (predicate.op === 'hasRole') {
        const clean = predicate.role.trim().toUpperCase()
        if (clean !== '') {
          roles.add(clean)
        }
      } else if (predicate.op === 'tagGood') {
        tagRefs.push({ tagKey: predicate.tag, kind: 'quality', location: ctx.location })
      }
    },
    onResource(_key, resource, location) {
      if (resource.binding !== undefined && resource.binding.trim() !== '') {
        orchestrationCalls.push({
          bindingKey: resource.binding,
          cardId: resource.cardIds?.[0] ?? '',
          location,
          trigger: 'resource',
          mappedInputs: Object.keys(resource.params ?? {}),
          targetStateKey: resource.targetStateKey,
        })
      }
    },
    onSignal(_key, signal, location) {
      if (signal.source === 'opcua' && signal.key !== undefined && signal.key.trim() !== '') {
        tagRefs.push({ tagKey: signal.key, kind: 'read', location: `${location}.key` })
      }
    },
    onTransaction(_key, tx, location) {
      collectTransactionOrchestrationCalls(tx, location, orchestrationCalls)
    },
    onApproval(_key, policy, location) {
      for (const tier of policy.tiers) {
        const rawTier: unknown = tier
        if (rawTier === null || typeof rawTier !== 'object') {
          continue
        }
        const rawRole: unknown = (rawTier as { readonly role?: unknown }).role
        const role = typeof rawRole === 'string' ? rawRole.trim().toUpperCase() : ''
        if (role !== '') {
          roles.add(role)
        }
      }
      orchestrationCalls.push({
        bindingKey: policy.approveBinding,
        cardId: '',
        location: `${location}.approveBinding`,
        trigger: 'approval',
        mappedInputs: Object.keys(policy.approveInputs),
      })
      if (policy.rejectBinding !== undefined && policy.rejectBinding.trim() !== '') {
        orchestrationCalls.push({
          bindingKey: policy.rejectBinding,
          cardId: '',
          location: `${location}.rejectBinding`,
          trigger: 'approval',
          mappedInputs: Object.keys(policy.rejectInputs ?? {}),
        })
      }
    },
    onScript(_key, script, location) {
      for (const match of script.code.matchAll(SCRIPT_CALL_RE)) {
        const bindingKey = match[1]
        if (bindingKey) {
          orchestrationCalls.push({
            bindingKey,
            cardId: '',
            location,
            trigger: 'script',
            mappedInputs: [],
          })
        }
      }
    },
  })

  const reachableCardIds = computeReachableCards(spec, cardEdges)
  const unreachableCardIds = spec.cards.map((c) => c.id).filter((id) => !reachableCardIds.has(id))

  return {
    referencedRoles: [...roles],
    tagRefs,
    stateRefs,
    orchestrationCalls,
    tables,
    cardEdges,
    reachableCardIds,
    unreachableCardIds,
  }
}

/** Finds the first `scan` field inside a card (shared across Remix 3 Web, HMI, and React Native renderers). */
export function findFirstScanFieldInCard(card: StackCard): FormFieldSpec | undefined {
  let found: FormFieldSpec | undefined
  walkStackBlocks(card.blocks, card, `cards.${card.id}`, {
    onField(field) {
      if (found === undefined && field.kind === 'scan') {
        found = field
      }
    },
  })
  return found
}
