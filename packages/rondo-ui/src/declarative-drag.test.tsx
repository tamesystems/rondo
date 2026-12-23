// @vitest-environment happy-dom
import * as fc from 'fast-check'
import type { RemixNode } from 'remix/component'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'

import { createDomSampler } from './drag-sampler.ts'
import {
  d,
  startDeclarativeDrag,
  type Candidate,
  type Point,
  type Sampler,
} from './declarative-drag.ts'
import { installDragResourceLedger, type DragResourceLedger } from './testing.ts'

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

interface DragHarness {
  readonly begin: () => () => void
  readonly source: HTMLElement
  readonly onPreview: ReturnType<typeof vi.fn>
  readonly onCommit: ReturnType<typeof vi.fn>
  readonly onCancel: ReturnType<typeof vi.fn>
}

function makeHarness(overrides?: {
  readonly renderCandidate?: (state: string) => RemixNode
  readonly signal?: AbortSignal
}): DragHarness {
  const host = document.createElement('div')
  const source = document.createElement('div')
  const dragKey = 'drag-key'
  source.setAttribute('data-drag-id', dragKey)
  host.append(source)
  document.body.append(host)
  vi.spyOn(host, 'getBoundingClientRect').mockReturnValue(makeRect(0, 0, 600, 200))
  vi.spyOn(source, 'getBoundingClientRect').mockReturnValue(makeRect(0, 0, 200, 60))
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const slotAttr = this.getAttribute('data-test-slot')
    if (slotAttr === 'first') {
      return makeRect(-10000, 0, 200, 60)
    }
    if (slotAttr === 'second') {
      return makeRect(-9700, 0, 200, 60)
    }
    if (this.style.left === '-10000px') {
      return makeRect(-10000, 0, 600, 200)
    }
    return makeRect(0, 0, 600, 200)
  })
  const candidates: readonly Candidate<{ readonly id: string }, string>[] = [
    { id: 'slot-1', label: 'Slot 1', move: null, state: () => 'first' },
    { id: 'slot-2', label: 'Slot 2', move: { id: 'slot-2' }, state: () => 'second' },
  ]
  const sampler = createDomSampler<{ readonly id: string }, string>({
    hostEl: host,
    dragKey,
    renderCandidate:
      overrides?.renderCandidate ??
      ((state) => (
        <div data-drag-id={dragKey} data-test-slot={state}>
          {state}
        </div>
      )),
  })
  const onPreview = vi.fn()
  const onCommit = vi.fn()
  const onCancel = vi.fn()
  const begin = () =>
    startDeclarativeDrag({
      event: pointerEvent('pointerdown', 50, 30),
      sourceEl: source,
      hostEl: host,
      dragKey,
      candidates,
      sampler,
      dragSpec: d.closest(candidates, { stickiness: 6 }).withFloating().whenOutside('origin'),
      signal: overrides?.signal,
      onPreview,
      onCommit,
      onCancel,
    })
  return { begin, source, onPreview, onCommit, onCancel }
}

function expectClean(ledger: DragResourceLedger): void {
  expect(ledger.listeners).toEqual([])
  expect(ledger.pendingTimeouts).toBe(0)
  expect(ledger.pendingFrames).toBe(0)
  expect(document.querySelector('[data-drag-floating="true"]')).toBeNull()
}

