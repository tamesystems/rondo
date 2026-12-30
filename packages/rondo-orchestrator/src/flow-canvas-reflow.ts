import { assert } from '@tamesystems/rondo-host'
import {
  color,
  createRetargetableTween,
  createStackingSampler,
  type RetargetableTween,
  type Sampler,
} from '@tamesystems/rondo-ui'

import type { CanvasCommand, WorkbenchAsyncTicket } from './canvas-command.ts'
import {
  flowLandings,
  type Arrangement,
  type CardMetrics,
  type LayoutResult,
  type NodeBox,
  type Point,
} from './flow-layout.ts'
import type { FlowTreeRow, Slot } from './flow-tree.ts'
import type { StepKey } from './step-index.ts'
import {
  flowTreeStructureKey,
  laneLabelKey,
  stageRefKey,
  stageSpacerSize,
  type CanvasInteractionState,
  type FlowTree,
} from './flow-canvas-types.ts'

export type FlowSceneBox = Pick<NodeBox, 'x' | 'y' | 'width' | 'height'>

export interface FlowSceneEdge {
  readonly from: string
  readonly to: string
  readonly points: readonly Point[]
}

export interface FlowScene {
  readonly boxes: ReadonlyMap<string, FlowSceneBox>
  readonly labelTexts: ReadonlyMap<string, string>
  readonly edges: readonly FlowSceneEdge[]
  readonly order: readonly string[]
  readonly size: { readonly width: number; readonly height: number }
  readonly signature: string
}

interface StageElements {
  readonly spacer: HTMLElement
  readonly world: HTMLElement
  readonly list: HTMLElement
  readonly svg: SVGSVGElement
  readonly polylines: SVGPolylineElement[]
  readonly detached: SVGPolylineElement[]
  readonly elements: ReadonlyMap<string, HTMLElement>
}

function branchLabelTextsOfTree(tree: FlowTree): ReadonlyMap<string, string> {
  const texts = new Map<string, string>()
  const visit = (rows: readonly FlowTreeRow[]): void => {
    for (const row of rows) {
      if (row.isRule || row.trueBranch.state === 'list' || row.falseBranch.state === 'list') {
        texts.set(`lane:${row.key}:true`, `True (${row.trueBranch.rows.length})`)
        texts.set(`lane:${row.key}:false`, `False (${row.falseBranch.rows.length})`)
      }
      visit(row.trueBranch.rows)
      visit(row.falseBranch.rows)
    }
  }
  visit(tree.rows)
  return texts
}

export function flowSceneOfLayout(layout: LayoutResult, tree: FlowTree): FlowScene {
  const boxes = new Map<string, FlowSceneBox>()
  const labelTexts = branchLabelTextsOfTree(tree)
  const bottoms = new Map<string, string>()
  const tops = new Map<string, string>()
  for (const box of layout.boxes) {
    const key = stageRefKey(box.ref)
    boxes.set(key, { x: box.x, y: box.y, width: box.width, height: box.height })
    bottoms.set(`${box.x + box.width / 2}|${box.y + box.height}`, key)
    tops.set(`${box.x + box.width / 2}|${box.y}`, key)
  }
  for (const label of layout.labels) {
    boxes.set(laneLabelKey(label.lane), {
      x: label.x,
      y: label.y,
      width: label.width,
      height: label.height,
    })
  }
  const edges = layout.edges.map((edge) => {
    const start = edge.points[0]
    const end = edge.points[edge.points.length - 1]
    assert(start !== undefined && end !== undefined, 'Flow layout edge must have endpoints')
    const from = bottoms.get(`${start.x}|${start.y}`)
    const to = tops.get(`${end.x}|${end.y}`)
    assert(from !== undefined && to !== undefined, 'Flow layout edge must attach to boxes')
    return { from, to, points: edge.points }
  })
  const order = layout.order.map(stageRefKey)
  const size = { width: layout.size.width, height: layout.size.height }
  const boxesSignature = [...boxes]
    .map(([key, box]) => `${key}:${box.x},${box.y},${box.width},${box.height}`)
    .join(';')
  const labelsSignature = [...labelTexts].map(([key, text]) => `${key}=${text}`).join(';')
  const edgesSignature = edges
    .map((edge) => `${edge.from}>${edge.to}:${edge.points.map((p) => `${p.x},${p.y}`).join(' ')}`)
    .join(';')
  const signature = `${boxesSignature}|${labelsSignature}|${edgesSignature}|${order.join(';')}|${size.width},${size.height}`
  return { boxes, labelTexts, edges, order, size, signature }
}

