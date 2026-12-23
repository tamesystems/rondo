import type {
  JournalBlobRef,
  JournalOutputRepairKind,
  JournalRunRecord,
  JournalStepRecord,
  JournalSubUnitRecord,
} from './mutation-journal.ts'

// Pure Tier-0 kernel projecting run state from an immutable plan and durable claims (Wave R6.4e).
type Rec = JournalStepRecord
type UnitIn = Pick<JournalSubUnitRecord, 'unitKey' | 'resolvedInputs' | 'mappedPayload' | 'tempId'>
type Tok = Pick<Rec, 'scopeKey' | 'attemptId' | 'revision'>
type Meta = Pick<Rec, 'attempts' | 'updatedAt' | 'subUnits'>
type Child = Tok & {
  status?: Rec['status'] | undefined
  outputRepairKind?: JournalOutputRepairKind | undefined
  message?: string | undefined
}
type BlobItem = { b: JournalBlobRef; c: RunClaimInput | undefined }
type Out = Record<string, unknown>
type Ctx = { byKey: Map<string, RunClaimInput>; opts: ProjectRunOptions; out: Out; at: number }

export type RunClaimStatus = 'pending' | 'confirmed' | 'rejected' | 'uncertain' | 'quarantined'
export type RunClaimTarget =
  | { readonly kind: 'step' | 'print'; readonly stepId: string }
  | { readonly kind: 'unit'; readonly stepId: string; readonly unitKey: string }
  | ({ readonly kind: 'blob' } & Pick<JournalBlobRef, 'stepId' | 'attachmentIndex' | 'blobId'>)
export interface RunClaimInput {
  readonly target: RunClaimTarget
  readonly scopeKey: string
  readonly attemptId: string
  readonly revision: string
  readonly status: RunClaimStatus
  readonly attempts?: number | undefined
  readonly output?: unknown
  readonly message?: string | undefined
  readonly updatedAtMs: number
}
export interface ImmutableRunPlanStep {
  readonly stepId: string
  readonly label: string
  readonly kind: Rec['kind']
  readonly requiresStepOutput: boolean
  readonly requiresServerId: boolean
  readonly dependsOnStepIds: readonly string[]
}
export type ProjectedRun = JournalRunRecord & { readonly planHash?: string | undefined }
export type ImmutableRunPlan = Pick<
  JournalRunRecord,
  'runId' | 'specId' | 'branchPlant' | 'executionEnvelope' | 'transactionId' | 'label' | 'createdAt'
> & {
  readonly planHash?: string | undefined
  readonly initialStatus: 'running' | 'queued'
  readonly steps: readonly ImmutableRunPlanStep[]
  readonly blobRefs: readonly Pick<
    JournalBlobRef,
    'stepId' | 'attachmentIndex' | 'blobId' | 'fileName' | 'mimeType'
  >[]
}
export interface LocalStepRecord {
  readonly status: 'confirmed' | 'rejected'
  readonly output?: unknown
  readonly message?: string | undefined
  readonly updatedAtMs?: number | undefined
}
export interface ProjectedOutputRepair {
  readonly kind: JournalOutputRepairKind
  readonly stepId: string
  readonly unitKey?: string | undefined
  readonly expectedAttemptId: string
  readonly expectedRevision: string
  readonly repairedServerId?: string | undefined
  readonly repairedOutput?: unknown
}
export interface ProjectRunOptions {
  readonly mode: 'live' | 'reload'
  readonly lifecycleStatus?: 'running' | 'discarding' | 'discarded' | 'completed' | 'gc' | undefined
  readonly localSteps?: Readonly<Record<string, LocalStepRecord>> | undefined
  readonly unitManifests?: Readonly<Record<string, readonly UnitIn[]>> | undefined
  readonly outputRepairs?: readonly ProjectedOutputRepair[] | undefined
}

const MSG_INT =
  'Session interrupted while this step was in flight. Verify in JD Edwards before retrying or continuing.'
