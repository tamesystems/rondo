import { computeSourceFingerprint } from './graph-ir.ts'
import type { StudioComponentId } from './udo-catalog.ts'

// Lossless per-component codecs for JD Edwards Orchestrator Studio UDO definitions beyond
// Orchestrations: Form Request, Data Request, Rule, Custom Request, Connector, Notification/Message,
// and Logic Extension.
//
// Invariant: every codec retains its immutable `rawSnapshot` and item-level `extra` records so
// local visual edits overlay cleanly onto the original Oracle metadata without dropping any
// undocumented fields.

export interface FormRequestAction {
  readonly controlId: string
  readonly command: string
  readonly value?: string | undefined
  readonly extra: Readonly<Record<string, unknown>>
}

export interface FormRequestDoc {
  readonly kind: 'form_request'
  readonly name: string
  readonly description: string
  readonly application: string
  readonly formName: string
  readonly version: string
  readonly formMode?: string | undefined
  readonly bypassER?: boolean | undefined
  readonly returnControlIDs?: string | undefined
  readonly actions: readonly FormRequestAction[]
  readonly sourceFingerprint: string
  readonly rawSnapshot: Readonly<Record<string, unknown>>
}

export interface DataRequestFilter {
  readonly column: string
  readonly operator: string
  readonly value: string
  readonly extra: Readonly<Record<string, unknown>>
}

export interface DataRequestReturnField {
  readonly column: string
  readonly alias?: string | undefined
  readonly aggregate?: string | undefined
  readonly extra: Readonly<Record<string, unknown>>
}

export interface DataRequestDoc {
  readonly kind: 'data_request'
  readonly name: string
  readonly description: string
  readonly targetName: string
  readonly targetType: 'table' | 'view'
  readonly actionType: 'select' | 'aggregation'
  readonly maxRecords?: number | undefined
  readonly filters: readonly DataRequestFilter[]
  readonly returnFields: readonly DataRequestReturnField[]
  readonly sourceFingerprint: string
  readonly rawSnapshot: Readonly<Record<string, unknown>>
}

export interface RuleConditionSpec {
  readonly left: string
  readonly operator: string
  readonly right: string
  readonly literal?: boolean | undefined
  readonly extra: Readonly<Record<string, unknown>>
}

export interface RuleDoc {
  readonly kind: 'rule'
  readonly name: string
  readonly description: string
  readonly matchType: 'matchAll' | 'matchAny'
  readonly conditions: readonly RuleConditionSpec[]
  readonly customGroovy?: boolean | undefined
  readonly groovyScript?: string | undefined
  readonly sourceFingerprint: string
  readonly rawSnapshot: Readonly<Record<string, unknown>>
}

export interface CustomRequestDoc {
  readonly kind: 'custom_request'
  readonly name: string
  readonly description: string
  readonly scriptType: 'groovy' | 'java'
  readonly scriptBody: string
  readonly className?: string | undefined
  readonly sourceFingerprint: string
  readonly rawSnapshot: Readonly<Record<string, unknown>>
}

export interface ConnectorDoc {
  readonly kind: 'connector'
  readonly name: string
  readonly description: string
  readonly connectorType: 'rest' | 'orchestration' | 'ftp' | 'database' | 'openApi'
  readonly connectionName: string
  readonly httpMethod: string
  readonly endpointPath: string
  readonly bodyTemplate?: string | undefined
  readonly sourceFingerprint: string
  readonly rawSnapshot: Readonly<Record<string, unknown>>
}

export interface NotificationDoc {
  readonly kind: 'notification'
  readonly name: string
  readonly description: string
  readonly subject: string
  readonly body: string
  readonly shortcutApp?: string | undefined
  readonly shortcutForm?: string | undefined
  readonly shortcutVersion?: string | undefined
  readonly actionable?: boolean | undefined
  readonly sourceFingerprint: string
  readonly rawSnapshot: Readonly<Record<string, unknown>>
}

