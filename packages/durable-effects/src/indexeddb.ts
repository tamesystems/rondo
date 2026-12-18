import { KeyedMutex } from './async-mutex.ts'
import { CheckpointWriteError, isAttemptConflictError, isCheckpointWriteError } from './errors.ts'
import {
  assertCanClearRecord,
  assertValidScopeKey,
  computeClaimRecord,
  computeSettledRecord,
  serializeCheckedRecord,
} from './internal-utils.ts'
import { createLockManagerDispatchOwnership } from './ownership.ts'
import {
  decodeJournalRecord,
  type ClaimRequest,
  type ClearRecordOptions,
  type DurabilityTier,
  type EffectOutcome,
  type JournalDispatchOwnership,
  type JournalRecord,
  type JournalRecordStatus,
  type JournalRecordVersion,
  type JournalStepRecord,
  type JournalStepStatus,
  type JournalStore,
  type SettleRequest,
} from './types.ts'

export type {
  ClaimRequest,
  ClearRecordOptions,
  DurabilityTier,
  EffectOutcome,
  JournalDispatchOwnership,
  JournalRecord,
  JournalRecordStatus,
  JournalRecordVersion,
  JournalStepRecord,
  JournalStepStatus,
  JournalStore,
  SettleRequest,
}

const DEFAULT_DATABASE_NAME = 'tamesystems-durable-effects'
const DEFAULT_STORE_NAME = 'journal_records'
const DB_VERSION = 1

/**
 * Minimal structural subset of DOM `IDBRequest` kept DOM-free for ES2022-only consumers.
 *
 * @public
 */
export interface IndexedDbRequestLike<T = unknown> {
  readonly result: T
  readonly error?: unknown
  onsuccess: ((event: unknown) => void) | null
  onerror: ((event: unknown) => void) | null
}

/**
 * Minimal structural subset of DOM `IDBOpenDBRequest`.
 *
 * @public
 */
export interface IndexedDbOpenRequestLike extends IndexedDbRequestLike<IndexedDbDatabaseLike> {
  onupgradeneeded: ((event: unknown) => void) | null
  onblocked?: ((event: unknown) => void) | null
}

/**
 * Minimal structural subset of DOM `IDBObjectStore`.
 *
 * @public
 */
export interface IndexedDbObjectStoreLike {
  get(key: string): IndexedDbRequestLike<unknown>
  put(value: unknown, key?: string): IndexedDbRequestLike<unknown>
  delete(key: string): IndexedDbRequestLike<unknown>
  getAllKeys?(): IndexedDbRequestLike<readonly unknown[]>
}

/**
 * Minimal structural subset of DOM `IDBTransactionOptions`.
 *
 * @public
 */
export interface IndexedDbTransactionOptionsLike {
  readonly durability?: 'default' | 'strict' | 'relaxed' | undefined
}

/**
 * Minimal structural subset of DOM `IDBTransaction`.
 *
 * @public
 */
export interface IndexedDbTransactionLike {
  readonly error?: unknown
  oncomplete: ((event: unknown) => void) | null
  onerror: ((event: unknown) => void) | null
  onabort: ((event: unknown) => void) | null
  objectStore(name: string): IndexedDbObjectStoreLike
  abort?(): void
}

/**
 * Minimal structural subset of DOM `IDBDatabase`.
 *
 * @public
 */
export interface IndexedDbDatabaseLike {
  readonly objectStoreNames: { contains(name: string): boolean }
  createObjectStore(name: string): IndexedDbObjectStoreLike
  transaction(
    storeNames: string | readonly string[],
    mode?: 'readonly' | 'readwrite',
    options?: IndexedDbTransactionOptionsLike,
  ): IndexedDbTransactionLike
  close(): void
}

/**
 * Minimal structural subset of DOM `IDBFactory` (`globalThis.indexedDB`).
 *
 * @public
 */
export interface IndexedDbFactoryLike {
  open(name: string, version?: number): IndexedDbOpenRequestLike
}

/**
 * Minimal structural subset of Web Locks API `LockManager` (`navigator.locks`).
 *
 * @public
 */
export interface WebLockManagerLike {
  request<T>(
    name: string,
    options: {
      readonly mode?: 'exclusive' | 'shared' | undefined
      readonly ifAvailable?: boolean | undefined
    },
    callback: (lock: unknown) => Promise<T> | T,
  ): Promise<T>
}

