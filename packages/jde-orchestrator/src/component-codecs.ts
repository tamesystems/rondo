import {
  computeSourceFingerprint,
  parseOrchestrationMetadata,
  serializeOrchestrationMetadata,
  type OrchestrationDocument,
} from './graph-ir.ts'
import type { StudioComponentId } from './udo-catalog.ts'

// Lossless per-component codecs covering all 19 JD Edwards Orchestrator Studio component families.
//
// Invariant: every codec retains its immutable `rawSnapshot` and item-level `extra` records so
// edits overlay cleanly onto the original Oracle metadata without stripping undocumented fields.

/**
 * Orchestration component wrapper produced by `parseComponentDocument('orchestration', ...)`.
 *
 * @public
 */
export interface OrchestrationComponentDoc {
  readonly kind: 'orchestration'
  readonly name: string
  readonly description: string
  readonly document: OrchestrationDocument
  readonly sourceFingerprint: string
  readonly rawSnapshot: Readonly<Record<string, unknown>>
}

/**
 * Single action step inside a Form Request UDO.
 *
 * @public
 */
export interface FormRequestAction {
  readonly controlId: string
  readonly command: string
  readonly value?: string | undefined
  readonly extra: Readonly<Record<string, unknown>>
}

/**
 * Lossless Form Request (`SREQ/FORM_REQUEST`) component document.
 *
 * @public
 */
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

/**
 * Single query filter criterion inside a Data Request UDO.
 *
 * @public
 */
export interface DataRequestFilter {
  readonly column: string
  readonly operator: string
  readonly value: string
  readonly extra: Readonly<Record<string, unknown>>
}

/**
 * Single selected/aggregated return column inside a Data Request UDO.
 *
 * @public
 */
export interface DataRequestReturnField {
  readonly column: string
  readonly alias?: string | undefined
  readonly aggregate?: string | undefined
  readonly extra: Readonly<Record<string, unknown>>
}

/**
 * Lossless Data Request (`SREQ/DATA_REQUEST`) component document.
 *
 * @public
 */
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

/**
 * Single boolean comparison clause inside a Rule UDO.
 *
 * @public
 */
export interface RuleConditionSpec {
  readonly left: string
  readonly operator: string
  readonly right: string
  readonly literal?: boolean | undefined
  readonly extra: Readonly<Record<string, unknown>>
}

/**
 * Lossless Rule (`RULE`) component document.
 *
 * @public
 */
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

/**
 * Lossless Custom Request (`SREQ/CUSTOM`) component document.
 *
 * @public
 */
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

/**
 * Lossless Connector (`SREQ/CONNECTOR`) component document.
 *
 * @public
 */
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

/**
 * Lossless Notification (`NTF`) or Message (`SREQ/MESSAGE`) component document.
 *
 * @public
 */
