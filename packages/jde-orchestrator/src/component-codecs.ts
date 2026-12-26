import {
  computeSourceFingerprint,
  parseOrchestrationMetadata,
  diffOrchestrationToPatches,
  type OrchestrationDocument,
} from './graph-ir.ts'
import type { StudioComponentId } from './udo-catalog.ts'

import {
  applyWirePatches,
  diffWireTrees,
  patchWireRows,
  readWirePath,
  type OpenDomainValue,
  type WirePatch,
  type WirePathSegment,
  type WireTreeDiffEntry,
} from './wire-patch.ts'
import {
  buildFieldPatches,
  buildHeaderPatches,
  getFamilySchema,
  lexDiscriminators,
  lexStatementFields,
  lexStatementKind,
  readSchemaField,
  schemaFieldPath,
  type FamilySchema,
  type FamilyFieldSpec,
} from './family-schema.ts'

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
  readonly fallbackName?: string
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
  readonly input?: string | undefined
  readonly mappedTo?: string | undefined
  readonly title?: string | undefined
  readonly actionType?: string | undefined
  readonly extra: Readonly<Record<string, unknown>>
}

/**
 * Single form step inside a multi-form native `SREQ/FORM_REQUEST` (`serviceRequestSteps[]`).
 *
 * @public
 */
export interface FormRequestStepModel {
  readonly appOID: string
  readonly application: string
  readonly formName: string
  readonly version: string
  readonly formTitle?: string | undefined
  readonly formMode?: string | undefined
  readonly bypassER?: boolean | undefined
  readonly returnControlIDs?: string | undefined
  readonly actions: readonly FormRequestAction[]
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
  readonly forms?: readonly FormRequestStepModel[] | undefined
  readonly sourceFingerprint: string
  readonly fallbackName?: string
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
  readonly targetType: 'table' | 'view' | (string & {}) | undefined
  readonly actionType: 'select' | 'aggregation' | (string & {}) | undefined
  readonly maxRecords?: number | undefined
  readonly dataServiceType?: string | undefined
  readonly returnControlIDs?: string | undefined
  readonly dataSetVariableName?: string | undefined
  readonly countVariableName?: string | undefined
  readonly filters: readonly DataRequestFilter[]
  readonly returnFields: readonly DataRequestReturnField[]
  readonly sourceFingerprint: string
  readonly fallbackName?: string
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
  readonly conditionType?: string | undefined
  readonly value2Type?: string | undefined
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
  readonly matchType: 'matchAll' | 'matchAny' | (string & {}) | undefined
  readonly conditions: readonly RuleConditionSpec[]
  readonly customGroovy?: boolean | undefined
  readonly groovyScript?: string | undefined
  readonly scriptLanguage?: string | undefined
  readonly sourceFingerprint: string
  readonly fallbackName?: string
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
  readonly scriptType: 'groovy' | 'java' | (string & {}) | undefined
  readonly scriptBody: string
  readonly className?: string | undefined
  readonly scriptLanguage?: string | undefined
  readonly objectName?: string | undefined
  readonly functionName?: string | undefined
  readonly dataStructureName?: string | undefined
  readonly sourceFingerprint: string
  readonly fallbackName?: string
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
  readonly connectorType:
    | 'rest'
    | 'orchestration'
    | 'ftp'
    | 'database'
    | 'openApi'
    | (string & {})
    | undefined
  readonly connectionName: string
  readonly httpMethod: string
  readonly endpointPath: string
  readonly bodyTemplate?: string | undefined
  readonly endpointOMWObjectName?: string | undefined
  readonly endpointType?: string | undefined
  readonly fireAndForget?: boolean | undefined
  readonly groovyScript?: string | undefined
  readonly sourceFingerprint: string
  readonly fallbackName?: string
  readonly rawSnapshot: Readonly<Record<string, unknown>>
}

/**
 * Lossless Notification (`NTF`) or Message (`SREQ/MESSAGE`) component document.
 *
 * @public
 */
export type NotificationDoc = {
  readonly name: string
  readonly description: string
  readonly subject: string
  readonly body: string
  readonly shortcutApp?: string | undefined
  readonly shortcutForm?: string | undefined
  readonly shortcutVersion?: string | undefined
  readonly actionable?: boolean | undefined
  readonly sourceFingerprint: string
  readonly fallbackName?: string
  readonly rawSnapshot: Readonly<Record<string, unknown>>
} & (
  | {
      readonly kind: 'notification'
      readonly oncePerSubscriber?: boolean | undefined
      readonly watchlistUDOName?: string | undefined
      readonly scheduleUDOName?: string | undefined
    }
  | {
      readonly kind: 'message'
      readonly oncePerSubscriber?: never
      readonly watchlistUDOName?: never
      readonly scheduleUDOName?: never
    }
)

/**
 * Input/output parameter declared on a Logic Extension (`LEX`) UDO.
 *
 * @public
 */
