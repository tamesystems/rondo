import * as IR from './graph-ir.ts'
import type { InspectorFact } from './inspector-primitives.tsx'

type S = string
type N = number
type B = boolean
type U = unknown
type Rec = Readonly<Record<S, U>>
type Path = readonly IR.WirePathSegment[]
type P = IR.WirePatch
type WP = readonly P[]
export type DataRequestMode = 'return_rows' | 'summarize'
export type DataFilterMatchType = 'MATCH_ALL' | 'MATCH_ANY' | (S & {})
export type DataSortDirection = 'ASC' | 'DESC'
export interface DataSortView {
  readonly column: S
  readonly direction: DataSortDirection
}
type BK1 = 'enableNextPageProcessing' | 'allowCache' | 'query.autoFind' | 'query.autoClear'
type BK = BK1 | 'includeEmptyQueryValues' | 'includeCount'
type NK = 'maxPageSize' | 'pageSize' | 'cacheTime'
type OptNS = N | S | undefined
export type DataMoreOptionMap = Readonly<
  Record<BK, B | undefined> &
    Record<NK, OptNS> & { findOnEntry: B | OptNS; outputType: S | undefined }
>
export type DataMoreOptionKey = keyof DataMoreOptionMap
export type DataFilterConditionView = ReturnType<typeof mkCond>
export type DataAggregationView = ReturnType<typeof mkAgg>
export type DataRequestEditableFlags = ReturnType<typeof readFlags>
export type DataRequestView = ReturnType<typeof readDataRequestModel>

const OPS =
  'EQUAL:equals|NOT_EQUAL:does not equal|GREATER:is greater than|GREATER_EQUAL:is at least|LESS:is less than|LESS_EQUAL:is at most|CONTAINS:contains|STARTS_WITH:starts with|ENDS_WITH:ends with|BETWEEN:is between|LIST:is in|IN:is in|NOT_IN:is not in|BLANK:is blank|NOT_BLANK:is not blank'
export const DATA_OPERATOR_LABELS: Readonly<Record<S, S>> = Object.fromEntries(
  OPS.split('|').map((s) => s.split(':') as [S, S]),
)

const SCHEMA = IR.getFamilySchema('data_request')
const {
  buildFieldPatches: fieldPatches,
  diffWireTrees: diffTrees,
  formatWirePath: fmtP,
  isWirePathEditable: isEdit,
  openDomainToString: domStr,
  readSchemaField: readF,
  readWirePath: readP,
  schemaFieldPath: fieldP,
} = IR
const specOf = (id: S): IR.FamilyFieldSpec => {
  const s = SCHEMA.fields.find((f) => f.id === id)
  if (!s) {
    throw new RangeError(`Unknown data_request field ${id}`)
  }
  return s
}
const itemSpec = (parent: S, id: S): IR.FamilyFieldSpec => {
  const s = specOf(parent).items?.find((f) => f.id === id)
  if (!s) {
    throw new RangeError(`Unknown data_request item ${parent}.${id}`)
  }
  return s
}
const FILTER_SPEC = specOf('filters')
const RETURN_SPEC = specOf('returnFields')
const FILTER_COL = itemSpec('filters', 'column')
const RETURN_COL = itemSpec('returnFields', 'column')
const UNARY = new Set(['BLANK', 'NOT_BLANK'])
const NUM_OPTS = new Set<DataMoreOptionKey>(['maxPageSize', 'pageSize', 'cacheTime'])
const SCHEMA_MORE: Partial<Record<DataMoreOptionKey, S>> = {
  maxPageSize: 'maxRecords',
  pageSize: 'pageSize',
}
const pathFor = (id: S, r: Rec): Path => fieldP(specOf(id), r)
const drBase = (r: Rec): Path => {
  const p = pathFor('targetName', r)
  return p[0] === 'serviceRequestSteps' ? p.slice(0, 3) : []
}
const drP = (r: Rec, ...s: IR.WirePathSegment[]): Path => [...drBase(r), ...s]
const isRec = (v: U): v is Rec => v !== null && typeof v === 'object' && !Array.isArray(v)
const asRec = (v: U): Rec => (isRec(v) ? v : {})
const recs = (v: U): readonly [Rec, number][] =>
  (Array.isArray(v) ? v : []).flatMap((x, i): [Rec, number][] => (isRec(x) ? [[x, i]] : []))
