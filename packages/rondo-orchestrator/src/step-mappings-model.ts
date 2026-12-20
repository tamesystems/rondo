import * as IR from './graph-ir.ts'
import { collectStartStepValues } from './start-inspector-model.ts'
import type * as SC from './studio-client.ts'
import { findComponentDescriptor } from './udo-catalog.ts'

type DT = IR.OrchestrationDataType
type Doc = IR.OrchestrationDocument
type Step = IR.OrchestrationStepNode
type Tr = IR.StepTransformation
type LOut = SC.StudioAvailableOutputInfo
type LIn = SC.StudioStepInputInfo
type Rec = Readonly<Record<string, unknown>>
type Frame = readonly [number, 'true' | 'false' | 0]
type Where = 'True branch only' | 'False branch only' | 'Set by a later step'
type Opt<T> = { [K in keyof T]?: T[K] | undefined }
export interface StepLiveSyncKey {
  readonly objectId: string
  readonly stepId: string
  readonly documentRevision: number
}
export interface StepLiveSyncState {
  readonly key: StepLiveSyncKey
  readonly status: 'checking' | 'current' | 'failed' | 'sample'
  readonly stepInputs: readonly LIn[]
  readonly availableOutputs: readonly LOut[]
  readonly checkedAt?: string | undefined
  readonly error?: string | undefined
}
const G1 = ['Inputs', 'Variables', 'Values from earlier steps'] as const
export const AVAILABLE_VALUE_GROUPS = [...G1, 'Current row', 'System values'] as const
type St1 = 'mapped' | 'uses-default' | 'optional' | 'required'
type St2 = 'missing-source' | 'type-differs' | 'new-in-component' | 'no-longer-in-component'
export type StepMappingRowStatus = St1 | St2
export type AvailableValueItem = ReturnType<typeof mkV>
export type StepMappingRow = ReturnType<typeof mkR>
type Group = (typeof AVAILABLE_VALUE_GROUPS)[number]
type Val = AvailableValueItem
type Row = StepMappingRow
type St = StepMappingRowStatus
type Key = StepLiveSyncKey
type Cl = SC.StudioReadClient
type Sync = StepLiveSyncState
export const stepLiveSyncKey = (k: Key) => `${k.objectId}\0${k.stepId}\0${k.documentRevision}`
export async function loadStepLiveSync(c: Cl, s: Step, raw: Rec, key: Key): Promise<Sync> {
  const { type: stepType, subType } = IR.toNativeStepDiscriminator(s.type)
  const cid = IR.getStepKindSpec(s.type)?.componentId
  const udoType = cid ? findComponentDescriptor(cid).udoType : undefined
  const req = { omwObjectName: key.objectId, stepType, subType, udoType, metaData: s.extra }
  try {
    const inP = key.objectId ? c.getStepInputs(req) : Promise.resolve([])
    const [stepInputs, availableOutputs] = await Promise.all([inP, c.getAvailableOutputs(raw)])
    const status = c.mode === 'live' ? 'current' : 'sample'
    return { key, status, stepInputs, availableOutputs, checkedAt: new Date().toISOString() }
  } catch (err: unknown) {
    const error = (err instanceof Error ? err.message : String(err)) || 'Failed to load metadata'
    return { key, status: 'failed', stepInputs: [], availableOutputs: [], error }
  }
}
const isRec = (v: unknown): v is Rec => v !== null && typeof v === 'object' && !Array.isArray(v)
const recs = (v: unknown) => (Array.isArray(v) ? v.filter(isRec) : [])
const str = (r: Rec, k: string) => (typeof r[k] === 'string' ? r[k].trim() : '')
const leafOf = (s: string) => (s.includes('.') ? (s.split('.').pop() ?? s) : s)
const low = (s: string) => leafOf(s).toLowerCase()
const normName = (s: string) => low(s).replaceAll(/[^a-z0-9]/g, '')
const T_MAP: Record<string, DT> = Object.fromEntries(
  'string,text,character,:String|numeric,number,integer,decimal,mathnumeric:Numeric|boolean,bool:Boolean|date,datetime,utime:Date|array,rows,dataset:Array|object:Object|file:File'
    .split('|')
    .flatMap((g) => (g.split(':')[0] ?? '').split(',').map((k) => [k, g.split(':')[1] as DT])),
)
const normT = (v: unknown): DT => {
  const s = (typeof v === 'string' ? v.trim() : '').toLowerCase()
  return s.startsWith('date - ') ? 'Date' : (T_MAP[s] ?? 'Unknown')
}
const VT: Readonly<Record<string, DT>> = { number: 'Numeric', boolean: 'Boolean' }
const fmtS = (v: unknown) => {
  if (v !== null && typeof v === 'object') {
    return Array.isArray(v) ? `[${v.length}]` : JSON.stringify(v).slice(0, 48)
  }
  return typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'
    ? String(v)
    : undefined
}
type VEx = Opt<{ isArray: boolean; stepId: string; sample: string; whereUsable: Where }>
function mkV(g: Group, n: string, p: string, sc: string, t: DT, ex?: VEx) {
  const isArray = ex?.isArray ?? t === 'Array'
  const b = { group: g, name: n, path: p, scopeLabel: sc, type: t, isArray }
  return { ...b, stepId: ex?.stepId, sample: ex?.sample, whereUsable: ex?.whereUsable }
}
type RS = Opt<Record<'defaultValue' | 'componentDefaultValue' | 'description', string>>
type REx = RS & Opt<{ required: boolean; inComponent: boolean; ti: number; mv: Val }>
function mkR(t: string, ty: DT, src: string, st: St, ex?: REx) {
  const b = { target: t, type: ty, required: ex?.required ?? false, source: src, status: st }
  const d = { defaultValue: ex?.defaultValue, componentDefaultValue: ex?.componentDefaultValue }
  const m = { description: ex?.description, transformationIndex: ex?.ti, matchedValue: ex?.mv }
  return { ...b, ...d, ...m, inComponent: ex?.inComponent ?? true }
}
const stepK = (c: unknown, k: string) => (isRec(c) && Object.hasOwn(c, k) ? c[k] : undefined)
const deepV = (p: Rec, k: string) =>
  Object.hasOwn(p, k) ? p[k] : k.split('.').reduce<unknown>(stepK, p)
