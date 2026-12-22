import { describe, expect, it } from 'vite-plus/test'

import {
  AttemptConflictError,
  CheckpointWriteError,
  adaptCasKeyValueStorageToCasKv,
  createInProcessDispatchOwnership,
  createJournalDataStore,
  createJournalStore,
  isAttemptConflictError,
  isCheckpointWriteError,
  type CasKeyValueEntry,
  type CasKeyValueMutationOptions,
  type CasKeyValueStorageLike,
  type CasKv,
  type CasKvEntry,
  type CasKvMutationOptions,
  type CasKvValue,
  type CasResult,
  type DispatchLockFence,
  type JournalDataEntry,
  type JournalReader,
  type JournalStore,
} from './index.ts'
import {
  createFaultyJournalStore,
  createMemoryCasKv,
  createMemoryJournalStore,
  createTracingJournalStore,
  runJournalStoreConformance,
} from './testing.ts'

function createInMemoryCasStorage(): {
  readonly rows: Map<string, CasKeyValueEntry>
  readonly recordedOptions: CasKeyValueMutationOptions[]
  readonly storage: CasKeyValueStorageLike
} {
  const rows = new Map<string, CasKeyValueEntry>()
  const recordedOptions: CasKeyValueMutationOptions[] = []
  let seq = 0
  const storage: CasKeyValueStorageLike = {
    async get(key) {
      return rows.get(key) ?? null
    },
    async list(prefix) {
      return Array.from(rows.values()).filter((entry) => entry.key.startsWith(prefix))
    },
    async cas(key, expectedRevision, value, options) {
      if (options !== undefined) {
        recordedOptions.push(options)
      }
      const current = rows.get(key) ?? null
      if (expectedRevision === null) {
        if (current !== null) {
          return false
        }
      } else if (current === null || current.revision !== expectedRevision) {
        return false
      }
      if (value === null) {
        rows.delete(key)
      } else {
        seq += 1
        rows.set(key, {
          key,
          value,
          revision: options?.nextRevision ?? `srv-rev-${seq}`,
        })
      }
      return true
    },
  }
  return { rows, recordedOptions, storage }
}

runJournalStoreConformance(
  'generic createJournalStore over createMemoryCasKv',
  () => {
    const kv = createMemoryCasKv()
    const store = createJournalStore(kv, createInProcessDispatchOwnership(), 'strict')
    return {
      store,
      seedCorruptRaw: (scopeKey, rawJson) => {
        kv.seedRaw(scopeKey, rawJson)
      },
    }
  },
  { describe, it },
)

