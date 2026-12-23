import type { JdeMutationConfirmationEvidence } from './operation.ts'
import { ownEnumerableKeys, reserve } from './inspection-budget.ts'
import {
  isJdeSuccess,
  isPlainRecord,
  ownField,
  normalizedStatus,
  REPLY_DEPTH_MAX,
  REPLY_NODES_MAX,
} from './reply-scan.ts'

/**
 * Default maximum number of grid rows returned by {@link extractJdeGridRows}.
 *
 * @public
 */
export const GRID_ROWS_MAX: number = 2000

/**
 * Maximum path depth accepted by {@link extractJdeGridRows}.
 *
 * @public
 */
export const GRID_PATH_MAX: number = 16

/**
 * Options controlling grid truncation checks and bounds in `extractJdeGridRows`.
 *
 * @public
 */
export interface ExtractJdeGridOptions {
  readonly maxRows?: number | undefined
  readonly allowMoreRecords?: boolean | undefined
  readonly matchRecords?: boolean | undefined
}

/**
 * Typed descriptor for a JD Edwards `fs_DATABROWSE_*` grid across one or more service requests.
 *
 * @public
 */
export interface JdeBrowseGrid {
  readonly form: `fs_DATABROWSE_${string}`
  readonly services: readonly [number, ...number[]]
}

const FORM_KEY_RE = /^fs_\w+$/
const FORMS_MAX = 100
const MORE_RECORDS_DEPTH_MAX = 8

// A present accessor or undefined value is invalid metadata. Reserve undefined for absence.
function metadataField(record: unknown, key: string): unknown {
  if (!isPlainRecord(record)) {
    return undefined
  }
  const descriptor = Object.getOwnPropertyDescriptor(record, key)
  return descriptor === undefined ? undefined : (descriptor.value ?? null)
}

function isTruthyMoreRecords(flag: unknown): boolean {
  return flag !== undefined && flag !== false && flag !== 'false'
}

function hasMoreRecords(
  value: unknown,
  depth = 0,
  budget = { remaining: REPLY_NODES_MAX - 1 },
): boolean {
  if (!isPlainRecord(value)) {
    return false
  }
  if (depth > MORE_RECORDS_DEPTH_MAX) {
    throw new RangeError('Incomplete JDE grid (metadata depth exceeded).')
  }
  for (const key of ownEnumerableKeys(value)) {
    if (!reserve(budget, 1)) {
      throw new RangeError('Incomplete JDE grid (metadata budget exceeded).')
    }
    const child = metadataField(value, key)
    if (key === 'moreRecords') {
      if (isTruthyMoreRecords(child)) {
        return true
      }
    } else if (hasMoreRecords(child, depth + 1, budget)) {
      return true
    }
  }
  return false
}

function walkGridPath(
  payload: unknown,
  gridPath: readonly string[],
  allowMoreRecords: boolean,
): unknown {
  let form = payload
  // A terminal rowset still belongs to its grid. Keep the owner for metadata checks.
  const selectsRowset = gridPath.at(-1) === 'rowset'
  for (const key of selectsRowset ? gridPath.slice(0, -1) : gridPath) {
    if (!allowMoreRecords && isTruthyMoreRecords(metadataField(form, 'moreRecords'))) {
      throw new RangeError('Incomplete JDE grid (moreRecords is true).')
    }
    form = ownField(form, key)
  }
  if (selectsRowset && !Array.isArray(ownField(form, 'rowset'))) {
    throw new RangeError('Missing or oversized JDE grid.')
  }
  return form
}

function assertRecordCountMatches(containers: readonly unknown[], rowCount: number): void {
  for (const container of containers) {
    const summary = metadataField(container, 'summary')
    if (summary !== undefined && !isPlainRecord(summary)) {
      throw new RangeError('Incomplete JDE grid (invalid summary).')
    }
    const records = metadataField(summary, 'records')
    if (records !== undefined && records !== rowCount && records !== String(rowCount)) {
      throw new RangeError('Incomplete JDE grid (summary.records mismatch).')
    }
  }
}

function resolveRowset(form: unknown, grid: unknown, maxRows: number): readonly unknown[] {
  const direct = metadataField(form, 'rowset')
  const nested = metadataField(grid, 'rowset')
  if (direct !== undefined && nested !== undefined) {
    throw new RangeError('Ambiguous JDE grid (multiple rowsets).')
  }
  const rows = Array.isArray(form) ? form : (direct ?? nested)
  if (!Array.isArray(rows) || rows.length > maxRows) {
    throw new RangeError('Missing or oversized JDE grid.')
  }
  return rows
}

