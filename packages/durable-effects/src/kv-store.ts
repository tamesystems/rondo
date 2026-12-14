import { AttemptConflictError, CheckpointWriteError } from './errors.ts'
import {
  KeyedMutex,
  assertCanClearRecord,
  assertValidScopeKey,
  computeClaimRecord,
  computeSettledRecord,
  isBlockingStatus,
  serializeCheckedRecord,
} from './internal-utils.ts'
import { createLockManagerDispatchOwnership } from './ownership.ts'
import {
  decodeJournalRecord,
  type ClaimRequest,
  type ClearRecordOptions,
  type JournalRecord,
  type JournalStore,
  type SettleRequest,
} from './types.ts'

const DEFAULT_LOCK_PREFIX = 'durable-effects.kv.'

/**
 * Minimal synchronous or asynchronous key-value storage port accepted by
 * `createKeyValueJournalStore`.
 *
 * @public
 */
export interface KeyValueStorageLike {
  getItem(key: string): string | null | Promise<string | null>
  setItem(key: string, value: string): void | Promise<void>
  removeItem(key: string): void | Promise<void>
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
 * Optional decoder invoked before `decodeJournalRecord` for non-null raw strings so callers
 * can upgrade legacy pre-v1 records without duplicating `JournalStore` state transitions.
 * Return `null` to fall through to standard `decodeJournalRecord` (which fail-closed quarantines
 * corrupt or unsupported-version payloads).
 *
 * @public
 */
export type LegacyJournalRecordDecoder = (
  scopeKey: string,
  rawJson: string,
) => JournalRecord<unknown, unknown> | null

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
  /** Optional legacy format decoder invoked before `decodeJournalRecord`. */
  readonly legacyDecode?: LegacyJournalRecordDecoder | undefined
}

// Share one KeyedMutex and fallback ownership map per underlying storage object so separate
// `createKeyValueJournalStore` handles pointing at the same backing storage coordinate safely.
const storageMutexes = new WeakMap<object, KeyedMutex>()
const storageFallbackOwnership = new WeakMap<object, Map<string, number>>()

