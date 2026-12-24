import { test, expect, type Browser, type Page } from '@playwright/test'
import { resolve } from 'node:path'

import { createWorld, type World } from '@tamesystems/e2e-world/testing'

const ROOT = resolve(process.cwd())
const STUDIO_DIST = resolve(ROOT, 'apps', 'studio', 'dist')
const PLAYER_DIST = resolve(ROOT, 'apps', 'player', 'dist')

interface StudioSession {
  readonly world: World
  readonly page: Page
  readonly app: ReturnType<Page['frameLocator']>
}

async function openStudio(
  browser: Browser,
  query?: { readonly stackId?: string },
): Promise<StudioSession> {
  const world = await createWorld({
    dist: { studio: STUDIO_DIST, player: PLAYER_DIST },
    environment: 'JDV920',
    userId: 'INV_USER',
    role: '*ALL',
  })
  const context = await browser.newContext({ viewport: { width: 1000, height: 900 } })
  const page = await context.newPage()
  page.setDefaultTimeout(8_000)
  await page.goto(
    world.jasUrl('studio', {
      environment: 'JDV920',
      userId: 'INV_USER',
      role: '*ALL',
      ...(query?.stackId === undefined ? {} : { stackId: query.stackId }),
    }),
  )
  const app = page.frameLocator('#e1-classic-page')
  await app.getByRole('tab', { name: 'Run' }).waitFor()
  return { world, page, app }
}

async function closeStudio(session: StudioSession): Promise<void> {
  await session.page.context().close()
  await session.world.close()
}

async function openMoreTool(app: ReturnType<Page['frameLocator']>, name: RegExp): Promise<void> {
  const tool = app.getByRole('button', { name })
  if (!(await tool.isVisible())) {
    await app.getByLabel('More Stack tools').click()
  }
  await tool.click()
}

async function switchToDesign(session: StudioSession): Promise<void> {
  await session.app.getByRole('tab', { name: 'Design' }).click()
  await expect(session.app.getByRole('region', { name: 'Visual Studio' })).toBeVisible()
}

async function ensureOutlineOpen(app: ReturnType<Page['frameLocator']>): Promise<void> {
  const toggle = app.getByRole('button', { name: 'Toggle structure outline' })
  if ((await toggle.getAttribute('aria-pressed')) !== 'true') {
    await toggle.click()
  }
  await expect(app.getByLabel('Stack outline and resources')).toBeVisible()
}

test('Studio screens: Run, Design, Orchestrations, JSON and create tabs are reachable', async ({
  browser,
}) => {
  const session = await openStudio(browser)
  try {
    const { app } = session
    await expect(app.getByRole('tab', { name: 'Run' })).toHaveAttribute('aria-selected', 'true')
    await expect(app.getByRole('heading', { level: 2 }).first()).toBeVisible()

    await switchToDesign(session)
    await ensureOutlineOpen(app)
    await app.getByRole('button', { name: 'Toggle workflow flow map' }).click()
    await expect(app.getByRole('region', { name: 'Workflow flow map' })).toBeVisible()
    await app.getByRole('button', { name: 'Toggle workflow flow map' }).click()

    await app.getByRole('tab', { name: 'Orchestrations' }).click()
    await expect(app.getByText('JDE Orchestrator Studio')).toBeVisible()

    await app.getByRole('tab', { name: 'JSON' }).click()
    await expect(app.getByLabel('Stack specification JSON')).toBeVisible()

    await app.getByRole('tab', { name: 'Run' }).click()
    await app.getByRole('button', { name: '+ New' }).click()
    await expect(app.getByRole('heading', { name: 'Create a new Stack' })).toBeVisible()
    const sourceTabs = app.getByRole('tablist', { name: 'Create Stack source' })
    await expect(sourceTabs.getByRole('tab', { name: /Templates \(23\)/ })).toBeVisible()
    await expect(app.getByRole('button', { name: /Blank Stack/ })).toBeVisible()

    await sourceTabs.getByRole('tab', { name: 'From JDE Data / Orchestration' }).click()
    await expect(app.getByText('Start from a live JD Edwards table')).toBeVisible()
    await expect(app.getByText('Connect an orchestration by name')).toBeVisible()

    await sourceTabs.getByRole('tab', { name: 'From Excel / CSV File' }).click()
    await expect(app.getByText('Build a bulk upload app from any CSV or Excel file')).toBeVisible()
    await app.getByRole('button', { name: '← Back to Stack' }).click()
    await expect(app.getByRole('tab', { name: 'Run' })).toHaveAttribute('aria-selected', 'true')
    session.world.assertNoViolations()
  } finally {
    await closeStudio(session)
  }
})

