import {
  AttemptConflictError,
  attestAttempt,
  isBlockingStatus,
  runDurableEffect,
  type ClaimedAttempt,
  type DispatchResult,
  type JournalRecordStatus,
  type JournalStore,
} from '@tamesystems/durable-effects'
import type { OrchestrationPayload } from '@tamesystems/rondo-host'

import type { StackRuntimeEnv } from './bulk-recovery.ts'
import { classifyThrown, isThrownNotSentRejection, type JdeOutcomeStatus } from './classify.ts'
import {
  createStackMutationJournalStore,
  createUniqueToken,
} from './mutation-checkpoint-journal.ts'

// Opt-in deterministic FIFO offline store-and-forward queue for explicitly marked
// `offlineQueueable: true` orchestrations, converged onto `@tamesystems/durable-effects`.
// Every flushed entry claims a durable `JournalRecord` BEFORE hitting JD Edwards, upgrades
// legacy `dispatching|syncing|conflict` statuses fail-closed on read, and quarantines corrupt
// persisted outbox blobs instead of silently dropping queued writes.

const OFFLINE_QUEUE_PREFIX = 'e1-stacks.offline-queue.'
const OFFLINE_ENTRY_SCOPE_PREFIX = 'e1-stacks.offline-entry.'
const OFFLINE_QUEUE_RMW_LOCK_PREFIX = 'e1-stacks.offline-queue-rmw.'
const MAX_OFFLINE_QUEUE_ITEMS = 200
const INTERRUPTED_DISPATCH_MESSAGE =
  'Interrupted while sending to JD Edwards — verify in EnterpriseOne before retrying or discarding.'
const SETTLEMENT_WRITE_ERROR_MESSAGE =
  'Confirmed by JD Edwards, but failed to update the local outbox — verify in EnterpriseOne before retrying.'
const CORRUPT_QUEUE_MESSAGE =
  'Offline outbox record could not be parsed. Verify queued transactions in JD Edwards before discarding or syncing.'

const inProcessQueueTails = new Map<string, Promise<unknown>>()

export function offlineEntryScopeKey(specId: string, entryId: string): string {
  return `${OFFLINE_ENTRY_SCOPE_PREFIX}${specId}.${entryId}`
}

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

/**
 * Offline outbox entry lifecycle aligned directly with `@tamesystems/durable-effects`
 * `JournalRecordStatus` plus pre-claim `'queued'`.
 */
export type OfflineQueueStatus =
  | 'queued'
  | Extract<JournalRecordStatus, 'pending' | 'rejected' | 'uncertain' | 'quarantined'>

/** True when an offline entry blocks FIFO sync until explicitly retried or discarded. */
export function isOfflineConflictStatus(status: OfflineQueueStatus): boolean {
  return status === 'rejected' || status === 'uncertain' || status === 'quarantined'
}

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
  readonly scopeKey?: string | undefined
  readonly attemptId?: string | undefined
  readonly revision?: string | undefined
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

function normalizeLegacyOfflineStatus(
  rawStatus: unknown,
): { readonly status: OfflineQueueStatus; readonly interrupted: boolean } | undefined {
  if (rawStatus === 'queued') {
    return { status: 'queued', interrupted: false }
  }
  if (rawStatus === 'pending' || rawStatus === 'dispatching' || rawStatus === 'syncing') {
    return { status: 'pending', interrupted: true }
  }
  if (rawStatus === 'rejected') {
    return { status: 'rejected', interrupted: false }
  }
  if (rawStatus === 'uncertain' || rawStatus === 'conflict') {
    return { status: 'uncertain', interrupted: false }
  }
  if (rawStatus === 'quarantined') {
    return { status: 'quarantined', interrupted: false }
  }
  return undefined
}

