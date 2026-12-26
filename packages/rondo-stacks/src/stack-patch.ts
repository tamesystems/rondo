import { assertNever } from '@tamesystems/rondo-host'

import {
  blockContainsDescendantId,
  findBlockInTree,
  hasBlockChildSlot,
  insertBlockIntoContainerSlot,
  mapBlockChildLists,
} from './block-descriptors.ts'
import { hasLintErrors, lintStackSpec, type LintFinding } from './lint.ts'
import {
  parseStackSpec,
  validateActionButton,
  validateStackActions,
  validateStackBlock,
  type ActionButtonSpec,
  type ApprovalPolicySpec,
  type BindingExpr,
  type FormFieldSpec,
  type OrchestrationBinding,
  type ResourceSpec,
  type SignalBindingSpec,
  type StackAction,
  type StackBlock,
  type StackCard,
  type StackCardGuard,
  type StackDraftSpec,
  type StackScript,
  type StackSpec,
  type StackTarget,
  type TableColumnSpec,
  type TagBindingSpec,
  type TransactionSpec,
} from './spec.ts'

// Pure, schema-validated mutation engine for visual editing and AI co-pilots.

export type StackSelection =
  | { readonly kind: 'stack' }
  | { readonly kind: 'card'; readonly cardId: string }
  | { readonly kind: 'block'; readonly cardId: string; readonly blockId: string }
  | {
      readonly kind: 'field'
      readonly cardId: string
      readonly formId: string
      readonly fieldId: string
    }
  | {
      readonly kind: 'column'
      readonly cardId: string
      readonly tableId: string
      readonly columnKey: string
    }
  | {
      readonly kind: 'action'
      readonly cardId: string
      readonly blockId: string
      readonly buttonId: string
    }
  | { readonly kind: 'orchestration'; readonly key: string }
  | { readonly kind: 'script'; readonly scriptId: string }

export type StackPatch =
  | {
      readonly op: 'setMeta'
      readonly title?: string | undefined
      readonly subtitle?: string | undefined
      readonly description?: string | undefined
      readonly docUrl?: string | undefined
      readonly navigation?: 'tabs' | 'stepper' | undefined
      readonly printable?: boolean | undefined
      readonly emailBinding?: string | undefined
      readonly targets?: readonly StackTarget[] | undefined
      readonly requiredEntitlements?: readonly string[] | undefined
      readonly draft?: StackDraftSpec | null | undefined
    }
  | { readonly op: 'addCard'; readonly card: StackCard }
  | {
      readonly op: 'updateCard'
      readonly cardId: string
      readonly title?: string | undefined
      readonly description?: string | undefined
      readonly guard?: StackCardGuard | null | undefined
      readonly onEnter?: readonly StackAction[] | null | undefined
      readonly refreshSeconds?: number | null | undefined
      readonly speakOnEnter?: string | null | undefined
    }
  | { readonly op: 'removeCard'; readonly cardId: string }
  | { readonly op: 'reorderCard'; readonly cardId: string; readonly toIndex: number }
  | {
      readonly op: 'addBlock'
      readonly cardId: string
      readonly block: StackBlock
      readonly parentBlockId?: string | undefined
      readonly pane?: 'left' | 'right' | undefined
      readonly index?: number | undefined
    }
  | {
      readonly op: 'updateBlock'
      readonly cardId: string
      readonly blockId: string
      readonly patch: Readonly<Record<string, unknown>>
    }
  | { readonly op: 'removeBlock'; readonly cardId: string; readonly blockId: string }
  | {
      readonly op: 'moveBlock'
      readonly cardId: string
      readonly blockId: string
      readonly direction: -1 | 1
    }
  | {
      readonly op: 'reorderBlock'
      readonly cardId: string
      readonly blockId: string
      readonly toIndex: number
    }
  | {
      readonly op: 'moveBlockToContainer'
      readonly cardId: string
      readonly blockId: string
      readonly toSectionId?: string | undefined
      readonly toIndex: number
    }
  | {
      readonly op: 'addFormField'
      readonly cardId: string
      readonly formId?: string | undefined
      readonly field: FormFieldSpec
      readonly initialValue?: unknown
    }
  | {
      readonly op: 'updateFormField'
      readonly cardId: string
      readonly formId?: string | undefined
      readonly fieldId: string
      readonly patch: Partial<Omit<FormFieldSpec, 'id'>>
    }
  | {
      readonly op: 'removeFormField'
      readonly cardId: string
      readonly formId?: string | undefined
      readonly fieldId: string
    }
  | {
      readonly op: 'moveFormField'
      readonly cardId: string
      readonly formId?: string | undefined
      readonly fieldId: string
      readonly direction: -1 | 1
    }
  | {
      readonly op: 'reorderFormField'
      readonly cardId: string
      readonly formId?: string | undefined
      readonly fieldId: string
      readonly toIndex: number
    }
  | {
      readonly op: 'transferFormField'
      readonly cardId: string
      readonly fromFormId: string
      readonly fieldId: string
      readonly toFormId: string
      readonly toIndex: number
    }
  | {
      readonly op: 'addTableColumn'
      readonly cardId: string
      readonly tableId?: string | undefined
      readonly column: TableColumnSpec
    }
  | {
      readonly op: 'addTableColumns'
      readonly cardId: string
      readonly tableId: string
      readonly columns: readonly TableColumnSpec[]
    }
  | {
      readonly op: 'updateTableColumn'
      readonly cardId: string
      readonly tableId?: string | undefined
      readonly columnKey: string
      readonly patch: Partial<TableColumnSpec>
    }
  | {
      readonly op: 'removeTableColumn'
      readonly cardId: string
      readonly tableId?: string | undefined
      readonly columnKey: string
    }
  | {
      readonly op: 'moveTableColumn'
      readonly cardId: string
      readonly tableId?: string | undefined
      readonly columnKey: string
      readonly direction: -1 | 1
    }
  | {
      readonly op: 'reorderTableColumn'
      readonly cardId: string
      readonly tableId?: string | undefined
      readonly columnKey: string
      readonly toIndex: number
    }
  | {
      readonly op: 'addCardAction'
      readonly cardId: string
      readonly blockId?: string | undefined
      readonly button: ActionButtonSpec
    }
  | {
      readonly op: 'updateActionButton'
      readonly cardId: string
      readonly blockId: string
      readonly buttonId: string
      readonly patch: Partial<Omit<ActionButtonSpec, 'id'>>
    }
  | {
      readonly op: 'removeActionButton'
      readonly cardId: string
      readonly blockId: string
      readonly buttonId: string
    }
  | {
      readonly op: 'setOrchestration'
      readonly key: string
      readonly binding: OrchestrationBinding
    }
  | { readonly op: 'removeOrchestration'; readonly key: string }
  | { readonly op: 'setScript'; readonly scriptId: string; readonly script: StackScript }
  | { readonly op: 'removeScript'; readonly scriptId: string }
  | { readonly op: 'setInitialValue'; readonly key: string; readonly value: unknown }
  | { readonly op: 'setUrlParams'; readonly keys: readonly string[] }
  | { readonly op: 'setCafeOneParams'; readonly params: Readonly<Record<string, string>> }
  | { readonly op: 'setTag'; readonly key: string; readonly tag: TagBindingSpec }
  | { readonly op: 'removeTag'; readonly key: string }
  | { readonly op: 'setResource'; readonly key: string; readonly resource: ResourceSpec }
  | { readonly op: 'removeResource'; readonly key: string }
  | { readonly op: 'setSignal'; readonly key: string; readonly signal: SignalBindingSpec }
  | { readonly op: 'removeSignal'; readonly key: string }
  | {
      readonly op: 'setTransaction'
      readonly key: string
      readonly transaction: TransactionSpec
    }
  | { readonly op: 'removeTransaction'; readonly key: string }
  | {
      readonly op: 'setApprovalPolicy'
      readonly key: string
      readonly policy: ApprovalPolicySpec
    }
  | { readonly op: 'removeApprovalPolicy'; readonly key: string }
  | {
      readonly op: 'setDerived'
      readonly key: string
      readonly expr: BindingExpr
    }
  | { readonly op: 'removeDerived'; readonly key: string }

