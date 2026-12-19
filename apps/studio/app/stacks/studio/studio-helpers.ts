import { assert, assertNever } from '@tamesystems/rondo-host'
import {
  LEAF_DEFS,
  applyStackPatch,
  createUniqueId,
  isLeafKind,
  findBlockInTree,
  getBlockChildLists,
  mapActionChildLists,
  mapBlockChildLists,
  projectReadOnlyActions,
  walkActionTree,
  walkBlockTree,
  type ActionButtonSpec,
  type CanvasDataScenario,
  type FormFieldSpec,
  type LintFinding,
  type StackAction,
  type BespokeKind,
  type StackBlock,
  type StackCard,
  type StackPatch,
  type StackEffectMode,
  type StackSelection,
  type StackSpec,
} from '@tamesystems/rondo-stacks'

import { blockCatalogLabel, blockLabel } from './block-catalog.ts'

export function collectBlockIds(blocks: readonly StackBlock[]): string[] {
  const ids: string[] = []
  walkBlockTree(blocks, (block) => {
    ids.push(block.id)
  })
  return ids
}

export function collectAllCardFieldIds(card: StackCard): string[] {
  const ids: string[] = []
  walkBlockTree(card.blocks, (block) => {
    if (block.kind === 'form') {
      ids.push(...block.fields.map((field) => field.id))
    }
  })
  return ids
}

function reconcileCardMemberSelection(
  card: StackCard,
  selection: Extract<StackSelection, { readonly kind: 'card' | 'block' | 'column' | 'action' }>,
): StackSelection {
  const fallback: StackSelection = { kind: 'card', cardId: card.id }
  switch (selection.kind) {
    case 'card':
      return selection
    case 'block':
      return findBlockInTree(card.blocks, selection.blockId) ? selection : fallback
    case 'column':
      return collectTableColumnKeys(card, selection.tableId).includes(selection.columnKey)
        ? selection
        : fallback
    case 'action': {
      const b = findBlockInTree(card.blocks, selection.blockId)
      return b && findButtonOnBlock(b, selection.buttonId) ? selection : fallback
    }
    default:
      return assertNever(selection)
  }
}

export function reconcileSelectionAfterSpecChange(
  spec: StackSpec,
  selection: StackSelection,
): StackSelection {
  if (!('cardId' in selection)) {
    switch (selection.kind) {
      case 'stack':
        return selection
      case 'orchestration':
        return Object.hasOwn(spec.orchestrations, selection.key) ? selection : { kind: 'stack' }
      case 'script':
        return spec.scripts?.[selection.scriptId] ? selection : { kind: 'stack' }
      default:
        return assertNever(selection)
    }
  }
  const card = spec.cards.find((c) => c.id === selection.cardId)
  if (!card) {
    return { kind: 'stack' }
  }
  if (selection.kind !== 'field') {
    return reconcileCardMemberSelection(card, selection)
  }
  let matchedFormId: string | undefined
  walkBlockTree(card.blocks, (block) => {
    if (block.kind === 'form' && block.fields.some((f) => f.id === selection.fieldId)) {
      matchedFormId = block.id
    }
  })
  return matchedFormId !== undefined
    ? { ...selection, formId: matchedFormId }
    : { kind: 'card', cardId: card.id }
}

export function collectFormFieldIds(card: StackCard, formId: string): string[] {
  const block = findBlockInTree(card.blocks, formId)
  return block?.kind === 'form' ? block.fields.map((field) => field.id) : []
}

export function collectTableColumnKeys(card: StackCard, tableId: string): string[] {
  const block = findBlockInTree(card.blocks, tableId)
  return block?.kind === 'table' ? block.columns.map((col) => col.key) : []
}

function starterReference(
  references: Readonly<Record<string, string>>,
  field: string,
  kind: StackBlock['kind'],
): string {
  const value = references[field]
  assert(
    value !== undefined && value.trim() !== '',
    `${kind} starter requires a ${field} reference`,
  )
  return value
}

const STARTER_BLOCK_FACTORY: Record<
  BespokeKind,
  (id: string, references: Readonly<Record<string, string>>) => StackBlock
