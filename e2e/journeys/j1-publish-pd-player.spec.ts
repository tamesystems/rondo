import { test, expect, type Page } from '@playwright/test'
import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { createWorld, type World } from '@tamesystems/e2e-world/testing'

// J1: empty JPD920 catalog -> Studio promotes a fixture stack to PD with signing -> exact
// Media Object bytes are read back from World state -> fresh Classic Player context loads it.
// The negative control injects a deliberately HMAC-signed v1 payload and proves PD refuses it.
// Expected red on main: PD promotion emits HMAC v1, which the PD player rejects, and the
// Classic Player boots with no trust configuration. Becomes green after Ed25519 + trust wiring.

const ROOT = resolve(process.cwd())
const FIXTURE_PATH = resolve(ROOT, 'e2e', 'fixtures', 'j1-stack.json')
const STUDIO_DIST = resolve(ROOT, 'apps', 'studio', 'dist')
const PLAYER_DIST = resolve(ROOT, 'apps', 'player', 'dist')
const STACK_ID = 'e2e-j1-stock'
const STACK_VERSION = '1.0.0'
const MEDIA_KEY = `${STACK_ID}_v${STACK_VERSION}`
const PUBLISH_ORCH = '/jderest/orchestrator/E1STACKS_ORCH_PUBLISH'
const GETSPEC_ORCH = '/jderest/orchestrator/E1STACKS_ORCH_GETSPEC'
const STOCK_ORCH = '/jderest/orchestrator/ORCH_STOCK_LOOKUP'
const HMAC_SECRET = 'j1-hmac-signing-secret'
const JAS_TRUST = {
  publicKeys: { 'pd-key': 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a' },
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

function buildHmacEnvelope(spec: Record<string, unknown>): Record<string, unknown> {
  const signedAt = '2026-12-15T00:00:00.000Z'
  const environment = 'JPD920'
  const keyId = 'pd-key'
  const message = [
    'e1-signed-stack-v1',
    STACK_VERSION,
    environment,
    signedAt,
    keyId,
    canonicalize(spec),
  ].join('\n')
  const signature = createHmac('sha256', HMAC_SECRET).update(message).digest('hex')
  return {
    format: 'e1-signed-stack-v1',
    version: STACK_VERSION,
    environment,
    signedAt,
    algorithm: 'HMAC-SHA256',
    keyId,
    signature,
    spec,
  }
}

async function startWorld(): Promise<World> {
  return createWorld({
    dist: { studio: STUDIO_DIST, player: PLAYER_DIST },
    environment: 'JPD920',
    userId: 'J1_USER',
    role: '*ALL',
    trust: JAS_TRUST,
  })
}

async function openImportDialog(app: ReturnType<Page['frameLocator']>): Promise<void> {
  const more = app.getByLabel('More Stack tools')
  await expect(more).toBeVisible()
  await more.click()
  await app.getByRole('button', { name: 'Import .stack.json' }).click()
}

async function importFixtureStack(app: ReturnType<Page['frameLocator']>): Promise<void> {
  await openImportDialog(app)
  const dialog = app.getByRole('dialog', { name: /Import \.stack\.json/ })
  await expect(dialog).toBeVisible()
  await dialog.locator('input[type="file"]').setInputFiles(FIXTURE_PATH)
  await expect(dialog.getByText('J1 Stock Lookup')).toBeVisible()
  await expect(dialog.getByText('Valid Stack')).toBeVisible()
  await dialog.getByRole('button', { name: 'Import Stack' }).click()
  await expect(app.getByText('Imported J1 Stock Lookup')).toBeVisible()
}

async function openPromotionDialog(app: ReturnType<Page['frameLocator']>): Promise<void> {
  const promote = app.getByRole('button', { name: 'Promote', exact: true })
  if (!(await promote.isVisible())) {
    await app.getByLabel('More Stack tools').click()
  }
  await promote.click()
}

async function promoteToPd(app: ReturnType<Page['frameLocator']>, world: World): Promise<void> {
  await openPromotionDialog(app)
  const dialog = app.getByRole('dialog', { name: /Promote "J1 Stock Lookup"/ })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: /PD \(JPD920\)/ }).click()
  await dialog.getByLabel('HMAC-SHA256 Signing Secret (Required for Production)').fill(HMAC_SECRET)
  await dialog.getByRole('button', { name: 'Evaluate Plan' }).click()
  await expect(dialog.getByText('Ready to promote')).toBeVisible()
  const promoteButton = dialog.getByRole('button', { name: 'Promote to PD' })
  await expect(promoteButton).toBeEnabled()
  const publishCommit = world.waitForEvent(
    'commit',
    (event) => event.path === PUBLISH_ORCH && event.commit?.resource === 'catalog-publish',
    { sinceSeq: world.wireLog.length },
  )
  await promoteButton.click()
  await publishCommit
  await expect(dialog.getByText(/Promoted J1 Stock Lookup v1\.0\.0/)).toBeVisible()
}

