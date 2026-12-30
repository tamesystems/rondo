import {
  AttemptConflictError,
  CheckpointWriteError,
  createInProcessDispatchOwnership,
  createJournalStore,
  type JournalDataStore,
  type JournalReader,
  type JournalStore,
} from '@tamesystems/durable-effects'
import { createMemoryCasKv } from '@tamesystems/durable-effects/testing'
import { describe, expect, it, vi } from 'vite-plus/test'

import { testOfflineEnvelope, testSessionEnvelope } from './reconciliation.test-support.ts'
import type { StackRuntimeEnv, StackStorage } from './bulk-recovery.ts'
import { EXECUTION_ENVELOPE_SCHEMA_VERSION } from './execution-envelope.ts'
import {
  deleteJournalIndexRecord,
  getJournalIndexRecord,
  listJournalIndexRecords,
  putJournalIndexRecord,
} from './mutation-checkpoint-journal.ts'
import {
  inspectJournalRunsAsync,
  transactionBlobScopeKey,
  transactionPrintScopeKey,
  transactionRunScopeKey,
  transactionStepScopeKey,
  transactionSubUnitScopeKey,
  type JournalRunRecord,
} from './mutation-journal.ts'
import type { PersistedRunPlan } from './run-plan.ts'
import { createRunPlanAsync, discardRunPlanAsync, projectScopeRunsAsync } from './run-store.ts'
import {
  discardOfflineEntryAsync,
  enqueueOfflineMutationAsync,
  offlineEntryScopeKey,
  offlineItemScopeKey,
  readOfflineQueueAsync,
} from './offline-queue.ts'
import {
  inspectStudioUnresolvedClaim,
  listUnresolvedStudioClaims,
  studioScopeKey,
} from './studio-durable-journal.ts'

function createSpiedCasJournalEnv() {
  const casKv = createMemoryCasKv()
  const baseStore = createJournalStore(casKv, createInProcessDispatchOwnership(), 'strict')
  const baseData = baseStore.data

  const claimSpy = vi.fn((req: Parameters<JournalStore['claim']>[0]) => baseStore.claim(req))
  const settleSpy = vi.fn((req: Parameters<JournalStore['settle']>[0]) => baseStore.settle(req))
  const clearSpy = vi.fn(
    (scopeKey: string, expectedRevision: string, opts?: Parameters<JournalStore['clear']>[2]) =>
      baseStore.clear(scopeKey, expectedRevision, opts),
  )
  const getDataSpy = vi.fn((key: string) => baseData.getData(key))
  const listDataSpy = vi.fn((prefix?: string) => baseData.listData(prefix))
  const putDataSpy = vi.fn(
    (key: string, value: unknown, opts?: Parameters<JournalDataStore['putData']>[2]) =>
      baseData.putData(key, value, opts),
  )
  const deleteDataSpy = vi.fn((key: string, opts?: Parameters<JournalDataStore['deleteData']>[1]) =>
    baseData.deleteData(key, opts),
  )

  const spiedData: JournalDataStore = {
    getData: getDataSpy as JournalDataStore['getData'],
    listData: listDataSpy as JournalDataStore['listData'],
    putData: putDataSpy as JournalDataStore['putData'],
    deleteData: deleteDataSpy as JournalDataStore['deleteData'],
  }
  const spiedStore: JournalStore = {
    durability: baseStore.durability,
    ownership: baseStore.ownership,
    data: spiedData,
    read: (scopeKey) => baseStore.read(scopeKey),
    list: (prefix) => baseStore.list(prefix),
    claim: claimSpy as JournalStore['claim'],
    settle: settleSpy as JournalStore['settle'],
    clear: clearSpy as JournalStore['clear'],
  }

  let clock = 1_700_000_000_000
  const map = new Map<string, string>()
  const storage: StackStorage = {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v)
    },
    removeItem: (k) => {
      map.delete(k)
    },
    keys: () => Array.from(map.keys()),
  }
  const env: StackRuntimeEnv = {
    ownerId: 'r6-4d3-test',
    effectMode: 'live',
    now: () => {
      clock += 100
      return clock
    },
    locks: () => undefined,
    storage: () => storage,
    journalStore: spiedStore,
    mutationDurability: 'strict',
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (h) => globalThis.clearTimeout(h),
  }

  return {
    casKv,
    baseStore,
    spiedStore,
    env,
    spies: {
      claim: claimSpy,
      settle: settleSpy,
      clear: clearSpy,
      getData: getDataSpy,
      listData: listDataSpy,
      putData: putDataSpy,
      deleteData: deleteDataSpy,
    },
  }
}

