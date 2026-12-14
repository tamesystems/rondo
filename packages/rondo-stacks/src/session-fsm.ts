import { createFSM } from 'xstate/fsm'

// Explicit XState v6 compact FSM owning StackSession's top-level control lifecycle.
// Authoritative source of truth for `sessionPhase` and `busy` — disallowed transitions
// (e.g., starting work or bulk while reconciling) are explicitly rejected rather than
// allowed to drift via shadow booleans.

export type SessionControlPhase = 'idle' | 'confirming' | 'running' | 'bulkRunning' | 'reconciling'

export type SessionControlEvent =
  | { readonly type: 'PROMPT_CONFIRM' }
  | { readonly type: 'CANCEL_CONFIRM' }
  | { readonly type: 'START_WORK' }
  | { readonly type: 'FINISH_WORK' }
  | { readonly type: 'START_BULK' }
  | { readonly type: 'FINISH_BULK' }
  | { readonly type: 'REQUIRE_RECONCILE' }
  | { readonly type: 'ACK_RECONCILE' }
  | { readonly type: 'CHANGE_CONTEXT' }
  | { readonly type: 'RESET' }

const ALLOWED_EVENTS_BY_PHASE: Readonly<
  Record<SessionControlPhase, ReadonlySet<SessionControlEvent['type']>>
> = {
  idle: new Set([
    'PROMPT_CONFIRM',
    'START_WORK',
    'START_BULK',
    'REQUIRE_RECONCILE',
    'CHANGE_CONTEXT',
    'RESET',
  ]),
  confirming: new Set([
    'CANCEL_CONFIRM',
    'START_WORK',
    'START_BULK',
    'REQUIRE_RECONCILE',
    'CHANGE_CONTEXT',
    'RESET',
  ]),
  running: new Set([
    'FINISH_WORK',
    'PROMPT_CONFIRM',
    'REQUIRE_RECONCILE',
    'CHANGE_CONTEXT',
    'RESET',
  ]),
  bulkRunning: new Set(['FINISH_BULK', 'REQUIRE_RECONCILE', 'CHANGE_CONTEXT', 'RESET']),
  reconciling: new Set(['ACK_RECONCILE', 'CHANGE_CONTEXT', 'RESET']),
}

export const stackSessionFSM = createFSM<Record<string, never>, SessionControlEvent>({
  id: 'stackSessionControl',
  initial: 'idle',
  context: {},
  states: {
    idle: {
      on: {
        PROMPT_CONFIRM: { target: 'confirming' },
        START_WORK: { target: 'running' },
        START_BULK: { target: 'bulkRunning' },
        REQUIRE_RECONCILE: { target: 'reconciling' },
        CHANGE_CONTEXT: { target: 'idle' },
        RESET: { target: 'idle' },
      },
    },
    confirming: {
      on: {
        CANCEL_CONFIRM: { target: 'idle' },
        START_WORK: { target: 'running' },
        START_BULK: { target: 'bulkRunning' },
        REQUIRE_RECONCILE: { target: 'reconciling' },
        CHANGE_CONTEXT: { target: 'idle' },
        RESET: { target: 'idle' },
      },
    },
    running: {
      on: {
        FINISH_WORK: { target: 'idle' },
        PROMPT_CONFIRM: { target: 'confirming' },
        REQUIRE_RECONCILE: { target: 'reconciling' },
        CHANGE_CONTEXT: { target: 'idle' },
        RESET: { target: 'idle' },
      },
    },
    bulkRunning: {
      on: {
        FINISH_BULK: { target: 'idle' },
        REQUIRE_RECONCILE: { target: 'reconciling' },
        CHANGE_CONTEXT: { target: 'idle' },
        RESET: { target: 'idle' },
      },
    },
    reconciling: {
      on: {
        ACK_RECONCILE: { target: 'idle' },
        CHANGE_CONTEXT: { target: 'idle' },
        RESET: { target: 'idle' },
      },
    },
  },
})

export type SessionFsmSnapshot = ReturnType<typeof stackSessionFSM.getInitialSnapshot>

export interface SessionFsmTransitionResult {
  readonly accepted: boolean
  readonly snapshot: SessionFsmSnapshot
}

/** Returns `true` when the FSM phase represents active foreground or bulk execution. */
export function isSessionBusyPhase(phase: SessionControlPhase): boolean {
  return phase === 'running' || phase === 'bulkRunning'
}

/** Returns `true` iff `event` is permitted from `current`'s control phase. */
export function canTransitionSessionFsm(
  current: SessionFsmSnapshot,
  event: SessionControlEvent,
): boolean {
  const phase = sessionPhaseOf(current)
  return ALLOWED_EVENTS_BY_PHASE[phase].has(event.type)
}

/**
 * Attempts to transition the compact StackSession control FSM, reporting whether the event
 * was accepted or rejected by the current phase.
 */
export function tryTransitionSessionFsm(
  current: SessionFsmSnapshot,
  event: SessionControlEvent,
): SessionFsmTransitionResult {
  if (!canTransitionSessionFsm(current, event)) {
    return { accepted: false, snapshot: current }
  }
  return { accepted: true, snapshot: stackSessionFSM.transition(current, event)[0] }
}

/** Transitions the compact StackSession control FSM to its next phase. */
export function transitionSessionFsm(
  current: SessionFsmSnapshot,
  event: SessionControlEvent,
): SessionFsmSnapshot {
  return tryTransitionSessionFsm(current, event).snapshot
}

/** Reads the strongly typed `SessionControlPhase` from an FSM snapshot. */
export function sessionPhaseOf(snapshot: SessionFsmSnapshot): SessionControlPhase {
  return snapshot.value as SessionControlPhase
}
