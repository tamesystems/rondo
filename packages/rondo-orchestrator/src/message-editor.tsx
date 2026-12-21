import { css, type Handle, type RemixNode as RN } from 'remix/component'
import * as UI from '@tamesystems/rondo-ui'
import * as P from './component-editor-primitives.tsx'
import * as IR from './graph-ir.ts'
import * as M from './message-notification-model.ts'

type S = string
type N = number
type B = boolean
type Rec = Readonly<Record<S, unknown>>
type Emit = (patches: readonly IR.WirePatch[]) => void
type Opt = UI.SelectOption
type Groups = readonly UI.SelectOptionGroup[]
type Mode = M.MessageContentMode
type SearchFn = (query: S) => Promise<readonly Opt[]>
type ScKey = 'application' | 'formName' | 'version'
type ListK = 'sc' | 'att'

export interface MessageEditorProps {
  readonly rawSnapshot: Rec
  readonly readOnly?: B | undefined
  readonly canReserve?: B | undefined
  readonly onReserve?: (() => void) | undefined
  readonly valueOptions?: Groups | undefined
  readonly applicationOptions?: readonly Opt[] | undefined
  readonly formOptions?: readonly Opt[] | undefined
  readonly versionOptions?: readonly Opt[] | undefined
  readonly templateOptions?: readonly Opt[] | undefined
  readonly onSearchApplications?: SearchFn | undefined
  readonly onSearchForms?: SearchFn | undefined
  readonly onSearchVersions?: SearchFn | undefined
  readonly onSearchTemplates?: SearchFn | undefined
  readonly onPatchWire: Emit
}

const mkSt = (rr: () => void) => ({
  closed: new Set<S>(),
  open: new Map<ListK, N>(),
  attName: '',
  attVal: '',
  upd: (fn: () => void) => (fn(), rr()),
})
type St = ReturnType<typeof mkSt>
type Ctx = { p: MessageEditorProps; raw: Rec; v: M.MessageEditorView; ro: B; em: Emit; st: St }

const { color: C, font, LookupField: Lf, requestRender, SegmentedControl: Seg } = UI
const { Select, TextAreaField: Ta, TextField: Tf, typeScale: T } = UI
const RECIP_NOTE = "Kept as saved from Oracle's Studio. Recipient lists are read-only here"
const SYS_OPTS = IR.ORCHESTRATION_SYSTEM_VALUES.map((s) => ({
  value: s.name,
  label: `${s.name} (${s.type})`,
}))
const SYS_GROUPS: Groups = [{ label: 'System values', options: SYS_OPTS }]
const MODES: readonly (readonly [Mode, S, S])[] = [
  ['plain', 'Plain text', 'Sends the message body as plain text'],
  ['rich', 'Rich text', 'Formats the message body as rich text'],
  ['template', 'Template', 'Uses a JD Edwards data dictionary message template'],
]
const BUCKETS: readonly (readonly ['to' | 'cc' | 'bcc', S])[] = [
  ['to', 'To'],
  ['cc', 'Cc'],
  ['bcc', 'Bcc'],
]

const box = (m: ReturnType<typeof css>, ...xs: RN[]) => <div mix={m}>{xs}</div>
const spn = (t: S, m?: ReturnType<typeof css>) => <span mix={m}>{t}</span>
const mono = (t: S) => (t ? <code mix={monoCss}>{t}</code> : null)
const trunc = (s: S) => (s.trim().length > 48 ? `${s.trim().slice(0, 47).trimEnd()}…` : s.trim())
const shift = (cur: N | undefined, rm: N): N | undefined =>
  cur === undefined || cur === rm ? undefined : cur - Number(cur > rm)
const tog = (st: St, k: S) =>
  st.upd(() => (st.closed.has(k) ? st.closed.delete(k) : st.closed.add(k)))
const setOpen = (st: St, k: ListK, i?: N) =>
  st.upd(() => (i === undefined ? st.open.delete(k) : st.open.set(k, i)))
