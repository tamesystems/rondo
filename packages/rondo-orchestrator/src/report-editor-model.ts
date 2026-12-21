import * as IR from './graph-ir.ts'
type S = string
type N = number
type B = boolean
type U = unknown
type Rec = Readonly<Record<S, U>>
type Path = readonly IR.WirePathSegment[]
type WP = readonly IR.WirePatch[]
type Idx = { readonly rawIndex: N }
export type ReportEditorMode = 'run' | 'download'
export type ReportRiValueFieldKey = 'id' | 'value'
export type ReportRiValueSeed = Readonly<Partial<Record<ReportRiValueFieldKey, S>>>
export type ReportPrintOptionValueMap = Readonly<
  Record<'printer' | 'orientation' | 'paperType', S | undefined> &
    Record<'numberCopies', N | undefined> &
    Record<'printImmediate' | 'saveCSV' | 'savePDL', B | undefined>
>
export type ReportPrintOptionKey = keyof ReportPrintOptionValueMap
export type ReportRiValueView = ReturnType<typeof mkRi>
export type ReportLanguageView = {
  readonly index: N
  readonly rawIndex: N
  readonly wirePath: Path
  readonly language: S
}
export type ReportPrintOptionsView = ReturnType<typeof readPrintOptions>
export type ReportLoggingView = ReturnType<typeof readLogging>
export type ReportEditableFlags = ReturnType<typeof readEditableFlags>
export type ReportEditorView = ReturnType<typeof readReportEditorModel>
export type ReportModeSwitchPlan = ReturnType<typeof planReportModeSwitch>
const SCHEMA = IR.getFamilySchema('report')
const { readWirePath: rp, schemaFieldPath: fp, buildFieldPatches: bfp, readSchemaField: rf } = IR
const fP = (id: S, r: Rec) => fp(SCHEMA.fields.find((f) => f.id === id) as IR.FamilyFieldSpec, r)
const isRec = (v: U): v is Rec => v !== null && typeof v === 'object' && !Array.isArray(v)
const asRec = (v: U): Rec => (isRec(v) ? v : {})
const recs = (v: U): [Rec, N][] =>
  (Array.isArray(v) ? (v as U[]) : []).flatMap((x, i) => (isRec(x) ? [[x, i]] : []))
const rs = (v: U) => (typeof v === 'string' ? v : '')
const bl = (v: U) => (typeof v === 'boolean' ? v : undefined)
const textOf = (v: U) =>
  typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v)) ? String(v) : ''
function num(v: U): N | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) {
    return v
  }
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : Number.NaN
  return Number.isFinite(n) ? n : undefined
}
const at = (r: Rec, p: Path) => rp(r, p).value
const len = (r: Rec, p: Path) => (Array.isArray(at(r, p)) ? (at(r, p) as U[]).length : 0)
const w = (s: S) => s.split(' ')
const eA = (p: Path) => IR.isWirePathEditable('report', IR.formatWirePath(p))
const vA = (p: Path) => IR.isWirePathVerified('report', IR.formatWirePath(p))
const S0: Path = ['serviceRequestSteps', 0, 'type']
const FLAT_H = w(
  'allowVars downloadImmediately keepTempFiles overwriteFile riValues printOptions jdeLog jdeDebugLog reportLoggingLevel biReportLanguages',
)
const PRINT_STR = new Set<S>(w('printer orientation paperType'))
const PRINT_BOOL = new Set<S>(w('printImmediate saveCSV savePDL'))
function resolveBases(r: Rec) {
  const p = fP('reportName', r)
  const flat =
    p[0] !== 'serviceRequestSteps' || (!('serviceRequestSteps' in r) && FLAT_H.some((k) => k in r))
  return flat
    ? { isFlat: true, stepPath: [] as Path, basePath: [] as Path }
    : { isFlat: false, stepPath: p.slice(0, 2), basePath: p.slice(0, -1) }
}
const riP = (r: Rec): Path => [...resolveBases(r).basePath, 'riValues']
const langP = (r: Rec): Path => [...resolveBases(r).basePath, 'biReportLanguages']
const canDesc = (r: Rec, p: Path) =>
  p.slice(1).every((seg, i) => {
    const c = rp(r, p.slice(0, i + 1))
    return !c.present || (typeof seg === 'number' ? Array.isArray(c.value) : isRec(c.value))
  })
const canIns = (r: Rec, p: Path) => canDesc(r, p) && (!rp(r, p).present || Array.isArray(at(r, p)))
const seed = (r: Rec, p: Path): WP =>
  p[0] === 'serviceRequestSteps' && !rp(r, S0).present
    ? [{ op: 'set', path: S0, value: 'launchUBERequest' }]
    : []
