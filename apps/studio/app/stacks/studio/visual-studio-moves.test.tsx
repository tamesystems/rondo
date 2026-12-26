// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import type { EnterpriseOne } from '@tamesystems/rondo-host'
import {
  applyStackPatch,
  parseStackSpec,
  type StackDragTarget,
  type StackPatch,
  type StackSpec,
} from '@tamesystems/rondo-stacks'
import { installDragResourceLedger, type DragResourceLedger } from '@tamesystems/rondo-ui/testing'

import { VisualStudio } from './VisualStudio.tsx'

// oxlint-disable-next-line typescript/unbound-method -- re-bound below with .call(this)
const insertRule = CSSStyleSheet.prototype.insertRule
CSSStyleSheet.prototype.insertRule = function (this: CSSStyleSheet, rule: string, index?: number) {
  try {
    return insertRule.call(this, rule, index)
  } catch {
    return 0
  }
}

interface DragSpyState {
  pointerMoves: unknown[][]
  probeRenders: number
  samplerOpens: number
}

const dragSpy = vi.hoisted<DragSpyState>(() => ({
  pointerMoves: [],
  probeRenders: 0,
  samplerOpens: 0,
}))

vi.mock('./declarative-drag.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./declarative-drag.ts')>()
  return {
    ...actual,
    createDomSampler: (options: Record<string, unknown>) => {
      dragSpy.samplerOpens += 1
      const renderCandidate = options['renderCandidate'] as (state: unknown) => unknown
      return actual.createDomSampler({
        hostEl: options['hostEl'] as HTMLElement,
        dragKey: options['dragKey'] as string,
        zoom: options['zoom'] as never,
        renderCandidate: (state: unknown) => {
          dragSpy.probeRenders += 1
          return renderCandidate(state) as never
        },
      })
    },
    startDeclarativeDrag: (options: Record<string, unknown>) => {
      const dragSpec = options['dragSpec'] as
        | { readonly candidates: readonly { readonly move: unknown }[] }
        | undefined
      const candidates =
        dragSpec?.candidates ??
        (options['candidates'] as readonly { readonly move: unknown }[] | undefined) ??
        []
      dragSpy.pointerMoves.push(candidates.map((candidate) => candidate.move))
      return actual.startDeclarativeDrag(options as never)
    },
  }
})

function makeRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect
}

function pointerEvent(type: string, clientX: number, clientY: number, button = 0): PointerEvent {
  return new PointerEvent(type, { clientX, clientY, button, bubbles: true, cancelable: true })
}

function keyEvent(key: string, options: KeyboardEventInit = {}): KeyboardEvent {
  return new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options })
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

function probeHostOf(element: HTMLElement): HTMLElement | undefined {
  let current: HTMLElement | null = element
  while (current !== null) {
    if (current.style.position === 'fixed' && current.style.left === '-10000px') {
      return current
    }
    current = current.parentElement
  }
  return undefined
}

function dragKindPrefix(dragKey: string): string {
  return `${dragKey.split(':')[0]}:`
}

function stubDragRects(dragKey: string): void {
  const prefix = dragKindPrefix(dragKey)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const probe = probeHostOf(this)
    const dragId = this.getAttribute('data-drag-id')
    if (probe !== undefined) {
      if (this === probe) {
        return makeRect(-10000, 0, 800, 800)
      }
      if (dragId === dragKey) {
        const siblings = Array.from(
          probe.querySelectorAll<HTMLElement>(`[data-drag-id^="${prefix}"]`),
        )
        const index = siblings.indexOf(this)
        return makeRect(-10000 + (index + 1) * 100, 100, 80, 40)
      }
      return makeRect(-10000, 100, 0, 0)
    }
    if (dragId === dragKey) {
      return makeRect(100, 100, 80, 40)
    }
    if (this.querySelector(`[data-drag-id="${dragKey}"]`) !== null) {
      return makeRect(0, 0, 800, 600)
    }
    return makeRect(0, 0, 0, 0)
  })
}

function fixture(): StackSpec {
  const raw = {
    version: 1,
    meta: { id: 'visual-studio-moves', title: 'Visual Studio moves' },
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
            blocks: [],
          },
          {
            kind: 'form',
            id: 'form-a',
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
            columns: 2,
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
            ],
          },
        ],
      },
      {
        id: 'card-b',
        title: 'Card B',
        description: 'Card B description',
        blocks: [],
      },
    ],
  }
  const parsed = parseStackSpec(raw)
  if (!parsed.ok) {
    throw new Error(`Expected valid fixture: ${parsed.errors.join(', ')}`)
  }
  return parsed.spec
}

function cloneSpec(spec: StackSpec): StackSpec {
  const parsed = parseStackSpec(JSON.parse(JSON.stringify(spec)) as unknown)
  if (!parsed.ok) {
    throw new Error(`Expected valid serialized spec: ${parsed.errors.join(', ')}`)
  }
  return parsed.spec
}

function moveCardTo(spec: StackSpec, cardId: string, toIndex: number): StackSpec {
  const raw = cloneSpec(spec)
  const cards = [...raw.cards]
  const from = cards.findIndex((card) => card.id === cardId)
  const [moved] = cards.splice(from, 1)
  if (!moved) {
    throw new Error('Expected card')
  }
  cards.splice(toIndex, 0, moved)
  return { ...raw, cards }
}

function moveBlockTo(spec: StackSpec, cardId: string, blockId: string, toIndex: number): StackSpec {
  const raw = cloneSpec(spec)
  const cards = raw.cards.map((card) => {
    if (card.id !== cardId) {
      return card
    }
    const blocks = [...card.blocks]
    const from = blocks.findIndex((block) => block.id === blockId)
    const [moved] = blocks.splice(from, 1)
    if (!moved) {
      throw new Error('Expected block')
    }
    blocks.splice(toIndex, 0, moved)
    return { ...card, blocks }
  })
  return { ...raw, cards }
}

function moveFieldTo(
  spec: StackSpec,
  cardId: string,
  formId: string,
  fieldId: string,
  toIndex: number,
): StackSpec {
  const raw = cloneSpec(spec)
  const cards = raw.cards.map((card) => {
    if (card.id !== cardId) {
      return card
    }
    const blocks = card.blocks.map((block) => {
      if (block.kind !== 'form' || block.id !== formId) {
        return block
      }
      const fields = [...block.fields]
      const from = fields.findIndex((field) => field.id === fieldId)
      const [moved] = fields.splice(from, 1)
      if (!moved) {
        throw new Error('Expected field')
      }
      fields.splice(toIndex, 0, moved)
      return { ...block, fields }
    })
    return { ...card, blocks }
  })
  return { ...raw, cards }
}