export interface LogicExtensionParam {
  readonly name: string
  readonly dataType: string
  readonly ioType: 'in' | 'out' | 'both' | (string & {}) | undefined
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
  | (string & {})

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
      readonly operationValue?: OpenDomainValue<LogicExtensionTableOp> | undefined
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
      readonly action: 'append' | 'clear' | 'length' | (string & {}) | undefined
      readonly value: string
      readonly label?: string | undefined
      readonly extra: Readonly<Record<string, unknown>>
    }
  | {
      readonly id: string
      readonly kind: 'diagnostics'
      readonly level: 'info' | 'warning' | 'error' | (string & {}) | undefined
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
  readonly fallbackName?: string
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
  readonly fallbackName?: string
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
  readonly interval?: number | undefined
  readonly intervalType?: string | undefined
  readonly intervalMinutes?: number | undefined
  readonly cronEnabled?: boolean | undefined
  readonly orchestrationName?: string | undefined
  readonly sourceFingerprint: string
  readonly fallbackName?: string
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
  readonly fallbackName?: string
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
  readonly inputKeys?: readonly string[] | undefined
  readonly outputKeys?: readonly string[] | undefined
  readonly outbound?: boolean | undefined
  readonly thirdPartyAppId?: string | undefined
  readonly mappings: readonly CrossReferenceMapping[]
  readonly sourceFingerprint: string
  readonly fallbackName?: string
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
  readonly inputKeys?: readonly string[] | undefined
  readonly objectType?: string | undefined
  readonly sourceFingerprint: string
  readonly fallbackName?: string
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
  readonly forceUpdate?: boolean | undefined
  readonly application?: string | undefined
  readonly formName?: string | undefined
  readonly version?: string | undefined
  readonly sourceFingerprint: string
  readonly fallbackName?: string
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
  readonly isBlobTable?: boolean | undefined
  readonly blobTableName?: string | undefined
  readonly blobCrudOp?: string | undefined
  readonly blobColumnAlias?: string | undefined
  readonly blobFileName?: string | undefined
  readonly sourceFingerprint: string
  readonly fallbackName?: string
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
  readonly status?: string | undefined
  readonly sourceFingerprint: string
  readonly fallbackName?: string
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
  readonly fallbackName?: string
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
  readonly fallbackName?: string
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

type Row = Record<string, unknown>
type Path = readonly WirePathSegment[]
type Spec = FamilyFieldSpec

function record(value: unknown): value is Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function rows(value: unknown): Row[] {
  return Array.isArray(value) ? value.filter(record) : []
}

function string(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function changed(a: unknown, b: unknown): boolean {
  return diffWireTrees(a, b).length !== 0
}

function fieldById(schema: FamilySchema, id: string): Spec {
  const spec = schema.fields.find((f) => f.id === id)
  if (!spec) {
    throw new RangeError('Unknown component field ' + id)
  }
  return spec
}

function normalizedEnum(field: Spec, value: unknown): string {
  const raw = record(value) ? string(value.value) : ''
  const key = raw.toLowerCase().replaceAll('_', '')
  if (field.id === 'kind') {
    return lexStatementKind(raw)
  }
  if (field.id === 'matchType' && key === 'matchany') {
    return 'matchAny'
  }
  if (field.id === 'matchType' && key === 'matchall') {
    return 'matchAll'
  }
  if (field.id === 'actionType' && key === 'browse') {
    return 'select'
  }
  if (field.id === 'connectorType') {
    return connectorType(raw)
  }
  if (field.id === 'ioType') {
    return ioType(raw)
  }
  return raw
}

function connectorType(raw: string): string {
  if (/^(?:orch|orchestration|local|notification)$/i.test(raw)) {
    return 'orchestration'
  }
  if (/^(?:s?ftp|ftps)$/i.test(raw)) {
    return 'ftp'
  }
  if (/^(?:db|data|database)$/i.test(raw)) {
    return 'database'
  }
  if (/^(?:openapi|swagger)$/i.test(raw)) {
    return 'openApi'
  }
  return raw
}

function ioType(raw: string): string {
  if (/^(?:i|input)$/i.test(raw)) {
    return 'in'
  }
  if (/^(?:o|output)$/i.test(raw)) {
    return 'out'
  }
  if (/^(?:io|inout)$/i.test(raw)) {
    return 'both'
  }
  return raw
}

function conditionValue(value: unknown): string {
  if (Array.isArray(value)) {
    return value.map(conditionValue).join(',')
  }
  if (record(value)) {
    return conditionValue(value.content ?? value.value)
  }
  return typeof value === 'number' ? String(value) : string(value)
}

function conditionPart(raw: unknown, text: string): unknown {
  if (typeof raw === 'number' && Number.isFinite(Number(text)) && String(Number(text)) === text) {
    return Number(text)
  }
  return text
}

function inferredAction(schema: FamilySchema, field: Spec, raw: Row): string | undefined {
  if (readWirePath(raw, schemaFieldPath(field, raw)).present) {
    return undefined
  }
  const path = schemaFieldPath(fieldById(schema, 'returnFields'), raw)
  return path.at(-1) === 'aggregations' && rows(readWirePath(raw, path).value).length
    ? 'aggregation'
    : undefined
}

function scalar(schema: FamilySchema, field: Spec, raw: Row): unknown {
  const value = readSchemaField(schema, raw, field.id)
  if (field.codec === 'open-enum' && (value !== undefined || field.id === 'operation')) {
    return normalizedEnum(field, value)
  }
  if (field.id === 'value' && schema.componentId === 'data_request') {
    return conditionValue(raw.value)
  }
  return scalarValue(schema, field, raw, value)
}

function scalarValue(schema: FamilySchema, field: Spec, raw: Row, value: unknown): unknown {
  if (schema.componentId === 'data_request' && field.id === 'actionType' && value === undefined) {
    return inferredAction(schema, field, raw)
  }
  if (
    field.id === 'isBlobTable' &&
    value === undefined &&
    record(readWirePath(raw, ['serviceRequestSteps', 0, 'blobTableDetails']).value)
  ) {
    return true
  }
  if (value !== undefined || !field.required || field.codec === 'open-enum') {
    return value
  }
  return field.codec === 'string-array' ? [] : ''
}

function statementId(raw: Row, index: number): string {
  if (typeof raw.id === 'string' && raw.id) {
    return raw.id
  }
  if (typeof raw.lineNumber === 'number' || typeof raw.lineNumber === 'string') {
    return 'line_' + String(raw.lineNumber)
  }
  return 'lex_' + String(index + 1)
}

function statementList(field: Spec): boolean {
  return field.id === 'statements' || field.id.endsWith('Statements')
}

function rowSchema(
  componentId: StudioComponentId,
  field: Spec,
  raw: Row,
  kind?: string,
): FamilySchema {
  if (!statementList(field)) {
    return { componentId, fields: field.items ?? [] }
  }
  const common = fieldById(getFamilySchema('logic_extension'), 'statements').items ?? []
  const type = kind ?? lexStatementKind(raw.type ?? raw.kind)
  return { componentId, fields: [...common, ...(lexStatementFields[type] ?? [])] }
}

function extraFields(schema: FamilySchema, raw: Row): Row {
  const fields = new Set(schema.fields.flatMap((field) => field.paths.map((path) => path[0])))
  return Object.fromEntries(Object.entries(raw).filter(([key]) => !fields.has(key)))
}

function formParts(raw: Row): Row {
  const [application = '', formName = '', version = ''] = string(raw.appOID).split('_')
  return { application, formName, version: string(raw.version) || version }
}

function viewRow(componentId: StudioComponentId, field: Spec, raw: Row, index: number): Row {
  const schema = rowSchema(componentId, field, raw)
  const result = viewFields(schema, raw)
  // Project source positions alongside editable fields so spreads and detached copies retain them.
  if (indexedList(field)) {
    result.wireIndex = index
  }
  if (field.id !== 'where' && !(componentId === 'logic_extension' && field.id === 'mappings')) {
    result.extra = extraFields(schema, raw)
  }
  if (field.id === 'forms') {
    Object.assign(result, formParts(raw))
  }
  if (statementList(field)) {
    result.id = statementId(raw, index)
    result.kind = lexStatementKind(raw.type ?? raw.kind)
    if (result.kind === 'table_io') {
      result.operationValue = readSchemaField(schema, raw, 'operation')
    }
  }
  return result
}

function viewList(componentId: StudioComponentId, field: Spec, raw: unknown): Row[] {
  if (!Array.isArray(raw)) {
    return []
  }
  return raw.flatMap((item: unknown, index) =>
    record(item) && (!statementList(field) || lexStatementKind(item.type ?? item.kind))
      ? [viewRow(componentId, field, item, index)]
      : [],
  )
}

function viewFields(schema: FamilySchema, raw: Row): Row {
  const result: Row = {}
  for (const field of schema.fields) {
    if (field.codec === 'json-string') {
      continue
    }
    if (field.codec !== 'array') {
      result[field.id] = scalar(schema, field, raw)
      continue
    }
    const value = readSchemaField(schema, raw, field.id)
    if (value !== undefined || field.required) {
      result[field.id] = viewList(schema.componentId, field, value)
    }
  }
  return result
}

const flatForm = [
  'application',
  'formName',
  'version',
  'formMode',
  'bypassER',
  'returnControlIDs',
  'actions',
]
function exposeFirstForm(result: Row): void {
  const first = rows(result.forms)[0]
  if (!first) {
    return
  }
  for (const key of flatForm) {
    if (key === 'bypassER' && first[key] === undefined) {
      continue
    }
    result[key] = first[key]
  }
}

function filterPaths(raw: Row, field: Spec): Path[] {
  const paths: Path[] = []
  for (const path of field.paths) {
    const at = path.indexOf('complexQuery')
    if (at < 0) {
      if (Array.isArray(readWirePath(raw, path).value)) {
        paths.push(path)
      }
      continue
    }
    const blocks = readWirePath(raw, path.slice(0, at + 1)).value
    if (!Array.isArray(blocks)) {
      continue
    }
    for (const index of blocks.keys()) {
      const actual = path.map((k, i) => (i === at + 1 ? index : k))
      if (Array.isArray(readWirePath(raw, actual).value)) {
        paths.push(actual)
      }
    }
  }
  return paths.length ? paths : [schemaFieldPath(field, raw)]
}

function controlRows(ids: unknown): Row[] {
  const result: Row[] = []
  for (const id of string(ids).split(/[|,]/)) {
    const column = id.trim()
    if (!column) {
      continue
    }
    result.push({ column, returnedControl: true, extra: {} })
  }
  return result
}

function exposeData(schema: FamilySchema, raw: Row, view: Row): void {
  const filter = fieldById(schema, 'filters')
  view.filters = filterPaths(raw, filter).flatMap((path, group) =>
    viewList(schema.componentId, filter, readWirePath(raw, path).value).map((row) => ({
      ...row,
      group,
    })),
  )
  const aggregates = rows(view.returnFields)

  view.returnFields = [...aggregates, ...controlRows(view.returnControlIDs)]
}

/** Read a detached typed view, retaining all original wire data for future edits. @public */
export function parseComponentDocument(
  componentId: StudioComponentId,
  metaData: Readonly<Record<string, unknown>>,
  fallbackName = '',
): ComponentCodecDocument {
  if (componentId === 'orchestration') {
    const document = parseOrchestrationMetadata(metaData, { omwObjectName: fallbackName })
    return {
      kind: componentId,
      name: document.name,
      description: document.description,
      document,
      sourceFingerprint: document.sourceFingerprint,
      rawSnapshot: document.rawSnapshot,
    }
  }
  const rawSnapshot = applyWirePatches(metaData, [])
  const schema = getFamilySchema(componentId)
  const view = viewFields(schema, rawSnapshot)
  if (componentId === 'form_request') {
    exposeFirstForm(view)
  }
  if (componentId === 'data_request' && Array.isArray(rawSnapshot.serviceRequestSteps)) {
    exposeData(schema, rawSnapshot, view)
  }
  if (componentId === 'logic_extension') {
    const ordered: LogicExtensionStatement[] = []
    collectOrderedLexStatements(view.statements as LogicExtensionStatement[], ordered)
    for (const [id, stmt] of lexOccurrences(ordered, (row) => row.id)) {
      Object.assign(stmt, { id })
    }
    view.statementCount = ordered.length
  }
  return {
    ...view,
    kind: componentId,
    rawSnapshot,
    fallbackName,
    sourceFingerprint: computeSourceFingerprint(rawSnapshot),
    name: string(rawSnapshot.name).trim() || fallbackName,
    description: string(rawSnapshot.shortDesc).trim() || string(rawSnapshot.description).trim(),
  } as ComponentCodecDocument
}

/** Read-only Studio metadata view. @public */
export const viewComponentDocument: typeof parseComponentDocument = parseComponentDocument
/** Studio metadata parser. @public */
export const parseStudioComponentMetadata: typeof parseComponentDocument = parseComponentDocument

function writeValue(schema: FamilySchema, field: Spec, raw: Row, next: unknown): unknown {
  const path = schemaFieldPath(field, raw)
  if (field.id === 'kind' && path[0] === 'type') {
    return lexDiscriminators[string(next)]?.[0] ?? next
  }
  return enumSpelling(field, raw, path, next)
}

function enumSpelling(field: Spec, raw: Row, path: Path, next: unknown): unknown {
  if (
    field.id === 'matchType' &&
    (!Object.keys(raw).length || string(raw.matchType).startsWith('MATCH_'))
  ) {
    if (next === 'matchAny') {
      return 'MATCH_ANY'
    }
    if (next === 'matchAll') {
      return 'MATCH_ALL'
    }
  }
  if (field.id === 'actionType' && path.at(-1) === 'dataServiceType') {
    if (next === 'select') {
      return 'BROWSE'
    }
    if (next === 'aggregation') {
      return 'AGGREGATION'
    }
  }
  return next
}

function conditionValues(values: unknown[], text: string): unknown[] {
  const parts = values.length <= 1 ? [text] : text.split(',')
  if (
    values.length > 1 &&
    (parts.length !== values.length || values.some((v) => conditionValue(v).includes(',')))
  ) {
    throw new TypeError('Cannot determine the boundaries of these condition values.')
  }
  return parts.map((part, i) => {
    const original = values[i]
    if (i < values.length && conditionValue(original) === part) {
      return original
    }
    if (typeof original === 'string' || typeof original === 'number') {
      return conditionPart(original, part)
    }
    if (!record(original)) {
      return { content: part, specialValueId: 'LITERAL' }
    }
    const key = 'value' in original && !('content' in original) ? 'value' : 'content'
    return { ...original, [key]: conditionPart(original[key], part) }
  })
}

function conditionEdits(values: unknown[], next: string): WirePatch[] {
  const encoded = conditionValues(values, next)
  if (values.length !== encoded.length) {
    return [{ op: 'set', path: ['value'], value: encoded }]
  }
  return diffWireTrees(values, encoded).map((d) => ({
    op: 'set',
    path: ['value', ...d.segments],
    value: d.after,
  }))
}

function scalarEdits(
  schema: FamilySchema,
  field: Spec,
  raw: Row,
  next: unknown,
): readonly WirePatch[] {
  const previous = scalar(schema, field, raw)
  if (!changed(previous, next)) {
    return []
  }
  if (schema.componentId === 'data_request' && field.id === 'value') {
    if (Array.isArray(raw.value)) {
      return conditionEdits(raw.value, string(next))
    }
    if (record(raw.value)) {
      return [{ op: 'set', path: ['value'], value: conditionValues([raw.value], string(next))[0] }]
    }
    next = conditionPart(raw.value, string(next))
  }
  const value = writeValue(schema, field, raw, next)
  return buildFieldPatches(schema, raw, field.id, value)
}

function editAppOid(raw: Row, form: Row): WirePatch[] {
  const parts = formParts(raw)
  const separate = 'version' in raw
  const edits: WirePatch[] = []
  if (separate && parts.version !== form.version) {
    if (form.version === undefined) {
      edits.push({ op: 'clear', path: ['version'] })
    } else {
      edits.push({ op: 'set', path: ['version'], value: form.version })
    }
  }
  const oid = string(raw.appOID)
  const tokens = string(form.appOID ?? oid).split('_')
  for (const [i, key] of ['application', 'formName', 'version'].entries()) {
    if (key === 'version' && separate) {
      continue
    }
    if (form[key] !== parts[key]) {
      tokens[i] = string(form[key])
    }
  }
  const value = tokens.join('_')
  if (value !== oid) {
    edits.push({ op: 'set', path: ['appOID'], value })
  }
  return edits
}

// Each list declares its identity field first. LEX identities may instead derive from line numbers.
function rowIdentity(field: Spec): Spec | undefined {
  if (statementList(field)) {
    return undefined
  }
  return field.items?.[0]
}

function rowLayout(
  schema: FamilySchema,
  field: Spec,
  raw: Row,
  next: Row,
  native: boolean,
): FamilySchema {
  const layout = rowSchema(schema.componentId, field, raw, string(next.kind))
  if (native && (Object.keys(raw).length === 0 || 'parameters' in raw)) {
    return layout
  }
  if (field.id === 'conditions' && ('value1' in raw || 'value2' in raw)) {
    return layout
  }
  if (native && !statementList(field)) {
    return layout
  }
  const fields = layout.fields.map((f) => {
    const flat = f.paths.find((p) => p.length === 1 && p[0] === f.id)
    if (!flat || f.paths.some((path) => readWirePath(raw, path).present)) {
      return f
    }
    return { ...f, paths: [flat] }
  })
  return { ...layout, fields }
}

function initialEdits(field: Spec, raw: Row, next: Row, inserting: boolean): WirePatch[] {
  const edits: WirePatch[] = []
  if (inserting && record(next.extra)) {
    for (const [key, value] of Object.entries(next.extra)) {
      if (field.id === 'actions' && key === 'recordedLabel') {
        continue
      }
      edits.push({ op: 'set', path: [key], value })
    }
  }
  if (field.id === 'forms') {
    if (inserting) {
      edits.push({ op: 'set', path: ['type'], value: 'formRequest' })
    }
    edits.push(...editAppOid(raw, next))
  }
  return edits
}

function skipStatementField(
  field: Spec,
  child: Spec,
  native: boolean,
  inserting: boolean,
): boolean {
  if (!statementList(field)) {
    return false
  }

  return child.id === 'id' && (native || !inserting)
}

function rowValue(layout: FamilySchema, field: Spec, raw: Row, next: Row): unknown {
  const value = next[field.id]
  if (field.id !== 'operation' || !record(next.operationValue)) {
    return value
  }
  // Either the string compatibility property or the open-domain editor can own this edit.
  if (value !== scalar(layout, field, raw)) {
    return value
  }
  return next.operationValue.value
}

function rowEdits(
  schema: FamilySchema,
  field: Spec,
  raw: Row,
  next: Row,
  native: boolean,
  inserting: boolean,
): WirePatch[] {
  const layout = rowLayout(schema, field, raw, next, native)
  const edits = initialEdits(field, raw, next, inserting)
  const source = field.id === 'filters' && native && inserting ? { value: [] } : raw
  for (const child of layout.fields) {
    if (field.id === 'forms' && ['appOID', 'version'].includes(child.id)) {
      continue
    }
    if (skipStatementField(field, child, native, inserting)) {
      continue
    }
    if (child.codec === 'array') {
      edits.push(...listEdits(layout, child, raw, rows(next[child.id]), native))
    } else {
      edits.push(...scalarEdits(layout, child, source, rowValue(layout, child, source, next)))
    }
  }
  return edits
}

function indexedList(field: Spec): boolean {
  return [
    'actions',
    'forms',
    'filters',
    'returnFields',
    'conditions',
    'mappings',
    'where',
  ].includes(field.id)
}

function listEdits(
  schema: FamilySchema,
  field: Spec,
  raw: Row,
  next: Row[],
  native: boolean,
  path = schemaFieldPath(field, raw),
): WirePatch[] {
  const indexed = indexedList(field)
  const identity = rowIdentity(field)
  const layout = { componentId: schema.componentId, fields: field.items ?? [] }
  return patchWireRows(path, readWirePath(raw, path).value, next, {
    key: (row) => (indexed ? String(row.wireIndex) : string(row[identity?.id ?? 'id'])),
    originalKey: (row, i) => {
      if (statementList(field) && !lexStatementKind(row.type ?? row.kind)) {
        return undefined
      }
      if (indexed) {
        return String(i)
      }
      return identity ? string(scalar(layout, identity, row)) : statementId(row, i)
    },
    edit: (row, item, i, inserting) => {
      // A spare slot assigned to a new row is a replacement, not a rename.
      if (indexed && !inserting && item.wireIndex !== i) {
        const value = applyWirePatches({}, rowEdits(schema, field, {}, item, native, true))
        return [{ op: 'set', path: [], value }]
      }
      return rowEdits(schema, field, row, item, native, inserting)
    },
  })
}

function mergeActionFields(original: Row, edit: Row, result: Row): void {
  for (const key of Object.keys(original)) {
    if (!changed(edit[key], original[key])) {
      continue
    }
    if (changed(result[key], original[key]) && changed(result[key], edit[key])) {
      throw new TypeError('Conflicting changes to the same form action.')
    }
    result[key] = edit[key]
  }
}

function mergeActions(previous: Row[], flat: Row[], nested: Row[]): Row[] {
  if (!changed(flat, previous) || !changed(flat, nested)) {
    return nested
  }
  if (!changed(nested, previous)) {
    return flat
  }
  const order = (list: Row[]) => list.map((r) => r.wireIndex)
  const flatStructure = changed(order(flat), order(previous))
  const structure = flatStructure ? flat : nested
  const other = flatStructure ? nested : flat
  if (changed(order(other), order(previous))) {
    throw new TypeError('Conflicting changes to the form action order.')
  }
  const merged = structure.map((row) => ({ ...row }))
  const byIndex = new Map(merged.map((row) => [row.wireIndex, row]))
  for (const [i, original] of previous.entries()) {
    const edit = other[i]
    if (!edit || !changed(edit, original)) {
      continue
    }
    const result = byIndex.get(original.wireIndex)
    if (!result) {
      throw new TypeError('Conflicting changes to a deleted form action.')
    }
    mergeActionFields(original, edit, result)
  }
  return merged
}

function formEdits(schema: FamilySchema, raw: Row, view: Row): WirePatch[] {
  const field = fieldById(schema, 'forms')
  const forms = rows(view.forms)
  const steps: unknown[] = Array.isArray(raw.serviceRequestSteps) ? raw.serviceRequestSteps : []
  const previous = steps.find(record)
  if (!previous) {
    if (forms.length) {
      return listEdits(schema, field, raw, forms, true)
    }
    const baseline = viewFields(schema, raw)
    if (!flatForm.some((key) => changed(view[key], baseline[key]))) {
      return []
    }
    return listEdits(schema, field, raw, [view], true)
  }
  const position = steps.indexOf(previous)
  const original = viewRow(schema.componentId, field, previous, position)
  const index = forms.findIndex((row) => row.wireIndex === position)
  if (index === -1) {
    return listEdits(schema, field, raw, forms, true)
  }
  const first = { ...forms[index] }
  const edits: WirePatch[] = []
  for (const key of flatForm) {
    if (key === 'actions') {
      first.actions = mergeActions(rows(original.actions), rows(view.actions), rows(first.actions))
    } else if (key === 'bypassER' && !('bypassER' in previous) && 'bypassER' in raw) {
      edits.push(...scalarEdits(schema, fieldById(schema, key), raw, view[key]))
    } else if (!changed(first[key], original[key])) {
      first[key] = view[key]
    }
  }
  forms[index] = first
  return [...edits, ...listEdits(schema, field, raw, forms, true)]
}

function dataFilterEdits(schema: FamilySchema, field: Spec, raw: Row, next: Row[]): WirePatch[] {
  const paths = filterPaths(raw, field)
  const patches: WirePatch[] = []
  for (const [i, path] of paths.entries()) {
    const group = next.filter((row) => (row.group ?? paths.length - 1) === i)
    patches.push(...listEdits(schema, field, raw, group, true, path))
  }
  return patches
}

function dataReturnEdits(schema: FamilySchema, field: Spec, raw: Row, next: Row[]): WirePatch[] {
  const path = schemaFieldPath(field, raw)
  const ids = readSchemaField(schema, raw, 'returnControlIDs')
  const controls = controlRows(ids)
  const isControl = (row: Row) =>
    row.returnedControl === true || (row.wireIndex === undefined && row.aggregate === undefined)
  const patches = listEdits(
    schema,
    field,
    raw,
    next.filter((row) => !isControl(row)),
    true,
    path,
  )
  const columns = next.filter(isControl).map((row) => {
    if (row.alias || row.aggregate !== undefined) {
      throw new TypeError('A returned control cannot have an alias or aggregation.')
    }
    return row.column
  })
  if (
    changed(
      columns,
      controls.map((c) => c.column),
    )
  ) {
    const delimiter = string(ids).includes(',') ? ',' : '|'
    patches.push(...buildFieldPatches(schema, raw, 'returnControlIDs', columns.join(delimiter)))
  }
  return patches
}

function fieldEdits(
  schema: FamilySchema,
  field: Spec,
  raw: Row,
  view: Row,
  native: boolean,
): readonly WirePatch[] {
  const next = view[field.id]
  if (field.codec !== 'array') {
    return scalarEdits(schema, field, raw, next)
  }
  if (native && field.id === 'filters') {
    return dataFilterEdits(schema, field, raw, rows(next))
  }
  if (native && field.id === 'returnFields') {
    return dataReturnEdits(schema, field, raw, rows(next))
  }
  return listEdits(schema, field, raw, rows(next), native)
}

function nativeShape(schema: FamilySchema, raw: Row): boolean {
  if (!Object.keys(raw).length) {
    return true
  }
  if (schema.componentId === 'form_request') {
    return (
      Array.isArray(raw.serviceRequestSteps) ||
      ![...flatForm, 'formActions'].some((key) => key in raw)
    )
  }
  const service = schema.fields.find((field) => field.containerSeed)
  if (service) {
    return (
      Array.isArray(raw.serviceRequestSteps) ||
      schemaFieldPath(service, raw)[0] === 'serviceRequestSteps'
    )
  }
  if (schema.componentId === 'rule') {
    return (
      'scriptLanguage' in raw || rows(raw.conditions).some((c) => 'value1' in c || 'value2' in c)
    )
  }
  return 'lexDefinition' in raw || Array.isArray(raw.serviceRequestSteps)
}

type LexBranchLane = 'then' | 'else' | 'body'

interface LexBranchField {
  readonly lane: LexBranchLane
  readonly spec: Spec
}

interface LexRawNode {
  readonly occ: number
  readonly key: string
  readonly raw: Row
  readonly listId: string
  readonly index: number
}

interface LexRawScan {
  readonly nodes: LexRawNode[]
  nextOcc: number
}

interface LexTypedNode {
  readonly stmt: LogicExtensionStatement
  readonly listId: string
  readonly matched: LexRawNode | undefined
}

interface LexTypedScan {
  readonly nodes: LexTypedNode[]
  readonly available: Map<string, LexRawNode>
  nextNew: number
}

interface LexRebuildContext {
  readonly schema: FamilySchema
  readonly field: Spec
  readonly native: boolean
}

const LEX_MALFORMED_BRANCH_REASON =
  'The destination branch is malformed, so the statement was not moved.'
const LEX_EMPTY_BRANCH_INDEX_REASON =
  'That branch is empty; a statement can only be moved there as its first entry.'
const LEX_MALFORMED_DEFINITION_REASON =
  'The Logic Extension statements are malformed, so the move was not applied.'

class LogicExtensionMoveRefusal extends Error {
  readonly reason: string

  constructor(reason: string) {
    super(reason)
    this.name = 'LogicExtensionMoveRefusal'
    this.reason = reason
  }
}

const LEX_FORBIDDEN_SEGMENTS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
])

