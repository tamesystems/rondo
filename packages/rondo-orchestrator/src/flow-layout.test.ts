import * as fc from 'fast-check'
import { describe, expect, it } from 'vite-plus/test'

import {
  arrangementForWidth,
  clientToWorld,
  flowLandings,
  layoutFlow,
  worldToClient,
  type CardMetrics,
  type LayoutResult,
  type LaneBox,
  type NodeBox,
} from './flow-layout.ts'
import {
  buildFlowTree,
  declareMoves,
  flowTreeNodeOrder,
  flowTreeStepKeys,
  type FlowTree,
  type FlowTreeRow,
  type Lane,
} from './flow-tree.ts'
import { createStepBaseline, foldStepIdentity, type StepIndex, type StepKey } from './step-index.ts'
import { CANVAS_FIXTURE_NAMES, loadCanvasFixture } from './canvas-work.test-support.ts'

const METRICS: CardMetrics = {
  cardHeight: 60,
  rowGap: 10,
  laneGap: 16,
  branchGap: 8,
  horizontalPadding: 10,
}

const ZOOMS = [0.85, 1, 1.15] as const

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

function key(name: string): StepKey {
  return name as StepKey
}

function leaf(name: string, isRule = false): FlowTreeRow {
  return {
    key: key(name),
    name,
    isRule,
    trueBranch: { state: 'absent', rows: [] },
    falseBranch: { state: 'absent', rows: [] },
  }
}

function rule(
  name: string,
  trueRows: readonly FlowTreeRow[],
  falseRows: readonly FlowTreeRow[],
  isRule = true,
): FlowTreeRow {
  return {
    key: key(name),
    name,
    isRule,
    trueBranch: { state: trueRows.length > 0 ? 'list' : 'absent', rows: trueRows },
    falseBranch: { state: falseRows.length > 0 ? 'list' : 'absent', rows: falseRows },
  }
}

function treeOf(rows: readonly FlowTreeRow[]): FlowTree {
  return { rootField: 'steps', rows }
}

function indexOf(snapshot: Readonly<Record<string, unknown>>): StepIndex {
  return foldStepIdentity(createStepBaseline({ namespace: 'flow-layout-test', snapshot }), []).index
}

function treeForSnapshot(snapshot: Readonly<Record<string, unknown>>): FlowTree {
  return buildFlowTree(snapshot, indexOf(snapshot))
}

function stepBox(result: LayoutResult, stepKey: StepKey): NodeBox | undefined {
  return result.boxes.find((box) => box.ref.kind === 'step' && box.ref.key === stepKey)
}

function laneKey(lane: Lane): string {
  return lane.kind === 'root' ? 'root' : `branch|${lane.parent}|${lane.arm}`
}

function findLane(result: LayoutResult, lane: Lane): LaneBox | undefined {
  const wanted = laneKey(lane)
  return result.lanes.find((box) => laneKey(box.lane) === wanted)
}

function rowBox(result: LayoutResult, rowKey: StepKey): NodeBox {
  const box = stepBox(result, rowKey)
  if (box === undefined) {
    throw new Error(`Missing box for ${rowKey}`)
  }
  return box
}

function subtreeKeys(row: FlowTreeRow): StepKey[] {
  return [
    row.key,
    ...row.trueBranch.rows.flatMap(subtreeKeys),
    ...row.falseBranch.rows.flatMap(subtreeKeys),
  ]
}

function contains(outer: NodeBox | LaneBox, inner: NodeBox): boolean {
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height
  )
}

function overlaps(left: NodeBox, right: NodeBox): boolean {
  return (
    left.x < right.x + right.width &&
    right.x < left.x + left.width &&
    left.y < right.y + right.height &&
    right.y < left.y + left.height
  )
}

function assertChildSubtreeInside(
  result: LayoutResult,
  rows: readonly FlowTreeRow[],
  lane: Lane,
): void {
  const laneBox = findLane(result, lane)
  expect(laneBox).toBeDefined()
  if (laneBox === undefined) {
    return
  }
  for (const row of rows) {
    for (const descendant of subtreeKeys(row)) {
      expect(contains(laneBox, rowBox(result, descendant))).toBe(true)
    }
  }
}

