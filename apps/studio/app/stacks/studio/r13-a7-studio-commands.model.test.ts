import * as fc from 'fast-check'
import { describe, expect, it } from 'vite-plus/test'

import {
  applyStackPatch,
  parseStackSpec,
  type StackDragTarget,
  type StackSelection,
  type StackSpec,
} from '@tamesystems/rondo-stacks'

import {
  captureDocumentRevision,
  advanceDocumentRevision,
  isSameDocumentRevision,
  type DocumentRevisionToken,
} from './document-revision.ts'
import {
  createHistory,
  pushHistory,
  redoHistory,
  undoHistory,
  type SpecHistory,
} from './history.ts'
import {
  buildVisualStudioMovePlan,
  commitVisualStudioMove,
  dragTargetFromSelection,
  selectionFromDragTarget,
  type VisualStudioMoveCommand,
} from './visual-studio-moves.ts'

function fixtureSpec(): StackSpec {
  const parsed = parseStackSpec({
    version: 1,
    meta: { id: 'visual-studio-model', title: 'Visual Studio model' },
    orchestrations: {},
    initialState: {},
    initialCard: 'card-a',
    cards: [
      {
        id: 'card-a',
        title: 'Card A',
        description: 'Card A description',
        refreshSeconds: 30,
        speakOnEnter: 'Card A prompt',
        blocks: [
          {
            kind: 'section',
            id: 'section-a',
            title: 'Section A',
            description: 'Section A description',
            step: 1,
            collapsible: true,
            defaultCollapsed: false,
            blocks: [
              {
                kind: 'banner',
                id: 'banner-a',
                tone: 'info',
                message: 'Banner A',
              },
              {
                kind: 'section',
                id: 'section-nested',
                title: 'Nested section',
                description: 'Nested description',
                blocks: [],
              },
            ],
          },
          {
            kind: 'form',
            id: 'form-a',
            columns: 2,
            fields: [
              {
                id: 'field-a',
                kind: 'text',
                label: 'Field A',
                stateKey: 'fieldA',
                placeholder: 'Field A placeholder',
                hint: 'Field A hint',
                required: true,
                colSpan: 1,
                maxLength: 20,
                ddAlias: 'LITM',
                decimals: 0,
              },
              {
                id: 'field-b',
                kind: 'text',
                label: 'Field B',
                stateKey: 'fieldB',
                placeholder: 'Field B placeholder',
                hint: 'Field B hint',
                required: false,
                colSpan: 2,
              },
            ],
            actions: [],
          },
          {
            kind: 'form',
            id: 'form-b',
            columns: 1,
            fields: [
              {
                id: 'field-c',
                kind: 'number',
                label: 'Field C',
                stateKey: 'fieldC',
                hint: 'Field C hint',
                decimals: 2,
              },
            ],
            actions: [],
          },
          {
            kind: 'table',
            id: 'table-a',
            title: 'Table A',
            rowsPath: 'rows',
            filterField: 'item',
            filterStateKey: 'filter',
            filterLabel: 'Filter',
            emptyMessage: 'No rows',
            selectStateKey: 'selected',
            searchable: true,
            sortable: true,
            exportable: true,
            pageSize: 25,
            columns: [
              {
                key: 'col-a',
                label: 'Column A',
                format: 'text',
                width: 'wide',
                editable: true,
                decimalShift: 0,
              },
              {
                key: 'col-b',
                label: 'Column B',
                format: 'number',
                width: 'compact',
                summary: 'sum',
              },
              {
                key: 'col-c',
                label: 'Column C',
                format: 'currency',
                width: 'auto',
                currencyCode: 'USD',
              },
            ],
          },
        ],
      },
      {
        id: 'card-b',
        title: 'Card B',
        description: 'Card B description',
        blocks: [
          {
            kind: 'section',
            id: 'section-b',
            title: 'Section B',
            description: 'Section B description',
            blocks: [
              {
                kind: 'metrics',
                id: 'metrics-b',
                title: 'Metrics B',
                items: [
                  {
                    id: 'metric-b',
                    label: 'Count',
                    rowsPath: 'rows',
                    aggregate: 'count',
                    format: 'number',
                  },
                ],
              },
            ],
          },
        ],
      },
      { id: 'card-c', title: 'Card C', description: 'Card C description', blocks: [] },
    ],
  })
  if (!parsed.ok) {
    throw new Error(`Expected valid Studio model fixture: ${parsed.errors.join(', ')}`)
  }
  return parsed.spec
}

