import type { WirePathSegment, WirePatch } from './graph-ir.ts'

// Pure Tier-0 identity kernel for Orchestrator Studio step rows. Keys fold over a session
// baseline plus a stamped patch log in lockstep with wire replay. Keys are opaque, stay in
// memory, and never depend on native step IDs, names, types or row content.

export type StepKey = string & { readonly __brand: 'StepKey' }
export type StepAllocationStamp = number & { readonly __brand: 'StepAllocationStamp' }

export interface StepIndexEntry {
  readonly key: StepKey
  readonly path: readonly WirePathSegment[]
  readonly parent: StepKey | null
  readonly arm: 'true' | 'false' | null
  readonly rawIndex: number
}

export interface StepIndex {
  readonly entries: readonly StepIndexEntry[]
  readonly keys: readonly StepKey[]
  readonly byKey: ReadonlyMap<StepKey, StepIndexEntry>
}

export interface StepHistoryEntry {
  readonly patch: WirePatch
  readonly allocationStamp: StepAllocationStamp
}

export interface StepKeyedBranch {
  readonly field: 'trueActions' | 'falseActions'
  readonly rows: readonly StepKeyedRow[]
}

export interface StepKeyedRow {
  readonly key: StepKey
  readonly branches: readonly StepKeyedBranch[]
}

export interface StepKeyedRoot {
  readonly field: 'orchestrationSteps' | 'steps'
  readonly rows: readonly StepKeyedRow[]
}

export interface StepIdentityBaseline {
  readonly namespace: string
  readonly forest: readonly StepKeyedRoot[]
}

export interface StepIdentityProjection {
  readonly namespace: string
  readonly forest: readonly StepKeyedRoot[]
  readonly index: StepIndex
}

interface MutableBranch {
  readonly field: 'trueActions' | 'falseActions'
  readonly rows: MutableRow[]
}

interface MutableRow {
  readonly key: StepKey
  readonly branches: MutableBranch[]
}

interface MutableRoot {
  readonly field: 'orchestrationSteps' | 'steps'
  readonly rows: MutableRow[]
}

interface Allocator {
  readonly stamp: StepAllocationStamp
  nextOrdinal: number
}

interface StepHop {
  readonly rowIndex: number
  readonly branchField: 'trueActions' | 'falseActions'
}

type ParsedStepPath =
  | { readonly kind: 'root' }
  | {
      readonly kind: 'list'
      readonly rootField: 'orchestrationSteps' | 'steps'
      readonly hops: readonly StepHop[]
    }
  | {
      readonly kind: 'row'
      readonly rootField: 'orchestrationSteps' | 'steps'
      readonly hops: readonly StepHop[]
      readonly rowIndex: number
    }

const ROOT_FIELDS = ['orchestrationSteps', 'steps'] as const
const BRANCH_FIELDS = ['trueActions', 'falseActions'] as const

function isRowRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stepKeyText(namespace: string, tag: string, ordinal: number): StepKey {
  return `k${namespace.length}:${namespace}:${tag}:${ordinal}` as StepKey
}

function mintRow(raw: unknown, mintKey: () => StepKey): MutableRow {
  const key = mintKey()
  const branches: MutableBranch[] = []
  if (isRowRecord(raw)) {
    for (const field of BRANCH_FIELDS) {
      const children = raw[field]
      if (Array.isArray(children)) {
        branches.push({ field, rows: mintRows(children, mintKey) })
      }
    }
  }
  return { key, branches }
}

function mintRows(rawRows: readonly unknown[], mintKey: () => StepKey): MutableRow[] {
  return rawRows.map((raw) => mintRow(raw, mintKey))
}

function buildForest(
  snapshot: Readonly<Record<string, unknown>>,
  mintKey: () => StepKey,
): StepKeyedRoot[] {
  const forest: StepKeyedRoot[] = []
  for (const field of ROOT_FIELDS) {
    const rawRows = snapshot[field]
    if (!Array.isArray(rawRows)) {
      continue
    }
    forest.push({ field, rows: mintRows(rawRows, mintKey) })
  }
  return forest
}

function editMintKey(namespace: string, allocator: Allocator): () => StepKey {
  return () => {
    const key = stepKeyText(namespace, `e${allocator.stamp}`, allocator.nextOrdinal)
    allocator.nextOrdinal += 1
    return key
  }
}

function cloneRows(rows: readonly StepKeyedRow[]): MutableRow[] {
  return rows.map((row) => ({
    key: row.key,
    branches: row.branches.map((branch) => ({
      field: branch.field,
      rows: cloneRows(branch.rows),
    })),
  }))
}

