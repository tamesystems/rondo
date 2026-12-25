import { css, on, type Handle, type RemixNode as RN } from 'remix/component'
import * as UI from '@tamesystems/rondo-ui'
import { EDIT_IN_ORACLE_NOTICE } from './KeptAsSavedSection.tsx'
import * as P from './component-editor-primitives.tsx'
import type { WirePatch } from './graph-ir.ts'
import * as M from './lex-editor-model.ts'

type S = string
type N = number
type B = boolean
type Rec = Readonly<Record<S, unknown>>
type Emit = (patches: readonly WirePatch[]) => void
type Opt = UI.SelectOption
type Groups = readonly UI.SelectOptionGroup[]
type Stmt = M.LexOutlineStatementView
type Mix = ReturnType<typeof css>
type SharedP = { readonly rawSnapshot: Rec; readonly readOnly?: B | undefined } & {
  readonly onPatchWire: Emit
}
type AssignP = { raw: Rec; stmt: Stmt; ro: B; grps: Groups | undefined; emit: Emit }
type RowCtx = { raw: Rec; ro: B; selKey: S | undefined; col: Set<S>; emit: Emit } & {
  sel: (s: Stmt) => void
  tog: (k: S) => void
}
export type LexStatementPaletteProps = {
  readonly id?: S | undefined
  readonly onInsert: (nativeType: M.LexNativeStatementType) => void
  readonly onClose: () => void
}
export type LexOutlineMasterProps = SharedP & {
  readonly view?: M.LexDefinitionView | undefined
  readonly selectedPathKey?: S | undefined
  readonly onSelectStatement?: ((stmt: Stmt) => void) | undefined
}
export type LexStatementDetailProps = SharedP & {
  readonly statement: Stmt | undefined
  readonly valueOptions?: Groups | undefined
}

const { Banner, Button: Btn, color: C, density: D, elevation: E, Field, font, Icon } = UI
const { plural, requestRender, Select, SelectField: Sel, TextField: Tf, TextInput } = UI
const { ToggleButton: Tb, Tooltip, typeScale: T, zIndex: Z } = UI
const PAL = new Map(M.LEX_STATEMENT_PALETTE.map((e) => [e.nativeType, e]))
const PARSE_H = "Couldn't read this logic extension definition"
const PARSE_G = 'Check the saved definition before making changes'
const sp = (s: S, d = '|') => s.split(d)
const DATA =
  't=fetchSingle:Fetch single|select:Select|fetchNext:Fetch next|insert:Insert|update:Update|delete:Delete;a=append:Append|length:Store length|clear:Clear;e=error:Error|warning:Warning|info:Info###tableIO=top:Operation:tableOperation:operation:t|tbl:Table:tableName:tableName;bsfn=bo:Business function object:bfnTemplate:templateName|bf:Function name:bfnName:functionName;arrayFunction=an:Array:arrayName:arrayName|aa:Action:arrayAction:action:a|av:Value:arrayValue:value;error=el:Severity:errorLevel:level:e|em:Message:errorMessage:message'
const [O_RAW = '', S_RAW = ''] = sp(DATA, '###')
const mkO = (s: S): readonly Opt[] =>
  sp(s).map((p) => ({ value: sp(p, ':')[0] ?? '', label: sp(p, ':')[1] ?? '' }))
const OPTS = Object.fromEntries(
  sp(O_RAW, ';').map((r) => [sp(r, '=')[0] ?? '', mkO(sp(r, '=')[1] ?? '')]),
) as Readonly<Record<S, readonly Opt[]>>
const SPECS = Object.fromEntries(sp(S_RAW, ';').map((r) => sp(r, '='))) as Readonly<Record<S, S>>

export const lexStatementPathKey = (s: Stmt): S => JSON.stringify(s.path)
const iconOf = (s: Stmt): UI.IconName => (s.paletteType && PAL.get(s.paletteType)?.icon) || 'list'
const withSaved = (os: readonly Opt[], v: S, t = v.trim()) =>
  t && !os.some((o) => o.value === t) ? [...os, { value: t, label: t }] : os
const shift = (c: N | undefined, rm: N) => (c === undefined || c === rm ? undefined : c - +(c > rm))
const flat = (xs: readonly Stmt[]): readonly Stmt[] =>
  xs.flatMap((s) => [s, ...s.branches.flatMap((b) => flat(b.statements))])