export type ApplyPatchResult =
  | { readonly ok: true; readonly spec: StackSpec; readonly findings: readonly LintFinding[] }
  | { readonly ok: false; readonly errors: readonly string[] }

/** Deterministic unique slug generator (`field-requested-date`, `field-requested-date-2`, …). */
export function createUniqueId(
  prefix: string,
  label: string,
  existingIds: ReadonlySet<string>,
): string {
  const slug = label
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '-')
    .replaceAll(/^-|-$/g, '')
  const base = prefix === '' ? slug || 'item' : `${prefix}-${slug || 'item'}`
  if (!existingIds.has(base)) {
    return base
  }
  let suffix = 2
  while (existingIds.has(`${base}-${suffix}`)) {
    suffix += 1
  }
  return `${base}-${suffix}`
}

function optionalText(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined
  }
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}

function reorderInList<T>(
  items: readonly T[],
  matches: (item: T) => boolean,
  toIndex: number,
): readonly T[] {
  const fromIndex = items.findIndex(matches)
  const clamped = Math.max(0, Math.min(items.length - 1, toIndex))
  if (fromIndex < 0 || fromIndex === clamped) {
    return items
  }
  const copy = [...items]
  const [moved] = copy.splice(fromIndex, 1)
  if (moved === undefined) {
    return items
  }
  copy.splice(clamped, 0, moved)
  return copy
}

function moveInList<T>(
  items: readonly T[],
  matches: (item: T) => boolean,
  direction: -1 | 1,
): readonly T[] {
  const index = items.findIndex(matches)
  const target = index + direction
  if (index < 0 || target < 0 || target >= items.length) {
    return items
  }
  const copy = [...items]
  const current = copy[index]
  const neighbor = copy[target]
  if (current === undefined || neighbor === undefined) {
    return items
  }
  copy[index] = neighbor
  copy[target] = current
  return copy
}

function mapChildLists(
  block: StackBlock,
  mapList: (list: readonly StackBlock[]) => StackBlock[],
): StackBlock {
  return mapBlockChildLists(block, (list) => mapList(list))
}

function mapBlocks(
  blocks: readonly StackBlock[],
  transform: (block: StackBlock) => StackBlock,
): StackBlock[] {
  return blocks.map((block) =>
    mapChildLists(transform(block), (list) => mapBlocks(list, transform)),
  )
}

function filterBlocks(blocks: readonly StackBlock[], blockId: string): StackBlock[] {
  return blocks
    .filter((block) => block.id !== blockId)
    .map((block) => mapChildLists(block, (list) => filterBlocks(list, blockId)))
}

function moveBlockInTree(
  blocks: readonly StackBlock[],
  blockId: string,
  direction: -1 | 1,
): StackBlock[] {
  if (blocks.some((block) => block.id === blockId)) {
    return [...moveInList(blocks, (block) => block.id === blockId, direction)]
  }
  return blocks.map((block) =>
    mapChildLists(block, (list) => moveBlockInTree(list, blockId, direction)),
  )
}

function reorderBlockInTree(
  blocks: readonly StackBlock[],
  blockId: string,
  toIndex: number,
): StackBlock[] {
  if (blocks.some((block) => block.id === blockId)) {
    return [...reorderInList(blocks, (block) => block.id === blockId, toIndex)]
  }
  return blocks.map((block) =>
    mapChildLists(block, (list) => reorderBlockInTree(list, blockId, toIndex)),
  )
}

function insertAtIndex<T>(items: readonly T[], item: T, index: number): T[] {
  const clamped = Math.max(0, Math.min(items.length, index))
  const copy = [...items]
  copy.splice(clamped, 0, item)
  return copy
}

function appendBlockToParent(
  blocks: readonly StackBlock[],
  parentBlockId: string,
  pane: 'left' | 'right' | undefined,
  inserted: StackBlock,
): StackBlock[] {
  return insertBlockIntoContainerSlot(blocks, parentBlockId, inserted, pane)
}

function insertBlockIntoSection(
  blocks: readonly StackBlock[],
  sectionId: string,
  inserted: StackBlock,
  toIndex: number,
): StackBlock[] {
  return insertBlockIntoContainerSlot(blocks, sectionId, inserted, 'blocks', toIndex)
}

function blockContainsDescendant(block: StackBlock, descendantId: string): boolean {
  return blockContainsDescendantId(block, descendantId)
}

