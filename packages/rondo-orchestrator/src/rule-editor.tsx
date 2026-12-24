import { css, type Handle, type RemixNode as RN } from 'remix/component'
import * as UI from '@tamesystems/rondo-ui'
import { READ_ONLY_SAVED_NOTICE } from './KeptAsSavedSection.tsx'
import * as P from './component-editor-primitives.tsx'
import { GroovyCodeEditor } from './GroovyCodeEditor.tsx'
import { extractKeptAsSavedEntries, type WirePatch } from './graph-ir.ts'
import * as M from './rule-editor-model.ts'

type S = string
type N = number
type B = boolean
type Rec = Readonly<Record<S, unknown>>
type Emit = (patches: readonly WirePatch[]) => void
type Groups = readonly UI.SelectOptionGroup[]
type Opt = UI.SelectOption
type ValKind = 'fixed' | 'another'
type MatchChoice = 'MATCH_ALL' | 'MATCH_ANY'
type BoolS = 'true' | 'false'
type Mv = (i: N, off: -1 | 1) => void
type Ops<R> = readonly [(r: R) => RN, (r: R, i: N) => RN, () => void, (i: N) => void, Mv?]
type St = {
  cond: N | undefined
  inp: N | undefined
  inOpen: B
  pend: M.RuleEditorMode | undefined
  rr: () => void
}
type Ctx = { raw: Rec; v: M.RuleEditorView; ro: B; groups: Groups | undefined; emit: Emit; st: St }

export interface RuleEditorProps {
  readonly rawSnapshot: Rec
  readonly readOnly?: B | undefined
  readonly canReserve?: B | undefined
  readonly onReserve?: (() => void) | undefined
  readonly scriptRuntimeAvailability?: P.ScriptRuntimeAvailability | undefined
  readonly valueOptions?: Groups | undefined
  readonly onPatchWire: Emit
}

const { color: C, DateField, Field, font, requestRender, SegmentedControl: Seg } = UI
const { Select, SelectField, StatusBadge, TextField: Tf, typeScale: T } = UI
const COND_META =
  'rule-conditions|No conditions yet. A rule with no conditions is always true|Add condition|Remove condition'
const INPUT_META = 'rule-script-inputs|No script inputs yet|Add input|Remove input'
const LANGS = [
  ['groovy', 'Groovy'],
  ['jruby', 'JRuby'],
  ['jython', 'Jython'],
] as const
const COMPARE_TYPES: readonly Opt[] = Object.entries(M.RULE_COMPARE_TYPE_LABELS).map(
  ([value, label]) => ({ value, label }),
)
const isMissing = (val: S, grps?: Groups): B =>
  Boolean(grps?.length && val.trim() && !grps.some((g) => g.options.some((o) => o.value === val)))
const normBool = (raw: S): BoolS => (raw.trim().toLowerCase() === 'false' ? 'false' : 'true')
const fmtBool = (prev: S, next: BoolS): S =>
  /^[TF]/.test(prev.trim()) ? `${next.slice(0, 1).toUpperCase()}${next.slice(1)}` : next
const shiftOpen = (cur: N | undefined, rm: N): N | undefined =>
  cur === undefined || cur === rm ? undefined : cur - Number(cur > rm)
const missBadge = () => <StatusBadge tone="danger" icon="alert" label="Missing source" />
const spn = (t: S, m?: ReturnType<typeof css>) => <span mix={m}>{t}</span>
const box = (m: ReturnType<typeof css>, ...xs: RN[]) => <div mix={m}>{xs}</div>
const cell = (k: S, node: RN) => <div {...{ key: k, mix: min0Css }}>{node}</div>
const noop = () => undefined
const tf = (id: S, label: S, value: S, disabled: B, onChange: (s: S) => void) => (
  <Tf {...{ id, label, value, disabled, onChange }} />
)
const seg = <V extends S>(l: S, value: V, spec: S, dis: B, onChange: (v: V) => void) => {
  const options: readonly UI.SegmentedOption<V>[] = spec.split('|').map((x) => {
    const [v = '', label = ''] = x.split(':')
    return { value: v as V, label, disabled: dis }
  })
  return <Seg {...{ role: 'group' as const, ariaLabel: l, value, options, onChange }} />
}
const withSaved = (base: readonly Opt[], saved: S): readonly Opt[] => {
  const t = saved.trim()
  return t && !base.some((o) => o.value === t) ? [...base, { value: t, label: t }] : base
}
const langOpts = (saved: S, avail?: P.ScriptRuntimeAvailability): readonly Opt[] => {
  const known = avail?.status === 'known' ? avail.installed : undefined
  const base = LANGS.map(([value, name]) => ({
    value,
    label: known && !known.includes(value) ? `${name} (not installed on this server)` : name,
  }))
  return withSaved(base, saved)
}
const roSel = (k: S, id: S, label: S, value: S, opts: readonly Opt[], ro: B, ed: B) => {
  const p1 = { id, label, value, options: opts, disabled: ro || !ed, onChange: noop }
  const p2 = {
    placeholder: value ? undefined : 'Not set',
    hint: ed ? undefined : READ_ONLY_SAVED_NOTICE,
  }
  return <SelectField key={k} {...p1} {...p2} />
}