function makeSampleRun(specId: string, runId: string): JournalRunRecord {
  return {
    schemaVersion: EXECUTION_ENVELOPE_SCHEMA_VERSION,
    runId,
    specId,
    transactionId: 'postOrder',
    label: 'Post Order',
    status: 'queued',
    currentStepIndex: 0,
    steps: [
      {
        stepId: 's1',
        label: 'Step 1',
        kind: 'orchestration',
        status: 'pending',
        attempts: 0,
        updatedAt: 1_700_000_000_000,
      },
    ],
    stepOutputs: {},
    blobRefs: [],
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
  }
}

function makeSamplePlan(specId: string, runId: string): PersistedRunPlan {
  return {
    schemaVersion: EXECUTION_ENVELOPE_SCHEMA_VERSION,
    runId,
    specId,
    transactionId: 'postOrder',
    label: 'Post Order',
    initialStatus: 'queued',
    steps: [
      {
        stepId: 's1',
        label: 'Step 1',
        kind: 'orchestration',
        requiresStepOutput: false,
        requiresServerId: false,
        dependsOnStepIds: [],
      },
    ],
    blobRefs: [],
    frozenInputs: { state: {}, user: { userId: 'OP1', environment: 'JDV920' } },
    createdAt: 1_700_000_000_000,
  }
}

