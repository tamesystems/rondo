import {
  computeSourceFingerprint,
  parseOrchestrationMetadata,
  serializeOrchestrationMetadata,
  type OrchestrationDocument,
} from './graph-ir.ts'
import type { StudioComponentId } from './udo-catalog.ts'

// Lossless per-component codecs covering all 19 JD Edwards Orchestrator Studio component families.
//
// Invariant: every codec retains its immutable `rawSnapshot` and applies surgical baseline-diff
// patching onto native 9.2.26.2 nested structures (or legacy flat shapes), guaranteeing exact
// zero-delta no-op round-trips and minimal-patch edits across all 19 families.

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
  readonly interval?: number | undefined
  readonly intervalType?: string | undefined
  readonly intervalMinutes?: number | undefined
  readonly cronEnabled?: boolean | undefined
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
  readonly inputKeys?: readonly string[] | undefined
  readonly outputKeys?: readonly string[] | undefined
  readonly outbound?: boolean | undefined
  readonly thirdPartyAppId?: string | undefined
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
  readonly inputKeys?: readonly string[] | undefined
  readonly objectType?: string | undefined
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
  readonly forceUpdate?: boolean | undefined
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
  readonly isBlobTable?: boolean | undefined
  readonly blobTableName?: string | undefined
  readonly blobCrudOp?: string | undefined
  readonly blobColumnAlias?: string | undefined
  readonly blobFileName?: string | undefined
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
  readonly status?: string | undefined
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

