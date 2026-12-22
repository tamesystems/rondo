import { css, type Handle, type RemixNode as RN } from 'remix/component'
import * as UI from '@tamesystems/rondo-ui'
import * as P from './component-editor-primitives.tsx'
import * as IR from './graph-ir.ts'
import type { StudioComponentId, UdoCatalogItem } from './udo-catalog.ts'
import * as M from './widget-editor-model.ts'

type S = string
type N = number
type B = boolean
type Rec = Readonly<Record<S, unknown>>
type Emit = (patches: readonly IR.WirePatch[]) => void
type Opt = UI.SelectOption
type View = 'configure' | 'preview'
type St = { view: View; openIn: N | undefined; openOut: N | undefined; rr: () => void }
type Ctx = { raw: Rec; ro: B; em: Emit; st: St }
type Ops<R> = readonly [
  (r: R) => RN,
  (r: R, i: N) => RN,
  () => void,
  (i: N) => void,
  (i: N, o: -1 | 1) => void,
]

export interface WidgetEditorProps {
  readonly rawSnapshot: Rec
  readonly readOnly?: B | undefined
  readonly canReserve?: B | undefined
  readonly onReserve?: (() => void) | undefined
  readonly environment?: S | undefined
  readonly jetCapability?: M.JetCapabilityInput | M.JetCapabilityCheck | undefined
  readonly offline?: B | undefined
  readonly livePayload?: M.WidgetLivePreviewPayload | undefined
  readonly dataSourceOptions?: readonly Opt[] | undefined
  readonly onSearchComponents?:
    | ((family: StudioComponentId, query: S) => Promise<readonly UdoCatalogItem[]>)
    | undefined
  readonly onPatchWire: Emit
}

const { Banner, color: C, density: D, font, LookupField: Lf, requestRender } = UI
const { SelectField: Sel, StatusBadge, SwitchField: Sw, TextField: Tf, typeScale: T } = UI
const { patchWidgetField: pF, patchWidgetInputMapping: pIn, patchWidgetOutputField: pOut } = M
const MSG = {
  kept: 'Kept as saved',
  jetHead: 'Saved JET widget is kept read-only',
  jetOpt: 'JET widget (kept read-only)',
  jetHint: 'Kept read-only until you choose another widget type',
  refHint: 'Seconds between updates; leave blank or 0 for manual refresh',
  noPv: 'No visible output fields configured for preview',
} as const
const IN_M =
  'widget-input-mappings|Input mappings|mapping|No input mappings yet|Add input mapping|Remove input mapping'
const OUT_M =
  'widget-output-fields|Output fields|field|No output fields yet|Add output field|Remove output field'
const MODE_OPTS: readonly P.EditorModeOption<View>[] = [
  ['configure', 'Configure', 'Edit the widget display, data source inputs, and output fields'],
  ['preview', 'Preview', 'Read-only preview of how this widget renders'],
].map(([value, label, hint]) => ({ value: value as View, label: label ?? '', hint }))
const toOpts = (s: S): readonly Opt[] =>
  s.split('|').map((e) => ({ value: e.split(':')[0] ?? '', label: e.split(':')[1] ?? '' }))
const DS_OPTS = toOpts(
  'orchestration:Orchestration|service:Service|watchlist:Watchlist|data_request:Data request',
)
const FMT_OPTS = toOpts(':Default|text:Text|number:Number|percent:Percent|currency:Currency')
const DS_FAM: Readonly<Partial<Record<M.WidgetDataSourceKind, StudioComponentId>>> = {
  orchestration: 'orchestration',
  watchlist: 'watchlist_request',
  data_request: 'data_request',
}
const DS_KEYS = new Set<S>(['type', 'name', 'inputMappings', 'outputFields'])
const shiftO = (c: N | undefined, rm: N) =>
  c === undefined || c === rm ? undefined : c - Number(c > rm)
const withSaved = (o: readonly Opt[], s: S): readonly Opt[] => {
  const t = s.trim()
  return t && !o.some((x) => x.value === t) ? [...o, { value: t, label: t }] : o
}
const isRec = (v: unknown): v is Rec => v !== null && typeof v === 'object' && !Array.isArray(v)
const spn = (t: S, m: ReturnType<typeof css>) => <span mix={m}>{t}</span>
const tf = (id: S, label: S, value: S, disabled: B, onChange: (s: S) => void, key?: S) => (
  <Tf {...{ key, id, label, value, disabled, onChange }} />
)
const lblRow = (label: S, fieldName: S, extra?: RN) => (
  <span mix={rowCss}>
    {spn(label || fieldName || 'Unnamed field', label || fieldName ? valCss : subCss)}
    {fieldName && label && label !== fieldName ? <code mix={monoCss}>{fieldName}</code> : null}
    {extra}
  </span>
)

