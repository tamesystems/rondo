import { assertNever } from '@tamesystems/rondo-host'
import {
  dragTargetKey,
  enumerateDragCandidates,
  walkBlockTree,
  type StackBlock,
  type StackCard,
  type StackDragTarget,
  type StackPatch,
  type StackSelection,
  type StackSpec,
} from '@tamesystems/rondo-stacks'

import { isSameDocumentRevision, type DocumentRevisionToken } from './document-revision.ts'

export type VisualStudioMoveCommand = StackPatch

export interface VisualStudioMoveCandidate {
  readonly id: string
  readonly index: number
  readonly label: string
  readonly command: VisualStudioMoveCommand | null
  readonly state: StackSpec
}

export interface VisualStudioMovePlan {
  readonly target: StackDragTarget
  readonly dragKey: string
  readonly candidates: readonly VisualStudioMoveCandidate[]
  readonly draggable: readonly VisualStudioMoveCandidate[]
  readonly origin: VisualStudioMoveCandidate | undefined
}

export type VisualStudioMoveCommitResult = 'applied' | 'rejected' | 'unchanged'

function findCard(spec: StackSpec, cardId: string): StackCard | undefined {
  return spec.cards.find((card) => card.id === cardId)
}

function findBlockById(blocks: readonly StackBlock[], blockId: string): StackBlock | undefined {
  for (const block of blocks) {
    if (block.id === blockId) {
      return block
    }
    if (block.kind === 'section') {
      const nested = findBlockById(block.blocks, blockId)
      if (nested !== undefined) {
        return nested
      }
    }
  }
  return undefined
}

function parseCandidateIndex(candidateId: string): number {
  const separator = candidateId.lastIndexOf(':')
  return separator >= 0 ? Number(candidateId.slice(separator + 1)) : Number.NaN
}

function parseFieldCandidateFormId(candidateId: string): string {
  const rest = candidateId.startsWith('form:') ? candidateId.slice('form:'.length) : candidateId
  const separator = rest.lastIndexOf(':')
  return separator >= 0 ? rest.slice(0, separator) : ''
}

function parseBlockCandidateSection(candidateId: string): string | undefined {
  const rest = candidateId.startsWith('container:')
    ? candidateId.slice('container:'.length)
    : candidateId
  const separator = rest.lastIndexOf(':')
  const prefix = separator >= 0 ? rest.slice(0, separator) : rest
  return prefix === 'root' ? undefined : prefix
}

function cardLabel(cards: readonly StackCard[], index: number): string {
  const card = cards[index]
  return card ? `${card.title} · position ${index + 1}` : `Position ${index + 1}`
}

function fieldLabel(formId: string, index: number): string {
  return `Form ${formId} · position ${index + 1}`
}

function blockLabel(
  spec: StackSpec,
  card: StackCard | undefined,
  sectionId: string | undefined,
  index: number,
): string {
  const section =
    sectionId !== undefined && card !== undefined
      ? findBlockById(card.blocks, sectionId)
      : undefined
  let title = spec.meta.title
  if (section?.kind === 'section') {
    title = section.title
  } else if (sectionId !== undefined) {
    title = sectionId
  } else if (card !== undefined) {
    title = `${card.title} card`
  }
  return `${title} · position ${index + 1}`
}

function columnLabel(
  spec: StackSpec,
  target: Extract<StackDragTarget, { kind: 'column' }>,
  index: number,
): string {
  const card = findCard(spec, target.cardId)
  const table = card ? findBlockById(card.blocks, target.tableId) : undefined
  const title = table?.kind === 'table' ? table.title : target.tableId
  return `${title} · position ${index + 1}`
}