function lexBranchFieldId(lane: LexBranchLane): string {
  if (lane === 'then') {
    return 'thenStatements'
  }
  if (lane === 'else') {
    return 'elseStatements'
  }
  return 'bodyStatements'
}

function lexBranchField(kind: string, lane: LexBranchLane): Spec | undefined {
  const id = lexBranchFieldId(lane)
  return lexStatementFields[kind]?.find((field) => field.id === id)
}

function lexBranchFields(kind: string): readonly LexBranchField[] {
  const out: LexBranchField[] = []
  const thenField = lexBranchField(kind, 'then')
  const elseField = lexBranchField(kind, 'else')
  const bodyField = lexBranchField(kind, 'body')
  if (thenField) {
    out.push({ lane: 'then', spec: thenField })
  }
  if (elseField) {
    out.push({ lane: 'else', spec: elseField })
  }
  if (bodyField) {
    out.push({ lane: 'body', spec: bodyField })
  }
  return out
}

function scanLexRawList(value: unknown, listId: string, scan: LexRawScan): void {
  if (!Array.isArray(value)) {
    return
  }
  value.forEach((item, index) => {
    if (!record(item)) {
      return
    }
    const kind = lexStatementKind(item.type ?? item.kind)
    if (!kind) {
      return
    }
    const occ = scan.nextOcc
    scan.nextOcc += 1
    const key = statementId(item, index)
    const node: LexRawNode = { occ, key, raw: item, listId, index }
    scan.nodes.push(node)
    for (const branch of lexBranchFields(kind)) {
      const branchPath = schemaFieldPath(branch.spec, item)
      scanLexRawList(readWirePath(item, branchPath).value, `${occ}:${branch.lane}`, scan)
    }
  })
}

