import * as DE from '@tamesystems/durable-effects'
import { releaseBlobOwnerBestEffort, resolveBlobStore, type StackBlobStore } from './blob-store.ts'
import type { StackRuntimeEnv as Env } from './bulk-recovery.ts'
import { computeCanonicalDigest } from './effect-commitment.ts'
import type * as Spec from './spec.ts'
import {
  createStackMutationJournalStore as storeOf,
  getJournalIndexRecord as getIdx,
} from './mutation-checkpoint-journal.ts'
import * as MJ from './mutation-journal.ts'
import type {
  LocalStepRecord as Loc,
  ProjectedOutputRepair as Rep,
  ProjectedRun,
} from './project-run.ts'
import * as RP from './run-plan.ts'
import * as SK from './scope-key.ts'
// Single-authority durable plan/claim transaction store facade over `run-plan.ts` & `projectRun`.
type S = SK.EffectScopeInput
type St = DE.JournalStore
type Plan = RP.PersistedRunPlan
type PlanStep = Plan['steps'][number]
type Units = readonly RP.RunPlanUnitManifestItem[]
type Runs = readonly ProjectedRun[]
type BlobTarget = Pick<RP.PlanBlobRef, 'blobId' | 'stepId' | 'attachmentIndex'>
type CK = 'tx-step' | 'tx-unit' | 'tx-blob' | 'tx-print'
type RunFn = (cur: ProjectedRunEntry, st: St) => Promise<void>
export type RunProjectionMode = 'reload' | 'live'
export type ProjectedRunEntry = { readonly plan: Plan; readonly run: ProjectedRun }
export type ProjectedRunSnapshot = ProjectedRunEntry & { readonly activeRuns: Runs }
export type ScopeProjectedRuns = {
  readonly runs: Runs
  readonly plans: Readonly<Record<string, Plan>>
  readonly orphans: readonly RP.OrphanRunClaim[]
}
export type TerminalRunResult = {
  readonly plan: Plan | undefined
  readonly run: ProjectedRun
  readonly activeRuns: Runs
  readonly cleanup: RP.CleanupTerminalRunResult
  readonly alreadyFinalized?: true | undefined
}
export { assertRunHeadRunningAsync, readRunHeadAsync, transitionRunHeadAsync } from './run-plan.ts'
export type { CorruptTxRunEntry, OrphanRunClaim, RunHeadRecord, RunHeadState } from './run-plan.ts'

export const inspectCorruptTxRunRecordsAsync = (scope: S, env: Env) =>
  RP.inspectCorruptTxRunEntriesAsync(scope, storeOf(env))

export const discardCorruptTxRunRecordAsync = (options: {
  readonly scope: S
  readonly scopeKey: string
  readonly expectedRevision: string
  readonly env: Env
}) =>
  RP.discardCorruptTxRunEntryAsync({
    scope: options.scope,
    scopeKey: options.scopeKey,
    expectedRevision: options.expectedRevision,
    store: storeOf(options.env),
  })
export interface RecordOutputRepairOptions {
  readonly scope: S
  readonly runId: string
  readonly kind: MJ.JournalOutputRepairKind
  readonly stepId: string
  readonly unitKey?: string | undefined
  readonly token: DE.AttemptToken
  readonly repairedServerId?: string | undefined
  readonly repairedOutput?: unknown
  readonly env: Env
}
export interface AttestOrphanRunClaimOptions extends RP.OrphanClaimAttestation {
  readonly scope: S
  readonly runId: string
  readonly env: Env
}
const ARITY: Record<CK, number> = { 'tx-step': 2, 'tx-unit': 3, 'tx-blob': 4, 'tx-print': 2 }
const AR = Object.entries(ARITY) as [CK, number][]
const trim = (v?: string) => (v ?? '').trim()
const isActive = (r: ProjectedRun) => r.status !== 'completed' && r.status !== 'discarded'
const activeOf = (runs: readonly ProjectedRun[]) => runs.filter(isActive)
const corrupt = (m: string, scopeKey: string) => new MJ.JournalCorruptionError(m, { scopeKey })
const conflict = (m: string, scopeKey: string, extra?: Partial<DE.AttemptConflictErrorOptions>) =>
  new DE.AttemptConflictError(m, { scopeKey, ...extra })
