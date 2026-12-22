import * as DE from '@tamesystems/durable-effects'
import { assertNever } from '@tamesystems/rondo-host'
import * as BR from './binding-refs.ts'
import type { StackRuntimeEnv as Env } from './bulk-recovery.ts'
import type { EvalContext } from './eval.ts'
import * as EE from './execution-envelope.ts'
import * as MCJ from './mutation-checkpoint-journal.ts'
import * as PR from './project-run.ts'
import * as SK from './scope-key.ts'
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
type Life = NonNullable<O['lifecycleStatus']>
type Loc = PR.LocalStepRecord
type Rep = PR.ProjectedOutputRepair
type CK = 'tx-step' | 'tx-unit' | 'tx-blob' | 'tx-print'
type CG = readonly [CK, number, readonly DE.JournalRecord[]]
type Sub = {
  lifecycleStatus?: Life
  localSteps: Record<string, Loc>
  unitManifests: Record<string, Units>
  outputRepairs: Rep[]
}
type Plan = PersistedRunPlan
type PM = Map<string, Plan>
type SM = Map<string, Sub>
type CCtx = { s: S; known: Set<string>; byRun: Map<string, PR.RunClaimInput[]> }
type FK = 'state' | 'user' | 'roles' | 'tags' | 'operatingContext' | 'lastResponse'
export type PlanBlobRef = PR.ImmutableRunPlan['blobRefs'][number]
export type RunPlanUnitManifestItem = NonNullable<O['unitManifests']>[string][number]
export type RunLifecycleStatus = Life
export type FrozenRunInputs = Pick<EvalContext, FK>
export type PersistedRunPlan = PR.ImmutableRunPlan & {
  readonly schemaVersion: typeof EE.EXECUTION_ENVELOPE_SCHEMA_VERSION
  readonly frozenInputs: FrozenRunInputs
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
  readonly now: number
}
export type LoadScopeRunsResult = Awaited<ReturnType<typeof loadScopeProjectedRunsAsync>>
export type LoadSingleRunResult = Awaited<ReturnType<typeof loadSingleProjectedRunAsync>>
export type CleanupTerminalRunResult = Awaited<ReturnType<typeof cleanupTerminalRunRecordsAsync>>
const ARITY: Record<CK, number> = { 'tx-step': 2, 'tx-unit': 3, 'tx-blob': 4, 'tx-print': 2 }
const AR = Object.entries(ARITY) as [CK, number][]
const KINDS = new Set<unknown>('orchestration,mediaUpload,forEach,printLabel,freshness'.split(','))
const BKS = new Set('stepId,attachmentIndex,blobId,fileName,mimeType'.split(','))
const CORRUPT = 'Durable transaction journal contains malformed run plan or sub-record.'
const { EXECUTION_ENVELOPE_SCHEMA_VERSION: VER, isTransactionExecutionEnvelope: isTxEnv } = EE
const { freezeCanonicalJson: freeze, isBlockingStatus: isBlk } = DE
const { effectScopeKey: key, effectScopePrefix: pfx, matchEffectScopeKey: matchKey } = SK
const { extractBindingExprRefs: eRef, extractTemplateRefs: tRef } = BR
const { putJournalIndexRecord: putIdx, getJournalIndexRecord: getIdx } = MCJ
const { listJournalIndexRecords: listIdx, deleteJournalIndexRecord: delIdx } = MCJ
const relTerm = MCJ.bestEffortReleaseTerminalRecord
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v)
const isStr = (v: unknown): v is string => typeof v === 'string'
const trim = (v: unknown) => (isStr(v) && v.trim() !== '' ? v.trim() : undefined)
const isIdx = (v: unknown) => Number.isInteger(v) && (v as number) >= 0
const root = (p: string) => p.trim().split('.')[0] ?? ''
const own = <T>(r: RO<T> | undefined, k: string) => (r && Object.hasOwn(r, k) ? r[k] : undefined)
const ok = (r: Rec, ks: string, f: (v: unknown) => unknown) => ks.split(',').every((x) => !!f(r[x]))
const r1 = (a?: Defs) => (a ? Object.values(a).flatMap(eRef) : [])
const paths = (...ps: (string | undefined)[]) => ps.map(trim).flatMap((p) => (p ? [root(p)] : []))
const bad = (message: string) => ({ status: 'corrupt' as const, message })
function pick<T>(m: RO<T> | undefined, ks: Set<string>) {
  const ent = [...ks].flatMap((x) => (own(m, x) !== undefined ? [[x, own(m, x)]] : []))
  return Object.fromEntries(ent) as Record<string, T>
}
export const runPlanScopeKey = (s: S, id: string) => key('tx-run', s, id)
export const runLifecycleScopeKey = (s: S, id: string) => key('tx-run', s, id, 'state')
export const runUnitManifestScopeKey = (s: S, r: string, t: string) =>
  key('tx-run', s, r, 'units', t)
