import * as IR from './graph-ir.ts'

type S = string
type N = number
type B = boolean
type U = unknown
type Rec = Readonly<Record<S, U>>
type Path = readonly IR.WirePathSegment[]
type WP = readonly IR.WirePatch[]
type Idx = { readonly rawIndex: N }

export type CrossReferenceDirection = 'into_jde' | 'out_of_jde'
export type CrossReferenceThirdPartyMode = 'fixed' | 'value'
export type CrossReferenceKeyBucket = 'inputKeys' | 'outputKeys'

export interface OrderedKeySlot {
  readonly index: N
  readonly rawIndex: N
  readonly wirePath: Path
  readonly value: S
}

export type CrossReferenceEditorView = ReturnType<typeof readCrossReferenceEditorModel>
export type CrossReferenceEditableFlags = CrossReferenceEditorView['editableFlags']
export type WhiteListEditorView = ReturnType<typeof readWhiteListEditorModel>
export type WhiteListEditableFlags = WhiteListEditorView['editableFlags']

const XREF_S = IR.getFamilySchema('cross_reference')
const WL_S = IR.getFamilySchema('whitelist')
const { readWirePath: rp, schemaFieldPath: fp, buildFieldPatches: bfp, readSchemaField: rf } = IR
const fmt = IR.formatWirePath

const fS = (schema: IR.FamilySchema, id: S): IR.FamilyFieldSpec => {
  const spec = schema.fields.find((f) => f.id === id)
  if (!spec) {
    throw new RangeError(`Unknown field ${schema.componentId}.${id}`)
  }
  return spec
}

const WL_IN_S = fS(WL_S, 'inputKeys')
const WL_EN_S = fS(WL_S, 'entries')
const XREF_BUCKETS: ReadonlySet<S> = new Set<CrossReferenceKeyBucket>(['inputKeys', 'outputKeys'])
const VAR_RE = /^\$\{([^{}]+)\}$/

const sP = (schema: IR.FamilySchema, id: S, raw: Rec): Path => fp(fS(schema, id), raw)
const isRec = (v: U): v is Rec => v !== null && typeof v === 'object' && !Array.isArray(v)
const rs = (v: U): S => (typeof v === 'string' ? v : '')
const bl = (v: U): B | undefined => (typeof v === 'boolean' ? v : undefined)
const at = (r: Rec, p: Path): U => rp(r, p).value
const len = (r: Rec, p: Path): N => (Array.isArray(at(r, p)) ? (at(r, p) as U[]).length : 0)
const eX = (p: Path): B => IR.isWirePathEditable('cross_reference', fmt(p))
const eW = (p: Path): B => IR.isWirePathEditable('whitelist', fmt(p))

const canDesc = (r: Rec, p: Path): B =>
  p.slice(1).every((seg, i) => {
    const cur = rp(r, p.slice(0, i + 1))
    return !cur.present || (typeof seg === 'number' ? Array.isArray(cur.value) : isRec(cur.value))
  })

const canIns = (r: Rec, p: Path): B =>
  canDesc(r, p) && (!rp(r, p).present || Array.isArray(at(r, p)))

function parseThirdPartyVar(rawVal: S): S | undefined {
  const match = VAR_RE.exec(rawVal.trim())
  const name = match?.[1]?.trim()
  return name ? name : undefined
}

function readStringSlots(raw: Rec, path: Path): readonly OrderedKeySlot[] {
  const val = at(raw, path)
  if (!Array.isArray(val)) {
    return []
  }
  const items: OrderedKeySlot[] = []
  for (let rawIndex = 0; rawIndex < val.length; rawIndex += 1) {
    const entry: U = val[rawIndex]
    if (typeof entry === 'string') {
      items.push({ index: items.length, rawIndex, wirePath: [...path, rawIndex], value: entry })
    }
  }
  return items
}

