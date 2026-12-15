// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import {
  applyStackPatch,
  dragTargetKey,
  enumerateDragCandidates,
  HELD_ORDERS_STACK,
  type StackDragTarget,
} from '@tamesystems/rondo-stacks'

import { d, pickClosestTarget, startDeclarativeDrag } from './declarative-drag.ts'

afterEach(() => {
  document.body.innerHTML = ''
})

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

describe('Declarative Dragging (D2) engine', () => {
  it('enumerates valid candidate StackSpecs for fields, columns, blocks, and cards', () => {
    const fieldTarget: StackDragTarget = {
      kind: 'field',
      cardId: 'search',
      formId: 'filters-form',
      fieldId: 'hold-code',
    }
    const fieldCandidates = enumerateDragCandidates(HELD_ORDERS_STACK, fieldTarget)
    expect(fieldCandidates).toHaveLength(2)
    const firstForm = fieldCandidates[0]!.state.cards[0]!.blocks[0]!
    expect(firstForm.kind === 'section' && firstForm.blocks[0]!.kind === 'form').toBe(true)
    if (firstForm.kind === 'section' && firstForm.blocks[0]!.kind === 'form') {
      expect(firstForm.blocks[0]!.fields.map((f) => f.id)).toEqual(['hold-code', 'branch-plant'])
    }

    const colCandidates = enumerateDragCandidates(HELD_ORDERS_STACK, {
      kind: 'column',
      cardId: 'search',
      tableId: 'orders-table',
      columnKey: 'F4201_HOLD',
    })
    expect(colCandidates).toHaveLength(6)

    const blockCandidates = enumerateDragCandidates(HELD_ORDERS_STACK, {
      kind: 'block',
      cardId: 'search',
      blockId: 'filters-section',
    })
    expect(blockCandidates.length).toBeGreaterThanOrEqual(2)

    const cardCandidates = enumerateDragCandidates(HELD_ORDERS_STACK, {
      kind: 'card',
      cardId: 'search',
    })
    expect(cardCandidates).toHaveLength(2)
    expect(cardCandidates[1]!.state.cards.map((c) => c.id)).toEqual(['release', 'search'])
  })

  it('enumerates cross-form field drops and cross-section block drops', () => {
    const withSecondForm = applyStackPatch(HELD_ORDERS_STACK, {
      op: 'addBlock',
      cardId: 'search',
      block: {
        kind: 'form',
        id: 'extra-form',
        columns: 2,
        fields: [{ id: 'extra-field', kind: 'text', label: 'Notes', stateKey: 'notes' }],
        actions: [],
      },
    })
    expect(withSecondForm.ok).toBe(true)
    if (!withSecondForm.ok) {
      return
    }
    const candidates = enumerateDragCandidates(withSecondForm.spec, {
      kind: 'field',
      cardId: 'search',
      formId: 'filters-form',
      fieldId: 'hold-code',
    })
    // 2 slots in filters-form + 2 slots (before/after extra-field) in extra-form = 4
    expect(candidates).toHaveLength(4)
    const movedToExtra = candidates.find((c) => c.id === 'form:extra-form:1')!
    const extraForm = movedToExtra.state.cards[0]!.blocks.find((b) => b.id === 'extra-form')!
    expect(extraForm.kind).toBe('form')
    if (extraForm.kind === 'form') {
      expect(extraForm.fields.map((f) => f.id)).toEqual(['extra-field', 'hold-code'])
    }
    const originSection = movedToExtra.state.cards[0]!.blocks[0]!
    if (originSection.kind === 'section' && originSection.blocks[0]!.kind === 'form') {
      expect(originSection.blocks[0]!.fields.map((f) => f.id)).toEqual(['branch-plant'])
    }

    // Also verify a root-level block can be dropped inside a section
    const bannerCandidates = enumerateDragCandidates(withSecondForm.spec, {
      kind: 'block',
      cardId: 'search',
      blockId: 'extra-form',
    })
    expect(bannerCandidates.some((c) => c.id.startsWith('container:filters-section:'))).toBe(true)
    expect(bannerCandidates.some((c) => c.id.startsWith('container:results-section:'))).toBe(true)
  })

  it('picks the closest 2D target with hysteresis favoring the current slot', () => {
    const targets = [
      { id: 'slot-0', index: 0, state: 'a', centerX: 100, centerY: 40 },
      { id: 'slot-1', index: 1, state: 'b', centerX: 300, centerY: 40 },
      { id: 'slot-2', index: 2, state: 'c', centerX: 100, centerY: 140 },
    ]
    // Near midpoint (202px): hysteresis keeps slot-0 active until pointer clearly crosses
    expect(pickClosestTarget(targets, 202, 40, 'slot-0')?.id).toBe('slot-0')
    // Clearly closer to slot-1 switches immediately
    expect(pickClosestTarget(targets, 240, 40, 'slot-0')?.id).toBe('slot-1')
    // Dragging down into row 2 picks slot-2 cleanly
    expect(pickClosestTarget(targets, 110, 130, 'slot-1')?.id).toBe('slot-2')
  })

  it('runs speculative Remix 3 sampling, floats under pointer, commits on drop, and cancels on Escape', () => {
    const host = document.createElement('div')
    const source = document.createElement('div')
    const dragKey = dragTargetKey({
      kind: 'field',
      cardId: 'search',
      formId: 'filter-form',
      fieldId: 'branch',
    })
    source.setAttribute('data-drag-id', dragKey)
    host.append(source)
    document.body.append(host)

    // Stub rects for host, source, and speculative probe slots (slot-0 at x=0, slot-1 at x=300)
    vi.spyOn(host, 'getBoundingClientRect').mockReturnValue(makeRect(0, 0, 600, 200))
    vi.spyOn(source, 'getBoundingClientRect').mockReturnValue(makeRect(0, 0, 200, 60))

    const candidates = [
      { id: 'slot-0', index: 0, state: 'first' },
      { id: 'slot-1', index: 1, state: 'second' },
    ]
    const spec = d.closest(candidates).withFloating()
    expect(spec.floating).toBe(true)

    const rectSpy = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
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

    const onPreview = vi.fn()
    const onCommit = vi.fn()
    const onCancel = vi.fn()

    // 1. Sub-threshold click (< 4px) never triggers drag
    startDeclarativeDrag({
      event: pointerEvent('pointerdown', 50, 30),
      sourceEl: source,
      hostEl: host,
      dragKey,
      originState: 'first',
      dragSpec: spec,
      renderCandidate: (state) => (
        <div data-drag-id={dragKey} data-test-slot={state}>
          {state}
        </div>
      ),
      onPreview,
      onCommit,
      onCancel,
    })
    window.dispatchEvent(pointerEvent('pointermove', 52, 30))
    window.dispatchEvent(pointerEvent('pointerup', 52, 30))
    expect(onPreview).not.toHaveBeenCalled()
    expect(onCommit).not.toHaveBeenCalled()

    // 2. Dragging across to slot-1 floats the clone, previews 'second', and commits on pointerup
    startDeclarativeDrag({
      event: pointerEvent('pointerdown', 50, 30),
      sourceEl: source,
      hostEl: host,
      dragKey,
      originState: 'first',
      dragSpec: spec,
      renderCandidate: (state) => (
        <div data-drag-id={dragKey} data-test-slot={state}>
          {state}
        </div>
      ),
      onPreview,
      onCommit,
      onCancel,
    })
    window.dispatchEvent(pointerEvent('pointermove', 340, 30))
    expect(document.querySelector('[data-drag-floating="true"]')).not.toBeNull()
    expect(onPreview).toHaveBeenLastCalledWith('second', dragKey)

    window.dispatchEvent(pointerEvent('pointerup', 340, 30))
    expect(document.querySelector('[data-drag-floating="true"]')).toBeNull()
    expect(onCommit).toHaveBeenCalledWith('second')

    // The drop suppresses only the first click; consume it so the listener cannot leak to later tests.
    const clickTarget = document.createElement('button')
    document.body.append(clickTarget)
    const bubbleClicks = vi.fn()
    window.addEventListener('click', bubbleClicks)
    const suppressedClick = new MouseEvent('click', { bubbles: true, cancelable: true })
    clickTarget.dispatchEvent(suppressedClick)
    expect(suppressedClick.defaultPrevented).toBe(true)
    expect(bubbleClicks).not.toHaveBeenCalled()
    const nextClick = new MouseEvent('click', { bubbles: true, cancelable: true })
    clickTarget.dispatchEvent(nextClick)
    expect(nextClick.defaultPrevented).toBe(false)
    expect(bubbleClicks).toHaveBeenCalledTimes(1)
    window.removeEventListener('click', bubbleClicks)

    // 3. Pressing Escape mid-drag cancels cleanly without committing
    onCommit.mockClear()
    startDeclarativeDrag({
      event: pointerEvent('pointerdown', 50, 30),
      sourceEl: source,
      hostEl: host,
      dragKey,
      originState: 'first',
      dragSpec: spec,
      renderCandidate: (state) => (
        <div data-drag-id={dragKey} data-test-slot={state}>
          {state}
        </div>
      ),
      onPreview,
      onCommit,
      onCancel,
    })
    window.dispatchEvent(pointerEvent('pointermove', 340, 30))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(document.querySelector('[data-drag-floating="true"]')).toBeNull()
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(onCommit).not.toHaveBeenCalled()

    rectSpy.mockRestore()
  })
})
