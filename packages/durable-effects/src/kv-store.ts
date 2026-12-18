import { KeyedMutex } from './async-mutex.ts'
import {
  AttemptConflictError,
  CheckpointWriteError,
  isAttemptConflictError,
  isCheckpointWriteError,
} from './errors.ts'
import {
  assertCanClearRecord,
  assertValidScopeKey,
  computeClaimRecord,
  computeSettledRecord,
  serializeCheckedRecord,
} from './internal-utils.ts'
import { createLockManagerDispatchOwnership, extractDispatchLockFence } from './ownership.ts'
import {
  decodeJournalRecord,
  type ClaimRequest,
  type ClearRecordOptions,
  type DispatchLockFence,
  type DurabilityTier,
  type JournalRecord,
  type JournalStore,
  type SettleRequest,
} from './types.ts'

const DEFAULT_LOCK_PREFIX = 'durable-effects.kv.'
const KV_KEY_INDEX_SUFFIX = '__durable_effects_kv_keys__'

/**
 * Optional write/delete modifiers passed by `createKeyValueJournalStore` when the backing lock
 * manager supplies an explicit server-fenced lock lease.
 *
 * @public
 */
export interface KeyValueMutationOptions {
  readonly fence?: DispatchLockFence | undefined
}

/**
 * Minimal synchronous or asynchronous key-value storage port accepted by
 * `createKeyValueJournalStore`.
 *
 * @public
 */
export interface KeyValueStorageLike {
  getItem(key: string): string | null | Promise<string | null>
  setItem(key: string, value: string, options?: KeyValueMutationOptions): void | Promise<void>
  removeItem(key: string, options?: KeyValueMutationOptions): void | Promise<void>
  /** Optional native key enumeration (used by `list(prefix)` when provided). */
  keys?(): readonly string[] | Promise<readonly string[]>
  /** Optional Web Storage (`sessionStorage`/`localStorage`) length property. */
  readonly length?: number | undefined
  /** Optional Web Storage (`sessionStorage`/`localStorage`) key accessor. */
  key?(index: number): string | null
}

/**
 * Minimal lock manager port compatible with Web Locks (`navigator.locks`) and Gateway leases.
 *
 * @public
 */
export interface KeyValueLockManagerLike {
  request<T>(
    name: string,
    options: { readonly ifAvailable?: boolean | undefined },
    callback: (lock: unknown) => T | Promise<T>,
  ): Promise<T>
}

/**
 * Options for `createKeyValueJournalStore`.
 *
 * @public
 */
export interface KeyValueJournalStoreOptions {
  /** Backing key-value store or dynamic resolver returning `undefined` when unavailable. */
  readonly storage: KeyValueStorageLike | (() => KeyValueStorageLike | undefined)
  /** Optional cross-tab / gateway lock manager serialized alongside the in-process `KeyedMutex`. */
  readonly locks?: KeyValueLockManagerLike | (() => KeyValueLockManagerLike | undefined) | undefined
  /** Prefix applied to lock names requested from `locks` (defaults to `'durable-effects.kv.'`). */
  readonly lockPrefix?: string | undefined
}

// Share one KeyedMutex and fallback ownership map per underlying storage object so separate
// `createKeyValueJournalStore` handles pointing at the same backing storage coordinate safely.
const storageMutexes = new WeakMap<object, KeyedMutex>()
const storageFallbackOwnership = new WeakMap<object, Map<string, number>>()

function getFallbackOwnershipFor(
  storage: object | undefined,
  fallback: Map<string, number>,
): Map<string, number> {
  if (storage === undefined) {
    return fallback
  }
  let counts = storageFallbackOwnership.get(storage)
  if (counts === undefined) {
    counts = new Map<string, number>()
    storageFallbackOwnership.set(storage, counts)
  }
  return counts
}

function resolveStorage(
  source: KeyValueJournalStoreOptions['storage'],
): KeyValueStorageLike | undefined {
  return typeof source === 'function' ? source() : source
}

