import { CheckpointWriteError, type JournalStepStatus } from '@tamesystems/durable-effects'
import { createFSM } from 'xstate/fsm'
import type { StackRuntimeEnv } from './bulk-recovery.ts'
import type { TransactionExecutionEnvelope } from './execution-envelope.ts'
import { createStackMutationJournalStore } from './mutation-checkpoint-journal.ts'
import * as PR from './project-run.ts'
import { loadScopeProjectedRunsAsync } from './run-plan.ts'
import { effectScopeKey, resolveEffectScope, type EffectScopeInput } from './scope-key.ts'
export type { JournalStepStatus }
type S = EffectScopeInput
export function transactionRunScopeKey(scope: EffectScopeInput, runId: string): string {
  return effectScopeKey('tx-run', scope, runId)
}
export function transactionStepScopeKey(scope: S, runId: string, stepId: string): string {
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
  attachmentIndex: number,
  blobId: string,
): string {
  return effectScopeKey('tx-blob', scope, runId, stepId, String(attachmentIndex), blobId)
}
export function transactionPrintScopeKey(scope: S, runId: string, stepId: string): string {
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
  constructor(message: string, options: { readonly scopeKey: string; readonly cause?: unknown }) {
    super(message, { scopeKey: options.scopeKey, cause: options.cause })
    this.name = 'JournalCorruptionError'
  }
}
export type JournalReadResult =
  | { readonly status: 'ok'; readonly runs: readonly JournalRunRecord[] }
  | { readonly status: 'corrupt'; readonly message: string }
export type JournalRunStatus =
  | 'queued'
  | 'running'
  | 'paused_failed'
  | 'paused_unconfirmed'
  | 'completed'
  | 'discarded'
export interface JournalBlobRef {
  readonly stepId: string
  readonly attachmentIndex: number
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
export interface JournalSubUnitRecord {
  readonly unitKey: string
  readonly status: JournalStepStatus
  readonly attempts: number
  readonly scopeKey?: string | undefined
  readonly attemptId?: string | undefined
  readonly revision?: string | undefined
  readonly quarantined?: true | undefined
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
  readonly quarantined?: true | undefined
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
  readonly revision?: string | undefined
  readonly specId: string
  readonly branchPlant?: string | undefined
  readonly executionEnvelope?: TransactionExecutionEnvelope | undefined
  readonly transactionId: string
  readonly label: string
  readonly status: JournalRunStatus
  readonly currentStepIndex: number
  readonly steps: readonly JournalStepRecord[]
  readonly stepOutputs: Readonly<Record<string, unknown>>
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
export function isJournalStepInFlight(
  step: Pick<JournalStepRecord, 'status' | 'attemptId'>,
): boolean {
  return step.status === 'pending' && typeof step.attemptId === 'string' && step.attemptId !== ''
}
export function stepRequiresOutputRepair(step: JournalStepRecord | undefined): boolean {
  if (step === undefined) {
    return false
  }
  return (
    step.outputRepairKind !== undefined ||
    step.subUnits?.some((unit) => unit.outputRepairKind !== undefined) === true
  )
}
export function findOutputRepairSubUnit(
  step: JournalStepRecord | undefined,
): JournalSubUnitRecord | undefined {
  return step?.subUnits?.find((unit) => unit.outputRepairKind !== undefined)
}
export async function inspectJournalRunsAsync(
  scope: EffectScopeInput,
  env: StackRuntimeEnv,
): Promise<JournalReadResult> {
  const res = await loadScopeProjectedRunsAsync(scope, createStackMutationJournalStore(env), 'live')
  return res.status === 'corrupt' ? res : { status: 'ok', runs: res.runs }
}
export async function readJournalRunsAsync(
  scope: EffectScopeInput,
  env: StackRuntimeEnv,
): Promise<readonly JournalRunRecord[]> {
  const inspected = await inspectJournalRunsAsync(scope, env)
  if (inspected.status === 'corrupt') {
    throw new JournalCorruptionError(inspected.message, {
      scopeKey: resolveEffectScope(scope).stackId,
    })
  }
  return inspected.runs
}
export const buildForEachStepOutput = PR.buildForEachProjectedOutput
export function captureTransactionStepOutput(reply: unknown, extracted: unknown): unknown {
  return PR.captureProjectedStepOutput(reply, extracted)
}
export async function recoverInterruptedRunsAsync(scope: S, env: StackRuntimeEnv) {
  const { recoverProjectedRunsAsync } = await import('./run-store.ts')
  return recoverProjectedRunsAsync(scope, env)
}
export async function recoverInterruptedRunsForSpecAsync(
  scope: S,
  env: StackRuntimeEnv,
  spec?: import('./spec.ts').StackSpec,
) {
  const { recoverProjectedRunsForSpecAsync } = await import('./run-store.ts')
  return recoverProjectedRunsForSpecAsync(scope, env, spec)
}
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
  return { ...run, ...runPatch, steps, updatedAt: now }
}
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
