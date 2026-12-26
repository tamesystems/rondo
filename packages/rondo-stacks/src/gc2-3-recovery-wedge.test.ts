import {
  AttemptConflictError,
  createInProcessDispatchOwnership,
  createJournalStore,
  type JournalStore,
} from '@tamesystems/durable-effects'
import { createMemoryCasKv, createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import { describe, expect, it } from 'vite-plus/test'

import type { StackRuntimeEnv } from './bulk-recovery.ts'
import { compileOrchestrationWriteIntent } from './durable-write-capability.ts'
import { createPreparedDispatchUnit, dispatchPreparedMutation } from './prepared-dispatch.ts'
import { runPlanScopeKey } from './run-plan.ts'
import {
  discardCorruptTxRunRecordAsync,
  inspectCorruptTxRunRecordsAsync,
  projectScopeRunsAsync,
} from './run-store.ts'
import { transactionStepScopeKey } from './mutation-journal.ts'

function makeEnv(store: JournalStore): StackRuntimeEnv {
  return {
    ownerId: 'gc2-3-test',
    effectMode: 'live',
    now: () => 1_700_000_000_000,
    locks: () => undefined,
    storage: () => undefined,
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (handle) => globalThis.clearTimeout(handle),
    journalStore: store,
  }
}

describe('GC-2.3: fixed-scope settle-to-clear recovery & corrupt tx-run inspection/discard', () => {
  it('allows subsequent fixed-scope dispatchPreparedMutation after a simulated clear() failure', async () => {
    const base = createMemoryJournalStore({ durability: 'strict' })
    let failClear = true
    const store: JournalStore = {
      ...base,
      async clear(scopeKey, expectedRevision) {
        if (failClear) {
          throw new Error('storage quota blip during clear')
        }
        return base.clear(scopeKey, expectedRevision)
      },
    }
    const env = makeEnv(store)
    const intent = compileOrchestrationWriteIntent('ORCH_POST', { inputs: [] })

    const firstUnit = createPreparedDispatchUnit({
      specId: 'gc2-3-stack',
      bindingKey: 'post',
      orchestration: 'ORCH_POST',
      label: 'Post order',
      inputsSummary: 'Order=1',
      resolvedInputs: { Order: '1' },
      mappedPayload: { inputs: [] },
      intent,
      now: 1_700_000_000_000,
    })
    const first = await dispatchPreparedMutation({
      unit: firstUnit,
      env,
      send: async () => ({ jde__status: 'SUCCESS' }),
      classify: () => ({ status: 'success', message: 'Posted' }),
    })
    expect(first.outcome).toBe('confirmed')
    expect((await base.read(firstUnit.scopeKey))?.status).toBe('confirmed')

    // Next write on the exact same fixed scope must NOT wedge permanently
    failClear = false
    const secondUnit = createPreparedDispatchUnit({
      specId: 'gc2-3-stack',
      bindingKey: 'post',
      orchestration: 'ORCH_POST',
      label: 'Post order 2',
      inputsSummary: 'Order=2',
      resolvedInputs: { Order: '2' },
      mappedPayload: { inputs: [] },
      intent,
      now: 1_700_000_001_000,
    })
    const second = await dispatchPreparedMutation({
      unit: secondUnit,
      env,
      send: async () => ({ jde__status: 'SUCCESS' }),
      classify: () => ({ status: 'success', message: 'Posted 2' }),
    })
    expect(second.outcome).toBe('confirmed')
  })

  it('inspects and token-bound-discards a corrupt tx-run record while refusing discard if a blocking claim exists', async () => {
    const casKv = createMemoryCasKv()
    const store = createJournalStore(casKv, createInProcessDispatchOwnership(), 'strict')
    const env = makeEnv(store)
    const scope = 'gc2-3-tx-stack'
    const runId = 'tx-corrupt-1'
    const planKey = runPlanScopeKey(scope, runId)

    // Write a malformed JSON plan entry directly into the backing CasKv data namespace (`d/...`)
    await casKv.cas(`d/${planKey}`, null, '<<<not-valid-plan>>>')

    // Normal scope projection still fails closed with JournalCorruptionError
    await expect(projectScopeRunsAsync(scope, env, 'reload')).rejects.toThrow()

    // Inspection surfaces the exact corrupt entry with its revision token
    const corruptEntries = await inspectCorruptTxRunRecordsAsync(scope, env)
    expect(corruptEntries).toHaveLength(1)
    const corruptEntry = corruptEntries[0]!
    expect(corruptEntry.scopeKey).toBe(planKey)
    expect(corruptEntry.runId).toBe(runId)

    // Add a blocking uncertain step claim on the same runId -> discard must refuse!
    const stepKey = transactionStepScopeKey(scope, runId, 'step-1')
    const claimed = await store.claim({
      scopeKey: stepKey,
      attemptId: 'att-1',
      nextRevision: 'rev-1',
      payload: {},
      stepIndex: 0,
      steps: [],
      nowMs: 1_700_000_000_000,
    })
    await store.settle({
      scopeKey: stepKey,
      attemptId: 'att-1',
      expectedRevision: claimed.revision,
      nextRevision: 'rev-2',
      status: 'uncertain',
      nowMs: 1_700_000_000_000,
    })
    await expect(
      discardCorruptTxRunRecordAsync({
        scope,
        scopeKey: corruptEntry.scopeKey,
        expectedRevision: corruptEntry.revision,
        env,
      }),
    ).rejects.toBeInstanceOf(AttemptConflictError)

    // Once the blocking claim is resolved, token-bound discard clears the corrupt plan and unblocks projection!
    await store.settle({
      scopeKey: stepKey,
      attemptId: 'att-1',
      expectedRevision: 'rev-2',
      nextRevision: 'rev-3',
      status: 'rejected',
      nowMs: 1_700_000_000_000,
    })
    await store.clear(stepKey, 'rev-3')

    expect(
      await discardCorruptTxRunRecordAsync({
        scope,
        scopeKey: corruptEntry.scopeKey,
        expectedRevision: corruptEntry.revision,
        env,
      }),
    ).toBe(true)
    expect(await inspectCorruptTxRunRecordsAsync(scope, env)).toEqual([])
    const projected = await projectScopeRunsAsync(scope, env, 'reload')
    expect(projected.runs).toEqual([])
  })
})
