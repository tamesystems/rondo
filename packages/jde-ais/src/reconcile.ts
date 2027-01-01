import {
  extractJdeGridRows,
  GRID_ROWS_MAX,
  jdeBrowseGrid,
  type InputsPayload,
  type JdeBrowseGrid,
  type JdeOperation,
  type JdeOperationEffect,
  type JdeWireEncoding,
  type NameValue,
  type StandardSchemaV1,
  type StandardSchemaV1FailureResult,
  type StandardSchemaV1Issue,
  type StandardSchemaV1PathSegment,
  type StandardSchemaV1Props,
  type StandardSchemaV1Result,
  type StandardSchemaV1SuccessResult,
  type StandardSchemaV1Types,
} from '@tamesystems/jde-wire'

import type {
  AisCapabilities,
  DiscoveredInput,
  DiscoveredInputFormat,
  DiscoveredOrchestration,
  DiscoveredOutput,
} from './discover.ts'
import { errorMessage } from './errors.ts'
import type {
  AISBinaryUploadPart,
  AISServiceOptions,
  OrchestrationClient,
  OrchestrationFileOptions,
  OrchestrationPayload,
} from './orchestration.ts'
import { isPlainRecord } from './runtime.ts'
import type { AbortSignalLike, BinaryFileLike } from './transport-types.ts'
import type { JdeSend } from './typed-sender.ts'

/**
 * Verdict returned by `createRecoveryGridReconciler` (structurally compatible with
 * `@tamesystems/durable-effects`'s `ReconcileVerdict` without depending on it).
 *
 * @public
 */
export type ReconcileVerdict = 'confirmed' | 'absent' | 'unknown'

/**
 * Structured ambiguity detail attached to `'unknown'` reconciliation outcomes when the recovery
 * grid cannot uniquely settle whether a write committed.
 *
 * @public
 */
export interface RecoveryGridAmbiguity {
  readonly kind:
    | 'multiple-matches'
    | 'duplicate-correlation-key'
    | 'missing-correlation-key'
    | 'missing-fields'
  readonly candidateCount?: number | undefined
}

/**
 * Structured outcome returned by a recovery-grid reconciler (structurally compatible with
 * `@tamesystems/durable-effects`'s `ReconcileResult`).
 *
 * @public
 */
export interface ReconcileResult<Evidence = unknown> {
  readonly verdict: ReconcileVerdict
  readonly evidence?: Evidence | undefined
  readonly message?: string | undefined
  readonly ambiguity?: RecoveryGridAmbiguity | undefined
}

/**
 * Minimal journal record shape required by `RecoveryGridReconciler` (structurally compatible
 * with `@tamesystems/durable-effects`'s `JournalRecord`).
 *
 * @public
 */
export interface ReconcileRecordLike<Payload = unknown> {
  readonly payload: Payload
}

/**
 * Reconciler callback produced by `createRecoveryGridReconciler` (structurally assignable to
 * `@tamesystems/durable-effects`'s `Reconciler`).
 *
 * @public
 */
export type RecoveryGridReconciler<Payload = unknown, Evidence = unknown> = (
  record: ReconcileRecordLike<Payload>,
  signal?: AbortSignalLike,
) => Promise<ReconcileResult<Evidence>>

/**
 * Structured match decision returned by the caller's `match(rows, payload)` predicate.
 *
 * @public
 */
export interface RecoveryGridMatchResult<Evidence = unknown> {
  readonly matched: boolean | 'unknown' | 'inconclusive'
  readonly evidence?: Evidence | undefined
  readonly message?: string | undefined
  readonly ambiguity?: RecoveryGridAmbiguity | undefined
}

/**
 * Read-back query source accepted by `createRecoveryGridReconciler`: either a custom query
 * callback, an `OrchestrationClient` + orchestration name, or a typed `JdeSend` + read operation.
 *
 * @public
 */
