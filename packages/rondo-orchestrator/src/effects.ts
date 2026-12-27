import type { StudioComponentId, StudioUdoType } from './udo-catalog.ts'

type Direct = 'read-jde' | 'write-jde' | 'external-io' | 'notification'
export type EffectKind = Direct | 'unverified' | 'dependency-edge'
type Branch = 'rule-true' | 'rule-false' | 'while-loop' | 'step'
type Call = 'exception-process' | 'nested-orchestration' | 'lex-call'
export type EffectEdgeReason = Branch | Call
export type EffectTouchpointKind =
  | 'table'
  | 'application'
  | 'view'
  | 'report'
  | 'connector'
  | 'bsfn'
export type EffectTouchpointTarget = Readonly<{ objectId: string; kind: EffectTouchpointKind }>
export interface EffectDependencyEdge {
  readonly udoType: StudioUdoType
  readonly omwObjectName: string
  readonly componentId?: StudioComponentId | undefined
  readonly reason: EffectEdgeReason
  readonly requiresResolution: boolean
}
export interface Effect {
  readonly kind: EffectKind
  readonly label: string
  readonly detail: string
  readonly target?: EffectTouchpointTarget | undefined
  readonly edge?: EffectDependencyEdge | undefined
}
type Target = EffectTouchpointTarget
type Access = 'read' | 'write' | 'external'
export interface EffectTouchpoint extends EffectTouchpointTarget {
  readonly access: Access
  readonly sources: readonly string[]
}
type Level = 'read-only' | 'mutates-jde' | 'external-io' | 'unknown-unverified'
export type ExecutionRiskAssessment = Readonly<ReturnType<typeof foldEffects>>
export function deploymentScopeKey(origin: string, env: string, type: StudioUdoType, id: string) {
  return JSON.stringify([origin, env, type, id])
}
type Row = Readonly<Record<string, unknown>>
const read = 'read-jde',
  write = 'write-jde',
  external = 'external-io',
  unknown = 'unverified'
const record = (x: unknown): x is Row =>
  x !== null &&
  typeof x === 'object' &&
  [Object.prototype, null].some((p) => Object.getPrototypeOf(x) === p)
const str = (x: unknown) => (typeof x === 'string' ? x.trim() : '')
const token = (x: unknown) =>
  str(x)
    .toLowerCase()
    .replaceAll(/[\s_-]/g, '')
const words = (s: string) => s.split(' ')
const fields = (r: Row, s: string) => words(s).filter((k) => k in r)
const target = (kind: EffectTouchpointKind, objectId: string) =>
  objectId ? { kind, objectId } : undefined
