import type { CanvasSelection } from './canvas-command.ts'
import type { CanvasInteractionState } from './flow-canvas-types.ts'
import {
  clientToWorld,
  worldToClient,
  type LayoutResult,
  type NodeBox,
  type Point,
  type ViewportFrame,
} from './flow-layout.ts'

export const ZOOM_MIN = 40
export const ZOOM_MAX = 150
const ZOOM_STEP = 15
/** The stage pads 10px on each side of the flow. */
const STAGE_PADDING = 20

type Box = Pick<NodeBox, 'x' | 'y' | 'width' | 'height'>

export const clampZoom = (percent: number): number =>
  Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(percent)))

/** The next level on the 15% grid around 100%, so a fitted or wheeled zoom steps back onto it. */
export function stepZoom(zoom: number, direction: 1 | -1): number {
  const grid = (zoom - 100) / ZOOM_STEP
  const next = direction === 1 ? Math.floor(grid) + 1 : Math.ceil(grid) - 1
  return clampZoom(100 + next * ZOOM_STEP)
}

const centerOf = (box: Box): Point => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 })

const scrollsVertically = (el: Element): boolean =>
  el === document.scrollingElement || /auto|scroll/.test(getComputedStyle(el).overflowY)

/** The part of the window the stage can fill: below its toolbar, inside the pane that scrolls it. */
function visibleStage(stage: HTMLElement): Box {
  const { left, top, width } = stage.getBoundingClientRect()
  let [from, to] = [Math.max(0, top), window.innerHeight]
  for (let el = stage.parentElement; el !== null; el = el.parentElement) {
    if (el !== document.scrollingElement && scrollsVertically(el)) {
      const pane = el.getBoundingClientRect()
      from = Math.max(from, pane.top)
      to = Math.min(to, pane.bottom)
    }
  }
  return { x: left, y: from, width, height: to - from }
}

/** Where the world is drawn right now; undefined before it has a size. */
function worldFrame(ui: CanvasInteractionState): ViewportFrame | undefined {
  const world = ui.stageHostEl?.querySelector<HTMLElement>('[data-flow-stage-world]')
  const rect = world?.getBoundingClientRect()
  if (!world || !rect || rect.width === 0 || world.offsetWidth === 0) {
    return undefined
  }
  const origin = { x: rect.left, y: rect.top }
  return { origin, scroll: { x: 0, y: 0 }, zoom: rect.width / world.offsetWidth }
}

/** Zooms around `client`, which keeps showing the same point; by default the top centre of the flow. */
export function zoomTo(ui: CanvasInteractionState, next: number, client?: Point): void {
  const frame = worldFrame(ui)
  if (frame !== undefined && ui.stageScrollEl !== undefined) {
    const at = client ?? { x: centerOf(visibleStage(ui.stageScrollEl)).x, y: frame.origin.y }
    ui.zoomAnchor = { client: at, world: clientToWorld(at, frame) }
  }
  ui.zoom = clampZoom(next)
  ui.announcement = `Zoom ${ui.zoom}%`
}

/** Fits the flow to the stage width without enlarging it past 100%. */
export function zoomToFit(ui: CanvasInteractionState, layout: LayoutResult): void {
  const room = (ui.stageWidth ?? 0) - STAGE_PADDING
  zoomTo(ui, Math.min(100, Math.floor((room / layout.size.width) * 100)))
}

/** The selected node, with both branches when it is a rule. */
function selectionBox(layout: LayoutResult, selection: CanvasSelection): Box | undefined {
  const key = selection.kind === 'step' ? selection.key : undefined
  const parts: readonly Box[] = [
    ...layout.boxes.filter(({ ref }) =>
      ref.kind === 'step' ? ref.key === key : ref.kind === selection.kind,
    ),
    ...layout.lanes.filter(({ lane }) => lane.kind === 'branch' && lane.parent === key),
  ]
  if (parts.length === 0) {
    return undefined
  }
  const x = Math.min(...parts.map((part) => part.x))
  const y = Math.min(...parts.map((part) => part.y))
  const right = Math.max(...parts.map((part) => part.x + part.width))
  const bottom = Math.max(...parts.map((part) => part.y + part.height))
  return { x, y, width: right - x, height: bottom - y }
}

/** Fits the selected node to the visible stage and centres it there. */
export function zoomToSelection(
  ui: CanvasInteractionState,
  layout: LayoutResult,
  selection: CanvasSelection,
): void {
  const box = selectionBox(layout, selection)
  if (box === undefined || ui.stageScrollEl === undefined) {
    return
  }
  const view = visibleStage(ui.stageScrollEl)
  const [across, down] = [view.width - STAGE_PADDING, view.height - STAGE_PADDING]
  zoomTo(ui, Math.floor(Math.min(across / box.width, down / box.height) * 100))
  ui.zoomAnchor = { client: centerOf(view), world: centerOf(box) }
}

/** Alt and the wheel zoom around the pointer. Ctrl and Cmd with the wheel stay the browser's zoom. */
export function zoomOnWheel(
  ui: CanvasInteractionState,
  event: WheelEvent,
  onRender: () => void,
): void {
  if (!event.altKey || event.ctrlKey || event.metaKey || event.deltaY === 0) {
    return
  }
  event.preventDefault()
  const pixels = event.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? event.deltaY : event.deltaY * 16
  const change = Math.max(1, Math.round(Math.abs(pixels) / 10))
  zoomTo(ui, ui.zoom - Math.sign(pixels) * change, { x: event.clientX, y: event.clientY })
  onRender()
}

/** Once the new zoom is drawn, scrolls the stage sideways and its pane up or down back to the anchor. */
export function settleZoomAnchor(ui: CanvasInteractionState): void {
  const { zoomAnchor: anchor, stageScrollEl: stage } = ui
  ui.zoomAnchor = undefined
  const frame = anchor && worldFrame(ui)
  if (anchor === undefined || stage === undefined || frame === undefined) {
    return
  }
  const drawn = worldToClient(anchor.world, frame)
  stage.scrollLeft += drawn.x - anchor.client.x
  let rest = drawn.y - anchor.client.y
  for (let el = stage.parentElement; el !== null && Math.abs(rest) >= 1; el = el.parentElement) {
    if (scrollsVertically(el)) {
      const before = el.scrollTop
      el.scrollTop += rest
      rest -= el.scrollTop - before
    }
  }
}
