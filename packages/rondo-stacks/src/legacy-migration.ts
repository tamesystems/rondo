import {
  AttemptConflictError,
  CheckpointWriteError,
  attestAttempt,
  buildLegacyJournalRecord,
  decodeJournalRecord,
  fnv1aHex,
  isBlockingStatus,
  releaseTerminalRecord,
  type JournalRecord,
  type JournalStepStatus,
  type JournalStore,
} from '@tamesystems/durable-effects'

import type { MutationCheckpoint, StackRuntimeEnv, StackStorage } from './bulk-recovery.ts'
import { isDurableWriteIntent } from './durable-write-capability.ts'
import {
  EXECUTION_ENVELOPE_SCHEMA_VERSION,
  isOfflineExecutionEnvelope,
  isTransactionExecutionEnvelope,
} from './execution-envelope.ts'
import type { BulkLedgerPayload, MutationCheckpointPayload } from './mutation-checkpoint-journal.ts'
import type {
  JournalRunRecord,
  JournalStepRecord,
  JournalSubUnitRecord,
} from './mutation-journal.ts'
import type { OfflineQueueEntry, OfflineQueueStatus } from './offline-queue.ts'
import {
  effectScopeKey,
  legacyEffectScopeSegment,
  parseEffectScopeKey,
  resolveEffectScope,
  sameEffectScope,
  type EffectScopeInput,
} from './scope-key.ts'

// Single compatibility reader and one-shot scope migration authority for pre-v2 (`v0.1.0`)
// checkpoints (`legacy-v010`), bulk ledgers (`legacy-bulk-v010`), transaction journals/claims
// (`legacy-tx-v010` / `e1-stacks.tx-*`), and offline queues/claims (`e1-stacks.offline-*`).
// Runs once per `(store, scope)` under a per-scope lock, migrating clean legacy records into
// versioned `v2|...` keys and recording a confirmed migration marker, while failing closed
// (quarantining and preserving raw evidence) on any corrupt, dual, or unattributable record.

export const LEGACY_MIGRATION_MARKER_PREFIX = 'e1-stacks.legacy-migrated.'
export const MUTATION_CHECKPOINT_PREFIX = 'e1-stacks.mutation-checkpoint.'
export const BULK_LEDGER_PREFIX = 'e1-stacks.bulk-ledger.'
export const LEGACY_JOURNAL_PREFIX = 'e1-stacks.mutation-journal.'
export const LEGACY_JOURNAL_QUARANTINE_PREFIX = 'e1-stacks.mutation-journal.quarantine.'
export const LEGACY_OFFLINE_QUEUE_PREFIX = 'e1-stacks.offline-queue.'

const LEGACY_MIGRATION_LOCK_PREFIX = 'e1-stacks.legacy-migrate.'
const LEGACY_TX_LIST_PREFIX = 'e1-stacks.tx-'
const LEGACY_TX_RUN_PREFIX = 'e1-stacks.tx-run.'
const LEGACY_TX_STEP_PREFIX = 'e1-stacks.tx-step.'
const LEGACY_TX_UNIT_PREFIX = 'e1-stacks.tx-unit.'
const LEGACY_TX_BLOB_PREFIX = 'e1-stacks.tx-blob.'
const LEGACY_TX_PRINT_PREFIX = 'e1-stacks.tx-print.'
const LEGACY_OFFLINE_LIST_PREFIX = 'e1-stacks.offline-'
const LEGACY_OFFLINE_ITEM_PREFIX = 'e1-stacks.offline-item.'
const LEGACY_OFFLINE_ENTRY_PREFIX = 'e1-stacks.offline-entry.'
const MAX_LEGACY_OFFLINE_ITEMS = 200

const CORRUPT_OFFLINE_QUEUE_MESSAGE =
  'Offline outbox record could not be parsed. Verify queued transactions in JD Edwards before discarding or syncing.'

const CORRUPT_JOURNAL_MALFORMED_MESSAGE =
  'Durable transaction journal contains unrecognized or malformed entries. Preserved raw record for recovery and blocked new writes.'

const CORRUPT_JOURNAL_PARSE_MESSAGE =
  'Durable transaction journal could not be parsed. Preserved raw record for recovery and blocked new writes.'

/** Unified compatibility result returned whenever v2 and legacy namespaces are inspected. */
export type LegacyCompatibilityResult<T> =
  | { readonly kind: 'absent' }
  | {
      readonly kind: 'resolved'
      readonly value: T
      readonly source: 'v2' | 'legacy'
      readonly scopeKey: string
    }
  | {
      readonly kind: 'ambiguous'
      readonly scopeKey: string
      readonly reason: string
      readonly record: JournalRecord<unknown, unknown>
    }

export interface LegacyScopeMigrationResult {
  readonly status: 'migrated' | 'already-migrated' | 'quarantined'
  readonly migratedCount: number
  readonly checkpointConflict?: JournalRecord<MutationCheckpointPayload, undefined> | undefined
  readonly bulkConflict?: JournalRecord<BulkLedgerPayload, undefined> | undefined
  readonly txCorrupt?: { readonly quarantineKey: string; readonly message: string } | undefined
  readonly offlineQuarantined?: readonly OfflineQueueEntry[] | undefined
}

let migrationTokenCounter = 0

function nextMigrationToken(prefix: string): string {
  const maybeCrypto = (globalThis as { readonly crypto?: { readonly randomUUID?: () => string } })
    .crypto
  if (typeof maybeCrypto?.randomUUID === 'function') {
    return `${prefix}-${maybeCrypto.randomUUID()}`
  }
  migrationTokenCounter += 1
  const rand = Math.random().toString(36).slice(2, 10)
  return `${prefix}-${Date.now().toString(36)}-${migrationTokenCounter.toString(36)}-${rand}`
}

function isPlainObject(raw: unknown): raw is Record<string, unknown> {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw)
}

function hasStrings(obj: Record<string, unknown>, keys: readonly string[]): boolean {
  return keys.every((key) => typeof obj[key] === 'string')
}

function hasNumbers(obj: Record<string, unknown>, keys: readonly string[]): boolean {
  return keys.every((key) => typeof obj[key] === 'number')
}

function isPromiseLike<T>(value: T | Promise<T>): value is Promise<T> {
  return typeof value === 'object' && value !== null && 'then' in value
}

/** Canonical marker key recording that one-shot legacy migration completed cleanly for `scope`. */
export function legacyMigrationMarkerKey(scope: EffectScopeInput): string {
  const resolved = resolveEffectScope(scope)
  if (resolved.stackId === '') {
    return ''
  }
  return `${LEGACY_MIGRATION_MARKER_PREFIX}${encodeURIComponent(resolved.stackId)}|${encodeURIComponent(resolved.branchPlant)}`
}

/** Read-only pre-v2 legacy checkpoint key used solely during compatibility reads and migration. */
export function legacyMutationCheckpointScopeKey(scope: EffectScopeInput): string {
  const seg = legacyEffectScopeSegment(scope)
  return seg !== '' ? `${MUTATION_CHECKPOINT_PREFIX}${seg}` : ''
}

/** Read-only pre-v2 legacy bulk ledger key used solely during compatibility reads and migration. */
export function legacyBulkLedgerScopeKey(scope: EffectScopeInput): string {
  const seg = legacyEffectScopeSegment(scope)
  return seg !== '' ? `${BULK_LEDGER_PREFIX}${seg}` : ''
}

export function legacyJournalStorageKey(scope: EffectScopeInput): string {
  const seg = legacyEffectScopeSegment(scope)
  return seg !== '' ? `${LEGACY_JOURNAL_PREFIX}${seg}` : ''
}

export function legacyOfflineQueueStorageKey(scope: EffectScopeInput): string {
  const seg = legacyEffectScopeSegment(scope)
  return seg !== '' ? `${LEGACY_OFFLINE_QUEUE_PREFIX}${seg}` : ''
}

export function legacyJournalQuarantineKey(scope: EffectScopeInput, suffix: string): string {
  const seg = legacyEffectScopeSegment(scope)
  return `${LEGACY_JOURNAL_QUARANTINE_PREFIX}${seg}.${suffix}`
}

/**
 * Pure unified compatibility resolver (`absent | resolved | ambiguous`) across candidate v2,
 * legacy, and optional explicit scope records. Never masks an active record behind an inactive
 * record in another namespace and never skips inspecting both namespaces.
 */
