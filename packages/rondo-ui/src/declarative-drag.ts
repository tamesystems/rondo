import { createRoot, type RemixNode } from 'remix/component'
import { setup, types } from 'xstate/fsm'

import {
  chooseClosest,
  gestureTransition,
  grabOffsetFromPointer,
  initialGestureState,
  pickClosestId,
  pointInRect,
  type Candidate,
  type GestureEvent,
  type GestureState,
  type Grab,
  type Landing,
  type Point,
  type Sampler,
  type ViewportFrame,
} from './drag-choice.ts'
import { createDomSampler, findDragElement, readSynchronousSamplerResult } from './drag-sampler.ts'
import { color, density, elevation, font, zIndex } from './styles.ts'

// Declarative Dragging (D2 / Dragology-inspired: https://declarative-dragging.github.io) engine
// for Remix 3 HTML DOM. Callers declare candidate future states with lazy states and a move
// (the origin occurs once with a null move), and supply a sampler port. The UI shell owns the
// xstate/fsm adapter, pointer capture, floating clone, FLIP tween, autoscroll and cleanup.

const DRAG_THRESHOLD_PX = 4
const STICKINESS_DEFAULT = 6
const EDGE_SCROLL_MARGIN_PX = 32
const EDGE_SCROLL_STEP_PX = 12

export interface DragCandidate<S> {
  readonly id: string
  readonly index: number
  readonly state: S
}

export interface DragSpec<C extends { readonly id: string } = DragCandidate<unknown>> {
  readonly mode: 'closest'
  readonly candidates: readonly C[]
  readonly floating: boolean
  readonly stickiness: number
  readonly outside: 'origin'
  withFloating(): DragSpec<C>
  whenOutside(_mode: 'origin'): DragSpec<C>
}

export const d = {
  closest<C extends { readonly id: string }>(
    candidates: readonly C[],
    options?: { readonly stickiness?: number },
  ): DragSpec<C> {
    const spec: DragSpec<C> = {
      mode: 'closest',
      candidates,
      floating: false,
      stickiness: options?.stickiness ?? STICKINESS_DEFAULT,
      outside: 'origin',
      withFloating(): DragSpec<C> {
        return { ...this, floating: true }
      },
      whenOutside(_mode: 'origin'): DragSpec<C> {
        return { ...this }
      },
    }
    return spec
  },
}

export interface SampledTarget<S> {
  readonly id: string
  readonly index: number
  readonly state: S
  readonly centerX: number
  readonly centerY: number
}

