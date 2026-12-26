import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { describe, expect, it, vi } from 'vite-plus/test'

import {
  readBulkLedgerAsync,
  readMutationCheckpointAsync,
  type StackRuntimeEnv,
} from './bulk-recovery.ts'
import {
  buildSessionExecutionEnvelope,
  buildTransactionExecutionEnvelope,
  EXECUTION_ENVELOPE_SCHEMA_VERSION,
} from './execution-envelope.ts'
import { bulkLedgerScopeKey, mutationCheckpointScopeKey } from './mutation-checkpoint-journal.ts'
import {
  inspectJournalRunsAsync,
  transactionPrintScopeKey,
  transactionStepScopeKey,
  transactionSubUnitScopeKey,
} from './mutation-journal.ts'
import {
  enqueueOfflineMutationAsync,
  offlineEntryScopeKey,
  readOfflineQueueAsync,
} from './offline-queue.ts'
import { buildPersistedRunPlan, type PersistedRunPlan } from './run-plan.ts'
import { createRunPlanAsync } from './run-store.ts'
import type { StackSpec } from './spec.ts'
import { StackSession } from './stack-session.ts'
import { createMemoryStackRuntimeEnv } from './testing.ts'

function createStrictEnv(options?: {
  readonly journalStore?: ReturnType<typeof createMemoryJournalStore>
}) {
  const journalStore = options?.journalStore ?? createMemoryJournalStore({ durability: 'strict' })
  const backing = new Map<string, string>()
  const base = createMemoryStackRuntimeEnv('r6-2a', {
    mutationDurability: 'strict',
    effectMode: 'live',
  })
  const env: StackRuntimeEnv = {
    ...base,
    journalStore,
    storage: () => ({
      getItem: (key) => backing.get(key) ?? null,
      setItem: (key, value) => {
        backing.set(key, value)
      },
      removeItem: (key) => {
        backing.delete(key)
      },
      keys: () => Array.from(backing.keys()),
    }),
  }
  return { env, journalStore, backing }
}

function makeOfflineSpec(options?: {
  readonly id?: string
  readonly postOrch?: string
  readonly step2Orch?: string
  readonly extraStep?: boolean
}): StackSpec {
  const id = options?.id ?? 'recv'
  const postOrch = options?.postOrch ?? 'ORCH_POST_V1'
  const step2Orch = options?.step2Orch ?? 'ORCH_STEP2_V1'
  return {
    version: 1,
    meta: { id, title: 'R6.2a Receiving Stack' },
    initialCard: 'main',
    initialState: { orderNo: 'SO-100' },
    orchestrations: {
      postOrder: {
        name: postOrch,
        label: 'Post Order',
        mode: 'mutation',
        inputFormat: 'inputs',
        offlineQueueable: true,
      },
      postStep2: {
        name: step2Orch,
        label: 'Post Step 2',
        mode: 'mutation',
        inputFormat: 'inputs',
      },
    },
    transactions: {
      twoStep: {
        label: 'Two-Step Receipt',
        offlineQueueable: true,
        steps: [
          {
            id: 'step1',
            label: 'Header',
            kind: 'orchestration',
            binding: 'postOrder',
            inputs: { Order: { $state: 'orderNo' } },
          },
          {
            id: 'step2',
            label: 'Confirm',
            kind: 'orchestration',
            binding: 'postStep2',
            inputs: { Order: { $state: 'orderNo' } },
          },
          ...(options?.extraStep === true
            ? [
                {
                  id: 'step3',
                  label: 'Extra',
                  kind: 'orchestration' as const,
                  binding: 'postStep2',
                  inputs: { Order: { $state: 'orderNo' } },
                },
              ]
            : []),
        ],
      },
    },
    cards: [{ id: 'main', title: 'Main', blocks: [] }],
  }
}