const clrP = (p: Path, c: ReturnType<typeof rp>): WP =>
  c.present ? [{ op: 'clear', path: p }] : []
function pp(r: Rec, p: Path, v: U, clr = false): WP {
  const c = canDesc(r, p) ? rp(r, p) : undefined
  if (!c) {
    return []
  }
  if (clr) {
    return clrP(p, c)
  }
  return c.present && !IR.diffWireTrees(c.value, v).length
    ? []
    : [...seed(r, p), { op: 'set', path: p, value: v }]
}
function ppStr(r: Rec, p: Path, v: S | undefined): WP {
  const c = canDesc(r, p) ? rp(r, p) : undefined
  if (!c || v === undefined) {
    return c ? clrP(p, c) : []
  }
  const sameNum = c.present && typeof c.value === 'number' && String(c.value) === v
  return (v === '' && !c.present) || sameNum ? [] : pp(r, p, v)
}
function pSchemaStr(r: Rec, id: S, v: S | undefined): WP {
  const p = fP(id, r)
  const c = canDesc(r, p) ? rp(r, p) : undefined
  if (!c || v === undefined) {
    return c ? clrP(p, c) : []
  }
  return v === '' && !c.present ? [] : bfp(SCHEMA, r, id, v)
}
const pSchemaBool = (r: Rec, id: S, v: B | undefined): WP =>
  canDesc(r, fP(id, r)) ? bfp(SCHEMA, r, id, v) : []
const iIx = (xs: readonly Idx[], n: N, pos?: N) =>
  pos === undefined || pos >= xs.length ? n : (xs[Math.max(0, pos)]?.rawIndex ?? 0)
const insRow = (r: Rec, p: Path, xs: readonly Idx[], val: U, pos?: N): WP =>
  canIns(r, p)
    ? [...seed(r, p), { op: 'insert', path: p, index: iIx(xs, len(r, p), pos), value: val }]
    : []
const moveIt = (p: Path, xs: readonly Idx[], f: N, t: N): WP =>
  xs[f] && xs[t] && f !== t
    ? [{ op: 'move', path: p, fromIndex: xs[f].rawIndex, toIndex: xs[t].rawIndex }]
    : []
const delIt = (p: Path, item: Idx | undefined): WP =>
  item ? [{ op: 'delete', path: p, index: item.rawIndex }] : []
const mkRi = (r: Rec, index: N, rawIndex: N, b: Path) => ({
  index,
  rawIndex,
  wirePath: [...b, 'riValues', rawIndex] as Path,
  id: textOf(r['id']).trim(),
  value: textOf(r['value']),
})
const readLanguages = (v: U, b: Path): readonly ReportLanguageView[] =>
  (Array.isArray(v) ? (v as U[]) : []).reduce<ReportLanguageView[]>((out, item, rawIndex) => {
    if (typeof item !== 'string') {
      return out
    }
    const wirePath: Path = [...b, 'biReportLanguages', rawIndex]
    return [...out, { index: out.length, rawIndex, wirePath, language: item }]
  }, [])
