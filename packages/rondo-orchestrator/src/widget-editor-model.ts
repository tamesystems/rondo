import { assertNever } from '@tamesystems/rondo-host'
import * as IR from './graph-ir.ts'
type S = string
type N = number
type B = boolean
type U = unknown
type Rec = Readonly<Record<S, U>>
type Path = readonly IR.WirePathSegment[]
type WP = readonly IR.WirePatch[]
type JetArg = JetCapabilityInput | JetCapabilityCheck
export type JetCapabilityStatus = 'loading' | 'unavailable' | 'known'
export type KnownWidgetType = 'badge' | 'meter' | 'chart' | 'text' | 'table' | 'jet'
export type WidgetDataSourceKind = 'orchestration' | 'service' | 'watchlist' | 'data_request'
export type WidgetInputMappingField = 'inputName' | 'value' | 'defaultValue'
export type WidgetPreviewProvenance = 'live' | 'sample'
export type JetCapabilityInput = {
  readonly capabilityStatus: JetCapabilityStatus
  readonly capabilities?: readonly S[] | undefined
}
export type WidgetTypeOption = ReturnType<typeof toOpt>
export type WidgetInputMappingSeed = Readonly<Partial<Record<WidgetInputMappingField, S>>>
export type WidgetOutputFieldValueMap = Readonly<
  Record<'fieldName' | 'label' | 'format', S | undefined> & Record<'visible', B | undefined>
>
export type WidgetOutputFieldKey = keyof WidgetOutputFieldValueMap
export type WidgetOutputFieldSeed = Readonly<Partial<WidgetOutputFieldValueMap>>
export type WidgetEditableFieldValueMap = Readonly<
  Record<
    'widgetType' | 'orchestrationName' | 'title' | 'subtitle' | 'dataSourceName',
    S | undefined
  > &
    Record<'refreshIntervalSeconds', N | undefined> &
    Record<'dataSourceType', WidgetDataSourceKind | undefined>
>
export type WidgetEditableFieldKey = keyof WidgetEditableFieldValueMap
export type WidgetLivePreviewPayload = {
  readonly confirmed: B
  readonly checkedAt: S
  readonly values: Readonly<Record<S, S | N | B | null>>
}
export type WidgetPreviewInput = {
  readonly widget: WidgetEditorView
  readonly isOffline: B
  readonly livePayload?: WidgetLivePreviewPayload | undefined
}
export type JetCapabilityCheck = ReturnType<typeof evaluateJetCapability>
export type WidgetEditorView = ReturnType<typeof readWidgetEditorModel>
export type WidgetPreviewView = ReturnType<typeof buildWidgetPreview>
const WS = IR.getFamilySchema('widget')
const { readWirePath: rp, schemaFieldPath: fp, buildFieldPatches: bfp, readSchemaField: rf } = IR
const w = (s: S) => s.split(' ')
const kv = (s: S): Readonly<Record<S, S>> =>
  Object.fromEntries(s.split('|').map((e) => e.split(':') as [S, S]))
const JET_SET = new Set(w('jet jetdevelopment jetwidget oraclejet jetruntime'))
const DS_SET = new Set(w('orchestration service watchlist data_request'))
const DS_KEY = kv('watchlist:watchlistName|data_request:dataRequestName|service:serviceName')
const FMT = kv('number:42|percent:42%|percentage:42%|currency:$1,250.00')
const RK = kv(
  'inputName:name input inputName|value:value mappedValue source|fieldName:field fieldName name|label:label displayLabel',
)
const toOpt = (spec: S, requiresJetCapability: B) => {
  const [value, label, description] = spec.split(':') as [KnownWidgetType, S, S]
  return { value, label, description, requiresJetCapability }
}
const STD_TYPES =
  'badge:Badge:Single KPI metric tile|meter:Meter:Gauge or threshold meter|chart:Chart:Bar, line, or pie chart|text:Text:Formatted text summary|table:Table:Tabular rows from a data source'
    .split('|')
    .map((s) => toOpt(s, false))
