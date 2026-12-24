import { css, type Handle, type RemixNode as RN } from 'remix/component'
import * as UI from '@tamesystems/rondo-ui'
import { READ_ONLY_SAVED_NOTICE } from './KeptAsSavedSection.tsx'
import * as P from './component-editor-primitives.tsx'
import * as M from './data-request-model.ts'
import type { WirePatch } from './graph-ir.ts'

type S = string
type N = number
type B = boolean
type Rec = Readonly<Record<S, unknown>>
type RK = 'filters' | 'sort-order' | 'totals' | 'group-by'
type NK = 'pageSize' | 'maxPageSize' | 'cacheTime'
type BK = Exclude<M.DataMoreOptionKey, NK | 'outputType'>
export type DataRequestPreviewState =
  | { readonly status: 'idle' }
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly rows: readonly Rec[] }
  | { readonly status: 'offline'; readonly message?: S | undefined }
  | { readonly status: 'error'; readonly message: S }
export interface DataRequestDetailProps {
  readonly rawSnapshot: Rec
  readonly view?: M.DataRequestView | undefined
  readonly environment: S
  readonly readOnly: B
  readonly offline?: B | undefined
  readonly onPatchWire: (patches: readonly WirePatch[]) => void
  readonly onPreview?: (() => Promise<readonly Rec[]>) | undefined
  readonly previewState?: DataRequestPreviewState | undefined
  readonly columnSuggestions?: readonly S[] | undefined
}
type MoreP = Pick<DataRequestDetailProps, 'rawSnapshot' | 'view' | 'readOnly' | 'onPatchWire'> & {
  readonly expanded?: B | undefined
  readonly onToggle?: (() => void) | undefined
}
type RSt = { readonly ro: B; readonly open: Map<RK, N>; readonly setRow: (k: RK, i?: N) => void }
type Em = (xs: readonly WirePatch[]) => void
type Ctx = RSt & { raw: Rec; v: M.DataRequestView; em: Em; nc: (u: readonly S[]) => S }
type Mv = (i: N, o: -1 | 1) => void
type Ops<R> = readonly [(r: R) => RN, (r: R, i: N) => RN, () => void, (i: N) => void, Mv?]

const { Banner, Button: Btn, color: C, font, Icon, plural, typeScale: T } = UI
const { ScrollingTable, SegmentedControl: Seg, StatusBadge, SwitchField: Sw, TextField: Tf } = UI
const UNARY = new Set(['BLANK', 'NOT_BLANK'])
const [CH, OH] = ['Seconds to keep cached results', 'Leave blank for the server default'] as const
const RO = { disabled: true, readOnly: true, hint: READ_ONLY_SAVED_NOTICE } as const
const META: Record<RK, S> = {
  filters: 'dr-flt|No filters yet|Add filter|Remove filter',
  'sort-order': 'dr-srt|No sort order set|Add sort|Remove sort',
  totals: 'dr-tot|No totals yet|Add total|Remove total',
  'group-by': 'dr-grp|No group by columns yet|Add group by|Remove group by',
}

const cell = (v: unknown) =>
  ['string', 'number', 'boolean'].includes(typeof v) ? String(v) : (JSON.stringify(v) ?? '')
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e))
const put = <X,>(xs: readonly X[], i: N, x: X) => xs.map((v, j) => (j === i ? x : v))
const swap = <X,>(xs: readonly X[], i: N, o: -1 | 1) => {
  const [r, a, b] = [[...xs], xs[i], xs[i + o]]
  if (a !== undefined && b !== undefined) {
    ;[r[i], r[i + o]] = [b, a]
  }
  return r
}
const nextCol = (v: M.DataRequestView, s: readonly S[] | undefined, u: readonly S[]) =>
  [...(s ?? []), ...v.returnColumns].find((c) => c.trim() && !u.includes(c)) ??
  (v.targetName ? `${v.targetName}.COL` : 'Column')
const findOn = (v: M.DataRequestView) =>
  v.autoFind === true || String(v.findOnEntry).trim().toUpperCase() === 'TRUE'