function assertLayoutInvariants(tree: FlowTree, result: LayoutResult): void {
  expect(result.order).toEqual(flowTreeNodeOrder(tree))
  const stepKeys = flowTreeStepKeys(tree)
  expect(result.boxes.map((box) => box.ref)).toEqual([
    { kind: 'start' },
    ...stepKeys.map((stepKey) => ({ kind: 'step', key: stepKey })),
    { kind: 'end' },
  ])
  for (const box of result.boxes) {
    expect(Number.isFinite(box.x)).toBe(true)
    expect(Number.isFinite(box.y)).toBe(true)
    expect(box.width).toBeGreaterThanOrEqual(220)
    expect(box.width).toBeLessThanOrEqual(580)
    expect(box.height).toBeGreaterThanOrEqual(0)
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.y).toBeGreaterThanOrEqual(0)
  }
  for (const [leftIndex, left] of result.boxes.entries()) {
    for (const [rightIndex, right] of result.boxes.entries()) {
      if (leftIndex < rightIndex) {
        expect(overlaps(left, right)).toBe(false)
      }
    }
  }
  for (const laneBox of result.lanes) {
    expect(Number.isFinite(laneBox.x)).toBe(true)
    expect(Number.isFinite(laneBox.y)).toBe(true)
    expect(laneBox.width).toBeGreaterThanOrEqual(220)
    expect(laneBox.height).toBeGreaterThanOrEqual(0)
  }
  for (const edge of result.edges) {
    expect(edge.points.length).toBeGreaterThanOrEqual(2)
    for (const point of edge.points) {
      expect(Number.isFinite(point.x)).toBe(true)
      expect(Number.isFinite(point.y)).toBe(true)
    }
  }
  assertChildSubtreeInside(result, tree.rows, { kind: 'root' })
  const visitRow = (row: FlowTreeRow): void => {
    const hasBranches =
      row.isRule || row.trueBranch.state === 'list' || row.falseBranch.state === 'list'
    if (hasBranches) {
      assertChildSubtreeInside(result, row.trueBranch.rows, {
        kind: 'branch',
        parent: row.key,
        arm: 'true',
      })
      assertChildSubtreeInside(result, row.falseBranch.rows, {
        kind: 'branch',
        parent: row.key,
        arm: 'false',
      })
    }
    for (const child of row.trueBranch.rows) {
      visitRow(child)
    }
    for (const child of row.falseBranch.rows) {
      visitRow(child)
    }
  }
  for (const row of tree.rows) {
    visitRow(row)
  }
  expect(result.size.width).toBeGreaterThan(0)
  expect(result.size.height).toBeGreaterThan(0)
}

