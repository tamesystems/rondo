import type { OrchestrationPayload } from '@tamesystems/rondo-host'

import type { StackRuntimeEnv } from './bulk-recovery.ts'
import type { JdeOutcomeStatus } from './classify.ts'

// Opt-in deterministic FIFO offline store-and-forward queue for explicitly marked
// `offlineQueueable: true` orchestrations. Persisted via `StackRuntimeEnv.storage`
// (`expo-sqlite` WAL+FULL on mobile, `sessionStorage` on web). Never silently swallows
// JD Edwards rejections: failures and uncertain replies transition to `conflict` so
// operators can inspect the JDE error and explicitly retry or discard.

const OFFLINE_QUEUE_PREFIX = 'e1-stacks.offline-queue.'
const OFFLINE_QUEUE_RMW_LOCK_PREFIX = 'e1-stacks.offline-queue-rmw.'
const MAX_OFFLINE_QUEUE_ITEMS = 200
const INTERRUPTED_DISPATCH_MESSAGE =
  'Interrupted while sending to JD Edwards — verify in EnterpriseOne before retrying or discarding.'
const SETTLEMENT_WRITE_ERROR_MESSAGE =
  'Confirmed by JD Edwards, but failed to update the local outbox — verify in EnterpriseOne before retrying.'

const inProcessQueueTails = new Map<string, Promise<unknown>>()

async function withOfflineQueueRmwLock<T>(
  specId: string,
  env: StackRuntimeEnv,
  task: () => Promise<T>,
): Promise<T> {
  const lockKey = `${OFFLINE_QUEUE_RMW_LOCK_PREFIX}${specId}`
  const runUnderWebLock = async (): Promise<T> => {
    const locks = env.locks()
    if (locks === undefined) {
      return task()
    }
    return locks.request(lockKey, { ifAvailable: false }, async () => task())
  }
  const prev = inProcessQueueTails.get(lockKey) ?? Promise.resolve()
  const next = prev.catch(() => undefined).then(runUnderWebLock)
  const tail = next.catch(() => undefined)
  inProcessQueueTails.set(lockKey, tail)
  try {
    return await next
  } finally {
    if (inProcessQueueTails.get(lockKey) === tail) {
      inProcessQueueTails.delete(lockKey)
    }
  }
}

export type OfflineQueueStatus = 'queued' | 'syncing' | 'dispatching' | 'conflict'

export interface OfflineQueueEntry {
  readonly id: string
  readonly specId: string
  readonly ownerIdentity?: string | undefined
  readonly bindingKey: string
  readonly orchestration: string
  readonly label: string
  readonly resolvedInputs: Readonly<Record<string, unknown>>
  readonly payload: OrchestrationPayload
  readonly inputsSummary: string
  readonly createdAt: number
  readonly status: OfflineQueueStatus
  readonly attempts: number
  readonly attemptId?: string | undefined
  readonly lastError?: string | undefined
}

export interface OfflineSyncResult {
  readonly synced: number
  readonly conflicts: number
  readonly remaining: readonly OfflineQueueEntry[]
}

function queueStorageKey(specId: string): string {
  return `${OFFLINE_QUEUE_PREFIX}${specId}`
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isOfflineEntry(raw: unknown): raw is OfflineQueueEntry {
  if (!isPlainRecord(raw)) {
    return false
  }
  return (
    typeof raw.id === 'string' &&
    typeof raw.specId === 'string' &&
    typeof raw.bindingKey === 'string' &&
    typeof raw.orchestration === 'string' &&
    typeof raw.label === 'string' &&
    typeof raw.createdAt === 'number' &&
    (raw.status === 'queued' ||
      raw.status === 'syncing' ||
      raw.status === 'dispatching' ||
      raw.status === 'conflict')
  )
}

function normalizePersistedEntry(entry: OfflineQueueEntry): OfflineQueueEntry {
  if (entry.status === 'dispatching' || entry.status === 'syncing') {
    return {
      ...entry,
      status: 'conflict',
      lastError: entry.lastError ?? INTERRUPTED_DISPATCH_MESSAGE,
    }
  }
  return entry
}

function parseRawQueue(raw: string | null): readonly OfflineQueueEntry[] {
  if (raw === null || raw.trim() === '') {
    return []
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      return []
    }
    return parsed.filter(isOfflineEntry).slice(0, MAX_OFFLINE_QUEUE_ITEMS)
  } catch {
    return []
  }
}

