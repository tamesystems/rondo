import * as IR from './graph-ir.ts'
import type { InspectorFact } from './inspector-primitives.tsx'
type S = string
type N = number
type B = boolean
type U = unknown
type Rec = Readonly<Record<S, U>>
type Path = readonly IR.WirePathSegment[]
type WP = readonly IR.WirePatch[]
type OptS<K extends S> = Readonly<Partial<Record<K, S>>>
type Idx = { readonly rawIndex: N }
type RK = 'appStack' | 'bypassER' | 'returnFromAllForms'
type B1 = 'bypassFormServiceEREvent' | 'enableAsyncEvents' | 'turboMode' | 'stopOnWarning'
type B2 = 'forceUpdate' | 'excludeSummaryRow' | 'repeatingForm' | 'allowCache'
type FK = keyof FormStepFlags
type IcKey = 'id' | 'name' | 'value' | 'input' | 'defaultValue'
type TargetUpd = OptS<'appOID' | 'application' | 'formName' | 'version' | 'formTitle'>
type StepSeed = OptS<'appOID' | 'version' | 'formTitle'>
type ActCtrl = OptS<'controlId' | 'title' | 'controlType'>
type ActSeed = ActCtrl & OptS<'input' | 'value' | 'defaultValue' | 'mappedTo'>
type ValUpd =
  | { readonly kind: 'input'; readonly input: S }
  | { readonly kind: 'literal'; readonly value: S }
  | { readonly kind: 'default'; readonly value: S; readonly literalValue?: B }
  | { readonly kind: 'clear' }
export type FormRootFlags = Readonly<Record<RK, B | undefined>>
export type FormStepFlags = Readonly<
  Record<B1 | B2, B | undefined> &
    Record<'pageSize' | 'maxPageSize' | 'cacheTime', N | undefined> &
    Record<'outputType' | 'queryObjectName', S | undefined>
>
export type FormActionView = ReturnType<typeof mkAction>
export type FormInterconnectView = ReturnType<typeof mkIc>
export type FormStepView = ReturnType<typeof mkStep>
export type FormRequestView = ReturnType<typeof readFormRequestModel>
const pairs = (s: S): [S, S][] => s.split('|').map((e) => e.split(':') as [S, S])
const kv = (s: S): Readonly<Record<S, S>> => Object.fromEntries(pairs(s))
const L_STR =
  'SetControlValue:Set value|SetQBEValue:Set filter value|SetGridCellValue:Set grid value|SetCheckboxValue:Set checkbox|SetRadioButton:Select option|SetComboValue:Choose option|DoAction:Press|SelectRow:Select row|SelectAllRows:Select all rows|UnSelectRow:Unselect row|UnSelectAllRows:Unselect all rows|ClickGridCell:Click grid cell|ClickGridColumnAggregate:Click column total'
export const FORM_ACTION_FRIENDLY_LABELS = kv(L_STR)
const VERBS = kv(`${L_STR}|SetControlValue:Set|SetGridCellValue:Set|SetQBEValue:Set filter`)
const FLAG_SUM = pairs(
  'appStack:Keep forms open|bypassER:Skip event rules|returnFromAllForms:Return values from every form|bypassFormServiceEREvent:Skip form service event|enableAsyncEvents:Async events|turboMode:Turbo mode|stopOnWarning:Stop on warnings|forceUpdate:Force update|excludeSummaryRow:No summary row|repeatingForm:Repeating form',
)
const B_KEYS = [...FLAG_SUM.slice(3).map(([k]) => k), 'allowCache']
const SCHEMA = IR.getFamilySchema('form_request')
const [rp, fp, bfp] = [IR.readWirePath, IR.schemaFieldPath, IR.buildFieldPatches]
const fieldS = (id: S) => SCHEMA.fields.find((f) => f.id === id) as IR.FamilyFieldSpec
const FORMS_S = fieldS('forms')
const formS = (id: S) => FORMS_S.items?.find((f) => f.id === id) as IR.FamilyFieldSpec
const actS = (id: S) => formS('actions').items?.find((f) => f.id === id) as IR.FamilyFieldSpec
const isRec = (v: U): v is Rec => v !== null && typeof v === 'object' && !Array.isArray(v)
const asRec = (v: U): Rec => (isRec(v) ? v : {})
const recs = (v: U) =>
  (Array.isArray(v) ? v : []).flatMap((x, i): [Rec, N][] => (isRec(x) ? [[x, i]] : []))