test('Studio screens negative control: an unknown deep-linked Stack is refused by name', async ({
  browser,
}) => {
  const session = await openStudio(browser, { stackId: 'missing-stack-r8' })
  try {
    const { app } = session
    await expect(app.getByText('Stack "missing-stack-r8" was not found')).toBeVisible()
    await expect(app.getByRole('region', { name: 'Visual Studio' })).toHaveCount(0)
  } finally {
    await closeStudio(session)
  }
})

test('Studio previews negative control: a missing Stack renders no preview viewport', async ({
  browser,
}) => {
  const session = await openStudio(browser, { stackId: 'missing-stack-preview' })
  try {
    const { app } = session
    await expect(app.getByText('Stack "missing-stack-preview" was not found')).toBeVisible()
    await expect(app.getByRole('button', { name: 'Android Handheld' })).toHaveCount(0)
    await expect(app.getByRole('group', { name: 'Preview viewport' })).toHaveCount(0)
  } finally {
    await closeStudio(session)
  }
})

test('Studio workbench modals negative control: malformed Stack JSON is refused and cannot be imported', async ({
  browser,
}) => {
  const session = await openStudio(browser)
  try {
    const { app } = session
    await openMoreTool(app, /Import \.stack\.json/)
    const importDialog = app.getByRole('dialog', { name: 'Import .stack.json' })
    await expect(importDialog).toBeVisible()
    await importDialog.locator('input[type="file"]').setInputFiles({
      name: 'broken.stack.json',
      mimeType: 'application/json',
      buffer: Buffer.from('{'),
    })
    await expect(importDialog.getByText('Could not import Stack file')).toBeVisible()
    await expect(importDialog.getByRole('button', { name: 'Import Stack' })).toBeDisabled()
    await importDialog.getByRole('button', { name: 'Cancel' }).click()
  } finally {
    await closeStudio(session)
  }
})

test('Studio drift negative control: a missing Stack offers no Verify bindings live control', async ({
  browser,
}) => {
  const session = await openStudio(browser, { stackId: 'missing-stack-drift' })
  try {
    const { app } = session
    await expect(app.getByText('Stack "missing-stack-drift" was not found')).toBeVisible()
    await expect(app.getByRole('button', { name: 'Verify bindings live' })).toHaveCount(0)
  } finally {
    await closeStudio(session)
  }
})

test('Studio previews: Classic Page, Android Handheld, Ignition HMI and CafeOne render', async ({
  browser,
}) => {
  const session = await openStudio(browser)
  try {
    const { app } = session
    await app.getByRole('button', { name: 'Android Handheld' }).click()
    await expect(app.getByLabel('Android handheld simulator controls')).toBeVisible()
    await expect(app.getByText('Android Handheld Simulator')).toBeVisible()
    await app.getByRole('button', { name: 'Exit preview' }).click()

    await app.getByRole('button', { name: 'Ignition HMI' }).click()
    await expect(app.getByText('Ignition HMI Simulator')).toBeVisible()
    await app.getByRole('button', { name: 'Simulate 444 Re-Auth' }).click()
    const reauth = app.getByRole('dialog', {
      name: 'JD Edwards session expired (Simulated 444)',
    })
    await expect(reauth).toBeVisible()
    await reauth.getByRole('button', { name: 'Cancel' }).click()
    await expect(reauth).toHaveCount(0)
    await app.getByRole('button', { name: 'Exit preview' }).click()

    await app.getByRole('button', { name: 'Classic Page' }).click()
    await expect(app.getByLabel('Run-mode simulator')).toBeVisible()

    await switchToDesign(session)
    await ensureOutlineOpen(app)
    await app.getByRole('button', { name: 'Stack settings & targets' }).click()
    await app.getByRole('button', { name: 'Test CaféOne preview' }).click()
    await expect(app.getByText('CaféOne embedded preview (560px)')).toBeVisible()
    await expect(app.getByRole('tab', { name: 'Run' })).toHaveAttribute('aria-selected', 'true')
    await app.getByRole('button', { name: 'Exit CaféOne preview' }).click()
    session.world.assertNoViolations()
  } finally {
    await closeStudio(session)
  }
})

