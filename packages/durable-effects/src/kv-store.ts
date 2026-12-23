import { KeyedMutex } from './async-mutex.ts'
import {
  adaptCasKeyValueStorageToCasKv,
  computeOpaqueCasRevision,
  type CasKv,
  type CasKvValue,
  type CasResult,
} from './cas-kv.ts'
import { createDefaultId } from './default-id.ts'
import { CheckpointWriteError } from './errors.ts'
import { createJournalStore } from './journal-store.ts'
import { createLockManagerDispatchOwnership, extractDispatchLockFence } from './ownership.ts'
import type { DispatchLockFence, DurabilityTier, JournalStore } from './types.ts'

const DEFAULT_LOCK_PREFIX = 'durable-effects.kv.'
const KV_KEY_INDEX_SUFFIX = '__durable_effects_kv_keys__'
const KV_REV_KEY_PREFIX = '__durable_effects_kv_rev__.'
let kvWriteSeq = 0

function nextKvRevision(value: string): string {
  return computeOpaqueCasRevision(value, `${(kvWriteSeq += 1)}:${createDefaultId()}`)
}

function decodeKvRevMeta(value: string, rawMeta: string | null): string {
  const hash = computeOpaqueCasRevision(value)
  if (rawMeta === null) {
    return hash
  }
  try {
    const parsed = JSON.parse(rawMeta) as Readonly<Record<string, unknown>> | null
    const rev = parsed && typeof parsed === 'object' ? parsed['revision'] : undefined
    return typeof rev === 'string' && rev !== '' && parsed?.['hash'] === hash ? rev : hash
  } catch {
    return hash
  }
}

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
  revPrefix: string,
): Promise<readonly string[]> {
  const isInternal = (key: string): boolean => key === indexKey || key.startsWith(revPrefix)
  try {
    if (typeof storage.keys === 'function') {
      const keys = await storage.keys()
      return keys.filter((key) => !isInternal(key))
    }
    const length = storage.length
    if (typeof length === 'number' && typeof storage.key === 'function') {
      const out: string[] = []
      for (let i = 0; i < length; i += 1) {
        const candidate = storage.key(i)
        if (candidate !== null && !isInternal(candidate)) {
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

async function loadKvEntry(
  storage: KeyValueStorageLike,
  key: string,
  revPrefix: string,
): Promise<CasKvValue | null> {
  const raw = await readRawFromStorage(storage, key)
  return raw === null
    ? null
    : {
        value: raw,
        revision: decodeKvRevMeta(raw, await readRawFromStorage(storage, `${revPrefix}${key}`)),
      }
}

async function commitKvEntry(
  storage: KeyValueStorageLike,
  scopeKey: string,
  revPrefix: string,
  value: string | null,
  nextRevision: string | null,
  fence: DispatchLockFence | undefined,
): Promise<void> {
  const revKey = `${revPrefix}${scopeKey}`
  if (value === null || nextRevision === null) {
    await removeRawFromStorage(storage, scopeKey, fence)
    await removeRawFromStorage(storage, revKey, fence)
    return
  }
  await writeRawToStorage(storage, scopeKey, value, fence)
  const meta = JSON.stringify({ revision: nextRevision, hash: computeOpaqueCasRevision(value) })
  await writeRawToStorage(storage, revKey, meta, fence)
}

/**
 * Adapts a key-value `getItem`/`setItem`/`removeItem` backend into a `CasKv` and `'best-effort'`
 * `JournalStore` backed by `@tamesystems/durable-effects`'s proven claim/settle/clear kernel.
 *
 * Always declares `durability: 'best-effort'` because generic key-value storage lacks
 * transactional fsync/multi-tab isolation guarantees; mutations require explicit opt-in via
 * `allowBestEffortMutations: true`.
 */
function createKeyValueCasBackend(options: KeyValueJournalStoreOptions) {
  const fallbackMutex = new KeyedMutex()
  const fallbackCounts = new Map<string, number>()
  const lockPrefix = options.lockPrefix ?? DEFAULT_LOCK_PREFIX
  const indexKey = kvIndexKeyFor(lockPrefix)
  const revPrefix = `${lockPrefix}${KV_REV_KEY_PREFIX}`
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
    if (scopeKey === indexKey || scopeKey.startsWith(revPrefix)) {
      throw new CheckpointWriteError('Scope is reserved for the key-value journal catalog.', {
        scopeKey,
      })
    }
    const storage = requireStorage(scopeKey)
    return withLock(storage, scopeKey, (fence) => work(storage, fence))
  }
  const loadFromStorage = (storage: KeyValueStorageLike, key: string): Promise<CasKvValue | null> =>
    loadKvEntry(storage, key, revPrefix)
  const syncFallbackIndex = async (
    storage: KeyValueStorageLike,
    scopeKey: string,
    action: 'add' | 'remove',
  ): Promise<void> => {
    if (!hasNativeKeyEnumeration(storage)) {
      await withLock(storage, indexKey, (indexFence) =>
        updateFallbackKeyIndex(storage, indexKey, scopeKey, action, indexFence),
      )
    }
  }
  const casOnLockedStorage = async (
    storage: KeyValueStorageLike,
    scopeKey: string,
    expected: string | null,
    v: string | null,
    fence: DispatchLockFence | undefined,
  ): Promise<CasResult> => {
    const cur = (await loadFromStorage(storage, scopeKey))?.revision ?? null
    if (expected !== cur) {
      return { status: 'conflict' }
    }
    if (v !== null) {
      // A stale catalog entry can be skipped. A row missing from the catalog cannot be found.
      await syncFallbackIndex(storage, scopeKey, 'add')
    }
    const nextRevision = v === null ? null : nextKvRevision(v)
    try {
      await commitKvEntry(storage, scopeKey, revPrefix, v, nextRevision, fence)
    } catch (cause: unknown) {
      const message =
        cause instanceof Error && cause.message !== ''
          ? cause.message
          : `Failed to commit "${scopeKey}".`
      return { status: 'ambiguous' as const, message, cause }
    }
    if (v === null) {
      await syncFallbackIndex(storage, scopeKey, 'remove')
    }
    return {
      status: 'committed' as const,
      revision: nextRevision,
    }
  }
  const casKv: CasKv = {
    get: (k) => runSerialized(k, (storage) => loadFromStorage(storage, k)),
    async list(prefix = '') {
      const storage = requireStorage(prefix)
      return withLock(storage, indexKey, async () => {
        const allKeys = await enumerateStorageKeys(storage, indexKey, revPrefix)
        const matching = allKeys.filter((key) => key.startsWith(prefix)).sort()
        const records: { key: string; value: string; revision: string }[] = []
        for (const key of matching) {
          const entry = await loadFromStorage(storage, key)
          if (entry !== null) {
            records.push({ key, value: entry.value, revision: entry.revision })
          }
        }
        return records
      })
    },
    cas: (scopeKey, expected, v, opts) =>
      runSerialized(scopeKey, (storage, lockFence) =>
        casOnLockedStorage(storage, scopeKey, expected, v, opts?.fence ?? lockFence),
      ),
  }
  const createLockedKv = (
    lockedKey: string,
    storage: KeyValueStorageLike,
    lockFence: DispatchLockFence | undefined,
  ): CasKv => ({
    get: (k) => (k === lockedKey ? loadFromStorage(storage, k) : casKv.get(k)),
    list: (prefix) => casKv.list(prefix),
    cas: (k, expected, v, opts) =>
      k === lockedKey
        ? casOnLockedStorage(storage, k, expected, v, opts?.fence ?? lockFence)
        : casKv.cas(k, expected, v, opts),
  })
  const store = createJournalStore(casKv, ownership, 'best-effort', {
    withWriteLock: (k, fn) => runSerialized(k, (s, f) => fn(f, createLockedKv(k, s, f))),
  })
  return { casKv, store }
}
/** Adapts a `KeyValueStorageLike` backend into a `CasKv`. @public */
export function createKeyValueCasKv(options: KeyValueJournalStoreOptions): CasKv {
  return createKeyValueCasBackend(options).casKv
}
/** Adapts a `KeyValueStorageLike` backend into a `'best-effort'` `JournalStore`. @public */
export function createKeyValueJournalStore(options: KeyValueJournalStoreOptions): JournalStore {
  return createKeyValueCasBackend(options).store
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
      if (options.locks !== undefined && durability === 'strict') {
        throw new CheckpointWriteError(
          `Cross-tab lock manager is unavailable for strict CAS scope "${scopeKey}".`,
          { scopeKey },
        )
      }
      return work(undefined)
    })
  }

  const cas = adaptCasKeyValueStorageToCasKv(storage)
  return createJournalStore(cas, ownership, durability, { withWriteLock: runFencedWrite })
}
