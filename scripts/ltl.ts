// Linear Temporal Logic (LTL) property evaluator over recorded browser traces.
// Inspired by Antithesis Bombadil: checks safety (`always`, `alwaysNext`) and liveness
// (`alwaysImpliesEventually`) across deterministic browser scenario traces. Every property
// records how often its antecedent triggered and fails closed when it never did (non-vacuous).

export interface LtlVerdict<S> {
  readonly name: string
  readonly ok: boolean
  readonly atStep?: number | undefined
  readonly reason?: string | undefined
  readonly state?: S | undefined
  readonly triggers?: number | undefined
}

export interface LtlProperty<S> {
  readonly name: string
  readonly check: (trace: readonly S[]) => Omit<LtlVerdict<S>, 'name'>
}

export interface AlwaysOptions<S> {
  /** Optional antecedent guard; the property is only checked when this holds and must trigger. */
  readonly trigger?: ((state: S) => boolean) | undefined
}

const EMPTY_TRACE_VACUOUS = 'Vacuous property: no states were observed.'
const UNTRIGGERED_VACUOUS = 'Vacuous property: antecedent never triggered.'

/**
 * Safety property: `predicate(state)` must hold at every triggering step of the trace.
 * Without an explicit trigger every observed state is a trigger (so an empty trace is vacuous);
 * with a trigger the antecedent must occur at least once or the property fails as vacuous.
 */
export function always<S>(
  name: string,
  predicate: (state: S) => boolean,
  describeFailure: (state: S) => string,
  options?: AlwaysOptions<S>,
): LtlProperty<S> {
  const trigger = options?.trigger
  return {
    name,
    check: (trace) => {
      let triggers = 0
      for (let i = 0; i < trace.length; i += 1) {
        const state = trace[i]
        if (state === undefined) {
          continue
        }
        if (trigger !== undefined && !trigger(state)) {
          continue
        }
        triggers += 1
        if (!predicate(state)) {
          return { ok: false, atStep: i, reason: describeFailure(state), state, triggers }
        }
      }
      if (triggers === 0) {
        return {
          ok: false,
          atStep: 0,
          reason: trace.length === 0 ? EMPTY_TRACE_VACUOUS : UNTRIGGERED_VACUOUS,
          triggers,
        }
      }
      return { ok: true, triggers }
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
      let triggers = 0
      for (let i = 0; i < trace.length - 1; i += 1) {
        const current = trace[i]
        const next = trace[i + 1]
        if (current === undefined || next === undefined || !trigger(current)) {
          continue
        }
        triggers += 1
        if (!nextGoal(next)) {
          return {
            ok: false,
            atStep: i + 1,
            reason: describeFailure(current, next),
            state: next,
            triggers,
          }
        }
      }
      if (triggers === 0) {
        return { ok: false, atStep: 0, reason: UNTRIGGERED_VACUOUS, triggers }
      }
      return { ok: true, triggers }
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
      let triggers = 0
      for (let i = 0; i < trace.length; i += 1) {
        const state = trace[i]
        if (state === undefined || !trigger(state)) {
          continue
        }
        triggers += 1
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
          return { ok: false, atStep: i, reason: describeFailure(state), state, triggers }
        }
      }
      if (triggers === 0) {
        return { ok: false, atStep: 0, reason: UNTRIGGERED_VACUOUS, triggers }
      }
      return { ok: true, triggers }
    },
  }
}

export function evaluateLtlProperties<S>(
  trace: readonly S[],
  properties: readonly LtlProperty<S>[],
): LtlVerdict<S>[] {
  return properties.map((prop) => ({ name: prop.name, ...prop.check(trace) }))
}
