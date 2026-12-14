import { assertNever } from '@tamesystems/rondo-host'

import { extractTemplateRefs } from './binding-refs.ts'
import { getBlockChildLists } from './block-descriptors.ts'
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

function visitObjectBindingExpr(
  expr: Exclude<BindingExpr, string | number | boolean | null>,
  ctx: StackExprContext,
  visitor: StackSpecVisitor,
): void {
  if ('$cond' in expr) {
    walkPredicateExpr(expr.$cond, ctx, visitor)
    walkBindingExpr(expr.whenTrue, ctx, visitor)
    walkBindingExpr(expr.whenFalse, ctx, visitor)
    return
  }
  if ('$count' in expr) {
    if (typeof expr.$count === 'object') {
      walkPredicateExpr(expr.$count.where, ctx, visitor)
    }
    return
  }
  if ('$sum' in expr) {
    walkPredicateExpr(expr.$sum.where, ctx, visitor)
    return
  }
  if ('$find' in expr) {
    walkPredicateExpr(expr.$find.where, ctx, visitor)
    return
  }
  if ('$math' in expr) {
    walkBindingExpr(expr.$math.left, ctx, visitor)
    walkBindingExpr(expr.$math.right, ctx, visitor)
    return
  }
  if (isLeafBindingExpr(expr)) {
    return
  }
}

/** Exhaustively walks a `BindingExpr` tree, including nested `$cond` predicates and branches. */
export function walkBindingExpr(
  expr: BindingExpr | undefined,
  ctx: StackExprContext,
  visitor: StackSpecVisitor,
): void {
  if (expr === undefined) {
    return
  }
  visitor.onExpr?.(expr, ctx)
  if (expr !== null && typeof expr === 'object') {
    visitObjectBindingExpr(expr, ctx, visitor)
  }
}

function visitNonBinaryPredicate(
  predicate: Exclude<PredicateExpr, { readonly left: BindingExpr }>,
  ctx: StackExprContext,
  visitor: StackSpecVisitor,
): void {
  if ('clauses' in predicate) {
    for (const clause of predicate.clauses) {
      walkPredicateExpr(clause, ctx, visitor)
    }
    return
  }
  if ('clause' in predicate) {
    walkPredicateExpr(predicate.clause, ctx, visitor)
    return
  }
  switch (predicate.op) {
    case 'in':
    case 'empty':
    case 'nonEmpty':
      walkBindingExpr(predicate.value, ctx, visitor)
      return
    case 'some':
    case 'every':
      walkPredicateExpr(predicate.where, ctx, visitor)
      return
    case 'hasRole':
    case 'hasEntitlement':
    case 'tagGood':
      return
    default:
      assertNever(predicate)
  }
}