/**
 * Options for `createIndexedDbJournalStore`.
 *
 * A non-empty `namespace` is mandatory because multiple apps hosted on a shared origin (such as
 * EnterpriseOne Classic Pages on a JAS server) share one IndexedDB origin quota and namespace.
 *
 * @public
 */
export interface IndexedDbJournalStoreOptions {
  /** Required non-empty application/page namespace used to prefix all keys and Web Locks. */
  readonly namespace: string
  readonly databaseName?: string | undefined
  readonly storeName?: string | undefined
  readonly indexedDB?: IndexedDbFactoryLike | null | undefined
  readonly locks?: WebLockManagerLike | null | undefined
  readonly strictTransactions?: boolean | undefined
}

/**
 * IndexedDB `JournalStore` with origin-scoped key prefixing, `durability: 'strict'`
 * transactions, and Web Locks mutual exclusion.
 *
 * @public
 */
export interface IndexedDbJournalStore extends JournalStore {
  readonly namespace: string
  close(): Promise<void>
}

function isObjectRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null
}

function resolveGlobalIndexedDb(): IndexedDbFactoryLike | undefined {
  const g = globalThis as Readonly<Record<string, unknown>>
  const candidate = g['indexedDB']
  if (isObjectRecord(candidate) && typeof candidate['open'] === 'function') {
    return candidate as unknown as IndexedDbFactoryLike
  }
  return undefined
}

function resolveGlobalWebLocks(): WebLockManagerLike | undefined {
  const g = globalThis as Readonly<Record<string, unknown>>
  const nav = g['navigator']
  if (!isObjectRecord(nav)) {
    return undefined
  }
  const locks = nav['locks']
  if (isObjectRecord(locks) && typeof locks['request'] === 'function') {
    return locks as unknown as WebLockManagerLike
  }
  return undefined
}

function openIndexedDb(
  factory: IndexedDbFactoryLike,
  databaseName: string,
  storeName: string,
): Promise<IndexedDbDatabaseLike> {
  return new Promise<IndexedDbDatabaseLike>((resolve, reject) => {
    let req: IndexedDbOpenRequestLike
    try {
      req = factory.open(databaseName, DB_VERSION)
    } catch (caught: unknown) {
      reject(
        new CheckpointWriteError('Failed to open IndexedDB journal database.', { cause: caught }),
      )
      return
    }
    req.onupgradeneeded = () => {
      try {
        const db = req.result
        if (!db.objectStoreNames.contains(storeName)) {
          db.createObjectStore(storeName)
        }
      } catch (caught: unknown) {
        reject(
          new CheckpointWriteError('Failed to initialize IndexedDB journal object store.', {
            cause: caught,
          }),
        )
      }
    }
    req.onsuccess = () => {
      resolve(req.result)
    }
    req.onerror = () => {
      reject(
        new CheckpointWriteError('IndexedDB journal database open failed.', { cause: req.error }),
      )
    }
    req.onblocked = () => {
      reject(new CheckpointWriteError('IndexedDB journal database open was blocked.'))
    }
  })
}

function readRawFromIdb(
  db: IndexedDbDatabaseLike,
  storeName: string,
  storageKey: string,
  scopeKey: string,
): Promise<string | null> {
  return new Promise<string | null>((resolve, reject) => {
    let tx: IndexedDbTransactionLike
    try {
      tx = db.transaction(storeName, 'readonly')
    } catch (caught: unknown) {
      reject(
        new CheckpointWriteError('Failed to start IndexedDB read transaction.', {
          cause: caught,
          scopeKey,
        }),
      )
      return
    }
    const store = tx.objectStore(storeName)
    const req = store.get(storageKey)
    let rawValue: string | null = null
    req.onsuccess = () => {
      const value = req.result
      if (value === undefined || value === null) {
        rawValue = null
      } else if (typeof value === 'string') {
        rawValue = value
      } else {
        rawValue = JSON.stringify(value)
      }
    }
    req.onerror = () => {
      reject(
        new CheckpointWriteError('Failed to read IndexedDB journal entry.', {
          cause: req.error,
          scopeKey,
        }),
      )
    }
    tx.oncomplete = () => {
      resolve(rawValue)
    }
    tx.onerror = () => {
      reject(
        new CheckpointWriteError('IndexedDB read transaction failed.', {
          cause: tx.error,
          scopeKey,
        }),
      )
    }
    tx.onabort = () => {
      reject(
        new CheckpointWriteError('IndexedDB read transaction aborted.', {
          cause: tx.error,
          scopeKey,
        }),
      )
    }
  })
}

