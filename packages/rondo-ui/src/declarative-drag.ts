import { createRoot, type RemixNode } from 'remix/component'

import { color, density, elevation, font, zIndex } from './styles.ts'

// Declarative Dragging (D2 / Dragology-inspired: https://declarative-dragging.github.io) engine
// for Remix 3 HTML DOM. Instead of manual hit-testing or drop-zone geometry, callers declare
// candidate future states via `d.closest(candidates).withFloating()`. The engine speculatively
// renders each candidate off-screen with Remix 3, extracts target positions, floats the dragged
// element under the pointer, and FLIP-animates siblings live into the closest valid state.

const DRAG_THRESHOLD_PX = 4
const HYSTERESIS_PX = 6

export interface DragCandidate<S> {
  readonly id: string
  readonly index: number
  readonly state: S
}

export interface DragSpec<S> {
  readonly mode: 'closest'
  readonly candidates: readonly DragCandidate<S>[]
  readonly floating: boolean
  withFloating(): DragSpec<S>
}

export const d = {
  closest<S>(candidates: readonly DragCandidate<S>[]): DragSpec<S> {
    return {
      mode: 'closest',
      candidates,
      floating: false,
      withFloating(): DragSpec<S> {
        return { ...this, floating: true }
      },
    }
  },
}

export interface SampledTarget<S> {
  readonly id: string
  readonly index: number
  readonly state: S
  readonly centerX: number
  readonly centerY: number
}

/** Pure D2 Euclidean closest-state solver with subtle hysteresis to prevent boundary jitter. */
export function pickClosestTarget<S>(
  targets: readonly SampledTarget<S>[],
  pointX: number,
  pointY: number,
  currentId: string | undefined,
): SampledTarget<S> | undefined {
  let best: SampledTarget<S> | undefined
  let bestScore = Number.POSITIVE_INFINITY
  for (const target of targets) {
    const raw = Math.hypot(pointX - target.centerX, pointY - target.centerY)
    const score = target.id === currentId ? Math.max(0, raw - HYSTERESIS_PX) : raw
    if (score < bestScore) {
      bestScore = score
      best = target
    }
  }
  return best
}

function escapeAttrValue(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')
}

function findDragElement(root: ParentNode, dragKey: string): HTMLElement | null {
  return root.querySelector<HTMLElement>(`[data-drag-id="${escapeAttrValue(dragKey)}"]`)
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

/** Speculatively renders each candidate state off-screen in Remix 3 and extracts target centers. */
export function sampleSpeculativeTargets<S>(options: {
  readonly hostEl: HTMLElement
  readonly dragKey: string
  readonly dragSpec: DragSpec<S>
  readonly renderCandidate: (state: S) => RemixNode
}): SampledTarget<S>[] {
  const hostRect = options.hostEl.getBoundingClientRect()
  const probe = document.createElement('div')
  probe.setAttribute('aria-hidden', 'true')
  Object.assign(probe.style, {
    position: 'fixed',
    top: '0px',
    left: '-10000px',
    width: `${Math.max(hostRect.width, 320)}px`,
    visibility: 'hidden',
    pointerEvents: 'none',
    boxSizing: 'border-box',
    fontFamily: font.family,
    fontSize: density.bodyFontSize,
    lineHeight: '1.45',
    color: color.text,
  })
  document.body.append(probe)
  const probeRoot = createRoot(probe)
  const sampled: SampledTarget<S>[] = []

  try {
    for (const candidate of options.dragSpec.candidates) {
      probeRoot.render(options.renderCandidate(candidate.state))
      probeRoot.flush()
      const el = findDragElement(probe, options.dragKey)
      if (!el) {
        continue
      }
      const probeRect = probe.getBoundingClientRect()
      const rect = el.getBoundingClientRect()
      sampled.push({
        id: candidate.id,
        index: candidate.index,
        state: candidate.state,
        centerX: rect.left - probeRect.left + rect.width / 2,
        centerY: rect.top - probeRect.top + rect.height / 2,
      })
    }
  } finally {
    probeRoot.dispose()
    probe.remove()
  }
  return sampled
}

function captureFlipRects(hostEl: HTMLElement, excludeKey: string): Map<string, DOMRect> {
  const map = new Map<string, DOMRect>()
  for (const el of hostEl.querySelectorAll<HTMLElement>('[data-drag-id]')) {
    const key = el.dataset.dragId
    if (key && key !== excludeKey) {
      map.set(key, el.getBoundingClientRect())
    }
  }
  return map
}

function playFlipTransition(
  hostEl: HTMLElement,
  before: ReadonlyMap<string, DOMRect>,
  excludeKey: string,
): void {
  if (prefersReducedMotion()) {
    return
  }
  for (const el of hostEl.querySelectorAll<HTMLElement>('[data-drag-id]')) {
    const key = el.dataset.dragId
    if (!key || key === excludeKey) {
      continue
    }
    const prev = before.get(key)
    if (!prev) {
      continue
    }
    const next = el.getBoundingClientRect()
    const dx = prev.left - next.left
    const dy = prev.top - next.top
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) {
      continue
    }
    el.style.transition = 'none'
    el.style.transform = `translate3d(${dx}px, ${dy}px, 0)`
    el.getBoundingClientRect()
    el.style.transition = 'transform 180ms cubic-bezier(0.2, 0.8, 0.2, 1)'
    el.style.transform = ''
  }
}

