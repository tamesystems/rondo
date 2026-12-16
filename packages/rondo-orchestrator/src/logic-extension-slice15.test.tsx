// @vitest-environment happy-dom
import { createRoot, type Handle } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { requestRender } from '@tamesystems/rondo-ui'
import { installDragResourceLedger, type DragResourceLedger } from '@tamesystems/rondo-ui/testing'

import { LogicExtensionEditor } from './LogicExtensionEditor.tsx'
import {
  buildLexStatementDragCandidates,
  countLogicExtensionStatements,
  parseComponentDocument,
  serializeComponentDocument,
  type LogicExtensionDoc,
  type LogicExtensionStatement,
} from './core.ts'
import { createOfflineStudioClient } from './sample-studio.ts'

// happy-dom can't parse `@layer` rules Remix inserts for `css()`; styles aren't under test here.
// oxlint-disable-next-line typescript/unbound-method -- re-bound below with .call(this)
const insertRule = CSSStyleSheet.prototype.insertRule
CSSStyleSheet.prototype.insertRule = function (this: CSSStyleSheet, rule: string, index?: number) {
  try {
    return insertRule.call(this, rule, index)
  } catch {
    return 0
  }
}

const HOST_LEFT = 40
const HOST_TOP = 30
const ROOT_WIDTH = 600
const GAP = 6
const CARD_HEADER = 32
const CARD_VERTICAL = 18
const CARD_HORIZONTAL = 22
const CARD_BEFORE_BRANCH = CARD_VERTICAL / 2 + CARD_HEADER + GAP
const CARD_AFTER_BRANCH = CARD_VERTICAL / 2
const NESTED_TOP_PADDING = 4
const LANE_BEFORE_CONTENT = 35
const LANE_AFTER_CONTENT = 9
const LANE_HORIZONTAL = 18
const EMPTY_HEIGHT = 16
const IF_GAP = 8

type Row = Record<string, unknown>

function assignment(lineNumber: number): Row {
  return {
    type: 'assign',
    lineNumber,
    title: `Assign ${lineNumber}`,
    parameters: {
      target: { dict: `TARGET_${lineNumber}` },
      source: { value: `SOURCE_${lineNumber}` },
      vendorOption: `vendor-assign-${lineNumber}`,
    },
    vendorExtra: { lineNumber, kept: [1, null, 'text'] },
  }
}

function table(lineNumber: number): Row {
  return {
    type: 'tableIO',
    lineNumber,
    title: `Table ${lineNumber}`,
    parameters: {
      operation: 'fetchSingle',
      name: `F0${lineNumber}`,
      vendorOption: `vendor-table-${lineNumber}`,
      where: [{ column: 'K', object: { dict: 'Item' }, vendorWhere: true }],
      output: [{ column: 'V', object: { value: 'Status' } }],
    },
    vendorFlags: { table: true },
  }
}

function ifStatement(
  lineNumber: number,
  thenStatements: readonly Row[],
  elseStatements: readonly Row[],
): Row {
  return {
    type: 'if',
    lineNumber,
    title: `If ${lineNumber}`,
    parameters: {
      condition: { operation: '>' },
      if: { statements: thenStatements },
      else: { statements: elseStatements },
      vendorOption: `vendor-if-${lineNumber}`,
    },
    vendorIfExtra: { lineNumber },
  }
}

function whileStatement(lineNumber: number, bodyStatements: readonly Row[]): Row {
  return {
    type: 'while',
    lineNumber,
    title: `While ${lineNumber}`,
    parameters: {
      condition: { operation: '<' },
      statements: bodyStatements,
      vendorOption: `vendor-while-${lineNumber}`,
    },
    vendorWhileExtra: 'while-kept',
  }
}

function lexDefinition(statements: readonly Row[]): Row {
  return {
    structure: [{ dict: 'Item', type: 'String', ioType: 'IN' }],
    statements,
    opaque: [1, null, { kept: true }],
  }
}

function lexMeta(statements: readonly Row[]): Row {
  return {
    name: 'LEX_Slice15',
    shortDesc: 'Logic Extension slice 15',
    description: 'Logic Extension slice 15 fixture',
    vendorMeta: { keep: true },
    lexDefinition: JSON.stringify(lexDefinition(statements)),
  }
}

function docOf(statements: readonly Row[]): LogicExtensionDoc {
  const parsed = parseComponentDocument('logic_extension', lexMeta(statements), 'LEX_Slice15')
  if (parsed.kind !== 'logic_extension') {
    throw new Error('Expected logic extension')
  }
  return parsed
}

function fixtureStatements(): Row[] {
  return [
    assignment(1),
    ifStatement(3, [], []),
    whileStatement(4, [ifStatement(5, [assignment(14)], [])]),
    table(2),
  ]
}