function validateMoveBlockToContainer(
  spec: StackSpec,
  patch: Extract<StackPatch, { op: 'moveBlockToContainer' }>,
): readonly string[] {
  const card = spec.cards.find((c) => c.id === patch.cardId)
  if (card === undefined) {
    return [`Card "${patch.cardId}" was not found.`]
  }
  const target = findBlockInTree(card.blocks, patch.blockId)
  if (target === undefined) {
    return [`Block "${patch.blockId}" was not found on card "${patch.cardId}".`]
  }
  if (patch.toSectionId === undefined) {
    return []
  }
  if (patch.toSectionId === patch.blockId || blockContainsDescendant(target, patch.toSectionId)) {
    return [`Cannot move block "${patch.blockId}" into itself or one of its nested blocks.`]
  }
  const dest = findBlockInTree(card.blocks, patch.toSectionId)
  if (dest === undefined || !hasBlockChildSlot(dest, 'blocks')) {
    return [`Destination section "${patch.toSectionId}" was not found on card "${patch.cardId}".`]
  }
  return []
}

function moveBlockAcrossTree(
  blocks: readonly StackBlock[],
  blockId: string,
  toSectionId: string | undefined,
  toIndex: number,
): StackBlock[] {
  const target = findBlockInTree(blocks, blockId)
  if (target === undefined) {
    return [...blocks]
  }
  if (toSectionId !== undefined) {
    if (toSectionId === blockId || blockContainsDescendant(target, toSectionId)) {
      return [...blocks]
    }
    const dest = findBlockInTree(blocks, toSectionId)
    if (dest === undefined || !hasBlockChildSlot(dest, 'blocks')) {
      return [...blocks]
    }
  }
  const stripped = filterBlocks(blocks, blockId)
  if (toSectionId === undefined) {
    return insertAtIndex(stripped, target, toIndex)
  }
  return insertBlockIntoSection(stripped, toSectionId, target, toIndex)
}

function transferFieldAcrossForms(
  spec: StackSpec,
  patch: Extract<StackPatch, { op: 'transferFormField' }>,
): StackSpec {
  if (patch.fromFormId === patch.toFormId) {
    return updateCardBlocks(spec, patch.cardId, (block) =>
      block.kind === 'form' && block.id === patch.fromFormId
        ? {
            ...block,
            fields: reorderInList(block.fields, (f) => f.id === patch.fieldId, patch.toIndex),
          }
        : block,
    )
  }
  const card = spec.cards.find((c) => c.id === patch.cardId)
  const fromBlock = card ? findBlockInTree(card.blocks, patch.fromFormId) : undefined
  const movedField =
    fromBlock?.kind === 'form' ? fromBlock.fields.find((f) => f.id === patch.fieldId) : undefined
  if (movedField === undefined) {
    return spec
  }
  return updateCardBlocks(spec, patch.cardId, (block) => {
    if (block.kind !== 'form') {
      return block
    }
    if (block.id === patch.fromFormId) {
      return { ...block, fields: block.fields.filter((f) => f.id !== patch.fieldId) }
    }
    if (block.id === patch.toFormId) {
      return { ...block, fields: insertAtIndex(block.fields, movedField, patch.toIndex) }
    }
    return block
  })
}

function updateCard(
  spec: StackSpec,
  cardId: string,
  fn: (card: StackCard) => StackCard,
): StackSpec {
  return { ...spec, cards: spec.cards.map((card) => (card.id === cardId ? fn(card) : card)) }
}

function updateCardBlocks(
  spec: StackSpec,
  cardId: string,
  transform: (block: StackBlock) => StackBlock,
): StackSpec {
  return updateCard(spec, cardId, (card) => ({
    ...card,
    blocks: mapBlocks(card.blocks, transform),
  }))
}

function normalizeEntitlementList(raw: readonly string[]): readonly string[] | undefined {
  const cleaned = [...new Set(raw.map((entry) => entry.trim()).filter((entry) => entry !== ''))]
  return cleaned.length > 0 ? cleaned : undefined
}

function applyMetaRuntimeFields(
  meta: StackSpec['meta'],
  patch: Extract<StackPatch, { op: 'setMeta' }>,
): StackSpec['meta'] {
  return {
    ...meta,
    ...(patch.printable === undefined ? {} : { printable: patch.printable || undefined }),
    ...(patch.emailBinding === undefined ? {} : { emailBinding: optionalText(patch.emailBinding) }),
    ...(patch.targets === undefined
      ? {}
      : { targets: patch.targets.length > 0 ? [...new Set(patch.targets)] : ['e1'] }),
    ...(patch.requiredEntitlements === undefined
      ? {}
      : { requiredEntitlements: normalizeEntitlementList(patch.requiredEntitlements) }),
    ...(patch.draft === undefined ? {} : { draft: patch.draft ?? undefined }),
  }
}

function applyMetaPatch(spec: StackSpec, patch: Extract<StackPatch, { op: 'setMeta' }>): StackSpec {
  const baseMeta: StackSpec['meta'] = {
    ...spec.meta,
    ...(patch.title === undefined ? {} : { title: patch.title }),
    ...(patch.subtitle === undefined ? {} : { subtitle: optionalText(patch.subtitle) }),
    ...(patch.description === undefined ? {} : { description: optionalText(patch.description) }),
    ...(patch.docUrl === undefined ? {} : { docUrl: optionalText(patch.docUrl) }),
    ...(patch.navigation === undefined
      ? {}
      : { navigation: patch.navigation === 'stepper' ? 'stepper' : undefined }),
  }
  return {
    ...spec,
    meta: applyMetaRuntimeFields(baseMeta, patch),
  }
}

function normalizeRefreshSeconds(raw: number | null): number | undefined {
  return raw === null || raw <= 0 ? undefined : Math.max(10, Math.round(raw))
}

function mergeCardPatch(
  card: StackCard,
  patch: Extract<StackPatch, { op: 'updateCard' }>,
): StackCard {
  const next: Record<string, unknown> = { ...card }
  if (patch.title !== undefined) {
    next.title = patch.title
  }
  if (patch.description !== undefined) {
    next.description = optionalText(patch.description)
  }
  if (patch.guard !== undefined) {
    next.guard = patch.guard === null ? undefined : patch.guard
  }
  if (patch.onEnter !== undefined) {
    next.onEnter = patch.onEnter === null || patch.onEnter.length === 0 ? undefined : patch.onEnter
  }
  if (patch.refreshSeconds !== undefined) {
    next.refreshSeconds = normalizeRefreshSeconds(patch.refreshSeconds)
  }
  if (patch.speakOnEnter !== undefined) {
    next.speakOnEnter = patch.speakOnEnter === null ? undefined : optionalText(patch.speakOnEnter)
  }
  return next as unknown as StackCard
}