// Both scans visit editable statements in preorder. Reserve every saved key before
// disambiguating repeated line numbers, explicit IDs and list-local fallback IDs.
function lexOccurrences<T>(nodes: readonly T[], keyFor: (node: T) => string): Map<string, T> {
  const reserved = new Set(nodes.map(keyFor))
  const occurrences = new Map<string, T>()
  let suffix = 0
  for (const node of nodes) {
    const key = keyFor(node)
    let id = key
    if (occurrences.has(key)) {
      do {
        suffix++
        id = key + '_' + String(suffix)
      } while (reserved.has(id))
    }
    occurrences.set(id, node)
  }
  return occurrences
}

function scanLexTypedList(
  statements: readonly LogicExtensionStatement[],
  listId: string,
  scan: LexTypedScan,
): void {
  for (const stmt of statements) {
    const matched = scan.available.get(stmt.id)
    scan.available.delete(stmt.id)
    scan.nodes.push({ stmt, listId, matched })
    const prefix = matched ? String(matched.occ) : `new:${scan.nextNew}`
    if (!matched) {
      scan.nextNew += 1
    }
    if (stmt.kind === 'if_else') {
      scanLexTypedList(stmt.thenStatements, prefix + ':then', scan)
      scanLexTypedList(stmt.elseStatements, prefix + ':else', scan)
    } else if (stmt.kind === 'while_loop') {
      scanLexTypedList(stmt.bodyStatements, prefix + ':body', scan)
    }
  }
}