const str = (r: Rec, k: S) => (typeof r[k] === 'string' ? r[k].trim() : '')
const rawStr = (r: Rec, k: S) => (typeof r[k] === 'string' ? r[k] : '')
const bool = (v: U) => (typeof v === 'boolean' ? v : undefined)
const toNum = (v: S | N) => (Number.isFinite(Number(v)) ? Number(v) : undefined)
const num = (v: U) =>
  typeof v === 'number' || (typeof v === 'string' && v.trim() !== '') ? toNum(v) : undefined
const strF = (r: Rec, id: S) => str({ v: IR.readSchemaField(SCHEMA, r, id) }, 'v')
const at = (r: Rec, p: Path) => rp(r, p).value
const len = (r: Rec, p: Path) => (Array.isArray(at(r, p)) ? (at(r, p) as U[]).length : 0)
const def = (o: Rec) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined))
const canDesc = (r: Rec, p: Path) =>
  p.slice(1).every((seg, i) => {
    const c = rp(r, p.slice(0, i + 1))
    return !c.present || (typeof seg === 'number' ? Array.isArray(c.value) : isRec(c.value))
  })
const canIns = (r: Rec, p: Path) => canDesc(r, p) && (!rp(r, p).present || Array.isArray(at(r, p)))
function pp(r: Rec, path: Path, next: U, clr = false): WP {
  const c = canDesc(r, path) ? rp(r, path) : undefined
  if (!c || (clr && !c.present)) {
    return []
  }
  const same = c.present && !IR.diffWireTrees(c.value, next).length
  const op: WP = same ? [] : [{ op: 'set', path, value: next }]
  return clr ? [{ op: 'clear', path }] : op
}
const ix = (xs: readonly Idx[], n: N, pos?: N) =>
  pos === undefined || pos >= xs.length ? n : (xs[Math.max(0, pos)]?.rawIndex ?? 0)
const insRow = (r: Rec, p: Path, xs: readonly Idx[], row: Rec, pos?: N): WP =>
  canIns(r, p) ? [{ op: 'insert', path: p, index: ix(xs, len(r, p), pos), value: def(row) }] : []
const moveIt = (p: Path, xs: readonly Idx[], f: N, t: N): WP =>
  xs[f] && xs[t] && f !== t
    ? [{ op: 'move', path: p, fromIndex: xs[f].rawIndex, toIndex: xs[t].rawIndex }]
    : []
const delIt = (row: (Idx & { readonly wirePath: Path }) | undefined): WP =>
  row ? [{ op: 'delete', path: row.wirePath.slice(0, -1), index: row.rawIndex }] : []
const retDelim = (s: S) => (!s.includes('|') && s.includes(',') ? ',' : '|')
const splitRet = (s: S) => s.split(retDelim(s)).flatMap((x) => (x.trim() ? [x.trim()] : []))
const readObjDef = (v: U): readonly [S, 'none' | 'object', B | undefined] =>
  isRec(v) ? [rawStr(v, 'value'), 'object', bool(v['literalValue'])] : ['', 'none', undefined]
const readDef = (v: U): readonly [S, 'none' | 'string' | 'object', B | undefined] =>
  typeof v === 'string' ? [v, 'string', undefined] : readObjDef(v)
const rd = (r: Rec) => readFormRequestModel(r)
const ws = (r: Rec, i: N, fn: (s: FormStepView, v: FormRequestView) => WP, v = rd(r)) =>
  v.forms[i] ? fn(v.forms[i], v) : []
