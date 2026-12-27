import * as DE from '@tamesystems/durable-effects'
import type * as BR from './binding-refs.ts'
import { WriterMayBeLiveError, type StackRuntimeEnv as Env } from './bulk-recovery.ts'
import {
  computeCanonicalDigest,
  getTrustedRunReview,
  isValidPersistedEffectCommitmentShape,
  recordTrustedRunReview,
  rehydratePersistedEffectCommitment,
  type EffectCommitment,
} from './effect-commitment.ts'
import type { EvalContext } from './eval.ts'
import * as EE from './execution-envelope.ts'
import * as MCJ from './mutation-checkpoint-journal.ts'
import * as PR from './project-run.ts'
import * as SK from './scope-key.ts'
import type { ReviewedSessionAuthority } from './session-types.ts'
import type * as Spec from './spec.ts'
// Write-once immutable run plan, binding-refs extraction, sub-records & `projectRun` loaders (R6.4e).
type S = SK.EffectScopeInput
type St = DE.JournalStore
type E = DE.JournalDataEntry
type Rec = Record<string, unknown>
type RO<T> = Readonly<Record<string, T>>
type Defs = RO<Spec.BindingExpr>
type M = 'live' | 'reload'
type Step = Spec.TransactionStepSpec
type Ref = BR.TemplateTokenRef
type O = PR.ProjectRunOptions
type Units = readonly RunPlanUnitManifestItem[]
type Head = RunHeadState
type HOpt = TransitionRunHeadOptions
type HCur = { readonly head: RunHeadRecord; readonly revision: string } | null
type Loc = PR.LocalStepRecord
type Rep = PR.ProjectedOutputRepair
type CK = 'tx-step' | 'tx-unit' | 'tx-blob' | 'tx-print'
type CG = readonly [CK, number, readonly DE.JournalRecord[]]
type Sub = {
  head?: RunHeadRecord
  localSteps: Record<string, Loc>
  unitManifests: Record<string, Units>
  outputRepairs: Rep[]
}
type Plan = PersistedRunPlan
type PM = Map<string, Plan>
type SM = Map<string, Sub>
type CM = Map<string, PR.RunClaimInput[]>
type CCtx = { s: S; known: Set<string>; byRun: CM; orphans: OrphanRunClaim[] }
type FK = 'state' | 'user' | 'roles' | 'tags' | 'operatingContext' | 'lastResponse'
export type PlanBlobRef = PR.ImmutableRunPlan['blobRefs'][number]
export type RunPlanUnitManifestItem = NonNullable<O['unitManifests']>[string][number]
export type RunHeadState = NonNullable<O['lifecycleStatus']>
export type RunHeadRecord = {
  readonly epoch: number
  readonly state: Head
  readonly updatedAtMs: number
}
export type TransitionRunHeadOptions =
  | { readonly ifMatch: string | null; readonly expectedEpoch: number | null }
  | { readonly expectedEpoch: number }
  | { readonly ifMatch: string | null }
export type OrphanRunClaim = Pick<
  DE.JournalRecord,
  'scopeKey' | 'attemptId' | 'revision' | 'status' | 'updatedAtMs'
> & { readonly runId: string; readonly message: string }
export type OrphanClaimAttestation = {
  readonly token: DE.AttemptToken
  readonly message: string
  readonly verdict: 'confirmed' | 'absent' | 'discard-quarantined'
}
export type FrozenRunInputs = Pick<EvalContext, FK>
export type PersistedRunPlan = PR.ImmutableRunPlan & {
  readonly schemaVersion: typeof EE.EXECUTION_ENVELOPE_SCHEMA_VERSION
  readonly frozenInputs: FrozenRunInputs
  readonly frozenDerivedDefs?: Defs | undefined
  readonly frozenTagSpecs?: RO<Spec.TagBindingSpec> | undefined
  readonly reviewedAuthority?: ReviewedSessionAuthority | undefined
  readonly reviewedStepCommitments?: RO<EffectCommitment> | undefined
  readonly reviewRequired?: boolean | undefined
}
export type FrozenEvalSpecMeta = Partial<Pick<Spec.StackSpec, 'tags' | 'derived'>> &
  Pick<EvalContext, 'tagSpecs' | 'derivedDefs' | 'item' | 'now'>
export type BuildPersistedRunPlanOptions = Pick<
  Plan,
  'runId' | 'transactionId' | 'initialStatus' | 'branchPlant'
