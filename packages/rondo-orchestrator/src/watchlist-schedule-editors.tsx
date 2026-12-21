import { css, type Handle, type RemixNode as RN } from 'remix/component'
import * as UI from '@tamesystems/rondo-ui'
import * as P from './component-editor-primitives.tsx'
import { extractKeptAsSavedEntries, type WirePatch } from './graph-ir.ts'
import type { StudioComponentId, UdoCatalogItem } from './udo-catalog.ts'
import * as M from './watchlist-schedule-model.ts'

type S = string
type B = boolean
type Rec = Readonly<Record<S, unknown>>
type Emit = (patches: readonly WirePatch[]) => void
type Opt = UI.SelectOption
type SearchFn = (query: S) => Promise<readonly Opt[]>
type CompSearch = (family: StudioComponentId, query: S) => Promise<readonly UdoCatalogItem[]>

export interface WatchlistEditorProps {
  readonly rawSnapshot: Rec
  readonly readOnly?: B | undefined
  readonly canReserve?: B | undefined
  readonly onReserve?: (() => void) | undefined
  readonly environment?: S | undefined
  readonly watchlistOptions?: readonly Opt[] | undefined
  readonly onSearchWatchlists?: SearchFn | undefined
  readonly onSearchComponents?: CompSearch | undefined
  readonly onPatchWire: Emit
}

export interface ScheduleEditorProps {
  readonly rawSnapshot: Rec
  readonly readOnly?: B | undefined
  readonly canReserve?: B | undefined
  readonly onReserve?: (() => void) | undefined
  readonly onPatchWire: Emit
}

const { Banner, Checkbox, color: C, density: D, Field, LookupField: Lf, requestRender } = UI
const { SelectField: Sel, SwitchField: Sw, TextField: Tf, TextInput, typeScale: T } = UI

const SCH_H = 'Attaching a schedule does not start a job'
const SCH_G = 'Start and stop scheduled jobs in Scheduler'
const KEPT = 'Kept as saved'
const INTERVAL_HINT = 'Run on a repeating interval'
const CRON_MODE_HINT = 'Run on a cron schedule'
const NO_VARS_HINT = 'Variable names are not stored by this watchlist format'

const withSaved = (opts: readonly Opt[], saved: S, label?: S): readonly Opt[] => {
  const t = saved.trim()
  return t && !opts.some((o) => o.value === t) ? [...opts, { value: t, label: label || t }] : opts
}

function resolveWatchlistSearch(
  p: WatchlistEditorProps,
  st: { empty: B; labels: Map<S, S> },
  aborted: () => B,
  rr: () => void,
): SearchFn | undefined {
  const cs = p.onSearchComponents
  const rawS: SearchFn | undefined =
    p.onSearchWatchlists ??
    (cs
      ? (q) =>
          cs('watchlist_request', q).then((xs) =>
            xs.map((it) => ({ value: it.omwObjectName, label: it.name || it.omwObjectName })),
          )
      : undefined)
  if (!rawS) {
    return undefined
  }
  return (q) =>
    rawS(q).then((opts) => {
      opts.forEach((o) => st.labels.set(o.value, o.label))
      const nextEmpty = q.trim() === '' && opts.length === 0
      if (!aborted() && nextEmpty !== st.empty) {
        st.empty = nextEmpty
        rr()
      }
      return opts
    })
}

function pickerHint(ed: B, empty: B, env?: S): S | undefined {
  if (!ed) {
    return KEPT
  }
  return empty
    ? `No watchlists found for your role in ${env?.trim() || 'this environment'}`
    : undefined
}

function renderWatchlistPicker(
  p: WatchlistEditorProps,
  v: M.WatchlistEditorView,
  ro: B,
  em: Emit,
  st: { empty: B; labels: Map<S, S> },
  aborted: () => B,
  rr: () => void,
): RN {
  const [raw, ed] = [p.rawSnapshot, v.editableFlags.watchlistId]
  const onChange = (next: S) => em(M.patchWatchlistId(raw, next || undefined))
  const onSearch = resolveWatchlistSearch(p, st, aborted, rr)
  const base = { id: 'wl-target', label: 'Watchlist', value: v.watchlistId, disabled: ro || !ed }
  if (p.watchlistOptions === undefined && onSearch === undefined) {
    return <Tf {...base} hint={ed ? undefined : KEPT} onChange={onChange} />
  }
  const empty = st.empty || (onSearch === undefined && (p.watchlistOptions?.length ?? 0) === 0)
  const hint = pickerHint(ed, empty, p.environment)
  const options = withSaved(p.watchlistOptions ?? [], v.watchlistId, st.labels.get(v.watchlistId))
  return <Lf {...base} {...{ options, hint, onChange, onSearch }} />
}

function patchReturnVar(raw: Rec, row: M.WatchlistReturnRowView, next: S): readonly WirePatch[] {
  if (row.selected) {
    return M.patchWatchlistReturnVariable(raw, row.id, next)
  }
  return next.trim() ? M.patchToggleWatchlistReturn(raw, row.id, true, next) : []
}

