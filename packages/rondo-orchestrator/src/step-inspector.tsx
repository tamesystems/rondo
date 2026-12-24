import { css, type Handle, type RemixNode } from 'remix/component'
import * as UI from '@tamesystems/rondo-ui'

import * as IR from './graph-ir.ts'
import * as P from './inspector-primitives.tsx'
import { buildAuthoringPickerOptions } from './lifecycle-permissions.ts'
import * as UC from './udo-catalog.ts'
import { collectIterableDataSets } from './wire-mapper.ts'

type Step = IR.OrchestrationStepNode
type Fam = UC.StudioComponentId
export interface StepInspectorContext {
  readonly doc: IR.OrchestrationDocument
  readonly step: Step
  readonly readOnly: boolean
  readonly filterQuery?: string | undefined
  readonly environment: string
  readonly samplePayload?: Readonly<Record<string, unknown>> | undefined
  readonly componentDescriptions?: Readonly<Record<string, string>> | undefined
  readonly onSearchComponents: (f: Fam, q: string) => Promise<readonly UC.UdoCatalogItem[]>
  readonly onOpenStepUdo?: ((step: Step) => void) | undefined
  readonly onUpdateStep: (fn: (step: Step) => Step) => void
  readonly onPatchWire: (patches: readonly IR.WirePatch[]) => void
}

/** Single-source option registry for Step inspector sections (§5.2, §5.3, §5.5, §5.6). */
export const STEP_OPTIONS: readonly P.InspectorOption[] = [
  'name|Step|Step name|name|step name',
  'component|Step|Component|omwObjectName|UDO;udoName;object ID;Open component;Repeat while this rule is true',
  'about|Step|About this component|description|component description',
  'mappings|Mappings|Mappings|transformations|input mappings;From;To;visual map',
  "iterate-over|Run behavior|Repeat for each row in|iterateOver|iterate over;repeat;array;dataset;loop;Repeats per row|Runs this step once per row. The row's fields appear under Current row in Mappings",
  "fire-and-forget|Run behavior|Don't wait for this step to finish|fireAndForget|fire and forget;async;Doesn't wait|The orchestration moves on immediately. Later steps and End can't use this step's values",
  "include-raw-output|Run behavior|Return the raw response|includeRawOutput|raw output;Raw response|Adds this step's full, unshaped response to the outputs",
  'while-max-iter|Run behavior|Stop after|whileLoopMaxIter|while loop;max iterations;repeats|Maximum repeats before this while loop stops',
  'continue-on-error|If this step fails|If this step fails|continueOnError|Stop the orchestration;Continue to the next step;continue on error;stop;abort;error handling',
  'error-response-var|If this step fails|Save the failed response to|errorResponseVariable|error response|A variable later steps can read',
  'additional-error-text|If this step fails|Add to the error message|additionalErrorText|error message|Added to the error callers receive',
  "exception-process|If this step fails|Don't wait for it to finish|exProcFireAndForget|Then run;exceptionProcessType;exceptionProcess;exceptionProcessName;excInputs;error handler",
].map((line) => {
  const [id = '', section = '', label = '', wirePath = '', kw = '', hint] = line.split('|')
  return { id: `step-${id}`, section, label, hint, keywords: kw ? kw.split(';') : [], wirePath }
})

const [O_NAME, O_COMP, O_ABOUT, , O_ITER, O_FAF, O_RAW, O_MAX] = STEP_OPTIONS
const famLbl = (id: Fam) =>
  UC.findComponentDescriptor(id)
    .label.replace(/ \(UBE\)|(?<=Watchlist|Attachment) Request/g, '')
    .toLowerCase()
const isWhile = (s: Step) => s.type === 'Rule' && s.extra['whileLoop'] === true
const trimmed = (s: string | undefined) => (s ?? '').trim()
const hitStr = (s: string, q: string) => s !== '' && P.matchesQuery(s, q)
const { Banner, Button: Btn, color: C, font, LookupField: Lf, requestRender } = UI
const { SelectField: Sel, SwitchField: Sw, TextField: Tf, typeScale: T } = UI
const btn = (l: string, fn: () => void, v: 'ghost' | 'secondary' = 'ghost') => (
  <Btn variant={v} size="sm" onPress={fn}>
    {l}
  </Btn>
)
const setEx = (u: StepInspectorContext['onUpdateStep'], k: string, v: unknown) =>
  u((s) => {
    const { [k]: _, ...rest } = s.extra
    return { ...s, extra: v === undefined ? rest : { ...rest, [k]: v } }
  })