function resolveLocks(
  source: KeyValueJournalStoreOptions['locks'],
): KeyValueLockManagerLike | undefined {
  if (source === undefined) {
    return undefined
  }
  return typeof source === 'function' ? source() : source
}

function getMutexFor(storage: object | undefined, fallback: KeyedMutex): KeyedMutex {
  if (storage === undefined) {
    return fallback
  }
  let mutex = storageMutexes.get(storage)
  if (mutex === undefined) {
    mutex = new KeyedMutex()
    storageMutexes.set(storage, mutex)
  }
  return mutex
}

async function readRawFromStorage(
  storage: KeyValueStorageLike,
  scopeKey: string,
): Promise<string | null> {
  try {
    return await storage.getItem(scopeKey)
  } catch (cause: unknown) {
    throw new CheckpointWriteError(`Failed to read journal record for scope "${scopeKey}".`, {
      scopeKey,
      cause,
    })
  }
}

async function writeRawToStorage(
  storage: KeyValueStorageLike,
  scopeKey: string,
  encoded: string,
  fence?: DispatchLockFence,
): Promise<void> {
  try {
    await (fence !== undefined
      ? storage.setItem(scopeKey, encoded, { fence })
      : storage.setItem(scopeKey, encoded))
  } catch (cause: unknown) {
    throw new CheckpointWriteError(`Failed to write journal record for scope "${scopeKey}".`, {
      scopeKey,
      cause,
    })
  }
}

async function removeRawFromStorage(
  storage: KeyValueStorageLike,
  scopeKey: string,
  fence?: DispatchLockFence,
): Promise<void> {
  try {
    await (fence !== undefined
      ? storage.removeItem(scopeKey, { fence })
      : storage.removeItem(scopeKey))
  } catch (cause: unknown) {
    throw new CheckpointWriteError(`Failed to clear journal record for scope "${scopeKey}".`, {
      scopeKey,
      cause,
    })
  }
}

function decodeStoredRecord<Payload, Output>(
  scopeKey: string,
  raw: string | null,
): JournalRecord<Payload, Output> | null {
  return raw === null ? null : decodeJournalRecord<Payload, Output>(scopeKey, raw)
}

function hasNativeKeyEnumeration(storage: KeyValueStorageLike): boolean {
  return (
    typeof storage.keys === 'function' ||
    (typeof storage.length === 'number' && typeof storage.key === 'function')
  )
}

function kvIndexKeyFor(lockPrefix: string): string {
  return `${lockPrefix}${KV_KEY_INDEX_SUFFIX}`
}

async function readIndexedKeys(
  storage: KeyValueStorageLike,
  indexKey: string,
): Promise<readonly string[]> {
  const raw = await readRawFromStorage(storage, indexKey)
  if (raw === null) {
    return []
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (
      Array.isArray(parsed) &&
      parsed.every((item): item is string => typeof item === 'string' && item !== indexKey)
    ) {
      return parsed
    }
  } catch (cause: unknown) {
    throw new CheckpointWriteError('Invalid key-value journal catalog.', {
      scopeKey: indexKey,
      cause,
    })
  }
  throw new CheckpointWriteError('Invalid key-value journal catalog.', { scopeKey: indexKey })
}

async function enumerateStorageKeys(
  storage: KeyValueStorageLike,
  indexKey: string,
): Promise<readonly string[]> {
  try {
    if (typeof storage.keys === 'function') {
      const keys = await storage.keys()
      return keys.filter((key) => key !== indexKey)
    }
    const length = storage.length
    if (typeof length === 'number' && typeof storage.key === 'function') {
      const out: string[] = []
      for (let i = 0; i < length; i += 1) {
        const candidate = storage.key(i)
        if (candidate !== null && candidate !== indexKey) {
          out.push(candidate)
        }
      }
      return out
    }
  } catch (cause: unknown) {
    throw new CheckpointWriteError('Failed to enumerate keys from key-value journal storage.', {
      cause,
    })
  }
  return readIndexedKeys(storage, indexKey)
}