export type RecoveryGridQuerySource<Payload> =
  | {
      readonly query: (payload: Payload, signal?: AbortSignalLike) => Promise<unknown>
    }
  | {
      readonly client: OrchestrationClient
      readonly orchestration: string
      readonly buildPayload: (payload: Payload) => OrchestrationPayload
    }
  | {
      readonly send: JdeSend
      readonly readOperation: JdeOperation<unknown, unknown>
      readonly buildInput: (payload: Payload) => unknown
    }

/**
 * Configuration options for `createRecoveryGridReconciler`.
 *
 * @public
 */
export type RecoveryGridReconcilerOptions<
  Payload = unknown,
  Evidence = unknown,
> = RecoveryGridQuerySource<Payload> & {
  /** Operation declaring `recoveryGrids` (or supply `recoveryGrids` directly). */
  readonly operation?: Pick<JdeOperation<unknown, unknown>, 'recoveryGrids'> | undefined
  /** Explicit list of `JdeBrowseGrid` descriptors whose completeness gates absence proofs. */
  readonly recoveryGrids?: readonly JdeBrowseGrid[] | undefined
  /** Maximum rows permitted per recovery grid before failing closed to `'unknown'`. */
  readonly maxRows?: number | undefined
  /**
   * Grid completeness enforcement policy:
   * - `'default'` (default): rejects explicit truncation (`moreRecords: true` or count mismatch)
   * - `'strict'`: requires explicit `moreRecords: false` and matching `summary.records`, and
   *   rejects pagination cursors/links and typed response schemas that alter grid rows
   */
  readonly completenessPolicy?: 'strict' | 'default' | undefined
  /**
   * Inspects extracted rows across all verified recovery grids and returns whether the
   * mutation positively committed (`true` / `{ matched: true }`) or is absent (`false` / `{ matched: false }`).
   * Return `'unknown'`, `{ matched: 'unknown', ambiguity }`, or `{ verdict: 'unknown', ambiguity }`
   * whenever rows are ambiguous or missing key fields.
   */
  readonly match: (
    rows: readonly unknown[],
    payload: Payload,
  ) => boolean | 'unknown' | RecoveryGridMatchResult<Evidence> | ReconcileResult<Evidence>
}

const DEEP_EQUAL_DEPTH_MAX = 32

function deepArraysEqual(a: readonly unknown[], b: readonly unknown[], depth: number): boolean {
  if (a.length !== b.length) {
    return false
  }
  for (let i = 0; i < a.length; i += 1) {
    if (Object.hasOwn(a, i) !== Object.hasOwn(b, i) || !deepValuesEqual(a[i], b[i], depth + 1)) {
      return false
    }
  }
  return true
}

function deepRecordsEqual(
  a: Record<string, unknown>,
  b: Record<string, unknown>,
  depth: number,
): boolean {
  const keysA = Object.keys(a)
  if (keysA.length !== Object.keys(b).length) {
    return false
  }
  for (const key of keysA) {
    if (!Object.hasOwn(b, key) || !deepValuesEqual(a[key], b[key], depth + 1)) {
      return false
    }
  }
  return true
}

function isNonNullObject(v: unknown): v is object {
  return v !== null && typeof v === 'object'
}

function clonePlainValue(value: unknown, depth = 0): unknown {
  if (depth > DEEP_EQUAL_DEPTH_MAX || !isNonNullObject(value)) {
    return value
  }
  if (Array.isArray(value)) {
    return value.map((item) => clonePlainValue(item, depth + 1))
  }
  if (value instanceof Date) {
    return new Date(value.getTime())
  }
  if (value instanceof RegExp) {
    return new RegExp(value.source, value.flags)
  }
  if (!isPlainRecord(value)) {
    return value
  }
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(value)) {
    Object.defineProperty(out, key, {
      value: clonePlainValue(value[key], depth + 1),
      enumerable: true,
      writable: true,
      configurable: true,
    })
  }
  return out
}