export interface LogicExtensionParam {
  readonly name: string
  readonly dataType: string
  readonly ioType: 'in' | 'out' | 'both'
  readonly extra: Readonly<Record<string, unknown>>
}

export type LogicExtensionTableOp =
  | 'fetchSingle'
  | 'select'
  | 'fetchNext'
  | 'insert'
  | 'update'
  | 'delete'

export interface LogicExtensionFieldMap {
  readonly column: string
  readonly variable: string
}

export type LogicExtensionStatement =
  | {
      readonly id: string
      readonly kind: 'assignment'
      readonly target: string
      readonly expression: string
      readonly label?: string | undefined
      readonly extra: Readonly<Record<string, unknown>>
    }
  | {
      readonly id: string
      readonly kind: 'table_io'
      readonly operation: LogicExtensionTableOp
      readonly table: string
      readonly where: readonly LogicExtensionFieldMap[]
      readonly mappings: readonly LogicExtensionFieldMap[]
      readonly label?: string | undefined
      readonly extra: Readonly<Record<string, unknown>>
    }
  | {
      readonly id: string
      readonly kind: 'if_else'
      readonly condition: string
      readonly thenStatements: readonly LogicExtensionStatement[]
      readonly elseStatements: readonly LogicExtensionStatement[]
      readonly label?: string | undefined
      readonly extra: Readonly<Record<string, unknown>>
    }
  | {
      readonly id: string
      readonly kind: 'while_loop'
      readonly condition: string
      readonly bodyStatements: readonly LogicExtensionStatement[]
      readonly label?: string | undefined
      readonly extra: Readonly<Record<string, unknown>>
    }
  | {
      readonly id: string
      readonly kind: 'business_function'
      readonly bfnName: string
      readonly functionName: string
      readonly mappings: readonly LogicExtensionFieldMap[]
      readonly label?: string | undefined
      readonly extra: Readonly<Record<string, unknown>>
    }
  | {
      readonly id: string
      readonly kind: 'array_op'
      readonly arrayName: string
      readonly action: 'append' | 'clear' | 'length'
      readonly value: string
      readonly label?: string | undefined
      readonly extra: Readonly<Record<string, unknown>>
    }
  | {
      readonly id: string
      readonly kind: 'diagnostics'
      readonly level: 'info' | 'warning' | 'error'
      readonly message: string
      readonly label?: string | undefined
      readonly extra: Readonly<Record<string, unknown>>
    }

export interface LogicExtensionDoc {
  readonly kind: 'logic_extension'
  readonly name: string
  readonly description: string
  readonly parameters: readonly LogicExtensionParam[]
  readonly statements: readonly LogicExtensionStatement[]
  readonly statementCount: number
  readonly sourceFingerprint: string
  readonly rawSnapshot: Readonly<Record<string, unknown>>
}

export type ComponentCodecDocument =
  | FormRequestDoc
  | DataRequestDoc
  | RuleDoc
  | CustomRequestDoc
  | ConnectorDoc
  | NotificationDoc
  | LogicExtensionDoc

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function cloneRecord(record: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return JSON.parse(JSON.stringify(record)) as Record<string, unknown>
}

function str(rec: Record<string, unknown>, key: string): string {
  const val = rec[key]
  return typeof val === 'string' ? val.trim() : ''
}

function optStr(rec: Record<string, unknown>, key: string): string | undefined {
  const val = str(rec, key)
  return val === '' ? undefined : val
}

function pickExtra(
  rec: Record<string, unknown>,
  known: ReadonlySet<string>,
): Readonly<Record<string, unknown>> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(rec)) {
    if (!known.has(k)) {
      out[k] = v
    }
  }
  return out
}

const FORM_ACTION_KEYS = new Set(['controlID', 'controlId', 'command', 'value'])

