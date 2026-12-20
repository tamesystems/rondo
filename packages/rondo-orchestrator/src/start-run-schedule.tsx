import { css, type Handle, type RemixNode } from 'remix/component'
import * as UI from '@tamesystems/rondo-ui'

import type * as IR from './graph-ir.ts'
import * as P from './inspector-primitives.tsx'
import type { UdoCatalogItem } from './udo-catalog.ts'

export interface StartRunScheduleProps {
  readonly doc: IR.OrchestrationDocument
  readonly readOnly: boolean
  readonly filterQuery?: string | undefined
  readonly environment: string
  readonly onPatchWire: (patches: readonly IR.WirePatch[]) => void
  readonly onSearchSchedules: (query: string) => Promise<readonly UdoCatalogItem[]>
  readonly onOpenSchedule: (item: UdoCatalogItem) => void
}

const SF_H = 'Lets this orchestration pause and resume later. Required for Pause steps'
const MON_L = 'Start monitoring as soon as this is saved'
const MON_H =
  'Records each run in Orchestrator Monitor. Input and output monitoring stores the data that was sent'
const SCH_H = 'Attaching a schedule does not start a job'
const SCH_G = 'Start and stop scheduled jobs in Scheduler'
const ME_W = 'monitorAllEnvironments'
const mk = (s: string, label: string, wirePath: string, kw: string, hint?: string) => ({
  id: `start-${s}`,
  section: s === 'schedule' ? 'Schedule' : 'Run options',
  label,
  wirePath,
  keywords: kw.split(' '),
  hint,
})
const SCH_BASE = {
  componentId: 'schedule',
  udoType: 'SCHEDULE',
  description: '',
  group: 'Shared',
  lifecycle: 'shared',
} as const
const O = {
  sf: mk('stateful', 'Stateful', 'stateful', 'pause resume', SF_H),
  rs: mk('require-step-id', 'Require a step ID to resume', 'requireStepId', 'step resume'),
  sv: mk('stateful-version', 'Stateful version', 'statefulVersion', 'publicStatefulVersion'),
  ms: mk('monitor-on-start', MON_L, 'monitorOnStart', 'monitoring', MON_H),
  me: mk('monitor-environments', 'Environments', ME_W, 'monitorEnvironments monitoring'),
  mu: mk('monitor-users', 'Users', 'monitorAllUsers', 'monitorUsers monitoring'),
  sc: mk('schedule', 'Schedule', 'scheduleUDOName', 'scheduleName scheduler', SCH_H),
} as const
/** Option registry entries for Start inspector Run options and Schedule sections. */
export const START_RUN_SCHEDULE_OPTIONS: readonly P.InspectorOption[] = Object.values(O)
const { Banner, Button: Btn, Checkbox, color: C, font, Icon, LookupField, typeScale: T } = UI
const { requestRender, SegmentedControl: Seg, SwitchField: Sw, TextField: Tf, Tooltip } = UI
const str = (r: Readonly<Record<string, unknown>>, k: string) =>
  typeof r[k] === 'string' ? r[k] : ''
const scl = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '')
const list = (v: unknown) =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : []
const wp = (k: string, value?: unknown): IR.WirePatch =>
  value === undefined ? { op: 'clear', path: [k] } : { op: 'set', path: [k], value }
const gb = (l: string, fn: () => void) => (
  <Btn variant="ghost" size="sm" onPress={fn}>
    {l}
  </Btn>
)
const cue = (o: P.InspectorOption, q: string) => {
  const hit = q.trim()
    ? [o.wirePath, ...o.keywords, o.hint ?? '', o.label].find((x) => P.matchesQuery(x, q))
    : ''
  return hit ? <span mix={wireCss}>{P.highlightMatch(hit, q)}</span> : null
}

