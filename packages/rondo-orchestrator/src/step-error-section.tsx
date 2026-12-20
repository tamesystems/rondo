import { css, type RemixNode } from 'remix/component'
import { assert } from '@tamesystems/rondo-host'
import * as UI from '@tamesystems/rondo-ui'

import * as IR from './graph-ir.ts'
import * as P from './inspector-primitives.tsx'
import { STEP_OPTIONS, type StepInspectorContext } from './step-inspector.tsx'

type Step = IR.OrchestrationStepNode
type FailMode = 'stop' | 'continue'

const BY_ID = new Map(STEP_OPTIONS.map((o) => [o.id, o]))
const reqOpt = (id: string): P.InspectorOption => {
  const opt = BY_ID.get(id)
  assert(opt !== undefined, `Missing STEP_OPTIONS entry: ${id}`)
  return opt
}

const [O_COE, O_ERR_VAR, O_ERR_TXT, O_EX_FAF] = [
  reqOpt('step-continue-on-error'),
  reqOpt('step-error-response-var'),
  reqOpt('step-additional-error-text'),
  reqOpt('step-exception-process'),
]

const STOP_LABEL = 'Stop the orchestration'
const CONTINUE_LABEL = 'Continue to the next step'
const STOP_HINT = 'No later step runs. Callers get the error'
const CONTINUE_HINT = "Later steps still run. The response reports this step's error"

const STEP_PREFIX = 'orchestrationSteps[].'
const STEP_GATES = new Map<string, IR.UnverifiedWireSpellingSpec>(
  IR.UNVERIFIED_WIRE_SPELLINGS.filter((s) => s.componentId === 'orchestration').flatMap((s) =>
    s.wirePaths
      .filter((wp) => wp.startsWith(STEP_PREFIX) && !wp.slice(STEP_PREFIX.length).includes('.'))
      .map((wp) => [wp.slice(STEP_PREFIX.length), s] as const),
  ),
)

const STEP_OWNED_EXTRA_KEYS = new Set([
  'fireAndForget',
  'includeRawOutput',
  'whileLoop',
  'whileLoopMaxIter',
  'errorResponseVariable',
  'additionalErrorText',
  'exProcFireAndForget',
  'outputMappings',
])

const { color: C, font, SegmentedControl: Seg, SwitchField: Sw } = UI
const { TextAreaField: Ta, TextField: Tf, typeScale: T } = UI

const str = (r: Readonly<Record<string, unknown>>, k: string) =>
  typeof r[k] === 'string' ? r[k] : ''

const setEx = (u: StepInspectorContext['onUpdateStep'], k: string, v: unknown) =>
  u((s) => ({ ...s, extra: { ...s.extra, [k]: v } }))

function cue(o: P.InspectorOption, q: string, extra: readonly string[]): RemixNode {
  if (!q.trim()) {
    return null
  }
  const hit = [o.wirePath, ...o.keywords, ...extra, o.hint ?? '', o.label].find((x) =>
    P.matchesQuery(x, q),
  )
  return hit ? <span mix={wireCss}>{P.highlightMatch(hit, q)}</span> : null
}

function row(
  o: P.InspectorOption,
  q: string,
  el: RemixNode,
  extra: readonly string[],
): RemixNode | null {
  if (q.trim() && !P.optionMatches(o, q) && !extra.some((x) => x !== '' && P.matchesQuery(x, q))) {
    return null
  }
  return (
    <div key={o.id} mix={ctrlCss}>
      {el}
      {cue(o, q, extra)}
    </div>
  )
}