function effect(kind: EffectKind, label: string, detail: string, t?: Target): Effect {
  return { kind, label, detail, target: t }
}
const BSFN_ID = /^B\d{2}[A-Z\d]{2,7}$/
const bsfnNames = words('bfnName objectName bfnTemplate templateName functionName')
function bsfnTarget(...rows: readonly Row[]) {
  const ids = bsfnNames.flatMap((k) => rows.map((r) => str(r[k])))
  return target('bsfn', ids.find((id) => BSFN_ID.test(id)) ?? '')
}
function bsfnCall(r: Row, label: string): Effect[] {
  const t = bsfnTarget(r)
  return t ? [effect(write, label, t.objectId, t)] : []
}
function each(raw: unknown, label: string, visit: (r: Row) => Effect[]): Effect[] {
  const bad = effect(unknown, label, 'Invalid step or statement')
  return Array.isArray(raw)
    ? Array.from(raw, (r: unknown) => (record(r) ? visit(r) : [bad])).flat()
    : [bad]
}
// Each row lists wire names, UDO type, component and (if known without resolution) effect.
type Spec = readonly [string, StudioUdoType, StudioComponentId?, Direct?]
const steps: readonly Spec[] = [
  ['servicerequest', 'SREQ'],
  ['datarequest', 'SREQ', 'data_request', read],
  ['formrequest', 'SREQ', 'form_request', write],
  ['report', 'SREQ', 'report', write],
  ['connector', 'SREQ', 'connector', external],
  ['message', 'SREQ', 'message', external],
  ['custom customrequest', 'SREQ', 'custom_request', external],
  ['notification', 'NTF', 'notification', 'notification'],
  ['rule', 'RULE', 'rule', read],
  ['crossreference xref', 'XREF', 'cross_reference', read],
  ['whitelist wlst', 'WLST', 'whitelist', read],
  ['watchlist watchlists watchlistrequest', 'SREQ', 'watchlist_request', read],
  ['orchestration', 'ORCH', 'orchestration'],
  ['logicextension lex', 'LEX', 'logic_extension'],
  ['attachment attachments', 'SREQ', 'attachment_request'],
]
const lookup = (key: string) => steps.find(([names]) => words(names).includes(key))
type Reason = EffectEdgeReason
function reference(spec: Spec | undefined, id: unknown, reason: Reason, label: string): Effect[] {
  if (!spec) {
    return [effect(unknown, label, 'Unknown UDO type')]
  }
  const [, udoType, componentId, kind] = spec
  const omwObjectName = str(id)
  const requiresResolution = !kind || reason === 'exception-process'
  if (!omwObjectName) {
    return requiresResolution ? [effect(unknown, label, 'Missing UDO reference')] : []
  }
  const edge = { udoType, omwObjectName, componentId, reason, requiresResolution }
  return [{ kind: 'dependency-edge', label, detail: omwObjectName, edge }]
}
function isAbsentExceptionHandler(r: Row, key: string): boolean {
  const rawType = str(r.exceptionProcessType).toUpperCase()
  const v = r[key]
  const id = record(v) ? str(v.omwObjectName ?? v.name) : str(v)
  return rawType === 'NONE' && id === ''
}

function handlers(r: Row, label: string) {
  return fields(r, 'exceptionProcess errorHandler').flatMap((k) => {
    if (isAbsentExceptionHandler(r, k)) {
      return []
    }
    const rawType = str(r.exceptionProcessType).toUpperCase()
    const type = rawType === '' || rawType === 'NONE' ? 'ORCH' : rawType
    const spec = steps.find(([, code]) => code === type)
    const v = r[k]
    const id = record(v) ? (v.omwObjectName ?? v.name) : v
    return reference(spec, id, 'exception-process', label)
  })
}
function step(r: Row, reason: EffectEdgeReason, parent: string): Effect[] {
  const label = str(r.name) || parent
  const type = token(r.type)
  const key = type === 'servicerequest' ? token(r.subType) || type : type
  const spec = lookup(key)
  const why = reason === 'step' && key === 'orchestration' ? 'nested-orchestration' : reason
  const id = r.omwObjectName ?? r.udoName
  const out = key === 'pause' ? [effect(read, label, key)] : reference(spec, id, why, label)
  if (spec?.[3]) {
    out.push(direct(key, r, label, spec[3]))
  }
  return out.concat(
    bsfnCall(r, label),
    handlers(r, label),
    branches.flatMap(([k, b]) =>
      k in r && typeof r[k] !== 'boolean' ? each(r[k], label, (s) => step(s, b, label)) : [],
    ),
  )
}
const branches = [
  ['trueActions', 'rule-true'],
  ['falseActions', 'rule-false'],
  ['whileLoop', 'while-loop'],
  ['whileActions', 'while-loop'],
] as const

