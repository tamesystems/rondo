import type {
  StudioComponentId,
  StudioUdoSubtype,
  UdoDependencyRef,
  UdoLifecycleState,
} from './udo-catalog.ts'

// Lossless EnterpriseOne Orchestration Graph IR, round-trip serializer, schema-aware structural
// diff engine, and static preflight linter.
//
// Core invariant: every parsed OrchestrationDocument retains its immutable `rawSnapshot` and
// unknown fields (`extra`) on every step/input/output so serializing back to Studio `metaData`
// produces exact zero-delta no-op round-trips and never silently strips Oracle Tools fields.

/**
 * Normalized execution step kind inside an EnterpriseOne Orchestration.
 *
 * @public
 */
export type OrchestrationStepType =
  | 'ServiceRequest'
  | 'FormRequest'
  | 'DataRequest'
  | 'Connector'
  | 'Custom'
  | 'Report'
  | 'Message'
  | 'Rule'
  | 'Orchestration'
  | 'Notification'
  | 'LogicExtension'
  | 'Watchlist'
  | 'Attachment'
  | 'CrossReference'
  | 'WhiteList'
  | 'Pause'
  | 'Unknown'

/**
 * Native JD Edwards EnterpriseOne 9.2 wire step discriminator (`type` + optional `subType`).
 *
 * @public
 */
export interface NativeStepDiscriminator {
  readonly type: string
  readonly subType?: string | undefined
}

/**
 * Normalized parameter data type declared on an Orchestration input or output.
 *
 * @public
 */
export type OrchestrationDataType =
  | 'String'
  | 'Numeric'
  | 'Boolean'
  | 'Date'
  | 'Array'
  | 'Object'
  | 'File'
  | 'Unknown'

/**
 * Lossless input parameter descriptor on an `OrchestrationDocument`.
 *
 * @public
 */
export interface OrchestrationInputSpec {
  readonly name: string
  readonly type: OrchestrationDataType
  readonly defaultValue?: string | undefined
  readonly required?: boolean | undefined
  readonly format?: string | undefined
  readonly extra: Readonly<Record<string, unknown>>
}

/**
 * Lossless output mapping descriptor on an `OrchestrationDocument`.
 *
 * @public
 */
export interface OrchestrationOutputSpec {
  readonly name: string
  readonly source?: string | undefined
  readonly alias?: string | undefined
  readonly type?: OrchestrationDataType | undefined
  readonly extra: Readonly<Record<string, unknown>>
}

/**
 * Input transformation mapping wired into an `OrchestrationStepNode`.
 *
 * @public
 */
export interface StepTransformation {
  readonly input: string
  readonly mapFrom: string
  readonly defaultValue?: string | undefined
  readonly extra: Readonly<Record<string, unknown>>
}

/**
 * Lossless node in an Orchestration execution tree, including `Rule` true/false branches.
 *
 * @public
 */
export interface OrchestrationStepNode {
  readonly id: string
  readonly name: string
  readonly type: OrchestrationStepType
  readonly udoName?: string | undefined
  readonly description?: string | undefined
  readonly iterateOver?: string | undefined
  readonly continueOnError?: boolean | undefined
  readonly retryCount?: number | undefined
  readonly errorHandler?: string | undefined
  readonly transformations: readonly StepTransformation[]
  readonly trueActions: readonly OrchestrationStepNode[]
  readonly falseActions: readonly OrchestrationStepNode[]
  readonly extra: Readonly<Record<string, unknown>>
}

/**
 * Lossless intermediate representation (IR) of a JD Edwards EnterpriseOne Orchestration.
 * Retains `rawSnapshot` and item-level `extra` maps for lossless round-trip serialization.
 *
 * @public
 */
export interface OrchestrationDocument {
  readonly omwObjectName: string
  readonly name: string
  readonly description: string
  readonly productCode: string
  readonly category?: string | undefined
  readonly lifecycle: UdoLifecycleState
  readonly version?: string | undefined
  readonly stateful?: boolean | undefined
  readonly inputs: readonly OrchestrationInputSpec[]
  readonly outputs: readonly OrchestrationOutputSpec[]
  readonly steps: readonly OrchestrationStepNode[]
  /** Deterministic FNV-1a hex fingerprint of the original canonical wire snapshot. */
  readonly sourceFingerprint: string
  /** Immutable original Studio `metaData` object retained for lossless round-trip serialization. */
  readonly rawSnapshot: Readonly<Record<string, unknown>>
}

/**
 * Change classification emitted by `diffOrchestrationDocuments`.
 *
 * @public
 */
export type OrchestrationDiffKind = 'added' | 'removed' | 'changed' | 'reordered'

/**
 * Single structural change record emitted by `diffOrchestrationDocuments`.
 *
 * @public
 */
export interface OrchestrationDiffEntry {
  readonly kind: OrchestrationDiffKind
  readonly path: string
  readonly summary: string
  readonly before?: string | undefined
  readonly after?: string | undefined
}

/**
 * Severity level for static diagnostics returned by `lintOrchestrationDocument`.
 *
 * @public
 */
export type OrchestrationLintSeverity = 'error' | 'warning' | 'info'

/**
 * Single static preflight finding returned by `lintOrchestrationDocument`.
 *
 * @public
 */
export interface OrchestrationLintIssue {
  readonly code: string
  readonly severity: OrchestrationLintSeverity
  readonly path: string
  readonly message: string
}

/**
 * Contextual UDO identity overrides supplied when parsing Orchestration Studio `metaData`.
 *
 * @public
 */
export interface ParseOrchestrationOptions {
  readonly omwObjectName: string
  readonly name?: string | undefined
  readonly description?: string | undefined
  readonly productCode?: string | undefined
  readonly category?: string | undefined
  readonly lifecycle?: UdoLifecycleState | undefined
}

/** Native EnterpriseOne 9.2 orchestration step types. @public */
export type NativeWireStepType =
  | 'ServiceRequest'
  | 'Rule'
  | 'CrossReference'
  | 'WhiteList'
  | 'Orchestration'
  | 'Notification'
  | 'LogicExtension'
  | 'Pause'

/** Studio subtypes that identify concrete ServiceRequest steps. @public */
export type ServiceRequestWireSubType = Exclude<
  StudioUdoSubtype,
  'CONNECTION' | 'RULE' | 'WORKFLOW'
>

/** Wire identity, catalog binding and authoring policy for one normalized step kind. @public */
export interface StepKindSpec {
  readonly irType: Exclude<OrchestrationStepType, 'Unknown'>
  readonly wireType: NativeWireStepType
  readonly subType?: ServiceRequestWireSubType | undefined
  readonly aliases: readonly string[]
  readonly componentId: StudioComponentId | undefined
  readonly insertable: boolean
  readonly requiresResolution: boolean
}