const str = (r: Rec, k: string) => (typeof r[k] === 'string' ? r[k].trim() : '')
const opt = (r: Rec, k: string) => str(r, k) || undefined
const strF = (r: Rec, id: S) => {
  const v = readF(SCHEMA, r, id)
  return typeof v === 'string' ? v.trim() : ''
}
const optF = (r: Rec, id: S) => strF(r, id) || undefined
const numF = (r: Rec, id: S) => {
  const v = readF(SCHEMA, r, id)
  return typeof v === 'number' ? v : undefined
}
const bool = (v: U) => (typeof v === 'boolean' ? v : undefined)
const num = (v: U): number | undefined => {
  const ok = typeof v === 'number' || (typeof v === 'string' && v.trim() !== '')
  return ok && Number.isFinite(Number(v)) ? Number(v) : undefined
}
const setP = (path: Path, value: U): P => ({ op: 'set', path, value })
const clrP = (path: Path): P => ({ op: 'clear', path })
const insP = (path: Path, index: number, value: U): P => ({ op: 'insert', path, index, value })
const delP = (path: Path, index: number): P => ({ op: 'delete', path, index })
const valOf = (r: Rec, p: Path) => readP(r, p).value
const has = (r: Rec, p: Path) => readP(r, p).present
const editP = (p: Path) => isEdit('data_request', fmtP(p))
const textOf = (v: U) =>
  typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v)) ? String(v) : ''
const keepNum = (prev: U, t: string): string | number =>
  typeof prev === 'number' && t.trim() !== '' && String(Number(t)) === t ? Number(t) : t
const arrLen = (r: Rec, p: Path) => (Array.isArray(valOf(r, p)) ? (valOf(r, p) as U[]).length : 0)
const lit = (content: string) => ({ content, specialValueId: 'LITERAL' })
function canDescend(r: Rec, path: Path): boolean {
  for (let i = 1; i < path.length; i++) {
    const cur = readP(r, path.slice(0, i))
    if (!cur.present) {
      return true
    }
    if (typeof path[i] === 'number' ? !Array.isArray(cur.value) : !isRec(cur.value)) {
      return false
    }
  }
  return true
}
const canInsert = (r: Rec, p: Path) =>
  canDescend(r, p) && (!has(r, p) || Array.isArray(valOf(r, p)))
