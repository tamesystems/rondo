/** A native object key, array index, or a key containing a JSON document. @public */
export type WirePathSegment = string | number | { readonly jsonKey: string }
type Path = readonly WirePathSegment[]
type Row = Record<string, unknown>

/** Edits are applied in order, with indices relative to the result of earlier edits. @public */
export type WirePatch =
  | { readonly op: 'set'; readonly path: readonly WirePathSegment[]; readonly value: unknown }
  | { readonly op: 'clear'; readonly path: readonly WirePathSegment[] }
  | {
      readonly op: 'insert'
      readonly path: readonly WirePathSegment[]
      readonly index: number
      readonly value: unknown
    }
  | {
      readonly op: 'move'
      readonly path: readonly WirePathSegment[]
      readonly fromIndex: number
      readonly toIndex: number
    }
  | { readonly op: 'delete'; readonly path: readonly WirePathSegment[]; readonly index: number }
  | {
      readonly op: 'transfer'
      readonly fromPath: readonly WirePathSegment[]
      readonly fromIndex: number
      readonly path: readonly WirePathSegment[]
      readonly index: number
    }

/** An extensible domain preserves spellings introduced by other Tools releases. @public */
export type OpenDomainValue<K extends string = string> =
  | { readonly kind: 'known'; readonly value: K }
  | { readonly kind: 'raw'; readonly value: string }

/** Recognize a known spelling without defaulting absent or unfamiliar values. @public */
export function parseOpenDomain<K extends string>(
  raw: unknown,
  known: readonly K[],
  caseInsensitive = false,
): OpenDomainValue<K> | undefined {
  if (typeof raw !== 'string' || raw.trim() === '') {
    return undefined
  }
  const match = known.find((k) =>
    caseInsensitive ? k.toLowerCase() === raw.toLowerCase() : k === raw,
  )
  return match === undefined ? { kind: 'raw', value: raw } : { kind: 'known', value: match }
}

/** Returns the domain value for a string editor. @public */
export function openDomainToString(v: OpenDomainValue | undefined): string {
  return v?.value ?? ''
}

function container(value: unknown): value is Row {
  return value !== null && typeof value === 'object'
}

const MAX_DEPTH = 256

function checkDepth(depth: number): void {
  if (depth > MAX_DEPTH) {
    throw new RangeError('Wire depth limit exceeded')
  }
}

/** Bound recursive operations to 256 levels and one million visits including shared children. */
export function checkWireTree(root: unknown, encoding = false): void {
  const ancestors = new Set<object>()
  let remaining = 1_000_000
  function visit(value: unknown, depth: number): void {
    checkDepth(depth)
    if (--remaining < 0) {
      throw new RangeError('Wire size limit exceeded')
    }
    if (encoding && typeof value === 'number' && Math.abs(value) > Number.MAX_SAFE_INTEGER) {
      throw new RangeError('Embedded JSON edit would risk losing numeric precision')
    }
    if (!container(value)) {
      return
    }
    if (ancestors.has(value)) {
      throw new TypeError('Cyclic wire value')
    }
    ancestors.add(value)
    for (const child of Object.values(value)) {
      visit(child, depth + 1)
    }
    ancestors.delete(value)
  }
  visit(root, 0)
}

function decode(value: unknown): unknown {
  if (typeof value !== 'string') {
    return undefined
  }
  let result: unknown
  try {
    result = JSON.parse(value)
  } catch {
    return undefined
  }
  checkWireTree(result)
  return container(result) ? result : undefined
}

function keyOf(segment: WirePathSegment): string | number {
  return typeof segment === 'object' ? segment.jsonKey : segment
}

/** Reads only own properties. A present null is distinct from a missing path. @public */
export function readWirePath(
  root: unknown,
  path: readonly WirePathSegment[],
): { readonly present: boolean; readonly value: unknown } {
  let value = root
  const missing = { present: false, value: undefined }
  for (const segment of path) {
    const key = keyOf(segment)
    if (!container(value) || !Object.hasOwn(value, key)) {
      return missing
    }
    value = value[key]
    if (typeof segment === 'object') {
      value = decode(value)
      if (value === undefined) {
        return missing
      }
    }
  }
  return { present: true, value }
}