const recMeta = (r: DE.JournalRecord | null, expected: string | undefined) => ({
  existingAttemptId: r?.attemptId,
  existingStatus: r?.status,
  ...(expected !== undefined ? { expectedRevision: expected } : {}),
  actualRevision: r?.revision,
})
export function runPlanEffectScope(plan: Pick<Plan, 'specId' | 'branchPlant'>): S {
  const bp = trim(plan.branchPlant)
  return bp ? { stackId: plan.specId, branchPlant: bp } : plan.specId
}
async function loadScopeOrThrow(
  s: S,
  st: St,
  mode: RunProjectionMode,
): Promise<ScopeProjectedRuns> {
  const res = await RP.loadScopeProjectedRunsAsync(s, st, mode)
  if (res.status === 'corrupt') {
    throw corrupt(res.message, SK.resolveEffectScope(s).stackId)
  }
  return { runs: res.runs, plans: res.plans, orphans: res.orphans }
}
async function requireLiveRun(s: S, id: string, st: St): Promise<ProjectedRunEntry> {
  const res = await RP.loadSingleProjectedRunAsync(s, id, st, 'live')
  if (res.status === 'corrupt') {
    throw corrupt(res.message, RP.runPlanScopeKey(s, id))
  }
  if (res.status === 'not_found') {
    throw conflict(`Transaction run "${id}" does not exist.`, RP.runPlanScopeKey(s, id))
  }
  return { plan: res.plan, run: res.run }
}
async function loadSnapshot(s: S, id: string, st: St): Promise<ProjectedRunSnapshot> {
  const loaded = await loadScopeOrThrow(s, st, 'live')
  const [plan, run] = [loaded.plans[id], loaded.runs.find((e) => e.runId === id)]
  if (!plan || !run) {
    throw corrupt(`Persisted run plan "${id}" could not be projected.`, RP.runPlanScopeKey(s, id))
  }
  return { plan, run, activeRuns: activeOf(loaded.runs) }
}
async function assertNoBlockingClaims(s: S, id: string, st: St): Promise<void> {
  const groups = await Promise.all(
    AR.map(async ([k, arity]) =>
      (await st.list(`${SK.effectScopeKey(k, s, id)}|`)).filter(
        (r) => SK.matchEffectScopeKey(r.scopeKey, k, s, arity)?.[0] === id,
      ),
    ),
  )
  const b = groups.flat().find((r) => DE.isBlockingStatus(r.status))
  if (b !== undefined) {
    const msg = `Cannot discard "${id}" while ${b.status} claim "${b.scopeKey}" is unresolved.`
    throw conflict(msg, b.scopeKey, recMeta(b, undefined))
  }
}
async function releaseBlobs(bs: StackBlobStore, runId: string, refs: readonly BlobTarget[]) {
  for (const { blobId, stepId, attachmentIndex } of refs) {
    await releaseBlobOwnerBestEffort(bs, blobId, { runId, stepId, attachmentIndex })
  }
}
function buildUnitRepair(step: PlanStep, base: Rep, o: RecordOutputRepairOptions) {
  const [unitKey, repairedServerId] = [trim(o.unitKey), trim(o.repairedServerId)]
  if (step.kind !== 'forEach' || !unitKey || !repairedServerId) {
    const msg = `Repair for "${o.stepId}" requires a forEach unit and serverId.`
    throw conflict(msg, o.token.scopeKey)
  }
  const key = MJ.transactionSubUnitScopeKey(o.scope, o.runId, o.stepId, unitKey)
  return { key, repair: { ...base, unitKey, repairedServerId } }
}
function buildRepair(plan: Plan, o: RecordOutputRepairOptions) {
  const { scope: s, runId: id, kind, stepId, token } = o
  const step = plan.steps.find((e) => e.stepId === stepId)
  const [expectedAttemptId, expectedRevision] = [trim(token.attemptId), trim(token.revision)]
  if (!step || !expectedAttemptId || !expectedRevision) {
    throw conflict(`Invalid repair step "${stepId}" or receipt token.`, token.scopeKey)
  }
  const base: Rep = { kind, stepId, expectedAttemptId, expectedRevision }
  if (kind === 'missing-server-id') {
    return buildUnitRepair(step, base, o)
  }
  if (step.kind !== 'orchestration' || o.unitKey !== undefined || o.repairedOutput === undefined) {
    throw conflict(`Repair for "${stepId}" requires an orchestration step output.`, token.scopeKey)
  }
  const repair: Rep = { ...base, repairedOutput: o.repairedOutput }
  return { key: MJ.transactionStepScopeKey(s, id, stepId), repair }
}
async function verifyConfirmedReceipt(st: St, key: string, token: DE.AttemptToken): Promise<void> {
  const rec = token.scopeKey === key ? await st.read(key) : null
  const ok =
    token.scopeKey === key &&
    rec?.status === 'confirmed' &&
    rec.attemptId === token.attemptId.trim() &&
    rec.revision === token.revision.trim()
  if (!ok) {
    const msg = 'Cannot repair missing output: retained confirmed receipt missing or token changed.'
    throw conflict(msg, key, recMeta(rec, token.revision))
  }
}
async function updateSubRecord(s: S, id: string, env: Env, fn: RunFn) {
  const st = storeOf(env)
  await fn(await requireLiveRun(s, id, st), st)
  return requireLiveRun(s, id, st)
}
async function finishTerminal(s: S, id: string, env: Env, st: St, entry: ProjectedRunEntry) {
  const cleanup = await RP.cleanupTerminalRunRecordsAsync(s, id, st, env)
  const activeRuns = activeOf((await loadScopeOrThrow(s, st, 'live')).runs)
  return { ...entry, cleanup, activeRuns }
}
async function notFoundDone(s: S, id: string, status: 'completed' | 'discarded', env: Env, st: St) {
  const cleanup = await RP.cleanupTerminalRunRecordsAsync(s, id, st, env)
  const activeRuns = activeOf((await loadScopeOrThrow(s, st, 'live')).runs)
  const now = env.now()
  const run = RP.makeSyntheticRun(s, id, status, [], [now, now])
  return { plan: undefined, run, activeRuns, cleanup, alreadyFinalized: true as const }
}
async function readHead(s: S, id: string, st: St) {
  const cur = await RP.readRunHeadAsync(s, id, st)
  if (cur === 'corrupt') {
    throw corrupt(`Run "${id}" head record is corrupt.`, RP.runHeadScopeKey(s, id))
  }
  return cur
}
async function tryHeadNext(s: S, id: string, next: RP.RunHeadState, st: St, now: number) {
  try {
    await RP.transitionRunHeadAsync(s, id, next, st, now)
  } catch (caught: unknown) {
    const cur = DE.isAttemptConflictError(caught) ? await readHead(s, id, st) : undefined
    if (cur === undefined || (cur !== null && cur.head.state !== next && cur.head.state !== 'gc')) {
      throw caught
    }
  }
}
async function toGc(s: S, id: string, term: 'completed' | 'discarded', st: St, now: number) {
  const cur = await readHead(s, id, st)
  if (cur !== null && cur.head.state !== 'gc') {
    if (cur.head.state === 'running' && term === 'completed') {
      await tryHeadNext(s, id, 'completed', st, now)
    }
    if (cur.head.state !== 'running' || term === 'completed') {
      await tryHeadNext(s, id, 'gc', st, now)
    }
  }
}
export async function persistNewRunPlanAsync(plan: Plan, env: Env) {
  const [s, st] = [runPlanEffectScope(plan), storeOf(env)]
  await loadScopeOrThrow(s, st, 'live')
  await RP.persistRunPlanOnceAsync(plan, st)
  const ep = plan.initialStatus === 'queued' ? 0 : 1
  const stepsDigest = computeCanonicalDigest(plan.steps)
  const { head, revision } = await RP.initRunHeadOnceAsync(
    s,
    plan.runId,
    ep,
    env.now(),
    st,
    stepsDigest,
  )
  return { plan, head, headRevision: revision, committed: true as const }
}
export async function createRunPlanAsync(plan: Plan, env: Env): Promise<ProjectedRunSnapshot> {
  await persistNewRunPlanAsync(plan, env)
  return loadSnapshot(runPlanEffectScope(plan), plan.runId, storeOf(env))
}
export async function projectLiveRunAsync(s: S, id: string, env: Env) {
  if (SK.resolveEffectScope(s).stackId === '') {
    return undefined
  }
  const res = await RP.loadSingleProjectedRunAsync(s, id, storeOf(env), 'live')
  if (res.status === 'corrupt') {
    throw corrupt(res.message, RP.runPlanScopeKey(s, id))
  }
  return res.status === 'ok' ? { plan: res.plan, run: res.run } : undefined
}
export const projectScopeRunsAsync = (scope: S, env: Env, mode: RunProjectionMode) =>
  loadScopeOrThrow(scope, storeOf(env), mode)
