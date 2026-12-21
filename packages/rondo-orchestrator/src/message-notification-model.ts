import * as IR from './graph-ir.ts'
type S = string
type N = number
type B = boolean
type U = unknown
type Rec = Readonly<Record<S, U>>
type Path = readonly IR.WirePathSegment[]
type WP = readonly IR.WirePatch[]
type Idx = { readonly rawIndex: N }
type ScId = 'shortcutApp' | 'shortcutForm' | 'shortcutVersion'
type ScKey = 'application' | 'formName' | 'version'
export type MessageContentMode = 'plain' | 'rich' | 'template'
export type MessageShortcutInputFieldKey = 'id' | 'value'
export type ShortcutPatch = Readonly<Partial<Record<ScKey, S | undefined>>>
export type MessageShortcutInputSeed = Readonly<Partial<Record<'id' | 'value', S>>>
export type MessageAttachmentSeed = S | Readonly<Partial<Record<'name' | 'value' | 'type', S>>>
export type NotificationFlagKey = 'oncePerSubscriber' | 'allowSubscriberOverrides' | 'actionable'
type InS = Record<'name' | 'type', S> & Record<'displayName' | 'defaultValue', S | undefined>
export type NotificationInputFieldValueMap = Readonly<
  InS & Record<'required' | 'useBlankDefault', B | undefined>
>
export type NotificationInputFieldKey = keyof NotificationInputFieldValueMap
export type NotificationInputSeed = Readonly<Partial<NotificationInputFieldValueMap>>
type MonB = Record<'monitorOnStart' | 'monitorAllEnvironments' | 'monitorAllUsers', B | undefined>
export type NotificationMonitoringFlagMap = Readonly<
  MonB & Record<'monitorEnvironments' | 'monitorUsers', readonly S[] | undefined>
>
export type MessageRecipientSummary = NonNullable<ReturnType<typeof recRecip>>
export type MessageShortcutInputView = ReturnType<typeof mkScIn>
export type MessageAttachmentView = NonNullable<ReturnType<typeof mkAtt>>
export type NotificationInputView = ReturnType<typeof mkNtfIn>
export type NotificationSectionSummaries = ReturnType<typeof summarizeNotificationSections>
export type MessageEditorView = ReturnType<typeof readMessageEditorModel>
export type NotificationEditorView = ReturnType<typeof readNotificationEditorModel>
type MInF = MessageShortcutInputFieldKey
type NInF = NotificationInputFieldKey
type NInM = NotificationInputFieldValueMap
type NMonM = NotificationMonitoringFlagMap
const [MSG_S, NTF_S] = [IR.getFamilySchema('message'), IR.getFamilySchema('notification')]
const { readWirePath: rp, schemaFieldPath: fp, buildFieldPatches: bfp, readSchemaField: rf } = IR
const fS = (s: IR.FamilySchema, id: S) => s.fields.find((f) => f.id === id) as IR.FamilyFieldSpec
const sP = (s: IR.FamilySchema, id: S, r: Rec) => fp(fS(s, id), r)
const isRec = (v: U): v is Rec => v !== null && typeof v === 'object' && !Array.isArray(v)
const asRec = (v: U): Rec => (isRec(v) ? v : {})
const recs = (v: U): [Rec, N][] =>
  (Array.isArray(v) ? (v as U[]) : []).flatMap((x, i) => (isRec(x) ? [[x, i]] : []))
const rs = (v: U) => (typeof v === 'string' ? v : '')
const str = (v: U) => rs(v).trim()
const bl = (v: U) => (typeof v === 'boolean' ? v : undefined)
const txt = (v: U) =>
  typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v)) ? String(v) : ''
const sArr = (v: U): readonly S[] =>
  Array.isArray(v) ? v.filter((x): x is S => typeof x === 'string' && x.trim() !== '') : []
