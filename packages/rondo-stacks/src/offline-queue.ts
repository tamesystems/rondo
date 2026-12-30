import {
  AttemptConflictError,
  attestAttempt,
  checkClaimedAttemptAuthority,
  isBlockingStatus,
  runDurableEffect,
  type AttemptToken,
  type ClaimedAttempt,
  type DispatchResult,
  type JournalDataEntry,
  type JournalReader,
  type JournalRecord,
  type JournalRecordStatus,
  type JournalStore,
} from '@tamesystems/durable-effects'
import type { OrchestrationPayload } from '@tamesystems/rondo-host'

import {
  mutationCheckpointTokenOf,
  WriterMayBeLiveError,
  type StackRuntimeEnv,
} from './bulk-recovery.ts'
import { classifyThrown, isThrownNotSentRejection, type JdeOutcomeStatus } from './classify.ts'
import { acquireDurableScopeAdmissionLock } from './durable-domain.ts'
import { isDurableWriteIntent, type DurableWriteIntent } from './durable-write-capability.ts'
import {
  EXECUTION_ENVELOPE_SCHEMA_VERSION,
  isOfflineExecutionEnvelope,
  verifySessionExecutionEnvelope,
  type ExecutionEnvelopeVerification,
  type OfflineExecutionEnvelope,
  type SessionExecutionEnvelope,
} from './execution-envelope.ts'
import {
  bestEffortReleaseTerminalRecord,
  createStackMutationJournalStore,
  createUniqueToken,
  deleteJournalIndexRecord,
  findBlockingScopeClaimAsync,
  getJournalIndexRecord,
  listJournalIndexRecords,
  putJournalIndexRecord,
} from './mutation-checkpoint-journal.ts'
import { runChildEffect, type RunChildEffectResult } from './run-child-effect.ts'
import {
  effectScopeKey,
  effectScopePrefix,
  matchEffectScopeKey,
  parseEffectScopeKey,
  resolveEffectScope,
  type EffectScopeInput,
} from './scope-key.ts'

// Opt-in deterministic FIFO offline store-and-forward queue for explicitly marked
// `offlineQueueable: true` orchestrations, converged onto `@tamesystems/durable-effects`.
// Both outbox items (`v2|offline-item|...`) and dispatch claims (`v2|offline-entry|...`)
// live in the same `JournalStore` durability domain, re-verifying live queued status and the
// persisted `OfflineExecutionEnvelope` under lock immediately before dispatch (no send-after-discard,
// no cross-user/env/remapped-binding replay), and retaining terminal receipts until outbox
// cleanup completes (no post-confirm drop to uncertain).

const MAX_OFFLINE_QUEUE_ITEMS = 200
const INTERRUPTED_DISPATCH_MESSAGE =
  'Interrupted while sending to JD Edwards — verify in EnterpriseOne before retrying or discarding.'
const SETTLEMENT_WRITE_ERROR_MESSAGE =
  'Confirmed by JD Edwards, but failed to update the local outbox — receipt retained for automatic cleanup on next sync.'
const CORRUPT_QUEUE_MESSAGE =
  'Offline outbox record could not be parsed. Verify queued transactions in JD Edwards before discarding or syncing.'

const OFFLINE_DRAIN_LOCK_PREFIX = 'e1-stacks.offline-drain.'
const runRetainedEffect: typeof runDurableEffect = (opts) =>
  runDurableEffect({ ...opts, terminal: 'retain' })

interface ProjectedOfflineItem {
  readonly entry: OfflineQueueEntry
  itemRev: string | null
}

function offlineDrainLockName(scope: EffectScopeInput): string {
  return resolveEffectScope(scope).stackId === ''
    ? `${OFFLINE_DRAIN_LOCK_PREFIX}empty`
    : `${OFFLINE_DRAIN_LOCK_PREFIX}${effectScopeKey('offline-entry', scope)}`
}

export function offlineEntryScopeKey(scope: EffectScopeInput, entryId: string): string {
  return effectScopeKey('offline-entry', scope, entryId)
}

