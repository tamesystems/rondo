import {
  flowTreeNodeOrder,
  type FlowTree,
  type FlowTreeMoveCandidate,
  type FlowTreeRow,
  type Lane,
  type NodeRef,
} from './flow-tree.ts'
import type { StepKey } from './step-index.ts'
// Pure Tier-0 flow canvas layout and landing-position kernel for Orchestrator Studio.
// Boxes, lanes, edges, landing positions and zoom transforms are derived from the FlowTree and
// card metrics only; this module never imports UI, DOM or geometry code.
export type Arrangement = 'lanes' | 'stacked'
export interface Point {
  readonly x: number
  readonly y: number
}
export interface Size {
  readonly width: number
  readonly height: number
}
export interface CardMetrics {
  readonly cardHeight: number
  readonly rowGap: number
  readonly laneGap: number
  readonly branchGap: number
  readonly horizontalPadding: number
  readonly laneLabelHeight: number
}
export interface NodeBox {
  readonly ref: NodeRef
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}
export interface LaneBox {
  readonly lane: Lane
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}
export interface LaneLabelBox {
  readonly lane: Lane
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}
export interface Polyline {
  readonly points: readonly Point[]
}
export interface LayoutInput {
  readonly tree: FlowTree
  readonly metrics: CardMetrics
  readonly cardWidth: number
  readonly arrangement: Arrangement
}
export interface FlowCardWidthInput {
  readonly tree: FlowTree
  readonly metrics: CardMetrics
  readonly width: number
  readonly arrangement: Arrangement
}
export interface FlowDragCardWidthInput extends FlowCardWidthInput {
  readonly candidates: readonly FlowTreeMoveCandidate[]
}
export interface LayoutResult {
  readonly size: Size
  readonly boxes: readonly NodeBox[]
  readonly lanes: readonly LaneBox[]
  readonly labels: readonly LaneLabelBox[]
  readonly edges: readonly Polyline[]
  readonly order: readonly NodeRef[]
}
export interface FlowLandingInput extends LayoutInput {
  readonly key: StepKey
  readonly candidates: readonly FlowTreeMoveCandidate[]
}
export interface FlowLandingResult {
  readonly positions: ReadonlyMap<string, Point>
  readonly visits: number
}
export interface ViewportFrame {
  readonly origin: Point
  readonly scroll: Point
  readonly zoom: number
}
const MIN_CARD_WIDTH = 220
const MAX_CARD_WIDTH = 580
const STACKED_BREAKPOINT = 480
interface GeometryContext {
  readonly arrangement: Arrangement
  readonly cardWidth: number
  readonly cardHeight: number
  readonly rowGap: number
  readonly ruleGap: number
  readonly laneGap: number
  readonly branchGap: number
  readonly laneLabelHeight: number
}
interface WalkSink {
  readonly box?: (box: NodeBox) => void
  readonly lane?: (box: LaneBox) => void
  readonly label?: (box: LaneLabelBox) => void
  readonly slot?: (lane: Lane, before: StepKey | null, point: Point) => void
  readonly edge?: (edge: Polyline) => void
}
interface ExitPort {
  readonly point: Point
  readonly leaveY: number | undefined
  readonly bypassX: number | undefined
}
interface RowWalk {
  readonly width: number
  readonly height: number
  readonly visits: number
  readonly exits: readonly ExitPort[]
}
interface RemovedRows {
  readonly rows: readonly FlowTreeRow[]
  readonly lane: Lane | undefined
  readonly before: StepKey | null
  readonly visits: number
}
function hasBranchLanes(row: FlowTreeRow): boolean {
  return row.isRule || row.trueBranch.state === 'list' || row.falseBranch.state === 'list'
}
function rowColumns(row: FlowTreeRow): number {
  if (!hasBranchLanes(row)) {
    return 1
  }
  return laneColumns(row.trueBranch.rows) + laneColumns(row.falseBranch.rows)
}
function laneColumns(rows: readonly FlowTreeRow[]): number {
  let columns = rows.length === 0 ? 1 : 0
  for (const row of rows) {
    columns = Math.max(columns, rowColumns(row))
  }
  return columns
}
function columnsForTree(tree: FlowTree, arrangement: Arrangement): number {
  return arrangement === 'lanes' ? laneColumns(tree.rows) : 1
}
function cardWidthForColumns(columns: number, width: number, metrics: CardMetrics): number {
  const available = width - metrics.horizontalPadding * 2
  const fit = (available - (columns - 1) * metrics.laneGap) / columns
  return Math.min(MAX_CARD_WIDTH, Math.max(MIN_CARD_WIDTH, fit))
}
/** Picks the card width 220-580 px so the widest side-by-side lane row fits the stage. */
export function flowCardWidth(input: FlowCardWidthInput): number {
  const columns = columnsForTree(input.tree, input.arrangement)
  return cardWidthForColumns(columns, input.width, input.metrics)
}
/** Picks one drag card width 220-580 px that fits the widest candidate in the drag. */
export function flowDragCardWidth(input: FlowDragCardWidthInput): number {
  if (input.arrangement === 'stacked') {
    return cardWidthForColumns(1, input.width, input.metrics)
  }
  let columns = laneColumns(input.tree.rows)
  for (const candidate of input.candidates) {
    columns = Math.max(columns, laneColumns(candidate.state().rows))
  }
  return cardWidthForColumns(columns, input.width, input.metrics)
}
function geometryOf(input: LayoutInput): GeometryContext {
  return {
    arrangement: input.arrangement,
    cardWidth: input.cardWidth,
    cardHeight: input.metrics.cardHeight,
    rowGap: input.metrics.rowGap,
    // A Rule block ends with its branch lanes, so its landing points need a gap wider
    // than twice the 6 px drag stickiness before the next row in the same lane.
    ruleGap: Math.max(input.metrics.rowGap, input.metrics.laneGap),
    laneGap: input.metrics.laneGap,
    branchGap: input.metrics.branchGap,
    laneLabelHeight: input.metrics.laneLabelHeight,
  }
}
function branchLane(parent: StepKey, arm: 'true' | 'false'): Lane {
  return { kind: 'branch', parent, arm }
}
function startAnchor(ctx: GeometryContext): Point {
  return { x: ctx.cardWidth / 2, y: ctx.cardHeight }
}
function routeEdge(from: ExitPort, to: Point, enterY: number): Polyline {
  if (from.bypassX !== undefined && from.leaveY !== undefined) {
    return {
      points: [
        from.point,
        { x: from.point.x, y: from.leaveY },
        { x: from.bypassX, y: from.leaveY },
        { x: from.bypassX, y: enterY },
        { x: to.x, y: enterY },
        to,
      ],
    }
  }
  if (from.point.x === to.x) {
    return { points: [from.point, to] }
  }
  const busY = from.leaveY === undefined ? enterY : from.leaveY
  return {
    points: [from.point, { x: from.point.x, y: busY }, { x: to.x, y: busY }, to],
  }
}
function walkBranch(
  rows: readonly FlowTreeRow[],
  lane: Lane,
  left: number,
  top: number,
  ctx: GeometryContext,
  sink: WalkSink,
  incoming: readonly ExitPort[],
  enterY: number,
): RowWalk {
  const content = walkRows(rows, lane, left, top + ctx.laneLabelHeight, ctx, sink, incoming, enterY)
  const width = Math.max(ctx.cardWidth, content.width)
  const height = ctx.laneLabelHeight + content.height
  sink.lane?.({ lane, x: left, y: top, width, height })
  sink.label?.({ lane, x: left, y: top, width, height: ctx.laneLabelHeight })
  return { width, height, visits: content.visits, exits: rows.length !== 0 ? content.exits : [] }
}
function walkRow(
  row: FlowTreeRow,
  left: number,
  top: number,
  ctx: GeometryContext,
  sink: WalkSink,
): RowWalk {
  const card: NodeBox = {
    ref: { kind: 'step', key: row.key },
    x: left,
    y: top,
    width: ctx.cardWidth,
    height: ctx.cardHeight,
  }
  sink.box?.(card)
  const bottom: Point = { x: left + ctx.cardWidth / 2, y: top + ctx.cardHeight }
  const plainExit: ExitPort = { point: bottom, leaveY: undefined, bypassX: undefined }
  if (!hasBranchLanes(row)) {
    return { width: ctx.cardWidth, height: ctx.cardHeight, visits: 1, exits: [plainExit] }
  }
  const splitY = bottom.y + ctx.branchGap / 2
  const branchTop = top + ctx.cardHeight + ctx.branchGap
  const trueBranch = walkBranch(
    row.trueBranch.rows,
    branchLane(row.key, 'true'),
    left,
    branchTop,
    ctx,
    sink,
    [{ point: bottom, leaveY: splitY, bypassX: undefined }],
    splitY,
  )
  if (ctx.arrangement === 'lanes') {
    const falseLeft = left + trueBranch.width + ctx.laneGap
    const falseBranch = walkBranch(
      row.falseBranch.rows,
      branchLane(row.key, 'false'),
      falseLeft,
      branchTop,
      ctx,
      sink,
      [{ point: bottom, leaveY: splitY, bypassX: undefined }],
      splitY,
    )
    const exits = [...trueBranch.exits, ...falseBranch.exits]
    return {
      width: Math.max(ctx.cardWidth, trueBranch.width + ctx.laneGap + falseBranch.width),
      height: ctx.cardHeight + ctx.branchGap + Math.max(trueBranch.height, falseBranch.height),
      visits: 1 + trueBranch.visits + falseBranch.visits,
      exits: exits.length !== 0 ? exits : [plainExit],
    }
  }
  const falseTop = branchTop + trueBranch.height + ctx.branchGap
  const falseBranch = walkBranch(
    row.falseBranch.rows,
    branchLane(row.key, 'false'),
    left,
    falseTop,
    ctx,
    sink,
    [{ point: bottom, leaveY: splitY, bypassX: left + ctx.cardWidth + 6 }],
    falseTop - ctx.branchGap / 2,
  )
  const trueExits =
    falseBranch.exits.length !== 0
      ? trueBranch.exits.map((exit) => ({
          point: exit.point,
          leaveY: exit.point.y + ctx.branchGap / 2,
          bypassX: left - 6,
        }))
      : trueBranch.exits
  const exits = [...trueExits, ...falseBranch.exits]
  return {
    width: Math.max(ctx.cardWidth, Math.max(trueBranch.width, falseBranch.width)),
    height: ctx.cardHeight + ctx.branchGap + trueBranch.height + ctx.branchGap + falseBranch.height,
    visits: 1 + trueBranch.visits + falseBranch.visits,
    exits: exits.length !== 0 ? exits : [plainExit],
  }
}
function walkRows(
  rows: readonly FlowTreeRow[],
  lane: Lane,
  left: number,
  top: number,
  ctx: GeometryContext,
  sink: WalkSink,
  incoming: readonly ExitPort[],
  firstEnterY: number,
): RowWalk {
  let cursor = top
  let width = 0
  let visits = 0
  let exits = incoming
  let enterY = firstEnterY
  for (const row of rows) {
    sink.slot?.(lane, row.key, { x: left, y: cursor })
    const cardTop = cursor
    const topCenter = { x: left + ctx.cardWidth / 2, y: cardTop }
    for (const from of exits) {
      sink.edge?.(routeEdge(from, topCenter, enterY))
    }
    const placed = walkRow(row, left, cardTop, ctx, sink)
    const gap = hasBranchLanes(row) ? ctx.ruleGap : ctx.rowGap
    cursor = cardTop + placed.height + gap
    width = Math.max(width, placed.width)
    visits = visits + placed.visits
    exits = placed.exits
    enterY = cursor - gap / 2
  }
  sink.slot?.(lane, null, { x: left, y: cursor })
  return { width, height: cursor - top, visits, exits }
}
function removeFromRows(rows: readonly FlowTreeRow[], wanted: StepKey, lane: Lane): RemovedRows {
  let visits = 0
  for (const [index, row] of rows.entries()) {
    visits = visits + 1
    if (row.key === wanted) {
      const next = rows[index + 1]
      const before = next === undefined ? null : next.key
      return {
        rows: [...rows.slice(0, index), ...rows.slice(index + 1)],
        lane,
        before,
        visits,
      }
    }
    const trueRemoved = removeFromRows(row.trueBranch.rows, wanted, branchLane(row.key, 'true'))
    visits = visits + trueRemoved.visits
    if (trueRemoved.lane !== undefined) {
      const nextRows = [...rows]
      nextRows[index] = {
        ...row,
        trueBranch: { ...row.trueBranch, rows: trueRemoved.rows },
      }
      return {
        rows: nextRows,
        lane: trueRemoved.lane,
        before: trueRemoved.before,
        visits,
      }
    }
    const falseRemoved = removeFromRows(row.falseBranch.rows, wanted, branchLane(row.key, 'false'))
    visits = visits + falseRemoved.visits
    if (falseRemoved.lane !== undefined) {
      const nextRows = [...rows]
      nextRows[index] = {
        ...row,
        falseBranch: { ...row.falseBranch, rows: falseRemoved.rows },
      }
      return {
        rows: nextRows,
        lane: falseRemoved.lane,
        before: falseRemoved.before,
        visits,
      }
    }
  }
  return { rows, lane: undefined, before: null, visits }
}
function slotSignature(lane: Lane, before: StepKey | null): string {
  const parent = lane.kind === 'root' ? null : lane.parent
  const arm = lane.kind === 'root' ? null : lane.arm
  return JSON.stringify([lane.kind, parent, arm, before])
}
/** Returns 'stacked' below 480 px of stage width and 'lanes' from 480 px upward. */
export function arrangementForWidth(width: number): Arrangement {
  return width < STACKED_BREAKPOINT ? 'stacked' : 'lanes'
}
/** Lays out Start, every keyed card and End plus branch lanes and connectors in world units. */
export function layoutFlow(input: LayoutInput): LayoutResult {
  const ctx = geometryOf(input)
  const boxes: NodeBox[] = []
  const branchLanes: LaneBox[] = []
  const labels: LaneLabelBox[] = []
  const edges: Polyline[] = []
  const startBox: NodeBox = {
    ref: { kind: 'start' },
    x: 0,
    y: 0,
    width: ctx.cardWidth,
    height: ctx.cardHeight,
  }
  boxes.push(startBox)
  const rowsTop = ctx.cardHeight + ctx.rowGap
  const sink: WalkSink = {
    box: (box) => boxes.push(box),
    lane: (box) => branchLanes.push(box),
    label: (box) => labels.push(box),
    edge: (edge) => edges.push(edge),
  }
  const startBottom = startAnchor(ctx)
  const startExit: ExitPort = { point: startBottom, leaveY: undefined, bypassX: undefined }
  const rootWalk = walkRows(
    input.tree.rows,
    { kind: 'root' },
    0,
    rowsTop,
    ctx,
    sink,
    [startExit],
    rowsTop,
  )
  const endTop = rowsTop + rootWalk.height
  const endBox: NodeBox = {
    ref: { kind: 'end' },
    x: 0,
    y: endTop,
    width: ctx.cardWidth,
    height: ctx.cardHeight,
  }
  boxes.push(endBox)
  const endTopCenter = { x: ctx.cardWidth / 2, y: endTop }
  for (const from of rootWalk.exits) {
    edges.push(routeEdge(from, endTopCenter, endTop - ctx.ruleGap / 2))
  }
  const width = Math.max(ctx.cardWidth, rootWalk.width)
  const rootLane: LaneBox = {
    lane: { kind: 'root' },
    x: 0,
    y: rowsTop,
    width,
    height: rootWalk.height,
  }
  return {
    size: { width, height: endTop + ctx.cardHeight },
    boxes,
    lanes: [rootLane, ...branchLanes],
    labels,
    edges,
    order: flowTreeNodeOrder(input.tree),
  }
}
/** Computes every declared candidate landing in one pass over the tree without the moved step. */
export function flowLandings(input: FlowLandingInput): FlowLandingResult {
  const removed = removeFromRows(input.tree.rows, input.key, { kind: 'root' })
  if (removed.lane === undefined) {
    return { positions: new Map<string, Point>(), visits: removed.visits }
  }
  const removedLane = removed.lane
  const baseTree: FlowTree = { ...input.tree, rows: removed.rows }
  const ctx = geometryOf(input)
  const slotPositions = new Map<string, Point>()
  const sink: WalkSink = {
    slot: (lane, before, point) => {
      slotPositions.set(slotSignature(lane, before), point)
    },
  }
  const startBottom = startAnchor(ctx)
  const startExit: ExitPort = { point: startBottom, leaveY: undefined, bypassX: undefined }
  const rowsTop = ctx.cardHeight + ctx.rowGap
  const walked = walkRows(
    baseTree.rows,
    { kind: 'root' },
    0,
    rowsTop,
    ctx,
    sink,
    [startExit],
    rowsTop,
  )
  const positions = new Map<string, Point>()
  for (const candidate of input.candidates) {
    const slot = candidate.move
    const lane = slot === null ? removedLane : slot.lane
    const before = slot === null ? removed.before : slot.before
    const point = slotPositions.get(slotSignature(lane, before))
    if (point !== undefined) {
      positions.set(candidate.id, point)
    }
  }
  return { positions, visits: removed.visits + walked.visits }
}
/** Projects a world point into client CSS pixels using the viewport origin, scroll and zoom once. */
export function worldToClient(point: Point, frame: ViewportFrame): Point {
  return {
    x: frame.origin.x + point.x * frame.zoom - frame.scroll.x,
    y: frame.origin.y + point.y * frame.zoom - frame.scroll.y,
  }
}
/** Converts a client CSS point back into world units using the viewport origin, scroll and zoom. */
export function clientToWorld(point: Point, frame: ViewportFrame): Point {
  return {
    x: (point.x - frame.origin.x + frame.scroll.x) / frame.zoom,
    y: (point.y - frame.origin.y + frame.scroll.y) / frame.zoom,
  }
}