interface Box {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

function listHeight(statements: readonly LogicExtensionStatement[], width: number): number {
  if (statements.length === 0) {
    return 0
  }
  return (
    statements.reduce((sum, stmt) => sum + cardHeight(stmt, width), 0) +
    (statements.length - 1) * GAP
  )
}

function laneHeight(statements: readonly LogicExtensionStatement[], width: number): number {
  return (
    LANE_BEFORE_CONTENT +
    (statements.length === 0 ? EMPTY_HEIGHT : listHeight(statements, width)) +
    LANE_AFTER_CONTENT
  )
}

function cardHeight(stmt: LogicExtensionStatement, width: number): number {
  if (stmt.kind === 'if_else') {
    const contentWidth = width - CARD_HORIZONTAL
    const columnWidth = (contentWidth - IF_GAP) / 2
    const thenH = laneHeight(stmt.thenStatements, columnWidth - LANE_HORIZONTAL)
    const elseH = laneHeight(stmt.elseStatements, columnWidth - LANE_HORIZONTAL)
    const nestedH = NESTED_TOP_PADDING + Math.max(thenH, elseH)
    return CARD_BEFORE_BRANCH + nestedH + CARD_AFTER_BRANCH
  }
  if (stmt.kind === 'while_loop') {
    const contentWidth = width - CARD_HORIZONTAL
    const bodyH = laneHeight(stmt.bodyStatements, contentWidth - LANE_HORIZONTAL)
    return CARD_BEFORE_BRANCH + bodyH + CARD_AFTER_BRANCH
  }
  return CARD_VERTICAL + CARD_HEADER
}

function layoutStatements(statements: readonly LogicExtensionStatement[]): Map<string, Box> {
  const boxes = new Map<string, Box>()
  const placeCardChildren = (stmt: LogicExtensionStatement, box: Box): void => {
    if (stmt.kind === 'if_else') {
      const contentLeft = box.left + CARD_HORIZONTAL / 2
      const nestedTop = box.top + CARD_BEFORE_BRANCH
      const nestedWidth = box.width - CARD_HORIZONTAL
      const columnWidth = (nestedWidth - IF_GAP) / 2
      placeList(
        stmt.thenStatements,
        nestedTop + NESTED_TOP_PADDING + LANE_BEFORE_CONTENT,
        contentLeft + LANE_HORIZONTAL / 2,
        columnWidth - LANE_HORIZONTAL,
      )
      placeList(
        stmt.elseStatements,
        nestedTop + NESTED_TOP_PADDING + LANE_BEFORE_CONTENT,
        contentLeft + columnWidth + IF_GAP + LANE_HORIZONTAL / 2,
        columnWidth - LANE_HORIZONTAL,
      )
    } else if (stmt.kind === 'while_loop') {
      const contentLeft = box.left + CARD_HORIZONTAL / 2
      const contentWidth = box.width - CARD_HORIZONTAL
      placeList(
        stmt.bodyStatements,
        box.top + CARD_BEFORE_BRANCH + LANE_BEFORE_CONTENT,
        contentLeft + LANE_HORIZONTAL / 2,
        contentWidth - LANE_HORIZONTAL,
      )
    }
  }
  const placeList = (
    list: readonly LogicExtensionStatement[],
    top: number,
    left: number,
    width: number,
  ): void => {
    let y = top
    for (const stmt of list) {
      const height = cardHeight(stmt, width)
      const box = { left, top: y, width, height }
      boxes.set(stmt.id, box)
      placeCardChildren(stmt, box)
      y += height + GAP
    }
  }
  placeList(statements, 0, 0, ROOT_WIDTH)
  return boxes
}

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

function directChildren(el: Element, attr: string): HTMLElement[] {
  return Array.from(el.children).filter(
    (child): child is HTMLElement => child instanceof HTMLElement && child.hasAttribute(attr),
  )
}

function directChild(el: Element, attr: string): HTMLElement | undefined {
  return directChildren(el, attr)[0]
}

function directContent(el: HTMLElement): HTMLElement | undefined {
  return directChild(el, 'data-lex-list') ?? directChild(el, 'data-lex-empty')
}

function contentHeight(contentEl: HTMLElement, width: number): number {
  if (contentEl.hasAttribute('data-lex-empty')) {
    return EMPTY_HEIGHT
  }
  const cards = directChildren(contentEl, 'data-drag-id')
  if (cards.length === 0) {
    return 0
  }
  const heights = cards.map((card) => domCardHeight(card, width))
  return heights.reduce((sum, height) => sum + height, 0) + (heights.length - 1) * GAP
}

function domLaneHeight(laneEl: HTMLElement, width: number): number {
  const content = directContent(laneEl)
  if (content === undefined) {
    return 0
  }
  return LANE_BEFORE_CONTENT + contentHeight(content, width - LANE_HORIZONTAL) + LANE_AFTER_CONTENT
}

function domCardHeight(cardEl: HTMLElement, width: number): number {
  const nested = directChild(cardEl, 'data-lex-nested')
  if (nested !== undefined) {
    const lanes = directChildren(nested, 'data-lex-lane')
    const columnWidth = (width - CARD_HORIZONTAL - IF_GAP) / 2
    const heights = lanes.map((lane) => domLaneHeight(lane, columnWidth))
    return CARD_BEFORE_BRANCH + NESTED_TOP_PADDING + Math.max(...heights) + CARD_AFTER_BRANCH
  }
  const lane = directChildren(cardEl, 'data-lex-lane').find((child) =>
    child.getAttribute('data-lex-lane')?.startsWith('body:'),
  )
  if (lane !== undefined) {
    return CARD_BEFORE_BRANCH + domLaneHeight(lane, width - CARD_HORIZONTAL) + CARD_AFTER_BRANCH
  }
  return CARD_VERTICAL + CARD_HEADER
}

function layoutDom(
  root: HTMLElement,
  originLeft: number,
  originTop: number,
  zoom: number,
): {
  readonly rects: Map<Element, DOMRect>
  readonly height: number
} {
  const rects = new Map<Element, DOMRect>()
  const scale = (local: Box): Box => ({
    left: originLeft + local.left * zoom,
    top: originTop + local.top * zoom,
    width: local.width * zoom,
    height: local.height * zoom,
  })
  const set = (el: Element, local: Box): void => {
    rects.set(
      el,
      makeRect(scale(local).left, scale(local).top, scale(local).width, scale(local).height),
    )
  }
  const placeList = (listEl: HTMLElement, top: number, left: number, width: number): number => {
    const cards = directChildren(listEl, 'data-drag-id')
    let y = top
    let height = 0
    for (const cardEl of cards) {
      const heightCard = domCardHeight(cardEl, width)
      const box = { left, top: y, width, height: heightCard }
      set(cardEl, box)
      placeCardChildren(cardEl, box)
      height = y + heightCard - top
      y += heightCard + GAP
    }
    const total = cards.length === 0 ? 0 : height
    set(listEl, { left, top, width, height: total })
    return total
  }
  const placeLane = (laneEl: HTMLElement, top: number, left: number, width: number): number => {
    const content = directContent(laneEl)
    if (content === undefined) {
      return 0
    }
    const contentTop = top + LANE_BEFORE_CONTENT
    const contentLeft = left + LANE_HORIZONTAL / 2
    const contentWidth = width - LANE_HORIZONTAL
    if (content.hasAttribute('data-lex-empty')) {
      set(content, {
        left: contentLeft,
        top: contentTop,
        width: contentWidth,
        height: EMPTY_HEIGHT,
      })
      const height = LANE_BEFORE_CONTENT + EMPTY_HEIGHT + LANE_AFTER_CONTENT
      set(laneEl, { left, top, width, height })
      return height
    }
    const inner = placeList(content, contentTop, contentLeft, contentWidth)
    const height = LANE_BEFORE_CONTENT + inner + LANE_AFTER_CONTENT
    set(laneEl, { left, top, width, height })
    return height
  }
  const placeCardChildren = (cardEl: HTMLElement, box: Box): void => {
    const nested = directChild(cardEl, 'data-lex-nested')
    if (nested !== undefined) {
      const contentLeft = box.left + CARD_HORIZONTAL / 2
      const nestedTop = box.top + CARD_BEFORE_BRANCH
      const nestedWidth = box.width - CARD_HORIZONTAL
      const columnWidth = (nestedWidth - IF_GAP) / 2
      const lanes = directChildren(nested, 'data-lex-lane')
      const thenLane = lanes.find((lane) => lane.getAttribute('data-lex-lane')?.startsWith('then:'))
      const elseLane = lanes.find((lane) => lane.getAttribute('data-lex-lane')?.startsWith('else:'))
      if (thenLane !== undefined) {
        placeLane(thenLane, nestedTop + NESTED_TOP_PADDING, contentLeft, columnWidth)
      }
      if (elseLane !== undefined) {
        placeLane(
          elseLane,
          nestedTop + NESTED_TOP_PADDING,
          contentLeft + columnWidth + IF_GAP,
          columnWidth,
        )
      }
      set(nested, {
        left: contentLeft,
        top: nestedTop,
        width: nestedWidth,
        height: box.top + box.height - nestedTop - CARD_AFTER_BRANCH,
      })
      return
    }
    const lane = directChildren(cardEl, 'data-lex-lane').find((child) =>
      child.getAttribute('data-lex-lane')?.startsWith('body:'),
    )
    if (lane !== undefined) {
      placeLane(
        lane,
        box.top + CARD_BEFORE_BRANCH,
        box.left + CARD_HORIZONTAL / 2,
        box.width - CARD_HORIZONTAL,
      )
    }
  }
  const rootList = root.querySelector<HTMLElement>('[data-lex-list="root"]')
  let height = 0
  if (rootList !== null) {
    height = placeList(rootList, 0, 0, ROOT_WIDTH)
  }
  return { rects, height }
}

function resolveLexLayoutRoot(
  element: HTMLElement,
  zoom: number,
): {
  readonly root: HTMLElement | undefined
  readonly originLeft: number
  readonly originTop: number
  readonly scale: number
} {
  if (element.matches('[data-lex-host]')) {
    return { root: element, originLeft: HOST_LEFT, originTop: HOST_TOP, scale: zoom }
  }
  if (element.getAttribute('aria-hidden') === 'true' && element.style.position === 'fixed') {
    return { root: element, originLeft: -10000, originTop: 0, scale: 1 }
  }
  const probe = element.closest<HTMLElement>('[aria-hidden="true"]')
  if (probe !== null) {
    return { root: probe, originLeft: -10000, originTop: 0, scale: 1 }
  }
  const host = element.closest<HTMLElement>('[data-lex-host]')
  return {
    root: host ?? undefined,
    originLeft: HOST_LEFT,
    originTop: HOST_TOP,
    scale: zoom,
  }
}

function installLexLayout(zoom = 1): void {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const { root, originLeft, originTop, scale } = resolveLexLayoutRoot(this, zoom)
    if (root === undefined) {
      return makeRect(0, 0, 0, 0)
    }
    const layout = layoutDom(root, originLeft, originTop, scale)
    if (this === root) {
      return makeRect(originLeft, originTop, ROOT_WIDTH * scale, layout.height * scale)
    }
    return layout.rects.get(this) ?? makeRect(0, 0, 0, 0)
  })
}

