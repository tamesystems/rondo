import type { IconName } from '@tamesystems/rondo-ui'

import { readWirePath, type WirePatch, type WirePathSegment } from './graph-ir.ts'

type Rec = Record<string, unknown>
type RRec = Readonly<Rec>
type Path = readonly WirePathSegment[]
type WP = WirePatch
type Opt<T> = { readonly [K in keyof T]?: T[K] | undefined }
type Ro<K extends string, V> = Readonly<Record<K, V>>
type Dir = 'indent' | 'outdent'
type NT1 = 'assign' | 'arrayFunction' | 'if' | 'switch' | 'while' | 'tableIO' | 'aggregate'
type NT2 = 'bsfn' | 'lex' | 'report' | 'workflow' | 'formControl' | 'error' | 'return'
export type LexNativeStatementType = NT1 | NT2
type NT = LexNativeStatementType
export type LexIoDirection = 'IN' | 'OUT' | 'BOTH'
export type LexAssignmentRow = Ro<'target' | 'source', string>
type AR = readonly LexAssignmentRow[]
export type LexStatementPaletteEntry = (typeof LEX_STATEMENT_PALETTE)[number]
export type LexVariableView = ReturnType<typeof readVars>[number]
export type LexTestCaseView = ReturnType<typeof readTests>[number]
export type LexDefinitionView = ReturnType<typeof readLexDefinitionModel>
type S2 = { readonly ioType: LexIoDirection; readonly required: boolean }
type S3 = { readonly children: readonly LexStructureItemView[] }
export type LexStructureItemView = ReturnType<typeof baseItem> & S2 & S3
type B1 = { readonly condition?: string | undefined; readonly statementsPath: Path }
type B2 = { readonly statements: readonly LexOutlineStatementView[] }
export type LexOutlineBranchView = Ro<'key' | 'label', string> & B1 & B2
type SK1 = 'tableName' | 'tableOperation' | 'condition' | 'bfnTemplate' | 'bfnName'
type SK2 = 'arrayName' | 'arrayAction' | 'arrayValue' | 'errorLevel' | 'errorMessage'
type SC = Ro<'nativeType' | 'label' | 'title' | 'description' | 'summary', string> &
  Ro<'lineNumber' | 'depth' | 'indexInList' | 'childCount', number> &
  Ro<'listPath' | 'path', Path>
type SD = { readonly id: number | string | undefined; readonly editable: boolean }
type SL = { readonly paletteType: NT | undefined; readonly assignmentRows: AR }
type SB = { readonly branches: readonly LexOutlineBranchView[] }
export type LexOutlineStatementView = SC & SD & SL & SB & Opt<Record<SK1 | SK2, string>>
type BaseIn = Ro<'name' | 'dataType', string> & Opt<{ dict: string; isArray: boolean }>
type SIn = BaseIn & { readonly ioType: LexIoDirection } & Opt<{ isRequired: boolean }>
type VIn = BaseIn & Opt<{ defaultValue: string }>
type InsO = Opt<{ listPath: Path; index: number; title: string; description: string }>
type MetaP = Opt<{ title: string; description: string }>
type BP1 = 'tableName' | 'operation' | 'templateName' | 'functionName' | 'arrayName'
type BP2 = 'action' | 'value' | 'level' | 'message'
export type LexStatementBodyPatch =
  | { readonly kind: 'assign'; readonly rows: AR }
  | { readonly kind: 'if' | 'while'; readonly condition: string }
  | ({ readonly kind: 'tableIO' | 'bsfn' | 'arrayFunction' | 'error' } & Opt<Ro<BP1 | BP2, string>>)