const withSaved = (opts: readonly Opt[], saved: S): readonly Opt[] => {
  const t = saved.trim()
  return t && !opts.some((o) => o.value === t) ? [...opts, { value: t, label: t }] : opts
}
const tf = (id: S, label: S, value: S, disabled: B, onChange: (s: S) => void, key?: S) => (
  <Tf {...{ key, id, label, value, disabled, onChange }} />
)
const sec = (st: St, k: S, title: S, summary: readonly P.InspectorFact[], body: RN): RN => {
  const p = { id: `message-sec-${k}`, title, summary, expanded: !st.closed.has(k), body }
  return P.renderInspectorSection({ ...p, onToggle: () => tog(st, k) })
}

function insertToken(fieldId: S, current: S, selected: S): S {
  const token = `\${${selected}}`
  const el = typeof document === 'undefined' ? null : document.getElementById(fieldId)
  const ok = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
  if (ok && el.value === current) {
    const [a, b] = [el.selectionStart, el.selectionEnd]
    if (a !== null && b !== null && (a > 0 || b > 0 || document.activeElement === el)) {
      return `${current.slice(0, a)}${token}${current.slice(b)}`
    }
  }
  return `${current}${token}`
}

function fieldOrLookup(
  a: readonly [S, S, S, B],
  onChange: (next: S) => void,
  opts?: readonly Opt[],
  onSearch?: SearchFn,
  key?: S,
): RN {
  const [id, label, value, disabled] = a
  if (opts?.length || onSearch) {
    const options = withSaved(opts ?? [], value)
    return <Lf {...{ key, id, label, value, disabled, options, onSearch, onChange }} />
  }
  return tf(id, label, value, disabled, onChange, key)
}

function rowList<R>(
  k: ListK,
  meta: S,
  rows: readonly R[],
  ops: readonly [(r: R) => RN, (r: R, i: N) => RN, () => void, (i: N) => void],
  { ro, st }: Ctx,
): RN {
  const [id = '', emptyText = '', addLabel = '', removeLabel = ''] = meta.split('|')
  const [renderSummary, renderEditor, onAdd, onRemove] = ops
  const p1 = { id, rows, renderSummary, renderEditor, emptyText, addLabel, removeLabel }
  const onExpandedChange = (i?: N) => setOpen(st, k, i)
  const p2 = { expandedIndex: st.open.get(k), onExpandedChange, readOnly: ro, onAdd, onRemove }
  return P.renderRowList({ ...p1, ...p2 })
}

function renderRecipients({ v, st }: Ctx): RN {
  const total = v.recipients.to.length + v.recipients.cc.length + v.recipients.bcc.length
  const groups = BUCKETS.map(([b, lbl]) => {
    const items = v.recipients[b]
    const rows = items.map((it, i) => (
      <div key={`${b}-${i}`} mix={recipRowCss}>
        {[spn(it.value || 'Unnamed recipient', valCss), mono(it.type)]}
      </div>
    ))
    const body = items.length === 0 ? <p mix={subCss}>None</p> : box(col0Css, rows)
    return <div {...{ key: b, mix: col4Css }}>{[spn(lbl, lblCss), body]}</div>
  })
  const note = !v.recipientsEditable ? <p mix={subCss}>{RECIP_NOTE}</p> : null
  const sum: readonly P.InspectorFact[] = [{ count: total, noun: 'recipient' }]
  return sec(st, 'recipients', 'Recipients', sum, box(col8Css, note, groups))
}

function renderSubject({ p, raw, v, ro, em, st }: Ctx): RN {
  const dis = ro || !v.editableFlags.subject
  const groups = p.valueOptions?.length ? p.valueOptions : SYS_GROUPS
  const onIns = (sel: S) =>
    sel && !dis ? em(M.patchMessageSubject(raw, insertToken('message-subject', v.subject, sel))) : 0
  const s1 = { id: 'message-subject-insert', ariaLabel: 'Insert a value into subject', value: '' }
  const s2 = { size: 'xs' as const, width: 'auto' as const, placeholder: 'Insert a value' }
  const s3 = { resetAfterChange: true, groups, disabled: dis, onChange: onIns }
  const subj = tf('message-subject', 'Subject', v.subject, dis, (s) =>
    em(M.patchMessageSubject(raw, s)),
  )
  const body = box(col8Css, box(insRowCss, <Select {...s1} {...s2} {...s3} />), subj)
  return sec(st, 'subject', 'Subject', v.subject.trim() ? [trunc(v.subject)] : [], body)
}

