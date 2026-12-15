import { transactionStepBindingKey } from './action-descriptors.ts'
import type { StackSelection } from './stack-patch.ts'
import type { StackBlock, StackCard, StackSpec } from './spec.ts'
import { walkStackSpec, type StackExprContext, type StackStateRef } from './stack-ir.ts'
import { isLeafKind, type BespokeKind } from './leaves/index.ts'

// Pure static data-lineage analyzer for StackSpec v1.
// Traces every state key producer/consumer and every orchestration usage across cards, blocks,
// fields, and actions so Studio can render clickable "Used in N places" chips and warn on unwired reads.

export interface DataFlowRef {
  readonly label: string
  readonly selection: StackSelection
  readonly role: 'writer' | 'reader'
  readonly path?: string | undefined
  readonly location?: string | undefined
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

interface LocationScope {
  readonly label: string
  readonly selection: StackSelection
}

interface BlockContext {
  readonly card: StackCard
  readonly block: StackBlock
  readonly location: string
  readonly label: string
  readonly selection: StackSelection
}

interface FlowContext {
  readonly collector: Collector
  readonly scopes: Map<string, LocationScope>
  readonly card: StackCard
}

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
  const sig = `${next.role}:${next.label}:${JSON.stringify(next.selection)}:${next.path ?? ''}:${next.location ?? ''}`
  if (
    !list.some(
      (item) =>
        `${item.role}:${item.label}:${JSON.stringify(item.selection)}:${item.path ?? ''}:${item.location ?? ''}` ===
        sig,
    )
  ) {
    list.push(next)
  }
}

function recordStateWrite(
  collector: Collector,
  key: string,
  label: string,
  selection: StackSelection,
  location?: string,
): void {
  const bucket = ensureStateBucket(collector, key)
  if (bucket !== undefined) {
    addUniqueRef(bucket.writers, {
      label,
      selection,
      role: 'writer',
      path: key,
      location,
    })
  }
}

