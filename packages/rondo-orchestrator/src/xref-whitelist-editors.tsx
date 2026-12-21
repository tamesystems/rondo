import { css, type Handle, type RemixNode as RN } from 'remix/component'
import * as UI from '@tamesystems/rondo-ui'
import * as P from './component-editor-primitives.tsx'
import { extractKeptAsSavedEntries, type WirePatch } from './graph-ir.ts'
import * as M from './xref-whitelist-model.ts'

type S = string
type N = number
type B = boolean
type Rec = Readonly<Record<S, unknown>>
type Emit = (patches: readonly WirePatch[]) => void
type Opt = UI.SelectOption
type Groups = readonly UI.SelectOptionGroup[]
type SearchFn = (query: S) => Promise<readonly Opt[]>
type TpMode = M.CrossReferenceThirdPartyMode
type KeyOps = readonly [() => void, (i: N, v: S) => void, (i: N, o: -1 | 1) => void, (i: N) => void]
type OpenCtl = readonly [N | undefined, (i: N | undefined) => void]
type XrefState = {
  open: { inputKeys: N | undefined; outputKeys: N | undefined }
  tpModeOverride: TpMode | undefined
  lastTp: S
  rr: () => void
}

interface BaseEditorProps {
  readonly rawSnapshot: Rec
  readonly readOnly?: B | undefined
  readonly canReserve?: B | undefined
  readonly onReserve?: (() => void) | undefined
  readonly objectTypeOptions?: readonly Opt[] | undefined
  readonly onSearchObjectTypes?: SearchFn | undefined
  readonly tableHref?: S | undefined
  readonly onPatchWire: Emit
}

export interface CrossReferenceEditorProps extends BaseEditorProps {
  readonly valueOptions?: Groups | undefined
}
export interface WhiteListEditorProps extends BaseEditorProps {}

const { ActionLink, color: C, Field, LookupField: Lf, requestRender, SegmentedControl: Seg } = UI
const { Select, StatusBadge, TextField: Tf, TextInput, typeScale: T, webLink } = UI
const DEFAULT_E1_HREF = '/jde/ShortcutLauncher?OID=P952000_W952000A'
const XREF_LINK = 'Open the cross-reference table in EnterpriseOne'
const WL_LINK = 'Open the white list table in EnterpriseOne'
const WL_HINT =
  'The orchestration stops unless these values are on the approved list in EnterpriseOne'
const DIR_HINTS: Readonly<Record<M.CrossReferenceDirection, S>> = {
  into_jde: 'Translates keys from another system into JD Edwards values',
  out_of_jde: 'Translates JD Edwards values into keys for another system',
}
const TP_HINTS: Readonly<Record<TpMode, S>> = {
  fixed: 'Use a fixed ID for the other system',
  value: 'Read the other system ID from an input or variable',
}
const BUCKET_META: Readonly<Record<M.CrossReferenceKeyBucket, S>> = {
  inputKeys: 'xref-input-keys|Keys to look up|No lookup keys yet|Add lookup key|Remove lookup key',
  outputKeys:
    'xref-output-keys|Keys returned|No returned keys yet|Add returned key|Remove returned key',
}
const WL_META = `wl-keys|Keys to check|No keys to check yet|Add key|Remove key|${WL_HINT}`

const safeHref = (href?: S): S => (href ? webLink(href) : undefined) ?? DEFAULT_E1_HREF
const shiftOpen = (cur: N | undefined, rm: N): N | undefined =>
  cur === undefined || cur === rm ? undefined : cur - Number(cur > rm)
const isMissing = (val: S, groups?: Groups): B =>
  Boolean(
    groups?.length && val.trim() && !groups.some((g) => g.options.some((o) => o.value === val)),
  )
const withSaved = (opts: readonly Opt[], saved: S): readonly Opt[] => {
  const t = saved.trim()
  return t && !opts.some((o) => o.value === t) ? [...opts, { value: t, label: t }] : opts
}
const seg = <V extends S>(l: S, value: V, spec: S, dis: B, onChange: (v: V) => void) => {
  const options: readonly UI.SegmentedOption<V>[] = spec.split('|').map((x) => {
    const [v = '', label = ''] = x.split(':')
    return { value: v as V, label, disabled: dis }
  })
  return <Seg role="group" {...{ ariaLabel: l, value, options, onChange }} />
}