const readFlags = (r: Rec) => ({
  dataServiceType: editP(pathFor('dataServiceType', r)),
  targetType: editP(pathFor('targetType', r)),
  filterOperator: editP([...fieldP(FILTER_SPEC, r), 0, 'operator']),
  aggregationFunction: editP([...fieldP(RETURN_SPEC, r), 0, 'aggregation']),
  targetName: editP(pathFor('targetName', r)),
  returnControlIDs: editP(pathFor('returnControlIDs', r)),
  dataSetVariableName: editP(pathFor('dataSetVariableName', r)),
  countVariableName: editP(pathFor('countVariableName', r)),
})
const condVal = (x: U) => (isRec(x) ? textOf(x['content'] ?? x['value']) : textOf(x))
function mkCond(it: Rec, idx: N, bi: N | undefined, ci: N, wirePath: Path) {
  const rv = it['value']
  const list = Array.isArray(rv) ? rv : [rv].filter((x) => x !== undefined && x !== null)
  const values: readonly S[] = list.map(condVal)
  const column = str(it, 'controlId') || str(it, 'column') || str(it, 'name')
  const specialValueId = isRec(list[0]) ? opt(list[0], 'specialValueId') : undefined
  return {
    index: idx,
    blockIndex: bi,
    conditionIndex: ci,
    wirePath,
    column,
    operator: str(it, 'operator'),
    value: values[0] ?? '',
    secondValue: values[1],
    values,
    specialValueId,
  }
}
const mkAgg = ([x, index]: readonly [Rec, N], base: Path) => ({
  index,
  wirePath: [...base, index],
  column: str(x, 'column') || str(x, 'name'),
  aggregation: str(x, 'aggregation') || str(x, 'function') || str(x, 'aggregate'),
  alias: opt(x, 'alias') ?? opt(x, 'variableName'),
})
function complexQueryPath(r: Rec, fPath: Path): Path | undefined {
  const idx = fPath.indexOf('complexQuery')
  if (idx >= 0) {
    return fPath.slice(0, idx + 1)
  }
  const qp = drP(r, 'query', 'complexQuery')
  return !Array.isArray(valOf(r, fPath)) && Array.isArray(valOf(r, qp)) ? qp : undefined
}
function readFilters(r: Rec) {
  const fPath = fieldP(FILTER_SPEC, r)
  const cqPath = complexQueryPath(r, fPath)
  if (cqPath) {
    const blocks = recs(valOf(r, cqPath))
    const q0 = asRec(blocks[0]?.[0]?.['query'])
    const filterMatchType = (opt(q0, 'matchType') ?? 'MATCH_ALL') as DataFilterMatchType
    let i = 0
    const filters: readonly DataFilterConditionView[] = blocks.flatMap(([b, bi]) =>
      recs(asRec(b['query'])['condition']).map(([c, ci]) =>
        mkCond(c, i++, bi, ci, [...cqPath, bi, 'query', 'condition', ci]),
      ),
    )
    return { filterContainer: 'complexQuery' as const, filterMatchType, filters }
  }
  const filterContainer: 'condition' | 'filters' =
    fPath.at(-1) === 'filters' ? 'filters' : 'condition'
  const parent = asRec(valOf(r, fPath.slice(0, -1)))
  const filterMatchType = (opt(parent, 'matchType') ?? 'MATCH_ALL') as DataFilterMatchType
  const filters: readonly DataFilterConditionView[] = recs(valOf(r, fPath)).map(([c, ci], i) =>
    mkCond(c, i, undefined, ci, [...fPath, ci]),
  )
  return { filterContainer, filterMatchType, filters }
}
const readSorts = (dr: Rec, q: Rec, agg: Rec): readonly DataSortView[] =>
  recs([agg['orderBy'], q['orderBy'], dr['orderBy']].find(Array.isArray)).flatMap(([x]) => {
    const col = str(x, 'column')
    const dir: DataSortDirection = str(x, 'direction').toUpperCase() === 'DESC' ? 'DESC' : 'ASC'
    return col ? [{ column: col, direction: dir }] : []
  })
const readGroups = (dr: Rec, agg: Rec): readonly S[] =>
  ([agg['groupBy'], dr['groupBy']].find(Array.isArray) ?? [])
    .map((x) => (isRec(x) ? str(x, 'column') : textOf(x).trim()))
    .filter(Boolean)

const splitCols = (s: S): readonly S[] =>
  s
    .split('|')
    .map((x) => x.trim())
    .filter(Boolean)
const isAggMode = (dst: S | undefined, rPath: Path, aggs: readonly DataAggregationView[]) =>
  dst
    ? dst.toUpperCase() === 'AGGREGATION'
    : (rPath.at(-1) === 'aggregations' && aggs.length > 0) ||
      aggs.some((a) => Boolean(a.aggregation))
