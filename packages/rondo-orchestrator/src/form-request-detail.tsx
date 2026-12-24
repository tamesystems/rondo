import { css, type Handle, type RemixNode as RN } from 'remix/component'
import * as UI from '@tamesystems/rondo-ui'
import { READ_ONLY_SAVED_NOTICE } from './KeptAsSavedSection.tsx'
import * as P from './component-editor-primitives.tsx'
import * as M from './form-request-model.ts'
import { isWirePathEditable, type WirePatch } from './graph-ir.ts'
import type { StudioFormControlInfo, StudioFormSummary, StudioReadClient } from './studio-client.ts'

type S = string
type N = number
type B = boolean
type Rec = Readonly<Record<S, unknown>>
type C = StudioFormControlInfo
type Cl = StudioReadClient
type O = UI.SelectOption
type VK = 'input' | 'fixed'
type T3 = readonly [S, S, S]
type Sp = { key: S; cl?: Cl | undefined; rows: readonly C[]; err?: S | undefined; seq: N }
export interface FormRequestDetailProps {
  readonly rawSnapshot: Rec
  readonly view?: M.FormRequestView | undefined
  readonly stepIndex?: N | undefined
  readonly studioClient?: Cl | undefined
  readonly formControls?: readonly C[] | undefined
  readonly readOnly: B
  readonly onPatchWire: (patches: readonly WirePatch[]) => void
}
type MoreP = Omit<FormRequestDetailProps, 'studioClient' | 'formControls'>
const mkSt = (render: () => void) => ({
  closed: new Set<S>(),
  open: new Map<S, N>(),
  vk: new Map<S, VK>(),
  fc: new Map<S, readonly StudioFormSummary[]>(),
  cm: new Map<S, C>(),
  sp: { key: '', rows: [], seq: 0 } as Sp,
  upd: (fn: () => void) => ((fn(), render()), undefined),
})
type Ctx = {
  raw: Rec
  ro: B
  cl: Cl | undefined
  v: M.FormRequestView
  st: M.FormStepView
  si: N
  em: (xs: readonly WirePatch[]) => void
  s: ReturnType<typeof mkSt>
}
const { Banner, Checkbox, color: CL, density, font, LookupField: Lf, requestRender } = UI
const { SegmentedControl: Seg, SwitchField: Sw, TextField: Tf, typeScale: T } = UI
const RO_A = { disabled: true, readOnly: true, hint: READ_ONLY_SAVED_NOTICE } as const
const sp3 = (s: S) => s.split('|').map((x) => x.split(':') as [S, S, S])
const opt = (value: S, label?: S): O => ({ value, label: label || value })
const when = (on: unknown, fn: () => unknown) => (on ? fn() : undefined)
const D =
  'P01012:Address Book:|P4113:Inventory Transfers:|P31114:Work Order Completions:|P4210:Sales Order Entry:|P4310:Purchase Orders:||appStack:Keep forms open between steps:Keep forms open|bypassER:Skip event rules:Skip event rules|returnFromAllForms:Return values from every form:Return values from every form||bypassFormServiceEREvent:Skip the form service event:Skip form service event|enableAsyncEvents:Run events asynchronously:Async events|turboMode:Turbo mode:Turbo mode|stopOnWarning:Stop on warnings:Stop on warnings|forceUpdate:Force update:Force update|excludeSummaryRow:Leave out the summary row:No summary row|repeatingForm:Repeat this form for each row of an array:Repeating form||id:ID:|name:Name:1|input:Input:1|value:Value:|defaultValue:Default value:1'
const [APP_F = [], REQ_F = [], STEP_F = [], IC_F = []] = D.split('||').map(sp3)
const APPS = APP_F.map(([v, l]) => opt(v, l))
export function formKey({ application, formName }: M.FormStepView): string {
  if (
    !application ||
    !formName ||
    formName.toUpperCase().startsWith(`${application.toUpperCase()}_`)
  ) {
    return formName
  }
  return `${application}_${formName}`
}
const sfrm = (fn: S, a: S) =>
  a && fn.toUpperCase().startsWith(`${a.toUpperCase()}_`)
    ? fn.slice(a.length + 1)
    : (fn.split('_')[1] ?? fn)