function lexSegmentSafe(segment: WirePathSegment): boolean {
  if (typeof segment === 'string') {
    return !LEX_FORBIDDEN_SEGMENTS.has(segment)
  }
  if (typeof segment === 'number') {
    return Number.isSafeInteger(segment) && segment >= 0
  }
  const jsonKey = segment.jsonKey
  return typeof jsonKey === 'string' && jsonKey !== '' && !LEX_FORBIDDEN_SEGMENTS.has(jsonKey)
}

function lexIntermediatesValid(row: Row, path: readonly WirePathSegment[]): boolean {
  let current: unknown = row
  for (let i = 0; i < path.length - 1; i += 1) {
    const segment = path[i]
    if (segment === undefined || typeof segment !== 'string' || !record(current)) {
      return false
    }
    if (!Object.hasOwn(current, segment)) {
      return true
    }
    current = current[segment]
    if (!record(current)) {
      return false
    }
  }
  const last = path[path.length - 1]
  return last !== undefined && typeof last === 'string'
}

function lexRootIntermediatesValid(row: Row, path: readonly WirePathSegment[]): boolean {
  if (path.length === 0 || !path.every(lexSegmentSafe)) {
    return false
  }
  const first = path[0]
  if (first !== undefined && typeof first === 'object') {
    const decoded = readWirePath(row, [first])
    if (!decoded.present || !record(decoded.value)) {
      return false
    }
    const relative = path.slice(1)
    if (relative.length === 0) {
      return false
    }
    return (
      relative.every((segment) => typeof segment === 'string') &&
      lexIntermediatesValid(decoded.value, relative)
    )
  }
  return lexIntermediatesValid(row, path)
}

function resolveLexBranchPath(field: Spec, row: Row): readonly WirePathSegment[] | undefined {
  const existing = field.paths.find((path) => readWirePath(row, path).present)
  return existing ?? field.paths[0]
}

function lexBranchlessRow(stmt: LogicExtensionStatement): Row {
  const next: Row = { ...(stmt as unknown as Row) }
  if (stmt.kind === 'if_else') {
    next['thenStatements'] = []
    next['elseStatements'] = []
  } else if (stmt.kind === 'while_loop') {
    next['bodyStatements'] = []
  }
  return next
}

function encodeLexStatement(stmt: LogicExtensionStatement, ctx: LexRebuildContext): Row {
  const edits = rowEdits(ctx.schema, ctx.field, {}, lexBranchlessRow(stmt), ctx.native, true)
  return applyWirePatches({}, edits)
}

function lexBranchPathFor(
  parentRow: Row,
  parentStmt: LogicExtensionStatement,
  lane: LexBranchLane,
): { readonly path: readonly string[]; readonly value: unknown; readonly present: boolean } {
  const field = lexBranchField(parentStmt.kind, lane)
  if (!field) {
    throw new LogicExtensionMoveRefusal(LEX_MALFORMED_BRANCH_REASON)
  }
  const path = resolveLexBranchPath(field, parentRow)
  if (!path || !path.every((segment): segment is string => typeof segment === 'string')) {
    throw new LogicExtensionMoveRefusal(LEX_MALFORMED_BRANCH_REASON)
  }
  if (!lexIntermediatesValid(parentRow, path)) {
    throw new LogicExtensionMoveRefusal(LEX_MALFORMED_BRANCH_REASON)
  }
  const read = readWirePath(parentRow, path)
  if (read.present && !Array.isArray(read.value)) {
    throw new LogicExtensionMoveRefusal(LEX_MALFORMED_BRANCH_REASON)
  }
  return { path, value: read.value, present: read.present }
}

function lexRowScalarEdits(
  rawNode: LexRawNode,
  stmt: LogicExtensionStatement,
  ctx: LexRebuildContext,
): readonly WirePatch[] {
  const baseline = viewRow('logic_extension', ctx.field, rawNode.raw, rawNode.index)
  const next: Row = { ...(stmt as unknown as Row) }
  for (const branch of lexBranchFields(stmt.kind)) {
    const branchId = lexBranchFieldId(branch.lane)
    if (Object.hasOwn(baseline, branchId)) {
      next[branchId] = baseline[branchId]
    }
  }
  return rowEdits(ctx.schema, ctx.field, rawNode.raw, next, ctx.native, false)
}

interface LexLocatedRow {
  readonly listPath: readonly (string | number)[]
  readonly index: number
}

function toPlainLexPath(
  path: readonly WirePathSegment[],
): readonly (string | number)[] | undefined {
  const out: (string | number)[] = []
  for (const segment of path) {
    if (typeof segment === 'object') {
      return undefined
    }
    out.push(segment)
  }
  return out
}

function locateLexRowPath(
  rowsValue: unknown,
  target: object,
  listPath: readonly (string | number)[],
): LexLocatedRow | undefined {
  if (!Array.isArray(rowsValue)) {
    return undefined
  }
  for (const [index, item] of rowsValue.entries()) {
    if (item === target) {
      return { listPath, index }
    }
    if (!record(item)) {
      continue
    }
    const kind = lexStatementKind(item.type ?? item.kind)
    for (const branch of lexBranchFields(kind)) {
      const branchPath = resolveLexBranchPath(branch.spec, item)
      if (branchPath === undefined) {
        continue
      }
      const plainPath = toPlainLexPath(branchPath)
      if (plainPath === undefined) {
        continue
      }
      const read = readWirePath(item, branchPath)
      if (!read.present || !Array.isArray(read.value)) {
        continue
      }
      const found = locateLexRowPath(read.value, target, [...listPath, index, ...plainPath])
      if (found !== undefined) {
        return found
      }
    }
  }
  return undefined
}

function locateLexRow(working: Row, target: object): LexLocatedRow | undefined {
  return locateLexRowPath(working['statements'], target, ['statements'])
}

type LexSegmentStep = { readonly ok: true; readonly value: unknown } | { readonly ok: false }

function isLexObject(value: unknown): value is Row {
  return record(value) && !Array.isArray(value)
}

function lexGetSegment(current: unknown, segment: string | number): LexSegmentStep {
  if (typeof segment === 'number') {
    if (!Array.isArray(current) || segment < 0 || segment >= current.length) {
      return { ok: false }
    }
    return { ok: true, value: current[segment] }
  }
  if (!isLexObject(current) || !Object.hasOwn(current, segment)) {
    return { ok: false }
  }
  return { ok: true, value: current[segment] }
}

function lexSetSegment(current: unknown, segment: string | number, value: unknown): boolean {
  if (typeof segment === 'number') {
    if (!Array.isArray(current)) {
      return false
    }
    current[segment] = value
    return true
  }
  if (!isLexObject(current)) {
    return false
  }
  Object.defineProperty(current, segment, {
    value,
    writable: true,
    configurable: true,
    enumerable: true,
  })
  return true
}

function lexMissingChild(nextSegment: string | number): unknown {
  return typeof nextSegment === 'number' ? [] : {}
}