function deepDateOrRegExpEqual(a: object, b: object): boolean | undefined {
  if (a instanceof Date || b instanceof Date) {
    return a instanceof Date && b instanceof Date && Object.is(a.getTime(), b.getTime())
  }
  if (a instanceof RegExp || b instanceof RegExp) {
    return (
      a instanceof RegExp && b instanceof RegExp && a.source === b.source && a.flags === b.flags
    )
  }
  return undefined
}

function deepObjectsEqual(a: object, b: object, depth: number): boolean {
  const special = deepDateOrRegExpEqual(a, b)
  if (special !== undefined) {
    return special
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && deepArraysEqual(a, b, depth)
  }
  return isPlainRecord(a) && isPlainRecord(b) && deepRecordsEqual(a, b, depth)
}

function deepValuesEqual(a: unknown, b: unknown, depth = 0): boolean {
  if (Object.is(a, b)) {
    return true
  }
  if (depth > DEEP_EQUAL_DEPTH_MAX || !isNonNullObject(a) || !isNonNullObject(b)) {
    return false
  }
  return deepObjectsEqual(a, b, depth)
}

function extractGridRowsForPath(
  reply: unknown,
  path: readonly string[],
  maxRows: number,
  strict: boolean,
  allowMissingEvidence: boolean,
): readonly unknown[] {
  try {
    return extractJdeGridRows(reply, path, {
      allowMoreRecords: false,
      matchRecords: true,
      maxRows,
      completeness: strict ? 'strict' : 'permissive',
    })
  } catch (err: unknown) {
    if (
      strict &&
      allowMissingEvidence &&
      err instanceof RangeError &&
      err.message.includes('missing completeness evidence')
    ) {
      return extractJdeGridRows(reply, path, {
        allowMoreRecords: false,
        matchRecords: true,
        maxRows,
        completeness: 'permissive',
      })
    }
    throw err
  }
}

async function runQuerySource<Payload>(
  options: RecoveryGridQuerySource<Payload>,
  payload: Payload,
  grids: readonly JdeBrowseGrid[],
  maxRows: number,
  strict: boolean,
  signal?: AbortSignalLike,
): Promise<readonly unknown[]> {
  if ('query' in options) {
    const reply = await options.query(payload, signal)
    return extractVerifiedRecoveryRows(reply, grids, maxRows, strict)
  }
  if ('client' in options) {
    const reply = await options.client.invoke(
      options.orchestration,
      options.buildPayload(payload),
      { mode: 'read' },
    )
    return extractVerifiedRecoveryRows(reply, grids, maxRows, strict)
  }
  const input = options.buildInput(payload)
  const operation = options.readOperation
  if (operation.effect !== 'read') {
    throw new Error('Recovery requires a read operation.')
  }
  if (!strict) {
    const sent = await options.send(operation, input as never, signal)
    return extractVerifiedRecoveryRows(sent, grids, maxRows, false)
  }
  let rawRows: readonly unknown[] | undefined
  const responseSchema = operation.response
  const rawCheckingOp: JdeOperation<unknown, unknown> = {
    ...operation,
    response: {
      '~standard': {
        version: 1,
        vendor: 'tamesystems-reconcile',
        validate(raw: unknown) {
          const verified = extractVerifiedRecoveryRows(raw, grids, maxRows, true)
          rawRows = verified.map((row) => clonePlainValue(row))
          return responseSchema['~standard'].validate(raw)
        },
      },
    },
  }
  const sent = await options.send(rawCheckingOp, input as never, signal)
  if (rawRows === undefined) {
    throw new Error('The typed sender bypassed raw response validation.')
  }
  const parsedRows = extractVerifiedRecoveryRows(sent, grids, maxRows, true, true)
  if (!deepValuesEqual(rawRows, parsedRows)) {
    throw new Error(
      'Strict reconciliation requires the read response schema to preserve recovery grid rows verbatim.',
    )
  }
  return rawRows
}

