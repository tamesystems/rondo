import { css, on, type Handle, type RemixNode } from 'remix/component'
import * as UI from '@tamesystems/rondo-ui'
import * as IR from './graph-ir.ts'
import * as P from './inspector-primitives.tsx'
import { STEP_OPTIONS } from './step-inspector.tsx'
import * as SM from './step-mappings-model.ts'

type Payload = Readonly<Record<string, unknown>>
type Row = SM.StepMappingRow
type Val = SM.AvailableValueItem
type Sync = SM.StepLiveSyncState
type AddFn = (addition: ReturnType<typeof SM.computeUnmappedInputsToAdd>) => void
export interface StepMappingsSectionProps {
  readonly doc: IR.OrchestrationDocument
  readonly step: IR.OrchestrationStepNode
  readonly readOnly: boolean
  readonly filterQuery?: string | undefined
  readonly stepLiveSync?: Sync | undefined
  readonly savedInputNames?: ReadonlySet<string> | readonly string[] | undefined
  readonly samplePayload?: Payload | undefined
  readonly recordedPayload?: Payload | undefined
  readonly expandedMappingIndex?: number | undefined
  readonly wireMapperOpen?: boolean | undefined
  readonly hideRows?: boolean | undefined
  readonly onToggleMappingRow?: ((index: number | undefined) => void) | undefined
  readonly onToggleWireMapper?: (() => void) | undefined
  readonly onRetryStepLiveSync?: (() => void) | undefined
  readonly onUpsertTransformation: (index: number | undefined, tr: IR.StepTransformation) => void
  readonly onRemoveTransformation: (index: number) => void
  readonly onAddUnmappedInputs?: AddFn | undefined
}

const { Banner, Button: Btn, color: C, density, Field, font, Icon } = UI
const { Select: Sel, StatusBadge, SwitchField: Sw, TextField: Tf, typeScale: T } = UI
const G = SM.AVAILABLE_VALUE_GROUPS
const TYPES = new Map<string, string>(IR.ORCHESTRATION_INPUT_TYPES.map((o) => [o.value, o.label]))
const ATTENTION = { one: 'needs attention', other: 'need attention' }
const MAPPING_OPT = STEP_OPTIONS.find((o) => o.id === 'step-mappings')
const SAVED_TX_RE = /^(?:trim|upper|lower|date_jde)\(.+\)$/
const SC_IC: readonly UI.IconName[] = ['arrowRight', 'sliders', 'flow', 'rows', 'clock']
const scopeIc = (g?: Val['group']) => (g ? SC_IC[G.indexOf(g)] : undefined) ?? 'alert'
const mkB = (tone: UI.Tone, icon: UI.IconName, label: string) => ({ tone, icon, label })
const BADGES: Readonly<Record<SM.StepMappingRowStatus, ReturnType<typeof mkB> | undefined>> = {
  mapped: mkB('success', 'check', 'Mapped'),
  'uses-default': mkB('neutral', 'minusCircle', 'Uses default'),
  optional: undefined,
  required: mkB('danger', 'alert', 'Required · not mapped'),
  'missing-source': mkB('danger', 'alert', 'Missing source'),
  'type-differs': mkB('warning', 'alert', 'Type differs'),
  'new-in-component': mkB('info', 'info', 'New in component'),
  'no-longer-in-component': mkB('warning', 'alert', 'No longer in component'),
}
const typeOf = (t: IR.OrchestrationDataType) => TYPES.get(t) ?? t
const isRec = (v: unknown): v is Payload => v !== null && typeof v === 'object' && !Array.isArray(v)
const btn = (v: 'ghost' | 'secondary', l: RemixNode, fn: () => void, exp?: boolean) => (
  <Btn variant={v} size="sm" ariaExpanded={exp} onPress={fn}>
    {l}
  </Btn>
)
const icRow = (name: UI.IconName, size: number, text: RemixNode, clr?: string) => (
  <>
    <Icon name={name} size={size} color={clr} />
    {text}
  </>
)

