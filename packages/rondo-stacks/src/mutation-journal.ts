import {
  AttemptConflictError,
  CheckpointWriteError,
  isBlockingStatus,
  type JournalStepStatus,
} from '@tamesystems/durable-effects'
import { createFSM } from 'xstate/fsm'

import type { StackRuntimeEnv } from './bulk-recovery.ts'
import {
  createStackMutationJournalStore,
  createUniqueToken,
} from './mutation-checkpoint-journal.ts'

// Durable Step Journal & XState v6 Transaction FSM (Phase 20 — Wave 2 / R5.3).
// Converged onto `@tamesystems/durable-effects`: every mutating step and `forEach` sub-unit
// claims a durable `JournalRecord` BEFORE hitting AIS/F00165, run updates use revision-checked
// compare-and-swap under cross-tab Web Locks (eliminating last-writer-wins double-dispatch),
// and step statuses align directly with `JournalStepStatus` (`pending|confirmed|rejected|uncertain`).

export type { JournalStepStatus }

const JOURNAL_PREFIX = 'e1-stacks.mutation-journal.'
const JOURNAL_LOCK_PREFIX = 'e1-stacks.mutation-journal-lock.'
const JOURNAL_QUARANTINE_PREFIX = 'e1-stacks.mutation-journal.quarantine.'
const TX_STEP_SCOPE_PREFIX = 'e1-stacks.tx-step.'
const TX_UNIT_SCOPE_PREFIX = 'e1-stacks.tx-unit.'
const TX_BLOB_SCOPE_PREFIX = 'e1-stacks.tx-blob.'
const MAX_JOURNAL_RUNS = 50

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

/**
 * Inspects persisted journal runs for `specId` without swallowing corruption.
 * Upgrades legacy `v0.1.0` step statuses (`dispatched`/`succeeded`/`failed`/`unconfirmed`) on read.
 * Malformed JSON, non-array payloads, or invalid entries copy the raw blob to a quarantine key
 * and return `{ status: 'corrupt' }` so unconfirmed writes can never be silently erased.
 */