> & {
  readonly executionEnvelope: EE.TransactionExecutionEnvelope
  readonly spec: Spec.StackSpec
  readonly transaction: Spec.TransactionSpec
  readonly evalContext: EvalContext
  readonly blobRefs?: readonly PlanBlobRef[] | undefined
  readonly reviewedAuthority?: ReviewedSessionAuthority | undefined
  readonly reviewedStepCommitments?: RO<EffectCommitment> | undefined
  readonly now: number
}
export type LoadScopeRunsResult = Awaited<ReturnType<typeof loadScopeProjectedRunsAsync>>
export type LoadSingleRunResult = Awaited<ReturnType<typeof loadSingleProjectedRunAsync>>
export type CleanupTerminalRunResult = Awaited<ReturnType<typeof cleanupTerminalRunRecordsAsync>>
const ARITY: Record<CK, number> = { 'tx-step': 2, 'tx-unit': 3, 'tx-blob': 4, 'tx-print': 2 }
const AR = Object.entries(ARITY) as [CK, number][]
const HEAD_STATES = new Set<unknown>('running,discarding,discarded,completed,gc'.split(','))
const HNEXT = new Set(
  'running>running,running>discarding,running>completed,discarding>discarded,discarding>gc,discarded>gc,completed>gc'.split(
    ',',
  ),
)
const KINDS = new Set<unknown>('orchestration,mediaUpload,forEach,printLabel,freshness'.split(','))
const BKS = new Set('stepId,attachmentIndex,blobId,fileName,mimeType'.split(','))
const CORRUPT = 'Durable transaction journal contains malformed run plan or sub-record.'
const { EXECUTION_ENVELOPE_SCHEMA_VERSION: VER, isTransactionExecutionEnvelope: isTxEnv } = EE
const { freezeCanonicalJson: freeze, isBlockingStatus: isBlk } = DE
const { effectScopeKey: key, effectScopePrefix: pfx, matchEffectScopeKey: matchKey } = SK
const { putJournalIndexRecord: putIdx, getJournalIndexRecord: getIdx } = MCJ
const { listJournalIndexRecords: listIdx, deleteJournalIndexRecord: delIdx } = MCJ
/** Marks the synthetic run projected for blocking claims whose run plan is gone. */
export const ORPHANED_TRANSACTION_ID = '__orphaned__'
const relTerm = MCJ.bestEffortReleaseTerminalRecord
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v)
const isStr = (v: unknown): v is string => typeof v === 'string'
const trim = (v: unknown) => (isStr(v) && v.trim() !== '' ? v.trim() : undefined)
const isIdx = (v: unknown) => Number.isInteger(v) && (v as number) >= 0
const root = (p: string) => p.trim().split('.')[0] ?? ''
const own = <T>(r: RO<T> | undefined, k: string) => (r && Object.hasOwn(r, k) ? r[k] : undefined)
const ok = (r: Rec, ks: string, f: (v: unknown) => unknown) => ks.split(',').every((x) => !!f(r[x]))
const bad = (message: string) => ({ status: 'corrupt' as const, message })
function pick<T>(m: RO<T> | undefined, ks: Set<string>) {
  const ent = [...ks].flatMap((x) => (own(m, x) !== undefined ? [[x, own(m, x)]] : []))
  return Object.fromEntries(ent) as Record<string, T>
}
export const runPlanScopeKey = (s: S, id: string) => key('tx-run', s, id)
export const runHeadScopeKey = (s: S, id: string) => key('tx-run', s, id, 'head')
export const runUnitManifestScopeKey = (s: S, r: string, t: string) =>
  key('tx-run', s, r, 'units', t)
export const runLocalStepScopeKey = (s: S, r: string, t: string) => key('tx-run', s, r, 'local', t)
export const runOutputRepairScopeKey = (s: S, r: string, t: string, u?: string) =>
  u !== undefined ? key('tx-run', s, r, 'repair', t, u) : key('tx-run', s, r, 'repair', t)
export function extractStepDependencies(step: Step, defs?: Defs): readonly string[] {
  const { refs, parentStepId: p } = EE.extractRawTransactionStepRefs(step)
  const exp = EE.expandDerivedTokenRefs(refs, defs)
  const ids = [p, ...exp.flatMap((x) => (x.kind === 'step' ? [root(x.path)] : []))]
  return [...new Set(ids.filter((id): id is string => !!id && id !== step.id))]
}
const tagKey = (r: Ref) => (r.kind === 'tag' || r.kind === 'tagQuality' ? [r.key] : [])
function freezeInputs(steps: readonly Step[], ctx: EvalContext, defs?: Defs): FrozenRunInputs {
  const allR = steps.map(EE.extractRawTransactionStepRefs)
  const refs = allR.flatMap((x) => EE.expandDerivedTokenRefs(x.refs, defs))
  const stateRefs = refs.flatMap((r) => (r.kind === 'state' ? [r.rootKey] : []))
  const sk = new Set([...allR.flatMap((x) => x.stateKeys), ...stateRefs])
  const tags = pick(ctx.tags, new Set(refs.flatMap(tagKey)))
  const lastResponse = refs.some((r) => r.kind === 'response') ? ctx.lastResponse : undefined
  const outTags = Object.keys(tags).length ? tags : undefined
  const base = { state: pick(ctx.state, sk), user: ctx.user, roles: ctx.roles, lastResponse }
  return freeze({ ...base, operatingContext: ctx.operatingContext, tags: outTags })
}
export function buildExpectedRunPlanSteps(
  spec: Spec.StackSpec,
  tx: Spec.TransactionSpec,
  evalDerivedDefs?: Defs,
): readonly PR.ImmutableRunPlanStep[] {
  const defs = spec.derived ?? evalDerivedDefs
  const deps = tx.steps.map((s) => extractStepDependencies(s, defs))
  return tx.steps.map((s, i) => {
    const reqOut = s.kind === 'orchestration' && deps.slice(i + 1).some((d) => d.includes(s.id))
    const reqId = s.kind === 'forEach' && !!trim(s.serverIdPath)
    const base = { stepId: s.id, label: s.label, kind: s.kind, dependsOnStepIds: deps[i] ?? [] }
    return { ...base, requiresStepOutput: reqOut, requiresServerId: reqId }
  })
}

