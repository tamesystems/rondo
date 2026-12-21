import type { ScriptLanguageId, ScriptRuntimeAvailability } from './end-extra-sections.tsx'
import * as IR from './graph-ir.ts'
type S = string
type N = number
type B = boolean
type U = unknown
type Rec = Readonly<Record<S, U>>
type Path = readonly IR.WirePathSegment[]
type WP = readonly IR.WirePatch[]
type Idx = { readonly rawIndex: N }
type OptS<K extends S> = Readonly<Partial<Record<K, S>>>
type Opt = Readonly<{ value: S; label: S }>
export type CustomRequestMode = 'script' | 'business_function'
export type CustomScriptLanguageId = ScriptLanguageId
export type CustomScriptLanguageOption = Opt
export type CustomDefaultValueShape = 'none' | 'string' | 'object'
export type CustomInputFieldKey = 'name' | 'input' | 'defaultValue'
export type CustomOutputFieldKey = 'output' | 'variableName' | 'headerColumn'
export type CustomBsfnInputFieldKey = 'controlID' | 'name' | 'type' | 'input' | 'defaultValue'
export type CustomBsfnReturnFieldKey = 'controlID' | 'title' | 'type' | 'variable'
export type CustomInputSeed = OptS<CustomInputFieldKey>
export type CustomOutputSeed = OptS<CustomOutputFieldKey>
export type CustomBsfnInputSeed = OptS<CustomBsfnInputFieldKey>
export type CustomBsfnReturnSeed = OptS<CustomBsfnReturnFieldKey>
export type CustomBsfnTargetPatch = OptS<'objectName' | 'functionName' | 'dataStructureName'>
export type CustomInputView = ReturnType<typeof mkInput>
export type CustomOutputView = ReturnType<typeof mkOutput>
export type CustomBsfnInputView = ReturnType<typeof mkBsfnInput>
export type CustomBsfnReturnView = ReturnType<typeof mkBsfnReturn>
export type CustomRequestEditableFlags = CustomRequestView['editableFlags']
export type CustomRequestView = ReturnType<typeof readCustomRequestModel>
export type CustomModeSwitchPlan = ReturnType<typeof planCustomModeSwitch>
export const CUSTOM_SCRIPT_LANGUAGES = 'groovy:Groovy|jruby:JRuby|jython:Jython'
  .split('|')
  .map((e) => {
    const [value, label] = e.split(':') as [CustomScriptLanguageId, S]
    return { value, label }
  }) as readonly Readonly<{ value: CustomScriptLanguageId; label: S }>[]
const SCHEMA = IR.getFamilySchema('custom_request')
const { readWirePath: rp, schemaFieldPath: fp, buildFieldPatches: bfp, readSchemaField: rf } = IR
const fP = (id: S, r: Rec) => fp(SCHEMA.fields.find((f) => f.id === id) as IR.FamilyFieldSpec, r)
const isRec = (v: U): v is Rec => v !== null && typeof v === 'object' && !Array.isArray(v)
const asRec = (v: U): Rec => (isRec(v) ? v : {})
const recs = (v: U): [Rec, N][] =>
  (Array.isArray(v) ? (v as U[]) : []).flatMap((x, i) => (isRec(x) ? [[x, i]] : []))
const rs = (v: U) => (typeof v === 'string' ? v : '')
const str = (v: U) => rs(v).trim()
const bl = (v: U) => (typeof v === 'boolean' ? v : undefined)
const textOf = (v: U) =>
  typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v)) ? String(v) : ''