describe('M10 E5 declarative drag endings', () => {
  let ledger: DragResourceLedger

  beforeEach(() => {
    vi.useFakeTimers()
    ledger = installDragResourceLedger()
  })

  afterEach(() => {
    ledger.restore()
    vi.useRealTimers()
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  it('leaves the ledger clean after a click below the drag threshold', () => {
    const { begin, onCommit, onCancel } = makeHarness()
    begin()
    window.dispatchEvent(pointerEvent('pointermove', 52, 30))
    window.dispatchEvent(pointerEvent('pointerup', 52, 30))
    expect(onCommit).not.toHaveBeenCalled()
    expect(onCancel).not.toHaveBeenCalled()
    expectClean(ledger)
  })

  it('leaves the ledger clean after candidate sampling fails', () => {
    const { begin, onCommit, onCancel } = makeHarness({
      renderCandidate: () => <div data-test-slot="missing" />,
    })
    begin()
    window.dispatchEvent(pointerEvent('pointermove', 100, 30))
    expect(onCommit).not.toHaveBeenCalled()
    expect(onCancel).not.toHaveBeenCalled()
    expectClean(ledger)
  })

  it('leaves the ledger clean after a drop and click-suppression expiry, and a later Escape invokes nothing', () => {
    const { begin, onCommit, onCancel } = makeHarness()
    begin()
    window.dispatchEvent(pointerEvent('pointermove', 340, 30))
    window.dispatchEvent(pointerEvent('pointerup', 340, 30))
    expect(onCommit).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(80)
    expectClean(ledger)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(onCancel).not.toHaveBeenCalled()
  })

  it('suppresses only a click on the dragged source element without timers', () => {
    const { begin, source, onCommit } = makeHarness()
    begin()
    window.dispatchEvent(pointerEvent('pointermove', 340, 30))
    window.dispatchEvent(pointerEvent('pointerup', 340, 30))
    expect(onCommit).toHaveBeenCalledTimes(1)
    expectClean(ledger)
    const other = document.createElement('button')
    document.body.append(other)
    const otherClick = new MouseEvent('click', { bubbles: true, cancelable: true })
    other.dispatchEvent(otherClick)
    expect(otherClick.defaultPrevented).toBe(false)
    const sourceClick = new MouseEvent('click', { bubbles: true, cancelable: true })
    source.dispatchEvent(sourceClick)
    expect(sourceClick.defaultPrevented).toBe(true)
    const nextSourceClick = new MouseEvent('click', { bubbles: true, cancelable: true })
    source.dispatchEvent(nextSourceClick)
    expect(nextSourceClick.defaultPrevented).toBe(false)
  })

  it('leaves the ledger clean after Escape and later Escape does nothing', () => {
    const { begin, onCommit, onCancel } = makeHarness()
    begin()
    const siblingEscape = vi.fn()
    window.addEventListener('keydown', siblingEscape, { capture: true })
    try {
      window.dispatchEvent(pointerEvent('pointermove', 340, 30))
      const escEvent = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      })
      window.dispatchEvent(escEvent)
      expect(escEvent.defaultPrevented).toBe(true)
      expect(siblingEscape).not.toHaveBeenCalled()
    } finally {
      window.removeEventListener('keydown', siblingEscape, { capture: true })
    }
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(onCommit).not.toHaveBeenCalled()
    expectClean(ledger)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('leaves the ledger clean after pointercancel', () => {
    const { begin, onCommit, onCancel } = makeHarness()
    begin()
    window.dispatchEvent(pointerEvent('pointermove', 340, 30))
    window.dispatchEvent(pointerEvent('pointercancel', 340, 30))
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(onCommit).not.toHaveBeenCalled()
    expectClean(ledger)
  })

  it('keeps the ledger clean across repeated drag sessions', () => {
    const first = makeHarness()
    first.begin()
    window.dispatchEvent(pointerEvent('pointermove', 340, 30))
    window.dispatchEvent(pointerEvent('pointerup', 340, 30))
    vi.advanceTimersByTime(80)
    expectClean(ledger)

    const second = makeHarness()
    second.begin()
    window.dispatchEvent(pointerEvent('pointermove', 340, 30))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expectClean(ledger)
    expect(first.onCommit).toHaveBeenCalledTimes(1)
    expect(second.onCancel).toHaveBeenCalledTimes(1)
  })

  it('cleans up mid-drag through an idempotent disposer without committing or cancelling', () => {
    const { begin, onCommit, onCancel } = makeHarness()
    const dispose = begin() as unknown
    expect(typeof dispose).toBe('function')
    window.dispatchEvent(pointerEvent('pointermove', 340, 30))
    ;(dispose as () => void)()
    ;(dispose as () => void)()
    expect(onCommit).not.toHaveBeenCalled()
    expect(onCancel).not.toHaveBeenCalled()
    expectClean(ledger)
    window.dispatchEvent(pointerEvent('pointerup', 340, 30))
    expect(onCommit).not.toHaveBeenCalled()
  })

  it('cleans up mid-drag through an owner AbortSignal without committing', () => {
    const controller = new AbortController()
    const { begin, onCommit, onCancel } = makeHarness({ signal: controller.signal })
    begin()
    window.dispatchEvent(pointerEvent('pointermove', 340, 30))
    controller.abort()
    expect(onCommit).not.toHaveBeenCalled()
    expect(onCancel).not.toHaveBeenCalled()
    expectClean(ledger)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(onCancel).not.toHaveBeenCalled()
  })
})

describe('D2 engine: sampler port, pending affordance, commit and zoom', () => {
  let ledger: DragResourceLedger

  beforeEach(() => {
    vi.useFakeTimers()
    ledger = installDragResourceLedger()
  })

  afterEach(() => {
    ledger.restore()
    vi.useRealTimers()
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  async function flushMicrotasks(): Promise<void> {
    await Promise.resolve()
    await Promise.resolve()
  }

  function modernHarness(options: {
    readonly sampler: Sampler<{ readonly id: string }, string>
    readonly hostRect?: DOMRect
    readonly sourceRect?: DOMRect
    readonly zoom?: number
    readonly stageEl?: HTMLElement
    readonly scrollEl?: HTMLElement
    readonly getScroll?: () => Point
    readonly validateCommit?: () => boolean
  }): {
    readonly host: HTMLElement
    readonly source: HTMLElement
    readonly dragKey: string
    readonly onPreview: ReturnType<typeof vi.fn>
    readonly onCommit: ReturnType<typeof vi.fn>
    readonly onCancel: ReturnType<typeof vi.fn>
    readonly begin: () => () => void
  } {
    const host = document.createElement('div')
    const source = document.createElement('button')
    const dragKey = 'drag-key'
    source.setAttribute('data-drag-id', dragKey)
    source.textContent = 'item'
    host.append(source)
    document.body.append(host)
    const hostRect = options.hostRect ?? makeRect(0, 0, 600, 200)
    const sourceRect = options.sourceRect ?? makeRect(0, 0, 200, 60)
    vi.spyOn(host, 'getBoundingClientRect').mockReturnValue(hostRect)
    vi.spyOn(source, 'getBoundingClientRect').mockReturnValue(sourceRect)
    const candidates: readonly Candidate<{ readonly id: string }, string>[] = [
      { id: 'origin', label: 'Origin', move: null, state: () => 'origin-state' },
      { id: 'moved', label: 'Moved', move: { id: 'moved' }, state: () => 'moved-state' },
    ]
    const onPreview = vi.fn()
    const onCommit = vi.fn()
    const onCancel = vi.fn()
    const begin = () =>
      startDeclarativeDrag({
        event: pointerEvent('pointerdown', 50, 30),
        sourceEl: source,
        hostEl: host,
        dragKey,
        candidates,
        sampler: options.sampler,
        dragSpec: d.closest(candidates, { stickiness: 6 }).withFloating().whenOutside('origin'),
        zoom: options.zoom,
        stageEl: options.stageEl,
        scrollEl: options.scrollEl,
        getScroll: options.getScroll,
        validateCommit: options.validateCommit,
        onPreview,
        onCommit,
        onCancel,
      })
    return { host, source, dragKey, onPreview, onCommit, onCancel, begin }
  }

  function deferredSampler(): {
    readonly sampler: Sampler<{ readonly id: string }, string>
    readonly resolve: (map: ReadonlyMap<string, Point>) => void
  } {
    let resolve: ((map: ReadonlyMap<string, Point>) => void) | undefined
    const sampler: Sampler<{ readonly id: string }, string> = {
      prepare: () =>
        new Promise<ReadonlyMap<string, Point>>((res) => {
          resolve = res
        }),
    }
    return {
      sampler,
      resolve: (map) => {
        resolve?.(map)
      },
    }
  }

  it('shows a pending affordance and floats only while preparing, publishing shownId after preview install', async () => {
    const deferred = deferredSampler()
    const harness = modernHarness({ sampler: deferred.sampler })
    harness.begin()
    window.dispatchEvent(pointerEvent('pointermove', 250, 30))
    const floating = document.querySelector<HTMLElement>('[data-drag-floating="true"]')
    expect(floating).not.toBeNull()
    expect(floating?.getAttribute('data-drag-pending')).toBe('true')
    expect(floating?.getAttribute('data-drag-shown-id')).toBeNull()
    expect(harness.onPreview).not.toHaveBeenCalled()

    deferred.resolve(
      new Map([
        ['origin', { x: 50, y: 30 }],
        ['moved', { x: 250, y: 30 }],
      ]),
    )
    await flushMicrotasks()
    expect(harness.onPreview).toHaveBeenCalledTimes(1)
    expect(harness.onPreview).toHaveBeenLastCalledWith('moved-state', 'drag-key')
    expect(floating?.getAttribute('data-drag-pending')).toBeNull()
    expect(floating?.getAttribute('data-drag-shown-id')).toBe('moved')
  })

  it('cancels a missing sample and an early release cleanly without commands', async () => {
    const missing = deferredSampler()
    const missingHarness = modernHarness({ sampler: missing.sampler })
    missingHarness.begin()
    window.dispatchEvent(pointerEvent('pointermove', 250, 30))
    missing.resolve(new Map([['origin', { x: 50, y: 30 }]]))
    await flushMicrotasks()
    expect(missingHarness.onPreview).not.toHaveBeenCalled()
    expect(missingHarness.onCommit).not.toHaveBeenCalled()
    expect(missingHarness.onCancel).not.toHaveBeenCalled()
    expectClean(ledger)

    const early = deferredSampler()
    const earlyHarness = modernHarness({ sampler: early.sampler })
    earlyHarness.begin()
    window.dispatchEvent(pointerEvent('pointermove', 250, 30))
    expect(document.querySelector('[data-drag-pending="true"]')).not.toBeNull()
    window.dispatchEvent(pointerEvent('pointerup', 250, 30))
    expect(earlyHarness.onCommit).not.toHaveBeenCalled()
    expect(earlyHarness.onCancel).not.toHaveBeenCalled()
    expectClean(ledger)
    early.resolve(
      new Map([
        ['origin', { x: 50, y: 30 }],
        ['moved', { x: 250, y: 30 }],
      ]),
    )
    await flushMicrotasks()
    expect(earlyHarness.onPreview).not.toHaveBeenCalled()
    expect(earlyHarness.onCommit).not.toHaveBeenCalled()
    expectClean(ledger)
  })

  it('sends no command when releasing on the origin preview and keeps the ledger clean', async () => {
    const deferred = deferredSampler()
    const harness = modernHarness({ sampler: deferred.sampler })
    harness.begin()
    window.dispatchEvent(pointerEvent('pointermove', 60, 30))
    deferred.resolve(
      new Map([
        ['origin', { x: 50, y: 30 }],
        ['moved', { x: 500, y: 30 }],
      ]),
    )
    await flushMicrotasks()
    expect(harness.onPreview).toHaveBeenLastCalledWith('origin-state', 'drag-key')
    window.dispatchEvent(pointerEvent('pointerup', 60, 30))
    expect(harness.onCommit).not.toHaveBeenCalled()
    expectClean(ledger)
  })

  it('commits only the last shown candidate even when the release coordinate favours another state', async () => {
    const deferred = deferredSampler()
    const harness = modernHarness({ sampler: deferred.sampler })
    harness.begin()
    window.dispatchEvent(pointerEvent('pointermove', 350, 30))
    deferred.resolve(
      new Map([
        ['origin', { x: 50, y: 30 }],
        ['moved', { x: 350, y: 30 }],
      ]),
    )
    await flushMicrotasks()
    expect(harness.onPreview).toHaveBeenLastCalledWith('moved-state', 'drag-key')
    window.dispatchEvent(pointerEvent('pointerup', 10, 30))
    expect(harness.onCommit).toHaveBeenCalledTimes(1)
    expect(harness.onCommit).toHaveBeenCalledWith('moved-state', { id: 'moved' })
    vi.advanceTimersByTime(80)
    expectClean(ledger)
  })

  it('recovers from outside and re-entry: restores origin, cancels outside release, and resumes nearest choice', async () => {
    const stage = document.createElement('div')
    document.body.append(stage)
    vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue(makeRect(0, 0, 400, 200))
    const makePoints = () =>
      new Map([
        ['origin', { x: 100, y: 50 }],
        ['moved', { x: 300, y: 50 }],
      ])
    const sampler: Sampler<{ readonly id: string }, string> = {
      prepare: () => Promise.resolve(makePoints()),
    }
    const harness = modernHarness({ sampler, stageEl: stage })
    harness.begin()
    window.dispatchEvent(pointerEvent('pointermove', 300, 50))
    await flushMicrotasks()
    expect(harness.onPreview).toHaveBeenLastCalledWith('moved-state', 'drag-key')

    window.dispatchEvent(pointerEvent('pointermove', 450, 50))
    expect(harness.onPreview).toHaveBeenLastCalledWith('origin-state', 'drag-key')

    window.dispatchEvent(pointerEvent('pointerup', 450, 50))
    expect(harness.onCommit).not.toHaveBeenCalled()
    expect(harness.onCancel).toHaveBeenCalledTimes(1)
    expectClean(ledger)

    const reentry = modernHarness({ sampler, stageEl: stage })
    reentry.begin()
    window.dispatchEvent(pointerEvent('pointermove', 300, 50))
    await flushMicrotasks()
    expect(reentry.onPreview).toHaveBeenLastCalledWith('moved-state', 'drag-key')
    window.dispatchEvent(pointerEvent('pointermove', 450, 50))
    expect(reentry.onPreview).toHaveBeenLastCalledWith('origin-state', 'drag-key')
    window.dispatchEvent(pointerEvent('pointermove', 300, 50))
    expect(reentry.onPreview).toHaveBeenLastCalledWith('moved-state', 'drag-key')
    window.dispatchEvent(pointerEvent('pointerup', 300, 50))
    expect(reentry.onCommit).toHaveBeenCalledWith('moved-state', { id: 'moved' })
    vi.advanceTimersByTime(80)
    expectClean(ledger)
  })

  it('recomputes the choice on scroll and autoscroll with a stationary pointer', async () => {
    const stage = document.createElement('div')
    document.body.append(stage)
    vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue(makeRect(0, 0, 400, 200))
    const sampler: Sampler<{ readonly id: string }, string> = {
      prepare: () =>
        Promise.resolve(
          new Map([
            ['origin', { x: 100, y: 50 }],
            ['moved', { x: 800, y: 50 }],
          ]),
        ),
    }
    const harness = modernHarness({
      sampler,
      stageEl: stage,
      scrollEl: stage,
      getScroll: () => ({ x: stage.scrollLeft, y: stage.scrollTop }),
    })
    harness.begin()
    window.dispatchEvent(pointerEvent('pointermove', 390, 80))
    await flushMicrotasks()
    expect(harness.onPreview).toHaveBeenLastCalledWith('origin-state', 'drag-key')
    vi.advanceTimersByTime(16 * 40)
    expect(stage.scrollLeft).toBeGreaterThan(0)
    expect(harness.onPreview).toHaveBeenLastCalledWith('moved-state', 'drag-key')
    window.dispatchEvent(pointerEvent('pointerup', 390, 80))
    vi.advanceTimersByTime(80)
    expectClean(ledger)
  })

  it('chooses correctly at supported zoom levels with off-center grips and different card widths', async () => {
    const zoomLevels = [0.4, 0.85, 1, 1.15, 1.5]
    for (const zoom of zoomLevels) {
      const host = document.createElement('div')
      const source = document.createElement('div')
      const dragKey = 'drag-key'
      source.setAttribute('data-drag-id', dragKey)
      host.append(source)
      document.body.append(host)
      const hostLeft = 50
      const hostTop = 30
      const hostRect = makeRect(hostLeft, hostTop, 800 * zoom, 600 * zoom)
      const sourceRect = makeRect(hostLeft + 120 * zoom, hostTop + 80 * zoom, 200 * zoom, 60 * zoom)
      const slotLayout = new Map<string, { readonly left: number; readonly width: number }>([
        ['O', { left: 20, width: 240 }],
        ['A', { left: 120, width: 200 }],
        ['B', { left: 520, width: 180 }],
      ])
      vi.spyOn(host, 'getBoundingClientRect').mockReturnValue(hostRect)
      vi.spyOn(source, 'getBoundingClientRect').mockReturnValue(sourceRect)
      const rectSpy = vi
        .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
        .mockImplementation(function (this: HTMLElement) {
          if (this.getAttribute('aria-hidden') === 'true') {
            return makeRect(-10000, 0, 800, 600)
          }
          if (this.closest('[aria-hidden="true"]') !== null) {
            const slot = this.getAttribute('data-test-slot') ?? ''
            const layout = slotLayout.get(slot) ?? { left: 0, width: 200 }
            return makeRect(-10000 + layout.left, 80, layout.width, 60)
          }
          if (this === host) {
            return hostRect
          }
          if (this === source) {
            return sourceRect
          }
          return makeRect(0, 0, 0, 0)
        })
      const candidates: readonly Candidate<{ readonly id: string }, string>[] = [
        { id: 'slot-o', label: 'O', move: null, state: () => 'O' },
        { id: 'slot-a', label: 'A', move: { id: 'A' }, state: () => 'A' },
        { id: 'slot-b', label: 'B', move: { id: 'B' }, state: () => 'B' },
      ]
      const onPreview = vi.fn()
      const onCommit = vi.fn()
      const onCancel = vi.fn()
      const gripX = 155
      const gripY = 18
      startDeclarativeDrag({
        event: pointerEvent(
          'pointerdown',
          sourceRect.left + gripX * zoom,
          sourceRect.top + gripY * zoom,
        ),
        sourceEl: source,
        hostEl: host,
        dragKey,
        candidates,
        sampler: createDomSampler<{ readonly id: string }, string>({
          hostEl: host,
          dragKey,
          zoom: () => zoom,
          renderCandidate: (state) => (
            <div data-drag-id={dragKey} data-test-slot={state}>
              {state}
            </div>
          ),
        }),
        dragSpec: d.closest(candidates, { stickiness: 6 }).withFloating().whenOutside('origin'),
        zoom,
        onPreview,
        onCommit,
        onCancel,
      })
      const clientFor = (slot: string) => {
        const layout = slotLayout.get(slot)
        if (layout === undefined) {
          throw new Error(`Missing slot ${slot}`)
        }
        return {
          x: hostLeft + (layout.left + gripX) * zoom,
          y: hostTop + (80 + gripY) * zoom,
        }
      }
      const b = clientFor('B')
      window.dispatchEvent(pointerEvent('pointermove', b.x, b.y))
      await flushMicrotasks()
      expect(onPreview, `zoom ${zoom}`).toHaveBeenLastCalledWith('B', dragKey)
      const a = clientFor('A')
      window.dispatchEvent(pointerEvent('pointermove', a.x, a.y))
      await flushMicrotasks()
      expect(onPreview, `zoom ${zoom}`).toHaveBeenLastCalledWith('A', dragKey)
      window.dispatchEvent(pointerEvent('pointerup', a.x, a.y))
      expect(onCommit, `zoom ${zoom}`).toHaveBeenCalledWith('A', { id: 'A' })
      vi.advanceTimersByTime(80)
      rectSpy.mockRestore()
      expectClean(ledger)
      host.remove()
    }
  })

  it('fast-check: cancellation races have one terminal transition, commit equals last shown, and clean resources', async () => {
    type Action =
      | 'resolve'
      | 'move'
      | 'up-inside'
      | 'up-outside'
      | 'cancel'
      | 'escape'
      | 'dispose'
      | 'owner-abort'
    const actionArb: fc.Arbitrary<Action> = fc.constantFrom<Action>(
      'resolve',
      'move',
      'up-inside',
      'up-outside',
      'cancel',
      'escape',
      'dispose',
      'owner-abort',
    )
    await fc.assert(
      fc.asyncProperty(fc.array(actionArb, { maxLength: 8 }), async (actions) => {
        const deferred = deferredSampler()
        const host = document.createElement('div')
        const source = document.createElement('button')
        source.setAttribute('data-drag-id', 'drag-key')
        host.append(source)
        document.body.append(host)
        vi.spyOn(host, 'getBoundingClientRect').mockReturnValue(makeRect(0, 0, 600, 200))
        vi.spyOn(source, 'getBoundingClientRect').mockReturnValue(makeRect(0, 0, 200, 60))
        const owner = new AbortController()
        let captured = false
        const setCapture = vi.fn(() => {
          captured = true
        })
        const releaseCapture = vi.fn(() => {
          captured = false
        })
        Object.assign(host, {
          setPointerCapture: setCapture,
          hasPointerCapture: () => captured,
          releasePointerCapture: releaseCapture,
        })
        let lastPreviewState: string | undefined
        const onPreview = vi.fn((state: string) => {
          lastPreviewState = state
        })
        const onCommit = vi.fn()
        const onCancel = vi.fn()
        let committed = 0
        let cancelled = 0
        onCommit.mockImplementation(() => {
          committed += 1
        })
        onCancel.mockImplementation(() => {
          cancelled += 1
        })
        const candidates = [
          { id: 'origin', label: 'Origin', move: null, state: () => 'origin-state' },
          { id: 'moved', label: 'Moved', move: { id: 'moved' }, state: () => 'moved-state' },
        ] as const
        const dispose = startDeclarativeDrag({
          event: pointerEvent('pointerdown', 50, 30),
          sourceEl: source,
          hostEl: host,
          dragKey: 'drag-key',
          candidates,
          sampler: deferred.sampler,
          dragSpec: d.closest(candidates, { stickiness: 6 }).withFloating().whenOutside('origin'),
          signal: owner.signal,
          onPreview,
          onCommit,
          onCancel,
        })
        window.dispatchEvent(pointerEvent('pointermove', 350, 30))
        for (const action of actions) {
          if (action === 'resolve') {
            deferred.resolve(
              new Map([
                ['origin', { x: 50, y: 30 }],
                ['moved', { x: 350, y: 30 }],
              ]),
            )
            await flushMicrotasks()
          } else if (action === 'move') {
            window.dispatchEvent(pointerEvent('pointermove', 60, 30))
          } else if (action === 'up-inside') {
            window.dispatchEvent(pointerEvent('pointerup', 350, 30))
          } else if (action === 'up-outside') {
            window.dispatchEvent(pointerEvent('pointerup', -50, 30))
          } else if (action === 'cancel') {
            window.dispatchEvent(pointerEvent('pointercancel', 350, 30))
          } else if (action === 'escape') {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
          } else if (action === 'dispose') {
            dispose()
          } else {
            owner.abort()
          }
        }
        dispose()
        if (deferred.resolve !== undefined) {
          deferred.resolve(
            new Map([
              ['origin', { x: 50, y: 30 }],
              ['moved', { x: 350, y: 30 }],
            ]),
          )
        }
        await flushMicrotasks()
        vi.advanceTimersByTime(80)
        expect(committed + cancelled).toBeLessThanOrEqual(1)
        expect(committed).toBeLessThanOrEqual(1)
        expect(cancelled).toBeLessThanOrEqual(1)
        if (committed === 1) {
          expect(lastPreviewState).toBe('moved-state')
          expect(onCommit).toHaveBeenCalledWith(lastPreviewState, { id: 'moved' })
        }
        expect(captured).toBe(false)
        expect(ledger.listeners).toEqual([])
        expect(ledger.pendingTimeouts).toBe(0)
        expect(ledger.pendingFrames).toBe(0)
        expect(document.querySelector('[data-drag-floating="true"]')).toBeNull()
        host.remove()
      }),
      { numRuns: 80, seed: 20261215 },
    )
  })

  it.each([0.85, 1, 1.15] as const)(
    'resets absolute inline positioning on floating clones and sizes wrapper at zoom %s',
    async (zoom) => {
      const host = document.createElement('div')
      const source = document.createElement('article')
      source.setAttribute('data-drag-id', 'drag-key')
      source.setAttribute('data-dragging', 'true')
      Object.assign(source.style, {
        position: 'absolute',
        left: '407px',
        top: '340px',
        right: '12px',
        bottom: '8px',
        margin: '16px',
        transform: 'translate3d(10px, 20px, 0)',
        width: '391px',
        height: '140px',
      })
      source.textContent = 'Post the transfer'
      host.append(source)
      document.body.append(host)
      const sourceRect = makeRect(200, 180, 391 * zoom, 140 * zoom)
      vi.spyOn(host, 'getBoundingClientRect').mockReturnValue(makeRect(0, 0, 1000, 800))
      vi.spyOn(source, 'getBoundingClientRect').mockReturnValue(sourceRect)
      const candidates: readonly Candidate<{ readonly id: string }, string>[] = [
        { id: 'origin', label: 'Origin', move: null, state: () => 'origin' },
        { id: 'moved', label: 'Moved', move: { id: 'moved' }, state: () => 'moved' },
      ]
      const onEnd = vi.fn()
      startDeclarativeDrag({
        event: pointerEvent('pointerdown', 240, 210),
        sourceEl: source,
        hostEl: host,
        dragKey: 'drag-key',
        candidates,
        sampler: {
          prepare: () =>
            Promise.resolve(
              new Map([
                ['origin', { x: 240, y: 210 }],
                ['moved', { x: 600, y: 210 }],
              ]),
            ),
        },
        dragSpec: d.closest(candidates, { stickiness: 6 }).withFloating().whenOutside('origin'),
        zoom,
        onPreview: vi.fn(),
        onCommit: vi.fn(),
        onCancel: vi.fn(),
        onEnd,
      })
      window.dispatchEvent(pointerEvent('pointermove', 260, 210))
      const floating = document.querySelector<HTMLElement>('[data-drag-floating="true"]')
      expect(floating).not.toBeNull()
      expect(floating!.getAttribute('aria-hidden')).toBe('true')
      expect(floating!.hasAttribute('inert')).toBe(true)
      expect(Number.parseFloat(floating!.style.width)).toBeCloseTo(391, 2)
      expect(Number.parseFloat(floating!.style.height)).toBeCloseTo(140, 2)
      expect(floating!.style.padding).toBe('0px')
      const clone = floating!.firstElementChild as HTMLElement
      expect(clone).not.toBeNull()
      expect(clone.style.position).toBe('relative')
      expect(clone.style.left).toBe('')
      expect(clone.style.top).toBe('')
      expect(clone.style.right).toBe('')
      expect(clone.style.bottom).toBe('')
      expect(clone.style.margin).toBe('0px')
      expect(clone.style.transform).toBe('')
      expect(clone.style.width).toBe('100%')
      expect(clone.style.height).toBe('100%')
      expect(clone.getAttribute('data-dragging')).toBeNull()
      expect(clone.getAttribute('data-drag-id')).toBeNull()
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      await flushMicrotasks()
      expect(onEnd).toHaveBeenCalledTimes(1)
      expectClean(ledger)
      host.remove()
    },
  )

  it('calls onEnd on click below threshold so callers can clear drag session state', () => {
    const onEnd = vi.fn()
    const host = document.createElement('div')
    const source = document.createElement('button')
    source.setAttribute('data-drag-id', 'drag-key')
    host.append(source)
    document.body.append(host)
    vi.spyOn(host, 'getBoundingClientRect').mockReturnValue(makeRect(0, 0, 600, 200))
    vi.spyOn(source, 'getBoundingClientRect').mockReturnValue(makeRect(0, 0, 200, 60))
    const candidates: readonly Candidate<{ readonly id: string }, string>[] = [
      { id: 'origin', label: 'Origin', move: null, state: () => 'origin' },
      { id: 'moved', label: 'Moved', move: { id: 'moved' }, state: () => 'moved' },
    ]
    startDeclarativeDrag({
      event: pointerEvent('pointerdown', 50, 30),
      sourceEl: source,
      hostEl: host,
      dragKey: 'drag-key',
      candidates,
      sampler: { prepare: () => Promise.resolve(new Map()) },
      dragSpec: d.closest(candidates).withFloating(),
      onPreview: vi.fn(),
      onCommit: vi.fn(),
      onCancel: vi.fn(),
      onEnd,
    })
    window.dispatchEvent(pointerEvent('pointerup', 51, 30))
    expect(onEnd).toHaveBeenCalledTimes(1)
    expectClean(ledger)
    host.remove()
  })

  it.each(['dispose', 'owner-abort'] as const)(
    'calls onEnd symmetrically once on %s termination and removes the floating clone',
    (mode) => {
      const onEnd = vi.fn()
      const onCommit = vi.fn()
      const onCancel = vi.fn()
      const owner = new AbortController()
      const host = document.createElement('div')
      const source = document.createElement('button')
      source.setAttribute('data-drag-id', 'drag-key')
      host.append(source)
      document.body.append(host)
      vi.spyOn(host, 'getBoundingClientRect').mockReturnValue(makeRect(0, 0, 600, 200))
      vi.spyOn(source, 'getBoundingClientRect').mockReturnValue(makeRect(0, 0, 200, 60))
      const candidates: readonly Candidate<{ readonly id: string }, string>[] = [
        { id: 'origin', label: 'Origin', move: null, state: () => 'origin' },
        { id: 'moved', label: 'Moved', move: { id: 'moved' }, state: () => 'moved' },
      ]
      const dispose = startDeclarativeDrag({
        event: pointerEvent('pointerdown', 50, 30),
        sourceEl: source,
        hostEl: host,
        dragKey: 'drag-key',
        candidates,
        sampler: {
          prepare: () =>
            Promise.resolve(
              new Map([
                ['origin', { x: 50, y: 30 }],
                ['moved', { x: 350, y: 30 }],
              ]),
            ),
        },
        dragSpec: d.closest(candidates).withFloating(),
        signal: owner.signal,
        onPreview: vi.fn(),
        onCommit,
        onCancel,
        onEnd,
      })
      window.dispatchEvent(pointerEvent('pointermove', 350, 30))
      expect(document.querySelector('[data-drag-floating="true"]')).not.toBeNull()
      if (mode === 'dispose') {
        dispose()
        dispose()
      } else {
        owner.abort()
        dispose()
      }
      expect(onEnd).toHaveBeenCalledTimes(1)
      expect(onCommit).not.toHaveBeenCalled()
      expect(onCancel).not.toHaveBeenCalled()
      expect(document.querySelector('[data-drag-floating="true"]')).toBeNull()
      expectClean(ledger)
      host.remove()
    },
  )

  it('ignores pointermove, pointerup, and pointercancel from a secondary touch pointerId', async () => {
    const host = document.createElement('div')
    const source = document.createElement('button')
    source.setAttribute('data-drag-id', 'drag-key')
    host.append(source)
    document.body.append(host)
    vi.spyOn(host, 'getBoundingClientRect').mockReturnValue(makeRect(0, 0, 600, 200))
    vi.spyOn(source, 'getBoundingClientRect').mockReturnValue(makeRect(0, 0, 200, 60))
    const candidates: readonly Candidate<{ readonly id: string }, string>[] = [
      { id: 'origin', label: 'Origin', move: null, state: () => 'origin' },
      { id: 'moved', label: 'Moved', move: { id: 'moved' }, state: () => 'moved' },
    ]
    const onPreview = vi.fn()
    const onCommit = vi.fn()
    const onCancel = vi.fn()
    const onEnd = vi.fn()
    const touchEvent = (type: string, x: number, y: number, pointerId: number) =>
      new PointerEvent(type, {
        clientX: x,
        clientY: y,
        button: 0,
        pointerId,
        bubbles: true,
        cancelable: true,
      })

    startDeclarativeDrag({
      event: touchEvent('pointerdown', 50, 30, 1),
      sourceEl: source,
      hostEl: host,
      dragKey: 'drag-key',
      candidates,
      sampler: {
        prepare: () =>
          Promise.resolve(
            new Map([
              ['origin', { x: 50, y: 30 }],
              ['moved', { x: 350, y: 30 }],
            ]),
          ),
      },
      dragSpec: d.closest(candidates).withFloating(),
      onPreview,
      onCommit,
      onCancel,
      onEnd,
    })

    // Secondary touch (pointerId=2) cannot start, move, cancel, or release the active drag.
    window.dispatchEvent(touchEvent('pointermove', 350, 30, 2))
    window.dispatchEvent(touchEvent('pointercancel', 350, 30, 2))
    window.dispatchEvent(touchEvent('pointerup', 350, 30, 2))
    expect(onPreview).not.toHaveBeenCalled()
    expect(onCommit).not.toHaveBeenCalled()
    expect(onCancel).not.toHaveBeenCalled()
    expect(onEnd).not.toHaveBeenCalled()

    // Primary touch (pointerId=1) starts drag; secondary touch still ignored mid-drag.
    window.dispatchEvent(touchEvent('pointermove', 350, 30, 1))
    await Promise.resolve()
    window.dispatchEvent(touchEvent('pointermove', 50, 30, 2))
    window.dispatchEvent(touchEvent('pointercancel', 50, 30, 2))
    window.dispatchEvent(touchEvent('pointerup', 50, 30, 2))
    expect(onCommit).not.toHaveBeenCalled()
    expect(onCancel).not.toHaveBeenCalled()

    // Primary touch (pointerId=1) releases and commits cleanly.
    window.dispatchEvent(touchEvent('pointerup', 350, 30, 1))
    expect(onCommit).toHaveBeenCalledTimes(1)
    expect(onCommit).toHaveBeenCalledWith('moved', { id: 'moved' })
    expect(onCancel).not.toHaveBeenCalled()
    expect(onEnd).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(80)
    expectClean(ledger)
    host.remove()
  })
})
