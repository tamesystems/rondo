import {
  AttemptConflictError,
  createInProcessDispatchOwnership,
  createJournalStore,
  createMemoryCasKv,
  type JournalDataStore,
  type JournalStore,
} from '@tamesystems/durable-effects'
import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { describe, expect, it, vi } from 'vite-plus/test'

import type { StackLockManager, StackRuntimeEnv, StackStorage } from './bulk-recovery.ts'
import {
  buildOfflineExecutionEnvelope,
  buildSessionExecutionEnvelope,
  verifyOfflineExecutionEnvelope,
} from './execution-envelope.ts'
import {
  discardOfflineEntryAsync,
  enqueueOfflineMutationAsync,
  flushOfflineQueueAsync,
  offlineEntryScopeKey,
  offlineItemScopeKey,
  readOfflineQueueAsync,
  requeueOfflineEntryAsync,
  type OfflineQueueEntry,
} from './offline-queue.ts'
import type { StackSpec } from './spec.ts'

const RMW_LOCK_PREFIX = 'e1-stacks.offline-queue-rmw.'

function createCasEnvWithLockSpy() {
  const casKv = createMemoryCasKv()
  const baseStore = createJournalStore(casKv, createInProcessDispatchOwnership(), 'strict')
  const baseData = baseStore.data

  const acquiredLocks: string[] = []
  const locks: StackLockManager = {
    async request<T>(
      name: string,
      _options: {
        readonly ifAvailable?: boolean | undefined
        readonly mode?: 'exclusive' | 'shared' | undefined
      },
      callback: (lock: object | null) => Promise<T> | T,
    ): Promise<T> {
      acquiredLocks.push(name)
      return await callback({ name })
    },
  }

  const putDataSpy = vi.fn(
    (key: string, value: unknown, opts?: Parameters<JournalDataStore['putData']>[2]) =>
      baseData.putData(key, value, opts),
  )
  const deleteDataSpy = vi.fn((key: string, opts?: Parameters<JournalDataStore['deleteData']>[1]) =>
    baseData.deleteData(key, opts),
  )
  const getDataSpy = vi.fn((key: string) => baseData.getData(key))
  const listDataSpy = vi.fn((prefix?: string) => baseData.listData(prefix))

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
    claim: (req) => baseStore.claim(req),
    settle: (req) => baseStore.settle(req),
    clear: (scopeKey, expectedRevision, opts) => baseStore.clear(scopeKey, expectedRevision, opts),
  }

  let clock = 1_750_000_000_000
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
    ownerId: 'r6-4e-test',
    effectMode: 'live',
    now: () => {
      clock += 100
      return clock
    },
    locks: () => locks,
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
    acquiredLocks,
    rmwLocks: () => acquiredLocks.filter((name) => name.startsWith(RMW_LOCK_PREFIX)),
    clearLocks: () => {
      acquiredLocks.length = 0
    },
    spies: {
      putData: putDataSpy,
      deleteData: deleteDataSpy,
      getData: getDataSpy,
      listData: listDataSpy,
    },
  }
}

function makeOfflineSpec(options?: {
  readonly id?: string
  readonly orchestrationName?: string
  readonly offlineQueueable?: boolean
}): StackSpec {
  return {
    version: 1,
    meta: { id: options?.id ?? 'r6-4e-spec', title: 'R6.4e Offline FIFO Spec' },
    orchestrations: {
      postOrder: {
        name: options?.orchestrationName ?? 'ORCH_POST_V1',
        label: 'Post Order',
        mode: 'mutation',
        inputFormat: 'inputs',
        offlineQueueable: options?.offlineQueueable ?? true,
      },
    },
    initialState: {},
    initialCard: 'main',
    cards: [{ id: 'main', title: 'Main', blocks: [] }],
  }
}

