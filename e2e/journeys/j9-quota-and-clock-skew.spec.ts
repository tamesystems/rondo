import { expect, test } from '@playwright/test'
import { resolve } from 'node:path'

import { createWorld, type World } from '@tamesystems/e2e-world/testing'

// J9: Storage quota exhaustion and clock skew:
// 1. Exhausting origin storage quota via Chromium CDP `Storage.overrideQuotaForOrigin` causes
//    the durable claim write to fail BEFORE AIS dispatch -> ZERO AIS requests hit World
//    (`wireLog` proves 0 writes and 0 F4211 rows). Restoring quota + reloading recovers cleanly
//    and commits exact 1 F4211 row.
// 2. Clock skew past a cached read snapshot's `ttlSeconds` yields a stale offline banner and
//    blocks mutations fail-closed with ZERO AIS writes (never falsely confirmed); refreshing
//    live data clears the stale gate and allows a subsequent write to commit cleanly.

const ROOT = resolve(process.cwd())
const STUDIO_DIST = resolve(ROOT, 'apps', 'studio', 'dist')
const PLAYER_DIST = resolve(ROOT, 'apps', 'player', 'dist')
const STACK_ID = 'e2e-j9-quota-clock'
const ADD_LINE_ORCH = '/jderest/orchestrator/ORCH_F4211_ADD_LINE'
const GET_LINES_ORCH = '/jderest/orchestrator/ORCH_F4211_GET_LINES'

function buildJ9Spec(): Record<string, unknown> {
  return {
    version: 1,
    meta: {
      id: STACK_ID,
      title: 'J9 Quota and Clock Safety',
      subtitle: 'Storage quota durability and offline snapshot clock-skew protection',
      targets: ['e1'],
    },
    orchestrations: {
      getOrderLines: {
        name: 'ORCH_F4211_GET_LINES',
        label: 'Load F4211 lines',
        mode: 'query',
        inputFormat: 'inputs',
        resultPath: 'ServiceRequest1.fs_DATABROWSE_F4211.data.gridData.rowset',
        cacheOffline: { ttlSeconds: 60 },
      },
      addOrderLine: {
        name: 'ORCH_F4211_ADD_LINE',
        label: 'Add F4211 order line',
        mode: 'mutation',
        inputFormat: 'inputs',
        confirmTitle: 'Confirm J9 F4211 commit',
        confirmMessage: 'Insert this sales order detail row into F4211?',
        confirmActionLabel: 'Confirm commit',
      },
    },
    resources: {
      orderLines: {
        binding: 'getOrderLines',
        params: { F4211_DOCO: '' },
        cacheOffline: { ttlSeconds: 60 },
      },
    },
    initialState: {
      orderNumber: '290901',
      itemNumber: 'ITEM-J9',
      quantity: '7',
      orderLines: [],
    },
    initialCard: 'main',
    cards: [
      {
        id: 'main',
        title: 'Quota & Clock Safety',
        blocks: [
          {
            kind: 'section',
            id: 'entry-section',
            title: 'Commit F4211 line',
            blocks: [
              {
                kind: 'form',
                id: 'entry-form',
                columns: 2,
                fields: [
                  {
                    id: 'order-number',
                    label: 'Order Number',
                    stateKey: 'orderNumber',
                    kind: 'text',
                    required: true,
                  },
                  {
                    id: 'item-number',
                    label: 'Item Number',
                    stateKey: 'itemNumber',
                    kind: 'text',
                    required: true,
                  },
                  {
                    id: 'quantity',
                    label: 'Quantity',
                    stateKey: 'quantity',
                    kind: 'text',
                    required: true,
                  },
                ],
                actions: [
                  {
                    id: 'commit-line',
                    label: 'Commit order line',
                    variant: 'primary',
                    actions: [
                      {
                        type: 'callOrchestration',
                        binding: 'addOrderLine',
                        inputs: {
                          F4211_DOCO: { $state: 'orderNumber' },
                          F4211_DCTO: 'SO',
                          F4211_LITM: { $state: 'itemNumber' },
                          F4211_MCU: '00030',
                          F4211_UORG: { $state: 'quantity' },
                        },
                      },
                      {
                        type: 'setState',
                        key: 'lastCommitMarker',
                        value: 'J9_COMMIT_OK',
                      },
                    ],
                  },
                ],
              },
              {
                kind: 'table',
                id: 'lines-table',
                title: 'F4211 lines',
                rowsPath: 'orderLines',
                emptyMessage: 'No order lines loaded.',
                columns: [
                  { key: 'F4211_DOCO', label: 'Order' },
                  { key: 'F4211_LITM', label: 'Item' },
                  { key: 'F4211_UORG', label: 'Quantity' },
                ],
              },
            ],
          },
        ],
      },
    ],
  }
}

