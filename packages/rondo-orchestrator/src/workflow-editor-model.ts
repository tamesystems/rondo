import { assertNever } from '@tamesystems/rondo-host'
import * as IR from './graph-ir.ts'
import { isWriteAllowedEnvironment, type StudioWritePolicy } from './studio-write-client.ts'
import type { StudioComponentId, UdoLifecycleState } from './udo-catalog.ts'
type S = string
type N = number
type B = boolean
type U = unknown
type Rec = Readonly<Record<S, U>>
type Path = readonly IR.WirePathSegment[]
type WP = readonly IR.WirePatch[]
type Opt<K extends S, V = S> = Readonly<Partial<Record<K, V>>>
export type WorkflowFieldId = 'processName' | 'version' | 'action' | 'status'
export type WorkflowActivationState = 'active' | 'inactive' | 'draft' | 'unknown'
export type WorkflowLifecycleAction = 'create' | 'activate' | 'deactivate'
type Act = WorkflowLifecycleAction
type St = WorkflowActivationState
const V_A = ['action', 'approval', 'escalation', 'information'] as const
const V_B = ['orchestration', 'batch', 'rule'] as const
export const WORKFLOW_TASK_VARIANTS = [...V_A, ...V_B] as const
export type KnownWorkflowTaskVariant = (typeof WORKFLOW_TASK_VARIANTS)[number]
type CatK = 'description' | 'productCode' | 'group' | 'status' | 'version' | 'processName'
type CatM = { lifecycle?: UdoLifecycleState; componentId?: StudioComponentId }
export type WorkflowCatalogEntry = Readonly<{ omwObjectName: S; name: S } & CatM> & Opt<CatK>
type Cat = WorkflowCatalogEntry
type TaskT = KnownWorkflowTaskVariant | (S & {})
export type WorkflowTaskSeed = Rec & Opt<'id' | 'name'> & Readonly<{ type?: TaskT }>
export type WorkflowTaskPatchCommand =
  | { readonly op: 'insert'; readonly task: WorkflowTaskSeed; readonly index?: N }
  | { readonly op: 'update'; readonly index: N; readonly changes: Rec }
  | { readonly op: 'move'; readonly fromIndex: N; readonly toIndex: N }
  | { readonly op: 'delete'; readonly index: N }
export type WorkflowAlignmentOptions = Opt<'originX' | 'originY' | 'columnGap' | 'rowGap', N>
export type WorkflowGraphEdge = Readonly<{ from: S; to: S }>
type GOpt = { lifecycle?: UdoLifecycleState; policy?: StudioWritePolicy; hasUnsavedChanges?: B }
type GReq = Record<'environment' | 'processName' | 'version', S> & { action: Act; readOnly: B }
export type WorkflowLifecycleGuardInput = Readonly<GReq & GOpt & { status: S | undefined }>
type Dec = Readonly<{ allowed: B; action: Act; normalizedStatus: St; reason?: S }>
export type WorkflowLifecycleGuardDecision = Dec
export type WorkflowTreePartition<T extends Cat = Cat> = ReturnType<typeof partitionWorkflowTree<T>>
export type WorkflowTreeItem<T extends Cat = Cat> = WorkflowTreePartition<T>['active'][number]
export type WorkflowTaskProperties = ReturnType<typeof readTaskProps>
export type WorkflowTaskView = ReturnType<typeof mkTask>
export type WorkflowEditorView = ReturnType<typeof readWorkflowEditorModel>
export type WorkflowEditableFlags = WorkflowEditorView['editableFlags']
export type WorkflowGraphAlignment = ReturnType<typeof alignWorkflowGraph>
export type WorkflowAlignedNode = WorkflowGraphAlignment['nodes'][number]
const SCHEMA = IR.getFamilySchema('workflow')
const { readWirePath: rp, schemaFieldPath: fp, buildFieldPatches: bfp, readSchemaField: rf } = IR
const KNOWN_V = new Set<S>(WORKFLOW_TASK_VARIANTS)
const F_IDS = ['processName', 'version', 'action', 'status'] as const
const mp = (s: S) => Object.fromEntries(s.split('|').map((e) => e.split(':'))) as Opt<S, St>
const ST_A = 'active:active|a:active|inactive:inactive|inactivated:inactive|deactivated:inactive'
const ST_M = mp(`${ST_A}|i:inactive|draft:draft|d:draft|in_progress:draft|in progress:draft`)
const LC_A = 'shared:active|inactive:inactive|draft:draft|personal:draft|reserved:draft'
const LC_M = mp(`${LC_A}|pendingApproval:draft|rework:draft`)
const fP = (id: S, r: Rec) => fp(SCHEMA.fields.find((f) => f.id === id) as IR.FamilyFieldSpec, r)
const eW = (p: Path) => IR.isWirePathEditable('workflow', IR.formatWirePath(p))
const isRec = (v: U): v is Rec => v !== null && typeof v === 'object' && !Array.isArray(v)
const asRec = (v: U): Rec => (isRec(v) ? v : {})
const rs = (v: U): S => (typeof v === 'string' ? v : '')
const fin = Number.isFinite
const txt = (v: U): S => (typeof v === 'string' || (typeof v === 'number' && fin(v)) ? `${v}` : '')
const pick = (t: Rec, ...ks: readonly S[]): U => ks.map((k) => t[k]).find((v) => v !== undefined)
const pickS = <const K extends S>(t: Rec, ...ks: K[]) =>
  Object.fromEntries(ks.map((k) => [k, rs(t[k])])) as Readonly<Record<K, S>>
