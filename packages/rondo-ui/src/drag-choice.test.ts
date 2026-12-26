import * as fc from 'fast-check'
import { describe, expect, it } from 'vite-plus/test'

import {
  chooseClosest,
  gestureTransition,
  grabOffsetFromPointer,
  initialGestureState,
  pickClosestId,
  pointInRect,
  projectLanding,
  type GestureEvent,
  type GestureState,
  type ViewportFrame,
} from './drag-choice.ts'

describe('drag-choice geometry and scoring', () => {
  it('records the grip-local grab offset in unscaled units at zoom', () => {
    const at85 = grabOffsetFromPointer({ x: 142.5, y: 77 }, { x: 100, y: 50 }, 0.85)
    expect(at85.x).toBeCloseTo(50, 10)
    expect(at85.y).toBeCloseTo(31.764705882352942, 10)
    const at115 = grabOffsetFromPointer({ x: 228, y: 111 }, { x: 100, y: 50 }, 1.15)
    expect(at115.x).toBeCloseTo(111.30434782608695, 10)
    expect(at115.y).toBeCloseTo(53.04347826086956, 10)
    expect(grabOffsetFromPointer({ x: 70, y: 40 }, { x: 10, y: 20 }, 2)).toEqual({
      x: 30,
      y: 10,
    })
  })

  it('projects landing points to client CSS pixels using origin, zoom and scroll once', () => {
    const frame: ViewportFrame = {
      origin: { x: 40, y: 25 },
      scroll: { x: 15, y: 9 },
      zoom: 0.85,
    }
    expect(projectLanding({ x: 200, y: 100 }, frame)).toEqual({ x: 195, y: 101 })
    expect(projectLanding({ x: 0, y: 0 }, frame)).toEqual({ x: 25, y: 16 })
    expect(
      projectLanding({ x: 10, y: 20 }, { origin: { x: 5, y: 7 }, scroll: { x: 3, y: 2 }, zoom: 2 }),
    ).toEqual({
      x: 22,
      y: 45,
    })
  })

  it('contains points only inside the inclusive rectangle', () => {
    const bounds = { left: 10, top: 20, right: 110, bottom: 220 }
    expect(pointInRect({ x: 10, y: 20 }, bounds)).toBe(true)
    expect(pointInRect({ x: 110, y: 220 }, bounds)).toBe(true)
    expect(pointInRect({ x: 50, y: 100 }, bounds)).toBe(true)
    expect(pointInRect({ x: 9, y: 100 }, bounds)).toBe(false)
    expect(pointInRect({ x: 111, y: 100 }, bounds)).toBe(false)
    expect(pointInRect({ x: 50, y: 19 }, bounds)).toBe(false)
    expect(pointInRect({ x: 50, y: 221 }, bounds)).toBe(false)
  })

  it('picks the closest point, keeps the shown point within 6 px, and breaks ties by declaration order', () => {
    const points = [
      { id: 'a', x: 100, y: 40 },
      { id: 'b', x: 300, y: 40 },
      { id: 'c', x: 100, y: 140 },
    ]
    expect(pickClosestId(points, { x: 150, y: 40 }, undefined, 6)).toBe('a')
    expect(pickClosestId(points, { x: 202, y: 40 }, 'a', 6)).toBe('a')
    expect(pickClosestId(points, { x: 203, y: 40 }, 'a', 6)).toBe('a')
    expect(pickClosestId(points, { x: 203.1, y: 40 }, 'a', 6)).toBe('b')
    expect(pickClosestId(points, { x: 211, y: 40 }, 'a', 6)).toBe('b')
    expect(pickClosestId(points, { x: 240, y: 40 }, 'a', 6)).toBe('b')
    expect(pickClosestId(points, { x: 110, y: 130 }, 'b', 6)).toBe('c')
    // Current adjusted to 4, tie with an earlier declared candidate keeps declaration order.
    expect(
      pickClosestId(
        [
          { id: 'first', x: 4, y: 0 },
          { id: 'current', x: 10, y: 0 },
        ],
        { x: 0, y: 0 },
        'current',
        6,
      ),
    ).toBe('first')
    // Current wins when its adjusted score is strictly lower.
    expect(
      pickClosestId(
        [
          { id: 'first', x: 4, y: 0 },
          { id: 'current', x: 9.9, y: 0 },
        ],
        { x: 0, y: 0 },
        'current',
        6,
      ),
    ).toBe('current')
    // Exact tie without a current keeps declaration order.
    expect(
      pickClosestId(
        [
          { id: 'left', x: 10, y: 0 },
          { id: 'right', x: 90, y: 0 },
        ],
        { x: 50, y: 0 },
        undefined,
        6,
      ),
    ).toBe('left')
    expect(pickClosestId([], { x: 0, y: 0 }, undefined, 6)).toBeUndefined()
  })

  it('chooses over projected landings at zoom and scroll', () => {
    const frame: ViewportFrame = {
      origin: { x: 30, y: 20 },
      scroll: { x: 20, y: 10 },
      zoom: 0.85,
    }
    const landings = [
      { id: 'origin', point: { x: 100, y: 60 } },
      { id: 'moved', point: { x: 400, y: 60 } },
    ]
    // Pointer for moved grip point at x = 30 + 400*0.85 - 20 = 350
    expect(chooseClosest(landings, { x: 350, y: 61 }, frame, undefined, 6)).toBe('moved')
    // Pointer for origin grip point at x = 30 + 100*0.85 - 20 = 95
    expect(chooseClosest(landings, { x: 95, y: 61 }, frame, 'moved', 6)).toBe('origin')
  })

  it('fast-check: keeps the shown candidate within stickiness of the raw minimum', async () => {
    const pointArb = fc.record({
      id: fc.string({ minLength: 1, maxLength: 6 }),
      x: fc.integer({ min: -500, max: 500 }),
      y: fc.integer({ min: -500, max: 500 }),
    })
    await fc.assert(
      fc.property(
        fc.array(pointArb, { minLength: 1, maxLength: 12 }),
        fc.integer({ min: -500, max: 500 }),
        fc.integer({ min: -500, max: 500 }),
        fc.option(fc.nat(11), { nil: undefined }),
        (points, pointerX, pointerY, currentIndex) => {
          const unique: typeof points = []
          const seen = new Set<string>()
          for (const point of points) {
            if (!seen.has(point.id)) {
              seen.add(point.id)
              unique.push(point)
            }
          }
          const currentId =
            currentIndex === undefined ? undefined : unique[currentIndex % unique.length]?.id
          const chosenId = pickClosestId(unique, { x: pointerX, y: pointerY }, currentId, 6)
          expect(chosenId).toBeDefined()
          const chosen = unique.find((point) => point.id === chosenId)
          expect(chosen).toBeDefined()
          if (chosen === undefined) {
            return
          }
          const distance = (p: { x: number; y: number }) =>
            Math.hypot(pointerX - p.x, pointerY - p.y)
          const minDistance = Math.min(...unique.map(distance))
          expect(distance(chosen)).toBeLessThanOrEqual(minDistance + 6 + 1e-9)
        },
      ),
      { numRuns: 200, seed: 20261215 },
    )
  })
})