function widgetKeptEntries(raw: Rec, v: M.WidgetEditorView): readonly IR.KeptAsSavedEntry[] {
  const { dataSource: ds, inputMappingsPath: inP, outputFieldsPath: outP } = v
  const edited = new Set<S>(['title', 'subtitle'])
  for (const p of [ds.kindPath, ds.namePath, inP, outP]) {
    if (p.length === 1 && typeof p[0] === 'string') {
      edited.add(p[0])
    }
  }
  const nested = [ds.kindPath, ds.namePath, inP, outP].some((p) => p[0] === 'dataSource')
  return IR.extractKeptAsSavedEntries('widget', raw).flatMap((e): IR.KeptAsSavedEntry[] => {
    const isList = e.path === 'inputMappings' || e.path === 'outputFields'
    if (edited.has(e.path) && (isList ? Array.isArray(e.value) : typeof e.value === 'string')) {
      return []
    }
    if (nested && e.path === 'dataSource' && isRec(e.value)) {
      return Object.entries(e.value)
        .filter(([k]) => !DS_KEYS.has(k))
        .map(([k, value]) => ({ path: `dataSource.${k}`, key: k, value, reason: 'unmodeled' }))
    }
    return [e]
  })
}

function typeHintOf(v: M.WidgetEditorView): S | undefined {
  if (!v.editableFlags.widgetType) {
    return MSG.kept
  }
  const desc = v.availableWidgetTypes.find((o) => o.value === v.widgetType)?.description
  return v.jetSavedReadOnly ? MSG.jetHint : desc
}

function renderDsField(p: WidgetEditorProps, v: M.WidgetEditorView, ro: B, em: Emit): RN {
  const dsEd =
    IR.formatWirePath(v.dataSource.namePath) !== IR.formatWirePath(v.orchestrationNamePath) ||
    v.editableFlags.orchestrationName
  const onChange = (s: S) => em(pF(p.rawSnapshot, 'dataSourceName', s || undefined))
  const [fam, cs] = [DS_FAM[v.dataSource.kind], p.onSearchComponents]
  const toO = (i: UdoCatalogItem) => ({ value: i.omwObjectName, label: i.name || i.omwObjectName })
  const onSearch = cs && fam ? (q: S) => cs(fam, q).then((xs) => xs.map(toO)) : undefined
  const a = { id: 'widget-ds-name', label: 'Data source', value: v.dataSource.name, onChange }
  const b = { disabled: ro || !dsEd, hint: dsEd ? undefined : MSG.kept }
  if (p.dataSourceOptions === undefined && onSearch === undefined) {
    return <Tf {...a} {...b} />
  }
  const options = withSaved(p.dataSourceOptions ?? [], v.dataSource.name)
  return <Lf {...a} {...b} {...{ options, onSearch }} />
}

function renderTargetBand(p: WidgetEditorProps, v: M.WidgetEditorView, ro: B, em: Emit): RN {
  const [raw, ef] = [p.rawSnapshot, v.editableFlags]
  const base: Opt[] = v.availableWidgetTypes.map((o) => ({ value: o.value, label: o.label }))
  const options = v.jetSavedReadOnly
    ? [{ value: v.widgetType, label: MSG.jetOpt, disabled: true }, ...base]
    : withSaved(base, v.widgetType)
  const onType = (s: S) => em(pF(raw, 'widgetType', s || undefined, p.jetCapability))
  const tPh = v.widgetType ? undefined : 'Choose a widget type'
  const tA = { id: 'widget-type', label: 'Widget type', value: v.widgetType, options }
  const tB = { placeholder: tPh, hint: typeHintOf(v), disabled: ro || !ef.widgetType }
  const onDs = (s: S) => em(pF(raw, 'dataSourceType', s as M.WidgetDataSourceKind))
  const dA = { id: 'widget-ds-type', label: 'Data source type', value: v.dataSource.kind }
  const refV = v.refreshIntervalSeconds === undefined ? '' : String(v.refreshIntervalSeconds)
  const onRef = (s: S) => {
    const n = s.trim() === '' ? undefined : Number(s.trim())
    if (n === undefined || (Number.isFinite(n) && n >= 0)) {
      em(pF(raw, 'refreshIntervalSeconds', n))
    }
  }
  const rH = ef.refreshIntervalSeconds ? MSG.refHint : MSG.kept
  const rA = { id: 'widget-refresh-interval', label: 'Refresh interval', type: 'number' as const }
  const rB = { min: 0, step: 1, value: refV, hint: rH }
  const children = [
    <Sel {...tA} {...tB} onChange={onType} />,
    <Sel {...dA} options={DS_OPTS} disabled={ro} onChange={onDs} />,
    renderDsField(p, v, ro, em),
    <Tf {...rA} {...rB} disabled={ro || !ef.refreshIntervalSeconds} onChange={onRef} />,
  ]
  return P.renderEditorTargetBand({ ariaLabel: 'Widget target', children })
}