function parseFormRequest(meta: Record<string, unknown>, fallbackName: string): FormRequestDoc {
  const snap = cloneRecord(meta)
  const rawActions = Array.isArray(meta['formActions']) ? meta['formActions'] : []
  const actions: FormRequestAction[] = []
  for (const item of rawActions) {
    if (!isPlainRecord(item)) {
      continue
    }
    actions.push({
      controlId: str(item, 'controlID') || str(item, 'controlId'),
      command: str(item, 'command') || 'SetControlValue',
      value: optStr(item, 'value'),
      extra: pickExtra(item, FORM_ACTION_KEYS),
    })
  }
  return {
    kind: 'form_request',
    name: str(meta, 'name') || fallbackName,
    description: str(meta, 'description'),
    application: str(meta, 'application'),
    formName: str(meta, 'formName'),
    version: str(meta, 'version') || 'ZJDE0001',
    formMode: optStr(meta, 'formMode'),
    bypassER: meta['bypassER'] === true ? true : undefined,
    returnControlIDs: optStr(meta, 'returnControlIDs'),
    actions,
    sourceFingerprint: computeSourceFingerprint(snap),
    rawSnapshot: snap,
  }
}

const FILTER_KEYS = new Set(['column', 'name', 'operator', 'value'])
const RETURN_FIELD_KEYS = new Set(['column', 'name', 'alias', 'aggregate'])

function parseDataRequestFilters(raw: unknown): readonly DataRequestFilter[] {
  if (!Array.isArray(raw)) {
    return []
  }
  const filters: DataRequestFilter[] = []
  for (const item of raw) {
    if (!isPlainRecord(item)) {
      continue
    }
    filters.push({
      column: str(item, 'column') || str(item, 'name'),
      operator: str(item, 'operator') || 'EQUAL',
      value: str(item, 'value'),
      extra: pickExtra(item, FILTER_KEYS),
    })
  }
  return filters
}

function parseDataRequestReturnFields(raw: unknown): readonly DataRequestReturnField[] {
  if (!Array.isArray(raw)) {
    return []
  }
  const returnFields: DataRequestReturnField[] = []
  for (const item of raw) {
    if (!isPlainRecord(item)) {
      continue
    }
    returnFields.push({
      column: str(item, 'column') || str(item, 'name'),
      alias: optStr(item, 'alias'),
      aggregate: optStr(item, 'aggregate'),
      extra: pickExtra(item, RETURN_FIELD_KEYS),
    })
  }
  return returnFields
}

function parseDataRequest(meta: Record<string, unknown>, fallbackName: string): DataRequestDoc {
  const snap = cloneRecord(meta)
  const maxRaw = meta['maxRecords']
  return {
    kind: 'data_request',
    name: str(meta, 'name') || fallbackName,
    description: str(meta, 'description'),
    targetName: str(meta, 'targetName') || str(meta, 'tableName'),
    targetType: str(meta, 'targetType').toLowerCase() === 'view' ? 'view' : 'table',
    actionType: str(meta, 'actionType').toLowerCase() === 'aggregation' ? 'aggregation' : 'select',
    maxRecords: typeof maxRaw === 'number' && Number.isFinite(maxRaw) ? maxRaw : undefined,
    filters: parseDataRequestFilters(meta['filters']),
    returnFields: parseDataRequestReturnFields(meta['returnFields']),
    sourceFingerprint: computeSourceFingerprint(snap),
    rawSnapshot: snap,
  }
}

const CONDITION_KEYS = new Set(['left', 'operator', 'right', 'literal'])