const JET_TYPE = toOpt('jet:JET widget:Custom Oracle JET component', true)
const isRec = (v: U): v is Rec => v !== null && typeof v === 'object' && !Array.isArray(v)
const str = (v: U): S => (typeof v === 'string' ? v : '')
const bool = (v: U): B | undefined => (typeof v === 'boolean' ? v : undefined)
const num = (v: U): N | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const at = (r: Rec, p: Path): U => rp(r, p).value
const pick = (r: Rec, f: S): S =>
  (RK[f] ? w(RK[f]) : [f]).find((k) => k in r) ?? (RK[f] ? w(RK[f])[0] : f) ?? f
const canDesc = (r: Rec, p: Path): B =>
  p.slice(1).every((seg, i) => {
    const c = rp(r, p.slice(0, i + 1))
    return !c.present || (typeof seg === 'number' ? Array.isArray(c.value) : isRec(c.value))
  })
const fPath = (id: S, r: Rec): Path =>
  fp(WS.fields.find((f) => f.id === id) as IR.FamilyFieldSpec, r)
const isEd = (p: Path): B => IR.isWirePathEditable('widget', IR.formatWirePath(p))
const listP = (r: Rec, k: 'inputMappings' | 'outputFields'): Path =>
  !(k in r) && isRec(r['dataSource']) && Array.isArray(r['dataSource'][k]) ? ['dataSource', k] : [k]
export const isJetWidgetType = (widgetType: S): B => {
  const s = widgetType.trim().toLowerCase()
  return JET_SET.has(s.replace(/[\s_-]+/g, ''))
}
const MSG = {
  load: 'Checking EnterpriseOne server capabilities…',
  unavail: 'Server capabilities could not be checked, so JET widgets are unavailable',
  none: 'This EnterpriseOne server does not advertise JET widget support',
  roLoad: 'Saved JET widget type is kept read-only while server capabilities are checked',
  ro: 'Saved JET widget type is kept read-only because this EnterpriseOne server does not confirm JET support; choose another widget type to change it',
  off: 'Offline preview showing sample data only',
  unconf: 'Preview showing sample data until a live run is confirmed',
} as const
const mkJet = (s: JetCapabilityStatus, ok: B, tok?: S, notice?: S) => ({
  status: s,
  canAdvertiseJet: ok,
  matchedToken: tok,
  notice,
})
export function evaluateJetCapability(input: JetCapabilityInput) {
  switch (input.capabilityStatus) {
    case 'loading':
      return mkJet('loading', false, undefined, MSG.load)
    case 'unavailable':
      return mkJet('unavailable', false, undefined, MSG.unavail)
    case 'known': {
      const hit = (input.capabilities ?? []).find(
        (t) => typeof t === 'string' && isJetWidgetType(t),
      )
      return hit ? mkJet('known', true, hit.trim()) : mkJet('known', false, undefined, MSG.none)
    }
    default:
      return assertNever(input.capabilityStatus)
  }
}
const resolveJet = (j?: JetArg): JetCapabilityCheck =>
  j && 'canAdvertiseJet' in j ? j : evaluateJetCapability(j ?? { capabilityStatus: 'unavailable' })
export const listAvailableWidgetTypes = (jet: JetArg): readonly WidgetTypeOption[] =>
  resolveJet(jet).canAdvertiseJet ? [...STD_TYPES, JET_TYPE] : STD_TYPES
