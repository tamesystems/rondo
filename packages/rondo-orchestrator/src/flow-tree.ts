import type { WirePathSegment } from './graph-ir.ts'
import type { StepIndex, StepIndexEntry, StepKey } from './step-index.ts'

// Pure Tier-0 flow tree and Declarative Dragging candidate kernel for Orchestrator Studio.
// Lanes, node order, keyboard navigation and declareMoves are derived from the raw document
// and StepIndex only; this module never imports UI, DOM or geometry code.

export type Lane =
  | { readonly kind: 'root' }
  | { readonly kind: 'branch'; readonly parent: StepKey; readonly arm: 'true' | 'false' }

export interface Slot {
  readonly lane: Lane
  readonly before: StepKey | null
}

export type NodeRef =
  | { readonly kind: 'start' }
  | { readonly kind: 'end' }
  | { readonly kind: 'step'; readonly key: StepKey }

export type FlowBranchState = 'list' | 'absent' | 'malformed'

export interface FlowTreeBranch {
  readonly state: FlowBranchState
  readonly rows: readonly FlowTreeRow[]
}

export interface FlowTreeRow {
  readonly key: StepKey
  readonly name: string
  readonly isRule: boolean
  readonly trueBranch: FlowTreeBranch
  readonly falseBranch: FlowTreeBranch
}

export interface FlowTree {
  readonly rootField: 'orchestrationSteps' | 'steps'
  readonly rows: readonly FlowTreeRow[]
}

export interface FlowTreeMoveCandidate {
  readonly id: string
  readonly label: string
  readonly move: Slot | null
  readonly state: () => FlowTree
}

export interface FlowTreeMovePlan {
  readonly tree: FlowTree
  readonly source: { readonly lane: Lane; readonly index: number }
  readonly destination: { readonly lane: Lane; readonly index: number }
  readonly changed: boolean
  readonly sameLane: boolean
}

interface RowLocation {
  readonly row: FlowTreeRow
  readonly lane: Lane
  readonly index: number
}

interface RemovedRow {
  readonly tree: FlowTree
  readonly found: RowLocation
}