const palHit = (e: M.LexStatementPaletteEntry, q: S) =>
  `${e.label} ${e.description} ${e.nativeType} ${e.keywords.join(' ')}`.toLowerCase().includes(q)
const pad = (d: N) => (d > 0 ? { paddingInlineStart: `${d * 16}px` } : undefined)
const spn = (t: S, m?: Mix | readonly Mix[]) => <span mix={m}>{t}</span>
const pTxt = (t: S) => <p mix={subCss}>{t}</p>
const box = (m: Mix, ...xs: RN[]) => <div mix={m}>{xs}</div>
const dBox = (a: Record<S, unknown>, kids: RN) => <div {...a}>{kids}</div>
const ic = (name: UI.IconName, size = 14, color?: S) => <Icon {...{ name, size, color }} />
const btn = (v: UI.ButtonVariant, l: RN, onPress: () => void, x?: Partial<UI.ButtonProps>) => (
  <Btn {...{ variant: v, size: 'sm', onPress, ...x }}>{l}</Btn>
)
const tf = (id: S, label: S, value: S, disabled: B, onChange: (s: S) => void) => (
  <Tf {...{ id, label, value, disabled, onChange }} />
)
const sel = (id: S, label: S, value: S, opts: readonly Opt[], dis: B, onCh: (s: S) => void) => (
  <Sel {...{ id, label, value, options: withSaved(opts, value), disabled: dis, onChange: onCh }} />
)
const icBtn = (name: UI.IconName, label: S, onPress: () => void, disabled?: B): RN => (
  <Tooltip key={label} label={label} align="end">
    {btn('ghost', ic(name), onPress, { ariaLabel: label, disabled })}
  </Tooltip>
)
function valField(id: S, label: S, val: S, dis: B, grps: Groups | undefined, onCh: (s: S) => void) {
  if (!grps?.length) {
    return tf(id, label, val, dis, onCh)
  }
  const has = !val.trim() || grps.some((g) => g.options.some((o) => o.value === val))
  const o = { id, value: val, options: has ? undefined : [{ value: val, label: val }] }
  const b = { groups: grps, disabled: dis, onChange: onCh, placeholder: val ? undefined : label }
  return <Field {...{ id, label }}>{<Select {...o} {...b} />}</Field>
}
const palOpt = (e: M.LexStatementPaletteEntry): RN => (
  <span mix={palRowCss}>
    <span mix={palIcCss}>{ic(e.icon, 14, C.brand)}</span>
    <span mix={palTxtCss}>{[spn(e.label, lblCss), spn(e.description, [subCss, trCss])]}</span>
  </span>
)

function LexStatementPalette(handle: Handle<LexStatementPaletteProps>) {
  const ctrl = UI.createListboxController(`lex-stmt-palette-${handle.props.id ?? 'main'}`)
  let [query, focused] = ['', false]
  const rr = () => requestRender(handle)
  return () => {
    const { onInsert, onClose } = handle.props
    const q = query.trim().toLowerCase()
    const items = q ? M.LEX_STATEMENT_PALETTE.filter((e) => palHit(e, q)) : M.LEX_STATEMENT_PALETTE
    const choose = (e: M.LexStatementPaletteEntry) => onInsert(e.nativeType)
    const lbA = { controller: ctrl, ariaLabel: 'Statement types', items, maxHeight: '280px' }
    const lbB = { getKey: (e: M.LexStatementPaletteEntry) => e.nativeType, onSelect: choose }
    const lbC = { optionMix: palOptCss, activeOptionMix: tintCss, renderOption: palOpt }
    const lb = UI.renderAccessibleListbox({ ...lbA, ...lbB, ...lbC, onRender: rr })
    const iA = { type: 'search' as const, size: 'sm' as const, leadingIcon: 'search' as const }
    const iB = { ariaLabel: 'Find a statement type', placeholder: 'Find a statement type' }
    const kO = { open: true, items, onSelect: choose, onEscape: onClose, onRender: rr }
    const onRef = (el: HTMLInputElement) => !focused && ((focused = true), el.focus())
    const onCh = (n: S) => ((query = n), ctrl.reset(), rr())
    const iC = { value: query, autoFocus: true, onInputRef: onRef, onChange: onCh }
    const ip = { ...iA, ...iB, ...ctrl.comboboxProps(true, items.length), ...iC }
    const stop = on<HTMLDivElement, 'click'>('click', (ev) => ev.stopPropagation())
    const body = items.length ? lb : pTxt(`No statement types match “${query.trim()}”`)
    const inp = <TextInput {...ip} onKeyDown={(e) => ctrl.handleKeyDown(e, kO)} />
    return dBox({ 'data-lex-statement-palette': '', mix: [palBoxCss, stop] }, [inp, body])
  }
}
/** §6.8 searchable 14-type Logic Extension statement palette. */
export const renderLexStatementPalette = (p: LexStatementPaletteProps): RN => (
  <LexStatementPalette {...p} />
)