const DESCRIPTIONS: Ro<NT, string> = {
  assign: 'Set one or more variables or outputs',
  arrayFunction: 'Add, clear, or count items in an array',
  if: 'Run statements only when a condition is met',
  switch: 'Choose a branch from matching values',
  while: 'Repeat statements while a condition stays true',
  tableIO: 'Read, insert, update, or delete rows in a table',
  aggregate: 'Calculate totals, counts, or averages from a table',
  bsfn: 'Call an EnterpriseOne business function',
  lex: 'Call another logic extension',
  report: 'Run a batch report from this logic',
  workflow: 'Start or act on a workflow process',
  formControl: 'Run a form control function',
  error: 'Stop or log an error or warning message',
  return: 'Exit this logic extension immediately',
}
const KEYWORDS: Ro<NT, readonly string[]> = {
  assign: ['assign', 'assignment', 'set', 'variable'],
  arrayFunction: ['arrayFunction', 'array', 'append', 'clear'],
  if: ['if', 'else', 'elseif', 'ifElse', 'branch'],
  switch: ['switch', 'case', 'default', 'branch'],
  while: ['while', 'loop', 'repeat', 'iterate'],
  tableIO: ['tableIO', 'table', 'fetchSingle', 'select', 'insert'],
  aggregate: ['aggregate', 'aggregation', 'sum', 'count'],
  bsfn: ['bsfn', 'businessFunction', 'call'],
  lex: ['lex', 'logicExtension', 'call', 'reuse'],
  report: ['report', 'ube', 'batch', 'print'],
  workflow: ['workflow', 'process', 'approval'],
  formControl: ['formControl', 'form', 'control'],
  error: ['error', 'warning', 'info', 'diagnostics'],
  return: ['return', 'exit', 'stop', 'end'],
}
type PaletteRow = [nativeType: NT, label: string, icon: IconName, supported: boolean]
const PALETTE_ROWS: PaletteRow[] = [
  ['assign', 'Assignment', 'pencil', true],
  ['arrayFunction', 'Array function', 'list', true],
  ['if', 'If else', 'sliders', true],
  ['switch', 'Switch', 'columns', false],
  ['while', 'While', 'rotate', true],
  ['tableIO', 'Table I/O', 'database', true],
  ['aggregate', 'Aggregation', 'hash', false],
  ['bsfn', 'Business function', 'code', true],
  ['lex', 'Logic extension', 'alignLeft', false],
  ['report', 'Report', 'printer', false],
  ['workflow', 'Workflow', 'flow', false],
  ['formControl', 'Form control function', 'layout', false],
  ['error', 'Error', 'alert', true],
  ['return', 'Return', 'arrowLeft', false],
]
export const LEX_STATEMENT_PALETTE = PALETTE_ROWS.map(([nativeType, label, icon, supported]) => ({
  nativeType,
  label,
  description: DESCRIPTIONS[nativeType],
  icon,
  keywords: KEYWORDS[nativeType],
  supported,
}))
const ALIAS: Record<string, NT> = {
  assignment: 'assign',
  arrayop: 'arrayFunction',
  array: 'arrayFunction',
  ifelse: 'if',
  whileloop: 'while',
  loop: 'while',
  foreach: 'while',
  table: 'tableIO',
  aggregation: 'aggregate',
  businessfunction: 'bsfn',
  logicextension: 'lex',
  ube: 'report',
  formcontrolfunction: 'formControl',
  diagnostics: 'error',
  diagnostic: 'error',
}
for (const { nativeType } of LEX_STATEMENT_PALETTE) {
  ALIAS[nativeType.toLowerCase()] = nativeType
}
const LEX: WirePathSegment = { jsonKey: 'lexDefinition' }
const PAL = new Map(LEX_STATEMENT_PALETTE.map((e) => [e.nativeType, e]))
const IO_M: Ro<string, LexIoDirection> = { OUT: 'OUT', BOTH: 'BOTH', IO: 'BOTH' }
const OPS: Ro<string, string> = {
  '=': 'equals',
  '==': 'equals',
  '!=': 'does not equal',
  '<>': 'does not equal',
  '<': 'is less than',
  '>': 'is greater than',
  '<=': 'is at most',
  '>=': 'is at least',
}
const T_V: Ro<string, string> = {
  insert: 'Insert into',
  update: 'Update',
  updateall: 'Update',
  delete: 'Delete from',
  deleteall: 'Delete from',
}
const E_T: Ro<string, string> = { warning: 'Warn', info: 'Log' }
const A_V: Ro<string, string> = { clear: 'Clear', length: 'Length of' }
type StatementField = [key: SK1 | SK2, parameters: string[], flatKey: string]
const SF_ROWS: StatementField[] = [
  ['tableName', ['name', 'targetName'], 'table'],
  ['tableOperation', ['operation'], 'operation'],
  ['bfnTemplate', ['templateName'], 'bfnName'],
  ['bfnName', ['name'], 'functionName'],
  ['arrayName', ['name'], 'arrayName'],
  ['arrayAction', ['action'], 'action'],
  ['arrayValue', ['value'], 'value'],
  ['errorLevel', ['level'], 'level'],
  ['errorMessage', ['message'], 'message'],
]
type BodyField = [key: BP1 | BP2, parameter: string, flatKey: string]
const B_MAP: Ro<Exclude<NB['kind'], 'if' | 'while'>, BodyField[]> = {
  tableIO: [
    ['tableName', 'name', 'table'],
    ['operation', 'operation', 'operation'],
  ],
  bsfn: [
    ['templateName', 'templateName', 'bfnName'],
    ['functionName', 'name', 'functionName'],
  ],
  arrayFunction: [
    ['arrayName', 'name', 'arrayName'],
    ['action', 'action', 'action'],
    ['value', 'value', 'value'],
  ],
  error: [['level', 'level', 'level']],
}
const STARTER: Ro<NT, Rec> = {
  assign: { target: { dict: '' }, source: { value: '' } },
  arrayFunction: { name: '', action: 'append', value: '' },
  if: { condition: { operation: '=' }, if: { statements: [] }, else: { statements: [] } },
  switch: { expression: '', cases: [] },
  while: { condition: { operation: '<' }, statements: [] },
  tableIO: { name: '', operation: 'fetchSingle', where: [], output: [] },
  aggregate: { name: '', aggregations: [] },
  bsfn: { templateName: '', name: '', input: [] },
  lex: { omwObjectName: '', input: [] },
  report: { reportName: '', reportVersion: '' },
  workflow: { processName: '', version: '' },
  formControl: { functionName: '' },
  error: { level: 'error' },
  return: {},
}
const isRec = (v: unknown): v is Rec => v !== null && typeof v === 'object' && !Array.isArray(v)
const st = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
const str = (r: RRec, ...ks: string[]) => ks.map((k) => st(r[k])).find(Boolean) ?? ''
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const prim = (v: unknown) =>
  typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v) : ''
