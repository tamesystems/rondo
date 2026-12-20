import { css, type Handle, type RemixNode as RN } from 'remix/component'
import * as UI from '@tamesystems/rondo-ui'
import * as P from './component-editor-primitives.tsx'
import * as D from './data-request-detail.tsx'
import * as M from './data-request-model.ts'
import { extractKeptAsSavedEntries, type WirePatch } from './graph-ir.ts'
import type { StudioReadClient, StudioTableColumnInfo } from './studio-client.ts'

type S = string
type B = boolean
type Rec = Readonly<Record<S, unknown>>
type Emit = (patches: readonly WirePatch[]) => void
type Opt = UI.SelectOption
type SStatus = 'idle' | 'loading' | 'ready' | 'error'
export interface DataRequestEditorProps {
  readonly rawSnapshot: Rec
  readonly studioClient: StudioReadClient
  readonly environment?: S | undefined
  readonly readOnly: B
  readonly canReserve?: B | undefined
  readonly onReserve?: (() => void) | undefined
  readonly onPatchWire: Emit
  readonly onPreview?: (() => Promise<readonly Rec[]>) | undefined
  readonly previewState?: D.DataRequestPreviewState | undefined
}
const mkSt = () => ({
  status: 'idle' as SStatus,
  key: '',
  client: undefined as StudioReadClient | undefined,
  cols: [] as readonly StudioTableColumnInfo[],
  err: undefined as S | undefined,
  seq: 0,
  q: '',
  form: false,
  showErr: false,
})
type EdSt = ReturnType<typeof mkSt>
type SetSt = <K extends keyof EdSt>(k: K, val: EdSt[K]) => void
type Ctx = {
  p: DataRequestEditorProps
  v: M.DataRequestView
  s: EdSt
  env: S
  emit: Emit
  set: SetSt
}

const { Banner, Button: Btn, Checkbox, color: C, density, font, Icon, LookupField: Lf } = UI
const { plural, requestRender, StatusBadge, TextField: Tf, TextInput, Tooltip, typeScale: T } = UI
const FAIL_G = "Showing the saved data request settings. Columns added on the server won't appear"
const FORM_H = 'Search by application code to pick a form view'
const FIND = 'Find a column'
const TABLES: readonly Opt[] = [
  'F41021:Item Location',
  'F4801:Work Order Master',
  'F0101:Address Book Master',
  'F03012:Customer Master by Line of Business',
  'F4201:Sales Order Header',
].map((x) => ({ value: x.slice(0, x.indexOf(':')), label: x.slice(x.indexOf(':') + 1) }))
const SRCH_P = { type: 'search', size: 'sm', leadingIcon: 'search' } as const
const EMPTY_OPTS: readonly Opt[] = []
const colId = (c: StudioTableColumnInfo) => (c.table ? `${c.table}.${c.alias}` : c.alias)
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e))
const badge = () => <StatusBadge tone="neutral" icon="info" label="Sample data" />
const spn = (t: S, m?: ReturnType<typeof css>) => <span mix={m}>{t}</span>
const box = (m: ReturnType<typeof css>, ...xs: RN[]) => <div mix={m}>{xs}</div>
const btn = (v: UI.ButtonVariant, l: S, onPress: () => void, ariaExpanded?: B, disabled?: B) => (
  <Btn {...{ variant: v, size: 'sm' as const, ariaExpanded, disabled, onPress }}>{l}</Btn>
)
const icBtn = (name: UI.IconName, label: S, onPress: () => void): RN => (
  <Tooltip key={label} label={label} align="end">
    <Btn variant="ghost" size="sm" ariaLabel={label} onPress={onPress}>
      <Icon name={name} size={14} />
    </Btn>
  </Tooltip>
)

function searchTables(query: S): readonly Opt[] {
  const [tr, nl] = [query.trim(), query.trim().toLowerCase()]
  const hits = nl
    ? TABLES.filter((o) => o.label.toLowerCase().includes(nl) || o.value.toLowerCase().includes(nl))
    : [...TABLES]
  const up = tr.toUpperCase()
  return up && !hits.some((o) => o.value.toUpperCase() === up)
    ? [...hits, { value: up, label: up }]
    : hits
}

function statusLine(st: SStatus, off: B, target: S, env: S): RN {
  if (st === 'loading') {
    const ic = <Icon key="i" name="loader" size={14} color={C.textSecondary} />
    return [ic, spn('Checking against JD Edwards…')]
  }
  return st === 'ready' && !off && target ? spn(`Loaded from ${env}`) : null
}