function listRawFromIdb(
  db: IndexedDbDatabaseLike,
  storeName: string,
  namespacePrefix: string,
  scopePrefix: string,
): Promise<readonly { readonly scopeKey: string; readonly raw: string }[]> {
  return new Promise((resolve, reject) => {
    let tx: IndexedDbTransactionLike
    try {
      tx = db.transaction(storeName, 'readonly')
    } catch (caught: unknown) {
      reject(
        new CheckpointWriteError('Failed to start IndexedDB list transaction.', { cause: caught }),
      )
      return
    }
    const store = tx.objectStore(storeName)
    if (typeof store.getAllKeys !== 'function') {
      reject(
        new CheckpointWriteError(
          'IndexedDB object store does not support getAllKeys() for list().',
        ),
      )
      return
    }
    const fullPrefix = `${namespacePrefix}${scopePrefix}`
    const results: { readonly scopeKey: string; readonly raw: string }[] = []
    let hasError = false
    const fail = (err: unknown, message: string) => {
      if (!hasError) {
        hasError = true
        reject(new CheckpointWriteError(message, { cause: err }))
      }
    }
    const keysReq = store.getAllKeys()
    keysReq.onsuccess = () => {
      const rawKeys = Array.isArray(keysReq.result) ? keysReq.result : []
      const matching = rawKeys
        .filter((k): k is string => typeof k === 'string' && k.startsWith(fullPrefix))
        .sort()
      for (const storageKey of matching) {
        const scopeKey = storageKey.slice(namespacePrefix.length)
        const getReq = store.get(storageKey)
        getReq.onsuccess = () => {
          const val = getReq.result
          if (val !== undefined && val !== null) {
            const raw = typeof val === 'string' ? val : JSON.stringify(val)
            results.push({ scopeKey, raw })
          }
        }
        getReq.onerror = () => {
          fail(getReq.error, 'Failed to read IndexedDB journal entry during list().')
        }
      }
    }
    keysReq.onerror = () => {
      fail(keysReq.error, 'Failed to list IndexedDB journal keys.')
    }
    tx.oncomplete = () => {
      if (!hasError) {
        resolve(results)
      }
    }
    tx.onerror = () => {
      fail(tx.error, 'IndexedDB list transaction failed.')
    }
    tx.onabort = () => {
      fail(tx.error, 'IndexedDB list transaction aborted.')
    }
  })
}

type IdbMutationDecision<T> =
  | { readonly action: 'put'; readonly value: string; readonly result: T }
  | { readonly action: 'delete'; readonly result: T }

function runAtomicIdbMutation<T>(
  db: IndexedDbDatabaseLike,
  storeName: string,
  storageKey: string,
  scopeKey: string,
  strictTransactions: boolean,
  decide: (currentRaw: string | null) => IdbMutationDecision<T>,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let tx: IndexedDbTransactionLike
    try {
      tx = strictTransactions
        ? db.transaction(storeName, 'readwrite', { durability: 'strict' })
        : db.transaction(storeName, 'readwrite')
    } catch (caught: unknown) {
      reject(
        new CheckpointWriteError('Failed to start IndexedDB write transaction.', {
          cause: caught,
          scopeKey,
        }),
      )
      return
    }

    if (strictTransactions && (!('durability' in tx) || tx.durability !== 'strict')) {
      tx.abort?.()
      reject(
        new CheckpointWriteError('IndexedDB did not confirm strict transaction durability.', {
          scopeKey,
        }),
      )
      return
    }

    let settledError: unknown
    let hasError = false
    let outputReady = false
    let outputValue: T | undefined

    const store = tx.objectStore(storeName)
    const getReq = store.get(storageKey)

    getReq.onsuccess = () => {
      const raw = getReq.result
      let currentRaw: string | null
      if (raw === undefined || raw === null) {
        currentRaw = null
      } else if (typeof raw === 'string') {
        currentRaw = raw
      } else {
        currentRaw = JSON.stringify(raw)
      }
      try {
        const decision = decide(currentRaw)
        outputValue = decision.result
        outputReady = true
        if (decision.action === 'put') {
          store.put(decision.value, storageKey)
        } else {
          store.delete(storageKey)
        }
      } catch (caught: unknown) {
        hasError = true
        settledError = caught
        try {
          tx.abort?.()
        } catch {
          // Ignore abort errors; tx.onabort or direct reject handles it.
        }
        reject(caught)
      }
    }

    getReq.onerror = () => {
      if (!hasError) {
        hasError = true
        reject(
          new CheckpointWriteError('Failed to read existing IndexedDB journal entry.', {
            cause: getReq.error,
            scopeKey,
          }),
        )
      }
    }

    tx.oncomplete = () => {
      if (!hasError) {
        if (outputReady) {
          resolve(outputValue as T)
        } else {
          reject(
            new CheckpointWriteError('IndexedDB write transaction completed without a result.', {
              scopeKey,
            }),
          )
        }
      }
    }

    tx.onerror = () => {
      if (!hasError) {
        hasError = true
        reject(
          new CheckpointWriteError('IndexedDB write transaction failed.', {
            cause: tx.error,
            scopeKey,
          }),
        )
      }
    }

    tx.onabort = () => {
      if (!hasError) {
        hasError = true
        reject(
          settledError ??
            new CheckpointWriteError('IndexedDB write transaction aborted.', {
              cause: tx.error,
              scopeKey,
            }),
        )
      }
    }
  })
}