const recs = (v: unknown): [Rec, number][] =>
  Array.isArray(v) ? v.flatMap((x, i): [Rec, number][] => (isRec(x) ? [[x, i]] : [])) : []
const recOr = (a: unknown, b: unknown): RRec => (isRec(a) ? a : undefined) ?? (isRec(b) ? b : {})
const arrAt = (r: RRec, p: Path, h = readWirePath(r, p)) =>
  h.present && Array.isArray(h.value) ? (h.value as readonly unknown[]) : undefined
const normPal = (raw: string) => ALIAS[raw.toLowerCase().replaceAll(/[\s_-]/g, '')]
const qd = (s: string) => /^(?:".*"|'.*')$/s.test(s)
const setP = (path: Path, value: unknown): WP => ({ op: 'set', path, value })
const setObj = (b: Path, o: RRec): WP[] =>
  Object.entries(o).flatMap(([k, v]) => (v === undefined ? [] : [setP([...b, k], v)]))
const clean = (o: RRec) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined))
const isLex = (r: RRec) => typeof r['lexDefinition'] === 'string'
const opVal = (r: Rec, q: boolean, raw = Object.hasOwn(r, 'value') ? prim(r['value']) : '') =>
  str(r, 'dict', 'name', 'id') || (raw && q && !qd(raw) ? `"${raw}"` : raw)
const fmtOp = (v: unknown, q = true) => prim(v).trim() || (isRec(v) ? opVal(v, q) : '')
const encOp = (s: string, t = s.trim(), lit = qd(t) ? t.slice(1, -1) : undefined): Rec =>
  lit !== undefined || /^-?\d+(?:\.\d+)?$/.test(t) ? { value: lit ?? t } : { dict: t }