function listPane<R>(m: S, rows: readonly R[], k: 'openIn' | 'openOut', c: Ctx, ops: Ops<R>) {
  const [id = '', title = '', noun = '', emptyText = '', addLabel = '', removeLabel = ''] =
    m.split('|')
  const [renderSummary, renderEditor, add, remove, move] = ops
  const count = P.summaryText([{ count: rows.length, noun }])
  const setO = (i: N | undefined) => ((c.st[k] = i), c.st.rr())
  const p1 = { id, rows, renderSummary, renderEditor, emptyText, addLabel, removeLabel }
  const p2 = { readOnly: c.ro, expandedIndex: c.st[k], onExpandedChange: setO }
  const p3 = {
    onAdd: () => (setO(rows.length), add()),
    onRemove: (i: N) => (setO(shiftO(c.st[k], i)), remove(i)),
    onMove: (i: N, o: -1 | 1) => (setO(i + o), move(i, o)),
  }
  const head = [spn(title, secTitleCss), count ? spn(count, countCss) : null]
  return (
    <div mix={col8Css}>
      {[<div mix={rowCss}>{head}</div>, P.renderRowList({ ...p1, ...p2, ...p3 })]}
    </div>
  )
}

function renderConfigureWork(v: M.WidgetEditorView, c: Ctx): RN {
  const { raw, ro, em } = c
  const inF = (i: N, f: M.WidgetInputMappingField) => (s: S) =>
    em(pIn(raw, i, f, f === 'defaultValue' ? s || undefined : s))
  const outS = (i: N, f: 'fieldName' | 'label') => (s: S) => em(pOut(raw, i, f, s))
  const inOps: Ops<M.WidgetEditorView['inputMappings'][number]> = [
    (r) => (
      <span mix={rowCss}>
        {spn(r.inputName || 'Unnamed input', r.inputName ? valCss : subCss)}
        {spn(r.value ? `← ${r.value}` : 'Unmapped', subCss)}
      </span>
    ),
    (r, i) => [
      tf(`widget-in-name-${i}`, 'Input name', r.inputName, ro, inF(i, 'inputName'), 'n'),
      tf(`widget-in-val-${i}`, 'Value', r.value, ro, inF(i, 'value'), 'v'),
      tf(`widget-in-def-${i}`, 'Default value', r.defaultValue, ro, inF(i, 'defaultValue'), 'd'),
    ],
    () => em(M.patchInsertWidgetInputMapping(raw)),
    (i) => em(M.patchDeleteWidgetInputMapping(raw, i)),
    (i, o) => em(M.patchMoveWidgetInputMapping(raw, i, i + o)),
  ]
  const outOps: Ops<M.WidgetEditorView['outputFields'][number]> = [
    (r) => lblRow(r.label, r.fieldName, r.visible === false ? spn('Hidden', subCss) : null),
    (r, i) => {
      const fP = { id: `widget-out-format-${i}`, label: 'Format', value: r.format, disabled: ro }
      const vP = { id: `widget-out-visible-${i}`, label: 'Visible in widget', disabled: ro }
      const onFmt = (s: S) => em(pOut(raw, i, 'format', s || undefined))
      const onVis = (b: B) => em(pOut(raw, i, 'visible', b))
      return [
        tf(`widget-out-field-${i}`, 'Field name', r.fieldName, ro, outS(i, 'fieldName'), 'f'),
        tf(`widget-out-label-${i}`, 'Label', r.label, ro, outS(i, 'label'), 'l'),
        <Sel key="fmt" {...fP} options={withSaved(FMT_OPTS, r.format)} onChange={onFmt} />,
        <Sw key="vis" {...vP} checked={r.visible !== false} onChange={onVis} />,
      ]
    },
    () => em(M.patchInsertWidgetOutputField(raw, { visible: true })),
    (i) => em(M.patchDeleteWidgetOutputField(raw, i)),
    (i, o) => em(M.patchMoveWidgetOutputField(raw, i, i + o)),
  ]
  const setT = (k: 'title' | 'subtitle') => (s: S) => em(pF(raw, k, s === '' ? undefined : s))
  const display = (
    <div mix={twoColCss}>
      {tf('widget-title', 'Title', v.title, ro, setT('title'))}
      {tf('widget-subtitle', 'Subtitle', v.subtitle, ro, setT('subtitle'))}
    </div>
  )
  const split = P.renderEditorMasterDetail({
    masterLabel: 'Input mappings',
    master: listPane(IN_M, v.inputMappings, 'openIn', c, inOps),
    detailLabel: 'Output fields',
    detail: listPane(OUT_M, v.outputFields, 'openOut', c, outOps),
  })
  return <div mix={col16Css}>{[display, split]}</div>
}