export function resolveCompatibleJournalRecords<T>(options: {
  readonly candidates: readonly (JournalRecord<T, unknown> | null | undefined)[]
  readonly isActive: (record: JournalRecord<T, unknown>) => boolean
  readonly subjectLabel: string
}): LegacyCompatibilityResult<JournalRecord<T, unknown>> {
  const distinctByKey = new Map<string, JournalRecord<T, unknown>>()
  for (const rec of options.candidates) {
    if (rec !== null && rec !== undefined && !distinctByKey.has(rec.scopeKey)) {
      distinctByKey.set(rec.scopeKey, rec)
    }
  }
  const active = Array.from(distinctByKey.values()).filter(options.isActive)
  const [first, second] = active
  if (first === undefined) {
    return { kind: 'absent' }
  }
  if (second !== undefined) {
    const reason = `Ambiguous ${options.subjectLabel} exist for both "${first.scopeKey}" and "${second.scopeKey}". Verify in JD Edwards and resolve both before continuing.`
    return {
      kind: 'ambiguous',
      scopeKey: first.scopeKey,
      reason,
      record: {
        ...first,
        status: 'quarantined',
        quarantineReason: reason,
      },
    }
  }
  const source: 'v2' | 'legacy' =
    parseEffectScopeKey(first.scopeKey) !== undefined ? 'v2' : 'legacy'
  return {
    kind: 'resolved',
    value: first,
    source,
    scopeKey: first.scopeKey,
  }
}

/**
 * Unified async compatibility reader that inspects ALL distinct keys among `v2Key`, `legacyKey`,
 * and optional `explicitScopeKey` so providing an explicit scope key never skips the alternate
 * namespace and an inactive record in one namespace never masks an active record in the other.
 */
export async function readCompatibleJournalRecord<T>(options: {
  readonly store: JournalStore
  readonly v2Key: string
  readonly legacyKey?: string | undefined
  readonly explicitScopeKey?: string | undefined
  readonly isActive: (record: JournalRecord<T, unknown>) => boolean
  readonly subjectLabel: string
}): Promise<LegacyCompatibilityResult<JournalRecord<T, unknown>>> {
  const keys = new Set<string>()
  if (options.v2Key !== '') {
    keys.add(options.v2Key)
  }
  if (options.legacyKey !== undefined && options.legacyKey !== '') {
    keys.add(options.legacyKey)
  }
  if (options.explicitScopeKey !== undefined && options.explicitScopeKey !== '') {
    keys.add(options.explicitScopeKey)
  }
  const candidates: (JournalRecord<T, unknown> | null)[] = []
  for (const key of keys) {
    candidates.push(await options.store.read<T, unknown>(key))
  }
  return resolveCompatibleJournalRecords({
    candidates,
    isActive: options.isActive,
    subjectLabel: options.subjectLabel,
  })
}

/** Synchronous compatibility helper for sync-only KV fast-paths (`readBulkLedger`, `inspectMutationCheckpointSync`). */
export function readSyncBlockingCompatibility<Payload>(options: {
  readonly storage: StackStorage
  readonly v2Key: string
  readonly legacyKey: string
  readonly decode: (
    scopeKey: string,
    raw: string | null,
  ) => JournalRecord<Payload, undefined> | null
  readonly subjectLabel: string
}):
  | { readonly kind: 'async' }
  | { readonly kind: 'ready'; readonly record: JournalRecord<Payload, undefined> | null } {
  const rawV2 = options.storage.getItem(options.v2Key)
  if (isPromiseLike(rawV2)) {
    rawV2.catch(() => undefined)
    return { kind: 'async' }
  }
  const rawLegacy = options.legacyKey !== '' ? options.storage.getItem(options.legacyKey) : null
  if (isPromiseLike(rawLegacy)) {
    rawLegacy.catch(() => undefined)
    return { kind: 'async' }
  }
  const compat = resolveCompatibleJournalRecords<Payload>({
    candidates: [
      options.decode(options.v2Key, rawV2),
      options.legacyKey !== '' ? options.decode(options.legacyKey, rawLegacy) : null,
    ],
    isActive: (rec) => isBlockingStatus(rec.status),
    subjectLabel: options.subjectLabel,
  })
  if (compat.kind === 'absent') {
    return { kind: 'ready', record: null }
  }
  if (compat.kind === 'ambiguous') {
    return {
      kind: 'ready',
      record: compat.record as JournalRecord<Payload, undefined>,
    }
  }
  return {
    kind: 'ready',
    record: compat.value as JournalRecord<Payload, undefined>,
  }
}

// ---------------------------------------------------------------------------
// Legacy v0.1.0 checkpoint & bulk decoders
// ---------------------------------------------------------------------------

interface LegacyMutationCheckpointRaw {
  readonly specId: string
  readonly bindingKey: string
  readonly orchestration: string
  readonly label: string
  readonly inputsSummary: string
  readonly message: string
  readonly updatedAt: number
  readonly status: 'in-flight' | 'unknown' | 'pending' | 'uncertain'
  readonly unitId?: string | undefined
  readonly resolvedInputs?: Readonly<Record<string, unknown>> | undefined
  readonly mappedPayload?: unknown
  readonly baselineRows?: readonly Readonly<Record<string, unknown>>[] | undefined
  readonly reconcileInputs?: Readonly<Record<string, unknown>> | undefined
}

interface LegacyBulkLedgerRaw {
  readonly ownerId: string
  readonly revision?: string | undefined
  readonly specId: string
  readonly label: string
  readonly total: number
  readonly completed: number
  readonly succeeded: number
  readonly failed: number
  readonly status: 'running' | 'stopped' | 'pending' | 'uncertain'
  readonly message: string
  readonly updatedAt: number
}

const LEGACY_CHECKPOINT_STATUSES: ReadonlySet<unknown> = new Set([
  'in-flight',
  'unknown',
  'pending',
  'uncertain',
])

const LEGACY_BULK_STATUSES: ReadonlySet<unknown> = new Set([
  'running',
  'stopped',
  'pending',
  'uncertain',
])

function isLegacyMutationCheckpoint(raw: unknown): raw is LegacyMutationCheckpointRaw {
  if (!isPlainObject(raw)) {
    return false
  }
  return (
    hasStrings(raw, [
      'specId',
      'bindingKey',
      'orchestration',
      'label',
      'inputsSummary',
      'message',
    ]) &&
    typeof raw['updatedAt'] === 'number' &&
    LEGACY_CHECKPOINT_STATUSES.has(raw['status'])
  )
}

function isLegacyBulkLedger(raw: unknown): raw is LegacyBulkLedgerRaw {
  if (!isPlainObject(raw)) {
    return false
  }
  return (
    hasStrings(raw, ['ownerId', 'specId', 'label', 'message']) &&
    hasNumbers(raw, ['total', 'completed', 'succeeded', 'failed', 'updatedAt']) &&
    LEGACY_BULK_STATUSES.has(raw['status'])
  )
}

function toLegacyCheckpointPayload(
  record: Pick<
    MutationCheckpoint,
    | 'specId'
    | 'bindingKey'
    | 'orchestration'
    | 'label'
    | 'inputsSummary'
    | 'unitId'
    | 'resolvedInputs'
    | 'mappedPayload'
    | 'baselineRows'
    | 'reconcileInputs'
  >,
): MutationCheckpointPayload {
  return {
    schemaVersion: 1,
    specId: record.specId,
    bindingKey: record.bindingKey,
    orchestration: record.orchestration,
    label: record.label,
    inputsSummary: record.inputsSummary,
    ...(record.unitId !== undefined ? { unitId: record.unitId } : {}),
    ...(record.resolvedInputs !== undefined ? { resolvedInputs: record.resolvedInputs } : {}),
    ...(record.mappedPayload !== undefined ? { mappedPayload: record.mappedPayload } : {}),
    ...(record.baselineRows !== undefined ? { baselineRows: record.baselineRows } : {}),
    ...(record.reconcileInputs !== undefined ? { reconcileInputs: record.reconcileInputs } : {}),
  }
}

function upgradeLegacyCheckpoint(
  scopeKey: string,
  legacy: LegacyMutationCheckpointRaw,
  rawJson: string,
): JournalRecord<MutationCheckpointPayload, undefined> {
  const rev = `legacy-v010-${fnv1aHex(rawJson)}`
  return buildLegacyJournalRecord({
    scopeKey,
    attemptId: rev,
    revision: rev,
    status: legacy.status === 'in-flight' || legacy.status === 'pending' ? 'pending' : 'uncertain',
    payload: toLegacyCheckpointPayload(legacy),
    message: legacy.message,
    createdAtMs: legacy.updatedAt,
    updatedAtMs: legacy.updatedAt,
  })
}

