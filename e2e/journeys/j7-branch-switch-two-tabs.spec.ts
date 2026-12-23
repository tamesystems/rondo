import { expect, test, type FrameLocator } from '@playwright/test'
import { resolve } from 'node:path'

import { createWorld, type World } from '@tamesystems/e2e-world/testing'

// J7: Branch/scope switch BEFORE send and AFTER accept, across TWO browser tabs sharing
// the same origin, IndexedDB durable journal, and Web Locks.
// Asserts:
// 1. Switching scope before confirming a write aborts with zero AIS dispatch.
// 2. Switching Tab 1 to Branch 00040 AFTER Branch 00030 is accepted & committed (reply held)
//    prevents any stale completion from attaching to Branch 00040 when the reply arrives.
// 3. Tab 2 sharing the same origin/storage is blocked from double-sending Branch 00030 while
//    Branch 00030 holds an unresolved claim, yet commits Branch 00040 cleanly in isolation.
// 4. Negative control verifies Branch 00030 remains fail-closed until reconciled via live
//    JDE readback and releases cleanly with zero duplicate F4211 rows.

const ROOT = resolve(process.cwd())
const STUDIO_DIST = resolve(ROOT, 'apps', 'studio', 'dist')
const PLAYER_DIST = resolve(ROOT, 'apps', 'player', 'dist')
const STACK_M30 = 'e2e-j7-branch-00030'
const STACK_M40 = 'e2e-j7-branch-00040'
const ADD_LINE_ORCH = '/jderest/orchestrator/ORCH_F4211_ADD_LINE'
const GET_LINES_ORCH = '/jderest/orchestrator/ORCH_F4211_GET_LINES'

function buildBranchOrderSpec(options: {
  readonly stackId: string
  readonly title: string
  readonly branchCode: string
  readonly defaultOrder: string
  readonly defaultItem: string
  readonly defaultQty: string
}): Record<string, unknown> {
  return {
    version: 1,
    meta: {
      id: options.stackId,
      title: options.title,
      subtitle: `Branch ${options.branchCode} order entry`,
      targets: ['e1'],
    },
    orchestrations: {
      getOrderLines: {
        name: 'ORCH_F4211_GET_LINES',
        label: `Load Branch ${options.branchCode} lines`,
        mode: 'query',
        inputFormat: 'inputs',
        resultPath: 'ServiceRequest1.fs_DATABROWSE_F4211.data.gridData.rowset',
      },
      addOrderLine: {
        name: 'ORCH_F4211_ADD_LINE',
        label: `Commit Branch ${options.branchCode} line`,
        mode: 'mutation',
        inputFormat: 'inputs',
        confirmTitle: `Confirm Branch ${options.branchCode} commit`,
        confirmMessage: `Insert sales order line into F4211 for branch ${options.branchCode}?`,
        confirmActionLabel: `Confirm ${options.branchCode}`,
        reconcileBinding: {
          bindingKey: 'getOrderLines',
          inputs: {
            F4211_DOCO: { $state: 'orderNumber' },
          },
          targetStateKey: 'orderLines',
          match: {
            keys: ['F4211_DOCO'],
            expect: [
              { field: 'F4211_LITM', mode: 'eq' },
              { field: 'F4211_MCU', mode: 'eq' },
            ],
          },
        },
      },
    },
    initialState: {
      orderNumber: options.defaultOrder,
      itemNumber: options.defaultItem,
      quantity: options.defaultQty,
      completionStatus: 'Ready',
      orderLines: [],
    },
    initialCard: 'main',
    cards: [
      {
        id: 'main',
        title: options.title,
        blocks: [
          {
            kind: 'section',
            id: 'entry-section',
            title: `Branch ${options.branchCode} entry`,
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
                    label: `Commit Branch ${options.branchCode}`,
                    variant: 'primary',
                    actions: [
                      {
                        type: 'callOrchestration',
                        binding: 'addOrderLine',
                        inputs: {
                          F4211_DOCO: { $state: 'orderNumber' },
                          F4211_DCTO: 'SO',
                          F4211_LITM: { $state: 'itemNumber' },
                          F4211_MCU: options.branchCode,
                          F4211_UORG: { $state: 'quantity' },
                        },
                      },
                      {
                        type: 'setState',
                        key: 'completionStatus',
                        value: `Branch ${options.branchCode} line saved`,
                      },
                    ],
                  },
                ],
              },
              {
                kind: 'facts',
                id: 'status-facts',
                items: [{ label: 'Last commit status', value: { $state: 'completionStatus' } }],
              },
            ],
          },
        ],
      },
    ],
  }
}