function parseRule(meta: Record<string, unknown>, fallbackName: string): RuleDoc {
  const snap = cloneRecord(meta)
  const rawConds = Array.isArray(meta['conditions']) ? meta['conditions'] : []
  const conditions: RuleConditionSpec[] = []
  for (const item of rawConds) {
    if (!isPlainRecord(item)) {
      continue
    }
    conditions.push({
      left: str(item, 'left'),
      operator: str(item, 'operator') || '==',
      right: str(item, 'right'),
      literal: item['literal'] === true ? true : undefined,
      extra: pickExtra(item, CONDITION_KEYS),
    })
  }
  const groovyRaw = optStr(meta, 'scriptBody') ?? optStr(meta, 'groovy')
  return {
    kind: 'rule',
    name: str(meta, 'name') || fallbackName,
    description: str(meta, 'description'),
    matchType: str(meta, 'matchType') === 'matchAny' ? 'matchAny' : 'matchAll',
    conditions,
    customGroovy: meta['customGroovy'] === true ? true : undefined,
    groovyScript: groovyRaw,
    sourceFingerprint: computeSourceFingerprint(snap),
    rawSnapshot: snap,
  }
}

function parseCustomRequest(meta: Record<string, unknown>, fallbackName: string): CustomRequestDoc {
  const snap = cloneRecord(meta)
  return {
    kind: 'custom_request',
    name: str(meta, 'name') || fallbackName,
    description: str(meta, 'description'),
    scriptType: str(meta, 'scriptType').toLowerCase() === 'java' ? 'java' : 'groovy',
    scriptBody: typeof meta['scriptBody'] === 'string' ? meta['scriptBody'] : str(meta, 'groovy'),
    className: optStr(meta, 'className'),
    sourceFingerprint: computeSourceFingerprint(snap),
    rawSnapshot: snap,
  }
}

const CONNECTOR_TYPES = new Set(['rest', 'orchestration', 'ftp', 'database', 'openApi'])

function parseConnector(meta: Record<string, unknown>, fallbackName: string): ConnectorDoc {
  const snap = cloneRecord(meta)
  const rawType = str(meta, 'connectorType')
  const connectorType = CONNECTOR_TYPES.has(rawType)
    ? (rawType as ConnectorDoc['connectorType'])
    : 'rest'
  return {
    kind: 'connector',
    name: str(meta, 'name') || fallbackName,
    description: str(meta, 'description'),
    connectorType,
    connectionName: str(meta, 'connectionName'),
    httpMethod: str(meta, 'httpMethod') || 'POST',
    endpointPath: str(meta, 'endpointPath') || str(meta, 'uri'),
    bodyTemplate: typeof meta['bodyTemplate'] === 'string' ? meta['bodyTemplate'] : undefined,
    sourceFingerprint: computeSourceFingerprint(snap),
    rawSnapshot: snap,
  }
}

function parseNotification(meta: Record<string, unknown>, fallbackName: string): NotificationDoc {
  const snap = cloneRecord(meta)
  const shortcut = isPlainRecord(meta['shortcut']) ? meta['shortcut'] : {}
  return {
    kind: 'notification',
    name: str(meta, 'name') || fallbackName,
    description: str(meta, 'description'),
    subject: str(meta, 'subject'),
    body: typeof meta['body'] === 'string' ? meta['body'] : '',
    shortcutApp: optStr(shortcut, 'appId') ?? optStr(meta, 'shortcutApp'),
    shortcutForm: optStr(shortcut, 'formId') ?? optStr(meta, 'shortcutForm'),
    shortcutVersion: optStr(shortcut, 'version') ?? optStr(meta, 'shortcutVersion'),
    actionable: meta['actionable'] === true ? true : undefined,
    sourceFingerprint: computeSourceFingerprint(snap),
    rawSnapshot: snap,
  }
}

const LEX_PARAM_KEYS = new Set(['name', 'dataType', 'type', 'ioType'])

function normalizeLexIoType(raw: string): LogicExtensionParam['ioType'] {
  if (raw === 'out') {
    return 'out'
  }
  if (raw === 'both') {
    return 'both'
  }
  return 'in'
}

function pickFirstArray(
  meta: Record<string, unknown>,
  keys: readonly string[],
): readonly unknown[] {
  for (const key of keys) {
    const val = meta[key]
    if (Array.isArray(val)) {
      return val
    }
  }
  return []
}

