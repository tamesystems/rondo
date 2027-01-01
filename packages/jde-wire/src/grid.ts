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
  readonly completeness?: 'strict' | 'permissive' | undefined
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

const FORM_RE = /^fs_\w+$/
const F_MAX = 100
const M_DEPTH = 8

function fail(message: string): never {
  throw new RangeError(message)
}

// A present accessor or undefined value is invalid metadata. Reserve undefined for absence.
function meta(record: unknown, key: string): unknown {
  if (!isPlainRecord(record)) {
    return undefined
  }
  const d = Object.getOwnPropertyDescriptor(record, key)
  return d === undefined ? undefined : (d.value ?? null)
}

function moreTrue(flag: unknown): boolean {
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
  if (depth > M_DEPTH) {
    fail('Incomplete JDE grid (metadata depth exceeded).')
  }
  for (const key of ownEnumerableKeys(value)) {
    if (!reserve(budget, 1)) {
      fail('Incomplete JDE grid (metadata budget exceeded).')
    }
    const child = meta(value, key)
    if (key === 'moreRecords') {
      if (moreTrue(child)) {
        return true
      }
    } else if (hasMoreRecords(child, depth + 1, budget)) {
      return true
    }
  }
  return false
}

function walkGrid(payload: unknown, gridPath: readonly string[], allowMore: boolean): unknown {
  if (!Array.isArray(payload) && !isJdeSuccess(payload)) {
    fail('Failed JDE grid.')
  }
  let form = payload
  const asRows = gridPath.at(-1) === 'rowset'
  for (const key of asRows ? gridPath.slice(0, -1) : gridPath) {
    if (!allowMore && moreTrue(meta(form, 'moreRecords'))) {
      fail('Incomplete JDE grid (moreRecords is true).')
    }
    form = ownField(form, key)
  }
  if (asRows && !Array.isArray(ownField(form, 'rowset'))) {
    fail('Missing or oversized JDE grid.')
  }
  return form
}

function checkCount(nodes: Iterable<unknown>, n: number): void {
  for (const node of nodes) {
    const summary = meta(node, 'summary')
    if (summary !== undefined && !isPlainRecord(summary)) {
      fail('Incomplete JDE grid (invalid summary).')
    }
    const records = meta(summary, 'records')
    if (records !== undefined && records !== n && records !== String(n)) {
      fail('Incomplete JDE grid (summary.records mismatch).')
    }
  }
}

function getRows(form: unknown, grid: unknown, maxRows: number): readonly unknown[] {
  const direct = meta(form, 'rowset')
  const nested = meta(grid, 'rowset')
  if (direct !== undefined && nested !== undefined) {
    fail('Ambiguous JDE grid (multiple rowsets).')
  }
  const rows = Array.isArray(form) ? form : (direct ?? nested)
  if (!Array.isArray(rows) || rows.length > maxRows) {
    fail('Missing or oversized JDE grid.')
  }
  return rows
}

const PAG: readonly (readonly [RegExp, unknown])[] = [
  [
    /^(?:next(?:Page(?:Link)?|Link|Cursor|Token)?|prev(?:(?:ious)?PageLink)?|cursor|continuationToken)$/,
    null,
  ],
  [/^(?:moreRecords|hasMore|hasNext|truncated|partial(?:Content)?|incomplete)$/, false],
  [/^complete$/, true],
  [/^(?:page(?:Number)?|totalPages)$/, 1],
  [/^(?:offset|startIndex)$/, 0],
  [/^total(?:Records|Count)$/, 'n'],
]
const REL_RE = /\b(?:next|prev|previous|first|last)\b/i

function badLinks(rec: Record<string, unknown>): boolean {
  const links = meta(rec, 'links')
  if (links === undefined) {
    return false
  }
  if (!Array.isArray(links) || links.length > REPLY_NODES_MAX) {
    return true
  }
  for (let i = 0; i < links.length; i += 1) {
    const rel = Object.hasOwn(links, i) ? meta(links[i], 'rel') : undefined
    if (typeof rel !== 'string' || rel.trim() === '' || REL_RE.test(rel)) {
      return true
    }
  }
  return false
}

function badPag(rec: Record<string, unknown>, n: number): boolean {
  return (
    badLinks(rec) ||
    Object.getOwnPropertyNames(rec).some((k) =>
      PAG.some(([re, exp]) => {
        if (!re.test(k)) {
          return false
        }
        const v = meta(rec, k)
        return exp === null || (exp === 'n' ? v !== n && v !== String(n) : v !== exp)
      }),
    )
  )
}

function checkStrict(form: unknown, grid: unknown, nodes: readonly unknown[], n: number): void {
  const seen = new Set(nodes.flatMap((node) => [node, meta(node, 'summary')]).filter(isPlainRecord))
  checkCount(seen, n)
  for (const c of seen) {
    if (!isJdeSuccess(c)) {
      fail('Failed JDE grid.')
    }
    const pag = meta(c, 'pagination')
    if (badPag(c, n) || (pag !== undefined && (!isPlainRecord(pag) || badPag(pag, n)))) {
      fail('Incomplete JDE grid (pagination metadata).')
    }
  }
  const owners = meta(form, 'rowset') === undefined ? [form, grid] : [form]
  const summaries = owners.map((o) => meta(o, 'summary'))
  if (
    ![...owners, ...summaries].some((h) => meta(h, 'moreRecords') === false) ||
    !summaries.some((s) => meta(s, 'records') !== undefined)
  ) {
    fail('Incomplete JDE grid (missing completeness evidence).')
  }
}

