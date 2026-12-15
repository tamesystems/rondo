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
import type { TransactionExecutionEnvelope } from './execution-envelope.ts'
import {
  ensureLegacyScopeMigrated,
  legacyJournalQuarantineKey,
  legacyJournalStorageKey,
  parseLegacyJournalRaw,
  readCompatibleJournalRecord,
  upgradePersistedJournalRun,
} from './legacy-migration.ts'
import {
  bestEffortReleaseTerminalRecord,
  createStackMutationJournalStore,
  createUniqueToken,
  deleteJournalIndexRecord,
  putJournalIndexRecord,
} from './mutation-checkpoint-journal.ts'
import {
  effectScopeKey,
  effectScopePrefix,
  matchEffectScopeKey,
  resolveEffectScope,
  type EffectScopeInput,
} from './scope-key.ts'

// Durable Step Journal & XState v6 Transaction FSM (Phase 20 — Wave 2 / R5.3 / R5.8 / R6.2a / R6.4c).
// Converged onto `@tamesystems/durable-effects`: active transaction runs (`v2|tx-run|...`)
// and all mutating step/unit/blob/print claims live in the same `JournalStore` durability domain
// after one-shot legacy migration (`legacy-migration.ts`), eliminating split storage orphans and
// cross-spec prefix collisions.

export type { JournalStepStatus }

const JOURNAL_LOCK_PREFIX = 'e1-stacks.mutation-journal-lock.'
const V2_TX_LIST_PREFIX = 'v2|tx-'
const MAX_JOURNAL_RUNS = 50

export function transactionRunScopeKey(scope: EffectScopeInput, runId: string): string {
  return effectScopeKey('tx-run', scope, runId)
}

export function transactionStepScopeKey(
  scope: EffectScopeInput,
  runId: string,
  stepId: string,
): string {
  return effectScopeKey('tx-step', scope, runId, stepId)
}

export function transactionSubUnitScopeKey(
  scope: EffectScopeInput,
  runId: string,
  stepId: string,
  unitKey: string,
): string {
  return effectScopeKey('tx-unit', scope, runId, stepId, unitKey)
}

export function transactionBlobScopeKey(
  scope: EffectScopeInput,
  runId: string,
  stepId: string,
  blobId: string,
): string {
  return effectScopeKey('tx-blob', scope, runId, stepId, blobId)
}

export function transactionPrintScopeKey(
  scope: EffectScopeInput,
  runId: string,
  stepId: string,
): string {
  return effectScopeKey('tx-print', scope, runId, stepId)
}

