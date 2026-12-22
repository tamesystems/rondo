import { KeyedMutex } from './async-mutex.ts'
import {
  computeOpaqueCasRevision,
  type CasKv,
  type CasKvEntry,
  type CasKvMutationOptions,
  type CasKvValue,
  type CasResult,
} from './cas-kv.ts'
import { createDefaultId } from './default-id.ts'
import { CheckpointWriteError, isAttemptConflictError, isCheckpointWriteError } from './errors.ts'
import { assertValidScopeKey } from './internal-utils.ts'
import { createJournalStore } from './journal-store.ts'
import { createLockManagerDispatchOwnership } from './ownership.ts'
import type {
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
} from './types.ts'

export type {
  CasKv,
  CasKvEntry,
  CasKvMutationOptions,
  CasKvValue,
  CasResult,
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
 * Origin-scoped IndexedDB `CasKv` backed by `durability: 'strict'` transactions and Web Locks.
 *
 * @public
 */
export interface IndexedDbCasKv extends CasKv {
  readonly namespace: string
  readonly durability: DurabilityTier
  close(): Promise<void>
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
    let refused = false
    req.onupgradeneeded = () => {
      try {
        const db = req.result
        if (!db.objectStoreNames.contains(storeName)) {
          db.createObjectStore(storeName)
        }
      } catch (caught: unknown) {
        refused = true
        reject(
          new CheckpointWriteError('Failed to initialize IndexedDB journal object store.', {
            cause: caught,
          }),
        )
      }
    }
    req.onsuccess = () => {
      const db = req.result
      if (refused) {
        db.close()
      } else if (!db.objectStoreNames.contains(storeName)) {
        db.close()
        reject(
          new CheckpointWriteError(`IndexedDB journal object store "${storeName}" does not exist.`),
        )
      } else {
        resolve(db)
      }
    }
    req.onerror = () => {
      reject(
        new CheckpointWriteError('IndexedDB journal database open failed.', { cause: req.error }),
      )
    }
    req.onblocked = () => {
      refused = true
      reject(new CheckpointWriteError('IndexedDB journal database open was blocked.'))
    }
  })
}

// null means absent. The wrapper preserves a present undefined or null.
interface StoredValue {
  readonly value: unknown
}

const IDB_CAS_ENVELOPE_TAG = 'tamesystems.cas-kv.v1'
let indexedDbWriteSeq = 0

interface StoredCasEnvelope {
  readonly $casKv: typeof IDB_CAS_ENVELOPE_TAG
  readonly value: string
  readonly revision: string
}

function isStoredCasEnvelope(value: unknown): value is StoredCasEnvelope {
  return (
    isObjectRecord(value) &&
    value['$casKv'] === IDB_CAS_ENVELOPE_TAG &&
    typeof value['value'] === 'string' &&
    typeof value['revision'] === 'string' &&
    value['revision'] !== ''
  )
}

function nextIndexedDbRevision(value: string): string {
  return computeOpaqueCasRevision(value, `${(indexedDbWriteSeq += 1)}:${createDefaultId()}`)
}

function toCasKvValue({ value }: StoredValue): CasKvValue {
  if (isStoredCasEnvelope(value)) {
    return { value: value.value, revision: value.revision }
  }
  if (typeof value === 'string') {
    return { value, revision: computeOpaqueCasRevision(value) }
  }
  const type = value === null ? 'null' : typeof value
  return {
    value: type,
    revision: `indexeddb:non-string:${type}`,
    corruptReason: 'IndexedDB journal value is not a string.',
  }
}

function lookupEntry(
  store: IndexedDbObjectStoreLike,
  key: string,
  scopeKey: string,
  found: (entry: StoredValue | null) => void,
  fail: (error: unknown) => void,
): void {
  // get() alone cannot distinguish a stored undefined from a missing key.
  const getKeys: ((query: string) => IndexedDbRequestLike<readonly unknown[]>) | undefined =
    store.getAllKeys?.bind(store)
  if (!getKeys) {
    throw new CheckpointWriteError('IndexedDB key lookup is unavailable.', { scopeKey })
  }
  const presence = getKeys(key)
  const request = store.get(key)
  presence.onerror = () => fail(presence.error)
  request.onerror = () => fail(request.error)
  // IDB delivers the presence result before the value in the same transaction.
  request.onsuccess = () => {
    try {
      found(presence.result.includes(key) ? { value: request.result } : null)
    } catch (error) {
      fail(error)
    }
  }
}