/** Displays array indices in brackets and JSON containers by their native key. @public */
export function formatWirePath(path: readonly WirePathSegment[]): string {
  let result = ''
  for (const segment of path) {
    const key = keyOf(segment)
    if (typeof key === 'number') {
      result += `[${key}]`
    } else if (key === '' || /[.[\]]/.test(key)) {
      result += `[${JSON.stringify(key)}]`
    } else {
      result += result ? '.' + key : key
    }
  }
  return result
}

/** Classification of a JSON tree difference. @public */
export type WireTreeDiffKind = 'added' | 'removed' | 'changed'

/** Exact native values at one differing path. @public */
export interface WireTreeDiffEntry {
  readonly kind: WireTreeDiffKind
  readonly path: string
  readonly segments: readonly (string | number)[]
  readonly before?: unknown
  readonly after?: unknown
}

/** Compares JSON objects by key and arrays by position, without coercion. @public */
export function diffWireTrees(before: unknown, after: unknown): readonly WireTreeDiffEntry[] {
  checkWireTree(before)
  checkWireTree(after)
  const entries: WireTreeDiffEntry[] = []
  function visit(a: unknown, b: unknown, segments: (string | number)[]): void {
    if (a === b) {
      return
    }
    if (!container(a) || !container(b) || Array.isArray(a) !== Array.isArray(b)) {
      entries.push({
        kind: 'changed',
        path: formatWirePath(segments),
        segments,
        before: a,
        after: b,
      })
      return
    }
    const keys = new Set([...Object.keys(a), ...Object.keys(b)])
    for (const key of keys) {
      const next = [...segments, Array.isArray(a) ? Number(key) : key]
      if (!Object.hasOwn(a, key)) {
        entries.push({ kind: 'added', path: formatWirePath(next), segments: next, after: b[key] })
      } else if (!Object.hasOwn(b, key)) {
        entries.push({
          kind: 'removed',
          path: formatWirePath(next),
          segments: next,
          before: a[key],
        })
      } else {
        visit(a[key], b[key], next)
      }
    }
  }
  visit(before, after, [])
  return entries
}

function clone(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(clone)
  }
  if (!container(value)) {
    return value
  }
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clone(item)]))
}

function checkIndex(index: number, length: number): void {
  if (!Number.isInteger(index) || index < 0 || index >= length) {
    throw new RangeError('Invalid wire array index')
  }
}

type WireEditPatch = Exclude<WirePatch, { op: 'transfer' }>
type ArrayWirePatch = Exclude<WireEditPatch, { op: 'set' | 'clear' }>

function editArray(value: unknown, patch: ArrayWirePatch): void {
  if (!Array.isArray(value)) {
    throw new TypeError('Expected an array at ' + formatWirePath(patch.path))
  }
  if (patch.op === 'move') {
    checkIndex(patch.fromIndex, value.length)
    checkIndex(patch.toIndex, value.length)
    value.splice(patch.toIndex, 0, value.splice(patch.fromIndex, 1)[0] as unknown)
  } else if (patch.op === 'insert') {
    checkIndex(patch.index, value.length + 1)
    value.splice(patch.index, 0, clone(patch.value))
  } else {
    checkIndex(patch.index, value.length)
    value.splice(patch.index, 1)
  }
}

const FORBIDDEN_TRANSFER_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
])

function checkSafeIndex(index: number, length: number, allowEnd: boolean): void {
  if (!Number.isSafeInteger(index) || index < 0) {
    throw new RangeError('Invalid wire array index')
  }
  if (allowEnd ? index > length : index >= length) {
    throw new RangeError('Invalid wire array index')
  }
}

function isTransferSegment(segment: unknown): segment is string | number {
  if (typeof segment === 'string') {
    return !FORBIDDEN_TRANSFER_KEYS.has(segment)
  }
  if (typeof segment === 'number') {
    return Number.isSafeInteger(segment) && segment >= 0
  }
  return false
}