const cue = (o: P.InspectorOption, q: string) => {
  const h = q.trim()
    ? [o.wirePath, ...o.keywords, o.hint ?? '', o.label].find((x) => P.matchesQuery(x, q))
    : ''
  return h ? <span mix={wireCss}>{P.highlightMatch(h, q)}</span> : null
}
const row = (o: P.InspectorOption | undefined, q: string, el: RemixNode, ex = false) =>
  o && (!q.trim() || P.optionMatches(o, q) || ex) ? (
    <div key={o.id} mix={ctrlCss}>
      {el}
      {cue(o, q)}
    </div>
  ) : null
function sec(id: string, title: string, q: string, xs: (RemixNode | null)[], summary?: string[]) {
  const kids = xs.filter((x) => x !== null)
  const body = <div mix={colCss}>{kids}</div>
  return { id, title, summary, matches: q.trim() ? kids.length : 1, body }
}
const emptyHint = (f: Fam, e: string, s: boolean) =>
  s ? `No ${famLbl(f)} found for your role in ${e || 'this environment'}` : undefined
function StepComponentPicker(h: Handle<{ readonly ctx: StepInspectorContext; readonly fam: Fam }>) {
  const byId = new Map<string, UC.UdoCatalogItem>()
  let empty = false
  return () => {
    const { ctx, fam } = h.props
    const { step, readOnly: ro, environment: env, onOpenStepUdo: open, onUpdateStep: u } = ctx
    const id = trimmed(step.udoName)
    const l = isWhile(step) ? 'Repeat while this rule is true' : (O_COMP?.label ?? 'Component')
    const o = id ? [{ value: id, label: byId.get(id)?.name ?? id }] : []
    const fn = async (q: string) => {
      const found = await ctx.onSearchComponents(fam, q)
      found.forEach((it) => byId.set(it.omwObjectName, it))
      if ((q.trim() === '' && found.length === 0) !== empty) {
        empty = !empty
        requestRender(h)
      }
      return buildAuthoringPickerOptions(found)
    }
    const ch = (v: string) => u((s) => ({ ...s, udoName: v || undefined }))
    const openBtn = id && open ? btn('Open component', () => open(step)) : null
    const hnt = emptyHint(fam, env, empty)
    const p = { id: `insp-step-udo-${step.id}`, label: l, value: id, options: o, hint: hnt }
    return (
      <div mix={colCss}>
        <div title={id || undefined} mix={colCss}>
          <Lf {...p} disabled={ro} onChange={ch} onSearch={fn} />
        </div>
        {openBtn ? <div>{openBtn}</div> : null}
      </div>
    )
  }
}
function pauseBanner(ctx: StepInspectorContext, q: string): RemixNode | null {
  const pTxt = 'Pause needs a stateful orchestration'
  const hide = ctx.step.type !== 'Pause' || ctx.doc.stateful
  if (hide || (q.trim() && !P.matchesQuery(`${pTxt} Turn on Stateful`, q))) {
    return null
  }
  const onSf = () => ctx.onPatchWire([{ op: 'set', path: ['stateful'], value: true }])
  const act = ctx.readOnly ? undefined : btn('Turn on Stateful', onSf, 'secondary')
  return <Banner key="pause" tone="warning" headline={pTxt} action={act} />
}
function aboutRow(ctx: StepInspectorContext, bid: string, q: string) {
  const about = bid ? trimmed(ctx.componentDescriptions?.[bid]) : ''
  if (!about) {
    return null
  }
  const el = (
    <div mix={ctrlCss}>
      <span mix={lblCss}>{O_ABOUT?.label}</span>
      <p mix={subCss}>{P.highlightMatch(about, q)}</p>
    </div>
  )
  return row(O_ABOUT, q, el, P.matchesQuery(about, q))
}
/** Step inspector core section (§5.2): Step name, role-filtered Component picker, About, Pause banner. */
export function renderStepCoreSection(ctx: StepInspectorContext) {
  const { step, readOnly: ro, onUpdateStep: u } = ctx
  const q = ctx.filterQuery ?? ''
  const fam = IR.getStepKindSpec(step.type)?.componentId
  const bid = trimmed(step.udoName)
  const [nid, nl] = [`insp-step-name-${step.id}`, O_NAME?.label ?? 'Step name']
  const chN = (name: string) => u((s) => ({ ...s, name }))
  const nEl = <Tf id={nid} label={nl} value={step.name} disabled={ro} onChange={chN} />
  const cEl = fam ? <StepComponentPicker key={`${step.id}:${fam}`} ctx={ctx} fam={fam} /> : null
  return sec('step', 'Step', q, [
    pauseBanner(ctx, q),
    row(O_NAME, q, nEl, hitStr(step.name, q)),
    cEl ? row(O_COMP, q, cEl, hitStr(bid, q)) : null,
    aboutRow(ctx, bid, q),
  ])
}

