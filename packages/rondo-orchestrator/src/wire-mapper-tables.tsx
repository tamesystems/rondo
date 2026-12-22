import { css, on, type RemixNode } from 'remix/component'
import * as UI from '@tamesystems/rondo-ui'
import { ORCHESTRATION_INPUT_TYPES, type OrchestrationDataType } from './graph-ir.ts'
import { disclosure } from './inspector-primitives.tsx'
import * as SM from './step-mappings-model.ts'
import { mappingStatusBadge } from './step-mappings-section.tsx'

export type AvailableValueGroup = (typeof SM.AVAILABLE_VALUE_GROUPS)[number]
type Val = SM.AvailableValueItem
type Row = SM.StepMappingRow
type Tr = HTMLTableRowElement
type HlFn<V> = ((value: V | undefined) => void) | undefined
interface BaseProps {
  readonly armedSource?: string | undefined
  readonly highlightedSource?: string | undefined
  readonly readOnly?: boolean | undefined
}
export interface AvailableValuesTableProps extends BaseProps {
  readonly items: readonly Val[]
  readonly missingSources?: readonly string[] | undefined
  readonly collapsedGroups?: ReadonlySet<AvailableValueGroup> | undefined
  readonly onArmSource: (path: string) => void
  readonly onToggleGroup: (group: AvailableValueGroup) => void
  readonly onHighlightSource?: HlFn<string>
}
export interface StepInputsTableProps extends BaseProps {
  readonly rows: readonly Row[]
  readonly highlightedTarget?: string | undefined
  readonly onConnectArmed: (row: Row) => void
  readonly onRemoveMapping: (row: Row) => void
  readonly onHighlightTarget?: HlFn<Row>
  readonly picker?: SourcePicker | undefined
}
export interface SourcePicker {
  readonly items: readonly Val[]
  readonly onPick: (row: Row, source: string) => void
}
interface TableFrame {
  readonly label: string
  readonly noun: string
  readonly empty: string
  readonly cols: readonly string[]
  /** First column index that hides on narrow layouts. */
  readonly secondaryFrom?: number | undefined
}

const { Button: Btn, color: C, density, font, Icon, plural } = UI
const { ScrollingTable, Select, StatusBadge, Tooltip, typeScale: T } = UI
const G = SM.AVAILABLE_VALUE_GROUPS
const TYPES = new Map<string, string>(ORCHESTRATION_INPUT_TYPES.map((o) => [o.value, o.label]))
const SC_IC: readonly UI.IconName[] = ['arrowRight', 'sliders', 'flow', 'rows', 'clock']
const AV_F: TableFrame = {
  label: 'Available values',
  noun: 'value',
  empty: 'No available values',
  cols: ['Value', 'Scope', 'Type', 'Sample', 'Where usable'],
  secondaryFrom: 2,
}
const IN_F: TableFrame = {
  label: 'Step inputs',
  noun: 'input',
  empty: 'This component takes no inputs',
  cols: ['Input', 'Type', 'From', 'Default', 'Status'],
}
const fl = (v: boolean) => (v ? '' : undefined)
const scIc = (g?: AvailableValueGroup): UI.IconName =>
  (g ? SC_IC[G.indexOf(g)] : undefined) ?? 'alert'
const inTy = (t: OrchestrationDataType) => (t === 'Unknown' ? '' : (TYPES.get(t) ?? t))
const avTy = (v: Val) => {
  if (v.isArray || v.type === 'Array') {
    return v.group === G[2] ? 'Rows' : 'Array'
  }
  return inTy(v.type)
}
const hasMap = (r: Row) =>
  r.transformationIndex !== undefined || r.source.trim() !== '' || r.defaultValue !== undefined
const fromBtn = (e: Event) =>
  e.target instanceof HTMLElement && e.target.closest('button, select') !== null
const leftEl = (e: FocusEvent) =>
  !(e.currentTarget instanceof Node) ||
  !(e.relatedTarget instanceof Node) ||
  !e.currentTarget.contains(e.relatedTarget)
const hoverFocus = <V,>(fn: HlFn<V>, v: V) => [
  on<Tr, 'mouseenter'>('mouseenter', () => fn?.(v)),
  on<Tr, 'mouseleave'>('mouseleave', () => fn?.(undefined)),
  on<Tr, 'focusin'>('focusin', () => fn?.(v)),
  on<Tr, 'focusout'>('focusout', (e) => (leftEl(e) ? fn?.(undefined) : undefined)),
]
const priority = (i: number, from = Infinity) => (i >= from ? ('secondary' as const) : undefined)
const cells = (xs: readonly RemixNode[], from?: number) =>
  xs.map((c, i) => (
    <td key={i} data-col-priority={priority(i, from)}>
      {c}
    </td>
  ))