function validateTransferPath(path: readonly WirePathSegment[], label: string): void {
  if (!Array.isArray(path) || path.length === 0) {
    throw new TypeError(`${label} requires a non-empty path`)
  }
  for (const segment of path) {
    if (!isTransferSegment(segment)) {
      throw new TypeError(`Unsupported transfer path segment at ${label}`)
    }
  }
}

interface TransferParent {
  readonly parent: Row
  readonly key: string | number
}

function resolveTransferChild(
  current: unknown,
  key: string | number,
  path: readonly WirePathSegment[],
  depth: number,
): unknown {
  if (!container(current)) {
    throw new TypeError('Invalid wire container at ' + formatWirePath(path.slice(0, depth)))
  }
  if (Array.isArray(current)) {
    if (typeof key !== 'number') {
      throw new TypeError('Expected an array index at ' + formatWirePath(path.slice(0, depth + 1)))
    }
    checkSafeIndex(key, current.length, false)
  } else if (typeof key !== 'string') {
    throw new TypeError('Expected an object key at ' + formatWirePath(path.slice(0, depth + 1)))
  }
  if (!Object.hasOwn(current, key)) {
    throw new TypeError('Missing wire path at ' + formatWirePath(path.slice(0, depth + 1)))
  }
  return (current as Row)[key]
}

function checkTransferFinalKey(parent: unknown, key: string | number): void {
  if (!container(parent)) {
    throw new TypeError('Invalid wire container')
  }
  if (Array.isArray(parent)) {
    if (typeof key !== 'number') {
      throw new TypeError('Expected an array index')
    }
    checkSafeIndex(key, parent.length, false)
  } else if (typeof key !== 'string') {
    throw new TypeError('Expected an object key')
  }
}

function resolveTransferParent(root: Row, path: readonly WirePathSegment[]): TransferParent {
  let current: unknown = root
  for (let index = 0; index < path.length - 1; index += 1) {
    const key = path[index]
    if (!isTransferSegment(key)) {
      throw new TypeError('Unsupported transfer path segment')
    }
    current = resolveTransferChild(current, key, path, index)
  }
  const last = path[path.length - 1]
  if (!isTransferSegment(last)) {
    throw new TypeError('Unsupported transfer path segment')
  }
  checkTransferFinalKey(current, last)
  return { parent: current as Row, key: last }
}

function removeTransferSource(root: Row, patch: Extract<WirePatch, { op: 'transfer' }>): unknown {
  validateTransferPath(patch.fromPath, 'fromPath')
  if (!Number.isSafeInteger(patch.fromIndex) || patch.fromIndex < 0) {
    throw new RangeError('Invalid wire array index')
  }
  const { parent, key } = resolveTransferParent(root, patch.fromPath)
  if (!Object.hasOwn(parent, key)) {
    throw new TypeError('Missing wire path at ' + formatWirePath(patch.fromPath))
  }
  const source = parent[key]
  if (!Array.isArray(source)) {
    throw new TypeError('Expected an array at ' + formatWirePath(patch.fromPath))
  }
  checkSafeIndex(patch.fromIndex, source.length, false)
  if (!Object.hasOwn(source, patch.fromIndex)) {
    throw new RangeError('Invalid wire array index')
  }
  const row = source.splice(patch.fromIndex, 1)[0] as unknown
  return row
}

function insertTransferDestination(
  root: Row,
  patch: Extract<WirePatch, { op: 'transfer' }>,
  row: unknown,
): void {
  validateTransferPath(patch.path, 'path')
  if (!Number.isSafeInteger(patch.index) || patch.index < 0) {
    throw new RangeError('Invalid wire array index')
  }
  const { parent, key } = resolveTransferParent(root, patch.path)
  const present = Object.hasOwn(parent, key)
  if (!present) {
    if (Array.isArray(parent)) {
      throw new TypeError('Missing wire path at ' + formatWirePath(patch.path))
    }
    if (patch.index !== 0) {
      throw new RangeError('Invalid wire array index')
    }
    Object.defineProperty(parent, key, {
      value: [],
      writable: true,
      configurable: true,
      enumerable: true,
    })
  }
  const destination = parent[key]
  if (!Array.isArray(destination)) {
    throw new TypeError('Expected an array at ' + formatWirePath(patch.path))
  }
  checkSafeIndex(patch.index, destination.length, true)
  destination.splice(patch.index, 0, row)
}

