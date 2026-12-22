import {
  AttemptConflictError,
  CheckpointWriteError,
  isBlockingStatus,
  type JournalDataEntry,
  type JournalReader,
  type JournalRecord,
  type JournalStepStatus,
  type JournalStore,
} from '@tamesystems/durable-effects'
import { createFSM } from 'xstate/fsm'
import { releaseBlobOwnerBestEffort, resolveBlobStore } from './blob-store.ts'
import type { StackRuntimeEnv } from './bulk-recovery.ts'
import {
  EXECUTION_ENVELOPE_SCHEMA_VERSION,
  isTransactionExecutionEnvelope,
  type TransactionExecutionEnvelope,
} from './execution-envelope.ts'
import {
  bestEffortReleaseTerminalRecord,
  createStackMutationJournalStore,
  createUniqueToken,
  deleteJournalIndexRecord,
  listJournalIndexRecords,
  putJournalIndexRecord,
} from './mutation-checkpoint-journal.ts'
import * as PR from './project-run.ts'
import {
  effectScopeKey,
  effectScopePrefix,
  matchEffectScopeKey,
  resolveEffectScope,
  type EffectScopeInput,
} from './scope-key.ts'
export type { JournalStepStatus }
const JOURNAL_LOCK_PREFIX = 'e1-stacks.mutation-journal-lock.'
const V2_TX_CLAIM_SPECS = [
  { kind: 'tx-step', arity: 2 },
  { kind: 'tx-unit', arity: 3 },
  { kind: 'tx-blob', arity: 4 },
  { kind: 'tx-print', arity: 2 },
] as const
const MAX_JOURNAL_RUNS = 50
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
function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
const ST: ReadonlySet<unknown> = new Set(['pending', 'confirmed', 'rejected', 'uncertain'])
const RUN_STRING_FIELDS: readonly string[] = ['runId', 'specId', 'transactionId', 'label', 'status']
const isR = isPlainRecord
const okSub = (r: unknown) => isR(r) && typeof r['unitKey'] === 'string' && ST.has(r['status'])
const okSubs = (v: unknown) => v === undefined || (Array.isArray(v) && v.every(okSub))
const okStep = (r: unknown): r is JournalStepRecord =>
  isR(r) && typeof r['stepId'] === 'string' && ST.has(r['status']) && okSubs(r['subUnits'])
const okRun = (r: Record<string, unknown>) =>
  r['schemaVersion'] === EXECUTION_ENVELOPE_SCHEMA_VERSION &&
  RUN_STRING_FIELDS.every((f) => typeof r[f] === 'string') &&
  typeof r['currentStepIndex'] === 'number' &&
  Array.isArray(r['steps']) &&
  r['steps'].every(okStep) &&
  (r['executionEnvelope'] === undefined || isTransactionExecutionEnvelope(r['executionEnvelope']))
const parseJournalRunRecord = (r: unknown) =>
  isPlainRecord(r) && okRun(r) ? (r as unknown as JournalRunRecord) : undefined
const cmpRun = (a: JournalRunRecord, b: JournalRunRecord) =>
  a.createdAt - b.createdAt || (a.runId < b.runId ? -1 : +(a.runId > b.runId))
