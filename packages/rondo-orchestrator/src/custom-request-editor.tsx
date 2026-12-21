import { css, type Handle, type RemixNode as RN } from 'remix/component'
import * as UI from '@tamesystems/rondo-ui'
import * as P from './component-editor-primitives.tsx'
import * as M from './custom-request-model.ts'
import { extractKeptAsSavedEntries, type WirePatch } from './graph-ir.ts'
import { GroovyCodeEditor } from './GroovyCodeEditor.tsx'

type S = string
type N = number
type B = boolean
type Rec = Readonly<Record<S, unknown>>
type Emit = (patches: readonly WirePatch[]) => void
type Groups = readonly UI.SelectOptionGroup[]
type LStatus = 'idle' | 'loading' | 'ready' | 'error'
type Loader = (objectName: S, functionName: S) => Promise<void>
type ListK = 'in' | 'out' | 'bp' | 'br'
type Mode = M.CustomRequestMode
type V = M.CustomRequestView
type Opt = CustomBsfnOption
type Lk = { s: LStatus; k: S; fn?: Loader | undefined; e?: S | undefined; q: N }
export interface CustomBsfnOption {
  readonly objectName: S
  readonly functionName: S
  readonly description?: S | undefined
  readonly dataStructureName?: S | undefined
}
export interface CustomBsfnLookupState {
  readonly status: LStatus
  readonly error?: S | undefined
  readonly onRetry?: (() => void) | undefined
}
export interface CustomRequestEditorProps {
  readonly rawSnapshot: Rec
  readonly readOnly?: B | undefined
  readonly canReserve?: B | undefined
  readonly onReserve?: (() => void) | undefined
  readonly environment?: S | undefined
  readonly offline?: B | undefined
  readonly scriptRuntimeAvailability?: P.ScriptRuntimeAvailability | undefined
  readonly valueOptions?: Groups | undefined
  readonly bsfnOptions?: readonly Opt[] | undefined
  readonly onSearchBusinessFunctions?: ((q: S) => Promise<readonly Opt[]>) | undefined
  readonly onLoadBsfnParameters?: Loader | undefined
  readonly bsfnLookupState?: CustomBsfnLookupState | undefined
  readonly onPatchWire: Emit
}
const mkSt = (rr: () => void) => ({
  open: new Map<ListK, N>(),
  flags: new Set<S>(),
  pend: undefined as Mode | undefined,
  choice: undefined as Mode | undefined,
  remote: [] as readonly Opt[],
  lk: { s: 'idle', k: '', q: 0 } as Lk,
  upd: (f: () => void) => (f(), rr()),
})
type St = ReturnType<typeof mkSt>
type Ctx = { p: CustomRequestEditorProps; raw: Rec; v: V; act: Mode; ro: B; em: Emit; st: St }
const { Banner, Button: Btn, color: C, Field, font, Icon, LookupField: Lf, requestRender } = UI
const { Select, SelectField, StatusBadge, SwitchField: Sw, TextField: Tf, typeScale: T } = UI
const FAIL_G =
  "Showing the parameters saved in this request. Parameters added on the server won't appear"
