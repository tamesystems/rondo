import {
  AttemptConflictError,
  attestAttempt,
  isBlockingStatus,
  runDurableEffect,
  type ClaimedAttempt,
  type DispatchResult,
  type JournalRecord,
  type JournalRecordStatus,
  type JournalStore,
} from '@tamesystems/durable-effects'
import type { OrchestrationPayload } from '@tamesystems/rondo-host'

import type { StackRuntimeEnv } from './bulk-recovery.ts'
import { classifyThrown, isThrownNotSentRejection, type JdeOutcomeStatus } from './classify.ts'
import {
  bestEffortReleaseTerminalRecord,
  createStackMutationJournalStore,
  createUniqueToken,
  deleteJournalIndexRecord,
  putJournalIndexRecord,
} from './mutation-checkpoint-journal.ts'

// Opt-in deterministic FIFO offline store-and-forward queue for explicitly marked
// `offlineQueueable: true` orchestrations, converged onto `@tamesystems/durable-effects`.
// Both outbox items (`e1-stacks.offline-item.*`) and dispatch claims (`e1-stacks.offline-entry.*`)
// live in the same `JournalStore` durability domain (listed via `JournalStore.list(prefix)`),
// re-verifying live queued status under lock immediately before dispatch (no send-after-discard),
// and retaining terminal receipts until outbox cleanup completes (no post-confirm drop to uncertain).

const OFFLINE_SCOPE_PREFIX = 'e1-stacks.offline-'
const OFFLINE_QUEUE_PREFIX = 'e1-stacks.offline-queue.'
const OFFLINE_ITEM_SCOPE_PREFIX = 'e1-stacks.offline-item.'
const OFFLINE_ENTRY_SCOPE_PREFIX = 'e1-stacks.offline-entry.'
const OFFLINE_QUEUE_RMW_LOCK_PREFIX = 'e1-stacks.offline-queue-rmw.'
const MAX_OFFLINE_QUEUE_ITEMS = 200
const INTERRUPTED_DISPATCH_MESSAGE =
  'Interrupted while sending to JD Edwards — verify in EnterpriseOne before retrying or discarding.'
const SETTLEMENT_WRITE_ERROR_MESSAGE =
  'Confirmed by JD Edwards, but failed to update the local outbox — receipt retained for automatic cleanup on next read.'
const CORRUPT_QUEUE_MESSAGE =
  'Offline outbox record could not be parsed. Verify queued transactions in JD Edwards before discarding or syncing.'

const inProcessQueueTails = new Map<string, Promise<unknown>>()

export function offlineEntryScopeKey(specId: string, entryId: string): string {
  return `${OFFLINE_ENTRY_SCOPE_PREFIX}${specId}.${entryId}`
}