function createFloatingClone(sourceEl: HTMLElement, rect: DOMRect): HTMLElement {
  const clone = sourceEl.cloneNode(true) as HTMLElement
  clone.removeAttribute('id')
  clone.removeAttribute('data-drag-id')
  for (const child of clone.querySelectorAll('[id]')) {
    child.removeAttribute('id')
  }
  const wrapper = document.createElement('div')
  wrapper.setAttribute('data-drag-floating', 'true')
  Object.assign(wrapper.style, {
    position: 'fixed',
    left: `${rect.left}px`,
    top: `${rect.top}px`,
    width: `${rect.width}px`,
    margin: '0',
    padding: '4px',
    borderRadius: '8px',
    background: color.surface,
    color: color.text,
    fontFamily: font.family,
    fontSize: density.bodyFontSize,
    lineHeight: '1.45',
    boxShadow: `${elevation.lg}, 0 0 0 2px ${color.brandHover}`,
    pointerEvents: 'none',
    zIndex: String(zIndex.popover),
    transform: 'scale(1.015)',
    transformOrigin: 'center center',
    boxSizing: 'border-box',
  })
  wrapper.style.setProperty('-webkit-font-smoothing', 'antialiased')
  wrapper.append(clone)
  document.body.append(wrapper)
  return wrapper
}

function suppressNextClickOnce(): void {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const finish = () => {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
    controller.abort()
  }
  const stop = (event: MouseEvent) => {
    event.stopPropagation()
    event.preventDefault()
    finish()
  }
  window.addEventListener('click', stop, {
    capture: true,
    once: true,
    signal: controller.signal,
  })
  timer = setTimeout(finish, 80)
}

export interface StartDragOptions<S> {
  readonly event: PointerEvent
  readonly sourceEl: HTMLElement
  readonly hostEl: HTMLElement
  readonly dragKey: string
  readonly originState: S
  readonly dragSpec: DragSpec<S>
  readonly renderCandidate: (state: S) => RemixNode
  readonly onPreview: (state: S, activeDragKey: string) => void
  readonly onCommit: (state: S) => void
  readonly onCancel: () => void
  /** Owner lifetime signal; aborting it cleans up the gesture without committing. */
  readonly signal?: AbortSignal | undefined
}

interface ActiveDragSession<S> {
  started: boolean
  targets: SampledTarget<S>[]
  currentTarget: SampledTarget<S> | undefined
  floatingEl: HTMLElement | undefined
  readonly sourceRect: DOMRect
  readonly grabOffsetX: number
  readonly grabOffsetY: number
  readonly startX: number
  readonly startY: number
}

function beginActiveDrag<S>(opts: StartDragOptions<S>, session: ActiveDragSession<S>): boolean {
  const targets = sampleSpeculativeTargets({
    hostEl: opts.hostEl,
    dragKey: opts.dragKey,
    dragSpec: opts.dragSpec,
    renderCandidate: opts.renderCandidate,
  })
  if (targets.length <= 1) {
    return false
  }
  session.started = true
  session.targets = targets
  session.currentTarget = targets.find((t) => t.state === opts.originState) ?? targets[0]
  if (opts.dragSpec.floating) {
    session.floatingEl = createFloatingClone(opts.sourceEl, session.sourceRect)
  }
  opts.onPreview(opts.originState, opts.dragKey)
  return true
}

