import { attestAttempt } from '@tamesystems/durable-effects'
import { assertTestCoverage, createSut, propertyTest, testPaths } from '@xstate/test'
import * as fc from 'fast-check-v4'
import { describe, expect, it } from 'vite-plus/test'
import { createMachine, types } from 'xstate'

import {
  classifyBindingOutcome,
  createStackMutationJournalStore,
  executeJournalRun,
  transactionStepScopeKey,
  type JournalRunRecord,
  type OrchestrationBinding,
  type StackRuntimeEnv,
  type StackSpec,
} from './core.ts'
import { buildTransactionExecutionEnvelope } from './execution-envelope.ts'
import { buildPersistedRunPlan, type PersistedRunPlan } from './run-plan.ts'
import {
  createRunPlanAsync,
  discardRunPlanAsync,
  projectScopeRunsAsync,
  recoverProjectedRunsAsync,
} from './run-store.ts'
import { createMemoryBlobStore } from './testing.ts'

// Model-Based Testing (@xstate/test v2 + XState v6) + 30-seed DST for the Wave 2 MutationJournal:
// Proves every durable client Saga invariant:
// 1. Crash/reload while a step is `dispatched` halts in `paused_unconfirmed` (NEVER auto-replays).
// 2. Resuming from `paused_failed` executes strictly from `currentStepIndex` (zero duplicate Step 1).
// 3. Operator confirming an unconfirmed step advances to Step 2 without re-running Step 1.

interface JournalModelCtx {
  readonly step1Calls: number
  readonly step2Calls: number
  readonly currentStep: number
}

type JournalPhase = 'idle' | 'paused_failed' | 'paused_unconfirmed' | 'completed' | 'discarded'

interface JournalSutView {
  readonly phase: JournalPhase
  readonly step1Calls: number
  readonly step2Calls: number
  readonly currentStep: number
  readonly persistedCount: number
}

const mutationJournalModel = createMachine({
  id: 'mutationJournalSaga',
  schemas: {
    context: types<JournalModelCtx>(),
    events: {
      START_STEP1_OK_STEP2_FAIL: types<Record<string, never>>(),
      START_STEP1_CRASH: types<Record<string, never>>(),
      RESUME_STEP2_OK: types<Record<string, never>>(),
      CONFIRM_STEP1_THEN_STEP2_OK: types<Record<string, never>>(),
      EXPLICIT_RETRY_STEP1_ALL_OK: types<Record<string, never>>(),
      DISCARD: types<Record<string, never>>(),
    },
  },
  context: { step1Calls: 0, step2Calls: 0, currentStep: 0 },
  initial: 'idle',
  states: {
    idle: {
      on: {
        START_STEP1_OK_STEP2_FAIL: {
          target: 'paused_failed',
          context: { step1Calls: 1, step2Calls: 1, currentStep: 1 },
        },
        START_STEP1_CRASH: {
          target: 'paused_unconfirmed',
          context: { step1Calls: 1, step2Calls: 0, currentStep: 0 },
        },
      },
    },
    paused_failed: {
      on: {
        RESUME_STEP2_OK: {
          target: 'completed',
          context: ({ context }) => ({
            ...context,
            step2Calls: context.step2Calls + 1,
            currentStep: 2,
          }),
        },
        DISCARD: { target: 'discarded' },
      },
    },
    paused_unconfirmed: {
      on: {
        CONFIRM_STEP1_THEN_STEP2_OK: {
          target: 'completed',
          context: ({ context }) => ({
            ...context,
            step2Calls: context.step2Calls + 1,
            currentStep: 2,
          }),
        },
        EXPLICIT_RETRY_STEP1_ALL_OK: {
          target: 'completed',
          context: ({ context }) => ({
            step1Calls: context.step1Calls + 1,
            step2Calls: context.step2Calls + 1,
            currentStep: 2,
          }),
        },
        DISCARD: { target: 'discarded' },
      },
    },
    completed: { type: 'final' },
    discarded: { type: 'final' },
  },
})

