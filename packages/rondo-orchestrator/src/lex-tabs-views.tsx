import { css, type Handle, type RemixNode as RN } from 'remix/component'
import * as UI from '@tamesystems/rondo-ui'
import * as P from './component-editor-primitives.tsx'
import type { WirePatch, WirePathSegment } from './graph-ir.ts'
import * as M from './lex-editor-model.ts'

type S = string
type N = number
type B = boolean
type Rec = Readonly<Record<S, unknown>>
type Opt = UI.SelectOption
type FlatRow = { readonly item: M.LexStructureItemView; readonly depth: N }
type BasePatch = { readonly name?: S; readonly dict?: S; readonly dataType?: S }
type Emit = (patches: readonly WirePatch[], nextOpen?: N | null) => void
type Ctx = { readonly p: LexEditableTabProps; readonly ro: B; readonly emit: Emit }
type ListKind = 'structure' | 'variables'
type DelItem = { readonly path: readonly WirePathSegment[]; readonly index: N }

export type LexTabId = 'structure' | 'variables' | 'logic' | 'tests'
export interface LexTabHeaderProps {
  readonly view: M.LexDefinitionView
  readonly activeTab: LexTabId
  readonly onTabChange: (next: LexTabId) => void
  readonly idPrefix?: S | undefined
}
export interface LexEditableTabProps {
  readonly rawSnapshot: Rec
  readonly view?: M.LexDefinitionView | undefined
  readonly readOnly?: B | undefined
  readonly idPrefix?: S | undefined
  readonly dataDictionaryOptions?: readonly Opt[] | undefined
  readonly onSearchDataDictionary?: ((query: S) => Promise<readonly Opt[]>) | undefined
  readonly onPatchWire: (patches: readonly WirePatch[]) => void
}
export type LexStructureTabProps = LexEditableTabProps
export type LexVariablesTabProps = LexEditableTabProps
export interface LexTestsTabProps {
  readonly view: M.LexDefinitionView
  readonly idPrefix?: S | undefined
}

const { Banner, Button: Btn, color: C, font, Icon, LookupField: Lf, plural } = UI
const { requestRender, SegmentedControl: Seg, segmentedPanelId, segmentedTabId } = UI
const { SelectField: Sel, StatusBadge, SwitchField: Sw, TextField: Tf, typeScale: T } = UI

const PREFIX = 'lex-editor'
const DATA_TYPES: readonly Opt[] = 'String Numeric Date Character Boolean UTime Object'
  .split(' ')
  .map((value) => ({ value, label: value }))
const IO: readonly (readonly [M.LexIoDirection, S])[] = [
  ['IN', 'In'],
  ['OUT', 'Out'],
  ['BOTH', 'Both'],
]
const IO_LBL = Object.fromEntries(IO) as Readonly<Record<M.LexIoDirection, S>>
const TESTS_NOTE = 'Saved tests are kept as saved. Editing them here arrives in a later release'
const PARSE_HEAD = "Couldn't read this logic extension definition"
const PARSE_GUIDE = 'Check the saved definition before making changes'
const COPY: Readonly<Record<ListKind, S>> = {
  structure: 'lex-structure|No inputs or outputs yet|Add input or output|Remove input or output',
  variables: 'lex-variables|No variables yet|Add variable|Remove variable',
}

const nz = (n: N): N | undefined => (n > 0 ? n : undefined)
const shift = (cur: N | undefined, rm: N): N | undefined =>
  cur === undefined || cur === rm ? undefined : cur - Number(cur > rm)
const withSaved = (opts: readonly Opt[], saved: S): readonly Opt[] => {
  const t = saved.trim()
  return t && !opts.some((o) => o.value === t) ? [...opts, { value: t, label: t }] : opts
}
const nextUnused = (items: readonly { readonly name: S }[], pre: S): S => {
  const used = new Set(items.map((x) => x.name.trim().toLowerCase()))
  let n = 1
  while (used.has(`${pre}_${n}`.toLowerCase())) {
    n += 1
  }
  return `${pre}_${n}`
}
const flatten = (xs: readonly M.LexStructureItemView[], depth = 0): readonly FlatRow[] =>
  xs.flatMap((item) => [{ item, depth }, ...flatten(item.children, depth + 1)])
const countTree = (xs: readonly M.LexStructureItemView[]): N =>
  xs.reduce((acc, it) => acc + 1 + countTree(it.children), 0)