function pointerEvent(type: string, clientX: number, clientY: number, button = 0): PointerEvent {
  return new PointerEvent(type, { clientX, clientY, button, bubbles: true, cancelable: true })
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 25))
}

function waitPastClickSuppression(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 100))
}

function rawLexType(stmt: LogicExtensionStatement): string {
  if (stmt.kind === 'assignment') {
    return 'assign'
  }
  if (stmt.kind === 'if_else') {
    return 'if'
  }
  if (stmt.kind === 'while_loop') {
    return 'while'
  }
  return 'tableIO'
}

function lexDocFromStatements(statements: readonly LogicExtensionStatement[]): LogicExtensionDoc {
  const rawSnapshot = {
    name: 'LEX_Slice15',
    shortDesc: 'Logic Extension slice 15',
    description: 'Logic Extension slice 15 fixture',
    vendorMeta: { keep: true },
    lexDefinition: JSON.stringify({
      structure: [{ dict: 'Item', type: 'String', ioType: 'IN' }],
      statements: statements.map((stmt) => ({
        type: rawLexType(stmt),
        lineNumber: Number(stmt.id.replace(/^line_/, '')) || 1,
        title: stmt.label ?? stmt.id,
        parameters: {},
      })),
      opaque: [1, null, { kept: true }],
    }),
  }
  return {
    kind: 'logic_extension',
    name: 'LEX_Slice15',
    description: 'Logic Extension slice 15 fixture',
    parameters: [],
    statements,
    statementCount: countLogicExtensionStatements(statements),
    sourceFingerprint: 'mutated',
    rawSnapshot,
  }
}

interface LexController {
  getDoc(): LogicExtensionDoc
  setDoc(next: LogicExtensionDoc): void
}

interface LexHostProps {
  readonly initial: LogicExtensionDoc
  readonly controller: LexController
  readonly onChange: (next: LogicExtensionDoc) => void
  readonly zoom?: number | undefined
}