const condRec = (c: Rec, op = str(c, 'operation', 'operator')) => {
  const l = fmtOp(c['left'] ?? c['operand1'] ?? c['value1'], false)
  const rv = fmtOp(c['right'] ?? c['operand2'] ?? c['value2'])
  const bin = l && rv ? `${l} ${OPS[op] ?? op} ${rv}`.trim() : `${l} ${op}`.trim()
  return str(c, 'expression') || bin
}
const fmtCond = (c: unknown) => (isRec(c) ? condRec(c) : prim(c).trim())
const decodeBox = (raw: RRec) => {
  if (!isLex(raw)) {
    return { format: 'flat' as const, root: raw, prefix: [] as Path, parseError: undefined }
  }
  const h = readWirePath(raw, [LEX])
  const root = h.present && isRec(h.value) ? h.value : undefined
  const parseError = root ? undefined : 'Invalid lexDefinition JSON'
  return { format: 'lexDefinition' as const, root, prefix: [LEX] as Path, parseError }
}
const baseItem = (r: Rec, i: number, base: Path) => {
  const a = { id: num(r['id']), index: i, name: str(r, 'name', 'dict'), dict: str(r, 'dict') }
  const b = { dataType: str(r, 'dataType', 'type') || 'String', isArray: r['isArray'] === true }
  return { ...a, ...b, path: [...base, i] as Path }
}
const readStruct = (v: unknown, base: Path): readonly LexStructureItemView[] =>
  recs(v).map(([r, i]) => {
    const a = baseItem(r, i, base)
    const ck = ['structure', 'array', 'children'].find((k) => Array.isArray(r[k])) ?? 'children'
    const ioType = IO_M[prim(r['ioType']).trim().toUpperCase()] ?? 'IN'
    const isArray = a.isArray || r['array'] === true || Array.isArray(r['array'])
    const children = readStruct(r[ck], [...a.path, ck])
    return { ...a, ioType, required: r['required'] === true, isArray, children }
  })
const readVars = (v: unknown, base: Path) =>
  recs(v).map(([r, i]) => ({ ...baseItem(r, i, base), defaultValue: prim(r['defaultValue']) }))
const readTests = (v: unknown) =>
  recs(v).map(([r, i]) => {
    const a = { index: i, name: str(r, 'name', 'title') || `Test ${i + 1}` }
    const b = { description: str(r, 'description'), inputs: recOr(r['inputs'], r['inputValues']) }
    return { ...a, ...b, expected: recOr(r['expected'], r['expectedOutputs']) }
  })
const mv = (m: Ro<string, string>, k: string | undefined, d: string, t?: string, f = '') =>
  t ? `${m[(k ?? '').toLowerCase()] ?? d} ${t}` : f