function cloneForest(forest: readonly StepKeyedRoot[]): MutableRoot[] {
  return forest.map((root) => ({ field: root.field, rows: cloneRows(root.rows) }))
}

function parseStepPath(path: readonly WirePathSegment[]): ParsedStepPath | undefined {
  if (path.length === 0) {
    return { kind: 'root' }
  }
  const first = path[0]
  if (first !== 'orchestrationSteps' && first !== 'steps') {
    return undefined
  }
  const hops: StepHop[] = []
  let position = 1
  while (position < path.length) {
    const rawIndex = path[position]
    if (!Number.isSafeInteger(rawIndex)) {
      return undefined
    }
    const rowIndex = rawIndex as number
    const next = path[position + 1]
    if (next === undefined) {
      return { kind: 'row', rootField: first, hops, rowIndex }
    }
    if (next !== 'trueActions' && next !== 'falseActions') {
      return undefined
    }
    hops.push({ rowIndex, branchField: next })
    position += 2
  }
  return { kind: 'list', rootField: first, hops }
}

function findRootList(
  forest: readonly MutableRoot[],
  field: 'orchestrationSteps' | 'steps',
): MutableRoot | undefined {
  return forest.find((root) => root.field === field)
}

function createBranch(row: MutableRow, field: 'trueActions' | 'falseActions'): MutableBranch {
  const branch: MutableBranch = { field, rows: [] }
  if (field === 'trueActions') {
    const falseIndex = row.branches.findIndex((item) => item.field === 'falseActions')
    if (falseIndex >= 0) {
      row.branches.splice(falseIndex, 0, branch)
      return branch
    }
  }
  row.branches.push(branch)
  return branch
}

function locateList(
  forest: MutableRoot[],
  rootField: 'orchestrationSteps' | 'steps',
  hops: readonly StepHop[],
): MutableRow[] | undefined {
  let root = findRootList(forest, rootField)
  if (root === undefined) {
    root = { field: rootField, rows: [] }
    forest.push(root)
  }
  let rows = root.rows
  for (const hop of hops) {
    const row = rows[hop.rowIndex]
    if (row === undefined) {
      return undefined
    }
    let branch = row.branches.find((item) => item.field === hop.branchField)
    if (branch === undefined) {
      branch = createBranch(row, hop.branchField)
    }
    rows = branch.rows
  }
  return rows
}

function removeList(
  forest: MutableRoot[],
  rootField: 'orchestrationSteps' | 'steps',
  hops: readonly StepHop[],
): boolean {
  if (hops.length === 0) {
    const rootIndex = forest.findIndex((root) => root.field === rootField)
    if (rootIndex < 0) {
      return false
    }
    forest.splice(rootIndex, 1)
    return true
  }
  const root = findRootList(forest, rootField)
  if (root === undefined) {
    return false
  }
  let rows = root.rows
  for (const hop of hops.slice(0, -1)) {
    const row = rows[hop.rowIndex]
    if (row === undefined) {
      return false
    }
    const branch = row.branches.find((item) => item.field === hop.branchField)
    if (branch === undefined) {
      return false
    }
    rows = branch.rows
  }
  const lastHop = hops[hops.length - 1] as StepHop
  const lastRow = rows[lastHop.rowIndex]
  if (lastRow === undefined) {
    return false
  }
  const branchIndex = lastRow.branches.findIndex((branch) => branch.field === lastHop.branchField)
  if (branchIndex < 0) {
    return false
  }
  lastRow.branches.splice(branchIndex, 1)
  return true
}

function isExistingIndex(index: number, length: number): boolean {
  return Number.isSafeInteger(index) && index >= 0 && index < length
}

function isInsertIndex(index: number, length: number): boolean {
  return Number.isSafeInteger(index) && index >= 0 && index <= length
}

function applyInsertPatch(
  forest: readonly StepKeyedRoot[],
  target: Extract<ParsedStepPath, { kind: 'list' }>,
  patch: Extract<WirePatch, { op: 'insert' }>,
  namespace: string,
  allocator: Allocator,
): readonly StepKeyedRoot[] {
  const draft = cloneForest(forest)
  const rows = locateList(draft, target.rootField, target.hops)
  if (rows === undefined || !isInsertIndex(patch.index, rows.length)) {
    return forest
  }
  const minted = mintRow(patch.value, editMintKey(namespace, allocator))
  rows.splice(patch.index, 0, minted)
  return draft
}