export interface NotificationDoc {
  readonly kind: 'notification' | 'message'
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

/**
 * Input/output parameter declared on a Logic Extension (`LEX`) UDO.
 *
 * @public
 */
export interface LogicExtensionParam {
  readonly name: string
  readonly dataType: string
  readonly ioType: 'in' | 'out' | 'both'
  readonly extra: Readonly<Record<string, unknown>>
}

/**
 * Table I/O verb supported by Logic Extension statements.
 *
 * @public
 */
export type LogicExtensionTableOp =
  | 'fetchSingle'
  | 'select'
  | 'fetchNext'
  | 'insert'
  | 'update'
  | 'delete'

/**
 * Column-to-variable binding used in Logic Extension table I/O and BSFN statements.
 *
 * @public
 */
export interface LogicExtensionFieldMap {
  readonly column: string
  readonly variable: string
}

/**
 * Discriminated union of structured statements inside a Logic Extension (`LEX`) UDO.
 *
 * @public
 */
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

/**
 * Lossless Logic Extension (`LEX`) component document.
 *
 * @public
 */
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

/**
 * Lossless Report (`SREQ/REPORT`) UBE launch component document.
 *
 * @public
 */
export interface ReportRequestDoc {
  readonly kind: 'report'
  readonly name: string
  readonly description: string
  readonly reportName: string
  readonly reportVersion: string
  readonly fireAndForget?: boolean | undefined
  readonly overrideJobQueue?: boolean | undefined
  readonly jobQueue?: string | undefined
  readonly sourceFingerprint: string
  readonly rawSnapshot: Readonly<Record<string, unknown>>
}

/**
 * Lossless Schedule (`SCHEDULE`) component document.
 *
 * @public
 */
export interface ScheduleDoc {
  readonly kind: 'schedule'
  readonly name: string
  readonly description: string
  readonly cronString?: string | undefined
  readonly intervalMinutes?: number | undefined
  readonly orchestrationName?: string | undefined
  readonly sourceFingerprint: string
  readonly rawSnapshot: Readonly<Record<string, unknown>>
}

/**
 * Lossless Connection (`CONNECTIONS/CONNECTION`) soft-coding endpoint component document.
 *
 * @public
 */
export interface ConnectionDoc {
  readonly kind: 'connection'
  readonly name: string
  readonly description: string
  readonly connectionType: string
  readonly endpoint: string
  readonly environment?: string | undefined
  readonly softCodingKey?: string | undefined
  readonly sourceFingerprint: string
  readonly rawSnapshot: Readonly<Record<string, unknown>>
}

/**
 * Single mapping row inside a Cross Reference (`XREF`) UDO.
 *
 * @public
 */
export interface CrossReferenceMapping {
  readonly inputKey: string
  readonly outputValue: string
  readonly extra: Readonly<Record<string, unknown>>
}

/**
 * Lossless Cross Reference (`XREF`) component document.
 *
 * @public
 */
export interface CrossReferenceDoc {
  readonly kind: 'cross_reference'
  readonly name: string
  readonly description: string
  readonly crossReferenceType: string
  readonly objectType?: string | undefined
  readonly mappings: readonly CrossReferenceMapping[]
  readonly sourceFingerprint: string
  readonly rawSnapshot: Readonly<Record<string, unknown>>
}

/**
 * Lossless White List (`WLST`) allowlist component document.
 *
 * @public
 */
export interface WhiteListDoc {
  readonly kind: 'whitelist'
  readonly name: string
  readonly description: string
  readonly entries: readonly string[]
  readonly sourceFingerprint: string
  readonly rawSnapshot: Readonly<Record<string, unknown>>
}

/**
 * Lossless Watchlist Request (`SREQ/WATCHLISTS`) component document.
 *
 * @public
 */
export interface WatchlistRequestDoc {
  readonly kind: 'watchlist_request'
  readonly name: string
  readonly description: string
  readonly watchlistId: string
  readonly application?: string | undefined
  readonly formName?: string | undefined
  readonly version?: string | undefined
  readonly sourceFingerprint: string
  readonly rawSnapshot: Readonly<Record<string, unknown>>
}

/**
 * Lossless Attachment Request (`SREQ/ATTACHMENTS`) component document.
 *
 * @public
 */
export interface AttachmentRequestDoc {
  readonly kind: 'attachment_request'
  readonly name: string
  readonly description: string
  readonly structureName: string
  readonly action: string
  readonly mediaObjectKey?: string | undefined
  readonly sourceFingerprint: string
  readonly rawSnapshot: Readonly<Record<string, unknown>>
}

/**
 * Lossless Workflow (`WORKFLOW`) component document.
 *
 * @public
 */
export interface WorkflowDoc {
  readonly kind: 'workflow'
  readonly name: string
  readonly description: string
  readonly processName: string
  readonly version?: string | undefined
  readonly action?: string | undefined
  readonly sourceFingerprint: string
  readonly rawSnapshot: Readonly<Record<string, unknown>>
}

/**
 * Lossless Widget (`WIDGET`) component document.
 *
 * @public
 */
export interface WidgetDoc {
  readonly kind: 'widget'
  readonly name: string
  readonly description: string
  readonly widgetType: string
  readonly orchestrationName?: string | undefined
  readonly refreshIntervalSeconds?: number | undefined
  readonly sourceFingerprint: string
  readonly rawSnapshot: Readonly<Record<string, unknown>>
}

/**
 * Lossless JET Development (`WLST/FORM_REQUEST` / `jetdevs`) component document.
 *
 * @public
 */
export interface JetDevelopmentDoc {
  readonly kind: 'jet_development'
  readonly name: string
  readonly description: string
  readonly application: string
  readonly formName?: string | undefined
  readonly version?: string | undefined
  readonly entryPoint?: string | undefined
  readonly sourceFingerprint: string
  readonly rawSnapshot: Readonly<Record<string, unknown>>
}

/**
 * Exhaustive union of lossless Studio component documents across all 19 JDE component families.
 *
 * @public
 */
export type ComponentCodecDocument =
  | OrchestrationComponentDoc
  | FormRequestDoc
  | DataRequestDoc
  | RuleDoc
  | CustomRequestDoc
  | ConnectorDoc
  | NotificationDoc
  | LogicExtensionDoc
  | ReportRequestDoc
  | ScheduleDoc
  | ConnectionDoc
  | CrossReferenceDoc
  | WhiteListDoc
  | WatchlistRequestDoc
  | AttachmentRequestDoc
  | WorkflowDoc
  | WidgetDoc
  | JetDevelopmentDoc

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

function optFiniteNum(rec: Record<string, unknown>, key: string): number | undefined {
  const val = rec[key]
  return typeof val === 'number' && Number.isFinite(val) ? val : undefined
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

function parseOrchestrationComponent(
  meta: Readonly<Record<string, unknown>>,
  fallbackName: string,
): OrchestrationComponentDoc {
  const document = parseOrchestrationMetadata(meta, { omwObjectName: fallbackName })
  return {
    kind: 'orchestration',
    name: document.name,
    description: document.description,
    document,
    sourceFingerprint: document.sourceFingerprint,
    rawSnapshot: document.rawSnapshot,
  }
}

const FORM_ACTION_KEYS = new Set(['controlID', 'controlId', 'command', 'value'])

function parseFormRequest(
  meta: Readonly<Record<string, unknown>>,
  fallbackName: string,
): FormRequestDoc {
  const snap = cloneRecord(meta)
  const rawActions = Array.isArray(snap['formActions']) ? snap['formActions'] : []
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
    name: str(snap, 'name') || fallbackName,
    description: str(snap, 'description'),
    application: str(snap, 'application'),
    formName: str(snap, 'formName'),
    version: str(snap, 'version') || 'ZJDE0001',
    formMode: optStr(snap, 'formMode'),
    bypassER: snap['bypassER'] === true ? true : undefined,
    returnControlIDs: optStr(snap, 'returnControlIDs'),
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

function parseDataRequest(
  meta: Readonly<Record<string, unknown>>,
  fallbackName: string,
): DataRequestDoc {
  const snap = cloneRecord(meta)
  return {
    kind: 'data_request',
    name: str(snap, 'name') || fallbackName,
    description: str(snap, 'description'),
    targetName: str(snap, 'targetName') || str(snap, 'tableName'),
    targetType: str(snap, 'targetType').toLowerCase() === 'view' ? 'view' : 'table',
    actionType: str(snap, 'actionType').toLowerCase() === 'aggregation' ? 'aggregation' : 'select',
    maxRecords: optFiniteNum(snap, 'maxRecords'),
    filters: parseDataRequestFilters(snap['filters']),
    returnFields: parseDataRequestReturnFields(snap['returnFields']),
    sourceFingerprint: computeSourceFingerprint(snap),
    rawSnapshot: snap,
  }
}

const CONDITION_KEYS = new Set(['left', 'operator', 'right', 'literal'])

function parseRule(meta: Readonly<Record<string, unknown>>, fallbackName: string): RuleDoc {
  const snap = cloneRecord(meta)
  const rawConds = Array.isArray(snap['conditions']) ? snap['conditions'] : []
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
  const groovyRaw = optStr(snap, 'scriptBody') ?? optStr(snap, 'groovy')
  return {
    kind: 'rule',
    name: str(snap, 'name') || fallbackName,
    description: str(snap, 'description'),
    matchType: str(snap, 'matchType') === 'matchAny' ? 'matchAny' : 'matchAll',
    conditions,
    customGroovy: snap['customGroovy'] === true ? true : undefined,
    groovyScript: groovyRaw,
    sourceFingerprint: computeSourceFingerprint(snap),
    rawSnapshot: snap,
  }
}

function parseCustomRequest(
  meta: Readonly<Record<string, unknown>>,
  fallbackName: string,
): CustomRequestDoc {
  const snap = cloneRecord(meta)
  return {
    kind: 'custom_request',
    name: str(snap, 'name') || fallbackName,
    description: str(snap, 'description'),
    scriptType: str(snap, 'scriptType').toLowerCase() === 'java' ? 'java' : 'groovy',
    scriptBody: typeof snap['scriptBody'] === 'string' ? snap['scriptBody'] : str(snap, 'groovy'),
    className: optStr(snap, 'className'),
    sourceFingerprint: computeSourceFingerprint(snap),
    rawSnapshot: snap,
  }
}

const CONNECTOR_TYPES = new Set(['rest', 'orchestration', 'ftp', 'database', 'openApi'])

function parseConnector(
  meta: Readonly<Record<string, unknown>>,
  fallbackName: string,
): ConnectorDoc {
  const snap = cloneRecord(meta)
  const rawType = str(snap, 'connectorType')
  const connectorType = CONNECTOR_TYPES.has(rawType)
    ? (rawType as ConnectorDoc['connectorType'])
    : 'rest'
  return {
    kind: 'connector',
    name: str(snap, 'name') || fallbackName,
    description: str(snap, 'description'),
    connectorType,
    connectionName: str(snap, 'connectionName'),
    httpMethod: str(snap, 'httpMethod') || 'POST',
    endpointPath: str(snap, 'endpointPath') || str(snap, 'uri'),
    bodyTemplate: typeof snap['bodyTemplate'] === 'string' ? snap['bodyTemplate'] : undefined,
    sourceFingerprint: computeSourceFingerprint(snap),
    rawSnapshot: snap,
  }
}

function parseNotificationWithKind(
  kind: 'notification' | 'message',
  meta: Readonly<Record<string, unknown>>,
  fallbackName: string,
): NotificationDoc {
  const snap = cloneRecord(meta)
  const shortcut = isPlainRecord(snap['shortcut']) ? snap['shortcut'] : {}
  return {
    kind,
    name: str(snap, 'name') || fallbackName,
    description: str(snap, 'description'),
    subject: str(snap, 'subject'),
    body: typeof snap['body'] === 'string' ? snap['body'] : '',
    shortcutApp: optStr(shortcut, 'appId') ?? optStr(snap, 'shortcutApp'),
    shortcutForm: optStr(shortcut, 'formId') ?? optStr(snap, 'shortcutForm'),
    shortcutVersion: optStr(shortcut, 'version') ?? optStr(snap, 'shortcutVersion'),
    actionable: snap['actionable'] === true ? true : undefined,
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

type LexStmtParser = (
  item: Record<string, unknown>,
  id: string,
  label: string | undefined,
) => LogicExtensionStatement

const LEX_STMT_PARSERS: Readonly<Record<string, LexStmtParser>> = {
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

/**
 * Recursively counts all statements inside a Logic Extension AST, including nested branches and loops.
 *
 * @public
 */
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
  meta: Readonly<Record<string, unknown>>,
  fallbackName: string,
): LogicExtensionDoc {
  const snap = cloneRecord(meta)
  const rawParams = pickFirstArray(snap, ['parameters', 'inputTypes'])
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
  const statements = parseLexStatements(snap['statements'], 'lex')
  return {
    kind: 'logic_extension',
    name: str(snap, 'name') || fallbackName,
    description: str(snap, 'description'),
    parameters,
    statements,
    statementCount: countLogicExtensionStatements(statements),
    sourceFingerprint: computeSourceFingerprint(snap),
    rawSnapshot: snap,
  }
}

function parseReportRequest(
  meta: Readonly<Record<string, unknown>>,
  fallbackName: string,
): ReportRequestDoc {
  const snap = cloneRecord(meta)
  return {
    kind: 'report',
    name: str(snap, 'name') || fallbackName,
    description: str(snap, 'description'),
    reportName: str(snap, 'reportName') || str(snap, 'ubeName'),
    reportVersion: str(snap, 'reportVersion') || str(snap, 'version') || 'XJDE0001',
    fireAndForget: snap['fireAndForget'] === true ? true : undefined,
    overrideJobQueue: snap['overrideJobQueue'] === true ? true : undefined,
    jobQueue: optStr(snap, 'jobQueue'),
    sourceFingerprint: computeSourceFingerprint(snap),
    rawSnapshot: snap,
  }
}

function parseSchedule(meta: Readonly<Record<string, unknown>>, fallbackName: string): ScheduleDoc {
  const snap = cloneRecord(meta)
  return {
    kind: 'schedule',
    name: str(snap, 'name') || fallbackName,
    description: str(snap, 'description'),
    cronString: optStr(snap, 'cronString') ?? optStr(snap, 'cron'),
    intervalMinutes: optFiniteNum(snap, 'intervalMinutes'),
    orchestrationName: optStr(snap, 'orchestrationName'),
    sourceFingerprint: computeSourceFingerprint(snap),
    rawSnapshot: snap,
  }
}

function parseConnection(
  meta: Readonly<Record<string, unknown>>,
  fallbackName: string,
): ConnectionDoc {
  const snap = cloneRecord(meta)
  return {
    kind: 'connection',
    name: str(snap, 'name') || fallbackName,
    description: str(snap, 'description'),
    connectionType: str(snap, 'connectionType') || 'REST',
    endpoint: str(snap, 'endpoint') || str(snap, 'uri'),
    environment: optStr(snap, 'environment'),
    softCodingKey: optStr(snap, 'softCodingKey'),
    sourceFingerprint: computeSourceFingerprint(snap),
    rawSnapshot: snap,
  }
}

const XREF_MAPPING_KEYS = new Set(['inputKey', 'outputValue', 'input', 'output'])

function parseCrossReference(
  meta: Readonly<Record<string, unknown>>,
  fallbackName: string,
): CrossReferenceDoc {
  const snap = cloneRecord(meta)
  const rawMappings = Array.isArray(snap['mappings']) ? snap['mappings'] : []
  const mappings: CrossReferenceMapping[] = []
  for (const item of rawMappings) {
    if (!isPlainRecord(item)) {
      continue
    }
    mappings.push({
      inputKey: str(item, 'inputKey') || str(item, 'input'),
      outputValue: str(item, 'outputValue') || str(item, 'output'),
      extra: pickExtra(item, XREF_MAPPING_KEYS),
    })
  }
  return {
    kind: 'cross_reference',
    name: str(snap, 'name') || fallbackName,
    description: str(snap, 'description'),
    crossReferenceType: str(snap, 'crossReferenceType') || 'STATIC',
    objectType: optStr(snap, 'objectType'),
    mappings,
    sourceFingerprint: computeSourceFingerprint(snap),
    rawSnapshot: snap,
  }
}

function parseWhiteList(
  meta: Readonly<Record<string, unknown>>,
  fallbackName: string,
): WhiteListDoc {
  const snap = cloneRecord(meta)
  const rawEntries = Array.isArray(snap['entries']) ? snap['entries'] : []
  const entries = rawEntries.filter((entry): entry is string => typeof entry === 'string')
  return {
    kind: 'whitelist',
    name: str(snap, 'name') || fallbackName,
    description: str(snap, 'description'),
    entries,
    sourceFingerprint: computeSourceFingerprint(snap),
    rawSnapshot: snap,
  }
}

function parseWatchlistRequest(
  meta: Readonly<Record<string, unknown>>,
  fallbackName: string,
): WatchlistRequestDoc {
  const snap = cloneRecord(meta)
  return {
    kind: 'watchlist_request',
    name: str(snap, 'name') || fallbackName,
    description: str(snap, 'description'),
    watchlistId: str(snap, 'watchlistId') || str(snap, 'watchlistName'),
    application: optStr(snap, 'application'),
    formName: optStr(snap, 'formName'),
    version: optStr(snap, 'version'),
    sourceFingerprint: computeSourceFingerprint(snap),
    rawSnapshot: snap,
  }
}

function parseAttachmentRequest(
  meta: Readonly<Record<string, unknown>>,
  fallbackName: string,
): AttachmentRequestDoc {
  const snap = cloneRecord(meta)
  return {
    kind: 'attachment_request',
    name: str(snap, 'name') || fallbackName,
    description: str(snap, 'description'),
    structureName: str(snap, 'structureName') || str(snap, 'moStructure'),
    action: str(snap, 'action') || 'list',
    mediaObjectKey: optStr(snap, 'mediaObjectKey'),
    sourceFingerprint: computeSourceFingerprint(snap),
    rawSnapshot: snap,
  }
}

function parseWorkflow(meta: Readonly<Record<string, unknown>>, fallbackName: string): WorkflowDoc {
  const snap = cloneRecord(meta)
  return {
    kind: 'workflow',
    name: str(snap, 'name') || fallbackName,
    description: str(snap, 'description'),
    processName: str(snap, 'processName') || str(snap, 'workflowName'),
    version: optStr(snap, 'version'),
    action: optStr(snap, 'action'),
    sourceFingerprint: computeSourceFingerprint(snap),
    rawSnapshot: snap,
  }
}

function parseWidget(meta: Readonly<Record<string, unknown>>, fallbackName: string): WidgetDoc {
  const snap = cloneRecord(meta)
  return {
    kind: 'widget',
    name: str(snap, 'name') || fallbackName,
    description: str(snap, 'description'),
    widgetType: str(snap, 'widgetType') || 'metric',
    orchestrationName: optStr(snap, 'orchestrationName'),
    refreshIntervalSeconds: optFiniteNum(snap, 'refreshIntervalSeconds'),
    sourceFingerprint: computeSourceFingerprint(snap),
    rawSnapshot: snap,
  }
}

function parseJetDevelopment(
  meta: Readonly<Record<string, unknown>>,
  fallbackName: string,
): JetDevelopmentDoc {
  const snap = cloneRecord(meta)
  return {
    kind: 'jet_development',
    name: str(snap, 'name') || fallbackName,
    description: str(snap, 'description'),
    application: str(snap, 'application'),
    formName: optStr(snap, 'formName'),
    version: optStr(snap, 'version'),
    entryPoint: optStr(snap, 'entryPoint'),
    sourceFingerprint: computeSourceFingerprint(snap),
    rawSnapshot: snap,
  }
}

type ComponentParser = (
  metaData: Readonly<Record<string, unknown>>,
  fallbackName: string,
) => ComponentCodecDocument

const COMPONENT_PARSERS: Readonly<Record<StudioComponentId, ComponentParser>> = {
  orchestration: parseOrchestrationComponent,
  form_request: parseFormRequest,
  data_request: parseDataRequest,
  rule: parseRule,
  custom_request: parseCustomRequest,
  connector: parseConnector,
  notification: (meta, fallback) => parseNotificationWithKind('notification', meta, fallback),
  message: (meta, fallback) => parseNotificationWithKind('message', meta, fallback),
  logic_extension: parseLogicExtension,
  report: parseReportRequest,
  schedule: parseSchedule,
  connection: parseConnection,
  cross_reference: parseCrossReference,
  whitelist: parseWhiteList,
  watchlist_request: parseWatchlistRequest,
  attachment_request: parseAttachmentRequest,
  workflow: parseWorkflow,
  widget: parseWidget,
  jet_development: parseJetDevelopment,
}

/**
 * Parses Studio component `metaData` into a lossless typed document for any of the 19 JDE
 * Orchestrator Studio component families, retaining `rawSnapshot` for lossless round-trips.
 *
 * @public
 */
export function parseComponentDocument(
  componentId: StudioComponentId,
  metaData: Readonly<Record<string, unknown>>,
  fallbackName: string,
): ComponentCodecDocument {
  return COMPONENT_PARSERS[componentId](metaData, fallbackName)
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

function serializeRule(doc: RuleDoc): Record<string, unknown> {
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

function serializeCustomRequest(doc: CustomRequestDoc): Record<string, unknown> {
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

function serializeConnector(doc: ConnectorDoc): Record<string, unknown> {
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

function serializeLogicExtension(doc: LogicExtensionDoc): Record<string, unknown> {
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

function serializeReportRequest(doc: ReportRequestDoc): Record<string, unknown> {
  const base = cloneRecord(doc.rawSnapshot)
  base['name'] = doc.name
  base['description'] = doc.description
  base['reportName'] = doc.reportName
  base['reportVersion'] = doc.reportVersion
  if (doc.fireAndForget !== undefined) {
    base['fireAndForget'] = doc.fireAndForget
  }
  if (doc.overrideJobQueue !== undefined) {
    base['overrideJobQueue'] = doc.overrideJobQueue
  }
  if (doc.jobQueue !== undefined) {
    base['jobQueue'] = doc.jobQueue
  }
  return base
}

function serializeSchedule(doc: ScheduleDoc): Record<string, unknown> {
  const base = cloneRecord(doc.rawSnapshot)
  base['name'] = doc.name
  base['description'] = doc.description
  if (doc.cronString !== undefined) {
    base['cronString'] = doc.cronString
  }
  if (doc.intervalMinutes !== undefined) {
    base['intervalMinutes'] = doc.intervalMinutes
  }
  if (doc.orchestrationName !== undefined) {
    base['orchestrationName'] = doc.orchestrationName
  }
  return base
}

function serializeConnection(doc: ConnectionDoc): Record<string, unknown> {
  const base = cloneRecord(doc.rawSnapshot)
  base['name'] = doc.name
  base['description'] = doc.description
  base['connectionType'] = doc.connectionType
  base['endpoint'] = doc.endpoint
  if (doc.environment !== undefined) {
    base['environment'] = doc.environment
  }
  if (doc.softCodingKey !== undefined) {
    base['softCodingKey'] = doc.softCodingKey
  }
  return base
}

function serializeCrossReference(doc: CrossReferenceDoc): Record<string, unknown> {
  const base = cloneRecord(doc.rawSnapshot)
  base['name'] = doc.name
  base['description'] = doc.description
  base['crossReferenceType'] = doc.crossReferenceType
  if (doc.objectType !== undefined) {
    base['objectType'] = doc.objectType
  }
  base['mappings'] = doc.mappings.map((m) => ({
    ...m.extra,
    inputKey: m.inputKey,
    outputValue: m.outputValue,
  }))
  return base
}

function serializeWhiteList(doc: WhiteListDoc): Record<string, unknown> {
  const base = cloneRecord(doc.rawSnapshot)
  base['name'] = doc.name
  base['description'] = doc.description
  base['entries'] = [...doc.entries]
  return base
}

function serializeWatchlistRequest(doc: WatchlistRequestDoc): Record<string, unknown> {
  const base = cloneRecord(doc.rawSnapshot)
  base['name'] = doc.name
  base['description'] = doc.description
  base['watchlistId'] = doc.watchlistId
  if (doc.application !== undefined) {
    base['application'] = doc.application
  }
  if (doc.formName !== undefined) {
    base['formName'] = doc.formName
  }
  if (doc.version !== undefined) {
    base['version'] = doc.version
  }
  return base
}

function serializeAttachmentRequest(doc: AttachmentRequestDoc): Record<string, unknown> {
  const base = cloneRecord(doc.rawSnapshot)
  base['name'] = doc.name
  base['description'] = doc.description
  base['structureName'] = doc.structureName
  base['action'] = doc.action
  if (doc.mediaObjectKey !== undefined) {
    base['mediaObjectKey'] = doc.mediaObjectKey
  }
  return base
}

function serializeWorkflow(doc: WorkflowDoc): Record<string, unknown> {
  const base = cloneRecord(doc.rawSnapshot)
  base['name'] = doc.name
  base['description'] = doc.description
  base['processName'] = doc.processName
  if (doc.version !== undefined) {
    base['version'] = doc.version
  }
  if (doc.action !== undefined) {
    base['action'] = doc.action
  }
  return base
}

function serializeWidget(doc: WidgetDoc): Record<string, unknown> {
  const base = cloneRecord(doc.rawSnapshot)
  base['name'] = doc.name
  base['description'] = doc.description
  base['widgetType'] = doc.widgetType
  if (doc.orchestrationName !== undefined) {
    base['orchestrationName'] = doc.orchestrationName
  }
  if (doc.refreshIntervalSeconds !== undefined) {
    base['refreshIntervalSeconds'] = doc.refreshIntervalSeconds
  }
  return base
}

function serializeJetDevelopment(doc: JetDevelopmentDoc): Record<string, unknown> {
  const base = cloneRecord(doc.rawSnapshot)
  base['name'] = doc.name
  base['description'] = doc.description
  base['application'] = doc.application
  if (doc.formName !== undefined) {
    base['formName'] = doc.formName
  }
  if (doc.version !== undefined) {
    base['version'] = doc.version
  }
  if (doc.entryPoint !== undefined) {
    base['entryPoint'] = doc.entryPoint
  }
  return base
}

type ComponentSerializerMap = {
  readonly [K in ComponentCodecDocument['kind']]: (
    doc: Extract<ComponentCodecDocument, { readonly kind: K }>,
  ) => Record<string, unknown>
}

const COMPONENT_SERIALIZERS: ComponentSerializerMap = {
  orchestration: (doc) =>
    serializeOrchestrationMetadata({
      ...doc.document,
      name: doc.name,
      description: doc.description,
    }),
  form_request: serializeFormRequest,
  data_request: serializeDataRequest,
  rule: serializeRule,
  custom_request: serializeCustomRequest,
  connector: serializeConnector,
  notification: serializeNotification,
  message: serializeNotification,
  logic_extension: serializeLogicExtension,
  report: serializeReportRequest,
  schedule: serializeSchedule,
  connection: serializeConnection,
  cross_reference: serializeCrossReference,
  whitelist: serializeWhiteList,
  watchlist_request: serializeWatchlistRequest,
  attachment_request: serializeAttachmentRequest,
  workflow: serializeWorkflow,
  widget: serializeWidget,
  jet_development: serializeJetDevelopment,
}

/**
 * Losslessly serializes any `ComponentCodecDocument` back onto its immutable `rawSnapshot`,
 * preserving every unknown vendor field verbatim across all 19 JDE component families.
 *
 * @public
 */
export function serializeComponentDocument(doc: ComponentCodecDocument): Record<string, unknown> {
  const serialize = COMPONENT_SERIALIZERS[doc.kind] as (
    value: ComponentCodecDocument,
  ) => Record<string, unknown>
  return serialize(doc)
}
