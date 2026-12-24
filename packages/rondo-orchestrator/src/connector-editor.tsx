import { css, ref, type Handle, type RemixNode as RN } from 'remix/component'
import * as UI from '@tamesystems/rondo-ui'
import { renderLockedNotice } from './KeptAsSavedSection.tsx'
import * as P from './component-editor-primitives.tsx'
import * as M from './connector-editor-model.ts'
import * as R from './connector-rest-sections.tsx'
import { extractKeptAsSavedEntries, readWirePath, type WirePatch } from './graph-ir.ts'

type S = string
type B = boolean
type Rec = Readonly<Record<S, unknown>>
type O = UI.SelectOption
type Mode = M.ConnectorModeId
type AS = 'idle' | 'loading' | 'ready' | 'offline' | 'error'
type Slot = { s: AS; n: number; k: S; d?: unknown; m?: S | undefined }
type TgtFn = (kind: 'orchestration' | 'notification', query: S) => Promise<readonly O[]>
type BaseP = Omit<R.ConnectorRestSectionsProps, 'view' | 'connectorMode'>
export interface ConnectorEditorProps extends BaseP {
  readonly canReserve?: B | undefined
  readonly onReserve?: (() => void) | undefined
  readonly offline?: B | undefined
  readonly compactSelect?: B | undefined
  readonly connectionOptions?: readonly O[] | undefined
  readonly onSearchConnections?: ((query: S) => Promise<readonly O[]>) | undefined
  readonly orchestrationOptions?: readonly O[] | undefined
  readonly notificationOptions?: readonly O[] | undefined
  readonly onSearchTargets?: TgtFn | undefined
  readonly onTestConnection?: ((connectionName: S) => Promise<S | void>) | undefined
  readonly onPreviewDatabase?: ((conn: S, statement: S) => Promise<readonly Rec[]>) | undefined
}

const { Banner, Button: Btn, color: C, font, Icon, LookupField: Lf, plural, requestRender } = UI
const { ScrollingTable, SegmentedControl: Seg, SwitchField: Sw, TextAreaField, TextField: Tf } = UI
const T = UI.typeScale
const CALL_OPTIONS = [
  ['orchestration', 'An orchestration'],
  ['notification', 'A notification'],
] as const
const FTP_OPTIONS = [
  ['send', 'Send a file'],
  ['receive', 'Receive a file'],
  ['list', 'List a folder'],
] as const
const HINTS: Record<Mode | M.ConnectorFtpActionId, S> = {
  orchestration: 'Call an orchestration or notification',
  rest: 'Call an HTTP or REST endpoint',
  openApi: 'Call an operation from an OpenAPI definition',
  database: 'Run a SQL statement on a database connection',
  ftp: 'Send, receive, or list files over FTP or SFTP',
  send: 'Upload a file from this server to the file server',
  receive: 'Download a file from the file server',
  list: 'List files in a folder on the file server',
}
const MUTATION_WARNING =
  'This statement changes data. It runs only when an orchestration calls this connector'