export async function recoverProjectedRunsAsync(s: S, env: Env): Promise<readonly ProjectedRun[]> {
  return recoverProjectedRunsForSpecAsync(s, env)
}
function isTruncatedOrMismatchedCompletedRun(
  run: ProjectedRun,
  plan: Plan | undefined,
  head: RP.RunHeadRecord | undefined,
  spec: Spec.StackSpec | undefined,
): boolean {
  if (run.status !== 'completed' || plan === undefined) {
    return false
  }
  if (plan.steps.length === 0) {
    return true
  }
  if (head?.stepsDigest !== undefined && computeCanonicalDigest(plan.steps) !== head.stepsDigest) {
    return true
  }
  if (spec !== undefined) {
    return !RP.verifyPersistedPlanStepsMatchSpec(plan, spec)
  }
  // Without `spec`, a legacy head lacking `stepsDigest` cannot prove `plan.steps` was not truncated.
  return head?.stepsDigest === undefined
}

export async function recoverProjectedRunsForSpecAsync(
  s: S,
  env: Env,
  spec?: Spec.StackSpec,
): Promise<readonly ProjectedRun[]> {
  const st = storeOf(env)
  const [loaded, bs] = [await loadScopeOrThrow(s, st, 'reload'), resolveBlobStore(env)]
  const active: ProjectedRun[] = []
  for (const run of loaded.runs) {
    const plan = loaded.plans[run.runId]
    let head: RP.RunHeadRecord | undefined
    if (run.status === 'completed' && plan !== undefined) {
      const headRes = await RP.readRunHeadAsync(s, run.runId, st)
      head = headRes !== null && headRes !== 'corrupt' ? headRes.head : undefined
    }
    if (isTruncatedOrMismatchedCompletedRun(run, plan, head, spec)) {
      active.push({
        ...run,
        status: 'paused_failed',
        currentStepIndex: Math.max(0, run.steps.length - 1),
      })
    } else if (!isActive(run)) {
      const term = run.status === 'completed' ? 'completed' : 'discarded'
      await toGc(s, run.runId, term, st, env.now())
      await RP.cleanupTerminalRunRecordsAsync(s, run.runId, st, env)
      await releaseBlobs(bs, run.runId, run.blobRefs)
    } else {
      const done = run.blobRefs.filter((ref) => ref.uploaded)
      await releaseBlobs(bs, run.runId, done)
      active.push(run)
    }
  }
  return active
}
export const stageForEachUnitManifestAsync = (s: S, id: string, t: string, u: Units, env: Env) =>
  updateSubRecord(s, id, env, async (cur, st) => {
    if (cur.plan.steps.find((e) => e.stepId === t)?.kind !== 'forEach') {
      const msg = `Step "${t}" in run "${id}" is not a forEach step.`
      throw conflict(msg, RP.runUnitManifestScopeKey(s, id, t))
    }
    await RP.persistUnitManifestOnceAsync(s, id, t, u, st)
  })