const fmtVal = (v: unknown): S => {
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
    return String(v)
  }
  return v === null || v === undefined ? '' : (JSON.stringify(v) ?? '')
}
const spn = (t: S, mix?: ReturnType<typeof css>) => <span mix={mix}>{t}</span>
const box = (mix: ReturnType<typeof css>, ...xs: RN[]) => <div mix={mix}>{xs}</div>
const tf = (id: S, label: S, value: S, disabled: B, onChange: (s: S) => void) => (
  <Tf {...{ id, label, value, disabled, onChange }} />
)
const sw = (id: S, label: S, checked: B, disabled: B, onChange: (b: B) => void) => (
  <Sw {...{ id, label, checked, disabled, onChange }} />
)
const parseBanner = (v: M.LexDefinitionView): RN =>
  v.parseError ? <Banner tone="danger" headline={PARSE_HEAD} guidance={PARSE_GUIDE} /> : null
const tabPanel = (pre: S, tab: LexTabId, kids: RN): RN => {
  const a = { role: 'tabpanel' as const, id: segmentedPanelId(pre, tab), 'data-lex-tab': tab }
  return <div {...{ ...a, 'aria-labelledby': segmentedTabId(pre, tab), mix: col12 }}>{kids}</div>
}

function baseFields(
  id: S,
  it: { readonly name: S; readonly dict: S; readonly dataType: S },
  { p, ro }: Ctx,
  patch: (u: BasePatch) => void,
): RN {
  const dO = withSaved(p.dataDictionaryOptions ?? [], it.dict)
  const dP = { id: `${id}-dict`, label: 'Data dictionary', value: it.dict, disabled: ro }
  const tO = withSaved(DATA_TYPES, it.dataType)
  const tP = { id: `${id}-type`, label: 'Data type', value: it.dataType, disabled: ro }
  const f1 = tf(`${id}-name`, 'Name', it.name, ro, (name) => patch({ name }))
  const onD = (dict: S) => patch({ dict })
  const onT = (dataType: S) => patch({ dataType })
  const f2 = <Lf {...dP} options={dO} onSearch={p.onSearchDataDictionary} onChange={onD} />
  return [f1, f2, <Sel {...tP} options={tO} onChange={onT} />]
}

function itemSummary(name: S, dict: S, parts: readonly S[], depth = 0, parent = false): RN {
  const style = depth > 0 ? { paddingInlineStart: `${depth * 16}px` } : undefined
  const a = { 'data-lex-depth': depth > 0 ? String(depth) : undefined, style, mix: rowCss }
  const ic = parent ? <Icon name="chevronDown" size={12} /> : null
  const cd = dict ? <code mix={monoCss}>{dict}</code> : null
  return (
    <span {...a}>
      {[ic, spn(name, nameCss), cd, spn(parts.filter(Boolean).join(' · '), subCss)]}
    </span>
  )
}

function structSummary({ item, depth }: FlatRow): RN {
  const n = item.children.length
  const arr = n > 0 ? `Array · ${plural(n, 'field')}` : 'Array'
  const r = item.required ? 'Required' : ''
  const a = item.isArray || n > 0 ? arr : ''
  const parts = [item.dataType, IO_LBL[item.ioType], r, a]
  return itemSummary(item.name || 'Unnamed field', item.dict, parts, depth, n > 0)
}

function varSummary(v: M.LexVariableView): RN {
  const d = v.defaultValue ? `Default ${v.defaultValue}` : ''
  return itemSummary(v.name || 'Unnamed variable', v.dict, [
    v.dataType,
    v.isArray ? 'Array' : '',
    d,
  ])
}

/** §6.8 Logic Extension 4-tab bar with non-zero count badges and `isValid` StatusBadge. */
export function renderLexTabHeader(props: LexTabHeaderProps): RN {
  const { view, activeTab, onTabChange } = props
  const options: readonly P.EditorModeOption<LexTabId>[] = [
    { value: 'structure', label: 'Inputs and outputs', badge: nz(view.structure.length) },
    { value: 'variables', label: 'Variables', badge: nz(view.variables.length) },
    { value: 'logic', label: 'Logic', badge: nz(view.totalStatements) },
    { value: 'tests', label: 'Tests', badge: nz(view.testSuite.length) },
  ]
  const ok = view.isValid
  const st = ok
    ? ({ tone: 'success', icon: 'checkCircle', label: 'Valid' } as const)
    : ({ tone: 'danger', icon: 'alert', label: 'Has errors' } as const)
  const trailing = <StatusBadge {...st} />
  const a = { ariaLabel: 'Logic extension sections', role: 'tablist' as const, options, trailing }
  const b = { idPrefix: props.idPrefix ?? PREFIX, activeValue: activeTab, onChange: onTabChange }
  return P.renderEditorModeBar({ ...a, ...b })
}