function upgradeLegacyBulkLedger(
  scopeKey: string,
  legacy: LegacyBulkLedgerRaw,
  rawJson: string,
): JournalRecord<BulkLedgerPayload, undefined> {
  const rev =
    legacy.revision !== undefined && legacy.revision.trim() !== ''
      ? legacy.revision.trim()
      : `legacy-bulk-v010-${fnv1aHex(rawJson)}`
  return buildLegacyJournalRecord({
    scopeKey,
    attemptId: rev,
    revision: rev,
    status: legacy.status === 'running' || legacy.status === 'pending' ? 'pending' : 'uncertain',
    payload: {
      schemaVersion: 1,
      legacyCountOnly: true,
      ownerId: legacy.ownerId,
      specId: legacy.specId,
      label: legacy.label,
      total: legacy.total,
      completed: legacy.completed,
      succeeded: legacy.succeeded,
      failed: legacy.failed,
    },
    message: legacy.message,
    createdAtMs: legacy.updatedAt,
    updatedAtMs: legacy.updatedAt,
  })
}

function decodeLegacyMutationCheckpoint(
  scopeKey: string,
  rawJson: string,
): JournalRecord<MutationCheckpointPayload, undefined> | null {
  try {
    const parsed: unknown = JSON.parse(rawJson)
    if (isLegacyMutationCheckpoint(parsed)) {
      return upgradeLegacyCheckpoint(scopeKey, parsed, rawJson)
    }
  } catch {
    return null
  }
  return null
}

function decodeLegacyBulkLedger(
  scopeKey: string,
  rawJson: string,
): JournalRecord<BulkLedgerPayload, undefined> | null {
  try {
    const parsed: unknown = JSON.parse(rawJson)
    if (isLegacyBulkLedger(parsed)) {
      return upgradeLegacyBulkLedger(scopeKey, parsed, rawJson)
    }
  } catch {
    return null
  }
  return null
}

/** `LegacyJournalRecordDecoder` hook for `createKeyValueJournalStore`. */
export function decodeLegacyStackRecord(
  scopeKey: string,
  rawJson: string,
): JournalRecord<unknown, undefined> | null {
  const kind = parseEffectScopeKey(scopeKey)?.kind
  if (kind === 'mutation-checkpoint' || scopeKey.startsWith(MUTATION_CHECKPOINT_PREFIX)) {
    return decodeLegacyMutationCheckpoint(scopeKey, rawJson)
  }
  if (kind === 'bulk-ledger' || scopeKey.startsWith(BULK_LEDGER_PREFIX)) {
    return decodeLegacyBulkLedger(scopeKey, rawJson)
  }
  return null
}

/**
 * Decodes either a v1 `@tamesystems/durable-effects` `JournalRecord` or a legacy `v0.1.0`
 * flat `MutationCheckpoint`. Unparseable or unsupported-version records are fail-closed
 * quarantined rather than discarded as `null`.
 */
export function decodeMutationCheckpointJournal(
  scopeKey: string,
  raw: string | null,
): JournalRecord<MutationCheckpointPayload, undefined> | null {
  if (raw === null) {
    return null
  }
  const upgraded = decodeLegacyMutationCheckpoint(scopeKey, raw)
  if (upgraded !== null) {
    return upgraded
  }
  return decodeJournalRecord<MutationCheckpointPayload, undefined>(scopeKey, raw)
}

/**
 * Decodes either a v1 `@tamesystems/durable-effects` `JournalRecord` or a legacy `v0.1.0`
 * flat `BulkLedgerRecord`. Unparseable or unsupported-version records are fail-closed
 * quarantined rather than discarded as `null`.
 */
export function decodeBulkLedgerJournal(
  scopeKey: string,
  raw: string | null,
): JournalRecord<BulkLedgerPayload, undefined> | null {
  if (raw === null) {
    return null
  }
  const upgraded = decodeLegacyBulkLedger(scopeKey, raw)
  if (upgraded !== null) {
    return upgraded
  }
  return decodeJournalRecord<BulkLedgerPayload, undefined>(scopeKey, raw)
}

// ---------------------------------------------------------------------------
// Legacy transaction journal & offline queue upgraders
// ---------------------------------------------------------------------------

const LEGACY_STEP_STATUS_MAP: Readonly<Record<string, JournalStepStatus>> = {
  pending: 'pending',
  dispatched: 'pending',
  confirmed: 'confirmed',
  succeeded: 'confirmed',
  skipped: 'confirmed',
  rejected: 'rejected',
  failed: 'rejected',
  uncertain: 'uncertain',
  unconfirmed: 'uncertain',
}

function normalizeLegacyStepStatus(
  rawStatus: unknown,
  existingAttemptId: unknown,
): { readonly status: JournalStepStatus; readonly attemptId?: string | undefined } | undefined {
  if (typeof rawStatus !== 'string') {
    return undefined
  }
  const status = LEGACY_STEP_STATUS_MAP[rawStatus]
  if (status === undefined) {
    return undefined
  }
  const existing =
    typeof existingAttemptId === 'string' && existingAttemptId !== ''
      ? existingAttemptId
      : undefined
  const attemptId = rawStatus === 'dispatched' ? (existing ?? 'legacy-dispatched') : existing
  return attemptId !== undefined ? { status, attemptId } : { status }
}

function upgradeSubUnit(raw: unknown): JournalSubUnitRecord | undefined {
  if (!isPlainObject(raw) || typeof raw['unitKey'] !== 'string') {
    return undefined
  }
  const normalized = normalizeLegacyStepStatus(raw['status'], raw['attemptId'])
  if (normalized === undefined) {
    return undefined
  }
  const unit = raw as unknown as JournalSubUnitRecord
  return {
    ...unit,
    status: normalized.status,
    ...(normalized.attemptId !== undefined ? { attemptId: normalized.attemptId } : {}),
  }
}

function upgradeStepRecord(raw: unknown): JournalStepRecord | undefined {
  if (!isPlainObject(raw) || typeof raw['stepId'] !== 'string') {
    return undefined
  }
  const normalized = normalizeLegacyStepStatus(raw['status'], raw['attemptId'])
  if (normalized === undefined) {
    return undefined
  }
  let subUnits: readonly JournalSubUnitRecord[] | undefined
  if (Array.isArray(raw['subUnits'])) {
    const upgraded: JournalSubUnitRecord[] = []
    for (const item of raw['subUnits']) {
      const u = upgradeSubUnit(item)
      if (u === undefined) {
        return undefined
      }
      upgraded.push(u)
    }
    subUnits = upgraded
  }
  const step = raw as unknown as JournalStepRecord
  return {
    ...step,
    status: normalized.status,
    ...(normalized.attemptId !== undefined ? { attemptId: normalized.attemptId } : {}),
    ...(subUnits !== undefined ? { subUnits } : {}),
  }
}

const RUN_STRING_FIELDS: readonly string[] = ['runId', 'specId', 'transactionId', 'label', 'status']

function isRunHeaderValid(raw: unknown): raw is Record<string, unknown> {
  return (
    isPlainObject(raw) &&
    hasStrings(raw, RUN_STRING_FIELDS) &&
    typeof raw['currentStepIndex'] === 'number' &&
    Array.isArray(raw['steps'])
  )
}

function resolveRunSchemaVersion(raw: Record<string, unknown>): number {
  const rawSchema = raw['schemaVersion']
  if (typeof rawSchema === 'number' && Number.isInteger(rawSchema)) {
    return rawSchema
  }
  return raw['executionEnvelope'] !== undefined ? EXECUTION_ENVELOPE_SCHEMA_VERSION : 1
}

/** Validates and upgrades a persisted `JournalRunRecord` (including legacy `v0.1.0` statuses & revision). */
export function upgradePersistedJournalRun(raw: unknown): JournalRunRecord | undefined {
  if (!isRunHeaderValid(raw)) {
    return undefined
  }
  const steps: JournalStepRecord[] = []
  for (const entry of raw['steps'] as unknown[]) {
    const upgraded = upgradeStepRecord(entry)
    if (upgraded === undefined) {
      return undefined
    }
    steps.push(upgraded)
  }
  if (
    raw['executionEnvelope'] !== undefined &&
    !isTransactionExecutionEnvelope(raw['executionEnvelope'])
  ) {
    return undefined
  }
  const run = raw as unknown as JournalRunRecord
  const revision =
    typeof raw['revision'] === 'string' && raw['revision'].trim() !== ''
      ? raw['revision']
      : `legacy-tx-v010-${fnv1aHex(JSON.stringify(raw))}`
  return {
    ...run,
    schemaVersion: resolveRunSchemaVersion(raw),
    revision,
    steps,
  }
}

