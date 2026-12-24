import { test, expect, type Page } from '@playwright/test'
import { createPrivateKey, sign } from 'node:crypto'
import { resolve } from 'node:path'

import { createWorld, type World } from '@tamesystems/e2e-world/testing'

// J3: Publish two revisions -> roll back to revision 1 -> reopen Player in a fresh context.
// Asserts directly against World state that F55STACKS and GT55STACKS (both versioned and active
// keys) agree byte-for-byte on revision 1, and that a fresh Classic Player loads and executes
// revision 1. Negative controls prove rollback to a missing revision sends zero rollback calls
// and that a split-brain catalog pointer/Media Object version mismatch is refused by Player.

const ROOT = resolve(process.cwd())
const STUDIO_DIST = resolve(ROOT, 'apps', 'studio', 'dist')
const PLAYER_DIST = resolve(ROOT, 'apps', 'player', 'dist')
const STACK_ID = 'e2e-j3-stock'
const KEY_ID = 'py-key-2026'
const PUBLISH_ORCH = '/jderest/orchestrator/E1STACKS_ORCH_PUBLISH'
const ROLLBACK_ORCH = '/jderest/orchestrator/E1STACKS_ORCH_ROLLBACK'
const GETSPEC_ORCH = '/jderest/orchestrator/E1STACKS_ORCH_GETSPEC'
const STOCK_ORCH = '/jderest/orchestrator/ORCH_STOCK_LOOKUP'

const NEGATIVE_PRIVATE_KEY_HEX = '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60'
const NEGATIVE_PUBLIC_KEY_HEX = 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a'

function buildJ3StackSpec(revision: 1 | 2): Record<string, unknown> {
  return {
    version: 1,
    meta: {
      id: STACK_ID,
      title: `J3 Stock Rev ${revision}`,
      subtitle: `Revision ${revision} catalog witness`,
      targets: ['e1'],
    },
    orchestrations: {
      stockLookup: {
        name: 'ORCH_STOCK_LOOKUP',
        label: `Load J3 rev ${revision}`,
        mode: 'query',
        inputFormat: 'inputs',
        resultPath: 'fs_DATABROWSE_F41021.data.gridData.rowset',
      },
    },
    initialState: { stock: [] },
    initialCard: 'main',
    cards: [
      {
        id: 'main',
        title: `J3 Card Rev ${revision}`,
        blocks: [
          {
            kind: 'banner',
            id: 'rev-banner',
            tone: 'info',
            message: `Revision ${revision} active`,
          },
          {
            kind: 'section',
            id: 'stock-section',
            title: `J3 stock rev ${revision}`,
            blocks: [
              {
                kind: 'form',
                id: 'stock-form',
                columns: 1,
                fields: [],
                actions: [
                  {
                    id: 'load-j3-stock',
                    label: `Load J3 rev ${revision}`,
                    variant: 'primary',
                    actions: [
                      {
                        type: 'callOrchestration',
                        binding: 'stockLookup',
                        inputs: {},
                        targetStateKey: 'stock',
                      },
                    ],
                  },
                ],
              },
              {
                kind: 'table',
                id: 'stock-table',
                title: 'On hand',
                rowsPath: 'stock',
                emptyMessage: 'No stock loaded.',
                columns: [
                  { key: 'F41021_LITM', label: 'Item' },
                  { key: 'F41021_MCU', label: 'Branch' },
                  { key: 'F41021_LOCN', label: 'Location' },
                  { key: 'F41021_PQOH', label: 'Quantity On Hand' },
                ],
              },
            ],
          },
        ],
      },
    ],
  }
}

