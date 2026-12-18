import {
  isJdeSuccess,
  isPlainRecord,
  ownField,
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

function isTruthyMoreRecords(flag: unknown): boolean {
  return flag !== undefined && flag !== false && flag !== 'false'
}

function hasMoreRecords(value: unknown, depth = 0): boolean {
  if (depth > MORE_RECORDS_DEPTH_MAX || !isPlainRecord(value)) {
    return false
  }
  for (const key of Object.keys(value)) {
    const child = ownField(value, key)
    if (key === 'moreRecords') {
      if (isTruthyMoreRecords(child)) {
        return true
      }
    } else if (hasMoreRecords(child, depth + 1)) {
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
  for (const key of gridPath) {
    if (!allowMoreRecords && isTruthyMoreRecords(ownField(form, 'moreRecords'))) {
      throw new RangeError('Incomplete JDE grid (moreRecords is true).')
    }
    form = ownField(form, key)
  }
  return form
}

function assertRecordCountMatches(containers: readonly unknown[], rowCount: number): void {
  for (const container of containers) {
    const records = ownField(ownField(container, 'summary'), 'records')
    if (records !== undefined && records !== rowCount && records !== String(rowCount)) {
      throw new RangeError('Incomplete JDE grid (summary.records mismatch).')
    }
  }
}

function resolveRowset(form: unknown, grid: unknown, maxRows: number): readonly unknown[] {
  const rows = Array.isArray(form) ? form : (ownField(form, 'rowset') ?? ownField(grid, 'rowset'))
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
  const grid = ownField(ownField(form, 'data'), 'gridData')
  if (!allowMoreRecords && hasMoreRecords(form)) {
    throw new RangeError('Incomplete JDE grid (nested moreRecords is true).')
  }
  const rows = resolveRowset(form, grid, maxRows)
  if (options.matchRecords ?? true) {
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
  const keys = Object.keys(entry)
  if (keys.length === 0) {
    return false
  }
  for (const key of keys) {
    if (!FORM_KEY_RE.test(key) || !matches(ownField(entry, key))) {
      return false
    }
  }
  return true
}

function isAcknowledgedFormsList(
  forms: unknown,
  entryPredicate: (entry: unknown) => boolean,
): boolean {
  if (!Array.isArray(forms) || forms.length < 1 || forms.length > FORMS_MAX) {
    return false
  }
  return forms.every(entryPredicate)
}

function hasValidEmbeddedGrid(record: Record<string, unknown>): boolean {
  if (
    ownField(record, 'rowset') === undefined &&
    ownField(ownField(record, 'data'), 'gridData') === undefined
  ) {
    return true
  }
  try {
    extractJdeGridRows(record, [], { matchRecords: true })
    return true
  } catch {
    return false
  }
}

function validateCompleteEnvelopeRecord(
  record: Record<string, unknown>,
  depth: number,
  formEntry: ((entry: unknown) => boolean) | undefined,
  budget: { remaining: number },
): boolean {
  const forms = ownField(record, 'forms')
  if (
    forms !== undefined &&
    (formEntry === undefined || !isAcknowledgedFormsList(forms, formEntry))
  ) {
    return false
  }
  if (isTruthyMoreRecords(ownField(record, 'moreRecords')) || !hasValidEmbeddedGrid(record)) {
    return false
  }
  for (const key of Object.keys(record)) {
    if (
      key !== 'rowset' &&
      !validateCompleteEnvelopeNode(ownField(record, key), depth + 1, formEntry, budget)
    ) {
      return false
    }
  }
  return true
}

function validateCompleteEnvelopeNode(
  value: unknown,
  depth: number,
  formEntry: ((entry: unknown) => boolean) | undefined,
  budget: { remaining: number },
): boolean {
  if (value === null || typeof value !== 'object') {
    return true
  }
  if (depth > REPLY_DEPTH_MAX || --budget.remaining < 0) {
    return false
  }
  if (Array.isArray(value)) {
    return value.every((child) => validateCompleteEnvelopeNode(child, depth + 1, formEntry, budget))
  }
  return validateCompleteEnvelopeRecord(value as Record<string, unknown>, depth, formEntry, budget)
}

function isValidatedEnvelope(
  value: unknown,
  formEntry: ((entry: unknown) => boolean) | undefined,
): boolean {
  return (
    isJdeSuccess(value) &&
    validateCompleteEnvelopeNode(value, 0, formEntry, { remaining: REPLY_NODES_MAX })
  )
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
  return isValidatedEnvelope(value, isAcknowledgedFormEntry)
}

/**
 * Validates that a JD Edwards reply is a successful complete envelope containing no `forms` list.
 *
 * @public
 */
export function isFormlessEnvelope(value: unknown): boolean {
  return isValidatedEnvelope(value, undefined)
}

export function hasExplicitSuccessStatus(value: unknown): boolean {
  return (
    ownField(value, 'jde__status') === 'SUCCESS' ||
    ownField(value, 'status') === 'SUCCESS' ||
    ownField(ownField(value, 'ServiceRequest1'), 'status') === 'SUCCESS'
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

/**
 * Positive-evidence predicate for a confirmed JD Edwards mutation acknowledgement.
 * Rejects `{}` and ambiguous envelopes lacking explicit `SUCCESS` status or acknowledged `forms`.
 *
 * @public
 */
export function isMutationAck(value: unknown): boolean {
  if (isFormlessEnvelope(value) && hasExplicitSuccessStatus(value)) {
    return true
  }
  return isCompleteEnvelope(value) && hasFormAck(value, isAcknowledgedFormEntry)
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