function rList<R>(meta: S, rows: readonly R[], ops: Ops<R>, k: 'cond' | 'inp', ctx: Ctx): RN {
  const [id = '', emptyText = '', addLabel = '', removeLabel = ''] = meta.split('|')
  const [sum, ed, add, rm, mv] = ops
  const { ro: readOnly, st } = ctx
  const setO = (i: N | undefined) => ((st[k] = i), st.rr())
  const onAdd = () => ((setO(rows.length), add()), undefined)
  const onRemove = (i: N) => ((setO(shiftOpen(st[k], i)), rm(i)), undefined)
  const onMove = mv ? (i: N, off: -1 | 1) => ((setO(i + off), mv(i, off)), undefined) : undefined
  const p1 = { id, rows, renderSummary: sum, renderEditor: ed, emptyText, addLabel, removeLabel }
  const p2 = { expandedIndex: st[k], onExpandedChange: setO, readOnly, onAdd, onRemove, onMove }
  return P.renderRowList({ ...p1, ...p2 })
}

function valField(id: S, label: S, val: S, dis: B, ctx: Ctx, onCh: (s: S) => void): RN {
  const grps = ctx.groups
  if (!grps?.length) {
    return tf(id, label, val, dis, onCh)
  }
  const miss = isMissing(val, grps)
  const options = miss ? [{ value: val, label: `${val} (missing)` }] : undefined
  const p1 = { id, value: val, options, groups: grps, disabled: dis, onChange: onCh }
  const sel = <Select {...p1} placeholder={val ? undefined : 'Choose a value'} />
  const fld = <Field {...{ id, label }}>{sel}</Field>
  return box(col4Css, fld, miss ? <div>{missBadge()}</div> : null)
}

function secondVal(c: M.RuleConditionView, i: N, dis: B, ctx: Ctx): RN {
  const id = `rule-cond-v2-${i}`
  const onCh = (s: S) => ctx.emit(M.patchRuleConditionValue2(ctx.raw, i, s))
  if (c.value2Literal === false) {
    return valField(id, 'Second value', c.value2, dis, ctx, onCh)
  }
  if (c.type === 'Numeric') {
    const p1 = { id, label: 'Second value', type: 'number' as const, step: 'any' as const }
    return <Tf {...p1} value={c.value2} disabled={dis} onChange={onCh} />
  }
  if (c.type === 'Date') {
    const p1 = { id, label: 'Second value', value: c.value2, disabled: dis, onChange: onCh }
    return <DateField {...p1} />
  }
  if (c.type === 'Boolean') {
    const sg = seg('Second value', normBool(c.value2), 'true:True|false:False', dis, (n: BoolS) =>
      onCh(fmtBool(c.value2, n)),
    )
    return box(col4Css, spn('Second value', lblCss), sg)
  }
  return tf(id, 'Second value', c.value2, dis, onCh)
}

function condEditor(c: M.RuleConditionView, i: N, ctx: Ctx): RN {
  const { raw, v, ro, emit } = ctx
  const { conditionValue1: e1, conditionValue2: e2, conditionLiteral: eL } = v.editableFlags
  const kind: ValKind = c.value2Literal === false ? 'another' : 'fixed'
  const h =
    kind === 'fixed' ? 'Compare against a typed value' : 'Compare against another input or variable'
  const onV1 = (val: S) => emit(M.patchRuleConditionValue1(raw, i, val))
  const onLit = (next: ValKind) => emit(M.patchRuleConditionLiteral(raw, i, next === 'fixed'))
  const kindSeg = seg(
    'Second value is',
    kind,
    'fixed:A fixed value|another:Another value',
    ro || !eL,
    onLit,
  )
  const opOpts = c.operator ? [{ value: c.operator, label: c.operator }] : []
  const tOpts = withSaved(COMPARE_TYPES, c.type)
  const kindBox = box(col4Css, spn('Second value is', lblCss), kindSeg, <p mix={subCss}>{h}</p>)
  return [
    roSel('type', `rule-cond-type-${i}`, 'Compare as', c.type, tOpts, ro, c.typeEditable),
    cell('v1', valField(`rule-cond-v1-${i}`, 'First value', c.value1, ro || !e1, ctx, onV1)),
    roSel('op', `rule-cond-op-${i}`, 'Operator', c.operator, opOpts, ro, c.operatorEditable),
    cell('kind', kindBox),
    cell('v2', secondVal(c, i, ro || !e2, ctx)),
  ]
}

