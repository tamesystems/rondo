import { walkActionTree } from './action-descriptors.ts'
import { extractBindingExprRefs, extractPredicateExprRefs } from './binding-refs.ts'
import { getBlockChildLists } from './block-descriptors.ts'
import type { BindingExpr, StackAction, StackBlock, StackCard, StackSpec } from './spec.ts'
import type { StackSelection } from './stack-patch.ts'

// Pure static data-lineage analyzer for StackSpec v1.
// Traces every state key producer/consumer and every orchestration usage across cards, blocks,
// fields, and actions so Studio can render clickable "Used in N places" chips and warn on unwired reads.

export interface DataFlowRef {
  readonly label: string
  readonly selection: StackSelection
  readonly role: 'writer' | 'reader'
}

export interface StateKeyLineage {
  readonly key: string
  readonly writers: readonly DataFlowRef[]
  readonly readers: readonly DataFlowRef[]
}

export interface UnwiredStateRead {
  readonly stateKey: string
  readonly label: string
  readonly location: string
  readonly selection: StackSelection
}

export interface StackDataFlowReport {
  readonly byStateKey: Readonly<Record<string, StateKeyLineage>>
  readonly byOrchestration: Readonly<Record<string, readonly DataFlowRef[]>>
  readonly unwiredReads: readonly UnwiredStateRead[]
}

interface MutableLineage {
  readonly writers: DataFlowRef[]
  readonly readers: DataFlowRef[]
}

interface Collector {
  readonly stateMap: Map<string, MutableLineage>
  readonly orchMap: Map<string, DataFlowRef[]>
  readonly rowReaders: UnwiredStateRead[]
}