function applyCardOp(
  spec: StackSpec,
  patch: Extract<StackPatch, { op: 'addCard' | 'updateCard' | 'removeCard' | 'reorderCard' }>,
): StackSpec {
  switch (patch.op) {
    case 'addCard':
      return { ...spec, cards: [...spec.cards, patch.card] }
    case 'updateCard':
      return updateCard(spec, patch.cardId, (card) => mergeCardPatch(card, patch))
    case 'removeCard': {
      const remaining = spec.cards.filter((card) => card.id !== patch.cardId)
      const initialCard =
        spec.initialCard === patch.cardId
          ? (remaining[0]?.id ?? spec.initialCard)
          : spec.initialCard
      return { ...spec, initialCard, cards: remaining }
    }
    case 'reorderCard':
      return {
        ...spec,
        cards: [...reorderInList(spec.cards, (card) => card.id === patch.cardId, patch.toIndex)],
      }
    default:
      return assertNever(patch)
  }
}

function applyBlockOp(
  spec: StackSpec,
  patch: Extract<
    StackPatch,
    {
      op:
        | 'addBlock'
        | 'updateBlock'
        | 'removeBlock'
        | 'moveBlock'
        | 'reorderBlock'
        | 'moveBlockToContainer'
    }
  >,
): StackSpec {
  switch (patch.op) {
    case 'addBlock':
      return updateCard(spec, patch.cardId, (card) => {
        if (patch.parentBlockId !== undefined) {
          return {
            ...card,
            blocks: appendBlockToParent(card.blocks, patch.parentBlockId, patch.pane, patch.block),
          }
        }
        if (patch.index !== undefined && patch.index >= 0 && patch.index <= card.blocks.length) {
          const nextBlocks = [...card.blocks]
          nextBlocks.splice(patch.index, 0, patch.block)
          return { ...card, blocks: nextBlocks }
        }
        return { ...card, blocks: [...card.blocks, patch.block] }
      })
    case 'updateBlock':
      return updateCardBlocks(spec, patch.cardId, (block) =>
        block.id === patch.blockId ? ({ ...block, ...patch.patch } as StackBlock) : block,
      )
    case 'removeBlock':
      return updateCard(spec, patch.cardId, (card) => ({
        ...card,
        blocks: filterBlocks(card.blocks, patch.blockId),
      }))
    case 'moveBlock':
      return updateCard(spec, patch.cardId, (card) => ({
        ...card,
        blocks: moveBlockInTree(card.blocks, patch.blockId, patch.direction),
      }))
    case 'reorderBlock':
      return updateCard(spec, patch.cardId, (card) => ({
        ...card,
        blocks: reorderBlockInTree(card.blocks, patch.blockId, patch.toIndex),
      }))
    case 'moveBlockToContainer':
      return updateCard(spec, patch.cardId, (card) => ({
        ...card,
        blocks: moveBlockAcrossTree(card.blocks, patch.blockId, patch.toSectionId, patch.toIndex),
      }))
    default:
      return assertNever(patch)
  }
}

function matchesTarget(id: string, targetId: string | undefined): boolean {
  return targetId === undefined || id === targetId
}

function applyFieldOp(
  spec: StackSpec,
  patch: Extract<
    StackPatch,
    {
      op:
        | 'addFormField'
        | 'updateFormField'
        | 'removeFormField'
        | 'moveFormField'
        | 'reorderFormField'
        | 'transferFormField'
    }
  >,
): StackSpec {
  switch (patch.op) {
    case 'addFormField': {
      let inserted = false
      const updated = updateCardBlocks(spec, patch.cardId, (block) => {
        if (block.kind !== 'form' || inserted || !matchesTarget(block.id, patch.formId)) {
          return block
        }
        inserted = true
        return { ...block, fields: [...block.fields, patch.field] }
      })
      const initialState =
        patch.initialValue === undefined
          ? updated.initialState
          : { ...updated.initialState, [patch.field.stateKey]: patch.initialValue }
      return { ...updated, initialState }
    }
    case 'updateFormField':
      return updateCardBlocks(spec, patch.cardId, (block) =>
        block.kind === 'form' && matchesTarget(block.id, patch.formId)
          ? {
              ...block,
              fields: block.fields.map((field) =>
                field.id === patch.fieldId ? { ...field, ...patch.patch } : field,
              ),
            }
          : block,
      )
    case 'removeFormField':
      return updateCardBlocks(spec, patch.cardId, (block) =>
        block.kind === 'form' && matchesTarget(block.id, patch.formId)
          ? { ...block, fields: block.fields.filter((field) => field.id !== patch.fieldId) }
          : block,
      )
    case 'moveFormField':
      return updateCardBlocks(spec, patch.cardId, (block) =>
        block.kind === 'form' && matchesTarget(block.id, patch.formId)
          ? {
              ...block,
              fields: moveInList(block.fields, (f) => f.id === patch.fieldId, patch.direction),
            }
          : block,
      )
    case 'reorderFormField':
      return updateCardBlocks(spec, patch.cardId, (block) =>
        block.kind === 'form' && matchesTarget(block.id, patch.formId)
          ? {
              ...block,
              fields: reorderInList(block.fields, (f) => f.id === patch.fieldId, patch.toIndex),
            }
          : block,
      )
    case 'transferFormField':
      return transferFieldAcrossForms(spec, patch)
    default:
      return assertNever(patch)
  }
}

