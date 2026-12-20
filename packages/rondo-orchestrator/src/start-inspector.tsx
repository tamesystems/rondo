import { css, on, type RemixNode } from 'remix/component'
import * as UI from '@tamesystems/rondo-ui'

import * as IR from './graph-ir.ts'
import * as P from './inspector-primitives.tsx'
import { renderStartFilesAndVarsSections } from './start-files-vars.tsx'
import { inputSummaryMeta, StartInputRowEditor } from './start-inputs-editor.tsx'
import * as M from './start-inspector-model.ts'
import { renderStartRunAndScheduleSections } from './start-run-schedule.tsx'
import type { UdoCatalogItem } from './udo-catalog.ts'

type In = IR.OrchestrationInputSpec
export interface StartInspectorProps {
  readonly doc: IR.OrchestrationDocument
  readonly readOnly: boolean
  readonly filterQuery?: string | undefined
  readonly expandedInputIndex?: number | undefined
  readonly onExpandedInputChange: (index: number | undefined) => void
  readonly expandedFileIndex?: number | undefined
  readonly onExpandedFileChange: (index: number | undefined) => void
  readonly exampleRequestOpen?: boolean | undefined
  readonly onToggleExampleRequest: () => void
  readonly onUpdateInputs: (updater: (rs: readonly In[]) => readonly In[]) => void
  readonly onPatchWire: (patches: readonly IR.WirePatch[]) => void
  readonly onSelectStep: (stepId: string) => void
  readonly environment: string
  readonly onSearchSchedules: (query: string) => Promise<readonly UdoCatalogItem[]>
  readonly onOpenSchedule: (item: UdoCatalogItem) => void
}

const HINT = 'JD Edwards fills these in on every run. Use them in mappings, messages and outputs'
const TYPES = new Map<string, string>(IR.ORCHESTRATION_INPUT_TYPES.map((o) => [o.value, o.label]))
const typeOf = (t: IR.OrchestrationDataType) => TYPES.get(t) ?? t
const tf = (n: string, t: IR.OrchestrationDataType) => [n, t, typeOf(t)]
const { Button: Btn, color: C, font, typeScale: T } = UI
const gBtn = (label: RemixNode, onPress: () => void, ariaExpanded?: boolean) => (
  <Btn variant="ghost" size="sm" ariaExpanded={ariaExpanded} onPress={onPress}>
    {label}
  </Btn>
)