export function verifyPersistedPlanStepsMatchSpec(plan: Plan, spec: Spec.StackSpec): boolean {
  const tx = spec.transactions?.[plan.transactionId]
  if (tx === undefined) {
    return false
  }
  const expected = buildExpectedRunPlanSteps(spec, tx, plan.frozenDerivedDefs)
  return DE.canonicalJson(plan.steps) === DE.canonicalJson(expected)
}

export function buildPersistedRunPlan(o: BuildPersistedRunPlanOptions): Plan & {
  readonly executionEnvelope: EE.TransactionExecutionEnvelope
  readonly planHash: string
} {
  const { executionEnvelope: env, transaction: tx, spec, runId, transactionId, initialStatus } = o
  const defs = spec.derived ?? o.evalContext.derivedDefs
  const tagSpecMap = spec.tags ?? o.evalContext.tagSpecs
  const steps = buildExpectedRunPlanSteps(spec, tx, o.evalContext.derivedDefs)
  const eb = env.branchPlant !== SK.UNSPECIFIED_BRANCH_PLANT ? trim(env.branchPlant) : undefined
  const branchPlant = trim(o.branchPlant) ?? eb
  const blobRefs = (o.blobRefs ?? []).map((b) => pick(b as unknown as Rec, BKS) as PlanBlobRef)
  const a = { schemaVersion: VER, runId, specId: spec.meta.id, branchPlant, executionEnvelope: env }
  const b = { planHash: env.planHash, transactionId, label: tx.label, initialStatus }
  const { derivedDefs: frozenDerivedDefs, tagSpecs: frozenTagSpecs } =
    EE.collectTransactionFrozenSpecRefs(tx.steps, defs, tagSpecMap)
  const frozenInputs = freezeInputs(tx.steps, o.evalContext, defs)
  const hasReview = o.reviewedAuthority !== undefined || o.reviewedStepCommitments !== undefined
  if (hasReview) {
    recordTrustedRunReview({
      specId: spec.meta.id,
      runId,
      frozenInputs,
      reviewedAuthority: o.reviewedAuthority,
      reviewedStepCommitments: o.reviewedStepCommitments,
    })
  }
  const frozen = {
    frozenInputs,
    frozenDerivedDefs,
    frozenTagSpecs,
    ...(hasReview ? { reviewRequired: true } : {}),
    ...(o.reviewedAuthority !== undefined ? { reviewedAuthority: o.reviewedAuthority } : {}),
    ...(o.reviewedStepCommitments !== undefined
      ? { reviewedStepCommitments: o.reviewedStepCommitments }
      : {}),
  }
  return freeze({ ...a, ...b, steps, blobRefs, ...frozen, createdAt: o.now })
}
export function buildFrozenEvalContext(p: Plan, steps: RO<unknown>, m?: FrozenEvalSpecMeta) {
  const tagSpecs = p.frozenTagSpecs ?? m?.tagSpecs ?? m?.tags
  const derivedDefs = p.frozenDerivedDefs ?? m?.derivedDefs ?? m?.derived
  const meta = { tagSpecs, derivedDefs, item: m?.item, now: new Date(p.createdAt) }
  return { ...p.frozenInputs, steps, ...meta }
}
const put = (store: St, scopeKey: string, payload: unknown, ifMatch: string | null) =>
  putIdx({ store, scopeKey, payload, ifMatch })
const ps = (p: Plan): S =>
  p.branchPlant ? { stackId: p.specId, branchPlant: p.branchPlant } : p.specId
export const persistRunPlanOnceAsync = (p: Plan, st: St) =>
  put(st, runPlanScopeKey(ps(p), p.runId), p, null)
export const persistUnitManifestOnceAsync = (s: S, r: string, t: string, u: Units, st: St) =>
  put(st, runUnitManifestScopeKey(s, r, t), { units: freeze(u) }, null)
export const persistOutputRepairOnceAsync = (s: S, r: string, v: Rep, st: St) =>
  put(st, runOutputRepairScopeKey(s, r, v.stepId, v.unitKey), freeze(v), null)
const headErr = (m: string, scopeKey: string, r?: string) =>
  new DE.AttemptConflictError(m, r !== undefined ? { scopeKey, actualRevision: r } : { scopeKey })