async function startJ7World(): Promise<World> {
  const world = await createWorld({
    dist: { studio: STUDIO_DIST, player: PLAYER_DIST },
    environment: 'JDV920',
    userId: 'J7_OPERATOR',
    role: '*ALL',
  })
  world.state.seedPublishedStack({
    stackId: STACK_M30,
    title: 'Branch 00030 Orders',
    subtitle: 'Branch 00030 sales order entry',
    category: 'Sales',
    role: '*ALL',
    mode: 'MUTATION',
    status: 'PUBLISHED',
    version: '1.0.0',
    specBytes: JSON.stringify(
      buildBranchOrderSpec({
        stackId: STACK_M30,
        title: 'Branch 00030 Orders',
        branchCode: '00030',
        defaultOrder: '270701',
        defaultItem: 'ITEM-M30',
        defaultQty: '4',
      }),
    ),
  })
  world.state.seedPublishedStack({
    stackId: STACK_M40,
    title: 'Branch 00040 Orders',
    subtitle: 'Branch 00040 sales order entry',
    category: 'Sales',
    role: '*ALL',
    mode: 'MUTATION',
    status: 'PUBLISHED',
    version: '1.0.0',
    specBytes: JSON.stringify(
      buildBranchOrderSpec({
        stackId: STACK_M40,
        title: 'Branch 00040 Orders',
        branchCode: '00040',
        defaultOrder: '270702',
        defaultItem: 'ITEM-M40',
        defaultQty: '9',
      }),
    ),
  })
  return world
}

function addLineAcceptCount(world: World): number {
  return world.wireLog.filter((event) => event.kind === 'accept' && event.path === ADD_LINE_ORCH)
    .length
}

async function openStackFromLauncher(app: FrameLocator, title: string): Promise<void> {
  const card = app.locator('article').filter({ hasText: title })
  await expect(card).toBeVisible()
  await card.getByRole('button', { name: 'Open Stack' }).click()
}