/** Pure D2 Euclidean closest-state solver kept for existing center-based callers/tests. */
export function pickClosestTarget<S>(
  targets: readonly SampledTarget<S>[],
  pointX: number,
  pointY: number,
  currentId: string | undefined,
  stickiness = STICKINESS_DEFAULT,
): SampledTarget<S> | undefined {
  const id = pickClosestId(
    targets.map((target) => ({ id: target.id, x: target.centerX, y: target.centerY })),
    { x: pointX, y: pointY },
    currentId,
    stickiness,
  )
  if (id === undefined) {
    return undefined
  }
  return targets.find((target) => target.id === id)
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
  readonly dragSpec: DragSpec<DragCandidate<S>>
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

function createFloatingClone(sourceEl: HTMLElement, rect: DOMRect, zoom: number): HTMLElement {
  const clone = sourceEl.cloneNode(true) as HTMLElement
  clone.removeAttribute('id')
  clone.removeAttribute('data-drag-id')
  for (const child of clone.querySelectorAll('[id]')) {
    child.removeAttribute('id')
  }
  const wrapper = document.createElement('div')
  wrapper.setAttribute('data-drag-floating', 'true')
  wrapper.setAttribute('data-drag-pending', 'true')
  Object.assign(wrapper.style, {
    position: 'fixed',
    left: `${rect.left}px`,
    top: `${rect.top}px`,
    width: `${rect.width / zoom}px`,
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
    transform: `scale(${zoom * 1.015})`,
    transformOrigin: 'top left',
    boxSizing: 'border-box',
    outline: `2px dashed ${color.brand}`,
    outlineOffset: '2px',
    opacity: '0.82',
  })
  wrapper.style.setProperty('-webkit-font-smoothing', 'antialiased')
  wrapper.append(clone)
  document.body.append(wrapper)
  return wrapper
}

function markFloatingPending(floatingEl: HTMLElement | undefined, pending: boolean): void {
  if (floatingEl === undefined) {
    return
  }
  if (pending) {
    floatingEl.setAttribute('data-drag-pending', 'true')
    floatingEl.style.outline = `2px dashed ${color.brand}`
    floatingEl.style.opacity = '0.82'
    return
  }
  floatingEl.removeAttribute('data-drag-pending')
  floatingEl.style.outline = ''
  floatingEl.style.opacity = ''
}

function markFloatingShown(floatingEl: HTMLElement | undefined, id: string): void {
  if (floatingEl === undefined) {
    return
  }
  floatingEl.setAttribute('data-drag-shown-id', id)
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
  const stop = (clickEvent: MouseEvent) => {
    clickEvent.stopPropagation()
    clickEvent.preventDefault()
    finish()
  }
  window.addEventListener('click', stop, {
    capture: true,
    once: true,
    signal: controller.signal,
  })
  timer = setTimeout(finish, 80)
}

interface GestureMachineContext {
  readonly gesture: GestureState
}

const gestureSetup = setup({
  schemas: {
    context: types<GestureMachineContext>(),
    events: {
      BEGIN: types<{ readonly type: 'BEGIN'; readonly inside: boolean }>(),
      SAMPLED: types<{ readonly type: 'SAMPLED'; readonly ok: boolean }>(),
      POINTER: types<{ readonly type: 'POINTER'; readonly inside: boolean }>(),
      SHOW: types<{ readonly type: 'SHOW'; readonly id: string; readonly movable: boolean }>(),
      RELEASE: types<{ readonly type: 'RELEASE'; readonly inside: boolean }>(),
      CANCEL: types<{ readonly type: 'CANCEL' }>(),
      TERMINATE: types<{ readonly type: 'TERMINATE' }>(),
    },
  },
})

function nextGesture(
  context: GestureMachineContext,
  event: GestureEvent,
): { readonly target: GestureState['phase']; readonly context: GestureMachineContext } {
  const next = gestureTransition(context.gesture, event)
  return { target: next.phase, context: { gesture: next } }
}

const gestureOn = {
  BEGIN: ({
    context,
    event,
  }: {
    readonly context: GestureMachineContext
    readonly event: Extract<GestureEvent, { readonly type: 'BEGIN' }>
  }) => nextGesture(context, event),
  SAMPLED: ({
    context,
    event,
  }: {
    readonly context: GestureMachineContext
    readonly event: Extract<GestureEvent, { readonly type: 'SAMPLED' }>
  }) => nextGesture(context, event),
  POINTER: ({
    context,
    event,
  }: {
    readonly context: GestureMachineContext
    readonly event: Extract<GestureEvent, { readonly type: 'POINTER' }>
  }) => nextGesture(context, event),
  SHOW: ({
    context,
    event,
  }: {
    readonly context: GestureMachineContext
    readonly event: Extract<GestureEvent, { readonly type: 'SHOW' }>
  }) => nextGesture(context, event),
  RELEASE: ({
    context,
    event,
  }: {
    readonly context: GestureMachineContext
    readonly event: Extract<GestureEvent, { readonly type: 'RELEASE' }>
  }) => nextGesture(context, event),
  CANCEL: ({
    context,
    event,
  }: {
    readonly context: GestureMachineContext
    readonly event: Extract<GestureEvent, { readonly type: 'CANCEL' }>
  }) => nextGesture(context, event),
  TERMINATE: ({
    context,
    event,
  }: {
    readonly context: GestureMachineContext
    readonly event: Extract<GestureEvent, { readonly type: 'TERMINATE' }>
  }) => nextGesture(context, event),
}

function createGestureMachine() {
  return gestureSetup.createFSM({
    id: 'declarativeDragGesture',
    initial: 'idle',
    context: { gesture: initialGestureState() },
    states: {
      idle: { on: gestureOn },
      preparing: { on: gestureOn },
      active: { on: gestureOn },
      outside: { on: gestureOn },
      ended: { on: gestureOn },
    },
  })
}

function readZoom(zoom: number | (() => number) | undefined): number {
  if (typeof zoom === 'function') {
    return zoom()
  }
  return zoom ?? 1
}

function readAncestorScroll(hostEl: HTMLElement): Point {
  let x = 0
  let y = 0
  let current: HTMLElement | null = hostEl
  while (current !== null) {
    x += current.scrollLeft
    y += current.scrollTop
    current = current.parentElement
  }
  return { x, y }
}

export interface StartDragOptions<S> {
  readonly event: PointerEvent
  readonly sourceEl: HTMLElement
  readonly hostEl: HTMLElement
  readonly dragKey: string
  readonly originState: S
  readonly dragSpec: DragSpec<DragCandidate<S>>
  readonly renderCandidate: (state: S) => RemixNode
  readonly onPreview: (state: S, activeDragKey: string) => void
  readonly onCommit: (state: S) => void
  readonly onCancel: () => void
  /** Owner lifetime signal; aborting it cleans up the gesture without committing. */
  readonly signal?: AbortSignal | undefined
}

export interface DragChoiceOptions<M, S> {
  readonly event: PointerEvent
  readonly sourceEl: HTMLElement
  readonly hostEl: HTMLElement
  readonly dragKey: string
  readonly dragSpec?: DragSpec<Candidate<M, S>> | undefined
  readonly candidates?: readonly Candidate<M, S>[] | undefined
  readonly sampler: Sampler<M, S>
  readonly zoom?: number | (() => number) | undefined
  readonly getScroll?: (() => Point) | undefined
  readonly stageEl?: HTMLElement | undefined
  readonly scrollEl?: HTMLElement | undefined
  readonly stickiness?: number | undefined
  readonly floating?: boolean | undefined
  readonly validateCommit?: (() => boolean) | undefined
  readonly onPreview: (state: S, activeDragKey: string) => void
  readonly onCommit: (state: S, move: M) => void
  readonly onCancel: () => void
  readonly signal?: AbortSignal | undefined
}

interface InternalDragOptions<M, S> {
  readonly event: PointerEvent
  readonly sourceEl: HTMLElement
  readonly hostEl: HTMLElement
  readonly dragKey: string
  readonly candidates: readonly Candidate<M, S>[]
  readonly sampler: Sampler<M, S>
  readonly floating: boolean
  readonly stickiness: number
  readonly zoom: number | (() => number) | undefined
  readonly getScroll: (() => Point) | undefined
  readonly stageEl: HTMLElement | undefined
  readonly scrollEl: HTMLElement | undefined
  readonly validateCommit: (() => boolean) | undefined
  readonly onPreview: (state: S, activeDragKey: string) => void
  readonly onCommit: (state: S, move: M) => void
  readonly onCancel: () => void
  readonly signal: AbortSignal | undefined
}

interface ReleaseCommit<S, M> {
  readonly state: S
  readonly move: M
}

class DragRuntime<S, M> {
  private readonly config: InternalDragOptions<M, S>
  private readonly candidates: readonly Candidate<M, S>[]
  private readonly originCandidate: Candidate<M, S> | undefined
  private readonly originId: string | undefined
  private readonly sourceRect: DOMRect
  private readonly zoomAtStart: number
  private readonly grab: Grab
  private readonly getScroll: () => Point
  private readonly captureTarget: HTMLElement
  private readonly machine = createGestureMachine()
  private readonly controller = new AbortController()
  private machineSnapshot = this.machine.initialState
  private disposed = false
  private started = false
  private landings: ReadonlyMap<string, Point> | undefined
  private pinnedOrigin: Point | undefined
  private currentPointer: Point
  private floatingEl: HTMLElement | undefined
  private hasPublishedPreview = false
  private displayedId: string | undefined
  private shownCandidate: Candidate<M, S> | undefined
  private shownState: S | undefined
  private sampleRequestId = 0
  private rafId: number | undefined
  private autoscrollRafId: number | undefined
  private autoscrollDx = 0
  private autoscrollDy = 0
  private pointerCaptured = false
  private ownerAbortHandler: (() => void) | undefined

  constructor(config: InternalDragOptions<M, S>) {
    this.config = config
    this.candidates = config.candidates
    this.originCandidate = config.candidates.find((candidate) => candidate.move === null)
    this.originId = this.originCandidate?.id
    this.sourceRect = config.sourceEl.getBoundingClientRect()
    this.zoomAtStart = readZoom(config.zoom)
    this.grab = grabOffsetFromPointer(
      { x: config.event.clientX, y: config.event.clientY },
      { x: this.sourceRect.left, y: this.sourceRect.top },
      this.zoomAtStart,
    )
    this.getScroll = config.getScroll ?? (() => readAncestorScroll(config.hostEl))
    this.captureTarget = config.stageEl ?? config.hostEl
    this.currentPointer = { x: config.event.clientX, y: config.event.clientY }
  }

  start(): () => void {
    const { event } = this.config
    if (typeof this.captureTarget.setPointerCapture === 'function') {
      try {
        this.captureTarget.setPointerCapture(event.pointerId)
        this.pointerCaptured = true
      } catch {
        // Pointer capture is best effort in environments without an active pointer.
      }
    }
    const signal = this.controller.signal
    window.addEventListener('pointermove', this.onMove, { signal })
    window.addEventListener('pointerup', this.onUp, { signal })
    window.addEventListener('pointercancel', this.onCancelEvent, { signal })
    window.addEventListener('keydown', this.onKeyDown, { capture: true, signal })
    window.addEventListener('blur', this.onCancelEvent, { signal })
    window.addEventListener('resize', this.onCancelEvent, { signal })
    this.captureTarget.addEventListener('lostpointercapture', this.onCancelEvent, { signal })
    if (this.config.scrollEl !== undefined) {
      this.config.scrollEl.addEventListener('scroll', this.onScroll, { signal })
    }
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.visibilityState === 'hidden') {
          this.onCancelEvent()
        }
      },
      { signal },
    )
    if (this.config.signal !== undefined) {
      this.ownerAbortHandler = () => this.cleanup()
      this.config.signal.addEventListener('abort', this.ownerAbortHandler, { once: true })
    }
    return () => this.cleanup()
  }

  private send(gestureEvent: GestureEvent): GestureState {
    const [nextSnapshot] = this.machine.transition(this.machineSnapshot, gestureEvent)
    this.machineSnapshot = nextSnapshot
    return nextSnapshot.context.gesture
  }

  private stageRect(): DOMRect | undefined {
    const rect = (this.config.stageEl ?? this.config.hostEl).getBoundingClientRect()
    if (rect.right <= rect.left || rect.bottom <= rect.top) {
      return undefined
    }
    return rect
  }

  private insideStage(point: Point): boolean {
    const rect = this.stageRect()
    if (rect === undefined) {
      return true
    }
    return pointInRect(point, {
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
    })
  }

  private currentFrame(): ViewportFrame {
    return {
      origin: this.pinnedOrigin ?? { x: 0, y: 0 },
      scroll: this.getScroll(),
      zoom: this.zoomAtStart,
    }
  }

  private landingList(): Landing[] {
    const list: Landing[] = []
    if (this.landings === undefined) {
      return list
    }
    for (const candidate of this.candidates) {
      const point = this.landings.get(candidate.id)
      if (point !== undefined) {
        list.push({ id: candidate.id, point })
      }
    }
    return list
  }

  private updateFloating(point: Point): void {
    if (this.floatingEl === undefined) {
      return
    }
    this.floatingEl.style.left = `${point.x - this.grab.x * this.zoomAtStart}px`
    this.floatingEl.style.top = `${point.y - this.grab.y * this.zoomAtStart}px`
  }

  private stopAutoscroll(): void {
    if (this.autoscrollRafId !== undefined) {
      cancelAnimationFrame(this.autoscrollRafId)
      this.autoscrollRafId = undefined
    }
    this.autoscrollDx = 0
    this.autoscrollDy = 0
  }

  private scheduleFrame(callback: FrameRequestCallback): void {
    if (this.disposed) {
      return
    }
    if (this.rafId !== undefined) {
      cancelAnimationFrame(this.rafId)
    }
    this.rafId = requestAnimationFrame((timestamp) => {
      this.rafId = undefined
      if (!this.disposed) {
        callback(timestamp)
      }
    })
  }

  private releasePointerCapture(): void {
    const captureTarget = this.captureTarget
    if (!this.pointerCaptured || typeof captureTarget.releasePointerCapture !== 'function') {
      this.pointerCaptured = false
      return
    }
    this.pointerCaptured = false
    try {
      captureTarget.releasePointerCapture(this.config.event.pointerId)
    } catch {
      // Pointer capture can already be gone on cancellation paths.
    }
  }

  private cleanup(): void {
    if (this.disposed) {
      return
    }
    this.disposed = true
    this.sampleRequestId += 1
    this.controller.abort()
    if (this.rafId !== undefined) {
      cancelAnimationFrame(this.rafId)
      this.rafId = undefined
    }
    this.stopAutoscroll()
    this.floatingEl?.remove()
    this.floatingEl = undefined
    this.releasePointerCapture()
    if (this.config.signal !== undefined && this.ownerAbortHandler !== undefined) {
      this.config.signal.removeEventListener('abort', this.ownerAbortHandler)
      this.ownerAbortHandler = undefined
    }
  }

  private installPreview(candidate: Candidate<M, S>): void {
    const fromId = this.hasPublishedPreview ? this.displayedId : this.originId
    const shouldFlip = fromId !== candidate.id
    const before = shouldFlip
      ? captureFlipRects(this.config.hostEl, this.config.dragKey)
      : undefined
    const nextState = candidate.state()
    this.config.onPreview(nextState, this.config.dragKey)
    this.shownCandidate = candidate
    this.shownState = nextState
    this.displayedId = candidate.id
    this.hasPublishedPreview = true
    markFloatingPending(this.floatingEl, false)
    markFloatingShown(this.floatingEl, candidate.id)
    this.send({ type: 'SHOW', id: candidate.id, movable: candidate.move !== null })
    if (before !== undefined) {
      this.scheduleFrame(() => playFlipTransition(this.config.hostEl, before, this.config.dragKey))
    }
  }

  private restoreOriginPreview(): void {
    const origin = this.originCandidate
    if (origin === undefined || !this.hasPublishedPreview) {
      return
    }
    if (this.displayedId === origin.id) {
      markFloatingShown(this.floatingEl, origin.id)
      return
    }
    const originState = origin.state()
    this.config.onPreview(originState, this.config.dragKey)
    this.shownCandidate = origin
    this.shownState = originState
    this.displayedId = origin.id
    markFloatingShown(this.floatingEl, origin.id)
  }

  private refreshChoice(): void {
    if (this.disposed || this.landings === undefined) {
      return
    }
    const state = this.machineSnapshot.context.gesture
    if (state.phase !== 'active' || !state.inside) {
      return
    }
    const chosenId = chooseClosest(
      this.landingList(),
      this.currentPointer,
      this.currentFrame(),
      state.shownId,
      this.config.stickiness,
    )
    if (chosenId === undefined) {
      return
    }
    const candidate = this.candidates.find((item) => item.id === chosenId)
    if (candidate === undefined || state.shownId === candidate.id) {
      return
    }
    if (!this.hasPublishedPreview || this.displayedId !== candidate.id) {
      this.installPreview(candidate)
      return
    }
    this.send({ type: 'SHOW', id: candidate.id, movable: candidate.move !== null })
  }

  private readonly onScroll = (): void => {
    if (this.disposed || !this.started || this.landings === undefined) {
      return
    }
    const state = this.machineSnapshot.context.gesture
    if (state.phase === 'active' && state.inside) {
      this.refreshChoice()
    }
  }

  private canAutoscroll(): boolean {
    if (this.disposed || !this.started || this.config.scrollEl === undefined) {
      return false
    }
    const state = this.machineSnapshot.context.gesture
    if (!state.inside) {
      return false
    }
    return this.autoscrollDx !== 0 || this.autoscrollDy !== 0
  }

  private readonly runAutoscroll = (): void => {
    this.autoscrollRafId = undefined
    const scrollEl = this.config.scrollEl
    if (!this.canAutoscroll() || scrollEl === undefined) {
      return
    }
    const beforeLeft = scrollEl.scrollLeft
    const beforeTop = scrollEl.scrollTop
    scrollEl.scrollLeft = beforeLeft + this.autoscrollDx
    scrollEl.scrollTop = beforeTop + this.autoscrollDy
    const moved = scrollEl.scrollLeft !== beforeLeft || scrollEl.scrollTop !== beforeTop
    if (this.landings !== undefined) {
      this.refreshChoice()
    }
    if (!moved) {
      this.stopAutoscroll()
      return
    }
    if (!this.disposed && (this.autoscrollDx !== 0 || this.autoscrollDy !== 0)) {
      this.autoscrollRafId = requestAnimationFrame(this.runAutoscroll)
    }
  }

  private updateAutoscroll(point: Point, inside: boolean): void {
    if (!inside || this.config.scrollEl === undefined || this.landings === undefined) {
      this.stopAutoscroll()
      return
    }
    const rect = this.stageRect()
    if (rect === undefined) {
      this.stopAutoscroll()
      return
    }
    let dx = 0
    let dy = 0
    if (point.x - rect.left < EDGE_SCROLL_MARGIN_PX) {
      dx = -EDGE_SCROLL_STEP_PX
    } else if (rect.right - point.x < EDGE_SCROLL_MARGIN_PX) {
      dx = EDGE_SCROLL_STEP_PX
    }
    if (point.y - rect.top < EDGE_SCROLL_MARGIN_PX) {
      dy = -EDGE_SCROLL_STEP_PX
    } else if (rect.bottom - point.y < EDGE_SCROLL_MARGIN_PX) {
      dy = EDGE_SCROLL_STEP_PX
    }
    if (dx === 0 && dy === 0) {
      this.stopAutoscroll()
      return
    }
    this.autoscrollDx = dx
    this.autoscrollDy = dy
    if (this.autoscrollRafId === undefined) {
      this.autoscrollRafId = requestAnimationFrame(this.runAutoscroll)
    }
  }

  private handlePointer(point: Point): void {
    if (this.disposed || !this.started) {
      return
    }
    if (readZoom(this.config.zoom) !== this.zoomAtStart) {
      this.cancelGesture(true)
      return
    }
    this.currentPointer = point
    this.updateFloating(point)
    const inside = this.insideStage(point)
    const beforePhase = this.machineSnapshot.context.gesture.phase
    const after = this.send({ type: 'POINTER', inside })
    if (!inside) {
      this.stopAutoscroll()
      if (beforePhase === 'active' || this.hasPublishedPreview) {
        this.restoreOriginPreview()
      }
      return
    }
    if (after.phase === 'active' && this.landings !== undefined) {
      this.refreshChoice()
      this.updateAutoscroll(point, true)
      return
    }
    if (after.phase === 'preparing') {
      this.updateAutoscroll(point, true)
    }
  }

  private beginSampling(): void {
    const requestId = ++this.sampleRequestId
    let pending: Promise<ReadonlyMap<string, Point>>
    try {
      pending = this.config.sampler.prepare(this.candidates, this.grab, this.controller.signal)
    } catch {
      this.finishSampling(requestId, undefined)
      return
    }
    const immediate = readSynchronousSamplerResult(pending)
    if (immediate !== undefined) {
      this.finishSampling(requestId, immediate)
      return
    }
    pending.then(
      (map) => this.finishSampling(requestId, map),
      () => this.finishSampling(requestId, undefined),
    )
  }

  private finishSampling(requestId: number, map: ReadonlyMap<string, Point> | undefined): void {
    if (this.disposed || requestId !== this.sampleRequestId || !this.started) {
      return
    }
    if (readZoom(this.config.zoom) !== this.zoomAtStart) {
      this.cancelGesture(true)
      return
    }
    const complete =
      map !== undefined && this.candidates.every((candidate) => map.has(candidate.id))
    if (!complete || map === undefined) {
      this.send({ type: 'SAMPLED', ok: false })
      this.cleanup()
      return
    }
    this.landings = map
    const state = this.send({ type: 'SAMPLED', ok: true })
    if (state.phase === 'active') {
      this.refreshChoice()
      this.updateAutoscroll(this.currentPointer, true)
    }
  }

  private cancelGesture(notify: boolean): void {
    if (this.disposed) {
      return
    }
    const wasStarted = this.started
    if (wasStarted) {
      this.send({ type: 'CANCEL' })
    }
    this.cleanup()
    if (wasStarted && notify) {
      this.config.onCancel()
    }
  }

  private readonly onMove = (moveEvent: PointerEvent): void => {
    if (this.disposed) {
      return
    }
    const point = { x: moveEvent.clientX, y: moveEvent.clientY }
    if (!this.started) {
      const distance = Math.hypot(
        point.x - this.config.event.clientX,
        point.y - this.config.event.clientY,
      )
      if (distance < DRAG_THRESHOLD_PX) {
        return
      }
      if (readZoom(this.config.zoom) !== this.zoomAtStart) {
        this.cleanup()
        return
      }
      const inside = this.insideStage(point)
      this.send({ type: 'BEGIN', inside })
      this.started = true
      this.currentPointer = point
      const scroll = this.getScroll()
      const hostRect = this.config.hostEl.getBoundingClientRect()
      this.pinnedOrigin = { x: hostRect.left + scroll.x, y: hostRect.top + scroll.y }
      if (this.config.floating) {
        this.floatingEl = createFloatingClone(
          this.config.sourceEl,
          this.sourceRect,
          this.zoomAtStart,
        )
        this.updateFloating(point)
      }
      this.beginSampling()
    }
    moveEvent.preventDefault()
    this.handlePointer(point)
  }

  private shownCommit(): ReleaseCommit<S, M> | undefined {
    const candidate = this.shownCandidate
    const state = this.shownState
    if (candidate === undefined || state === undefined || candidate.move === null) {
      return undefined
    }
    return { state, move: candidate.move }
  }

  private resolveRelease(inside: boolean): ReleaseCommit<S, M> | undefined {
    if (readZoom(this.config.zoom) !== this.zoomAtStart) {
      this.send({ type: 'CANCEL' })
      return undefined
    }
    const terminal = this.send({ type: 'RELEASE', inside })
    if (terminal.outcome !== 'commit') {
      return undefined
    }
    return this.shownCommit()
  }

  private completeRelease(
    wasStarted: boolean,
    inside: boolean,
    published: boolean,
    commit: ReleaseCommit<S, M> | undefined,
  ): void {
    if (!wasStarted) {
      return
    }
    if (inside && commit !== undefined) {
      suppressNextClickOnce()
    }
    const allowed = commit !== undefined && this.config.validateCommit?.() !== false
    if (allowed && commit !== undefined) {
      this.config.onCommit(commit.state, commit.move)
      return
    }
    if (published) {
      this.config.onCancel()
    }
  }

  private readonly onUp = (upEvent: PointerEvent): void => {
    if (this.disposed) {
      return
    }
    this.currentPointer = { x: upEvent.clientX, y: upEvent.clientY }
    const inside = this.insideStage(this.currentPointer)
    const wasStarted = this.started
    const commit = wasStarted ? this.resolveRelease(inside) : undefined
    const published = this.hasPublishedPreview
    this.cleanup()
    this.completeRelease(wasStarted, inside, published, commit)
  }

  private readonly onCancelEvent = (): void => {
    this.cancelGesture(true)
  }

  private readonly onKeyDown = (keyEvent: KeyboardEvent): void => {
    if (keyEvent.key === 'Escape' && this.started) {
      keyEvent.preventDefault()
      keyEvent.stopPropagation()
      this.cancelGesture(true)
    }
  }
}