const READ_ONLY_LEX_TABLE_OPS = words(
  'FETCHSINGLE SELECT OPEN FETCHNEXT CLOSE GET READ COUNT EXISTS',
)
const WRITE_LEX_TABLE_OPS = words('INSERT UPDATE DELETE UPSERT UPDATEALL DELETEALL')
const lexKinds: readonly [EffectKind, readonly string[]][] = [
  [write, words('bsfn businessfunction formrequest report ube workflow')],
  [external, words('connector custom rest')],
  ['notification', words('notification message')],
  [read, words('assignment assign ifelse if while loop for foreach switch case')],
  [read, words('array string math date datastructure variable return comment break continue noop')],
]
function tableIo(r: Row, p: Row, label: string) {
  const op = str(r.operation ?? p.operation).toUpperCase()
  const table = target('table', str(r.table ?? p.table ?? p.targetName ?? p.name))
  const other = WRITE_LEX_TABLE_OPS.includes(op) ? write : unknown
  const kind = READ_ONLY_LEX_TABLE_OPS.includes(op) ? read : other
  return [effect(kind, label, op || 'Missing operation', table)]
}
function lexEffect(r: Row, p: Row, label: string) {
  const key = token(r.kind ?? r.type)
  if (key === 'tableio') {
    return tableIo(r, p, label)
  }
  const kind = lexKinds.find(([, keys]) => keys.includes(key))?.[0] ?? unknown
  const t = words('bsfn businessfunction').includes(key) ? bsfnTarget(r, p) : undefined
  const out: Effect[] = [effect(kind, label, key || 'Unknown statement', t)]
  const id = str(r.omwObjectName ?? p.omwObjectName)
  if (id && ['lex', 'logicextension', 'orchestration'].includes(key)) {
    out.push(...reference(lookup(key), id, 'lex-call', label))
  }
  return out
}
function statements(raw: unknown, label: string): Effect[] {
  return each(raw, label, (r) => {
    const p = 'parameters' in r ? r.parameters : {}
    if (!record(p)) {
      return [effect(unknown, label, 'Invalid statement parameters')]
    }
    const branch = (b: Row) => statements(b.statements, label)
    const keys = 'thenStatements elseStatements bodyStatements body statements'
    return lexEffect(r, p, label).concat(
      fields(r, keys).flatMap((k) => statements(r[k], label)),
      'statements' in p ? branch(p) : [],
      fields(p, 'if else').flatMap((k) => each([p[k]], label, branch)),
      fields(p, 'elseif cases').flatMap((k) => each(p[k], label, branch)),
    )
  })
}
function lex(raw: unknown, label: string) {
  let value = raw
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw) as unknown
    } catch {
      return [effect(unknown, label, 'Invalid Logic Extension JSON')]
    }
  }
  return statements(record(value) ? value.statements : undefined, label)
}

const READ_ONLY_BLOB_OPS = words('SELECT READ GET LIST FETCH DOWNLOAD')
const READ_ONLY_ATTACHMENT_ACTIONS = words(
  'LIST GET DOWNLOAD TEXT_GET GET_TEXT LIST_ATTACHMENTS GET_ATTACHMENT VIEW',
)
const READ_ONLY_DATA_SERVICE_TYPES = words('BROWSE AGGREGATION COUNT SELECT QUERY DATABROWSE')
const isBlobAttachment = (r: Row) =>
  r.blobTable === true ||
  r.isBlobTable === true ||
  fields(r, 'blobTableDetails blobCrudOp blobTableName').length > 0