function moveColumnTo(
  spec: StackSpec,
  cardId: string,
  tableId: string,
  columnKey: string,
  toIndex: number,
): StackSpec {
  const raw = cloneSpec(spec)
  const cards = raw.cards.map((card) => {
    if (card.id !== cardId) {
      return card
    }
    const blocks = card.blocks.map((block) => {
      if (block.kind !== 'table' || block.id !== tableId) {
        return block
      }
      const columns = [...block.columns]
      const from = columns.findIndex((column) => column.key === columnKey)
      const [moved] = columns.splice(from, 1)
      if (!moved) {
        throw new Error('Expected column')
      }
      columns.splice(toIndex, 0, moved)
      return { ...block, columns }
    })
    return { ...card, blocks }
  })
  return { ...raw, cards }
}

interface CaseKind {
  readonly name: 'card' | 'block' | 'field' | 'column'
  readonly target: StackDragTarget
  readonly dragKey: string
  readonly targetDomIndex: number
  readonly targetCandidateId: string
  readonly expected: (spec: StackSpec) => StackSpec
  readonly command: Record<string, unknown>
  readonly commands: readonly Record<string, unknown>[]
  readonly movedItem: (spec: StackSpec) => unknown
  readonly untouchedSiblings: (spec: StackSpec) => unknown[]
}

function cases(): readonly CaseKind[] {
  const entries: CaseKind[] = [
    {
      name: 'card',
      target: { kind: 'card', cardId: 'card-a' },
      dragKey: 'card:card-a',
      targetDomIndex: 1,
      targetCandidateId: 'slot-1',
      expected: (spec) => moveCardTo(spec, 'card-a', 1),
      command: { op: 'reorderCard', cardId: 'card-a', toIndex: 1 },
      commands: [{ op: 'reorderCard', cardId: 'card-a', toIndex: 1 }],
      movedItem: (spec) => spec.cards.find((card) => card.id === 'card-a'),
      untouchedSiblings: (spec) => spec.cards.filter((card) => card.id !== 'card-a'),
    },
    {
      name: 'block',
      target: { kind: 'block', cardId: 'card-a', blockId: 'section-a' },
      dragKey: 'block:card-a:section-a',
      targetDomIndex: 2,
      targetCandidateId: 'container:root:2',
      expected: (spec) => moveBlockTo(spec, 'card-a', 'section-a', 2),
      command: {
        op: 'moveBlockToContainer',
        cardId: 'card-a',
        blockId: 'section-a',
        toIndex: 2,
      },
      commands: [
        {
          op: 'moveBlockToContainer',
          cardId: 'card-a',
          blockId: 'section-a',
          toIndex: 1,
        },
        {
          op: 'moveBlockToContainer',
          cardId: 'card-a',
          blockId: 'section-a',
          toIndex: 2,
        },
      ],
      movedItem: (spec) =>
        spec.cards.find((card) => card.id === 'card-a')?.blocks.find((b) => b.id === 'section-a'),
      untouchedSiblings: (spec) =>
        (spec.cards.find((card) => card.id === 'card-a')?.blocks ?? []).filter(
          (block) => block.id !== 'section-a',
        ),
    },
    {
      name: 'field',
      target: { kind: 'field', cardId: 'card-a', formId: 'form-a', fieldId: 'field-a' },
      dragKey: 'field:card-a:field-a',
      targetDomIndex: 1,
      targetCandidateId: 'form:form-a:1',
      expected: (spec) => moveFieldTo(spec, 'card-a', 'form-a', 'field-a', 1),
      command: {
        op: 'transferFormField',
        cardId: 'card-a',
        fromFormId: 'form-a',
        fieldId: 'field-a',
        toFormId: 'form-a',
        toIndex: 1,
      },
      commands: [
        {
          op: 'transferFormField',
          cardId: 'card-a',
          fromFormId: 'form-a',
          fieldId: 'field-a',
          toFormId: 'form-a',
          toIndex: 1,
        },
      ],
      movedItem: (spec) => {
        const card = spec.cards.find((c) => c.id === 'card-a')
        const block = card?.blocks.find((b) => b.kind === 'form' && b.id === 'form-a')
        return block?.kind === 'form' ? block.fields.find((f) => f.id === 'field-a') : undefined
      },
      untouchedSiblings: (spec) => {
        const card = spec.cards.find((c) => c.id === 'card-a')
        const block = card?.blocks.find((b) => b.kind === 'form' && b.id === 'form-a')
        return block?.kind === 'form' ? block.fields.filter((field) => field.id !== 'field-a') : []
      },
    },
    {
      name: 'column',
      target: { kind: 'column', cardId: 'card-a', tableId: 'table-a', columnKey: 'col-a' },
      dragKey: 'column:card-a:table-a:col-a',
      targetDomIndex: 1,
      targetCandidateId: 'slot-1',
      expected: (spec) => moveColumnTo(spec, 'card-a', 'table-a', 'col-a', 1),
      command: {
        op: 'reorderTableColumn',
        cardId: 'card-a',
        tableId: 'table-a',
        columnKey: 'col-a',
        toIndex: 1,
      },
      commands: [
        {
          op: 'reorderTableColumn',
          cardId: 'card-a',
          tableId: 'table-a',
          columnKey: 'col-a',
          toIndex: 1,
        },
      ],
      movedItem: (spec) => {
        const card = spec.cards.find((c) => c.id === 'card-a')
        const block = card?.blocks.find((b) => b.kind === 'table' && b.id === 'table-a')
        return block?.kind === 'table' ? block.columns.find((c) => c.key === 'col-a') : undefined
      },
      untouchedSiblings: (spec) => {
        const card = spec.cards.find((c) => c.id === 'card-a')
        const block = card?.blocks.find((b) => b.kind === 'table' && b.id === 'table-a')
        return block?.kind === 'table'
          ? block.columns.filter((column) => column.key !== 'col-a')
          : []
      },
    },
  ]
  return entries
}