function surface(
  fam: 'cross_reference' | 'whitelist',
  p: BaseEditorProps,
  labels: readonly [S, S],
  tBody: RN,
  work: RN,
): RN {
  const roP = { editable: p.readOnly !== true, canReserve: p.canReserve, onReserve: p.onReserve }
  const link = (
    <div mix={linkRowCss}>
      <ActionLink href={safeHref(p.tableHref)} label={labels[1]} external />
    </div>
  )
  return P.renderComponentEditorSurface({
    notices: [P.renderEditorReadOnlyBanner(roP)],
    target: P.renderEditorTargetBand({ ariaLabel: labels[0], children: tBody }),
    work: <div mix={col16Css}>{[work, link]}</div>,
    keptEntries: extractKeptAsSavedEntries(fam, p.rawSnapshot),
  })
}

function objType(id: S, value: S, ed: B, p: BaseEditorProps, onChange: (next: S) => void): RN {
  const [opts, onSearch, disabled] = [
    p.objectTypeOptions,
    p.onSearchObjectTypes,
    p.readOnly === true || !ed,
  ]
  const hint = ed ? undefined : 'Kept as saved'
  const base = { id, label: 'Object type', value, disabled, hint, onChange }
  if (opts?.length || onSearch) {
    return <Lf {...base} options={withSaved(opts ?? [], value)} onSearch={onSearch} />
  }
  return <Tf {...base} />
}

function keyPane(
  meta: S,
  rows: readonly M.OrderedKeySlot[],
  openCtl: OpenCtl,
  readOnly: B,
  ops: KeyOps,
  paneMix: ReturnType<typeof css>,
): RN {
  const [id = '', title = '', emptyText = '', addLabel = '', removeLabel = '', hint] =
    meta.split('|')
  const [[open, setOpen], [add, update, move, remove]] = [openCtl, ops]
  const count = P.summaryText([{ count: rows.length, noun: 'key' }])
  const renderSummary = (slot: M.OrderedKeySlot) => (
    <span mix={rowCss}>
      <span mix={numCss}>{`${slot.index + 1}`}</span>
      <span mix={slot.value ? valCss : subCss}>{slot.value || 'Unnamed key'}</span>
    </span>
  )
  const renderEditor = (slot: M.OrderedKeySlot) => {
    const tfP = { id: `${id}-val-${slot.index}`, label: 'Key name', value: slot.value }
    return <Tf {...tfP} disabled={readOnly} onChange={(next) => update(slot.index, next)} />
  }
  const p1 = { id, rows, renderSummary, renderEditor, emptyText, addLabel, removeLabel }
  const p2 = {
    expandedIndex: open,
    onExpandedChange: setOpen,
    onAdd: () => (setOpen(rows.length), add()),
    onRemove: (i: N) => (setOpen(shiftOpen(open, i)), remove(i)),
    onMove: (i: N, off: -1 | 1) => (setOpen(i + off), move(i, off)),
    readOnly,
  }
  const head = [
    <span mix={paneTitleCss}>{title}</span>,
    count ? <span mix={countCss}>{count}</span> : null,
  ]
  return (
    <div aria-label={title} mix={paneMix}>
      <div mix={rowCss}>{head}</div>
      {hint ? <p mix={subCss}>{hint}</p> : null}
      {P.renderRowList({ ...p1, ...p2 })}
    </div>
  )
}

function resolveTpMode(v: M.CrossReferenceEditorView, st: XrefState): TpMode {
  if (v.thirdPartyAppId !== st.lastTp) {
    if (v.thirdPartyAppId !== '') {
      st.tpModeOverride = undefined
    }
    st.lastTp = v.thirdPartyAppId
  }
  return v.thirdPartyAppId === '' ? (st.tpModeOverride ?? v.thirdPartyMode) : v.thirdPartyMode
}