function attachment(r: Row, label: string) {
  const blob = record(r.blobTableDetails) ? r.blobTableDetails : {}
  const isBlob = isBlobAttachment(r)
  const action = r.action ?? r.attachmentAction ?? r.mediaObjectAction ?? r.moAction
  const op = str(isBlob ? (blob.crudOp ?? r.blobCrudOp) : action).toUpperCase()
  const ops = isBlob ? READ_ONLY_BLOB_OPS : READ_ONLY_ATTACHMENT_ACTIONS
  const kind = ops.includes(op) ? read : write
  const table = target('table', str(blob.tableName ?? r.blobTableName))
  return effect(op ? kind : unknown, label, op || 'Missing attachment action', table)
}
function dataTarget(id: string, type: string) {
  return target(type === 'view' || id.startsWith('V') ? 'view' : 'table', id)
}
function data(r: Row, label: string, flat: boolean) {
  const id = str(r.targetName ?? r.tableName)
  const op = str(r.dataServiceType ?? r.actionType).toUpperCase()
  const implicit = flat && !fields(r, 'dataServiceType actionType').length
  const actions = 'formActions' in r ? r.formActions : []
  const query = implicit || READ_ONLY_DATA_SERVICE_TYPES.includes(op)
  const safe = query && Array.isArray(actions) && !actions.length
  const t = dataTarget(id, token(r.targetType))
  return effect(safe ? read : write, label, op || 'Data request', t)
}
function direct(key: string, r: Row, label: string, kind: EffectKind) {
  const id = str(r.omwObjectName ?? r.udoName ?? r.connectionName ?? r.name)
  const ids = new Map<string, Target | undefined>([
    ['connector', target('connector', id)],
    ['formrequest', target('application', str(r.appOID ?? r.application ?? r.formName))],
    ['report', target('report', str(r.reportName))],
  ])
  return key === 'datarequest' ? data(r, label, true) : effect(kind, label, key, ids.get(key))
}
const remote =
  'connectorRequest messageRequest customServiceRequest connection endpoint script groovy groovyScript scriptBody groovyMethod connectionName endpointPath'
const writes = 'formActions formRequests applicationStack appOID formName bsfnInputs'
const media =
  'blobTableDetails blobCrudOp blobTableName moStructure attachmentAction mediaObjectAction moAction'
function serviceKey(r: Row, key: string) {
  const declared = lookup(key)?.[3]
  if (declared === external) {
    return key
  }
  if (fields(r, remote).length || key === 'connection') {
    return 'connector'
  }
  if (fields(r, 'launchUBERequest reportName').length) {
    return 'report'
  }
  const bsfn = fields(r, 'objectName functionName').length === 2
  if (fields(r, writes).length || bsfn || key === 'workflow') {
    return 'formrequest'
  }
  const notify = fields(r, 'messageSubject messageBody').length
  return notify && declared !== write ? 'notification' : key
}
function isMedia(r: Row, key: string) {
  const types = 'attachmentrequest attachment attachments mediaobject'
  return words(types).includes(key) || fields(r, media).length > 0 || isBlobAttachment(r)
}
function fallbackService(r: Row, key: string, kind: Direct | undefined, label: string): Effect {
  const omwObjectName = str(r.orchestrationName)
  if (omwObjectName && words('schedule widget').includes(key)) {
    const edge: EffectDependencyEdge = {
      udoType: 'ORCH',
      omwObjectName,
      componentId: 'orchestration',
      reason: 'step',
      requiresResolution: true,
    }
    return { kind: 'dependency-edge', label, detail: omwObjectName, edge }
  }
  const known = words('schedule widget jetdevelopment').includes(key) || record(r.watchlistRequest)
  return direct(key, r, label, known ? read : (kind ?? unknown))
}
function service(r: Row, label: string, f?: StudioComponentId): Effect {
  const key = serviceKey(r, token(f ?? r.type))
  const kind = lookup(key)?.[3]
  if (kind && kind !== read) {
    return direct(key, record(r.launchUBERequest) ? r.launchUBERequest : r, label, kind)
  }
  if (isMedia(r, key)) {
    return attachment(r, label)
  }
  if (record(r.dataRequest)) {
    return data(r.dataRequest, label, false)
  }
  return fallbackService(r, key, kind, label)
}
const firstStr = (r: Row, keys: string) =>
  words(keys)
    .map((k) => str(r[k]))
    .find(Boolean) ?? ''

