import { css, on, ref, type Handle, type RemixNode } from 'remix/component'
import * as UI from '@tamesystems/rondo-ui'

import { renderEndExtraSections, type ScriptRuntimeAvailability } from './end-extra-sections.tsx'
import * as M from './end-inspector-model.ts'
import { renderEndResponseMessagesSection } from './end-messages-section.tsx'
import * as IR from './graph-ir.ts'
import * as P from './inspector-primitives.tsx'

export type EndOutputFilter = 'all' | 'returned'
export interface EndInspectorProps {
  readonly doc: IR.OrchestrationDocument
  readonly readOnly: boolean
  readonly filterQuery?: string | undefined
  readonly endOutputFilter?: EndOutputFilter | undefined
  readonly onEndOutputFilterChange: (filter: EndOutputFilter) => void
  readonly exampleResponseOpen?: boolean | undefined
  readonly onToggleExampleResponse: () => void
  readonly expandedEndGridKey?: string | undefined
  readonly onExpandedEndGridChange: (key: string | undefined) => void
  readonly scriptRuntimeAvailability?: ScriptRuntimeAvailability | undefined
  readonly onPatchWire: (patches: readonly IR.WirePatch[]) => void
}

const EMPTY = 'No step produces a value yet. Add a step, then choose what to return'
const FIRE = "This step doesn't wait, so it returns nothing"
const TYPES = new Map<string, string>(IR.ORCHESTRATION_INPUT_TYPES.map((o) => [o.value, o.label]))
const FTYPES = ['', 'CSV', 'JSON', 'XML'].map((v) => ({ value: v, label: v || 'Default' }))
const [O_OUT, O_NULL, O_ROWS, O_FILE] = M.END_OPTIONS.filter((o) => o.section === 'Outputs')
const FILE_SW: readonly (readonly [keyof M.EndGridOptions, string])[] = [
  ['keepTempFiles', 'Keep temporary files'],
  ['overwriteFile', 'Overwrite existing files'],
  ['removeRowsetFromResponse', 'Leave the rows out of the response'],
]
const { Button: Btn, Checkbox: Cb, color: C, density, FilterBar, font, Icon } = UI
const { SelectField: Sel, StatusBadge, SwitchField: Sw, TextField: Tf } = UI
const { TextInput, typeScale: T } = UI
type GKey = keyof M.EndGridOptions
type Ctx = readonly [EndInspectorProps, string, boolean, boolean]
const tOf = (t: IR.OrchestrationDataType) => TYPES.get(t) ?? t
const str = (v: unknown) => (typeof v === 'string' ? v : '')
const oHit = (q: string, o?: P.InspectorOption) => Boolean(q && o && P.optionMatches(o, q))
const pad = (d: number) => (d ? { marginInlineStart: `${d * 16}px` } : undefined)
const gb = (l: string, fn: () => void, exp?: boolean) => (
  <Btn variant="ghost" size="sm" ariaExpanded={exp} onPress={fn}>
    {l}
  </Btn>
)
const missB = () => <StatusBadge tone="danger" icon="alert" label="Missing source" />
function grpCb(p: EndInspectorProps, t: string, box: M.EndOutputContainer) {
  const [ck, ind] = [box.checkState === 'checked', box.checkState === 'indeterminate']
  const fn = (v: boolean) => p.onPatchWire(M.patchToggleOutputGroup(p.doc, box, v))
  const [k, al, ro] = [ind ? 'i' : 'c', `Return all from ${t}`, p.readOnly]
  return <Cb key={k} ariaLabel={al} checked={ck} indeterminate={ind} disabled={ro} onChange={fn} />
}
function optBox(el: RemixNode, o: P.InspectorOption | undefined, onH: boolean, q: string) {
  const f = onH && o && q ? [o.wirePath, ...o.keywords, o.hint ?? '', o.label] : []
  const h = f.find((x) => P.matchesQuery(x, q))
  return (
    <div mix={[treeCss, css({ gap: '4px' })]}>
      {el}
      {h ? <span mix={monoCss}>{P.highlightMatch(h, q)}</span> : null}
    </div>
  )
}
function queryOutputs(tree: M.EndOutputsTree, mode: EndOutputFilter, q: string) {
  const [nH, rH, fH, sH] = [oHit(q, O_NULL), oHit(q, O_ROWS), oHit(q, O_FILE), oHit(q, O_OUT)]
  const [ret, gOpt] = [mode === 'returned', rH || fH]
  let [rows, titles, total] = [0, 0, 0]
  const m = (s: string) => q !== '' && P.matchesQuery(s, q)
  const hitR = (r: M.EndOutputRow) =>
    [r.outputName, r.fieldId, r.type, tOf(r.type), r.missingSource ? 'Missing source' : ''].some(m)
  const rs = (xs: readonly M.EndOutputRow[]) => (
    (total += xs.length),
    xs.filter((r) => (!ret || r.returned) && (!q || hitR(r)))
  )
  const keep = <X,>(ok: boolean, r: number, t: boolean, v: X): X[] =>
    ok ? ((rows += r), (titles += Number(t)), [v]) : []
  const fG = (g: M.EndOutputGrid) => {
    const [columns, t] = [rs(g.columns), m(g.title)]
    const ok = q ? columns.length > 0 || t || gOpt : !ret || columns.length > 0
    return keep(ok, columns.length, t, { ...g, columns })
  }
  const fF = (f: M.EndOutputForm) => {
    const [fields, grids, t] = [rs(f.fields), f.grids.flatMap(fG), m(f.title)]
    const ok = fields.length > 0 || grids.length > 0 || t
    return keep(ok, fields.length, t, { ...f, fields, grids })
  }
  const kept = tree.groups.flatMap((g) => {
    if (g.fireAndForget) {
      return keep(!ret && (!q || m(g.title) || m(FIRE)), 0, q !== '', g)
    }
    const [gR, forms, grids, t] = [rs(g.rows), g.forms.flatMap(fF), g.grids.flatMap(fG), m(g.title)]
    const ok = gR.length > 0 || forms.length > 0 || grids.length > 0 || t
    return keep(ok, gR.length, t, { ...g, rows: gR, forms, grids })
  })
  const optN = Number(nH) + Number(rH) + Number(fH)
  const matches = q ? rows + optN || titles || Number(sH) : 1
  const [rc, mc] = [tree.returnedCount, tree.missingCount]
  const summary = [rc ? `${rc} returned` : '', mc ? `${mc} missing` : '']
  return { kept, rows, total, nH, rH, fH, sH, matches, summary }
}
function renderGridOpts(c: Ctx, g: M.EndOutputGrid, pid: string) {
  const [{ doc, readOnly: ro, onPatchWire: patch }, q, rH, fH] = c
  const o = g.options
  const set = (k: GKey) => (v: boolean | string) =>
    patch(M.patchGridOptions(doc, g.gridPath, { [k]: v === '' ? undefined : v }))
  const sw = (k: GKey, l: string, h?: string) => (
    <Sw id={pid + k} label={l} hint={h} checked={o[k] === true} disabled={ro} onChange={set(k)} />
  )
  const tf = (k: GKey, l: string) => (
    <Tf id={pid + k} label={l} value={str(o[k])} disabled={ro} onChange={set(k)} />
  )
  const ft = str(o.outputType)
  const opts = FTYPES.some((x) => x.value === ft) ? FTYPES : [...FTYPES, { value: ft, label: ft }]
  const [sid, onFt] = [`${pid}-ot`, set('outputType')]
  return (
    <div id={pid} mix={panelCss}>
      {optBox(sw('rowsOnly', O_ROWS?.label ?? '', O_ROWS?.hint), O_ROWS, rH, q)}
      {optBox(sw('outputToFile', O_FILE?.label ?? ''), O_FILE, fH, q)}
      {o.outputToFile === true ? (
        <>
          {tf('outputFileName', 'File name')}
          <Sel id={sid} label="File type" value={ft} options={opts} disabled={ro} onChange={onFt} />
          {ft === 'CSV' ? tf('csvDelimiter', 'CSV delimiter') : null}
          {FILE_SW.map(([k, l]) => sw(k, l))}
        </>
      ) : null}
    </div>
  )
}
function renderLeaf(c: Ctx, r: M.EndOutputRow, d: number) {
  const [{ doc, readOnly: ro, onPatchWire: patch }, q] = c
  const hl = (s: string) => P.highlightMatch(s, q)
  const key = `${IR.formatWirePath(r.wirePath ?? r.targetPath)}:${r.fieldId}:${r.outputName}`
  const idEl = r.fieldId !== r.outputName ? <code mix={monoCss}>{hl(r.fieldId)}</code> : null
  const name = (
    <span mix={barCss}>
      <span mix={nameCss}>{hl(r.outputName)}</span>
      {idEl}
      {r.missingSource ? missB() : null}
    </span>
  )
  if (r.missingSource) {
    const rm = ro ? null : gb('Remove from outputs', () => patch(M.patchRemoveOutput(doc, r)))
    return (
      <div key={key} mix={[hdrCss, missingRowCss]} style={pad(d)}>
        <div mix={missingMainCss}>
          <div mix={barCss}>
            <span mix={nameCss}>{hl(r.outputName)}</span>
            {missB()}
          </div>
          {idEl}
        </div>
        {rm}
      </div>
    )
  }
  const [al, rl, off] = [`Return ${r.fieldId}`, `Output name for ${r.fieldId}`, ro || !r.returned]
  const tog = (v: boolean) => patch(M.patchToggleOutputRow(doc, r, v))
  const ren = (v: string) => patch(M.patchRenameOutput(doc, r, v))
  return (
    <div key={key} mix={leafCss} style={pad(d)}>
      <Cb ariaLabel={al} checked={r.returned} disabled={ro} onChange={tog} />
      {name}
      <span mix={[outNameSlot, ...(!r.returned ? [outNameUnchecked] : [])]}>
        <TextInput size="xs" ariaLabel={rl} value={r.outputName} disabled={off} onChange={ren} />
      </span>
      <span mix={[subCss, typeSlot]}>{hl(tOf(r.type))}</span>
    </div>
  )
}
function renderGrid(c: Ctx, g: M.EndOutputGrid, d: number) {
  const [p, q, rH, fH] = c
  const gKey = IR.formatWirePath(g.gridPath)
  const pid = `end-grid-${gKey.replaceAll(/[^a-zA-Z0-9_-]/g, '-')}`
  const isExp = p.expandedEndGridKey === gKey
  const open = isExp || (q !== '' && (rH || fH))
  const onT = () => p.onExpandedEndGridChange(isExp ? undefined : gKey)
  const bm = [P.disclosure, gBtnCss, on<HTMLButtonElement, 'click'>('click', onT)]
  return (
    <div key={gKey} mix={treeCss}>
      <div mix={hdrCss} style={pad(d)}>
        {grpCb(p, g.title, g)}
        <button type="button" aria-expanded={open} aria-controls={pid} mix={bm}>
          <Icon name={open ? 'chevronDown' : 'chevronRight'} size={12} />
          <span mix={titleCss}>{P.highlightMatch(g.title, q)}</span>
        </button>
      </div>
      {open ? renderGridOpts(c, g, pid) : null}
      {g.columns.map((col) => renderLeaf(c, col, d + 1))}
    </div>
  )
}
function SystemOutputGroup(
  handle: Handle<{ readonly ctx: Ctx; readonly group: M.EndOutputGroup }>,
) {
  let expanded: boolean | undefined
  return () => {
    const { ctx, group } = handle.props
    const [p, q] = ctx
    const open = expanded ?? (q !== '' || group.checkState !== 'unchecked')
    const toggle = on<HTMLButtonElement, 'click'>('click', () => {
      expanded = !open
      UI.requestRender(handle)
    })
    return (
      <div mix={treeCss}>
        <div mix={hdrCss}>
          {grpCb(p, group.title, group)}
          <button type="button" aria-expanded={open} mix={[P.disclosure, gBtnCss, toggle]}>
            <Icon name={open ? 'chevronDown' : 'chevronRight'} size={12} />
            <span mix={titleCss}>{P.highlightMatch(group.title, q)}</span>
          </button>
        </div>
        {open ? group.rows.map((row) => renderLeaf(ctx, row, 1)) : null}
      </div>
    )
  }
}
function renderGroup(c: Ctx, g: M.EndOutputGroup, onMissingGroup?: (el: HTMLDivElement) => void) {
  const [p, q] = c
  const hl = (s: string) => P.highlightMatch(s, q)
  const gCb = g.fireAndForget || g.kind === 'missing' ? null : grpCb(p, g.title, g)
  const sub = g.stepTypeLabel ? <span mix={subCss}>{hl(g.stepTypeLabel)}</span> : null
  return (
    <div
      key={`${g.kind}:${g.stepId ?? g.title}`}
      tabIndex={onMissingGroup ? -1 : undefined}
      mix={[treeCss, onMissingGroup ? ref(onMissingGroup) : undefined]}
    >
      <div mix={hdrCss}>
        {gCb}
        <span mix={titleCss}>{hl(g.title)}</span>
        {sub}
      </div>
      {g.fireAndForget ? <p mix={fireCss}>{hl(FIRE)}</p> : null}
      {g.rows.map((r) => renderLeaf(c, r, 1))}
      {g.forms.map((f) => (
        <div key={IR.formatWirePath(f.formPath)} mix={treeCss}>
          <div mix={hdrCss} style={pad(1)}>
            {grpCb(p, f.title, f)}
            <span mix={titleCss}>{hl(f.title)}</span>
            <code mix={monoCss}>{f.formIndex}</code>
          </div>
          {f.fields.map((r) => renderLeaf(c, r, 2))}
          {f.grids.map((gr) => renderGrid(c, gr, 2))}
        </div>
      ))}
      {g.grids.map((gr) => renderGrid(c, gr, 1))}
    </div>
  )
}
function renderToolbar(p: EndInspectorProps, mode: EndOutputFilter, total: number, ret: number) {
  const ex = p.exampleResponseOpen === true ? M.buildExampleResponse(p.doc) : null
  const copy = () => void navigator.clipboard?.writeText(ex ?? '')?.catch(() => undefined)
  const onM = (v: string) => p.onEndOutputFilterChange(v === 'returned' ? 'returned' : 'all')
  const fOpts = [
    { value: 'all', label: 'All', count: total || undefined },
    { value: 'returned', label: 'Returned', count: ret || undefined },
  ]
  return (
    <>
      <div mix={barCss}>
        <FilterBar label="Show" value={mode} options={fOpts} onChange={onM} />
        {gb('View example response', p.onToggleExampleResponse, ex !== null)}
        {ex !== null ? gb('Copy example', copy) : null}
      </div>
      {ex !== null ? <pre mix={preCss}>{ex}</pre> : null}
    </>
  )
}
function renderOutputTree(c: Ctx, groups: readonly M.EndOutputGroup[], rows: number) {
  const missing = groups.find((g) => g.kind === 'missing')
  let missingGroup: HTMLDivElement | undefined
  const registerMissingGroup = (el: HTMLDivElement) => {
    missingGroup = el
  }
  const jumpToMissing = () => {
    missingGroup?.focus({ preventScroll: true })
    missingGroup?.scrollIntoView({ block: 'nearest' })
  }
  return (
    <>
      {missing ? <div>{gb(`Jump to ${missing.rows.length} missing`, jumpToMissing)}</div> : null}
      <div
        role="region"
        aria-label={`Outputs, ${rows} outputs`}
        data-outputs-tree="true"
        tabIndex={0}
        mix={[treeCss, css({ overflowX: 'auto', overflowY: 'hidden' })]}
      >
        {missing ? renderGroup(c, missing, registerMissingGroup) : null}
        {groups
          .filter((g) => g.kind !== 'missing')
          .map((g) =>
            g.kind === 'system' ? (
              <SystemOutputGroup key={`system:${c[1]}`} ctx={c} group={g} />
            ) : (
              renderGroup(c, g)
            ),
          )}
      </div>
    </>
  )
}