/** Reads a pure, lossless Data Request view resolved through FamilySchema. */
export function readDataRequestModel(rawSnapshot: Rec) {
  const dr = asRec(valOf(rawSnapshot, drBase(rawSnapshot)))
  const [q, agg] = [asRec(dr['query']), asRec(dr['aggregation'])]
  const rawIds = readF(SCHEMA, rawSnapshot, 'returnControlIDs')
  const returnControlIDs = typeof rawIds === 'string' ? rawIds : ''
  const rPath = fieldP(RETURN_SPEC, rawSnapshot)
  const aggregations: readonly DataAggregationView[] = recs(valOf(rawSnapshot, rPath)).map(
    (entry) => mkAgg(entry, rPath),
  )
  const dataServiceType =
    optF(rawSnapshot, 'dataServiceType') ??
    (domStr(readF(SCHEMA, rawSnapshot, 'actionType') as IR.OpenDomainValue | undefined) ||
      undefined)
  const targetType =
    domStr(readF(SCHEMA, rawSnapshot, 'targetType') as IR.OpenDomainValue | undefined) || undefined
  const rf = dr['findOnEntry']
  return {
    targetName: strF(rawSnapshot, 'targetName'),
    targetType,
    dataServiceType,
    mode: (isAggMode(dataServiceType, rPath, aggregations)
      ? 'summarize'
      : 'return_rows') as DataRequestMode,
    returnControlIDs,
    returnColumns: splitCols(returnControlIDs),
    dataSetVariableName: strF(rawSnapshot, 'dataSetVariableName'),
    countVariableName: strF(rawSnapshot, 'countVariableName'),
    ...readFilters(rawSnapshot),
    aggregations,
    sortRows: readSorts(dr, q, agg),
    groupByColumns: readGroups(dr, agg),
    findOnEntry: typeof rf === 'boolean' || typeof rf === 'string' ? rf : undefined,
    maxPageSize: numF(rawSnapshot, 'maxRecords'),
    pageSize: numF(rawSnapshot, 'pageSize'),
    enableNextPageProcessing: bool(dr['enableNextPageProcessing']),
    allowCache: bool(dr['allowCache']),
    cacheTime: num(dr['cacheTime']),
    autoFind: bool(q['autoFind']) ?? bool(dr['autoFind']),
    autoClear: bool(q['autoClear']) ?? bool(dr['autoClear']),
    outputType: opt(dr, 'outputType'),
    includeEmptyQueryValues: bool(dr['includeEmptyQueryValues']),
    includeCount: bool(dr['includeCount']) ?? bool(agg['includeCount']),
    editableFlags: readFlags(rawSnapshot),
  }
}

/** Formats a Data Request filter condition as a plain one-line sentence summary. */
export function formatDataFilterSentence(c: DataFilterConditionView): string {
  const [col, rawOp] = [c.column.trim() || 'Column', c.operator.trim().toUpperCase()]
  const op = DATA_OPERATOR_LABELS[rawOp] ?? (rawOp ? rawOp.toLowerCase().replaceAll('_', ' ') : '')
  if (UNARY.has(rawOp)) {
    return `${col} ${op}`
  }
  if (rawOp === 'BETWEEN' || Boolean(c.secondValue)) {
    return `${col} ${op || 'is between'} ${c.value} and ${c.secondValue ?? ''}`.trim()
  }
  return [col, op, c.value].filter(Boolean).join(' ')
}

const isFindOn = (v: DataRequestView) =>
  v.autoFind === true ||
  v.findOnEntry === true ||
  (typeof v.findOnEntry === 'string' && v.findOnEntry.trim().toUpperCase() === 'TRUE')
/** Summarizes active More options as non-zero InspectorFacts (omitting zero/blank items). */
export function summarizeDataMoreOptions(v: DataRequestView): readonly InspectorFact[] {
  const cache = v.cacheTime && v.cacheTime > 0 ? `Cached (${v.cacheTime}s)` : 'Cached'
  const items: readonly [B, S][] = [
    [Boolean(v.pageSize && v.pageSize > 0), `Page size ${v.pageSize}`],
    [Boolean(v.maxPageSize && v.maxPageSize > 0), `Max ${v.maxPageSize} rows`],
    [v.enableNextPageProcessing === true, 'Auto-fetch next page'],
    [v.allowCache === true, cache],
    [isFindOn(v), 'Find on entry'],
    [v.autoClear === true, 'Clear before finding'],
    [Boolean(v.outputType?.trim()), v.outputType?.trim() ?? ''],
    [v.includeEmptyQueryValues === true, 'Include empty filters'],
    [v.includeCount === true, 'Include count'],
  ]
  return items.flatMap(([on, text]) => (on ? [text] : []))
}
const seedContainer = (r: Rec, p: Path): P[] =>
  p[0] === 'serviceRequestSteps' && !has(r, ['serviceRequestSteps', 0, 'type'])
    ? [setP(['serviceRequestSteps', 0, 'type'], 'dataRequest')]
    : []