const INITIAL_SPEC = fixtureSpec()
const DOCUMENT_ID = INITIAL_SPEC.meta.id

function addFieldTargets(
  fields: readonly unknown[],
  cardId: string,
  formId: string,
  out: StackDragTarget[],
): void {
  for (const field of fields) {
    if (typeof field === 'object' && field !== null) {
      const fieldId = (field as Record<string, unknown>)['id']
      if (typeof fieldId === 'string') {
        out.push({ kind: 'field', cardId, formId, fieldId })
      }
    }
  }
}

function addColumnTargets(
  columns: readonly unknown[],
  cardId: string,
  tableId: string,
  out: StackDragTarget[],
): void {
  for (const column of columns) {
    if (typeof column === 'object' && column !== null) {
      const key = (column as Record<string, unknown>)['key']
      if (typeof key === 'string') {
        out.push({ kind: 'column', cardId, tableId, columnKey: key })
      }
    }
  }
}

function addBlockTarget(
  block: Record<string, unknown>,
  cardId: string,
  out: StackDragTarget[],
): void {
  const blockId = block['id']
  if (typeof blockId !== 'string') {
    return
  }
  out.push({ kind: 'block', cardId, blockId })
  if (block['kind'] === 'form' && Array.isArray(block['fields'])) {
    addFieldTargets(block['fields'], cardId, blockId, out)
  }
  if (block['kind'] === 'table' && Array.isArray(block['columns'])) {
    addColumnTargets(block['columns'], cardId, blockId, out)
  }
  if (Array.isArray(block['blocks'])) {
    blockTargets(block['blocks'], cardId, out)
  }
}

function blockTargets(blocks: readonly unknown[], cardId: string, out: StackDragTarget[]): void {
  if (!Array.isArray(blocks)) {
    return
  }
  for (const raw of blocks) {
    if (typeof raw === 'object' && raw !== null) {
      addBlockTarget(raw as Record<string, unknown>, cardId, out)
    }
  }
}

function allTargets(spec: StackSpec): StackDragTarget[] {
  const out: StackDragTarget[] = []
  for (const card of spec.cards) {
    out.push({ kind: 'card', cardId: card.id })
    blockTargets(card.blocks, card.id, out)
  }
  return out
}

function findBlockInList(blocks: unknown[], blockId: string): Record<string, unknown> | undefined {
  for (const raw of blocks) {
    if (typeof raw !== 'object' || raw === null) {
      continue
    }
    const block = raw as Record<string, unknown>
    if (block['id'] === blockId) {
      return block
    }
    if (Array.isArray(block['blocks'])) {
      const nested = findBlockInList(block['blocks'], blockId)
      if (nested !== undefined) {
        return nested
      }
    }
  }
  return undefined
}

function removeBlockFromList(blocks: unknown[], blockId: string): unknown {
  const index = blocks.findIndex(
    (raw) =>
      typeof raw === 'object' && raw !== null && (raw as Record<string, unknown>)['id'] === blockId,
  )
  if (index >= 0) {
    const [removed] = blocks.splice(index, 1)
    return removed
  }
  for (const raw of blocks) {
    if (typeof raw !== 'object' || raw === null) {
      continue
    }
    const block = raw as Record<string, unknown>
    if (Array.isArray(block['blocks'])) {
      const removed = removeBlockFromList(block['blocks'], blockId)
      if (removed !== undefined) {
        return removed
      }
    }
  }
  return undefined
}

function clampIndex(index: number, length: number): number {
  return Math.max(0, Math.min(length, index))
}

type MoveCommand = Extract<
  VisualStudioMoveCommand,
  { op: 'reorderCard' | 'moveBlockToContainer' | 'transferFormField' | 'reorderTableColumn' }
>

interface MutableSpec {
  cards: Array<Record<string, unknown>>
}

function isMoveCommand(command: VisualStudioMoveCommand): command is MoveCommand {
  return (
    command.op === 'reorderCard' ||
    command.op === 'moveBlockToContainer' ||
    command.op === 'transferFormField' ||
    command.op === 'reorderTableColumn'
  )
}