const num = (v: U): N | undefined => {
  const n = typeof v === 'string' && !v.trim() ? Number.NaN : Number(v)
  return typeof v === 'boolean' || v === null || !fin(n) ? undefined : n
}
const at = (r: Rec, p: Path): U => rp(r, p).value
const arr = (v: U): readonly U[] => (Array.isArray(v) ? (v as readonly U[]) : [])
const setP = (path: Path, value: U): IR.WirePatch => ({ op: 'set', path, value })
const clrP = (r: Rec, p: Path): WP => (rp(r, p).present ? [{ op: 'clear', path: p }] : [])
const lowS = (s: S) => s.trim().toLowerCase()
const tasksKeyOf = (r: Rec): 'tasks' | 'workflowTasks' => {
  const wf = Array.isArray(r['workflowTasks']) || !('tasks' in r)
  return !Array.isArray(r['tasks']) && 'workflowTasks' in r && wf ? 'workflowTasks' : 'tasks'
}
export function normalizeWorkflowStatus(status: S | undefined, lifecycle?: UdoLifecycleState): St {
  const norm = (status ?? '').trim().toLowerCase()
  return norm ? (ST_M[norm] ?? 'unknown') : (LC_M[lifecycle ?? ''] ?? 'unknown')
}
type TaskV = KnownWorkflowTaskVariant | 'unknown'
function readTaskProps(variant: TaskV, rawType: S, t: Rec) {
  const [g, n] = [(a: S, b?: S) => rs(b ? pick(t, a, b) : t[a]), (a: S, b: S) => num(pick(t, a, b))]
  const [ver, msg, rV] = [txt(t['version']), g('message'), txt(t['reportVersion'])]
  const [eM, tM] = [n('escalationMinutes', 'dueMinutes'), n('timeoutMinutes', 'durationMinutes')]
  const r = g('recipient', variant === 'approval' ? 'approver' : 'escalateTo')
  const expr = g('expression', 'condition')
  switch (variant) {
    case 'action':
      return { variant, ...pickS(t, 'application', 'formName', 'recipient'), version: ver } as const
    case 'approval':
      return { variant, recipient: r, message: msg, escalationMinutes: eM } as const
    case 'escalation':
      return { variant, recipient: r, timeoutMinutes: tM, message: msg } as const
    case 'information':
      return { variant, ...pickS(t, 'recipient', 'subject', 'message') } as const
    case 'orchestration':
      return { variant, orchestrationName: g('orchestrationName'), version: ver } as const
    case 'batch':
      return { variant, ...pickS(t, 'reportName', 'jobQueue'), reportVersion: rV } as const
    case 'rule':
      return { variant, ruleName: g('ruleName'), expression: expr } as const
    case 'unknown':
      return { variant, rawType, raw: t } as const
    default:
      return assertNever(variant)
  }
}
const trId = (e: U): S =>
  typeof e === 'string' ? e : txt(pick(asRec(e), 'target', 'to', 'nextTaskId', 'taskId'))