> = {
  form: (id) => ({
    kind: 'form',
    id,
    columns: 2,
    fields: [
      {
        id: `${id}-field-1`,
        label: 'Search value',
        stateKey: `${id}_input`,
        kind: 'text',
        placeholder: 'Enter value…',
      },
    ],
    actions: [],
  }),
  table: (id) => ({
    kind: 'table',
    id,
    title: 'Results',
    rowsPath: 'results',
    emptyMessage: 'No rows loaded yet.',
    columns: [
      { key: 'COL_1', label: 'Column 1' },
      { key: 'COL_2', label: 'Status' },
    ],
  }),
  facts: (id) => ({
    kind: 'facts',
    id,
    title: 'Record details',
    items: [{ label: 'Field', value: 'Value' }],
  }),
  metrics: (id) => ({
    kind: 'metrics',
    id,
    title: 'Summary',
    items: [
      {
        id: `${id}-count`,
        label: 'Total rows',
        rowsPath: 'orders',
        aggregate: 'count',
        format: 'number',
      },
    ],
  }),
  section: (id) => ({ kind: 'section', id, title: 'New section', blocks: [] }),
  actions: (id) => ({
    kind: 'actions',
    id,
    buttons: [
      {
        id: `${id}-btn-1`,
        label: 'Run action',
        variant: 'secondary',
        actions: [{ type: 'resetState' }],
      },
    ],
  }),
  rawResponse: (id) => ({
    kind: 'rawResponse',
    id,
    label: 'Inspect raw JDE response',
    valuePath: 'lastResponse',
  }),
  split: (id) => ({
    kind: 'split',
    id,
    ratio: 'wideLeft',
    left: [
      {
        kind: 'table',
        id: `${id}-left-tbl`,
        title: 'Master list',
        rowsPath: 'results',
        selectStateKey: 'selectedItem',
        columns: [
          { key: 'id', label: 'ID' },
          { key: 'name', label: 'Description' },
        ],
      },
    ],
    right: [
      {
        kind: 'facts',
        id: `${id}-right-facts`,
        title: 'Selected detail',
        items: [
          { label: 'ID', value: { $state: 'selectedItem.id' } },
          { label: 'Description', value: { $state: 'selectedItem.name' } },
        ],
      },
    ],
  }),
  tabs: (id) => ({
    kind: 'tabs',
    id,
    tabs: [
      { key: 'open', label: 'Open Lines', blocks: [] },
      { key: 'staged', label: 'Staged', blocks: [] },
    ],
  }),
  attachments: (id, references) => ({
    kind: 'attachments',
    id,
    title: 'Media Object attachments',
    binding: starterReference(references, 'binding', 'attachments'),
    inputs: {},
    textKey: 'text',
    itemsPath: 'attachments',
  }),
  chart: (id) => ({
    kind: 'chart',
    id,
    title: 'Summary chart',
    chartType: 'horizontalBar',
    rowsPath: 'results',
    labelKey: 'Status',
    aggregate: 'count',
    maxBars: 10,
  }),
  fileUpload: (id) => ({
    kind: 'fileUpload',
    id,
    title: 'Upload spreadsheet',
    description: 'Choose a CSV or Excel (.xlsx) file to load rows into the table below.',
    targetStateKey: 'uploadedRows',
    requiredColumns: ['Order', 'Type'],
    maxRows: 500,
  }),
  decisionBar: (id, references) => ({
    kind: 'decisionBar',
    id,
    title: 'Approval decision',
    policyId: starterReference(references, 'policyId', 'decisionBar'),
    showSla: true,
  }),
}

export function createStarterBlock(
  kind: StackBlock['kind'],
  existingIds: readonly string[],
  references: Readonly<Record<string, string>> = {},
): StackBlock {
  const id = allocateUniqueId(kind, 'block', new Set(existingIds))
  if (isLeafKind(kind)) {
    return LEAF_DEFS[kind].starter(id)
  }
  return STARTER_BLOCK_FACTORY[kind](id, references)
}

interface ResolvedDotTarget {
  readonly card: StackCard
  readonly block?: StackBlock | undefined
  readonly fieldId?: string | undefined
  readonly fieldLabel?: string | undefined
  readonly buttonId?: string | undefined
  readonly buttonLabel?: string | undefined
  readonly detail?: string | undefined
}

function findButtonOnBlock(
  block: StackBlock,
  segment: string,
): { readonly id: string; readonly label: string } | undefined {
  if (block.kind === 'form') {
    const btn = block.actions.find((b) => b.id === segment)
    return btn ? { id: btn.id, label: btn.label } : undefined
  }
  if (block.kind === 'actions') {
    const btn = block.buttons.find((b) => b.id === segment)
    return btn ? { id: btn.id, label: btn.label } : undefined
  }
  return undefined
}

function findLeafOnBlock(
  block: StackBlock,
  remaining: readonly string[],
): Pick<ResolvedDotTarget, 'fieldId' | 'fieldLabel' | 'buttonId' | 'buttonLabel' | 'detail'> {
  const seg = remaining[0]
  if (seg === undefined) {
    return {}
  }
  if (seg === 'bulkAction') {
    return { detail: 'Bulk action' }
  }
  if (seg === 'rowActions') {
    return { detail: 'Row action' }
  }
  if (seg === 'addBinding') {
    return { detail: 'Add note' }
  }
  if (seg === 'rowButtons' && block.kind === 'table') {
    const rowBtn = block.rowButtons?.find((b) => b.id === remaining[1])
    return { detail: rowBtn ? rowBtn.label : 'Row buttons' }
  }
  if (block.kind === 'form') {
    const field = block.fields.find((f) => f.id === seg)
    if (field) {
      return { fieldId: field.id, fieldLabel: field.label }
    }
  }
  const btn = findButtonOnBlock(block, seg)
  if (btn) {
    return { buttonId: btn.id, buttonLabel: btn.label }
  }
  return {}
}

function walkDotBlocks(
  blocks: readonly StackBlock[],
  segments: readonly string[],
): { readonly block?: StackBlock | undefined; readonly rest: readonly string[] } {
  const head = segments[0]
  if (head === undefined) {
    return { rest: [] }
  }
  const match = blocks.find((b) => b.id === head)
  if (!match) {
    return { rest: segments }
  }
  const tail = segments.slice(1)
  const childSlots = getBlockChildLists(match)
  const onlySlot = childSlots[0]
  if (childSlots.length === 1 && onlySlot !== undefined && tail.length > 0) {
    const nested = walkDotBlocks(onlySlot.blocks, tail)
    return nested.block ? nested : { block: match, rest: tail }
  }
  if (childSlots.length > 1 && tail.length > 0) {
    const slotMatch = childSlots.find((s) => s.slot === tail[0])
    if (slotMatch !== undefined) {
      const nested = walkDotBlocks(slotMatch.blocks, tail.slice(1))
      return nested.block ? nested : { block: match, rest: tail }
    }
  }
  return { block: match, rest: tail }
}