const MSG_QUAR =
  'This step was quarantined after repeated journal conflict. Verify in JD Edwards before continuing.'
const MSG_SRV =
  'JD Edwards confirmed this item, but did not return its document number. Enter the confirmed number from JD Edwards to continue without resending.'
const MSG_OUT =
  'JD Edwards confirmed this step, but did not return the value needed by the next step. Enter the confirmed value from JD Edwards to continue without resending.'
const UNCONFIRMED_CLAIMS = new Set<RunClaimStatus>(['uncertain', 'quarantined'])
const DISCARD_LIFECYCLES = new Set<ProjectRunOptions['lifecycleStatus']>([
  'discarding',
  'discarded',
  'gc',
])
const isRec = (v: unknown): v is Out => typeof v === 'object' && v !== null && !Array.isArray(v)
const field = (v: unknown, k: string) => (isRec(v) ? v[k] : undefined)
const trimStr = (v: unknown) => (typeof v === 'string' ? String(v).trim() || undefined : undefined)
const strArr = (k: readonly unknown[]) =>
  k.every((e): e is string => typeof e === 'string') ? [...k] : undefined
const moKeyOf = (v: unknown): string[] | undefined => {
  const k = field(v, 'moKey')
  return Array.isArray(k) ? strArr(k) : undefined
}
const tok = (e: Tok) =>
  e.scopeKey ? { scopeKey: e.scopeKey, attemptId: e.attemptId, revision: e.revision } : {}
const msg = (m: string | undefined) => (m !== undefined ? { message: m } : {})
const own = <T>(r: Readonly<Record<string, T>> | undefined, k: string) =>
  Object.hasOwn(r ?? {}, k) ? r?.[k] : undefined
const idOf = (p: ImmutableRunPlanStep) => ({ stepId: p.stepId, label: p.label, kind: p.kind })
const repUnc = (c: RunClaimInput, k: JournalOutputRepairKind, m: string) => {
  return { status: 'uncertain' as const, ...tok(c), outputRepairKind: k, message: m }
}
const findRep = (ctx: Ctx, k: JournalOutputRepairKind, s: string, c: RunClaimInput, u?: string) =>
  ctx.opts.outputRepairs?.find((r) => {
    const t = r.kind === k && r.stepId === s && r.unitKey === u
    return t && r.expectedAttemptId === c.attemptId && r.expectedRevision === c.revision
  })