function readTransitions(t: Rec): readonly S[] {
  const a = [...arr(t['transitions']), ...arr(t['nextTaskIds'])].map(trId)
  const b = [txt(t['nextTaskId']), txt(t['nextTask'])]
  return [...new Set([...a, ...b].map((s) => s.trim()).filter(Boolean))]
}
function readTaskPos(t: Rec): Readonly<{ x: N; y: N }> | undefined {
  const src = isRec(t['position']) ? t['position'] : t
  const [x, y] = [num(src['x']), num(src['y'])]
  return x !== undefined && y !== undefined ? { x, y } : undefined
}
function mkTask(e: Rec, index: N, rawIndex: N, p: Path) {
  const typeKey = !('type' in e) && 'taskType' in e ? 'taskType' : 'type'
  const [rawType, id] = [rs(e[typeKey]), txt(pick(e, 'id', 'taskId')).trim() || `task-${rawIndex}`]
  const n = lowS(rawType)
  const v = (KNOWN_V.has(n) ? n : 'unknown') as TaskV
  const [name, wirePath]: [S, Path] = [rs(pick(e, 'name', 'taskName', 'label')), [...p, rawIndex]]
  const h = { index, rawIndex, wirePath, id, name, variant: v, rawType, typeKey }
  const d = { properties: readTaskProps(v, rawType, e), transitions: readTransitions(e) }
  return { ...h, ...d, position: readTaskPos(e) }
}
const recs = (v: U): [Rec, N][] => arr(v).flatMap((x, i) => (isRec(x) ? [[x, i]] : []))
const readTasks = (r: Rec, p: Path) => recs(at(r, p)).map(([x, ri], i) => mkTask(x, i, ri, p))
type S4 = [S, S, S, S]
export function readWorkflowEditorModel(raw: Rec) {
  const [pP, vP, aP, sP] = F_IDS.map((k) => fP(k, raw)) as [Path, Path, Path, Path]
  const [processName, version, action, status] = F_IDS.map((k) => rs(rf(SCHEMA, raw, k))) as S4
  const [tasksKey, tasksPath] = [tasksKeyOf(raw), [tasksKeyOf(raw)] as Path]
  const editableFlags = { processName: eW(pP), version: eW(vP), action: eW(aP), status: eW(sP) }
  const a = { processName, processNamePath: pP, isAliasedProcessName: pP[0] === 'workflowName' }
  const b = { version, versionPath: vP, action, actionPath: aP, status, statusPath: sP }
  const c = { normalizedStatus: normalizeWorkflowStatus(status), tasksKey, tasksPath }
  return { ...a, ...b, ...c, tasks: readTasks(raw, tasksPath), editableFlags }
}
const setF = (r: Rec, id: WorkflowFieldId, v: S): WP =>
  v === '' && !rp(r, fP(id, r)).present ? [] : bfp(SCHEMA, r, id, v)
export function patchWorkflowField(raw: Rec, field: WorkflowFieldId, value: S | undefined): WP {
  switch (field) {
    case 'processName':
    case 'version':
    case 'action':
    case 'status':
      if (!eW(fP(field, raw))) {
        return []
      }
      return value === undefined ? clrP(raw, fP(field, raw)) : setF(raw, field, value)
    default:
      return assertNever(field)
  }
}
const cmpS = (a: S, b: S) => (a < b ? -1 : Number(a > b))
export function partitionWorkflowTree<T extends Cat>(items: readonly T[]) {
  const wfs = items.filter((it) => it.componentId === undefined || it.componentId === 'workflow')
  const byName = new Map<S, Set<S>>()
  const add = (k: S, o: S) => byName.set(k, (byName.get(k) ?? new Set<S>()).add(o))
  wfs.forEach((it) => add(lowS(it.name), it.omwObjectName))
  const mk = (item: T) => {
    const state = normalizeWorkflowStatus(item.status, item.lifecycle)
    const branch: 'active' | 'inactive' = state === 'active' ? 'active' : 'inactive'
    const { omwObjectName, name } = item
    const hasDuplicateName = (byName.get(lowS(name))?.size ?? 0) > 1
    return { item, omwObjectName, name, branch, state, hasDuplicateName }
  }
  const byO = (a: ReturnType<typeof mk>, b: ReturnType<typeof mk>) =>
    cmpS(a.name.toLowerCase(), b.name.toLowerCase()) || cmpS(a.omwObjectName, b.omwObjectName)
  const all = wfs.map(mk).sort(byO)
  const byB = (b: 'active' | 'inactive') => all.filter((e) => e.branch === b)
  return { active: byB('active'), inactive: byB('inactive'), total: all.length }
}
type TView = WorkflowTaskView
function insTask(raw: Rec, path: Path, ts: readonly TView[], task: WorkflowTaskSeed, pos?: N): WP {
  const [xs, n] = [at(raw, path), arr(at(raw, path)).length]
  const ok = !rp(raw, path).present || Array.isArray(xs)
  const index =
    pos === undefined || !Number.isInteger(pos) || pos >= ts.length
      ? n
      : (ts[Math.max(0, pos)]?.rawIndex ?? n)
  return ok ? [{ op: 'insert', path, index, value: task }] : []
}
const setU = (r: Rec, p: Path, v: U): WP =>
  !rp(r, p).present || IR.diffWireTrees(at(r, p), v).length > 0 ? [setP(p, v)] : []
