import { css, type RemixNode } from 'remix/component'
import { assert, assertNever, type AisCapabilities } from '@tamesystems/rondo-host'
import * as UI from '@tamesystems/rondo-ui'

import * as M from './end-inspector-model.ts'
import type * as IR from './graph-ir.ts'
import * as P from './inspector-primitives.tsx'

export type ScriptLanguageId = 'groovy' | 'jruby' | 'jython'
export type ScriptRuntimeAvailability =
  | { readonly status: 'loading' }
  | { readonly status: 'unavailable'; readonly reason?: string | undefined }
  | { readonly status: 'known'; readonly installed: readonly ScriptLanguageId[] }

export interface EndExtraSectionsProps {
  readonly doc: IR.OrchestrationDocument
  readonly filterQuery?: string | undefined
  readonly scriptRuntimeAvailability?: ScriptRuntimeAvailability | undefined
}

type Rec = Readonly<Record<string, unknown>>
const LANG_IDS: readonly ScriptLanguageId[] = ['groovy', 'jruby', 'jython']
const LANG_LABEL: Readonly<Record<ScriptLanguageId, string>> = {
  groovy: 'Groovy',
  jruby: 'JRuby',
  jython: 'Jython',
}
const LANG_ALIAS: Readonly<Record<string, ScriptLanguageId>> = {
  groovy: 'groovy',
  jruby: 'jruby',
  ruby: 'jruby',
  jython: 'jython',
  python: 'jython',
}
const FILE_MODES = {
  zip: ['ZIP file', ['ZIP'], 'Callers receive one ZIP that contains every file below'],
  single: ['Single file', ['Single file'], 'Callers receive one file in place of JSON'],
  json: ['JSON', [], 'Callers receive the outputs as JSON'],
} as const
const BY_ID = new Map(M.END_OPTIONS.map((o) => [o.id, o]))
const reqOpt = (id: string): P.InspectorOption => {
  const opt = BY_ID.get(id)
  assert(opt !== undefined, `Missing END_OPTIONS entry: ${id}`)
  return opt
}
const [O_ASSERT, O_LANG, O_BODY, O_FILE] = [
  reqOpt('end-assertions'),
  reqOpt('end-output-script-lang'),
  reqOpt('end-output-script-body'),
  reqOpt('end-file-response-type'),
] as const

const ASSERT_NOTE = 'Assertions are kept as saved. Editing them here arrives in a later release'
const SCRIPT_NOTE = 'Output script is kept as saved. Editing it here arrives in a later release'
const FILE_NOTE =
  'File output settings are kept as saved. Editing them here arrives in a later release'
const UNAVAIL_HEAD = "Couldn't check which script languages this server supports"
const CHECKING_LINE = 'Checking which script languages this server supports…'

const { Banner, color: C, font, typeScale: T } = UI
const isRec = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v)
const str = (r: Rec, k: string) => (typeof r[k] === 'string' ? r[k] : '')
const scalar = (v: unknown) =>
  typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v).trim() : ''
const pick = (r: Rec, keys: readonly string[]) => keys.map((k) => scalar(r[k])).find(Boolean) ?? ''
const normLang = (raw?: string): ScriptLanguageId | undefined =>
  LANG_ALIAS[(raw ?? '').trim().toLowerCase()]
const langLabel = (raw?: string) => {
  const id = normLang(raw)
  return id ? LANG_LABEL[id] : (raw ?? '').trim() || 'Groovy'
}
const hitOpt = (o: P.InspectorOption, q: string, extra: readonly string[] = []) =>
  q !== '' && (P.optionMatches(o, q) || extra.some((x) => P.matchesQuery(x, q)))
const kv = (l: RemixNode, v: RemixNode) => (
  <div mix={kvCss}>
    <span mix={lblCss}>{l}</span>
    <span mix={valCss}>{v}</span>
  </div>
)
const rowEl = (key: string, left: RemixNode, right?: RemixNode) => (
  <div key={key} mix={rowCss}>
    <span mix={valCss}>{left}</span>
    {right ? <span mix={subCss}>{right}</span> : null}
  </div>
)

/** Parses `/jderest/v2/defaultconfig` capabilities into installed JDE script runtimes. */
export function parseScriptRuntimeAvailability(
  caps: AisCapabilities | undefined,
): ScriptRuntimeAvailability {
  if (caps === undefined || !Array.isArray(caps.capabilities)) {
    return { status: 'unavailable' }
  }
  const found = new Set(caps.capabilities.map(normLang).filter((id) => id !== undefined))
  return { status: 'known', installed: LANG_IDS.filter((id) => found.has(id)) }
}

