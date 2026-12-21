import { css, type Handle, type RemixNode as RN } from 'remix/component'
import * as UI from '@tamesystems/rondo-ui'
import * as P from './component-editor-primitives.tsx'
import { extractKeptAsSavedEntries, type WirePatch } from './graph-ir.ts'
import * as M from './report-editor-model.ts'

type S = string
type N = number
type B = boolean
type Rec = Readonly<Record<S, unknown>>
type Opt = UI.SelectOption
type Srch = (q: S) => Promise<readonly Opt[]>
export interface ReportOption {
  readonly reportName: S
  readonly description?: S | undefined
}
export interface ReportLookupState {
  readonly status: 'idle' | 'loading' | 'ready' | 'error'
  readonly error?: S | undefined
  readonly onRetry?: (() => void) | undefined
}
export interface ReportEditorProps {
  readonly rawSnapshot: Rec
  readonly readOnly?: B | undefined
  readonly canReserve?: B | undefined
  readonly onReserve?: (() => void) | undefined
  readonly environment?: S | undefined
  readonly offline?: B | undefined
  readonly valueOptions?: readonly UI.SelectOptionGroup[] | undefined
  readonly reportOptions?: readonly (ReportOption | Opt)[] | undefined
  readonly versionOptions?: readonly Opt[] | undefined
  readonly onSearchReports?: ((query: S) => Promise<readonly (ReportOption | Opt)[]>) | undefined
  readonly onSearchVersions?: ((reportName: S, query: S) => Promise<readonly Opt[]>) | undefined
  readonly reportLookupState?: ReportLookupState | undefined
  readonly onPatchWire: (patches: readonly WirePatch[]) => void
}
const mkSt = (rr: () => void) => ({
  open: { ri: undefined as N | undefined, lang: undefined as N | undefined },
  flags: new Set<S>(),
  pend: undefined as M.ReportEditorMode | undefined,
  rRep: [] as readonly Opt[],
  rVer: [] as readonly Opt[],
  lk: { s: 'idle' as ReportLookupState['status'], q: '', err: undefined as S | undefined, seq: 0 },
  upd: (fn: () => void) => (fn(), rr()),
})
type St = ReturnType<typeof mkSt>
type Emit = (patches: readonly WirePatch[]) => void
type Ctx = { p: ReportEditorProps; raw: Rec; v: M.ReportEditorView; ro: B; em: Emit; st: St }
const { Banner, Button: Btn, color: C, Field, font, LookupField: Lf, requestRender } = UI
const { Select, StatusBadge, SwitchField: Sw, TextField: Tf, typeScale: T } = UI
const FAIL_H = "Couldn't load reports from JD Edwards"
const FAIL_G = 'Showing the saved report settings. Enter report and version names directly'
const DL_HINT = 'Always on when downloading an existing report'
const RUN_HINT = 'Launch the report on JD Edwards and optionally wait for its output'
const DL_MODE_HINT = 'Download output from a report job that already ran'
const RI_M =
  'report-ri-values|Values passed to the report|value|No values passed to this report yet|Add value|Remove value'
const LG_M =
  'report-languages|Languages|language|No report languages yet|Add language|Remove language'
const P_TXT = 'printer:Printer|orientation:Orientation|paperType:Paper'
const P_SW = 'printImmediate:Print immediately|saveCSV:Save CSV|savePDL:Save PDL'
const pairs = <K extends S>(s: S) => s.split('|').map((x) => x.split(':') as [K, S])
const rowSpan = (...xs: RN[]) => <span mix={fxCss}>{xs}</span>
const box = (m: ReturnType<typeof css>, ...xs: RN[]) => <div mix={m}>{xs}</div>
const spn = (t: S, m?: ReturnType<typeof css>) => <span mix={m}>{t}</span>
const codeOr = (v: S, e: S) => (v ? <code mix={monoCss}>{v}</code> : spn(e, subCss))
const tog = (st: St, k: S) => st.upd(() => (st.flags.has(k) ? st.flags.delete(k) : st.flags.add(k)))
const shO = (c: N | undefined, rm: N) =>
  c === undefined || c === rm ? undefined : c - Number(c > rm)