function ScopeField(h: Handle<{ readonly p: StartRunScheduleProps; readonly isEnv: boolean }>) {
  let draft = ''
  return () => {
    const { p, isEnv } = h.props
    const [allK, listK, noun, lbl] = isEnv
      ? [ME_W, 'monitorEnvironments', 'Environment', 'Environments']
      : ['monitorAllUsers', 'monitorUsers', 'User', 'Users']
    const [lo, ro] = [noun.toLowerCase(), p.readOnly]
    const [all, items] = [p.doc.rawSnapshot[allK] !== false, list(p.doc.rawSnapshot[listK])]
    const set = (v: unknown, k = listK) => p.onPatchWire([wp(k, v)])
    const tog = (n: string, on: boolean) => set(on ? [...items, n] : items.filter((v) => v !== n))
    const add = () => {
      const next = draft.trim()
      if (next && !items.includes(next)) {
        set([...items, next])
      }
      draft = ''
      requestRender(h)
    }
    const choices = isEnv && p.environment ? [...new Set([p.environment, ...items])] : items
    const rmLbl = `Remove ${lo}`
    const row = (n: string, i: number) => {
      if (isEnv) {
        const [ck, ch] = [items.includes(n), (on: boolean) => tog(n, on)]
        return (
          <Checkbox key={n} id={`se-${i}`} label={n} checked={ck} disabled={ro} onChange={ch} />
        )
      }
      return (
        <div key={n} mix={[kvCss, rowBd]}>
          <span>{n}</span>
          {ro ? null : (
            <Tooltip label={rmLbl} align="end">
              <Btn variant="ghost" size="sm" ariaLabel={rmLbl} onPress={() => tog(n, false)}>
                <Icon name="trash" size={14} />
              </Btn>
            </Tooltip>
          )}
        </div>
      )
    }
    const opt = (l: string) => ({ value: l.toLowerCase(), label: l, disabled: ro })
    const opts = [opt('All'), opt('Chosen')]
    const [val, onSeg] = [all ? 'all' : 'chosen', (v: string) => set(v === 'all', allK)]
    const hint = all ? `Monitors runs for every ${lo}` : `Monitors runs only for chosen ${lo}s`
    const body = choices.length ? choices.map(row) : <p mix={subCss}>{`No ${lo}s chosen yet`}</p>
    const onDraft = (v: string) => {
      draft = v
      requestRender(h)
    }
    return (
      <div mix={colCss}>
        <span mix={lblCss}>{lbl}</span>
        <Seg role="group" ariaLabel={lbl} value={val} options={opts} onChange={onSeg} />
        <p mix={subCss}>{hint}</p>
        {all ? null : body}
        {all || ro ? null : (
          <div mix={addRowCss}>
            <Tf id={`sr-${lo}-add`} label={noun} value={draft} onChange={onDraft} />
            <Btn variant="secondary" size="sm" onPress={add}>{`Add ${lo}`}</Btn>
          </div>
        )}
      </div>
    )
  }
}

function SchedulePicker(h: Handle<StartRunScheduleProps>) {
  const byId = new Map<string, UdoCatalogItem>()
  let empty = false
  return () => {
    const { doc, readOnly: ro, environment: env, onPatchWire, onOpenSchedule } = h.props
    const id = str(doc.rawSnapshot, 'scheduleUDOName')
    const name = str(doc.rawSnapshot, 'scheduleName')
    const setS = (v: string) =>
      onPatchWire([
        wp('scheduleUDOName', v || undefined),
        wp('scheduleName', v ? (byId.get(v)?.name ?? v) : undefined),
      ])
    const onSearch = async (query: string) => {
      const found = await h.props.onSearchSchedules(query)
      found.forEach((it) => byId.set(it.omwObjectName, it))
      const next = query.trim() === '' && found.length === 0
      if (next !== empty) {
        empty = next
        requestRender(h)
      }
      return found.map((it) => ({ value: it.omwObjectName, label: it.name }))
    }
    const open = () => {
      const fb = { ...SCH_BASE, omwObjectName: id, name: name || id, productCode: doc.productCode }
      onOpenSchedule(byId.get(id) ?? fb)
    }
    const eMsg = `No schedules found for your role in ${env || 'this environment'}`
    const opts = id ? [{ value: id, label: name || id }] : []
    return (
      <div mix={colCss}>
        <LookupField
          key={doc.omwObjectName}
          id="start-schedule-lookup"
          label="Schedule"
          value={id}
          options={opts}
          hint={empty ? eMsg : undefined}
          disabled={ro}
          onChange={setS}
          onSearch={onSearch}
        />
        {id ? (
          <div mix={rowCss}>
            {gb('Open schedule', open)}
            {ro ? null : gb('Remove schedule', () => setS(''))}
          </div>
        ) : null}
      </div>
    )
  }
}

function runSummaryOf(raw: Readonly<Record<string, unknown>>) {
  const [sf, monStart] = [raw['stateful'] === true, raw['monitorOnStart'] === true]
  const [sv, psv] = [scl(raw['statefulVersion']), scl(raw['publicStatefulVersion'])]
  const ver = sv && psv && sv !== psv ? `${sv} (public ${psv})` : sv || psv
  const jq = str(raw, 'jobQueue').trim()
  const ml = Array.isArray(raw['monitoringLevel']) ? raw['monitoringLevel'] : []
  const qTag = jq && jq.toLowerCase() !== 'default' ? 'Queued' : ''
  return {
    sf,
    monStart,
    ver,
    summary: [sf ? 'Stateful' : '', qTag, monStart || ml.length ? 'Monitored' : ''],
  }
}