const SENT: Partial<Ro<NT, (s: LexOutlineStatementView, f: string) => string>> = {
  assign: ({ assignmentRows: [r, ...rs] }, f) => {
    const suf = rs.length ? ` (+${rs.length} more)` : ''
    return r && (r.target || r.source) ? `Set ${r.target} to ${r.source}${suf}` : f
  },
  tableIO: (s, f) => mv(T_V, s.tableOperation, 'Read from', s.tableName, f),
  if: (s, f) => `If ${s.condition || f}`,
  while: (s, f) => `Repeat while ${s.condition || f}`,
  bsfn: (s, f) => mv({}, '', 'Call', [s.bfnTemplate, s.bfnName].filter(Boolean).join('.'), f),
  arrayFunction: (s, f) => mv(A_V, s.arrayAction, 'Append to', s.arrayName, f),
  error: (s, f) => mv(E_T, s.errorLevel, 'Error:', s.errorMessage || s.description, f),
}
export function formatLexStatementSentence(s: LexOutlineStatementView): string {
  const [lbl, fb] = [s.label || s.nativeType, s.title || s.label || s.nativeType]
  const ro = s.title ? `${lbl}: ${s.title}` : lbl
  return !s.editable ? ro : ((s.paletteType ? SENT[s.paletteType] : undefined)?.(s, fb) ?? fb)
}
type Br = [string, string, Path, unknown, string?]
function branchSpecs(r: Rec, p: Rec, pt: NT | undefined, path: Path): Br[] {
  const pp = (...ks: (string | number)[]): Path => [...path, 'parameters', ...ks, 'statements']
  const br = (k: string, fk: string, lbl: string): Br => {
    const sub = k ? p[k] : r['parameters']
    const fl = !isRec(sub) && Array.isArray(r[fk])
    const stmts = isRec(sub) ? sub['statements'] : undefined
    return [k || 'body', lbl, fl ? [...path, fk] : pp(...(k ? [k] : [])), fl ? r[fk] : stmts]
  }
  if (pt === 'if') {
    const els = recs(p['elseif']).map(([e, i]): Br => {
      const c = fmtCond(e['condition'])
      return [`elseif-${i}`, 'Otherwise if', pp('elseif', i), e['statements'], c]
    })
    return [br('if', 'thenStatements', 'If'), ...els, br('else', 'elseStatements', 'Otherwise')]
  }
  return pt === 'while' ? [br('', 'bodyStatements', 'Loop body')] : []
}
const readAssign = (r: Rec, p: Rec): AR => {
  const ao = (a: Rec) => ({ target: fmtOp(a['target'], false), source: fmtOp(a['source']) })
  const m = recs(p['assignments']).map(([a]) => ao(a))
  const t = fmtOp(p['target'] ?? r['target'], false)
  const s = fmtOp(p['source'] ?? r['expression'] ?? r['source'])
  const fb = t || s ? [{ target: t, source: s }] : []
  return m.length ? m : fb
}
const sfOf = (r: Rec, p: Rec, desc: string) => {
  const v = ([key, keys, flat]: StatementField) => [key, str(p, ...keys) || str(r, flat)]
  const ent = SF_ROWS.map(v).filter(([, x]) => x)
  const sf = Object.fromEntries(ent) as Opt<Record<SK1 | SK2, string>>
  const condition = fmtCond(p['condition'] ?? r['condition']) || undefined
  return { ...sf, condition, errorMessage: sf.errorMessage ?? (desc || undefined) }
}
const sumBr = (b: LexOutlineBranchView) => b.statements.reduce((s, k) => s + 1 + k.childCount, 0)
const readStmts = (rawList: unknown, lp: Path, depth: number, ctr: { n: number }) =>
  recs(rawList).map(([r, i]): LexOutlineStatementView => {
    const [lineNumber, path, p] = [(ctr.n += 1), [...lp, i] as Path, recOr(r['parameters'], {})]
    const nativeType = str(r, 'type', 'kind') || 'unknown'
    const [title, description] = [str(r, 'title', 'label'), str(r, 'description')]
    const paletteType = normPal(nativeType)
    const entry = paletteType ? PAL.get(paletteType) : undefined
    const branches = branchSpecs(r, p, paletteType, path).map(([key, label, bp, rawK, cond]) => {
      const statements = readStmts(rawK, bp, depth + 1, ctr)
      return { key, label, ...(cond ? { condition: cond } : {}), statementsPath: bp, statements }
    })
    const id = num(r['id']) ?? (typeof r['id'] === 'string' ? r['id'] : num(r['lineNumber']))
    const a = { id, lineNumber, nativeType, paletteType, label: entry?.label ?? nativeType }
    const b = { title, description, editable: entry?.supported === true, summary: '', depth }
    const assignmentRows = paletteType === 'assign' ? readAssign(r, p) : []
    const childCount = branches.reduce((n, x) => n + sumBr(x), 0)
    const c = { listPath: lp, indexInList: i, path, branches, childCount, assignmentRows }
    const draft: LexOutlineStatementView = { ...a, ...b, ...c, ...sfOf(r, p, description) }
    return { ...draft, summary: formatLexStatementSentence(draft) }
  })
export function readLexDefinitionModel(raw: RRec) {
  const { format, root, prefix, parseError } = decodeBox(raw)
  const r = root ?? {}
  const sKey = format === 'flat' && Array.isArray(r['parameters']) ? 'parameters' : 'structure'
  const ctr = { n: 0 }
  const statements = readStmts(r['statements'], [...prefix, 'statements'], 0, ctr)
  const isValid = Boolean(root && r['isValid'] !== false)
  const m = { format, name: str(r, 'name') || str(raw, 'name'), isValid, parseError }
  const d = { specVersion: prim(r['specVersion']) || undefined, totalStatements: ctr.n }
  const structure = readStruct(r[sKey], [...prefix, sKey])
  const variables = readVars(r['variables'], [...prefix, 'variables'])
  return { ...m, ...d, structure, variables, statements, testSuite: readTests(r['testSuite']) }
}
const KIDS = [
  'structure',
  'array',
  'children',
  'thenStatements',
  'elseStatements',
  'bodyStatements',
]
function maxId(v: unknown, keys: readonly string[]): number {
  return recs(v).reduce((m, [r]) => {
    const p = isRec(r['parameters']) ? r['parameters'] : undefined
    const subs = [p?.['if'], p?.['else'], ...recs(p?.['elseif']).map(([b]) => b)]
    const subS = subs.map((x) => (isRec(x) ? x['statements'] : 0))
    const kids = [p?.['statements'], ...subS, ...KIDS.map((k) => r[k])]
    return Math.max(m, ...keys.map((k) => num(r[k]) ?? 0), ...kids.map((x) => maxId(x, keys)))
  }, 0)
}
const delAt = (r: RRec, lp: Path, i: number, a = arrAt(r, lp)): WP[] =>
  a && i >= 0 && i < a.length ? [{ op: 'delete', path: lp, index: i }] : []
