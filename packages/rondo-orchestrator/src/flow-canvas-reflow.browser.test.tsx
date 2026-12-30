import { createRoot, type Handle } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { installDragResourceLedger, type DragResourceLedger } from '@tamesystems/rondo-ui/testing'

import { FlowCanvas } from './FlowCanvas.tsx'
import {
  analyzeOrchestrationGraph,
  applyCanvasCommand,
  arrangementForWidth,
  buildFlowTree,
  declareMoves,
  flowCardWidth,
  flowDragCardWidth,
  flowLandings,
  layoutFlow,
  viewOrchestrationDraft,
  type CanvasCommand,
  type CardMetrics,
  type FlowTree,
  type FlowTreeMoveCandidate,
  type LayoutResult,
  type OrchestrationWorkbenchDoc,
  type Point,
  type StepKey,
} from './core.ts'
import type { CanvasStageRenderPhase } from './canvas-work.ts'
import {
  CANVAS_FIXTURE_NAMES,
  createCanvasWorkCounters,
  loadCanvasFixture,
} from './canvas-work.test-support.ts'
import {
  TEST_EDIT_CONTEXT,
  installRequestLedger,
  openTestOrchestration,
  stepKeyForStepId,
  testTicket,
} from './testing.ts'

const STAGE_WIDTH = 6000
const STAGE_HEIGHT = 20_000
const GRAB: Point = { x: 40, y: 20 }
const BASE_METRICS = {
  rowGap: 10,
  laneGap: 16,
  branchGap: 8,
  horizontalPadding: 10,
  laneLabelHeight: 16,
} as const

function pointerEvent(type: string, clientX: number, clientY: number, button = 0): PointerEvent {
  return new PointerEvent(type, {
    clientX,
    clientY,
    button,
    buttons: type === 'pointerup' ? 0 : 1,
    pointerId: 1,
    pointerType: 'mouse',
    isPrimary: true,
    bubbles: true,
    cancelable: true,
  })
}

function flushMicrotasks(): Promise<void> {
  return new Promise((done) => setTimeout(done, 25))
}

function nextRealFrames(count = 4): Promise<void> {
  return new Promise((resolve) => {
    let remaining = count
    const tick = () => {
      remaining -= 1
      if (remaining <= 0) {
        resolve()
      } else {
        requestAnimationFrame(tick)
      }
    }
    requestAnimationFrame(tick)
  })
}

function parsePx(value: string): number {
  const parsed = Number.parseFloat(value)
  if (!Number.isFinite(parsed)) {
    throw new Error(`Expected a pixel value, got "${value}"`)
  }
  return parsed
}

interface Box {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

function layoutBoxes(layout: LayoutResult): Map<string, Box> {
  const boxes = new Map<string, Box>()
  for (const box of layout.boxes) {
    const key = box.ref.kind === 'step' ? box.ref.key : box.ref.kind
    boxes.set(key, { x: box.x, y: box.y, width: box.width, height: box.height })
  }
  return boxes
}

function renderedBox(element: HTMLElement): Box {
  return {
    x: parsePx(element.style.left),
    y: parsePx(element.style.top),
    width: parsePx(element.style.width),
    height: parsePx(element.style.height),
  }
}

function renderedBoxes(container: HTMLElement): Map<string, Box> {
  const boxes = new Map<string, Box>()
  for (const element of container.querySelectorAll<HTMLElement>('[data-step-key], [data-node]')) {
    const key = element.getAttribute('data-step-key') ?? element.getAttribute('data-node')
    expect(key).not.toBeNull()
    if (key === null) {
      continue
    }
    boxes.set(key, {
      x: parsePx(element.style.left),
      y: parsePx(element.style.top),
      width: parsePx(element.style.width),
      height: parsePx(element.style.height),
    })
  }
  return boxes
}

function expectBoxClose(actual: Box, expected: Box, label: string): void {
  expect(actual.x, `${label} x`).toBeCloseTo(expected.x, 1)
  expect(actual.y, `${label} y`).toBeCloseTo(expected.y, 1)
  expect(actual.width, `${label} width`).toBeCloseTo(expected.width, 1)
  expect(actual.height, `${label} height`).toBeCloseTo(expected.height, 1)
}

function expectBoxesEqual(
  actual: ReadonlyMap<string, Box>,
  expected: ReadonlyMap<string, Box>,
  label: string,
): void {
  expect([...actual.keys()].sort(), `${label} keys`).toEqual([...expected.keys()].sort())
  for (const [key, expectedBox] of expected) {
    const actualBox = actual.get(key)
    expect(actualBox, `${label} ${key}`).toBeDefined()
    if (actualBox !== undefined) {
      expectBoxClose(actualBox, expectedBox, `${label} ${key}`)
    }
  }
}

function strictlyBetween(value: number, oldValue: number, newValue: number): boolean {
  const low = Math.min(oldValue, newValue)
  const high = Math.max(oldValue, newValue)
  return value > low + 1e-6 && value < high - 1e-6
}

function connectorPolylines(container: HTMLElement): readonly SVGPolylineElement[] {
  const world = container.querySelector('[data-flow-stage-world="true"]')
  expect(world).not.toBeNull()
  const svg = world?.querySelector('svg')
  expect(svg).not.toBeNull()
  return [...(svg?.querySelectorAll<SVGPolylineElement>('polyline') ?? [])]
}

function polylinePoints(polyline: SVGPolylineElement): readonly Point[] {
  const raw = polyline.getAttribute('points') ?? ''
  return raw
    .trim()
    .split(/\s+/)
    .filter((token) => token !== '')
    .map((token) => {
      const [xText, yText] = token.split(',')
      const x = Number.parseFloat(xText ?? '')
      const y = Number.parseFloat(yText ?? '')
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        throw new Error(`Invalid polyline point "${token}"`)
      }
      return { x, y }
    })
}

function expectConnectorsTouchBoxes(container: HTMLElement, label: string): void {
  const boxes = [...renderedBoxes(container).values()]
  const touchesBottom = (point: Point): boolean =>
    boxes.some(
      (box) =>
        Math.abs(point.x - (box.x + box.width / 2)) < 0.05 &&
        Math.abs(point.y - (box.y + box.height)) < 0.05,
    )
  const touchesTop = (point: Point): boolean =>
    boxes.some(
      (box) =>
        Math.abs(point.x - (box.x + box.width / 2)) < 0.05 && Math.abs(point.y - box.y) < 0.05,
    )
  for (const polyline of connectorPolylines(container)) {
    const points = polylinePoints(polyline)
    expect(points.length, `${label} polyline point count`).toBeGreaterThanOrEqual(2)
    const start = points[0]
    const end = points[points.length - 1]
    expect(start, `${label} start`).toBeDefined()
    expect(end, `${label} end`).toBeDefined()
    if (start !== undefined) {
      expect(touchesBottom(start), `${label} start touches a box: ${start.x},${start.y}`).toBe(true)
    }
    if (end !== undefined) {
      expect(touchesTop(end), `${label} end touches a box: ${end.x},${end.y}`).toBe(true)
    }
  }
}