function interpolateFlowScene(
  from: FlowScene,
  to: FlowScene,
  progress: number,
  movingKey: string,
): FlowScene {
  const boxes = new Map<string, FlowSceneBox>()
  for (const [key, toBox] of to.boxes) {
    const fromBox = from.boxes.get(key)
    if (fromBox === undefined || key === movingKey) {
      boxes.set(key, toBox)
      continue
    }
    boxes.set(key, {
      x: fromBox.x + (toBox.x - fromBox.x) * progress,
      y: fromBox.y + (toBox.y - fromBox.y) * progress,
      width: fromBox.width + (toBox.width - fromBox.width) * progress,
      height: fromBox.height + (toBox.height - fromBox.height) * progress,
    })
  }
  return {
    boxes,
    labelTexts: to.labelTexts,
    edges: to.edges,
    order: to.order,
    size: to.size,
    signature: '',
  }
}

function findStageElements(hostEl: HTMLElement): StageElements {
  const world = hostEl.querySelector<HTMLElement>('[data-flow-stage-world="true"]')
  assert(world !== null, 'Flow stage world must be rendered before reflow')
  const spacer = hostEl.parentElement
  assert(spacer !== null, 'Flow stage spacer must hold the stage host')
  const list = world.querySelector<HTMLElement>('[data-flow-stage-list="true"]')
  assert(list !== null, 'Flow stage list must be rendered before reflow')
  const svg = world.querySelector<SVGSVGElement>('[data-flow-connectors="true"]')
  assert(svg !== null, 'Flow connector SVG must be rendered before reflow')
  const elements = new Map<string, HTMLElement>()
  for (const element of list.querySelectorAll<HTMLElement>('[data-step-key]')) {
    const key = element.getAttribute('data-step-key')
    if (key !== null) {
      elements.set(key, element)
    }
  }
  for (const element of list.querySelectorAll<HTMLElement>('[data-node]')) {
    const key = element.getAttribute('data-node')
    if (key !== null) {
      elements.set(key, element)
    }
  }
  for (const element of world.querySelectorAll<HTMLElement>('[data-lane-key]')) {
    const key = element.getAttribute('data-lane-key')
    if (key !== null) {
      elements.set(key, element)
    }
  }
  return {
    spacer,
    world,
    list,
    svg,
    polylines: [...svg.querySelectorAll<SVGPolylineElement>('polyline')],
    detached: [],
    elements,
  }
}

function sceneEdgePoints(
  edge: FlowSceneEdge,
  fromBox: FlowSceneBox,
  toBox: FlowSceneBox,
): readonly Point[] {
  const start: Point = { x: fromBox.x + fromBox.width / 2, y: fromBox.y + fromBox.height }
  const end: Point = { x: toBox.x + toBox.width / 2, y: toBox.y }
  const [p0, p1, p2, p3, , p5] = edge.points
  if (edge.points.length === 4 && p0 && p1 && p3) {
    const busY = p1.y - p0.y <= 12 ? start.y + (p1.y - p0.y) : end.y + (p1.y - p3.y)
    return [start, { x: start.x, y: busY }, { x: end.x, y: busY }, end]
  }
  if (edge.points.length === 6 && p0 && p1 && p2 && p3 && p5) {
    const leaveY = start.y + (p1.y - p0.y)
    const enterY = end.y + (p3.y - p5.y)
    return [
      start,
      { x: start.x, y: leaveY },
      { x: p2.x, y: leaveY },
      { x: p2.x, y: enterY },
      { x: end.x, y: enterY },
      end,
    ]
  }
  return [start, end]
}