function lexArrayAtPath(working: Row, path: readonly (string | number)[]): unknown[] | undefined {
  let current: unknown = working
  for (const segment of path) {
    const step = lexGetSegment(current, segment)
    if (!step.ok) {
      return undefined
    }
    current = step.value
  }
  return Array.isArray(current) ? current : undefined
}

function lexEnsureChildContainer(
  current: unknown,
  segment: string | number,
  nextSegment: string | number,
  path: readonly (string | number)[],
  index: number,
): unknown {
  const step = lexGetSegment(current, segment)
  if (step.ok && step.value !== undefined && step.value !== null) {
    return step.value
  }
  const created = lexMissingChild(nextSegment)
  if (!lexSetSegment(current, segment, created)) {
    throw new TypeError('Expected a container at ' + path.slice(0, index + 1).join('.'))
  }
  return created
}

function lexEnsureFinalArray(
  current: unknown,
  last: string | number,
  path: readonly (string | number)[],
): unknown[] {
  const leaf = lexGetSegment(current, last)
  if (leaf.ok && Array.isArray(leaf.value)) {
    return leaf.value
  }
  if (leaf.ok && leaf.value !== undefined && leaf.value !== null) {
    throw new TypeError('Expected an array at ' + path.join('.'))
  }
  const created: unknown[] = []
  if (!lexSetSegment(current, last, created)) {
    throw new TypeError('Expected a container at ' + path.join('.'))
  }
  return created
}

function ensureLexArrayAtPath(working: Row, path: readonly (string | number)[]): unknown[] {
  if (path.length === 0) {
    throw new TypeError('Invalid array path')
  }
  let current: unknown = working
  for (let index = 0; index < path.length - 1; index += 1) {
    const segment = path[index]
    const nextSegment = path[index + 1]
    if (segment === undefined || nextSegment === undefined) {
      throw new TypeError('Invalid array path')
    }
    current = lexEnsureChildContainer(current, segment, nextSegment, path, index)
  }
  const last = path[path.length - 1]
  if (last === undefined) {
    throw new TypeError('Invalid array path')
  }
  return lexEnsureFinalArray(current, last, path)
}

function findMissingLexSegment(working: Row, path: readonly (string | number)[]): number {
  let current: unknown = working
  for (const [index, segment] of path.entries()) {
    const step = lexGetSegment(current, segment)
    if (!step.ok || step.value === undefined || step.value === null) {
      return index
    }
    current = step.value
  }
  return -1
}

function buildLexNestedValue(path: readonly (string | number)[], missingIndex: number): unknown {
  let value: unknown = {}
  for (let index = path.length - 1; index > missingIndex; index -= 1) {
    const segment = path[index]
    if (segment === undefined || typeof segment !== 'string') {
      throw new LogicExtensionMoveRefusal(LEX_MALFORMED_BRANCH_REASON)
    }
    value = { [segment]: value }
  }
  return JSON.parse(JSON.stringify(value)) as unknown
}

function ensureLexTransferIntermediate(
  working: Row,
  destinationPath: readonly (string | number)[],
  toWirePath: (path: readonly (string | number)[]) => readonly WirePathSegment[],
  patches: WirePatch[],
): void {
  const intermediatePath = destinationPath.slice(0, -1)
  if (intermediatePath.length === 0 || readWirePath(working, intermediatePath).present) {
    return
  }
  const missingIndex = findMissingLexSegment(working, intermediatePath)
  const missingSegment = intermediatePath[missingIndex]
  if (missingIndex < 0 || missingSegment === undefined) {
    return
  }
  const workingValue = buildLexNestedValue(intermediatePath, missingIndex)
  const valueForWire = JSON.parse(JSON.stringify(workingValue)) as unknown
  let parent: unknown = working
  for (let index = 0; index < missingIndex; index += 1) {
    const segment = intermediatePath[index]
    if (segment === undefined) {
      throw new LogicExtensionMoveRefusal(LEX_MALFORMED_BRANCH_REASON)
    }
    const step = lexGetSegment(parent, segment)
    if (!step.ok) {
      throw new LogicExtensionMoveRefusal(LEX_MALFORMED_BRANCH_REASON)
    }
    parent = step.value
  }
  if (!lexSetSegment(parent, missingSegment, workingValue)) {
    throw new LogicExtensionMoveRefusal(LEX_MALFORMED_BRANCH_REASON)
  }
  patches.push({
    op: 'set',
    path: toWirePath(intermediatePath.slice(0, missingIndex + 1)),
    value: valueForWire,
  })
}

function lexBranchDestinationForStatement(
  working: Row,
  parentStmt: LogicExtensionStatement | undefined,
  parentRow: Row | undefined,
  lane: LexBranchLane | undefined,
  rowForStmt: ReadonlyMap<LogicExtensionStatement, Row>,
): readonly (string | number)[] {
  if (parentStmt === undefined) {
    return ['statements']
  }
  const parent = parentRow ?? rowForStmt.get(parentStmt)
  const parentLoc = parent === undefined ? undefined : locateLexRow(working, parent)
  if (parent === undefined || parentLoc === undefined) {
    throw new LogicExtensionMoveRefusal(LEX_MALFORMED_DEFINITION_REASON)
  }
  if (lane === undefined) {
    throw new LogicExtensionMoveRefusal(LEX_MALFORMED_BRANCH_REASON)
  }
  const branch = lexBranchPathFor(parent, parentStmt, lane)
  return [...parentLoc.listPath, parentLoc.index, ...branch.path]
}

interface LexFinalPlacement {
  readonly parent: LogicExtensionStatement | undefined
  readonly lane: LexBranchLane | undefined
  readonly index: number
}

function collectLexPlacements(
  statements: readonly LogicExtensionStatement[],
  parent: LogicExtensionStatement | undefined,
  lane: LexBranchLane | undefined,
  out: Map<LogicExtensionStatement, LexFinalPlacement>,
): void {
  for (const [index, stmt] of statements.entries()) {
    out.set(stmt, { parent, lane, index })
    if (stmt.kind === 'if_else') {
      collectLexPlacements(stmt.thenStatements, stmt, 'then', out)
      collectLexPlacements(stmt.elseStatements, stmt, 'else', out)
    } else if (stmt.kind === 'while_loop') {
      collectLexPlacements(stmt.bodyStatements, stmt, 'body', out)
    }
  }
}

function collectOrderedLexStatements(
  statements: readonly LogicExtensionStatement[],
  out: LogicExtensionStatement[],
): void {
  for (const stmt of statements) {
    out.push(stmt)
    if (stmt.kind === 'if_else') {
      collectOrderedLexStatements(stmt.thenStatements, out)
      collectOrderedLexStatements(stmt.elseStatements, out)
    } else if (stmt.kind === 'while_loop') {
      collectOrderedLexStatements(stmt.bodyStatements, out)
    }
  }
}

interface LexCrossMoveState {
  readonly unmatched: Iterable<LexRawNode>
  readonly ctx: LexRebuildContext
  readonly working: Row
  readonly toWirePath: (path: readonly (string | number)[]) => readonly WirePathSegment[]
  readonly rowForStmt: Map<LogicExtensionStatement, Row>
  readonly placements: Map<LogicExtensionStatement, LexFinalPlacement>
  readonly orderedTyped: readonly LogicExtensionStatement[]
  readonly scalarEdits: Map<LogicExtensionStatement, readonly WirePatch[]>
  readonly patches: WirePatch[]
}

function assertLexRootArray(read: { readonly present: boolean; readonly value: unknown }): void {
  if (read.present && !Array.isArray(read.value)) {
    throw new LogicExtensionMoveRefusal(LEX_MALFORMED_DEFINITION_REASON)
  }
}

function decodeNativeLexStatements(
  raw: Row,
  rootPath: readonly WirePathSegment[],
  jsonSegment: { readonly jsonKey: string },
): unknown[] {
  const decodedRead = readWirePath(raw, [jsonSegment])
  if (!decodedRead.present || !record(decodedRead.value)) {
    throw new LogicExtensionMoveRefusal(LEX_MALFORMED_DEFINITION_REASON)
  }
  const decodedRoot = readWirePath(decodedRead.value, rootPath.slice(1))
  assertLexRootArray(decodedRoot)
  return decodedRoot.present ? (decodedRoot.value as unknown[]) : []
}

function decodeTopLevelLexStatements(raw: Row, rootPath: readonly WirePathSegment[]): unknown[] {
  const cloned = applyWirePatches(raw, [])
  const workingRead = readWirePath(cloned, rootPath)
  assertLexRootArray(workingRead)
  return workingRead.present ? (workingRead.value as unknown[]) : []
}