function renderMessage({ p, raw, v, ro, em, st }: Ctx): RN {
  const hint = MODES.find(([m]) => m === v.contentMode)?.[2]
  const options = MODES.map(([value, label]) => ({ value, label, disabled: ro }))
  const onMode = (next: Mode) =>
    !ro
      ? em(M.patchMessageContentMode(raw, next, next === 'template' ? v.templateName : undefined))
      : 0
  const tplSum = v.templateName ? ['Template', v.templateName] : ['Template']
  const sum = ({ plain: [], rich: ['Rich text'], template: tplSum } as const)[v.contentMode]
  const onTpl = (s: S) => em(M.patchMessageContentMode(raw, 'template', s))
  const onBody = (s: S) => em(M.patchMessageBody(raw, s))
  const taP = { id: 'message-body', label: 'Message body', rows: 6, value: v.body }
  const tplA: readonly [S, S, S, B] = ['message-template', 'Template', v.templateName, ro]
  const editor =
    v.contentMode === 'template' ? (
      fieldOrLookup(tplA, onTpl, p.templateOptions, p.onSearchTemplates)
    ) : (
      <Ta {...taP} disabled={ro || !v.editableFlags.body} onChange={onBody} />
    )
  const seg1 = { role: 'group' as const, ariaLabel: 'Message format', value: v.contentMode }
  const seg = <Seg<Mode> {...seg1} options={options} onChange={onMode} />
  const body = box(col12Css, box(col4Css, seg, hint ? <p mix={subCss}>{hint}</p> : null), editor)
  return sec(st, 'message', 'Message', sum, body)
}

function renderShortcut(ctx: Ctx): RN {
  const { p, raw, v, ro, em, st } = ctx
  const [sc, ef] = [v.shortcut, v.editableFlags]
  const target = [sc.application, sc.formName, sc.version].filter(Boolean).join(' / ')
  const onAdd = () => (
    setOpen(st, 'sc', sc.inputs.length),
    em(M.patchInsertMessageShortcutInput(raw))
  )
  const onRemove = (i: N) => (
    setOpen(st, 'sc', shift(st.open.get('sc'), i)),
    em(M.patchDeleteMessageShortcutInput(raw, i))
  )
  const sumRow = (r: M.MessageShortcutInputView) => {
    const head = r.id ? mono(r.id) : spn('Unnamed parameter')
    return <span mix={fxCss}>{[head, r.value ? spn(r.value, subCss) : null]}</span>
  }
  const edRow = (r: M.MessageShortcutInputView, i: N) => {
    const f = (k: M.MessageShortcutInputFieldKey) => (s: S) =>
      em(M.patchMessageShortcutInputField(raw, i, k, s))
    return [
      tf(`message-shortcut-in-id-${i}`, 'ID', r.id, ro, f('id'), 'id'),
      tf(`message-shortcut-in-val-${i}`, 'Value', r.value, ro, f('value'), 'val'),
    ]
  }
  const scF = (k: S, lbl: S, key: ScKey, ed: B, opts?: readonly Opt[], srch?: SearchFn) => {
    const onCh = (s: S) => em(M.patchMessageShortcut(raw, { [key]: s }))
    return fieldOrLookup([`message-shortcut-${k}`, lbl, sc[key], ro || !ed], onCh, opts, srch, k)
  }
  const [ao, fo, vo] = [p.applicationOptions, p.formOptions, p.versionOptions]
  const [as, fs, vs] = [p.onSearchApplications, p.onSearchForms, p.onSearchVersions]
  const f1 = scF('app', 'Application', 'application', ef.shortcutApp, ao, as)
  const f2 = scF('form', 'Form', 'formName', ef.shortcutForm, fo, fs)
  const f3 = scF('version', 'Version', 'version', ef.shortcutVersion, vo, vs)
  const meta = 'message-shortcut-inputs|No values passed to this application|Add value|Remove value'
  const list = rowList('sc', meta, sc.inputs, [sumRow, edRow, onAdd, onRemove], ctx)
  const body = box(
    col12Css,
    box(fgCss, f1, f2, f3),
    box(col4Css, spn('Values to pass', lblCss), list),
  )
  const sum: readonly P.InspectorFact[] = [target, { count: sc.inputs.length, noun: 'value' }]
  return sec(st, 'shortcut', 'Link to an application', sum, body)
}

