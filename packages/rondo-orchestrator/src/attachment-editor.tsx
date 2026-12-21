import { css, type Handle, type RemixNode as RN } from 'remix/component'
import * as UI from '@tamesystems/rondo-ui'
import * as M from './attachment-editor-model.ts'
import * as P from './component-editor-primitives.tsx'
import { extractKeptAsSavedEntries, type WirePatch } from './graph-ir.ts'
import type { StudioReadClient, StudioTableColumnInfo } from './studio-client.ts'

type S = string
type N = number
type B = boolean
type Rec = Readonly<Record<S, unknown>>
type Emit = (patches: readonly WirePatch[]) => void
type Opt = UI.SelectOption
type Mode = M.AttachmentEditorMode
type Op = M.AttachmentBlobCrudOp
export interface AttachmentTableOption extends Opt {
  readonly targetType?: S | undefined
}
export interface AttachmentEditorProps {
  readonly rawSnapshot: Rec
  readonly studioClient?: StudioReadClient | undefined
  readonly readOnly?: B | undefined
  readonly canReserve?: B | undefined
  readonly onReserve?: (() => void) | undefined
  readonly environment?: S | undefined
  readonly offline?: B | undefined
  readonly valueOptions?: readonly UI.SelectOptionGroup[] | undefined
  readonly tableOptions?: readonly AttachmentTableOption[] | undefined
  readonly onSearchTables?: ((query: S) => Promise<readonly AttachmentTableOption[]>) | undefined
  readonly onPatchWire: Emit
}
const mkSt = (rr: () => void) => ({
  open: { f: undefined as N | undefined, k: undefined as N | undefined },
  flags: new Set<S>(),
  pend: undefined as Mode | undefined,
  rTab: [] as readonly AttachmentTableOption[],
  lk: { s: 'idle', key: '', cols: [], seq: 0 } as {
    s: 'idle' | 'loading' | 'ready' | 'error'
    key: S
    cl?: StudioReadClient | undefined
    cols: readonly StudioTableColumnInfo[]
    err?: S | undefined
    seq: N
  },
  upd: (fn: () => void) => (fn(), rr()),
})
type St = ReturnType<typeof mkSt>
type Ctx = { p: AttachmentEditorProps; v: M.AttachmentEditorView; ro: B; em: Emit; st: St }
const { Banner, Button: Btn, color: C, Field, font, Icon, LookupField: Lf, requestRender } = UI
const { SegmentedControl: Seg, Select, SelectField, StatusBadge, SwitchField: Sw } = UI
const { TextField: Tf, typeScale: T } = UI
const KEPT = 'Kept as saved'
const FAIL_G = 'Showing the saved file table settings. Enter column names directly'
const MO_H = 'Read or update attachments linked to a JD Edwards record'
const TBL_H = 'Read or write a file stored in a JD Edwards table column'
const MO_SW =
  'appendOnNewLine:Add to the end on a new line|htmlText:The text is HTML|richText:The text is rich text|keepTempFiles:Keep temporary files|overwriteFile:Overwrite existing files'
    .split('|')
    .map((x) => x.split(':') as [M.AttachmentMoSwitchKey, S])