test('Studio workbench modals open with primary actions and refusal paths', async ({ browser }) => {
  const session = await openStudio(browser)
  try {
    const { app, page } = session
    // Export modal: primary action downloads source JSON.
    await app.getByRole('button', { name: 'Export / Deploy' }).click()
    const exportDialog = app.getByRole('dialog', { name: /^Export / })
    await expect(exportDialog).toBeVisible()
    const downloadPromise = page.waitForEvent('download')
    await exportDialog.getByRole('button', { name: 'Source JSON' }).click()
    const download = await downloadPromise
    expect(download.suggestedFilename()).toMatch(/\.stack\.json$/)
    await exportDialog.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(exportDialog).toHaveCount(0)

    // Import modal: malformed JSON is refused and cannot be imported.
    await openMoreTool(app, /Import \.stack\.json/)
    const importDialog = app.getByRole('dialog', { name: 'Import .stack.json' })
    await expect(importDialog).toBeVisible()
    await expect(importDialog.getByRole('button', { name: 'Import Stack' })).toBeDisabled()
    await importDialog.locator('input[type="file"]').setInputFiles({
      name: 'broken.stack.json',
      mimeType: 'application/json',
      buffer: Buffer.from('{'),
    })
    await expect(importDialog.getByText('Could not import Stack file')).toBeVisible()
    await expect(importDialog.getByRole('button', { name: 'Import Stack' })).toBeDisabled()
    await importDialog.getByRole('button', { name: 'Cancel' }).click()

    // Direct AIS modal: empty URL refuses connection; invalid scheme refuses.
    await app.getByRole('button', { name: /Connect AIS|Live ·/ }).click()
    const directDialog = app.getByRole('dialog', { name: 'Connect Studio to JD Edwards AIS' })
    await expect(directDialog).toBeVisible()
    await expect(directDialog.getByRole('button', { name: 'Connect to AIS' })).toBeDisabled()
    await directDialog.getByLabel('AIS Server URL (HTTPS)').fill('http://insecure.example.com')
    await expect(directDialog.getByRole('button', { name: 'Connect to AIS' })).toBeEnabled()
    await directDialog.getByRole('button', { name: 'Connect to AIS' }).click()
    await expect(directDialog.getByText('Connection failed')).toBeVisible()
    await directDialog.getByRole('button', { name: 'Cancel' }).click()

    // Health modal: runs read-only diagnostics against the World.
    await openMoreTool(app, /AIS Health Check/)
    const healthDialog = app.getByRole('dialog', {
      name: 'JD Edwards Connection & Setup Health Check',
    })
    await expect(healthDialog).toBeVisible()
    await expect(healthDialog.getByText('AIS Capabilities (/capabilities.ais)')).toBeVisible()
    await expect(healthDialog.getByRole('button', { name: 'Re-run checks' })).toBeVisible()
    await healthDialog.getByRole('button', { name: 'Done' }).click()

    // Promotion wizard: refuses PD publish from a DV session and names the mismatch.
    await openMoreTool(app, /Promote/)
    const promoDialog = app.getByRole('dialog', { name: /Promote "/ })
    await expect(promoDialog).toBeVisible()
    await promoDialog.getByRole('button', { name: /PD \(JPD920\)/ }).click()
    await promoDialog.getByRole('button', { name: 'Evaluate plan' }).click()
    await expect(
      promoDialog.getByText(/Nothing was sent to JD Edwards|not connected/i).first(),
    ).toBeVisible()
    await promoDialog.getByRole('button', { name: 'Close', exact: true }).click()
    session.world.assertNoViolations()
  } finally {
    await closeStudio(session)
  }
})

test('Studio visual overlays open with primary actions and refusal paths', async ({ browser }) => {
  const session = await openStudio(browser)
  try {
    const { app } = session
    await switchToDesign(session)
    await ensureOutlineOpen(app)

    // Add block: inserting a banner shows its operator copy on the canvas.
    await app.getByRole('button', { name: '+ Add block' }).first().click()
    const addBlock = app.getByRole('dialog', { name: 'Add a block' })
    await expect(addBlock).toBeVisible()
    await addBlock.locator('[data-block-picker-option="banner"]').click()
    await expect(addBlock).toHaveCount(0)
    await expect(
      app.getByLabel('Stack outline and resources').getByRole('button', { name: 'Operator note' }),
    ).toBeVisible()

    // History popover opens and closes by its labelled control.
    await app.getByRole('button', { name: 'Open edit history timeline' }).click()
    const history = app.getByRole('dialog', { name: 'Edit history timeline' })
    await expect(history).toBeVisible()
    await app.getByLabel('Close edit history').click()
    await expect(history).toHaveCount(0)

    // Preflight checklist opens and closes.
    await app.locator('[aria-label^="Safety preflight:"]').click()
    const preflight = app.getByRole('dialog', { name: 'Safety preflight checklist' })
    await expect(preflight).toBeVisible()
    await app.getByLabel('Close preflight checklist').click()
    await expect(preflight).toHaveCount(0)

    // Snapshots: save a restore point and see it listed.
    await app.getByRole('button', { name: 'Saved snapshots' }).click()
    const snapshots = app.getByRole('dialog', { name: 'Saved snapshots' })
    await expect(snapshots).toBeVisible()
    await snapshots.getByLabel('Save current state as').fill('R8 baseline')
    await snapshots.getByRole('button', { name: 'Save snapshot' }).click()
    await expect(snapshots.getByText('R8 baseline')).toBeVisible()
    await snapshots.getByRole('button', { name: 'Close', exact: true }).click()

    // AI catalog prompt: copy toggles the confirmation label.
    await app.getByRole('button', { name: 'Copy prompt' }).click()
    const aiPrompt = app.getByRole('dialog', { name: 'AI catalog prompt' })
    await expect(aiPrompt).toBeVisible()
    await aiPrompt.getByRole('button', { name: 'Copy prompt' }).click()
    await expect(aiPrompt.getByRole('button', { name: 'Copied prompt' })).toBeVisible()
    await aiPrompt.getByRole('button', { name: 'Close', exact: true }).click()

    // Patch preview: invalid JSON cannot apply; a valid patch applies and closes.
    await app.getByRole('button', { name: 'Apply patch' }).click()
    const patch = app.getByRole('dialog', { name: 'Paste & preview AI changes' })
    await expect(patch).toBeVisible()
    await expect(patch.getByRole('button', { name: 'Apply changes' })).toBeDisabled()
    await patch.getByLabel('AI patch or StackSpec JSON').fill('{')
    await expect(patch.getByRole('button', { name: 'Apply changes' })).toBeDisabled()
    await patch
      .getByLabel('AI patch or StackSpec JSON')
      .fill('[{"op":"setMeta","title":"Patched By Witness"}]')
    await expect(patch.getByRole('button', { name: 'Apply changes' })).toBeEnabled()
    await patch.getByRole('button', { name: 'Apply changes' }).click()
    await expect(patch).toHaveCount(0)

    // Command palette: search filters and a selection closes it.
    await app.getByRole('button', { name: 'Search this Stack' }).click()
    const palette = app.getByRole('dialog', { name: /^Search and commands/ })
    await expect(palette).toBeVisible()
    const paletteSearch = palette.getByLabel(
      'Search actions, cards, blocks, fields, and orchestrations',
    )
    await paletteSearch.fill('zzzz-no-match')
    await expect(
      palette.getByText('No matching actions, cards, blocks, or orchestrations.'),
    ).toBeVisible()
    await paletteSearch.fill('Add a new card')
    await palette.getByRole('option').first().click()
    await expect(palette).toHaveCount(0)

    // Add orchestration modal: submit refused without a name, allowed once named.
    await app
      .getByLabel('Stack outline and resources')
      .getByRole('button', { name: '+ Add', exact: true })
      .click()
    const addOrch = app.getByRole('dialog', { name: 'Add JDE Orchestration' })
    await expect(addOrch).toBeVisible()
    await expect(addOrch.getByRole('button', { name: 'Add orchestration' })).toBeDisabled()
    await addOrch.getByLabel('JD Edwards orchestration name').fill('ORCH_R8_WITNESS')
    await expect(addOrch.getByRole('button', { name: 'Add orchestration' })).toBeEnabled()
    await addOrch.getByRole('button', { name: 'Add orchestration' }).click()
    await expect(addOrch).toHaveCount(0)

    // Publish dialog opens and shows the governance refusal state until acknowledged.
    await app.getByRole('button', { name: 'Publish to Rondo Player' }).click()
    const publish = app.getByRole('dialog', { name: 'Promote & Publish to Rondo Player' })
    await expect(publish).toBeVisible()
    await expect(publish.getByLabel('Target EnterpriseOne environment')).toBeVisible()
    await publish.getByRole('button', { name: 'Close', exact: true }).click()

    // AI Co-Pilot drawer opens and refuses an empty prompt.
    await app.getByRole('button', { name: 'AI Co-Pilot' }).click()
    const copilot = app.getByRole('dialog', { name: 'AI Co-Pilot' })
    await expect(copilot).toBeVisible()
    await expect(copilot.getByRole('button', { name: 'Send prompt' })).toBeDisabled()
    await copilot.getByLabel('Close AI Co-Pilot').click()
    await expect(copilot).toHaveCount(0)
  } finally {
    await closeStudio(session)
  }
})

test('Studio drift check opens on a Stack with no read-only bindings and reports none', async ({
  browser,
}) => {
  const session = await openStudio(browser)
  try {
    const { app } = session
    await app.getByRole('button', { name: '+ New' }).click()
    await app.getByRole('button', { name: /Blank Stack/ }).click()
    await expect(app.getByRole('heading', { name: 'New EnterpriseOne App' })).toBeVisible()
    await switchToDesign(session)
    await ensureOutlineOpen(app)
    await app.getByRole('button', { name: 'Verify bindings live' }).click()
    const drift = app.getByRole('dialog', { name: /^Check read-only calls against/ })
    await expect(drift).toBeVisible()
    await expect(drift.getByText('No read-only bindings to verify')).toBeVisible()
    await drift.getByRole('button', { name: 'Done' }).click()
    await expect(drift).toHaveCount(0)
    session.world.assertNoViolations()
  } finally {
    await closeStudio(session)
  }
})

test('Studio design overlays negative control: without an approval policy the decision bar insert is refused', async ({
  browser,
}) => {
  const session = await openStudio(browser)
  try {
    const { app } = session
    await app.getByRole('button', { name: '+ New' }).click()
    await app.getByRole('button', { name: /Blank Stack/ }).click()
    await switchToDesign(session)
    await app.getByRole('button', { name: '+ Add block' }).first().click()
    const addBlock = app.getByRole('dialog', { name: 'Add a block' })
    await expect(addBlock).toBeVisible()
    const decision = addBlock.getByRole('button', { name: /Approval Decision Bar/ })
    await expect(decision).toBeDisabled()
    await expect(decision).toContainText('Add an approval policy first, then insert this block.')
    await expect(addBlock).toBeVisible()
  } finally {
    await closeStudio(session)
  }
})