function patchSchema(r: Rec, id: S, next: U): WP {
  const p = pathFor(id, r)
  return canDescend(r, p) ? fieldPatches(SCHEMA, r, id, next) : []
}
function patchPath(raw: Rec, path: Path, next: U, clearWhen: boolean): WP {
  if (!canDescend(raw, path)) {
    return []
  }
  const cur = readP(raw, path)
  if (clearWhen) {
    return cur.present ? [clrP(path)] : []
  }
  return cur.present && !diffTrees(cur.value, next).length
    ? []
    : [...seedContainer(raw, path), setP(path, next)]
}
function patchRowKey(raw: Rec, p: Path | undefined, spec: IR.FamilyFieldSpec, next: string): WP {
  if (!p) {
    return []
  }
  const path: Path = [...p, ...fieldP(spec, asRec(valOf(raw, p)))]
  return valOf(raw, path) === next ? [] : [setP(path, next)]
}
function filterTarget(r: Rec) {
  const fPath = fieldP(FILTER_SPEC, r)
  const cqPath = complexQueryPath(r, fPath)
  if (cqPath) {
    const bi = recs(valOf(r, cqPath))[0]?.[1] ?? 0
    const qP: Path = [...cqPath, bi, 'query']
    return { condPath: [...qP, 'condition'] as Path, matchPath: [...qP, 'matchType'] as Path }
  }
  return { condPath: fPath, matchPath: [...fPath.slice(0, -1), 'matchType'] as Path }
}

export const patchDataTargetName = (r: Rec, v: S): WP => patchSchema(r, 'targetName', v)
export const patchDataSetVariableName = (r: Rec, v: S): WP =>
  patchSchema(r, 'dataSetVariableName', v === '' ? undefined : v)
export const patchCountVariableName = (r: Rec, v: S): WP =>
  patchSchema(r, 'countVariableName', v === '' ? undefined : v)
export const patchToggleReturnColumn = (r: Rec, col: S, sel: B): WP =>
  patchToggleAllReturnColumns(r, [col], sel)
export function patchToggleAllReturnColumns(r: Rec, cols: readonly S[], sel: B): WP {
  const targets = cols.map((c) => c.trim()).filter(Boolean)
  const cur = readDataRequestModel(r).returnColumns
  const added = targets.filter((c, i) => !cur.includes(c) && targets.indexOf(c) === i)
  const next = sel ? [...cur, ...added] : cur.filter((c) => !targets.includes(c))
  const joined = next.join('|')
  return next.length === cur.length ? [] : patchSchema(r, 'returnControlIDs', joined || undefined)
}
export const patchFilterMatchType = (r: Rec, mt: 'MATCH_ALL' | 'MATCH_ANY'): WP =>
  patchPath(r, filterTarget(r).matchPath, mt, false)
export function patchInsertFilterCondition(r: Rec, col: S, value = ''): WP {
  const { condPath, matchPath } = filterTarget(r)
  if (!canInsert(r, condPath)) {
    return []
  }
  const row =
    condPath.at(-1) === 'filters' ? { column: col, value } : { controlId: col, value: [lit(value)] }
  const mt =
    condPath.includes('complexQuery') && !has(r, matchPath) ? [setP(matchPath, 'MATCH_ALL')] : []
  return [...seedContainer(r, condPath), ...mt, insP(condPath, arrLen(r, condPath), row)]
}
export const patchFilterConditionColumn = (r: Rec, i: N, v: S): WP =>
  patchRowKey(r, readDataRequestModel(r).filters[i]?.wirePath, FILTER_COL, v)