const noop = () => undefined
const spn = (t: S, m?: ReturnType<typeof css>) => <span mix={m}>{t}</span>
const box = (m: ReturnType<typeof css>, ...xs: RN[]) => <div mix={m}>{xs}</div>
const cell = (k: S, node: RN) => <div {...{ key: k, mix: min0Css }}>{node}</div>
const shO = (c: N | undefined, r: N) => (c === undefined || c === r ? undefined : c - Number(c > r))
const tog = (st: St, k: S) => st.upd(() => (st.flags.has(k) ? st.flags.delete(k) : st.flags.add(k)))
const risk = () => (
  <StatusBadge tone="warning" icon="alert" label={M.ATTACHMENT_MUTATES_JDE_LABEL} />
)
const btn = (v: UI.ButtonVariant, l: S, onPress: () => void, ariaExpanded?: B) => (
  <Btn {...{ variant: v, size: 'sm' as const, ariaExpanded, onPress }}>{l}</Btn>
)
const tf = (id: S, label: S, value: S, disabled: B, onChange: (s: S) => void, hint?: S) => (
  <Tf {...{ id, label, value, disabled, hint, onChange }} />
)
const sw = (id: S, label: S, checked: B, disabled: B, onChange: (b: B) => void, key?: S) => (
  <Sw {...{ key, id, label, checked, disabled, onChange }} />
)
const addOpt = <O extends Opt>(opts: readonly O[], q: S, ci = false): readonly Opt[] => {
  const t = q.trim()
  const has = (o: Opt) => (ci ? o.value.toLowerCase() === t.toLowerCase() : o.value === t)
  return t && !opts.some(has) ? [...opts, { value: t, label: t }] : opts
}
const fltOpts = (opts: readonly Opt[], q: S): readonly Opt[] => {
  const nl = q.trim().toLowerCase()
  const hit = (o: Opt) => o.label.toLowerCase().includes(nl) || o.value.toLowerCase().includes(nl)
  return addOpt(nl ? opts.filter(hit) : opts, q, true)
}
const sec = (st: St, k: S, title: S, summary: readonly P.InspectorFact[], body: RN) => {
  const ck = `c:${k}`
  const s1 = { id: `att-sec-${k}`, title, summary, expanded: !st.flags.has(ck) }
  return P.renderInspectorSection({ ...s1, onToggle: () => tog(st, ck), body })
}
function valPick(c: Ctx, id: S, label: S, val: S, dis: B, onCh: (s: S) => void): RN {
  const grps = c.p.valueOptions
  if (!grps?.length) {
    return tf(id, label, val, dis, onCh)
  }
  const miss = Boolean(val.trim() && !grps.some((g) => g.options.some((o) => o.value === val)))
  const options = miss ? [{ value: val, label: `${val} (missing)` }] : undefined
  const s1 = { id, value: val, options, groups: grps, disabled: dis, onChange: onCh }
  const sel = <Select {...s1} placeholder={val ? undefined : 'Choose a value'} />
  const bdg = <StatusBadge tone="danger" icon="alert" label="Missing source" />
  return box(col4Css, <Field {...{ id, label }}>{sel}</Field>, miss ? <div>{bdg}</div> : null)
}
function renderNotices({ p, v, ro, st }: Ctx, retry?: () => void): readonly RN[] {
  const [tbl, show] = [v.blob.tableName.trim(), st.flags.has('err')]
  const headline = `Couldn't load columns${tbl ? ` for ${tbl}` : ''} from JD Edwards`
  const action = retry ? btn('secondary', 'Try again', retry) : undefined
  const bErr = btn('ghost', `${show ? 'Hide' : 'Show'} error details`, () => tog(st, 'err'), show)
  const pre = show ? <pre mix={errCss}>{st.lk.err}</pre> : null
  const errBox = st.lk.err ? box(col4Css, <div>{bErr}</div>, pre) : null
  const bP = { tone: 'warning' as const, headline, guidance: FAIL_G, action }
  const fail = v.mode === 'blob_table' && st.lk.s === 'error'
  const roP = { editable: !ro, canReserve: p.canReserve, onReserve: p.onReserve }
  return [fail ? box(col4Css, <Banner {...bP} />, errBox) : null, P.renderEditorReadOnlyBanner(roP)]
}
function renderMoTarget({ v, ro }: Ctx): RN {
  const [m, ef] = [v.mediaObject, v.editableFlags]
  const [stPh, aPh] = [m.structureName ? undefined : 'Not set', m.action ? undefined : 'Not set']
  const [stH, aH] = [ef.gtStructureName ? undefined : KEPT, ef.action ? undefined : KEPT]
  const st1 = { id: 'att-mo-structure', label: 'Attachment structure', value: m.structureName }
  const st2 = { placeholder: stPh, disabled: ro || !ef.gtStructureName, hint: stH, onChange: noop }
  const a1 = { id: 'att-mo-action', label: 'Action', value: m.action, placeholder: aPh }
  const a2 = { disabled: ro || !ef.action, hint: aH, onChange: noop }
  const aO = m.action ? [{ value: m.action, label: m.action }] : []
  const aSel = <SelectField {...a1} {...a2} options={aO} />
  const aCol = box(col4Css, aSel, v.changesJdeData ? <div>{risk()}</div> : null)
  const stEl = <Lf key="st" {...st1} {...st2} options={addOpt([], m.structureName)} />
  return P.renderEditorTargetBand({ ariaLabel: 'Attachment target', children: [stEl, aCol] })
}
function renderTarget(c: Ctx, srchT: (q: S) => Promise<readonly Opt[]>): RN {
  if (c.v.mode === 'media_object') {
    return renderMoTarget(c)
  }
  const { p, v, ro, em, st } = c
  const [raw, b, ef] = [p.rawSnapshot, v.blob, v.editableFlags]
  const all = [...(p.tableOptions ?? []), ...st.rTab]
  const onPickT = (val: S) => {
    const hit = all.find((o) => o.value === val)
    const p1 = M.patchAttachmentBlobTableName(raw, val)
    em([...p1, ...(hit?.targetType ? M.patchAttachmentBlobTargetType(raw, hit.targetType) : [])])
  }
  const t1 = { id: 'att-blob-table', label: 'Table', value: b.tableName }
  const t2 = { options: addOpt(all, b.tableName), disabled: ro || !ef.blobTableName }
  const tLf = <Lf {...t1} {...t2} onSearch={srchT} onChange={onPickT} />
  const tEl = <div {...{ key: 't', mix: monoOptCss }}>{tLf}</div>
  const cOpts = st.lk.cols.map((col) => ({ value: col.alias, label: col.title || col.alias }))
  const c1 = { id: 'att-blob-column', label: 'File column', value: b.blobColumnAlias }
  const onC = (x: S) => em(M.patchAttachmentBlobColumnAlias(raw, x))
  const c2 = { disabled: ro || !ef.blobColumnAlias, onChange: onC }
  const cSrch = (q: S) => Promise.resolve(fltOpts(cOpts, q))
  const cLf = <Lf {...c1} {...c2} options={addOpt(cOpts, b.blobColumnAlias)} onSearch={cSrch} />
  const hasC = st.lk.cols.length > 0 && st.lk.s !== 'error'
  const cBox = <div {...{ key: `c-${st.lk.key}`, mix: monoOptCss }}>{cLf}</div>
  const colEl = hasC ? cBox : <Tf key="c-typed" {...c1} {...c2} />
  return P.renderEditorTargetBand({ ariaLabel: 'File table target', children: [tEl, colEl] })
}
function renderMode({ p, v, ro, em, st }: Ctx) {
  const [raw, disabled] = [p.rawSnapshot, ro || !v.editableFlags.blobTable]
  const options: readonly P.EditorModeOption<Mode>[] = [
    { value: 'media_object', label: M.ATTACHMENT_MODE_LABELS.media_object, disabled, hint: MO_H },
    { value: 'blob_table', label: M.ATTACHMENT_MODE_LABELS.blob_table, disabled, hint: TBL_H },
  ]
  const onChange = (next: Mode) => {
    const plan = ro || next === v.mode ? undefined : M.planAttachmentModeSwitch(raw, next)
    if (!plan?.patches.length) {
      return
    }
    st.upd(() => (st.pend = plan.needsConfirmation ? next : undefined))
    if (!plan.needsConfirmation) {
      em(plan.patches)
    }
  }
  const m1 = { id: 'att-mode', ariaLabel: 'Attachment mode', activeValue: v.mode, options }
  const pl = st.pend !== undefined ? M.planAttachmentModeSwitch(raw, st.pend) : undefined
  const close = () => st.upd(() => (st.pend = undefined))
  const onConfirm = () => (close(), em(pl?.patches ?? []))
  const mP = pl?.needsConfirmation ? { open: true, ...pl, onCancel: close, onConfirm } : undefined
  const modal = mP ? P.renderModeSwitchConfirmModal(mP) : undefined
  return { modeBar: P.renderEditorModeBar({ ...m1, onChange }), modal }
}
function statusBody(s: St['lk']['s'], off: B, tbl: S, env: S): RN {
  if (s === 'loading') {
    const ic = <Icon key="i" name="loader" size={14} color={C.textSecondary} />
    return [ic, spn('Checking against JD Edwards…')]
  }
  if (off) {
    return <StatusBadge tone="neutral" icon="info" label="Sample data" />
  }
  return s === 'ready' && tbl ? spn(`Loaded from ${env}`) : null
}
function renderBlobFields(c: Ctx): RN {
  const { p, v, ro: readOnly, em, st } = c
  const [raw, rows] = [p.rawSnapshot, v.blob.blobTableFields]
  const setF = (i?: N) => st.upd(() => (st.open.f = i))
  const edF = (i: N, f: M.AttachmentBlobFieldKey) => (x: S) =>
    em(M.patchAttachmentBlobField(raw, i, f, x))
  const renderSummary = (r: M.AttachmentBlobFieldView) => {
    const col = r.ddAlias ? <code mix={monoCss}>{r.ddAlias}</code> : spn('Unnamed column', subCss)
    const rest = [r.type ? spn(r.type, subCss) : null, r.value ? spn(r.value) : null]
    return <span mix={fxCss}>{[col, ...rest]}</span>
  }
  const renderEditor = (r: M.AttachmentBlobFieldView, i: N) => [
    cell('c', tf(`att-blob-field-col-${i}`, 'Column', r.ddAlias, readOnly, edF(i, 'ddAlias'))),
    cell('t', tf(`att-blob-field-type-${i}`, 'Type', r.type, readOnly, edF(i, 'type'))),
    cell('v', valPick(c, `att-blob-field-val-${i}`, 'Value', r.value, readOnly, edF(i, 'value'))),
  ]
  const onAdd = () => (setF(rows.length), em(M.patchInsertAttachmentBlobField(raw)))
  const onMove = (i: N, d: -1 | 1) => {
    setF(i + d)
    em(M.patchMoveAttachmentBlobField(raw, i, i + d))
  }
  const onRemove = (i: N) => (setF(shO(st.open.f, i)), em(M.patchDeleteAttachmentBlobField(raw, i)))
  const [emptyText, addLabel, removeLabel] = ['No row keys yet', 'Add row key', 'Remove row key']
  const p1 = { id: 'att-blob-fields', rows, renderSummary, renderEditor, emptyText }
  const p2 = { addLabel, removeLabel, readOnly, expandedIndex: st.open.f, onExpandedChange: setF }
  const list = P.renderRowList({ ...p1, ...p2, onAdd, onMove, onRemove })
  return sec(st, 'fields', 'Which row', [{ count: rows.length, noun: 'key' }], list)
}
function renderBlobWork(c: Ctx): RN {
  const { p, v, ro, em, st } = c
  const [raw, b, ef] = [p.rawSnapshot, v.blob, v.editableFlags]
  const off = p.offline === true || p.studioClient?.mode === 'offline'
  const env = p.environment?.trim() || p.studioClient?.environment || 'JD Edwards'
  const stBody = statusBody(st.lk.s, off, b.tableName.trim(), env)
  const stDiv = <div {...{ 'data-blob-schema-status': st.lk.s, mix: stCss }}>{stBody}</div>
  const stEl = p.studioClient || p.offline ? stDiv : null
  const cOps = M.ATTACHMENT_BLOB_CRUD_OPTIONS.map((o) => ({ ...o, disabled: ro || !ef.blobCrudOp }))
  const s1 = { role: 'group' as const, ariaLabel: 'Action', value: b.crudOp.toUpperCase() as Op }
  const onOp = (op: Op) => em(M.patchAttachmentBlobCrudOp(raw, op))
  const segEl = <Seg {...s1} options={cOps} onChange={onOp} />
  const actRow = box(fxCss, segEl, v.changesJdeData ? risk() : null)
  const actBlock = box(col4Css, spn('Action', lblCss), actRow)
  const eS = (fn: (r: Rec, x: S) => readonly WirePatch[]) => (x: S) => em(fn(raw, x))
  const [fD, rmL] = [ro || !ef.blobFileName, 'Remove the uploaded file afterwards']
  const [pF, pSt] = [eS(M.patchAttachmentBlobFileName), eS(M.patchAttachmentBlobStatusVariable)]
  const pRw = eS(M.patchAttachmentBlobNumRowsVariable)
  const pRm = (ck: B) => em(M.patchAttachmentBlobRemoveFile(raw, ck))
  const fileEl = valPick(c, 'att-blob-file-name', 'File name', b.fileName, fD, pF)
  const rmSw = sw('att-blob-remove-file', rmL, b.removeFile === true, ro, pRm)
  const stVar = tf('att-blob-status-var', 'Save the result to', b.statusVariable, ro, pSt)
  const rwL = 'Save the number of rows changed to'
  const rwVar = tf('att-blob-rows-var', rwL, b.numRowsChangedVariable, ro, pRw)
  const kids = [stEl, actBlock, fileEl, rmSw, box(gridCss, stVar, rwVar), renderBlobFields(c)]
  return <div {...{ 'data-attachment-blob': '', mix: col12Css }}>{kids}</div>
}
function renderMoWork({ p, v, ro, em, st }: Ctx): RN {
  const [raw, m, ef] = [p.rawSnapshot, v.mediaObject, v.editableFlags]
  const [keyDis, keyHint] = [ro || !ef.moKeys, ef.moKeys ? undefined : KEPT]
  const setK = (i?: N) => st.upd(() => (st.open.k = i))
  const keySum = (r: M.AttachmentMoKeyView) => {
    const kEl = r.name ? <code mix={monoCss}>{r.name}</code> : spn(`Key ${r.index + 1}`, subCss)
    return <span mix={fxCss}>{[kEl, spn(r.value)]}</span>
  }
  const keyEd = (r: M.AttachmentMoKeyView, i: N) => [
    cell('kn', tf(`att-mo-key-name-${i}`, 'Key name', r.name, keyDis, noop, keyHint)),
    cell('kv', tf(`att-mo-key-val-${i}`, 'Value', r.value, keyDis, noop, keyHint)),
  ]
  const hintP = keyHint ? <p mix={subCss}>{keyHint}</p> : null
  let keysBody: RN
  if (m.moKeys.length > 0) {
    const p1 = { id: 'att-mo-keys', rows: m.moKeys, renderSummary: keySum, renderEditor: keyEd }
    const p2 = { emptyText: 'No record keys saved', addLabel: 'Add key', removeLabel: 'Remove key' }
    const p3 = { readOnly: keyDis, expandedIndex: st.open.k, onExpandedChange: setK }
    const rl = P.renderRowList({ ...p1, ...p2, ...p3, onAdd: noop, onRemove: noop })
    keysBody = box(col8Css, hintP, rl)
  } else if (m.moKey) {
    keysBody = tf('att-mo-key', 'Record key', m.moKey, keyDis, noop, keyHint)
  } else {
    keysBody = box(col4Css, <p mix={subCss}>No record keys saved</p>, hintP)
  }
  const kN = m.moKeys.length
  const sum: readonly P.InspectorFact[] = kN ? [{ count: kN, noun: 'key' }] : [m.moKey]
  const sws = MO_SW.map(([k, l]) => {
    const onSw = (ck: B) => em(M.patchAttachmentMoSwitch(raw, k, ck))
    return sw(`att-mo-${k}`, l, m[k] === true, ro || !ef[k], onSw, k)
  })
  const kids = [sec(st, 'moKeys', 'Record keys', sum, keysBody), box(col8Css, ...sws)]
  return <div {...{ 'data-attachment-mo': '', mix: col12Css }}>{kids}</div>
}
/** Native §6.10 Attachments editor (Attachments on a record and File stored in a table). */
export function AttachmentEditor(handle: Handle<AttachmentEditorProps>) {
  const st = mkSt(() => requestRender(handle))
  function loadSchema(cl: StudioReadClient, table: S): void {
    const seq = ++st.lk.seq
    st.lk = { s: 'loading', key: table, cl, cols: [], err: undefined, seq }
    st.flags.delete('err')
    const live = () => !handle.signal.aborted && st.lk.seq === seq
    const done = (patch: Partial<St['lk']>) =>
      live() && st.upd(() => (st.lk = { ...st.lk, ...patch }))
    handle.queueTask(() => {
      if (live()) {
        void cl.getTableOrViewSchema(table).then(
          (cols) => done({ s: 'ready', cols, err: undefined }),
          (e: unknown) =>
            done({ s: 'error', cols: [], err: e instanceof Error ? e.message : String(e) }),
        )
      }
    })
  }
  function syncSchema(cl: StudioReadClient | undefined, active: B, tbl: S): void {
    if (!active || !cl || !tbl) {
      if (st.lk.key || st.lk.s !== 'idle' || st.lk.cl !== cl) {
        st.lk = { s: 'idle', key: '', cl, cols: [], err: undefined, seq: st.lk.seq + 1 }
      }
    } else if (tbl !== st.lk.key || cl !== st.lk.cl) {
      loadSchema(cl, tbl)
    }
  }
  return () => {
    const p = handle.props
    const [raw, ro] = [p.rawSnapshot, p.readOnly === true]
    const v = M.readAttachmentEditorModel(raw)
    const em: Emit = (xs) => (xs.length > 0 ? p.onPatchWire(xs) : undefined)
    st.pend = st.pend !== undefined && (v.mode === st.pend || ro) ? undefined : st.pend
    const [tbl, cl] = [v.blob.tableName.trim(), p.studioClient]
    syncSchema(cl, v.mode === 'blob_table', tbl)
    const retry = cl && tbl ? () => st.upd(() => loadSchema(cl, tbl)) : undefined
    const srchT = (q: S) => {
      const fn = p.onSearchTables
      if (!fn) {
        return Promise.resolve(fltOpts(p.tableOptions ?? [], q))
      }
      return fn(q).then((xs) => (handle.signal.aborted || (st.rTab = xs), addOpt(xs, q, true)))
    }
    const ctx: Ctx = { p, v, ro, em, st }
    const { modeBar, modal } = renderMode(ctx)
    const [notices, target] = [renderNotices(ctx, retry), renderTarget(ctx, srchT)]
    const work = v.mode === 'blob_table' ? renderBlobWork(ctx) : renderMoWork(ctx)
    const keptEntries = extractKeptAsSavedEntries('attachment_request', raw)
    return P.renderComponentEditorSurface({ notices, target, modeBar, work, keptEntries, modal })
  }
}
const g1 = { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', minWidth: 0 } as const
const col = (gap?: S) => css({ ...g1, ...(gap ? { gap } : {}) })
const [min0Css, col4Css] = [css({ minWidth: 0 }), col('4px')]
const [col8Css, col12Css] = [col('8px'), col('12px')]
const gA = { ...g1, gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '8px' }
const fxB = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' } as const
const [gridCss, fxCss] = [css(gA), css(fxB)]
const subB = { fontSize: T.xs, color: C.textSecondary } as const
const [lblCss, subCss] = [css({ ...subB, fontWeight: 600 }), css({ ...subB, margin: 0 })]
const monoCss = css({ fontFamily: font.mono, fontSize: T.xxs, color: C.textSecondary })
const moB = { minWidth: 0, '& [role="option"] > span + span': { fontFamily: font.mono } }
const monoOptCss = css(moB)
const stCss = css({ ...subB, display: 'flex', alignItems: 'center', gap: '4px', minHeight: '20px' })
const errB = { margin: 0, padding: '8px', background: C.surfaceSubtle, fontFamily: font.mono }
const errCss = css({ ...errB, fontSize: T.xs, color: C.text, whiteSpace: 'pre-wrap' })