function syncStagePolylines(stage: StageElements, count: number): void {
  const stroke = stage.polylines[0]?.getAttribute('stroke') ?? color.borderStrong
  while (stage.polylines.length < count) {
    const next =
      stage.detached.pop() ?? document.createElementNS('http://www.w3.org/2000/svg', 'polyline')
    next.setAttribute('fill', 'none')
    next.setAttribute('stroke', stroke)
    next.setAttribute('stroke-width', '1.5')
    next.setAttribute('vector-effect', 'non-scaling-stroke')
    stage.svg.appendChild(next)
    stage.polylines.push(next)
  }
  while (stage.polylines.length > count) {
    const removed = stage.polylines.pop()
    if (removed !== undefined) {
      removed.remove()
      stage.detached.push(removed)
    }
  }
}

function syncBranchLabelTexts(stage: StageElements, labelTexts: ReadonlyMap<string, string>): void {
  for (const [key, text] of labelTexts) {
    const pill = stage.elements.get(key)?.querySelector<HTMLElement>('[data-branch-pill="true"]')
    const textNode = pill?.firstChild
    if (textNode && textNode.nodeType === 3 && textNode.nodeValue !== text) {
      textNode.nodeValue = text
    }
    if (text.endsWith('(0)')) {
      pill?.setAttribute('data-lane-empty', 'true')
    } else {
      pill?.removeAttribute('data-lane-empty')
    }
  }
}

const LANE_LABEL_CLEARANCE = 6

/**
 * Lifts a lane label the floating drag card covers to just above the card, so neither hides the other.
 * What counts is the pill, not the lane-wide box it sits in. An empty lane's pill and drop hint stay
 * where they are, under the Rule card: lifted, they would cross its bottom border.
 */
function liftLaneLabels(world: HTMLElement, done: AbortSignal): void {
  const card = done.aborted
    ? undefined
    : document.querySelector('[data-drag-floating="true"]')?.getBoundingClientRect()
  for (const label of world.querySelectorAll<HTMLElement>('[data-lane-label]')) {
    label.style.translate = ''
    const pill = label.querySelector<HTMLElement>('[data-branch-pill]:not([data-lane-empty])')
    if (card === undefined || pill === null) {
      continue
    }
    const box = pill.getBoundingClientRect()
    const floor = card.top - LANE_LABEL_CLEARANCE
    if (
      floor < box.bottom &&
      card.bottom > box.top &&
      card.left < box.right &&
      card.right > box.left
    ) {
      const scale = box.height / pill.offsetHeight
      label.style.translate = `0 ${(floor - box.bottom) / scale}px`
    }
  }
}

export function formatPoints(points: readonly Point[]): string {
  return points.map((point) => `${point.x},${point.y}`).join(' ')
}

function applyFlowScene(stage: StageElements, scene: FlowScene, orderKey: { value: string }): void {
  const nextOrderKey = scene.order.join('\u001f')
  if (orderKey.value !== nextOrderKey) {
    orderKey.value = nextOrderKey
    // Only cards out of place move: detaching a pressed card makes the browser drop its click.
    for (const [index, key] of scene.order.entries()) {
      const element = stage.elements.get(key)
      assert(element !== undefined, `Flow stage element must exist for ${key}`)
      if (stage.list.children[index] !== element) {
        stage.list.insertBefore(element, stage.list.children[index] ?? null)
      }
    }
  }
  for (const [key, box] of scene.boxes) {
    const element = stage.elements.get(key)
    assert(element !== undefined, `Flow stage element must exist for ${key}`)
    element.style.left = `${box.x}px`
    element.style.top = `${box.y}px`
    element.style.width = `${box.width}px`
    element.style.height = `${box.height}px`
  }
  syncBranchLabelTexts(stage, scene.labelTexts)
  stage.world.style.width = `${scene.size.width}px`
  stage.world.style.height = `${scene.size.height}px`
  const spacer = stageSpacerSize(scene.size, scene.boxes.get('start')?.height)
  for (const [name, value] of Object.entries(spacer)) {
    stage.spacer.style.setProperty(name, value)
  }
  stage.svg.setAttribute('width', String(scene.size.width))
  stage.svg.setAttribute('height', String(scene.size.height))
  stage.svg.setAttribute('viewBox', `0 0 ${scene.size.width} ${scene.size.height}`)
  syncStagePolylines(stage, scene.edges.length)
  for (const [index, edge] of scene.edges.entries()) {
    const fromBox = scene.boxes.get(edge.from)
    const toBox = scene.boxes.get(edge.to)
    const polyline = stage.polylines[index]
    assert(fromBox !== undefined && toBox !== undefined, 'Flow edge endpoint box must exist')
    assert(polyline !== undefined, `Flow connector polyline ${index} must exist`)
    polyline.setAttribute('data-edge-from', edge.from)
    polyline.setAttribute('data-edge-to', edge.to)
    polyline.setAttribute('points', formatPoints(sceneEdgePoints(edge, fromBox, toBox)))
  }
}

