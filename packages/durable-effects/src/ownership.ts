import { CheckpointWriteError } from './errors.ts'
import { assertValidScopeKey } from './internal-utils.ts'
import type { DispatchLockFence, EffectAbortSignal, JournalDispatchOwnership } from './types.ts'

function extractLockSignal(lock: unknown): EffectAbortSignal | undefined {
  if (typeof lock !== 'object' || lock === null || !('signal' in lock)) {
    return undefined
  }
  const candidate = (lock as { readonly signal?: unknown }).signal
  if (
    typeof candidate === 'object' &&
    candidate !== null &&
    typeof (candidate as { readonly aborted?: unknown }).aborted === 'boolean'
  ) {
    return candidate as EffectAbortSignal
  }
  return undefined
}

function readNonEmptyStringProp(obj: Record<string, unknown>, key: string): string | undefined {
  const val = obj[key]
  return typeof val === 'string' && val.trim() !== '' ? val.trim() : undefined
}

function readFenceIdentifier(rec: Record<string, unknown>, key: string): string | undefined {
  const value = rec[key]
  if (value !== undefined && typeof value !== 'string') {
    throw new TypeError(`Dispatch fence ${key} must be a string.`)
  }
  return value
}

/**
 * Extracts an explicit `DispatchLockFence` from a lock object returned by `LockManager.request`
 * when the backend supplies server-fenced lease credentials (`ownerId` + `fenceToken`).
 *
 * @public
 */
export function extractDispatchLockFence(
  lock: unknown,
  fallbackLockName: string,
): DispatchLockFence | undefined {
  if (typeof lock !== 'object' || lock === null) {
    return undefined
  }
  const rec = lock as Record<string, unknown>
  const ownerId = readNonEmptyStringProp(rec, 'ownerId')
  const fenceToken = readNonEmptyStringProp(rec, 'fenceToken')
  if (ownerId === undefined || fenceToken === undefined) {
    return undefined
  }
  const lockName =
    readNonEmptyStringProp(rec, 'lockName') ??
    readNonEmptyStringProp(rec, 'name') ??
    fallbackLockName
  const scopeKey = readFenceIdentifier(rec, 'scopeKey')
  const attemptId = readFenceIdentifier(rec, 'attemptId')
  const revision = readFenceIdentifier(rec, 'revision')
  const signal = extractLockSignal(lock)
  return {
    lockName,
    ownerId,
    fenceToken,
    ...(scopeKey !== undefined ? { scopeKey } : {}),
    ...(attemptId !== undefined ? { attemptId } : {}),
    ...(revision !== undefined ? { revision } : {}),
    ...(signal !== undefined ? { signal } : {}),
  }
}

/**
 * Minimal lock manager interface accepted by backend-scoped dispatch ownership adapters.
 *
 * @public
 */
export interface DispatchLockManagerLike {
  request<T>(
    name: string,
    options: {
      readonly mode?: 'exclusive' | 'shared' | undefined
      readonly ifAvailable?: boolean | undefined
    },
    callback: (lock: unknown) => T | Promise<T>,
  ): Promise<T>
}

/**
 * Computes a collision-free, URL- and Web-Locks-safe ownership key for a single
 * `(scopeKey, attemptId)` dispatch attempt.
 *
 * @public
 */
export function dispatchOwnershipKey(scopeKey: string, attemptId: string): string {
  assertValidScopeKey(scopeKey)
  if (typeof attemptId !== 'string' || /[\uD800-\uDFFF]/u.test(attemptId)) {
    throw new CheckpointWriteError('Journal attemptId must be a well-formed string.', { scopeKey })
  }
  return `${encodeURIComponent(scopeKey)}:${encodeURIComponent(attemptId)}`
}

/**
 * Creates an exclusive in-process `JournalDispatchOwnership` port scoped to one
 * storage backend (used by single-process memory and SQLite stores, or as the fallback when
 * no cross-frame `LockManager` is available).
 *
 * @public
 */
export function createInProcessDispatchOwnership(
  backingCounts?: Map<string, number>,
): JournalDispatchOwnership {
  const active = backingCounts ?? new Map<string, number>()
  return {
    async hold<T>(
      key: string,
      work: (signal?: EffectAbortSignal, fence?: DispatchLockFence) => Promise<T>,
    ): Promise<T> {
      if ((active.get(key) ?? 0) > 0) {
        throw new CheckpointWriteError(`Exclusive dispatch ownership lock "${key}" was denied.`)
      }
      active.set(key, 1)
      try {
        return await work(undefined, undefined)
      } finally {
        active.delete(key)
      }
    },
    isHeld(key: string): boolean {
      return (active.get(key) ?? 0) > 0
    },
  }
}

/**
 * Options for `createLockManagerDispatchOwnership`.
 *
 * @public
 */
export interface LockManagerDispatchOwnershipOptions {
  readonly locks: () => DispatchLockManagerLike | undefined
  readonly lockPrefix: string
  /** Optional fallback in-process ownership map resolver used only when `locks()` is unavailable. */
  readonly fallbackCounts?: (() => Map<string, number>) | undefined
}

/**
 * Creates a backend-scoped `JournalDispatchOwnership` port backed by Web Locks or Gateway leases.
 *
 * - When a `LockManager` is available, `hold()` holds an exclusive named lock for the lifetime
 *   of the dispatch callback (automatically releasing on completion or tab crash), and `isHeld()`
 *   probes `{ mode: 'exclusive', ifAvailable: true }` so separate handles, wrappers, frames, and
 *   tabs observe active ownership without any global in-process `WeakMap`.
 * - When no `LockManager` is available, falls back to the backend-scoped in-process map.
 *
 * @public
 */
export function createLockManagerDispatchOwnership(
  options: LockManagerDispatchOwnershipOptions,
): JournalDispatchOwnership {
  const handleCounts = new Map<string, number>()
  const handleLocal = createInProcessDispatchOwnership(handleCounts)

  return {
    hold<T>(
      key: string,
      work: (signal?: EffectAbortSignal, fence?: DispatchLockFence) => Promise<T>,
    ): Promise<T> {
      const locks = options.locks()
      if (locks !== undefined) {
        const lockName = `${options.lockPrefix}${key}`
        return locks.request(lockName, { mode: 'exclusive', ifAvailable: false }, async (lock) => {
          if (lock === null || lock === undefined) {
            throw new CheckpointWriteError(
              `Exclusive dispatch ownership lock "${lockName}" was denied.`,
            )
          }
          const lockSignal = extractLockSignal(lock)
          const lockFence = extractDispatchLockFence(lock, lockName)
          return handleLocal.hold(key, () => work(lockSignal, lockFence))
        })
      }
      const fallbackMap = options.fallbackCounts?.()
      if (fallbackMap !== undefined) {
        return createInProcessDispatchOwnership(fallbackMap).hold(key, work)
      }
      return handleLocal.hold(key, work)
    },
    async isHeld(key: string): Promise<boolean> {
      if (handleLocal.isHeld(key)) {
        return true
      }
      const locks = options.locks()
      if (locks !== undefined) {
        return locks.request(
          `${options.lockPrefix}${key}`,
          { mode: 'exclusive', ifAvailable: true },
          (lock) => lock === null || lock === undefined,
        )
      }
      const fallbackMap = options.fallbackCounts?.()
      return fallbackMap !== undefined && (fallbackMap.get(key) ?? 0) > 0
    },
  }
}