const CFG: Record<ListK, S> = {
  in: 'custom-script-inputs|Inputs|input|No script inputs yet|Add input|Remove input||name:Name|input:From:1|defaultValue:Default value',
  out: 'custom-script-outputs|Outputs|output|No outputs yet|Add output|Remove output||output:Output|variableName:Save as|headerColumn:Header column',
  bp: 'custom-bsfn-params|Parameters|parameter|No parameters yet|Add parameter|Remove parameter||name:Parameter|controlID:Control ID|type:Type|input:From:1|defaultValue:Default value',
  br: 'custom-bsfn-returns|Values to keep|value|No values kept yet|Add value|Remove value||title:Parameter|controlID:Control ID|type:Type|variable:Variable name',
}
const spn = (t: S, m?: ReturnType<typeof css>) => <span mix={m}>{t}</span>
const box = (m: ReturnType<typeof css>, ...xs: RN[]) => <div mix={m}>{xs}</div>
const str = (r: Rec, f: S) => (typeof r[f] === 'string' ? r[f] : '')
const tog = (st: St, k: S) => st.upd(() => (st.flags.has(k) ? st.flags.delete(k) : st.flags.add(k)))
const btn = (v: UI.ButtonVariant, l: S, onPress: () => void, ariaExpanded?: B) => (
  <Btn {...{ variant: v, size: 'sm' as const, ariaExpanded, onPress }}>{l}</Btn>
)
const hasExcl = (v: V) => {
  const b = v.objectName || v.functionName || v.dataStructureName || v.bsfnInputs.length
  const s = v.groovyMethod.trim() || v.attributesToSet.length || v.outputs.length
  return Boolean(b || v.bsfnReturnControls.length) !== Boolean(s)
}
const { patchInsertCustomInput: iIn, patchInsertCustomOutput: iOut } = M
const { patchInsertBsfnInput: iBp, patchInsertBsfnReturn: iBr } = M
const { patchDeleteCustomInput: dIn, patchDeleteCustomOutput: dOut } = M
const { patchDeleteBsfnInput: dBp, patchDeleteBsfnReturn: dBr } = M
const INS = { in: iIn, out: iOut, bp: iBp, br: iBr } as const
const DEL = { in: dIn, out: dOut, bp: dBp, br: dBr } as const
const optKey = (a: readonly Opt[], o: Opt) => {
  const dup = o.functionName && a.some((x) => x !== o && x.objectName === o.objectName)
  return dup ? `${o.objectName}/${o.functionName}` : o.objectName
}
function fieldEl(a: [S, S, S, B], groups: Groups | undefined, onChange: (s: S) => void) {
  const [id, label, value, disabled] = a
  if (!groups?.length) {
    return <Tf {...{ id, label, value, disabled, onChange }} />
  }
  const hit = groups.some((g) => g.options.some((o) => o.value === value))
  const miss = Boolean(value.trim() && !hit)
  const options = miss ? [{ value, label: `${value} (missing)` }] : undefined
  const s1 = { id, value, options, groups, disabled, onChange }
  const sel = <Select {...s1} placeholder={value ? undefined : 'Choose a value'} />
  const bdg = <StatusBadge tone="danger" icon="alert" label="Missing source" />
  return box(col4Css, <Field {...{ id, label }}>{sel}</Field>, miss ? <div>{bdg}</div> : null)
}
function rowSum(k: ListK, r: Rec): RN {
  const s = (f: S) => str(r, f)
  const [i, d, asV] = [s('input'), s('defaultValue'), (f: S) => (s(f) ? `as ${s(f)}` : '')]
  const m = [i && `from ${i}`, d && `default ${d}`].filter(Boolean).join(' · ')
  const map: Record<ListK, readonly [S, S, S, S]> = {
    in: [s('name') || 'Unnamed input', '', '', m],
    out: [s('output') || 'Unnamed output', s('headerColumn'), '', asV('variableName')],
    bp: [s('name') || 'Unnamed parameter', s('controlID'), s('type'), m],
    br: [s('title') || 'Unnamed value', s('controlID'), s('type'), asV('variable')],
  }
  const [t, m1, m2, tail] = map[k]
  const cd = (c: S) => (c ? <code mix={monoCss}>{c}</code> : null)
  return <span mix={fxCss}>{[spn(t), cd(m1), cd(m2), tail ? spn(tail, subCss) : null]}</span>
}
function rowOp(k: ListK, r: Rec, i: N, f?: S, x = ''): readonly WirePatch[] {
  if (f === undefined) {
    return i < 0 ? INS[k](r) : DEL[k](r, i)
  }
  if (k === 'in') {
    return M.patchCustomInputField(r, i, f as M.CustomInputFieldKey, x)
  }
  if (k === 'out') {
    return M.patchCustomOutputField(r, i, f as M.CustomOutputFieldKey, x)
  }
  return k === 'bp'
    ? M.patchBsfnInputField(r, i, f as M.CustomBsfnInputFieldKey, x)
    : M.patchBsfnReturnField(r, i, f as M.CustomBsfnReturnFieldKey, x)
}
function listSec(k: ListK, { p, raw, v, ro: readOnly, em, st }: Ctx): RN {
  const [mPart = '', fPart = ''] = CFG[k].split('||')
  const [id = '', title = '', noun = '', emptyText = '', add = '', rm = ''] = mPart.split('|')
  const rMap = { in: v.attributesToSet, out: v.outputs, bp: v.bsfnInputs, br: v.bsfnReturnControls }
  const rows: readonly Rec[] = rMap[k]
  const setO = (i?: N) => st.upd(() => (i === undefined ? st.open.delete(k) : st.open.set(k, i)))
  const onAdd = () => (setO(rows.length), em(rowOp(k, raw, -1)))
  const onRemove = (i: N) => {
    const c = st.open.get(k)
    setO(c === undefined || c === i ? undefined : c - Number(c > i))
    em(rowOp(k, raw, i))
  }
  const renderEditor = (r: Rec, i: N) =>
    fPart.split('|').map((sp) => {
      const [f = '', lbl = '', uv] = sp.split(':')
      const a: [S, S, S, B] = [`custom-${k}-${f}-${i}`, lbl, str(r, f), readOnly]
      const el = fieldEl(a, uv ? p.valueOptions : undefined, (x: S) => em(rowOp(k, raw, i, f, x)))
      return <div {...{ key: f, mix: min0Css }}>{el}</div>
    })
  const [expandedIndex, ck] = [st.open.get(k), `c:${k}`]
  const p1 = { id, rows, renderSummary: (r: Rec) => rowSum(k, r), renderEditor, emptyText }
  const p2 = { addLabel: add, removeLabel: rm, readOnly, onAdd, onRemove, expandedIndex }
  const body = P.renderRowList({ ...p1, ...p2, onExpandedChange: setO })
  const s1 = { id: `custom-sec-${k}`, title, summary: [{ count: rows.length, noun }] }
  const s2 = { expanded: !st.flags.has(ck), onToggle: () => tog(st, ck), body }
  return P.renderInspectorSection({ ...s1, ...s2 })
}
function buildBsfnOpts(all: readonly Opt[], v: V) {
  const [byKey, opts] = [new Map<S, Opt>(), [] as UI.SelectOption[]]
  let activeVal = v.objectName
  for (const o of all) {
    const key = optKey(all, o)
    if (!byKey.has(key)) {
      byKey.set(key, o)
      opts.push({ value: key, label: o.description || o.functionName || o.objectName })
    }
    if (o.objectName === v.objectName && (!v.functionName || o.functionName === v.functionName)) {
      activeVal = key
    }
  }
  if (v.objectName && !byKey.has(activeVal)) {
    opts.push({ value: v.objectName, label: v.functionName || v.objectName })
  }
  return { opts, byKey, activeVal }
}
function renderTarget({ p, raw, v, act, ro, em, st }: Ctx): RN {
  if (act === 'script') {
    const options = M.formatScriptLanguageOptions(p.scriptRuntimeAvailability, v.scriptLanguage)
    const onChange = (l: S) => em(M.patchCustomScriptLanguage(raw, l))
    const a = { id: 'custom-script-language', label: 'Language', options, onChange }
    const [value, disabled] = [v.scriptLanguage || 'groovy', ro || !v.editableFlags.scriptLanguage]
    const el = <SelectField {...a} {...{ value, disabled }} />
    return P.renderEditorTargetBand({ ariaLabel: 'Script settings', children: el })
  }
  const { opts, byKey, activeVal } = buildBsfnOpts([...(p.bsfnOptions ?? []), ...st.remote], v)
  const srch = p.onSearchBusinessFunctions
  const onSearch = srch
    ? async (q: S) => ((st.remote = await srch(q)), buildBsfnOpts(st.remote, v).opts)
    : undefined
  const onPick = (val: S) => {
    const h = byKey.get(val)
    const ds = h?.dataStructureName
    const b = h ? { objectName: h.objectName, functionName: h.functionName } : { objectName: val }
    const hitP = ds === undefined ? b : { ...b, dataStructureName: ds }
    const pt = val ? hitP : { objectName: '', functionName: '', dataStructureName: '' }
    em(M.patchCustomBsfnTarget(raw, pt))
  }
  const l1 = { id: 'custom-bsfn-object', label: 'Business function', value: activeVal }
  const l2 = { options: opts, disabled: ro || !v.editableFlags.objectName, onSearch }
  const f1 = { id: 'custom-bsfn-function', label: 'Function', value: v.functionName }
  const onFn = (x: S) => em(M.patchCustomBsfnTarget(raw, { functionName: x }))
  const fnEl = <Tf key="f" {...f1} disabled={ro || !v.editableFlags.functionName} onChange={onFn} />
  const dsTxt = spn(v.dataStructureName || 'Not set', v.dataStructureName ? monoValCss : subCss)
  const dsP = { key: 'd', 'data-bsfn-data-structure': '', mix: col4Css }
  const dsEl = <div {...dsP}>{[spn('Data structure', lblCss), dsTxt]}</div>
  const kids = [<Lf key="o" {...l1} {...l2} onChange={onPick} />, fnEl, dsEl]
  return P.renderEditorTargetBand({ ariaLabel: 'Business function target', children: kids })
}
function statusBody(s: LStatus, off: B, obj: S, env: S): RN {
  if (s === 'loading') {
    const ic = <Icon key="i" name="loader" size={14} color={C.textSecondary} />
    return [ic, spn('Checking against JD Edwards…')]
  }
  if (off) {
    return <StatusBadge tone="neutral" icon="info" label="Sample data" />
  }
  return s === 'ready' && obj ? spn(`Loaded from ${env}`) : null
}
function renderWork(ctx: Ctx, s: LStatus, err: S | undefined): RN {
  const { p, raw, v, act, ro, em, st } = ctx
  if (act === 'script') {
    const onChange = (x: S) =>
      !ro && v.editableFlags.groovyMethod ? em(M.patchCustomGroovyMethod(raw, x)) : undefined
    const c1 = { id: 'custom-groovy-method', mode: 'custom_request' as const, onChange }
    const code = <GroovyCodeEditor {...c1} label="Custom script" value={v.groovyMethod} />
    const panes = [box(min0Css, code), box(scriptSideCss, listSec('in', ctx), listSec('out', ctx))]
    return <div {...{ 'data-custom-script': '', mix: scriptGridCss }}>{panes}</div>
  }
  const env = p.environment?.trim() || 'JD Edwards'
  const [sb, show] = [statusBody(s, p.offline === true, v.objectName, env), st.flags.has('err')]
  const bErr = btn('ghost', `${show ? 'Hide' : 'Show'} error details`, () => tog(st, 'err'), show)
  const pre = show ? <pre mix={errCss}>{err}</pre> : null
  const errBox = s === 'error' && err ? box(col4Css, <div>{bErr}</div>, pre) : null
  const stEl = <div {...{ 'data-bsfn-lookup-status': s, mix: stCss }}>{sb}</div>
  const kids = [stEl, errBox, listSec('bp', ctx), listSec('br', ctx)]
  return <div {...{ 'data-custom-bsfn': '', mix: col8Css }}>{kids}</div>
}
function renderChrome(ctx: Ctx, s: LStatus, retry?: () => void) {
  const { p, raw, v, act, ro, em, st } = ctx
  const tgt = v.functionName || v.objectName
  const headline = `Couldn't load parameters${tgt ? ` for ${tgt}` : ''} from JD Edwards`
  const action = retry ? btn('secondary', 'Try again', retry) : undefined
  const bP = { tone: 'warning' as const, headline, guidance: FAIL_G, action }
  const failB = s === 'error' ? <Banner {...bP} /> : null
  const [lg, av] = [v.scriptLanguage || undefined, p.scriptRuntimeAvailability]
  const n1 = act === 'script' ? P.renderScriptRuntimeNotice(lg, av) : failB
  const roP = { editable: !ro, canReserve: p.canReserve, onReserve: p.onReserve }
  const notices = [n1, P.renderEditorReadOnlyBanner(roP)]
  const mk = (value: Mode, label: S, hint: S) => ({ value, label, disabled: ro, hint })
  const h1 = 'Run a Groovy, JRuby or Jython script on the server'
  const h2 = 'Call a JD Edwards business function with mapped parameters'
  const options = [mk('script', 'Script', h1), mk('business_function', 'Business function', h2)]
  const setM = (c: Mode | undefined, ps: readonly WirePatch[]) => {
    st.upd(() => ((st.choice = c), (st.pend = undefined)))
    em(ps)
  }
  const onChange = (next: Mode) => {
    if (ro || next === act) {
      return
    }
    const pl = M.planCustomModeSwitch(raw, next)
    return pl.needsConfirmation ? st.upd(() => (st.pend = next)) : setM(next, pl.patches)
  }
  const m1 = { id: 'custom-mode', ariaLabel: 'Custom request mode', activeValue: act, options }
  const modeBar = P.renderEditorModeBar<Mode>({ ...m1, onChange })
  const pl = st.pend !== undefined ? M.planCustomModeSwitch(raw, st.pend) : undefined
  const onCancel = () => st.upd(() => (st.pend = undefined))
  const onConfirm = () => setM(st.pend, pl?.patches ?? [])
  const modal = pl?.needsConfirmation
    ? P.renderModeSwitchConfirmModal({ open: true, ...pl, onCancel, onConfirm })
    : undefined
  const swP = { id: 'custom-csv-has-headers', label: 'The input is a CSV with a header row' }
  const onCsv = (ck: B) => em(M.patchCustomCsvHasHeaders(raw, ck))
  const body = <Sw {...swP} checked={v.csvHasHeaders === true} disabled={ro} onChange={onCsv} />
  const m1Cfg = { id: 'custom-more-options', title: 'More options', expanded: st.flags.has('more') }
  const m2Cfg = { summary: v.csvHasHeaders ? ['CSV has headers'] : [], body }
  const m3Cfg = { ...m1Cfg, ...m2Cfg, onToggle: () => tog(st, 'more') }
  const more = act === 'script' ? P.renderInspectorSection(m3Cfg) : undefined
  return { notices, modeBar, modal, moreOptions: more }
}