function expectEdgesEqual(container: HTMLElement, layout: LayoutResult, label: string): void {
  const polylines = connectorPolylines(container)
  expect(polylines, `${label} polyline count`).toHaveLength(layout.edges.length)
  for (const [index, edge] of layout.edges.entries()) {
    const polyline = polylines[index]
    expect(polyline, `${label} polyline ${index}`).toBeDefined()
    if (polyline === undefined) {
      continue
    }
    const actual = polylinePoints(polyline)
    expect(actual, `${label} polyline ${index} points`).toHaveLength(edge.points.length)
    for (const [pointIndex, expectedPoint] of edge.points.entries()) {
      const actualPoint = actual[pointIndex]
      expect(actualPoint, `${label} polyline ${index} point ${pointIndex}`).toBeDefined()
      if (actualPoint !== undefined) {
        expect(actualPoint.x, `${label} polyline ${index} point ${pointIndex} x`).toBeCloseTo(
          expectedPoint.x,
          1,
        )
        expect(actualPoint.y, `${label} polyline ${index} point ${pointIndex} y`).toBeCloseTo(
          expectedPoint.y,
          1,
        )
      }
    }
  }
}

interface FakeClock {
  now(): number
  set(ms: number): void
  advance(ms: number): void
  flushFrame(): void
  pending(): number
  restore(): void
}

function installFakeClock(): FakeClock {
  let time = 1000
  const originalRaf = globalThis.requestAnimationFrame
  const originalCancel = globalThis.cancelAnimationFrame
  const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => time)
  let nextId = 1
  const frames = new Map<number, FrameRequestCallback>()
  globalThis.requestAnimationFrame = (callback) => {
    const id = nextId
    nextId += 1
    frames.set(id, callback)
    return id
  }
  globalThis.cancelAnimationFrame = (id) => {
    if (typeof id === 'number') {
      frames.delete(id)
    }
  }
  let restored = false
  return {
    now: () => time,
    set(ms) {
      time = ms
    },
    advance(ms) {
      time += ms
    },
    flushFrame() {
      const batch = [...frames.entries()]
      frames.clear()
      for (const [, callback] of batch) {
        callback(time)
      }
    },
    pending: () => frames.size,
    restore() {
      if (restored) {
        return
      }
      restored = true
      globalThis.requestAnimationFrame = originalRaf
      globalThis.cancelAnimationFrame = originalCancel
      nowSpy.mockRestore()
    },
  }
}

function finishFrames(clock: FakeClock, ledger: DragResourceLedger): void {
  for (let step = 0; step < 20 && ledger.pendingFrames > 0; step += 1) {
    clock.advance(50)
    clock.flushFrame()
  }
  expect(ledger.pendingFrames).toBe(0)
}

let savedMatchMedia: typeof window.matchMedia | undefined

function stubReducedMotion(matches: boolean): void {
  if (savedMatchMedia === undefined) {
    savedMatchMedia = window.matchMedia
  }
  const matchMedia = (query: string): MediaQueryList =>
    ({
      matches: matches && query.includes('prefers-reduced-motion'),
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }) as MediaQueryList
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: matchMedia,
  })
}

interface MountedFlow {
  readonly container: HTMLElement
  readonly commands: readonly CanvasCommand[]
  readonly opened: OrchestrationWorkbenchDoc
  readonly stageWidth: number
  readonly metrics: CardMetrics
  readonly worldOrigin: Point
  layoutForTree(tree: FlowTree): LayoutResult
  pointerDownOn(card: HTMLElement): PointerEvent
  currentOpened(): OrchestrationWorkbenchDoc
  replaceOpened(next: OrchestrationWorkbenchDoc): void
  flush(): void
  dispose(): void
}

const roots: ReturnType<typeof createRoot>[] = []
let activeClock: FakeClock | undefined
let activeLedger: DragResourceLedger | undefined

afterEach(() => {
  activeLedger?.restore()
  activeLedger = undefined
  activeClock?.restore()
  activeClock = undefined
  for (const root of roots.splice(0)) {
    root.dispose()
  }
  vi.restoreAllMocks()
  if (savedMatchMedia !== undefined) {
    window.matchMedia = savedMatchMedia
    savedMatchMedia = undefined
  }
  document.body.innerHTML = ''
  document.body.style.margin = ''
})

async function mountFlow(
  opened: OrchestrationWorkbenchDoc,
  options?: {
    readonly workObserver?: object | undefined
    readonly applyCommands?: boolean | undefined
    readonly stageWidth?: number | undefined
    readonly stageHeight?: number | undefined
  },
): Promise<MountedFlow> {
  document.body.style.margin = '0'
  const stageW = options?.stageWidth ?? STAGE_WIDTH
  const stageH = options?.stageHeight ?? STAGE_HEIGHT
  let current = opened
  const commands: CanvasCommand[] = []
  let refresh: (() => void) | undefined
  function Host(handle: Handle) {
    refresh = () => {
      void handle.update()
    }
    return () => {
      const draft = viewOrchestrationDraft(current)
      return (
        <FlowCanvas
          doc={draft}
          analysis={analyzeOrchestrationGraph(draft)}
          selection={{ kind: 'none' }}
          stepIndex={current.stepIndex}
          captureDocumentTicket={() => testTicket(current)}
          workObserver={options?.workObserver}
          dispatch={(command) => {
            commands.push(command)
            if (options?.applyCommands === true) {
              const result = applyCanvasCommand(current, command, TEST_EDIT_CONTEXT)
              if (result.kind === 'applied') {
                current = result.doc
                refresh?.()
              }
            }
          }}
        />
      )
    }
  }
  const container = document.createElement('div')
  Object.assign(container.style, {
    width: `${stageW}px`,
    height: `${stageH}px`,
    display: 'flex',
    flexDirection: 'column',
    boxSizing: 'border-box',
  })
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  root.render(<Host />)
  root.flush()
  await nextRealFrames(4)
  root.flush()
  await nextRealFrames(2)
  root.flush()

  const scrollEl = container.querySelector<HTMLElement>('[data-flow-stage-scroll="true"]')!
  const worldEl = container.querySelector<HTMLElement>('[data-flow-stage-world="true"]')!
  const sampleEl = container.querySelector<HTMLElement>('[data-flow-card-sample="true"]')
  const anyCard = container.querySelector<HTMLElement>('[data-step-key]')
  const measuredStageWidth = scrollEl.clientWidth || scrollEl.getBoundingClientRect().width
  const measuredCardHeight =
    (sampleEl ? sampleEl.getBoundingClientRect().height : 0) ||
    (anyCard ? Number.parseFloat(anyCard.style.height) : 56) ||
    56
  const metrics: CardMetrics = { ...BASE_METRICS, cardHeight: measuredCardHeight }
  const arrangement = arrangementForWidth(measuredStageWidth)
  const worldRect = worldEl.getBoundingClientRect()
  const worldOrigin: Point = { x: worldRect.left, y: worldRect.top }

  return {
    container,
    commands,
    opened,
    stageWidth: measuredStageWidth,
    metrics,
    worldOrigin,
    layoutForTree(tree: FlowTree): LayoutResult {
      const cardWidth = flowCardWidth({
        tree,
        metrics,
        width: measuredStageWidth,
        arrangement,
      })
      return layoutFlow({ tree, metrics, cardWidth, arrangement })
    },
    pointerDownOn(card: HTMLElement): PointerEvent {
      const rect = card.getBoundingClientRect()
      return pointerEvent('pointerdown', rect.left + GRAB.x, rect.top + GRAB.y)
    },
    currentOpened: () => current,
    replaceOpened(next) {
      current = next
      refresh?.()
    },
    flush() {
      root.flush()
    },
    dispose() {
      const index = roots.indexOf(root)
      if (index >= 0) {
        roots.splice(index, 1)
      }
      root.dispose()
      root.flush()
    },
  }
}