function startChoiceDrag<M, S>(opts: DragChoiceOptions<M, S>): () => void {
  const candidates = opts.dragSpec?.candidates ?? opts.candidates ?? []
  if (candidates.length <= 1) {
    return () => {}
  }
  return runDeclarativeDrag<S, M>({
    event: opts.event,
    sourceEl: opts.sourceEl,
    hostEl: opts.hostEl,
    dragKey: opts.dragKey,
    candidates,
    sampler: opts.sampler,
    floating: opts.dragSpec?.floating ?? opts.floating ?? false,
    stickiness: opts.dragSpec?.stickiness ?? opts.stickiness ?? STICKINESS_DEFAULT,
    zoom: opts.zoom,
    getScroll: opts.getScroll,
    stageEl: opts.stageEl,
    scrollEl: opts.scrollEl,
    validateCommit: opts.validateCommit,
    onPreview: opts.onPreview,
    onCommit: opts.onCommit,
    onCancel: opts.onCancel,
    signal: opts.signal,
  })
}

function startLegacyDrag<S>(legacy: StartDragOptions<S>): () => void {
  if (legacy.dragSpec.candidates.length <= 1) {
    return () => {}
  }
  const originIndex = legacy.dragSpec.candidates.findIndex(
    (candidate) => candidate.state === legacy.originState,
  )
  const resolvedOriginIndex = originIndex >= 0 ? originIndex : 0
  const candidates: Candidate<{ readonly id: string }, S>[] = legacy.dragSpec.candidates.map(
    (candidate, index) => ({
      id: candidate.id,
      label: candidate.id,
      move: index === resolvedOriginIndex ? null : { id: candidate.id },
      state: () => candidate.state,
    }),
  )
  const sampler = createDomSampler<{ readonly id: string }, S>({
    hostEl: legacy.hostEl,
    dragKey: legacy.dragKey,
    renderCandidate: legacy.renderCandidate,
  })
  return runDeclarativeDrag<S, { readonly id: string }>({
    event: legacy.event,
    sourceEl: legacy.sourceEl,
    hostEl: legacy.hostEl,
    dragKey: legacy.dragKey,
    candidates,
    sampler,
    floating: legacy.dragSpec.floating,
    stickiness: legacy.dragSpec.stickiness,
    zoom: undefined,
    getScroll: undefined,
    stageEl: undefined,
    scrollEl: undefined,
    validateCommit: undefined,
    onPreview: legacy.onPreview,
    onCommit: (state) => {
      legacy.onCommit(state)
    },
    onCancel: legacy.onCancel,
    signal: legacy.signal,
  })
}

/** Starts a pointer-driven D2 Declarative Drag session with click-vs-drag threshold & Escape cancel. */
export function startDeclarativeDrag<S>(opts: StartDragOptions<S>): () => void
export function startDeclarativeDrag<M, S>(opts: DragChoiceOptions<M, S>): () => void
export function startDeclarativeDrag<S, M>(
  opts: StartDragOptions<S> | DragChoiceOptions<M, S>,
): () => void {
  if ('sampler' in opts) {
    return startChoiceDrag<M, S>(opts)
  }
  return startLegacyDrag<S>(opts)
}

function runDeclarativeDrag<S, M>(config: InternalDragOptions<M, S>): () => void {
  if (config.event.button !== 0 || config.signal?.aborted === true) {
    return () => {}
  }
  const runtime = new DragRuntime<S, M>(config)
  return runtime.start()
}

export type { Candidate, Grab, Point, Sampler } from './drag-choice.ts'
