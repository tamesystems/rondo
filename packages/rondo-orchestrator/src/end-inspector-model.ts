import type { SelectOptionGroup } from '@tamesystems/rondo-ui'

import * as IR from './graph-ir.ts'
import type { InspectorOption } from './inspector-primitives.tsx'
import { collectStartStepValues } from './start-inspector-model.ts'

type U = unknown
type Rec = Record<string, U>
type Path = readonly IR.WirePathSegment[]
type Doc = IR.OrchestrationDocument
type DT = IR.OrchestrationDataType
type WP = IR.WirePatch
type Named = { readonly name: string; readonly type: DT }
type RKind = 'system' | 'inputs' | 'variables'
type GKind = RKind | 'step' | 'outputs' | 'missing'

export type EndCheckState = 'checked' | 'indeterminate' | 'unchecked'
export const CONFIRMED_GRID_OPTION_KEYS = [
  'rowsOnly',
  'outputToFile',
  'outputFileName',
  'outputType',
  'csvDelimiter',
  'keepTempFiles',
  'overwriteFile',
  'removeRowsetFromResponse',
] as const
type GKey = (typeof CONFIRMED_GRID_OPTION_KEYS)[number]
export type EndGridOptions = Partial<Record<GKey, boolean | string | undefined>>
export type EndOutputRow = ReturnType<typeof mkR>
type Rows = readonly EndOutputRow[]
export type EndOutputGrid = ReturnType<typeof gridsOf>[number]
export type EndOutputForm = ReturnType<typeof formsOf>[number]
export interface EndOutputGroup {
  readonly kind: GKind
  readonly title: string
  readonly stepId?: string | undefined
  readonly stepTypeLabel?: string | undefined
  readonly fireAndForget?: boolean | undefined
  readonly rows: Rows
  readonly forms: readonly EndOutputForm[]
  readonly grids: readonly EndOutputGrid[]
  readonly checkState: EndCheckState
}
export type EndOutputsTree = ReturnType<typeof buildEndOutputsTree>
export type EndOutputContainer = EndOutputGroup | EndOutputForm | EndOutputGrid
type Box = EndOutputContainer

/** Single-source option registry for all 5 End inspector sections (§4.1–§4.5). */
export const END_OPTIONS: readonly InspectorOption[] = [
  'outputs|Outputs|Outputs|outputs|outputMappings formOutputMappings gridOutputMappings ruleOutputMapping systemValuesToOutputMappings inputsToOutputMappings variablesToOutputMappings exampleOutput|Values returned in the orchestration response',
  'null-date|Outputs|Return empty dates as text|nullDateAsString|empty dates|Sends an empty date as "" instead of null',
  "grid-rows-only|Outputs|Return rows only|gridOutputMappings[].rowsOnly|grid rowset|Leaves out the grid's summary and paging details",
  'grid-output-to-file|Outputs|Save the rows to a file|gridOutputMappings[].outputToFile|grid outputFileName outputType csvDelimiter keepTempFiles overwriteFile removeRowsetFromResponse',
  'assertions|Assertions|Assertions|assertions|test check datePlusMinus dateQty dateType|Checks the response when this orchestration is tested. A failed assertion marks the test as failed',
  'output-script-lang|Output script|Language|scriptLanguage|Groovy JRuby Jython manipulate outputs|Runs on the server after the last step and can reshape the response before it is returned',
  'output-script-body|Output script|Output script|groovyOutputScript|manipulate outputs script outputScript',
  'msg-success|Response messages|Include a success message|includeMessage|message custom messages|Shown when every step succeeds',
  'msg-warning|Response messages|Include a warning message|includeWarningMessage|warningMessage|Leave blank to use the warning JD Edwards generates',
  'msg-error|Response messages|Include an error message|includeErrorMessage|errorMessage|Leave blank to use the error JD Edwards generates',
  'resp-status|Response messages|Status|includeStatus|response status',
  'resp-timestamp|Response messages|Timestamp|includeTimestamp|response timestamp',
  'resp-exec-time|Response messages|Server run time|includeExecutionTime|execution time duration',
  'file-response-type|File output|Response type|fileOutput|JSON Single file ZIP isZipOutput useResponseBytes orchOutputFiles includeJSONOutputFile|Callers receive the outputs as JSON',
].map((line) => {
  const [id = '', section = '', label = '', wirePath = '', kw = '', hint] = line.split('|')
  return { id: `end-${id}`, section, label, hint, keywords: kw.split(' '), wirePath }
})