function resolveGridPath(
  reply: unknown,
  grid: JdeBrowseGrid,
  serviceIndex: number,
): readonly string[] {
  const serviceKey = `ServiceRequest${serviceIndex}`
  if (serviceIndex === 1 && isPlainRecord(reply) && Object.hasOwn(reply, grid.form)) {
    if (Object.hasOwn(reply, serviceKey)) {
      const service: unknown = Object.getOwnPropertyDescriptor(reply, serviceKey)?.value
      if (isPlainRecord(service) && Object.hasOwn(service, grid.form)) {
        throw new Error('The recovery grid appears in two locations.')
      }
      return [serviceKey, grid.form]
    }
    return [grid.form]
  }
  return [serviceKey, grid.form]
}

function validatedRecoveryGrids(grids: readonly JdeBrowseGrid[]): readonly JdeBrowseGrid[] {
  if (!Array.isArray(grids) || grids.length === 0) {
    throw new Error('No recovery grids are configured to verify this operation.')
  }
  return Array.from(grids, ({ form, services }: JdeBrowseGrid) => {
    if (typeof form !== 'string' || !/^fs_DATABROWSE_\S+$/.test(form)) {
      throw new Error('Invalid recovery grid form.')
    }
    if (!Array.isArray(services) || services.length === 0) {
      throw new Error('The recovery grid needs at least one service index.')
    }
    return jdeBrowseGrid(form.slice('fs_DATABROWSE_'.length), services)
  })
}

function isRecoveryRow(row: unknown): boolean {
  if (!isPlainRecord(row)) {
    return false
  }
  const prototype = Reflect.getPrototypeOf(row)
  if (prototype === null || prototype === Object.prototype) {
    return true
  }
  // JAS can supply an ordinary record from a different frame.
  const constructor: unknown = Object.getOwnPropertyDescriptor(prototype, 'constructor')?.value
  return (
    Reflect.getPrototypeOf(prototype) === null &&
    typeof constructor === 'function' &&
    Function.prototype.toString.call(constructor) === Function.prototype.toString.call(Object)
  )
}

function extractVerifiedRecoveryRows(
  reply: unknown,
  grids: readonly JdeBrowseGrid[],
  maxRows: number,
  strict: boolean,
  allowMissingEvidence = false,
): readonly unknown[] {
  const rows: unknown[] = []
  for (const grid of grids) {
    for (const serviceIndex of grid.services) {
      const path = resolveGridPath(reply, grid, serviceIndex)
      const extracted = extractGridRowsForPath(reply, path, maxRows, strict, allowMissingEvidence)
      for (const row of extracted) {
        if (!isRecoveryRow(row)) {
          throw new Error('The recovery grid contains an invalid row.')
        }
        rows.push(row)
      }
    }
  }
  return rows
}

function readVerdict(decision: Record<string, unknown>): ReconcileVerdict | undefined {
  const hasMatched = Object.hasOwn(decision, 'matched')
  const hasVerdict = Object.hasOwn(decision, 'verdict')
  if (hasMatched === hasVerdict) {
    return undefined
  }
  if (hasVerdict) {
    const { verdict } = decision
    return verdict === 'confirmed' || verdict === 'absent' || verdict === 'unknown'
      ? verdict
      : undefined
  }
  const { matched } = decision
  if (typeof matched === 'boolean') {
    return matched ? 'confirmed' : 'absent'
  }
  return matched === 'unknown' || matched === 'inconclusive' ? 'unknown' : undefined
}

function normalizeMatchOutcome<Evidence>(
  decision: boolean | 'unknown' | RecoveryGridMatchResult<Evidence> | ReconcileResult<Evidence>,
): ReconcileResult<Evidence> {
  if (typeof decision === 'boolean') {
    return { verdict: decision ? 'confirmed' : 'absent' }
  }
  if (decision === 'unknown' || !isPlainRecord(decision)) {
    return { verdict: 'unknown' }
  }
  const verdict = readVerdict(decision)
  const { evidence, message, ambiguity } = decision
  if (verdict === undefined || (verdict !== 'unknown' && ambiguity !== undefined)) {
    return { verdict: 'unknown' }
  }
  return {
    verdict,
    ...(evidence !== undefined ? { evidence: evidence as Evidence } : {}),
    ...(typeof message === 'string' ? { message } : {}),
    ...(ambiguity !== undefined ? { ambiguity: ambiguity as RecoveryGridAmbiguity } : {}),
  }
}