export async function putLocalStepReceiptAsync(s: S, r: string, t: string, v: Loc, st: St) {
  const k = runLocalStepScopeKey(s, r, t)
  const cur = await getIdx(st, k)
  if (cur?.status === 'corrupt') {
    throw headErr(`Local step receipt "${k}" is corrupt.`, k)
  }
  return put(st, k, freeze(v), cur ? cur.revision : null)
}
const parseHead = (v: unknown): RunHeadRecord | undefined =>
  isRec(v) && HEAD_STATES.has(v['state']) && isIdx(v['epoch']) && Number.isFinite(v['updatedAtMs'])
    ? freeze(v as unknown as RunHeadRecord)
    : undefined
export async function initRunHeadOnceAsync(s: S, id: string, epoch: number, now: number, st: St) {
  const head: RunHeadRecord = freeze({ epoch, state: 'running', updatedAtMs: now })
  return { head, revision: (await put(st, runHeadScopeKey(s, id), head, null)).revision }
}
export async function readRunHeadAsync(s: S, id: string, st: St) {
  const e = await getIdx(st, runHeadScopeKey(s, id))
  if (e === null) {
    return null
  }
  const head = e.status === 'ok' ? parseHead(e.value) : undefined
  return head ? { head, revision: e.revision } : ('corrupt' as const)
}
function checkHead(id: string, k: string, cur: HCur, next: Head, exp: number | null | undefined) {
  if (exp !== undefined && exp !== null && cur?.head.epoch !== exp) {
    throw headErr(`Run "${id}" head epoch mismatch (expected ${exp}).`, k, cur?.revision)
  }
  // A missing head may only be discarded: resuming it could replay writes JD Edwards confirmed.
  const okT = cur === null ? next === 'discarding' : HNEXT.has(`${cur.head.state}>${next}`)
  if (!okT) {
    const from = cur ? cur.head.state : 'initial'
    throw headErr(`Illegal run "${id}" head transition "${from}" -> "${next}".`, k, cur?.revision)
  }
}
export async function transitionRunHeadAsync(
  s: S,
  id: string,
  next: Head,
  st: St,
  now: number,
  o?: HOpt,
) {
  const [k, cur] = [runHeadScopeKey(s, id), await readRunHeadAsync(s, id, st)]
  if (cur === 'corrupt') {
    throw headErr(`Run "${id}" head record is corrupt.`, k)
  }
  checkHead(id, k, cur, next, o && 'expectedEpoch' in o ? o.expectedEpoch : undefined)
  const curRev = cur?.revision ?? null
  const ifMatch = o && 'ifMatch' in o ? o.ifMatch : curRev
  const head = freeze({ epoch: (cur?.head.epoch ?? 0) + 1, state: next, updatedAtMs: now })
  return { head, revision: (await put(st, k, head, ifMatch)).revision }
}
export async function assertRunHeadRunningAsync(s: S, id: string, exp: number | undefined, st: St) {
  const k = runHeadScopeKey(s, id)
  const cur = await readRunHeadAsync(s, id, st)
  if (cur === null || cur === 'corrupt') {
    throw headErr(`Run "${id}" head ${cur === 'corrupt' ? 'is corrupt' : 'is missing'}.`, k)
  } else if (cur.head.state !== 'running') {
    throw headErr(`Run "${id}" is "${cur.head.state}" and no longer running.`, k, cur.revision)
  } else if (exp !== undefined && cur.head.epoch !== exp) {
    throw headErr(`Run "${id}" head epoch ${cur.head.epoch} != ${exp}.`, k, cur.revision)
  }
  return cur
}
const okSt = (v: unknown, a: string, b: string) => v === a || v === b
const isArr = (v: unknown, fn: (x: unknown) => boolean) => Array.isArray(v) && v.every(fn)
const okStepB = (v: Rec) =>
  ok(v, 'requiresStepOutput,requiresServerId', (x) => typeof x === 'boolean') &&
  isArr(v['dependsOnStepIds'], isStr)
const okStep = (v: unknown) =>
  isRec(v) && !!trim(v['stepId']) && isStr(v['label']) && KINDS.has(v['kind']) && okStepB(v)
const okB2 = (v: Rec) => !!trim(v['blobId']) && isIdx(v['attachmentIndex'])
const okBlob = (v: unknown) => isRec(v) && ok(v, 'stepId,fileName,mimeType', isStr) && okB2(v)
const okUnit = (v: unknown) => isRec(v) && !!trim(v['unitKey']) && isRec(v['resolvedInputs'])
const okRepK = (v: Rec) =>
  okSt(v['kind'], 'missing-server-id', 'missing-step-output') &&
  ok(v, 'expectedAttemptId,expectedRevision', trim)
const okRep = (v: Rec, t: string, u?: string) =>
  okRepK(v) && v['stepId'] === t && v['unitKey'] === u
const okM = (r: Rec, id: string) =>
  r['schemaVersion'] === VER && r['runId'] === id && ok(r, 'specId,transactionId', trim)
const okM2 = (r: Rec) =>
  isStr(r['label']) &&
  Number.isFinite(r['createdAt']) &&
  okSt(r['initialStatus'], 'running', 'queued')
