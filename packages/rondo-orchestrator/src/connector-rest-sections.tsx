import { css, type Handle, type RemixNode as RN } from 'remix/component'
import * as UI from '@tamesystems/rondo-ui'
import * as P from './component-editor-primitives.tsx'
import * as M from './connector-editor-model.ts'
import { GroovyCodeEditor } from './GroovyCodeEditor.tsx'
import { readWirePath, type WirePatch, type WirePathSegment } from './graph-ir.ts'

type S = string
type N = number
type B = boolean
type Rec = Readonly<Record<S, unknown>>
type O = UI.SelectOption
type BM = M.ConnectorBodyModeId
type St = ReturnType<typeof mkSt>
type Ctx = {
  raw: Rec
  v: M.ConnectorEditorView
  ro: B
  em: (xs: readonly WirePatch[]) => void
  st: St
}

export interface ConnectorRestSectionsProps {
  readonly rawSnapshot: Rec
  readonly view?: M.ConnectorEditorView | undefined
  readonly connectorMode?: 'rest' | 'openApi' | undefined
  readonly readOnly?: B | undefined
  readonly scriptRuntimeAvailability?: P.ScriptRuntimeAvailability | undefined
  readonly serviceDefinitionOptions?: readonly O[] | undefined
  readonly operationOptions?: readonly O[] | undefined
  readonly onSearchServiceDefinitions?: ((query: S) => Promise<readonly O[]>) | undefined
  readonly onSearchOperations?: ((query: S) => Promise<readonly O[]>) | undefined
  readonly onSelectOperation?: ((operationId: S) => void) | undefined
  readonly onPatchWire: (patches: readonly WirePatch[]) => void
}

const { Button: Btn, color: C, font, LookupField: Lf, requestRender, SegmentedControl: Seg } = UI
const { SelectField, StatusBadge, SwitchField: Sw, TextAreaField, TextField: Tf } = UI
const opt = (value: S, label?: S): O => ({ value, label: label || value })
const METHODS = 'GET POST PUT PATCH DELETE HEAD OPTIONS'.split(' ').map((v) => opt(v))
const LANGS = 'groovy:Groovy|jruby:JRuby|jython:Jython'.split('|').map((x) => x.split(':'))
const dict = (s: S) => Object.fromEntries(s.split(';;').map((x) => x.split('='))) as Rec
const BODY_SPEC = 'none:None|json:JSON|text:Text|file:File|multipart:Multipart'
const BODY_META = dict(
  'none=None|Send no request body;;json=JSON|Send a JSON payload in the request body;;text=Text|Send plain text in the request body;;file=File|Send a file as the request body;;multipart=Multipart|Send multiple named parts in the request body',
) as Readonly<Record<BM, S>>
const LIST_META = dict(
  'pathing=conn-path|No path segments yet|Add path segment|Remove path segment;;parameters=conn-param|No parameters yet|Add parameter|Remove parameter;;headers=conn-hdr|No headers yet|Add header|Remove header;;jsoncontentMulti=conn-multi|No multipart parts yet|Add part|Remove part;;outputs=conn-out|No response values kept yet|Add value|Remove value;;responseHeaders=conn-rhdr|No response headers kept yet|Add response header|Remove response header;;arrayColumns=conn-acol|No array columns yet|Add array column|Remove array column',
) as Readonly<Record<S, S>>
const mkSt = (rr: () => void) => ({
  closed: new Set<S>(),
  open: new Map<S, N>(),
  rep: new Set<N>(),
  b: [undefined, undefined] as [BM | undefined, BM | undefined],
  upd: (f: () => void) => ((f(), rr()), undefined),
})
const isRec = (v: unknown): v is Rec => v !== null && typeof v === 'object' && !Array.isArray(v)
const withSaved = (xs: readonly O[], s: S): readonly O[] =>
  s.trim() && !xs.some((o) => o.value === s.trim()) ? [...xs, opt(s.trim())] : xs