function recordStateRead(
  collector: Collector,
  key: string,
  label: string,
  selection: StackSelection,
  location?: string,
): void {
  const bucket = ensureStateBucket(collector, key)
  if (bucket !== undefined) {
    addUniqueRef(bucket.readers, {
      label,
      selection,
      role: 'reader',
      path: key,
      location,
    })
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

function registerScope(
  scopes: Map<string, LocationScope>,
  location: string,
  label: string,
  selection: StackSelection,
): void {
  scopes.set(location, { label, selection })
}

function resolveScope(scopes: Map<string, LocationScope>, at: string): LocationScope {
  let best: LocationScope | undefined
  let bestLength = -1
  for (const [location, scope] of scopes) {
    if (at === location || at.startsWith(`${location}.`)) {
      if (location.length > bestLength) {
        best = scope
        bestLength = location.length
      }
    }
  }
  return best ?? { label: 'Stack', selection: { kind: 'stack' } }
}

const BLOCK_LABELS: {
  readonly [K in BespokeKind]: (card: StackCard, block: Extract<StackBlock, { kind: K }>) => string
} = {
  section: (card, block) => `${card.title} · Section "${block.title}"`,
  split: (card) => `${card.title} · Split`,
  tabs: (card) => `${card.title} · Tabs`,
  form: (card) => `${card.title} · Form`,
  facts: (card, block) => `${card.title} · Facts "${block.title ?? block.id}"`,
  metrics: (card, block) => `${card.title} · Metrics "${block.title ?? block.id}"`,
  table: (card, block) => `${card.title} · Table "${block.title}"`,
  chart: (card, block) => `${card.title} · Chart "${block.title}"`,
  actions: (card) => `${card.title} · Actions`,
  rawResponse: (card, block) => `${card.title} · ${block.label}`,
  attachments: (card, block) => `${card.title} · Attachments "${block.title}"`,
  fileUpload: (card, block) => `${card.title} · Upload "${block.title}"`,
  decisionBar: (card) => `${card.title} · Decision Bar`,
}

function leafBlockLabel(card: StackCard, block: StackBlock): string {
  const kind = `${block.kind.charAt(0).toUpperCase()}${block.kind.slice(1)}`
  return `${card.title} · ${kind}`
}

function blockLabel(card: StackCard, block: StackBlock): string {
  if (isLeafKind(block.kind)) {
    return leafBlockLabel(card, block)
  }
  const fn = BLOCK_LABELS[block.kind] as (c: StackCard, b: StackBlock) => string
  return fn(card, block)
}

function pushRowReader(
  collector: Collector,
  statePath: string,
  label: string,
  location: string,
  selection: StackSelection,
): void {
  collector.rowReaders.push({
    stateKey: rootStateKey(statePath),
    label,
    location,
    selection,
  })
}

function registerTableFlow(
  context: FlowContext,
  block: Extract<StackBlock, { kind: 'table' }>,
  label: string,
  selection: StackSelection,
  location: string,
): void {
  registerScope(context.scopes, `${location}.selectStateKey`, `${label} (selected row)`, selection)
  registerScope(context.scopes, `${location}.filterStateKey`, `${label} (filter)`, selection)
  registerScope(context.scopes, `${location}.allowAddRow`, `${label} (+ Add row)`, selection)
  registerScope(context.scopes, `${location}.rowActions`, `${label} (row action)`, selection)
  if (block.bulkAction !== undefined) {
    registerScope(
      context.scopes,
      `${location}.bulkAction`,
      `${label} · ${block.bulkAction.label}`,
      selection,
    )
  }
  pushRowReader(context.collector, block.rowsPath, `Table "${block.title}"`, location, selection)
}

function registerChartFlow(
  context: FlowContext,
  block: Extract<StackBlock, { kind: 'chart' }>,
  label: string,
  selection: StackSelection,
  location: string,
): void {
  registerScope(context.scopes, `${location}.filterStateKey`, `${label} (cross-filter)`, selection)
  pushRowReader(context.collector, block.rowsPath, `Chart "${block.title}"`, location, selection)
}

function registerMetricsFlow(
  context: FlowContext,
  block: Extract<StackBlock, { kind: 'metrics' }>,
  _label: string,
  selection: StackSelection,
  location: string,
): void {
  for (const item of block.items) {
    const itemLocation = `${location}.${item.id}`
    const itemLabel = `${context.card.title} · KPI "${item.label}"`
    registerScope(context.scopes, itemLocation, itemLabel, selection)
    registerScope(
      context.scopes,
      `${itemLocation}.filterStateKey`,
      `${itemLabel} (drill-down)`,
      selection,
    )
    pushRowReader(context.collector, item.rowsPath, `Metric "${item.label}"`, location, selection)
  }
}

function registerAttachmentsFlow(
  context: FlowContext,
  block: Extract<StackBlock, { kind: 'attachments' }>,
  label: string,
  selection: StackSelection,
): void {
  recordOrchUse(context.collector, block.binding, label, selection)
  if (block.addBinding !== undefined) {
    recordOrchUse(context.collector, block.addBinding, label, selection)
  }
  if (block.uploadBinding !== undefined) {
    recordOrchUse(context.collector, block.uploadBinding, label, selection)
  }
}

const BLOCK_FLOW_HANDLERS: {
  readonly [K in BespokeKind]: (
    context: FlowContext,
    block: Extract<StackBlock, { kind: K }>,
    label: string,
    selection: StackSelection,
    location: string,
  ) => void
} = {
  section: () => {},
  split: () => {},
  tabs: () => {},
  form: () => {},
  facts: () => {},
  metrics: registerMetricsFlow,
  table: registerTableFlow,
  chart: registerChartFlow,
  actions: () => {},
  rawResponse: () => {},
  attachments: registerAttachmentsFlow,
  fileUpload: () => {},
  decisionBar: () => {},
}

function handleBlock(
  collector: Collector,
  scopes: Map<string, LocationScope>,
  card: StackCard,
  block: StackBlock,
  ctx: StackExprContext,
): BlockContext {
  const selection: StackSelection = { kind: 'block', cardId: card.id, blockId: block.id }
  const label = blockLabel(card, block)
  registerScope(scopes, ctx.location, label, selection)
  const flowContext: FlowContext = { collector, scopes, card }
  if (!isLeafKind(block.kind)) {
    const handler = BLOCK_FLOW_HANDLERS[block.kind] as (
      c: FlowContext,
      b: StackBlock,
      l: string,
      s: StackSelection,
      at: string,
    ) => void
    handler(flowContext, block, label, selection, ctx.location)
  }
  return { card, block, location: ctx.location, label, selection }
}

function handleField(
  collector: Collector,
  scopes: Map<string, LocationScope>,
  owner: BlockContext | undefined,
  field: Extract<StackBlock, { kind: 'form' }>['fields'][number],
  formId: string,
  fieldCtx: StackExprContext,
): void {
  if (owner === undefined || owner.block.kind !== 'form') {
    return
  }
  const selection: StackSelection = {
    kind: 'field',
    cardId: owner.card.id,
    formId,
    fieldId: field.id,
  }
  const label = `${owner.card.title} · Field "${field.label}"`
  registerScope(scopes, fieldCtx.location, label, selection)
  registerScope(scopes, `${fieldCtx.location}.onScan`, `${label} · onScan`, selection)
  if (field.lookupBinding !== undefined) {
    recordOrchUse(collector, field.lookupBinding, label, selection)
  }
  for (const mode of field.searchModes ?? []) {
    recordOrchUse(collector, mode.binding, `${label} · Search "${mode.label}"`, selection)
  }
  for (const rule of field.scanRules ?? []) {
    registerScope(
      scopes,
      `${fieldCtx.location}.scanRules.${rule.id}`,
      `${label} · Scan "${rule.label}"`,
      selection,
    )
  }
}

function handleButton(
  scopes: Map<string, LocationScope>,
  owner: BlockContext | undefined,
  button: { readonly id: string; readonly label: string },
  buttonCtx: StackExprContext,
): void {
  if (owner === undefined) {
    return
  }
  if (owner.block.kind === 'table') {
    const isGroup = buttonCtx.location.startsWith(`${owner.location}.groupHeader.actions`)
    const label = isGroup
      ? `${owner.label} · Group · ${button.label}`
      : `${owner.label} · ${button.label}`
    registerScope(scopes, buttonCtx.location, label, owner.selection)
    return
  }
  if (owner.block.kind === 'actions' || owner.block.kind === 'form') {
    const selection: StackSelection = {
      kind: 'action',
      cardId: owner.card.id,
      blockId: owner.block.id,
      buttonId: button.id,
    }
    registerScope(
      scopes,
      buttonCtx.location,
      `${owner.card.title} · Button "${button.label}"`,
      selection,
    )
  }
}

function handleAction(
  collector: Collector,
  scopes: Map<string, LocationScope>,
  action: import('./spec.ts').StackAction,
  ctx: StackExprContext,
): void {
  const scope = resolveScope(scopes, ctx.location)
  if (action.type === 'callOrchestration') {
    recordOrchUse(collector, action.binding, scope.label, scope.selection)
  } else if (action.type === 'printLabel' && action.binding !== undefined) {
    recordOrchUse(collector, action.binding, scope.label, scope.selection)
  } else if (action.type === 'freshnessCheck') {
    recordOrchUse(collector, action.binding, scope.label, scope.selection)
  }
}

function handleStateRef(
  collector: Collector,
  scopes: Map<string, LocationScope>,
  ref: StackStateRef,
): void {
  const scope = resolveScope(scopes, ref.at)
  if (ref.kind === 'write') {
    recordStateWrite(collector, ref.path, scope.label, scope.selection, ref.at)
  } else {
    recordStateRead(collector, ref.path, scope.label, scope.selection, ref.at)
  }
}

function registerSeedScopes(spec: StackSpec, scopes: Map<string, LocationScope>): void {
  const stack: StackSelection = { kind: 'stack' }
  for (const [index] of (spec.urlParams ?? []).entries()) {
    registerScope(scopes, `urlParams.${index}`, 'URL / CaféOne parameter', stack)
  }
  for (const key of Object.keys(spec.cafeOneParams ?? {})) {
    registerScope(scopes, `cafeOneParams.${key}`, 'CaféOne parameter', stack)
  }
  for (const [key, value] of Object.entries(spec.initialState)) {
    if (Array.isArray(value) && value.length > 0) {
      registerScope(scopes, `initialState.${key}`, 'Initial state rows', stack)
    }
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

/** Analyzes state key writers/readers, orchestration references, and unwired row readers across a StackSpec. */
export function analyzeStackDataFlow(spec: StackSpec): StackDataFlowReport {
  const collector: Collector = {
    stateMap: new Map(),
    orchMap: new Map(),
    rowReaders: [],
  }
  const scopes = new Map<string, LocationScope>()
  registerSeedScopes(spec, scopes)
  if (spec.meta.emailBinding) {
    recordOrchUse(collector, spec.meta.emailBinding, 'Email summary action', { kind: 'stack' })
  }
  for (const derivedKey of Object.keys(spec.derived ?? {})) {
    registerScope(scopes, `derived.${derivedKey}`, `Derived "${derivedKey}"`, { kind: 'stack' })
  }
  let currentBlock: BlockContext | undefined
  walkStackSpec(spec, {
    onCard(card) {
      registerScope(scopes, `cards.${card.id}.guard`, `${card.title} · Guard`, {
        kind: 'card',
        cardId: card.id,
      })
      registerScope(scopes, `cards.${card.id}.onEnter`, `${card.title} · When card opens`, {
        kind: 'card',
        cardId: card.id,
      })
    },
    onBlock(block, ctx) {
      currentBlock = handleBlock(collector, scopes, ctx.card, block, ctx)
    },
    onField(field, formId, ctx) {
      handleField(collector, scopes, currentBlock, field, formId, ctx)
    },
    onButton(button, ctx) {
      handleButton(scopes, currentBlock, button, ctx)
    },
    onAction(action, _trigger, ctx) {
      handleAction(collector, scopes, action, ctx)
    },
    onStateRef(ref) {
      handleStateRef(collector, scopes, ref)
    },
    onResource(key, resource, location) {
      const label = `Resource "${key}"`
      const selection: StackSelection = { kind: 'stack' }
      registerScope(scopes, location, label, selection)
      if (resource.binding !== undefined && resource.binding.trim() !== '') {
        recordOrchUse(collector, resource.binding, label, selection)
      }
    },
    onTransaction(key, tx, location) {
      const baseLabel = `Transaction "${tx.label || key}"`
      const selection: StackSelection = { kind: 'stack' }
      registerScope(scopes, location, baseLabel, selection)
      tx.steps.forEach((step, index) => {
        const stepLocation = `${location}.steps.${index}`
        const stepLabel = `${baseLabel} · ${step.label}`
        registerScope(scopes, stepLocation, stepLabel, selection)
        const bindingKey = transactionStepBindingKey(step)
        if (bindingKey !== undefined) {
          recordOrchUse(collector, bindingKey, stepLabel, selection)
        }
      })
    },
    onApproval(key, policy, location) {
      const label = `Approval "${policy.label || key}"`
      const selection: StackSelection = { kind: 'stack' }
      registerScope(scopes, location, label, selection)
      recordOrchUse(collector, policy.approveBinding, label, selection)
      if (policy.rejectBinding !== undefined && policy.rejectBinding.trim() !== '') {
        recordOrchUse(collector, policy.rejectBinding, label, selection)
      }
    },
    onSignal(key, signal, location) {
      registerScope(scopes, location, `Signal "${signal.label || key}"`, { kind: 'stack' })
    },
    onScript(key, script, location) {
      registerScope(scopes, location, `Script "${script.label}"`, {
        kind: 'script',
        scriptId: key,
      })
    },
  })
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