function insertIdx(xs: readonly Idx[], total: N, pos?: N): N {
  if (pos === undefined || !Number.isInteger(pos) || pos >= xs.length) {
    return total
  }
  return xs[Math.max(0, pos)]?.rawIndex ?? total
}

function pStr(schema: IR.FamilySchema, raw: Rec, id: S, value: S | undefined): WP {
  const path = sP(schema, id, raw)
  if (!canDesc(raw, path)) {
    return []
  }
  const cur = rp(raw, path)
  if (value === undefined) {
    return cur.present ? [{ op: 'clear', path }] : []
  }
  if (value === '') {
    return cur.present && cur.value !== '' ? [{ op: 'clear', path }] : []
  }
  return bfp(schema, raw, id, value)
}

function insertSlot(raw: Rec, path: Path, value: S, pos?: N): WP {
  if (!canIns(raw, path)) {
    return []
  }
  const slots = readStringSlots(raw, path)
  return [{ op: 'insert', path, index: insertIdx(slots, len(raw, path), pos), value }]
}

function updateSlot(raw: Rec, path: Path, index: N, value: S): WP {
  const slot = readStringSlots(raw, path)[index]
  if (!slot || slot.value === value) {
    return []
  }
  return [{ op: 'set', path: slot.wirePath, value }]
}

function moveSlot(raw: Rec, path: Path, fromIndex: N, toIndex: N): WP {
  const slots = readStringSlots(raw, path)
  const fromSlot = slots[fromIndex]
  const toSlot = slots[toIndex]
  if (!fromSlot || !toSlot || fromIndex === toIndex) {
    return []
  }
  return [{ op: 'move', path, fromIndex: fromSlot.rawIndex, toIndex: toSlot.rawIndex }]
}

function deleteSlot(raw: Rec, path: Path, index: N): WP {
  const slot = readStringSlots(raw, path)[index]
  return slot ? [{ op: 'delete', path, index: slot.rawIndex }] : []
}

function wlKeysPath(raw: Rec): Path {
  const nativePath = fp(WL_IN_S, raw)
  if (rp(raw, nativePath).present) {
    return nativePath
  }
  const aliasPath = fp(WL_EN_S, raw)
  return rp(raw, aliasPath).present ? aliasPath : nativePath
}

/** Reads a pure, lossless Cross Reference (`XREF`) view resolved through FamilySchema. */
export function readCrossReferenceEditorModel(raw: Rec) {
  const objectTypePath = sP(XREF_S, 'objectType', raw)
  const outboundPath = sP(XREF_S, 'outbound', raw)
  const thirdPartyAppIdPath = sP(XREF_S, 'thirdPartyAppId', raw)
  const inputKeysPath = sP(XREF_S, 'inputKeys', raw)
  const outputKeysPath = sP(XREF_S, 'outputKeys', raw)
  const outbound = bl(rf(XREF_S, raw, 'outbound'))
  const direction: CrossReferenceDirection = outbound === true ? 'out_of_jde' : 'into_jde'
  const thirdPartyAppId = rs(rf(XREF_S, raw, 'thirdPartyAppId'))
  const parsedVar = parseThirdPartyVar(thirdPartyAppId)
  const thirdPartyMode: CrossReferenceThirdPartyMode = parsedVar !== undefined ? 'value' : 'fixed'
  return {
    objectType: rs(rf(XREF_S, raw, 'objectType')),
    objectTypePath,
    outbound,
    outboundPath,
    direction,
    thirdPartyAppId,
    thirdPartyAppIdPath,
    thirdPartyMode,
    thirdPartyValueName: parsedVar ?? '',
    inputKeys: readStringSlots(raw, inputKeysPath),
    inputKeysPath,
    outputKeys: readStringSlots(raw, outputKeysPath),
    outputKeysPath,
    editableFlags: {
      objectType: eX(objectTypePath),
      outbound: eX(outboundPath),
      thirdPartyAppId: eX(thirdPartyAppIdPath),
      inputKeys: eX(inputKeysPath),
      outputKeys: eX(outputKeysPath),
    },
  }
}