/** Exact §5.3 StatusBadge specification for each mapping row status (`undefined` for `optional`). */
export const mappingStatusBadge = (status: SM.StepMappingRowStatus) => BADGES[status]
const fmtTime = (iso?: string) => {
  const d = iso ? new Date(iso) : undefined
  const ok = d && !Number.isNaN(d.getTime())
  return ok ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : (iso ?? 'now')
}
const stepK = (c: unknown, k: string): unknown => {
  const x: unknown = Array.isArray(c) ? c[0] : c
  return isRec(x) && Object.hasOwn(x, k) ? x[k] : undefined
}
const readVal = (pl: Payload, k: string) =>
  Object.hasOwn(pl, k) ? pl[k] : k.split('.').reduce<unknown>(stepK, pl)
const fmtVal = (v: unknown) => {
  if (v !== null && typeof v === 'object') {
    return Array.isArray(v) ? `[${v.length}]` : JSON.stringify(v).slice(0, 48)
  }
  return ['string', 'number', 'boolean'].includes(typeof v) ? String(v) : undefined
}
const isDef = (x: string | undefined) => x !== undefined
function resolvePreview(r: Row, recorded?: Payload, sample?: Payload) {
  const [src, mv] = [r.source.trim(), r.matchedValue]
  const ks = [src, mv?.path ?? '', mv?.name ?? ''].filter(Boolean)
  const f = (pl?: Payload) => pl && ks.map((k) => fmtVal(readVal(pl, k))).find(isDef)
  const [rec, smp] = [f(recorded), f(sample)]
  const hit = rec !== undefined ? (['Recorded', rec] as const) : (['Sample', smp] as const)
  return hit[1] !== undefined ? { label: hit[0], value: hit[1] } : undefined
}
const syncLine = (st: Sync['status'] | 'idle', t?: string): RemixNode => {
  const chk = icRow('loader', 14, <span>Checking against JD Edwards…</span>, C.textSecondary)
  const cur = <span>{`Matches JD Edwards as of ${fmtTime(t)}`}</span>
  const smp = <StatusBadge tone="neutral" icon="info" label="Sample data" />
  return { checking: chk, current: cur, sample: smp, failed: null, idle: null }[st]
}
const FAIL_G =
  "Showing the inputs saved in this orchestration. Inputs added to the component since then won't appear"
function renderFail(err: string, open: boolean, tog: () => void, onRetry?: () => void) {
  const act = onRetry ? btn('secondary', 'Try again', onRetry) : undefined
  const head = "Couldn't load this step's inputs from JD Edwards"
  return (
    <div mix={colCss}>
      <Banner tone="warning" headline={head} guidance={FAIL_G} action={act} />
      {err ? (
        <div>{btn('ghost', open ? 'Hide error details' : 'Show error details', tog, open)}</div>
      ) : null}
      {err && open ? <pre mix={[bgSub, mono, errM]}>{err}</pre> : null}
    </div>
  )
}
type SyncP = { readonly sync?: Sync | undefined; readonly onRetry?: (() => void) | undefined }
function LiveSyncStatus(h: Handle<SyncP>) {
  let [open, lastErr] = [false, '']
  return () => {
    const { sync, onRetry } = h.props
    const [st, err] = [sync ? sync.status : ('idle' as const), sync?.error ?? '']
    if (err !== lastErr) {
      ;[open, lastErr] = [false, err]
    }
    const tog = () => ((open = !open), void h.update())
    return (
      <div mix={colCss}>
        <div data-live-sync-status={st} mix={[fxCss, subCss, mh20]}>
          {syncLine(st, sync?.checkedAt)}
        </div>
        {st === 'failed' ? renderFail(err, open, tog, onRetry) : null}
      </div>
    )
  }
}
const optOf = (v: Val, off?: boolean) => ({
  value: v.path,
  label: `${v.name} · ${typeOf(v.type)}${off ? ` (${v.whereUsable})` : ''}`,
  disabled: off,
})
function fromGroups(av: readonly Val[], showOff: boolean): UI.SelectOptionGroup[] {
  const [ok, off] = [av.filter((v) => !v.whereUsable), av.filter((v) => v.whereUsable)]
  const gs = G.flatMap((g) => {
    const options = ok.filter((v) => v.group === g).map((v) => optOf(v))
    return options.length ? [{ label: g, options }] : []
  })
  const tail = { label: 'Not available here', options: off.map((v) => optOf(v, true)) }
  return showOff && off.length ? [...gs, tail] : gs
}
const topOpts = (r: Row): UI.SelectOption[] => {
  const [src, none] = [r.source, { value: '', label: 'None' }]
  const miss = SAVED_TX_RE.test(src.trim()) ? src : `${src} (missing)`
  return !src.trim() || r.matchedValue ? [none] : [{ value: src, label: miss }, none]
}
const prevEl = (pv: ReturnType<typeof resolvePreview>) =>
  pv ? (
    <div mix={fxCss}>
      <span mix={[srcCss, bold]}>Preview</span>
      <span mix={subCss}>{pv.label}</span>
      <code mix={[srcCss, mono]}>{pv.value}</code>
    </div>
  ) : null