const getVal = (p: Rec | undefined, k: string) => (p && k ? deepV(p, k) : undefined)
const walkP = (xs: readonly Step[], pre: readonly Frame[] = []): { s: Step; p: Frame[] }[] =>
  xs.flatMap((s, i) => [
    { s, p: [...pre, [i, 0]] },
    ...walkP(s.trueActions, [...pre, [i, 'true']]),
    ...walkP(s.falseActions, [...pre, [i, 'false']]),
  ])
const brOf = (b: 'true' | 'false' | 0) => (b === 'true' ? 'True branch only' : 'False branch only')
function relOf(pP: readonly Frame[], tP: readonly Frame[]): 'self' | 'usable' | Where {
  for (let d = 0; d < Math.min(pP.length, tP.length); d += 1) {
    const [p, t] = [pP[d], tP[d]]
    if (p && t && p[0] !== t[0]) {
      const earlier = p[1] ? brOf(p[1]) : 'usable'
      return p[0] > t[0] ? 'Set by a later step' : earlier
    }
    if (p && t && p[1] !== t[1]) {
      const child = t[1] ? brOf(p[1]) : 'Set by a later step'
      return p[1] ? child : 'usable'
    }
  }
  return 'self'
}
function currentRow(doc: Doc, iter: string, live: readonly LOut[], pl?: Rec) {
  const [leaf, pre, sv] = [leafOf(iter), `${iter}.`, getVal(pl, iter) ?? getVal(pl, leafOf(iter))]
  const r0 = Array.isArray(sv) && isRec(sv[0]) ? sv[0] : undefined
  const [seen, out]: [Set<string>, Val[]] = [new Set(), []]
  const sOf = (n: string) => (r0 ? fmtS(r0[n]) : undefined)
  const add = (n: string, t: DT, sample?: string) => {
    const it = mkV('Current row', n, `${iter}.${n}`, 'Current row', t, { sample })
    return n && !seen.has(n) && seen.add(n) && out.push(it)
  }
  const arr = recs(doc.inputs.find((i) => i.name === iter || i.name === leaf)?.extra['array'])
  arr.forEach((c) => add(str(c, 'name'), normT(c['type']), sOf(str(c, 'name'))))
  Object.entries(r0 ?? {}).forEach(([k, v]) => add(k, VT[typeof v] ?? 'String', fmtS(v)))
  const toN = (s: string) => (s.startsWith(pre) ? s.slice(pre.length) : s)
  const curL = live.filter((o) => o.scope === 'currentRow' || o.name.startsWith(pre))
  curL.forEach((o) => add(toN(o.name), normT(o.type), sOf(toN(o.name))))
  return out.length ? out : [mkV('Current row', leaf, iter, 'Current row', 'Object')]
}
function stepValues(doc: Doc, step: Step, live: readonly LOut[], pl?: Rec) {
  const [walked, saved, hit] = [walkP(doc.steps), collectStartStepValues(doc), new Set<LOut>()]
  const [tP, G] = [walked.find((w) => w.s.id === step.id)?.p, 'Values from earlier steps' as const]
  const active = walked.filter(({ s }) => s.id !== step.id && s.extra['fireAndForget'] !== true)
  const toL = (o: LOut) => [o.name, normT(o.type), o.isArray === true] as const
  const fromS = active.flatMap(({ s, p }) => {
    const [rel, seen] = [tP ? relOf(p, tP) : 'usable', new Set<string>()]
    const sc = s.name || s.udoName || s.id
    const wu = rel === 'usable' || rel === 'self' ? undefined : rel
    const ok = (o: LOut) =>
      o.stepId === s.id || (!o.stepId && (o.stepName === s.name || o.stepName === s.udoName))
    const lN = live.flatMap((o) => (ok(o) ? (hit.add(o), [toL(o)]) : []))
    const sN = saved.flatMap((v) => (v.stepId === s.id ? [[v.name, v.type, false] as const] : []))
    return [...lN, ...sN].flatMap(([n, t, a]) => {
      const path = n.includes('.') ? n : `${s.id}.${n}`
      const sample = fmtS(getVal(pl, path) ?? getVal(pl, n))
      const ex = { isArray: a || t === 'Array', stepId: s.id, sample, whereUsable: wu }
      return n && !seen.has(n) && seen.add(n) ? [mkV(G, n, path, sc, t, ex)] : []
    })
  })
  const extra = live.flatMap((o) => {
    const skip = hit.has(o) || o.scope === 'orchestration' || o.scope === 'currentRow'
    const [t, sample] = [normT(o.type), fmtS(getVal(pl, o.name))]
    const ex = { isArray: o.isArray === true || t === 'Array', stepId: o.stepId, sample }
    return skip ? [] : [mkV(G, o.name, o.name, o.stepName || 'Earlier step', t, ex)]
  })
  return [...fromS, ...extra]
}
const L0: readonly LOut[] = []
export function collectStepAvailableValues(doc: Doc, step: Step, live = L0, pl?: Rec) {
  const inputs = doc.inputs.map((i) => {
    const v = getVal(pl, i.name)
    const [isArray, sample] = [i.type === 'Array' || Array.isArray(v), fmtS(v) ?? i.defaultValue]
    return mkV('Inputs', i.name, i.name, 'Input', i.type, { isArray, sample })
  })
  const seenV = new Set<string>()
  const vars = recs(doc.rawSnapshot['variableTypes']).flatMap((v) => {
    const n = str(v, 'name') || str(v, 'variableName')
    const sample = fmtS(getVal(pl, n)) ?? (str(v, 'defaultValue') || undefined)
    const it = mkV('Variables', n, n, 'Variable', normT(v['type']), { sample })
    return n && !seenV.has(n) && seenV.add(n) ? [it] : []
  })
  const [S, V] = ['System values' as const, 'System value']
  const cur = step.iterateOver?.trim() ? currentRow(doc, step.iterateOver.trim(), live, pl) : []
  const sys = IR.ORCHESTRATION_SYSTEM_VALUES.map((s) => mkV(S, s.name, s.name, V, s.type))
  return [...inputs, ...vars, ...stepValues(doc, step, live, pl), ...cur, ...sys]
}
const unmappedSt = (def: string | undefined, isNew: boolean, req: boolean): St => {
  const bare: St = req ? 'required' : 'optional'
  const noDef: St = isNew ? 'new-in-component' : bare
  return def !== undefined ? 'uses-default' : noDef
}
type MOpts = { readonly savedInputNames?: ReadonlySet<string> | readonly string[] | undefined }
type LInOpt = readonly LIn[] | undefined
type Trs = readonly Tr[]
type Vals = readonly Val[]
export function mergeStepMappingRows(trs: Trs, live: LInOpt, avail: Vals, opts?: MOpts) {
  const byKey = new Map<string, Val>()
  const usable = avail.filter((v) => v.whereUsable === undefined)
  usable.forEach((v) => (!byKey.has(v.name) && byKey.set(v.name, v), byKey.set(v.path, v)))
  const cls = (src: string, t: DT) => {
    const mv = byKey.get(src.trim())
    const diff = mv && t !== 'Unknown' && mv.type !== 'Unknown' && t !== mv.type
    const ok: St = diff ? 'type-differs' : 'mapped'
    return { st: mv ? ok : ('missing-source' as const), mv }
  }
  const trRow = (tr: Tr, ti: number, st: St, mv?: Val, inComponent = true) => {
    const ex = { defaultValue: tr.defaultValue, ti, mv, inComponent }
    return mkR(tr.target, mv?.type ?? 'Unknown', tr.source, st, ex)
  }
  if (live === undefined) {
    return trs.map((tr, i) => {
      const fb: St = tr.defaultValue !== undefined ? 'uses-default' : 'optional'
      const { st, mv } = tr.source.trim() ? cls(tr.source, 'Unknown') : { st: fb, mv: undefined }
      return trRow(tr, i, st, mv)
    })
  }
  const saved = opts?.savedInputNames ? new Set(opts.savedInputNames) : undefined
  const used = new Set<number>()
  const rows = live.map((inp) => {
    const idx = trs.findIndex((t, i) => !used.has(i) && t.target === inp.name)
    const tr = idx >= 0 ? (used.add(idx), trs[idx]) : undefined
    const [ty, req] = [normT(inp.type), inp.required === true]
    const [src, def] = [tr?.source ?? '', tr?.defaultValue]
    const un = unmappedSt(def, Boolean(saved?.size && !saved.has(inp.name)), req)
    const { st, mv } = src.trim() ? cls(src, ty) : { st: un, mv: undefined }
    const m = { componentDefaultValue: inp.defaultValue, description: inp.description }
    const b = { required: req, defaultValue: def, ti: idx >= 0 ? idx : undefined, mv }
    return mkR(inp.name, ty, src, st, { ...b, ...m })
  })
  const rm = (t: Tr, i: number) =>
    trRow(t, i, 'no-longer-in-component', byKey.get(t.source.trim()), false)
  return [...rows, ...trs.flatMap((t, i) => (used.has(i) ? [] : [rm(t, i)]))]
}
const isUnmapped = (r: Row) =>
  r.inComponent && ['required', 'optional', 'new-in-component'].includes(r.status)