/** Native §6.6 Custom Request component editor (Script and Business function modes). */
export function CustomRequestEditor(handle: Handle<CustomRequestEditorProps>) {
  const st = mkSt(() => requestRender(handle))
  function loadParams(fn: Loader, obj: S, func: S, k: S): void {
    const q = ++st.lk.q
    st.lk = { s: 'loading', k, fn, q }
    st.flags.delete('err')
    const live = () => !handle.signal.aborted && st.lk.q === q
    const done = (s: LStatus, e?: S) => live() && st.upd(() => (st.lk = { ...st.lk, s, e }))
    const onErr = (e: unknown) => done('error', e instanceof Error ? e.message : String(e))
    handle.queueTask(() => {
      if (live()) {
        void fn(obj, func).then(() => done('ready'), onErr)
      }
    })
  }
  function syncLk(p: CustomRequestEditorProps, act: Mode, v: V): S {
    const k = act === 'business_function' && v.objectName ? `${v.objectName}|${v.functionName}` : ''
    if (!p.bsfnLookupState && p.onLoadBsfnParameters && k) {
      if (k !== st.lk.k || p.onLoadBsfnParameters !== st.lk.fn) {
        loadParams(p.onLoadBsfnParameters, v.objectName, v.functionName, k)
      }
    } else if (!k && (st.lk.k || st.lk.s !== 'idle')) {
      st.lk = { s: 'idle', k: '', q: st.lk.q + 1 }
    }
    return k
  }
  return () => {
    const p = handle.props
    const [raw, ro] = [p.rawSnapshot, p.readOnly === true]
    const v = M.readCustomRequestModel(raw)
    const [excl, em]: [B, Emit] = [hasExcl(v), (xs) => (xs.length ? p.onPatchWire(xs) : undefined)]
    st.choice = excl ? undefined : st.choice
    const act: Mode = excl ? v.mode : (st.choice ?? v.mode)
    st.pend = st.pend !== undefined && (act === st.pend || ro) ? undefined : st.pend
    const ctx: Ctx = { p, raw, v, act, ro, em, st }
    const [k, lfn] = [syncLk(p, act, v), p.onLoadBsfnParameters]
    const onR = () => lfn && st.upd(() => loadParams(lfn, v.objectName, v.functionName, k))
    const onRetry = lfn && k ? onR : undefined
    const lk = p.bsfnLookupState ?? { status: st.lk.s, error: st.lk.e, onRetry }
    const [chrome, target] = [renderChrome(ctx, lk.status, lk.onRetry), renderTarget(ctx)]
    const work = renderWork(ctx, lk.status, lk.error)
    const keptEntries = extractKeptAsSavedEntries('custom_request', raw)
    return P.renderComponentEditorSurface({ ...chrome, target, work, keptEntries })
  }
}

