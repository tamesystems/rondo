import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { installDragResourceLedger } from '@tamesystems/rondo-ui/testing'

import baseline from '../../../docs/verifiability/canvas-counters-baseline.json' with { type: 'json' }
import {
  CANVAS_FIXTURE_NAMES,
  canvasFixtureDocument,
  createCanvasFixtureStudioClient,
  createCanvasWorkCounters,
  loadCanvasFixture,
  type CanvasFixtureData,
  type CanvasFixtureName,
  type CanvasWorkCounts,
} from './canvas-work.test-support.ts'
import { declaredMoveCount } from './testing.ts'
import { OrchestratorStudio } from './OrchestratorStudio.tsx'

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
  return new Promise((done) => setTimeout(done, 25))
}

function nextFrames(count = 4): Promise<void> {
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

function centerOf(el: HTMLElement): { readonly x: number; readonly y: number } {
  const rect = el.getBoundingClientRect()
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
}

async function waitFor(check: () => boolean, label: string): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (check()) {
      return
    }
    await flushMicrotasks()
  }
  throw new Error(`Timed out waiting for ${label}`)
}

async function dispatchDrag(
  card: HTMLElement,
  root: { flush(): void },
  start: { readonly x: number; readonly y: number },
  moves: readonly { readonly x: number; readonly y: number }[],
  ending: 'cancel' | 'drop',
): Promise<void> {
  card.dispatchEvent(pointerEvent('pointerdown', start.x, start.y))
  for (const point of moves) {
    window.dispatchEvent(pointerEvent('pointermove', point.x, point.y))
    await flushMicrotasks()
    root.flush()
  }
  if (ending === 'cancel') {
    const target = document.activeElement ?? document.body
    target.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    )
  } else {
    const last = moves[moves.length - 1] ?? start
    window.dispatchEvent(pointerEvent('pointerup', last.x, last.y))
  }
  await flushMicrotasks()
  root.flush()
}

interface FixtureCounters {
  readonly steps: number
  readonly dragCandidates: number
  readonly speculativeCandidateRenders: number
  readonly speculativeCandidateCardRenders: number
  readonly measurementRenders: number
  readonly layoutVisits: number
  readonly cardRendersPerDragFrame: number
  readonly dragFrameCardRendersTotal: number
  readonly analysesPerSelectionChange: number
  readonly survivingWindowListenersAfterCancelledDrags: number
}

const CANCELLED_DRAGS = 10