async function updateFallbackKeyIndex(
  storage: KeyValueStorageLike,
  indexKey: string,
  scopeKey: string,
  action: 'add' | 'remove',
  fence?: DispatchLockFence,
): Promise<void> {
  const current = await readIndexedKeys(storage, indexKey)
  const set = new Set(current)
  if (action === 'add') {
    if (set.has(scopeKey)) {
      return
    }
    set.add(scopeKey)
  } else {
    if (!set.has(scopeKey)) {
      return
    }
    set.delete(scopeKey)
  }
  const next = Array.from(set).sort()
  if (next.length === 0) {
    await removeRawFromStorage(storage, indexKey, fence)
  } else {
    await writeRawToStorage(storage, indexKey, JSON.stringify(next), fence)
  }
}

/**
 * Adapts a key-value `getItem`/`setItem`/`removeItem` backend into a `'best-effort'`
 * `JournalStore` backed by `@tamesystems/durable-effects`'s proven claim/settle/clear kernel.
 *
 * Always declares `durability: 'best-effort'` because generic key-value storage lacks
 * transactional fsync/multi-tab isolation guarantees; mutations require explicit opt-in via
 * `allowBestEffortMutations: true`.
 *
 * @public
 */
export function createKeyValueJournalStore(options: KeyValueJournalStoreOptions): JournalStore {
  const fallbackMutex = new KeyedMutex()
  const fallbackCounts = new Map<string, number>()
  const lockPrefix = options.lockPrefix ?? DEFAULT_LOCK_PREFIX
  const indexKey = kvIndexKeyFor(lockPrefix)
  const ownership = createLockManagerDispatchOwnership({
    locks: () => resolveLocks(options.locks),
    lockPrefix: `${lockPrefix}dispatch.`,
    fallbackCounts: () => getFallbackOwnershipFor(resolveStorage(options.storage), fallbackCounts),
  })

  const withLock = <T>(
    storage: KeyValueStorageLike,
    key: string,
    work: (fence: DispatchLockFence | undefined) => Promise<T>,
  ): Promise<T> =>
    getMutexFor(storage, fallbackMutex).run(key, async () => {
      const locks = resolveLocks(options.locks)
      if (locks === undefined) {
        return work(undefined)
      }
      const lockName = `${lockPrefix}${key}`
      return locks.request(lockName, { ifAvailable: false }, async (lock) => {
        if (lock === null || lock === undefined) {
          throw new CheckpointWriteError(`Exclusive lock acquisition denied for scope "${key}".`, {
            scopeKey: key,
          })
        }
        return work(extractDispatchLockFence(lock, lockName))
      })
    })

  const requireStorage = (scopeKey: string): KeyValueStorageLike => {
    let storage: KeyValueStorageLike | undefined
    try {
      storage = resolveStorage(options.storage)
    } catch (cause: unknown) {
      throw new CheckpointWriteError('Checkpoint storage is unavailable.', { scopeKey, cause })
    }
    if (storage === undefined) {
      throw new CheckpointWriteError('No checkpoint storage configured.', { scopeKey })
    }
    return storage
  }

  const runSerialized = async <T>(
    scopeKey: string,
    work: (storage: KeyValueStorageLike, fence: DispatchLockFence | undefined) => Promise<T>,
  ): Promise<T> => {
    assertValidScopeKey(scopeKey)
    if (scopeKey === indexKey) {
      throw new CheckpointWriteError('Scope is reserved for the key-value journal catalog.', {
        scopeKey,
      })
    }
    const storage = requireStorage(scopeKey)
    return withLock(storage, scopeKey, (fence) => work(storage, fence))
  }

  return {
    durability: 'best-effort',
    ownership,
    read<Payload = unknown, Output = unknown>(
      scopeKey: string,
    ): Promise<JournalRecord<Payload, Output> | null> {
      return runSerialized(scopeKey, async (storage) => {
        const raw = await readRawFromStorage(storage, scopeKey)
        return decodeStoredRecord<Payload, Output>(scopeKey, raw)
      })
    },
    async list<Payload = unknown, Output = unknown>(
      prefix = '',
    ): Promise<readonly JournalRecord<Payload, Output>[]> {
      const storage = requireStorage(prefix)
      return withLock(storage, indexKey, async () => {
        const allKeys = await enumerateStorageKeys(storage, indexKey)
        const matching = allKeys.filter((key) => key.startsWith(prefix)).sort()
        const records: JournalRecord<Payload, Output>[] = []
        for (const key of matching) {
          const raw = await readRawFromStorage(storage, key)
          const decoded = decodeStoredRecord<Payload, Output>(key, raw)
          if (decoded !== null) {
            records.push(decoded)
          }
        }
        return records
      })
    },
    claim<Payload = unknown, Output = unknown>(
      input: ClaimRequest<Payload>,
    ): Promise<JournalRecord<Payload, Output>> {
      const request = { ...input }
      return runSerialized(request.scopeKey, async (storage, fence) => {
        const raw = await readRawFromStorage(storage, request.scopeKey)
        const existing = decodeStoredRecord(request.scopeKey, raw)
        const next = computeClaimRecord<Payload, Output>(existing, request)
        const encoded = serializeCheckedRecord(request.scopeKey, next)
        if (!hasNativeKeyEnumeration(storage)) {
          // A stale catalog entry can be skipped. A row missing from the catalog cannot be found.
          await withLock(storage, indexKey, (indexFence) =>
            updateFallbackKeyIndex(storage, indexKey, request.scopeKey, 'add', indexFence),
          )
        }
        await writeRawToStorage(storage, request.scopeKey, encoded, fence)
        return next
      })
    },
    settle<Payload = unknown, Output = unknown>(
      input: SettleRequest<Output>,
    ): Promise<JournalRecord<Payload, Output>> {
      const request = { ...input }
      return runSerialized(request.scopeKey, async (storage, fence) => {
        const raw = await readRawFromStorage(storage, request.scopeKey)
        const existing = decodeStoredRecord(request.scopeKey, raw)
        const next = computeSettledRecord<Payload, Output>(existing, request)
        const encoded = serializeCheckedRecord(request.scopeKey, next)
        await writeRawToStorage(storage, request.scopeKey, encoded, fence)
        return next
      })
    },
    clear(
      scopeKey: string,
      expectedRevision: string,
      clearOptions?: ClearRecordOptions,
    ): Promise<void> {
      return runSerialized(scopeKey, async (storage, fence) => {
        const raw = await readRawFromStorage(storage, scopeKey)
        const existing = decodeStoredRecord(scopeKey, raw)
        assertCanClearRecord(
          scopeKey,
          existing,
          expectedRevision,
          clearOptions?.allowQuarantined === true,
        )
        await removeRawFromStorage(storage, scopeKey, fence)
        if (!hasNativeKeyEnumeration(storage)) {
          await withLock(storage, indexKey, (indexFence) =>
            updateFallbackKeyIndex(storage, indexKey, scopeKey, 'remove', indexFence),
          )
        }
      })
    },
  }
}