function assertValidGridBounds(gridPath: readonly string[], maxRows: number): void {
  if (gridPath.length > GRID_PATH_MAX || !Number.isSafeInteger(maxRows) || maxRows < 0) {
    throw new RangeError('Invalid JDE grid bounds.')
  }
}

/**
 * Extracts a JD Edwards Data/Form Service grid rowset using own-property traversal while refusing
 * failed envelopes, silent truncation (`moreRecords` or `summary.records` mismatch), and oversized payloads.
 *
 * @public
 */
export function extractJdeGridRows(
  payload: unknown,
  gridPath: readonly string[],
  options: ExtractJdeGridOptions = {},
): readonly unknown[] {
  const maxRows = options.maxRows ?? GRID_ROWS_MAX
  const allowMoreRecords = options.allowMoreRecords ?? false
  assertValidGridBounds(gridPath, maxRows)
  if (!Array.isArray(payload) && !isJdeSuccess(payload)) {
    throw new RangeError('Failed JDE grid.')
  }
  const form = walkGridPath(payload, gridPath, allowMoreRecords)
  return readGridRows(form, maxRows, allowMoreRecords, options.matchRecords ?? true)
}

function readGridRows(
  form: unknown,
  maxRows: number,
  allowMoreRecords: boolean,
  matchRecords: boolean,
): readonly unknown[] {
  const grid = ownField(ownField(form, 'data'), 'gridData')
  if (!allowMoreRecords && hasMoreRecords(form)) {
    throw new RangeError('Incomplete JDE grid (nested moreRecords is true).')
  }
  const rows = resolveRowset(form, grid, maxRows)
  if (matchRecords) {
    assertRecordCountMatches([form, grid], rows.length)
  }
  return rows
}

/**
 * Constructs a {@link JdeBrowseGrid} descriptor targeting `fs_DATABROWSE_<form>`.
 *
 * @public
 */
export function jdeBrowseGrid(
  form: string,
  services: readonly [number, ...number[]] = [1],
): JdeBrowseGrid {
  const trimmed = form.trim()
  if (trimmed === '' || /\s/.test(trimmed)) {
    throw new RangeError('Invalid JDE browse form name.')
  }
  for (const service of services) {
    if (!Number.isSafeInteger(service) || service < 1) {
      throw new RangeError('Invalid JDE browse service index.')
    }
  }
  return Object.freeze({
    form: `fs_DATABROWSE_${trimmed}` as const,
    services: Object.freeze([...services]) as readonly [number, ...number[]],
  })
}

function hasEmptyErrors(body: unknown): boolean {
  const errors = ownField(body, 'errors')
  return Array.isArray(errors) && errors.length === 0
}

function isAcknowledgedFormEntry(entry: unknown): boolean {
  return everyFormBody(entry, hasEmptyErrors)
}

function everyFormBody(entry: unknown, matches: (body: unknown) => boolean): boolean {
  if (!isPlainRecord(entry)) {
    return false
  }
  let count = 0
  for (const key of ownEnumerableKeys(entry)) {
    count += 1
    if (!FORM_KEY_RE.test(key) || !matches(ownField(entry, key))) {
      return false
    }
  }
  return count > 0
}

function isAcknowledgedFormsList(
  forms: unknown,
  entryPredicate: (entry: unknown) => boolean,
): boolean {
  if (!Array.isArray(forms) || forms.length < 1 || forms.length > FORMS_MAX) {
    return false
  }
  for (let index = 0; index < forms.length; index += 1) {
    if (!entryPredicate(Object.getOwnPropertyDescriptor(forms, index)?.value)) {
      return false
    }
  }
  return true
}

function hasValidEmbeddedGrid(record: Record<string, unknown>, inspectedRoot: unknown): boolean {
  if (
    metadataField(record, 'rowset') === undefined &&
    metadataField(ownField(record, 'data'), 'gridData') === undefined
  ) {
    return true
  }
  try {
    if (record !== inspectedRoot && !isJdeSuccess(record)) {
      return false
    }
    readGridRows(record, GRID_ROWS_MAX, false, true)
    return true
  } catch {
    return false
  }
}

