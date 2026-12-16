import * as fc from 'fast-check'
import { describe, expect, it } from 'vite-plus/test'

import {
  adjacentFlowTreeKey,
  adjacentFlowTreeNode,
  buildFlowTree,
  declareMoves,
  flowTreeHasKey,
  flowTreeLane,
  flowTreeLaneMoveTarget,
  flowTreeLeftTarget,
  flowTreeNodeOrder,
  flowTreeRightTarget,
  flowTreeStepKeys,
  moveInFlowTree,
  nodeRefEquals,
  planFlowTreeMove,
  type FlowTree,
  type FlowTreeRow,
  type Lane,
  type Slot,
} from './flow-tree.ts'
import { createStepBaseline, foldStepIdentity, type StepKey, type StepIndex } from './step-index.ts'
import type { WirePathSegment } from './graph-ir.ts'

function indexOf(snapshot: Readonly<Record<string, unknown>>): StepIndex {
  return foldStepIdentity(createStepBaseline({ namespace: 'flow-tree-test', snapshot }), []).index
}

function readAtPath(root: unknown, path: readonly WirePathSegment[]): unknown {
  let current = root
  for (const segment of path) {
    if (typeof segment === 'number') {
      if (!Array.isArray(current)) {
        return undefined
      }
      current = current[segment]
    } else if (typeof segment === 'string') {
      if (typeof current !== 'object' || current === null || Array.isArray(current)) {
        return undefined
      }
      current = (current as Record<string, unknown>)[segment]
    } else {
      return undefined
    }
  }
  return current
}

function tagOf(row: unknown): string | undefined {
  if (typeof row === 'object' && row !== null && !Array.isArray(row)) {
    const tag = (row as Record<string, unknown>)['tag']
    return typeof tag === 'string' ? tag : undefined
  }
  return undefined
}

function keysByTag(
  snapshot: Readonly<Record<string, unknown>>,
  index: StepIndex,
): Map<string, StepKey> {
  const out = new Map<string, StepKey>()
  for (const entry of index.entries) {
    const tag = tagOf(readAtPath(snapshot, entry.path))
    if (tag !== undefined) {
      out.set(tag, entry.key)
    }
  }
  return out
}

