import { assertNever } from '@tamesystems/rondo-host'

import { hasLintErrors, lintStackSpec, type LintFinding } from './lint.ts'
import {
  parseStackSpec,
  type ActionButtonSpec,
  type ApprovalPolicySpec,
  type FormFieldSpec,
  type OrchestrationBinding,
  type ResourceSpec,
  type SignalBindingSpec,
  type StackAction,
  type StackBlock,
  type StackCard,
  type StackCardGuard,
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
  if (block.kind === 'section') {
    return { ...block, blocks: mapList(block.blocks) }
  }
  if (block.kind === 'split') {
    return { ...block, left: mapList(block.left), right: mapList(block.right) }
  }
  return block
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

function findBlockInTree(blocks: readonly StackBlock[], blockId: string): StackBlock | undefined {
  for (const block of blocks) {
    if (block.id === blockId) {
      return block
    }
    if (block.kind === 'section') {
      const nested = findBlockInTree(block.blocks, blockId)
      if (nested !== undefined) {
        return nested
      }
    } else if (block.kind === 'split') {
      const nested = findBlockInTree(block.left, blockId) ?? findBlockInTree(block.right, blockId)
      if (nested !== undefined) {
        return nested
      }
    }
  }
  return undefined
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
  return blocks.map((block) => {
    if (block.id === parentBlockId) {
      if (block.kind === 'section') {
        return { ...block, blocks: [...block.blocks, inserted] }
      }
      if (block.kind === 'split') {
        return pane === 'right'
          ? { ...block, right: [...block.right, inserted] }
          : { ...block, left: [...block.left, inserted] }
      }
    }
    return mapChildLists(block, (list) => appendBlockToParent(list, parentBlockId, pane, inserted))
  })
}

function insertBlockIntoSection(
  blocks: readonly StackBlock[],
  sectionId: string,
  inserted: StackBlock,
  toIndex: number,
): StackBlock[] {
  return blocks.map((block) => {
    if (block.kind === 'section' && block.id === sectionId) {
      return { ...block, blocks: insertAtIndex(block.blocks, inserted, toIndex) }
    }
    return mapChildLists(block, (list) =>
      insertBlockIntoSection(list, sectionId, inserted, toIndex),
    )
  })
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
  if (
    toSectionId !== undefined &&
    (toSectionId === blockId ||
      (target.kind === 'section' && findBlockInTree(target.blocks, toSectionId) !== undefined))
  ) {
    return [...blocks]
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

function applyMetaPatch(spec: StackSpec, patch: Extract<StackPatch, { op: 'setMeta' }>): StackSpec {
  return {
    ...spec,
    meta: {
      ...spec.meta,
      ...(patch.title === undefined ? {} : { title: patch.title }),
      ...(patch.subtitle === undefined ? {} : { subtitle: optionalText(patch.subtitle) }),
      ...(patch.description === undefined ? {} : { description: optionalText(patch.description) }),
      ...(patch.docUrl === undefined ? {} : { docUrl: optionalText(patch.docUrl) }),
      ...(patch.navigation === undefined
        ? {}
        : { navigation: patch.navigation === 'stepper' ? 'stepper' : undefined }),
      ...(patch.printable === undefined ? {} : { printable: patch.printable || undefined }),
      ...(patch.emailBinding === undefined
        ? {}
        : { emailBinding: optionalText(patch.emailBinding) }),
      ...(patch.targets === undefined
        ? {}
        : { targets: patch.targets.length > 0 ? [...new Set(patch.targets)] : ['e1'] }),
    },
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

/** Applies a structured patch and validates both schema integrity and safety preflight rules. */
export function applyStackPatch(spec: StackSpec, patch: StackPatch): ApplyPatchResult {
  const candidate = applyRawPatch(spec, patch)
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