/**
 * Single persisted entry returned by a server-side CAS key-value backend.
 *
 * @public
 */
export interface CasKeyValueEntry {
  readonly key: string
  readonly value: string
  readonly revision: string
}

/**
 * Optional modifiers passed to `CasKeyValueStorageLike.cas`.
 *
 * @public
 */
export interface CasKeyValueMutationOptions {
  readonly fence?: DispatchLockFence | undefined
  readonly attemptId?: string | undefined
  readonly nextRevision?: string | undefined
}

/**
 * Minimal storage port backed by server-side atomic revision compare-and-swap and native prefix
 * listing (such as Ignition 8.3 Gateway SQLite `BEGIN IMMEDIATE` endpoints).
 *
 * @public
 */
export interface CasKeyValueStorageLike {
  get(key: string): Promise<CasKeyValueEntry | null>
  list(prefix: string): Promise<readonly CasKeyValueEntry[]>
  /**
   * Atomically writes `value` (or deletes when `value === null`) iff the currently stored revision
   * matches `expectedRevision` (`null` means the key must not exist). Returns `true` when committed
   * and `false` on revision conflict.
   */
  cas(
    key: string,
    expectedRevision: string | null,
    value: string | null,
    options?: CasKeyValueMutationOptions,
  ): Promise<boolean>
}