interface JsonTransferPrefix {
  readonly jsonKey: string
  readonly fromPath: readonly WirePathSegment[]
  readonly path: readonly WirePathSegment[]
}

function isJsonKeySegment(segment: unknown): segment is { readonly jsonKey: string } {
  if (!container(segment) || Array.isArray(segment)) {
    return false
  }
  const keys = Object.keys(segment)
  if (keys.length !== 1 || keys[0] !== 'jsonKey') {
    return false
  }
  const jsonKey = (segment as { readonly jsonKey?: unknown }).jsonKey
  return typeof jsonKey === 'string' && jsonKey !== '' && !FORBIDDEN_TRANSFER_KEYS.has(jsonKey)
}

function jsonTransferPrefix(
  fromPath: readonly WirePathSegment[],
  path: readonly WirePathSegment[],
): JsonTransferPrefix | undefined {
  const fromHasJson = fromPath.some((segment) => typeof segment === 'object')
  const pathHasJson = path.some((segment) => typeof segment === 'object')
  if (!fromHasJson && !pathHasJson) {
    return undefined
  }
  const fromFirst = fromPath[0]
  const pathFirst = path[0]
  if (
    !fromHasJson ||
    !pathHasJson ||
    !isJsonKeySegment(fromFirst) ||
    !isJsonKeySegment(pathFirst)
  ) {
    throw new TypeError('Unsupported transfer path segment')
  }
  if (fromFirst.jsonKey !== pathFirst.jsonKey) {
    throw new TypeError('Unsupported transfer path segment')
  }
  const fromRest = fromPath.slice(1)
  const pathRest = path.slice(1)
  if (
    fromRest.some((segment) => typeof segment === 'object') ||
    pathRest.some((segment) => typeof segment === 'object')
  ) {
    throw new TypeError('Unsupported transfer path segment')
  }
  if (fromRest.length === 0 || pathRest.length === 0) {
    throw new TypeError('Unsupported transfer path segment')
  }
  validateTransferPath(fromRest, 'fromPath')
  validateTransferPath(pathRest, 'path')
  return { jsonKey: fromFirst.jsonKey, fromPath: fromRest, path: pathRest }
}

function applyPlainTransfer(root: Row, patch: Extract<WirePatch, { op: 'transfer' }>): void {
  const row = removeTransferSource(root, patch)
  insertTransferDestination(root, patch, row)
}

function applyTransfer(root: Row, patch: Extract<WirePatch, { op: 'transfer' }>): void {
  const prefix = jsonTransferPrefix(patch.fromPath, patch.path)
  if (prefix === undefined) {
    applyPlainTransfer(root, patch)
    return
  }
  const encoded = root[prefix.jsonKey]
  if (typeof encoded !== 'string') {
    throw new TypeError('Expected a JSON string at ' + prefix.jsonKey)
  }
  const decoded = decode(encoded)
  if (decoded === undefined) {
    throw new TypeError('Expected a JSON container at ' + prefix.jsonKey)
  }
  const edited = clone(decoded) as Row
  applyPlainTransfer(edited, {
    ...patch,
    fromPath: prefix.fromPath,
    path: prefix.path,
  })
  if (!diffWireTrees(decoded, edited).length) {
    return
  }
  Object.defineProperty(root, prefix.jsonKey, {
    value: encode(edited),
    writable: true,
    configurable: true,
    enumerable: true,
  })
}

function encode(value: unknown): string {
  checkWireTree(value, true)
  return JSON.stringify(value)
}

function checkKey(parent: Row, key: string | number): void {
  if (Array.isArray(parent)) {
    if (typeof key !== 'number') {
      throw new TypeError('Expected an array index')
    }
    checkIndex(key, parent.length + 1)
  }
}