function upgradeOfflineEntry(raw: unknown): OfflineQueueEntry | undefined {
  if (!isPlainRecord(raw)) {
    return undefined
  }
  if (
    typeof raw['id'] !== 'string' ||
    typeof raw['specId'] !== 'string' ||
    typeof raw['bindingKey'] !== 'string' ||
    typeof raw['orchestration'] !== 'string' ||
    typeof raw['label'] !== 'string' ||
    typeof raw['createdAt'] !== 'number'
  ) {
    return undefined
  }
  const normalized = normalizeLegacyOfflineStatus(raw['status'])
  if (normalized === undefined) {
    return undefined
  }
  const base = raw as unknown as OfflineQueueEntry
  return {
    ...base,
    status: normalized.status,
  }
}

function normalizePersistedEntry(entry: OfflineQueueEntry): OfflineQueueEntry {
  if (entry.status === 'pending') {
    return {
      ...entry,
      status: 'uncertain',
      lastError: entry.lastError ?? INTERRUPTED_DISPATCH_MESSAGE,
    }
  }
  return entry
}

function buildQuarantinedQueueEntry(specId: string, now: number): OfflineQueueEntry {
  return {
    id: `quarantined-${specId}`,
    specId,
    bindingKey: '',
    orchestration: 'unknown',
    label: 'Corrupt offline outbox',
    resolvedInputs: {},
    payload: {},
    inputsSummary: 'Corrupt or unrecognized outbox record',
    createdAt: now,
    status: 'quarantined',
    attempts: 0,
    lastError: CORRUPT_QUEUE_MESSAGE,
  }
}

function parseRawQueue(
  specId: string,
  raw: string | null,
  now: number,
): readonly OfflineQueueEntry[] {
  if (raw === null || raw.trim() === '') {
    return []
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      return [buildQuarantinedQueueEntry(specId, now)]
    }
    const entries: OfflineQueueEntry[] = []
    for (const item of parsed.slice(0, MAX_OFFLINE_QUEUE_ITEMS)) {
      const upgraded = upgradeOfflineEntry(item)
      if (upgraded === undefined) {
        return [buildQuarantinedQueueEntry(specId, now)]
      }
      entries.push(upgraded)
    }
    return entries
  } catch {
    return [buildQuarantinedQueueEntry(specId, now)]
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
  return parseRawQueue(specId, await storage.getItem(queueStorageKey(specId)), env.now())
}

async function reconcileEntryWithJournalStore(
  specId: string,
  entry: OfflineQueueEntry,
  store: JournalStore,
): Promise<OfflineQueueEntry> {
  const normalized = normalizePersistedEntry(entry)
  if (normalized.status === 'quarantined') {
    return normalized
  }
  const scopeKey = normalized.scopeKey ?? offlineEntryScopeKey(specId, normalized.id)
  const record = await store.read(scopeKey)
  if (record === null || !isBlockingStatus(record.status)) {
    return normalized
  }
  return {
    ...normalized,
    scopeKey: record.scopeKey,
    attemptId: record.attemptId,
    revision: record.revision,
    status: record.status === 'quarantined' ? 'quarantined' : 'uncertain',
    lastError:
      normalized.lastError ??
      record.quarantineReason ??
      record.message ??
      INTERRUPTED_DISPATCH_MESSAGE,
  }
}

