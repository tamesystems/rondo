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
export type RuleEditorMode = 'conditions' | 'script'
export type RuleMatchChoice = 'MATCH_ALL' | 'MATCH_ANY' | 'matchAll' | 'matchAny'
export type RuleMatchType = RuleMatchChoice | (S & {})
export type RuleScriptInputFieldKey = 'name' | 'input' | 'defaultValue'
export type RuleConditionSeed = OptS<'value1' | 'value2' | 'value2Type'> & {
  readonly value2Literal?: B | undefined
}
export type RuleScriptInputSeed = OptS<'name' | 'input' | 'defaultValue'>
export type RuleConditionView = ReturnType<typeof mkCondition>
export type RuleScriptInputView = ReturnType<typeof mkScriptInput>
export type RuleEditableFlags = ReturnType<typeof readEditableFlags>
export type RuleEditorView = ReturnType<typeof readRuleEditorModel>
export type RuleModeSwitchPlan = ReturnType<typeof planRuleModeSwitch>
export const RULE_COMPARE_TYPE_LABELS: Readonly<Record<S, S>> = {
  String: 'Text',
  Numeric: 'Number',
  Date: 'Date',
  Boolean: 'True or false',
}
const SCHEMA = IR.getFamilySchema('rule')
const [rp, fp, bfp, rf] = [
  IR.readWirePath,
  IR.schemaFieldPath,
  IR.buildFieldPatches,
  IR.readSchemaField,
]
const fieldS = (id: S) => SCHEMA.fields.find((f) => f.id === id) as IR.FamilyFieldSpec
const COND_S = fieldS('conditions')
const condS = (id: S) => COND_S.items?.find((f) => f.id === id) as IR.FamilyFieldSpec
const fP = (id: S, r: Rec) => fp(fieldS(id), r)
const cP = (id: S, r: Rec) => fp(condS(id), r)
const NATIVE_SCRIPT_P: Path = ['groovyMethod']
const ATTR_P: Path = ['attributesToSet']
const isRec = (v: U): v is Rec => v !== null && typeof v === 'object' && !Array.isArray(v)
const asRec = (v: U): Rec => (isRec(v) ? v : {})
const recs = (v: U) =>
  (Array.isArray(v) ? v : []).flatMap((x, i): [Rec, N][] => (isRec(x) ? [[x, i]] : []))
const str = (r: Rec, k: S) => (typeof r[k] === 'string' ? r[k].trim() : '')
const bool = (v: U) => (typeof v === 'boolean' ? v : undefined)
const textOf = (v: U) =>
  typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v)) ? String(v) : ''
const at = (r: Rec, p: Path) => rp(r, p).value
const len = (r: Rec, p: Path) => (Array.isArray(at(r, p)) ? (at(r, p) as U[]).length : 0)
const def = (o: Rec) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined))
const editAt = (p: Path) => IR.isWirePathEditable('rule', IR.formatWirePath(p))
const verifyAt = (p: Path) => IR.isWirePathVerified('rule', IR.formatWirePath(p))
const scriptPath = (r: Rec): Path => {
  const p = fP('groovyScript', r)
  return rp(r, p).present ? p : NATIVE_SCRIPT_P
}
const canDesc = (r: Rec, p: Path) =>
  p.slice(1).every((seg, i) => {
    const c = rp(r, p.slice(0, i + 1))
    return !c.present || (typeof seg === 'number' ? Array.isArray(c.value) : isRec(c.value))
  })
const canIns = (r: Rec, p: Path) => canDesc(r, p) && (!rp(r, p).present || Array.isArray(at(r, p)))
function pp(r: Rec, path: Path, next: U, clr = false): WP {
  const c = canDesc(r, path) ? rp(r, path) : undefined
  if (!c || (clr && !c.present)) {
    return []
  }
  if (clr) {
    return [{ op: 'clear', path }]
  }
  return c.present && !IR.diffWireTrees(c.value, next).length
    ? []
    : [{ op: 'set', path, value: next }]
}
const insertIndex = (xs: readonly Idx[], n: N, pos?: N) =>
  pos === undefined || pos >= xs.length ? n : (xs[Math.max(0, pos)]?.rawIndex ?? 0)
