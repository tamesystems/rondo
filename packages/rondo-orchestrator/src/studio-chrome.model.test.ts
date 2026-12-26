import { assertTestCoverage, createSut, propertyTest, testPaths } from '@xstate/test'
import * as fc from 'fast-check-v4'
import { describe, expect, it } from 'vite-plus/test'
import { createMachine, types } from 'xstate'

import {
  createStudioChromeState,
  studioModalOf,
  transitionStudioChrome,
  type StudioChromeContext,
  type StudioChromeSnapshot,
  type StudioModalPhase,
  type StudioTab,
} from './core.ts'

// Model-Based Testing (@xstate/test v2 + XState v6) for `studioChromeFSM`:
// Verifies modal mutual exclusion (Lifecycle vs AI Architect), atomic `DEBUG_FAILED_RUN`
// and `APPLY_AI_BLUEPRINT` jumps, non-flow tab auto-closing Add Step, and layered Escape dismissal.

function dismissPanelModel(ctx: StudioChromeContext): StudioChromeContext {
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

const studioChromeModel = createMachine({
  id: 'orchestratorStudioChromeModel',
  schemas: {
    context: types<StudioChromeContext>(),
    events: {
      SELECT_OPS: types<Record<string, never>>(),
      SELECT_FLOW: types<Record<string, never>>(),
      TOGGLE_DEBUGGER: types<Record<string, never>>(),
      TOGGLE_EDIT_STEPS: types<Record<string, never>>(),
      TOGGLE_ADD_STEP: types<Record<string, never>>(),
      OPEN_LIFECYCLE_MODAL: types<Record<string, never>>(),
      OPEN_AI_ARCHITECT: types<Record<string, never>>(),
      CLOSE_MODAL: types<Record<string, never>>(),
      APPLY_AI_BLUEPRINT: types<Record<string, never>>(),
      DEBUG_FAILED_RUN: types<Record<string, never>>(),
      RESET_FOR_UDO: types<Record<string, never>>(),
      ESCAPE: types<Record<string, never>>(),
    },
  },
  context: {
    activeTab: 'flow',
    debuggerOpen: false,
    editStepsOpen: false,
    addStepOpen: false,
  },
  initial: 'idle',
  states: {
    idle: {
      on: {
        SELECT_OPS: ({ context }) => ({
          context: { ...context, activeTab: 'ops' as StudioTab, addStepOpen: false },
        }),
        SELECT_FLOW: ({ context }) => ({
          context: { ...context, activeTab: 'flow' as StudioTab },
        }),
        TOGGLE_DEBUGGER: ({ context }) => ({
          context: {
            ...context,
            activeTab: 'flow' as StudioTab,
            debuggerOpen: !context.debuggerOpen,
          },
        }),
        TOGGLE_EDIT_STEPS: ({ context }) => ({
          context: {
            ...context,
            activeTab: 'flow' as StudioTab,
            editStepsOpen: !context.editStepsOpen,
          },
        }),
        TOGGLE_ADD_STEP: ({ context }) => ({
          context: {
            ...context,
            activeTab: 'flow' as StudioTab,
            addStepOpen: !context.addStepOpen,
          },
        }),
        OPEN_LIFECYCLE_MODAL: { target: 'lifecycleModal' },
        OPEN_AI_ARCHITECT: { target: 'aiArchitectModal' },
        DEBUG_FAILED_RUN: ({ context }) => ({
          context: {
            ...context,
            activeTab: 'flow' as StudioTab,
            debuggerOpen: true,
            addStepOpen: false,
          },
        }),
        RESET_FOR_UDO: ({ context }) => ({
          context: { ...context, activeTab: 'flow' as StudioTab, addStepOpen: false },
        }),
        ESCAPE: ({ context }) => ({
          context: dismissPanelModel(context),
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
            activeTab: 'flow' as StudioTab,
            debuggerOpen: true,
            addStepOpen: false,
          },
        }),
        RESET_FOR_UDO: ({ context }) => ({
          target: 'idle',
          context: { ...context, activeTab: 'flow' as StudioTab, addStepOpen: false },
        }),
      },
    },
    aiArchitectModal: {
      on: {
        CLOSE_MODAL: { target: 'idle' },
        ESCAPE: { target: 'idle' },
        OPEN_LIFECYCLE_MODAL: { target: 'lifecycleModal' },
        APPLY_AI_BLUEPRINT: ({ context }) => ({
          target: 'idle',
          context: { ...context, activeTab: 'flow' as StudioTab, addStepOpen: false },
        }),
        DEBUG_FAILED_RUN: ({ context }) => ({
          target: 'idle',
          context: {
            ...context,
            activeTab: 'flow' as StudioTab,
            debuggerOpen: true,
            addStepOpen: false,
          },
        }),
        RESET_FOR_UDO: ({ context }) => ({
          target: 'idle',
          context: { ...context, activeTab: 'flow' as StudioTab, addStepOpen: false },
        }),
      },
    },
  },
})

interface ChromeSutView {
  readonly modal: StudioModalPhase
  readonly activeTab: StudioTab
  readonly debuggerOpen: boolean
  readonly editStepsOpen: boolean
  readonly addStepOpen: boolean
}