/** Start node inspector sections: Inputs, System values, and Values from steps. */
export function renderStartInspectorSections(p: StartInspectorProps) {
  const { doc, readOnly: ro, onSelectStep: sel, onUpdateInputs: u } = p
  const { expandedInputIndex: exp, onExpandedInputChange: setExp } = p
  const q = p.filterQuery ?? ''
  const active = q.trim() !== ''
  const hl = (s: string) => P.highlightMatch(s, q)
  const filter = <X,>(sec: string, all: readonly X[], fn: (x: X) => readonly string[]) => {
    const hit = active ? all.filter((x) => fn(x).some((f) => P.matchesQuery(f, q))) : all
    const opts = M.START_OPTIONS.filter((o) => o.section === sec && P.optionMatches(o, q)).length
    return active
      ? { rows: hit.length > 0 ? hit : all, matches: hit.length || opts }
      : { rows: all, matches: all.length || 1 }
  }
  const inRows = doc.inputs.map((input, index) => ({ input, index }))
  const inF = filter('Inputs', inRows, ({ input: i }) => tf(i.name, i.type))
  const sysF = filter('System values', IR.ORCHESTRATION_SYSTEM_VALUES, (s) => tf(s.name, s.type))
  const stepVals = M.collectStartStepValues(doc)
  const stF = filter('Values from steps', stepVals, (v) => [...tf(v.name, v.type), v.stepName])
  const req = doc.inputs.filter((i) => i.required === true).length
  const open = p.exampleRequestOpen === true
  const fmt = doc.rawSnapshot['inputFormat'] === 'JDE Standard' ? 'JDE Standard' : 'Generic'
  const example = open ? M.buildExampleRequest(doc.inputs, fmt) : ''
  const visExp = exp === undefined ? undefined : inF.rows.findIndex((r) => r.index === exp)
  const replace = (i: number) => (next: In) => u((r) => r.map((v, k) => (k === i ? next : v)))
  const copy = () => void navigator.clipboard?.writeText(example)?.catch(() => undefined)
  const nextIn = M.nextUnusedInputName
  const onAdd = () => {
    setExp(doc.inputs.length)
    u((rs) => [...rs, { name: nextIn(rs), type: 'String', required: false, extra: {} }])
  }
  const onRemove = (vi: number) => {
    const idx = inF.rows[vi]?.index
    if (idx !== undefined) {
      setExp(exp !== undefined && exp !== idx ? exp - Number(exp > idx) : undefined)
      u((rs) => rs.filter((_, i) => i !== idx))
    }
  }
  const onMove = (i: number, off: -1 | 1) => {
    const to = i + off
    if (to >= 0 && to < doc.inputs.length) {
      const nextExp = exp === i ? to : exp
      setExp(exp === to ? i : nextExp)
      u((rs) => {
        const a = [...rs]
        a.splice(to, 0, ...a.splice(i, 1))
        return a
      })
    }
  }
  const renderSummary = ({ input: i, index: k }: { input: In; index: number }) => (
    <span mix={rowCss}>
      <span mix={nameCss}>{hl(i.name)}</span>
      <span mix={subCss}>{hl(inputSummaryMeta(doc, k))}</span>
    </span>
  )
  const renderEditor = ({ input: i, index: k }: { input: In; index: number }) => (
    <StartInputRowEditor doc={doc} input={i} index={k} readOnly={ro} onUpdate={replace(k)} />
  )
  const list = P.renderRowList({
    id: 'start-inputs-list',
    rows: inF.rows,
    renderSummary,
    renderEditor,
    expandedIndex: visExp === undefined || visExp < 0 ? undefined : visExp,
    onExpandedChange: (i) => setExp(i === undefined ? undefined : inF.rows[i]?.index),
    emptyText: 'This orchestration takes no inputs',
    addLabel: 'Add input',
    onAdd,
    removeLabel: 'Remove input',
    onRemove,
    onMove: active ? undefined : onMove,
    readOnly: ro,
  })
  const stepRow = (v: M.StartStepValue) => (
    <button key={v.stepId + v.name} type="button" mix={[...bMix, on('click', () => sel(v.stepId))]}>
      <span mix={nameCss}>{hl(v.name)}</span>
      <span mix={subCss}>{hl(v.stepName)}</span>
      <span mix={subCss}>{hl(typeOf(v.type))}</span>
    </button>
  )
  const sysRow = (s: IR.OrchestrationSystemValueSpec) => (
    <tr key={s.name}>
      <td mix={tdCss}>{hl(s.name)}</td>
      <td mix={subCss}>{hl(typeOf(s.type))}</td>
    </tr>
  )
  const inputsBody = (
    <div mix={colCss}>
      <div mix={rowCss}>
        {gBtn(hl('View example request'), p.onToggleExampleRequest, open)}
        {open ? gBtn('Copy example', copy) : null}
      </div>
      {open ? <pre mix={[preCss, mono]}>{example}</pre> : null}
      {list}
    </div>
  )
  const sysBody = (
    <div mix={colCss}>
      <p mix={subCss}>{hl(HINT)}</p>
      <table mix={tblCss}>
        <thead mix={[thCss, subCss]}>
          <tr>
            <th scope="col">Value</th>
            <th scope="col">Type</th>
          </tr>
        </thead>
        <tbody>{sysF.rows.map(sysRow)}</tbody>
      </table>
    </div>
  )
  const empty = <p mix={subCss}>No step produces a value yet</p>
  const sb = stepVals.length ? <div mix={colCss}>{stF.rows.map(stepRow)}</div> : empty
  const inSum = [{ count: doc.inputs.length, noun: 'input' }, req ? `${req} required` : '']
  const ss = [{ count: stepVals.length, noun: 'value' }]
  const [filesSec, varsSec] = renderStartFilesAndVarsSections(p)
  const [runSec, schedSec] = renderStartRunAndScheduleSections(p)
  return [
    { id: 'inputs', title: 'Inputs', summary: inSum, matches: inF.matches, body: inputsBody },
    filesSec,
    varsSec,
    { id: 'system-values', title: 'System values', matches: sysF.matches, body: sysBody },
    { id: 'step-values', title: 'Values from steps', summary: ss, matches: stF.matches, body: sb },
    runSec,
    schedSec,
  ]
}

const bd = `1px solid ${C.border}`
const colCss = css({ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: '8px' })
const rowCss = css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' })
const nameCss = css({ fontSize: T.sm, color: C.text, overflow: 'hidden', textOverflow: 'ellipsis' })
const subCss = css({ margin: 0, fontSize: T.xs, color: C.textSecondary })
const preCss = css({ margin: 0, padding: '8px 12px', background: C.surfaceSubtle })
const mono = css({ fontFamily: font.mono, fontSize: T.xxs, overflowX: 'auto' })
const tblCss = css({ width: '100%', borderCollapse: 'collapse', '& tr': { borderBottom: bd } })
const thCss = css({ '& th': { padding: '4px 0', textAlign: 'start' } })
const tdCss = css({ padding: '8px 8px 8px 0', fontSize: T.sm })
const grid3 = css({ display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: '8px' })
const stepCss = css({ alignItems: 'center', borderBottom: bd, padding: '0 4px' })
const bMix = [P.disclosure, grid3, stepCss, css({ '&:hover': { background: C.surfaceSubtle } })]