const wa = (r: Rec, s: N, a: N, fn: (x: FormActionView, ra: Rec) => WP) =>
  ws(r, s, (st) => (st.actions[a] ? fn(st.actions[a], asRec(at(r, st.actions[a].wirePath))) : []))
const nested = (r: Rec, fn: (v: FormRequestView) => WP, v = rd(r)) => (v.isFlat ? [] : fn(v))
const editAt = (p: Path) => IR.isWirePathEditable('form_request', IR.formatWirePath(p))
function mkAction(r: Rec, index: N, rawIndex: N, ap: Path) {
  const wirePath: Path = [...ap, rawIndex]
  const ck = fp(actS('controlId'), r)[0] === 'controlId' ? 'controlId' : 'controlID'
  const cm = fp(actS('command'), r)[0] === 'command' ? 'command' : 'action'
  const cw = IR.formatWirePath([...wirePath, cm])
  const [defaultValue, defaultValueShape, defaultValueLiteral] = readDef(r['defaultValue'])
  return {
    index,
    rawIndex,
    wirePath,
    controlId: str(r, ck),
    controlKey: ck as 'controlID' | 'controlId',
    action: str(r, cm),
    commandKey: cm as 'action' | 'command',
    actionEditable: IR.isWirePathEditable('form_request', cw),
    actionVerified: IR.isWirePathVerified('form_request', cw),
    title: str(r, 'title'),
    controlType: str(r, 'type'),
    input: str(r, 'input'),
    value: rawStr(r, 'value'),
    defaultValue,
    defaultValueShape,
    defaultValueLiteral,
    mappedTo: str(r, 'mappedTo'),
  }
}
const mkIc = (r: Rec, index: N, rawIndex: N, base: Path) => ({
  index,
  rawIndex,
  wirePath: [...base, rawIndex] as Path,
  id: str(r, 'id'),
  name: str(r, 'name'),
  value: rawStr(r, 'value'),
  input: str(r, 'input'),
  defaultValue: readDef(r['defaultValue'])[0],
})
const readFlags = (s: Rec) =>
  Object.fromEntries([
    ...B_KEYS.map((k) => [k, bool(s[k])]),
    ...['pageSize', 'maxPageSize', 'cacheTime'].map((k) => [k, num(s[k])]),
    ...['outputType', 'queryObjectName'].map((k) => [k, str(s, k) || undefined]),
  ]) as FormStepFlags