/**
 * Canonical EnterpriseOne 9.2.26.2 step kinds in insertion order. The generic ServiceRequest
 * is an IR placeholder only. A concrete subtype is required on the wire.
 *
 * @public
 */
export const STEP_KIND_TABLE: readonly StepKindSpec[] = [
  {
    irType: 'DataRequest',
    wireType: 'ServiceRequest',
    subType: 'DATA_REQUEST',
    aliases: [],
    componentId: 'data_request',
    insertable: true,
    requiresResolution: false,
  },
  {
    irType: 'FormRequest',
    wireType: 'ServiceRequest',
    subType: 'FORM_REQUEST',
    aliases: [],
    componentId: 'form_request',
    insertable: true,
    requiresResolution: false,
  },
  {
    irType: 'Rule',
    wireType: 'Rule',
    aliases: [],
    componentId: 'rule',
    insertable: true,
    requiresResolution: false,
  },
  {
    irType: 'LogicExtension',
    wireType: 'LogicExtension',
    aliases: ['LEX'],
    componentId: 'logic_extension',
    insertable: true,
    requiresResolution: true,
  },
  {
    irType: 'Custom',
    wireType: 'ServiceRequest',
    subType: 'CUSTOM',
    aliases: ['CustomRequest', 'CUSTOM_REQUEST'],
    componentId: 'custom_request',
    insertable: true,
    requiresResolution: false,
  },
  {
    irType: 'Connector',
    wireType: 'ServiceRequest',
    subType: 'CONNECTOR',
    aliases: [],
    componentId: 'connector',
    insertable: true,
    requiresResolution: false,
  },
  {
    irType: 'Notification',
    wireType: 'Notification',
    aliases: [],
    componentId: 'notification',
    insertable: true,
    requiresResolution: false,
  },
  {
    irType: 'Report',
    wireType: 'ServiceRequest',
    subType: 'REPORT',
    aliases: [],
    componentId: 'report',
    insertable: true,
    requiresResolution: false,
  },
  {
    irType: 'Message',
    wireType: 'ServiceRequest',
    subType: 'MESSAGE',
    aliases: [],
    componentId: 'message',
    insertable: true,
    requiresResolution: false,
  },
  {
    irType: 'Attachment',
    wireType: 'ServiceRequest',
    subType: 'ATTACHMENTS',
    aliases: [],
    componentId: 'attachment_request',
    insertable: true,
    requiresResolution: true,
  },
  {
    irType: 'Watchlist',
    wireType: 'ServiceRequest',
    subType: 'WATCHLISTS',
    aliases: [],
    componentId: 'watchlist_request',
    insertable: true,
    requiresResolution: false,
  },
  {
    irType: 'CrossReference',
    wireType: 'CrossReference',
    aliases: ['XREF'],
    componentId: 'cross_reference',
    insertable: true,
    requiresResolution: false,
  },
  {
    irType: 'WhiteList',
    wireType: 'WhiteList',
    aliases: ['WLST'],
    componentId: 'whitelist',
    insertable: true,
    requiresResolution: false,
  },
  {
    irType: 'Orchestration',
    wireType: 'Orchestration',
    aliases: [],
    componentId: 'orchestration',
    insertable: true,
    requiresResolution: true,
  },
  {
    irType: 'Pause',
    wireType: 'Pause',
    aliases: [],
    componentId: undefined,
    insertable: true,
    requiresResolution: false,
  },
  {
    irType: 'ServiceRequest',
    wireType: 'ServiceRequest',
    aliases: [],
    componentId: undefined,
    insertable: false,
    requiresResolution: true,
  },
]

/** Returns the policy and wire identity for a known IR kind, or undefined for Unknown. @public */
export function getStepKindSpec(stepType: OrchestrationStepType): StepKindSpec | undefined {
  return STEP_KIND_TABLE.find((row) => row.irType === stepType)
}

function stepKey(value: string): string {
  return value.toLowerCase().replaceAll(/[\s-]/g, '')
}

const stepByKey = new Map<string, StepKindSpec>()
for (const row of STEP_KIND_TABLE) {
  for (const key of [row.irType, row.subType ?? row.wireType, ...row.aliases]) {
    stepByKey.set(stepKey(key), row)
  }
}

/**
 * Maps a normalized `OrchestrationStepType` to its canonical EnterpriseOne 9.2 wire discriminator.
 * UI-only service request kinds map to `{ type: 'ServiceRequest', subType }`.
 *
 * @public
 */
export function toNativeStepDiscriminator(
  stepType: OrchestrationStepType,
): NativeStepDiscriminator {
  const row = getStepKindSpec(stepType)
  if (!row) {
    return { type: 'Unknown' }
  }
  return row.subType ? { type: row.wireType, subType: row.subType } : { type: row.wireType }
}

/**
 * Maps a raw EnterpriseOne wire step `type` and optional `subType` to a normalized `OrchestrationStepType`.
 *
 * @public
 */
export function fromNativeStepDiscriminator(
  rawType: string,
  rawSubType?: string,
): OrchestrationStepType {
  const row = stepByKey.get(stepKey(rawType))
  if (row?.irType !== 'ServiceRequest') {
    return row?.irType ?? 'Unknown'
  }
  const service = stepByKey.get(stepKey(rawSubType ?? ''))
  return service?.subType ? service.irType : 'Unknown'
}

/**
 * Returns `true` if and only if `(rawType, rawSubType)` is one of the 8 native EnterpriseOne 9.2
 * wire step discriminators (rejecting UI-only kinds such as `FormRequest` or `DataRequest`).
 *
 * @public
 */
export function isValidNativeWireStepType(rawType: string, rawSubType?: string): boolean {
  if (rawType === 'ServiceRequest') {
    return STEP_KIND_TABLE.some((row) => row.subType !== undefined && row.subType === rawSubType)
  }
  return (rawSubType ?? '').trim() === '' && STEP_KIND_TABLE.some((row) => row.wireType === rawType)
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function readString(record: Record<string, unknown>, key: string): string {
  const val = record[key]
  return typeof val === 'string' ? val.trim() : ''
}

function readOptionalString(record: Record<string, unknown>, key: string): string | undefined {
  const val = readString(record, key)
  return val === '' ? undefined : val
}

function readExactOptionalString(record: Record<string, unknown>, key: string): string | undefined {
  const val = record[key]
  return typeof val === 'string' ? val : undefined
}

function readOptionalBoolean(record: Record<string, unknown>, key: string): boolean | undefined {
  const val = record[key]
  return typeof val === 'boolean' ? val : undefined
}

function pickExtra(
  record: Record<string, unknown>,
  knownKeys: ReadonlySet<string>,
): Readonly<Record<string, unknown>> {
  const extra: Record<string, unknown> = {}
  for (const [key, val] of Object.entries(record)) {
    if (!knownKeys.has(key)) {
      extra[key] = val
    }
  }
  return extra
}

function stripInternalJdeMeta(extra: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, val] of Object.entries(extra)) {
    if (!key.startsWith('_jde')) {
      out[key] = val
    }
  }
  return out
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

