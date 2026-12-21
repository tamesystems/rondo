import * as IR from './graph-ir.ts'
type S = string
type N = number
type B = boolean
type U = unknown
type Rec = Readonly<Record<S, U>>
type Path = readonly IR.WirePathSegment[]
type WP = readonly IR.WirePatch[]
export type ConnectorModeId = 'orchestration' | 'rest' | 'openApi' | 'database' | 'ftp'
export type ConnectorBodyModeId = 'none' | 'json' | 'text' | 'file' | 'multipart'
export type ConnectorFtpActionId = 'send' | 'receive' | 'list'
type ListA = 'inputs' | 'pathing' | 'parameters' | 'headers' | 'outputs'
type ListB = 'responseHeaders' | 'arrayColumns' | 'resultColumns' | 'jsoncontentMulti'
export type ConnectorArrayKey = ListA | ListB
export type ConnectorRowsUpdate =
  | { readonly op: 'insert'; readonly row: Rec; readonly index?: N }
  | { readonly op: 'update'; readonly index: N; readonly patch: Rec }
  | { readonly op: 'delete'; readonly index: N }
  | { readonly op: 'move'; readonly fromIndex: N; readonly toIndex: N }
type RU = ConnectorRowsUpdate
type BV = S | readonly Rec[]
export type ConnectorHeaderView = ReturnType<typeof mkHeader>
export type ConnectorParamView = ReturnType<typeof mkParam>
export type ConnectorOutputView = ReturnType<typeof mkOutput>
export type ConnectorEditableFlags = ConnectorEditorView['editableFlags']
export type ConnectorEditorView = ReturnType<typeof readConnectorEditorModel>
export type ConnectorModeSwitchPlan = ReturnType<typeof planConnectorModeSwitch>
export const MASKED_SERVER_SECRET_LABEL = 'Hidden by the server'
export const CONNECTOR_MODE_LABELS = Object.fromEntries(
  'orchestration:Orchestration|rest:REST service|openApi:OpenAPI service|database:Database|ftp:File server'
    .split('|')
    .map((s) => s.split(':')),
) as Readonly<Record<ConnectorModeId, S>>
const SCHEMA = IR.getFamilySchema('connector')
const { readWirePath: rp, schemaFieldPath: fp, buildFieldPatches: bfp, readSchemaField: rf } = IR
const fP = (id: S, r: Rec) => fp(SCHEMA.fields.find((f) => f.id === id) as IR.FamilyFieldSpec, r)
const isRec = (v: U): v is Rec => v !== null && typeof v === 'object' && !Array.isArray(v)
const recs = (v: U): [Rec, N][] =>
  (Array.isArray(v) ? (v as U[]) : []).flatMap((x, i) => (isRec(x) ? [[x, i]] : []))
const rs = (v: U) => (typeof v === 'string' ? v : '')
const str = (v: U) => rs(v).trim()
const bl = (v: U) => (typeof v === 'boolean' ? v : undefined)
const at = (r: Rec, p: Path) => rp(r, p).value
const editAt = (p: Path) => IR.isWirePathEditable('connector', IR.formatWirePath(p))
const w = (s: S) => s.split(' ')
const hasK = (r: Rec, s: S) => w(s).some((k) => k in r)
const FH =
  'ftpType send sourceFileName targetFileName statement sqlStatement openApiDefinition operationId headers parameters pathing outputs resultColumns'
const connBase = (r: Rec): Path => {
  const p = fP('connectionName', r)
  const flat = p[0] !== 'serviceRequestSteps' || (!('serviceRequestSteps' in r) && hasK(r, FH))
  return flat ? [] : p.slice(0, 3)
}
const cP = (r: Rec, ...s: IR.WirePathSegment[]): Path => [...connBase(r), ...s]
const canDesc = (r: Rec, p: Path) =>
  p.slice(1).every((seg, i) => {
    const c = rp(r, p.slice(0, i + 1))
    return !c.present || (typeof seg === 'number' ? Array.isArray(c.value) : isRec(c.value))
  })
const S0: Path = ['serviceRequestSteps', 0, 'type']
const seed = (r: Rec, p: Path): WP =>
  p[0] === 'serviceRequestSteps' && !rp(r, S0).present
    ? [{ op: 'set', path: S0, value: 'connectorRequest' }]
    : []