async function readRawOfflineQueueAsync(
  specId: string,
  env: StackRuntimeEnv,
): Promise<readonly OfflineQueueEntry[]> {
  const storage = env.storage()
  if (storage === undefined || specId.trim() === '') {
    return []
  }
  return parseRawQueue(await storage.getItem(queueStorageKey(specId)))
}

export async function readOfflineQueueAsync(
  specId: string,
  env: StackRuntimeEnv,
): Promise<readonly OfflineQueueEntry[]> {
  const rawEntries = await readRawOfflineQueueAsync(specId, env)
  return rawEntries.map(normalizePersistedEntry)
}

async function writeOfflineQueueAsync(
  specId: string,
  entries: readonly OfflineQueueEntry[],
  env: StackRuntimeEnv,
): Promise<void> {
  const storage = env.storage()
  if (storage === undefined || specId.trim() === '') {
    return
  }
  if (entries.length === 0) {
    await storage.removeItem(queueStorageKey(specId))
    return
  }
  await storage.setItem(
    queueStorageKey(specId),
    JSON.stringify(entries.slice(0, MAX_OFFLINE_QUEUE_ITEMS)),
  )
}

/** Appends a mutation entry to the durable FIFO outbox under a serialized read-modify-write lock. */
export async function enqueueOfflineMutationAsync(
  entry: Omit<OfflineQueueEntry, 'status' | 'attempts'>,
  env: StackRuntimeEnv,
): Promise<readonly OfflineQueueEntry[]> {
  return withOfflineQueueRmwLock(entry.specId, env, async () => {
    const existing = await readRawOfflineQueueAsync(entry.specId, env)
    if (existing.length >= MAX_OFFLINE_QUEUE_ITEMS) {
      throw new Error(
        `Offline outbox reached the ${MAX_OFFLINE_QUEUE_ITEMS}-item limit. Sync queued items before adding more.`,
      )
    }
    const next: readonly OfflineQueueEntry[] = [
      ...existing,
      { ...entry, status: 'queued', attempts: 0 },
    ]
    await writeOfflineQueueAsync(entry.specId, next, env)
    return next
  })
}

/** Discards a single entry (e.g. after operator resolves a JDE rejection). */
export async function discardOfflineEntryAsync(
  specId: string,
  entryId: string,
  env: StackRuntimeEnv,
): Promise<readonly OfflineQueueEntry[]> {
  return withOfflineQueueRmwLock(specId, env, async () => {
    const existing = await readOfflineQueueAsync(specId, env)
    const next = existing.filter((entry) => entry.id !== entryId)
    await writeOfflineQueueAsync(specId, next, env)
    return next
  })
}

/** Marks a conflicted entry back to `queued` so the next sync retries it explicitly. */
export async function requeueOfflineEntryAsync(
  specId: string,
  entryId: string,
  env: StackRuntimeEnv,
): Promise<readonly OfflineQueueEntry[]> {
  return withOfflineQueueRmwLock(specId, env, async () => {
    const existing = await readOfflineQueueAsync(specId, env)
    const next = existing.map((entry) =>
      entry.id === entryId
        ? { ...entry, status: 'queued' as const, attemptId: undefined, lastError: undefined }
        : entry,
    )
    await writeOfflineQueueAsync(specId, next, env)
    return next
  })
}

async function claimHeadQueuedEntry(
  specId: string,
  env: StackRuntimeEnv,
): Promise<
  | { readonly kind: 'claimed'; readonly entry: OfflineQueueEntry }
  | { readonly kind: 'halted'; readonly remaining: readonly OfflineQueueEntry[] }