interface ModelRow {
  readonly key: StepKey
  readonly raw: unknown
  readonly isRule: boolean
  readonly trueState: 'list' | 'absent' | 'malformed'
  readonly falseState: 'list' | 'absent' | 'malformed'
  readonly trueRows: readonly ModelRow[]
  readonly falseRows: readonly ModelRow[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isRuleRow(raw: unknown): boolean {
  if (!isRecord(raw)) {
    return false
  }
  const type = raw['type']
  return typeof type === 'string' && type.trim().toLowerCase().replaceAll(/[\s-]/g, '') === 'rule'
}

function pathLookup(index: StepIndex) {
  const byPath = new Map<string, StepKey>()
  for (const entry of index.entries) {
    byPath.set(JSON.stringify(entry.path), entry.key)
  }
  return byPath
}

function buildIndependentModel(
  snapshot: Readonly<Record<string, unknown>>,
  index: StepIndex,
): readonly ModelRow[] {
  const byPath = pathLookup(index)
  const rootField = Array.isArray(snapshot['orchestrationSteps']) ? 'orchestrationSteps' : 'steps'
  const visitRows = (
    rows: readonly unknown[],
    prefix: readonly (string | number)[],
  ): ModelRow[] => {
    const out: ModelRow[] = []
    rows.forEach((raw, rawIndex) => {
      const path = [...prefix, rawIndex]
      const key = byPath.get(JSON.stringify(path))
      if (key === undefined) {
        throw new Error(`Missing key at ${JSON.stringify(path)}`)
      }
      out.push(visitRow(key, raw, path))
    })
    return out
  }
  const branchOf = (
    raw: unknown,
    field: 'trueActions' | 'falseActions',
    path: readonly (string | number)[],
  ): { readonly state: 'list' | 'absent' | 'malformed'; readonly rows: readonly ModelRow[] } => {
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
    return {
      state: 'list',
      rows: visitRows(value, [...path, field]),
    }
  }
  const visitRow = (key: StepKey, raw: unknown, path: readonly (string | number)[]): ModelRow => {
    const trueBranch = branchOf(raw, 'trueActions', path)
    const falseBranch = branchOf(raw, 'falseActions', path)
    return {
      key,
      raw,
      isRule: isRuleRow(raw),
      trueState: trueBranch.state,
      falseState: falseBranch.state,
      trueRows: trueBranch.rows,
      falseRows: falseBranch.rows,
    }
  }
  const rawRoot = Array.isArray(snapshot[rootField]) ? (snapshot[rootField] as unknown[]) : []
  return visitRows(rawRoot, [rootField])
}

function cloneModelRows(rows: readonly ModelRow[]): ModelRow[] {
  return rows.map((row) => ({
    ...row,
    trueRows: cloneModelRows(row.trueRows),
    falseRows: cloneModelRows(row.falseRows),
  }))
}

function findInModel(
  rows: readonly ModelRow[],
  key: StepKey,
  lane: Lane,
):
  | {
      readonly rows: readonly ModelRow[]
      readonly row: ModelRow
      readonly lane: Lane
      readonly index: number
    }
  | undefined {
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]
    if (row === undefined) {
      continue
    }
    if (row.key === key) {
      return { rows, row, lane, index: i }
    }
    const trueFound = findInModel(row.trueRows, key, {
      kind: 'branch',
      parent: row.key,
      arm: 'true',
    })
    if (trueFound !== undefined) {
      return trueFound
    }
    const falseFound = findInModel(row.falseRows, key, {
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

function removeFromModel(
  rows: readonly ModelRow[],
  key: StepKey,
): { readonly rows: readonly ModelRow[]; readonly found: ReturnType<typeof findInModel> } {
  let found: ReturnType<typeof findInModel> = undefined
  const visit = (list: readonly ModelRow[], lane: Lane): ModelRow[] => {
    const out: ModelRow[] = []
    for (let i = 0; i < list.length; i += 1) {
      const row = list[i]
      if (row === undefined) {
        continue
      }
      if (row.key === key) {
        found = { rows: list, row, lane, index: i }
        continue
      }
      const trueRows = visit(row.trueRows, { kind: 'branch', parent: row.key, arm: 'true' })
      const falseRows = visit(row.falseRows, { kind: 'branch', parent: row.key, arm: 'false' })
      out.push({ ...row, trueRows, falseRows })
    }
    return out
  }
  const next = visit(rows, { kind: 'root' })
  return { rows: next, found }
}

function modelLanes(stripped: readonly ModelRow[]): {
  readonly lane: Lane
  readonly keys: readonly StepKey[]
}[] {
  const out: { readonly lane: Lane; readonly keys: readonly StepKey[] }[] = []
  const visit = (rows: readonly ModelRow[]): void => {
    for (const row of rows) {
      if (row.isRule) {
        if (row.trueState !== 'malformed') {
          out.push({
            lane: { kind: 'branch', parent: row.key, arm: 'true' },
            keys: row.trueRows.map((child) => child.key),
          })
        }
        if (row.falseState !== 'malformed') {
          out.push({
            lane: { kind: 'branch', parent: row.key, arm: 'false' },
            keys: row.falseRows.map((child) => child.key),
          })
        }
      }
      visit(row.trueRows)
      visit(row.falseRows)
    }
  }
  out.push({ lane: { kind: 'root' }, keys: stripped.map((row) => row.key) })
  visit(stripped)
  return out
}

function sameLane(left: Lane, right: Lane): boolean {
  if (left.kind === 'root' || right.kind === 'root') {
    return left.kind === right.kind
  }
  return left.parent === right.parent && left.arm === right.arm
}

function slotKey(slot: Slot): string {
  const lane = slot.lane.kind === 'root' ? 'root' : `branch:${slot.lane.parent}:${slot.lane.arm}`
  return `${lane}|${slot.before ?? 'end'}`
}

function expectedNonOriginSlots(
  snapshot: Readonly<Record<string, unknown>>,
  index: StepIndex,
  key: StepKey,
): string[] {
  const model = buildIndependentModel(snapshot, index)
  const stripped = removeFromModel(cloneModelRows(model), key)
  const found = stripped.found
  if (found === undefined) {
    return []
  }
  const slots: string[] = []
  for (const entry of modelLanes(stripped.rows)) {
    const beforeOptions: (StepKey | null)[] = [...entry.keys, null]
    for (let position = 0; position < beforeOptions.length; position += 1) {
      const before = beforeOptions[position] ?? null
      if (sameLane(found.lane, entry.lane) && position === found.index) {
        continue
      }
      slots.push(slotKey({ lane: entry.lane, before }))
    }
  }
  return slots.sort()
}

function safeBuildFlowTree(
  snapshot: Readonly<Record<string, unknown>>,
  index: StepIndex,
): { readonly ok: true; readonly tree: FlowTree } | { readonly ok: false } {
  try {
    return { ok: true, tree: buildFlowTree(snapshot, index) }
  } catch {
    return { ok: false }
  }
}

function mustBuildFlowTree(
  snapshot: Readonly<Record<string, unknown>>,
  index: StepIndex,
): FlowTree {
  const result = safeBuildFlowTree(snapshot, index)
  expect(result.ok).toBe(true)
  if (!result.ok) {
    return { rootField: 'steps', rows: [] }
  }
  return result.tree
}

function safely<T>(fn: () => T): { readonly ok: true; readonly value: T } | { readonly ok: false } {
  try {
    return { ok: true, value: fn() }
  } catch {
    return { ok: false }
  }
}

function describeTree(tree: FlowTree): unknown {
  const describeRows = (rows: readonly FlowTreeRow[]): unknown[] =>
    rows.map((row) => ({
      key: row.key,
      name: row.name,
      isRule: row.isRule,
      trueState: row.trueBranch.state,
      falseState: row.falseBranch.state,
      trueRows: describeRows(row.trueBranch.rows),
      falseRows: describeRows(row.falseBranch.rows),
    }))
  return { rootField: tree.rootField, rows: describeRows(tree.rows) }
}

function nestedBranchFixture(): { readonly tree: FlowTree; readonly keys: Map<string, StepKey> } {
  const snapshot = {
    orchestrationSteps: [
      {
        id: 'r1',
        name: 'Outer',
        type: 'Rule',
        tag: 'R1',
        trueActions: [
          {
            id: 'r2',
            name: 'Inner',
            type: 'Rule',
            tag: 'R2',
            falseActions: [{ id: 'f', name: 'False Child', type: 'Notification', tag: 'F' }],
          },
          { id: 't', name: 'True Child', type: 'Notification', tag: 'T' },
        ],
        falseActions: [],
      },
    ],
  }
  const index = indexOf(snapshot)
  return { tree: mustBuildFlowTree(snapshot, index), keys: keysByTag(snapshot, index) }
}

function assertNestedBranchMoves(): void {
  const { tree, keys } = nestedBranchFixture()
  const keyR2 = keys.get('R2') as StepKey
  const keyF = keys.get('F') as StepKey
  const keyT = keys.get('T') as StepKey
  const toInnerTrue = planFlowTreeMove(tree, keyF, {
    lane: { kind: 'branch', parent: keyR2, arm: 'true' },
    before: null,
  })
  expect(toInnerTrue?.changed).toBe(true)
  expect(toInnerTrue?.sameLane).toBe(false)
  const movedTree = toInnerTrue?.tree
  expect(movedTree).toBeDefined()
  const outer = movedTree?.rows[0]
  const inner = outer?.trueBranch.rows.find((row) => row.key === keyR2)
  expect(inner?.falseBranch.rows).toEqual([])
  expect(inner?.trueBranch.rows.map((row) => row.key)).toEqual([keyF])
  const toInnerFalse = planFlowTreeMove(tree, keyT, {
    lane: { kind: 'branch', parent: keyR2, arm: 'false' },
    before: keyF,
  })
  expect(toInnerFalse?.changed).toBe(true)
  const noopBranch = planFlowTreeMove(tree, keyF, {
    lane: { kind: 'branch', parent: keyR2, arm: 'false' },
    before: null,
  })
  expect(noopBranch?.changed).toBe(false)
  expect(noopBranch?.tree).toBe(tree)
}

function assertBranchReorderPlans(): void {
  const { tree, keys } = nestedBranchFixture()
  const keyR1 = keys.get('R1') as StepKey
  const keyF = keys.get('F') as StepKey
  const keyT = keys.get('T') as StepKey
  const noopBranch = planFlowTreeMove(tree, keyF, {
    lane: { kind: 'branch', parent: keyF, arm: 'false' },
    before: null,
  })
  expect(noopBranch).toBeUndefined()
  const sameBranch = planFlowTreeMove(tree, keyT, {
    lane: { kind: 'branch', parent: keyR1, arm: 'true' },
    before: null,
  })
  expect(sameBranch?.sameLane).toBe(true)
  expect(sameBranch?.destination).toEqual({
    lane: { kind: 'branch', parent: keyR1, arm: 'true' },
    index: 1,
  })
  const toRoot = planFlowTreeMove(tree, keyT, {
    lane: { kind: 'root' },
    before: null,
  })
  expect(toRoot?.changed).toBe(true)
  expect(toRoot?.sameLane).toBe(false)
}

function safelyRun(body: () => void): () => void {
  return () => {
    try {
      body()
    } catch (error) {
      if (error instanceof Error && error.name === 'AssertionError') {
        throw error
      }
      expect(error).toBeUndefined()
    }
  }
}

describe('flow-tree kernel: lanes, order and declareMoves', () => {
  it(
    'builds lanes and preorder node order including opaque raw rows',
    safelyRun(() => {
      const snapshot = {
        orchestrationSteps: [
          { id: 'a', name: 'Alpha', type: 'Notification', tag: 'A' },
          null,
          {
            id: 'r',
            name: 'Rule R',
            type: 'Rule',
            tag: 'R',
            trueActions: [{ id: 't', name: 'True Step', type: 'Notification', tag: 'T' }],
            falseActions: [],
          },
        ],
      }
      const index = indexOf(snapshot)
      const tree = mustBuildFlowTree(snapshot, index)
      const keys = keysByTag(snapshot, index)
      expect(tree.rootField).toBe('orchestrationSteps')
      expect(tree.rows.map((row) => row.key)).toEqual([
        keys.get('A'),
        index.entries[1]?.key,
        keys.get('R'),
      ])
      expect(flowTreeLane(tree, { kind: 'root' })).toEqual(tree.rows.map((row) => row.key))
      expect(
        flowTreeLane(tree, { kind: 'branch', parent: keys.get('R') as StepKey, arm: 'true' }),
      ).toEqual([keys.get('T')])
      expect(
        flowTreeLane(tree, { kind: 'branch', parent: keys.get('R') as StepKey, arm: 'false' }),
      ).toEqual([])
      expect(flowTreeNodeOrder(tree)).toEqual([
        { kind: 'start' },
        { kind: 'step', key: keys.get('A') },
        { kind: 'step', key: index.entries[1]?.key },
        { kind: 'step', key: keys.get('R') },
        { kind: 'step', key: keys.get('T') },
        { kind: 'end' },
      ])
      expect(flowTreeStepKeys(tree)).toEqual(
        flowTreeNodeOrder(tree).flatMap((node) => (node.kind === 'step' ? [node.key] : [])),
      )
    }),
  )

  it(
    'declares origin once, excludes no-op slots, and never targets a rule inside itself',
    safelyRun(() => {
      const snapshot = {
        orchestrationSteps: [
          { id: 'a', name: 'Alpha', type: 'Notification', tag: 'A' },
          {
            id: 'r',
            name: 'Rule R',
            type: 'Rule',
            tag: 'R',
            trueActions: [{ id: 't', name: 'True Step', type: 'Notification', tag: 'T' }],
            falseActions: [],
          },
          { id: 'b', name: 'Beta', type: 'Notification', tag: 'B' },
        ],
      }
      const index = indexOf(snapshot)
      const tree = mustBuildFlowTree(snapshot, index)
      const keys = keysByTag(snapshot, index)
      const keyR = keys.get('R') as StepKey
      const candidates = declareMoves(tree, keyR)
      const origin = candidates.filter((candidate) => candidate.move === null)
      expect(origin).toHaveLength(1)
      expect(origin[0]?.id).toBe('origin')
      expect(origin[0]?.state()).toEqual(tree)
      expect(candidates.every((candidate) => candidate.label.length > 0)).toBe(true)
      expect(new Set(candidates.map((candidate) => candidate.id)).size).toBe(candidates.length)
      const destinations = candidates.flatMap((candidate) =>
        candidate.move === null ? [] : [candidate.move],
      )
      expect(
        destinations.some((slot) => slot.lane.kind === 'branch' && slot.lane.parent === keyR),
      ).toBe(false)
      const expected = expectedNonOriginSlots(snapshot, index, keyR).sort()
      expect(destinations.map(slotKey).sort()).toEqual(expected)
      const states = candidates.map((candidate) => JSON.stringify(describeTree(candidate.state())))
      expect(new Set(states).size).toBe(candidates.length)
      expect(moveInFlowTree(tree, keyR, { lane: { kind: 'root' }, before: keyR })).toBeUndefined()
    }),
  )

  it(
    'rejects malformed branches and allows an absent branch only at the end',
    safelyRun(() => {
      const snapshot = {
        steps: [
          {
            id: 'r',
            name: 'Rule R',
            type: 'Rule',
            tag: 'R',
            falseActions: null,
          },
          { id: 'a', name: 'Alpha', type: 'Notification', tag: 'A' },
        ],
      }
      const index = indexOf(snapshot)
      const tree = mustBuildFlowTree(snapshot, index)
      const keys = keysByTag(snapshot, index)
      const keyR = keys.get('R') as StepKey
      const keyA = keys.get('A') as StepKey
      const candidates = declareMoves(tree, keyA)
      const malformed = candidates.find(
        (candidate) =>
          candidate.move !== null &&
          candidate.move.lane.kind === 'branch' &&
          candidate.move.lane.arm === 'false',
      )
      expect(malformed).toBeUndefined()
      const trueLane: Lane = { kind: 'branch', parent: keyR, arm: 'true' }
      expect(planFlowTreeMove(tree, keyA, { lane: trueLane, before: null })?.changed).toBe(true)
      expect(moveInFlowTree(tree, keyA, { lane: trueLane, before: keyA })).toBeUndefined()
      expect(
        planFlowTreeMove(tree, keyA, {
          lane: { kind: 'branch', parent: keyR, arm: 'false' },
          before: null,
        }),
      ).toBeUndefined()
      const moved = moveInFlowTree(tree, keyA, { lane: trueLane, before: null })
      expect(moved).toBeDefined()
      const rowR = moved?.rows.find((row) => row.key === keyR)
      expect(rowR?.trueBranch.state).toBe('list')
      expect(rowR?.trueBranch.rows.map((row) => row.key)).toEqual([keyA])
      expect(flowTreeHasKey(tree, keyR)).toBe(true)
      expect(flowTreeHasKey(tree, 'missing' as StepKey)).toBe(false)
    }),
  )

  it(
    'walks keyboard navigation in node order and clamps at both edges',
    safelyRun(() => {
      const snapshot = {
        orchestrationSteps: [
          { id: 'a', name: 'Alpha', type: 'Notification', tag: 'A' },
          {
            id: 'r',
            name: 'Rule R',
            type: 'Rule',
            tag: 'R',
            trueActions: [{ id: 't', name: 'True Step', type: 'Notification', tag: 'T' }],
          },
        ],
      }
      const index = indexOf(snapshot)
      const tree = mustBuildFlowTree(snapshot, index)
      const keys = keysByTag(snapshot, index)
      const keyA = keys.get('A') as StepKey
      const keyR = keys.get('R') as StepKey
      const keyT = keys.get('T') as StepKey
      expect(adjacentFlowTreeKey(tree, undefined, 1)).toBe(keyA)
      expect(adjacentFlowTreeKey(tree, undefined, -1)).toBe(keyT)
      expect(adjacentFlowTreeKey(tree, keyA, 1)).toBe(keyR)
      expect(adjacentFlowTreeKey(tree, keyR, 1)).toBe(keyT)
      expect(adjacentFlowTreeKey(tree, keyT, 1)).toBe(keyT)
      expect(adjacentFlowTreeKey(tree, keyR, -1)).toBe(keyA)
    }),
  )

  it(
    'names rows from name, udoName, omwObjectName, trims whitespace and uses Step for opaque rows',
    safelyRun(() => {
      const snapshot = {
        orchestrationSteps: [
          { id: '1', name: '  Padded  ', type: 'Notification' },
          { id: '2', udoName: 'UDO Name', type: 'Notification' },
          { id: '3', omwObjectName: 'OMW Name', type: 'Notification' },
          { id: '4', name: '   ', type: 'Notification' },
          { id: '5', name: 'R1', type: '  RULE ', tag: 'R1' },
          { id: '6', name: 'R2', type: 'r-u-l-e', tag: 'R2' },
          'opaque',
          ['array-row'],
          null,
        ],
      }
      const index = indexOf(snapshot)
      const result = safeBuildFlowTree(snapshot, index)
      expect(result.ok).toBe(true)
      if (!result.ok) {
        return
      }
      expect(result.tree.rows.map((row) => row.name)).toEqual([
        'Padded',
        'UDO Name',
        'OMW Name',
        'Step',
        'R1',
        'R2',
        'Step',
        'Step',
        'Step',
      ])
      expect(result.tree.rows.slice(4, 6).map((row) => row.isRule)).toEqual([true, true])
      expect(result.tree.rows.slice(0, 4).every((row) => !row.isRule)).toBe(true)
    }),
  )

  it(
    'returns undefined for missing, non-Rule and malformed lanes, and exact candidate labels',
    safelyRun(() => {
      const snapshot = {
        orchestrationSteps: [
          { id: 'a', name: 'Alpha', type: 'Notification', tag: 'A' },
          { id: 'b', name: 'Beta', type: 'Notification', tag: 'B' },
          {
            id: 'r',
            name: 'Rule R',
            type: 'Rule',
            tag: 'R',
            trueActions: [{ id: 't', name: 'True Step', type: 'Notification', tag: 'T' }],
            falseActions: [],
          },
        ],
      }
      const index = indexOf(snapshot)
      const tree = mustBuildFlowTree(snapshot, index)
      const keys = keysByTag(snapshot, index)
      const keyA = keys.get('A') as StepKey
      const keyB = keys.get('B') as StepKey
      const keyT = keys.get('T') as StepKey
      const keyR = keys.get('R') as StepKey
      expect(flowTreeLane(tree, { kind: 'branch', parent: keyA, arm: 'true' })).toBeUndefined()
      expect(
        flowTreeLane(tree, { kind: 'branch', parent: 'missing' as StepKey, arm: 'true' }),
      ).toBeUndefined()
      expect(flowTreeLane(tree, { kind: 'branch', parent: keyR, arm: 'false' })).toEqual([])
      expect(
        planFlowTreeMove(tree, 'missing' as StepKey, {
          lane: { kind: 'root' },
          before: null,
        }),
      ).toBeUndefined()
      expect(
        planFlowTreeMove(tree, keyA, {
          lane: { kind: 'branch', parent: keyA, arm: 'true' },
          before: null,
        }),
      ).toBeUndefined()
      expect(
        planFlowTreeMove(tree, keyA, {
          lane: { kind: 'branch', parent: 'missing' as StepKey, arm: 'true' },
          before: null,
        }),
      ).toBeUndefined()
      expect(
        planFlowTreeMove(tree, keyA, {
          lane: { kind: 'root' },
          before: 'missing' as StepKey,
        }),
      ).toBeUndefined()
      expect(declareMoves(tree, 'missing' as StepKey)).toEqual([])
      expect(
        moveInFlowTree(tree, 'missing' as StepKey, { lane: { kind: 'root' }, before: null }),
      ).toBeUndefined()
      const noopSnapshot = {
        orchestrationSteps: [
          { id: 'a', name: 'Alpha', type: 'Notification', tag: 'A' },
          { id: 'b', name: 'Beta', type: 'Notification', tag: 'B' },
        ],
      }
      const noopIndex = indexOf(noopSnapshot)
      const noopTree = mustBuildFlowTree(noopSnapshot, noopIndex)
      const noopKeys = keysByTag(noopSnapshot, noopIndex)
      const noopA = noopKeys.get('A') as StepKey
      const noopB = noopKeys.get('B') as StepKey
      const noopPlan = planFlowTreeMove(noopTree, noopA, {
        lane: { kind: 'root' },
        before: noopB,
      })
      expect(noopPlan).toEqual({
        tree: noopTree,
        source: { lane: { kind: 'root' }, index: 0 },
        destination: { lane: { kind: 'root' }, index: 0 },
        changed: false,
        sameLane: true,
      })
      expect(moveInFlowTree(noopTree, noopA, { lane: { kind: 'root' }, before: noopB })).toBe(
        noopTree,
      )

      const labels: Record<string, string> = {}
      for (const candidate of declareMoves(tree, keyA)) {
        if (candidate.move !== null) {
          labels[slotKey(candidate.move)] = candidate.label
        }
      }
      expect(labels[slotKey({ lane: { kind: 'root' }, before: keyB })]).toBeUndefined()
      expect(labels[slotKey({ lane: { kind: 'root' }, before: keyR })]).toBe('Move before Rule R')
      expect(labels[slotKey({ lane: { kind: 'root' }, before: null })]).toBe('Move to end of root')
      expect(
        labels[slotKey({ lane: { kind: 'branch', parent: keyR, arm: 'true' }, before: keyT })],
      ).toBe('Move before True Step')
      expect(
        labels[slotKey({ lane: { kind: 'branch', parent: keyR, arm: 'true' }, before: null })],
      ).toBe('Move to end of True branch')
      expect(
        labels[slotKey({ lane: { kind: 'branch', parent: keyR, arm: 'false' }, before: null })],
      ).toBe('Move to end of False branch')

      const malformed = {
        orchestrationSteps: [
          { id: 'r', name: 'Rule R', type: 'Rule', tag: 'R', trueActions: [], falseActions: null },
        ],
      }
      const malformedIndex = indexOf(malformed)
      expect(safeBuildFlowTree(malformed, malformedIndex).ok).toBe(true)
      const malformedTree = mustBuildFlowTree(malformed, malformedIndex)
      const malformedR = keysByTag(malformed, malformedIndex).get('R') as StepKey
      expect(
        flowTreeLane(malformedTree, { kind: 'branch', parent: malformedR, arm: 'false' }),
      ).toBeUndefined()
      expect(
        planFlowTreeMove(malformedTree, malformedR, {
          lane: { kind: 'branch', parent: malformedR, arm: 'false' },
          before: null,
        }),
      ).toBeUndefined()
      expect(safely(() => flowTreeNodeOrder({ rootField: 'steps', rows: [] }))).toEqual({
        ok: true,
        value: [{ kind: 'start' }, { kind: 'end' }],
      })
    }),
  )

  it(
    'moves within and between nested branches and handles missing or empty keyboard targets',
    safelyRun(() => {
      assertNestedBranchMoves()
      assertBranchReorderPlans()
    }),
  )

  it(
    'handles missing and empty keyboard targets',
    safelyRun(() => {
      const snapshot = {
        orchestrationSteps: [
          { id: 'a', name: 'Alpha', type: 'Notification', tag: 'A' },
          { id: 'b', name: 'Beta', type: 'Notification', tag: 'B' },
        ],
      }
      const index = indexOf(snapshot)
      const tree = mustBuildFlowTree(snapshot, index)
      const keys = keysByTag(snapshot, index)
      const keyA = keys.get('A') as StepKey
      const emptyTree: FlowTree = { rootField: 'steps', rows: [] }
      expect(adjacentFlowTreeKey(emptyTree, undefined, 1)).toBeUndefined()
      expect(adjacentFlowTreeKey(tree, 'missing' as StepKey, 1)).toBe(keyA)
      expect(adjacentFlowTreeKey(tree, 'missing' as StepKey, -1)).toBe(keys.get('B'))
      expect(adjacentFlowTreeKey(tree, keyA, -1)).toBe(keyA)
    }),
  )

  it(
    'flow-tree property: declared moves equal the independent remove-and-insert model',
    safelyRun(() => {
      fc.assert(
        fc.property(
          fc.integer({ min: 0, max: 5000 }),
          fc.integer({ min: 0, max: 5000 }),
          (structureSeed, pickSeed) => {
            const snapshot = generateSnapshot(structureSeed)
            const index = indexOf(snapshot)
            const tree = mustBuildFlowTree(snapshot, index)
            const keys = [...keysByTag(snapshot, index).values()]
            expect(keys.length).toBeGreaterThan(0)
            const key = keys[pickSeed % keys.length] as StepKey
            const candidates = declareMoves(tree, key)
            const origin = candidates.filter((candidate) => candidate.move === null)
            expect(origin).toHaveLength(1)
            expect(origin[0]?.state()).toEqual(tree)
            const destinations = candidates.flatMap((candidate) =>
              candidate.move === null ? [] : [candidate.move],
            )
            expect(destinations.map(slotKey).sort()).toEqual(
              expectedNonOriginSlots(snapshot, index, key).sort(),
            )
            expect(new Set(candidates.map((candidate) => candidate.id)).size).toBe(
              candidates.length,
            )
            const states = candidates.map((candidate) =>
              JSON.stringify(describeTree(candidate.state())),
            )
            expect(new Set(states).size).toBe(candidates.length)
          },
        ),
        { numRuns: 30, seed: 20261215 },
      )
    }),
  )

  it(
    'navigates nodes, branches and one-slot lane moves from the same FlowTree',
    safelyRun(() => {
      const snapshot = {
        orchestrationSteps: [
          { id: 'a', name: 'Alpha', type: 'Notification', tag: 'A' },
          {
            id: 'r',
            name: 'Rule R',
            type: 'Rule',
            tag: 'R',
            trueActions: [
              {
                id: 'nr',
                name: 'Nested Rule',
                type: 'Rule',
                tag: 'NR',
                trueActions: [{ id: 'nt', name: 'Nested True', type: 'Notification', tag: 'NT' }],
                falseActions: [],
              },
              { id: 't2', name: 'True Two', type: 'Notification', tag: 'T2' },
            ],
            falseActions: [{ id: 'f', name: 'False One', type: 'Notification', tag: 'F' }],
          },
          { id: 'b', name: 'Beta', type: 'Notification', tag: 'B' },
        ],
      }
      const index = indexOf(snapshot)
      const tree = mustBuildFlowTree(snapshot, index)
      const keys = keysByTag(snapshot, index)
      const keyA = keys.get('A') as StepKey
      const keyR = keys.get('R') as StepKey
      const keyNR = keys.get('NR') as StepKey
      const keyNT = keys.get('NT') as StepKey
      const keyT2 = keys.get('T2') as StepKey
      const keyF = keys.get('F') as StepKey
      const keyB = keys.get('B') as StepKey
      const emptyTree: FlowTree = { rootField: 'steps', rows: [] }
      const start = { kind: 'start' as const }
      const end = { kind: 'end' as const }

      expect(adjacentFlowTreeNode(tree, start, -1)).toEqual(start)
      expect(adjacentFlowTreeNode(tree, start, 1)).toEqual({ kind: 'step', key: keyA })
      expect(adjacentFlowTreeNode(tree, end, 1)).toEqual(end)
      expect(adjacentFlowTreeNode(tree, end, -1)).toEqual({ kind: 'step', key: keyB })

      const firstRight = flowTreeRightTarget(tree, { kind: 'step', key: keyR }, undefined)
      expect(firstRight).toEqual({
        target: { kind: 'step', key: keyNR },
        rememberedRule: keyR,
      })
      const secondRight = flowTreeRightTarget(tree, firstRight.target, firstRight.rememberedRule)
      expect(secondRight).toEqual({
        target: { kind: 'step', key: keyF },
        rememberedRule: undefined,
      })
      expect(flowTreeRightTarget(tree, { kind: 'step', key: keyNT }, undefined)).toEqual({
        target: { kind: 'step', key: keyNT },
        rememberedRule: undefined,
      })
      expect(flowTreeLeftTarget(tree, { kind: 'step', key: keyT2 })).toEqual({
        kind: 'step',
        key: keyR,
      })
      expect(flowTreeLeftTarget(tree, { kind: 'step', key: keyA })).toEqual({
        kind: 'step',
        key: keyA,
      })
      expect(flowTreeLeftTarget(tree, start)).toEqual(start)

      expect(flowTreeLaneMoveTarget(tree, keyA, -1)).toBeUndefined()
      expect(flowTreeLaneMoveTarget(tree, keyA, 1)).toEqual({
        lane: { kind: 'root' },
        before: keyB,
      })
      expect(flowTreeLaneMoveTarget(tree, keyT2, -1)).toEqual({
        lane: { kind: 'branch', parent: keyR, arm: 'true' },
        before: keyNR,
      })
      expect(flowTreeLaneMoveTarget(tree, keyT2, 1)).toBeUndefined()
      expect(flowTreeLaneMoveTarget(tree, 'missing' as StepKey, 1)).toBeUndefined()
      expect(nodeRefEquals(undefined, start)).toBe(false)
      expect(nodeRefEquals(start, start)).toBe(true)
      expect(nodeRefEquals({ kind: 'step', key: keyA }, { kind: 'step', key: keyA })).toBe(true)
      expect(nodeRefEquals({ kind: 'step', key: keyA }, { kind: 'step', key: keyB })).toBe(false)
      expect(nodeRefEquals(start, end)).toBe(false)

      // Missing current nodes clamp to the edge they move toward.
      expect(adjacentFlowTreeNode(tree, { kind: 'step', key: 'missing' as StepKey }, 1)).toEqual(
        start,
      )
      expect(adjacentFlowTreeNode(tree, { kind: 'step', key: 'missing' as StepKey }, -1)).toEqual(
        end,
      )
      expect(adjacentFlowTreeNode(tree, start, -1)).toEqual(start)
      expect(adjacentFlowTreeNode(tree, end, 1)).toEqual(end)

      // Rules with an empty True or False branch fall through to the other branch or stay put.
      const branchlessSnapshot = {
        orchestrationSteps: [
          {
            id: 'r1',
            name: 'False Only',
            type: 'Rule',
            tag: 'R1',
            trueActions: [],
            falseActions: [{ id: 'f1', name: 'False One', type: 'Notification', tag: 'F1' }],
          },
          {
            id: 'r2',
            name: 'Empty Rule',
            type: 'Rule',
            tag: 'R2',
            trueActions: [],
            falseActions: [],
          },
          {
            id: 'r3',
            name: 'True Only',
            type: 'Rule',
            tag: 'R3',
            trueActions: [{ id: 't3', name: 'True Three', type: 'Notification', tag: 'T3' }],
            falseActions: [],
          },
        ],
      }
      const branchlessIndex = indexOf(branchlessSnapshot)
      const branchlessTree = mustBuildFlowTree(branchlessSnapshot, branchlessIndex)
      const branchlessKeys = keysByTag(branchlessSnapshot, branchlessIndex)
      const falseOnly = { kind: 'step' as const, key: branchlessKeys.get('R1') as StepKey }
      const emptyRule = { kind: 'step' as const, key: branchlessKeys.get('R2') as StepKey }
      const trueOnly = { kind: 'step' as const, key: branchlessKeys.get('R3') as StepKey }
      expect(flowTreeRightTarget(branchlessTree, falseOnly, undefined)).toEqual({
        target: { kind: 'step', key: branchlessKeys.get('F1') as StepKey },
        rememberedRule: undefined,
      })
      expect(flowTreeRightTarget(branchlessTree, emptyRule, undefined)).toEqual({
        target: emptyRule,
        rememberedRule: undefined,
      })
      const trueRight = flowTreeRightTarget(branchlessTree, trueOnly, undefined)
      expect(trueRight).toEqual({
        target: { kind: 'step', key: branchlessKeys.get('T3') as StepKey },
        rememberedRule: trueOnly.key,
      })
      expect(
        flowTreeRightTarget(branchlessTree, trueRight.target, trueRight.rememberedRule),
      ).toEqual({ target: trueRight.target, rememberedRule: undefined })
      expect(flowTreeRightTarget(tree, { kind: 'step', key: keyT2 }, 'missing' as StepKey)).toEqual(
        {
          target: { kind: 'step', key: keyT2 },
          rememberedRule: undefined,
        },
      )
      expect(
        flowTreeRightTarget(tree, { kind: 'step', key: 'missing' as StepKey }, undefined),
      ).toEqual({ target: { kind: 'step', key: 'missing' as StepKey }, rememberedRule: undefined })

      // A non-rule row with hidden child rows is not treated as a Rule branch.
      const opaqueChildrenTree: FlowTree = {
        rootField: 'steps',
        rows: [
          {
            key: 'opaque' as StepKey,
            name: 'Opaque',
            isRule: false,
            trueBranch: {
              state: 'list',
              rows: [
                {
                  key: 'hidden-t' as StepKey,
                  name: 'Hidden T',
                  isRule: false,
                  trueBranch: { state: 'absent', rows: [] },
                  falseBranch: { state: 'absent', rows: [] },
                },
              ],
            },
            falseBranch: {
              state: 'list',
              rows: [
                {
                  key: 'hidden-f' as StepKey,
                  name: 'Hidden F',
                  isRule: false,
                  trueBranch: { state: 'absent', rows: [] },
                  falseBranch: { state: 'absent', rows: [] },
                },
              ],
            },
          },
        ],
      }
      expect(
        flowTreeRightTarget(
          opaqueChildrenTree,
          { kind: 'step', key: 'hidden-t' as StepKey },
          'opaque' as StepKey,
        ),
      ).toEqual({
        target: { kind: 'step', key: 'hidden-t' as StepKey },
        rememberedRule: undefined,
      })
      expect(flowTreeLeftTarget(emptyTree, start)).toEqual(start)
      expect(flowTreeLeftTarget(emptyTree, end)).toEqual(end)
      expect(flowTreeLeftTarget(emptyTree, { kind: 'step', key: 'missing' as StepKey })).toEqual({
        kind: 'step',
        key: 'missing' as StepKey,
      })
      expect(flowTreeRightTarget(emptyTree, start, undefined)).toEqual({
        target: start,
        rememberedRule: undefined,
      })
    }),
  )
})

function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function generatorStepType(rng: () => number, isRule: boolean): string {
  if (isRule) {
    return 'Rule'
  }
  return rng() < 0.3 ? 'FutureKind' : 'Notification'
}

function addRuleBranches(
  base: Record<string, unknown>,
  depth: number,
  rng: () => number,
  makeRows: (depth: number, maxCount: number) => unknown[],
): void {
  base['trueActions'] = depth < 2 ? makeRows(depth + 1, 2) : []
  const branchRoll = rng()
  if (branchRoll < 0.2) {
    return
  }
  if (branchRoll < 0.32) {
    base['falseActions'] = null
    return
  }
  base['falseActions'] = depth < 2 ? makeRows(depth + 1, 2) : []
}

function generateSnapshot(seed: number): Record<string, unknown> {
  const rng = mulberry32(seed + 1)
  const rootField = seed % 2 === 0 ? 'orchestrationSteps' : 'steps'
  let rowSeq = 0
  const makeRows = (depth: number, maxCount: number): unknown[] => {
    const count = 1 + Math.floor(rng() * maxCount)
    const rows: unknown[] = []
    for (let i = 0; i < count; i += 1) {
      const tag = `r${rowSeq}`
      rowSeq += 1
      const isRule = rng() < 0.45 || rowSeq % 4 === 0
      const base: Record<string, unknown> = {
        id: `step_${tag}`,
        name: `Step ${tag}`,
        type: generatorStepType(rng, isRule),
        tag,
        vendorFlag: rng() < 0.5,
        nested: { list: [tag, null, Math.floor(rng() * 10)], spelling: 'keepMe' },
        transformations: [{ mapFrom: 'Lot', input: 'Line', custom: null }],
      }
      if (isRule) {
        addRuleBranches(base, depth, rng, makeRows)
      } else if (rng() < 0.15 && depth < 2) {
        base['trueActions'] = makeRows(depth + 1, 1)
      }
      rows.push(base)
      if (rng() < 0.08) {
        rows.push(null)
      }
    }
    return rows
  }
  return {
    name: 'ORC_FlowTree',
    productCode: '41',
    [rootField]: makeRows(0, 3),
  }
}