export function createFlowReflow() {
  interface FlowReflowSession {
    readonly docKey: string
    readonly treeKey: string
    readonly stage: StageElements
    readonly baseScene: FlowScene
    readonly originScene: FlowScene
    readonly tween: RetargetableTween<FlowScene>
    readonly draggingEl: HTMLElement
    /** Ends the lane label lift when the drag stops. */
    readonly lift: AbortController
    readonly orderKey: { value: string }
    readonly lastScene: () => FlowScene
    showing: boolean
    restoring: boolean
  }
  let session: FlowReflowSession | undefined
  let dirty = false
  const clearDraggingMark = (current: FlowReflowSession | undefined): void => {
    current?.draggingEl.removeAttribute('data-dragging')
    current?.stage.world.removeAttribute('data-flow-dragging')
    if (current !== undefined) {
      current.showing = false
      current.lift.abort()
      liftLaneLabels(current.stage.world, current.lift.signal)
    }
  }
  const finishWith = (pick: (current: FlowReflowSession) => FlowScene): void => {
    if (session === undefined) {
      return
    }
    clearDraggingMark(session)
    session.tween.snap(pick(session))
    session = undefined
  }
  return {
    isActive: () => session !== undefined,
    matchesIdentity: (docKey: string, treeKey: string) =>
      session !== undefined && session.docKey === docKey && session.treeKey === treeKey,
    begin(
      hostEl: HTMLElement,
      originLayout: LayoutResult,
      baseLayout: LayoutResult,
      movingKey: string,
      tree: FlowTree,
      docKey: string,
    ) {
      session?.tween.cancel()
      clearDraggingMark(session)
      dirty = true
      const stage = findStageElements(hostEl)
      const draggingEl = stage.elements.get(movingKey)
      assert(draggingEl !== undefined, `Flow stage element must exist for ${movingKey}`)
      const originScene = flowSceneOfLayout(originLayout, tree)
      const baseScene = flowSceneOfLayout(baseLayout, tree)
      const orderKey = { value: baseScene.order.join('\u001f') }
      let lastScene = baseScene
      const tween = createRetargetableTween<FlowScene>({
        initial: baseScene,
        same: (left, right) => left.signature === right.signature,
        interpolate: (from, to, progress) => interpolateFlowScene(from, to, progress, movingKey),
        apply: (scene, done) => {
          lastScene = scene
          applyFlowScene(stage, scene, orderKey)
          if (done && session?.restoring === true) {
            session = undefined
            dirty = false
          }
        },
      })
      tween.snap(baseScene)
      session = {
        docKey,
        treeKey: flowTreeStructureKey(tree),
        stage,
        baseScene,
        originScene,
        tween,
        draggingEl,
        lift: new AbortController(),
        orderKey,
        lastScene: () => lastScene,
        showing: false,
        restoring: false,
      }
    },
    /** Called once the drag listens for the pointer, so each move is seen after the drag has moved its card. */
    followDrag() {
      if (session !== undefined) {
        const { stage, lift } = session
        const follow = (): void => liftLaneLabels(stage.world, lift.signal)
        window.addEventListener('pointermove', follow, { signal: lift.signal })
      }
    },
    show(layout: LayoutResult, tree: FlowTree) {
      if (session === undefined) {
        return
      }
      session.restoring = false
      session.showing = true
      session.draggingEl.setAttribute('data-dragging', 'true')
      session.stage.world.setAttribute('data-flow-dragging', 'true')
      session.tween.retarget(flowSceneOfLayout(layout, tree))
    },
    reapply() {
      if (session === undefined) {
        return
      }
      session.orderKey.value = ''
      applyFlowScene(session.stage, session.lastScene(), session.orderKey)
      if (session.showing) {
        session.draggingEl.setAttribute('data-dragging', 'true')
        session.stage.world.setAttribute('data-flow-dragging', 'true')
      }
    },
    restoreBase() {
      if (session === undefined) {
        return
      }
      clearDraggingMark(session)
      session.restoring = true
      session.tween.retarget(session.originScene)
    },
    snapOrigin: () => finishWith((current) => current.originScene),
    commitBase: () => finishWith((current) => current.baseScene),
    settle(hostEl: HTMLElement, layout: LayoutResult, tree: FlowTree) {
      if (dirty && session === undefined && hostEl.isConnected) {
        dirty = false
        applyFlowScene(findStageElements(hostEl), flowSceneOfLayout(layout, tree), { value: '' })
      }
    },
    abort() {
      if (session === undefined) {
        return
      }
      clearDraggingMark(session)
      session.tween.cancel()
      session = undefined
    },
  }
}

