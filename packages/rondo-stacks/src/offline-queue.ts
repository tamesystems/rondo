import type { OrchestrationPayload } from '@tamesystems/rondo-host'

import type { StackRuntimeEnv } from './bulk-recovery.ts'
import type { JdeOutcomeStatus } from './classify.ts'

// Opt-in deterministic FIFO offline store-and-forward queue for explicitly marked
// `offlineQueueable: true` orchestrations. Persisted via `StackRuntimeEnv.storage`
// (`expo-sqlite` WAL+FULL on mobile, `sessionStorage` on web). Never silently swallows
// JD Edwards rejections: failures and uncertain replies transition to `conflict` so
// operators can inspect the JDE error and explicitly retry or discard.

const OFFLINE_QUEUE_PREFIX = 'e1-stacks.offline-queue.'
const MAX_OFFLINE_QUEUE_ITEMS = 200
const INTERRUPTED_DISPATCH_MESSAGE =
  'Interrupted while sending to JD Edwards — verify in EnterpriseOne before retrying or discarding.'
const SETTLEMENT_WRITE_ERROR_MESSAGE =
  'Confirmed by JD Edwards, but failed to update the local outbox — verify in EnterpriseOne before retrying.'

export type OfflineQueueStatus = 'queued' | 'syncing' | 'dispatching' | 'conflict'

export interface OfflineQueueEntry {
  readonly id: string
  readonly specId: string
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

function parseQueue(raw: string | null): readonly OfflineQueueEntry[] {
  if (raw === null || raw.trim() === '') {
    return []
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      return []
    }
    return parsed
      .filter(isOfflineEntry)
      .slice(0, MAX_OFFLINE_QUEUE_ITEMS)
      .map(normalizePersistedEntry)
  } catch {
    return []
  }
}

export async function readOfflineQueueAsync(
  specId: string,
  env: StackRuntimeEnv,
): Promise<readonly OfflineQueueEntry[]> {
  const storage = env.storage()
  if (storage === undefined || specId.trim() === '') {
    return []
  }
  return parseQueue(await storage.getItem(queueStorageKey(specId)))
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

/** Appends a mutation entry to the durable FIFO outbox. */
export async function enqueueOfflineMutationAsync(
  entry: Omit<OfflineQueueEntry, 'status' | 'attempts'>,
  env: StackRuntimeEnv,
): Promise<readonly OfflineQueueEntry[]> {
  const existing = await readOfflineQueueAsync(entry.specId, env)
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
}

/** Discards a single entry (e.g. after operator resolves a JDE rejection). */
export async function discardOfflineEntryAsync(
  specId: string,
  entryId: string,
  env: StackRuntimeEnv,
): Promise<readonly OfflineQueueEntry[]> {
  const existing = await readOfflineQueueAsync(specId, env)
  const next = existing.filter((entry) => entry.id !== entryId)
  await writeOfflineQueueAsync(specId, next, env)
  return next
}

/** Marks a conflicted entry back to `queued` so the next sync retries it explicitly. */
export async function requeueOfflineEntryAsync(
  specId: string,
  entryId: string,
  env: StackRuntimeEnv,
): Promise<readonly OfflineQueueEntry[]> {
  const existing = await readOfflineQueueAsync(specId, env)
  const next = existing.map((entry) =>
    entry.id === entryId
      ? { ...entry, status: 'queued' as const, attemptId: undefined, lastError: undefined }
      : entry,
  )
  await writeOfflineQueueAsync(specId, next, env)
  return next
}

async function persistEntryDispatching(
  specId: string,
  queue: OfflineQueueEntry[],
  index: number,
  entry: OfflineQueueEntry,
  env: StackRuntimeEnv,
): Promise<OfflineQueueEntry> {
  const nextAttempts = entry.attempts + 1
  const attemptId = `${entry.id}:${nextAttempts}:${env.now()}`
  const dispatching: OfflineQueueEntry = {
    ...entry,
    status: 'dispatching',
    attempts: nextAttempts,
    attemptId,
  }
  queue[index] = dispatching
  await writeOfflineQueueAsync(specId, queue, env)
  return dispatching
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
 * settlement writes never auto-replay an already-dispatched mutation. Removes entries
 * only when JD Edwards explicitly returns `success` and local persistence succeeds;
 * stops and marks `conflict` on any `failure`, `unknown`, or settlement write failure.
 */
export async function flushOfflineQueueAsync(
  specId: string,
  env: StackRuntimeEnv,
  execute: (
    entry: OfflineQueueEntry,
  ) => Promise<{ readonly status: JdeOutcomeStatus; readonly message: string }>,
): Promise<OfflineSyncResult> {
  const queue = [...(await readOfflineQueueAsync(specId, env))]
  let synced = 0
  let conflicts = 0

  for (let i = 0; i < queue.length;) {
    const entry = queue[i]
    if (entry === undefined) {
      break
    }
    if (entry.status === 'conflict') {
      // Preserve FIFO head-of-line barrier: do not advance past an unresolved conflict.
      break
    }
    if (entry.status !== 'queued') {
      i += 1
      continue
    }
    const dispatching = await persistEntryDispatching(specId, queue, i, entry, env)
    const result = await runOfflineAttempt(dispatching, execute)
    if (result.status === 'success') {
      const remainingAfterSuccess = queue.filter((_, idx) => idx !== i)
      try {
        await writeOfflineQueueAsync(specId, remainingAfterSuccess, env)
        queue.splice(i, 1)
        synced += 1
      } catch {
        // Storage still holds `dispatching` (which normalizes to `conflict` on reload);
        // never auto-replay a confirmed mutation when local removal fails.
        queue[i] = {
          ...dispatching,
          status: 'conflict',
          lastError: SETTLEMENT_WRITE_ERROR_MESSAGE,
        }
        conflicts += 1
        break
      }
    } else {
      queue[i] = {
        ...dispatching,
        status: 'conflict',
        lastError: result.message,
      }
      conflicts += 1
      await writeOfflineQueueAsync(specId, queue, env)
      // Preserve FIFO ordering: halt remaining dependent entries until operator resolves conflict.
      break
    }
  }

  return { synced, conflicts, remaining: queue }
}