export function offlineItemScopeKey(specId: string, entryId: string): string {
  return `${OFFLINE_ITEM_SCOPE_PREFIX}${specId}.${entryId}`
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

function sortOfflineEntries(entries: readonly OfflineQueueEntry[]): readonly OfflineQueueEntry[] {
  return [...entries].sort((a, b) => {
    if (a.createdAt !== b.createdAt) {
      return a.createdAt - b.createdAt
    }
    if (a.id < b.id) {
      return -1
    }
    return a.id > b.id ? 1 : 0
  })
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

function buildQuarantinedQueueEntry(
  specId: string,
  now: number,
  options?: {
    readonly id?: string | undefined
    readonly scopeKey?: string | undefined
    readonly attemptId?: string | undefined
    readonly revision?: string | undefined
    readonly lastError?: string | undefined
  },
): OfflineQueueEntry {
  return {
    id: options?.id ?? `quarantined-${specId}`,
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
    ...(options?.scopeKey !== undefined ? { scopeKey: options.scopeKey } : {}),
    ...(options?.attemptId !== undefined ? { attemptId: options.attemptId } : {}),
    ...(options?.revision !== undefined ? { revision: options.revision } : {}),
    lastError: options?.lastError ?? CORRUPT_QUEUE_MESSAGE,
  }
}

function parseRawLegacyQueue(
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

async function readLegacyOfflineQueueAsync(
  specId: string,
  env: StackRuntimeEnv,
): Promise<readonly OfflineQueueEntry[]> {
  const storage = env.storage()
  if (storage === undefined || specId.trim() === '') {
    return []
  }
  return parseRawLegacyQueue(specId, await storage.getItem(queueStorageKey(specId)), env.now())
}

async function removeLegacyEntryAsync(
  specId: string,
  entryId: string,
  env: StackRuntimeEnv,
): Promise<void> {
  const storage = env.storage()
  if (storage === undefined || specId.trim() === '') {
    return
  }
  const raw = await storage.getItem(queueStorageKey(specId))
  if (raw === null || raw.trim() === '') {
    return
  }
  if (entryId === `quarantined-${specId}`) {
    await storage.removeItem(queueStorageKey(specId))
    return
  }
  const legacy = parseRawLegacyQueue(specId, raw, env.now())
  if (legacy.some((item) => item.status === 'quarantined')) {
    return
  }
  const remaining = legacy.filter((item) => item.id !== entryId)
  if (remaining.length === legacy.length) {
    return
  }
  if (remaining.length === 0) {
    await storage.removeItem(queueStorageKey(specId))
    return
  }
  await storage.setItem(queueStorageKey(specId), JSON.stringify(remaining))
}

function reconstructEntryFromClaim(
  specId: string,
  entryId: string,
  claim: JournalRecord<OfflineQueueEntry, unknown>,
  now: number,
): OfflineQueueEntry {
  const status: OfflineQueueStatus = claim.status === 'quarantined' ? 'quarantined' : 'uncertain'
  const upgraded = upgradeOfflineEntry(claim.payload)
  if (upgraded !== undefined) {
    return {
      ...upgraded,
      scopeKey: claim.scopeKey,
      attemptId: claim.attemptId,
      revision: claim.revision,
      status,
      lastError:
        upgraded.lastError ??
        claim.quarantineReason ??
        claim.message ??
        INTERRUPTED_DISPATCH_MESSAGE,
    }
  }
  return buildQuarantinedQueueEntry(specId, claim.updatedAtMs || now, {
    id: entryId,
    scopeKey: claim.scopeKey,
    attemptId: claim.attemptId,
    revision: claim.revision,
    lastError: claim.quarantineReason ?? claim.message ?? INTERRUPTED_DISPATCH_MESSAGE,
  })
}

async function finalizeRetainedConfirmedOfflineClaim(options: {
  readonly specId: string
  readonly entryId: string
  readonly claim: JournalRecord<OfflineQueueEntry, unknown>
  readonly store: JournalStore
  readonly env: StackRuntimeEnv
}): Promise<void> {
  const { specId, entryId, claim, store, env } = options
  try {
    await deleteJournalIndexRecord({
      store,
      scopeKey: offlineItemScopeKey(specId, entryId),
      nowMs: env.now(),
    })
    await removeLegacyEntryAsync(specId, entryId, env)
    await bestEffortReleaseTerminalRecord({
      store,
      token: {
        scopeKey: claim.scopeKey,
        attemptId: claim.attemptId,
        revision: claim.revision,
      },
      env,
    })
  } catch {
    // Keep the retained 'confirmed' receipt intact until storage recovers; the confirmed
    // entry is already excluded from pending/uncertain dispatch so it will never replay.
  }
}

function collectItemRecordsIntoMap(
  specId: string,
  itemPrefix: string,
  itemRecords: readonly JournalRecord<OfflineQueueEntry, unknown>[],
  entriesById: Map<string, OfflineQueueEntry>,
  now: number,
): void {
  for (const itemRecord of itemRecords) {
    const entryId = itemRecord.scopeKey.slice(itemPrefix.length)
    if (itemRecord.status === 'quarantined') {
      entriesById.set(
        entryId,
        buildQuarantinedQueueEntry(specId, now, {
          id: entryId,
          scopeKey: itemRecord.scopeKey,
          attemptId: itemRecord.attemptId,
          revision: itemRecord.revision,
          lastError: itemRecord.quarantineReason ?? CORRUPT_QUEUE_MESSAGE,
        }),
      )
      continue
    }
    const upgraded = upgradeOfflineEntry(itemRecord.payload)
    if (upgraded === undefined) {
      entriesById.set(
        entryId,
        buildQuarantinedQueueEntry(specId, now, {
          id: entryId,
          scopeKey: itemRecord.scopeKey,
          attemptId: itemRecord.attemptId,
          revision: itemRecord.revision,
        }),
      )
      continue
    }
    entriesById.set(upgraded.id, upgraded)
  }
}

async function overlayOfflineClaimRecordAsync(options: {
  readonly specId: string
  readonly claimPrefix: string
  readonly claim: JournalRecord<OfflineQueueEntry, unknown>
  readonly entriesById: Map<string, OfflineQueueEntry>
  readonly store: JournalStore
  readonly env: StackRuntimeEnv
  readonly now: number
}): Promise<void> {
  const { specId, claimPrefix, claim, entriesById, store, env, now } = options
  const entryId = claim.scopeKey.slice(claimPrefix.length)
  if (claim.status === 'confirmed') {
    entriesById.delete(entryId)
    await finalizeRetainedConfirmedOfflineClaim({ specId, entryId, claim, store, env })
    return
  }
  if (!isBlockingStatus(claim.status)) {
    return
  }
  const existing = entriesById.get(entryId)
  if (existing === undefined) {
    entriesById.set(entryId, reconstructEntryFromClaim(specId, entryId, claim, now))
    return
  }
  if (existing.status === 'quarantined') {
    return
  }
  entriesById.set(entryId, {
    ...existing,
    scopeKey: claim.scopeKey,
    attemptId: claim.attemptId,
    revision: claim.revision,
    status: claim.status === 'quarantined' ? 'quarantined' : 'uncertain',
    lastError:
      existing.lastError ?? claim.quarantineReason ?? claim.message ?? INTERRUPTED_DISPATCH_MESSAGE,
  })
}

export async function readOfflineQueueAsync(
  specId: string,
  env: StackRuntimeEnv,
): Promise<readonly OfflineQueueEntry[]> {
  if (specId.trim() === '') {
    return []
  }
  const store = createStackMutationJournalStore(env)
  const itemPrefix = `${OFFLINE_ITEM_SCOPE_PREFIX}${specId}.`
  const claimPrefix = `${OFFLINE_ENTRY_SCOPE_PREFIX}${specId}.`
  const [allOfflineRecords, legacyEntries] = await Promise.all([
    store.list<OfflineQueueEntry>(OFFLINE_SCOPE_PREFIX),
    readLegacyOfflineQueueAsync(specId, env),
  ])
  const itemRecords = allOfflineRecords.filter((rec) => rec.scopeKey.startsWith(itemPrefix))
  const claimRecords = allOfflineRecords.filter((rec) => rec.scopeKey.startsWith(claimPrefix))

  const now = env.now()
  const entriesById = new Map<string, OfflineQueueEntry>()
  for (const legacy of legacyEntries) {
    entriesById.set(legacy.id, legacy)
  }
  collectItemRecordsIntoMap(specId, itemPrefix, itemRecords, entriesById, now)

  for (const claim of claimRecords) {
    await overlayOfflineClaimRecordAsync({
      specId,
      claimPrefix,
      claim,
      entriesById,
      store,
      env,
      now,
    })
  }

  const normalized = Array.from(entriesById.values()).map(normalizePersistedEntry)
  return sortOfflineEntries(normalized)
}

async function persistOfflineItemAsync(
  entry: OfflineQueueEntry,
  store: JournalStore,
  env: StackRuntimeEnv,
): Promise<void> {
  await putJournalIndexRecord({
    store,
    scopeKey: offlineItemScopeKey(entry.specId, entry.id),
    payload: entry,
    nowMs: env.now(),
    idPrefix: 'oqi',
  })
  await removeLegacyEntryAsync(entry.specId, entry.id, env)
}

function resolveOfflineEntryClaimToken(
  claimScopeKey: string,
  entry: OfflineQueueEntry,
  record: JournalRecord<unknown, unknown>,
): { readonly scopeKey: string; readonly attemptId: string; readonly revision: string } {
  const attemptId = entry.attemptId?.trim() ?? ''
  const revision = entry.revision?.trim() ?? ''
  if (attemptId === '' || revision === '') {
    throw new AttemptConflictError(
      'Cannot release offline queue entry without an immutable (scopeKey, attemptId, revision) token.',
      {
        scopeKey: claimScopeKey,
        existingAttemptId: record.attemptId,
        existingStatus: record.status,
        actualRevision: record.revision,
      },
    )
  }
  return { scopeKey: claimScopeKey, attemptId, revision }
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
  const claimScopeKey =
    entry.scopeKey?.startsWith(OFFLINE_ENTRY_SCOPE_PREFIX) === true
      ? entry.scopeKey
      : offlineEntryScopeKey(specId, entry.id)
  const record = await store.read(claimScopeKey)
  if (record === null || !isBlockingStatus(record.status)) {
    return
  }
  const token = resolveOfflineEntryClaimToken(claimScopeKey, entry, record)
  await attestAttempt({
    store,
    token,
    verdict: record.status === 'quarantined' ? 'discard-quarantined' : 'absent',
    message,
    allowBestEffortMutations: env.mutationDurability === 'accept-best-effort',
    clock: env.now,
    createId: () => createUniqueToken('oqr-rev'),
  })
}

/** Appends a mutation entry to the durable FIFO outbox in `JournalStore` under a serialized lock. */
export async function enqueueOfflineMutationAsync(
  entry: Omit<OfflineQueueEntry, 'status' | 'attempts'>,
  env: StackRuntimeEnv,
): Promise<readonly OfflineQueueEntry[]> {
  return withOfflineQueueRmwLock(entry.specId, env, async () => {
    const existing = await readOfflineQueueAsync(entry.specId, env)
    if (existing.some((item) => item.status === 'quarantined')) {
      throw new Error(CORRUPT_QUEUE_MESSAGE)
    }
    if (existing.length >= MAX_OFFLINE_QUEUE_ITEMS) {
      throw new Error(
        `Offline outbox reached the ${MAX_OFFLINE_QUEUE_ITEMS}-item limit. Sync queued items before adding more.`,
      )
    }
    const store = createStackMutationJournalStore(env)
    const queued: OfflineQueueEntry = { ...entry, status: 'queued', attempts: 0 }
    await persistOfflineItemAsync(queued, store, env)
    return sortOfflineEntries([...existing, queued])
  })
}

/** Discards a single entry after releasing any blocking durable claim via `attestAttempt`. */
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
    const store = createStackMutationJournalStore(env)
    await deleteJournalIndexRecord({
      store,
      scopeKey: offlineItemScopeKey(specId, entryId),
      nowMs: env.now(),
      allowQuarantined: true,
    })
    await removeLegacyEntryAsync(specId, entryId, env)
    return existing.filter((entry) => entry.id !== entryId)
  })
}