function buildReconciler<Payload, Evidence>(
  options: RecoveryGridReconcilerOptions<Payload, Evidence>,
  strict: boolean,
  policy: RecoveryGridReconcilerOptions<Payload, Evidence>['completenessPolicy'],
): RecoveryGridReconciler<Payload, Evidence> {
  const maxRows = options.maxRows ?? GRID_ROWS_MAX
  const knownPolicy = policy === undefined || policy === 'default' || policy === 'strict'

  return async (
    record: ReconcileRecordLike<Payload>,
    signal?: AbortSignalLike,
  ): Promise<ReconcileResult<Evidence>> => {
    if (!knownPolicy) {
      return { verdict: 'unknown', message: 'The completeness policy is not recognized.' }
    }
    try {
      const grids = validatedRecoveryGrids(
        options.recoveryGrids ?? options.operation?.recoveryGrids ?? [],
      )
      if (signal?.aborted) {
        return { verdict: 'unknown', message: 'Reconciliation was cancelled.' }
      }
      const rows = await runQuerySource(options, record.payload, grids, maxRows, strict, signal)
      if (signal?.aborted) {
        return { verdict: 'unknown', message: 'Reconciliation was cancelled.' }
      }
      return normalizeMatchOutcome(options.match(rows, record.payload))
    } catch (caught: unknown) {
      try {
        return { verdict: 'unknown', message: errorMessage(caught) }
      } catch {
        return { verdict: 'unknown' }
      }
    }
  }
}

/**
 * Builds a JD Edwards recovery-grid reconciler structurally compatible with
 * `@tamesystems/durable-effects`'s `Reconciler`.
 *
 * Enforces `moreRecords` and `summary.records` completeness on every configured `recoveryGrids`
 * entry via `extractJdeGridRows` so a truncated or errored read-back NEVER proves absence —
 * it always fails closed to `{ verdict: 'unknown' }`.
 *
 * @public
 */
export function createRecoveryGridReconciler<Payload = unknown, Evidence = unknown>(
  options: RecoveryGridReconcilerOptions<Payload, Evidence>,
): RecoveryGridReconciler<Payload, Evidence> {
  const policy = options.completenessPolicy
  return buildReconciler(options, policy === 'strict', policy)
}

/**
 * Builds a recovery-grid reconciler that always requires strict completeness.
 *
 * An empty read-back proves absence only when the selected grid explicitly reports
 * `moreRecords: false` and a matching `summary.records`, with no pagination cursors or links.
 * When reading through a typed `send` + `readOperation`, the read response schema must preserve
 * every recovery grid row verbatim.
 *
 * @public
 */
export function createStrictRecoveryGridReconciler<Payload = unknown, Evidence = unknown>(
  options: RecoveryGridReconcilerOptions<Payload, Evidence>,
): RecoveryGridReconciler<Payload, Evidence> {
  return buildReconciler(options, true, options.completenessPolicy)
}

/**
 * Options for `createCorrelationRowMatcher`.
 *
 * @public
 */
export interface CorrelationRowMatcherOptions<Payload = unknown> {
  /** `'strict'` confirms only by key; `'disambiguate'` also confirms a unique blank-key business match. */
  readonly correlationPolicy: 'strict' | 'disambiguate'
  /** Row field holding the correlation key. */
  readonly correlationField: string
  /** Returns the key sent on the original request. */
  readonly correlationKey: (payload: Payload) => string | number
  /** Compares business values; return `'unknown'` when a compared field is missing. */
  readonly matchesTuple: (row: unknown, payload: Payload) => boolean | 'unknown'
}

