import {
  buildHeaderPatches,
  getFamilySchema,
  schemaFieldPath,
  type FamilyFieldSpec,
} from './family-schema.ts'
import {
  fromNativeStepDiscriminator,
  getStepKindSpec,
  isValidNativeWireStepType,
  toNativeStepDiscriminator,
} from './step-kinds.ts'
import {
  applyWirePatches,
  checkWireTree,
  diffWireTrees,
  formatWirePath,
  patchWireRows,
  readWirePath,
  type WirePatch,
  type WirePathSegment,
  type WireTreeDiffEntry,
} from './wire-patch.ts'
import type { UdoDependencyRef, UdoLifecycleState } from './udo-catalog.ts'

export * from './step-kinds.ts'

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

/** Read-only runtime system value supplied by JD Edwards on every orchestration run. @public */
export interface OrchestrationSystemValueSpec {
  readonly name: string
  readonly type: OrchestrationDataType
}

/** The 11 native JD Edwards EnterpriseOne Orchestrator Studio system values in display order. @public */
export const ORCHESTRATION_SYSTEM_VALUES: readonly OrchestrationSystemValueSpec[] = [
  { name: "User's Address Book Number", type: 'Numeric' },
  { name: "User's Name", type: 'String' },
  { name: 'User ID', type: 'String' },
  { name: 'User ID Long', type: 'String' },
  { name: 'System Date', type: 'Date' },
  { name: 'System Time', type: 'String' },
  { name: 'Orchestration Input', type: 'Object' },
  { name: 'Environment', type: 'String' },
  { name: 'Orchestration Name', type: 'String' },
  { name: 'Orchestration ID', type: 'String' },
  { name: "User's Language", type: 'String' },
]

/** Selectable EnterpriseOne Orchestration input and variable data type option. @public */
export interface OrchestrationInputTypeOption {
  readonly value: Exclude<OrchestrationDataType, 'Unknown'>
  readonly label: string
}

/** Known selectable EnterpriseOne Orchestration input and variable data types with plain labels. @public */
export const ORCHESTRATION_INPUT_TYPES: readonly OrchestrationInputTypeOption[] = [
  { value: 'String', label: 'Text' },
  { value: 'Numeric', label: 'Number' },
  { value: 'Boolean', label: 'Yes/No' },
  { value: 'Date', label: 'Date' },
  { value: 'Array', label: 'Array' },
  { value: 'Object', label: 'Object' },
  { value: 'File', label: 'File' },
]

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
  readonly source: string
  readonly target: string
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
  /** Catalog overrides are display context, never implicit wire edits. */
  readonly viewContext?: ParseOrchestrationOptions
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
 * Session allocation context for native numeric `stepId` values on newly inserted steps.
 *
 * @public
 */