function renderRunSec(p: StartRunScheduleProps, q: string, active: boolean) {
  const { doc, readOnly: ro, onPatchWire } = p
  const raw = doc.rawSnapshot
  const { sf, monStart, ver, summary } = runSummaryOf(raw)
  const sw = (id: string, o: P.InspectorOption, ck: boolean, k: string, h?: string) => {
    const ch = (v: boolean) => onPatchWire([wp(k, v)])
    return <Sw id={id} label={o.label} hint={h} checked={ck} disabled={ro} onChange={ch} />
  }
  const has = (k: string) => list(raw[k]).some((x) => P.matchesQuery(x, q))
  const row = (o: P.InspectorOption, el: RemixNode, ex = false): RemixNode | null =>
    !active || P.optionMatches(o, q) || ex ? (
      <div key={o.id} mix={ctrlCss}>
        {el}
        {cue(o, q)}
      </div>
    ) : null
  const verEl = (
    <div mix={kvCss}>
      <span mix={lblCss}>{O.sv.label}</span>
      <span mix={monoCss}>{ver}</span>
    </div>
  )
  const [ek, uk] = [`${doc.omwObjectName}-e`, `${doc.omwObjectName}-u`]
  const how = [
    row(O.sf, sw('sr-sf', O.sf, sf, 'stateful', SF_H)),
    sf ? row(O.rs, sw('sr-rs', O.rs, raw['requireStepId'] === true, 'requireStepId')) : null,
    sf && ver ? row(O.sv, verEl, P.matchesQuery(ver, q)) : null,
  ].filter((x) => x !== null)
  const mon = [
    row(O.ms, sw('sr-ms', O.ms, monStart, 'monitorOnStart')),
    row(O.me, <ScopeField key={ek} p={p} isEnv />, has('monitorEnvironments')),
    row(O.mu, <ScopeField key={uk} p={p} isEnv={false} />, has('monitorUsers')),
  ].filter((x) => x !== null)
  const grp = (title: string, xs: RemixNode[], hint?: string) =>
    xs.length ? (
      <div mix={colCss}>
        <div mix={groupLblCss}>{title}</div>
        {hint ? <p mix={subCss}>{hint}</p> : null}
        {xs}
      </div>
    ) : null
  const body = (
    <div mix={groupsCss}>
      {grp('How it runs', how)}
      {grp('Monitoring', mon, MON_H)}
    </div>
  )
  const matches = active ? how.length + mon.length : 1
  return { id: 'run-options', title: 'Run options', summary, matches, body }
}

/** Start node inspector Run options and Schedule sections (verified wire paths only). */
export function renderStartRunAndScheduleSections(p: StartRunScheduleProps) {
  const q = p.filterQuery ?? ''
  const active = q.trim() !== ''
  const sid = str(p.doc.rawSnapshot, 'scheduleUDOName')
  const sname = str(p.doc.rawSnapshot, 'scheduleName')
  const sHit = P.optionMatches(O.sc, q) || [sid, sname, SCH_G].some((x) => P.matchesQuery(x, q))
  const body = (
    <div mix={colCss}>
      <Banner tone="info" headline={SCH_H} guidance={SCH_G} />
      {cue(O.sc, q)}
      <SchedulePicker {...p} />
    </div>
  )
  const summary = sname || sid ? [sname || sid] : []
  const matches = active ? Number(sHit) : 1
  return [
    renderRunSec(p, q, active),
    { id: 'schedule', title: 'Schedule', summary, matches, body },
  ] as const
}

const groupsCss = css({ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: '16px' })
const colCss = css({ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: '8px' })
const ctrlCss = css({ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: '4px' })
const addRowCss = [colCss, css({ gridTemplateColumns: 'minmax(0, 1fr) auto', alignItems: 'end' })]
const rowCss = css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' })
const kvCss = [rowCss, css({ flexWrap: 'nowrap', justifyContent: 'space-between' })]
const groupLblCss = css({ fontSize: T.sm, fontWeight: 600, color: C.text })
const lblCss = css({ fontSize: T.xs, fontWeight: 600, color: C.text })
const subCss = css({ margin: 0, fontSize: T.xs, color: C.textSecondary })
const wireCss = css({ fontFamily: font.mono, fontSize: T.xxs, color: C.textSecondary })
const monoCss = css({ fontFamily: font.mono, fontSize: T.xs, color: C.text })
const rowBd = css({ borderBottom: `1px solid ${C.border}`, padding: '4px 0', fontSize: T.sm })