interface DriveTarget {
  readonly candidate: FlowTreeMoveCandidate
  readonly point: Point
}

function distance(left: Point, right: Point): number {
  return Math.hypot(left.x - right.x, left.y - right.y)
}

function driveTargets(flow: MountedFlow, tree: FlowTree, dragKey: StepKey): readonly DriveTarget[] {
  const arrangement = arrangementForWidth(flow.stageWidth)
  const candidates = declareMoves(tree, dragKey)
  const cardWidth = flowDragCardWidth({
    tree,
    candidates,
    metrics: flow.metrics,
    width: flow.stageWidth,
    arrangement,
  })
  const result = flowLandings({
    tree,
    key: dragKey,
    candidates,
    metrics: flow.metrics,
    cardWidth,
    arrangement,
  })
  const points = new Map<string, Point>()
  for (const candidate of candidates) {
    const landing = result.positions.get(candidate.id)
    if (landing !== undefined) {
      points.set(candidate.id, {
        x: flow.worldOrigin.x + landing.x + GRAB.x,
        y: flow.worldOrigin.y + landing.y + GRAB.y,
      })
    }
  }
  const targets: DriveTarget[] = []
  for (const candidate of candidates) {
    if (candidate.move === null) {
      continue
    }
    const point = points.get(candidate.id)
    if (point === undefined) {
      continue
    }
    let isolated = true
    for (const other of candidates) {
      if (other.id === candidate.id) {
        continue
      }
      const otherPoint = points.get(other.id)
      if (otherPoint !== undefined && distance(point, otherPoint) <= 20) {
        isolated = false
        break
      }
    }
    if (isolated) {
      targets.push({ candidate, point })
    }
  }
  return targets
}

function openDoc(name: string, steps: readonly Record<string, unknown>[]) {
  return openTestOrchestration(
    {
      name,
      shortName: name,
      description: `${name} description`,
      productCode: '41',
      orchestrationSteps: steps,
    },
    name,
  )
}

function crossBranchDoc(name = 'ORCH_Reflow'): OrchestrationWorkbenchDoc {
  return openDoc(name, [
    {
      id: 'rule-1',
      name: 'Rule One',
      type: 'Rule',
      trueActions: [{ id: 'step-t', name: 'Step T', type: 'Notification' }],
      falseActions: [{ id: 'step-f', name: 'Step F', type: 'Notification' }],
    },
  ])
}

function nestedRuleDoc(): OrchestrationWorkbenchDoc {
  return openDoc('ORCH_ReflowLanes', [
    {
      id: 'rule-outer',
      name: 'Outer Rule',
      type: 'Rule',
      trueActions: [
        {
          id: 'rule-inner',
          name: 'Inner Rule',
          type: 'Rule',
          trueActions: [{ id: 'inner-t', name: 'Inner T', type: 'Notification' }],
          falseActions: [{ id: 'inner-f', name: 'Inner F', type: 'Notification' }],
        },
      ],
      falseActions: [{ id: 'outer-f', name: 'Outer F', type: 'Notification' }],
    },
  ])
}

function crossBranchTargets(flow: MountedFlow): {
  readonly dragKey: StepKey
  readonly secondKey: StepKey
  readonly targets: readonly DriveTarget[]
  readonly falseTarget: DriveTarget
} {
  const opened = flow.opened
  const draft = viewOrchestrationDraft(opened)
  const tree = buildFlowTree(draft.rawSnapshot, opened.stepIndex)
  const dragKey = stepKeyForStepId(opened, 'step-t')
  const secondKey = stepKeyForStepId(opened, 'step-f')
  expect(dragKey).toBeDefined()
  expect(secondKey).toBeDefined()
  if (dragKey === undefined || secondKey === undefined) {
    throw new Error('Expected cross-branch step keys')
  }
  const targets = driveTargets(flow, tree, dragKey)
  const falseTarget = targets.find((target) => {
    const move = target.candidate.move
    return (
      move !== null &&
      move.lane.kind === 'branch' &&
      move.lane.arm === 'false' &&
      move.before === secondKey
    )
  })
  expect(falseTarget, 'expected a false-branch drive target').toBeDefined()
  if (falseTarget === undefined) {
    throw new Error('Expected a false-branch drive target')
  }
  return { dragKey, secondKey, targets, falseTarget }
}

function createReflowCounters() {
  const base = createCanvasWorkCounters()
  let cardRenders = 0
  let stageRenders = 0
  let layoutComputations = 0
  const workObserver = {
    ...base.observer,
    stageRendered(phase: CanvasStageRenderPhase, cardCount: number) {
      base.observer.stageRendered?.(phase, cardCount)
      stageRenders += 1
      cardRenders += cardCount
    },
    layoutComputed() {
      layoutComputations += 1
    },
  }
  return {
    workObserver,
    reset() {
      base.reset()
      cardRenders = 0
      stageRenders = 0
      layoutComputations = 0
    },
    snapshot() {
      return {
        ...base.snapshot(),
        cardRenders,
        stageRenders,
        layoutComputations,
      }
    },
  }
}

function samePosition(left: Box, right: Box): boolean {
  return Math.abs(left.x - right.x) < 1e-4 && Math.abs(left.y - right.y) < 1e-4
}

function betweenOnAxis(value: number, from: number, to: number): boolean {
  return Math.abs(from - to) < 1e-4 || strictlyBetween(value, from, to)
}

function expectMovedStrictlyBetween(
  fromBoxes: ReadonlyMap<string, Box>,
  midBoxes: ReadonlyMap<string, Box>,
  toBoxes: ReadonlyMap<string, Box>,
  skipKey: string,
  label: string,
): number {
  let moved = 0
  for (const [key, fromBox] of fromBoxes) {
    if (key === skipKey) {
      continue
    }
    const toBox = toBoxes.get(key)
    if (toBox === undefined || samePosition(fromBox, toBox)) {
      continue
    }
    moved += 1
    const midBox = midBoxes.get(key)
    expect(midBox, `${label} ${key}`).toBeDefined()
    if (midBox !== undefined) {
      expect(
        betweenOnAxis(midBox.x, fromBox.x, toBox.x),
        `${label} ${key} x strictly between old and new`,
      ).toBe(true)
      expect(
        betweenOnAxis(midBox.y, fromBox.y, toBox.y),
        `${label} ${key} y strictly between old and new`,
      ).toBe(true)
    }
  }
  return moved
}

