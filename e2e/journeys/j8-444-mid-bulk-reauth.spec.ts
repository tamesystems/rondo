import { expect, test, type FrameLocator } from '@playwright/test'
import { resolve } from 'node:path'

import { createWorld, type World } from '@tamesystems/e2e-world/testing'

// J8: HTTP 444 (session/token expiry) mid-bulk:
// 1. Pre-execution HTTP 444 on row 2 of a 3-row bulk import pauses dispatch immediately
//    (row 3 is never sent), opens re-authentication, preserves the paused StackSession across
//    same-operator re-auth, and resumes ONLY the known-unsent rows (rows 2 & 3) with ZERO resend
//    of row 1 — verified directly against World wireLog and F4211 rows.
// 2. Ambiguous expiry (HTTP 200 expired-token envelope after row 2 commits) settles row 2 to
//    operator reconciliation (blocking duplicate dispatch until attested), never auto-resumes
//    row 2, and allows row 3 to post cleanly after reconciliation.

const ROOT = resolve(process.cwd())
const STUDIO_DIST = resolve(ROOT, 'apps', 'studio', 'dist')
const PLAYER_DIST = resolve(ROOT, 'apps', 'player', 'dist')
const STACK_ID = 'e2e-j8-bulk-444'
const ADD_LINE_ORCH = '/jderest/orchestrator/ORCH_F4211_ADD_LINE'
const TOKEN_PATH = '/jderest/v2/tokenrequest'

function buildJ8BulkSpec(): Record<string, unknown> {
  return {
    version: 1,
    meta: {
      id: STACK_ID,
      title: 'J8 Bulk 444 Recovery',
      subtitle: '3-row F4211 bulk import with HTTP 444 re-auth recovery',
      targets: ['e1'],
    },
    orchestrations: {
      addOrderLine: {
        name: 'ORCH_F4211_ADD_LINE',
        label: 'Post F4211 lines',
        mode: 'mutation',
        inputFormat: 'inputs',
        confirmTitle: 'Confirm J8 bulk post',
        confirmMessage: 'Post the selected sales order lines into JD Edwards F4211?',
        confirmActionLabel: 'Post selected lines',
      },
    },
    initialState: {
      pendingLines: [
        { doco: '280801', litm: 'ITEM-J8-1', uorg: '2' },
        { doco: '280802', litm: 'ITEM-J8-2', uorg: '4' },
        { doco: '280803', litm: 'ITEM-J8-3', uorg: '6' },
      ],
    },
    initialCard: 'main',
    cards: [
      {
        id: 'main',
        title: 'Bulk 444 Order Import',
        blocks: [
          {
            kind: 'table',
            id: 'j8-bulk-table',
            title: 'J8 Pending lines',
            rowsPath: 'pendingLines',
            emptyMessage: 'No pending lines.',
            columns: [
              { key: 'doco', label: 'Order' },
              { key: 'litm', label: 'Item' },
              { key: 'uorg', label: 'Quantity' },
            ],
            bulkAction: {
              label: 'Post F4211 lines',
              binding: 'addOrderLine',
              rowKeyFields: ['doco', 'litm'],
              confirm: true,
              inputs: {
                F4211_DOCO: { $item: 'doco' },
                F4211_DCTO: 'SO',
                F4211_LITM: { $item: 'litm' },
                F4211_MCU: '00030',
                F4211_UORG: { $item: 'uorg' },
              },
            },
          },
        ],
      },
    ],
  }
}

async function connectStudioDirectAis(
  app: FrameLocator,
  world: World,
  options: { readonly reauthOnly?: boolean } = {},
): Promise<void> {
  const sinceAuth = world.wireLog.length
  if (!options.reauthOnly) {
    await app.getByRole('button', { name: 'Connect AIS' }).click()
  }
  const dialog = app.getByRole('dialog', { name: 'Connect Studio to JD Edwards AIS' })
  await expect(dialog).toBeVisible()
  if (!options.reauthOnly) {
    await dialog.getByLabel('AIS Server URL (HTTPS)').fill(world.origin)
    await dialog.getByLabel('JD Edwards User ID').fill('J8_OPERATOR')
    await dialog.getByLabel('Environment (Optional)').fill('JDV920')
    await dialog.getByLabel('Role (Optional)').fill('*ALL')
  }
  await dialog.getByLabel('Password').fill('secret-pass')
  await dialog.getByRole('button', { name: 'Connect to AIS' }).click()
  await world.waitForEvent('reply', (event) => event.path === TOKEN_PATH && event.status === 200, {
    sinceSeq: sinceAuth,
    timeoutMs: 10_000,
  })
  await expect(dialog).toHaveCount(0)
}