function commandForCandidate(
  spec: StackSpec,
  target: StackDragTarget,
  candidateId: string,
  index: number,
  isOrigin: boolean,
): VisualStudioMoveCommand | null {
  if (isOrigin) {
    return null
  }
  if (target.kind === 'card') {
    return { op: 'reorderCard', cardId: target.cardId, toIndex: index }
  }
  if (target.kind === 'column') {
    return {
      op: 'reorderTableColumn',
      cardId: target.cardId,
      tableId: target.tableId,
      columnKey: target.columnKey,
      toIndex: index,
    }
  }
  if (target.kind === 'field') {
    return {
      op: 'transferFormField',
      cardId: target.cardId,
      fromFormId: target.formId,
      fieldId: target.fieldId,
      toFormId: parseFieldCandidateFormId(candidateId),
      toIndex: parseCandidateIndex(candidateId),
    }
  }
  return {
    op: 'moveBlockToContainer',
    cardId: target.cardId,
    blockId: target.blockId,
    ...(parseBlockCandidateSection(candidateId) !== undefined
      ? { toSectionId: parseBlockCandidateSection(candidateId) }
      : {}),
    toIndex: parseCandidateIndex(candidateId),
  }
}

function labelForCandidate(spec: StackSpec, target: StackDragTarget, candidateId: string): string {
  if (target.kind === 'card') {
    return cardLabel(spec.cards, parseCandidateIndex(candidateId))
  }
  if (target.kind === 'column') {
    return columnLabel(spec, target, parseCandidateIndex(candidateId))
  }
  if (target.kind === 'field') {
    return fieldLabel(parseFieldCandidateFormId(candidateId), parseCandidateIndex(candidateId))
  }
  const card = findCard(spec, target.cardId)
  return blockLabel(
    spec,
    card,
    parseBlockCandidateSection(candidateId),
    parseCandidateIndex(candidateId),
  )
}

/** One declared candidate plan shared by pointer drag, keyboard moves and the Move to… menu. */
export function buildVisualStudioMovePlan(
  spec: StackSpec,
  target: StackDragTarget,
): VisualStudioMovePlan {
  const candidates = enumerateDragCandidates(spec, target).map(
    (candidate): VisualStudioMoveCandidate => {
      const isOrigin = candidate.state === spec
      return {
        id: candidate.id,
        index: candidate.index,
        label: labelForCandidate(spec, target, candidate.id),
        command: commandForCandidate(spec, target, candidate.id, candidate.index, isOrigin),
        state: candidate.state,
      }
    },
  )
  return {
    target,
    dragKey: dragTargetKey(target),
    candidates,
    draggable: candidates.filter((candidate) => candidate.command !== null),
    origin: candidates.find((candidate) => candidate.command === null),
  }
}

function laneOfCandidate(candidate: VisualStudioMoveCandidate): string {
  if (!candidate.id.startsWith('form:') && !candidate.id.startsWith('container:')) {
    return 'linear'
  }
  const separator = candidate.id.lastIndexOf(':')
  return separator >= 0 ? candidate.id.slice(0, separator) : candidate.id
}

export interface NeighbourChoice {
  readonly candidate: VisualStudioMoveCandidate | undefined
  readonly edge: 'top' | 'bottom' | undefined
}

/** Selects the neighbouring candidate in the same lane, or reports the lane edge. */
export function chooseNeighbourCandidate(
  plan: VisualStudioMovePlan,
  currentId: string | undefined,
  direction: -1 | 1,
): NeighbourChoice {
  if (currentId === undefined) {
    return { candidate: plan.draggable[0], edge: undefined }
  }
  const current = plan.candidates.find((candidate) => candidate.id === currentId)
  if (current === undefined) {
    return { candidate: plan.draggable[0], edge: undefined }
  }
  const lane = laneOfCandidate(current)
  const sameLane = plan.candidates
    .filter((candidate) => laneOfCandidate(candidate) === lane)
    .sort((a, b) => a.index - b.index)
  const position = sameLane.findIndex((candidate) => candidate.id === currentId)
  const targetPosition = position + direction
  if (targetPosition < 0) {
    return { candidate: undefined, edge: 'top' }
  }
  if (targetPosition >= sameLane.length) {
    return { candidate: undefined, edge: 'bottom' }
  }
  const next = sameLane[targetPosition]
  if (next === undefined || next.command === null) {
    return { candidate: undefined, edge: direction < 0 ? 'top' : 'bottom' }
  }
  return { candidate: next, edge: undefined }
}

