import {
  AttemptConflictError,
  CheckpointWriteError,
  isBlockingStatus,
  type JournalRecord,
  type JournalStepStatus,
  type JournalStore,
} from '@tamesystems/durable-effects'
import { createFSM } from 'xstate/fsm'

import type { StackRuntimeEnv } from './bulk-recovery.ts'
import {
  bestEffortReleaseTerminalRecord,
  createStackMutationJournalStore,
  createUniqueToken,
  deleteJournalIndexRecord,
  putJournalIndexRecord,
} from './mutation-checkpoint-journal.ts'

// Durable Step Journal & XState v6 Transaction FSM (Phase 20 — Wave 2 / R5.3 / R5.8).
// Converged onto `@tamesystems/durable-effects`: active transaction runs (`e1-stacks.tx-run.*`)
// and all mutating step/unit/blob/print claims live in the same `JournalStore` durability domain
// (indexed via `JournalStore.list(prefix)`), eliminating split sessionStorage-vs-IndexedDB orphans.

export type { JournalStepStatus }

const JOURNAL_PREFIX = 'e1-stacks.mutation-journal.'
const JOURNAL_LOCK_PREFIX = 'e1-stacks.mutation-journal-lock.'
const JOURNAL_QUARANTINE_PREFIX = 'e1-stacks.mutation-journal.quarantine.'
const TX_SCOPE_PREFIX = 'e1-stacks.tx-'
const TX_RUN_SCOPE_PREFIX = 'e1-stacks.tx-run.'
const TX_STEP_SCOPE_PREFIX = 'e1-stacks.tx-step.'
const TX_UNIT_SCOPE_PREFIX = 'e1-stacks.tx-unit.'
const TX_BLOB_SCOPE_PREFIX = 'e1-stacks.tx-blob.'
const TX_PRINT_SCOPE_PREFIX = 'e1-stacks.tx-print.'
const MAX_JOURNAL_RUNS = 50

export function transactionRunScopeKey(specId: string, runId: string): string {
  return `${TX_RUN_SCOPE_PREFIX}${specId}.${runId}`
}

export function transactionStepScopeKey(specId: string, runId: string, stepId: string): string {
  return `${TX_STEP_SCOPE_PREFIX}${specId}.${runId}.${stepId}`
}

export function transactionSubUnitScopeKey(
  specId: string,
  runId: string,
  stepId: string,
  unitKey: string,
): string {
  return `${TX_UNIT_SCOPE_PREFIX}${specId}.${runId}.${stepId}.${unitKey}`
}

export function transactionBlobScopeKey(
  specId: string,
  runId: string,
  stepId: string,
  blobId: string,
): string {
  return `${TX_BLOB_SCOPE_PREFIX}${specId}.${runId}.${stepId}.${blobId}`
}

export function transactionPrintScopeKey(specId: string, runId: string, stepId: string): string {
  return `${TX_PRINT_SCOPE_PREFIX}${specId}.${runId}.${stepId}`
}

export class JournalCorruptionError extends CheckpointWriteError {
  readonly quarantineKey: string
  constructor(
    message: string,
    options: {
      readonly scopeKey: string
      readonly quarantineKey: string
      readonly cause?: unknown
    },
  ) {
    super(message, { scopeKey: options.scopeKey, cause: options.cause })
    this.name = 'JournalCorruptionError'
    this.quarantineKey = options.quarantineKey
  }
}

export type JournalReadResult =
  | { readonly status: 'ok'; readonly runs: readonly JournalRunRecord[] }
  | { readonly status: 'corrupt'; readonly quarantineKey: string; readonly message: string }

const journalQueues = new Map<string, Promise<unknown>>()

async function withJournalLock<T>(
  specId: string,
  env: StackRuntimeEnv,
  fn: () => Promise<T>,
): Promise<T> {
  const lockKey = `${JOURNAL_LOCK_PREFIX}${specId}`
  const runUnderWebLock = async (): Promise<T> => {
    const locks = env.locks()
    if (locks === undefined) {
      return fn()
    }
    return locks.request(lockKey, { ifAvailable: false }, async () => fn())
  }
  const prev = journalQueues.get(specId) ?? Promise.resolve()
  const run = prev.then(runUnderWebLock, runUnderWebLock)
  const tracked = run.then(
    () => undefined,
    () => undefined,
  )
  journalQueues.set(specId, tracked)
  try {
    return await run
  } finally {
    if (journalQueues.get(specId) === tracked) {
      journalQueues.delete(specId)
    }
  }
}

export type JournalRunStatus =
  | 'queued'
  | 'running'
  | 'paused_failed'
  | 'paused_unconfirmed'
  | 'completed'
  | 'discarded'

export interface JournalBlobRef {
  readonly stepId: string
  readonly blobId: string
  readonly fileName: string
  readonly mimeType: string
  readonly uploaded: boolean
  readonly status?: JournalStepStatus | undefined
  readonly scopeKey?: string | undefined
  readonly attemptId?: string | undefined
  readonly revision?: string | undefined
  readonly message?: string | undefined
}

export type JournalStepKind =
  | 'orchestration'
  | 'mediaUpload'
  | 'forEach'
  | 'printLabel'
  | 'freshness'

/** Frozen per-item dispatch unit persisted inside a bounded `forEach` transaction step. */
export interface JournalSubUnitRecord {
  readonly unitKey: string
  readonly status: JournalStepStatus
  readonly attempts: number
  readonly scopeKey?: string | undefined
  readonly attemptId?: string | undefined
  readonly revision?: string | undefined
  readonly resolvedInputs: Readonly<Record<string, unknown>>
  readonly mappedPayload: unknown
  readonly tempId?: string | undefined
  readonly serverId?: string | undefined
  readonly message?: string | undefined
  readonly updatedAt: number
}

export interface JournalStepRecord {
  readonly stepId: string
  readonly label: string
  readonly kind: JournalStepKind
  readonly status: JournalStepStatus
  readonly attempts: number
  readonly scopeKey?: string | undefined
  readonly attemptId?: string | undefined
  readonly revision?: string | undefined
  readonly message?: string | undefined
  readonly inputsSummary?: string | undefined
  readonly preparedInputs?: Readonly<Record<string, unknown>> | undefined
  readonly preparedPayload?: unknown
  readonly subUnits?: readonly JournalSubUnitRecord[] | undefined
  readonly updatedAt: number
}

