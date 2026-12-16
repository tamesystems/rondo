// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { installDragResourceLedger } from '@tamesystems/rondo-ui/testing'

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

function pointerEvent(type: string, clientX: number, clientY: number, button = 0): PointerEvent {
  return new PointerEvent(type, { clientX, clientY, button, bubbles: true, cancelable: true })
}

function flushMicrotasks(): Promise<void> {
  return new Promise((done) => setTimeout(done, 25))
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

function stubDragRects(dragKey: string): void {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const probe = probeHostOf(this)
    const dragId = this.getAttribute('data-drag-id')
    if (probe !== undefined) {
      if (this === probe) {
        return makeRect(0, 0, 600, 400)
      }
      if (dragId === dragKey) {
        const cards = Array.from(probe.querySelectorAll('[data-drag-id]'))
        const index = cards.indexOf(this)
        const span = Math.max(cards.length - 1, 1)
        return makeRect(40 + (index / span) * 500, 100, 20, 20)
      }
      return makeRect(0, 0, 0, 0)
    }
    if (dragId === dragKey) {
      return makeRect(100, 100, 20, 20)
    }
    if (this.querySelector(`[data-drag-id="${dragKey}"]`) !== null) {
      return makeRect(0, 0, 600, 400)
    }
    return makeRect(0, 0, 0, 0)
  })
}

async function dispatchDrag(
  card: HTMLElement,
  root: { flush(): void },
  moves: readonly number[],
  ending: 'cancel' | 'drop',
): Promise<void> {
  card.dispatchEvent(pointerEvent('pointerdown', 110, 100))
  for (const x of moves) {
    window.dispatchEvent(pointerEvent('pointermove', x, 100))
    await flushMicrotasks()
    root.flush()
  }
  if (ending === 'cancel') {
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    )
  } else {
    const last = moves[moves.length - 1] ?? 110
    window.dispatchEvent(pointerEvent('pointerup', last, 100))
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
    globalThis.localStorage?.clear()
  })

  async function measureFixture(
    fixture: CanvasFixtureData,
    name: CanvasFixtureName,
  ): Promise<FixtureCounters> {
    const doc = canvasFixtureDocument(fixture)
    const dragCandidateCount = declaredMoveCount(doc.rawSnapshot, fixture.dragStepId)
    const counters = createCanvasWorkCounters()
    const container = document.createElement('div')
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
    let lastAnalysisCount = counters.snapshot().analysisRequests
    for (let settle = 0; settle < 4; settle += 1) {
      await flushMicrotasks()
      studio.flush()
      const nextAnalysisCount = counters.snapshot().analysisRequests
      if (nextAnalysisCount === lastAnalysisCount && settle > 0) {
        break
      }
      lastAnalysisCount = nextAnalysisCount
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
    stubDragRects(dragKey)
    const hostCards = Array.from(container.querySelectorAll('[data-drag-id]'))
    const dragIndex = hostCards.findIndex(
      (element) => element.getAttribute('data-drag-id') === dragKey,
    )
    expect(dragIndex).toBeGreaterThanOrEqual(0)
    const span = Math.max(fixture.counts.steps - 1, 1)
    const centerFor = (index: number) => 40 + (index / span) * 500 + 10
    const originCenter = centerFor(dragIndex)
    const otherTargets = [0.35, 0.7, 0.9]
      .map((fraction) => Math.floor(span * fraction))
      .filter((index) => index !== dragIndex)
      .slice(0, 2)
    expect(otherTargets).toHaveLength(2)
    counters.reset()
    await dispatchDrag(
      card,
      studio,
      [originCenter, centerFor(otherTargets[0] ?? 0), centerFor(otherTargets[1] ?? 0)],
      'cancel',
    )
    const dragCounts = counters.snapshot()
    expect(dragCounts.speculativeCandidateRenders).toBe(0)
    expect(dragCounts.measurementRenders).toBe(0)
    expect(dragCounts.landingPreparations).toBe(1)

    const ledger = installDragResourceLedger()
    let survivingWindowListenersAfterCancelledDrags = 0
    try {
      for (let index = 0; index < CANCELLED_DRAGS; index += 1) {
        card.dispatchEvent(pointerEvent('pointerdown', 110, 100))
        window.dispatchEvent(pointerEvent('pointercancel', 110, 100))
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
      const baselinePath = resolve(
        import.meta.dirname,
        '..',
        '..',
        '..',
        'docs',
        'verifiability',
        'canvas-counters-baseline.json',
      )
      const baseline = JSON.parse(readFileSync(baselinePath, 'utf8')) as {
        readonly cancelledDrags: number
        readonly fixtures: Readonly<Record<string, Record<string, number>>>
      }
      expect(baseline.cancelledDrags).toBe(CANCELLED_DRAGS)
      const fixtureBaseline = baseline.fixtures[name]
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
