import { describe, expect, it } from 'vite-plus/test'

import {
  AttemptConflictError,
  buildLegacyJournalRecord,
  createKeyValueJournalStore,
  isCheckpointWriteError,
  isDurabilityPolicyError,
  runDurableEffect,
  type KeyValueLockManagerLike,
  type KeyValueStorageLike,
} from './index.ts'
import { runJournalStoreConformance } from './testing.ts'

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
})