function resolveDotLocation(spec: StackSpec, location: string): ResolvedDotTarget | undefined {
  if (!location.startsWith('cards.')) {
    return undefined
  }
  const segments = location.split('.')
  const cardId = segments[1]
  const card = spec.cards.find((c) => c.id === cardId)
  if (!card) {
    return undefined
  }
  const afterCard = segments.slice(2)
  if (afterCard[0] === 'onEnter') {
    return { card, detail: 'When card opens' }
  }
  const walked = walkDotBlocks(card.blocks, afterCard)
  if (!walked.block) {
    return { card }
  }
  return { card, block: walked.block, ...findLeafOnBlock(walked.block, walked.rest) }
}

const STATIC_LOCATION_LABELS: Readonly<Record<string, string>> = {
  'meta.docUrl': 'Stack settings · Help documentation URL',
  'meta.emailBinding': 'Stack settings · Email summary',
  initialCard: 'Stack settings · Starting card',
}

function formatResolvedTarget(resolved: ResolvedDotTarget): string {
  const parts = [resolved.card.title]
  if (resolved.block) {
    parts.push(blockLabel(resolved.block))
  }
  const leaf = resolved.buttonLabel ?? resolved.fieldLabel ?? resolved.detail
  if (leaf) {
    parts.push(leaf)
  }
  return parts.join(' · ')
}

function selectionFromDotTarget(resolved: ResolvedDotTarget): {
  readonly selection: StackSelection
  readonly cardId: string
} {
  const cardId = resolved.card.id
  if (resolved.block && resolved.buttonId) {
    return {
      cardId,
      selection: {
        kind: 'action',
        cardId,
        blockId: resolved.block.id,
        buttonId: resolved.buttonId,
      },
    }
  }
  if (resolved.block && resolved.fieldId) {
    return {
      cardId,
      selection: { kind: 'field', cardId, formId: resolved.block.id, fieldId: resolved.fieldId },
    }
  }
  if (resolved.block) {
    return { cardId, selection: { kind: 'block', cardId, blockId: resolved.block.id } }
  }
  return { cardId, selection: { kind: 'card', cardId } }
}

/** Converts an internal lint path (`cards.review.review-actions.btn-post-grid`) into a BA-friendly breadcrumb. */
export function humanizeFindingLocation(spec: StackSpec, location: string): string {
  const staticLabel = STATIC_LOCATION_LABELS[location]
  if (staticLabel !== undefined) {
    return staticLabel
  }
  if (location.startsWith('orchestrations.')) {
    const key = location.slice('orchestrations.'.length).split('.')[0] ?? ''
    return `Orchestration · ${spec.orchestrations[key]?.label ?? key}`
  }
  if (location.startsWith('scripts.')) {
    const id = location.slice('scripts.'.length).split('.')[0] ?? ''
    return `Script · ${spec.scripts?.[id]?.label ?? id}`
  }
  const resolved = resolveDotLocation(spec, location)
  return resolved ? formatResolvedTarget(resolved) : location
}

export function selectionForFinding(
  spec: StackSpec,
  finding: LintFinding,
): { readonly selection: StackSelection; readonly cardId?: string | undefined } {
  const location = finding.location
  if (location.startsWith('orchestrations.')) {
    const key = location.slice('orchestrations.'.length).split('.')[0] ?? ''
    if (key in spec.orchestrations) {
      return { selection: { kind: 'orchestration', key } }
    }
  }
  if (location.startsWith('scripts.')) {
    const scriptId = location.slice('scripts.'.length).split('.')[0] ?? ''
    if (spec.scripts && scriptId in spec.scripts) {
      return { selection: { kind: 'script', scriptId } }
    }
  }
  const resolved = resolveDotLocation(spec, location)
  return resolved ? selectionFromDotTarget(resolved) : { selection: { kind: 'stack' } }
}

export function stepUpSelection(selection: StackSelection): StackSelection {
  switch (selection.kind) {
    case 'field':
      return { kind: 'block', cardId: selection.cardId, blockId: selection.formId }
    case 'column':
      return { kind: 'block', cardId: selection.cardId, blockId: selection.tableId }
    case 'action':
      return { kind: 'block', cardId: selection.cardId, blockId: selection.blockId }
    case 'block':
      return { kind: 'card', cardId: selection.cardId }
    case 'card':
    case 'orchestration':
    case 'script':
    case 'stack':
      return { kind: 'stack' }
  }
}

export interface SelectionMutationPlan {
  readonly patch: StackPatch
  readonly nextSelection: StackSelection
  readonly nextCardId?: string | undefined
}

interface LocatedBlock {
  readonly block: StackBlock
  readonly parentBlockId?: string | undefined
  readonly pane?: 'left' | 'right' | undefined
}

function locateBlockWithParent(
  blocks: readonly StackBlock[],
  blockId: string,
  parentBlockId?: string,
  pane?: 'left' | 'right',
): LocatedBlock | undefined {
  for (const block of blocks) {
    if (block.id === blockId) {
      return { block, parentBlockId, pane }
    }
    for (const child of getBlockChildLists(block)) {
      const childPane = child.slot === 'left' || child.slot === 'right' ? child.slot : undefined
      const nested = locateBlockWithParent(child.blocks, blockId, block.id, childPane)
      if (nested) {
        return nested
      }
    }
  }
  return undefined
}

function reserveUnique(base: string, separator: string, existing: Set<string>): string {
  let candidate = base
  let suffix = 2
  while (existing.has(candidate)) {
    candidate = `${base}${separator}${suffix}`
    suffix += 1
  }
  existing.add(candidate)
  return candidate
}

/** Allocates a unique normalized kebab-case ID and reserves it in `existingIds`. */
export function allocateUniqueId(
  prefix: string,
  rawLabel: string,
  existingIds: Set<string>,
): string {
  const id = createUniqueId(prefix, rawLabel, existingIds)
  existingIds.add(id)
  return id
}

