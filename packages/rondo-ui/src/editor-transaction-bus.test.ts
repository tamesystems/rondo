import { describe, expect, it, vi } from 'vite-plus/test'

import {
  createEditorTransactionBus,
  createGestureDisposableScope,
} from './editor-transaction-bus.ts'

describe('GC-13.3 (M10 E4/E5/E6): Unified Editor Transaction Bus & Gesture Disposable Scope', () => {
  it('GC-13.3: enforces stale-ticket refusal (E4), canonical no-op suppression (E6), and single-step undo/redo', () => {
    const bus = createEditorTransactionBus({
      initialDoc: { title: 'Order Flow', steps: ['A', 'B'] },
    })

    const t0 = bus.captureTicket()
    expect(t0.revision).toBe(0)

    // E6: Canonical no-op does NOT bump revision or pollute undo stack.
    const noop = bus.commit({
      baseRevision: t0.revision,
      label: 'Identity edit',
      apply: (doc) => ({ title: doc.title, steps: [...doc.steps] }),
    })
    expect(noop.kind).toBe('noop')
    expect(bus.revision()).toBe(0)
    expect(bus.historyDepth()).toBe(0)

    // Valid commit advances revision and pushes 1 undo entry.
    const applied = bus.commit({
      baseRevision: t0.revision,
      label: 'Add step C',
      apply: (doc) => ({ ...doc, steps: [...doc.steps, 'C'] }),
    })
    expect(applied.kind).toBe('applied')
    expect(bus.revision()).toBe(1)
    expect(bus.currentDoc().steps).toEqual(['A', 'B', 'C'])
    expect(bus.historyDepth()).toBe(1)

    // E4: Reusing stale ticket t0 is refused without mutating doc or revision.
    const stale = bus.commit({
      baseRevision: t0.revision,
      label: 'Stale drop',
      apply: (doc) => ({ ...doc, steps: ['STALE'] }),
    })
    expect(stale.kind).toBe('rejected')
    if (stale.kind === 'rejected') {
      expect(stale.reason).toBe('stale-ticket')
    }
    expect(bus.revision()).toBe(1)
    expect(bus.currentDoc().steps).toEqual(['A', 'B', 'C'])

    // Undo and redo restore exact document states.
    expect(bus.undo().doc.steps).toEqual(['A', 'B'])
    expect(bus.redo().doc.steps).toEqual(['A', 'B', 'C'])
  })

  it('GC-13.3: leaves zero leaked resources after gesture disposal across every ending (E5)', () => {
    const scope = createGestureDisposableScope()
    const order: string[] = []
    const onAbort = vi.fn(() => order.push('abort'))
    scope.signal.addEventListener('abort', onAbort)

    scope.track(() => order.push('remove-click-suppressor'))
    scope.track(() => order.push('clear-flip-style'))
    expect(scope.activeResourceCount()).toBe(2)

    scope.dispose()
    expect(scope.disposed()).toBe(true)
    expect(scope.activeResourceCount()).toBe(0)
    expect(scope.signal.aborted).toBe(true)
    expect(onAbort).toHaveBeenCalledTimes(1)
    expect(order).toEqual(['abort', 'clear-flip-style', 'remove-click-suppressor'])

    // Idempotent second dispose & late track runs immediately without leaking.
    const lateCleanup = vi.fn()
    scope.dispose()
    scope.track(lateCleanup)
    expect(lateCleanup).toHaveBeenCalledTimes(1)
    expect(scope.activeResourceCount()).toBe(0)
  })
})
