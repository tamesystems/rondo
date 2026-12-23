import { createRoot, css } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { createDomSampler } from './drag-sampler.ts'
import { d, startDeclarativeDrag, type Candidate } from './declarative-drag.ts'
import { color, font } from './styles.ts'

const stageStyle = css({
  position: 'relative',
  width: '900px',
  height: '600px',
  background: color.page,
  border: `1px solid ${color.border}`,
  boxSizing: 'border-box',
  fontFamily: font.family,
})

const cardStyle = css({
  position: 'absolute',
  display: 'flex',
  flexDirection: 'column',
  justifyContent: 'center',
  gap: '4px',
  padding: '12px 16px',
  borderRadius: '8px',
  border: `1px solid ${color.borderStrong}`,
  background: color.surface,
  color: color.text,
  boxSizing: 'border-box',
  userSelect: 'none',
})

interface SlotDef {
  readonly id: 'slot-a' | 'slot-b' | 'slot-c'
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
  readonly title: string
}

const SLOTS: readonly SlotDef[] = [
  { id: 'slot-a', left: 160, top: 120, width: 240, height: 88, title: 'Step Alpha' },
  { id: 'slot-b', left: 460, top: 120, width: 240, height: 88, title: 'Step Beta' },
  { id: 'slot-c', left: 460, top: 260, width: 240, height: 88, title: 'Step Gamma' },
]

function pointerEvent(type: string, clientX: number, clientY: number): PointerEvent {
  return new PointerEvent(type, {
    clientX,
    clientY,
    button: 0,
    buttons: type === 'pointerup' ? 0 : 1,
    pointerId: 1,
    pointerType: 'mouse',
    isPrimary: true,
    bubbles: true,
    cancelable: true,
  })
}

function renderCardStage(activeSlotId: SlotDef['id'], dragKey: string) {
  const active = SLOTS.find((slot) => slot.id === activeSlotId) ?? SLOTS[0]!
  return (
    <div mix={stageStyle}>
      <article
        data-drag-id={dragKey}
        data-slot-id={active.id}
        mix={cardStyle}
        style={{
          left: `${active.left}px`,
          top: `${active.top}px`,
          width: `${active.width}px`,
          height: `${active.height}px`,
        }}
      >
        <strong>{active.title}</strong>
        <span>Real Chromium layout card</span>
      </article>
      <div
        data-drag-id="sibling-card"
        mix={cardStyle}
        style={{ left: '160px', top: '260px', width: '240px', height: '88px' }}
      >
        <strong>Sibling Card</strong>
      </div>
    </div>
  )
}

const roots: ReturnType<typeof createRoot>[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    root.dispose()
  }
  document.body.innerHTML = ''
})