const jetWarn = (j: JetCapabilityCheck, isJet: B): S | undefined => {
  if (!isJet || j.canAdvertiseJet) {
    return undefined
  }
  return j.status === 'loading' ? MSG.roLoad : MSG.ro
}
function dsNamePath(raw: Rec, ds: Rec | undefined, kind: WidgetDataSourceKind, orP: Path): Path {
  const sp = DS_KEY[kind]
  const cands: readonly [B, Path][] = [
    ['dataSourceName' in raw, ['dataSourceName']],
    [Boolean(ds && 'name' in ds), ['dataSource', 'name']],
    [Boolean(sp && sp in raw), [sp ?? '']],
    [kind !== 'orchestration' && !('orchestrationName' in raw), ['dataSourceName']],
  ]
  return cands.find(([ok]) => ok)?.[1] ?? orP
}
function resolveDataSource(raw: Rec, orchPath: Path) {
  const ds = isRec(raw['dataSource']) ? raw['dataSource'] : undefined
  const kp: Path =
    !('dataSourceType' in raw) && ds && 'type' in ds ? ['dataSource', 'type'] : ['dataSourceType']
  const rk = str(at(raw, kp)).trim().toLowerCase()
  const kind: WidgetDataSourceKind = DS_SET.has(rk) ? (rk as WidgetDataSourceKind) : 'orchestration'
  const np = dsNamePath(raw, ds, kind, orchPath)
  return { kind, kindPath: kp, name: str(at(raw, np)), namePath: np }
}
const readRecs = <T>(r: Rec, p: Path, fn: (e: Rec, i: N, ri: N, wp: Path) => T): readonly T[] =>
  (Array.isArray(at(r, p)) ? (at(r, p) as U[]) : []).reduce<T[]>(
    (out, e, ri) => (isRec(e) ? [...out, fn(e, out.length, ri, [...p, ri])] : out),
    [],
  )
const readIn = (r: Rec, p: Path) =>
  readRecs(r, p, (e, index, rawIndex, wirePath) => {
    const a = { index, rawIndex, wirePath, defaultValue: str(e['defaultValue']) }
    return { ...a, inputName: str(e[pick(e, 'inputName')]), value: str(e[pick(e, 'value')]) }
  })
const readOut = (r: Rec, p: Path) =>
  readRecs(r, p, (e, index, rawIndex, wirePath) => {
    const a = { index, rawIndex, wirePath, format: str(e['format']), visible: bool(e['visible']) }
    return { ...a, fieldName: str(e[pick(e, 'fieldName')]), label: str(e[pick(e, 'label')]) }
  })
/** Reads a pure, FamilySchema-resolved Widget view with fail-closed JET capability gating. */
export function readWidgetEditorModel(raw: Rec, jetCap?: JetArg) {
  const jet = resolveJet(jetCap)
  const [wtP, orP, rfP] = w('widgetType orchestrationName refreshIntervalSeconds').map((id) =>
    fPath(id, raw),
  ) as [Path, Path, Path]
  const [inP, outP] = [listP(raw, 'inputMappings'), listP(raw, 'outputFields')]
  const widgetType = str(rf(WS, raw, 'widgetType'))
  const isJetWidget = isJetWidgetType(widgetType)
  const jetSavedReadOnly = isJetWidget && !jet.canAdvertiseJet
  const jetWarning = jetWarn(jet, isJetWidget)
  const orch = str(rf(WS, raw, 'orchestrationName'))
  const refSec = num(rf(WS, raw, 'refreshIntervalSeconds'))
  const a = { widgetType, widgetTypePath: wtP, isJetWidget, jetSavedReadOnly, jetWarning }
  const b = { jetCapability: jet, availableWidgetTypes: listAvailableWidgetTypes(jet) }
  const c = { orchestrationName: orch, orchestrationNamePath: orP, refreshIntervalSeconds: refSec }
  const d = { refreshIntervalSecondsPath: rfP, title: str(at(raw, ['title'])) }
  const e = { subtitle: str(at(raw, ['subtitle'])), dataSource: resolveDataSource(raw, orP) }
  const f = { inputMappings: readIn(raw, inP), inputMappingsPath: inP }
  const g = { outputFields: readOut(raw, outP), outputFieldsPath: outP }
  const [eW, eO, eR] = [isEd(wtP), isEd(orP), isEd(rfP)]
  const ef = { widgetType: eW, orchestrationName: eO, refreshIntervalSeconds: eR }
  return { ...a, ...b, ...c, ...d, ...e, ...f, ...g, editableFlags: ef }
}
const isNoop = (c: ReturnType<typeof rp>, v: U): B =>
  (v === '' && !c.present) || (c.present && !IR.diffWireTrees(c.value, v).length)
