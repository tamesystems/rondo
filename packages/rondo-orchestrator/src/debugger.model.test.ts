import { assertTestCoverage, createSut, propertyTest, testPaths } from '@xstate/test'
import * as fc from 'fast-check'
import * as fc4 from 'fast-check-v4'
import { describe, expect, it } from 'vite-plus/test'
import { createMachine, types } from 'xstate'

import {
  buildLexStatementDragCandidates,
  computeSourceFingerprint,
  countLogicExtensionStatements,
  createLocalDebugController,
  createStepBaseline,
  foldStepIdentity,
  type LogicExtensionStatement,
  type OrchestrationDocument,
} from './core.ts'

// Model-Based Testing (@xstate/test v2 + XState v6) for `OrchestrationDebugController`
// and Property-Based Testing (fast-check) for Logic Extension D2 Declarative Dragging.

const DEBUG_STEP_IDS = ['dbg_s1', 'dbg_s2', 'dbg_s3'] as const

const DEBUG_DOC: OrchestrationDocument = {
  omwObjectName: 'ORCH_DBG_MODEL',
  name: 'ORCH_DebugModel',
  description: '3-step deterministic orchestration for Debugger MBT',
  productCode: '55',
  lifecycle: 'personal',
  inputs: [{ name: 'ItemNumber', type: 'String', required: true, extra: {} }],
  outputs: [{ name: 'Result', type: 'String', extra: {} }],
  steps: [
    {
      id: DEBUG_STEP_IDS[0],
      name: 'Step 1 Query',
      type: 'DataRequest',
      transformations: [{ target: 'LITM', source: 'ItemNumber', extra: {} }],
      trueActions: [],
      falseActions: [],
      extra: {},
    },
    {
      id: DEBUG_STEP_IDS[1],
      name: 'Step 2 Logic',
      type: 'LogicExtension',
      transformations: [],
      trueActions: [],
      falseActions: [],
      extra: {},
    },
    {
      id: DEBUG_STEP_IDS[2],
      name: 'Step 3 Post',
      type: 'FormRequest',
      transformations: [],
      trueActions: [],
      falseActions: [],
      extra: {},
    },
  ],
  sourceFingerprint: computeSourceFingerprint({ name: 'ORCH_DebugModel' }),
  rawSnapshot: {
    name: 'ORCH_DebugModel',
    orchestrationSteps: [
      {
        id: 'dbg_s1',
        name: 'Step 1 Query',
        type: 'ServiceRequest',
        subType: 'DATA_REQUEST',
        transformations: [{ input: 'ItemNumber', output: 'LITM' }],
      },
      { id: 'dbg_s2', name: 'Step 2 Logic', type: 'LogicExtension' },
      { id: 'dbg_s3', name: 'Step 3 Post', type: 'ServiceRequest', subType: 'FORM_REQUEST' },
    ],
  },
}

const DEBUG_STEP_INDEX = foldStepIdentity(
  createStepBaseline({ namespace: 'debug-model', snapshot: DEBUG_DOC.rawSnapshot }),
  [],
).index
const DEBUG_STEP_KEYS = DEBUG_STEP_INDEX.keys

interface DebuggerModelCtx {
  readonly stepIndex: number
  readonly bpOnLast: boolean
}