/** Reusable runtime availability banner for Groovy/JRuby/Jython script editors. */
export function renderScriptRuntimeNotice(
  language: string | undefined,
  availability: ScriptRuntimeAvailability | undefined,
): RemixNode {
  const state: ScriptRuntimeAvailability = availability ?? { status: 'unavailable' }
  switch (state.status) {
    case 'unavailable':
      return <Banner tone="info" headline={UNAVAIL_HEAD} />
    case 'loading':
      return <p mix={subCss}>{CHECKING_LINE}</p>
    case 'known': {
      const trimmed = (language ?? '').trim()
      const id = normLang(trimmed) ?? (trimmed === '' ? 'groovy' : undefined)
      const label = langLabel(trimmed)
      if (id !== undefined && state.installed.includes(id)) {
        return null
      }
      const alt = state.installed.map((k) => LANG_LABEL[k]).join(' or ')
      const guidance = alt
        ? `This script will fail when the orchestration runs. Ask an administrator to install ${label}, or switch to ${alt}`
        : `This script will fail when the orchestration runs. Ask an administrator to install ${label}`
      const headline = `${label} is not installed on this server`
      return <Banner tone="warning" headline={headline} guidance={guidance} />
    }
    default:
      return assertNever(state)
  }
}

function cue(o: P.InspectorOption, q: string, extra: readonly string[] = []): RemixNode {
  if (!q) {
    return null
  }
  const hit = [o.wirePath, ...o.keywords, ...extra, o.hint ?? '', o.label].find((f) =>
    P.matchesQuery(f, q),
  )
  return hit ? <span mix={monoCss}>{P.highlightMatch(hit, q)}</span> : null
}

function formatAssertion(entry: unknown, i: number) {
  if (!isRec(entry)) {
    return { text: scalar(entry) || `Assertion ${i + 1}`, disabled: false }
  }
  const out = pick(entry, ['output', 'outputName', 'field', 'name', 'variable', 'target'])
  const op = pick(entry, ['operator', 'operation', 'condition', 'comparison'])
  const v1 = pick(entry, ['expected', 'expectedValue', 'value', 'value1', 'literalValue'])
  const v2 = pick(entry, ['value2', 'expectedValue2'])
  const text = [out, op, v1 && v2 ? `${v1} and ${v2}` : v1].filter(Boolean).join(' ')
  return { text: text || JSON.stringify(entry), disabled: entry['enabled'] === false }
}

function renderAssertionsSection(doc: IR.OrchestrationDocument, q: string) {
  const hl = (s: string) => P.highlightMatch(s, q)
  const raw = doc.rawSnapshot['assertions']
  const rows = (Array.isArray(raw) ? raw : []).map(formatAssertion)
  const hit = q ? rows.filter((r) => P.matchesQuery(r.text, q)) : rows
  const optHit = hitOpt(O_ASSERT, q, [ASSERT_NOTE])
  const vis = q && hit.length > 0 ? hit : rows
  const list = rows.length ? (
    vis.map((r, i) => rowEl(`${r.text}-${i}`, hl(r.text), r.disabled ? 'Disabled' : undefined))
  ) : (
    <p mix={subCss}>No assertions yet</p>
  )
  const body = (
    <div mix={colCss}>
      <p mix={subCss}>{hl(O_ASSERT.hint ?? '')}</p>
      <p mix={subCss}>{hl(ASSERT_NOTE)}</p>
      {cue(O_ASSERT, optHit ? q : '')}
      {list}
    </div>
  )
  const summary = [{ count: rows.length, noun: 'assertion' }]
  const matches = q ? hit.length || Number(optHit) : 1
  return { id: 'assertions', title: 'Assertions', summary, matches, body } as const
}

const scriptNotice = (
  hasScript: boolean,
  lang: string,
  avail: ScriptRuntimeAvailability | undefined,
) =>
  hasScript || avail?.status !== 'known'
    ? renderScriptRuntimeNotice(lang || undefined, avail)
    : null

