import { chromium, expect, test, type FrameLocator } from '@playwright/test'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { createWorld, type World } from '@tamesystems/e2e-world/testing'

// J6: Bulk import with a renderer crash (CDP Page.crash) AND a whole-process-death variant
// on a persistent Chromium profile (`launchPersistentContext` on tmpfs `/dev/shm`) after
// World accepts and commits row 1 while the HTTP reply is still held in flight.
// Recovery must surface the interrupted batch ledger and block duplicate execution with ZERO
// resend of the already-accepted row, verified directly against World wireLog and F4211 rows.

const ROOT = resolve(process.cwd())
const STUDIO_DIST = resolve(ROOT, 'apps', 'studio', 'dist')
const PLAYER_DIST = resolve(ROOT, 'apps', 'player', 'dist')
const STACK_ID = 'e2e-j6-bulk-crash'
const ADD_LINE_ORCH = '/jderest/orchestrator/ORCH_F4211_ADD_LINE'

function findChromeExecutable(): string | undefined {
  const candidates = [
    process.env['CHROME_PATH'],
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    chromium.executablePath(),
  ].filter((value): value is string => typeof value === 'string' && value !== '')
  return candidates.find((candidate) => existsSync(candidate))
}

function createTmpfsProfileDir(): string {
  const base = existsSync('/dev/shm') ? '/dev/shm' : tmpdir()
  return mkdtempSync(join(base, 'rondo-j6-profile-'))
}

