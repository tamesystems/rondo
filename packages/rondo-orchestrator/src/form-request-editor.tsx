import { css, on, type Handle, type RemixNode as RN } from 'remix/component'
import * as UI from '@tamesystems/rondo-ui'
import type { FormRequestDoc } from './component-codecs.ts'
import * as P from './component-editor-primitives.tsx'
import { FormRecorderPanel } from './FormRecorderPanel.tsx'
import * as D from './form-request-detail.tsx'
import * as M from './form-request-model.ts'
import { extractKeptAsSavedEntries, type WirePatch } from './graph-ir.ts'
import type { StudioFormControlInfo, StudioReadClient } from './studio-client.ts'

type S = string
type N = number
type B = boolean
type Rec = Readonly<Record<S, unknown>>
type Emit = (patches: readonly WirePatch[]) => void
type SStatus = 'idle' | 'loading' | 'ready' | 'error'
export interface FormRequestEditorProps {
  readonly rawSnapshot: Rec
  readonly studioClient: StudioReadClient
  readonly environment?: S | undefined
  readonly readOnly: B
  readonly canReserve?: B | undefined
  readonly onReserve?: (() => void) | undefined
  readonly onPatchWire: Emit
  readonly recorderDoc?: FormRequestDoc | undefined
  readonly onApplyRecorded?: ((nextDoc: FormRequestDoc) => void) | undefined
}
const mkSt = () => ({
  sel: 0,
  status: 'idle' as SStatus,
  key: '',
  client: undefined as StudioReadClient | undefined,
  ctrls: [] as readonly StudioFormControlInfo[],
  err: undefined as S | undefined,
  seq: 0,
  q: '',
  showErr: false,
})
type EdSt = ReturnType<typeof mkSt>
type SetSt = <K extends keyof EdSt>(k: K, val: EdSt[K]) => void
type Ctx = {
  p: FormRequestEditorProps
  v: M.FormRequestView
  s: EdSt
  sel: N
  env: S
  emit: Emit
  set: SetSt
}

const { Banner, Button: Btn, color: C, density, font, Icon, plural, requestRender } = UI
const { StatusBadge, TextInput, ToggleButton: Tb, Tooltip, typeScale: T } = UI
const FAIL_G = "Showing the saved form request settings. Controls added on the server won't appear"
const EMPTY_FORMS = 'No forms yet. Add the first form this request opens'
const FIND = 'Find a control'
const SRCH_P = { type: 'search', size: 'sm', leadingIcon: 'search' } as const
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e))
const formIdOf = (st: M.FormStepView) => D.formKey(st) || st.application || st.appOID
const badge = () => <StatusBadge tone="neutral" icon="info" label="Sample data" />
const spn = (t: S, m?: ReturnType<typeof css>) => <span mix={m}>{t}</span>
const box = (m: ReturnType<typeof css>, ...xs: RN[]) => <div mix={m}>{xs}</div>
const btn = (v: UI.ButtonVariant, l: S, onPress: () => void, ariaExpanded?: B, disabled?: B) => (
  <Btn {...{ variant: v, size: 'sm' as const, ariaExpanded, disabled, onPress }}>{l}</Btn>
)
const icBtn = (name: UI.IconName, label: S, onPress: () => void, disabled?: B): RN => (
  <Tooltip key={label} label={label} align="end">
    <Btn variant="ghost" size="sm" ariaLabel={label} disabled={disabled} onPress={onPress}>
      <Icon name={name} size={14} />
    </Btn>
  </Tooltip>
)

function statusLine(st: SStatus, off: B, fk: S, env: S): RN {
  if (st === 'loading') {
    const ic = <Icon key="i" name="loader" size={14} color={C.textSecondary} />
    return [ic, spn('Checking against JD Edwards…')]
  }
  return st === 'ready' && !off && fk ? spn(`Loaded from ${env}`) : null
}

function renderNotices(ctx: Ctx, fk: S, retry: () => void): readonly RN[] {
  const [{ readOnly, canReserve, onReserve, studioClient }, s] = [ctx.p, ctx.s]
  const headline = `Couldn't load controls for ${fk} from JD Edwards`
  const action = btn('secondary', 'Try again', retry)
  const failB =
    s.status === 'error' ? (
      <Banner tone="warning" {...{ headline, guidance: FAIL_G, action }} />
    ) : null
  const roB = P.renderEditorReadOnlyBanner({ editable: !readOnly, canReserve, onReserve })
  const offB = studioClient.mode === 'offline' ? box(fxCss, badge()) : null
  return [failB, roB, offB]
}