function pPath(raw: Rec, path: Path, value: U, schId?: S): WP {
  const c = canDesc(raw, path) ? rp(raw, path) : undefined
  if (!c || value === undefined) {
    return c?.present ? [{ op: 'clear', path }] : []
  }
  if (isNoop(c, value)) {
    return []
  }
  return schId ? bfp(WS, raw, schId, value) : [{ op: 'set', path, value }]
}
const pRefresh = (raw: Rec, n: N | undefined): WP =>
  (n === undefined || (Number.isFinite(n) && n >= 0)) &&
  canDesc(raw, fPath('refreshIntervalSeconds', raw))
    ? bfp(WS, raw, 'refreshIntervalSeconds', n)
    : []
const pDsType = (raw: Rec, k: WidgetDataSourceKind | undefined): WP =>
  k !== undefined && !DS_SET.has(k)
    ? []
    : pPath(raw, resolveDataSource(raw, fPath('orchestrationName', raw)).kindPath, k)
const pDsName = (raw: Rec, v: S | undefined): WP => {
  const orP = fPath('orchestrationName', raw)
  const np = resolveDataSource(raw, orP).namePath
  return pPath(raw, np, v, np === orP ? 'orchestrationName' : undefined)
}
export const patchWidgetType = (raw: Rec, next: S | undefined, jetCap?: JetArg): WP =>
  next !== undefined && isJetWidgetType(next) && !resolveJet(jetCap).canAdvertiseJet
    ? []
    : pPath(raw, fPath('widgetType', raw), next, 'widgetType')
export function patchWidgetField<K extends WidgetEditableFieldKey>(
  raw: Rec,
  field: K,
  value: WidgetEditableFieldValueMap[K],
  jetCap?: JetArg,
): WP {
  switch (field) {
    case 'widgetType':
      return patchWidgetType(raw, value as S | undefined, jetCap)
    case 'orchestrationName':
      return pPath(raw, fPath(field, raw), value, field)
    case 'refreshIntervalSeconds':
      return pRefresh(raw, value as N | undefined)
    case 'title':
    case 'subtitle':
      return pPath(raw, [field], value)
    case 'dataSourceType':
      return pDsType(raw, value as WidgetDataSourceKind | undefined)
    case 'dataSourceName':
      return pDsName(raw, value as S | undefined)
    default:
      return assertNever(field)
  }
}
const rowOp = (r: Rec, k: 'inputMappings' | 'outputFields') => {
  const p = listP(r, k)
  const rows = k === 'inputMappings' ? readIn(r, p) : readOut(r, p)
  const patch = (i: N, f: S, v: U): WP => {
    const row = rows[i]
    const e = row ? at(r, row.wirePath) : undefined
    return row && isRec(e) ? pPath(r, [...row.wirePath, pick(e, f)], v) : []
  }
  const insert = (rawVal: Rec, pos?: N): WP => {
    const arr = at(r, p)
    if (!canDesc(r, p) || (rp(r, p).present && !Array.isArray(arr))) {
      return []
    }
    const n = Array.isArray(arr) ? arr.length : 0
    const ok = pos !== undefined && Number.isInteger(pos) && pos < rows.length
    const index = ok ? (rows[Math.max(0, pos)]?.rawIndex ?? n) : n
    const value = Object.fromEntries(Object.entries(rawVal).filter(([, v]) => v !== undefined))
    return [{ op: 'insert', path: p, index, value }]
  }
  const move = (f: N, t: N): WP =>
    rows[f] && rows[t] && f !== t
      ? [{ op: 'move', path: p, fromIndex: rows[f].rawIndex, toIndex: rows[t].rawIndex }]
      : []
  const del = (i: N): WP => (rows[i] ? [{ op: 'delete', path: p, index: rows[i].rawIndex }] : [])
  return { patch, insert, move, del }
}
const [IN, OUT] = ['inputMappings', 'outputFields'] as const
export const patchWidgetInputMapping = (r: Rec, i: N, f: WidgetInputMappingField, v?: S) =>
  rowOp(r, IN).patch(i, f, v)