const at = (r: Rec, p: Path) => rp(r, p).value
const len = (r: Rec, p: Path) => (Array.isArray(at(r, p)) ? (at(r, p) as U[]).length : 0)
const def = (o: Rec) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined))
const w = (s: S) => s.split(' ')
const pick = (r: Rec, ks: S) => r[w(ks).find((k) => r[k] !== undefined) ?? '']
const fmt = IR.formatWirePath
const eM = (p: Path) => IR.isWirePathEditable('message', fmt(p))
const eN = (p: Path) => IR.isWirePathEditable('notification', fmt(p))
const vP = IR.isWirePathVerified
const vM = (p: Path) => vP('message', fmt(p))
const S0: Path = ['serviceRequestSteps', 0, 'type']
const M_FL = w(
  'msgAsRichText messageBodyAsRichText ddTemplate attachments shortcut to cc bcc recipients',
)
const SC_S = 'application:shortcutApp formName:shortcutForm version:shortcutVersion'
const SC_M = w(SC_S).map((x) => x.split(':') as [ScKey, ScId])
const msgBase = (r: Rec): Path => {
  const p = sP(MSG_S, 'subject', r)
  const h = !('serviceRequestSteps' in r) && M_FL.some((k) => k in r)
  return p[0] !== 'serviceRequestSteps' || h ? [] : p.slice(0, -1)
}
const canDesc = (r: Rec, p: Path) =>
  p.slice(1).every((seg, i) => {
    const c = rp(r, p.slice(0, i + 1))
    return !c.present || (typeof seg === 'number' ? Array.isArray(c.value) : isRec(c.value))
  })
const canIns = (r: Rec, p: Path) => canDesc(r, p) && (!rp(r, p).present || Array.isArray(at(r, p)))
const sdM = (r: Rec, p: Path): WP => {
  const need = p[0] === 'serviceRequestSteps' && !rp(r, S0).present
  return need ? [{ op: 'set', path: S0, value: 'messageRequest' }] : []
}
const isSd = (p: IR.WirePatch) => p.op === 'set' && fmt(p.path) === fmt(S0)
function dedupeSd(ps: WP): WP {
  let seen = false
  return ps.filter((p) => !isSd(p) || (!seen && ((seen = true), true)))
}
type RP = ReturnType<typeof rp>
const ppC = (p: Path, c: RP): WP => (c.present ? [{ op: 'clear', path: p }] : [])
const ppS = (r: Rec, p: Path, v: U, c: RP, sd: B): WP => {
  const same = c.present && !IR.diffWireTrees(c.value, v).length
  return same ? [] : [...(sd ? sdM(r, p) : []), { op: 'set', path: p, value: v }]
}
const ppO = (r: Rec, p: Path, v: U, cl: B, sd: B, c: RP) => (cl ? ppC(p, c) : ppS(r, p, v, c, sd))
const pp = (r: Rec, p: Path, v: U, cl = false, sd = false): WP =>
  canDesc(r, p) ? ppO(r, p, v, cl, sd, rp(r, p)) : []
const pStrV = (s: IR.FamilySchema, r: Rec, id: S, v: S, c: RP): WP =>
  v === '' && !c.present ? [] : bfp(s, r, id, v)
const pStrO = (s: IR.FamilySchema, r: Rec, id: S, v: S | undefined, cl: B, p: Path, c: RP): WP =>
  v === undefined || (v === '' && cl) ? ppC(p, c) : pStrV(s, r, id, v, c)
const pStr = (s: IR.FamilySchema, r: Rec, id: S, v: S | undefined, cl = false): WP => {
  const p = sP(s, id, r)
  return canDesc(r, p) ? pStrO(s, r, id, v, cl, p, rp(r, p)) : []
}
const iIx = (xs: readonly Idx[], n: N, pos?: N) =>
  pos === undefined || pos >= xs.length ? n : (xs[Math.max(0, pos)]?.rawIndex ?? 0)
