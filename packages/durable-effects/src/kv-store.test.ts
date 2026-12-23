import { describe, expect, it, vi } from 'vite-plus/test'

import {
  AttemptConflictError,
  attestAttempt,
  createCasKeyValueJournalStore,
  createKeyValueCasKv,
  createKeyValueJournalStore,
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
import { runCasKvConformance, runJournalStoreConformance } from './testing.ts'

function createMapStorage(): {
  readonly data: Map<string, string>
  readonly storage: KeyValueStorageLike
  readonly minimal: KeyValueStorageLike
} {
  const data = new Map<string, string>()
  const minimal: KeyValueStorageLike = {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value)
    },
    removeItem: (key) => {
      data.delete(key)
    },
  }
  return { data, minimal, storage: { ...minimal, keys: () => Array.from(data.keys()) } }
}

const catalogKey = 'durable-effects.kv.__durable_effects_kv_keys__'

function claimRequest(scopeKey: string) {
  return {
    scopeKey,
    attemptId: 'a1',
    nextRevision: 'r1',
    payload: {},
    stepIndex: 0,
    steps: [],
    nowMs: 1,
  }
}

function createSharedLocks(): KeyValueLockManagerLike {
  const activeLocks = new Set<string>()
  const chains = new Map<string, Promise<unknown>>()
  return {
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
}

runCasKvConformance(
  'key-value CasKv (enumerable storage)',
  () => createKeyValueCasKv({ storage: createMapStorage().storage }),
  { describe, it },
)

runCasKvConformance(
  'key-value CasKv (non-enumerable minimal storage)',
  () => createKeyValueCasKv({ storage: createMapStorage().minimal }),
  { describe, it },
)

runCasKvConformance(
  'key-value CasKv (async storage)',
  () => {
    const { data } = createMapStorage()
    const asyncStorage: KeyValueStorageLike = {
      async getItem(key) {
        await Promise.resolve()
        return data.get(key) ?? null
      },
      async setItem(key, value) {
        await Promise.resolve()
        data.set(key, value)
      },
      async removeItem(key) {
        await Promise.resolve()
        data.delete(key)
      },
      async keys() {
        await Promise.resolve()
        return Array.from(data.keys())
      },
    }
    return createKeyValueCasKv({ storage: asyncStorage })
  },
  { describe, it },
)

describe('createKeyValueCasKv', () => {
  it('serializes late-arriving cas callers after await in getItem and setItem without bypassing the mutex', async () => {
    for (const pauseAt of ['getItem', 'setItem'] as const) {
      const backing = new Map<string, string>()
      let holdNext = false
      let inFlightOps = 0
      let maxConcurrentOps = 0
      let entered!: () => void
      const enteredPromise = new Promise<void>((resolve) => {
        entered = resolve
      })
      let release!: () => void
      const releasePromise = new Promise<void>((resolve) => {
        release = resolve
      })

      const asyncStorage: KeyValueStorageLike = {
        async getItem(key) {
          inFlightOps += 1
          maxConcurrentOps = Math.max(maxConcurrentOps, inFlightOps)
          try {
            if (pauseAt === 'getItem' && holdNext) {
              holdNext = false
              entered()
              await releasePromise
            }
            return backing.get(key) ?? null
          } finally {
            inFlightOps -= 1
          }
        },
        async setItem(key, value) {
          inFlightOps += 1
          maxConcurrentOps = Math.max(maxConcurrentOps, inFlightOps)
          try {
            if (pauseAt === 'setItem' && holdNext) {
              holdNext = false
              entered()
              await releasePromise
            }
            backing.set(key, value)
          } finally {
            inFlightOps -= 1
          }
        },
        async removeItem(key) {
          backing.delete(key)
        },
        keys: () => Array.from(backing.keys()),
      }

      const kv = createKeyValueCasKv({ storage: asyncStorage })
      const key = `race:${pauseAt}`
      const init = await kv.cas(key, null, 'v0')
      expect(init.status).toBe('committed')
      if (init.status !== 'committed' || init.revision === null) {
        throw new Error('Expected initial commit')
      }
      const rev0 = init.revision

      holdNext = true
      const casA = kv.cas(key, rev0, 'A')
      await enteredPromise
      // Caller B arrives AFTER caller A has already entered getItem/setItem and holds the lock.
      const casB = kv.cas(key, rev0, 'B')
      await Promise.resolve()
      await Promise.resolve()
      release()

      const [resA, resB] = await Promise.all([casA, casB])
      expect(maxConcurrentOps).toBe(1)
      expect([resA.status, resB.status].sort()).toEqual(['committed', 'conflict'])
      expect(resA.status).toBe('committed')
      expect(resB).toEqual({ status: 'conflict' })
      expect((await kv.get(key))?.value).toBe('A')
    }
  })

  it('enumerates Web Storage length+key() backends natively without writing a fallback catalog', async () => {
    const { data, minimal } = createMapStorage()
    const webStorage: KeyValueStorageLike = {
      ...minimal,
      get length() {
        return data.size
      },
      key: (index) => Array.from(data.keys())[index] ?? null,
    }
    const kv = createKeyValueCasKv({ storage: webStorage })
    const resB = await kv.cas('ws:b', null, 'val-b')
    const resA = await kv.cas('ws:a', null, 'val-a')
    expect(resB.status).toBe('committed')
    expect(resA.status).toBe('committed')
    expect(data.has(catalogKey)).toBe(false)
    expect((await kv.list('ws:')).map((entry) => entry.key)).toEqual(['ws:a', 'ws:b'])
  })

  it('persists store-assigned monotonic/nonce revisions across separate instances and preserves direct raw-string seeds', async () => {
    const { data, storage } = createMapStorage()
    const kvA = createKeyValueCasKv({ storage })
    const kvB = createKeyValueCasKv({ storage })

    const first = await kvA.cas('aba:kv', null, 'same')
    expect(first.status).toBe('committed')
    if (first.status !== 'committed' || first.revision === null) {
      throw new Error('Expected first commit')
    }
    expect(await kvA.cas('aba:kv', first.revision, null)).toEqual({
      status: 'committed',
      revision: null,
    })
    const second = await kvB.cas('aba:kv', null, 'same')
    expect(second.status).toBe('committed')
    if (second.status !== 'committed' || second.revision === null) {
      throw new Error('Expected second commit')
    }
    expect(second.revision).not.toBe(first.revision)
    expect(await kvA.cas('aba:kv', first.revision, 'stale')).toEqual({ status: 'conflict' })

    // Direct raw-string test seed remains readable and CAS-replaceable.
    data.set('raw:seed', '{raw-payload')
    const seeded = await kvB.get('raw:seed')
    expect(seeded?.value).toBe('{raw-payload')
    expect(seeded?.revision).toBeTypeOf('string')
  })
})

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
  it.each([true, false])(
    'rejects the catalog scope before writing (enumerable = %s)',
    async (enumerable) => {
      const { storage, minimal, data } = createMapStorage()
      const kv = createKeyValueJournalStore({ storage: enumerable ? storage : minimal })
      await expect(kv.claim(claimRequest(catalogKey))).rejects.toSatisfy(isCheckpointWriteError)
      expect(data.size).toBe(0)
    },
    500,
  )

  it('keeps a queued claim from being redirected to the catalog', async () => {
    const { data, storage } = createMapStorage()
    const kv = createKeyValueJournalStore({ storage })
    const request = claimRequest('scope')
    const pending = kv.claim(request)
    request.scopeKey = catalogKey
    expect((await pending).scopeKey).toBe('scope')
    expect(data.has(catalogKey)).toBe(false)
  })

  it('claims against the backend selected for the mutex', async () => {
    const first = createMapStorage()
    const second = createMapStorage()
    let selected = first.storage
    const switching = createKeyValueJournalStore({ storage: () => selected })
    const pending = switching.claim(claimRequest('scope'))
    selected = second.storage
    const stable = createKeyValueJournalStore({ storage: second.storage })
    await Promise.all([pending, stable.claim(claimRequest('scope'))])
    expect(first.data.has('scope')).toBe(true)
    expect(second.data.has('scope')).toBe(true)
  })

  it.each(['read', 'list'] as const)('reports storage loss during %s', async (operation) => {
    let storage: KeyValueStorageLike | undefined = createMapStorage().storage
    const kv = createKeyValueJournalStore({ storage: () => storage })
    await kv.claim(claimRequest('scope'))
    storage = undefined
    await expect(kv[operation]('scope')).rejects.toSatisfy(isCheckpointWriteError)
  })

  it.each(['{', '', 'null', '["scope",1]'])(
    'preserves malformed catalog %j on claim',
    async (raw) => {
      const { data, minimal } = createMapStorage()
      data.set(catalogKey, raw)
      const kv = createKeyValueJournalStore({ storage: minimal })
      await expect(kv.claim(claimRequest('scope'))).rejects.toSatisfy(isCheckpointWriteError)
      expect(data.get(catalogKey)).toBe(raw)
      expect(data.has('scope')).toBe(false)
      await expect(kv.list()).rejects.toSatisfy(isCheckpointWriteError)
    },
  )

  it('discovers a legacy unindexed row by native enumeration', async () => {
    const { data, storage } = createMapStorage()
    const native = createKeyValueJournalStore({ storage })
    const row = await native.claim(claimRequest('orphan'))
    data.set(catalogKey, '[]')
    expect(await native.list()).toEqual([row])
  })

  it.each([catalogKey, 'scope'])(
    'preserves discovery after a failed write to %s',
    async (failedKey) => {
      const { data, minimal } = createMapStorage()
      const reopened = createKeyValueJournalStore({ storage: minimal })
      const existing = await reopened.claim(claimRequest('existing'))
      const failing = createKeyValueJournalStore({
        storage: {
          ...minimal,
          setItem(key, value) {
            if (key === failedKey) {
              throw new Error('Interrupted claim')
            }
            return minimal.setItem(key, value)
          },
        },
      })
      await expect(failing.claim(claimRequest('scope'))).rejects.toSatisfy(isCheckpointWriteError)
      expect(await reopened.read('scope')).toBeNull()
      expect(await reopened.list()).toEqual([existing])
      expect(JSON.parse(data.get(catalogKey)!)).toEqual(
        failedKey === catalogKey ? ['existing'] : ['existing', 'scope'],
      )
    },
  )

  it('preserves both catalog entries across wrappers sharing a lock manager', async () => {
    const { data, minimal } = createMapStorage()
    const locks = createSharedLocks()
    const claim = (scope: string) =>
      createKeyValueJournalStore({ storage: { ...minimal }, locks }).claim(claimRequest(scope))
    await Promise.all([claim('a'), claim('b')])
    expect(JSON.parse(data.get(catalogKey)!)).toEqual(['a', 'b'])
  })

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

  it('shares a per-storage KeyedMutex across distinct store handles and forwards lock names', async () => {
    const { data, storage } = createMapStorage()
    let readCount = 0
    const slowStorage: KeyValueStorageLike = {
      async getItem(key) {
        if (key === 'kv:race') {
          readCount += 1
        }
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
    // Winner reads once in get() and re-reads directly from storage inside cas(); loser reads once and conflicts.
    expect(readCount).toBe(3)
    expect(acquiredLocks).toEqual(['test.claim.kv:race', 'test.claim.kv:race'])
  })

  it('fails closed with CheckpointWriteError when storage is unavailable or throws on read/write/clear', async () => {
    const unavailable = createKeyValueJournalStore({ storage: () => undefined })
    await expect(unavailable.read('kv:scope')).rejects.toSatisfy(isCheckpointWriteError)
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

  it('enforces cross-handle active-dispatch ownership via shared LockManager across distinct storage wrappers', async () => {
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

    const sharedLocks = createSharedLocks()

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
    await vi.waitFor(() => expect(entered).toBe(true))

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
  })

  it('supports list(prefix) on minimal getItem/setItem/removeItem storage via fallback key index', async () => {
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

  it('delegates store.data operations through createJournalStore over KeyValueCasKv', async () => {
    const { minimal } = createMapStorage()
    const store = createKeyValueJournalStore({ storage: minimal })
    expect(store.data).toBeDefined()
    const put = await store.data!.putData('kv:data:1', { count: 7 }, { ifMatch: null })
    expect(await store.data!.getData('kv:data:1')).toEqual({
      status: 'ok',
      key: 'kv:data:1',
      value: { count: 7 },
      revision: put.revision,
    })
    expect(await store.data!.listData('kv:data:')).toHaveLength(1)
    await store.data!.deleteData('kv:data:1', { ifMatch: put.revision })
    expect(await store.data!.getData('kv:data:1')).toBeNull()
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

  it('surfaces lost/thrown CAS responses as CheckpointWriteError and delegates store.data without read locks', async () => {
    const { storage } = createInMemoryCasStorage()
    const lockCalls: string[] = []
    const locks: KeyValueLockManagerLike = {
      async request(name, _opts, callback) {
        lockCalls.push(name)
        return await callback({
          name,
          lockName: name,
          ownerId: 'sess-1::n1',
          fenceToken: 'ft-cas-2',
        })
      },
    }
    const store = createCasKeyValueJournalStore({
      storage,
      locks,
      lockPrefix: 'cas.data.',
      durability: 'strict',
    })
    expect(store.data).toBeDefined()
    expect(await store.data!.getData('d:missing')).toBeNull()
    expect(await store.data!.listData('d:')).toEqual([])
    expect(lockCalls).toEqual([])

    const saved = await store.data!.putData('d:1', { qty: 5 }, { ifMatch: null })
    expect(await store.data!.getData('d:1')).toEqual({
      status: 'ok',
      key: 'd:1',
      value: { qty: 5 },
      revision: saved.revision,
    })

    const lostCause = new Error('gateway socket closed mid-cas')
    const lostStorage: CasKeyValueStorageLike = {
      get: (key) => storage.get(key),
      list: (prefix) => storage.list(prefix),
      async cas() {
        throw lostCause
      },
    }
    const lostStore = createCasKeyValueJournalStore({ storage: lostStorage, durability: 'strict' })
    let caughtErr: unknown
    try {
      await lostStore.claim({
        scopeKey: 'cas:lost',
        attemptId: 'att-lost',
        nextRevision: 'rev-lost',
        payload: { x: 2 },
        stepIndex: 0,
        steps: [],
        nowMs: 2000,
      })
    } catch (caught: unknown) {
      caughtErr = caught
    }
    expect(isCheckpointWriteError(caughtErr)).toBe(true)
    expect(isAttemptConflictError(caughtErr)).toBe(false)
    expect((caughtErr as Error).cause).toBe(lostCause)
  })

  it('fails closed with CheckpointWriteError when a strict CAS store lock resolver loses its lock manager', async () => {
    const { storage } = createInMemoryCasStorage()
    let available = false
    const locks: KeyValueLockManagerLike = {
      request: async (name, _opts, callback) => await callback({ name }),
    }
    const store = createCasKeyValueJournalStore({
      storage,
      locks: () => (available ? locks : undefined),
      lockPrefix: 'cas.strict-locks.',
      durability: 'strict',
    })
    await expect(
      store.claim({
        scopeKey: 'cas:no-locks',
        attemptId: 'att-1',
        nextRevision: 'rev-1',
        payload: { x: 1 },
        stepIndex: 0,
        steps: [],
        nowMs: 1000,
      }),
    ).rejects.toSatisfy(isCheckpointWriteError)
    expect(await storage.get('cas:no-locks')).toBeNull()

    available = true
    const claimed = await store.claim({
      scopeKey: 'cas:no-locks',
      attemptId: 'att-1',
      nextRevision: 'rev-1',
      payload: { x: 1 },
      stepIndex: 0,
      steps: [],
      nowMs: 1000,
    })
    expect(claimed.status).toBe('pending')
  })
})
