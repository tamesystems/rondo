import { expect, test, type FrameLocator, type Page } from '@playwright/test'
import { resolve } from 'node:path'

import { createWorld, type World } from '@tamesystems/e2e-world/testing'

// J10: Orchestrator Studio async reply race when switching orchestration documents:
// 1. Live Test (`Run live on JDV920`): HTTP reply for ORCH_CustomerLookup is held in flight
//    at a World barrier while the operator switches to ORCH_ItemAvailability. Releasing the
//    held reply with a distinctive sentinel proves ZERO stale result attaches to
//    ORCH_ItemAvailability. Negative control runs live test while staying on
//    ORCH_CustomerLookup and verifies the live result attaches cleanly.
// 2. Native Studio ZIP Export (`Export Studio ZIP`): HTTP ZIP reply for ORCH_CustomerLookup
//    is held in flight while the operator closes the dialog and switches to
//    ORCH_ItemAvailability. Releasing the held reply triggers ZERO download and ZERO stale
//    banner on ORCH_ItemAvailability; negative control staying on ORCH_ItemAvailability
//    downloads the ZIP and confirms completion.

const ROOT = resolve(process.cwd())
const STUDIO_DIST = resolve(ROOT, 'apps', 'studio', 'dist')
const PLAYER_DIST = resolve(ROOT, 'apps', 'player', 'dist')
const TOKEN_PATH = '/jderest/v2/tokenrequest'
const CUSTOMER_ORCH = '/jderest/orchestrator/ORCH_CustomerLookup'
const EXPORT_ZIP_PATH = '/jderest/studio/importexport/export/true'

function acceptedActionPaths(world: World, since: number): string[] {
  return world.wireLog
    .slice(since)
    .filter(
      (event) =>
        event.kind === 'accept' &&
        (event.path.startsWith('/jderest/orchestrator/') ||
          event.path.startsWith('/jderest/studio/importexport/')),
    )
    .map((event) => event.path)
}

async function openLiveOrchestratorStudio(page: Page, world: World): Promise<FrameLocator> {
  await page.goto(
    world.jasUrl('studio', {
      environment: 'JDV920',
      userId: 'J10_AUTHOR',
      role: '*ALL',
    }),
  )
  const app = page.frameLocator('#e1-classic-page')
  const sinceAuth = world.wireLog.length
  await app.getByRole('button', { name: 'Connect AIS' }).click()
  const dialog = app.getByRole('dialog', { name: 'Connect Studio to JD Edwards AIS' })
  await expect(dialog).toBeVisible()
  await dialog.getByLabel('AIS Server URL (HTTPS)').fill(world.origin)
  await dialog.getByLabel('JD Edwards User ID').fill('J10_AUTHOR')
  await dialog.getByLabel('Password').fill('secret-pass')
  await dialog.getByLabel('Environment (Optional)').fill('JDV920')
  await dialog.getByLabel('Role (Optional)').fill('*ALL')
  await dialog.getByRole('button', { name: 'Connect to AIS' }).click()
  await world.waitForEvent('reply', (event) => event.path === TOKEN_PATH && event.status === 200, {
    sinceSeq: sinceAuth,
    timeoutMs: 10_000,
  })
  await expect(dialog).toHaveCount(0)

  await app.getByRole('tab', { name: 'Orchestrations' }).click()
  await expect(app.getByRole('button', { name: /ORCH_CustomerLookup/ }).first()).toBeVisible()
  await expect(app.getByRole('button', { name: /ORCH_ItemAvailability/ }).first()).toBeVisible()
  return app
}