const mut = (s: string) => (s ? <span mix={mutCss}>{s}</span> : null)
const mono = (s: string) => <span mix={monoCss}>{s}</span>
const icRow = (name: UI.IconName, text: RemixNode, clr: string = C.textSecondary) => (
  <span mix={inCss}>
    <Icon name={name} size={12} color={clr} />
    {text}
  </span>
)
function frame(config: TableFrame, n: number, body: RemixNode) {
  const { label, noun, empty, cols, secondaryFrom } = config
  const ths = cols.map((c, i) => (
    <th key={c} scope="col" data-col-priority={priority(i, secondaryFrom)}>
      {c}
    </th>
  ))
  const fallback = (
    <tbody>
      <tr>
        <td colSpan={5} mix={mutCss}>
          {empty}
        </td>
      </tr>
    </tbody>
  )
  return (
    <ScrollingTable
      label={label}
      summary={n ? plural(n, noun) : empty}
      rowCount={n}
      disableVerticalScroll={true}
    >
      <table mix={tableCss}>
        <thead>
          <tr>{ths}</tr>
        </thead>
        {n ? body : fallback}
      </table>
    </ScrollingTable>
  )
}
function missingRow(src: string, p: AvailableValuesTableProps): RemixNode {
  const a = { 'data-row': '', 'data-wire-source': src, 'data-missing-source': '', tabIndex: -1 }
  const b = <StatusBadge tone="danger" icon="alert" label="Missing source" />
  const [hl, hf] = [fl(p.highlightedSource === src), hoverFocus(p.onHighlightSource, src)]
  return (
    <tr key={`m:${src}`} {...a} data-highlighted={hl} mix={hf}>
      {cells([mono(src), b, null, null, null], AV_F.secondaryFrom)}
    </tr>
  )
}
function availRow(v: Val, p: AvailableValuesTableProps): RemixNode {
  const [off, canArm] = [v.whereUsable !== undefined, v.whereUsable === undefined && !p.readOnly]
  const armed = !off && p.armedSource === v.path
  const a = {
    'data-row': '',
    'data-wire-source': v.path,
    'data-disabled': fl(off),
    'data-armed': fl(armed),
    'data-highlighted': fl(p.highlightedSource === v.path || armed),
    'aria-disabled': off ? ('true' as const) : undefined,
    tabIndex: off ? -1 : 0,
  }
  const onClk = on<Tr, 'click'>('click', () => (canArm ? p.onArmSource(v.path) : undefined))
  const onKey = on<Tr, 'keydown'>('keydown', (e) => {
    if (e.key === 'Enter' && canArm) {
      e.preventDefault()
      p.onArmSource(v.path)
    }
  })
  const valEl = (
    <span mix={valCss}>
      <span mix={nameCss}>{v.name}</span>
      {v.path !== v.name ? <span mix={[monoCss, pathCss]}>{v.path}</span> : null}
    </span>
  )
  const smpEl = v.sample ? (
    <Tooltip label={v.sample} align="end">
      <span tabIndex={off ? -1 : 0} mix={[monoCss, smpCss]}>
        {v.sample}
      </span>
    </Tooltip>
  ) : null
  const scEl = icRow(scIc(v.group), <span>{v.scopeLabel}</span>)
  return (
    <tr key={v.path} {...a} mix={[onClk, onKey, ...hoverFocus(p.onHighlightSource, v.path)]}>
      {cells([valEl, scEl, mut(avTy(v)), smpEl, mut(v.whereUsable ?? '')], AV_F.secondaryFrom)}
    </tr>
  )
}
function renderGroup(g: AvailableValueGroup, items: readonly Val[], p: AvailableValuesTableProps) {
  const open = !(p.collapsedGroups?.has(g) ?? false)
  const gid = `wire-avail-${g.toLowerCase().replaceAll(/[^a-z0-9]+/g, '-')}`
  const tog = on<HTMLButtonElement, 'click'>('click', () => p.onToggleGroup(g))
  const bP = { type: 'button' as const, 'aria-expanded': open, 'aria-controls': gid }
  return [
    <tbody key={`${g}:h`}>
      <tr data-grp="">
        <th colSpan={5} scope="colgroup" data-grp="">
          <button {...bP} data-grp="" mix={[disclosure, tog]}>
            <Icon name={open ? 'chevronDown' : 'chevronRight'} size={12} />
            <span data-grp-title="">{g}</span>
            <span data-grp-cnt="">{items.length}</span>
          </button>
        </th>
      </tr>
    </tbody>,
    <tbody key={`${g}:r`} id={gid} hidden={!open}>
      {open ? items.map((v) => availRow(v, p)) : null}
    </tbody>,
  ]
}