function condSummary(c: M.RuleConditionView, grps?: Groups): RN {
  const miss = isMissing(c.value1, grps) || (c.value2Literal === false && isMissing(c.value2, grps))
  const rawType = c.type && c.type !== c.typeLabel ? <code mix={monoCss}>{c.type}</code> : null
  const tLbl = c.typeLabel ? spn(c.typeLabel, subCss) : null
  const xs = [spn(M.formatRuleConditionSentence(c)), tLbl, rawType, miss ? missBadge() : null]
  return <span mix={fxCss}>{xs}</span>
}

function inputSummary(inp: M.RuleScriptInputView): RN {
  const parts = [
    inp.input ? `from ${inp.input}` : '',
    inp.defaultValue ? `default ${inp.defaultValue}` : '',
  ]
  const meta = parts.filter(Boolean).join(' · ')
  const xs = [spn(inp.name || 'Unnamed input'), meta ? spn(meta, subCss) : null]
  return <span mix={fxCss}>{xs}</span>
}

function inputEditor(inp: M.RuleScriptInputView, i: N, ctx: Ctx): RN {
  const { raw, ro, emit } = ctx
  const setF = (f: M.RuleScriptInputFieldKey) => (val: S) => {
    const next = f === 'defaultValue' && val === '' ? undefined : val
    emit(M.patchRuleScriptInputField(raw, i, f, next))
  }
  return [
    cell('n', tf(`rule-sin-name-${i}`, 'Name', inp.name, ro, setF('name'))),
    cell('in', valField(`rule-sin-input-${i}`, 'Input', inp.input, ro, ctx, setF('input'))),
    cell('d', tf(`rule-sin-def-${i}`, 'Default value', inp.defaultValue, ro, setF('defaultValue'))),
  ]
}

function renderConditions(ctx: Ctx): RN {
  const { raw, v, ro, groups, emit } = ctx
  const isAny = v.matchType === 'MATCH_ANY' || v.matchType === 'matchAny'
  const hint = isAny
    ? 'At least one condition must be true for this rule to pass'
    : 'All conditions must be true for this rule to pass'
  const onMatch = (next: MatchChoice) => emit(M.patchRuleMatchType(raw, next))
  const mVal: MatchChoice = isAny ? 'MATCH_ANY' : 'MATCH_ALL'
  const mSpec = 'MATCH_ALL:Match all|MATCH_ANY:Match any'
  const mSeg = seg('Match conditions', mVal, mSpec, ro || !v.editableFlags.matchType, onMatch)
  const ops: Ops<M.RuleConditionView> = [
    (c) => condSummary(c, groups),
    (c, i) => condEditor(c, i, ctx),
    () => emit(M.patchInsertRuleCondition(raw)),
    (i) => emit(M.patchDeleteRuleCondition(raw, i)),
    (i, off) => emit(M.patchMoveRuleCondition(raw, i, i + off)),
  ]
  const head = box(col4Css, mSeg, <p mix={subCss}>{hint}</p>)
  const items = [head, rList(COND_META, v.conditions, ops, 'cond', ctx)]
  return <div {...{ 'data-rule-conditions': '', mix: col12Css }}>{items}</div>
}

function renderScript(ctx: Ctx): RN {
  const { raw, v, ro, emit, st } = ctx
  const ops: Ops<M.RuleScriptInputView> = [
    inputSummary,
    (inp, i) => inputEditor(inp, i, ctx),
    () => emit(M.patchInsertRuleScriptInput(raw)),
    (i) => emit(M.patchDeleteRuleScriptInput(raw, i)),
  ]
  const onScript = (next: S) =>
    !ro && v.editableFlags.groovyMethod ? emit(M.patchRuleGroovyMethod(raw, next)) : undefined
  const codeP = { id: 'rule-groovy-method', mode: 'rule' as const, label: 'Rule script' }
  const s1 = { id: 'rule-script-inputs-sec', title: 'Inputs', expanded: st.inOpen }
  const s2 = {
    body: rList(INPUT_META, v.scriptInputs, ops, 'inp', ctx),
    summary: [{ count: v.scriptInputs.length, noun: 'input' }],
    onToggle: () => ((st.inOpen = !st.inOpen), st.rr()),
  }
  const code = <GroovyCodeEditor {...codeP} value={v.groovyMethod} onChange={onScript} />
  const sec = P.renderInspectorSection({ ...s1, ...s2 })
  return (
    <div {...{ 'data-rule-script': '', mix: scriptGridCss }}>
      {[box(min0Css, code), box(scriptSideCss, sec)]}
    </div>
  )
}