export function offlineItemScopeKey(scope: EffectScopeInput, entryId: string): string {
  return effectScopeKey('offline-item', scope, entryId)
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
  readonly approvalDecision?: 'approve' | 'reject' | undefined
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

function entryEffectScope(
  entry: Pick<OfflineQueueEntry, 'specId' | 'branchPlant'>,
): EffectScopeInput {
  return entry.branchPlant !== undefined
    ? { stackId: entry.specId, branchPlant: entry.branchPlant }
    : entry.specId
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

function sortProjectedOfflineItems(
  items: readonly ProjectedOfflineItem[],
): readonly ProjectedOfflineItem[] {
  return [...items].sort(
    (a, b) =>
      a.entry.createdAt - b.entry.createdAt ||
      Number(a.entry.id > b.entry.id) - Number(a.entry.id < b.entry.id),
  )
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

const OFFLINE_STRING_FIELDS: readonly string[] = [
  'id',
  'specId',
  'bindingKey',
  'orchestration',
  'label',
]
const OFFLINE_ENTRY_STATUSES: ReadonlySet<string> = new Set([
  'queued',
  'pending',
  'rejected',
  'uncertain',
  'quarantined',
])

function hasOfflineEntryShape(obj: Record<string, unknown>): boolean {
  return (
    obj['schemaVersion'] === EXECUTION_ENVELOPE_SCHEMA_VERSION &&
    OFFLINE_STRING_FIELDS.every((field) => typeof obj[field] === 'string') &&
    typeof obj['createdAt'] === 'number' &&
    typeof obj['status'] === 'string' &&
    OFFLINE_ENTRY_STATUSES.has(obj['status'])
  )
}

function parsePersistedOfflineEntry(raw: unknown): OfflineQueueEntry | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return undefined
  }
  const obj = raw as Record<string, unknown>
  if (!hasOfflineEntryShape(obj)) {
    return undefined
  }
  if (
    obj['executionEnvelope'] !== undefined &&
    !isOfflineExecutionEnvelope(obj['executionEnvelope'])
  ) {
    return undefined
  }
  if (obj['intent'] !== undefined && !isDurableWriteIntent(obj['intent'])) {
    return undefined
  }
  return raw as OfflineQueueEntry
}

function reconstructEntryFromClaim(
  specId: string,
  entryId: string,
  claim: JournalRecord<OfflineQueueEntry, unknown>,
  now: number,
): OfflineQueueEntry {
  const status: OfflineQueueStatus = claim.status === 'quarantined' ? 'quarantined' : 'uncertain'
  const parsed = parsePersistedOfflineEntry(claim.payload)
  if (parsed !== undefined) {
    return {
      ...parsed,
      scopeKey: claim.scopeKey,
      attemptId: claim.attemptId,
      revision: claim.revision,
      status,
      lastError:
        parsed.lastError ?? claim.quarantineReason ?? claim.message ?? INTERRUPTED_DISPATCH_MESSAGE,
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

async function finalizeRetainedConfirmedOfflineClaim(
  options: RetainedConfirmation & {
    readonly scope: EffectScopeInput
    readonly store: JournalStore
    readonly env: StackRuntimeEnv
  },
): Promise<void> {
  const { scope, entryId, claim, item, store, env } = options
  try {
    if (item?.status === 'corrupt') {
      return
    }
    if (item !== null) {
      await deleteJournalIndexRecord({
        store,
        scopeKey: offlineItemScopeKey(scope, entryId),
        ifMatch: item.revision,
      })
    }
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

type OfflineClaim = JournalRecord<OfflineQueueEntry, unknown>
type OfflineItemRec = JournalDataEntry<OfflineQueueEntry>

function projectQuarantinedItem(
  specId: string,
  entryId: string,
  itemRec: OfflineItemRec,
  blocking: OfflineClaim | null,
  now: number,
): OfflineQueueEntry {
  const err = itemRec.status === 'corrupt' ? itemRec.reason : undefined
  return buildQuarantinedQueueEntry(specId, now, {
    id: entryId,
    scopeKey: blocking ? blocking.scopeKey : itemRec.key,
    ...(blocking ? { attemptId: blocking.attemptId } : {}),
    revision: blocking ? blocking.revision : itemRec.revision,
    lastError: err || blocking?.quarantineReason || CORRUPT_QUEUE_MESSAGE,
  })
}

function applyBlockingClaim(parsed: OfflineQueueEntry, claim: OfflineClaim): OfflineQueueEntry {
  return {
    ...parsed,
    scopeKey: claim.scopeKey,
    attemptId: claim.attemptId,
    revision: claim.revision,
    status: claim.status === 'quarantined' ? 'quarantined' : 'uncertain',
    lastError:
      parsed.lastError ?? claim.quarantineReason ?? claim.message ?? INTERRUPTED_DISPATCH_MESSAGE,
  }
}

function projectOfflineEntry(
  specId: string,
  entryId: string,
  itemRec: OfflineItemRec | null,
  claim: OfflineClaim | null,
  now: number,
): ProjectedOfflineItem | 'confirmed' | undefined {
  if (claim?.status === 'confirmed') {
    return 'confirmed'
  }
  const blocking = claim !== null && isBlockingStatus(claim.status) ? claim : null
  if (itemRec === null) {
    return blocking
      ? { entry: reconstructEntryFromClaim(specId, entryId, blocking, now), itemRev: null }
      : undefined
  }
  const parsed = itemRec.status === 'ok' ? parsePersistedOfflineEntry(itemRec.value) : undefined
  let entry: OfflineQueueEntry
  if (parsed === undefined) {
    entry = projectQuarantinedItem(specId, entryId, itemRec, blocking, now)
  } else if (blocking && parsed.status !== 'quarantined') {
    entry = applyBlockingClaim(parsed, blocking)
  } else {
    entry = normalizePersistedEntry(parsed)
  }
  return { entry, itemRev: itemRec.revision }
}

function indexByEntryId<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
  kind: 'offline-item' | 'offline-entry',
  scope: EffectScopeInput,
): Map<string, T> {
  const map = new Map<string, T>()
  for (const item of items) {
    const seg = matchEffectScopeKey(keyOf(item), kind, scope, 1)
    if (seg !== undefined) {
      map.set(seg[0] ?? '', item)
    }
  }
  return map
}

const listOfflineEntryClaims = (reader: JournalReader, scope: EffectScopeInput) =>
  reader.list<OfflineQueueEntry>(effectScopePrefix('offline-entry', scope))

interface RetainedConfirmation {
  readonly entryId: string
  readonly claim: OfflineClaim
  readonly item: OfflineItemRec | null
}

async function readOfflineQueueItemsAsync(
  scope: EffectScopeInput,
  env: StackRuntimeEnv,
): Promise<{
  readonly entries: readonly ProjectedOfflineItem[]
  readonly confirmed: readonly RetainedConfirmation[]
}> {
  const resolved = resolveEffectScope(scope)
  if (resolved.stackId === '') {
    return { entries: [], confirmed: [] }
  }
  const store = createStackMutationJournalStore(env)
  const [v2ItemEntries, v2ClaimRecords] = await Promise.all([
    listJournalIndexRecords<OfflineQueueEntry>(store, effectScopePrefix('offline-item', scope)),
    listOfflineEntryClaims(store, scope),
  ])

  const now = env.now()
  const itemsById = indexByEntryId(v2ItemEntries, (r) => r.key, 'offline-item', scope)
  const claimsById = indexByEntryId(v2ClaimRecords, (c) => c.scopeKey, 'offline-entry', scope)
  const entries: ProjectedOfflineItem[] = []
  const confirmed: RetainedConfirmation[] = []
  for (const entryId of new Set([...itemsById.keys(), ...claimsById.keys()])) {
    const item = itemsById.get(entryId) ?? null
    const claim = claimsById.get(entryId) ?? null
    const res = projectOfflineEntry(resolved.stackId, entryId, item, claim, now)
    if (res === 'confirmed' && claim !== null) {
      confirmed.push({ entryId, claim, item })
    } else if (res !== undefined && res !== 'confirmed') {
      entries.push(res)
    }
  }
  return { entries: sortProjectedOfflineItems(entries), confirmed }
}

async function prepareOfflineQueueForWrite(
  scope: EffectScopeInput,
  env: StackRuntimeEnv,
): Promise<readonly ProjectedOfflineItem[]> {
  const { entries, confirmed } = await readOfflineQueueItemsAsync(scope, env)
  const store = createStackMutationJournalStore(env)
  for (const receipt of confirmed) {
    await finalizeRetainedConfirmedOfflineClaim({ scope, ...receipt, store, env })
  }
  return entries
}

export async function readOfflineQueueAsync(
  scope: EffectScopeInput,
  env: StackRuntimeEnv,
): Promise<readonly OfflineQueueEntry[]> {
  return (await readOfflineQueueItemsAsync(scope, env)).entries.map((item) => item.entry)
}

async function persistOfflineItemAsync(
  item: ProjectedOfflineItem,
  store: JournalStore,
  _env: StackRuntimeEnv,
): Promise<void> {
  const scope = entryEffectScope(item.entry)
  const saved = await putJournalIndexRecord({
    store,
    scopeKey: offlineItemScopeKey(scope, item.entry.id),
    payload: item.entry,
    ifMatch: item.itemRev,
  })
  item.itemRev = saved.revision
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
  return key !== undefined && parseEffectScopeKey(key)?.kind === 'offline-entry'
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
  const record = await store.read(claimScopeKey)
  if (record === null || !isBlockingStatus(record.status)) {
    return
  }
  const token = resolveOfflineEntryClaimToken(claimScopeKey, entry, record)
  const result = await attestAttempt({
    store,
    token,
    verdict: record.status === 'quarantined' ? 'discard-quarantined' : 'absent',
    message,
    allowBestEffortMutations: env.mutationDurability === 'accept-best-effort',
    clock: env.now,
    createId: () => createUniqueToken('oqr-rev'),
  })
  if (result.verdict === 'retry-after') {
    throw new WriterMayBeLiveError(result.retryAfterMs)
  }
}

/** Appends a mutation entry to the durable FIFO outbox in `JournalStore` via per-entry CAS. */
export async function enqueueOfflineMutationAsync(
  entry: Omit<OfflineQueueEntry, 'status' | 'attempts' | 'schemaVersion'>,
  env: StackRuntimeEnv,
): Promise<readonly OfflineQueueEntry[]> {
  const scope = entryEffectScope(entry)
  const existing = await prepareOfflineQueueForWrite(scope, env)
  if (existing.some((item) => item.entry.status === 'quarantined')) {
    throw new Error(CORRUPT_QUEUE_MESSAGE)
  }
  if (existing.length >= MAX_OFFLINE_QUEUE_ITEMS) {
    throw new Error(
      `Offline outbox reached the ${MAX_OFFLINE_QUEUE_ITEMS}-item limit. Sync queued items before adding more.`,
    )
  }
  if (existing.some((item) => item.entry.id === entry.id && item.itemRev === null)) {
    throw new AttemptConflictError(`Offline entry "${entry.id}" already has an active claim.`, {
      scopeKey: offlineItemScopeKey(scope, entry.id),
    })
  }
  const store = createStackMutationJournalStore(env)
  const queued: OfflineQueueEntry = {
    schemaVersion: EXECUTION_ENVELOPE_SCHEMA_VERSION,
    ...entry,
    status: 'queued',
    attempts: 0,
  }
  await persistOfflineItemAsync({ entry: queued, itemRev: null }, store, env)
  return sortOfflineEntries([...existing.map((item) => item.entry), queued])
}

export interface OfflineEntryCommandOptions {
  readonly expectedToken?: AttemptToken | undefined
  readonly expectedEnvelope?: SessionExecutionEnvelope | undefined
  readonly currentEnvelope: SessionExecutionEnvelope
}

function assertOfflineEntryTokenMatches(
  scopeKey: string,
  target: OfflineQueueEntry,
  token: OfflineEntryCommandOptions['expectedToken'],
  noun: string,
): void {
  if (
    token === undefined &&
    (target.status === 'queued' ||
      target.status === 'rejected' ||
      mutationCheckpointTokenOf(target) === undefined)
  ) {
    return
  }
  if (
    token === undefined ||
    target.scopeKey !== token.scopeKey ||
    target.attemptId !== token.attemptId ||
    target.revision !== token.revision
  ) {
    throw new AttemptConflictError(
      `Cannot ${noun} offline entry "${target.id}": displayed claim token does not match the live entry.`,
      {
        scopeKey,
        existingAttemptId: target.attemptId,
        expectedRevision: token?.revision,
        actualRevision: target.revision,
      },
    )
  }
}

function assertOfflineEntryCommandAllowed(
  specId: EffectScopeInput,
  target: OfflineQueueEntry,
  options: OfflineEntryCommandOptions,
  noun: string,
): void {
  const scopeKey = target.scopeKey ?? offlineEntryScopeKey(specId, target.id)
  assertOfflineEntryTokenMatches(scopeKey, target, options.expectedToken, noun)
  if (options.expectedEnvelope !== undefined) {
    const expectedCheck = verifySessionExecutionEnvelope({
      persisted: options.expectedEnvelope,
      currentEnvelope: options.currentEnvelope,
      noun: `offline ${noun}`,
    })
    if (!expectedCheck.ok) {
      throw new AttemptConflictError(expectedCheck.message, {
        scopeKey,
        existingAttemptId: target.attemptId,
        actualRevision: target.revision,
      })
    }
  }
  if (target.status === 'quarantined') {
    return
  }
  const persistedCheck = verifySessionExecutionEnvelope({
    persisted: target.executionEnvelope,
    currentEnvelope: options.currentEnvelope,
    noun: `offline ${noun}`,
  })
  if (!persistedCheck.ok) {
    throw new AttemptConflictError(persistedCheck.message, {
      scopeKey,
      existingAttemptId: target.attemptId,
      actualRevision: target.revision,
    })
  }
}

async function prepareOfflineItemForCommand(
  scope: EffectScopeInput,
  entryId: string,
  store: JournalStore,
  env: StackRuntimeEnv,
  options: OfflineEntryCommandOptions,
): Promise<ProjectedOfflineItem | undefined> {
  if (options?.currentEnvelope === undefined) {
    throw new TypeError('A current execution envelope is required for offline reconciliation.')
  }
  const [item, claim] = await Promise.all([
    getJournalIndexRecord<OfflineQueueEntry>(store, offlineItemScopeKey(scope, entryId)),
    store.read<OfflineQueueEntry>(offlineEntryScopeKey(scope, entryId)),
  ])
  const stackId = resolveEffectScope(scope).stackId
  const res = projectOfflineEntry(stackId, entryId, item, claim, env.now())
  if (options.expectedToken !== undefined && (res === 'confirmed' || res === undefined)) {
    throw new AttemptConflictError(
      'The displayed claim is no longer active. Refresh the offline queue.',
      {
        scopeKey: offlineEntryScopeKey(scope, entryId),
        expectedRevision: options.expectedToken.revision,
        actualRevision: claim?.revision,
      },
    )
  }
  if (res === 'confirmed' && claim !== null) {
    await finalizeRetainedConfirmedOfflineClaim({ scope, entryId, claim, item, store, env })
  }
  return res === 'confirmed' ? undefined : res
}

/** Discards a single entry after verifying its execution envelope and releasing any blocking durable claim via `attestAttempt`. */
export async function discardOfflineEntryAsync(
  specId: EffectScopeInput,
  entryId: string,
  env: StackRuntimeEnv,
  options: OfflineEntryCommandOptions,
): Promise<readonly OfflineQueueEntry[]> {
  const store = createStackMutationJournalStore(env)
  const target = await prepareOfflineItemForCommand(specId, entryId, store, env, options)
  if (target !== undefined) {
    assertOfflineEntryCommandAllowed(specId, target.entry, options, 'discard')
    await releaseEntryJournalClaimAsync(
      specId,
      target.entry,
      env,
      'Operator discarded offline entry after verifying JD Edwards.',
    )
    if (target.itemRev === null) {
      return readOfflineQueueAsync(specId, env)
    }
    await deleteJournalIndexRecord({
      store,
      scopeKey: offlineItemScopeKey(specId, entryId),
      ifMatch: target.itemRev,
      allowQuarantined: true,
    })
  }
  return readOfflineQueueAsync(specId, env)
}

/** Marks a conflicted entry back to `queued` after verifying its execution envelope and releasing its durable claim via `attestAttempt`. */
export async function requeueOfflineEntryAsync(
  specId: EffectScopeInput,
  entryId: string,
  env: StackRuntimeEnv,
  options: OfflineEntryCommandOptions,
): Promise<readonly OfflineQueueEntry[]> {
  const store = createStackMutationJournalStore(env)
  const target = await prepareOfflineItemForCommand(specId, entryId, store, env, options)
  if (target !== undefined) {
    if (target.entry.status === 'quarantined') {
      throw new Error('Quarantined offline entries cannot be requeued; discard after inspection.')
    }
    assertOfflineEntryCommandAllowed(specId, target.entry, options, 'reconciliation')
    await releaseEntryJournalClaimAsync(
      specId,
      target.entry,
      env,
      'Operator verified entry absent in JD Edwards and requeued for explicit retry.',
    )
    const requeued: OfflineQueueEntry = {
      ...target.entry,
      status: 'queued',
      scopeKey: undefined,
      attemptId: undefined,
      revision: undefined,
      lastError: undefined,
    }
    await persistOfflineItemAsync({ entry: requeued, itemRev: target.itemRev }, store, env)
  }
  return readOfflineQueueAsync(specId, env)
}

async function peekHeadItem(
  specId: EffectScopeInput,
  env: StackRuntimeEnv,
): Promise<
  | { readonly kind: 'ready'; readonly item: ProjectedOfflineItem }
  | { readonly kind: 'halted'; readonly remaining: readonly OfflineQueueEntry[] }
> {
  const projected = await prepareOfflineQueueForWrite(specId, env)
  const live = projected.map((item) => item.entry)
  if (live.length > 0) {
    const head = live.find(
      (item) => isOfflineConflictStatus(item.status) || item.status === 'queued',
    )
    if (head === undefined || isOfflineConflictStatus(head.status)) {
      return { kind: 'halted', remaining: live }
    }
    const item = projected.find((candidate) => candidate.entry === head)
    return { kind: 'ready', item: item ?? { entry: head, itemRev: null } }
  }
  return { kind: 'halted', remaining: live }
}

async function readLiveItemForVerification(
  specId: EffectScopeInput,
  entryId: string,
  store: JournalStore,
): Promise<ProjectedOfflineItem | undefined> {
  const itemRec = await getJournalIndexRecord<OfflineQueueEntry>(
    store,
    offlineItemScopeKey(specId, entryId),
  )
  const parsed = itemRec?.status === 'ok' ? parsePersistedOfflineEntry(itemRec.value) : undefined
  return parsed && itemRec ? { entry: parsed, itemRev: itemRec.revision } : undefined
}

async function verifyAndMarkEntryPending(
  specId: EffectScopeInput,
  entryId: string,
  peekedItemRev: string | null,
  token: AttemptToken,
  store: JournalStore,
  env: StackRuntimeEnv,
  verifyEnvelope?: (entry: OfflineQueueEntry) => ExecutionEnvelopeVerification,
): Promise<
  | { readonly ok: true; readonly entry: ProjectedOfflineItem }
  | { readonly ok: false; readonly discarded: boolean | 'conflict'; readonly reason: string }
> {
  try {
    const liveItem = await readLiveItemForVerification(specId, entryId, store)
    if (liveItem === undefined) {
      return {
        ok: false,
        discarded: true,
        reason: 'Offline entry was discarded before sending to JD Edwards.',
      }
    }
    const liveEntry = liveItem.entry
    if (liveEntry.status !== 'queued') {
      return {
        ok: false,
        discarded: 'conflict',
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
    const pendingEntry: OfflineQueueEntry = {
      ...liveEntry,
      status: 'pending',
      attempts: liveEntry.attempts + 1,
      scopeKey: token.scopeKey,
      attemptId: token.attemptId,
      revision: token.revision,
      lastError: undefined,
    }
    const pending: ProjectedOfflineItem = {
      entry: pendingEntry,
      itemRev: peekedItemRev ?? liveItem.itemRev,
    }
    await persistOfflineItemAsync(pending, store, env)
    return { ok: true, entry: pending }
  } catch (caught: unknown) {
    if (!(caught instanceof AttemptConflictError)) {
      throw caught
    }
    const gone = (await readLiveItemForVerification(specId, entryId, store)) === undefined
    return { ok: false, discarded: gone ? true : 'conflict', reason: 'Offline entry changed.' }
  }
}

async function settleEntrySuccessById(
  specId: EffectScopeInput,
  pending: ProjectedOfflineItem,
  store: JournalStore,
  env: StackRuntimeEnv,
): Promise<{ readonly ok: boolean; readonly remaining: readonly OfflineQueueEntry[] }> {
  const scopeKey = offlineItemScopeKey(specId, pending.entry.id)
  try {
    await deleteJournalIndexRecord({ store, scopeKey, ifMatch: pending.itemRev })
    const remaining = await readOfflineQueueAsync(specId, env)
    return { ok: true, remaining }
  } catch (caught: unknown) {
    if (
      caught instanceof AttemptConflictError &&
      (await getJournalIndexRecord(store, scopeKey)) === null
    ) {
      return { ok: true, remaining: await readOfflineQueueAsync(specId, env) }
    }
    const remaining = await readOfflineQueueAsync(specId, env).catch(() => [
      { ...pending.entry, lastError: SETTLEMENT_WRITE_ERROR_MESSAGE },
    ])
    return { ok: false, remaining }
  }
}

function ownsOfflineSettlement(
  scopeKey: string,
  pending: OfflineQueueEntry,
  claim: JournalRecord<unknown, unknown> | null,
  token: AttemptToken | null,
): boolean {
  if (token === null) {
    return claim === null && pending.status === 'queued'
  }
  // Settlement advances the journal revision. The pending outbox token still
  // has its original revision, guarded separately by the item CAS.
  return (
    claim !== null &&
    token.scopeKey === scopeKey &&
    claim.scopeKey === token.scopeKey &&
    claim.attemptId === token.attemptId &&
    claim.revision === token.revision &&
    (pending.status === 'queued' ||
      (pending.scopeKey === token.scopeKey && pending.attemptId === token.attemptId))
  )
}

function resolveSettledOfflineTokenFields(
  status: 'queued' | 'rejected' | 'uncertain',
  token: AttemptToken | null,
): Partial<OfflineQueueEntry> {
  if (status === 'uncertain' && token !== null) {
    return token
  }
  if (status === 'queued') {
    return { scopeKey: undefined, attemptId: undefined, revision: undefined }
  }
  return {}
}

async function settleEntryOutcomeById(
  specId: EffectScopeInput,
  pendingItem: ProjectedOfflineItem,
  status: 'queued' | 'rejected' | 'uncertain',
  lastError: string,
  store: JournalStore,
  env: StackRuntimeEnv,
  token: AttemptToken | null,
): Promise<readonly OfflineQueueEntry[]> {
  const { entry: pending, itemRev } = pendingItem
  const scopeKey = offlineEntryScopeKey(specId, pending.id)
  const claim = await store.read(scopeKey)
  if (itemRev !== null && ownsOfflineSettlement(scopeKey, pending, claim, token)) {
    try {
      const settled: ProjectedOfflineItem = {
        entry: {
          ...pending,
          ...resolveSettledOfflineTokenFields(status, token),
          status,
          lastError,
        },
        itemRev,
      }
      await persistOfflineItemAsync(settled, store, env)
    } catch (caught: unknown) {
      if (!(caught instanceof AttemptConflictError)) {
        throw caught
      }
    }
  }
  return readOfflineQueueAsync(specId, env)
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

function buildCrossScopeOfflineConflict(
  crossBlocking: JournalRecord<unknown, unknown>,
  pendingEntry: ProjectedOfflineItem,
) {
  const msg = `Another tab or earlier action has an unresolved ${crossBlocking.status} claim ("${crossBlocking.scopeKey}") in this Stack. Refresh and reconcile before syncing offline entries.`
  const conflict = new AttemptConflictError(msg, {
    scopeKey: crossBlocking.scopeKey,
    existingAttemptId: crossBlocking.attemptId,
    existingStatus: crossBlocking.status,
    actualRevision: crossBlocking.revision,
  })
  return {
    effectResult: {
      kind: 'conflict' as const,
      message: msg,
      blockingToken: {
        scopeKey: crossBlocking.scopeKey,
        attemptId: crossBlocking.attemptId,
        revision: crossBlocking.revision,
      },
      error: conflict,
    },
    pendingEntry,
    claimedToken: null,
    discardedBeforeSend: false as const,
    envelopeMismatch: false,
  }
}

async function dispatchQueuedHeadEntry(options: {
  readonly specId: EffectScopeInput
  readonly head: ProjectedOfflineItem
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
  readonly effectResult: RunChildEffectResult<OfflineQueueEntry, unknown>
  readonly pendingEntry: ProjectedOfflineItem
  readonly claimedToken: AttemptToken | null
  readonly discardedBeforeSend: boolean | 'conflict'
  readonly envelopeMismatch: boolean
}> {
  const { specId, head, scopeKey, store, env, verifyEnvelope, beforeSend, prepareIntent, execute } =
    options
  let pendingEntry: ProjectedOfflineItem = head
  let claimedToken: AttemptToken | null = null
  let discardedBeforeSend: boolean | 'conflict' = false
  let envelopeMismatch = false
  const peekedItemRev = head.itemRev
  const resolvedIntent = head.entry.intent ?? prepareIntent?.(head.entry)
  const claimPayload: OfflineQueueEntry =
    resolvedIntent !== undefined ? { ...head.entry, intent: resolvedIntent } : head.entry

  const admissionLease = await acquireDurableScopeAdmissionLock(store, env, specId)
  let leaseReleased = false
  const releaseAdmission = () => {
    if (!leaseReleased) {
      leaseReleased = true
      admissionLease.release()
    }
  }
  try {
    const destFilter =
      head.entry.executionEnvelope !== undefined
        ? {
            environment: head.entry.executionEnvelope.environment,
            targetIdentity: head.entry.executionEnvelope.targetIdentity,
          }
        : undefined
    const crossBlocking = await findBlockingScopeClaimAsync(store, specId, scopeKey, destFilter)
    if (crossBlocking !== undefined) {
      releaseAdmission()
      return buildCrossScopeOfflineConflict(crossBlocking, pendingEntry)
    }

    const effectResult = await runChildEffect<OfflineQueueEntry, unknown>({
      store,
      scopeKey,
      attemptPrefix: 'oq',
      attemptId: createUniqueToken('oq-att'),
      payload: claimPayload,
      admit: () => {
        releaseAdmission()
        return beforeSend !== undefined ? beforeSend() : true
      },
      allowBestEffortMutations: env.mutationDurability === 'accept-best-effort',
      runEffect: runRetainedEffect,
      clock: env.now,
      createId: () => createUniqueToken('oq-rev'),
      isRejectedError: isThrownNotSentRejection,
      dispatch: async (attempt): Promise<DispatchResult<unknown>> => {
        claimedToken = {
          scopeKey: attempt.scopeKey,
          attemptId: attempt.attemptId,
          revision: attempt.revision,
        }
        try {
          const verified = await verifyAndMarkEntryPending(
            specId,
            head.entry.id,
            peekedItemRev,
            claimedToken,
            store,
            env,
            verifyEnvelope,
          )
          if (!verified.ok) {
            discardedBeforeSend = verified.discarded
            if (verified.discarded === false) {
              envelopeMismatch = true
            }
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
        const authority = checkClaimedAttemptAuthority(attempt)
        if (!authority.ok) {
          return {
            outcome: 'rejected',
            dispatch: 'not-sent',
            error: authority.cause,
            message: authority.detail,
          }
        }
        try {
          const res = await execute(pendingEntry.entry, attempt)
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

    return { effectResult, pendingEntry, claimedToken, discardedBeforeSend, envelopeMismatch }
  } finally {
    releaseAdmission()
  }
}

async function settleConfirmedOrRejectedOfflineEntry(options: {
  readonly specId: EffectScopeInput
  readonly store: JournalStore
  readonly env: StackRuntimeEnv
  readonly dispatched: Awaited<ReturnType<typeof dispatchQueuedHeadEntry>>
  readonly receiptToken: AttemptToken
}): Promise<{
  readonly action: 'continue' | 'break'
  readonly syncedDelta: number
  readonly conflictDelta: number
  readonly remaining: readonly OfflineQueueEntry[]
}> {
  const { specId, store, env, dispatched, receiptToken } = options
  const { effectResult, pendingEntry } = dispatched
  if (effectResult.kind === 'confirmed') {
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
    return { action: 'break', syncedDelta: 0, conflictDelta: 1, remaining: settled.remaining }
  }
  if (effectResult.kind === 'rejected') {
    const keepResumable = effectResult.dispatch === 'not-sent' && !dispatched.envelopeMismatch
    const remaining = await settleEntryOutcomeById(
      specId,
      pendingEntry,
      keepResumable ? 'queued' : 'rejected',
      effectResult.message ?? 'EnterpriseOne rejected this offline transaction.',
      store,
      env,
      receiptToken,
    )
    await bestEffortReleaseTerminalRecord({ store, token: receiptToken, env })
    return { action: 'break', syncedDelta: 0, conflictDelta: keepResumable ? 0 : 1, remaining }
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
  if (
    effectResult.kind === 'conflict' ||
    (effectResult.kind === 'confirmed' && effectResult.alreadyConfirmed)
  ) {
    const remaining = await readOfflineQueueAsync(specId, env)
    return { action: 'break', syncedDelta: 0, conflictDelta: 0, remaining }
  }
  if (effectResult.kind === 'error') {
    if (dispatched.claimedToken === null) {
      throw effectResult.error
    }
    const remaining = await settleEntryOutcomeById(
      specId,
      pendingEntry,
      'uncertain',
      effectResult.message,
      store,
      env,
      dispatched.claimedToken,
    )
    return { action: 'break', syncedDelta: 0, conflictDelta: 1, remaining }
  }
  const receiptToken = effectResult.token
  if (discardedBeforeSend !== false) {
    await bestEffortReleaseTerminalRecord({ store, token: receiptToken, env })
    return {
      action: discardedBeforeSend === true ? 'continue' : 'break',
      syncedDelta: 0,
      conflictDelta: 0,
      remaining: await readOfflineQueueAsync(specId, env),
    }
  }
  return settleConfirmedOrRejectedOfflineEntry({ specId, store, env, dispatched, receiptToken })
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
  const locks = env.locks()
  if (locks !== undefined) {
    return locks.request(offlineDrainLockName(specId), { ifAvailable: true }, async (lock) => {
      if (lock === null || lock === undefined) {
        return { synced: 0, conflicts: 0, remaining: await readOfflineQueueAsync(specId, env) }
      }
      return flushOfflineQueueLoopAsync(specId, env, execute, options)
    })
  }
  return flushOfflineQueueLoopAsync(specId, env, execute, options)
}

async function flushOfflineQueueLoopAsync(
  specId: EffectScopeInput,
  env: StackRuntimeEnv,
  execute: Parameters<typeof flushOfflineQueueAsync>[2],
  options?: FlushOfflineQueueOptions,
): Promise<OfflineSyncResult> {
  const store = createStackMutationJournalStore(env)
  let synced = 0
  let conflicts = 0
  let remaining: readonly OfflineQueueEntry[] = []

  while (true) {
    const next = await peekHeadItem(specId, env)
    if (next.kind === 'halted') {
      remaining = next.remaining
      break
    }
    const head = next.item
    const verified = options?.verifyEnvelope?.(head.entry)
    if (verified !== undefined && !verified.ok) {
      remaining = await settleEntryOutcomeById(
        specId,
        head,
        'rejected',
        verified.message,
        store,
        env,
        null,
      )
      conflicts += 1
      break
    }
    const scopeKey = offlineEntryScopeKey(specId, head.entry.id)

    const dispatched = await dispatchQueuedHeadEntry({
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