const okFr = (v: unknown) =>
  isRec(v) && isRec(v['state']) && isRec(v['user']) && isStr(v['user']['userId'])
const okEnv = (r: Rec) => {
  const env = r['executionEnvelope']
  return env === undefined
    ? r['planHash'] === undefined || isStr(r['planHash'])
    : isTxEnv(env) && r['planHash'] === env.planHash
}
const okOptRec = (v: unknown, vals?: (x: unknown) => boolean) =>
  v === undefined || (isRec(v) && (!vals || Object.values(v).every(vals)))
function okTrustedStepDigests(
  persistedRaw: unknown,
  stepCommitmentDigests: Readonly<Record<string, string>>,
): boolean {
  const expectedSteps = Object.entries(stepCommitmentDigests)
  if (expectedSteps.length === 0) {
    return true
  }
  if (!isRec(persistedRaw)) {
    return false
  }
  return expectedSteps.every(([stepId, expectedDigest]) => {
    const rehydrated = rehydratePersistedEffectCommitment(persistedRaw[stepId])
    return rehydrated !== undefined && rehydrated.digest === expectedDigest
  })
}
function okReviewFlag(r: Rec): boolean {
  if (r['reviewRequired'] !== undefined && typeof r['reviewRequired'] !== 'boolean') {
    return false
  }
  return (
    r['reviewRequired'] !== true ||
    r['reviewedAuthority'] !== undefined ||
    r['reviewedStepCommitments'] !== undefined
  )
}
function okTrustedReview(r: Rec, id: string): boolean {
  if (!okReviewFlag(r)) {
    return false
  }
  const specId = trim(r['specId'])
  const trusted = specId !== undefined ? getTrustedRunReview(specId, id) : undefined
  if (trusted === undefined) {
    return true
  }
  if (computeCanonicalDigest(r['frozenInputs']) !== trusted.frozenInputsDigest) {
    return false
  }
  if (
    trusted.reviewedAuthorityDigest !== undefined &&
    computeCanonicalDigest(r['reviewedAuthority']) !== trusted.reviewedAuthorityDigest
  ) {
    return false
  }
  return okTrustedStepDigests(r['reviewedStepCommitments'], trusted.stepCommitmentDigests)
}
const okSpecFreeze = (r: Rec, id: string) =>
  okOptRec(r['frozenDerivedDefs']) &&
  okOptRec(r['frozenTagSpecs'], isRec) &&
  okOptRec(r['reviewedAuthority']) &&
  okOptRec(r['reviewedStepCommitments'], (v) => isValidPersistedEffectCommitmentShape(v)) &&
  okTrustedReview(r, id)
function parsePlan(raw: unknown, id: string): Plan | undefined {
  const okA = isRec(raw) && isArr(raw['steps'], okStep) && isArr(raw['blobRefs'], okBlob)
  const okP =
    okA &&
    okEnv(raw) &&
    okM(raw, id) &&
    okM2(raw) &&
    okFr(raw['frozenInputs']) &&
    okSpecFreeze(raw, id)
  return okP ? freeze(raw as unknown as Plan) : undefined
}
const putRec = <T>(m: Record<string, T>, k: string, v: unknown) => ((m[k] = v as T), true)
const setHead = (b: Sub, v: unknown) => {
  const h = parseHead(v)
  return h !== undefined ? ((b.head = h), true) : false
}
const SUBS: Record<string, (b: Sub, v: Rec, n: number, t: string, u?: string) => boolean> = {
  head: (b, v, n) => n === 2 && setHead(b, v),
  units: (b, v, n, t) =>
    n === 3 && !!t && isArr(v['units'], okUnit) && putRec(b.unitManifests, t, v['units']),
  local: (b, v, n, t) =>
    n === 3 && !!t && okSt(v['status'], 'confirmed', 'rejected') && putRec(b.localSteps, t, v),
  repair: (b, v, n, t, u) =>
    (n === 3 || n === 4) && !!t && okRep(v, t, u) && b.outputRepairs.push(v as unknown as Rep) > 0,
}
function applySub(v: unknown, sg: readonly string[], byRun: SM) {
  const [runId, kind, st = '', u] = sg
  const fn = kind ? SUBS[kind] : undefined
  const b = byRun.get(runId ?? '') ?? { localSteps: {}, unitManifests: {}, outputRepairs: [] }
  const okS = !!runId && isRec(v) && !!fn && (byRun.set(runId, b), fn(b, v, sg.length, st, u))
  return okS ? undefined : CORRUPT
}
function claimTarget(k: CK, [, stepId, a, b]: readonly string[]): PR.RunClaimTarget | undefined {
  if (!stepId) {
    return undefined
  } else if (k === 'tx-step' || k === 'tx-print') {
    return { kind: k === 'tx-step' ? 'step' : 'print', stepId }
  } else if (k === 'tx-unit') {
    return a ? { kind: 'unit', stepId, unitKey: a } : undefined
  }
  const idx = Number(a)
  const okB = !!b && isIdx(idx) && String(idx) === a
  return okB ? { kind: 'blob', stepId, attachmentIndex: idx, blobId: b } : undefined
}
const pfxOf = (k: CK, s: S, id?: string) => (id ? `${key(k, s, id)}|` : pfx(k, s))
const listClaims = (st: St, s: S, id?: string): Promise<CG[]> =>
  Promise.all(AR.map(async ([k, a]) => [k, a, await st.list(pfxOf(k, s, id))] as const))