const at = (r: Rec, p: Path) => rp(r, p).value
const len = (r: Rec, p: Path) => (Array.isArray(at(r, p)) ? (at(r, p) as U[]).length : 0)
const def = (o: Rec) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined))
const editAt = (p: Path) => IR.isWirePathEditable('custom_request', IR.formatWirePath(p))
const w = (s: S) => s.split(' ')
const FLAT_H = w('attributesToSet outputs csvHasHeaders bsfnInputs bsfnReturnControls')
const S0: Path = ['serviceRequestSteps', 0, 'type']
const S0_FMT = IR.formatWirePath(S0)
const stepBase = (r: Rec): Path => {
  const p = fP('scriptBody', r)
  const flat =
    p[0] !== 'serviceRequestSteps' || (!('serviceRequestSteps' in r) && FLAT_H.some((k) => k in r))
  return flat ? [] : p.slice(0, 2)
}
const sP = (r: Rec, ...s: IR.WirePathSegment[]): Path => [...stepBase(r), ...s]
const objId = (r: Rec): S => (rp(r, fP('className', r)).present ? 'className' : 'objectName')
const canDesc = (r: Rec, p: Path) =>
  p.slice(1).every((seg, i) => {
    const c = rp(r, p.slice(0, i + 1))
    return !c.present || (typeof seg === 'number' ? Array.isArray(c.value) : isRec(c.value))
  })
const seed = (r: Rec, p: Path): WP =>
  p[0] === 'serviceRequestSteps' && !rp(r, S0).present
    ? [{ op: 'set', path: S0, value: 'customServiceRequest' }]
    : []
const isSeed = (p: IR.WirePatch) => p.op === 'set' && IR.formatWirePath(p.path) === S0_FMT
function dedupeSeed(patches: WP): WP {
  let seen = false
  return patches.filter((p) => !isSeed(p) || (!seen && ((seen = true), true)))
}
const ppS = (r: Rec, p: Path, v: U, c: ReturnType<typeof rp>): WP =>
  c.present && !IR.diffWireTrees(c.value, v).length
    ? []
    : [...seed(r, p), { op: 'set', path: p, value: v }]
const pp = (r: Rec, p: Path, v: U, clr = false): WP => {
  const c = canDesc(r, p) ? rp(r, p) : undefined
  if (!c || (clr && !c.present)) {
    return []
  }
  return clr ? [{ op: 'clear', path: p }] : ppS(r, p, v, c)
}
const pSchema = (r: Rec, id: S, next: U): WP =>
  canDesc(r, fP(id, r)) ? bfp(SCHEMA, r, id, next) : []
function readDef(v: U): readonly [S, CustomDefaultValueShape] {
  if (typeof v === 'string') {
    return [v, 'string']
  }
  return isRec(v) ? [textOf(v['value']), 'object'] : ['', 'none']
}
const rM = (index: N, rawIndex: N, base: Path, k: S) => ({
  index,
  rawIndex,
  wirePath: [...base, k, rawIndex] as Path,
})
const mkInput = (r: Rec, i: N, ri: N, b: Path) => {
  const [defaultValue, defaultValueShape] = readDef(r['defaultValue'])
  const [name, input] = [str(r['name']), str(r['input'])]
  return { ...rM(i, ri, b, 'attributesToSet'), name, input, defaultValue, defaultValueShape }
}
const mkOutput = (r: Rec, i: N, ri: N, b: Path) => {
  const [output, variableName] = [str(r['output']), str(r['variableName'])]
  return { ...rM(i, ri, b, 'outputs'), output, variableName, headerColumn: str(r['headerColumn']) }
}
const mkBsfnInput = (r: Rec, i: N, ri: N, b: Path) => {
  const [defaultValue, defaultValueShape] = readDef(r['defaultValue'])
  const [controlID, name, type] = [textOf(r['controlID']).trim(), str(r['name']), str(r['type'])]
  const g = { controlID, name, type, input: str(r['input']), defaultValue, defaultValueShape }
  return { ...rM(i, ri, b, 'bsfnInputs'), ...g }
}
const mkBsfnReturn = (r: Rec, i: N, ri: N, b: Path) => {
  const [controlID, title, type] = [textOf(r['controlID']).trim(), str(r['title']), str(r['type'])]
  return {
    ...rM(i, ri, b, 'bsfnReturnControls'),
    controlID,
    title,
    type,
    variable: str(r['variable']),
  }
}
/** Formats Script language options with server runtime availability suffixes. */
export function formatScriptLanguageOptions(
  availability?: ScriptRuntimeAvailability,
  savedLanguage?: S,
): readonly Opt[] {
  const installed = availability?.status === 'known' ? availability.installed : undefined
  const lbl = (value: CustomScriptLanguageId, label: S) =>
    installed && !installed.includes(value) ? `${label} (not installed on this server)` : label
  const base = CUSTOM_SCRIPT_LANGUAGES.map(({ value, label }) => ({
    value,
    label: lbl(value, label),
  }))
  const saved = (savedLanguage ?? '').trim()
  if (!saved || base.some((o) => o.value === saved)) {
    return base
  }
  const known = CUSTOM_SCRIPT_LANGUAGES.find((o) => o.value === saved.toLowerCase())
  return [...base, { value: saved, label: known ? lbl(known.value, saved) : saved }]
}
const mapR = <T>(v: U, b: Path, fn: (r: Rec, i: N, ri: N, b: Path) => T): T[] =>
  recs(v).map(([r, ri], i) => fn(r, i, ri, b))