function colRow(c: StudioTableColumnInfo, ctx: Ctx, sel: ReadonlySet<S>): RN {
  const [{ rawSnapshot: raw, readOnly: ro }, v, emit, id] = [ctx.p, ctx.v, ctx.emit, colId(c)]
  const [isRet, g] = [v.mode === 'return_rows', v.groupByColumns]
  const flt = () => emit(M.patchInsertFilterCondition(raw, id, ''))
  const srt = () =>
    emit(M.patchDataSortRows(raw, [...v.sortRows, { column: id, direction: 'ASC' }]))
  const grp = () => emit(M.patchDataGroupByRows(raw, g.includes(id) ? g : [...g, id]))
  const fltBtn = icBtn('sliders', 'Add a filter on this column', flt)
  const totBtn = icBtn('hash', 'Total this column', () => emit(M.patchInsertAggregation(raw, id)))
  const modeA = isRet
    ? [fltBtn, icBtn('arrowDown', 'Sort by this column', srt)]
    : [totBtn, icBtn('rows', 'Group by this column', grp), fltBtn]
  const acts = ro ? null : modeA
  const onChange = (ck: B) => emit(M.patchToggleReturnColumn(raw, id, ck))
  const disabled = ro || !v.editableFlags.returnControlIDs
  const cbP = { ariaLabel: 'Return this column', checked: sel.has(id), disabled, onChange }
  const alias = c.alias && c.alias !== c.title ? <code mix={monoCss}>{c.alias}</code> : null
  const text = box(col0Css, spn(c.title || c.alias, nameCss), alias)
  return (
    <div key={id} data-column-id={id} mix={rowCss}>
      {box(mainCss, isRet ? <Checkbox {...cbP} /> : null, text)}
      {acts ? box(actsCss, ...acts) : null}
    </div>
  )
}

function emptyCols(target: S, q: S, st: SStatus, total: number, onClear: () => void): RN {
  if (!target) {
    return <p mix={subCss}>Choose a table or view to see its columns</p>
  }
  if (q.trim()) {
    const msg = spn(`No columns match “${q.trim()}”`, subCss)
    return box(fxCss, msg, btn('ghost', 'Clear filter', onClear))
  }
  return st === 'ready' && !total ? <p mix={subCss}>{`No columns returned for ${target}`}</p> : null
}

function modeBarOf(v: M.DataRequestView, ro: B): RN {
  const disabled = ro || !v.editableFlags.dataServiceType
  const kept = !v.editableFlags.dataServiceType ? ' · Kept as saved' : ''
  const mk = (value: M.DataRequestMode, label: S, h: S) => ({
    value,
    label,
    disabled,
    hint: `${h}${kept}`,
  })
  const options = [
    mk('return_rows', 'Return rows', 'Returns matching rows'),
    mk('summarize', 'Summarize', 'Returns totals, counts and groups in place of rows'),
  ]
  const cfg = { id: 'dr-mode', ariaLabel: 'Data request query type', activeValue: v.mode, options }
  return P.renderEditorModeBar<M.DataRequestMode>({ ...cfg, onChange: () => undefined })
}

function renderNotices(ctx: Ctx, target: S, retry: () => void) {
  const [{ readOnly, canReserve, onReserve, studioClient }, s] = [ctx.p, ctx.s]
  const headline = `Couldn't load columns for ${target} from JD Edwards`
  const action = btn('secondary', 'Try again', retry)
  const failB =
    s.status === 'error' ? (
      <Banner tone="warning" {...{ headline, guidance: FAIL_G, action }} />
    ) : null
  const offB = studioClient.mode === 'offline' ? box(fxCss, badge()) : null
  return [failB, P.renderEditorReadOnlyBanner({ editable: !readOnly, canReserve, onReserve }), offB]
}

