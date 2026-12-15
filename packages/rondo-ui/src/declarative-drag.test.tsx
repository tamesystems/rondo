// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'

import {
  d,
  startDeclarativeDrag,
  type DragCandidate,
  type StartDragOptions,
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
  readonly options: StartDragOptions<string>
  readonly onPreview: ReturnType<typeof vi.fn>
  readonly onCommit: ReturnType<typeof vi.fn>
  readonly onCancel: ReturnType<typeof vi.fn>
}

function makeHarness(overrides?: {
  readonly renderCandidate?: StartDragOptions<string>['renderCandidate']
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
  const candidates: readonly DragCandidate<string>[] = [
    { id: 'slot-1', index: 0, state: 'first' },
    { id: 'slot-2', index: 1, state: 'second' },
  ]
  const onPreview = vi.fn()
  const onCommit = vi.fn()
  const onCancel = vi.fn()
  const options: StartDragOptions<string> = {
    event: pointerEvent('pointerdown', 50, 30),
    sourceEl: source,
    hostEl: host,
    dragKey,
    originState: 'first',
    dragSpec: d.closest(candidates).withFloating(),
    renderCandidate:
      overrides?.renderCandidate ??
      ((state) => (
        <div data-drag-id={dragKey} data-test-slot={state}>
          {state}
        </div>
      )),
    onPreview,
    onCommit,
    onCancel,
  }
  if (overrides?.signal !== undefined) {
    return {
      options: { ...options, signal: overrides.signal } as StartDragOptions<string>,
      onPreview,
      onCommit,
      onCancel,
    }
  }
  return { options, onPreview, onCommit, onCancel }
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
    const { options, onCommit, onCancel } = makeHarness()
    startDeclarativeDrag(options)
    window.dispatchEvent(pointerEvent('pointermove', 52, 30))
    window.dispatchEvent(pointerEvent('pointerup', 52, 30))
    expect(onCommit).not.toHaveBeenCalled()
    expect(onCancel).not.toHaveBeenCalled()
    expectClean(ledger)
  })

  it('leaves the ledger clean after candidate sampling fails', () => {
    const { options, onCommit, onCancel } = makeHarness({
      renderCandidate: () => <div data-test-slot="missing" />,
    })
    startDeclarativeDrag(options)
    window.dispatchEvent(pointerEvent('pointermove', 100, 30))
    expect(onCommit).not.toHaveBeenCalled()
    expect(onCancel).not.toHaveBeenCalled()
    expectClean(ledger)
  })

  it('leaves the ledger clean after a drop and click-suppression expiry, and a later Escape invokes nothing', () => {
    const { options, onCommit, onCancel } = makeHarness()
    startDeclarativeDrag(options)
    window.dispatchEvent(pointerEvent('pointermove', 340, 30))
    window.dispatchEvent(pointerEvent('pointerup', 340, 30))
    expect(onCommit).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(80)
    expectClean(ledger)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(onCancel).not.toHaveBeenCalled()
  })

  it('leaves the ledger clean after Escape and later Escape does nothing', () => {
    const { options, onCommit, onCancel } = makeHarness()
    startDeclarativeDrag(options)
    window.dispatchEvent(pointerEvent('pointermove', 340, 30))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(onCommit).not.toHaveBeenCalled()
    expectClean(ledger)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('leaves the ledger clean after pointercancel', () => {
    const { options, onCommit, onCancel } = makeHarness()
    startDeclarativeDrag(options)
    window.dispatchEvent(pointerEvent('pointermove', 340, 30))
    window.dispatchEvent(pointerEvent('pointercancel', 340, 30))
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(onCommit).not.toHaveBeenCalled()
    expectClean(ledger)
  })

  it('keeps the ledger clean across repeated drag sessions', () => {
    const first = makeHarness()
    startDeclarativeDrag(first.options)
    window.dispatchEvent(pointerEvent('pointermove', 340, 30))
    window.dispatchEvent(pointerEvent('pointerup', 340, 30))
    vi.advanceTimersByTime(80)
    expectClean(ledger)

    const second = makeHarness()
    startDeclarativeDrag(second.options)
    window.dispatchEvent(pointerEvent('pointermove', 340, 30))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expectClean(ledger)
    expect(first.onCommit).toHaveBeenCalledTimes(1)
    expect(second.onCancel).toHaveBeenCalledTimes(1)
  })

  it('cleans up mid-drag through an idempotent disposer without committing or cancelling', () => {
    const { options, onCommit, onCancel } = makeHarness()
    const dispose = startDeclarativeDrag(options) as unknown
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
    const { options, onCommit, onCancel } = makeHarness({ signal: controller.signal })
    startDeclarativeDrag(options)
    window.dispatchEvent(pointerEvent('pointermove', 340, 30))
    controller.abort()
    expect(onCommit).not.toHaveBeenCalled()
    expect(onCancel).not.toHaveBeenCalled()
    expectClean(ledger)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(onCancel).not.toHaveBeenCalled()
  })
})