> {
  return withOfflineQueueRmwLock(specId, env, async () => {
    const live = [...(await readOfflineQueueAsync(specId, env))]
    const head = live.find((item) => item.status === 'conflict' || item.status === 'queued')
    if (head === undefined || head.status === 'conflict') {
      return { kind: 'halted', remaining: live }
    }
    const nextAttempts = head.attempts + 1
    const attemptId = `${head.id}:${nextAttempts}:${env.now()}`
    const dispatching: OfflineQueueEntry = {
      ...head,
      status: 'dispatching',
      attempts: nextAttempts,
      attemptId,
    }
    const updated = live.map((item) => (item.id === head.id ? dispatching : item))
    await writeOfflineQueueAsync(specId, updated, env)
    return { kind: 'claimed', entry: dispatching }
  })
}

async function settleEntrySuccessById(
  specId: string,
  dispatching: OfflineQueueEntry,
  env: StackRuntimeEnv,
): Promise<{ readonly ok: boolean; readonly remaining: readonly OfflineQueueEntry[] }> {
  return withOfflineQueueRmwLock(specId, env, async () => {
    const live = await readRawOfflineQueueAsync(specId, env)
    const remainingAfterSuccess = live.filter((item) => item.id !== dispatching.id)
    try {
      await writeOfflineQueueAsync(specId, remainingAfterSuccess, env)
      return { ok: true, remaining: remainingAfterSuccess }
    } catch {
      const conflicted: OfflineQueueEntry = {
        ...dispatching,
        status: 'conflict',
        lastError: SETTLEMENT_WRITE_ERROR_MESSAGE,
      }
      return {
        ok: false,
        remaining: live.map((item) => (item.id === dispatching.id ? conflicted : item)),
      }
    }
  })
}

async function settleEntryConflictById(
  specId: string,
  dispatching: OfflineQueueEntry,
  lastError: string,
  env: StackRuntimeEnv,
): Promise<readonly OfflineQueueEntry[]> {
  return withOfflineQueueRmwLock(specId, env, async () => {
    const live = await readRawOfflineQueueAsync(specId, env)
    const conflicted: OfflineQueueEntry = {
      ...dispatching,
      status: 'conflict',
      lastError,
    }
    const updated = live.map((item) => (item.id === dispatching.id ? conflicted : item))
    await writeOfflineQueueAsync(specId, updated, env)
    return updated
  })
}

async function runOfflineAttempt(
  entry: OfflineQueueEntry,
  execute: (
    entry: OfflineQueueEntry,
  ) => Promise<{ readonly status: JdeOutcomeStatus; readonly message: string }>,
): Promise<{ readonly status: JdeOutcomeStatus; readonly message: string }> {
  try {
    return await execute(entry)
  } catch (caught: unknown) {
    return {
      status: 'unknown',
      message: caught instanceof Error ? caught.message : String(caught),
    }
  }
}

/**
 * Drains queued offline entries in deterministic FIFO order.
 * Persists `status: 'dispatching'` before invoking JD Edwards so crashes or failed
 * settlement writes never auto-replay an already-dispatched mutation. Re-reads live
 * storage on settlement and updates strictly by entry `id` under a serialized RMW lock
 * so concurrent enqueues while AIS is in flight are never overwritten or lost.
 */
export async function flushOfflineQueueAsync(
  specId: string,
  env: StackRuntimeEnv,
  execute: (
    entry: OfflineQueueEntry,
  ) => Promise<{ readonly status: JdeOutcomeStatus; readonly message: string }>,
): Promise<OfflineSyncResult> {
  let synced = 0
  let conflicts = 0
  let remaining: readonly OfflineQueueEntry[] = []

  while (true) {
    const claim = await claimHeadQueuedEntry(specId, env)
    if (claim.kind === 'halted') {
      remaining = claim.remaining
      break
    }
    const dispatching = claim.entry
    const result = await runOfflineAttempt(dispatching, execute)
    if (result.status === 'success') {
      const settled = await settleEntrySuccessById(specId, dispatching, env)
      remaining = settled.remaining
      if (settled.ok) {
        synced += 1
      } else {
        conflicts += 1
        break
      }
    } else {
      remaining = await settleEntryConflictById(specId, dispatching, result.message, env)
      conflicts += 1
      break
    }
  }

  return { synced, conflicts, remaining }
}
