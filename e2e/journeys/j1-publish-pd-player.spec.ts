import { test, expect, type Page } from '@playwright/test'
import { createHmac, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { createWorld, type World } from '@tamesystems/e2e-world/testing'

// J1: empty JPD920 catalog -> Studio promotes a fixture stack to PD with an Ed25519 signing
// key from the real wizard UI -> exact Media Object bytes are read back from World state ->
// a fresh pinned PD Classic Player loads the trust manifest and runs the stack. Negative
// controls seed HMAC v1, unsigned and unverified v2 payloads and prove PD refuses each with
// zero stack-action dispatch.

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
  version: 1 as const,
  publicKeys: { 'pd-key': 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a' },
  allowedEnvironments: ['JPD920'],
}
const KEY_ID = 'pd-key-2026'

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

const JAS_PRIVATE_KEY_HEX = '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60'

function buildEd25519Envelope(
  spec: Record<string, unknown>,
  environment: string,
  keyId = 'pd-key',
): Record<string, unknown> {
  const signedAt = '2026-12-15T00:00:00.000Z'
  const message = [
    'e1-signed-stack-v2',
    STACK_VERSION,
    environment,
    signedAt,
    keyId,
    canonicalize(spec),
  ].join('\n')
  const seed = Buffer.from(JAS_PRIVATE_KEY_HEX, 'hex')
  const prefix = Buffer.from('302e020100300506032b657004220420', 'hex')
  const key = createPrivateKey({
    key: Buffer.concat([prefix, seed]),
    format: 'der',
    type: 'pkcs8',
  })
  const signature = sign(null, Buffer.from(message, 'utf8'), key).toString('hex')
  return {
    format: 'e1-signed-stack-v2',
    version: STACK_VERSION,
    environment,
    signedAt,
    algorithm: 'Ed25519',
    keyId,
    signature,
    spec,
  }
}

function readEnvelopeString(envelope: Record<string, unknown>, key: string): string {
  const value = envelope[key]
  return typeof value === 'string' ? value : ''
}

function verifyEd25519Envelope(envelope: Record<string, unknown>, publicKeyHex: string): boolean {
  const spec = envelope['spec']
  const message = [
    'e1-signed-stack-v2',
    readEnvelopeString(envelope, 'version'),
    readEnvelopeString(envelope, 'environment'),
    readEnvelopeString(envelope, 'signedAt'),
    readEnvelopeString(envelope, 'keyId'),
    canonicalize(spec),
  ].join('\n')
  const der = Buffer.from(`302a300506032b6570032100${publicKeyHex}`, 'hex')
  const key = createPublicKey({ key: der, format: 'der', type: 'spki' })
  const signature = Buffer.from(readEnvelopeString(envelope, 'signature'), 'hex')
  return verify(null, Buffer.from(message, 'utf8'), key, signature)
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

async function promoteToPd(app: ReturnType<Page['frameLocator']>, world: World): Promise<string> {
  await openPromotionDialog(app)
  const dialog = app.getByRole('dialog', { name: /Promote "J1 Stock Lookup"/ })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: /PD \(JPD920\)/ }).click()
  await dialog.locator('#promo-notes').fill('Initial PD release')
  await dialog.locator('#promo-cnc-review').check()
  await dialog.locator('#promo-signing-key-id').fill(KEY_ID)
  await dialog.getByRole('button', { name: 'Generate signing key pair' }).click()
  await dialog.getByRole('button', { name: 'I am the key custodian' }).click()
  const privateKey = await dialog
    .getByLabel('Private signing key (copy or download now)')
    .inputValue()
  expect(privateKey).toMatch(/^[0-9a-f]{64}$/)
  const publicKeyText = (await dialog.locator('#promo-signing-public-key').textContent()) ?? ''
  const publicKeyHex = /[0-9a-f]{64}/.exec(publicKeyText)?.[0]
  if (publicKeyHex === undefined) {
    throw new Error(`Signing key UI did not expose a 64-char public key: ${publicKeyText}`)
  }
  await dialog.getByRole('button', { name: 'Evaluate plan' }).click()
  await expect(dialog.getByText('Ready to promote')).toBeVisible()
  await expect(dialog.getByText(/Signed with key pd-key-2026/)).toBeVisible()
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
  await expect(dialog.locator('#promo-signing-private-key')).toHaveValue('')
  await expect(dialog.getByLabel('Private signing key (copy or download now)')).toHaveCount(0)
  return publicKeyHex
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
    const publicKeyHex = await promoteToPd(studioApp, world)

    const specJson = publishedSpecJson(world)
    const envelope = JSON.parse(specJson) as Record<string, unknown>
    expect(envelope['format']).toBe('e1-signed-stack-v2')
    expect(envelope['algorithm']).toBe('Ed25519')
    expect(envelope['environment']).toBe('JPD920')
    expect(envelope['keyId']).toBe(KEY_ID)
    expect(envelope['signature']).toMatch(/^[0-9a-f]{128}$/)
    expect(specJson).not.toContain('HMAC-SHA256')
    expect(verifyEd25519Envelope(envelope, publicKeyHex)).toBe(true)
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

    world.setTrust({
      version: 1,
      publicKeys: { [KEY_ID]: publicKeyHex },
      allowedEnvironments: ['JPD920'],
    })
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
      const openButton = playerApp.getByRole('button', { name: 'Open', exact: true })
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
        .getByText(/Could not open app|failed verification|Legacy HMAC-SHA256/i)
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
      await expect(playerApp.getByText('ITEM-1001', { exact: true })).toHaveCount(2)
      await expect(playerApp.getByText('ITEM-1001', { exact: true }).first()).toBeVisible()
      await expect(playerApp.getByText('A-01-01', { exact: true })).toBeVisible()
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

test('J1 negative control: HMAC v1, unsigned and unverified v2 payloads are refused by the PD player with zero dispatch', async ({
  browser,
}) => {
  const world = await startWorld()
  const context = await browser.newContext()
  try {
    const fixtureSpec = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')) as Record<string, unknown>
    const wrongEnvironmentEnvelope = buildEd25519Envelope(fixtureSpec, 'JPY920')
    expect(verifyEd25519Envelope(wrongEnvironmentEnvelope, JAS_TRUST.publicKeys['pd-key'])).toBe(
      true,
    )
    const witnesses: readonly {
      readonly id: string
      readonly specJson: string
      readonly expectedError: RegExp
    }[] = [
      {
        id: 'legacy-hmac-v1',
        specJson: JSON.stringify(buildHmacEnvelope(fixtureSpec)),
        expectedError: /Unsigned Stack definition rejected by signature verification policy/i,
      },
      {
        id: 'unsigned-stack-spec',
        specJson: JSON.stringify(fixtureSpec),
        expectedError: /Unsigned Stack definition rejected by signature verification policy/i,
      },
      {
        id: 'unverified-ed25519-v2',
        specJson: JSON.stringify({
          format: 'e1-signed-stack-v2',
          version: STACK_VERSION,
          environment: 'JPD920',
          signedAt: '2026-12-15T00:00:00.000Z',
          algorithm: 'Ed25519',
          keyId: 'unknown-key',
          signature: '00'.repeat(64),
          spec: fixtureSpec,
        }),
        expectedError: /Unknown Ed25519 signing key "unknown-key"/i,
      },
      {
        id: 'wrong-environment-valid-ed25519-v2',
        specJson: JSON.stringify(wrongEnvironmentEnvelope),
        expectedError: /does not match expected environment "JPD920"/i,
      },
    ]
    for (const witness of witnesses) {
      world.state.seedPublishedStack({
        stackId: STACK_ID,
        title: 'J1 Stock Lookup',
        subtitle: `Deliberately ${witness.id} negative control`,
        category: 'Operations',
        role: '*ALL',
        mode: 'QUERY',
        status: 'PUBLISHED',
        version: STACK_VERSION,
        specBytes: witness.specJson,
      })
      expect(world.state.readMediaObjectText('GT55STACKS', [MEDIA_KEY]), witness.id).toBe(
        witness.specJson,
      )

      const page = await context.newPage()
      try {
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
        await app.getByRole('button', { name: 'Open', exact: true }).click()
        await world.waitForEvent(
          'reply',
          (event) => event.path === GETSPEC_ORCH && event.status === 200,
          { sinceSeq: sinceOpen, timeoutMs: 10_000 },
        )
        await expect(app.getByText('Could not open app')).toBeVisible()
        await expect(app.getByText(witness.expectedError)).toBeVisible()
        await expect(app.getByRole('button', { name: 'Load J1 stock' })).toHaveCount(0)
        expect(
          world.wireLog.some((event) => event.kind === 'accept' && event.path === STOCK_ORCH),
          `${witness.id} must not dispatch the stack action`,
        ).toBe(false)
      } finally {
        await page.close()
      }
    }
    world.assertNoViolations()
  } finally {
    await context.close()
    await world.close()
  }
})