const LEX_STMT_COMMON_KEYS = new Set(['id', 'kind', 'type', 'label'])
const LEX_TABLE_OPS = new Set<LogicExtensionTableOp>([
  'fetchSingle',
  'select',
  'fetchNext',
  'insert',
  'update',
  'delete',
])

function parseLexFieldMaps(raw: unknown): readonly LogicExtensionFieldMap[] {
  if (!Array.isArray(raw)) {
    return []
  }
  const maps: LogicExtensionFieldMap[] = []
  for (const item of raw) {
    if (!isPlainRecord(item)) {
      continue
    }
    const column = str(item, 'column') || str(item, 'field') || str(item, 'param')
    const variable = str(item, 'variable') || str(item, 'value')
    if (column !== '' || variable !== '') {
      maps.push({ column, variable })
    }
  }
  return maps
}

function normalizeLexTableOp(raw: string): LogicExtensionTableOp {
  return LEX_TABLE_OPS.has(raw as LogicExtensionTableOp)
    ? (raw as LogicExtensionTableOp)
    : 'fetchSingle'
}

function parseLexTableIoStmt(
  item: Record<string, unknown>,
  id: string,
  label: string | undefined,
): LogicExtensionStatement {
  return {
    id,
    kind: 'table_io',
    operation: normalizeLexTableOp(str(item, 'operation')),
    table: str(item, 'table') || str(item, 'targetName') || 'F0101',
    where: parseLexFieldMaps(item['where']),
    mappings: parseLexFieldMaps(item['mappings']),
    label,
    extra: pickExtra(
      item,
      new Set([...LEX_STMT_COMMON_KEYS, 'operation', 'table', 'targetName', 'where', 'mappings']),
    ),
  }
}

function parseLexIfElseStmt(
  item: Record<string, unknown>,
  id: string,
  label: string | undefined,
): LogicExtensionStatement {
  return {
    id,
    kind: 'if_else',
    condition: str(item, 'condition') || 'true',
    thenStatements: parseLexStatements(item['thenStatements'] ?? item['then'], `${id}_t`),
    elseStatements: parseLexStatements(item['elseStatements'] ?? item['else'], `${id}_e`),
    label,
    extra: pickExtra(
      item,
      new Set([
        ...LEX_STMT_COMMON_KEYS,
        'condition',
        'thenStatements',
        'then',
        'elseStatements',
        'else',
      ]),
    ),
  }
}

function parseLexWhileStmt(
  item: Record<string, unknown>,
  id: string,
  label: string | undefined,
): LogicExtensionStatement {
  return {
    id,
    kind: 'while_loop',
    condition: str(item, 'condition') || 'Counter < 5',
    bodyStatements: parseLexStatements(item['bodyStatements'] ?? item['body'], `${id}_b`),
    label,
    extra: pickExtra(
      item,
      new Set([...LEX_STMT_COMMON_KEYS, 'condition', 'bodyStatements', 'body']),
    ),
  }
}

function parseLexBsfnStmt(
  item: Record<string, unknown>,
  id: string,
  label: string | undefined,
): LogicExtensionStatement {
  return {
    id,
    kind: 'business_function',
    bfnName: str(item, 'bfnName') || 'B4200310',
    functionName: str(item, 'functionName') || 'F4211FSBeginDoc',
    mappings: parseLexFieldMaps(item['mappings']),
    label,
    extra: pickExtra(
      item,
      new Set([...LEX_STMT_COMMON_KEYS, 'bfnName', 'functionName', 'mappings']),
    ),
  }
}

function parseLexArrayStmt(
  item: Record<string, unknown>,
  id: string,
  label: string | undefined,
): LogicExtensionStatement {
  const rawAct = str(item, 'action').toLowerCase()
  const action = rawAct === 'clear' || rawAct === 'length' ? rawAct : 'append'
  return {
    id,
    kind: 'array_op',
    arrayName: str(item, 'arrayName') || 'Items',
    action,
    value: str(item, 'value'),
    label,
    extra: pickExtra(item, new Set([...LEX_STMT_COMMON_KEYS, 'arrayName', 'action', 'value'])),
  }
}