function applyDeletePatch(
  forest: readonly StepKeyedRoot[],
  target: Extract<ParsedStepPath, { kind: 'list' }>,
  patch: Extract<WirePatch, { op: 'delete' }>,
): readonly StepKeyedRoot[] {
  const draft = cloneForest(forest)
  const rows = locateList(draft, target.rootField, target.hops)
  if (rows === undefined || !isExistingIndex(patch.index, rows.length)) {
    return forest
  }
  rows.splice(patch.index, 1)
  return draft
}

function applyMovePatch(
  forest: readonly StepKeyedRoot[],
  target: Extract<ParsedStepPath, { kind: 'list' }>,
  patch: Extract<WirePatch, { op: 'move' }>,
): readonly StepKeyedRoot[] {
  const draft = cloneForest(forest)
  const rows = locateList(draft, target.rootField, target.hops)
  if (
    rows === undefined ||
    !isExistingIndex(patch.fromIndex, rows.length) ||
    !isExistingIndex(patch.toIndex, rows.length)
  ) {
    return forest
  }
  const moved = rows[patch.fromIndex] as MutableRow
  rows.splice(patch.fromIndex, 1)
  rows.splice(patch.toIndex, 0, moved)
  return draft
}

function applyTransferPatch(
  forest: readonly StepKeyedRoot[],
  patch: Extract<WirePatch, { op: 'transfer' }>,
): readonly StepKeyedRoot[] {
  const source = parseStepPath(patch.fromPath)
  const destination = parseStepPath(patch.path)
  if (
    source === undefined ||
    source.kind !== 'list' ||
    destination === undefined ||
    destination.kind !== 'list'
  ) {
    return forest
  }
  const draft = cloneForest(forest)
  const sourceRows = locateList(draft, source.rootField, source.hops)
  if (sourceRows === undefined || !isExistingIndex(patch.fromIndex, sourceRows.length)) {
    return forest
  }
  const moved = sourceRows[patch.fromIndex] as MutableRow
  sourceRows.splice(patch.fromIndex, 1)
  const destinationRows = locateList(draft, destination.rootField, destination.hops)
  if (destinationRows === undefined || !isInsertIndex(patch.index, destinationRows.length)) {
    return forest
  }
  destinationRows.splice(patch.index, 0, moved)
  return draft
}

function applyRootSetClear(
  forest: readonly StepKeyedRoot[],
  patch: Extract<WirePatch, { op: 'set' | 'clear' }>,
  namespace: string,
  allocator: Allocator,
): readonly StepKeyedRoot[] {
  const value = patch.op === 'set' ? patch.value : undefined
  if (!isRowRecord(value)) {
    return []
  }
  return buildForest(value, editMintKey(namespace, allocator))
}

function applyListSetClear(
  forest: readonly StepKeyedRoot[],
  target: Extract<ParsedStepPath, { kind: 'list' }>,
  patch: Extract<WirePatch, { op: 'set' | 'clear' }>,
  namespace: string,
  allocator: Allocator,
): readonly StepKeyedRoot[] {
  const replacement = patch.op === 'set' ? patch.value : undefined
  const draft = cloneForest(forest)
  if (!Array.isArray(replacement)) {
    return removeList(draft, target.rootField, target.hops) ? draft : forest
  }
  const rows = locateList(draft, target.rootField, target.hops)
  if (rows === undefined) {
    return forest
  }
  const minted = mintRows(replacement, editMintKey(namespace, allocator))
  rows.splice(0, rows.length, ...minted)
  return draft
}

function applyRowSetClear(
  forest: readonly StepKeyedRoot[],
  target: Extract<ParsedStepPath, { kind: 'row' }>,
  patch: Extract<WirePatch, { op: 'set' | 'clear' }>,
  namespace: string,
  allocator: Allocator,
): readonly StepKeyedRoot[] {
  const draft = cloneForest(forest)
  const rows = locateList(draft, target.rootField, target.hops)
  if (rows === undefined) {
    return forest
  }
  const existing = rows[target.rowIndex]
  if (existing === undefined) {
    return forest
  }
  if (patch.op === 'clear') {
    rows.splice(target.rowIndex, 1)
    return draft
  }
  const minted = mintRow(patch.value, editMintKey(namespace, allocator))
  rows.splice(target.rowIndex, 1, minted)
  return draft
}

function applyListOpPatch(
  forest: readonly StepKeyedRoot[],
  namespace: string,
  patch: Extract<WirePatch, { op: 'insert' | 'delete' | 'move' }>,
  allocator: Allocator,
): readonly StepKeyedRoot[] {
  const target = parseStepPath(patch.path)
  if (target === undefined || target.kind !== 'list') {
    return forest
  }
  if (patch.op === 'insert') {
    return applyInsertPatch(forest, target, patch, namespace, allocator)
  }
  if (patch.op === 'delete') {
    return applyDeletePatch(forest, target, patch)
  }
  return applyMovePatch(forest, target, patch)
}