type ListLabels = [id: S, empty: S, add: S, remove: S, noun: S]
const LISTS: Record<LK, ListLabels> = {
  inputs: ['conn-in', 'No inputs to send yet', 'Add input', 'Remove input', 'input'],
  outputs: ['conn-out', 'No values kept yet', 'Add value', 'Remove value', 'value'],
  parameters: ['conn-dbp', 'No parameters yet', 'Add parameter', 'Remove parameter', 'parameter'],
  resultColumns: ['conn-dbc', 'No result columns yet', 'Add column', 'Remove column', 'column'],
}
type ActionLabels = [idle: S, loading: S, error: S, title: S, verb: S]
const ACTIONS: [ActionLabels, ActionLabels] = [
  ['Test connection', 'Testing connection to', "Couldn't connect to", 'Connection test', 'test'],
  [
    'Preview results from',
    'Previewing results from',
    "Couldn't preview results from",
    'Live preview',
    'preview results from',
  ],
]
const O0 = ['orchestration', 'Orchestration', 'an orchestration'] as const
const O1 = ['notification', 'Notification', 'a notification'] as const
const [P0, P1]: [Rec, Rec] = [
  { name: '', value: '' },
  { name: '', value: '', type: 'String' },
]
const O2: Rec = { output: '', variableName: '', headerColumn: '' }
const BLANKS: Record<LK, Rec> = { inputs: P0, parameters: P1, outputs: O2, resultColumns: O2 }
const sl0 = (): Slot => ({ s: 'idle', n: 0, k: '' })
const mkSt = (rr: () => void) => ({
  open: new Map<S, number>(),
  pend: undefined as Mode | undefined,
  narrow: false,
  slot: [sl0(), sl0()] as [Slot, Slot],
  upd: (f: () => void) => (f(), rr()),
})
type St = ReturnType<typeof mkSt>
type Em = (xs: readonly WirePatch[]) => void
type Ctx = { p: ConnectorEditorProps; raw: Rec; v: M.ConnectorEditorView; ro: B; em: Em; st: St }
type LK = 'inputs' | 'outputs' | 'parameters' | 'resultColumns'
type Row = M.ConnectorParamView | M.ConnectorOutputView
const isRec = (x: unknown): x is Rec => x !== null && typeof x === 'object' && !Array.isArray(x)
const okH = (x: unknown, k: S) => (typeof x === 'string' && x ? x : `Connected to ${k}`)
const fmtStr = (b: B) => (b ? 'JDE Standard' : 'Generic')
const [ifDb, orAs] = [(b: B, v: S) => (b ? v : ''), (v: S) => (v ? `as ${v}` : '')]
const cell = (x: unknown) =>
  ['string', 'number', 'boolean'].includes(typeof x) ? String(x) : (JSON.stringify(x) ?? '')
const insO = (xs: readonly O[], t: S, pre: B) =>
  pre ? [{ value: t, label: 'This server' }, ...xs] : [...xs, { value: t, label: t }]
const addO = (xs: readonly O[], v: S, pre = false) =>
  !v.trim() || xs.some((o) => o.value === v.trim()) ? xs : insO(xs, v.trim(), pre)