export function patchFilterConditionValue(r: Rec, i: N, next: S, vi = 0): WP {
  const cond = readDataRequestModel(r).filters[i]
  if (!cond || vi < 0) {
    return []
  }
  const vp: Path = [...cond.wirePath, 'value']
  const cur = valOf(r, vp)
  const leaf = (t: U, base: Path): WP => {
    if (isRec(t)) {
      const k = 'content' in t || !('value' in t) ? 'content' : 'value'
      const enc = keepNum(t[k], next)
      return t[k] === enc ? [] : [setP([...base, k], enc)]
    }
    const enc = keepNum(t, next)
    return t === enc ? [] : [setP(base, enc)]
  }
  if (Array.isArray(cur)) {
    return vi >= cur.length ? [insP(vp, cur.length, lit(next))] : leaf(cur[vi], [...vp, vi])
  }
  return cur === undefined || cur === null ? [setP(vp, [lit(next)])] : leaf(cur, vp)
}
export const patchDeleteFilterCondition = (r: Rec, i: N): WP => {
  const c = readDataRequestModel(r).filters[i]
  return c ? [delP(c.wirePath.slice(0, -1), c.conditionIndex)] : []
}
export const patchInsertAggregation = (r: Rec, col: S, alias?: S): WP => {
  const p = fieldP(RETURN_SPEC, r)
  if (!canInsert(r, p)) {
    return []
  }
  const row = alias?.trim() ? { column: col, alias: alias.trim() } : { column: col }
  return [...seedContainer(r, p), insP(p, arrLen(r, p), row)]
}
export const patchAggregationColumn = (r: Rec, i: N, v: S): WP =>
  patchRowKey(r, readDataRequestModel(r).aggregations[i]?.wirePath, RETURN_COL, v)
export const patchDeleteAggregation = (r: Rec, i: N): WP => {
  const a = readDataRequestModel(r).aggregations[i]
  return a ? [delP(a.wirePath.slice(0, -1), a.index)] : []
}
export const patchDataSortRows = (r: Rec, rows: readonly DataSortView[]): WP => {
  const p = [drP(r, 'aggregation', 'orderBy'), drP(r, 'query', 'orderBy'), drP(r, 'orderBy')].find(
    (x) => Array.isArray(valOf(r, x)),
  )
  const fallback = drBase(r).length ? drP(r, 'query', 'orderBy') : drP(r, 'orderBy')
  const v = rows.map(({ column, direction }) => ({ column, direction }))
  return patchPath(r, p ?? fallback, v, !rows.length)
}
export const patchDataGroupByRows = (r: Rec, cols: readonly S[]): WP => {
  const p =
    !has(r, drP(r, 'aggregation', 'groupBy')) && has(r, drP(r, 'groupBy'))
      ? drP(r, 'groupBy')
      : drP(r, 'aggregation', 'groupBy')
  const cur = valOf(r, p)
  const asStr = Array.isArray(cur) && typeof cur[0] === 'string'
  return patchPath(r, p, asStr ? [...cols] : cols.map((column) => ({ column })), !cols.length)
}
function encodeMore(k: DataMoreOptionKey, cur: U, v: B | N | S | undefined): U {
  if (v !== undefined && NUM_OPTS.has(k)) {
    if (typeof cur === 'string') {
      return String(v)
    }
    return typeof cur === 'number' ? (num(v) ?? v) : v
  }
  if (k === 'findOnEntry' && typeof cur === 'string' && typeof v === 'boolean') {
    return v ? 'TRUE' : 'FALSE'
  }
  return v
}
const morePath = (r: Rec, k: DataMoreOptionKey): Path => {
  if (k.startsWith('query.')) {
    const sub = k.slice(6)
    return !drBase(r).length && has(r, [sub]) && !has(r, ['query', sub])
      ? [sub]
      : drP(r, 'query', sub)
  }
  const aggP = drP(r, 'aggregation', 'includeCount')
  return k === 'includeCount' && !has(r, drP(r, k)) && has(r, aggP) ? aggP : drP(r, k)
}
export function patchDataMoreOption<K extends DataMoreOptionKey>(
  r: Rec,
  k: K,
  v: DataMoreOptionMap[K],
): WP {
  const schemaId = SCHEMA_MORE[k]
  if (schemaId) {
    const p = pathFor(schemaId, r)
    return canDescend(r, p) ? fieldPatches(SCHEMA, r, schemaId, encodeMore(k, valOf(r, p), v)) : []
  }
  const p = morePath(r, k)
  return patchPath(r, p, encodeMore(k, valOf(r, p), v), v === undefined)
}