const insRow = (r: Rec, p: Path, xs: readonly Idx[], row: Rec, pos?: N): WP =>
  canIns(r, p)
    ? [{ op: 'insert', path: p, index: insertIndex(xs, len(r, p), pos), value: row }]
    : []
const moveIt = (p: Path, xs: readonly Idx[], f: N, t: N): WP =>
  xs[f] && xs[t] && f !== t
    ? [{ op: 'move', path: p, fromIndex: xs[f].rawIndex, toIndex: xs[t].rawIndex }]
    : []
const delIt = (row: (Idx & { readonly wirePath: Path }) | undefined): WP =>
  row ? [{ op: 'delete', path: row.wirePath.slice(0, -1), index: row.rawIndex }] : []
function clearRows(r: Rec, path: Path, items: readonly Idx[]): WP {
  if (items.length === 0) {
    return []
  }
  if (items.length === len(r, path)) {
    return [{ op: 'clear', path }]
  }
  return [...items].reverse().map((item) => ({ op: 'delete' as const, path, index: item.rawIndex }))
}
function readDef(rawDef: U): readonly [S, 'none' | 'string' | 'object'] {
  if (typeof rawDef === 'string') {
    return [rawDef, 'string']
  }
  return isRec(rawDef) ? [textOf(rawDef['value']), 'object'] : ['', 'none']
}
function mkCondition(c: Rec, index: N, rawIndex: N, cp: Path) {
  const wirePath: Path = [...cp, rawIndex]
  const [value1Path, value2Path, litPath] = [cP('left', c), cP('right', c), cP('literal', c)]
  const [opPath, typePath, v2TypePath] = [
    cP('operator', c),
    cP('conditionType', c),
    cP('value2Type', c),
  ]
  const [opWire, typeWire]: [Path, Path] = [
    [...wirePath, ...opPath],
    [...wirePath, ...typePath],
  ]
  const condType = textOf(at(c, typePath)).trim()
  return {
    index,
    rawIndex,
    wirePath,
    value1: textOf(at(c, value1Path)),
    value1Path,
    operator: textOf(at(c, opPath)).trim(),
    operatorEditable: editAt(opWire),
    operatorVerified: verifyAt(opWire),
    type: condType,
    typeLabel: RULE_COMPARE_TYPE_LABELS[condType] ?? condType,
    typeEditable: editAt(typeWire),
    typeVerified: verifyAt(typeWire),
    value2: textOf(at(c, value2Path)),
    value2Path,
    value2Literal: bool(at(c, litPath)),
    value2Type: textOf(at(c, v2TypePath)).trim(),
    isFlatAlias: value1Path[0] === 'left' || value2Path[0] === 'right',
  }
}
function mkScriptInput(r: Rec, index: N, rawIndex: N) {
  const [defaultValue, defaultValueShape] = readDef(r['defaultValue'])
  return {
    index,
    rawIndex,
    wirePath: [...ATTR_P, rawIndex] as Path,
    name: str(r, 'name'),
    input: str(r, 'input'),
    defaultValue,
    defaultValueShape,
  }
}
function readEditableFlags(raw: Rec, c0: RuleConditionView | undefined, sp: Path) {
  const cb: Path = c0?.wirePath ?? [...fp(COND_S, raw), 0]
  const rawC = asRec(at(raw, cb))
  const [opP, typeP]: [Path, Path] = [
    [...cb, ...cP('operator', rawC)],
    [...cb, ...cP('conditionType', rawC)],
  ]
  return {
    matchType: editAt(fP('matchType', raw)),
    customGroovy: editAt(fP('customGroovy', raw)),
    scriptLanguage: editAt(fP('scriptLanguage', raw)),
    groovyMethod: editAt(sp),
    conditionValue1: editAt([...cb, ...(c0?.value1Path ?? ['value1', 'value'])]),
    conditionValue2: editAt([...cb, ...(c0?.value2Path ?? ['value2', 'value'])]),
    conditionLiteral: editAt([...cb, ...cP('literal', rawC)]),
    conditionValue2Type: editAt([...cb, ...cP('value2Type', rawC)]),
    conditionOperator: editAt(opP),
    conditionOperatorVerified: verifyAt(opP),
    conditionType: editAt(typeP),
    conditionTypeVerified: verifyAt(typeP),
  }
}
/** Reads a pure, lossless Rule view resolved through FamilySchema. */
export function readRuleEditorModel(raw: Rec) {
  const [cp, sp] = [fp(COND_S, raw), scriptPath(raw)]
  const conditions = recs(at(raw, cp)).map(([c, ri], i) => mkCondition(c, i, ri, cp))
  const scriptInputs = recs(at(raw, ATTR_P)).map(([r, ri], i) => mkScriptInput(r, i, ri))
  const customGroovy = bool(rf(SCHEMA, raw, 'customGroovy'))
  const rawScript = rf(SCHEMA, raw, 'groovyScript')
  const groovyMethod = typeof rawScript === 'string' ? rawScript : ''
  const rawLang = rf(SCHEMA, raw, 'scriptLanguage')
  const scriptLanguage = typeof rawLang === 'string' ? rawLang.trim() : ''
  const matchVal = IR.openDomainToString(
    rf(SCHEMA, raw, 'matchType') as IR.OpenDomainValue | undefined,
  )
  const mode: RuleEditorMode =
    customGroovy === true ||
    (customGroovy !== false && conditions.length === 0 && groovyMethod.trim() !== '')
      ? 'script'
      : 'conditions'
  return {
    mode,
    matchType: (matchVal || 'MATCH_ALL') as RuleMatchType,
    customGroovy,
    scriptLanguage,
    groovyMethod,
    scriptKey: sp[0] as 'groovyMethod' | 'scriptBody' | 'groovy',
    conditions,
    scriptInputs,
    editableFlags: readEditableFlags(raw, conditions[0], sp),
  }
}
/** Formats a Rule condition as a plain one-line sentence summary. */
export function formatRuleConditionSentence(c: RuleConditionView): S {
  const [left, op] = [c.value1.trim(), c.operator.trim()]
  const right = c.value2.trim() || (c.value2Literal === true && left ? '""' : '')
  return [left, op, right].filter(Boolean).join(' ') || 'Empty condition'
}
const modeLabel = (m: RuleEditorMode): S => (m === 'script' ? 'Script' : 'Conditions')
const noun = (n: N, one: S, many: S) => `${n} ${n === 1 ? one : many}`
function scriptDiscardText(hasScript: B, inputs: N): S {
  if (hasScript && inputs > 0) {
    return `The saved script and ${noun(inputs, 'script input', 'script inputs')} will be removed`
  }
  if (hasScript) {
    return 'The saved script will be removed'
  }
  return inputs > 0
    ? `The ${noun(inputs, 'saved script input', 'saved script inputs')} will be removed`
    : ''
}
/** Plans a Rule mode switch with discard confirmation metadata and exact WirePatch[]. */
export function planRuleModeSwitch(raw: Rec, nextRuleMode: RuleEditorMode) {
  const view = readRuleEditorModel(raw)
  const base = {
    currentMode: view.mode,
    nextMode: nextRuleMode,
    currentLabel: modeLabel(view.mode),
    nextLabel: modeLabel(nextRuleMode),
  }
  if (view.mode === nextRuleMode) {
    return { ...base, needsConfirmation: false, discardSummary: '', patches: [] as WP }
  }
  if (nextRuleMode === 'script') {
    const n = view.conditions.length
    const discardSummary =
      n > 0 ? `The ${noun(n, 'saved condition', 'saved conditions')} will be removed` : ''
    const patches: WP = [
      ...bfp(SCHEMA, raw, 'customGroovy', true),
      ...clearRows(raw, fp(COND_S, raw), view.conditions),
    ]
    return { ...base, needsConfirmation: n > 0, discardSummary, patches }
  }
  const [hasScript, inputs, sp] = [
    view.groovyMethod.trim() !== '',
    view.scriptInputs.length,
    scriptPath(raw),
  ]
  const patches: WP = [
    ...bfp(SCHEMA, raw, 'customGroovy', false),
    ...(rp(raw, sp).present ? [{ op: 'clear' as const, path: sp }] : []),
    ...clearRows(raw, ATTR_P, view.scriptInputs),
  ]
  return {
    ...base,
    needsConfirmation: hasScript || inputs > 0,
    discardSummary: scriptDiscardText(hasScript, inputs),
    patches,
  }
}
function encodeMatchType(cur: U, next: RuleMatchChoice): S {
  const isAny = next === 'MATCH_ANY' || next === 'matchAny'
  if (cur === 'matchAll' || cur === 'matchAny') {
    return isAny ? 'matchAny' : 'matchAll'
  }
  return isAny ? 'MATCH_ANY' : 'MATCH_ALL'
}
export const patchRuleMatchType = (raw: Rec, nextMatchType: RuleMatchChoice): WP =>
  bfp(SCHEMA, raw, 'matchType', encodeMatchType(at(raw, fP('matchType', raw)), nextMatchType))