function rowKeyPatches(ev: KeyboardEvent, raw: Rec, s: Stmt): readonly WirePatch[] {
  if (ev.altKey && (ev.key === 'ArrowUp' || ev.key === 'ArrowDown')) {
    const to = s.indexInList + (ev.key === 'ArrowUp' ? -1 : 1)
    return M.patchLexMoveStatement(raw, s.listPath, s.indexInList, to)
  }
  const tab = ev.key === 'Tab' && !ev.altKey && !ev.ctrlKey && !ev.metaKey
  const inActs = ev.target instanceof HTMLElement && ev.target.closest('[data-lex-row-actions]')
  const dir = ev.shiftKey ? 'outdent' : 'indent'
  return tab && !inActs ? M.patchLexIndentStatement(raw, s.listPath, s.indexInList, dir) : []
}
function handleRowKey(ev: KeyboardEvent, raw: Rec, s: Stmt, ro: B, emit: Emit): void {
  const ps = ro ? [] : rowKeyPatches(ev, raw, s)
  if (ps.length > 0) {
    ev.preventDefault()
    ev.stopPropagation()
    emit(ps)
  }
}

function renderOutlineNode(s: Stmt, count: N, ctx: RowCtx): RN {
  const { raw, ro, selKey, col, sel: onSel, tog: onTog, emit } = ctx
  const [key, hasBr] = [lexStatementPathKey(s), s.branches.length > 0]
  const [isSel, isCol] = [key === selKey, hasBr && col.has(key)]
  const cX = { ariaExpanded: !isCol, ariaLabel: isCol ? 'Expand block' : 'Collapse block' }
  const cIc = ic(isCol ? 'chevronRight' : 'chevronDown', 12)
  const chev = hasBr ? btn('ghost', cIc, () => onTog(key), cX) : null
  const cnt = isCol && s.childCount > 0 ? spn(plural(s.childCount, 'statement'), tabCss) : null
  const lnS = spn(String(s.lineNumber), lineCss)
  const icS = (
    <span data-lex-stmt-icon="" mix={stmtIcCss}>
      {ic(iconOf(s), 14, C.brand)}
    </span>
  )
  const tP = { variant: 'bare' as const, fullWidth: true, pressed: isSel, onToggle: () => onSel(s) }
  const mv = (o: -1 | 1) =>
    emit(M.patchLexMoveStatement(raw, s.listPath, s.indexInList, s.indexInList + o))
  const rm = () => emit(M.patchLexDeleteStatement(raw, s.listPath, s.indexInList))
  const a1 = icBtn('arrowUp', 'Move up', () => mv(-1), s.indexInList === 0)
  const a2 = icBtn('arrowDown', 'Move down', () => mv(1), s.indexInList === count - 1)
  const aK = [a1, a2, icBtn('trash', 'Remove statement', rm)]
  const acts = ro ? null : dBox({ 'data-lex-row-actions': '', mix: actsCss }, aK)
  const rA = { 'data-lex-stmt-row': '', 'data-lex-stmt-line': String(s.lineNumber) }
  const rB = { 'data-lex-stmt-type': s.nativeType, 'data-lex-depth': String(s.depth) }
  const onK = on<HTMLDivElement, 'keydown'>('keydown', (e) => handleRowKey(e, raw, s, ro, emit))
  const mix = [isSel ? selRowCss : rowCss, onK]
  const tb = <Tb {...tP}>{<span mix={fxCss}>{[lnS, icS, spn(s.summary, sumCss), cnt]}</span>}</Tb>
  const slot = (
    <span data-lex-chevron-slot="true" mix={chevCss}>
      {chev}
    </span>
  )
  const row = dBox({ ...rA, ...rB, style: pad(s.depth), mix }, [slot, box(mainCss, tb), acts])
  const brs = (hasBr && !isCol ? s.branches : [])
    .filter((b) => b.statements.length > 0 || b.condition)
    .map((b) => {
      const lbl = b.condition ? `${b.label} ${b.condition}` : b.label
      const h = dBox({ style: pad(s.depth + 1), mix: brLblCss }, lbl)
      const ks = [h, ...b.statements.map((c) => renderOutlineNode(c, b.statements.length, ctx))]
      return dBox({ key: `${key}:${b.key}`, 'data-lex-branch': b.key, mix: col0Css }, ks)
    })
  return dBox({ key, mix: col0Css }, [row, brs])
}