const SCRIPT_SET_STATE = /\bsetState\s*\(\s*['"]([A-Za-z0-9_.-]+)['"]/g

function rootStateKey(path: string): string {
  const trimmed = path.trim()
  const dot = trimmed.indexOf('.')
  return dot >= 0 ? trimmed.slice(0, dot) : trimmed
}

function ensureStateBucket(collector: Collector, rawKey: string): MutableLineage | undefined {
  const key = rootStateKey(rawKey)
  if (key === '' || key.startsWith('__')) {
    return undefined
  }
  let bucket = collector.stateMap.get(key)
  if (bucket === undefined) {
    bucket = { writers: [], readers: [] }
    collector.stateMap.set(key, bucket)
  }
  return bucket
}

function addUniqueRef(list: DataFlowRef[], next: DataFlowRef): void {
  const sig = `${next.role}:${next.label}:${JSON.stringify(next.selection)}`
  if (
    !list.some((item) => `${item.role}:${item.label}:${JSON.stringify(item.selection)}` === sig)
  ) {
    list.push(next)
  }
}

function recordStateWrite(
  collector: Collector,
  key: string,
  label: string,
  selection: StackSelection,
): void {
  const bucket = ensureStateBucket(collector, key)
  if (bucket !== undefined) {
    addUniqueRef(bucket.writers, { label, selection, role: 'writer' })
  }
}

function recordStateRead(
  collector: Collector,
  key: string,
  label: string,
  selection: StackSelection,
): void {
  const bucket = ensureStateBucket(collector, key)
  if (bucket !== undefined) {
    addUniqueRef(bucket.readers, { label, selection, role: 'reader' })
  }
}

function recordOrchUse(
  collector: Collector,
  orchKey: string,
  label: string,
  selection: StackSelection,
): void {
  const clean = orchKey.trim()
  if (clean === '') {
    return
  }
  let list = collector.orchMap.get(clean)
  if (list === undefined) {
    list = []
    collector.orchMap.set(clean, list)
  }
  addUniqueRef(list, { label, selection, role: 'reader' })
}

function visitBindingExpr(
  collector: Collector,
  expr: BindingExpr | undefined,
  label: string,
  selection: StackSelection,
): void {
  for (const ref of extractBindingExprRefs(expr)) {
    if (ref.kind === 'state') {
      recordStateRead(collector, ref.path, label, selection)
    }
  }
}

function visitActionInputs(
  collector: Collector,
  inputs: Readonly<Record<string, BindingExpr>> | undefined,
  label: string,
  selection: StackSelection,
): void {
  if (inputs === undefined) {
    return
  }
  for (const expr of Object.values(inputs)) {
    visitBindingExpr(collector, expr, label, selection)
  }
}

function visitPredicateStateReads(
  collector: Collector,
  pred: import('./spec.ts').PredicateExpr | undefined,
  label: string,
  selection: StackSelection,
): void {
  for (const ref of extractPredicateExprRefs(pred)) {
    if (ref.kind === 'state') {
      recordStateRead(collector, ref.path, label, selection)
    }
  }
}

function visitFreshnessCheckAction(
  collector: Collector,
  action: Extract<StackAction, { type: 'freshnessCheck' }>,
  label: string,
  selection: StackSelection,
): void {
  recordOrchUse(collector, action.binding, label, selection)
  recordStateRead(collector, rootStateKey(action.stagedRowsPath), label, selection)
  visitActionInputs(collector, action.inputs, label, selection)
  if (action.targetStateKey) {
    recordStateWrite(collector, action.targetStateKey, label, selection)
  }
  if (action.message !== undefined) {
    visitBindingExpr(collector, action.message, label, selection)
  }
}

function visitFlowAction(
  collector: Collector,
  action: StackAction,
  label: string,
  selection: StackSelection,
): void {
  if (action.type === 'freshnessCheck') {
    visitFreshnessCheckAction(collector, action, label, selection)
    return
  }
  if (action.type === 'collection') {
    recordStateWrite(collector, action.target, label, selection)
    visitActionInputs(collector, action.values, label, selection)
    visitBindingExpr(collector, action.duplicateMessage, label, selection)
    visitPredicateStateReads(collector, action.where, label, selection)
  } else if (action.type === 'scanMatch') {
    recordStateRead(collector, action.rowsPath, label, selection)
    if (action.packTablePath) {
      recordStateRead(collector, action.packTablePath, label, selection)
    }
    if (action.targetStateKey) {
      recordStateWrite(collector, action.targetStateKey, label, selection)
    }
    if (action.quantityStateKey) {
      recordStateWrite(collector, action.quantityStateKey, label, selection)
    }
    visitBindingExpr(collector, action.value, label, selection)
  } else if (action.type === 'if' || action.type === 'assert') {
    visitPredicateStateReads(collector, action.when, label, selection)
    if (action.type === 'assert') {
      visitBindingExpr(collector, action.message, label, selection)
    }
  } else if (action.type === 'confirm') {
    visitBindingExpr(collector, action.title, label, selection)
    visitBindingExpr(collector, action.message, label, selection)
  } else if (action.type === 'feedback') {
    visitBindingExpr(collector, action.message, label, selection)
    visitBindingExpr(collector, action.speak, label, selection)
  }
}

function visitSingleAction(
  collector: Collector,
  action: StackAction,
  label: string,
  selection: StackSelection,
): void {
  if (action.type === 'setState') {
    recordStateWrite(collector, action.key, label, selection)
    visitBindingExpr(collector, action.value, label, selection)
  } else if (action.type === 'callOrchestration') {
    recordOrchUse(collector, action.binding, label, selection)
    visitActionInputs(collector, action.inputs, label, selection)
    visitActionInputs(collector, action.repeatingInputs, label, selection)
    if (action.repeatingRowsPath) {
      recordStateRead(collector, action.repeatingRowsPath, label, selection)
    }
    if (action.targetStateKey) {
      recordStateWrite(collector, action.targetStateKey, label, selection)
    }
  } else if (action.type === 'openE1App') {
    visitActionInputs(collector, action.params, label, selection)
  } else if (action.type === 'writeTag') {
    visitBindingExpr(collector, action.value, label, selection)
  } else if (action.type === 'printLabel') {
    if (action.binding) {
      recordOrchUse(collector, action.binding, label, selection)
    }
    visitActionInputs(collector, action.inputs, label, selection)
  } else {
    visitFlowAction(collector, action, label, selection)
  }
}

function visitActions(
  collector: Collector,
  actions: readonly StackAction[] | undefined,
  label: string,
  selection: StackSelection,
): void {
  walkActionTree(actions, (action) => visitSingleAction(collector, action, label, selection))
}

function visitFormBlock(
  collector: Collector,
  card: StackCard,
  block: Extract<StackBlock, { kind: 'form' }>,
): void {
  for (const field of block.fields) {
    const sel: StackSelection = {
      kind: 'field',
      cardId: card.id,
      formId: block.id,
      fieldId: field.id,
    }
    const label = `${card.title} · Field "${field.label}"`
    recordStateWrite(collector, field.stateKey, label, sel)
    if (field.optionsSource?.rowsPath) {
      recordStateRead(collector, field.optionsSource.rowsPath, label, sel)
    }
    if (field.lookupBinding) {
      recordOrchUse(collector, field.lookupBinding, label, sel)
    }
    for (const mode of field.searchModes ?? []) {
      recordOrchUse(collector, mode.binding, `${label} · Search "${mode.label}"`, sel)
    }
    if (field.unitKey) {
      recordStateRead(collector, field.unitKey, label, sel)
    }
    for (const rule of field.scanRules ?? []) {
      if (rule.targetStateKey) {
        recordStateWrite(collector, rule.targetStateKey, `${label} · Scan "${rule.label}"`, sel)
      }
      visitActions(collector, rule.onMatch, `${label} · Scan "${rule.label}"`, sel)
    }
    visitActions(collector, field.onChange, label, sel)
    visitActions(collector, field.onScan, `${label} · onScan`, sel)
  }
  for (const btn of block.actions) {
    const sel: StackSelection = {
      kind: 'action',
      cardId: card.id,
      blockId: block.id,
      buttonId: btn.id,
    }
    visitActions(collector, btn.actions, `${card.title} · Button "${btn.label}"`, sel)
  }
}

function visitTableBlock(
  collector: Collector,
  card: StackCard,
  block: Extract<StackBlock, { kind: 'table' }>,
): void {
  const sel: StackSelection = { kind: 'block', cardId: card.id, blockId: block.id }
  const label = `${card.title} · Table "${block.title}"`
  const key = rootStateKey(block.rowsPath)
  recordStateRead(collector, key, label, sel)
  collector.rowReaders.push({
    stateKey: key,
    label: `Table "${block.title}"`,
    location: `cards.${card.id}.${block.id}`,
    selection: sel,
  })
  if (block.allowAddRow) {
    recordStateWrite(collector, key, `${label} (+ Add row)`, sel)
  }
  if (block.selectStateKey) {
    recordStateWrite(collector, block.selectStateKey, `${label} (selected row)`, sel)
  }
  if (block.filterStateKey) {
    recordStateWrite(collector, block.filterStateKey, `${label} (filter)`, sel)
  }
  visitActions(collector, block.rowActions, `${label} (row action)`, sel)
  for (const btn of block.rowButtons ?? []) {
    visitActions(collector, btn.actions, `${label} · ${btn.label}`, sel)
  }
  for (const btn of block.groupHeader?.actions ?? []) {
    visitActions(collector, btn.actions, `${label} · Group · ${btn.label}`, sel)
  }
  if (block.bulkAction) {
    recordOrchUse(collector, block.bulkAction.binding, `${label} · ${block.bulkAction.label}`, sel)
    for (const expr of Object.values(block.bulkAction.inputs)) {
      visitBindingExpr(collector, expr, `${label} · ${block.bulkAction.label}`, sel)
    }
    visitActions(collector, block.bulkAction.onSuccess, `${label} · ${block.bulkAction.label}`, sel)
  }
}

function visitDisplayBlock(
  collector: Collector,
  card: StackCard,
  block: StackBlock,
  sel: StackSelection,
): void {
  if (block.kind === 'chart') {
    const key = rootStateKey(block.rowsPath)
    const label = `${card.title} · Chart "${block.title}"`
    recordStateRead(collector, key, label, sel)
    collector.rowReaders.push({
      stateKey: key,
      label: `Chart "${block.title}"`,
      location: `cards.${card.id}.${block.id}`,
      selection: sel,
    })
    if (block.filterStateKey) {
      recordStateWrite(collector, block.filterStateKey, `${label} (cross-filter)`, sel)
    }
  } else if (block.kind === 'metrics') {
    for (const item of block.items) {
      const key = rootStateKey(item.rowsPath)
      const label = `${card.title} · KPI "${item.label}"`
      recordStateRead(collector, key, label, sel)
      collector.rowReaders.push({
        stateKey: key,
        label: `Metric "${item.label}"`,
        location: `cards.${card.id}.${block.id}`,
        selection: sel,
      })
      if (item.filterStateKey) {
        recordStateWrite(collector, item.filterStateKey, `${label} (drill-down)`, sel)
      }
      visitActions(collector, item.onClick, label, sel)
    }
  } else if (block.kind === 'facts') {
    const label = `${card.title} · Facts "${block.title ?? block.id}"`
    for (const item of block.items) {
      visitBindingExpr(collector, item.value, label, sel)
    }
  } else if (block.kind === 'banner') {
    const label = `${card.title} · Banner`
    visitBindingExpr(collector, block.title, label, sel)
    visitBindingExpr(collector, block.message, label, sel)
  } else if (block.kind === 'rawResponse') {
    recordStateRead(collector, block.valuePath, `${card.title} · ${block.label}`, sel)
  }
}

function visitAttachmentsBlock(
  collector: Collector,
  card: StackCard,
  block: Extract<StackBlock, { kind: 'attachments' }>,
  sel: StackSelection,
): void {
  const label = `${card.title} · Attachments "${block.title}"`
  recordOrchUse(collector, block.binding, label, sel)
  if (block.addBinding) {
    recordOrchUse(collector, block.addBinding, label, sel)
  }
  if (block.uploadBinding) {
    recordOrchUse(collector, block.uploadBinding, label, sel)
  }
  for (const expr of Object.values(block.inputs)) {
    visitBindingExpr(collector, expr, label, sel)
  }
}

function visitActionsBlock(
  collector: Collector,
  card: StackCard,
  block: Extract<StackBlock, { kind: 'actions' }>,
): void {
  for (const btn of block.buttons) {
    const btnSel: StackSelection = {
      kind: 'action',
      cardId: card.id,
      blockId: block.id,
      buttonId: btn.id,
    }
    visitActions(collector, btn.actions, `${card.title} · Button "${btn.label}"`, btnSel)
  }
}

function visitBlock(collector: Collector, card: StackCard, block: StackBlock): void {
  const sel: StackSelection = { kind: 'block', cardId: card.id, blockId: block.id }
  const childLists = getBlockChildLists(block)
  if (childLists.length > 0) {
    for (const slot of childLists) {
      for (const child of slot.blocks) {
        visitBlock(collector, card, child)
      }
    }
    return
  }
  if (block.kind === 'form') {
    visitFormBlock(collector, card, block)
  } else if (block.kind === 'table') {
    visitTableBlock(collector, card, block)
  } else if (block.kind === 'actions') {
    visitActionsBlock(collector, card, block)
  } else if (block.kind === 'fileUpload') {
    recordStateWrite(
      collector,
      block.targetStateKey,
      `${card.title} · Upload "${block.title}"`,
      sel,
    )
  } else if (block.kind === 'attachments') {
    visitAttachmentsBlock(collector, card, block, sel)
  } else {
    visitDisplayBlock(collector, card, block, sel)
  }
}

function collectUnwiredReads(collector: Collector): readonly UnwiredStateRead[] {
  const unwiredReads: UnwiredStateRead[] = []
  const seen = new Set<string>()
  for (const reader of collector.rowReaders) {
    const bucket = collector.stateMap.get(reader.stateKey)
    const dedupeKey = `${reader.location}:${reader.stateKey}`
    if (reader.stateKey !== '' && (bucket?.writers.length ?? 0) === 0 && !seen.has(dedupeKey)) {
      seen.add(dedupeKey)
      unwiredReads.push(reader)
    }
  }
  return unwiredReads
}

function seedSingleResourceLineage(
  collector: Collector,
  resId: string,
  res: NonNullable<StackSpec['resources']>[string],
): void {
  const targetKey = res.targetStateKey?.trim() || resId
  const label = `Resource "${resId}"`
  recordStateWrite(collector, targetKey, label, { kind: 'stack' })
  if (res.binding !== undefined && res.binding.trim() !== '') {
    recordOrchUse(collector, res.binding, label, { kind: 'stack' })
  }
  for (const expr of Object.values(res.params ?? {})) {
    visitBindingExpr(collector, expr, label, { kind: 'stack' })
  }
  for (const expr of res.mediaObject?.keyInputs ?? []) {
    visitBindingExpr(collector, expr, label, { kind: 'stack' })
  }
}

function seedSingleTransactionLineage(
  collector: Collector,
  txId: string,
  tx: NonNullable<StackSpec['transactions']>[string],
): void {
  const label = `Transaction "${tx.label || txId}"`
  for (const step of tx.steps) {
    const stepLabel = `${label} · ${step.label}`
    if (step.kind === 'orchestration') {
      recordOrchUse(collector, step.binding, stepLabel, { kind: 'stack' })
      if (step.targetStateKey !== undefined && step.targetStateKey.trim() !== '') {
        recordStateWrite(collector, step.targetStateKey, stepLabel, { kind: 'stack' })
      }
      visitActionInputs(collector, step.inputs, stepLabel, { kind: 'stack' })
    } else if (step.kind === 'mediaUpload') {
      recordStateRead(collector, step.filesStateKey, stepLabel, { kind: 'stack' })
      for (const expr of step.keyInputs) {
        visitBindingExpr(collector, expr, stepLabel, { kind: 'stack' })
      }
    } else if (step.kind === 'forEach') {
      recordOrchUse(collector, step.binding, stepLabel, { kind: 'stack' })
      recordStateRead(collector, rootStateKey(step.rowsPath), stepLabel, { kind: 'stack' })
      if (step.childRowsPath) {
        recordStateRead(collector, rootStateKey(step.childRowsPath), stepLabel, { kind: 'stack' })
      }
      visitActionInputs(collector, step.inputs, stepLabel, { kind: 'stack' })
    } else if (step.kind === 'freshness') {
      recordOrchUse(collector, step.binding, stepLabel, { kind: 'stack' })
      recordStateRead(collector, rootStateKey(step.stagedRowsPath), stepLabel, { kind: 'stack' })
      visitActionInputs(collector, step.inputs, stepLabel, { kind: 'stack' })
    } else {
      visitBindingExpr(collector, step.copies, stepLabel, { kind: 'stack' })
    }
  }
}

function seedSignalsLineage(collector: Collector, spec: StackSpec): void {
  for (const [sigId, sig] of Object.entries(spec.signals ?? {})) {
    const targetKey = sig.targetStateKey?.trim()
    if (targetKey !== undefined && targetKey !== '') {
      recordStateWrite(collector, targetKey, `Signal "${sig.label || sigId}"`, { kind: 'stack' })
    }
  }
}

function seedApprovalsLineage(collector: Collector, spec: StackSpec): void {
  for (const [policyId, policy] of Object.entries(spec.approvals ?? {})) {
    const label = `Approval "${policy.label || policyId}"`
    recordOrchUse(collector, policy.approveBinding, label, { kind: 'stack' })
    if (policy.rejectBinding !== undefined && policy.rejectBinding.trim() !== '') {
      recordOrchUse(collector, policy.rejectBinding, label, { kind: 'stack' })
    }
    visitBindingExpr(collector, policy.amountExpr, label, { kind: 'stack' })
    for (const expr of Object.values(policy.approveInputs)) {
      visitBindingExpr(collector, expr, label, { kind: 'stack' })
    }
    for (const expr of Object.values(policy.rejectInputs ?? {})) {
      visitBindingExpr(collector, expr, label, { kind: 'stack' })
    }
  }
}

function seedResourcesAndSignalsLineage(collector: Collector, spec: StackSpec): void {
  for (const stateKey of Object.keys(spec.cafeOneParams ?? {})) {
    recordStateWrite(collector, stateKey, 'CaféOne parameter', { kind: 'stack' })
  }
  seedApprovalsLineage(collector, spec)
  for (const [txId, tx] of Object.entries(spec.transactions ?? {})) {
    seedSingleTransactionLineage(collector, txId, tx)
  }
  for (const [resId, res] of Object.entries(spec.resources ?? {})) {
    seedSingleResourceLineage(collector, resId, res)
  }
  seedSignalsLineage(collector, spec)
}

function seedTopLevelLineage(collector: Collector, spec: StackSpec): void {
  for (const param of spec.urlParams ?? []) {
    recordStateWrite(collector, param, 'URL / CaféOne parameter', { kind: 'stack' })
  }
  seedResourcesAndSignalsLineage(collector, spec)
  for (const [key, val] of Object.entries(spec.initialState)) {
    if (Array.isArray(val) && val.length > 0) {
      recordStateWrite(collector, key, 'Initial state rows', { kind: 'stack' })
    }
  }
  for (const [scriptId, script] of Object.entries(spec.scripts ?? {})) {
    for (const match of script.code.matchAll(SCRIPT_SET_STATE)) {
      const targetKey = match[1]
      if (targetKey) {
        recordStateWrite(collector, targetKey, `Script "${script.label}"`, {
          kind: 'script',
          scriptId,
        })
      }
    }
  }
  if (spec.meta.emailBinding) {
    recordOrchUse(collector, spec.meta.emailBinding, 'Email summary action', { kind: 'stack' })
  }
}

/** Analyzes state key writers/readers, orchestration references, and unwired row readers across a StackSpec. */
export function analyzeStackDataFlow(spec: StackSpec): StackDataFlowReport {
  const collector: Collector = {
    stateMap: new Map(),
    orchMap: new Map(),
    rowReaders: [],
  }
  seedTopLevelLineage(collector, spec)
  for (const card of spec.cards) {
    visitActions(collector, card.onEnter, `${card.title} · When card opens`, {
      kind: 'card',
      cardId: card.id,
    })
    for (const block of card.blocks) {
      visitBlock(collector, card, block)
    }
  }
  const unwiredReads = collectUnwiredReads(collector)
  const byStateKey: Record<string, StateKeyLineage> = {}
  for (const [key, bucket] of collector.stateMap.entries()) {
    byStateKey[key] = { key, writers: bucket.writers, readers: bucket.readers }
  }
  const byOrchestration: Record<string, readonly DataFlowRef[]> = {}
  for (const [key, refs] of collector.orchMap.entries()) {
    byOrchestration[key] = refs
  }
  return { byStateKey, byOrchestration, unwiredReads }
}