function parseLexDiagStmt(
  item: Record<string, unknown>,
  id: string,
  label: string | undefined,
): LogicExtensionStatement {
  const rawLvl = str(item, 'level').toLowerCase()
  const level = rawLvl === 'error' || rawLvl === 'warning' ? rawLvl : 'info'
  return {
    id,
    kind: 'diagnostics',
    level,
    message: str(item, 'message'),
    label,
    extra: pickExtra(item, new Set([...LEX_STMT_COMMON_KEYS, 'level', 'message'])),
  }
}

type LexStmtParser = (
  item: Record<string, unknown>,
  id: string,
  label: string | undefined,
) => LogicExtensionStatement

function parseLexAssignStmt(
  item: Record<string, unknown>,
  id: string,
  label: string | undefined,
): LogicExtensionStatement {
  return {
    id,
    kind: 'assignment',
    target: str(item, 'target') || 'Result',
    expression: str(item, 'expression') || '0',
    label,
    extra: pickExtra(item, new Set([...LEX_STMT_COMMON_KEYS, 'target', 'expression'])),
  }
}

const LEX_STMT_PARSERS: Record<string, LexStmtParser> = {
  table_io: parseLexTableIoStmt,
  tableio: parseLexTableIoStmt,
  if_else: parseLexIfElseStmt,
  if: parseLexIfElseStmt,
  while_loop: parseLexWhileStmt,
  while: parseLexWhileStmt,
  business_function: parseLexBsfnStmt,
  bsfn: parseLexBsfnStmt,
  array_op: parseLexArrayStmt,
  array: parseLexArrayStmt,
  diagnostics: parseLexDiagStmt,
  diagnostic: parseLexDiagStmt,
}

function parseLexStatement(
  item: Record<string, unknown>,
  fallbackId: string,
): LogicExtensionStatement {
  const id = str(item, 'id') || fallbackId
  const rawKind = (str(item, 'kind') || str(item, 'type')).toLowerCase()
  const label = optStr(item, 'label')
  const parser = LEX_STMT_PARSERS[rawKind] ?? parseLexAssignStmt
  return parser(item, id, label)
}

function parseLexStatements(raw: unknown, prefix: string): readonly LogicExtensionStatement[] {
  if (!Array.isArray(raw)) {
    return []
  }
  const out: LogicExtensionStatement[] = []
  for (let i = 0; i < raw.length; i += 1) {
    const item: unknown = raw[i]
    if (isPlainRecord(item)) {
      out.push(parseLexStatement(item, `${prefix}_${i + 1}`))
    }
  }
  return out
}

export function countLogicExtensionStatements(
  statements: readonly LogicExtensionStatement[],
): number {
  let count = 0
  for (const stmt of statements) {
    count += 1
    if (stmt.kind === 'if_else') {
      count += countLogicExtensionStatements(stmt.thenStatements)
      count += countLogicExtensionStatements(stmt.elseStatements)
    } else if (stmt.kind === 'while_loop') {
      count += countLogicExtensionStatements(stmt.bodyStatements)
    }
  }
  return count
}