function LexOutlineMaster(handle: Handle<LexOutlineMasterProps>) {
  const col = new Set<S>()
  let [palOpen, localSel] = [false, undefined as S | undefined]
  const rr = () => requestRender(handle)
  return () => {
    const [p, raw] = [handle.props, handle.props.rawSnapshot]
    const view = p.view ?? M.readLexDefinitionModel(raw)
    const ro = p.readOnly === true || Boolean(view.parseError)
    const selKey = p.selectedPathKey ?? localSel
    const emit: Emit = (xs) => (xs.length > 0 ? p.onPatchWire(xs) : undefined)
    const onSel = (s: Stmt) => ((localSel = lexStatementPathKey(s)), p.onSelectStatement?.(s), rr())
    const onTog = (k: S) => (col.has(k) ? col.delete(k) : col.add(k), rr())
    const onInsert = (t: M.LexNativeStatementType) => {
      const hit = selKey ? flat(view.statements).find((s) => lexStatementPathKey(s) === selKey) : 0
      const opt = hit ? { listPath: hit.listPath, index: hit.indexInList + 1 } : undefined
      palOpen = false
      rr()
      emit(M.patchLexInsertStatement(raw, t, opt))
    }
    const ctx: RowCtx = { raw, ro, selKey, col, sel: onSel, tog: onTog, emit }
    const bP = { tone: 'danger' as const, headline: PARSE_H, guidance: PARSE_G }
    const ban = view.parseError ? <Banner {...bP} /> : null
    const rows = view.statements.map((s) => renderOutlineNode(s, view.statements.length, ctx))
    const list = rows.length ? box(col0Css, ...rows) : pTxt('No statements yet')
    const palP = { id: 'lex-outline', onInsert, onClose: () => ((palOpen = false), rr()) }
    const pal = palOpen ? renderLexStatementPalette(palP) : null
    const togP = () => ((palOpen = !palOpen), rr())
    const addB = btn('secondary', 'Add statement', togP, { ariaExpanded: palOpen })
    const foot = ro ? null : box(addWrapCss, addB, pal)
    return dBox({ 'data-lex-outline-master': '', mix: col8Css }, [ban, list, foot])
  }
}
/** §6.8 Logic tab Master statement outline with nested branches, collapse, and keyboard actions. */
export const renderLexOutlineMaster = (p: LexOutlineMasterProps): RN => <LexOutlineMaster {...p} />

