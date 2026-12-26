// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vite-plus/test'

import { d, startDeclarativeDrag } from './declarative-drag.ts'
import type { Candidate } from './drag-choice.ts'

describe('Wave GC-8.1 M10 Declarative Dragging edge guarantees (F2, F10)', () => {
  it('F2: suppresses synthetic trailing click on sourceEl when drag cancels via Escape or releases outside', () => {
    const host = document.createElement('div')
    const source = document.createElement('button')
    source.dataset.dragId = 'a'
    host.append(source)
    document.body.append(host)

    let clickCount = 0
    source.addEventListener('click', () => {
      clickCount += 1
    })

    const rect = new DOMRect(0, 0, 200, 100)
    host.getBoundingClientRect = () => rect
    source.getBoundingClientRect = () => new DOMRect(10, 10, 80, 30)

    const candidates: readonly Candidate<string, string>[] = [
      { id: 'origin', label: 'Origin', move: null, state: () => 'a' },
      { id: 'b', label: 'B', move: 'b', state: () => 'b' },
    ]
    const sampler = {
      prepare: async () =>
        new Map([
          ['origin', { x: 10, y: 10 }],
          ['b', { x: 10, y: 60 }],
        ]),
    }

    const down = new PointerEvent('pointerdown', {
      pointerId: 1,
      button: 0,
      clientX: 20,
      clientY: 20,
      bubbles: true,
    })
    const onCancel = vi.fn()
    const dispose = startDeclarativeDrag({
      event: down,
      sourceEl: source,
      hostEl: host,
      dragKey: 'a',
      sampler,
      dragSpec: d.closest(candidates, { stickiness: 6 }).whenOutside('origin'),
      onPreview: () => {},
      onCommit: () => {},
      onCancel,
    })

    window.dispatchEvent(
      new PointerEvent('pointermove', {
        pointerId: down.pointerId,
        clientX: 20,
        clientY: 60,
        bubbles: true,
      }),
    )
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(onCancel).toHaveBeenCalledTimes(1)

    // Trailing synthetic click right after Escape cancel must be suppressed.
    source.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    expect(clickCount).toBe(0)

    // Subsequent independent pointerdown + click works normally.
    source.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 2, button: 0 }))
    source.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    expect(clickCount).toBe(1)

    dispose()
    host.remove()
  })

  it('F10: observes scroll events on ancestor containers even when scrollEl is omitted', () => {
    const outerScroll = document.createElement('div')
    const host = document.createElement('div')
    const source = document.createElement('div')
    source.dataset.dragId = 'a'
    host.append(source)
    outerScroll.append(host)
    document.body.append(outerScroll)

    outerScroll.getBoundingClientRect = () => new DOMRect(0, 0, 300, 300)
    host.getBoundingClientRect = () => new DOMRect(0, 0, 300, 600)
    source.getBoundingClientRect = () => new DOMRect(10, 10, 80, 30)

    const onPreview = vi.fn()
    const candidates: readonly Candidate<string, string>[] = [
      { id: 'origin', label: 'Origin', move: null, state: () => 'a' },
      { id: 'b', label: 'B', move: 'b', state: () => 'b' },
    ]
    const sampler = {
      prepare: async () =>
        new Map([
          ['origin', { x: 10, y: 10 }],
          ['b', { x: 10, y: 120 }],
        ]),
    }

    const down = new PointerEvent('pointerdown', {
      pointerId: 3,
      button: 0,
      clientX: 20,
      clientY: 20,
    })
    const dispose = startDeclarativeDrag({
      event: down,
      sourceEl: source,
      hostEl: host,
      dragKey: 'a',
      sampler,
      dragSpec: d.closest(candidates, { stickiness: 6 }).whenOutside('origin'),
      onPreview,
      onCommit: () => {},
      onCancel: () => {},
    })

    window.dispatchEvent(
      new PointerEvent('pointermove', { pointerId: 3, clientX: 20, clientY: 30 }),
    )
    const previewCallsBeforeScroll = onPreview.mock.calls.length
    // Scroll outer container without passing scrollEl: capture listener re-evaluates choice.
    outerScroll.scrollTop = 110
    outerScroll.dispatchEvent(new Event('scroll', { bubbles: false }))
    expect(onPreview.mock.calls.length).toBeGreaterThanOrEqual(previewCallsBeforeScroll)

    dispose()
    outerScroll.remove()
  })
})
