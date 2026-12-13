import {
  applyStackPatch,
  createUniqueId,
  type ActionButtonSpec,
  type FormFieldSpec,
  type LintFinding,
  type StackAction,
  type StackBlock,
  type StackCard,
  type StackPatch,
  type StackSelection,
  type StackSpec,
} from '@tamesystems/rondo-stacks'
import type { IconName } from '@tamesystems/rondo-ui'

export type BlockCategory = 'Inputs & Actions' | 'Data & Visuals' | 'Layout & Helpers'

export interface BlockTemplateOption {
  readonly kind: StackBlock['kind']
  readonly label: string
  readonly category: BlockCategory
  readonly icon: IconName
  readonly description: string
}

export const BLOCK_CATEGORIES: readonly BlockCategory[] = [
  'Inputs & Actions',
  'Data & Visuals',
  'Layout & Helpers',
]

export const BLOCK_TEMPLATES: readonly BlockTemplateOption[] = [
  {
    kind: 'form',
    label: 'Form',
    category: 'Inputs & Actions',
    icon: 'pencil',
    description: 'Inputs, dropdowns, dates, and action buttons',
  },
  {
    kind: 'actions',
    label: 'Action Bar',
    category: 'Inputs & Actions',
    icon: 'play',
    description: 'Row of buttons for JD Edwards calls or navigation',
  },
  {
    kind: 'fileUpload',
    label: 'CSV / Excel Upload',
    category: 'Inputs & Actions',
    icon: 'upload',
    description: 'Load spreadsheet rows into a table for review or batch run',
  },
  {
    kind: 'decisionBar',
    label: 'Approval Decision Bar',
    category: 'Inputs & Actions',
    icon: 'check',
    description: 'Tiered role-gated Approve / Reject bar with SLA countdown and audit notes',
  },
  {
    kind: 'table',
    label: 'Data Table',
    category: 'Data & Visuals',
    icon: 'rows',
    description: 'Sortable rows, filter pills, status badges, and row actions',
  },
  {
    kind: 'metrics',
    label: 'Summary Metrics',
    category: 'Data & Visuals',
    icon: 'hash',
    description: 'KPI totals, counts, and averages computed from a table',
  },
  {
    kind: 'chart',
    label: 'Summary Chart',
    category: 'Data & Visuals',
    icon: 'activity',
    description: 'Bar chart summarizing counts or totals from a table',
  },
  {
    kind: 'facts',
    label: 'Facts',
    category: 'Data & Visuals',
    icon: 'list',
    description: 'Key-value detail grid for one selected record',
  },
  {
    kind: 'attachments',
    label: 'Notes & Attachments',
    category: 'Data & Visuals',
    icon: 'link',
    description: 'View and add JD Edwards Media Object notes and links',
  },
  {
    kind: 'section',
    label: 'Section',
    category: 'Layout & Helpers',
    icon: 'layout',
    description: 'Group related blocks under a numbered step or heading',
  },
  {
    kind: 'split',
    label: 'Side-by-Side Layout',
    category: 'Layout & Helpers',
    icon: 'columns',
    description: 'Main list on the left with a sticky detail pane on the right',
  },
  {
    kind: 'banner',
    label: 'Notice Banner',
    category: 'Layout & Helpers',
    icon: 'info',
    description: 'Info, warning, or confirmation callout for operators',
  },
  {
    kind: 'rawResponse',
    label: 'Reply details',
    category: 'Layout & Helpers',
    icon: 'code',
    description: 'Expandable JD Edwards reply for troubleshooting',
  },
]

function childBlockLists(block: StackBlock): readonly StackBlock[] {
  if (block.kind === 'section') {
    return block.blocks
  }
  if (block.kind === 'split') {
    return [...block.left, ...block.right]
  }
  return []
}

export function collectBlockIds(blocks: readonly StackBlock[]): string[] {
  const ids: string[] = []
  for (const block of blocks) {
    ids.push(block.id)
    const nested = childBlockLists(block)
    if (nested.length > 0) {
      ids.push(...collectBlockIds(nested))
    }
  }
  return ids
}

export function collectAllCardFieldIds(card: StackCard): string[] {
  const ids: string[] = []
  const stack: StackBlock[] = [...card.blocks]
  while (stack.length > 0) {
    const block = stack.pop()
    if (!block) {
      continue
    }
    if (block.kind === 'form') {
      ids.push(...block.fields.map((field) => field.id))
    } else {
      stack.push(...childBlockLists(block))
    }
  }
  return ids
}

export function reconcileSelectionAfterSpecChange(
  spec: StackSpec,
  selection: StackSelection,
): StackSelection {
  if (selection.kind !== 'field') {
    return selection
  }
  const card = spec.cards.find((c) => c.id === selection.cardId)
  if (!card) {
    return selection
  }
  const stack: StackBlock[] = [...card.blocks]
  while (stack.length > 0) {
    const block = stack.pop()
    if (!block) {
      continue
    }
    if (block.kind === 'form' && block.fields.some((f) => f.id === selection.fieldId)) {
      return { ...selection, formId: block.id }
    }
    stack.push(...childBlockLists(block))
  }
  return selection
}