function serializeLexStatement(stmt: LogicExtensionStatement): Record<string, unknown> {
  const base: Record<string, unknown> = {
    ...stmt.extra,
    id: stmt.id,
    kind: stmt.kind,
    ...(stmt.label !== undefined ? { label: stmt.label } : {}),
  }
  switch (stmt.kind) {
    case 'assignment':
      return { ...base, target: stmt.target, expression: stmt.expression }
    case 'table_io':
      return {
        ...base,
        operation: stmt.operation,
        table: stmt.table,
        where: stmt.where.map((w) => ({ column: w.column, variable: w.variable })),
        mappings: stmt.mappings.map((m) => ({ column: m.column, variable: m.variable })),
      }
    case 'if_else':
      return {
        ...base,
        condition: stmt.condition,
        thenStatements: stmt.thenStatements.map(serializeLexStatement),
        elseStatements: stmt.elseStatements.map(serializeLexStatement),
      }
    case 'while_loop':
      return {
        ...base,
        condition: stmt.condition,
        bodyStatements: stmt.bodyStatements.map(serializeLexStatement),
      }
    case 'business_function':
      return {
        ...base,
        bfnName: stmt.bfnName,
        functionName: stmt.functionName,
        mappings: stmt.mappings.map((m) => ({ column: m.column, variable: m.variable })),
      }
    case 'array_op':
      return { ...base, arrayName: stmt.arrayName, action: stmt.action, value: stmt.value }
    case 'diagnostics':
      return { ...base, level: stmt.level, message: stmt.message }
  }
}

function parseLogicExtension(
  meta: Record<string, unknown>,
  fallbackName: string,
): LogicExtensionDoc {
  const snap = cloneRecord(meta)
  const rawParams = pickFirstArray(meta, ['parameters', 'inputTypes'])
  const parameters: LogicExtensionParam[] = []
  for (const item of rawParams) {
    if (!isPlainRecord(item)) {
      continue
    }
    parameters.push({
      name: str(item, 'name'),
      dataType: str(item, 'dataType') || str(item, 'type') || 'String',
      ioType: normalizeLexIoType(str(item, 'ioType').toLowerCase()),
      extra: pickExtra(item, LEX_PARAM_KEYS),
    })
  }
  const statements = parseLexStatements(meta['statements'], 'lex')
  return {
    kind: 'logic_extension',
    name: str(meta, 'name') || fallbackName,
    description: str(meta, 'description'),
    parameters,
    statements,
    statementCount: countLogicExtensionStatements(statements),
    sourceFingerprint: computeSourceFingerprint(snap),
    rawSnapshot: snap,
  }
}

type ComponentParser = (
  metaData: Record<string, unknown>,
  fallbackName: string,
) => ComponentCodecDocument

const COMPONENT_PARSERS: Readonly<Partial<Record<StudioComponentId, ComponentParser>>> = {
  form_request: parseFormRequest,
  data_request: parseDataRequest,
  rule: parseRule,
  custom_request: parseCustomRequest,
  connector: parseConnector,
  notification: parseNotification,
  message: parseNotification,
  logic_extension: parseLogicExtension,
}

/** Parses Studio component metadata for any supported non-orchestration component family. */
export function parseComponentDocument(
  componentId: StudioComponentId,
  metaData: Record<string, unknown>,
  fallbackName: string,
): ComponentCodecDocument | undefined {
  const parser = COMPONENT_PARSERS[componentId]
  return parser ? parser(metaData, fallbackName) : undefined
}

function serializeFormRequest(doc: FormRequestDoc): Record<string, unknown> {
  const base = cloneRecord(doc.rawSnapshot)
  base['name'] = doc.name
  base['description'] = doc.description
  base['application'] = doc.application
  base['formName'] = doc.formName
  base['version'] = doc.version
  if (doc.formMode !== undefined) {
    base['formMode'] = doc.formMode
  }
  if (doc.bypassER !== undefined) {
    base['bypassER'] = doc.bypassER
  }
  if (doc.returnControlIDs !== undefined) {
    base['returnControlIDs'] = doc.returnControlIDs
  }
  base['formActions'] = doc.actions.map((a) => ({
    ...a.extra,
    controlID: a.controlId,
    command: a.command,
    ...(a.value !== undefined ? { value: a.value } : {}),
  }))
  return base
}