const col = (...xs: RN[]) => <div mix={colCss}>{xs}</div>
const row = (...xs: RN[]) => <div mix={fxCss}>{xs}</div>
const box4 = (...xs: RN[]) => <div mix={gap4}>{xs}</div>
const spn = (t: S, m?: ReturnType<typeof css>) => <span mix={m}>{t}</span>
const sumRow = (m: S, sub?: S, mono?: S) => {
  const xs = [spn(m), mono ? spn(mono, monoCss) : null, sub ? spn(sub, subCss) : null]
  return <span mix={fxCss}>{xs}</span>
}
const roTf = (id: S, label: S, value: S) => <Tf {...{ id, label, value, ...RO }} />
const tf = (id: S, label: S, value: S, disabled: B, onChange: (s: S) => void, hint?: S) => (
  <Tf {...{ id, label, value, disabled, hint, onChange }} />
)
const sw = (id: S, label: S, checked: B, disabled: B, onChange: (b: B) => void) => (
  <Sw {...{ id, label, checked, disabled, onChange }} />
)
const seg = <V extends S>(l: S, value: V, spec: S, disabled: B, onChange: (v: V) => void) => {
  const options: readonly UI.SegmentedOption<V>[] = spec.split('|').map((x) => {
    const [v = '', label = ''] = x.split(':')
    return { value: v as V, label, disabled }
  })
  return <Seg {...{ role: 'group' as const, ariaLabel: l, value, options, onChange }} />
}
const ord = <X,>(xs: readonly X[], save: (n: readonly X[]) => void, mk: () => X) => {
  const [add, rm] = [() => save([...xs, mk()]), (i: N) => save(xs.filter((_, j) => j !== i))]
  return [add, rm, ((i, o) => save(swap(xs, i, o))) as Mv] as const
}

function previewTable(rows: readonly Rec[], env: S, ret: readonly S[]) {
  const fromRet = ret.filter((c) => rows.some((r) => c in r))
  const cols = [...new Set([...fromRet, ...rows.flatMap(Object.keys)])]
  const [heads, empty] = [cols.length ? cols : ['Value'], `No rows returned from ${env}`]
  const count = rows.length ? plural(rows.length, 'row') : ''
  const ths = heads.map((c) => <th {...{ key: c, scope: 'col' as const }}>{c}</th>)
  const tds = (r: Rec) => cols.map((c) => <td key={c}>{cell(r[c])}</td>)
  const trs = rows.map((r, i) => <tr {...{ key: i, 'data-row': '' }}>{tds(r)}</tr>)
  const none = <td {...{ colSpan: heads.length, mix: subCss }}>{empty}</td>
  const stP = { label: 'Preview', summary: count || empty, rowCount: rows.length }
  const cntS = count ? spn(count, subCss) : null
  const hdr = row(spn('Preview', bCss), cntS, spn(`Returned from ${env}`, subCss))
  const head = <thead>{<tr>{ths}</tr>}</thead>
  const body = <tbody>{rows.length ? trs : <tr>{none}</tr>}</tbody>
  const tbl = <table mix={tblCss}>{[head, body]}</table>
  return col(hdr, <ScrollingTable {...stP}>{tbl}</ScrollingTable>)
}

function renderPreview(st: DataRequestPreviewState, env: S, off: B, ret: readonly S[]) {
  const cur: DataRequestPreviewState = off && st.status !== 'offline' ? { status: 'offline' } : st
  if (cur.status === 'idle') {
    return null
  }
  if (cur.status === 'loading') {
    const ic = <Icon name="loader" size={14} color={C.textSecondary} />
    const msg = spn(`Previewing rows from ${env}…`, subCss)
    return <div {...{ role: 'status', mix: fxCss }}>{[ic, msg]}</div>
  }
  if (cur.status === 'offline' || cur.status === 'error') {
    const err = cur.status === 'error'
    const offH = off ? 'Live preview is unavailable offline' : "Live preview isn't connected"
    const headline = err ? `Couldn't preview rows from ${env}` : offH
    const guidance = cur.message ?? `Connect to JD Edwards to preview rows from ${env}`
    return <Banner {...{ tone: err ? 'warning' : 'info', headline, guidance }} />
  }
  return previewTable(cur.rows, env, ret)
}

function rList<R>(st: RSt, k: RK, rows: readonly R[], [sum, ed, add, rm, mv]: Ops<R>) {
  const [id = '', emptyText = '', addLabel = '', removeLabel = ''] = META[k].split('|')
  const { ro: readOnly, open, setRow } = st
  const onRemove = (i: N) => {
    const c = open.get(k)
    setRow(k, c !== undefined && c !== i ? c - Number(c > i) : undefined)
    rm(i)
  }
  const onAdd = () => ((setRow(k, rows.length), add()), undefined)
  const onMove = mv ? (i: N, o: -1 | 1) => ((setRow(k, i + o), mv(i, o)), undefined) : undefined
  const onExpandedChange = (i?: N) => setRow(k, i)
  const p1 = { id, rows, renderSummary: sum, renderEditor: ed, emptyText, addLabel, removeLabel }
  const p2 = { readOnly, expandedIndex: open.get(k), onExpandedChange, onAdd, onRemove, onMove }
  return P.renderRowList({ ...p1, ...p2 })
}