const filtOpts = (opts: readonly O[], q: S): readonly O[] => {
  const [up, nl] = [q.trim().toUpperCase(), q.trim().toLowerCase()]
  const hits = nl ? opts.filter((o) => `${o.label}\0${o.value}`.toLowerCase().includes(nl)) : opts
  return up && !hits.some((o) => o.value.toUpperCase() === up) ? [...hits, opt(up)] : [...hits]
}
const mergeCtrls = (st: M.FormStepView, src: readonly C[]): readonly O[] => {
  const m = new Map<S, O>()
  const put = (id: S, l: S) => id && !m.has(id) && m.set(id, opt(id, l))
  src.forEach((c) => c.controlId && m.set(c.controlId, opt(c.controlId, c.label)))
  st.actions.forEach((a) => put(a.controlId, a.title))
  st.returnControlIds.forEach((id) => put(id, id))
  return [...m.values()]
}
const spn = (t: S, m?: ReturnType<typeof css>) => <span mix={m}>{t}</span>
const rowS = (...xs: RN[]) => <span mix={fxCss}>{xs}</span>
const mono = (t?: S) => (t ? <code mix={monoCss}>{t}</code> : null)
const box = (m: ReturnType<typeof css>, ...xs: RN[]) => <div mix={m}>{xs}</div>
const tf = (id: S, label: S, value: S, disabled: B, onChange: (s: S) => void, hint?: S) => (
  <Tf {...{ id, label, value, disabled, hint, onChange }} />
)
const sw = (id: S, label: S, checked: B, disabled: B, onChange: (b: B) => void) => (
  <Sw {...{ id, label, checked, disabled, onChange }} />
)
type LfA = readonly [S, S, S, B, (q: S) => Promise<readonly O[]>, (s: S) => void]
const lf = ([id, label, value, disabled, onSearch, onChange]: LfA, o?: readonly O[]) => {
  const options = o ?? (value ? [opt(value)] : [])
  return <Lf {...{ key: id, id, label, value, disabled, options, onSearch, onChange }} />
}
const mkEm = (fn: (xs: readonly WirePatch[]) => void) => (xs: readonly WirePatch[]) =>
  xs.length ? fn(xs) : undefined
const mkSec =
  (bag: Set<S>, inv: B, pre: S, r: () => void) =>
  (k: S, title: S, summary: readonly P.InspectorFact[], body: RN) => {
    const onToggle = () => (bag.has(k) ? bag.delete(k) : bag.add(k), r())
    const cfg = { id: pre + k, title, summary, expanded: inv !== bag.has(k), onToggle, body }
    return P.renderInspectorSection(cfg)
  }