function renderStructEditor({ item }: FlatRow, idx: N, ctx: Ctx): RN {
  const { p, ro, emit } = ctx
  const raw = p.rawSnapshot
  const patch = (u: Parameters<typeof M.patchLexUpdateStructureItem>[2]) =>
    emit(M.patchLexUpdateStructureItem(raw, item.path, u))
  const ioOpts = IO.map(([value, label]) => ({ value, label, disabled: ro }))
  const onAddChild = () => {
    const lp = item.children[0]?.path.slice(0, -1) ?? [...item.path, 'structure']
    const it = { name: nextUnused(item.children, 'Field'), dataType: 'String', ioType: item.ioType }
    emit(M.patchLexInsertStructureItem(raw, it, lp), idx + 1 + countTree(item.children))
  }
  const segP = { role: 'group' as const, ariaLabel: 'Direction', value: item.ioType }
  const seg = <Seg {...segP} options={ioOpts} onChange={(ioType) => patch({ ioType })} />
  const cLbl = `Add field to ${item.name || 'structure'}`
  const cBtn = (
    <Btn variant="ghost" size="sm" onPress={onAddChild}>
      {cLbl}
    </Btn>
  )
  const addC = !ro && (item.isArray || item.children.length > 0) ? box(fullRow, cBtn) : null
  const fR = sw(`lex-st-req-${idx}`, 'Required', item.required, ro, (r) => patch({ isRequired: r }))
  const fA = sw(`lex-st-arr-${idx}`, 'Array', item.isArray, ro, (isArray) => patch({ isArray }))
  const dir = box(gap4, spn('Direction', lblCss), seg)
  return [baseFields(`lex-st-${idx}`, item, ctx, patch), dir, fR, fA, addC]
}

function renderVarEditor(v: M.LexVariableView, idx: N, ctx: Ctx): RN {
  const { p, ro, emit } = ctx
  const patch = (u: Parameters<typeof M.patchLexUpdateVariable>[2]) =>
    emit(M.patchLexUpdateVariable(p.rawSnapshot, v.path, u))
  const fD = tf(`lex-var-def-${idx}`, 'Default value', v.defaultValue, ro, (d) =>
    patch({ defaultValue: d }),
  )
  const fA = sw(`lex-var-arr-${idx}`, 'Array', v.isArray, ro, (isArray) => patch({ isArray }))
  return [baseFields(`lex-var-${idx}`, v, ctx, patch), fD, fA]
}

function LexEditableListTab(handle: Handle<LexEditableTabProps & { readonly kind: ListKind }>) {
  let openRow: N | undefined
  const setOpen = (next: N | undefined) => ((openRow = next), requestRender(handle))
  return () => {
    const p = handle.props
    const raw = p.rawSnapshot
    const view = p.view ?? M.readLexDefinitionModel(raw)
    const ro = p.readOnly === true || Boolean(view.parseError)
    const emit: Emit = (xs, nextOpen) => {
      if (xs.length === 0) {
        return
      }
      if (nextOpen !== undefined) {
        setOpen(nextOpen === null ? undefined : nextOpen)
      }
      p.onPatchWire(xs)
    }
    const ctx: Ctx = { p, ro, emit }
    const [id = '', emptyText = '', addLabel = '', removeLabel = ''] = COPY[p.kind].split('|')
    const base = { id, emptyText, addLabel, removeLabel, readOnly: ro }
    const exp = { expandedIndex: openRow, onExpandedChange: setOpen }
    const del = (fn: typeof M.patchLexDeleteStructureItem, it: DelItem | undefined, i: N) =>
      it ? emit(fn(raw, it.path.slice(0, -1), it.index), shift(openRow, i) ?? null) : undefined
    let list: RN
    if (p.kind === 'structure') {
      const rows = flatten(view.structure)
      const it0 = () => ({
        name: nextUnused(view.structure, 'Field'),
        dataType: 'String',
        ioType: 'IN' as const,
      })
      const onAdd = () => emit(M.patchLexInsertStructureItem(raw, it0()), rows.length)
      const onRemove = (i: N) => del(M.patchLexDeleteStructureItem, rows[i]?.item, i)
      const renderEditor = (r: FlatRow, i: N) => renderStructEditor(r, i, ctx)
      const cfg = { rows, renderSummary: structSummary, renderEditor, onAdd, onRemove }
      list = P.renderRowList({ ...base, ...exp, ...cfg })
    } else {
      const rows = view.variables
      const v0 = () => ({ name: nextUnused(rows, 'Var'), dataType: 'String' })
      const onAdd = () => emit(M.patchLexInsertVariable(raw, v0()), rows.length)
      const onRemove = (i: N) => del(M.patchLexDeleteVariable, rows[i], i)
      const renderEditor = (v: M.LexVariableView, i: N) => renderVarEditor(v, i, ctx)
      const cfg = { rows, renderSummary: varSummary, renderEditor, onAdd, onRemove }
      list = P.renderRowList({ ...base, ...exp, ...cfg })
    }
    return tabPanel(p.idPrefix ?? PREFIX, p.kind, [parseBanner(view), list])
  }
}