const fetchRun = (s: S, id: string, st: St, pk = runPlanScopeKey(s, id)) =>
  Promise.all([getIdx(st, pk), listIdx(st, `${pk}|`), listClaims(st, s, id)])
const OKIND: RO<PR.ProjectedRun['steps'][number]['kind']> = {
  'tx-unit': 'forEach',
  'tx-blob': 'mediaUpload',
  'tx-print': 'printLabel',
}
type SynSt = PR.ProjectedRun['status']
type SynSteps = PR.ProjectedRun['steps']
type Pair = [number, number]
export function makeSyntheticRun(s: S, id: string, st: SynSt, steps: SynSteps, at: Pair) {
  const { stackId, branchPlant: raw } = SK.resolveEffectScope(s)
  const bp = raw !== SK.UNSPECIFIED_BRANCH_PLANT ? { branchPlant: raw } : {}
  const txId = st === 'paused_unconfirmed' ? ORPHANED_TRANSACTION_ID : ''
  const base = { schemaVersion: VER, runId: id, specId: stackId, ...bp, transactionId: txId }
  const label = txId ? `Orphaned run (${id})` : id
  const meta = { label, status: st, currentStepIndex: 0, steps, stepOutputs: {}, blobRefs: [] }
  return { ...base, ...meta, createdAt: at[0], updatedAt: at[1] } as PR.ProjectedRun
}
function buildOrphanRun(s: S, runId: string, list: readonly OrphanRunClaim[]): PR.ProjectedRun {
  const times = list.map((x) => x.updatedAtMs)
  const steps = list.map((o, i) => {
    const kind = OKIND[SK.parseEffectScopeKey(o.scopeKey)?.kind ?? ''] ?? 'orchestration'
    const tok = { scopeKey: o.scopeKey, attemptId: o.attemptId, revision: o.revision }
    const m = { stepId: `orphan-${i + 1}`, label: 'Orphaned transaction claim', kind, attempts: 1 }
    const end = {
      status: 'uncertain' as const,
      ...(o.status === 'quarantined' ? { quarantined: true as const } : {}),
      message: o.message,
      updatedAt: o.updatedAtMs,
    }
    return { ...m, ...tok, ...end }
  })
  const at: Pair = [Math.min(...times), Math.max(...times)]
  return makeSyntheticRun(s, runId, 'paused_unconfirmed', steps, at)
}
function addClaim(g: CG, r: DE.JournalRecord, c: CCtx) {
  const sg = matchKey(r.scopeKey, g[0], c.s, g[1])
  if (!sg?.[0]) {
    return undefined
  }
  const message = r.status === 'quarantined' ? (r.quarantineReason ?? r.message) : r.message
  if (!c.known.has(sg[0])) {
    if (isBlk(r.status)) {
      const base = `Orphaned ${r.status} transaction claim "${r.scopeKey}" has no parent run plan.`
      const tok = { scopeKey: r.scopeKey, attemptId: r.attemptId, revision: r.revision }
      const rest = { status: r.status, updatedAtMs: r.updatedAtMs }
      const msg = message ? `${base} ${message}` : base
      c.orphans.push({ runId: sg[0], ...tok, ...rest, message: msg })
    }
    return undefined
  }
  const target = claimTarget(g[0], sg)
  const x = target && { ...r, target, message }
  return x ? (c.byRun.set(sg[0], [...(c.byRun.get(sg[0]) ?? []), x]), undefined) : CORRUPT
}
function parseEntry(s: S, e: E, plans: PM, subs: SM) {
  const sg = matchKey(e.key, 'tx-run', s)
  if (!sg?.length) {
    return undefined
  } else if (e.status === 'corrupt') {
    return e.reason || CORRUPT
  } else if (sg.length > 1 || !sg[0]) {
    return applySub(e.value, sg, subs)
  }
  const p = parsePlan(e.value, sg[0])
  return p ? (plans.set(p.runId, p), undefined) : CORRUPT
}
function projectEntries(s: S, entries: readonly E[], groups: readonly CG[], mode: M) {
  const [plansById, subByRun]: [PM, SM] = [new Map(), new Map()]
  const eErr = entries.map((e) => parseEntry(s, e, plansById, subByRun)).find(Boolean)
  const c: CCtx = { s, known: new Set(plansById.keys()), byRun: new Map(), orphans: [] }
  const err = eErr ?? groups.flatMap((g) => g[2].map((r) => addClaim(g, r, c))).find(Boolean)
  if (err) {
    return bad(err)
  }
  const cmp = (a: { createdAt: number; runId: string }, b: { createdAt: number; runId: string }) =>
    a.createdAt - b.createdAt || (a.runId < b.runId ? -1 : Number(a.runId > b.runId))
  const sorted = [...plansById.values()].sort(cmp)
  const runs = sorted.map((p) => {
    const [sub, h] = [subByRun.get(p.runId), subByRun.get(p.runId)?.head]
    const skip = h?.state === 'running' && h.epoch === 0 && p.initialStatus === 'queued'
    const opts = { mode, ...sub, lifecycleStatus: skip ? undefined : h?.state }
    return PR.projectRun(p, c.byRun.get(p.runId) ?? [], opts)
  })
  const byO = new Map<string, OrphanRunClaim[]>()
  c.orphans.forEach((o) => byO.set(o.runId, [...(byO.get(o.runId) ?? []), o]))
  const oRuns = [...byO.entries()].map(([id, list]) => buildOrphanRun(s, id, list)).sort(cmp)
  const plans = Object.fromEntries(sorted.map((p) => [p.runId, p]))
  return { status: 'ok' as const, runs: [...runs, ...oRuns], plans, orphans: c.orphans }
}
async function tryLoad<T>(fn: () => Promise<T>) {
  try {
    return await fn()
  } catch (e: unknown) {
    return bad(e instanceof Error ? e.message : CORRUPT)
  }
}
export interface CorruptTxRunEntry {
  readonly scopeKey: string
  readonly runId: string
  readonly revision: string
  readonly reason: string
}