const wc = (raw: Rec, i: N, fn: (c: RuleConditionView, rc: Rec) => WP): WP => {
  const c = readRuleEditorModel(raw).conditions[i]
  return c ? fn(c, asRec(at(raw, c.wirePath))) : []
}
export const patchRuleConditionValue1 = (raw: Rec, index: N, value: S): WP =>
  wc(raw, index, (c, rc) => pp(raw, [...c.wirePath, ...cP('left', rc)], value))
export const patchRuleConditionValue2 = (raw: Rec, index: N, value: S, value2Type?: S): WP =>
  wc(raw, index, (c, rc) => {
    const vp = cP('right', rc)
    const valP = pp(raw, [...c.wirePath, ...vp], value)
    return value2Type === undefined || vp[0] === 'right'
      ? valP
      : [...valP, ...pp(raw, [...c.wirePath, ...cP('value2Type', rc)], value2Type, !value2Type)]
  })
export const patchRuleConditionLiteral = (raw: Rec, index: N, literal: B): WP =>
  wc(raw, index, (c, rc) => pp(raw, [...c.wirePath, ...cP('literal', rc)], literal))
export function patchInsertRuleCondition(raw: Rec, seed?: RuleConditionSeed, pos?: N): WP {
  const value2 = def({
    literalValue: seed?.value2Literal ?? true,
    type: seed?.value2Type || undefined,
    value: seed?.value2 ?? '',
  })
  return insRow(
    raw,
    fp(COND_S, raw),
    readRuleEditorModel(raw).conditions,
    { value1: { value: seed?.value1 ?? '' }, value2 },
    pos,
  )
}
export const patchMoveRuleCondition = (raw: Rec, fromIndex: N, toIndex: N): WP =>
  moveIt(fp(COND_S, raw), readRuleEditorModel(raw).conditions, fromIndex, toIndex)
