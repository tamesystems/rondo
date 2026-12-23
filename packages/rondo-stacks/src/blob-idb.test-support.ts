import type {
  IndexedDbDatabaseLike,
  IndexedDbFactoryLike,
  IndexedDbObjectStoreLike,
  IndexedDbOpenRequestLike,
  IndexedDbRequestLike,
  IndexedDbTransactionLike,
  IndexedDbTransactionOptionsLike,
} from '@tamesystems/durable-effects/indexeddb'

// In-memory IndexedDB for blob store tests. Like the real one it runs transactions one at a time,
// stores structured clones, applies writes only at commit and discards them on abort.

export type FakeBlobIdbFault = 'open' | 'transaction' | 'commit' | 'durability'

export interface FakeBlobIdb {
  readonly factory: IndexedDbFactoryLike
  readonly records: Map<string, unknown>
  readonly writeOptions: (IndexedDbTransactionOptionsLike | undefined)[]
  fault: FakeBlobIdbFault | null
}

export function createFakeBlobIdb(): FakeBlobIdb {
  const records = new Map<string, unknown>()
  const writeOptions: (IndexedDbTransactionOptionsLike | undefined)[] = []
  const storeNames = new Set<string>()
  let tail: Promise<void> = Promise.resolve()

  const transaction: IndexedDbDatabaseLike['transaction'] = (_names, mode, options) => {
    if (idb.fault === 'transaction') {
      throw new Error('InvalidStateError')
    }
    if (mode === 'readwrite') {
      writeOptions.push(options)
    }
    const requests: (() => void)[] = []
    const writes: (() => void)[] = []
    let aborted = false
    const request = (run: () => unknown): IndexedDbRequestLike<unknown> => {
      const req = {
        result: undefined as unknown,
        onsuccess: null as ((event: unknown) => void) | null,
        onerror: null,
      }
      requests.push(() => {
        req.result = run()
        req.onsuccess?.({})
      })
      return req
    }
    const store: IndexedDbObjectStoreLike = {
      get: (key) => request(() => structuredClone(records.get(key))),
      put: (value, key) => {
        const copy: unknown = structuredClone(value)
        return request(() => writes.push(() => records.set(key ?? '', copy)))
      },
      delete: (key) => request(() => writes.push(() => records.delete(key))),
    }
    const tx: IndexedDbTransactionLike & { durability: string; error?: unknown } = {
      durability: idb.fault === 'durability' ? 'relaxed' : (options?.durability ?? 'default'),
      oncomplete: null,
      onerror: null,
      onabort: null,
      objectStore: () => store,
      abort: () => {
        aborted = true
      },
    }
    tail = tail.then(async () => {
      await Promise.resolve()
      for (let next = requests.shift(); next && !aborted; next = requests.shift()) {
        next()
        await Promise.resolve()
      }
      if (idb.fault === 'commit') {
        aborted = true
        tx.error = new Error('QuotaExceededError')
      }
      if (aborted) {
        tx.onabort?.({})
        return
      }
      writes.forEach((write) => write())
      tx.oncomplete?.({})
    })
    return tx
  }

  const idb: FakeBlobIdb = {
    records,
    writeOptions,
    fault: null,
    factory: {
      open: () => {
        const db: IndexedDbDatabaseLike = {
          objectStoreNames: { contains: (name) => storeNames.has(name) },
          createObjectStore: (name) => {
            storeNames.add(name)
            return {} as IndexedDbObjectStoreLike
          },
          transaction,
          close: () => undefined,
        }
        const req: IndexedDbOpenRequestLike = {
          result: db,
          onsuccess: null,
          onerror: null,
          onupgradeneeded: null,
        }
        queueMicrotask(() => {
          if (idb.fault === 'open') {
            req.onerror?.({})
            return
          }
          if (storeNames.size === 0) {
            req.onupgradeneeded?.({})
          }
          req.onsuccess?.({})
        })
        return req
      },
    },
  }
  return idb
}