/** Left wire-view table (§5.4): Available values grouped by §1.6 scope with pinned missing sources. */
export function renderAvailableValuesTable(props: AvailableValuesTableProps): RemixNode {
  const miss = [...new Set((props.missingSources ?? []).map((s) => s.trim()).filter(Boolean))]
  const groups = G.map((g) => ({ g, items: props.items.filter((i) => i.group === g) })).filter(
    (x) => x.items.length > 0,
  )
  const body = (
    <>
      {miss.length ? <tbody>{miss.map((s) => missingRow(s, props))}</tbody> : null}
      {groups.map(({ g, items }) => renderGroup(g, items, props))}
    </>
  )
  return frame(AV_F, miss.length + props.items.length, body)
}

function isInputHighlighted(r: Row, p: StepInputsTableProps): boolean {
  if (p.highlightedTarget === r.target) {
    return true
  }
  const [src, hl] = [r.source.trim(), p.highlightedSource]
  return hl !== undefined && src !== '' && (src === hl || r.matchedValue?.path === hl)
}
function inputKeyMix(r: Row, canCon: boolean, p: StepInputsTableProps) {
  return [
    on<Tr, 'click'>('click', (e) => (canCon && !fromBtn(e) ? p.onConnectArmed(r) : undefined)),
    on<Tr, 'keydown'>('keydown', (e) => {
      if (fromBtn(e)) {
        return
      }
      if (e.key === 'Enter' && canCon) {
        e.preventDefault()
        p.onConnectArmed(r)
      } else if (e.key === 'Delete' && hasMap(r) && !p.readOnly) {
        e.preventDefault()
        p.onRemoveMapping(r)
      }
    }),
  ]
}
function sourcePicker(r: Row, picker: SourcePicker) {
  const src = r.source.trim()
  const saved = r.status === 'missing-source' ? `${src} (missing)` : src
  const usable = picker.items.filter((v) => v.whereUsable === undefined)
  const groups = G.flatMap((g) => {
    const options = usable
      .filter((v) => v.group === g)
      .map((v) => ({ value: v.path, label: v.name }))
    return options.length ? [{ label: g, options }] : []
  })
  return (
    <div mix={pickerCss}>
      <Select
        size="sm"
        ariaLabel={`Source for ${r.target}`}
        value={r.matchedValue?.path ?? r.source}
        options={[
          { value: '', label: 'None' },
          ...(src && !r.matchedValue ? [{ value: r.source, label: saved }] : []),
        ]}
        groups={groups}
        onChange={(v) => picker.onPick(r, v)}
      />
    </div>
  )
}
function fromCell(r: Row, p: StepInputsTableProps, clr: string) {
  if (p.picker && !p.readOnly) {
    return sourcePicker(r, p.picker)
  }
  return r.source.trim()
    ? icRow(
        scIc(r.matchedValue?.group),
        <span mix={[monoCss, fromEll]} title={r.source}>
          {r.source}
        </span>,
        clr,
      )
    : null
}
function inputRowCells(r: Row, isMiss: boolean, p: StepInputsTableProps) {
  const badge = mappingStatusBadge(r.status)
  const clr = isMiss ? C.dangerText : sec
  const req =
    r.required && r.status !== 'required' ? <span mix={[mutCss, boldCss]}>Required</span> : null
  const inp = (
    <span mix={inCss}>
      <span mix={[nameCss, fromEll]} title={r.target}>
        {r.target}
      </span>
      {req}
    </span>
  )
  const from = fromCell(r, p, clr)
  const def = r.defaultValue !== undefined ? mono(r.defaultValue || '""') : null
  const rm =
    !p.readOnly && r.status === 'no-longer-in-component' ? (
      <Btn variant="ghost" size="sm" onPress={() => p.onRemoveMapping(r)}>
        Remove mapping
      </Btn>
    ) : null
  const st = (
    <span mix={[inCss, statusCss]}>
      {badge ? <StatusBadge {...badge} /> : null}
      {rm}
    </span>
  )
  return cells([inp, mut(inTy(r.type)), from, def, st])
}
function inputRow(r: Row, i: number, p: StepInputsTableProps): RemixNode {
  const canCon = Boolean(p.armedSource?.trim()) && !p.readOnly
  const isMiss = r.status === 'missing-source'
  const a = {
    'data-row': '',
    'data-wire-target': r.target,
    'data-mapping-status': r.status,
    'data-missing-source': fl(isMiss),
    'data-armed-ready': fl(canCon),
    'data-highlighted': fl(isInputHighlighted(r, p)),
    tabIndex: 0,
  }
  const mix = [...inputKeyMix(r, canCon, p), ...hoverFocus(p.onHighlightTarget, r)]
  return (
    <tr key={`${r.target}:${i}`} {...a} mix={mix}>
      {inputRowCells(r, isMiss, p)}
    </tr>
  )
}

