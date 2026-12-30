import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { FlowCanvas } from './FlowCanvas.tsx'
import {
  analyzeOrchestrationGraph,
  applyCanvasCommand,
  buildFlowTree,
  currentWireSnapshot,
  declareMoves,
  openWorkbenchDoc,
  viewOrchestrationDraft,
  type CanvasCommand,
  type OrchestrationWorkbenchDoc,
  type Slot,
  type StudioSingleUdoResponse,
  type WorkbenchAsyncTicket,
} from './core.ts'

const CONTEXT = { sessionId: 1, docLoadId: 1 }

function nextFrames(count = 2): Promise<void> {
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

function pointerEvent(type: string, clientX: number, clientY: number, button = 0): PointerEvent {
  return new PointerEvent(type, { clientX, clientY, button, bubbles: true, cancelable: true })
}

function makeSingle(
  name: string,
  steps: readonly Record<string, unknown>[],
): StudioSingleUdoResponse {
  return {
    omwObjectName: name,
    name,
    description: `${name} description`,
    udoType: 'ORCH',
    productCode: '41',
    lifecycle: 'personal',
    metaData: {
      name,
      shortName: name,
      description: `${name} description`,
      productCode: '41',
      orchestrationSteps: steps,
    },
    rawEnvelope: {},
  }
}

function openDragDoc(steps: readonly Record<string, unknown>[]): OrchestrationWorkbenchDoc {
  const opened = openWorkbenchDoc({
    family: 'orchestration',
    single: makeSingle('ORCH_DragCases', steps),
  })
  if (opened.family !== 'orchestration') {
    throw new Error('Expected orchestration workbench doc')
  }
  return opened
}

function ticketFor(doc: OrchestrationWorkbenchDoc): WorkbenchAsyncTicket {
  return {
    sessionId: CONTEXT.sessionId,
    docLoadId: CONTEXT.docLoadId,
    family: 'orchestration',
    omwObjectName: doc.server.omwObjectName,
    revision: doc.revision,
    baseFingerprint: doc.baseFingerprint,
  }
}

const roots: ReturnType<typeof createRoot>[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    root.dispose()
  }
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

/** Step ids in document order, the order of the step index keys. */
function stepOrder(steps: readonly Record<string, unknown>[]): readonly unknown[] {
  return steps.flatMap((step) => [
    step['id'],
    ...stepOrder((step['trueActions'] as readonly Record<string, unknown>[] | undefined) ?? []),
    ...stepOrder((step['falseActions'] as readonly Record<string, unknown>[] | undefined) ?? []),
  ])
}

interface MountedFlow {
  readonly container: HTMLElement
  readonly root: ReturnType<typeof createRoot>
  readonly commands: CanvasCommand[]
  readonly doc: OrchestrationWorkbenchDoc
  readonly ticket: WorkbenchAsyncTicket
}

function zoomReadout(container: HTMLElement): string | undefined {
  return container
    .querySelector('[aria-label="Flow canvas zoom"] [aria-pressed="true"]')
    ?.textContent?.trim()
}

function zoomStepper(container: HTMLElement, direction: 'out' | 'in'): HTMLButtonElement {
  const buttons = container.querySelectorAll<HTMLButtonElement>(
    '[aria-label="Flow canvas zoom"] button',
  )
  const button = buttons[direction === 'out' ? 0 : buttons.length - 1]
  if (button === undefined) {
    throw new Error(`Missing zoom ${direction} button`)
  }
  return button
}

interface MountOptions {
  readonly width?: number
  readonly height?: number
  /** Makes the container scroll up and down, as the Studio centre pane does. */
  readonly pane?: boolean
  readonly selectedStepId?: string
}

async function mountFlow(
  steps: readonly Record<string, unknown>[],
  zoom = 100,
  options: MountOptions = {},
): Promise<MountedFlow> {
  const doc = openDragDoc(steps)
  const draft = viewOrchestrationDraft(doc)
  const ticket = ticketFor(doc)
  const commands: CanvasCommand[] = []
  const container = document.createElement('div')
  Object.assign(container.style, {
    width: `${options.width ?? 900}px`,
    height: `${options.height ?? 760}px`,
    boxSizing: 'border-box',
    ...(options.pane === true ? { overflowY: 'auto', scrollbarGutter: 'stable' } : {}),
  })
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  const selectedKey = doc.stepIndex.keys[stepOrder(steps).indexOf(options.selectedStepId ?? '')]
  root.render(
    <FlowCanvas
      doc={draft}
      analysis={analyzeOrchestrationGraph(draft)}
      selection={selectedKey === undefined ? { kind: 'none' } : { kind: 'step', key: selectedKey }}
      stepIndex={doc.stepIndex}
      captureDocumentTicket={() => ticket}
      dispatch={(command) => commands.push(command)}
    />,
  )
  root.flush()
  await nextFrames(2)
  for (let step = 0; step < 6 && zoomReadout(container) !== `${zoom}%`; step += 1) {
    zoomStepper(container, zoom < 100 ? 'out' : 'in').click()
    root.flush()
    await nextFrames(2)
  }
  expect(zoomReadout(container)).toBe(`${zoom}%`)
  return { container, root, commands, doc, ticket }
}

function centerOf(el: HTMLElement): { readonly x: number; readonly y: number } {
  const rect = el.getBoundingClientRect()
  expect(rect.width).toBeGreaterThan(0)
  expect(rect.height).toBeGreaterThan(0)
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
}

function gripOf(el: HTMLElement): { readonly x: number; readonly y: number } {
  const rect = el.getBoundingClientRect()
  return { x: rect.left + rect.width * 0.1, y: rect.top + rect.height * 0.2 }
}

function stepIdsIn(container: HTMLElement): readonly string[] {
  return [...container.querySelectorAll<HTMLElement>('[data-step-id]')].map(
    (el) => el.getAttribute('data-step-id') ?? '',
  )
}

function applyRecordedMove(flow: MountedFlow, command: CanvasCommand | undefined) {
  expect(command).toBeDefined()
  if (command === undefined) {
    throw new Error('Expected recorded move command')
  }
  expect(command.ticket).toEqual(flow.ticket)
  const result = applyCanvasCommand(flow.doc, command, CONTEXT)
  expect(result.kind).toBe('applied')
  if (result.kind !== 'applied') {
    throw new Error('Expected applied move command')
  }
  return result.doc
}

async function verifyZoomDragCommit(percent: 40 | 85 | 115 | 150): Promise<void> {
  const steps = [
    { id: 'step-a', name: 'Step A', type: 'Notification' },
    { id: 'step-b', name: 'Step B', type: 'Notification' },
  ]
  const flow = await mountFlow(steps, percent)
  const cardA = flow.container.querySelector<HTMLElement>('[data-step-id="step-a"]')!
  const cardB = flow.container.querySelector<HTMLElement>('[data-step-id="step-b"]')!
  expect(cardA).not.toBeNull()
  expect(cardB).not.toBeNull()

  expect(cardA.getBoundingClientRect().width / cardA.offsetWidth).toBeCloseTo(percent / 100, 2)
  // Grip near the card's top left corner, so a probe that ignores the zoom misses the target.
  const origin = gripOf(cardA)
  const target = gripOf(cardB)
  cardA.dispatchEvent(pointerEvent('pointerdown', origin.x, origin.y))
  window.dispatchEvent(pointerEvent('pointermove', target.x, target.y))
  window.dispatchEvent(pointerEvent('pointerup', target.x, target.y))
  flow.root.flush()
  await Promise.resolve()

  expect(flow.commands).toHaveLength(1)
  const keyA = flow.doc.stepIndex.keys[0]
  expect(flow.commands[0]?.action).toEqual({
    kind: 'move',
    key: keyA,
    to: { lane: { kind: 'root' }, before: null },
  })
  const committed = applyRecordedMove(flow, flow.commands[0])
  expect(viewOrchestrationDraft(committed).steps.map((step) => step.id)).toEqual([
    'step-b',
    'step-a',
  ])
}

describe('M10 E9 Flow canvas drag at 85% and 115% zoom', () => {
  it('commits the target chosen at the grabbed point at 85% zoom', async () => {
    await verifyZoomDragCommit(85)
  })

  it('commits the target chosen at the grabbed point at 115% zoom', async () => {
    await verifyZoomDragCommit(115)
  })
})

describe('M10 E9 Flow canvas continuous 40% to 150% zoom', () => {
  const RULE_STEPS = [
    {
      id: 'rule',
      name: 'Rule',
      type: 'Rule',
      trueActions: [{ id: 'step-t', name: 'Step T', type: 'Notification' }],
      falseActions: [{ id: 'step-f', name: 'Step F', type: 'Notification' }],
    },
  ]
  const LONG_STEPS = Array.from({ length: 14 }, (_, index) => ({
    id: `step-${index}`,
    name: `Step ${index}`,
    type: 'Notification',
  }))
  const part = (flow: MountedFlow, selector: string) =>
    flow.container.querySelector<HTMLElement>(selector)!
  const settle = async (flow: MountedFlow) => {
    flow.root.flush()
    await nextFrames(3)
    flow.root.flush()
  }
  const wheel = (target: HTMLElement, init: WheelEventInit) => {
    const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init })
    target.dispatchEvent(event)
    return event
  }
  const press = (target: HTMLElement, key: string, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
    target.dispatchEvent(event)
    return event
  }

  it.each([40, 150] as const)(
    'commits the target chosen at the grabbed point at %i percent zoom',
    async (percent) => {
      await verifyZoomDragCommit(percent)
    },
  )

  it.each([40, 85, 115, 150] as const)(
    'drops into another branch from a scrolled stage at %i percent zoom',
    async (percent) => {
      const flow = await mountFlow(RULE_STEPS, percent, { width: 620 })
      const stage = part(flow, '[data-flow-stage-scroll]')
      const [first, last] = [
        part(flow, '[data-step-id="rule"]'),
        part(flow, '[data-step-id="step-f"]'),
      ]
      // Every card can be scrolled to: nothing hangs off the left edge.
      const box = stage.getBoundingClientRect()
      stage.scrollLeft = 0
      expect(first.getBoundingClientRect().left).toBeGreaterThanOrEqual(box.left)
      stage.scrollLeft = stage.scrollWidth
      expect(stage.scrollLeft > 0).toBe(percent > 100)
      expect(last.getBoundingClientRect().right).toBeLessThanOrEqual(box.right)
      await nextFrames(2)

      const card = part(flow, '[data-step-id="step-t"]')
      const [origin, target] = [gripOf(card), gripOf(last)]
      card.dispatchEvent(pointerEvent('pointerdown', origin.x, origin.y))
      window.dispatchEvent(pointerEvent('pointermove', target.x, target.y))
      window.dispatchEvent(pointerEvent('pointerup', target.x, target.y))
      flow.root.flush()
      const [ruleKey, keyT, keyF] = flow.doc.stepIndex.keys
      expect(flow.commands.map((command) => command.action)).toEqual([
        {
          kind: 'move',
          key: keyT,
          to: { lane: { kind: 'branch', parent: ruleKey, arm: 'false' }, before: keyF },
        },
      ])
    },
  )

  it('steps between 40% and 150% from the toolbar and stops at both ends', async () => {
    const flow = await mountFlow(RULE_STEPS)
    for (const [direction, levels] of [
      ['out', ['85%', '70%', '55%', '40%']],
      ['in', ['55%', '70%', '85%', '100%', '115%', '130%', '145%', '150%']],
    ] as const) {
      for (const level of levels) {
        expect(zoomStepper(flow.container, direction).disabled).toBe(false)
        zoomStepper(flow.container, direction).click()
        await settle(flow)
        expect(zoomReadout(flow.container)).toBe(level)
      }
      expect(zoomStepper(flow.container, direction).disabled).toBe(true)
    }
  })

  it('steps from the keyboard, resets on 0, and leaves browser zoom and the insert key alone', async () => {
    const flow = await mountFlow(RULE_STEPS)
    const card = part(flow, '[data-step-id="rule"]')
    const toolbar = zoomStepper(flow.container, 'in')
    for (const [target, key, level] of [
      [card, '-', '85%'],
      [card, '-', '70%'],
      [card, '=', '85%'],
      [toolbar, '+', '100%'],
      [toolbar, '+', '115%'],
      [card, '0', '100%'],
    ] as const) {
      expect(press(target, key).defaultPrevented, key).toBe(true)
      await settle(flow)
      expect(zoomReadout(flow.container), key).toBe(level)
    }
    // On a focused step + adds a step (UX spec 2.5), so it does not zoom there.
    press(card, '+')
    for (const key of ['-', '+', '=', '0']) {
      for (const modifier of [{ ctrlKey: true }, { metaKey: true }]) {
        expect(press(toolbar, key, modifier).defaultPrevented, key).toBe(false)
      }
    }
    await settle(flow)
    expect(zoomReadout(flow.container)).toBe('100%')
  })

  it('zooms with Alt and the wheel around the pointer, inside 40% to 150%', async () => {
    const flow = await mountFlow(LONG_STEPS, 100, { width: 620, height: 420, pane: true })
    flow.container.scrollTop = 300
    await nextFrames(2)
    const card = part(flow, '[data-step-id="step-6"]')
    const before = card.getBoundingClientRect()
    const pointer = { clientX: before.left + 300, clientY: before.top + 20 }
    expect(wheel(card, { ...pointer, deltaY: -100, altKey: true }).defaultPrevented).toBe(true)
    await settle(flow)
    expect(zoomReadout(flow.container)).toBe('110%')
    const after = card.getBoundingClientRect()
    expect(Math.abs(after.left + 300 * 1.1 - pointer.clientX)).toBeLessThanOrEqual(1)
    expect(Math.abs(after.top + 20 * 1.1 - pointer.clientY)).toBeLessThanOrEqual(1)
    // A slow trackpad still moves: the smallest scroll is one percent.
    wheel(card, { ...pointer, deltaY: 1, altKey: true })
    await settle(flow)
    expect(zoomReadout(flow.container)).toBe('109%')

    for (const modifiers of [
      {},
      { ctrlKey: true, altKey: true },
      { metaKey: true, altKey: true },
    ]) {
      expect(wheel(card, { ...pointer, deltaY: -100, ...modifiers }).defaultPrevented).toBe(false)
    }
    await settle(flow)
    expect(zoomReadout(flow.container)).toBe('109%')
    for (const [deltaY, limit] of [
      [-9000, '150%'],
      [9000, '40%'],
    ] as const) {
      wheel(card, { ...pointer, deltaY, altKey: true })
      await settle(flow)
      expect(zoomReadout(flow.container)).toBe(limit)
    }
  })

  it('cancels the drag when the zoom changes under it', async () => {
    const flow = await mountFlow(RULE_STEPS)
    const card = part(flow, '[data-step-id="step-t"]')
    const [origin, target] = [gripOf(card), gripOf(part(flow, '[data-step-id="step-f"]'))]
    card.dispatchEvent(pointerEvent('pointerdown', origin.x, origin.y))
    window.dispatchEvent(pointerEvent('pointermove', target.x, target.y))
    expect(document.querySelector('[data-drag-floating="true"]')).not.toBeNull()
    wheel(card, { clientX: target.x, clientY: target.y, deltaY: 100, altKey: true })
    await settle(flow)
    window.dispatchEvent(pointerEvent('pointerup', target.x, target.y))
    await settle(flow)
    expect(zoomReadout(flow.container)).toBe('90%')
    expect(flow.commands).toEqual([])
    expect(document.querySelector('[data-drag-floating="true"]')).toBeNull()
  })

  it('fits the flow to the canvas width and the selected step to the visible pane', async () => {
    const wide = [
      { ...RULE_STEPS[0], id: 'outer', trueActions: RULE_STEPS, falseActions: RULE_STEPS },
    ]
    const nested = wide.map((step) => ({
      ...step,
      falseActions: [
        {
          id: 'inner',
          name: 'Inner',
          type: 'Rule',
          trueActions: [{ id: 'target', name: 'Target', type: 'Notification' }],
          falseActions: [{ id: 'other', name: 'Other', type: 'Notification' }],
        },
      ],
    }))
    const flow = await mountFlow([...nested, ...LONG_STEPS], 150, {
      width: 620,
      height: 420,
      pane: true,
      selectedStepId: 'target',
    })
    const button = (text: string) =>
      [...flow.container.querySelectorAll('button')].find(
        (item) => (item.getAttribute('aria-label') ?? item.textContent) === text,
      )!
    const stage = part(flow, '[data-flow-stage-scroll]')
    expect(stage.scrollWidth).toBeGreaterThan(stage.clientWidth)
    button('Fit').click()
    await settle(flow)
    expect(stage.scrollWidth).toBe(stage.clientWidth)
    const fitted = Number.parseInt(zoomReadout(flow.container) ?? '', 10)
    expect(fitted).toBeGreaterThanOrEqual(40)
    expect(fitted).toBeLessThan(100)

    button('Fit selection').click()
    await settle(flow)
    expect(zoomReadout(flow.container)).toBe('150%')
    const card = part(flow, '[data-step-id="target"]').getBoundingClientRect()
    const pane = flow.container.getBoundingClientRect()
    expect(card.left).toBeGreaterThanOrEqual(pane.left)
    expect(card.right).toBeLessThanOrEqual(pane.right)
    expect(card.top).toBeGreaterThanOrEqual(pane.top)
    expect(card.bottom).toBeLessThanOrEqual(pane.bottom)
  })

  it('keeps the card height when the steps change while the canvas is zoomed', async () => {
    const flow = await mountFlow([{ id: 'step-a', name: 'Step A', type: 'Notification' }], 40)
    const height = part(flow, '[data-step-id="step-a"]').offsetHeight
    const next = openDragDoc([
      { id: 'step-a', name: 'Step A', type: 'Notification' },
      { id: 'step-b', name: 'Step B', type: 'Notification' },
    ])
    const draft = viewOrchestrationDraft(next)
    flow.root.render(
      <FlowCanvas
        doc={draft}
        analysis={analyzeOrchestrationGraph(draft)}
        selection={{ kind: 'none' }}
        stepIndex={next.stepIndex}
      />,
    )
    await settle(flow)
    expect(zoomReadout(flow.container)).toBe('40%')
    expect(part(flow, '[data-step-id="step-b"]').offsetHeight).toBe(height)
  })
})