function normalizeCorrelationScalar(value: unknown): string | undefined {
  if (value === undefined || value === null) {
    return ''
  }
  if (typeof value === 'string') {
    return value.trim()
  }
  if (typeof value === 'number' && Number.isSafeInteger(value)) {
    return String(value)
  }
  return undefined
}

function unwrapJdeCellScalar(raw: unknown): { readonly value: unknown; readonly valid: boolean } {
  if (!isPlainRecord(raw)) {
    return { value: raw, valid: true }
  }
  const hasValue = Object.hasOwn(raw, 'value')
  const hasInternal = Object.hasOwn(raw, 'internalValue')
  if (!hasValue && !hasInternal) {
    return { value: raw, valid: true }
  }
  if (hasValue && hasInternal) {
    const disp = normalizeCorrelationScalar(raw['value'])
    const intl = normalizeCorrelationScalar(raw['internalValue'])
    if (disp === undefined || intl === undefined || disp !== intl) {
      return { value: undefined, valid: false }
    }
    return { value: disp, valid: true }
  }
  return { value: hasValue ? raw['value'] : raw['internalValue'], valid: true }
}

function normalizeCellScalar(value: unknown): string | undefined {
  if (value === undefined || value === null) {
    return ''
  }
  if (typeof value === 'string') {
    return value.trim()
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value)
  }
  if (typeof value === 'boolean') {
    return String(value)
  }
  return undefined
}

function rowHasWrapperContradiction(row: Record<string, unknown>): boolean {
  for (const key of Object.keys(row)) {
    const cell = row[key]
    if (
      !isPlainRecord(cell) ||
      !Object.hasOwn(cell, 'value') ||
      !Object.hasOwn(cell, 'internalValue')
    ) {
      continue
    }
    const disp = normalizeCellScalar(cell['value'])
    const intl = normalizeCellScalar(cell['internalValue'])
    if (disp === undefined || intl === undefined || disp !== intl) {
      return true
    }
  }
  return false
}

function evaluateTupleMatch<Payload>(
  matchesTuple: (row: unknown, payload: Payload) => boolean | 'unknown',
  row: unknown,
  payload: Payload,
): boolean | 'unknown' {
  const result = matchesTuple(row, payload)
  return typeof result === 'boolean' ? result : 'unknown'
}

function settleKeylessBusinessMatches<Payload>(
  rows: readonly unknown[],
  rowKeys: readonly string[],
  payload: Payload,
  policy: 'strict' | 'disambiguate',
  matchesTuple: (row: unknown, payload: Payload) => boolean | 'unknown',
): RecoveryGridMatchResult<never> {
  const matchedIndices: number[] = []
  for (let i = 0; i < rows.length; i += 1) {
    const verdict = evaluateTupleMatch(matchesTuple, rows[i], payload)
    if (verdict === 'unknown') {
      return { matched: 'unknown', ambiguity: { kind: 'missing-fields' } }
    }
    if (verdict) {
      matchedIndices.push(i)
    }
  }
  if (matchedIndices.length === 0) {
    return { matched: false }
  }
  if (matchedIndices.length > 1) {
    return {
      matched: 'unknown',
      ambiguity: { kind: 'multiple-matches', candidateCount: matchedIndices.length },
    }
  }
  const matchIdx = matchedIndices[0]
  if (matchIdx === undefined || rowKeys[matchIdx] !== '') {
    return {
      matched: 'unknown',
      message: 'Business values matched a row carrying a different correlation key.',
    }
  }
  if (policy === 'strict') {
    return {
      matched: 'unknown',
      ambiguity: { kind: 'missing-correlation-key', candidateCount: 1 },
    }
  }
  return { matched: true }
}

function readRowCorrelationFieldOnly(row: unknown, field: string): string | undefined {
  if (!isPlainRecord(row)) {
    return undefined
  }
  if (!Object.hasOwn(row, field)) {
    return ''
  }
  const unwrapped = unwrapJdeCellScalar(row[field])
  return unwrapped.valid ? normalizeCorrelationScalar(unwrapped.value) : undefined
}