const sortJournalRuns = (runs: readonly JournalRunRecord[]) => [...runs].sort(cmpRun)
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
  records: readonly JournalDataEntry<JournalRunRecord>[],
  runsById: Map<string, JournalRunRecord>,
): JournalReadResult | undefined {
  for (const rec of records) {
    const segments = matchEffectScopeKey(rec.key, 'tx-run', scope, 1)
    if (segments === undefined) {
      continue
    }
    if (rec.status === 'corrupt') {
      return {
        status: 'corrupt',
        message:
          rec.reason ||
          'Durable transaction journal contains a corrupt record. Verify in JD Edwards before continuing.',
      }
    }
    const run = parseJournalRunRecord(rec.value)
    if (run === undefined) {
      return {
        status: 'corrupt',
        message:
          'Durable transaction journal contains unrecognized or malformed entries. Preserved raw record for recovery and blocked new writes.',
      }
    }
    runsById.set(run.runId, run)
  }
  return undefined
}
async function listV2TxClaimsForScope(reader: JournalReader, scope: EffectScopeInput) {
  return Promise.all(
    V2_TX_CLAIM_SPECS.map(async ({ kind, arity }) => ({
      kind,
      arity,
      records: await reader.list(effectScopePrefix(kind, scope)),
    })),
  )
}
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
  let runEntries: readonly JournalDataEntry<JournalRunRecord>[]
  let v2Claims: Awaited<ReturnType<typeof listV2TxClaimsForScope>>
  try {
    ;[runEntries, v2Claims] = await Promise.all([
      listJournalIndexRecords<JournalRunRecord>(store, effectScopePrefix('tx-run', scope)),
      listV2TxClaimsForScope(store, scope),
    ])
  } catch (cause: unknown) {
    return {
      status: 'corrupt',
      message:
        cause instanceof Error
          ? `Cannot read durable transaction journal: ${cause.message}`
          : 'Cannot read durable transaction journal.',
    }
  }
  const runsById = new Map<string, JournalRunRecord>()
  const v2Corrupt = collectV2TxRunRecordsIntoMap(scope, runEntries, runsById)
  if (v2Corrupt !== undefined) {
    return v2Corrupt
  }
  const knownRunIds = new Set([...runsById.keys(), ...(options?.allowedRunIds ?? [])])
  const v2Orphan = findV2OrphanedBlockingClaims(scope, knownRunIds, v2Claims)
  if (v2Orphan !== undefined) {
    return { status: 'corrupt', message: v2Orphan }
  }
  return { status: 'ok', runs: sortJournalRuns(Array.from(runsById.values())) }
}
export async function readJournalRunsAsync(
  scope: EffectScopeInput,
  env: StackRuntimeEnv,
  options?: { readonly allowedRunIds?: ReadonlySet<string> | undefined },
): Promise<readonly JournalRunRecord[]> {
  const inspected = await inspectJournalRunsAsync(scope, env, options)
  if (inspected.status === 'corrupt') {
    throw new JournalCorruptionError(inspected.message, {
      scopeKey: resolveEffectScope(scope).stackId,
    })
  }
  return inspected.runs
}
const isUnsettledRun = (r: JournalRunRecord) =>
  r.status === 'running' || r.status === 'paused_unconfirmed' || hasUnconfirmedJournalStep(r)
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
): Promise<void> {
  const persisted = await listJournalIndexRecords<JournalRunRecord>(
    store,
    effectScopePrefix('tx-run', scope),
  )
  for (const rec of persisted) {
    const segments = matchEffectScopeKey(rec.key, 'tx-run', scope, 1)
    const runId = segments?.[0]
    if (runId !== undefined && !activeIds.has(runId)) {
      await deleteJournalIndexRecord({ store, scopeKey: rec.key, ifMatch: rec.revision })
    }
  }
}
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
    throw new JournalCorruptionError(existing.message, { scopeKey: resolved.stackId })
  }
  const active = boundActiveRunsPreservingUnsettled(runs)
  const store = createStackMutationJournalStore(env)
  try {
    const activeIds = new Set(active.map((run) => run.runId))
    for (const run of active) {
      await putJournalIndexRecord({
        store,
        scopeKey: transactionRunScopeKey(scope, run.runId),
        payload: run,
      })
    }
    await cleanupObsoleteJournalRuns(scope, store, activeIds)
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
export const buildForEachStepOutput = PR.buildForEachProjectedOutput
export function captureTransactionStepOutput(reply: unknown, extracted: unknown): unknown {
  return PR.captureProjectedStepOutput(reply, extracted)
}
type PArgs = [JournalRunRecord, JournalStepRecord, JournalStore, number, ReceiptToken[]]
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
async function recoverProjectedStep(...[run, step, store, now, rel]: PArgs) {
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
  let recoveredConfirmed = false
  live.forEach((c, i) => {
    if (c?.status === 'confirmed' && ok[i]) {
      rel.push(c)
      recoveredConfirmed ||= !done[i]
    }
  })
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
type SArgs = [JournalRunRecord, JournalStore, number, ReceiptToken[]]
async function recoverSingleRunAsync(...[run, store, now, receiptsToRelease]: SArgs) {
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
    const recovered = await recoverProjectedStep(curRun, step, store, now, receiptsToRelease)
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
    const blobStore = resolveBlobStore(env)
    for (const run of recovered) {
      for (const ref of run.blobRefs) {
        if (ref.uploaded || run.status === 'completed' || run.status === 'discarded') {
          await releaseBlobOwnerBestEffort(blobStore, ref.blobId, {
            runId: run.runId,
            stepId: ref.stepId,
            attachmentIndex: ref.attachmentIndex,
          })
        }
      }
    }
    return boundActiveRunsPreservingUnsettled(recovered)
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