const stepIds = (s: Rec, flat: B): readonly [S, S, S, S] => {
  const [oid, [a = '', f = '', v = '']] = [str(s, 'appOID'), str(s, 'appOID').split('_')]
  return flat
    ? [oid, strF(s, 'application'), strF(s, 'formName'), strF(s, 'version')]
    : [oid, a || str(s, 'application'), f || str(s, 'formName'), str(s, 'version') || v]
}
function mkStep(step: Rec, index: N, rawIndex: N, w: Path, isFlat: B) {
  const ap: Path = isFlat ? fp(fieldS('actions'), step) : [...w, ...fp(formS('actions'), step)]
  const [appOID, application, formName, version] = stepIds(step, isFlat)
  const retRaw = isFlat ? strF(step, 'returnControlIDs') : str(step, 'returnControlIDs')
  const actRecs = recs(at(step, isFlat ? ap : ap.slice(w.length)))
  const icP: Path = [...w, 'formInterconnects']
  return {
    index,
    rawIndex,
    wirePath: w,
    actionsPath: ap,
    appOID,
    application,
    formName,
    version,
    formTitle: str(step, 'formTitle'),
    bypassER: bool(step['bypassER']),
    returnControlIDs: retRaw,
    returnControlIds: splitRet(retRaw),
    actions: actRecs.map(([a, ri], i) => mkAction(a, i, ri, ap)),
    interconnects: recs(step['formInterconnects']).map(([ic, ri], i) => mkIc(ic, i, ri, icP)),
    flags: readFlags(step),
  }
}
const sb = (f: B, x?: FormStepView): Path => (f ? [] : (x?.wirePath ?? ['serviceRequestSteps', 0]))
const defKey = (f: B, raw: Rec, fK: S, nK: S) => (f && 'actions' in raw ? fK : nK)
function readEditable(raw: Rec, isFlat: B, f0: FormStepView | undefined) {
  const [sBase, a0] = [sb(isFlat, f0), f0?.actions[0]]
  const ab: Path = a0?.wirePath ?? [...(f0?.actionsPath ?? [...sBase, 'formActions']), 0]
  const ck = a0?.controlKey ?? defKey(isFlat, raw, 'controlId', 'controlID')
  return {
    formActionCommand: editAt([...ab, a0?.commandKey ?? defKey(isFlat, raw, 'command', 'action')]),
    appOID: editAt([...sBase, 'appOID']),
    version: editAt([...sBase, 'version']),
    returnControlIDs: editAt([...sBase, 'returnControlIDs']),
    actionControlId: editAt([...ab, ck]),
    actionValue: editAt([...ab, 'value']),
  }
}
/** Reads a pure, lossless Form Request view resolved through FamilySchema. */
export function readFormRequestModel(raw: Rec) {
  const path = fp(FORMS_S, raw)
  const stepRecs = recs(at(raw, path))
  const flatK = ['application', 'formName', 'actions', 'formActions']
  const isFlat = stepRecs.length === 0 && flatK.some((k) => k in raw)
  const forms = isFlat
    ? [mkStep(raw, 0, -1, [], true)]
    : stepRecs.map(([s, ri], i) => mkStep(s, i, ri, [...path, ri], false))
  const rf: U = Object.fromEntries(FLAG_SUM.slice(0, 3).map(([k]) => [k, bool(raw[k])]))
  const editableFlags = readEditable(raw, isFlat, forms[0])
  return { isFlat, rootFlags: rf as FormRootFlags, forms, editableFlags }
}
const fmtRow = (a: FormActionView, lit: S): S => {
  const v = a.action === 'SelectRow' ? 'Select row' : 'Unselect row'
  const m = /^\d+\.(\d+)$/.exec(a.controlId)
  const fb = a.input ? `from ${a.input}` : lit || a.title || a.controlId
  return m ? `${v} ${Number(m[1]) + 1}` : `${v} ${fb}`.trim()
}
const SPECIAL: Readonly<Record<S, (a: FormActionView, t: S, l: S) => S>> = {
  DoAction: (_, t) => `Press ${t}`,
  SelectRow: (a, _, l) => fmtRow(a, l),
  UnSelectRow: (a, _, l) => fmtRow(a, l),
  SelectAllRows: () => 'Select all rows',
  UnSelectAllRows: () => 'Unselect all rows',
}
/** Names an untitled press action after its form control, so "Press 12" reads "Press OK". */
export const nameFormPressActions = (
  st: FormStepView,
  ctrls: readonly Readonly<{ controlId: S; label: S }>[],
): FormStepView => ({
  ...st,
  actions: st.actions.map((a) => {
    const named = a.action === 'DoAction' && !a.title
    const title = named ? ctrls.find((c) => c.controlId === a.controlId)?.label : undefined
    return title ? { ...a, title } : a
  }),
})
/** Formats a form action as a plain one-line sentence summary. */
export function formatFormActionSentence(a: FormActionView): S {
  const [target, lit] = [a.title || a.controlId || 'control', a.value || a.defaultValue]
  const fn = SPECIAL[a.action]
  if (fn) {
    return fn(a, target, lit)
  }
  const [v, rhs] = [VERBS[a.action] ?? (a.action || 'Action'), lit ? `to ${lit}` : '']
  return [v, target, a.input ? `from ${a.input}` : rhs].filter(Boolean).join(' ')
}
const extraFacts = (sf: FormStepFlags): InspectorFact[] => {
  const c = sf.cacheTime && sf.cacheTime > 0 ? `Cached (${sf.cacheTime}s)` : 'Cached'
  const xs: [U, S][] = [
    [sf.pageSize && sf.pageSize > 0, `Page size ${sf.pageSize}`],
    [sf.maxPageSize && sf.maxPageSize > 0, `Max ${sf.maxPageSize} rows`],
    [sf.outputType, sf.outputType ?? ''],
    [sf.queryObjectName, `Query ${sf.queryObjectName}`],
    [sf.allowCache === true, c],
  ]
  return xs.flatMap(([on, t]) => (on ? [t] : []))
}
/** Summarizes active root and per-form More options, omitting false/zero/blank entries. */
export const summarizeFormMoreOptions = (v: FormRequestView, i = 0): readonly InspectorFact[] => {
  const sf = v.forms[i]?.flags
  const all: Rec = { ...v.rootFlags, ...sf }
  const base = FLAG_SUM.flatMap(([k, l]) => (all[k] === true ? [l] : []))
  return sf ? [...base, ...extraFacts(sf)] : base
}
export const patchFormRootFlag = <K extends RK>(r: Rec, k: K, v: FormRootFlags[K]): WP =>
  k === 'bypassER' ? bfp(SCHEMA, r, 'bypassER', v) : pp(r, [k], v, v === undefined)