interface BranchChildren {
  readonly true: StepIndexEntry[]
  readonly false: StepIndexEntry[]
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readAtPath(root: unknown, path: readonly WirePathSegment[]): unknown {
  let current = root
  for (const segment of path) {
    const key = typeof segment === 'object' ? segment.jsonKey : segment
    current = (current as Readonly<Record<string | number, unknown>>)[key]
  }
  return current
}

function rawName(raw: unknown): string {
  if (!isRecord(raw)) {
    return 'Step'
  }
  for (const field of ['name', 'udoName', 'omwObjectName']) {
    const value = raw[field]
    if (typeof value === 'string' && value.trim() !== '') {
      return value.trim()
    }
  }
  return 'Step'
}

function rawIsRule(raw: unknown): boolean {
  if (!isRecord(raw)) {
    return false
  }
  const type = raw['type']
  return typeof type === 'string' && type.trim().toLowerCase().replaceAll(/[\s-]/g, '') === 'rule'
}

function branchFor(
  raw: unknown,
  field: 'trueActions' | 'falseActions',
  entries: readonly StepIndexEntry[],
  buildRow: (entry: StepIndexEntry) => FlowTreeRow,
): FlowTreeBranch {
  if (!isRecord(raw)) {
    return { state: 'absent', rows: [] }
  }
  const value = raw[field]
  if (value === undefined) {
    return { state: 'absent', rows: [] }
  }
  if (!Array.isArray(value)) {
    return { state: 'malformed', rows: [] }
  }
  return { state: 'list', rows: entries.map(buildRow) }
}

/** Builds the keyed FlowTree for the document snapshot and its StepIndex. */
export function buildFlowTree(
  snapshot: Readonly<Record<string, unknown>>,
  index: StepIndex,
): FlowTree {
  const rootField: FlowTree['rootField'] = Array.isArray(snapshot['orchestrationSteps'])
    ? 'orchestrationSteps'
    : 'steps'
  const children = new Map<StepKey, BranchChildren>()
  const rootEntries: StepIndexEntry[] = []
  for (const entry of index.entries) {
    if (entry.parent === null) {
      if (entry.path[0] === rootField) {
        rootEntries.push(entry)
      }
      continue
    }
    const existing = children.get(entry.parent)
    const branch = existing ?? { true: [], false: [] }
    if (entry.arm === 'true') {
      branch.true.push(entry)
    } else {
      branch.false.push(entry)
    }
    children.set(entry.parent, branch)
  }
  const buildRow = (entry: StepIndexEntry): FlowTreeRow => {
    const raw = readAtPath(snapshot, entry.path)
    const branchChildren = children.get(entry.key)
    const trueEntries = branchChildren?.true ?? []
    const falseEntries = branchChildren?.false ?? []
    return {
      key: entry.key,
      name: rawName(raw),
      isRule: rawIsRule(raw),
      trueBranch: branchFor(raw, 'trueActions', trueEntries, buildRow),
      falseBranch: branchFor(raw, 'falseActions', falseEntries, buildRow),
    }
  }
  return { rootField, rows: rootEntries.map(buildRow) }
}

function findRowInRows(
  rows: readonly FlowTreeRow[],
  key: StepKey,
  lane: Lane,
): RowLocation | undefined {
  for (const [index, row] of rows.entries()) {
    if (row.key === key) {
      return { row, lane, index }
    }
    const trueFound = findRowInRows(row.trueBranch.rows, key, {
      kind: 'branch',
      parent: row.key,
      arm: 'true',
    })
    if (trueFound !== undefined) {
      return trueFound
    }
    const falseFound = findRowInRows(row.falseBranch.rows, key, {
      kind: 'branch',
      parent: row.key,
      arm: 'false',
    })
    if (falseFound !== undefined) {
      return falseFound
    }
  }
  return undefined
}

function findRow(tree: FlowTree, key: StepKey): RowLocation | undefined {
  return findRowInRows(tree.rows, key, { kind: 'root' })
}

/** Returns true when the FlowTree contains the key. */
export function flowTreeHasKey(tree: FlowTree, key: StepKey): boolean {
  return findRow(tree, key) !== undefined
}

function laneKey(lane: Lane): string {
  const branch = lane as { readonly parent?: StepKey; readonly arm?: 'true' | 'false' }
  return `${lane.kind}|${String(branch.parent)}|${String(branch.arm)}`
}

function sameLane(left: Lane, right: Lane): boolean {
  return laneKey(left) === laneKey(right)
}

/** Returns the ordered keys in a legal lane, or undefined for a missing, non-Rule or malformed lane. */
export function flowTreeLane(tree: FlowTree, lane: Lane): readonly StepKey[] | undefined {
  if (lane.kind === 'root') {
    return tree.rows.map((row) => row.key)
  }
  const parent = findRow(tree, lane.parent)
  if (parent === undefined || !parent.row.isRule) {
    return undefined
  }
  const branch = lane.arm === 'true' ? parent.row.trueBranch : parent.row.falseBranch
  if (branch.state === 'malformed') {
    return undefined
  }
  return branch.rows.map((row) => row.key)
}

function laneRows(tree: FlowTree, lane: Lane): readonly FlowTreeRow[] | undefined {
  if (lane.kind === 'root') {
    return tree.rows
  }
  const parent = findRow(tree, lane.parent)
  if (parent === undefined || !parent.row.isRule) {
    return undefined
  }
  const branch = lane.arm === 'true' ? parent.row.trueBranch : parent.row.falseBranch
  return branch.state === 'malformed' ? undefined : branch.rows
}

function removeFromRows(
  rows: readonly FlowTreeRow[],
  key: StepKey,
  lane: Lane,
): { readonly rows: readonly FlowTreeRow[]; readonly found: RowLocation } | undefined {
  for (const [index, row] of rows.entries()) {
    if (row.key === key) {
      const nextRows = [...rows.slice(0, index), ...rows.slice(index + 1)]
      return { rows: nextRows, found: { row, lane, index } }
    }
  }
  for (const [index, row] of rows.entries()) {
    const trueRemoved = removeFromRows(row.trueBranch.rows, key, {
      kind: 'branch',
      parent: row.key,
      arm: 'true',
    })
    if (trueRemoved !== undefined) {
      const nextRow: FlowTreeRow = {
        ...row,
        trueBranch: { ...row.trueBranch, rows: trueRemoved.rows },
      }
      const nextRows = [...rows]
      nextRows[index] = nextRow
      return { rows: nextRows, found: trueRemoved.found }
    }
    const falseRemoved = removeFromRows(row.falseBranch.rows, key, {
      kind: 'branch',
      parent: row.key,
      arm: 'false',
    })
    if (falseRemoved !== undefined) {
      const nextRow: FlowTreeRow = {
        ...row,
        falseBranch: { ...row.falseBranch, rows: falseRemoved.rows },
      }
      const nextRows = [...rows]
      nextRows[index] = nextRow
      return { rows: nextRows, found: falseRemoved.found }
    }
  }
  return undefined
}

function removeRowFromTree(tree: FlowTree, key: StepKey): RemovedRow | undefined {
  const removed = removeFromRows(tree.rows, key, { kind: 'root' })
  if (removed === undefined) {
    return undefined
  }
  return {
    tree: { ...tree, rows: removed.rows },
    found: removed.found,
  }
}

function insertIntoBranchRows(
  rows: readonly FlowTreeRow[],
  parentKey: StepKey,
  arm: 'true' | 'false',
  index: number,
  rowToInsert: FlowTreeRow,
): readonly FlowTreeRow[] | undefined {
  for (const [rowIndex, row] of rows.entries()) {
    if (row.key === parentKey) {
      const branch = arm === 'true' ? row.trueBranch : row.falseBranch
      const nextBranchRows = [...branch.rows]
      nextBranchRows.splice(index, 0, rowToInsert)
      const nextBranch: FlowTreeBranch = {
        state: branch.state === 'absent' ? 'list' : branch.state,
        rows: nextBranchRows,
      }
      const nextRow: FlowTreeRow =
        arm === 'true' ? { ...row, trueBranch: nextBranch } : { ...row, falseBranch: nextBranch }
      const nextRows = [...rows]
      nextRows[rowIndex] = nextRow
      return nextRows
    }
    const trueInserted = insertIntoBranchRows(
      row.trueBranch.rows,
      parentKey,
      arm,
      index,
      rowToInsert,
    )
    if (trueInserted !== undefined) {
      const nextRow: FlowTreeRow = {
        ...row,
        trueBranch: { ...row.trueBranch, rows: trueInserted },
      }
      const nextRows = [...rows]
      nextRows[rowIndex] = nextRow
      return nextRows
    }
    const falseInserted = insertIntoBranchRows(
      row.falseBranch.rows,
      parentKey,
      arm,
      index,
      rowToInsert,
    )
    if (falseInserted !== undefined) {
      const nextRow: FlowTreeRow = {
        ...row,
        falseBranch: { ...row.falseBranch, rows: falseInserted },
      }
      const nextRows = [...rows]
      nextRows[rowIndex] = nextRow
      return nextRows
    }
  }
  return undefined
}

/** Plans one legal move inside the FlowTree, returning undefined for a missing key or illegal slot. */
export function planFlowTreeMove(
  tree: FlowTree,
  key: StepKey,
  slot: Slot,
): FlowTreeMovePlan | undefined {
  const removed = removeRowFromTree(tree, key)
  if (removed === undefined) {
    return undefined
  }
  const destinationRows = laneRows(removed.tree, slot.lane)
  if (destinationRows === undefined) {
    return undefined
  }
  let destinationIndex: number
  if (slot.before === null) {
    destinationIndex = destinationRows.length
  } else {
    destinationIndex = destinationRows.findIndex((row) => row.key === slot.before)
    if (destinationIndex < 0) {
      return undefined
    }
  }
  const same = sameLane(removed.found.lane, slot.lane)
  const changed = !(same && destinationIndex === removed.found.index)
  const source = { lane: removed.found.lane, index: removed.found.index }
  const destination = { lane: slot.lane, index: destinationIndex }
  if (!changed) {
    return { tree, source, destination, changed: false, sameLane: same }
  }
  let nextRows: readonly FlowTreeRow[]
  if (slot.lane.kind === 'root') {
    const rootRows = [...removed.tree.rows]
    rootRows.splice(destinationIndex, 0, removed.found.row)
    nextRows = rootRows
  } else {
    nextRows =
      insertIntoBranchRows(
        removed.tree.rows,
        slot.lane.parent,
        slot.lane.arm,
        destinationIndex,
        removed.found.row,
      ) ?? removed.tree.rows
  }
  return {
    tree: { ...removed.tree, rows: nextRows },
    source,
    destination,
    changed: true,
    sameLane: same,
  }
}

/** Applies a legal move to a FlowTree, returning the same tree for a no-op slot. */
export function moveInFlowTree(tree: FlowTree, key: StepKey, slot: Slot): FlowTree | undefined {
  return planFlowTreeMove(tree, key, slot)?.tree
}

interface LaneEntry {
  readonly lane: Lane
  readonly rows: readonly FlowTreeRow[]
}

function collectMoveLanes(tree: FlowTree): readonly LaneEntry[] {
  const lanes: LaneEntry[] = [{ lane: { kind: 'root' }, rows: tree.rows }]
  const visit = (rows: readonly FlowTreeRow[]): void => {
    for (const row of rows) {
      if (row.isRule) {
        if (row.trueBranch.state !== 'malformed') {
          lanes.push({
            lane: { kind: 'branch', parent: row.key, arm: 'true' },
            rows: row.trueBranch.rows,
          })
        }
        if (row.falseBranch.state !== 'malformed') {
          lanes.push({
            lane: { kind: 'branch', parent: row.key, arm: 'false' },
            rows: row.falseBranch.rows,
          })
        }
      }
      visit(row.trueBranch.rows)
      visit(row.falseBranch.rows)
    }
  }
  visit(tree.rows)
  return lanes
}

function laneLabel(lane: Lane, before: FlowTreeRow | undefined): string {
  if (before !== undefined) {
    return `Move before ${before.name}`
  }
  if (lane.kind === 'root') {
    return 'Move to end of root'
  }
  return lane.arm === 'true' ? 'Move to end of True branch' : 'Move to end of False branch'
}

/** Declares the origin once plus every distinct legal future FlowTree state for the step. */
export function declareMoves(tree: FlowTree, key: StepKey): readonly FlowTreeMoveCandidate[] {
  const removed = removeRowFromTree(tree, key)
  if (removed === undefined) {
    return []
  }
  const candidates: FlowTreeMoveCandidate[] = [
    {
      id: 'origin',
      label: 'Origin',
      move: null,
      state: () => tree,
    },
  ]
  for (const entry of collectMoveLanes(removed.tree)) {
    for (let position = 0; position <= entry.rows.length; position += 1) {
      if (sameLane(removed.found.lane, entry.lane) && position === removed.found.index) {
        continue
      }
      const beforeRow = entry.rows[position]
      const before = beforeRow === undefined ? null : beforeRow.key
      const slot: Slot = { lane: entry.lane, before }
      candidates.push({
        id: `move:${JSON.stringify(slot)}`,
        label: laneLabel(entry.lane, beforeRow),
        move: slot,
        state: () => {
          const next = moveInFlowTree(tree, key, slot)
          return next === undefined ? tree : next
        },
      })
    }
  }
  return candidates
}

/** Returns Start, every step in preorder (rule, True, False), then End. */
export function flowTreeNodeOrder(tree: FlowTree): readonly NodeRef[] {
  const order: NodeRef[] = [{ kind: 'start' }]
  const visit = (rows: readonly FlowTreeRow[]): void => {
    for (const row of rows) {
      order.push({ kind: 'step', key: row.key })
      visit(row.trueBranch.rows)
      visit(row.falseBranch.rows)
    }
  }
  visit(tree.rows)
  order.push({ kind: 'end' })
  return order
}

/** Returns step keys in visual traversal order. */
export function flowTreeStepKeys(tree: FlowTree): readonly StepKey[] {
  const keys: StepKey[] = []
  const visit = (rows: readonly FlowTreeRow[]): void => {
    for (const row of rows) {
      keys.push(row.key)
      visit(row.trueBranch.rows)
      visit(row.falseBranch.rows)
    }
  }
  visit(tree.rows)
  return keys
}

/** Returns the neighbouring node in node order (Start, preorder steps, End), clamped at both edges. */
export function adjacentFlowTreeNode(tree: FlowTree, current: NodeRef, delta: -1 | 1): NodeRef {
  const order = flowTreeNodeOrder(tree)
  const index = order.findIndex((node) => nodeRefEquals(node, current))
  let targetIndex: number
  if (index < 0) {
    targetIndex = delta === 1 ? 0 : order.length - 1
  } else {
    targetIndex = Math.max(0, Math.min(order.length - 1, index + delta))
  }
  return order[targetIndex] as NodeRef
}

export function nodeRefEquals(left: NodeRef | undefined, right: NodeRef): boolean {
  if (left === undefined || left.kind !== right.kind) {
    return false
  }
  if (left.kind !== 'step') {
    return true
  }
  return right.kind === 'step' && left.key === right.key
}

/** Left from a branch step focuses its parent rule; elsewhere focus stays put. */
export function flowTreeLeftTarget(tree: FlowTree, current: NodeRef): NodeRef {
  if (current.kind === 'step') {
    const location = findRow(tree, current.key)
    if (location?.lane.kind === 'branch') {
      return { kind: 'step', key: location.lane.parent }
    }
  }
  return current
}

export interface FlowTreeRightTarget {
  readonly target: NodeRef
  readonly rememberedRule: StepKey | undefined
}

function firstBranchStep(
  tree: FlowTree,
  parent: StepKey,
  arm: 'true' | 'false',
): StepKey | undefined {
  const parentRow = findRow(tree, parent)
  if (parentRow === undefined) {
    return
  }
  if (!parentRow.row.isRule) {
    return
  }
  const branch = arm === 'true' ? parentRow.row.trueBranch : parentRow.row.falseBranch
  return branch.rows[0]?.key
}

/**
 * Right on a rule focuses the first True step and remembers the rule for one keystroke.
 * The next Right on that first True step jumps to the rule's first False step instead of
 * letting a nested rule capture it.
 */
export function flowTreeRightTarget(
  tree: FlowTree,
  current: NodeRef,
  rememberedRule: StepKey | undefined,
): FlowTreeRightTarget {
  if (current.kind === 'step') {
    if (rememberedRule !== undefined) {
      const firstTrue = firstBranchStep(tree, rememberedRule, 'true')
      if (firstTrue === current.key) {
        const firstFalse = firstBranchStep(tree, rememberedRule, 'false')
        return {
          target: firstFalse === undefined ? current : { kind: 'step', key: firstFalse },
          rememberedRule: undefined,
        }
      }
    }
    const location = findRow(tree, current.key)
    if (location !== undefined && location.row.isRule) {
      const firstTrue = firstBranchStep(tree, current.key, 'true')
      if (firstTrue !== undefined) {
        return { target: { kind: 'step', key: firstTrue }, rememberedRule: current.key }
      }
      const firstFalse = firstBranchStep(tree, current.key, 'false')
      return {
        target: firstFalse === undefined ? current : { kind: 'step', key: firstFalse },
        rememberedRule: undefined,
      }
    }
  }
  return { target: current, rememberedRule: undefined }
}

/**
 * The slot directly after a node in its own lane: the start of the flow after Start, and
 * undefined for End, an unknown step, or a lane that cannot take steps.
 */
export function flowTreeSlotAfter(tree: FlowTree, node: NodeRef): Slot | undefined {
  if (node.kind === 'start') {
    return { lane: { kind: 'root' }, before: tree.rows[0]?.key ?? null }
  }
  const location = node.kind === 'step' ? findRow(tree, node.key) : undefined
  if (location === undefined) {
    return undefined
  }
  const after = flowTreeLane(tree, location.lane)?.[location.index + 1]
  return { lane: location.lane, before: after ?? null }
}

/** Picks the declared move exactly one slot up or down in the step's own lane, if it exists. */
export function flowTreeLaneMoveTarget(
  tree: FlowTree,
  key: StepKey,
  delta: -1 | 1,
): Slot | undefined {
  const location = findRow(tree, key)
  if (location === undefined) {
    return undefined
  }
  const wantedDestination = location.index + delta
  for (const candidate of declareMoves(tree, key)) {
    if (candidate.move === null || !sameLane(candidate.move.lane, location.lane)) {
      continue
    }
    const plan = planFlowTreeMove(tree, key, candidate.move)
    if (plan?.destination.index === wantedDestination) {
      return candidate.move
    }
  }
  return undefined
}