const langOpts = (saved: S, av?: P.ScriptRuntimeAvailability): readonly O[] => {
  const k = av?.status === 'known' ? av.installed : undefined
  const f = ([v = '', n = '']: S[]) =>
    opt(v, k && !k.includes(v as never) ? `${n} (not installed on this server)` : n)
  return withSaved(LANGS.map(f), saved)
}
const langName = (s: S) =>
  LANGS.find(([id]) => id === s.trim().toLowerCase())?.[1] ?? (s.trim() || 'Groovy')
const rowKey = (raw: Rec, path: readonly WirePathSegment[], prefs: S, fb: S): S => {
  const cur = readWirePath(raw, path).value
  return (isRec(cur) ? prefs.split(' ').find((k) => k in cur) : undefined) ?? fb
}
const defB = (on: B) =>
  on ? <StatusBadge tone="neutral" icon="info" label="From the definition" /> : null
const spn = (t: S, m?: ReturnType<typeof css>) => <span mix={m}>{t}</span>
const box = (m: ReturnType<typeof css>, ...xs: RN[]) => <div mix={m}>{xs}</div>
const lblBox = (l: S, ...xs: RN[]) => box(gap4Css, spn(l, lblCss), ...xs)
const tf = (id: S, label: S, value: S, disabled: B, onChange: (s: S) => void, hint?: S) => (
  <Tf {...{ id, label, value, disabled, hint, onChange }} />
)
const seg = <V extends S>(l: S, value: V, spec: S, disabled: B, onChange: (v: V) => void) => {
  const options = spec.split('|').map((x) => {
    const [v = '', label = ''] = x.split(':')
    return { value: v as V, label, disabled }
  })
  return <Seg {...{ role: 'group' as const, ariaLabel: l, value, options, onChange }} />
}
const sumRow = (main: S, sub?: S, badge?: RN, mono?: S) => {
  const xs = [spn(main), mono ? <code mix={monoCss}>{mono}</code> : null]
  return <span mix={fxCss}>{[...xs, sub ? spn(sub, subCss) : null, badge]}</span>
}
const cnt = (count: N, noun: S): P.InspectorFact => ({ count, noun })
const bodyFacts = (b: BM, n: N): readonly P.InspectorFact[] => {
  const lbl = BODY_META[b].split('|')[0] ?? ''
  if (b === 'none') {
    return []
  }
  return b === 'multipart' ? [lbl, cnt(n, 'part')] : [lbl]
}
const syncBody = (st: St, det: BM): BM => {
  const [body, last] = st.b
  const rst = last !== undefined && det !== last && det !== 'none' && det !== body
  st.b = [rst ? undefined : body, det]
  return st.b[0] ?? det
}
const noop = () => undefined
type Ed<R> = (r: R, i: N, u: (p: Rec) => void) => RN
type AS<R> = readonly [(r: R) => RN, Ed<R>, Rec, ((i: N, o: -1 | 1) => void)?]
function arrList<R>(
  c: Ctx,
  k: M.ConnectorArrayKey,
  rows: readonly R[],
  [sum, ed, blank, mv]: AS<R>,
): RN {
  const [id = '', emptyText = '', addLabel = '', removeLabel = ''] = (LIST_META[k] ?? '').split('|')
  const { raw, ro: readOnly, em, st } = c
  const setR = (i?: N) => st.upd(() => (i === undefined ? st.open.delete(k) : st.open.set(k, i)))
  const onRemove = (i: N) => {
    const cur = st.open.get(k)
    setR(cur !== undefined && cur !== i ? cur - Number(cur > i) : undefined)
    em(M.patchConnectorDeleteRow(raw, k, i))
  }
  const onAdd = () => ((setR(rows.length), em(M.patchConnectorInsertRow(raw, k, blank))), undefined)
  const onMove = mv ? (i: N, o: -1 | 1) => ((setR(i + o), mv(i, o)), undefined) : undefined
  const renderEditor = (r: R, i: N) => ed(r, i, (p) => em(M.patchConnectorArrayRow(raw, k, i, p)))
  const p1 = { id, rows, renderSummary: sum, renderEditor, emptyText, addLabel, removeLabel }
  const p2 = { readOnly, expandedIndex: st.open.get(k), onExpandedChange: setR }
  return P.renderRowList({ ...p1, ...p2, onAdd, onRemove, onMove })
}
function renderOpenApiBand(p: ConnectorRestSectionsProps, { raw, v, ro, em }: Ctx): RN {
  const cr = readWirePath(raw, v.basePath).value
  const pick = (a: S, b: S) => (isRec(cr) && a in cr && !(b in cr) ? a : b)
  const setF = (k: S) => (s: S) => em(M.patchConnectorField(raw, k, s.trim() || undefined))
  const dk = pick('serviceDefinition', 'openApiDefinition')
  const ok = pick('openApiOperation', 'operationId')
  const dP = { id: 'conn-oa-def', label: 'Service definition', value: v.serviceDefinition }
  const dOpts = withSaved(p.serviceDefinitionOptions ?? [], v.serviceDefinition)
  const oP = { id: 'conn-oa-op', label: 'Operation', value: v.operationId }
  const oOpts = withSaved(p.operationOptions ?? [], v.operationId)
  const onO = (s: S) => (setF(ok)(s), p.onSelectOperation?.(s))
  const [sD, sO] = [p.onSearchServiceDefinitions, p.onSearchOperations]
  const f1 = <Lf key="d" {...dP} options={dOpts} disabled={ro} onSearch={sD} onChange={setF(dk)} />
  const f2 = <Lf key="o" {...oP} options={oOpts} disabled={ro} onSearch={sO} onChange={onO} />
  return P.renderEditorTargetBand({ ariaLabel: 'OpenAPI service definition', children: [f1, f2] })
}
function renderRequestBody(c: Ctx): RN {
  const { raw, v, ro, em } = c
  const [mD, epD] = [ro || !v.editableFlags.httpMethod, ro || !v.editableFlags.endpointPath]
  const m1 = { id: 'conn-rest-method', label: 'Method', value: v.httpMethod, disabled: mD }
  const m2 = {
    options: withSaved(METHODS, v.httpMethod),
    placeholder: v.httpMethod ? undefined : 'Choose a method',
    onChange: (m: S) => em(M.patchConnectorHttpMethod(raw, m)),
  }
  const onEp = (endpointPath: S) => em(M.patchConnectorPathing(raw, { endpointPath }))
  const ep = tf('conn-rest-ep', 'Endpoint path', v.endpointPath, epD, onEp)
  const sum = (r: M.ConnectorParamView) => {
    const k = r.isLiteral ? 'Fixed value' : 'From a value'
    return sumRow(r.value || 'Untitled segment', k, defB(r.fromDefinition))
  }
  const ed = (r: M.ConnectorParamView, i: N, up: (p: Rec) => void) => {
    const sp = 'fixed:Fixed value|value:From a value'
    const onK = (n: 'fixed' | 'value') => up({ literal: n === 'fixed' })
    const sg = seg('Segment type', r.isLiteral ? 'fixed' : 'value', sp, ro, onK)
    const vF = tf(`conn-pv-${i}`, 'Value', r.value, ro, (value) => up({ value }))
    return [lblBox('Segment type', sg), vF]
  }
  const mv = (i: N, o: -1 | 1) =>
    em(M.patchConnectorPathing(raw, { segment: { op: 'move', fromIndex: i, toIndex: i + o } }))
  const pL = arrList(c, 'pathing', v.pathing, [sum, ed, { value: '', literal: true }, mv])
  const onA = (appendPath: S) => em(M.patchConnectorPathing(raw, { appendPath }))
  const aH = 'Appended after the base path and segments'
  const app = tf('conn-rest-append', 'Add to the path', v.appendPath, ro, onA, aH)
  const top = box(grid2Css, <SelectField {...m1} {...m2} />, ep)
  return box(col12Css, top, lblBox('Path segments', pL), app)
}
function kvList(c: Ctx, k: 'parameters' | 'jsoncontentMulti'): RN {
  const { raw, v, ro } = c
  const isM = k === 'jsoncontentMulti'
  const rows = isM ? v.multipartParts : v.parameters
  const [pre, noun] = isM ? ['conn-m', 'part'] : ['conn-p', 'parameter']
  const sum = (r: M.ConnectorParamView) => {
    const t = isM ? r.type || undefined : undefined
    return sumRow(r.name || `Unnamed ${noun}`, r.value, defB(r.fromDefinition), t)
  }
  const ed = (r: M.ConnectorParamView, i: N, up: (p: Rec) => void) => {
    const nk = isM ? 'name' : rowKey(raw, r.wirePath, 'name key parameter', 'key')
    const vk = isM ? 'value' : rowKey(raw, r.wirePath, 'value defaultValue input', 'value')
    const f1 = tf(`${pre}n-${i}`, 'Name', r.name, ro, (s) => up({ [nk]: s }))
    const f2 = tf(`${pre}v-${i}`, 'Value', r.value, ro, (s) => up({ [vk]: s }))
    return [f1, f2, isM ? tf(`${pre}t-${i}`, 'Type', r.type, ro, (type) => up({ type })) : null]
  }
  return arrList(c, k, rows, [sum, ed, isM ? { name: '', value: '' } : { key: '', value: '' }])
}
function renderHeadersBody(c: Ctx): RN {
  const { raw, v, ro, st } = c
  const sum = (h: M.ConnectorHeaderView) => {
    const val = h.isMasked ? M.MASKED_SERVER_SECRET_LABEL : h.value
    return sumRow(h.key || 'Unnamed header', val, defB(h.fromDefinition))
  }
  const ed = (h: M.ConnectorHeaderView, i: N, up: (p: Rec) => void) => {
    const kk = rowKey(raw, h.wirePath, 'key name', 'key')
    const nameF = tf(`conn-hk-${i}`, 'Name', h.key, ro, (s) => up({ [kk]: s }))
    if (h.isMasked && !st.rep.has(h.rawIndex)) {
      const mH = 'Kept untouched on the server unless replaced'
      const mTf = tf(`conn-hv-${i}`, 'Value', M.MASKED_SERVER_SECRET_LABEL, true, noop, mH)
      const onP = () => st.upd(() => st.rep.add(h.rawIndex))
      const bP = { variant: 'secondary' as const, size: 'sm' as const, onPress: onP }
      return [nameF, box(gap4Css, mTf, ro ? null : <Btn {...bP}>Replace value</Btn>)]
    }
    if (h.isMasked) {
      const rr = readWirePath(raw, h.wirePath).value
      const clr = isRec(rr) && rr['masked'] === true ? { masked: undefined } : {}
      const onR = (s: S) => {
        if (s.trim() && s !== M.MASKED_SERVER_SECRET_LABEL) {
          st.rep.delete(h.rawIndex)
          up({ ...clr, value: s })
        }
      }
      const rH = 'Enter a replacement value to overwrite the server secret'
      const p1 = { id: `conn-hv-${i}`, label: 'New value', type: 'password' as const, value: '' }
      return [nameF, <Tf {...p1} disabled={ro} hint={rH} onChange={onR} />]
    }
    return [nameF, tf(`conn-hv-${i}`, 'Value', h.value, ro, (value) => up({ value }))]
  }
  return arrList(c, 'headers', v.headers, [sum, ed, { key: '', value: '' }])
}
function renderBodySection(c: Ctx, bMode: BM): RN {
  const { raw, v, ro, em, st } = c
  const dis = ro || !v.editableFlags.bodyTemplate
  const onM = (n: BM) => (st.upd(() => (st.b[0] = n)), em(M.patchConnectorBodyMode(raw, n)))
  const sg = seg<BM>('Body type', bMode, BODY_SPEC, dis, onM)
  let editor: RN = null
  if (bMode === 'json' || bMode === 'text') {
    const label = bMode === 'json' ? 'JSON body' : 'Text body'
    const p1 = { id: 'conn-body-text', label, rows: 6, value: v.bodyTemplate, disabled: dis }
    const onC = (s: S) => em(M.patchConnectorBodyMode(raw, bMode, s))
    editor = <div mix={monoTaCss}>{<TextAreaField {...p1} onChange={onC} />}</div>
  } else if (bMode === 'file') {
    const fH = 'Variable or file name to send in the request body'
    const onC = (s: S) => em(M.patchConnectorBodyMode(raw, 'file', s))
    editor = tf('conn-body-file', 'File value', v.binaryBody, ro, onC, fH)
  } else if (bMode === 'multipart') {
    editor = kvList(c, 'jsoncontentMulti')
  }
  const hint = BODY_META[bMode].split('|')[1] ?? ''
  return box(col12Css, box(gap4Css, sg, <p mix={subCss}>{hint}</p>), editor)
}
function outList(c: Ctx, k: 'outputs' | 'responseHeaders' | 'arrayColumns', pre: S, lbl: S): RN {
  const { v, ro } = c
  const sum = (o: M.ConnectorOutputView) => {
    const main = o.output || `Unnamed ${lbl.toLowerCase()}`
    const sub = o.variableName ? `as ${o.variableName}` : ''
    return sumRow(main, sub, null, o.headerColumn || undefined)
  }
  const ed = (o: M.ConnectorOutputView, i: N, up: (p: Rec) => void) => {
    const f1 = tf(`${pre}-o-${i}`, lbl, o.output, ro, (output) => up({ output }))
    const f2 = tf(`${pre}-v-${i}`, 'Save as', o.variableName, ro, (vN) => up({ variableName: vN }))
    const onH = (headerColumn: S) => up({ headerColumn })
    const f3 =
      k === 'outputs' ? tf(`${pre}-c-${i}`, 'Header column', o.headerColumn, ro, onH) : null
    return [f1, f2, f3]
  }
  const b0 = { output: '', variableName: '' }
  return arrList(c, k, v[k], [sum, ed, k === 'outputs' ? { ...b0, headerColumn: '' } : b0])
}
function renderResponseBody(c: Ctx): RN {
  const { raw, v, ro, em } = c
  type RK = keyof Omit<Parameters<typeof M.patchConnectorResponseOptions>[1], 'responseHeaders'>
  const oSw = (id: S, label: S, k: RK) => {
    const onChange = (b: B) => em(M.patchConnectorResponseOptions(raw, { [k]: b }))
    return <Sw {...{ id, label, checked: v[k] === true, disabled: ro, onChange }} />
  }
  const oL = lblBox('Values to keep', outList(c, 'outputs', 'conn-o', 'Value'))
  const hL = lblBox('Response headers to keep', outList(c, 'responseHeaders', 'conn-rh', 'Header'))
  const s1 = oSw('conn-rs', 'Keep the status code', 'includeResponseStatus')
  const s2 = oSw('conn-of', 'Save the response to a file', 'outputToFile')
  const kS = oSw('conn-kt', 'Keep temporary files', 'fileOutputKeepTempFiles')
  const wS = oSw('conn-ow', 'Overwrite existing files', 'fileOutputOverwriteFile')
  return box(col12Css, oL, s1, hL, s2, v.outputToFile === true ? box(col8Css, kS, wS) : null)
}
function renderScriptBody(p: ConnectorRestSectionsProps, c: Ctx): RN {
  const { raw, v, ro, em } = c
  const av = p.scriptRuntimeAvailability
  const notice = P.renderScriptRuntimeNotice(v.scriptLanguage || undefined, av)
  const onL = (scriptLanguage: S) => em(M.patchConnectorResponseScript(raw, { scriptLanguage }))
  const l1 = { id: 'conn-rest-script-lang', label: 'Language', value: v.scriptLanguage || 'groovy' }
  const l2 = { options: langOpts(v.scriptLanguage, av), disabled: ro, onChange: onL }
  const canC = !ro && v.editableFlags.groovyScript
  const onC = (groovyScript: S) =>
    canC ? em(M.patchConnectorResponseScript(raw, { groovyScript })) : undefined
  const c1 = { id: 'conn-rest-groovy-script', mode: 'custom_request' as const }
  const c2 = { label: 'Response script', value: v.groovyScript, onChange: onC }
  const ed = <GroovyCodeEditor {...c1} {...c2} />
  const acL = lblBox('Array columns', outList(c, 'arrayColumns', 'conn-ac', 'Column'))
  return box(col12Css, notice, <SelectField {...l1} {...l2} />, ed, acL)
}
function ConnectorRestSections(h: Handle<ConnectorRestSectionsProps>) {
  const st = mkSt(() => requestRender(h))
  return () => {
    const p = h.props
    const [raw, ro] = [p.rawSnapshot, p.readOnly === true]
    const v = p.view ?? M.readConnectorEditorModel(raw)
    const isOa = (p.connectorMode ?? (v.mode === 'openApi' ? 'openApi' : 'rest')) === 'openApi'
    const c: Ctx = { raw, v, ro, em: (xs) => (xs.length > 0 ? p.onPatchWire(xs) : undefined), st }
    const bMode = syncBody(st, v.bodyMode)
    const sec = (k: S, title: S, summary: readonly P.InspectorFact[], body: RN) => {
      const onToggle = () =>
        st.upd(() => (st.closed.has(k) ? st.closed.delete(k) : st.closed.add(k)))
      const cfg = { id: `conn-rest-${k}`, title, summary, expanded: !st.closed.has(k) }
      return P.renderInspectorSection({ ...cfg, onToggle, body })
    }
    const r1 = [cnt(v.outputs.length, 'value'), cnt(v.responseHeaders.length, 'header')]
    const r2 = [v.includeResponseStatus ? 'Status code' : '', v.outputToFile ? 'Saves to file' : '']
    const s1 = v.groovyScript.trim() ? langName(v.scriptLanguage) : ''
    const sSum: readonly P.InspectorFact[] = [s1, cnt(v.arrayColumns.length, 'column')]
    const [pS, hS] = [[cnt(v.parameters.length, 'parameter')], [cnt(v.headers.length, 'header')]]
    const reqS: readonly P.InspectorFact[] = [v.httpMethod, cnt(v.pathing.length, 'segment')]
    const secs = [
      sec('request', 'Request', reqS, renderRequestBody(c)),
      sec('parameters', 'Parameters', pS, kvList(c, 'parameters')),
      sec('headers', 'Headers', hS, renderHeadersBody(c)),
      sec('body', 'Body', bodyFacts(bMode, v.multipartParts.length), renderBodySection(c, bMode)),
      sec('response', 'Response', [...r1, ...r2], renderResponseBody(c)),
      sec('script', 'Response script', sSum, renderScriptBody(p, c)),
    ]
    const body = [isOa ? renderOpenApiBand(p, c) : null, <div>{secs}</div>]
    return <div {...{ 'data-connector-rest-sections': '', mix: col12Css }}>{body}</div>
  }
}

/** REST service and OpenAPI service sections of the §6.5 Connector editor. */
export const renderConnectorRestSections = (p: ConnectorRestSectionsProps): RN => (
  <ConnectorRestSections {...p} />
)

const g1 = { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', minWidth: 0 } as const
const cols2 = 'repeat(auto-fit, minmax(180px, 1fr))'
const col = (gap: S) => css({ ...g1, gap })
const [col12Css, col8Css, gap4Css] = [col('12px'), col('8px'), col('4px')]
const grid2Css = css({ ...g1, gridTemplateColumns: cols2, gap: '8px' })
const fxCss = css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' })
const lblCss = css({ fontSize: UI.typeScale.xs, fontWeight: 600, color: C.textSecondary })
const subCss = css({ margin: 0, fontSize: UI.typeScale.xs, color: C.textSecondary })
const monoCss = css({ fontFamily: font.mono, fontSize: UI.typeScale.xxs, color: C.textSecondary })
const monoTaCss = css({ '& textarea': { fontFamily: font.mono } })