function indexByField(items: readonly unknown[], field: string, value: unknown): number {
  return items.findIndex(
    (item) =>
      typeof item === 'object' &&
      item !== null &&
      (item as Record<string, unknown>)[field] === value,
  )
}

function referenceReorderCard(
  next: MutableSpec,
  command: Extract<MoveCommand, { op: 'reorderCard' }>,
): boolean {
  const from = indexByField(next.cards, 'id', command.cardId)
  const [moved] = next.cards.splice(from, 1)
  if (moved === undefined) {
    return false
  }
  next.cards.splice(clampIndex(command.toIndex, next.cards.length), 0, moved)
  return true
}

function referenceMoveBlock(
  next: MutableSpec,
  command: Extract<MoveCommand, { op: 'moveBlockToContainer' }>,
): boolean {
  const card = next.cards.find((entry) => entry['id'] === command.cardId)
  if (card === undefined || !Array.isArray(card['blocks'])) {
    return false
  }
  const moved = removeBlockFromList(card['blocks'], command.blockId)
  if (moved === undefined) {
    return false
  }
  const section =
    command.toSectionId === undefined
      ? undefined
      : findBlockInList(card['blocks'], command.toSectionId)
  const destination =
    command.toSectionId === undefined
      ? (card['blocks'] as unknown[])
      : ((section?.['blocks'] as unknown[] | undefined) ?? [])
  destination.splice(clampIndex(command.toIndex, destination.length), 0, moved)
  return true
}

function referenceTransferFormField(
  next: MutableSpec,
  command: Extract<MoveCommand, { op: 'transferFormField' }>,
): boolean {
  const card = next.cards.find((entry) => entry['id'] === command.cardId)
  if (card === undefined || !Array.isArray(card['blocks'])) {
    return false
  }
  const source = findBlockInList(card['blocks'], command.fromFormId)
  const destination = findBlockInList(card['blocks'], command.toFormId)
  if (source === undefined || destination === undefined) {
    return false
  }
  const sourceFields = source['fields']
  const destinationFields = destination['fields']
  if (!Array.isArray(sourceFields) || !Array.isArray(destinationFields)) {
    return false
  }
  const index = indexByField(sourceFields, 'id', command.fieldId)
  const [moved] = sourceFields.splice(index, 1)
  if (moved === undefined) {
    return false
  }
  destinationFields.splice(clampIndex(command.toIndex, destinationFields.length), 0, moved)
  return true
}

function referenceReorderColumn(
  next: MutableSpec,
  command: Extract<MoveCommand, { op: 'reorderTableColumn' }>,
): boolean {
  const card = next.cards.find((entry) => entry['id'] === command.cardId)
  if (card === undefined || !Array.isArray(card['blocks']) || command.tableId === undefined) {
    return false
  }
  const table = findBlockInList(card['blocks'], command.tableId)
  if (table === undefined || !Array.isArray(table['columns'])) {
    return false
  }
  const index = indexByField(table['columns'], 'key', command.columnKey)
  const [moved] = table['columns'].splice(index, 1)
  if (moved === undefined) {
    return false
  }
  table['columns'].splice(clampIndex(command.toIndex, table['columns'].length), 0, moved)
  return true
}

/** Independent reference implementation of one declared Visual Studio move patch. */
function referenceMove(spec: StackSpec, command: VisualStudioMoveCommand): StackSpec {
  if (!isMoveCommand(command)) {
    return spec
  }
  const next = structuredClone(spec) as unknown as MutableSpec
  if (command.op === 'reorderCard') {
    return referenceReorderCard(next, command) ? (next as unknown as StackSpec) : spec
  }
  if (command.op === 'moveBlockToContainer') {
    return referenceMoveBlock(next, command) ? (next as unknown as StackSpec) : spec
  }
  if (command.op === 'transferFormField') {
    return referenceTransferFormField(next, command) ? (next as unknown as StackSpec) : spec
  }
  return referenceReorderColumn(next, command) ? (next as unknown as StackSpec) : spec
}

interface StudioModel {
  spec: StackSpec
  revision: number
  past: StackSpec[]
  future: StackSpec[]
  selection: StackSelection
}