/** §6.8 Logic Extension `Inputs and outputs` (`structure[]`) tab body. */
export const renderLexStructureTab = (props: LexStructureTabProps): RN => (
  <LexEditableListTab {...props} kind="structure" />
)

/** §6.8 Logic Extension `Variables` (`variables[]`) tab body. */
export const renderLexVariablesTab = (props: LexVariablesTabProps): RN => (
  <LexEditableListTab {...props} kind="variables" />
)

function kvGroup(heading: S, record: Rec): RN {
  const entries = Object.entries(record)
  const row = ([k, v]: [S, unknown]) => (
    <div key={k} mix={kvRowCss}>
      {[<code mix={monoCss}>{k}</code>, spn(fmtVal(v), valCss)]}
    </div>
  )
  const body = entries.length === 0 ? spn('None', subCss) : box(gap4, entries.map(row))
  return box(gap4, spn(heading, lblCss), body)
}

/** §6.8 Logic Extension read-only `Tests` (`testSuite[]`) tab body. */
export function renderLexTestsTab(props: LexTestsTabProps): RN {
  const { view } = props
  const cases = view.testSuite.map((tc) => {
    const desc = tc.description ? spn(tc.description, subCss) : null
    const grid = box(
      testGridCss,
      kvGroup('Inputs', tc.inputs),
      kvGroup('Expected values', tc.expected),
    )
    return (
      <div key={`lex-test-${tc.index}`} data-lex-test-case="" mix={testRowCss}>
        {[box(gap4, spn(tc.name, nameCss), desc), grid]}
      </div>
    )
  })
  const rows = cases.length === 0 ? <p mix={subCss}>No saved tests yet</p> : box(testListCss, cases)
  const kids: RN = [parseBanner(view), <p mix={subCss}>{TESTS_NOTE}</p>, rows]
  return tabPanel(props.idPrefix ?? PREFIX, 'tests', kids)
}

const col = { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', minWidth: 0 } as const
const [col12, gap4] = [css({ ...col, gap: '12px' }), css({ ...col, gap: '4px' })]
const fullRow = css({ gridColumn: '1 / -1' })
const rowCss = css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' })
const nameCss = css({ fontSize: T.sm, fontWeight: 600, color: C.text })
const lblCss = css({ fontSize: T.xs, fontWeight: 600, color: C.textSecondary })
const subCss = css({ margin: 0, fontSize: T.xs, color: C.textSecondary })
const valCss = css({ fontSize: T.xs, color: C.text, overflowWrap: 'anywhere' })
const monoCss = css({ fontFamily: font.mono, fontSize: T.xxs, color: C.textSecondary })
const testListCss = css({ ...col, borderTop: `1px solid ${C.border}` })
const testRowCss = css({
  ...col,
  gap: '8px',
  padding: '12px 0',
  borderBottom: `1px solid ${C.border}`,
})
const grid2 = {
  '@container (min-width: 600px)': { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' },
}
const testGridCss = css({ ...col, gap: '12px', ...grid2 })
const kvRowCss = css({ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: '8px' })