const btn = (v: UI.ButtonVariant, l: S, onPress: () => void, ariaExpanded?: B) => (
  <Btn {...{ variant: v, size: 'sm' as const, ariaExpanded, onPress }}>{l}</Btn>
)
const tf = (id: S, label: S, value: S, disabled: B, onChange: (s: S) => void, key?: S) => (
  <Tf {...{ key, id, label, value, disabled, onChange }} />
)
const sw = (id: S, label: S, checked: B, disabled: B, onChange: (b: B) => void, hint?: S) => (
  <Sw {...{ id, label, checked, disabled, hint, onChange }} />
)
type SwSpec = [S, S, B | undefined, B, (r: Rec, b: B) => readonly WirePatch[], (S | undefined)?]
const bSw = (c: Ctx, a: SwSpec) =>
  sw(a[0], a[1], a[2] === true, a[3], (b) => c.em(a[4](c.raw, b)), a[5])
const tFld = (c: Ctx, id: S, l: S, v: S, dis: B, f: (r: Rec, s: S) => readonly WirePatch[]) =>
  tf(id, l, v, dis, (x) => c.em(f(c.raw, x)))
const normOpt = (o: ReportOption | Opt): Opt =>
  'reportName' in o ? { value: o.reportName, label: o.description || o.reportName } : o