function renderMaster(ctx: Ctx): RN {
  const { p, v, sel, emit, set } = ctx
  const [raw, canEdit, one] = [p.rawSnapshot, !p.readOnly && !v.isFlat, v.forms.length <= 1]
  const addStep = (pos: N) => (set('sel', pos), emit(M.patchInsertFormStep(raw, undefined, pos)))
  const moveStep = (from: N, to: N) => {
    if (to < 0 || to >= v.forms.length || from === to) {
      return
    }
    const nextSel = sel === from ? to : sel
    set('sel', nextSel === sel && sel === to ? from : nextSel)
    emit(M.patchMoveFormStep(raw, from, to))
  }
  const delStep = (i: N) => {
    set('sel', i < sel ? sel - 1 : Math.min(sel, Math.max(0, v.forms.length - 2)))
    emit(M.patchDeleteFormStep(raw, i))
  }
  const stepRow = (st: M.FormStepView, i: N): RN => {
    const [selected, fid] = [i === sel, formIdOf(st)]
    const actCnt = st.actions.length ? spn(plural(st.actions.length, 'action'), cntCss) : null
    const onKey = (ev: KeyboardEvent) => {
      if (!canEdit || !ev.altKey || (ev.key !== 'ArrowUp' && ev.key !== 'ArrowDown')) {
        return
      }
      const to = i + (ev.key === 'ArrowUp' ? -1 : 1)
      if (to >= 0 && to < v.forms.length) {
        ev.preventDefault()
        ev.stopPropagation()
        moveStep(i, to)
      }
    }
    const mvUp = icBtn('arrowUp', 'Move up', () => moveStep(i, i - 1), i === 0)
    const mvDn = icBtn('arrowDown', 'Move down', () => moveStep(i, i + 1), i === v.forms.length - 1)
    const rmBtn = icBtn('trash', 'Remove form', () => delStep(i))
    const acts = canEdit ? box(actsCss, mvUp, mvDn, rmBtn) : null
    const meta = box(metaCss, fid ? <code mix={monoCss}>{fid}</code> : null, actCnt)
    const prefix = `${st.application}_`
    const formName = st.formName.toUpperCase().startsWith(prefix.toUpperCase())
      ? st.formName.slice(prefix.length)
      : st.formName
    const formLabel = [st.application, formName].filter(Boolean).join(' · ')
    const title = st.formTitle.trim() || formLabel || st.appOID || 'Choose a form'
    const info = box(one ? fxCss : col0Css, spn(title, nameCss), meta)
    const body = box(stepBodyCss, spn(String(i + 1), posCss), info)
    const togP = { variant: 'bare' as const, fullWidth: true, pressed: selected }
    const tog = (
      <Tb {...togP} onToggle={() => set('sel', i)}>
        {body}
      </Tb>
    )
    return (
      <div
        key={`step-${st.rawIndex}-${i}`}
        data-form-step-index={i}
        mix={[
          one ? stripRowCss : rowCss,
          ...(selected ? [selRowCss] : []),
          on('keydown', (ev) => onKey(ev)),
        ]}
      >
        {box(mainCss, tog)}
        {acts}
      </div>
    )
  }
  const cnt = v.forms.length ? spn(plural(v.forms.length, 'form'), cntCss) : null
  const hdr = box(fxCss, spn('Forms', titleCss), cnt)
  const rows = v.forms.map(stepRow)
  const list = rows.length ? box(col0Css, ...rows) : <p mix={subCss}>{EMPTY_FORMS}</p>
  const addB = btn('secondary', 'Add form', () => addStep(v.forms.length ? sel + 1 : 0))
  const kids = [hdr, list, canEdit ? <div>{addB}</div> : null]
  return <div {...{ 'data-form-request-master': '', mix: one ? stripCss : col8Css }}>{kids}</div>
}

function emptyCtrls(fk: S, q: S, st: SStatus, total: N, onClear: () => void): RN {
  if (!fk) {
    return <p mix={subCss}>Choose a form to see its controls</p>
  }
  if (q.trim()) {
    const msg = spn(`No controls match “${q.trim()}”`, subCss)
    return box(fxCss, msg, btn('ghost', 'Clear filter', onClear))
  }
  return st === 'ready' && !total ? <p mix={subCss}>{`No controls returned for ${fk}`}</p> : null
}