/** Reads a pure, lossless Custom Request view resolved through FamilySchema. */
export function readCustomRequestModel(raw: Rec) {
  const [basePath, slP, sbP] = [stepBase(raw), fP('scriptType', raw), fP('scriptBody', raw)]
  const [step, objP] = [asRec(at(raw, basePath)), fP(objId(raw), raw)]
  const [fnP, dsP] = [fP('functionName', raw), fP('dataStructureName', raw)]
  const scriptLanguage = IR.openDomainToString(
    rf(SCHEMA, raw, 'scriptType') as IR.OpenDomainValue | undefined,
  ).trim()
  const [groovyMethod, csvHasHeaders] = [
    rs(rf(SCHEMA, raw, 'scriptBody')),
    bl(step['csvHasHeaders']),
  ]
  const [attributesToSet, outputs] = [
    mapR(step['attributesToSet'], basePath, mkInput),
    mapR(step['outputs'], basePath, mkOutput),
  ]
  const [objectName, functionName, dataStructureName] = [
    str(rf(SCHEMA, raw, 'className')),
    str(rf(SCHEMA, raw, 'functionName')),
    str(rf(SCHEMA, raw, 'dataStructureName')),
  ]
  const [bsfnInputs, bsfnReturnControls] = [
    mapR(step['bsfnInputs'], basePath, mkBsfnInput),
    mapR(step['bsfnReturnControls'], basePath, mkBsfnReturn),
  ]
  const hasBsfn = Boolean(
    objectName ||
    functionName ||
    dataStructureName ||
    bsfnInputs.length ||
    bsfnReturnControls.length,
  )
  const hasScript = Boolean(groovyMethod.trim() || attributesToSet.length || outputs.length)
  const mode: CustomRequestMode = hasBsfn && !hasScript ? 'business_function' : 'script'
  const ef1 = { scriptLanguage: editAt(slP), groovyMethod: editAt(sbP), objectName: editAt(objP) }
  const editableFlags = { ...ef1, functionName: editAt(fnP), dataStructureName: editAt(dsP) }
  const g1 = { mode, isFlat: basePath.length === 0, basePath, scriptLanguage }
  const g2 = { scriptLanguagePath: slP, groovyMethod, scriptBodyPath: sbP, csvHasHeaders }
  const g3 = { attributesToSet, outputs, objectName, objectNamePath: objP, functionName }
  return { ...g1, ...g2, ...g3, dataStructureName, bsfnInputs, bsfnReturnControls, editableFlags }
}
const modeLabel = (m: CustomRequestMode): S => (m === 'script' ? 'Script' : 'Business function')
const noun = (n: N, one: S, many: S) => (n > 0 ? `${n} ${n === 1 ? one : many}` : '')
const joinParts = (ps: readonly S[]): S => {
  const b = ps.length > 1 ? `${ps.slice(0, -1).join(', ')} and ${ps.at(-1) ?? ''}` : (ps[0] ?? '')
  return b ? `${b.slice(0, 1).toUpperCase()}${b.slice(1)} will be removed` : ''
}
function clearRows(r: Rec, path: Path, items: readonly Idx[]): WP {
  if (items.length === 0 || !canDesc(r, path)) {
    return []
  }
  const del: WP = [...items].reverse().map((x) => ({ op: 'delete', path, index: x.rawIndex }))
  return items.length === len(r, path) ? [{ op: 'clear', path }] : del
}
function clearPaths(r: Rec, paths: readonly Path[]): WP {
  const seen = new Set<S>()
  return paths.flatMap((path) => {
    const k = IR.formatWirePath(path)
    return seen.has(k) || !canDesc(r, path) || !rp(r, path).present
      ? []
      : (seen.add(k), [{ op: 'clear' as const, path }])
  })
}
const discardPlan = (parts: readonly S[], patches: WP) => ({
  needsConfirmation: parts.length > 0,
  discardSummary: joinParts(parts),
  patches,
})
const SCRIPT_KS = w('scriptLanguage groovyMethod scriptBody groovy csvHasHeaders')
function discardScript(raw: Rec, v: CustomRequestView) {
  const bp = v.basePath
  const parts = [
    v.groovyMethod.trim() ? 'the saved script' : '',
    noun(v.attributesToSet.length, 'input', 'inputs'),
    noun(v.outputs.length, 'output', 'outputs'),
    v.csvHasHeaders === true ? 'CSV header settings' : '',
  ].filter(Boolean)
  const keys: Path[] = [v.scriptLanguagePath, v.scriptBodyPath, ...SCRIPT_KS.map((k) => [...bp, k])]
  const rows = [
    ...clearRows(raw, [...bp, 'attributesToSet'], v.attributesToSet),
    ...clearRows(raw, [...bp, 'outputs'], v.outputs),
  ]
  return discardPlan(parts, [...clearPaths(raw, keys), ...rows])
}
function discardBsfn(raw: Rec, v: CustomRequestView) {
  const bp = v.basePath
  const parts = [
    v.objectName || v.functionName || v.dataStructureName ? 'the business function target' : '',
    noun(v.bsfnInputs.length, 'parameter', 'parameters'),
    noun(v.bsfnReturnControls.length, 'returned value', 'returned values'),
  ].filter(Boolean)
  const keys = [
    v.objectNamePath,
    ...w('objectName functionName dataStructureName').map((k) => fP(k, raw)),
  ]
  const rows = [
    ...clearRows(raw, [...bp, 'bsfnInputs'], v.bsfnInputs),
    ...clearRows(raw, [...bp, 'bsfnReturnControls'], v.bsfnReturnControls),
  ]
  return discardPlan(parts, [...clearPaths(raw, keys), ...rows])
}
/** Plans a Custom Request mode switch with confirmation metadata and exact WirePatch[]. */
export function planCustomModeSwitch(raw: Rec, nextCustomMode: CustomRequestMode) {
  const v = readCustomRequestModel(raw)
  const [currentLabel, nextLabel] = [modeLabel(v.mode), modeLabel(nextCustomMode)]
  const base = { currentMode: v.mode, nextMode: nextCustomMode, currentLabel, nextLabel }
  if (v.mode === nextCustomMode) {
    return { ...base, needsConfirmation: false, discardSummary: '', patches: [] as WP }
  }
  const plan = nextCustomMode === 'business_function' ? discardScript(raw, v) : discardBsfn(raw, v)
  return { ...base, ...plan }
}
export const patchCustomScriptLanguage = (raw: Rec, language: S | undefined): WP =>
  pSchema(raw, 'scriptType', language === '' ? undefined : language)