export type FlowReflowController = ReturnType<typeof createFlowReflow>

export interface FlowDragSamplerOptions {
  readonly hostEl: HTMLElement
  readonly dragKey: string
  readonly zoom: number | (() => number) | undefined
  readonly tree: FlowTree
  readonly key: StepKey
  readonly metrics: CardMetrics
  readonly cardWidth: number
  readonly arrangement: Arrangement
  readonly onPrepare?: (() => void) | undefined
}

/** Flow drag sampler: one layout pass gives every landing; no candidate is rendered. */
export function createFlowDragSampler(options: FlowDragSamplerOptions): Sampler<Slot, FlowTree> {
  return createStackingSampler<Slot, FlowTree>({
    hostEl: options.hostEl,
    dragKey: options.dragKey,
    zoom: options.zoom,
    prepare: ({ candidates, grab }) => {
      options.onPrepare?.()
      const result = flowLandings({
        tree: options.tree,
        key: options.key,
        candidates,
        metrics: options.metrics,
        cardWidth: options.cardWidth,
        arrangement: options.arrangement,
      })
      const landings = new Map<string, Point>()
      for (const [id, point] of result.positions) {
        landings.set(id, { x: point.x + grab.x, y: point.y + grab.y })
      }
      return landings
    },
  })
}

export function resolveDragHostEl(hostEl: HTMLElement): HTMLElement {
  const worldEl = hostEl.querySelector<HTMLElement>('[data-flow-stage-world="true"]')
  const rect = worldEl?.getBoundingClientRect()
  return worldEl && rect && rect.width > 0 && rect.height > 0 ? worldEl : hostEl
}

export const reportStaleMove = (
  previewed: boolean,
  dispatch: (command: CanvasCommand) => void,
  ticket: WorkbenchAsyncTicket,
  key: StepKey,
): void => {
  if (previewed) {
    dispatch({
      ticket,
      action: { kind: 'move', key, to: { lane: { kind: 'root' }, before: null } },
    })
  }
}

export function endStepDrag(
  ui: CanvasInteractionState,
  reflow: FlowReflowController,
  onRender: () => void,
  mode: 'cancel' | 'end',
): void {
  if (mode === 'cancel') {
    ui.dragSession = undefined
    reflow.restoreBase()
  } else if (ui.dragSession !== undefined) {
    ui.dragSession = undefined
    reflow.snapOrigin()
  }
  if (ui.focusDirtyDuringDrag) {
    ui.focusDirtyDuringDrag = false
    onRender()
  }
}

export function syncDragSessionForRender(
  ui: CanvasInteractionState,
  docKey: string,
  treeKey: string,
  reflow: FlowReflowController,
  queueTask: (fn: () => void) => void,
): void {
  if (
    ui.dragSession !== undefined &&
    (ui.dragSession.docKey !== docKey || ui.dragSession.treeKey !== treeKey)
  ) {
    const session = ui.dragSession
    ui.dragSession = undefined
    ui.focusDirtyDuringDrag = false
    reflow.abort()
    session.dispose()
    if (session.docKey === docKey) {
      queueTask(session.reportStale)
    }
    return
  }
  if (reflow.isActive() && !reflow.matchesIdentity(docKey, treeKey)) {
    reflow.abort()
    return
  }
  if (ui.dragSession !== undefined || reflow.isActive()) {
    queueTask(() => reflow.reapply())
  }
}
