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
import { isDurableWriteIntent, type DurableWriteIntent } from './durable-write-capability.ts'
import {
  EXECUTION_ENVELOPE_SCHEMA_VERSION,
  isOfflineExecutionEnvelope,
  type ExecutionEnvelopeVerification,
  type OfflineExecutionEnvelope,
} from './execution-envelope.ts'
import {
  bestEffortReleaseTerminalRecord,
  createStackMutationJournalStore,
  createUniqueToken,
  deleteJournalIndexRecord,
  putJournalIndexRecord,
} from './mutation-checkpoint-journal.ts'
import {
  effectScopeKey,
  legacyEffectScopeSegment,
  matchEffectScopeKey,
  parseEffectScopeKey,
  resolveEffectScope,
  sameEffectScope,
  type EffectScopeInput,
} from './scope-key.ts'

// Opt-in deterministic FIFO offline store-and-forward queue for explicitly marked
// `offlineQueueable: true` orchestrations, converged onto `@tamesystems/durable-effects`.
// Both outbox items (`v2|offline-item|...`) and dispatch claims (`v2|offline-entry|...`)
// live in the same `JournalStore` durability domain (listed via exact `v2` prefixes with
// read-only legacy key lookup solely for unresolved legacy records), re-verifying live queued
// status and the persisted `OfflineExecutionEnvelope` under lock immediately before dispatch
// (no send-after-discard, no cross-user/env/remapped-binding replay), and retaining terminal
// receipts until outbox cleanup completes (no post-confirm drop to uncertain).

const V2_OFFLINE_LIST_PREFIX = 'v2|offline-'
const LEGACY_OFFLINE_LIST_PREFIX = 'e1-stacks.offline-'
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

export function offlineEntryScopeKey(scope: EffectScopeInput, entryId: string): string {
  return effectScopeKey('offline-entry', scope, entryId)
}

export function offlineItemScopeKey(scope: EffectScopeInput, entryId: string): string {
  return effectScopeKey('offline-item', scope, entryId)
}

function legacyOfflineItemScopeKey(scope: EffectScopeInput, entryId: string): string {
  const seg = legacyEffectScopeSegment(scope)
  return seg !== '' ? `${OFFLINE_ITEM_SCOPE_PREFIX}${seg}.${entryId}` : ''
}

function legacyOfflineEntryScopeKey(scope: EffectScopeInput, entryId: string): string {
  const seg = legacyEffectScopeSegment(scope)
  return seg !== '' ? `${OFFLINE_ENTRY_SCOPE_PREFIX}${seg}.${entryId}` : ''
}