const sub = (t: S) => <span mix={subCss}>{t}</span>
const box = (m: ReturnType<typeof css>, ...xs: RN[]) => <div mix={m}>{xs}</div>
const setF = (c: Ctx, k: S, val: unknown) => c.em(M.patchConnectorField(c.raw, k, val))
const fSw = (c: Ctx, k: keyof M.ConnectorEditorView, label: S) => {
  const onChange = (b: B) => setF(c, k, b)
  return <Sw {...{ id: `conn-${k}`, label, checked: c.v[k] === true, disabled: c.ro, onChange }} />
}
const segBox = <X extends S>(
  a: [S, X, readonly (readonly [X, S])[], B, S],
  onChange: (v: X) => void,
  locked?: RN,
) => {
  const [l, value, spec, disabled, hint] = a
  const options = spec.map(([value, label]) => ({ value, label, disabled }))
  const el = <Seg {...{ role: 'group' as const, ariaLabel: l, value, options, onChange }} />
  return box(gap4Css, <span mix={lblCss}>{l}</span>, el, sub(hint), locked)
}
function listOf(c: Ctx, k: LK): RN {
  const [id, emptyText, addLabel, removeLabel, noun] = LISTS[k]
  const [{ raw, v, ro: readOnly, em, st }, isDb] = [c, k === 'parameters' || k === 'resultColumns']
  const { open } = st
  const setR = (i?: number) => st.upd(() => (i === undefined ? open.delete(k) : open.set(k, i)))
  const onRemove = (i: number) => {
    const cur = open.get(k)
    setR(cur !== undefined && cur !== i ? cur - Number(cur > i) : undefined)
    em(M.patchConnectorDeleteRow(raw, k, i))
  }
  const onAdd = () => (setR(v[k].length), em(M.patchConnectorInsertRow(raw, k, BLANKS[k])))
  const renderSummary = (r: Row) => {
    const [m, mono, s] =
      'name' in r
        ? [r.name, ifDb(isDb, r.type), r.value]
        : [r.output, r.headerColumn, orAs(r.variableName)]
    const elM = mono ? <code mix={monoCss}>{mono}</code> : null
    return box(fxCss, <span>{m || `Unnamed ${noun}`}</span>, elM, s ? sub(s) : null)
  }
  const renderEditor = (r: Row, i: number) => {
    const tf = (j: number, label: S, value: S, wk: S) => {
      const onChange = (s: S) => em(M.patchConnectorArrayRow(raw, k, i, { [wk]: s }))
      return <Tf {...{ id: `${id}-${i}-${j}`, label, value, disabled: readOnly, onChange }} />
    }
    if ('name' in r) {
      const cur = isDb ? readWirePath(raw, r.wirePath).value : undefined
      const rk = (ks: S, fb: S) => (isRec(cur) ? ks.split(' ').find((x) => x in cur) : fb) ?? fb
      const f1 = tf(0, 'Name', r.name, rk('name key parameter', 'name'))
      const f2 = tf(1, 'Value', r.value, rk('value defaultValue input', 'value'))
      return [f1, f2, isDb ? tf(2, 'Type', r.type, 'type') : null]
    }
    const [l1, l3] = isDb ? ['Column', 'Type'] : ['Value', 'Header column']
    const f1 = tf(0, l1, r.output, 'output')
    const f2 = tf(1, 'Save as', r.variableName, 'variableName')
    return [f1, f2, tf(2, l3, r.headerColumn, 'headerColumn')]
  }
  const p1 = { id, rows: v[k], renderSummary, renderEditor, emptyText, addLabel, removeLabel }
  const p2 = { readOnly, expandedIndex: open.get(k), onExpandedChange: setR, onAdd, onRemove }
  return P.renderRowList({ ...p1, ...p2 })
}
function asyncView(sl: Slot, a: ActionLabels, conn: S, off: B, onOk: (d: unknown) => RN): RN {
  if (sl.s === 'idle' || sl.s === 'ready') {
    return sl.s === 'ready' ? onOk(sl.d) : null
  }
  if (sl.s === 'loading') {
    const ic = <Icon name="loader" size={14} color={C.textSecondary} />
    return <div {...{ role: 'status', mix: fxCss }}>{[ic, sub(`${a[1]} ${conn}…`)]}</div>
  }
  const err = sl.s === 'error'
  const offH = `${a[3]} ${off ? 'is unavailable offline' : "isn't connected"}`
  const tone = err ? ('warning' as const) : ('info' as const)
  const guidance = sl.m ?? `Connect to JD Edwards to ${a[4]} ${conn}`
  return <Banner {...{ tone, headline: err ? `${a[2]} ${conn}` : offH, guidance }} />
}
function renderAction(c: Ctx, ix: 0 | 1, onPress: () => void, onOk: (d: unknown, conn: S) => RN) {
  const [sl, conn] = [c.st.slot[ix], c.v.connectionName || 'this connection']
  const a = ACTIONS[ix]
  const ld = sl.s === 'loading'
  const testLabel = ld ? 'Testing connection…' : a[0]
  const lbl = ix === 0 ? testLabel : `${ld ? a[1] : a[0]} ${conn}${ld ? '…' : ''}`
  const dis = ld || !c.v.connectionName
  const bP = { variant: 'secondary' as const, size: 'sm' as const, disabled: dis, onPress }
  const btn = <Btn {...bP}>{lbl}</Btn>
  const feedback = asyncView(sl, a, conn, c.p.offline === true, (d) => onOk(d, conn))
  return { btn, feedback }
}
function dbTable(rows: readonly Rec[], conn: S): RN {
  const cols = [...new Set(rows.flatMap(Object.keys))]
  const [hs, empty] = [cols.length ? cols : ['Value'], `No rows returned from ${conn}`]
  const cnt = rows.length ? plural(rows.length, 'row') : ''
  const ths = hs.map((h) => <th {...{ key: h, scope: 'col' as const }}>{h}</th>)
  const tds = (r: Rec) => cols.map((k) => <td key={k}>{cell(r[k])}</td>)
  const trs = rows.map((r, i) => <tr {...{ key: i, 'data-row': '' }}>{tds(r)}</tr>)
  const r0 = <tr>{<td {...{ colSpan: hs.length, mix: subCss }}>{empty}</td>}</tr>
  const parts = [<thead>{<tr>{ths}</tr>}</thead>, <tbody>{rows.length ? trs : r0}</tbody>]
  const from = sub(`Returned from ${conn}`)
  const hdr = box(fxCss, <span mix={secCss}>Preview</span>, cnt ? sub(cnt) : null, from)
  const stP = { label: 'Preview', summary: cnt || empty, rowCount: rows.length }
  const sc = <ScrollingTable {...stP}>{<table mix={tblCss}>{parts}</table>}</ScrollingTable>
  return box(col8Css, hdr, sc)
}
function targetBand(c: Ctx, runTest: () => void): RN {
  const { p, raw, v, ro, em } = c
  const [allowL, sc] = [v.mode === 'orchestration', p.onSearchConnections]
  const okL = (q: S) => allowL && (!q || 'this server local'.includes(q))
  const onSearch =
    sc && ((q: S) => sc(q).then((r) => (okL(q.trim().toLowerCase()) ? addO(r, 'LOCAL', true) : r)))
  const base = allowL ? addO(p.connectionOptions ?? [], 'LOCAL', true) : (p.connectionOptions ?? [])
  const [options, disabled] = [addO(base, v.connectionName), ro || !v.editableFlags.connectionName]
  const { btn, feedback } = renderAction(c, 0, runTest, (x, k) => (
    <Banner tone="success" headline={okH(x, k)} />
  ))
  const onChange = (x: S) => em(M.patchConnectorConnection(raw, x))
  const lfP = { id: 'conn-target-connection', label: 'Connection', value: v.connectionName }
  const lf = <Lf key="c" {...lfP} {...{ options, disabled, onSearch, onChange }} />
  const row = box(actRowCss, fSw(c, 'useConnectionSecurity', 'Use connection sign-in'), btn)
  const status = feedback ? box(targetFeedbackCss, feedback) : null
  return P.renderEditorTargetBand({
    ariaLabel: 'Connector target',
    children: [lf, row, status],
  })
}
function modeBarOf(c: Ctx): RN {
  const { p, raw, v, ro, em, st } = c
  const locked = !v.editableFlags.connectionType
  const [dis, L] = [ro || locked, M.CONNECTOR_MODE_LABELS]
  const mk = (m: Mode) => ({ value: m, label: L[m], disabled: dis, hint: HINTS[m] })
  const trailing = locked ? renderLockedNotice('Connection type') : undefined
  const apply = (next: Mode) => {
    const plan = M.planConnectorModeSwitch(raw, next)
    st.upd(() => (st.pend = plan.needsConfirmation ? next : undefined))
    em(plan.needsConfirmation ? [] : plan.patches)
  }
  const onChange = (next: Mode) => (dis || next === v.mode ? undefined : apply(next))
  const compactSelect = p.compactSelect ?? st.narrow
  const p0 = { id: 'conn-mode', ariaLabel: 'This connector calls', fullWidth: true }
  const p1 = { ...p0, compactSelect, trailing }
  const p2 = { activeValue: v.mode, options: (Object.keys(L) as Mode[]).map(mk), onChange }
  return P.renderEditorModeBar<Mode>({ ...p1, ...p2 })
}
function orchMode(c: Ctx): RN {
  const { p, v, ro } = c
  const [epDis, isNtf] = [ro || !v.editableFlags.endpointType, v.isNotification]
  const [cVal, tLbl, cNoun] = isNtf ? O1 : O0
  const opts0 = (isNtf ? p.notificationOptions : p.orchestrationOptions) ?? []
  const callLock = v.editableFlags.endpointType ? null : renderLockedNotice('Call type')
  const callBox = segBox(
    ['Call', cVal, CALL_OPTIONS, epDis, `Call ${cNoun}`],
    () => undefined,
    callLock,
  )
  const stg = p.onSearchTargets
  const onSearch = stg ? (q: S) => stg(cVal, q) : undefined
  const t1 = { id: 'conn-orch-target', label: tLbl, value: v.endpointOMWObjectName }
  const t2 = { options: addO(opts0, v.endpointOMWObjectName), disabled: ro, onSearch }
  const fStr = typeof v.inputFormat === 'string' ? v.inputFormat.trim() : ''
  const fOn = v.inputFormat === true || (fStr !== '' && !/^(?:false|generic)$/i.test(fStr))
  const onThr = (s: S) => {
    const n = s.trim() ? Number(s.trim()) : undefined
    return n === undefined || (Number.isInteger(n) && n >= 1) ? setF(c, 'numberThreads', n) : 0
  }
  const thr1 = { id: 'conn-orch-thr', label: 'Run up to', hint: 'Number of calls to run at a time' }
  const thr2 = { type: 'number' as const, min: 1, value: String(v.numberThreads ?? '') }
  const pane = (l: S, m: typeof col8Css, k: LK) => (
    <div {...{ 'aria-label': l, mix: m }}>{[<span mix={secCss}>{l}</span>, listOf(c, k)]}</div>
  )
  const onObj = (s: S) => setF(c, 'endpointOMWObjectName', s.trim() || undefined)
  const top = box(gridCss, callBox, <Lf {...t1} {...t2} onChange={onObj} />)
  const onFmt = (b: B) => setF(c, 'inputFormat', typeof v.inputFormat === 'string' ? fmtStr(b) : b)
  const fmtP = { id: 'conn-orch-fmt', label: 'Send all inputs as one object', checked: fOn }
  const ffSw = fSw(c, 'fireAndForget', "Don't wait for it to finish")
  const thrTf = <Tf {...thr1} {...thr2} disabled={ro} onChange={onThr} />
  const opts = box(gridCss, <Sw {...fmtP} disabled={ro} onChange={onFmt} />, ffSw, thrTf)
  const p1 = pane('Inputs to send', col8Css, 'inputs')
  const p2 = pane('Values to keep', paneDivCss, 'outputs')
  const lists = <div {...{ 'data-orch-lists': '', mix: split2Css }}>{[p1, p2]}</div>
  return box(col12Css, top, opts, lists)
}
function dbMode(c: Ctx, runPrev: () => void): RN {
  const { raw, v, ro, st } = c
  const cr = readWirePath(raw, v.basePath).value
  const useSql = isRec(cr) && 'sqlStatement' in cr && !('statement' in cr)
  const warn = <Banner tone="warning" headline={MUTATION_WARNING} />
  const isRead = M.classifyDatabaseStatement(v.statement) === 'read'
  const preview = isRead
    ? renderAction(c, 1, runPrev, (r, k) => dbTable(r as readonly Rec[], k))
    : null
  const action = preview ? box(col8Css, <div>{preview.btn}</div>, preview.feedback) : warn
  const taP = { id: 'conn-db-sql', label: 'Statement', rows: 5, value: v.statement, disabled: ro }
  const onSql = (s: S) => setF(c, useSql ? 'sqlStatement' : 'statement', s)
  const sqlBody = box(col12Css, box(monoTaCss, <TextAreaField {...taP} onChange={onSql} />), action)
  const sec = (k: S, title: S, body: RN, summary: readonly P.InspectorFact[] = []) => {
    const id = `conn-db-${k}`
    const onToggle = () => st.upd(() => (st.open.has(id) ? st.open.delete(id) : st.open.set(id, 1)))
    const cfg = { id, title, summary, expanded: !st.open.has(id), onToggle, body }
    return P.renderInspectorSection(cfg)
  }
  const rSec = (k: LK, t: S, noun: S) => sec(k, t, listOf(c, k), [{ count: v[k].length, noun }])
  const [s1, s2] = [sec('sql', 'Statement', sqlBody), rSec('parameters', 'Parameters', 'parameter')]
  return <div>{[s1, s2, rSec('resultColumns', 'Result columns', 'column')]}</div>
}
function ftpMode(c: Ctx): RN {
  const { raw, v, ro, em } = c
  const onAct = (n: M.ConnectorFtpActionId) => em(M.patchConnectorFtpAction(raw, n))
  const act = segBox(['Action', v.ftpAction, FTP_OPTIONS, ro, HINTS[v.ftpAction]], onAct)
  const fTf = (k: 'sourceFileName' | 'targetFileName', label: S) => {
    const onChange = (s: S) => setF(c, k, s)
    return <Tf {...{ id: `conn-${k}`, label, value: v[k], disabled: ro, onChange }} />
  }
  const s1 = fSw(c, 'useTempLocation', 'Use the temporary folder')
  const s2 = fSw(c, 'removeFile', 'Remove the file after the transfer')
  const s3 = fSw(c, 'csvHeaders', 'The file is a CSV with a header row')
  const [src, tgt] = [fTf('sourceFileName', 'Source file'), fTf('targetFileName', 'Target file')]
  return box(col12Css, act, box(gridCss, src, tgt), box(col8Css, s1, s2, s3))
}
const MODES = { orchestration: orchMode, database: dbMode, ftp: ftpMode } as const