function renderAttachments(ctx: Ctx): RN {
  const { raw, v, ro, em, st } = ctx
  const onAdd = () => {
    const seed = { name: st.attName.trim(), value: st.attVal.trim() }
    st.upd(() => (st.open.set('att', v.attachments.length), (st.attName = ''), (st.attVal = '')))
    em(M.patchInsertMessageAttachment(raw, seed))
  }
  const onRemove = (i: N) => (
    setOpen(st, 'att', shift(st.open.get('att'), i)),
    em(M.patchDeleteMessageAttachment(raw, i))
  )
  const sumRow = (a: M.MessageAttachmentView) => {
    const val = a.value && a.value !== a.name ? spn(a.value, subCss) : null
    return (
      <span mix={fxCss}>{[spn(a.name || a.value || 'Unnamed attachment'), val, mono(a.type)]}</span>
    )
  }
  const edRow = (a: M.MessageAttachmentView) => {
    const [n, val, t] = [a.name || 'Not set', a.value || 'Not set', a.type]
    const tEl = t ? spn(`Type: ${t}`, subCss) : null
    return box(col4Css, spn(`Name: ${n}`, subCss), spn(`Value: ${val}`, subCss), tEl)
  }
  const meta = 'message-attachments|No attachments yet|Add attachment|Remove attachment'
  const list = rowList('att', meta, v.attachments, [sumRow, edRow, onAdd, onRemove], ctx)
  const onN = (s: S) => st.upd(() => (st.attName = s))
  const onV = (s: S) => st.upd(() => (st.attVal = s))
  const d1 = tf('message-att-draft-name', 'Attachment name', st.attName, false, onN)
  const d2 = tf('message-att-draft-val', 'Attachment value', st.attVal, false, onV)
  const body = box(col12Css, ro ? null : box(fgCss, d1, d2), list)
  const sum: readonly P.InspectorFact[] = [{ count: v.attachments.length, noun: 'attachment' }]
  return sec(st, 'attachments', 'Attachments', sum, body)
}

/** Dedicated §6.7 Message (`SREQ/MESSAGE`) component editor. */
export function MessageEditor(handle: Handle<MessageEditorProps>) {
  const st = mkSt(() => requestRender(handle))
  return () => {
    const p = handle.props
    const [raw, ro] = [p.rawSnapshot, p.readOnly === true]
    const v = M.readMessageEditorModel(raw)
    const em: Emit = (xs) => (xs.length > 0 ? p.onPatchWire(xs) : undefined)
    const ctx: Ctx = { p, raw, v, ro, em, st }
    const roP = { editable: !ro, canReserve: p.canReserve, onReserve: p.onReserve }
    const secs = [renderRecipients, renderSubject, renderMessage, renderShortcut, renderAttachments]
    const work = (
      <div {...{ 'data-message-editor': '', mix: col0Css }}>{secs.map((f) => f(ctx))}</div>
    )
    const keptEntries = IR.extractKeptAsSavedEntries('message', raw)
    return P.renderComponentEditorSurface({
      notices: [P.renderEditorReadOnlyBanner(roP)],
      work,
      keptEntries,
    })
  }
}

const g1 = { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', minWidth: 0 } as const
const col = (gap?: S) => css({ ...g1, ...(gap ? { gap } : {}) })
const [col0Css, col4Css, col8Css, col12Css] = [col(), col('4px'), col('8px'), col('12px')]
const fg = {
  ...g1,
  gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
  alignItems: 'start',
}
const [fgCss, insRowCss] = [
  css({ ...fg, gap: '8px' }),
  css({ display: 'flex', justifyContent: 'flex-end' }),
]
const fxB = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' } as const
const fxCss = css(fxB)
const recipRowCss = css({
  ...fxB,
  justifyContent: 'space-between',
  padding: '8px 0',
  borderBottom: `1px solid ${C.border}`,
})
const [subB, valCss] = [
  { fontSize: T.xs, color: C.textSecondary },
  css({ fontSize: T.sm, color: C.text }),
]
const [lblCss, subCss] = [css({ ...subB, fontWeight: 600 }), css({ ...subB, margin: 0 })]
const monoCss = css({ fontFamily: font.mono, fontSize: T.xxs, color: C.textSecondary })
