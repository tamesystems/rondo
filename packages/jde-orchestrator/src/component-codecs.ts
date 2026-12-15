import {
  computeSourceFingerprint,
  parseOrchestrationMetadata,
  diffOrchestrationToPatches,
  type OrchestrationDocument,
} from './graph-ir.ts'
import type { StudioComponentId } from './udo-catalog.ts'

import {
  applyWirePatch,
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
  readonly targetType: 'table' | 'view'
  readonly actionType: 'select' | 'aggregation'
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
  readonly matchType: 'matchAll' | 'matchAny'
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
  readonly scriptType: 'groovy' | 'java'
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
  readonly connectorType: 'rest' | 'orchestration' | 'ftp' | 'database' | 'openApi'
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
  readonly oncePerSubscriber?: boolean | undefined
  readonly watchlistUDOName?: string | undefined
  readonly scheduleUDOName?: string | undefined
  readonly sourceFingerprint: string
  readonly fallbackName?: string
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

function normalizeKind(value: string): string {
  const clean = (key: string) => key.toLowerCase().replaceAll(/[\s_-]/g, '')
  return (
    Object.keys(lexDiscriminators).find((kind) =>
      [kind, ...(lexDiscriminators[kind] ?? [])].some((k) => clean(k) === clean(value)),
    ) ?? 'assignment'
  )
}

function normalizedEnum(field: Spec, value: unknown): string {
  const raw = record(value) ? string(value.value) : ''
  const key = raw.toLowerCase().replaceAll('_', '')
  if (field.id === 'kind') {
    return normalizeKind(raw)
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
  if (/orch|^local$|^notification$/i.test(raw)) {
    return 'orchestration'
  }
  if (/ftp/i.test(raw)) {
    return 'ftp'
  }
  if (/db|data/i.test(raw)) {
    return 'database'
  }
  if (/openapi|swagger/i.test(raw)) {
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
  if (!Array.isArray(value)) {
    return string(value)
  }
  return value.map((v) => (record(v) ? string(v.content ?? v.value) : string(v))).join(',')
}

function inferredAction(schema: FamilySchema, raw: Row): string {
  if (!Array.isArray(raw.serviceRequestSteps)) {
    return ''
  }
  const aggregations = readSchemaField(schema, raw, 'returnFields')
  return rows(aggregations).length ? 'aggregation' : ''
}

function scalar(schema: FamilySchema, field: Spec, raw: Row): unknown {
  const value = readSchemaField(schema, raw, field.id)
  if (field.codec === 'open-enum' && (field.required || value !== undefined)) {
    return normalizedEnum(field, value)
  }
  if (field.id === 'value' && schema.componentId === 'data_request') {
    return conditionValue(raw.value)
  }
  return scalarValue(schema, field, raw, value)
}

function scalarValue(schema: FamilySchema, field: Spec, raw: Row, value: unknown): unknown {
  if (schema.componentId === 'data_request' && field.id === 'actionType' && value === undefined) {
    return inferredAction(schema, raw)
  }
  if (
    field.id === 'isBlobTable' &&
    value === undefined &&
    record(readWirePath(raw, ['serviceRequestSteps', 0, 'blobTableDetails']).value)
  ) {
    return true
  }
  if (value !== undefined || !field.required) {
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
  const type = kind ?? normalizeKind(string(raw.type ?? raw.kind))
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
  if (field.id !== 'where' && !(componentId === 'logic_extension' && field.id === 'mappings')) {
    result.extra = extraFields(schema, raw)
  }
  if (field.id === 'forms') {
    Object.assign(result, formParts(raw))
  }
  if (statementList(field)) {
    result.id = statementId(raw, index)
    result.kind = normalizeKind(string(raw.type ?? raw.kind))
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
    record(item) ? [viewRow(componentId, field, item, index)] : [],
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

function controlRows(ids: unknown, aggregates: Row[]): Row[] {
  const seen = new Set(aggregates.map((r) => r.column))
  const result: Row[] = []
  for (const id of string(ids).split(/[|,]/)) {
    const column = id.trim()
    if (!column || seen.has(column)) {
      continue
    }
    seen.add(column)
    result.push({ column, extra: {} })
  }
  return result
}

function exposeData(schema: FamilySchema, raw: Row, view: Row): void {
  const filter = fieldById(schema, 'filters')
  view.filters = filterPaths(raw, filter).flatMap((path) =>
    viewList(schema.componentId, filter, readWirePath(raw, path).value),
  )
  const aggregates = rows(view.returnFields)

  view.returnFields = [...aggregates, ...controlRows(view.returnControlIDs, aggregates)]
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
    view.statementCount = countLogicExtensionStatements(
      view.statements as LogicExtensionStatement[],
    )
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
  return text.split(',').map((part, i) => {
    const original = values[i]
    if (typeof original === 'string') {
      return part
    }
    if (!record(original)) {
      return { content: part, specialValueId: 'LITERAL' }
    }
    const key = 'value' in original && !('content' in original) ? 'value' : 'content'
    return { ...original, [key]: part }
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
  if (schema.componentId === 'data_request' && field.id === 'value' && Array.isArray(raw.value)) {
    return conditionEdits(raw.value, string(next))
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

function initialEdits(
  field: Spec,
  raw: Row,
  next: Row,
  inserting: boolean,
  native: boolean,
): WirePatch[] {
  const edits: WirePatch[] = []
  if (inserting && record(next.extra)) {
    for (const [key, value] of Object.entries(next.extra)) {
      edits.push({ op: 'set', path: [key], value })
    }
  }
  if (inserting && statementList(field) && next.kind === 'assignment') {
    edits.push({
      op: 'set',
      path: [native ? 'type' : 'kind'],
      value: native ? lexDiscriminators.assignment?.[0] : next.kind,
    })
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
  const edits = initialEdits(field, raw, next, inserting, native)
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

function listEdits(
  schema: FamilySchema,
  field: Spec,
  raw: Row,
  next: Row[],
  native: boolean,
  path = schemaFieldPath(field, raw),
): WirePatch[] {
  const identity = rowIdentity(field)
  const layout = { componentId: schema.componentId, fields: field.items ?? [] }
  return patchWireRows(path, readWirePath(raw, path).value, next, {
    key: (row) => string(row[identity?.id ?? 'id']),
    originalKey: (row, i) =>
      identity ? string(scalar(layout, identity, row)) : statementId(row, i),
    edit: (row, item, _i, inserting) => rowEdits(schema, field, row, item, native, inserting),
  })
}

function mergeActions(previous: Row[], flat: Row[], nested: Row[]): Row[] {
  if (!changed(flat, previous)) {
    return nested
  }
  if (!changed(nested, previous)) {
    return flat
  }
  return nested.map((row, i) => {
    const original = previous[i]
    const edit = flat[i]
    if (!original || !edit) {
      return row
    }
    const result = { ...row }
    for (const key of Object.keys(original)) {
      if (!changed(row[key], original[key])) {
        result[key] = edit[key]
      }
    }
    return result
  })
}

function hasFlatForm(view: Row): boolean {
  return flatForm.some((key) =>
    key === 'actions' ? rows(view.actions).length > 0 : view[key] !== undefined && view[key] !== '',
  )
}

function formEdits(schema: FamilySchema, raw: Row, view: Row): WirePatch[] {
  const field = fieldById(schema, 'forms')
  const forms = rows(view.forms)
  const previous = rows(raw.serviceRequestSteps)[0]
  if (!previous && !forms.length && hasFlatForm(view)) {
    return listEdits(schema, field, raw, [view], true)
  }
  if (!previous || !forms.length) {
    return listEdits(schema, field, raw, forms, true)
  }
  const original = viewRow(schema.componentId, field, previous, 0)
  const first = { ...forms[0] }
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
  return [...edits, ...listEdits(schema, field, raw, [first, ...forms.slice(1)], true)]
}

function dataFilterEdits(schema: FamilySchema, field: Spec, raw: Row, next: Row[]): WirePatch[] {
  const paths = filterPaths(raw, field)
  const patches: WirePatch[] = []
  let offset = 0
  for (const [i, path] of paths.entries()) {
    const count = rows(readWirePath(raw, path).value).length
    const end = i === paths.length - 1 ? next.length : offset + count
    patches.push(...listEdits(schema, field, raw, next.slice(offset, end), true, path))
    offset = end
  }
  return patches
}

function dataReturnEdits(schema: FamilySchema, field: Spec, raw: Row, next: Row[]): WirePatch[] {
  const path = schemaFieldPath(field, raw)
  const previous = rows(readWirePath(raw, path).value)
  const ids = readSchemaField(schema, raw, 'returnControlIDs')
  const controls = controlRows(ids, viewList(schema.componentId, field, previous))
  const aggregateCount = controls.length ? previous.length : next.length
  const split =
    previous.length || next.some((row) => row.aggregate !== undefined) ? aggregateCount : 0
  const patches = listEdits(schema, field, raw, next.slice(0, split), true, path)
  const columns = next.slice(split).map((row) => row.column)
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
  readonly byKey: Map<string, LexRawNode[]>
  nextOcc: number
}

interface LexTypedNode {
  readonly stmt: LogicExtensionStatement
  readonly listId: string
  readonly matched: LexRawNode | undefined
}

interface LexTypedScan {
  readonly nodes: LexTypedNode[]
  readonly byStmt: Map<LogicExtensionStatement, LexTypedNode>
  readonly queues: Map<string, LexRawNode[]>
  nextNew: number
}

interface LexRebuildContext {
  readonly schema: FamilySchema
  readonly field: Spec
  readonly native: boolean
  readonly byStmt: Map<LogicExtensionStatement, LexTypedNode>
}

type LexCrossMoveResult =
  | { readonly kind: 'none' }
  | { readonly kind: 'invalid'; readonly reason: string }
  | { readonly kind: 'moved'; readonly path: readonly WirePathSegment[]; readonly value: unknown }

type LexRowResult =
  | { readonly ok: true; readonly row: Row }
  | { readonly ok: false; readonly reason: string }

type LexRowsResult =
  | { readonly ok: true; readonly rows: readonly Row[] }
  | { readonly ok: false; readonly reason: string }

type LexBranchListResult =
  | {
      readonly ok: true
      readonly path: readonly WirePathSegment[]
      readonly value: unknown
      readonly present: boolean
    }
  | { readonly ok: false; readonly reason: string }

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
    const occ = scan.nextOcc
    scan.nextOcc += 1
    const key = statementId(item, index)
    const node: LexRawNode = { occ, key, raw: item, listId, index }
    scan.nodes.push(node)
    const group = scan.byKey.get(key)
    if (group) {
      group.push(node)
    } else {
      scan.byKey.set(key, [node])
    }
    const kind = normalizeKind(string(item['type'] ?? item['kind']))
    for (const branch of lexBranchFields(kind)) {
      const branchPath = schemaFieldPath(branch.spec, item)
      scanLexRawList(readWirePath(item, branchPath).value, `${occ}:${branch.lane}`, scan)
    }
  })
}

function takeLexRawMatch(
  key: string,
  expectedListId: string | undefined,
  scan: LexTypedScan,
): LexRawNode | undefined {
  const queue = scan.queues.get(key)
  if (!queue || queue.length === 0) {
    return undefined
  }
  const preferred =
    expectedListId === undefined ? 0 : queue.findIndex((node) => node.listId === expectedListId)
  return queue.splice(preferred >= 0 ? preferred : 0, 1)[0]
}

function scanLexTypedList(
  statements: readonly LogicExtensionStatement[],
  listId: string,
  expectedOldListId: string | undefined,
  scan: LexTypedScan,
): void {
  for (const stmt of statements) {
    const matched = takeLexRawMatch(stmt.id, expectedOldListId, scan)
    scan.nodes.push({ stmt, listId, matched })
    scan.byStmt.set(stmt, { stmt, listId, matched })
    const prefix = matched ? String(matched.occ) : `new:${scan.nextNew}`
    if (!matched) {
      scan.nextNew += 1
    }
    const childExpected = matched ? prefix : undefined
    if (stmt.kind === 'if_else') {
      scanLexTypedList(
        stmt.thenStatements,
        `${prefix}:then`,
        childExpected === undefined ? undefined : `${childExpected}:then`,
        scan,
      )
      scanLexTypedList(
        stmt.elseStatements,
        `${prefix}:else`,
        childExpected === undefined ? undefined : `${childExpected}:else`,
        scan,
      )
    } else if (stmt.kind === 'while_loop') {
      scanLexTypedList(
        stmt.bodyStatements,
        `${prefix}:body`,
        childExpected === undefined ? undefined : `${childExpected}:body`,
        scan,
      )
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

function editRawLexStatementRow(
  rawNode: LexRawNode,
  stmt: LogicExtensionStatement,
  ctx: LexRebuildContext,
): Row {
  const baseline = viewRow('logic_extension', ctx.field, rawNode.raw, rawNode.index)
  const next: Row = { ...(stmt as unknown as Row) }
  for (const branch of lexBranchFields(stmt.kind)) {
    const branchId = lexBranchFieldId(branch.lane)
    if (Object.hasOwn(baseline, branchId)) {
      next[branchId] = baseline[branchId]
    }
  }
  const edits = rowEdits(ctx.schema, ctx.field, rawNode.raw, next, ctx.native, false)
  return applyWirePatches(rawNode.raw, edits)
}

function buildLexListRows(
  typedList: readonly LogicExtensionStatement[],
  destinationExists: boolean,
  ctx: LexRebuildContext,
): LexRowsResult {
  const nextRows: Row[] = []
  let exists = destinationExists
  for (const [index, stmt] of typedList.entries()) {
    const node = ctx.byStmt.get(stmt)
    if (!node) {
      throw new Error('Logic Extension statement was not matched during move')
    }
    const moved = node.matched !== undefined && node.matched.listId !== node.listId
    if (moved && !exists && index !== 0) {
      return { ok: false, reason: LEX_EMPTY_BRANCH_INDEX_REASON }
    }
    const rebuilt = rebuildLexStatement(stmt, ctx)
    if (!rebuilt.ok) {
      return rebuilt
    }
    nextRows.push(rebuilt.row)
    if (!exists && index === 0) {
      exists = true
    }
  }
  return { ok: true, rows: nextRows }
}

function resolveLexBranchList(parentRow: Row, field: Spec): LexBranchListResult {
  const path = resolveLexBranchPath(field, parentRow)
  if (!path || !path.every((segment) => typeof segment === 'string')) {
    return { ok: false, reason: LEX_MALFORMED_BRANCH_REASON }
  }
  if (!lexIntermediatesValid(parentRow, path)) {
    return { ok: false, reason: LEX_MALFORMED_BRANCH_REASON }
  }
  const read = readWirePath(parentRow, path)
  if (read.present && !Array.isArray(read.value)) {
    return { ok: false, reason: LEX_MALFORMED_BRANCH_REASON }
  }
  return { ok: true, path, value: read.value, present: read.present }
}

function rebuildLexBranchList(
  parentRow: Row,
  field: Spec,
  typedList: readonly LogicExtensionStatement[],
  ctx: LexRebuildContext,
): LexRowResult {
  const resolved = resolveLexBranchList(parentRow, field)
  if (!resolved.ok) {
    return resolved
  }
  const built = buildLexListRows(typedList, resolved.present, ctx)
  if (!built.ok) {
    return built
  }
  const nextRows = built.rows
  if (!resolved.present && nextRows.length === 0) {
    return { ok: true, row: parentRow }
  }
  const rawList = resolved.value
  if (resolved.present && Array.isArray(rawList) && !diffWireTrees(rawList, nextRows).length) {
    return { ok: true, row: parentRow }
  }
  return {
    ok: true,
    row: applyWirePatch(parentRow, { op: 'set', path: resolved.path, value: nextRows }),
  }
}

function rebuildLexBranches(
  stmt: LogicExtensionStatement,
  parentRow: Row,
  ctx: LexRebuildContext,
): LexRowResult {
  let row = parentRow
  if (stmt.kind === 'if_else') {
    const lanes: readonly [LexBranchLane, readonly LogicExtensionStatement[]][] = [
      ['then', stmt.thenStatements],
      ['else', stmt.elseStatements],
    ]
    for (const [lane, typed] of lanes) {
      const field = lexBranchField(stmt.kind, lane)
      if (!field) {
        return { ok: false, reason: LEX_MALFORMED_BRANCH_REASON }
      }
      const updated = rebuildLexBranchList(row, field, typed, ctx)
      if (!updated.ok) {
        return updated
      }
      row = updated.row
    }
    return { ok: true, row }
  }
  if (stmt.kind === 'while_loop') {
    const field = lexBranchField(stmt.kind, 'body')
    if (!field) {
      return { ok: false, reason: LEX_MALFORMED_BRANCH_REASON }
    }
    return rebuildLexBranchList(row, field, stmt.bodyStatements, ctx)
  }
  return { ok: true, row }
}

function rebuildLexStatement(stmt: LogicExtensionStatement, ctx: LexRebuildContext): LexRowResult {
  const node = ctx.byStmt.get(stmt)
  if (!node) {
    throw new Error('Logic Extension statement was not matched during move')
  }
  const base = node.matched
    ? editRawLexStatementRow(node.matched, stmt, ctx)
    : encodeLexStatement(stmt, ctx)
  return rebuildLexBranches(stmt, base, ctx)
}

function rebuildLexRootList(
  statements: readonly LogicExtensionStatement[],
  rawRoot: unknown,
  present: boolean,
  ctx: LexRebuildContext,
): LexRowsResult {
  const built = buildLexListRows(statements, present, ctx)
  if (!built.ok) {
    return built
  }
  const nextRows = built.rows
  if (!present && nextRows.length === 0) {
    return { ok: false, reason: LEX_MALFORMED_DEFINITION_REASON }
  }
  if (present && Array.isArray(rawRoot) && !diffWireTrees(rawRoot, nextRows).length) {
    return { ok: false, reason: LEX_MALFORMED_DEFINITION_REASON }
  }
  return { ok: true, rows: nextRows }
}

function rebuildLexForCrossListMove(
  schema: FamilySchema,
  rawSnapshot: Row,
  statements: readonly LogicExtensionStatement[],
  native: boolean,
): LexCrossMoveResult {
  const field = fieldById(schema, 'statements')
  const rootPath = schemaFieldPath(field, rawSnapshot)
  const rootRead = readWirePath(rawSnapshot, rootPath)
  const rawScan: LexRawScan = { nodes: [], byKey: new Map(), nextOcc: 0 }
  scanLexRawList(
    rootRead.present && Array.isArray(rootRead.value) ? rootRead.value : [],
    'root',
    rawScan,
  )
  const queues = new Map<string, LexRawNode[]>()
  for (const [key, nodes] of rawScan.byKey.entries()) {
    queues.set(key, [...nodes])
  }
  const typedScan: LexTypedScan = { nodes: [], byStmt: new Map(), queues, nextNew: 0 }
  scanLexTypedList(statements, 'root', 'root', typedScan)
  const hasCrossMove = typedScan.nodes.some(
    (node) => node.matched !== undefined && node.matched.listId !== node.listId,
  )
  if (!hasCrossMove) {
    return { kind: 'none' }
  }
  if (!lexRootIntermediatesValid(rawSnapshot, rootPath)) {
    return { kind: 'invalid', reason: LEX_MALFORMED_DEFINITION_REASON }
  }
  if (rootRead.present && !Array.isArray(rootRead.value)) {
    return { kind: 'invalid', reason: LEX_MALFORMED_DEFINITION_REASON }
  }
  const ctx: LexRebuildContext = {
    schema,
    field,
    native,
    byStmt: typedScan.byStmt,
  }
  const rebuilt = rebuildLexRootList(statements, rootRead.value, rootRead.present, ctx)
  if (!rebuilt.ok) {
    return { kind: 'invalid', reason: rebuilt.reason }
  }
  return { kind: 'moved', path: rootPath, value: rebuilt.rows }
}

function diffLogicExtensionCrossListMoves(
  doc: LogicExtensionDoc,
  schema: FamilySchema,
  raw: Row,
  native: boolean,
  headerEdits: readonly WirePatch[],
): readonly WirePatch[] | undefined {
  const outcome = rebuildLexForCrossListMove(schema, raw, doc.statements, native)
  if (outcome.kind === 'none') {
    return undefined
  }
  if (outcome.kind === 'invalid') {
    throw new LogicExtensionMoveRefusal(outcome.reason)
  }
  const view: Row = { ...doc }
  const edits = [...headerEdits]
  for (const field of schema.fields) {
    if (
      field.id === 'statements' ||
      ['name', 'description', 'forms'].includes(field.id) ||
      field.codec === 'json-string'
    ) {
      continue
    }
    edits.push(...fieldEdits(schema, field, raw, view, native))
  }
  edits.push({ op: 'set', path: outcome.path, value: outcome.value })
  return edits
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
  for (const field of schema.fields) {
    if (['name', 'description', 'forms'].includes(field.id) || field.codec === 'json-string') {
      continue
    }
    nextEdits.push(...fieldEdits(schema, field, raw, view, native))
  }
  return Object.keys(raw).length ? nextEdits : seedNewServiceRequest(schema, nextEdits)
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