/** Marks a conflicted entry back to `queued` after releasing its durable claim via `attestAttempt`. */
export async function requeueOfflineEntryAsync(
  specId: string,
  entryId: string,
  env: StackRuntimeEnv,
): Promise<readonly OfflineQueueEntry[]> {
  return withOfflineQueueRmwLock(specId, env, async () => {
    const existing = await readOfflineQueueAsync(specId, env)
    const target = existing.find((entry) => entry.id === entryId)
    if (target === undefined) {
      return existing
    }
    if (target.status === 'quarantined') {
      throw new Error('Quarantined offline entries cannot be requeued; discard after inspection.')
    }
    await releaseEntryJournalClaimAsync(
      specId,
      target,
      env,
      'Operator verified entry absent in JD Edwards and requeued for explicit retry.',
    )
    const requeued: OfflineQueueEntry = {
      ...target,
      status: 'queued',
      scopeKey: undefined,
      attemptId: undefined,
      revision: undefined,
      lastError: undefined,
    }
    const store = createStackMutationJournalStore(env)
    await persistOfflineItemAsync(requeued, store, env)
    return sortOfflineEntries(existing.map((entry) => (entry.id === entryId ? requeued : entry)))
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
    const live = await readOfflineQueueAsync(specId, env)
    const head = live.find(
      (item) => isOfflineConflictStatus(item.status) || item.status === 'queued',
    )
    if (head === undefined || isOfflineConflictStatus(head.status)) {
      return { kind: 'halted', remaining: live }
    }
    return { kind: 'ready', entry: head }
  })
}