/**
 * Computes a deterministic FNV-1a 32-bit hex fingerprint over a canonicalized JSON snapshot
 * for optimistic concurrency conflict detection and environment drift comparison.
 *
 * @public
 */
export function computeSourceFingerprint(snapshot: Readonly<Record<string, unknown>>): string {
  const text = canonicalStringify(snapshot)
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

const DATA_TYPE_PATTERNS: readonly (readonly [RegExp, OrchestrationDataType])[] = [
  [/^(?:|string|char|text)$/, 'String'],
  [/num|integer|^int$|decimal/, 'Numeric'],
  [/bool/, 'Boolean'],
  [/date|time/, 'Date'],
  [/array|list/, 'Array'],
  [/file|binary/, 'File'],
  [/obj/, 'Object'],
]

function normalizeDataType(raw: unknown): OrchestrationDataType {
  const text = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  for (const [pattern, dataType] of DATA_TYPE_PATTERNS) {
    if (pattern.test(text)) {
      return dataType
    }
  }
  return 'Unknown'
}

const INPUT_KNOWN_KEYS = new Set(['name', 'type', 'defaultValue', 'required', 'format'])

function firstArrayField(
  rawMeta: Record<string, unknown>,
  keys: readonly string[],
): readonly unknown[] {
  for (const key of keys) {
    const val = rawMeta[key]
    if (Array.isArray(val)) {
      return val
    }
  }
  return []
}

function attachRawTypeMeta(
  extra: Readonly<Record<string, unknown>>,
  rawTypeValue: unknown,
  normalized: OrchestrationDataType,
): Readonly<Record<string, unknown>> {
  if (typeof rawTypeValue === 'string' && rawTypeValue !== normalized) {
    return { ...extra, _jdeRawType: rawTypeValue, _jdeNormalizedType: normalized }
  }
  return extra
}

function parseInputs(rawMeta: Record<string, unknown>): readonly OrchestrationInputSpec[] {
  const candidates = firstArrayField(rawMeta, ['inputTypes', 'inputs'])
  const out: OrchestrationInputSpec[] = []
  for (const item of candidates) {
    if (!isPlainRecord(item)) {
      continue
    }
    const name = readString(item, 'name')
    if (name === '') {
      continue
    }
    const normalized = normalizeDataType(item['type'])
    out.push({
      name,
      type: normalized,
      defaultValue: readExactOptionalString(item, 'defaultValue'),
      required: readOptionalBoolean(item, 'required'),
      format: readExactOptionalString(item, 'format'),
      extra: attachRawTypeMeta(pickExtra(item, INPUT_KNOWN_KEYS), item['type'], normalized),
    })
  }
  return out
}

const OUTPUT_KNOWN_KEYS = new Set(['name', 'source', 'alias', 'type', 'returnControlID'])

function parseOutputs(rawMeta: Record<string, unknown>): readonly OrchestrationOutputSpec[] {
  const candidates = firstArrayField(rawMeta, ['outputs', 'outputMappings'])
  const out: OrchestrationOutputSpec[] = []
  for (const item of candidates) {
    if (!isPlainRecord(item)) {
      continue
    }
    const name = readString(item, 'name') || readString(item, 'alias')
    if (name === '') {
      continue
    }
    const hasSource = typeof item['source'] === 'string'
    const hasReturnControlId = !hasSource && typeof item['returnControlID'] === 'string'
    const normalizedType = item['type'] !== undefined ? normalizeDataType(item['type']) : undefined
    let extra = pickExtra(item, OUTPUT_KNOWN_KEYS)
    if (normalizedType !== undefined) {
      extra = attachRawTypeMeta(extra, item['type'], normalizedType)
    }
    if (hasReturnControlId) {
      extra = { ...extra, _jdeSourceKey: 'returnControlID' }
    }
    out.push({
      name,
      source: hasSource
        ? readExactOptionalString(item, 'source')
        : readExactOptionalString(item, 'returnControlID'),
      alias: readExactOptionalString(item, 'alias'),
      type: normalizedType,
      extra,
    })
  }
  return out
}

const TRANSFORMATION_KNOWN_KEYS = new Set(['input', 'output', 'mapFrom', 'value', 'defaultValue'])

function buildTransformationExtra(
  item: Record<string, unknown>,
  isJdeNativeShape: boolean,
  hasMapFrom: boolean,
  hasValue: boolean,
): Readonly<Record<string, unknown>> {
  const extra: Record<string, unknown> = { ...pickExtra(item, TRANSFORMATION_KNOWN_KEYS) }
  if (isJdeNativeShape) {
    if (!('input' in item)) {
      extra['_jdeHadInputKey'] = false
    }
    return extra
  }
  extra['_jdeLegacyMapFrom'] = true
  if (!hasMapFrom && hasValue) {
    extra['_jdeLegacyValueKey'] = true
  }
  return extra
}

function parseSingleTransformation(item: Record<string, unknown>): StepTransformation | undefined {
  const hasMapFrom = typeof item['mapFrom'] === 'string'
  const hasValue = typeof item['value'] === 'string'
  const rawOutput = readString(item, 'output')
  const isJdeNativeShape = !hasMapFrom && !hasValue && rawOutput !== ''
  const rawInput = typeof item['input'] === 'string' ? item['input'] : ''
  const input = isJdeNativeShape ? rawOutput : rawInput.trim()
  if (input === '') {
    return undefined
  }
  const legacyMapFrom =
    readExactOptionalString(item, 'mapFrom') ?? readExactOptionalString(item, 'value') ?? ''
  return {
    input,
    mapFrom: isJdeNativeShape ? rawInput : legacyMapFrom,
    defaultValue: readExactOptionalString(item, 'defaultValue'),
    extra: buildTransformationExtra(item, isJdeNativeShape, hasMapFrom, hasValue),
  }
}

function parseTransformations(raw: unknown): readonly StepTransformation[] {
  if (!Array.isArray(raw)) {
    return []
  }
  const out: StepTransformation[] = []
  for (const item of raw) {
    if (!isPlainRecord(item)) {
      continue
    }
    const parsed = parseSingleTransformation(item)
    if (parsed !== undefined) {
      out.push(parsed)
    }
  }
  return out
}

const STEP_KNOWN_KEYS = new Set([
  'id',
  'stepId',
  'name',
  'type',
  'subType',
  'udoName',
  'omwObjectName',
  'description',
  'iterateOver',
  'continueOnError',
  'retryCount',
  'errorHandler',
  'transformations',
  'trueActions',
  'falseActions',
])

interface ParsedStepIdInfo {
  readonly localId: string
  readonly mode: 'stepId' | 'id' | 'none'
  readonly rawValue: unknown
}

function extractIdField(
  item: Record<string, unknown>,
  key: 'stepId' | 'id',
): ParsedStepIdInfo | undefined {
  const raw = item[key]
  if (typeof raw !== 'string' && typeof raw !== 'number') {
    return undefined
  }
  const localId = String(raw)
  return localId === '' ? undefined : { localId, mode: key, rawValue: raw }
}

function parseStepIdInfo(
  item: Record<string, unknown>,
  prefix: string,
  index: number,
): ParsedStepIdInfo {
  return (
    extractIdField(item, 'stepId') ??
    extractIdField(item, 'id') ?? {
      localId: `${prefix}_${index + 1}`,
      mode: 'none',
      rawValue: undefined,
    }
  )
}

function buildStepInternalMeta(
  item: Record<string, unknown>,
  baseExtra: Readonly<Record<string, unknown>>,
  idInfo: ParsedStepIdInfo,
  rawType: string,
  normalizedType: OrchestrationStepType,
  rawSubType: string | undefined,
  objectKey: 'omwObjectName' | 'udoName' | undefined,
): Readonly<Record<string, unknown>> {
  const extra: Record<string, unknown> = {
    ...baseExtra,
    _jdeStepIdMode: idInfo.mode,
    _jdeParsedStepId: idInfo.localId,
    ...(idInfo.rawValue !== undefined ? { _jdeStepIdRaw: idInfo.rawValue } : {}),
    ...(rawType !== '' ? { _jdeWireType: rawType, _jdeNormalizedType: normalizedType } : {}),
    ...(rawSubType !== undefined ? { _jdeWireSubType: rawSubType } : {}),
    ...(objectKey !== undefined ? { _jdeObjectKey: objectKey } : {}),
    ...('transformations' in item ? { _jdeHadTransformations: true } : {}),
    ...('trueActions' in item ? { _jdeHadTrueActions: true } : {}),
    ...('falseActions' in item ? { _jdeHadFalseActions: true } : {}),
  }
  return extra
}

function resolveStepObjectKey(
  item: Record<string, unknown>,
): 'omwObjectName' | 'udoName' | undefined {
  if (typeof item['omwObjectName'] === 'string') {
    return 'omwObjectName'
  }
  if (typeof item['udoName'] === 'string') {
    return 'udoName'
  }
  return undefined
}

function parseSingleStep(
  item: Record<string, unknown>,
  prefix: string,
  index: number,
): OrchestrationStepNode {
  const idInfo = parseStepIdInfo(item, prefix, index)
  const objectKey = resolveStepObjectKey(item)
  const udoName = objectKey !== undefined ? readExactOptionalString(item, objectKey) : undefined
  const name =
    readString(item, 'name') ||
    readString(item, 'udoName') ||
    readString(item, 'omwObjectName') ||
    `Step ${index + 1}`
  const rawType = readString(item, 'type')
  const rawSubType = readExactOptionalString(item, 'subType')
  const normalizedType = fromNativeStepDiscriminator(rawType, rawSubType)
  return {
    id: idInfo.localId,
    name,
    type: normalizedType,
    udoName,
    description: readExactOptionalString(item, 'description'),
    iterateOver: readExactOptionalString(item, 'iterateOver'),
    continueOnError: readOptionalBoolean(item, 'continueOnError'),
    retryCount:
      typeof item['retryCount'] === 'number' && Number.isFinite(item['retryCount'])
        ? Math.max(0, Math.floor(item['retryCount']))
        : undefined,
    errorHandler: readExactOptionalString(item, 'errorHandler'),
    transformations: parseTransformations(item['transformations']),
    trueActions: parseSteps(item['trueActions'], `${idInfo.localId}_T`),
    falseActions: parseSteps(item['falseActions'], `${idInfo.localId}_F`),
    extra: buildStepInternalMeta(
      item,
      pickExtra(item, STEP_KNOWN_KEYS),
      idInfo,
      rawType,
      normalizedType,
      rawSubType,
      objectKey,
    ),
  }
}

function parseSteps(rawSteps: unknown, prefix: string): readonly OrchestrationStepNode[] {
  if (!Array.isArray(rawSteps)) {
    return []
  }
  const out: OrchestrationStepNode[] = []
  for (let i = 0; i < rawSteps.length; i += 1) {
    const item: unknown = rawSteps[i]
    if (!isPlainRecord(item)) {
      continue
    }
    out.push(parseSingleStep(item, prefix, i))
  }
  return out
}

function clonePlainRecord(record: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return JSON.parse(JSON.stringify(record)) as Record<string, unknown>
}

/**
 * Parses Studio `metaData` JSON into a lossless `OrchestrationDocument` retaining an immutable `rawSnapshot`.
 *
 * @public
 */
export function parseOrchestrationMetadata(
  metaData: Readonly<Record<string, unknown>>,
  options: ParseOrchestrationOptions,
): OrchestrationDocument {
  const rawSnapshot = clonePlainRecord(metaData)
  return {
    omwObjectName: options.omwObjectName,
    name: options.name ?? (readString(rawSnapshot, 'name') || options.omwObjectName),
    description:
      options.description ??
      (readString(rawSnapshot, 'shortDesc') || readString(rawSnapshot, 'description')),
    productCode: options.productCode ?? (readString(rawSnapshot, 'productCode') || '55'),
    category: options.category ?? readOptionalString(rawSnapshot, 'category'),
    lifecycle: options.lifecycle ?? 'unknown',
    version: readOptionalString(rawSnapshot, 'version'),
    stateful: readOptionalBoolean(rawSnapshot, 'stateful'),
    inputs: parseInputs(rawSnapshot),
    outputs: parseOutputs(rawSnapshot),
    steps: parseSteps(rawSnapshot['orchestrationSteps'] ?? rawSnapshot['steps'], 'step'),
    sourceFingerprint: computeSourceFingerprint(rawSnapshot),
    rawSnapshot,
  }
}

function serializeTransformation(t: StepTransformation): Record<string, unknown> {
  const rest = stripInternalJdeMeta(t.extra)
  if (t.extra['_jdeLegacyMapFrom'] === true) {
    const mapKey = t.extra['_jdeLegacyValueKey'] === true ? 'value' : 'mapFrom'
    return {
      ...rest,
      input: t.input,
      [mapKey]: t.mapFrom,
      ...(t.defaultValue !== undefined ? { defaultValue: t.defaultValue } : {}),
    }
  }
  const omitInput = t.extra['_jdeHadInputKey'] === false && t.mapFrom === ''
  return {
    ...rest,
    ...(omitInput ? {} : { input: t.mapFrom }),
    output: t.input,
    ...(t.defaultValue !== undefined ? { defaultValue: t.defaultValue } : {}),
  }
}

function resolveWireStepDiscriminator(step: OrchestrationStepNode): NativeStepDiscriminator {
  const rawWireType = step.extra['_jdeWireType']
  const parsedNormType = step.extra['_jdeNormalizedType']
  if (typeof rawWireType === 'string' && rawWireType !== '' && parsedNormType === step.type) {
    const rawSubType = step.extra['_jdeWireSubType']
    return {
      type: rawWireType,
      ...(typeof rawSubType === 'string' ? { subType: rawSubType } : {}),
    }
  }
  return toNativeStepDiscriminator(step.type)
}

function coerceNumericStepId(id: string): number | string {
  return /^\d+$/.test(id) ? Number(id) : id
}

function applyWireStepId(out: Record<string, unknown>, step: OrchestrationStepNode): void {
  const mode = step.extra['_jdeStepIdMode']
  const unchanged = step.id === step.extra['_jdeParsedStepId']
  const rawId = step.extra['_jdeStepIdRaw']
  if (mode === 'none') {
    if (!unchanged && step.id !== '') {
      out['stepId'] = coerceNumericStepId(step.id)
    }
    return
  }
  if (mode === 'stepId') {
    out['stepId'] = unchanged && rawId !== undefined ? rawId : coerceNumericStepId(step.id)
    return
  }
  if (mode === 'id') {
    out['id'] = unchanged && rawId !== undefined ? rawId : step.id
    return
  }
  if (step.id !== '') {
    out[/^\d+$/.test(step.id) ? 'stepId' : 'id'] = coerceNumericStepId(step.id)
  }
}

function applyOptionalStepFields(out: Record<string, unknown>, step: OrchestrationStepNode): void {
  if (step.udoName !== undefined) {
    const objKey = step.extra['_jdeObjectKey'] === 'udoName' ? 'udoName' : 'omwObjectName'
    out[objKey] = step.udoName
  }
  if (step.description !== undefined) {
    out['description'] = step.description
  }
  if (step.iterateOver !== undefined) {
    out['iterateOver'] = step.iterateOver
  }
  if (step.continueOnError !== undefined) {
    out['continueOnError'] = step.continueOnError
  }
  if (step.retryCount !== undefined) {
    out['retryCount'] = step.retryCount
  }
  if (step.errorHandler !== undefined) {
    out['errorHandler'] = step.errorHandler
  }
}

function serializeStep(step: OrchestrationStepNode): Record<string, unknown> {
  const restExtra = stripInternalJdeMeta(step.extra)
  const disc = resolveWireStepDiscriminator(step)
  const out: Record<string, unknown> = {
    ...restExtra,
    name: step.name,
    type: disc.type,
    ...(disc.subType !== undefined ? { subType: disc.subType } : {}),
  }
  applyWireStepId(out, step)
  applyOptionalStepFields(out, step)
  if (step.transformations.length > 0 || step.extra['_jdeHadTransformations'] === true) {
    out['transformations'] = step.transformations.map(serializeTransformation)
  }
  if (step.trueActions.length > 0 || step.extra['_jdeHadTrueActions'] === true) {
    out['trueActions'] = step.trueActions.map(serializeStep)
  }
  if (step.falseActions.length > 0 || step.extra['_jdeHadFalseActions'] === true) {
    out['falseActions'] = step.falseActions.map(serializeStep)
  }
  return out
}

function serializeInputSpec(inp: OrchestrationInputSpec): Record<string, unknown> {
  const rest = stripInternalJdeMeta(inp.extra)
  const rawType =
    typeof inp.extra['_jdeRawType'] === 'string' && inp.extra['_jdeNormalizedType'] === inp.type
      ? inp.extra['_jdeRawType']
      : inp.type
  return {
    ...rest,
    name: inp.name,
    type: rawType,
    ...(inp.defaultValue !== undefined ? { defaultValue: inp.defaultValue } : {}),
    ...(inp.required !== undefined ? { required: inp.required } : {}),
    ...(inp.format !== undefined ? { format: inp.format } : {}),
  }
}

function serializeOutputSpec(out: OrchestrationOutputSpec): Record<string, unknown> {
  const rest = stripInternalJdeMeta(out.extra)
  const sourceKey = out.extra['_jdeSourceKey'] === 'returnControlID' ? 'returnControlID' : 'source'
  const rawType =
    out.type !== undefined &&
    typeof out.extra['_jdeRawType'] === 'string' &&
    out.extra['_jdeNormalizedType'] === out.type
      ? out.extra['_jdeRawType']
      : out.type
  return {
    ...rest,
    name: out.name,
    ...(out.source !== undefined ? { [sourceKey]: out.source } : {}),
    ...(out.alias !== undefined ? { alias: out.alias } : {}),
    ...(rawType !== undefined ? { type: rawType } : {}),
  }
}

function applyDocDescription(
  base: Record<string, unknown>,
  rawSnapshot: Readonly<Record<string, unknown>>,
  description: string,
): void {
  const initialDesc = readString(rawSnapshot, 'shortDesc') || readString(rawSnapshot, 'description')
  if (Object.keys(rawSnapshot).length === 0) {
    if (description !== '') {
      base['shortDesc'] = description
    }
    return
  }
  if (description === initialDesc) {
    return
  }
  if ('shortDesc' in rawSnapshot) {
    base['shortDesc'] = description
  } else {
    base['description'] = description
  }
}

function applyDocHeaderFields(
  base: Record<string, unknown>,
  doc: OrchestrationDocument,
  isNew: boolean,
): void {
  if (isNew || 'name' in doc.rawSnapshot || doc.name !== doc.omwObjectName) {
    base['name'] = doc.name
  }
  applyDocDescription(base, doc.rawSnapshot, doc.description)
  if (isNew || 'productCode' in doc.rawSnapshot || doc.productCode !== '55') {
    base['productCode'] = doc.productCode
  }
  if (doc.category !== undefined) {
    base['category'] = doc.category
  }
  if (doc.version !== undefined) {
    base['version'] = doc.version
  }
  if (doc.stateful !== undefined) {
    base['stateful'] = doc.stateful
  }
}

function pickArrayKey(
  rawSnapshot: Readonly<Record<string, unknown>>,
  primaryKey: string,
  legacyKey: string,
): string {
  return Array.isArray(rawSnapshot[legacyKey]) && !Array.isArray(rawSnapshot[primaryKey])
    ? legacyKey
    : primaryKey
}

/**
 * Serializes an `OrchestrationDocument` back into Studio `metaData` JSON by overlaying edited IR
 * fields onto `rawSnapshot`, preserving every undocumented Oracle Tools field verbatim.
 *
 * @public
 */
export function serializeOrchestrationMetadata(
  doc: OrchestrationDocument,
): Record<string, unknown> {
  const base: Record<string, unknown> = clonePlainRecord(doc.rawSnapshot)
  const isNew = Object.keys(doc.rawSnapshot).length === 0
  applyDocHeaderFields(base, doc, isNew)
  if (doc.inputs.length > 0 || 'inputTypes' in doc.rawSnapshot || 'inputs' in doc.rawSnapshot) {
    const inputKey = pickArrayKey(doc.rawSnapshot, 'inputTypes', 'inputs')
    base[inputKey] = doc.inputs.map(serializeInputSpec)
  }
  if (
    doc.outputs.length > 0 ||
    'outputs' in doc.rawSnapshot ||
    'outputMappings' in doc.rawSnapshot
  ) {
    const outputKey = pickArrayKey(doc.rawSnapshot, 'outputs', 'outputMappings')
    base[outputKey] = doc.outputs.map(serializeOutputSpec)
  }
  if (
    isNew ||
    doc.steps.length > 0 ||
    'orchestrationSteps' in doc.rawSnapshot ||
    'steps' in doc.rawSnapshot
  ) {
    const stepsKey = pickArrayKey(doc.rawSnapshot, 'orchestrationSteps', 'steps')
    base[stepsKey] = doc.steps.map(serializeStep)
  }
  return base
}

function collectMappingEntries(
  rawList: unknown,
  sourcePrefix: string,
  out: OrchestrationOutputSpec[],
  seenNames: Set<string>,
): void {
  if (!Array.isArray(rawList)) {
    return
  }
  for (const item of rawList) {
    if (!isPlainRecord(item)) {
      continue
    }
    const name =
      readString(item, 'name') ||
      readString(item, 'outputName') ||
      readString(item, 'variableName') ||
      readString(item, 'id')
    if (name === '' || seenNames.has(name)) {
      continue
    }
    seenNames.add(name)
    const id = readOptionalString(item, 'id')
    const rawType = item['type']
    out.push({
      name,
      source: id ? `${sourcePrefix}.${id}` : sourcePrefix,
      type: rawType !== undefined ? normalizeDataType(rawType) : undefined,
      extra: pickExtra(item, OUTPUT_KNOWN_KEYS),
    })
  }
}

function collectStepOutputMappings(
  step: OrchestrationStepNode,
  out: OrchestrationOutputSpec[],
  seenNames: Set<string>,
): void {
  const om = step.extra['outputMappings']
  if (!isPlainRecord(om)) {
    return
  }
  const stepSource = step.name || step.id
  if (Array.isArray(om['formOutputMappings'])) {
    for (const formMap of om['formOutputMappings']) {
      if (!isPlainRecord(formMap)) {
        continue
      }
      collectMappingEntries(formMap['outputMappings'], stepSource, out, seenNames)
      if (Array.isArray(formMap['gridOutputMappings'])) {
        for (const gridMap of formMap['gridOutputMappings']) {
          if (isPlainRecord(gridMap)) {
            collectMappingEntries(gridMap['outputMappings'], `${stepSource}.grid`, out, seenNames)
          }
        }
      }
    }
  }
  if (isPlainRecord(om['ruleOutputMapping'])) {
    collectMappingEntries([om['ruleOutputMapping']], `${stepSource}.rule`, out, seenNames)
  }
  collectMappingEntries(om['outputMappings'], stepSource, out, seenNames)
}

/**
 * Extracts effective orchestration outputs across root `outputs[]`, native root mapping arrays
 * (`inputsToOutputMappings`, `variablesToOutputMappings`, `systemValuesToOutputMappings`), and
 * native step-level `outputMappings` (`formOutputMappings`, `gridOutputMappings`, `ruleOutputMapping`)
 * without mutating or injecting synthetic root `outputs[]` during serialization.
 *
 * @public
 */
export function extractEffectiveOrchestrationOutputs(
  doc: OrchestrationDocument,
): readonly OrchestrationOutputSpec[] {
  const out: OrchestrationOutputSpec[] = []
  const seenNames = new Set<string>()
  for (const item of doc.outputs) {
    if (!seenNames.has(item.name)) {
      seenNames.add(item.name)
      out.push(item)
    }
  }
  collectMappingEntries(doc.rawSnapshot['inputsToOutputMappings'], 'inputs', out, seenNames)
  collectMappingEntries(doc.rawSnapshot['variablesToOutputMappings'], 'variables', out, seenNames)
  collectMappingEntries(
    doc.rawSnapshot['systemValuesToOutputMappings'],
    'systemValues',
    out,
    seenNames,
  )
  walkOrchestrationSteps(doc.steps, (step) => {
    collectStepOutputMappings(step, out, seenNames)
  })
  return out
}

/**
 * Recursively walks every step node in depth-first execution order, including `Rule` branches.
 *
 * @public
 */
export function walkOrchestrationSteps(
  steps: readonly OrchestrationStepNode[],
  visitor: (step: OrchestrationStepNode, path: string) => void,
  prefix = 'steps',
): void {
  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i]
    if (step === undefined) {
      continue
    }
    const path = `${prefix}[${i}]`
    visitor(step, path)
    if (step.trueActions.length > 0) {
      walkOrchestrationSteps(step.trueActions, visitor, `${path}.trueActions`)
    }
    if (step.falseActions.length > 0) {
      walkOrchestrationSteps(step.falseActions, visitor, `${path}.falseActions`)
    }
  }
}