function thirdPartyInput(
  tpMode: TpMode,
  v: M.CrossReferenceEditorView,
  dis: B,
  groups: Groups | undefined,
  onChange: (next: S) => void,
): readonly [RN, RN] {
  const b1 = {
    id: 'xref-third-party',
    disabled: dis,
    describedBy: 'xref-third-party-hint',
    onChange,
  }
  if (tpMode !== 'value' || !groups?.length) {
    const val = tpMode === 'value' ? v.thirdPartyValueName : v.thirdPartyAppId
    return [<TextInput {...b1} value={val} />, null]
  }
  const [val, miss] = [v.thirdPartyValueName, isMissing(v.thirdPartyValueName, groups)]
  const options = miss ? [{ value: val, label: `${val} (missing)` }] : undefined
  const s2 = { value: val, options, groups, placeholder: val ? undefined : 'Choose a value' }
  const badge = miss ? (
    <div>
      <StatusBadge tone="danger" icon="alert" label="Missing source" />
    </div>
  ) : null
  return [<Select {...b1} {...s2} />, badge]
}

function thirdParty(
  p: CrossReferenceEditorProps,
  v: M.CrossReferenceEditorView,
  emit: Emit,
  st: XrefState,
): RN {
  const [raw, ed, tpMode] = [p.rawSnapshot, v.editableFlags.thirdPartyAppId, resolveTpMode(v, st)]
  const dis = p.readOnly === true || !ed
  const onMode = (next: TpMode) => {
    st.tpModeOverride = next
    const src = next === 'value' ? v.thirdPartyAppId.trim() : v.thirdPartyValueName
    if (src !== '') {
      emit(M.patchCrossReferenceThirdPartyAppId(raw, src, next))
    }
    st.rr()
  }
  const onChange = (next: S) => {
    if (tpMode === 'value' && next === '') {
      st.tpModeOverride = 'value'
    }
    emit(M.patchCrossReferenceThirdPartyAppId(raw, next, tpMode))
  }
  const [valCtl, missEl] = thirdPartyInput(tpMode, v, dis, p.valueOptions, onChange)
  const modeSeg = seg("Other system's ID", tpMode, 'fixed:Fixed|value:From a value', dis, onMode)
  const fP = {
    id: 'xref-third-party',
    label: "Other system's ID",
    hint: ed ? TP_HINTS[tpMode] : 'Kept as saved',
  }
  return (
    <Field {...fP}>
      <div mix={col8Css}>{[modeSeg, valCtl, missEl]}</div>
    </Field>
  )
}

/** Native §6.13 Cross Reference component editor built on the shared 5-band surface. */
export function CrossReferenceEditor(handle: Handle<CrossReferenceEditorProps>) {
  const rr = () => requestRender(handle)
  const open = { inputKeys: undefined as N | undefined, outputKeys: undefined as N | undefined }
  const st: XrefState = { open, tpModeOverride: undefined, lastTp: '', rr }
  return () => {
    const p = handle.props
    const [raw, ro] = [p.rawSnapshot, p.readOnly === true]
    const v = M.readCrossReferenceEditorModel(raw)
    const emit: Emit = (xs) => (xs.length > 0 ? p.onPatchWire(xs) : undefined)
    const onObj = (s: S) => emit(M.patchCrossReferenceObjectType(raw, s))
    const onDir = (n: M.CrossReferenceDirection) =>
      emit(M.patchCrossReferenceOutbound(raw, n === 'out_of_jde'))
    const objEl = objType('xref-object-type', v.objectType, v.editableFlags.objectType, p, onObj)
    const dirSpec = 'into_jde:Into JD Edwards|out_of_jde:Out of JD Edwards'
    const dirSeg = seg('Direction', v.direction, dirSpec, ro || !v.editableFlags.outbound, onDir)
    const dirHint = v.editableFlags.outbound ? DIR_HINTS[v.direction] : 'Kept as saved'
    const dirEl = (
      <div mix={col4Css}>
        {[<span mix={lblCss}>Direction</span>, dirSeg, <p mix={subCss}>{dirHint}</p>]}
      </div>
    )
    const bucket = (b: M.CrossReferenceKeyBucket, paneMix: ReturnType<typeof css>) => {
      const ops: KeyOps = [
        () => emit(M.patchInsertCrossReferenceKey(raw, b, '')),
        (i, val) => emit(M.patchUpdateCrossReferenceKey(raw, b, i, val)),
        (i, off) => emit(M.patchMoveCrossReferenceKey(raw, b, i, i + off)),
        (i) => emit(M.patchDeleteCrossReferenceKey(raw, b, i)),
      ]
      const ctl: OpenCtl = [st.open[b], (i) => ((st.open[b] = i), rr())]
      return keyPane(BUCKET_META[b], v[b], ctl, ro || !v.editableFlags[b], ops, paneMix)
    }
    const work = (
      <div data-xref-keys="" mix={twoPaneCss}>
        {[bucket('inputKeys', leftPaneCss), bucket('outputKeys', rightPaneCss)]}
      </div>
    )
    const tBody = [objEl, dirEl, thirdParty(p, v, emit, st)]
    return surface('cross_reference', p, ['Cross reference target', XREF_LINK], tBody, work)
  }
}

