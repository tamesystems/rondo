import { effectsOf } from './effects.ts'
import * as IR from './graph-ir.ts'
type S = string
type N = number
type B = boolean
type U = unknown
type Rec = Readonly<Record<S, U>>
type Path = readonly IR.WirePathSegment[]
type WP = readonly IR.WirePatch[]
export type AttachmentEditorMode = 'media_object' | 'blob_table'
export type AttachmentBlobCrudOp = 'SELECT' | 'INSERT' | 'UPDATE' | 'DELETE'
type Sw1 = 'appendOnNewLine' | 'htmlText' | 'richText'
export type AttachmentMoSwitchKey = Sw1 | 'keepTempFiles' | 'overwriteFile'
export type AttachmentBlobFieldKey = 'ddAlias' | 'type' | 'value'
export type AttachmentBlobFieldSeed = Readonly<Partial<Record<AttachmentBlobFieldKey, S>>>
export type AttachmentMoKeyView = NonNullable<ReturnType<typeof mkMoKey>>
export type AttachmentBlobFieldView = ReturnType<typeof mkBlobField>
export type AttachmentEditableFlags = ReturnType<typeof readEditableFlags>
export type AttachmentEditorView = ReturnType<typeof readAttachmentEditorModel>
export type AttachmentModeSwitchPlan = ReturnType<typeof planAttachmentModeSwitch>
export const ATTACHMENT_MODE_LABELS: Readonly<Record<AttachmentEditorMode, S>> = {
  media_object: 'Attachments on a record',
  blob_table: 'File stored in a table',
}
export const ATTACHMENT_BLOB_CRUD_LABELS: Readonly<Record<AttachmentBlobCrudOp, S>> = {
  SELECT: 'Read',
  INSERT: 'Add',
  UPDATE: 'Replace',
  DELETE: 'Delete',
}
const CRUD_OPS = ['SELECT', 'INSERT', 'UPDATE', 'DELETE'] as const
export const ATTACHMENT_BLOB_CRUD_OPTIONS = CRUD_OPS.map((value) => ({
  value,
  label: ATTACHMENT_BLOB_CRUD_LABELS[value],
})) as readonly Readonly<{ value: AttachmentBlobCrudOp; label: S }>[]
export const ATTACHMENT_MUTATES_JDE_LABEL = 'Changes JD Edwards data'
const SCHEMA = IR.getFamilySchema('attachment_request')
const { readWirePath: rp, schemaFieldPath: fp, buildFieldPatches: bfp, readSchemaField: rf } = IR
const fieldS = (id: S) => SCHEMA.fields.find((f) => f.id === id) as IR.FamilyFieldSpec
const fP = (id: S, r: Rec) => fp(fieldS(id), r)
const isRec = (v: U): v is Rec => v !== null && typeof v === 'object' && !Array.isArray(v)
const asRec = (v: U): Rec => (isRec(v) ? v : {})
const recs = (v: U): [Rec, N][] =>
  (Array.isArray(v) ? (v as U[]) : []).flatMap((x, i) => (isRec(x) ? [[x, i]] : []))
const rs = (v: U) => (typeof v === 'string' ? v : '')
const str = (v: U) => rs(v).trim()
const bl = (v: U) => (typeof v === 'boolean' ? v : undefined)
const txt = (v: U) =>
  typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v)) ? String(v) : ''
const at = (r: Rec, p: Path) => rp(r, p).value
const len = (r: Rec, p: Path) => (Array.isArray(at(r, p)) ? (at(r, p) as U[]).length : 0)
const w = (s: S) => s.split(' ')
const fmt = IR.formatWirePath
const editAt = (p: Path) => IR.isWirePathEditable('attachment_request', fmt(p))
const verifyAt = (p: Path) => IR.isWirePathVerified('attachment_request', fmt(p))
const SW_STR = 'appendOnNewLine htmlText richText keepTempFiles overwriteFile'
const MO_SWITCHES = w(SW_STR) as readonly AttachmentMoSwitchKey[]
const FLAT_BLOB_KEYS = w('blobTableName blobCrudOp blobColumnAlias blobFileName')
const MO_CLEAR_KEYS = w(
  `moStructure structureName gtStructureName moKey mediaObjectKey moKeys action attachmentAction mediaObjectAction moAction ${SW_STR}`,
)
const FLAT_KEYS = [
  ...MO_CLEAR_KEYS,
  ...w('blobTable isBlobTable blobTableDetails'),
  ...FLAT_BLOB_KEYS,
]
const S0: Path = ['serviceRequestSteps', 0, 'type']
const stepBase = (r: Rec): Path =>
  !('serviceRequestSteps' in r) && FLAT_KEYS.some((k) => k in r) ? [] : ['serviceRequestSteps', 0]