function buildJ6BulkSpec(): Record<string, unknown> {
  return {
    version: 1,
    meta: {
      id: STACK_ID,
      title: 'J6 Bulk Order Import',
      subtitle: 'Bulk F4211 import with crash-recovery ledger',
      targets: ['e1'],
    },
    orchestrations: {
      addOrderLine: {
        name: 'ORCH_F4211_ADD_LINE',
        label: 'Post F4211 lines',
        mode: 'mutation',
        inputFormat: 'inputs',
        confirmTitle: 'Confirm bulk F4211 post',
        confirmMessage: 'Post the selected sales order lines into JD Edwards F4211?',
        confirmActionLabel: 'Post selected lines',
      },
    },
    initialState: {
      pendingLines: [
        { doco: '260601', litm: 'ITEM-J6-A', uorg: '5' },
        { doco: '260602', litm: 'ITEM-J6-B', uorg: '8' },
      ],
    },
    initialCard: 'main',
    cards: [
      {
        id: 'main',
        title: 'Bulk Order Import',
        blocks: [
          {
            kind: 'table',
            id: 'bulk-lines-table',
            title: 'Pending F4211 lines',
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

async function startJ6World(): Promise<World> {
  const world = await createWorld({
    dist: { studio: STUDIO_DIST, player: PLAYER_DIST },
    environment: 'JDV920',
    userId: 'J6_OPERATOR',
    role: '*ALL',
  })
  world.state.seedPublishedStack({
    stackId: STACK_ID,
    title: 'J6 Bulk Order Import',
    subtitle: 'Bulk F4211 import with crash-recovery ledger',
    category: 'Sales',
    role: '*ALL',
    mode: 'MUTATION',
    status: 'PUBLISHED',
    version: '1.0.0',
    specBytes: JSON.stringify(buildJ6BulkSpec()),
  })
  return world
}

function addLineAcceptCount(world: World): number {
  return world.wireLog.filter((event) => event.kind === 'accept' && event.path === ADD_LINE_ORCH)
    .length
}

function addLineCommitCount(world: World): number {
  return world.wireLog.filter(
    (event) =>
      event.kind === 'commit' &&
      event.path === ADD_LINE_ORCH &&
      event.commit?.resource === 'f4211-write',
  ).length
}

async function startBulkSubmitAllRows(app: FrameLocator): Promise<void> {
  const selectAll = app.getByLabel('Select all visible rows in Pending F4211 lines')
  await expect(selectAll).toBeVisible()
  await selectAll.check()
  await app.getByRole('button', { name: 'Post F4211 lines (2)' }).click()
  const confirmDialog = app.getByRole('dialog', { name: 'Confirm bulk F4211 post' })
  await expect(confirmDialog).toBeVisible()
  await confirmDialog.getByRole('button', { name: 'Post selected lines' }).click()
}

async function verifyRecoveredBlockedThenClear(app: FrameLocator, world: World): Promise<void> {
  await expect(
    app.getByText(
      /Previous "Post F4211 lines" (?:was interrupted \(1 of 2 rows processed\)|stopped at row 1 of 2)/,
    ),
  ).toBeVisible()
  // Negative control: while the interrupted bulk ledger is unacknowledged, attempting to run
  // the batch again must stay fail-closed before confirmation with ZERO resend of row 1.
  const row1 = app.getByLabel('Select row 1')
  if (!(await row1.isChecked())) {
    await row1.check()
  }
  await app.getByRole('button', { name: /^Post F4211 lines \(\d+\)$/ }).click()
  await expect(app.getByRole('dialog', { name: 'Confirm bulk F4211 post' })).toHaveCount(0)
  expect(addLineAcceptCount(world)).toBe(1)
  expect(addLineCommitCount(world)).toBe(1)
  expect(world.state.f4211Rows()).toHaveLength(1)

  // Operator attests row 1 posted in JD Edwards -> clears notice with ZERO resend.
  await app.getByRole('button', { name: 'Confirmed in JD Edwards — clear notice' }).click()
  await expect(
    app.getByRole('button', { name: 'Confirmed in JD Edwards — clear notice' }),
  ).toHaveCount(0)
  expect(addLineAcceptCount(world)).toBe(1)
  expect(addLineCommitCount(world)).toBe(1)
  expect(world.state.f4211Rows()).toHaveLength(1)
}

test('J6: renderer crash after bulk row 1 accept recovers without resending row 1 and lets row 2 post cleanly', async ({
  browser,
}) => {
  const world = await startJ6World()
  const context = await browser.newContext()
  try {
    const playerUrl = world.jasUrl('player', {
      environment: 'JDV920',
      userId: 'J6_OPERATOR',
      role: '*ALL',
      stackId: STACK_ID,
    })
    const page = await context.newPage()
    const app = page.frameLocator('#e1-classic-page')
    await page.goto(playerUrl)

    const barrier = world.armBarrier({ path: ADD_LINE_ORCH, phase: 'after-commit' })
    await startBulkSubmitAllRows(app)
    const committed = await barrier.waitEntered(10_000)
    expect(committed.kind).toBe('commit')
    expect(world.state.f4211Rows().map((row) => row.doco)).toEqual(['260601'])
    expect(addLineAcceptCount(world)).toBe(1)

    // Crash the Chromium renderer process while row 1's HTTP reply is still held in flight.
    const cdp = await context.newCDPSession(page)
    const crashed = page.waitForEvent('crash')
    void cdp.send('Page.crash').catch(() => undefined)
    await crashed
    barrier.release({ drop: true })
    await page.close({ runBeforeUnload: false }).catch(() => undefined)

    // Reopen in the same BrowserContext: IndexedDB ledger must surface recovery with zero resend.
    const recoveredPage = await context.newPage()
    const recoveredApp = recoveredPage.frameLocator('#e1-classic-page')
    await recoveredPage.goto(playerUrl)
    await verifyRecoveredBlockedThenClear(recoveredApp, world)

    // Uncheck row 1 and post ONLY the unsent row 2 -> exact 2 distinct F4211 rows, zero duplicates.
    const row1 = recoveredApp.getByLabel('Select row 1')
    if (await row1.isChecked()) {
      await row1.uncheck()
    }
    await recoveredApp.getByLabel('Select row 2').check()
    const sinceRow2 = world.wireLog.length
    await recoveredApp.getByRole('button', { name: 'Post F4211 lines (1)' }).click()
    const row2Dialog = recoveredApp.getByRole('dialog', { name: 'Confirm bulk F4211 post' })
    await expect(row2Dialog).toBeVisible()
    await row2Dialog.getByRole('button', { name: 'Post selected lines' }).click()
    await world.waitForEvent(
      'reply',
      (event) => event.path === ADD_LINE_ORCH && event.status === 200,
      { sinceSeq: sinceRow2, timeoutMs: 10_000 },
    )
    await expect(recoveredApp.getByText('Post F4211 lines completed')).toBeVisible()

    expect(world.state.f4211Rows()).toEqual([
      { doco: '260601', dcto: 'SO', lnid: '1000', litm: 'ITEM-J6-A', mcu: '00030', uorg: '5' },
      { doco: '260602', dcto: 'SO', lnid: '2000', litm: 'ITEM-J6-B', mcu: '00030', uorg: '8' },
    ])
    expect(addLineAcceptCount(world)).toBe(2)
    expect(addLineCommitCount(world)).toBe(2)
    world.assertNoViolations()
  } finally {
    await context.close()
    await world.close()
  }
})

test('J6 process-death variant: persistent Chromium profile survives whole-process kill after row 1 accept with zero resend', async () => {
  const world = await startJ6World()
  const profileDir = createTmpfsProfileDir()
  const executablePath = findChromeExecutable()
  const launchOpts = {
    headless: true,
    viewport: { width: 1000, height: 900 },
    ...(executablePath === undefined ? {} : { executablePath }),
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  }
  const playerUrl = world.jasUrl('player', {
    environment: 'JDV920',
    userId: 'J6_OPERATOR',
    role: '*ALL',
    stackId: STACK_ID,
  })
  let context1: Awaited<ReturnType<typeof chromium.launchPersistentContext>> | undefined
  let context2: Awaited<ReturnType<typeof chromium.launchPersistentContext>> | undefined
  try {
    context1 = await chromium.launchPersistentContext(profileDir, launchOpts)
    const page1 = context1.pages()[0] ?? (await context1.newPage())
    const app1 = page1.frameLocator('#e1-classic-page')
    await page1.goto(playerUrl)

    const barrier = world.armBarrier({ path: ADD_LINE_ORCH, phase: 'after-commit' })
    await startBulkSubmitAllRows(app1)
    const committed = await barrier.waitEntered(10_000)
    expect(committed.kind).toBe('commit')
    expect(world.state.f4211Rows().map((row) => row.doco)).toEqual(['260601'])
    expect(addLineAcceptCount(world)).toBe(1)

    // Terminate the entire browser process while the reply is held in flight.
    await context1.close()
    context1 = undefined
    barrier.release({ drop: true })

    // Launch a brand-new Chromium process against the SAME persistent profile directory.
    context2 = await chromium.launchPersistentContext(profileDir, launchOpts)
    const page2 = context2.pages()[0] ?? (await context2.newPage())
    const app2 = page2.frameLocator('#e1-classic-page')
    await page2.goto(playerUrl)

    await verifyRecoveredBlockedThenClear(app2, world)
    expect(world.state.f4211Rows()).toEqual([
      { doco: '260601', dcto: 'SO', lnid: '1000', litm: 'ITEM-J6-A', mcu: '00030', uorg: '5' },
    ])
    expect(addLineAcceptCount(world)).toBe(1)
    expect(addLineCommitCount(world)).toBe(1)
    world.assertNoViolations()
  } finally {
    await context1?.close().catch(() => undefined)
    await context2?.close().catch(() => undefined)
    await world.close()
    rmSync(profileDir, { recursive: true, force: true })
  }
})