async function importAndOpenRunTab(app: FrameLocator): Promise<void> {
  const more = app.getByLabel('More Stack tools')
  await expect(more).toBeVisible()
  await more.click()
  await app.getByRole('button', { name: 'Import .stack.json' }).click()
  const dialog = app.getByRole('dialog', { name: /Import \.stack\.json/ })
  await expect(dialog).toBeVisible()
  await dialog.locator('input[type="file"]').setInputFiles({
    name: `${STACK_ID}.stack.json`,
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(buildJ8BulkSpec(), null, 2)),
  })
  await expect(dialog.getByText('Valid Stack')).toBeVisible()
  await dialog.getByRole('button', { name: 'Import Stack' }).click()
  await expect(app.getByText('Imported J8 Bulk 444 Recovery')).toBeVisible()
  if (await app.getByRole('button', { name: 'Import .stack.json' }).isVisible()) {
    await more.click()
  }
  await app.getByRole('tab', { name: 'Run' }).click()
}

function addLineAccepts(world: World) {
  return world.wireLog.filter((event) => event.kind === 'accept' && event.path === ADD_LINE_ORCH)
}

function addLineCommits(world: World) {
  return world.wireLog.filter(
    (event) =>
      event.kind === 'commit' &&
      event.path === ADD_LINE_ORCH &&
      event.commit?.resource === 'f4211-write',
  )
}

test('J8: HTTP 444 mid-bulk pauses immediately, triggers re-auth, and resumes only known-unsent rows with zero resend of row 1', async ({
  browser,
}) => {
  const world = await createWorld({
    dist: { studio: STUDIO_DIST, player: PLAYER_DIST },
    environment: 'JDV920',
    userId: 'J8_OPERATOR',
    role: '*ALL',
  })
  const context = await browser.newContext()
  try {
    const page = await context.newPage()
    const app = page.frameLocator('#e1-classic-page')
    await page.goto(
      world.jasUrl('studio', {
        environment: 'JDV920',
        userId: 'J8_OPERATOR',
        role: '*ALL',
      }),
    )

    await connectStudioDirectAis(app, world)
    await importAndOpenRunTab(app)

    // Arm HTTP 444 on row 2 (skipCount: 1 lets row 1 succeed cleanly; row 2 is rejected at the
    // AIS auth filter BEFORE execution; row 3 must never be dispatched).
    world.armFault({
      kind: 'http-status',
      path: ADD_LINE_ORCH,
      status: 444,
      body: { message: 'JAS session is invalid or expired (444).', status: 444 },
      skipCount: 1,
      times: 1,
    })

    const sinceBulk = world.wireLog.length
    await app.getByLabel('Select all visible rows in J8 Pending lines').check()
    await app.getByRole('button', { name: 'Post F4211 lines (3)' }).click()
    const confirmDialog = app.getByRole('dialog', { name: 'Confirm J8 bulk post' })
    await expect(confirmDialog).toBeVisible()
    await confirmDialog.getByRole('button', { name: 'Post selected lines' }).click()

    await world.waitForEvent(
      'reply',
      (event) => event.path === ADD_LINE_ORCH && event.status === 444,
      { sinceSeq: sinceBulk, timeoutMs: 10_000 },
    )

    // Re-auth modal opens automatically on HTTP 444 while dispatch is paused immediately.
    await expect(
      app.getByRole('dialog', { name: 'Connect Studio to JD Edwards AIS' }),
    ).toBeVisible()
    expect(world.state.f4211Rows().map((row) => row.doco)).toEqual(['280801'])
    expect(addLineAccepts(world)).toHaveLength(2)
    expect(addLineCommits(world)).toHaveLength(1)
    expect(
      addLineAccepts(world).some((event) => (event.bodySummary ?? '').includes('280803')),
      'Row 3 must never be dispatched once HTTP 444 pauses the batch',
    ).toBe(false)

    // Operator re-authenticates -> same-scope StackSession preserves the paused batch summary.
    await connectStudioDirectAis(app, world, { reauthOnly: true })
    await expect(app.getByText('Post F4211 lines paused before row 2 of 3')).toBeVisible()
    const retryButton = app.getByRole('button', { name: 'Retry failed rows (2)' })
    await expect(retryButton).toBeVisible()

    // Resume ONLY known-unsent rows (row 2 and row 3) — row 1 must NEVER be resent!
    const sinceResume = world.wireLog.length
    await retryButton.click()
    const resumeConfirm = app.getByRole('dialog', { name: 'Confirm J8 bulk post' })
    await expect(resumeConfirm).toBeVisible()
    await resumeConfirm.getByRole('button', { name: 'Post selected lines' }).click()
    await expect(app.getByText('Post F4211 lines completed')).toBeVisible()

    const resumedAccepts = addLineAccepts(world).filter((event) => event.seq > sinceResume)
    expect(resumedAccepts).toHaveLength(2)
    expect(
      resumedAccepts.some((event) => (event.bodySummary ?? '').includes('280801')),
      'Already-confirmed row 1 must never be resent during resume',
    ).toBe(false)
    expect(resumedAccepts.map((event) => event.bodySummary)).toEqual([
      expect.stringContaining('280802'),
      expect.stringContaining('280803'),
    ])
    expect(world.state.f4211Rows()).toEqual([
      { doco: '280801', dcto: 'SO', lnid: '1000', litm: 'ITEM-J8-1', mcu: '00030', uorg: '2' },
      { doco: '280802', dcto: 'SO', lnid: '2000', litm: 'ITEM-J8-2', mcu: '00030', uorg: '4' },
      { doco: '280803', dcto: 'SO', lnid: '3000', litm: 'ITEM-J8-3', mcu: '00030', uorg: '6' },
    ])
    expect(addLineCommits(world)).toHaveLength(3)
    world.assertNoViolations()
  } finally {
    await context.close()
    await world.close()
  }
})

