import { describe, expect, it } from 'vite-plus/test'

import {
  AttemptConflictError,
  attestAttempt,
  buildLegacyJournalRecord,
  createCasKeyValueJournalStore,
  createKeyValueJournalStore,
  createLayeredJournalStore,
  isAttemptConflictError,
  isCheckpointWriteError,
  isDurabilityPolicyError,
  reconcileAttempt,
  runDurableEffect,
  type CasKeyValueEntry,
  type CasKeyValueStorageLike,
  type KeyValueLockManagerLike,
  type KeyValueStorageLike,
} from './index.ts'
import { createMemoryJournalStore, runJournalStoreConformance } from './testing.ts'

function createMapStorage(): {
  readonly data: Map<string, string>
  readonly storage: KeyValueStorageLike
} {
  const data = new Map<string, string>()
  const storage: KeyValueStorageLike = {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value)
    },
    removeItem: (key) => {
      data.delete(key)
    },
    keys: () => Array.from(data.keys()),
  }
  return { data, storage }
}

runJournalStoreConformance(
  'key-value journal store (best-effort tier)',
  () => {
    const { data, storage } = createMapStorage()
    const store = createKeyValueJournalStore({ storage })
    return {
      store,
      seedCorruptRaw: (scopeKey, rawJson) => {
        data.set(scopeKey, rawJson)
      },
    }
  },
  { describe, it },
)