function renderTarget(ctx: Ctx): RN {
  const { p, v, s, emit, set } = ctx
  const { rawSnapshot: raw, studioClient: client, readOnly: ro } = p
  const [tDis, dsDis] = [
    ro || !v.editableFlags.targetName,
    ro || !v.editableFlags.dataSetVariableName,
  ]
  const onSearchF = async (q: S) => {
    const forms = await client.getApplicationForms(q.trim())
    return forms.map((f) => ({ value: f.formName, label: f.title || f.formName }))
  }
  const onPickF = (fn: S) => {
    if (fn) {
      emit(M.patchDataTargetName(raw, fn))
    }
    set('form', false)
  }
  const options = v.targetName ? [{ value: v.targetName, label: v.targetName }] : EMPTY_OPTS
  const [onT, onDs] = [
    (x: S) => emit(M.patchDataTargetName(raw, x)),
    (x: S) => emit(M.patchDataSetVariableName(raw, x)),
  ]
  const tA = { id: 'dr-target-name', label: 'Table or view', value: v.targetName, options }
  const fA = { id: 'dr-form-view', label: 'Form', value: '', options: EMPTY_OPTS, hint: FORM_H }
  const tLf = <Lf {...tA} disabled={tDis} onSearch={async (q) => searchTables(q)} onChange={onT} />
  const fLf = s.form ? <Lf {...fA} disabled={tDis} onSearch={onSearchF} onChange={onPickF} /> : null
  const fBtn = btn('ghost', 'Use the view behind a form', () => set('form', !s.form), s.form, tDis)
  const dsP = { id: 'dr-dataset-var', label: 'Save the rows as', value: v.dataSetVariableName }
  const tCol = box(col4Css, tLf, <div>{fBtn}</div>, fLf)
  const dsTf = <Tf key="d" {...dsP} disabled={dsDis} onChange={onDs} />
  return P.renderEditorTargetBand({ ariaLabel: 'Data request target', children: [tCol, dsTf] })
}

function renderSelectAll(ctx: Ctx, sel: ReadonlySet<S>, visIds: readonly S[]): RN {
  const { p, v, emit } = ctx
  if (v.mode !== 'return_rows' || visIds.length === 0) {
    return null
  }
  const selN = visIds.filter((id) => sel.has(id)).length
  const [allSel, indet] = [selN === visIds.length, selN > 0 && selN < visIds.length]
  const label = selN > 0 ? `${selN} of ${visIds.length} returned` : 'Return all columns'
  const onChange = (ck: B) => emit(M.patchToggleAllReturnColumns(p.rawSnapshot, visIds, ck))
  const disabled = p.readOnly || !v.editableFlags.returnControlIDs
  const cbA = { ariaLabel: 'Select all visible columns', label, checked: allSel }
  const cbB = { indeterminate: indet, disabled, onChange }
  return box(allCss, <Checkbox key={indet ? 'ind' : 'std'} {...cbA} {...cbB} />)
}

function renderMaster(ctx: Ctx, target: S): RN {
  const [{ studioClient }, v, s, env, set] = [ctx.p, ctx.v, ctx.s, ctx.env, ctx.set]
  const off = studioClient.mode === 'offline'
  const toCol = (c: S): StudioTableColumnInfo => ({ alias: c, title: c, dataType: '', table: '' })
  const allCols = s.cols.length ? s.cols : v.returnColumns.map(toCol)
  const nl = s.q.trim().toLowerCase()
  const hit = (c: StudioTableColumnInfo) => `${colId(c)} ${c.alias} ${c.title}`.toLowerCase()
  const visCols = nl ? allCols.filter((c) => hit(c).includes(nl)) : allCols
  const sel = new Set(v.returnColumns)
  const errLbl = s.showErr ? 'Hide error details' : 'Show error details'
  const errPre = s.showErr ? <pre mix={errCss}>{s.err}</pre> : null
  const errBtn = btn('ghost', errLbl, () => set('showErr', !s.showErr), s.showErr)
  const errBox = s.status === 'error' && s.err ? box(col4Css, <div>{errBtn}</div>, errPre) : null
  const onQ = (q: S) => set('q', q)
  const colsBody = visCols.length
    ? box(col0Css, ...visCols.map((c) => colRow(c, ctx, sel)))
    : emptyCols(target, s.q, s.status, allCols.length, () => set('q', ''))
  const cnt = visCols.length ? spn(plural(visCols.length, 'column'), cntCss) : null
  const sP = { ...SRCH_P, ariaLabel: FIND, placeholder: FIND, value: s.q }
  const stEl = (
    <div {...{ 'data-schema-status': s.status, mix: stCss }}>
      {statusLine(s.status, off, target, env)}
    </div>
  )
  const hdr = box(fxCss, spn('Columns', titleCss), cnt, off ? badge() : null)
  const selAll = renderSelectAll(ctx, sel, visCols.map(colId))
  const kids = [hdr, stEl, errBox, <TextInput {...sP} onChange={onQ} />, selAll, colsBody]
  return <div {...{ 'data-data-request-columns': '', mix: col8Css }}>{kids}</div>
}

