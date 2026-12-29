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

interface MountedFlow {
  readonly container: HTMLElement
  readonly root: ReturnType<typeof createRoot>
  readonly commands: CanvasCommand[]
  readonly doc: OrchestrationWorkbenchDoc
  readonly ticket: WorkbenchAsyncTicket
}

async function mountFlow(
  steps: readonly Record<string, unknown>[],
  zoom: 85 | 100 | 115 = 100,
): Promise<MountedFlow> {
  const doc = openDragDoc(steps)
  const draft = viewOrchestrationDraft(doc)
  const ticket = ticketFor(doc)
  const commands: CanvasCommand[] = []
  const container = document.createElement('div')
  Object.assign(container.style, {
    width: '900px',
    height: '760px',
    boxSizing: 'border-box',
  })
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
  await nextFrames(2)
  if (zoom !== 100) {
    const zoomButton = [...container.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === `${zoom}%`,
    )
    expect(zoomButton).toBeDefined()
    zoomButton?.click()
    root.flush()
    await nextFrames(2)
  }
  return { container, root, commands, doc, ticket }
}

function centerOf(el: HTMLElement): { readonly x: number; readonly y: number } {
  const rect = el.getBoundingClientRect()
  expect(rect.width).toBeGreaterThan(0)
  expect(rect.height).toBeGreaterThan(0)
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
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
  const steps = [
    { id: 'step-a', name: 'Step A', type: 'Notification' },
    { id: 'step-b', name: 'Step B', type: 'Notification' },
  ]
  const flow = await mountFlow(steps, percent)
  const cardA = flow.container.querySelector<HTMLElement>('[data-step-id="step-a"]')!
  const cardB = flow.container.querySelector<HTMLElement>('[data-step-id="step-b"]')!
  expect(cardA).not.toBeNull()
  expect(cardB).not.toBeNull()

  const origin = centerOf(cardA)
  const target = centerOf(cardB)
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