export interface JournalRunRecord {
  readonly runId: string
  /** Compare-and-swap revision token preventing stale/concurrent writers from overwriting run state. */
  readonly revision?: string | undefined
  readonly specId: string
  readonly ownerIdentity?: string | undefined
  readonly transactionId: string
  readonly label: string
  readonly status: JournalRunStatus
  readonly currentStepIndex: number
  readonly steps: readonly JournalStepRecord[]
  /** Outputs captured from completed steps, addressable via `{ $step: '<stepId>.<field>' }`. */
  readonly stepOutputs: Readonly<Record<string, unknown>>
  /** Content-addressed blob references queued for `mediaUpload` steps. */
  readonly blobRefs: readonly JournalBlobRef[]
  readonly createdAt: number
  readonly updatedAt: number
}

export type TransactionFsmEvent =
  | { readonly type: 'QUEUE_OFFLINE' }
  | { readonly type: 'START' }
  | { readonly type: 'STEP_FAILED' }
  | { readonly type: 'STEP_UNCONFIRMED' }
  | { readonly type: 'CRASH_RECOVER' }
  | { readonly type: 'ALL_SUCCEEDED' }
  | { readonly type: 'RESUME_FAILED' }
  | { readonly type: 'CONFIRM_UNCONFIRMED_DONE' }
  | { readonly type: 'EXPLICIT_RETRY_UNCONFIRMED' }
  | { readonly type: 'DISCARD' }

/** Declarative XState v6 FSM governing durable multi-step transaction safety transitions. */
export const transactionJournalFSM = createFSM<Record<string, never>, TransactionFsmEvent>({
  id: 'transactionJournal',
  initial: 'idle',
  context: {},
  states: {
    idle: {
      on: {
        QUEUE_OFFLINE: { target: 'queued' },
        START: { target: 'running' },
      },
    },
    queued: {
      on: {
        START: { target: 'running' },
        DISCARD: { target: 'discarded' },
      },
    },
    running: {
      on: {
        ALL_SUCCEEDED: { target: 'completed' },
        STEP_FAILED: { target: 'paused_failed' },
        STEP_UNCONFIRMED: { target: 'paused_unconfirmed' },
        CRASH_RECOVER: { target: 'paused_unconfirmed' },
      },
    },
    paused_failed: {
      on: {
        RESUME_FAILED: { target: 'running' },
        DISCARD: { target: 'discarded' },
      },
    },
    paused_unconfirmed: {
      on: {
        CONFIRM_UNCONFIRMED_DONE: { target: 'running' },
        EXPLICIT_RETRY_UNCONFIRMED: { target: 'running' },
        DISCARD: { target: 'discarded' },
      },
    },
    completed: {},
    discarded: {},
  },
})

/** True when a step or sub-unit has been durably claimed (`status === 'pending'` with an active `attemptId`). */
export function isJournalStepInFlight(
  step: Pick<JournalStepRecord, 'status' | 'attemptId'>,
): boolean {
  return step.status === 'pending' && typeof step.attemptId === 'string' && step.attemptId !== ''
}