describe('createJournalStore acceptance criteria', () => {
  it('AT1: passes all 10 JournalStore conformance cases via standalone runJournalStoreConformance and forwards hooks/revision metadata', async () => {
    const summary = await runJournalStoreConformance('generic-cas-kv-direct', () => {
      const kv = createMemoryCasKv()
      return {
        store: createJournalStore(kv, createInProcessDispatchOwnership(), 'strict'),
        seedCorruptRaw: (scopeKey, rawJson) => {
          kv.seedRaw(scopeKey, rawJson)
        },
      }
    })
    expect(summary.passed).toBe(10)
    expect(summary.caseNames).toHaveLength(10)

    const { storage, recordedOptions, rows } = createInMemoryCasStorage()
    const adaptedKv = adaptCasKeyValueStorageToCasKv(storage)
    const fence: DispatchLockFence = {
      lockName: 'gw:scope:1',
      ownerId: 'gateway-node-1',
      fenceToken: 'fence-42',
    }
    const store = createJournalStore(adaptedKv, createInProcessDispatchOwnership(), 'strict', {
      withWriteLock: async (_scopeKey, work) => work(fence),
      validateScopeKey: (scopeKey) => {
        if (scopeKey === '__reserved__') {
          throw new CheckpointWriteError('Reserved scope key.', { scopeKey })
        }
      },
    })

    await expect(store.read('__reserved__')).rejects.toThrow(CheckpointWriteError)

    const claimed = await store.claim({
      scopeKey: 'op:1',
      attemptId: 'att-1',
      nextRevision: 'rev-op-1',
      payload: { qty: 3 },
      stepIndex: 0,
      steps: [],
      nowMs: 1_700_000_000_000,
    })
    expect(claimed.revision).toBe('rev-op-1')
    expect(rows.get('op:1')?.revision).toBe('rev-op-1')
    expect(recordedOptions[0]).toEqual({
      fence,
      attemptId: 'att-1',
      nextRevision: 'rev-op-1',
    })
  })

  it('AT2: maps CasKv conflict to AttemptConflictError and ambiguous or thrown errors to CheckpointWriteError across claim, settle, and clear', async () => {
    const makeFaultyKv = (
      base: CasKv,
      nextCasOutcome: () => Promise<CasResult> | CasResult,
    ): CasKv => ({
      get: (key) => base.get(key),
      list: (prefix) => base.list(prefix),
      cas: async (_key, _expected, _value, _options) => nextCasOutcome(),
    })

    const baseForClaim = createMemoryCasKv()
    const ownership = createInProcessDispatchOwnership()
    const claimReq = {
      scopeKey: 's:claim',
      attemptId: 'att-1',
      nextRevision: 'rev-1',
      payload: { ok: true },
      stepIndex: 0,
      steps: [],
      nowMs: 1000,
    }

    const conflictClaimStore = createJournalStore(
      makeFaultyKv(baseForClaim, () => ({ status: 'conflict' })),
      ownership,
      'strict',
    )
    await expect(conflictClaimStore.claim(claimReq)).rejects.toThrow(AttemptConflictError)

    const ambiguousCause = new Error('socket hangup')
    const ambiguousClaimStore = createJournalStore(
      makeFaultyKv(baseForClaim, () => ({
        status: 'ambiguous',
        message: 'CAS outcome unknown after timeout',
        cause: ambiguousCause,
      })),
      ownership,
      'strict',
    )
    let ambiguousClaimErr: unknown
    try {
      await ambiguousClaimStore.claim(claimReq)
    } catch (caught: unknown) {
      ambiguousClaimErr = caught
    }
    expect(isCheckpointWriteError(ambiguousClaimErr)).toBe(true)
    expect(isAttemptConflictError(ambiguousClaimErr)).toBe(false)
    expect((ambiguousClaimErr as Error).cause).toBe(ambiguousCause)

    const throwingClaimStore = createJournalStore(
      makeFaultyKv(baseForClaim, () => {
        throw new Error('disk full')
      }),
      ownership,
      'strict',
    )
    let thrownClaimErr: unknown
    try {
      await throwingClaimStore.claim(claimReq)
    } catch (caught: unknown) {
      thrownClaimErr = caught
    }
    expect(isCheckpointWriteError(thrownClaimErr)).toBe(true)
    expect(isAttemptConflictError(thrownClaimErr)).toBe(false)

    // Prepare a claimed record to test settle fault mapping
    const baseForSettle = createMemoryCasKv()
    const seedStore = createJournalStore(baseForSettle, ownership, 'strict')
    await seedStore.claim({
      scopeKey: 's:settle',
      attemptId: 'att-s',
      nextRevision: 'rev-s1',
      payload: {},
      stepIndex: 0,
      steps: [],
      nowMs: 2000,
    })
    const settleReq = {
      scopeKey: 's:settle',
      attemptId: 'att-s',
      expectedRevision: 'rev-s1',
      nextRevision: 'rev-s2',
      status: 'confirmed' as const,
      nowMs: 2001,
    }

    await expect(
      createJournalStore(
        makeFaultyKv(baseForSettle, () => ({ status: 'conflict' })),
        ownership,
        'strict',
      ).settle(settleReq),
    ).rejects.toThrow(AttemptConflictError)

    await expect(
      createJournalStore(
        makeFaultyKv(baseForSettle, () => ({
          status: 'ambiguous',
          message: 'settle ambiguous',
        })),
        ownership,
        'strict',
      ).settle(settleReq),
    ).rejects.toThrow(CheckpointWriteError)

    await expect(
      createJournalStore(
        makeFaultyKv(baseForSettle, () => {
          throw new Error('io error on settle')
        }),
        ownership,
        'strict',
      ).settle(settleReq),
    ).rejects.toThrow(CheckpointWriteError)

    // Prepare a confirmed terminal record to test clear fault mapping
    await seedStore.settle(settleReq)

    await expect(
      createJournalStore(
        makeFaultyKv(baseForSettle, () => ({ status: 'conflict' })),
        ownership,
        'strict',
      ).clear('s:settle', 'rev-s2'),
    ).rejects.toThrow(AttemptConflictError)

    await expect(
      createJournalStore(
        makeFaultyKv(baseForSettle, () => ({
          status: 'ambiguous',
          message: 'clear ambiguous',
        })),
        ownership,
        'strict',
      ).clear('s:settle', 'rev-s2'),
    ).rejects.toThrow(CheckpointWriteError)

    await expect(
      createJournalStore(
        makeFaultyKv(baseForSettle, () => {
          throw new Error('io error on clear')
        }),
        ownership,
        'strict',
      ).clear('s:settle', 'rev-s2'),
    ).rejects.toThrow(CheckpointWriteError)
  })

  it('AT3: surfaces CasKv entries with corruptReason as deterministic quarantined records with matching revision and blocks claim', async () => {
    const corruptEntry: CasKvEntry = {
      key: 'idb:corrupt:1',
      value: 'object',
      revision: 'indexeddb:non-string:object',
      corruptReason: 'IndexedDB journal value is not a string.',
    }
    const deletedKeys: { key: string; expectedRevision: string | null }[] = []
    const kv: CasKv = {
      async get(key): Promise<CasKvValue | null> {
        if (key === corruptEntry.key) {
          return {
            value: corruptEntry.value,
            revision: corruptEntry.revision,
            corruptReason: corruptEntry.corruptReason,
          }
        }
        return null
      },
      async list(prefix): Promise<readonly CasKvEntry[]> {
        return corruptEntry.key.startsWith(prefix) ? [corruptEntry] : []
      },
      async cas(key, expectedRevision, value): Promise<CasResult> {
        if (value === null && expectedRevision === corruptEntry.revision) {
          deletedKeys.push({ key, expectedRevision })
          return { status: 'committed', revision: null }
        }
        return { status: 'conflict' }
      },
    }

    const store = createJournalStore(kv, createInProcessDispatchOwnership(), 'strict')

    const read1 = await store.read('idb:corrupt:1')
    const read2 = await store.read('idb:corrupt:1')
    expect(read1).toEqual(read2)
    expect(read1?.status).toBe('quarantined')
    expect(read1?.quarantineReason).toBe('IndexedDB journal value is not a string.')
    expect(read1?.revision).toBe('indexeddb:non-string:object')
    expect(read1?.rawCorruptSnapshot).toBe('object')

    const listed = await store.list('idb:')
    expect(listed).toHaveLength(1)
    expect(listed[0]).toEqual(read1)

    await expect(
      store.claim({
        scopeKey: 'idb:corrupt:1',
        attemptId: 'att-new',
        nextRevision: 'rev-new',
        payload: {},
        stepIndex: 0,
        steps: [],
        nowMs: 1000,
      }),
    ).rejects.toThrow(AttemptConflictError)

    await expect(store.clear('idb:corrupt:1', 'indexeddb:non-string:object')).rejects.toThrow(
      AttemptConflictError,
    )

    await store.clear('idb:corrupt:1', 'indexeddb:non-string:object', { allowQuarantined: true })
    expect(deletedKeys).toEqual([
      { key: 'idb:corrupt:1', expectedRevision: 'indexeddb:non-string:object' },
    ])
  })

  it('AT4: JournalDataStore stores plain typed JSON via single atomic CasKv.cas calls without JournalRecord envelopes, surfaces corruption, and enforces ifMatch', async () => {
    const kv = createMemoryCasKv()
    const casCalls: {
      key: string
      expectedRevision: string | null
      value: string | null
      options: CasKvMutationOptions | undefined
    }[] = []
    const spyKv: CasKv = {
      get: (key) => kv.get(key),
      list: (prefix) => kv.list(prefix),
      cas: async (key, expectedRevision, value, options) => {
        casCalls.push({ key, expectedRevision, value, options })
        return kv.cas(key, expectedRevision, value, options)
      },
    }

    const data = createJournalDataStore(spyKv)
    expect(await data.getData('plan:missing')).toBeNull()

    const put1 = await data.putData('plan:order-1', { step: 1, items: ['A'] }, { ifMatch: null })
    expect(put1.key).toBe('plan:order-1')
    expect(put1.revision).toBeTypeOf('string')
    expect(casCalls).toHaveLength(1)
    expect(casCalls[0]?.expectedRevision).toBeNull()

    // Raw stored bytes must be direct JSON — NO JournalRecord envelope!
    const rawStored = kv.snapshotRaw('plan:order-1')?.value
    expect(rawStored).toBe('{"step":1,"items":["A"]}')
    const parsedRaw = JSON.parse(rawStored ?? 'null') as Record<string, unknown>
    expect('attemptId' in parsedRaw).toBe(false)
    expect('schemaVersion' in parsedRaw).toBe(false)
    expect('status' in parsedRaw).toBe(false)

    const fetched = await data.getData<{ step: number; items: string[] }>('plan:order-1')
    expect(fetched).toEqual({
      status: 'ok',
      key: 'plan:order-1',
      value: { step: 1, items: ['A'] },
      revision: put1.revision,
    })

    // Duplicate create with ifMatch: null or stale revision rejects with AttemptConflictError
    await expect(
      data.putData('plan:order-1', { step: 2, items: ['A'] }, { ifMatch: null }),
    ).rejects.toThrow(AttemptConflictError)
    await expect(
      data.putData('plan:order-1', { step: 2, items: ['A'] }, { ifMatch: 'stale-rev' }),
    ).rejects.toThrow(AttemptConflictError)

    // Matching ifMatch succeeds with single CAS call
    casCalls.length = 0
    const put2 = await data.putData(
      'plan:order-1',
      { step: 2, items: ['A', 'B'] },
      { ifMatch: put1.revision },
    )
    expect(casCalls).toHaveLength(1)
    expect(put2.revision).not.toBe(put1.revision)

    // Unconditional upsert works and advances revision
    const put3 = await data.putData('plan:order-2', { step: 9 })
    expect(put3.revision).toBeTypeOf('string')

    // Corrupt raw JSON surfaces as { status: 'corrupt', ... } in getData and listData
    const corruptRaw = kv.seedRaw('plan:corrupt', '{not-json')
    const corruptRead = await data.getData('plan:corrupt')
    expect(corruptRead).toEqual({
      status: 'corrupt',
      key: 'plan:corrupt',
      revision: corruptRaw.revision,
      reason: 'Persisted data record is not valid JSON.',
      raw: '{not-json',
    })

    const listed: readonly JournalDataEntry[] = await data.listData('plan:')
    expect(listed.map((entry) => [entry.key, entry.status])).toEqual([
      ['plan:corrupt', 'corrupt'],
      ['plan:order-1', 'ok'],
      ['plan:order-2', 'ok'],
    ])

    // Stale ifMatch delete rejects; matching ifMatch delete removes key; absent unconditional delete is a no-op
    await expect(data.deleteData('plan:order-1', { ifMatch: put1.revision })).rejects.toThrow(
      AttemptConflictError,
    )
    await data.deleteData('plan:order-1', { ifMatch: put2.revision })
    expect(await data.getData('plan:order-1')).toBeNull()
    await data.deleteData('plan:order-1')
    await data.deleteData('plan:order-2')
    expect(await data.getData('plan:order-2')).toBeNull()

    // Non-serializable payload fails closed with CheckpointWriteError
    await expect(data.putData('plan:bad', undefined)).rejects.toThrow(CheckpointWriteError)
  })

  it('AT5: JournalReader accepts every JournalStore without exposing mutation or ownership members', async () => {
    type ExactKeys<T> = keyof T
    type AssertEqual<A, B> =
      (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
    const readerKeysExact: AssertEqual<
      ExactKeys<JournalReader>,
      'durability' | 'read' | 'list'
    > = true
    expect(readerKeysExact).toBe(true)

    const readOnlySummary = async (reader: JournalReader, prefix: string) => ({
      durability: reader.durability,
      count: (await reader.list(prefix)).length,
      missing: await reader.read(`${prefix}:absent`),
    })

    const casStore = createJournalStore(
      createMemoryCasKv(),
      createInProcessDispatchOwnership(),
      'strict',
    )
    const memStore = createMemoryJournalStore()
    const faultyStore: JournalStore = createFaultyJournalStore(memStore, {})
    const tracingStore = createTracingJournalStore(memStore)

    for (const store of [casStore, memStore, faultyStore, tracingStore]) {
      const summary = await readOnlySummary(store, 'ro:')
      expect(summary).toEqual({ durability: 'strict', count: 0, missing: null })
    }
  })

  it('AT6: createMemoryJournalStore exposes store.data and createFaultyJournalStore / createTracingJournalStore forward data', async () => {
    const mem = createMemoryJournalStore()
    expect(mem.data).toBeDefined()
    const saved = await mem.data.putData('queue:1', { op: 'sync' })
    expect(await mem.data.getData('queue:1')).toEqual({
      status: 'ok',
      key: 'queue:1',
      value: { op: 'sync' },
      revision: saved.revision,
    })

    const faulty = createFaultyJournalStore(mem, {})
    const tracing = createTracingJournalStore(mem)
    expect(faulty.data).toBe(mem.data)
    expect(tracing.data).toBe(mem.data)
    expect(await faulty.data?.getData('queue:1')).toEqual({
      status: 'ok',
      key: 'queue:1',
      value: { op: 'sync' },
      revision: saved.revision,
    })
  })

  it('snapshots claim and settle requests synchronously so post-call mutation cannot redirect scopeKey', async () => {
    const store = createJournalStore(
      createMemoryCasKv(),
      createInProcessDispatchOwnership(),
      'strict',
    )
    const claimReq = {
      scopeKey: 'safe-scope',
      attemptId: 'att-1',
      nextRevision: 'rev-1',
      payload: { n: 1 },
      stepIndex: 0,
      steps: [],
      nowMs: 100,
    }
    const pendingClaim = store.claim(claimReq)
    claimReq.scopeKey = 'redirected-scope'
    const claimed = await pendingClaim
    expect(claimed.scopeKey).toBe('safe-scope')
    expect(await store.read('redirected-scope')).toBeNull()

    const settleReq = {
      scopeKey: 'safe-scope',
      attemptId: 'att-1',
      expectedRevision: 'rev-1',
      nextRevision: 'rev-2',
      status: 'confirmed' as const,
      nowMs: 101,
    }
    const pendingSettle = store.settle(settleReq)
    settleReq.scopeKey = 'redirected-scope'
    const settled = await pendingSettle
    expect(settled.scopeKey).toBe('safe-scope')
    expect(settled.status).toBe('confirmed')
  })

  it('isolates store.data under an internal d/ prefix so store.list excludes data rows and store.data.listData excludes journal claims', async () => {
    const casKv = createMemoryCasKv()
    const store = createJournalStore(casKv, createInProcessDispatchOwnership(), 'strict')

    const put = await store.data.putData('my-plan', { step: 1 })
    expect(put.key).toBe('my-plan')
    expect(await store.list('')).toEqual([])
    expect(await store.list('d/')).toEqual([])

    const claimed = await store.claim({
      scopeKey: 'op:claim-1',
      attemptId: 'att-iso-1',
      nextRevision: 'rev-iso-1',
      payload: { qty: 1 },
      stepIndex: 0,
      steps: [],
      nowMs: 1000,
    })
    expect((await store.list('')).map((r) => r.scopeKey)).toEqual([claimed.scopeKey])
    expect(await store.data.listData('')).toEqual([
      { status: 'ok', key: 'my-plan', value: { step: 1 }, revision: put.revision },
    ])
    expect(await store.data.getData('my-plan')).toEqual({
      status: 'ok',
      key: 'my-plan',
      value: { step: 1 },
      revision: put.revision,
    })

    await store.data.deleteData('my-plan', { ifMatch: put.revision })
    expect(await store.data.getData('my-plan')).toBeNull()
    expect(await store.read('op:claim-1')).toEqual(claimed)
  })

  it('rejects lossy JSON values in putData with CheckpointWriteError via survivesEncoding', async () => {
    const store = createJournalStore(
      createMemoryCasKv(),
      createInProcessDispatchOwnership(),
      'strict',
    )
    const lossyValues: readonly unknown[] = [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      new Date('2026-01-01T00:00:00.000Z'),
      new Map([['a', 1]]),
      new Set([1, 2]),
      [1, undefined],
      { fn: () => 1 },
      { sym: Symbol('nested') },
      Symbol('top'),
      () => 1,
    ]
    for (const value of lossyValues) {
      await expect(store.data.putData('bad', value)).rejects.toThrow(CheckpointWriteError)
    }
  })

  it('rejects journal claim, read, settle, and clear for scopeKeys starting with reserved d/ prefix', async () => {
    const store = createJournalStore(
      createMemoryCasKv(),
      createInProcessDispatchOwnership(),
      'strict',
    )
    await expect(store.read('d/my-plan')).rejects.toThrow(CheckpointWriteError)
    await expect(
      store.claim({
        scopeKey: 'd/my-plan',
        attemptId: 'att-bad',
        nextRevision: 'rev-bad',
        payload: {},
        stepIndex: 0,
        steps: [],
        nowMs: 1000,
      }),
    ).rejects.toThrow(CheckpointWriteError)
    await expect(
      store.settle({
        scopeKey: 'd/my-plan',
        attemptId: 'att-bad',
        expectedRevision: 'rev-bad',
        nextRevision: 'rev-bad-2',
        status: 'confirmed',
        nowMs: 1001,
      }),
    ).rejects.toThrow(CheckpointWriteError)
    await expect(store.clear('d/my-plan', 'rev-bad')).rejects.toThrow(CheckpointWriteError)
  })
})