function applyColumnOp(
  spec: StackSpec,
  patch: Extract<
    StackPatch,
    {
      op:
        | 'addTableColumn'
        | 'addTableColumns'
        | 'updateTableColumn'
        | 'removeTableColumn'
        | 'moveTableColumn'
        | 'reorderTableColumn'
    }
  >,
): StackSpec {
  switch (patch.op) {
    case 'addTableColumn': {
      let inserted = false
      return updateCardBlocks(spec, patch.cardId, (block) => {
        if (block.kind !== 'table' || inserted || !matchesTarget(block.id, patch.tableId)) {
          return block
        }
        inserted = true
        return { ...block, columns: [...block.columns, patch.column] }
      })
    }
    case 'addTableColumns':
      return updateCardBlocks(spec, patch.cardId, (block) => {
        if (block.kind !== 'table' || block.id !== patch.tableId) {
          return block
        }
        const existingKeys = new Set(block.columns.map((col) => col.key))
        const added = patch.columns.filter((col) => !existingKeys.has(col.key))
        return added.length === 0 ? block : { ...block, columns: [...block.columns, ...added] }
      })
    case 'updateTableColumn':
      return updateCardBlocks(spec, patch.cardId, (block) =>
        block.kind === 'table' && matchesTarget(block.id, patch.tableId)
          ? {
              ...block,
              columns: block.columns.map((col) =>
                col.key === patch.columnKey ? { ...col, ...patch.patch } : col,
              ),
            }
          : block,
      )
    case 'removeTableColumn':
      return updateCardBlocks(spec, patch.cardId, (block) =>
        block.kind === 'table' && matchesTarget(block.id, patch.tableId)
          ? { ...block, columns: block.columns.filter((col) => col.key !== patch.columnKey) }
          : block,
      )
    case 'moveTableColumn':
      return updateCardBlocks(spec, patch.cardId, (block) =>
        block.kind === 'table' && matchesTarget(block.id, patch.tableId)
          ? {
              ...block,
              columns: moveInList(block.columns, (c) => c.key === patch.columnKey, patch.direction),
            }
          : block,
      )
    case 'reorderTableColumn':
      return updateCardBlocks(spec, patch.cardId, (block) =>
        block.kind === 'table' && matchesTarget(block.id, patch.tableId)
          ? {
              ...block,
              columns: reorderInList(
                block.columns,
                (c) => c.key === patch.columnKey,
                patch.toIndex,
              ),
            }
          : block,
      )
    default:
      return assertNever(patch)
  }
}

function applyActionOp(
  spec: StackSpec,
  patch: Extract<StackPatch, { op: 'addCardAction' | 'updateActionButton' | 'removeActionButton' }>,
): StackSpec {
  switch (patch.op) {
    case 'addCardAction': {
      let inserted = false
      const next = updateCardBlocks(spec, patch.cardId, (block) => {
        if (inserted || !matchesTarget(block.id, patch.blockId)) {
          return block
        }
        if (block.kind === 'form') {
          inserted = true
          return { ...block, actions: [...block.actions, patch.button] }
        }
        if (block.kind === 'actions') {
          inserted = true
          return { ...block, buttons: [...block.buttons, patch.button] }
        }
        return block
      })
      return inserted
        ? next
        : updateCard(next, patch.cardId, (card) => ({
            ...card,
            blocks: [
              ...card.blocks,
              { kind: 'actions', id: `actions-${patch.button.id}`, buttons: [patch.button] },
            ],
          }))
    }
    case 'updateActionButton':
      return updateCardBlocks(spec, patch.cardId, (block) => {
        if (block.id !== patch.blockId) {
          return block
        }
        if (block.kind === 'form') {
          return {
            ...block,
            actions: block.actions.map((btn) =>
              btn.id === patch.buttonId ? { ...btn, ...patch.patch } : btn,
            ),
          }
        }
        if (block.kind === 'actions') {
          return {
            ...block,
            buttons: block.buttons.map((btn) =>
              btn.id === patch.buttonId ? { ...btn, ...patch.patch } : btn,
            ),
          }
        }
        return block
      })
    case 'removeActionButton':
      return updateCardBlocks(spec, patch.cardId, (block) => {
        if (block.id !== patch.blockId) {
          return block
        }
        if (block.kind === 'form') {
          return { ...block, actions: block.actions.filter((btn) => btn.id !== patch.buttonId) }
        }
        if (block.kind === 'actions') {
          return { ...block, buttons: block.buttons.filter((btn) => btn.id !== patch.buttonId) }
        }
        return block
      })
    default:
      return assertNever(patch)
  }
}

