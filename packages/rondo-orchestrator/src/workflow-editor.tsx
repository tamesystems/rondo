import { css, type Handle, type RemixNode as RN } from 'remix/component'
import { assert, assertNever, isOutcomeUnknownError } from '@tamesystems/rondo-host'
import * as GW from '@tamesystems/rondo-stacks/core'
import * as UI from '@tamesystems/rondo-ui'
import * as P from './component-editor-primitives.tsx'
import { extractKeptAsSavedEntries, readWirePath, type WirePatch } from './graph-ir.ts'
import * as SW from './studio-write-client.ts'
import type { UdoLifecycleState as Life } from './udo-catalog.ts'
import * as M from './workflow-editor-model.ts'

type S = string
type N = number
type B = boolean
type Rec = Readonly<Record<S, unknown>>
type Emit = (patches: readonly WirePatch[]) => void
type Act = M.WorkflowLifecycleAction
type GMap = Readonly<Record<Act, M.WorkflowLifecycleGuardDecision>>
type Opt<K extends S, V = S> = Readonly<Partial<Record<K, V | undefined>>>
export type WorkflowEditorViewMode = 'tasks' | 'tree' | 'graph'
export interface WorkflowEditorProps
  extends Opt<'environment' | 'omwObjectName'>, Opt<'readOnly' | 'canReserve', B> {
  readonly rawSnapshot: Rec
  readonly onReserve?: (() => void) | undefined
  readonly lifecycle?: Life | undefined
  readonly writePolicy?: SW.StudioWritePolicy | undefined
  readonly writeClient?: SW.StudioWriteClient | undefined
  readonly workflowItems?: readonly M.WorkflowCatalogEntry[] | undefined
  readonly onOpenWorkflow?: ((item: M.WorkflowCatalogEntry) => void) | undefined
  readonly onWorkflowActionConfirmed?: ((r: GW.StudioWorkflowActionReceipt) => void) | undefined
  readonly initialView?: WorkflowEditorViewMode | undefined
  readonly onPatchWire: Emit
}
const mkSt = (view: WorkflowEditorViewMode, rr: () => void) => {
  const a = { view, exp: 0 as N | undefined, open: [true, true] as [B, B], busy: false, seq: 0 }
  const b = { notice: undefined as UI.BannerProps | undefined, session: '', rr }
  return { ...a, ...b, client: undefined as SW.StudioWriteClient | undefined }
}
type St = ReturnType<typeof mkSt>
type Ctx = { p: WorkflowEditorProps; v: M.WorkflowEditorView; em: Emit; st: St }
const { Banner, Button, color: C, density: D, font, requestRender, typeScale: T } = UI
const { SelectField, StatusBadge, TextAreaField: Ta, TextField: Tf, ToggleButton } = UI
const cap = (s: S) => s.slice(0, 1).toUpperCase() + s.slice(1)
const V_OPTS = M.WORKFLOW_TASK_VARIANTS.map((value) => ({ value, label: cap(value) }))
const ACTS: readonly Act[] = ['create', 'activate', 'deactivate']
const ACT_M: Readonly<Record<Act, readonly [S, S, S]>> = {
  create: ['Create workflow', 'Creating workflow…', 'Workflow created'],
  activate: ['Activate workflow', 'Activating workflow…', 'Workflow activated'],
  deactivate: ['Deactivate workflow', 'Deactivating workflow…', 'Workflow deactivated'],
}
const ST_B: Readonly<Record<M.WorkflowActivationState, UI.StatusBadgeProps>> = {
  active: { tone: 'success', icon: 'checkCircle', label: 'Active' },
  inactive: { tone: 'neutral', icon: 'minusCircle', label: 'Inactive' },
  draft: { tone: 'info', icon: 'clock', label: 'Draft' },
  unknown: { tone: 'warning', icon: 'alert', label: 'Status unknown' },
}
const rM = (a: S, b: S, l: S) => `recipient~${a}:Recipient|${b}:${l}:n|message:Message:a`
const V_FIELDS: Readonly<Record<M.KnownWorkflowTaskVariant, S>> = {
  action: 'application:Application|formName:Form|version:Task version|recipient:Recipient',
  approval: rM('approver', 'escalationMinutes~dueMinutes', 'Escalation minutes'),
  escalation: rM('escalateTo', 'timeoutMinutes~durationMinutes', 'Timeout minutes'),
  information: 'recipient:Recipient|subject:Subject|message:Message:a',
  orchestration: 'orchestrationName:Orchestration|version:Task version',
  batch: 'reportName:Report|reportVersion:Report version|jobQueue:Job queue',
  rule: 'ruleName:Rule|expression~condition:Expression:a',
}
const TARGETS = 'processName:Process name|version:Version|action:Action|status:Status'.split('|')
const ENV_BLK =
  'Workflow changes are blocked in this environment. Switch to a development or sandbox environment.'