function wrapIndexedDbError(caught: unknown, scopeKey: string): never {
  if (isAttemptConflictError(caught) || isCheckpointWriteError(caught)) {
    throw caught
  }
  throw new CheckpointWriteError('IndexedDB journal operation failed.', {
    cause: caught,
    scopeKey,
  })
}

interface ResolvedIndexedDbConfig {
  readonly namespace: string
  readonly databaseName: string
  readonly storeName: string
  readonly factory: IndexedDbFactoryLike | undefined
  readonly locks: WebLockManagerLike | undefined
  readonly strictTransactions: boolean
  readonly durability: DurabilityTier
}

function resolveIndexedDbConfig(options: IndexedDbJournalStoreOptions): ResolvedIndexedDbConfig {
  const namespace = options.namespace.trim()
  if (namespace.length === 0) {
    throw new CheckpointWriteError(
      'createIndexedDbJournalStore requires a non-empty origin-scoped namespace.',
    )
  }
  assertValidScopeKey(namespace)
  const factory =
    options.indexedDB === undefined ? resolveGlobalIndexedDb() : (options.indexedDB ?? undefined)
  const locks = options.locks === undefined ? resolveGlobalWebLocks() : (options.locks ?? undefined)
  const strictTransactions = options.strictTransactions !== false
  const durability: DurabilityTier =
    factory !== undefined && locks !== undefined && strictTransactions ? 'strict' : 'best-effort'
  return {
    namespace,
    databaseName: options.databaseName ?? DEFAULT_DATABASE_NAME,
    storeName: options.storeName ?? DEFAULT_STORE_NAME,
    factory,
    locks,
    strictTransactions,
    durability,
  }
}

function acquireIndexedDbScopeLock<T>(
  locks: WebLockManagerLike | undefined,
  databaseName: string,
  storageKey: string,
  scopeKey: string,
  work: () => Promise<T>,
): Promise<T> {
  if (locks === undefined) {
    return work()
  }
  const lockName = `durable-effects:${databaseName}:${storageKey}`
  return locks.request(lockName, { mode: 'exclusive' }, (lock) => {
    if (lock === null || lock === undefined) {
      throw new CheckpointWriteError(
        `Exclusive IndexedDB lock acquisition denied for scope "${scopeKey}".`,
        { scopeKey },
      )
    }
    return work()
  })
}

/**
 * Creates a browser IndexedDB `JournalStore` using origin-scoped key namespacing,
 * `durability: 'strict'` transactions, and Web Locks mutual exclusion.
 *
 * Advertises `durability: 'strict'` ONLY when both IndexedDB strict transactions and
 * `navigator.locks` (or an injected `locks` manager) are available; otherwise advertises
 * `durability: 'best-effort'`.
 *
 * @public
 */