function LexAssignmentList(handle: Handle<AssignP>) {
  let [openRow, lastKey] = [undefined as N | undefined, '']
  const setOpen = (n: N | undefined) => ((openRow = n), requestRender(handle))
  return () => {
    const { raw, stmt, ro, grps, emit } = handle.props
    const key = lexStatementPathKey(stmt)
    if (key !== lastKey) {
      ;[lastKey, openRow] = [key, undefined]
    }
    const rows = stmt.assignmentRows
    const save = (next: readonly M.LexAssignmentRow[], nextOpen?: N | null) => {
      if (nextOpen !== undefined) {
        setOpen(nextOpen === null ? undefined : nextOpen)
      }
      emit(M.patchLexUpdateAssignmentRows(raw, stmt.path, next))
    }
    const upd = (i: N, u: Partial<M.LexAssignmentRow>) =>
      save(rows.map((r, j) => (j === i ? { ...r, ...u } : r)))
    const sum = (r: M.LexAssignmentRow) =>
      spn(`${r.target || 'Target'} ← ${r.source || 'Value'}`, sumCss)
    const ed = (r: M.LexAssignmentRow, i: N) => [
      valField(`lex-asgn-t-${i}`, 'Target', r.target, ro, grps, (target) => upd(i, { target })),
      valField(`lex-asgn-s-${i}`, 'Source', r.source, ro, grps, (source) => upd(i, { source })),
    ]
    const p1 = { id: `lex-assign-${stmt.lineNumber}`, rows, renderSummary: sum, renderEditor: ed }
    const p2 = { expandedIndex: openRow, onExpandedChange: setOpen, readOnly: ro }
    const p3 = { emptyText: 'No assignments yet', addLabel: 'Add assignment' }
    const onAdd = () => save([...rows, { target: '', source: '' }], rows.length)
    const onRemove = (i: N) =>
      save(
        rows.filter((_, j) => j !== i),
        shift(openRow, i) ?? null,
      )
    const p4 = { removeLabel: 'Remove assignment', onAdd, onRemove }
    return P.renderRowList({ ...p1, ...p2, ...p3, ...p4 })
  }
}

function renderDetailBody(p: LexStatementDetailProps, s: Stmt, ro: B, emit: Emit): RN {
  const [raw, ln, pt] = [p.rawSnapshot, s.lineNumber, s.paletteType]
  const body = (u: M.LexStatementBodyPatch) => emit(M.patchLexUpdateStatementBody(raw, s.path, u))
  if (pt === 'assign') {
    return <LexAssignmentList {...{ raw, stmt: s, ro, grps: p.valueOptions, emit }} />
  }
  if (pt === 'if' || pt === 'while') {
    const onC = (condition: S) => body({ kind: pt, condition })
    return tf(`lex-cond-${ln}`, 'Condition', s.condition ?? '', ro, onC)
  }
  const spec = pt ? SPECS[pt] : undefined
  if (!spec || (pt !== 'tableIO' && pt !== 'bsfn' && pt !== 'arrayFunction' && pt !== 'error')) {
    return null
  }
  const fields = sp(spec).map((row) => {
    const [k = '', lbl = '', prop = '', pKey = '', oK = ''] = sp(row, ':')
    const v = s[prop as keyof Stmt]
    const val = typeof v === 'string' ? v : ''
    const onCh = (nx: S) => body({ kind: pt, [pKey]: nx } as M.LexStatementBodyPatch)
    const id = `lex-${k}-${ln}`
    return oK && OPTS[oK] ? sel(id, lbl, val, OPTS[oK], ro, onCh) : tf(id, lbl, val, ro, onCh)
  })
  return box(gridCss, ...fields)
}
/** §6.8 Logic tab Detail pane for the selected statement (editable body or read-only notice). */
export function renderLexStatementDetail(props: LexStatementDetailProps): RN {
  const s = props.statement
  const detA = { 'data-lex-statement-detail': '' }
  if (!s) {
    return dBox({ ...detA, mix: col8Css }, pTxt('Select a statement to view or edit its details'))
  }
  const lnS = spn(`Line ${s.lineNumber}`, tabCss)
  const hdr = box(fxWrapCss, ic(iconOf(s), 14, C.brand), spn(s.label, lblCss), lnS)
  if (!s.editable) {
    const cd = s.nativeType !== s.label ? <code mix={monoCss}>{s.nativeType}</code> : null
    const info = box(fxWrapCss, cd, s.title ? spn(s.title, sumCss) : null)
    return dBox({ ...detA, 'data-lex-unsupported': '', mix: col8Css }, [
      hdr,
      info,
      pTxt(EDIT_IN_ORACLE_NOTICE),
    ])
  }
  const [raw, ro, ln] = [props.rawSnapshot, props.readOnly === true, s.lineNumber]
  const emit: Emit = (xs) => (xs.length > 0 ? props.onPatchWire(xs) : undefined)
  const meta = (u: { title?: S; description?: S }) =>
    emit(M.patchLexUpdateStatementMeta(raw, s.path, u))
  const f1 = tf(`lex-stmt-lbl-${ln}`, 'Label', s.title, ro, (title) => meta({ title }))
  const onD = (description: S) => meta({ description })
  const f2 = tf(`lex-stmt-dsc-${ln}`, 'Description', s.description, ro, onD)
  const kids = [hdr, box(gridCss, f1, f2), renderDetailBody(props, s, ro, emit)]
  return dBox({ ...detA, mix: col12Css }, kids)
}