/** Resolves the DOM drag key back to its declared drag target. */
export function dragTargetFromKey(spec: StackSpec, dragKey: string): StackDragTarget | undefined {
  for (const card of spec.cards) {
    if (dragTargetKey({ kind: 'card', cardId: card.id }) === dragKey) {
      return { kind: 'card', cardId: card.id }
    }
    let found: StackDragTarget | undefined
    walkBlockTree(card.blocks, (block) => {
      if (found !== undefined) {
        return
      }
      if (dragTargetKey({ kind: 'block', cardId: card.id, blockId: block.id }) === dragKey) {
        found = { kind: 'block', cardId: card.id, blockId: block.id }
        return
      }
      if (block.kind === 'form') {
        for (const field of block.fields) {
          if (
            dragTargetKey({
              kind: 'field',
              cardId: card.id,
              formId: block.id,
              fieldId: field.id,
            }) === dragKey
          ) {
            found = {
              kind: 'field',
              cardId: card.id,
              formId: block.id,
              fieldId: field.id,
            }
            return
          }
        }
      }
      if (block.kind === 'table') {
        for (const column of block.columns) {
          if (
            dragTargetKey({
              kind: 'column',
              cardId: card.id,
              tableId: block.id,
              columnKey: column.key,
            }) === dragKey
          ) {
            found = {
              kind: 'column',
              cardId: card.id,
              tableId: block.id,
              columnKey: column.key,
            }
            return
          }
        }
      }
    })
    if (found !== undefined) {
      return found
    }
  }
  return undefined
}

export function selectionFromDragTarget(target: StackDragTarget): StackSelection {
  switch (target.kind) {
    case 'card':
      return { kind: 'card', cardId: target.cardId }
    case 'block':
      return { kind: 'block', cardId: target.cardId, blockId: target.blockId }
    case 'field':
      return {
        kind: 'field',
        cardId: target.cardId,
        formId: target.formId,
        fieldId: target.fieldId,
      }
    case 'column':
      return {
        kind: 'column',
        cardId: target.cardId,
        tableId: target.tableId,
        columnKey: target.columnKey,
      }
    default:
      return assertNever(target)
  }
}

export function dragTargetFromSelection(selection: StackSelection): StackDragTarget | undefined {
  switch (selection.kind) {
    case 'card':
      return { kind: 'card', cardId: selection.cardId }
    case 'block':
      return { kind: 'block', cardId: selection.cardId, blockId: selection.blockId }
    case 'field':
      return {
        kind: 'field',
        cardId: selection.cardId,
        formId: selection.formId,
        fieldId: selection.fieldId,
      }
    case 'column':
      return {
        kind: 'column',
        cardId: selection.cardId,
        tableId: selection.tableId,
        columnKey: selection.columnKey,
      }
    case 'action':
    case 'orchestration':
    case 'script':
    case 'stack':
      return undefined
  }
}

export interface CommitVisualStudioMoveOptions {
  readonly ticket: DocumentRevisionToken
  readonly currentDocumentId: string
  readonly currentRevision: number
  readonly currentSpec: StackSpec
  readonly candidate: VisualStudioMoveCandidate
  readonly commit: (next: StackSpec, command: VisualStudioMoveCommand) => void
}

/** Ticket-checked single move commit shared by pointer, menu and keyboard routes. */
export function commitVisualStudioMove(
  options: CommitVisualStudioMoveOptions,
): VisualStudioMoveCommitResult {
  if (!isSameDocumentRevision(options.ticket, options.currentDocumentId, options.currentRevision)) {
    return 'rejected'
  }
  if (options.candidate.command === null || options.candidate.state === options.currentSpec) {
    return 'unchanged'
  }
  options.commit(options.candidate.state, options.candidate.command)
  return 'applied'
}