function renderControlsPane(ctx: Ctx, st: M.FormStepView | undefined, fk: S): RN {
  const { p, v, s, sel, env, emit, set } = ctx
  const [raw, ro, off] = [p.rawSnapshot, p.readOnly, p.studioClient.mode === 'offline']
  const nl = s.q.trim().toLowerCase()
  const hit = (c: StudioFormControlInfo) => `${c.controlId} ${c.label} ${c.dataType}`.toLowerCase()
  const visCtrls = nl ? s.ctrls.filter((c) => hit(c).includes(nl)) : s.ctrls
  const retSet = new Set(st?.returnControlIds ?? [])
  const errLbl = s.showErr ? 'Hide error details' : 'Show error details'
  const errPre = s.showErr ? <pre mix={errCss}>{s.err}</pre> : null
  const errBtn = btn('ghost', errLbl, () => set('showErr', !s.showErr), s.showErr)
  const errBox = s.status === 'error' && s.err ? box(col4Css, <div>{errBtn}</div>, errPre) : null
  const ctrlRow = (c: StudioFormControlInfo): RN => {
    const seed = { controlId: c.controlId, ...(c.label ? { title: c.label } : {}) }
    const addAct = () => emit(M.patchInsertFormAction(raw, sel, seed))
    const togRet = (next: B) => emit(M.patchToggleReturnControl(raw, sel, c.controlId, next))
    const retA = { variant: 'toolbar' as const, size: 'xs' as const, icon: 'check' as const }
    const retB = { pressed: retSet.has(c.controlId), ariaLabel: 'Return this control' }
    const retBtn = (
      <Tooltip label="Return this control" align="end">
        <Tb {...retA} {...retB} disabled={!v.editableFlags.returnControlIDs} onToggle={togRet} />
      </Tooltip>
    )
    const addDis = !v.editableFlags.actionControlId
    const addB = icBtn('plus', 'Add an action for this control', addAct, addDis)
    const acts = !ro && st ? box(actsCss, addB, retBtn) : null
    const idTag = c.label !== c.controlId ? <code mix={monoCss}>{c.controlId}</code> : null
    return (
      <div key={c.controlId} data-control-id={c.controlId} mix={rowCss}>
        {box(col0Css, spn(c.label || c.controlId, nameCss), idTag)}
        {acts}
      </div>
    )
  }
  const cnt = visCtrls.length ? spn(plural(visCtrls.length, 'control'), cntCss) : null
  const hdr = box(fxCss, spn('Form controls', titleCss), cnt, off ? badge() : null)
  const stEl = (
    <div {...{ 'data-form-controls-status': s.status, mix: stCss }}>
      {statusLine(s.status, off, fk, env)}
    </div>
  )
  const sP = { ...SRCH_P, ariaLabel: FIND, placeholder: FIND, value: s.q }
  const body = visCtrls.length
    ? box(col0Css, ...visCtrls.map(ctrlRow))
    : emptyCtrls(fk, s.q, s.status, s.ctrls.length, () => set('q', ''))
  const kids = [hdr, stEl, errBox, <TextInput {...sP} onChange={(q) => set('q', q)} />, body]
  return <div {...{ 'data-form-request-controls': '', mix: col8Css }}>{kids}</div>
}

