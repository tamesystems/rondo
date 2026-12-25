import { css, type Handle, type RemixNode as RN } from 'remix/component'
import * as UI from '@tamesystems/rondo-ui'
import { READ_ONLY_SAVED_NOTICE } from './KeptAsSavedSection.tsx'
import * as P from './component-editor-primitives.tsx'
import * as IR from './graph-ir.ts'
import * as M from './message-notification-model.ts'
import type { StudioComponentId, UdoCatalogItem } from './udo-catalog.ts'

type S = string
type N = number
type B = boolean
type Rec = Readonly<Record<S, unknown>>
type Emit = (patches: readonly IR.WirePatch[]) => void
type Opt = UI.SelectOption
type Groups = readonly UI.SelectOptionGroup[]
type SearchFn = (q: S) => Promise<readonly Opt[]>
type ScKey = 'application' | 'formName' | 'version'
type TestSt = { s: 'idle' | 'loading' | 'ok' | 'error' | 'off'; seq: N; msg: S }
type CompSrch = (family: StudioComponentId, q: S) => Promise<readonly UdoCatalogItem[]>
type OK = 'watchlist' | 'rule' | 'schedule' | 'template' | 'application' | 'form' | 'version'
type SK = 'Watchlists' | 'Rules' | 'Schedules' | 'Templates' | 'Applications' | 'Forms' | 'Versions'
type OptMap = Readonly<Partial<Record<`${OK}Options`, readonly Opt[] | undefined>>>
type SrchMap = Readonly<Partial<Record<`onSearch${SK}`, SearchFn | undefined>>>

export interface NotificationEditorProps extends OptMap, SrchMap {
  readonly rawSnapshot: Rec
  readonly readOnly?: B | undefined
  readonly canReserve?: B | undefined
  readonly onReserve?: (() => void) | undefined
  readonly environment?: S | undefined
  readonly valueOptions?: Groups | undefined
  readonly onSearchComponents?: CompSrch | undefined
  readonly onOpenComponent?: ((item: UdoCatalogItem) => void) | undefined
  readonly onSendTest?: (() => Promise<S | void> | S | void) | undefined
  readonly onPatchWire: Emit
}

const mkSt = (rr: () => void) => ({
  closed: new Set<S>(),
  openIn: undefined as N | undefined,
  drafts: { env: '', user: '' },
  names: new Map<S, S>(),
  items: new Map<S, UdoCatalogItem>(),
  test: { s: 'idle', seq: 0, msg: '' } as TestSt,
  upd: (fn: () => void) => (fn(), rr()),
})
type St = ReturnType<typeof mkSt>
type Props = NotificationEditorProps
type Ctx = { p: Props; raw: Rec; v: M.NotificationEditorView; ro: B; em: Emit; st: St }
const { Banner, Button: Btn, Checkbox, color: C, font, Icon, LookupField: Lf, requestRender } = UI
const { Select, SelectField: Sel, SwitchField: Sw, TextAreaField: Ta, TextField: Tf } = UI
const { density, typeScale: T } = UI
const MON_H =
  'Records each run in Orchestrator Monitor. Input and output monitoring stores the data that was sent'