interface StudioReal {
  readonly documentId: string
  spec: StackSpec
  revision: number
  history: SpecHistory<StackSpec>
  selection: StackSelection
  tickets: DocumentRevisionToken[]
  commitCount: number
  readonly options: { readonly ignoreStaleTicket: boolean }
}

interface StudioSetup {
  readonly model: StudioModel
  readonly real: StudioReal
  readonly options: { readonly ignoreStaleTicket: boolean }
}

function setupStudio(options: { readonly ignoreStaleTicket: boolean }): StudioSetup {
  const initialSelection: StackSelection = { kind: 'card', cardId: 'card-a' }
  const model: StudioModel = {
    spec: INITIAL_SPEC,
    revision: 0,
    past: [],
    future: [],
    selection: initialSelection,
  }
  const real: StudioReal = {
    documentId: DOCUMENT_ID,
    spec: INITIAL_SPEC,
    revision: 0,
    history: createHistory(INITIAL_SPEC),
    selection: initialSelection,
    tickets: [captureDocumentRevision(DOCUMENT_ID, 0)],
    commitCount: 0,
    options,
  }
  return { model, real, options }
}

function expectMatchesModel(model: StudioModel, real: StudioReal): void {
  expect(real.spec).toEqual(model.spec)
  expect(real.revision).toBe(model.revision)
  expect(real.selection).toEqual(model.selection)
  expect(real.history.present).toEqual(model.spec)
  expect(real.history.past.length).toBe(model.past.length)
  expect(real.history.future.length).toBe(model.future.length)
}

function resolveTicket(model: StudioModel, real: StudioReal, mode: number): DocumentRevisionToken {
  if (mode === 0) {
    return captureDocumentRevision(real.documentId, model.revision)
  }
  if (mode === 1) {
    const stale = real.tickets.find(
      (ticket) => !isSameDocumentRevision(ticket, real.documentId, model.revision),
    )
    return stale ?? { documentId: real.documentId, revision: model.revision + 1 }
  }
  return { documentId: `${real.documentId}-stale`, revision: model.revision }
}

class MoveGestureCommand {
  constructor(
    private readonly targetSelector: number,
    private readonly candidateSelector: number,
    private readonly ticketMode: number,
  ) {}

  check(): boolean {
    return true
  }

  toString(): string {
    return `MoveGesture(${this.targetSelector},${this.candidateSelector},${this.ticketMode})`
  }