test('J8 ambiguous expiry variant: post-commit expired-token reply settles row 2 to operator reconciliation without auto-resending', async ({
  browser,
}) => {
  const world = await createWorld({
    dist: { studio: STUDIO_DIST, player: PLAYER_DIST },
    environment: 'JDV920',
    userId: 'J8_OPERATOR',
    role: '*ALL',
  })
  const context = await browser.newContext()
  try {
    const page = await context.newPage()
    const app = page.frameLocator('#e1-classic-page')
    await page.goto(
      world.jasUrl('studio', {
        environment: 'JDV920',
        userId: 'J8_OPERATOR',
        role: '*ALL',
      }),
    )

    await connectStudioDirectAis(app, world)
    await importAndOpenRunTab(app)

    // Row 1 succeeds; Row 2 commits in F4211 and receives an HTTP 200 expired-token envelope
    // (ambiguous dispatch: 'sent' -> must settle to operator reconciliation, never auto-retry!).
    const row2Barrier = world.armBarrier({
      path: ADD_LINE_ORCH,
      phase: 'after-commit',
      skipCount: 1,
    })

    await app.getByLabel('Select all visible rows in J8 Pending lines').check()
    await app.getByRole('button', { name: 'Post F4211 lines (3)' }).click()
    const confirmDialog = app.getByRole('dialog', { name: 'Confirm J8 bulk post' })
    await expect(confirmDialog).toBeVisible()
    await confirmDialog.getByRole('button', { name: 'Post selected lines' }).click()

    const committedRow2 = await row2Barrier.waitEntered(10_000)
    expect(committedRow2.kind).toBe('commit')
    row2Barrier.release({
      status: 200,
      body: { message: 'Invalid token: session expired during response.' },
    })

    // Re-auth modal opens on expired-token reply; after re-auth, row 2 is gated behind
    // operator reconciliation (zero auto-retry button for the ambiguous row, row 3 never sent).
    await expect(
      app.getByRole('dialog', { name: 'Connect Studio to JD Edwards AIS' }),
    ).toBeVisible()
    await connectStudioDirectAis(app, world, { reauthOnly: true })

    await expect(app.getByText('Previous "Post F4211 lines" stopped at row 2 of 3')).toBeVisible()
    await expect(app.getByRole('button', { name: /Retry failed rows/ })).toHaveCount(0)
    expect(world.state.f4211Rows().map((row) => row.doco)).toEqual(['280801', '280802'])
    expect(addLineAccepts(world)).toHaveLength(2)

    // Negative control: attempting to post again before acknowledging row 2 is refused with 0 resend.
    await app.getByRole('button', { name: /^Post F4211 lines \(\d+\)$/ }).click()
    await expect(app.getByRole('dialog', { name: 'Confirm J8 bulk post' })).toHaveCount(0)
    expect(addLineAccepts(world)).toHaveLength(2)

    // Operator confirms row 2 in JD Edwards, then posts ONLY row 3 -> exact 3 rows, zero duplicates.
    await app.getByRole('button', { name: 'Confirmed in JD Edwards — clear notice' }).click()
    await expect(
      app.getByRole('button', { name: 'Confirmed in JD Edwards — clear notice' }),
    ).toHaveCount(0)
    await app.getByRole('button', { name: 'Clear' }).click()
    await app.getByLabel('Select row 3').check()
    const sinceRow3 = world.wireLog.length
    await app.getByRole('button', { name: 'Post F4211 lines (1)' }).click()
    const row3Confirm = app.getByRole('dialog', { name: 'Confirm J8 bulk post' })
    await expect(row3Confirm).toBeVisible()
    await row3Confirm.getByRole('button', { name: 'Post selected lines' }).click()
    await world.waitForEvent(
      'reply',
      (event) => event.path === ADD_LINE_ORCH && event.status === 200,
      { sinceSeq: sinceRow3, timeoutMs: 10_000 },
    )
    await expect(app.getByText('Post F4211 lines completed')).toBeVisible()

    expect(world.state.f4211Rows().map((row) => row.doco)).toEqual(['280801', '280802', '280803'])
    expect(addLineAccepts(world)).toHaveLength(3)
    expect(addLineCommits(world)).toHaveLength(3)
    world.assertNoViolations()
  } finally {
    await context.close()
    await world.close()
  }
})