function scanCorrelationRows(
  rows: readonly unknown[],
  correlationField: string,
  expectedKey: string,
): {
  readonly rowKeys: readonly string[]
  readonly keyedMatches: readonly unknown[]
  readonly hasInvalidRow: boolean
} {
  const rowKeys: string[] = []
  const keyedMatches: unknown[] = []
  let hasInvalidRow = false
  for (const row of rows) {
    const key = readRowCorrelationFieldOnly(row, correlationField)
    if (key === undefined || !isPlainRecord(row) || rowHasWrapperContradiction(row)) {
      hasInvalidRow = true
    }
    rowKeys.push(key ?? '')
    if (key === expectedKey) {
      keyedMatches.push(row)
    }
  }
  return { rowKeys, keyedMatches, hasInvalidRow }
}

/**
 * Builds a correlation-aware row matcher for `createStrictRecoveryGridReconciler`.
 *
 * Ties a write to a unique row using its correlation key and fails closed to `'unknown'` with a
 * structured `ambiguity` when keys are missing, duplicated, or contradicted by business values.
 *
 * @public
 */
export function createCorrelationRowMatcher<Payload = unknown>(
  options: CorrelationRowMatcherOptions<Payload>,
): (rows: readonly unknown[], payload: Payload) => RecoveryGridMatchResult<never> {
  const { correlationPolicy, correlationField, correlationKey, matchesTuple } = options
  const validConfig =
    (correlationPolicy === 'strict' || correlationPolicy === 'disambiguate') &&
    typeof correlationField === 'string' &&
    correlationField.trim() !== ''

  return (rows: readonly unknown[], payload: Payload): RecoveryGridMatchResult<never> => {
    if (!validConfig) {
      return { matched: 'unknown', ambiguity: { kind: 'missing-correlation-key' } }
    }
    const expectedKey = normalizeCorrelationScalar(correlationKey(payload))
    if (expectedKey === undefined || expectedKey === '') {
      return { matched: 'unknown', ambiguity: { kind: 'missing-correlation-key' } }
    }
    const { rowKeys, keyedMatches, hasInvalidRow } = scanCorrelationRows(
      rows,
      correlationField,
      expectedKey,
    )
    if (keyedMatches.length > 1) {
      return {
        matched: 'unknown',
        ambiguity: { kind: 'duplicate-correlation-key', candidateCount: keyedMatches.length },
      }
    }
    if (hasInvalidRow) {
      return { matched: 'unknown' }
    }
    if (keyedMatches.length === 1) {
      const tupleResult = evaluateTupleMatch(matchesTuple, keyedMatches[0], payload)
      if (tupleResult === true) {
        return { matched: true }
      }
      return tupleResult === 'unknown'
        ? { matched: 'unknown', ambiguity: { kind: 'missing-fields' } }
        : {
            matched: 'unknown',
            message: 'Correlation key matched a row with different business values.',
          }
    }
    return settleKeylessBusinessMatches(rows, rowKeys, payload, correlationPolicy, matchesTuple)
  }
}

export type {
  AbortSignalLike,
  AISBinaryUploadPart,
  AisCapabilities,
  AISServiceOptions,
  BinaryFileLike,
  DiscoveredInput,
  DiscoveredInputFormat,
  DiscoveredOrchestration,
  DiscoveredOutput,
  InputsPayload,
  JdeBrowseGrid,
  JdeOperation,
  JdeOperationEffect,
  JdeSend,
  JdeWireEncoding,
  NameValue,
  OrchestrationClient,
  OrchestrationFileOptions,
  OrchestrationPayload,
  StandardSchemaV1,
  StandardSchemaV1FailureResult,
  StandardSchemaV1Issue,
  StandardSchemaV1PathSegment,
  StandardSchemaV1Props,
  StandardSchemaV1Result,
  StandardSchemaV1SuccessResult,
  StandardSchemaV1Types,
}