  run(model: StudioModel, real: StudioReal): void {
    const targets = allTargets(real.spec)
    const target = targets[this.targetSelector % targets.length]!
    const plan = buildVisualStudioMovePlan(real.spec, target)
    if (plan.candidates.length === 0) {
      expect(plan.origin, 'E2 a target with no declared moves has no origin').toBeUndefined()
      expect(plan.draggable).toEqual([])
      expect(real.spec).toBe(model.spec)
      expect(real.revision).toBe(model.revision)
      return
    }

    // E2: one origin, declared commands only, every draggable candidate carries a command.
    const origins = plan.candidates.filter((candidate) => candidate.command === null)
    expect(origins.length, 'E2 plan declares exactly one origin').toBe(1)
    expect(origins[0]?.state).toEqual(real.spec)
    expect(new Set(plan.candidates.map((candidate) => candidate.id)).size).toBe(
      plan.candidates.length,
    )
    expect(
      plan.candidates.every((candidate) => candidate.command !== null || candidate === plan.origin),
    ).toBe(true)

    const candidate =
      this.candidateSelector === 0 || plan.draggable.length === 0
        ? plan.origin!
        : plan.draggable[(this.candidateSelector - 1) % plan.draggable.length]!
    expect(plan.candidates.includes(candidate), 'E2 commit uses a declared candidate').toBe(true)

    const ticket = resolveTicket(model, real, this.ticketMode)
    const fresh = isSameDocumentRevision(ticket, real.documentId, real.revision)
    const stale = !isSameDocumentRevision(ticket, real.documentId, model.revision)
    expect(fresh).toBe(!stale)

    const beforeSpec = real.spec
    const beforeRevision = real.revision
    const beforeHistory = real.history
    const beforeCommits = real.commitCount
    const commits: { readonly next: StackSpec; readonly command: VisualStudioMoveCommand }[] = []

    const effectiveCommit = real.options.ignoreStaleTicket
      ? (options: Parameters<typeof commitVisualStudioMove>[0]) =>
          commitVisualStudioMove({
            ...options,
            ticket: captureDocumentRevision(options.currentDocumentId, options.currentRevision),
          })
      : commitVisualStudioMove

    const result = effectiveCommit({
      ticket,
      currentDocumentId: real.documentId,
      currentRevision: real.revision,
      currentSpec: real.spec,
      candidate,
      commit: (next, command) => {
        commits.push({ next, command })
        const applied = applyStackPatch(real.spec, command)
        expect(applied.ok).toBe(true)
        if (applied.ok) {
          expect(applied.spec).toEqual(next)
        }
        const nextRevision = advanceDocumentRevision(real.revision)
        const nextHistory = pushHistory(
          real.history,
          next,
          'Move in Visual Studio',
          undefined,
          nextRevision,
        )
        real.spec = next
        real.revision = nextRevision
        real.history = nextHistory
        real.tickets.push(captureDocumentRevision(real.documentId, nextRevision))
        real.commitCount += 1
      },
    })

    if (stale) {
      expect(result, 'E4 stale revision is refused').toBe('rejected')
      expect(commits).toHaveLength(0)
      expect(real.spec).toBe(beforeSpec)
      expect(real.revision).toBe(beforeRevision)
      expect(real.history).toBe(beforeHistory)
      expect(real.commitCount).toBe(beforeCommits)
      expectMatchesModel(model, real)
      return
    }

    if (candidate.command === null || candidate.state === beforeSpec) {
      expect(result, 'E6 origin no-op emits zero edits').toBe('unchanged')
      expect(commits).toHaveLength(0)
      expect(real.spec).toBe(beforeSpec)
      expect(real.revision).toBe(beforeRevision)
      expect(real.history).toBe(beforeHistory)
      expect(real.commitCount).toBe(beforeCommits)
      expectMatchesModel(model, real)
      return
    }

    // E1 preview is the commit; E3 reference move preserves every stored field.
    expect(result).toBe('applied')
    expect(commits).toHaveLength(1)
    expect(real.commitCount).toBe(beforeCommits + 1)
    const expectedNext = referenceMove(beforeSpec, candidate.command)
    expect(candidate.state).toEqual(expectedNext)
    expect(commits[0]?.next).toBe(candidate.state)
    expect(commits[0]?.next).toEqual(expectedNext)
    expect(real.spec).toEqual(expectedNext)
    expect(real.spec).toEqual(candidate.state)
    expect(real.revision).toBe(beforeRevision + 1)
    expect(real.history.present).toBe(candidate.state)
    expect(real.history.past.at(-1)).toBe(beforeSpec)
    expect(real.history.past.length).toBe(model.past.length + 1)

    model.past.push(beforeSpec)
    model.spec = candidate.state
    model.revision = beforeRevision + 1
    model.future = []
    expectMatchesModel(model, real)
  }
}

class SelectCommand {
  constructor(private readonly selector: number) {}

  check(): boolean {
    return true
  }

  toString(): string {
    return `Select(${this.selector})`
  }

  run(model: StudioModel, real: StudioReal): void {
    const beforeSpec = real.spec
    const beforeRevision = real.revision
    const beforeHistory = real.history
    const targets = allTargets(real.spec)
    const nextSelection: StackSelection =
      this.selector % 7 === 0
        ? { kind: 'stack' }
        : selectionFromDragTarget(targets[this.selector % targets.length]!)
    if (nextSelection.kind !== 'stack') {
      const target = targets[this.selector % targets.length]!
      expect(dragTargetFromSelection(nextSelection)).toEqual(target)
    }
    real.selection = nextSelection
    model.selection = nextSelection
    expect(real.spec).toBe(beforeSpec)
    expect(real.revision).toBe(beforeRevision)
    expect(real.history).toBe(beforeHistory)
    expectMatchesModel(model, real)
  }
}

class UndoCommand {
  check(): boolean {
    return true
  }

  toString(): string {
    return 'Undo()'
  }