test('J10: live test reply held while switching orchestration document never attaches to the wrong draft, and succeeds when staying on same draft', async ({
  browser,
}) => {
  const world = await createWorld({
    dist: { studio: STUDIO_DIST, player: PLAYER_DIST },
    environment: 'JDV920',
    userId: 'J10_AUTHOR',
    role: '*ALL',
  })
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  try {
    const page = await context.newPage()
    const app = await openLiveOrchestratorStudio(page, world)

    // Select ORCH_CustomerLookup and open the Test tab.
    await app
      .getByRole('button', { name: /ORCH_CustomerLookup/ })
      .first()
      .click()
    await app.getByRole('tab', { name: 'Test' }).click()
    const runLiveBtn = app.getByRole('button', { name: 'Run live on JDV920' })
    await expect(runLiveBtn).toBeEnabled()

    // Hold the live test HTTP reply in flight while switching to ORCH_ItemAvailability.
    const sinceAction = world.wireLog.length
    const barrier = world.armBarrier({ path: CUSTOMER_ORCH, phase: 'before-reply' })
    await runLiveBtn.click()
    const entered = await barrier.waitEntered(10_000)
    expect(entered.path).toBe(CUSTOMER_ORCH)

    await app
      .getByRole('button', { name: /ORCH_ItemAvailability/ })
      .first()
      .click()
    await expect(app.getByText('ORCH_ItemAvailability').first()).toBeVisible()

    const sinceRelease = world.wireLog.length
    barrier.release({
      status: 200,
      body: {
        jde__status: 'SUCCESS',
        AlphaName: 'STALE_ORCH_A_SENTINEL_999',
        message: 'STALE_ORCH_A_SENTINEL_999',
      },
    })
    await world.waitForEvent(
      'reply',
      (event) => event.path === CUSTOMER_ORCH && event.status === 200,
      { sinceSeq: sinceRelease, timeoutMs: 10_000 },
    )

    // Switch to Test tab on ORCH_ItemAvailability and verify ZERO stale result attached.
    await app.getByRole('tab', { name: 'Test' }).click()
    await expect(app.getByRole('button', { name: 'Run live on JDV920' })).toBeEnabled()
    await expect(app.getByText(/STALE_ORCH_A_SENTINEL_999/)).toHaveCount(0)
    await expect(app.getByText(/AIS returned SUCCESS for ORCH_CustomerLookup/)).toHaveCount(0)

    expect(acceptedActionPaths(world, sinceAction)).toEqual([CUSTOMER_ORCH])

    // Negative control: stay on ORCH_CustomerLookup and run live test -> result DOES attach.
    await app
      .getByRole('button', { name: /ORCH_CustomerLookup/ })
      .first()
      .click()
    await app.getByRole('tab', { name: 'Test' }).click()
    const sinceSameDraft = world.wireLog.length
    await app.getByRole('button', { name: 'Run live on JDV920' }).click()
    await world.waitForEvent(
      'reply',
      (event) => event.path === CUSTOMER_ORCH && event.status === 200,
      { sinceSeq: sinceSameDraft, timeoutMs: 10_000 },
    )
    await expect(app.getByText('AIS returned SUCCESS for ORCH_CustomerLookup')).toBeVisible()
    expect(acceptedActionPaths(world, sinceAction)).toEqual([CUSTOMER_ORCH, CUSTOMER_ORCH])
    world.assertNoViolations()
  } finally {
    await context.close()
    await world.close()
  }
})

test('J10 Studio ZIP export race: held export reply discarded on document switch, and downloads cleanly when staying on same draft', async ({
  browser,
}) => {
  const world = await createWorld({
    dist: { studio: STUDIO_DIST, player: PLAYER_DIST },
    environment: 'JDV920',
    userId: 'J10_AUTHOR',
    role: '*ALL',
  })
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    acceptDownloads: true,
  })
  try {
    const page = await context.newPage()
    const downloads: string[] = []
    page.on('download', (download) => {
      downloads.push(download.suggestedFilename())
    })
    const app = await openLiveOrchestratorStudio(page, world)

    // Start Studio ZIP export on ORCH_CustomerLookup while holding the HTTP ZIP reply.
    await app
      .getByRole('button', { name: /ORCH_CustomerLookup/ })
      .first()
      .click()
    await app.getByRole('button', { name: 'Lifecycle and publishing' }).click()
    const modal = app.getByRole('dialog')
    await expect(modal).toBeVisible()
    await modal.getByRole('button', { name: 'Studio ZIP' }).click()

    const sinceAction = world.wireLog.length
    const exportBarrier = world.armBarrier({ path: EXPORT_ZIP_PATH, phase: 'before-reply' })
    await modal.getByRole('button', { name: 'Export Studio ZIP' }).click()
    const entered = await exportBarrier.waitEntered(10_000)
    expect(entered.path).toBe(EXPORT_ZIP_PATH)

    // Close modal and switch to ORCH_ItemAvailability while the ZIP export is still in flight.
    await modal.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(modal).toHaveCount(0)
    await app
      .getByRole('button', { name: /ORCH_ItemAvailability/ })
      .first()
      .click()

    const sinceRelease = world.wireLog.length
    exportBarrier.release()
    await world.waitForEvent(
      'reply',
      (event) => event.path === EXPORT_ZIP_PATH && event.status === 200,
      { sinceSeq: sinceRelease, timeoutMs: 10_000 },
    )

    // Re-open Lifecycle -> Studio ZIP on ORCH_ItemAvailability: zero stale download or notice.
    await app.getByRole('button', { name: 'Lifecycle and publishing' }).click()
    await expect(modal).toBeVisible()
    await modal.getByRole('button', { name: 'Studio ZIP' }).click()
    expect(downloads).toEqual([])
    await expect(modal.getByText('Started the Studio ZIP download')).toHaveCount(0)

    expect(acceptedActionPaths(world, sinceAction)).toEqual([EXPORT_ZIP_PATH])

    // Negative control: stay on ORCH_ItemAvailability -> Export Studio ZIP downloads cleanly.
    const downloadPromise = page.waitForEvent('download')
    await modal.getByRole('button', { name: 'Export Studio ZIP' }).click()
    const download = await downloadPromise
    expect(download.suggestedFilename()).toBe('ORCH_260101004.zip')
    await expect(modal.getByText('Started the Studio ZIP download')).toBeVisible()
    expect(acceptedActionPaths(world, sinceAction)).toEqual([EXPORT_ZIP_PATH, EXPORT_ZIP_PATH])
    world.assertNoViolations()
  } finally {
    await context.close()
    await world.close()
  }
})