export async function inspectJournalRunsAsync(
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

/**
 * Fast synchronous check for synchronous storage adapters (`sessionStorage` / in-memory).
 * Returns `undefined` when storage is asynchronous (`Promise`-returning) so callers await async hydration.
 */
export function inspectJournalRunsSync(
  specId: string,
  env: StackRuntimeEnv,
): JournalReadResult | undefined {
  const storage = env.storage()
  if (storage === undefined || specId.trim() === '') {
    return { status: 'ok', runs: [] }
  }
  let raw: string | null | Promise<string | null>
  try {
    raw = storage.getItem(journalStorageKey(specId))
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
  if (raw !== null && typeof raw === 'object' && 'then' in raw) {
    raw.catch(() => undefined)
    return undefined
  }
  if (raw === null || raw.trim() === '') {
    return { status: 'ok', runs: [] }
  }
  const checked = parseJournalRaw(raw)
  if (!checked.ok) {
    const quarantineKey = `${JOURNAL_QUARANTINE_PREFIX}${specId}.${env.now()}`
    try {
      void storage.setItem(quarantineKey, raw)
    } catch {
      // Best-effort copy; original key stays preserved because writes fail closed.
    }
    return { status: 'corrupt', quarantineKey, message: checked.message }
  }
  return { status: 'ok', runs: checked.runs }
}

/** Reads all persisted journal runs for `specId`, throwing `JournalCorruptionError` on corruption. */
export async function readJournalRunsAsync(
  specId: string,
  env: StackRuntimeEnv,
): Promise<readonly JournalRunRecord[]> {
  const inspected = await inspectJournalRunsAsync(specId, env)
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
 * Persists the active journal run list for `specId`, failing closed if storage is unavailable
 * or if the existing stored blob is corrupt. Never evicts unsettled runs.
 */
export async function writeJournalRunsAsync(
  specId: string,
  runs: readonly JournalRunRecord[],
  env: StackRuntimeEnv,
): Promise<void> {
  if (specId.trim() === '') {
    return
  }
  const existing = await inspectJournalRunsAsync(specId, env)
  if (existing.status === 'corrupt') {
    throw new JournalCorruptionError(existing.message, {
      scopeKey: specId,
      quarantineKey: existing.quarantineKey,
    })
  }
  const active = boundActiveRunsPreservingUnsettled(runs)
  const storage = env.storage()
  if (storage === undefined) {
    if (active.length === 0) {
      return
    }
    throw new CheckpointWriteError(
      'Cannot persist durable transaction journal: storage is unavailable.',
      { scopeKey: specId },
    )
  }
  try {
    if (active.length === 0) {
      await storage.removeItem(journalStorageKey(specId))
      return
    }
    await storage.setItem(journalStorageKey(specId), JSON.stringify(active))
  } catch (cause: unknown) {
    throw new CheckpointWriteError('Cannot persist durable transaction journal.', {
      scopeKey: specId,
      cause,
    })
  }
}

async function recoverSubUnitsWithJournalStore(
  run: JournalRunRecord,
  stepId: string,
  subUnits: readonly JournalSubUnitRecord[],
  store: ReturnType<typeof createStackMutationJournalStore>,
  now: number,
): Promise<{ readonly subUnits: readonly JournalSubUnitRecord[]; readonly hadInFlight: boolean }> {
  let hadInFlight = false
  const recoveredUnits: JournalSubUnitRecord[] = []
  for (const unit of subUnits) {
    const scopeKey =
      unit.scopeKey ?? transactionSubUnitScopeKey(run.specId, run.runId, stepId, unit.unitKey)
    const blocking = await store.read(scopeKey)
    const hasBlocking = blocking !== null && isBlockingStatus(blocking.status)
    if (!hasBlocking && !isJournalStepInFlight(unit)) {
      recoveredUnits.push(unit)
      continue
    }
    hadInFlight = true
    recoveredUnits.push({
      ...unit,
      ...(hasBlocking
        ? {
            scopeKey: blocking.scopeKey,
            attemptId: blocking.attemptId,
            revision: blocking.revision,
          }
        : {}),
      status: 'uncertain',
      message:
        'Session closed or interrupted while this unit was in flight. Verify in JD Edwards before retrying or continuing.',
      updatedAt: now,
    })
  }
  return { subUnits: recoveredUnits, hadInFlight }
}

async function recoverStepWithJournalStore(
  run: JournalRunRecord,
  step: JournalStepRecord,
  env: StackRuntimeEnv,
  now: number,
): Promise<{ readonly step: JournalStepRecord; readonly hadInFlight: boolean }> {
  const store = createStackMutationJournalStore(env)
  let hadInFlight = isJournalStepInFlight(step)
  let tokenPatch: Partial<Pick<JournalStepRecord, 'scopeKey' | 'attemptId' | 'revision'>> = {}

  if (step.kind === 'orchestration') {
    const scopeKey = step.scopeKey ?? transactionStepScopeKey(run.specId, run.runId, step.stepId)
    const blocking = await store.read(scopeKey)
    if (blocking !== null && isBlockingStatus(blocking.status)) {
      hadInFlight = true
      tokenPatch = {
        scopeKey: blocking.scopeKey,
        attemptId: blocking.attemptId,
        revision: blocking.revision,
      }
    }
  }

  let subUnits = step.subUnits
  if (subUnits !== undefined) {
    const recoveredUnits = await recoverSubUnitsWithJournalStore(
      run,
      step.stepId,
      subUnits,
      store,
      now,
    )
    subUnits = recoveredUnits.subUnits
    if (recoveredUnits.hadInFlight) {
      hadInFlight = true
    }
  }

  if (!hadInFlight) {
    return { step, hadInFlight: false }
  }
  return {
    hadInFlight: true,
    step: {
      ...step,
      ...tokenPatch,
      ...(subUnits !== undefined ? { subUnits } : {}),
      status: 'uncertain',
      message:
        'Session closed or interrupted while this step was in flight. Verify in JD Edwards before retrying or continuing.',
      updatedAt: now,
    },
  }
}

async function recoverSingleRunAsync(
  run: JournalRunRecord,
  env: StackRuntimeEnv,
  now: number,
): Promise<JournalRunRecord> {
  if (run.status !== 'running') {
    return run
  }
  let hadInFlight = false
  const recoveredSteps: JournalStepRecord[] = []
  for (const step of run.steps) {
    const recovered = await recoverStepWithJournalStore(run, step, env, now)
    if (recovered.hadInFlight) {
      hadInFlight = true
    }
    recoveredSteps.push(recovered.step)
  }
  if (hadInFlight) {
    return {
      ...run,
      revision: createUniqueToken('txrev'),
      status: 'paused_unconfirmed',
      steps: recoveredSteps,
      updatedAt: now,
    }
  }
  // Interrupted between steps before claiming the next step: safe to pause for manual resume.
  return {
    ...run,
    revision: createUniqueToken('txrev'),
    status: 'paused_failed',
    updatedAt: now,
  }
}

/**
 * Recovers persisted journal runs after a reload or crash.
 * Any step or sub-unit that was claimed (`pending` with `attemptId` or blocking in `JournalStore`)
 * transitions to `uncertain` / `paused_unconfirmed` and NEVER auto-replays.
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
    const now = env.now()
    let mutated = false
    const recovered: JournalRunRecord[] = []
    for (const run of existing) {
      const next = await recoverSingleRunAsync(run, env, now)
      if (next !== run) {
        mutated = true
      }
      recovered.push(next)
    }
    if (mutated) {
      await writeJournalRunsAsync(specId, recovered, env)
    }
    return recovered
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
    const existing = await readJournalRunsAsync(run.specId, env)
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

/** Checks whether a run has any step or sub-unit in `uncertain` or in-flight `pending` status requiring reconciliation. */
export function hasUnconfirmedJournalStep(run: JournalRunRecord): boolean {
  return (
    run.status === 'paused_unconfirmed' ||
    run.steps.some(
      (step) =>
        step.status === 'uncertain' ||
        isJournalStepInFlight(step) ||
        step.subUnits?.some((u) => u.status === 'uncertain' || isJournalStepInFlight(u)) === true,
    )
  )
}