const { formatWirePath: fmtP, readWirePath: readP, ORCHESTRATION_SYSTEM_VALUES: SYS } = IR
const TYPES = new Map<string, string>(IR.ORCHESTRATION_INPUT_TYPES.map((o) => [o.value, o.label]))
const S1: Rec = { Numeric: 0, Boolean: false, Date: '2026-01-01', Array: [], Object: {} }
const SAMP: Rec = { ...S1, File: 'example.dat' }
const OV: Rec = { Attachment: 'Attachments', Custom: 'Custom request', Unknown: 'Step' }
const low = (_: string, a: string, b: string) => `${a} ${b.toLowerCase()}`
const stepLbl = (t: IR.OrchestrationStepType) =>
  (OV[t] as string) ?? t.replaceAll(/([a-z])([A-Z])/g, low)
const isRec = (v: U): v is Rec => v !== null && typeof v === 'object' && !Array.isArray(v)
const str = (r: Readonly<Rec>, k: string) => (typeof r[k] === 'string' ? r[k].trim() : '')
const recs = (v: U) =>
  (Array.isArray(v) ? v : []).flatMap((x, i): [Rec, number][] => (isRec(x) ? [[x, i]] : []))
const setP = (path: Path, value: U): WP => ({ op: 'set', path, value })
const insP = (path: Path, index: number, value: U): WP => ({ op: 'insert', path, index, value })
const delP = (path: Path, index: number): WP => ({ op: 'delete', path, index })
const json = (v: U) => JSON.stringify(v, null, 2)
function normT(v: U): DT {
  const s = typeof v === 'string' ? v.trim() : ''
  const fb: DT = s.startsWith('Date - ') ? 'Date' : 'Unknown'
  return !s || TYPES.has(s) ? ((s || 'String') as DT) : fb
}
const vRow = ([v]: [Rec, number]): Named[] => {
  const name = str(v, 'name') || str(v, 'variableName')
  return name ? [{ name, type: normT(v['type']) }] : []
}
const rawVars = (raw: Readonly<Rec>): Named[] => recs(raw['variableTypes']).flatMap(vRow)
const wireOf = (r: EndOutputRow): Rec => {
  const b: Rec = { id: r.fieldId, name: r.outputName || r.fieldId }
  return r.type === 'Unknown' ? b : { ...b, type: r.type }
}
const gCols = (gs: readonly EndOutputGrid[]) => gs.flatMap((g) => g.columns)
const ownRows = (c: EndOutputGroup | EndOutputForm) =>
  'fields' in c ? c.fields : [...c.rows, ...c.forms.flatMap(rowsOf)]
const rowsOf = (c: Box): EndOutputRow[] =>
  'columns' in c ? [...c.columns] : [...ownRows(c), ...gCols(c.grids)]
const allSteps = (d: Doc) => {
  const out: IR.OrchestrationStepNode[] = []
  IR.walkOrchestrationSteps(d.steps, (s) => out.push(s))
  return out
}
/** Computes tri-state checkbox status for any list of leaf output rows. */
export function groupCheckState(rows: readonly { readonly returned: boolean }[]): EndCheckState {
  const n = rows.filter((r) => r.returned).length
  const nonZero: EndCheckState = n === rows.length ? 'checked' : 'indeterminate'
  return n === 0 ? 'unchecked' : nonZero
}
type GEx = Partial<EndOutputGroup>
const mkG = (kind: GKind, title: string, rows: Rows, ex?: GEx): EndOutputGroup => {
  const b = { kind, title, rows, forms: [], grids: [], checkState: groupCheckState(rows) }
  return { ...b, ...ex }
}
function mkR(f: string, o: string, type: DT, tp: Path, wp?: Path, nk = 'name', rule?: boolean) {
  const b = { fieldId: f, outputName: o, type, returned: !!wp, missingSource: false, wirePath: wp }
  return { ...b, targetPath: tp, isRuleMapping: rule, nameKey: nk }
}
const NKEYS = ['name', 'outputName', 'variableName', 'alias'] as const
function mapRow(item: Rec, tp: Path, idx?: number, rule?: boolean): EndOutputRow[] {
  const nk = NKEYS.find((k) => str(item, k) !== '') ?? 'name'
  const [fid, out] = [str(item, 'id') || str(item, nk), str(item, nk) || str(item, 'id')]
  const wp = idx === undefined ? tp : [...tp, idx]
  return fid || out ? [mkR(fid, out, normT(item['type']), tp, wp, nk, rule)] : []
}
const mapRows = (v: U, p: Path) => recs(v).flatMap(([x, i]) => mapRow(x, p, i))
const okOpt = (v: U) => typeof v === 'boolean' || typeof v === 'string'
const gridsOf = (raw: U, base: Path) =>
  recs(raw).map(([g, gi]) => {
    const gridPath: Path = [...base, 'gridOutputMappings', gi]
    const columns = mapRows(g['outputMappings'], [...gridPath, 'outputMappings'])
    const kv = CONFIRMED_GRID_OPTION_KEYS.flatMap((k) => (okOpt(g[k]) ? [[k, g[k]]] : []))
    const options = Object.fromEntries(kv) as EndGridOptions
    const wireName = str(g, 'name') || undefined
    const title = wireName || str(g, 'title') || `Grid ${gi + 1}`
    return { title, wireName, gridPath, options, columns, checkState: groupCheckState(columns) }
  })
