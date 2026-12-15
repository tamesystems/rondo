import { AttemptConflictError } from '@tamesystems/durable-effects'
import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import { OutcomeUnknownError, type EnterpriseOne } from '@tamesystems/rondo-host'
import { describe, expect, it, vi } from 'vite-plus/test'

import {
  bulkLedgerScopeKey,
  buildNewJournalRun,
  commitJournalRunAsync,
  createMemoryStackRuntimeEnv,
  discardOfflineEntryAsync,
  enqueueOfflineMutationAsync,
  executeJournalRun,
  flushOfflineQueueAsync,
  invokeMutation,
  invokeQuery,
  offlineEntryScopeKey,
  readBulkLedgerAsync,
  readJournalRunsAsync,
  readOfflineQueueAsync,
  recoverInterruptedRunsAsync,
  requeueOfflineEntryAsync,
  resolveBlobStore,
  StackSession,
  transactionStepScopeKey,
  transactionSubUnitScopeKey,
  type StackRuntimeEnv,
  type StackSpec,
  type StackStorage,
  type TableBulkActionSpec,
} from './core.ts'
import { runStackScript } from './script-runner.ts'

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
    const { env: sharedEnv, backing: sharedBacking } = makeEnvWithStorage({
      mutationDurability: 'accept-best-effort',
    })
    const invokeForeign = vi.fn(async () => ({ jde__status: 'SUCCESS' }))
    const session3 = new StackSession(() => undefined, sharedEnv)
    session3.sync(BULK_SPEC, { client: { invoke: invokeForeign }, user: { userId: 'OP1' } })
    await flushTicks()
    sharedBacking.set(
      bulkLedgerScopeKey(BULK_SPEC.meta.id),
      JSON.stringify({
        ownerId: 'foreign-tab',
        specId: BULK_SPEC.meta.id,
        label: 'Foreign batch',
        total: 2,
        completed: 1,
        succeeded: 1,
        failed: 0,
        status: 'stopped',
        message: 'Foreign tab stopped on row 1',
        updatedAt: 1_780_000_000_000,
      }),
    )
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
    const inFlight = await strictStore.read(bulkLedgerScopeKey(BULK_SPEC.meta.id))
    expect(inFlight?.status).toBe('pending')

    // Switch active spec mid-flight (bumping #runSeq) so the UI view becomes stale.
    session.sync(OTHER_SPEC, e1)

    // JDE confirms R1 after spec switch: durable claim MUST settle & clear instead of sticking pending!
    resolveRow1({ jde__status: 'SUCCESS', jde__simpleMessage: 'Confirmed R1' })
    await flushTicks()

    expect(sentRows).toEqual(['R1'])
    expect(await readBulkLedgerAsync(BULK_SPEC.meta.id, env)).toBeUndefined()
    expect(await strictStore.read(bulkLedgerScopeKey(BULK_SPEC.meta.id))).toBeNull()
    session.dispose()
  })

  it('migrates legacy v0.1.0 bulk ledgers, transaction journals, and offline queues fail-closed on store open', async () => {
    const { env, backing } = makeEnvWithStorage({ mutationDurability: 'accept-best-effort' })

    // Seed all three legacy v0.1.0 records prior to store open so one-shot migration handles them together.
    // 1. Legacy v0.1.0 bulk ledger with `status: 'stopped'` -> upgraded to `'uncertain'` with claim token.
    backing.set(
      bulkLedgerScopeKey('legacy-spec'),
      JSON.stringify({
        ownerId: 'old-tab',
        specId: 'legacy-spec',
        label: 'Old batch',
        total: 3,
        completed: 2,
        succeeded: 1,
        failed: 0,
        status: 'stopped',
        message: 'Row 2 timed out',
        updatedAt: 1_700_000_000_000,
      }),
    )

    // 2. Legacy v0.1.0 transaction journal with `dispatched` / `succeeded` / `failed` / `unconfirmed`
    backing.set(
      'e1-stacks.mutation-journal.legacy-spec',
      JSON.stringify([
        {
          runId: 'legacy-run-1',
          specId: 'legacy-spec',
          transactionId: 'tx1',
          label: 'Legacy Tx',
          status: 'running',
          currentStepIndex: 1,
          steps: [
            {
              stepId: 's1',
              label: 'S1',
              kind: 'orchestration',
              status: 'succeeded',
              attempts: 1,
              updatedAt: 10,
            },
            {
              stepId: 's2',
              label: 'S2',
              kind: 'orchestration',
              status: 'dispatched',
              attempts: 1,
              updatedAt: 20,
            },
          ],
          stepOutputs: {},
          blobRefs: [],
          createdAt: 10,
          updatedAt: 20,
        },
      ]),
    )

    // 3. Legacy v0.1.0 offline queue with `dispatching` and `conflict` -> upgraded to `'uncertain'`.
    backing.set(
      'e1-stacks.offline-queue.legacy-spec',
      JSON.stringify([
        {
          id: 'old-1',
          specId: 'legacy-spec',
          bindingKey: 'post',
          orchestration: 'ORCH_POST',
          label: 'Post',
          resolvedInputs: {},
          payload: {},
          inputsSummary: '',
          createdAt: 100,
          status: 'dispatching',
          attempts: 1,
        },
        {
          id: 'old-2',
          specId: 'legacy-spec',
          bindingKey: 'post',
          orchestration: 'ORCH_POST',
          label: 'Post 2',
          resolvedInputs: {},
          payload: {},
          inputsSummary: '',
          createdAt: 101,
          status: 'conflict',
          attempts: 1,
          lastError: 'Old conflict',
        },
      ]),
    )

    const recoveredBulk = await readBulkLedgerAsync('legacy-spec', env)
    expect(recoveredBulk?.status).toBe('uncertain')
    expect(recoveredBulk?.attemptId).toMatch(/^legacy-bulk-v010-[0-9a-f]{8}$/)
    expect(recoveredBulk?.revision).toBe(recoveredBulk?.attemptId)

    const recoveredRuns = await recoverInterruptedRunsAsync('legacy-spec', env)
    expect(recoveredRuns[0]?.status).toBe('paused_unconfirmed')
    expect(recoveredRuns[0]?.steps[0]?.status).toBe('confirmed')
    expect(recoveredRuns[0]?.steps[1]?.status).toBe('uncertain')
    expect(recoveredRuns[0]?.revision).toBeTruthy()
    expect(backing.has('e1-stacks.mutation-journal.legacy-spec')).toBe(false)

    const recoveredQueue = await readOfflineQueueAsync('legacy-spec', env)
    expect(recoveredQueue.map((e) => e.status)).toEqual(['uncertain', 'uncertain'])
    expect(backing.has('e1-stacks.offline-queue.legacy-spec')).toBe(false)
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

    // 1. CAS revision check rejects stale writer on commitJournalRunAsync.
    const run = buildNewJournalRun({
      runId: 'cas-run-1',
      specId: txSpec.meta.id,
      transactionId: 'batchTx',
      transaction: txSpec.transactions!.batchTx!,
      blobRefs: [],
      initialStatus: 'queued',
      now: env.now(),
    })
    const first = await commitJournalRunAsync(run, env)
    const second = await commitJournalRunAsync(
      { ...first.run, status: 'running', updatedAt: env.now() },
      env,
      { expectedRevision: first.run.revision },
    )
    expect(second.run.revision).not.toBe(first.run.revision)
    await expect(
      commitJournalRunAsync({ ...first.run, status: 'discarded' }, env, {
        expectedRevision: first.run.revision,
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
    const directRes = await executeJournalRun(paused!, {
      spec: txSpec,
      transaction: txSpec.transactions!.batchTx!,
      e1,
      env,
      blobStore: resolveBlobStore(env),
      getEvalContext: () => session.context(),
      invokeQueryStep: (binding, inputs, payload) =>
        invokeQuery(e1, binding, inputs, {
          preparedPayload: payload as never,
        }),
      invokeMutationStep: (binding, inputs, attempt, payload) =>
        invokeMutation(e1, binding, inputs, attempt, {
          preparedPayload: payload as never,
        }),
      onApplyTargetState: () => undefined,
      onRunUpdated: () => undefined,
    })
    expect(directRes.status).toBe('paused_unconfirmed')
    expect(calls).toEqual(['L1', 'L2'])

    // Because directRes bumped the persisted run revision, session's stale revision is rejected!
    expect(
      await session.resolveUnconfirmedJournalStep(paused!.runId, 'explicit-retry'),
    ).toBeUndefined()
    expect(calls).toEqual(['L1', 'L2'])

    // Fresh session hydrating the latest revision reconciles via durable-effects and dispatches ONLY L2.
    failL2 = false
    const session2 = new StackSession(() => undefined, env)
    session2.sync(txSpec, e1)
    session2.startCurrentCard()
    await flushTicks()
    const finished = await session2.resolveUnconfirmedJournalStep(paused!.runId, 'explicit-retry')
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
    const { env, backing } = makeEnvWithStorage({ journalStore: strictStore })

    await enqueueOfflineMutationAsync(
      {
        id: 'off-a',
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
    await requeueOfflineEntryAsync('off-spec', 'off-a', env)
    expect(await strictStore.read(offlineEntryScopeKey('off-spec', 'off-a'))).toBeNull()

    const second = await flushOfflineQueueAsync('off-spec', env, async () => ({
      status: 'failure',
      message: 'JDE validation error',
    }))
    expect(second.remaining[0]?.status).toBe('rejected')
    await discardOfflineEntryAsync('off-spec', 'off-a', env)

    // Corrupt persisted outbox JSON fails closed as 'quarantined' instead of silently returning [].
    backing.set('e1-stacks.offline-queue.corrupt-spec', '{not-valid-json')
    const corrupt = await readOfflineQueueAsync('corrupt-spec', env)
    expect(corrupt).toHaveLength(1)
    expect(corrupt[0]?.status).toBe('quarantined')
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
      env: createMemoryStackRuntimeEnv(),
      getState: () => ({}),
      setState: () => undefined,
      navigate: () => undefined,
    })
    expect(okRes.status).toBe('success')
    expect(invoke).toHaveBeenCalledTimes(1)
  })
})