const SCH_H = 'Attaching a schedule does not start a job'
const SCH_G = 'Start and stop scheduled jobs in Scheduler'
const opt = (value: S, label: S): Opt => ({ value, label })
const T_LBL = new Map<S, S>(IR.ORCHESTRATION_INPUT_TYPES.map((o) => [o.value, o.label]))
const T_OPTS = IR.ORCHESTRATION_INPUT_TYPES.map(({ value: v, label: l }) =>
  opt(v, l === v ? l : `${l} (${v})`),
)
const SYS_O = IR.ORCHESTRATION_SYSTEM_VALUES.map((s) => opt(s.name, `${s.name} (${s.type})`))
const SYS_G: Groups = [{ label: 'System values', options: SYS_O }]
const UB = { description: '', productCode: '', group: '', lifecycle: 'unknown' } as const
type UdoK = 'watchlist' | 'rule' | 'schedule'
const { patchNotificationWatchlist: pWl, patchNotificationRule: pRl } = M
const { patchNotificationSchedule: pSc } = M
const UDO_DEF = {
  watchlist: { t: 'Watchlist', fam: 'watchlist_request', p: pWl },
  rule: { t: 'Rule', fam: 'rule', p: pRl, o: 'Open component', u: 'RULE' },
  schedule: { t: 'Schedule', fam: 'schedule', p: pSc, o: 'Open schedule', u: 'SCHEDULE' },
} as const
const box = (m: ReturnType<typeof css>, ...xs: RN[]) => <div mix={m}>{xs}</div>
const spn = (t: S, m?: ReturnType<typeof css>) => <span mix={m}>{t}</span>
const pSub = (t: S) => <p mix={subCss}>{t}</p>
const mono = (t: S, key?: S) => (t ? <code {...{ key, mix: monoCss }}>{t}</code> : null)
const rowEl = (key: S, a: RN, b: RN) => <div {...{ key, mix: rowCss }}>{[a, b]}</div>
const btn = (variant: UI.ButtonVariant, l: S, onPress: () => void, disabled = false) => (
  <Btn {...{ variant, size: 'sm', disabled, onPress }}>{l}</Btn>
)
const tf = (id: S, label: S, value: S, disabled: B, onChange: (s: S) => void, key?: S) => (
  <Tf {...{ key, id, label, value, disabled, onChange }} />
)
const sw = (id: S, label: S, checked: B, disabled: B, onChange: (b: B) => void) => (
  <Sw {...{ id, label, checked, disabled, onChange }} />
)
/** A switch in Type's row sits on Type's control, under an empty line as tall as Type's label. */
const underLabel = (s: RN) => {
  const line = <span mix={UI.label}>{'\u00a0'}</span>
  return box(
    col4Css,
    <span {...{ 'aria-hidden': 'true', mix: swLineCss }}>{line}</span>,
    box(swCtlCss, s),
  )
}
const sec = (st: St, k: S, title: S, sum: S, body: RN): RN => {
  const onToggle = () => st.upd(() => (st.closed.has(k) ? st.closed.delete(k) : st.closed.add(k)))
  const p = { id: `ntf-sec-${k}`, title, summary: sum ? [sum] : [], expanded: !st.closed.has(k) }
  return P.renderInspectorSection({ ...p, body, onToggle })
}
type Lk = readonly [readonly Opt[] | undefined, SearchFn | undefined, S?, S?]
const fOrL = (a: readonly [S, S, S, B], onChange: (s: S) => void, lk: Lk): RN => {
  const [[id, label, value, disabled], [opts, onSearch, saved, key]] = [a, lk]
  if (!opts?.length && !onSearch) {
    return tf(id, label, value, disabled, onChange, key)
  }
  const [t, bs] = [value.trim(), opts ?? []]
  const options = t && !bs.some((o) => o.value === t) ? [...bs, opt(t, saved || t)] : bs
  return <Lf {...{ key, id, label, value, disabled, options, onSearch, onChange }} />
}
function insertTok(id: S, cur: S, v: S): S {
  const el = typeof document === 'undefined' ? null : document.getElementById(id)
  const ok =
    (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && el.value === cur
  const [a, b] = ok ? [el.selectionStart, el.selectionEnd] : [null, null]
  const atCaret = a !== null && b !== null && (a > 0 || b > 0 || document.activeElement === el)
  return atCaret ? `${cur.slice(0, a)}\${${v}}${cur.slice(b)}` : `${cur}\${${v}}`
}

function renderTargetBand({ p, raw, v, ro, em, st }: Ctx): RN {
  const [tVal, ts, ld] = [v.notificationType, st.test, st.test.s === 'loading']
  const tP = {
    id: 'ntf-type',
    label: 'Type',
    value: tVal,
    disabled: true,
    hint: READ_ONLY_SAVED_NOTICE,
  }
  const typeSel = <Sel {...tP} options={[opt(tVal, tVal || 'Not set')]} />
  const fl = (k: M.NotificationFlagKey) => (b: B) => em(M.patchNotificationFlag(raw, k, b))
  const [o1, o2] = ['Run once for each subscriber', 'Let subscribers change the inputs']
  const [d1, c1] = [ro || !v.editableFlags.oncePerSubscriber, v.oncePerSubscriber === true]
  const [c2, f2] = [v.allowSubscriberOverrides === true, fl('allowSubscriberOverrides')]
  const s1 = sw('ntf-once-per-subscriber', o1, c1, d1, fl('oncePerSubscriber'))
  const s2 = sw('ntf-allow-overrides', o2, c2, ro, f2)
  const runTest = () => {
    const [seq, fn] = [st.test.seq + 1, p.onSendTest]
    const set = (s: TestSt['s'], msg: S) => st.upd(() => (st.test = { s, seq, msg }))
    if (!fn) {
      return set('off', 'Connect to JD Edwards to send a test notification')
    }
    set('loading', '')
    const done = (s: 'ok' | 'error', msg: S) => (st.test.seq === seq ? set(s, msg) : 0)
    const ok = (r: S | void) =>
      done('ok', typeof r === 'string' && r.trim() ? r.trim() : 'Test notification sent')
    const fail = (e: unknown) => done('error', e instanceof Error ? e.message : String(e))
    void Promise.resolve().then(fn).then(ok, fail)
  }
  const tBtn = btn('secondary', ld ? 'Sending test…' : 'Send a test to me', runTest, ld)
  const env = p.environment ? spn(`Target: ${p.environment}`, subCss) : null
  const ico = <Icon name="loader" size={14} color={C.textSecondary} />
  const stEl: Record<TestSt['s'], RN> = {
    idle: null,
    loading: box(fxCss, ico, spn('Sending test…', subCss)),
    ok: <Banner tone="success" headline={ts.msg} />,
    error: <Banner tone="warning" headline="Couldn't send a test notification" guidance={ts.msg} />,
    off: <Banner tone="info" headline="Test delivery isn't connected" guidance={ts.msg} />,
  }
  const test = box(col8Css, box(fxCss, tBtn, env), stEl[ts.s])
  const children = [typeSel, underLabel(s1), underLabel(s2), test]
  return P.renderEditorTargetBand({ ariaLabel: 'Notification target', children })
}

function renderInputs({ raw, v, ro, em, st }: Ctx, sum: S): RN {
  const open = (i?: N) => st.upd(() => (st.openIn = i))
  const onAdd = () => (open(v.inputs.length), em(M.patchInsertNotificationInput(raw)))
  const onRemove = (i: N) => {
    const c = st.openIn
    open(c === undefined || c === i ? undefined : c - Number(c > i))
    em(M.patchDeleteNotificationInput(raw, i))
  }
  const renderSummary = (r: M.NotificationInputView) => {
    const t = T_LBL.get(r.type) ?? r.type
    const m = r.required ? `${t}${t ? ' · ' : ''}Required` : t
    return <span mix={fxCss}>{[spn(r.name || 'Unnamed input'), m ? spn(m, subCss) : null]}</span>
  }
  const renderEditor = (r: M.NotificationInputView, i: N) => {
    const known = r.type === '' || T_LBL.has(r.type)
    const f = (k: 'name' | 'displayName' | 'defaultValue' | 'type', empty?: 1) => (s: S) =>
      em(M.patchNotificationInputField(raw, i, k, empty ? s || undefined : s))
    const bF = (k: 'required' | 'useBlankDefault') => (b: B) =>
      em(M.patchNotificationInputField(raw, i, k, b))
    const tO = known ? T_OPTS : [opt(r.type, r.type)]
    const tP = { id: `ntf-in-type-${i}`, label: 'Type', value: known ? r.type || 'String' : r.type }
    const tP2 = {
      options: tO,
      disabled: ro || !known,
      hint: known ? undefined : READ_ONLY_SAVED_NOTICE,
    }
    const [bL, bOn] = ['Use blank as the default', r.useBlankDefault === true]
    return [
      tf(`ntf-in-name-${i}`, 'Name', r.name, ro, f('name'), 'n'),
      tf(`ntf-in-disp-${i}`, 'Display name', r.displayName, ro, f('displayName', 1), 'd'),
      <Sel {...tP} {...tP2} onChange={known ? f('type') : undefined} />,
      tf(`ntf-in-def-${i}`, 'Default value', r.defaultValue, ro, f('defaultValue', 1), 'v'),
      sw(`ntf-in-req-${i}`, 'Required', r.required === true, ro, bF('required')),
      sw(`ntf-in-blank-${i}`, bL, bOn, ro, bF('useBlankDefault')),
    ]
  }
  const p1 = { id: 'ntf-inputs', rows: v.inputs, renderSummary, renderEditor, readOnly: ro }
  const p2 = { expandedIndex: st.openIn, onExpandedChange: open, onAdd, onRemove }
  const p3 = { emptyText: 'This notification takes no inputs', addLabel: 'Add input' }
  const list = P.renderRowList({ ...p1, ...p2, ...p3, removeLabel: 'Remove input' })
  return sec(st, 'inputs', 'Inputs', sum, list)
}
function udoSearch(st: St, fam: StudioComponentId, srch?: SearchFn, cs?: CompSrch) {
  const toO = (x: UdoCatalogItem) => opt(x.omwObjectName, x.name)
  const found = (xs: readonly UdoCatalogItem[]) => (
    xs.forEach((x) => st.items.set(`${fam}:${x.omwObjectName}`, x)),
    xs.map(toO)
  )
  const rawS = srch ?? (cs ? (q: S) => cs(fam, q).then(found) : undefined)
  const keep = (xs: readonly Opt[]) => (
    xs.forEach((o) => st.names.set(`${fam}:${o.value}`, o.label)),
    xs
  )
  return rawS ? (q: S) => rawS(q).then(keep) : undefined
}
function udoData({ p, v, ro }: Ctx, k: UdoK) {
  const [ef, wO, rO, sO] = [v.editableFlags, p.watchlistOptions, p.ruleOptions, p.scheduleOptions]
  const [wD, sD] = [ro || !ef.watchlistUDOName, ro || !ef.scheduleUDOName]
  return {
    watchlist: [v.watchlistUDOName, v.watchlistName, wD, wO, p.onSearchWatchlists] as const,
    rule: [v.ruleUDOName, v.ruleName, ro, rO, p.onSearchRules] as const,
    schedule: [v.scheduleUDOName, v.scheduleName, sD, sO, p.onSearchSchedules] as const,
  }[k]
}
function renderUdo(c: Ctx, k: UdoK, sum: S): RN {
  const [{ p, raw, ro, em, st }, d] = [c, UDO_DEF[k]]
  const [id, nm, dis, opts, srch] = udoData(c, k)
  const onSrch = udoSearch(st, d.fam, srch, p.onSearchComponents)
  const findN = (x: S) => opts?.find((o) => o.value === x)?.label ?? st.names.get(`${d.fam}:${x}`)
  const onCh = (x: S) => em(d.p(raw, x || undefined, x ? findN(x) : undefined))
  const label = k === 'schedule' ? d.t : `${d.t} name`
  const field = fOrL([`ntf-${k}`, label, id, dis], onCh, [opts, onSrch, nm])
  const openFn = p.onOpenComponent
  const doOpen = () => {
    if (openFn && 'u' in d) {
      const bare = { ...UB, omwObjectName: id, name: nm || id, componentId: d.fam, udoType: d.u }
      openFn(st.items.get(`${d.fam}:${id}`) ?? bare)
    }
  }
  const oBtn = id && openFn && 'o' in d ? btn('ghost', d.o, doOpen) : null
  const rBtn = id && !ro ? btn('ghost', `Remove ${k}`, () => em(d.p(raw, undefined))) : null
  const b = k === 'schedule' ? <Banner tone="info" headline={SCH_H} guidance={SCH_G} /> : null
  const acts = oBtn || rBtn ? box(fxCss, oBtn, rBtn) : null
  return sec(st, k, d.t, sum, box(col8Css, b, field, acts))
}
function renderMessage({ p, raw, v, ro, em, st }: Ctx, sum: S): RN {
  const [sc, ef] = [v.shortcut, v.editableFlags]
  const mkI = (x: M.NotificationInputView) => opt(x.name, `${x.name} (${x.type || 'String'})`)
  const inO = v.inputs.filter((x) => x.name).map(mkI)
  const defG: Groups = inO.length ? [{ label: 'Inputs', options: inO }, ...SYS_G] : SYS_G
  const [groups, disS] = [p.valueOptions?.length ? p.valueOptions : defG, ro || !ef.subject]
  const onSubj = (s: S) => em(M.patchNotificationSubject(raw, s))
  const onIns = (s: S) => (s && !disS ? onSubj(insertTok('ntf-message-subject', v.subject, s)) : 0)
  const s1 = { id: 'ntf-message-subject-insert', ariaLabel: 'Insert a value into subject' }
  const s2 = { value: '', size: 'xs' as const, width: 'auto' as const, resetAfterChange: true }
  const s3 = { placeholder: 'Insert a value', groups, disabled: disS, onChange: onIns }
  const subj = tf('ntf-message-subject', 'Subject', v.subject, disS, onSubj)
  const taP = { id: 'ntf-message-body', label: 'Message body', rows: 5, value: v.body }
  const onBody = (s: S) => em(M.patchNotificationBody(raw, s))
  const body = <Ta {...taP} disabled={ro || !ef.body} onChange={onBody} />
  const tplA: readonly [S, S, S, B] = ['ntf-message-template', 'Template', v.ddTemplateName, ro]
  const onTpl = (s: S) => em(M.patchNotificationDdTemplate(raw, s))
  const tpl = fOrL(tplA, onTpl, [p.templateOptions, p.onSearchTemplates])
  const scF = (k: S, l: S, key: ScKey, ed: B, lk: Lk) => {
    const onCh = (x: S) => em(M.patchNotificationShortcut(raw, { [key]: x }))
    return fOrL([`ntf-shortcut-${k}`, l, sc[key], ro || !ed], onCh, lk)
  }
  const [ao, fo, vo] = [p.applicationOptions, p.formOptions, p.versionOptions]
  const [as, fs, vs] = [p.onSearchApplications, p.onSearchForms, p.onSearchVersions]
  const f1 = scF('app', 'Application', 'application', ef.shortcutApp, [ao, as, '', 'a'])
  const f2 = scF('form', 'Form', 'formName', ef.shortcutForm, [fo, fs, '', 'f'])
  const f3 = scF('version', 'Version', 'version', ef.shortcutVersion, [vo, vs, '', 'v'])
  const [binL, binOn] = ['Attach files to the email', v.includeBinaryInEmail === true]
  const onBin = (b: B) => em(M.patchNotificationIncludeBinary(raw, b))
  const binSw = sw('ntf-include-binary', binL, binOn, ro, onBin)
  const more = v.moreActions.map((a, i) => {
    const nm = [a['name'], a['label']].find((x): x is S => typeof x === 'string')
    const ty = typeof a['type'] === 'string' ? a['type'] : ''
    return rowEl(`ma-${i}`, spn(nm ?? `Action ${i + 1}`, valCss), mono(ty))
  })
  const moreB = more.length
    ? box(col4Css, spn('More actions', lblCss), pSub(READ_ONLY_SAVED_NOTICE), more)
    : null
  const subjB = box(col4Css, box(insRowCss, <Select {...s1} {...s2} {...s3} />), subj)
  const scB = box(col4Css, spn('Link to an application', lblCss), box(fgCss, f1, f2, f3))
  return sec(st, 'message', 'Message', sum, box(col12Css, subjB, body, tpl, scB, binSw, moreB))
}
function renderMonitoring({ p, raw, v, ro, em, st }: Ctx, sum: S): RN {
  const scope = (isEnv: B, items: readonly S[]): RN => {
    const dk = isEnv ? 'env' : 'user'
    const k = isEnv ? 'monitorEnvironments' : 'monitorUsers'
    const [noun, lo] = isEnv ? ['Environment', 'environment'] : ['User', 'user']
    const setL = (next: readonly S[]) => em(M.patchNotificationMonitoringFlag(raw, k, next))
    const choices = isEnv && p.environment ? [...new Set([p.environment, ...items])] : items
    const add = () => {
      const next = st.drafts[dk].trim()
      st.upd(() => (st.drafts[dk] = ''))
      if (next && !items.includes(next)) {
        setL([...items, next])
      }
    }
    const row = (n: S, i: N) => {
      const rm = () => setL(items.filter((x) => x !== n))
      if (!isEnv) {
        return rowEl(n, spn(n, valCss), ro ? null : btn('ghost', 'Remove user', rm))
      }
      const onCh = (on: B) => setL(on ? [...items, n] : items.filter((x) => x !== n))
      const cbP = { id: `ntf-mon-env-${i}`, label: n, checked: items.includes(n), disabled: ro }
      return <Checkbox key={n} {...cbP} onChange={onCh} />
    }
    const list = choices.length ? choices.map(row) : pSub(`No ${lo}s chosen yet`)
    const onD = (s: S) => st.upd(() => (st.drafts[dk] = s))
    const addTf = tf(`ntf-mon-${dk}-add`, noun, st.drafts[dk], false, onD)
    return box(col8Css, list, ro ? null : box(addRowCss, addTf, btn('secondary', `Add ${lo}`, add)))
  }
  const [allE, allU] = [v.monitorAllEnvironments !== false, v.monitorAllUsers !== false]
  const lvls = v.monitoringLevel.map((l) => mono(l, l))
  const lvlH = [spn('Monitoring level', lblCss), pSub(READ_ONLY_SAVED_NOTICE), box(fxCss, lvls)]
  const lvlEl = lvls.length ? box(col4Css, ...lvlH) : null
  const mF = (k: 'monitorOnStart' | 'monitorAllEnvironments' | 'monitorAllUsers') => (b: B) =>
    em(M.patchNotificationMonitoringFlag(raw, k, b))
  const [l1, l2] = ['Start monitoring as soon as this is saved', 'Monitor all environments']
  const s1 = sw('ntf-monitor-on-start', l1, v.monitorOnStart === true, ro, mF('monitorOnStart'))
  const s2 = sw('ntf-monitor-all-envs', l2, allE, ro, mF('monitorAllEnvironments'))
  const s3 = sw('ntf-monitor-all-users', 'Monitor all users', allU, ro, mF('monitorAllUsers'))
  const eL = allE ? null : scope(true, v.monitorEnvironments)
  const uL = allU ? null : scope(false, v.monitorUsers)
  const body = box(col12Css, pSub(MON_H), s1, s2, eL, s3, uL, lvlEl)
  return sec(st, 'monitoring', 'Monitoring', sum, body)
}
/** Dedicated §6.7 Notification (`NTF`) component editor. */
export function NotificationEditor(handle: Handle<NotificationEditorProps>) {
  const st = mkSt(() => requestRender(handle))
  return () => {
    const p = handle.props
    const [raw, ro] = [p.rawSnapshot, p.readOnly === true]
    const v = M.readNotificationEditorModel(raw)
    const s = M.summarizeNotificationSections(v)
    const em: Emit = (xs) => (xs.length > 0 ? p.onPatchWire(xs) : undefined)
    const ctx: Ctx = { p, raw, v, ro, em, st }
    const roP = { editable: !ro, canReserve: p.canReserve, onReserve: p.onReserve }
    const secs = [
      renderInputs(ctx, s.inputs),
      renderUdo(ctx, 'watchlist', s.watchlist),
      renderUdo(ctx, 'rule', s.rule),
      renderMessage(ctx, s.message),
      renderUdo(ctx, 'schedule', s.schedule),
      renderMonitoring(ctx, s.monitoring),
    ]
    const work = <div {...{ 'data-notification-editor': '', mix: col0Css }}>{secs}</div>
    const notices = [P.renderEditorReadOnlyBanner(roP)]
    const keptEntries = IR.extractKeptAsSavedEntries('notification', raw)
    const target = renderTargetBand(ctx)
    return P.renderComponentEditorSurface({ notices, target, work, keptEntries })
  }
}
const g1 = { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', minWidth: 0 } as const
const col = (gap?: S) => css({ ...g1, ...(gap ? { gap } : {}) })
const [col0Css, col4Css, col8Css, col12Css] = [col(), col('4px'), col('8px'), col('12px')]
const fg = { ...g1, gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))' }
const fgCss = css({ ...fg, alignItems: 'start', gap: '8px' })
// From 556px the band has 3 columns, so both switches share Type's row; narrower, they stack plainly.
const ROW3 = '@container (min-width: 556px)'
const swLineCss = css({ display: 'none', [ROW3]: { display: 'flow-root' } })
const swCtlCss = css({
  display: 'flex',
  alignItems: 'center',
  [ROW3]: { minHeight: density.controlHeight, '& > div': { paddingTop: '0 !important' } },
})
const insRowCss = css({ display: 'flex', justifyContent: 'flex-end' })
const addRowCss = css({ ...g1, gridTemplateColumns: 'minmax(0, 1fr) auto', gap: '8px' })
const fxB = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' } as const
const [fxCss, valCss] = [css(fxB), css({ fontSize: T.sm, color: C.text })]
const bd = `1px solid ${C.border}`
const rowCss = css({ ...fxB, justifyContent: 'space-between', padding: '4px 0', borderBottom: bd })
const subB = { fontSize: T.xs, color: C.textSecondary } as const
const [lblCss, subCss] = [css({ ...subB, fontWeight: 600 }), css({ ...subB, margin: 0 })]
const monoCss = css({ fontFamily: font.mono, fontSize: T.xxs, color: C.textSecondary })
