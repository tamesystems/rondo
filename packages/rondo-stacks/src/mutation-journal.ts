import { CheckpointWriteError } from '@tamesystems/durable-effects'
import { createFSM } from 'xstate/fsm'

import type { StackRuntimeEnv } from './bulk-recovery.ts'

// Durable Step Journal & XState v6 Transaction FSM (Phase 20 — Wave 2).
// Enforces JD Edwards' non-negotiable safety invariant across multi-step client Sagas and offline
// binary queues: every step checkpoints `dispatched` BEFORE hitting AIS/F00165, and any crash,
// reload, or uncertain reply halts in `paused_unconfirmed` — NEVER auto-replaying uncertain writes.

const JOURNAL_PREFIX = 'e1-stacks.mutation-journal.'
const MAX_JOURNAL_RUNS = 50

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

export interface JournalStepRecord {
  readonly stepId: string
  readonly label: string
  readonly kind: 'orchestration' | 'mediaUpload'
  readonly status: JournalStepStatus
  readonly attempts: number
  readonly message?: string | undefined
  readonly inputsSummary?: string | undefined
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

/** Reads all persisted journal runs for `specId`. */
export async function readJournalRunsAsync(
  specId: string,
  env: StackRuntimeEnv,
): Promise<readonly JournalRunRecord[]> {
  const storage = env.storage()
  if (storage === undefined || specId.trim() === '') {
    return []
  }
  const raw = await storage.getItem(journalStorageKey(specId))
  if (raw === null || raw.trim() === '') {
    return []
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      return []
    }
    return parsed.filter(isJournalRun).slice(0, MAX_JOURNAL_RUNS)
  } catch {
    return []
  }
}

/** Persists the active journal run list for `specId`, failing closed if storage is unavailable. */
export async function writeJournalRunsAsync(
  specId: string,
  runs: readonly JournalRunRecord[],
  env: StackRuntimeEnv,
): Promise<void> {
  if (specId.trim() === '') {
    return
  }
  const active = runs
    .filter((run) => run.status !== 'completed' && run.status !== 'discarded')
    .slice(0, MAX_JOURNAL_RUNS)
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

function recoverSingleRun(run: JournalRunRecord, now: number): JournalRunRecord {
  if (run.status !== 'running') {
    return run
  }
  let hadDispatched = false
  const recoveredSteps = run.steps.map((step) => {
    if (step.status !== 'dispatched') {
      return step
    }
    hadDispatched = true
    return {
      ...step,
      status: 'unconfirmed' as const,
      message:
        'Session closed or interrupted while this step was in flight. Verify in JD Edwards before retrying or continuing.',
      updatedAt: now,
    }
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
}

/** Upserts a single `JournalRunRecord` durably and returns the updated list. */
export async function upsertJournalRunAsync(
  run: JournalRunRecord,
  env: StackRuntimeEnv,
): Promise<readonly JournalRunRecord[]> {
  const existing = await readJournalRunsAsync(run.specId, env)
  const found = existing.some((entry) => entry.runId === run.runId)
  const next = found
    ? existing.map((entry) => (entry.runId === run.runId ? run : entry))
    : [...existing, run]
  await writeJournalRunsAsync(run.specId, next, env)
  return next.filter((entry) => entry.status !== 'completed' && entry.status !== 'discarded')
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

/** Checks whether a run has any step in `unconfirmed` status requiring operator reconciliation. */
export function hasUnconfirmedJournalStep(run: JournalRunRecord): boolean {
  return (
    run.status === 'paused_unconfirmed' || run.steps.some((step) => step.status === 'unconfirmed')
  )
}