/** Step-scoped read-only Kept as saved entries for unverified and unmodeled step wire keys (§1.8, §5.6). */
export function stepKeptAsSavedEntries(step: Step, query = ''): readonly IR.KeptAsSavedEntry[] {
  const entries: IR.KeptAsSavedEntry[] = []
  if (step.retryCount !== undefined) {
    entries.push({
      path: 'retryCount',
      key: 'retryCount',
      value: step.retryCount,
      reason: 'read-only',
    })
  }
  if (step.errorHandler) {
    entries.push({
      path: 'errorHandler',
      key: 'errorHandler',
      value: step.errorHandler,
      reason: 'read-only',
    })
  }
  for (const [key, value] of Object.entries(step.extra)) {
    if (STEP_OWNED_EXTRA_KEYS.has(key)) {
      continue
    }
    const gate = STEP_GATES.get(key)
    entries.push(
      gate
        ? { path: key, key, value, reason: 'unverified-wire-spelling', specRef: gate.specSection }
        : { path: key, key, value, reason: 'unmodeled' },
    )
  }
  if (!query.trim()) {
    return entries
  }
  return entries.filter(({ path, key }) => {
    const spaced = key.replaceAll(/([a-z])([A-Z])/g, '$1 $2')
    const gateDesc = STEP_GATES.get(key)?.description ?? ''
    return ['Kept as saved', path, key, spaced, gateDesc].some((s) => P.matchesQuery(s, query))
  })
}

/** Step inspector If this step fails section (§5.6): continueOnError, errorResponseVariable, additionalErrorText, exProcFireAndForget. */
export function renderStepErrorSection(ctx: StepInspectorContext) {
  const { step, readOnly: ro, onUpdateStep: u } = ctx
  const q = ctx.filterQuery ?? ''
  const continues = step.continueOnError === true
  const errVar = str(step.extra, 'errorResponseVariable')
  const errTxt = str(step.extra, 'additionalErrorText')
  const handlerName =
    str(step.extra, 'exceptionProcessName').trim() || str(step.extra, 'exceptionProcess').trim()

  const modeEl = (
    <div mix={ctrlCss}>
      <span mix={lblCss}>{O_COE.label}</span>
      <Seg<FailMode>
        role="group"
        ariaLabel={O_COE.label}
        value={continues ? 'continue' : 'stop'}
        options={[
          { value: 'stop', label: STOP_LABEL, disabled: ro },
          { value: 'continue', label: CONTINUE_LABEL, disabled: ro },
        ]}
        onChange={(next) => u((s) => ({ ...s, continueOnError: next === 'continue' }))}
      />
      <p mix={subCss}>{continues ? CONTINUE_HINT : STOP_HINT}</p>
    </div>
  )

  const errVarEl = continues ? (
    <Tf
      id={`insp-step-err-var-${step.id}`}
      label={O_ERR_VAR.label}
      hint={O_ERR_VAR.hint}
      value={errVar}
      disabled={ro}
      onChange={(v) => setEx(u, 'errorResponseVariable', v)}
    />
  ) : null

  const errTxtEl = (
    <Ta
      id={`insp-step-err-text-${step.id}`}
      label={O_ERR_TXT.label}
      rows={2}
      hint={O_ERR_TXT.hint}
      value={errTxt}
      disabled={ro}
      onChange={(v) => setEx(u, 'additionalErrorText', v)}
    />
  )

  const exFafEl = handlerName ? (
    <Sw
      id={`insp-step-ex-faf-${step.id}`}
      label={O_EX_FAF.label}
      hint={`Runs ${handlerName}`}
      checked={step.extra['exProcFireAndForget'] === true}
      disabled={ro}
      onChange={(v) => setEx(u, 'exProcFireAndForget', v)}
    />
  ) : null

  const items = [
    row(O_COE, q, modeEl, [STOP_LABEL, CONTINUE_LABEL, STOP_HINT, CONTINUE_HINT]),
    errVarEl ? row(O_ERR_VAR, q, errVarEl, [errVar]) : null,
    row(O_ERR_TXT, q, errTxtEl, [errTxt]),
    exFafEl ? row(O_EX_FAF, q, exFafEl, [handlerName]) : null,
  ].filter((x) => x !== null)

  const summary = [continues ? 'Continues' : '', handlerName ? `Runs ${handlerName}` : '']
  return {
    id: 'error-handling',
    title: 'If this step fails',
    summary,
    matches: q.trim() ? items.length : 1,
    body: <div mix={colCss}>{items}</div>,
  }
}

const colCss = css({ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: '12px' })
const ctrlCss = css({ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: '4px' })
const lblCss = css({ fontSize: T.xs, fontWeight: 600, color: C.text })
const subCss = css({ margin: 0, fontSize: T.xs, color: C.textSecondary })
const wireCss = css({ fontFamily: font.mono, fontSize: T.xxs, color: C.textSecondary })