export const patchInsertWidgetInputMapping = (r: Rec, s?: WidgetInputMappingSeed, pos?: N) =>
  rowOp(r, IN).insert(
    { name: s?.inputName ?? '', value: s?.value ?? '', defaultValue: s?.defaultValue },
    pos,
  )
export const patchMoveWidgetInputMapping = (r: Rec, f: N, t: N) => rowOp(r, IN).move(f, t)
export const patchDeleteWidgetInputMapping = (r: Rec, i: N) => rowOp(r, IN).del(i)
export const patchWidgetOutputField = <K extends WidgetOutputFieldKey>(
  r: Rec,
  i: N,
  f: K,
  v: WidgetOutputFieldValueMap[K],
) => rowOp(r, OUT).patch(i, f, v)
export const patchInsertWidgetOutputField = (r: Rec, s?: WidgetOutputFieldSeed, pos?: N) => {
  const a = { field: s?.fieldName ?? '', label: s?.label ?? '', format: s?.format }
  return rowOp(r, OUT).insert({ ...a, visible: s?.visible }, pos)
}
export const patchMoveWidgetOutputField = (r: Rec, f: N, t: N) => rowOp(r, OUT).move(f, t)
export const patchDeleteWidgetOutputField = (r: Rec, i: N) => rowOp(r, OUT).del(i)
type OutRow = WidgetEditorView['outputFields'][number]
const fmtRefresh = (s: N | undefined): S =>
  s && s > 0 ? `Refreshes every ${s} ${s === 1 ? 'second' : 'seconds'}` : 'Manual refresh'
const previewStatus = (live: WidgetLivePreviewPayload | undefined, isOffline: B): S =>
  live ? `Matches EnterpriseOne as of ${live.checkedAt.trim()}` : MSG[isOffline ? 'off' : 'unconf']
const previewRow = (live: WidgetLivePreviewPayload | undefined, r: OutRow) => {
  const v = live && Object.hasOwn(live.values, r.fieldName) ? live.values[r.fieldName] : undefined
  const liveStr = v !== undefined && v !== null ? String(v) : '—'
  const displayValue = live ? liveStr : (FMT[r.format.trim().toLowerCase()] ?? 'Sample value')
  return { fieldName: r.fieldName, label: r.label || r.fieldName, displayValue, isSample: !live }
}
/** Builds a read-only widget preview, honestly marking offline or unconfirmed previews as Sample data. */
export function buildWidgetPreview(input: WidgetPreviewInput) {
  const { widget: wv, isOffline, livePayload: lp } = input
  const live = !isOffline && lp?.confirmed && lp.checkedAt.trim() !== '' ? lp : undefined
  const fields = wv.outputFields.filter((r) => r.visible !== false).map((r) => previewRow(live, r))
  const provenance: WidgetPreviewProvenance = live ? 'live' : 'sample'
  const badgeLabel: 'Sample data' | 'Live data' = live ? 'Live data' : 'Sample data'
  const statusLine = previewStatus(live, isOffline)
  const refreshSummary = fmtRefresh(wv.refreshIntervalSeconds)
  const title = wv.title || wv.dataSource.name || 'Untitled widget'
  const a = { readOnly: true as const, provenance, badgeLabel, statusLine, refreshSummary, fields }
  return { ...a, title, subtitle: wv.subtitle, widgetType: wv.widgetType, warning: wv.jetWarning }
}