export const recordLocalStepOutcomeAsync = (s: S, id: string, t: string, o: Loc, env: Env) =>
  updateSubRecord(s, id, env, async (cur, st) => {
    if (!cur.plan.steps.some((e) => e.stepId === t)) {
      const msg = `Step "${t}" does not exist in run "${id}".`
      throw conflict(msg, RP.runLocalStepScopeKey(s, id, t))
    }
    const rec = { ...o, updatedAtMs: o.updatedAtMs ?? env.now() }
    await RP.putLocalStepReceiptAsync(s, id, t, rec, st)
  })
export const resumeRunHeadAsync = (s: S, id: string, env: Env) =>
  updateSubRecord(s, id, env, async (_cur, st) => {
    await RP.transitionRunHeadAsync(s, id, 'running', st, env.now())
  })
export const recordOutputRepairAsync = (o: RecordOutputRepairOptions) =>
  updateSubRecord(o.scope, o.runId, o.env, async (cur, st) => {
    const { key, repair } = buildRepair(cur.plan, o)
    await verifyConfirmedReceipt(st, key, o.token)
    await RP.persistOutputRepairOnceAsync(o.scope, o.runId, repair, st)
  })
export async function finalizeCompletedRunAsync(s: S, id: string, env: Env) {
  return finalizeCompletedRunForSpecAsync(s, id, env)
}
export async function finalizeCompletedRunForSpecAsync(
  s: S,
  id: string,
  env: Env,
  spec?: Spec.StackSpec,
) {
  const [st, cur] = [storeOf(env), await projectLiveRunAsync(s, id, env)]
  if (cur === undefined) {
    return notFoundDone(s, id, 'completed', env, st)
  }
  if (cur.run.status !== 'completed') {
    const msg = `Cannot finalize "${id}" with status "${cur.run.status}".`
    throw conflict(msg, RP.runPlanScopeKey(s, id))
  }
  const headRes = await RP.readRunHeadAsync(s, id, st)
  const head = headRes !== null && headRes !== 'corrupt' ? headRes.head : undefined
  if (isTruncatedOrMismatchedCompletedRun(cur.run, cur.plan, head, spec)) {
    const msg = `Refusing to finalize "${id}": persisted plan steps could not be verified against the run head digest.`
    throw conflict(msg, RP.runPlanScopeKey(s, id))
  }
  await toGc(s, id, 'completed', st, env.now())
  const done = await finishTerminal(s, id, env, st, cur)
  await releaseBlobs(resolveBlobStore(env), id, cur.plan.blobRefs)
  return done
}
export async function discardRunPlanAsync(s: S, id: string, env: Env): Promise<TerminalRunResult> {
  const st = storeOf(env)
  const pe = await getIdx(st, RP.runPlanScopeKey(s, id))
  if (pe === null) {
    return notFoundDone(s, id, 'discarded', env, st)
  }
  if (pe.status === 'corrupt') {
    throw corrupt(pe.reason, RP.runPlanScopeKey(s, id))
  }
  const h0 = await readHead(s, id, st)
  if (h0 === null || h0.head.state === 'running') {
    await RP.transitionRunHeadAsync(s, id, 'discarding', st, env.now())
  } else if (h0.head.state === 'completed') {
    throw conflict(`Cannot discard completed run "${id}".`, RP.runHeadScopeKey(s, id))
  }
  await assertNoBlockingClaims(s, id, st)
  if ((await readHead(s, id, st))?.head.state === 'discarding') {
    await tryHeadNext(s, id, 'discarded', st, env.now())
  }
  const snap = await projectLiveRunAsync(s, id, env)
  if (snap === undefined) {
    return notFoundDone(s, id, 'discarded', env, st)
  }
  await toGc(s, id, 'discarded', st, env.now())
  return finishTerminal(s, id, env, st, snap)
}
export async function attestOrphanRunClaimAsync(o: AttestOrphanRunClaimOptions): Promise<Runs> {
  const st = storeOf(o.env)
  await RP.attestOrphanRunClaimAsync(o.scope, o.runId, o, st, o.env)
  // 'reload' as in hydration: 'live' would show interrupted sibling runs as running and unblock writes.
  return activeOf((await loadScopeOrThrow(o.scope, st, 'reload')).runs)
}