async function withOfflineQueueRmwLock<T>(
  scope: EffectScopeInput,
  env: StackRuntimeEnv,
  task: () => Promise<T>,
): Promise<T> {
  const resolved = resolveEffectScope(scope)
  const lockKey =
    resolved.stackId !== ''
      ? `${OFFLINE_QUEUE_RMW_LOCK_PREFIX}${effectScopeKey('offline-item', resolved)}`
      : OFFLINE_QUEUE_RMW_LOCK_PREFIX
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
  readonly schemaVersion?: number | undefined
  readonly id: string
  readonly specId: string
  readonly branchPlant?: string | undefined
  readonly executionEnvelope?: OfflineExecutionEnvelope | undefined
  readonly bindingKey: string
  readonly orchestration: string
  readonly label: string
  readonly resolvedInputs: Readonly<Record<string, unknown>>
  readonly payload: OrchestrationPayload
  readonly intent?: DurableWriteIntent | undefined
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

function queueStorageKey(scope: EffectScopeInput): string {
  return `${OFFLINE_QUEUE_PREFIX}${legacyEffectScopeSegment(scope)}`
}

function entryEffectScope(
  entry: Pick<OfflineQueueEntry, 'specId' | 'branchPlant'>,
): EffectScopeInput {
  return entry.branchPlant !== undefined
    ? { stackId: entry.specId, branchPlant: entry.branchPlant }
    : entry.specId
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

function hasRequiredOfflineFields(raw: Record<string, unknown>): boolean {
  return (
    typeof raw['id'] === 'string' &&
    typeof raw['specId'] === 'string' &&
    typeof raw['bindingKey'] === 'string' &&
    typeof raw['orchestration'] === 'string' &&
    typeof raw['label'] === 'string' &&
    typeof raw['createdAt'] === 'number'
  )
}

function resolveOfflineSchemaVersion(raw: Record<string, unknown>): number {
  const rawSchema = raw['schemaVersion']
  if (typeof rawSchema === 'number' && Number.isInteger(rawSchema)) {
    return rawSchema
  }
  return raw['executionEnvelope'] !== undefined ? EXECUTION_ENVELOPE_SCHEMA_VERSION : 1
}

function upgradeOfflineEntry(raw: unknown): OfflineQueueEntry | undefined {
  if (!isPlainRecord(raw) || !hasRequiredOfflineFields(raw)) {
    return undefined
  }
  const normalized = normalizeLegacyOfflineStatus(raw['status'])
  if (normalized === undefined) {
    return undefined
  }
  if (
    raw['executionEnvelope'] !== undefined &&
    !isOfflineExecutionEnvelope(raw['executionEnvelope'])
  ) {
    return undefined
  }
  if (raw['intent'] !== undefined && !isDurableWriteIntent(raw['intent'])) {
    return undefined
  }
  const base = raw as unknown as OfflineQueueEntry
  return {
    ...base,
    schemaVersion: resolveOfflineSchemaVersion(raw),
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
  scope: EffectScopeInput,
  env: StackRuntimeEnv,
): Promise<readonly OfflineQueueEntry[]> {
  const storage = env.storage()
  const resolved = resolveEffectScope(scope)
  if (storage === undefined || resolved.stackId === '') {
    return []
  }
  return parseRawLegacyQueue(
    resolved.stackId,
    await storage.getItem(queueStorageKey(scope)),
    env.now(),
  )
}

async function removeLegacyEntryAsync(
  scope: EffectScopeInput,
  entryId: string,
  env: StackRuntimeEnv,
): Promise<void> {
  const storage = env.storage()
  const resolved = resolveEffectScope(scope)
  if (storage === undefined || resolved.stackId === '') {
    return
  }
  const key = queueStorageKey(scope)
  const raw = await storage.getItem(key)
  if (raw === null || raw.trim() === '') {
    return
  }
  if (entryId === `quarantined-${resolved.stackId}`) {
    await storage.removeItem(key)
    return
  }
  const legacy = parseRawLegacyQueue(resolved.stackId, raw, env.now())
  if (legacy.some((item) => item.status === 'quarantined')) {
    return
  }
  const remaining = legacy.filter((item) => item.id !== entryId)
  if (remaining.length === legacy.length) {
    return
  }
  if (remaining.length === 0) {
    await storage.removeItem(key)
    return
  }
  await storage.setItem(key, JSON.stringify(remaining))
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
  readonly scope: EffectScopeInput
  readonly entryId: string
  readonly claim: JournalRecord<OfflineQueueEntry, unknown>
  readonly store: JournalStore
  readonly env: StackRuntimeEnv
}): Promise<void> {
  const { scope, entryId, claim, store, env } = options
  try {
    await deleteJournalIndexRecord({
      store,
      scopeKey: offlineItemScopeKey(scope, entryId),
      nowMs: env.now(),
    })
    const legacyItemKey = legacyOfflineItemScopeKey(scope, entryId)
    if (legacyItemKey !== '') {
      await deleteJournalIndexRecord({ store, scopeKey: legacyItemKey, nowMs: env.now() })
    }
    await removeLegacyEntryAsync(scope, entryId, env)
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

type LegacyRecordAttribution =
  | { readonly kind: 'match'; readonly entryId: string }
  | { readonly kind: 'other-scope' }
  | { readonly kind: 'ambiguous'; readonly entryId: string; readonly reason: string }

function attributeLegacyOfflineRecord(
  scope: EffectScopeInput,
  legacyPrefix: string,
  record: JournalRecord<OfflineQueueEntry, unknown>,
): LegacyRecordAttribution {
  const suffix = record.scopeKey.slice(legacyPrefix.length)
  const legacySeg = legacyEffectScopeSegment(scope)
  if (isPlainRecord(record.payload) && typeof record.payload['specId'] === 'string') {
    const payloadSpecId = record.payload['specId'].trim()
    const payloadBranch =
      typeof record.payload['branchPlant'] === 'string' ? record.payload['branchPlant'] : undefined
    const payloadMatchesScope =
      payloadSpecId === legacySeg ||
      sameEffectScope({ stackId: payloadSpecId, branchPlant: payloadBranch }, scope)
    if (!payloadMatchesScope) {
      return { kind: 'other-scope' }
    }
    const payloadId =
      typeof record.payload['id'] === 'string' && record.payload['id'].trim() !== ''
        ? record.payload['id'].trim()
        : suffix
    return { kind: 'match', entryId: payloadId }
  }
  if (suffix.includes('.')) {
    return {
      kind: 'ambiguous',
      entryId: suffix,
      reason: `Ambiguous legacy offline record "${record.scopeKey}" cannot be mapped unambiguously to a Stack scope. Verify in JD Edwards before continuing.`,
    }
  }
  return { kind: 'match', entryId: suffix }
}

function collectV2ItemRecordsIntoMap(
  scope: EffectScopeInput,
  itemRecords: readonly JournalRecord<OfflineQueueEntry, unknown>[],
  entriesById: Map<string, OfflineQueueEntry>,
  v2EntryIds: Set<string>,
  now: number,
): void {
  const stackId = resolveEffectScope(scope).stackId
  for (const itemRecord of itemRecords) {
    const segments = matchEffectScopeKey(itemRecord.scopeKey, 'offline-item', scope, 1)
    if (segments === undefined) {
      continue
    }
    const entryId = segments[0] ?? ''
    v2EntryIds.add(entryId)
    if (itemRecord.status === 'quarantined') {
      entriesById.set(
        entryId,
        buildQuarantinedQueueEntry(stackId, now, {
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
        buildQuarantinedQueueEntry(stackId, now, {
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

function collectLegacyItemRecordsIntoMap(
  scope: EffectScopeInput,
  legacyItemPrefix: string,
  legacyRecords: readonly JournalRecord<OfflineQueueEntry, unknown>[],
  entriesById: Map<string, OfflineQueueEntry>,
  v2EntryIds: ReadonlySet<string>,
  now: number,
): void {
  const stackId = resolveEffectScope(scope).stackId
  for (const itemRecord of legacyRecords) {
    const attribution = attributeLegacyOfflineRecord(scope, legacyItemPrefix, itemRecord)
    if (attribution.kind === 'other-scope') {
      continue
    }
    if (attribution.kind === 'ambiguous') {
      entriesById.set(
        attribution.entryId,
        buildQuarantinedQueueEntry(stackId, now, {
          id: attribution.entryId,
          scopeKey: itemRecord.scopeKey,
          attemptId: itemRecord.attemptId,
          revision: itemRecord.revision,
          lastError: attribution.reason,
        }),
      )
      continue
    }
    const entryId = attribution.entryId
    if (v2EntryIds.has(entryId)) {
      entriesById.set(
        entryId,
        buildQuarantinedQueueEntry(stackId, now, {
          id: entryId,
          scopeKey: itemRecord.scopeKey,
          attemptId: itemRecord.attemptId,
          revision: itemRecord.revision,
          lastError: `Ambiguous offline item "${entryId}" exists in both v2 and legacy storage ("${itemRecord.scopeKey}"). Verify in JD Edwards before discarding.`,
        }),
      )
      continue
    }
    if (itemRecord.status === 'quarantined') {
      entriesById.set(
        entryId,
        buildQuarantinedQueueEntry(stackId, now, {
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
        buildQuarantinedQueueEntry(stackId, now, {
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
  readonly scope: EffectScopeInput
  readonly entryId: string
  readonly claim: JournalRecord<OfflineQueueEntry, unknown>
  readonly entriesById: Map<string, OfflineQueueEntry>
  readonly store: JournalStore
  readonly env: StackRuntimeEnv
  readonly now: number
  readonly seenClaimEntryIds: Set<string>
}): Promise<void> {
  const { scope, entryId, claim, entriesById, store, env, now, seenClaimEntryIds } = options
  const stackId = resolveEffectScope(scope).stackId
  if (claim.status === 'confirmed') {
    entriesById.delete(entryId)
    await finalizeRetainedConfirmedOfflineClaim({ scope, entryId, claim, store, env })
    return
  }
  if (!isBlockingStatus(claim.status)) {
    return
  }
  if (seenClaimEntryIds.has(entryId)) {
    entriesById.set(
      entryId,
      buildQuarantinedQueueEntry(stackId, now, {
        id: entryId,
        scopeKey: claim.scopeKey,
        attemptId: claim.attemptId,
        revision: claim.revision,
        lastError: `Ambiguous blocking offline claims exist for "${entryId}" across current and legacy keys. Verify in JD Edwards before discarding.`,
      }),
    )
    return
  }
  seenClaimEntryIds.add(entryId)
  const existing = entriesById.get(entryId)
  if (existing === undefined) {
    entriesById.set(entryId, reconstructEntryFromClaim(stackId, entryId, claim, now))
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
  scope: EffectScopeInput,
  env: StackRuntimeEnv,
): Promise<readonly OfflineQueueEntry[]> {
  const resolved = resolveEffectScope(scope)
  if (resolved.stackId === '') {
    return []
  }
  const store = createStackMutationJournalStore(env)
  const legacySeg = legacyEffectScopeSegment(scope)
  const legacyItemPrefix = `${OFFLINE_ITEM_SCOPE_PREFIX}${legacySeg}.`
  const legacyClaimPrefix = `${OFFLINE_ENTRY_SCOPE_PREFIX}${legacySeg}.`
  const v2AllRecords = await store.list<OfflineQueueEntry>(V2_OFFLINE_LIST_PREFIX)
  const legacyAllRecords = await store.list<OfflineQueueEntry>(LEGACY_OFFLINE_LIST_PREFIX)
  const legacyEntries = await readLegacyOfflineQueueAsync(scope, env)
  const legacyItemRecords = legacyAllRecords.filter((rec) =>
    rec.scopeKey.startsWith(legacyItemPrefix),
  )
  const legacyClaimRecords = legacyAllRecords.filter((rec) =>
    rec.scopeKey.startsWith(legacyClaimPrefix),
  )

  const now = env.now()
  const entriesById = new Map<string, OfflineQueueEntry>()
  const v2EntryIds = new Set<string>()
  for (const legacy of legacyEntries) {
    entriesById.set(legacy.id, legacy)
  }
  collectV2ItemRecordsIntoMap(scope, v2AllRecords, entriesById, v2EntryIds, now)
  collectLegacyItemRecordsIntoMap(
    scope,
    legacyItemPrefix,
    legacyItemRecords,
    entriesById,
    v2EntryIds,
    now,
  )

  const seenClaimEntryIds = new Set<string>()
  for (const claim of v2AllRecords) {
    const segments = matchEffectScopeKey(claim.scopeKey, 'offline-entry', scope, 1)
    if (segments === undefined) {
      continue
    }
    await overlayOfflineClaimRecordAsync({
      scope,
      entryId: segments[0] ?? '',
      claim,
      entriesById,
      store,
      env,
      now,
      seenClaimEntryIds,
    })
  }
  for (const claim of legacyClaimRecords) {
    const attribution = attributeLegacyOfflineRecord(scope, legacyClaimPrefix, claim)
    if (attribution.kind === 'other-scope') {
      continue
    }
    if (attribution.kind === 'ambiguous') {
      if (isBlockingStatus(claim.status)) {
        entriesById.set(
          attribution.entryId,
          buildQuarantinedQueueEntry(resolved.stackId, now, {
            id: attribution.entryId,
            scopeKey: claim.scopeKey,
            attemptId: claim.attemptId,
            revision: claim.revision,
            lastError: attribution.reason,
          }),
        )
      }
      continue
    }
    await overlayOfflineClaimRecordAsync({
      scope,
      entryId: attribution.entryId,
      claim,
      entriesById,
      store,
      env,
      now,
      seenClaimEntryIds,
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
  const scope = entryEffectScope(entry)
  await putJournalIndexRecord({
    store,
    scopeKey: offlineItemScopeKey(scope, entry.id),
    payload: entry,
    nowMs: env.now(),
    idPrefix: 'oqi',
  })
  const legacyItemKey = legacyOfflineItemScopeKey(scope, entry.id)
  if (legacyItemKey !== '') {
    await deleteJournalIndexRecord({ store, scopeKey: legacyItemKey, nowMs: env.now() })
  }
  await removeLegacyEntryAsync(scope, entry.id, env)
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

function isOfflineEntryClaimScopeKey(key: string | undefined): key is string {
  if (key === undefined) {
    return false
  }
  return (
    parseEffectScopeKey(key)?.kind === 'offline-entry' || key.startsWith(OFFLINE_ENTRY_SCOPE_PREFIX)
  )
}

async function releaseEntryJournalClaimAsync(
  specId: EffectScopeInput,
  entry: OfflineQueueEntry | undefined,
  env: StackRuntimeEnv,
  message: string,
): Promise<void> {
  if (entry === undefined) {
    return
  }
  const store = createStackMutationJournalStore(env)
  const claimScopeKey = isOfflineEntryClaimScopeKey(entry.scopeKey)
    ? entry.scopeKey
    : offlineEntryScopeKey(specId, entry.id)
  let record = await store.read(claimScopeKey)
  let resolvedScopeKey = claimScopeKey
  if (record === null && !isOfflineEntryClaimScopeKey(entry.scopeKey)) {
    const legacyKey = legacyOfflineEntryScopeKey(specId, entry.id)
    if (legacyKey !== '') {
      record = await store.read(legacyKey)
      resolvedScopeKey = legacyKey
    }
  }
  if (record === null || !isBlockingStatus(record.status)) {
    return
  }
  const token = resolveOfflineEntryClaimToken(resolvedScopeKey, entry, record)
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
  const scope = entryEffectScope(entry)
  return withOfflineQueueRmwLock(scope, env, async () => {
    const existing = await readOfflineQueueAsync(scope, env)
    if (existing.some((item) => item.status === 'quarantined')) {
      throw new Error(CORRUPT_QUEUE_MESSAGE)
    }
    if (existing.length >= MAX_OFFLINE_QUEUE_ITEMS) {
      throw new Error(
        `Offline outbox reached the ${MAX_OFFLINE_QUEUE_ITEMS}-item limit. Sync queued items before adding more.`,
      )
    }
    const store = createStackMutationJournalStore(env)
    const queued: OfflineQueueEntry = {
      schemaVersion: entry.schemaVersion ?? EXECUTION_ENVELOPE_SCHEMA_VERSION,
      ...entry,
      status: 'queued',
      attempts: 0,
    }
    await persistOfflineItemAsync(queued, store, env)
    return sortOfflineEntries([...existing, queued])
  })
}

/** Discards a single entry after releasing any blocking durable claim via `attestAttempt`. */
export async function discardOfflineEntryAsync(
  specId: EffectScopeInput,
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
    const legacyItemKey = legacyOfflineItemScopeKey(specId, entryId)
    if (legacyItemKey !== '') {
      await deleteJournalIndexRecord({
        store,
        scopeKey: legacyItemKey,
        nowMs: env.now(),
        allowQuarantined: true,
      })
    }
    if (
      target?.scopeKey !== undefined &&
      target.scopeKey.startsWith(OFFLINE_ITEM_SCOPE_PREFIX) &&
      target.scopeKey !== legacyItemKey
    ) {
      await deleteJournalIndexRecord({
        store,
        scopeKey: target.scopeKey,
        nowMs: env.now(),
        allowQuarantined: true,
      })
    }
    await removeLegacyEntryAsync(specId, entryId, env)
    return existing.filter((entry) => entry.id !== entryId)
  })
}

/** Marks a conflicted entry back to `queued` after releasing its durable claim via `attestAttempt`. */
export async function requeueOfflineEntryAsync(
  specId: EffectScopeInput,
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
  specId: EffectScopeInput,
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
  specId: EffectScopeInput,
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
  const legacyItemKey = legacyOfflineItemScopeKey(specId, entryId)
  if (legacyItemKey !== '') {
    const legacyItemRec = await store.read<OfflineQueueEntry>(legacyItemKey)
    if (legacyItemRec !== null && legacyItemRec.status !== 'quarantined') {
      const upgraded = upgradeOfflineEntry(legacyItemRec.payload)
      if (upgraded !== undefined) {
        return upgraded
      }
    }
  }
  const legacy = await readLegacyOfflineQueueAsync(specId, env)
  return legacy.find((item) => item.id === entryId)
}

async function verifyAndMarkEntryPending(
  specId: EffectScopeInput,
  entryId: string,
  token: {
    readonly scopeKey: string
    readonly attemptId: string
    readonly revision: string
  },
  store: JournalStore,
  env: StackRuntimeEnv,
  verifyEnvelope?: (entry: OfflineQueueEntry) => ExecutionEnvelopeVerification,
): Promise<
  | { readonly ok: true; readonly entry: OfflineQueueEntry }
  | { readonly ok: false; readonly discarded: boolean; readonly reason: string }
> {
  return withOfflineQueueRmwLock(specId, env, async () => {
    const liveEntry = await readLiveItemForVerification(specId, entryId, store, env)
    if (liveEntry === undefined) {
      return {
        ok: false,
        discarded: true,
        reason: 'Offline entry was discarded before sending to JD Edwards.',
      }
    }
    if (liveEntry.status !== 'queued') {
      return {
        ok: false,
        discarded: true,
        reason: `Offline entry is no longer queued (current status: ${liveEntry.status}).`,
      }
    }
    if (verifyEnvelope !== undefined) {
      const check = verifyEnvelope(liveEntry)
      if (!check.ok) {
        return {
          ok: false,
          discarded: false,
          reason: check.message,
        }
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
  specId: EffectScopeInput,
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
      const legacyItemKey = legacyOfflineItemScopeKey(specId, pending.id)
      if (legacyItemKey !== '') {
        await deleteJournalIndexRecord({ store, scopeKey: legacyItemKey, nowMs: env.now() })
      }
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
  specId: EffectScopeInput,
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

export interface FlushOfflineQueueOptions {
  /**
   * Optional execution-envelope verifier invoked BEFORE claiming and re-verified under lock
   * immediately before dispatch. Returning `{ ok: false, message }` pauses/rejects the entry
   * (`not-sent`, zero transport calls) and halts FIFO sync.
   */
  readonly verifyEnvelope?:
    | ((entry: OfflineQueueEntry) => ExecutionEnvelopeVerification)
    | undefined
  /** Optional session/work-ticket liveness guard checked before and after lock/journal awaits. */
  readonly beforeSend?: (() => boolean) | undefined
  /** Optional intent compiler used before durable claim when a persisted entry lacks a frozen `intent`. */
  readonly prepareIntent?:
    | ((entry: OfflineQueueEntry) => DurableWriteIntent | undefined)
    | undefined
}

function checkOfflineSendBarrier(
  beforeSend: (() => boolean) | undefined,
  signal: { readonly aborted: boolean; readonly reason?: unknown } | undefined,
): DispatchResult<unknown> | undefined {
  if (signal?.aborted === true) {
    return {
      outcome: 'rejected',
      dispatch: 'not-sent',
      error: signal.reason,
      message:
        signal.reason instanceof Error
          ? signal.reason.message
          : 'Active lock lease aborted before sending.',
    }
  }
  if (beforeSend !== undefined && !beforeSend()) {
    return {
      outcome: 'rejected',
      dispatch: 'not-sent',
      message: 'Session changed before sending.',
    }
  }
  return undefined
}

async function dispatchQueuedHeadEntry(options: {
  readonly specId: EffectScopeInput
  readonly head: OfflineQueueEntry
  readonly scopeKey: string
  readonly store: JournalStore
  readonly env: StackRuntimeEnv
  readonly verifyEnvelope?:
    | ((entry: OfflineQueueEntry) => ExecutionEnvelopeVerification)
    | undefined
  readonly beforeSend?: (() => boolean) | undefined
  readonly prepareIntent?:
    | ((entry: OfflineQueueEntry) => DurableWriteIntent | undefined)
    | undefined
  readonly execute: (
    entry: OfflineQueueEntry,
    attempt: ClaimedAttempt<OfflineQueueEntry>,
  ) => Promise<{ readonly status: JdeOutcomeStatus; readonly message: string }>
}): Promise<{
  readonly effectResult: Awaited<ReturnType<typeof runDurableEffect<OfflineQueueEntry, unknown>>>
  readonly pendingEntry: OfflineQueueEntry
  readonly discardedBeforeSend: boolean
}> {
  const { specId, head, scopeKey, store, env, verifyEnvelope, beforeSend, prepareIntent, execute } =
    options
  let pendingEntry: OfflineQueueEntry = head
  let discardedBeforeSend = false
  const resolvedIntent = head.intent ?? prepareIntent?.(head)
  const claimPayload: OfflineQueueEntry =
    resolvedIntent !== undefined ? { ...head, intent: resolvedIntent } : head

  const effectResult = await runDurableEffect<OfflineQueueEntry, unknown>({
    store,
    scopeKey,
    attemptId: createUniqueToken('oq-att'),
    payload: claimPayload,
    allowBestEffortMutations: env.mutationDurability === 'accept-best-effort',
    terminal: 'retain',
    clock: env.now,
    createId: () => createUniqueToken('oq-rev'),
    isRejectedError: isThrownNotSentRejection,
    dispatch: async (attempt, signal): Promise<DispatchResult<unknown>> => {
      const preBarrier = checkOfflineSendBarrier(beforeSend, signal)
      if (preBarrier !== undefined) {
        return preBarrier
      }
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
          verifyEnvelope,
        )
        if (!verified.ok) {
          discardedBeforeSend = verified.discarded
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
      const postBarrier = checkOfflineSendBarrier(beforeSend, signal)
      if (postBarrier !== undefined) {
        return postBarrier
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

async function settleFlushedEntryResult(options: {
  readonly specId: EffectScopeInput
  readonly store: JournalStore
  readonly env: StackRuntimeEnv
  readonly dispatched: Awaited<ReturnType<typeof dispatchQueuedHeadEntry>>
}): Promise<{
  readonly action: 'continue' | 'break'
  readonly syncedDelta: number
  readonly conflictDelta: number
  readonly remaining: readonly OfflineQueueEntry[]
}> {
  const { specId, store, env, dispatched } = options
  const { effectResult, pendingEntry, discardedBeforeSend } = dispatched
  const receiptToken = {
    scopeKey: effectResult.record.scopeKey,
    attemptId: effectResult.record.attemptId,
    revision: effectResult.record.revision,
  }
  if (discardedBeforeSend) {
    await bestEffortReleaseTerminalRecord({ store, token: receiptToken, env })
    return {
      action: 'continue',
      syncedDelta: 0,
      conflictDelta: 0,
      remaining: await readOfflineQueueAsync(specId, env),
    }
  }
  if (effectResult.outcome === 'confirmed') {
    const settled = await settleEntrySuccessById(specId, pendingEntry, store, env)
    if (settled.ok) {
      await bestEffortReleaseTerminalRecord({ store, token: receiptToken, env })
      return {
        action: 'continue',
        syncedDelta: 1,
        conflictDelta: 0,
        remaining: settled.remaining,
      }
    }
    // Keep the retained 'confirmed' receipt in JournalStore until storage recovers.
    return {
      action: 'break',
      syncedDelta: 0,
      conflictDelta: 1,
      remaining: settled.remaining,
    }
  }
  if (effectResult.outcome === 'rejected') {
    const remaining = await settleEntryOutcomeById(
      specId,
      pendingEntry,
      'rejected',
      effectResult.message ?? 'EnterpriseOne rejected this offline transaction.',
      store,
      env,
    )
    await bestEffortReleaseTerminalRecord({ store, token: receiptToken, env })
    return { action: 'break', syncedDelta: 0, conflictDelta: 1, remaining }
  }
  const remaining = await settleEntryOutcomeById(
    specId,
    pendingEntry,
    'uncertain',
    effectResult.message ?? 'EnterpriseOne did not confirm this offline transaction.',
    store,
    env,
    receiptToken,
  )
  return { action: 'break', syncedDelta: 0, conflictDelta: 1, remaining }
}

async function settleCaughtFlushConflict(options: {
  readonly specId: EffectScopeInput
  readonly head: OfflineQueueEntry
  readonly scopeKey: string
  readonly store: JournalStore
  readonly env: StackRuntimeEnv
  readonly caught: unknown
}): Promise<readonly OfflineQueueEntry[]> {
  const detail = options.caught instanceof Error ? options.caught.message : String(options.caught)
  const status = options.caught instanceof AttemptConflictError ? 'uncertain' : 'rejected'
  const blockingToken = await readBlockingTokenForConflict(
    options.store,
    options.scopeKey,
    options.caught,
  )
  return settleEntryOutcomeById(
    options.specId,
    options.head,
    status,
    detail,
    options.store,
    options.env,
    blockingToken,
  )
}

/**
 * Drains queued offline entries in deterministic FIFO order through `@tamesystems/durable-effects`
 * `runDurableEffect`.
 *
 * Verifies any bound `OfflineExecutionEnvelope` before claiming and again under lock immediately
 * before dispatch (refusing mismatches as `not-sent` with zero transport calls), atomically claims
 * each entry in `JournalStore` BEFORE invoking JD Edwards, re-verifies the live queued item under
 * lock (preventing send-after-discard), and retains terminal receipts (`terminal: 'retain'`) until
 * outbox removal completes so a post-confirm storage write failure never demotes a confirmed write
 * to `'uncertain'`.
 */
export async function flushOfflineQueueAsync(
  specId: EffectScopeInput,
  env: StackRuntimeEnv,
  execute: (
    entry: OfflineQueueEntry,
    attempt: ClaimedAttempt<OfflineQueueEntry>,
  ) => Promise<{ readonly status: JdeOutcomeStatus; readonly message: string }>,
  options?: FlushOfflineQueueOptions,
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
    const verified = options?.verifyEnvelope?.(head)
    if (verified !== undefined && !verified.ok) {
      remaining = await settleEntryOutcomeById(
        specId,
        head,
        'rejected',
        verified.message,
        store,
        env,
      )
      conflicts += 1
      break
    }
    const scopeKey = offlineEntryScopeKey(specId, head.id)

    let dispatched: Awaited<ReturnType<typeof dispatchQueuedHeadEntry>>
    try {
      dispatched = await dispatchQueuedHeadEntry({
        specId,
        head,
        scopeKey,
        store,
        env,
        verifyEnvelope: options?.verifyEnvelope,
        beforeSend: options?.beforeSend,
        prepareIntent: options?.prepareIntent,
        execute,
      })
    } catch (caught: unknown) {
      remaining = await settleCaughtFlushConflict({ specId, head, scopeKey, store, env, caught })
      conflicts += 1
      break
    }

    const settled = await settleFlushedEntryResult({ specId, store, env, dispatched })
    synced += settled.syncedDelta
    conflicts += settled.conflictDelta
    remaining = settled.remaining
    if (settled.action === 'break') {
      break
    }
  }

  return { synced, conflicts, remaining }
}