function expectBoxesKept(
  skipKey: string,
  before: ReadonlyMap<string, Box>,
  after: ReadonlyMap<string, Box>,
  label: string,
): void {
  for (const [key, beforeBox] of before) {
    if (key === skipKey) {
      continue
    }
    const afterBox = after.get(key)
    expect(afterBox, `${label} ${key}`).toBeDefined()
    if (afterBox !== undefined) {
      expectBoxClose(afterBox, beforeBox, `${label} ${key}`)
    }
  }
}

const ENDINGS = [
  'commit',
  'origin release',
  'escape',
  'pointercancel',
  'outside release',
  'document change',
  'unmount',
] as const

type Ending = (typeof ENDINGS)[number]

function originPointFor(flow: MountedFlow): Point {
  const opened = flow.opened
  const draft = viewOrchestrationDraft(opened)
  const tree = buildFlowTree(draft.rawSnapshot, opened.stepIndex)
  const dragKey = stepKeyForStepId(opened, 'step-t')
  if (dragKey === undefined) {
    throw new Error('Expected drag key')
  }
  const arrangement = arrangementForWidth(flow.stageWidth)
  const candidates = declareMoves(tree, dragKey)
  const cardWidth = flowDragCardWidth({
    tree,
    candidates,
    metrics: flow.metrics,
    width: flow.stageWidth,
    arrangement,
  })
  const result = flowLandings({
    tree,
    key: dragKey,
    candidates,
    metrics: flow.metrics,
    cardWidth,
    arrangement,
  })
  const originCandidate = candidates.find((candidate) => candidate.move === null)
  const origin =
    originCandidate === undefined ? undefined : result.positions.get(originCandidate.id)
  if (origin === undefined) {
    throw new Error('Expected origin landing')
  }
  return { x: flow.worldOrigin.x + origin.x + GRAB.x, y: flow.worldOrigin.y + origin.y + GRAB.y }
}

async function performEnding(
  ending: Ending,
  flow: MountedFlow,
  falseTarget: DriveTarget,
): Promise<void> {
  switch (ending) {
    case 'commit':
      window.dispatchEvent(pointerEvent('pointerup', falseTarget.point.x, falseTarget.point.y))
      return
    case 'origin release': {
      const originTarget = originPointFor(flow)
      window.dispatchEvent(pointerEvent('pointermove', originTarget.x, originTarget.y))
      window.dispatchEvent(pointerEvent('pointerup', originTarget.x, originTarget.y))
      return
    }
    case 'escape':
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      return
    case 'pointercancel':
      window.dispatchEvent(pointerEvent('pointercancel', falseTarget.point.x, falseTarget.point.y))
      return
    case 'outside release':
      window.dispatchEvent(pointerEvent('pointermove', -20, -20))
      window.dispatchEvent(pointerEvent('pointerup', -20, -20))
      return
    case 'document change': {
      const nextOpened = openDoc('ORCH_ReflowB', [
        { id: 'step-x', name: 'Step X', type: 'Notification' },
        { id: 'step-y', name: 'Step Y', type: 'Notification' },
      ])
      flow.replaceOpened(nextOpened)
      await flushMicrotasks()
      return
    }
    case 'unmount':
      flow.dispose()
      await flushMicrotasks()
      return
  }
}