function isStepModified(a: OrchestrationStepNode, b: OrchestrationStepNode): boolean {
  if (
    a.name !== b.name ||
    a.type !== b.type ||
    a.udoName !== b.udoName ||
    a.description !== b.description ||
    a.iterateOver !== b.iterateOver ||
    a.continueOnError !== b.continueOnError ||
    a.retryCount !== b.retryCount ||
    a.errorHandler !== b.errorHandler
  ) {
    return true
  }
  if (canonicalStringify(a.transformations) !== canonicalStringify(b.transformations)) {
    return true
  }
  return (
    canonicalStringify(stripInternalJdeMeta(a.extra)) !==
    canonicalStringify(stripInternalJdeMeta(b.extra))
  )
}

function diffStepsList(
  before: readonly OrchestrationStepNode[],
  after: readonly OrchestrationStepNode[],
  prefix: string,
  entries: OrchestrationDiffEntry[],
): void {
  const beforeMap = new Map(before.map((s, idx) => [s.id, { step: s, idx }]))
  const afterMap = new Map(after.map((s, idx) => [s.id, { step: s, idx }]))
  for (const [id, b] of beforeMap) {
    if (!afterMap.has(id)) {
      entries.push({
        kind: 'removed',
        path: `${prefix}.${id}`,
        summary: `Removed step "${b.step.name}" (${b.step.type})`,
        before: b.step.name,
      })
    }
  }
  for (const [id, a] of afterMap) {
    const b = beforeMap.get(id)
    if (b === undefined) {
      entries.push({
        kind: 'added',
        path: `${prefix}.${id}`,
        summary: `Added step "${a.step.name}" (${a.step.type})`,
        after: a.step.name,
      })
      continue
    }
    if (b.idx !== a.idx) {
      entries.push({
        kind: 'reordered',
        path: `${prefix}.${id}`,
        summary: `Reordered step "${a.step.name}" from #${b.idx + 1} to #${a.idx + 1}`,
        before: String(b.idx + 1),
        after: String(a.idx + 1),
      })
    }
    if (isStepModified(b.step, a.step)) {
      entries.push({
        kind: 'changed',
        path: `${prefix}.${id}`,
        summary: `Modified step "${a.step.name}" configuration or transformations`,
        before: `${b.step.type}:${b.step.udoName ?? ''}`,
        after: `${a.step.type}:${a.step.udoName ?? ''}`,
      })
    }
    diffStepsList(b.step.trueActions, a.step.trueActions, `${prefix}.${id}.true`, entries)
    diffStepsList(b.step.falseActions, a.step.falseActions, `${prefix}.${id}.false`, entries)
  }
}