function normalizeStateKey(rawName: string): string {
  const trimmed = rawName.trim()
  if (/^[a-z][a-zA-Z0-9]*$/.test(trimmed)) {
    return trimmed
  }
  const snake = trimmed
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '_')
    .replaceAll(/^_+|_+$/g, '')
  return snake || 'item'
}

/** Normalizes to camelCase or snake_case BEFORE checking collisions and reserves the allocated key. */
export function allocateUniqueStateKey(rawName: string, existingKeys: Set<string>): string {
  return reserveUnique(normalizeStateKey(rawName), '_', existingKeys)
}

/** Normalizes to uppercase `COL_*` BEFORE checking collisions and reserves the allocated key. */
export function allocateUniqueColumnKey(rawLabel: string, existingKeys: Set<string>): string {
  const slug = rawLabel
    .trim()
    .toUpperCase()
    .replaceAll(/[^A-Z0-9]+/g, '_')
    .replaceAll(/^_+|_+$/g, '')
  const base = slug.startsWith('COL_') ? slug : `COL_${slug || 'ITEM'}`
  return reserveUnique(base, '_', existingKeys)
}

export function collectAllStateKeys(spec: StackSpec): Set<string> {
  const keys = new Set<string>(Object.keys(spec.initialState))
  for (const card of spec.cards) {
    walkBlockTree(card.blocks, (block) => {
      if (block.kind === 'form') {
        for (const field of block.fields) {
          keys.add(field.stateKey)
        }
      }
    })
  }
  return keys
}

export function collectCardButtonIdSet(card: StackCard): Set<string> {
  const ids = new Set<string>()
  walkBlockTree(card.blocks, (block) => {
    if (block.kind === 'form') {
      for (const btn of block.actions) {
        ids.add(btn.id)
      }
    } else if (block.kind === 'actions') {
      for (const btn of block.buttons) {
        ids.add(btn.id)
      }
    }
  })
  return ids
}

function cloneButtonWithFreshId(
  button: ActionButtonSpec,
  buttonIds: Set<string>,
  suffixCopy: boolean,
): ActionButtonSpec {
  const copy = structuredClone(button)
  const label = suffixCopy ? `${copy.label} (copy)` : copy.label
  const id = allocateUniqueId('btn', label, buttonIds)
  return { ...copy, id, label }
}

function cloneFieldWithFreshIds(
  field: FormFieldSpec,
  fieldIds: Set<string>,
  stateKeys: Set<string>,
  suffixCopy: boolean,
): FormFieldSpec {
  const copy = structuredClone(field)
  const label = suffixCopy ? `${copy.label} (copy)` : copy.label
  const id = allocateUniqueId('field', label, fieldIds)
  const stateKey = allocateUniqueStateKey(`${copy.stateKey}_copy`, stateKeys)
  return { ...copy, id, label, stateKey }
}

export function cloneBlockWithFreshIds(
  block: StackBlock,
  ids: {
    readonly blockIds: Set<string>
    readonly fieldIds: Set<string>
    readonly stateKeys: Set<string>
    readonly buttonIds: Set<string>
  },
): StackBlock {
  const copy = structuredClone(block)
  const nextId = allocateUniqueId(copy.kind, 'copy', ids.blockIds)
  if (getBlockChildLists(copy).length > 0) {
    return {
      ...mapBlockChildLists(copy, (list) =>
        list.map((child) => cloneBlockWithFreshIds(child, ids)),
      ),
      id: nextId,
    }
  }
  if (copy.kind === 'form') {
    return {
      ...copy,
      id: nextId,
      fields: copy.fields.map((f) => cloneFieldWithFreshIds(f, ids.fieldIds, ids.stateKeys, false)),
      actions: copy.actions.map((b) => cloneButtonWithFreshId(b, ids.buttonIds, false)),
    }
  }
  if (copy.kind === 'actions') {
    return {
      ...copy,
      id: nextId,
      buttons: copy.buttons.map((b) => cloneButtonWithFreshId(b, ids.buttonIds, false)),
    }
  }
  return { ...copy, id: nextId }
}

/** Builds an undoable paste patch with fresh block, field, button IDs and state keys across the entire subtree. */
export function buildPasteBlockPatch(
  spec: StackSpec,
  cardId: string,
  clipboardBlock: StackBlock,
): SelectionMutationPlan | undefined {
  const card = spec.cards.find((c) => c.id === cardId) ?? spec.cards[0]
  if (!card) {
    return undefined
  }
  const cloned = cloneBlockWithFreshIds(clipboardBlock, {
    blockIds: new Set(collectBlockIds(card.blocks)),
    fieldIds: new Set(collectAllCardFieldIds(card)),
    stateKeys: collectAllStateKeys(spec),
    buttonIds: collectCardButtonIdSet(card),
  })
  return {
    patch: { op: 'addBlock', cardId: card.id, block: cloned },
    nextSelection: { kind: 'block', cardId: card.id, blockId: cloned.id },
  }
}

function buildDuplicateCardPlan(spec: StackSpec, card: StackCard): SelectionMutationPlan {
  const existingCardIds = new Set(spec.cards.map((c) => c.id))
  const title = `${card.title} (copy)`
  const cardId = allocateUniqueId('card', title, existingCardIds)
  const ids = {
    blockIds: new Set<string>(),
    fieldIds: new Set<string>(),
    stateKeys: collectAllStateKeys(spec),
    buttonIds: new Set<string>(),
  }
  const clonedCard: StackCard = {
    ...structuredClone(card),
    id: cardId,
    title,
    blocks: card.blocks.map((b) => cloneBlockWithFreshIds(b, ids)),
  }
  return {
    patch: { op: 'addCard', card: clonedCard },
    nextSelection: { kind: 'card', cardId },
    nextCardId: cardId,
  }
}