export function computeMatchingNameMappings(rows: readonly Row[], avail: readonly Val[]) {
  const byN = new Map<string, Val>()
  const addK = (v: Val) =>
    [normName(v.name), normName(v.path)].forEach((k) => k && !byN.has(k) && byN.set(k, v))
  avail.filter((x) => x.whereUsable === undefined).forEach(addK)
  return rows.flatMap((r) => {
    const source = isUnmapped(r) ? byN.get(normName(r.target)) : undefined
    const def = r.defaultValue !== undefined ? { defaultValue: r.defaultValue } : {}
    const transformation: Tr = { source: source?.path ?? '', target: r.target, ...def, extra: {} }
    const { target, transformationIndex } = r
    return source ? [{ target, transformationIndex, source, transformation }] : []
  })
}
type Inp = IR.OrchestrationInputSpec
export function computeUnmappedInputsToAdd(rows: readonly Row[], existing: readonly Inp[]) {
  const [seen, unm] = [new Set(existing.map((i) => i.name.trim())), rows.filter(isUnmapped)]
  const inputs = unm.flatMap((r) => {
    const [req, cDef] = [r.required ? { required: true } : {}, r.componentDefaultValue]
    const def = cDef !== undefined ? { defaultValue: cDef } : {}
    const type = r.type === 'Unknown' ? 'String' : r.type
    const it: Inp = { name: r.target, type, ...req, ...def, extra: {} }
    return !seen.has(r.target) && seen.add(r.target) ? [it] : []
  })
  const toTr = (r: Row): Tr => ({ source: r.target, target: r.target, extra: {} })
  return { inputs, transformations: unm.map(toTr) }
}