const insRec = (r: Rec, p: Path, xs: readonly Idx[], val: U, pos?: N, sd = false): WP => {
  const op: IR.WirePatch = { op: 'insert', path: p, index: iIx(xs, len(r, p), pos), value: val }
  return canIns(r, p) ? [...(sd ? sdM(r, p) : []), op] : []
}
const editRec = (r: Rec, p: Path, i: N, f: S, v: U, h = recs(at(r, p))[i]): WP =>
  h ? pp(r, [...p, h[1], f], v, v === undefined) : []
const delRec = (r: Rec, p: Path, i: N, h = recs(at(r, p))[i]): WP =>
  h ? [{ op: 'delete', path: p, index: h[1] }] : []
const tplKey = (r: Rec): S => ['ddAlias', 'name'].find((k) => k in r) ?? 'templateName'
const readTplO = (v: U): readonly [S, 'none' | 'object', readonly Rec[]] =>
  isRec(v)
    ? [str(pick(v, 'templateName ddAlias name')), 'object', recs(v['parameter']).map(([r]) => r)]
    : ['', 'none', []]
const readTpl = (v: U): readonly [S, 'none' | 'string' | 'object', readonly Rec[]] =>
  typeof v === 'string' ? [v.trim(), 'string', []] : readTplO(v)
function recRecip(it: U, bucket: 'to' | 'cc' | 'bcc', wirePath: Path) {
  if (typeof it === 'string') {
    return it.trim() ? { bucket, type: '', value: it.trim(), wirePath } : undefined
  }
  const type = isRec(it) ? str(pick(it, 'type recipientType addressType')) : ''
  const v = isRec(it) ? txt(pick(it, 'value address email user addressNumber name')).trim() : ''
  return type || v ? { bucket, type, value: v, wirePath } : undefined
}
function readBkt(ext: Rec, base: Path, b: 'to' | 'cc' | 'bcc') {
  const k = b in ext ? b : `${b}_recipient`
  const rv = ext[k]
  const raw: readonly U[] = rv === undefined ? [] : ([] as U[]).concat(rv)
  const pOf = (i: N): Path => (Array.isArray(rv) ? [...base, k, i] : [...base, k])
  return raw.flatMap((it, i) => [recRecip(it, b, pOf(i))].filter((x) => x !== undefined))
}
const mkScIn = (r: Rec, index: N, rawIndex: N, p: Path) => {
  const wirePath: Path = [...p, rawIndex]
  return { index, rawIndex, wirePath, id: txt(r['id']).trim(), value: rs(r['value']) }
}
const mkAttR = (it: Rec, index: N, rawIndex: N, wirePath: Path) => {
  const name = str(pick(it, 'name fileName variable value'))
  const value = rs(pick(it, 'value variable fileName name'))
  return { index, rawIndex, wirePath, name, value, type: str(pick(it, 'type contentType')) }
}
const mkAtt = (it: U, index: N, rawIndex: N, b: Path) => {
  const wp: Path = [...b, 'attachments', rawIndex]
  if (typeof it === 'string') {
    return { index, rawIndex, wirePath: wp, name: it.trim(), value: it, type: '' }
  }
  return isRec(it) ? mkAttR(it, index, rawIndex, wp) : undefined
}
const readAtts = (v: U, base: Path) =>
  (Array.isArray(v) ? (v as U[]) : []).reduce<MessageAttachmentView[]>((o, it, ri) => {
    const a = mkAtt(it, o.length, ri, base)
    return a ? [...o, a] : o
  }, [])
const readSc = (s: IR.FamilySchema, r: Rec, ps: readonly [Path, Path, Path]) => {
  const [application, formName, version] = SC_M.map(([, id]) => str(rf(s, r, id))) as [S, S, S]
  const [applicationPath, formNamePath, versionPath] = ps
  return { application, formName, version, applicationPath, formNamePath, versionPath }
}
const msgRich = (e: Rec): MessageContentMode =>
  e['msgAsRichText'] === true || e['messageBodyAsRichText'] === true ? 'rich' : 'plain'