function fltSec(c: Ctx) {
  const { raw, v, ro, em, nc } = c
  const mv = v.filterMatchType === 'MATCH_ANY' ? ('MATCH_ANY' as const) : ('MATCH_ALL' as const)
  const keep = !v.editableFlags.filterOperator
  const sum = (f: M.DataFilterConditionView) =>
    sumRow(M.formatDataFilterSentence(f), keep && f.operator ? READ_ONLY_SAVED_NOTICE : undefined)
  const ed = (f: M.DataFilterConditionView, i: N) => {
    const op = f.operator.trim().toUpperCase()
    const btw = op === 'BETWEEN' || f.secondValue !== undefined
    const pv = (vi: N) => (x: S) => em(M.patchFilterConditionValue(raw, i, x, vi))
    const onC = (x: S) => em(M.patchFilterConditionColumn(raw, i, x))
    const opL = M.DATA_OPERATOR_LABELS[op] ?? (f.operator.trim() || 'Saved')
    const f1 = tf(`dr-fc-${i}`, 'Column', f.column, ro, onC)
    const vL = btw ? 'First value' : 'Value'
    const v1 = UNARY.has(op) ? null : tf(`dr-fv-${i}`, vL, f.value, ro, pv(0))
    const v2 = btw ? tf(`dr-fv2-${i}`, 'Second value', f.secondValue ?? '', ro, pv(1)) : null
    return [f1, roTf(`dr-fo-${i}`, 'Operator', opL), v1, v2]
  }
  const add = () => em(M.patchInsertFilterCondition(raw, nc(v.filters.map((f) => f.column)), ''))
  const rm = (i: N) => em(M.patchDeleteFilterCondition(raw, i))
  const onMt = (m: 'MATCH_ALL' | 'MATCH_ANY') => em(M.patchFilterMatchType(raw, m))
  const mtSeg = seg('Filter matching', mv, 'MATCH_ALL:Match all|MATCH_ANY:Match any', ro, onMt)
  const h = `Rows must match ${mv === 'MATCH_ANY' ? 'at least one' : 'every'} filter below`
  const emp = v.includeEmptyQueryValues === true
  const onE = (b: B) => em(M.patchDataMoreOption(raw, 'includeEmptyQueryValues', b))
  return col(
    box4(mtSeg, <p mix={subCss}>{h}</p>),
    rList(c, 'filters', v.filters, [sum, ed, add, rm]),
    sw('dr-emp', 'Include filters whose value is empty', emp, ro, onE),
  )
}

function srtSec(c: Ctx) {
  const { raw, v, ro, em, nc } = c
  const save = (rs: readonly M.DataSortView[]) => em(M.patchDataSortRows(raw, rs))
  const sum = (r: M.DataSortView) =>
    sumRow(r.column, r.direction === 'DESC' ? 'Descending' : 'Ascending')
  const ed = (r: M.DataSortView, i: N) => {
    const onC = (column: S) => save(put(v.sortRows, i, { ...r, column }))
    const onD = (direction: M.DataSortDirection) => save(put(v.sortRows, i, { ...r, direction }))
    const dSeg = seg('Sort direction', r.direction, 'ASC:Ascending|DESC:Descending', ro, onD)
    return [tf(`dr-sc-${i}`, 'Column', r.column, ro, onC), box4(spn('Direction', bCss), dSeg)]
  }
  const mk = () => ({ column: nc(v.sortRows.map((r) => r.column)), direction: 'ASC' as const })
  return rList(c, 'sort-order', v.sortRows, [sum, ed, ...ord(v.sortRows, save, mk)])
}