function renderModeBar({ raw, v, ro, emit, st }: Ctx): RN {
  const dis = ro || !v.editableFlags.customGroovy
  const mk = (value: M.RuleEditorMode, label: S, hint: S) => ({ value, label, disabled: dis, hint })
  const sH = 'Evaluate this rule using a server-side script that returns true or false'
  const options = [
    mk('conditions', 'Conditions', 'Evaluate this rule using structured conditions'),
    mk('script', 'Script', sH),
  ]
  const onChange = (next: M.RuleEditorMode) => {
    const plan = M.planRuleModeSwitch(raw, next)
    if (!plan.patches.length) {
      return
    }
    st.pend = plan.needsConfirmation ? next : undefined
    st.rr()
    if (!plan.needsConfirmation) {
      emit(plan.patches)
    }
  }
  const cfg = { id: 'rule-mode', ariaLabel: 'Rule mode', activeValue: v.mode, options, onChange }
  return P.renderEditorModeBar<M.RuleEditorMode>(cfg)
}

function renderModal({ raw, emit, st }: Ctx): RN {
  const plan = st.pend !== undefined ? M.planRuleModeSwitch(raw, st.pend) : undefined
  if (!plan?.needsConfirmation) {
    return undefined
  }
  const close = () => ((st.pend = undefined), st.rr())
  const m1 = { open: true, currentLabel: plan.currentLabel, nextLabel: plan.nextLabel }
  const m2 = {
    discardSummary: plan.discardSummary,
    onCancel: close,
    onConfirm: () => (close(), emit(plan.patches)),
  }
  return P.renderModeSwitchConfirmModal({ ...m1, ...m2 })
}

/** Native §6.4 Rule component editor (Conditions and Script modes, 5-band surface, zero shadow keys). */
export function RuleEditor(handle: Handle<RuleEditorProps>) {
  const rr = () => requestRender(handle)
  const st: St = { cond: undefined, inp: undefined, inOpen: true, pend: undefined, rr }
  return () => {
    const p = handle.props
    const [raw, ro, avail] = [p.rawSnapshot, p.readOnly === true, p.scriptRuntimeAvailability]
    const v = M.readRuleEditorModel(raw)
    const emit: Emit = (xs) => (xs.length > 0 ? p.onPatchWire(xs) : undefined)
    const ctx: Ctx = { raw, v, ro, groups: p.valueOptions, emit, st }
    if (st.pend !== undefined && (v.mode === st.pend || ro)) {
      st.pend = undefined
    }
    const isScript = v.mode === 'script'
    const rt = P.renderScriptRuntimeNotice(v.scriptLanguage || undefined, avail)
    const roP = { editable: !ro, canReserve: p.canReserve, onReserve: p.onReserve }
    const notices: readonly RN[] = [isScript ? rt : null, P.renderEditorReadOnlyBanner(roP)]
    const l1 = {
      id: 'rule-script-language',
      label: 'Language',
      value: v.scriptLanguage || 'groovy',
    }
    const l2 = {
      options: langOpts(v.scriptLanguage, avail),
      disabled: ro || !v.editableFlags.scriptLanguage,
      onChange: (lang: S) => emit(M.patchRuleScriptLanguage(raw, lang)),
    }
    const langEl = <SelectField {...l1} {...l2} />
    const target = isScript
      ? P.renderEditorTargetBand({ ariaLabel: 'Script settings', children: langEl })
      : undefined
    const work = isScript ? renderScript(ctx) : renderConditions(ctx)
    const keptEntries = extractKeptAsSavedEntries('rule', raw)
    const [modeBar, modal] = [renderModeBar(ctx), renderModal(ctx)]
    return P.renderComponentEditorSurface({ notices, target, modeBar, work, keptEntries, modal })
  }
}

const g1 = { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', minWidth: 0 } as const
const q720 = '@container (max-width: 720px)'
const b1 = `1px solid ${C.border}`
const min0Css = css({ minWidth: 0 })
const col4Css = css({ ...g1, gap: '4px' })
const col12Css = css({ ...g1, gap: '12px' })
const fxCss = css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' })
const lblCss = css({ fontSize: T.xs, fontWeight: 600, color: C.textSecondary })
const subCss = css({ margin: 0, fontSize: T.xs, color: C.textSecondary })
const monoCss = css({ fontFamily: font.mono, fontSize: T.xxs, color: C.textSecondary })
const g2 = { ...g1, gridTemplateColumns: 'minmax(0, 1fr) minmax(240px, 320px)', gap: '16px' }
const scriptGridCss = css({
  ...g2,
  alignItems: 'start',
  [q720]: { gridTemplateColumns: 'minmax(0, 1fr)' },
})
const side = { minWidth: 0, borderInlineStart: b1, paddingInlineStart: '16px' }
const stack = {
  borderInlineStart: 'none',
  borderTop: b1,
  paddingInlineStart: 0,
  paddingTop: '16px',
}
const scriptSideCss = css({ ...side, [q720]: stack })