async function readLiveItemForVerification(
  specId: string,
  entryId: string,
  store: JournalStore,
  env: StackRuntimeEnv,
): Promise<OfflineQueueEntry | undefined> {
  const itemRec = await store.read<OfflineQueueEntry>(offlineItemScopeKey(specId, entryId))
  if (itemRec !== null && itemRec.status !== 'quarantined') {
    const upgraded = upgradeOfflineEntry(itemRec.payload)
    if (upgraded !== undefined) {
      return upgraded
    }
  }
  const legacy = await readLegacyOfflineQueueAsync(specId, env)
  return legacy.find((item) => item.id === entryId)
}

async function verifyAndMarkEntryPending(
  specId: string,
  entryId: string,
  token: {
    readonly scopeKey: string
    readonly attemptId: string
    readonly revision: string
  },
  store: JournalStore,
  env: StackRuntimeEnv,
): Promise<
  | { readonly ok: true; readonly entry: OfflineQueueEntry }
  | { readonly ok: false; readonly reason: string }
> {
  return withOfflineQueueRmwLock(specId, env, async () => {
    const liveEntry = await readLiveItemForVerification(specId, entryId, store, env)
    if (liveEntry === undefined) {
      return {
        ok: false,
        reason: 'Offline entry was discarded before sending to JD Edwards.',
      }
    }
    if (liveEntry.status !== 'queued') {
      return {
        ok: false,
        reason: `Offline entry is no longer queued (current status: ${liveEntry.status}).`,
      }
    }
    const pending: OfflineQueueEntry = {
      ...liveEntry,
      status: 'pending',
      attempts: liveEntry.attempts + 1,
      scopeKey: token.scopeKey,
      attemptId: token.attemptId,
      revision: token.revision,
      lastError: undefined,
    }
    await persistOfflineItemAsync(pending, store, env)
    return { ok: true, entry: pending }
  })
}