function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalStringify(item)).join(',')}]`
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a.localeCompare(b),
  )
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalStringify(v)}`).join(',')}}`
}

function canonicalEqual(a: unknown, b: unknown): boolean {
  return canonicalStringify(a) === canonicalStringify(b)
}

function str(rec: Record<string, unknown>, key: string): string {
  const val = rec[key]
  return typeof val === 'string' ? val.trim() : ''
}

function optStr(rec: Record<string, unknown>, key: string): string | undefined {
  const val = str(rec, key)
  return val === '' ? undefined : val
}

function optBool(rec: Record<string, unknown>, key: string): boolean | undefined {
  const val = rec[key]
  return typeof val === 'boolean' ? val : undefined
}

function optFiniteNum(rec: Record<string, unknown>, key: string): number | undefined {
  const val = rec[key]
  if (typeof val === 'number' && Number.isFinite(val)) {
    return val
  }
  if (typeof val === 'string' && /^\d+$/.test(val.trim())) {
    return Number(val.trim())
  }
  return undefined
}

function readDesc(snap: Record<string, unknown>): string {
  return str(snap, 'shortDesc') || str(snap, 'description')
}

function readStringArray(raw: unknown): readonly string[] | undefined {
  if (!Array.isArray(raw)) {
    return undefined
  }
  return raw.filter((item): item is string => typeof item === 'string')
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

function firstSreqStep(
  snap: Readonly<Record<string, unknown>>,
): Record<string, unknown> | undefined {
  const steps = snap['serviceRequestSteps']
  if (!Array.isArray(steps) || steps.length === 0) {
    return undefined
  }
  const first: unknown = steps[0]
  return isPlainRecord(first) ? first : undefined
}

function ensureFirstSreqStep(
  base: Record<string, unknown>,
  defaultType: string,
): Record<string, unknown> {
  if (!Array.isArray(base['serviceRequestSteps']) || base['serviceRequestSteps'].length === 0) {
    const step: Record<string, unknown> = { type: defaultType }
    base['serviceRequestSteps'] = [step]
    return step
  }
  const steps = base['serviceRequestSteps'] as unknown[]
  const first = steps[0]
  if (isPlainRecord(first)) {
    return first
  }
  const step: Record<string, unknown> = { type: defaultType }
  steps[0] = step
  return step
}

function setOptIfChanged(
  target: Record<string, unknown>,
  key: string,
  next: unknown,
  prev: unknown,
  isNew: boolean,
): void {
  if ((isNew || next !== prev) && next !== undefined) {
    target[key] = next
  }
}

function setReqIfChanged(
  target: Record<string, unknown>,
  key: string,
  next: unknown,
  prev: unknown,
  isNew: boolean,
): void {
  if (isNew || next !== prev) {
    target[key] = next
  }
}

function anyFieldChanged(pairs: readonly (readonly [unknown, unknown])[]): boolean {
  return pairs.some(([next, prev]) => !canonicalEqual(next, prev))
}

function strOrNum(rec: Record<string, unknown>, key: string): string {
  const val = rec[key]
  if (typeof val === 'string') {
    return val.trim()
  }
  if (typeof val === 'number' && Number.isFinite(val)) {
    return String(val)
  }
  return ''
}

function ensureNestedObject(parent: Record<string, unknown>, key: string): Record<string, unknown> {
  const existing = parent[key]
  if (isPlainRecord(existing)) {
    return existing
  }
  const next: Record<string, unknown> = {}
  parent[key] = next
  return next
}

function applyHeaderOverlay(
  base: Record<string, unknown>,
  rawSnapshot: Readonly<Record<string, unknown>>,
  name: string,
  description: string,
  baseName: string,
  baseDesc: string,
): boolean {
  const isNew = Object.keys(rawSnapshot).length === 0
  if (isNew || name !== baseName) {
    base['name'] = name
  }
  if (isNew) {
    if (description !== '') {
      base['shortDesc'] = description
    }
    return true
  }
  if (description !== baseDesc) {
    if ('shortDesc' in rawSnapshot) {
      base['shortDesc'] = description
    } else {
      base['description'] = description
    }
  }
  return false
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

// ── Form Request (`SREQ/FORM_REQUEST`) ────────────────────────────────────────────────────────────

const FORM_ACTION_KEYS = new Set([
  'controlID',
  'controlId',
  'command',
  'action',
  'value',
  'input',
  'mappedTo',
  'title',
  'type',
])

const FORM_STEP_KEYS = new Set([
  'appOID',
  'version',
  'formTitle',
  'formMode',
  'bypassER',
  'returnControlIDs',
  'formActions',
])

function parseAppOid(
  appOID: string,
  explicitVersion: string,
): { readonly application: string; readonly formName: string; readonly version: string } {
  const parts = appOID.split('_').filter((p) => p !== '')
  return {
    application: parts[0] ?? '',
    formName: parts[1] ?? '',
    version: explicitVersion || parts[2] || 'ZJDE0001',
  }
}

function parseFormActionList(rawActions: unknown): readonly FormRequestAction[] {
  if (!Array.isArray(rawActions)) {
    return []
  }
  const actions: FormRequestAction[] = []
  for (const item of rawActions) {
    if (!isPlainRecord(item)) {
      continue
    }
    actions.push({
      controlId: str(item, 'controlID') || str(item, 'controlId'),
      command: str(item, 'action') || str(item, 'command') || 'SetControlValue',
      value: optStr(item, 'value'),
      input: optStr(item, 'input'),
      mappedTo: optStr(item, 'mappedTo'),
      title: optStr(item, 'title'),
      actionType: optStr(item, 'type'),
      extra: pickExtra(item, FORM_ACTION_KEYS),
    })
  }
  return actions
}

function parseFormStepModel(step: Record<string, unknown>): FormRequestStepModel {
  const appOID = str(step, 'appOID')
  const parts = parseAppOid(appOID, str(step, 'version'))
  return {
    appOID,
    application: parts.application,
    formName: parts.formName,
    version: parts.version,
    formTitle: optStr(step, 'formTitle'),
    formMode: optStr(step, 'formMode'),
    bypassER: optBool(step, 'bypassER'),
    returnControlIDs: optStr(step, 'returnControlIDs'),
    actions: parseFormActionList(step['formActions']),
    extra: pickExtra(step, FORM_STEP_KEYS),
  }
}

function parseNativeFormSteps(rawSteps: readonly unknown[]): readonly FormRequestStepModel[] {
  const forms: FormRequestStepModel[] = []
  for (const rawStep of rawSteps) {
    if (isPlainRecord(rawStep)) {
      forms.push(parseFormStepModel(rawStep))
    }
  }
  return forms
}

const EMPTY_FORM_STEP: FormRequestStepModel = {
  appOID: '',
  application: '',
  formName: '',
  version: 'ZJDE0001',
  actions: [],
  extra: {},
}

function buildNativeFormRequestDoc(
  snap: Record<string, unknown>,
  rawSteps: readonly unknown[],
  fallbackName: string,
): FormRequestDoc {
  const forms = parseNativeFormSteps(rawSteps)
  const first = forms[0] ?? EMPTY_FORM_STEP
  return {
    kind: 'form_request',
    name: str(snap, 'name') || fallbackName,
    description: readDesc(snap),
    application: first.application,
    formName: first.formName,
    version: first.version,
    formMode: first.formMode,
    bypassER: first.bypassER ?? optBool(snap, 'bypassER'),
    returnControlIDs: first.returnControlIDs,
    actions: first.actions,
    forms,
    sourceFingerprint: computeSourceFingerprint(snap),
    rawSnapshot: snap,
  }
}

function parseFormRequest(
  meta: Readonly<Record<string, unknown>>,
  fallbackName: string,
): FormRequestDoc {
  const snap = cloneRecord(meta)
  const rawSteps = snap['serviceRequestSteps']
  if (Array.isArray(rawSteps)) {
    return buildNativeFormRequestDoc(snap, rawSteps, fallbackName)
  }
  return {
    kind: 'form_request',
    name: str(snap, 'name') || fallbackName,
    description: readDesc(snap),
    application: str(snap, 'application'),
    formName: str(snap, 'formName'),
    version: str(snap, 'version') || 'ZJDE0001',
    formMode: optStr(snap, 'formMode'),
    bypassER: optBool(snap, 'bypassER'),
    returnControlIDs: optStr(snap, 'returnControlIDs'),
    actions: parseFormActionList(snap['formActions']),
    sourceFingerprint: computeSourceFingerprint(snap),
    rawSnapshot: snap,
  }
}

function serializeFormActionItem(
  a: FormRequestAction,
  nativeShape: boolean,
): Record<string, unknown> {
  return {
    ...a.extra,
    controlID: a.controlId,
    ...(nativeShape ? { action: a.command } : { command: a.command }),
    ...(a.value !== undefined ? { value: a.value } : {}),
    ...(a.input !== undefined ? { input: a.input } : {}),
    ...(a.mappedTo !== undefined ? { mappedTo: a.mappedTo } : {}),
    ...(a.title !== undefined ? { title: a.title } : {}),
    ...(a.actionType !== undefined ? { type: a.actionType } : {}),
  }
}

function buildAppOid(
  application: string,
  formName: string,
  version: string,
  hasSeparateVersion: boolean,
): string {
  const base = [application, formName].filter((s) => s !== '').join('_')
  if (hasSeparateVersion || version === '') {
    return base
  }
  return base !== '' ? `${base}_${version}` : version
}

function resolveStepAppOid(form: FormRequestStepModel, hasSeparateVersion: boolean): string {
  if (form.appOID !== '') {
    const parsed = parseAppOid(form.appOID, hasSeparateVersion ? form.version : '')
    if (parsed.application === form.application && parsed.formName === form.formName) {
      return form.appOID
    }
  }
  return buildAppOid(form.application, form.formName, form.version, hasSeparateVersion)
}

function serializeFormStepModel(
  form: FormRequestStepModel,
  prevStep: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const hasSeparateVersion = prevStep !== undefined && 'version' in prevStep
  const out: Record<string, unknown> = {
    ...prevStep,
    ...form.extra,
    type: str(prevStep ?? {}, 'type') || 'formRequest',
    appOID: resolveStepAppOid(form, hasSeparateVersion),
    formActions: form.actions.map((a) => serializeFormActionItem(a, true)),
  }
  if (hasSeparateVersion) {
    out['version'] = form.version
  }
  setOptIfChanged(out, 'formTitle', form.formTitle, undefined, true)
  setOptIfChanged(out, 'formMode', form.formMode, undefined, true)
  setOptIfChanged(out, 'bypassER', form.bypassER, undefined, true)
  setOptIfChanged(out, 'returnControlIDs', form.returnControlIDs, undefined, true)
  return out
}

function patchNativeFormRequest(
  base: Record<string, unknown>,
  doc: FormRequestDoc,
  baseline: FormRequestDoc,
  isNew: boolean,
): void {
  if (doc.forms !== undefined && !canonicalEqual(doc.forms, baseline.forms)) {
    const prevSteps = Array.isArray(base['serviceRequestSteps'])
      ? (base['serviceRequestSteps'] as unknown[])
      : []
    base['serviceRequestSteps'] = doc.forms.map((form, idx) =>
      serializeFormStepModel(form, isPlainRecord(prevSteps[idx]) ? prevSteps[idx] : undefined),
    )
    return
  }
  const appChanged =
    isNew ||
    anyFieldChanged([
      [doc.application, baseline.application],
      [doc.formName, baseline.formName],
      [doc.version, baseline.version],
    ])
  const metaChanged = anyFieldChanged([
    [doc.formMode, baseline.formMode],
    [doc.bypassER, baseline.bypassER],
    [doc.returnControlIDs, baseline.returnControlIDs],
  ])
  const actionsChanged = isNew || !canonicalEqual(doc.actions, baseline.actions)
  if (!appChanged && !metaChanged && !actionsChanged) {
    return
  }
  const step = ensureFirstSreqStep(base, 'formRequest')
  if (appChanged) {
    const hasSeparateVersion = 'version' in step
    step['appOID'] = buildAppOid(doc.application, doc.formName, doc.version, hasSeparateVersion)
    if (hasSeparateVersion) {
      step['version'] = doc.version
    }
  }
  setOptIfChanged(step, 'formMode', doc.formMode, baseline.formMode, false)
  setOptIfChanged(step, 'bypassER', doc.bypassER, baseline.bypassER, false)
  setOptIfChanged(step, 'returnControlIDs', doc.returnControlIDs, baseline.returnControlIDs, false)
  if (actionsChanged) {
    step['formActions'] = doc.actions.map((a) => serializeFormActionItem(a, true))
  }
}

function serializeFormRequest(doc: FormRequestDoc): Record<string, unknown> {
  const base = cloneRecord(doc.rawSnapshot)
  const baseline = parseFormRequest(doc.rawSnapshot, doc.name)
  const isNew = applyHeaderOverlay(
    base,
    doc.rawSnapshot,
    doc.name,
    doc.description,
    baseline.name,
    baseline.description,
  )
  if (isNew || Array.isArray(doc.rawSnapshot['serviceRequestSteps'])) {
    patchNativeFormRequest(base, doc, baseline, isNew)
    return base
  }
  setReqIfChanged(base, 'application', doc.application, baseline.application, false)
  setReqIfChanged(base, 'formName', doc.formName, baseline.formName, false)
  setReqIfChanged(base, 'version', doc.version, baseline.version, false)
  setOptIfChanged(base, 'formMode', doc.formMode, baseline.formMode, false)
  setOptIfChanged(base, 'bypassER', doc.bypassER, baseline.bypassER, false)
  setOptIfChanged(base, 'returnControlIDs', doc.returnControlIDs, baseline.returnControlIDs, false)
  if (!canonicalEqual(doc.actions, baseline.actions)) {
    base['formActions'] = doc.actions.map((a) => serializeFormActionItem(a, false))
  }
  return base
}

// ── Data Request (`SREQ/DATA_REQUEST`) ────────────────────────────────────────────────────────────

const FILTER_KEYS = new Set(['column', 'name', 'controlId', 'operator', 'value'])
const RETURN_FIELD_KEYS = new Set(['column', 'name', 'alias', 'aggregate', 'aggregation'])

function extractConditionValue(rawValue: unknown): string {
  if (typeof rawValue === 'string') {
    return rawValue
  }
  if (Array.isArray(rawValue)) {
    const parts: string[] = []
    for (const entry of rawValue) {
      if (typeof entry === 'string') {
        parts.push(entry)
      } else if (isPlainRecord(entry)) {
        const content = str(entry, 'content') || str(entry, 'value')
        if (content !== '') {
          parts.push(content)
        }
      }
    }
    return parts.join(',')
  }
  return ''
}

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
      column: str(item, 'controlId') || str(item, 'column') || str(item, 'name'),
      operator: str(item, 'operator') || 'EQUAL',
      value: extractConditionValue(item['value']),
      extra: pickExtra(item, FILTER_KEYS),
    })
  }
  return filters
}

function parseNativeDataRequestConditions(
  dr: Record<string, unknown>,
): readonly DataRequestFilter[] {
  const query = isPlainRecord(dr['query']) ? dr['query'] : undefined
  if (query === undefined) {
    return []
  }
  const filters: DataRequestFilter[] = []
  if (Array.isArray(query['condition'])) {
    filters.push(...parseDataRequestFilters(query['condition']))
  }
  if (Array.isArray(query['complexQuery'])) {
    for (const block of query['complexQuery']) {
      if (!isPlainRecord(block) || !isPlainRecord(block['query'])) {
        continue
      }
      filters.push(...parseDataRequestFilters(block['query']['condition']))
    }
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
      aggregate: optStr(item, 'aggregate') ?? optStr(item, 'aggregation'),
      extra: pickExtra(item, RETURN_FIELD_KEYS),
    })
  }
  return returnFields
}

function parseNativeDataRequestReturnFields(
  dr: Record<string, unknown>,
): readonly DataRequestReturnField[] {
  const out: DataRequestReturnField[] = []
  const seen = new Set<string>()
  const agg = isPlainRecord(dr['aggregation']) ? dr['aggregation'] : undefined
  if (agg !== undefined && Array.isArray(agg['aggregations'])) {
    for (const item of parseDataRequestReturnFields(agg['aggregations'])) {
      seen.add(item.column)
      out.push(item)
    }
  }
  const returnIds = str(dr, 'returnControlIDs')
  if (returnIds !== '') {
    for (const rawCol of returnIds.split(/[|,]/)) {
      const col = rawCol.trim()
      if (col !== '' && !seen.has(col)) {
        seen.add(col)
        out.push({ column: col, extra: {} })
      }
    }
  }
  return out
}

function isNativeAggregationDr(nativeDr: Record<string, unknown>): boolean {
  if (str(nativeDr, 'dataServiceType').toUpperCase() === 'AGGREGATION') {
    return true
  }
  const aggObj = isPlainRecord(nativeDr['aggregation']) ? nativeDr['aggregation'] : undefined
  return (
    aggObj !== undefined &&
    Array.isArray(aggObj['aggregations']) &&
    aggObj['aggregations'].length > 0
  )
}

function parseDataRequest(
  meta: Readonly<Record<string, unknown>>,
  fallbackName: string,
): DataRequestDoc {
  const snap = cloneRecord(meta)
  const step = firstSreqStep(snap)
  const nativeDr =
    step !== undefined && isPlainRecord(step['dataRequest']) ? step['dataRequest'] : undefined
  if (nativeDr !== undefined) {
    return {
      kind: 'data_request',
      name: str(snap, 'name') || fallbackName,
      description: readDesc(snap),
      targetName: str(nativeDr, 'targetName'),
      targetType: str(nativeDr, 'targetType').toLowerCase() === 'view' ? 'view' : 'table',
      actionType: isNativeAggregationDr(nativeDr) ? 'aggregation' : 'select',
      maxRecords: optFiniteNum(nativeDr, 'maxPageSize') ?? optFiniteNum(nativeDr, 'pageSize'),
      dataServiceType: optStr(nativeDr, 'dataServiceType'),
      returnControlIDs: optStr(nativeDr, 'returnControlIDs'),
      dataSetVariableName: optStr(nativeDr, 'dataSetVariableName'),
      countVariableName: optStr(nativeDr, 'countVariableName'),
      filters: parseNativeDataRequestConditions(nativeDr),
      returnFields: parseNativeDataRequestReturnFields(nativeDr),
      sourceFingerprint: computeSourceFingerprint(snap),
      rawSnapshot: snap,
    }
  }
  return {
    kind: 'data_request',
    name: str(snap, 'name') || fallbackName,
    description: readDesc(snap),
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

function patchNativeDrReturns(
  dr: Record<string, unknown>,
  doc: DataRequestDoc,
  baseline: DataRequestDoc,
): void {
  if (canonicalEqual(doc.returnFields, baseline.returnFields)) {
    return
  }
  const aggRows = doc.returnFields.filter((r) => r.aggregate !== undefined)
  if (aggRows.length > 0 || doc.actionType === 'aggregation') {
    const prevAgg = isPlainRecord(dr['aggregation']) ? dr['aggregation'] : {}
    dr['aggregation'] = {
      ...prevAgg,
      aggregations: doc.returnFields.map((r) => ({
        ...r.extra,
        column: r.column,
        aggregation: r.aggregate ?? 'COUNT',
      })),
    }
    return
  }
  dr['returnControlIDs'] = doc.returnFields.map((r) => r.column).join('|')
}

function patchNativeDataRequestFields(
  dr: Record<string, unknown>,
  doc: DataRequestDoc,
  baseline: DataRequestDoc,
  isNew: boolean,
): void {
  setReqIfChanged(dr, 'targetName', doc.targetName, baseline.targetName, isNew)
  setReqIfChanged(dr, 'targetType', doc.targetType, baseline.targetType, isNew)
  if (isNew || doc.actionType !== baseline.actionType) {
    dr['dataServiceType'] = doc.actionType === 'aggregation' ? 'AGGREGATION' : 'BROWSE'
  }
  if (doc.maxRecords !== baseline.maxRecords && doc.maxRecords !== undefined) {
    dr['maxPageSize'] =
      typeof dr['maxPageSize'] === 'string' ? String(doc.maxRecords) : doc.maxRecords
  }
  setOptIfChanged(dr, 'returnControlIDs', doc.returnControlIDs, baseline.returnControlIDs, false)
  setOptIfChanged(
    dr,
    'dataSetVariableName',
    doc.dataSetVariableName,
    baseline.dataSetVariableName,
    false,
  )
  setOptIfChanged(dr, 'countVariableName', doc.countVariableName, baseline.countVariableName, false)
  if (!canonicalEqual(doc.filters, baseline.filters)) {
    const query = isPlainRecord(dr['query']) ? dr['query'] : {}
    dr['query'] = {
      ...query,
      complexQuery: [
        {
          query: {
            matchType: 'MATCH_ALL',
            condition: doc.filters.map((f) => ({
              ...f.extra,
              controlId: f.column,
              operator: f.operator,
              value: [{ content: f.value, specialValueId: 'LITERAL' }],
            })),
          },
        },
      ],
    }
  }
  patchNativeDrReturns(dr, doc, baseline)
}

function serializeDataRequest(doc: DataRequestDoc): Record<string, unknown> {
  const base = cloneRecord(doc.rawSnapshot)
  const baseline = parseDataRequest(doc.rawSnapshot, doc.name)
  const isNew = applyHeaderOverlay(
    base,
    doc.rawSnapshot,
    doc.name,
    doc.description,
    baseline.name,
    baseline.description,
  )
  const prevStep = firstSreqStep(doc.rawSnapshot)
  if (isNew || (prevStep !== undefined && isPlainRecord(prevStep['dataRequest']))) {
    const changed =
      isNew ||
      anyFieldChanged([
        [doc.targetName, baseline.targetName],
        [doc.targetType, baseline.targetType],
        [doc.actionType, baseline.actionType],
        [doc.maxRecords, baseline.maxRecords],
        [doc.returnControlIDs, baseline.returnControlIDs],
        [doc.dataSetVariableName, baseline.dataSetVariableName],
        [doc.countVariableName, baseline.countVariableName],
        [doc.filters, baseline.filters],
        [doc.returnFields, baseline.returnFields],
      ])
    if (changed) {
      const step = ensureFirstSreqStep(base, 'dataRequest')
      patchNativeDataRequestFields(ensureNestedObject(step, 'dataRequest'), doc, baseline, isNew)
    }
    return base
  }
  setReqIfChanged(base, 'targetName', doc.targetName, baseline.targetName, false)
  setReqIfChanged(base, 'targetType', doc.targetType, baseline.targetType, false)
  setReqIfChanged(base, 'actionType', doc.actionType, baseline.actionType, false)
  setOptIfChanged(base, 'maxRecords', doc.maxRecords, baseline.maxRecords, false)
  if (!canonicalEqual(doc.filters, baseline.filters)) {
    base['filters'] = doc.filters.map((f) => ({
      ...f.extra,
      column: f.column,
      operator: f.operator,
      value: f.value,
    }))
  }
  if (!canonicalEqual(doc.returnFields, baseline.returnFields)) {
    base['returnFields'] = doc.returnFields.map((r) => ({
      ...r.extra,
      column: r.column,
      ...(r.alias !== undefined ? { alias: r.alias } : {}),
      ...(r.aggregate !== undefined ? { aggregate: r.aggregate } : {}),
    }))
  }
  return base
}

// ── Rule (`RULE`) ─────────────────────────────────────────────────────────────────────────────────

const CONDITION_KEYS = new Set(['left', 'operator', 'right', 'literal', 'type', 'value1', 'value2'])

function parseRuleConditionItem(item: Record<string, unknown>): RuleConditionSpec {
  const v1 = isPlainRecord(item['value1']) ? item['value1'] : undefined
  const v2 = isPlainRecord(item['value2']) ? item['value2'] : undefined
  return {
    left: v1 !== undefined ? str(v1, 'value') : str(item, 'left'),
    operator: str(item, 'operator') || '==',
    right: v2 !== undefined ? str(v2, 'value') : str(item, 'right'),
    literal: v2 !== undefined ? optBool(v2, 'literalValue') : optBool(item, 'literal'),
    conditionType: optStr(item, 'type'),
    value2Type: v2 !== undefined ? optStr(v2, 'type') : undefined,
    extra: pickExtra(item, CONDITION_KEYS),
  }
}

function parseRule(meta: Readonly<Record<string, unknown>>, fallbackName: string): RuleDoc {
  const snap = cloneRecord(meta)
  const rawConds = Array.isArray(snap['conditions']) ? snap['conditions'] : []
  const conditions: RuleConditionSpec[] = []
  for (const item of rawConds) {
    if (isPlainRecord(item)) {
      conditions.push(parseRuleConditionItem(item))
    }
  }
  const matchNorm = str(snap, 'matchType').toLowerCase().replaceAll('_', '')
  return {
    kind: 'rule',
    name: str(snap, 'name') || fallbackName,
    description: readDesc(snap),
    matchType: matchNorm === 'matchany' ? 'matchAny' : 'matchAll',
    conditions,
    customGroovy: optBool(snap, 'customGroovy'),
    groovyScript: optStr(snap, 'scriptBody') ?? optStr(snap, 'groovy'),
    scriptLanguage: optStr(snap, 'scriptLanguage'),
    sourceFingerprint: computeSourceFingerprint(snap),
    rawSnapshot: snap,
  }
}

function isNativeRuleSnapshot(raw: Readonly<Record<string, unknown>>): boolean {
  if ('scriptLanguage' in raw) {
    return true
  }
  const rawConds = raw['conditions']
  if (!Array.isArray(rawConds)) {
    return false
  }
  return rawConds.some(
    (c) => isPlainRecord(c) && (isPlainRecord(c['value1']) || isPlainRecord(c['value2'])),
  )
}

function serializeRuleCondition(
  c: RuleConditionSpec,
  nativeShape: boolean,
): Record<string, unknown> {
  if (nativeShape) {
    return {
      ...c.extra,
      operator: c.operator,
      ...(c.conditionType !== undefined ? { type: c.conditionType } : {}),
      value1: { value: c.left },
      value2: {
        value: c.right,
        ...(c.literal !== undefined ? { literalValue: c.literal } : {}),
        ...(c.value2Type !== undefined ? { type: c.value2Type } : {}),
      },
    }
  }
  return {
    ...c.extra,
    left: c.left,
    operator: c.operator,
    right: c.right,
    ...(c.literal !== undefined ? { literal: c.literal } : {}),
  }
}

function formatRuleMatchType(
  matchType: RuleDoc['matchType'],
  origMatch: string,
  isNew: boolean,
): string {
  const usesUpper = origMatch === 'MATCH_ALL' || origMatch === 'MATCH_ANY' || isNew
  if (!usesUpper) {
    return matchType
  }
  return matchType === 'matchAny' ? 'MATCH_ANY' : 'MATCH_ALL'
}

function serializeRule(doc: RuleDoc): Record<string, unknown> {
  const base = cloneRecord(doc.rawSnapshot)
  const baseline = parseRule(doc.rawSnapshot, doc.name)
  const isNew = applyHeaderOverlay(
    base,
    doc.rawSnapshot,
    doc.name,
    doc.description,
    baseline.name,
    baseline.description,
  )
  const nativeShape = isNew || isNativeRuleSnapshot(doc.rawSnapshot)
  if (isNew || doc.matchType !== baseline.matchType) {
    base['matchType'] = formatRuleMatchType(doc.matchType, str(base, 'matchType'), isNew)
  }
  setOptIfChanged(base, 'customGroovy', doc.customGroovy, baseline.customGroovy, false)
  setOptIfChanged(base, 'scriptBody', doc.groovyScript, baseline.groovyScript, false)
  setOptIfChanged(base, 'scriptLanguage', doc.scriptLanguage, baseline.scriptLanguage, false)
  if (isNew || !canonicalEqual(doc.conditions, baseline.conditions)) {
    base['conditions'] = doc.conditions.map((c) => serializeRuleCondition(c, nativeShape))
  }
  return base
}

// ── Custom Request (`SREQ/CUSTOM`) ────────────────────────────────────────────────────────────────

function parseCustomRequest(
  meta: Readonly<Record<string, unknown>>,
  fallbackName: string,
): CustomRequestDoc {
  const snap = cloneRecord(meta)
  const step = firstSreqStep(snap)
  if (step !== undefined) {
    const lang = optStr(step, 'scriptLanguage')
    return {
      kind: 'custom_request',
      name: str(snap, 'name') || fallbackName,
      description: readDesc(snap),
      scriptType: lang?.toLowerCase() === 'java' ? 'java' : 'groovy',
      scriptBody: typeof step['groovyMethod'] === 'string' ? step['groovyMethod'] : '',
      className: optStr(step, 'objectName') ?? optStr(step, 'className'),
      scriptLanguage: lang,
      objectName: optStr(step, 'objectName'),
      functionName: optStr(step, 'functionName'),
      dataStructureName: optStr(step, 'dataStructureName'),
      sourceFingerprint: computeSourceFingerprint(snap),
      rawSnapshot: snap,
    }
  }
  return {
    kind: 'custom_request',
    name: str(snap, 'name') || fallbackName,
    description: readDesc(snap),
    scriptType: str(snap, 'scriptType').toLowerCase() === 'java' ? 'java' : 'groovy',
    scriptBody: typeof snap['scriptBody'] === 'string' ? snap['scriptBody'] : str(snap, 'groovy'),
    className: optStr(snap, 'className'),
    sourceFingerprint: computeSourceFingerprint(snap),
    rawSnapshot: snap,
  }
}

function patchNativeCustomRequest(
  base: Record<string, unknown>,
  doc: CustomRequestDoc,
  baseline: CustomRequestDoc,
  isNew: boolean,
): void {
  const changed =
    isNew ||
    anyFieldChanged([
      [doc.scriptType, baseline.scriptType],
      [doc.scriptBody, baseline.scriptBody],
      [doc.className, baseline.className],
      [doc.scriptLanguage, baseline.scriptLanguage],
      [doc.objectName, baseline.objectName],
      [doc.functionName, baseline.functionName],
      [doc.dataStructureName, baseline.dataStructureName],
    ])
  if (!changed) {
    return
  }
  const step = ensureFirstSreqStep(base, 'customServiceRequest')
  if (
    isNew ||
    doc.scriptLanguage !== baseline.scriptLanguage ||
    doc.scriptType !== baseline.scriptType
  ) {
    step['scriptLanguage'] = doc.scriptLanguage ?? doc.scriptType
  }
  setReqIfChanged(step, 'groovyMethod', doc.scriptBody, baseline.scriptBody, isNew)
  if (doc.objectName !== baseline.objectName && doc.objectName !== undefined) {
    step['objectName'] = doc.objectName
  } else {
    setOptIfChanged(step, 'objectName', doc.className, baseline.className, false)
  }
  setOptIfChanged(step, 'functionName', doc.functionName, baseline.functionName, false)
  setOptIfChanged(
    step,
    'dataStructureName',
    doc.dataStructureName,
    baseline.dataStructureName,
    false,
  )
}

function serializeCustomRequest(doc: CustomRequestDoc): Record<string, unknown> {
  const base = cloneRecord(doc.rawSnapshot)
  const baseline = parseCustomRequest(doc.rawSnapshot, doc.name)
  const isNew = applyHeaderOverlay(
    base,
    doc.rawSnapshot,
    doc.name,
    doc.description,
    baseline.name,
    baseline.description,
  )
  if (isNew || firstSreqStep(doc.rawSnapshot) !== undefined) {
    patchNativeCustomRequest(base, doc, baseline, isNew)
    return base
  }
  setReqIfChanged(base, 'scriptType', doc.scriptType, baseline.scriptType, false)
  setReqIfChanged(base, 'scriptBody', doc.scriptBody, baseline.scriptBody, false)
  setOptIfChanged(base, 'className', doc.className, baseline.className, false)
  return base
}

// ── Connector (`SREQ/CONNECTOR`) ──────────────────────────────────────────────────────────────────

const CONNECTOR_TYPES = new Set(['rest', 'orchestration', 'ftp', 'database', 'openApi'])

function normalizeConnectorType(raw: string): ConnectorDoc['connectorType'] {
  if (CONNECTOR_TYPES.has(raw)) {
    return raw as ConnectorDoc['connectorType']
  }
  const upper = raw.toUpperCase()
  if (upper.includes('ORCH') || upper === 'LOCAL' || upper === 'NOTIFICATION') {
    return 'orchestration'
  }
  if (upper.includes('FTP')) {
    return 'ftp'
  }
  if (upper.includes('DB') || upper.includes('DATA')) {
    return 'database'
  }
  if (upper.includes('OPENAPI') || upper.includes('SWAGGER')) {
    return 'openApi'
  }
  return 'rest'
}

function readConnectorBodyTemplate(cr: Record<string, unknown>): string | undefined {
  if (typeof cr['messageBody'] === 'string') {
    return cr['messageBody']
  }
  return typeof cr['jsoncontentBody'] === 'string' ? cr['jsoncontentBody'] : undefined
}

function buildNativeConnectorDoc(
  snap: Record<string, unknown>,
  cr: Record<string, unknown>,
  fallbackName: string,
): ConnectorDoc {
  const rawType = str(cr, 'connectionType') || str(cr, 'endpointType')
  return {
    kind: 'connector',
    name: str(snap, 'name') || fallbackName,
    description: readDesc(snap),
    connectorType: normalizeConnectorType(rawType),
    connectionName: str(cr, 'connectionKey') || str(cr, 'connectionName'),
    httpMethod: str(cr, 'httpMethod') || 'POST',
    endpointPath: str(cr, 'endpoint') || str(cr, 'endpointOMWObjectName'),
    bodyTemplate: readConnectorBodyTemplate(cr),
    endpointOMWObjectName: optStr(cr, 'endpointOMWObjectName'),
    endpointType: optStr(cr, 'endpointType'),
    fireAndForget: optBool(cr, 'fireAndForget'),
    groovyScript: typeof cr['groovyScript'] === 'string' ? cr['groovyScript'] : undefined,
    sourceFingerprint: computeSourceFingerprint(snap),
    rawSnapshot: snap,
  }
}

function parseConnector(
  meta: Readonly<Record<string, unknown>>,
  fallbackName: string,
): ConnectorDoc {
  const snap = cloneRecord(meta)
  const step = firstSreqStep(snap)
  const cr =
    step !== undefined && isPlainRecord(step['connectorRequest'])
      ? step['connectorRequest']
      : undefined
  if (cr !== undefined) {
    return buildNativeConnectorDoc(snap, cr, fallbackName)
  }
  return {
    kind: 'connector',
    name: str(snap, 'name') || fallbackName,
    description: readDesc(snap),
    connectorType: normalizeConnectorType(str(snap, 'connectorType')),
    connectionName: str(snap, 'connectionName'),
    httpMethod: str(snap, 'httpMethod') || 'POST',
    endpointPath: str(snap, 'endpointPath') || str(snap, 'uri'),
    bodyTemplate: typeof snap['bodyTemplate'] === 'string' ? snap['bodyTemplate'] : undefined,
    sourceFingerprint: computeSourceFingerprint(snap),
    rawSnapshot: snap,
  }
}

function patchNativeConnectorRequest(
  base: Record<string, unknown>,
  doc: ConnectorDoc,
  baseline: ConnectorDoc,
  isNew: boolean,
): void {
  const changed =
    isNew ||
    anyFieldChanged([
      [doc.connectorType, baseline.connectorType],
      [doc.connectionName, baseline.connectionName],
      [doc.httpMethod, baseline.httpMethod],
      [doc.endpointPath, baseline.endpointPath],
      [doc.bodyTemplate, baseline.bodyTemplate],
      [doc.endpointOMWObjectName, baseline.endpointOMWObjectName],
      [doc.fireAndForget, baseline.fireAndForget],
      [doc.groovyScript, baseline.groovyScript],
    ])
  if (!changed) {
    return
  }
  const step = ensureFirstSreqStep(base, 'connectorRequest')
  const cr = ensureNestedObject(step, 'connectorRequest')
  setReqIfChanged(cr, 'connectionType', doc.connectorType, baseline.connectorType, isNew)
  setReqIfChanged(cr, 'connectionKey', doc.connectionName, baseline.connectionName, isNew)
  setReqIfChanged(cr, 'httpMethod', doc.httpMethod, baseline.httpMethod, isNew)
  setReqIfChanged(cr, 'endpoint', doc.endpointPath, baseline.endpointPath, isNew)
  if (doc.bodyTemplate !== baseline.bodyTemplate && doc.bodyTemplate !== undefined) {
    const bodyKey =
      'jsoncontentBody' in cr && !('messageBody' in cr) ? 'jsoncontentBody' : 'messageBody'
    cr[bodyKey] = doc.bodyTemplate
  }
  setOptIfChanged(
    cr,
    'endpointOMWObjectName',
    doc.endpointOMWObjectName,
    baseline.endpointOMWObjectName,
    false,
  )
  setOptIfChanged(cr, 'fireAndForget', doc.fireAndForget, baseline.fireAndForget, false)
  setOptIfChanged(cr, 'groovyScript', doc.groovyScript, baseline.groovyScript, false)
}

function serializeConnector(doc: ConnectorDoc): Record<string, unknown> {
  const base = cloneRecord(doc.rawSnapshot)
  const baseline = parseConnector(doc.rawSnapshot, doc.name)
  const isNew = applyHeaderOverlay(
    base,
    doc.rawSnapshot,
    doc.name,
    doc.description,
    baseline.name,
    baseline.description,
  )
  const prevStep = firstSreqStep(doc.rawSnapshot)
  if (isNew || (prevStep !== undefined && isPlainRecord(prevStep['connectorRequest']))) {
    patchNativeConnectorRequest(base, doc, baseline, isNew)
    return base
  }
  setReqIfChanged(base, 'connectorType', doc.connectorType, baseline.connectorType, false)
  setReqIfChanged(base, 'connectionName', doc.connectionName, baseline.connectionName, false)
  setReqIfChanged(base, 'httpMethod', doc.httpMethod, baseline.httpMethod, false)
  setReqIfChanged(base, 'endpointPath', doc.endpointPath, baseline.endpointPath, false)
  setOptIfChanged(base, 'bodyTemplate', doc.bodyTemplate, baseline.bodyTemplate, false)
  return base
}

// ── Message (`SREQ/MESSAGE`) vs Notification (`NTF`) ─────────────────────────────────────────────

function getNativeMessageExt(
  snap: Readonly<Record<string, unknown>>,
): Record<string, unknown> | undefined {
  const step = firstSreqStep(snap)
  if (step === undefined || !isPlainRecord(step['messageRequest'])) {
    return undefined
  }
  const details = step['messageRequest']['messageDetails']
  if (!isPlainRecord(details) || !isPlainRecord(details['send_message_ext'])) {
    return undefined
  }
  return details['send_message_ext']
}

function parseMessageRequest(
  meta: Readonly<Record<string, unknown>>,
  fallbackName: string,
): NotificationDoc {
  const snap = cloneRecord(meta)
  const ext = getNativeMessageExt(snap)
  if (ext !== undefined) {
    const shortcut = isPlainRecord(ext['shortcut']) ? ext['shortcut'] : {}
    return {
      kind: 'message',
      name: str(snap, 'name') || fallbackName,
      description: readDesc(snap),
      subject: str(ext, 'subject'),
      body: typeof ext['message_text'] === 'string' ? ext['message_text'] : '',
      shortcutApp: optStr(shortcut, 'application'),
      shortcutForm: optStr(shortcut, 'form_name'),
      shortcutVersion: optStr(shortcut, 'version'),
      sourceFingerprint: computeSourceFingerprint(snap),
      rawSnapshot: snap,
    }
  }
  const shortcut = isPlainRecord(snap['shortcut']) ? snap['shortcut'] : {}
  return {
    kind: 'message',
    name: str(snap, 'name') || fallbackName,
    description: readDesc(snap),
    subject: str(snap, 'subject'),
    body: typeof snap['body'] === 'string' ? snap['body'] : '',
    shortcutApp: optStr(shortcut, 'appId') ?? optStr(snap, 'shortcutApp'),
    shortcutForm: optStr(shortcut, 'formId') ?? optStr(snap, 'shortcutForm'),
    shortcutVersion: optStr(shortcut, 'version') ?? optStr(snap, 'shortcutVersion'),
    actionable: optBool(snap, 'actionable'),
    sourceFingerprint: computeSourceFingerprint(snap),
    rawSnapshot: snap,
  }
}

function readRawStringProp(rec: Record<string, unknown>, key: string): string {
  const val = rec[key]
  return typeof val === 'string' ? val : ''
}

function isNativeNotificationSnapshot(snap: Readonly<Record<string, unknown>>): boolean {
  return 'messageSubject' in snap || 'messageBody' in snap || 'oncePerSubscriber' in snap
}

function parseNotification(
  meta: Readonly<Record<string, unknown>>,
  fallbackName: string,
): NotificationDoc {
  const snap = cloneRecord(meta)
  const shortcut = isPlainRecord(snap['shortcut']) ? snap['shortcut'] : {}
  const hasNative = isNativeNotificationSnapshot(snap)
  return {
    kind: 'notification',
    name: str(snap, 'name') || fallbackName,
    description: readDesc(snap),
    subject: hasNative ? str(snap, 'messageSubject') : str(snap, 'subject'),
    body: readRawStringProp(snap, hasNative ? 'messageBody' : 'body'),
    shortcutApp:
      optStr(shortcut, 'application') ?? optStr(shortcut, 'appId') ?? optStr(snap, 'shortcutApp'),
    shortcutForm:
      optStr(shortcut, 'form_name') ?? optStr(shortcut, 'formId') ?? optStr(snap, 'shortcutForm'),
    shortcutVersion: optStr(shortcut, 'version') ?? optStr(snap, 'shortcutVersion'),
    actionable: optBool(snap, 'actionable'),
    oncePerSubscriber: optBool(snap, 'oncePerSubscriber'),
    watchlistUDOName: optStr(snap, 'watchlistUDOName'),
    scheduleUDOName: optStr(snap, 'scheduleUDOName'),
    sourceFingerprint: computeSourceFingerprint(snap),
    rawSnapshot: snap,
  }
}

function patchShortcutRecord(
  parent: Record<string, unknown>,
  doc: NotificationDoc,
  nativeKeys: boolean,
): void {
  const prev = isPlainRecord(parent['shortcut']) ? parent['shortcut'] : {}
  const appKey = nativeKeys ? 'application' : 'appId'
  const formKey = nativeKeys ? 'form_name' : 'formId'
  parent['shortcut'] = {
    ...prev,
    ...(doc.shortcutApp !== undefined ? { [appKey]: doc.shortcutApp } : {}),
    ...(doc.shortcutForm !== undefined ? { [formKey]: doc.shortcutForm } : {}),
    ...(doc.shortcutVersion !== undefined ? { version: doc.shortcutVersion } : {}),
  }
}

function hasShortcutChanged(doc: NotificationDoc, baseline: NotificationDoc): boolean {
  return anyFieldChanged([
    [doc.shortcutApp, baseline.shortcutApp],
    [doc.shortcutForm, baseline.shortcutForm],
    [doc.shortcutVersion, baseline.shortcutVersion],
  ])
}

function serializeMessageRequest(doc: NotificationDoc): Record<string, unknown> {
  const base = cloneRecord(doc.rawSnapshot)
  const baseline = parseMessageRequest(doc.rawSnapshot, doc.name)
  const isNew = applyHeaderOverlay(
    base,
    doc.rawSnapshot,
    doc.name,
    doc.description,
    baseline.name,
    baseline.description,
  )
  const shortcutChanged = hasShortcutChanged(doc, baseline)
  if (isNew || getNativeMessageExt(doc.rawSnapshot) !== undefined) {
    if (
      isNew ||
      doc.subject !== baseline.subject ||
      doc.body !== baseline.body ||
      shortcutChanged
    ) {
      const step = ensureFirstSreqStep(base, 'messageRequest')
      const ext = ensureNestedObject(
        ensureNestedObject(ensureNestedObject(step, 'messageRequest'), 'messageDetails'),
        'send_message_ext',
      )
      setReqIfChanged(ext, 'subject', doc.subject, baseline.subject, isNew)
      setReqIfChanged(ext, 'message_text', doc.body, baseline.body, isNew)
      if (shortcutChanged) {
        patchShortcutRecord(ext, doc, true)
      }
    }
    return base
  }
  setReqIfChanged(base, 'subject', doc.subject, baseline.subject, false)
  setReqIfChanged(base, 'body', doc.body, baseline.body, false)
  setOptIfChanged(base, 'actionable', doc.actionable, baseline.actionable, false)
  if (shortcutChanged) {
    patchShortcutRecord(base, doc, false)
  }
  return base
}

function serializeNotification(doc: NotificationDoc): Record<string, unknown> {
  if (doc.kind === 'message') {
    return serializeMessageRequest(doc)
  }
  const base = cloneRecord(doc.rawSnapshot)
  const baseline = parseNotification(doc.rawSnapshot, doc.name)
  const isNew = applyHeaderOverlay(
    base,
    doc.rawSnapshot,
    doc.name,
    doc.description,
    baseline.name,
    baseline.description,
  )
  const isNative = isNew || isNativeNotificationSnapshot(doc.rawSnapshot)
  setReqIfChanged(
    base,
    isNative ? 'messageSubject' : 'subject',
    doc.subject,
    baseline.subject,
    isNew,
  )
  setReqIfChanged(base, isNative ? 'messageBody' : 'body', doc.body, baseline.body, isNew)
  setOptIfChanged(base, 'actionable', doc.actionable, baseline.actionable, false)
  setOptIfChanged(
    base,
    'oncePerSubscriber',
    doc.oncePerSubscriber,
    baseline.oncePerSubscriber,
    false,
  )
  setOptIfChanged(base, 'watchlistUDOName', doc.watchlistUDOName, baseline.watchlistUDOName, false)
  setOptIfChanged(base, 'scheduleUDOName', doc.scheduleUDOName, baseline.scheduleUDOName, false)
  if (hasShortcutChanged(doc, baseline)) {
    patchShortcutRecord(base, doc, isNative)
  }
  return base
}

// ── Logic Extension (`LEX`) ───────────────────────────────────────────────────────────────────────

const LEX_PARAM_KEYS = new Set(['name', 'dataType', 'type', 'ioType'])

function normalizeLexIoType(raw: string): LogicExtensionParam['ioType'] {
  const clean = raw.toLowerCase().trim()
  if (clean === 'out' || clean === 'output' || clean === 'o') {
    return 'out'
  }
  if (clean === 'both' || clean === 'inout' || clean === 'io') {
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

function extractLexMapVariable(item: Record<string, unknown>): string {
  const direct = str(item, 'variable') || str(item, 'value')
  if (direct !== '') {
    return direct
  }
  const obj = isPlainRecord(item['object']) ? item['object'] : undefined
  if (obj === undefined) {
    return ''
  }
  return str(obj, 'dict') || str(obj, 'value') || strOrNum(obj, 'id')
}

function parseLexFieldMaps(raw: unknown): readonly LogicExtensionFieldMap[] {
  if (!Array.isArray(raw)) {
    return []
  }
  const maps: LogicExtensionFieldMap[] = []
  for (const item of raw) {
    if (!isPlainRecord(item)) {
      continue
    }
    const column =
      str(item, 'column') || str(item, 'field') || str(item, 'param') || str(item, 'idItem')
    const variable = extractLexMapVariable(item)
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
  const params = isPlainRecord(item['parameters']) ? item['parameters'] : undefined
  const src = params ?? item
  return {
    id,
    kind: 'table_io',
    operation: normalizeLexTableOp(str(src, 'operation')),
    table: str(src, 'table') || str(src, 'targetName') || str(src, 'name') || 'F0101',
    where: parseLexFieldMaps(src['where']),
    mappings: parseLexFieldMaps(src['mappings'] ?? src['output']),
    label,
    extra: pickExtra(
      item,
      new Set([...LEX_STMT_COMMON_KEYS, 'operation', 'table', 'targetName', 'where', 'mappings']),
    ),
  }
}

function formatLexExprObj(raw: unknown): string {
  if (typeof raw === 'string') {
    return raw
  }
  if (!isPlainRecord(raw)) {
    return ''
  }
  return str(raw, 'dict') || str(raw, 'value') || str(raw, 'operation') || strOrNum(raw, 'id')
}

function extractNestedStatements(
  params: Record<string, unknown> | undefined,
  key: string,
): unknown {
  if (params === undefined) {
    return undefined
  }
  const block = params[key]
  return isPlainRecord(block) ? block['statements'] : undefined
}

function parseLexIfElseStmt(
  item: Record<string, unknown>,
  id: string,
  label: string | undefined,
): LogicExtensionStatement {
  const params = isPlainRecord(item['parameters']) ? item['parameters'] : undefined
  const rawThen =
    item['thenStatements'] ??
    item['then'] ??
    extractNestedStatements(params, 'if') ??
    params?.['statements']
  const rawElse = item['elseStatements'] ?? item['else'] ?? extractNestedStatements(params, 'else')
  const condition = str(item, 'condition') || formatLexExprObj(params?.['condition']) || 'true'
  return {
    id,
    kind: 'if_else',
    condition,
    thenStatements: parseLexStatements(rawThen, `${id}_t`),
    elseStatements: parseLexStatements(rawElse, `${id}_e`),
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
  const params = isPlainRecord(item['parameters']) ? item['parameters'] : undefined
  const rawBody = item['bodyStatements'] ?? item['body'] ?? params?.['statements']
  const condition =
    str(item, 'condition') ||
    (params !== undefined ? formatLexExprObj(params['condition']) : '') ||
    'Counter < 5'
  return {
    id,
    kind: 'while_loop',
    condition,
    bodyStatements: parseLexStatements(rawBody, `${id}_b`),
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
  const params = isPlainRecord(item['parameters']) ? item['parameters'] : undefined
  const src = params ?? item
  return {
    id,
    kind: 'business_function',
    bfnName: str(src, 'bfnName') || str(src, 'templateName') || 'B4200310',
    functionName: str(src, 'functionName') || str(src, 'name') || 'F4211FSBeginDoc',
    mappings: parseLexFieldMaps(src['mappings'] ?? src['input']),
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
  const params = isPlainRecord(item['parameters']) ? item['parameters'] : undefined
  const src = params ?? item
  const rawAct = (str(src, 'action') || str(src, 'operation')).toLowerCase()
  const action = rawAct === 'clear' || rawAct === 'length' ? rawAct : 'append'
  return {
    id,
    kind: 'array_op',
    arrayName: str(src, 'arrayName') || str(src, 'name') || 'Items',
    action,
    value: str(src, 'value'),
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
    message: str(item, 'message') || str(item, 'description'),
    label,
    extra: pickExtra(item, new Set([...LEX_STMT_COMMON_KEYS, 'level', 'message'])),
  }
}

function parseLexAssignStmt(
  item: Record<string, unknown>,
  id: string,
  label: string | undefined,
): LogicExtensionStatement {
  const params = isPlainRecord(item['parameters']) ? item['parameters'] : undefined
  const target =
    str(item, 'target') ||
    (params !== undefined ? formatLexExprObj(params['target']) : '') ||
    'Result'
  const expression =
    str(item, 'expression') ||
    (params !== undefined ? formatLexExprObj(params['source']) : '') ||
    '0'
  return {
    id,
    kind: 'assignment',
    target,
    expression,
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
  table: parseLexTableIoStmt,
  aggregate: parseLexTableIoStmt,
  aggregation: parseLexTableIoStmt,
  if_else: parseLexIfElseStmt,
  ifelse: parseLexIfElseStmt,
  if: parseLexIfElseStmt,
  while_loop: parseLexWhileStmt,
  while: parseLexWhileStmt,
  loop: parseLexWhileStmt,
  foreach: parseLexWhileStmt,
  business_function: parseLexBsfnStmt,
  businessfunction: parseLexBsfnStmt,
  bsfn: parseLexBsfnStmt,
  array_op: parseLexArrayStmt,
  array: parseLexArrayStmt,
  arrayfunction: parseLexArrayStmt,
  diagnostics: parseLexDiagStmt,
  diagnostic: parseLexDiagStmt,
  error: parseLexDiagStmt,
}

function parseLexStatement(
  item: Record<string, unknown>,
  fallbackId: string,
): LogicExtensionStatement {
  const id =
    str(item, 'id') ||
    (typeof item['lineNumber'] === 'number' ? `line_${item['lineNumber']}` : fallbackId)
  const rawKind = (str(item, 'kind') || str(item, 'type')).toLowerCase().replaceAll(/[\s-]/g, '')
  const label = optStr(item, 'label') ?? optStr(item, 'title') ?? optStr(item, 'description')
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

function parseLexDefinitionJson(raw: unknown): Record<string, unknown> | undefined {
  if (typeof raw !== 'string' || raw.trim() === '') {
    return undefined
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    return isPlainRecord(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

function parseLexParamsList(rawParams: readonly unknown[]): readonly LogicExtensionParam[] {
  const parameters: LogicExtensionParam[] = []
  for (const item of rawParams) {
    if (!isPlainRecord(item)) {
      continue
    }
    parameters.push({
      name: str(item, 'name') || str(item, 'dict'),
      dataType: str(item, 'dataType') || str(item, 'type') || 'String',
      ioType: normalizeLexIoType(str(item, 'ioType')),
      extra: pickExtra(item, LEX_PARAM_KEYS),
    })
  }
  return parameters
}

function parseLogicExtension(
  meta: Readonly<Record<string, unknown>>,
  fallbackName: string,
): LogicExtensionDoc {
  const snap = cloneRecord(meta)
  const nativeLex = parseLexDefinitionJson(snap['lexDefinition'])
  const rawParams =
    nativeLex !== undefined
      ? pickFirstArray(nativeLex, ['structure', 'parameters', 'inputTypes'])
      : pickFirstArray(snap, ['parameters', 'inputTypes'])
  const rawStatements = nativeLex !== undefined ? nativeLex['statements'] : snap['statements']
  const parameters = parseLexParamsList(rawParams)
  const statements = parseLexStatements(rawStatements, 'lex')
  return {
    kind: 'logic_extension',
    name: str(snap, 'name') || fallbackName,
    description: readDesc(snap),
    parameters,
    statements,
    statementCount: countLogicExtensionStatements(statements),
    sourceFingerprint: computeSourceFingerprint(snap),
    rawSnapshot: snap,
  }
}

function serializeLogicExtension(doc: LogicExtensionDoc): Record<string, unknown> {
  const base = cloneRecord(doc.rawSnapshot)
  const baseline = parseLogicExtension(doc.rawSnapshot, doc.name)
  const isNew = applyHeaderOverlay(
    base,
    doc.rawSnapshot,
    doc.name,
    doc.description,
    baseline.name,
    baseline.description,
  )
  const paramsChanged = !canonicalEqual(doc.parameters, baseline.parameters)
  const stmtsChanged = !canonicalEqual(doc.statements, baseline.statements)
  if (!isNew && !paramsChanged && !stmtsChanged) {
    return base
  }
  if (typeof doc.rawSnapshot['lexDefinition'] === 'string') {
    const parsedDef = parseLexDefinitionJson(doc.rawSnapshot['lexDefinition']) ?? {}
    if (paramsChanged) {
      parsedDef['structure'] = doc.parameters.map((p) => ({
        ...p.extra,
        name: p.name,
        dataType: p.dataType,
        ioType: p.ioType,
      }))
    }
    if (stmtsChanged) {
      parsedDef['statements'] = doc.statements.map(serializeLexStatement)
    }
    base['lexDefinition'] = JSON.stringify(parsedDef)
    return base
  }
  if (isNew || paramsChanged) {
    base['parameters'] = doc.parameters.map((p) => ({
      ...p.extra,
      name: p.name,
      dataType: p.dataType,
      ioType: p.ioType,
    }))
  }
  if (isNew || stmtsChanged) {
    base['statements'] = doc.statements.map(serializeLexStatement)
  }
  return base
}

// ── Report (`SREQ/REPORT`) ────────────────────────────────────────────────────────────────────────

function parseReportRequest(
  meta: Readonly<Record<string, unknown>>,
  fallbackName: string,
): ReportRequestDoc {
  const snap = cloneRecord(meta)
  const step = firstSreqStep(snap)
  const ube =
    step !== undefined && isPlainRecord(step['launchUBERequest'])
      ? step['launchUBERequest']
      : undefined
  if (ube !== undefined) {
    return {
      kind: 'report',
      name: str(snap, 'name') || fallbackName,
      description: readDesc(snap),
      reportName: str(ube, 'reportName'),
      reportVersion: str(ube, 'reportVersion') || 'XJDE0001',
      fireAndForget: optBool(ube, 'fireAndForget'),
      overrideJobQueue: optBool(ube, 'overrideJobQueue'),
      jobQueue: optStr(ube, 'jobQueue'),
      sourceFingerprint: computeSourceFingerprint(snap),
      rawSnapshot: snap,
    }
  }
  return {
    kind: 'report',
    name: str(snap, 'name') || fallbackName,
    description: readDesc(snap),
    reportName: str(snap, 'reportName') || str(snap, 'ubeName'),
    reportVersion: str(snap, 'reportVersion') || str(snap, 'version') || 'XJDE0001',
    fireAndForget: optBool(snap, 'fireAndForget'),
    overrideJobQueue: optBool(snap, 'overrideJobQueue'),
    jobQueue: optStr(snap, 'jobQueue'),
    sourceFingerprint: computeSourceFingerprint(snap),
    rawSnapshot: snap,
  }
}

function serializeReportRequest(doc: ReportRequestDoc): Record<string, unknown> {
  const base = cloneRecord(doc.rawSnapshot)
  const baseline = parseReportRequest(doc.rawSnapshot, doc.name)
  const isNew = applyHeaderOverlay(
    base,
    doc.rawSnapshot,
    doc.name,
    doc.description,
    baseline.name,
    baseline.description,
  )
  const prevStep = firstSreqStep(doc.rawSnapshot)
  const isNative = isNew || (prevStep !== undefined && isPlainRecord(prevStep['launchUBERequest']))
  const changed =
    isNew ||
    anyFieldChanged([
      [doc.reportName, baseline.reportName],
      [doc.reportVersion, baseline.reportVersion],
      [doc.fireAndForget, baseline.fireAndForget],
      [doc.overrideJobQueue, baseline.overrideJobQueue],
      [doc.jobQueue, baseline.jobQueue],
    ])
  if (!changed) {
    return base
  }
  const target = isNative
    ? ensureNestedObject(ensureFirstSreqStep(base, 'launchUBERequest'), 'launchUBERequest')
    : base
  setReqIfChanged(target, 'reportName', doc.reportName, baseline.reportName, isNew)
  setReqIfChanged(target, 'reportVersion', doc.reportVersion, baseline.reportVersion, isNew)
  setOptIfChanged(target, 'fireAndForget', doc.fireAndForget, baseline.fireAndForget, false)
  setOptIfChanged(
    target,
    'overrideJobQueue',
    doc.overrideJobQueue,
    baseline.overrideJobQueue,
    false,
  )
  setOptIfChanged(target, 'jobQueue', doc.jobQueue, baseline.jobQueue, false)
  return base
}

// ── Schedule (`SCHEDULE`) ─────────────────────────────────────────────────────────────────────────

function parseSchedule(meta: Readonly<Record<string, unknown>>, fallbackName: string): ScheduleDoc {
  const snap = cloneRecord(meta)
  return {
    kind: 'schedule',
    name: str(snap, 'name') || fallbackName,
    description: readDesc(snap),
    cronString: optStr(snap, 'cronString') ?? optStr(snap, 'cron'),
    interval: optFiniteNum(snap, 'interval'),
    intervalType: optStr(snap, 'intervalType'),
    intervalMinutes: optFiniteNum(snap, 'intervalMinutes'),
    cronEnabled: optBool(snap, 'cronEnabled'),
    orchestrationName: optStr(snap, 'orchestrationName'),
    sourceFingerprint: computeSourceFingerprint(snap),
    rawSnapshot: snap,
  }
}

function serializeSchedule(doc: ScheduleDoc): Record<string, unknown> {
  const base = cloneRecord(doc.rawSnapshot)
  const baseline = parseSchedule(doc.rawSnapshot, doc.name)
  const isNew = applyHeaderOverlay(
    base,
    doc.rawSnapshot,
    doc.name,
    doc.description,
    baseline.name,
    baseline.description,
  )
  setOptIfChanged(base, 'cronString', doc.cronString, baseline.cronString, isNew)
  setOptIfChanged(base, 'interval', doc.interval, baseline.interval, isNew)
  setOptIfChanged(base, 'intervalType', doc.intervalType, baseline.intervalType, isNew)
  setOptIfChanged(base, 'intervalMinutes', doc.intervalMinutes, baseline.intervalMinutes, isNew)
  setOptIfChanged(base, 'cronEnabled', doc.cronEnabled, baseline.cronEnabled, isNew)
  setOptIfChanged(
    base,
    'orchestrationName',
    doc.orchestrationName,
    baseline.orchestrationName,
    isNew,
  )
  return base
}

// ── Connection (`CONNECTIONS`) ────────────────────────────────────────────────────────────────────

function parseConnection(
  meta: Readonly<Record<string, unknown>>,
  fallbackName: string,
): ConnectionDoc {
  const snap = cloneRecord(meta)
  return {
    kind: 'connection',
    name: str(snap, 'name') || fallbackName,
    description: readDesc(snap),
    connectionType: str(snap, 'connectionType') || 'REST',
    endpoint: str(snap, 'endpoint') || str(snap, 'uri'),
    environment: optStr(snap, 'environment'),
    softCodingKey: optStr(snap, 'softCodingKey'),
    sourceFingerprint: computeSourceFingerprint(snap),
    rawSnapshot: snap,
  }
}

function serializeConnection(doc: ConnectionDoc): Record<string, unknown> {
  const base = cloneRecord(doc.rawSnapshot)
  const baseline = parseConnection(doc.rawSnapshot, doc.name)
  const isNew = applyHeaderOverlay(
    base,
    doc.rawSnapshot,
    doc.name,
    doc.description,
    baseline.name,
    baseline.description,
  )
  if (isNew || doc.connectionType !== baseline.connectionType) {
    base['connectionType'] = doc.connectionType
  }
  if (isNew || doc.endpoint !== baseline.endpoint) {
    base['endpoint'] = doc.endpoint
  }
  if ((isNew || doc.environment !== baseline.environment) && doc.environment !== undefined) {
    base['environment'] = doc.environment
  }
  if ((isNew || doc.softCodingKey !== baseline.softCodingKey) && doc.softCodingKey !== undefined) {
    base['softCodingKey'] = doc.softCodingKey
  }
  return base
}

// ── Cross Reference (`XREF`) ──────────────────────────────────────────────────────────────────────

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
    description: readDesc(snap),
    crossReferenceType: str(snap, 'crossReferenceType') || 'STATIC',
    objectType: optStr(snap, 'objectType'),
    inputKeys: readStringArray(snap['inputKeys']),
    outputKeys: readStringArray(snap['outputKeys']),
    outbound: optBool(snap, 'outbound'),
    thirdPartyAppId: optStr(snap, 'thirdPartyAppId'),
    mappings,
    sourceFingerprint: computeSourceFingerprint(snap),
    rawSnapshot: snap,
  }
}

function serializeCrossReference(doc: CrossReferenceDoc): Record<string, unknown> {
  const base = cloneRecord(doc.rawSnapshot)
  const baseline = parseCrossReference(doc.rawSnapshot, doc.name)
  const isNew = applyHeaderOverlay(
    base,
    doc.rawSnapshot,
    doc.name,
    doc.description,
    baseline.name,
    baseline.description,
  )
  const isNative = isNew || 'inputKeys' in doc.rawSnapshot || 'outputKeys' in doc.rawSnapshot
  if (!isNative) {
    setReqIfChanged(
      base,
      'crossReferenceType',
      doc.crossReferenceType,
      baseline.crossReferenceType,
      false,
    )
  }
  setOptIfChanged(base, 'objectType', doc.objectType, baseline.objectType, isNew)
  if (
    doc.inputKeys !== undefined &&
    (isNew || !canonicalEqual(doc.inputKeys, baseline.inputKeys))
  ) {
    base['inputKeys'] = [...doc.inputKeys]
  }
  if (
    doc.outputKeys !== undefined &&
    (isNew || !canonicalEqual(doc.outputKeys, baseline.outputKeys))
  ) {
    base['outputKeys'] = [...doc.outputKeys]
  }
  setOptIfChanged(base, 'outbound', doc.outbound, baseline.outbound, isNew)
  setOptIfChanged(base, 'thirdPartyAppId', doc.thirdPartyAppId, baseline.thirdPartyAppId, isNew)
  if (!isNative && !canonicalEqual(doc.mappings, baseline.mappings)) {
    base['mappings'] = doc.mappings.map((m) => ({
      ...m.extra,
      inputKey: m.inputKey,
      outputValue: m.outputValue,
    }))
  }
  return base
}

// ── White List (`WLST`) ───────────────────────────────────────────────────────────────────────────

function parseWhiteList(
  meta: Readonly<Record<string, unknown>>,
  fallbackName: string,
): WhiteListDoc {
  const snap = cloneRecord(meta)
  const inputKeys = readStringArray(snap['inputKeys'])
  const rawEntries = readStringArray(snap['entries'])
  return {
    kind: 'whitelist',
    name: str(snap, 'name') || fallbackName,
    description: readDesc(snap),
    entries: rawEntries ?? inputKeys ?? [],
    inputKeys,
    objectType: optStr(snap, 'objectType'),
    sourceFingerprint: computeSourceFingerprint(snap),
    rawSnapshot: snap,
  }
}

function serializeWhiteList(doc: WhiteListDoc): Record<string, unknown> {
  const base = cloneRecord(doc.rawSnapshot)
  const baseline = parseWhiteList(doc.rawSnapshot, doc.name)
  const isNew = applyHeaderOverlay(
    base,
    doc.rawSnapshot,
    doc.name,
    doc.description,
    baseline.name,
    baseline.description,
  )
  const isNative = isNew || 'inputKeys' in doc.rawSnapshot
  if ((isNew || doc.objectType !== baseline.objectType) && doc.objectType !== undefined) {
    base['objectType'] = doc.objectType
  }
  if (isNative) {
    if (doc.inputKeys !== undefined && !canonicalEqual(doc.inputKeys, baseline.inputKeys)) {
      base['inputKeys'] = [...doc.inputKeys]
    } else if (isNew || !canonicalEqual(doc.entries, baseline.entries)) {
      base['inputKeys'] = [...doc.entries]
    }
    return base
  }
  if (!canonicalEqual(doc.entries, baseline.entries)) {
    base['entries'] = [...doc.entries]
  }
  return base
}

// ── Watchlist Request (`SREQ/WATCHLISTS`) ─────────────────────────────────────────────────────────

function parseWatchlistRequest(
  meta: Readonly<Record<string, unknown>>,
  fallbackName: string,
): WatchlistRequestDoc {
  const snap = cloneRecord(meta)
  const step = firstSreqStep(snap)
  const wl =
    step !== undefined && isPlainRecord(step['watchlistRequest'])
      ? step['watchlistRequest']
      : undefined
  if (wl !== undefined) {
    return {
      kind: 'watchlist_request',
      name: str(snap, 'name') || fallbackName,
      description: readDesc(snap),
      watchlistId: str(wl, 'watchlistObjectName') || str(wl, 'watchlistName'),
      forceUpdate: optBool(wl, 'forceUpdate'),
      application: optStr(wl, 'application'),
      formName: optStr(wl, 'formName'),
      version: optStr(wl, 'version'),
      sourceFingerprint: computeSourceFingerprint(snap),
      rawSnapshot: snap,
    }
  }
  return {
    kind: 'watchlist_request',
    name: str(snap, 'name') || fallbackName,
    description: readDesc(snap),
    watchlistId: str(snap, 'watchlistId') || str(snap, 'watchlistName'),
    forceUpdate: optBool(snap, 'forceUpdate'),
    application: optStr(snap, 'application'),
    formName: optStr(snap, 'formName'),
    version: optStr(snap, 'version'),
    sourceFingerprint: computeSourceFingerprint(snap),
    rawSnapshot: snap,
  }
}

function serializeWatchlistRequest(doc: WatchlistRequestDoc): Record<string, unknown> {
  const base = cloneRecord(doc.rawSnapshot)
  const baseline = parseWatchlistRequest(doc.rawSnapshot, doc.name)
  const isNew = applyHeaderOverlay(
    base,
    doc.rawSnapshot,
    doc.name,
    doc.description,
    baseline.name,
    baseline.description,
  )
  const prevStep = firstSreqStep(doc.rawSnapshot)
  const isNative = isNew || (prevStep !== undefined && isPlainRecord(prevStep['watchlistRequest']))
  const changed =
    isNew ||
    anyFieldChanged([
      [doc.watchlistId, baseline.watchlistId],
      [doc.forceUpdate, baseline.forceUpdate],
      [doc.application, baseline.application],
      [doc.formName, baseline.formName],
      [doc.version, baseline.version],
    ])
  if (!changed) {
    return base
  }
  const target = isNative
    ? ensureNestedObject(ensureFirstSreqStep(base, 'watchlistRequest'), 'watchlistRequest')
    : base
  setReqIfChanged(
    target,
    isNative ? 'watchlistObjectName' : 'watchlistId',
    doc.watchlistId,
    baseline.watchlistId,
    isNew,
  )
  setOptIfChanged(target, 'forceUpdate', doc.forceUpdate, baseline.forceUpdate, false)
  setOptIfChanged(target, 'application', doc.application, baseline.application, false)
  setOptIfChanged(target, 'formName', doc.formName, baseline.formName, false)
  setOptIfChanged(target, 'version', doc.version, baseline.version, false)
  return base
}

// ── Attachment Request (`SREQ/ATTACHMENTS`) ───────────────────────────────────────────────────────

function parseBlobAttachmentStep(
  snap: Record<string, unknown>,
  step: Record<string, unknown>,
  details: Record<string, unknown>,
  fallbackName: string,
): AttachmentRequestDoc {
  const crudOp = optStr(details, 'crudOp')
  return {
    kind: 'attachment_request',
    name: str(snap, 'name') || fallbackName,
    description: readDesc(snap),
    structureName: str(details, 'tableName') || str(step, 'moStructure'),
    action: crudOp ?? (str(step, 'action') || 'list'),
    isBlobTable: true,
    blobTableName: optStr(details, 'tableName'),
    blobCrudOp: crudOp,
    blobColumnAlias: optStr(details, 'blobColumnAlias'),
    blobFileName: optStr(details, 'fileName'),
    sourceFingerprint: computeSourceFingerprint(snap),
    rawSnapshot: snap,
  }
}

function parseMoAttachmentStep(
  snap: Record<string, unknown>,
  step: Record<string, unknown>,
  fallbackName: string,
): AttachmentRequestDoc {
  return {
    kind: 'attachment_request',
    name: str(snap, 'name') || fallbackName,
    description: readDesc(snap),
    structureName: str(step, 'moStructure') || str(step, 'structureName'),
    action: str(step, 'action') || 'list',
    mediaObjectKey: optStr(step, 'moKey') ?? optStr(step, 'mediaObjectKey'),
    sourceFingerprint: computeSourceFingerprint(snap),
    rawSnapshot: snap,
  }
}

function parseAttachmentRequest(
  meta: Readonly<Record<string, unknown>>,
  fallbackName: string,
): AttachmentRequestDoc {
  const snap = cloneRecord(meta)
  const step = firstSreqStep(snap)
  if (step !== undefined) {
    const btd = isPlainRecord(step['blobTableDetails']) ? step['blobTableDetails'] : undefined
    return step['blobTable'] === true || btd !== undefined
      ? parseBlobAttachmentStep(snap, step, btd ?? {}, fallbackName)
      : parseMoAttachmentStep(snap, step, fallbackName)
  }
  return {
    kind: 'attachment_request',
    name: str(snap, 'name') || fallbackName,
    description: readDesc(snap),
    structureName: str(snap, 'structureName') || str(snap, 'moStructure'),
    action: str(snap, 'action') || 'list',
    mediaObjectKey: optStr(snap, 'mediaObjectKey'),
    sourceFingerprint: computeSourceFingerprint(snap),
    rawSnapshot: snap,
  }
}

function patchNativeBlobAttachmentStep(
  step: Record<string, unknown>,
  doc: AttachmentRequestDoc,
  baseline: AttachmentRequestDoc,
): void {
  step['blobTable'] = true
  const btd = ensureNestedObject(step, 'blobTableDetails')
  if (doc.blobTableName !== baseline.blobTableName && doc.blobTableName !== undefined) {
    btd['tableName'] = doc.blobTableName
  } else {
    setReqIfChanged(btd, 'tableName', doc.structureName, baseline.structureName, false)
  }
  if (doc.blobCrudOp !== baseline.blobCrudOp && doc.blobCrudOp !== undefined) {
    btd['crudOp'] = doc.blobCrudOp
  } else {
    setReqIfChanged(btd, 'crudOp', doc.action, baseline.action, false)
  }
  setOptIfChanged(btd, 'blobColumnAlias', doc.blobColumnAlias, baseline.blobColumnAlias, false)
  setOptIfChanged(btd, 'fileName', doc.blobFileName, baseline.blobFileName, false)
}

function serializeAttachmentRequest(doc: AttachmentRequestDoc): Record<string, unknown> {
  const base = cloneRecord(doc.rawSnapshot)
  const baseline = parseAttachmentRequest(doc.rawSnapshot, doc.name)
  const isNew = applyHeaderOverlay(
    base,
    doc.rawSnapshot,
    doc.name,
    doc.description,
    baseline.name,
    baseline.description,
  )
  const changed =
    isNew ||
    anyFieldChanged([
      [doc.structureName, baseline.structureName],
      [doc.action, baseline.action],
      [doc.mediaObjectKey, baseline.mediaObjectKey],
      [doc.isBlobTable, baseline.isBlobTable],
      [doc.blobTableName, baseline.blobTableName],
      [doc.blobCrudOp, baseline.blobCrudOp],
      [doc.blobColumnAlias, baseline.blobColumnAlias],
      [doc.blobFileName, baseline.blobFileName],
    ])
  if (!changed) {
    return base
  }
  if (isNew || firstSreqStep(doc.rawSnapshot) !== undefined) {
    const step = ensureFirstSreqStep(base, 'attachments')
    if (doc.isBlobTable === true || isPlainRecord(step['blobTableDetails'])) {
      patchNativeBlobAttachmentStep(step, doc, baseline)
      return base
    }
    setReqIfChanged(step, 'moStructure', doc.structureName, baseline.structureName, isNew)
    setReqIfChanged(step, 'action', doc.action, baseline.action, isNew)
    setOptIfChanged(step, 'moKey', doc.mediaObjectKey, baseline.mediaObjectKey, false)
    return base
  }
  setReqIfChanged(base, 'structureName', doc.structureName, baseline.structureName, false)
  setReqIfChanged(base, 'action', doc.action, baseline.action, false)
  setOptIfChanged(base, 'mediaObjectKey', doc.mediaObjectKey, baseline.mediaObjectKey, false)
  return base
}

// ── Workflow, Widget, JET Development ─────────────────────────────────────────────────────────────

function parseWorkflow(meta: Readonly<Record<string, unknown>>, fallbackName: string): WorkflowDoc {
  const snap = cloneRecord(meta)
  return {
    kind: 'workflow',
    name: str(snap, 'name') || fallbackName,
    description: readDesc(snap),
    processName: str(snap, 'processName') || str(snap, 'workflowName') || str(snap, 'name'),
    version: optStr(snap, 'version'),
    action: optStr(snap, 'action'),
    status: optStr(snap, 'status'),
    sourceFingerprint: computeSourceFingerprint(snap),
    rawSnapshot: snap,
  }
}

function serializeWorkflow(doc: WorkflowDoc): Record<string, unknown> {
  const base = cloneRecord(doc.rawSnapshot)
  const baseline = parseWorkflow(doc.rawSnapshot, doc.name)
  const isNew = applyHeaderOverlay(
    base,
    doc.rawSnapshot,
    doc.name,
    doc.description,
    baseline.name,
    baseline.description,
  )
  if ('processName' in doc.rawSnapshot || isNew) {
    setReqIfChanged(base, 'processName', doc.processName, baseline.processName, isNew)
  }
  setOptIfChanged(base, 'version', doc.version, baseline.version, isNew)
  setOptIfChanged(base, 'action', doc.action, baseline.action, isNew)
  setOptIfChanged(base, 'status', doc.status, baseline.status, isNew)
  return base
}

function parseWidget(meta: Readonly<Record<string, unknown>>, fallbackName: string): WidgetDoc {
  const snap = cloneRecord(meta)
  return {
    kind: 'widget',
    name: str(snap, 'name') || fallbackName,
    description: readDesc(snap),
    widgetType: str(snap, 'widgetType') || 'metric',
    orchestrationName: optStr(snap, 'orchestrationName'),
    refreshIntervalSeconds: optFiniteNum(snap, 'refreshIntervalSeconds'),
    sourceFingerprint: computeSourceFingerprint(snap),
    rawSnapshot: snap,
  }
}

function serializeWidget(doc: WidgetDoc): Record<string, unknown> {
  const base = cloneRecord(doc.rawSnapshot)
  const baseline = parseWidget(doc.rawSnapshot, doc.name)
  const isNew = applyHeaderOverlay(
    base,
    doc.rawSnapshot,
    doc.name,
    doc.description,
    baseline.name,
    baseline.description,
  )
  if (isNew || doc.widgetType !== baseline.widgetType) {
    base['widgetType'] = doc.widgetType
  }
  if (
    (isNew || doc.orchestrationName !== baseline.orchestrationName) &&
    doc.orchestrationName !== undefined
  ) {
    base['orchestrationName'] = doc.orchestrationName
  }
  if (
    (isNew || doc.refreshIntervalSeconds !== baseline.refreshIntervalSeconds) &&
    doc.refreshIntervalSeconds !== undefined
  ) {
    base['refreshIntervalSeconds'] = doc.refreshIntervalSeconds
  }
  return base
}

function parseJetDevelopment(
  meta: Readonly<Record<string, unknown>>,
  fallbackName: string,
): JetDevelopmentDoc {
  const snap = cloneRecord(meta)
  return {
    kind: 'jet_development',
    name: str(snap, 'name') || fallbackName,
    description: readDesc(snap),
    application: str(snap, 'application'),
    formName: optStr(snap, 'formName'),
    version: optStr(snap, 'version'),
    entryPoint: optStr(snap, 'entryPoint'),
    sourceFingerprint: computeSourceFingerprint(snap),
    rawSnapshot: snap,
  }
}

function serializeJetDevelopment(doc: JetDevelopmentDoc): Record<string, unknown> {
  const base = cloneRecord(doc.rawSnapshot)
  const baseline = parseJetDevelopment(doc.rawSnapshot, doc.name)
  const isNew = applyHeaderOverlay(
    base,
    doc.rawSnapshot,
    doc.name,
    doc.description,
    baseline.name,
    baseline.description,
  )
  if (isNew || doc.application !== baseline.application) {
    base['application'] = doc.application
  }
  if ((isNew || doc.formName !== baseline.formName) && doc.formName !== undefined) {
    base['formName'] = doc.formName
  }
  if ((isNew || doc.version !== baseline.version) && doc.version !== undefined) {
    base['version'] = doc.version
  }
  if ((isNew || doc.entryPoint !== baseline.entryPoint) && doc.entryPoint !== undefined) {
    base['entryPoint'] = doc.entryPoint
  }
  return base
}

// ── Family Dispatchers ────────────────────────────────────────────────────────────────────────────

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
  notification: parseNotification,
  message: parseMessageRequest,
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

/**
 * Alias of `parseComponentDocument` routing any Studio component family to its native parser.
 *
 * @public
 */
export function parseStudioComponentMetadata(
  componentId: StudioComponentId,
  metaData: Readonly<Record<string, unknown>>,
  fallbackName: string,
): ComponentCodecDocument {
  return parseComponentDocument(componentId, metaData, fallbackName)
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
  message: serializeMessageRequest,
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
 * routing each family to its dedicated encoder (never `serializeOrchestrationMetadata` for
 * non-orchestration families) and preserving every unknown vendor field verbatim.
 *
 * @public
 */
export function serializeComponentDocument(doc: ComponentCodecDocument): Record<string, unknown> {
  const serialize = COMPONENT_SERIALIZERS[doc.kind] as (
    value: ComponentCodecDocument,
  ) => Record<string, unknown>
  return serialize(doc)
}

/**
 * Alias of `serializeComponentDocument` routing any `ComponentCodecDocument` to its dedicated
 * family encoder.
 *
 * @public
 */
export function serializeStudioComponentMetadata(
  doc: ComponentCodecDocument,
): Record<string, unknown> {
  return serializeComponentDocument(doc)
}