/** Lists every corrupt or unparseable `tx-run` index entry under `scope` so operators can inspect and recover without wiping storage. */
export async function inspectCorruptTxRunEntriesAsync(
  s: S,
  st: St,
): Promise<readonly CorruptTxRunEntry[]> {
  if (!SK.resolveEffectScope(s).stackId) {
    return []
  }
  const entries = await listIdx(st, pfx('tx-run', s))
  const found: CorruptTxRunEntry[] = []
  for (const entry of entries) {
    const sg = matchKey(entry.key, 'tx-run', s)
    if (!sg?.length || !sg[0]) {
      continue
    }
    const plans: PM = new Map()
    const subs: SM = new Map()
    const err = parseEntry(s, entry, plans, subs)
    if (err !== undefined) {
      found.push({
        scopeKey: entry.key,
        runId: sg[0],
        revision: entry.revision,
        reason: err,
      })
    }
  }
  return found
}

/**
 * Token-bound operator recovery for a corrupt `tx-run` index record: verifies that no blocking
 * (`pending` / `uncertain` / `quarantined`) step/unit/blob/print claims remain on the same runId,
 * then deletes the exact `(scopeKey, expectedRevision)` corrupt index entry.
 */
export async function discardCorruptTxRunEntryAsync(options: {
  readonly scope: S
  readonly scopeKey: string
  readonly expectedRevision: string
  readonly store: St
}): Promise<boolean> {
  const { scope: s, scopeKey, expectedRevision, store } = options
  const sg = matchKey(scopeKey, 'tx-run', s)
  const runId = sg?.[0]
  if (!runId) {
    throw new DE.AttemptConflictError(
      `Scope key "${scopeKey}" is not a valid tx-run entry under this Stack scope.`,
      { scopeKey, expectedRevision },
    )
  }
  const existing = await getIdx(store, scopeKey)
  if (existing === null) {
    return false
  }
  const plans: PM = new Map()
  const subs: SM = new Map()
  if (parseEntry(s, existing, plans, subs) === undefined) {
    throw new DE.AttemptConflictError(
      `Refusing to discard healthy tx-run record "${scopeKey}" via corrupt-record recovery.`,
      { scopeKey, expectedRevision, actualRevision: existing.revision },
    )
  }
  const claims = await listClaims(store, s, runId)
  const blocking = claims
    .flatMap(([k, a, list]) => list.filter((r) => matchKey(r.scopeKey, k, s, a)?.[0] === runId))
    .find((r) => isBlk(r.status))
  if (blocking !== undefined) {
    throw new DE.AttemptConflictError(
      `Cannot discard corrupt tx-run "${runId}" while ${blocking.status} claim "${blocking.scopeKey}" is unresolved.`,
      {
        scopeKey: blocking.scopeKey,
        existingAttemptId: blocking.attemptId,
        existingStatus: blocking.status,
      },
    )
  }
  await delIdx({
    store,
    scopeKey,
    ifMatch: expectedRevision,
    allowQuarantined: existing.status === 'corrupt',
  })
  return true
}

export const loadScopeProjectedRunsAsync = (s: S, st: St, mode: M) =>
  !SK.resolveEffectScope(s).stackId
    ? Promise.resolve(projectEntries(s, [], [], mode))
    : tryLoad(async () => {
        const [e, g] = await Promise.all([listIdx(st, pfx('tx-run', s)), listClaims(st, s)])
        return projectEntries(s, e, g, mode)
      })