const dP = (r: Rec, ...s: IR.WirePathSegment[]): Path => [...stepBase(r), 'blobTableDetails', ...s]
const bP = (r: Rec, base: Path, id: S, key: S): Path => {
  const p = fP(id, r)
  return rp(r, p).present || (base.length === 0 && !('blobTableDetails' in r))
    ? p
    : [...base, 'blobTableDetails', key]
}
function isUnverifiedGate(path: Path): B {
  const norm = fmt(path).replaceAll(/\[\d*\]/g, '[]')
  const hits = (p: S) => norm === p || norm.startsWith(`${p}.`) || norm.startsWith(`${p}[`)
  return IR.UNVERIFIED_WIRE_SPELLINGS.some(
    (item) => item.componentId === 'attachment_request' && item.wirePaths.some(hits),
  )
}
const canDesc = (r: Rec, p: Path) =>
  p.slice(1).every((seg, i) => {
    const c = rp(r, p.slice(0, i + 1))
    return !c.present || (typeof seg === 'number' ? Array.isArray(c.value) : isRec(c.value))
  })
const canIns = (r: Rec, p: Path) => canDesc(r, p) && (!rp(r, p).present || Array.isArray(at(r, p)))
const seed = (r: Rec, p: Path): WP =>
  p[0] === 'serviceRequestSteps' && !rp(r, S0).present
    ? [{ op: 'set', path: S0, value: 'attachments' }]
    : []
function pp(r: Rec, path: Path, value: U, clr = false): WP {
  const c = canDesc(r, path) ? rp(r, path) : undefined
  if (!c || (clr && !c.present)) {
    return []
  }
  if (clr) {
    return [{ op: 'clear', path }]
  }
  return c.present && !IR.diffWireTrees(c.value, value).length
    ? []
    : [...seed(r, path), { op: 'set', path, value }]
}
function ppStr(r: Rec, path: Path, value: S | undefined): WP {
  if (value === undefined) {
    return pp(r, path, undefined, true)
  }
  return value === '' && !rp(r, path).present ? [] : pp(r, path, value)
}
const clearPaths = (r: Rec, paths: readonly Path[]): WP =>
  paths.flatMap((path) => (canDesc(r, path) && rp(r, path).present ? [{ op: 'clear', path }] : []))
function mkMoKey(item: U, index: N, rawIndex: N, base: Path) {
  const wirePath: Path = [...base, 'moKeys', rawIndex]
  if (typeof item === 'string' || (typeof item === 'number' && Number.isFinite(item))) {
    return { index, rawIndex, wirePath, name: '', value: String(item) }
  }
  if (!isRec(item)) {
    return undefined
  }
  const name = str(item['name'] ?? item['key'] ?? item['ddAlias'] ?? item['column'] ?? item['id'])
  const value = txt(item['value'] ?? item['input'] ?? item['defaultValue'])
  return { index, rawIndex, wirePath, name, value }
}
const readMoKeys = (raw: U, base: Path): readonly AttachmentMoKeyView[] =>
  (Array.isArray(raw) ? (raw as U[]) : []).reduce<AttachmentMoKeyView[]>((acc, item, ri) => {
    const row = mkMoKey(item, acc.length, ri, base)
    return row ? [...acc, row] : acc
  }, [])
