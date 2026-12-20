import { css, type RemixNode } from 'remix/component'
import * as UI from '@tamesystems/rondo-ui'

import * as IR from './graph-ir.ts'
import * as P from './inspector-primitives.tsx'

export interface StartFilesVarsProps {
  readonly doc: IR.OrchestrationDocument
  readonly readOnly: boolean
  readonly filterQuery?: string | undefined
  readonly expandedFileIndex?: number | undefined
  readonly onExpandedFileChange: (index: number | undefined) => void
  readonly onPatchWire: (patches: readonly IR.WirePatch[]) => void
}

const KEEP_HINT = 'Leaves uploaded files on the server after the run'
const PAT_HINT = 'Use * to match any characters, for example *.csv'
const VAR_HINT = 'A variable later steps can read'
const VARS_NOTE = "Variables are kept as saved from Oracle's Studio and are read-only here"
const fOpt = (s: string, label: string, k: string, kw = '', hint?: string) => ({
  id: `start-files-${s}`,
  section: 'Files',
  label,
  wirePath: `fileInput.${k}`,
  keywords: kw ? kw.split(' ') : [],
  hint,
})
const O = {
  ow: fOpt('overwrite', 'Overwrite existing files', 'overwriteFile'),
  kt: fOpt('keep-temp', 'Keep temporary files', 'keepTempFiles', 'temporary', KEEP_HINT),
  rq: fOpt('required', 'Files are required', 'fileInputsRequired'),
  an: fOpt('array-name', 'Array name', 'arrayName'),
  ct: fOpt('array-content-type', 'Content type', 'arrayContentType', 'mime'),
  fl: fOpt('list', 'Files list', 'fileList', 'fileNamePattern contentType variableName', PAT_HINT),
  vr: {
    id: 'start-variables',
    section: 'Variables',
    label: 'Variables',
    hint: VARS_NOTE,
    keywords: ['variableTypes', 'variable', 'default'],
    wirePath: 'variableTypes',
  },
} as const

/** Option registry entries for Start inspector Files and Variables sections. */
export const START_FILES_VARS_OPTIONS: readonly P.InspectorOption[] = Object.values(O)

const MIME_CSV =
  ',Any|application/octet-stream,Binary (application/octet-stream)|text/csv,CSV (text/csv)|text/plain,Plain text (text/plain)|application/json,JSON (application/json)|application/xml,XML (application/xml)|application/pdf,PDF (application/pdf)|application/zip,ZIP (application/zip)'
const MIME_OPTS: readonly UI.SelectOption[] = MIME_CSV.split('|').map((e) => {
  const [value = '', label = ''] = e.split(',')
  return { value, label }
})
const TYPES = new Map<string, string>(IR.ORCHESTRATION_INPUT_TYPES.map((o) => [o.value, o.label]))
const { color: C, font, SelectField: Sel, SwitchField: Sw, TextField: Tf, typeScale: T } = UI

const isRec = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v)
const str = (r: Readonly<Record<string, unknown>>, k: string) =>
  typeof r[k] === 'string' ? r[k] : ''
const recs = (v: unknown) => (Array.isArray(v) ? v.filter(isRec) : [])
const mimeOf = (v: string) =>
  v === '' || MIME_OPTS.some((o) => o.value === v)
    ? MIME_OPTS
    : [...MIME_OPTS, { value: v, label: v }]
function fmtVal(v: unknown): string {
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
    return String(v)
  }
  return v !== null && v !== undefined ? JSON.stringify(v) : ''
}
const cue = (o: P.InspectorOption, q: string) => {
  const hit = q.trim() ? [o.wirePath, ...o.keywords, o.label].find((f) => P.matchesQuery(f, q)) : ''
  return hit ? <span mix={wireCss}>{P.highlightMatch(hit, q)}</span> : null
}
const ctrls = (ro: boolean) => ({
  sw: (id: string, l: string, v: boolean, fn: (b: boolean) => void, h?: string) => (
    <Sw id={id} label={l} hint={h} checked={v} disabled={ro} onChange={fn} />
  ),
  tf: (id: string, l: string, v: string, fn: (s: string) => void, h?: string) => (
    <Tf id={id} label={l} hint={h} value={v} disabled={ro} onChange={fn} />
  ),
  sel: (id: string, v: string, fn: (s: string) => void) => (
    <Sel id={id} label="Content type" value={v} options={mimeOf(v)} disabled={ro} onChange={fn} />
  ),
})