function buildDuplicateBlockPlan(
  spec: StackSpec,
  cardId: string,
  blockId: string,
): SelectionMutationPlan | undefined {
  const card = spec.cards.find((c) => c.id === cardId)
  const located = card ? locateBlockWithParent(card.blocks, blockId) : undefined
  if (!card || !located) {
    return undefined
  }
  const cloned = cloneBlockWithFreshIds(located.block, {
    blockIds: new Set(collectBlockIds(card.blocks)),
    fieldIds: new Set(collectAllCardFieldIds(card)),
    stateKeys: collectAllStateKeys(spec),
    buttonIds: collectCardButtonIdSet(card),
  })
  return {
    patch: {
      op: 'addBlock',
      cardId: card.id,
      parentBlockId: located.parentBlockId,
      pane: located.pane,
      block: cloned,
    },
    nextSelection: { kind: 'block', cardId: card.id, blockId: cloned.id },
  }
}

function buildDuplicateFieldPlan(
  spec: StackSpec,
  cardId: string,
  formId: string,
  fieldId: string,
): SelectionMutationPlan | undefined {
  const card = spec.cards.find((c) => c.id === cardId)
  const form = card ? locateBlockWithParent(card.blocks, formId)?.block : undefined
  const field = form?.kind === 'form' ? form.fields.find((f) => f.id === fieldId) : undefined
  if (!card || !field) {
    return undefined
  }
  const cloned = cloneFieldWithFreshIds(
    field,
    new Set(collectAllCardFieldIds(card)),
    collectAllStateKeys(spec),
    true,
  )
  return {
    patch: { op: 'addFormField', cardId: card.id, formId, field: cloned },
    nextSelection: { kind: 'field', cardId: card.id, formId, fieldId: cloned.id },
  }
}

function buildDuplicateActionPlan(
  spec: StackSpec,
  cardId: string,
  blockId: string,
  buttonId: string,
): SelectionMutationPlan | undefined {
  const card = spec.cards.find((c) => c.id === cardId)
  const block = card ? locateBlockWithParent(card.blocks, blockId)?.block : undefined
  let sourceBtn: ActionButtonSpec | undefined
  if (block?.kind === 'form') {
    sourceBtn = block.actions.find((b) => b.id === buttonId)
  } else if (block?.kind === 'actions') {
    sourceBtn = block.buttons.find((b) => b.id === buttonId)
  }
  if (!card || !sourceBtn) {
    return undefined
  }
  const cloned = cloneButtonWithFreshId(sourceBtn, collectCardButtonIdSet(card), true)
  return {
    patch: { op: 'addCardAction', cardId: card.id, blockId, button: cloned },
    nextSelection: { kind: 'action', cardId: card.id, blockId, buttonId: cloned.id },
  }
}

/** Builds undoable patches to copy or move a block (and all nested children) onto another card. */
export function buildTransferBlockToCardPatches(
  spec: StackSpec,
  sourceCardId: string,
  blockId: string,
  targetCardId: string,
  mode: 'copy' | 'move',
): { readonly patches: readonly StackPatch[]; readonly nextSelection: StackSelection } | undefined {
  if (sourceCardId === targetCardId) {
    return undefined
  }
  const sourceCard = spec.cards.find((c) => c.id === sourceCardId)
  const targetCard = spec.cards.find((c) => c.id === targetCardId)
  const located = sourceCard ? locateBlockWithParent(sourceCard.blocks, blockId) : undefined
  if (!sourceCard || !targetCard || !located) {
    return undefined
  }
  const cloned =
    mode === 'copy'
      ? cloneBlockWithFreshIds(located.block, {
          blockIds: new Set(collectBlockIds(targetCard.blocks)),
          fieldIds: new Set(collectAllCardFieldIds(targetCard)),
          stateKeys: collectAllStateKeys(spec),
          buttonIds: collectCardButtonIdSet(targetCard),
        })
      : cloneBlockWithFreshIds(located.block, {
          blockIds: new Set(collectBlockIds(targetCard.blocks)),
          fieldIds: new Set(collectAllCardFieldIds(targetCard)),
          stateKeys: new Set(),
          buttonIds: collectCardButtonIdSet(targetCard),
        })
  const patches: StackPatch[] =
    mode === 'move'
      ? [
          { op: 'removeBlock', cardId: sourceCardId, blockId },
          { op: 'addBlock', cardId: targetCardId, block: cloned },
        ]
      : [{ op: 'addBlock', cardId: targetCardId, block: cloned }]
  return {
    patches,
    nextSelection: { kind: 'block', cardId: targetCardId, blockId: cloned.id },
  }
}

/** Builds an undoable duplicate patch for the selected Card, Block, Form Field, or Action Button. */
export function buildDuplicateSelectionPatch(
  spec: StackSpec,
  selection: StackSelection,
): SelectionMutationPlan | undefined {
  if (selection.kind === 'card') {
    const card = spec.cards.find((c) => c.id === selection.cardId)
    return card ? buildDuplicateCardPlan(spec, card) : undefined
  }
  if (selection.kind === 'block') {
    return buildDuplicateBlockPlan(spec, selection.cardId, selection.blockId)
  }
  if (selection.kind === 'field') {
    return buildDuplicateFieldPlan(spec, selection.cardId, selection.formId, selection.fieldId)
  }
  if (selection.kind === 'action') {
    return buildDuplicateActionPlan(spec, selection.cardId, selection.blockId, selection.buttonId)
  }
  return undefined
}