function updateActiveDrag<S>(
  opts: StartDragOptions<S>,
  session: ActiveDragSession<S>,
  clientX: number,
  clientY: number,
  scheduleFrame: (callback: FrameRequestCallback) => void,
): void {
  const left = clientX - session.grabOffsetX
  const top = clientY - session.grabOffsetY
  if (session.floatingEl) {
    session.floatingEl.style.left = `${left}px`
    session.floatingEl.style.top = `${top}px`
  }
  const hostRect = opts.hostEl.getBoundingClientRect()
  const centerX = left - hostRect.left + session.sourceRect.width / 2
  const centerY = top - hostRect.top + session.sourceRect.height / 2
  const best = pickClosestTarget(session.targets, centerX, centerY, session.currentTarget?.id)
  if (!best || best.id === session.currentTarget?.id) {
    return
  }
  const before = captureFlipRects(opts.hostEl, opts.dragKey)
  session.currentTarget = best
  opts.onPreview(best.state, opts.dragKey)
  scheduleFrame(() => playFlipTransition(opts.hostEl, before, opts.dragKey))
}

/** Starts a pointer-driven D2 Declarative Drag session with click-vs-drag threshold & Escape cancel. */
export function startDeclarativeDrag<S>(opts: StartDragOptions<S>): () => void {
  if (opts.event.button !== 0 || opts.dragSpec.candidates.length <= 1) {
    return () => {}
  }
  const sourceRect = opts.sourceEl.getBoundingClientRect()
  const session: ActiveDragSession<S> = {
    started: false,
    targets: [],
    currentTarget: undefined,
    floatingEl: undefined,
    sourceRect,
    grabOffsetX: opts.event.clientX - sourceRect.left,
    grabOffsetY: opts.event.clientY - sourceRect.top,
    startX: opts.event.clientX,
    startY: opts.event.clientY,
  }
  const controller = new AbortController()
  let disposed = false
  let rafId: number | undefined
  let ownerAbortHandler: (() => void) | undefined

  function cleanup() {
    if (disposed) {
      return
    }
    disposed = true
    controller.abort()
    if (rafId !== undefined) {
      cancelAnimationFrame(rafId)
      rafId = undefined
    }
    session.floatingEl?.remove()
    session.floatingEl = undefined
    if (opts.signal !== undefined && ownerAbortHandler !== undefined) {
      opts.signal.removeEventListener('abort', ownerAbortHandler)
      ownerAbortHandler = undefined
    }
  }

  function scheduleFrame(callback: FrameRequestCallback) {
    if (disposed) {
      return
    }
    if (rafId !== undefined) {
      cancelAnimationFrame(rafId)
    }
    rafId = requestAnimationFrame((timestamp) => {
      rafId = undefined
      if (!disposed) {
        callback(timestamp)
      }
    })
  }

  function onMove(moveEvent: PointerEvent) {
    if (!session.started) {
      const dist = Math.hypot(
        moveEvent.clientX - session.startX,
        moveEvent.clientY - session.startY,
      )
      if (dist < DRAG_THRESHOLD_PX) {
        return
      }
      if (!beginActiveDrag(opts, session)) {
        cleanup()
        return
      }
    }
    moveEvent.preventDefault()
    updateActiveDrag(opts, session, moveEvent.clientX, moveEvent.clientY, scheduleFrame)
  }

  function onUp() {
    const wasStarted = session.started
    const finalState = session.currentTarget?.state ?? opts.originState
    cleanup()
    if (!wasStarted) {
      return
    }
    suppressNextClickOnce()
    opts.onCommit(finalState)
  }

  function onCancelEvent() {
    const wasStarted = session.started
    cleanup()
    if (wasStarted) {
      opts.onCancel()
    }
  }

  function onKeyDown(keyEvent: KeyboardEvent) {
    if (keyEvent.key === 'Escape' && session.started) {
      keyEvent.preventDefault()
      keyEvent.stopPropagation()
      onCancelEvent()
    }
  }

  if (opts.signal?.aborted === true) {
    cleanup()
    return () => {}
  }
  if (opts.signal !== undefined) {
    ownerAbortHandler = () => cleanup()
    opts.signal.addEventListener('abort', ownerAbortHandler, { once: true })
  }
  window.addEventListener('pointermove', onMove, { signal: controller.signal })
  window.addEventListener('pointerup', onUp, { signal: controller.signal })
  window.addEventListener('pointercancel', onCancelEvent, { signal: controller.signal })
  window.addEventListener('keydown', onKeyDown, { capture: true, signal: controller.signal })
  return cleanup
}