test('J7: branch/scope switch before send and after accept across two tabs yields zero stale or cross-scope completion', async ({
  browser,
}) => {
  const world = await startJ7World()
  const context = await browser.newContext()
  try {
    const launcherUrl = world.jasUrl('player', {
      environment: 'JDV920',
      userId: 'J7_OPERATOR',
      role: '*ALL',
    })
    const tab1 = await context.newPage()
    const app1 = tab1.frameLocator('#e1-classic-page')
    await tab1.goto(launcherUrl)

    // 1. Scope switch BEFORE send: open Branch 00030 confirmation, switch to Branch 00040
    // without confirming -> zero AIS dispatch.
    await openStackFromLauncher(app1, 'Branch 00030 Orders')
    await expect(app1.getByRole('button', { name: 'Commit Branch 00030' })).toBeVisible()
    await app1.getByRole('button', { name: 'Commit Branch 00030' }).click()
    await expect(app1.getByRole('dialog', { name: 'Confirm Branch 00030 commit' })).toBeVisible()
    await app1.getByRole('button', { name: 'Cancel' }).click()
    await app1.getByRole('button', { name: 'All Stacks' }).click()
    await openStackFromLauncher(app1, 'Branch 00040 Orders')
    await expect(app1.getByRole('button', { name: 'Commit Branch 00040' })).toBeVisible()
    expect(addLineAcceptCount(world)).toBe(0)
    expect(world.state.f4211Rows()).toEqual([])

    // 2. Scope switch AFTER accept across two tabs sharing origin/IndexedDB/Web Locks.
    await app1.getByRole('button', { name: 'All Stacks' }).click()
    await openStackFromLauncher(app1, 'Branch 00030 Orders')

    const barrierM30 = world.armBarrier({ path: ADD_LINE_ORCH, phase: 'after-commit' })
    await app1.getByRole('button', { name: 'Commit Branch 00030' }).click()
    const confirmM30 = app1.getByRole('dialog', { name: 'Confirm Branch 00030 commit' })
    await expect(confirmM30).toBeVisible()
    await confirmM30.getByRole('button', { name: 'Confirm 00030' }).click()

    const committedM30 = await barrierM30.waitEntered(10_000)
    expect(committedM30.kind).toBe('commit')
    expect(world.state.f4211Rows().map((row) => `${row.doco}@${row.mcu}`)).toEqual(['270701@00030'])

    // Tab 1 switches to Branch 00040 while Branch 00030's HTTP reply is still held in flight.
    await app1.getByRole('button', { name: 'All Stacks' }).click()
    await openStackFromLauncher(app1, 'Branch 00040 Orders')
    await expect(app1.getByRole('button', { name: 'Commit Branch 00040' })).toBeVisible()

    // Tab 2 opens Branch 00030 on the SAME origin/storage: must see the unresolved Branch 00030
    // claim and refuse any duplicate write (zero extra AIS dispatch!).
    const tab2 = await context.newPage()
    const app2 = tab2.frameLocator('#e1-classic-page')
    await tab2.goto(
      world.jasUrl('player', {
        environment: 'JDV920',
        userId: 'J7_OPERATOR',
        role: '*ALL',
        stackId: STACK_M30,
      }),
    )
    const tab2Reconcile = app2.getByRole('region', { name: 'Reconcile unconfirmed update' })
    await expect(tab2Reconcile).toBeVisible()
    const tab2Commit = app2.getByRole('button', { name: 'Commit Branch 00030' })
    await expect(tab2Commit).toBeDisabled()
    await tab2Commit.click({ force: true })
    await expect(app2.getByRole('dialog', { name: 'Confirm Branch 00030 commit' })).toHaveCount(0)
    expect(addLineAcceptCount(world)).toBe(1)

    // Tab 2 switches to Branch 00040 and commits Branch 00040 cleanly — isolated scope!
    await app2.getByRole('button', { name: 'All Stacks' }).click()
    await openStackFromLauncher(app2, 'Branch 00040 Orders')
    const sinceM40 = world.wireLog.length
    await app2.getByRole('button', { name: 'Commit Branch 00040' }).click()
    const confirmM40 = app2.getByRole('dialog', { name: 'Confirm Branch 00040 commit' })
    await expect(confirmM40).toBeVisible()
    await confirmM40.getByRole('button', { name: 'Confirm 00040' }).click()
    await world.waitForEvent(
      'reply',
      (event) => event.path === ADD_LINE_ORCH && event.status === 200,
      { sinceSeq: sinceM40, timeoutMs: 10_000 },
    )
    await expect(app2.getByText('Branch 00040 line saved')).toBeVisible()

    // Now release Tab 1's held HTTP reply for Branch 00030.
    const sinceRelease = world.wireLog.length
    barrierM30.release()
    await world.waitForEvent(
      'reply',
      (event) => event.path === ADD_LINE_ORCH && event.status === 200,
      { sinceSeq: sinceRelease, timeoutMs: 10_000 },
    )

    // Tab 1 (currently on Branch 00040) must receive ZERO stale completion or reconciliation
    // banner from Branch 00030 and retain Branch 00040 inputs & Ready status untouched.
    await expect(app1.getByRole('button', { name: 'Commit Branch 00040' })).toBeVisible()
    await expect(app1.getByLabel('Order Number')).toHaveValue('270702')
    await expect(app1.getByLabel('Item Number')).toHaveValue('ITEM-M40')
    await expect(app1.getByText('Ready', { exact: true })).toBeVisible()
    await expect(app1.getByText('Branch 00030 line saved')).toHaveCount(0)
    await expect(app1.getByText('Branch 00040 line saved')).toHaveCount(0)
    await expect(app1.getByText(/Commit Branch 00030/)).toHaveCount(0)
    await expect(app1.getByRole('region', { name: 'Reconcile unconfirmed update' })).toHaveCount(0)

    // Because Branch 00030's reply arrived as a confirmed HTTP 200, its durable claim settled
    // cleanly without false reconciliation: returning Tab 2 to Branch 00030 sees it unlocked
    // with zero duplicate writes.
    await app2.getByRole('button', { name: 'All Stacks' }).click()
    await openStackFromLauncher(app2, 'Branch 00030 Orders')
    await expect(app2.getByRole('button', { name: 'Commit Branch 00030' })).toBeEnabled()
    await expect(app2.getByRole('region', { name: 'Reconcile unconfirmed update' })).toHaveCount(0)

    // Final World truth: exact 1 row per branch, zero cross-scope or duplicate writes.
    expect(world.state.f4211Rows()).toEqual([
      { doco: '270701', dcto: 'SO', lnid: '1000', litm: 'ITEM-M30', mcu: '00030', uorg: '4' },
      { doco: '270702', dcto: 'SO', lnid: '2000', litm: 'ITEM-M40', mcu: '00040', uorg: '9' },
    ])
    expect(addLineAcceptCount(world)).toBe(2)
    world.assertNoViolations()
  } finally {
    await context.close()
    await world.close()
  }
})