type EdP = { readonly p: StepMappingsSectionProps; readonly r: Row; readonly av: readonly Val[] }
function MappingRowEditor(h: Handle<EdP>) {
  let [showOff, lastK] = [false, '']
  return () => {
    const { p, r, av } = h.props
    const { step, readOnly: ro, onUpsertTransformation: up, onRemoveTransformation: rm } = p
    const k = `${step.id}:${r.target}`
    if (k !== lastK) {
      ;[showOff, lastK] = [false, k]
    }
    const ti = r.transformationIndex
    const extra = (ti !== undefined ? step.transformations[ti] : undefined)?.extra ?? {}
    const save = (source: string, def: string | undefined) => {
      if (source === '' && def === undefined) {
        return ti !== undefined ? rm(ti) : undefined
      }
      const d = def !== undefined ? { defaultValue: def } : {}
      up(ti, { target: r.target, source, ...d, extra })
    }
    const id = `map-${step.id}-${r.target.replaceAll(/[^a-zA-Z0-9_-]/g, '_')}`
    const value = r.matchedValue ? r.matchedValue.path : r.source
    const selP = { id: `${id}-f`, size: 'sm' as const, value, options: topOpts(r), disabled: ro }
    const swP = { id: `${id}-u`, label: "Show values that aren't available here", disabled: ro }
    const tfP = { id: `${id}-d`, label: 'Default value', hint: 'Used when the source is empty' }
    const [onF, onD] = [(v: string) => save(v, r.defaultValue), (v: string) => save(r.source, v)]
    const clrB = btn('ghost', 'Clear default', () => save(r.source, undefined))
    return (
      <>
        <div mix={colCss}>
          <Field id={`${id}-f`} label="From">
            <Sel {...selP} groups={fromGroups(av, showOff)} onChange={onF} />
          </Field>
          <Sw {...swP} checked={showOff} onChange={(v) => ((showOff = v), void h.update())} />
        </div>
        <div mix={colCss}>
          <Tf {...tfP} value={r.defaultValue ?? ''} disabled={ro} onChange={onD} />
          {!ro && r.defaultValue !== undefined ? <div>{clrB}</div> : null}
          {prevEl(resolvePreview(r, p.recordedPayload, p.samplePayload))}
        </div>
      </>
    )
  }
}
function rowFromEl(r: Row, hl: (s: string) => RemixNode): RemixNode {
  if (r.source.trim()) {
    const ic = scopeIc(r.matchedValue?.group)
    return icRow(ic, 12, <span mix={srcCss}>{hl(r.source)}</span>, C.textSecondary)
  }
  const d = r.defaultValue
  return d !== undefined ? <span mix={subCss}>{`Default: ${d || '""'}`}</span> : null
}
function renderRowBadges(r: Row) {
  const badge = rowBadge(r)
  const newBadge = r.status === 'new-in-component' && r.required ? BADGES[r.status] : undefined
  return (
    <span mix={badgeCss}>
      {badge ? <StatusBadge {...badge} /> : null}
      {newBadge ? <StatusBadge {...newBadge} /> : null}
    </span>
  )
}
function renderRow(p: StepMappingsSectionProps, r: Row, i: number, av: readonly Val[], q: string) {
  const [open, hl] = [p.expandedMappingIndex === i, (s: string) => P.highlightMatch(s, q)]
  const edId = `step-map-${p.step.id}-${i}-editor`
  const { readOnly: ro, onRemoveTransformation: rm, onToggleMappingRow: onTog } = p
  const rmI = !ro && r.status === 'no-longer-in-component' ? r.transformationIndex : undefined
  const tog = on<HTMLButtonElement, 'click'>('click', () => onTog?.(open ? undefined : i))
  const rmB = rmI !== undefined ? btn('ghost', 'Remove mapping', () => rm(rmI)) : null
  const bP = { type: 'button' as const, 'aria-expanded': open, 'aria-controls': edId }
  return (
    <div key={`${r.target}:${i}`} data-mapping-target={r.target} mix={groupCss}>
      <div data-inspector-row="" data-open={open ? '' : undefined} mix={headCss}>
        <button {...bP} mix={[P.disclosure, btnCss, tog]}>
          <span mix={[fxCss, base]}>
            <span mix={[srcCss, bold, smTxt]}>{hl(r.target)}</span>
            {r.type !== 'Unknown' ? <span mix={subCss}>{hl(typeOf(r.type))}</span> : null}
            {r.required && !isRequiredUnmapped(r) ? (
              <span mix={[subCss, bold]}>Required</span>
            ) : null}
          </span>
          <span mix={fromCss}>{rowFromEl(r, hl)}</span>
          {renderRowBadges(r)}
        </button>
        {rmB}
      </div>
      <div id={edId} hidden={!open} mix={open ? [bgSub, listCss, edM] : undefined}>
        {open ? <MappingRowEditor p={p} r={r} av={av} /> : null}
      </div>
    </div>
  )
}
const isMapped = (r: Row) => r.status === 'mapped' || r.status === 'type-differs'
const isRequiredUnmapped = (r: Row) =>
  r.status === 'required' || (r.status === 'new-in-component' && r.required)
