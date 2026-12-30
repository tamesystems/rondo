import { assertNever } from '@tamesystems/rondo-host'

import { evaluatePredicate } from './eval.ts'
import type { StackInvariantEvent, StackInvariantSpec, StackSpec } from './spec.ts'

// Pure, non-vacuous LTL evaluator for author temporal invariants. Semantics match
// `scripts/ltl.ts` (`always`, `alwaysNext`, `alwaysImpliesEventually`) plus `precedes`:
// every property counts how often its antecedent triggered and fails closed when it never did.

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

type Pred<S> = (state: S) => boolean

const EMPTY_TRACE_VACUOUS = 'Vacuous property: no states were observed.'
const UNTRIGGERED_VACUOUS = 'Vacuous property: antecedent never triggered.'

function settle<S>(triggers: number, emptyTrace = false): Omit<LtlVerdict<S>, 'name'> {
  if (triggers > 0) {
    return { ok: true, triggers }
  }
  return {
    ok: false,
    atStep: 0,
    reason: emptyTrace ? EMPTY_TRACE_VACUOUS : UNTRIGGERED_VACUOUS,
    triggers,
  }
}

/** Safety: `predicate` holds at every triggering step (every step when no trigger is given). */
export function always<S>(
  name: string,
  predicate: Pred<S>,
  describeFailure: (state: S) => string,
  options?: { readonly trigger?: Pred<S> | undefined },
): LtlProperty<S> {
  const trigger = options?.trigger
  return {
    name,
    check: (trace) => {
      let triggers = 0
      for (const [i, state] of trace.entries()) {
        if (trigger !== undefined && !trigger(state)) {
          continue
        }
        triggers += 1
        if (!predicate(state)) {
          return { ok: false, atStep: i, reason: describeFailure(state), state, triggers }
        }
      }
      return settle(triggers, trace.length === 0)
    },
  }
}