function diffInputsList(
  before: readonly OrchestrationInputSpec[],
  after: readonly OrchestrationInputSpec[],
  entries: OrchestrationDiffEntry[],
): void {
  const beforeInputs = new Map(before.map((i) => [i.name, i]))
  const afterInputs = new Map(after.map((i) => [i.name, i]))
  for (const [name, inp] of beforeInputs) {
    if (!afterInputs.has(name)) {
      entries.push({
        kind: 'removed',
        path: `inputs.${name}`,
        summary: `Removed input "${name}" (${inp.type})`,
        before: inp.type,
      })
    }
  }
  for (const [name, inp] of afterInputs) {
    const prev = beforeInputs.get(name)
    if (prev === undefined) {
      entries.push({
        kind: 'added',
        path: `inputs.${name}`,
        summary: `Added input "${name}" (${inp.type})`,
        after: inp.type,
      })
    } else if (
      prev.type !== inp.type ||
      prev.defaultValue !== inp.defaultValue ||
      prev.required !== inp.required ||
      prev.format !== inp.format
    ) {
      entries.push({
        kind: 'changed',
        path: `inputs.${name}`,
        summary: `Changed input "${name}" (${prev.type} → ${inp.type})`,
        before: `${prev.type}=${prev.defaultValue ?? ''}`,
        after: `${inp.type}=${inp.defaultValue ?? ''}`,
      })
    }
  }
}