function renderWatchlistReturns(raw: Rec, v: M.WatchlistEditorView, ro: B, em: Emit): RN {
  const count = P.summaryText([
    { count: v.returns.filter((r) => r.selected).length, noun: 'value' },
  ])
  const withVars = v.supportsVariableNames
  const rows = v.returns.map((row) => {
    const onToggle = (checked: B) => em(M.patchToggleWatchlistReturn(raw, row.id, checked))
    const onVar = (next: S) => em(patchReturnVar(raw, row, next))
    const cbP = { id: `wl-ret-${row.id}`, label: row.label, checked: row.selected, disabled: ro }
    const varP = {
      id: `wl-ret-var-${row.id}`,
      size: 'sm' as const,
      ariaLabel: `Variable name for ${row.label}`,
      placeholder: 'Variable name',
      value: row.variableName,
      disabled: ro,
    }
    const rowMix = withVars ? retVarRowCss : retSimpleRowCss
    return (
      <div key={row.id} data-watchlist-return-row={row.id} mix={rowMix}>
        <Checkbox {...cbP} onChange={onToggle} />
        {withVars ? <TextInput {...varP} onChange={onVar} /> : null}
      </div>
    )
  })
  const cols = withVars ? (
    <div mix={retColsCss}>
      <span mix={lblCss}>Value</span>
      <span mix={lblCss}>Variable name</span>
    </div>
  ) : null
  return (
    <div data-watchlist-returns="" aria-label="Values to keep" mix={col8Css}>
      <div mix={headRowCss}>
        <span mix={secTitleCss}>Values to keep</span>
        {count ? <span mix={countCss}>{count}</span> : null}
      </div>
      {withVars ? null : <p mix={subCss}>{NO_VARS_HINT}</p>}
      <div mix={col0Css}>{[cols, ...rows]}</div>
    </div>
  )
}

/** Native §6.11 Watchlist Request component editor built on the shared 5-band surface. */
export function WatchlistEditor(handle: Handle<WatchlistEditorProps>) {
  const st = { empty: false, labels: new Map<S, S>() }
  const rr = () => requestRender(handle)
  const aborted = () => handle.signal.aborted
  return () => {
    const p = handle.props
    const [raw, ro] = [p.rawSnapshot, p.readOnly === true]
    const v = M.readWatchlistEditorModel(raw)
    const em: Emit = (xs) => (xs.length > 0 ? p.onPatchWire(xs) : undefined)
    const roP = { editable: !ro, canReserve: p.canReserve, onReserve: p.onReserve }
    const picker = renderWatchlistPicker(p, v, ro, em, st, aborted, rr)
    const fEd = v.editableFlags.forceUpdate
    const swP = {
      id: 'wl-force-update',
      label: 'Recount before reading',
      checked: v.forceUpdate === true,
      disabled: ro || !fEd,
      hint: fEd ? undefined : KEPT,
    }
    const recountSw = <Sw {...swP} onChange={(b) => em(M.patchWatchlistForceUpdate(raw, b))} />
    return P.renderComponentEditorSurface({
      notices: [P.renderEditorReadOnlyBanner(roP)],
      target: P.renderEditorTargetBand({
        ariaLabel: 'Watchlist target',
        children: [picker, recountSw],
      }),
      work: renderWatchlistReturns(raw, v, ro, em),
      keptEntries: extractKeptAsSavedEntries('watchlist_request', raw),
    })
  }
}

const summaryLine = (text?: S): RN =>
  text ? (
    <p data-schedule-summary="" mix={summaryCss}>
      {text}
    </p>
  ) : null

function renderIntervalWork(raw: Rec, v: M.ScheduleEditorView, ro: B, em: Emit): RN {
  const onInterval = (s: S) => {
    const tr = s.trim()
    const n = tr === '' ? undefined : Number(tr)
    if (n === undefined || (Number.isFinite(n) && n >= 0)) {
      em(M.patchScheduleInterval(raw, n))
    }
  }
  const unitOpts: readonly Opt[] = v.intervalType
    ? [{ value: v.intervalType, label: v.intervalType }]
    : [{ value: '', label: 'Not set' }]
  const [intEd, unitEd] = [v.editableFlags.interval, v.editableFlags.intervalType]
  const intV = v.interval === undefined ? '' : String(v.interval)
  const intP = {
    id: 'schedule-interval',
    label: 'Interval',
    type: 'number' as const,
    min: 0,
    step: 1,
  }
  const intD = { value: intV, disabled: ro || !intEd, hint: intEd ? undefined : KEPT }
  const unitP = {
    id: 'schedule-interval-type',
    label: 'Unit',
    value: v.intervalType,
    options: unitOpts,
  }
  const unitD = { disabled: ro || !unitEd, hint: unitEd ? undefined : KEPT }
  return (
    <div mix={col8Css}>
      <div data-schedule-interval-row="" mix={intervalRowCss}>
        <Tf {...intP} {...intD} onChange={onInterval} />
        <Sel {...unitP} {...unitD} />
      </div>
      {summaryLine(v.intervalSummary)}
    </div>
  )
}