function makeMemoryEnv(): StackRuntimeEnv {
  const store = new Map<string, string>()
  let clock = 1_700_000_000_000
  const blobStore = createMemoryBlobStore(() => (clock += 10))
  return {
    effectMode: 'live',
    ownerId: 'mbt-owner',
    now: () => (clock += 100),
    locks: () => undefined,
    mutationDurability: 'accept-best-effort',
    storage: () => ({
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => {
        store.set(k, v)
      },
      removeItem: (k) => {
        store.delete(k)
      },
    }),
    blobStore: () => blobStore,
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (h) => clearTimeout(h),
  }
}

const TWO_STEP_SPEC: StackSpec = {
  version: 1,
  meta: { id: 'mbt-saga', title: 'Two Step Saga' },
  orchestrations: {
    step1: { name: 'ORCH_STEP1', label: 'Create Header', mode: 'mutation', inputFormat: 'inputs' },
    step2: { name: 'ORCH_STEP2', label: 'Setup Detail', mode: 'mutation', inputFormat: 'inputs' },
  },
  transactions: {
    twoStep: {
      label: 'Two Step Onboarding',
      confirmMessage: 'Run?',
      steps: [
        { id: 's1', label: 'Create Header', kind: 'orchestration', binding: 'step1', inputs: {} },
        {
          id: 's2',
          label: 'Setup Detail',
          kind: 'orchestration',
          binding: 'step2',
          inputs: { HeaderId: { $step: 's1.headerId' } },
        },
      ],
    },
  },
  initialState: {},
  initialCard: 'home',
  cards: [{ id: 'home', title: 'Home', blocks: [] }],
}

interface JournalHarness {
  readonly env: StackRuntimeEnv
  run: JournalRunRecord | undefined
  plan: PersistedRunPlan | undefined
  step1Calls: number
  step2Calls: number
}

function makeHooks(
  harness: JournalHarness,
  behavior: { readonly s1: 'ok' | 'fail'; readonly s2: 'ok' | 'fail' },
) {
  return {
    spec: TWO_STEP_SPEC,
    transaction: TWO_STEP_SPEC.transactions!['twoStep']!,
    plan: harness.plan!,
    e1: {
      user: { userId: 'MBT', environment: 'JDV920' },
      client: {
        async invoke() {
          return {}
        },
      },
    },
    env: harness.env,
    blobStore: harness.env.blobStore!()!,
    getEvalContext: (stepOutputs: Readonly<Record<string, unknown>>) => ({
      state: {},
      user: { userId: 'MBT', environment: 'JDV920' },
      steps: stepOutputs,
    }),
    invokeQueryStep: async (binding: OrchestrationBinding) => ({
      kind: 'replied' as const,
      mode: binding.mode,
      reply: {},
      extracted: {},
      outcome: classifyBindingOutcome(binding.mode, {}),
    }),
    invokeMutationStep: async (binding: OrchestrationBinding) => {
      if (binding.name === 'ORCH_STEP1') {
        harness.step1Calls += 1
        const reply =
          behavior.s1 === 'ok'
            ? { jde__status: 'SUCCESS', headerId: '0088412' }
            : { status: 'ERROR', message: 'Step 1 rejected' }
        return {
          kind: 'replied' as const,
          mode: binding.mode,
          reply,
          extracted: behavior.s1 === 'ok' ? '0088412' : undefined,
          outcome: classifyBindingOutcome(binding.mode, reply),
        }
      }
      harness.step2Calls += 1
      const reply =
        behavior.s2 === 'ok'
          ? { jde__status: 'SUCCESS' }
          : { status: 'ERROR', message: 'Credit validation failed' }
      return {
        kind: 'replied' as const,
        mode: binding.mode,
        reply,
        extracted: behavior.s2 === 'ok' ? 'OK' : undefined,
        outcome: classifyBindingOutcome(binding.mode, reply),
      }
    },
    onApplyTargetState: () => {},
    onRunUpdated: (run: JournalRunRecord) => {
      harness.run = run
    },
  }
}