function keyOf(t: RunClaimTarget): string {
  if (t.kind === 'unit') {
    return `u\0${t.stepId}\0${t.unitKey}`
  }
  return t.kind === 'blob'
    ? `b\0${t.stepId}\0${t.attachmentIndex}\0${t.blobId}`
    : `${t.kind}\0${t.stepId}`
}
function extractOut(out: unknown): unknown {
  if (isRec(out)) {
    const direct = own(out, 'stepOutput')
    if (direct !== undefined) {
      return direct
    } else if (Object.hasOwn(out, 'reply') || Object.hasOwn(out, 'extracted')) {
      return captureProjectedStepOutput(out['reply'], out['extracted'])
    }
  }
  return out
}
function nonConf(c: RunClaimInput, mode: 'live' | 'reload') {
  if (c.status === 'rejected') {
    return { status: 'rejected' as const, ...msg(c.message) }
  } else if (c.status === 'pending' && mode === 'live') {
    return { status: 'pending' as const, ...tok(c), ...msg(c.message) }
  }
  const fb = c.status === 'quarantined' ? MSG_QUAR : MSG_INT
  return { status: 'uncertain' as const, ...tok(c), message: c.message ?? fb }
}
function localStep(p: ImmutableRunPlanStep, ctx: Ctx): Rec {
  const l = own(ctx.opts.localSteps, p.stepId)
  if (l === undefined) {
    return { ...idOf(p), status: 'pending', attempts: 0, updatedAt: ctx.at }
  } else {
    if (l.status === 'confirmed' && l.output !== undefined) {
      ctx.out[p.stepId] = l.output
    }
    const base = { ...idOf(p), status: l.status, attempts: 1 }
    return { ...base, ...msg(l.message), updatedAt: l.updatedAtMs ?? ctx.at }
  }
}
function aggregate(p: ImmutableRunPlanStep, list: readonly Child[], meta: Meta): Rec {
  const h = { ...idOf(p), ...meta }
  const u = list.find((c) => c.outputRepairKind) ?? list.find((c) => c.status === 'uncertain')
  if (u) {
    const rk = u.outputRepairKind ? { outputRepairKind: u.outputRepairKind } : {}
    return { ...h, status: 'uncertain', ...tok(u), ...rk, ...msg(u.message) }
  }
  const rej = list.find((c) => c.status === 'rejected')
  if (rej) {
    return { ...h, status: 'rejected', ...msg(rej.message) }
  } else if (list.every((c) => c.status === 'confirmed')) {
    return { ...h, status: 'confirmed' }
  }
  const act = list.find((c) => c.scopeKey !== undefined)
  return { ...h, status: 'pending', ...(act ? tok(act) : {}) }
}
function projectDirect(p: ImmutableRunPlanStep, c: RunClaimInput | undefined, ctx: Ctx): Rec {
  if (c === undefined) {
    return localStep(p, ctx)
  } else {
    const h = { ...idOf(p), attempts: c.attempts ?? 1, updatedAt: c.updatedAtMs }
    if (c.status !== 'confirmed') {
      return { ...h, ...nonConf(c, ctx.opts.mode) }
    }
    const isOrch = p.kind === 'orchestration'
    let out = isOrch ? extractOut(c.output) : c.output
    if (isOrch && out === undefined && (p.requiresStepOutput || c.output === undefined)) {
      const repaired = findRep(ctx, 'missing-step-output', p.stepId, c)?.repairedOutput
      if (repaired === undefined) {
        return { ...h, ...repUnc(c, 'missing-step-output', MSG_OUT) }
      }
      out = repaired
    }
    if (out !== undefined) {
      ctx.out[p.stepId] = out
    }
    return { ...h, status: 'confirmed', ...msg(c.message) }
  }
}
function projectUnit(p: ImmutableRunPlanStep, u: UnitIn, ctx: Ctx): JournalSubUnitRecord {
  const c = ctx.byKey.get(`u\0${p.stepId}\0${u.unitKey}`)
  if (c === undefined) {
    return { ...u, status: 'pending', attempts: 0, updatedAt: ctx.at }
  } else {
    const h = { ...u, attempts: c.attempts ?? 1, updatedAt: c.updatedAtMs }
    if (c.status !== 'confirmed') {
      return { ...h, ...nonConf(c, ctx.opts.mode) }
    }
    let id = trimStr(field(c.output, 'serverId'))
    if ((p.requiresServerId || field(c.output, 'requiresServerId') === true) && id === undefined) {
      id = trimStr(findRep(ctx, 'missing-server-id', p.stepId, c, u.unitKey)?.repairedServerId)
      if (id === undefined) {
        return { ...h, ...repUnc(c, 'missing-server-id', MSG_SRV) }
      }
    }
    return { ...h, status: 'confirmed', ...(id ? { serverId: id } : {}), ...msg(c.message) }
  }
}
function projectForEach(p: ImmutableRunPlanStep, ctx: Ctx): Rec {
  const manifest = own(ctx.opts.unitManifests, p.stepId)
  if (manifest === undefined) {
    return localStep(p, ctx)
  } else {
    const subUnits = manifest.map((u) => projectUnit(p, u, ctx))
    const updatedAt = subUnits.reduce((m, u) => Math.max(m, u.updatedAt), ctx.at)
    const attempts = subUnits.reduce((n, u) => n + u.attempts, 0)
    const step = aggregate(p, subUnits, { attempts, updatedAt, subUnits })
    if (step.status === 'confirmed' || subUnits.some((u) => u.status === 'confirmed')) {
      ctx.out[p.stepId] = buildForEachProjectedOutput(subUnits)
    }
    return step
  }
}
function mediaMoKey(
  p: ImmutableRunPlanStep,
  claimed: readonly RunClaimInput[],
  ctx: Ctx,
): string[] {
  const claimKey = claimed.map((c) => moKeyOf(c.output)).find((k) => k !== undefined)
  const loc = own(ctx.opts.localSteps, p.stepId)
  const locKey = field(loc, 'status') === 'confirmed' ? moKeyOf(field(loc, 'output')) : undefined
  return claimKey ?? locKey ?? []
}
function projectMedia(p: ImmutableRunPlanStep, all: readonly BlobItem[], ctx: Ctx): Rec {
  const items = all.filter((x) => x.b.stepId === p.stepId)
  const claimed = items.flatMap((x) => (x.c ? [x.c] : []))
  if (items.length === 0 || (claimed.length === 0 && own(ctx.opts.localSteps, p.stepId))) {
    const step = localStep(p, ctx)
    if (items.length === 0 && step.status === 'confirmed') {
      ctx.out[p.stepId] ??= { uploadedCount: 0, moKey: [] }
    }
    return step
  }
  const updatedAt = claimed.reduce((m, c) => Math.max(m, c.updatedAtMs), ctx.at)
  const attempts = claimed.reduce((n, c) => n + (c.attempts ?? 1), 0)
  const blobs = items.map((x) => x.b)
  const step = aggregate(p, blobs, { attempts, updatedAt })
  if (step.status === 'confirmed') {
    ctx.out[p.stepId] = { uploadedCount: items.length, moKey: mediaMoKey(p, claimed, ctx) }
  }
  return step
}
function projectBlob(ref: ImmutableRunPlan['blobRefs'][number], ctx: Ctx): BlobItem {
  const c = ctx.byKey.get(keyOf({ kind: 'blob', ...ref }))
  if (c === undefined) {
    return { b: { ...ref, uploaded: false, status: 'pending' }, c }
  } else if (c.status === 'confirmed') {
    return { b: { ...ref, uploaded: true, status: 'confirmed', ...msg(c.message) }, c }
  } else {
    return { b: { ...ref, uploaded: false, ...nonConf(c, ctx.opts.mode) }, c }
  }
}
function projectStep(p: ImmutableRunPlanStep, blobs: readonly BlobItem[], ctx: Ctx): Rec {
  if (p.kind === 'forEach') {
    return projectForEach(p, ctx)
  } else if (p.kind === 'mediaUpload') {
    return projectMedia(p, blobs, ctx)
  } else if (p.kind === 'freshness') {
    return localStep(p, ctx)
  }
  const k = p.kind === 'printLabel' ? `print\0${p.stepId}` : `step\0${p.stepId}`
  return projectDirect(p, ctx.byKey.get(k), ctx)
}
function claimBlocks(
  claims: readonly RunClaimInput[],
  ended: boolean,
  done: boolean,
  mode: 'live' | 'reload',
) {
  const hasPending = claims.some((c) => c.status === 'pending')
  const pendingBlocks = hasPending && (ended || mode === 'reload' || done)
  return claims.some((c) => UNCONFIRMED_CLAIMS.has(c.status)) || pendingBlocks
}
function runStatus(
  plan: ImmutableRunPlan,
  s: readonly Rec[],
  idx: number,
  act: boolean,
  claims: readonly RunClaimInput[],
  ctx: Ctx,
) {
  const isDiscard = DISCARD_LIFECYCLES.has(ctx.opts.lifecycleStatus)
  const isCompleted = ctx.opts.lifecycleStatus === 'completed'
  if (
    s.some((x) => x.status === 'uncertain') ||
    claimBlocks(claims, isDiscard || isCompleted, idx === s.length, ctx.opts.mode)
  ) {
    return 'paused_unconfirmed' as const
  } else if (isDiscard) {
    return 'discarded' as const
  } else if (isCompleted) {
    return 'completed' as const
  } else if (s.some((x) => x.status === 'rejected')) {
    return 'paused_failed' as const
  } else if (plan.initialStatus === 'queued' && !act) {
    return 'queued' as const
  } else if (idx === s.length) {
    return 'completed' as const
  }
  return ctx.opts.mode === 'reload' ? ('paused_failed' as const) : ('running' as const)
}
/** Captures the canonical `stepOutputs[stepId]` object from an orchestration step reply. */
export function captureProjectedStepOutput(reply: unknown, extracted: unknown): unknown {
  if (isRec(reply) && extracted !== undefined && extracted !== reply) {
    return { ...reply, value: extracted }
  }
  return extracted !== undefined ? extracted : reply
}
/** Builds the canonical `stepOutputs[stepId]` payload (`units` + `idMap`) for a `forEach` step. */
export function buildForEachProjectedOutput(
  subUnits: readonly Pick<JournalSubUnitRecord, 'unitKey' | 'tempId' | 'serverId' | 'status'>[],
) {
  const idMap: Record<string, string> = {}
  const units = subUnits.map((u) => {
    if (u.status === 'confirmed' && u.tempId && u.serverId) {
      idMap[u.tempId] = u.serverId
    }
    const t = u.tempId !== undefined ? { tempId: u.tempId } : {}
    const s = u.serverId !== undefined ? { serverId: u.serverId } : {}
    return { unitKey: u.unitKey, ...t, ...s, status: u.status }
  })
  return { units, idMap }
}
/** Projects a complete, deterministic transaction run view from an immutable plan and durable claims. */
export function projectRun(
  plan: ImmutableRunPlan,
  claims: readonly RunClaimInput[],
  options: ProjectRunOptions,
): ProjectedRun {
  const byKey = new Map(claims.map((c) => [keyOf(c.target), c]))
  const ctx: Ctx = { byKey, opts: options, out: {}, at: plan.createdAt }
  const blobItems = plan.blobRefs.map((ref) => projectBlob(ref, ctx))
  const steps = plan.steps.map((p) => projectStep(p, blobItems, ctx))
  const updatedAt = steps.reduce((m, s) => Math.max(m, s.updatedAt), plan.createdAt)
  const idx = steps.findIndex((s) => s.status !== 'confirmed')
  const currentStepIndex = idx === -1 ? steps.length : idx
  const loc = Object.keys(options.localSteps ?? {}).length > 0
  const man = Object.keys(options.unitManifests ?? {}).length > 0
  const active = claims.length > 0 || loc || man || options.lifecycleStatus === 'running'
  const { initialStatus: _initialStatus, ...meta } = plan
  const status = runStatus(plan, steps, currentStepIndex, active, claims, ctx)
  const blobRefs = blobItems.map((x) => x.b)
  return { ...meta, status, currentStepIndex, steps, stepOutputs: ctx.out, blobRefs, updatedAt }
}
/** Verifies every declared prerequisite step of `stepId` is `confirmed` with defined `stepOutputs`. */
export function areStepPrerequisitesConfirmed(
  plan: ImmutableRunPlan,
  projected: ProjectedRun,
  stepId: string,
) {
  const planStep = plan.steps.find((e) => e.stepId === stepId)
  if (planStep === undefined) {
    return { ok: false as const, missingStepId: stepId }
  } else {
    for (const depId of planStep.dependsOnStepIds) {
      const dep = projected.steps.find((e) => e.stepId === depId)
      if (dep?.status !== 'confirmed' || own(projected.stepOutputs, depId) === undefined) {
        return { ok: false as const, missingStepId: depId }
      }
    }
    return { ok: true as const }
  }
}
