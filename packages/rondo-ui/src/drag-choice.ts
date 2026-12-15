// DOM-free Declarative Dragging choice kernel: nearest-state scoring, grab/zoom projection and
// pure gesture transitions. The UI shell keeps the xstate/fsm adapter, pointer capture, tween,
// autoscroll and sampler.

export interface Point {
  readonly x: number
  readonly y: number
}

/** Grip-local pointer offset in unscaled layout units. */
export interface Grab {
  readonly x: number
  readonly y: number
}

/** A declared candidate future state. The origin occurs once with a null move. */
export interface Candidate<M, S> {
  readonly id: string
  readonly label: string
  readonly move: M | null
  readonly state: () => S
}

export interface Sampler<M, S> {
  prepare(
    candidates: readonly Candidate<M, S>[],
    grab: Grab,
    signal: AbortSignal,
  ): Promise<ReadonlyMap<string, Point>>
}

export interface ViewportFrame {
  /** Pinned client CSS position of world origin when the scroll offset is zero. */
  readonly origin: Point
  /** Current scroll offset in client CSS pixels. */
  readonly scroll: Point
  readonly zoom: number
}

export interface Landing {
  readonly id: string
  readonly point: Point
}

export interface ScoredPoint {
  readonly id: string
  readonly x: number
  readonly y: number
}

export interface ClientRectBounds {
  readonly left: number
  readonly top: number
  readonly right: number
  readonly bottom: number
}

export function grabOffsetFromPointer(pointer: Point, elementOrigin: Point, zoom: number): Grab {
  return {
    x: (pointer.x - elementOrigin.x) / zoom,
    y: (pointer.y - elementOrigin.y) / zoom,
  }
}

export function projectLanding(landing: Point, frame: ViewportFrame): Point {
  return {
    x: frame.origin.x + landing.x * frame.zoom - frame.scroll.x,
    y: frame.origin.y + landing.y * frame.zoom - frame.scroll.y,
  }
}

export function pointInRect(point: Point, bounds: ClientRectBounds): boolean {
  return (
    point.x >= bounds.left &&
    point.x <= bounds.right &&
    point.y >= bounds.top &&
    point.y <= bounds.bottom
  )
}

/** Chooses the closest client-space point. The shown candidate has 6 px (or given) stickiness. */
export function pickClosestId(
  points: readonly ScoredPoint[],
  pointer: Point,
  currentId: string | undefined,
  stickiness: number,
): string | undefined {
  let bestId: string | undefined
  let bestScore = Infinity
  for (const point of points) {
    const raw = Math.hypot(pointer.x - point.x, pointer.y - point.y)
    const score = point.id === currentId ? Math.max(0, raw - stickiness) : raw
    if (score < bestScore) {
      bestScore = score
      bestId = point.id
    }
  }
  return bestId
}

export function chooseClosest(
  landings: readonly Landing[],
  pointer: Point,
  frame: ViewportFrame,
  currentId: string | undefined,
  stickiness: number,
): string | undefined {
  const points: ScoredPoint[] = []
  for (const landing of landings) {
    const projected = projectLanding(landing.point, frame)
    points.push({ id: landing.id, x: projected.x, y: projected.y })
  }
  return pickClosestId(points, pointer, currentId, stickiness)
}

export type GesturePhase = 'idle' | 'preparing' | 'active' | 'outside' | 'ended'

export type GestureOutcome = 'pending' | 'commit' | 'cancel' | 'none'

export interface GestureState {
  readonly phase: GesturePhase
  readonly inside: boolean
  readonly prepared: boolean
  readonly shownId: string | undefined
  readonly shownMovable: boolean
  readonly outcome: GestureOutcome
}

export type GestureEvent =
  | { readonly type: 'BEGIN'; readonly inside: boolean }
  | { readonly type: 'SAMPLED'; readonly ok: boolean }
  | { readonly type: 'POINTER'; readonly inside: boolean }
  | { readonly type: 'SHOW'; readonly id: string; readonly movable: boolean }
  | { readonly type: 'RELEASE'; readonly inside: boolean }
  | { readonly type: 'CANCEL' }
  | { readonly type: 'TERMINATE' }

export function initialGestureState(): GestureState {
  return {
    phase: 'idle',
    inside: true,
    prepared: false,
    shownId: undefined,
    shownMovable: false,
    outcome: 'pending',
  }
}

function endedGesture(state: GestureState, outcome: GestureOutcome): GestureState {
  return {
    phase: 'ended',
    inside: state.inside,
    prepared: state.prepared,
    shownId: undefined,
    shownMovable: false,
    outcome,
  }
}

function pointerGesture(state: GestureState, inside: boolean): GestureState {
  if (!inside) {
    if (state.phase === 'active') {
      return {
        ...state,
        inside: false,
        phase: 'outside',
        shownId: undefined,
        shownMovable: false,
      }
    }
    return { ...state, inside: false }
  }
  if (state.phase === 'outside') {
    return {
      ...state,
      inside: true,
      phase: state.prepared ? 'active' : 'preparing',
    }
  }
  return { ...state, inside: true }
}

function showGesture(state: GestureState, id: string, movable: boolean): GestureState {
  if (state.phase !== 'active' || !state.prepared || !state.inside) {
    return state
  }
  if (state.shownId === id && state.shownMovable === movable) {
    return state
  }
  return { ...state, shownId: id, shownMovable: movable }
}

function releaseGesture(state: GestureState, inside: boolean): GestureState {
  if (state.phase === 'active' && inside && state.shownId !== undefined && state.shownMovable) {
    return endedGesture(state, 'commit')
  }
  return endedGesture(state, 'none')
}

export function gestureTransition(state: GestureState, event: GestureEvent): GestureState {
  if (state.phase === 'ended') {
    return state
  }
  if (event.type === 'BEGIN') {
    if (state.phase !== 'idle') {
      return state
    }
    return { ...state, phase: 'preparing', inside: event.inside }
  }
  if (event.type === 'SAMPLED') {
    if (state.phase !== 'preparing') {
      return state
    }
    if (!event.ok) {
      return endedGesture(state, 'none')
    }
    return {
      ...state,
      prepared: true,
      phase: state.inside ? 'active' : 'outside',
    }
  }
  if (event.type === 'POINTER') {
    return pointerGesture(state, event.inside)
  }
  if (event.type === 'SHOW') {
    return showGesture(state, event.id, event.movable)
  }
  if (event.type === 'RELEASE') {
    return releaseGesture(state, event.inside)
  }
  if (event.type === 'CANCEL') {
    return endedGesture(state, 'cancel')
  }
  return endedGesture(state, 'none')
}