const msgModeOf = (e: Rec, sh: S, t: S): MessageContentMode =>
  sh === 'string' || t !== '' || str(e['templateName']) !== '' ? 'template' : msgRich(e)
/** Reads a pure, lossless Message (`SREQ/MESSAGE`) view resolved through FamilySchema. */
export function readMessageEditorModel(raw: Rec) {
  const [basePath, subjectPath] = [msgBase(raw), sP(MSG_S, 'subject', raw)]
  const [bodyPath, ext] = [sP(MSG_S, 'body', raw), asRec(at(raw, basePath))]
  const scP = SC_M.map(([, id]) => sP(MSG_S, id, raw)) as [Path, Path, Path]
  const [tplN, tplS] = readTpl(ext['ddTemplate'])
  const icP: Path = [...basePath, 'shortcut', 'formInterconnect', 'formInputs']
  const [rTo, rCc, rBcc] = w('to cc bcc').map((k) => vM([...basePath, k])) as [B, B, B]
  const [subject, body] = [rs(rf(MSG_S, raw, 'subject')), rs(rf(MSG_S, raw, 'body'))]
  const [contentMode, templateName] = [msgModeOf(ext, tplS, tplN), tplN || str(ext['templateName'])]
  const msgAsRichText = bl(ext['msgAsRichText'])
  const messageBodyAsRichText = bl(ext['messageBodyAsRichText'])
  const [isFlat, attachments] = [basePath.length === 0, readAtts(ext['attachments'], basePath)]
  const inputs = recs(at(raw, icP)).map(([r, ri], i) => mkScIn(r, i, ri, icP))
  const shortcut = { ...readSc(MSG_S, raw, scP), inputs }
  const [to, cc] = [readBkt(ext, basePath, 'to'), readBkt(ext, basePath, 'cc')]
  const recipients = { to, cc, bcc: readBkt(ext, basePath, 'bcc') }
  const ef1 = { subject: eM(subjectPath), body: eM(bodyPath), shortcutApp: eM(scP[0]) }
  const ef2 = { shortcutForm: eM(scP[1]), shortcutVersion: eM(scP[2]), recipientsTo: rTo }
  const editableFlags = { ...ef1, ...ef2, recipientsCc: rCc, recipientsBcc: rBcc }
  const g1 = { isFlat, basePath, subject, subjectPath, body, bodyPath, contentMode }
  const g2 = { msgAsRichText, messageBodyAsRichText, templateName, shortcut, attachments }
  return { ...g1, ...g2, recipients, recipientsEditable: rTo && rCc && rBcc, editableFlags }
}
export const patchMessageSubject = (r: Rec, v: S | undefined): WP => pStr(MSG_S, r, 'subject', v)
export const patchMessageBody = (r: Rec, v: S | undefined): WP => pStr(MSG_S, r, 'body', v)
function modeTail(r: Rec, b: Path, e: Rec, sh: S, curT: S, next: MessageContentMode, tpl?: S): WP {
  const clr = (k: S) => pp(r, [...b, k], undefined, true)
  if (next !== 'template') {
    return [...clr('ddTemplate'), ...clr('templateName')]
  }
  const tk = tplKey(asRec(e['ddTemplate']))
  const tp: Path = sh === 'object' ? [...b, 'ddTemplate', tk] : [...b, 'ddTemplate']
  return pp(r, tp, tpl ?? curT, false, true)
}
export function patchMessageContentMode(r: Rec, nextMode: MessageContentMode, tplName?: S): WP {
  const b = msgBase(r)
  const e = asRec(at(r, b))
  const [curTpl, sh] = readTpl(e['ddTemplate'])
  const cur = msgModeOf(e, sh, curTpl)
  const same = tplName === undefined || tplName === (curTpl || str(e['templateName']))
  if (cur === nextMode && (nextMode !== 'template' || same)) {
    return []
  }
  const [rich, mR, mB] = [nextMode === 'rich', 'msgAsRichText', 'messageBodyAsRichText']
  const setR = cur === 'rich' || rich || mR in e
  const pR = setR ? pp(r, [...b, mR], rich, false, true) : []
  const pB = mB in e ? pp(r, [...b, mB], rich, false, true) : []
  return dedupeSd([...pR, ...pB, ...modeTail(r, b, e, sh, curTpl, nextMode, tplName)])
}
export const patchMessageShortcut = (r: Rec, patch: ShortcutPatch): WP =>
  dedupeSd(SC_M.flatMap(([k, id]) => (k in patch ? pStr(MSG_S, r, id, patch[k], true) : [])))
