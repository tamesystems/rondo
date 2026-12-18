// Test-only IndexedDB and Web Locks shim so Studio tests exercise the real strict browser
// JournalStore durability path instead of failing durable-storage availability checks.

export function installFakeIndexedDb(): () => void {
  const records = new Map<string, unknown>()
  const stores = new Map<string, Map<string, unknown>>()
  const makeRequest = (result: unknown) => ({
    result,
    onsuccess: null as ((event: unknown) => void) | null,
    onerror: null as ((event: unknown) => void) | null,
  })
  const makeObjectStore = (
    backing: Map<string, unknown>,
    tx: { oncomplete: ((e: unknown) => void) | null },
  ) => ({
    get(key: string) {
      const req = makeRequest(backing.get(key))
      queueMicrotask(() => {
        req.onsuccess?.({})
        queueMicrotask(() => tx.oncomplete?.({}))
      })
      return req
    },
    put(value: unknown, key?: string) {
      if (typeof key === 'string') {
        backing.set(key, value)
      }
      const req = makeRequest(key)
      queueMicrotask(() => {
        req.onsuccess?.({})
        queueMicrotask(() => tx.oncomplete?.({}))
      })
      return req
    },
    delete(key: string) {
      backing.delete(key)
      const req = makeRequest(undefined)
      queueMicrotask(() => {
        req.onsuccess?.({})
        queueMicrotask(() => tx.oncomplete?.({}))
      })
      return req
    },
    getAllKeys() {
      const req = makeRequest(Array.from(backing.keys()))
      queueMicrotask(() => {
        req.onsuccess?.({})
        queueMicrotask(() => tx.oncomplete?.({}))
      })
      return req
    },
  })
  const db = {
    objectStoreNames: { contains: (name: string) => stores.has(name) },
    createObjectStore(name: string) {
      if (!stores.has(name)) {
        stores.set(name, records)
      }
      return makeObjectStore(records, { oncomplete: null })
    },
    transaction(
      storeNames: string | readonly string[],
      _mode?: IDBTransactionMode,
      options?: IDBTransactionOptions,
    ) {
      const target = Array.isArray(storeNames) ? storeNames[0] : storeNames
      const backing = stores.get(target) ?? records
      const tx = {
        durability: options?.durability ?? 'default',
        oncomplete: null as ((e: unknown) => void) | null,
        onerror: null as ((e: unknown) => void) | null,
        onabort: null as ((e: unknown) => void) | null,
        objectStore: () => makeObjectStore(backing, tx),
      }
      return tx
    },
    close() {},
  }
  const fakeFactory = {
    open() {
      const req = {
        result: db,
        onupgradeneeded: null as ((event: unknown) => void) | null,
        onsuccess: null as ((event: unknown) => void) | null,
        onerror: null as ((event: unknown) => void) | null,
      }
      queueMicrotask(() => {
        if (!stores.has('journal_records')) {
          req.onupgradeneeded?.({})
        }
        req.onsuccess?.({})
      })
      return req
    },
  }
  const prevIdb = (globalThis as Record<string, unknown>)['indexedDB']
  const prevLocksDesc = Object.getOwnPropertyDescriptor(navigator, 'locks')
  ;(globalThis as Record<string, unknown>)['indexedDB'] = fakeFactory
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      async request<T>(
        _name: string,
        _options: unknown,
        callback: (lock: unknown) => Promise<T> | T,
      ): Promise<T> {
        return callback({})
      },
    },
  })
  return () => {
    if (prevIdb === undefined) {
      delete (globalThis as Record<string, unknown>)['indexedDB']
    } else {
      ;(globalThis as Record<string, unknown>)['indexedDB'] = prevIdb
    }
    if (prevLocksDesc === undefined) {
      delete (navigator as unknown as Record<string, unknown>)['locks']
    } else {
      Object.defineProperty(navigator, 'locks', prevLocksDesc)
    }
  }
}