function validateCompleteEnvelopeRecord(
  record: Record<string, unknown>,
  depth: number,
  formEntry: ((entry: unknown) => boolean) | undefined,
  budget: { remaining: number; inspectedRoot?: unknown },
): boolean {
  for (const key of ownEnumerableKeys(record)) {
    const child = ownField(record, key)
    if (
      (FORM_KEY_RE.test(key) || /^ServiceRequest(?:\d+|:\s.+)?$/.test(key)) &&
      !isPlainRecord(child)
    ) {
      return false
    }
    if (key !== 'rowset' && !validateCompleteEnvelopeNode(child, depth + 1, formEntry, budget)) {
      return false
    }
  }
  const forms = metadataField(record, 'forms')
  if (
    forms !== undefined &&
    (formEntry === undefined || !isAcknowledgedFormsList(forms, formEntry))
  ) {
    return false
  }
  if (
    isTruthyMoreRecords(metadataField(record, 'moreRecords')) ||
    !hasValidEmbeddedGrid(record, budget.inspectedRoot)
  ) {
    return false
  }
  return true
}

function validateCompleteEnvelopeNode(
  value: unknown,
  depth: number,
  formEntry: ((entry: unknown) => boolean) | undefined,
  budget: { remaining: number; inspectedRoot?: unknown },
): boolean {
  if (!reserve(budget, 1)) {
    return false
  }
  if (value === null || typeof value !== 'object') {
    return true
  }
  if (depth > REPLY_DEPTH_MAX) {
    return false
  }
  if (Array.isArray(value)) {
    if (value.length > budget.remaining) {
      return false
    }
    for (const child of value) {
      if (!validateCompleteEnvelopeNode(child, depth + 1, formEntry, budget)) {
        return false
      }
    }
    return true
  }
  return validateCompleteEnvelopeRecord(value as Record<string, unknown>, depth, formEntry, budget)
}

function hasCompleteStructure(
  value: unknown,
  formEntry: ((entry: unknown) => boolean) | undefined,
): boolean {
  return validateCompleteEnvelopeNode(value, 0, formEntry, {
    remaining: REPLY_NODES_MAX,
    inspectedRoot: value,
  })
}

// An error envelope may contain failed forms. A clean sibling is evidence of a possible write.
export function hasCompleteRejectionStructure(value: unknown): boolean {
  return validateCompleteEnvelopeNode(
    value,
    0,
    (entry) =>
      everyFormBody(entry, (body) => {
        const errors = ownField(body, 'errors')
        return Array.isArray(errors) && errors.length > 0
      }),
    { remaining: REPLY_NODES_MAX },
  )
}

/**
 * Validates that a JD Edwards reply is a successful envelope with no truncated grids (`moreRecords` /
 * `summary.records` mismatch) and that every `forms` entry explicitly reports empty `errors: []`.
 *
 * @public
 */
export function isCompleteEnvelope(value: unknown): boolean {
  return isJdeSuccess(value) && hasCompleteSuccessStructure(value)
}

export function hasCompleteSuccessStructure(value: unknown): boolean {
  return hasCompleteStructure(value, isAcknowledgedFormEntry)
}

/**
 * Validates that a JD Edwards reply is a successful complete envelope containing no `forms` list.
 *
 * @public
 */
export function isFormlessEnvelope(value: unknown): boolean {
  return isJdeSuccess(value) && hasCompleteStructure(value, undefined)
}

export function hasExplicitSuccessStatus(value: unknown): boolean {
  return (
    normalizedStatus(ownField(value, 'jde__status')) === 'SUCCESS' ||
    normalizedStatus(ownField(value, 'status')) === 'SUCCESS' ||
    normalizedStatus(ownField(ownField(value, 'ServiceRequest1'), 'status')) === 'SUCCESS'
  )
}

function hasFormAck(value: unknown, entryPredicate: (entry: unknown) => boolean): boolean {
  const sr1Forms = ownField(ownField(value, 'ServiceRequest1'), 'forms')
  const rootForms = ownField(value, 'forms')
  if (sr1Forms !== undefined && !isAcknowledgedFormsList(sr1Forms, entryPredicate)) {
    return false
  }
  if (rootForms !== undefined && !isAcknowledgedFormsList(rootForms, entryPredicate)) {
    return false
  }
  if (sr1Forms !== undefined) {
    return true
  }
  // An unwrapped root `forms` list is positive evidence only alongside an explicit SUCCESS status.
  return rootForms !== undefined && hasExplicitSuccessStatus(value)
}