const clamp = (i: number | undefined, n: number) => Math.max(0, Math.min(i ?? n, n))
type Mk = (l: boolean, id: number) => Rec
function insC(
  r: RRec,
  [ctr, scan, ids]: [string, string, string[]],
  mk: Mk,
  lp?: Path,
  i?: number,
): WP[] {
  const { root, prefix } = decodeBox(r)
  if (!root) {
    return []
  }
  const id = Math.max(num(root[ctr]) ?? 0, maxId(root[scan], ids)) + 1
  const [target, val] = [lp ?? [...prefix, scan], mk(isLex(r), id)]
  const arr = arrAt(r, target)
  const ins: WP = { op: 'insert', path: target, index: clamp(i, arr?.length ?? 0), value: val }
  const edit = arr ? ins : setP(target, [val])
  return isLex(r) ? [edit, setP([...prefix, ctr], id)] : [edit]
}
export function patchLexInsertStructureItem(raw: RRec, it: SIn, lp?: Path, i?: number) {
  const scan = !isLex(raw) && Array.isArray(raw['parameters']) ? 'parameters' : 'structure'
  const { isRequired: required, ...rest } = it
  const mk: Mk = (lex, id) => {
    const a = { ...rest, id: lex ? id : undefined, dict: it.dict || undefined }
    return clean({ ...a, ioType: lex ? it.ioType : it.ioType.toLowerCase(), required })
  }
  return insC(raw, ['maxStructId', scan, ['id']], mk, lp, i)
}
export const patchLexUpdateStructureItem = (raw: RRec, pth: Path, p: Opt<SIn>) => {
  const { isRequired: required, ioType, ...rest } = p
  const io = ioType && !isLex(raw) ? ioType.toLowerCase() : ioType
  return setObj(pth, { ...rest, ioType: io, required })
}
export const patchLexDeleteStructureItem = delAt
export const patchLexInsertVariable = (raw: RRec, v: VIn, i?: number) => {
  const mk: Mk = (lex, id) => clean({ ...v, id: lex ? id : undefined, dict: v.dict || undefined })
  return insC(raw, ['maxVarId', 'variables', ['id']], mk, undefined, i)
}
export const patchLexUpdateVariable = (_raw: RRec, vp: Path, p: Opt<VIn>) => setObj(vp, p)
export const patchLexDeleteVariable = delAt
export function patchLexInsertStatement(raw: RRec, type: NT, o?: InsO) {
  const title = o?.title ?? PAL.get(type)?.label ?? type
  const mk: Mk = (lex, id) => {
    const a = { id, type, lineNumber: id, title, description: o?.description }
    const nat = clean({ ...a, parameters: STARTER[type] })
    return lex ? nat : { id: `lex_${id}`, kind: type, label: title }
  }
  return insC(raw, ['maxControlId', 'statements', ['id', 'lineNumber']], mk, o?.listPath, o?.index)
}
export const patchLexUpdateStatementMeta = (r: RRec, p: Path, m: MetaP) =>
  setObj(p, { [isLex(r) ? 'title' : 'label']: m.title, description: m.description })
export const patchLexUpdateStatementLabel = (r: RRec, p: Path, title: string, d?: string) =>
  patchLexUpdateStatementMeta(r, p, d === undefined ? { title } : { title, description: d })
export function patchLexUpdateAssignmentRows(raw: RRec, spth: Path, rs: AR) {
  const f = rs[0] ?? { target: '', source: '' }
  const [p, ap] = [[...spth, 'parameters'] as Path, [...spth, 'parameters', 'assignments'] as Path]
  const enc = (r: LexAssignmentRow) => ({ target: { dict: r.target }, source: encOp(r.source) })
  const multi: WP = rs.length > 1 ? setP(ap, rs.map(enc)) : { op: 'clear', path: ap }
  const t = setP([...p, 'target'], { dict: f.target })
  const flat = setObj(spth, { target: f.target, expression: f.source })
  return isLex(raw) ? [t, setP([...p, 'source'], encOp(f.source)), multi] : flat
}
type NB = Exclude<LexStatementBodyPatch, { kind: 'assign' }>
const isCondition = (b: NB): b is Extract<NB, { kind: 'if' | 'while' }> =>
  b.kind === 'if' || b.kind === 'while'