const pageFacts = (sf: M.FormStepFlags): P.InspectorFact[] => [
  sf.pageSize && sf.pageSize > 0 ? `Page size ${sf.pageSize}` : '',
  sf.maxPageSize && sf.maxPageSize > 0 ? `Max ${sf.maxPageSize} rows` : '',
  sf.outputType ?? '',
  sf.queryObjectName ? `Query ${sf.queryObjectName}` : '',
]
type Mv = (i: N, o: -1 | 1) => void
type Ops<R> = readonly [(r: R) => RN, (r: R, i: N) => RN, () => void, (i: N) => void, Mv?]
function rList<R>(c: Ctx, meta: S, rows: readonly R[], [sum, ed, add, rm, mv]: Ops<R>) {
  const [id = '', emptyText = '', addLabel = '', removeLabel = ''] = meta.split('|')
  const { ro: readOnly, s } = c
  const setR = (i?: N) => s.upd(() => (i === undefined ? s.open.delete(id) : s.open.set(id, i)))
  const onRemove = (i: N) => {
    const cur = s.open.get(id)
    setR(cur !== undefined && cur !== i ? cur - Number(cur > i) : undefined)
    rm(i)
  }
  const onAdd = () => ((setR(rows.length), add()), undefined)
  const onMove = mv ? (i: N, o: -1 | 1) => ((setR(i + o), mv(i, o)), undefined) : undefined
  const p1 = { id, rows, renderSummary: sum, renderEditor: ed, emptyText, addLabel, removeLabel }
  const p2 = { readOnly, expandedIndex: s.open.get(id), onExpandedChange: setR }
  return P.renderRowList({ ...p1, ...p2, onAdd, onRemove, onMove })
}
function targetSec({ raw, ro, cl, v, st, si, em, s }: Ctx): RN {
  const ed = (k: S) => (v.isFlat ? isWirePathEditable('form_request', k) : v.editableFlags.appOID)
  const pt = (u: Parameters<typeof M.patchFormStepTarget>[2]) =>
    em(M.patchFormStepTarget(raw, si, u))
  const srchA = async (q: S) => filtOpts(APPS, q)
  const srchF = async (q: S) => {
    const a = st.application || q.trim()
    const xs = cl && a ? await cl.getApplicationForms(a) : []
    when(a, () => s.fc.set(a.toUpperCase(), xs))
    const opts = xs.map((f) => opt(sfrm(f.formName, a), f.title))
    return filtOpts(opts, q)
  }
  const srchV = async (q: S) => {
    const a = st.application || q.trim()
    const xs = cl && a ? await cl.getApplicationVersions(a) : []
    const opts = xs.map((x) => opt(x.version, x.title))
    return filtOpts(opts, q)
  }
  const onF = (formName: S) => {
    const xs = s.fc.get(st.application.toUpperCase()) ?? []
    const t = xs.find((f) => sfrm(f.formName, st.application) === formName)?.title
    pt({ formName, ...(t ? { formTitle: t } : {}) })
  }
  const [onA, onV] = [(application: S) => pt({ application }), (version: S) => pt({ version })]
  const children = [
    lf(['fr-app', 'Application', st.application, ro || !ed('application'), srchA, onA]),
    lf(['fr-form', 'Form', st.formName, ro || !ed('formName'), srchF, onF]),
    lf(['fr-ver', 'Version', st.version, ro || !v.editableFlags.version, srchV, onV]),
    st.formTitle.trim() ? box(gap4, spn('Form title', lblCss), spn(st.formTitle, valCss)) : null,
  ]
  return P.renderEditorTargetBand({ ariaLabel: 'Selected form target', children })
}
type PV = (u: Parameters<typeof M.patchFormActionValue>[3]) => void
function valBox(a: M.FormActionView, i: N, kind: VK, vD: B, onK: (n: VK) => void, pv: PV) {
  const mk = (value: VK, label: S): UI.SegmentedOption<VK> => ({ value, label, disabled: vD })
  const options = [mk('input', 'From an input'), mk('fixed', 'Fixed value')]
  const sv = (k: 'input' | 'default' | 'literal') => (x: S) =>
    pv(k === 'input' ? { kind: k, input: x } : { kind: k, value: x })
  const hasD = a.defaultValueShape !== 'none'
  const dTf = hasD ? tf(`fr-ad-${i}`, 'Default value', a.defaultValue, vD, sv('default')) : null
  const inTf = tf(`fr-ai-${i}`, 'Input name', a.input, vD, sv('input'))
  const fxTf = tf(`fr-av-${i}`, 'Fixed value', a.value || a.defaultValue, vD, sv('literal'))
  const sg = <Seg {...{ role: 'group', ariaLabel: 'Value', value: kind, options, onChange: onK }} />
  return box(gap4, spn('Value', lblCss), sg, ...(kind === 'input' ? [inTf, dTf] : [fxTf]))
}
function actSec(c: Ctx, ctrls: readonly O[]): RN {
  const { raw, ro, cl, v, st, si, em, s } = c
  const [cD, vD] = [ro || !v.editableFlags.actionControlId, ro || !v.editableFlags.actionValue]
  const fk = formKey(st)
  const sum = (a: M.FormActionView) => rowS(spn(M.formatFormActionSentence(a)), mono(a.controlId))
  const ed = (a: M.FormActionView, i: N) => {
    const rk = `${si}:${a.rawIndex}`
    const kind = s.vk.get(rk) ?? (!a.input && (a.value || a.defaultValue) ? 'fixed' : 'input')
    const friendly = M.FORM_ACTION_FRIENDLY_LABELS[a.action] ?? (a.action || 'Saved')
    const has = !a.controlId || ctrls.some((o) => o.value === a.controlId)
    const opts = has ? ctrls : [opt(a.controlId, a.title), ...ctrls]
    const srchC = async (q: S) => {
      const got = cl && fk ? await cl.getFormSpecs(fk, st.version || 'ZJDE0001') : []
      got.forEach((x) => s.cm.set(x.controlId, x))
      return filtOpts(got.length ? got.map((x) => opt(x.controlId, x.label)) : opts, q)
    }
    const onC = (controlId: S) => {
      const title = s.cm.get(controlId)?.label
      em(M.patchFormActionControl(raw, si, i, { controlId, ...(title ? { title } : {}) }))
    }
    const pv: PV = (u) => em(M.patchFormActionValue(raw, si, i, u))
    const onK = (n: VK) => {
      s.upd(() => s.vk.set(rk, n))
      when(n === 'fixed' && a.input, () => pv({ kind: 'input', input: '' }))
    }
    const actTf = <Tf {...{ id: `fr-aa-${i}`, label: 'Action', value: friendly, ...RO_A }} />
    const onMap = (x: S) => em(M.patchFormActionMappedTo(raw, si, i, x))
    return [
      lf([`fr-ac-${i}`, 'Control', a.controlId, cD, srchC, onC], opts),
      box(gap4, actTf, mono(a.action)),
      valBox(a, i, kind, vD, onK, pv),
      tf(`fr-am-${i}`, 'Save the result to', a.mappedTo, ro, onMap),
    ]
  }
  const add = () => em(M.patchInsertFormAction(raw, si, {}))
  const rm = (i: N) => em(M.patchDeleteFormAction(raw, si, i))
  const mv: Mv = (i, o) => em(M.patchMoveFormAction(raw, si, i, i + o))
  const m = 'fr-act|This form runs no actions|Add action|Remove action'
  return rList(c, m, st.actions, [sum, ed, add, rm, mv])
}
function retSec({ raw, ro, cl, v, st, si, em, s }: Ctx, ctrls: readonly O[]): RN {
  const [sel, dis] = [new Set(st.returnControlIds), ro || !v.editableFlags.returnControlIDs]
  const errH = "Couldn't load form controls from JD Edwards"
  const errB = s.sp.err ? <Banner tone="warning" headline={errH} guidance={s.sp.err} /> : null
  const row = ({ value: id, label }: O, i: N) => {
    const onChange = (ck: B) => em(M.patchToggleReturnControl(raw, si, id, ck))
    const p = { id: `fr-rc-${i}`, label, checked: sel.has(id), disabled: dis, onChange }
    const tag = mono(label !== id ? id : '')
    return <div {...{ key: id, mix: retRowCss }}>{[<Checkbox {...p} />, tag]}</div>
  }
  let why = 'Choose a form to select values to return'
  if (st.application || st.formName) {
    why =
      cl?.mode === 'offline'
        ? "This form's controls aren't available in sample data"
        : 'No form controls loaded for this form yet'
  }
  const empty = <p mix={subCss}>{why}</p>
  return box(gap8, errB, ...(ctrls.length ? ctrls.map(row) : [empty]))
}
function icSec(c: Ctx): RN {
  const { raw, ro, st, si, em } = c
  const sum = (ic: M.FormInterconnectView) => {
    const lbl = ic.name || ic.id || 'Untitled value'
    const rhs = ic.input ? `from ${ic.input}` : ic.value || ic.defaultValue
    return rowS(spn(lbl), rhs ? spn(rhs, subCss) : null, mono(ic.name ? ic.id : ''))
  }
  const ed = (ic: M.FormInterconnectView, i: N) =>
    IC_F.map(([k, l, o]) => {
      const fk = k as 'id' | 'name' | 'input' | 'value' | 'defaultValue'
      const ch = (x: S) => em(M.patchFormInterconnectField(raw, si, i, fk, o ? x || undefined : x))
      return tf(`fr-ic-${k}-${i}`, l, ic[fk], ro, ch)
    })
  const add = () => em(M.patchInsertFormInterconnect(raw, si, {}))
  const rm = (i: N) => em(M.patchDeleteFormInterconnect(raw, si, i))
  const m = 'fr-ic|No values passed to the next form|Add value|Remove value'
  return rList(c, m, st.interconnects, [sum, ed, add, rm])
}
function FormRequestDetail(h: Handle<FormRequestDetailProps>) {
  const s = mkSt(() => requestRender(h))
  const sec = mkSec(s.closed, true, 'fr-', () => requestRender(h))
  const sync = (cl: Cl | undefined, st: M.FormStepView, hasProp: B) => {
    const [sp, key] = [s.sp, formKey(st)]
    if (hasProp || !cl || !key) {
      const rst = { key: '', cl, rows: [], err: undefined, seq: sp.seq + 1 }
      when(sp.key || sp.err, () => Object.assign(sp, rst))
    } else if (key !== sp.key || cl !== sp.cl) {
      const cur = ++sp.seq
      Object.assign(sp, { key, cl, rows: [], err: undefined })
      h.queueTask(() => {
        const done = (r: readonly C[], err?: S) =>
          !h.signal.aborted && sp.seq === cur && s.upd(() => Object.assign(sp, { rows: r, err }))
        const onE = (e: unknown) => done([], e instanceof Error ? e.message : String(e))
        const ver = st.version || 'ZJDE0001'
        when(!h.signal.aborted, () => cl.getFormSpecs(key, ver).then(done, onE))
      })
    }
  }
  return () => {
    const { rawSnapshot: raw, readOnly: ro, studioClient: cl, formControls, onPatchWire } = h.props
    const [si, v] = [h.props.stepIndex ?? 0, h.props.view ?? M.readFormRequestModel(raw)]
    const st = v.forms[si]
    if (!st) {
      return <p mix={subCss}>Select a form to edit its actions and options</p>
    }
    sync(cl, st, formControls !== undefined)
    const src = formControls ?? s.sp.rows
    src.forEach((x) => s.cm.set(x.controlId, x))
    const [ctrls, em] = [mergeCtrls(st, src), mkEm(onPatchWire)]
    const ctx: Ctx = { raw, ro, cl, v, st, si, em, s }
    const tSum = [formKey(st) || st.application, st.version].filter(Boolean).join('_')
    const cnt = (xs: readonly unknown[], noun: S) => [{ count: xs.length, noun }]
    const secs = [
      sec('form-sec', 'Form', tSum ? [tSum] : [], targetSec(ctx)),
      sec('act-sec', 'Actions, in run order', cnt(st.actions, 'action'), actSec(ctx, ctrls)),
      sec('ret-sec', 'Returned values', cnt(st.returnControlIds, 'value'), retSec(ctx, ctrls)),
      sec('ic-sec', 'Values passed to the next form', cnt(st.interconnects, 'value'), icSec(ctx)),
    ]
    return <div {...{ 'data-form-request-detail': '', mix: colCss }}>{secs}</div>
  }
}
function FormRequestMoreOptions(h: Handle<MoreP>) {
  const sec = mkSec(new Set<S>(), false, 'fr-m-', () => requestRender(h))
  return () => {
    const [raw, ro, si] = [h.props.rawSnapshot, h.props.readOnly, h.props.stepIndex ?? 0]
    const [v, em] = [h.props.view ?? M.readFormRequestModel(raw), mkEm(h.props.onPatchWire)]
    const st = v.forms[si]
    const fSec = (k: S, t: S, defs: readonly T3[], bag: Rec, set: (f: S) => (b: B) => void) => {
      const sum = defs.flatMap(([f, , s]) => (bag[f] === true ? [s] : []))
      const mk = ([f, l]: T3) => sw(`fr-m-${k}-${f}`, l, bag[f] === true, ro, set(f))
      return sec(k, t, sum, box(moreCss, ...defs.map(mk)))
    }
    const setR = (k: S) => (b: B) => em(M.patchFormRootFlag(raw, k as keyof M.FormRootFlags, b))
    const reqSec = fSec('req', 'Request', REQ_F, v.rootFlags, setR)
    if (!st) {
      return <div data-form-request-more="">{reqSec}</div>
    }
    const sf = st.flags
    const setF = <K extends keyof M.FormStepFlags>(k: K, val: M.FormStepFlags[K]) =>
      em(M.patchFormStepFlag(raw, si, k, val))
    const setB = (k: S) => (b: B) => setF(k as keyof M.FormStepFlags, b)
    const numTf = (id: S, label: S, k: 'pageSize' | 'maxPageSize' | 'cacheTime', hint?: S) => {
      const ch = (x: S) => {
        const n = x.trim() ? Number(x.trim()) : undefined
        when(n === undefined || Number.isFinite(n), () => setF(k, n))
      }
      const p1 = { id: `fr-m-${id}`, type: 'number' as const, min: 0, label, disabled: ro, hint }
      return <Tf {...p1} value={sf[k] === undefined ? '' : String(sf[k])} onChange={ch} />
    }
    const txt = (id: S, label: S, k: 'outputType' | 'queryObjectName', hint?: S) =>
      tf(`fr-m-${id}`, label, sf[k] ?? '', ro, (x) => setF(k, x.trim() || undefined), hint)
    const pBody = box(
      moreCss,
      numTf('ps', 'Rows per page', 'pageSize'),
      numTf('mp', 'Most rows to return', 'maxPageSize'),
      txt('ot', 'Output type', 'outputType', 'Leave blank for the server default'),
      txt('qo', 'Saved query', 'queryObjectName'),
    )
    const ct = sf.cacheTime && sf.cacheTime > 0 ? `Cached (${sf.cacheTime}s)` : 'Cached'
    const cSw = sw('fr-m-ac', 'Cache results', sf.allowCache === true, ro, setB('allowCache'))
    const cHint = 'Seconds to keep cached results'
    const cBody = box(moreCss, cSw, numTf('ct', 'Cache for', 'cacheTime', cHint))
    const secs = [
      reqSec,
      fSec('form', 'This form', STEP_F, sf, setB),
      sec('page', 'Rows and paging', pageFacts(sf), pBody),
      sec('cache', 'Caching', sf.allowCache === true ? [ct] : [], cBody),
    ]
    return <div data-form-request-more="">{secs}</div>
  }
}
export const renderFormRequestDetail = (p: FormRequestDetailProps) => <FormRequestDetail {...p} />
export const renderFormRequestMoreOptions = (p: MoreP) => <FormRequestMoreOptions {...p} />
const g1 = { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', minWidth: 0 } as const
const [colCss, gap8, gap4] = [css(g1), css({ ...g1, gap: '8px' }), css({ ...g1, gap: '4px' })]
const fx = { display: 'flex', alignItems: 'center', gap: '8px' } as const
const fxCss = css({ ...fx, flexWrap: 'wrap' })
const lblCss = css({ fontSize: T.xs, fontWeight: 600, color: CL.textSecondary })
const valCss = css({ ...fx, fontSize: T.sm, color: CL.text, minHeight: density.rowHeight })
const subCss = css({ margin: 0, fontSize: T.xs, color: CL.textSecondary })
const monoCss = css({ margin: 0, fontSize: T.xxs, color: CL.textSecondary, fontFamily: font.mono })
const retB = { ...fx, justifyContent: 'space-between', minHeight: density.rowHeight }
const retRowCss = css({ ...retB, borderBottom: `1px solid ${CL.border}` })
const cols = 'repeat(auto-fit, minmax(220px, 1fr))'
const moreCss = css({ ...g1, gridTemplateColumns: cols, gap: '12px' })