describe('declarative-drag in real Chromium', () => {
  it('keeps floating clone height matched to absolute-positioned Remix css() card and flush inside wrapper', () => {
    const mount = document.createElement('div')
    document.body.append(mount)
    const root = createRoot(mount)
    roots.push(root)

    const dragKey = 'card-drag'
    root.render(renderCardStage('slot-a', dragKey))
    root.flush()

    const host = mount.firstElementChild as HTMLElement
    const source = host.querySelector<HTMLElement>(`[data-drag-id="${dragKey}"]`)!
    expect(source).not.toBeNull()

    // Confirm real Remix 3 css() @layer styles applied without any insertRule stub.
    const computed = getComputedStyle(source)
    expect(computed.position).toBe('absolute')
    expect(Number.parseFloat(computed.borderTopLeftRadius)).toBeGreaterThan(0)

    const sourceRect = source.getBoundingClientRect()
    expect(sourceRect.width).toBeCloseTo(240, 1)
    expect(sourceRect.height).toBeCloseTo(88, 1)

    const candidates: readonly Candidate<SlotDef['id'], SlotDef['id']>[] = [
      { id: 'slot-a', label: 'A', move: null, state: () => 'slot-a' },
      { id: 'slot-b', label: 'B', move: 'slot-b', state: () => 'slot-b' },
      { id: 'slot-c', label: 'C', move: 'slot-c', state: () => 'slot-c' },
    ]
    const onPreview = vi.fn()
    const onCommit = vi.fn()
    const onCancel = vi.fn()
    const onEnd = vi.fn()

    const startX = sourceRect.left + 48
    const startY = sourceRect.top + 28
    startDeclarativeDrag({
      event: pointerEvent('pointerdown', startX, startY),
      sourceEl: source,
      hostEl: host,
      dragKey,
      candidates,
      sampler: createDomSampler<SlotDef['id'], SlotDef['id']>({
        hostEl: host,
        dragKey,
        renderCandidate: (slotId) => renderCardStage(slotId, dragKey),
      }),
      dragSpec: d.closest(candidates, { stickiness: 6 }).withFloating().whenOutside('origin'),
      flip: false,
      onPreview,
      onCommit,
      onCancel,
      onEnd,
    })

    const hostRect = host.getBoundingClientRect()
    const targetBX = hostRect.left + SLOTS[1]!.left + 48
    const targetBY = hostRect.top + SLOTS[1]!.top + 28
    window.dispatchEvent(pointerEvent('pointermove', targetBX, targetBY))

    const floating = document.querySelector<HTMLElement>('[data-drag-floating="true"]')
    expect(floating).not.toBeNull()
    const floatingRect = floating!.getBoundingClientRect()
    const clone = floating!.firstElementChild as HTMLElement
    expect(clone).not.toBeNull()
    const cloneRect = clone.getBoundingClientRect()

    // Wrapper is scaled by 1.015x from source dimensions and never collapses to 8px.
    expect(floatingRect.height).toBeGreaterThan(80)
    expect(floatingRect.height).toBeCloseTo(sourceRect.height * 1.015, 0)
    expect(floatingRect.width).toBeCloseTo(sourceRect.width * 1.015, 0)

    // Cloned card sits flush inside the floating wrapper despite source having inline left/top.
    expect(Math.abs(cloneRect.left - floatingRect.left)).toBeLessThan(1.5)
    expect(Math.abs(cloneRect.top - floatingRect.top)).toBeLessThan(1.5)
    expect(Math.abs(cloneRect.width - floatingRect.width)).toBeLessThan(1.5)
    expect(Math.abs(cloneRect.height - floatingRect.height)).toBeLessThan(1.5)
    expect(onPreview).toHaveBeenLastCalledWith('slot-b', dragKey)

    window.dispatchEvent(pointerEvent('pointerup', targetBX, targetBY))
    expect(onCommit).toHaveBeenCalledTimes(1)
    expect(onCommit).toHaveBeenCalledWith('slot-b', 'slot-b')
    expect(onCancel).not.toHaveBeenCalled()
    expect(onEnd).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[data-drag-floating="true"]')).toBeNull()
  })

  it.each([0.85, 1.0, 1.15] as const)(
    'preserves grab offset and landing accuracy at zoom %s inside a scrolled container',
    (zoom) => {
      const scrollEl = document.createElement('div')
      Object.assign(scrollEl.style, {
        width: '540px',
        height: '320px',
        overflow: 'auto',
        position: 'relative',
        border: '1px solid #ccc',
      })
      const spacer = document.createElement('div')
      Object.assign(spacer.style, {
        width: `${Math.ceil(900 * zoom + 200)}px`,
        height: `${Math.ceil(600 * zoom + 200)}px`,
        position: 'relative',
      })
      const zoomBox = document.createElement('div')
      Object.assign(zoomBox.style, {
        transform: `scale(${zoom})`,
        transformOrigin: 'top left',
        width: '900px',
        height: '600px',
      })
      spacer.append(zoomBox)
      scrollEl.append(spacer)
      document.body.append(scrollEl)

      const root = createRoot(zoomBox)
      roots.push(root)
      const dragKey = `zoom-${zoom}`
      root.render(renderCardStage('slot-a', dragKey))
      root.flush()

      scrollEl.scrollLeft = 110
      scrollEl.scrollTop = 75
      expect(scrollEl.scrollLeft).toBe(110)
      expect(scrollEl.scrollTop).toBe(75)

      const host = zoomBox.firstElementChild as HTMLElement
      const source = host.querySelector<HTMLElement>(`[data-drag-id="${dragKey}"]`)!
      const hostRect = host.getBoundingClientRect()
      const sourceRect = source.getBoundingClientRect()

      const grabX = 72
      const grabY = 26
      const downX = sourceRect.left + grabX * zoom
      const downY = sourceRect.top + grabY * zoom

      const candidates: readonly Candidate<SlotDef['id'], SlotDef['id']>[] = [
        { id: 'slot-a', label: 'A', move: null, state: () => 'slot-a' },
        { id: 'slot-b', label: 'B', move: 'slot-b', state: () => 'slot-b' },
        { id: 'slot-c', label: 'C', move: 'slot-c', state: () => 'slot-c' },
      ]
      const onPreview = vi.fn()
      const onCommit = vi.fn()
      const onCancel = vi.fn()
      const onEnd = vi.fn()

      startDeclarativeDrag({
        event: pointerEvent('pointerdown', downX, downY),
        sourceEl: source,
        hostEl: host,
        stageEl: scrollEl,
        scrollEl,
        dragKey,
        zoom,
        candidates,
        sampler: createDomSampler<SlotDef['id'], SlotDef['id']>({
          hostEl: host,
          dragKey,
          zoom,
          renderCandidate: (slotId) => renderCardStage(slotId, dragKey),
        }),
        dragSpec: d.closest(candidates, { stickiness: 6 }).withFloating().whenOutside('origin'),
        flip: false,
        onPreview,
        onCommit,
        onCancel,
        onEnd,
      })

      const targetBX = hostRect.left + (SLOTS[1]!.left + grabX) * zoom
      const targetBY = hostRect.top + (SLOTS[1]!.top + grabY) * zoom
      window.dispatchEvent(pointerEvent('pointermove', targetBX, targetBY))

      const floating = document.querySelector<HTMLElement>('[data-drag-floating="true"]')
      expect(floating).not.toBeNull()
      const floatingRect = floating!.getBoundingClientRect()
      expect(Math.abs(floatingRect.left - (targetBX - grabX * zoom))).toBeLessThan(2)
      expect(Math.abs(floatingRect.top - (targetBY - grabY * zoom))).toBeLessThan(2)
      expect(floatingRect.height).toBeCloseTo(sourceRect.height * 1.015, 0)
      expect(onPreview).toHaveBeenLastCalledWith('slot-b', dragKey)

      const targetCX = hostRect.left + (SLOTS[2]!.left + grabX) * zoom
      const targetCY = hostRect.top + (SLOTS[2]!.top + grabY) * zoom
      window.dispatchEvent(pointerEvent('pointermove', targetCX, targetCY))
      expect(onPreview).toHaveBeenLastCalledWith('slot-c', dragKey)

      window.dispatchEvent(pointerEvent('pointerup', targetCX, targetCY))
      expect(onCommit).toHaveBeenCalledTimes(1)
      expect(onCommit).toHaveBeenCalledWith('slot-c', 'slot-c')
      expect(onCancel).not.toHaveBeenCalled()
      expect(onEnd).toHaveBeenCalledTimes(1)
      expect(document.querySelector('[data-drag-floating="true"]')).toBeNull()
    },
  )

  it('Escape cancel and onEnd cleanup leave zero floating nodes or leaked inline styles', () => {
    const mount = document.createElement('div')
    document.body.append(mount)
    const root = createRoot(mount)
    roots.push(root)

    const dragKey = 'cancel-drag'
    root.render(renderCardStage('slot-a', dragKey))
    root.flush()

    const host = mount.firstElementChild as HTMLElement
    const source = host.querySelector<HTMLElement>(`[data-drag-id="${dragKey}"]`)!
    const sibling = host.querySelector<HTMLElement>('[data-drag-id="sibling-card"]')!
    const hostRect = host.getBoundingClientRect()
    const sourceRect = source.getBoundingClientRect()

    const candidates: readonly Candidate<SlotDef['id'], SlotDef['id']>[] = [
      { id: 'slot-a', label: 'A', move: null, state: () => 'slot-a' },
      { id: 'slot-b', label: 'B', move: 'slot-b', state: () => 'slot-b' },
    ]
    const onPreview = vi.fn()
    const onCommit = vi.fn()
    const onCancel = vi.fn()
    const onEnd = vi.fn()

    startDeclarativeDrag({
      event: pointerEvent('pointerdown', sourceRect.left + 32, sourceRect.top + 20),
      sourceEl: source,
      hostEl: host,
      dragKey,
      candidates,
      sampler: createDomSampler<SlotDef['id'], SlotDef['id']>({
        hostEl: host,
        dragKey,
        renderCandidate: (slotId) => renderCardStage(slotId, dragKey),
      }),
      dragSpec: d.closest(candidates, { stickiness: 6 }).withFloating().whenOutside('origin'),
      onPreview,
      onCommit,
      onCancel,
      onEnd,
    })

    window.dispatchEvent(
      pointerEvent(
        'pointermove',
        hostRect.left + SLOTS[1]!.left + 32,
        hostRect.top + SLOTS[1]!.top + 20,
      ),
    )
    expect(document.querySelectorAll('[data-drag-floating="true"]')).toHaveLength(1)
    expect(onPreview).toHaveBeenLastCalledWith('slot-b', dragKey)

    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    )

    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(onCommit).not.toHaveBeenCalled()
    expect(onEnd).toHaveBeenCalledTimes(1)
    expect(document.querySelectorAll('[data-drag-floating="true"]')).toHaveLength(0)
    expect(document.querySelectorAll('[data-drag-probe="true"]')).toHaveLength(0)
    expect(source.style.transform).toBe('')
    expect(source.style.transition).toBe('')
    expect(sibling.style.transform).toBe('')
    expect(sibling.style.transition).toBe('')
  })
})