function normalizeCafeOneParams(
  params: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> | undefined {
  const clean: Record<string, string> = {}
  for (const [k, v] of Object.entries(params)) {
    const ck = k.trim()
    const cv = v.trim()
    if (ck !== '' && cv !== '') {
      clean[ck] = cv
    }
  }
  return Object.keys(clean).length > 0 ? clean : undefined
}

function applyTagOp(
  spec: StackSpec,
  patch: Extract<StackPatch, { op: 'setTag' | 'removeTag' }>,
): StackSpec {
  if (patch.op === 'setTag') {
    const cleanKey = patch.key.trim()
    return cleanKey === '' ? spec : { ...spec, tags: { ...spec.tags, [cleanKey]: patch.tag } }
  }
  const rest = Object.fromEntries(
    Object.entries(spec.tags ?? {}).filter(([key]) => key !== patch.key),
  )
  return { ...spec, tags: Object.keys(rest).length > 0 ? rest : undefined }
}

function setMapEntry<T>(
  record: Readonly<Record<string, T>> | undefined,
  key: string,
  value: T,
): Readonly<Record<string, T>> | undefined {
  const cleanKey = key.trim()
  return cleanKey === '' ? record : { ...record, [cleanKey]: value }
}

function removeMapEntry<T>(
  record: Readonly<Record<string, T>> | undefined,
  key: string,
): Readonly<Record<string, T>> | undefined {
  const rest = Object.fromEntries(Object.entries(record ?? {}).filter(([entry]) => entry !== key))
  return Object.keys(rest).length > 0 ? rest : undefined
}

type Phase20Patch = Extract<
  StackPatch,
  {
    op:
      | 'setResource'
      | 'removeResource'
      | 'setSignal'
      | 'removeSignal'
      | 'setTransaction'
      | 'removeTransaction'
      | 'setApprovalPolicy'
      | 'removeApprovalPolicy'
      | 'setDerived'
      | 'removeDerived'
  }
>

const PHASE20_OPS = new Set([
  'setResource',
  'removeResource',
  'setSignal',
  'removeSignal',
  'setTransaction',
  'removeTransaction',
  'setApprovalPolicy',
  'removeApprovalPolicy',
  'setDerived',
  'removeDerived',
])

function applyPhase20Op(spec: StackSpec, patch: Phase20Patch): StackSpec {
  switch (patch.op) {
    case 'setResource':
      return { ...spec, resources: setMapEntry(spec.resources, patch.key, patch.resource) }
    case 'removeResource':
      return { ...spec, resources: removeMapEntry(spec.resources, patch.key) }
    case 'setSignal':
      return { ...spec, signals: setMapEntry(spec.signals, patch.key, patch.signal) }
    case 'removeSignal':
      return { ...spec, signals: removeMapEntry(spec.signals, patch.key) }
    case 'setTransaction':
      return { ...spec, transactions: setMapEntry(spec.transactions, patch.key, patch.transaction) }
    case 'removeTransaction':
      return { ...spec, transactions: removeMapEntry(spec.transactions, patch.key) }
    case 'setApprovalPolicy':
      return { ...spec, approvals: setMapEntry(spec.approvals, patch.key, patch.policy) }
    case 'removeApprovalPolicy':
      return { ...spec, approvals: removeMapEntry(spec.approvals, patch.key) }
    case 'setDerived':
      return { ...spec, derived: setMapEntry(spec.derived, patch.key, patch.expr) }
    case 'removeDerived':
      return { ...spec, derived: removeMapEntry(spec.derived, patch.key) }
    default:
      return assertNever(patch)
  }
}

function applyResourceOp(
  spec: StackSpec,
  patch: Extract<
    StackPatch,
    {
      op:
        | 'setOrchestration'
        | 'removeOrchestration'
        | 'setScript'
        | 'removeScript'
        | 'setInitialValue'
        | 'setUrlParams'
        | 'setCafeOneParams'
    }
  >,
): StackSpec {
  switch (patch.op) {
    case 'setOrchestration':
      return {
        ...spec,
        orchestrations: { ...spec.orchestrations, [patch.key]: patch.binding },
      }
    case 'removeOrchestration': {
      const rest = Object.fromEntries(
        Object.entries(spec.orchestrations).filter(([key]) => key !== patch.key),
      )
      return { ...spec, orchestrations: rest }
    }
    case 'setScript':
      return { ...spec, scripts: { ...spec.scripts, [patch.scriptId]: patch.script } }
    case 'removeScript': {
      const rest = Object.fromEntries(
        Object.entries(spec.scripts ?? {}).filter(([key]) => key !== patch.scriptId),
      )
      return { ...spec, scripts: Object.keys(rest).length > 0 ? rest : undefined }
    }
    case 'setInitialValue': {
      const nextState: Record<string, unknown> = { ...spec.initialState }
      if (patch.value === undefined) {
        delete nextState[patch.key]
      } else {
        nextState[patch.key] = patch.value
      }
      return { ...spec, initialState: nextState }
    }
    case 'setUrlParams': {
      const clean = [...new Set(patch.keys.map((k) => k.trim()).filter((k) => k !== ''))]
      return { ...spec, urlParams: clean.length > 0 ? clean : undefined }
    }
    case 'setCafeOneParams':
      return { ...spec, cafeOneParams: normalizeCafeOneParams(patch.params) }
    default:
      return assertNever(patch)
  }
}

const STRUCTURAL_OPS = new Set(['addCard', 'updateCard', 'removeCard', 'reorderCard'])
const BLOCK_OPS = new Set([
  'addBlock',
  'updateBlock',
  'removeBlock',
  'moveBlock',
  'reorderBlock',
  'moveBlockToContainer',
])

function applyRawPatch(spec: StackSpec, patch: StackPatch): StackSpec {
  if (patch.op === 'setMeta') {
    return applyMetaPatch(spec, patch)
  }
  if (STRUCTURAL_OPS.has(patch.op)) {
    return applyCardOp(
      spec,
      patch as Extract<StackPatch, { op: 'addCard' | 'updateCard' | 'removeCard' | 'reorderCard' }>,
    )
  }
  if (BLOCK_OPS.has(patch.op)) {
    return applyBlockOp(
      spec,
      patch as Extract<
        StackPatch,
        {
          op:
            | 'addBlock'
            | 'updateBlock'
            | 'removeBlock'
            | 'moveBlock'
            | 'reorderBlock'
            | 'moveBlockToContainer'
        }
      >,
    )
  }
  if (patch.op.endsWith('FormField')) {
    return applyFieldOp(
      spec,
      patch as Extract<
        StackPatch,
        {
          op:
            | 'addFormField'
            | 'updateFormField'
            | 'removeFormField'
            | 'moveFormField'
            | 'reorderFormField'
            | 'transferFormField'
        }
      >,
    )
  }
  return applyContentPatch(spec, patch as Parameters<typeof applyContentPatch>[1])
}

const RESOURCE_OPS = new Set([
  'setOrchestration',
  'removeOrchestration',
  'setScript',
  'removeScript',
  'setInitialValue',
  'setUrlParams',
  'setCafeOneParams',
])

function applyContentPatch(
  spec: StackSpec,
  patch: Extract<
    StackPatch,
    {
      op:
        | 'addTableColumn'
        | 'addTableColumns'
        | 'updateTableColumn'
        | 'removeTableColumn'
        | 'moveTableColumn'
        | 'reorderTableColumn'
        | 'addCardAction'
        | 'updateActionButton'
        | 'removeActionButton'
        | 'setOrchestration'
        | 'removeOrchestration'
        | 'setScript'
        | 'removeScript'
        | 'setInitialValue'
        | 'setUrlParams'
        | 'setCafeOneParams'
        | 'setTag'
        | 'removeTag'
        | 'setResource'
        | 'removeResource'
        | 'setSignal'
        | 'removeSignal'
        | 'setTransaction'
        | 'removeTransaction'
        | 'setApprovalPolicy'
        | 'removeApprovalPolicy'
        | 'setDerived'
        | 'removeDerived'
    }
  >,
): StackSpec {
  const { op } = patch
  if (op === 'setTag' || op === 'removeTag') {
    return applyTagOp(spec, patch)
  }
  if (PHASE20_OPS.has(op)) {
    return applyPhase20Op(spec, patch as Phase20Patch)
  }
  if (op === 'addCardAction' || op === 'updateActionButton' || op === 'removeActionButton') {
    return applyActionOp(spec, patch)
  }
  if (RESOURCE_OPS.has(op)) {
    return applyResourceOp(spec, patch as Parameters<typeof applyResourceOp>[1])
  }
  return applyColumnOp(spec, patch as Parameters<typeof applyColumnOp>[1])
}

type PatchFieldKind =
  | 'string'
  | 'number'
  | 'direction'
  | 'record'
  | 'array'
  | 'block'
  | 'card'
  | 'button'

interface PatchFieldRule {
  readonly key: string
  readonly kind: PatchFieldKind
}

const PATCH_OP_RULES: Readonly<Record<StackPatch['op'], readonly PatchFieldRule[]>> = {
  setMeta: [],
  addCard: [{ key: 'card', kind: 'card' }],
  updateCard: [{ key: 'cardId', kind: 'string' }],
  removeCard: [{ key: 'cardId', kind: 'string' }],
  reorderCard: [
    { key: 'cardId', kind: 'string' },
    { key: 'toIndex', kind: 'number' },
  ],
  addBlock: [
    { key: 'cardId', kind: 'string' },
    { key: 'block', kind: 'block' },
  ],
  updateBlock: [
    { key: 'cardId', kind: 'string' },
    { key: 'blockId', kind: 'string' },
    { key: 'patch', kind: 'record' },
  ],
  removeBlock: [
    { key: 'cardId', kind: 'string' },
    { key: 'blockId', kind: 'string' },
  ],
  moveBlock: [
    { key: 'cardId', kind: 'string' },
    { key: 'blockId', kind: 'string' },
    { key: 'direction', kind: 'direction' },
  ],
  reorderBlock: [
    { key: 'cardId', kind: 'string' },
    { key: 'blockId', kind: 'string' },
    { key: 'toIndex', kind: 'number' },
  ],
  moveBlockToContainer: [
    { key: 'cardId', kind: 'string' },
    { key: 'blockId', kind: 'string' },
    { key: 'toIndex', kind: 'number' },
  ],
  addFormField: [
    { key: 'cardId', kind: 'string' },
    { key: 'field', kind: 'record' },
  ],
  updateFormField: [
    { key: 'cardId', kind: 'string' },
    { key: 'fieldId', kind: 'string' },
    { key: 'patch', kind: 'record' },
  ],
  removeFormField: [
    { key: 'cardId', kind: 'string' },
    { key: 'fieldId', kind: 'string' },
  ],
  moveFormField: [
    { key: 'cardId', kind: 'string' },
    { key: 'fieldId', kind: 'string' },
    { key: 'direction', kind: 'direction' },
  ],
  reorderFormField: [
    { key: 'cardId', kind: 'string' },
    { key: 'fieldId', kind: 'string' },
    { key: 'toIndex', kind: 'number' },
  ],
  transferFormField: [
    { key: 'cardId', kind: 'string' },
    { key: 'fromFormId', kind: 'string' },
    { key: 'toFormId', kind: 'string' },
    { key: 'fieldId', kind: 'string' },
    { key: 'toIndex', kind: 'number' },
  ],
  addTableColumn: [
    { key: 'cardId', kind: 'string' },
    { key: 'column', kind: 'record' },
  ],
  addTableColumns: [
    { key: 'cardId', kind: 'string' },
    { key: 'columns', kind: 'array' },
  ],
  updateTableColumn: [
    { key: 'cardId', kind: 'string' },
    { key: 'columnKey', kind: 'string' },
    { key: 'patch', kind: 'record' },
  ],
  removeTableColumn: [
    { key: 'cardId', kind: 'string' },
    { key: 'columnKey', kind: 'string' },
  ],
  moveTableColumn: [
    { key: 'cardId', kind: 'string' },
    { key: 'columnKey', kind: 'string' },
    { key: 'direction', kind: 'direction' },
  ],
  reorderTableColumn: [
    { key: 'cardId', kind: 'string' },
    { key: 'columnKey', kind: 'string' },
    { key: 'toIndex', kind: 'number' },
  ],
  addCardAction: [
    { key: 'cardId', kind: 'string' },
    { key: 'button', kind: 'button' },
  ],
  updateActionButton: [
    { key: 'cardId', kind: 'string' },
    { key: 'blockId', kind: 'string' },
    { key: 'buttonId', kind: 'string' },
    { key: 'patch', kind: 'record' },
  ],
  removeActionButton: [
    { key: 'cardId', kind: 'string' },
    { key: 'blockId', kind: 'string' },
    { key: 'buttonId', kind: 'string' },
  ],
  setOrchestration: [
    { key: 'key', kind: 'string' },
    { key: 'binding', kind: 'record' },
  ],
  removeOrchestration: [{ key: 'key', kind: 'string' }],
  setScript: [
    { key: 'scriptId', kind: 'string' },
    { key: 'script', kind: 'record' },
  ],
  removeScript: [{ key: 'scriptId', kind: 'string' }],
  setInitialValue: [{ key: 'key', kind: 'string' }],
  setUrlParams: [{ key: 'keys', kind: 'array' }],
  setCafeOneParams: [{ key: 'params', kind: 'record' }],
  setTag: [
    { key: 'key', kind: 'string' },
    { key: 'tag', kind: 'record' },
  ],
  removeTag: [{ key: 'key', kind: 'string' }],
  setResource: [
    { key: 'key', kind: 'string' },
    { key: 'resource', kind: 'record' },
  ],
  removeResource: [{ key: 'key', kind: 'string' }],
  setSignal: [
    { key: 'key', kind: 'string' },
    { key: 'signal', kind: 'record' },
  ],
  removeSignal: [{ key: 'key', kind: 'string' }],
  setTransaction: [
    { key: 'key', kind: 'string' },
    { key: 'transaction', kind: 'record' },
  ],
  removeTransaction: [{ key: 'key', kind: 'string' }],
  setApprovalPolicy: [
    { key: 'key', kind: 'string' },
    { key: 'policy', kind: 'record' },
  ],
  removeApprovalPolicy: [{ key: 'key', kind: 'string' }],
  setDerived: [{ key: 'key', kind: 'string' }],
  removeDerived: [{ key: 'key', kind: 'string' }],
}

function isPlainObj(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function checkPatchCard(val: unknown, errors: string[]): void {
  if (!isPlainObj(val)) {
    errors.push('card must be an object.')
    return
  }
  if (typeof val.id !== 'string' || val.id.trim() === '') {
    errors.push('card.id must be a non-empty string.')
  }
  if (typeof val.title !== 'string' || val.title.trim() === '') {
    errors.push('card.title must be a non-empty string.')
  }
  if (val.onEnter !== undefined) {
    errors.push(...validateStackActions(val.onEnter, 'card.onEnter'))
  }
  if (!Array.isArray(val.blocks)) {
    errors.push('card.blocks must be an array.')
    return
  }
  val.blocks.forEach((b, idx) => {
    errors.push(...validateStackBlock(b, `card.blocks[${idx}]`))
  })
}

function checkButtonArraySubfield(
  container: Record<string, unknown>,
  field: string,
  prefix: string,
  errors: string[],
): void {
  const value = container[field]
  if (value === undefined) {
    return
  }
  if (!Array.isArray(value)) {
    errors.push(`${prefix}.${field} must be an array.`)
    return
  }
  value.forEach((btn, idx) =>
    errors.push(...validateActionButton(btn, `${prefix}.${field}[${idx}]`)),
  )
}

function checkFieldActionSubfields(fieldObj: unknown, prefix: string, errors: string[]): void {
  if (!isPlainObj(fieldObj)) {
    return
  }
  if (fieldObj.onChange !== undefined) {
    errors.push(...validateStackActions(fieldObj.onChange, `${prefix}.onChange`))
  }
  if (fieldObj.onScan !== undefined) {
    errors.push(...validateStackActions(fieldObj.onScan, `${prefix}.onScan`))
  }
}

function checkPatchActionSubfields(raw: Record<string, unknown>, errors: string[]): void {
  const op = raw.op
  if (op === 'updateCard' && raw.onEnter !== undefined && raw.onEnter !== null) {
    errors.push(...validateStackActions(raw.onEnter, 'patch.onEnter'))
    return
  }
  if (op === 'updateActionButton' && isPlainObj(raw.patch) && raw.patch.actions !== undefined) {
    errors.push(...validateStackActions(raw.patch.actions, 'patch.patch.actions'))
    return
  }
  if (op === 'addFormField') {
    checkFieldActionSubfields(raw.field, 'patch.field', errors)
    return
  }
  if (op === 'updateFormField') {
    checkFieldActionSubfields(raw.patch, 'patch.patch', errors)
    return
  }
  if (op === 'updateBlock' && isPlainObj(raw.patch)) {
    if (raw.patch.rowActions !== undefined) {
      errors.push(...validateStackActions(raw.patch.rowActions, 'patch.patch.rowActions'))
    }
    checkButtonArraySubfield(raw.patch, 'buttons', 'patch.patch', errors)
    checkButtonArraySubfield(raw.patch, 'actions', 'patch.patch', errors)
    checkButtonArraySubfield(raw.patch, 'rowButtons', 'patch.patch', errors)
  }
}

const PATCH_FIELD_CHECKERS: Readonly<
  Record<PatchFieldKind, (val: unknown, key: string, errors: string[]) => void>
> = {
  string: (val, key, errors) => {
    if (typeof val !== 'string' || val.trim() === '') {
      errors.push(`patch.${key} must be a non-empty string.`)
    }
  },
  number: (val, key, errors) => {
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      errors.push(`patch.${key} must be a finite number.`)
    }
  },
  direction: (val, key, errors) => {
    if (val !== -1 && val !== 1) {
      errors.push(`patch.${key} must be -1 or 1.`)
    }
  },
  record: (val, key, errors) => {
    if (!isPlainObj(val)) {
      errors.push(`patch.${key} must be an object.`)
    }
  },
  array: (val, key, errors) => {
    if (!Array.isArray(val)) {
      errors.push(`patch.${key} must be an array.`)
    }
  },
  block: (val, key, errors) => {
    errors.push(...validateStackBlock(val, `patch.${key}`))
  },
  card: (val, _key, errors) => {
    checkPatchCard(val, errors)
  },
  button: (val, key, errors) => {
    errors.push(...validateActionButton(val, `patch.${key}`))
  },
}

function checkPatchField(
  obj: Record<string, unknown>,
  rule: PatchFieldRule,
  errors: string[],
): void {
  PATCH_FIELD_CHECKERS[rule.kind](obj[rule.key], rule.key, errors)
}

export type ParsePatchResult =
  | { readonly ok: true; readonly patch: StackPatch }
  | { readonly ok: false; readonly errors: readonly string[] }

export type ParsePatchesResult =
  | { readonly ok: true; readonly patches: readonly StackPatch[] }
  | { readonly ok: false; readonly failedAt: number; readonly errors: readonly string[] }

/** Validates an untrusted JSON patch operation before applying or previewing it. */
export function parseStackPatch(raw: unknown): ParsePatchResult {
  if (!isPlainObj(raw)) {
    return { ok: false, errors: ['Patch operation must be a JSON object.'] }
  }
  const op = raw.op
  if (typeof op !== 'string' || !Object.hasOwn(PATCH_OP_RULES, op)) {
    return { ok: false, errors: [`Unknown or missing patch op "${String(op)}".`] }
  }
  const errors: string[] = []
  for (const rule of PATCH_OP_RULES[op as StackPatch['op']]) {
    checkPatchField(raw, rule, errors)
  }
  checkPatchActionSubfields(raw, errors)
  return errors.length === 0
    ? { ok: true, patch: raw as unknown as StackPatch }
    : { ok: false, errors }
}

function unwrapRawPatchItems(raw: unknown): readonly unknown[] | undefined {
  if (Array.isArray(raw)) {
    return raw as readonly unknown[]
  }
  if (!isPlainObj(raw)) {
    return undefined
  }
  if (Array.isArray(raw.patches)) {
    return raw.patches as readonly unknown[]
  }
  return typeof raw.op === 'string' ? [raw] : undefined
}

/** Validates an array (or `{ patches }` wrapper or single object) of untrusted StackPatch operations. */
export function parseStackPatches(raw: unknown): ParsePatchesResult {
  const items = unwrapRawPatchItems(raw)
  if (items === undefined) {
    return { ok: false, failedAt: 0, errors: ['Expected a StackPatch array or patch object.'] }
  }
  const patches: StackPatch[] = []
  for (let i = 0; i < items.length; i += 1) {
    const parsed = parseStackPatch(items[i])
    if (!parsed.ok) {
      return { ok: false, failedAt: i, errors: parsed.errors }
    }
    patches.push(parsed.patch)
  }
  return { ok: true, patches }
}

/** Applies a structured patch and validates both schema integrity and safety preflight rules. */
export function applyStackPatch(spec: StackSpec, patch: StackPatch): ApplyPatchResult {
  const parsedPatch = parseStackPatch(patch)
  if (!parsedPatch.ok) {
    return { ok: false, errors: parsedPatch.errors }
  }
  if (parsedPatch.patch.op === 'moveBlockToContainer') {
    const moveErrors = validateMoveBlockToContainer(spec, parsedPatch.patch)
    if (moveErrors.length > 0) {
      return { ok: false, errors: moveErrors }
    }
  }
  const candidate = applyRawPatch(spec, parsedPatch.patch)
  const parsed = parseStackSpec(candidate)
  if (!parsed.ok) {
    return { ok: false, errors: parsed.errors }
  }
  const findings = lintStackSpec(parsed.spec)
  if (hasLintErrors(findings)) {
    return {
      ok: false,
      errors: findings
        .filter((finding) => finding.severity === 'error')
        .map((finding) => `${finding.code} (${finding.location}): ${finding.message}`),
    }
  }
  return { ok: true, spec: parsed.spec, findings }
}