/** Parses a legacy `e1-stacks.mutation-journal.<seg>` JSON array blob. */
export function parseLegacyJournalRaw(
  raw: string,
):
  | { readonly ok: true; readonly runs: readonly JournalRunRecord[] }
  | { readonly ok: false; readonly message: string } {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      return { ok: false, message: CORRUPT_JOURNAL_MALFORMED_MESSAGE }
    }
    const runs: JournalRunRecord[] = []
    for (const item of parsed) {
      const upgraded = upgradePersistedJournalRun(item)
      if (upgraded === undefined) {
        return { ok: false, message: CORRUPT_JOURNAL_MALFORMED_MESSAGE }
      }
      runs.push(upgraded)
    }
    return { ok: true, runs }
  } catch {
    return { ok: false, message: CORRUPT_JOURNAL_PARSE_MESSAGE }
  }
}

function normalizeLegacyOfflineStatus(rawStatus: unknown): OfflineQueueStatus | undefined {
  if (rawStatus === 'queued') {
    return 'queued'
  }
  if (rawStatus === 'pending' || rawStatus === 'dispatching' || rawStatus === 'syncing') {
    return 'pending'
  }
  if (rawStatus === 'rejected') {
    return 'rejected'
  }
  if (rawStatus === 'uncertain' || rawStatus === 'conflict') {
    return 'uncertain'
  }
  if (rawStatus === 'quarantined') {
    return 'quarantined'
  }
  return undefined
}

const OFFLINE_STRING_FIELDS: readonly string[] = [
  'id',
  'specId',
  'bindingKey',
  'orchestration',
  'label',
]

/** Validates and upgrades a persisted `OfflineQueueEntry` (including legacy `v0.1.0` statuses). */
export function upgradePersistedOfflineEntry(raw: unknown): OfflineQueueEntry | undefined {
  if (
    !isPlainObject(raw) ||
    !hasStrings(raw, OFFLINE_STRING_FIELDS) ||
    typeof raw['createdAt'] !== 'number'
  ) {
    return undefined
  }
  const status = normalizeLegacyOfflineStatus(raw['status'])
  if (status === undefined) {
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
  const rawSchema = raw['schemaVersion']
  let schemaVersion = 1
  if (typeof rawSchema === 'number' && Number.isInteger(rawSchema)) {
    schemaVersion = rawSchema
  } else if (raw['executionEnvelope'] !== undefined) {
    schemaVersion = EXECUTION_ENVELOPE_SCHEMA_VERSION
  }
  const base = raw as unknown as OfflineQueueEntry
  return {
    ...base,
    schemaVersion,
    status,
  }
}

function buildQuarantinedOfflineEntry(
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
    lastError: options?.lastError ?? CORRUPT_OFFLINE_QUEUE_MESSAGE,
  }
}

function parseLegacyOfflineQueueRaw(
  raw: string,
): { readonly ok: true; readonly entries: readonly OfflineQueueEntry[] } | { readonly ok: false } {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      return { ok: false }
    }
    const entries: OfflineQueueEntry[] = []
    for (const item of parsed.slice(0, MAX_LEGACY_OFFLINE_ITEMS)) {
      const upgraded = upgradePersistedOfflineEntry(item)
      if (upgraded === undefined) {
        return { ok: false }
      }
      entries.push(upgraded)
    }
    return { ok: true, entries }
  } catch {
    return { ok: false }
  }
}

// ---------------------------------------------------------------------------
// Unified legacy dot-delimited key attribution
// ---------------------------------------------------------------------------

type LegacyAttribution =
  | { readonly kind: 'match'; readonly segments: readonly string[] }
  | { readonly kind: 'other-scope' }
  | { readonly kind: 'ambiguous'; readonly idHint: string; readonly reason: string }

function payloadScopeStatus(
  scope: EffectScopeInput,
  payload: unknown,
): 'matches' | 'other-scope' | 'absent' {
  if (!isPlainObject(payload) || typeof payload['specId'] !== 'string') {
    return 'absent'
  }
  const payloadSpecId = payload['specId'].trim()
  if (payloadSpecId === '') {
    return 'absent'
  }
  const legacySeg = legacyEffectScopeSegment(scope)
  if (payloadSpecId === legacySeg) {
    return 'matches'
  }
  const payloadBranch =
    typeof payload['branchPlant'] === 'string' ? payload['branchPlant'] : undefined
  return sameEffectScope({ stackId: payloadSpecId, branchPlant: payloadBranch }, scope)
    ? 'matches'
    : 'other-scope'
}

function attributeLegacyKeyRecord(options: {
  readonly scope: EffectScopeInput
  readonly prefix: string
  readonly record: JournalRecord<unknown, unknown>
  readonly expectedSegments: number
  readonly subject: string
  readonly extractPayloadSegments?:
    | ((payload: Record<string, unknown>) => readonly string[] | undefined)
    | undefined
}): LegacyAttribution {
  const scopeStatus = payloadScopeStatus(options.scope, options.record.payload)
  if (scopeStatus === 'other-scope') {
    return { kind: 'other-scope' }
  }
  const suffix = options.record.scopeKey.slice(options.prefix.length)
  if (scopeStatus === 'matches' && isPlainObject(options.record.payload)) {
    const fromPayload = options.extractPayloadSegments?.(options.record.payload)
    if (fromPayload !== undefined && fromPayload.length === options.expectedSegments) {
      return { kind: 'match', segments: fromPayload }
    }
  }
  const parts = suffix.split('.')
  if (parts.length === options.expectedSegments && parts.every((p) => p.trim() !== '')) {
    return { kind: 'match', segments: parts }
  }
  if (scopeStatus === 'matches' && options.expectedSegments === 1 && suffix.trim() !== '') {
    return { kind: 'match', segments: [suffix] }
  }
  return {
    kind: 'ambiguous',
    idHint: suffix,
    reason: `Ambiguous legacy ${options.subject} "${options.record.scopeKey}" cannot be attributed unambiguously to a Stack scope. Verify in JD Edwards before continuing.`,
  }
}

// ---------------------------------------------------------------------------
// Internal JournalStore record migration primitives (never calls store.clear directly)
// ---------------------------------------------------------------------------

async function putConfirmedRecord(
  store: JournalStore,
  scopeKey: string,
  payload: unknown,
  nowMs: number,
  idPrefix: string,
  knownAbsent = false,
): Promise<void> {
  let expectedRevision: string | undefined
  if (!knownAbsent) {
    const existing = await store.read(scopeKey)
    if (existing !== null && existing.status === 'pending') {
      const settled = await store.settle({
        scopeKey,
        attemptId: existing.attemptId,
        expectedRevision: existing.revision,
        nextRevision: nextMigrationToken(`${idPrefix}-rec`),
        status: 'confirmed',
        nowMs,
      })
      expectedRevision = settled.revision
    } else if (
      existing !== null &&
      (existing.status === 'confirmed' || existing.status === 'rejected')
    ) {
      expectedRevision = existing.revision
    }
  }
  const claimed = await store.claim({
    scopeKey,
    attemptId: nextMigrationToken(`${idPrefix}-att`),
    nextRevision: nextMigrationToken(`${idPrefix}-rev`),
    ...(expectedRevision !== undefined ? { expectedRevision } : {}),
    payload,
    stepIndex: 0,
    steps: [],
    nowMs,
  })
  await store.settle({
    scopeKey,
    attemptId: claimed.attemptId,
    expectedRevision: claimed.revision,
    nextRevision: nextMigrationToken(`${idPrefix}-rev`),
    status: 'confirmed',
    nowMs,
  })
}

async function deleteMigratedIndexRecord(
  store: JournalStore,
  record: JournalRecord<unknown, unknown>,
  nowMs: number,
): Promise<void> {
  if (record.status === 'quarantined') {
    return
  }
  let target = record
  if (target.status === 'pending') {
    target = await store.settle({
      scopeKey: target.scopeKey,
      attemptId: target.attemptId,
      expectedRevision: target.revision,
      nextRevision: nextMigrationToken('mig-fin'),
      status: 'confirmed',
      nowMs,
    })
  }
  if (target.status === 'confirmed' || target.status === 'rejected') {
    await releaseTerminalRecord({
      store,
      token: {
        scopeKey: target.scopeKey,
        attemptId: target.attemptId,
        revision: target.revision,
      },
      allowBestEffortMutations: true,
    })
  }
}