/** Builds a safe keyboard-delete patch for blocks, fields, buttons, or columns (never deletes whole cards). */
export function buildDeleteSelectionPatch(
  selection: StackSelection,
): SelectionMutationPlan | undefined {
  if (selection.kind === 'block') {
    return {
      patch: { op: 'removeBlock', cardId: selection.cardId, blockId: selection.blockId },
      nextSelection: { kind: 'card', cardId: selection.cardId },
    }
  }
  if (selection.kind === 'field') {
    return {
      patch: {
        op: 'removeFormField',
        cardId: selection.cardId,
        formId: selection.formId,
        fieldId: selection.fieldId,
      },
      nextSelection: { kind: 'block', cardId: selection.cardId, blockId: selection.formId },
    }
  }
  if (selection.kind === 'action') {
    return {
      patch: {
        op: 'removeActionButton',
        cardId: selection.cardId,
        blockId: selection.blockId,
        buttonId: selection.buttonId,
      },
      nextSelection: { kind: 'block', cardId: selection.cardId, blockId: selection.blockId },
    }
  }
  if (selection.kind === 'column') {
    return {
      patch: {
        op: 'removeTableColumn',
        cardId: selection.cardId,
        tableId: selection.tableId,
        columnKey: selection.columnKey,
      },
      nextSelection: { kind: 'block', cardId: selection.cardId, blockId: selection.tableId },
    }
  }
  return undefined
}

/** Maps every Studio canvas data preview scenario to its explicit non-live effect mode. */
export function resolveStudioScenarioEffectMode(scenario: CanvasDataScenario): StackEffectMode {
  return scenario === 'sandbox' ? 'simulation' : 'design'
}

export interface PreflightQuickFix {
  readonly label: string
  readonly patch: StackPatch
  readonly nextSelection?: StackSelection | undefined
}

function addConfirmToMutationSteps(
  actions: readonly StackAction[],
  spec: StackSpec,
): StackAction[] {
  return actions.map((step) => {
    const mapped = mapActionChildLists(step, (nested) => addConfirmToMutationSteps(nested, spec))
    if (mapped.type === 'callOrchestration') {
      return spec.orchestrations[mapped.binding]?.mode === 'mutation'
        ? { ...mapped, confirm: true }
        : mapped
    }
    if (mapped.type === 'runScript') {
      return spec.scripts?.[mapped.scriptId]?.mutates === true
        ? { ...mapped, confirm: true }
        : mapped
    }
    if (mapped.type === 'runTransaction' || mapped.type === 'writeTag') {
      return { ...mapped, confirm: true }
    }
    return mapped
  })
}

function stripMutatingSteps(actions: readonly StackAction[], spec: StackSpec): StackAction[] {
  return projectReadOnlyActions(spec, actions)
}

function findQuickFixForMissingConfirm(
  spec: StackSpec,
  finding: LintFinding,
): PreflightQuickFix | undefined {
  const target = selectionForFinding(spec, finding)
  if (target.selection.kind === 'action') {
    const { cardId, blockId, buttonId } = target.selection
    const card = spec.cards.find((c) => c.id === cardId)
    const block = card ? locateBlockWithParent(card.blocks, blockId)?.block : undefined
    let btn: ActionButtonSpec | undefined
    if (block?.kind === 'form') {
      btn = block.actions.find((b) => b.id === buttonId)
    } else if (block?.kind === 'actions') {
      btn = block.buttons.find((b) => b.id === buttonId)
    }
    if (btn) {
      return {
        label: 'Require confirmation',
        patch: {
          op: 'updateActionButton',
          cardId,
          blockId,
          buttonId,
          patch: { actions: addConfirmToMutationSteps(btn.actions, spec) },
        },
        nextSelection: target.selection,
      }
    }
  }
  const quoted = /"([^"]+)"/.exec(finding.message)?.[1]
  if (quoted) {
    const entry = Object.entries(spec.orchestrations).find(([, b]) => b.name === quoted)
    if (entry) {
      const [key, binding] = entry
      return {
        label: 'Add confirmation prompt',
        patch: {
          op: 'setOrchestration',
          key,
          binding: {
            ...binding,
            confirmMessage: 'EnterpriseOne will update this record immediately.',
          },
        },
        nextSelection: { kind: 'orchestration', key },
      }
    }
  }
  return undefined
}

function findQuickFixForInvalidRange(
  spec: StackSpec,
  finding: LintFinding,
): PreflightQuickFix | undefined {
  const target = selectionForFinding(spec, finding)
  if (target.selection.kind !== 'field') {
    return undefined
  }
  const { cardId, formId, fieldId } = target.selection
  const card = spec.cards.find((c) => c.id === cardId)
  const block = card ? locateBlockWithParent(card.blocks, formId)?.block : undefined
  const field = block?.kind === 'form' ? block.fields.find((f) => f.id === fieldId) : undefined
  if (!field || field.min === undefined || field.max === undefined || field.min <= field.max) {
    return undefined
  }
  return {
    label: 'Swap min & max',
    patch: {
      op: 'updateFormField',
      cardId,
      formId,
      fieldId,
      patch: { min: field.max, max: field.min },
    },
    nextSelection: target.selection,
  }
}

function findQuickFixForMutationOnEnter(
  spec: StackSpec,
  finding: LintFinding,
): PreflightQuickFix | undefined {
  const target = selectionForFinding(spec, finding)
  const card = target.cardId ? spec.cards.find((c) => c.id === target.cardId) : undefined
  if (!card?.onEnter || card.onEnter.length === 0) {
    return undefined
  }
  const cleaned = stripMutatingSteps(card.onEnter, spec)
  return {
    label: 'Remove auto-run write',
    patch: {
      op: 'updateCard',
      cardId: card.id,
      onEnter: cleaned.length > 0 ? cleaned : null,
    },
    nextSelection: { kind: 'card', cardId: card.id },
  }
}

