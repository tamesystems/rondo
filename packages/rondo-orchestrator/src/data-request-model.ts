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

const { isWirePathVerified: isVer, readWirePath: readP } = IR
const STEP0: Path = ['serviceRequestSteps', 0]
const DR: Path = ['serviceRequestSteps', 0, 'dataRequest']
const DOT = 'serviceRequestSteps[0].dataRequest'
const UNARY = new Set(['BLANK', 'NOT_BLANK'])
const NUM_OPTS = new Set<DataMoreOptionKey>(['maxPageSize', 'pageSize', 'cacheTime'])
const drP = (...s: IR.WirePathSegment[]): Path => [...DR, ...s]
const isRec = (v: U): v is Rec => v !== null && typeof v === 'object' && !Array.isArray(v)
const asRec = (v: U): Rec => (isRec(v) ? v : {})
const recs = (v: U): readonly [Rec, number][] =>
  (Array.isArray(v) ? v : []).flatMap((x, i): [Rec, number][] => (isRec(x) ? [[x, i]] : []))
const str = (r: Rec, k: string) => (typeof r[k] === 'string' ? r[k].trim() : '')
const opt = (r: Rec, k: string) => str(r, k) || undefined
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
const ver = (s: string) => isVer('data_request', `${DOT}.${s}`)
const textOf = (v: U) =>
  typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v)) ? String(v) : ''
const keepNum = (prev: U, t: string): string | number =>
  typeof prev === 'number' && t.trim() !== '' && String(Number(t)) === t ? Number(t) : t