/** §6.3 Data Request component editor shell (5-band surface, Target, Mode, Master columns, Detail, More options). */
export function DataRequestEditor(handle: Handle<DataRequestEditorProps>) {
  const s = mkSt()
  const patch = (n: Partial<EdSt>) => Object.assign(s, n)
  const set: SetSt = (k, val) => {
    s[k] = val
    requestRender(handle)
  }

  function loadSchema(client: StudioReadClient, target: S): void {
    const cur = ++s.seq
    patch({ status: 'loading', key: target, client, cols: [], err: undefined, showErr: false })
    const done = (n: Partial<EdSt>) => {
      if (!handle.signal.aborted && s.seq === cur) {
        patch(n)
        requestRender(handle)
      }
    }
    handle.queueTask(() => {
      if (!handle.signal.aborted && s.seq === cur) {
        void client.getTableOrViewSchema(target).then(
          (cols) => done({ status: 'ready', cols, err: undefined }),
          (err: unknown) => done({ status: 'error', cols: [], err: errText(err) }),
        )
      }
    })
  }

  function syncTarget(client: StudioReadClient, target: S): void {
    if (!target) {
      if (s.key || s.status !== 'idle' || s.client !== client) {
        s.seq += 1
        patch({ status: 'idle', key: '', client, cols: [], err: undefined })
      }
      return
    }
    if (target !== s.key || client !== s.client) {
      loadSchema(client, target)
    }
  }

  return () => {
    const p = handle.props
    const { rawSnapshot: raw, studioClient: client, readOnly: ro } = p
    const v = M.readDataRequestModel(raw)
    const [target, off] = [v.targetName.trim(), client.mode === 'offline']
    const env = p.environment?.trim() || client.environment || 'JD Edwards'
    const emit: Emit = (xs) => {
      if (xs.length > 0) {
        p.onPatchWire(xs)
      }
    }
    syncTarget(client, target)
    const retry = () => {
      if (target) {
        loadSchema(client, target)
        requestRender(handle)
      }
    }
    const ctx: Ctx = { p, v, s, env, emit, set }
    const baseP = { rawSnapshot: raw, view: v, readOnly: ro, onPatchWire: p.onPatchWire }
    const d1 = { ...baseP, environment: env, offline: off, onPreview: p.onPreview }
    const d2 = { previewState: p.previewState, columnSuggestions: s.cols.map(colId) }
    const [master, detail] = [
      renderMaster(ctx, target),
      D.renderDataRequestDetail({ ...d1, ...d2 }),
    ]
    const wA = { masterLabel: 'Columns', detailLabel: 'Request details' }
    const work = P.renderEditorMasterDetail({ ...wA, master, detail })
    const keptEntries = extractKeptAsSavedEntries('data_request', raw)
    const notices = renderNotices(ctx, target, retry)
    const [targetBand, modeBar] = [renderTarget(ctx), modeBarOf(v, ro)]
    const moreOptions = D.renderDataRequestMoreOptions(baseP)
    const sA = { notices, target: targetBand, modeBar, work, moreOptions, keptEntries }
    return P.renderComponentEditorSurface(sA)
  }
}

const g1 = { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', minWidth: 0 } as const
const tr = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } as const
const fx = { display: 'flex', alignItems: 'center', gap: '8px' } as const
const bd = `1px solid ${C.border}`
const col0Css = css(g1)
const col4Css = css({ ...g1, gap: '4px' })
const col8Css = css({ ...g1, gap: '8px' })
const fxCss = css({ ...fx, flexWrap: 'wrap' })
const titleCss = css({ fontSize: T.sm, fontWeight: 600, color: C.text })
const subCss = css({ margin: 0, fontSize: T.xs, color: C.textSecondary })
const cntCss = css({ fontSize: T.xs, color: C.textSecondary, fontVariantNumeric: 'tabular-nums' })
const stCss = css({ ...fx, gap: '4px', minHeight: '20px', fontSize: T.xs, color: C.textSecondary })
const allCss = css({ padding: '4px 0 8px', borderBottom: bd })
const rowB = { ...fx, justifyContent: 'space-between', minHeight: density.rowHeight, minWidth: 0 }
const rowCss = css({ ...rowB, padding: '4px 0', borderBottom: bd })
const mainCss = css({ ...fx, minWidth: 0, flex: 1 })
const nameCss = css({ ...tr, fontSize: T.sm, color: C.text })
const monoCss = css({ ...tr, fontFamily: font.mono, fontSize: T.xxs, color: C.textSecondary })
const actsCss = css({ display: 'inline-flex', alignItems: 'center', gap: '4px', flexShrink: 0 })
const errB = { margin: 0, padding: '8px', background: C.surfaceSubtle, fontFamily: font.mono }
const errCss = css({ ...errB, fontSize: T.xs, color: C.text, whiteSpace: 'pre-wrap' })