function journalStorageKey(specId: string): string {
  return `${JOURNAL_PREFIX}${specId}`
}

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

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
  if (!isPlainRecord(raw) || typeof raw['unitKey'] !== 'string') {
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
  if (!isPlainRecord(raw) || typeof raw['stepId'] !== 'string') {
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

function isRunHeaderValid(raw: Record<string, unknown>): boolean {
  return (
    RUN_STRING_FIELDS.every((key) => typeof raw[key] === 'string') &&
    typeof raw['currentStepIndex'] === 'number' &&
    Array.isArray(raw['steps'])
  )
}

function upgradeJournalRun(raw: unknown): JournalRunRecord | undefined {
  if (!isPlainRecord(raw) || !isRunHeaderValid(raw)) {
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
  const run = raw as unknown as JournalRunRecord
  const revision =
    typeof raw['revision'] === 'string' && raw['revision'].trim() !== ''
      ? raw['revision']
      : `legacy-tx-v010-${fnv1aHex(JSON.stringify(raw))}`
  return {
    ...run,
    revision,
    steps,
  }
}

async function quarantineCorruptJournal(
  specId: string,
  raw: string,
  env: StackRuntimeEnv,
): Promise<string> {
  const quarantineKey = `${JOURNAL_QUARANTINE_PREFIX}${specId}.${env.now()}`
  const storage = env.storage()
  if (storage !== undefined) {
    try {
      await storage.setItem(quarantineKey, raw)
    } catch {
      // Best-effort copy; the original corrupt key is preserved because writes fail closed.
    }
  }
  return quarantineKey
}

function parseJournalRaw(
  raw: string,
):
  | { readonly ok: true; readonly runs: readonly JournalRunRecord[] }
  | { readonly ok: false; readonly message: string } {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      return {
        ok: false,
        message:
          'Durable transaction journal contains unrecognized or malformed entries. Preserved raw record for recovery and blocked new writes.',
      }
    }
    const runs: JournalRunRecord[] = []
    for (const item of parsed) {
      const upgraded = upgradeJournalRun(item)
      if (upgraded === undefined) {
        return {
          ok: false,
          message:
            'Durable transaction journal contains unrecognized or malformed entries. Preserved raw record for recovery and blocked new writes.',
        }
      }
      runs.push(upgraded)
    }
    return { ok: true, runs }
  } catch {
    return {
      ok: false,
      message:
        'Durable transaction journal could not be parsed. Preserved raw record for recovery and blocked new writes.',
    }
  }
}

function sortJournalRuns(runs: readonly JournalRunRecord[]): readonly JournalRunRecord[] {
  return [...runs].sort((a, b) => {
    if (a.createdAt !== b.createdAt) {
      return a.createdAt - b.createdAt
    }
    if (a.runId < b.runId) {
      return -1
    }
    return a.runId > b.runId ? 1 : 0
  })
}

async function readLegacyJournalRunsAsync(
  specId: string,
  env: StackRuntimeEnv,
): Promise<JournalReadResult> {
  const storage = env.storage()
  if (storage === undefined || specId.trim() === '') {
    return { status: 'ok', runs: [] }
  }
  let raw: string | null
  try {
    raw = await storage.getItem(journalStorageKey(specId))
  } catch (cause: unknown) {
    const quarantineKey = `${JOURNAL_QUARANTINE_PREFIX}${specId}.${env.now()}`
    return {
      status: 'corrupt',
      quarantineKey,
      message:
        cause instanceof Error
          ? `Cannot read durable transaction journal: ${cause.message}`
          : 'Cannot read durable transaction journal.',
    }
  }
  if (raw === null || raw.trim() === '') {
    return { status: 'ok', runs: [] }
  }
  const checked = parseJournalRaw(raw)
  if (!checked.ok) {
    const quarantineKey = await quarantineCorruptJournal(specId, raw, env)
    return { status: 'corrupt', quarantineKey, message: checked.message }
  }
  return { status: 'ok', runs: checked.runs }
}

function extractRunIdFromClaimScope(
  scopeKey: string,
  prefix: string,
  payload: unknown,
): string | undefined {
  if (isPlainRecord(payload) && typeof payload['runId'] === 'string' && payload['runId'] !== '') {
    return payload['runId']
  }
  const suffix = scopeKey.slice(prefix.length)
  const dot = suffix.indexOf('.')
  return dot > 0 ? suffix.slice(0, dot) : undefined
}

function findOrphanedBlockingClaimsInList(
  specId: string,
  knownRunIds: ReadonlySet<string>,
  txRecords: readonly JournalRecord<unknown, unknown>[],
): string | undefined {
  const claimPrefixes = [
    `${TX_STEP_SCOPE_PREFIX}${specId}.`,
    `${TX_UNIT_SCOPE_PREFIX}${specId}.`,
    `${TX_BLOB_SCOPE_PREFIX}${specId}.`,
    `${TX_PRINT_SCOPE_PREFIX}${specId}.`,
  ]
  for (const rec of txRecords) {
    if (!isBlockingStatus(rec.status)) {
      continue
    }
    const matchedPrefix = claimPrefixes.find((prefix) => rec.scopeKey.startsWith(prefix))
    if (matchedPrefix === undefined) {
      continue
    }
    const runId = extractRunIdFromClaimScope(rec.scopeKey, matchedPrefix, rec.payload)
    if (runId === undefined || !knownRunIds.has(runId)) {
      return `Orphaned ${rec.status} transaction claim "${rec.scopeKey}" has no parent run record. Verify in JD Edwards before continuing.`
    }
  }
  return undefined
}

/**
 * Inspects persisted journal runs for `specId` across the single `JournalStore` index
 * (`e1-stacks.tx-run.<specId>.*`) plus any legacy storage entries without swallowing corruption.
 * Detects quarantined runs, corrupt legacy blobs, and orphaned blocking step/unit/blob/print
 * claims in a single prefix scan so unconfirmed writes can never be silently erased or hidden.
 */
function collectTxRunRecordsIntoMap(
  runPrefix: string,
  allTxRecords: readonly JournalRecord<unknown, unknown>[],
  runsById: Map<string, JournalRunRecord>,
): JournalReadResult | undefined {
  for (const rec of allTxRecords) {
    if (!rec.scopeKey.startsWith(runPrefix)) {
      continue
    }
    if (rec.status === 'quarantined') {
      return {
        status: 'corrupt',
        quarantineKey: rec.scopeKey,
        message:
          rec.quarantineReason ??
          'Durable transaction journal contains a quarantined record. Verify in JD Edwards before continuing.',
      }
    }
    const upgraded = upgradeJournalRun(rec.payload)
    if (upgraded === undefined) {
      return {
        status: 'corrupt',
        quarantineKey: rec.scopeKey,
        message:
          'Durable transaction journal contains unrecognized or malformed entries. Preserved raw record for recovery and blocked new writes.',
      }
    }
    runsById.set(upgraded.runId, upgraded)
  }
  return undefined
}

export async function inspectJournalRunsAsync(
  specId: string,
  env: StackRuntimeEnv,
  options?: { readonly allowedRunIds?: ReadonlySet<string> | undefined },
): Promise<JournalReadResult> {
  if (specId.trim() === '') {
    return { status: 'ok', runs: [] }
  }
  const legacy = await readLegacyJournalRunsAsync(specId, env)
  if (legacy.status === 'corrupt') {
    return legacy
  }
  const store = createStackMutationJournalStore(env)
  let allTxRecords: readonly JournalRecord<unknown, unknown>[]
  try {
    allTxRecords = await store.list(TX_SCOPE_PREFIX)
  } catch (cause: unknown) {
    return {
      status: 'corrupt',
      quarantineKey: `${JOURNAL_QUARANTINE_PREFIX}${specId}.${env.now()}`,
      message:
        cause instanceof Error
          ? `Cannot read durable transaction journal: ${cause.message}`
          : 'Cannot read durable transaction journal.',
    }
  }

  const runsById = new Map<string, JournalRunRecord>()
  for (const legacyRun of legacy.runs) {
    runsById.set(legacyRun.runId, legacyRun)
  }
  const corrupt = collectTxRunRecordsIntoMap(
    `${TX_RUN_SCOPE_PREFIX}${specId}.`,
    allTxRecords,
    runsById,
  )
  if (corrupt !== undefined) {
    return corrupt
  }

  const knownRunIds = new Set([...runsById.keys(), ...(options?.allowedRunIds ?? [])])
  const orphanMessage = findOrphanedBlockingClaimsInList(specId, knownRunIds, allTxRecords)
  if (orphanMessage !== undefined) {
    return {
      status: 'corrupt',
      quarantineKey: `${JOURNAL_QUARANTINE_PREFIX}${specId}.orphan`,
      message: orphanMessage,
    }
  }

  return { status: 'ok', runs: sortJournalRuns(Array.from(runsById.values())) }
}

function quarantineCorruptSyncRaw(
  storage: NonNullable<ReturnType<StackRuntimeEnv['storage']>>,
  specId: string,
  raw: string,
  env: StackRuntimeEnv,
): JournalReadResult | undefined {
  if (raw.trim() === '') {
    return undefined
  }
  const checked = parseJournalRaw(raw)
  if (checked.ok) {
    return undefined
  }
  const quarantineKey = `${JOURNAL_QUARANTINE_PREFIX}${specId}.${env.now()}`
  try {
    void storage.setItem(quarantineKey, raw)
  } catch {
    // Best-effort copy; original key stays preserved because writes fail closed.
  }
  return { status: 'corrupt', quarantineKey, message: checked.message }
}

/**
 * Fast synchronous check for legacy synchronous-only storage adapters without a `JournalStore`.
 * Returns `undefined` whenever a `JournalStore` is configured or storage is async so callers
 * always await authoritative `JournalStore.list(prefix)` hydration.
 */
export function inspectJournalRunsSync(
  specId: string,
  env: StackRuntimeEnv,
): JournalReadResult | undefined {
  if (specId.trim() === '') {
    return { status: 'ok', runs: [] }
  }
  if (env.journalStore !== undefined) {
    return undefined
  }
  const storage = env.storage()
  if (storage === undefined) {
    return { status: 'ok', runs: [] }
  }
  let raw: string | null | Promise<string | null>
  try {
    raw = storage.getItem(journalStorageKey(specId))
  } catch (cause: unknown) {
    return {
      status: 'corrupt',
      quarantineKey: `${JOURNAL_QUARANTINE_PREFIX}${specId}.${env.now()}`,
      message:
        cause instanceof Error
          ? `Cannot read durable transaction journal: ${cause.message}`
          : 'Cannot read durable transaction journal.',
    }
  }
  if (typeof raw === 'string') {
    return quarantineCorruptSyncRaw(storage, specId, raw, env)
  }
  if (raw !== null) {
    raw.catch(() => undefined)
  }
  // Always defer to async JournalStore.list(prefix) so tx-run.* records and claims are hydrated.
  return undefined
}

/** Reads all persisted journal runs for `specId`, throwing `JournalCorruptionError` on corruption. */
export async function readJournalRunsAsync(
  specId: string,
  env: StackRuntimeEnv,
  options?: { readonly allowedRunIds?: ReadonlySet<string> | undefined },
): Promise<readonly JournalRunRecord[]> {
  const inspected = await inspectJournalRunsAsync(specId, env, options)
  if (inspected.status === 'corrupt') {
    throw new JournalCorruptionError(inspected.message, {
      scopeKey: specId,
      quarantineKey: inspected.quarantineKey,
    })
  }
  return inspected.runs
}

function isUnsettledRun(run: JournalRunRecord): boolean {
  return (
    run.status === 'running' ||
    run.status === 'paused_unconfirmed' ||
    hasUnconfirmedJournalStep(run)
  )
}

function boundActiveRunsPreservingUnsettled(
  runs: readonly JournalRunRecord[],
): readonly JournalRunRecord[] {
  const active = runs.filter((run) => run.status !== 'completed' && run.status !== 'discarded')
  if (active.length <= MAX_JOURNAL_RUNS) {
    return active
  }
  const unsettled = active.filter(isUnsettledRun)
  const remainingSlots = Math.max(0, MAX_JOURNAL_RUNS - unsettled.length)
  const other = active.filter((run) => !isUnsettledRun(run)).slice(-remainingSlots)
  const keptIds = new Set([...unsettled.map((r) => r.runId), ...other.map((r) => r.runId)])
  return active.filter((run) => keptIds.has(run.runId))
}

/**
 * Persists the active journal run list for `specId` inside `JournalStore` (`e1-stacks.tx-run.*`),
 * failing closed if storage is unavailable or corrupt. Never evicts unsettled runs.
 */
export async function writeJournalRunsAsync(
  specId: string,
  runs: readonly JournalRunRecord[],
  env: StackRuntimeEnv,
): Promise<void> {
  if (specId.trim() === '') {
    return
  }
  const allowedRunIds = new Set(runs.map((run) => run.runId))
  const existing = await inspectJournalRunsAsync(specId, env, { allowedRunIds })
  if (existing.status === 'corrupt') {
    throw new JournalCorruptionError(existing.message, {
      scopeKey: specId,
      quarantineKey: existing.quarantineKey,
    })
  }
  const active = boundActiveRunsPreservingUnsettled(runs)
  const store = createStackMutationJournalStore(env)
  const runPrefix = `${TX_RUN_SCOPE_PREFIX}${specId}.`
  const nowMs = env.now()
  try {
    const activeIds = new Set(active.map((run) => run.runId))
    for (const run of active) {
      await putJournalIndexRecord({
        store,
        scopeKey: transactionRunScopeKey(specId, run.runId),
        payload: run,
        nowMs,
        idPrefix: 'txr',
      })
    }
    const persisted = await store.list<JournalRunRecord>(runPrefix)
    for (const rec of persisted) {
      const runId = rec.scopeKey.slice(runPrefix.length)
      if (!activeIds.has(runId)) {
        await deleteJournalIndexRecord({ store, scopeKey: rec.scopeKey, nowMs })
      }
    }
    const storage = env.storage()
    if (storage !== undefined) {
      const legacyRaw = await storage.getItem(journalStorageKey(specId))
      if (legacyRaw !== null) {
        await storage.removeItem(journalStorageKey(specId))
      }
    }
  } catch (cause: unknown) {
    if (cause instanceof CheckpointWriteError || cause instanceof AttemptConflictError) {
      throw cause
    }
    throw new CheckpointWriteError('Cannot persist durable transaction journal.', {
      scopeKey: specId,
      cause,
    })
  }
}

interface ReceiptToken {
  readonly scopeKey: string
  readonly attemptId: string
  readonly revision: string
}

/** Builds the canonical `stepOutputs[stepId]` payload (`units` + `idMap`) for a `forEach` step. */
export function buildForEachStepOutput(subUnits: readonly JournalSubUnitRecord[]): {
  readonly units: readonly {
    readonly unitKey: string
    readonly tempId?: string | undefined
    readonly serverId?: string | undefined
    readonly status: string
  }[]
  readonly idMap: Readonly<Record<string, string>>
} {
  const idMap: Record<string, string> = {}
  const units = subUnits.map((u) => {
    if (u.tempId !== undefined && u.serverId !== undefined && u.serverId !== '') {
      idMap[u.tempId] = u.serverId
    }
    return {
      unitKey: u.unitKey,
      ...(u.tempId !== undefined ? { tempId: u.tempId } : {}),
      ...(u.serverId !== undefined ? { serverId: u.serverId } : {}),
      status: u.status,
    }
  })
  return { units, idMap }
}

/** Captures the canonical `stepOutputs[stepId]` object from an orchestration step reply. */
export function captureTransactionStepOutput(reply: unknown, extracted: unknown): unknown {
  if (isPlainRecord(reply) && extracted !== undefined && extracted !== reply) {
    return { ...reply, value: extracted }
  }
  return extracted !== undefined ? extracted : reply
}

function extractRecoveredDirectStepOutput(
  step: JournalStepRecord,
  claimOutput: unknown,
): { readonly found: true; readonly value: unknown } | { readonly found: false } {
  if (claimOutput === undefined) {
    return { found: false }
  }
  if (step.kind === 'printLabel') {
    return { found: true, value: claimOutput }
  }
  if (isPlainRecord(claimOutput)) {
    if ('stepOutput' in claimOutput && claimOutput['stepOutput'] !== undefined) {
      return { found: true, value: claimOutput['stepOutput'] }
    }
    if ('reply' in claimOutput || 'extracted' in claimOutput) {
      return {
        found: true,
        value: captureTransactionStepOutput(claimOutput['reply'], claimOutput['extracted']),
      }
    }
  }
  return { found: true, value: claimOutput }
}

function extractRecoveredSubUnitServerId(claimOutput: unknown): {
  readonly serverId?: string | undefined
  readonly missingRequired: boolean
} {
  if (!isPlainRecord(claimOutput)) {
    return { missingRequired: false }
  }
  const rawServerId = claimOutput['serverId']
  const serverId =
    typeof rawServerId === 'string' && rawServerId.trim() !== '' ? rawServerId.trim() : undefined
  const requiresServerId = claimOutput['requiresServerId'] === true
  return {
    ...(serverId !== undefined ? { serverId } : {}),
    missingRequired: requiresServerId && serverId === undefined,
  }
}

function recoverConfirmedSubUnitFromReceipt(
  unit: JournalSubUnitRecord,
  claim: JournalRecord<unknown, unknown>,
  now: number,
  receiptsToRelease: ReceiptToken[],
): {
  readonly unit: JournalSubUnitRecord
  readonly hadInFlight: boolean
  readonly recoveredConfirmed: boolean
} {
  const extracted = extractRecoveredSubUnitServerId(claim.output)
  const restoredServerId = extracted.serverId ?? unit.serverId
  if (extracted.missingRequired && restoredServerId === undefined) {
    return {
      hadInFlight: true,
      recoveredConfirmed: false,
      unit: {
        ...unit,
        scopeKey: claim.scopeKey,
        attemptId: claim.attemptId,
        revision: claim.revision,
        status: 'uncertain',
        message:
          'Confirmed unit receipt is missing required JD Edwards server ID. Verify in JD Edwards before continuing dependent steps.',
        updatedAt: now,
      },
    }
  }
  receiptsToRelease.push({
    scopeKey: claim.scopeKey,
    attemptId: claim.attemptId,
    revision: claim.revision,
  })
  return {
    hadInFlight: false,
    recoveredConfirmed: true,
    unit: {
      ...unit,
      status: 'confirmed',
      attemptId: undefined,
      revision: undefined,
      ...(restoredServerId !== undefined ? { serverId: restoredServerId } : {}),
      message: claim.message ?? 'Recovered confirmed unit from durable receipt.',
      updatedAt: now,
    },
  }
}

function recoverSingleSubUnitFromClaim(
  unit: JournalSubUnitRecord,
  claim: JournalRecord<unknown, unknown> | null,
  now: number,
  receiptsToRelease: ReceiptToken[],
): {
  readonly unit: JournalSubUnitRecord
  readonly hadInFlight: boolean
  readonly recoveredConfirmed: boolean
} {
  if (claim !== null && claim.status === 'confirmed' && unit.status !== 'confirmed') {
    return recoverConfirmedSubUnitFromReceipt(unit, claim, now, receiptsToRelease)
  }
  const hasBlocking = claim !== null && isBlockingStatus(claim.status)
  if (!hasBlocking && !isJournalStepInFlight(unit)) {
    return { unit, hadInFlight: false, recoveredConfirmed: false }
  }
  const claimPatch = hasBlocking
    ? { scopeKey: claim.scopeKey, attemptId: claim.attemptId, revision: claim.revision }
    : {}
  return {
    hadInFlight: true,
    recoveredConfirmed: false,
    unit: {
      ...unit,
      ...claimPatch,
      status: 'uncertain',
      message:
        'Session closed or interrupted while this unit was in flight. Verify in JD Edwards before retrying or continuing.',
      updatedAt: now,
    },
  }
}

async function recoverSubUnitsWithJournalStore(
  run: JournalRunRecord,
  stepId: string,
  subUnits: readonly JournalSubUnitRecord[],
  store: JournalStore,
  now: number,
  receiptsToRelease: ReceiptToken[],
): Promise<{
  readonly subUnits: readonly JournalSubUnitRecord[]
  readonly hadInFlight: boolean
  readonly recoveredConfirmed: boolean
}> {
  let hadInFlight = false
  let recoveredConfirmed = false
  const recoveredUnits: JournalSubUnitRecord[] = []
  for (const unit of subUnits) {
    const scopeKey =
      unit.scopeKey ?? transactionSubUnitScopeKey(run.specId, run.runId, stepId, unit.unitKey)
    const claim = await store.read(scopeKey)
    const next = recoverSingleSubUnitFromClaim(unit, claim, now, receiptsToRelease)
    hadInFlight = hadInFlight || next.hadInFlight
    recoveredConfirmed = recoveredConfirmed || next.recoveredConfirmed
    recoveredUnits.push(next.unit)
  }
  return { subUnits: recoveredUnits, hadInFlight, recoveredConfirmed }
}

async function recoverMediaStepBlobsWithJournalStore(options: {
  readonly run: JournalRunRecord
  readonly step: JournalStepRecord
  readonly store: JournalStore
  readonly now: number
  readonly receiptsToRelease: ReceiptToken[]
}): Promise<{
  readonly blobRefs: readonly JournalBlobRef[]
  readonly hadInFlight: boolean
  readonly recoveredConfirmed: boolean
  readonly tokenPatch: Partial<Pick<JournalStepRecord, 'scopeKey' | 'attemptId' | 'revision'>>
}> {
  const { run, step, store, receiptsToRelease } = options
  let hadInFlight = false
  let recoveredConfirmed = false
  let tokenPatch: Partial<Pick<JournalStepRecord, 'scopeKey' | 'attemptId' | 'revision'>> = {}
  const updatedRefs: JournalBlobRef[] = []

  for (const ref of run.blobRefs) {
    if (ref.stepId !== step.stepId || ref.uploaded) {
      updatedRefs.push(ref)
      continue
    }
    const blobScopeKey =
      ref.scopeKey ?? transactionBlobScopeKey(run.specId, run.runId, step.stepId, ref.blobId)
    const claim = await store.read(blobScopeKey)
    if (claim !== null && claim.status === 'confirmed') {
      recoveredConfirmed = true
      receiptsToRelease.push({
        scopeKey: claim.scopeKey,
        attemptId: claim.attemptId,
        revision: claim.revision,
      })
      updatedRefs.push({
        ...ref,
        uploaded: true,
        status: 'confirmed',
        scopeKey: undefined,
        attemptId: undefined,
        revision: undefined,
        message: claim.message ?? 'Recovered confirmed attachment upload from durable receipt.',
      })
      continue
    }
    if (claim !== null && isBlockingStatus(claim.status)) {
      hadInFlight = true
      if (tokenPatch.scopeKey === undefined) {
        tokenPatch = {
          scopeKey: claim.scopeKey,
          attemptId: claim.attemptId,
          revision: claim.revision,
        }
      }
      updatedRefs.push({
        ...ref,
        status: 'uncertain',
        scopeKey: claim.scopeKey,
        attemptId: claim.attemptId,
        revision: claim.revision,
        message:
          claim.message ??
          'Session interrupted while uploading this attachment. Verify in JD Edwards before retrying or continuing.',
      })
      continue
    }
    updatedRefs.push(ref)
  }

  return { blobRefs: updatedRefs, hadInFlight, recoveredConfirmed, tokenPatch }
}

function stepClaimScopeKey(run: JournalRunRecord, step: JournalStepRecord): string | undefined {
  if (step.kind === 'orchestration') {
    return step.scopeKey ?? transactionStepScopeKey(run.specId, run.runId, step.stepId)
  }
  if (step.kind === 'printLabel') {
    return step.scopeKey ?? transactionPrintScopeKey(run.specId, run.runId, step.stepId)
  }
  return undefined
}

interface StepRecoveryOutcome {
  readonly step: JournalStepRecord
  readonly blobRefs: readonly JournalBlobRef[]
  readonly hadInFlight: boolean
  readonly recoveredConfirmed: boolean
  readonly hasRecoveredOutput?: boolean | undefined
  readonly recoveredOutput?: unknown
}

async function recoverDirectStepClaim(
  run: JournalRunRecord,
  step: JournalStepRecord,
  store: JournalStore,
  now: number,
  receiptsToRelease: ReceiptToken[],
): Promise<{
  readonly confirmedStep?: JournalStepRecord | undefined
  readonly hasRecoveredOutput?: boolean | undefined
  readonly recoveredOutput?: unknown
  readonly hadInFlight: boolean
  readonly missingOutputMessage?: string | undefined
  readonly tokenPatch: Partial<Pick<JournalStepRecord, 'scopeKey' | 'attemptId' | 'revision'>>
}> {
  const directScopeKey = stepClaimScopeKey(run, step)
  if (directScopeKey === undefined) {
    return { hadInFlight: false, tokenPatch: {} }
  }
  const claim = await store.read(directScopeKey)
  if (claim !== null && claim.status === 'confirmed' && step.status !== 'confirmed') {
    const existingOutput = run.stepOutputs[step.stepId]
    const extracted = extractRecoveredDirectStepOutput(step, claim.output)
    if (!extracted.found && existingOutput === undefined) {
      // Do NOT release the confirmed receipt or advance dependent steps when required step output is absent.
      return {
        hadInFlight: true,
        missingOutputMessage:
          'Confirmed step receipt is missing its captured output. Verify in JD Edwards and supply the confirmed output before continuing dependent steps.',
        tokenPatch: {
          scopeKey: claim.scopeKey,
          attemptId: claim.attemptId,
          revision: claim.revision,
        },
      }
    }
    receiptsToRelease.push({
      scopeKey: claim.scopeKey,
      attemptId: claim.attemptId,
      revision: claim.revision,
    })
    return {
      hadInFlight: false,
      tokenPatch: {},
      ...(extracted.found ? { hasRecoveredOutput: true, recoveredOutput: extracted.value } : {}),
      confirmedStep: {
        ...step,
        status: 'confirmed',
        attemptId: undefined,
        revision: undefined,
        message: claim.message ?? 'Recovered confirmed step from durable receipt.',
        updatedAt: now,
      },
    }
  }
  if (claim !== null && isBlockingStatus(claim.status)) {
    return {
      hadInFlight: true,
      tokenPatch: {
        scopeKey: claim.scopeKey,
        attemptId: claim.attemptId,
        revision: claim.revision,
      },
    }
  }
  return { hadInFlight: false, tokenPatch: {} }
}

async function recoverStepWithJournalStore(
  run: JournalRunRecord,
  step: JournalStepRecord,
  store: JournalStore,
  now: number,
  receiptsToRelease: ReceiptToken[],
): Promise<StepRecoveryOutcome> {
  let hadInFlight = isJournalStepInFlight(step)
  let recoveredConfirmed = false
  let tokenPatch: Partial<Pick<JournalStepRecord, 'scopeKey' | 'attemptId' | 'revision'>> = {}
  let blobRefs = run.blobRefs

  const direct = await recoverDirectStepClaim(run, step, store, now, receiptsToRelease)
  if (direct.confirmedStep !== undefined) {
    return {
      hadInFlight: false,
      recoveredConfirmed: true,
      blobRefs,
      step: direct.confirmedStep,
      ...(direct.hasRecoveredOutput === true
        ? { hasRecoveredOutput: true, recoveredOutput: direct.recoveredOutput }
        : {}),
    }
  }
  if (direct.hadInFlight) {
    hadInFlight = true
    tokenPatch = direct.tokenPatch
  }

  if (step.kind === 'mediaUpload') {
    const media = await recoverMediaStepBlobsWithJournalStore({
      run,
      step,
      store,
      now,
      receiptsToRelease,
    })
    blobRefs = media.blobRefs
    recoveredConfirmed = media.recoveredConfirmed
    if (media.hadInFlight) {
      hadInFlight = true
      tokenPatch = media.tokenPatch
    } else if (
      media.recoveredConfirmed &&
      blobRefs.every((ref) => ref.stepId !== step.stepId || ref.uploaded)
    ) {
      const uploadedCount = blobRefs.filter(
        (ref) => ref.stepId === step.stepId && ref.uploaded,
      ).length
      return {
        hadInFlight: false,
        recoveredConfirmed: true,
        blobRefs,
        hasRecoveredOutput: true,
        recoveredOutput: { uploadedCount },
        step: {
          ...step,
          status: 'confirmed',
          scopeKey: undefined,
          attemptId: undefined,
          revision: undefined,
          message: 'Recovered confirmed attachments from durable receipt.',
          updatedAt: now,
        },
      }
    }
  }

  return finalizeStepRecoveryWithSubUnits({
    run,
    step,
    store,
    now,
    receiptsToRelease,
    blobRefs,
    hadInFlight,
    recoveredConfirmed,
    tokenPatch,
    missingOutputMessage: direct.missingOutputMessage,
  })
}

function buildFinalStepRecoveryOutcome(options: {
  readonly step: JournalStepRecord
  readonly subUnits: readonly JournalSubUnitRecord[] | undefined
  readonly blobRefs: readonly JournalBlobRef[]
  readonly hadInFlight: boolean
  readonly recoveredConfirmed: boolean
  readonly hasForEachOutput: boolean
  readonly forEachOutput: unknown
  readonly tokenPatch: Partial<Pick<JournalStepRecord, 'scopeKey' | 'attemptId' | 'revision'>>
  readonly missingOutputMessage?: string | undefined
  readonly now: number
}): StepRecoveryOutcome {
  const {
    step,
    subUnits,
    blobRefs,
    hadInFlight,
    recoveredConfirmed,
    hasForEachOutput,
    forEachOutput,
    tokenPatch,
    missingOutputMessage,
    now,
  } = options
  const outputPatch = hasForEachOutput
    ? { hasRecoveredOutput: true as const, recoveredOutput: forEachOutput }
    : {}
  if (!hadInFlight) {
    return {
      step: subUnits !== step.subUnits ? { ...step, subUnits, updatedAt: now } : step,
      blobRefs,
      hadInFlight: false,
      recoveredConfirmed,
      ...outputPatch,
    }
  }
  return {
    hadInFlight: true,
    recoveredConfirmed,
    blobRefs,
    ...outputPatch,
    step: {
      ...step,
      ...tokenPatch,
      ...(subUnits !== undefined ? { subUnits } : {}),
      status: 'uncertain',
      message:
        missingOutputMessage ??
        'Session closed or interrupted while this step was in flight. Verify in JD Edwards before retrying or continuing.',
      updatedAt: now,
    },
  }
}

async function finalizeStepRecoveryWithSubUnits(options: {
  readonly run: JournalRunRecord
  readonly step: JournalStepRecord
  readonly store: JournalStore
  readonly now: number
  readonly receiptsToRelease: ReceiptToken[]
  readonly blobRefs: readonly JournalBlobRef[]
  readonly hadInFlight: boolean
  readonly recoveredConfirmed: boolean
  readonly tokenPatch: Partial<Pick<JournalStepRecord, 'scopeKey' | 'attemptId' | 'revision'>>
  readonly missingOutputMessage?: string | undefined
}): Promise<StepRecoveryOutcome> {
  const { run, step, store, now, receiptsToRelease, blobRefs, tokenPatch, missingOutputMessage } =
    options
  let hadInFlight = options.hadInFlight
  let recoveredConfirmed = options.recoveredConfirmed
  let subUnits = step.subUnits
  let forEachOutput: unknown
  let hasForEachOutput = false

  if (subUnits !== undefined) {
    const units = await recoverSubUnitsWithJournalStore(
      run,
      step.stepId,
      subUnits,
      store,
      now,
      receiptsToRelease,
    )
    subUnits = units.subUnits
    recoveredConfirmed = recoveredConfirmed || units.recoveredConfirmed
    if (units.recoveredConfirmed) {
      forEachOutput = buildForEachStepOutput(subUnits)
      hasForEachOutput = true
    }
    if (units.hadInFlight) {
      hadInFlight = true
    } else if (units.recoveredConfirmed && subUnits.every((unit) => unit.status === 'confirmed')) {
      return {
        hadInFlight: false,
        recoveredConfirmed: true,
        blobRefs,
        hasRecoveredOutput: true,
        recoveredOutput: forEachOutput,
        step: {
          ...step,
          status: 'confirmed',
          attemptId: undefined,
          revision: undefined,
          subUnits,
          message: `Recovered ${subUnits.length} confirmed unit(s) from durable receipt.`,
          updatedAt: now,
        },
      }
    }
  }

  return buildFinalStepRecoveryOutcome({
    step,
    subUnits,
    blobRefs,
    hadInFlight,
    recoveredConfirmed,
    hasForEachOutput,
    forEachOutput,
    tokenPatch,
    missingOutputMessage,
    now,
  })
}

function advanceConfirmedStepIndex(
  startIndex: number,
  steps: readonly JournalStepRecord[],
): number {
  let idx = startIndex
  while (idx < steps.length && steps[idx]?.status === 'confirmed') {
    idx += 1
  }
  return idx
}

function resolveRecoveredRunStatus(
  hadInFlight: boolean,
  nextStepIndex: number,
  totalSteps: number,
  recoveredConfirmed: boolean,
): 'paused_unconfirmed' | 'completed' | 'paused_failed' {
  if (hadInFlight) {
    return 'paused_unconfirmed'
  }
  if (nextStepIndex >= totalSteps && recoveredConfirmed) {
    return 'completed'
  }
  return 'paused_failed'
}

async function recoverSingleRunAsync(
  run: JournalRunRecord,
  store: JournalStore,
  now: number,
  receiptsToRelease: ReceiptToken[],
): Promise<JournalRunRecord> {
  if (run.status !== 'running' && run.status !== 'paused_unconfirmed') {
    return run
  }
  let hadInFlight = false
  let recoveredConfirmed = false
  let currentBlobRefs = run.blobRefs
  let nextStepOutputs: Record<string, unknown> = { ...run.stepOutputs }
  const recoveredSteps: JournalStepRecord[] = []
  for (const step of run.steps) {
    const recovered = await recoverStepWithJournalStore(
      { ...run, blobRefs: currentBlobRefs, stepOutputs: nextStepOutputs },
      step,
      store,
      now,
      receiptsToRelease,
    )
    currentBlobRefs = recovered.blobRefs
    hadInFlight = hadInFlight || recovered.hadInFlight
    recoveredConfirmed = recoveredConfirmed || recovered.recoveredConfirmed
    if (recovered.hasRecoveredOutput === true) {
      nextStepOutputs = { ...nextStepOutputs, [step.stepId]: recovered.recoveredOutput }
    }
    recoveredSteps.push(recovered.step)
  }

  if (run.status === 'paused_unconfirmed' && !recoveredConfirmed) {
    return run
  }
  const nextStepIndex = advanceConfirmedStepIndex(run.currentStepIndex, recoveredSteps)
  const nextStatus = resolveRecoveredRunStatus(
    hadInFlight,
    nextStepIndex,
    recoveredSteps.length,
    recoveredConfirmed,
  )
  return {
    ...run,
    revision: createUniqueToken('txrev'),
    status: nextStatus,
    currentStepIndex: nextStatus === 'completed' ? recoveredSteps.length : nextStepIndex,
    steps: recoveredSteps,
    stepOutputs: nextStepOutputs,
    blobRefs: currentBlobRefs,
    updatedAt: now,
  }
}

/**
 * Recovers persisted journal runs after a reload or crash.
 * Any step, sub-unit, blob, or print claim with a retained `'confirmed'` receipt promotes
 * cleanly to `'confirmed'` without double-dispatch or false `'uncertain'` alarms. Any in-flight
 * or blocking claim transitions to `uncertain` / `paused_unconfirmed` and NEVER auto-replays.
 */
export async function recoverInterruptedRunsAsync(
  specId: string,
  env: StackRuntimeEnv,
): Promise<readonly JournalRunRecord[]> {
  return withJournalLock(specId, env, async () => {
    const existing = await readJournalRunsAsync(specId, env)
    if (existing.length === 0) {
      return []
    }
    const store = createStackMutationJournalStore(env)
    const now = env.now()
    let mutated = false
    const receiptsToRelease: ReceiptToken[] = []
    const recovered: JournalRunRecord[] = []
    for (const run of existing) {
      const next = await recoverSingleRunAsync(run, store, now, receiptsToRelease)
      if (next !== run) {
        mutated = true
      }
      recovered.push(next)
    }
    if (mutated) {
      await writeJournalRunsAsync(specId, recovered, env)
    }
    for (const token of receiptsToRelease) {
      await bestEffortReleaseTerminalRecord({ store, token, env })
    }
    return boundActiveRunsPreservingUnsettled(recovered)
  })
}

export interface CommitJournalRunOptions {
  /**
   * Required when updating an existing persisted run; must match the currently stored `revision`.
   * Omit only when creating a brand-new run (`runId` not yet persisted).
   */
  readonly expectedRevision?: string | undefined
}

export interface CommitJournalRunResult {
  readonly run: JournalRunRecord
  readonly activeRuns: readonly JournalRunRecord[]
}

/**
 * Atomically commits a `JournalRunRecord` under cross-tab Web Lock + compare-and-swap revision
 * checking, eliminating last-writer-wins overwrites and concurrent double-dispatch.
 */
export async function commitJournalRunAsync(
  run: JournalRunRecord,
  env: StackRuntimeEnv,
  options?: CommitJournalRunOptions,
): Promise<CommitJournalRunResult> {
  return withJournalLock(run.specId, env, async () => {
    const existing = await readJournalRunsAsync(run.specId, env, {
      allowedRunIds: new Set([run.runId]),
    })
    const current = existing.find((entry) => entry.runId === run.runId)
    const expectedRevision = options?.expectedRevision
    if (current !== undefined) {
      if (expectedRevision === undefined || current.revision !== expectedRevision) {
        throw new AttemptConflictError(
          `Revision mismatch while committing transaction run "${run.runId}".`,
          {
            scopeKey: run.runId,
            expectedRevision,
            actualRevision: current.revision,
          },
        )
      }
    } else if (expectedRevision !== undefined) {
      throw new AttemptConflictError(
        `Transaction run "${run.runId}" no longer exists for revision "${expectedRevision}".`,
        {
          scopeKey: run.runId,
          expectedRevision,
        },
      )
    }
    const committed: JournalRunRecord = {
      ...run,
      revision: createUniqueToken('txrev'),
    }
    const next =
      current !== undefined
        ? existing.map((entry) => (entry.runId === committed.runId ? committed : entry))
        : [...existing, committed]
    await writeJournalRunsAsync(committed.specId, next, env)
    return {
      run: committed,
      activeRuns: boundActiveRunsPreservingUnsettled(next),
    }
  })
}

/** Updates one step inside `run` immutably. */
export function updateJournalStep(
  run: JournalRunRecord,
  stepIndex: number,
  patch: Partial<JournalStepRecord>,
  runPatch: Partial<
    Pick<JournalRunRecord, 'status' | 'currentStepIndex' | 'stepOutputs' | 'blobRefs'>
  >,
  now: number,
): JournalRunRecord {
  const steps = run.steps.map((step, idx) =>
    idx === stepIndex ? { ...step, ...patch, updatedAt: now } : step,
  )
  return {
    ...run,
    ...runPatch,
    steps,
    updatedAt: now,
  }
}

/** Checks whether a run has any step, sub-unit, or blob in `uncertain` or in-flight `pending` status requiring reconciliation. */
export function hasUnconfirmedJournalStep(run: JournalRunRecord): boolean {
  return (
    run.status === 'paused_unconfirmed' ||
    run.steps.some(
      (step) =>
        step.status === 'uncertain' ||
        isJournalStepInFlight(step) ||
        step.subUnits?.some((u) => u.status === 'uncertain' || isJournalStepInFlight(u)) === true,
    ) ||
    run.blobRefs.some(
      (ref) =>
        !ref.uploaded &&
        (ref.status === 'uncertain' ||
          (ref.status === 'pending' && typeof ref.attemptId === 'string' && ref.attemptId !== '')),
    )
  )
}