async function settleEntrySuccessById(
  specId: string,
  pending: OfflineQueueEntry,
  store: JournalStore,
  env: StackRuntimeEnv,
): Promise<{ readonly ok: boolean; readonly remaining: readonly OfflineQueueEntry[] }> {
  return withOfflineQueueRmwLock(specId, env, async () => {
    try {
      await deleteJournalIndexRecord({
        store,
        scopeKey: offlineItemScopeKey(specId, pending.id),
        nowMs: env.now(),
      })
      await removeLegacyEntryAsync(specId, pending.id, env)
      const remaining = await readOfflineQueueAsync(specId, env)
      return { ok: true, remaining }
    } catch {
      const remaining = await readOfflineQueueAsync(specId, env).catch(() => [
        { ...pending, lastError: SETTLEMENT_WRITE_ERROR_MESSAGE },
      ])
      return { ok: false, remaining }
    }
  })
}

async function settleEntryOutcomeById(
  specId: string,
  pending: OfflineQueueEntry,
  status: 'rejected' | 'uncertain',
  lastError: string,
  store: JournalStore,
  env: StackRuntimeEnv,
  token?: {
    readonly scopeKey: string
    readonly attemptId: string
    readonly revision: string
  },
): Promise<readonly OfflineQueueEntry[]> {
  return withOfflineQueueRmwLock(specId, env, async () => {
    const liveEntry = await readLiveItemForVerification(specId, pending.id, store, env)
    if (liveEntry !== undefined || status === 'uncertain') {
      const base = liveEntry ?? pending
      const settled: OfflineQueueEntry = {
        ...base,
        status,
        ...(token !== undefined
          ? { scopeKey: token.scopeKey, attemptId: token.attemptId, revision: token.revision }
          : {}),
        lastError,
      }
      await persistOfflineItemAsync(settled, store, env)
    }
    return readOfflineQueueAsync(specId, env)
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

async function dispatchQueuedHeadEntry(options: {
  readonly specId: string
  readonly head: OfflineQueueEntry
  readonly scopeKey: string
  readonly store: JournalStore
  readonly env: StackRuntimeEnv
  readonly execute: (
    entry: OfflineQueueEntry,
    attempt: ClaimedAttempt<OfflineQueueEntry>,
  ) => Promise<{ readonly status: JdeOutcomeStatus; readonly message: string }>
}): Promise<{
  readonly effectResult: Awaited<ReturnType<typeof runDurableEffect<OfflineQueueEntry, unknown>>>
  readonly pendingEntry: OfflineQueueEntry
  readonly discardedBeforeSend: boolean
}> {
  const { specId, head, scopeKey, store, env, execute } = options
  let pendingEntry: OfflineQueueEntry = head
  let discardedBeforeSend = false

  const effectResult = await runDurableEffect<OfflineQueueEntry, unknown>({
    store,
    scopeKey,
    attemptId: createUniqueToken('oq-att'),
    payload: head,
    allowBestEffortMutations: env.mutationDurability === 'accept-best-effort',
    retainTerminal: true,
    clock: env.now,
    createId: () => createUniqueToken('oq-rev'),
    isRejectedError: isThrownNotSentRejection,
    dispatch: async (attempt): Promise<DispatchResult<unknown>> => {
      try {
        const verified = await verifyAndMarkEntryPending(
          specId,
          head.id,
          {
            scopeKey: attempt.scopeKey,
            attemptId: attempt.attemptId,
            revision: attempt.revision,
          },
          store,
          env,
        )
        if (!verified.ok) {
          discardedBeforeSend = true
          return {
            outcome: 'rejected',
            dispatch: 'not-sent',
            message: verified.reason,
          }
        }
        pendingEntry = verified.entry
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

  return { effectResult, pendingEntry, discardedBeforeSend }
}

/**
 * Drains queued offline entries in deterministic FIFO order through `@tamesystems/durable-effects`
 * `runDurableEffect`.
 *
 * Atomically claims each entry in `JournalStore` BEFORE invoking JD Edwards, re-verifies the
 * live queued item under lock immediately before dispatch (preventing send-after-discard), and
 * retains terminal receipts (`retainTerminal: true`) until outbox removal completes so a
 * post-confirm storage write failure never demotes a confirmed write to `'uncertain'`.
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

    let dispatched: Awaited<ReturnType<typeof dispatchQueuedHeadEntry>>
    try {
      dispatched = await dispatchQueuedHeadEntry({ specId, head, scopeKey, store, env, execute })
    } catch (caught: unknown) {
      const detail = caught instanceof Error ? caught.message : String(caught)
      const status = caught instanceof AttemptConflictError ? 'uncertain' : 'rejected'
      const blockingToken = await readBlockingTokenForConflict(store, scopeKey, caught)
      remaining = await settleEntryOutcomeById(
        specId,
        head,
        status,
        detail,
        store,
        env,
        blockingToken,
      )
      conflicts += 1
      break
    }

    const { effectResult, pendingEntry, discardedBeforeSend } = dispatched
    const receiptToken = {
      scopeKey: effectResult.record.scopeKey,
      attemptId: effectResult.record.attemptId,
      revision: effectResult.record.revision,
    }

    if (discardedBeforeSend) {
      await bestEffortReleaseTerminalRecord({ store, token: receiptToken, env })
      remaining = await readOfflineQueueAsync(specId, env)
      continue
    }

    if (effectResult.outcome === 'confirmed') {
      const settled = await settleEntrySuccessById(specId, pendingEntry, store, env)
      remaining = settled.remaining
      if (settled.ok) {
        await bestEffortReleaseTerminalRecord({ store, token: receiptToken, env })
        synced += 1
      } else {
        // Keep the retained 'confirmed' receipt in JournalStore until storage recovers.
        conflicts += 1
        break
      }
    } else if (effectResult.outcome === 'rejected') {
      remaining = await settleEntryOutcomeById(
        specId,
        pendingEntry,
        'rejected',
        effectResult.message ?? 'EnterpriseOne rejected this offline transaction.',
        store,
        env,
      )
      await bestEffortReleaseTerminalRecord({ store, token: receiptToken, env })
      conflicts += 1
      break
    } else {
      remaining = await settleEntryOutcomeById(
        specId,
        pendingEntry,
        'uncertain',
        effectResult.message ?? 'EnterpriseOne did not confirm this offline transaction.',
        store,
        env,
        receiptToken,
      )
      conflicts += 1
      break
    }
  }

  return { synced, conflicts, remaining }
}