function readRawFromIdb(
  db: IndexedDbDatabaseLike,
  storeName: string,
  storageKey: string,
  scopeKey: string,
): Promise<StoredValue | null> {
  return new Promise<StoredValue | null>((resolve, reject) => {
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
    let rawValue: StoredValue | null = null
    lookupEntry(
      store,
      storageKey,
      scopeKey,
      (entry) => {
        rawValue = entry
      },
      reject,
    )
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

function encodeScope(scope: string): string {
  return scope.replaceAll('%', '%25').replaceAll(':', '%3A')
}

function listRawFromIdb(
  db: IndexedDbDatabaseLike,
  storeName: string,
  namespacePrefix: string,
  scopePrefix: string,
): Promise<readonly { readonly scopeKey: string; readonly raw: StoredValue }[]> {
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
    const fullPrefix = `${namespacePrefix}${encodeScope(scopePrefix)}`
    const results: { readonly scopeKey: string; readonly raw: StoredValue }[] = []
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
      const matching = rawKeys.filter(
        (k): k is string => typeof k === 'string' && k.startsWith(fullPrefix) && !k.includes(':'),
      )

      for (const storageKey of matching) {
        const scopeKey = storageKey
          .slice(namespacePrefix.length)
          .replaceAll('%3A', ':')
          .replaceAll('%25', '%')
        const getReq = store.get(storageKey)
        getReq.onsuccess = () => {
          results.push({ scopeKey, raw: { value: getReq.result } })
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
        resolve(
          results.sort((a, b) => {
            if (a.scopeKey === b.scopeKey) {
              return 0
            }
            return a.scopeKey < b.scopeKey ? -1 : 1
          }),
        )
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
  | { readonly action: 'put'; readonly value: StoredCasEnvelope; readonly result: T }
  | { readonly action: 'delete'; readonly result: T }
  | { readonly action: 'abort'; readonly result: T }

function runAtomicIdbMutation<T>(
  db: IndexedDbDatabaseLike,
  storeName: string,
  storageKey: string,
  scopeKey: string,
  strictTransactions: boolean,
  decide: (existing: StoredValue | null) => IdbMutationDecision<T>,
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

    let hasError = false
    let outputReady = false
    let outputValue: T | undefined

    const store = tx.objectStore(storeName)
    lookupEntry(
      store,
      storageKey,
      scopeKey,
      (entry) => {
        const decision = decide(entry)
        if (decision.action === 'abort') {
          hasError = true
          tx.abort?.()
          resolve(decision.result)
          return
        }
        // The type diagnostic for a structured-clone value is not an exact discard token.
        if (entry && typeof entry.value !== 'string' && !isStoredCasEnvelope(entry.value)) {
          throw new CheckpointWriteError('IndexedDB journal entry cannot be safely removed.', {
            scopeKey,
          })
        }
        outputValue = decision.result
        outputReady = true
        if (decision.action === 'put') {
          store.put(decision.value, storageKey)
        } else {
          store.delete(storageKey)
        }
      },
      (caught) => {
        hasError = true
        try {
          tx.abort?.()
        } catch (abortError) {
          reject(
            new CheckpointWriteError('Failed to abort IndexedDB write transaction.', {
              scopeKey,
              cause: new AggregateError([caught, abortError]),
            }),
          )
          return
        }
        reject(caught)
      },
    )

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

function decideCasMutation(
  existing: StoredValue | null,
  expectedRevision: string | null,
  value: string | null,
): IdbMutationDecision<CasResult> {
  const currentRevision = existing === null ? null : toCasKvValue(existing).revision
  if (currentRevision !== expectedRevision) {
    return { action: 'abort', result: { status: 'conflict' } }
  }
  if (value === null) {
    return { action: 'delete', result: { status: 'committed', revision: null } }
  }
  const revision = nextIndexedDbRevision(value)
  return {
    action: 'put',
    value: { $casKv: IDB_CAS_ENVELOPE_TAG, value, revision },
    result: { status: 'committed', revision },
  }
}

function toAmbiguousCasResult(key: string, caught: unknown): CasResult {
  const message =
    caught instanceof Error && caught.message.trim() !== ''
      ? caught.message
      : `IndexedDB CAS operation failed for key "${key}".`
  const cause = caught instanceof Error && caught.cause !== undefined ? caught.cause : caught
  return { status: 'ambiguous', message, cause }
}

/**
 * Creates an origin-scoped IndexedDB `CasKv` backed by `durability: 'strict'` transactions
 * and Web Locks mutual exclusion.
 *
 * @public
 */
export function createIndexedDbCasKv(options: IndexedDbJournalStoreOptions): IndexedDbCasKv {
  const config = resolveIndexedDbConfig(options)
  const { namespace, databaseName, storeName, factory, locks, strictTransactions, durability } =
    config

  const mutex = new KeyedMutex()
  let dbPromise: Promise<IndexedDbDatabaseLike> | undefined
  let closed = false

  const namespacePrefix = `${encodeURIComponent(namespace)}/`

  function scopedStorageKey(scopeKey: string): string {
    return namespacePrefix + encodeScope(scopeKey)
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

  return {
    durability,
    namespace,
    get(key: string): Promise<CasKvValue | null> {
      return withScopeLock(key, async () => {
        try {
          assertValidScopeKey(key)
          const db = await ensureDatabase(key)
          const raw = await readRawFromIdb(db, storeName, scopedStorageKey(key), key)
          return raw === null ? null : toCasKvValue(raw)
        } catch (caught: unknown) {
          wrapIndexedDbError(caught, key)
        }
      })
    },
    async list(prefix = ''): Promise<readonly CasKvEntry[]> {
      try {
        const db = await ensureDatabase(prefix || namespace)
        const entries = await listRawFromIdb(db, storeName, namespacePrefix, prefix)
        return entries.map((entry) => ({
          key: entry.scopeKey,
          ...toCasKvValue(entry.raw),
        }))
      } catch (caught: unknown) {
        wrapIndexedDbError(caught, prefix || namespace)
      }
    },
    async cas(
      key: string,
      expectedRevision: string | null,
      value: string | null,
      _options?: CasKvMutationOptions,
    ): Promise<CasResult> {
      try {
        return await withScopeLock(key, async () => {
          assertValidScopeKey(key)
          const db = await ensureDatabase(key)
          return await runAtomicIdbMutation<CasResult>(
            db,
            storeName,
            scopedStorageKey(key),
            key,
            strictTransactions,
            (existing) => decideCasMutation(existing, expectedRevision, value),
          )
        })
      } catch (caught: unknown) {
        return toAmbiguousCasResult(key, caught)
      }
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
  const casKv = createIndexedDbCasKv(options)
  const ownership = createLockManagerDispatchOwnership({
    locks: () => config.locks,
    lockPrefix: `durable-effects:dispatch:${config.databaseName}:${config.namespace}:`,
  })
  const store = createJournalStore(casKv, ownership, config.durability)
  return {
    ...store,
    namespace: config.namespace,
    close: () => casKv.close(),
  }
}
