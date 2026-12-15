// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { FlowCanvas } from './FlowCanvas.tsx'
import { analyzeOrchestrationGraph } from './core.ts'
import type { OrchestrationDocument } from './graph-ir.ts'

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

function orchestrationDoc(): OrchestrationDocument {
  return {
    omwObjectName: 'ORCH_ZoomDrag',
    name: 'Zoom Drag Test',
    description: 'Zoom drag test orchestration',
    productCode: '41',
    lifecycle: 'personal',
    inputs: [],
    outputs: [],
    sourceFingerprint: 'fp',
    rawSnapshot: {},
    steps: [
      {
        id: 'step-a',
        name: 'Step A',
        type: 'Notification',
        transformations: [],
        trueActions: [],
        falseActions: [],
        extra: {},
      },
      {
        id: 'step-b',
        name: 'Step B',
        type: 'Notification',
        transformations: [],
        trueActions: [],
        falseActions: [],
        extra: {},
      },
    ],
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

async function verifyZoomDragCommit(percent: number, zoom: number): Promise<void> {
  const doc = orchestrationDoc()
  const onCommit = vi.fn()
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  root.render(
    <FlowCanvas
      doc={doc}
      analysis={analyzeOrchestrationGraph(doc)}
      selection={{ kind: 'none' }}
      onSelect={vi.fn()}
      onSelectStep={vi.fn()}
      onCommitReorderedDoc={onCommit}
    />,
  )
  root.flush()
  const zoomButton = [...container.querySelectorAll('button')].find(
    (button) => button.textContent?.trim() === `${percent}%`,
  )
  expect(zoomButton).toBeDefined()
  zoomButton?.click()
  root.flush()

  const stageHost = container.querySelector<HTMLElement>('[data-flow-stage-host="true"]')
  const stageScroll = container.querySelector<HTMLElement>('[data-flow-stage-scroll="true"]')
  expect(stageHost).not.toBeNull()
  expect(stageScroll).not.toBeNull()
  if (stageHost === null || stageScroll === null) {
    return
  }
  const hostLeft = 40
  const hostTop = 20
  const hostRect = makeRect(hostLeft, hostTop, 800 * zoom, 700 * zoom)
  const sourceRect = makeRect(hostLeft + 100 * zoom, hostTop + 100 * zoom, 220 * zoom, 60 * zoom)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const probe = probeHostOf(this)
    if (probe !== undefined) {
      if (this === probe) {
        return makeRect(-10000, 0, 800, 700)
      }
      if (this.getAttribute('data-drag-id') === 'step-a') {
        const steps = Array.from(probe.querySelectorAll('[data-step-id]'))
        const moved = steps[0]?.getAttribute('data-step-id') === 'step-b'
        return makeRect(-10000 + 100, moved ? 300 : 100, moved ? 260 : 220, 60)
      }
      return makeRect(-10000, 0, 0, 0)
    }
    if (this === stageHost || this === stageScroll) {
      return hostRect
    }
    if (this.getAttribute('data-drag-id') === 'step-a') {
      return sourceRect
    }
    return makeRect(0, 0, 0, 0)
  })

  const card = container.querySelector<HTMLElement>('[data-step-id="step-a"]')
  expect(card).not.toBeNull()
  const gripX = 180
  const gripY = 18
  const downX = hostLeft + (100 + gripX) * zoom
  const downY = hostTop + (100 + gripY) * zoom
  card?.dispatchEvent(pointerEvent('pointerdown', downX, downY))
  const targetX = hostLeft + (100 + gripX) * zoom
  const targetY = hostTop + (300 + gripY) * zoom
  window.dispatchEvent(pointerEvent('pointermove', targetX, targetY))
  window.dispatchEvent(pointerEvent('pointerup', targetX, targetY))

  expect(onCommit).toHaveBeenCalledTimes(1)
  const committed = onCommit.mock.calls[0]
  expect(committed?.[0]?.steps.map((step: { id: string }) => step.id)).toEqual(['step-b', 'step-a'])
  expect(committed?.[1]).toEqual({
    stepId: 'step-a',
    source: { lane: [], index: 0 },
    destination: { lane: [], index: 1 },
  })
}

describe('M10 E9 Flow canvas drag at 85% and 115% zoom', () => {
  it('commits the target chosen at the grabbed point at 85% zoom', async () => {
    await verifyZoomDragCommit(85, 0.85)
  })

  it('commits the target chosen at the grabbed point at 115% zoom', async () => {
    await verifyZoomDragCommit(115, 1.15)
  })
})