/** Multi-mode §6.5 Connector component editor shell (5-band surface, Target, Mode, 5 modes). */
export function ConnectorEditor(handle: Handle<ConnectorEditorProps>) {
  const st = mkSt(() => requestRender(handle))
  const measureRef = ref((el: HTMLDivElement, signal: AbortSignal) => {
    const isN = () => el.clientWidth > 0 && el.clientWidth < 520
    const sync = () => (isN() !== st.narrow ? st.upd(() => (st.narrow = !st.narrow)) : 0)
    sync()
    UI.observeResize(el, signal, sync)
  })
  return () => {
    const p = handle.props
    const [raw, ro, off] = [p.rawSnapshot, p.readOnly === true, p.offline === true]
    const v = M.readConnectorEditorModel(raw)
    const em: Em = (xs) => (xs.length > 0 ? p.onPatchWire(xs) : undefined)
    const c: Ctx = { p, raw, v, ro, em, st }
    st.pend = ro || !v.editableFlags.connectionType || v.mode === st.pend ? undefined : st.pend
    const rst = (i: 0 | 1, k: S, f = false) =>
      st.slot[i].k !== k || f ? (st.slot[i] = { s: 'idle', n: st.slot[i].n + 1, k }) : undefined
    rst(0, v.connectionName)
    rst(1, `${v.connectionName}\0${v.statement}`, v.statementClassification !== 'read')
    const run = (i: 0 | 1, fn?: () => Promise<unknown>) => {
      const sl = st.slot[i]
      const set = (s: AS, d?: unknown, m?: S) => st.upd(() => Object.assign(sl, { s, d, m }))
      if (off || !fn) {
        return set('offline')
      }
      const n = ++sl.n
      set('loading')
      const ok = () => !handle.signal.aborted && n === sl.n
      const onErr = (e: unknown) =>
        ok() && set('error', undefined, e instanceof Error ? e.message : String(e))
      void fn().then((d) => ok() && set('ready', d), onErr)
    }
    const [fnT, fnP] = [p.onTestConnection, p.onPreviewDatabase]
    const runTest = () => run(0, fnT && (() => fnT(v.connectionName)))
    const pFn = fnP && (() => fnP(v.connectionName, v.statement))
    const runPrev = () => (M.classifyDatabaseStatement(v.statement) === 'read' ? run(1, pFn) : 0)
    const work =
      v.mode === 'rest' || v.mode === 'openApi'
        ? R.renderConnectorRestSections({ ...p, view: v, connectorMode: v.mode, readOnly: ro })
        : MODES[v.mode](c, runPrev)
    const plan = st.pend !== undefined ? M.planConnectorModeSwitch(raw, st.pend) : undefined
    const onCancel = () => st.upd(() => (st.pend = undefined))
    const onConfirm = () => (onCancel(), em(plan?.patches ?? []))
    const modal = plan?.needsConfirmation
      ? P.renderModeSwitchConfirmModal({ open: true, ...plan, onCancel, onConfirm })
      : undefined
    const roP = { editable: !ro, canReserve: p.canReserve, onReserve: p.onReserve }
    const keptEntries = extractKeptAsSavedEntries('connector', raw)
    const s1 = { notices: [P.renderEditorReadOnlyBanner(roP)], target: targetBand(c, runTest) }
    const s2 = { modeBar: modeBarOf(c), work, keptEntries, modal }
    return <div mix={[min0Css, measureRef]}>{P.renderComponentEditorSurface({ ...s1, ...s2 })}</div>
  }
}