type RP = ReturnType<typeof rp>
const ppC = (p: Path, c: RP): WP => (c.present ? [{ op: 'clear', path: p }] : [])
const ppS = (r: Rec, p: Path, v: U, c: RP): WP =>
  c.present && !IR.diffWireTrees(c.value, v).length
    ? []
    : [...seed(r, p), { op: 'set', path: p, value: v }]
const ppO = (r: Rec, p: Path, v: U, cl: B, c: RP): WP => (cl ? ppC(p, c) : ppS(r, p, v, c))
const pp = (r: Rec, p: Path, v: U, cl = false): WP =>
  canDesc(r, p) ? ppO(r, p, v, cl, rp(r, p)) : []
const MASK_RE =
  /^(?:[*•]{3,}|(?:bearer|basic|token|apikey)\s+[*•]{3,}|\*{2,}.*\*{2,}|\[(?:masked|redacted|hidden|secret)\]|<(?:masked|redacted|hidden|secret)>|__+masked__+|hidden by the server)$/i
const MASK_F = w('masked isMasked encrypted isSecret')
export const isMaskedServerSecret = (v: U): B =>
  typeof v === 'string'
    ? MASK_RE.test(v.trim())
    : isRec(v) && (MASK_F.some((k) => v[k] === true) || isMaskedServerSecret(v['value']))
const SQL_STRIP = /--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"/g
const SQL_MUT =
  /\b(?:INSERT|UPDATE|DELETE|MERGE|DROP|ALTER|CREATE|TRUNCATE|REPLACE|EXEC|EXECUTE|CALL|GRANT|REVOKE|COMMIT|ROLLBACK|SAVEPOINT|LOCK|SET|UPSERT|COPY|BULK|INTO)\b/i