const rowBadge = (r: Row) => (isRequiredUnmapped(r) ? BADGES.required : BADGES[r.status])
function filterRows(rows: readonly Row[], q: string) {
  const idx = rows.map((r, i) => ({ r, i }))
  if (!q) {
    return { vis: idx, matches: 1 }
  }
  const hit = idx.filter(({ r }) => {
    const fs = [
      r.target,
      r.source,
      r.type,
      typeOf(r.type),
      r.defaultValue ?? '',
      rowBadge(r)?.label ?? '',
      BADGES[r.status]?.label ?? '',
    ]
    return fs.some((f) => f !== '' && P.matchesQuery(f, q))
  })
  if (hit.length) {
    return { vis: hit, matches: hit.length }
  }
  const opt = MAPPING_OPT !== undefined && P.optionMatches(MAPPING_OPT, q)
  return { vis: opt ? idx : [], matches: Number(opt) }
}
function renderToolbar(p: StepMappingsSectionProps, rows: readonly Row[], av: readonly Val[]) {
  const { readOnly: ro, onAddUnmappedInputs: onAdd, onToggleWireMapper: onWire } = p
  const mList = SM.computeMatchingNameMappings(rows, av)
  const unAdd = SM.computeUnmappedInputsToAdd(rows, p.doc.inputs)
  const up = p.onUpsertTransformation
  const onMap = () => mList.forEach((m) => up(m.transformationIndex, m.transformation))
  const addL = `Add ${unAdd.inputs.length} unmapped as orchestration inputs`
  const wire = icRow('flow', 14, p.wireMapperOpen ? 'Close visual map' : 'Map visually')
  return (
    <div mix={[fxCss, wrap]}>
      {!ro && mList.length ? btn('secondary', `Map ${mList.length} matching names`, onMap) : null}
      {!ro && onAdd && unAdd.inputs.length ? btn('secondary', addL, () => onAdd(unAdd)) : null}
      {onWire ? btn('ghost', wire, onWire, p.wireMapperOpen) : null}
    </div>
  )
}
/** Step inspector Mappings section (§1.7, §5.3): From/To table, live sync states, bulk actions, and row editor. */
export function renderStepMappingsSection(p: StepMappingsSectionProps) {
  const { doc, step, stepLiveSync: sync, samplePayload: smp, savedInputNames: sn } = p
  const q = (p.filterQuery ?? '').trim()
  const live = sync?.status === 'current' || sync?.status === 'sample' ? sync.stepInputs : undefined
  const av = SM.collectStepAvailableValues(doc, step, sync?.availableOutputs, smp)
  const rows = SM.mergeStepMappingRows(step.transformations, live, av, { savedInputNames: sn })
  const { vis, matches } = filterRows(rows, q)
  const mapped = rows.filter(isMapped).length
  const defaults = rows.filter((r) => r.status === 'uses-default').length
  const attention = rows.filter(
    (r) => r.status === 'missing-source' || isRequiredUnmapped(r),
  ).length
  const summary: readonly P.InspectorFact[] = [
    mapped ? `${mapped} mapped` : '',
    defaults ? `${defaults} default` : '',
    attention ? UI.plural(attention, ATTENTION) : '',
  ]
  const rowsEl = rows.length ? (
    <div mix={listCss}>{vis.map(({ r, i }) => renderRow(p, r, i, av, q))}</div>
  ) : (
    <p mix={[subCss, mt8]}>This component takes no inputs</p>
  )
  const body = (
    <div mix={colCss}>
      {renderToolbar(p, rows, av)}
      <LiveSyncStatus sync={sync} onRetry={p.onRetryStepLiveSync} />
      {p.hideRows ? null : rowsEl}
    </div>
  )
  return { id: 'mappings', title: 'Mappings', summary, matches, body } as const
}