const formsOf = (raw: U, omP: Path) =>
  recs(raw).flatMap(([f, fi]) => {
    const formPath: Path = [...omP, 'formOutputMappings', fi]
    const fields = mapRows(f['outputMappings'], [...formPath, 'outputMappings'])
    const grids = gridsOf(f['gridOutputMappings'], formPath)
    const formIndex = typeof f['formIndex'] === 'number' ? f['formIndex'] : fi
    const title = str(f, 'name') || str(f, 'formTitle') || `Form ${formIndex}`
    const checkState = groupCheckState([...fields, ...gCols(grids)])
    const item = { formIndex, title, formPath, fields, grids, checkState }
    return fields.length || grids.length ? [item] : []
  })
function buildRoot(k: RKind, t: string, wk: string, cands: readonly Named[], raw: Readonly<Rec>) {
  const [tp, list, used]: [Path, [Rec, number][], Set<number>] = [[wk], recs(raw[wk]), new Set()]
  const eq = (x: Rec, fid: string) => str(x, 'id') === fid || str(x, 'name') === fid
  const rows = cands.map(({ name: fid, type }) => {
    const hit = list.find(([x, j]) => !used.has(j) && eq(x, fid))
    const m = hit ? mapRow(hit[0], tp, hit[1])[0] : undefined
    return m && hit ? (used.add(hit[1]), { ...m, fieldId: fid }) : mkR(fid, fid, type, tp)
  })
  const rest = list.flatMap(([x, i]) => (used.has(i) ? [] : mapRow(x, tp, i)))
  return rows.length || rest.length ? mkG(k, t, [...rows, ...rest]) : undefined
}
function walkRaw(list: U, base: Path, out: [Rec, Path][] = []): [Rec, Path][] {
  for (const [x, i] of recs(list)) {
    const p = [...base, i]
    out.push([x, p])
    walkRaw(x['trueActions'], [...p, 'trueActions'], out)
    walkRaw(x['falseActions'], [...p, 'falseActions'], out)
  }
  return out
}
function buildStep(s: IR.OrchestrationStepNode, sRaw: Rec, sPath: Path) {
  const meta = { stepId: s.id, stepTypeLabel: stepLbl(s.type) }
  if (sRaw['fireAndForget'] === true) {
    const group = mkG('step', s.name, [], { ...meta, fireAndForget: true })
    return { group, f: [] as string[], fire: true }
  }
  const [om, omP] = [sRaw['outputMappings'], [...sPath, 'outputMappings'] as Path]
  const rObj = isRec(om) ? om : {}
  const omT: Path = Array.isArray(om) ? omP : [...omP, 'outputMappings']
  const rRaw = rObj['ruleOutputMapping']
  const rule = isRec(rRaw) ? mapRow(rRaw, [...omP, 'ruleOutputMapping'], undefined, true) : []
  const rows = [...mapRows(Array.isArray(om) ? om : rObj['outputMappings'], omT), ...rule]
  const forms = formsOf(rObj['formOutputMappings'], omP)
  const grids = gridsOf(rObj['gridOutputMappings'], omP)
  const leaf = [...rows, ...forms.flatMap(rowsOf), ...gCols(grids)]
  const ex = { ...meta, forms, grids, checkState: groupCheckState(leaf) }
  const group = leaf.length || grids.length ? mkG('step', s.name, rows, ex) : undefined
  return { group, f: leaf.flatMap((r) => [r.fieldId, r.outputName]), fire: false }
}
/** Builds the native End -> Outputs tree without inventing mappings on empty steps. */
export function buildEndOutputsTree(doc: Doc) {
  const [raw, vars] = [doc.rawSnapshot, rawVars(doc.rawSnapshot)]
  const sk = Array.isArray(raw['orchestrationSteps']) ? 'orchestrationSteps' : 'steps'
  const rawS = walkRaw(raw[sk], [sk])
  const info = new Map<string, { fire: boolean; f: Set<string> }>()
  const sc = (p: string, xs: readonly Named[]) => xs.flatMap((x) => [x.name, p + x.name])
  const s0 = [...sc('inputs.', doc.inputs), ...sc('variables.', vars)]
  const known = new Set([...s0, ...sc('systemValues.', SYS)])
  const stepGs = allSteps(doc).flatMap((s, i) => {
    const b = buildStep(s, rawS[i]?.[0] ?? s.extra, rawS[i]?.[1] ?? [sk, i])
    const entry = { fire: b.fire, f: new Set(b.f) }
    b.f.forEach((f) => known.add(f))
    ;[s.id, s.name, s.udoName ?? ''].forEach((r) => r && info.set(r, entry))
    return b.group ? [b.group] : []
  })
  const ok = Array.isArray(raw['outputs']) ? 'outputs' : 'outputMappings'
  const rootOut = recs(raw[ok]).flatMap(([x, i]) => {
    const [b, src] = [mapRow(x, [ok], i)[0], str(x, 'source') || str(x, 'returnControlID')]
    const d = src.indexOf('.')
    const [st, t] = [info.get(d > 0 ? src.slice(0, d) : src), d > 0 ? src.slice(d + 1) : '']
    const okSrc = !src || known.has(src) || (!!st && !st.fire && (!t || !st.f.size || st.f.has(t)))
    return b ? [{ ...b, fieldId: src || b.fieldId, missingSource: !okSrc }] : []
  })
  const rg = (k: RKind, t: string, wk: string, c: readonly Named[]) => buildRoot(k, t, wk, c, raw)
  const [vR, mR] = [rootOut.filter((r) => !r.missingSource), rootOut.filter((r) => r.missingSource)]
  const inG = rg('inputs', 'Inputs', 'inputsToOutputMappings', doc.inputs)
  const varG = rg('variables', 'Variables', 'variablesToOutputMappings', vars)
  const oG = vR.length ? mkG('outputs', 'Outputs', vR) : undefined
  const mG = mR.length ? mkG('missing', 'Missing sources', mR) : undefined
  const body = [inG, varG, ...stepGs, oG, mG].filter((g): g is EndOutputGroup => !!g)
  const sysK = 'systemValuesToOutputMappings'
  const sysG = recs(raw[sysK]).length || body.length ? rg('system', 'System values', sysK, SYS) : 0
  const groups = sysG ? [sysG, ...body] : body
  const all = groups.flatMap(rowsOf)
  const returnedCount = all.filter((r) => r.returned).length
  const missingCount = all.filter((r) => r.missingSource).length
  return { groups, returnedCount, missingCount, nullDateAsString: raw['nullDateAsString'] === true }
}
const isNum = (n: U): n is number => typeof n === 'number'
function patchRows(doc: Doc, rows: Rows, ret: boolean): readonly WP[] {
  const diff = rows.filter((x) => x.returned !== ret)
  const ruleP = (r: EndOutputRow) => setP(r.targetPath, ret ? wireOf(r) : {})
  const ps: WP[] = diff.filter((r) => r.isRuleMapping).map(ruleP)
  const byP = new Map<string, EndOutputRow[]>()
  for (const r of diff.filter((x) => !x.isRuleMapping)) {
    const k = fmtP(r.targetPath)
    byP.set(k, [...(byP.get(k) ?? []), r])
  }
  for (const grp of byP.values()) {
    const path = grp[0]?.targetPath ?? []
    const cur = readP(doc.rawSnapshot, path).value
    if (ret) {
      const [n, w] = [Array.isArray(cur) ? cur.length : -1, grp.map(wireOf)]
      ps.push(...(n >= 0 ? w.map((v, o) => insP(path, n + o, v)) : [setP(path, w)]))
    } else {
      const idxs = grp.map((r) => r.wirePath?.at(-1)).filter(isNum)
      ps.push(...idxs.sort((a, b) => b - a).map((i) => delP(path, i)))
    }
  }
  return ps
}
export const patchToggleOutputRow = (d: Doc, r: EndOutputRow, on: boolean) => patchRows(d, [r], on)
export const patchToggleOutputGroup = (d: Doc, c: Box, on: boolean) => patchRows(d, rowsOf(c), on)
export const patchRemoveOutput = (d: Doc, r: EndOutputRow) => patchRows(d, [r], false)
export function patchRenameOutput(_d: Doc, r: EndOutputRow, next: string): WP[] {
  const [v, wp] = [next.trim() || r.fieldId, r.wirePath]
  return r.returned && wp && v !== r.outputName ? [setP([...wp, r.nameKey], v)] : []
}
export const patchNullDateAsString = (d: Doc, on: boolean): WP[] =>
  d.rawSnapshot['nullDateAsString'] === on ? [] : [setP(['nullDateAsString'], on)]