export interface OrchestrationPatchOptions {
  /** Highest numeric step ID already issued in this editing session (never rewound by undo). */
  readonly stepIdHighWater?: number | undefined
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

function readExactOptionalString(record: Record<string, unknown>, key: string): string | undefined {
  const val = record[key]
  if (key === 'defaultValue' && typeof val === 'number' && Number.isFinite(val)) {
    return String(val)
  }
  return typeof val === 'string' ? val : undefined
}

function readOptionalBoolean(record: Record<string, unknown>, key: string): boolean | undefined {
  const val = record[key]
  return typeof val === 'boolean' ? val : undefined
}

/** Studio stores requiredness as a boolean or as the words `"true"` and `"false"`. */
function readRequired(record: Record<string, unknown>): boolean | undefined {
  const val = record['required']
  if (val === 'true' || val === 'false') {
    return val === 'true'
  }
  return readOptionalBoolean(record, 'required')
}

function pickExtra(
  record: Record<string, unknown>,
  knownKeys: ReadonlySet<string>,
): Readonly<Record<string, unknown>> {
  const extra = Object.fromEntries(Object.entries(record).filter(([key]) => !knownKeys.has(key)))
  return applyWirePatches(extra, [])
}

function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalStringify(item)).join(',')}]`
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => {
    if (a === b) {
      return 0
    }
    return a < b ? -1 : 1
  })
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalStringify(v)}`).join(',')}}`
}

/**
 * Computes a deterministic FNV-1a 32-bit hex fingerprint over a canonicalized JSON snapshot
 * for optimistic concurrency conflict detection and environment drift comparison.
 *
 * @public
 */
export function computeSourceFingerprint(snapshot: Readonly<Record<string, unknown>>): string {
  checkWireTree(snapshot)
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
  [/^(?:num|number|numeric|integer|int|decimal)$/, 'Numeric'],
  [/^bool(?:ean)?$/, 'Boolean'],
  [/^(?:date|time|datetime|timestamp)(?: - [dmyhs:/ .-]+)?$/, 'Date'],
  [/^(?:array|list)$/, 'Array'],
  [/^(?:file|binary)$/, 'File'],
  [/^obj(?:ect)?$/, 'Object'],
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

const orchSchema = getFamilySchema('orchestration')
function rowKeys(fields: readonly FamilyFieldSpec[] | undefined): ReadonlySet<string> {
  return new Set(fields?.flatMap((field) => field.paths.map(formatWirePath)))
}
const stepLayout = orchSchema.fields.find((field) => field.id === 'steps')?.items
const inputKeys = rowKeys(orchSchema.fields.find((field) => field.id === 'inputs')?.items)
const outputKeys = rowKeys(orchSchema.fields.find((field) => field.id === 'outputs')?.items)
const stepKeys = rowKeys(stepLayout)
const transformationFields = rowKeys(
  stepLayout?.find((field) => field.id === 'transformations')?.items,
)

function arrayValue(raw: Native, id: string): readonly unknown[] {
  const value = readWirePath(raw, arrayPath(raw, id)).value
  return Array.isArray(value) ? value : []
}

function parseInputs(rawMeta: Record<string, unknown>): readonly OrchestrationInputSpec[] {
  const candidates = arrayValue(rawMeta, 'inputs')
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
      required: readRequired(item),
      format: readExactOptionalString(item, 'format'),
      extra: pickExtra(item, inputKeys),
    })
  }
  return out
}

function parseOutputs(rawMeta: Record<string, unknown>): readonly OrchestrationOutputSpec[] {
  const candidates = arrayValue(rawMeta, 'outputs')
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
    const normalizedType = item['type'] !== undefined ? normalizeDataType(item['type']) : undefined
    const extra = pickExtra(item, outputKeys)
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

function transformationKeys(item: Record<string, unknown>): [string, string] {
  if ('output' in item) {
    return ['input', 'output']
  }
  if ('mapFrom' in item) {
    return ['mapFrom', 'input']
  }
  if ('value' in item) {
    return ['value', 'input']
  }
  return ['input', 'output']
}

function parseSingleTransformation(item: Record<string, unknown>): StepTransformation | undefined {
  const [from, to] = transformationKeys(item)
  const target = readExactOptionalString(item, to)
  if (target === undefined) {
    return undefined
  }
  return {
    source: readExactOptionalString(item, from) ?? '',
    target,
    defaultValue: readExactOptionalString(item, 'defaultValue'),
    extra: pickExtra(item, transformationFields),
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

function storedId(item: Native): string | undefined {
  for (const id of [item.stepId, item.id]) {
    if (typeof id === 'number' || (typeof id === 'string' && id !== '')) {
      return String(id)
    }
  }
  return undefined
}

const branches = ['trueActions', 'falseActions'] as const
// Object spread carries the source position through edits and moves, even for
// duplicate IDs. It stays out of the native properties and serialized JSON.
const origin = Symbol('original step')
type ProjectedStep = OrchestrationStepNode & { [origin]?: { id: string; ordinal: number } }
interface StepKeys {
  reserved: Set<string>
  ordinal: number
}

interface NativeRow {
  id: string | undefined
  row: Native
  index: number
  path: Path
  list: unknown[]
}

function* nativeRows(
  list: unknown,
  path: Path,
  reserved?: Set<string>,
  prefix = 'step',
): Generator<NativeRow> {
  if (!Array.isArray(list)) {
    return
  }
  for (const [index, row] of list.entries()) {
    if (isPlainRecord(row)) {
      const id = reserved ? localStepId(row, prefix, index, reserved) : storedId(row)
      yield { id, row, index, path, list }
      for (const branch of branches) {
        const suffix = branch === 'trueActions' ? '_T' : '_F'
        const childPrefix = reserved ? String(id) + suffix : ''
        yield* nativeRows(row[branch], [...path, index, branch], reserved, childPrefix)
      }
    }
  }
}

function reservedIds(list: unknown): Set<string> {
  const ids = new Set<string>()
  for (const { id } of nativeRows(list, [])) {
    if (id !== undefined) {
      ids.add(id)
    }
  }
  return ids
}

function localStepId(item: Native, prefix: string, index: number, reserved: Set<string>): string {
  const stored = storedId(item)
  if (stored !== undefined) {
    return stored
  }
  let key = prefix + '_' + String(index + 1)
  while (reserved.has(key)) {
    key += '_'
  }
  reserved.add(key)
  return key
}

function stepName(item: Record<string, unknown>, index: number): string {
  return (
    readString(item, 'name') ||
    readString(item, 'udoName') ||
    readString(item, 'omwObjectName') ||
    `Step ${index + 1}`
  )
}

function retryCount(item: Record<string, unknown>): number | undefined {
  const value = item.retryCount
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(0, Math.floor(value))
    : undefined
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
  id: string,
  index: number,
  keys: StepKeys,
): ProjectedStep {
  const objectKey = resolveStepObjectKey(item)
  const udoName = objectKey !== undefined ? readExactOptionalString(item, objectKey) : undefined
  const name = stepName(item, index)
  const rawType = readString(item, 'type')
  const rawSubType = readExactOptionalString(item, 'subType')
  const normalizedType = fromNativeStepDiscriminator(rawType, rawSubType)
  return {
    [origin]: { id, ordinal: keys.ordinal++ },
    id,
    name,
    type: normalizedType,
    udoName,
    description: readExactOptionalString(item, 'description'),
    iterateOver: readExactOptionalString(item, 'iterateOver'),
    continueOnError: readOptionalBoolean(item, 'continueOnError'),
    retryCount: retryCount(item),
    errorHandler: readExactOptionalString(item, 'errorHandler'),
    transformations: parseTransformations(item['transformations']),
    trueActions: parseSteps(item['trueActions'], `${id}_T`, keys),
    falseActions: parseSteps(item['falseActions'], `${id}_F`, keys),
    extra: pickExtra(item, stepKeys),
  }
}

function parseSteps(
  rawSteps: unknown,
  prefix: string,
  keys: StepKeys = { reserved: reservedIds(rawSteps), ordinal: 0 },
): readonly OrchestrationStepNode[] {
  if (!Array.isArray(rawSteps)) {
    return []
  }
  const out: OrchestrationStepNode[] = []
  for (let i = 0; i < rawSteps.length; i += 1) {
    const item: unknown = rawSteps[i]
    if (!isPlainRecord(item)) {
      continue
    }
    out.push(parseSingleStep(item, localStepId(item, prefix, i, keys.reserved), i, keys))
  }
  return out
}

/**
 * Parses Studio `metaData` JSON into a lossless `OrchestrationDocument` retaining an immutable `rawSnapshot`.
 * Treat the snapshot as read-only. Projected extras are detached and numeric defaults use decimal text.
 *
 * @public
 */
export function parseOrchestrationMetadata(
  metaData: Readonly<Record<string, unknown>>,
  options: ParseOrchestrationOptions,
): OrchestrationDocument {
  const rawSnapshot = applyWirePatches(metaData, [])
  return {
    omwObjectName: options.omwObjectName,
    viewContext: { ...options },
    name: options.name ?? (readString(rawSnapshot, 'name') || options.omwObjectName),
    description:
      options.description ??
      (readString(rawSnapshot, 'shortDesc') || readString(rawSnapshot, 'description')),
    productCode: options.productCode ?? readString(rawSnapshot, 'productCode'),
    category: options.category ?? readOptionalString(rawSnapshot, 'category'),
    lifecycle: options.lifecycle ?? 'unknown',
    version: readOptionalString(rawSnapshot, 'version'),
    stateful: readOptionalBoolean(rawSnapshot, 'stateful'),
    inputs: parseInputs(rawSnapshot),
    outputs: parseOutputs(rawSnapshot),
    steps: parseSteps(arrayValue(rawSnapshot, 'steps'), 'step'),
    sourceFingerprint: computeSourceFingerprint(rawSnapshot),
    rawSnapshot,
  }
}

type Native = Record<string, unknown>
type Path = readonly WirePathSegment[]

function arrayPath(raw: Native, fieldId: string): Path {
  const field = orchSchema.fields.find((f) => f.id === fieldId)
  if (!field) {
    throw new RangeError('Unknown orchestration field')
  }
  return (
    field.paths.find((p) => Array.isArray(readWirePath(raw, p).value)) ??
    schemaFieldPath(field, raw)
  )
}

function leaf(patches: WirePatch[], key: string, before: unknown, after: unknown): void {
  if (before === after) {
    return
  }
  if (after === undefined) {
    patches.push({ op: 'clear', path: [key] })
  } else {
    patches.push({ op: 'set', path: [key], value: after })
  }
}

function extraPatches(
  raw: Native,
  extra: Readonly<Native>,
  modeled: ReadonlySet<string>,
): WirePatch[] {
  const patches: WirePatch[] = []
  const original = pickExtra(raw, modeled)
  for (const key of new Set([...Object.keys(original), ...Object.keys(extra)])) {
    if (modeled.has(key)) {
      continue
    }
    const next = Object.hasOwn(extra, key) ? extra[key] : undefined
    if (diffWireTrees(original[key], next).length) {
      leaf(patches, key, original[key], next)
    }
  }
  return patches
}

function inputEdits(
  raw: Native,
  row: OrchestrationInputSpec,
  _index: number,
  inserting: boolean,
): WirePatch[] {
  const patches = extraPatches(raw, row.extra, inputKeys)
  leaf(patches, 'name', readString(raw, 'name'), row.name)
  leaf(patches, 'type', inserting ? undefined : normalizeDataType(raw.type), row.type)
  leaf(patches, 'required', readRequired(raw), row.required ?? undefined)
  for (const key of ['defaultValue', 'format'] as const) {
    leaf(patches, key, readExactOptionalString(raw, key), row[key])
  }
  return patches
}

function outputName(raw: Native): string {
  return readString(raw, 'name') || readString(raw, 'alias')
}

function outputEdits(raw: Native, row: OrchestrationOutputSpec): WirePatch[] {
  const patches = extraPatches(raw, row.extra, outputKeys)
  const sourceKey =
    typeof raw.source !== 'string' && 'returnControlID' in raw ? 'returnControlID' : 'source'
  const nameKey = !('name' in raw) && 'alias' in raw ? 'alias' : 'name'
  leaf(patches, nameKey, outputName(raw), row.name)
  leaf(patches, sourceKey, readExactOptionalString(raw, sourceKey), row.source)
  if (typeof raw.source === 'string' && row.source === undefined && 'returnControlID' in raw) {
    patches.push({ op: 'clear', path: ['returnControlID'] })
  }
  leaf(patches, 'alias', readExactOptionalString(raw, 'alias'), row.alias)
  leaf(patches, 'type', raw.type === undefined ? undefined : normalizeDataType(raw.type), row.type)
  return patches
}

function transformationEdits(raw: Native, row: StepTransformation): WirePatch[] {
  const patches = extraPatches(raw, row.extra, transformationFields)
  const [from, to] = transformationKeys(raw)
  const previous = readExactOptionalString(raw, from) ?? ''
  leaf(patches, from, Object.keys(raw).length ? previous : undefined, row.source)
  leaf(patches, to, readExactOptionalString(raw, to), row.target)
  leaf(patches, 'defaultValue', readExactOptionalString(raw, 'defaultValue'), row.defaultValue)
  return patches
}

interface StepIds {
  readonly required: boolean
  highest: number
}

function stepIds(doc: OrchestrationDocument, options?: OrchestrationPatchOptions): StepIds {
  const ids = { required: doc.rawSnapshot.requireStepId === true, highest: 0 }
  if (ids.required) {
    for (const id of reservedIds(arrayValue(doc.rawSnapshot, 'steps'))) {
      if (Number.isSafeInteger(Number(id))) {
        ids.highest = Math.max(ids.highest, Number(id))
      }
    }
    walkOrchestrationSteps(doc.steps, (step) => {
      const id = Number(step.id)
      if (Number.isSafeInteger(id)) {
        ids.highest = Math.max(ids.highest, id)
      }
    })
  }
  const highWater = options?.stepIdHighWater
  if (highWater !== undefined) {
    if (!Number.isSafeInteger(highWater) || highWater < 0) {
      throw new RangeError('Step ID high-water must be a non-negative safe integer')
    }
    ids.highest = Math.max(ids.highest, highWater)
  }
  return ids
}

function allocateStepId(ids: StepIds): number {
  if (ids.highest >= Number.MAX_SAFE_INTEGER) {
    throw new RangeError('Step ID allocation overflow')
  }
  ids.highest += 1
  return ids.highest
}

function editIdentity(
  patches: WirePatch[],
  raw: Native,
  step: OrchestrationStepNode,
  ids: StepIds,
): void {
  const number = /^(0|[1-9]\d*)$/.test(step.id) && Number.isSafeInteger(Number(step.id))
  if (ids.required) {
    leaf(patches, 'id', raw.id, undefined)
    leaf(patches, 'stepId', raw.stepId, number ? Number(step.id) : allocateStepId(ids))
    return
  }
  if (step.id.startsWith('draft_step_') || step.id === '') {
    leaf(patches, 'id', raw.id, undefined)
    leaf(patches, 'stepId', raw.stepId, undefined)
    return
  }
  const key = 'stepId' in raw || (number && !('id' in raw)) ? 'stepId' : 'id'
  const value = key === 'stepId' && number ? Number(step.id) : step.id
  leaf(patches, key, raw[key], value)
}

function stepEdits(
  raw: Native,
  step: OrchestrationStepNode,
  index: number,
  previousId: string | undefined,
  ids: StepIds,
  inserting: boolean,
): WirePatch[] {
  const patches = extraPatches(raw, step.extra, stepKeys)
  if (inserting || previousId !== step.id) {
    editIdentity(patches, raw, step, ids)
  }
  leaf(patches, 'name', inserting ? undefined : stepName(raw, index), step.name)
  const rawSub = readExactOptionalString(raw, 'subType')
  if (inserting || fromNativeStepDiscriminator(readString(raw, 'type'), rawSub) !== step.type) {
    const disc = toNativeStepDiscriminator(step.type)
    leaf(patches, 'type', raw.type, disc.type)
    leaf(patches, 'subType', raw.subType, disc.subType)
  }
  const objectKey = resolveStepObjectKey(raw) ?? 'omwObjectName'
  leaf(patches, objectKey, readExactOptionalString(raw, objectKey), step.udoName)
  for (const key of ['description', 'iterateOver', 'errorHandler'] as const) {
    leaf(patches, key, readExactOptionalString(raw, key), step[key])
  }
  leaf(
    patches,
    'continueOnError',
    readOptionalBoolean(raw, 'continueOnError'),
    step.continueOnError ?? undefined,
  )
  leaf(patches, 'retryCount', retryCount(raw), step.retryCount)
  patches.push(
    ...patchWireRows(['transformations'], raw.transformations, step.transformations, {
      key: (t) => t.target,
      originalKey: (item) => readExactOptionalString(item, transformationKeys(item)[1]),
      edit: transformationEdits,
    }),
  )
  return patches
}

function stepList(path: Path, doc: OrchestrationDocument, ids: StepIds): WirePatch[] {
  const root = applyWirePatches({ steps: arrayValue(doc.rawSnapshot, 'steps') }, []).steps
  const sources = Array.from(nativeRows(root, path, reservedIds(root)))
  const byId = new Map<string, NativeRow>()
  for (const source of sources) {
    const id = source.id
    if (
      id !== undefined &&
      (!ids.required || source.row.stepId !== undefined || !storedId(source.row))
    ) {
      byId.set(id, source)
    }
  }
  const used = new Set<NativeRow>()
  const patches: WirePatch[] = []
  const removals: (() => void)[] = []
  function findSource(step: ProjectedStep): NativeRow | undefined {
    const original = step[origin]
    if (original && sources[original.ordinal]?.id === original.id) {
      return sources[original.ordinal]
    }
    return byId.get(step.id)
  }
  function placeRow(list: unknown[], target: Path, index: number, step: ProjectedStep): Native {
    const slot = findSource(step)
    if (!slot || used.has(slot)) {
      const edits = stepEdits({}, step, index, undefined, ids, true)
      patches.push({ op: 'insert', path: target, index, value: applyWirePatches({}, edits) })
      const row = {}
      list.splice(index, 0, row)
      return row
    }
    used.add(slot)
    const row = slot.row
    if (list[index] !== row) {
      const fromIndex = slot.list.indexOf(row)
      if (slot.list !== list) {
        const source = Array.from(nativeRows(root, path)).find((s) => s.row === row)
        if (!source) {
          throw new TypeError('Missing step transfer source')
        }
        patches.push({ op: 'transfer', fromPath: source.path, fromIndex, path: target, index })
      } else {
        patches.push({ op: 'move', path: target, fromIndex, toIndex: index })
      }
      slot.list.splice(fromIndex, 1)
      list.splice(index, 0, row)
    }
    const edits = stepEdits(row, step, slot.index, slot.id, ids, false)
    for (const edit of edits) {
      patches.push({ ...edit, path: [...target, index, ...edit.path] })
    }
    return row
  }
  // Place parents first. Their paths stay fixed as descendants are transferred
  // from the remaining suffixes. Defer deletion until every source has been used.
  function place(list: unknown[], target: Path, steps: readonly OrchestrationStepNode[]): void {
    let index = 0
    for (const step of steps) {
      while (index < list.length && !isPlainRecord(list[index])) {
        index++
      }
      const row = placeRow(list, target, index, step)
      for (const branch of branches) {
        const children = row[branch]
        if (step[branch].length || Array.isArray(children)) {
          const next = Array.isArray(children) ? children : []
          row[branch] = next
          place(next, [...target, index, branch], step[branch])
        }
      }
      index++
    }
    removals.push(() => {
      for (let i = list.length - 1; i >= index; i--) {
        if (isPlainRecord(list[i])) {
          patches.push({ op: 'delete', path: target, index: i })
        }
      }
    })
  }
  if (Array.isArray(root)) {
    place(root, path, doc.steps)
  }
  for (const remove of removals) {
    remove()
  }
  return patches
}

function headerEdits(doc: OrchestrationDocument): WirePatch[] {
  const raw = doc.rawSnapshot
  const context = doc.viewContext
  const patches = buildHeaderPatches(raw, doc.name, doc.description, doc.omwObjectName).filter(
    (p) =>
      p.path[0] === 'name' ? doc.name !== context?.name : doc.description !== context?.description,
  )
  leaf(
    patches,
    'productCode',
    context?.productCode ?? readString(raw, 'productCode'),
    doc.productCode,
  )
  leaf(patches, 'category', context?.category ?? readOptionalString(raw, 'category'), doc.category)
  leaf(patches, 'version', readOptionalString(raw, 'version'), doc.version)
  leaf(patches, 'stateful', readOptionalBoolean(raw, 'stateful'), doc.stateful)
  return patches
}

/** Computes native edits without rebuilding sibling records or materializing absent lists. @public */
export function diffOrchestrationToPatches(
  doc: OrchestrationDocument,
  options?: OrchestrationPatchOptions,
): readonly WirePatch[] {
  checkWireTree(doc.steps)
  const raw = doc.rawSnapshot
  checkWireTree(raw)
  const inputs = arrayPath(raw, 'inputs')
  const outputs = arrayPath(raw, 'outputs')
  const steps = arrayPath(raw, 'steps')
  return [
    ...headerEdits(doc),
    ...patchWireRows(inputs, readWirePath(raw, inputs).value, doc.inputs, {
      key: (i) => i.name,
      originalKey: (item) => readString(item, 'name') || undefined,
      edit: inputEdits,
    }),
    ...patchWireRows(outputs, readWirePath(raw, outputs).value, doc.outputs, {
      key: (o) => o.name,
      originalKey: (item) => outputName(item) || undefined,
      edit: outputEdits,
    }),
    ...stepList(steps, doc, stepIds(doc, options)),
  ]
}

/** Applies the outgoing edits directly to the original Studio wire document. @public */
export function serializeOrchestrationMetadata(
  doc: OrchestrationDocument,
  options?: OrchestrationPatchOptions,
): Record<string, unknown> {
  return applyWirePatches(doc.rawSnapshot, diffOrchestrationToPatches(doc, options))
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
      extra: pickExtra(item, outputKeys),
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
  checkWireTree(steps)
  visitSteps(steps, visitor, prefix)
}

function visitSteps(
  steps: readonly OrchestrationStepNode[],
  visitor: (step: OrchestrationStepNode, path: string) => void,
  prefix: string,
): void {
  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i]
    if (step === undefined) {
      continue
    }
    const path = `${prefix}[${i}]`
    visitor(step, path)
    if (step.trueActions.length > 0) {
      visitSteps(step.trueActions, visitor, `${path}.trueActions`)
    }
    if (step.falseActions.length > 0) {
      visitSteps(step.falseActions, visitor, `${path}.falseActions`)
    }
  }
}

/** Shows values in full. Strings are quoted only when a value of another type reads the same. */
function displayPair(before: unknown, after: unknown): (string | undefined)[] {
  const plain = [before, after].map((value) =>
    typeof value === 'string' ? value : canonicalStringify(value),
  )
  return plain[0] === plain[1] ? [before, after].map(canonicalStringify) : plain
}

function change(
  kind: OrchestrationDiffKind,
  path: string,
  before: unknown,
  after: unknown,
): OrchestrationDiffEntry {
  const [left, right] = displayPair(before, after)
  return {
    kind,
    path,
    summary: `${kind.charAt(0).toUpperCase() + kind.slice(1)} ${path}`,
    before: left,
    after: right,
  }
}

/** Returns no entries when the values have no semantic reading, so the caller reports wire paths. */
type SemanticDiff = (a: unknown, b: unknown, path: string) => OrchestrationDiffEntry[]
type Parts = Readonly<Record<string, SemanticDiff>>
interface RowKind {
  readonly name: (row: Native, index: number, reserved: Set<string>) => string
  readonly parts: Parts
  readonly keys: ReadonlySet<string>
}

type NamedRows = Map<string, { row: Native; index: number }>
function namedRows(value: unknown, kind: RowKind): NamedRows | undefined {
  const rows: NamedRows = new Map()
  if (value === undefined) {
    return rows
  }
  if (!Array.isArray(value)) {
    return undefined
  }
  const reserved = reservedIds(value)
  for (const [index, row] of value.entries()) {
    if (!isPlainRecord(row)) {
      return undefined
    }
    const id = kind.name(row, index, reserved)
    if (!id || rows.has(id)) {
      return undefined
    }
    rows.set(id, { row, index })
  }
  return rows
}

const BARE_ID = /^[A-Za-z0-9_-]+$/
const RESERVED_SEG =
  /^(?:wire|true|false|outputMappings|formOutputMappings|gridOutputMappings|ruleOutputMapping)$/i
type Keys = ReadonlySet<string>
type DiffEntries = OrchestrationDiffEntry[]
const rowPath = (group: string, id: string) =>
  BARE_ID.test(id) && !RESERVED_SEG.test(id) ? `${group}.${id}` : `${group}[${JSON.stringify(id)}]`

function diffRows(a: unknown, b: unknown, group: string, kind: RowKind): DiffEntries {
  const [left, right] = [namedRows(a, kind), namedRows(b, kind)]
  if (!left || !right) {
    return []
  }
  const entries: DiffEntries = []
  for (const [id, { row }] of left) {
    if (!right.has(id)) {
      entries.push(change('removed', rowPath(group, id), row, undefined))
    }
  }
  for (const [id, { row, index }] of right) {
    const prev = left.get(id)
    const path = rowPath(group, id)
    if (!prev) {
      entries.push(change('added', path, undefined, row))
      continue
    }
    if (prev.index !== index) {
      entries.push(change('reordered', path, prev.index + 1, index + 1))
    }
    entries.push(...diffParts(prev.row, row, path, kind.parts, kind.keys))
  }
  return entries
}

const fieldPath = (path: string, segments: readonly (string | number)[]) => {
  const field = formatWirePath(segments)
  return path + (field.startsWith('[') ? '' : '.') + field
}

const moveToWire = (parts: Parts, key: string, keys: Keys, reserved: Set<string>) => {
  const lower = key.toLowerCase()
  return (
    parts === stepMappingParts ||
    lower === 'wire' ||
    (parts === stepParts && /^(?:true|false)$/.test(lower)) ||
    (parts === mappingParts && Object.hasOwn(parts, key)) ||
    (!keys.has(key) && reserved.has(lower))
  )
}

function diffParts(a: Native, b: Native, path: string, parts: Parts, keys: Keys): DiffEntries {
  const byKey = new Map<string, WireTreeDiffEntry[]>()
  for (const diff of diffWireTrees(a, b)) {
    const key = String(diff.segments[0])
    byKey.set(key, [...(byKey.get(key) ?? []), diff])
  }
  const reserved = new Set([...Object.keys(parts), ...keys].map((k) => k.toLowerCase()))
  const [fields, nested]: [DiffEntries, DiffEntries] = [[], []]
  for (const [key, diffs] of byKey) {
    const entries =
      (Object.hasOwn(parts, key) ? parts[key] : undefined)?.(a[key], b[key], path) ?? []
    nested.push(...entries)
    if (!entries.length) {
      const base = moveToWire(parts, key, keys, reserved) ? path + '.wire' : path
      fields.push(
        ...diffs.map((d) => change('changed', fieldPath(base, d.segments), d.before, d.after)),
      )
    }
  }
  return [...fields, ...nested]
}

function diffSlot(a: unknown, b: unknown, path: string, keys: Keys, parts?: Parts): DiffEntries {
  if (!diffWireTrees(a, b).length) {
    return []
  }
  const [l, r] = [a, b].map((row) => (row === undefined && parts === mappingParts ? {} : row))
  const entries =
    isPlainRecord(l) && isPlainRecord(r) ? diffParts(l, r, path, parts ?? {}, keys) : []
  if (entries.length) {
    return entries
  }
  if (a === undefined) {
    return [change('added', path, a, b)]
  }
  return [change(b === undefined ? 'removed' : 'changed', path, a, b)]
}

function diffSlots(a: unknown, b: unknown, path: string, keys: Keys, parts?: Parts): DiffEntries {
  const [left, right]: unknown[] = [a ?? [], b ?? []]
  return Array.isArray(left) && Array.isArray(right)
    ? (left.length > right.length ? left : right).flatMap((_, i) =>
        diffSlot(left[i], right[i], `${path}[${i}]`, keys, parts),
      )
    : []
}

function ruleRows(value: unknown): unknown {
  if (!isPlainRecord(value)) {
    return value
  }
  return Object.keys(value).length ? [value] : []
}

const mappingKeys: Keys = new Set([
  ...outputKeys,
  ...'id outputName variableName alias formIndex rowsOnly'.split(' '),
])
const mappingRow: RowKind = {
  name: (row) =>
    ['name', 'outputName', 'variableName', 'id'].map((k) => readString(row, k)).find(Boolean) ?? '',
  parts: {},
  keys: mappingKeys,
}
const mapSlots =
  (k: string): SemanticDiff =>
  (a, b, p) =>
    diffSlots(a, b, `${p}.${k}`, mappingKeys, mappingParts)
const mappingParts: Parts = {
  outputMappings: (a, b, path) => diffRows(a, b, path + '.outputMappings', mappingRow),
  formOutputMappings: mapSlots('formOutputMappings'),
  gridOutputMappings: mapSlots('gridOutputMappings'),
  ruleOutputMapping: (a, b, path) =>
    Array.isArray(a) || Array.isArray(b)
      ? []
      : diffRows(ruleRows(a), ruleRows(b), path + '.ruleOutputMapping', mappingRow),
}

const stepMappingParts: Parts = { ...mappingParts }
function diffStepOutputs(a: unknown, b: unknown, path: string): DiffEntries {
  const [left, right] = [a ?? {}, b ?? {}]
  return isPlainRecord(left) && isPlainRecord(right)
    ? diffParts(left, right, path + '.outputMappings', stepMappingParts, mappingKeys)
    : diffRows(a, b, path + '.outputMappings', mappingRow)
}

const stepParts: Parts = {
  outputMappings: diffStepOutputs,
  transformations: (a, b, path) => diffSlots(a, b, path + '.transformations', transformationFields),
  trueActions: (a, b, path) => diffRows(a, b, path + '.true', stepRow),
  falseActions: (a, b, path) => diffRows(a, b, path + '.false', stepRow),
}
const stepRow: RowKind = {
  name: (row, index, reserved) => localStepId(row, 'step', index, reserved),
  parts: stepParts,
  keys: stepKeys,
}

function diffRequired(a: unknown, b: unknown, path: string): OrchestrationDiffEntry[] {
  if ((readRequired({ required: a }) === true) === (readRequired({ required: b }) === true)) {
    return []
  }
  const [before, after] = [a, b].map((value) => (value === undefined ? false : value))
  return [change('changed', path + '.required', before, after)]
}

const inputParts: Parts = {
  required: diffRequired,
  array: (a, b, path) => diffSlots(a, b, path + '.array', inputKeys, inputParts),
}
const rootGroups: Readonly<Record<string, RowKind>> = {
  inputs: { name: (row) => readString(row, 'name'), parts: inputParts, keys: inputKeys },
  outputs: { name: outputName, parts: {}, keys: outputKeys },
  inputsToOutputMappings: mappingRow,
  variablesToOutputMappings: mappingRow,
  systemValuesToOutputMappings: mappingRow,
  steps: stepRow,
}

function groupKey(raw: Native, group: string): string {
  return group.endsWith('ToOutputMappings') ? group : formatWirePath(arrayPath(raw, group))
}

/** Equivalent documents list their differences in the same order. */
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortKeys)
  }
  return isPlainRecord(value)
    ? Object.fromEntries(
        Object.keys(value)
          .sort()
          .map((key) => [key, sortKeys(value[key])]),
      )
    : value
}

function wireChange(d: WireTreeDiffEntry, hasShortDescription: boolean): OrchestrationDiffEntry {
  let path = 'wire.' + d.path
  if (d.path === 'name') {
    path = 'meta.name'
  }
  if ((d.path === 'description' && !hasShortDescription) || d.path === 'shortDesc') {
    path = 'meta.description'
  }
  return change(d.kind, path, d.before, d.after)
}

/** Derives summaries from the actual outgoing trees, falling back to native paths for opaque data. @public */
export function diffOrchestrationDocuments(
  before: OrchestrationDocument,
  after: OrchestrationDocument,
): readonly OrchestrationDiffEntry[] {
  const left = sortKeys(serializeOrchestrationMetadata(before)) as Native
  const right = sortKeys(serializeOrchestrationMetadata(after)) as Native
  const diffs = diffWireTrees(left, right)
  if (!diffs.length) {
    return []
  }
  const entries: OrchestrationDiffEntry[] = []
  const covered = new Set<string>()
  for (const [group, kind] of Object.entries(rootGroups)) {
    const key = groupKey(left, group)
    const other = groupKey(right, group)
    if (key !== other && key in left && other in right) {
      continue
    }
    const root = key in left ? key : other
    if (!diffs.some((d) => d.segments[0] === root)) {
      continue
    }
    const rows = diffRows(left[root], right[root], group, kind)
    if (rows.length) {
      covered.add(root)
    }
    entries.push(...rows)
  }
  for (const diff of diffs) {
    if (!covered.has(String(diff.segments[0]))) {
      entries.push(wireChange(diff, 'shortDesc' in left || 'shortDesc' in right))
    }
  }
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

function lintStepWireDiscriminator(
  step: OrchestrationStepNode,
  path: string,
  disc: NativeStepDiscriminator,
  issues: OrchestrationLintIssue[],
): void {
  if (isValidNativeWireStepType(disc.type, disc.subType)) {
    return
  }
  const isLegacyBoundServiceRequest =
    disc.type === 'ServiceRequest' && disc.subType === undefined && Boolean(step.udoName?.trim())
  issues.push({
    code: 'INVALID_WIRE_STEP_TYPE',
    severity: isLegacyBoundServiceRequest ? 'warning' : 'error',
    path,
    message: isLegacyBoundServiceRequest
      ? `Step "${step.name}" uses legacy pre-9.2.4 "ServiceRequest" wire format without a subType; it runs on EnterpriseOne 9.2 but needs a subType before editing.`
      : `Step "${step.name}" serializes non-native wire discriminator "${disc.type}"${disc.subType ? `/${disc.subType}` : ''}; EnterpriseOne 9.2 requires ServiceRequest + subType or one of the 8 native step types.`,
  })
}

function lintSingleStep(
  step: OrchestrationStepNode,
  stepNumber: number,
  path: string,
  doc: OrchestrationDocument,
  discriminator: NativeStepDiscriminator,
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
  lintStepWireDiscriminator(step, path, discriminator, issues)
  if (getStepKindSpec(step.type)?.componentId !== undefined && !step.udoName?.trim()) {
    issues.push({
      code: 'UNBOUND_STEP',
      severity: 'error',
      path,
      message: `Step ${stepNumber} has no component. Choose one or remove the step`,
    })
  }
  lintStepBehavior(step, path, doc, knownInputs, issues)
}

type FlowTypes = Map<string, OrchestrationDataType>

function stepOutputTypes(step: OrchestrationStepNode): FlowTypes {
  const mappings: OrchestrationOutputSpec[] = []
  collectStepOutputMappings(step, mappings, new Set())
  const types: FlowTypes = new Map()
  for (const output of [...parseOutputs(step.extra), ...mappings]) {
    const type = output.type ?? 'Unknown'
    const id = readOptionalString(output.extra, 'id')
    for (const name of [output.name, output.alias, id]) {
      if (name) {
        types.set(name, type)
        types.set(step.id + '.' + name, type)
        types.set(step.name + '.' + name, type)
      }
    }
    if (output.source) {
      types.set(output.source, type)
    }
  }
  if (step.udoName && !types.size && !step.extra.outputs && !step.extra.outputMappings) {
    types.set(step.id + '.*', 'Unknown').set(step.name + '.*', 'Unknown')
  }
  return types
}

function wiredInput(raw: unknown) {
  return isPlainRecord(raw) && transformationKeys(raw)[0] !== 'value'
    ? parseSingleTransformation(raw)
    : undefined
}

function mappingType(extra: Native) {
  return normalizeDataType(extra.targetType ?? extra.inputType ?? extra.type ?? 'Unknown')
}

const STEP_SOURCE = /^(?!(?:inputs|variables|systemValues)\.)[^.]+\..+/

function lintStepMappings(
  row: Native,
  path: string,
  available: FlowTypes,
  outputs: ReadonlySet<string>,
  issues: OrchestrationLintIssue[],
): void {
  if (!Array.isArray(row.transformations)) {
    return
  }
  const inputs = new Map(parseInputs(row).map((input) => [input.name, input.type]))
  for (const [index, raw] of row.transformations.entries()) {
    const mapping = wiredInput(raw)
    if (!mapping?.source) {
      continue
    }
    const { source, target, extra } = mapping
    const key = source.replace(/^\$?steps?\./, '')
    const actual = available.get(key) ?? available.get(key.replace(/\..*$/, '.*'))
    const at = path + '.transformations[' + index + ']'
    if (actual === undefined) {
      if (outputs.has(key) || STEP_SOURCE.test(source)) {
        const message = `No earlier step provides "${source}" for "${target}".`
        issues.push({ code: 'UNKNOWN_STEP_OUTPUT', severity: 'error', path: at, message })
      }
      continue
    }
    const expected = inputs.get(target) ?? mappingType(extra)
    if (actual !== expected && ![actual, expected].includes('Unknown')) {
      const message = `Input "${target}" expects ${expected} but "${source}" provides ${actual}.`
      issues.push({ code: 'TYPE_MISMATCH', severity: 'error', path: at, message })
    }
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
  const flow: FlowTypes = new Map()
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
    flow.set(inp.name, inp.type).set('inputs.' + inp.name, inp.type)
    for (const field of parseInputs({ inputs: inp.extra.array })) {
      flow.set(inp.name + '.' + field.name, field.type)
    }
  }
  const outputs = new Map<OrchestrationStepNode, FlowTypes>()
  walkOrchestrationSteps(doc.steps, (step) => outputs.set(step, stepOutputTypes(step)))
  const outputNames = new Set([...outputs.values()].flatMap((types) => [...types.keys()]))
  const scopes = new Map<string, FlowTypes>([['steps', flow]])
  const wire = serializeOrchestrationMetadata(doc)
  const rows = nativeRows(arrayValue(wire, 'steps'), ['steps'])
  const seenStepIds = new Set<string>()
  let stepNumber = 0
  walkOrchestrationSteps(doc.steps, (step) => {
    stepNumber += 1
    const next = rows.next()
    if (next.done) {
      throw new TypeError('Missing outgoing step')
    }
    const { row, path, index } = next.value
    const available = scopes.get(formatWirePath(path)) ?? flow
    lintStepMappings(row, formatWirePath([...path, index]), available, outputNames, issues)
    for (const [name, type] of outputs.get(step) ?? []) {
      available.set(name, type)
    }
    for (const branch of branches) {
      if (step[branch].length) {
        scopes.set(formatWirePath([...path, index, branch]), new Map(available))
      }
    }
    const disc = {
      type: readExactOptionalString(row, 'type') ?? '',
      subType:
        row.subType === undefined
          ? undefined
          : (readExactOptionalString(row, 'subType') ?? '<invalid>'),
    }
    lintSingleStep(
      step,
      stepNumber,
      formatWirePath([...path, index]),
      doc,
      disc,
      seenStepIds,
      seenInputs,
      issues,
    )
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