function linkedEdge(
  label: string,
  udoType: StudioUdoType,
  omwObjectName: string,
  componentId: StudioComponentId,
  reason: EffectEdgeReason,
  requiresResolution: boolean,
): Effect[] {
  if (!omwObjectName) {
    return []
  }
  const edge: EffectDependencyEdge = {
    udoType,
    omwObjectName,
    componentId,
    reason,
    requiresResolution,
  }
  return [{ kind: 'dependency-edge', label, detail: omwObjectName, edge }]
}

function workflowTaskEffects(task: Row, parentLabel: string): Effect[] {
  const taskLabel = firstStr(task, 'name taskName') || parentLabel
  const appId = firstStr(task, 'appOID application formName')
  const reportId = firstStr(task, 'reportName ubeName')
  return [
    ...linkedEdge(taskLabel, 'ORCH', str(task.orchestrationName), 'orchestration', 'step', true),
    ...(appId ? [effect(write, taskLabel, 'workflow-task', target('application', appId))] : []),
    ...(reportId ? [effect(write, taskLabel, 'workflow-task', target('report', reportId))] : []),
    ...(firstStr(task, 'messageSubject notificationName')
      ? [effect('notification', taskLabel, 'workflow-task')]
      : []),
    ...bsfnCall(task, taskLabel),
  ]
}

function familyExtraEffects(r: Row, label: string, f?: StudioComponentId): Effect[] {
  const nestedOrch =
    token(r.connectorType) === 'orchestration'
      ? firstStr(r, 'endpointOMWObjectName orchestrationName')
      : ''
  const wlRec = record(r.watchlistRequest) ? r.watchlistRequest : {}
  const watchlist =
    firstStr(r, 'watchlistUDOName watchlistName watchlist') || firstStr(wlRec, 'omwObjectName name')
  const rawTasks = r.workflowTasks ?? (f === 'workflow' ? r.tasks : undefined)
  const taskEffects = Array.isArray(rawTasks)
    ? rawTasks.flatMap((item) => (record(item) ? workflowTaskEffects(item, label) : []))
    : []
  return [
    ...linkedEdge(label, 'CONNECTIONS', str(r.connectionName), 'connection', 'step', false),
    ...linkedEdge(label, 'ORCH', nestedOrch, 'orchestration', 'nested-orchestration', true),
    ...linkedEdge(
      label,
      'SCHEDULE',
      firstStr(r, 'scheduleUDOName scheduleName'),
      'schedule',
      'step',
      false,
    ),
    ...linkedEdge(label, 'SREQ', watchlist, 'watchlist_request', 'step', false),
    ...linkedEdge(label, 'ORCH', str(r.inputOrchestration), 'orchestration', 'step', true),
    ...taskEffects,
  ]
}

/** A plain write row is the call itself. Any other row keeps its own effect beside the call. */
function services(r: Row, label: string, f?: StudioComponentId): Effect[] {
  const own = service(r, label, f)
  const call = bsfnCall(r, label)
  const extra = familyExtraEffects(r, label, f)
  if (call.length && own.kind === write && !own.target) {
    return [{ ...own, target: call[0]?.target }, ...extra]
  }
  return [own, ...call, ...extra]
}
function orchestrationRootExtras(view: Row, label: string): Effect[] {
  const extras: Effect[] = []
  const outputScript =
    str(view.outputGroovyScript) || str(view.groovyScript) || str(view.customOutputScript)
  if (outputScript !== '') {
    extras.push(effect(unknown, label, 'Opaque root output Groovy script'))
  }
  const scheduleId = str(view.scheduleUDOName) || str(view.scheduleName)
  if (scheduleId !== '') {
    extras.push({
      kind: 'dependency-edge',
      label,
      detail: scheduleId,
      edge: {
        udoType: 'SCHEDULE',
        omwObjectName: scheduleId,
        componentId: 'schedule',
        reason: 'step',
        requiresResolution: false,
      },
    })
  }
  return extras
}