const g0 = { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', minWidth: 0 } as const
const g1 = { ...g0, '& > *': { minWidth: 0 } } as const
const fx = { display: 'flex', alignItems: 'center', gap: '8px' } as const
const clip = { overflow: 'hidden', textOverflow: 'ellipsis' } as const
const tr = { ...clip, minWidth: 0, whiteSpace: 'nowrap' } as const
const tab = { fontSize: T.xs, color: C.textSecondary, fontVariantNumeric: 'tabular-nums' } as const
const bd = `1px solid ${C.border}`
const g2 = { '@container (min-width: 600px)': { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' } }
const [col0Css, col8Css] = [css(g1), css({ ...g1, gap: '8px' })]
const [col12Css, gridCss] = [css({ ...g1, gap: '12px' }), css({ ...g1, gap: '12px', ...g2 })]
const [fxCss, fxWrapCss] = [css({ ...fx, minWidth: 0 }), css({ ...fx, flexWrap: 'wrap' })]
const lblCss = css({ fontSize: T.sm, fontWeight: 600, color: C.text })
const subCss = css({ margin: 0, fontSize: T.xs, color: C.textSecondary })
const sumCss = css({ ...tr, fontSize: T.sm, color: C.text })
const [trCss, tabCss] = [css(tr), css(tab)]
const lineCss = css({ ...tab, minWidth: '20px', textAlign: 'end', flexShrink: 0 })
const monoCss = css({ fontFamily: font.mono, fontSize: T.xxs, color: C.textSecondary })
// Row actions show on hover, focus or selection, so a resting row gives its name the full width.
// One class owns their display: each class is its own cascade layer, so a later one would win.
const reveal = '&:hover [data-lex-row-actions], &:focus-within [data-lex-row-actions]'
const [hide, show] = [{ display: 'none' }, { display: 'inline-flex' }]
const rowB = { ...fx, minHeight: D.rowHeight, minWidth: 0, padding: '4px', borderBottom: bd }
const rowCss = css({ ...rowB, '& [data-lex-row-actions]': hide, [reveal]: show })
const selRow = { ...rowB, background: C.brandTint, '& [data-lex-row-actions]': show }
const selRowCss = css(selRow)
const [tintCss, mainCss] = [css({ background: C.brandTint }), css({ minWidth: 0, flex: 1 })]
const chevCss = css({
  width: '24px',
  flexShrink: 0,
  '& button': { width: '24px', minWidth: 0, padding: 0 },
})
const stmtIcCss = css({ display: 'inline-flex', width: '14px', flexShrink: 0 })
// Three 26px targets leave the active row room for a table read such as "Read from F03012".
const actsBtn = { width: '26px', minWidth: 0, padding: 0 }
const actsCss = css({ alignItems: 'center', gap: '2px', flexShrink: 0, '& button': actsBtn })
const brLblCss = css({ ...tab, fontWeight: 600, padding: '4px 0', borderBottom: bd })
const addWrapCss = css({ position: 'relative', display: 'grid', gap: '8px', justifyItems: 'start' })
const p1 = { boxSizing: 'border-box' as const, display: 'grid', gap: '4px', width: '100%' }
const p2 = { maxWidth: '320px', padding: '8px', borderRadius: D.radiusCard, zIndex: Z.popover }
const p3 = { border: `1px solid ${C.borderStrong}`, background: C.surface, boxShadow: E.md }
const palBoxCss = css({ ...p1, ...p2, ...p3 })
const palOptCss = css({ padding: '4px 8px', border: 'none', background: 'transparent' })
const palRowCss = css({ ...fx, minHeight: '32px' })
const palTxtCss = css({ display: 'grid', gap: '1px', minWidth: 0 })
const ic1 = { display: 'grid', placeItems: 'center', flexShrink: 0, width: '24px', height: '24px' }
const palIcCss = css({ ...ic1, borderRadius: D.radiusPill, background: C.brandTint })
