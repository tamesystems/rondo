import {
  CheckpointWriteError,
  type JournalRecord,
  type JournalStepStatus,
  type JournalStore,
} from '@tamesystems/durable-effects'
import { createFSM } from 'xstate/fsm'
import { releaseBlobOwnerBestEffort, resolveBlobStore } from './blob-store.ts'
import type { StackRuntimeEnv } from './bulk-recovery.ts'
import type { TransactionExecutionEnvelope } from './execution-envelope.ts'
import {
  createStackMutationJournalStore,
  createUniqueToken,
} from './mutation-checkpoint-journal.ts'
import * as PR from './project-run.ts'
import { cleanupTerminalRunRecordsAsync, loadScopeProjectedRunsAsync } from './run-plan.ts'
import {
  effectScopeKey,
  effectScopePrefix,
  resolveEffectScope,
  type EffectScopeInput,
} from './scope-key.ts'
export type { JournalStepStatus }
const JOURNAL_LOCK_PREFIX = 'e1-stacks.mutation-journal-lock.'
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
const journalQueues = new Map<string, Promise<unknown>>()
async function withJournalLock<T>(scope: S, env: StackRuntimeEnv, fn: () => Promise<T>) {
  const resolved = resolveEffectScope(scope)
  const lockKey =
    resolved.stackId !== ''
      ? `${JOURNAL_LOCK_PREFIX}${effectScopePrefix('tx-run', resolved)}`
      : JOURNAL_LOCK_PREFIX
  const runUnderWebLock = () => env.locks()?.request(lockKey, { ifAvailable: false }, fn) ?? fn()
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
type PArgs = [JournalRunRecord, JournalStepRecord, JournalStore, number]
const pick = <T extends object, K extends keyof T>(o: T, ...ks: K[]) =>
  Object.fromEntries(ks.flatMap((k) => (o[k] !== undefined ? [[k, o[k]]] : []))) as Pick<T, K>
const qm = (c: JournalRecord) =>
  c.status === 'quarantined' ? (c.quarantineReason ?? c.message) : c.message
function unitIn(u: JournalSubUnitRecord, c: JournalRecord | null, s: string, k: string, n: number) {
  const target: PR.RunClaimTarget = { kind: 'unit', stepId: s, unitKey: u.unitKey }
  const fl = isJournalStepInFlight(u)
  const { attemptId = '', revision = '', message, status: st, attempts, serverId } = u
  const [scopeKey, updatedAtMs] = [u.scopeKey ?? (fl ? k : ''), fl ? n : u.updatedAt]
  const rec = { target, scopeKey, attemptId, revision, status: st, attempts, message, updatedAtMs }
  const fb: PR.RunClaimInput[] = st === 'pending' && !fl ? [] : [{ ...rec, output: { serverId } }]
  return c ? [{ ...c, target, attempts: attempts || 1, message: qm(c), updatedAtMs: n }] : fb
}
function blobIn(r: JournalBlobRef, c: JournalRecord | null, now: number): PR.RunClaimInput[] {
  const { stepId, attachmentIndex, blobId, uploaded, attemptId = '', revision = '', message } = r
  const target: PR.RunClaimTarget = { kind: 'blob', stepId, attachmentIndex, blobId }
  const status = uploaded ? ('confirmed' as const) : (r.status ?? 'pending')
  const rec = { target, scopeKey: r.scopeKey ?? '', attemptId, revision, status, message }
  const fb = status === 'pending' && !r.attemptId ? [] : [{ ...rec, updatedAtMs: now }]
  return c ? [{ ...c, target, message: qm(c), updatedAtMs: now }] : fb
}
function directIn(s: JournalStepRecord, c: JournalRecord | null, k: string, now: number) {
  const kind = s.kind === 'printLabel' ? ('print' as const) : ('step' as const)
  const target: PR.RunClaimTarget = { kind, stepId: s.stepId }
  if (c !== null) {
    return [{ ...c, target, attempts: s.attempts || 1, message: qm(c), updatedAtMs: now }]
  }
  const { attemptId = '', revision = '', message, status, attempts } = s
  if (!isJournalStepInFlight(s) && status !== 'uncertain') {
    return []
  }
  const scopeKey = s.scopeKey ?? (attemptId ? k : '')
  return [{ target, scopeKey, attemptId, revision, status, attempts, message, updatedAtMs: now }]
}
type RArgs = [JournalRunRecord, JournalStepRecord, readonly JournalBlobRef[], JournalStore, number]
type OArgs = [
  JournalRunRecord,
  JournalStepRecord,
  readonly PR.RunClaimInput[],
  JournalRecord | null,
]
async function readStepClaims(...[run, step, refs, store, now]: RArgs) {
  const [sc, id, { stepId: sid, subUnits: us }] = [journalRunEffectScope(run), run.runId, step]
  const k = stepClaimScopeKey(run, step)
  let keys: readonly string[] = k !== undefined ? [k] : []
  if (us !== undefined) {
    keys = us.map((u) => transactionSubUnitScopeKey(sc, id, sid, u.unitKey))
  } else if (refs.length > 0) {
    keys = refs.map((r) => transactionBlobScopeKey(sc, id, sid, r.attachmentIndex, r.blobId))
  }
  const live = await Promise.all(keys.map((key) => store.read(key)))
  if (us !== undefined) {
    return { live, cl: us.flatMap((u, i) => unitIn(u, live[i] ?? null, sid, keys[i] ?? '', now)) }
  }
  if (refs.length > 0) {
    return { live, cl: refs.flatMap((r, i) => blobIn(r, live[i] ?? null, now)) }
  }
  return { live, cl: k !== undefined ? directIn(step, live[0] ?? null, k, now) : [] }
}
function projectionOpts(...[run, s, cl, c0]: OArgs): PR.ProjectRunOptions {
  const { stepId, subUnits, message, updatedAt } = s
  const u = subUnits?.map((x) => pick(x, 'unitKey', 'resolvedInputs', 'mappedPayload', 'tempId'))
  const ex = Object.hasOwn(run.stepOutputs, stepId) ? run.stepOutputs[stepId] : undefined
  let outputRepairs: PR.ProjectRunOptions['outputRepairs']
  if (s.kind === 'orchestration' && c0?.status === 'confirmed' && ex !== undefined) {
    const [expectedAttemptId, expectedRevision] = [c0.attemptId, c0.revision]
    const kind = 'missing-step-output' as const
    outputRepairs = [{ kind, stepId, expectedAttemptId, expectedRevision, repairedOutput: ex }]
  }
  const local = { status: 'rejected' as const, message, updatedAtMs: updatedAt }
  const localSteps = cl.length === 0 && s.status === 'rejected' ? { [stepId]: local } : undefined
  const unitManifests = u ? { [stepId]: u } : undefined
  return { mode: 'reload', unitManifests, outputRepairs, localSteps }
}
async function recoverProjectedStep(...[run, step, store, now]: PArgs) {
  const refs =
    step.kind === 'mediaUpload' ? run.blobRefs.filter((r) => r.stepId === step.stepId) : []
  const { live, cl } = await readStepClaims(run, step, refs, store, now)
  const ps = { ...step, requiresStepOutput: false, requiresServerId: false, dependsOnStepIds: [] }
  const b = refs.map((r) => pick(r, 'stepId', 'attachmentIndex', 'blobId', 'fileName', 'mimeType'))
  const opts = projectionOpts(run, step, cl, live[0] ?? null)
  const p = PR.projectRun({ ...run, initialStatus: 'running', steps: [ps], blobRefs: b }, cl, opts)
  const [next, pb, rv] = [p.steps[0] ?? step, p.blobRefs, p.stepOutputs[step.stepId]]
  const ok =
    next.subUnits?.map((x) => x.status === 'confirmed') ??
    (pb.length > 0 ? pb.map((x) => x.uploaded) : [next.status === 'confirmed'])
  const done = step.subUnits?.map((x) => x.status === 'confirmed') ?? refs.map((x) => x.uploaded)
  const recoveredConfirmed = live.some((c, i) => c?.status === 'confirmed' && ok[i] && !done[i])
  const blobRefs = run.blobRefs.map((r) => pb[refs.indexOf(r)] ?? r)
  const out = rv !== undefined ? { hasRecoveredOutput: true as const, recoveredOutput: rv } : {}
  const kept = pick(step, 'inputsSummary', 'preparedInputs', 'preparedPayload')
  const s = { ...kept, ...next, attempts: Math.max(step.attempts, next.attempts), updatedAt: now }
  return { hadInFlight: next.status === 'uncertain', recoveredConfirmed, blobRefs, ...out, step: s }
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
function advanceConfirmedStepIndex(startIndex: number, steps: readonly JournalStepRecord[]) {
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
type SArgs = [JournalRunRecord, JournalStore, number]
async function recoverSingleRunAsync(...[run, store, now]: SArgs) {
  if (run.status !== 'running' && run.status !== 'paused_unconfirmed') {
    return run
  }
  let hadInFlight = false
  let recoveredConfirmed = false
  let currentBlobRefs = run.blobRefs
  let nextStepOutputs: Record<string, unknown> = { ...run.stepOutputs }
  const recoveredSteps: JournalStepRecord[] = []
  for (const step of run.steps) {
    if (step.status === 'confirmed') {
      recoveredSteps.push(step)
      continue
    }
    const curRun = { ...run, blobRefs: currentBlobRefs, stepOutputs: nextStepOutputs }
    const recovered = await recoverProjectedStep(curRun, step, store, now)
    currentBlobRefs = recovered.blobRefs
    hadInFlight = hadInFlight || recovered.hadInFlight
    recoveredConfirmed = recoveredConfirmed || recovered.recoveredConfirmed
    if (recovered.hasRecoveredOutput === true) {
      nextStepOutputs = { ...nextStepOutputs, [step.stepId]: recovered.recoveredOutput }
    }
    recoveredSteps.push(recovered.step)
  }
  const nextStepIndex = advanceConfirmedStepIndex(run.currentStepIndex, recoveredSteps)
  const nextStatus = resolveRecoveredRunStatus(
    hadInFlight,
    nextStepIndex,
    recoveredSteps.length,
    recoveredConfirmed,
  )
  const currentStepIndex = nextStatus === 'completed' ? recoveredSteps.length : nextStepIndex
  const head = { ...run, revision: createUniqueToken('txrev'), status: nextStatus }
  const tail = { currentStepIndex, steps: recoveredSteps, stepOutputs: nextStepOutputs }
  return { ...head, ...tail, blobRefs: currentBlobRefs, updatedAt: now }
}
export async function recoverInterruptedRunsAsync(scope: S, env: StackRuntimeEnv) {
  return withJournalLock(scope, env, async () => {
    const existing = await readJournalRunsAsync(scope, env)
    if (existing.length === 0) {
      return []
    }
    const store = createStackMutationJournalStore(env)
    const now = env.now()
    const blobStore = resolveBlobStore(env)
    const active: JournalRunRecord[] = []
    for (const run of existing) {
      const next = await recoverSingleRunAsync(run, store, now)
      if (next.status === 'completed' || next.status === 'discarded') {
        await cleanupTerminalRunRecordsAsync(scope, next.runId, store, env)
      } else {
        active.push(next)
      }
      for (const ref of next.blobRefs) {
        if (ref.uploaded || next.status === 'completed' || next.status === 'discarded') {
          await releaseBlobOwnerBestEffort(blobStore, ref.blobId, {
            runId: next.runId,
            stepId: ref.stepId,
            attachmentIndex: ref.attachmentIndex,
          })
        }
      }
    }
    return active
  })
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