function strictRows(
  payload: unknown,
  gridPath: readonly string[],
  maxRows: number,
): readonly unknown[] {
  const asRows = gridPath.at(-1) === 'rowset'
  const ownerPath = asRows ? gridPath.slice(0, -1) : gridPath
  const inForm = ownerPath.at(-1) === 'gridData' && ownerPath.at(-2) === 'data'
  let form: unknown = payload
  const nodes: unknown[] = [payload]
  for (const key of inForm ? ownerPath.slice(0, -2) : ownerPath) {
    form = ownField(form, key)
    nodes.push(form)
  }
  const data = ownField(form, 'data')
  const grid = ownField(data, 'gridData')
  const selected = inForm ? grid : form
  if (asRows && !Array.isArray(ownField(selected, 'rowset'))) {
    fail('Missing or oversized JDE grid.')
  }
  if (hasMoreRecords(form)) {
    fail('Incomplete JDE grid (nested moreRecords is true).')
  }
  const rows = getRows(form, grid, maxRows)
  if (getRows(selected, ownField(ownField(selected, 'data'), 'gridData'), maxRows) !== rows) {
    fail('Ambiguous JDE grid (multiple rowsets).')
  }
  for (let i = 0; i < rows.length; i += 1) {
    if (!Object.hasOwn(rows, i)) {
      fail('Missing or oversized JDE grid.')
    }
  }
  nodes.push(data, grid)
  checkStrict(form, grid, nodes, rows.length)
  return rows
}

/**
 * Extracts a JD Edwards Data/Form Service grid rowset using own-property traversal while refusing
 * failed envelopes, silent truncation (`moreRecords` or `summary.records` mismatch), and oversized payloads.
 * Pass `completeness: 'strict'` when an empty or missing row would authorize another write.
 *
 * @public
 */
export function extractJdeGridRows(
  payload: unknown,
  gridPath: readonly string[],
  options: ExtractJdeGridOptions = {},
): readonly unknown[] {
  const mode = options.completeness ?? 'permissive'
  const maxRows = options.maxRows ?? GRID_ROWS_MAX
  if (mode !== 'permissive' && mode !== 'strict') {
    fail('Invalid JDE grid completeness.')
  }
  if (gridPath.length > GRID_PATH_MAX || !Number.isSafeInteger(maxRows) || maxRows < 0) {
    fail('Invalid JDE grid bounds.')
  }
  if (mode === 'strict') {
    return strictRows(payload, gridPath, maxRows)
  }
  const allowMore = options.allowMoreRecords ?? false
  return readRows(
    walkGrid(payload, gridPath, allowMore),
    maxRows,
    allowMore,
    options.matchRecords ?? true,
  )
}

function readRows(
  form: unknown,
  maxRows: number,
  allowMoreRecords: boolean,
  match: boolean,
): readonly unknown[] {
  const grid = ownField(ownField(form, 'data'), 'gridData')
  if (!allowMoreRecords && hasMoreRecords(form)) {
    fail('Incomplete JDE grid (nested moreRecords is true).')
  }
  const rows = getRows(form, grid, maxRows)
  if (match) {
    checkCount([form, grid], rows.length)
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
    fail('Invalid JDE browse form name.')
  }
  for (const service of services) {
    if (!Number.isSafeInteger(service) || service < 1) {
      fail('Invalid JDE browse service index.')
    }
  }
  return Object.freeze({
    form: `fs_DATABROWSE_${trimmed}` as const,
    services: Object.freeze([...services]) as readonly [number, ...number[]],
  })
}

function ackEntry(entry: unknown): boolean {
  return allForms(entry, (body) => {
    const errors = ownField(body, 'errors')
    return Array.isArray(errors) && errors.length === 0
  })
}

function allForms(entry: unknown, matches: (body: unknown) => boolean): boolean {
  if (!isPlainRecord(entry)) {
    return false
  }
  let count = 0
  for (const key of ownEnumerableKeys(entry)) {
    count += 1
    if (!FORM_RE.test(key) || !matches(ownField(entry, key))) {
      return false
    }
  }
  return count > 0
}

function ackForms(forms: unknown, pred: (entry: unknown) => boolean): boolean {
  if (!Array.isArray(forms) || forms.length < 1 || forms.length > F_MAX) {
    return false
  }
  for (let i = 0; i < forms.length; i += 1) {
    if (!pred(Object.getOwnPropertyDescriptor(forms, i)?.value)) {
      return false
    }
  }
  return true
}