function decodeLexWorkingStatements(
  raw: Row,
  rootPath: readonly WirePathSegment[],
): { readonly statements: unknown[]; readonly jsonSegment?: { readonly jsonKey: string } } {
  assertLexRootArray(readWirePath(raw, rootPath))
  const firstSegment = rootPath[0]
  const jsonSegment =
    typeof firstSegment === 'object' && !Array.isArray(firstSegment)
      ? (firstSegment as { readonly jsonKey: string })
      : undefined
  if (jsonSegment !== undefined) {
    return {
      statements: decodeNativeLexStatements(raw, rootPath, jsonSegment),
      jsonSegment,
    }
  }
  return { statements: decodeTopLevelLexStatements(raw, rootPath) }
}

function prepareLexCrossMoveState(
  doc: LogicExtensionDoc,
  schema: FamilySchema,
  raw: Row,
  native: boolean,
): LexCrossMoveState | undefined {
  const field = fieldById(schema, 'statements')
  const rootPath = schemaFieldPath(field, raw)
  if (!doc.statements.length || !lexRootIntermediatesValid(raw, rootPath)) {
    return undefined
  }
  const decoded = decodeLexWorkingStatements(raw, rootPath)
  const working: Row = { statements: decoded.statements }
  const jsonSegment = decoded.jsonSegment
  const toWirePath = (path: readonly (string | number)[]): readonly WirePathSegment[] =>
    jsonSegment === undefined ? [...path] : [jsonSegment, ...path]
  const rawScan: LexRawScan = { nodes: [], nextOcc: 0 }
  scanLexRawList(decoded.statements, 'root', rawScan)
  const available = lexOccurrences(rawScan.nodes, (node) => node.key)
  // Local list reconciliation cannot identify disambiguated rows, even for same-list edits.
  const repeatedKeys = rawScan.nodes.some((node) => available.get(node.key) !== node)
  const typedScan: LexTypedScan = { nodes: [], available, nextNew: 0 }
  scanLexTypedList(doc.statements, 'root', typedScan)
  const hasCrossMove = typedScan.nodes.some(
    (node) => node.matched !== undefined && node.matched.listId !== node.listId,
  )
  if (!hasCrossMove && !repeatedKeys) {
    return undefined
  }
  const ctx: LexRebuildContext = { schema, field, native }
  const rowForStmt = new Map<LogicExtensionStatement, Row>()
  const scalarEdits = new Map<LogicExtensionStatement, readonly WirePatch[]>()
  for (const node of typedScan.nodes) {
    if (node.matched === undefined) {
      continue
    }
    rowForStmt.set(node.stmt, node.matched.raw)
    scalarEdits.set(node.stmt, lexRowScalarEdits(node.matched, node.stmt, ctx))
  }
  const placements = new Map<LogicExtensionStatement, LexFinalPlacement>()
  collectLexPlacements(doc.statements, undefined, undefined, placements)
  const orderedTyped: LogicExtensionStatement[] = []
  collectOrderedLexStatements(doc.statements, orderedTyped)
  return {
    unmatched: available.values(),
    ctx,
    working,
    toWirePath,
    rowForStmt,
    placements,
    orderedTyped,
    scalarEdits,
    patches: [],
  }
}

function removeUnmatchedLexRows(state: LexCrossMoveState): void {
  for (const rawNode of state.unmatched) {
    const loc = locateLexRow(state.working, rawNode.raw)
    if (loc === undefined) {
      continue
    }
    const array = lexArrayAtPath(state.working, loc.listPath)
    if (array === undefined) {
      continue
    }
    array.splice(loc.index, 1)
    state.patches.push({ op: 'delete', path: state.toWirePath(loc.listPath), index: loc.index })
  }
}

function lexSameListPath(
  left: readonly (string | number)[],
  right: readonly (string | number)[],
): boolean {
  return left.length === right.length && left.every((segment, index) => segment === right[index])
}

function assertLexBranchPlacementAllowed(
  parentRow: Row | undefined,
  placement: LexFinalPlacement,
): void {
  if (parentRow === undefined || placement.parent === undefined || placement.lane === undefined) {
    return
  }
  const branch = lexBranchPathFor(parentRow, placement.parent, placement.lane)
  if (!branch.present && placement.index !== 0) {
    throw new LogicExtensionMoveRefusal(LEX_EMPTY_BRANCH_INDEX_REASON)
  }
}

function lexEnsuredDestinationArray(
  state: LexCrossMoveState,
  path: readonly (string | number)[],
): unknown[] {
  try {
    return ensureLexArrayAtPath(state.working, path)
  } catch {
    throw new LogicExtensionMoveRefusal(LEX_MALFORMED_BRANCH_REASON)
  }
}

function lexPlacementParentRow(
  state: LexCrossMoveState,
  placement: LexFinalPlacement,
): { readonly resolved: boolean; readonly row: Row | undefined } {
  if (placement.parent === undefined) {
    return { resolved: true, row: undefined }
  }
  const row = state.rowForStmt.get(placement.parent)
  return { resolved: row !== undefined, row }
}

function moveLexRowBetweenLists(state: LexCrossMoveState, stmt: LogicExtensionStatement): void {
  const row = state.rowForStmt.get(stmt)
  const placement = state.placements.get(stmt)
  if (row === undefined || placement === undefined) {
    return
  }
  const parent = lexPlacementParentRow(state, placement)
  if (!parent.resolved) {
    return
  }
  const destinationListPath = lexBranchDestinationForStatement(
    state.working,
    placement.parent,
    parent.row,
    placement.lane,
    state.rowForStmt,
  )
  const currentLoc = locateLexRow(state.working, row)
  if (currentLoc === undefined) {
    throw new LogicExtensionMoveRefusal(LEX_MALFORMED_DEFINITION_REASON)
  }
  if (lexSameListPath(currentLoc.listPath, destinationListPath)) {
    return
  }
  assertLexBranchPlacementAllowed(parent.row, placement)
  const sourceArray = lexArrayAtPath(state.working, currentLoc.listPath)
  if (sourceArray === undefined) {
    throw new LogicExtensionMoveRefusal(LEX_MALFORMED_DEFINITION_REASON)
  }
  ensureLexTransferIntermediate(state.working, destinationListPath, state.toWirePath, state.patches)
  sourceArray.splice(currentLoc.index, 1)
  const destinationAfterRemoval = lexBranchDestinationForStatement(
    state.working,
    placement.parent,
    parent.row,
    placement.lane,
    state.rowForStmt,
  )
  const destinationArray = lexEnsuredDestinationArray(state, destinationAfterRemoval)
  destinationArray.splice(0, 0, row)
  state.patches.push({
    op: 'transfer',
    fromPath: state.toWirePath(currentLoc.listPath),
    fromIndex: currentLoc.index,
    path: state.toWirePath(destinationAfterRemoval),
    index: 0,
  })
}

function insertLexNewRow(state: LexCrossMoveState, stmt: LogicExtensionStatement): void {
  const placement = state.placements.get(stmt)
  if (placement === undefined) {
    return
  }
  const parentRow = placement.parent ? state.rowForStmt.get(placement.parent) : undefined
  const destinationListPath = lexBranchDestinationForStatement(
    state.working,
    placement.parent,
    parentRow,
    placement.lane,
    state.rowForStmt,
  )
  const newRow = encodeLexStatement(stmt, state.ctx)
  let destinationArray: unknown[]
  try {
    destinationArray = ensureLexArrayAtPath(state.working, destinationListPath)
  } catch {
    throw new LogicExtensionMoveRefusal(LEX_MALFORMED_BRANCH_REASON)
  }
  destinationArray.splice(0, 0, newRow)
  state.rowForStmt.set(stmt, newRow)
  state.patches.push({
    op: 'insert',
    path: state.toWirePath(destinationListPath),
    index: 0,
    value: applyWirePatches(newRow, []),
  })
}

function reorderLexChildren(
  state: LexCrossMoveState,
  stmt: LogicExtensionStatement,
  row: Row,
  childRowPath: readonly (string | number)[],
): void {
  if (stmt.kind === 'if_else') {
    const lanes: readonly [string, readonly LogicExtensionStatement[]][] = [
      ['then', stmt.thenStatements],
      ['else', stmt.elseStatements],
    ]
    for (const [lane, child] of lanes) {
      if (child.length === 0) {
        continue
      }
      const branch = lexBranchPathFor(row, stmt, lane === 'then' ? 'then' : 'else')
      reorderLexList(state, [...childRowPath, ...branch.path], child)
    }
    return
  }
  if (stmt.kind === 'while_loop' && stmt.bodyStatements.length > 0) {
    const branch = lexBranchPathFor(row, stmt, 'body')
    reorderLexList(state, [...childRowPath, ...branch.path], stmt.bodyStatements)
  }
}