/** Right wire-view table (§5.4): Step inputs with §5.3 StatusBadges and keyboard connect/remove. */
export function renderStepInputsTable(props: StepInputsTableProps): RemixNode {
  const body = <tbody>{props.rows.map((r, i) => inputRow(r, i, props))}</tbody>
  return frame(IN_F, props.rows.length, body)
}

const [sec, sub, nw] = [C.textSecondary, C.surfaceSubtle, 'nowrap' as const]
const hidden = { display: 'none' }
const fcO = { outline: '2px solid Highlight', outlineOffset: '-2px' }
const grp = { display: 'flex', alignItems: 'center', gap: '8px', width: '100%', padding: '4px 8px' }
const th = { padding: '4px 6px', textAlign: 'start', fontWeight: 600, color: sec, whiteSpace: nw }
const off = { cursor: 'not-allowed', color: sec, background: sub, opacity: 0.72 }
const tableCss = css({
  width: '100%',
  minWidth: 0,
  tableLayout: 'auto',
  borderCollapse: 'collapse',
  fontSize: T.xs,
  '& th': th,
  '& td': { padding: '6px 6px', verticalAlign: 'middle', color: C.text },
  '& tr': { borderBottom: `1px solid ${C.border}` },
  '& thead tr, & tr[data-grp]': { background: sub },
  '& th[data-grp]': { padding: 0 },
  '& button[data-grp]': grp,
  '& [data-grp-title]': { flex: '1 1 auto', fontWeight: 600 },
  '& [data-grp-cnt]': { color: sec, fontVariantNumeric: 'tabular-nums' },
  '& tr[data-row]': { minHeight: density.rowHeight, cursor: 'pointer' },
  '& tr[data-row]:hover': { background: sub },
  '& tr[data-row]:focus-visible': { outline: `2px solid ${C.focus}`, outlineOffset: '-2px' },
  '& tr[data-missing-source]': { background: C.dangerRow },
  '& tr[data-armed-ready]:hover, & tr[data-highlighted]': { background: C.brandTint },
  '& tr[data-armed]': { background: C.brandTintStrong, '@media (forced-colors: active)': fcO },
  '& tr[data-disabled]': off,
  '@media (max-width: 1099px)': { '& [data-col-priority="secondary"]': hidden },
  '@container (max-width: 440px)': { '& [data-col-priority="secondary"]': hidden },
})
const pickerCss = css({ minWidth: 0, '& select': { width: '100%', minHeight: '36px' } })
const [boldCss, mutCss] = [css({ fontWeight: 600 }), css({ color: sec })]
// Sized to its badge so "Uses default" and "Missing source" never truncate.
const statusCss = css({ gap: '8px', whiteSpace: nw, width: 'max-content' })
const [nameCss, pathCss] = [
  css({ fontSize: T.sm, fontWeight: 600 }),
  css({ fontSize: T.xxs, color: sec }),
]
const monoCss = css({ fontFamily: font.mono })
const valCss = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'baseline',
  gap: '4px',
  minWidth: 0,
  overflowWrap: 'anywhere',
})
const inCss = css({ display: 'inline-flex', alignItems: 'center', gap: '4px', minWidth: 0 })
const ell = { display: 'inline-block', maxWidth: '104px', overflow: 'hidden' }
const smpCss = css({ ...ell, textOverflow: 'ellipsis', whiteSpace: nw, color: sec })
const fromEll = css({
  display: 'inline-block',
  maxWidth: '108px',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: nw,
})
