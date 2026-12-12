import { createFSM } from 'xstate/fsm'

// Explicit XState v6 compact FSM modeling StackSession's top-level control lifecycle.
// Replaces ad-hoc overlapping boolean combinations with a single inspectable state graph.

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
  | { readonly type: 'RESET' }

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
        RESET: { target: 'idle' },
      },
    },
    confirming: {
      on: {
        CANCEL_CONFIRM: { target: 'idle' },
        START_WORK: { target: 'running' },
        START_BULK: { target: 'bulkRunning' },
        REQUIRE_RECONCILE: { target: 'reconciling' },
        RESET: { target: 'idle' },
      },
    },
    running: {
      on: {
        FINISH_WORK: { target: 'idle' },
        PROMPT_CONFIRM: { target: 'confirming' },
        REQUIRE_RECONCILE: { target: 'reconciling' },
        RESET: { target: 'idle' },
      },
    },
    bulkRunning: {
      on: {
        FINISH_BULK: { target: 'idle' },
        REQUIRE_RECONCILE: { target: 'reconciling' },
        RESET: { target: 'idle' },
      },
    },
    reconciling: {
      on: {
        ACK_RECONCILE: { target: 'idle' },
        RESET: { target: 'idle' },
      },
    },
  },
})

export type SessionFsmSnapshot = ReturnType<typeof stackSessionFSM.getInitialSnapshot>

/** Transitions the compact StackSession control FSM to its next phase. */
export function transitionSessionFsm(
  current: SessionFsmSnapshot,
  event: SessionControlEvent,
): SessionFsmSnapshot {
  return stackSessionFSM.transition(current, event)[0]
}

/** Reads the strongly typed `SessionControlPhase` from an FSM snapshot. */
export function sessionPhaseOf(snapshot: SessionFsmSnapshot): SessionControlPhase {
  return snapshot.value as SessionControlPhase
}