function nextLexIndex(array: readonly unknown[], start: number): number {
  for (let index = start; index < array.length; index++) {
    const candidate = array[index]
    if (record(candidate) && lexStatementKind(candidate.type ?? candidate.kind)) {
      return index
    }
  }
  return -1
}

function reorderLexList(
  state: LexCrossMoveState,
  listPath: readonly (string | number)[],
  typedList: readonly LogicExtensionStatement[],
): void {
  let nextIndex = 0
  for (const stmt of typedList) {
    const desiredRow = state.rowForStmt.get(stmt)
    const array = lexArrayAtPath(state.working, listPath)
    if (desiredRow === undefined || array === undefined) {
      throw new LogicExtensionMoveRefusal(LEX_MALFORMED_DEFINITION_REASON)
    }
    const targetIndex = nextLexIndex(array, nextIndex)
    nextIndex = targetIndex + 1
    const currentIndex = array.indexOf(desiredRow)
    if (targetIndex < 0 || currentIndex < 0) {
      throw new LogicExtensionMoveRefusal(LEX_MALFORMED_DEFINITION_REASON)
    }
    if (currentIndex === targetIndex) {
      continue
    }
    const [moved] = array.splice(currentIndex, 1)
    if (moved !== undefined) {
      array.splice(targetIndex, 0, moved)
    }
    state.patches.push({
      op: 'move',
      path: state.toWirePath(listPath),
      fromIndex: currentIndex,
      toIndex: targetIndex,
    })
  }
  for (const stmt of typedList) {
    const row = state.rowForStmt.get(stmt)
    const loc = row === undefined ? undefined : locateLexRow(state.working, row)
    if (row === undefined || loc === undefined) {
      throw new LogicExtensionMoveRefusal(LEX_MALFORMED_DEFINITION_REASON)
    }
    reorderLexChildren(state, stmt, row, [...loc.listPath, loc.index])
  }
}

function applyLexScalarEdits(state: LexCrossMoveState): void {
  for (const stmt of state.orderedTyped) {
    const edits = state.scalarEdits.get(stmt)
    if (edits === undefined || edits.length === 0) {
      continue
    }
    const row = state.rowForStmt.get(stmt)
    const loc = row === undefined ? undefined : locateLexRow(state.working, row)
    if (loc === undefined) {
      throw new LogicExtensionMoveRefusal(LEX_MALFORMED_DEFINITION_REASON)
    }
    const rowPath = [...loc.listPath, loc.index]
    for (const edit of edits) {
      const plainPath = toPlainLexPath(edit.path)
      if (plainPath === undefined) {
        throw new LogicExtensionMoveRefusal(LEX_MALFORMED_DEFINITION_REASON)
      }
      state.patches.push({
        ...edit,
        path: state.toWirePath([...rowPath, ...plainPath]),
      } as WirePatch)
    }
  }
}

function diffLogicExtensionCrossListMoves(
  doc: LogicExtensionDoc,
  schema: FamilySchema,
  raw: Row,
  native: boolean,
  headerEdits: readonly WirePatch[],
): readonly WirePatch[] | undefined {
  const state = prepareLexCrossMoveState(doc, schema, raw, native)
  if (state === undefined) {
    return undefined
  }
  // Visit parents before their children and siblings in destination order.
  for (const stmt of state.orderedTyped) {
    if (state.rowForStmt.has(stmt)) {
      moveLexRowBetweenLists(state, stmt)
    } else {
      insertLexNewRow(state, stmt)
    }
  }
  removeUnmatchedLexRows(state)
  reorderLexList(state, ['statements'], doc.statements)
  applyLexScalarEdits(state)
  const view: Row = { ...doc }
  const edits = [...headerEdits]
  for (const schemaField of schema.fields) {
    if (
      schemaField.id === 'statements' ||
      ['name', 'description', 'forms'].includes(schemaField.id) ||
      schemaField.codec === 'json-string'
    ) {
      continue
    }
    edits.push(...fieldEdits(schema, schemaField, raw, view, native))
  }
  return [...edits, ...state.patches]
}

/** Diff a typed component view against the original native leaves. @public */
export function diffComponentToPatches(doc: ComponentCodecDocument): readonly WirePatch[] {
  if (doc.kind === 'orchestration') {
    const headers = buildHeaderPatches(
      doc.rawSnapshot,
      doc.name,
      doc.description,
      doc.document.omwObjectName,
    )
    return diffOrchestrationToPatches({
      ...doc.document,
      name: headers.some((p) => p.path[0] === 'name') ? doc.name : doc.document.name,
      description: headers.some((p) => p.path[0] !== 'name')
        ? doc.description
        : doc.document.description,
    })
  }
  if (
    doc.kind === 'message' &&
    ('oncePerSubscriber' in doc || 'watchlistUDOName' in doc || 'scheduleUDOName' in doc)
  ) {
    throw new TypeError('Only notifications support subscription, watchlist and schedule settings.')
  }
  const schema = getFamilySchema(doc.kind)
  const raw = doc.rawSnapshot
  const edits = [...buildHeaderPatches(raw, doc.name, doc.description, doc.fallbackName ?? '')]
  const view: Row = { ...doc }
  const native = nativeShape(schema, raw)
  if (doc.kind === 'logic_extension') {
    const moved = diffLogicExtensionCrossListMoves(doc, schema, raw, native, edits)
    if (moved !== undefined) {
      return moved
    }
  }
  return finishComponentPatches(doc, schema, raw, view, native, edits)
}

function firstWrite(writes: Map<string, WirePatch>, patch: WirePatch): boolean {
  if (patch.op === 'set' || patch.op === 'clear') {
    const key = JSON.stringify(patch.path)
    const prior = writes.get(key)
    if (prior && changed(prior, patch)) {
      throw new TypeError('Conflicting changes to the same service field.')
    }
    if (prior) {
      return false
    }
    writes.set(key, patch)
  }
  return true
}

function finishComponentPatches(
  doc: Exclude<ComponentCodecDocument, { readonly kind: 'orchestration' }>,
  schema: FamilySchema,
  raw: Row,
  view: Row,
  native: boolean,
  edits: readonly WirePatch[],
): readonly WirePatch[] {
  if (doc.kind === 'form_request' && (doc.forms !== undefined || native)) {
    return [...edits, ...formEdits(schema, raw, view)]
  }
  const nextEdits = [...edits]
  const writes = new Map<string, WirePatch>()
  for (const field of schema.fields) {
    if (['name', 'description', 'forms'].includes(field.id) || field.codec === 'json-string') {
      continue
    }
    for (const patch of fieldEdits(schema, field, raw, view, native)) {
      if (firstWrite(writes, patch)) {
        nextEdits.push(patch)
      }
    }
  }
  return readWirePath(raw, ['serviceRequestSteps', 0]).present
    ? nextEdits
    : seedNewServiceRequest(schema, nextEdits)
}

function seedNewServiceRequest(schema: FamilySchema, edits: WirePatch[]): WirePatch[] {
  const seed = schema.fields.find((field) => field.containerSeed)?.containerSeed
  if (!seed || !edits.some((p) => p.path[0] === 'serviceRequestSteps')) {
    return edits
  }
  const fields = edits.filter(
    (p) => !(p.path.length === 3 && p.path[0] === 'serviceRequestSteps' && p.path[2] === 'type'),
  )
  return [{ op: 'set', path: ['serviceRequestSteps', 0, 'type'], value: seed.type }, ...fields]
}

/** Serialize by applying only the edits to the original snapshot. @public */
export function serializeComponentDocument(doc: ComponentCodecDocument): Record<string, unknown> {
  return applyWirePatches(doc.rawSnapshot, diffComponentToPatches(doc))
}

/** Studio metadata serializer. @public */
export const serializeStudioComponentMetadata: typeof serializeComponentDocument =
  serializeComponentDocument

/** Apply an explicit edit stack and read the resulting document. @public */
export function applyComponentPatches(
  componentId: StudioComponentId,
  rawSnapshot: Readonly<Record<string, unknown>>,
  patches: readonly WirePatch[],
  fallbackName = '',
): ComponentCodecDocument {
  return parseComponentDocument(componentId, applyWirePatches(rawSnapshot, patches), fallbackName)
}

/** Exact outgoing differences between two component views. @public */
export function diffComponentDocuments(
  before: ComponentCodecDocument,
  after: ComponentCodecDocument,
): readonly WireTreeDiffEntry[] {
  return diffWireTrees(serializeComponentDocument(before), serializeComponentDocument(after))
}