/** Exhaustively walks a `PredicateExpr` tree and all embedded `BindingExpr` operands. */
export function walkPredicateExpr(
  predicate: PredicateExpr | undefined,
  ctx: StackExprContext,
  visitor: StackSpecVisitor,
): void {
  if (predicate === undefined) {
    return
  }
  visitor.onPredicate?.(predicate, ctx)
  if ('left' in predicate) {
    walkBindingExpr(predicate.left, ctx, visitor)
    walkBindingExpr(predicate.right, ctx, visitor)
    return
  }
  visitNonBinaryPredicate(predicate, ctx, visitor)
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
  setState: (action, _t, ctx, visitor) => walkBindingExpr(action.value, ctx, visitor),
  writeTag: (action, _t, ctx, visitor) => walkBindingExpr(action.value, ctx, visitor),
  callOrchestration: (action, trigger, ctx, visitor) => {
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
  runUbe: () => {},
  runTransaction: (action, trigger, ctx, visitor) => {
    walkStackActions(action.onSuccess, trigger, ctx, visitor)
    walkStackActions(action.onFailure, trigger, ctx, visitor)
  },
  collection: (action, _t, ctx, visitor) => {
    walkExprRecord(action.values, ctx, visitor)
    walkPredicateExpr(action.where, ctx, visitor)
    walkBindingExpr(action.duplicateMessage, ctx, visitor)
  },
  scanMatch: (action, trigger, ctx, visitor) => {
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
    walkStackActions(field.onChange, 'onChange', fieldCtx, visitor)
    walkStackActions(field.onScan, 'onScan', fieldCtx, visitor)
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
  readonly [K in StackBlock['kind']]: (
    block: Extract<StackBlock, { kind: K }>,
    ctx: StackWalkContext,
    visitor: StackSpecVisitor,
  ) => void
} = {
  banner: (block, ctx, visitor) => {
    walkBindingExpr(block.title, ctx, visitor)
    walkBindingExpr(block.message, ctx, visitor)
  },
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

function walkBlockChildren(
  block: StackBlock,
  ctx: StackWalkContext,
  visitor: StackSpecVisitor,
): void {
  const fn = BLOCK_CHILD_WALKERS[block.kind] as (
    b: StackBlock,
    c: StackWalkContext,
    v: StackSpecVisitor,
  ) => void
  fn(block, ctx, visitor)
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

function walkResources(spec: StackSpec, visitor: StackSpecVisitor): void {
  for (const [resKey, resource] of Object.entries(spec.resources ?? {})) {
    const loc = `resources.${resKey}`
    visitor.onResource?.(resKey, resource, loc)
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
      if (step.kind === 'orchestration') {
        walkExprRecord(step.inputs, { location: `${stepLoc}.inputs` }, visitor)
        walkExprRecord(step.repeatingInputs, { location: `${stepLoc}.repeatingInputs` }, visitor)
      } else if (step.kind === 'mediaUpload') {
        step.keyInputs.forEach((expr, keyIdx) =>
          walkBindingExpr(expr, { location: `${stepLoc}.keyInputs.${keyIdx}` }, visitor),
        )
      } else if (step.kind === 'forEach') {
        walkExprRecord(step.inputs, { location: `${stepLoc}.inputs` }, visitor)
        walkExprRecord(step.repeatingInputs, { location: `${stepLoc}.repeatingInputs` }, visitor)
      } else if (step.kind === 'printLabel') {
        walkBindingExpr(step.copies, { location: `${stepLoc}.copies` }, visitor)
        walkBindingExpr(step.printerEndpoint, { location: `${stepLoc}.printerEndpoint` }, visitor)
      } else {
        walkExprRecord(step.inputs, { location: `${stepLoc}.inputs` }, visitor)
        walkBindingExpr(step.message, { location: `${stepLoc}.message` }, visitor)
      }
    })
  }
}

function walkApprovals(spec: StackSpec, visitor: StackSpecVisitor): void {
  for (const [policyKey, policy] of Object.entries(spec.approvals ?? {})) {
    const polLoc = `approvals.${policyKey}`
    visitor.onApproval?.(policyKey, policy, polLoc)
    walkBindingExpr(policy.amountExpr, { location: `${polLoc}.amountExpr` }, visitor)
    walkExprRecord(policy.approveInputs, { location: `${polLoc}.approveInputs` }, visitor)
    walkExprRecord(policy.rejectInputs, { location: `${polLoc}.rejectInputs` }, visitor)
  }
}

function walkTopLevelSpecSections(spec: StackSpec, visitor: StackSpecVisitor): void {
  walkResources(spec, visitor)
  for (const [sigKey, signal] of Object.entries(spec.signals ?? {})) {
    visitor.onSignal?.(sigKey, signal, `signals.${sigKey}`)
  }
  walkTransactions(spec, visitor)
  walkApprovals(spec, visitor)
  for (const [scriptKey, script] of Object.entries(spec.scripts ?? {})) {
    visitor.onScript?.(scriptKey, script, `scripts.${scriptKey}`)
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
    if (step.kind === 'orchestration') {
      out.push({
        bindingKey: step.binding,
        cardId: '',
        location: `${location}.steps.${idx}`,
        trigger: 'transaction',
        mappedInputs: Object.keys(step.inputs),
        targetStateKey: step.targetStateKey,
      })
    } else if (step.kind === 'forEach' || step.kind === 'freshness') {
      out.push({
        bindingKey: step.binding,
        cardId: '',
        location: `${location}.steps.${idx}`,
        trigger: 'transaction',
        mappedInputs: Object.keys(step.inputs),
      })
    }
  })
}

export function compileStackIR(spec: StackSpec): CompiledStackIR {
  const roles = new Set<string>()
  const tagRefs: CompiledTagRef[] = []
  const orchestrationCalls: CompiledOrchestrationCallSite[] = []
  const tables: CompiledTableSite[] = []
  const cardEdges: CompiledCardEdge[] = []

  walkStackSpec(spec, {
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
        const role = tier.role.trim().toUpperCase()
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
