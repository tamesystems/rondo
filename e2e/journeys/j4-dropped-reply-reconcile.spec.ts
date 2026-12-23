import { test, expect, type Page } from '@playwright/test'
import { resolve } from 'node:path'

import { createWorld, type World } from '@tamesystems/e2e-world/testing'

// J4: Dropped HTTP reply after JDE write commit -> unknown -> full page reload -> operator
// reconciliation -> exact 1 F4211 row in World state (zero duplicates, zero lost writes).
// Negative control verifies the reconciliation gate remains fail-closed until either live
// JDE readback confirms/denies the write or the operator explicitly attests, and blocks any
// duplicate submission while reconciliation is pending.

const ROOT = resolve(process.cwd())
const STUDIO_DIST = resolve(ROOT, 'apps', 'studio', 'dist')
const PLAYER_DIST = resolve(ROOT, 'apps', 'player', 'dist')
const STACK_ID = 'e2e-j4-f4211'
const ADD_LINE_ORCH = '/jderest/orchestrator/ORCH_F4211_ADD_LINE'
const GET_LINES_ORCH = '/jderest/orchestrator/ORCH_F4211_GET_LINES'

function buildJ4OrderLineSpec(): Record<string, unknown> {
  return {
    version: 1,
    meta: {
      id: STACK_ID,
      title: 'J4 Sales Order Line',
      subtitle: 'F4211 commit with dropped-reply reconciliation',
      targets: ['e1'],
    },
    orchestrations: {
      getOrderLines: {
        name: 'ORCH_F4211_GET_LINES',
        label: 'Load F4211 lines',
        mode: 'query',
        inputFormat: 'inputs',
        resultPath: 'ServiceRequest1.fs_DATABROWSE_F4211.data.gridData.rowset',
      },
      addOrderLine: {
        name: 'ORCH_F4211_ADD_LINE',
        label: 'Add F4211 order line',
        mode: 'mutation',
        inputFormat: 'inputs',
        confirmTitle: 'Confirm F4211 line commit',
        confirmMessage: 'Insert this sales order detail row into F4211?',
        confirmActionLabel: 'Confirm commit',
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
              { field: 'F4211_UORG', mode: 'eq' },
            ],
          },
        },
      },
    },
    initialState: {
      orderNumber: '240901',
      itemNumber: 'ITEM-1001',
      quantity: '5',
      orderLines: [],
    },
    initialCard: 'main',
    cards: [
      {
        id: 'main',
        title: 'Sales Order Entry',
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

async function startJ4World(): Promise<World> {
  const world = await createWorld({
    dist: { studio: STUDIO_DIST, player: PLAYER_DIST },
    environment: 'JDV920',
    userId: 'J4_OPERATOR',
    role: '*ALL',
  })
  world.state.seedPublishedStack({
    stackId: STACK_ID,
    title: 'J4 Sales Order Line',
    subtitle: 'F4211 commit with dropped-reply reconciliation',
    category: 'Sales',
    role: '*ALL',
    mode: 'MUTATION',
    status: 'PUBLISHED',
    version: '1.0.0',
    specBytes: JSON.stringify(buildJ4OrderLineSpec()),
  })
  return world
}

async function submitAndDropReply(
  app: ReturnType<Page['frameLocator']>,
  world: World,
): Promise<void> {
  world.armFault({
    kind: 'drop-reply-after-commit',
    path: ADD_LINE_ORCH,
    times: 1,
  })
  const sinceCommit = world.wireLog.length
  const commitSeen = world.waitForEvent(
    'commit',
    (event) => event.path === ADD_LINE_ORCH && event.commit?.resource === 'f4211-write',
    { sinceSeq: sinceCommit },
  )
  const droppedSeen = world.waitForEvent(
    'reply',
    (event) =>
      event.path === ADD_LINE_ORCH && event.provenanceId === 'fault.drop-reply-after-commit',
    { sinceSeq: sinceCommit },
  )
  await app.getByRole('button', { name: 'Commit order line' }).click()
  const confirmDialog = app.getByRole('dialog', { name: 'Confirm F4211 line commit' })
  await expect(confirmDialog).toBeVisible()
  await confirmDialog.getByRole('button', { name: 'Confirm commit' }).click()
  await commitSeen
  await droppedSeen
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

test('J4: dropped HTTP reply after F4211 commit settles to unknown, survives full reload, reconciles, and leaves exact 1 F4211 row', async ({
  browser,
}) => {
  const world = await startJ4World()
  const context = await browser.newContext()
  try {
    expect(world.state.f4211Rows()).toEqual([])
    const page = await context.newPage()
    const app = page.frameLocator('#e1-classic-page')
    await page.goto(
      world.jasUrl('player', {
        environment: 'JDV920',
        userId: 'J4_OPERATOR',
        role: '*ALL',
        stackId: STACK_ID,
      }),
    )
    const commitButton = app.getByRole('button', { name: 'Commit order line' })
    await expect(commitButton).toBeVisible()

    // Commit with the World dropping the HTTP reply after applying the F4211 write.
    await submitAndDropReply(app, world)

    const reconcileRegion = app.getByRole('region', { name: 'Reconcile unconfirmed update' })
    await expect(reconcileRegion).toBeVisible()
    await expect(
      reconcileRegion.getByText('Confirm "Add F4211 order line" in JD Edwards before continuing'),
    ).toBeVisible()
    await expect(
      reconcileRegion.getByRole('button', { name: 'Confirmed in JD Edwards — continue' }),
    ).toBeDisabled()
    // Attempting to submit while blocked must be visibly disabled and never open confirmation or resend.
    await expect(commitButton).toBeDisabled()
    await commitButton.click({ force: true })
    await expect(app.getByRole('dialog', { name: 'Confirm F4211 line commit' })).toHaveCount(0)
    expect(world.state.f4211Rows()).toHaveLength(1)
    expect(addLineAcceptCount(world)).toBe(1)
    expect(addLineCommitCount(world)).toBe(1)

    // Full page reload: app must remain blocked behind operator reconciliation with zero resend.
    await page.reload()
    const reloadedApp = page.frameLocator('#e1-classic-page')
    const reloadedReconcile = reloadedApp.getByRole('region', {
      name: 'Reconcile unconfirmed update',
    })
    await expect(reloadedReconcile).toBeVisible()
    await expect(
      reloadedReconcile.getByRole('button', { name: 'Confirmed in JD Edwards — continue' }),
    ).toBeDisabled()
    const reloadedCommit = reloadedApp.getByRole('button', { name: 'Commit order line' })
    await expect(reloadedCommit).toBeDisabled()
    await reloadedCommit.click({ force: true })
    await expect(
      reloadedApp.getByRole('dialog', { name: 'Confirm F4211 line commit' }),
    ).toHaveCount(0)
    expect(addLineAcceptCount(world)).toBe(1)
    expect(addLineCommitCount(world)).toBe(1)

    // Reconcile via live JDE readback and confirm without resending the mutation.
    const sinceCheck = world.wireLog.length
    await reloadedReconcile.getByRole('button', { name: 'Check JD Edwards' }).click()
    await world.waitForEvent(
      'reply',
      (event) => event.path === GET_LINES_ORCH && event.status === 200,
      { sinceSeq: sinceCheck, timeoutMs: 10_000 },
    )
    await expect(
      reloadedReconcile.getByText(/Evidence confirmed in JD Edwards \(1\/1 attempted record/),
    ).toBeVisible()
    const confirmContinue = reloadedReconcile.getByRole('button', {
      name: 'Confirmed in JD Edwards — continue',
    })
    await expect(confirmContinue).toBeEnabled()
    await confirmContinue.click()

    await expect(reloadedReconcile).toHaveCount(0)
    await expect(reloadedApp.getByRole('button', { name: 'Commit order line' })).toBeEnabled()

    // Final truth in World state: exact 1 F4211 row, exact 1 accept, exact 1 commit.
    expect(world.state.f4211Rows()).toEqual([
      {
        doco: '240901',
        dcto: 'SO',
        lnid: '1000',
        litm: 'ITEM-1001',
        mcu: '00030',
        uorg: '5',
      },
    ])
    expect(addLineAcceptCount(world)).toBe(1)
    expect(addLineCommitCount(world)).toBe(1)
    world.assertNoViolations()
  } finally {
    await context.close()
    await world.close()
  }
})

test('J4 negative control: unconfirmed reconciliation gate stays closed without check or attestation and unlocks only after verdict', async ({
  browser,
}) => {
  const world = await startJ4World()
  const context = await browser.newContext()
  try {
    const page = await context.newPage()
    const app = page.frameLocator('#e1-classic-page')
    await page.goto(
      world.jasUrl('player', {
        environment: 'JDV920',
        userId: 'J4_OPERATOR',
        role: '*ALL',
        stackId: STACK_ID,
      }),
    )
    await expect(app.getByRole('button', { name: 'Commit order line' })).toBeVisible()
    await submitAndDropReply(app, world)

    const reconcile = app.getByRole('region', { name: 'Reconcile unconfirmed update' })
    await expect(reconcile).toBeVisible()
    const confirmedBtn = reconcile.getByRole('button', {
      name: 'Confirmed in JD Edwards — continue',
    })
    const absentBtn = reconcile.getByRole('button', {
      name: 'Verified absent in JD Edwards — unlock form',
    })
    // Without checking JD Edwards or explicit attestation, neither unlock verdict is allowed,
    // and clicking the form submit button is refused with zero duplicate dispatch.
    await expect(confirmedBtn).toBeDisabled()
    await expect(absentBtn).toBeDisabled()
    const negCommit = app.getByRole('button', { name: 'Commit order line' })
    await expect(negCommit).toBeDisabled()
    await negCommit.click({ force: true })
    await expect(app.getByRole('dialog', { name: 'Confirm F4211 line commit' })).toHaveCount(0)
    expect(addLineAcceptCount(world)).toBe(1)
    expect(world.state.f4211Rows()).toHaveLength(1)

    // Explicit attestation unlocks verdict buttons; choosing Confirmed clears the gate without
    // resending the F4211 write, and a subsequent normal commit writes a second distinct order.
    await reconcile
      .getByLabel('I verified in JD Edwards whether this update already posted')
      .check()
    await expect(confirmedBtn).toBeEnabled()
    await confirmedBtn.click()
    await expect(reconcile).toHaveCount(0)
    expect(world.state.f4211Rows()).toHaveLength(1)
    expect(addLineAcceptCount(world)).toBe(1)

    await app.getByLabel('Order Number').fill('240902')
    const sinceSecond = world.wireLog.length
    await app.getByRole('button', { name: 'Commit order line' }).click()
    const confirmDialog = app.getByRole('dialog', { name: 'Confirm F4211 line commit' })
    await confirmDialog.getByRole('button', { name: 'Confirm commit' }).click()
    await world.waitForEvent(
      'reply',
      (event) => event.path === ADD_LINE_ORCH && event.status === 200,
      { sinceSeq: sinceSecond, timeoutMs: 10_000 },
    )
    expect(world.state.f4211Rows().map((row) => row.doco)).toEqual(['240901', '240902'])
    expect(addLineAcceptCount(world)).toBe(2)
    world.assertNoViolations()
  } finally {
    await context.close()
    await world.close()
  }
})