function bodyEdits(p: Path, lex: boolean, b: NB): WP[] {
  const bs = lex ? [...p, 'parameters'] : p
  if (isCondition(b)) {
    return [setP(lex ? [...bs, 'condition', 'expression'] : [...bs, 'condition'], b.condition)]
  }
  const fields = B_MAP[b.kind].map(([key, param, flat]) => [lex ? param : flat, b[key]] as const)
  const out = setObj(bs, Object.fromEntries(fields))
  const em = b.kind === 'error' ? setObj(p, { [lex ? 'description' : 'message']: b.message }) : []
  return [...out, ...em]
}
export function patchLexUpdateStatementBody(r: RRec, p: Path, b: LexStatementBodyPatch): WP[] {
  const hit = readWirePath(r, p)
  const pt = hit.present && isRec(hit.value) ? normPal(str(hit.value, 'type', 'kind')) : undefined
  if (!pt || !PAL.get(pt)?.supported) {
    return []
  }
  return b.kind === 'assign'
    ? patchLexUpdateAssignmentRows(r, p, b.rows)
    : bodyEdits(p, isLex(r), b)
}
export const patchLexDeleteStatement = delAt
const sameP = (a: Path, b: Path) => JSON.stringify(a) === JSON.stringify(b)
const xf = (fromPath: Path, fromIndex: number, path: Path, index: number): WP => {
  return { op: 'transfer', fromPath, fromIndex, path, index }
}
export function patchLexMoveStatement(r: RRec, fp: Path, fi: number, ti: number, tp = fp): WP[] {
  const src = arrAt(r, fp)
  if (!src || fi < 0 || fi >= src.length) {
    return []
  }
  const ok = ti >= 0 && ti < src.length && fi !== ti
  const mvP: WP[] = ok ? [{ op: 'move', path: fp, fromIndex: fi, toIndex: ti }] : []
  return sameP(fp, tp) ? mvP : [xf(fp, fi, tp, clamp(ti, arrAt(r, tp)?.length ?? 0))]
}
const MARKERS = new Set<unknown>([
  'parameters',
  'thenStatements',
  'elseStatements',
  'bodyStatements',
])
function indentEdits(r: RRec, lp: Path, prev: Rec, idx: number, pt: 'if' | 'while'): WP[] {
  const [pp, p, isIf] = [[...lp, idx - 1], prev['parameters'], pt === 'if']
  const go = (t: Path, prep: WP[] = []) => [...prep, xf(lp, idx, t, arrAt(r, t)?.length ?? 0)]
  const flatT: Path = [...pp, isIf ? 'thenStatements' : 'bodyStatements']
  const natT: Path = [...pp, 'parameters', ...(isIf ? ['if', 'statements'] : ['statements'])]
  const init = isIf ? { if: { statements: [] } } : { statements: [] }
  const p1 = !isRec(p) ? [setP([...pp, 'parameters'], init)] : []
  const needIf = isRec(p) && isIf && !isRec(p['if'])
  const p2 = needIf ? [setP([...pp, 'parameters', 'if'], { statements: [] })] : []
  return go(isLex(r) ? natT : flatT, isLex(r) ? [...p1, ...p2] : [])
}
export function patchLexIndentStatement(raw: RRec, lp: Path, idx: number, dir: Dir): WP[] {
  const items = arrAt(raw, lp)
  if (!items || idx < 0 || idx >= items.length) {
    return []
  }
  if (dir === 'outdent') {
    const i = lp.findLastIndex((s, j) => j > 0 && MARKERS.has(s) && typeof lp[j - 1] === 'number')
    return i > 0 ? [xf(lp, idx, lp.slice(0, i - 1), (lp[i - 1] as number) + 1)] : []
  }
  const prev = items[idx - 1]
  const pt = isRec(prev) ? normPal(str(prev, 'type', 'kind')) : undefined
  return isRec(prev) && (pt === 'if' || pt === 'while') ? indentEdits(raw, lp, prev, idx, pt) : []
}