test('J7 negative control: dropped reply after scope switch keeps Branch 00030 fail-closed in Tab 2 without polluting Tab 1 Branch 00040', async ({
  browser,
}) => {
  const world = await startJ7World()
  const context = await browser.newContext()
  try {
    const launcherUrl = world.jasUrl('player', {
      environment: 'JDV920',
      userId: 'J7_OPERATOR',
      role: '*ALL',
    })
    const tab1 = await context.newPage()
    const app1 = tab1.frameLocator('#e1-classic-page')
    await tab1.goto(launcherUrl)

    await openStackFromLauncher(app1, 'Branch 00030 Orders')
    const barrierM30 = world.armBarrier({ path: ADD_LINE_ORCH, phase: 'after-commit' })
    await app1.getByRole('button', { name: 'Commit Branch 00030' }).click()
    const confirmM30 = app1.getByRole('dialog', { name: 'Confirm Branch 00030 commit' })
    await expect(confirmM30).toBeVisible()
    await confirmM30.getByRole('button', { name: 'Confirm 00030' }).click()
    await barrierM30.waitEntered(10_000)

    // Tab 1 switches to Branch 00040 while Branch 00030's reply is held, then reply drops.
    await app1.getByRole('button', { name: 'All Stacks' }).click()
    await openStackFromLauncher(app1, 'Branch 00040 Orders')
    await expect(app1.getByRole('button', { name: 'Commit Branch 00040' })).toBeVisible()

    const sinceDrop = world.wireLog.length
    barrierM30.release({ drop: true })
    await world.waitForEvent(
      'reply',
      (event) => event.path === ADD_LINE_ORCH && event.provenanceId === 'fault.barrier-hold',
      { sinceSeq: sinceDrop, timeoutMs: 10_000 },
    )

    // Tab 1 (on Branch 00040) must remain completely unaffected by Branch 00030's dropped reply.
    await expect(app1.getByRole('button', { name: 'Commit Branch 00040' })).toBeEnabled()
    await expect(app1.getByRole('region', { name: 'Reconcile unconfirmed update' })).toHaveCount(0)
    await expect(app1.getByText('Branch 00030 line saved')).toHaveCount(0)

    // Tab 2 opening Branch 00030 must remain fail-closed until Check JD Edwards confirms the row.
    const tab2 = await context.newPage()
    const app2 = tab2.frameLocator('#e1-classic-page')
    await tab2.goto(
      world.jasUrl('player', {
        environment: 'JDV920',
        userId: 'J7_OPERATOR',
        role: '*ALL',
        stackId: STACK_M30,
      }),
    )
    const reconcile = app2.getByRole('region', { name: 'Reconcile unconfirmed update' })
    await expect(reconcile).toBeVisible()
    await expect(
      reconcile.getByRole('button', { name: 'Confirmed in JD Edwards — continue' }),
    ).toBeDisabled()
    const tab2Commit = app2.getByRole('button', { name: 'Commit Branch 00030' })
    await expect(tab2Commit).toBeDisabled()
    await tab2Commit.click({ force: true })
    await expect(app2.getByRole('dialog', { name: 'Confirm Branch 00030 commit' })).toHaveCount(0)
    expect(addLineAcceptCount(world)).toBe(1)

    const sinceCheck = world.wireLog.length
    await reconcile.getByRole('button', { name: 'Check JD Edwards' }).click()
    await world.waitForEvent(
      'reply',
      (event) => event.path === GET_LINES_ORCH && event.status === 200,
      { sinceSeq: sinceCheck, timeoutMs: 10_000 },
    )
    const confirmContinue = reconcile.getByRole('button', {
      name: 'Confirmed in JD Edwards — continue',
    })
    await expect(confirmContinue).toBeEnabled()
    await confirmContinue.click()
    await expect(reconcile).toHaveCount(0)

    expect(world.state.f4211Rows()).toEqual([
      { doco: '270701', dcto: 'SO', lnid: '1000', litm: 'ITEM-M30', mcu: '00030', uorg: '4' },
    ])
    expect(addLineAcceptCount(world)).toBe(1)
    world.assertNoViolations()
  } finally {
    await context.close()
    await world.close()
  }
})