function runEvents(events: readonly GestureEvent[]): GestureState {
  let state = initialGestureState()
  for (const event of events) {
    state = gestureTransition(state, event)
  }
  return state
}

describe('drag-choice pure gesture transitions', () => {
  it('starts idle, inside and pending with no shown candidate', () => {
    expect(initialGestureState()).toEqual({
      phase: 'idle',
      inside: true,
      prepared: false,
      shownId: undefined,
      shownMovable: false,
      outcome: 'pending',
    })
  })

  it('runs the preparing, pending, active, outside and commit lifecycle', () => {
    expect(runEvents([{ type: 'BEGIN', inside: true }])).toMatchObject({
      phase: 'preparing',
      inside: true,
      prepared: false,
      outcome: 'pending',
    })
    const pending = runEvents([
      { type: 'BEGIN', inside: true },
      { type: 'POINTER', inside: true },
      { type: 'SHOW', id: 'ignored', movable: true },
    ])
    expect(pending.shownId).toBeUndefined()

    let state = runEvents([
      { type: 'BEGIN', inside: true },
      { type: 'SAMPLED', ok: true },
      { type: 'SHOW', id: 'slot-1', movable: true },
      { type: 'SHOW', id: 'slot-2', movable: true },
    ])
    expect(state).toMatchObject({ phase: 'active', shownId: 'slot-2', shownMovable: true })
    // Repeated identical SHOW keeps the snapshot.
    expect(gestureTransition(state, { type: 'SHOW', id: 'slot-2', movable: true })).toBe(state)
    // SHOW ignored outside or when not prepared.
    const outside = gestureTransition(state, { type: 'POINTER', inside: false })
    expect(outside).toMatchObject({
      phase: 'outside',
      inside: false,
      shownId: undefined,
      shownMovable: false,
    })
    expect(gestureTransition(outside, { type: 'SHOW', id: 'slot-9', movable: true })).toBe(outside)
    // Re-entry resumes active and nearest choice can be shown again.
    state = gestureTransition(outside, { type: 'POINTER', inside: true })
    expect(state).toMatchObject({ phase: 'active', inside: true, shownId: undefined })
    state = gestureTransition(state, { type: 'SHOW', id: 'slot-2', movable: true })
    const committed = gestureTransition(state, { type: 'RELEASE', inside: true })
    expect(committed).toMatchObject({ phase: 'ended', outcome: 'commit' })
  })

  it('covers idle, outside-during-preparing, non-movable and terminal branches', () => {
    const initial = initialGestureState()
    expect(gestureTransition(initial, { type: 'POINTER', inside: false })).toMatchObject({
      phase: 'idle',
      inside: false,
    })
    expect(gestureTransition(initial, { type: 'POINTER', inside: true })).toMatchObject({
      phase: 'idle',
      inside: true,
    })
    expect(gestureTransition(initial, { type: 'SAMPLED', ok: true })).toBe(initial)
    expect(gestureTransition(initial, { type: 'BEGIN', inside: true })).toMatchObject({
      phase: 'preparing',
    })
    const preparing = gestureTransition(initial, { type: 'BEGIN', inside: true })
    expect(gestureTransition(preparing, { type: 'BEGIN', inside: true })).toBe(preparing)
    expect(gestureTransition(preparing, { type: 'SHOW', id: 'x', movable: true })).toBe(preparing)

    const outsidePreparing = gestureTransition(preparing, { type: 'POINTER', inside: false })
    expect(outsidePreparing).toMatchObject({ phase: 'preparing', inside: false })
    expect(gestureTransition(outsidePreparing, { type: 'POINTER', inside: false })).toEqual(
      outsidePreparing,
    )
    const readyOutside = gestureTransition(outsidePreparing, { type: 'SAMPLED', ok: true })
    expect(readyOutside).toMatchObject({ phase: 'outside', prepared: true })
    const reenteredPreparing = gestureTransition(
      gestureTransition(preparing, { type: 'POINTER', inside: false }),
      { type: 'SAMPLED', ok: false },
    )
    expect(reenteredPreparing).toMatchObject({ phase: 'ended', outcome: 'none' })

    const outsideNotPrepared = gestureTransition(
      gestureTransition(initial, { type: 'BEGIN', inside: false }),
      { type: 'POINTER', inside: true },
    )
    expect(outsideNotPrepared).toMatchObject({ phase: 'preparing', inside: true })

    const outsideReady = gestureTransition(
      gestureTransition(gestureTransition(initial, { type: 'BEGIN', inside: false }), {
        type: 'SAMPLED',
        ok: true,
      }),
      { type: 'POINTER', inside: true },
    )
    expect(outsideReady).toMatchObject({ phase: 'active', inside: true })

    const active = runEvents([
      { type: 'BEGIN', inside: true },
      { type: 'SAMPLED', ok: true },
      { type: 'SHOW', id: 'origin', movable: false },
    ])
    expect(active).toMatchObject({ shownId: 'origin', shownMovable: false })
    const originEnded = gestureTransition(active, { type: 'RELEASE', inside: true })
    expect(originEnded).toMatchObject({
      phase: 'ended',
      outcome: 'none',
      shownMovable: false,
    })
    // SHOW is refused unless the gesture is active, prepared and inside.
    const activeUnprepared = { ...active, prepared: false }
    expect(gestureTransition(activeUnprepared, { type: 'SHOW', id: 'dest', movable: true })).toBe(
      activeUnprepared,
    )
    const activeOutside = { ...active, inside: false }
    expect(gestureTransition(activeOutside, { type: 'SHOW', id: 'dest', movable: true })).toBe(
      activeOutside,
    )

    const activeWithoutShown = runEvents([
      { type: 'BEGIN', inside: true },
      { type: 'SAMPLED', ok: true },
    ])
    expect(gestureTransition(activeWithoutShown, { type: 'RELEASE', inside: true })).toMatchObject({
      phase: 'ended',
      outcome: 'none',
    })

    const activeMovable = gestureTransition(active, {
      type: 'SHOW',
      id: 'dest',
      movable: true,
    })
    expect(gestureTransition(activeMovable, { type: 'RELEASE', inside: false })).toMatchObject({
      phase: 'ended',
      outcome: 'none',
    })
    expect(
      gestureTransition(activeMovable, { type: 'SHOW', id: 'dest', movable: false }),
    ).toMatchObject({
      shownId: 'dest',
      shownMovable: false,
    })

    expect(gestureTransition(preparing, { type: 'RELEASE', inside: true })).toMatchObject({
      phase: 'ended',
      outcome: 'none',
    })
    expect(gestureTransition(initial, { type: 'RELEASE', inside: true })).toMatchObject({
      phase: 'ended',
      outcome: 'none',
    })
    expect(gestureTransition(readyOutside, { type: 'RELEASE', inside: true })).toMatchObject({
      phase: 'ended',
      outcome: 'none',
    })
    expect(gestureTransition(activeMovable, { type: 'CANCEL' })).toMatchObject({
      phase: 'ended',
      outcome: 'cancel',
    })
    expect(gestureTransition(activeMovable, { type: 'TERMINATE' })).toMatchObject({
      phase: 'ended',
      outcome: 'none',
    })
    const ended = gestureTransition(activeMovable, { type: 'RELEASE', inside: true })
    expect(gestureTransition(ended, { type: 'SHOW', id: 'other', movable: true })).toBe(ended)
    expect(gestureTransition(ended, { type: 'CANCEL' })).toBe(ended)
    expect(gestureTransition(ended, { type: 'POINTER', inside: true })).toBe(ended)
  })

  it('fast-check: any event order ends at most once and never changes its terminal outcome', async () => {
    const eventArb: fc.Arbitrary<GestureEvent> = fc.oneof(
      fc.boolean().map((inside) => ({ type: 'BEGIN' as const, inside })),
      fc.boolean().map((ok) => ({ type: 'SAMPLED' as const, ok })),
      fc.boolean().map((inside) => ({ type: 'POINTER' as const, inside })),
      fc.tuple(fc.constantFrom('a', 'b', 'origin'), fc.boolean()).map(([id, movable]) => ({
        type: 'SHOW' as const,
        id,
        movable,
      })),
      fc.boolean().map((inside) => ({ type: 'RELEASE' as const, inside })),
      fc.constant<GestureEvent>({ type: 'CANCEL' }),
      fc.constant<GestureEvent>({ type: 'TERMINATE' }),
    )
    await fc.assert(
      fc.property(fc.array(eventArb, { maxLength: 16 }), (events) => {
        let state = initialGestureState()
        let terminalOutcome: string | undefined
        for (const event of events) {
          const next = gestureTransition(state, event)
          if (state.phase === 'ended') {
            expect(next).toBe(state)
          }
          if (next.phase === 'ended') {
            if (terminalOutcome === undefined) {
              terminalOutcome = next.outcome
            }
            expect(next.outcome).toBe(terminalOutcome)
          }
          state = next
        }
        expect(['pending', 'commit', 'cancel', 'none']).toContain(state.outcome)
      }),
      { numRuns: 300, seed: 20261215 },
    )
  })
})
