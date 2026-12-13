import type { UdoDependencyRef, UdoLifecycleState } from './udo-catalog.ts'

// Lossless EnterpriseOne Orchestration Graph IR, round-trip serializer, schema-aware structural
// diff engine, and static preflight linter.
//
// Core invariant: every parsed OrchestrationDocument retains its immutable `rawSnapshot` and
// unknown fields (`extra`) on every step/input/output so serializing back to Studio `metaData`
// never silently strips undocumented Oracle Tools fields.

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
  | 'Unknown'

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

const STEP_TYPE_MAP: Readonly<Record<string, OrchestrationStepType>> = {
  servicerequest: 'ServiceRequest',
  formrequest: 'FormRequest',
  form_request: 'FormRequest',
  datarequest: 'DataRequest',
  data_request: 'DataRequest',
  connector: 'Connector',
  custom: 'Custom',
  customrequest: 'Custom',
  report: 'Report',
  message: 'Message',
  rule: 'Rule',
  orchestration: 'Orchestration',
  notification: 'Notification',
  logicextension: 'LogicExtension',
  lex: 'LogicExtension',
  watchlist: 'Watchlist',
  watchlists: 'Watchlist',
  attachment: 'Attachment',
  attachments: 'Attachment',
  crossreference: 'CrossReference',
  xref: 'CrossReference',
  whitelist: 'WhiteList',
  wlst: 'WhiteList',
}

