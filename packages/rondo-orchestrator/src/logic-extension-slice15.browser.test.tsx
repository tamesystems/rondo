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
import { prepareLexStackLandings } from './logic-extension-layout.ts'
import { createOfflineStudioClient } from './sample-studio.ts'
import type { StudioReadClient } from './studio-client.ts'
import { installRequestLedger } from './testing.ts'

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

function pointerEvent(type: string, clientX: number, clientY: number, button = 0): PointerEvent {
  return new PointerEvent(type, {
    clientX,
    clientY,
    button,
    buttons: type === 'pointerup' ? 0 : 1,
    pointerId: 1,
    pointerType: 'mouse',
    isPrimary: true,
    bubbles: true,
    cancelable: true,
  })
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 25))
}

function nextFrames(count = 3): Promise<void> {
  return new Promise((resolve) => {
    let remaining = count
    const tick = () => {
      remaining -= 1
      if (remaining <= 0) {
        resolve()
      } else {
        requestAnimationFrame(tick)
      }
    }
    requestAnimationFrame(tick)
  })
}

function waitPastClickSuppression(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 240))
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
  readonly studioClient?: StudioReadClient | undefined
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
      studioClient={handle.props.studioClient ?? createOfflineStudioClient()}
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
    document.body.style.margin = ''
  })

  function mount(options?: {
    readonly statements?: readonly Row[]
    readonly zoom?: number | undefined
    readonly onChange?: (next: LogicExtensionDoc) => void
    readonly studioClient?: StudioReadClient
  }): {
    readonly container: HTMLElement
    readonly root: ReturnType<typeof createRoot>
    readonly controller: LexController
    readonly onChange: ReturnType<typeof vi.fn<(next: LogicExtensionDoc) => void>>
    readonly doc: LogicExtensionDoc
  } {
    document.body.style.margin = '0'
    const zoom = options?.zoom ?? 1
    const initial = docOf(options?.statements ?? fixtureStatements())
    const controller: LexController = { getDoc: () => initial, setDoc: () => undefined }
    const onChange = vi.fn(options?.onChange ?? (() => undefined))
    const container = document.createElement('div')
    Object.assign(container.style, {
      position: 'absolute',
      left: '40px',
      top: '30px',
      width: '720px',
      transform: zoom === 1 ? '' : `scale(${zoom})`,
      transformOrigin: 'top left',
    })
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(
      <LexHost
        initial={initial}
        controller={controller}
        onChange={onChange}
        zoom={options?.zoom}
        studioClient={options?.studioClient}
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

  function serializeStatements(statements: readonly LogicExtensionStatement[]): string {
    return JSON.stringify(statements)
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

  function computeLandingClientPoint(
    container: HTMLElement,
    statements: readonly LogicExtensionStatement[],
    draggedId: string,
    targetCandidateId: string,
    zoom: number,
    gripX = 20,
    gripY = 12,
  ): { readonly x: number; readonly y: number } {
    const host = container.querySelector<HTMLElement>('[data-lex-host]')
    if (host === null) {
      throw new Error('Missing [data-lex-host]')
    }
    const hostRect = host.getBoundingClientRect()
    const rawCandidates = buildLexStatementDragCandidates(statements, draggedId)
    const landings = prepareLexStackLandings({
      hostEl: host,
      actionId: draggedId,
      statements,
      candidates: rawCandidates.map((candidate) => ({
        id: candidate.id,
        label: candidate.label,
        move: { id: candidate.id },
        state: () => candidate.state,
      })),
      grab: { x: gripX, y: gripY },
      zoom,
    })
    const landing = landings?.get(targetCandidateId)
    if (landing === undefined) {
      throw new Error(`Missing computed landing for ${targetCandidateId}`)
    }
    return {
      x: hostRect.left + landing.x * zoom,
      y: hostRect.top + landing.y * zoom,
    }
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
    const sourceRect = card(options.container, options.draggedId).getBoundingClientRect()
    const gripX = 20
    const gripY = 12
    const downX = sourceRect.left + gripX * zoom
    const downY = sourceRect.top + gripY * zoom
    const candidateId = candidateIdForState(
      options.statements,
      options.draggedId,
      options.targetStatements,
    )
    const dest = computeLandingClientPoint(
      options.container,
      options.statements,
      options.draggedId,
      candidateId,
      zoom,
      gripX,
      gripY,
    )
    grip(options.container, options.draggedId).dispatchEvent(
      pointerEvent('pointerdown', downX, downY),
    )
    window.dispatchEvent(pointerEvent('pointermove', dest.x, dest.y))
    options.root.flush()
    if (options.release !== false) {
      window.dispatchEvent(pointerEvent('pointerup', dest.x, dest.y))
    }
    return { candidateId, targetX: dest.x, targetY: dest.y }
  }

  it('computes stacked tree landings without DOM probes and enters empty and nested lanes', async () => {
    const statements = fixtureStatements()
    const mountA = mount({ statements })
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
    // Real CSS display:none makes all DOM rects 0x0 without mocking getBoundingClientRect.
    mountA.container.style.display = 'none'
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
      await nextFrames(2)
      ledger = installDragResourceLedger()
      const currentStatements = mountA.controller.getDoc().statements
      const sourceRect = card(mountA.container, 'line_1').getBoundingClientRect()
      const downX = sourceRect.left + 20
      const downY = sourceRect.top + 12
      const dest = computeLandingClientPoint(
        mountA.container,
        currentStatements,
        'line_1',
        'line_3:then:0',
        1,
      )
      grip(mountA.container, 'line_1').dispatchEvent(pointerEvent('pointerdown', downX, downY))
      expect(ledger.listenerCount('keydown')).toBe(1)
      if (ending === 'click') {
        window.dispatchEvent(pointerEvent('pointermove', downX + 2, downY))
        window.dispatchEvent(pointerEvent('pointerup', downX + 2, downY))
      } else {
        window.dispatchEvent(pointerEvent('pointermove', dest.x, dest.y))
        if (ending === 'drop') {
          window.dispatchEvent(pointerEvent('pointerup', dest.x, dest.y))
        } else if (ending === 'escape') {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        } else if (ending === 'pointercancel') {
          window.dispatchEvent(pointerEvent('pointercancel', dest.x, dest.y))
        } else {
          mountA.root.dispose()
          mountA.root.flush()
        }
      }
      await waitPastClickSuppression()
      await nextFrames(2)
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
    const initial = mountA.controller.getDoc()
    const candidate = buildLexStatementDragCandidates(initial.statements, 'line_1').find(
      (item) => item.id === 'line_3:then:0',
    )
    if (candidate === undefined) {
      throw new Error('Missing candidate')
    }
    const sourceRect = card(mountA.container, 'line_1').getBoundingClientRect()
    const downX = sourceRect.left + 20
    const downY = sourceRect.top + 12
    grip(mountA.container, 'line_1').dispatchEvent(pointerEvent('pointerdown', downX, downY))
    window.dispatchEvent(pointerEvent('pointermove', downX, downY + 10))
    window.dispatchEvent(pointerEvent('pointerup', downX, downY))
    await waitPastClickSuppression()
    mountA.root.flush()
    expect(mountA.onChange).not.toHaveBeenCalled()

    const dest = computeLandingClientPoint(
      mountA.container,
      initial.statements,
      'line_1',
      'line_3:then:0',
      1,
    )
    grip(mountA.container, 'line_1').dispatchEvent(pointerEvent('pointerdown', downX, downY))
    window.dispatchEvent(pointerEvent('pointermove', dest.x, dest.y))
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

  it('E8 sends no request while a statement is dragged, dropped or cancelled', async () => {
    const requests = installRequestLedger()
    try {
      const studioClient = requests.watch(createOfflineStudioClient())
      for (const ending of ['drop', 'escape'] as const) {
        const mounted = mount({
          statements: [assignment(1), ifStatement(3, [], []), table(2)],
          studioClient,
        })
        await nextFrames(2)
        requests.requests.length = 0
        const { statements } = mounted.controller.getDoc()
        const target = buildLexStatementDragCandidates(statements, 'line_1').find(
          (item) => item.id === 'line_3:then:0',
        )
        if (target === undefined) {
          throw new Error('Missing candidate')
        }
        const point = dragToTarget({
          container: mounted.container,
          root: mounted.root,
          statements,
          draggedId: 'line_1',
          targetStatements: target.state,
          release: false,
        })
        await nextFrames(2)
        if (ending === 'escape') {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        }
        window.dispatchEvent(pointerEvent('pointerup', point.targetX, point.targetY))
        await waitPastClickSuppression()
        mounted.root.flush()
        expect(mounted.onChange, ending).toHaveBeenCalledTimes(ending === 'drop' ? 1 : 0)
        expect(requests.requests, ending).toEqual([])
        mounted.root.dispose()
        roots.splice(roots.indexOf(mounted.root), 1)
      }
      // Failing control: the same client and fetch are recorded when something does call them.
      await studioClient.getSchedulerData()
      await expect(fetch('/jderest/v3/orchestrator')).rejects.toThrow('request ledger')
      expect(requests.requests).toEqual(['ais getSchedulerData', 'fetch /jderest/v3/orchestrator'])
    } finally {
      requests.restore()
    }
  })

  it('E9 drops the chosen target at 85% and 115% zoom with a failing control', async () => {
    const statements = [assignment(1), ifStatement(3, [], []), table(2)]
    for (const zoom of [0.85, 1.15]) {
      const mountA = mount({ statements, zoom })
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