export function createIndexedDbJournalStore(
  options: IndexedDbJournalStoreOptions,
): IndexedDbJournalStore {
  const config = resolveIndexedDbConfig(options)
  const { namespace, databaseName, storeName, factory, locks, strictTransactions, durability } =
    config

  const mutex = new KeyedMutex()
  const ownership = createLockManagerDispatchOwnership({
    locks: () => locks,
    lockPrefix: `durable-effects:dispatch:${databaseName}:${namespace}:`,
  })
  let dbPromise: Promise<IndexedDbDatabaseLike> | undefined
  let closed = false

  function scopedStorageKey(scopeKey: string): string {
    return `${namespace}::${scopeKey}`
  }

  function ensureDatabase(scopeKey: string): Promise<IndexedDbDatabaseLike> {
    if (closed) {
      return Promise.reject(
        new CheckpointWriteError('IndexedDB journal store has been closed.', { scopeKey }),
      )
    }
    if (factory === undefined) {
      return Promise.reject(
        new CheckpointWriteError('IndexedDB is unavailable in this runtime.', { scopeKey }),
      )
    }
    if (dbPromise === undefined) {
      dbPromise = openIndexedDb(factory, databaseName, storeName).catch((caught: unknown) => {
        dbPromise = undefined
        throw caught
      })
    }
    return dbPromise
  }

  function withScopeLock<T>(scopeKey: string, work: () => Promise<T>): Promise<T> {
    const storageKey = scopedStorageKey(scopeKey)
    return mutex.run(storageKey, () =>
      acquireIndexedDbScopeLock(locks, databaseName, storageKey, scopeKey, work),
    )
  }

  function runScopedMutation<T>(
    scopeKey: string,
    decide: (currentRaw: string | null) => IdbMutationDecision<T>,
  ): Promise<T> {
    return withScopeLock(scopeKey, async () => {
      try {
        assertValidScopeKey(scopeKey)
        const db = await ensureDatabase(scopeKey)
        return await runAtomicIdbMutation<T>(
          db,
          storeName,
          scopedStorageKey(scopeKey),
          scopeKey,
          strictTransactions,
          decide,
        )
      } catch (caught: unknown) {
        wrapIndexedDbError(caught, scopeKey)
      }
    })
  }

  return {
    durability,
    namespace,
    ownership,
    read<Payload = unknown, Output = unknown>(
      scopeKey: string,
    ): Promise<JournalRecord<Payload, Output> | null> {
      return withScopeLock(scopeKey, async () => {
        try {
          assertValidScopeKey(scopeKey)
          const db = await ensureDatabase(scopeKey)
          const raw = await readRawFromIdb(db, storeName, scopedStorageKey(scopeKey), scopeKey)
          return raw === null ? null : decodeJournalRecord<Payload, Output>(scopeKey, raw)
        } catch (caught: unknown) {
          wrapIndexedDbError(caught, scopeKey)
        }
      })
    },
    async list<Payload = unknown, Output = unknown>(
      prefix = '',
    ): Promise<readonly JournalRecord<Payload, Output>[]> {
      try {
        const db = await ensureDatabase(prefix || namespace)
        const entries = await listRawFromIdb(db, storeName, `${namespace}::`, prefix)
        return entries.map((entry) =>
          decodeJournalRecord<Payload, Output>(entry.scopeKey, entry.raw),
        )
      } catch (caught: unknown) {
        wrapIndexedDbError(caught, prefix || namespace)
      }
    },
    claim<Payload = unknown, Output = unknown>(
      request: ClaimRequest<Payload>,
    ): Promise<JournalRecord<Payload, Output>> {
      return runScopedMutation<JournalRecord<Payload, Output>>(request.scopeKey, (currentRaw) => {
        const existing =
          currentRaw === null ? null : decodeJournalRecord(request.scopeKey, currentRaw)
        const next = computeClaimRecord<Payload, Output>(existing, request)
        const encoded = serializeCheckedRecord(request.scopeKey, next)
        return { action: 'put', value: encoded, result: next }
      })
    },
    settle<Payload = unknown, Output = unknown>(
      request: SettleRequest<Output>,
    ): Promise<JournalRecord<Payload, Output>> {
      return runScopedMutation<JournalRecord<Payload, Output>>(request.scopeKey, (currentRaw) => {
        const existing =
          currentRaw === null ? null : decodeJournalRecord(request.scopeKey, currentRaw)
        const next = computeSettledRecord<Payload, Output>(existing, request)
        const encoded = serializeCheckedRecord(request.scopeKey, next)
        return { action: 'put', value: encoded, result: next }
      })
    },
    clear(
      scopeKey: string,
      expectedRevision: string,
      clearOptions?: ClearRecordOptions,
    ): Promise<void> {
      return runScopedMutation<void>(scopeKey, (currentRaw) => {
        const existing = currentRaw === null ? null : decodeJournalRecord(scopeKey, currentRaw)
        assertCanClearRecord(
          scopeKey,
          existing,
          expectedRevision,
          clearOptions?.allowQuarantined === true,
        )
        return { action: 'delete', result: undefined }
      })
    },
    async close(): Promise<void> {
      if (closed) {
        return
      }
      closed = true
      if (dbPromise !== undefined) {
        const db = await dbPromise.catch(() => undefined)
        db?.close()
      }
    },
  }
}