export const runLocalStepScopeKey = (s: S, r: string, t: string) => key('tx-run', s, r, 'local', t)
export const runOutputRepairScopeKey = (s: S, r: string, t: string, u?: string) =>
  u !== undefined ? key('tx-run', s, r, 'repair', t, u) : key('tx-run', s, r, 'repair', t)
const rr = (r: readonly Ref[], sk: readonly string[] = [], p?: string) => [r, sk, p] as const
function rawRefs(s: Step) {
  if (s.kind === 'mediaUpload') {
    return rr(s.keyInputs.flatMap(eRef))
  } else if (s.kind === 'printLabel') {
    return rr([...tRef(s.zplTemplate), ...eRef(s.copies), ...eRef(s.printerEndpoint)])
  } else if (s.kind === 'freshness') {
    return rr([...r1(s.inputs), ...eRef(s.message)], paths(s.stagedRowsPath))
  } else if (s.kind === 'forEach') {
    const sk = paths(s.rowsPath, s.childRowsPath)
    return rr([...r1(s.inputs), ...r1(s.repeatingInputs)], sk, trim(s.parentStepId))
  } else if (s.kind === 'orchestration') {
    const rc = s.reconcile
    const t = rc?.summaryTemplate ? tRef(rc.summaryTemplate) : []
    const r = [...r1(s.inputs), ...r1(s.repeatingInputs), ...r1(rc?.inputs), ...t]
    return rr(r, paths(s.repeatingRowsPath, rc?.baselineRowsPath))
  }
  return assertNever(s)
}
function expand(refs: readonly Ref[], defs?: Defs, seen = new Set<string>()): readonly Ref[] {
  return !defs
    ? refs
    : refs.flatMap((r) => {
        const d = r.kind === 'derived' && !seen.has(r.name) ? own(defs, r.name) : undefined
        const next = r.kind === 'derived' ? new Set([...seen, r.name]) : seen
        return d === undefined ? [r] : [r, ...expand(eRef(d), defs, next)]
      })
}
export function extractStepDependencies(step: Step, defs?: Defs): readonly string[] {
  const [refs, , p] = rawRefs(step)
  const ids = [p, ...expand(refs, defs).flatMap((x) => (x.kind === 'step' ? [root(x.path)] : []))]
  return [...new Set(ids.filter((id): id is string => !!id && id !== step.id))]
}
const tagKey = (r: Ref) => (r.kind === 'tag' || r.kind === 'tagQuality' ? [r.key] : [])
function freezeInputs(steps: readonly Step[], ctx: EvalContext, defs?: Defs): FrozenRunInputs {
  const allR = steps.map(rawRefs)
  const refs = allR.flatMap(([r]) => expand(r, defs))
  const stateRefs = refs.flatMap((r) => (r.kind === 'state' ? [r.rootKey] : []))
  const sk = new Set([...allR.flatMap((x) => x[1]), ...stateRefs])
  const tags = pick(ctx.tags, new Set(refs.flatMap(tagKey)))
  const lastResponse = refs.some((r) => r.kind === 'response') ? ctx.lastResponse : undefined
  const outTags = Object.keys(tags).length ? tags : undefined
  const base = { state: pick(ctx.state, sk), user: ctx.user, roles: ctx.roles, lastResponse }
  return freeze({ ...base, operatingContext: ctx.operatingContext, tags: outTags })
}
export function buildPersistedRunPlan(o: BuildPersistedRunPlanOptions): Plan & {
  readonly executionEnvelope: EE.TransactionExecutionEnvelope
  readonly planHash: string
} {
  const { executionEnvelope: env, transaction: tx, spec, runId, transactionId, initialStatus } = o
  const deps = tx.steps.map((s) => extractStepDependencies(s, spec.derived))
  const steps: PR.ImmutableRunPlanStep[] = tx.steps.map((s, i) => {
    const reqOut = s.kind === 'orchestration' && deps.slice(i + 1).some((d) => d.includes(s.id))
    const reqId = s.kind === 'forEach' && !!trim(s.serverIdPath)
    const base = { stepId: s.id, label: s.label, kind: s.kind, dependsOnStepIds: deps[i] ?? [] }
    return { ...base, requiresStepOutput: reqOut, requiresServerId: reqId }
  })
  const eb = env.branchPlant !== SK.UNSPECIFIED_BRANCH_PLANT ? trim(env.branchPlant) : undefined
  const branchPlant = trim(o.branchPlant) ?? eb
  const blobRefs = (o.blobRefs ?? []).map((b) => pick(b as unknown as Rec, BKS) as PlanBlobRef)
  const a = { schemaVersion: VER, runId, specId: spec.meta.id, branchPlant, executionEnvelope: env }
  const b = { planHash: env.planHash, transactionId, label: tx.label, initialStatus }
  const frozenInputs = freezeInputs(tx.steps, o.evalContext, spec.derived)
  return freeze({ ...a, ...b, steps, blobRefs, frozenInputs, createdAt: o.now })
}
export function buildFrozenEvalContext(p: Plan, steps: RO<unknown>, m?: FrozenEvalSpecMeta) {
  const [tagSpecs, derivedDefs] = [m?.tagSpecs ?? m?.tags, m?.derivedDefs ?? m?.derived]
  return { ...p.frozenInputs, steps, tagSpecs, derivedDefs, item: m?.item, now: m?.now }
}
const put = (store: St, scopeKey: string, payload: unknown, once?: true) =>
  putIdx({ store, scopeKey, payload, ...(once ? { ifMatch: null } : {}) })