const msgIcP = (r: Rec): Path => [...msgBase(r), 'shortcut', 'formInterconnect', 'formInputs']
export function patchInsertMessageShortcutInput(r: Rec, s?: MessageShortcutInputSeed, pos?: N): WP {
  const p = msgIcP(r)
  const xs = recs(at(r, p)).map(([, rawIndex]) => ({ rawIndex }))
  return insRec(r, p, xs, { id: s?.id ?? '', value: s?.value ?? '' }, pos, true)
}
export const patchMessageShortcutInputField = (r: Rec, i: N, f: MInF, v: S | undefined) =>
  editRec(r, msgIcP(r), i, f, v)
export const patchDeleteMessageShortcutInput = (r: Rec, i: N) => delRec(r, msgIcP(r), i)
const attRow = (s?: MessageAttachmentSeed): U =>
  typeof s === 'string' ? s : def({ name: s?.name ?? '', value: s?.value ?? '', type: s?.type })
export function patchInsertMessageAttachment(r: Rec, s?: MessageAttachmentSeed, pos?: N): WP {
  const b = msgBase(r)
  const p: Path = [...b, 'attachments']
  return insRec(r, p, readAtts(at(r, p), b), attRow(s), pos, true)
}
export function patchDeleteMessageAttachment(r: Rec, i: N): WP {
  const b = msgBase(r)
  const h = readAtts(at(r, [...b, 'attachments']), b)[i]
  return h ? [{ op: 'delete', path: [...b, 'attachments'], index: h.rawIndex }] : []
}
const ntfAl = (r: Rec): B =>
  !('shortcut' in r) && w('shortcutApp shortcutForm shortcutVersion').some((k) => k in r)
const ntfScP = (r: Rec, id: ScId): Path => (ntfAl(r) ? [id] : sP(NTF_S, id, r))
const ntfInP = (r: Rec): Path =>
  Array.isArray(r['inputs']) && !('inputTypes' in r) ? ['inputs'] : ['inputTypes']
const mkNtfIn = (r: Rec, index: N, rawIndex: N, p: Path) => {
  const a = { index, rawIndex, wirePath: [...p, rawIndex] as Path, name: str(r['name']) }
  const b = { displayName: str(r['displayName']), type: str(r['type']) }
  const c = { required: bl(r['required']), defaultValue: txt(r['defaultValue']) }
  return { ...a, ...b, ...c, useBlankDefault: bl(r['useBlankDefault']) }
}
const nextInN = (xs: readonly NotificationInputView[], n = 1): S =>
  xs.some((x) => x.name === `Input_${n}`) ? nextInN(xs, n + 1) : `Input_${n}`
