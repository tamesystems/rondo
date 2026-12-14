import { CheckpointWriteError } from '@tamesystems/durable-effects'
import { createFSM } from 'xstate/fsm'

import type { StackRuntimeEnv } from './bulk-recovery.ts'

// Durable Step Journal & XState v6 Transaction FSM (Phase 20 — Wave 2).
// Enforces JD Edwards' non-negotiable safety invariant across multi-step client Sagas and offline
// binary queues: every step checkpoints `dispatched` BEFORE hitting AIS/F00165, and any crash,
// reload, or uncertain reply halts in `paused_unconfirmed` — NEVER auto-replaying uncertain writes.

const JOURNAL_PREFIX = 'e1-stacks.mutation-journal.'
const JOURNAL_QUARANTINE_PREFIX = 'e1-stacks.mutation-journal.quarantine.'
const MAX_JOURNAL_RUNS = 50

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

async function withJournalMutex<T>(specId: string, fn: () => Promise<T>): Promise<T> {
  const prev = journalQueues.get(specId) ?? Promise.resolve()
  const run = prev.then(fn, fn)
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

export type JournalStepStatus =
  | 'pending'
  | 'dispatched'
  | 'succeeded'
  | 'failed'
  | 'unconfirmed'
  | 'skipped'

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
  readonly message?: string | undefined
  readonly inputsSummary?: string | undefined
  readonly preparedInputs?: Readonly<Record<string, unknown>> | undefined
  readonly preparedPayload?: unknown
  readonly subUnits?: readonly JournalSubUnitRecord[] | undefined
  readonly updatedAt: number
}

export interface JournalRunRecord {
  readonly runId: string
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

function journalStorageKey(specId: string): string {
  return `${JOURNAL_PREFIX}${specId}`
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isJournalRun(raw: unknown): raw is JournalRunRecord {
  if (!isPlainRecord(raw)) {
    return false
  }
  return (
    typeof raw['runId'] === 'string' &&
    typeof raw['specId'] === 'string' &&
    typeof raw['transactionId'] === 'string' &&
    typeof raw['label'] === 'string' &&
    typeof raw['status'] === 'string' &&
    typeof raw['currentStepIndex'] === 'number' &&
    Array.isArray(raw['steps'])
  )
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
    if (!Array.isArray(parsed) || !parsed.every(isJournalRun)) {
      return {
        ok: false,
        message:
          'Durable transaction journal contains unrecognized or malformed entries. Preserved raw record for recovery and blocked new writes.',
      }
    }
    return { ok: true, runs: parsed }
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

function recoverSingleStep(
  step: JournalStepRecord,
  now: number,
): { readonly step: JournalStepRecord; readonly hadDispatched: boolean } {
  let hadDispatched = step.status === 'dispatched'
  let subUnits = step.subUnits
  if (subUnits !== undefined) {
    subUnits = subUnits.map((unit) => {
      if (unit.status !== 'dispatched') {
        return unit
      }
      hadDispatched = true
      return {
        ...unit,
        status: 'unconfirmed' as const,
        message:
          'Session closed or interrupted while this unit was in flight. Verify in JD Edwards before retrying or continuing.',
        updatedAt: now,
      }
    })
  }
  if (!hadDispatched) {
    return { step, hadDispatched: false }
  }
  return {
    hadDispatched: true,
    step: {
      ...step,
      ...(subUnits !== undefined ? { subUnits } : {}),
      status: 'unconfirmed' as const,
      message:
        'Session closed or interrupted while this step was in flight. Verify in JD Edwards before retrying or continuing.',
      updatedAt: now,
    },
  }
}

function recoverSingleRun(run: JournalRunRecord, now: number): JournalRunRecord {
  if (run.status !== 'running') {
    return run
  }
  let hadDispatched = false
  const recoveredSteps = run.steps.map((step) => {
    const recovered = recoverSingleStep(step, now)
    if (recovered.hadDispatched) {
      hadDispatched = true
    }
    return recovered.step
  })
  if (hadDispatched) {
    return {
      ...run,
      status: 'paused_unconfirmed',
      steps: recoveredSteps,
      updatedAt: now,
    }
  }
  // Interrupted between steps before dispatching the next step: safe to pause for manual resume.
  return {
    ...run,
    status: 'paused_failed',
    updatedAt: now,
  }
}

/**
 * Recovers persisted journal runs after a reload or crash.
 * Any step that was `dispatched` transitions to `paused_unconfirmed` and NEVER auto-replays.
 */
export async function recoverInterruptedRunsAsync(
  specId: string,
  env: StackRuntimeEnv,
): Promise<readonly JournalRunRecord[]> {
  return withJournalMutex(specId, async () => {
    const existing = await readJournalRunsAsync(specId, env)
    if (existing.length === 0) {
      return []
    }
    const now = env.now()
    let mutated = false
    const recovered = existing.map((run) => {
      const next = recoverSingleRun(run, now)
      if (next !== run) {
        mutated = true
      }
      return next
    })
    if (mutated) {
      await writeJournalRunsAsync(specId, recovered, env)
    }
    return recovered
  })
}

/** Upserts a single `JournalRunRecord` durably and returns the updated list. */
export async function upsertJournalRunAsync(
  run: JournalRunRecord,
  env: StackRuntimeEnv,
): Promise<readonly JournalRunRecord[]> {
  return withJournalMutex(run.specId, async () => {
    const existing = await readJournalRunsAsync(run.specId, env)
    const found = existing.some((entry) => entry.runId === run.runId)
    const next = found
      ? existing.map((entry) => (entry.runId === run.runId ? run : entry))
      : [...existing, run]
    await writeJournalRunsAsync(run.specId, next, env)
    return boundActiveRunsPreservingUnsettled(next)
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

/** Checks whether a run has any step or sub-unit in `unconfirmed` status requiring reconciliation. */
export function hasUnconfirmedJournalStep(run: JournalRunRecord): boolean {
  return (
    run.status === 'paused_unconfirmed' ||
    run.steps.some(
      (step) =>
        step.status === 'unconfirmed' ||
        step.subUnits?.some((u) => u.status === 'unconfirmed' || u.status === 'dispatched') ===
          true,
    )
  )
}