function diffOutputsList(
  before: readonly OrchestrationOutputSpec[],
  after: readonly OrchestrationOutputSpec[],
  entries: OrchestrationDiffEntry[],
): void {
  const beforeOutputs = new Map(before.map((o) => [o.name, o]))
  const afterOutputs = new Map(after.map((o) => [o.name, o]))
  for (const [name, out] of beforeOutputs) {
    if (!afterOutputs.has(name)) {
      entries.push({
        kind: 'removed',
        path: `outputs.${name}`,
        summary: `Removed output "${name}"`,
        before: out.source ?? out.name,
      })
    }
  }
  for (const [name, out] of afterOutputs) {
    const prev = beforeOutputs.get(name)
    if (prev === undefined) {
      entries.push({
        kind: 'added',
        path: `outputs.${name}`,
        summary: `Added output "${name}"`,
        after: out.source ?? out.name,
      })
    } else if (prev.source !== out.source || prev.alias !== out.alias || prev.type !== out.type) {
      entries.push({
        kind: 'changed',
        path: `outputs.${name}`,
        summary: `Changed output "${name}"`,
        before: `${prev.source ?? ''}`,
        after: `${out.source ?? ''}`,
      })
    }
  }
}

const SEMANTIC_ROOT_WIRE_KEYS = new Set([
  'name',
  'description',
  'shortDesc',
  'inputTypes',
  'inputs',
  'outputs',
  'outputMappings',
  'orchestrationSteps',
  'steps',
])