export const patchCrossReferenceObjectType = (raw: Rec, value: S | undefined): WP =>
  pStr(XREF_S, raw, 'objectType', value)

export const patchCrossReferenceOutbound = (raw: Rec, outbound: B | undefined): WP =>
  canDesc(raw, sP(XREF_S, 'outbound', raw)) ? bfp(XREF_S, raw, 'outbound', outbound) : []

function encodeThirdPartyAppId(
  value: S | undefined,
  thirdPartyMode: CrossReferenceThirdPartyMode,
): S | undefined {
  if (value === undefined || thirdPartyMode !== 'value') {
    return value
  }
  const trimmed = value.trim()
  if (trimmed === '') {
    return ''
  }
  return parseThirdPartyVar(trimmed) !== undefined ? trimmed : `\${${trimmed}}`
}

export const patchCrossReferenceThirdPartyAppId = (
  raw: Rec,
  value: S | undefined,
  thirdPartyMode: CrossReferenceThirdPartyMode = 'fixed',
): WP => pStr(XREF_S, raw, 'thirdPartyAppId', encodeThirdPartyAppId(value, thirdPartyMode))

export const patchInsertCrossReferenceKey = (
  raw: Rec,
  bucket: CrossReferenceKeyBucket,
  value = '',
  pos?: N,
): WP => (XREF_BUCKETS.has(bucket) ? insertSlot(raw, sP(XREF_S, bucket, raw), value, pos) : [])

export const patchUpdateCrossReferenceKey = (
  raw: Rec,
  bucket: CrossReferenceKeyBucket,
  index: N,
  value: S,
): WP => (XREF_BUCKETS.has(bucket) ? updateSlot(raw, sP(XREF_S, bucket, raw), index, value) : [])

export const patchMoveCrossReferenceKey = (
  raw: Rec,
  bucket: CrossReferenceKeyBucket,
  fromIndex: N,
  toIndex: N,
): WP =>
  XREF_BUCKETS.has(bucket) ? moveSlot(raw, sP(XREF_S, bucket, raw), fromIndex, toIndex) : []

export const patchDeleteCrossReferenceKey = (
  raw: Rec,
  bucket: CrossReferenceKeyBucket,
  index: N,
): WP => (XREF_BUCKETS.has(bucket) ? deleteSlot(raw, sP(XREF_S, bucket, raw), index) : [])

/** Reads a pure, lossless White List (`WLST`) view resolved through FamilySchema. */
export function readWhiteListEditorModel(raw: Rec) {
  const objectTypePath = sP(WL_S, 'objectType', raw)
  const inputKeysPath = wlKeysPath(raw)
  return {
    objectType: rs(rf(WL_S, raw, 'objectType')),
    objectTypePath,
    inputKeys: readStringSlots(raw, inputKeysPath),
    inputKeysPath,
    isAliased: inputKeysPath[0] === 'entries',
    editableFlags: {
      objectType: eW(objectTypePath),
      inputKeys: eW(inputKeysPath),
    },
  }
}

export const patchWhiteListObjectType = (raw: Rec, value: S | undefined): WP =>
  pStr(WL_S, raw, 'objectType', value)

export const patchInsertWhiteListKey = (raw: Rec, value = '', pos?: N): WP =>
  insertSlot(raw, wlKeysPath(raw), value, pos)

export const patchUpdateWhiteListKey = (raw: Rec, index: N, value: S): WP =>
  updateSlot(raw, wlKeysPath(raw), index, value)

export const patchMoveWhiteListKey = (raw: Rec, fromIndex: N, toIndex: N): WP =>
  moveSlot(raw, wlKeysPath(raw), fromIndex, toIndex)

export const patchDeleteWhiteListKey = (raw: Rec, index: N): WP =>
  deleteSlot(raw, wlKeysPath(raw), index)