const ps = (p: Plan): S =>
  p.branchPlant ? { stackId: p.specId, branchPlant: p.branchPlant } : p.specId
export const persistRunPlanOnceAsync = (p: Plan, st: St) =>
  put(st, runPlanScopeKey(ps(p), p.runId), p, true)
export const persistUnitManifestOnceAsync = (s: S, r: string, t: string, u: Units, st: St) =>
  put(st, runUnitManifestScopeKey(s, r, t), { units: freeze(u) }, true)
export const persistOutputRepairOnceAsync = (s: S, r: string, v: Rep, st: St) =>
  put(st, runOutputRepairScopeKey(s, r, v.stepId, v.unitKey), freeze(v), true)
export const putLocalStepReceiptAsync = (s: S, r: string, t: string, v: Loc, st: St) =>
  put(st, runLocalStepScopeKey(s, r, t), freeze(v))
export const putRunLifecycleAsync = (s: S, r: string, status: Life, updatedAtMs: number, st: St) =>
  put(st, runLifecycleScopeKey(s, r), { status, updatedAtMs })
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
function parsePlan(raw: unknown, id: string): Plan | undefined {
  const okA = isRec(raw) && isArr(raw['steps'], okStep) && isArr(raw['blobRefs'], okBlob)
  const okP = okA && okEnv(raw) && okM(raw, id) && okM2(raw) && okFr(raw['frozenInputs'])
  return okP ? freeze(raw as unknown as Plan) : undefined
}
const putRec = <T>(m: Record<string, T>, k: string, v: unknown) => ((m[k] = v as T), true)
const setLife = (b: Sub, v: unknown) => ((b.lifecycleStatus = v as Life), true)
const SUBS: Record<string, (b: Sub, v: Rec, n: number, t: string, u?: string) => boolean> = {
  state: (b, v, n) =>
    n === 2 && okSt(v['status'], 'running', 'discarded') && setLife(b, v['status']),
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
function addClaim(g: CG, r: DE.JournalRecord, c: CCtx) {
  const sg = matchKey(r.scopeKey, g[0], c.s, g[1])
  if (!sg?.[0]) {
    return undefined
  } else if (!c.known.has(sg[0])) {
    const orphan = `Orphaned ${r.status} transaction claim "${r.scopeKey}" has no parent run plan.`
    return isBlk(r.status) ? orphan : undefined
  }
  const target = claimTarget(g[0], sg)
  const message = r.status === 'quarantined' ? (r.quarantineReason ?? r.message) : r.message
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
  const c: CCtx = { s, known: new Set(plansById.keys()), byRun: new Map() }
  const err = eErr ?? groups.flatMap((g) => g[2].map((r) => addClaim(g, r, c))).find(Boolean)
  if (err) {
    return bad(err)
  }
  const sorted = [...plansById.values()].sort(
    (a, b) => a.createdAt - b.createdAt || (a.runId < b.runId ? -1 : Number(a.runId > b.runId)),
  )
  const runs = sorted.map((p) =>
    PR.projectRun(p, c.byRun.get(p.runId) ?? [], { mode, ...subByRun.get(p.runId) }),
  )
  return { status: 'ok' as const, runs, plans: Object.fromEntries(sorted.map((p) => [p.runId, p])) }
}
async function tryLoad<T>(fn: () => Promise<T>) {
  try {
    return await fn()
  } catch (e: unknown) {
    return bad(e instanceof Error ? e.message : CORRUPT)
  }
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
    if (res.status === 'corrupt' || !pe) {
      return res.status === 'corrupt' ? res : { status: 'not_found' as const }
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
  const del = ({ key: scopeKey, revision: ifMatch, status }: E) =>
    delIdx({ store, scopeKey, ifMatch, allowQuarantined: status === 'corrupt' })
  await (pe && del(pe))
  const subs = se.filter((e) => matchKey(e.key, 'tx-run', s)?.[0] === id)
  await Promise.all(subs.map(del))
  const rel = await Promise.all(term.map((token) => relTerm({ store, token, env })))
  const releasedClaims = rel.filter(Boolean).length
  return { deletedPlan: pe !== null, deletedSubRecords: subs.length, releasedClaims }
}