const debuggerModel = createMachine({
  id: 'orchestrationDebugger',
  schemas: {
    context: types<DebuggerModelCtx>(),
    events: {
      START: types<Record<string, never>>(),
      TOGGLE_BP_LAST: types<Record<string, never>>(),
      STEP_NEXT: types<Record<string, never>>(),
      CONTINUE: types<Record<string, never>>(),
      STOP: types<Record<string, never>>(),
    },
  },
  context: {
    stepIndex: -1,
    bpOnLast: false,
  },
  initial: 'idle',
  states: {
    idle: {
      on: {
        TOGGLE_BP_LAST: ({ context }) => ({
          context: { ...context, bpOnLast: !context.bpOnLast },
        }),
        START: ({ context }) => ({
          target: 'paused' as const,
          context: { ...context, stepIndex: 0 },
        }),
      },
    },
    paused: {
      on: {
        TOGGLE_BP_LAST: ({ context }) => ({
          context: { ...context, bpOnLast: !context.bpOnLast },
        }),
        STEP_NEXT: ({ context }) => {
          const next = context.stepIndex + 1
          if (next >= DEBUG_STEP_IDS.length) {
            return {
              target: 'completed' as const,
              context: { ...context, stepIndex: DEBUG_STEP_IDS.length },
            }
          }
          return {
            context: { ...context, stepIndex: next },
          }
        },
        CONTINUE: ({ context }) => {
          if (context.bpOnLast && context.stepIndex < DEBUG_STEP_IDS.length - 1) {
            return {
              context: { ...context, stepIndex: DEBUG_STEP_IDS.length - 1 },
            }
          }
          return {
            target: 'completed' as const,
            context: { ...context, stepIndex: DEBUG_STEP_IDS.length },
          }
        },
        STOP: ({ context }) => ({
          target: 'stopped' as const,
          context,
        }),
      },
    },
    completed: {
      on: {
        TOGGLE_BP_LAST: ({ context }) => ({
          context: { ...context, bpOnLast: !context.bpOnLast },
        }),
        START: ({ context }) => ({
          target: 'paused' as const,
          context: { ...context, stepIndex: 0 },
        }),
      },
    },
    stopped: {
      on: {
        START: ({ context }) => ({
          target: 'paused' as const,
          context: { ...context, stepIndex: 0 },
        }),
      },
    },
  },
})

describe('MBT (@xstate/test): OrchestrationDebugController Lifecycle', () => {
  it('covers 100% of debugger states, breakpoints, step-through, continue-to-BP, and stop transitions', async () => {
    const sut = createSut(debuggerModel, {
      create: () => {
        const ctrl = createLocalDebugController(() => ({
          doc: DEBUG_DOC,
          stepIndex: DEBUG_STEP_INDEX,
        }))
        return {
          events: {
            START: async () => {
              await ctrl.start({ ItemNumber: '220' })
            },
            TOGGLE_BP_LAST: () => {
              ctrl.toggleBreakpoint(DEBUG_STEP_KEYS[2] as never)
            },
            STEP_NEXT: async () => {
              await ctrl.stepNext()
            },
            CONTINUE: async () => {
              await ctrl.continueToBreakpoint()
            },
            STOP: async () => {
              await ctrl.stop()
            },
          },
          read: () => {
            const snap = ctrl.getSnapshot()
            return {
              status: snap.status,
              stepIndex: snap.currentStepIndex,
              bpOnLast: snap.breakpoints.includes(DEBUG_STEP_KEYS[2] as never),
              currentStepKey: snap.currentStepKey ?? null,
            }
          },
        }
      },
      equivalent: (model, observed) => {
        expect(observed).toEqual(model)
        return true
      },
      projectModel: (snapshot) => ({
        status: snapshot.value,
        stepIndex: snapshot.context.stepIndex,
        bpOnLast: snapshot.context.bpOnLast,
        currentStepKey:
          snapshot.value === 'paused'
            ? (DEBUG_STEP_KEYS[snapshot.context.stepIndex] ?? null)
            : null,
      }),
    })

    const { coverage, results } = await testPaths(debuggerModel, {
      pathGenerator: 'edges',
      serializeState: (snapshot) =>
        JSON.stringify({
          value: snapshot.value,
          stepIndex: snapshot.context.stepIndex,
          bpOnLast: snapshot.context.bpOnLast,
        }),
      events: {
        START: fc4.constant({}),
        TOGGLE_BP_LAST: fc4.constant({}),
        STEP_NEXT: fc4.constant({}),
        CONTINUE: fc4.constant({}),
        STOP: fc4.constant({}),
      },
      sut,
      failures: true,
    })

    expect(results.length).toBeGreaterThan(0)
    assertTestCoverage(coverage, {
      stateNodes: 1,
      transitions: 1,
      unknown: 'fail',
      sutComparisons: 1,
    })

    const evCfg = {
      generate: fc4.constant({}),
      when: ({
        snapshot,
        event,
      }: {
        readonly snapshot: { can(ev: unknown): boolean }
        readonly event: unknown
      }) => snapshot.can(event),
    }

    const prop = await propertyTest(debuggerModel, {
      numRuns: 30,
      maxCommands: 14,
      seed: 20261212,
      events: {
        START: evCfg,
        TOGGLE_BP_LAST: evCfg,
        STEP_NEXT: evCfg,
        CONTINUE: evCfg,
        STOP: evCfg,
      },
      invariant: ({ snapshot }) => {
        if (snapshot.value === 'paused') {
          expect(snapshot.context.stepIndex).toBeGreaterThanOrEqual(0)
          expect(snapshot.context.stepIndex).toBeLessThan(DEBUG_STEP_IDS.length)
        }
      },
      sut,
      failures: true,
    })
    assertTestCoverage(prop.coverage, {
      stateNodes: 1,
      sutComparisons: 1,
    })
  })
})