/** Step transition: whenever `trigger` holds at step t, `nextGoal` holds at step t+1. */
export function alwaysNext<S>(
  name: string,
  trigger: Pred<S>,
  nextGoal: Pred<S>,
  describeFailure: (state: S, nextState: S) => string,
): LtlProperty<S> {
  return {
    name,
    check: (trace) => {
      let triggers = 0
      for (let i = 0; i < trace.length - 1; i += 1) {
        const [current, next] = [trace[i], trace[i + 1]]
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
      return settle(triggers)
    },
  }
}

/** Liveness: whenever `trigger` holds at step t, `goal` holds at some k >= t (within `withinSteps`). */
export function alwaysImpliesEventually<S>(
  name: string,
  trigger: Pred<S>,
  goal: Pred<S>,
  describeFailure: (state: S) => string,
  withinSteps?: number,
): LtlProperty<S> {
  return {
    name,
    check: (trace) => {
      let triggers = 0
      for (const [i, state] of trace.entries()) {
        if (!trigger(state)) {
          continue
        }
        triggers += 1
        const limit = withinSteps === undefined ? trace.length - 1 : i + withinSteps
        if (!trace.slice(i, limit + 1).some(goal)) {
          return { ok: false, atStep: i, reason: describeFailure(state), state, triggers }
        }
      }
      return settle(triggers)
    },
  }
}

/** Ordering: every step where `after` holds is preceded (at or before it) by a step where `before` held. */
export function precedes<S>(
  name: string,
  before: Pred<S>,
  after: Pred<S>,
  describeFailure: (state: S) => string,
): LtlProperty<S> {
  return {
    name,
    check: (trace) => {
      let triggers = 0
      let seenBefore = false
      for (const [i, state] of trace.entries()) {
        seenBefore = seenBefore || before(state)
        if (!after(state)) {
          continue
        }
        triggers += 1
        if (!seenBefore) {
          return { ok: false, atStep: i, reason: describeFailure(state), state, triggers }
        }
      }
      return settle(triggers)
    },
  }
}

export function evaluateLtlProperties<S>(
  trace: readonly S[],
  properties: readonly LtlProperty<S>[],
): LtlVerdict<S>[] {
  return properties.map((prop) => ({ name: prop.name, ...prop.check(trace) }))
}

/** One observed point in a Stack session trace (after an operator step, or at a write dispatch). */
export interface StackTraceStep {
  readonly operatorStep: number
  readonly cardId: string
  readonly state: Readonly<Record<string, unknown>>
  /** Mutation binding key dispatched at this point, when the step records a write intent. */
  readonly mutation?: string | undefined
}

function describeEvent(event: StackInvariantEvent): string {
  if ('mutation' in event) {
    return `write "${event.mutation}" is sent`
  }
  return 'card' in event ? `card "${event.card}" is active` : 'the state condition holds'
}

function eventHolds(event: StackInvariantEvent): Pred<StackTraceStep> {
  if ('mutation' in event) {
    return (step) => step.mutation === event.mutation
  }
  if ('card' in event) {
    return (step) => step.cardId === event.card
  }
  return (step) => evaluatePredicate(event.when, { state: step.state, user: { userId: '' } })
}

/** Compiles one declared `StackSpec.invariants` entry into a non-vacuous trace property. */
export function compileStackInvariant(
  id: string,
  invariant: StackInvariantSpec,
): LtlProperty<StackTraceStep> {
  switch (invariant.kind) {
    case 'always':
      return always(
        id,
        eventHolds(invariant.holds),
        () => `Expected ${describeEvent(invariant.holds)} at every step.`,
        {
          trigger: invariant.trigger === undefined ? undefined : eventHolds(invariant.trigger),
        },
      )
    case 'alwaysNext':
      return alwaysNext(
        id,
        eventHolds(invariant.trigger),
        eventHolds(invariant.next),
        () =>
          `Expected ${describeEvent(invariant.next)} right after ${describeEvent(invariant.trigger)}.`,
      )
    case 'eventually':
      return alwaysImpliesEventually(
        id,
        eventHolds(invariant.trigger),
        eventHolds(invariant.goal),
        () =>
          `Expected ${describeEvent(invariant.goal)} after ${describeEvent(invariant.trigger)}.`,
        invariant.withinSteps,
      )
    case 'precedes':
      return precedes(
        id,
        eventHolds(invariant.before),
        eventHolds(invariant.after),
        () =>
          `Expected ${describeEvent(invariant.before)} before ${describeEvent(invariant.after)}.`,
      )
    default:
      return assertNever(invariant)
  }
}

export type StackInvariantVerdict = LtlVerdict<StackTraceStep>

/** Evaluates every declared invariant of `spec` over one trace (zero-trigger invariants fail closed). */
export function evaluateStackInvariants(
  spec: StackSpec,
  trace: readonly StackTraceStep[],
): StackInvariantVerdict[] {
  const properties = Object.entries(spec.invariants ?? {}).map(([id, inv]) =>
    compileStackInvariant(id, inv),
  )
  return evaluateLtlProperties(trace, properties)
}

export interface StackInvariantMonitor {
  readonly observe: (step: StackTraceStep) => readonly StackInvariantVerdict[]
  readonly verdicts: () => readonly StackInvariantVerdict[]
}

/** Runtime monitor re-checking declared invariants over a bounded live trace after each observed step. */
export function createStackInvariantMonitor(
  spec: StackSpec,
  maxSteps = 500,
): StackInvariantMonitor {
  const trace: StackTraceStep[] = []
  let latest: readonly StackInvariantVerdict[] = evaluateStackInvariants(spec, trace)
  return {
    observe(step) {
      trace.push(step)
      trace.splice(0, Math.max(0, trace.length - maxSteps))
      latest = evaluateStackInvariants(spec, trace)
      return latest
    },
    verdicts: () => latest,
  }
}