describe('M10 E1 Flow drag commits the last shown candidate', () => {
  it('keeps the shown candidate when the release is nearer another candidate within stickiness', async () => {
    const steps = [
      { id: 'step-a', name: 'Step A', type: 'Notification', tag: 'A' },
      { id: 'step-b', name: 'Step B', type: 'Notification', tag: 'B' },
      { id: 'step-c', name: 'Step C', type: 'Notification', tag: 'C' },
    ]
    const flow = await mountFlow(steps)
    const cardA = flow.container.querySelector<HTMLElement>('[data-step-id="step-a"]')!
    const cardB = flow.container.querySelector<HTMLElement>('[data-step-id="step-b"]')!
    const cardC = flow.container.querySelector<HTMLElement>('[data-step-id="step-c"]')!
    expect(cardA).not.toBeNull()
    const origin = centerOf(cardA)
    const mid = centerOf(cardB)
    const end = centerOf(cardC)
    const wire = viewOrchestrationDraft(flow.doc).rawSnapshot
    const rawRows = wire['orchestrationSteps'] as readonly Record<string, unknown>[]

    cardA.dispatchEvent(pointerEvent('pointerdown', origin.x, origin.y))
    window.dispatchEvent(pointerEvent('pointermove', mid.x, mid.y))
    flow.root.flush()
    expect(stepIdsIn(flow.container)).toEqual(['step-b', 'step-a', 'step-c'])

    // Move 1px past the midpoint toward step-c: raw distance favors the end candidate by 2 CSS px,
    // but the shown candidate keeps its 6 CSS px stickiness advantage.
    const nearerOther = { x: mid.x, y: (mid.y + end.y) / 2 + 1 }
    window.dispatchEvent(pointerEvent('pointermove', nearerOther.x, nearerOther.y))
    flow.root.flush()
    expect(stepIdsIn(flow.container)).toEqual(['step-b', 'step-a', 'step-c'])

    window.dispatchEvent(pointerEvent('pointerup', nearerOther.x, nearerOther.y))
    flow.root.flush()
    await Promise.resolve()

    expect(flow.commands).toHaveLength(1)
    const keyA = flow.doc.stepIndex.keys[0]
    const keyC = flow.doc.stepIndex.keys[2]
    if (keyA === undefined || keyC === undefined) {
      throw new Error('Expected three step keys')
    }
    const shownSlot: Slot = { lane: { kind: 'root' }, before: keyC }
    expect(flow.commands[0]?.action).toEqual({ kind: 'move', key: keyA, to: shownSlot })
    const committed = applyRecordedMove(flow, flow.commands[0])
    const committedRaw = currentWireSnapshot(committed)
    expect(committedRaw).toEqual({
      ...wire,
      orchestrationSteps: [rawRows[1], rawRows[0], rawRows[2]],
    })
    const candidates = declareMoves(buildFlowTree(wire, flow.doc.stepIndex), keyA)
    const shownCandidate = candidates.find(
      (candidate) =>
        candidate.move !== null &&
        candidate.move.lane.kind === 'root' &&
        candidate.move.before === keyC,
    )
    expect(shownCandidate).toBeDefined()
    expect(buildFlowTree(committedRaw, committed.stepIndex)).toEqual(shownCandidate?.state())
  })
})