export function journalRunEffectScope(
  run: Pick<JournalRunRecord, 'specId' | 'branchPlant'>,
): EffectScopeInput {
  return run.branchPlant !== undefined
    ? { stackId: run.specId, branchPlant: run.branchPlant }
    : run.specId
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
  scope: EffectScopeInput,
  env: StackRuntimeEnv,
  fn: () => Promise<T>,
): Promise<T> {
  const resolved = resolveEffectScope(scope)
  const lockKey =
    resolved.stackId !== ''
      ? `${JOURNAL_LOCK_PREFIX}${effectScopePrefix('tx-run', resolved)}`
      : JOURNAL_LOCK_PREFIX
  const runUnderWebLock = async (): Promise<T> => {
    const locks = env.locks()
    if (locks === undefined) {
      return fn()
    }
    return locks.request(lockKey, { ifAvailable: false }, async () => fn())
  }
  const prev = journalQueues.get(lockKey) ?? Promise.resolve()
  const run = prev.then(runUnderWebLock, runUnderWebLock)
  const tracked = run.then(
    () => undefined,
    () => undefined,
  )
  journalQueues.set(lockKey, tracked)
  try {
    return await run
  } finally {
    if (journalQueues.get(lockKey) === tracked) {
      journalQueues.delete(lockKey)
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

export type JournalOutputRepairKind = 'missing-server-id' | 'missing-step-output'

/** Frozen per-item dispatch unit persisted inside a bounded `forEach` transaction step. */
export interface JournalSubUnitRecord {
  readonly unitKey: string
  readonly status: JournalStepStatus
  readonly attempts: number
  readonly scopeKey?: string | undefined
  readonly attemptId?: string | undefined
  readonly revision?: string | undefined
  /**
   * Set when EnterpriseOne confirmed this unit (durable `'confirmed'` receipt retained) but a
   * required output (`serverId`) was missing. Strictly no-resend until repaired against the receipt.
   */
  readonly outputRepairKind?: JournalOutputRepairKind | undefined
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
  /**
   * Set when EnterpriseOne confirmed this step/unit (durable `'confirmed'` receipt retained) but
   * a required output (`serverId` or step output) was missing. Strictly no-resend until repaired.
   */
  readonly outputRepairKind?: JournalOutputRepairKind | undefined
  readonly message?: string | undefined
  readonly inputsSummary?: string | undefined
  readonly preparedInputs?: Readonly<Record<string, unknown>> | undefined
  readonly preparedPayload?: unknown
  readonly subUnits?: readonly JournalSubUnitRecord[] | undefined
  readonly updatedAt: number
}

export interface JournalRunRecord {
  readonly schemaVersion?: number | undefined
  readonly runId: string
  /** Compare-and-swap revision token preventing stale/concurrent writers from overwriting run state. */
  readonly revision?: string | undefined
  readonly specId: string
  readonly branchPlant?: string | undefined
  readonly executionEnvelope?: TransactionExecutionEnvelope | undefined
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

/** True when a step or any of its `forEach` sub-units is in an explicit no-resend output-repair state. */
export function stepRequiresOutputRepair(step: JournalStepRecord | undefined): boolean {
  if (step === undefined) {
    return false
  }
  return (
    step.outputRepairKind !== undefined ||
    step.subUnits?.some((unit) => unit.outputRepairKind !== undefined) === true
  )
}

/** Returns the first `forEach` sub-unit currently waiting on explicit no-resend output repair. */
export function findOutputRepairSubUnit(
  step: JournalStepRecord | undefined,
): JournalSubUnitRecord | undefined {
  return step?.subUnits?.find((unit) => unit.outputRepairKind !== undefined)
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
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

function findV2OrphanedBlockingClaims(
  scope: EffectScopeInput,
  knownRunIds: ReadonlySet<string>,
  v2Claims: readonly {
    readonly kind: 'tx-step' | 'tx-unit' | 'tx-blob' | 'tx-print'
    readonly arity: number
    readonly records: readonly JournalRecord<unknown, unknown>[]
  }[],
): string | undefined {
  for (const group of v2Claims) {
    for (const rec of group.records) {
      if (!isBlockingStatus(rec.status)) {
        continue
      }
      const segments = matchEffectScopeKey(rec.scopeKey, group.kind, scope, group.arity)
      if (segments === undefined) {
        continue
      }
      const runId = segments[0]
      if (runId === undefined || !knownRunIds.has(runId)) {
        return `Orphaned ${rec.status} transaction claim "${rec.scopeKey}" has no parent run record. Verify in JD Edwards before continuing.`
      }
    }
  }
  return undefined
}

function collectV2TxRunRecordsIntoMap(
  scope: EffectScopeInput,
  records: readonly JournalRecord<unknown, unknown>[],
  runsById: Map<string, JournalRunRecord>,
): JournalReadResult | undefined {
  for (const rec of records) {
    const segments = matchEffectScopeKey(rec.scopeKey, 'tx-run', scope, 1)
    if (segments === undefined) {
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
    const upgraded = upgradePersistedJournalRun(rec.payload)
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

/**
 * Inspects persisted journal runs for `scope` across exact `v2|tx-run|...` records after running
 * one-shot legacy scope migration (`legacy-migration.ts`), without swallowing corruption or
 * allowing cross-spec prefix collisions (`recv` vs. `recv.v2`).
 */
export async function inspectJournalRunsAsync(
  scope: EffectScopeInput,
  env: StackRuntimeEnv,
  options?: { readonly allowedRunIds?: ReadonlySet<string> | undefined },
): Promise<JournalReadResult> {
  const resolved = resolveEffectScope(scope)
  if (resolved.stackId === '') {
    return { status: 'ok', runs: [] }
  }
  const store = createStackMutationJournalStore(env)
  const migration = await ensureLegacyScopeMigrated(scope, env, store)
  if (migration.txCorrupt !== undefined) {
    return { status: 'corrupt', ...migration.txCorrupt }
  }
  let v2TxRecords: readonly JournalRecord<unknown, unknown>[]
  try {
    v2TxRecords = await store.list(V2_TX_LIST_PREFIX)
  } catch (cause: unknown) {
    return {
      status: 'corrupt',
      quarantineKey: legacyJournalQuarantineKey(scope, String(env.now())),
      message:
        cause instanceof Error
          ? `Cannot read durable transaction journal: ${cause.message}`
          : 'Cannot read durable transaction journal.',
    }
  }

  const runsById = new Map<string, JournalRunRecord>()
  const v2Corrupt = collectV2TxRunRecordsIntoMap(scope, v2TxRecords, runsById)
  if (v2Corrupt !== undefined) {
    return v2Corrupt
  }

  const knownRunIds = new Set([...runsById.keys(), ...(options?.allowedRunIds ?? [])])
  const v2Orphan = findV2OrphanedBlockingClaims(scope, knownRunIds, [
    { kind: 'tx-step', arity: 2, records: v2TxRecords },
    { kind: 'tx-unit', arity: 3, records: v2TxRecords },
    { kind: 'tx-blob', arity: 3, records: v2TxRecords },
    { kind: 'tx-print', arity: 2, records: v2TxRecords },
  ])
  if (v2Orphan !== undefined) {
    return {
      status: 'corrupt',
      quarantineKey: legacyJournalQuarantineKey(scope, 'orphan'),
      message: v2Orphan,
    }
  }

  return { status: 'ok', runs: sortJournalRuns(Array.from(runsById.values())) }
}

function quarantineCorruptSyncRaw(
  storage: NonNullable<ReturnType<StackRuntimeEnv['storage']>>,
  scope: EffectScopeInput,
  raw: string,
  env: StackRuntimeEnv,
): JournalReadResult | undefined {
  if (raw.trim() === '') {
    return undefined
  }
  const checked = parseLegacyJournalRaw(raw)
  if (checked.ok) {
    return undefined
  }
  const quarantineKey = legacyJournalQuarantineKey(scope, String(env.now()))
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
  scope: EffectScopeInput,
  env: StackRuntimeEnv,
): JournalReadResult | undefined {
  const resolved = resolveEffectScope(scope)
  if (resolved.stackId === '') {
    return { status: 'ok', runs: [] }
  }
  if (env.journalStore !== undefined) {
    return undefined
  }
  const storage = env.storage()
  if (storage === undefined) {
    return { status: 'ok', runs: [] }
  }
  const legacyKey = legacyJournalStorageKey(scope)
  if (legacyKey === '') {
    return undefined
  }
  let raw: string | null | Promise<string | null>
  try {
    raw = storage.getItem(legacyKey)
  } catch (cause: unknown) {
    return {
      status: 'corrupt',
      quarantineKey: legacyJournalQuarantineKey(scope, String(env.now())),
      message:
        cause instanceof Error
          ? `Cannot read durable transaction journal: ${cause.message}`
          : 'Cannot read durable transaction journal.',
    }
  }
  if (typeof raw === 'string') {
    return quarantineCorruptSyncRaw(storage, scope, raw, env)
  }
  if (raw !== null) {
    raw.catch(() => undefined)
  }
  // Always defer to async JournalStore.list(prefix) so tx-run records and claims are hydrated.
  return undefined
}

/** Reads all persisted journal runs for `scope`, throwing `JournalCorruptionError` on corruption. */
export async function readJournalRunsAsync(
  scope: EffectScopeInput,
  env: StackRuntimeEnv,
  options?: { readonly allowedRunIds?: ReadonlySet<string> | undefined },
): Promise<readonly JournalRunRecord[]> {
  const inspected = await inspectJournalRunsAsync(scope, env, options)
  if (inspected.status === 'corrupt') {
    throw new JournalCorruptionError(inspected.message, {
      scopeKey: resolveEffectScope(scope).stackId,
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

async function cleanupObsoleteJournalRuns(
  scope: EffectScopeInput,
  store: JournalStore,
  activeIds: ReadonlySet<string>,
  nowMs: number,
): Promise<void> {
  const persisted = await store.list<JournalRunRecord>(effectScopePrefix('tx-run', scope))
  for (const rec of persisted) {
    const segments = matchEffectScopeKey(rec.scopeKey, 'tx-run', scope, 1)
    const runId = segments?.[0]
    if (runId !== undefined && !activeIds.has(runId)) {
      await deleteJournalIndexRecord({ store, scopeKey: rec.scopeKey, nowMs })
    }
  }
}

/**
 * Persists the active journal run list for `scope` inside `JournalStore` (`v2|tx-run|...`),
 * failing closed if storage is unavailable or corrupt. Never evicts unsettled runs.
 */
export async function writeJournalRunsAsync(
  scope: EffectScopeInput,
  runs: readonly JournalRunRecord[],
  env: StackRuntimeEnv,
): Promise<void> {
  const resolved = resolveEffectScope(scope)
  if (resolved.stackId === '') {
    return
  }
  const allowedRunIds = new Set(runs.map((run) => run.runId))
  const existing = await inspectJournalRunsAsync(scope, env, { allowedRunIds })
  if (existing.status === 'corrupt') {
    throw new JournalCorruptionError(existing.message, {
      scopeKey: resolved.stackId,
      quarantineKey: existing.quarantineKey,
    })
  }
  const active = boundActiveRunsPreservingUnsettled(runs)
  const store = createStackMutationJournalStore(env)
  const nowMs = env.now()
  try {
    const activeIds = new Set(active.map((run) => run.runId))
    for (const run of active) {
      await putJournalIndexRecord({
        store,
        scopeKey: transactionRunScopeKey(scope, run.runId),
        payload: run,
        nowMs,
        idPrefix: 'txr',
      })
    }
    await cleanupObsoleteJournalRuns(scope, store, activeIds, nowMs)
  } catch (cause: unknown) {
    if (cause instanceof CheckpointWriteError || cause instanceof AttemptConflictError) {
      throw cause
    }
    throw new CheckpointWriteError('Cannot persist durable transaction journal.', {
      scopeKey: resolved.stackId,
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
  readonly outputRepairKind?: JournalOutputRepairKind | undefined
  readonly repairMessage?: string | undefined
  readonly repairToken?: Partial<Pick<JournalStepRecord, 'scopeKey' | 'attemptId' | 'revision'>>
} {
  const extracted = extractRecoveredSubUnitServerId(claim.output)
  const restoredServerId = extracted.serverId ?? unit.serverId
  if (extracted.missingRequired && restoredServerId === undefined) {
    const repairMessage =
      'JD Edwards confirmed this item, but did not return its document number. Enter the confirmed number from JD Edwards to continue without resending.'
    return {
      hadInFlight: true,
      recoveredConfirmed: false,
      outputRepairKind: 'missing-server-id',
      repairMessage,
      repairToken: {
        scopeKey: claim.scopeKey,
        attemptId: claim.attemptId,
        revision: claim.revision,
      },
      unit: {
        ...unit,
        scopeKey: claim.scopeKey,
        attemptId: claim.attemptId,
        revision: claim.revision,
        outputRepairKind: 'missing-server-id',
        status: 'uncertain',
        message: repairMessage,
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
      outputRepairKind: undefined,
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
  readonly outputRepairKind?: JournalOutputRepairKind | undefined
  readonly repairMessage?: string | undefined
  readonly repairToken?: Partial<Pick<JournalStepRecord, 'scopeKey' | 'attemptId' | 'revision'>>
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

async function readActiveTransactionClaim(
  store: JournalStore,
  explicitScopeKey: string | undefined,
  v2Key: string,
): Promise<JournalRecord<unknown, unknown> | null> {
  const compat = await readCompatibleJournalRecord({
    store,
    v2Key,
    explicitScopeKey,
    isActive: (rec) => rec.status === 'confirmed' || isBlockingStatus(rec.status),
    subjectLabel: 'transaction claims',
  })
  if (compat.kind === 'absent') {
    return null
  }
  if (compat.kind === 'ambiguous') {
    return compat.record
  }
  return compat.value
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
  readonly outputRepairKind?: JournalOutputRepairKind | undefined
  readonly repairMessage?: string | undefined
  readonly repairToken?: Partial<Pick<JournalStepRecord, 'scopeKey' | 'attemptId' | 'revision'>>
}> {
  let hadInFlight = false
  let recoveredConfirmed = false
  let outputRepairKind: JournalOutputRepairKind | undefined
  let repairMessage: string | undefined
  let repairToken:
    | Partial<Pick<JournalStepRecord, 'scopeKey' | 'attemptId' | 'revision'>>
    | undefined
  const recoveredUnits: JournalSubUnitRecord[] = []
  const runScope = journalRunEffectScope(run)
  for (const unit of subUnits) {
    const claim = await readActiveTransactionClaim(
      store,
      unit.scopeKey,
      transactionSubUnitScopeKey(runScope, run.runId, stepId, unit.unitKey),
    )
    const next = recoverSingleSubUnitFromClaim(unit, claim, now, receiptsToRelease)
    hadInFlight = hadInFlight || next.hadInFlight
    recoveredConfirmed = recoveredConfirmed || next.recoveredConfirmed
    if (next.outputRepairKind !== undefined && outputRepairKind === undefined) {
      outputRepairKind = next.outputRepairKind
      repairMessage = next.repairMessage
      repairToken = next.repairToken
    }
    recoveredUnits.push(next.unit)
  }
  return {
    subUnits: recoveredUnits,
    hadInFlight,
    recoveredConfirmed,
    ...(outputRepairKind !== undefined ? { outputRepairKind } : {}),
    ...(repairMessage !== undefined ? { repairMessage } : {}),
    ...(repairToken !== undefined ? { repairToken } : {}),
  }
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
  const runScope = journalRunEffectScope(run)

  for (const ref of run.blobRefs) {
    if (ref.stepId !== step.stepId || ref.uploaded) {
      updatedRefs.push(ref)
      continue
    }
    const claim = await readActiveTransactionClaim(
      store,
      ref.scopeKey,
      transactionBlobScopeKey(runScope, run.runId, step.stepId, ref.blobId),
    )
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
  const runScope = journalRunEffectScope(run)
  if (step.kind === 'orchestration') {
    return transactionStepScopeKey(runScope, run.runId, step.stepId)
  }
  if (step.kind === 'printLabel') {
    return transactionPrintScopeKey(runScope, run.runId, step.stepId)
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
  readonly outputRepairKind?: JournalOutputRepairKind | undefined
  readonly missingOutputMessage?: string | undefined
  readonly tokenPatch: Partial<Pick<JournalStepRecord, 'scopeKey' | 'attemptId' | 'revision'>>
}> {
  const v2Key = stepClaimScopeKey(run, step)
  if (v2Key === undefined) {
    return { hadInFlight: false, tokenPatch: {} }
  }
  const claim = await readActiveTransactionClaim(store, step.scopeKey, v2Key)
  if (claim !== null && claim.status === 'confirmed' && step.status !== 'confirmed') {
    const existingOutput = run.stepOutputs[step.stepId]
    const extracted = extractRecoveredDirectStepOutput(step, claim.output)
    if (!extracted.found && existingOutput === undefined) {
      // Do NOT release the confirmed receipt or advance dependent steps when required step output is absent.
      return {
        hadInFlight: true,
        outputRepairKind: 'missing-step-output',
        missingOutputMessage:
          'JD Edwards confirmed this step, but did not return the value needed by the next step. Enter the confirmed value from JD Edwards to continue without resending.',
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
    outputRepairKind: direct.outputRepairKind,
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
  readonly outputRepairKind?: JournalOutputRepairKind | undefined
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
    outputRepairKind,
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
      ...(outputRepairKind !== undefined ? { outputRepairKind } : {}),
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
  readonly outputRepairKind?: JournalOutputRepairKind | undefined
  readonly missingOutputMessage?: string | undefined
}): Promise<StepRecoveryOutcome> {
  const { run, step, store, now, receiptsToRelease, blobRefs } = options
  let hadInFlight = options.hadInFlight
  let recoveredConfirmed = options.recoveredConfirmed
  let tokenPatch = options.tokenPatch
  let outputRepairKind = options.outputRepairKind
  let missingOutputMessage = options.missingOutputMessage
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
    if (units.outputRepairKind !== undefined) {
      outputRepairKind = units.outputRepairKind
      missingOutputMessage = units.repairMessage ?? missingOutputMessage
      if (units.repairToken !== undefined) {
        tokenPatch = units.repairToken
      }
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
          outputRepairKind: undefined,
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
    outputRepairKind,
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
  scope: EffectScopeInput,
  env: StackRuntimeEnv,
): Promise<readonly JournalRunRecord[]> {
  return withJournalLock(scope, env, async () => {
    const existing = await readJournalRunsAsync(scope, env)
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
      await writeJournalRunsAsync(scope, recovered, env)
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
  const runScope = journalRunEffectScope(run)
  return withJournalLock(runScope, env, async () => {
    const existing = await readJournalRunsAsync(runScope, env, {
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
    await writeJournalRunsAsync(runScope, next, env)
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
        step.outputRepairKind !== undefined ||
        isJournalStepInFlight(step) ||
        step.subUnits?.some(
          (u) =>
            u.status === 'uncertain' ||
            u.outputRepairKind !== undefined ||
            isJournalStepInFlight(u),
        ) === true,
    ) ||
    run.blobRefs.some(
      (ref) =>
        !ref.uploaded &&
        (ref.status === 'uncertain' ||
          (ref.status === 'pending' && typeof ref.attemptId === 'string' && ref.attemptId !== '')),
    )
  )
}