function createChromeSut() {
  return createSut(studioChromeModel, {
    create: () => {
      let state: StudioChromeSnapshot = createStudioChromeState()
      const send = (ev: Parameters<typeof transitionStudioChrome>[1]) => {
        state = transitionStudioChrome(state, ev)
      }
      return {
        events: {
          SELECT_OPS: () => send({ type: 'SELECT_TAB', tab: 'ops' }),
          SELECT_FLOW: () => send({ type: 'SELECT_TAB', tab: 'flow' }),
          TOGGLE_DEBUGGER: () => send({ type: 'TOGGLE_DEBUGGER' }),
          TOGGLE_EDIT_STEPS: () => send({ type: 'TOGGLE_EDIT_STEPS' }),
          TOGGLE_ADD_STEP: () => send({ type: 'TOGGLE_ADD_STEP' }),
          OPEN_LIFECYCLE_MODAL: () => send({ type: 'OPEN_LIFECYCLE_MODAL' }),
          OPEN_AI_ARCHITECT: () => send({ type: 'OPEN_AI_ARCHITECT' }),
          CLOSE_MODAL: () => send({ type: 'CLOSE_MODAL' }),
          APPLY_AI_BLUEPRINT: () => send({ type: 'APPLY_AI_BLUEPRINT' }),
          DEBUG_FAILED_RUN: () => send({ type: 'DEBUG_FAILED_RUN' }),
          RESET_FOR_UDO: () => send({ type: 'RESET_FOR_UDO' }),
          ESCAPE: () => send({ type: 'ESCAPE' }),
        },
        read: (): ChromeSutView => ({
          modal: studioModalOf(state),
          activeTab: state.context.activeTab,
          debuggerOpen: state.context.debuggerOpen,
          editStepsOpen: state.context.editStepsOpen,
          addStepOpen: state.context.addStepOpen,
        }),
      }
    },
    equivalent: (model, observed) => {
      expect(observed).toEqual(model)
      return true
    },
    projectModel: (snapshot): ChromeSutView => ({
      modal: snapshot.value as StudioModalPhase,
      activeTab: snapshot.context.activeTab,
      debuggerOpen: snapshot.context.debuggerOpen,
      editStepsOpen: snapshot.context.editStepsOpen,
      addStepOpen: snapshot.context.addStepOpen,
    }),
  })
}

const serializeChrome = (snapshot: {
  readonly value: unknown
  readonly context: StudioChromeContext
}): string =>
  `${String(snapshot.value)}:${snapshot.context.activeTab}:${Number(snapshot.context.debuggerOpen)}${Number(snapshot.context.editStepsOpen)}${Number(snapshot.context.addStepOpen)}`

describe('studioChromeFSM — XState v6 Model-Based & Property-Based Tests', () => {
  it('covers 100% of modal phases, transitions, and layered Escape dismissal', async () => {
    const { coverage, results } = await testPaths(studioChromeModel, {
      pathGenerator: 'edges',
      serializeState: serializeChrome,
      events: {
        SELECT_OPS: fc.constant({}),
        SELECT_FLOW: fc.constant({}),
        TOGGLE_DEBUGGER: fc.constant({}),
        TOGGLE_EDIT_STEPS: fc.constant({}),
        TOGGLE_ADD_STEP: fc.constant({}),
        OPEN_LIFECYCLE_MODAL: fc.constant({}),
        OPEN_AI_ARCHITECT: fc.constant({}),
        CLOSE_MODAL: fc.constant({}),
        APPLY_AI_BLUEPRINT: fc.constant({}),
        DEBUG_FAILED_RUN: fc.constant({}),
        RESET_FOR_UDO: fc.constant({}),
        ESCAPE: fc.constant({}),
      },
      sut: createChromeSut(),
      failures: true,
    })

    expect(results.length).toBeGreaterThan(0)
    assertTestCoverage(coverage, {
      stateNodes: 1,
      transitions: 1,
      unknown: 'fail',
      sutComparisons: 1,
    })
  })

  it('fast-check property test preserves modal exclusivity & non-flow Add Step invariant', async () => {
    const evCfg = {
      generate: fc.constant({}),
      when: ({
        snapshot,
        event,
      }: {
        readonly snapshot: { can(ev: unknown): boolean }
        readonly event: unknown
      }) => snapshot.can(event),
    }

    const propResult = await propertyTest(studioChromeModel, {
      numRuns: 40,
      maxCommands: 18,
      seed: 20261212,
      events: {
        SELECT_OPS: evCfg,
        SELECT_FLOW: evCfg,
        TOGGLE_DEBUGGER: evCfg,
        TOGGLE_EDIT_STEPS: evCfg,
        TOGGLE_ADD_STEP: evCfg,
        OPEN_LIFECYCLE_MODAL: evCfg,
        OPEN_AI_ARCHITECT: evCfg,
        CLOSE_MODAL: evCfg,
        APPLY_AI_BLUEPRINT: evCfg,
        DEBUG_FAILED_RUN: evCfg,
        RESET_FOR_UDO: evCfg,
        ESCAPE: evCfg,
      },
      invariant: ({ snapshot }) => {
        const phase = snapshot.value as StudioModalPhase
        expect(['idle', 'lifecycleModal', 'aiArchitectModal']).toContain(phase)
        if (snapshot.context.activeTab !== 'flow') {
          expect(snapshot.context.addStepOpen).toBe(false)
        }
      },
      sut: createChromeSut(),
      failures: true,
    })

    assertTestCoverage(propResult.coverage, {
      stateNodes: 1,
      sutComparisons: 1,
    })
  })
})