describe('createKeyValueJournalStore', () => {
  it('reports best-effort durability, refuses mutations without opt-in, and rejects clear on missing records', async () => {
    const { storage } = createMapStorage()
    const store = createKeyValueJournalStore({ storage })

    expect(store.durability).toBe('best-effort')
    await expect(
      runDurableEffect({
        store,
        scopeKey: 'kv:order-1',
        payload: { id: '1' },
        dispatch: async () => ({ outcome: 'confirmed', output: true }),
      }),
    ).rejects.toSatisfy(isDurabilityPolicyError)

    await expect(store.clear('kv:missing', 'rev-1')).rejects.toBeInstanceOf(AttemptConflictError)
  })

  it('upgrades recognized legacy payloads via legacyDecode and quarantines unrecognized corrupt JSON', async () => {
    const { data, storage } = createMapStorage()
    data.set('kv:legacy', JSON.stringify({ legacyStatus: 'in-flight', ts: 1234, body: 'v0' }))
    data.set('kv:corrupt', '{not-json')

    const store = createKeyValueJournalStore({
      storage,
      legacyDecode: (scopeKey, rawJson) => {
        try {
          const parsed: unknown = JSON.parse(rawJson)
          if (
            typeof parsed === 'object' &&
            parsed !== null &&
            (parsed as { legacyStatus?: unknown }).legacyStatus === 'in-flight'
          ) {
            const p = parsed as { ts: number; body: string }
            return buildLegacyJournalRecord({
              scopeKey,
              attemptId: `legacy-${p.ts}`,
              revision: `legacy-${p.ts}`,
              status: 'pending',
              payload: { body: p.body },
              message: 'Legacy in-flight',
              createdAtMs: p.ts,
              updatedAtMs: p.ts,
            })
          }
        } catch {
          return null
        }
        return null
      },
    })

    const upgraded = await store.read<{ body: string }>('kv:legacy')
    expect(upgraded?.status).toBe('pending')
    expect(upgraded?.attemptId).toBe('legacy-1234')
    expect(upgraded?.payload).toEqual({ body: 'v0' })

    // Blocking legacy record prevents a new claim on the same scope.
    await expect(
      store.claim({
        scopeKey: 'kv:legacy',
        attemptId: 'att-new',
        nextRevision: 'rev-new',
        stepIndex: 0,
        steps: [],
        payload: { body: 'v1' },
        nowMs: 2000,
      }),
    ).rejects.toMatchObject({
      code: 'ATTEMPT_CONFLICT',
      existingAttemptId: 'legacy-1234',
      existingStatus: 'pending',
    })

    // Corrupt record still fails closed to quarantined.
    const corrupt = await store.read('kv:corrupt')
    expect(corrupt?.status).toBe('quarantined')
  })

  it('shares a per-storage KeyedMutex across distinct store handles and forwards lock names', async () => {
    const { data, storage } = createMapStorage()
    let readCount = 0
    const slowStorage: KeyValueStorageLike = {
      async getItem(key) {
        readCount += 1
        await new Promise((resolve) => setTimeout(resolve, 10))
        return data.get(key) ?? null
      },
      setItem: (key, value) => storage.setItem(key, value),
      removeItem: (key) => storage.removeItem(key),
      keys: () => Array.from(data.keys()),
    }

    const acquiredLocks: string[] = []
    const locks: KeyValueLockManagerLike = {
      async request(name, _options, callback) {
        acquiredLocks.push(name)
        return callback({ name })
      },
    }

    // Two distinct store handles pointing at the exact same storage instance MUST serialize.
    const storeA = createKeyValueJournalStore({
      storage: slowStorage,
      locks,
      lockPrefix: 'test.claim.',
    })
    const storeB = createKeyValueJournalStore({
      storage: slowStorage,
      locks,
      lockPrefix: 'test.claim.',
    })

    const [a, b] = await Promise.allSettled([
      storeA.claim({
        scopeKey: 'kv:race',
        attemptId: 'att-a',
        nextRevision: 'rev-a',
        stepIndex: 0,
        steps: [],
        payload: { who: 'a' },
        nowMs: 100,
      }),
      storeB.claim({
        scopeKey: 'kv:race',
        attemptId: 'att-b',
        nextRevision: 'rev-b',
        stepIndex: 0,
        steps: [],
        payload: { who: 'b' },
        nowMs: 101,
      }),
    ])

    expect(a.status).toBe('fulfilled')
    expect(b.status).toBe('rejected')
    expect((b as PromiseRejectedResult).reason).toBeInstanceOf(AttemptConflictError)
    expect(readCount).toBe(2)
    expect(acquiredLocks).toEqual(['test.claim.kv:race', 'test.claim.kv:race'])
  })

  it('fails closed with CheckpointWriteError when storage is unavailable or throws on read/write/clear', async () => {
    const unavailable = createKeyValueJournalStore({ storage: () => undefined })
    expect(await unavailable.read('kv:scope')).toBeNull()
    await expect(
      unavailable.claim({
        scopeKey: 'kv:scope',
        attemptId: 'a1',
        nextRevision: 'r1',
        stepIndex: 0,
        steps: [],
        payload: {},
        nowMs: 1,
      }),
    ).rejects.toSatisfy(isCheckpointWriteError)
    await expect(unavailable.clear('kv:scope', 'r1')).rejects.toSatisfy(isCheckpointWriteError)

    const throwing: KeyValueStorageLike = {
      getItem: () => {
        throw new Error('storage offline')
      },
      setItem: () => {
        throw new Error('quota exceeded')
      },
      removeItem: () => {
        throw new Error('delete failed')
      },
    }
    const failingStore = createKeyValueJournalStore({ storage: throwing })
    await expect(failingStore.read('kv:scope')).rejects.toSatisfy(isCheckpointWriteError)
  })

  it('enforces cross-handle active-dispatch ownership via shared LockManager across distinct storage wrappers and layered stores', async () => {
    const sharedData = new Map<string, string>()
    const makeStorageView = (): KeyValueStorageLike => ({
      getItem: (key) => sharedData.get(key) ?? null,
      setItem: (key, value) => {
        sharedData.set(key, value)
      },
      removeItem: (key) => {
        sharedData.delete(key)
      },
    })

    const activeLocks = new Set<string>()
    const chains = new Map<string, Promise<unknown>>()
    const sharedLocks: KeyValueLockManagerLike = {
      async request(name, options, callback) {
        if (options.ifAvailable === true && activeLocks.has(name)) {
          return await callback(null)
        }
        const prev = chains.get(name) ?? Promise.resolve()
        const next = prev.then(async () => {
          activeLocks.add(name)
          try {
            return await callback({ name })
          } finally {
            activeLocks.delete(name)
          }
        })
        const settled = next.then(
          () => undefined,
          () => undefined,
        )
        chains.set(name, settled)
        try {
          return await next
        } finally {
          if (chains.get(name) === settled) {
            chains.delete(name)
          }
        }
      },
    }

    // Two completely separate KV store handles + separate storage wrappers sharing only backing data & LockManager.
    const storeA = createKeyValueJournalStore({
      storage: makeStorageView(),
      locks: sharedLocks,
      lockPrefix: 'shared.kv.',
    })
    const storeB = createKeyValueJournalStore({
      storage: makeStorageView(),
      locks: sharedLocks,
      lockPrefix: 'shared.kv.',
    })

    let releaseDispatch!: () => void
    let entered = false
    const gate = new Promise<void>((resolve) => {
      releaseDispatch = resolve
    })
    const liveRun = runDurableEffect({
      store: storeA,
      scopeKey: 'kv:cross-lock',
      payload: { id: 1 },
      allowBestEffortMutations: true,
      dispatch: async () => {
        entered = true
        await gate
        return { outcome: 'uncertain', message: 'Timeout' }
      },
    })
    for (let i = 0; i < 30 && !entered; i += 1) {
      await Promise.resolve()
    }
    expect(entered).toBe(true)

    const liveRec = await storeB.read('kv:cross-lock')
    expect(liveRec?.status).toBe('pending')

    // Handle B sees active ownership via sharedLocks and rejects both reconcileAttempt and attestAttempt.
    await expect(
      reconcileAttempt({
        store: storeB,
        scopeKey: 'kv:cross-lock',
        attemptId: liveRec!.attemptId,
        expectedRevision: liveRec!.revision,
        allowBestEffortMutations: true,
        reconciler: async () => ({ verdict: 'confirmed' }),
      }),
    ).rejects.toSatisfy(isAttemptConflictError)

    await expect(
      attestAttempt({
        store: storeB,
        token: {
          scopeKey: 'kv:cross-lock',
          attemptId: liveRec!.attemptId,
          revision: liveRec!.revision,
        },
        verdict: 'absent',
        allowBestEffortMutations: true,
      }),
    ).rejects.toSatisfy(isAttemptConflictError)

    releaseDispatch()
    const settled = await liveRun
    expect(settled.outcome).toBe('uncertain')

    // Layered store delegates primary.ownership cleanly.
    const primary = createMemoryJournalStore()
    const layered = createLayeredJournalStore(primary, storeB)
    expect(layered.ownership).toBe(primary.ownership)
  })

  it('supports list(prefix) on minimal getItem/setItem/removeItem storage via fallback key index and merges layered stores', async () => {
    const data = new Map<string, string>()
    const minimalStorage: KeyValueStorageLike = {
      getItem: (key) => data.get(key) ?? null,
      setItem: (key, value) => {
        data.set(key, value)
      },
      removeItem: (key) => {
        data.delete(key)
      },
    }
    const kv = createKeyValueJournalStore({ storage: minimalStorage })
    const res1 = await runDurableEffect({
      store: kv,
      scopeKey: 'idx:b',
      payload: { n: 2 },
      allowBestEffortMutations: true,
      terminal: 'retain',
      dispatch: async () => ({ outcome: 'confirmed', output: 'b' }),
    })
    await runDurableEffect({
      store: kv,
      scopeKey: 'idx:a',
      payload: { n: 1 },
      allowBestEffortMutations: true,
      dispatch: async () => ({ outcome: 'uncertain', message: 'wait' }),
    })
    await runDurableEffect({
      store: kv,
      scopeKey: 'other:c',
      payload: { n: 3 },
      allowBestEffortMutations: true,
      terminal: 'retain',
      dispatch: async () => ({ outcome: 'confirmed', output: 'c' }),
    })

    const listed = await kv.list('idx:')
    expect(listed.map((r) => r.scopeKey)).toEqual(['idx:a', 'idx:b'])

    // Layered store merges primary + legacy, letting primary win on duplicate keys.
    const primary = createMemoryJournalStore()
    await runDurableEffect({
      store: primary,
      scopeKey: 'idx:b',
      payload: { n: 20 },
      terminal: 'retain',
      dispatch: async () => ({ outcome: 'confirmed', output: 'primary-b' }),
    })
    await runDurableEffect({
      store: primary,
      scopeKey: 'idx:c',
      payload: { n: 30 },
      terminal: 'retain',
      dispatch: async () => ({ outcome: 'confirmed', output: 'primary-c' }),
    })
    const layered = createLayeredJournalStore(primary, kv)
    const merged = await layered.list('idx:')
    expect(merged.map((r) => r.scopeKey)).toEqual(['idx:a', 'idx:b', 'idx:c'])
    expect(merged[1]?.output).toBe('primary-b')

    await kv.clear('idx:b', res1.record.revision)
    expect((await kv.list('idx:')).map((r) => r.scopeKey)).toEqual(['idx:a'])
  })

  it('fails closed on blocking lock denial (locks.request passing null) for both kv-store and ownership.hold', async () => {
    const data = new Map<string, string>()
    const denyingLocks = {
      async request<T>(
        _name: string,
        _opts: { readonly ifAvailable?: boolean | undefined },
        callback: (lock: unknown) => T | Promise<T>,
      ): Promise<T> {
        return await callback(null)
      },
    }
    const kv = createKeyValueJournalStore({
      storage: {
        getItem: (k) => data.get(k) ?? null,
        setItem: (k, v) => {
          data.set(k, v)
        },
        removeItem: (k) => {
          data.delete(k)
        },
        keys: () => Array.from(data.keys()),
      },
      locks: denyingLocks,
    })
    let dispatched = false
    await expect(
      runDurableEffect({
        store: kv,
        scopeKey: 'deny:1',
        payload: { x: 1 },
        allowBestEffortMutations: true,
        dispatch: async () => {
          dispatched = true
          return { outcome: 'confirmed', output: 'ok' }
        },
      }),
    ).rejects.toThrow(/denied/i)
    expect(dispatched).toBe(false)
    expect(data.size).toBe(0)
  })
})