function publishedSpecJson(world: World): string {
  const accept = world.wireLog.find(
    (event) => event.kind === 'accept' && event.path === PUBLISH_ORCH,
  )
  const body = accept?.body
  if (
    typeof body !== 'object' ||
    body === null ||
    !Array.isArray((body as { inputs?: unknown }).inputs)
  ) {
    throw new Error('Publish request was not captured in the World wire log.')
  }
  const inputs = (body as { inputs: readonly { name?: unknown; value?: unknown }[] }).inputs
  const specInput = inputs.find(
    (input) => input.name === 'SPEC_JSON' && typeof input.value === 'string',
  )
  if (specInput === undefined) {
    throw new Error('Publish request did not include SPEC_JSON.')
  }
  return specInput.value as string
}

test('J1: Studio promotes fixture to JPD920, exact bytes persist, and fresh PD Classic Player runs it', async ({
  browser,
}) => {
  const world = await startWorld()
  const studioContext = await browser.newContext()
  try {
    expect(world.state.catalogEntries()).toEqual([])
    expect(world.state.listMediaObjectRecords()).toEqual([])

    const studioPage = await studioContext.newPage()
    const studioApp = studioPage.frameLocator('#e1-classic-page')
    await studioPage.goto(
      world.jasUrl('studio', {
        environment: 'JPD920',
        userId: 'J1_PUBLISHER',
        role: '*ALL',
      }),
    )
    await importFixtureStack(studioApp)
    await promoteToPd(studioApp, world)

    const specJson = publishedSpecJson(world)
    const expectedBytes = Buffer.from(specJson, 'utf8')
    const stored = world.state.readMediaObjectBytes('GT55STACKS', [MEDIA_KEY])
    expect(stored, `Media Object ${MEDIA_KEY} must be stored in F00165`).toBeDefined()
    expect(Buffer.from(stored ?? new Uint8Array())).toEqual(expectedBytes)
    expect(world.state.readMediaObjectText('GT55STACKS', [STACK_ID])).toBe(specJson)

    const row = world.state.catalogEntries().find((entry) => entry.stackId === STACK_ID)
    expect(row).toMatchObject({
      stackId: STACK_ID,
      title: 'J1 Stock Lookup',
      mediaObjectKey: MEDIA_KEY,
      status: 'PUBLISHED',
      version: STACK_VERSION,
      role: '*ALL',
    })
    await studioContext.close()

    const playerContext = await browser.newContext()
    try {
      const playerPage = await playerContext.newPage()
      const playerApp = playerPage.frameLocator('#e1-classic-page')
      await playerPage.goto(
        world.jasUrl('player', {
          environment: 'JPD920',
          userId: 'J1_OPERATOR',
          role: '*ALL',
        }),
      )
      await expect(playerApp.getByText('J1 Stock Lookup', { exact: true })).toBeVisible()
      const openButton = playerApp.getByRole('button', { name: /Open Stack/ })
      await expect(openButton).toBeVisible()
      const sinceOpen = world.wireLog.length
      await openButton.click()
      await world.waitForEvent(
        'reply',
        (event) => event.path === GETSPEC_ORCH && event.status === 200,
        { sinceSeq: sinceOpen, timeoutMs: 10_000 },
      )

      const action = playerApp.getByRole('button', { name: 'Load J1 stock' })
      const openError = playerApp
        .getByText(/Could not open Stack|failed verification|Legacy HMAC-SHA256/i)
        .first()
      await expect(action.or(openError)).toBeVisible()
      const errorVisible = await openError.isVisible()
      let trustFailure = ''
      if (errorVisible) {
        trustFailure = (
          await playerApp
            .getByText(/Legacy HMAC-SHA256 Stack envelopes are not accepted/i)
            .allTextContents()
        ).join(' ')
        if (trustFailure === '') {
          trustFailure = (await openError.textContent()) ?? ''
        }
      }
      expect(
        errorVisible,
        `PD Classic Player refused the stack after a successful publish (trust failure): ${trustFailure}`,
      ).toBe(false)
      await expect(action).toBeVisible()

      const sinceAction = world.wireLog.length
      await action.click()
      await world.waitForEvent(
        'reply',
        (event) => event.path === STOCK_ORCH && event.status === 200,
        { sinceSeq: sinceAction, timeoutMs: 10_000 },
      )
      await expect(playerApp.getByText('ITEM-1001')).toBeVisible()
      await expect(playerApp.getByText('120', { exact: true })).toBeVisible()
      expect(
        world.wireLog.some((event) => event.kind === 'accept' && event.path === STOCK_ORCH),
      ).toBe(true)
    } finally {
      await playerContext.close()
    }
    world.assertNoViolations()
  } finally {
    await studioContext.close().catch(() => undefined)
    await world.close()
  }
})