export function patchCustomGroovyMethod(raw: Rec, script: S | undefined): WP {
  const p = fP('scriptBody', raw)
  return canDesc(raw, p) && (rp(raw, p).present || (script !== undefined && script !== ''))
    ? bfp(SCHEMA, raw, 'scriptBody', script)
    : []
}
export const patchCustomCsvHasHeaders = (raw: Rec, csvHasHeaders: B | undefined): WP =>
  pp(raw, sP(raw, 'csvHasHeaders'), csvHasHeaders, csvHasHeaders === undefined)
function patchTargetField(r: Rec, id: S, value: S | undefined): WP {
  const p = fP(id, r)
  if (value === undefined || !canDesc(r, p)) {
    return []
  }
  const cur = rp(r, p)
  const clr: WP = cur.present && cur.value !== '' ? [{ op: 'clear', path: p }] : []
  return value === '' ? clr : bfp(SCHEMA, r, id, value)
}
export const patchCustomBsfnTarget = (raw: Rec, target: CustomBsfnTargetPatch): WP =>
  dedupeSeed([
    ...patchTargetField(raw, objId(raw), target.objectName),
    ...patchTargetField(raw, 'functionName', target.functionName),
    ...patchTargetField(raw, 'dataStructureName', target.dataStructureName),
  ])