function orchestration(view: Row, label: string) {
  const raw = 'orchestrationSteps' in view ? view.orchestrationSteps : view.steps
  const out = each(raw === undefined ? [] : raw, label, (r) => step(r, 'step', label))
  const extras = orchestrationRootExtras(view, label)
  const combined = handlers(view, label).concat(out, extras)
  return combined.length > 0 ? combined : [effect(read, label, 'Empty service')]
}
export function effectsOf(
  family: StudioComponentId | undefined,
  view: Row,
  label = str(view.name) || 'Service',
): readonly Effect[] {
  const out: Effect[] = []
  if (family === 'orchestration' || fields(view, 'orchestrationSteps steps').length) {
    out.push(...orchestration(view, label))
  }
  if ('lexDefinition' in view) {
    out.push(...lex(view.lexDefinition, label))
  }
  if ('statements' in view || (family === 'logic_extension' && !('lexDefinition' in view))) {
    out.push(...statements(view.statements, label))
  }
  if ('serviceRequestSteps' in view) {
    const items = each(view.serviceRequestSteps, label, (r) => services(r, label))
    return out.concat(items.length ? items : [effect(unknown, label, 'Empty service request')])
  }
  return out.length ? out : services(view, label, family)
}

const compare = (a: string, b: string) => Number(a > b) - Number(a < b)
type Options = { readonly hasCycle: boolean; readonly unresolvedRefs: readonly string[] }
function risk(kinds: ReadonlySet<EffectKind>, blocked: boolean): readonly [Level, string] {
  if (kinds.has(external)) {
    return ['external-io', 'This service can call external systems.']
  }
  if (kinds.has(write)) {
    return ['mutates-jde', 'This service can change EnterpriseOne data.']
  }
  if (kinds.has('notification')) {
    return ['external-io', 'This service sends notifications.']
  }
  if (blocked || !kinds.has(read)) {
    return ['unknown-unverified', 'Read-only access could not be verified.']
  }
  return ['read-only', 'This service only reads data.']
}
export function foldEffects(effects: readonly Effect[], options: Options) {
  const kinds = new Set(effects.map((e) => e.kind))
  const unresolvedRefs: readonly string[] = [...new Set(options.unresolvedRefs)].sort(compare)
  const hasCycle = options.hasCycle
  const hasUnresolvedDependencies = hasCycle || Boolean(unresolvedRefs.length) || kinds.has(unknown)
  const signals = effects.filter((e) => e.kind !== read && e.kind !== 'dependency-edge')
  const findings: readonly string[] = [...new Set(signals.map((e) => e.label + ' — ' + e.detail))]
  const [riskLevel, riskReason] = risk(kinds, hasUnresolvedDependencies)
  const riskProfile = riskLevel === 'unknown-unverified' ? 'mutates-jde' : riskLevel
  const requiresConfirmation = riskLevel !== 'read-only'
  const decision = { riskLevel, riskProfile, riskReason, requiresConfirmation } as const
  return { ...decision, findings, hasCycle, unresolvedRefs, hasUnresolvedDependencies } as const
}
export function extractEffectTouchpoints(effects: readonly Effect[]): readonly EffectTouchpoint[] {
  const points = new Map<string, EffectTouchpoint>()
  for (const { kind, target: t, label } of effects) {
    if (!t || [unknown, 'dependency-edge'].includes(kind)) {
      continue
    }
    const key = t.kind + ':' + t.objectId
    const old = points.get(key)
    const sources = [...new Set([...(old?.sources ?? []), label])].sort(compare)
    let access: Access = kind === read ? 'read' : 'external'
    if (old?.access === 'external') {
      access = 'external'
    }
    if (kind === write || old?.access === 'write') {
      access = 'write'
    }
    points.set(key, { ...t, access, sources })
  }
  return [...points.values()].sort(
    (a, b) => compare(a.kind, b.kind) || compare(a.objectId, b.objectId),
  )
}