  run(model: StudioModel, real: StudioReal): void {
    const beforeSpec = real.spec
    const beforeRevision = real.revision
    const beforeHistory = real.history
    const nextHistory = undoHistory(real.history)
    if (nextHistory === beforeHistory) {
      expect(real.spec).toBe(beforeSpec)
      expect(real.revision).toBe(beforeRevision)
      expectMatchesModel(model, real)
      return
    }
    const previous = nextHistory.present
    const nextRevision = advanceDocumentRevision(real.revision)
    real.history = nextHistory
    real.spec = previous
    real.revision = nextRevision
    real.tickets.push(captureDocumentRevision(real.documentId, nextRevision))

    const expectedPrevious = model.past.at(-1)
    expect(expectedPrevious).toBeDefined()
    expect(previous).toBe(expectedPrevious)
    expect(real.history.future[0]).toBe(beforeSpec)
    expect(real.revision).toBe(beforeRevision + 1)

    model.past = model.past.slice(0, -1)
    model.future = [beforeSpec, ...model.future]
    model.spec = expectedPrevious!
    model.revision = beforeRevision + 1
    expectMatchesModel(model, real)
  }
}

class RedoCommand {
  check(): boolean {
    return true
  }

  toString(): string {
    return 'Redo()'
  }

  run(model: StudioModel, real: StudioReal): void {
    const beforeSpec = real.spec
    const beforeRevision = real.revision
    const beforeHistory = real.history
    const nextHistory = redoHistory(real.history)
    if (nextHistory === beforeHistory) {
      expect(real.spec).toBe(beforeSpec)
      expect(real.revision).toBe(beforeRevision)
      expectMatchesModel(model, real)
      return
    }
    const nextSpec = nextHistory.present
    const nextRevision = advanceDocumentRevision(real.revision)
    real.history = nextHistory
    real.spec = nextSpec
    real.revision = nextRevision
    real.tickets.push(captureDocumentRevision(real.documentId, nextRevision))

    const expectedNext = model.future[0]
    expect(expectedNext).toBeDefined()
    expect(nextSpec).toBe(expectedNext)
    expect(real.history.past.at(-1)).toBe(beforeSpec)
    expect(real.revision).toBe(beforeRevision + 1)

    model.past = [...model.past, beforeSpec]
    model.future = model.future.slice(1)
    model.spec = expectedNext!
    model.revision = beforeRevision + 1
    expectMatchesModel(model, real)
  }
}

function commandArbs(): readonly fc.Arbitrary<fc.Command<StudioModel, StudioReal>>[] {
  const move = fc
    .tuple(
      fc.integer({ min: 0, max: 60 }),
      fc.integer({ min: 0, max: 80 }),
      fc.integer({ min: 0, max: 4 }),
    )
    .map(
      ([targetSelector, candidateSelector, ticketMode]) =>
        new MoveGestureCommand(targetSelector, candidateSelector, ticketMode),
    ) as fc.Arbitrary<fc.Command<StudioModel, StudioReal>>
  const select = fc
    .integer({ min: 0, max: 80 })
    .map((selector) => new SelectCommand(selector)) as fc.Arbitrary<
    fc.Command<StudioModel, StudioReal>
  >
  const undo = fc.constant(new UndoCommand()) as fc.Arbitrary<fc.Command<StudioModel, StudioReal>>
  const redo = fc.constant(new RedoCommand()) as fc.Arbitrary<fc.Command<StudioModel, StudioReal>>
  return [move, select, undo, redo]
}

describe('R13.A7 Stacks VisualStudio fc.commands model', () => {
  it('satisfies E1, E2, E3, E4 and E6 across shrunk command sequences with deterministic seeds', async () => {
    await fc.assert(
      fc.property(fc.commands(commandArbs(), { maxCommands: 18 }), (commands) =>
        fc.modelRun(() => setupStudio({ ignoreStaleTicket: false }), commands),
      ),
      { numRuns: 60, seed: 20261229 },
    )
  })

  it('negative control: ignoring stale-ticket checks fails the E4 model invariant cleanly', () => {
    const staleMove = new MoveGestureCommand(0, 1, 1)
    expect(() => fc.modelRun(() => setupStudio({ ignoreStaleTicket: true }), [staleMove])).toThrow(
      /E4 stale revision is refused/,
    )
  })
})