function validPath(path: unknown): path is string {
  if (typeof path !== 'string') {
    return false
  }
  const parts = path.split('.')
  return parts.length <= GRID_PATH_MAX && parts.every((part) => part.trim() !== '')
}

function validCriterion(key: string, value: unknown): boolean {
  switch (key) {
    case 'requiredKeys':
      return Array.isArray(value) && value.length > 0 && Array.from(value).every(validPath)
    case 'minAffectedRows':
      return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
    case 'affectedRowsPath':
      return validPath(value)
    case 'expectFields':
      return (
        isPlainRecord(value) &&
        Object.keys(value).length > 0 &&
        Object.entries(value).every(
          ([path, expected]) =>
            validPath(path) &&
            (expected === null ||
              typeof expected === 'string' ||
              typeof expected === 'boolean' ||
              Number.isFinite(expected)),
        )
      )
    case 'requireReadback':
      return value === true
    default:
      return false
  }
}

/**
 * Checks that an untrusted mutation evidence declaration contains effective, well-formed criteria.
 *
 * @public
 */
export function isMutationConfirmationEvidence(
  value: unknown,
): value is JdeMutationConfirmationEvidence {
  if (!isPlainRecord(value)) {
    return false
  }
  const entries = Object.entries(value).filter(([, entry]) => entry !== undefined)
  return (
    entries.every(([key, entry]) => validCriterion(key, entry)) &&
    (value.affectedRowsPath === undefined || value.minAffectedRows !== undefined) &&
    entries.length > 0
  )
}

function evidenceField(raw: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>(ownField, raw)
}

function populated(value: unknown): boolean {
  return typeof value === 'string'
    ? value.trim() !== ''
    : typeof value === 'boolean' || Number.isFinite(value)
}

export function meetsMutationEvidence(
  raw: unknown,
  evidence?: JdeMutationConfirmationEvidence,
): boolean {
  if (evidence === undefined) {
    return true
  }
  if (!isMutationConfirmationEvidence(evidence) || evidence.requireReadback) {
    return false
  }
  if (evidence.minAffectedRows !== undefined) {
    const count = evidenceField(raw, evidence.affectedRowsPath ?? 'affectedRows')
    if (
      typeof count !== 'number' ||
      !Number.isSafeInteger(count) ||
      count < evidence.minAffectedRows
    ) {
      return false
    }
  }
  return (
    (evidence.requiredKeys ?? []).every((path) => populated(evidenceField(raw, path))) &&
    Object.entries(evidence.expectFields ?? {}).every(
      ([path, expected]) => evidenceField(raw, path) === expected,
    )
  )
}

/**
 * Positive-evidence predicate for a confirmed JD Edwards mutation acknowledgement.
 * Rejects `{}` and ambiguous envelopes lacking explicit `SUCCESS` status or acknowledged `forms`.
 *
 * @public
 */
export function isMutationAck(
  value: unknown,
  confirmationEvidence?: JdeMutationConfirmationEvidence,
): boolean {
  return isJdeSuccess(value) && hasMutationAckStructure(value, confirmationEvidence)
}

export function hasMutationAckStructure(
  value: unknown,
  confirmationEvidence?: JdeMutationConfirmationEvidence,
): boolean {
  if (!meetsMutationEvidence(value, confirmationEvidence)) {
    return false
  }
  if (hasExplicitSuccessStatus(value) && hasCompleteStructure(value, undefined)) {
    return true
  }
  return hasCompleteSuccessStructure(value) && hasFormAck(value, isAcknowledgedFormEntry)
}

/**
 * Positive-evidence predicate requiring every acknowledged `forms` entry to contain `formKey`
 * with `errors: []`, optional `predicate(body)` matching, and every sibling form also reporting `errors: []`.
 *
 * @public
 */
export function isNamedFormAck(
  value: unknown,
  formKey: `fs_${string}`,
  predicate?: (body: unknown) => boolean,
): boolean {
  if (!isCompleteEnvelope(value)) {
    return false
  }
  return hasFormAck(value, (entry) => {
    const target = ownField(entry, formKey)
    return target !== undefined && (predicate === undefined || predicate(target))
  })
}