function totSec(c: Ctx) {
  const { raw, v, ro, em, nc } = c
  const keep = !v.editableFlags.aggregationFunction
  const sum = (a: M.DataAggregationView) => {
    const sub = keep && a.aggregation ? READ_ONLY_SAVED_NOTICE : undefined
    return sumRow(a.column || 'Untitled total', sub, a.aggregation || undefined)
  }
  const ed = (a: M.DataAggregationView, i: N) => {
    const onC = (x: S) => em(M.patchAggregationColumn(raw, i, x))
    const f1 = tf(`dr-tc-${i}`, 'Column', a.column, ro, onC)
    const f2 = roTf(`dr-tf-${i}`, 'Function', a.aggregation || 'Saved')
    return [f1, f2, a.alias ? roTf(`dr-ta-${i}`, 'Result name', a.alias) : null]
  }
  const add = () => em(M.patchInsertAggregation(raw, nc(v.aggregations.map((a) => a.column))))
  const rm = (i: N) => em(M.patchDeleteAggregation(raw, i))
  const onCnt = (b: B) => em(M.patchDataMoreOption(raw, 'includeCount', b))
  const onVar = (x: S) => em(M.patchCountVariableName(raw, x))
  return col(
    rList(c, 'totals', v.aggregations, [sum, ed, add, rm]),
    sw('dr-cnt', 'Include a row count', v.includeCount === true, ro, onCnt),
    tf('dr-cvar', 'Save the count as', v.countVariableName, ro, onVar),
  )
}

function DataRequestDetail(h: Handle<DataRequestDetailProps>) {
  const [closed, open] = [new Set<S>(), new Map<RK, N>()]
  let [localPrev, seq] = [{ status: 'idle' } as DataRequestPreviewState, 0]
  const upd = (fn: () => void) => ((fn(), void h.update()), undefined)
  const setRow = (k: RK, i?: N) => upd(() => (i === undefined ? open.delete(k) : open.set(k, i)))
  const setPrev = (n: DataRequestPreviewState) => upd(() => (localPrev = n))
  return () => {
    const p = h.props
    const [raw, ro] = [p.rawSnapshot, p.readOnly]
    const v = p.view ?? M.readDataRequestModel(raw)
    const [env, off] = [p.environment.trim() || 'JD Edwards', p.offline === true]
    const prev = p.previewState ?? localPrev
    const em = (xs: readonly WirePatch[]) => (xs.length ? p.onPatchWire(xs) : undefined)
    const nc = (u: readonly S[]) => nextCol(v, p.columnSuggestions, u)
    const ctx: Ctx = { raw, v, ro, open, setRow, em, nc }
    const runPrev = () => {
      if (off || !p.onPreview) {
        return setPrev({ status: 'offline' })
      }
      const cur = ++seq
      setPrev({ status: 'loading' })
      const done = (n: DataRequestPreviewState) => cur === seq && !h.signal.aborted && setPrev(n)
      const ok = (rows: readonly Rec[]) => done({ status: 'ready', rows })
      const err = (e: unknown) => done({ status: 'error', message: errMsg(e) })
      void p.onPreview().then(ok, err)
    }
    const g = v.groupByColumns
    const saveG = (cols: readonly S[]) => em(M.patchDataGroupByRows(raw, cols))
    const grpEd = (x: S, i: N) => tf(`dr-gc-${i}`, 'Column', x, ro, (y) => saveG(put(g, i, y)))
    const grpBody = rList(ctx, 'group-by', g, [sumRow, grpEd, ...ord(g, saveG, () => nc(g))])
    const sec = (k: RK, title: S, count: N, noun: S, body: RN, ex?: S) => {
      const onToggle = () => upd(() => (closed.has(k) ? closed.delete(k) : closed.add(k)))
      const summary: P.InspectorFact[] = ex ? [{ count, noun }, ex] : [{ count, noun }]
      const cfg = { id: `dr-${k}`, title, summary, expanded: !closed.has(k), body, onToggle }
      return P.renderInspectorSection(cfg)
    }
    const [loading, isSum] = [prev.status === 'loading', v.mode === 'summarize']
    const btnLbl = loading ? `Previewing from ${env}…` : `Preview 10 rows from ${env}`
    const btnP = { variant: 'secondary' as const, size: 'sm' as const, disabled: loading }
    const [totN, totEx] = [v.aggregations.length, v.includeCount ? 'Row count' : '']
    const btn = (
      <Btn {...btnP} onPress={runPrev}>
        {btnLbl}
      </Btn>
    )
    const bdg = off ? <StatusBadge tone="neutral" icon="info" label="Sample data" /> : null
    const secs = [
      sec('filters', 'Filters', v.filters.length, 'filter', fltSec(ctx)),
      sec('sort-order', 'Sort order', v.sortRows.length, 'sort', srtSec(ctx)),
      isSum ? sec('totals', 'Totals', totN, 'total', totSec(ctx), totEx) : null,
      isSum ? sec('group-by', 'Group by', g.length, 'column', grpBody) : null,
    ]
    const pv = renderPreview(prev, env, off, v.returnColumns)
    const parts = [row(btn, bdg), pv, <div>{secs}</div>]
    return <div {...{ 'data-data-request-detail': '', mix: colCss }}>{parts}</div>
  }
}