async function startJ9World(): Promise<World> {
  const world = await createWorld({
    dist: { studio: STUDIO_DIST, player: PLAYER_DIST },
    environment: 'JDV920',
    userId: 'J9_OPERATOR',
    role: '*ALL',
  })
  world.state.seedPublishedStack({
    stackId: STACK_ID,
    title: 'J9 Quota and Clock Safety',
    subtitle: 'Storage quota durability and offline snapshot clock-skew protection',
    category: 'Sales',
    role: '*ALL',
    mode: 'MUTATION',
    status: 'PUBLISHED',
    version: '1.0.0',
    specBytes: JSON.stringify(buildJ9Spec()),
  })
  return world
}

function addLineAcceptCount(world: World): number {
  return world.wireLog.filter((event) => event.kind === 'accept' && event.path === ADD_LINE_ORCH)
    .length
}

test('J9 quota exhaustion: no durable claim means zero AIS send, and recovery succeeds after quota frees and reload', async ({
  browser,
}) => {
  const world = await startJ9World()
  const context = await browser.newContext()
  try {
    const page = await context.newPage()
    const app = page.frameLocator('#e1-classic-page')
    const playerUrl = world.jasUrl('player', {
      environment: 'JDV920',
      userId: 'J9_OPERATOR',
      role: '*ALL',
      stackId: STACK_ID,
    })
    const sinceBoot = world.wireLog.length
    await page.goto(playerUrl)
    await world.waitForEvent(
      'reply',
      (event) => event.path === GET_LINES_ORCH && event.status === 200,
      { sinceSeq: sinceBoot, timeoutMs: 10_000 },
    )
    await expect(app.getByRole('button', { name: 'Commit order line' })).toBeVisible()

    // Exhaust origin storage quota so IndexedDB durable claim cannot commit.
    const cdp = await context.newCDPSession(page)
    await cdp.send('Storage.overrideQuotaForOrigin', {
      origin: world.origin,
      quotaSize: 1,
    })

    await app.getByRole('button', { name: 'Commit order line' }).click()
    const confirmDialog = app.getByRole('dialog', { name: 'Confirm J9 F4211 commit' })
    await expect(confirmDialog).toBeVisible()
    await confirmDialog.getByRole('button', { name: 'Confirm commit' }).click()

    // Negative control: durable claim failure MUST block before any AIS send (0 accepts, 0 rows).
    await expect(app.getByText('Add F4211 order line blocked before sending')).toBeVisible()
    expect(addLineAcceptCount(world)).toBe(0)
    expect(world.state.f4211Rows()).toEqual([])

    // Free storage quota and reload: recovery succeeds and commits exact 1 F4211 row.
    await cdp.send('Storage.overrideQuotaForOrigin', {
      origin: world.origin,
      quotaSize: 100 * 1024 * 1024,
    })
    const sinceReload = world.wireLog.length
    await page.reload()
    await world.waitForEvent(
      'reply',
      (event) => event.path === GET_LINES_ORCH && event.status === 200,
      { sinceSeq: sinceReload, timeoutMs: 10_000 },
    )
    const reloadedApp = page.frameLocator('#e1-classic-page')
    const reloadedCommit = reloadedApp.getByRole('button', { name: 'Commit order line' })
    await expect(reloadedCommit).toBeVisible()
    await expect(reloadedCommit).toBeEnabled()

    const sinceWrite = world.wireLog.length
    await reloadedCommit.click()
    const recoveredConfirm = reloadedApp.getByRole('dialog', { name: 'Confirm J9 F4211 commit' })
    await expect(recoveredConfirm).toBeVisible()
    await recoveredConfirm.getByRole('button', { name: 'Confirm commit' }).click()
    await world.waitForEvent(
      'reply',
      (event) => event.path === ADD_LINE_ORCH && event.status === 200,
      { sinceSeq: sinceWrite, timeoutMs: 10_000 },
    )

    expect(world.state.f4211Rows()).toEqual([
      { doco: '290901', dcto: 'SO', lnid: '1000', litm: 'ITEM-J9', mcu: '00030', uorg: '7' },
    ])
    expect(addLineAcceptCount(world)).toBe(1)
    world.assertNoViolations()
  } finally {
    await context.close()
    await world.close()
  }
})