function findQuickFixForMutationOnChange(
  spec: StackSpec,
  finding: LintFinding,
): PreflightQuickFix | undefined {
  const target = selectionForFinding(spec, finding)
  if (target.selection.kind !== 'field') {
    return undefined
  }
  const { cardId, formId, fieldId } = target.selection
  const card = spec.cards.find((c) => c.id === cardId)
  const block = card ? locateBlockWithParent(card.blocks, formId)?.block : undefined
  const field = block?.kind === 'form' ? block.fields.find((f) => f.id === fieldId) : undefined
  if (!field?.onChange || field.onChange.length === 0) {
    return undefined
  }
  const cleaned = stripMutatingSteps(field.onChange, spec)
  return {
    label: 'Remove auto-run write',
    patch: {
      op: 'updateFormField',
      cardId,
      formId,
      fieldId,
      patch: { onChange: cleaned.length > 0 ? cleaned : undefined },
    },
    nextSelection: target.selection,
  }
}

/** Builds a safe 1-click undoable patch for fixable preflight findings, or undefined when manual review is needed. */
export function buildQuickFixForFinding(
  spec: StackSpec,
  finding: LintFinding,
): PreflightQuickFix | undefined {
  if (finding.code === 'MUTATION_WITHOUT_CONFIRM') {
    return findQuickFixForMissingConfirm(spec, finding)
  }
  if (finding.code === 'MUTATION_ON_ENTER') {
    return findQuickFixForMutationOnEnter(spec, finding)
  }
  if (finding.code === 'MUTATION_ON_CHANGE') {
    return findQuickFixForMutationOnChange(spec, finding)
  }
  if (finding.code === 'INVALID_FIELD_RANGE') {
    return findQuickFixForInvalidRange(spec, finding)
  }
  if (finding.code === 'INVALID_LINK' && finding.location === 'meta.docUrl') {
    return {
      label: 'Clear invalid help URL',
      patch: { op: 'setMeta', docUrl: '' },
      nextSelection: { kind: 'stack' },
    }
  }
  return undefined
}

export interface ResourceUsage {
  readonly label: string
  readonly context: string
  readonly selection: StackSelection
}

export type ResourceUsageTarget =
  | { readonly kind: 'orchestration'; readonly key: string }
  | { readonly kind: 'script'; readonly scriptId: string }
  | { readonly kind: 'stateKey'; readonly stateKey: string }

function actionListUsesBinding(actions: readonly StackAction[] | undefined, key: string): boolean {
  let found = false
  walkActionTree(actions, (step) => {
    if (
      (step.type === 'callOrchestration' && step.binding === key) ||
      (step.type === 'printLabel' && step.binding === key)
    ) {
      found = true
      return false
    }
    return undefined
  })
  return found
}

function actionListUsesScript(
  actions: readonly StackAction[] | undefined,
  scriptId: string,
): boolean {
  let found = false
  walkActionTree(actions, (step) => {
    if (step.type === 'runScript' && step.scriptId === scriptId) {
      found = true
      return false
    }
    return undefined
  })
  return found
}

function stringReferencesStateKey(text: string, stateKey: string): boolean {
  return (
    text === stateKey ||
    text.startsWith(`${stateKey}.`) ||
    text.includes(`{{${stateKey}}}`) ||
    text.includes(`{{${stateKey}.`)
  )
}

function valueReferencesStateKey(value: unknown, stateKey: string): boolean {
  if (typeof value === 'string') {
    return stringReferencesStateKey(value, stateKey)
  }
  if (Array.isArray(value)) {
    return value.some((item) => valueReferencesStateKey(item, stateKey))
  }
  if (typeof value === 'object' && value !== null) {
    return Object.values(value as Record<string, unknown>).some((v) =>
      valueReferencesStateKey(v, stateKey),
    )
  }
  return false
}

function walkCardBlocks(blocks: readonly StackBlock[], visit: (block: StackBlock) => void): void {
  walkBlockTree(blocks, visit)
}

function blockActionButtons(block: StackBlock): readonly ActionButtonSpec[] {
  if (block.kind === 'form') {
    return block.actions
  }
  if (block.kind === 'actions') {
    return block.buttons
  }
  return []
}

function tableUsesBinding(block: Extract<StackBlock, { kind: 'table' }>, key: string): boolean {
  return (
    block.bulkAction?.binding === key ||
    actionListUsesBinding(block.rowActions, key) ||
    (block.rowButtons ?? []).some((rb) => actionListUsesBinding(rb.actions, key))
  )
}

function collectFormFieldOrchUsages(
  card: StackCard,
  block: Extract<StackBlock, { kind: 'form' }>,
  key: string,
  out: ResourceUsage[],
): void {
  for (const f of block.fields) {
    if (f.lookupBinding === key || actionListUsesBinding(f.onChange, key)) {
      out.push({
        label: `Field · ${f.label || f.stateKey}`,
        context: card.title,
        selection: { kind: 'field', cardId: card.id, formId: block.id, fieldId: f.id },
      })
    }
  }
}

