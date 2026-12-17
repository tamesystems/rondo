import { setup, types } from 'xstate/fsm'

// Explicit XState v6 compact FSM owning Orchestrator Studio's top-level chrome state:
// active tab, mutually-exclusive modals (Lifecycle & OMW vs AI Architect), and Flow panels.
// Eliminates impossible simultaneous modal booleans and centralizes layered Escape dismissal.

export type StudioTab = 'flow' | 'impact' | 'test' | 'diff' | 'ops'
export type StudioModalPhase =
  | 'idle'
  | 'lifecycleModal'
  | 'aiArchitectModal'
  | 'liveRunConfirmModal'

export interface StudioChromeContext {
  readonly activeTab: StudioTab
  readonly debuggerOpen: boolean
  readonly editStepsOpen: boolean
  readonly addStepOpen: boolean
}

export type StudioChromeEvent =
  | { readonly type: 'SELECT_TAB'; readonly tab: StudioTab }
  | { readonly type: 'TOGGLE_DEBUGGER' }
  | { readonly type: 'TOGGLE_EDIT_STEPS' }
  | { readonly type: 'TOGGLE_ADD_STEP' }
  | { readonly type: 'OPEN_LIFECYCLE_MODAL' }
  | { readonly type: 'OPEN_AI_ARCHITECT' }
  | { readonly type: 'OPEN_LIVE_RUN_CONFIRM' }
  | { readonly type: 'CLOSE_MODAL' }
  | { readonly type: 'APPLY_AI_BLUEPRINT' }
  | { readonly type: 'DEBUG_FAILED_RUN' }
  | { readonly type: 'RESET_FOR_UDO' }
  | { readonly type: 'ESCAPE' }

const INITIAL_CONTEXT: StudioChromeContext = {
  activeTab: 'flow',
  debuggerOpen: false,
  editStepsOpen: false,
  addStepOpen: false,
}

function dismissFlowPanel(ctx: StudioChromeContext): StudioChromeContext {
  if (ctx.addStepOpen) {
    return { ...ctx, addStepOpen: false }
  }
  if (ctx.editStepsOpen) {
    return { ...ctx, editStepsOpen: false }
  }
  if (ctx.debuggerOpen) {
    return { ...ctx, debuggerOpen: false }
  }
  return ctx
}

const chromeSetup = setup({
  schemas: {
    context: types<StudioChromeContext>(),
    events: {
      SELECT_TAB: types<{ readonly tab: StudioTab }>(),
      TOGGLE_DEBUGGER: types<Record<string, never>>(),
      TOGGLE_EDIT_STEPS: types<Record<string, never>>(),
      TOGGLE_ADD_STEP: types<Record<string, never>>(),
      OPEN_LIFECYCLE_MODAL: types<Record<string, never>>(),
      OPEN_AI_ARCHITECT: types<Record<string, never>>(),
      OPEN_LIVE_RUN_CONFIRM: types<Record<string, never>>(),
      CLOSE_MODAL: types<Record<string, never>>(),
      APPLY_AI_BLUEPRINT: types<Record<string, never>>(),
      DEBUG_FAILED_RUN: types<Record<string, never>>(),
      RESET_FOR_UDO: types<Record<string, never>>(),
      ESCAPE: types<Record<string, never>>(),
    },
  },
})