function withCardTitle(spec: StackSpec, title: string): StackSpec {
  return {
    ...spec,
    cards: spec.cards.map((card, index) => (index === 0 ? { ...card, title } : card)),
  }
}

interface MountedStudio {
  readonly container: HTMLElement
  readonly root: ReturnType<typeof createRoot>
  readonly onChange: ReturnType<typeof vi.fn>
  readonly rerender: (spec: StackSpec) => void
  readonly dispose: () => void
}

function mountStudio(
  initialSpec: StackSpec,
  options: { readonly enterpriseOne?: EnterpriseOne } = {},
): MountedStudio {
  const { client } = createFakeOrchestrationClient(() => ({}))
  const enterpriseOne: EnterpriseOne = options.enterpriseOne ?? {
    client,
    user: { userId: 'VISUAL_STUDIO_TEST', environment: 'JDV920' },
  }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const onChange = vi.fn()
  const render = (spec: StackSpec) => {
    root.render(
      <VisualStudio
        spec={spec}
        enterpriseOne={enterpriseOne}
        onChange={(next) => {
          onChange(next)
          render(next)
        }}
      />,
    )
    root.flush()
  }
  render(initialSpec)
  return {
    container,
    root,
    onChange,
    rerender: render,
    dispose: () => {
      root.dispose()
      container.remove()
    },
  }
}

function dragItem(
  studio: MountedStudio,
  _spec: StackSpec,
  entry: CaseKind,
  ending: 'drop' | 'escape' | 'pointercancel' | 'outside' | 'blur' | 'resize' = 'drop',
): void {
  stubDragRects(entry.dragKey)
  const source = studio.container.querySelector<HTMLElement>(`[data-drag-id="${entry.dragKey}"]`)
  if (!source) {
    throw new Error(`Missing drag source ${entry.dragKey}`)
  }
  source.dispatchEvent(pointerEvent('pointerdown', 120, 120))
  const x = (entry.targetDomIndex + 1) * 100 + 20
  window.dispatchEvent(pointerEvent('pointermove', x, 120))
  studio.root.flush()
  if (ending === 'drop') {
    window.dispatchEvent(pointerEvent('pointerup', x, 120))
  } else if (ending === 'escape') {
    window.dispatchEvent(keyEvent('Escape'))
  } else if (ending === 'pointercancel') {
    window.dispatchEvent(pointerEvent('pointercancel', x, 120))
  } else if (ending === 'blur') {
    window.dispatchEvent(new Event('blur'))
  } else if (ending === 'resize') {
    window.dispatchEvent(new Event('resize'))
  } else {
    window.dispatchEvent(pointerEvent('pointermove', 2000, 2000))
    studio.root.flush()
    window.dispatchEvent(pointerEvent('pointerup', 2000, 2000))
  }
  studio.root.flush()
}

function openMoveMenu(studio: MountedStudio, dragKey: string): HTMLElement {
  const item = studio.container.querySelector<HTMLElement>(`[data-drag-id="${dragKey}"]`)
  if (!item) {
    throw new Error(`Missing item ${dragKey}`)
  }
  item.focus()
  item.dispatchEvent(keyEvent('F10', { shiftKey: true }))
  studio.root.flush()
  const menu = studio.container.querySelector<HTMLElement>('[role="menu"]')
  if (!menu) {
    throw new Error('Move to... menu did not open')
  }
  return menu
}

function menuItems(menu: HTMLElement): readonly HTMLElement[] {
  return Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]'))
}

function menuCommands(menu: HTMLElement): readonly unknown[] {
  return menuItems(menu).map((item) => JSON.parse(item.dataset['moveCommand'] ?? 'null') as unknown)
}