function DataRequestMoreOptions(h: Handle<MoreP>) {
  let open = false
  return () => {
    const { rawSnapshot: raw, readOnly: ro, onPatchWire, expanded, onToggle } = h.props
    const v = h.props.view ?? M.readDataRequestModel(raw)
    const em = (xs: readonly WirePatch[]) => (xs.length ? onPatchWire(xs) : undefined)
    const set = <K extends M.DataMoreOptionKey>(k: K, val: M.DataMoreOptionMap[K]) =>
      em(M.patchDataMoreOption(raw, k, val))
    const num = (id: S, label: S, k: NK, n: N | undefined, hint?: S) => {
      const onChange = (s: S) => {
        const t = s.trim()
        const ok = t === '' || Number.isFinite(Number(t))
        return ok ? set(k, t === '' ? undefined : Number(t)) : undefined
      }
      const p1 = { id: `dr-m-${id}`, type: 'number' as const, min: 0, label, disabled: ro, hint }
      return <Tf {...p1} value={n === undefined ? '' : String(n)} onChange={onChange} />
    }
    const tog = (id: S, l: S, k: BK, ck?: B) =>
      sw(`dr-m-${id}`, l, ck === true, ro, (b) => set(k, b))
    const uF = v.findOnEntry !== undefined && v.autoFind === undefined
    const fk: BK = uF ? 'findOnEntry' : 'query.autoFind'
    const np = v.enableNextPageProcessing
    const onOut = (s: S) => set('outputType', s.trim() || undefined)
    const body = (
      <div mix={moreCss}>
        {num('ps', 'Rows per page', 'pageSize', v.pageSize)}
        {num('mp', 'Most rows to return', 'maxPageSize', v.maxPageSize)}
        {tog('np', 'Fetch the next page automatically', 'enableNextPageProcessing', np)}
        {tog('ac', 'Cache results', 'allowCache', v.allowCache)}
        {num('ct', 'Cache for', 'cacheTime', v.cacheTime, CH)}
        {tog('fo', 'Find on entry', fk, findOn(v))}
        {tog('cl', 'Clear before finding', 'query.autoClear', v.autoClear)}
        {tf('dr-m-ot', 'Output type', v.outputType ?? '', ro, onOut, OH)}
      </div>
    )
    const toggle = onToggle ?? (() => ((open = !open), void h.update()))
    const summary = M.summarizeDataMoreOptions(v)
    const p1 = { id: 'dr-more-options', title: 'More options', summary }
    return P.renderInspectorSection({ ...p1, expanded: expanded ?? open, onToggle: toggle, body })
  }
}

/** Detail pane of the §6.3 Data Request editor (Preview, Filters, Sort order, Summarize sections). */
export const renderDataRequestDetail = (p: DataRequestDetailProps) => <DataRequestDetail {...p} />
/** Band 5 collapsed More options section of the §6.3 Data Request editor. */
export const renderDataRequestMoreOptions = (p: MoreP) => <DataRequestMoreOptions {...p} />

const g1 = { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', minWidth: 0 } as const
const [colCss, gap4] = [css({ ...g1, gap: '12px' }), css({ ...g1, gap: '4px' })]
const fxCss = css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' })
const bCss = css({ fontSize: T.sm, fontWeight: 600, color: C.text })
const sub = { margin: 0, fontSize: T.xs, color: C.textSecondary } as const
const subCss = css({ ...sub, fontVariantNumeric: 'tabular-nums' })
const monoCss = css({ ...sub, fontFamily: font.mono })
const moreCols = 'repeat(auto-fit, minmax(220px, 1fr))'
const moreCss = css({ ...g1, gridTemplateColumns: moreCols, gap: '12px' })
const td = { padding: '8px 12px', borderBottom: `1px solid ${C.border}`, whiteSpace: 'nowrap' }
const th = { ...td, textAlign: 'start', fontWeight: 600, background: C.surfaceSubtle }
const tblP = { width: '100%', borderCollapse: 'collapse' as const, fontSize: T.xs }
const tblCss = css({ ...tblP, '& th': th, '& td': td })