export function collectFormFieldIds(card: StackCard, formId: string): string[] {
  const stack: StackBlock[] = [...card.blocks]
  while (stack.length > 0) {
    const block = stack.pop()
    if (!block) {
      continue
    }
    if (block.id === formId && block.kind === 'form') {
      return block.fields.map((field) => field.id)
    }
    stack.push(...childBlockLists(block))
  }
  return []
}

export function collectTableColumnKeys(card: StackCard, tableId: string): string[] {
  const stack: StackBlock[] = [...card.blocks]
  while (stack.length > 0) {
    const block = stack.pop()
    if (!block) {
      continue
    }
    if (block.id === tableId && block.kind === 'table') {
      return block.columns.map((col) => col.key)
    }
    stack.push(...childBlockLists(block))
  }
  return []
}

const STARTER_BLOCK_FACTORY: Record<StackBlock['kind'], (id: string) => StackBlock> = {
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
  banner: (id) => ({
    kind: 'banner',
    id,
    tone: 'info',
    title: 'Operator note',
    message: 'Add context or instructions for operators here.',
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
  attachments: (id) => ({
    kind: 'attachments',
    id,
    title: 'Media Object attachments',
    binding: '',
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
  decisionBar: (id) => ({
    kind: 'decisionBar',
    id,
    title: 'Approval decision',
    policyId: 'defaultApproval',
    showSla: true,
  }),
}

export function createStarterBlock(
  kind: StackBlock['kind'],
  existingIds: readonly string[],
): StackBlock {
  const id = createUniqueId(kind, 'block', new Set(existingIds))
  return STARTER_BLOCK_FACTORY[kind](id)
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
  if (match.kind === 'section' && tail.length > 0) {
    const nested = walkDotBlocks(match.blocks, tail)
    return nested.block ? nested : { block: match, rest: tail }
  }
  if (match.kind === 'split' && (tail[0] === 'left' || tail[0] === 'right')) {
    const branch = tail[0] === 'right' ? match.right : match.left
    const nested = walkDotBlocks(branch, tail.slice(1))
    return nested.block ? nested : { block: match, rest: tail }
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

const BLOCK_LOCATION_LABEL: {
  readonly [K in StackBlock['kind']]: (block: Extract<StackBlock, { kind: K }>) => string
} = {
  section: (b) => b.title || 'Section',
  split: () => 'Side-by-Side Layout',
  table: (b) => b.title || 'Data Table',
  chart: (b) => b.title || 'Summary Chart',
  attachments: (b) => b.title || 'Attachments',
  fileUpload: (b) => b.title || 'File Upload',
  facts: (b) => b.title ?? 'Facts',
  metrics: (b) => b.title ?? 'Summary Metrics',
  form: () => 'Form',
  banner: () => 'Notice Banner',
  actions: () => 'Action Bar',
  rawResponse: (b) => b.label || 'Reply Details',
  decisionBar: (b) => b.title || 'Approval Decision',
}

function blockLocationLabel(block: StackBlock): string {
  const resolver = BLOCK_LOCATION_LABEL[block.kind] as (b: StackBlock) => string
  return resolver(block)
}

const STATIC_LOCATION_LABELS: Readonly<Record<string, string>> = {
  'meta.docUrl': 'Stack settings · Help documentation URL',
  'meta.emailBinding': 'Stack settings · Email summary',
  initialCard: 'Stack settings · Starting card',
}

function formatResolvedTarget(resolved: ResolvedDotTarget): string {
  const parts = [resolved.card.title]
  if (resolved.block) {
    parts.push(blockLocationLabel(resolved.block))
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
    if (block.kind === 'section') {
      const nested = locateBlockWithParent(block.blocks, blockId, block.id)
      if (nested) {
        return nested
      }
    } else if (block.kind === 'split') {
      const nested =
        locateBlockWithParent(block.left, blockId, block.id, 'left') ??
        locateBlockWithParent(block.right, blockId, block.id, 'right')
      if (nested) {
        return nested
      }
    }
  }
  return undefined
}

function collectAllStateKeys(spec: StackSpec): Set<string> {
  const keys = new Set<string>(Object.keys(spec.initialState))
  const visit = (blocks: readonly StackBlock[]) => {
    for (const block of blocks) {
      if (block.kind === 'form') {
        for (const field of block.fields) {
          keys.add(field.stateKey)
        }
      } else if (block.kind === 'section') {
        visit(block.blocks)
      } else if (block.kind === 'split') {
        visit(block.left)
        visit(block.right)
      }
    }
  }
  for (const card of spec.cards) {
    visit(card.blocks)
  }
  return keys
}

function collectCardButtonIdSet(card: StackCard): Set<string> {
  const ids = new Set<string>()
  const visit = (blocks: readonly StackBlock[]) => {
    for (const block of blocks) {
      if (block.kind === 'form') {
        for (const btn of block.actions) {
          ids.add(btn.id)
        }
      } else if (block.kind === 'actions') {
        for (const btn of block.buttons) {
          ids.add(btn.id)
        }
      } else if (block.kind === 'section') {
        visit(block.blocks)
      } else if (block.kind === 'split') {
        visit(block.left)
        visit(block.right)
      }
    }
  }
  visit(card.blocks)
  return ids
}

function cloneButtonWithFreshId(
  button: ActionButtonSpec,
  buttonIds: Set<string>,
  suffixCopy: boolean,
): ActionButtonSpec {
  const copy = structuredClone(button)
  const label = suffixCopy ? `${copy.label} (copy)` : copy.label
  const id = createUniqueId('btn', label, buttonIds)
  buttonIds.add(id)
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
  const id = createUniqueId('field', label, fieldIds)
  fieldIds.add(id)
  const stateKey = createUniqueId('', `${copy.stateKey}_copy`, stateKeys).replaceAll('-', '_')
  stateKeys.add(stateKey)
  return { ...copy, id, label, stateKey }
}

function cloneBlockWithFreshIds(
  block: StackBlock,
  ids: {
    readonly blockIds: Set<string>
    readonly fieldIds: Set<string>
    readonly stateKeys: Set<string>
    readonly buttonIds: Set<string>
  },
): StackBlock {
  const copy = structuredClone(block)
  const nextId = createUniqueId(copy.kind, 'copy', ids.blockIds)
  ids.blockIds.add(nextId)
  if (copy.kind === 'section') {
    return {
      ...copy,
      id: nextId,
      blocks: copy.blocks.map((child) => cloneBlockWithFreshIds(child, ids)),
    }
  }
  if (copy.kind === 'split') {
    return {
      ...copy,
      id: nextId,
      left: copy.left.map((child) => cloneBlockWithFreshIds(child, ids)),
      right: copy.right.map((child) => cloneBlockWithFreshIds(child, ids)),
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

function buildDuplicateCardPlan(spec: StackSpec, card: StackCard): SelectionMutationPlan {
  const existingCardIds = new Set(spec.cards.map((c) => c.id))
  const title = `${card.title} (copy)`
  const cardId = createUniqueId('card', title, existingCardIds)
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
    if (step.type === 'callOrchestration') {
      const binding = spec.orchestrations[step.binding]
      const onSuccess = step.onSuccess ? addConfirmToMutationSteps(step.onSuccess, spec) : undefined
      return binding?.mode === 'mutation'
        ? { ...step, confirm: true, onSuccess }
        : { ...step, onSuccess }
    }
    if (step.type === 'runScript') {
      const script = spec.scripts?.[step.scriptId]
      return script?.mutates === true ? { ...step, confirm: true } : step
    }
    return step
  })
}

function stripMutatingSteps(actions: readonly StackAction[], spec: StackSpec): StackAction[] {
  const safe: StackAction[] = []
  for (const step of actions) {
    if (step.type === 'callOrchestration') {
      if (spec.orchestrations[step.binding]?.mode === 'mutation') {
        continue
      }
      safe.push(
        step.onSuccess ? { ...step, onSuccess: stripMutatingSteps(step.onSuccess, spec) } : step,
      )
      continue
    }
    if (step.type === 'runScript' && spec.scripts?.[step.scriptId]?.mutates === true) {
      continue
    }
    safe.push(step)
  }
  return safe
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
  for (const step of actions ?? []) {
    if (step.type === 'callOrchestration') {
      if (step.binding === key || actionListUsesBinding(step.onSuccess, key)) {
        return true
      }
    }
  }
  return false
}

function actionListUsesScript(
  actions: readonly StackAction[] | undefined,
  scriptId: string,
): boolean {
  for (const step of actions ?? []) {
    if (step.type === 'runScript' && step.scriptId === scriptId) {
      return true
    }
    if (step.type === 'callOrchestration' && actionListUsesScript(step.onSuccess, scriptId)) {
      return true
    }
  }
  return false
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
  for (const block of blocks) {
    visit(block)
    if (block.kind === 'section') {
      walkCardBlocks(block.blocks, visit)
    } else if (block.kind === 'split') {
      walkCardBlocks(block.left, visit)
      walkCardBlocks(block.right, visit)
    }
  }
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
  const raw =
    'title' in block && typeof block.title === 'string' && block.title ? block.title : block.kind
  return `${block.kind[0]?.toUpperCase() ?? ''}${block.kind.slice(1)} · ${raw}`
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
