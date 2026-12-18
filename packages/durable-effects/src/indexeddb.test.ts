import { describe, expect, it } from 'vite-plus/test'

import {
  attestAttempt,
  isAttemptConflictError,
  isCheckpointWriteError,
  isDurabilityPolicyError,
  reconcileAttempt,
  runDurableEffect,
} from './index.ts'
import {
  createIndexedDbJournalStore,
  type IndexedDbDatabaseLike,
  type IndexedDbFactoryLike,
  type IndexedDbObjectStoreLike,
  type IndexedDbOpenRequestLike,
  type IndexedDbRequestLike,
  type IndexedDbTransactionLike,
  type IndexedDbTransactionOptionsLike,
  type WebLockManagerLike,
} from './indexeddb.ts'
import { runJournalStoreConformance } from './testing.ts'

interface FakeIdbHarness {
  readonly factory: IndexedDbFactoryLike
  readonly locks: WebLockManagerLike
  readonly records: Map<string, unknown>
  readonly transactionOptionsLog: (IndexedDbTransactionOptionsLike | undefined)[]
  failNextWriteWithQuota: boolean
}

function createFakeIdbHarness(
  effectiveDurability: 'strict' | 'relaxed' | 'default' | null = 'strict',
): FakeIdbHarness & { readonly forceReleaseLocks: () => void } {
  const stores = new Map<string, Map<string, unknown>>()
  const lockChains = new Map<string, Promise<unknown>>()
  const activeLocks = new Set<string>()
  const transactionOptionsLog: (IndexedDbTransactionOptionsLike | undefined)[] = []

  const harness: FakeIdbHarness & { readonly forceReleaseLocks: () => void } = {
    records: new Map<string, unknown>(),
    transactionOptionsLog,
    failNextWriteWithQuota: false,
    forceReleaseLocks: () => {
      activeLocks.clear()
      lockChains.clear()
    },
    locks: {
      async request<T>(
        name: string,
        options: {
          readonly mode?: 'exclusive' | 'shared' | undefined
          readonly ifAvailable?: boolean | undefined
        },
        callback: (lock: unknown) => Promise<T> | T,
      ): Promise<T> {
        if (options.ifAvailable === true && activeLocks.has(name)) {
          return await callback(null)
        }
        const prev = lockChains.get(name) ?? Promise.resolve()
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
        lockChains.set(name, settled)
        try {
          return await next
        } finally {
          if (lockChains.get(name) === settled) {
            lockChains.delete(name)
          }
        }
      },
    },
    factory: {
      open(_name: string, _version?: number): IndexedDbOpenRequestLike {
        const db: IndexedDbDatabaseLike = {
          objectStoreNames: {
            contains: (storeName) => stores.has(storeName),
          },
          createObjectStore(storeName: string): IndexedDbObjectStoreLike {
            if (!stores.has(storeName)) {
              stores.set(storeName, harness.records)
            }
            return createObjectStoreView(stores.get(storeName)!)
          },
          transaction(
            storeNames: string | readonly string[],
            mode: 'readonly' | 'readwrite' = 'readonly',
            options?: IndexedDbTransactionOptionsLike,
          ): IndexedDbTransactionLike {
            transactionOptionsLog.push(options)
            const targetName = Array.isArray(storeNames) ? storeNames[0] : storeNames
            const backing = stores.get(targetName) ?? harness.records
            let aborted = false
            const staged = new Map(backing)
            let pendingReadOps = 0
            const finishReadOp = () => {
              pendingReadOps -= 1
              if (mode === 'readonly' && !aborted && pendingReadOps === 0) {
                queueMicrotask(() => {
                  if (!aborted && pendingReadOps === 0) {
                    tx.oncomplete?.({})
                  }
                })
              }
            }

            const tx: IndexedDbTransactionLike = {
              ...(effectiveDurability === null ? {} : { durability: effectiveDurability }),
              oncomplete: null,
              onerror: null,
              onabort: null,
              abort() {
                aborted = true
                queueMicrotask(() => {
                  tx.onabort?.({})
                })
              },
              objectStore(): IndexedDbObjectStoreLike {
                return {
                  get(key: string): IndexedDbRequestLike<unknown> {
                    pendingReadOps += 1
                    const req: IndexedDbRequestLike<unknown> = {
                      result: staged.get(key),
                      onsuccess: null,
                      onerror: null,
                    }
                    queueMicrotask(() => {
                      req.onsuccess?.({})
                      finishReadOp()
                    })
                    return req
                  },
                  getAllKeys(): IndexedDbRequestLike<readonly unknown[]> {
                    pendingReadOps += 1
                    const req: IndexedDbRequestLike<readonly unknown[]> = {
                      result: Array.from(staged.keys()),
                      onsuccess: null,
                      onerror: null,
                    }
                    queueMicrotask(() => {
                      req.onsuccess?.({})
                      finishReadOp()
                    })
                    return req
                  },
                  put(value: unknown, key?: string): IndexedDbRequestLike<unknown> {
                    const req: IndexedDbRequestLike<unknown> = {
                      result: key,
                      onsuccess: null,
                      onerror: null,
                    }
                    if (harness.failNextWriteWithQuota) {
                      harness.failNextWriteWithQuota = false
                      aborted = true
                      const quotaError = Object.assign(new Error('QuotaExceededError'), {
                        name: 'QuotaExceededError',
                      })
                      queueMicrotask(() => {
                        ;(tx as { error?: unknown }).error = quotaError
                        tx.onabort?.({})
                      })
                      return req
                    }
                    if (key !== undefined) {
                      staged.set(key, value)
                    }
                    queueMicrotask(() => {
                      req.onsuccess?.({})
                      if (!aborted) {
                        backing.clear()
                        for (const [k, v] of staged.entries()) {
                          backing.set(k, v)
                        }
                        tx.oncomplete?.({})
                      }
                    })
                    return req
                  },
                  delete(key: string): IndexedDbRequestLike<unknown> {
                    const req: IndexedDbRequestLike<unknown> = {
                      result: undefined,
                      onsuccess: null,
                      onerror: null,
                    }
                    staged.delete(key)
                    queueMicrotask(() => {
                      req.onsuccess?.({})
                      if (!aborted) {
                        backing.clear()
                        for (const [k, v] of staged.entries()) {
                          backing.set(k, v)
                        }
                        tx.oncomplete?.({})
                      }
                    })
                    return req
                  },
                }
              },
            }
            return tx
          },
          close() {
            // no-op
          },
        }

        const openReq: IndexedDbOpenRequestLike = {
          result: db,
          onsuccess: null,
          onerror: null,
          onupgradeneeded: null,
          onblocked: null,
        }
        queueMicrotask(() => {
          openReq.onupgradeneeded?.({})
          openReq.onsuccess?.({})
        })
        return openReq
      },
    },
  }

  function createObjectStoreView(map: Map<string, unknown>): IndexedDbObjectStoreLike {
    return {
      get: (key) => ({ result: map.get(key), onsuccess: null, onerror: null }),
      put: (val, key) => {
        if (key !== undefined) {
          map.set(key, val)
        }
        return { result: key, onsuccess: null, onerror: null }
      },
      delete: (key) => {
        map.delete(key)
        return { result: undefined, onsuccess: null, onerror: null }
      },
    }
  }

  return harness
}