function hasTopSelect(s: S): B {
  let [d, top, bad] = [0, '', false]
  for (const ch of s) {
    d += (ch === '(' ? 1 : 0) - (ch === ')' ? 1 : 0)
    bad ||= d < 0
    top += d === 0 && ch !== ')' ? ch : ''
  }
  return !bad && d === 0 && /\bSELECT\b/i.test(top)
}
export function classifyDatabaseStatement(sql: S): 'read' | 'mutates' {
  const s = sql
    .replace(SQL_STRIP, ' ')
    .replace(/[\s;]+$/, '')
    .trim()
  const bad = !s || /[;'"]|\/\*/.test(s) || SQL_MUT.test(s)
  const ok = !bad && (/^SELECT\b/i.test(s) || (/^WITH\b/i.test(s) && hasTopSelect(s)))
  return ok ? 'read' : 'mutates'
}
const rM = (index: N, rawIndex: N, wirePath: Path) => ({ index, rawIndex, wirePath })
const mkHeader = (h: Rec, i: N, ri: N, b: Path) => ({
  ...rM(i, ri, [...b, 'headers', ri]),
  key: str(h['key']) || str(h['name']),
  value: rs(h['value']),
  isMasked: isMaskedServerSecret(h),
  maskedLabel: isMaskedServerSecret(h) ? MASKED_SERVER_SECRET_LABEL : '',
  fromDefinition: h['fromDefinition'] === true,
})
const mkParam = (r: Rec, i: N, ri: N, b: Path, k: S) => ({
  ...rM(i, ri, [...b, k, ri]),
  name: str(r['name']) || str(r['key']) || str(r['parameter']),
  value: rs(r['value'] ?? r['defaultValue'] ?? r['input']),
  type: str(r['type']) || str(r['dataType']),
  isLiteral: r['literal'] === true || r['isLiteral'] === true || r['fixed'] === true,
  fromDefinition: r['fromDefinition'] === true,
})
const mkOutput = (r: Rec, i: N, ri: N, b: Path, k: S) => ({
  ...rM(i, ri, [...b, k, ri]),
  output: str(r['output']) || str(r['column']) || str(r['name']) || str(r['key']),
  variableName: str(r['variableName']) || str(r['variable']) || str(r['alias']),
  headerColumn: str(r['headerColumn']) || str(r['dataType']) || str(r['type']),
})
const RH = 'httpMethod pathing headers jsoncontentBody messageBody bodyTemplate'
const M_SPEC: readonly [ConnectorModeId, RegExp, S][] = [
  ['openApi', /^(?:openapi|open_api|swagger)$/i, 'openApiDefinition serviceDefinition operationId'],
  ['ftp', /^(?:s?ftp|ftps|file(?:_?server)?)$/i, 'ftpType sourceFileName targetFileName send'],
  ['database', /^(?:db|data|database|jdbc|sql)$/i, 'statement sqlStatement resultColumns'],
  ['orchestration', /^(?:orch|orchestration|local|ntfn?|notification)$/i, 'endpointOMWObjectName'],
  ['rest', /^(?:rest|http|https|ais)$/i, RH],
]
const detectMode = (t: S, cr: Rec): ConnectorModeId =>
  M_SPEC.find(([, re]) => re.test(t))?.[0] ??
  M_SPEC.find(([, , ks]) => hasK(cr, ks))?.[0] ??
  'orchestration'
const detectBodyMode = (cr: Rec, body: S): ConnectorBodyModeId =>
  (
    [
      [recs(cr['jsoncontentMulti']).length > 0, 'multipart'],
      [Boolean(str(cr['binaryBody']) || cr['binaryBody'] === true), 'file'],
      [Boolean(rs(cr['jsoncontentBody'])), 'json'],
      [Boolean(rs(cr['messageBody'])), 'text'],
      [Boolean(body.trim()), /^[[{]/.test(body.trim()) ? 'json' : 'text'],
    ] as const
  ).find(([ok]) => ok)?.[1] ?? 'none'
const detectFtpAction = (cr: Rec, t: S): ConnectorFtpActionId => {
  const isS = typeof cr['send'] === 'boolean' ? cr['send'] : !/receive|recv|get|download/i.test(t)
  const fb: ConnectorFtpActionId = isS ? 'send' : 'receive'
  return /list/i.test(t) ? 'list' : fb
}
export function readConnectorEditorModel(raw: Rec) {
  const [base, sf] = [connBase(raw), (id: S) => str(rf(SCHEMA, raw, id))]
  const cr: Rec = isRec(at(raw, base)) ? (at(raw, base) as Rec) : {}
  const rawT = IR.openDomainToString(rf(SCHEMA, raw, 'connectorType') as IR.OpenDomainValue)
  const [epT, body] = [sf('endpointType'), rs(rf(SCHEMA, raw, 'bodyTemplate'))]
  const [ftpT, sql] = [str(cr['ftpType']), rs(cr['statement'] ?? cr['sqlStatement'])]
  const [iF, nt] = [cr['inputFormat'], cr['numberThreads']]
  const headers = recs(cr['headers']).map(([h, ri], i) => mkHeader(h, i, ri, base))
  const ps = (k: S) => recs(cr[k]).map(([r, ri], i) => mkParam(r, i, ri, base, k))
  const os = (k: S) => recs(cr[k]).map(([r, ri], i) => mkOutput(r, i, ri, base, k))
  const [ctP, etP] = [fP('connectorType', raw), fP('endpointType', raw)]
  const [eF, vF] = [
    (id: S) => editAt(fP(id, raw)),
    (p: Path) => IR.isWirePathVerified('connector', IR.formatWirePath(p)),
  ]
  const g1 = { mode: detectMode(rawT, cr), isFlat: base.length === 0, basePath: base }
  const g2 = { connectionName: sf('connectionName'), endpointType: epT, inputs: ps('inputs') }
  const g3 = { connectionType: str(cr['connectionType']) || rawT, httpMethod: sf('httpMethod') }
  const g4 = { useConnectionSecurity: bl(cr['useConnectionSecurity']), pathing: ps('pathing') }
  const g5 = { isNotification: /^(?:ntf|ntfn|notification)$/i.test(epT || rawT) }
  const g6 = { endpointOMWObjectName: sf('endpointOMWObjectName'), parameters: ps('parameters') }
  const g7 = { endpointPath: rs(rf(SCHEMA, raw, 'endpointPath')), outputs: os('outputs') }
  const g8 = { inputFormat: bl(iF) ?? (typeof iF === 'string' ? iF : undefined) }
  const g9 = { fireAndForget: bl(rf(SCHEMA, raw, 'fireAndForget')), headers }
  const g10 = { numberThreads: typeof nt === 'number' && Number.isFinite(nt) ? nt : undefined }
  const g11 = { appendPath: rs(cr['appendPath'] ?? cr['pathExt']), bodyTemplate: body }
  const g12 = { hasMaskedHeaders: headers.some((h) => h.isMasked), statement: sql }
  const g13 = { bodyMode: detectBodyMode(cr, body), multipartParts: ps('jsoncontentMulti') }
  const g14 = {
    includeResponseStatus: bl(cr['includeResponseStatus']),
    csvHeaders: bl(cr['csvHeaders']),
  }
  const g15 = { responseHeaders: os('responseHeaders'), outputToFile: bl(cr['outputToFile']) }
  const g16 = { fileOutputKeepTempFiles: bl(cr['fileOutputKeepTempFiles']), ftpType: ftpT }
  const g17 = { fileOutputOverwriteFile: bl(cr['fileOutputOverwriteFile']) }
  const g18 = { scriptLanguage: str(cr['scriptLanguage']), arrayColumns: os('arrayColumns') }
  const g19 = { groovyScript: rs(rf(SCHEMA, raw, 'groovyScript')), ftpSend: bl(cr['send']) }
  const g20 = { serviceDefinition: str(cr['openApiDefinition']) || str(cr['serviceDefinition']) }
  const g21 = { operationId: str(cr['operationId']) || str(cr['openApiOperation']) }
  const g22 = { statementClassification: classifyDatabaseStatement(sql) }
  const g23 = { resultColumns: os('resultColumns'), ftpAction: detectFtpAction(cr, ftpT) }
  const g24 = { sourceFileName: rs(cr['sourceFileName']), targetFileName: rs(cr['targetFileName']) }
  const g25 = { useTempLocation: bl(cr['useTempLocation']), removeFile: bl(cr['removeFile']) }
  const g26 = { binaryBody: rs(cr['binaryBody']) }
  const f1 = { connectionType: editAt(ctP), connectionTypeVerified: vF(ctP) }
  const f2 = { endpointType: editAt(etP), endpointTypeVerified: vF(etP) }
  const f3 = { connectionName: eF('connectionName'), httpMethod: eF('httpMethod') }
  const f4 = { endpointPath: eF('endpointPath'), bodyTemplate: eF('bodyTemplate') }
  const editableFlags = { ...f1, ...f2, ...f3, ...f4, groovyScript: eF('groovyScript') }
  const a = { ...g1, ...g2, ...g3, ...g4, ...g5, ...g6, ...g7, ...g8, ...g9, ...g10, ...g11 }
  const b = { ...g12, ...g13, ...g14, ...g15, ...g16, ...g17, ...g18, ...g19, ...g20, ...g21 }
  return { ...a, ...b, ...g22, ...g23, ...g24, ...g25, ...g26, editableFlags }
}
const UNV = new Set(w('connectionType endpointType connectorType'))
const pS = (r: Rec, id: S, v: U): WP =>
  editAt(fP(id, r)) && canDesc(r, fP(id, r)) ? bfp(SCHEMA, r, id, v) : []
const pK = (r: Rec, k: S, id: S, v: U): WP =>
  SCHEMA.fields.some((f) => f.id === id) ? pS(r, id, v) : pp(r, cP(r, k), v, v === undefined)
export const patchConnectorField = (r: Rec, k: S, v: U): WP => {
  const id = k === 'connectionKey' ? 'connectionName' : k
  return UNV.has(k) ? [] : pK(r, k, k === 'endpoint' || k === 'uri' ? 'endpointPath' : id, v)
}
const rowsAt = (r: Rec, k: ConnectorArrayKey) => recs(at(r, cP(r, k)))
export const patchConnectorArrayRow = (r: Rec, k: ConnectorArrayKey, i: N, patch: Rec): WP => {
  const [row, ri] = rowsAt(r, k)[i] ?? [undefined, -1]
  const mask = row && k === 'headers' && isMaskedServerSecret(row)
  return row
    ? Object.entries(patch).flatMap(([f, v]) => {
        const keep = v === undefined || v === MASKED_SERVER_SECRET_LABEL || v === row[f]
        return mask && f === 'value' && keep ? [] : pp(r, cP(r, k, ri, f), v, v === undefined)
      })
    : []
}
export function patchConnectorInsertRow(r: Rec, k: ConnectorArrayKey, row: Rec, pos?: N): WP {
  const [p, xs] = [cP(r, k), rowsAt(r, k)]
  const cur = at(r, p)
  const ok = canDesc(r, p) && (!rp(r, p).present || Array.isArray(cur))
  const n = Array.isArray(cur) ? cur.length : 0
  const idx = pos === undefined || pos >= xs.length ? n : (xs[Math.max(0, pos)]?.[1] ?? 0)
  return ok ? [...seed(r, p), { op: 'insert', path: p, index: idx, value: row }] : []
}
export const patchConnectorDeleteRow = (r: Rec, k: ConnectorArrayKey, i: N): WP =>
  rowsAt(r, k)[i] ? [{ op: 'delete', path: cP(r, k), index: rowsAt(r, k)[i]?.[1] ?? 0 }] : []
const moveRow = (r: Rec, k: ConnectorArrayKey, f: N, t: N): WP => {
  const [a, b] = [rowsAt(r, k)[f], rowsAt(r, k)[t]]
  return a && b && f !== t ? [{ op: 'move', path: cP(r, k), fromIndex: a[1], toIndex: b[1] }] : []
}
const rowOp = (r: Rec, k: ConnectorArrayKey, u: Exclude<RU, { op: 'move' }>): WP => {
  if (u.op === 'insert') {
    return patchConnectorInsertRow(r, k, u.row, u.index)
  }
  return u.op === 'update'
    ? patchConnectorArrayRow(r, k, u.index, u.patch)
    : patchConnectorDeleteRow(r, k, u.index)
}
const applyRows = (r: Rec, k: ConnectorArrayKey, u: RU): WP =>
  u.op === 'move' ? moveRow(r, k, u.fromIndex, u.toIndex) : rowOp(r, k, u)
const BODY_K = w('jsoncontentBody messageBody binaryBody jsoncontentMulti bodyTemplate')
const arrOr = (x: U): readonly U[] => (Array.isArray(x) ? (x as U[]) : [])
const textOrFile = (m: ConnectorBodyModeId, v: ConnectorEditorView) =>
  m === 'file' ? v.binaryBody : v.bodyTemplate
const bodyDef = (m: ConnectorBodyModeId, cur: U, v: ConnectorEditorView): U =>
  m === 'multipart' ? arrOr(cur) : textOrFile(m, v)
const bodySet = (r: Rec, flat: B, tk: S, p: Path, nv: U): WP =>
  flat && tk === 'bodyTemplate' ? pS(r, 'bodyTemplate', nv) : pp(r, p, nv)
export function patchConnectorBodyMode(r: Rec, m: ConnectorBodyModeId, val?: BV): WP {
  const v = readConnectorEditorModel(r)
  const bP = (k: S): Path => [...v.basePath, k]
  const bi = w('json text file multipart').indexOf(m)
  const tk = v.isFlat && bi >= 0 && bi < 2 ? rs(fP('bodyTemplate', r).at(-1)) : (BODY_K[bi] ?? '')
  const out: WP = BODY_K.flatMap((k) =>
    k !== tk && rp(r, bP(k)).present ? [{ op: 'clear', path: bP(k) }] : [],
  )
  const nv = tk ? (val ?? bodyDef(m, at(r, bP(tk)), v)) : undefined
  return [...out, ...(tk ? bodySet(r, v.isFlat, tk, bP(tk), nv) : [])]
}
export function patchConnectorFtpAction(r: Rec, next: ConnectorFtpActionId): WP {
  const v = readConnectorEditorModel(r)
  const pF = (k: S, val: U) => pp(r, cP(r, k), val)
  const [s, uT] = [next === 'send', /^(?:send|receive|recv|list)$/i.test(v.ftpType)]
  const listP = [...pF('ftpType', 'LIST'), ...(v.ftpSend ? pF('send', false) : [])]
  const xferP = [...pF('send', s), ...(uT ? pF('ftpType', s ? 'SEND' : 'RECEIVE') : [])]
  const nextP = next === 'list' ? listP : xferP
  return v.ftpAction === next ? [] : nextP
}
export const patchConnectorConnection = (r: Rec, name: S, useSec?: B): WP => [
  ...pS(r, 'connectionName', name),
  ...(useSec === undefined ? [] : pp(r, cP(r, 'useConnectionSecurity'), useSec)),
]
export const patchConnectorHttpMethod = (r: Rec, m: S): WP => pS(r, 'httpMethod', m)
type PathObj = Readonly<{ endpointPath?: S; appendPath?: S; segment?: RU }>
function patchPathObj(r: Rec, u: PathObj): WP {
  const cr = at(r, connBase(r))
  const ak = isRec(cr) && 'pathExt' in cr && !('appendPath' in cr) ? 'pathExt' : 'appendPath'
  const ep = u.endpointPath !== undefined ? pS(r, 'endpointPath', u.endpointPath) : []
  const ap = u.appendPath !== undefined ? pp(r, cP(r, ak), u.appendPath, u.appendPath === '') : []
  return [...ep, ...ap, ...(u.segment ? applyRows(r, 'pathing', u.segment) : [])]
}
export const patchConnectorPathing = (r: Rec, u: S | PathObj): WP =>
  typeof u === 'string' ? pS(r, 'endpointPath', u) : patchPathObj(r, u)
export const patchConnectorParameters = (r: Rec, u: RU): WP => applyRows(r, 'parameters', u)
export const patchConnectorHeaders = (r: Rec, u: RU): WP => applyRows(r, 'headers', u)
export const patchConnectorOutputs = (r: Rec, u: RU): WP => applyRows(r, 'outputs', u)
type OptK = 'includeResponseStatus' | 'outputToFile'
type FileK = 'fileOutputKeepTempFiles' | 'fileOutputOverwriteFile'
type RespU = Readonly<Partial<Record<OptK | FileK, B>> & { responseHeaders?: RU }>
export const patchConnectorResponseOptions = (r: Rec, u: RespU): WP => [
  ...Object.entries(u).flatMap(([k, v]) =>
    k === 'responseHeaders' || v === undefined ? [] : pp(r, cP(r, k), v),
  ),
  ...(u.responseHeaders ? applyRows(r, 'responseHeaders', u.responseHeaders) : []),
]
type ScriptU = Readonly<{ scriptLanguage?: S; groovyScript?: S; arrayColumns?: RU }>
export function patchConnectorResponseScript(r: Rec, u: ScriptU): WP {
  const [sl, g] = [u.scriptLanguage, u.groovyScript]
  const p1 = sl !== undefined ? pp(r, cP(r, 'scriptLanguage'), sl, sl === '') : []
  const p2 = g !== undefined ? pS(r, 'groovyScript', g || undefined) : []
  return [...p1, ...p2, ...(u.arrayColumns ? applyRows(r, 'arrayColumns', u.arrayColumns) : [])]
}
const REST_K =
  'httpMethod endpoint endpointPath uri pathing appendPath pathExt parameters headers jsoncontentBody messageBody bodyTemplate binaryBody jsoncontentMulti outputs includeResponseStatus responseHeaders outputToFile fileOutputKeepTempFiles fileOutputOverwriteFile scriptLanguage groovyScript arrayColumns'
const OA_K = 'openApiDefinition serviceDefinition operationId openApiOperation'
const DK = Object.fromEntries(
  `orchestration:endpointOMWObjectName endpoint inputFormat fireAndForget numberThreads inputs outputs|rest:${REST_K}|openApi:${OA_K} ${REST_K}|database:statement sqlStatement parameters resultColumns|ftp:ftpType send sourceFileName targetFileName useTempLocation removeFile csvHeaders`
    .split('|')
    .map((e) => e.split(':')),
) as Readonly<Record<ConnectorModeId, S>>
function discardArr(p: Path, arr: U[]): readonly [B, WP] {
  const xs = recs(arr)
  const del: WP = [...xs].reverse().map(([, i]) => ({ op: 'delete', path: p, index: i }))
  const ps: WP = xs.length === arr.length ? [{ op: 'clear', path: p }] : del
  return [xs.length > 0, xs.length > 0 ? ps : []]
}
const discardVal = (p: Path, v: U): readonly [B, WP] =>
  Array.isArray(v)
    ? discardArr(p, v)
    : [typeof v !== 'string' || v.trim() !== '', [{ op: 'clear', path: p }]]
const discardKey = (r: Rec, p: Path): readonly [B, WP] => {
  const cur = rp(r, p)
  return cur.present ? discardVal(p, cur.value) : [false, []]
}
export function planConnectorModeSwitch(r: Rec, nextMode: ConnectorModeId) {
  const v = readConnectorEditorModel(r)
  const [curL, nxtL] = [CONNECTOR_MODE_LABELS[v.mode], CONNECTOR_MODE_LABELS[nextMode]]
  const base = { currentMode: v.mode, nextMode, currentLabel: curL, nextLabel: nxtL }
  const skip = v.mode === nextMode || (v.mode === 'rest' && nextMode === 'openApi')
  const ks = skip ? [] : w(v.mode === 'openApi' && nextMode === 'rest' ? OA_K : DK[v.mode])
  const res = ks.map((k) => discardKey(r, [...v.basePath, k]))
  const pop = res.some(([hit]) => hit)
  const discardSummary = pop ? `${curL.replace(' service', '')} settings will be removed` : ''
  return { ...base, needsConfirmation: pop, discardSummary, patches: res.flatMap(([, ps]) => ps) }
}