/**
 * Options for `createCasKeyValueJournalStore`.
 *
 * @public
 */
export interface CasKeyValueJournalStoreOptions {
  readonly storage: CasKeyValueStorageLike
  readonly locks?: KeyValueLockManagerLike | (() => KeyValueLockManagerLike | undefined) | undefined
  readonly lockPrefix?: string | undefined
  readonly durability?: DurabilityTier | undefined
}

function wrapCasStorageError(caught: unknown, message: string, scopeKey: string): never {
  if (isAttemptConflictError(caught) || isCheckpointWriteError(caught)) {
    throw caught
  }
  throw new CheckpointWriteError(message, { scopeKey, cause: caught })
}

async function readCasEntry(
  storage: CasKeyValueStorageLike,
  scopeKey: string,
): Promise<CasKeyValueEntry | null> {
  try {
    return await storage.get(scopeKey)
  } catch (caught: unknown) {
    wrapCasStorageError(caught, `Failed to read journal record for scope "${scopeKey}".`, scopeKey)
  }
}

async function commitCasMutation(
  storage: CasKeyValueStorageLike,
  scopeKey: string,
  expectedRevision: string | null,
  value: string | null,
  options: CasKeyValueMutationOptions,
  conflictDetail: {
    readonly existingAttemptId?: string | undefined
    readonly existingStatus?: JournalRecord['status'] | undefined
  },
): Promise<void> {
  let committed: boolean
  try {
    committed = await storage.cas(scopeKey, expectedRevision, value, options)
  } catch (caught: unknown) {
    wrapCasStorageError(
      caught,
      `Failed to commit CAS journal mutation for scope "${scopeKey}".`,
      scopeKey,
    )
  }
  if (!committed) {
    throw new AttemptConflictError(
      `Server-side CAS revision conflict on scope "${scopeKey}" (expected revision "${expectedRevision ?? 'none'}").`,
      {
        scopeKey,
        existingAttemptId: conflictDetail.existingAttemptId,
        existingStatus: conflictDetail.existingStatus,
        expectedRevision: expectedRevision ?? undefined,
      },
    )
  }
}

/**
 * Creates a `JournalStore` backed by server-side atomic revision CAS and native prefix listing.
 *
 * Unlike `createKeyValueJournalStore`, `read()` and `list()` run directly against the backend
 * without acquiring a Gateway/Web lock or maintaining a secondary key index, while `claim()`,
 * `settle()`, and `clear()` execute with explicit lock fencing and server-side revision CAS.
 *
 * @public
 */