describe('M10 E6 Flow drag dispatches one command only for a changed drop', () => {
  function basicSteps(): readonly Record<string, unknown>[] {
    return [
      { id: 'step-a', name: 'Step A', type: 'Notification' },
      { id: 'step-b', name: 'Step B', type: 'Notification' },
    ]
  }

  it('dispatches exactly one move command for a changed drag', async () => {
    const flow = await mountFlow(basicSteps())
    const cardA = flow.container.querySelector<HTMLElement>('[data-step-id="step-a"]')!
    const cardB = flow.container.querySelector<HTMLElement>('[data-step-id="step-b"]')!
    const origin = centerOf(cardA)
    const target = centerOf(cardB)
    cardA.dispatchEvent(pointerEvent('pointerdown', origin.x, origin.y))
    window.dispatchEvent(pointerEvent('pointermove', target.x, target.y))
    window.dispatchEvent(pointerEvent('pointerup', target.x, target.y))
    flow.root.flush()

    expect(flow.commands).toHaveLength(1)
    expect(flow.commands[0]?.action.kind).toBe('move')
  })

  it('dispatches no command when the shown candidate is the origin', async () => {
    const flow = await mountFlow(basicSteps())
    const cardA = flow.container.querySelector<HTMLElement>('[data-step-id="step-a"]')!
    const origin = centerOf(cardA)
    cardA.dispatchEvent(pointerEvent('pointerdown', origin.x, origin.y))
    window.dispatchEvent(pointerEvent('pointermove', origin.x, origin.y + 5))
    window.dispatchEvent(pointerEvent('pointerup', origin.x, origin.y + 5))
    flow.root.flush()

    expect(flow.commands).toEqual([])
  })

  it('dispatches no command on Escape or pointer cancel', async () => {
    for (const ending of ['escape', 'cancel'] as const) {
      const flow = await mountFlow(basicSteps())
      const cardA = flow.container.querySelector<HTMLElement>('[data-step-id="step-a"]')!
      const cardB = flow.container.querySelector<HTMLElement>('[data-step-id="step-b"]')!
      const origin = centerOf(cardA)
      const target = centerOf(cardB)
      cardA.dispatchEvent(pointerEvent('pointerdown', origin.x, origin.y))
      window.dispatchEvent(pointerEvent('pointermove', target.x, target.y))
      flow.root.flush()
      if (ending === 'escape') {
        window.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
        )
      } else {
        window.dispatchEvent(pointerEvent('pointercancel', target.x, target.y))
      }
      window.dispatchEvent(pointerEvent('pointerup', target.x, target.y))
      flow.root.flush()

      expect(flow.commands).toEqual([])
    }
  })
})
