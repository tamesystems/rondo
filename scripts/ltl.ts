// Linear Temporal Logic (LTL) property evaluator over recorded browser exploration traces.
// Inspired by Antithesis Bombadil: checks safety (`always`, `alwaysNext`) and liveness
// (`alwaysImpliesEventually`) across autonomous UI interaction sequences.

export interface LtlVerdict<S> {
  readonly name: string
  readonly ok: boolean
  readonly atStep?: number | undefined
  readonly reason?: string | undefined
  readonly state?: S | undefined
}

export interface LtlProperty<S> {
  readonly name: string
  readonly check: (trace: readonly S[]) => Omit<LtlVerdict<S>, 'name'>
}

/** Safety property: `predicate(state)` must hold at every step of the trace. */
export function always<S>(
  name: string,
  predicate: (state: S) => boolean,
  describeFailure: (state: S) => string,
): LtlProperty<S> {
  return {
    name,
    check: (trace) => {
      for (let i = 0; i < trace.length; i += 1) {
        const state = trace[i]
        if (state !== undefined && !predicate(state)) {
          return { ok: false, atStep: i, reason: describeFailure(state), state }
        }
      }
      return { ok: true }
    },
  }
}

/** Step-transition property: whenever `trigger` holds at step t, `nextGoal` must hold at step t+1. */
export function alwaysNext<S>(
  name: string,
  trigger: (state: S) => boolean,
  nextGoal: (nextState: S) => boolean,
  describeFailure: (state: S, nextState: S) => string,
): LtlProperty<S> {
  return {
    name,
    check: (trace) => {
      for (let i = 0; i < trace.length - 1; i += 1) {
        const current = trace[i]
        const next = trace[i + 1]
        if (current !== undefined && next !== undefined && trigger(current) && !nextGoal(next)) {
          return { ok: false, atStep: i + 1, reason: describeFailure(current, next), state: next }
        }
      }
      return { ok: true }
    },
  }
}

/** Liveness property: whenever `trigger` holds at step t, `goal` must hold at some k >= t. */
export function alwaysImpliesEventually<S>(
  name: string,
  trigger: (state: S) => boolean,
  goal: (state: S) => boolean,
  describeFailure: (state: S) => string,
  withinSteps?: number,
): LtlProperty<S> {
  return {
    name,
    check: (trace) => {
      for (let i = 0; i < trace.length; i += 1) {
        const state = trace[i]
        if (state === undefined || !trigger(state)) {
          continue
        }
        const limit =
          withinSteps === undefined ? trace.length - 1 : Math.min(trace.length - 1, i + withinSteps)
        let satisfied = false
        for (let k = i; k <= limit; k += 1) {
          const candidate = trace[k]
          if (candidate !== undefined && goal(candidate)) {
            satisfied = true
            break
          }
        }
        if (!satisfied) {
          return { ok: false, atStep: i, reason: describeFailure(state), state }
        }
      }
      return { ok: true }
    },
  }
}

export function evaluateLtlProperties<S>(
  trace: readonly S[],
  properties: readonly LtlProperty<S>[],
): LtlVerdict<S>[] {
  return properties.map((prop) => ({ name: prop.name, ...prop.check(trace) }))
}