function renderOutputScriptSection(p: EndExtraSectionsProps, q: string) {
  const hl = (s: string) => P.highlightMatch(s, q)
  const raw = p.doc.rawSnapshot
  const rawLang = str(raw, 'scriptLanguage').trim()
  const script = str(raw, 'groovyOutputScript') || str(raw, 'outputScript')
  const [hasScript, label] = [script.trim() !== '', langLabel(rawLang)]
  const [langHit, bodyHit] = [hitOpt(O_LANG, q, [label]), hitOpt(O_BODY, q, [script])]
  const matches = q
    ? Number(langHit) + Number(bodyHit) || Number(P.matchesQuery(SCRIPT_NOTE, q))
    : 1
  const body = (
    <div mix={colCss}>
      <p mix={subCss}>{hl(O_LANG.hint ?? '')}</p>
      {scriptNotice(hasScript, rawLang, p.scriptRuntimeAvailability)}
      <p mix={subCss}>{hl(SCRIPT_NOTE)}</p>
      {kv(hl(O_LANG.label), hl(label))}
      {cue(O_LANG, langHit ? q : '', [label])}
      {cue(O_BODY, bodyHit ? q : '')}
      {hasScript ? (
        <pre mix={preCss}>{hl(script)}</pre>
      ) : (
        <p mix={subCss}>No output script saved</p>
      )}
    </div>
  )
  const summary = hasScript ? [label] : []
  return { id: 'output-script', title: 'Output script', summary, matches, body } as const
}

function readFileOutput(raw: Rec) {
  const fo = isRec(raw['fileOutput']) ? raw['fileOutput'] : {}
  const [isZip, includeJson] = [fo['isZipOutput'] === true, fo['includeJSONOutputFile'] === true]
  const isSingle = !isZip && fo['useResponseBytes'] === true
  const mode = isZip ? FILE_MODES.zip : FILE_MODES[isSingle ? 'single' : 'json']
  const rawFiles = Array.isArray(fo['orchOutputFiles']) ? fo['orchOutputFiles'] : []
  const files = rawFiles.filter(isRec).map((f) => ({
    variable: str(f, 'variable').trim() || str(f, 'name').trim() || 'Unnamed file',
    useArray: f['useArray'] === true,
    arrayName: str(f, 'arrayName').trim(),
  }))
  return { isZip, isSingle, includeJson, mode, files }
}

function renderFileOutputSection(doc: IR.OrchestrationDocument, q: string) {
  const hl = (s: string) => P.highlightMatch(s, q)
  const { isZip, isSingle, includeJson, mode, files } = readFileOutput(doc.rawSnapshot)
  const [modeLabel, summary, hint] = mode
  const fileHits = q
    ? files.filter((f) => [f.variable, f.arrayName].some((x) => P.matchesQuery(x, q)))
    : files
  const optHit = hitOpt(O_FILE, q, [modeLabel, hint, FILE_NOTE])
  const visFiles = q && fileHits.length > 0 ? fileHits : files
  const body = (
    <div mix={colCss}>
      {kv(hl(O_FILE.label), hl(modeLabel))}
      <p mix={subCss}>{hl(hint)}</p>
      <p mix={subCss}>{hl(FILE_NOTE)}</p>
      {cue(O_FILE, optHit ? q : '', [modeLabel, hint])}
      {visFiles.map((f, i) => {
        const arr = f.arrayName ? `Array: ${f.arrayName}` : 'Array of files'
        return rowEl(`${f.variable}-${i}`, hl(f.variable), f.useArray ? hl(arr) : undefined)
      })}
      {(isZip || isSingle) && files.length === 0 ? <p mix={subCss}>No output files saved</p> : null}
      {isZip ? kv('Add the JSON outputs to the ZIP', includeJson ? 'Yes' : 'No') : null}
    </div>
  )
  const matches = q ? fileHits.length || Number(optHit) : 1
  return { id: 'file-output', title: 'File output', summary, matches, body } as const
}

/** End node inspector read-only sections: Assertions, Output script, and File output. */
export function renderEndExtraSections(p: EndExtraSectionsProps) {
  const q = (p.filterQuery ?? '').trim()
  return {
    assertions: renderAssertionsSection(p.doc, q),
    outputScript: renderOutputScriptSection(p, q),
    fileOutput: renderFileOutputSection(p.doc, q),
  } as const
}

const colCss = css({ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: '8px' })
const kvCss = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})
const rowCss = [kvCss, css({ borderBottom: `1px solid ${C.border}`, padding: '8px 0' })]
const lblCss = css({ fontSize: T.xs, fontWeight: 600, color: C.text })
const valCss = css({ fontSize: T.sm, color: C.text })
const subCss = css({ margin: 0, fontSize: T.xs, color: C.textSecondary })
const monoCss = css({ fontFamily: font.mono, fontSize: T.xxs, color: C.textSecondary })
const preCss = [
  monoCss,
  css({ margin: 0, padding: '8px 12px', background: C.surfaceSubtle, overflowX: 'auto' }),
]