type Patcher = ReturnType<typeof makePatcher>
function makePatcher(p: StartFilesVarsProps) {
  const fiRaw = p.doc.rawSnapshot['fileInput']
  const init = Object.hasOwn(p.doc.rawSnapshot, 'fileInput') && !isRec(fiRaw)
  const emit = (patch: IR.WirePatch) =>
    p.onPatchWire(init ? [{ op: 'set', path: ['fileInput'], value: {} }, patch] : [patch])
  const onP =
    (path: readonly IR.WirePathSegment[], clr = false) =>
    (v: unknown) =>
      emit(clr && v === '' ? { op: 'clear', path } : { op: 'set', path, value: v })
  const fi = isRec(fiRaw) ? fiRaw : {}
  const files = recs(fi['fileList']).map((r, i) => ({
    i,
    pat: str(r, 'fileNamePattern'),
    ct: str(r, 'contentType'),
    v: str(r, 'variableName'),
    req: r['required'] === true,
  }))
  const req = fi['fileInputsRequired'] === true || files.some((f) => f.req)
  const acc =
    fi['acceptingFiles'] === true ||
    files.length > 0 ||
    str(fi, 'arrayName') !== '' ||
    str(fi, 'arrayContentType') !== ''
  const summary = req ? ['Files required'] : []
  if (!req && acc) {
    summary.push('Accepts files')
  }
  return { fi, files, summary, emit, onP }
}

function renderFileRows(p: StartFilesVarsProps, vis: Patcher['files'], q: string, pt: Patcher) {
  const { readOnly: ro, expandedFileIndex: exp, onExpandedFileChange: setExp } = p
  const { sw, tf, sel } = ctrls(ro)
  const hl = (s: string) => P.highlightMatch(s, q)
  const visExp = exp === undefined ? -1 : vis.findIndex((f) => f.i === exp)
  const onAdd = () => {
    setExp(pt.files.length)
    const value = { fileNamePattern: '', required: false }
    pt.emit({ op: 'insert', path: ['fileInput', 'fileList'], index: pt.files.length, value })
  }
  const onRemove = (vi: number) => {
    const idx = vis[vi]?.i
    if (idx !== undefined) {
      setExp(exp !== undefined && exp !== idx ? exp - Number(exp > idx) : undefined)
      pt.emit({ op: 'delete', path: ['fileInput', 'fileList'], index: idx })
    }
  }
  return P.renderRowList({
    id: 'start-files-list',
    rows: vis,
    renderSummary: (r) => {
      const meta = [r.ct, r.req ? 'Required' : ''].filter(Boolean).join(' · ')
      return (
        <span mix={rowCss}>
          <span mix={nameCss}>{hl(r.pat || 'Untitled file')}</span>
          {meta ? <span mix={subCss}>{hl(meta)}</span> : null}
        </span>
      )
    },
    renderEditor: (r) => {
      const at = (k: string, clr = false) => pt.onP(['fileInput', 'fileList', r.i, k], clr)
      return (
        <>
          {tf(`sfr-p-${r.i}`, 'File name pattern', r.pat, at('fileNamePattern'), PAT_HINT)}
          {sel(`sfr-c-${r.i}`, r.ct, at('contentType', true))}
          {tf(`sfr-v-${r.i}`, 'Save the file name to', r.v, at('variableName', true), VAR_HINT)}
          {sw(`sfr-r-${r.i}`, 'Required', r.req, at('required'))}
        </>
      )
    },
    expandedIndex: visExp < 0 ? undefined : visExp,
    onExpandedChange: (i) => setExp(i === undefined ? undefined : vis[i]?.i),
    emptyText: 'No files described yet',
    addLabel: 'Add file',
    onAdd,
    removeLabel: 'Remove file',
    onRemove,
    readOnly: ro,
  })
}