export function createCasKeyValueJournalStore(
  options: CasKeyValueJournalStoreOptions,
): JournalStore {
  const { storage } = options
  const lockPrefix = options.lockPrefix ?? DEFAULT_LOCK_PREFIX
  const durability: DurabilityTier = options.durability ?? 'strict'
  const fallbackMutex = new KeyedMutex()
  const fallbackCounts = new Map<string, number>()
  const ownership = createLockManagerDispatchOwnership({
    locks: () => resolveLocks(options.locks),
    lockPrefix: `${lockPrefix}dispatch.`,
    fallbackCounts: () => getFallbackOwnershipFor(storage, fallbackCounts),
  })

  const runFencedWrite = <T>(
    scopeKey: string,
    work: (fence: DispatchLockFence | undefined) => Promise<T>,
  ): Promise<T> => {
    const mutex = getMutexFor(storage, fallbackMutex)
    return mutex.run(scopeKey, async () => {
      const locks = resolveLocks(options.locks)
      if (locks !== undefined) {
        const lockName = `${lockPrefix}${scopeKey}`
        return locks.request(lockName, { ifAvailable: false }, async (lock) => {
          if (lock === null || lock === undefined) {
            throw new CheckpointWriteError(
              `Exclusive lock acquisition denied for scope "${scopeKey}".`,
              { scopeKey },
            )
          }
          return work(extractDispatchLockFence(lock, lockName))
        })
      }
      return work(undefined)
    })
  }

  return {
    durability,
    ownership,
    async read<Payload = unknown, Output = unknown>(
      scopeKey: string,
    ): Promise<JournalRecord<Payload, Output> | null> {
      assertValidScopeKey(scopeKey)
      const entry = await readCasEntry(storage, scopeKey)
      return decodeStoredRecord<Payload, Output>(scopeKey, entry?.value ?? null)
    },
    async list<Payload = unknown, Output = unknown>(
      prefix = '',
    ): Promise<readonly JournalRecord<Payload, Output>[]> {
      let entries: readonly CasKeyValueEntry[]
      try {
        entries = await storage.list(prefix)
      } catch (caught: unknown) {
        wrapCasStorageError(
          caught,
          `Failed to list journal records for prefix "${prefix}".`,
          prefix || '*',
        )
      }
      const sorted = [...entries].sort((a, b) => {
        if (a.key < b.key) {
          return -1
        }
        return a.key > b.key ? 1 : 0
      })
      const records: JournalRecord<Payload, Output>[] = []
      for (const entry of sorted) {
        if (entry.key.startsWith(prefix)) {
          const decoded = decodeStoredRecord<Payload, Output>(entry.key, entry.value)
          if (decoded !== null) {
            records.push(decoded)
          }
        }
      }
      return records
    },
    claim<Payload = unknown, Output = unknown>(
      request: ClaimRequest<Payload>,
    ): Promise<JournalRecord<Payload, Output>> {
      return runFencedWrite(request.scopeKey, async (fence) => {
        assertValidScopeKey(request.scopeKey)
        const entry = await readCasEntry(storage, request.scopeKey)
        const existing = decodeStoredRecord(request.scopeKey, entry?.value ?? null)
        const next = computeClaimRecord<Payload, Output>(existing, request)
        const encoded = serializeCheckedRecord(request.scopeKey, next)
        await commitCasMutation(
          storage,
          request.scopeKey,
          entry?.revision ?? null,
          encoded,
          { fence, attemptId: next.attemptId, nextRevision: next.revision },
          { existingAttemptId: existing?.attemptId, existingStatus: existing?.status },
        )
        return next
      })
    },
    settle<Payload = unknown, Output = unknown>(
      request: SettleRequest<Output>,
    ): Promise<JournalRecord<Payload, Output>> {
      return runFencedWrite(request.scopeKey, async (fence) => {
        assertValidScopeKey(request.scopeKey)
        const entry = await readCasEntry(storage, request.scopeKey)
        const existing = decodeStoredRecord(request.scopeKey, entry?.value ?? null)
        const next = computeSettledRecord<Payload, Output>(existing, request)
        const encoded = serializeCheckedRecord(request.scopeKey, next)
        await commitCasMutation(
          storage,
          request.scopeKey,
          entry?.revision ?? null,
          encoded,
          { fence, attemptId: next.attemptId, nextRevision: next.revision },
          { existingAttemptId: existing?.attemptId, existingStatus: existing?.status },
        )
        return next
      })
    },
    clear(
      scopeKey: string,
      expectedRevision: string,
      clearOptions?: ClearRecordOptions,
    ): Promise<void> {
      return runFencedWrite(scopeKey, async (fence) => {
        assertValidScopeKey(scopeKey)
        const entry = await readCasEntry(storage, scopeKey)
        const existing = decodeStoredRecord(scopeKey, entry?.value ?? null)
        assertCanClearRecord(
          scopeKey,
          existing,
          expectedRevision,
          clearOptions?.allowQuarantined === true,
        )
        await commitCasMutation(
          storage,
          scopeKey,
          entry?.revision ?? null,
          null,
          { fence },
          { existingAttemptId: existing?.attemptId, existingStatus: existing?.status },
        )
      })
    },
  }
}