function renderPreviewWork(p: WidgetEditorProps, v: M.WidgetEditorView): RN {
  const isOffline = p.offline !== false
  const pv = M.buildWidgetPreview({ widget: v, isOffline, livePayload: p.livePayload })
  const live = pv.provenance === 'live'
  const tone: UI.Tone = live ? 'success' : 'neutral'
  const icon: UI.IconName = live ? 'checkCircle' : 'info'
  const rows = pv.fields.map((f) => (
    <div key={f.fieldName || f.label} data-preview-field={f.fieldName} mix={pvRowCss}>
      {[lblRow(f.label, f.fieldName), spn(f.displayValue, pvValCss)]}
    </div>
  ))
  const head = [spn(pv.title, pvTitleCss), pv.subtitle ? spn(pv.subtitle, subCss) : null]
  const badge = <StatusBadge {...{ tone, icon, label: pv.badgeLabel }} />
  const top = [<div mix={col4Css}>{head}</div>, <span mix={endCss}>{badge}</span>]
  return (
    <div data-widget-preview="" aria-label="Widget preview" mix={pvWrapCss}>
      <div mix={rowCss}>{top}</div>
      <div mix={statusCss}>{[spn(pv.statusLine, subCss), spn(pv.refreshSummary, countCss)]}</div>
      {rows.length === 0 ? <p mix={subCss}>{MSG.noPv}</p> : <div mix={col0Css}>{rows}</div>}
    </div>
  )
}

/** Native 5-band Redwood Widget Editor with fail-closed JET capability gating and honest Preview mode. */
export function WidgetEditor(handle: Handle<WidgetEditorProps>) {
  const rr = () => requestRender(handle)
  const st: St = { view: 'configure', openIn: undefined, openOut: undefined, rr }
  return () => {
    const p = handle.props
    const [raw, ro] = [p.rawSnapshot, p.readOnly === true]
    const v = M.readWidgetEditorModel(raw, p.jetCapability)
    const em: Emit = (xs) => (xs.length > 0 ? p.onPatchWire(xs) : undefined)
    const roP = { editable: !ro, canReserve: p.canReserve, onReserve: p.onReserve }
    const cap = v.jetCapability.notice
    const warn = <Banner tone="warning" headline={MSG.jetHead} guidance={v.jetWarning} />
    const notices = [
      v.jetSavedReadOnly ? warn : null,
      P.renderEditorReadOnlyBanner(roP),
      !v.jetSavedReadOnly && cap ? <Banner tone="info" headline={cap} /> : null,
    ]
    const mP = { id: 'widget-editor-mode', ariaLabel: 'Widget editor mode', activeValue: st.view }
    const onM = (n: View) => ((st.view = n), rr())
    const modeBar = P.renderEditorModeBar({ ...mP, options: MODE_OPTS, onChange: onM })
    const target = renderTargetBand(p, v, ro, em)
    const work =
      st.view === 'preview' ? renderPreviewWork(p, v) : renderConfigureWork(v, { raw, ro, em, st })
    const keptEntries = widgetKeptEntries(raw, v)
    return P.renderComponentEditorSurface({ notices, target, modeBar, work, keptEntries })
  }
}

const g1 = { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', minWidth: 0 } as const
const f8 = { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } as const
const [b1, q560] = [`1px solid ${C.border}`, '@container (max-width: 560px)'] as const
const gGap = (gap: S) => css({ ...g1, gap })
const [col0Css, col4Css, col8Css, col16Css] = [css(g1), gGap('4px'), gGap('8px'), gGap('16px')]
const g2 = { ...g1, gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '8px' } as const
const twoColCss = css({ ...g2, [q560]: g1 })
const [rowCss, statusCss] = [css({ ...f8, minWidth: 0 }), css({ ...f8, minHeight: '20px' })]
const endCss = css({ marginInlineStart: 'auto' })
const bold = { fontWeight: 600, color: C.text } as const
const secTitleCss = css({ ...bold, fontSize: T.sm })
const pvTitleCss = css({ ...bold, fontSize: T.md })
const valCss = css({ fontSize: T.sm, color: C.text })
const pvValCss = css({ ...bold, fontSize: T.sm, fontVariantNumeric: 'tabular-nums' })
const subB = { fontSize: T.xs, color: C.textSecondary } as const
const [subCss, monoCss] = [css({ ...subB, margin: 0 }), css({ ...subB, fontFamily: font.mono })]
const countCss = css({ ...subB, fontVariantNumeric: 'tabular-nums', marginInlineStart: 'auto' })
const pvWrapCss = css({ ...g1, gap: '12px', padding: '12px', background: C.surfaceSubtle })
const pvB = { justifyContent: 'space-between', minHeight: D.rowHeight, borderTop: b1 } as const
const pvRowCss = css({ ...f8, ...pvB })