function renderCronWork(raw: Rec, v: M.ScheduleEditorView, ro: B, em: Emit): RN {
  const desc = v.cronDescription
  const cronErr = desc && !desc.valid ? desc.error : undefined
  const cronOk = desc && desc.valid ? desc.summary : undefined
  const describedBy = cronErr ? 'schedule-cron-hint schedule-cron-error' : 'schedule-cron-hint'
  const inputP = { id: 'schedule-cron', monospace: true, value: v.cronString, describedBy }
  const inputD = { disabled: ro || !v.editableFlags.cronString, invalid: Boolean(cronErr) }
  return (
    <div mix={col8Css}>
      <Field id="schedule-cron" label="Cron expression" hint={M.CRON_FORMAT_HINT} error={cronErr}>
        <TextInput
          {...inputP}
          {...inputD}
          onChange={(next) => em(M.patchScheduleCronString(raw, next))}
        />
      </Field>
      {summaryLine(cronOk)}
    </div>
  )
}

/** Native §6.12 Schedule component editor built on the shared 5-band surface. */
export function ScheduleEditor(handle: Handle<ScheduleEditorProps>) {
  let pendingMode: M.ScheduleEditorMode | undefined
  const rr = () => requestRender(handle)
  return () => {
    const p = handle.props
    const [raw, ro] = [p.rawSnapshot, p.readOnly === true]
    const v = M.readScheduleEditorModel(raw)
    const em: Emit = (xs) => (xs.length > 0 ? p.onPatchWire(xs) : undefined)
    if (pendingMode !== undefined && (v.mode === pendingMode || ro)) {
      pendingMode = undefined
    }
    const modeOptions: readonly P.EditorModeOption<M.ScheduleEditorMode>[] = [
      { value: 'interval', label: 'Every…', disabled: ro, hint: INTERVAL_HINT },
      { value: 'cron', label: 'Cron expression', disabled: ro, hint: CRON_MODE_HINT },
    ]
    const onModeChange = (next: M.ScheduleEditorMode) => {
      const plan = ro || next === v.mode ? undefined : M.planScheduleModeSwitch(raw, next)
      if (!plan?.patches.length) {
        return
      }
      pendingMode = plan.needsConfirmation ? next : undefined
      if (plan.needsConfirmation) {
        rr()
      } else {
        em(plan.patches)
      }
    }
    const pendingPlan = pendingMode ? M.planScheduleModeSwitch(raw, pendingMode) : undefined
    const onCancel = () => ((pendingMode = undefined), rr())
    const onConfirm = () => {
      const patches = pendingPlan?.patches ?? []
      pendingMode = undefined
      rr()
      em(patches)
    }
    const modal = pendingPlan?.needsConfirmation
      ? P.renderModeSwitchConfirmModal({ open: true, ...pendingPlan, onCancel, onConfirm })
      : undefined
    const roP = { editable: !ro, canReserve: p.canReserve, onReserve: p.onReserve }
    const notices = [
      P.renderEditorReadOnlyBanner(roP),
      <Banner tone="info" headline={SCH_H} guidance={SCH_G} />,
    ]
    const mP = { id: 'schedule-mode', ariaLabel: 'Schedule mode', activeValue: v.mode }
    const modeBar = P.renderEditorModeBar({ ...mP, options: modeOptions, onChange: onModeChange })
    const work =
      v.mode === 'cron' ? renderCronWork(raw, v, ro, em) : renderIntervalWork(raw, v, ro, em)
    const keptEntries = extractKeptAsSavedEntries('schedule', raw)
    return P.renderComponentEditorSurface({ notices, modeBar, work, keptEntries, modal })
  }
}

const g1 = { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', minWidth: 0 } as const
const g2 = { ...g1, gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '8px' } as const
const b1 = `1px solid ${C.border}`
const q440 = '@container (max-width: 440px)'
const rowBase = {
  alignItems: 'center',
  minHeight: D.rowHeight,
  padding: '4px 0',
  borderBottom: b1,
} as const
const [col0Css, col8Css] = [css(g1), css({ ...g1, gap: '8px' })]
const intervalRowCss = css({ ...g2, alignItems: 'start' })
const headRowCss = css({ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 })
const retColsCss = css({
  ...g2,
  paddingBottom: '4px',
  borderBottom: b1,
  [q440]: { display: 'none' },
})
const retVarRowCss = css({ ...g2, ...rowBase, [q440]: { gridTemplateColumns: 'minmax(0, 1fr)' } })
const retSimpleRowCss = css({ display: 'flex', ...rowBase, minWidth: 0 })
const secTitleCss = css({ fontSize: T.sm, fontWeight: 600, color: C.text })
const subBase = { fontSize: T.xs, color: C.textSecondary } as const
const lblCss = css({ ...subBase, fontWeight: 600 })
const subCss = css({ ...subBase, margin: 0 })
const countCss = css({ ...subBase, fontVariantNumeric: 'tabular-nums', marginInlineStart: 'auto' })
const summaryCss = css({ margin: 0, fontSize: T.sm, color: C.text })