function updTask(raw: Rec, task: TView, changes: Rec): WP {
  const rawT = asRec(at(raw, task.wirePath))
  return Object.entries(changes).flatMap<IR.WirePatch>(([k, v]) => {
    const tk = k === 'type' && task.typeKey !== 'type' && !('type' in rawT) ? task.typeKey : k
    const p: Path = [...task.wirePath, tk]
    return v === undefined ? clrP(raw, p) : setU(raw, p, v)
  })
}
const delT = (p: Path, t?: TView): WP => (t ? [{ op: 'delete', path: p, index: t.rawIndex }] : [])
const mvT = (p: Path, a?: TView, b?: TView): WP =>
  a && b && a.index !== b.index
    ? [{ op: 'move', path: p, fromIndex: a.rawIndex, toIndex: b.rawIndex }]
    : []
export function patchWorkflowTask(raw: Rec, cmd: WorkflowTaskPatchCommand): WP {
  const path: Path = [tasksKeyOf(raw)]
  const tasks = readTasks(raw, path)
  switch (cmd.op) {
    case 'insert':
      return insTask(raw, path, tasks, cmd.task, cmd.index)
    case 'update':
      return tasks[cmd.index] ? updTask(raw, tasks[cmd.index] as TView, cmd.changes) : []
    case 'move':
      return mvT(path, tasks[cmd.fromIndex], tasks[cmd.toIndex])
    case 'delete':
      return delT(path, tasks[cmd.index])
    default:
      return assertNever(cmd)
  }
}
function buildTopology(tasks: readonly TView[]) {
  const [ids, adj] = [new Set(tasks.map((t) => t.id)), new Map<S, S[]>()]
  const [inDeg, edges] = [new Map<S, N>(tasks.map((t) => [t.id, 0])), [] as WorkflowGraphEdge[]]
  const [seen, conn] = [new Set<S>(), new Set<S>()]
  for (const t of tasks) {
    for (const to of t.transitions.filter((x) => ids.has(x) && !seen.has(`${t.id}\u0000${x}`))) {
      seen.add(`${t.id}\u0000${to}`)
      edges.push({ from: t.id, to })
      if (to !== t.id) {
        conn.add(t.id).add(to)
        inDeg.set(to, (inDeg.get(to) ?? 0) + 1)
        adj.set(t.id, [...(adj.get(t.id) ?? []), to])
      }
    }
  }
  return { edges, adj, inDeg, conn }
}
type MapOf<V> = ReadonlyMap<S, V>
function computeRanks(linked: readonly TView[], adj: MapOf<readonly S[]>, inDeg: MapOf<N>) {
  const ranks = new Map<S, N>()
  const bfs = (starts: readonly S[]): void => {
    const q = [...starts]
    starts.forEach((s) => ranks.set(s, 0))
    for (const cur of q) {
      for (const nxt of (adj.get(cur) ?? []).filter((x) => !ranks.has(x))) {
        ranks.set(nxt, (ranks.get(cur) ?? 0) + 1)
        q.push(nxt)
      }
    }
  }
  bfs(linked.filter((t) => !inDeg.get(t.id)).map((t) => t.id))
  linked.filter((t) => !ranks.has(t.id)).forEach((t) => bfs([t.id]))
  return ranks
}
type AlignIn = Rec | readonly TView[]
type AlignO = WorkflowAlignmentOptions
const tasksOf = (i: AlignIn) =>
  Array.isArray(i) ? (i as readonly TView[]) : readTasks(i as Rec, [tasksKeyOf(i as Rec)])