describe('R6.4d-3 C1 — rondo-stacks plan/queue data ops & JournalReader narrowing', () => {
  it('AT1: persists and deletes tx-run and offline-item records via store.data with zero claim/settle/clear calls and no remote-effect wrapper', async () => {
    const { casKv, env, spies } = createSpiedCasJournalEnv()
    const specId = 'at1-data-ops'
    const plan = makeSamplePlan(specId, 'run-1')

    const created = await createRunPlanAsync(plan, env)
    const runKey = transactionRunScopeKey(specId, 'run-1')
    const rawRun = casKv.snapshotRaw(`d/${runKey}`)?.value
    expect(rawRun).toBeDefined()
    const parsedRun = JSON.parse(rawRun!) as Record<string, unknown>
    expect(parsedRun['runId']).toBe('run-1')
    expect(parsedRun['attemptId']).toBeUndefined()
    expect(parsedRun['initialStatus']).toBe('queued')
    expect(created.run.status).toBe('queued')

    const inspected = await inspectJournalRunsAsync(specId, env)
    expect(inspected).toEqual({ status: 'ok', runs: [created.run] })

    await discardRunPlanAsync(specId, 'run-1', env)
    expect(casKv.snapshotRaw(`d/${runKey}`)).toBeNull()

    await enqueueOfflineMutationAsync(
      {
        id: 'oq-1',
        executionEnvelope: testOfflineEnvelope(specId, 'postOrder', 'ORCH_POST'),
        specId,
        bindingKey: 'postOrder',
        orchestration: 'ORCH_POST',
        label: 'Post Order',
        resolvedInputs: { Order: 'SO-1' },
        payload: { Order: 'SO-1' },
        inputsSummary: 'Order=SO-1',
        createdAt: 1_700_000_000_100,
      },
      env,
    )
    const itemKey = offlineItemScopeKey(specId, 'oq-1')
    const rawItem = casKv.snapshotRaw(`d/${itemKey}`)?.value
    expect(rawItem).toBeDefined()
    const parsedItem = JSON.parse(rawItem!) as Record<string, unknown>
    expect(parsedItem['id']).toBe('oq-1')
    expect(parsedItem['attemptId']).toBeUndefined()
    expect(parsedItem['status']).toBe('queued')

    const queued = await readOfflineQueueAsync(specId, env)
    expect(queued).toHaveLength(1)
    expect(queued[0]?.id).toBe('oq-1')

    const afterDiscard = await discardOfflineEntryAsync(specId, 'oq-1', env, {
      currentEnvelope: testSessionEnvelope(specId),
    })
    expect(afterDiscard).toEqual([])
    expect(casKv.snapshotRaw(`d/${itemKey}`)).toBeNull()

    expect(spies.claim).toHaveBeenCalledTimes(0)
    expect(spies.settle).toHaveBeenCalledTimes(0)
    expect(spies.clear).toHaveBeenCalledTimes(0)
    expect(spies.putData.mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(spies.deleteData.mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(spies.listData.mock.calls.length).toBeGreaterThanOrEqual(2)
  })

  it('AT2: surfaces corrupt JSON at v2|tx-run| and v2|offline-item| keys fail-closed', async () => {
    const { casKv, env } = createSpiedCasJournalEnv()
    const txSpec = 'at2-corrupt-tx'
    const oqSpec = 'at2-corrupt-oq'

    casKv.seedRaw(`d/${transactionRunScopeKey(txSpec, 'bad-run')}`, '{not-valid-json')
    const txInspected = await inspectJournalRunsAsync(txSpec, env)
    expect(txInspected.status).toBe('corrupt')

    casKv.seedRaw(`d/${offlineItemScopeKey(oqSpec, 'bad-item')}`, '{not-valid-json')
    const oqRead = await readOfflineQueueAsync(oqSpec, env)
    expect(oqRead).toHaveLength(1)
    expect(oqRead[0]?.status).toBe('quarantined')
    expect(oqRead[0]?.id).toBe('bad-item')

    // Valid JSON with malformed payload shape also fails closed.
    casKv.seedRaw(
      `d/${transactionRunScopeKey('at2-shape-tx', 'bad-shape')}`,
      JSON.stringify({ nope: true }),
    )
    const shapeTx = await inspectJournalRunsAsync('at2-shape-tx', env)
    expect(shapeTx.status).toBe('corrupt')

    casKv.seedRaw(
      `d/${offlineItemScopeKey('at2-shape-oq', 'bad-shape')}`,
      JSON.stringify({ nope: true }),
    )
    const shapeOq = await readOfflineQueueAsync('at2-shape-oq', env)
    expect(shapeOq).toHaveLength(1)
    expect(shapeOq[0]?.status).toBe('quarantined')
  })

  it('AT3: detects orphaned blocking effect claims across tx-step/tx-unit/tx-blob/tx-print and offline-entry without parent data records', async () => {
    const { baseStore, env } = createSpiedCasJournalEnv()

    const claimCases = [
      {
        specId: 'at3-orphan-step',
        scopeKey: transactionStepScopeKey('at3-orphan-step', 'run-orphan', 's1'),
      },
      {
        specId: 'at3-orphan-unit',
        scopeKey: transactionSubUnitScopeKey('at3-orphan-unit', 'run-orphan', 's1', 'u1'),
      },
      {
        specId: 'at3-orphan-blob',
        scopeKey: transactionBlobScopeKey('at3-orphan-blob', 'run-orphan', 's1', 0, 'blob-1'),
      },
      {
        specId: 'at3-orphan-print',
        scopeKey: transactionPrintScopeKey('at3-orphan-print', 'run-orphan', 's1'),
      },
    ] as const

    for (const testCase of claimCases) {
      await baseStore.claim({
        scopeKey: testCase.scopeKey,
        attemptId: `att-${testCase.specId}`,
        nextRevision: `rev-${testCase.specId}`,
        payload: { orphan: true },
        stepIndex: 0,
        steps: [],
        nowMs: 1_700_000_000_000,
      })
      const inspected = await inspectJournalRunsAsync(testCase.specId, env)
      expect(inspected.status).toBe('ok')
      if (inspected.status === 'ok') {
        expect(inspected.runs).toHaveLength(1)
        expect(inspected.runs[0]?.runId).toBe('run-orphan')
        expect(inspected.runs[0]?.status).toBe('paused_unconfirmed')
        expect(inspected.runs[0]?.steps[0]?.message).toContain('Orphaned')
      }
    }

    const oqSpec = 'at3-orphan-oq'
    await baseStore.claim({
      scopeKey: offlineEntryScopeKey(oqSpec, 'oq-orphan-1'),
      attemptId: 'att-oq-orphan',
      nextRevision: 'rev-oq-orphan',
      payload: {
        schemaVersion: EXECUTION_ENVELOPE_SCHEMA_VERSION,
        id: 'oq-orphan-1',
        specId: oqSpec,
        bindingKey: 'postOrder',
        orchestration: 'ORCH_POST',
        label: 'Orphaned Post',
        resolvedInputs: { Order: 'SO-9' },
        payload: { Order: 'SO-9' },
        inputsSummary: 'Order=SO-9',
        createdAt: 1_700_000_000_000,
        status: 'pending',
        attempts: 1,
      },
      stepIndex: 0,
      steps: [],
      nowMs: 1_700_000_000_000,
    })
    const reconstructed = await readOfflineQueueAsync(oqSpec, env)
    expect(reconstructed).toHaveLength(1)
    expect(reconstructed[0]?.id).toBe('oq-orphan-1')
    expect(reconstructed[0]?.status).toBe('uncertain')
    expect(reconstructed[0]?.attemptId).toBe('att-oq-orphan')
  })

  it('AT4: read-only Studio helpers execute cleanly with a narrow JournalReader without claim/settle/clear/ownership', async () => {
    const { baseStore } = createSpiedCasJournalEnv()
    const key = studioScopeKey({
      kind: 'studioWorkflowAction',
      endpoint: 'https://ais.example.com',
      environment: 'JDV920',
      username: 'OP1',
      targetId: 'WF_1',
    })
    await baseStore.claim({
      scopeKey: key,
      attemptId: 'att-studio-1',
      nextRevision: 'rev-studio-1',
      payload: { action: 'activate' },
      stepIndex: 0,
      steps: [],
      nowMs: 1_700_000_000_000,
    })

    const reader: JournalReader = {
      durability: baseStore.durability,
      read: (scopeKey) => baseStore.read(scopeKey),
      list: (prefix) => baseStore.list(prefix),
    }

    const found = await inspectStudioUnresolvedClaim(reader, key)
    expect(found?.attemptId).toBe('att-studio-1')
    expect(found?.status).toBe('pending')

    const listed = await listUnresolvedStudioClaims(reader)
    expect(listed).toHaveLength(1)
    expect(listed[0]?.scopeKey).toBe(key)
  })

  it('AT5: retains multi-row aggregate locking for concurrent journal commits and offline enqueues', async () => {
    const { env } = createSpiedCasJournalEnv()
    const specId = 'at5-locks'

    const [c1, c2] = await Promise.all([
      createRunPlanAsync(makeSamplePlan(specId, 'run-a'), env),
      createRunPlanAsync(makeSamplePlan(specId, 'run-b'), env),
    ])
    expect(c1.run.runId).toBe('run-a')
    expect(c2.run.runId).toBe('run-b')
    const projected = await projectScopeRunsAsync(specId, env, 'live')
    expect(Object.keys(projected.plans).sort()).toEqual(['run-a', 'run-b'])
    expect(projected.runs.map((r) => r.runId).sort()).toEqual(['run-a', 'run-b'])

    await Promise.all([
      enqueueOfflineMutationAsync(
        {
          id: 'oq-a',
          specId,
          bindingKey: 'post',
          orchestration: 'ORCH_POST',
          label: 'Post A',
          resolvedInputs: { id: 'A' },
          payload: { id: 'A' },
          inputsSummary: 'id=A',
          createdAt: 100,
        },
        env,
      ),
      enqueueOfflineMutationAsync(
        {
          id: 'oq-b',
          specId,
          bindingKey: 'post',
          orchestration: 'ORCH_POST',
          label: 'Post B',
          resolvedInputs: { id: 'B' },
          payload: { id: 'B' },
          inputsSummary: 'id=B',
          createdAt: 101,
        },
        env,
      ),
    ])
    const queue = await readOfflineQueueAsync(specId, env)
    expect(queue.map((e) => e.id)).toEqual(['oq-a', 'oq-b'])
  })

  it('AT1b: put/get/list/deleteJournalIndexRecord use store.data directly, enforce CAS/corrupt guards, and fail closed without store.data', async () => {
    const { casKv, spiedStore, spies } = createSpiedCasJournalEnv()
    const key = transactionRunScopeKey('direct-idx', 'run-direct')
    const run = makeSampleRun('direct-idx', 'run-direct')

    const put1 = await putJournalIndexRecord({
      store: spiedStore,
      scopeKey: key,
      payload: run,
      ifMatch: null,
    })
    expect(put1.key).toBe(key)
    expect(put1.revision).not.toBe('')

    await expect(
      putJournalIndexRecord({
        store: spiedStore,
        scopeKey: key,
        payload: run,
        ifMatch: 'wrong-revision',
      }),
    ).rejects.toBeInstanceOf(AttemptConflictError)

    const fetched = await getJournalIndexRecord<JournalRunRecord>(spiedStore, key)
    expect(fetched).toEqual({ status: 'ok', key, value: run, revision: put1.revision })

    const listed = await listJournalIndexRecords<JournalRunRecord>(
      spiedStore,
      'v2|tx-run|direct-idx|',
    )
    expect(listed).toHaveLength(1)
    expect(listed[0]?.status).toBe('ok')

    // Corrupt record refuses implicit delete without allowQuarantined: true.
    casKv.seedRaw(`d/${key}`, '{corrupt')
    await expect(
      deleteJournalIndexRecord({ store: spiedStore, scopeKey: key }),
    ).rejects.toBeInstanceOf(CheckpointWriteError)
    await deleteJournalIndexRecord({
      store: spiedStore,
      scopeKey: key,
      allowQuarantined: true,
    })
    expect(casKv.snapshotRaw(`d/${key}`)).toBeNull()

    expect(spies.claim).toHaveBeenCalledTimes(0)
    expect(spies.settle).toHaveBeenCalledTimes(0)
    expect(spies.clear).toHaveBeenCalledTimes(0)

    // Store without `data` fails closed rather than falling back to claim/settle.
    const storeWithoutData: JournalStore = {
      durability: spiedStore.durability,
      ownership: spiedStore.ownership,
      read: (scopeKey) => spiedStore.read(scopeKey),
      list: (prefix) => spiedStore.list(prefix),
      claim: (req) => spiedStore.claim(req),
      settle: (req) => spiedStore.settle(req),
      clear: (scopeKey, expectedRevision, opts) =>
        spiedStore.clear(scopeKey, expectedRevision, opts),
    }
    await expect(
      putJournalIndexRecord({ store: storeWithoutData, scopeKey: key, payload: run }),
    ).rejects.toBeInstanceOf(CheckpointWriteError)
    expect(spies.claim).toHaveBeenCalledTimes(0)
  })
})
