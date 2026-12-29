import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { dragTargetKey } from '@tamesystems/rondo-stacks'

import { createDomSampler, d, startDeclarativeDrag, type Candidate } from './declarative-drag.ts'

afterEach(() => {
  document.body.innerHTML = ''
  document.body.style.margin = ''
})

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

describe('Declarative Dragging (D2) engine in real Chromium', () => {
  it('runs speculative Remix 3 sampling, floats under pointer, commits on drop, and cancels on Escape', () => {
    document.body.style.margin = '0'
    const host = document.createElement('div')
    Object.assign(host.style, {
      position: 'relative',
      width: '600px',
      height: '200px',
    })
    const source = document.createElement('div')
    const dragKey = dragTargetKey({
      kind: 'field',
      cardId: 'search',
      formId: 'filter-form',
      fieldId: 'branch',
    })
    source.setAttribute('data-drag-id', dragKey)
    Object.assign(source.style, {
      position: 'absolute',
      left: '0px',
      top: '0px',
      width: '200px',
      height: '60px',
    })
    source.textContent = 'first'
    host.append(source)
    document.body.append(host)

    const hostRect = host.getBoundingClientRect()
    const sourceRect = source.getBoundingClientRect()
    expect(hostRect.width).toBeCloseTo(600, 1)
    expect(sourceRect.width).toBeCloseTo(200, 1)
    expect(sourceRect.height).toBeCloseTo(60, 1)

    const candidates: readonly Candidate<{ readonly id: string }, string>[] = [
      { id: 'slot-0', label: 'Slot 0', move: null, state: () => 'first' },
      { id: 'slot-1', label: 'Slot 1', move: { id: 'slot-1' }, state: () => 'second' },
    ]
    const spec = d.closest(candidates, { stickiness: 6 }).withFloating().whenOutside('origin')
    expect(spec.floating).toBe(true)

    const renderCandidate = (state: string) => (
      <div style={{ position: 'relative', width: '600px', height: '200px' }}>
        <div
          data-drag-id={dragKey}
          data-test-slot={state}
          style={{
            position: 'absolute',
            left: state === 'first' ? '0px' : '300px',
            top: '0px',
            width: '200px',
            height: '60px',
          }}
        >
          {state}
        </div>
      </div>
    )
    const sampler = createDomSampler<{ readonly id: string }, string>({
      hostEl: host,
      dragKey,
      renderCandidate,
    })

    const onPreview = vi.fn()
    const onCommit = vi.fn()
    const onCancel = vi.fn()

    const downX = sourceRect.left + 50
    const downY = sourceRect.top + 30
    const targetX = hostRect.left + 340
    const targetY = hostRect.top + 30

    // 1. Sub-threshold click (< 4px) never triggers drag
    startDeclarativeDrag({
      event: pointerEvent('pointerdown', downX, downY),
      sourceEl: source,
      hostEl: host,
      dragKey,
      candidates,
      sampler,
      dragSpec: spec,
      flip: false,
      onPreview,
      onCommit,
      onCancel,
    })
    window.dispatchEvent(pointerEvent('pointermove', downX + 2, downY))
    window.dispatchEvent(pointerEvent('pointerup', downX + 2, downY))
    expect(onPreview).not.toHaveBeenCalled()
    expect(onCommit).not.toHaveBeenCalled()

    // 2. Dragging across to slot-1 floats the clone, previews 'second', and commits on pointerup
    startDeclarativeDrag({
      event: pointerEvent('pointerdown', downX, downY),
      sourceEl: source,
      hostEl: host,
      dragKey,
      candidates,
      sampler,
      dragSpec: spec,
      flip: false,
      onPreview,
      onCommit,
      onCancel,
    })
    window.dispatchEvent(pointerEvent('pointermove', targetX, targetY))
    expect(document.querySelector('[data-drag-floating="true"]')).not.toBeNull()
    expect(onPreview).toHaveBeenLastCalledWith('second', dragKey)

    window.dispatchEvent(pointerEvent('pointerup', targetX, targetY))
    expect(document.querySelector('[data-drag-floating="true"]')).toBeNull()
    expect(onCommit).toHaveBeenCalledWith('second', { id: 'slot-1' })

    // The drop suppresses only a click on the dragged source element; unrelated clicks pass through.
    const clickTarget = document.createElement('button')
    document.body.append(clickTarget)
    const bubbleClicks = vi.fn()
    window.addEventListener('click', bubbleClicks)
    const unrelatedClick = new MouseEvent('click', { bubbles: true, cancelable: true })
    clickTarget.dispatchEvent(unrelatedClick)
    expect(unrelatedClick.defaultPrevented).toBe(false)
    expect(bubbleClicks).toHaveBeenCalledTimes(1)
    const suppressedClick = new MouseEvent('click', { bubbles: true, cancelable: true })
    source.dispatchEvent(suppressedClick)
    expect(suppressedClick.defaultPrevented).toBe(true)
    expect(bubbleClicks).toHaveBeenCalledTimes(1)
    const nextClick = new MouseEvent('click', { bubbles: true, cancelable: true })
    source.dispatchEvent(nextClick)
    expect(nextClick.defaultPrevented).toBe(false)
    expect(bubbleClicks).toHaveBeenCalledTimes(2)
    window.removeEventListener('click', bubbleClicks)

    // 3. Pressing Escape mid-drag cancels cleanly without committing
    onCommit.mockClear()
    startDeclarativeDrag({
      event: pointerEvent('pointerdown', downX, downY),
      sourceEl: source,
      hostEl: host,
      dragKey,
      candidates,
      sampler,
      dragSpec: spec,
      flip: false,
      onPreview,
      onCommit,
      onCancel,
    })
    window.dispatchEvent(pointerEvent('pointermove', targetX, targetY))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(document.querySelector('[data-drag-floating="true"]')).toBeNull()
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(onCommit).not.toHaveBeenCalled()
  })
})