test('J1 negative control: deliberately HMAC-signed payload injected into the World catalog is refused by PD player', async ({
  browser,
}) => {
  const world = await startWorld()
  const context = await browser.newContext()
  try {
    const fixtureSpec = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')) as Record<string, unknown>
    const envelope = buildHmacEnvelope(fixtureSpec)
    const specJson = JSON.stringify(envelope)
    world.state.seedPublishedStack({
      stackId: STACK_ID,
      title: 'J1 Stock Lookup',
      subtitle: 'Deliberately HMAC-signed negative control',
      category: 'Operations',
      role: '*ALL',
      mode: 'QUERY',
      status: 'PUBLISHED',
      version: STACK_VERSION,
      specBytes: specJson,
    })
    expect(world.state.readMediaObjectText('GT55STACKS', [MEDIA_KEY])).toBe(specJson)

    const page = await context.newPage()
    const app = page.frameLocator('#e1-classic-page')
    await page.goto(
      world.jasUrl('player', {
        environment: 'JPD920',
        userId: 'J1_OPERATOR',
        role: '*ALL',
      }),
    )
    await expect(app.getByText('J1 Stock Lookup', { exact: true })).toBeVisible()
    const sinceOpen = world.wireLog.length
    await app.getByRole('button', { name: /Open Stack/ }).click()
    await world.waitForEvent(
      'reply',
      (event) => event.path === GETSPEC_ORCH && event.status === 200,
      { sinceSeq: sinceOpen, timeoutMs: 10_000 },
    )
    await expect(
      app.getByText(/Legacy HMAC-SHA256 Stack envelopes are not accepted in Production/i),
    ).toBeVisible()
    await expect(app.getByRole('button', { name: 'Load J1 stock' })).toHaveCount(0)
    expect(
      world.wireLog.some((event) => event.kind === 'accept' && event.path === STOCK_ORCH),
    ).toBe(false)
    world.assertNoViolations()
  } finally {
    await context.close()
    await world.close()
  }
})