const g1 = { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', minWidth: 0 } as const
const [q720, b1] = ['@container (max-width: 720px)', `1px solid ${C.border}`] as const
const [subB, col] = [{ fontSize: T.xs, color: C.textSecondary }, (gap: S) => css({ ...g1, gap })]
const [min0Css, col4Css, col8Css] = [css({ minWidth: 0 }), col('4px'), col('8px')]
const fxCss = css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' })
const [lblCss, subCss] = [css({ ...subB, fontWeight: 600 }), css({ ...subB, margin: 0 })]
const mf = (fontSize: S, clr: S) => css({ fontFamily: font.mono, fontSize, color: clr })
const [monoCss, monoValCss] = [mf(T.xxs, C.textSecondary), mf(T.sm, C.text)]
const stCss = css({ ...subB, display: 'flex', alignItems: 'center', gap: '4px', minHeight: '20px' })
const errB = { margin: 0, padding: '8px', background: C.surfaceSubtle, fontFamily: font.mono }
const errCss = css({ ...errB, fontSize: T.xs, color: C.text, whiteSpace: 'pre-wrap' })
const g2 = { ...g1, gridTemplateColumns: 'minmax(0, 1fr) minmax(240px, 320px)', gap: '16px' }
const scriptGridCss = css({ ...g2, alignItems: 'start', [q720]: g1 })
const sideB = { minWidth: 0, borderInlineStart: b1, paddingInlineStart: '16px' }
const st0 = { borderInlineStart: 'none', borderTop: b1, paddingInlineStart: 0, paddingTop: '16px' }
const scriptSideCss = css({ ...sideB, [q720]: st0 })