const g1 = { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', minWidth: 0 } as const
const g2 = { ...g1, gridTemplateColumns: 'minmax(0, 1fr) auto', alignItems: 'center' } as const
const fx = { display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 } as const
const W = '@container (min-width: 600px)'
const rw = { [W]: { gridRow: 'auto', gridColumn: 'auto' } } as const
const w2 = { [W]: { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' } } as const
const w3 = { [W]: { gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr) auto' } } as const
const [listCss, fxCss, bold] = [css(g1), css(fx), css({ fontWeight: 600 })]
const [colCss, mono] = [[listCss, css({ gap: '8px' })], css({ fontFamily: font.mono })]
const [wrap, base] = [css({ flexWrap: 'wrap' }), css({ alignItems: 'baseline' })]
const [mt8, mh20] = [css({ marginTop: '8px' }), css({ minHeight: '20px' })]
const [bgSub, smTxt] = [css({ background: C.surfaceSubtle }), css({ fontSize: T.sm })]
const groupCss = css({ borderBottom: `1px solid ${C.border}`, minWidth: 0 })
const subCss = css({ margin: 0, fontSize: T.xs, color: C.textSecondary })
const headCss = css({ ...g2, gap: '8px', minHeight: density.rowHeight })
const btnCss = css({ ...g2, gap: '4px 8px', padding: '4px', ...w3 })
const fromCss = [fxCss, css({ gap: '4px', gridRow: 2, gridColumn: '1 / -1', ...rw })]
const badgeCss = css({
  gridRow: 1,
  gridColumn: 2,
  display: 'flex',
  flexWrap: 'wrap',
  justifyContent: 'flex-end',
  gap: '4px',
  ...rw,
})
const edM = css({ gap: '12px', padding: '12px', ...w2 })
const srcCss = css({ overflow: 'hidden', textOverflow: 'ellipsis', fontSize: T.xs, color: C.text })
const errM = css({ margin: 0, padding: '8px 12px', fontSize: T.xxs, overflowX: 'auto' })