function formatWireSnippet(value: unknown): string {
  const text = canonicalStringify(value)
  return text.length > 80 ? `${text.slice(0, 77)}...` : text
}

function diffWireRecords(
  beforeRec: Readonly<Record<string, unknown>>,
  afterRec: Readonly<Record<string, unknown>>,
  prefix: string,
  skipKeys: ReadonlySet<string>,
  entries: OrchestrationDiffEntry[],
): void {
  const keys = new Set([...Object.keys(beforeRec), ...Object.keys(afterRec)])
  for (const key of Array.from(keys).sort()) {
    if (skipKeys.has(key)) {
      continue
    }
    const path = `${prefix}.${key}`
    const inBefore = key in beforeRec
    const inAfter = key in afterRec
    if (inBefore && !inAfter) {
      entries.push({
        kind: 'removed',
        path,
        summary: `Removed wire field "${key}"`,
        before: formatWireSnippet(beforeRec[key]),
      })
      continue
    }
    if (!inBefore && inAfter) {
      entries.push({
        kind: 'added',
        path,
        summary: `Added wire field "${key}"`,
        after: formatWireSnippet(afterRec[key]),
      })
      continue
    }
    const bVal = beforeRec[key]
    const aVal = afterRec[key]
    if (canonicalStringify(bVal) === canonicalStringify(aVal)) {
      continue
    }
    if (isPlainRecord(bVal) && isPlainRecord(aVal)) {
      diffWireRecords(bVal, aVal, path, new Set(), entries)
    } else {
      entries.push({
        kind: 'changed',
        path,
        summary: `Changed wire field "${path.replace(/^wire\./, '')}"`,
        before: formatWireSnippet(bVal),
        after: formatWireSnippet(aVal),
      })
    }
  }
}