async function migrateBlockingOrConfirmedRecord(options: {
  readonly store: JournalStore
  readonly v2Key: string
  readonly legacyRecord: JournalRecord<unknown, unknown>
  readonly env: StackRuntimeEnv
}): Promise<void> {
  const { store, v2Key, legacyRecord, env } = options
  const existingV2 = await store.read(v2Key)
  const expectedRevision =
    existingV2 !== null && (existingV2.status === 'confirmed' || existingV2.status === 'rejected')
      ? existingV2.revision
      : undefined
  if (legacyRecord.status === 'pending') {
    await store.claim({
      scopeKey: v2Key,
      attemptId: legacyRecord.attemptId,
      nextRevision: legacyRecord.revision,
      ...(expectedRevision !== undefined ? { expectedRevision } : {}),
      payload: legacyRecord.payload,
      stepIndex: legacyRecord.stepIndex,
      steps: legacyRecord.steps,
      nowMs: legacyRecord.createdAtMs,
    })
  } else if (legacyRecord.status === 'uncertain' || legacyRecord.status === 'confirmed') {
    const claimed = await store.claim({
      scopeKey: v2Key,
      attemptId: legacyRecord.attemptId,
      nextRevision: nextMigrationToken('mig-rev'),
      ...(expectedRevision !== undefined ? { expectedRevision } : {}),
      payload: legacyRecord.payload,
      stepIndex: legacyRecord.stepIndex,
      steps: legacyRecord.steps,
      nowMs: legacyRecord.createdAtMs,
    })
    await store.settle({
      scopeKey: v2Key,
      attemptId: claimed.attemptId,
      expectedRevision: claimed.revision,
      nextRevision: legacyRecord.revision,
      status: legacyRecord.status,
      ...(legacyRecord.output !== undefined ? { output: legacyRecord.output } : {}),
      ...(legacyRecord.message !== undefined ? { message: legacyRecord.message } : {}),
      nowMs: legacyRecord.updatedAtMs,
    })
  }
  await removeMigratedLegacyRecord(store, legacyRecord, env)
}

async function removeMigratedLegacyRecord(
  store: JournalStore,
  legacyRecord: JournalRecord<unknown, unknown>,
  env: StackRuntimeEnv,
): Promise<void> {
  const token = {
    scopeKey: legacyRecord.scopeKey,
    attemptId: legacyRecord.attemptId,
    revision: legacyRecord.revision,
  }
  if (legacyRecord.status === 'confirmed' || legacyRecord.status === 'rejected') {
    await releaseTerminalRecord({
      store,
      token,
      allowBestEffortMutations: true,
    })
  } else if (legacyRecord.status === 'pending' || legacyRecord.status === 'uncertain') {
    await attestAttempt({
      store,
      token,
      verdict: 'absent',
      message: 'Migrated legacy v0.1.0 record to v2 scope key.',
      allowBestEffortMutations: true,
      clock: env.now,
      createId: () => nextMigrationToken('mig-clr'),
    })
  }
  const storage = env.storage()
  if (storage !== undefined) {
    try {
      if ((await storage.getItem(legacyRecord.scopeKey)) !== null) {
        await storage.removeItem(legacyRecord.scopeKey)
      }
    } catch {
      // Underlying KV store already removed or storage is read-only.
    }
  }
}

// ---------------------------------------------------------------------------
// Per-family one-shot migrators
// ---------------------------------------------------------------------------

async function migrateSingleBlockingScope<Payload>(options: {
  readonly scope: EffectScopeInput
  readonly store: JournalStore
  readonly env: StackRuntimeEnv
  readonly v2Key: string
  readonly legacyKey: string
  readonly preloadedLegacy: JournalRecord<Payload, undefined> | null
  readonly subjectLabel: string
}): Promise<{
  readonly migratedCount: number
  readonly conflict?: JournalRecord<Payload, undefined> | undefined
}> {
  if (options.preloadedLegacy === null) {
    return { migratedCount: 0 }
  }
  const v2Rec = await options.store.read<Payload, undefined>(options.v2Key)
  const compat = resolveCompatibleJournalRecords<Payload>({
    candidates: [v2Rec, options.preloadedLegacy],
    isActive: (rec) => isBlockingStatus(rec.status),
    subjectLabel: options.subjectLabel,
  })
  if (compat.kind === 'absent') {
    return { migratedCount: 0 }
  }
  if (compat.kind === 'ambiguous') {
    return {
      migratedCount: 0,
      conflict: compat.record as JournalRecord<Payload, undefined>,
    }
  }
  if (compat.source === 'v2') {
    return { migratedCount: 0 }
  }
  if (compat.value.status === 'quarantined') {
    return {
      migratedCount: 0,
      conflict: compat.value as JournalRecord<Payload, undefined>,
    }
  }
  await migrateBlockingOrConfirmedRecord({
    store: options.store,
    v2Key: options.v2Key,
    legacyRecord: compat.value,
    env: options.env,
  })
  return { migratedCount: 1 }
}

async function copyCorruptJournalToQuarantine(
  scope: EffectScopeInput,
  raw: string,
  env: StackRuntimeEnv,
): Promise<string> {
  const quarantineKey = legacyJournalQuarantineKey(scope, String(env.now()))
  const storage = env.storage()
  if (storage !== undefined) {
    try {
      await storage.setItem(quarantineKey, raw)
    } catch {
      // Best-effort copy; original corrupt key stays preserved because writes fail closed.
    }
  }
  return quarantineKey
}

async function migrateLegacyJournalStorageBlob(
  scope: EffectScopeInput,
  store: JournalStore,
  env: StackRuntimeEnv,
): Promise<{
  readonly migratedCount: number
  readonly corrupt?: { readonly quarantineKey: string; readonly message: string } | undefined
}> {
  const storage = env.storage()
  const key = legacyJournalStorageKey(scope)
  if (storage === undefined || key === '') {
    return { migratedCount: 0 }
  }
  let raw: string | null
  try {
    raw = await storage.getItem(key)
  } catch (cause: unknown) {
    return {
      migratedCount: 0,
      corrupt: {
        quarantineKey: legacyJournalQuarantineKey(scope, String(env.now())),
        message:
          cause instanceof Error
            ? `Cannot read durable transaction journal: ${cause.message}`
            : 'Cannot read durable transaction journal.',
      },
    }
  }
  if (raw === null || raw.trim() === '') {
    return { migratedCount: 0 }
  }
  const checked = parseLegacyJournalRaw(raw)
  if (!checked.ok) {
    const quarantineKey = await copyCorruptJournalToQuarantine(scope, raw, env)
    return { migratedCount: 0, corrupt: { quarantineKey, message: checked.message } }
  }
  const nowMs = env.now()
  for (const run of checked.runs) {
    const v2RunKey = effectScopeKey('tx-run', scope, run.runId)
    const existingV2 = await store.read(v2RunKey)
    if (existingV2 !== null) {
      return {
        migratedCount: 0,
        corrupt: {
          quarantineKey: key,
          message: `Ambiguous transaction run "${run.runId}" exists in both v2 and legacy storage ("${key}"). Verify in JD Edwards before continuing.`,
        },
      }
    }
  }
  for (const run of checked.runs) {
    await putConfirmedRecord(
      store,
      effectScopeKey('tx-run', scope, run.runId),
      run,
      nowMs,
      'mig-txr',
    )
  }
  await storage.removeItem(key)
  return { migratedCount: checked.runs.length }
}

const LEGACY_TX_CLAIM_SPECS: readonly {
  readonly prefix: string
  readonly kind: 'tx-step' | 'tx-unit' | 'tx-blob' | 'tx-print'
  readonly expectedSegments: number
}[] = [
  { prefix: LEGACY_TX_STEP_PREFIX, kind: 'tx-step', expectedSegments: 2 },
  { prefix: LEGACY_TX_UNIT_PREFIX, kind: 'tx-unit', expectedSegments: 3 },
  { prefix: LEGACY_TX_BLOB_PREFIX, kind: 'tx-blob', expectedSegments: 3 },
  { prefix: LEGACY_TX_PRINT_PREFIX, kind: 'tx-print', expectedSegments: 2 },
]

async function migrateLegacyTxRunRecords(
  scope: EffectScopeInput,
  legacySeg: string,
  legacyTxRecords: readonly JournalRecord<unknown, unknown>[],
  store: JournalStore,
  nowMs: number,
): Promise<{
  readonly migratedCount: number
  readonly corrupt?: { readonly quarantineKey: string; readonly message: string } | undefined
}> {
  const runPrefix = `${LEGACY_TX_RUN_PREFIX}${legacySeg}.`
  let migratedCount = 0
  for (const rec of legacyTxRecords) {
    if (!rec.scopeKey.startsWith(runPrefix)) {
      continue
    }
    const scopeStatus = payloadScopeStatus(scope, rec.payload)
    if (scopeStatus === 'other-scope') {
      continue
    }
    if (rec.status === 'quarantined') {
      return {
        migratedCount,
        corrupt: {
          quarantineKey: rec.scopeKey,
          message:
            rec.quarantineReason ??
            'Durable transaction journal contains a quarantined legacy record. Verify in JD Edwards before continuing.',
        },
      }
    }
    const upgraded = upgradePersistedJournalRun(rec.payload)
    if (upgraded === undefined) {
      const suffix = rec.scopeKey.slice(runPrefix.length)
      return {
        migratedCount,
        corrupt: {
          quarantineKey: rec.scopeKey,
          message: suffix.includes('.')
            ? `Ambiguous legacy transaction run record "${rec.scopeKey}" could not be parsed or attributed unambiguously. Verify in JD Edwards before continuing.`
            : CORRUPT_JOURNAL_MALFORMED_MESSAGE,
        },
      }
    }
    const v2RunKey = effectScopeKey('tx-run', scope, upgraded.runId)
    const existingV2 = await store.read(v2RunKey)
    if (existingV2 !== null) {
      return {
        migratedCount,
        corrupt: {
          quarantineKey: rec.scopeKey,
          message: `Ambiguous transaction run "${upgraded.runId}" exists in both v2 and legacy storage ("${rec.scopeKey}"). Verify in JD Edwards before continuing.`,
        },
      }
    }
    await putConfirmedRecord(store, v2RunKey, upgraded, nowMs, 'mig-txr')
    await deleteMigratedIndexRecord(store, rec, nowMs)
    migratedCount += 1
  }
  return { migratedCount }
}