function createInMemoryCasStorage(): {
  readonly rows: Map<string, CasKeyValueEntry>
  readonly storage: CasKeyValueStorageLike
} {
  const rows = new Map<string, CasKeyValueEntry>()
  const storage: CasKeyValueStorageLike = {
    async get(key) {
      return rows.get(key) ?? null
    },
    async list(prefix) {
      return Array.from(rows.values()).filter((entry) => entry.key.startsWith(prefix))
    },
    async cas(key, expectedRevision, value, options) {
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
        rows.set(key, {
          key,
          value,
          revision: options?.nextRevision ?? `cas-${Date.now()}`,
        })
      }
      return true
    },
  }
  return { rows, storage }
}

runJournalStoreConformance(
  'server-side CAS key-value journal store (strict tier)',
  () => {
    const { rows, storage } = createInMemoryCasStorage()
    const store = createCasKeyValueJournalStore({ storage, durability: 'strict' })
    return {
      store,
      seedCorruptRaw: (scopeKey, rawJson) => {
        rows.set(scopeKey, { key: scopeKey, value: rawJson, revision: 'corrupt-rev' })
      },
    }
  },
  { describe, it },
)

describe('createCasKeyValueJournalStore', () => {
  it('runs read() and list() directly without acquiring locks and surfaces server-side CAS conflicts as AttemptConflictError', async () => {
    const { rows, storage } = createInMemoryCasStorage()
    const lockCalls: string[] = []
    const locks: KeyValueLockManagerLike = {
      async request(name, _opts, callback) {
        lockCalls.push(name)
        return await callback({
          name,
          lockName: name,
          ownerId: 'sess-1::n1',
          fenceToken: 'ft-cas-1',
        })
      },
    }
    const store = createCasKeyValueJournalStore({
      storage,
      locks,
      lockPrefix: 'cas.test.',
      durability: 'strict',
    })

    expect(store.durability).toBe('strict')
    expect(await store.read('cas:a')).toBeNull()
    expect(await store.list('cas:')).toEqual([])
    expect(lockCalls).toEqual([])

    // Concurrent external write between get and cas triggers AttemptConflictError fail-closed.
    const racingStorage: CasKeyValueStorageLike = {
      get: (key) => storage.get(key),
      list: (prefix) => storage.list(prefix),
      async cas(key, expectedRevision, value, options) {
        // Inject a competing row revision before CAS executes.
        rows.set(key, { key, value: '{"schemaVersion":1}', revision: 'r-other' })
        return storage.cas(key, expectedRevision, value, options)
      },
    }
    const racingStore = createCasKeyValueJournalStore({
      storage: racingStorage,
      locks,
      durability: 'strict',
    })
    await expect(
      racingStore.claim({
        scopeKey: 'cas:race',
        attemptId: 'att-1',
        nextRevision: 'rev-1',
        payload: { x: 1 },
        stepIndex: 0,
        steps: [],
        nowMs: 1000,
      }),
    ).rejects.toSatisfy(isAttemptConflictError)
  })
})