/**
 * Computes a schema-aware structural diff between two `OrchestrationDocument` instances,
 * including a canonical wire-tree diff for deep Oracle fields outside the core IR.
 *
 * @public
 */
export function diffOrchestrationDocuments(
  before: OrchestrationDocument,
  after: OrchestrationDocument,
): readonly OrchestrationDiffEntry[] {
  const entries: OrchestrationDiffEntry[] = []
  if (before.name !== after.name) {
    entries.push({
      kind: 'changed',
      path: 'meta.name',
      summary: `Renamed orchestration: "${before.name}" → "${after.name}"`,
      before: before.name,
      after: after.name,
    })
  }
  if (before.description !== after.description) {
    entries.push({
      kind: 'changed',
      path: 'meta.description',
      summary: 'Updated orchestration description',
      before: before.description,
      after: after.description,
    })
  }
  diffInputsList(before.inputs, after.inputs, entries)
  diffOutputsList(before.outputs, after.outputs, entries)
  diffStepsList(before.steps, after.steps, 'steps', entries)

  const beforeWire = serializeOrchestrationMetadata(before)
  const afterWire = serializeOrchestrationMetadata(after)
  diffWireRecords(beforeWire, afterWire, 'wire', SEMANTIC_ROOT_WIRE_KEYS, entries)
  return entries
}

function lintStepBehavior(
  step: OrchestrationStepNode,
  path: string,
  doc: OrchestrationDocument,
  knownInputs: ReadonlySet<string>,
  issues: OrchestrationLintIssue[],
): void {
  if (step.type === 'Rule' && step.trueActions.length === 0 && step.falseActions.length === 0) {
    issues.push({
      code: 'EMPTY_RULE_BRANCHES',
      severity: 'warning',
      path,
      message: `Rule "${step.name}" has neither True nor False actions.`,
    })
  }
  if (
    step.type === 'Orchestration' &&
    step.udoName !== undefined &&
    step.udoName === doc.omwObjectName
  ) {
    issues.push({
      code: 'CIRCULAR_ORCHESTRATION',
      severity: 'error',
      path,
      message: `Step "${step.name}" recursively invokes its own orchestration (${doc.omwObjectName}).`,
    })
  }
  if (step.type === 'Custom') {
    issues.push({
      code: 'CUSTOM_SCRIPT_REVIEW',
      severity: 'info',
      path,
      message: `Custom step "${step.name}" executes Groovy or Java on AIS; validate in a disposable DV environment before promotion.`,
    })
  }
  if (step.continueOnError === true) {
    issues.push({
      code: 'CONTINUE_ON_ERROR_STEP',
      severity: 'warning',
      path,
      message: `Step "${step.name}" enables Continue-on-Error; downstream callers must inspect partial failure warnings rather than assuming success.`,
    })
  }
  if (
    step.iterateOver !== undefined &&
    step.iterateOver.trim() !== '' &&
    !knownInputs.has(step.iterateOver)
  ) {
    issues.push({
      code: 'UNKNOWN_ITERATION_SOURCE',
      severity: 'warning',
      path,
      message: `Step "${step.name}" iterates over "${step.iterateOver}", which is not declared as an orchestration input.`,
    })
  }
}

function lintSingleStep(
  step: OrchestrationStepNode,
  path: string,
  doc: OrchestrationDocument,
  seenStepIds: Set<string>,
  knownInputs: ReadonlySet<string>,
  issues: OrchestrationLintIssue[],
): void {
  if (seenStepIds.has(step.id)) {
    issues.push({
      code: 'DUPLICATE_STEP_ID',
      severity: 'error',
      path,
      message: `Duplicate step ID "${step.id}" makes diffs and branch mapping ambiguous.`,
    })
  }
  seenStepIds.add(step.id)
  const disc = resolveWireStepDiscriminator(step)
  if (!isValidNativeWireStepType(disc.type, disc.subType)) {
    issues.push({
      code: 'INVALID_WIRE_STEP_TYPE',
      severity: 'error',
      path,
      message: `Step "${step.name}" serializes non-native wire discriminator "${disc.type}"${disc.subType ? `/${disc.subType}` : ''}; EnterpriseOne 9.2 requires ServiceRequest + subType or one of the 8 native step types.`,
    })
  }
  lintStepBehavior(step, path, doc, knownInputs, issues)
}

/**
 * Runs static preflight linting on an `OrchestrationDocument` and its resolved dependencies.
 *
 * @public
 */
export function lintOrchestrationDocument(
  doc: OrchestrationDocument,
  dependencies: readonly UdoDependencyRef[] = [],
): readonly OrchestrationLintIssue[] {
  const issues: OrchestrationLintIssue[] = []
  if (doc.steps.length === 0) {
    issues.push({
      code: 'EMPTY_ORCHESTRATION',
      severity: 'warning',
      path: 'steps',
      message: 'Orchestration contains no steps.',
    })
  }
  const seenInputs = new Set<string>()
  for (const inp of doc.inputs) {
    if (seenInputs.has(inp.name)) {
      issues.push({
        code: 'DUPLICATE_INPUT',
        severity: 'error',
        path: `inputs.${inp.name}`,
        message: `Duplicate input parameter "${inp.name}".`,
      })
    }
    seenInputs.add(inp.name)
  }
  const seenStepIds = new Set<string>()
  walkOrchestrationSteps(doc.steps, (step, path) => {
    lintSingleStep(step, path, doc, seenStepIds, seenInputs, issues)
  })
  const unresolvedDeps = dependencies.filter(
    (d) => d.direction === 'uses' && d.lifecycle === 'draft',
  )
  for (const dep of unresolvedDeps) {
    issues.push({
      code: 'UNSHARED_DEPENDENCY',
      severity: 'warning',
      path: `dependencies.${dep.omwObjectName}`,
      message: `Dependency "${dep.name}" (${dep.omwObjectName}) is still a local draft and must be approved in OMW alongside this orchestration.`,
    })
  }
  return issues
}