export function patchGridOptions(doc: Doc, gp: Path, up: Partial<EndGridOptions>): WP[] {
  const g = readP(doc.rawSnapshot, gp)
  const keys = g.present && isRec(g.value) ? CONFIRMED_GRID_OPTION_KEYS : []
  const emit = (k: GKey): WP[] => {
    const [val, path] = [up[k], [...gp, k]]
    const cur = readP(doc.rawSnapshot, path)
    const clr: WP[] = cur.present ? [{ op: 'clear', path }] : []
    const upd: WP[] = !cur.present || cur.value !== val ? [setP(path, val)] : []
    return val === undefined ? clr : upd
  }
  return keys.filter((k) => Object.hasOwn(up, k)).flatMap(emit)
}
const pairOf = (r: EndOutputRow) => [r.outputName, SAMP[r.type] ?? 'string'] as const
const toObj = (rs: Rows) => Object.fromEntries(rs.filter((r) => r.returned).map(pairOf))
export function buildExampleResponse(doc: Doc): string {
  const saved = doc.rawSnapshot['exampleOutput']
  if (typeof saved === 'string' && saved.trim()) {
    try {
      return json(JSON.parse(saved))
    } catch {
      return saved.trim()
    }
  }
  if (saved && typeof saved === 'object') {
    return json(saved)
  }
  const out: Rec = {}
  for (const g of buildEndOutputsTree(doc).groups.filter((x) => x.kind !== 'missing')) {
    Object.assign(out, toObj([...g.rows, ...g.forms.flatMap((f) => f.fields)]))
    for (const gr of [...g.forms.flatMap((f) => f.grids), ...g.grids]) {
      const cs = gr.options.removeRowsetFromResponse ? {} : toObj(gr.columns)
      Object.assign(out, gr.wireName && Object.keys(cs).length ? { [gr.wireName]: [cs] } : cs)
    }
  }
  return json(out)
}
const toOpt = (x: Named) => ({ value: x.name, label: `${x.name} (${TYPES.get(x.type) ?? x.type})` })
export function collectEndValuePickerGroups(doc: Doc): readonly SelectOptionGroup[] {
  const fIds = allSteps(doc).flatMap((s) => (s.extra['fireAndForget'] === true ? [s.id] : []))
  const fire = new Set(fIds)
  const grp = (label: string, xs: readonly Named[]) => {
    const s = new Set<string>()
    const u = xs.filter((x) => x.name && !s.has(x.name) && !!s.add(x.name))
    return { label, options: u.map(toOpt) }
  }
  const stepVals = collectStartStepValues(doc).filter((v) => !fire.has(v.stepId))
  return [
    grp('Inputs', doc.inputs),
    grp('Variables', rawVars(doc.rawSnapshot)),
    grp('Values from earlier steps', stepVals),
    grp('System values', SYS),
  ].filter((g) => g.options.length > 0)
}