const readPrintOptions = (po: Rec) => ({
  printer: rs(po['printer']),
  numberCopies: num(po['numberCopies']),
  orientation: rs(po['orientation']),
  paperType: rs(po['paperType']),
  printImmediate: bl(po['printImmediate']),
  saveCSV: bl(po['saveCSV']),
  savePDL: bl(po['savePDL']),
})
const readLogging = (ube: Rec) => ({
  jdeLog: bl(ube['jdeLog']),
  jdeDebugLog: bl(ube['jdeDebugLog']),
  reportLoggingLevel: textOf(ube['reportLoggingLevel']),
})
function readEditableFlags(
  ps: readonly [Path, Path, Path, Path, Path, Path, Path, Path, Path],
  b: Path,
) {
  const [rn, rv, faf, ojq, jq, av, dl, kt, ow] = ps
  const k = (s: S): Path => [...b, s]
  const [ri, po, jl, jdl, rll, lg] = [
    k('riValues'),
    k('printOptions'),
    k('jdeLog'),
    k('jdeDebugLog'),
    k('reportLoggingLevel'),
    k('biReportLanguages'),
  ]
  const f1 = { reportName: eA(rn), reportNameVerified: vA(rn) }
  const f2 = { reportVersion: eA(rv), reportVersionVerified: vA(rv) }
  const f3 = { fireAndForget: eA(faf), fireAndForgetVerified: vA(faf) }
  const f4 = { overrideJobQueue: eA(ojq), overrideJobQueueVerified: vA(ojq) }
  const f5 = { jobQueue: eA(jq), jobQueueVerified: vA(jq) }
  const f6 = { allowVars: eA(av), allowVarsVerified: vA(av) }
  const f7 = { downloadImmediately: eA(dl), downloadImmediatelyVerified: vA(dl) }
  const f8 = { keepTempFiles: eA(kt), keepTempFilesVerified: vA(kt) }
  const f9 = { overwriteFile: eA(ow), overwriteFileVerified: vA(ow) }
  const f10 = { riValues: eA(ri), riValuesVerified: vA(ri) }
  const f11 = { printOptions: eA(po), printOptionsVerified: vA(po) }
  const f12 = { jdeLog: eA(jl), jdeLogVerified: vA(jl) }
  const f13 = { jdeDebugLog: eA(jdl), jdeDebugLogVerified: vA(jdl) }
  const f14 = { reportLoggingLevel: eA(rll), reportLoggingLevelVerified: vA(rll) }
  const f15 = { biReportLanguages: eA(lg), biReportLanguagesVerified: vA(lg) }
  const gA = { ...f1, ...f2, ...f3, ...f4, ...f5, ...f6, ...f7, ...f8 }
  return { ...gA, ...f9, ...f10, ...f11, ...f12, ...f13, ...f14, ...f15 }
}
/** Reads a pure, lossless Report (UBE) view resolved through FamilySchema. */
export function readReportEditorModel(raw: Rec) {
  const { isFlat, stepPath, basePath } = resolveBases(raw)
  const [step, ube, f] = [
    asRec(at(raw, stepPath)),
    asRec(at(raw, basePath)),
    (id: S) => rf(SCHEMA, raw, id),
  ]
  const [rnP, rvP, fafP] = [
    fP('reportName', raw),
    fP('reportVersion', raw),
    fP('fireAndForget', raw),
  ]
  const [ojqP, jqP] = [fP('overrideJobQueue', raw), fP('jobQueue', raw)]
  const [avP, dlP]: [Path, Path] = [
    [...basePath, 'allowVars'],
    [...stepPath, 'downloadImmediately'],
  ]
  const [ktP, owP]: [Path, Path] = [
    [...stepPath, 'keepTempFiles'],
    [...stepPath, 'overwriteFile'],
  ]
  const downloadImmediately = bl(step['downloadImmediately'])
  const mode: ReportEditorMode =
    downloadImmediately === true && !rp(raw, fafP).present ? 'download' : 'run'
  const editableFlags = readEditableFlags([rnP, rvP, fafP, ojqP, jqP, avP, dlP, ktP, owP], basePath)
  const a1 = { mode, isFlat, stepPath, basePath, reportName: rs(f('reportName')) }
  const a2 = { reportNamePath: rnP, reportVersion: rs(f('reportVersion')), reportVersionPath: rvP }
  const a3 = { allowVars: bl(ube['allowVars']), allowVarsPath: avP }
  const a4 = { fireAndForget: bl(f('fireAndForget')), fireAndForgetPath: fafP }
  const a5 = { overrideJobQueue: bl(f('overrideJobQueue')), overrideJobQueuePath: ojqP }
  const a6 = { jobQueue: rs(f('jobQueue')), jobQueuePath: jqP, downloadImmediately }
  const a7 = { downloadImmediatelyPath: dlP, keepTempFiles: bl(step['keepTempFiles']) }
  const a8 = { keepTempFilesPath: ktP, overwriteFile: bl(step['overwriteFile']) }
  const a9 = {
    overwriteFilePath: owP,
    riValues: recs(ube['riValues']).map(([r, ri], i) => mkRi(r, i, ri, basePath)),
  }
  const a10 = {
    printOptions: readPrintOptions(asRec(ube['printOptions'])),
    logging: readLogging(ube),
  }
  const a11 = {
    biReportLanguages: readLanguages(ube['biReportLanguages'], basePath),
    editableFlags,
  }
  const head = { ...a1, ...a2, ...a3, ...a4, ...a5, ...a6 }
  return { ...head, ...a7, ...a8, ...a9, ...a10, ...a11 }
}
const modeLabel = (m: ReportEditorMode): S =>
  m === 'download' ? 'Download an existing report' : 'Run a report'
/** Plans a Report mode switch with confirmation metadata and exact WirePatch[]. */
export function planReportModeSwitch(raw: Rec, nextReportMode: ReportEditorMode) {
  const view = readReportEditorModel(raw)
  const base = {
    currentMode: view.mode,
    nextMode: nextReportMode,
    currentLabel: modeLabel(view.mode),
    nextLabel: modeLabel(nextReportMode),
  }
  const clean = { ...base, needsConfirmation: false, discardSummary: '' }
  if (view.mode === nextReportMode) {
    return { ...clean, patches: [] as WP }
  }
  if (nextReportMode === 'download') {
    const pDl = pp(raw, view.downloadImmediatelyPath, true)
    const pFaf = rp(raw, view.fireAndForgetPath).present
      ? pp(raw, view.fireAndForgetPath, undefined, true)
      : []
    const needsConfirmation = view.fireAndForget === true
    const discardSummary = needsConfirmation
      ? "The Don't wait for it to finish setting will be removed"
      : ''
    return { ...base, needsConfirmation, discardSummary, patches: [...pDl, ...pFaf] }
  }
  return { ...clean, patches: pp(raw, view.downloadImmediatelyPath, false) }
}
const stepBool =
  (k: S) =>
  (r: Rec, v: B | undefined): WP =>
    pp(r, [...resolveBases(r).stepPath, k], v, v === undefined)
