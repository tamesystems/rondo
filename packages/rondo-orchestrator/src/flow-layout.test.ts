import * as fc from 'fast-check'
import { describe, expect, it } from 'vite-plus/test'

import {
  arrangementForWidth,
  clientToWorld,
  flowCardWidth,
  flowDragCardWidth,
  flowLandings,
  layoutFlow,
  worldToClient,
  type Arrangement,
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
  laneLabelHeight: 16,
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

function cardWidthFor(
  tree: FlowTree,
  width: number,
  arrangement: Arrangement = arrangementForWidth(width),
): number {
  return flowCardWidth({ tree, metrics: METRICS, width, arrangement })
}

function layoutFor(
  tree: FlowTree,
  width: number,
  arrangement: Arrangement = arrangementForWidth(width),
): LayoutResult {
  return layoutFlow({
    tree,
    metrics: METRICS,
    cardWidth: cardWidthFor(tree, width, arrangement),
    arrangement,
  })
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

function overlaps(
  left: Pick<NodeBox, 'x' | 'y' | 'width' | 'height'>,
  right: Pick<NodeBox, 'x' | 'y' | 'width' | 'height'>,
): boolean {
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
  const branchLanes = result.lanes.filter((laneBox) => laneBox.lane.kind === 'branch')
  expect(result.labels.map((label) => laneKey(label.lane))).toEqual(
    branchLanes.map((laneBox) => laneKey(laneBox.lane)),
  )
  for (const label of result.labels) {
    const laneBox = findLane(result, label.lane)
    expect(laneBox).toBeDefined()
    if (laneBox !== undefined) {
      expect(label.x).toBeGreaterThanOrEqual(laneBox.x)
      expect(label.x + label.width).toBeLessThanOrEqual(laneBox.x + laneBox.width)
      expect(label.y).toBeGreaterThanOrEqual(laneBox.y)
      expect(label.y + label.height).toBeLessThanOrEqual(laneBox.y + METRICS.laneLabelHeight)
    }
    expect(label.height).toBeGreaterThan(0)
    for (const box of result.boxes) {
      expect(overlaps(label, box)).toBe(false)
    }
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

function assertLaneFits(tree: FlowTree, width: number): LayoutResult {
  const arrangement: Arrangement = 'lanes'
  const available = width - METRICS.horizontalPadding * 2
  const cardWidth = cardWidthFor(tree, width, arrangement)
  expect(cardWidth).toBeGreaterThanOrEqual(220)
  expect(cardWidth).toBeLessThanOrEqual(580)
  const result = layoutFor(tree, width, arrangement)
  assertLayoutInvariants(tree, result)
  const atMinimum = layoutFlow({
    tree,
    metrics: METRICS,
    cardWidth: 220,
    arrangement,
  })
  if (atMinimum.size.width <= available) {
    expect(cardWidth).toBeGreaterThanOrEqual(220)
    expect(result.size.width, `width ${width}`).toBeLessThanOrEqual(available)
    for (const box of result.boxes) {
      expect(box.x, `width ${width} left`).toBeGreaterThanOrEqual(0)
      expect(box.x + box.width, `width ${width} right`).toBeLessThanOrEqual(available)
    }
    for (const label of result.labels) {
      expect(label.x, `width ${width} label left`).toBeGreaterThanOrEqual(0)
      expect(label.x + label.width, `width ${width} label right`).toBeLessThanOrEqual(available)
    }
  } else {
    expect(cardWidth, `width ${width} minimum card width`).toBe(220)
  }
  return result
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
        expect(cardWidthFor(single, stageWidth, 'lanes')).toBe(expected)
        const result = layoutFlow({
          tree: single,
          metrics: METRICS,
          cardWidth: expected,
          arrangement: 'lanes',
        })
        expect(stepBox(result, key('a'))?.width).toBe(expected)
      }
      const ruleTree = treeOf([rule('r', [leaf('t')], [leaf('f')])])
      const ruleWidths: readonly (readonly [number, number])[] = [
        [480, 222],
        [560, 262],
        [600, 282],
        [640, 302],
        [968, 466],
        [1000, 482],
        [1400, 580],
      ]
      for (const [stageWidth, expected] of ruleWidths) {
        expect(cardWidthFor(ruleTree, stageWidth, 'lanes')).toBeCloseTo(expected, 10)
      }
      expect(cardWidthFor(ruleTree, 360, 'stacked')).toBe(340)
      const nested = treeOf([rule('r', [rule('n', [leaf('a')], [leaf('b')])], [leaf('f')])])
      expect(cardWidthFor(nested, 480, 'lanes')).toBe(220)
      expect(cardWidthFor(nested, 1400, 'lanes')).toBeCloseTo((1380 - 32) / 3, 10)
      expect(cardWidthFor(treeOf([]), 250, 'lanes')).toBe(230)
      expect(cardWidthFor(treeOf([rule('empty', [], [])]), 480, 'lanes')).toBe(222)
      const explicit = layoutFlow({
        tree: ruleTree,
        metrics: METRICS,
        cardWidth: 250,
        arrangement: 'lanes',
      })
      for (const box of explicit.boxes) {
        expect(box.width).toBe(250)
      }
    }),
  )

  it(
    'lays out start, nested rule branches, siblings and end exactly in lanes',
    safelyRun(() => {
      const tree = treeOf([leaf('a'), rule('r', [leaf('t1'), leaf('t2')], [leaf('f')]), leaf('b')])
      const result = layoutFor(tree, 600, 'lanes')
      expect(result.size).toEqual({ width: 580, height: 494 })
      expect(result.boxes).toEqual([
        { ref: { kind: 'start' }, x: 0, y: 0, width: 282, height: 60 },
        { ref: { kind: 'step', key: key('a') }, x: 0, y: 70, width: 282, height: 60 },
        { ref: { kind: 'step', key: key('r') }, x: 0, y: 140, width: 282, height: 60 },
        { ref: { kind: 'step', key: key('t1') }, x: 0, y: 224, width: 282, height: 60 },
        { ref: { kind: 'step', key: key('t2') }, x: 0, y: 294, width: 282, height: 60 },
        { ref: { kind: 'step', key: key('f') }, x: 298, y: 224, width: 282, height: 60 },
        { ref: { kind: 'step', key: key('b') }, x: 0, y: 364, width: 282, height: 60 },
        { ref: { kind: 'end' }, x: 0, y: 434, width: 282, height: 60 },
      ])
      expect(result.lanes).toEqual([
        { lane: { kind: 'root' }, x: 0, y: 70, width: 580, height: 354 },
        {
          lane: { kind: 'branch', parent: key('r'), arm: 'true' },
          x: 0,
          y: 208,
          width: 282,
          height: 146,
        },
        {
          lane: { kind: 'branch', parent: key('r'), arm: 'false' },
          x: 298,
          y: 208,
          width: 282,
          height: 76,
        },
      ])
      expect(result.labels).toEqual([
        {
          lane: { kind: 'branch', parent: key('r'), arm: 'true' },
          x: 0,
          y: 208,
          width: 282,
          height: 16,
        },
        {
          lane: { kind: 'branch', parent: key('r'), arm: 'false' },
          x: 298,
          y: 208,
          width: 282,
          height: 16,
        },
      ])
      expect(result.edges).toEqual([
        {
          points: [
            { x: 141, y: 60 },
            { x: 141, y: 70 },
          ],
        },
        {
          points: [
            { x: 141, y: 130 },
            { x: 141, y: 140 },
          ],
        },
        {
          points: [
            { x: 141, y: 200 },
            { x: 141, y: 224 },
          ],
        },
        {
          points: [
            { x: 141, y: 284 },
            { x: 141, y: 294 },
          ],
        },
        {
          points: [
            { x: 141, y: 200 },
            { x: 439, y: 224 },
          ],
        },
        {
          points: [
            { x: 141, y: 200 },
            { x: 141, y: 364 },
          ],
        },
        {
          points: [
            { x: 141, y: 424 },
            { x: 141, y: 434 },
          ],
        },
      ])
    }),
  )

  it(
    'stacks True above False with the same card width in stacked arrangement',
    safelyRun(() => {
      const tree = treeOf([leaf('a'), rule('r', [leaf('t1'), leaf('t2')], [leaf('f')]), leaf('b')])
      const result = layoutFor(tree, 360, 'stacked')
      expect(result.size).toEqual({ width: 340, height: 578 })
      expect(result.boxes.map((box) => [box.x, box.y, box.width, box.height])).toEqual([
        [0, 0, 340, 60],
        [0, 70, 340, 60],
        [0, 140, 340, 60],
        [0, 224, 340, 60],
        [0, 294, 340, 60],
        [0, 378, 340, 60],
        [0, 448, 340, 60],
        [0, 518, 340, 60],
      ])
      expect(
        result.lanes.map((box) => [laneKey(box.lane), box.x, box.y, box.width, box.height]),
      ).toEqual([
        ['root', 0, 70, 340, 438],
        ['branch|r|true', 0, 208, 340, 146],
        ['branch|r|false', 0, 362, 340, 76],
      ])
      expect(
        result.labels.map((box) => [laneKey(box.lane), box.x, box.y, box.width, box.height]),
      ).toEqual([
        ['branch|r|true', 0, 208, 340, 16],
        ['branch|r|false', 0, 362, 340, 16],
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
            { x: 170, y: 224 },
          ],
        },
        {
          points: [
            { x: 170, y: 284 },
            { x: 170, y: 294 },
          ],
        },
        {
          points: [
            { x: 170, y: 200 },
            { x: 170, y: 378 },
          ],
        },
        {
          points: [
            { x: 170, y: 200 },
            { x: 170, y: 448 },
          ],
        },
        {
          points: [
            { x: 170, y: 508 },
            { x: 170, y: 518 },
          ],
        },
      ])
    }),
  )

  it(
    'lays out empty flows, empty rule arms and read-only non-rule children',
    safelyRun(() => {
      const empty = layoutFor(treeOf([]), 600, 'lanes')
      expect(empty.size).toEqual({ width: 580, height: 130 })
      expect(empty.boxes).toEqual([
        { ref: { kind: 'start' }, x: 0, y: 0, width: 580, height: 60 },
        { ref: { kind: 'end' }, x: 0, y: 70, width: 580, height: 60 },
      ])
      expect(empty.lanes).toEqual([{ lane: { kind: 'root' }, x: 0, y: 70, width: 580, height: 0 }])
      expect(empty.labels).toEqual([])
      expect(empty.edges).toEqual([
        {
          points: [
            { x: 290, y: 60 },
            { x: 290, y: 70 },
          ],
        },
      ])

      const emptyRuleLanes = layoutFor(treeOf([rule('r', [], [])]), 600, 'lanes')
      expect(emptyRuleLanes.size).toEqual({ width: 580, height: 224 })
      expect(emptyRuleLanes.lanes.map((box) => [laneKey(box.lane), box.width, box.height])).toEqual(
        [
          ['root', 580, 84],
          ['branch|r|true', 282, 16],
          ['branch|r|false', 282, 16],
        ],
      )
      expect(emptyRuleLanes.labels.map((box) => [laneKey(box.lane), box.y, box.height])).toEqual([
        ['branch|r|true', 138, 16],
        ['branch|r|false', 138, 16],
      ])

      const emptyRuleStacked = layoutFor(treeOf([rule('r', [], [])]), 360, 'stacked')
      expect(emptyRuleStacked.size).toEqual({ width: 340, height: 248 })

      const nonRuleTrue = layoutFor(treeOf([rule('p', [leaf('c')], [], false)]), 600, 'lanes')
      expect(nonRuleTrue.size.width).toBe(580)
      expect(stepBox(nonRuleTrue, key('c'))).toEqual({
        ref: { kind: 'step', key: key('c') },
        x: 0,
        y: 154,
        width: 282,
        height: 60,
      })

      const nonRuleFalse = layoutFor(treeOf([rule('p', [], [leaf('c')], false)]), 600, 'lanes')
      expect(stepBox(nonRuleFalse, key('c'))).toEqual({
        ref: { kind: 'step', key: key('c') },
        x: 298,
        y: 154,
        width: 282,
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
        cardWidth: 580,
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
        const cardWidth = cardWidthFor(tree, width, arrangement)
        const trueKey = key('t2')
        const trueLandings = flowLandings({
          tree,
          key: trueKey,
          candidates: declareMoves(tree, trueKey),
          metrics: METRICS,
          cardWidth,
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
          cardWidth,
          arrangement,
        })
        expect(falseLandings.positions.size).toBe(declareMoves(tree, falseKey).length)
        expect(falseLandings.visits).toBe(10)
      }
    }),
  )

  it(
    'picks one drag card width that covers the widest candidate',
    safelyRun(() => {
      const tree = treeOf([
        rule('p', [leaf('pt')], [leaf('pf')]),
        rule('x', [leaf('xt')], [leaf('xf')]),
      ])
      const dragKey = key('x')
      const candidates = declareMoves(tree, dragKey)
      expect(cardWidthFor(tree, 1000, 'lanes')).toBeCloseTo(482, 10)
      expect(
        flowDragCardWidth({
          tree,
          candidates,
          metrics: METRICS,
          width: 1000,
          arrangement: 'lanes',
        }),
      ).toBeCloseTo((980 - 32) / 3, 10)
      expect(
        flowDragCardWidth({
          tree,
          candidates,
          metrics: METRICS,
          width: 600,
          arrangement: 'lanes',
        }),
      ).toBe(220)
      expect(
        flowDragCardWidth({
          tree,
          candidates,
          metrics: METRICS,
          width: 360,
          arrangement: 'stacked',
        }),
      ).toBe(340)
    }),
  )

  it(
    'fits lanes inside the stage width whenever 220 px cards fit side by side',
    safelyRun(() => {
      const tree = treeOf([rule('r', [leaf('t')], [leaf('f')])])
      for (const width of [480, 560, 640, 968, 1000, 1400]) {
        assertLaneFits(tree, width)
      }
      const nested = treeOf([rule('r', [rule('n', [leaf('a')], [leaf('b')])], [leaf('f')])])
      for (const width of [480, 600, 968, 1400]) {
        assertLaneFits(nested, width)
      }
    }),
  )

  it(
    'layout property: generated trees and canvas fixtures keep cards apart in lanes with landings and invertible transforms',
    safelyRun(() => {
      const checkTree = (tree: FlowTree, width: number, stepKey: StepKey): void => {
        const arrangement = arrangementForWidth(width)
        const cardWidth = cardWidthFor(tree, width, arrangement)
        const result = layoutFlow({ tree, metrics: METRICS, cardWidth, arrangement })
        assertLayoutInvariants(tree, result)
        const candidates = declareMoves(tree, stepKey)
        expect(candidates.length).toBeGreaterThan(0)
        const landings = flowLandings({
          tree,
          key: stepKey,
          candidates,
          metrics: METRICS,
          cardWidth,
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
            for (const width of [480, 560, 640, 968, 1000, 1200, 1400]) {
              assertLaneFits(tree, width)
            }
            assertLaneFits(tree, 480 + (pickSeed % 921))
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
        for (let width = 480; width <= 1400; width += 40) {
          assertLaneFits(tree, width)
        }
        for (const width of [360, 600]) {
          const arrangement = arrangementForWidth(width)
          const cardWidth = cardWidthFor(tree, width, arrangement)
          const result = layoutFlow({ tree, metrics: METRICS, cardWidth, arrangement })
          assertLayoutInvariants(tree, result)
          for (const stepKey of keys) {
            const candidates = declareMoves(tree, stepKey)
            const landings = flowLandings({
              tree,
              key: stepKey,
              candidates,
              metrics: METRICS,
              cardWidth,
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
              const available = width - METRICS.horizontalPadding * 2
              const cardWidth = flowDragCardWidth({
                tree,
                candidates,
                metrics: METRICS,
                width,
                arrangement,
              })
              expect(cardWidth).toBeGreaterThanOrEqual(220)
              expect(cardWidth).toBeLessThanOrEqual(580)
              const fitsAtMinimum = candidates.every(
                (candidate) =>
                  layoutFlow({
                    tree: candidate.state(),
                    metrics: METRICS,
                    cardWidth: 220,
                    arrangement,
                  }).size.width <= available,
              )
              if (arrangement === 'lanes' && !fitsAtMinimum) {
                expect(cardWidth).toBe(220)
              }
              const landings = flowLandings({
                tree,
                key: stepKey,
                candidates,
                metrics: METRICS,
                cardWidth,
                arrangement,
              })
              expect(landings.positions.size).toBe(candidates.length)
              for (const candidate of candidates) {
                const movedState = candidate.state()
                const full = layoutFlow({
                  tree: movedState,
                  metrics: METRICS,
                  cardWidth,
                  arrangement,
                })
                if (arrangement === 'lanes' && fitsAtMinimum) {
                  expect(full.size.width).toBeLessThanOrEqual(available)
                }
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
        cardWidth: cardWidthFor(tree, 600, 'lanes'),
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