const monVer = () => vP('notification', 'monitoringLevel') && vP('orchestration', 'monitoringLevel')
/** Reads a pure, lossless Notification (`NTF`) view resolved through FamilySchema. */
export function readNotificationEditorModel(raw: Rec) {
  const nF = (id: S) => rf(NTF_S, raw, id)
  const [subjectPath, bodyPath] = [sP(NTF_S, 'subject', raw), sP(NTF_S, 'body', raw)]
  const scP = SC_M.map(([, id]) => ntfScP(raw, id)) as [Path, Path, Path]
  const [ddTemplateName, ddTemplateShape, ddTemplateParameters] = readTpl(raw['ddTemplate'])
  const [ip, monV] = [ntfInP(raw), monVer()]
  const isAliased = subjectPath[0] === 'subject' || bodyPath[0] === 'body' || ntfAl(raw)
  const a1 = { isAliased, notificationType: str(raw['notificationType'] ?? raw['type']) }
  const a2 = { oncePerSubscriber: bl(nF('oncePerSubscriber')), actionable: bl(nF('actionable')) }
  const allowSubscriberOverrides = bl(raw['allowSubscriberOverrides'])
  const a3 = { allowSubscriberOverrides, subject: rs(nF('subject')), subjectPath }
  const a4 = { body: rs(nF('body')), bodyPath, watchlistUDOName: str(nF('watchlistUDOName')) }
  const a5 = { watchlistName: str(raw['watchlistName']), ruleName: str(raw['ruleName']) }
  const a6 = { ruleUDOName: str(raw['ruleUDOName'] ?? raw['ruleObjectName']) }
  const a7 = { scheduleUDOName: str(nF('scheduleUDOName')), scheduleName: str(raw['scheduleName']) }
  const a8 = { shortcut: readSc(NTF_S, raw, scP), ddTemplateName, ddTemplateShape }
  const a9 = { ddTemplateParameters, moreActions: recs(raw['moreActions']).map(([r]) => r) }
  const includeBinaryInEmail = bl(asRec(raw['attachments'])['includeBinaryInEmail'])
  const inputs = recs(at(raw, ip)).map(([r, ri], i) => mkNtfIn(r, i, ri, ip))
  const a10 = { includeBinaryInEmail, inputs, inputTypesPath: ip }
  const a11 = { monitorOnStart: bl(raw['monitorOnStart']), monitoringLevelEditable: monV }
  const [mAllE, mAllU] = [bl(raw['monitorAllEnvironments']), bl(raw['monitorAllUsers'])]
  const [mEnv, mUsr] = [sArr(raw['monitorEnvironments']), sArr(raw['monitorUsers'])]
  const monitoringLevel = sArr(raw['monitoringLevel'])
  const a12 = { monitorAllEnvironments: mAllE, monitorEnvironments: mEnv }
  const a13 = { monitorAllUsers: mAllU, monitorUsers: mUsr, monitoringLevel }
  const e1 = { subject: eN(subjectPath), body: eN(bodyPath), shortcutApp: eN(scP[0]) }
  const e2 = { oncePerSubscriber: eN(['oncePerSubscriber']), shortcutForm: eN(scP[1]) }
  const e3 = { watchlistUDOName: eN(['watchlistUDOName']), shortcutVersion: eN(scP[2]) }
  const e4 = { scheduleUDOName: eN(['scheduleUDOName']), monitoringLevel: monV }
  const head = { ...a1, ...a2, ...a3, ...a4, ...a5, ...a6, ...a7, ...a8, ...a9 }
  return { ...head, ...a10, ...a11, ...a12, ...a13, editableFlags: { ...e1, ...e2, ...e3, ...e4 } }
}
const truncS = (s: S) => (s.trim().length > 48 ? `${s.trim().slice(0, 47).trimEnd()}…` : s.trim())
/** Computes non-zero §6.7 section header summaries for a Notification editor view. */
export const summarizeNotificationSections = (v: NotificationEditorView) => ({
  inputs: v.inputs.length > 0 ? String(v.inputs.length) : '',
  watchlist: v.watchlistName || v.watchlistUDOName,
  rule: v.ruleName || v.ruleUDOName,
  message: truncS(v.subject),
  schedule: v.scheduleName || v.scheduleUDOName,
  monitoring: v.monitorOnStart === true || v.monitoringLevel.length > 0 ? 'Monitored' : '',
})
const NTF_F = new Set<S>(w('oncePerSubscriber allowSubscriberOverrides actionable'))
const patchNtfF = (r: Rec, f: NotificationFlagKey, v: B | undefined): WP =>
  f === 'allowSubscriberOverrides' ? pp(r, [f], v, v === undefined) : bfp(NTF_S, r, f, v)