function serializeDataRequest(doc: DataRequestDoc): Record<string, unknown> {
  const base = cloneRecord(doc.rawSnapshot)
  base['name'] = doc.name
  base['description'] = doc.description
  base['targetName'] = doc.targetName
  base['targetType'] = doc.targetType
  base['actionType'] = doc.actionType
  if (doc.maxRecords !== undefined) {
    base['maxRecords'] = doc.maxRecords
  }
  base['filters'] = doc.filters.map((f) => ({
    ...f.extra,
    column: f.column,
    operator: f.operator,
    value: f.value,
  }))
  base['returnFields'] = doc.returnFields.map((r) => ({
    ...r.extra,
    column: r.column,
    ...(r.alias !== undefined ? { alias: r.alias } : {}),
    ...(r.aggregate !== undefined ? { aggregate: r.aggregate } : {}),
  }))
  return base
}

function serializeNotification(doc: NotificationDoc): Record<string, unknown> {
  const base = cloneRecord(doc.rawSnapshot)
  base['name'] = doc.name
  base['description'] = doc.description
  base['subject'] = doc.subject
  base['body'] = doc.body
  if (doc.actionable !== undefined) {
    base['actionable'] = doc.actionable
  }
  if (doc.shortcutApp || doc.shortcutForm || doc.shortcutVersion) {
    const prevShortcut = isPlainRecord(base['shortcut']) ? base['shortcut'] : {}
    base['shortcut'] = {
      ...prevShortcut,
      ...(doc.shortcutApp ? { appId: doc.shortcutApp } : {}),
      ...(doc.shortcutForm ? { formId: doc.shortcutForm } : {}),
      ...(doc.shortcutVersion ? { version: doc.shortcutVersion } : {}),
    }
  }
  return base
}

/** Losslessly serializes any edited ComponentCodecDocument back onto its immutable rawSnapshot. */
export function serializeComponentDocument(doc: ComponentCodecDocument): Record<string, unknown> {
  switch (doc.kind) {
    case 'form_request':
      return serializeFormRequest(doc)
    case 'data_request':
      return serializeDataRequest(doc)
    case 'rule': {
      const base = cloneRecord(doc.rawSnapshot)
      base['name'] = doc.name
      base['description'] = doc.description
      base['matchType'] = doc.matchType
      if (doc.customGroovy !== undefined) {
        base['customGroovy'] = doc.customGroovy
      }
      if (doc.groovyScript !== undefined) {
        base['scriptBody'] = doc.groovyScript
      }
      base['conditions'] = doc.conditions.map((c) => ({
        ...c.extra,
        left: c.left,
        operator: c.operator,
        right: c.right,
        ...(c.literal !== undefined ? { literal: c.literal } : {}),
      }))
      return base
    }
    case 'custom_request': {
      const base = cloneRecord(doc.rawSnapshot)
      base['name'] = doc.name
      base['description'] = doc.description
      base['scriptType'] = doc.scriptType
      base['scriptBody'] = doc.scriptBody
      if (doc.className !== undefined) {
        base['className'] = doc.className
      }
      return base
    }
    case 'connector': {
      const base = cloneRecord(doc.rawSnapshot)
      base['name'] = doc.name
      base['description'] = doc.description
      base['connectorType'] = doc.connectorType
      base['connectionName'] = doc.connectionName
      base['httpMethod'] = doc.httpMethod
      base['endpointPath'] = doc.endpointPath
      if (doc.bodyTemplate !== undefined) {
        base['bodyTemplate'] = doc.bodyTemplate
      }
      return base
    }
    case 'notification':
      return serializeNotification(doc)
    case 'logic_extension': {
      const base = cloneRecord(doc.rawSnapshot)
      base['name'] = doc.name
      base['description'] = doc.description
      base['parameters'] = doc.parameters.map((p) => ({
        ...p.extra,
        name: p.name,
        dataType: p.dataType,
        ioType: p.ioType,
      }))
      base['statements'] = doc.statements.map(serializeLexStatement)
      return base
    }
  }
}