function normalizeStepType(rawType: string, rawSubType?: string): OrchestrationStepType {
  const subKey = (rawSubType ?? '').trim().toLowerCase().replaceAll(/[\s-]/g, '')
  if (subKey !== '' && STEP_TYPE_MAP[subKey] !== undefined) {
    return STEP_TYPE_MAP[subKey]
  }
  const typeKey = rawType.trim().toLowerCase().replaceAll(/[\s-]/g, '')
  return STEP_TYPE_MAP[typeKey] ?? 'Unknown'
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
    out.push({
      name,
      type: normalizeDataType(item['type']),
      defaultValue: readOptionalString(item, 'defaultValue'),
      required: item['required'] === true ? true : undefined,
      format: readOptionalString(item, 'format'),
      extra: pickExtra(item, INPUT_KNOWN_KEYS),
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
    out.push({
      name,
      source: readOptionalString(item, 'source') ?? readOptionalString(item, 'returnControlID'),
      alias: readOptionalString(item, 'alias'),
      type: item['type'] !== undefined ? normalizeDataType(item['type']) : undefined,
      extra: pickExtra(item, OUTPUT_KNOWN_KEYS),
    })
  }
  return out
}

const TRANSFORMATION_KNOWN_KEYS = new Set(['input', 'output', 'mapFrom', 'value', 'defaultValue'])

function parseTransformations(raw: unknown): readonly StepTransformation[] {
  if (!Array.isArray(raw)) {
    return []
  }
  const out: StepTransformation[] = []
  for (const item of raw) {
    if (!isPlainRecord(item)) {
      continue
    }
    const rawInput = readString(item, 'input')
    const rawOutput = readString(item, 'output')
    const explicitMapFrom = readString(item, 'mapFrom') || readString(item, 'value')
    // Live JD Edwards Tools 9.2 Orchestrator Studio stores `{ input: <source>, output: <stepTarget> }`.
    const isJdeNativeShape = explicitMapFrom === '' && rawOutput !== ''
    const input = isJdeNativeShape ? rawOutput : rawInput
    if (input === '') {
      continue
    }
    const mapFrom = isJdeNativeShape ? rawInput : explicitMapFrom
    const extra = pickExtra(item, TRANSFORMATION_KNOWN_KEYS)
    out.push({
      input,
      mapFrom,
      defaultValue: readOptionalString(item, 'defaultValue'),
      extra: isJdeNativeShape ? { ...extra, _jdeOutputMapping: true } : extra,
    })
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

function attachWireTypeMetadata(
  stepExtra: Readonly<Record<string, unknown>>,
  rawType: string,
  normalizedType: OrchestrationStepType,
  rawSubType: string | undefined,
): Readonly<Record<string, unknown>> {
  if ((rawType === '' || rawType === normalizedType) && rawSubType === undefined) {
    return stepExtra
  }
  return {
    ...stepExtra,
    ...(rawType !== '' && rawType !== normalizedType ? { _jdeWireType: rawType } : {}),
    ...(rawSubType !== undefined ? { _jdeWireSubType: rawSubType } : {}),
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
    const id = readString(item, 'id') || readString(item, 'stepId') || `${prefix}_${i + 1}`
    const name = readString(item, 'name') || readString(item, 'udoName') || `Step ${i + 1}`
    const rawType = readString(item, 'type')
    const rawSubType = readOptionalString(item, 'subType')
    const normalizedType = normalizeStepType(rawType, rawSubType)
    out.push({
      id,
      name,
      type: normalizedType,
      udoName: readOptionalString(item, 'udoName') ?? readOptionalString(item, 'omwObjectName'),
      description: readOptionalString(item, 'description'),
      iterateOver: readOptionalString(item, 'iterateOver'),
      continueOnError: item['continueOnError'] === true ? true : undefined,
      retryCount:
        typeof item['retryCount'] === 'number' && Number.isFinite(item['retryCount'])
          ? Math.max(0, Math.floor(item['retryCount']))
          : undefined,
      errorHandler: readOptionalString(item, 'errorHandler'),
      transformations: parseTransformations(item['transformations']),
      trueActions: parseSteps(item['trueActions'], `${id}_T`),
      falseActions: parseSteps(item['falseActions'], `${id}_F`),
      extra: attachWireTypeMetadata(
        pickExtra(item, STEP_KNOWN_KEYS),
        rawType,
        normalizedType,
        rawSubType,
      ),
    })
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
    stateful: rawSnapshot['stateful'] === true ? true : undefined,
    inputs: parseInputs(rawSnapshot),
    outputs: parseOutputs(rawSnapshot),
    steps: parseSteps(rawSnapshot['orchestrationSteps'] ?? rawSnapshot['steps'], 'step'),
    sourceFingerprint: computeSourceFingerprint(rawSnapshot),
    rawSnapshot,
  }
}

function serializeTransformation(t: StepTransformation): Record<string, unknown> {
  if (t.extra['_jdeOutputMapping'] === true) {
    const rest: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(t.extra)) {
      if (k !== '_jdeOutputMapping') {
        rest[k] = v
      }
    }
    return {
      ...rest,
      input: t.mapFrom,
      output: t.input,
      ...(t.defaultValue !== undefined ? { defaultValue: t.defaultValue } : {}),
    }
  }
  return {
    ...t.extra,
    input: t.input,
    mapFrom: t.mapFrom,
    ...(t.defaultValue !== undefined ? { defaultValue: t.defaultValue } : {}),
  }
}

function stripWireMetaExtra(extra: Readonly<Record<string, unknown>>): {
  readonly restExtra: Record<string, unknown>
  readonly wireType: string | undefined
  readonly wireSubType: string | undefined
} {
  const restExtra: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(extra)) {
    if (k !== '_jdeWireType' && k !== '_jdeWireSubType') {
      restExtra[k] = v
    }
  }
  const wireType =
    typeof extra['_jdeWireType'] === 'string' && extra['_jdeWireType'] !== ''
      ? extra['_jdeWireType']
      : undefined
  const wireSubType =
    typeof extra['_jdeWireSubType'] === 'string' && extra['_jdeWireSubType'] !== ''
      ? extra['_jdeWireSubType']
      : undefined
  return { restExtra, wireType, wireSubType }
}

function optionalStepFields(step: OrchestrationStepNode): Record<string, unknown> {
  const fields: Record<string, unknown> = {}
  if (step.udoName !== undefined) {
    fields['udoName'] = step.udoName
  }
  if (step.description !== undefined) {
    fields['description'] = step.description
  }
  if (step.iterateOver !== undefined) {
    fields['iterateOver'] = step.iterateOver
  }
  if (step.continueOnError !== undefined) {
    fields['continueOnError'] = step.continueOnError
  }
  if (step.retryCount !== undefined && step.retryCount > 0) {
    fields['retryCount'] = step.retryCount
  }
  if (step.errorHandler !== undefined) {
    fields['errorHandler'] = step.errorHandler
  }
  return fields
}

function serializeStep(step: OrchestrationStepNode): Record<string, unknown> {
  const { restExtra, wireType, wireSubType } = stripWireMetaExtra(step.extra)
  const out: Record<string, unknown> = {
    ...restExtra,
    ...optionalStepFields(step),
    id: step.id,
    name: step.name,
    type: wireType ?? step.type,
    ...(wireSubType !== undefined ? { subType: wireSubType } : {}),
  }
  if (step.transformations.length > 0) {
    out['transformations'] = step.transformations.map(serializeTransformation)
  }
  if (step.type === 'Rule' || step.trueActions.length > 0 || step.falseActions.length > 0) {
    out['trueActions'] = step.trueActions.map(serializeStep)
    out['falseActions'] = step.falseActions.map(serializeStep)
  }
  return out
}

function applyDocDescription(
  base: Record<string, unknown>,
  rawSnapshot: Readonly<Record<string, unknown>>,
  description: string,
): void {
  if ('shortDesc' in rawSnapshot) {
    base['shortDesc'] = description
  }
  if ('description' in rawSnapshot || !('shortDesc' in rawSnapshot)) {
    base['description'] = description
  }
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
  base['name'] = doc.name
  applyDocDescription(base, doc.rawSnapshot, doc.description)
  base['productCode'] = doc.productCode
  if (doc.category !== undefined) {
    base['category'] = doc.category
  }
  if (doc.version !== undefined) {
    base['version'] = doc.version
  }
  if (doc.stateful !== undefined) {
    base['stateful'] = doc.stateful
  }
  const inputKey =
    Array.isArray(doc.rawSnapshot['inputs']) && !Array.isArray(doc.rawSnapshot['inputTypes'])
      ? 'inputs'
      : 'inputTypes'
  base[inputKey] = doc.inputs.map((inp) => ({
    ...inp.extra,
    name: inp.name,
    type: inp.type,
    ...(inp.defaultValue !== undefined ? { defaultValue: inp.defaultValue } : {}),
    ...(inp.required !== undefined ? { required: inp.required } : {}),
    ...(inp.format !== undefined ? { format: inp.format } : {}),
  }))
  const outputKey =
    Array.isArray(doc.rawSnapshot['outputMappings']) && !Array.isArray(doc.rawSnapshot['outputs'])
      ? 'outputMappings'
      : 'outputs'
  base[outputKey] = doc.outputs.map((out) => ({
    ...out.extra,
    name: out.name,
    ...(out.source !== undefined ? { source: out.source } : {}),
    ...(out.alias !== undefined ? { alias: out.alias } : {}),
    ...(out.type !== undefined ? { type: out.type } : {}),
  }))
  const stepsKey =
    Array.isArray(doc.rawSnapshot['steps']) && !Array.isArray(doc.rawSnapshot['orchestrationSteps'])
      ? 'steps'
      : 'orchestrationSteps'
  base[stepsKey] = doc.steps.map(serializeStep)
  return base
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
    a.continueOnError !== b.continueOnError
  ) {
    return true
  }
  return canonicalStringify(a.transformations) !== canonicalStringify(b.transformations)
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

/**
 * Computes a schema-aware structural diff between two `OrchestrationDocument` instances.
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
  const beforeInputs = new Map(before.inputs.map((i) => [i.name, i]))
  const afterInputs = new Map(after.inputs.map((i) => [i.name, i]))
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
    } else if (prev.type !== inp.type || prev.defaultValue !== inp.defaultValue) {
      entries.push({
        kind: 'changed',
        path: `inputs.${name}`,
        summary: `Changed input "${name}" (${prev.type} → ${inp.type})`,
        before: `${prev.type}=${prev.defaultValue ?? ''}`,
        after: `${inp.type}=${inp.defaultValue ?? ''}`,
      })
    }
  }
  diffStepsList(before.steps, after.steps, 'steps', entries)
  return entries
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
  if (step.iterateOver !== undefined && !knownInputs.has(step.iterateOver)) {
    issues.push({
      code: 'UNKNOWN_ITERATION_SOURCE',
      severity: 'warning',
      path,
      message: `Step "${step.name}" iterates over "${step.iterateOver}", which is not declared as an orchestration input.`,
    })
  }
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