const ubeBool =
  (k: S) =>
  (r: Rec, v: B | undefined): WP =>
    pp(r, [...resolveBases(r).basePath, k], v, v === undefined)
const schStr =
  (id: S) =>
  (r: Rec, v: S | undefined): WP =>
    pSchemaStr(r, id, v)
const schBool =
  (id: S) =>
  (r: Rec, v: B | undefined): WP =>
    pSchemaBool(r, id, v)
export const patchReportMode = (raw: Rec, nextReportMode: ReportEditorMode): WP =>
  planReportModeSwitch(raw, nextReportMode).patches
export const patchReportName = schStr('reportName')
export const patchReportVersion = schStr('reportVersion')
export const patchReportAllowVars = ubeBool('allowVars')
export const patchReportFireAndForget = schBool('fireAndForget')
export const patchReportOverrideJobQueue = schBool('overrideJobQueue')
export const patchReportJobQueue = schStr('jobQueue')
export const patchReportDownloadImmediately = stepBool('downloadImmediately')
export const patchReportKeepTempFiles = stepBool('keepTempFiles')
export const patchReportOverwriteFile = stepBool('overwriteFile')
const riIdx = (r: Rec, p: Path): readonly Idx[] =>
  recs(at(r, p)).map(([, rawIndex]) => ({ rawIndex }))
export const patchInsertReportRiValue = (r: Rec, s?: ReportRiValueSeed, pos?: N, p = riP(r)): WP =>
  insRow(r, p, riIdx(r, p), { id: s?.id ?? '', value: s?.value ?? '' }, pos)
export function patchReportRiValueField(
  raw: Rec,
  index: N,
  field: ReportRiValueFieldKey,
  value: S | undefined,
): WP {
  const item =
    field === 'id' || field === 'value' ? readReportEditorModel(raw).riValues[index] : undefined
  return item ? ppStr(raw, [...item.wirePath, field], value) : []
}
export const patchMoveReportRiValue = (r: Rec, f: N, t: N, p = riP(r)): WP =>
  moveIt(p, riIdx(r, p), f, t)
export const patchDeleteReportRiValue = (r: Rec, i: N, p = riP(r)): WP => delIt(p, riIdx(r, p)[i])
export function patchReportPrintOption<K extends ReportPrintOptionKey>(
  raw: Rec,
  field: K,
  value: ReportPrintOptionValueMap[K],
): WP {
  const p: Path = [...resolveBases(raw).basePath, 'printOptions', field]
  if (PRINT_STR.has(field)) {
    return ppStr(raw, p, value as S | undefined)
  }
  if (PRINT_BOOL.has(field)) {
    return pp(raw, p, value, value === undefined)
  }
  if (field !== 'numberCopies' || !canDesc(raw, p)) {
    return []
  }
  if (value === undefined) {
    return pp(raw, p, undefined, true)
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return []
  }
  const c = rp(raw, p)
  return c.present && num(c.value) === value
    ? []
    : pp(raw, p, typeof c.value === 'string' ? String(value) : value)
}
export const patchReportJdeLog = ubeBool('jdeLog')
export const patchReportJdeDebugLog = ubeBool('jdeDebugLog')
export const patchReportLoggingLevel = (r: Rec, v: S | undefined): WP =>
  ppStr(r, [...resolveBases(r).basePath, 'reportLoggingLevel'], v)
const langIdx = (r: Rec, p: Path) => readLanguages(at(r, p), p.slice(0, -1))
export const patchInsertReportLanguage = (r: Rec, language = '', pos?: N, p = langP(r)): WP =>
  insRow(r, p, langIdx(r, p), language, pos)
export const patchReportLanguage = (r: Rec, index: N, language: S): WP => {
  const item = readReportEditorModel(r).biReportLanguages[index]
  return item ? pp(r, item.wirePath, language) : []
}
export const patchMoveReportLanguage = (r: Rec, f: N, t: N, p = langP(r)): WP =>
  moveIt(p, langIdx(r, p), f, t)
export const patchDeleteReportLanguage = (r: Rec, i: N, p = langP(r)): WP =>
  delIt(p, langIdx(r, p)[i])