/** §6.2 Form Request component editor shell (5-band surface, Master forms, Detail, 3rd controls pane, More options). */
export function FormRequestEditor(handle: Handle<FormRequestEditorProps>) {
  const s = mkSt()
  const patch = (n: Partial<EdSt>) => Object.assign(s, n)
  const set: SetSt = (k, val) => ((s[k] = val), requestRender(handle))

  function loadSpecs(client: StudioReadClient, fk: S, ver: S, lk: S): void {
    const cur = ++s.seq
    patch({ status: 'loading', key: lk, client, ctrls: [], err: undefined, showErr: false })
    const done = (n: Partial<EdSt>) => {
      if (!handle.signal.aborted && s.seq === cur) {
        patch(n)
        requestRender(handle)
      }
    }
    handle.queueTask(() => {
      if (!handle.signal.aborted && s.seq === cur) {
        void client.getFormSpecs(fk, ver).then(
          (ctrls) => done({ status: 'ready', ctrls, err: undefined }),
          (err: unknown) => done({ status: 'error', ctrls: [], err: errText(err) }),
        )
      }
    })
  }

  function syncSpecs(client: StudioReadClient, fk: S, ver: S): void {
    const lk = fk ? `${fk}|${ver}` : ''
    if (!lk) {
      if (s.key || s.status !== 'idle' || s.client !== client) {
        s.seq += 1
        patch({ status: 'idle', key: '', client, ctrls: [], err: undefined, showErr: false })
      }
      return
    }
    if (lk !== s.key || client !== s.client) {
      loadSpecs(client, fk, ver, lk)
    }
  }

  return () => {
    const p = handle.props
    const { rawSnapshot: raw, studioClient: client, readOnly: ro } = p
    const v = M.readFormRequestModel(raw)
    const sel = v.forms.length ? Math.min(Math.max(0, s.sel), v.forms.length - 1) : 0
    s.sel = sel
    const st = v.forms[sel]
    const [fk, ver] = [st ? D.formKey(st) : '', st?.version || 'ZJDE0001']
    const env = p.environment?.trim() || client.environment || 'JD Edwards'
    const emit: Emit = (xs) => (xs.length > 0 ? p.onPatchWire(xs) : undefined)
    syncSpecs(client, fk, ver)
    const retry = () =>
      fk ? (loadSpecs(client, fk, ver, `${fk}|${ver}`), requestRender(handle)) : undefined
    const ctx: Ctx = { p, v, s, sel, env, emit, set }
    const forms = v.forms.map((f, i) => (i === sel ? M.nameFormPressActions(f, s.ctrls) : f))
    const view = { ...v, forms }
    const baseP = { rawSnapshot: raw, view, stepIndex: sel, readOnly: ro, onPatchWire: emit }
    const detail = D.renderFormRequestDetail({
      ...baseP,
      studioClient: client,
      formControls: s.ctrls,
    })
    const panes = {
      masterLabel: 'Forms',
      detailLabel: 'Selected form',
      asideLabel: 'Form controls',
    }
    const aside = renderControlsPane(ctx, st, fk)
    const masterAbove = v.forms.length <= 1
    const split = { ...panes, master: renderMaster(ctx), detail, aside, masterAbove }
    const work = P.renderEditorMasterDetail(split)
    const moreBase = D.renderFormRequestMoreOptions(baseP)
    const rec =
      !ro && p.recorderDoc && p.onApplyRecorded ? (
        <FormRecorderPanel
          {...{ doc: p.recorderDoc, studioClient: client, onApplyCompiled: p.onApplyRecorded }}
        />
      ) : null
    const [notices, moreOptions] = [renderNotices(ctx, fk, retry), rec ? [moreBase, rec] : moreBase]
    const keptEntries = extractKeptAsSavedEntries('form_request', raw)
    return P.renderComponentEditorSurface({ notices, work, moreOptions, keptEntries })
  }
}

const g1 = { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', minWidth: 0 } as const
const tr = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } as const
const fx = { display: 'flex', alignItems: 'center', gap: '8px' } as const
const tab = { fontSize: T.xs, color: C.textSecondary, fontVariantNumeric: 'tabular-nums' } as const
const bd = `1px solid ${C.border}`
const col0Css = css(g1)
const col4Css = css({ ...g1, gap: '4px' })
const col8Css = css({ ...g1, gap: '8px' })
const fxCss = css({ ...fx, flexWrap: 'wrap' })
const titleCss = css({ fontSize: T.sm, fontWeight: 600, color: C.text })
const subCss = css({ margin: 0, fontSize: T.xs, color: C.textSecondary })
const cntCss = css(tab)
const posCss = css({ ...tab, fontWeight: 600, minWidth: '16px' })
const stCss = css({ ...fx, gap: '4px', minHeight: '20px', fontSize: T.xs, color: C.textSecondary })
const rowB = { ...fx, justifyContent: 'space-between', minHeight: density.rowHeight, minWidth: 0 }
const rowCss = css({ ...rowB, padding: '4px', borderBottom: bd })
const selRowCss = css({ background: C.brandTint })
const mainCss = css({ minWidth: 0, flex: 1 })
const stepBodyCss = css({ ...fx, alignItems: 'baseline', minWidth: 0 })
const metaCss = css({ ...fx, flexWrap: 'wrap', gap: '4px' })
const nameCss = css({ ...tr, fontSize: T.sm, color: C.text })
const monoCss = css({ ...tr, fontFamily: font.mono, fontSize: T.xxs, color: C.textSecondary })
const acts = { display: 'inline-flex', alignItems: 'center', gap: '4px', flexShrink: 0 } as const
const actsCss = css({ ...acts, '& button': { minWidth: '28px', minHeight: '28px' } })
// One form or none: its row sits beside the title on one line, with no rule of its own.
const strip = { ...fx, flexWrap: 'wrap', gap: '4px 16px', minWidth: 0 } as const
const stripCss = css({ ...strip, '& > :nth-child(2)': { flex: '1 1 240px' } })
const stripRowCss = css({ ...rowB, padding: '4px', borderRadius: '6px' })
const errB = { margin: 0, padding: '8px', background: C.surfaceSubtle, fontFamily: font.mono }
const errCss = css({ ...errB, fontSize: T.xs, color: C.text, whiteSpace: 'pre-wrap' })
