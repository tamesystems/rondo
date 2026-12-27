import { test, expect, type Browser } from '@playwright/test'
import { createHmac, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { createWorld, type World } from '@tamesystems/e2e-world/testing'

// J2: PD trust refusal matrix.
// Proves the PD Classic Player refuses tampered, unknown-key, unsigned, and HMAC payloads, and
// refuses when deployment trust pins are missing. Each refusal is paired with a valid pinned v2
// run, and every refusal is asserted against the World wire log to cause zero stack-action
// AIS dispatch (only catalog discovery/read calls may occur).

const ROOT = resolve(process.cwd())
const FIXTURE_PATH = resolve(ROOT, 'e2e', 'fixtures', 'j1-stack.json')
const STUDIO_DIST = resolve(ROOT, 'apps', 'studio', 'dist')
const PLAYER_DIST = resolve(ROOT, 'apps', 'player', 'dist')
const STACK_ID = 'e2e-j2-stock'
const STACK_VERSION = '1.0.0'
const MEDIA_KEY = `${STACK_ID}_v${STACK_VERSION}`
const GETSPEC_ORCH = '/jderest/orchestrator/E1STACKS_ORCH_GETSPEC'
const STOCK_ORCH = '/jderest/orchestrator/ORCH_STOCK_LOOKUP'
const CATALOG_READ_PATHS: ReadonlySet<string> = new Set([
  '/jderest/orchestrator/E1STACKS_ORCH_USERROLES',
  '/jderest/orchestrator/E1STACKS_ORCH_STACKLIST',
  GETSPEC_ORCH,
])

// RFC 8032 test vector #1 (pinned key) and #2 (unpinned rogue key).
const PINNED_PRIVATE_KEY_HEX = '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60'
const PINNED_PUBLIC_KEY_HEX = 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a'
const ROGUE_PRIVATE_KEY_HEX = '4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb'
const HMAC_SECRET = 'j2-hmac-refusal-secret'
const JAS_TRUST = {
  version: 1 as const,
  publicKeys: { 'pd-key': PINNED_PUBLIC_KEY_HEX },
  allowedEnvironments: ['JPD920'],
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

function loadJ2FixtureSpec(): Record<string, unknown> {
  const base = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')) as Record<string, unknown>
  const meta = base['meta'] as Record<string, unknown>
  return {
    ...base,
    meta: {
      ...meta,
      id: STACK_ID,
      title: 'J2 Stock Lookup',
      subtitle: 'Pinned PD trust verification stack',
    },
  }
}

function signEd25519Envelope(
  spec: Record<string, unknown>,
  options: {
    readonly privateKeyHex: string
    readonly keyId: string
    readonly environment?: string | undefined
  },
): Record<string, unknown> {
  const signedAt = '2026-12-15T00:00:00.000Z'
  const environment = options.environment ?? 'JPD920'
  const message = [
    'e1-signed-stack-v2',
    STACK_VERSION,
    environment,
    signedAt,
    options.keyId,
    canonicalize(spec),
  ].join('\n')
  const seed = Buffer.from(options.privateKeyHex, 'hex')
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
    keyId: options.keyId,
    signature,
    spec,
  }
}

function verifyEd25519Envelope(envelope: Record<string, unknown>, publicKeyHex: string): boolean {
  const read = (field: string): string => {
    const val = envelope[field]
    return typeof val === 'string' ? val : ''
  }
  const message = [
    'e1-signed-stack-v2',
    read('version'),
    read('environment'),
    read('signedAt'),
    read('keyId'),
    canonicalize(envelope['spec']),
  ].join('\n')
  const der = Buffer.from(`302a300506032b6570032100${publicKeyHex}`, 'hex')
  const key = createPublicKey({ key: der, format: 'der', type: 'spki' })
  return verify(null, Buffer.from(message, 'utf8'), key, Buffer.from(read('signature'), 'hex'))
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

function seedStack(world: World, specBytes: string, subtitle: string): void {
  world.state.seedPublishedStack({
    stackId: STACK_ID,
    title: 'J2 Stock Lookup',
    subtitle,
    category: 'Operations',
    role: '*ALL',
    mode: 'QUERY',
    status: 'PUBLISHED',
    version: STACK_VERSION,
    specBytes,
  })
  expect(world.state.readMediaObjectText('GT55STACKS', [MEDIA_KEY])).toBe(specBytes)
}

async function assertRefusedWithZeroDispatch(
  browser: Browser,
  world: World,
  options: { readonly label: string; readonly expectedError: RegExp },
): Promise<void> {
  const context = await browser.newContext()
  try {
    const page = await context.newPage()
    const app = page.frameLocator('#e1-classic-page')
    const sinceStart = world.wireLog.length
    await page.goto(
      world.jasUrl('player', {
        environment: 'JPD920',
        userId: 'J2_OPERATOR',
        role: '*ALL',
      }),
    )
    await expect(app.getByText('J2 Stock Lookup', { exact: true })).toBeVisible()
    const sinceOpen = world.wireLog.length
    await app.getByRole('button', { name: 'Open', exact: true }).click()
    await world.waitForEvent(
      'reply',
      (event) => event.path === GETSPEC_ORCH && event.status === 200,
      { sinceSeq: sinceOpen, timeoutMs: 10_000 },
    )
    await expect(app.getByText('Could not open app')).toBeVisible()
    await expect(app.getByText(options.expectedError)).toBeVisible()
    await expect(app.getByRole('button', { name: 'Load J1 stock' })).toHaveCount(0)

    const aisAccepts = world.wireLog
      .filter((event) => event.seq > sinceStart && event.kind === 'accept')
      .filter((event) => event.path.startsWith('/jderest/'))
    const nonCatalogDispatches = aisAccepts.filter((event) => {
      if (CATALOG_READ_PATHS.has(event.path)) {
        return false
      }
      if (
        event.path === '/jderest/v2/dataservice' &&
        typeof event.body === 'object' &&
        event.body !== null &&
        (event.body as { targetName?: unknown }).targetName === 'F00950'
      ) {
        return false
      }
      return true
    })
    expect(
      nonCatalogDispatches,
      `${options.label}: refusal must cause zero AIS stack-action dispatch`,
    ).toEqual([])
    expect(
      world.wireLog.some(
        (event) => event.seq > sinceStart && event.kind === 'accept' && event.path === STOCK_ORCH,
      ),
      `${options.label}: must not dispatch ${STOCK_ORCH}`,
    ).toBe(false)
  } finally {
    await context.close()
  }
}

async function assertValidPinnedV2Runs(
  browser: Browser,
  world: World,
  validEnvelopeJson: string,
  label: string,
): Promise<void> {
  world.setTrust(JAS_TRUST)
  seedStack(world, validEnvelopeJson, `Paired valid pinned v2 run after ${label}`)
  const context = await browser.newContext()
  try {
    const page = await context.newPage()
    const app = page.frameLocator('#e1-classic-page')
    await page.goto(
      world.jasUrl('player', {
        environment: 'JPD920',
        userId: 'J2_OPERATOR',
        role: '*ALL',
      }),
    )
    await expect(app.getByText('J2 Stock Lookup', { exact: true })).toBeVisible()
    const sinceOpen = world.wireLog.length
    await app.getByRole('button', { name: 'Open', exact: true }).click()
    await world.waitForEvent(
      'reply',
      (event) => event.path === GETSPEC_ORCH && event.status === 200,
      { sinceSeq: sinceOpen, timeoutMs: 10_000 },
    )
    const action = app.getByRole('button', { name: 'Load J1 stock' })
    await expect(action).toBeVisible()
    const sinceAction = world.wireLog.length
    await action.click()
    await world.waitForEvent(
      'reply',
      (event) => event.path === STOCK_ORCH && event.status === 200,
      {
        sinceSeq: sinceAction,
        timeoutMs: 10_000,
      },
    )
    await expect(app.getByText('ITEM-1001', { exact: true }).first()).toBeVisible()
    await expect(app.getByText('A-01-01', { exact: true })).toBeVisible()
    await expect(app.getByText('120', { exact: true })).toBeVisible()
    expect(
      world.wireLog.some(
        (event) => event.seq > sinceAction && event.kind === 'accept' && event.path === STOCK_ORCH,
      ),
      `paired valid v2 run after ${label} must dispatch ${STOCK_ORCH}`,
    ).toBe(true)
  } finally {
    await context.close()
  }
}

test('J2: PD refuses tampered, unknown-key, unsigned, HMAC and missing-pin runs with zero dispatch, each paired with a valid pinned v2 run', async ({
  browser,
}) => {
  const world = await createWorld({
    dist: { studio: STUDIO_DIST, player: PLAYER_DIST },
    environment: 'JPD920',
    userId: 'J2_OPERATOR',
    role: '*ALL',
    trust: JAS_TRUST,
  })
  try {
    const spec = loadJ2FixtureSpec()
    const validEnvelope = signEd25519Envelope(spec, {
      privateKeyHex: PINNED_PRIVATE_KEY_HEX,
      keyId: 'pd-key',
    })
    expect(verifyEd25519Envelope(validEnvelope, PINNED_PUBLIC_KEY_HEX)).toBe(true)
    const validEnvelopeJson = JSON.stringify(validEnvelope)

    const tamperedSpec = {
      ...spec,
      meta: {
        ...(spec['meta'] as Record<string, unknown>),
        subtitle: 'TAMPERED AFTER SIGNING',
      },
    }
    const tamperedEnvelope = { ...validEnvelope, spec: tamperedSpec }
    expect(verifyEd25519Envelope(tamperedEnvelope, PINNED_PUBLIC_KEY_HEX)).toBe(false)

    const unknownKeyEnvelope = signEd25519Envelope(spec, {
      privateKeyHex: ROGUE_PRIVATE_KEY_HEX,
      keyId: 'rogue-key',
    })

    const refusalCases: readonly {
      readonly id: string
      readonly trust: typeof JAS_TRUST | undefined
      readonly specJson: string
      readonly expectedError: RegExp
    }[] = [
      {
        id: 'tampered-ed25519-v2',
        trust: JAS_TRUST,
        specJson: JSON.stringify(tamperedEnvelope),
        expectedError: /Ed25519 signature verification failed/i,
      },
      {
        id: 'unknown-key-ed25519-v2',
        trust: JAS_TRUST,
        specJson: JSON.stringify(unknownKeyEnvelope),
        expectedError: /Unknown Ed25519 signing key "rogue-key"/i,
      },
      {
        id: 'unsigned-spec',
        trust: JAS_TRUST,
        specJson: JSON.stringify(spec),
        expectedError: /Unsigned Stack definition rejected by signature verification policy/i,
      },
      {
        id: 'legacy-hmac-v1',
        trust: JAS_TRUST,
        specJson: JSON.stringify(buildHmacEnvelope(spec)),
        expectedError: /Unsigned Stack definition rejected by signature verification policy/i,
      },
      {
        id: 'missing-trust-pins',
        trust: undefined,
        specJson: validEnvelopeJson,
        expectedError:
          /Pinned Ed25519 public keys are required when signature enforcement is enabled/i,
      },
    ]

    for (const testCase of refusalCases) {
      world.setTrust(testCase.trust)
      seedStack(world, testCase.specJson, `J2 refusal case: ${testCase.id}`)
      await assertRefusedWithZeroDispatch(browser, world, {
        label: testCase.id,
        expectedError: testCase.expectedError,
      })
      await assertValidPinnedV2Runs(browser, world, validEnvelopeJson, testCase.id)
    }

    world.assertNoViolations()
  } finally {
    await world.close()
  }
})