describe('MutationJournal Saga — XState v6 Model-Based & Property Tests', () => {
  it('reaches 100% state/transition coverage and preserves non-replay invariants across 30 deterministic seeds', async () => {
    const sut = createSut(mutationJournalModel, {
      create: () => {
        const h: JournalHarness = {
          env: makeMemoryEnv(),
          run: undefined,
          plan: undefined,
          step1Calls: 0,
          step2Calls: 0,
        }
        const tx = TWO_STEP_SPEC.transactions!['twoStep']!
        const makePlan = () =>
          buildPersistedRunPlan({
            runId: 'run-1',
            spec: TWO_STEP_SPEC,
            executionEnvelope: buildTransactionExecutionEnvelope({
              spec: TWO_STEP_SPEC,
              enterpriseOne: {
                user: { userId: 'OP1' },
                client: { invoke: async () => ({}) },
              },
              transactionId: 'twoStep',
              transaction: tx,
            }),
            transactionId: 'twoStep',
            transaction: tx,
            evalContext: {
              state: TWO_STEP_SPEC.initialState,
              user: { userId: 'OP1' },
            },
            blobRefs: [],
            initialStatus: 'running',
            now: h.env.now(),
          })
        return {
          events: {
            START_STEP1_OK_STEP2_FAIL: async () => {
              const plan = makePlan()
              h.plan = plan
              const { run: initial } = await createRunPlanAsync(plan, h.env)
              h.run = await executeJournalRun(initial, makeHooks(h, { s1: 'ok', s2: 'fail' }))
            },
            START_STEP1_CRASH: async () => {
              const plan = makePlan()
              h.plan = plan
              await createRunPlanAsync(plan, h.env)
              const store = createStackMutationJournalStore(h.env)
              await store.claim({
                scopeKey: transactionStepScopeKey(TWO_STEP_SPEC.meta.id, 'run-1', 's1'),
                attemptId: 'crash-att-1',
                nextRevision: 'rev-crash-1',
                payload: { runId: 'run-1', stepId: 's1' },
                stepIndex: 0,
                steps: [],
                nowMs: h.env.now() - 600_000,
              })
              h.step1Calls += 1
              const recovered = await recoverProjectedRunsAsync(TWO_STEP_SPEC.meta.id, h.env)
              h.run = recovered[0]
            },
            RESUME_STEP2_OK: async () => {
              h.run = await executeJournalRun(
                { ...h.run!, status: 'running', updatedAt: h.env.now() },
                makeHooks(h, { s1: 'ok', s2: 'ok' }),
              )
            },
            CONFIRM_STEP1_THEN_STEP2_OK: async () => {
              const store = createStackMutationJournalStore(h.env)
              const scopeKey = transactionStepScopeKey(TWO_STEP_SPEC.meta.id, 'run-1', 's1')
              const cur = await store.read(scopeKey)
              if (cur) {
                await attestAttempt({
                  store,
                  token: { scopeKey, attemptId: cur.attemptId, revision: cur.revision },
                  verdict: 'confirmed',
                  evidence: { stepOutput: { headerId: '0088412' } },
                  terminal: 'retain',
                  allowBestEffortMutations: true,
                  clock: h.env.now,
                })
              }
              const { runs } = await projectScopeRunsAsync(TWO_STEP_SPEC.meta.id, h.env, 'live')
              const confirmed = runs.find((r) => r.runId === 'run-1')!
              h.run = await executeJournalRun(confirmed, makeHooks(h, { s1: 'ok', s2: 'ok' }))
            },
            EXPLICIT_RETRY_STEP1_ALL_OK: async () => {
              const store = createStackMutationJournalStore(h.env)
              const scopeKey = transactionStepScopeKey(TWO_STEP_SPEC.meta.id, 'run-1', 's1')
              const cur = await store.read(scopeKey)
              if (cur) {
                await attestAttempt({
                  store,
                  token: { scopeKey, attemptId: cur.attemptId, revision: cur.revision },
                  verdict: 'absent',
                  terminal: 'retain',
                  allowBestEffortMutations: true,
                  clock: h.env.now,
                })
              }
              const { runs } = await projectScopeRunsAsync(TWO_STEP_SPEC.meta.id, h.env, 'live')
              const retryRun = runs.find((r) => r.runId === 'run-1')!
              h.run = await executeJournalRun(retryRun, makeHooks(h, { s1: 'ok', s2: 'ok' }))
            },
            DISCARD: async () => {
              const store = createStackMutationJournalStore(h.env)
              const scopeKey = transactionStepScopeKey(TWO_STEP_SPEC.meta.id, 'run-1', 's1')
              const cur = await store.read(scopeKey)
              if (cur && (cur.status === 'pending' || cur.status === 'uncertain')) {
                await attestAttempt({
                  store,
                  token: { scopeKey, attemptId: cur.attemptId, revision: cur.revision },
                  verdict: 'absent',
                  terminal: 'retain',
                  allowBestEffortMutations: true,
                  clock: h.env.now,
                })
              }
              await discardRunPlanAsync(TWO_STEP_SPEC.meta.id, h.run!.runId, h.env)
              h.run = {
                ...h.run!,
                status: 'discarded',
                updatedAt: h.env.now(),
              }
            },
          },
          async read(): Promise<JournalSutView> {
            const { runs } = await projectScopeRunsAsync(TWO_STEP_SPEC.meta.id, h.env, 'live')
            const persisted = runs.filter(
              (r) => r.status !== 'completed' && r.status !== 'discarded',
            )
            const phase: JournalPhase =
              h.run === undefined ? 'idle' : (h.run.status as JournalPhase)
            return {
              phase,
              step1Calls: h.step1Calls,
              step2Calls: h.step2Calls,
              currentStep: h.run?.currentStepIndex ?? 0,
              persistedCount: persisted.length,
            }
          },
        }
      },
      equivalent: (model, observed) => {
        expect(observed).toEqual(model)
        return true
      },
      projectModel: (snapshot): JournalSutView => {
        const phase = snapshot.value as JournalPhase
        return {
          phase,
          step1Calls: snapshot.context.step1Calls,
          step2Calls: snapshot.context.step2Calls,
          currentStep: snapshot.context.currentStep,
          persistedCount: phase === 'paused_failed' || phase === 'paused_unconfirmed' ? 1 : 0,
        }
      },
    })

    const { coverage, results } = await testPaths(mutationJournalModel, {
      pathGenerator: 'edges',
      events: {
        START_STEP1_OK_STEP2_FAIL: fc.constant({}),
        START_STEP1_CRASH: fc.constant({}),
        RESUME_STEP2_OK: fc.constant({}),
        CONFIRM_STEP1_THEN_STEP2_OK: fc.constant({}),
        EXPLICIT_RETRY_STEP1_ALL_OK: fc.constant({}),
        DISCARD: fc.constant({}),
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
      generate: fc.constant({}),
      when: ({
        snapshot,
        event,
      }: {
        readonly snapshot: { can(ev: unknown): boolean }
        readonly event: unknown
      }) => snapshot.can(event),
    }

    const prop = await propertyTest(mutationJournalModel, {
      numRuns: 30,
      maxCommands: 8,
      seed: 20260420,
      events: {
        START_STEP1_OK_STEP2_FAIL: evCfg,
        START_STEP1_CRASH: evCfg,
        RESUME_STEP2_OK: evCfg,
        CONFIRM_STEP1_THEN_STEP2_OK: evCfg,
        EXPLICIT_RETRY_STEP1_ALL_OK: evCfg,
        DISCARD: evCfg,
      },
      invariant: ({ snapshot }) => {
        if (snapshot.value === 'paused_unconfirmed') {
          expect(snapshot.context.step1Calls).toBe(1)
          expect(snapshot.context.step2Calls).toBe(0)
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
