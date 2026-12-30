import { expect, test, type Browser, type FrameLocator, type Page } from '@playwright/test'
import { resolve } from 'node:path'

import { createWorld, type World } from '@tamesystems/e2e-world/testing'

const ROOT = resolve(process.cwd())
const STUDIO_DIST = resolve(ROOT, 'apps', 'studio', 'dist')
const PLAYER_DIST = resolve(ROOT, 'apps', 'player', 'dist')

interface Box {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

interface Point {
  readonly x: number
  readonly y: number
}

interface OrchSession {
  readonly world: World
  readonly page: Page
  readonly app: FrameLocator
}

async function openOrchestratorStudio(browser: Browser): Promise<OrchSession> {
  const world = await createWorld({
    dist: { studio: STUDIO_DIST, player: PLAYER_DIST },
    environment: 'JDV920',
    userId: 'FLOW_GEOM_USER',
    role: '*ALL',
  })
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  page.setDefaultTimeout(10_000)
  await page.goto(
    world.jasUrl('studio', {
      environment: 'JDV920',
      userId: 'FLOW_GEOM_USER',
      role: '*ALL',
    }),
  )
  const app = page.frameLocator('#e1-classic-page')
  await app.getByRole('tab', { name: 'Orchestrations' }).click()
  await expect(app.locator('[data-flow-stage-world="true"]')).toBeVisible()
  await expect(app.locator('[data-step-id="step_p4113_transfer"]')).toBeVisible()
  const reserveBtn = app
    .getByRole('complementary', { name: 'Step and Orchestration Inspector' })
    .getByRole('button', { name: 'Reserve', exact: true })
  if (await reserveBtn.isVisible()) {
    await reserveBtn.click()
    const dialog = app.getByRole('dialog')
    await expect(dialog).toBeVisible()
    await dialog.getByRole('button', { name: 'Reserve', exact: true }).click()
    await expect(reserveBtn).toBeHidden()
    const closeBtn = dialog.getByRole('button', { name: 'Close', exact: true })
    if (await closeBtn.isVisible()) {
      await closeBtn.click()
    }
    await expect(dialog).toHaveCount(0)
  }
  // Wait for initial sample card measurement to settle so card heights are final.
  await expect
    .poll(async () => {
      const box = await app.locator('[data-step-id="step_p4113_transfer"]').boundingBox()
      return box?.height ?? 0
    })
    .toBeGreaterThan(70)
  return { world, page, app }
}

async function closeOrchestratorStudio(session: OrchSession): Promise<void> {
  await session.page.context().close()
  await session.world.close()
}

function parsePolylinePoints(raw: string): readonly Point[] {
  return raw
    .trim()
    .split(/\s+/)
    .filter((token) => token !== '')
    .map((token) => {
      const [xText, yText] = token.split(',')
      return { x: Number.parseFloat(xText ?? '0'), y: Number.parseFloat(yText ?? '0') }
    })
}

function boxesOverlap(a: Box, b: Box, inset = 1): boolean {
  return (
    a.x + inset < b.x + b.width - inset &&
    b.x + inset < a.x + a.width - inset &&
    a.y + inset < b.y + b.height - inset &&
    b.y + inset < a.y + a.height - inset
  )
}

function segmentIntersectsBox(p1: Point, p2: Point, box: Box, inset = 3): boolean {
  const left = box.x + inset
  const right = box.x + box.width - inset
  const top = box.y + inset
  const bottom = box.y + box.height - inset
  if (Math.abs(p1.x - p2.x) < 1) {
    const x = p1.x
    const segTop = Math.min(p1.y, p2.y)
    const segBottom = Math.max(p1.y, p2.y)
    return x > left && x < right && segBottom > top && segTop < bottom
  }
  if (Math.abs(p1.y - p2.y) < 1) {
    const y = p1.y
    const segLeft = Math.min(p1.x, p2.x)
    const segRight = Math.max(p1.x, p2.x)
    return y > top && y < bottom && segRight > left && segLeft < right
  }
  return false
}

async function requireBox(
  locator: ReturnType<FrameLocator['locator']>,
  label: string,
): Promise<Box> {
  const box = await locator.boundingBox()
  expect(box, `${label} must have a bounding box`).not.toBeNull()
  return box as Box
}

function assertNodesDisjoint(nodeBoxes: readonly Box[], label: string): void {
  const expectedWidth = nodeBoxes[0]?.width ?? 0
  for (const [i, first] of nodeBoxes.entries()) {
    expect(
      Math.abs(first.width - expectedWidth),
      `${label}: node ${i} width ${first.width.toFixed(1)} must match ${expectedWidth.toFixed(1)}`,
    ).toBeLessThanOrEqual(1.5)
    for (const [j, second] of nodeBoxes.entries()) {
      if (j > i) {
        expect(boxesOverlap(first, second), `${label}: nodes ${i} and ${j} must not overlap`).toBe(
          false,
        )
      }
    }
  }
}

type EdgePair = readonly [string, string]

const REST_EDGES: readonly EdgePair[] = [
  ['start', 'step_lookup_lot'],
  ['step_lookup_lot', 'step_rule_lot_ok'],
  ['step_rule_lot_ok', 'step_p4113_transfer'],
  ['step_rule_lot_ok', 'step_notify_hold'],
  ['step_p4113_transfer', 'end'],
  ['step_notify_hold', 'end'],
]

const FALSE_BRANCH_EDGES: readonly EdgePair[] = [
  ['start', 'step_lookup_lot'],
  ['step_lookup_lot', 'step_rule_lot_ok'],
  ['step_rule_lot_ok', 'step_p4113_transfer'],
  ['step_p4113_transfer', 'step_notify_hold'],
  ['step_notify_hold', 'end'],
]

interface CanvasNodeInfo {
  readonly key: string
  readonly id: string
  readonly box: Box
  readonly idx: number
}

function assertPolylineValid(
  screenPts: readonly Point[],
  fromNode: CanvasNodeInfo,
  toNode: CanvasNodeInfo,
  nodeBoxes: readonly Box[],
  label: string,
  index: number,
): void {
  expect(screenPts.length, `${label} polyline ${index} point count`).toBeGreaterThanOrEqual(2)
  const startPt = screenPts[0]
  const endPt = screenPts[screenPts.length - 1]
  expect(startPt, `${label} polyline ${index} start`).toBeDefined()
  expect(endPt, `${label} polyline ${index} end`).toBeDefined()
  if (startPt === undefined || endPt === undefined) {
    return
  }
  const fromDist = Math.hypot(
    startPt.x - (fromNode.box.x + fromNode.box.width / 2),
    startPt.y - (fromNode.box.y + fromNode.box.height),
  )
  const toDist = Math.hypot(endPt.x - (toNode.box.x + toNode.box.width / 2), endPt.y - toNode.box.y)
  expect(
    fromDist,
    `${label} polyline ${index} (${fromNode.id}->${toNode.id}) start (${startPt.x.toFixed(1)},${startPt.y.toFixed(1)}) must touch ${fromNode.id} bottom-center`,
  ).toBeLessThanOrEqual(2.5)
  expect(
    toDist,
    `${label} polyline ${index} (${fromNode.id}->${toNode.id}) end (${endPt.x.toFixed(1)},${endPt.y.toFixed(1)}) must touch ${toNode.id} top-center`,
  ).toBeLessThanOrEqual(2.5)
  for (let s = 0; s < screenPts.length - 1; s += 1) {
    const p1 = screenPts[s]
    const p2 = screenPts[s + 1]
    if (p1 === undefined || p2 === undefined) {
      continue
    }
    for (const [nodeIdx, nodeBox] of nodeBoxes.entries()) {
      if (nodeIdx === fromNode.idx || nodeIdx === toNode.idx) {
        continue
      }
      expect(
        segmentIntersectsBox(p1, p2, nodeBox),
        `${label} polyline ${index} segment ${s} must not cut through unrelated node ${nodeIdx}`,
      ).toBe(false)
    }
  }
}

async function collectCanvasNodes(
  world: ReturnType<FrameLocator['locator']>,
  label: string,
): Promise<readonly CanvasNodeInfo[]> {
  const nodes: CanvasNodeInfo[] = [
    {
      key: 'start',
      id: 'start',
      box: await requireBox(world.locator('[data-flow-node="start"]'), `${label} start`),
      idx: 0,
    },
    {
      key: 'end',
      id: 'end',
      box: await requireBox(world.locator('[data-flow-node="end"]'), `${label} end`),
      idx: 1,
    },
  ]
  const stepLocator = world.locator('[data-step-key]')
  const stepCount = await stepLocator.count()
  for (let i = 0; i < stepCount; i += 1) {
    const stepEl = stepLocator.nth(i)
    const key = (await stepEl.getAttribute('data-step-key')) ?? ''
    const id = (await stepEl.getAttribute('data-step-id')) ?? ''
    expect(key, `${label} step ${i} data-step-key`).not.toBe('')
    expect(id, `${label} step ${i} data-step-id`).not.toBe('')
    nodes.push({
      key,
      id,
      box: await requireBox(stepEl, `${label} step ${id}`),
      idx: nodes.length,
    })
  }
  return nodes
}

async function assertCanvasGeometry(
  app: FrameLocator,
  label: string,
  expectedEdges: readonly EdgePair[],
  zoom = 1,
): Promise<void> {
  const world = app.locator('[data-flow-stage-world="true"]')
  const worldBox = await requireBox(world, `${label} world`)
  const nodes = await collectCanvasNodes(world, label)
  const nodeBoxes = nodes.map((node) => node.box)
  const nodeByKey = new Map(nodes.map((node) => [node.key, node]))
  assertNodesDisjoint(nodeBoxes, label)
  const labelLocator = app.locator('[data-lane-label]')
  const labelCount = await labelLocator.count()
  for (let i = 0; i < labelCount; i += 1) {
    const laneBox = await requireBox(labelLocator.nth(i), `${label} lane label ${i}`)
    for (const [nodeIdx, nodeBox] of nodeBoxes.entries()) {
      expect(
        boxesOverlap(laneBox, nodeBox),
        `${label}: lane label ${i} must not overlap node ${nodeIdx}`,
      ).toBe(false)
    }
  }
  const polyLocator = app.locator('[data-flow-connectors="true"] polyline')
  const polyCount = await polyLocator.count()
  expect(polyCount, `${label}: expected exact connector count`).toBe(expectedEdges.length)
  const actualEdges: string[] = []
  for (let i = 0; i < polyCount; i += 1) {
    const poly = polyLocator.nth(i)
    const fromKey = (await poly.getAttribute('data-edge-from')) ?? ''
    const toKey = (await poly.getAttribute('data-edge-to')) ?? ''
    const fromNode = nodeByKey.get(fromKey)
    const toNode = nodeByKey.get(toKey)
    expect(fromNode, `${label} polyline ${i} data-edge-from "${fromKey}"`).toBeDefined()
    expect(toNode, `${label} polyline ${i} data-edge-to "${toKey}"`).toBeDefined()
    if (fromNode === undefined || toNode === undefined) {
      continue
    }
    actualEdges.push(`${fromNode.id}->${toNode.id}`)
    const rawPoints = (await poly.getAttribute('points')) ?? ''
    const screenPts = parsePolylinePoints(rawPoints).map((pt) => ({
      x: worldBox.x + pt.x * zoom,
      y: worldBox.y + pt.y * zoom,
    }))
    assertPolylineValid(screenPts, fromNode, toNode, nodeBoxes, label, i)
  }
  expect(actualEdges.sort(), `${label}: exact edge identities`).toEqual(
    expectedEdges.map(([from, to]) => `${from}->${to}`).sort(),
  )
}

async function assertFloatingCloneMatches(
  app: FrameLocator,
  sourceBox: Box,
  label: string,
): Promise<void> {
  const floating = app.locator('[data-drag-floating="true"]')
  await expect(floating, `${label}: floating card visible`).toBeVisible()
  await expect(floating, `${label}: floating clone hidden from AT`).toHaveAttribute(
    'aria-hidden',
    'true',
  )
  await expect(floating, `${label}: floating clone inert`).toHaveAttribute('inert', '')
  const wrapperBox = await requireBox(floating, `${label} floating wrapper`)
  const childBox = await requireBox(floating.locator('> *').first(), `${label} floating clone`)
  const heightRatio = Math.abs(wrapperBox.height - sourceBox.height) / sourceBox.height
  expect(
    heightRatio,
    `${label}: floating height ${wrapperBox.height.toFixed(1)} must be within 15% of source ${sourceBox.height.toFixed(1)}`,
  ).toBeLessThanOrEqual(0.15)
  expect(
    Math.abs(childBox.x - wrapperBox.x),
    `${label}: clone x must stay inside wrapper`,
  ).toBeLessThanOrEqual(12)
  expect(
    Math.abs(childBox.y - wrapperBox.y),
    `${label}: clone y must stay inside wrapper`,
  ).toBeLessThanOrEqual(12)
  expect(
    Math.abs(childBox.width - wrapperBox.width),
    `${label}: clone width must match wrapper`,
  ).toBeLessThanOrEqual(12)
  expect(
    Math.abs(childBox.height - wrapperBox.height),
    `${label}: clone height must match wrapper`,
  ).toBeLessThanOrEqual(12)
}

async function verifyZoomCrossBranchDrop(options: {
  readonly page: Page
  readonly app: FrameLocator
  readonly postCard: ReturnType<FrameLocator['locator']>
  readonly postBoxRestWidth: number
  readonly label: '85%' | '115%'
  readonly zoom: number
  readonly beforeEdges: readonly EdgePair[]
  readonly afterEdges: readonly EdgePair[]
  readonly targetPoint: (postBox: Box) => Promise<Point>
  readonly expectedCounts: readonly [string, string]
}): Promise<void> {
  const { page, app, postCard, postBoxRestWidth, label, zoom, beforeEdges, afterEdges } = options
  const trueLabel = app.locator('[data-lane-label="true"] [data-branch-pill]')
  const falseLabel = app.locator('[data-lane-label="false"] [data-branch-pill]')
  await app.getByRole('button', { name: label, exact: true }).click()
  await expect
    .poll(async () => {
      const b = await requireBox(postCard, `postCard at ${label}`)
      return Math.abs(b.width / postBoxRestWidth - zoom)
    })
    .toBeLessThanOrEqual(0.03)
  await assertCanvasGeometry(app, `zoom ${label} rest`, beforeEdges, zoom)
  const zoomedBox = await requireBox(postCard, `postCard zoomed ${label}`)
  const zx = zoomedBox.x + zoomedBox.width / 2
  const zy = zoomedBox.y + zoomedBox.height / 2
  await page.mouse.move(zx, zy)
  await page.mouse.down()
  await page.mouse.move(zx + 16, zy - 8, { steps: 5 })
  await expect(postCard).toHaveAttribute('data-dragging', 'true')
  await assertFloatingCloneMatches(app, zoomedBox, `zoom ${label} small move`)
  const smallMove = await requireBox(postCard, `postCard small move ${label}`)
  expect(Math.abs(smallMove.y - zoomedBox.y)).toBeLessThanOrEqual(5)
  await page.keyboard.press('Escape')
  await expect(app.locator('[data-drag-floating="true"]')).toHaveCount(0)
  await assertCanvasGeometry(app, `zoom ${label} after escape`, beforeEdges, zoom)

  const target = await options.targetPoint(zoomedBox)
  await page.mouse.move(zx, zy)
  await page.mouse.down()
  await page.mouse.move(target.x, target.y, { steps: 10 })
  await expect(trueLabel).toHaveText(options.expectedCounts[0])
  await expect(falseLabel).toHaveText(options.expectedCounts[1])
  await page.mouse.up()
  await expect(app.locator('[data-drag-floating="true"]')).toHaveCount(0)
  await expect(trueLabel).toHaveText(options.expectedCounts[0])
  await expect(falseLabel).toHaveText(options.expectedCounts[1])
  await assertCanvasGeometry(app, `zoom ${label} after cross-branch drop`, afterEdges, zoom)
}

test('Orchestrator FlowCanvas: drag clone geometry, world origin, unfocused reflow, cross-branch drops and zooms', async ({
  browser,
}) => {
  const session = await openOrchestratorStudio(browser)
  try {
    const { page, app } = session
    const world = app.locator('[data-flow-stage-world="true"]')
    const postCard = world.locator('[data-step-id="step_p4113_transfer"]')
    const alertCard = world.locator('[data-step-id="step_notify_hold"]')
    const trueLabel = world.locator('[data-lane-label="true"] [data-branch-pill]')
    const falseLabel = world.locator('[data-lane-label="false"] [data-branch-pill]')

    // 1. Rest geometry: zero overlaps, exact edge identities, every connector touches its endpoint center.
    await assertCanvasGeometry(app, 'initial rest', REST_EDGES)
    await expect(trueLabel).toHaveText('True (1)')
    await expect(falseLabel).toHaveText('False (1)')

    // 2. Focus Start so "Post the transfer" is guaranteed unfocused before grabbing it.
    await app.locator('[data-flow-node="start"]').click()
    const postBoxRest = await requireBox(postCard, 'postCard rest')
    const alertBoxRest = await requireBox(alertCard, 'alertCard rest')
    const endBoxRest = await requireBox(world.locator('[data-flow-node="end"]'), 'end rest')
    const startX = postBoxRest.x + postBoxRest.width / 2
    const startY = postBoxRest.y + postBoxRest.height / 2

    // Small drag (+20, -10) on an unfocused card must activate live reflow, keep card at origin,
    // render a full-height non-displaced floating clone, and hide static + insert slots.
    await page.mouse.move(startX, startY)
    await page.mouse.down()
    await page.mouse.move(startX + 20, startY - 10, { steps: 6 })
    await expect(postCard).toHaveAttribute('data-dragging', 'true')
    await expect(world).toHaveAttribute('data-flow-dragging', 'true')
    await assertFloatingCloneMatches(app, postBoxRest, 'unfocused small move')
    await expect(app.locator('[data-flow-insert-slot="true"]').first()).toBeHidden()
    const postBoxSmallMove = await requireBox(postCard, 'postCard after small move')
    expect(
      Math.abs(postBoxSmallMove.y - postBoxRest.y),
      'small drag must stay on origin slot and not jump upward',
    ).toBeLessThanOrEqual(5)
    expect(Math.abs(postBoxSmallMove.x - postBoxRest.x)).toBeLessThanOrEqual(5)

    // 3. Drag across into False branch -> live reflow previews move & updates branch counts,
    // then Escape cancels cleanly back to rest.
    const alertCenterX = alertBoxRest.x + alertBoxRest.width / 2
    const alertCenterY = alertBoxRest.y + alertBoxRest.height / 2
    await page.mouse.move(alertCenterX, alertCenterY, { steps: 10 })
    await expect(trueLabel).toHaveText('True (0)')
    await expect(falseLabel).toHaveText('False (2)')
    await expect
      .poll(async () => Math.abs((await requireBox(postCard, 'mid-drag post')).x - alertBoxRest.x))
      .toBeLessThanOrEqual(6)

    await page.keyboard.press('Escape')
    await expect(app.locator('[data-drag-floating="true"]')).toHaveCount(0)
    await expect(postCard).not.toHaveAttribute('data-dragging', 'true')
    await expect(world).not.toHaveAttribute('data-flow-dragging', 'true')
    await expect(trueLabel).toHaveText('True (1)')
    await expect(falseLabel).toHaveText('False (1)')
    await expect
      .poll(async () => Math.abs((await requireBox(postCard, 'restored post')).x - postBoxRest.x))
      .toBeLessThanOrEqual(2)
    await expect
      .poll(async () => Math.abs((await requireBox(postCard, 'restored post')).y - postBoxRest.y))
      .toBeLessThanOrEqual(2)
    await expect
      .poll(async () =>
        Math.abs(
          (await requireBox(world.locator('[data-flow-node="end"]'), 'restored end')).y -
            endBoxRest.y,
        ),
      )
      .toBeLessThanOrEqual(2)
    await expect
      .poll(async () =>
        Math.abs((await requireBox(alertCard, 'restored alert')).y - alertBoxRest.y),
      )
      .toBeLessThanOrEqual(2)
    await assertCanvasGeometry(app, 'after escape cancel', REST_EDGES)

    // 4. Commit a cross-branch drop (Post the transfer -> False branch) and verify empty True
    // branch leaves zero stray connectors and zero misaligned cards.
    await page.mouse.move(startX, startY)
    await page.mouse.down()
    await page.mouse.move(alertCenterX, alertCenterY, { steps: 10 })
    await expect(trueLabel).toHaveText('True (0)')
    await expect(falseLabel).toHaveText('False (2)')
    await page.mouse.up()
    await expect(app.locator('[data-drag-floating="true"]')).toHaveCount(0)
    await expect(trueLabel).toHaveText('True (0)')
    await expect(trueLabel).toHaveAttribute('data-lane-empty', 'true')
    await expect(falseLabel).toHaveText('False (2)')
    await expect(falseLabel).not.toHaveAttribute('data-lane-empty', 'true')
    await expect(app.locator('[data-flow-insert-slot="true"]').first()).toBeVisible()
    await assertCanvasGeometry(app, 'after drop into False branch', FALSE_BRANCH_EDGES)

    // 5. Repeated drag commit: drag Post the transfer back into the True branch.
    const postBoxInFalse = await requireBox(postCard, 'postCard in False')
    const trueLaneBox = await requireBox(app.locator('[data-lane-label="true"]'), 'true lane label')
    await page.mouse.move(
      postBoxInFalse.x + postBoxInFalse.width / 2,
      postBoxInFalse.y + postBoxInFalse.height / 2,
    )
    await page.mouse.down()
    await page.mouse.move(
      trueLaneBox.x + trueLaneBox.width / 2,
      trueLaneBox.y + trueLaneBox.height + postBoxInFalse.height / 2,
      { steps: 10 },
    )
    await expect(trueLabel).toHaveText('True (1)')
    await expect(falseLabel).toHaveText('False (1)')
    await page.mouse.up()
    await expect(app.locator('[data-drag-floating="true"]')).toHaveCount(0)
    await expect(trueLabel).toHaveText('True (1)')
    await expect(falseLabel).toHaveText('False (1)')
    await assertCanvasGeometry(app, 'after moving back to True branch', REST_EDGES)

    // 6. Verify 85% and 115% zoom: clone geometry, origin stability, connector alignment, and real cross-branch drops.
    await verifyZoomCrossBranchDrop({
      page,
      app,
      postCard,
      postBoxRestWidth: postBoxRest.width,
      label: '85%',
      zoom: 0.85,
      beforeEdges: REST_EDGES,
      afterEdges: FALSE_BRANCH_EDGES,
      expectedCounts: ['True (0)', 'False (2)'],
      targetPoint: async () => {
        const alertBox = await requireBox(alertCard, 'alertCard zoomed 85%')
        return { x: alertBox.x + alertBox.width / 2, y: alertBox.y + alertBox.height / 2 }
      },
    })
    await app.getByRole('button', { name: '100%', exact: true }).click()
    await verifyZoomCrossBranchDrop({
      page,
      app,
      postCard,
      postBoxRestWidth: postBoxRest.width,
      label: '115%',
      zoom: 1.15,
      beforeEdges: FALSE_BRANCH_EDGES,
      afterEdges: REST_EDGES,
      expectedCounts: ['True (1)', 'False (1)'],
      targetPoint: async (zoomedPostBox) => {
        const trueLane = await requireBox(
          app.locator('[data-lane-label="true"]'),
          'true lane label 115%',
        )
        return {
          x: trueLane.x + trueLane.width / 2,
          y: trueLane.y + trueLane.height + zoomedPostBox.height / 2,
        }
      },
    })

    session.world.assertNoViolations()
  } finally {
    await closeOrchestratorStudio(session)
  }
})