const mkBlobField = (r: Rec, index: N, rawIndex: N, base: Path) => ({
  index,
  rawIndex,
  wirePath: [...base, 'blobTableDetails', 'blobTableFields', rawIndex] as Path,
  ddAlias: str(r['ddAlias']),
  type: str(r['type']),
  value: txt(r['value']),
})
function readEditableFlags(raw: Rec, base: Path) {
  const mP = (k: S): Path => [...base, k]
  const sw = (k: AttachmentMoSwitchKey) => !isUnverifiedGate(mP(k))
  const bE = (id: S, k: S) => editAt(bP(raw, base, id, k))
  const crudP = bP(raw, base, 'blobCrudOp', 'crudOp')
  const g1 = {
    gtStructureName: editAt(mP('gtStructureName')),
    gtStructureNameVerified: verifyAt(mP('gtStructureName')),
  }
  const g2 = { moKeys: editAt(mP('moKeys')), moKeysVerified: verifyAt(mP('moKeys')) }
  const g3 = { action: editAt(mP('action')), actionVerified: verifyAt(mP('action')) }
  const g4 = {
    appendOnNewLine: sw('appendOnNewLine'),
    htmlText: sw('htmlText'),
    richText: sw('richText'),
  }
  const g5 = { keepTempFiles: sw('keepTempFiles'), overwriteFile: sw('overwriteFile') }
  const g6 = {
    blobTable: editAt(fP('isBlobTable', raw)),
    blobTableName: bE('blobTableName', 'tableName'),
  }
  const g7 = {
    blobColumnAlias: bE('blobColumnAlias', 'blobColumnAlias'),
    blobFileName: bE('blobFileName', 'fileName'),
  }
  const g8 = { blobCrudOp: fieldS('blobCrudOp').verified !== false && !isUnverifiedGate(crudP) }
  return { ...g1, ...g2, ...g3, ...g4, ...g5, ...g6, ...g7, ...g8 }
}
/** Returns whether this Attachment component mutates JD Edwards data, matching effects.ts 1:1. */
export function changesJdeData(raw: Rec): B {
  return effectsOf('attachment_request', raw).some((e) => e.kind === 'write-jde')
}
/** Reads a pure, lossless Attachments (MO + BLOB) view resolved through FamilySchema. */
export function readAttachmentEditorModel(raw: Rec) {
  const basePath = stepBase(raw)
  const step = asRec(at(raw, basePath))
  const d = asRec(step['blobTableDetails'])
  const isBlobTable = bl(rf(SCHEMA, raw, 'isBlobTable'))
  const hasBlob = isRec(step['blobTableDetails']) || FLAT_BLOB_KEYS.some((k) => k in step)
  const mode: AttachmentEditorMode =
    isBlobTable === true || (isBlobTable !== false && hasBlob) ? 'blob_table' : 'media_object'
  const [gt, moS] = [
    str(step['gtStructureName']),
    str(step['moStructure'] ?? step['structureName']),
  ]
  const act = str(
    step['action'] ?? step['attachmentAction'] ?? step['mediaObjectAction'] ?? step['moAction'],
  )
  const op = IR.openDomainToString(
    rf(SCHEMA, raw, 'blobCrudOp') as IR.OpenDomainValue | undefined,
  ).trim()
  const m1 = { structureName: gt || moS, gtStructureName: gt, moStructure: moS, action: act }
  const m2 = {
    moKey: str(rf(SCHEMA, raw, 'mediaObjectKey')),
    moKeys: readMoKeys(step['moKeys'], basePath),
  }
  const m3 = { appendOnNewLine: bl(step['appendOnNewLine']), htmlText: bl(step['htmlText']) }
  const m4 = { richText: bl(step['richText']), keepTempFiles: bl(step['keepTempFiles']) }
  const mediaObject = { ...m1, ...m2, ...m3, ...m4, overwriteFile: bl(step['overwriteFile']) }
  const crudOpLabel = ATTACHMENT_BLOB_CRUD_LABELS[op.toUpperCase() as AttachmentBlobCrudOp] ?? op
  const b1 = { tableName: str(rf(SCHEMA, raw, 'blobTableName')), targetType: str(d['targetType']) }
  const b2 = { blobColumnAlias: str(rf(SCHEMA, raw, 'blobColumnAlias')), crudOp: op, crudOpLabel }
  const b3 = { fileName: rs(rf(SCHEMA, raw, 'blobFileName')), removeFile: bl(d['removeFile']) }
  const b4 = {
    statusVariable: str(d['statusVariable']),
    numRowsChangedVariable: str(d['numRowsChangedVariable']),
  }
  const blobTableFields = recs(d['blobTableFields']).map(([r, ri], i) =>
    mkBlobField(r, i, ri, basePath),
  )
  const blob = { ...b1, ...b2, ...b3, ...b4, blobTableFields }
  const top = { mode, isFlat: basePath.length === 0, basePath, isBlobTable }
  return {
    ...top,
    changesJdeData: changesJdeData(raw),
    mediaObject,
    blob,
    editableFlags: readEditableFlags(raw, basePath),
  }
}
const noun = (n: N, one: S, many: S) => (n > 0 ? `${n} ${n === 1 ? one : many}` : '')
function joinSummary(parts: readonly S[]): S {
  const b =
    parts.length > 1
      ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1) ?? ''}`
      : (parts[0] ?? '')
  return b ? `${b.slice(0, 1).toUpperCase()}${b.slice(1)} will be removed` : ''
}
const GATED_MO_KEYS = w('gtStructureName moKeys action')
const KNOWN_BLOB_DETAIL_KEYS = new Set(
  w(
    'tableName targetType blobColumnAlias crudOp fileName removeFile statusVariable numRowsChangedVariable blobTableFields',
  ),
)
const planRes = (parts: readonly S[], patches: WP, blockedReason = '') => ({
  blocked: blockedReason !== '',
  blockedReason,
  needsConfirmation: blockedReason === '' && parts.length > 0,
  discardSummary: blockedReason === '' ? joinSummary(parts) : '',
  patches: blockedReason === '' ? patches : ([] as WP),
})
const hasBlobCfg = (b: AttachmentEditorView['blob']) =>
  b.removeFile !== undefined ||
  Boolean(
    b.tableName ||
    b.targetType ||
    b.blobColumnAlias ||
    b.crudOp ||
    b.fileName.trim() ||
    b.statusVariable ||
    b.numRowsChangedVariable,
  )
/** Plans an Attachments mode switch with plain-English confirmation and exact WirePatch[]. */
export function planAttachmentModeSwitch(raw: Rec, nextAttachmentMode: AttachmentEditorMode) {
  const v = readAttachmentEditorModel(raw)
  const base = {
    currentMode: v.mode,
    nextMode: nextAttachmentMode,
    currentLabel: ATTACHMENT_MODE_LABELS[v.mode],
    nextLabel: ATTACHMENT_MODE_LABELS[nextAttachmentMode],
  }
  if (v.mode === nextAttachmentMode) {
    return { ...base, ...planRes([], []) }
  }
  const bp = v.basePath
  const flagP = canDesc(raw, fP('isBlobTable', raw))
    ? bfp(SCHEMA, raw, 'isBlobTable', nextAttachmentMode === 'blob_table')
    : []
  if (nextAttachmentMode === 'media_object') {
    const details = at(raw, [...bp, 'blobTableDetails'])
    if (isRec(details) && Object.keys(details).some((k) => !KNOWN_BLOB_DETAIL_KEYS.has(k))) {
      return {
        ...base,
        ...planRes(
          [],
          [],
          'Keep File stored in a table mode so saved file table details are not removed.',
        ),
      }
    }
    const parts = [
      hasBlobCfg(v.blob) ? 'the file table settings' : '',
      noun(v.blob.blobTableFields.length, 'row key', 'row keys'),
    ].filter(Boolean)
    const clears = clearPaths(raw, [
      [...bp, 'blobTableDetails'],
      ...FLAT_BLOB_KEYS.map((k) => [...bp, k]),
    ])
    return { ...base, ...planRes(parts, [...flagP, ...clears]) }
  }
  if (GATED_MO_KEYS.some((k) => rp(raw, [...bp, k]).present && !editAt([...bp, k]))) {
    return {
      ...base,
      ...planRes(
        [],
        [],
        'Keep Attachments on a record mode so saved record attachment settings are not removed.',
      ),
    }
  }
  const m = v.mediaObject
  const parts = [
    m.structureName || m.action || m.moKey ? 'the record attachment settings' : '',
    noun(m.moKeys.length, 'record key', 'record keys'),
    MO_SWITCHES.some((k) => m[k] === true) ? 'text and file options' : '',
  ].filter(Boolean)
  const clears = clearPaths(
    raw,
    MO_CLEAR_KEYS.map((k) => [...bp, k]),
  )
  return { ...base, ...planRes(parts, [...flagP, ...clears]) }
}
export function buildAttachmentModeOptions(raw: Rec, disabled: B) {
  const hints: Readonly<Record<AttachmentEditorMode, S>> = {
    media_object: 'Read or update attachments linked to a JD Edwards record',
    blob_table: 'Read or write a file stored in a JD Edwards table column',
  }
  return (['media_object', 'blob_table'] as const).map((value) => {
    const plan = planAttachmentModeSwitch(raw, value)
    return {
      value,
      label: ATTACHMENT_MODE_LABELS[value],
      disabled: disabled || plan.blocked,
      hint: plan.blocked ? plan.blockedReason : hints[value],
    }
  })
}
const pBlob = (r: Rec, id: S, key: S, v: S | undefined): WP =>
  ppStr(r, bP(r, stepBase(r), id, key), v)
export const patchAttachmentMoSwitch = (r: Rec, k: AttachmentMoSwitchKey, v: B | undefined): WP =>
  pp(r, [...stepBase(r), k], v, v === undefined)
export const patchAttachmentBlobTableName = (r: Rec, v: S | undefined): WP =>
  pBlob(r, 'blobTableName', 'tableName', v)
export const patchAttachmentBlobTargetType = (r: Rec, v: S | undefined): WP =>
  ppStr(r, dP(r, 'targetType'), v)
export const patchAttachmentBlobColumnAlias = (r: Rec, v: S | undefined): WP =>
  pBlob(r, 'blobColumnAlias', 'blobColumnAlias', v)
export const patchAttachmentBlobCrudOp = (r: Rec, v: AttachmentBlobCrudOp | undefined): WP =>
  pBlob(r, 'blobCrudOp', 'crudOp', v)
export const patchAttachmentBlobFileName = (r: Rec, v: S | undefined): WP =>
  pBlob(r, 'blobFileName', 'fileName', v)
export const patchAttachmentBlobRemoveFile = (r: Rec, v: B | undefined): WP =>
  pp(r, dP(r, 'removeFile'), v, v === undefined)
export const patchAttachmentBlobStatusVariable = (r: Rec, v: S | undefined): WP =>
  ppStr(r, dP(r, 'statusVariable'), v)
export const patchAttachmentBlobNumRowsVariable = (r: Rec, v: S | undefined): WP =>
  ppStr(r, dP(r, 'numRowsChangedVariable'), v)
export function patchInsertAttachmentBlobField(r: Rec, s?: AttachmentBlobFieldSeed, pos?: N): WP {
  const path = dP(r, 'blobTableFields')
  if (!canIns(r, path)) {
    return []
  }
  const rows = readAttachmentEditorModel(r).blob.blobTableFields
  const index =
    pos === undefined || pos >= rows.length ? len(r, path) : (rows[Math.max(0, pos)]?.rawIndex ?? 0)
  const value = { ddAlias: s?.ddAlias ?? '', type: s?.type ?? '', value: s?.value ?? '' }
  return [...seed(r, path), { op: 'insert', path, index, value }]
}
export function patchAttachmentBlobField(
  r: Rec,
  i: N,
  f: AttachmentBlobFieldKey,
  v: S | undefined,
): WP {
  const row = readAttachmentEditorModel(r).blob.blobTableFields[i]
  return row ? pp(r, [...row.wirePath, f], v, v === undefined) : []
}
export function patchMoveAttachmentBlobField(r: Rec, fromIndex: N, toIndex: N): WP {
  const rows = readAttachmentEditorModel(r).blob.blobTableFields
  const [from, to] = [rows[fromIndex], rows[toIndex]]
  if (!from || !to || fromIndex === toIndex) {
    return []
  }
  const path = dP(r, 'blobTableFields')
  return [{ op: 'move', path, fromIndex: from.rawIndex, toIndex: to.rawIndex }]
}
export function patchDeleteAttachmentBlobField(r: Rec, i: N): WP {
  const row = readAttachmentEditorModel(r).blob.blobTableFields[i]
  return row ? [{ op: 'delete', path: row.wirePath.slice(0, -1), index: row.rawIndex }] : []
}