const g1 = { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', minWidth: 0 } as const
const [q720, b1] = ['@container (max-width: 720px)', `1px solid ${C.border}`] as const
const col = (gap: S) => css({ ...g1, gap })
const gd = (t: S, gap: S) => ({ ...g1, gridTemplateColumns: t, alignItems: 'start', gap })
const [min0Css, col12Css, col8Css] = [css({ minWidth: 0 }), col('12px'), col('8px')]
const gap4Css = col('4px')
const actRow = { display: 'flex', flexWrap: 'wrap', alignItems: 'end', alignSelf: 'end' } as const
const actRowCss = css({ ...actRow, gap: '8px 16px', minWidth: 0 })
const targetFeedbackCss = css({ gridColumn: '1 / -1', minWidth: 0 })
const gridCss = css(gd('repeat(auto-fit, minmax(180px, 1fr))', '8px'))
const split2Css = css({ ...gd('repeat(2, minmax(0, 1fr))', '16px'), [q720]: g1 })
const st0 = { borderInlineStart: 'none', borderTop: b1, paddingInlineStart: 0, paddingTop: '16px' }
const pd0 = { ...g1, gap: '8px', borderInlineStart: b1, paddingInlineStart: '16px' } as const
const paneDivCss = css({ ...pd0, [q720]: st0 })
const fxCss = css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' })
const lblCss = css({ fontSize: T.xs, fontWeight: 600, color: C.textSecondary })
const secCss = css({ fontSize: T.sm, fontWeight: 600, color: C.text })
const subCss = css({ margin: 0, fontSize: T.xs, color: C.textSecondary })
const monoCss = css({ fontFamily: font.mono, fontSize: T.xxs, color: C.textSecondary })
const monoTaCss = css({ '& textarea': { fontFamily: font.mono } })
const td = { padding: '8px 12px', borderBottom: b1, whiteSpace: 'nowrap' }
const th = { ...td, textAlign: 'start', fontWeight: 600, background: C.surfaceSubtle }
const tblP = { width: '100%', borderCollapse: 'collapse' as const, fontSize: T.xs }
const tblCss = css({ ...tblP, '& th': th, '& td': td })