function nextAppOid(s: FormStepView, n: TargetUpd, sep: B): S | undefined {
  const { appOID: o, application: a, formName: f, version: v } = n
  if (o !== undefined || (a === undefined && f === undefined && (sep || v === undefined))) {
    return o
  }
  const ver = sep ? undefined : (v ?? (s.appOID.split('_')[2] || undefined))
  return [a ?? s.application, f ?? s.formName, ...(ver ? [ver] : [])].join('_')
}
export const patchFormStepTarget = (r: Rec, i: N, n: TargetUpd): WP =>
  ws(r, i, (s, v) => {
    const [w, ft] = [s.wirePath, n.formTitle]
    const tp = ft === undefined ? [] : pp(r, [...w, 'formTitle'], ft, !ft)
    if (v.isFlat) {
      const [oA, oF, oV] = n.appOID ? n.appOID.split('_') : []
      const vs = [n.application ?? oA, n.formName ?? oF, n.version ?? oV]
      const ks = ['application', 'formName', 'version'] as const
      const ps = ks.flatMap((id, k) => (vs[k] === undefined ? [] : bfp(SCHEMA, r, id, vs[k])))
      return [...ps, ...tp]
    }
    const sep = 'version' in asRec(at(r, w))
    const vp = sep && n.version !== undefined ? pp(r, [...w, 'version'], n.version) : []
    const oid = nextAppOid(s, n, sep)
    return [...vp, ...(oid === undefined ? [] : pp(r, [...w, 'appOID'], oid)), ...tp]
  })
export const patchFormStepFlag = <K extends FK>(r: Rec, i: N, k: K, v: FormStepFlags[K]): WP =>
  ws(r, i, (s) => {
    const p: Path = [...s.wirePath, k]
    const enc = typeof v === 'number' && typeof at(r, p) === 'string' ? String(v) : v
    return pp(r, p, enc, v === undefined)
  })
export const patchInsertFormStep = (r: Rec, seed?: StepSeed, pos?: N): WP => {
  const row = { type: 'formRequest', appOID: '', ...seed, formActions: [] }
  return nested(r, (v) => insRow(r, fp(FORMS_S, r), v.forms, row, pos))
}
export const patchMoveFormStep = (r: Rec, f: N, t: N): WP =>
  nested(r, (v) => moveIt(fp(FORMS_S, r), v.forms, f, t))
export const patchDeleteFormStep = (r: Rec, i: N): WP => nested(r, (v) => delIt(v.forms[i]))
export const patchInsertFormAction = (r: Rec, s: N, seed?: ActSeed, pos?: N): WP =>
  ws(r, s, (st) => {
    const ap = st.actionsPath
    const ck = st.actions[0]?.controlKey ?? (ap.at(-1) === 'actions' ? 'controlId' : 'controlID')
    const { controlId = '', controlType: type, ...rest } = seed ?? {}
    return insRow(r, ap, st.actions, { [ck]: controlId, type, ...rest }, pos)
  })