/** Native §6.14 White List component editor built on the shared 5-band surface. */
export function WhiteListEditor(handle: Handle<WhiteListEditorProps>) {
  let openKey: N | undefined
  const rr = () => requestRender(handle)
  return () => {
    const p = handle.props
    const [raw, ro] = [p.rawSnapshot, p.readOnly === true]
    const v = M.readWhiteListEditorModel(raw)
    const emit: Emit = (xs) => (xs.length > 0 ? p.onPatchWire(xs) : undefined)
    const onObj = (s: S) => emit(M.patchWhiteListObjectType(raw, s))
    const objEl = objType('wl-object-type', v.objectType, v.editableFlags.objectType, p, onObj)
    const ops: KeyOps = [
      () => emit(M.patchInsertWhiteListKey(raw, '')),
      (i, val) => emit(M.patchUpdateWhiteListKey(raw, i, val)),
      (i, off) => emit(M.patchMoveWhiteListKey(raw, i, i + off)),
      (i) => emit(M.patchDeleteWhiteListKey(raw, i)),
    ]
    const ctl: OpenCtl = [openKey, (i) => ((openKey = i), rr())]
    const work = keyPane(WL_META, v.inputKeys, ctl, ro || !v.editableFlags.inputKeys, ops, col8Css)
    return surface('whitelist', p, ['White list target', WL_LINK], objEl, work)
  }
}

const g1 = { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', minWidth: 0 } as const
const [q720, b1] = ['@container (max-width: 720px)', `1px solid ${C.border}`] as const
const [col4Css, col8Css, col16Css] = [
  css({ ...g1, gap: '4px' }),
  css({ ...g1, gap: '8px' }),
  css({ ...g1, gap: '16px' }),
]
const twoPaneCss = css({
  ...g1,
  gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
  alignItems: 'start',
  [q720]: { gridTemplateColumns: 'minmax(0, 1fr)' },
})
const leftPaneCss = css({
  ...g1,
  gap: '8px',
  paddingInlineEnd: '16px',
  [q720]: { paddingInlineEnd: 0, paddingBottom: '16px' },
})
const rightPaneCss = css({
  ...g1,
  gap: '8px',
  borderInlineStart: b1,
  paddingInlineStart: '16px',
  [q720]: { borderInlineStart: 'none', borderTop: b1, paddingInlineStart: 0, paddingTop: '16px' },
})
const rowCss = css({ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 })
const subBase = { fontSize: T.xs, color: C.textSecondary } as const
const tabSub = { ...subBase, fontVariantNumeric: 'tabular-nums' } as const
const countCss = css({ ...tabSub, marginInlineStart: 'auto' })
const numCss = css({ ...tabSub, flexShrink: 0 })
const paneTitleCss = css({ fontSize: T.sm, fontWeight: 600, color: C.text })
const valCss = css({ fontSize: T.sm, color: C.text })
const lblCss = css({ ...subBase, fontWeight: 600 })
const subCss = css({ ...subBase, margin: 0 })
const linkRowCss = css({ paddingTop: '4px' })