test('J9 clock skew: skewed clock marks cached offline snapshot stale and blocks mutations fail-closed until live refresh', async ({
  browser,
}) => {
  const world = await startJ9World()
  world.state.insertF4211Row({
    doco: '290900',
    dcto: 'SO',
    litm: 'SEEDED-J9',
    mcu: '00030',
    uorg: '2',
  })
  const context = await browser.newContext()
  try {
    const page = await context.newPage()
    // Pin browser clock before boot so initial snapshot caches at 12:00:00Z with 60s TTL.
    await page.clock.install({ time: new Date('2026-12-23T12:00:00Z') })
    const playerUrl = world.jasUrl('player', {
      environment: 'JDV920',
      userId: 'J9_OPERATOR',
      role: '*ALL',
      stackId: STACK_ID,
    })
    const sinceFirstRead = world.wireLog.length
    await page.goto(playerUrl)
    await world.waitForEvent(
      'reply',
      (event) => event.path === GET_LINES_ORCH && event.status === 200,
      { sinceSeq: sinceFirstRead, timeoutMs: 10_000 },
    )
    const app = page.frameLocator('#e1-classic-page')
    await expect(app.getByText('290900', { exact: true }).first()).toBeVisible()

    // Skew the browser clock +10 minutes past the 60s TTL and drop the read endpoint so the
    // app falls back to its cached snapshot under clock skew.
    await page.clock.fastForward(10 * 60 * 1000)
    world.armFault({
      kind: 'drop-before-route',
      path: GET_LINES_ORCH,
      times: 1,
    })
    await page.reload()
    const skewedApp = page.frameLocator('#e1-classic-page')

    const offlineRegion = skewedApp.getByRole('region', { name: 'Offline read snapshot status' })
    await expect(offlineRegion).toBeVisible()
    await expect(
      offlineRegion.getByText('Showing stale offline snapshot — refresh live data before posting'),
    ).toBeVisible()
    await expect(offlineRegion.getByText(/as of 12:00:00 UTC \(10m ago, stale\)/)).toBeVisible()

    // Negative control: mutation attempt while snapshot is stale MUST fail closed with 0 writes.
    await skewedApp.getByRole('button', { name: 'Commit order line' }).click()
    const staleConfirm = skewedApp.getByRole('dialog', { name: 'Confirm J9 F4211 commit' })
    await expect(staleConfirm).toBeVisible()
    await staleConfirm.getByRole('button', { name: 'Confirm commit' }).click()
    await expect(
      skewedApp.getByText(
        'Add F4211 order line blocked — offline snapshot requires live freshness check',
      ),
    ).toBeVisible()
    expect(addLineAcceptCount(world)).toBe(0)
    expect(world.state.f4211Rows()).toHaveLength(1)

    // Refresh live data once connectivity returns -> stale gate clears -> write commits cleanly.
    const sinceRefresh = world.wireLog.length
    await offlineRegion.getByRole('button', { name: 'Refresh live data' }).click()
    await world.waitForEvent(
      'reply',
      (event) => event.path === GET_LINES_ORCH && event.status === 200,
      { sinceSeq: sinceRefresh, timeoutMs: 10_000 },
    )
    await expect(offlineRegion).toHaveCount(0)

    const sinceCommit = world.wireLog.length
    await skewedApp.getByRole('button', { name: 'Commit order line' }).click()
    const liveConfirm = skewedApp.getByRole('dialog', { name: 'Confirm J9 F4211 commit' })
    await expect(liveConfirm).toBeVisible()
    await liveConfirm.getByRole('button', { name: 'Confirm commit' }).click()
    await world.waitForEvent(
      'reply',
      (event) => event.path === ADD_LINE_ORCH && event.status === 200,
      { sinceSeq: sinceCommit, timeoutMs: 10_000 },
    )
    expect(world.state.f4211Rows().map((row) => row.doco)).toEqual(['290900', '290901'])
    expect(addLineAcceptCount(world)).toBe(1)
    world.assertNoViolations()
  } finally {
    await context.close()
    await world.close()
  }
})