function canonicalize(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalize(item)).join(',')}]`
  }
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>
    const keys = Object.keys(record).sort()
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalize(record[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

function signEd25519Envelope(
  spec: Record<string, unknown>,
  version: string,
  environment: string,
): Record<string, unknown> {
  const signedAt = '2026-12-15T00:00:00.000Z'
  const keyId = 'py-neg-key'
  const message = [
    'e1-signed-stack-v2',
    version,
    environment,
    signedAt,
    keyId,
    canonicalize(spec),
  ].join('\n')
  const seed = Buffer.from(NEGATIVE_PRIVATE_KEY_HEX, 'hex')
  const prefix = Buffer.from('302e020100300506032b657004220420', 'hex')
  const key = createPrivateKey({
    key: Buffer.concat([prefix, seed]),
    format: 'der',
    type: 'pkcs8',
  })
  const signature = sign(null, Buffer.from(message, 'utf8'), key).toString('hex')
  return {
    format: 'e1-signed-stack-v2',
    version,
    environment,
    signedAt,
    algorithm: 'Ed25519',
    keyId,
    signature,
    spec,
  }
}

async function importStackBuffer(
  app: ReturnType<Page['frameLocator']>,
  spec: Record<string, unknown>,
  title: string,
): Promise<void> {
  const more = app.getByLabel('More Stack tools')
  await expect(more).toBeVisible()
  await more.click()
  await app.getByRole('button', { name: 'Import .stack.json' }).click()
  const dialog = app.getByRole('dialog', { name: /Import \.stack\.json/ })
  await expect(dialog).toBeVisible()
  await dialog.locator('input[type="file"]').setInputFiles({
    name: `${STACK_ID}.stack.json`,
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(spec, null, 2)),
  })
  await expect(dialog.getByText(title)).toBeVisible()
  await expect(dialog.getByText('Valid Stack')).toBeVisible()
  await dialog.getByRole('button', { name: 'Import Stack' }).click()
  await expect(app.getByText(`Imported ${title}`)).toBeVisible()
}

async function openPromoteDialog(
  app: ReturnType<Page['frameLocator']>,
  expectedTitle: string,
): Promise<ReturnType<ReturnType<Page['frameLocator']>['getByRole']>> {
  const promote = app.getByRole('button', { name: 'Promote', exact: true })
  if (!(await promote.isVisible())) {
    await app.getByLabel('More Stack tools').click()
  }
  await promote.click()
  const dialog = app.getByRole('dialog', { name: `Promote "${expectedTitle}"` })
  await expect(dialog).toBeVisible()
  return dialog
}

async function publishRevision1(
  studioApp: ReturnType<Page['frameLocator']>,
  world: World,
): Promise<{ readonly privateKeyHex: string; readonly publicKeyHex: string }> {
  const dialog = await openPromoteDialog(studioApp, 'J3 Stock Rev 1')
  await dialog.locator('#promo-version').fill('1.0.0')
  await dialog.locator('#promo-notes').fill('Revision 1 baseline')
  await dialog.locator('#promo-cnc-review').check()
  await dialog.getByRole('button', { name: 'Signing key options' }).click()
  await dialog.locator('#promo-signing-key-id').fill(KEY_ID)
  await dialog.getByRole('button', { name: 'Generate signing key pair' }).click()
  await dialog.getByRole('button', { name: 'I am the key custodian' }).click()
  const privateKeyHex = await dialog
    .getByLabel('Private signing key (copy or download now)')
    .inputValue()
  expect(privateKeyHex).toMatch(/^[0-9a-f]{64}$/)
  const publicKeyText = (await dialog.locator('#promo-signing-public-key').textContent()) ?? ''
  const publicKeyHex = /[0-9a-f]{64}/.exec(publicKeyText)?.[0]
  if (publicKeyHex === undefined) {
    throw new Error(`Expected 64-char Ed25519 public key in UI, got: ${publicKeyText}`)
  }
  await dialog.getByRole('button', { name: 'Evaluate plan' }).click()
  await expect(dialog.getByText('Ready to promote')).toBeVisible()
  await expect(dialog.getByText(`Signed with key ${KEY_ID}`)).toBeVisible()
  const pub1Commit = world.waitForEvent(
    'commit',
    (event) =>
      event.path === PUBLISH_ORCH &&
      event.commit?.resource === 'catalog-publish' &&
      event.commit?.['version'] === '1.0.0',
    { sinceSeq: world.wireLog.length },
  )
  await dialog.getByRole('button', { name: 'Promote to PY' }).click()
  await pub1Commit
  await expect(dialog.getByText(/Promoted J3 Stock Rev 1 v1\.0\.0/)).toBeVisible()
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  return { privateKeyHex, publicKeyHex }
}

async function publishRevision2(
  studioApp: ReturnType<Page['frameLocator']>,
  world: World,
  privateKeyHex: string,
): Promise<void> {
  await studioApp.getByRole('tab', { name: 'JSON' }).click()
  await studioApp
    .getByLabel('Stack specification JSON')
    .fill(JSON.stringify(buildJ3StackSpec(2), null, 2))
  await studioApp.getByRole('button', { name: 'Apply to preview' }).click()

  const dialog = await openPromoteDialog(studioApp, 'J3 Stock Rev 2')
  await dialog.locator('#promo-version').fill('2.0.0')
  await dialog.locator('#promo-notes').fill('Revision 2 update')
  await dialog.locator('#promo-cnc-review').check()
  await dialog.getByRole('button', { name: 'Signing key options' }).click()
  await dialog.locator('#promo-signing-key-id').fill(KEY_ID)
  await dialog.locator('#promo-signing-private-key').fill(privateKeyHex)
  await dialog.getByRole('button', { name: 'Evaluate plan' }).click()
  await dialog.locator('#promo-replace-live').check()
  await dialog.getByRole('button', { name: 'Evaluate plan' }).click()
  await expect(dialog.getByText('Ready to promote')).toBeVisible()
  const pub2Commit = world.waitForEvent(
    'commit',
    (event) =>
      event.path === PUBLISH_ORCH &&
      event.commit?.resource === 'catalog-publish' &&
      event.commit?.['version'] === '2.0.0',
    { sinceSeq: world.wireLog.length },
  )
  await dialog.getByRole('button', { name: 'Promote to PY' }).click()
  await pub2Commit
  await expect(dialog.getByText(/Promoted J3 Stock Rev 2 v2\.0\.0/)).toBeVisible()
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
}

async function rollbackToRevision1(
  studioApp: ReturnType<Page['frameLocator']>,
  world: World,
): Promise<void> {
  const dialog = await openPromoteDialog(studioApp, 'J3 Stock Rev 2')
  await dialog.getByRole('button', { name: 'Evaluate plan' }).click()
  await dialog.locator('#promo-rollback-version').fill('1.0.0')
  await dialog.locator('#promo-rollback-reason').fill('Restore revision 1')
  await expect(dialog.getByText(/Currently live: v2\.0\.0 → restores v1\.0\.0/)).toBeVisible()
  await dialog.getByRole('button', { name: 'Roll back PY' }).click()
  await expect(dialog.getByText(/Confirm rollback of/)).toBeVisible()
  const rollbackCommit = world.waitForEvent(
    'commit',
    (event) =>
      event.path === ROLLBACK_ORCH &&
      event.commit?.resource === 'catalog-rollback' &&
      event.commit?.['targetVersion'] === '1.0.0',
    { sinceSeq: world.wireLog.length },
  )
  await dialog.getByRole('button', { name: 'Confirm rollback' }).click()
  await rollbackCommit
  await expect(dialog.getByText('Rolled back J3 Stock Rev 2')).toBeVisible()
  await expect(
    dialog.getByText('Restored version 1.0.0 in the EnterpriseOne Player catalog.'),
  ).toBeVisible()
}

async function verifyFreshPlayerRunsRevision1(playerPage: Page, world: World): Promise<void> {
  const playerApp = playerPage.frameLocator('#e1-classic-page')
  await playerPage.goto(
    world.jasUrl('player', {
      environment: 'JPY920',
      userId: 'J3_OPERATOR',
      role: '*ALL',
    }),
  )
  await expect(playerApp.getByText('J3 Stock Rev 1', { exact: true })).toBeVisible()
  await expect(playerApp.getByText('J3 Stock Rev 2', { exact: true })).toHaveCount(0)

  const sinceOpen = world.wireLog.length
  await playerApp.getByRole('button', { name: 'Open', exact: true }).click()
  await world.waitForEvent(
    'reply',
    (event) => event.path === GETSPEC_ORCH && event.status === 200,
    {
      sinceSeq: sinceOpen,
      timeoutMs: 10_000,
    },
  )
  await expect(playerApp.getByText('Revision 1 active')).toBeVisible()
  await expect(playerApp.getByText('Revision 2 active')).toHaveCount(0)
  await expect(playerApp.getByRole('button', { name: 'Load J3 rev 2' })).toHaveCount(0)

  const actionButton = playerApp.getByRole('button', { name: 'Load J3 rev 1' })
  await expect(actionButton).toBeVisible()
  const sinceAction = world.wireLog.length
  await actionButton.click()
  await world.waitForEvent('reply', (event) => event.path === STOCK_ORCH && event.status === 200, {
    sinceSeq: sinceAction,
    timeoutMs: 10_000,
  })
  await expect(playerApp.getByText('ITEM-1001', { exact: true }).first()).toBeVisible()
  await expect(playerApp.getByText('A-01-01', { exact: true })).toBeVisible()
  await expect(playerApp.getByText('120', { exact: true })).toBeVisible()
}

test('J3: Publish two revisions, roll back to revision 1, verify catalog and Media Object agree, and reopen Player', async ({
  browser,
}) => {
  const world = await createWorld({
    dist: { studio: STUDIO_DIST, player: PLAYER_DIST },
    environment: 'JPY920',
    userId: 'J3_PUBLISHER',
    role: '*ALL',
  })
  const studioContext = await browser.newContext()
  try {
    expect(world.state.catalogEntries()).toEqual([])
    expect(world.state.listMediaObjectRecords()).toEqual([])

    const studioPage = await studioContext.newPage()
    const studioApp = studioPage.frameLocator('#e1-classic-page')
    await studioPage.goto(
      world.jasUrl('studio', {
        environment: 'JPY920',
        userId: 'J3_PUBLISHER',
        role: '*ALL',
      }),
    )
    await importStackBuffer(studioApp, buildJ3StackSpec(1), 'J3 Stock Rev 1')

    const { privateKeyHex, publicKeyHex } = await publishRevision1(studioApp, world)
    const rev1ArchiveBytes = world.state.readMediaObjectBytes('GT55STACKS', [`${STACK_ID}_v1.0.0`])
    expect(rev1ArchiveBytes).toBeDefined()
    expect(world.state.readMediaObjectBytes('GT55STACKS', [STACK_ID])).toEqual(rev1ArchiveBytes)

    await publishRevision2(studioApp, world, privateKeyHex)
    const rev2ArchiveBytes = world.state.readMediaObjectBytes('GT55STACKS', [`${STACK_ID}_v2.0.0`])
    expect(rev2ArchiveBytes).toBeDefined()
    expect(Buffer.from(rev2ArchiveBytes ?? new Uint8Array())).not.toEqual(
      Buffer.from(rev1ArchiveBytes ?? new Uint8Array()),
    )
    expect(world.state.readMediaObjectBytes('GT55STACKS', [STACK_ID])).toEqual(rev2ArchiveBytes)

    await rollbackToRevision1(studioApp, world)
    const catalogRow = world.state.catalogEntries().find((row) => row.stackId === STACK_ID)
    expect(catalogRow).toMatchObject({
      stackId: STACK_ID,
      title: 'J3 Stock Rev 1',
      version: '1.0.0',
      mediaObjectKey: `${STACK_ID}_v1.0.0`,
      status: 'PUBLISHED',
    })
    expect(
      Buffer.from(world.state.readMediaObjectBytes('GT55STACKS', [STACK_ID]) ?? new Uint8Array()),
    ).toEqual(Buffer.from(rev1ArchiveBytes ?? new Uint8Array()))
    expect(
      Buffer.from(
        world.state.readMediaObjectBytes('GT55STACKS', [catalogRow?.mediaObjectKey ?? '']) ??
          new Uint8Array(),
      ),
    ).toEqual(Buffer.from(rev1ArchiveBytes ?? new Uint8Array()))
    await studioContext.close()

    world.setTrust({
      version: 1,
      publicKeys: { [KEY_ID]: publicKeyHex },
      allowedEnvironments: ['JPY920'],
    })
    const playerContext = await browser.newContext()
    try {
      await verifyFreshPlayerRunsRevision1(await playerContext.newPage(), world)
    } finally {
      await playerContext.close()
    }
    world.assertNoViolations()
  } finally {
    await studioContext.close().catch(() => undefined)
    await world.close()
  }
})

test('J3 negative control: missing rollback target sends zero rollback dispatch and split-brain version mismatch is refused by Player', async ({
  browser,
}) => {
  const world = await createWorld({
    dist: { studio: STUDIO_DIST, player: PLAYER_DIST },
    environment: 'JPY920',
    userId: 'J3_OPERATOR',
    role: '*ALL',
    trust: {
      version: 1,
      publicKeys: { 'py-neg-key': NEGATIVE_PUBLIC_KEY_HEX },
      allowedEnvironments: ['JPY920'],
    },
  })
  const rev1Spec = buildJ3StackSpec(1)
  const rev1SignedJson = JSON.stringify(signEd25519Envelope(rev1Spec, '1.0.0', 'JPY920'))
  world.state.seedPublishedStack({
    stackId: STACK_ID,
    title: 'J3 Stock Rev 1',
    role: '*ALL',
    version: '1.0.0',
    specBytes: rev1SignedJson,
  })

  // Part A: Studio refuses rollback to a non-existent archive version before dispatching rollback.
  const studioContext = await browser.newContext()
  try {
    const studioPage = await studioContext.newPage()
    const studioApp = studioPage.frameLocator('#e1-classic-page')
    await studioPage.goto(
      world.jasUrl('studio', {
        environment: 'JPY920',
        userId: 'J3_PUBLISHER',
        role: '*ALL',
      }),
    )
    await importStackBuffer(studioApp, rev1Spec, 'J3 Stock Rev 1')
    const dialog = await openPromoteDialog(studioApp, 'J3 Stock Rev 1')
    await dialog.getByRole('button', { name: 'Evaluate plan' }).click()
    await dialog.locator('#promo-rollback-version').fill('9.9.9')
    await dialog.locator('#promo-rollback-reason').fill('Test non-existent archive version')
    await expect(dialog.getByText(/Currently live: v1\.0\.0 → restores v9\.9\.9/)).toBeVisible()
    await dialog.getByRole('button', { name: 'Roll back PY' }).click()
    const sinceAttempt = world.wireLog.length
    await dialog.getByRole('button', { name: 'Confirm rollback' }).click()
    await expect(dialog.getByText('Rollback failed')).toBeVisible()
    expect(
      world.wireLog.some(
        (event) =>
          event.seq > sinceAttempt && event.kind === 'accept' && event.path === ROLLBACK_ORCH,
      ),
      'rollback to non-existent version must not dispatch E1STACKS_ORCH_ROLLBACK',
    ).toBe(false)
    expect(world.state.catalogEntries().find((row) => row.stackId === STACK_ID)?.version).toBe(
      '1.0.0',
    )
  } finally {
    await studioContext.close()
  }

  // Part B: Split-brain catalog row (F55STACKS says v2.0.0 while Media Object contains signed v1.0.0)
  // is refused by Player with zero stack action dispatch.
  world.state.writeCatalogRow({
    stackId: STACK_ID,
    role: '*ALL',
    title: 'J3 Stock Split Brain',
    subtitle: 'F55STACKS claims 2.0.0 while MO is signed 1.0.0',
    category: 'Operations',
    mediaObjectKey: `${STACK_ID}_v1.0.0`,
    mode: 'QUERY',
    status: 'PUBLISHED',
    version: '2.0.0',
    notes: '',
  })
  const playerContext = await browser.newContext()
  try {
    const playerPage = await playerContext.newPage()
    const playerApp = playerPage.frameLocator('#e1-classic-page')
    await playerPage.goto(
      world.jasUrl('player', {
        environment: 'JPY920',
        userId: 'J3_OPERATOR',
        role: '*ALL',
      }),
    )
    await expect(playerApp.getByText('J3 Stock Split Brain', { exact: true })).toBeVisible()
    const sinceOpen = world.wireLog.length
    await playerApp.getByRole('button', { name: 'Open', exact: true }).click()
    await world.waitForEvent(
      'reply',
      (event) => event.path === GETSPEC_ORCH && event.status === 200,
      { sinceSeq: sinceOpen, timeoutMs: 10_000 },
    )
    await expect(playerApp.getByText('Could not open app')).toBeVisible()
    await expect(
      playerApp.getByText(/version "2\.0\.0" does not match loaded Stack version "1\.0\.0"/i),
    ).toBeVisible()
    await expect(playerApp.getByRole('button', { name: 'Load J3 rev 1' })).toHaveCount(0)
    expect(
      world.wireLog.some(
        (event) => event.seq > sinceOpen && event.kind === 'accept' && event.path === STOCK_ORCH,
      ),
      'split-brain refusal must not dispatch stack actions',
    ).toBe(false)
    world.assertNoViolations()
  } finally {
    await playerContext.close()
    await world.close()
  }
})

test('J3 negative control: partial-commit publish leaves F55STACKS stale, settles to unknown, and blocks blind retry', async ({
  browser,
}) => {
  const world = await createWorld({
    dist: { studio: STUDIO_DIST, player: PLAYER_DIST },
    environment: 'JPY920',
    userId: 'J3_OPERATOR',
    role: '*ALL',
    trust: {
      version: 1,
      publicKeys: { 'py-neg-key': NEGATIVE_PUBLIC_KEY_HEX },
      allowedEnvironments: ['JPY920'],
    },
  })
  const rev1Spec = buildJ3StackSpec(1)
  const rev1SignedJson = JSON.stringify(signEd25519Envelope(rev1Spec, '1.0.0', 'JPY920'))
  world.state.seedPublishedStack({
    stackId: STACK_ID,
    title: 'J3 Stock Rev 1',
    role: '*ALL',
    version: '1.0.0',
    specBytes: rev1SignedJson,
  })
  world.armFault({ kind: 'partial-catalog-commit', path: PUBLISH_ORCH })
  const rev2Spec = buildJ3StackSpec(2)
  const studioContext = await browser.newContext()
  try {
    const studioPage = await studioContext.newPage()
    const studioApp = studioPage.frameLocator('#e1-classic-page')
    await studioPage.goto(
      world.jasUrl('studio', {
        environment: 'JPY920',
        userId: 'J3_PUBLISHER',
        role: '*ALL',
      }),
    )
    await importStackBuffer(studioApp, rev2Spec, 'J3 Stock Rev 2')
    const dialog = await openPromoteDialog(studioApp, 'J3 Stock Rev 2')
    await dialog.locator('#promo-version').fill('2.0.0')
    await dialog.locator('#promo-notes').fill('Revision 2 partial commit')
    await dialog.locator('#promo-cnc-review').check()
    await dialog.getByRole('button', { name: 'Evaluate plan' }).click()
    await dialog.locator('#promo-replace-live').check()
    await dialog.getByRole('button', { name: 'Evaluate plan' }).click()
    await expect(dialog.getByTitle('No blockers', { exact: true })).toBeVisible()
    await expect(dialog.getByTitle('Unsigned', { exact: true })).toBeVisible()
    const sincePartial = world.wireLog.length
    await dialog.getByRole('button', { name: 'Promote to PY' }).click()
    await expect(dialog.getByText('Promotion unconfirmed')).toBeVisible()
    expect(
      world.wireLog.filter(
        (event) =>
          event.seq > sincePartial && event.kind === 'accept' && event.path === PUBLISH_ORCH,
      ),
    ).toHaveLength(1)

    // Blind retry while the partial-commit claim is unresolved must be refused with zero extra publish calls.
    await dialog.getByRole('button', { name: 'Promote to PY' }).click()
    await expect(dialog.getByText('Promotion failed')).toBeVisible()
    expect(
      world.wireLog.filter(
        (event) =>
          event.seq > sincePartial && event.kind === 'accept' && event.path === PUBLISH_ORCH,
      ),
    ).toHaveLength(1)
    world.assertNoViolations()
  } finally {
    await studioContext.close()
    await world.close()
  }
})