function iterOptions(ctx: StepInspectorContext, cur: string) {
  const o = [
    { value: '', label: "Don't repeat" },
    ...collectIterableDataSets(ctx.doc, ctx.step.id, ctx.samplePayload).map((it) => ({
      value: it.path,
      label: `${it.path} · ${it.group === 'input' ? 'Array input' : `Rows from ${it.sourceStepName ?? it.label}`}`,
    })),
  ]
  return cur && !o.some((x) => x.value === cur) ? [...o, { value: cur, label: cur }] : o
}
function maxIterRow(ctx: StepInspectorContext, q: string) {
  const { step, readOnly: ro, onUpdateStep: u } = ctx
  if (!isWhile(step)) {
    return null
  }
  const rm = step.extra['whileLoopMaxIter']
  const mx = typeof rm === 'number' || typeof rm === 'string' ? String(rm) : ''
  const fn = (v: string) => {
    const [t, n] = [v.trim(), Number.parseInt(v.trim(), 10)]
    if (t === '' || (Number.isFinite(n) && n >= 1)) {
      setEx(u, 'whileLoopMaxIter', t === '' ? undefined : n)
    }
  }
  const mp = { id: `insp-step-max-iter-${step.id}`, label: O_MAX?.label ?? '', hint: O_MAX?.hint }
  const el = (
    <div mix={sCss}>
      <Tf {...mp} type="number" min={1} value={mx} disabled={ro} onChange={fn} />
      <span mix={subCss}>repeats</span>
    </div>
  )
  return row(O_MAX, q, el, hitStr(mx, q))
}
/** Step inspector Run behavior section (§5.5): iterateOver, fireAndForget, includeRawOutput, whileLoopMaxIter. */
export function renderStepRunBehaviorSection(ctx: StepInspectorContext) {
  const { step, readOnly: ro, onUpdateStep: u } = ctx
  const [q, cur] = [ctx.filterQuery ?? '', step.iterateOver ?? '']
  const [faf, raw] = [step.extra['fireAndForget'] === true, step.extra['includeRawOutput'] === true]
  const sw = (k: string, id: string, o: P.InspectorOption | undefined, ck: boolean) => {
    const [l, h, ch] = [o?.label ?? '', o?.hint, (v: boolean) => setEx(u, k, v)]
    return row(o, q, <Sw id={id} label={l} hint={h} checked={ck} disabled={ro} onChange={ch} />)
  }
  const ip = { id: `insp-step-iter-${step.id}`, label: O_ITER?.label ?? '', hint: O_ITER?.hint }
  const onIt = (v: string) => u((s) => ({ ...s, iterateOver: v || undefined }))
  const o = iterOptions(ctx, cur)
  const itEl = <Sel {...ip} value={cur} options={o} disabled={ro} onChange={onIt} />
  const rep = cur.trim() ? 'Repeats per row' : ''
  const sum = [rep, faf ? "Doesn't wait" : '', raw ? 'Raw response' : '']
  const items = [
    row(O_ITER, q, itEl, hitStr(cur, q)),
    sw('fireAndForget', `insp-step-faf-${step.id}`, O_FAF, faf),
    sw('includeRawOutput', `insp-step-raw-${step.id}`, O_RAW, raw),
    maxIterRow(ctx, q),
  ]
  return sec('run-behavior', 'Run behavior', q, items, sum)
}

const g = { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', minWidth: 0 } as const
const g2 = { ...g, gridTemplateColumns: 'minmax(0, 1fr) auto', gap: '8px' } as const
const [colCss, ctrlCss] = [css({ ...g, gap: '10px' }), css({ ...g, gap: '4px' })]
const sCss = css({ ...g2, alignItems: 'center' })
const lblCss = css({ fontSize: T.xs, fontWeight: 600, color: C.text })
const subCss = css({ margin: 0, fontSize: T.xs, color: C.textSecondary })
const wireCss = css({ fontFamily: font.mono, fontSize: T.xxs, color: C.textSecondary })