function renderFilesSection(p: StartFilesVarsProps, q: string) {
  const active = q.trim() !== ''
  const pt = makePatcher(p)
  const { fi, files } = pt
  const at = (k: string, clr = false) => pt.onP(['fileInput', k], clr)
  const { sw, tf, sel } = ctrls(p.readOnly)
  const top: readonly (readonly [P.InspectorOption, RemixNode])[] = [
    [O.ow, sw('sf-ow', O.ow.label, fi['overwriteFile'] === true, at('overwriteFile'))],
    [O.kt, sw('sf-kt', O.kt.label, fi['keepTempFiles'] === true, at('keepTempFiles'), KEEP_HINT)],
    [O.rq, sw('sf-rq', O.rq.label, fi['fileInputsRequired'] === true, at('fileInputsRequired'))],
    [O.an, tf('sf-an', O.an.label, str(fi, 'arrayName'), at('arrayName', true))],
    [O.ct, sel('sf-ct', str(fi, 'arrayContentType'), at('arrayContentType', true))],
  ]
  const shown = active ? top.filter(([o]) => P.optionMatches(o, q)) : top
  const hit = active
    ? files.filter((r) => [r.pat, r.ct, r.v].some((f) => P.matchesQuery(f, q)))
    : files
  const listHit = active && P.optionMatches(O.fl, q)
  const vis = active && hit.length > 0 ? hit : files
  const matches = active ? shown.length + (hit.length || Number(listHit)) : 1
  const listEl =
    !active || hit.length > 0 || listHit ? (
      <div mix={ctrlCss}>
        {listHit ? cue(O.fl, q) : null}
        {renderFileRows(p, vis, q, pt)}
      </div>
    ) : null
  const body = (
    <div mix={colCss}>
      {shown.map(([o, el]) => (
        <div key={o.id} mix={ctrlCss}>
          {el}
          {cue(o, q)}
        </div>
      ))}
      {listEl}
    </div>
  )
  return { id: 'files', title: 'Files', summary: pt.summary, matches, body }
}

function renderVariablesSection(doc: IR.OrchestrationDocument, q: string) {
  const active = q.trim() !== ''
  const hl = (s: string) => P.highlightMatch(s, q)
  const vars = recs(doc.rawSnapshot['variableTypes']).map((r) => {
    const rt = str(r, 'type')
    const n = str(r, 'name') || str(r, 'variableName') || 'Unnamed variable'
    return { n, rt, tl: TYPES.get(rt) ?? rt, d: fmtVal(r['defaultValue'] ?? r['default']) }
  })
  const hit = active
    ? vars.filter((v) => [v.n, v.rt, v.tl, v.d].some((f) => P.matchesQuery(f, q)))
    : vars
  const varHit = active && P.optionMatches(O.vr, q)
  const vis = active && hit.length > 0 ? hit : vars
  const matches = active ? hit.length || Number(varHit) : 1
  const gated = !IR.isWirePathVerified('orchestration', 'variableTypes')
  const list = vis.map((v, i) => (
    <div key={`${v.n}-${i}`} mix={varRowCss}>
      <span mix={nameCss}>{hl(v.n)}</span>
      <span mix={subCss}>{hl(v.tl)}</span>
      <span mix={subCss}>{hl(v.d)}</span>
    </div>
  ))
  const body = (
    <div mix={colCss}>
      {gated ? <p mix={subCss}>{hl(VARS_NOTE)}</p> : null}
      {varHit ? cue(O.vr, q) : null}
      {vars.length === 0 ? <p mix={subCss}>No variables yet</p> : list}
    </div>
  )
  const summary = [{ count: vars.length, noun: 'variable' }]
  return { id: 'variables', title: 'Variables', summary, matches, body }
}

/** Start node inspector Files (verified wire paths only) and Variables (read-only gated) sections. */
export function renderStartFilesAndVarsSections(p: StartFilesVarsProps) {
  const q = p.filterQuery ?? ''
  return [renderFilesSection(p, q), renderVariablesSection(p.doc, q)] as const
}

const bd = `1px solid ${C.border}`
const colCss = css({ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: '8px' })
const ctrlCss = css({ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: '4px' })
const rowCss = css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' })
const nameCss = css({ fontSize: T.sm, color: C.text, overflow: 'hidden', textOverflow: 'ellipsis' })
const subCss = css({ margin: 0, fontSize: T.xs, color: C.textSecondary })
const wireCss = css({ fontFamily: font.mono, fontSize: T.xxs, color: C.textSecondary })
const varRowCss = css({
  display: 'grid',
  gridTemplateColumns: '1fr auto auto',
  gap: '8px',
  alignItems: 'center',
  borderBottom: bd,
  padding: '8px 0',
})