function descend(parent: Row, patch: WireEditPatch, depth: number): void {
  const segment = patch.path[depth]
  if (segment === undefined) {
    throw new TypeError('A wire edit requires a path')
  }
  const key = keyOf(segment)
  const present = Object.hasOwn(parent, key)
  checkKey(parent, key)
  if (patch.op === 'clear' && !present) {
    return
  }
  if (depth === patch.path.length - 1 && patch.op === 'clear') {
    if (Array.isArray(parent)) {
      parent.splice(Number(key), 1)
    } else {
      delete parent[key]
    }
    return
  }
  writeChild(parent, patch, depth, segment, present)
}

function writeChild(
  parent: Row,
  patch: WireEditPatch,
  depth: number,
  segment: WirePathSegment,
  present: boolean,
): void {
  const key = keyOf(segment)
  const original = present ? parent[key] : undefined
  const decoded = typeof segment === 'object' ? decode(original) : original
  const updated = editValue(decoded, patch, depth + 1, present)
  if (
    updated === undefined ||
    (typeof segment === 'object' && !diffWireTrees(decoded, updated).length)
  ) {
    return
  }
  const value = typeof segment === 'object' ? encode(updated) : updated
  Object.defineProperty(parent, key, {
    value,
    writable: true,
    configurable: true,
    enumerable: true,
  })
}

function newContainer(patch: WireEditPatch, depth: number): unknown {
  return typeof patch.path[depth] === 'number' || depth === patch.path.length ? [] : {}
}

function editValue(
  current: unknown,
  patch: WireEditPatch,
  depth: number,
  present: boolean,
): unknown {
  if (depth === patch.path.length && patch.op === 'set') {
    return clone(patch.value)
  }
  if (!container(current) && patch.op === 'clear') {
    return undefined
  }
  if (present && !container(current)) {
    throw new TypeError('Invalid wire container at ' + formatWirePath(patch.path.slice(0, depth)))
  }
  const value = current ?? newContainer(patch, depth)
  // JSON containers need an unmodified value for the equality check before encoding.
  const result = typeof patch.path[depth - 1] === 'object' ? clone(value) : value
  if (depth !== patch.path.length) {
    descend(result as Row, patch, depth)
  } else if (patch.op !== 'clear' && patch.op !== 'set') {
    editArray(result, patch)
  }
  return result
}

/** Applies one edit to an independent copy of a native snapshot. @public */
export function applyWirePatch(
  snapshot: Readonly<Record<string, unknown>>,
  patch: WirePatch,
): Record<string, unknown> {
  return applyWirePatches(snapshot, [patch])
}

function checkPatch(patch: WirePatch): void {
  checkDepth(patch.path.length)
  if (patch.op === 'set' || patch.op === 'insert') {
    if (patch.value === undefined) {
      throw new TypeError('A wire edit cannot write undefined')
    }
    checkWireTree(patch.value)
  }
}

/** Copies the source once and applies ordered edits, retaining untouched JSON strings verbatim. @public */
export function applyWirePatches(
  snapshot: Readonly<Record<string, unknown>>,
  patches: readonly WirePatch[],
): Record<string, unknown> {
  checkWireTree(snapshot)
  let result = clone(snapshot) as Row
  for (const patch of patches) {
    checkPatch(patch)
    if (patch.op === 'transfer') {
      checkDepth(patch.fromPath.length)
      applyTransfer(result, patch)
      continue
    }
    if (patch.path.length) {
      descend(result, patch, 0)
    } else if (patch.op === 'set' && container(patch.value) && !Array.isArray(patch.value)) {
      result = clone(patch.value) as Row
    } else {
      throw new TypeError('Expected a record at the wire root')
    }
  }
  if (patches.length) {
    checkWireTree(result)
  }
  return result
}

interface RowCodec<T> {
  // Undefined marks a wire row with no editable projection. Keep it in the array.
  readonly originalKey: (raw: Row, index: number) => string | undefined
  readonly key: (next: T) => string
  readonly edit: (raw: Row, next: T, index: number, inserting: boolean) => readonly WirePatch[]
}

interface Slot {
  readonly raw: Row
  readonly index: number
  readonly key: string | undefined
}