const MODES: readonly P.EditorModeOption<WorkflowEditorViewMode>[] = [
  { value: 'tasks', label: 'Tasks', hint: 'Edit workflow task steps and properties' },
  { value: 'tree', label: 'Workflow tree', hint: 'Browse active and inactive workflows' },
  { value: 'graph', label: 'Graph alignment', hint: 'Review transitions and align coordinates' },
]
const envOf = (p: WorkflowEditorProps): S => p.environment ?? p.writeClient?.environment ?? ''
const spn = (t: S, m?: ReturnType<typeof css>) => <span mix={m}>{t}</span>
const box = (m: ReturnType<typeof css>, ...xs: RN[]) => <div mix={m}>{xs}</div>
const dv = (a: Rec, ...xs: RN[]) => <div {...a}>{xs}</div>
const cd = (t: S, id?: S) => <code {...{ 'data-workflow-id': id, mix: monoCss }}>{t}</code>
const noteP = (t: S) => <p mix={subCss}>{t}</p>
const bn = (t: UI.Tone, h: S, g?: S) => <Banner tone={t} headline={h} guidance={g} />
const btnEl = (l: S, onPress: () => void, dis: B, v: UI.ButtonVariant = 'secondary', key?: S) => (
  <Button {...{ key, size: 'sm', variant: v, disabled: dis, onPress }}>{l}</Button>
)
const rawT = (raw: Rec, t: M.WorkflowTaskView): Rec => {
  const v = readWirePath(raw, t.wirePath).value
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : {}
}
const kOf = (t: Rec, k: S, alt?: S): S => (alt && !(k in t) && alt in t ? alt : k)
const bdg = (st: M.WorkflowActivationState): RN => <StatusBadge {...ST_B[st]} />
const strV = (v: unknown): S => (typeof v === 'string' || typeof v === 'number' ? `${v}` : '')
const envOk = (p: WorkflowEditorProps, env: S): B => {
  const c = p.writeClient
  const w = (s: S) => Boolean(s.trim() && SW.isWriteAllowedEnvironment(s, p.writePolicy))
  const eq = (a: S, b: S) => a.trim().toUpperCase() === b.trim().toUpperCase()
  return w(env) && (!c || (c.canWriteInEnvironment && w(c.environment) && eq(c.environment, env)))
}
function guardAct(p: WorkflowEditorProps, v: M.WorkflowEditorView, action: Act) {
  const env = envOf(p)
  const lf = p.lifecycle ? { lifecycle: p.lifecycle } : {}
  const pl = p.writePolicy ? { policy: p.writePolicy } : {}
  const a = { action, environment: env, readOnly: p.readOnly === true }
  const b = { processName: v.processName, version: v.version, status: v.status || undefined }
  const d = M.evaluateWorkflowLifecycleGuard({ ...a, ...b, ...lf, ...pl })
  const noC = 'Connect a writable Studio session before changing workflows.'
  const why = (!envOk(p, env) ? ENV_BLK : undefined) ?? (!p.writeClient ? noC : undefined)
  return d.allowed && why ? { ...d, allowed: false, reason: why } : d
}
function noticesOf({ p, v, st }: Ctx, g: GMap) {
  const [ro, envBlk] = [p.readOnly === true, !envOk(p, envOf(p))]
  const blkR = g.create.reason ?? ENV_BLK
  const blk = !ro && envBlk ? bn('warning', 'Workflow lifecycle actions are blocked', blkR) : null
  const trR = !ro && !envBlk ? (g.activate.reason ?? g.deactivate.reason ?? g.create.reason) : ''
  const stL = ST_B[M.normalizeWorkflowStatus(v.status || undefined, p.lifecycle)].label
  const trB = !st.notice && trR ? bn('info', `Workflow status: ${stL}`, trR) : null
  const r = { editable: !ro, canReserve: p.canReserve, onReserve: p.onReserve }
  return [st.notice ? <Banner {...st.notice} /> : null, P.renderEditorReadOnlyBanner(r), blk, trB]
}
function variantEls(raw: Rec, ro: B, em: Emit, t: M.WorkflowTaskView, i: N): RN[] {
  const pr = t.properties
  if (pr.variant === 'unknown') {
    const g = `Studio does not edit ${pr.rawType || 'this task type'} yet. Its saved properties stay unchanged when you save.`
    const pre = <pre mix={preCss}>{JSON.stringify(pr.raw, null, 2)}</pre>
    const a = { key: 'unk', 'data-unknown-task-notice': '', mix: spanCss }
    return [dv(a, bn('info', 'Task type kept as saved', g), pre)]
  }
  const [rt, rec] = [rawT(raw, t), pr as Rec]
  const upd = (k: S, val: unknown) =>
    em(M.patchWorkflowTask(raw, { op: 'update', index: i, changes: { [k]: val } }))
  const onN = (k: S) => (s: S) => {
    const n = s.trim() ? Number(s.trim()) : undefined
    return n === undefined || (Number.isFinite(n) && n >= 0) ? upd(k, n) : undefined
  }
  return V_FIELDS[pr.variant].split('|').map((entry) => {
    const [rawK = '', label = '', kind = 't'] = entry.split(':')
    const [propK = '', altK] = rawK.split('~')
    const [wireK, value] = [kOf(rt, propK, altK), strV(rec[propK])]
    const b = { id: `wf-t-${i}-${propK}`, label, value, disabled: ro }
    const nP = kind === 'n' ? { type: 'number' as const, min: 0, step: 1 } : {}
    const onCh = kind === 'n' ? onN(wireK) : (s: S) => upd(wireK, s)
    const el = kind === 'a' ? <Ta key={propK} {...b} rows={2} onChange={onCh} /> : null
    return el ?? <Tf key={propK} {...b} {...nP} onChange={onCh} />
  })
}
function renderTasks({ p, v, em, st }: Ctx): RN {
  const [raw, ro] = [p.rawSnapshot, p.readOnly === true]
  const setE = (n?: N) => ((st.exp = n), st.rr())
  const pT = (cmd: M.WorkflowTaskPatchCommand) => em(M.patchWorkflowTask(raw, cmd))
  const sum = (t: M.WorkflowTaskView): RN => {
    const uB = <StatusBadge tone="neutral" icon="info" label="Unknown task" />
    const vEl = t.variant === 'unknown' ? uB : spn(cap(t.variant), subCss)
    return <span mix={fxCss}>{[spn(t.name || t.id), vEl, cd(t.id)]}</span>
  }
  const ed = (t: M.WorkflowTaskView, i: N): RN => {
    if (t.properties.variant === 'unknown') {
      return variantEls(raw, ro, em, t, i)
    }
    const nk = kOf(rawT(raw, t), 'name', kOf(rawT(raw, t), 'taskName', 'label'))
    const upd = (changes: Rec) => pT({ op: 'update', index: i, changes })
    const nP = { id: `wf-t-${i}-n`, label: 'Task name', value: t.name, disabled: ro }
    const tP = { id: `wf-t-${i}-t`, label: 'Task type', value: t.variant, options: V_OPTS }
    const nEl = <Tf key="n" {...nP} onChange={(s) => upd({ [nk]: s })} />
    const tEl = <SelectField key="t" {...tP} disabled={ro} onChange={(s) => upd({ type: s })} />
    return [nEl, tEl, ...variantEls(raw, ro, em, t, i)]
  }
  const onAdd = () => {
    const maxN = v.tasks.reduce((m, t) => Math.max(m, Number(t.id.slice(5)) || 0), v.tasks.length)
    setE(v.tasks.length)
    pT({ op: 'insert', task: { id: `task-${maxN + 1}`, name: 'New task', type: 'action' } })
  }
  const sh = (i: N) => (st.exp === undefined || st.exp === i ? undefined : st.exp - +(st.exp > i))
  const onRemove = (i: N) => (setE(sh(i)), pT({ op: 'delete', index: i }))
  const mv = (i: N, d: -1 | 1) => (setE(i + d), pT({ op: 'move', fromIndex: i, toIndex: i + d }))
  const p1 = { id: 'workflow-tasks', rows: v.tasks, renderSummary: sum, renderEditor: ed }
  const p2 = { expandedIndex: st.exp, onExpandedChange: setE, readOnly: ro, onAdd, onRemove }
  const p3 = { addLabel: 'Add task', removeLabel: 'Remove task', emptyText: 'No tasks yet' }
  return P.renderRowList({ ...p1, ...p2, ...p3, onMove: mv })
}
function renderBranch(c: Ctx, br: 'active' | 'inactive', xs: readonly M.WorkflowTreeItem[]) {
  const [{ p, st }, idx] = [c, (br === 'active' ? 0 : 1) as 0 | 1]
  const row = (e: M.WorkflowTreeItem) => {
    const id = e.omwObjectName
    const ver = e.item.version ? spn(`v${e.item.version}`, subCss) : null
    const kids = [spn(e.name || id), cd(id, id), ver, <span mix={mlCss}>{bdg(e.state)}</span>]
    const tP = { variant: 'bare' as const, fullWidth: true, pressed: id === p.omwObjectName }
    const onT = () => p.onOpenWorkflow?.(e.item)
    const ch = <span mix={treeBtnCss}>{kids}</span>
    const tb = <ToggleButton {...tP} onToggle={onT} children={ch} />
    return dv({ key: id, mix: rowDivCss }, tb)
  }
  const body = xs.length ? box(col0Css, xs.map(row)) : noteP(`No ${br} workflows`)
  const onToggle = () => ((st.open[idx] = !st.open[idx]), st.rr())
  const s1 = { id: `wf-branch-${br}`, title: `${cap(br)} workflows`, expanded: st.open[idx] }
  const s2 = { onToggle, body, summary: [{ count: xs.length, noun: 'workflow' }] }
  const sec = P.renderInspectorSection({ ...s1, ...s2 })
  return dv({ 'data-workflow-branch': br, mix: col0Css }, sec)
}
function renderGraph({ p, v, em }: Ctx): RN {
  const [raw, ro] = [p.rawSnapshot, p.readOnly === true]
  const [al, ps] = [M.alignWorkflowGraph(raw), M.patchWorkflowGraphAlignment(raw)]
  const alignNote = ps.length ? '' : 'Tasks already match the aligned grid'
  const note = ro ? 'Switch to an editable session to align coordinates' : alignNote
  const oG = `Tasks without transitions: ${al.orphanIds.join(', ')}`
  const oB = bn('warning', 'Unlinked tasks found', oG)
  const oEl = al.orphanIds.length ? dv({ 'data-workflow-orphan-warning': '' }, oB) : null
  const nodes = al.nodes.map((n) => {
    const ob = n.isOrphan ? <StatusBadge tone="warning" icon="alert" label="Unlinked task" /> : null
    const xy = spn(`Rank ${n.rank} · (${n.x}, ${n.y})`, coordCss)
    return dv({ key: n.id, mix: gRowCss }, spn(v.tasks[n.index]?.name || n.id), cd(n.id), xy, ob)
  })
  const edges = al.edges.map((e) => cd(`${e.from} → ${e.to}`))
  const eSum = P.summaryText(['Transitions', { count: al.edges.length, noun: 'edge' }])
  const btn = btnEl('Align graph layout', () => em(ps), ro || !ps.length)
  const nBody = nodes.length ? nodes : noteP('No tasks to align')
  const nEl = dv({ 'data-workflow-graph-nodes': '', mix: col0Css }, nBody)
  const eItems = edges.length ? edges : [noteP('No transitions defined')]
  const eEl = dv({ 'data-workflow-graph-edges': '', mix: col4Css }, spn(eSum, secCss), ...eItems)
  return box(col12Css, oEl, box(fxCss, btn, note ? spn(note, subCss) : null), nEl, eEl)
}
function errNotice(btn: S, error: unknown): UI.BannerProps {
  const unk = isOutcomeUnknownError(error)
  const fb = 'Check your workflow settings and connection to JD Edwards.'
  const fg = error instanceof Error && error.message.trim() ? error.message : fb
  const guidance = unk ? 'Check JD Edwards before retrying.' : fg
  const headline = `${btn} ${unk ? 'unconfirmed' : 'failed'}`
  return { tone: unk ? 'warning' : 'danger', headline, guidance }
}
function buildReq(p: WorkflowEditorProps, v: M.WorkflowEditorView, env: S, action: Act) {
  const omw = p.omwObjectName?.trim() || undefined
  const req = { action, processName: v.processName, version: v.version, environment: env }
  const intent = GW.compileStudioWorkflowActionIntent({ ...req, omwObjectName: omw })
  const key = ['studioWorkflowAction', env, omw ?? intent.processName, intent.version, action]
  return { intent, scopeKey: JSON.stringify(key) }
}
async function runAct(handle: Handle<WorkflowEditorProps>, st: St, action: Act) {
  const [p, env] = [handle.props, envOf(handle.props)]
  const [v, client] = [M.readWorkflowEditorModel(p.rawSnapshot), p.writeClient]
  if (st.busy || !client || !guardAct(p, v, action).allowed) {
    return
  }
  const [seq, [btn, busyH, okH]] = [++st.seq, ACT_M[action]]
  const live = () => !handle.signal.aborted && seq === st.seq
  const admit = () => {
    const [c, m] = [handle.props, M.readWorkflowEditorModel(handle.props.rawSnapshot)]
    return live() && c.writeClient === client && guardAct(c, m, action).allowed
  }
  Object.assign(st, { busy: true, notice: { tone: 'info', headline: busyH } })
  st.rr()
  try {
    const opts = { ...buildReq(p, v, env, action), admit, transports: { studioWorkflow: client } }
    const res = await GW.runStudioDurableIntent(opts)
    assert(res.kind === 'studioWorkflowAction', 'Expected a workflow action receipt.')
    if (live()) {
      const r = res.receipt
      const g = r.message || `${r.processName} v${r.version}`
      st.notice = { tone: 'success', headline: okH, guidance: g }
      handle.props.onWorkflowActionConfirmed?.(r)
    }
  } catch (error) {
    st.notice = live() ? errNotice(btn, error) : st.notice
  } finally {
    if (live()) {
      Object.assign(st, { busy: false })
      st.rr()
    }
  }
}
function renderWork(ctx: Ctx): RN {
  switch (ctx.st.view) {
    case 'tasks':
      return renderTasks(ctx)
    case 'graph':
      return renderGraph(ctx)
    case 'tree': {
      const t = M.partitionWorkflowTree(ctx.p.workflowItems ?? [])
      const a = renderBranch(ctx, 'active', t.active)
      return box(col0Css, a, renderBranch(ctx, 'inactive', t.inactive))
    }
    default:
      return assertNever(ctx.st.view)
  }
}
/** 5-band Redwood Workflow Editor built on FamilySchema wire patches and R10.1 durable intents. */
export function WorkflowEditor(handle: Handle<WorkflowEditorProps>) {
  const st = mkSt(handle.props.initialView ?? 'tasks', () => requestRender(handle))
  return () => {
    const p = handle.props
    const [raw, ro, env] = [p.rawSnapshot, p.readOnly === true, envOf(p)]
    const session = JSON.stringify([env, p.omwObjectName ?? ''])
    if (session !== st.session || p.writeClient !== st.client) {
      const r1 = { session, client: p.writeClient, seq: st.seq + 1 }
      Object.assign(st, r1, { busy: false, notice: undefined })
    }
    const v = M.readWorkflowEditorModel(raw)
    if (st.exp !== undefined && st.exp >= v.tasks.length) {
      st.exp = v.tasks.length ? v.tasks.length - 1 : undefined
    }
    const ctx: Ctx = { p, v, em: (xs) => (xs.length > 0 ? p.onPatchWire(xs) : undefined), st }
    const g = Object.fromEntries(ACTS.map((a) => [a, guardAct(p, v, a)])) as GMap
    const fields = TARGETS.map((pair) => {
      const [id, label] = pair.split(':') as [M.WorkflowFieldId, S]
      const ed = v.editableFlags[id]
      const cfg = { id: `wf-${id}`, label, value: v[id], disabled: ro || !ed }
      const onCh = (s: S) => ctx.em(M.patchWorkflowField(raw, id, s))
      return <Tf key={id} {...cfg} hint={ed ? undefined : 'Kept as saved'} onChange={onCh} />
    })
    const target = P.renderEditorTargetBand({ ariaLabel: 'Workflow target', children: fields })
    const actBtn = (a: Act) => {
      const vr: UI.ButtonVariant = a === 'activate' ? 'primary' : 'secondary'
      return btnEl(ACT_M[a][0], () => void runAct(handle, st, a), st.busy || !g[a].allowed, vr, a)
    }
    const stBdg = bdg(M.normalizeWorkflowStatus(v.status || undefined, p.lifecycle))
    const m1 = { id: 'workflow-view-mode', ariaLabel: 'Workflow view', activeValue: st.view }
    const onV = (n: WorkflowEditorViewMode) => ((st.view = n), st.rr())
    const m2 = { options: MODES, trailing: box(fxCss, stBdg, ...ACTS.map(actBtn)), onChange: onV }
    const keep = (e: { path: S }) => e.path !== v.tasksKey || !Array.isArray(raw[v.tasksKey])
    const keptEntries = extractKeptAsSavedEntries('workflow', raw).filter(keep)
    const modeBar = P.renderEditorModeBar({ ...m1, ...m2 })
    const s1 = { notices: noticesOf(ctx, g), target, modeBar, work: renderWork(ctx) }
    return P.renderComponentEditorSurface({ ...s1, keptEntries })
  }
}
const g1 = { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', minWidth: 0 } as const
const col = (gap?: S) => css({ ...g1, ...(gap ? { gap } : {}) })
const [col0Css, col4Css, col12Css] = [col(), col('4px'), col('12px')]
const b1 = `1px solid ${C.border}`
const fx = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' } as const
const sub = { margin: 0, fontSize: T.xs, color: C.textSecondary } as const
const rowB = { ...fx, minHeight: D.rowHeight, padding: '4px 0' } as const
const mono = { fontFamily: font.mono, fontSize: T.xxs, color: C.textSecondary } as const
const [subCss, fxCss, rowDivCss] = [css(sub), css(fx), css({ borderBottom: b1 })]
const [mlCss, monoCss, treeBtnCss] = [css({ marginInlineStart: 'auto' }), css(mono), css(rowB)]
const gRowCss = css({ ...rowB, borderBottom: b1 })
const spanCss = css({ ...g1, gridColumn: '1/-1', gap: '8px' })
const secCss = css({ fontSize: T.sm, fontWeight: 600, color: C.text })
const coordCss = css({ ...sub, fontFamily: font.mono, fontVariantNumeric: 'tabular-nums' })
const preBox = { ...mono, margin: 0, padding: '8px', background: C.surface, border: b1 } as const
const preCss = css({ ...preBox, borderRadius: D.radiusControl, overflowX: 'auto' })