async function migrateOneLegacyTxClaim(options: {
  readonly scope: EffectScopeInput
  readonly spec: (typeof LEGACY_TX_CLAIM_SPECS)[number]
  readonly prefix: string
  readonly rec: JournalRecord<unknown, unknown>
  readonly store: JournalStore
  readonly env: StackRuntimeEnv
}): Promise<{
  readonly migrated: number
  readonly corrupt?: { readonly quarantineKey: string; readonly message: string } | undefined
}> {
  const { scope, spec, prefix, rec, store, env } = options
  if (!rec.scopeKey.startsWith(prefix)) {
    return { migrated: 0 }
  }
  if (!isBlockingStatus(rec.status) && rec.status !== 'confirmed') {
    return { migrated: 0 }
  }
  const attr = attributeLegacyKeyRecord({
    scope,
    prefix,
    record: rec,
    expectedSegments: spec.expectedSegments,
    subject: `${rec.status} transaction claim`,
  })
  if (attr.kind === 'other-scope') {
    return { migrated: 0 }
  }
  if (attr.kind === 'ambiguous') {
    return { migrated: 0, corrupt: { quarantineKey: rec.scopeKey, message: attr.reason } }
  }
  if (rec.status === 'quarantined') {
    return {
      migrated: 0,
      corrupt: {
        quarantineKey: rec.scopeKey,
        message:
          rec.quarantineReason ??
          `Quarantined legacy transaction claim "${rec.scopeKey}" blocks continuation. Verify in JD Edwards before continuing.`,
      },
    }
  }
  const v2Key = effectScopeKey(spec.kind, scope, ...attr.segments)
  const compat = await readCompatibleJournalRecord({
    store,
    v2Key,
    legacyKey: rec.scopeKey,
    isActive: (r) => r.status === 'confirmed' || isBlockingStatus(r.status),
    subjectLabel: 'transaction claims',
  })
  if (compat.kind === 'ambiguous') {
    return { migrated: 0, corrupt: { quarantineKey: rec.scopeKey, message: compat.reason } }
  }
  if (compat.kind === 'resolved' && compat.source === 'legacy') {
    await migrateBlockingOrConfirmedRecord({ store, v2Key, legacyRecord: compat.value, env })
    return { migrated: 1 }
  }
  return { migrated: 0 }
}

async function migrateLegacyTxClaimRecords(
  scope: EffectScopeInput,
  legacySeg: string,
  legacyTxRecords: readonly JournalRecord<unknown, unknown>[],
  store: JournalStore,
  env: StackRuntimeEnv,
): Promise<{
  readonly migratedCount: number
  readonly corrupt?: { readonly quarantineKey: string; readonly message: string } | undefined
}> {
  let migratedCount = 0
  for (const spec of LEGACY_TX_CLAIM_SPECS) {
    const prefix = `${spec.prefix}${legacySeg}.`
    for (const rec of legacyTxRecords) {
      const res = await migrateOneLegacyTxClaim({ scope, spec, prefix, rec, store, env })
      migratedCount += res.migrated
      if (res.corrupt !== undefined) {
        return { migratedCount, corrupt: res.corrupt }
      }
    }
  }
  return { migratedCount }
}

async function migrateLegacyTransactions(
  scope: EffectScopeInput,
  store: JournalStore,
  env: StackRuntimeEnv,
  preloadedLegacyTx: readonly JournalRecord<unknown, unknown>[],
  listError: unknown,
): Promise<{
  readonly migratedCount: number
  readonly corrupt?: { readonly quarantineKey: string; readonly message: string } | undefined
}> {
  const blobRes = await migrateLegacyJournalStorageBlob(scope, store, env)
  if (blobRes.corrupt !== undefined) {
    return blobRes
  }
  const legacySeg = legacyEffectScopeSegment(scope)
  if (legacySeg === '') {
    return blobRes
  }
  if (listError !== undefined) {
    return {
      migratedCount: blobRes.migratedCount,
      corrupt: {
        quarantineKey: legacyJournalQuarantineKey(scope, String(env.now())),
        message:
          listError instanceof Error
            ? `Cannot read durable transaction journal: ${listError.message}`
            : 'Cannot read durable transaction journal.',
      },
    }
  }
  if (preloadedLegacyTx.length === 0) {
    return blobRes
  }
  const runRes = await migrateLegacyTxRunRecords(
    scope,
    legacySeg,
    preloadedLegacyTx,
    store,
    env.now(),
  )
  if (runRes.corrupt !== undefined) {
    return {
      migratedCount: blobRes.migratedCount + runRes.migratedCount,
      corrupt: runRes.corrupt,
    }
  }
  const claimRes = await migrateLegacyTxClaimRecords(
    scope,
    legacySeg,
    preloadedLegacyTx,
    store,
    env,
  )
  return {
    migratedCount: blobRes.migratedCount + runRes.migratedCount + claimRes.migratedCount,
    ...(claimRes.corrupt !== undefined ? { corrupt: claimRes.corrupt } : {}),
  }
}

async function migrateLegacyOfflineStorageBlob(
  scope: EffectScopeInput,
  store: JournalStore,
  env: StackRuntimeEnv,
): Promise<{
  readonly migratedCount: number
  readonly quarantined: readonly OfflineQueueEntry[]
}> {
  const storage = env.storage()
  const key = legacyOfflineQueueStorageKey(scope)
  const stackId = resolveEffectScope(scope).stackId
  if (storage === undefined || key === '' || stackId === '') {
    return { migratedCount: 0, quarantined: [] }
  }
  const raw = await storage.getItem(key)
  if (raw === null || raw.trim() === '') {
    return { migratedCount: 0, quarantined: [] }
  }
  const now = env.now()
  const parsed = parseLegacyOfflineQueueRaw(raw)
  if (!parsed.ok) {
    return { migratedCount: 0, quarantined: [buildQuarantinedOfflineEntry(stackId, now)] }
  }
  const quarantined: OfflineQueueEntry[] = []
  let migratedCount = 0
  for (const entry of parsed.entries) {
    const v2ItemKey = effectScopeKey('offline-item', scope, entry.id)
    const existingV2 = await store.read(v2ItemKey)
    if (existingV2 !== null) {
      quarantined.push(
        buildQuarantinedOfflineEntry(stackId, now, {
          id: entry.id,
          scopeKey: v2ItemKey,
          attemptId: existingV2.attemptId,
          revision: existingV2.revision,
          lastError: `Ambiguous offline item "${entry.id}" exists in both v2 and legacy storage ("${key}"). Verify in JD Edwards before discarding.`,
        }),
      )
      continue
    }
    await putConfirmedRecord(store, v2ItemKey, entry, now, 'mig-oqi')
    migratedCount += 1
  }
  if (quarantined.length === 0) {
    await storage.removeItem(key)
  }
  return { migratedCount, quarantined }
}