function collectLexIds(list: readonly LogicExtensionStatement[]): string[] {
  const ids: string[] = []
  for (const s of list) {
    ids.push(s.id)
    if (s.kind === 'if_else') {
      ids.push(...collectLexIds(s.thenStatements), ...collectLexIds(s.elseStatements))
    } else if (s.kind === 'while_loop') {
      ids.push(...collectLexIds(s.bodyStatements))
    }
  }
  return ids
}

describe('PBT (fast-check): Logic Extension D2 Declarative Dragging Invariants', () => {
  it('never loses, duplicates, or self-nests statements across arbitrary root, THEN/ELSE, and While trees', async () => {
    const itemArb = fc.record({
      kind: fc.constantFrom<'assignment' | 'table_io' | 'if_else' | 'while_loop'>(
        'assignment',
        'table_io',
        'if_else',
        'while_loop',
      ),
      childA: fc.integer({ min: 0, max: 2 }),
      childB: fc.integer({ min: 0, max: 2 }),
    })

    await fc.assert(
      fc.property(fc.array(itemArb, { minLength: 2, maxLength: 5 }), (specs) => {
        let seq = 0
        const mkAssign = (): LogicExtensionStatement => {
          seq += 1
          return {
            id: `lex_${seq}`,
            kind: 'assignment',
            target: `Var${seq}`,
            expression: String(seq),
            extra: {},
          }
        }
        const tree: LogicExtensionStatement[] = specs.map((sp) => {
          seq += 1
          const id = `lex_${seq}`
          if (sp.kind === 'if_else') {
            return {
              id,
              kind: 'if_else',
              condition: 'true',
              thenStatements: Array.from({ length: sp.childA }, mkAssign),
              elseStatements: Array.from({ length: sp.childB }, mkAssign),
              extra: {},
            }
          }
          if (sp.kind === 'while_loop') {
            return {
              id,
              kind: 'while_loop',
              condition: 'Counter < 2',
              bodyStatements: Array.from({ length: sp.childA }, mkAssign),
              extra: {},
            }
          }
          if (sp.kind === 'table_io') {
            return {
              id,
              kind: 'table_io',
              operation: 'fetchSingle',
              table: 'F03012',
              where: [],
              mappings: [],
              extra: {},
            }
          }
          return {
            id,
            kind: 'assignment',
            target: `Root${seq}`,
            expression: '0',
            extra: {},
          }
        })

        const expectedIds = collectLexIds(tree).sort()
        const expectedCount = countLogicExtensionStatements(tree)

        for (const draggedId of expectedIds) {
          const candidates = buildLexStatementDragCandidates(tree, draggedId)
          expect(candidates.length).toBeGreaterThanOrEqual(1)
          expect(candidates.some((c) => c.state === tree)).toBe(true)
          for (const cand of candidates) {
            expect(countLogicExtensionStatements(cand.state)).toBe(expectedCount)
            expect(collectLexIds(cand.state).sort()).toEqual(expectedIds)
          }
        }
      }),
      { numRuns: 35, seed: 202612 },
    )
  })
})