function makePlan(specId: string, runId: string, branchPlant?: string): PersistedRunPlan {
  const spec = makeOfflineSpec({ id: specId })
  const transaction = spec.transactions!['twoStep']!
  const e1: EnterpriseOne = {
    user: { userId: 'USER_A', environment: 'JDV920' },
    client: { invoke: async () => ({ jde__status: 'SUCCESS' }) },
  }
  const sessionEnv = buildSessionExecutionEnvelope({ spec, enterpriseOne: e1, branchPlant })
  const executionEnvelope = buildTransactionExecutionEnvelope({
    envelope: sessionEnv,
    spec,
    transactionId: 'twoStep',
    transaction,
  })
  return buildPersistedRunPlan({
    runId,
    spec,
    transactionId: 'twoStep',
    transaction,
    executionEnvelope,
    evalContext: { state: { orderNo: 'SO-100' }, user: e1.user },
    initialStatus: 'running',
    ...(branchPlant !== undefined ? { branchPlant } : {}),
    now: 1_700_000_000_000,
  })
}

describe('R6.2a — Versioned Tier-0 Effect Scope Keys & Bound Execution Envelopes', () => {
  it('isolates recv vs recv.v2 vs branch scopes across journals, offline queues, checkpoints, and bulk ledgers with zero false-corrupt orphan scans', async () => {
    const { env, journalStore } = createStrictEnv()

    // Seed blocking claims and records on `recv.v2` and on `recv` branch `00030`.
    await createRunPlanAsync(makePlan('recv.v2', 'tx.2026.1'), env)
    await journalStore.claim({
      scopeKey: transactionStepScopeKey('recv.v2', 'tx.2026.1', 'step1'),
      attemptId: 'att-v2-step',
      nextRevision: 'rev-v2-step',
      payload: { runId: 'tx.2026.1', stepId: 'step1' },
      stepIndex: 0,
      steps: [],
      nowMs: 1_700_000_000_000,
    })
    await journalStore.claim({
      scopeKey: transactionSubUnitScopeKey('recv.v2', 'tx.2026.1', 'step1', 'u.1'),
      attemptId: 'att-v2-unit',
      nextRevision: 'rev-v2-unit',
      payload: { runId: 'tx.2026.1', stepId: 'step1', unitKey: 'u.1' },
      stepIndex: 0,
      steps: [],
      nowMs: 1_700_000_000_000,
    })
    await journalStore.claim({
      scopeKey: transactionPrintScopeKey({ stackId: 'recv', branchPlant: '00030' }, 'tx-b30', 'p1'),
      attemptId: 'att-b30-print',
      nextRevision: 'rev-b30-print',
      payload: { runId: 'tx-b30', stepId: 'p1' },
      stepIndex: 0,
      steps: [],
      nowMs: 1_700_000_000_000,
    })
    await enqueueOfflineMutationAsync(
      {
        id: 'oq-v2',
        specId: 'recv.v2',
        bindingKey: 'postOrder',
        orchestration: 'ORCH_POST_V1',
        label: 'Post',
        resolvedInputs: { Order: 'SO-V2' },
        payload: { Order: 'SO-V2' },
        inputsSummary: 'Order=SO-V2',
        createdAt: 100,
      },
      env,
    )
    await journalStore.claim({
      scopeKey: mutationCheckpointScopeKey('recv.v2'),
      attemptId: 'att-v2-cp',
      nextRevision: 'rev-v2-cp',
      payload: {
        schemaVersion: EXECUTION_ENVELOPE_SCHEMA_VERSION,
        specId: 'recv.v2',
        bindingKey: 'postOrder',
        orchestration: 'ORCH_POST_V1',
        label: 'Post',
        inputsSummary: 'Order=SO-V2',
      },
      stepIndex: 0,
      steps: [],
      nowMs: 1_700_000_000_000,
    })
    await journalStore.claim({
      scopeKey: bulkLedgerScopeKey('recv.v2'),
      attemptId: 'att-v2-bulk',
      nextRevision: 'rev-v2-bulk',
      payload: {
        schemaVersion: EXECUTION_ENVELOPE_SCHEMA_VERSION,
        ownerId: 'o1',
        specId: 'recv.v2',
        label: 'Bulk',
        total: 1,
        completed: 0,
        succeeded: 0,
        failed: 0,
      },
      stepIndex: 0,
      steps: [],
      nowMs: 1_700_000_000_000,
    })

    // Inspecting `recv` (default branch) MUST see zero cross-spec records and zero false-corrupt orphans!
    const recvJournal = await inspectJournalRunsAsync('recv', env)
    expect(recvJournal).toEqual({ status: 'ok', runs: [] })
    expect(await readOfflineQueueAsync('recv', env)).toEqual([])
    expect(await readMutationCheckpointAsync('recv', env)).toBeUndefined()
    expect(await readBulkLedgerAsync('recv', env)).toBeUndefined()

    // Inspecting `recv.v2` sees its own run (even with dots in runId `tx.2026.1`) with status ok.
    const recvV2Journal = await inspectJournalRunsAsync('recv.v2', env)
    expect(recvV2Journal.status).toBe('ok')
    if (recvV2Journal.status === 'ok') {
      expect(recvV2Journal.runs.map((r) => r.runId)).toEqual(['tx.2026.1'])
    }

    // Meanwhile, branch `00030` on `recv` DOES detect and quarantine its own genuine orphaned print claim.
    const branch30Journal = await inspectJournalRunsAsync(
      { stackId: 'recv', branchPlant: '00030' },
      env,
    )
    expect(branch30Journal.status).toBe('ok')
    if (branch30Journal.status === 'ok') {
      expect(branch30Journal.runs).toHaveLength(1)
      expect(branch30Journal.runs[0]?.status).toBe('paused_unconfirmed')
      expect(branch30Journal.runs[0]?.steps[0]?.message).toContain('Orphaned')
    }
  })

  it('persists immutable OfflineExecutionEnvelope and refuses cross-user, cross-environment, remapped-binding, and missing-envelope replay with zero transport calls', async () => {
    const { env } = createStrictEnv()
    const spec = makeOfflineSpec({ id: 'offline-env-test' })
    const invoke = vi.fn(async () => ({ jde__status: 'SUCCESS' }))

    const userAJdv: EnterpriseOne = {
      user: { userId: 'USER_A', environment: 'JDV920' },
      client: { invoke },
    }
    const userBJdv: EnterpriseOne = {
      user: { userId: 'USER_B', environment: 'JDV920' },
      client: { invoke },
    }
    const userAJpy: EnterpriseOne = {
      user: { userId: 'USER_A', environment: 'JPY920' },
      client: { invoke },
    }

    // USER_A in JDV920 (branch 00030) queues an offline command.
    const sessionA = new StackSession(() => {}, env)
    sessionA.setOperatingContext({ branchPlant: '00030' })
    sessionA.sync(spec, userAJdv)
    expect(await sessionA.enqueueOfflineMutation('postOrder', { Order: 'SO-100' })).toBe(true)

    const queued = sessionA.snapshot.offlineQueue[0]!
    expect(queued.executionEnvelope).toMatchObject({
      kind: 'offline-command',
      environment: 'JDV920',
      userId: 'USER_A',
      branchPlant: '00030',
      specId: 'offline-env-test',
      specVersion: '1',
      bindingKey: 'postOrder',
      orchestration: 'ORCH_POST_V1',
      mode: 'mutation',
    })
    expect(queued.executionEnvelope?.bindingHash).toMatch(/^sha256:[0-9a-f]{64}$/)

    // 1. Cross-user sync (USER_B in JDV920, branch 00030): visible, but REFUSED (not-sent, 0 calls).
    const sessionB = new StackSession(() => {}, env)
    sessionB.setOperatingContext({ branchPlant: '00030' })
    sessionB.sync(spec, userBJdv)
    const crossUserRes = await sessionB.syncOfflineQueue()
    expect(invoke).toHaveBeenCalledTimes(0)
    expect(crossUserRes.synced).toBe(0)
    expect(crossUserRes.conflicts).toBe(1)
    expect(crossUserRes.remaining[0]?.status).toBe('rejected')
    expect(crossUserRes.remaining[0]?.lastError).toMatch(/not-sent.*user/i)
    // No blocking uncertain claim left behind.
    expect(
      await env.journalStore!.read(
        offlineEntryScopeKey({ stackId: 'offline-env-test', branchPlant: '00030' }, queued.id),
      ),
    ).toBeNull()

    // 2. Cross-environment sync (USER_A in JPY920): requeue then sync -> REFUSED (not-sent, 0 calls).
    await sessionA.retryOfflineEntry(queued.id)
    const sessionJpy = new StackSession(() => {}, env)
    sessionJpy.setOperatingContext({ branchPlant: '00030' })
    sessionJpy.sync(spec, userAJpy)
    const crossEnvRes = await sessionJpy.syncOfflineQueue()
    expect(invoke).toHaveBeenCalledTimes(0)
    expect(crossEnvRes.conflicts).toBe(1)
    expect(crossEnvRes.remaining[0]?.lastError).toMatch(/not-sent.*environment/i)

    // 3. Remapped binding (postOrder -> ORCH_POST_V2): requeue then sync -> REFUSED (not-sent, 0 calls).
    await sessionA.retryOfflineEntry(queued.id)
    const remappedSpec = makeOfflineSpec({ id: 'offline-env-test', postOrch: 'ORCH_POST_V2' })
    const sessionRemapped = new StackSession(() => {}, env)
    sessionRemapped.setOperatingContext({ branchPlant: '00030' })
    sessionRemapped.sync(remappedSpec, userAJdv)
    const remappedRes = await sessionRemapped.syncOfflineQueue()
    expect(invoke).toHaveBeenCalledTimes(0)
    expect(remappedRes.conflicts).toBe(1)
    expect(remappedRes.remaining[0]?.lastError).toMatch(/not-sent.*orchestration/i)

    // 4. Matching USER_A in JDV920 (branch 00030) with original spec -> SUCCEEDS!
    await sessionA.retryOfflineEntry(queued.id)
    const okRes = await sessionA.syncOfflineQueue()
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(okRes.synced).toBe(1)
    expect(okRes.conflicts).toBe(0)
    expect(okRes.remaining).toEqual([])

    // 5. Queued offline entry lacking executionEnvelope -> REFUSED (not-sent, 0 calls).
    await enqueueOfflineMutationAsync(
      {
        id: 'oq-no-env',
        specId: 'offline-env-test',
        branchPlant: '00030',
        bindingKey: 'postOrder',
        orchestration: 'ORCH_POST_V1',
        label: 'No Envelope',
        resolvedInputs: { Order: 'SO-OLD' },
        payload: { Order: 'SO-OLD' },
        inputsSummary: 'Order=SO-OLD',
        createdAt: 500,
      },
      env,
    )
    const noEnvRes = await sessionA.syncOfflineQueue()
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(noEnvRes.conflicts).toBe(1)
    expect(noEnvRes.remaining[0]?.lastError).toMatch(/missing persisted execution envelope/i)
  })

  it('persists immutable TransactionExecutionEnvelope and refuses cross-user, cross-environment, and altered-plan transaction sync/resume with zero transport calls', async () => {
    const { env } = createStrictEnv()
    const spec = makeOfflineSpec({ id: 'tx-env-test' })
    const invoke = vi.fn(async () => ({ jde__status: 'SUCCESS' }))

    const userAJdv: EnterpriseOne = {
      user: { userId: 'USER_A', environment: 'JDV920' },
      client: { invoke },
    }
    const userBJdv: EnterpriseOne = {
      user: { userId: 'USER_B', environment: 'JDV920' },
      client: { invoke },
    }
    const userAJpy: EnterpriseOne = {
      user: { userId: 'USER_A', environment: 'JPY920' },
      client: { invoke },
    }

    // Queue a multi-step transaction offline under USER_A / JDV920.
    const sessionA = new StackSession(() => {}, env)
    sessionA.sync(spec, userAJdv)
    const queuedRun = await sessionA.runTransaction('twoStep', { forceOfflineQueue: true })
    expect(queuedRun?.status).toBe('queued')
    expect(queuedRun?.executionEnvelope).toMatchObject({
      kind: 'transaction',
      environment: 'JDV920',
      userId: 'USER_A',
      branchPlant: '*NONE',
      specId: 'tx-env-test',
      specVersion: '1',
      transactionId: 'twoStep',
    })
    expect(queuedRun?.executionEnvelope?.planHash).toMatch(/^sha256:[0-9a-f]{64}$/)

    // 1. Cross-user sync (USER_B) -> REFUSED (not-sent, 0 calls), paused_failed.
    const sessionB = new StackSession(() => {}, env)
    sessionB.sync(spec, userBJdv)
    sessionB.startCurrentCard()
    await vi.waitFor(() => expect(sessionB.snapshot.journalRuns).toHaveLength(1))
    const crossUserSync = await sessionB.syncQueuedTransactions()
    expect(invoke).toHaveBeenCalledTimes(0)
    expect(crossUserSync[0]?.status).toBe('paused_failed')
    expect(sessionB.snapshot.notice?.guidance).toMatch(/not-sent.*user/i)

    // Resuming as USER_B is ALSO refused with 0 transport calls.
    expect(await sessionB.resumeJournalRun(queuedRun!.runId)).toBeUndefined()
    expect(invoke).toHaveBeenCalledTimes(0)

    // 2. Altered transaction plan (extra step or remapped step2 binding) -> REFUSED on resume & sync!
    const alteredSpec = makeOfflineSpec({
      id: 'tx-env-test',
      step2Orch: 'ORCH_STEP2_REMAPPED',
      extraStep: true,
    })
    const sessionAltered = new StackSession(() => {}, env)
    sessionAltered.sync(alteredSpec, userAJdv)
    sessionAltered.startCurrentCard()
    await vi.waitFor(() => expect(sessionAltered.snapshot.journalRuns).toHaveLength(1))
    expect(await sessionAltered.resumeJournalRun(queuedRun!.runId)).toBeUndefined()
    expect(invoke).toHaveBeenCalledTimes(0)
    expect(sessionAltered.snapshot.notice?.guidance).toMatch(/transaction plan changed/i)

    // 3. Cross-environment queued transaction sync (USER_A in JPY920) -> REFUSED (0 calls).
    const queuedRun2 = await sessionA.runTransaction('twoStep', { forceOfflineQueue: true })
    expect(queuedRun2?.status).toBe('queued')
    const sessionJpy = new StackSession(() => {}, env)
    sessionJpy.sync(spec, userAJpy)
    sessionJpy.startCurrentCard()
    await vi.waitFor(() =>
      expect(sessionJpy.snapshot.journalRuns.some((r) => r.runId === queuedRun2!.runId)).toBe(true),
    )
    const crossEnvSync = await sessionJpy.syncQueuedTransactions()
    expect(invoke).toHaveBeenCalledTimes(0)
    expect(crossEnvSync[0]?.status).toBe('paused_failed')
    expect(sessionJpy.snapshot.notice?.guidance).toMatch(/environment/i)

    // 4. Matching USER_A in JDV920 with original spec resumes cleanly and completes!
    const sessionA2 = new StackSession(() => {}, env)
    sessionA2.sync(spec, userAJdv)
    sessionA2.startCurrentCard()
    await vi.waitFor(() => expect(sessionA2.snapshot.journalRuns).toHaveLength(2))
    const resumed = await sessionA2.resumeJournalRun(queuedRun!.runId)
    expect(resumed?.status).toBe('completed')
    expect(invoke).toHaveBeenCalledTimes(2)
  })
})