export const patchNotificationFlag = (r: Rec, f: NotificationFlagKey, v: B | undefined): WP =>
  NTF_F.has(f) ? patchNtfF(r, f, v) : []
export const patchNotificationSubject = (r: Rec, v: S | undefined) => pStr(NTF_S, r, 'subject', v)
export const patchNotificationBody = (r: Rec, v: S | undefined) => pStr(NTF_S, r, 'body', v)
const udoN = (r: Rec, nk: S, nV?: S): WP => (nV === undefined ? [] : pp(r, [nk], nV, nV === ''))
const udoPair = (r: Rec, idP: WP, nk: S, idV: S | undefined, nV?: S): WP => [
  ...idP,
  ...(idV ? udoN(r, nk, nV) : pp(r, [nk], undefined, true)),
]
export const patchNotificationWatchlist = (r: Rec, id: S | undefined, name?: S): WP =>
  udoPair(r, pStr(NTF_S, r, 'watchlistUDOName', id, true), 'watchlistName', id, name)
export const patchNotificationRule = (r: Rec, id: S | undefined, name?: S): WP => {
  const k = 'ruleObjectName' in r && !('ruleUDOName' in r) ? 'ruleObjectName' : 'ruleUDOName'
  return udoPair(r, pp(r, [k], id, !id), 'ruleName', id, name)
}
export const patchNotificationSchedule = (r: Rec, id: S | undefined, name?: S): WP =>
  udoPair(r, pStr(NTF_S, r, 'scheduleUDOName', id, true), 'scheduleName', id, name)
const ntfScOne = (r: Rec, al: B, id: ScId, v: S | undefined): WP =>
  al && !rp(r, [id]).present ? pp(r, [id], v, !v) : pStr(NTF_S, r, id, v, true)
export const patchNotificationShortcut = (r: Rec, patch: ShortcutPatch): WP =>
  SC_M.flatMap(([k, id]) => (k in patch ? ntfScOne(r, ntfAl(r), id, patch[k]) : []))
export const patchNotificationIncludeBinary = (r: Rec, v: B | undefined) =>
  pp(r, ['attachments', 'includeBinaryInEmail'], v, v === undefined)
const ddRecP = (r: Rec, cur: Rec, v: S | undefined): WP =>
  v === undefined
    ? [{ op: 'clear', path: ['ddTemplate'] }]
    : pp(r, ['ddTemplate', tplKey(cur)], v, v === '')
const ddStrP = (r: Rec, cur: U, v: S | undefined): WP =>
  cur !== undefined && typeof cur !== 'string' ? [] : pp(r, ['ddTemplate'], v, !v)
export const patchNotificationDdTemplate = (r: Rec, v: S | undefined): WP =>
  isRec(r['ddTemplate']) ? ddRecP(r, r['ddTemplate'], v) : ddStrP(r, r['ddTemplate'], v)
export function patchInsertNotificationInput(r: Rec, s?: NotificationInputSeed, pos?: N): WP {
  const p = ntfInP(r)
  const xs = recs(at(r, p)).map(([x, ri], i) => mkNtfIn(x, i, ri, p))
  const row = def({ ...s, name: s?.name ?? nextInN(xs), type: s?.type ?? 'String' })
  return insRec(r, p, xs, row, pos)
}
export const patchNotificationInputField = <K extends NInF>(r: Rec, i: N, f: K, v: NInM[K]) =>
  editRec(r, ntfInP(r), i, f, v)
export const patchDeleteNotificationInput = (r: Rec, i: N) => delRec(r, ntfInP(r), i)
const MON_K = new Set<S>(
  w('monitorOnStart monitorAllEnvironments monitorAllUsers monitorEnvironments monitorUsers'),
)
export const patchNotificationMonitoringFlag = <K extends keyof NMonM>(r: Rec, f: K, v: NMonM[K]) =>
  MON_K.has(f) ? pp(r, [f], v, v === undefined) : []