export async function readOfflineQueueAsync(
  specId: string,
  env: StackRuntimeEnv,
): Promise<readonly OfflineQueueEntry[]> {
  const rawEntries = await readRawOfflineQueueAsync(specId, env)
  if (rawEntries.length === 0) {
    return []
  }
  const store = createStackMutationJournalStore(env)
  const reconciled: OfflineQueueEntry[] = []
  for (const entry of rawEntries) {
    reconciled.push(await reconcileEntryWithJournalStore(specId, entry, store))
  }
  return reconciled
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

async function releaseEntryJournalClaimAsync(
  specId: string,
  entry: OfflineQueueEntry | undefined,
  env: StackRuntimeEnv,
  message: string,
): Promise<void> {
  if (entry === undefined) {
    return
  }
  const store = createStackMutationJournalStore(env)
  const scopeKey = entry.scopeKey ?? offlineEntryScopeKey(specId, entry.id)
  const record = await store.read(scopeKey)
  if (record === null || !isBlockingStatus(record.status)) {
    return
  }
  const attemptId = entry.attemptId?.trim() ?? ''
  const revision = entry.revision?.trim() ?? ''
  if (attemptId === '' || revision === '') {
    throw new AttemptConflictError(
      'Cannot release offline queue entry without an immutable (scopeKey, attemptId, revision) token.',
      {
        scopeKey,
        existingAttemptId: record.attemptId,
        existingStatus: record.status,
        actualRevision: record.revision,
      },
    )
  }
  await attestAttempt({
    store,
    token: { scopeKey, attemptId, revision },
    verdict: record.status === 'quarantined' ? 'discard-quarantined' : 'absent',
    message,
    allowBestEffortMutations: env.mutationDurability === 'accept-best-effort',
    clock: env.now,
    createId: () => createUniqueToken('oqr-rev'),
  })
}

/** Appends a mutation entry to the durable FIFO outbox under a serialized read-modify-write lock. */
export async function enqueueOfflineMutationAsync(
  entry: Omit<OfflineQueueEntry, 'status' | 'attempts'>,
  env: StackRuntimeEnv,
): Promise<readonly OfflineQueueEntry[]> {
  return withOfflineQueueRmwLock(entry.specId, env, async () => {
    const existing = await readRawOfflineQueueAsync(entry.specId, env)
    if (existing.some((item) => item.status === 'quarantined')) {
      throw new Error(CORRUPT_QUEUE_MESSAGE)
    }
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

/** Discards a single entry after releasing any blocking durable claim via `reconcileAttempt`. */
export async function discardOfflineEntryAsync(
  specId: string,
  entryId: string,
  env: StackRuntimeEnv,
): Promise<readonly OfflineQueueEntry[]> {
  return withOfflineQueueRmwLock(specId, env, async () => {
    const existing = await readOfflineQueueAsync(specId, env)
    const target = existing.find((entry) => entry.id === entryId)
    await releaseEntryJournalClaimAsync(
      specId,
      target,
      env,
      'Operator discarded offline entry after verifying JD Edwards.',
    )
    const next = existing.filter((entry) => entry.id !== entryId)
    await writeOfflineQueueAsync(specId, next, env)
    return next
  })
}

/** Marks a conflicted entry back to `queued` after releasing its durable claim via `reconcileAttempt`. */
export async function requeueOfflineEntryAsync(
  specId: string,
  entryId: string,
  env: StackRuntimeEnv,
): Promise<readonly OfflineQueueEntry[]> {
  return withOfflineQueueRmwLock(specId, env, async () => {
    const existing = await readOfflineQueueAsync(specId, env)
    const target = existing.find((entry) => entry.id === entryId)
    if (target?.status === 'quarantined') {
      throw new Error('Quarantined offline entries cannot be requeued; discard after inspection.')
    }
    await releaseEntryJournalClaimAsync(
      specId,
      target,
      env,
      'Operator verified entry absent in JD Edwards and requeued for explicit retry.',
    )
    const next = existing.map((entry) =>
      entry.id === entryId
        ? {
            ...entry,
            status: 'queued' as const,
            scopeKey: undefined,
            attemptId: undefined,
            revision: undefined,
            lastError: undefined,
          }
        : entry,
    )
    await writeOfflineQueueAsync(specId, next, env)
    return next
  })
}

async function peekHeadEntry(
  specId: string,
  env: StackRuntimeEnv,
): Promise<
  | { readonly kind: 'ready'; readonly entry: OfflineQueueEntry }
  | { readonly kind: 'halted'; readonly remaining: readonly OfflineQueueEntry[] }
> {
  return withOfflineQueueRmwLock(specId, env, async () => {
    const live = [...(await readOfflineQueueAsync(specId, env))]
    const head = live.find(
      (item) => isOfflineConflictStatus(item.status) || item.status === 'queued',
    )
    if (head === undefined || isOfflineConflictStatus(head.status)) {
      return { kind: 'halted', remaining: live }
    }
    return { kind: 'ready', entry: head }
  })
}

async function persistEntryPendingById(
  specId: string,
  entry: OfflineQueueEntry,
  token: {
    readonly scopeKey: string
    readonly attemptId: string
    readonly revision: string
  },
  env: StackRuntimeEnv,
): Promise<OfflineQueueEntry> {
  return withOfflineQueueRmwLock(specId, env, async () => {
    const live = await readRawOfflineQueueAsync(specId, env)
    const pending: OfflineQueueEntry = {
      ...entry,
      status: 'pending',
      attempts: entry.attempts + 1,
      scopeKey: token.scopeKey,
      attemptId: token.attemptId,
      revision: token.revision,
      lastError: undefined,
    }
    const updated = live.map((item) => (item.id === entry.id ? pending : item))
    await writeOfflineQueueAsync(specId, updated, env)
    return pending
  })
}

async function settleEntrySuccessById(
  specId: string,
  pending: OfflineQueueEntry,
  env: StackRuntimeEnv,
): Promise<{ readonly ok: boolean; readonly remaining: readonly OfflineQueueEntry[] }> {
  return withOfflineQueueRmwLock(specId, env, async () => {
    const live = await readRawOfflineQueueAsync(specId, env)
    const remainingAfterSuccess = live.filter((item) => item.id !== pending.id)
    try {
      await writeOfflineQueueAsync(specId, remainingAfterSuccess, env)
      return { ok: true, remaining: remainingAfterSuccess }
    } catch {
      const uncertain: OfflineQueueEntry = {
        ...pending,
        status: 'uncertain',
        lastError: SETTLEMENT_WRITE_ERROR_MESSAGE,
      }
      return {
        ok: false,
        remaining: live.map((item) => (item.id === pending.id ? uncertain : item)),
      }
    }
  })
}

async function settleEntryOutcomeById(
  specId: string,
  pending: OfflineQueueEntry,
  status: 'rejected' | 'uncertain',
  lastError: string,
  env: StackRuntimeEnv,
  token?: {
    readonly scopeKey: string
    readonly attemptId: string
    readonly revision: string
  },
): Promise<readonly OfflineQueueEntry[]> {
  return withOfflineQueueRmwLock(specId, env, async () => {
    const live = await readRawOfflineQueueAsync(specId, env)
    const settled: OfflineQueueEntry = {
      ...pending,
      status,
      ...(token !== undefined
        ? { scopeKey: token.scopeKey, attemptId: token.attemptId, revision: token.revision }
        : {}),
      lastError,
    }
    const updated = live.map((item) => (item.id === pending.id ? settled : item))
    await writeOfflineQueueAsync(specId, updated, env)
    return updated
  })
}

function classifyOfflineExecuteResult(result: {
  readonly status: JdeOutcomeStatus
  readonly message: string
}): DispatchResult<unknown> {
  if (result.status === 'success') {
    return { outcome: 'confirmed', output: result, message: result.message }
  }
  if (result.status === 'failure') {
    return { outcome: 'rejected', dispatch: 'sent', message: result.message }
  }
  return { outcome: 'uncertain', message: result.message }
}

async function readBlockingTokenForConflict(
  store: JournalStore,
  scopeKey: string,
  caught: unknown,
): Promise<
  { readonly scopeKey: string; readonly attemptId: string; readonly revision: string } | undefined
> {
  if (!(caught instanceof AttemptConflictError)) {
    return undefined
  }
  const blocking = await store.read(scopeKey).catch(() => null)
  if (blocking === null || !isBlockingStatus(blocking.status)) {
    return undefined
  }
  return {
    scopeKey: blocking.scopeKey,
    attemptId: blocking.attemptId,
    revision: blocking.revision,
  }
}

/**
 * Drains queued offline entries in deterministic FIFO order through `@tamesystems/durable-effects`
 * `runDurableEffect`.
 * Atomically claims each entry in `JournalStore` BEFORE invoking JD Edwards so crashes, storage
 * errors, or failed settlement writes never auto-replay an already-dispatched mutation. Re-reads
 * live storage on settlement and updates strictly by entry `id` under a serialized RMW lock so
 * concurrent enqueues while AIS is in flight are never overwritten or lost.
 */
export async function flushOfflineQueueAsync(
  specId: string,
  env: StackRuntimeEnv,
  execute: (
    entry: OfflineQueueEntry,
    attempt: ClaimedAttempt<OfflineQueueEntry>,
  ) => Promise<{ readonly status: JdeOutcomeStatus; readonly message: string }>,
): Promise<OfflineSyncResult> {
  const store = createStackMutationJournalStore(env)
  let synced = 0
  let conflicts = 0
  let remaining: readonly OfflineQueueEntry[] = []

  while (true) {
    const next = await peekHeadEntry(specId, env)
    if (next.kind === 'halted') {
      remaining = next.remaining
      break
    }
    const head = next.entry
    const scopeKey = offlineEntryScopeKey(specId, head.id)
    let pendingEntry: OfflineQueueEntry = head

    let effectResult: Awaited<ReturnType<typeof runDurableEffect<OfflineQueueEntry, unknown>>>
    try {
      effectResult = await runDurableEffect<OfflineQueueEntry, unknown>({
        store,
        scopeKey,
        attemptId: createUniqueToken('oq-att'),
        payload: head,
        allowBestEffortMutations: env.mutationDurability === 'accept-best-effort',
        retainTerminal: false,
        clock: env.now,
        createId: () => createUniqueToken('oq-rev'),
        isRejectedError: isThrownNotSentRejection,
        dispatch: async (attempt): Promise<DispatchResult<unknown>> => {
          try {
            pendingEntry = await persistEntryPendingById(
              specId,
              head,
              {
                scopeKey: attempt.scopeKey,
                attemptId: attempt.attemptId,
                revision: attempt.revision,
              },
              env,
            )
          } catch (writeErr: unknown) {
            return {
              outcome: 'rejected',
              dispatch: 'not-sent',
              error: writeErr,
              message: writeErr instanceof Error ? writeErr.message : String(writeErr),
            }
          }
          try {
            const res = await execute(pendingEntry, attempt)
            return classifyOfflineExecuteResult(res)
          } catch (caught: unknown) {
            const thrown = classifyThrown(caught)
            if (thrown.outcome === 'rejected') {
              return {
                outcome: 'rejected',
                dispatch: 'not-sent',
                error: caught,
                message: thrown.message,
              }
            }
            return {
              outcome: 'uncertain',
              error: caught,
              message: thrown.message,
            }
          }
        },
      })
    } catch (caught: unknown) {
      const detail = caught instanceof Error ? caught.message : String(caught)
      const status = caught instanceof AttemptConflictError ? 'uncertain' : 'rejected'
      const blockingToken = await readBlockingTokenForConflict(store, scopeKey, caught)
      remaining = await settleEntryOutcomeById(
        specId,
        pendingEntry,
        status,
        detail,
        env,
        blockingToken,
      )
      conflicts += 1
      break
    }

    if (effectResult.outcome === 'confirmed') {
      const settled = await settleEntrySuccessById(specId, pendingEntry, env)
      remaining = settled.remaining
      if (settled.ok) {
        synced += 1
      } else {
        conflicts += 1
        break
      }
    } else if (effectResult.outcome === 'rejected') {
      remaining = await settleEntryOutcomeById(
        specId,
        pendingEntry,
        'rejected',
        effectResult.message ?? 'EnterpriseOne rejected this offline transaction.',
        env,
      )
      conflicts += 1
      break
    } else {
      remaining = await settleEntryOutcomeById(
        specId,
        pendingEntry,
        'uncertain',
        effectResult.message ?? 'EnterpriseOne did not confirm this offline transaction.',
        env,
        {
          scopeKey: effectResult.record.scopeKey,
          attemptId: effectResult.record.attemptId,
          revision: effectResult.record.revision,
        },
      )
      conflicts += 1
      break
    }
  }

  return { synced, conflicts, remaining }
}