runJournalStoreConformance(
  'indexeddb (strict + Web Locks)',
  () => {
    const harness = createFakeIdbHarness()
    const store = createIndexedDbJournalStore({
      namespace: 'classic-page-receiving',
      indexedDB: harness.factory,
      locks: harness.locks,
    })
    return {
      store,
      seedCorruptRaw: (scopeKey, rawJson) => {
        harness.records.set(`classic-page-receiving::${scopeKey}`, rawJson)
      },
      cleanup: async () => {
        await store.close()
      },
    }
  },
  { describe, it },
)

describe('indexeddb origin-scoping, durability tier, and fault handling', () => {
  it('requires a non-empty origin-scoped namespace', () => {
    const harness = createFakeIdbHarness()
    expect(() =>
      createIndexedDbJournalStore({
        namespace: '   ',
        indexedDB: harness.factory,
        locks: harness.locks,
      }),
    ).toThrow()
  })

  it('isolates identical scopeKeys across different Classic Page namespaces on the same origin', async () => {
    const harness = createFakeIdbHarness()
    const receiving = createIndexedDbJournalStore({
      namespace: 'app-receiving',
      indexedDB: harness.factory,
      locks: harness.locks,
    })
    const cycleCount = createIndexedDbJournalStore({
      namespace: 'app-cycle-count',
      indexedDB: harness.factory,
      locks: harness.locks,
    })

    await runDurableEffect({
      store: receiving,
      scopeKey: 'batch:1',
      payload: { page: 'receiving' },
      dispatch: async () => ({ outcome: 'confirmed', output: 'R' }),
    })

    // Same scopeKey in another namespace must remain completely isolated
    expect(await cycleCount.read('batch:1')).toBeNull()
    expect((await receiving.read<{ page: string }>('batch:1'))?.payload.page).toBe('receiving')

    // Confirm strict transaction durability was passed to IndexedDB
    expect(harness.transactionOptionsLog.some((opt) => opt?.durability === 'strict')).toBe(true)
  })

  it('downgrades durability to best-effort when Web Locks or strictTransactions are missing', async () => {
    const harness = createFakeIdbHarness()
    const noLocksStore = createIndexedDbJournalStore({
      namespace: 'app-no-locks',
      indexedDB: harness.factory,
      locks: null,
    })
    expect(noLocksStore.durability).toBe('best-effort')

    await expect(
      runDurableEffect({
        store: noLocksStore,
        scopeKey: 's:1',
        payload: {},
        dispatch: async () => ({ outcome: 'confirmed', output: true }),
      }),
    ).rejects.toSatisfy(isDurabilityPolicyError)

    const relaxedStore = createIndexedDbJournalStore({
      namespace: 'app-relaxed',
      indexedDB: harness.factory,
      locks: harness.locks,
      strictTransactions: false,
    })
    expect(relaxedStore.durability).toBe('best-effort')
  })

  it('fails closed with CheckpointWriteError on quota abort and never invokes dispatch', async () => {
    const harness = createFakeIdbHarness()
    harness.failNextWriteWithQuota = true
    const store = createIndexedDbJournalStore({
      namespace: 'app-quota',
      indexedDB: harness.factory,
      locks: harness.locks,
    })
    let dispatched = false

    await expect(
      runDurableEffect({
        store,
        scopeKey: 'quota:1',
        payload: { big: true },
        dispatch: async () => {
          dispatched = true
          return { outcome: 'confirmed', output: true }
        },
      }),
    ).rejects.toSatisfy(isCheckpointWriteError)
    expect(dispatched).toBe(false)
  })

  it('enforces cross-handle active-dispatch ownership over shared Web Locks and releases on simulated tab crash', async () => {
    const harness = createFakeIdbHarness()
    const storeA = createIndexedDbJournalStore({
      namespace: 'shared-app',
      indexedDB: harness.factory,
      locks: harness.locks,
    })
    const storeB = createIndexedDbJournalStore({
      namespace: 'shared-app',
      indexedDB: harness.factory,
      locks: harness.locks,
    })

    let enteredDispatch = false
    const abandoned = runDurableEffect({
      store: storeA,
      scopeKey: 'cross:1',
      payload: { doc: 'SO-1' },
      dispatch: async () => {
        enteredDispatch = true
        return new Promise(() => {
          // Simulates an active tab dispatch that later crashes.
        })
      },
    })
    void abandoned
    for (let i = 0; i < 50 && !enteredDispatch; i += 1) {
      await new Promise((r) => setTimeout(r, 1))
    }
    expect(enteredDispatch).toBe(true)

    const liveRec = await storeB.read('cross:1')
    expect(liveRec?.status).toBe('pending')

    // Separate handle B observes active Web Lock ownership and MUST reject live reconcile & attest.
    await expect(
      reconcileAttempt({
        store: storeB,
        scopeKey: 'cross:1',
        attemptId: liveRec!.attemptId,
        expectedRevision: liveRec!.revision,
        reconciler: async () => ({ verdict: 'confirmed' }),
      }),
    ).rejects.toSatisfy(isAttemptConflictError)

    await expect(
      attestAttempt({
        store: storeB,
        token: {
          scopeKey: 'cross:1',
          attemptId: liveRec!.attemptId,
          revision: liveRec!.revision,
        },
        verdict: 'absent',
      }),
    ).rejects.toSatisfy(isAttemptConflictError)

    // Simulated tab A crash releases its Web Locks -> Handle B can now attest cleanly.
    harness.forceReleaseLocks()
    const recovered = await attestAttempt({
      store: storeB,
      token: {
        scopeKey: 'cross:1',
        attemptId: liveRec!.attemptId,
        revision: liveRec!.revision,
      },
      verdict: 'confirmed',
      message: 'Verified after tab crash',
    })
    expect(recovered.released).toBe(true)
    expect(await storeB.read('cross:1')).toBeNull()
  })
})

it.each(['relaxed', 'default', null] as const)(
  'refuses a strict write when effective durability is %s',
  async (effective) => {
    const harness = createFakeIdbHarness(effective)
    const store = createIndexedDbJournalStore({
      namespace: 'test',
      indexedDB: harness.factory,
      locks: harness.locks,
    })
    let calls = 0
    await expect(
      runDurableEffect({
        store,
        scopeKey: 'strict',
        payload: {},
        dispatch: async () => {
          calls += 1
          return { outcome: 'confirmed', output: true }
        },
      }),
    ).rejects.toSatisfy(isCheckpointWriteError)
    expect(calls).toBe(0)
    expect(await store.read('strict')).toBeNull()
  },
)