function insRow(r: Rec, key: S, row: Rec, pos?: N): WP {
  const p = sP(r, key)
  if (!canDesc(r, p) || (rp(r, p).present && !Array.isArray(at(r, p)))) {
    return []
  }
  const xs = recs(at(r, p))
  const idx = pos === undefined || pos >= xs.length ? len(r, p) : (xs[Math.max(0, pos)]?.[1] ?? 0)
  return [...seed(r, p), { op: 'insert', path: p, index: idx, value: row }]
}
function delRow(r: Rec, key: S, i: N): WP {
  const p = sP(r, key)
  const hit = recs(at(r, p))[i]
  return hit ? [{ op: 'delete', path: p, index: hit[1] }] : []
}
function patchDef(r: Rec, rowPath: Path, value: S | undefined, objDef: B): WP {
  const p = [...rowPath, 'defaultValue']
  const cur = asRec(at(r, rowPath))['defaultValue']
  if (value === undefined) {
    return pp(r, p, undefined, true)
  }
  if (isRec(cur) || typeof cur === 'string') {
    return pp(r, isRec(cur) ? [...p, 'value'] : p, value)
  }
  return value === '' ? [] : pp(r, p, objDef ? { value } : value)
}
function editRow(r: Rec, key: S, i: N, f: S, v: S | undefined, objDef?: B): WP {
  const hit = recs(at(r, sP(r, key)))[i]
  const rowPath = hit ? sP(r, key, hit[1]) : undefined
  if (!rowPath) {
    return []
  }
  return f === 'defaultValue' && objDef !== undefined
    ? patchDef(r, rowPath, v, objDef)
    : pp(r, [...rowPath, f], v, v === undefined)
}
const rowObj = (ks: S, s?: Rec): Rec => Object.fromEntries(w(ks).map((k) => [k, rs(s?.[k])]))
export const patchInsertCustomInput = (raw: Rec, s?: CustomInputSeed, pos?: N): WP => {
  const dv = s?.defaultValue !== undefined ? { value: s.defaultValue } : undefined
  const row = def({ name: s?.name ?? '', input: s?.input ?? '', defaultValue: dv })
  return insRow(raw, 'attributesToSet', row, pos)
}
export const patchCustomInputField = (r: Rec, i: N, f: CustomInputFieldKey, v: S | undefined) =>
  editRow(r, 'attributesToSet', i, f, v, true)
export const patchDeleteCustomInput = (r: Rec, i: N) => delRow(r, 'attributesToSet', i)
export const patchInsertCustomOutput = (r: Rec, s?: CustomOutputSeed, pos?: N) =>
  insRow(r, 'outputs', rowObj('output variableName headerColumn', s), pos)
export const patchCustomOutputField = (r: Rec, i: N, f: CustomOutputFieldKey, v: S | undefined) =>
  editRow(r, 'outputs', i, f, v)
export const patchDeleteCustomOutput = (r: Rec, i: N) => delRow(r, 'outputs', i)
export const patchInsertBsfnInput = (r: Rec, s?: CustomBsfnInputSeed, pos?: N) =>
  insRow(r, 'bsfnInputs', rowObj('controlID name type input defaultValue', s), pos)
export const patchBsfnInputField = (r: Rec, i: N, f: CustomBsfnInputFieldKey, v: S | undefined) =>
  editRow(r, 'bsfnInputs', i, f, v, false)
export const patchDeleteBsfnInput = (r: Rec, i: N) => delRow(r, 'bsfnInputs', i)
export const patchInsertBsfnReturn = (r: Rec, s?: CustomBsfnReturnSeed, pos?: N) =>
  insRow(r, 'bsfnReturnControls', rowObj('controlID title type variable', s), pos)
export const patchBsfnReturnField = (r: Rec, i: N, f: CustomBsfnReturnFieldKey, v: S | undefined) =>
  editRow(r, 'bsfnReturnControls', i, f, v)
export const patchDeleteBsfnReturn = (r: Rec, i: N) => delRow(r, 'bsfnReturnControls', i)