describe('R12 canvas work counters baseline', () => {
  const roots: { dispose(): void }[] = []

  afterEach(() => {
    for (const root of roots.splice(0)) {
      root.dispose()
    }
    vi.restoreAllMocks()
    document.body.innerHTML = ''
    document.body.style.margin = ''
    globalThis.localStorage?.clear()
  })

  async function measureFixture(
    fixture: CanvasFixtureData,
    name: CanvasFixtureName,
  ): Promise<FixtureCounters> {
    const doc = canvasFixtureDocument(fixture)
    const dragCandidateCount = declaredMoveCount(doc.rawSnapshot, fixture.dragStepId)
    const counters = createCanvasWorkCounters()
    document.body.style.margin = '0'
    const container = document.createElement('div')
    Object.assign(container.style, { width: '1280px', height: '800px' })
    document.body.append(container)
    const studio = createRoot(container)
    roots.push(studio)
    studio.render(
      <OrchestratorStudio
        studioClient={createCanvasFixtureStudioClient(fixture)}
        workObserver={counters.observer}
      />,
    )
    studio.flush()
    await waitFor(
      () => container.querySelectorAll('[data-step-id]').length === fixture.expectedSteps,
      `${name} Studio flow`,
    )
    studio.flush()
    await nextFrames(4)
    let lastSig = ''
    let stableTicks = 0
    for (let settle = 0; settle < 20; settle += 1) {
      await flushMicrotasks()
      await nextFrames(2)
      studio.flush()
      const snap = counters.snapshot()
      const nextSig = `${snap.analysisRequests}:${snap.layoutVisits}`
      if (nextSig === lastSig) {
        stableTicks += 1
        if (stableTicks >= 3) {
          break
        }
      } else {
        stableTicks = 0
        lastSig = nextSig
      }
    }
    const card = container.querySelector<HTMLElement>(`[data-step-id="${fixture.dragStepId}"]`)
    expect(card).not.toBeNull()
    if (card === null) {
      throw new Error(`missing drag card ${fixture.dragStepId}`)
    }
    const dragKey = card.getAttribute('data-step-key')
    expect(dragKey).not.toBeNull()
    if (dragKey === null) {
      throw new Error(`missing drag key for ${fixture.dragStepId}`)
    }
    const hostCards = Array.from(container.querySelectorAll<HTMLElement>('[data-drag-id]'))
    const dragIndex = hostCards.findIndex(
      (element) => element.getAttribute('data-drag-id') === dragKey,
    )
    expect(dragIndex).toBeGreaterThanOrEqual(0)
    const span = Math.max(hostCards.length - 1, 1)
    const originPoint = centerOf(card)
    const otherTargets = [0.35, 0.7, 0.9]
      .map((fraction) => Math.floor(span * fraction))
      .filter((index) => index !== dragIndex)
      .slice(0, 2)
      .map((index) => centerOf(hostCards[index]!))
    expect(otherTargets).toHaveLength(2)

    counters.reset()
    await dispatchDrag(card, studio, originPoint, [originPoint, ...otherTargets], 'cancel')
    const dragCounts = counters.snapshot()
    expect(dragCounts.speculativeCandidateRenders).toBe(0)
    expect(dragCounts.measurementRenders).toBe(0)
    expect(dragCounts.landingPreparations).toBe(1)

    const ledger = installDragResourceLedger()
    let survivingWindowListenersAfterCancelledDrags = 0
    try {
      for (let index = 0; index < CANCELLED_DRAGS; index += 1) {
        card.dispatchEvent(pointerEvent('pointerdown', originPoint.x, originPoint.y))
        window.dispatchEvent(pointerEvent('pointercancel', originPoint.x, originPoint.y))
        await flushMicrotasks()
        studio.flush()
      }
      survivingWindowListenersAfterCancelledDrags = ledger.listeners.length
    } finally {
      ledger.restore()
    }

    const autoSelectedId = doc.steps[0]?.id
    const cards = Array.from(container.querySelectorAll<HTMLElement>('[data-step-id]'))
    const targetCard = cards.find(
      (element) => element.getAttribute('data-step-id') !== autoSelectedId,
    )
    expect(targetCard).toBeDefined()
    counters.reset()
    targetCard?.click()
    await flushMicrotasks()
    studio.flush()
    const selectionCounts: CanvasWorkCounts = counters.snapshot()
    studio.dispose()
    await flushMicrotasks()

    return {
      steps: fixture.counts.steps,
      dragCandidates: dragCandidateCount,
      speculativeCandidateRenders: dragCounts.speculativeCandidateRenders,
      speculativeCandidateCardRenders: dragCounts.speculativeCandidateCardRenders,
      measurementRenders: dragCounts.measurementRenders,
      layoutVisits: dragCounts.layoutVisits,
      cardRendersPerDragFrame: dragCounts.cardRendersPerDragFrame,
      dragFrameCardRendersTotal: dragCounts.dragFrameCardRendersTotal,
      analysesPerSelectionChange: selectionCounts.analysisRequests,
      survivingWindowListenersAfterCancelledDrags,
    }
  }

  it.each(CANVAS_FIXTURE_NAMES)(
    'keeps the %s work counters at or below the recorded baseline',
    async (name) => {
      const fixture = loadCanvasFixture(name)
      const counts = await measureFixture(fixture, name)
      const fixturesBaseline = baseline.fixtures as Readonly<Record<string, Record<string, number>>>
      expect(baseline.cancelledDrags).toBe(CANCELLED_DRAGS)
      const fixtureBaseline = fixturesBaseline[name]
      expect(fixtureBaseline).toBeDefined()
      for (const [key, value] of Object.entries(counts)) {
        const recorded = fixtureBaseline?.[key]
        expect(recorded, `${name}.${key} is recorded in the baseline`).toBeTypeOf('number')
        expect(
          value,
          `${name}.${key} must not exceed baseline ${String(recorded)}`,
        ).toBeLessThanOrEqual(recorded ?? 0)
      }
    },
    120_000,
  )
})