export const loadSingleProjectedRunAsync = (s: S, id: string, st: St, mode: M) =>
  tryLoad(async () => {
    const [pe, se, g] = await fetchRun(s, id, st)
    const res = projectEntries(s, pe ? [pe, ...se] : se, g, mode)
    if (res.status === 'corrupt') {
      return res
    }
    if (!pe) {
      return res.orphans[0] ? bad(res.orphans[0].message) : { status: 'not_found' as const }
    }
    const [plan, run] = [res.plans[id], res.runs[0]]
    return plan && run ? { status: 'ok' as const, plan, run } : bad(CORRUPT)
  })
export async function cleanupTerminalRunRecordsAsync(s: S, id: string, store: St, env: Env) {
  const [pe, se, g] = await fetchRun(s, id, store)
  const term = g.flatMap(([k, a, q]) => q.filter((r) => matchKey(r.scopeKey, k, s, a)?.[0] === id))
  const blk = term.find((r) => isBlk(r.status))
  if (blk) {
    const { scopeKey, attemptId, status } = blk
    const meta = { scopeKey, existingAttemptId: attemptId, existingStatus: status }
    throw new DE.AttemptConflictError(`Cannot clean up "${id}" with ${status} claim.`, meta)
  }
  const del = async ({ key: scopeKey, revision: ifMatch, status }: E) => {
    try {
      await delIdx({ store, scopeKey, ifMatch, allowQuarantined: status === 'corrupt' })
      return true
    } catch (caught: unknown) {
      if (DE.isAttemptConflictError(caught) && (await getIdx(store, scopeKey)) === null) {
        return false
      }
      throw caught
    }
  }
  const recs = se.filter((e) => matchKey(e.key, 'tx-run', s)?.[0] === id)
  const headKey = runHeadScopeKey(s, id)
  // Plan first, head last: a crash in between must never leave a plan without its receipts or head.
  const deletedPlan = pe !== null && (await del(pe))
  const rel = await Promise.all(term.map((token) => relTerm({ store, token, env })))
  const delSubs = await Promise.all(recs.filter((e) => e.key !== headKey).map(del))
  const delHead = await Promise.all(recs.filter((e) => e.key === headKey).map(del))
  return {
    deletedPlan,
    deletedSubRecords: [...delSubs, ...delHead].filter(Boolean).length,
    releasedClaims: rel.filter(Boolean).length,
  }
}
async function requireOrphanClaim(s: S, id: string, token: DE.AttemptToken, store: St) {
  const { scopeKey, attemptId, revision } = token
  if (!AR.some(([k, arity]) => matchKey(scopeKey, k, s, arity)?.[0] === id)) {
    throw headErr(`Claim "${scopeKey}" does not belong to run "${id}" in this scope.`, scopeKey)
  }
  const planKey = runPlanScopeKey(s, id)
  if ((await getIdx(store, planKey)) !== null) {
    throw headErr(`Run "${id}" has a saved plan. Reconcile or discard the run instead.`, planKey)
  }
  const cur = await store.read(scopeKey)
  const live = cur !== null && isBlk(cur.status)
  if (!live || cur.attemptId !== attemptId || cur.revision !== revision) {
    throw new DE.AttemptConflictError(
      `Claim "${scopeKey}" changed or was already released. Reload and check JD Edwards again.`,
      {
        scopeKey,
        existingAttemptId: cur?.attemptId,
        existingStatus: cur?.status,
        expectedRevision: revision,
        actualRevision: cur?.revision,
      },
    )
  }
  return cur
}
/** Releases one blocking claim that has no run plan, bound to the exact token the operator checked. */
export async function attestOrphanRunClaimAsync(
  s: S,
  id: string,
  { token, message, verdict }: OrphanClaimAttestation,
  store: St,
  env: Env,
): Promise<void> {
  const { scopeKey, attemptId, revision } = token
  if (![scopeKey, attemptId, revision, message].every(trim)) {
    throw headErr(`Orphaned claim for run "${id}" needs its full token and a message.`, scopeKey)
  }
  const cur = await requireOrphanClaim(s, id, token, store)
  let resolvedVerdict: 'confirmed' | 'absent' | 'discard-quarantined'
  if (cur.status === 'quarantined') {
    if (verdict !== 'discard-quarantined') {
      throw headErr(
        `Quarantined claim "${scopeKey}" requires verdict "discard-quarantined".`,
        scopeKey,
      )
    }
    resolvedVerdict = 'discard-quarantined'
  } else {
    if (verdict !== 'confirmed' && verdict !== 'absent') {
      throw headErr(
        `Orphaned claim "${scopeKey}" requires an explicit verdict ("confirmed" or "absent").`,
        scopeKey,
      )
    }
    resolvedVerdict = verdict
  }
  const result = await DE.attestAttempt({
    store,
    token: { scopeKey, attemptId, revision },
    verdict: resolvedVerdict,
    terminal: 'release',
    message,
    allowBestEffortMutations: env.mutationDurability === 'accept-best-effort',
    clock: env.now,
    createId: () => MCJ.createUniqueToken('txr-rev'),
  })
  if (result.verdict === 'retry-after') {
    throw new WriterMayBeLiveError(result.retryAfterMs)
  }
}