describe('R12 slice 11b Flow live reflow', () => {
  it('reflows every canvas fixture with zero card-content renders and one layout per shown-candidate change', async () => {
    for (const name of CANVAS_FIXTURE_NAMES) {
      const fixture = loadCanvasFixture(name)
      const opened = openTestOrchestration(
        {
          ...fixture.metaData,
          orchestrationSteps: fixture.metaData.orchestrationSteps as unknown as readonly Record<
            string,
            unknown
          >[],
        },
        fixture.metaData.name,
      )
      const counters = createReflowCounters()
      const flow = await mountFlow(opened, { workObserver: counters.workObserver })
      const dragKey = stepKeyForStepId(opened, fixture.dragStepId)
      expect(dragKey, `${name} drag key`).toBeDefined()
      if (dragKey === undefined) {
        flow.dispose()
        continue
      }
      const draft = viewOrchestrationDraft(opened)
      const tree = buildFlowTree(draft.rawSnapshot, opened.stepIndex)
      const targets = driveTargets(flow, tree, dragKey)
      expect(targets.length, `${name} has three isolated choices`).toBeGreaterThanOrEqual(3)
      const card = flow.container.querySelector<HTMLElement>(
        `[data-step-id="${fixture.dragStepId}"]`,
      )
      expect(card).not.toBeNull()
      if (card === null) {
        flow.dispose()
        continue
      }
      counters.reset()
      card.dispatchEvent(flow.pointerDownOn(card))
      for (const target of targets.slice(0, 3)) {
        window.dispatchEvent(pointerEvent('pointermove', target.point.x, target.point.y))
        await flushMicrotasks()
        flow.flush()
      }
      const dragCounts = counters.snapshot()
      expect(dragCounts.cardRenders, `${name} card content renders during drag`).toBe(0)
      expect(dragCounts.stageRenders, `${name} stage renders during drag`).toBe(0)
      expect(
        dragCounts.layoutComputations,
        `${name} layoutFlow calls for three shown-candidate changes`,
      ).toBe(3)
      window.dispatchEvent(
        pointerEvent('pointercancel', targets[2]?.point.x ?? 0, targets[2]?.point.y ?? 0),
      )
      await flushMicrotasks()
      flow.dispose()
    }
  }, 60_000)

  it('tweens sibling cards and draws connectors from tweened boxes to the layout boxes at the end', async () => {
    const opened = crossBranchDoc()
    const flow = await mountFlow(opened)
    const { dragKey, falseTarget } = crossBranchTargets(flow)
    const clock = installFakeClock()
    activeClock = clock
    const ledger = installDragResourceLedger()
    activeLedger = ledger
    const draft = viewOrchestrationDraft(opened)
    const baseTree = buildFlowTree(draft.rawSnapshot, opened.stepIndex)
    const baseLayout = flow.layoutForTree(baseTree)
    const oldBoxes = renderedBoxes(flow.container)
    expectBoxesEqual(oldBoxes, layoutBoxes(baseLayout), 'origin boxes')
    const card = flow.container.querySelector<HTMLElement>('[data-step-id="step-t"]')!
    expect(card).not.toBeNull()
    const t0 = clock.now()
    card.dispatchEvent(flow.pointerDownOn(card))
    window.dispatchEvent(pointerEvent('pointermove', falseTarget.point.x, falseTarget.point.y))
    flow.flush()
    clock.set(t0 + 90)
    clock.flushFrame()
    const targetLayout = flow.layoutForTree(falseTarget.candidate.state())
    const targetBoxes = layoutBoxes(targetLayout)
    const midpoint = renderedBoxes(flow.container)
    expect(
      expectMovedStrictlyBetween(oldBoxes, midpoint, targetBoxes, dragKey, 'midpoint'),
    ).toBeGreaterThan(0)
    expectConnectorsTouchBoxes(flow.container, 'midpoint')
    clock.set(t0 + 180)
    clock.flushFrame()
    expectBoxesEqual(renderedBoxes(flow.container), targetBoxes, 'end boxes')
    expectEdgesEqual(flow.container, targetLayout, 'end edges')
    expect(ledger.pendingFrames).toBe(0)
    flow.dispose()
  })

  it('retargets a mid-tween choice change from the current positions with one active tween', async () => {
    const opened = crossBranchDoc()
    const flow = await mountFlow(opened)
    const { dragKey, falseTarget, targets } = crossBranchTargets(flow)
    const secondTarget = targets.find((target) => target.candidate.id !== falseTarget.candidate.id)
    expect(secondTarget).toBeDefined()
    if (secondTarget === undefined) {
      return
    }
    const clock = installFakeClock()
    activeClock = clock
    const ledger = installDragResourceLedger()
    activeLedger = ledger
    const draft = viewOrchestrationDraft(opened)
    const baseTree = buildFlowTree(draft.rawSnapshot, opened.stepIndex)
    const oldBoxes = renderedBoxes(flow.container)
    const layoutOld = layoutBoxes(flow.layoutForTree(baseTree))
    expectBoxesEqual(oldBoxes, layoutOld, 'origin boxes')
    const card = flow.container.querySelector<HTMLElement>('[data-step-id="step-t"]')!
    expect(card).not.toBeNull()
    const t0 = clock.now()
    card.dispatchEvent(flow.pointerDownOn(card))
    window.dispatchEvent(pointerEvent('pointermove', falseTarget.point.x, falseTarget.point.y))
    flow.flush()
    clock.set(t0 + 90)
    clock.flushFrame()
    const beforeRetarget = renderedBoxes(flow.container)
    expectConnectorsTouchBoxes(flow.container, 'first midpoint')
    expect(ledger.pendingFrames).toBe(1)
    const targetALayout = layoutBoxes(flow.layoutForTree(falseTarget.candidate.state()))
    expect(
      expectMovedStrictlyBetween(
        layoutOld,
        beforeRetarget,
        targetALayout,
        dragKey,
        'first midpoint',
      ),
    ).toBeGreaterThan(0)
    window.dispatchEvent(pointerEvent('pointermove', secondTarget.point.x, secondTarget.point.y))
    flow.flush()
    const afterRetarget = renderedBoxes(flow.container)
    expectBoxesKept(dragKey, beforeRetarget, afterRetarget, 'retarget keeps')
    expect(ledger.pendingFrames).toBe(1)
    const targetBLayout = flow.layoutForTree(secondTarget.candidate.state())
    const targetBBoxes = layoutBoxes(targetBLayout)
    clock.set(t0 + 180)
    clock.flushFrame()
    const midSecond = renderedBoxes(flow.container)
    expectConnectorsTouchBoxes(flow.container, 'second midpoint')
    expect(
      expectMovedStrictlyBetween(
        beforeRetarget,
        midSecond,
        targetBBoxes,
        dragKey,
        'second midpoint',
      ),
    ).toBeGreaterThan(0)
    clock.set(t0 + 270)
    clock.flushFrame()
    expectBoxesEqual(renderedBoxes(flow.container), targetBBoxes, 'second end boxes')
    expectEdgesEqual(flow.container, targetBLayout, 'second end edges')
    expect(ledger.pendingFrames).toBe(0)
    flow.dispose()
  })

  it('jumps straight to the new layout with reduced motion and schedules no tween', async () => {
    stubReducedMotion(true)
    const opened = crossBranchDoc()
    const flow = await mountFlow(opened)
    const { falseTarget } = crossBranchTargets(flow)
    const clock = installFakeClock()
    activeClock = clock
    const ledger = installDragResourceLedger()
    activeLedger = ledger
    const card = flow.container.querySelector<HTMLElement>('[data-step-id="step-t"]')!
    expect(card).not.toBeNull()
    card.dispatchEvent(flow.pointerDownOn(card))
    window.dispatchEvent(pointerEvent('pointermove', falseTarget.point.x, falseTarget.point.y))
    flow.flush()
    expect(ledger.pendingFrames).toBe(0)
    expect(clock.pending()).toBe(0)
    const targetLayout = flow.layoutForTree(falseTarget.candidate.state())
    expectBoxesEqual(renderedBoxes(flow.container), layoutBoxes(targetLayout), 'reduced boxes')
    expectEdgesEqual(flow.container, targetLayout, 'reduced edges')
    clock.advance(50)
    clock.flushFrame()
    expect(ledger.pendingFrames).toBe(0)
    expectBoxesEqual(
      renderedBoxes(flow.container),
      layoutBoxes(targetLayout),
      'reduced boxes later',
    )
    flow.dispose()
  })

  it('leaves the listener, timer, frame and tween ledger clean after every ending', async () => {
    for (const ending of ENDINGS) {
      const opened =
        ending === 'document change' ? crossBranchDoc('ORCH_ReflowA') : crossBranchDoc()
      const counters = createReflowCounters()
      const flow = await mountFlow(opened, {
        applyCommands: true,
        workObserver: counters.workObserver,
      })
      const clock = installFakeClock()
      activeClock = clock
      const ledger = installDragResourceLedger()
      activeLedger = ledger
      const { falseTarget } = crossBranchTargets(flow)
      const card = flow.container.querySelector<HTMLElement>('[data-step-id="step-t"]')!
      expect(card, `${ending} card`).not.toBeNull()
      counters.reset()
      const t0 = clock.now()
      card.dispatchEvent(flow.pointerDownOn(card))
      window.dispatchEvent(pointerEvent('pointermove', falseTarget.point.x, falseTarget.point.y))
      clock.set(t0 + 90)
      clock.flushFrame()
      expect(counters.snapshot().cardRenders, `${ending} no card content renders in drag`).toBe(0)
      await performEnding(ending, flow, falseTarget)
      if (ending !== 'unmount') {
        await flushMicrotasks()
        flow.flush()
        finishFrames(clock, ledger)
        expect(ledger.listeners, ending).toEqual([])
        expect(ledger.pendingTimeouts, ending).toBe(0)
        expect(ledger.pendingFrames, ending).toBe(0)
        expect(ledger.pendingProbes, ending).toBe(0)
        expect(document.querySelector('[data-drag-floating="true"]'), ending).toBeNull()
        const expectedOpened =
          ending === 'commit' || ending === 'document change' ? flow.currentOpened() : opened
        const expectedDraft = viewOrchestrationDraft(expectedOpened)
        const expectedTree = buildFlowTree(expectedDraft.rawSnapshot, expectedOpened.stepIndex)
        const expectedLayout = flow.layoutForTree(expectedTree)
        expectBoxesEqual(
          renderedBoxes(flow.container),
          layoutBoxes(expectedLayout),
          `${ending} boxes`,
        )
        expectEdgesEqual(flow.container, expectedLayout, `${ending} edges`)
      } else {
        expect(ledger.listeners, ending).toEqual([])
        expect(ledger.pendingTimeouts, ending).toBe(0)
        expect(ledger.pendingFrames, ending).toBe(0)
        expect(ledger.pendingProbes, ending).toBe(0)
        expect(document.querySelector('[data-drag-floating="true"]'), ending).toBeNull()
      }
      if (ending !== 'unmount') {
        flow.dispose()
      }
      activeLedger = undefined
      ledger.restore()
      activeClock = undefined
      clock.restore()
      document.body.innerHTML = ''
    }
  })

  it.each(['commit', 'origin release', 'escape'] as const)(
    'settles with no stuck transform, timer or frame when a %s lands mid-reflow',
    async (ending) => {
      const opened = crossBranchDoc()
      const flow = await mountFlow(opened, { applyCommands: true })
      const { falseTarget } = crossBranchTargets(flow)
      const clock = installFakeClock()
      activeClock = clock
      const ledger = installDragResourceLedger()
      activeLedger = ledger
      const stage = flow.container.querySelector<HTMLElement>('[data-flow-stage-scroll="true"]')!
      const stuck = () =>
        [stage, ...stage.querySelectorAll<HTMLElement>('*')].filter(
          (el) =>
            [el.style.transform, el.style.translate, el.style.transition].some(Boolean) ||
            el.hasAttribute('data-dragging') ||
            el.hasAttribute('data-flow-dragging'),
        )
      const card = flow.container.querySelector<HTMLElement>('[data-step-id="step-t"]')!
      const t0 = clock.now()
      card.dispatchEvent(flow.pointerDownOn(card))
      window.dispatchEvent(pointerEvent('pointermove', falseTarget.point.x, falseTarget.point.y))
      clock.set(t0 + 60)
      clock.flushFrame()
      // The drag is really mid-reflow: a tween frame is due and the drag marks are on.
      expect(ledger.pendingFrames).toBe(1)
      expect(stuck()).not.toEqual([])

      await performEnding(ending, flow, falseTarget)
      // A commit ends the reflow at once; a cancelled drag may still glide back to its origin.
      expect(ledger.pendingFrames).toBeLessThanOrEqual(ending === 'commit' ? 0 : 1)
      await flushMicrotasks()
      flow.flush()
      finishFrames(clock, ledger)
      expect(stuck()).toEqual([])
      expect(clock.pending()).toBe(0)
      expect(ledger.pendingTimeouts).toBe(0)
      expect(ledger.listeners).toEqual([])
      expect(document.querySelector('[data-drag-floating="true"]')).toBeNull()

      const current = flow.currentOpened()
      const tree = buildFlowTree(viewOrchestrationDraft(current).rawSnapshot, current.stepIndex)
      const settled = renderedBoxes(flow.container)
      expectBoxesEqual(settled, layoutBoxes(flow.layoutForTree(tree)), `${ending} settled`)
      // Nothing left behind moves the cards later.
      clock.advance(500)
      clock.flushFrame()
      expectBoxesEqual(renderedBoxes(flow.container), settled, `${ending} later`)
      flow.dispose()
    },
  )

  it('M10 E8 sends no request while a step is dragged, dropped or cancelled', async () => {
    const ledger = installRequestLedger()
    try {
      for (const ending of ENDINGS) {
        const flow = await mountFlow(crossBranchDoc(), { applyCommands: true })
        const { falseTarget } = crossBranchTargets(flow)
        const card = flow.container.querySelector<HTMLElement>('[data-step-id="step-t"]')!
        card.dispatchEvent(flow.pointerDownOn(card))
        window.dispatchEvent(pointerEvent('pointermove', falseTarget.point.x, falseTarget.point.y))
        await nextRealFrames(2)
        await performEnding(ending, flow, falseTarget)
        await nextRealFrames(3)
        expect(
          flow.commands.map((command) => command.action.kind),
          ending,
        ).toEqual(ending === 'commit' ? ['move'] : [])
        expect(ledger.requests, ending).toEqual([])
        if (ending !== 'unmount') {
          flow.dispose()
        }
        document.body.innerHTML = ''
      }
      // Failing control: the ledger does record a request.
      await expect(fetch('/jderest/v3/orchestrator')).rejects.toThrow('request ledger')
      expect(ledger.requests).toEqual(['fetch /jderest/v3/orchestrator'])
    } finally {
      ledger.restore()
    }
  })

  it('keeps the pinned card width and moves lane labels with the shown layout during live reflow', async () => {
    const opened = nestedRuleDoc()
    const draft = viewOrchestrationDraft(opened)
    const tree = buildFlowTree(draft.rawSnapshot, opened.stepIndex)
    const dragKey = stepKeyForStepId(opened, 'rule-inner')
    const outerKey = stepKeyForStepId(opened, 'rule-outer')
    expect(dragKey).toBeDefined()
    expect(outerKey).toBeDefined()
    if (dragKey === undefined || outerKey === undefined) {
      return
    }
    const flow = await mountFlow(opened, { stageWidth: 968, stageHeight: 1600 })
    const stageWidth = flow.stageWidth
    const arrangement = arrangementForWidth(stageWidth)
    const candidates = declareMoves(tree, dragKey)
    const pinnedWidth = flowDragCardWidth({
      tree,
      candidates,
      metrics: flow.metrics,
      width: stageWidth,
      arrangement,
    })
    expect(pinnedWidth).toBeCloseTo((stageWidth - 20 - 32) / 3, 5)
    const target = candidates.find(
      (candidate) =>
        candidate.move !== null &&
        candidate.move.lane.kind === 'root' &&
        candidate.move.before === null,
    )
    expect(target).toBeDefined()
    if (target === undefined) {
      return
    }
    const targetTree = target.state()
    const targetStaticWidth = flowCardWidth({
      tree: targetTree,
      metrics: flow.metrics,
      width: stageWidth,
      arrangement,
    })
    expect(targetStaticWidth).toBeGreaterThan(pinnedWidth)
    const landings = flowLandings({
      tree,
      key: dragKey,
      candidates,
      metrics: flow.metrics,
      cardWidth: pinnedWidth,
      arrangement,
    })
    const landing = landings.positions.get(target.id)
    expect(landing).toBeDefined()
    if (landing === undefined) {
      return
    }
    const targetPoint = {
      x: flow.worldOrigin.x + landing.x + GRAB.x,
      y: flow.worldOrigin.y + landing.y + GRAB.y,
    }
    const clock = installFakeClock()
    activeClock = clock
    const ledger = installDragResourceLedger()
    activeLedger = ledger
    const cardWidths = (): readonly number[] =>
      [...flow.container.querySelectorAll<HTMLElement>('[data-step-key]')].map((card) =>
        parsePx(card.style.width),
      )
    const labelElement = (parent: string, arm: 'true' | 'false'): HTMLElement | undefined =>
      [...flow.container.querySelectorAll<HTMLElement>('[data-lane-key]')].find(
        (label) => label.getAttribute('data-lane-key') === `lane:${parent}:${arm}`,
      )
    const baseLabel = labelElement(outerKey, 'false')
    const targetLayout = layoutFlow({
      tree: targetTree,
      metrics: flow.metrics,
      cardWidth: pinnedWidth,
      arrangement,
    })
    const expectedLabel = targetLayout.labels.find(
      (label) =>
        label.lane.kind === 'branch' &&
        label.lane.parent === outerKey &&
        label.lane.arm === 'false',
    )
    expect(baseLabel).toBeDefined()
    expect(expectedLabel).toBeDefined()
    if (baseLabel === undefined || expectedLabel === undefined) {
      return
    }
    const expectPinnedWidths = (): void => {
      const widths = cardWidths()
      expect(widths.length).toBeGreaterThan(0)
      for (const width of widths) {
        expect(width).toBeCloseTo(pinnedWidth, 1)
      }
    }
    const baseLabelBox = renderedBox(baseLabel)
    expectPinnedWidths()
    const card = flow.container.querySelector<HTMLElement>('[data-step-id="rule-inner"]')!
    expect(card).not.toBeNull()
    const t0 = clock.now()
    card.dispatchEvent(flow.pointerDownOn(card))
    window.dispatchEvent(pointerEvent('pointermove', targetPoint.x, targetPoint.y))
    flow.flush()
    clock.set(t0 + 90)
    clock.flushFrame()
    expectPinnedWidths()
    const midLabelBox = renderedBox(baseLabel)
    expect(strictlyBetween(midLabelBox.x, baseLabelBox.x, expectedLabel.x)).toBe(true)
    clock.set(t0 + 180)
    clock.flushFrame()
    expectPinnedWidths()
    expectBoxClose(renderedBox(baseLabel), expectedLabel, 'outer false label')
    expectBoxesEqual(renderedBoxes(flow.container), layoutBoxes(targetLayout), 'nested target')
    for (const label of targetLayout.labels) {
      const element = labelElement(
        label.lane.kind === 'branch' ? label.lane.parent : '',
        label.lane.kind === 'branch' ? label.lane.arm : 'true',
      )
      expect(element).toBeDefined()
      if (element !== undefined) {
        expectBoxClose(renderedBox(element), label, 'shown lane label')
      }
    }
    flow.dispose()
  })

  it('anchors drag coordinates to stage world when centered and offset by -termTrim', async () => {
    const opened = crossBranchDoc()
    // Wide stage (2000px > 2 * maxCardWidth) naturally centers the world horizontally and offsets top by -termTrim in Chromium.
    const flow = await mountFlow(opened, { stageWidth: 2000, stageHeight: 900 })
    const { dragKey, falseTarget } = crossBranchTargets(flow)
    const draft = viewOrchestrationDraft(opened)
    const baseTree = buildFlowTree(draft.rawSnapshot, opened.stepIndex)
    const baseLayout = flow.layoutForTree(baseTree)
    const stepTBox = layoutBoxes(baseLayout).get(dragKey)
    expect(stepTBox).toBeDefined()
    if (stepTBox === undefined) {
      return
    }
    const hostEl = flow.container.querySelector<HTMLElement>('[data-flow-stage-host="true"]')!
    const worldEl = flow.container.querySelector<HTMLElement>('[data-flow-stage-world="true"]')!
    const hostRect = hostEl.getBoundingClientRect()
    const worldRect = worldEl.getBoundingClientRect()
    // Real Chromium layout centers the world inside the wider host and trims top terminal margin.
    expect(worldRect.left).toBeGreaterThan(hostRect.left + 20)
    expect(worldRect.top).toBeLessThan(hostRect.top)

    const card = flow.container.querySelector<HTMLElement>('[data-step-id="step-t"]')!
    expect(card).not.toBeNull()
    const grabClientX = worldRect.left + stepTBox.x + GRAB.x
    const grabClientY = worldRect.top + stepTBox.y + GRAB.y
    card.dispatchEvent(pointerEvent('pointerdown', grabClientX, grabClientY))
    // Small move (+20, -10) must stay on origin and never jump upward by -termTrim.
    window.dispatchEvent(pointerEvent('pointermove', grabClientX + 20, grabClientY - 10))
    flow.flush()
    expect(card.getAttribute('data-dragging')).toBe('true')
    expect(worldEl.getAttribute('data-flow-dragging')).toBe('true')
    const afterSmallMove = renderedBoxes(flow.container).get(dragKey)
    expect(afterSmallMove?.x).toBeCloseTo(stepTBox.x, 1)
    expect(afterSmallMove?.y).toBeCloseTo(stepTBox.y, 1)

    // Moving to the False branch coordinates relative to worldLeft/worldTop previews & commits.
    window.dispatchEvent(pointerEvent('pointermove', falseTarget.point.x, falseTarget.point.y))
    flow.flush()
    const truePill = flow.container.querySelector('[data-lane-label="true"] [data-branch-pill]')
    const falsePill = flow.container.querySelector('[data-lane-label="false"] [data-branch-pill]')
    expect(truePill?.textContent).toBe('True (0)')
    expect(falsePill?.textContent).toBe('False (2)')
    window.dispatchEvent(pointerEvent('pointerup', falseTarget.point.x, falseTarget.point.y))
    flow.flush()
    expect(flow.commands).toHaveLength(1)
    expect(flow.commands[0]?.action).toEqual({
      kind: 'move',
      key: dragKey,
      to: falseTarget.candidate.move,
    })
    expect(worldEl.getAttribute('data-flow-dragging')).toBeNull()
    flow.dispose()
  })

  it('keeps live reflow active when grabbing an unfocused card and browser focus fires after pointerdown', async () => {
    const opened = crossBranchDoc()
    const flow = await mountFlow(opened)
    const { dragKey, falseTarget } = crossBranchTargets(flow)
    const startEl = flow.container.querySelector<HTMLElement>('[data-flow-node="start"]')!
    const card = flow.container.querySelector<HTMLElement>('[data-step-id="step-t"]')!
    expect(startEl).not.toBeNull()
    expect(card).not.toBeNull()
    startEl.dispatchEvent(new FocusEvent('focus', { bubbles: false }))
    flow.flush()

    card.dispatchEvent(flow.pointerDownOn(card))
    // Simulate real browser focusing the grabbed unfocused card right after pointerdown.
    card.dispatchEvent(new FocusEvent('focus', { bubbles: false }))
    flow.flush()

    window.dispatchEvent(pointerEvent('pointermove', falseTarget.point.x, falseTarget.point.y))
    flow.flush()
    expect(card.getAttribute('data-dragging')).toBe('true')
    expect(
      flow.container
        .querySelector('[data-flow-stage-world="true"]')
        ?.getAttribute('data-flow-dragging'),
    ).toBe('true')
    const truePill = flow.container.querySelector('[data-lane-label="true"] [data-branch-pill]')
    const falsePill = flow.container.querySelector('[data-lane-label="false"] [data-branch-pill]')
    expect(truePill?.textContent).toBe('True (0)')
    expect(falsePill?.textContent).toBe('False (2)')

    window.dispatchEvent(pointerEvent('pointerup', falseTarget.point.x, falseTarget.point.y))
    flow.flush()
    expect(flow.commands).toHaveLength(1)
    expect(flow.commands[0]?.action).toEqual({
      kind: 'move',
      key: dragKey,
      to: falseTarget.candidate.move,
    })
    flow.dispose()
  })

  it('cancels and disposes the active drag gesture when tree structure changes mid-drag on the same document', async () => {
    const opened = crossBranchDoc()
    const flow = await mountFlow(opened)
    const { secondKey, falseTarget } = crossBranchTargets(flow)
    const ledger = installDragResourceLedger()
    activeLedger = ledger
    const card = flow.container.querySelector<HTMLElement>('[data-step-id="step-t"]')!
    expect(card).not.toBeNull()
    card.dispatchEvent(flow.pointerDownOn(card))
    window.dispatchEvent(pointerEvent('pointermove', falseTarget.point.x, falseTarget.point.y))
    flow.flush()
    expect(document.querySelector('[data-drag-floating="true"]')).not.toBeNull()
    expect(card.getAttribute('data-dragging')).toBe('true')

    // Apply a structural edit on the same document (same omwObjectName and sourceFingerprint,
    // different flowTreeStructureKey) mid-drag, e.g. an undo or delete.
    const edited = applyCanvasCommand(
      opened,
      { ticket: testTicket(opened), action: { kind: 'delete', key: secondKey } },
      TEST_EDIT_CONTEXT,
    )
    expect(edited.kind).toBe('applied')
    if (edited.kind !== 'applied') {
      return
    }
    flow.replaceOpened(edited.doc)
    await flushMicrotasks()
    flow.flush()

    expect(document.querySelector('[data-drag-floating="true"]')).toBeNull()
    expect(card.getAttribute('data-dragging')).toBeNull()
    expect(
      flow.container
        .querySelector('[data-flow-stage-world="true"]')
        ?.getAttribute('data-flow-dragging'),
    ).toBeNull()
    expect(ledger.listeners).toEqual([])
    expect(flow.commands).toHaveLength(1)
    expect(applyCanvasCommand(edited.doc, flow.commands[0]!, TEST_EDIT_CONTEXT)).toMatchObject({
      kind: 'rejected',
      reason: 'stale',
    })
    window.dispatchEvent(pointerEvent('pointerup', falseTarget.point.x, falseTarget.point.y))
    flow.flush()
    expect(flow.commands).toHaveLength(1)
    flow.dispose()
  })

  it('flushes deferred roving tabindex on Escape cancel and emits deterministic edge identities', async () => {
    const opened = crossBranchDoc()
    const flow = await mountFlow(opened)
    const { dragKey, secondKey, falseTarget } = crossBranchTargets(flow)
    const ruleKey = stepKeyForStepId(opened, 'rule-1')
    expect(ruleKey).toBeDefined()
    if (ruleKey === undefined) {
      return
    }
    const clock = installFakeClock()
    activeClock = clock
    const ledger = installDragResourceLedger()
    activeLedger = ledger
    const readEdgeIds = (): readonly string[] =>
      connectorPolylines(flow.container)
        .map(
          (poly) =>
            `${poly.getAttribute('data-edge-from') ?? ''}->${poly.getAttribute('data-edge-to') ?? ''}`,
        )
        .sort()
    const restEdges = [
      `start->${ruleKey}`,
      `${ruleKey}->${dragKey}`,
      `${ruleKey}->${secondKey}`,
      `${dragKey}->end`,
      `${secondKey}->end`,
    ].sort()
    expect(readEdgeIds()).toEqual(restEdges)

    const startEl = flow.container.querySelector<HTMLElement>('[data-flow-node="start"]')!
    const card = flow.container.querySelector<HTMLElement>('[data-step-id="step-t"]')!
    expect(startEl.tabIndex).toBe(0)
    expect(card.tabIndex).toBe(-1)

    const t0 = clock.now()
    card.dispatchEvent(flow.pointerDownOn(card))
    card.dispatchEvent(new FocusEvent('focus', { bubbles: false }))
    flow.flush()
    window.dispatchEvent(pointerEvent('pointermove', falseTarget.point.x, falseTarget.point.y))
    flow.flush()
    clock.set(t0 + 180)
    clock.flushFrame()

    const movedEdges = [
      `start->${ruleKey}`,
      `${ruleKey}->${dragKey}`,
      `${dragKey}->${secondKey}`,
      `${secondKey}->end`,
    ].sort()
    expect(readEdgeIds()).toEqual(movedEdges)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushMicrotasks()
    flow.flush()
    finishFrames(clock, ledger)

    expect(startEl.tabIndex).toBe(-1)
    expect(card.tabIndex).toBe(0)
    expect(readEdgeIds()).toEqual(restEdges)
    expect(flow.commands).toEqual([])
    flow.dispose()
  })

  it('cancels an active restore tween cleanly when a render arrives for a different document or tree structure', async () => {
    stubReducedMotion(false)
    for (const replacement of ['different-doc', 'mutated-tree'] as const) {
      const opened = crossBranchDoc('ORCH_RestoreGuard')
      const flow = await mountFlow(opened)
      const { falseTarget } = crossBranchTargets(flow)
      const clock = installFakeClock()
      activeClock = clock
      const ledger = installDragResourceLedger()
      activeLedger = ledger
      const card = flow.container.querySelector<HTMLElement>('[data-step-id="step-t"]')!
      expect(card).not.toBeNull()

      const t0 = clock.now()
      card.dispatchEvent(flow.pointerDownOn(card))
      window.dispatchEvent(pointerEvent('pointermove', falseTarget.point.x, falseTarget.point.y))
      clock.set(t0 + 180)
      clock.flushFrame()

      // Cancel drag to enter the `restoring` tween state (`ui.dragSession` is cleared while reflow restores).
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      clock.advance(40)
      clock.flushFrame()
      expect(
        ledger.pendingFrames,
        `${replacement} restore tween active before doc/tree swap`,
      ).toBeGreaterThan(0)

      // Mid-restore, render arrives for a different document OR a mutated tree structure on the same doc.
      const nextOpened =
        replacement === 'different-doc'
          ? openDoc('ORCH_OtherDoc', [
              { id: 'step-a', name: 'Step A', type: 'Notification' },
              { id: 'step-b', name: 'Step B', type: 'Notification' },
            ])
          : openDoc('ORCH_RestoreGuard', [
              { id: 'step-only', name: 'Step Only', type: 'Notification' },
            ])
      flow.replaceOpened(nextOpened)
      await flushMicrotasks()
      flow.flush()

      expect(
        ledger.pendingFrames,
        `${replacement} restore tween cancelled on identity change`,
      ).toBe(0)
      const nextDraft = viewOrchestrationDraft(nextOpened)
      const nextTree = buildFlowTree(nextDraft.rawSnapshot, nextOpened.stepIndex)
      const expectedLayout = flow.layoutForTree(nextTree)
      expectBoxesEqual(
        renderedBoxes(flow.container),
        layoutBoxes(expectedLayout),
        `${replacement} rendered boxes`,
      )
      expectEdgesEqual(flow.container, expectedLayout, `${replacement} rendered edges`)
      expectConnectorsTouchBoxes(flow.container, `${replacement} connectors`)
      flow.dispose()
      ledger.restore()
      clock.restore()
      document.body.innerHTML = ''
    }
  })
})