describe('flow-layout kernel: boxes, lanes and transforms', () => {
  it(
    'arrangement switches to stacked below 480 px and clamps card widths to 220-580 px',
    safelyRun(() => {
      expect(arrangementForWidth(0)).toBe('stacked')
      expect(arrangementForWidth(479)).toBe('stacked')
      expect(arrangementForWidth(480)).toBe('lanes')
      expect(arrangementForWidth(481)).toBe('lanes')
      expect(arrangementForWidth(600)).toBe('lanes')
      const single = treeOf([leaf('a')])
      const widths: readonly (readonly [number, number])[] = [
        [0, 220],
        [239, 220],
        [240, 220],
        [250, 230],
        [599, 579],
        [600, 580],
        [601, 580],
      ]
      for (const [stageWidth, expected] of widths) {
        const result = layoutFlow({
          tree: single,
          metrics: METRICS,
          width: stageWidth,
          arrangement: 'lanes',
        })
        expect(stepBox(result, key('a'))?.width).toBe(expected)
      }
    }),
  )

  it(
    'lays out start, nested rule branches, siblings and end exactly in lanes',
    safelyRun(() => {
      const tree = treeOf([leaf('a'), rule('r', [leaf('t1'), leaf('t2')], [leaf('f')]), leaf('b')])
      const result = layoutFlow({ tree, metrics: METRICS, width: 600, arrangement: 'lanes' })
      expect(result.size).toEqual({ width: 1176, height: 478 })
      expect(result.boxes).toEqual([
        { ref: { kind: 'start' }, x: 0, y: 0, width: 580, height: 60 },
        { ref: { kind: 'step', key: key('a') }, x: 0, y: 70, width: 580, height: 60 },
        { ref: { kind: 'step', key: key('r') }, x: 0, y: 140, width: 580, height: 60 },
        { ref: { kind: 'step', key: key('t1') }, x: 0, y: 208, width: 580, height: 60 },
        { ref: { kind: 'step', key: key('t2') }, x: 0, y: 278, width: 580, height: 60 },
        { ref: { kind: 'step', key: key('f') }, x: 596, y: 208, width: 580, height: 60 },
        { ref: { kind: 'step', key: key('b') }, x: 0, y: 348, width: 580, height: 60 },
        { ref: { kind: 'end' }, x: 0, y: 418, width: 580, height: 60 },
      ])
      expect(result.lanes).toEqual([
        { lane: { kind: 'root' }, x: 0, y: 70, width: 1176, height: 338 },
        {
          lane: { kind: 'branch', parent: key('r'), arm: 'true' },
          x: 0,
          y: 208,
          width: 580,
          height: 130,
        },
        {
          lane: { kind: 'branch', parent: key('r'), arm: 'false' },
          x: 596,
          y: 208,
          width: 580,
          height: 60,
        },
      ])
      expect(result.edges).toEqual([
        {
          points: [
            { x: 290, y: 60 },
            { x: 290, y: 70 },
          ],
        },
        {
          points: [
            { x: 290, y: 130 },
            { x: 290, y: 140 },
          ],
        },
        {
          points: [
            { x: 290, y: 200 },
            { x: 290, y: 208 },
          ],
        },
        {
          points: [
            { x: 290, y: 268 },
            { x: 290, y: 278 },
          ],
        },
        {
          points: [
            { x: 290, y: 200 },
            { x: 886, y: 208 },
          ],
        },
        {
          points: [
            { x: 290, y: 200 },
            { x: 290, y: 348 },
          ],
        },
        {
          points: [
            { x: 290, y: 408 },
            { x: 290, y: 418 },
          ],
        },
      ])
    }),
  )

  it(
    'stacks True above False with the same card width in stacked arrangement',
    safelyRun(() => {
      const tree = treeOf([leaf('a'), rule('r', [leaf('t1'), leaf('t2')], [leaf('f')]), leaf('b')])
      const result = layoutFlow({
        tree,
        metrics: METRICS,
        width: 360,
        arrangement: 'stacked',
      })
      expect(result.size).toEqual({ width: 340, height: 546 })
      expect(result.boxes.map((box) => [box.x, box.y, box.width, box.height])).toEqual([
        [0, 0, 340, 60],
        [0, 70, 340, 60],
        [0, 140, 340, 60],
        [0, 208, 340, 60],
        [0, 278, 340, 60],
        [0, 346, 340, 60],
        [0, 416, 340, 60],
        [0, 486, 340, 60],
      ])
      expect(
        result.lanes.map((box) => [laneKey(box.lane), box.x, box.y, box.width, box.height]),
      ).toEqual([
        ['root', 0, 70, 340, 406],
        ['branch|r|true', 0, 208, 340, 130],
        ['branch|r|false', 0, 346, 340, 60],
      ])
      expect(result.edges).toEqual([
        {
          points: [
            { x: 170, y: 60 },
            { x: 170, y: 70 },
          ],
        },
        {
          points: [
            { x: 170, y: 130 },
            { x: 170, y: 140 },
          ],
        },
        {
          points: [
            { x: 170, y: 200 },
            { x: 170, y: 208 },
          ],
        },
        {
          points: [
            { x: 170, y: 268 },
            { x: 170, y: 278 },
          ],
        },
        {
          points: [
            { x: 170, y: 200 },
            { x: 170, y: 346 },
          ],
        },
        {
          points: [
            { x: 170, y: 200 },
            { x: 170, y: 416 },
          ],
        },
        {
          points: [
            { x: 170, y: 476 },
            { x: 170, y: 486 },
          ],
        },
      ])
    }),
  )

  it(
    'lays out empty flows, empty rule arms and read-only non-rule children',
    safelyRun(() => {
      const empty = layoutFlow({
        tree: treeOf([]),
        metrics: METRICS,
        width: 600,
        arrangement: 'lanes',
      })
      expect(empty.size).toEqual({ width: 580, height: 130 })
      expect(empty.boxes).toEqual([
        { ref: { kind: 'start' }, x: 0, y: 0, width: 580, height: 60 },
        { ref: { kind: 'end' }, x: 0, y: 70, width: 580, height: 60 },
      ])
      expect(empty.lanes).toEqual([{ lane: { kind: 'root' }, x: 0, y: 70, width: 580, height: 0 }])
      expect(empty.edges).toEqual([
        {
          points: [
            { x: 290, y: 60 },
            { x: 290, y: 70 },
          ],
        },
      ])

      const emptyRuleLanes = layoutFlow({
        tree: treeOf([rule('r', [], [])]),
        metrics: METRICS,
        width: 600,
        arrangement: 'lanes',
      })
      expect(emptyRuleLanes.size).toEqual({ width: 1176, height: 208 })
      expect(emptyRuleLanes.lanes.map((box) => [laneKey(box.lane), box.width, box.height])).toEqual(
        [
          ['root', 1176, 68],
          ['branch|r|true', 580, 0],
          ['branch|r|false', 580, 0],
        ],
      )

      const emptyRuleStacked = layoutFlow({
        tree: treeOf([rule('r', [], [])]),
        metrics: METRICS,
        width: 360,
        arrangement: 'stacked',
      })
      expect(emptyRuleStacked.size).toEqual({ width: 340, height: 216 })

      const nonRuleTrue = layoutFlow({
        tree: treeOf([rule('p', [leaf('c')], [], false)]),
        metrics: METRICS,
        width: 600,
        arrangement: 'lanes',
      })
      expect(nonRuleTrue.size.width).toBe(1176)
      expect(stepBox(nonRuleTrue, key('c'))).toEqual({
        ref: { kind: 'step', key: key('c') },
        x: 0,
        y: 138,
        width: 580,
        height: 60,
      })

      const nonRuleFalse = layoutFlow({
        tree: treeOf([rule('p', [], [leaf('c')], false)]),
        metrics: METRICS,
        width: 600,
        arrangement: 'lanes',
      })
      expect(stepBox(nonRuleFalse, key('c'))).toEqual({
        ref: { kind: 'step', key: key('c') },
        x: 596,
        y: 138,
        width: 580,
        height: 60,
      })
    }),
  )

  it(
    'transforms points between world and client coordinates and back at every zoom',
    safelyRun(() => {
      const point = { x: 100, y: 50 }
      const high = worldToClient(point, {
        origin: { x: 10, y: 20 },
        scroll: { x: 5, y: 7 },
        zoom: 1.15,
      })
      expect(high.x).toBeCloseTo(120, 10)
      expect(high.y).toBeCloseTo(70.5, 10)
      expect(
        worldToClient(point, { origin: { x: 0, y: 0 }, scroll: { x: 0, y: 0 }, zoom: 1 }),
      ).toEqual({ x: 100, y: 50 })
      const low = worldToClient(point, {
        origin: { x: 30, y: 40 },
        scroll: { x: 5, y: 9 },
        zoom: 0.85,
      })
      expect(low.x).toBeCloseTo(110, 10)
      expect(low.y).toBeCloseTo(73.5, 10)
      for (const zoom of ZOOMS) {
        const frame = { origin: { x: 12, y: 7 }, scroll: { x: 3, y: 5 }, zoom }
        const client = worldToClient(point, frame)
        expect(client.x).toBeCloseTo(12 + 100 * zoom - 3, 10)
        expect(client.y).toBeCloseTo(7 + 50 * zoom - 5, 10)
        const back = clientToWorld(client, frame)
        expect(back.x).toBeCloseTo(point.x, 10)
        expect(back.y).toBeCloseTo(point.y, 10)
      }
    }),
  )

  it(
    'returns no landings for a missing key and counts rows visited once',
    safelyRun(() => {
      const tree = treeOf([leaf('a')])
      const result = flowLandings({
        tree,
        key: key('missing'),
        candidates: [],
        metrics: METRICS,
        width: 600,
        arrangement: 'lanes',
      })
      expect(result.positions.size).toBe(0)
      expect(result.visits).toBe(1)
    }),
  )

  it(
    'counts every row visited once while removing a moved step in either branch',
    safelyRun(() => {
      const tree = treeOf([leaf('a'), rule('r', [leaf('t1'), leaf('t2')], [leaf('f')]), leaf('b')])
      for (const width of [600, 360]) {
        const arrangement = arrangementForWidth(width)
        const trueKey = key('t2')
        const trueLandings = flowLandings({
          tree,
          key: trueKey,
          candidates: declareMoves(tree, trueKey),
          metrics: METRICS,
          width,
          arrangement,
        })
        expect(trueLandings.positions.size).toBe(declareMoves(tree, trueKey).length)
        expect(trueLandings.visits).toBe(9)
        const falseKey = key('f')
        const falseLandings = flowLandings({
          tree,
          key: falseKey,
          candidates: declareMoves(tree, falseKey),
          metrics: METRICS,
          width,
          arrangement,
        })
        expect(falseLandings.positions.size).toBe(declareMoves(tree, falseKey).length)
        expect(falseLandings.visits).toBe(10)
      }
    }),
  )

  it(
    'layout property: generated trees and canvas fixtures keep cards apart in lanes with landings and invertible transforms',
    safelyRun(() => {
      const checkTree = (tree: FlowTree, width: number, stepKey: StepKey): void => {
        const arrangement = arrangementForWidth(width)
        const result = layoutFlow({ tree, metrics: METRICS, width, arrangement })
        assertLayoutInvariants(tree, result)
        const candidates = declareMoves(tree, stepKey)
        expect(candidates.length).toBeGreaterThan(0)
        const landings = flowLandings({
          tree,
          key: stepKey,
          candidates,
          metrics: METRICS,
          width,
          arrangement,
        })
        expect(landings.positions.size).toBe(candidates.length)
        for (const candidate of candidates) {
          const point = landings.positions.get(candidate.id)
          expect(point).toBeDefined()
          if (point !== undefined) {
            expect(Number.isFinite(point.x)).toBe(true)
            expect(Number.isFinite(point.y)).toBe(true)
            for (const zoom of ZOOMS) {
              const frame = { origin: { x: 9, y: 4 }, scroll: { x: 2, y: 6 }, zoom }
              const back = clientToWorld(worldToClient(point, frame), frame)
              expect(back.x).toBeCloseTo(point.x, 10)
              expect(back.y).toBeCloseTo(point.y, 10)
            }
          }
        }
      }
      fc.assert(
        fc.property(
          fc.integer({ min: 0, max: 50_000 }),
          fc.integer({ min: 0, max: 50_000 }),
          (structureSeed, pickSeed) => {
            const snapshot = generateSnapshot(structureSeed)
            const tree = treeForSnapshot(snapshot)
            const keys = flowTreeStepKeys(tree)
            expect(keys.length).toBeGreaterThan(0)
            const stepKey = keys[pickSeed % keys.length] as StepKey
            checkTree(tree, 360, stepKey)
            checkTree(tree, 600, stepKey)
          },
        ),
        { numRuns: 30, seed: 20261216 },
      )
      for (const fixtureName of CANVAS_FIXTURE_NAMES) {
        const fixture = loadCanvasFixture(fixtureName)
        const snapshot = { orchestrationSteps: fixture.metaData.orchestrationSteps }
        const tree = treeForSnapshot(snapshot)
        const keys = flowTreeStepKeys(tree)
        expect(keys.length).toBe(fixture.expectedSteps)
        for (const width of [360, 600]) {
          const arrangement = arrangementForWidth(width)
          const result = layoutFlow({ tree, metrics: METRICS, width, arrangement })
          assertLayoutInvariants(tree, result)
          for (const stepKey of keys) {
            const candidates = declareMoves(tree, stepKey)
            const landings = flowLandings({
              tree,
              key: stepKey,
              candidates,
              metrics: METRICS,
              width,
              arrangement,
            })
            expect(landings.positions.size).toBe(candidates.length)
          }
        }
      }
    }),
  )

  it(
    'landing property: one-pass landings equal full layouts for 2,000 generated drags at 85%, 100% and 115% zoom',
    safelyRun(() => {
      let drags = 0
      fc.assert(
        fc.property(
          fc.integer({ min: 0, max: 100_000 }),
          fc.integer({ min: 0, max: 100_000 }),
          (structureSeed, pickSeed) => {
            const snapshot = generateSnapshot(structureSeed)
            const tree = treeForSnapshot(snapshot)
            const keys = flowTreeStepKeys(tree)
            expect(keys.length).toBeGreaterThan(0)
            const stepKey = keys[pickSeed % keys.length] as StepKey
            const candidates = declareMoves(tree, stepKey)
            expect(candidates.length).toBeGreaterThan(0)
            for (const width of [600, 360]) {
              const arrangement = arrangementForWidth(width)
              const landings = flowLandings({
                tree,
                key: stepKey,
                candidates,
                metrics: METRICS,
                width,
                arrangement,
              })
              expect(landings.positions.size).toBe(candidates.length)
              for (const candidate of candidates) {
                const movedState = candidate.state()
                const full = layoutFlow({
                  tree: movedState,
                  metrics: METRICS,
                  width,
                  arrangement,
                })
                const movedBox = stepBox(full, stepKey)
                expect(movedBox).toBeDefined()
                const landing = landings.positions.get(candidate.id)
                expect(landing).toBeDefined()
                if (movedBox !== undefined && landing !== undefined) {
                  for (const zoom of ZOOMS) {
                    const frame = { origin: { x: 12, y: 7 }, scroll: { x: 3, y: 5 }, zoom }
                    expect(worldToClient(landing, frame)).toEqual(
                      worldToClient({ x: movedBox.x, y: movedBox.y }, frame),
                    )
                    const back = clientToWorld(worldToClient(landing, frame), frame)
                    expect(back.x).toBeCloseTo(landing.x, 10)
                    expect(back.y).toBeCloseTo(landing.y, 10)
                  }
                }
              }
            }
            drags += 1
          },
        ),
        { numRuns: 2000, seed: 20261216 },
      )
      expect(drags).toBe(2000)
    }),
  )

  it(
    'linear work: steps-200 one-pass landings visit each node a bounded number of times',
    safelyRun(() => {
      const fixture = loadCanvasFixture('steps-200')
      const snapshot = { orchestrationSteps: fixture.metaData.orchestrationSteps }
      const tree = treeForSnapshot(snapshot)
      const keys = flowTreeStepKeys(tree)
      expect(keys.length).toBe(200)
      const dragKey = keys[0] as StepKey
      const candidates = declareMoves(tree, dragKey)
      expect(candidates.length).toBeGreaterThan(200)
      const result = flowLandings({
        tree,
        key: dragKey,
        candidates,
        metrics: METRICS,
        width: 600,
        arrangement: 'lanes',
      })
      expect(result.positions.size).toBe(candidates.length)
      expect(result.visits).toBe(keys.length)
      expect(result.visits).toBeLessThanOrEqual(keys.length * 2)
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