const arrLen = (r: Rec, p: Path) => (Array.isArray(valOf(r, p)) ? (valOf(r, p) as U[]).length : 0)
const lit = (content: string) => ({ content, specialValueId: 'LITERAL' })
const readFlags = () => ({
  dataServiceType: ver('dataServiceType'),
  targetType: ver('targetType'),
  filterOperator:
    ver('query.complexQuery[0].query.condition[0].operator') && ver('query.condition[0].operator'),
  aggregationFunction: ver('aggregation.aggregations[0].aggregation'),
  targetName: ver('targetName'),
  returnControlIDs: ver('returnControlIDs'),
  dataSetVariableName: ver('dataSetVariableName'),
  countVariableName: ver('countVariableName'),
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
const mkAgg = ([x, index]: readonly [Rec, N]) => ({
  index,
  wirePath: drP('aggregation', 'aggregations', index),
  column: str(x, 'column') || str(x, 'name'),
  aggregation: str(x, 'aggregation') || str(x, 'function') || str(x, 'aggregate'),
  alias: opt(x, 'alias') ?? opt(x, 'variableName'),
})
function readFilters(q: Rec) {
  if (Array.isArray(q['complexQuery'])) {
    const blocks = recs(q['complexQuery'])
    const q0 = asRec(blocks[0]?.[0]?.['query'])
    const filterMatchType = (opt(q0, 'matchType') ?? 'MATCH_ALL') as DataFilterMatchType
    let i = 0
    const filters: readonly DataFilterConditionView[] = blocks.flatMap(([b, bi]) =>
      recs(asRec(b['query'])['condition']).map(([c, ci]) =>
        mkCond(c, i++, bi, ci, drP('query', 'complexQuery', bi, 'query', 'condition', ci)),
      ),
    )
    return { filterContainer: 'complexQuery' as const, filterMatchType, filters }
  }
  const dir = Array.isArray(q['condition'])
  const filterContainer: 'complexQuery' | 'condition' = dir ? 'condition' : 'complexQuery'
  const filterMatchType = (
    dir ? (opt(q, 'matchType') ?? 'MATCH_ALL') : 'MATCH_ALL'
  ) as DataFilterMatchType
  const conds = dir ? recs(q['condition']) : []
  const filters: readonly DataFilterConditionView[] = conds.map(([c, ci], i) =>
    mkCond(c, i, undefined, ci, drP('query', 'condition', ci)),
  )
  return { filterContainer, filterMatchType, filters }
}
const readSorts = (dr: Rec, q: Rec, agg: Rec): readonly DataSortView[] =>
  recs([agg['orderBy'], q['orderBy'], dr['orderBy']].find(Array.isArray)).flatMap(([x]) => {
    const col = str(x, 'column')
    const dir: DataSortDirection = str(x, 'direction').toUpperCase() === 'DESC' ? 'DESC' : 'ASC'
    return col ? [{ column: col, direction: dir }] : []
  })
const readGroups = (agg: Rec): readonly S[] =>
  (Array.isArray(agg['groupBy']) ? agg['groupBy'] : [])
    .map((x) => (isRec(x) ? str(x, 'column') : textOf(x).trim()))
    .filter(Boolean)

const splitCols = (s: S): readonly S[] =>
  s
    .split('|')
    .map((x) => x.trim())
    .filter(Boolean)
const isAggMode = (dst: S | undefined, n: N) => (dst ? dst.toUpperCase() === 'AGGREGATION' : n > 0)
/** Reads a pure, lossless view of `serviceRequestSteps[0].dataRequest` from a raw snapshot. */
export function readDataRequestModel(rawSnapshot: Rec) {
  const dr = asRec(valOf(rawSnapshot, DR))
  const [q, agg] = [asRec(dr['query']), asRec(dr['aggregation'])]
  const returnControlIDs = typeof dr['returnControlIDs'] === 'string' ? dr['returnControlIDs'] : ''
  const aggregations: readonly DataAggregationView[] = recs(agg['aggregations']).map(mkAgg)
  const dataServiceType = opt(dr, 'dataServiceType')
  const rf = dr['findOnEntry']
  return {
    targetName: str(dr, 'targetName'),
    targetType: opt(dr, 'targetType'),
    dataServiceType,
    mode: (isAggMode(dataServiceType, aggregations.length)
      ? 'summarize'
      : 'return_rows') as DataRequestMode,
    returnControlIDs,
    returnColumns: splitCols(returnControlIDs),
    dataSetVariableName: str(dr, 'dataSetVariableName'),
    countVariableName: str(dr, 'countVariableName'),
    ...readFilters(q),
    aggregations,
    sortRows: readSorts(dr, q, agg),
    groupByColumns: readGroups(agg),
    findOnEntry: typeof rf === 'boolean' || typeof rf === 'string' ? rf : undefined,
    maxPageSize: num(dr['maxPageSize']),
    pageSize: num(dr['pageSize']),
    enableNextPageProcessing: bool(dr['enableNextPageProcessing']),
    allowCache: bool(dr['allowCache']),
    cacheTime: num(dr['cacheTime']),
    autoFind: bool(q['autoFind']),
    autoClear: bool(q['autoClear']),
    outputType: opt(dr, 'outputType'),
    includeEmptyQueryValues: bool(dr['includeEmptyQueryValues']),
    includeCount: bool(dr['includeCount']) ?? bool(agg['includeCount']),
    editableFlags: readFlags(),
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
const seedDr = (r: Rec): P[] => {
  const t = has(r, [...STEP0, 'type']) ? [] : [setP([...STEP0, 'type'], 'dataRequest')]
  return has(r, DR) ? [] : [...t, setP(DR, {})]
}
function patchPath(raw: Rec, path: Path, next: U, clearWhen: boolean): WP {
  const cur = readP(raw, path)
  if (clearWhen) {
    return cur.present ? [clrP(path)] : []
  }
  return cur.present && cur.value === next ? [] : [...seedDr(raw), setP(path, next)]
}
function patchRowKey(raw: Rec, p: Path | undefined, k1: string, k2: string, next: string): WP {
  if (!p) {
    return []
  }
  const row = asRec(valOf(raw, p))
  const path: Path = [...p, k2 in row && !(k1 in row) ? k2 : k1]
  return valOf(raw, path) === next ? [] : [setP(path, next)]
}
const usesDirect = (r: Rec) =>
  !Array.isArray(asRec(valOf(r, drP('query')))['complexQuery']) &&
  Array.isArray(asRec(valOf(r, drP('query')))['condition'])

export const patchDataTargetName = (r: Rec, v: S): WP => patchPath(r, drP('targetName'), v, false)
export const patchDataSetVariableName = (r: Rec, v: S): WP =>
  patchPath(r, drP('dataSetVariableName'), v, v === '')
export const patchCountVariableName = (r: Rec, v: S): WP =>
  patchPath(r, drP('countVariableName'), v, v === '')
export const patchToggleReturnColumn = (r: Rec, col: S, sel: B): WP =>
  patchToggleAllReturnColumns(r, [col], sel)
export function patchToggleAllReturnColumns(r: Rec, cols: readonly S[], sel: B): WP {
  const targets = cols.map((c) => c.trim()).filter(Boolean)
  const cur = readDataRequestModel(r).returnColumns
  const added = targets.filter((c, i) => !cur.includes(c) && targets.indexOf(c) === i)
  const next = sel ? [...cur, ...added] : cur.filter((c) => !targets.includes(c))
  const joined = next.join('|')
  return next.length === cur.length ? [] : patchPath(r, drP('returnControlIDs'), joined, !joined)
}
const mtP = (r: Rec) =>
  usesDirect(r) ? drP('query', 'matchType') : drP('query', 'complexQuery', 0, 'query', 'matchType')
export const patchFilterMatchType = (r: Rec, mt: 'MATCH_ALL' | 'MATCH_ANY'): WP =>
  patchPath(r, mtP(r), mt, false)
export function patchInsertFilterCondition(r: Rec, col: S, value = ''): WP {
  const row = { controlId: col, value: [lit(value)] }
  if (usesDirect(r)) {
    const p = drP('query', 'condition')
    return [...seedDr(r), insP(p, arrLen(r, p), row)]
  }
  const qP = drP('query', 'complexQuery', 0, 'query')
  const cP: Path = [...qP, 'condition']
  const mt = has(r, [...qP, 'matchType']) ? [] : [setP([...qP, 'matchType'], 'MATCH_ALL')]
  return [...seedDr(r), ...mt, insP(cP, arrLen(r, cP), row)]
}
export const patchFilterConditionColumn = (r: Rec, i: N, v: S): WP =>
  patchRowKey(r, readDataRequestModel(r).filters[i]?.wirePath, 'controlId', 'column', v)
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
  const p = drP('aggregation', 'aggregations')
  const row = alias?.trim() ? { column: col, alias: alias.trim() } : { column: col }
  return [...seedDr(r), insP(p, arrLen(r, p), row)]
}
export const patchAggregationColumn = (r: Rec, i: N, v: S): WP =>
  patchRowKey(r, readDataRequestModel(r).aggregations[i]?.wirePath, 'column', 'name', v)
export const patchDeleteAggregation = (r: Rec, i: N): WP =>
  readDataRequestModel(r).aggregations[i] ? [delP(drP('aggregation', 'aggregations'), i)] : []
export const patchDataSortRows = (r: Rec, rows: readonly DataSortView[]): WP => {
  const p = [drP('aggregation', 'orderBy'), drP('orderBy')].find((x) => Array.isArray(valOf(r, x)))
  const v = rows.map(({ column, direction }) => ({ column, direction }))
  return patchPath(r, p ?? drP('query', 'orderBy'), v, !rows.length)
}
export const patchDataGroupByRows = (r: Rec, cols: readonly S[]): WP => {
  const p = drP('aggregation', 'groupBy')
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
    return drP('query', k.slice(6))
  }
  const aggP = drP('aggregation', 'includeCount')
  return k === 'includeCount' && !has(r, drP(k)) && has(r, aggP) ? aggP : drP(k)
}
export function patchDataMoreOption<K extends DataMoreOptionKey>(
  r: Rec,
  k: K,
  v: DataMoreOptionMap[K],
): WP {
  const p = morePath(r, k)
  return patchPath(r, p, encodeMore(k, valOf(r, p), v), v === undefined)
}
