import { assertNever } from '@tamesystems/rondo-host'

import type { StackBlock, StackCard, StackSpec } from './spec.ts'
import { applyStackPatch, type StackPatch } from './stack-patch.ts'

// Declarative Dragging (D2) target descriptors & pure candidate-state enumerators.
// Each candidate is a full schema-validated StackSpec reached by moving one item to a slot —
// including across forms on the same card and across sections / card root!

export type StackDragTarget =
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

export interface DragCandidate<S = StackSpec> {
  readonly id: string
  readonly index: number
  readonly state: S
}

/** Container-independent stable drag ID so D2 tracks items moving across forms or sections. */
export function dragTargetKey(target: StackDragTarget): string {
  switch (target.kind) {
    case 'card':
      return `card:${target.cardId}`
    case 'block':
      return `block:${target.cardId}:${target.blockId}`
    case 'field':
      return `field:${target.cardId}:${target.fieldId}`
    case 'column':
      return `column:${target.cardId}:${target.tableId}:${target.columnKey}`
    default:
      return assertNever(target)
  }
}

function findBlockById(blocks: readonly StackBlock[], blockId: string): StackBlock | undefined {
  for (const block of blocks) {
    if (block.id === blockId) {
      return block
    }
    if (block.kind === 'section') {
      const found = findBlockById(block.blocks, blockId)
      if (found !== undefined) {
        return found
      }
    } else if (block.kind === 'split') {
      const found = findBlockById(block.left, blockId) ?? findBlockById(block.right, blockId)
      if (found !== undefined) {
        return found
      }
    }
  }
  return undefined
}

function collectForms(blocks: readonly StackBlock[]): Extract<StackBlock, { kind: 'form' }>[] {
  const forms: Extract<StackBlock, { kind: 'form' }>[] = []
  for (const block of blocks) {
    if (block.kind === 'form') {
      forms.push(block)
    } else if (block.kind === 'section') {
      forms.push(...collectForms(block.blocks))
    } else if (block.kind === 'split') {
      forms.push(...collectForms(block.left), ...collectForms(block.right))
    }
  }
  return forms
}

interface BlockContainerInfo {
  readonly sectionId: string | undefined
  readonly blocks: readonly StackBlock[]
}

function collectValidBlockContainers(
  card: StackCard,
  draggedBlockId: string,
): BlockContainerInfo[] {
  const containers: BlockContainerInfo[] = [{ sectionId: undefined, blocks: card.blocks }]
  const visit = (blocks: readonly StackBlock[]) => {
    for (const block of blocks) {
      if (block.id === draggedBlockId) {
        continue
      }
      if (block.kind === 'section') {
        containers.push({ sectionId: block.id, blocks: block.blocks })
        visit(block.blocks)
      }
    }
  }
  visit(card.blocks)
  return containers
}

function buildLinearCandidates(
  spec: StackSpec,
  count: number,
  currentIndex: number,
  makePatch: (toIndex: number) => StackPatch,
): DragCandidate<StackSpec>[] {
  if (count <= 1 || currentIndex < 0) {
    return []
  }
  const results: DragCandidate<StackSpec>[] = []
  for (let index = 0; index < count; index += 1) {
    if (index === currentIndex) {
      results.push({ id: `slot-${index}`, index, state: spec })
      continue
    }
    const patched = applyStackPatch(spec, makePatch(index))
    if (patched.ok) {
      results.push({ id: `slot-${index}`, index, state: patched.spec })
    }
  }
  return results
}

function enumerateFieldCandidates(
  spec: StackSpec,
  card: StackCard,
  target: Extract<StackDragTarget, { kind: 'field' }>,
): DragCandidate<StackSpec>[] {
  const forms = collectForms(card.blocks)
  const results: DragCandidate<StackSpec>[] = []
  for (const form of forms) {
    const isOrigin = form.id === target.formId
    const currentIndex = isOrigin ? form.fields.findIndex((f) => f.id === target.fieldId) : -1
    const slots = isOrigin ? form.fields.length : form.fields.length + 1
    for (let index = 0; index < slots; index += 1) {
      const id = `form:${form.id}:${index}`
      if (isOrigin && index === currentIndex) {
        results.push({ id, index, state: spec })
        continue
      }
      const patched = applyStackPatch(spec, {
        op: 'transferFormField',
        cardId: card.id,
        fromFormId: target.formId,
        fieldId: target.fieldId,
        toFormId: form.id,
        toIndex: index,
      })
      if (patched.ok) {
        results.push({ id, index, state: patched.spec })
      }
    }
  }
  return results.length > 1 ? results : []
}

function enumerateBlockCandidates(
  spec: StackSpec,
  card: StackCard,
  blockId: string,
): DragCandidate<StackSpec>[] {
  const containers = collectValidBlockContainers(card, blockId)
  const results: DragCandidate<StackSpec>[] = []
  for (const container of containers) {
    const currentIndex = container.blocks.findIndex((b) => b.id === blockId)
    const isOrigin = currentIndex >= 0
    const slots = isOrigin ? container.blocks.length : container.blocks.length + 1
    const prefix = container.sectionId ?? 'root'
    for (let index = 0; index < slots; index += 1) {
      const id = `container:${prefix}:${index}`
      if (isOrigin && index === currentIndex) {
        results.push({ id, index, state: spec })
        continue
      }
      const patched = applyStackPatch(spec, {
        op: 'moveBlockToContainer',
        cardId: card.id,
        blockId,
        toSectionId: container.sectionId,
        toIndex: index,
      })
      if (patched.ok) {
        results.push({ id, index, state: patched.spec })
      }
    }
  }
  return results.length > 1 ? results : []
}

/** Enumerates every valid target StackSpec reachable by dragging `target` to another slot/container. */
export function enumerateDragCandidates(
  spec: StackSpec,
  target: StackDragTarget,
): readonly DragCandidate<StackSpec>[] {
  if (target.kind === 'card') {
    const idx = spec.cards.findIndex((c) => c.id === target.cardId)
    return buildLinearCandidates(spec, spec.cards.length, idx, (toIndex) => ({
      op: 'reorderCard',
      cardId: target.cardId,
      toIndex,
    }))
  }
  const card = spec.cards.find((c) => c.id === target.cardId)
  if (card === undefined) {
    return []
  }
  if (target.kind === 'block') {
    return enumerateBlockCandidates(spec, card, target.blockId)
  }
  if (target.kind === 'field') {
    return enumerateFieldCandidates(spec, card, target)
  }
  const table = findBlockById(card.blocks, target.tableId)
  if (table?.kind !== 'table') {
    return []
  }
  const idx = table.columns.findIndex((c) => c.key === target.columnKey)
  return buildLinearCandidates(spec, table.columns.length, idx, (toIndex) => ({
    op: 'reorderTableColumn',
    cardId: target.cardId,
    tableId: target.tableId,
    columnKey: target.columnKey,
    toIndex,
  }))
}