function makeEntryInput(
  specId: string,
  id: string,
  createdAt: number,
  overrides?: Partial<Omit<OfflineQueueEntry, 'status' | 'attempts' | 'schemaVersion'>>,
): Omit<OfflineQueueEntry, 'status' | 'attempts' | 'schemaVersion'> {
  return {
    id,
    specId,
    bindingKey: 'postOrder',
    orchestration: 'ORCH_POST_V1',
    label: `Post ${id}`,
    resolvedInputs: { Order: id },
    payload: { Order: id },
    inputsSummary: `Order=${id}`,
    createdAt,
    ...overrides,
  }
}

describe('R6.4e-1 — Per-entry offline FIFO records, CasKv ifMatch CAS, and lock-free single-entry ops', () => {
  it('AT1: enqueues v2|offline-item with ifMatch: null and rejects duplicate id with AttemptConflictError without overwriting', async () => {
    const { casKv, env, spies } = createCasEnvWithLockSpy()
    const specId = 'r6-4e-at1'

    const first = await enqueueOfflineMutationAsync(
      makeEntryInput(specId, 'oq-dup-1', 100, {
        resolvedInputs: { Order: 'ORIGINAL' },
        payload: { Order: 'ORIGINAL' },
      }),
      env,
    )
    expect(first).toHaveLength(1)
    expect(first[0]?.id).toBe('oq-dup-1')

    const itemKey = offlineItemScopeKey(specId, 'oq-dup-1')
    expect(spies.putData).toHaveBeenCalledWith(
      itemKey,
      expect.objectContaining({ id: 'oq-dup-1', status: 'queued' }),
      { ifMatch: null },
    )

    await expect(
      enqueueOfflineMutationAsync(
        makeEntryInput(specId, 'oq-dup-1', 200, {
          resolvedInputs: { Order: 'OVERWRITE_ATTEMPT' },
          payload: { Order: 'OVERWRITE_ATTEMPT' },
        }),
        env,
      ),
    ).rejects.toBeInstanceOf(AttemptConflictError)

    const raw = casKv.snapshotRaw(`d/${itemKey}`)?.value
    expect(raw).toBeDefined()
    const stored = JSON.parse(raw!) as OfflineQueueEntry
    expect(stored.resolvedInputs).toEqual({ Order: 'ORIGINAL' })
    expect(stored.payload).toEqual({ Order: 'ORIGINAL' })
  })

  it('AT2: aborts entry as not-sent with 0 execute calls on concurrent discard or item revision change and acquires 0 RMW locks on single-entry ops', async () => {
    // 2a: Concurrent discardOfflineEntryAsync deletes head entry between peekHeadEntry and verifyAndMarkEntryPending.
    {
      const ctx = createCasEnvWithLockSpy()
      const specId = 'r6-4e-at2-discard'
      await enqueueOfflineMutationAsync(makeEntryInput(specId, 'oq-1', 100), ctx.env)
      await enqueueOfflineMutationAsync(makeEntryInput(specId, 'oq-2', 200), ctx.env)
      ctx.clearLocks()

      let discardedBetweenPeekAndPending = false
      const racingStore: JournalStore = {
        ...ctx.spiedStore,
        async claim<P = unknown, O = unknown>(req: Parameters<JournalStore['claim']>[0]) {
          if (
            !discardedBetweenPeekAndPending &&
            req.scopeKey === offlineEntryScopeKey(specId, 'oq-1')
          ) {
            discardedBetweenPeekAndPending = true
            await discardOfflineEntryAsync(specId, 'oq-1', ctx.env)
          }
          return ctx.baseStore.claim<P, O>(req as never)
        },
      }
      const racingEnv: StackRuntimeEnv = { ...ctx.env, journalStore: racingStore }

      const executed: string[] = []
      const res = await flushOfflineQueueAsync(specId, racingEnv, async (entry) => {
        executed.push(entry.id)
        return { status: 'success', message: 'Confirmed' }
      })

      expect(discardedBetweenPeekAndPending).toBe(true)
      expect(executed).toEqual(['oq-2'])
      expect(res.synced).toBe(1)
      expect(res.conflicts).toBe(0)
      expect(res.remaining).toEqual([])
      expect(await ctx.baseStore.read(offlineEntryScopeKey(specId, 'oq-1'))).toBeNull()
      expect(ctx.rmwLocks()).toEqual([])
    }

    // 2b: Concurrent modification bumps offline-item revision before pending-mark CAS -> aborted not-sent with 0 execute calls and 0 RMW locks.
    {
      const ctx = createCasEnvWithLockSpy()
      const specId = 'r6-4e-at2-cas'
      await enqueueOfflineMutationAsync(makeEntryInput(specId, 'oq-1', 100), ctx.env)
      await enqueueOfflineMutationAsync(makeEntryInput(specId, 'oq-2', 200), ctx.env)
      ctx.clearLocks()

      let mutatedBeforePendingCas = false
      const racingStore: JournalStore = {
        ...ctx.spiedStore,
        async claim<P = unknown, O = unknown>(req: Parameters<JournalStore['claim']>[0]) {
          if (!mutatedBeforePendingCas && req.scopeKey === offlineEntryScopeKey(specId, 'oq-1')) {
            mutatedBeforePendingCas = true
            const itemKey = offlineItemScopeKey(specId, 'oq-1')
            const current = await ctx.baseStore.data.getData<OfflineQueueEntry>(itemKey)
            expect(current?.status).toBe('ok')
            if (current?.status === 'ok') {
              await ctx.baseStore.data.putData(
                itemKey,
                { ...current.value, label: 'Concurrently Edited' },
                { ifMatch: current.revision },
              )
            }
          }
          return ctx.baseStore.claim<P, O>(req as never)
        },
      }
      const racingEnv: StackRuntimeEnv = { ...ctx.env, journalStore: racingStore }

      const execute = vi.fn(async () => ({ status: 'success' as const, message: 'Never sent' }))
      const res = await flushOfflineQueueAsync(specId, racingEnv, execute)

      expect(mutatedBeforePendingCas).toBe(true)
      expect(execute).toHaveBeenCalledTimes(0)
      expect(res.synced).toBe(0)
      expect(res.remaining.map((e) => e.id)).toEqual(['oq-1', 'oq-2'])
      expect(res.remaining[0]?.label).toBe('Concurrently Edited')
      expect(await ctx.baseStore.read(offlineEntryScopeKey(specId, 'oq-1'))).toBeNull()
      expect(ctx.rmwLocks()).toEqual([])
    }

    // 2c: Verify settleEntryOutcomeById, requeueOfflineEntryAsync, and discardOfflineEntryAsync all acquire 0 RMW locks.
    {
      const ctx = createCasEnvWithLockSpy()
      const specId = 'r6-4e-at2-locks'
      await enqueueOfflineMutationAsync(makeEntryInput(specId, 'oq-1', 100), ctx.env)
      ctx.clearLocks()

      const failed = await flushOfflineQueueAsync(specId, ctx.env, async () => ({
        status: 'failure',
        message: 'Rejected by JDE',
      }))
      expect(failed.conflicts).toBe(1)
      expect(failed.remaining[0]?.status).toBe('rejected')

      const requeued = await requeueOfflineEntryAsync(specId, 'oq-1', ctx.env)
      expect(requeued[0]?.status).toBe('queued')

      const discarded = await discardOfflineEntryAsync(specId, 'oq-1', ctx.env)
      expect(discarded).toEqual([])
      expect(ctx.rmwLocks()).toEqual([])
    }
  })

  it('AT3: refuses mismatched execution envelopes (user, env, branch, target, specVersion, binding contract) across flush, requeue, and discard with 0 transport calls', async () => {
    const specV1 = makeOfflineSpec({ id: 'r6-4e-at3', orchestrationName: 'ORCH_POST_V1' })
    const makeE1 = (userId: string, environment: string): EnterpriseOne => ({
      user: { userId, environment },
      client: { invoke: async () => ({ jde__status: 'SUCCESS' }) },
    })

    const baseEnvelope = buildSessionExecutionEnvelope({
      spec: specV1,
      enterpriseOne: makeE1('USER_A', 'JDV920'),
      branchPlant: 'M30',
      targetIdentity: 'ais-target-a',
    })
    const offlineEnvelope = buildOfflineExecutionEnvelope({
      envelope: baseEnvelope,
      bindingKey: 'postOrder',
      binding: specV1.orchestrations['postOrder']!,
    })

    const mismatchCases = [
      {
        label: 'user',
        spec: specV1,
        currentEnvelope: buildSessionExecutionEnvelope({
          spec: specV1,
          enterpriseOne: makeE1('USER_B', 'JDV920'),
          branchPlant: 'M30',
          targetIdentity: 'ais-target-a',
        }),
        checkSessionCommand: true,
      },
      {
        label: 'environment',
        spec: specV1,
        currentEnvelope: buildSessionExecutionEnvelope({
          spec: specV1,
          enterpriseOne: makeE1('USER_A', 'JPY920'),
          branchPlant: 'M30',
          targetIdentity: 'ais-target-a',
        }),
        checkSessionCommand: true,
      },
      {
        label: 'branch',
        spec: specV1,
        currentEnvelope: buildSessionExecutionEnvelope({
          spec: specV1,
          enterpriseOne: makeE1('USER_A', 'JDV920'),
          branchPlant: 'M99',
          targetIdentity: 'ais-target-a',
        }),
        checkSessionCommand: true,
      },
      {
        label: 'targetIdentity',
        spec: specV1,
        currentEnvelope: buildSessionExecutionEnvelope({
          spec: specV1,
          enterpriseOne: makeE1('USER_A', 'JDV920'),
          branchPlant: 'M30',
          targetIdentity: 'ais-target-b',
        }),
        checkSessionCommand: true,
      },
      {
        label: 'specVersion',
        spec: specV1,
        currentEnvelope: { ...baseEnvelope, specVersion: '2' },
        checkSessionCommand: true,
      },
      {
        label: 'bindingContract',
        spec: makeOfflineSpec({ id: 'r6-4e-at3', orchestrationName: 'ORCH_POST_V2' }),
        currentEnvelope: baseEnvelope,
        checkSessionCommand: false,
      },
    ] as const

    for (const mismatch of mismatchCases) {
      const ctx = createCasEnvWithLockSpy()
      const scope = { stackId: specV1.meta.id, branchPlant: 'M30' }
      await enqueueOfflineMutationAsync(
        makeEntryInput(specV1.meta.id, `oq-1-${mismatch.label}`, 100, {
          branchPlant: 'M30',
          executionEnvelope: offlineEnvelope,
        }),
        ctx.env,
      )
      await enqueueOfflineMutationAsync(
        makeEntryInput(specV1.meta.id, `oq-2-${mismatch.label}`, 200, {
          branchPlant: 'M30',
          executionEnvelope: offlineEnvelope,
        }),
        ctx.env,
      )
      ctx.clearLocks()

      if (mismatch.checkSessionCommand) {
        await expect(
          requeueOfflineEntryAsync(scope, `oq-1-${mismatch.label}`, ctx.env, {
            currentEnvelope: mismatch.currentEnvelope,
          }),
        ).rejects.toBeInstanceOf(AttemptConflictError)

        await expect(
          discardOfflineEntryAsync(scope, `oq-1-${mismatch.label}`, ctx.env, {
            currentEnvelope: mismatch.currentEnvelope,
          }),
        ).rejects.toBeInstanceOf(AttemptConflictError)
      }

      const execute = vi.fn(async () => ({ status: 'success' as const, message: 'Never sent' }))
      const syncRes = await flushOfflineQueueAsync(scope, ctx.env, execute, {
        verifyEnvelope: (entry) =>
          verifyOfflineExecutionEnvelope({
            persisted: entry.executionEnvelope,
            bindingKey: entry.bindingKey,
            spec: mismatch.spec,
            currentEnvelope: mismatch.currentEnvelope,
          }),
      })

      expect(execute, `mismatch=${mismatch.label}`).toHaveBeenCalledTimes(0)
      expect(syncRes.synced, `mismatch=${mismatch.label}`).toBe(0)
      expect(syncRes.conflicts, `mismatch=${mismatch.label}`).toBe(1)
      expect(syncRes.remaining[0]?.status, `mismatch=${mismatch.label}`).toBe('rejected')
      expect(syncRes.remaining[1]?.status, `mismatch=${mismatch.label}`).toBe('queued')
      expect(ctx.rmwLocks()).toEqual([])
    }
  })

  it('AT4: excludes and cleans up retained confirmed claims with 0 replay while projecting interrupted pending/uncertain claims with exact tokens and FIFO barrier', async () => {
    // 4a: Retained 'confirmed' claim (post-confirm crash before item deletion) cleans up with 0 duplicate dispatch.
    {
      const ctx = createCasEnvWithLockSpy()
      const specId = 'r6-4e-at4-confirmed'
      await enqueueOfflineMutationAsync(makeEntryInput(specId, 'oq-confirmed', 100), ctx.env)
      await enqueueOfflineMutationAsync(makeEntryInput(specId, 'oq-next', 200), ctx.env)

      const claimKey = offlineEntryScopeKey(specId, 'oq-confirmed')
      const claimed = await ctx.baseStore.claim({
        scopeKey: claimKey,
        attemptId: 'att-confirmed-1',
        nextRevision: 'rev-confirmed-1',
        payload: makeEntryInput(specId, 'oq-confirmed', 100),
        stepIndex: 0,
        steps: [],
        nowMs: ctx.env.now(),
      })
      await ctx.baseStore.settle({
        scopeKey: claimed.scopeKey,
        attemptId: claimed.attemptId,
        expectedRevision: claimed.revision,
        nextRevision: 'rev-confirmed-2',
        status: 'confirmed',
        message: 'Confirmed before crash',
        nowMs: ctx.env.now(),
      })
      ctx.clearLocks()

      const reloaded = await readOfflineQueueAsync(specId, ctx.env)
      expect(reloaded.map((e) => e.id)).toEqual(['oq-next'])
      expect(ctx.casKv.snapshotRaw(`d/${offlineItemScopeKey(specId, 'oq-confirmed')}`)).toBeNull()
      expect(await ctx.baseStore.read(claimKey)).toBeNull()

      const executed: string[] = []
      const flushed = await flushOfflineQueueAsync(specId, ctx.env, async (entry) => {
        executed.push(entry.id)
        return { status: 'success', message: 'Posted' }
      })
      expect(executed).toEqual(['oq-next'])
      expect(flushed.synced).toBe(1)
      expect(flushed.remaining).toEqual([])
      expect(ctx.rmwLocks()).toEqual([])
    }

    // 4b: Interrupted 'pending' and 'uncertain' claims project as 'uncertain' with exact (scopeKey, attemptId, revision) and block FIFO until explicit requeue/discard.
    for (const persistedClaimStatus of ['pending', 'uncertain'] as const) {
      const ctx = createCasEnvWithLockSpy()
      const specId = `r6-4e-at4-${persistedClaimStatus}`
      await enqueueOfflineMutationAsync(makeEntryInput(specId, 'oq-head', 100), ctx.env)
      await enqueueOfflineMutationAsync(makeEntryInput(specId, 'oq-tail', 200), ctx.env)

      const claimKey = offlineEntryScopeKey(specId, 'oq-head')
      let claim = await ctx.baseStore.claim({
        scopeKey: claimKey,
        attemptId: `att-${persistedClaimStatus}`,
        nextRevision: `rev-${persistedClaimStatus}-1`,
        payload: makeEntryInput(specId, 'oq-head', 100),
        stepIndex: 0,
        steps: [],
        nowMs: ctx.env.now() - 120_000,
      })
      if (persistedClaimStatus === 'uncertain') {
        claim = await ctx.baseStore.settle({
          scopeKey: claim.scopeKey,
          attemptId: claim.attemptId,
          expectedRevision: claim.revision,
          nextRevision: `rev-${persistedClaimStatus}-2`,
          status: 'uncertain',
          message: 'AIS timeout',
          nowMs: ctx.env.now(),
        })
      }
      ctx.clearLocks()

      const reloaded = await readOfflineQueueAsync(specId, ctx.env)
      expect(reloaded).toHaveLength(2)
      expect(reloaded[0]?.id).toBe('oq-head')
      expect(reloaded[0]?.status).toBe('uncertain')
      expect(reloaded[0]?.scopeKey).toBe(claim.scopeKey)
      expect(reloaded[0]?.attemptId).toBe(claim.attemptId)
      expect(reloaded[0]?.revision).toBe(claim.revision)

      // FIFO barrier blocks oq-tail with 0 execute calls.
      const blockedExec = vi.fn(async () => ({ status: 'success' as const, message: 'Never' }))
      const halted = await flushOfflineQueueAsync(specId, ctx.env, blockedExec)
      expect(blockedExec).toHaveBeenCalledTimes(0)
      expect(halted.synced).toBe(0)
      expect(halted.remaining).toHaveLength(2)

      // Wrong token is rejected on both requeue and discard.
      const wrongToken = {
        scopeKey: claim.scopeKey,
        attemptId: claim.attemptId,
        revision: 'wrong-rev',
      }
      await expect(
        requeueOfflineEntryAsync(specId, 'oq-head', ctx.env, { expectedToken: wrongToken }),
      ).rejects.toBeInstanceOf(AttemptConflictError)
      await expect(
        discardOfflineEntryAsync(specId, 'oq-head', ctx.env, { expectedToken: wrongToken }),
      ).rejects.toBeInstanceOf(AttemptConflictError)

      const exactToken = {
        scopeKey: claim.scopeKey,
        attemptId: claim.attemptId,
        revision: claim.revision,
      }
      if (persistedClaimStatus === 'pending') {
        const afterRequeue = await requeueOfflineEntryAsync(specId, 'oq-head', ctx.env, {
          expectedToken: exactToken,
        })
        expect(afterRequeue[0]?.status).toBe('queued')
        expect(await ctx.baseStore.read(claimKey)).toBeNull()

        const executed: string[] = []
        const synced = await flushOfflineQueueAsync(specId, ctx.env, async (entry) => {
          executed.push(entry.id)
          return { status: 'success', message: 'Posted' }
        })
        expect(executed).toEqual(['oq-head', 'oq-tail'])
        expect(synced.synced).toBe(2)
        expect(synced.remaining).toEqual([])
      } else {
        const afterDiscard = await discardOfflineEntryAsync(specId, 'oq-head', ctx.env, {
          expectedToken: exactToken,
        })
        expect(afterDiscard.map((e) => e.id)).toEqual(['oq-tail'])
        expect(await ctx.baseStore.read(claimKey)).toBeNull()

        const executed: string[] = []
        const synced = await flushOfflineQueueAsync(specId, ctx.env, async (entry) => {
          executed.push(entry.id)
          return { status: 'success', message: 'Posted' }
        })
        expect(executed).toEqual(['oq-tail'])
        expect(synced.synced).toBe(1)
        expect(synced.remaining).toEqual([])
      }
      expect(ctx.rmwLocks()).toEqual([])
    }
  })
})