function collectOrchUsagesInBlock(
  card: StackCard,
  block: StackBlock,
  key: string,
  out: ResourceUsage[],
): void {
  if (block.kind === 'form') {
    collectFormFieldOrchUsages(card, block, key, out)
  }
  for (const btn of blockActionButtons(block)) {
    if (actionListUsesBinding(btn.actions, key)) {
      out.push({
        label: `Button · ${btn.label}`,
        context: card.title,
        selection: { kind: 'action', cardId: card.id, blockId: block.id, buttonId: btn.id },
      })
    }
  }
  if (block.kind === 'table' && tableUsesBinding(block, key)) {
    out.push({
      label: `Table · ${block.title}`,
      context: card.title,
      selection: { kind: 'block', cardId: card.id, blockId: block.id },
    })
  }
  if (block.kind === 'attachments' && (block.binding === key || block.addBinding === key)) {
    out.push({
      label: `Attachments · ${block.title}`,
      context: card.title,
      selection: { kind: 'block', cardId: card.id, blockId: block.id },
    })
  }
}

function collectOrchestrationUsages(spec: StackSpec, key: string): ResourceUsage[] {
  const out: ResourceUsage[] = []
  if (spec.meta.emailBinding === key) {
    out.push({
      label: 'Email results button',
      context: 'Stack settings',
      selection: { kind: 'stack' },
    })
  }
  for (const card of spec.cards) {
    if (actionListUsesBinding(card.onEnter, key)) {
      out.push({
        label: 'When card opens',
        context: card.title,
        selection: { kind: 'card', cardId: card.id },
      })
    }
    walkCardBlocks(card.blocks, (block) => collectOrchUsagesInBlock(card, block, key, out))
  }
  return out
}

function collectScriptUsages(spec: StackSpec, scriptId: string): ResourceUsage[] {
  const out: ResourceUsage[] = []
  for (const card of spec.cards) {
    if (actionListUsesScript(card.onEnter, scriptId)) {
      out.push({
        label: 'When card opens',
        context: card.title,
        selection: { kind: 'card', cardId: card.id },
      })
    }
    walkCardBlocks(card.blocks, (block) => {
      for (const btn of blockActionButtons(block)) {
        if (actionListUsesScript(btn.actions, scriptId)) {
          out.push({
            label: `Button · ${btn.label}`,
            context: card.title,
            selection: { kind: 'action', cardId: card.id, blockId: block.id, buttonId: btn.id },
          })
        }
      }
      if (
        block.kind === 'table' &&
        (actionListUsesScript(block.rowActions, scriptId) ||
          (block.rowButtons ?? []).some((rb) => actionListUsesScript(rb.actions, scriptId)))
      ) {
        out.push({
          label: `Table · ${block.title}`,
          context: card.title,
          selection: { kind: 'block', cardId: card.id, blockId: block.id },
        })
      }
    })
  }
  return out
}

function buttonReferencesStateKey(btn: ActionButtonSpec, stateKey: string): boolean {
  return (
    valueReferencesStateKey(btn.actions, stateKey) ||
    valueReferencesStateKey(btn.visible, stateKey) ||
    valueReferencesStateKey(btn.disabled, stateKey)
  )
}

function blockUsageTitle(block: StackBlock): string {
  const label = blockCatalogLabel(block.kind)
  const name = blockLabel(block)
  return name === label ? label : `${label} · ${name}`
}

function collectStateKeyBlockUsages(
  card: StackCard,
  block: StackBlock,
  stateKey: string,
  out: ResourceUsage[],
): void {
  const buttons = blockActionButtons(block)
  if (buttons.length > 0) {
    for (const btn of buttons) {
      if (buttonReferencesStateKey(btn, stateKey)) {
        out.push({
          label: `Button · ${btn.label}`,
          context: card.title,
          selection: { kind: 'action', cardId: card.id, blockId: block.id, buttonId: btn.id },
        })
      }
    }
    return
  }
  if (
    block.kind !== 'section' &&
    block.kind !== 'split' &&
    valueReferencesStateKey(block, stateKey)
  ) {
    out.push({
      label: blockUsageTitle(block),
      context: card.title,
      selection: { kind: 'block', cardId: card.id, blockId: block.id },
    })
  }
}

function collectStateKeyUsages(spec: StackSpec, stateKey: string): ResourceUsage[] {
  if (!stateKey.trim()) {
    return []
  }
  const out: ResourceUsage[] = []
  for (const card of spec.cards) {
    if (
      valueReferencesStateKey(card.onEnter, stateKey) ||
      valueReferencesStateKey(card.guard, stateKey)
    ) {
      out.push({
        label: 'Card setup / guard',
        context: card.title,
        selection: { kind: 'card', cardId: card.id },
      })
    }
    walkCardBlocks(card.blocks, (block) => collectStateKeyBlockUsages(card, block, stateKey, out))
  }
  return out
}

/** Applies all safe 1-click preflight quick fixes in a single undoable pass. */
export function applyAutoFixAllFindings(
  spec: StackSpec,
  findings: readonly LintFinding[],
): { readonly spec: StackSpec; readonly fixedCount: number } {
  let current = spec
  let fixedCount = 0
  for (const finding of findings) {
    const fix = buildQuickFixForFinding(current, finding)
    if (!fix) {
      continue
    }
    const res = applyStackPatch(current, fix.patch)
    if (res.ok) {
      current = res.spec
      fixedCount += 1
    }
  }
  return { spec: current, fixedCount }
}

/** Finds every clickable card, block, field, or button referencing an orchestration, script, or state key. */
export function findResourceUsages(spec: StackSpec, target: ResourceUsageTarget): ResourceUsage[] {
  if (target.kind === 'orchestration') {
    return collectOrchestrationUsages(spec, target.key)
  }
  if (target.kind === 'script') {
    return collectScriptUsages(spec, target.scriptId)
  }
  return collectStateKeyUsages(spec, target.stateKey)
}