async function migrateOneLegacyOfflineItem(options: {
  readonly scope: EffectScopeInput
  readonly stackId: string
  readonly itemPrefix: string
  readonly rec: JournalRecord<OfflineQueueEntry, unknown>
  readonly store: JournalStore
  readonly now: number
}): Promise<{ readonly migrated: number; readonly quarantined?: OfflineQueueEntry | undefined }> {
  const { scope, stackId, itemPrefix, rec, store, now } = options
  const attr = attributeLegacyKeyRecord({
    scope,
    prefix: itemPrefix,
    record: rec,
    expectedSegments: 1,
    subject: 'offline record',
    extractPayloadSegments: (p) =>
      typeof p['id'] === 'string' && p['id'].trim() !== '' ? [p['id'].trim()] : undefined,
  })
  if (attr.kind === 'other-scope') {
    return { migrated: 0 }
  }
  if (attr.kind === 'ambiguous') {
    return {
      migrated: 0,
      quarantined: buildQuarantinedOfflineEntry(stackId, now, {
        id: attr.idHint,
        scopeKey: rec.scopeKey,
        attemptId: rec.attemptId,
        revision: rec.revision,
        lastError: attr.reason,
      }),
    }
  }
  const entryId = attr.segments[0] ?? ''
  if (rec.status === 'quarantined') {
    return {
      migrated: 0,
      quarantined: buildQuarantinedOfflineEntry(stackId, now, {
        id: entryId,
        scopeKey: rec.scopeKey,
        attemptId: rec.attemptId,
        revision: rec.revision,
        lastError: rec.quarantineReason ?? CORRUPT_OFFLINE_QUEUE_MESSAGE,
      }),
    }
  }
  const upgraded = upgradePersistedOfflineEntry(rec.payload)
  if (upgraded === undefined) {
    return {
      migrated: 0,
      quarantined: buildQuarantinedOfflineEntry(stackId, now, {
        id: entryId,
        scopeKey: rec.scopeKey,
        attemptId: rec.attemptId,
        revision: rec.revision,
      }),
    }
  }
  const v2ItemKey = effectScopeKey('offline-item', scope, upgraded.id)
  if ((await store.read(v2ItemKey)) !== null) {
    return {
      migrated: 0,
      quarantined: buildQuarantinedOfflineEntry(stackId, now, {
        id: upgraded.id,
        scopeKey: rec.scopeKey,
        attemptId: rec.attemptId,
        revision: rec.revision,
        lastError: `Ambiguous offline item "${upgraded.id}" exists in both v2 and legacy storage ("${rec.scopeKey}"). Verify in JD Edwards before discarding.`,
      }),
    }
  }
  await putConfirmedRecord(store, v2ItemKey, upgraded, now, 'mig-oqi')
  await deleteMigratedIndexRecord(store, rec, now)
  return { migrated: 1 }
}

async function migrateOneLegacyOfflineClaim(options: {
  readonly scope: EffectScopeInput
  readonly stackId: string
  readonly entryPrefix: string
  readonly rec: JournalRecord<OfflineQueueEntry, unknown>
  readonly store: JournalStore
  readonly env: StackRuntimeEnv
  readonly now: number
}): Promise<{ readonly migrated: number; readonly quarantined?: OfflineQueueEntry | undefined }> {
  const { scope, stackId, entryPrefix, rec, store, env, now } = options
  if (!isBlockingStatus(rec.status) && rec.status !== 'confirmed') {
    return { migrated: 0 }
  }
  const attr = attributeLegacyKeyRecord({
    scope,
    prefix: entryPrefix,
    record: rec,
    expectedSegments: 1,
    subject: 'offline record',
    extractPayloadSegments: (p) =>
      typeof p['id'] === 'string' && p['id'].trim() !== '' ? [p['id'].trim()] : undefined,
  })
  if (attr.kind === 'other-scope') {
    return { migrated: 0 }
  }
  if (attr.kind === 'ambiguous') {
    return isBlockingStatus(rec.status)
      ? {
          migrated: 0,
          quarantined: buildQuarantinedOfflineEntry(stackId, now, {
            id: attr.idHint,
            scopeKey: rec.scopeKey,
            attemptId: rec.attemptId,
            revision: rec.revision,
            lastError: attr.reason,
          }),
        }
      : { migrated: 0 }
  }
  const entryId = attr.segments[0] ?? ''
  if (rec.status === 'quarantined') {
    return {
      migrated: 0,
      quarantined: buildQuarantinedOfflineEntry(stackId, now, {
        id: entryId,
        scopeKey: rec.scopeKey,
        attemptId: rec.attemptId,
        revision: rec.revision,
        lastError: rec.quarantineReason ?? CORRUPT_OFFLINE_QUEUE_MESSAGE,
      }),
    }
  }
  const v2ClaimKey = effectScopeKey('offline-entry', scope, entryId)
  const compat = await readCompatibleJournalRecord({
    store,
    v2Key: v2ClaimKey,
    legacyKey: rec.scopeKey,
    isActive: (r) => r.status === 'confirmed' || isBlockingStatus(r.status),
    subjectLabel: 'blocking offline claims',
  })
  if (compat.kind === 'ambiguous') {
    return {
      migrated: 0,
      quarantined: buildQuarantinedOfflineEntry(stackId, now, {
        id: entryId,
        scopeKey: rec.scopeKey,
        attemptId: rec.attemptId,
        revision: rec.revision,
        lastError: compat.reason,
      }),
    }
  }
  if (compat.kind === 'resolved' && compat.source === 'legacy') {
    await migrateBlockingOrConfirmedRecord({
      store,
      v2Key: v2ClaimKey,
      legacyRecord: compat.value,
      env,
    })
    return { migrated: 1 }
  }
  return { migrated: 0 }
}

async function migrateLegacyOfflineStoreRecords(
  scope: EffectScopeInput,
  store: JournalStore,
  env: StackRuntimeEnv,
  preloadedLegacyOffline: readonly JournalRecord<OfflineQueueEntry, unknown>[],
): Promise<{
  readonly migratedCount: number
  readonly quarantined: readonly OfflineQueueEntry[]
}> {
  const legacySeg = legacyEffectScopeSegment(scope)
  const stackId = resolveEffectScope(scope).stackId
  if (legacySeg === '' || stackId === '' || preloadedLegacyOffline.length === 0) {
    return { migratedCount: 0, quarantined: [] }
  }
  const itemPrefix = `${LEGACY_OFFLINE_ITEM_PREFIX}${legacySeg}.`
  const entryPrefix = `${LEGACY_OFFLINE_ENTRY_PREFIX}${legacySeg}.`
  const now = env.now()
  const quarantined: OfflineQueueEntry[] = []
  let migratedCount = 0

  for (const rec of preloadedLegacyOffline) {
    if (!rec.scopeKey.startsWith(itemPrefix)) {
      continue
    }
    const res = await migrateOneLegacyOfflineItem({ scope, stackId, itemPrefix, rec, store, now })
    migratedCount += res.migrated
    if (res.quarantined !== undefined) {
      quarantined.push(res.quarantined)
    }
  }

  for (const rec of preloadedLegacyOffline) {
    if (!rec.scopeKey.startsWith(entryPrefix)) {
      continue
    }
    const res = await migrateOneLegacyOfflineClaim({
      scope,
      stackId,
      entryPrefix,
      rec,
      store,
      env,
      now,
    })
    migratedCount += res.migrated
    if (res.quarantined !== undefined) {
      quarantined.push(res.quarantined)
    }
  }

  return { migratedCount, quarantined }
}

/** Removes a corrupt legacy `e1-stacks.offline-queue.<seg>` blob when explicitly discarded. */
export async function discardQuarantinedLegacyOfflineBlobAsync(
  scope: EffectScopeInput,
  entryId: string,
  env: StackRuntimeEnv,
): Promise<void> {
  const stackId = resolveEffectScope(scope).stackId
  const storage = env.storage()
  const key = legacyOfflineQueueStorageKey(scope)
  if (storage === undefined || key === '' || entryId !== `quarantined-${stackId}`) {
    return
  }
  if ((await storage.getItem(key)) !== null) {
    await storage.removeItem(key)
  }
}

// ---------------------------------------------------------------------------
// One-shot per-scope migration coordinator under scope lock
// ---------------------------------------------------------------------------

const migrationLocksByStore = new WeakMap<JournalStore, Map<string, Promise<unknown>>>()
const migratedScopesByStore = new WeakMap<JournalStore, Set<string>>()
const inFlightMigrationsByStore = new WeakMap<
  JournalStore,
  Map<string, Promise<LegacyScopeMigrationResult>>
>()

function markStoreScopeMigrated(store: JournalStore, markerKey: string): void {
  let set = migratedScopesByStore.get(store)
  if (set === undefined) {
    set = new Set<string>()
    migratedScopesByStore.set(store, set)
  }
  set.add(markerKey)
}

async function withScopeMigrationLock<T>(
  store: JournalStore,
  markerKey: string,
  env: StackRuntimeEnv,
  task: () => Promise<T>,
): Promise<T> {
  const lockName = `${LEGACY_MIGRATION_LOCK_PREFIX}${markerKey}`
  const runUnderWebLock = (): Promise<T> => {
    const locks = env.locks()
    if (locks === undefined) {
      return task()
    }
    return locks.request(lockName, { ifAvailable: false }, () => task())
  }
  let storeLocks = migrationLocksByStore.get(store)
  if (storeLocks === undefined) {
    storeLocks = new Map<string, Promise<unknown>>()
    migrationLocksByStore.set(store, storeLocks)
  }
  const prev = storeLocks.get(lockName)
  const next =
    prev === undefined ? runUnderWebLock() : prev.catch(() => undefined).then(runUnderWebLock)
  const tail = next.catch(() => undefined)
  storeLocks.set(lockName, tail)
  try {
    return await next
  } finally {
    if (storeLocks.get(lockName) === tail) {
      storeLocks.delete(lockName)
    }
  }
}