export function alignWorkflowGraph(input: AlignIn, opts: AlignO = {}) {
  const tasks = tasksOf(input)
  const [ox, oy] = [opts.originX ?? 80, opts.originY ?? 80]
  const [cg, rg] = [opts.columnGap ?? 240, opts.rowGap ?? 140]
  const { edges, adj, inDeg, conn } = buildTopology(tasks)
  const orphans = tasks.length > 1 ? tasks.filter((t) => !conn.has(t.id)) : []
  const linked = tasks.length > 1 ? tasks.filter((t) => conn.has(t.id)) : tasks
  const [ranks, rows] = [computeRanks(linked, adj, inDeg), new Map<N, N>()]
  const coords = new Map<S, Readonly<{ rank: N; x: N; y: N; isOrphan: B }>>()
  const put = (id: S, rank: N, x: N, y: N, isOrphan: B) => coords.set(id, { rank, x, y, isOrphan })
  let maxR = 0
  for (const t of linked) {
    const rank = ranks.get(t.id) ?? 0
    const row = rows.get(rank) ?? 0
    maxR = Math.max(maxR, rows.set(rank, row + 1).get(rank) ?? 0)
    put(t.id, rank, ox + rank * cg, oy + row * rg, false)
  }
  orphans.forEach((t, col) => put(t.id, 0, ox + col * cg, oy + maxR * rg, true))
  const def = { rank: 0, x: ox, y: oy, isOrphan: false }
  const nodes = tasks.map(({ id, index, rawIndex, wirePath }) => {
    return { id, index, rawIndex, wirePath, ...(coords.get(id) ?? def) }
  })
  return { nodes, edges, orphanIds: orphans.map((t) => t.id) }
}
const xyP = (b: Path, r: Rec, x: N, y: N): IR.WirePatch[] => [
  ...(r['x'] !== x ? [setP([...b, 'x'], x)] : []),
  ...(r['y'] !== y ? [setP([...b, 'y'], y)] : []),
]
export const patchWorkflowGraphAlignment = (raw: Rec, opts?: AlignO): WP =>
  alignWorkflowGraph(raw, opts).nodes.flatMap(({ wirePath: wp, x, y }) => {
    const [rawT, p] = [asRec(at(raw, wp)), [...wp, 'position'] as Path]
    const [cur, pos] = [readTaskPos(rawT), rawT['position']]
    if (cur && cur.x === x && cur.y === y) {
      return []
    }
    const fb = 'x' in rawT || 'y' in rawT ? xyP(wp, rawT, x, y) : [setP(p, { x, y })]
    return isRec(pos) ? xyP(p, pos, x, y) : fb
  })
const R = {
  ro: 'This workflow is read-only. Switch to an editable session before making changes.',
  blank: 'Confirm a development or sandbox environment before changing workflows.',
  env: 'Workflow changes are blocked in this environment. Switch to a development or sandbox environment.',
  act: 'This workflow is already active. Deactivate it before activating again.',
  inact: 'This workflow is already inactive. Activate it before deactivating.',
  uAct: 'Check the workflow status in JD Edwards before activating it.',
  uDeact: 'Check the workflow status in JD Edwards before deactivating it.',
} as const
function actionErr(action: Act, st: St): S | undefined {
  switch (action) {
    case 'create':
      return undefined
    case 'activate':
      return ({ active: R.act, unknown: R.uAct } as Opt<St>)[st]
    case 'deactivate':
      return ({ inactive: R.inact, draft: R.inact, unknown: R.uDeact } as Opt<St>)[st]
    default:
      return assertNever(action)
  }
}
export function evaluateWorkflowLifecycleGuard(input: WorkflowLifecycleGuardInput): Dec {
  const normalizedStatus = normalizeWorkflowStatus(input.status, input.lifecycle)
  const base = { action: input.action, normalizedStatus }
  const checks: readonly (readonly [B, S])[] = [
    [input.readOnly, R.ro],
    [
      input.hasUnsavedChanges === true,
      'Save or discard your draft changes before running workflow actions.',
    ],
    [!input.environment.trim(), R.blank],
    [!isWriteAllowedEnvironment(input.environment, input.policy), R.env],
    [!input.processName.trim(), 'Enter a workflow process name before continuing.'],
    [!input.version.trim(), 'Enter a workflow version before continuing.'],
  ]
  const reason = checks.find(([b]) => b)?.[1] ?? actionErr(base.action, base.normalizedStatus)
  return reason ? { allowed: false, ...base, reason } : { allowed: true, ...base }
}