const addOpt = (opts: readonly Opt[], q: S, ci = false): readonly Opt[] => {
  const t = q.trim()
  const has = (o: Opt) => (ci ? o.value.toLowerCase() === t.toLowerCase() : o.value === t)
  return t && !opts.some(has) ? [...opts, { value: t, label: t }] : opts
}
const fltOpts = (opts: readonly Opt[], q: S): readonly Opt[] => {
  const nl = q.trim().toLowerCase()
  const hit = (o: Opt) => o.label.toLowerCase().includes(nl) || o.value.toLowerCase().includes(nl)
  return addOpt(nl ? opts.filter(hit) : opts, q, true)
}
const errText = (e: unknown): S => (e instanceof Error ? e.message : String(e))
function sec(st: St, k: S, title: S, sum: readonly P.InspectorFact[], body: RN, def = false) {
  const expanded = def ? !st.flags.has(`c:${k}`) : st.flags.has(`o:${k}`)
  const onToggle = () => tog(st, `${def ? 'c' : 'o'}:${k}`)
  const cfg = { id: `report-sec-${k}`, title, summary: sum, expanded, onToggle, body }
  return P.renderInspectorSection(cfg)
}
function valPick(c: Ctx, id: S, label: S, val: S, dis: B, onCh: (s: S) => void) {
  const grps = c.p.valueOptions
  if (!grps?.length) {
    return tf(id, label, val, dis, onCh)
  }
  const miss = Boolean(val.trim() && !grps.some((g) => g.options.some((o) => o.value === val)))
  const options = miss ? [{ value: val, label: `${val} (missing)` }] : undefined
  const s1 = { id, value: val, options, groups: grps, disabled: dis, onChange: onCh }
  const sel = <Select {...s1} placeholder={val ? undefined : 'Choose a value'} />
  const bdg = <StatusBadge tone="danger" icon="alert" label="Missing source" />
  return box(col4Css, <Field {...{ id, label }}>{sel}</Field>, miss ? <div>{bdg}</div> : null)
}
function renderNotices({ p, ro, st }: Ctx, lk: ReportLookupState): readonly RN[] {
  const show = st.flags.has('err')
  const action = lk.onRetry ? btn('secondary', 'Try again', lk.onRetry) : undefined
  const bErr = btn('ghost', `${show ? 'Hide' : 'Show'} error details`, () => tog(st, 'err'), show)
  const pre = show ? <pre mix={errCss}>{lk.error}</pre> : null
  const errBox = lk.error ? box(col4Css, <div>{bErr}</div>, pre) : null
  const bP = { tone: 'warning' as const, headline: FAIL_H, guidance: FAIL_G, action }
  const failN = lk.status === 'error' ? box(col4Css, <Banner {...bP} />, errBox) : null
  const roP = { editable: !ro, canReserve: p.canReserve, onReserve: p.onReserve }
  return [failN, P.renderEditorReadOnlyBanner(roP)]
}
function renderTarget(c: Ctx, fail: B, sRep: Srch, sVer: Srch): RN {
  const { p, raw, v, ro, em, st } = c
  const [rD, vD] = [ro || !v.editableFlags.reportName, ro || !v.editableFlags.reportVersion]
  const onR = (x: S) => em(M.patchReportName(raw, x))
  const onV = (x: S) => em(M.patchReportVersion(raw, x))
  const rO = addOpt([...(p.reportOptions ?? []).map(normOpt), ...st.rRep], v.reportName)
  const vO = addOpt([...(p.versionOptions ?? []), ...st.rVer], v.reportVersion)
  const lk = (k: 'r' | 'v', a: [S, S, S, B, (s: S) => void], options: readonly Opt[], s: Srch) => {
    const [id, label, value, disabled, onChange] = a
    if (fail) {
      return tf(id, label, value, disabled, onChange)
    }
    const dp = k === 'r' ? { 'data-report-lookup': '' } : { 'data-version-lookup': '' }
    const lP = { id, label, value, disabled, onChange, options, onSearch: s }
    return <div {...{ ...dp, mix: monoOptCss }}>{<Lf {...lP} />}</div>
  }
  const rep = lk('r', ['report-name', 'Report', v.reportName, rD, onR], rO, sRep)
  const ver = v.allowVars
    ? valPick(c, 'report-version', 'Version', v.reportVersion, vD, onV)
    : lk('v', ['report-version', 'Version', v.reportVersion, vD, onV], vO, sVer)
  const { patchReportAllowVars: pAv, patchReportFireAndForget: pFf } = M
  const pDl = M.patchReportDownloadImmediately
  const [avL, fL] = ['Take the version from a value', "Don't wait for it to finish"]
  const [dL, isDl] = ['Download the output when it finishes', v.mode === 'download']
  const vSw = bSw(c, ['report-allow-vars', avL, v.allowVars, ro, pAv])
  const [fD, fC] = [ro || !v.editableFlags.fireAndForget, v.fireAndForget]
  const fSw = v.mode === 'run' ? bSw(c, ['report-fire-and-forget', fL, fC, fD, pFf]) : null
  const [dC, dH] = [isDl || v.downloadImmediately === true, isDl ? DL_HINT : undefined]
  const dSw = bSw(c, ['report-download-immediately', dL, dC, ro || isDl, pDl, dH])
  const kids = [rep, box(col8Css, ver, vSw), fSw, dSw]
  return P.renderEditorTargetBand({ ariaLabel: 'Report target', children: kids })
}
function renderMode({ raw, v, ro, em, st }: Ctx) {
  const options: readonly P.EditorModeOption<M.ReportEditorMode>[] = [
    { value: 'run', label: 'Run a report', disabled: ro, hint: RUN_HINT },
    { value: 'download', label: 'Download an existing report', disabled: ro, hint: DL_MODE_HINT },
  ]
  const onChange = (next: M.ReportEditorMode) => {
    const plan = ro || next === v.mode ? undefined : M.planReportModeSwitch(raw, next)
    if (!plan?.patches.length) {
      return
    }
    st.upd(() => (st.pend = plan.needsConfirmation ? next : undefined))
    if (!plan.needsConfirmation) {
      em(plan.patches)
    }
  }
  const m1 = { id: 'report-mode', ariaLabel: 'Report mode', activeValue: v.mode, options, onChange }
  const plan = st.pend !== undefined ? M.planReportModeSwitch(raw, st.pend) : undefined
  const onCancel = () => st.upd(() => (st.pend = undefined))
  const onConfirm = () => (st.upd(() => (st.pend = undefined)), em(plan?.patches ?? []))
  const mCfg = plan?.needsConfirmation ? { open: true, ...plan, onCancel, onConfirm } : undefined
  const modal = mCfg ? P.renderModeSwitchConfirmModal(mCfg) : undefined
  return { modeBar: P.renderEditorModeBar(m1), modal }
}
type Ops<R> = {
  sum: (r: R) => RN
  ed: (r: R, i: N) => RN
  add: () => void
  mv: (i: N, o: -1 | 1) => void
  rm: (i: N) => void
}
function rowSec<R>(c: Ctx, k: 'ri' | 'lang', meta: S, rows: readonly R[], o: Ops<R>, def = false) {
  const [id = '', title = '', noun = '', emptyText = '', addLabel = '', removeLabel = ''] =
    meta.split('|')
  const { ro: readOnly, st } = c
  const setO = (i?: N) => st.upd(() => (st.open[k] = i))
  const onAdd = () => (setO(rows.length), o.add())
  const onMove = (i: N, d: -1 | 1) => (setO(i + d), o.mv(i, d))
  const onRemove = (i: N) => (setO(shO(st.open[k], i)), o.rm(i))
  const p1 = { id, rows, renderSummary: o.sum, renderEditor: o.ed, emptyText, addLabel }
  const p2 = { removeLabel, readOnly, expandedIndex: st.open[k], onExpandedChange: setO }
  const body = P.renderRowList({ ...p1, ...p2, onAdd, onMove, onRemove })
  return sec(st, k, title, [{ count: rows.length, noun }], body, def)
}
function renderPrint({ raw, v, ro, em, st }: Ctx): RN {
  const [po, pOpt] = [v.printOptions, M.patchReportPrintOption]
  const onCp = (x: S) => {
    const n = x.trim() === '' ? undefined : Number(x)
    return n === undefined || Number.isFinite(n) ? em(pOpt(raw, 'numberCopies', n)) : undefined
  }
  const tx = pairs<'printer' | 'orientation' | 'paperType'>(P_TXT).map(([k, l]) =>
    tf(`report-print-${k}`, l, po[k], ro, (x) => em(pOpt(raw, k, x))),
  )
  const cP = { id: 'report-print-copies', label: 'Copies', type: 'number' as const, min: 0 }
  const cV = po.numberCopies === undefined ? '' : String(po.numberCopies)
  const cpTf = <Tf {...cP} step={1} value={cV} disabled={ro} onChange={onCp} />
  const swPairs = pairs<'printImmediate' | 'saveCSV' | 'savePDL'>(P_SW)
  const sws = swPairs.map(([k, l]) =>
    sw(`report-print-${k}`, l, po[k] === true, ro, (b) => em(pOpt(raw, k, b))),
  )
  const nCp = po.numberCopies ?? 0
  const cp: P.InspectorFact = nCp > 0 ? { count: nCp, noun: { one: 'copy', other: 'copies' } } : ''
  const sF = swPairs.map(([k, l]) => (po[k] ? l : ''))
  const body = box(col12Css, box(gridCss, tx[0], cpTf, tx[1], tx[2]), box(col8Css, ...sws))
  return sec(st, 'print', 'Printing', [po.printer, cp, po.orientation, po.paperType, ...sF], body)
}
function renderLogging(c: Ctx): RN {
  const { v, ro, st } = c
  const lg = v.logging
  const { patchReportJdeLog: pL, patchReportJdeDebugLog: pD, patchReportLoggingLevel: pLv } = M
  const lFact = lg.reportLoggingLevel ? `Level ${lg.reportLoggingLevel}` : ''
  const sum = [lg.jdeLog ? 'Report log' : '', lg.jdeDebugLog ? 'Debug log' : '', lFact]
  const s1 = bSw(c, ['report-jde-log', 'Write the report log', lg.jdeLog, ro, pL])
  const s2 = bSw(c, ['report-jde-debug-log', 'Write the debug log', lg.jdeDebugLog, ro, pD])
  const lvl = tFld(c, 'report-logging-level', 'Level', lg.reportLoggingLevel, ro, pLv)
  return sec(st, 'log', 'Logging', sum, box(col8Css, s1, s2, lvl))
}
function renderMore(c: Ctx): RN {
  const { v, ro, st } = c
  const [pO, pQ] = [M.patchReportOverrideJobQueue, M.patchReportJobQueue]
  const [pK, pW] = [M.patchReportKeepTempFiles, M.patchReportOverwriteFile]
  const [ojqD, jqD] = [ro || !v.editableFlags.overrideJobQueue, ro || !v.editableFlags.jobQueue]
  const [l1, l2, l3] = ['Override job queue', 'Keep temporary files', 'Overwrite existing files']
  const qS = v.jobQueue ? `Queue ${v.jobQueue}` : (v.overrideJobQueue && l1) || ''
  const sum = [qS, v.keepTempFiles ? l2 : '', v.overwriteFile ? l3 : '']
  const s1 = bSw(c, ['report-override-queue', l1, v.overrideJobQueue, ojqD, pO])
  const jq = tFld(c, 'report-job-queue', 'Job queue', v.jobQueue, jqD, pQ)
  const s2 = bSw(c, ['report-keep-temp', l2, v.keepTempFiles, ro, pK])
  const s3 = bSw(c, ['report-overwrite-file', l3, v.overwriteFile, ro, pW])
  return sec(st, 'more', 'More options', sum, box(col8Css, s1, jq, s2, s3))
}
function renderWork(ctx: Ctx): RN {
  const { p, raw, v, ro, em } = ctx
  const riF = (i: N, f: M.ReportRiValueFieldKey) => (x: S) =>
    em(M.patchReportRiValueField(raw, i, f, x))
  const riOps: Ops<M.ReportRiValueView> = {
    sum: (r) => rowSpan(codeOr(r.id, 'Unnamed value'), r.value ? spn(r.value) : null),
    ed: (r, i) => [
      tf(`report-ri-id-${i}`, 'ID', r.id, ro, riF(i, 'id'), 'id'),
      tf(`report-ri-val-${i}`, 'Value', r.value, ro, riF(i, 'value'), 'val'),
    ],
    add: () => em(M.patchInsertReportRiValue(raw)),
    mv: (i, o) => em(M.patchMoveReportRiValue(raw, i, i + o)),
    rm: (i) => em(M.patchDeleteReportRiValue(raw, i)),
  }
  const lgOps: Ops<M.ReportLanguageView> = {
    sum: (r) => rowSpan(spn(`${r.index + 1}`, numCss), codeOr(r.language, 'Unnamed language')),
    ed: (r, i) => {
      const onLg = (x: S) => em(M.patchReportLanguage(raw, i, x))
      return tf(`report-lang-${i}`, 'Language', r.language, ro, onLg)
    },
    add: () => em(M.patchInsertReportLanguage(raw, '')),
    mv: (i, o) => em(M.patchMoveReportLanguage(raw, i, i + o)),
    rm: (i) => em(M.patchDeleteReportLanguage(raw, i)),
  }
  const offB = p.offline
    ? box(fxCss, <StatusBadge tone="neutral" icon="info" label="Sample data" />)
    : null
  const [r1, r2] = [
    rowSec(ctx, 'ri', RI_M, v.riValues, riOps, true),
    rowSec(ctx, 'lang', LG_M, v.biReportLanguages, lgOps),
  ]
  const kids = [offB, r1, renderPrint(ctx), renderLogging(ctx), r2]
  return <div {...{ 'data-report-editor': '', mix: col0Css }}>{kids}</div>
}
/** Native §6.9 Report component editor built on the shared 5-band surface. */
export function ReportEditor(handle: Handle<ReportEditorProps>) {
  const st = mkSt(() => requestRender(handle))
  function runRep(fn: NonNullable<ReportEditorProps['onSearchReports']>, q: S) {
    const [seq, tr] = [++st.lk.seq, q.trim()]
    st.lk = { s: 'loading', q: tr, err: undefined, seq }
    const live = () => !handle.signal.aborted && st.lk.seq === seq
    const onOk = (xs: readonly (ReportOption | Opt)[]) => {
      const found = xs.map(normOpt)
      const done = () => (
        (st.rRep = found),
        st.flags.delete('err'),
        (st.lk = { s: 'ready', q: tr, err: undefined, seq })
      )
      return (live() && st.upd(done), addOpt(found, tr, true))
    }
    const onErr = (e: unknown): never => {
      if (live()) {
        st.upd(() => (st.lk = { s: 'error', q: tr, err: errText(e), seq }))
      }
      throw e
    }
    return fn(tr).then(onOk, onErr)
  }
  return () => {
    const p = handle.props
    const [raw, ro] = [p.rawSnapshot, p.readOnly === true]
    const v = M.readReportEditorModel(raw)
    const em: Emit = (xs) => (xs.length > 0 ? p.onPatchWire(xs) : undefined)
    st.pend = st.pend !== undefined && (v.mode === st.pend || ro) ? undefined : st.pend
    const ctx: Ctx = { p, raw, v, ro, em, st }
    const srch = p.onSearchReports
    const onFail = (e: unknown) =>
      !handle.signal.aborted && st.upd(() => (st.lk = { ...st.lk, s: 'error', err: errText(e) }))
    const onRetry = srch ? () => void runRep(srch, st.lk.q).catch(onFail) : undefined
    const lk = p.reportLookupState ?? { status: st.lk.s, error: st.lk.err, onRetry }
    const sRep: Srch = (q) =>
      srch ? runRep(srch, q) : Promise.resolve(fltOpts((p.reportOptions ?? []).map(normOpt), q))
    const [fn, vOpts] = [p.onSearchVersions, p.versionOptions ?? []]
    const sVer: Srch = (q) => {
      const tr = q.trim()
      const ok = (xs: readonly Opt[]) => (
        handle.signal.aborted || (st.rVer = xs),
        addOpt(xs, tr, true)
      )
      return fn ? fn(v.reportName, tr).then(ok) : Promise.resolve(fltOpts(vOpts, q))
    }
    const { modeBar, modal } = renderMode(ctx)
    const target = renderTarget(ctx, lk.status === 'error', sRep, sVer)
    const [notices, work, moreOptions] = [renderNotices(ctx, lk), renderWork(ctx), renderMore(ctx)]
    const keptEntries = extractKeptAsSavedEntries('report', raw)
    const sP = { notices, target, modeBar, work, moreOptions, keptEntries, modal }
    return P.renderComponentEditorSurface(sP)
  }
}
const g1 = { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', minWidth: 0 } as const
const col = (gap?: S) => css({ ...g1, ...(gap ? { gap } : {}) })
const [col0Css, col4Css, col8Css, col12Css] = [col(), col('4px'), col('8px'), col('12px')]
const gA = { ...g1, gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '8px' }
const fxB = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' } as const
const [gridCss, fxCss] = [css(gA), css(fxB)]
const subB = { fontSize: T.xs, color: C.textSecondary } as const
const [subCss, numCss] = [css(subB), css({ ...subB, fontVariantNumeric: 'tabular-nums' })]
const monoCss = css({ fontFamily: font.mono, fontSize: T.xxs, color: C.textSecondary })
const moB = { minWidth: 0, '& [role="option"] > span + span': { fontFamily: font.mono } }
const monoOptCss = css(moB)
const errB = { margin: 0, padding: '8px', background: C.surfaceSubtle, fontFamily: font.mono }
const errCss = css({ ...errB, fontSize: T.xs, color: C.text, whiteSpace: 'pre-wrap' })
