import { AttemptConflictError } from '@tamesystems/durable-effects'
import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import {
  AisSessionExpiredError,
  OutcomeUnknownError,
  type EnterpriseOne,
} from '@tamesystems/rondo-host'
import { describe, expect, it, vi } from 'vite-plus/test'

import { testOfflineEnvelope, testSessionEnvelope } from './reconciliation.test-support.ts'
import {
  buildTransactionExecutionEnvelope,
  bulkLedgerDestinationScopeKey,
  bulkLedgerScopeKey,
  createStackMutationJournalStore,
  discardOfflineEntryAsync,
  enqueueOfflineMutationAsync,
  executeJournalRun,
  flushOfflineQueueAsync,
  invokeMutation,
  invokeQuery,
  offlineEntryScopeKey,
  offlineItemScopeKey,
  readBulkLedgerAsync,
  readJournalRunsAsync,
  readOfflineQueueAsync,
  requeueOfflineEntryAsync,
  resolveBlobStore,
  StackSession,
  transactionStepScopeKey,
  transactionSubUnitScopeKey,
  type OfflineQueueEntry,
  type StackRuntimeEnv,
  type StackSpec,
  type StackStorage,
  type TableBulkActionSpec,
} from './core.ts'
import { putJournalIndexRecord } from './mutation-checkpoint-journal.ts'
import {
  buildPersistedRunPlan,
  persistRunPlanOnceAsync,
  putLocalStepReceiptAsync,
  runLocalStepScopeKey,
} from './run-plan.ts'
import { createRunPlanAsync, projectScopeRunsAsync } from './run-store.ts'
import { runStackScript } from './script-runner.ts'
import { createMemoryStackRuntimeEnv } from './testing.ts'

function makeEnvWithStorage(options?: {
  readonly backing?: Map<string, string>
  readonly failSet?: (key: string, value: string) => boolean
  readonly mutationDurability?: StackRuntimeEnv['mutationDurability']
  readonly journalStore?: StackRuntimeEnv['journalStore']
}): { readonly env: StackRuntimeEnv; readonly backing: Map<string, string> } {
  const backing = options?.backing ?? new Map<string, string>()
  let nowVal = 1_780_000_000_000
  const storage: StackStorage = {
    getItem: (key) => backing.get(key) ?? null,
    setItem: (key, value) => {
      if (options?.failSet?.(key, value)) {
        throw new Error('QuotaExceededError: simulated disk full')
      }
      backing.set(key, value)
    },
    removeItem: (key) => {
      backing.delete(key)
    },
  }
  const env: StackRuntimeEnv = {
    effectMode: 'live',
    ownerId: 'r5-3-owner',
    now: () => (nowVal += 50),
    locks: () => undefined,
    storage: () => storage,
    ...(options?.journalStore !== undefined ? { journalStore: options.journalStore } : {}),
    ...(options?.mutationDurability !== undefined
      ? { mutationDurability: options.mutationDurability }
      : {}),
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (handle) => globalThis.clearTimeout(handle),
  }
  return { env, backing }
}

const BULK_ACTION: TableBulkActionSpec = {
  label: 'Approve rows',
  binding: 'approve',
  inputs: { ID: { $item: 'ID' } },
}

const BULK_SPEC: StackSpec = {
  version: 1,
  meta: { id: 'r5-3-bulk', title: 'R5.3 Bulk Spec' },
  orchestrations: {
    approve: { name: 'ORCH_APPROVE', label: 'Approve', mode: 'mutation', inputFormat: 'inputs' },
    lookup: { name: 'ORCH_LOOKUP', label: 'Lookup', mode: 'query', inputFormat: 'inputs' },
  },
  initialState: { rows: [{ ID: 'R1' }, { ID: 'R2' }] },
  initialCard: 'main',
  cards: [
    {
      id: 'main',
      title: 'Main',
      blocks: [
        {
          kind: 'table',
          id: 'tbl',
          title: 'Rows',
          rowsPath: 'rows',
          columns: [{ key: 'ID', label: 'ID' }],
          bulkAction: BULK_ACTION,
        },
      ],
    },
  ],
}

