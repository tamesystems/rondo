// @vitest-environment happy-dom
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

const CONTEXT = { sessionId: 1, docLoadId: 1 }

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

function probeHostOf(element: Element): Element | undefined {
  let current: Element | null = element
  while (current !== null) {
    if (
      current instanceof HTMLElement &&
      current.style.position === 'fixed' &&
      current.style.left === '-10000px'
    ) {
      return current
    }
    current = current.parentElement
  }
  return undefined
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

const HOST_LEFT = 40
const HOST_TOP = 20

function stubRootDragGeometry(dragStepId: string, zoom: number): void {
  const hostRect = makeRect(HOST_LEFT, HOST_TOP, 800 * zoom, 700 * zoom)
  const sourceRect = makeRect(HOST_LEFT + 100 * zoom, HOST_TOP + 100 * zoom, 220 * zoom, 60 * zoom)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const probe = probeHostOf(this)
    if (probe !== undefined) {
      if (this === probe) {
        return makeRect(-10000, 0, 800, 700)
      }
      if (this.getAttribute('data-drag-id') === dragStepId) {
        const cards = Array.from(probe.querySelectorAll('[data-drag-id]'))
        const index = cards.indexOf(this)
        return makeRect(-10000 + 100, 100 + index * 100, 220, 60)
      }
      return makeRect(0, 0, 0, 0)
    }
    if (this.getAttribute('data-flow-stage-host') === 'true') {
      return hostRect
    }
    if (this.getAttribute('data-flow-stage-scroll') === 'true') {
      return hostRect
    }
    if (this.getAttribute('data-drag-id') === dragStepId) {
      return sourceRect
    }
    return makeRect(0, 0, 0, 0)
  })
}

function pointForIndex(index: number, zoom: number): { readonly x: number; readonly y: number } {
  return {
    x: HOST_LEFT + 130 * zoom,
    y: HOST_TOP + (118 + index * 100) * zoom,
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

interface MountedFlow {
  readonly container: HTMLElement
  readonly root: ReturnType<typeof createRoot>
  readonly commands: CanvasCommand[]
  readonly doc: OrchestrationWorkbenchDoc
  readonly ticket: WorkbenchAsyncTicket
}

function mountFlow(
  steps: readonly Record<string, unknown>[],
  zoom: 85 | 100 | 115 = 100,
): MountedFlow {
  const doc = openDragDoc(steps)
  const draft = viewOrchestrationDraft(doc)
  const ticket = ticketFor(doc)
  const commands: CanvasCommand[] = []
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  root.render(
    <FlowCanvas
      doc={draft}
      analysis={analyzeOrchestrationGraph(draft)}
      selection={{ kind: 'none' }}
      stepIndex={doc.stepIndex}
      captureDocumentTicket={() => ticket}
      dispatch={(command) => commands.push(command)}
    />,
  )
  root.flush()
  if (zoom !== 100) {
    const zoomButton = [...container.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === `${zoom}%`,
    )
    expect(zoomButton).toBeDefined()
    zoomButton?.click()
    root.flush()
  }
  return { container, root, commands, doc, ticket }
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

async function verifyZoomDragCommit(percent: 85 | 115): Promise<void> {
  const zoom = percent / 100
  const steps = [
    { id: 'step-a', name: 'Step A', type: 'Notification' },
    { id: 'step-b', name: 'Step B', type: 'Notification' },
  ]
  const flow = mountFlow(steps, percent)
  stubRootDragGeometry('step-a', zoom)
  const card = flow.container.querySelector<HTMLElement>('[data-step-id="step-a"]')
  expect(card).not.toBeNull()
  const origin = pointForIndex(0, zoom)
  const target = pointForIndex(1, zoom)
  card?.dispatchEvent(pointerEvent('pointerdown', origin.x, origin.y))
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

describe('M10 E1 Flow drag commits the last shown candidate', () => {
  it('keeps the shown candidate when the release is nearer another candidate within stickiness', async () => {
    const steps = [
      { id: 'step-a', name: 'Step A', type: 'Notification', tag: 'A' },
      { id: 'step-b', name: 'Step B', type: 'Notification', tag: 'B' },
      { id: 'step-c', name: 'Step C', type: 'Notification', tag: 'C' },
    ]
    const flow = mountFlow(steps)
    stubRootDragGeometry('step-a', 1)
    const card = flow.container.querySelector<HTMLElement>('[data-step-id="step-a"]')
    expect(card).not.toBeNull()
    const origin = pointForIndex(0, 1)
    const wire = viewOrchestrationDraft(flow.doc).rawSnapshot
    const rawRows = wire['orchestrationSteps'] as readonly Record<string, unknown>[]

    card?.dispatchEvent(pointerEvent('pointerdown', origin.x, origin.y))
    const shownMid = pointForIndex(1, 1)
    window.dispatchEvent(pointerEvent('pointermove', shownMid.x, shownMid.y))
    flow.root.flush()
    expect(stepIdsIn(flow.container)).toEqual(['step-b', 'step-a', 'step-c'])

    // Raw distances favor the end candidate (49 px against 51 px), but the shown candidate keeps
    // the 6 CSS px stickiness advantage.
    const nearerOther = { x: shownMid.x, y: HOST_TOP + 269 }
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

  it('dispatches exactly one move command for a changed drag', () => {
    const flow = mountFlow(basicSteps())
    stubRootDragGeometry('step-a', 1)
    const card = flow.container.querySelector<HTMLElement>('[data-step-id="step-a"]')
    expect(card).not.toBeNull()
    const origin = pointForIndex(0, 1)
    const target = pointForIndex(1, 1)
    card?.dispatchEvent(pointerEvent('pointerdown', origin.x, origin.y))
    window.dispatchEvent(pointerEvent('pointermove', target.x, target.y))
    window.dispatchEvent(pointerEvent('pointerup', target.x, target.y))
    flow.root.flush()

    expect(flow.commands).toHaveLength(1)
    expect(flow.commands[0]?.action.kind).toBe('move')
  })

  it('dispatches no command when the shown candidate is the origin', () => {
    const flow = mountFlow(basicSteps())
    stubRootDragGeometry('step-a', 1)
    const card = flow.container.querySelector<HTMLElement>('[data-step-id="step-a"]')
    expect(card).not.toBeNull()
    const origin = pointForIndex(0, 1)
    card?.dispatchEvent(pointerEvent('pointerdown', origin.x, origin.y))
    window.dispatchEvent(pointerEvent('pointermove', origin.x, origin.y + 5))
    window.dispatchEvent(pointerEvent('pointerup', origin.x, origin.y + 5))
    flow.root.flush()

    expect(flow.commands).toEqual([])
  })

  it('dispatches no command on Escape or pointer cancel', () => {
    for (const ending of ['escape', 'cancel'] as const) {
      const flow = mountFlow(basicSteps())
      stubRootDragGeometry('step-a', 1)
      const card = flow.container.querySelector<HTMLElement>('[data-step-id="step-a"]')
      expect(card).not.toBeNull()
      const origin = pointForIndex(0, 1)
      const target = pointForIndex(1, 1)
      card?.dispatchEvent(pointerEvent('pointerdown', origin.x, origin.y))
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