function applySetClearStepPatch(
  forest: readonly StepKeyedRoot[],
  namespace: string,
  patch: Extract<WirePatch, { op: 'set' | 'clear' }>,
  allocator: Allocator,
): readonly StepKeyedRoot[] {
  const target = parseStepPath(patch.path)
  if (target === undefined) {
    return forest
  }
  if (target.kind === 'root') {
    return applyRootSetClear(forest, patch, namespace, allocator)
  }
  if (target.kind === 'list') {
    return applyListSetClear(forest, target, patch, namespace, allocator)
  }
  if (target.kind === 'row') {
    return applyRowSetClear(forest, target, patch, namespace, allocator)
  }
  return forest
}

function applyStepPatch(
  forest: readonly StepKeyedRoot[],
  namespace: string,
  patch: WirePatch,
  allocator: Allocator,
): readonly StepKeyedRoot[] {
  if (patch.op === 'insert' || patch.op === 'delete' || patch.op === 'move') {
    return applyListOpPatch(forest, namespace, patch, allocator)
  }
  if (patch.op === 'transfer') {
    return applyTransferPatch(forest, patch)
  }
  return applySetClearStepPatch(forest, namespace, patch, allocator)
}

function buildStepIndex(forest: readonly StepKeyedRoot[]): StepIndex {
  const entries: StepIndexEntry[] = []
  const byKey = new Map<StepKey, StepIndexEntry>()
  const visitRows = (
    rows: readonly StepKeyedRow[],
    prefix: readonly WirePathSegment[],
    parent: StepKey | null,
    arm: 'true' | 'false' | null,
  ): void => {
    for (const [rawIndex, row] of rows.entries()) {
      const path = [...prefix, rawIndex]
      const entry: StepIndexEntry = { key: row.key, path, parent, arm, rawIndex }
      entries.push(entry)
      byKey.set(row.key, entry)
      for (const branch of row.branches) {
        const branchArm = branch.field === 'trueActions' ? 'true' : 'false'
        visitRows(branch.rows, [...path, branch.field], row.key, branchArm)
      }
    }
  }
  for (const root of forest) {
    visitRows(root.rows, [root.field], null, null)
  }
  return { entries, keys: entries.map((entry) => entry.key), byKey }
}

/** Allocates the next safe integer edit stamp from a never-rewinding high-water mark. */
export function allocateStepAllocationStamp(highWater: number): StepAllocationStamp {
  if (!Number.isSafeInteger(highWater) || highWater < 0) {
    throw new RangeError('Step allocation high-water must be a non-negative safe integer')
  }
  if (highWater >= Number.MAX_SAFE_INTEGER) {
    throw new RangeError('Step allocation stamp overflow')
  }
  return (highWater + 1) as StepAllocationStamp
}

/** Creates the session baseline identity for every raw step row in the snapshot. */
export function createStepBaseline(options: {
  readonly namespace: string
  readonly snapshot: Readonly<Record<string, unknown>>
}): StepIdentityBaseline {
  let ordinal = 0
  const { namespace, snapshot } = options
  const mintKey = (): StepKey => {
    const key = stepKeyText(namespace, 'b', ordinal)
    ordinal += 1
    return key
  }
  return { namespace, forest: buildForest(snapshot, mintKey) }
}

/** Folds stamped history entries over the baseline in lockstep with wire replay. */
export function foldStepIdentity(
  baseline: StepIdentityBaseline,
  entries: readonly StepHistoryEntry[],
): StepIdentityProjection {
  let forest: readonly StepKeyedRoot[] = baseline.forest
  let currentStamp: StepAllocationStamp | undefined
  let nextOrdinal = 0
  for (const entry of entries) {
    if (entry.allocationStamp !== currentStamp) {
      currentStamp = entry.allocationStamp
      nextOrdinal = 0
    }
    const allocator: Allocator = { stamp: entry.allocationStamp, nextOrdinal }
    forest = applyStepPatch(forest, baseline.namespace, entry.patch, allocator)
    nextOrdinal = allocator.nextOrdinal
  }
  return { namespace: baseline.namespace, forest, index: buildStepIndex(forest) }
}

/** Promotes a folded tree to the new baseline identity while keeping its keys. */
export function promoteStepIdentity(projection: StepIdentityProjection): StepIdentityBaseline {
  return { namespace: projection.namespace, forest: projection.forest }
}