function validGrid(record: Record<string, unknown>, root: unknown): boolean {
  if (
    meta(record, 'rowset') === undefined &&
    meta(ownField(record, 'data'), 'gridData') === undefined
  ) {
    return true
  }
  try {
    if (record !== root && !isJdeSuccess(record)) {
      return false
    }
    readRows(record, GRID_ROWS_MAX, false, true)
    return true
  } catch {
    return false
  }
}

function validEnvRec(
  record: Record<string, unknown>,
  depth: number,
  pred: ((entry: unknown) => boolean) | undefined,
  budget: { remaining: number; root?: unknown },
): boolean {
  for (const key of ownEnumerableKeys(record)) {
    const child = ownField(record, key)
    if (
      (FORM_RE.test(key) || /^ServiceRequest(?:\d+|:\s.+)?$/.test(key)) &&
      !isPlainRecord(child)
    ) {
      return false
    }
    if (key !== 'rowset' && !validEnv(child, depth + 1, pred, budget)) {
      return false
    }
  }
  const forms = meta(record, 'forms')
  if (forms !== undefined && (pred === undefined || !ackForms(forms, pred))) {
    return false
  }
  return !moreTrue(meta(record, 'moreRecords')) && validGrid(record, budget.root)
}

function validEnv(
  value: unknown,
  depth: number,
  pred: ((entry: unknown) => boolean) | undefined,
  budget: { remaining: number; root?: unknown },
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
      if (!validEnv(child, depth + 1, pred, budget)) {
        return false
      }
    }
    return true
  }
  return validEnvRec(value as Record<string, unknown>, depth, pred, budget)
}

function fullEnv(value: unknown, pred: ((entry: unknown) => boolean) | undefined): boolean {
  return validEnv(value, 0, pred, { remaining: REPLY_NODES_MAX, root: value })
}

// An error envelope may contain failed forms. A clean sibling is evidence of a possible write.
export function hasCompleteRejectionStructure(value: unknown): boolean {
  return validEnv(
    value,
    0,
    (entry) =>
      allForms(entry, (body) => {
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
  return fullEnv(value, ackEntry)
}

/**
 * Validates that a JD Edwards reply is a successful complete envelope containing no `forms` list.
 *
 * @public
 */
export function isFormlessEnvelope(value: unknown): boolean {
  return isJdeSuccess(value) && fullEnv(value, undefined)
}

export function hasExplicitSuccessStatus(value: unknown): boolean {
  return (
    normalizedStatus(ownField(value, 'jde__status')) === 'SUCCESS' ||
    normalizedStatus(ownField(value, 'status')) === 'SUCCESS' ||
    normalizedStatus(ownField(ownField(value, 'ServiceRequest1'), 'status')) === 'SUCCESS'
  )
}

function hasFormAck(value: unknown, pred: (entry: unknown) => boolean): boolean {
  const sr1 = ownField(ownField(value, 'ServiceRequest1'), 'forms')
  const root = ownField(value, 'forms')
  if (
    (sr1 !== undefined && !ackForms(sr1, pred)) ||
    (root !== undefined && !ackForms(root, pred))
  ) {
    return false
  }
  // An unwrapped root `forms` list is positive evidence only alongside an explicit SUCCESS status.
  return sr1 !== undefined || (root !== undefined && hasExplicitSuccessStatus(value))
}

function okPath(path: unknown): path is string {
  if (typeof path !== 'string') {
    return false
  }
  const parts = path.split('.')
  return parts.length <= GRID_PATH_MAX && parts.every((part) => part.trim() !== '')
}

function okRule(key: string, value: unknown): boolean {
  switch (key) {
    case 'requiredKeys':
      return Array.isArray(value) && value.length > 0 && Array.from(value).every(okPath)
    case 'minAffectedRows':
      return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
    case 'affectedRowsPath':
      return okPath(value)
    case 'expectFields': {
      if (!isPlainRecord(value)) {
        return false
      }
      const es = Object.entries(value)
      return (
        es.length > 0 &&
        es.every(
          ([path, expected]) =>
            okPath(path) &&
            (expected === null ||
              typeof expected === 'string' ||
              typeof expected === 'boolean' ||
              Number.isFinite(expected)),
        )
      )
    }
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
    entries.every(([key, entry]) => okRule(key, entry)) &&
    (value.affectedRowsPath === undefined || value.minAffectedRows !== undefined) &&
    entries.length > 0
  )
}

function evField(raw: unknown, path: string): unknown {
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
    const count = evField(raw, evidence.affectedRowsPath ?? 'affectedRows')
    if (
      typeof count !== 'number' ||
      !Number.isSafeInteger(count) ||
      count < evidence.minAffectedRows
    ) {
      return false
    }
  }
  return (
    (evidence.requiredKeys ?? []).every((path) => populated(evField(raw, path))) &&
    Object.entries(evidence.expectFields ?? {}).every(
      ([path, expected]) => evField(raw, path) === expected,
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
  evidence?: JdeMutationConfirmationEvidence,
): boolean {
  if (!meetsMutationEvidence(value, evidence)) {
    return false
  }
  if (hasExplicitSuccessStatus(value) && fullEnv(value, undefined)) {
    return true
  }
  return hasCompleteSuccessStructure(value) && hasFormAck(value, ackEntry)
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