const OTHER_SPEC: StackSpec = {
  version: 1,
  meta: { id: 'r5-3-other', title: 'Other Spec' },
  orchestrations: {},
  initialState: {},
  initialCard: 'main',
  cards: [{ id: 'main', title: 'Main', blocks: [] }],
}

async function flushTicks(count = 40): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    await Promise.resolve()
  }
  await new Promise((resolve) => setTimeout(resolve, 10))
}

describe('R5.3: durable-effects convergence across bulk, transactions/forEach, offline sync & scripts', () => {
  it('blocks bulk row dispatch when durable claim fails (quota error or unconfigured best-effort policy)', async () => {
    // 1. Quota failure before claim -> ZERO remote JDE calls sent.
    const { env: quotaEnv } = makeEnvWithStorage({
      mutationDurability: 'accept-best-effort',
      failSet: () => true,
    })
    const invokeQuota = vi.fn(async () => ({ jde__status: 'SUCCESS' }))
    const session1 = new StackSession(() => undefined, quotaEnv)
    session1.sync(BULK_SPEC, { client: { invoke: invokeQuota }, user: { userId: 'OP1' } })
    session1.runBulkAction(BULK_ACTION, [{ ID: 'R1' }, { ID: 'R2' }])
    await flushTicks()
    expect(invokeQuota).not.toHaveBeenCalled()
    expect(session1.snapshot.busy).toBe(false)
    expect(session1.snapshot.notice?.status).toBe('failure')
    expect(session1.snapshot.notice?.headline).toContain('blocked before row 1')
    session1.dispose()

    // 2. Unconfigured best-effort host (missing explicit mutationDurability opt-in) -> ZERO remote calls.
    const { env: strictDefaultEnv } = makeEnvWithStorage()
    const invokePolicy = vi.fn(async () => ({ jde__status: 'SUCCESS' }))
    const session2 = new StackSession(() => undefined, strictDefaultEnv)
    session2.sync(BULK_SPEC, { client: { invoke: invokePolicy }, user: { userId: 'OP1' } })
    session2.runBulkAction(BULK_ACTION, [{ ID: 'R1' }])
    await flushTicks()
    expect(invokePolicy).not.toHaveBeenCalled()
    expect(session2.snapshot.notice?.status).toBe('failure')
    session2.dispose()

    // 3. Foreign tab writes a blocking bulk ledger mid-session -> executeSessionBulk hydrates recoveredBulk and sends 0 calls.
    const { env: sharedEnv } = makeEnvWithStorage({
      mutationDurability: 'accept-best-effort',
    })
    const invokeForeign = vi.fn(async () => ({ jde__status: 'SUCCESS' }))
    const session3 = new StackSession(() => undefined, sharedEnv)
    session3.sync(BULK_SPEC, { client: { invoke: invokeForeign }, user: { userId: 'OP1' } })
    await flushTicks()
    const sharedStore = createStackMutationJournalStore(sharedEnv)
    const foreignClaim = await sharedStore.claim({
      scopeKey: bulkLedgerScopeKey(BULK_SPEC.meta.id),
      attemptId: 'foreign-att',
      nextRevision: 'foreign-rev',
      payload: {
        schemaVersion: 2,
        ownerId: 'foreign-tab',
        specId: BULK_SPEC.meta.id,
        label: 'Foreign batch',
        total: 2,
        completed: 1,
        succeeded: 1,
        failed: 0,
      },
      stepIndex: 0,
      steps: [],
      message: 'Foreign tab stopped on row 1',
      nowMs: 1_780_000_000_000,
    })
    await sharedStore.settle({
      scopeKey: foreignClaim.scopeKey,
      attemptId: foreignClaim.attemptId,
      expectedRevision: foreignClaim.revision,
      nextRevision: 'foreign-rev-2',
      status: 'uncertain',
      message: 'Foreign tab stopped on row 1',
      nowMs: 1_780_000_000_001,
    })
    session3.runBulkAction(BULK_ACTION, [{ ID: 'R1' }])
    await flushTicks()
    expect(invokeForeign).not.toHaveBeenCalled()
    expect(session3.snapshot.recoveredBulk?.ownerId).toBe('foreign-tab')
    expect(session3.snapshot.recoveredBulk?.status).toBe('uncertain')
    session3.dispose()
  })

  it('settles stale in-flight bulk row outcomes durably instead of dropping confirmed writes', async () => {
    const strictStore = createMemoryJournalStore({ durability: 'strict' })
    const { env } = makeEnvWithStorage({ journalStore: strictStore })
    let resolveRow1!: (value: unknown) => void
    const sentRows: string[] = []
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: {
        invoke: (_orch, payload) => {
          const inputs = (payload as { inputs?: { name: string; value: string }[] }).inputs ?? []
          const id = inputs.find((i) => i.name === 'ID')?.value ?? ''
          sentRows.push(id)
          return new Promise((resolve) => {
            if (id === 'R1') {
              resolveRow1 = resolve
            } else {
              resolve({ jde__status: 'SUCCESS' })
            }
          })
        },
      },
    }
    const session = new StackSession(() => undefined, env)
    session.sync(BULK_SPEC, e1)
    await flushTicks()
    session.runBulkAction(BULK_ACTION, [{ ID: 'R1' }, { ID: 'R2' }])
    await flushTicks()

    expect(sentRows).toEqual(['R1'])
    const destKey = bulkLedgerDestinationScopeKey(BULK_SPEC.meta.id, {
      environment: 'JDV920',
      userId: 'OP1',
      targetIdentity: 'default',
    })
    const inFlight = await strictStore.read(destKey)
    expect(inFlight?.status).toBe('pending')

    // Switch active spec mid-flight (bumping #runSeq) so the UI view becomes stale.
    session.sync(OTHER_SPEC, e1)

    // JDE confirms R1 after spec switch: durable claim MUST settle & clear instead of sticking pending!
    resolveRow1({ jde__status: 'SUCCESS', jde__simpleMessage: 'Confirmed R1' })
    await flushTicks()

    expect(sentRows).toEqual(['R1'])
    expect(await readBulkLedgerAsync(BULK_SPEC.meta.id, env)).toBeUndefined()
    expect(await strictStore.read(destKey)).toBeNull()
    session.dispose()
  })

  it('pauses mid-bulk on pre-execution HTTP 444 not-sent error and resumes only known-unsent rows', async () => {
    const strictStore = createMemoryJournalStore({ durability: 'strict' })
    const { env } = makeEnvWithStorage({ journalStore: strictStore })
    const sentRows: string[] = []
    let expireNext = true
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: {
        invoke: async (_orch, payload) => {
          const inputs = (payload as { inputs?: { name: string; value: string }[] }).inputs ?? []
          const id = inputs.find((i) => i.name === 'ID')?.value ?? ''
          sentRows.push(id)
          if (id === 'R2' && expireNext) {
            expireNext = false
            throw new AisSessionExpiredError('HTTP 444 expired', 444)
          }
          return { jde__status: 'SUCCESS' }
        },
      },
    }
    const session = new StackSession(() => undefined, env)
    session.sync(BULK_SPEC, e1)
    await flushTicks()
    session.runBulkAction(BULK_ACTION, [{ ID: 'R1' }, { ID: 'R2' }, { ID: 'R3' }])
    await flushTicks()

    expect(sentRows).toEqual(['R1', 'R2'])
    expect(session.snapshot.bulkProgress).toBeUndefined()
    expect(session.snapshot.recoveredBulk).toBeUndefined()
    expect(session.snapshot.notice?.headline).toBe('Approve rows paused before row 2 of 3')
    expect(session.snapshot.bulkSummary?.succeeded).toBe(1)
    expect(session.snapshot.bulkSummary?.failed).toBe(2)
    expect(session.snapshot.bulkSummary?.unconfirmed).toBe(0)

    session.retryFailedBulkRows()
    await flushTicks()
    expect(sentRows).toEqual(['R1', 'R2', 'R2', 'R3'])
    expect(session.snapshot.notice?.status).toBe('success')
    expect(session.snapshot.bulkSummary).toBeUndefined()
    session.dispose()
  })

  it('eliminates last-writer-wins transaction commits and routes steps & forEach units through durable-effects', async () => {
    const strictStore = createMemoryJournalStore({ durability: 'strict' })
    const { env } = makeEnvWithStorage({ journalStore: strictStore })
    const txSpec: StackSpec = {
      version: 1,
      meta: { id: 'r5-3-tx', title: 'R5.3 Tx' },
      orchestrations: {
        createItem: {
          name: 'ORCH_ITEM',
          label: 'Create Item',
          mode: 'mutation',
          inputFormat: 'inputs',
        },
      },
      transactions: {
        batchTx: {
          label: 'Batch Tx',
          steps: [
            {
              id: 'items',
              label: 'Create items',
              kind: 'forEach',
              rowsPath: 'lines',
              itemKeyFields: ['id'],
              binding: 'createItem',
              inputs: { ID: { $item: 'id' } },
            },
          ],
        },
      },
      initialState: { lines: [{ id: 'L1' }, { id: 'L2' }] },
      initialCard: 'main',
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }

    // 1. Write-once run plan (ifMatch: null) & local step receipt CAS revision check reject stale writers.
    const casSpec: StackSpec = { ...txSpec, meta: { id: 'r5-3-cas-unit', title: 'R5.3 CAS Unit' } }
    const casTx = casSpec.transactions!.batchTx!
    const casEnvelope = buildTransactionExecutionEnvelope({
      spec: casSpec,
      transactionId: 'batchTx',
      transaction: casTx,
      enterpriseOne: {
        user: { userId: 'OP1', environment: 'JDV920' },
        client: { invoke: async () => ({ jde__status: 'SUCCESS' }) },
      },
      branchPlant: '00030',
    })
    const casPlan = buildPersistedRunPlan({
      runId: 'cas-run-1',
      transactionId: 'batchTx',
      initialStatus: 'queued',
      branchPlant: '00030',
      executionEnvelope: casEnvelope,
      spec: casSpec,
      transaction: casTx,
      evalContext: {
        state: { lines: [{ id: 'L1' }, { id: 'L2' }] },
        user: { userId: 'OP1', environment: 'JDV920' },
      },
      now: env.now(),
    })
    const createdPlan = await createRunPlanAsync(casPlan, env)
    expect(createdPlan.run.runId).toBe('cas-run-1')
    await expect(persistRunPlanOnceAsync(casPlan, strictStore)).rejects.toBeInstanceOf(
      AttemptConflictError,
    )
    const casScope = { stackId: 'r5-3-cas-unit', branchPlant: '00030' }
    const firstReceipt = await putLocalStepReceiptAsync(
      casScope,
      'cas-run-1',
      'items',
      { status: 'rejected', message: 'Attempt 1', updatedAtMs: env.now() },
      strictStore,
    )
    const secondReceipt = await putJournalIndexRecord({
      store: strictStore,
      scopeKey: runLocalStepScopeKey(casScope, 'cas-run-1', 'items'),
      payload: { status: 'rejected', message: 'Attempt 2', updatedAtMs: env.now() },
      ifMatch: firstReceipt.revision,
    })
    expect(secondReceipt.revision).not.toBe(firstReceipt.revision)
    await expect(
      putJournalIndexRecord({
        store: strictStore,
        scopeKey: runLocalStepScopeKey(casScope, 'cas-run-1', 'items'),
        payload: { status: 'rejected', message: 'Stale writer', updatedAtMs: env.now() },
        ifMatch: firstReceipt.revision,
      }),
    ).rejects.toBeInstanceOf(AttemptConflictError)

    // 2. forEach unit crash/uncertain keeps durable JournalRecord intact & resolves via reconcileAttempt.
    let failL2 = true
    const calls: string[] = []
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: {
        invoke: async (_orch, payload) => {
          const inputs = (payload as { inputs?: { name: string; value: string }[] }).inputs ?? []
          const id = inputs.find((i) => i.name === 'ID')?.value ?? ''
          calls.push(id)
          if (id === 'L2' && failL2) {
            throw new OutcomeUnknownError('Timeout on L2')
          }
          return { jde__status: 'SUCCESS' }
        },
      },
    }
    const session = new StackSession(() => undefined, env)
    session.sync(txSpec, e1)
    await flushTicks()
    const paused = await session.runTransaction('batchTx')
    expect(paused?.status).toBe('paused_unconfirmed')
    expect(calls).toEqual(['L1', 'L2'])

    const unitScope = transactionSubUnitScopeKey(
      txSpec.meta.id,
      paused!.runId,
      'items',
      'items::L2',
    )
    const persistedClaim = await strictStore.read(unitScope)
    expect(persistedClaim?.status).toBe('uncertain')

    // Re-running executeJournalRun directly without reconciling MUST NOT double-dispatch L2!
    const { plans } = await projectScopeRunsAsync(txSpec.meta.id, env, 'live')
    const directRes = await executeJournalRun(paused!, {
      spec: txSpec,
      transaction: txSpec.transactions!.batchTx!,
      plan: plans[paused!.runId]!,
      e1,
      env,
      blobStore: resolveBlobStore(env),
      getEvalContext: () => session.context(),
      invokeQueryStep: (binding, inputs, payload) =>
        invokeQuery(e1, binding, inputs, {
          preparedPayload: payload as never,
        }),
      invokeMutationStep: (binding, attempt) => invokeMutation(e1, binding, attempt),
      onApplyTargetState: () => undefined,
      onRunUpdated: () => undefined,
    })
    expect(directRes.status).toBe('paused_unconfirmed')
    expect(calls).toEqual(['L1', 'L2'])

    // Supplying a stale receipt token revision MUST be rejected with zero extra dispatches!
    expect(
      await session.resolveUnconfirmedJournalStep(paused!.runId, 'explicit-retry', undefined, {
        expectedToken: {
          scopeKey: unitScope,
          attemptId: persistedClaim!.attemptId,
          revision: 'stale-revision',
        },
      }),
    ).toBeUndefined()
    expect(calls).toEqual(['L1', 'L2'])

    // Fresh session hydrating the latest revision reconciles via durable-effects and dispatches ONLY L2.
    failL2 = false
    const session2 = new StackSession(() => undefined, env)
    session2.sync(txSpec, e1)
    session2.startCurrentCard()
    await flushTicks()
    const finished = await session2.resolveUnconfirmedJournalStep(
      paused!.runId,
      'explicit-retry',
      undefined,
      { expectedToken: persistedClaim! },
    )
    expect(finished?.status).toBe('completed')
    expect(calls).toEqual(['L1', 'L2', 'L2'])
    expect(await strictStore.read(unitScope)).toBeNull()
    expect(
      (await readJournalRunsAsync(txSpec.meta.id, env)).some((r) => r.runId === paused!.runId),
    ).toBe(false)
    expect(transactionStepScopeKey('s', 'r', 'k')).toBe('v2|tx-step|s|*NONE|r|k')
    session2.dispose()
    session.dispose()
  })

  it('converges offline sync onto durable-effects with distinct rejected/uncertain statuses and corrupt quarantine', async () => {
    const strictStore = createMemoryJournalStore({ durability: 'strict' })
    const { env } = makeEnvWithStorage({ journalStore: strictStore })

    await enqueueOfflineMutationAsync(
      {
        id: 'off-a',
        executionEnvelope: testOfflineEnvelope('off-spec', 'post', 'ORCH_POST'),
        specId: 'off-spec',
        bindingKey: 'post',
        orchestration: 'ORCH_POST',
        label: 'Post A',
        resolvedInputs: { id: 'A' },
        payload: { id: 'A' },
        inputsSummary: 'id=A',
        createdAt: 100,
      },
      env,
    )
    await enqueueOfflineMutationAsync(
      {
        id: 'off-b',
        specId: 'off-spec',
        bindingKey: 'post',
        orchestration: 'ORCH_POST',
        label: 'Post B',
        resolvedInputs: { id: 'B' },
        payload: { id: 'B' },
        inputsSummary: 'id=B',
        createdAt: 101,
      },
      env,
    )

    // Unknown reply keeps durable JournalRecord uncertain and sets entry status to 'uncertain'.
    const first = await flushOfflineQueueAsync('off-spec', env, async () => ({
      status: 'unknown',
      message: 'AIS timeout',
    }))
    expect(first.conflicts).toBe(1)
    expect(first.remaining[0]?.status).toBe('uncertain')
    const claimA = await strictStore.read(offlineEntryScopeKey('off-spec', 'off-a'))
    expect(claimA?.status).toBe('uncertain')

    // Requeuing releases durable claim via reconcileAttempt; definitive failure marks 'rejected'.
    await requeueOfflineEntryAsync('off-spec', 'off-a', env, {
      currentEnvelope: testSessionEnvelope('off-spec'),
      expectedToken: claimA!,
    })
    expect(await strictStore.read(offlineEntryScopeKey('off-spec', 'off-a'))).toBeNull()

    const second = await flushOfflineQueueAsync('off-spec', env, async () => ({
      status: 'failure',
      message: 'JDE validation error',
    }))
    expect(second.remaining[0]?.status).toBe('rejected')
    await discardOfflineEntryAsync('off-spec', 'off-a', env, {
      currentEnvelope: testSessionEnvelope('off-spec'),
    })

    // Corrupt persisted outbox JSON fails closed as 'quarantined' instead of silently returning [].
    strictStore.seedRawData(offlineItemScopeKey('corrupt-spec', 'bad'), '{not-valid-json')
    const corrupt = await readOfflineQueueAsync('corrupt-spec', env)
    expect(corrupt).toHaveLength(1)
    expect(corrupt[0]?.status).toBe('quarantined')

    // A persisted in-flight item without a live claim reloads as 'uncertain', never 'pending'.
    await enqueueOfflineMutationAsync(
      {
        id: 'off-pending',
        specId: 'pending-reload-spec',
        bindingKey: 'post',
        orchestration: 'ORCH_POST',
        label: 'Post P',
        resolvedInputs: { id: 'P' },
        payload: { id: 'P' },
        inputsSummary: 'id=P',
        createdAt: 102,
      },
      env,
    )
    const itemKey = offlineItemScopeKey('pending-reload-spec', 'off-pending')
    const queuedRecord = await strictStore.data.getData<OfflineQueueEntry>(itemKey)
    expect(queuedRecord).not.toBeNull()
    if (queuedRecord !== null && queuedRecord.status === 'ok') {
      const pendingEntry: OfflineQueueEntry = {
        ...queuedRecord.value,
        status: 'pending',
        attempts: 1,
      }
      strictStore.seedRawData(itemKey, JSON.stringify(pendingEntry))
    }
    const reloaded = await readOfflineQueueAsync('pending-reload-spec', env)
    expect(reloaded).toHaveLength(1)
    expect(reloaded[0]?.status).toBe('uncertain')
    expect(reloaded[0]?.lastError).toContain('Interrupted while sending to JD Edwards')
  })

  it('routes every mutating Psychoscript call through durable-effects and fails closed without env or durability opt-in', async () => {
    const invoke = vi.fn(async () => ({ jde__status: 'SUCCESS' }))
    const e1: EnterpriseOne = { user: { userId: 'BA1', environment: 'JDV920' }, client: { invoke } }
    const script = {
      label: 'Double write',
      mutates: true,
      code: `return await call('approve', { ID: 'R1' })`,
    }

    // 1. Missing env -> fails closed before invoking client.
    const noEnvRes = await runStackScript({
      spec: BULK_SPEC,
      script,
      enterpriseOne: e1,
      getState: () => ({}),
      setState: () => undefined,
      navigate: () => undefined,
    })
    expect(noEnvRes.status).toBe('failure')
    expect(invoke).not.toHaveBeenCalled()

    // 2. Unconfigured best-effort env -> DurabilityPolicyError blocks before invoking client.
    const { env: unconfiguredBestEffort } = makeEnvWithStorage()
    const policyRes = await runStackScript({
      spec: BULK_SPEC,
      script,
      enterpriseOne: e1,
      env: unconfiguredBestEffort,
      getState: () => ({}),
      setState: () => undefined,
      navigate: () => undefined,
    })
    expect(policyRes.status).toBe('failure')
    expect(invoke).not.toHaveBeenCalled()

    // 3. Configured durable env -> executes cleanly via durable-effects.
    const okRes = await runStackScript({
      spec: BULK_SPEC,
      script,
      enterpriseOne: e1,
      env: createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' }),
      getState: () => ({}),
      setState: () => undefined,
      navigate: () => undefined,
    })
    expect(okRes.status).toBe('success')
    expect(invoke).toHaveBeenCalledTimes(1)
  })
})