export const patchDeleteRuleCondition = (raw: Rec, index: N): WP =>
  delIt(readRuleEditorModel(raw).conditions[index])
export const patchRuleScriptLanguage = (raw: Rec, language: S | undefined): WP =>
  bfp(SCHEMA, raw, 'scriptLanguage', language === '' ? undefined : language)
export function patchRuleGroovyMethod(raw: Rec, script: S | undefined): WP {
  if (rp(raw, fP('groovyScript', raw)).present) {
    return bfp(SCHEMA, raw, 'groovyScript', script)
  }
  return script === undefined || script === '' ? [] : pp(raw, NATIVE_SCRIPT_P, script)
}
export function patchInsertRuleScriptInput(raw: Rec, seed?: RuleScriptInputSeed, pos?: N): WP {
  const row: Rec = def({
    name: seed?.name ?? '',
    input: seed?.input ?? '',
    defaultValue: seed?.defaultValue !== undefined ? { value: seed.defaultValue } : undefined,
  })
  return insRow(raw, ATTR_P, readRuleEditorModel(raw).scriptInputs, row, pos)
}
export function patchRuleScriptInputField(
  raw: Rec,
  index: N,
  field: RuleScriptInputFieldKey,
  value: S | undefined,
): WP {
  const item = readRuleEditorModel(raw).scriptInputs[index]
  if (!item) {
    return []
  }
  if (field !== 'defaultValue' || value === undefined) {
    return pp(raw, [...item.wirePath, field], value, value === undefined)
  }
  const rawDef = asRec(at(raw, item.wirePath))['defaultValue']
  if (isRec(rawDef)) {
    return pp(raw, [...item.wirePath, 'defaultValue', 'value'], value)
  }
  if (typeof rawDef === 'string') {
    return pp(raw, [...item.wirePath, 'defaultValue'], value)
  }
  return value === '' ? [] : pp(raw, [...item.wirePath, 'defaultValue'], { value })
}
export const patchDeleteRuleScriptInput = (raw: Rec, index: N): WP =>
  delIt(readRuleEditorModel(raw).scriptInputs[index])