function getFallbackOwnershipFor(
  storage: KeyValueStorageLike | undefined,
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

function getMutexFor(storage: KeyValueStorageLike | undefined, fallback: KeyedMutex): KeyedMutex {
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
): Promise<void> {
  try {
    await storage.setItem(scopeKey, encoded)
  } catch (cause: unknown) {
    throw new CheckpointWriteError(`Failed to write journal record for scope "${scopeKey}".`, {
      scopeKey,
      cause,
    })
  }
}

async function removeRawFromStorage(storage: KeyValueStorageLike, scopeKey: string): Promise<void> {
  try {
    await storage.removeItem(scopeKey)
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
  legacyDecode: LegacyJournalRecordDecoder | undefined,
): JournalRecord<Payload, Output> | null {
  if (raw === null) {
    return null
  }
  if (legacyDecode !== undefined) {
    const upgraded = legacyDecode(scopeKey, raw)
    if (upgraded !== null) {
      return upgraded as JournalRecord<Payload, Output>
    }
  }
  return decodeJournalRecord<Payload, Output>(scopeKey, raw)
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
  const legacyDecode = options.legacyDecode
  const ownership = createLockManagerDispatchOwnership({
    locks: () => resolveLocks(options.locks),
    lockPrefix: `${lockPrefix}dispatch.`,
    fallbackCounts: () => getFallbackOwnershipFor(resolveStorage(options.storage), fallbackCounts),
  })

  const runSerialized = <T>(
    scopeKey: string,
    work: (storage: KeyValueStorageLike | undefined) => Promise<T>,
  ): Promise<T> => {
    const initialStorage = resolveStorage(options.storage)
    const mutex = getMutexFor(initialStorage, fallbackMutex)
    return mutex.run(scopeKey, async () => {
      const locks = resolveLocks(options.locks)
      const execute = (): Promise<T> => work(resolveStorage(options.storage))
      if (locks !== undefined) {
        return locks.request(`${lockPrefix}${scopeKey}`, { ifAvailable: false }, async () =>
          execute(),
        )
      }
      return execute()
    })
  }

  return {
    durability: 'best-effort',
    ownership,
    read<Payload = unknown, Output = unknown>(
      scopeKey: string,
    ): Promise<JournalRecord<Payload, Output> | null> {
      return runSerialized(scopeKey, async (storage) => {
        assertValidScopeKey(scopeKey)
        if (storage === undefined) {
          return null
        }
        const raw = await readRawFromStorage(storage, scopeKey)
        return decodeStoredRecord<Payload, Output>(scopeKey, raw, legacyDecode)
      })
    },
    claim<Payload = unknown, Output = unknown>(
      request: ClaimRequest<Payload>,
    ): Promise<JournalRecord<Payload, Output>> {
      return runSerialized(request.scopeKey, async (storage) => {
        assertValidScopeKey(request.scopeKey)
        if (storage === undefined) {
          throw new CheckpointWriteError('No checkpoint storage configured.', {
            scopeKey: request.scopeKey,
          })
        }
        const raw = await readRawFromStorage(storage, request.scopeKey)
        const existing = decodeStoredRecord(request.scopeKey, raw, legacyDecode)
        const next = computeClaimRecord<Payload, Output>(existing, request)
        const encoded = serializeCheckedRecord(request.scopeKey, next)
        await writeRawToStorage(storage, request.scopeKey, encoded)
        return next
      })
    },
    settle<Payload = unknown, Output = unknown>(
      request: SettleRequest<Output>,
    ): Promise<JournalRecord<Payload, Output>> {
      return runSerialized(request.scopeKey, async (storage) => {
        assertValidScopeKey(request.scopeKey)
        if (storage === undefined) {
          throw new CheckpointWriteError('No checkpoint storage configured.', {
            scopeKey: request.scopeKey,
          })
        }
        const raw = await readRawFromStorage(storage, request.scopeKey)
        const existing = decodeStoredRecord(request.scopeKey, raw, legacyDecode)
        const next = computeSettledRecord<Payload, Output>(existing, request)
        const encoded = serializeCheckedRecord(request.scopeKey, next)
        await writeRawToStorage(storage, request.scopeKey, encoded)
        return next
      })
    },
    clear(
      scopeKey: string,
      expectedRevision: string,
      clearOptions?: ClearRecordOptions,
    ): Promise<void> {
      return runSerialized(scopeKey, async (storage) => {
        assertValidScopeKey(scopeKey)
        if (storage === undefined) {
          throw new CheckpointWriteError('No checkpoint storage configured.', { scopeKey })
        }
        const raw = await readRawFromStorage(storage, scopeKey)
        const existing = decodeStoredRecord(scopeKey, raw, legacyDecode)
        assertCanClearRecord(
          scopeKey,
          existing,
          expectedRevision,
          clearOptions?.allowQuarantined === true,
        )
        await removeRawFromStorage(storage, scopeKey)
      })
    },
  }
}

/**
 * Wraps a primary `JournalStore` with a read/admission/recovery fallback `legacy` store so
 * unresolved or quarantined legacy records continue to block new claims and resolve cleanly
 * through the exact same `JournalStore` and dispatch ownership port.
 *
 * @public
 */
export function createLayeredJournalStore(
  primary: JournalStore,
  legacy: JournalStore,
): JournalStore {
  return {
    get durability() {
      return primary.durability
    },
    get ownership() {
      return primary.ownership
    },
    async read<Payload = unknown, Output = unknown>(
      scopeKey: string,
    ): Promise<JournalRecord<Payload, Output> | null> {
      const found = await primary.read<Payload, Output>(scopeKey)
      if (found !== null) {
        return found
      }
      return legacy.read<Payload, Output>(scopeKey)
    },
    async claim<Payload = unknown, Output = unknown>(
      request: ClaimRequest<Payload>,
    ): Promise<JournalRecord<Payload, Output>> {
      const legacyRecord = await legacy.read(request.scopeKey)
      if (legacyRecord !== null && isBlockingStatus(legacyRecord.status)) {
        throw new AttemptConflictError(
          `Scope "${request.scopeKey}" is locked by unresolved legacy ${legacyRecord.status} attempt "${legacyRecord.attemptId}".`,
          {
            scopeKey: request.scopeKey,
            existingAttemptId: legacyRecord.attemptId,
            existingStatus: legacyRecord.status,
            expectedRevision: request.expectedRevision,
            actualRevision: legacyRecord.revision,
          },
        )
      }
      return primary.claim<Payload, Output>(request)
    },
    async settle<Payload = unknown, Output = unknown>(
      request: SettleRequest<Output>,
    ): Promise<JournalRecord<Payload, Output>> {
      const found = await primary.read(request.scopeKey)
      if (found !== null) {
        return primary.settle<Payload, Output>(request)
      }
      const legacyRecord = await legacy.read(request.scopeKey)
      if (legacyRecord !== null) {
        return legacy.settle<Payload, Output>(request)
      }
      return primary.settle<Payload, Output>(request)
    },
    async clear(
      scopeKey: string,
      expectedRevision: string,
      clearOptions?: ClearRecordOptions,
    ): Promise<void> {
      const found = await primary.read(scopeKey)
      if (found !== null) {
        await primary.clear(scopeKey, expectedRevision, clearOptions)
        return
      }
      const legacyRecord = await legacy.read(scopeKey)
      if (legacyRecord !== null) {
        await legacy.clear(scopeKey, expectedRevision, clearOptions)
        return
      }
      await primary.clear(scopeKey, expectedRevision, clearOptions)
    },
  }
}