function matchRows<T>(slots: Slot[], rows: readonly T[], codec: RowCodec<T>): (Slot | undefined)[] {
  const projected = slots.filter((slot) => slot.key !== undefined)
  // Reserve same-position identities before matching moves. A rename may make
  // two rows share a key without exchanging their native spellings.
  const fixed = rows.map((row, i) =>
    projected[i]?.key === codec.key(row) ? projected[i] : undefined,
  )
  const reserved = new Set(fixed)
  const byKey = new Map<string, Slot[]>()
  for (const slot of projected.reverse()) {
    if (slot.key === undefined || reserved.has(slot)) {
      continue
    }
    const group = byKey.get(slot.key) ?? []
    group.push(slot)
    byKey.set(slot.key, group)
  }
  const matches = rows.map((row, i) => fixed[i] ?? byKey.get(codec.key(row))?.pop())
  const taken = new Set(matches)
  // Match renamed rows only after reserving all stable identities.
  const spare = slots.filter((slot) => slot.key !== undefined && !taken.has(slot)).reverse()
  return matches.map((slot) => slot ?? spare.pop())
}

function removeMissing(
  slots: Slot[],
  matches: readonly (Slot | undefined)[],
  path: Path,
  patches: WirePatch[],
): void {
  const retained = new Set(matches)
  for (let i = slots.length - 1; i >= 0; i--) {
    const slot = slots[i]
    if (slot?.key === undefined || retained.has(slot)) {
      continue
    }
    slots.splice(i, 1)
    patches.push({ op: 'delete', path, index: i })
  }
}

/** Shared internal array reconciliation for typed views over native records. @public */
export function patchWireRows<T>(
  path: Path,
  original: unknown,
  rows: readonly T[],
  codec: RowCodec<T>,
): WirePatch[] {
  const slots: Slot[] = Array.isArray(original)
    ? original.map((raw: unknown, index) => {
        if (!container(raw) || Array.isArray(raw)) {
          return { raw: {}, index, key: undefined }
        }
        return { raw, index, key: codec.originalKey(raw, index) }
      })
    : []
  const patches: WirePatch[] = []
  const matches = matchRows(slots, rows, codec)
  removeMissing(slots, matches, path, patches)
  let index = 0
  for (const [position, row] of rows.entries()) {
    while (index < slots.length && slots[index]?.key === undefined) {
      index++
    }
    const slot = matches[position]
    if (!slot) {
      const value = applyWirePatches({}, codec.edit({}, row, position, true))
      patches.push({ op: 'insert', path, index, value })
      slots.splice(index, 0, { raw: value, key: codec.key(row), index })
    } else {
      const fromIndex = slots.indexOf(slot, index)
      if (fromIndex !== index) {
        slots.splice(index, 0, ...slots.splice(fromIndex, 1))
        patches.push({ op: 'move', path, fromIndex, toIndex: index })
      }
      for (const patch of codec.edit(slot.raw, row, slot.index, false)) {
        patches.push({ ...patch, path: [...path, index, ...patch.path] })
      }
    }
    index++
  }
  return patches
}

/** Display label for server-masked secret placeholders. @public */
export const MASKED_SERVER_SECRET_LABEL = 'Hidden by the server'

const MASKED_SECRET_RE =
  /^(?:[*•]{3,}|(?:bearer|basic|token|apikey)\s+[*•]{3,}|\*{2,}.*\*{2,}|\[(?:masked|redacted|hidden|secret)\]|<(?:masked|redacted|hidden|secret)>|__+masked__+|hidden by the server)$/i
const MASKED_SECRET_FLAGS = ['masked', 'isMasked', 'encrypted', 'isSecret'] as const

/** Returns true when a wire value is a server-masked secret sentinel or wrapped masked object. @public */
export function isMaskedServerSecret(value: unknown): boolean {
  if (typeof value === 'string') {
    return MASKED_SECRET_RE.test(value.trim())
  }
  if (!container(value) || Array.isArray(value)) {
    return false
  }
  return MASKED_SECRET_FLAGS.some((k) => value[k] === true) || isMaskedServerSecret(value['value'])
}