function LexHost(handle: Handle<LexHostProps>) {
  let doc = handle.props.initial
  let revision = 0
  const ticket = () => ({
    sessionId: 1,
    docLoadId: 1,
    family: 'logic_extension' as const,
    omwObjectName: 'LEX_Slice15',
    revision,
    baseFingerprint: 'fp',
  })
  handle.props.controller.getDoc = () => doc
  handle.props.controller.setDoc = (next: LogicExtensionDoc) => {
    doc = next
    revision += 1
    requestRender(handle)
  }
  return () => (
    <LogicExtensionEditor
      doc={doc}
      studioClient={createOfflineStudioClient()}
      onChange={(next) => {
        handle.props.onChange(next)
      }}
      captureEditTicket={ticket}
      isEditTicketCurrent={(current) =>
        current.revision === revision &&
        current.family === 'logic_extension' &&
        current.omwObjectName === 'LEX_Slice15'
      }
      commitEdit={(next, current) => {
        if (current.revision !== revision) {
          return 'rejected'
        }
        doc = next
        revision += 1
        handle.props.onChange(next)
        requestRender(handle)
        return 'applied'
      }}
      zoom={handle.props.zoom}
    />
  )
}

describe('R12 slice 15 Logic Extension', () => {
  const roots: { dispose(): void }[] = []
  let ledger: DragResourceLedger | undefined
  afterEach(() => {
    ledger?.restore()
    ledger = undefined
    for (const root of roots.splice(0)) {
      root.dispose()
    }
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  function mount(options?: {
    readonly statements?: readonly Row[]
    readonly zoom?: number | undefined
    readonly onChange?: (next: LogicExtensionDoc) => void
  }): {
    readonly container: HTMLElement
    readonly root: ReturnType<typeof createRoot>
    readonly controller: LexController
    readonly onChange: ReturnType<typeof vi.fn<(next: LogicExtensionDoc) => void>>
    readonly doc: LogicExtensionDoc
  } {
    const initial = docOf(options?.statements ?? fixtureStatements())
    const controller: LexController = { getDoc: () => initial, setDoc: () => undefined }
    const onChange = vi.fn(options?.onChange ?? (() => undefined))
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(
      <LexHost
        initial={initial}
        controller={controller}
        onChange={onChange}
        zoom={options?.zoom}
      />,
    )
    root.flush()
    return { container, root, controller, onChange, doc: initial }
  }

  function card(container: HTMLElement, id: string): HTMLElement {
    const el = container.querySelector<HTMLElement>(`[data-drag-id="${id}"]`)
    if (el === null) {
      throw new Error(`Missing card ${id}`)
    }
    return el
  }

  function grip(container: HTMLElement, id: string): HTMLElement {
    const el = card(container, id).querySelector<HTMLElement>('span[title^="Drag to reorder"]')
    if (el === null) {
      throw new Error(`Missing grip ${id}`)
    }
    return el
  }

  function actionsButton(container: HTMLElement, id: string): HTMLButtonElement {
    const button = Array.from(
      card(container, id).querySelectorAll<HTMLButtonElement>('button'),
    ).find(
      (candidate) =>
        candidate.getAttribute('aria-label')?.startsWith('Actions') === true ||
        candidate.textContent?.trim() === 'Actions',
    )
    if (button === undefined) {
      throw new Error(`Missing Actions for ${id}`)
    }
    return button
  }

  function menuItems(container: HTMLElement): HTMLButtonElement[] {
    return Array.from(container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
  }

  function candidateIdForState(
    statements: readonly LogicExtensionStatement[],
    draggedId: string,
    expected: readonly LogicExtensionStatement[],
  ): string {
    const match = buildLexStatementDragCandidates(statements, draggedId).find(
      (candidate) => serializeStatements(candidate.state) === serializeStatements(expected),
    )
    if (match === undefined) {
      throw new Error('Missing candidate for target state')
    }
    return match.id
  }

  function serializeStatements(statements: readonly LogicExtensionStatement[]): string {
    return JSON.stringify(statements)
  }

  function dragToTarget(options: {
    readonly container: HTMLElement
    readonly root: ReturnType<typeof createRoot>
    readonly statements: readonly LogicExtensionStatement[]
    readonly draggedId: string
    readonly targetStatements: readonly LogicExtensionStatement[]
    readonly zoom?: number
    readonly release?: boolean
  }): { readonly candidateId: string; readonly targetX: number; readonly targetY: number } {
    const zoom = options.zoom ?? 1
    const currentBoxes = layoutStatements(options.statements)
    const currentBox = currentBoxes.get(options.draggedId)
    if (currentBox === undefined) {
      throw new Error('Missing current box')
    }
    const gripX = 20
    const gripY = 12
    const downX = HOST_LEFT + (currentBox.left + gripX) * zoom
    const downY = HOST_TOP + (currentBox.top + gripY) * zoom
    grip(options.container, options.draggedId).dispatchEvent(
      pointerEvent('pointerdown', downX, downY),
    )
    const targetBoxes = layoutStatements(options.targetStatements)
    const targetBox = targetBoxes.get(options.draggedId)
    if (targetBox === undefined) {
      throw new Error('Missing target box')
    }
    const targetX = HOST_LEFT + (targetBox.left + gripX) * zoom
    const targetY = HOST_TOP + (targetBox.top + gripY) * zoom
    window.dispatchEvent(pointerEvent('pointermove', targetX, targetY))
    options.root.flush()
    const candidateId = candidateIdForState(
      options.statements,
      options.draggedId,
      options.targetStatements,
    )
    if (options.release !== false) {
      window.dispatchEvent(pointerEvent('pointerup', targetX, targetY))
    }
    return { candidateId, targetX, targetY }
  }

  it('computes stacked tree landings without DOM probes and enters empty and nested lanes', async () => {
    const statements = fixtureStatements()
    const mountA = mount({ statements })
    installLexLayout()
    const initial = mountA.controller.getDoc()
    const before = serializeComponentDocument(initial)
    const candidates = buildLexStatementDragCandidates(initial.statements, 'line_1')
    const intoThen = candidates.find((candidate) => candidate.id === 'line_3:then:0')
    expect(intoThen).toBeDefined()
    if (intoThen === undefined) {
      return
    }
    const appended: Node[] = []
    const originalAppend = document.body.append.bind(document.body)
    vi.spyOn(document.body, 'append').mockImplementation((...nodes: (Node | string)[]) => {
      for (const node of nodes) {
        if (node instanceof Node) {
          appended.push(node)
        }
      }
      return originalAppend(...nodes)
    })
    const drag = dragToTarget({
      container: mountA.container,
      root: mountA.root,
      statements: initial.statements,
      draggedId: 'line_1',
      targetStatements: intoThen.state,
      release: false,
    })
    expect(
      appended.some(
        (node) =>
          node instanceof HTMLElement &&
          node.getAttribute('aria-hidden') === 'true' &&
          node.style.left === '-10000px',
      ),
    ).toBe(false)
    window.dispatchEvent(pointerEvent('pointerup', drag.targetX, drag.targetY))
    await waitPastClickSuppression()
    mountA.root.flush()
    expect(mountA.onChange).toHaveBeenCalledTimes(1)
    const committed = mountA.onChange.mock.calls[0]?.[0]
    expect(committed?.statements).toEqual(intoThen.state)
    expect(serializeComponentDocument(initial)).toEqual(before)

    const elseMount = mount({ statements })
    installLexLayout()
    const elseCandidate = buildLexStatementDragCandidates(elseMount.doc.statements, 'line_1').find(
      (candidate) => candidate.id === 'line_3:else:0',
    )
    expect(elseCandidate).toBeDefined()
    if (elseCandidate === undefined) {
      return
    }
    const elseDrag = dragToTarget({
      container: elseMount.container,
      root: elseMount.root,
      statements: elseMount.doc.statements,
      draggedId: 'line_1',
      targetStatements: elseCandidate.state,
    })
    await waitPastClickSuppression()
    elseMount.root.flush()
    expect(elseMount.onChange).toHaveBeenCalledTimes(1)
    expect(elseMount.onChange.mock.calls[0]?.[0]?.statements).toEqual(elseCandidate.state)
    expect(elseDrag.candidateId).toBe('line_3:else:0')
    elseMount.root.dispose()
    roots.splice(roots.indexOf(elseMount.root), 1)
    await waitPastClickSuppression()

    const nestedMount = mount({ statements })
    installLexLayout()
    const nestedCandidate = buildLexStatementDragCandidates(
      nestedMount.doc.statements,
      'line_1',
    ).find((candidate) => candidate.id === 'line_5:then:0')
    expect(nestedCandidate).toBeDefined()
    if (nestedCandidate === undefined) {
      return
    }
    const nestedDrag = dragToTarget({
      container: nestedMount.container,
      root: nestedMount.root,
      statements: nestedMount.doc.statements,
      draggedId: 'line_1',
      targetStatements: nestedCandidate.state,
    })
    await waitPastClickSuppression()
    nestedMount.root.flush()
    expect(nestedMount.onChange).toHaveBeenCalledTimes(1)
    expect(nestedMount.onChange.mock.calls[0]?.[0]?.statements).toEqual(nestedCandidate.state)
    expect(nestedDrag.candidateId).toBe('line_5:then:0')
  })

  it('uses stacking arithmetic only and cancels without DOM sampling when geometry is unavailable', async () => {
    const statements = [assignment(1), ifStatement(3, [], []), table(2)]
    const mountA = mount({ statements })
    const appended: Node[] = []
    const originalAppend = document.body.append.bind(document.body)
    vi.spyOn(document.body, 'append').mockImplementation((...nodes: (Node | string)[]) => {
      for (const node of nodes) {
        if (node instanceof Node) {
          appended.push(node)
        }
      }
      return originalAppend(...nodes)
    })
    grip(mountA.container, 'line_1').dispatchEvent(pointerEvent('pointerdown', 50, 30))
    window.dispatchEvent(pointerEvent('pointermove', 90, 30))
    window.dispatchEvent(pointerEvent('pointerup', 90, 30))
    await waitPastClickSuppression()
    mountA.root.flush()
    expect(
      appended.some(
        (node) =>
          node instanceof HTMLElement &&
          node.getAttribute('aria-hidden') === 'true' &&
          node.style.left === '-10000px',
      ),
    ).toBe(false)
    expect(mountA.onChange).not.toHaveBeenCalled()
  })

  it('E1 commits the last shown candidate as an independent expected document', async () => {
    const statements = [assignment(1), ifStatement(3, [], []), table(2)]
    const mountA = mount({ statements })
    installLexLayout()
    const initial = mountA.controller.getDoc()
    const expectedWire = {
      ...lexMeta([ifStatement(3, [assignment(1)], []), table(2)]),
    }
    const candidate = buildLexStatementDragCandidates(initial.statements, 'line_1').find(
      (item) => item.id === 'line_3:then:0',
    )
    expect(candidate).toBeDefined()
    if (candidate === undefined) {
      return
    }
    const drag = dragToTarget({
      container: mountA.container,
      root: mountA.root,
      statements: initial.statements,
      draggedId: 'line_1',
      targetStatements: candidate.state,
      release: false,
    })
    const previewHasNested =
      card(mountA.container, 'line_3').querySelector('[data-drag-id="line_1"]') !== null
    expect(previewHasNested).toBe(true)
    window.dispatchEvent(pointerEvent('pointerup', drag.targetX, drag.targetY))
    await waitPastClickSuppression()
    mountA.root.flush()
    expect(mountA.onChange).toHaveBeenCalledTimes(1)
    const committed = mountA.onChange.mock.calls[0]?.[0]
    expect(committed).toBeDefined()
    if (committed === undefined) {
      return
    }
    expect(serializeComponentDocument(committed)).toEqual(expectedWire)
    expect(JSON.parse(String(serializeComponentDocument(committed)['lexDefinition']))).toEqual(
      JSON.parse(String(expectedWire['lexDefinition'])),
    )
    // Failing control: a changed stored field is rejected by the same deep equality oracle.
    const wrong = {
      ...expectedWire,
      lexDefinition: String(expectedWire['lexDefinition']).replace('Assign 1', 'Assign X'),
    }
    expect(serializeComponentDocument(committed)).not.toEqual(wrong)
  })

  it('E2 offers pointer, menu and keyboard the same command set excluding origin', async () => {
    const statements = [assignment(1), ifStatement(3, [], []), table(2)]
    const initial = docOf(statements)
    const candidates = buildLexStatementDragCandidates(initial.statements, 'line_1')
    const nonOrigin = candidates.filter((candidate) => candidate.state !== initial.statements)
    expect(nonOrigin.length).toBeGreaterThan(1)

    const menuMount = mount({ statements })
    actionsButton(menuMount.container, 'line_1').click()
    menuMount.root.flush()
    expect(menuItems(menuMount.container).map((item) => item.textContent?.trim())).toEqual(
      nonOrigin.map((candidate) => candidate.label),
    )
    menuMount.root.dispose()
    roots.splice(roots.indexOf(menuMount.root), 1)

    const targetCandidate = candidates.find((candidate) => candidate.id === 'line_3:then:0')
    expect(targetCandidate).toBeDefined()
    if (targetCandidate === undefined) {
      return
    }

    const pointerMount = mount({ statements })
    installLexLayout()
    const drag = dragToTarget({
      container: pointerMount.container,
      root: pointerMount.root,
      statements: pointerMount.controller.getDoc().statements,
      draggedId: 'line_1',
      targetStatements: targetCandidate.state,
    })
    await waitPastClickSuppression()
    pointerMount.root.flush()
    const pointerResult = pointerMount.onChange.mock.calls[0]?.[0]
    expect(pointerResult?.statements).toEqual(targetCandidate.state)
    pointerMount.root.dispose()
    roots.splice(roots.indexOf(pointerMount.root), 1)

    const menuMount2 = mount({ statements })
    actionsButton(menuMount2.container, 'line_1').click()
    menuMount2.root.flush()
    const item = menuItems(menuMount2.container).find(
      (menuItem) => menuItem.textContent?.trim() === targetCandidate.label,
    )
    expect(item).toBeDefined()
    item?.click()
    await flushMicrotasks()
    menuMount2.root.flush()
    const menuResult = menuMount2.onChange.mock.calls[0]?.[0]
    expect(menuResult?.statements).toEqual(targetCandidate.state)
    expect(drag.candidateId).toBe('line_3:then:0')
    menuMount2.root.dispose()
    roots.splice(roots.indexOf(menuMount2.root), 1)

    const keyboardMount = mount({ statements })
    const keyboardCard = card(keyboardMount.container, 'line_1')
    keyboardCard.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'ArrowDown',
        altKey: true,
        bubbles: true,
        cancelable: true,
      }),
    )
    await flushMicrotasks()
    keyboardMount.root.flush()
    expect(keyboardMount.onChange).toHaveBeenCalledTimes(1)
    const keyboardResult = keyboardMount.onChange.mock.calls[0]?.[0]
    const keyboardCandidate = candidates.find(
      (candidate) =>
        serializeStatements(candidate.state) ===
        serializeStatements(keyboardResult?.statements ?? []),
    )
    expect(keyboardCandidate).toBeDefined()
    expect(keyboardCandidate?.state === initial.statements).toBe(false)
    expect(nonOrigin.some((candidate) => candidate.label === keyboardCandidate?.label)).toBe(true)
  })

  it('E4 refuses stale pointer, menu and key edits', async () => {
    const statements = [assignment(1), ifStatement(3, [], []), table(2)]
    const changed = lexDocFromStatements(
      docOf(statements).statements.map((stmt) =>
        stmt.id === 'line_2' ? { ...stmt, id: 'line_2' } : stmt,
      ),
    )
    const pointerMount = mount({ statements })
    installLexLayout()
    const initial = pointerMount.controller.getDoc()
    const candidate = buildLexStatementDragCandidates(initial.statements, 'line_1').find(
      (item) => item.id === 'line_3:then:0',
    )
    if (candidate === undefined) {
      throw new Error('Missing candidate')
    }
    const drag = dragToTarget({
      container: pointerMount.container,
      root: pointerMount.root,
      statements: initial.statements,
      draggedId: 'line_1',
      targetStatements: candidate.state,
      release: false,
    })
    pointerMount.controller.setDoc({ ...changed, sourceFingerprint: 'changed' })
    pointerMount.root.flush()
    window.dispatchEvent(pointerEvent('pointerup', drag.targetX, drag.targetY))
    await waitPastClickSuppression()
    pointerMount.root.flush()
    expect(pointerMount.onChange).not.toHaveBeenCalled()
    expect(pointerMount.container.textContent).toContain('Move cancelled')
    pointerMount.root.dispose()
    roots.splice(roots.indexOf(pointerMount.root), 1)

    const menuMount = mount({ statements })
    actionsButton(menuMount.container, 'line_1').click()
    menuMount.root.flush()
    const itemLabel = candidate.label
    menuMount.controller.setDoc({ ...changed, sourceFingerprint: 'changed' })
    menuMount.root.flush()
    const item = menuItems(menuMount.container).find(
      (menuItem) => menuItem.textContent?.trim() === itemLabel,
    )
    expect(item).toBeDefined()
    item?.click()
    await flushMicrotasks()
    menuMount.root.flush()
    expect(menuMount.onChange).not.toHaveBeenCalled()
    expect(menuMount.container.textContent).toContain('Move cancelled')
    menuMount.root.dispose()
    roots.splice(roots.indexOf(menuMount.root), 1)

    const keyMount = mount({ statements })
    card(keyMount.container, 'line_1').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }),
    )
    keyMount.root.flush()
    keyMount.controller.setDoc({ ...changed, sourceFingerprint: 'changed' })
    keyMount.root.flush()
    const keyItem = menuItems(keyMount.container).find(
      (menuItem) => menuItem.textContent?.trim() === itemLabel,
    )
    expect(keyItem).toBeDefined()
    keyItem?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    )
    await flushMicrotasks()
    keyMount.root.flush()
    expect(keyMount.onChange).not.toHaveBeenCalled()
    expect(keyMount.container.textContent).toContain('Move cancelled')
  })

  it('E4 refuses a stale workbench ticket and commits with a current one', async () => {
    const statements = [assignment(1), ifStatement(3, [], []), table(2)]
    const candidate = buildLexStatementDragCandidates(docOf(statements).statements, 'line_1').find(
      (item) => item.id === 'line_3:then:0',
    )
    if (candidate === undefined) {
      throw new Error('Missing candidate')
    }
    let revision = 0
    const mountWithTicket = (commitEdit: ReturnType<typeof vi.fn>) => {
      const container = document.createElement('div')
      document.body.append(container)
      const root = createRoot(container)
      roots.push(root)
      const doc = docOf(statements)
      root.render(
        <LogicExtensionEditor
          doc={doc}
          studioClient={createOfflineStudioClient()}
          onChange={vi.fn()}
          captureEditTicket={() => ({
            sessionId: 1,
            docLoadId: 1,
            family: 'logic_extension',
            omwObjectName: 'LEX_Slice15',
            revision,
            baseFingerprint: 'fp',
          })}
          isEditTicketCurrent={(ticket) => ticket.revision === revision}
          commitEdit={commitEdit as never}
        />,
      )
      root.flush()
      return { container, root }
    }
    const staleCommit = vi.fn(() => 'applied' as const)
    const stale = mountWithTicket(staleCommit)
    actionsButton(stale.container, 'line_1').click()
    stale.root.flush()
    revision = 1
    const staleItem = menuItems(stale.container).find(
      (item) => item.textContent?.trim() === candidate.label,
    )
    staleItem?.click()
    await flushMicrotasks()
    stale.root.flush()
    expect(staleCommit).not.toHaveBeenCalled()
    expect(stale.container.textContent).toContain('Move cancelled')

    // Failing control: the same menu item commits when the ticket still matches.
    const freshCommit = vi.fn(() => 'applied' as const)
    const fresh = mountWithTicket(freshCommit)
    actionsButton(fresh.container, 'line_1').click()
    fresh.root.flush()
    const freshItem = menuItems(fresh.container).find(
      (item) => item.textContent?.trim() === candidate.label,
    )
    freshItem?.click()
    await flushMicrotasks()
    fresh.root.flush()
    expect(freshCommit).toHaveBeenCalledTimes(1)
  })

  it('E5 leaves the listener, timer, frame and probe ledger clean after every ending', async () => {
    const statements = [assignment(1), ifStatement(3, [], []), table(2)]
    const endings: readonly ('drop' | 'escape' | 'pointercancel' | 'click' | 'unmount')[] = [
      'drop',
      'escape',
      'pointercancel',
      'click',
      'unmount',
    ]
    for (const ending of endings) {
      const mountA = mount({ statements })
      installLexLayout()
      ledger = installDragResourceLedger()
      const candidate = buildLexStatementDragCandidates(
        mountA.controller.getDoc().statements,
        'line_1',
      ).find((item) => item.id === 'line_3:then:0')
      if (candidate === undefined) {
        throw new Error('Missing candidate')
      }
      const boxes = layoutStatements(mountA.controller.getDoc().statements)
      const box = boxes.get('line_1')
      if (box === undefined) {
        throw new Error('Missing box')
      }
      grip(mountA.container, 'line_1').dispatchEvent(
        pointerEvent('pointerdown', HOST_LEFT + box.left + 20, HOST_TOP + box.top + 12),
      )
      expect(ledger.listenerCount('keydown')).toBe(1)
      if (ending === 'click') {
        window.dispatchEvent(
          pointerEvent('pointermove', HOST_LEFT + box.left + 22, HOST_TOP + box.top + 12),
        )
        window.dispatchEvent(
          pointerEvent('pointerup', HOST_LEFT + box.left + 22, HOST_TOP + box.top + 12),
        )
      } else {
        const target = layoutStatements(candidate.state).get('line_1')
        if (target === undefined) {
          throw new Error('Missing target')
        }
        const x = HOST_LEFT + target.left + 20
        const y = HOST_TOP + target.top + 12
        window.dispatchEvent(pointerEvent('pointermove', x, y))
        if (ending === 'drop') {
          window.dispatchEvent(pointerEvent('pointerup', x, y))
        } else if (ending === 'escape') {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        } else if (ending === 'pointercancel') {
          window.dispatchEvent(pointerEvent('pointercancel', x, y))
        } else {
          mountA.root.dispose()
          mountA.root.flush()
        }
      }
      await flushMicrotasks()
      if (ending === 'drop' || ending === 'click') {
        await waitPastClickSuppression()
      }
      mountA.root.flush()
      expect(ledger.listeners, ending).toEqual([])
      expect(ledger.pendingTimeouts, ending).toBe(0)
      expect(ledger.pendingFrames, ending).toBe(0)
      expect(ledger.pendingProbes, ending).toBe(0)
      expect(document.querySelector('[data-drag-floating="true"]'), ending).toBeNull()
      ledger.restore()
      ledger = undefined
      if (ending !== 'unmount') {
        mountA.root.dispose()
      }
      roots.splice(roots.indexOf(mountA.root), 1)
    }
    // Failing control: the ledger detects leaked listeners, timers and probes.
    ledger = installDragResourceLedger()
    const leaked = () => undefined
    window.addEventListener('keydown', leaked)
    const probe = document.createElement('div')
    probe.setAttribute('data-drag-probe', 'true')
    document.body.append(probe)
    const timer = setTimeout(() => undefined, 1000)
    expect(ledger.listenerCount('keydown')).toBe(1)
    expect(ledger.pendingTimeouts).toBe(1)
    expect(ledger.pendingProbes).toBe(1)
    window.removeEventListener('keydown', leaked)
    clearTimeout(timer)
    probe.remove()
    expect(ledger.listeners).toEqual([])
    expect(ledger.pendingTimeouts).toBe(0)
    expect(ledger.pendingProbes).toBe(0)
  })

  it('E6 records at most one command and zero for origin, no-op or cancel', async () => {
    const statements = [assignment(1), ifStatement(3, [], []), table(2)]
    const mountA = mount({ statements })
    installLexLayout()
    const initial = mountA.controller.getDoc()
    const candidate = buildLexStatementDragCandidates(initial.statements, 'line_1').find(
      (item) => item.id === 'line_3:then:0',
    )
    if (candidate === undefined) {
      throw new Error('Missing candidate')
    }
    const boxes = layoutStatements(initial.statements)
    const box = boxes.get('line_1')
    if (box === undefined) {
      throw new Error('Missing box')
    }
    grip(mountA.container, 'line_1').dispatchEvent(
      pointerEvent('pointerdown', HOST_LEFT + box.left + 20, HOST_TOP + box.top + 12),
    )
    window.dispatchEvent(
      pointerEvent('pointermove', HOST_LEFT + box.left + 20, HOST_TOP + box.top + 22),
    )
    window.dispatchEvent(
      pointerEvent('pointerup', HOST_LEFT + box.left + 20, HOST_TOP + box.top + 12),
    )
    await waitPastClickSuppression()
    mountA.root.flush()
    expect(mountA.onChange).not.toHaveBeenCalled()

    grip(mountA.container, 'line_1').dispatchEvent(
      pointerEvent('pointerdown', HOST_LEFT + box.left + 20, HOST_TOP + box.top + 12),
    )
    const target = layoutStatements(candidate.state).get('line_1')
    if (target === undefined) {
      throw new Error('Missing target')
    }
    const x = HOST_LEFT + target.left + 20
    const y = HOST_TOP + target.top + 12
    window.dispatchEvent(pointerEvent('pointermove', x, y))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushMicrotasks()
    mountA.root.flush()
    expect(mountA.onChange).not.toHaveBeenCalled()

    actionsButton(mountA.container, 'line_1').click()
    mountA.root.flush()
    const item = menuItems(mountA.container).find(
      (menuItem) => menuItem.textContent?.trim() === candidate.label,
    )
    item?.click()
    await flushMicrotasks()
    mountA.root.flush()
    expect(mountA.onChange).toHaveBeenCalledTimes(1)
    mountA.root.dispose()
    roots.splice(roots.indexOf(mountA.root), 1)

    const keyMount = mount({ statements })
    actionsButton(keyMount.container, 'line_1').click()
    keyMount.root.flush()
    const keyItem = menuItems(keyMount.container).find(
      (menuItem) => menuItem.textContent?.trim() === candidate.label,
    )
    keyItem?.dispatchEvent(
      new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }),
    )
    await flushMicrotasks()
    keyMount.root.flush()
    expect(keyMount.onChange).toHaveBeenCalledTimes(1)
    keyMount.root.dispose()
    roots.splice(roots.indexOf(keyMount.root), 1)

    const enterMount = mount({ statements })
    actionsButton(enterMount.container, 'line_1').click()
    enterMount.root.flush()
    const enterItem = menuItems(enterMount.container).find(
      (menuItem) => menuItem.textContent?.trim() === candidate.label,
    )
    enterItem?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    )
    await flushMicrotasks()
    enterMount.root.flush()
    expect(enterMount.onChange).toHaveBeenCalledTimes(1)
    enterMount.root.dispose()
    roots.splice(roots.indexOf(enterMount.root), 1)

    const edgeMount = mount({ statements })
    card(edgeMount.container, 'line_1').dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'ArrowUp',
        altKey: true,
        bubbles: true,
        cancelable: true,
      }),
    )
    edgeMount.root.flush()
    expect(edgeMount.onChange).not.toHaveBeenCalled()
  })

  it('E9 drops the chosen target at 85% and 115% zoom with a failing control', async () => {
    const statements = [assignment(1), ifStatement(3, [], []), table(2)]
    for (const zoom of [0.85, 1.15]) {
      const mountA = mount({ statements, zoom })
      installLexLayout(zoom)
      const initial = mountA.controller.getDoc()
      const candidate = buildLexStatementDragCandidates(initial.statements, 'line_1').find(
        (item) => item.id === 'line_3:then:0',
      )
      if (candidate === undefined) {
        throw new Error('Missing candidate')
      }
      dragToTarget({
        container: mountA.container,
        root: mountA.root,
        statements: initial.statements,
        draggedId: 'line_1',
        targetStatements: candidate.state,
        zoom,
      })
      await waitPastClickSuppression()
      mountA.root.flush()
      expect(mountA.onChange, `zoom ${zoom}`).toHaveBeenCalledTimes(1)
      expect(mountA.onChange.mock.calls[0]?.[0]?.statements).toEqual(candidate.state)
      mountA.root.dispose()
      roots.splice(roots.indexOf(mountA.root), 1)
      await waitPastClickSuppression()
    }
    // Failing control: an independently changed expected document is rejected.
    const controlMount = mount({ statements, zoom: 0.85 })
    installLexLayout(0.85)
    const candidate = buildLexStatementDragCandidates(
      controlMount.controller.getDoc().statements,
      'line_1',
    ).find((item) => item.id === 'line_3:then:0')
    if (candidate === undefined) {
      throw new Error('Missing candidate')
    }
    dragToTarget({
      container: controlMount.container,
      root: controlMount.root,
      statements: controlMount.controller.getDoc().statements,
      draggedId: 'line_1',
      targetStatements: candidate.state,
      zoom: 0.85,
    })
    await waitPastClickSuppression()
    controlMount.root.flush()
    const committed = controlMount.onChange.mock.calls[0]?.[0]
    const wrongStatements = candidate.state.map((stmt) => ({ ...stmt }))
    expect(committed?.statements).not.toEqual(
      wrongStatements.map((stmt, index) => (index === 0 ? { ...stmt, id: 'wrong' } : stmt)),
    )
  })
})