async function writeCleanMigrationMarker(
  scope: EffectScopeInput,
  env: StackRuntimeEnv,
  store: JournalStore,
  markerKey: string,
  migratedCount: number,
  knownAbsent: boolean,
): Promise<void> {
  try {
    await putConfirmedRecord(
      store,
      markerKey,
      {
        version: 1,
        scope: resolveEffectScope(scope),
        migratedCount,
        migratedAt: env.now(),
      },
      env.now(),
      'mig-mk',
      knownAbsent,
    )
    markStoreScopeMigrated(store, markerKey)
  } catch (caught: unknown) {
    if (caught instanceof AttemptConflictError) {
      const raced = await store.read(markerKey).catch(() => null)
      if (raced !== null && raced.status === 'confirmed') {
        markStoreScopeMigrated(store, markerKey)
        return
      }
      if (migratedCount === 0) {
        return
      }
    }
    // If no legacy records needed migration and storage is read-only or quota-full, leave the
    // scope unmarked so reads do not fail spuriously while actual writes still fail closed.
    if (!(caught instanceof CheckpointWriteError) || migratedCount > 0) {
      throw caught
    }
  }
}

function buildQuarantinedMigrationResult(options: {
  readonly migratedCount: number
  readonly checkpointConflict?: JournalRecord<MutationCheckpointPayload, undefined> | undefined
  readonly bulkConflict?: JournalRecord<BulkLedgerPayload, undefined> | undefined
  readonly txCorrupt?: { readonly quarantineKey: string; readonly message: string } | undefined
  readonly offlineQuarantined: readonly OfflineQueueEntry[]
}): LegacyScopeMigrationResult | undefined {
  const { migratedCount, checkpointConflict, bulkConflict, txCorrupt, offlineQuarantined } = options
  if (
    checkpointConflict === undefined &&
    bulkConflict === undefined &&
    txCorrupt === undefined &&
    offlineQuarantined.length === 0
  ) {
    return undefined
  }
  return {
    status: 'quarantined',
    migratedCount,
    ...(checkpointConflict !== undefined ? { checkpointConflict } : {}),
    ...(bulkConflict !== undefined ? { bulkConflict } : {}),
    ...(txCorrupt !== undefined ? { txCorrupt } : {}),
    ...(offlineQuarantined.length > 0 ? { offlineQuarantined } : {}),
  }
}

async function runScopeMigrationPass(
  scope: EffectScopeInput,
  env: StackRuntimeEnv,
  store: JournalStore,
  markerKey: string,
): Promise<LegacyScopeMigrationResult> {
  const existingMarker = await store.read(markerKey)
  if (existingMarker !== null && existingMarker.status === 'confirmed') {
    markStoreScopeMigrated(store, markerKey)
    return { status: 'already-migrated', migratedCount: 0 }
  }

  const legacyCpKey = legacyMutationCheckpointScopeKey(scope)
  const legacyBulkKey = legacyBulkLedgerScopeKey(scope)
  let listError: unknown
  const [preloadedLegacyCp, preloadedLegacyBulk, allLegacyList] = await Promise.all([
    legacyCpKey !== ''
      ? store.read<MutationCheckpointPayload, undefined>(legacyCpKey)
      : Promise.resolve(null),
    legacyBulkKey !== ''
      ? store.read<BulkLedgerPayload, undefined>(legacyBulkKey)
      : Promise.resolve(null),
    store.list('e1-stacks.').catch((err: unknown) => {
      listError = err
      return [] as readonly JournalRecord<unknown, unknown>[]
    }),
  ])

  const preloadedLegacyTx = allLegacyList.filter((rec) =>
    rec.scopeKey.startsWith(LEGACY_TX_LIST_PREFIX),
  )
  const preloadedLegacyOffline = allLegacyList.filter((rec) =>
    rec.scopeKey.startsWith(LEGACY_OFFLINE_LIST_PREFIX),
  ) as readonly JournalRecord<OfflineQueueEntry, unknown>[]

  const cpRes = await migrateSingleBlockingScope<MutationCheckpointPayload>({
    scope,
    store,
    env,
    v2Key: effectScopeKey('mutation-checkpoint', scope),
    legacyKey: legacyCpKey,
    preloadedLegacy: preloadedLegacyCp,
    subjectLabel: 'blocking checkpoints',
  })
  const bulkRes = await migrateSingleBlockingScope<BulkLedgerPayload>({
    scope,
    store,
    env,
    v2Key: effectScopeKey('bulk-ledger', scope),
    legacyKey: legacyBulkKey,
    preloadedLegacy: preloadedLegacyBulk,
    subjectLabel: 'blocking bulk ledgers',
  })
  const txRes = await migrateLegacyTransactions(scope, store, env, preloadedLegacyTx, listError)
  const offBlobRes = await migrateLegacyOfflineStorageBlob(scope, store, env)
  const offStoreRes = await migrateLegacyOfflineStoreRecords(
    scope,
    store,
    env,
    preloadedLegacyOffline,
  )

  const migratedCount =
    cpRes.migratedCount +
    bulkRes.migratedCount +
    txRes.migratedCount +
    offBlobRes.migratedCount +
    offStoreRes.migratedCount
  const quarantined = buildQuarantinedMigrationResult({
    migratedCount,
    checkpointConflict: cpRes.conflict,
    bulkConflict: bulkRes.conflict,
    txCorrupt: txRes.corrupt,
    offlineQuarantined: [...offBlobRes.quarantined, ...offStoreRes.quarantined],
  })
  if (quarantined !== undefined) {
    return quarantined
  }

  await writeCleanMigrationMarker(
    scope,
    env,
    store,
    markerKey,
    migratedCount,
    existingMarker === null,
  )
  return { status: 'migrated', migratedCount }
}

/**
 * Runs one-shot legacy `v0.1.0` migration for `scope` under the scope lock.
 *
 * - Migrates clean legacy checkpoints (`legacy-v010`), bulk ledgers (`legacy-bulk-v010`),
 *   transaction journals/claims (`legacy-tx-v010` / `e1-stacks.tx-*`), and offline queues/claims
 *   (`e1-stacks.offline-*`) into versioned `v2|...` keys and records a confirmed migration marker.
 * - Fails closed without writing a clean marker whenever any corrupt, dual, or unattributable
 *   legacy record exists, preserving raw evidence for explicit operator reconciliation.
 */
export async function ensureLegacyScopeMigrated(
  scope: EffectScopeInput,
  env: StackRuntimeEnv,
  store: JournalStore,
): Promise<LegacyScopeMigrationResult> {
  const markerKey = legacyMigrationMarkerKey(scope)
  if (markerKey === '') {
    return { status: 'already-migrated', migratedCount: 0 }
  }
  if (migratedScopesByStore.get(store)?.has(markerKey) === true) {
    return { status: 'already-migrated', migratedCount: 0 }
  }
  let inFlightMap = inFlightMigrationsByStore.get(store)
  const existingFlight = inFlightMap?.get(markerKey)
  if (existingFlight !== undefined) {
    return existingFlight
  }
  if (inFlightMap === undefined) {
    inFlightMap = new Map()
    inFlightMigrationsByStore.set(store, inFlightMap)
  }
  const run = withScopeMigrationLock(store, markerKey, env, async () => {
    if (migratedScopesByStore.get(store)?.has(markerKey) === true) {
      return { status: 'already-migrated' as const, migratedCount: 0 }
    }
    return runScopeMigrationPass(scope, env, store, markerKey)
  }).finally(() => {
    if (inFlightMap?.get(markerKey) === run) {
      inFlightMap.delete(markerKey)
    }
  })
  inFlightMap.set(markerKey, run)
  return run
}

/**
 * Throws `AttemptConflictError` when one-shot migration detected an unresolved ambiguous or
 * quarantined legacy checkpoint/bulk conflict for `scope`.
 */
export function assertNoLegacyBlockingConflict(
  conflict: JournalRecord<unknown, unknown> | undefined,
  kindLabel: string,
): void {
  if (conflict === undefined) {
    return
  }
  throw new AttemptConflictError(
    conflict.quarantineReason ??
      `Blocked mutation: unresolved legacy ${kindLabel} "${conflict.scopeKey}" must be reconciled before sending a new update.`,
    {
      scopeKey: conflict.scopeKey,
      existingAttemptId: conflict.attemptId,
      existingStatus: conflict.status,
      actualRevision: conflict.revision,
    },
  )
}
