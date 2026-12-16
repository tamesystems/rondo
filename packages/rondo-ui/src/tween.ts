export const TWEEN_DURATION_MS = 180
export const TWEEN_EASING_CSS = 'cubic-bezier(0.2, 0.8, 0.2, 1)'

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

function readNowMs(): number {
  return typeof performance === 'undefined' ? Date.now() : performance.now()
}

function easeTween(timeFraction: number): number {
  let lower = 0
  let upper = 1
  for (let step = 0; step < 20; step += 1) {
    const sample = (lower + upper) / 2
    if (sample * (0.6 + sample * (sample - 0.6)) < timeFraction) {
      lower = sample
    } else {
      upper = sample
    }
  }
  const s = (lower + upper) / 2
  return s * (2.4 + s * (0.4 * s - 1.8))
}

export interface RetargetableTween<T> {
  /** Moves to the new goal from the current interpolated value, restarting the 180 ms tween. */
  retarget(goal: T): void
  /** Cancels any tween and applies the goal immediately. */
  snap(goal: T): void
  /** Cancels the pending frame without moving or applying anything. */
  cancel(): void
}

export interface RetargetableTweenOptions<T> {
  readonly initial: T
  readonly same: (left: T, right: T) => boolean
  readonly interpolate: (from: T, to: T, progress: number) => T
  readonly apply: (value: T, done: boolean) => void
}

/** One interruptible 180 ms tween used by the live Flow reflow, with one frame in the ledger. */
export function createRetargetableTween<T>(
  options: RetargetableTweenOptions<T>,
): RetargetableTween<T> {
  let current = options.initial
  let from = options.initial
  let goal: T | undefined
  let frameId: number | undefined
  let startedAt = 0
  const cancelFrame = (): void => {
    if (frameId !== undefined) {
      cancelAnimationFrame(frameId)
      frameId = undefined
    }
  }
  const finish = (value: T): void => {
    cancelFrame()
    goal = undefined
    current = value
    options.apply(value, true)
  }
  const step = (): void => {
    frameId = undefined
    const target = goal
    if (target === undefined) {
      return
    }
    const elapsed = readNowMs() - startedAt
    if (elapsed >= TWEEN_DURATION_MS) {
      finish(target)
      return
    }
    const value = options.interpolate(from, target, easeTween(elapsed / TWEEN_DURATION_MS))
    current = value
    options.apply(value, false)
    frameId = requestAnimationFrame(step)
  }
  return {
    retarget(next) {
      if (goal !== undefined && options.same(goal, next)) {
        return
      }
      if (prefersReducedMotion() || (goal === undefined && options.same(current, next))) {
        finish(next)
        return
      }
      cancelFrame()
      from = current
      goal = next
      startedAt = readNowMs()
      current = options.interpolate(from, next, 0)
      options.apply(current, false)
      frameId = requestAnimationFrame(step)
    },
    snap(next) {
      finish(next)
    },
    cancel() {
      cancelFrame()
      goal = undefined
    },
  }
}