export const studioChromeFSM = chromeSetup.createFSM({
  id: 'orchestratorStudioChrome',
  initial: 'idle',
  context: INITIAL_CONTEXT,
  states: {
    idle: {
      on: {
        SELECT_TAB: ({ context, event }) => ({
          context: {
            ...context,
            activeTab: event.tab,
            addStepOpen: event.tab === 'flow' ? context.addStepOpen : false,
          },
        }),
        TOGGLE_DEBUGGER: ({ context }) => ({
          context: { ...context, activeTab: 'flow', debuggerOpen: !context.debuggerOpen },
        }),
        TOGGLE_EDIT_STEPS: ({ context }) => ({
          context: { ...context, activeTab: 'flow', editStepsOpen: !context.editStepsOpen },
        }),
        TOGGLE_ADD_STEP: ({ context }) => ({
          context: { ...context, activeTab: 'flow', addStepOpen: !context.addStepOpen },
        }),
        OPEN_LIFECYCLE_MODAL: { target: 'lifecycleModal' },
        OPEN_AI_ARCHITECT: { target: 'aiArchitectModal' },
        OPEN_LIVE_RUN_CONFIRM: { target: 'liveRunConfirmModal' },
        DEBUG_FAILED_RUN: ({ context }) => ({
          context: {
            ...context,
            activeTab: 'flow',
            debuggerOpen: true,
            addStepOpen: false,
          },
        }),
        RESET_FOR_UDO: ({ context }) => ({
          context: {
            ...context,
            activeTab: 'flow',
            addStepOpen: false,
          },
        }),
        ESCAPE: ({ context }) => ({
          context: dismissFlowPanel(context),
        }),
      },
    },
    lifecycleModal: {
      on: {
        CLOSE_MODAL: { target: 'idle' },
        ESCAPE: { target: 'idle' },
        OPEN_AI_ARCHITECT: { target: 'aiArchitectModal' },
        DEBUG_FAILED_RUN: ({ context }) => ({
          target: 'idle',
          context: {
            ...context,
            activeTab: 'flow',
            debuggerOpen: true,
            addStepOpen: false,
          },
        }),
        RESET_FOR_UDO: ({ context }) => ({
          target: 'idle',
          context: { ...context, activeTab: 'flow', addStepOpen: false },
        }),
      },
    },
    aiArchitectModal: {
      on: {
        CLOSE_MODAL: { target: 'idle' },
        ESCAPE: { target: 'idle' },
        OPEN_LIFECYCLE_MODAL: { target: 'lifecycleModal' },
        OPEN_LIVE_RUN_CONFIRM: { target: 'liveRunConfirmModal' },
        APPLY_AI_BLUEPRINT: ({ context }) => ({
          target: 'idle',
          context: { ...context, activeTab: 'flow', addStepOpen: false },
        }),
        DEBUG_FAILED_RUN: ({ context }) => ({
          target: 'idle',
          context: {
            ...context,
            activeTab: 'flow',
            debuggerOpen: true,
            addStepOpen: false,
          },
        }),
        RESET_FOR_UDO: ({ context }) => ({
          target: 'idle',
          context: { ...context, activeTab: 'flow', addStepOpen: false },
        }),
      },
    },
    liveRunConfirmModal: {
      on: {
        CLOSE_MODAL: { target: 'idle' },
        ESCAPE: { target: 'idle' },
        OPEN_LIFECYCLE_MODAL: { target: 'lifecycleModal' },
        OPEN_AI_ARCHITECT: { target: 'aiArchitectModal' },
        RESET_FOR_UDO: ({ context }) => ({
          target: 'idle',
          context: { ...context, activeTab: 'flow', addStepOpen: false },
        }),
      },
    },
  },
})

export type StudioChromeSnapshot = ReturnType<typeof studioChromeFSM.getInitialSnapshot>

/** Creates the initial Orchestrator Studio chrome FSM snapshot. */
export function createStudioChromeState(initialTab: StudioTab = 'flow'): StudioChromeSnapshot {
  const initial = studioChromeFSM.getInitialSnapshot()
  return initialTab === 'flow'
    ? initial
    : transitionStudioChrome(initial, { type: 'SELECT_TAB', tab: initialTab })
}

/** Pure transition helper for Orchestrator Studio chrome state. */
export function transitionStudioChrome(
  current: StudioChromeSnapshot,
  event: StudioChromeEvent,
): StudioChromeSnapshot {
  return studioChromeFSM.transition(current, event)[0]
}

/** Reads the strongly typed modal phase from a chrome snapshot. */
export function studioModalOf(snapshot: StudioChromeSnapshot): StudioModalPhase {
  return snapshot.value as StudioModalPhase
}