describe('M10 VisualStudio moves', () => {
  const disposals: (() => void)[] = []
  const ledgers: DragResourceLedger[] = []

  afterEach(() => {
    for (const ledger of ledgers.splice(0)) {
      ledger.restore()
    }
    for (const dispose of disposals.splice(0)) {
      dispose()
    }
    vi.restoreAllMocks()
    dragSpy.pointerMoves = []
    dragSpy.probeRenders = 0
    dragSpy.samplerOpens = 0
    document.body.innerHTML = ''
  })

  function open(initialSpec: StackSpec, options: { enterpriseOne?: EnterpriseOne } = {}) {
    const studio = mountStudio(initialSpec, options)
    disposals.push(studio.dispose)
    return studio
  }

  function trackLedger(): DragResourceLedger {
    const ledger = installDragResourceLedger()
    ledgers.push(ledger)
    return ledger
  }

  function caseOf(name: CaseKind['name']): CaseKind {
    const found = cases().find((entry) => entry.name === name)
    if (!found) {
      throw new Error(`Missing case ${name}`)
    }
    return found
  }

  function assertShownMoveAndContent(entry: CaseKind): void {
    const spec = fixture()
    const studio = open(spec)
    stubDragRects(entry.dragKey)
    const source = studio.container.querySelector<HTMLElement>(`[data-drag-id="${entry.dragKey}"]`)
    if (!source) {
      throw new Error(`Missing source ${entry.dragKey}`)
    }
    source.dispatchEvent(pointerEvent('pointerdown', 120, 120))
    const targetX = (entry.targetDomIndex + 1) * 100 + 20
    window.dispatchEvent(pointerEvent('pointermove', targetX, 120))
    studio.root.flush()
    // Failing control for E1: the release coordinate favors another candidate, but the last
    // shown candidate must still be committed.
    const releaseX = targetX + 100
    window.dispatchEvent(pointerEvent('pointerup', releaseX, 120))
    studio.root.flush()
    expect(studio.onChange).toHaveBeenCalledTimes(1)
    const committed = studio.onChange.mock.calls[0]?.[0] as StackSpec
    const expected = entry.expected(spec)
    expect(committed).toEqual(expected)
    expect(entry.movedItem(committed)).toEqual(entry.movedItem(spec))
    expect(entry.untouchedSiblings(committed)).toEqual(entry.untouchedSiblings(spec))
  }

  function assertCandidateCommands(entry: CaseKind): void {
    const spec = fixture()
    const pointerStudio = open(spec)
    dragItem(pointerStudio, spec, entry, 'drop')
    const pointerCommands = (dragSpy.pointerMoves[0] ?? []).filter(
      (command): command is object => command !== null,
    )
    expect(pointerCommands).toEqual(entry.commands)
    expect(pointerStudio.onChange).toHaveBeenCalledTimes(1)
    expect(pointerStudio.onChange.mock.calls[0]?.[0]).toEqual(entry.expected(spec))

    const menuStudio = open(spec)
    const menu = openMoveMenu(menuStudio, entry.dragKey)
    const items = menuItems(menu)
    expect(items).toHaveLength(pointerCommands.length)
    expect(items.every((item) => (item.textContent ?? '').trim() !== '')).toBe(true)
    expect(menuCommands(menu)).toEqual(pointerCommands)
    const wantedIndex = pointerCommands.findIndex(
      (command) => JSON.stringify(command) === JSON.stringify(entry.command),
    )
    expect(wantedIndex).toBeGreaterThanOrEqual(0)
    items[wantedIndex]?.click()
    menuStudio.root.flush()
    expect(menuStudio.onChange).toHaveBeenCalledTimes(1)
    expect(menuStudio.onChange.mock.calls[0]?.[0]).toEqual(entry.expected(spec))

    const keyboardStudio = open(spec)
    const menuAgain = openMoveMenu(keyboardStudio, entry.dragKey)
    const keyboardItem = menuItems(menuAgain)[wantedIndex]
    keyboardItem?.focus()
    keyboardItem?.dispatchEvent(keyEvent('Enter'))
    keyboardStudio.root.flush()
    expect(keyboardStudio.onChange).toHaveBeenCalledTimes(1)
    const keyboardCommitted = keyboardStudio.onChange.mock.calls[0]?.[0] as StackSpec
    expect(keyboardCommitted).toEqual(entry.expected(spec))
  }

  describe('E1 preview is the commit and E3 moves are verbatim', () => {
    it('commits the shown card move and preserves every stored field', () =>
      assertShownMoveAndContent(caseOf('card')))
    it('commits the shown block move and preserves every stored field', () =>
      assertShownMoveAndContent(caseOf('block')))
    it('commits the shown field move and preserves every stored field', () =>
      assertShownMoveAndContent(caseOf('field')))
    it('commits the shown column move and preserves every stored field', () =>
      assertShownMoveAndContent(caseOf('column')))
  })

  describe('E2 declared candidates, one set', () => {
    it('compares pointer, Move to... and keyboard card commands', () => {
      assertCandidateCommands(caseOf('card'))
    })
    it('compares pointer, Move to... and keyboard block commands', () => {
      assertCandidateCommands(caseOf('block'))
    })
    it('compares pointer, Move to... and keyboard field commands', () => {
      assertCandidateCommands(caseOf('field'))
    })
    it('compares pointer, Move to... and keyboard column commands', () => {
      assertCandidateCommands(caseOf('column'))
    })

    it('keyboard Alt+ArrowDown picks the neighbouring candidate in the same lane', () => {
      const spec = fixture()
      const studio = open(spec)
      const card = studio.container.querySelector<HTMLElement>('[data-drag-id="card:card-a"]')
      const entry = cases().find((item) => item.name === 'card')!
      stubDragRects(entry.dragKey)
      card?.focus()
      card?.dispatchEvent(keyEvent('ArrowDown', { altKey: true }))
      studio.root.flush()
      expect(studio.onChange).toHaveBeenCalledTimes(1)
      expect(studio.onChange.mock.calls[0]?.[0]).toEqual(moveCardTo(spec, 'card-a', 1))
      studio.onChange.mockClear()
      // At the edge: no command, announced.
      const cardNow = studio.container.querySelector<HTMLElement>('[data-drag-id="card:card-a"]')
      cardNow?.focus()
      cardNow?.dispatchEvent(keyEvent('ArrowDown', { altKey: true }))
      studio.root.flush()
      expect(studio.onChange).not.toHaveBeenCalled()
      const status = studio.container.querySelector<HTMLElement>('[role="status"]')
      expect(status?.textContent ?? '').toMatch(/edge|end|last/i)
    })

    it('keyboard shortcuts choose only commands declared by the pointer drag', () => {
      for (const entry of cases()) {
        const spec = fixture()
        const pointerStudio = open(spec)
        dragItem(pointerStudio, spec, entry, 'drop')
        const pointerCommands = (dragSpy.pointerMoves[0] ?? []).filter(
          (command): command is object => command !== null,
        )
        const keyboardStudio = open(spec)
        stubDragRects(entry.dragKey)
        const item = keyboardStudio.container.querySelector<HTMLElement>(
          `[data-drag-id="${entry.dragKey}"]`,
        )
        item?.focus()
        item?.dispatchEvent(keyEvent('ArrowUp', { altKey: true }))
        keyboardStudio.root.flush()
        if (keyboardStudio.onChange.mock.calls.length > 0) {
          const committed = keyboardStudio.onChange.mock.calls[0]?.[0] as StackSpec
          const matching = pointerCommands.some((command) => {
            const result = applyStackPatch(spec, command as StackPatch)
            return result.ok && JSON.stringify(result.spec) === JSON.stringify(committed)
          })
          expect(matching, `${entry.name} keyboard move is in pointer candidates`).toBe(true)
        }
      }
    })
  })

  describe('E4 stale commands are refused', () => {
    it('refuses a stale card pill drag after the document changes', () => {
      const spec = fixture()
      const studio = open(spec)
      const entry = cases().find((item) => item.name === 'card')!
      stubDragRects(entry.dragKey)
      const pill = studio.container.querySelector<HTMLElement>('[data-drag-id="card:card-a"]')
      pill?.dispatchEvent(pointerEvent('pointerdown', 120, 120))
      const targetX = (entry.targetDomIndex + 1) * 100 + 20
      window.dispatchEvent(pointerEvent('pointermove', targetX, 120))
      studio.root.flush()
      studio.rerender(withCardTitle(spec, 'Changed while dragging'))
      window.dispatchEvent(pointerEvent('pointerup', targetX, 120))
      studio.root.flush()
      expect(studio.onChange).not.toHaveBeenCalled()
    })

    it('refuses a stale column drag after the document changes', () => {
      const spec = fixture()
      const studio = open(spec)
      const entry = cases().find((item) => item.name === 'column')!
      stubDragRects(entry.dragKey)
      const column = studio.container.querySelector<HTMLElement>(
        '[data-drag-id="column:card-a:table-a:col-a"]',
      )
      column?.dispatchEvent(pointerEvent('pointerdown', 120, 120))
      const targetX = (entry.targetDomIndex + 1) * 100 + 20
      window.dispatchEvent(pointerEvent('pointermove', targetX, 120))
      studio.root.flush()
      studio.rerender(withCardTitle(spec, 'Changed column document'))
      window.dispatchEvent(pointerEvent('pointerup', targetX, 120))
      studio.root.flush()
      expect(studio.onChange).not.toHaveBeenCalled()
    })

    it('refuses a stale menu edit after the document changes', () => {
      const spec = fixture()
      const studio = open(spec)
      const entry = cases().find((item) => item.name === 'column')!
      const menu = openMoveMenu(studio, entry.dragKey)
      studio.rerender(withCardTitle(spec, 'Changed before menu choose'))
      menuItems(menu)[0]?.click()
      studio.root.flush()
      expect(studio.onChange).not.toHaveBeenCalled()
    })

    it('refuses a stale keyboard edit from an open Move to... menu', () => {
      const spec = fixture()
      const studio = open(spec)
      const entry = cases().find((item) => item.name === 'block')!
      const menu = openMoveMenu(studio, entry.dragKey)
      studio.rerender(withCardTitle(spec, 'Changed before keyboard choose'))
      const item = menuItems(menu)[0]
      item?.focus()
      item?.dispatchEvent(keyEvent('Enter'))
      studio.root.flush()
      expect(studio.onChange).not.toHaveBeenCalled()
    })
  })

  describe('E5 every ending is clean', () => {
    async function assertCleanEnding(
      ending: 'drop' | 'escape' | 'pointercancel' | 'outside' | 'blur' | 'resize',
    ): Promise<void> {
      const spec = fixture()
      const studio = open(spec)
      const entry = caseOf('field')
      const ledger = trackLedger()
      dragItem(studio, spec, entry, ending)
      await flushMicrotasks()
      studio.root.flush()
      expect(ledger.listeners).toEqual([])
      expect(ledger.pendingTimeouts).toBe(0)
      expect(ledger.pendingFrames).toBe(0)
      expect(document.querySelector('[data-drag-floating="true"]')).toBeNull()
      expect(
        document.querySelector<HTMLElement>('[data-drag-id="field:card-a:field-a"]')?.dataset[
          'dragging'
        ],
      ).toBeUndefined()
      expect(
        Array.from(document.querySelectorAll<HTMLElement>('*')).filter(
          (el) => el.style.position === 'fixed' && el.style.left === '-10000px',
        ),
      ).toEqual([])
      if (ending === 'drop') {
        expect(studio.onChange).toHaveBeenCalledTimes(1)
      } else {
        expect(studio.onChange).not.toHaveBeenCalled()
      }
    }

    it('leaves zero listeners, timers, frames and probes after drop', () =>
      assertCleanEnding('drop'))
    it('leaves zero listeners, timers, frames and probes after escape', () =>
      assertCleanEnding('escape'))
    it('leaves zero listeners, timers, frames and probes after pointercancel', () =>
      assertCleanEnding('pointercancel'))
    it('leaves zero listeners, timers, frames and probes after outside release', () =>
      assertCleanEnding('outside'))
    it('leaves zero listeners, timers, frames and probes after window blur', () =>
      assertCleanEnding('blur'))
    it('leaves zero listeners, timers, frames and probes after window resize', () =>
      assertCleanEnding('resize'))

    it('keeps post-drag click suppression scoped across studios and still swallows the dragged source click', () => {
      const spec = fixture()
      const first = open(spec)
      const second = open(spec)
      const entry = caseOf('field')
      stubDragRects(entry.dragKey)
      const source = first.container.querySelector<HTMLElement>(`[data-drag-id="${entry.dragKey}"]`)
      if (!source) {
        throw new Error('Missing dragged source')
      }
      source.dispatchEvent(pointerEvent('pointerdown', 120, 120))
      const targetX = (entry.targetDomIndex + 1) * 100 + 20
      window.dispatchEvent(pointerEvent('pointermove', targetX, 120))
      first.root.flush()
      window.dispatchEvent(pointerEvent('pointerup', targetX, 120))
      first.root.flush()
      expect(first.onChange).toHaveBeenCalledTimes(1)

      const menu = openMoveMenu(second, entry.dragKey)
      menuItems(menu)[0]?.click()
      second.root.flush()
      expect(second.onChange).toHaveBeenCalledTimes(1)
      expect(second.onChange.mock.calls[0]?.[0]).toEqual(entry.expected(spec))

      let sourceClicks = 0
      source.addEventListener(
        'click',
        () => {
          sourceClicks += 1
        },
        true,
      )
      const synthetic = new MouseEvent('click', { bubbles: true, cancelable: true })
      source.dispatchEvent(synthetic)
      expect(synthetic.defaultPrevented).toBe(true)
      expect(sourceClicks).toBe(0)
      const next = new MouseEvent('click', { bubbles: true, cancelable: true })
      source.dispatchEvent(next)
      expect(sourceClicks).toBe(1)
    })

    it('leaves zero resources after a menu edit and cancel', async () => {
      const spec = fixture()
      const studio = open(spec)
      const entry = cases().find((item) => item.name === 'card')!
      const ledger = trackLedger()
      openMoveMenu(studio, entry.dragKey)
      window.dispatchEvent(keyEvent('Escape'))
      studio.root.flush()
      expect(studio.container.querySelector('[role="menu"]')).toBeNull()
      expect(ledger.listeners).toEqual([])
      expect(ledger.pendingTimeouts).toBe(0)
      expect(ledger.pendingFrames).toBe(0)
      await flushMicrotasks()
    })

    it('failing control: the resource ledger detects a leaked listener and timer', () => {
      const ledger = trackLedger()
      const rogue = () => undefined
      window.addEventListener('keydown', rogue)
      const timer = setTimeout(() => undefined, 500)
      expect(ledger.listeners.length).toBeGreaterThan(0)
      expect(ledger.pendingTimeouts).toBeGreaterThan(0)
      window.removeEventListener('keydown', rogue)
      clearTimeout(timer)
      expect(ledger.listeners).toEqual([])
      expect(ledger.pendingTimeouts).toBe(0)
    })
  })

  describe('E6 one gesture, at most one command', () => {
    it('records one command for a changed pointer drag and none for no-op, origin or cancel', () => {
      const spec = fixture()
      const studio = open(spec)
      const entry = cases().find((item) => item.name === 'field')!
      dragItem(studio, spec, entry, 'drop')
      expect(studio.onChange).toHaveBeenCalledTimes(1)

      studio.onChange.mockClear()
      stubDragRects(entry.dragKey)
      const source = studio.container.querySelector<HTMLElement>(
        `[data-drag-id="${entry.dragKey}"]`,
      )!
      source.dispatchEvent(pointerEvent('pointerdown', 120, 120))
      window.dispatchEvent(pointerEvent('pointermove', 121, 120))
      window.dispatchEvent(pointerEvent('pointerup', 121, 120))
      studio.root.flush()
      expect(studio.onChange).not.toHaveBeenCalled()

      source.dispatchEvent(pointerEvent('pointerdown', 120, 120))
      window.dispatchEvent(pointerEvent('pointermove', 120, 120))
      window.dispatchEvent(keyEvent('Escape'))
      studio.root.flush()
      expect(studio.onChange).not.toHaveBeenCalled()
    })

    it('records one command for a menu choice and one for a keyboard choice', () => {
      const spec = fixture()
      const studio = open(spec)
      const entry = cases().find((item) => item.name === 'block')!
      const menu = openMoveMenu(studio, entry.dragKey)
      menuItems(menu)[0]?.click()
      studio.root.flush()
      expect(studio.onChange).toHaveBeenCalledTimes(1)
      studio.onChange.mockClear()
      const item = studio.container.querySelector<HTMLElement>(`[data-drag-id="${entry.dragKey}"]`)
      item?.focus()
      item?.dispatchEvent(keyEvent('ArrowDown', { altKey: true }))
      studio.root.flush()
      expect(studio.onChange).toHaveBeenCalledTimes(1)
    })

    it('offers the same Move to... menu from the visible canvas control and block toolbar', () => {
      const spec = fixture()
      const studio = open(spec)
      const visibleButton = studio.container.querySelector<HTMLButtonElement>(
        'button[aria-label="Move selected item to…"]',
      )
      expect(visibleButton).not.toBeNull()
      expect(visibleButton?.disabled).toBe(false)
      visibleButton?.click()
      studio.root.flush()
      const visibleMenu = studio.container.querySelector<HTMLElement>('[role="menu"]')
      expect(visibleMenu).not.toBeNull()
      const visibleCommands = menuCommands(visibleMenu!)
      expect(visibleCommands).toEqual([cases().find((item) => item.name === 'card')!.command])
      window.dispatchEvent(keyEvent('Escape'))
      studio.root.flush()
      expect(studio.onChange).not.toHaveBeenCalled()

      const blockItem = studio.container.querySelector<HTMLElement>(
        '[data-drag-id="block:card-a:section-a"]',
      )
      const blockMoveButton = blockItem?.querySelector<HTMLButtonElement>(
        'button[aria-label="Move Section to…"], button[aria-label^="Move "][aria-label$="to…"]',
      )
      expect(blockMoveButton).not.toBeNull()
      blockMoveButton?.click()
      studio.root.flush()
      const blockMenu = studio.container.querySelector<HTMLElement>('[role="menu"]')
      expect(blockMenu).not.toBeNull()
      expect(menuCommands(blockMenu!)).toEqual(
        cases().find((item) => item.name === 'block')!.commands,
      )
    })

    it('restores focus to the dragged item after Move to... Escape, menu commit, stale rejection, and Alt+Arrow move', async () => {
      const spec = fixture()
      const studio = open(spec)
      const blockKey = 'block:card-a:section-a'

      // 1. Shift+F10 -> Escape returns focus to the triggering block.
      const menu = openMoveMenu(studio, blockKey)
      const firstItem = menuItems(menu)[0]!
      firstItem.focus()
      expect(document.activeElement).toBe(firstItem)
      firstItem.dispatchEvent(keyEvent('Escape'))
      studio.root.flush()
      await flushMicrotasks()
      expect(document.activeElement).toBe(
        studio.container.querySelector<HTMLElement>(`[data-drag-id="${blockKey}"]`),
      )

      // 2. Shift+F10 -> stale doc update -> Enter rejects move and still restores focus to item.
      const staleMenu = openMoveMenu(studio, blockKey)
      const staleItem = menuItems(staleMenu)[0]!
      staleItem.focus()
      studio.rerender(withCardTitle(spec, 'Changed before menu commit'))
      staleItem.dispatchEvent(keyEvent('Enter'))
      studio.root.flush()
      await flushMicrotasks()
      expect(studio.onChange).not.toHaveBeenCalled()
      expect(document.activeElement).toBe(
        studio.container.querySelector<HTMLElement>(`[data-drag-id="${blockKey}"]`),
      )

      // 3. Shift+F10 -> Enter commits move and restores focus to the moved item.
      const liveMenu = openMoveMenu(studio, blockKey)
      const commitItem = menuItems(liveMenu)[0]!
      commitItem.focus()
      commitItem.dispatchEvent(keyEvent('Enter'))
      studio.root.flush()
      await flushMicrotasks()
      expect(studio.onChange).toHaveBeenCalledTimes(1)
      expect(document.activeElement).toBe(
        studio.container.querySelector<HTMLElement>(`[data-drag-id="${blockKey}"]`),
      )

      // 4. Alt+ArrowUp moves item back and keeps focus on it.
      const movedEl = studio.container.querySelector<HTMLElement>(`[data-drag-id="${blockKey}"]`)!
      movedEl.focus()
      movedEl.dispatchEvent(keyEvent('ArrowUp', { altKey: true }))
      studio.root.flush()
      await flushMicrotasks()
      expect(studio.onChange).toHaveBeenCalledTimes(2)
      expect(document.activeElement).toBe(
        studio.container.querySelector<HTMLElement>(`[data-drag-id="${blockKey}"]`),
      )
    })
  })

  describe('E8 editing causes no effect', () => {
    it('sends zero requests during design, preview and sampling', async () => {
      const { client, calls, serviceCalls } = createFakeOrchestrationClient(() => ({}))
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
        throw new Error('fetch is forbidden in the design editor')
      })
      const enterpriseOne: EnterpriseOne = {
        client,
        user: { userId: 'EFFECT_LEDGER', environment: 'JDV920' },
      }
      const spec = fixture()
      const studio = open(spec, { enterpriseOne })
      const entry = cases().find((item) => item.name === 'field')!
      stubDragRects(entry.dragKey)
      const source = studio.container.querySelector<HTMLElement>(
        `[data-drag-id="${entry.dragKey}"]`,
      )!
      source.dispatchEvent(pointerEvent('pointerdown', 120, 120))
      window.dispatchEvent(pointerEvent('pointermove', 220, 120))
      studio.root.flush()
      await flushMicrotasks()
      expect(fetchSpy).not.toHaveBeenCalled()
      expect(calls).toEqual([])
      expect(serviceCalls).toEqual([])
      expect(studio.onChange).not.toHaveBeenCalled()
      window.dispatchEvent(pointerEvent('pointerup', 220, 120))
      studio.root.flush()
      await flushMicrotasks()
      expect(fetchSpy).not.toHaveBeenCalled()
      expect(calls).toEqual([])
      expect(serviceCalls).toEqual([])
      // Failing control for the ledger: the spy really records a request when one is made.
      await expect(
        Promise.resolve().then(() => globalThis.fetch('/ledger-control')),
      ).rejects.toThrow('fetch is forbidden')
      expect(fetchSpy).toHaveBeenCalledTimes(1)
    })

    it('sends zero requests when the canvas is in the sandbox simulation scenario', async () => {
      const { client, calls, serviceCalls } = createFakeOrchestrationClient(() => ({}))
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
        throw new Error('fetch is forbidden')
      })
      const enterpriseOne: EnterpriseOne = {
        client,
        user: { userId: 'EFFECT_LEDGER_SANDBOX', environment: 'JDV920' },
      }
      const spec = fixture()
      const studio = open(spec, { enterpriseOne })
      const sandboxButton = Array.from(studio.container.querySelectorAll('button')).find(
        (button) => (button.textContent ?? '').trim() === 'Sandbox live',
      )
      expect(sandboxButton).toBeDefined()
      sandboxButton?.click()
      studio.root.flush()
      const entry = cases().find((item) => item.name === 'field')!
      stubDragRects(entry.dragKey)
      const source = studio.container.querySelector<HTMLElement>(
        `[data-drag-id="${entry.dragKey}"]`,
      )!
      source.dispatchEvent(pointerEvent('pointerdown', 120, 120))
      window.dispatchEvent(pointerEvent('pointermove', 220, 120))
      studio.root.flush()
      await flushMicrotasks()
      expect(fetchSpy).not.toHaveBeenCalled()
      expect(calls).toEqual([])
      expect(serviceCalls).toEqual([])
      window.dispatchEvent(pointerEvent('pointerup', 220, 120))
      studio.root.flush()
      await flushMicrotasks()
    })
  })

  describe('E9 nearest state is shown', () => {
    it('commits the candidate nearest the grabbed point at the only supported scale', () => {
      const spec = fixture()
      const studio = open(spec)
      const entry = cases().find((item) => item.name === 'column')!
      stubDragRects(entry.dragKey)
      const source = studio.container.querySelector<HTMLElement>(
        `[data-drag-id="${entry.dragKey}"]`,
      )!
      source.dispatchEvent(pointerEvent('pointerdown', 120, 120))
      window.dispatchEvent(pointerEvent('pointermove', 219, 120))
      studio.root.flush()
      window.dispatchEvent(pointerEvent('pointerup', 219, 120))
      studio.root.flush()
      expect(studio.onChange).toHaveBeenCalledTimes(1)
      expect(studio.onChange.mock.calls[0]?.[0]).toEqual(
        moveColumnTo(spec, 'card-a', 'table-a', 'col-a', 1),
      )
    })

    it('states why VisualStudio zoom cases do not apply', () => {
      // VisualStudio has no zoom control or scale transform: supported zoom is exactly 1.
      // Viewport modes are width modes; the probe and drag use that same viewport.
      const spec = fixture()
      const studio = open(spec)
      const zoomControls = Array.from(studio.container.querySelectorAll('button')).filter(
        (button) => /zoom|fit width|fit selection/i.test(button.textContent ?? ''),
      )
      expect(zoomControls).toEqual([])
    })
  })

  describe('Right-click context menu actions', () => {
    function openContextMenu(el: HTMLElement): HTMLElement | null {
      el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
      return document.querySelector<HTMLElement>('[data-visual-studio-move-menu="true"]')
    }

    it('offers Move targets, Duplicate, and Delete with Undo toast when right-clicking a field', () => {
      const spec = fixture()
      const studio = open(spec)
      const fieldEl = studio.container.querySelector<HTMLElement>(
        '[data-drag-id="field:card-a:field-a"]',
      )!
      const menu = openContextMenu(fieldEl)
      studio.root.flush()
      const renderedMenu = studio.container.querySelector<HTMLElement>(
        '[data-visual-studio-move-menu="true"]',
      )!
      expect(renderedMenu ?? menu).not.toBeNull()
      expect(renderedMenu.querySelector('[role="separator"]')).not.toBeNull()
      const dupBtn = renderedMenu.querySelector<HTMLButtonElement>('[data-menu-action="duplicate"]')
      const delBtn = renderedMenu.querySelector<HTMLButtonElement>('[data-menu-action="delete"]')
      expect(dupBtn).not.toBeNull()
      expect(delBtn).not.toBeNull()

      dupBtn!.click()
      studio.root.flush()
      const afterDup = studio.onChange.mock.calls.at(-1)?.[0] as StackSpec
      const dupForm = afterDup.cards[0]!.blocks.find((b) => b.id === 'form-a')
      expect(dupForm?.kind === 'form' ? dupForm.fields.length : 0).toBe(3)
      expect(studio.container.querySelector('[data-visual-studio-move-menu="true"]')).toBeNull()

      // Right-click again and Delete -> removes field and shows Undo toast that restores it
      const fieldElAfterDup = studio.container.querySelector<HTMLElement>(
        '[data-drag-id="field:card-a:field-a"]',
      )!
      fieldElAfterDup.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
      )
      studio.root.flush()
      const menuForDelete = studio.container.querySelector<HTMLElement>(
        '[data-visual-studio-move-menu="true"]',
      )!
      menuForDelete.querySelector<HTMLButtonElement>('[data-menu-action="delete"]')!.click()
      studio.root.flush()
      const afterDel = studio.onChange.mock.calls.at(-1)?.[0] as StackSpec
      const delForm = afterDel.cards[0]!.blocks.find((b) => b.id === 'form-a')
      expect(delForm?.kind === 'form' ? delForm.fields.map((f) => f.id) : []).not.toContain(
        'field-a',
      )
      expect(studio.container.textContent).toContain('Removed field')
      const undoBtn = Array.from(studio.container.querySelectorAll('button')).find(
        (b) => (b.textContent ?? '').trim() === 'Undo',
      )
      expect(undoBtn).toBeDefined()
      undoBtn!.click()
      studio.root.flush()
      const afterUndo = studio.onChange.mock.calls.at(-1)?.[0] as StackSpec
      const undoForm = afterUndo.cards[0]!.blocks.find((b) => b.id === 'form-a')
      expect(undoForm?.kind === 'form' ? undoForm.fields.map((f) => f.id) : []).toContain('field-a')
    })

    it('opens Duplicate and Delete on right-click even when an item has zero move targets', () => {
      const spec = fixture()
      const formBlock = spec.cards[0]!.blocks.find((b) => b.id === 'form-a')!
      const singleFieldSpec: StackSpec = {
        ...spec,
        cards: [
          {
            ...spec.cards[0]!,
            blocks: [
              formBlock.kind === 'form'
                ? {
                    ...formBlock,
                    fields: [formBlock.fields[0]!],
                    actions: [{ id: 'btn-run', label: 'Run', variant: 'primary', actions: [] }],
                  }
                : formBlock,
            ],
          },
          ...spec.cards.slice(1),
        ],
      }
      const studio = open(singleFieldSpec)
      const soloField = studio.container.querySelector<HTMLElement>(
        '[data-drag-id="field:card-a:field-a"]',
      )!
      soloField.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
      studio.root.flush()
      const fieldMenu = studio.container.querySelector<HTMLElement>(
        '[data-visual-studio-move-menu="true"]',
      )!
      expect(fieldMenu).not.toBeNull()
      expect(fieldMenu.querySelector('[role="separator"]')).toBeNull()
      expect(fieldMenu.querySelector('[data-menu-action="duplicate"]')).not.toBeNull()
      expect(fieldMenu.querySelector('[data-menu-action="delete"]')).not.toBeNull()

      // Right-clicking an action button also offers Duplicate and Delete
      const actionBtnEl = studio.container.querySelector<HTMLElement>('[data-studio-context]')!
      expect(actionBtnEl).not.toBeNull()
      actionBtnEl.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
      studio.root.flush()
      const actionMenu = studio.container.querySelector<HTMLElement>(
        '[data-visual-studio-move-menu="true"]',
      )!
      expect(actionMenu.querySelector('[data-menu-action="duplicate"]')).not.toBeNull()
      actionMenu.querySelector<HTMLButtonElement>('[data-menu-action="delete"]')!.click()
      studio.root.flush()
      const afterActionDel = studio.onChange.mock.calls.at(-1)?.[0] as StackSpec
      const updatedForm = afterActionDel.cards[0]!.blocks[0]
      expect(updatedForm?.kind === 'form' ? updatedForm.actions : []).toHaveLength(0)
      expect(studio.container.textContent).toContain('Removed button')
    })

    it('offers Duplicate without Delete on cards and keeps Shift+F10 Move to... free of actions', () => {
      const spec = fixture()
      const studio = open(spec)
      const cardPill = studio.container.querySelector<HTMLElement>('[data-drag-id="card:card-a"]')!
      cardPill.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
      studio.root.flush()
      const cardMenu = studio.container.querySelector<HTMLElement>(
        '[data-visual-studio-move-menu="true"]',
      )!
      expect(cardMenu.querySelector('[data-menu-action="duplicate"]')).not.toBeNull()
      expect(cardMenu.querySelector('[data-menu-action="delete"]')).toBeNull()

      // Dismiss and open Move to... via Shift+F10 -> move candidates only
      window.dispatchEvent(keyEvent('Escape'))
      studio.root.flush()
      const fieldEl = studio.container.querySelector<HTMLElement>(
        '[data-drag-id="field:card-a:field-a"]',
      )!
      fieldEl.dispatchEvent(keyEvent('F10', { shiftKey: true }))
      studio.root.flush()
      const moveOnlyMenu = studio.container.querySelector<HTMLElement>(
        '[data-visual-studio-move-menu="true"]',
      )!
      expect(moveOnlyMenu).not.toBeNull()
      expect(moveOnlyMenu.querySelector('[data-menu-action="duplicate"]')).toBeNull()
      expect(moveOnlyMenu.querySelector('[data-menu-action="delete"]')).toBeNull()
    })

    it('supports keyboard activation of context menu actions and refuses stale actions', () => {
      const spec = fixture()
      const studio = open(spec)
      const fieldEl = studio.container.querySelector<HTMLElement>(
        '[data-drag-id="field:card-a:field-a"]',
      )!
      fieldEl.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
      studio.root.flush()
      // Move focus to last item (Delete) via End and activate via Enter
      window.dispatchEvent(keyEvent('End'))
      window.dispatchEvent(keyEvent('Enter'))
      studio.root.flush()
      const afterKeyDel = studio.onChange.mock.calls.at(-1)?.[0] as StackSpec
      const formAfterDel = afterKeyDel.cards[0]!.blocks.find((b) => b.id === 'form-a')
      expect(
        formAfterDel?.kind === 'form' ? formAfterDel.fields.map((f) => f.id) : [],
      ).not.toContain('field-a')

      // Stale context menu action is refused after external spec revision change
      const fieldB = studio.container.querySelector<HTMLElement>(
        '[data-drag-id="field:card-a:field-b"]',
      )!
      fieldB.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
      studio.root.flush()
      const callsBefore = studio.onChange.mock.calls.length
      studio.rerender({
        ...afterKeyDel,
        meta: { ...afterKeyDel.meta, title: 'Updated externally' },
      })
      const staleMenu = studio.container.querySelector<HTMLElement>(
        '[data-visual-studio-move-menu="true"]',
      )
      staleMenu?.querySelector<HTMLButtonElement>('[data-menu-action="delete"]')?.click()
      studio.root.flush()
      expect(studio.onChange.mock.calls.length).toBe(callsBefore)
    })
  })
})
