import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { describe, expect, it, vi } from 'vite-plus/test'

import {
  createMemoryStackRuntimeEnv,
  readBulkLedger,
  readBulkLedgerAsync,
  readMutationCheckpoint,
  readMutationCheckpointAsync,
  resolveMutationCheckpointAsync,
  type StackRuntimeEnv,
} from './bulk-recovery.ts'
import {
  bulkLedgerScopeKey,
  legacyBulkLedgerScopeKey,
  legacyMutationCheckpointScopeKey,
  mutationCheckpointScopeKey,
  putJournalIndexRecord,
} from './mutation-checkpoint-journal.ts'
import {
  commitJournalRunAsync,
  inspectJournalRunsAsync,
  transactionPrintScopeKey,
  transactionRunScopeKey,
  transactionStepScopeKey,
  transactionSubUnitScopeKey,
  type JournalRunRecord,
} from './mutation-journal.ts'
import {
  enqueueOfflineMutationAsync,
  offlineEntryScopeKey,
  readOfflineQueueAsync,
} from './offline-queue.ts'
import { createPreparedDispatchUnit, dispatchPreparedMutation } from './prepared-dispatch.ts'
import type { StackSpec } from './spec.ts'
import { StackSession } from './stack-session.ts'

function createStrictEnv(options?: {
  readonly journalStore?: ReturnType<typeof createMemoryJournalStore>
}) {
  const journalStore = options?.journalStore ?? createMemoryJournalStore({ durability: 'strict' })
  const backing = new Map<string, string>()
  const base = createMemoryStackRuntimeEnv('r6-2a', { mutationDurability: 'strict' })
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

function makeRun(specId: string, runId: string, branchPlant?: string): JournalRunRecord {
  return {
    runId,
    specId,
    ...(branchPlant !== undefined ? { branchPlant } : {}),
    transactionId: 'twoStep',
    label: 'Two-Step Receipt',
    status: 'paused_unconfirmed',
    currentStepIndex: 0,
    steps: [
      {
        stepId: 'step1',
        label: 'Header',
        kind: 'orchestration',
        status: 'uncertain',
        attempts: 1,
        updatedAt: 1_700_000_000_000,
      },
    ],
    stepOutputs: {},
    blobRefs: [],
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
  }
}

describe('R6.2a — Versioned Tier-0 Effect Scope Keys, Legacy Isolation & Bound Execution Envelopes', () => {
  it('isolates recv vs recv.v2 vs branch scopes across journals, offline queues, checkpoints, and bulk ledgers with zero false-corrupt orphan scans', async () => {
    const { env, journalStore } = createStrictEnv()

    // Seed blocking claims and records on `recv.v2` and on `recv` branch `00030`.
    await commitJournalRunAsync(makeRun('recv.v2', 'tx.2026.1'), env)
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

    // Meanwhile, branch `00030` on `recv` DOES detect its own genuine orphaned print claim.
    const branch30Journal = await inspectJournalRunsAsync(
      { stackId: 'recv', branchPlant: '00030' },
      env,
    )
    expect(branch30Journal.status).toBe('corrupt')
    if (branch30Journal.status === 'corrupt') {
      expect(branch30Journal.message).toContain('Orphaned')
    }
  })

  it('enforces read-only legacy key admission and fails closed on ambiguous dual or unattributable legacy mappings', async () => {
    const { env, journalStore, backing } = createStrictEnv()

    // 1. Unresolved legacy checkpoint blocks new v2 dispatchPreparedMutation with 0 remote calls.
    const legacyCpKey = legacyMutationCheckpointScopeKey('legacy-gate')
    backing.set(
      legacyCpKey,
      JSON.stringify({
        specId: 'legacy-gate',
        bindingKey: 'postOrder',
        orchestration: 'ORCH_POST_V1',
        label: 'Post Order',
        inputsSummary: 'Order=1',
        status: 'unknown',
        message: 'Legacy uncertain checkpoint',
        updatedAt: 1_700_000_000_000,
      }),
    )
    const send = vi.fn(async () => ({ jde__status: 'SUCCESS' }))
    const unit = createPreparedDispatchUnit({
      specId: 'legacy-gate',
      bindingKey: 'postOrder',
      orchestration: 'ORCH_POST_V1',
      label: 'Post Order',
      inputsSummary: 'Order=2',
      resolvedInputs: { Order: '2' },
      mappedPayload: { Order: '2' },
      now: 1_700_000_000_500,
    })
    const blocked = await dispatchPreparedMutation({
      unit,
      env,
      send,
      classify: () => ({ status: 'success', message: 'OK' }),
    })
    expect(blocked.outcome).toBe('blocked')
    expect(send).not.toHaveBeenCalled()

    // Resolving the migrated checkpoint clears it so subsequent v2 dispatch succeeds.
    const legacyCp = await readMutationCheckpointAsync('legacy-gate', env)
    expect(legacyCp?.scopeKey).toBe(mutationCheckpointScopeKey('legacy-gate'))
    expect(backing.has(legacyCpKey)).toBe(false)
    await resolveMutationCheckpointAsync({ checkpoint: legacyCp!, verdict: 'absent', env })
    const allowed = await dispatchPreparedMutation({
      unit,
      env,
      send,
      classify: () => ({ status: 'success', message: 'OK' }),
    })
    expect(allowed.outcome).toBe('confirmed')
    expect(send).toHaveBeenCalledTimes(1)

    // 2. Simultaneous v2 + legacy blocking checkpoints -> fail closed (quarantined ambiguous).
    await journalStore.claim({
      scopeKey: mutationCheckpointScopeKey('dual-cp'),
      attemptId: 'att-v2',
      nextRevision: 'rev-v2',
      payload: {
        specId: 'dual-cp',
        bindingKey: 'postOrder',
        orchestration: 'ORCH_POST_V1',
        label: 'Post',
        inputsSummary: 'v2',
      },
      stepIndex: 0,
      steps: [],
      nowMs: 1_700_000_000_000,
    })
    await journalStore.claim({
      scopeKey: legacyMutationCheckpointScopeKey('dual-cp'),
      attemptId: 'att-legacy',
      nextRevision: 'rev-legacy',
      payload: {
        specId: 'dual-cp',
        bindingKey: 'postOrder',
        orchestration: 'ORCH_POST_V1',
        label: 'Post',
        inputsSummary: 'legacy',
      },
      stepIndex: 0,
      steps: [],
      nowMs: 1_700_000_000_000,
    })
    const dualCp = await readMutationCheckpointAsync('dual-cp', env)
    expect(dualCp?.status).toBe('quarantined')
    expect(dualCp?.message).toMatch(/Ambiguous/i)

    // Same synchronous fail-closed behavior for dual checkpoints and bulk ledgers in KV storage.
    const memEnv = createMemoryStackRuntimeEnv('sync-ambig')
    const memStorage = memEnv.storage()!
    const cpPayload = JSON.stringify({
      specId: 'sync-dual',
      bindingKey: 'post',
      orchestration: 'ORCH_POST',
      label: 'Post',
      inputsSummary: 'x',
      status: 'unknown',
      message: 'Uncertain',
      updatedAt: 100,
    })
    await memStorage.setItem(mutationCheckpointScopeKey('sync-dual'), cpPayload)
    await memStorage.setItem(legacyMutationCheckpointScopeKey('sync-dual'), cpPayload)
    expect(readMutationCheckpoint('sync-dual', memEnv)?.status).toBe('quarantined')

    const bulkPayload = JSON.stringify({
      ownerId: 'o1',
      specId: 'sync-dual',
      label: 'Bulk',
      total: 2,
      completed: 1,
      succeeded: 1,
      failed: 0,
      status: 'stopped',
      message: 'Stopped',
      updatedAt: 100,
    })
    await memStorage.setItem(bulkLedgerScopeKey('sync-dual'), bulkPayload)
    await memStorage.setItem(legacyBulkLedgerScopeKey('sync-dual'), bulkPayload)
    expect(readBulkLedger('sync-dual', memEnv)?.status).toBe('quarantined')
    expect((await readBulkLedgerAsync('sync-dual', memEnv))?.status).toBe('quarantined')

    // 3. Unattributable legacy dot-delimited offline claim fails closed as quarantined ambiguous,
    //    whereas a legacy offline claim with explicit payload.specId='recv.v2' is skipped by 'recv'.
    await journalStore.claim({
      scopeKey: 'e1-stacks.offline-entry.recv.v2.oq-other',
      attemptId: 'att-other',
      nextRevision: 'rev-other',
      payload: {
        id: 'oq-other',
        specId: 'recv.v2',
        bindingKey: 'postOrder',
        orchestration: 'ORCH_POST_V1',
        label: 'Other',
        resolvedInputs: {},
        payload: {},
        inputsSummary: '',
        createdAt: 1,
        status: 'pending',
        attempts: 1,
      },
      stepIndex: 0,
      steps: [],
      nowMs: 1_700_000_000_000,
    })
    expect(await readOfflineQueueAsync('recv', env)).toEqual([])

    await journalStore.claim({
      scopeKey: 'e1-stacks.offline-entry.recv-ambig.v2.ambig-id',
      attemptId: 'att-ambig',
      nextRevision: 'rev-ambig',
      payload: { opaque: true },
      stepIndex: 0,
      steps: [],
      nowMs: 1_700_000_000_000,
    })
    const ambigOffline = await readOfflineQueueAsync('recv-ambig', env)
    expect(ambigOffline).toHaveLength(1)
    expect(ambigOffline[0]?.status).toBe('quarantined')
    expect(ambigOffline[0]?.lastError).toMatch(/Ambiguous/i)

    // 4. Simultaneous v2 + legacy tx-run for same runId fails closed as corrupt ambiguous.
    const dupRun = makeRun('dup-tx', 'run-1')
    await putJournalIndexRecord({
      store: journalStore,
      scopeKey: transactionRunScopeKey('dup-tx', 'run-1'),
      payload: dupRun,
      nowMs: 100,
    })
    await putJournalIndexRecord({
      store: journalStore,
      scopeKey: 'e1-stacks.tx-run.dup-tx.run-1',
      payload: dupRun,
      nowMs: 100,
    })
    const dupJournal = await inspectJournalRunsAsync('dup-tx', env)
    expect(dupJournal.status).toBe('corrupt')
    if (dupJournal.status === 'corrupt') {
      expect(dupJournal.message).toMatch(/Ambiguous/i)
    }

    // 5. Legacy blocking tx-step with ambiguous extra dot segment and no specId fails closed.
    await journalStore.claim({
      scopeKey: 'e1-stacks.tx-step.ambig-tx.v2.run1.step1',
      attemptId: 'att-ambig-tx',
      nextRevision: 'rev-ambig-tx',
      payload: { runId: 'run1', stepId: 'step1' },
      stepIndex: 0,
      steps: [],
      nowMs: 100,
    })
    const ambigTx = await inspectJournalRunsAsync('ambig-tx', env)
    expect(ambigTx.status).toBe('corrupt')
    if (ambigTx.status === 'corrupt') {
      expect(ambigTx.message).toMatch(/Ambiguous/i)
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
    expect(queued.executionEnvelope?.bindingHash).toMatch(/^[0-9a-f]{16}$/)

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

    // 5. Legacy queued offline entry lacking executionEnvelope -> REFUSED (not-sent, 0 calls).
    await enqueueOfflineMutationAsync(
      {
        id: 'oq-no-env',
        specId: 'offline-env-test',
        branchPlant: '00030',
        bindingKey: 'postOrder',
        orchestration: 'ORCH_POST_V1',
        label: 'Legacy No Envelope',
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
    expect(queuedRun?.executionEnvelope?.planHash).toMatch(/^[0-9a-f]{16}$/)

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