export const patchFormActionControl = (r: Rec, s: N, a: N, n: ActCtrl): WP =>
  wa(r, s, a, ({ wirePath: w }, ra) => {
    const f = (id: S, v?: S, c = true) =>
      v === undefined ? [] : pp(r, [...w, ...fp(actS(id), ra)], v, c && !v)
    const { controlId: cid, title: t, controlType: y } = n
    return [...f('controlId', cid, false), ...f('title', t), ...f('actionType', y)]
  })
function patchDefVal(r: Rec, w: Path, def: U, value: S, lit: B | undefined): WP {
  const dv = [...w, 'defaultValue']
  if (isRec(def)) {
    const lp = lit === undefined ? [] : pp(r, [...dv, 'literalValue'], lit)
    return [...pp(r, [...dv, 'value'], value), ...lp]
  }
  return pp(r, dv, def === undefined && lit !== undefined ? { literalValue: lit, value } : value)
}
export const patchFormActionValue = (r: Rec, s: N, a: N, n: ValUpd): WP =>
  wa(r, s, a, ({ wirePath: w }, ra) => {
    const d = ra['defaultValue']
    if (n.kind === 'input') {
      return pp(r, [...w, 'input'], n.input, !n.input)
    }
    if (n.kind === 'clear') {
      const clr = (k: S) => (k in ra ? [{ op: 'clear' as const, path: [...w, k] }] : [])
      return ['input', 'value', 'defaultValue'].flatMap(clr)
    }
    if (n.kind === 'default') {
      return patchDefVal(r, w, d, n.value, n.literalValue)
    }
    const useVal = 'value' in ra || !('defaultValue' in ra)
    return useVal ? pp(r, [...w, 'value'], n.value) : patchDefVal(r, w, d, n.value, undefined)
  })
export const patchFormActionMappedTo = (r: Rec, s: N, a: N, v: S | undefined): WP =>
  wa(r, s, a, (act, ra) => pp(r, [...act.wirePath, ...fp(actS('mappedTo'), ra)], v, !v))
export const patchMoveFormAction = (r: Rec, s: N, f: N, t: N): WP =>
  ws(r, s, (st) => moveIt(st.actionsPath, st.actions, f, t))
export const patchDeleteFormAction = (r: Rec, s: N, a: N): WP => delIt(rd(r).forms[s]?.actions[a])
export const patchToggleReturnControl = (r: Rec, s: N, controlId: S, sel: B): WP =>
  ws(r, s, (st, v) => {
    const id = controlId.trim()
    if (!id || sel === st.returnControlIds.includes(id)) {
      return []
    }
    const next = sel ? [...st.returnControlIds, id] : st.returnControlIds.filter((c) => c !== id)
    const j = next.join(retDelim(st.returnControlIDs)) || undefined
    const p = [...st.wirePath, ...fp(formS('returnControlIDs'), asRec(at(r, st.wirePath)))]
    return v.isFlat ? bfp(SCHEMA, r, 'returnControlIDs', j) : pp(r, p, j, !j)
  })
export const patchInsertFormInterconnect = (r: Rec, s: N, seed?: OptS<IcKey>): WP => {
  const row = { id: '', value: '', ...seed }
  return ws(r, s, (st) => insRow(r, [...st.wirePath, 'formInterconnects'], st.interconnects, row))
}
export const patchFormInterconnectField = (r: Rec, s: N, i: N, f: IcKey, v: S | undefined): WP => {
  const ic = rd(r).forms[s]?.interconnects[i]
  const obj = ic && f === 'defaultValue' && isRec(asRec(at(r, ic.wirePath))['defaultValue'])
  const segs = obj && v !== undefined ? ['defaultValue', 'value'] : [f]
  return ic ? pp(r, [...ic.wirePath, ...segs], v, v === undefined) : []
}
export const patchDeleteFormInterconnect = (r: Rec, s: N, i: N): WP =>
  delIt(rd(r).forms[s]?.interconnects[i])
