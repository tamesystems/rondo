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

function assertPolylineValid(
  screenPts: readonly Point[],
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
  const fromIdx = nodeBoxes.findIndex(
    (b) => Math.hypot(startPt.x - (b.x + b.width / 2), startPt.y - (b.y + b.height)) <= 2.5,
  )
  const toIdx = nodeBoxes.findIndex(
    (b) => Math.hypot(endPt.x - (b.x + b.width / 2), endPt.y - b.y) <= 2.5,
  )
  expect(
    fromIdx,
    `${label} polyline ${index} start (${startPt.x.toFixed(1)},${startPt.y.toFixed(1)}) must touch a node bottom-center`,
  ).toBeGreaterThanOrEqual(0)
  expect(
    toIdx,
    `${label} polyline ${index} end (${endPt.x.toFixed(1)},${endPt.y.toFixed(1)}) must touch a node top-center`,
  ).toBeGreaterThanOrEqual(0)
  for (let s = 0; s < screenPts.length - 1; s += 1) {
    const p1 = screenPts[s]
    const p2 = screenPts[s + 1]
    if (p1 === undefined || p2 === undefined) {
      continue
    }
    for (const [nodeIdx, nodeBox] of nodeBoxes.entries()) {
      if (nodeIdx === fromIdx || nodeIdx === toIdx) {
        continue
      }
      expect(
        segmentIntersectsBox(p1, p2, nodeBox),
        `${label} polyline ${index} segment ${s} must not cut through unrelated node ${nodeIdx}`,
      ).toBe(false)
    }
  }
}

async function assertCanvasGeometry(app: FrameLocator, label: string, zoom = 1): Promise<void> {
  const world = app.locator('[data-flow-stage-world="true"]')
  const worldBox = await requireBox(world, `${label} world`)
  const nodeLocators = [
    world.locator('[data-flow-node="start"]'),
    world.locator('[data-flow-node="end"]'),
  ]
  const stepLocator = world.locator('[data-step-key]')
  const stepCount = await stepLocator.count()
  for (let i = 0; i < stepCount; i += 1) {
    nodeLocators.push(stepLocator.nth(i))
  }
  const nodeBoxes: Box[] = []
  for (const [idx, loc] of nodeLocators.entries()) {
    nodeBoxes.push(await requireBox(loc, `${label} node ${idx}`))
  }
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
  expect(polyCount, `${label}: expected connectors`).toBeGreaterThan(0)
  for (let i = 0; i < polyCount; i += 1) {
    const rawPoints = (await polyLocator.nth(i).getAttribute('points')) ?? ''
    const screenPts = parsePolylinePoints(rawPoints).map((pt) => ({
      x: worldBox.x + pt.x * zoom,
      y: worldBox.y + pt.y * zoom,
    }))
    assertPolylineValid(screenPts, nodeBoxes, label, i)
  }
}

async function assertFloatingCloneMatches(
  app: FrameLocator,
  sourceBox: Box,
  label: string,
): Promise<void> {
  const floating = app.locator('[data-drag-floating="true"]')
  await expect(floating, `${label}: floating card visible`).toBeVisible()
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

    // 1. Rest geometry: zero overlaps, every connector touches bottom/top center within 2.5px.
    await assertCanvasGeometry(app, 'initial rest')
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
    await assertCanvasGeometry(app, 'after escape cancel')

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
    await assertCanvasGeometry(app, 'after drop into False branch')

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
    await assertCanvasGeometry(app, 'after moving back to True branch')

    // 6. Verify 85% and 115% zoom: floating clone geometry, origin stability, and connector alignment.
    for (const [label, zoom] of [
      ['85%', 0.85],
      ['115%', 1.15],
    ] as const) {
      await app.getByRole('button', { name: label, exact: true }).click()
      await expect
        .poll(async () => {
          const b = await requireBox(postCard, `postCard at ${label}`)
          return Math.abs(b.width / postBoxRest.width - zoom)
        })
        .toBeLessThanOrEqual(0.03)
      await assertCanvasGeometry(app, `zoom ${label} rest`, zoom)
      const zoomedBox = await requireBox(postCard, `postCard zoomed ${label}`)
      const zx = zoomedBox.x + zoomedBox.width / 2
      const zy = zoomedBox.y + zoomedBox.height / 2
      await page.mouse.move(zx, zy)
      await page.mouse.down()
      await page.mouse.move(zx + 16, zy - 8, { steps: 5 })
      await expect(postCard).toHaveAttribute('data-dragging', 'true')
      await assertFloatingCloneMatches(app, zoomedBox, `zoom ${label} small move`)
      const zoomedAfterSmall = await requireBox(postCard, `postCard small move ${label}`)
      expect(Math.abs(zoomedAfterSmall.y - zoomedBox.y)).toBeLessThanOrEqual(5)
      await page.keyboard.press('Escape')
      await expect(app.locator('[data-drag-floating="true"]')).toHaveCount(0)
      await assertCanvasGeometry(app, `zoom ${label} after escape`, zoom)
    }

    session.world.assertNoViolations()
  } finally {
    await closeOrchestratorStudio(session)
  }
})