/** End node inspector sections: Outputs tree, FilterBar, example response, and grid options. */
export function renderEndInspectorSections(p: EndInspectorProps) {
  const [q, mode] = [(p.filterQuery ?? '').trim(), p.endOutputFilter ?? 'all']
  const tree = M.buildEndOutputsTree(p.doc)
  const st = queryOutputs(tree, mode, q)
  const c: Ctx = [p, q, st.rH, st.fH]
  const show = (ok: boolean) => !q || st.sH || ok
  const [nl, nh, nc, ro] = [O_NULL?.label ?? '', O_NULL?.hint, tree.nullDateAsString, p.readOnly]
  const onN = (v: boolean) => p.onPatchWire(M.patchNullDateAsString(p.doc, v))
  const nSw = <Sw id="e-nd" label={nl} hint={nh} checked={nc} disabled={ro} onChange={onN} />
  const empty = <p mix={subCss}>{tree.groups.length === 0 ? EMPTY : 'No outputs selected'}</p>
  const treeEl = st.kept.length ? renderOutputTree(c, st.kept, st.rows) : empty
  const body = (
    <div mix={[treeCss, css({ gap: '8px' })]}>
      {show(false) ? renderToolbar(p, mode, st.total, tree.returnedCount) : null}
      {show(st.nH) ? optBox(nSw, O_NULL, st.nH, q) : null}
      {show(st.kept.length > 0) ? treeEl : null}
    </div>
  )
  const { summary, matches } = st
  const extra = renderEndExtraSections(p)
  return [
    { id: 'outputs', title: 'Outputs', summary, matches, body },
    extra.assertions,
    extra.outputScript,
    renderEndResponseMessagesSection(p),
    extra.fileOutput,
  ] as const
}
const bd = `1px solid ${C.border}`
const treeCss = css({ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', minWidth: 0 })
const barCss = css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' })
const rB = {
  alignItems: 'center',
  gap: '8px',
  minHeight: density.rowHeight,
  paddingInline: '4px',
  paddingBlock: '0',
}
const hdrCss = css({ display: 'flex', ...rB, borderBottom: bd })
const missingRowCss = css({
  flexWrap: 'wrap',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: '6px 12px',
  paddingBlock: '8px',
})
const missingMainCss = css({
  display: 'grid',
  gap: '2px',
  minWidth: 0,
  flex: '1 1 160px',
})
const leafCss = [
  hdrCss,
  css({
    display: 'grid',
    gridTemplateColumns: 'auto minmax(0, 1fr) auto',
    '@container (min-width: 600px)': {
      gridTemplateColumns: 'auto minmax(0, 1fr) minmax(120px, 1fr) auto',
    },
  }),
]
const outNameSlot = css({
  gridRow: 2,
  gridColumn: '2 / -1',
  minWidth: 0,
  '@container (min-width: 600px)': { gridRow: 'auto', gridColumn: 'auto' },
})
const outNameUnchecked = css({
  display: 'none',
  '@container (min-width: 600px)': { display: 'block' },
})
const typeSlot = css({ whiteSpace: 'nowrap', justifySelf: 'end' })
const gBtnCss = css({ display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '0 4px' })
const panelCss = [treeCss, css({ gap: '12px', padding: '12px', background: C.surfaceSubtle })]
const nameCss = css({ fontSize: T.sm, color: C.text })
const titleCss = [nameCss, css({ fontWeight: 600 })]
const subCss = css({ margin: 0, fontSize: T.xs, color: C.textSecondary })
const fireCss = [subCss, css({ padding: '4px 8px 8px 16px', borderBottom: bd })]
const monoCss = css({ fontFamily: font.mono, fontSize: T.xxs, color: C.textSecondary })
const preCss = [monoCss, css({ margin: 0, padding: '8px 12px', background: C.surfaceSubtle })]
