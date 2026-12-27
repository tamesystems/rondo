import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import { afterEach, describe, expect, it } from 'vite-plus/test'

import {
  TRUST_MANIFEST_FILE,
  TRUST_MANIFEST_GLOBAL,
  buildStackTrustManifest,
  parseStackTrustManifest,
  parseStackTrustManifestScript,
  readStackTrustManifestGlobal,
  renderStackTrustManifestScript,
  trustManifestToVerifyOptions,
  type EnterpriseOne,
  type StackTrustManifest,
} from '@tamesystems/rondo-host'
import { browseResponse, createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'

import { packageClassicPage, readZipEntries } from '../../../packages/rondo-packager/src/index.ts'
import {
  applyClassicPageTrustManifest,
  verifyDistDigest,
  writeDistDigest,
} from '../../../scripts/check-registry.ts'
import {
  buildPromotionPlan,
  createStackHostController,
  DEFAULT_ENVIRONMENT_PROFILES,
  DEFAULT_STACK_CATALOG_CONFIG,
  generateEd25519SigningKeyPair,
  loadJdeStackSpec,
  publishJdeStackSpec,
  resolveHostTrustPolicy,
  signStackSpecEd25519,
  verifySignedStackEnvelope,
  type StackSpec,
} from './core.ts'

const SPEC: StackSpec = {
  version: 1,
  meta: { id: 'ed25519-e2e', title: 'Ed25519 E2E Stack' },
  initialCard: 'main',
  initialState: {},
  orchestrations: {},
  cards: [{ id: 'main', title: 'Main', blocks: [] }],
}

function readInputValues(call: { readonly payload?: unknown }): Readonly<Record<string, string>> {
  const payload = call.payload as { readonly inputs?: readonly { name: string; value: string }[] }
  const inputs = payload.inputs ?? []
  return Object.fromEntries(inputs.map((input) => [input.name, input.value]))
}

function createFakeMediaObjectBackend(initialVersion = '') {
  const mediaObjects = new Map<string, string>()
  let publishedVersion = initialVersion
  const fake = createFakeOrchestrationClient((call) => {
    const byName = readInputValues(call)
    if (call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.publishOrchestration) {
      const stackId = byName['STACK_ID'] ?? ''
      const version = byName['VERSION'] ?? ''
      const json = byName['SPEC_JSON'] ?? ''
      publishedVersion = version
      mediaObjects.set(stackId, json)
      if (version !== '') {
        mediaObjects.set(`${stackId}_v${version}`, json)
      }
      return { jde__status: 'SUCCESS' }
    }
    if (call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.stackSpecOrchestration) {
      return { text: mediaObjects.get(byName['NAME'] ?? '') ?? '' }
    }
    if (call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.userRolesOrchestration) {
      return browseResponse(DEFAULT_STACK_CATALOG_CONFIG.userRolesForm, [{ F95921_FRROLE: '*ALL' }])
    }
    if (call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.stackListOrchestration) {
      return browseResponse(DEFAULT_STACK_CATALOG_CONFIG.stackListForm, [
        {
          F55STACKS_KY: SPEC.meta.id,
          F55STACKS_DL01: SPEC.meta.title,
          F55STACKS_CAT: 'Operations',
          F55STACKS_OBNM: SPEC.meta.id,
          F55STACKS_MODE: 'QUERY',
          F55STACKS_STAT: 'PUBLISHED',
          F55STACKS_VER: publishedVersion,
        },
      ])
    }
    return {}
  })
  return { mediaObjects, client: fake.client }
}

describe('Ed25519 Stack signing end to end (Studio producer -> PD player consumer)', () => {
  it('builds a PD promotion plan, publishes to the F00165 store, and loads through a PD player', async () => {
    const keys = generateEd25519SigningKeyPair()
    const keyId = 'pd-key-2026'
    const pdProfile = DEFAULT_ENVIRONMENT_PROFILES.find((profile) => profile.id === 'PD')
    expect(pdProfile).toBeDefined()
    const plan = await buildPromotionPlan({
      spec: SPEC,
      targetProfile: pdProfile!,
      version: '1.0.0',
      releaseNotes: 'Initial PD release',
      cncReviewed: true,
      replaceLiveAcknowledged: false,
      signing: { privateKeyHex: keys.privateKeyHex, keyId },
      now: new Date('2026-01-01T00:00:00.000Z'),
    })
    expect(plan.blockers).toEqual([])
    expect(plan.ready).toBe(true)
    expect(plan.signedEnvelope?.format).toBe('e1-signed-stack-v2')
    expect(plan.signedEnvelope?.algorithm).toBe('Ed25519')
    expect(plan.signedEnvelope?.keyId).toBe(keyId)

    const backend = createFakeMediaObjectBackend()
    const published = await publishJdeStackSpec(backend.client, SPEC, {
      category: 'Operations',
      role: '*ALL',
      version: plan.version,
      environment: plan.targetProfile.jdeEnvironment,
      notes: plan.releaseNotes,
      signing: { privateKeyHex: keys.privateKeyHex, keyId },
      verifyOptions: {
        publicKeys: { [keyId]: keys.publicKeyHex },
        environment: plan.targetProfile.jdeEnvironment,
      },
      journalStore: createMemoryJournalStore({ durability: 'strict' }),
      reviewedLiveText: null,
    })
    expect(published.status).toBe('success')
    expect(backend.mediaObjects.get(SPEC.meta.id)).toContain('e1-signed-stack-v2')

    const verifyOptions = {
      publicKeys: { [keyId]: keys.publicKeyHex },
      environment: plan.targetProfile.jdeEnvironment,
    }
    const loaded = await loadJdeStackSpec(
      backend.client,
      SPEC.meta.id,
      DEFAULT_STACK_CATALOG_CONFIG,
      verifyOptions,
    )
    expect(loaded.meta.id).toBe(SPEC.meta.id)

    const e1: EnterpriseOne = {
      user: { userId: 'PD_OP', environment: 'JPD920', role: '*ALL' },
      client: backend.client,
    }
    const host = createStackHostController({
      mode: 'catalog',
      enterpriseOne: e1,
      verifyOptions: { publicKeys: { [keyId]: keys.publicKeyHex } },
    })
    const catalog = await host.loadCatalog()
    expect(catalog.map((entry) => entry.id)).toContain(SPEC.meta.id)
    const hostLoaded = await host.openStack(SPEC.meta.id)
    expect(hostLoaded?.meta.id).toBe(SPEC.meta.id)
    expect(host.getSnapshot().phase).toBe('runningSpec')
  })

  it('refuses unsigned, unknown-key, tampered, and wrong-environment payloads on PD', async () => {
    const keys = generateEd25519SigningKeyPair()
    const keyId = 'pd-key-2026'
    const backend = createFakeMediaObjectBackend()
    const pdVerifyOptions = {
      publicKeys: { [keyId]: keys.publicKeyHex },
      environment: 'JPD920',
      requireSignature: true,
    }
    const attemptLoad = (payload: unknown) => {
      backend.mediaObjects.set(SPEC.meta.id, JSON.stringify(payload))
      return loadJdeStackSpec(
        backend.client,
        SPEC.meta.id,
        DEFAULT_STACK_CATALOG_CONFIG,
        pdVerifyOptions,
      )
    }

    // Unsigned raw spec is refused on PD.
    await expect(attemptLoad(SPEC)).rejects.toThrow(/Unsigned Stack definition rejected/i)

    // A valid signature for a key ID the player does not pin is refused.
    const unknownKeyEnvelope = signStackSpecEd25519(SPEC, {
      privateKeyHex: keys.privateKeyHex,
      keyId: 'unknown-key',
      version: '1.0.0',
      environment: 'JPD920',
    })
    await expect(attemptLoad(unknownKeyEnvelope)).rejects.toThrow(
      /Unknown Ed25519 signing key "unknown-key"/i,
    )

    // A valid signature whose spec bytes were tampered with is refused.
    const validEnvelope = signStackSpecEd25519(SPEC, {
      privateKeyHex: keys.privateKeyHex,
      keyId,
      version: '1.0.0',
      environment: 'JPD920',
    })
    const tamperedEnvelope = {
      ...validEnvelope,
      spec: { ...SPEC, meta: { ...SPEC.meta, title: 'Tampered E2E Stack' } },
    }
    await expect(attemptLoad(tamperedEnvelope)).rejects.toThrow(
      /Ed25519 signature verification failed/i,
    )

    // A valid signature bound to a different environment is refused on PD.
    const wrongEnvironmentEnvelope = signStackSpecEd25519(SPEC, {
      privateKeyHex: keys.privateKeyHex,
      keyId,
      version: '1.0.0',
      environment: 'JPY920',
    })
    await expect(attemptLoad(wrongEnvironmentEnvelope)).rejects.toThrow(
      /does not match expected environment "JPD920"/i,
    )

    // DV/PY still allow unsigned raw specs when requireSignature is not enabled.
    backend.mediaObjects.set(SPEC.meta.id, JSON.stringify(SPEC))
    const devLoaded = await loadJdeStackSpec(
      backend.client,
      SPEC.meta.id,
      DEFAULT_STACK_CATALOG_CONFIG,
      { publicKeys: { [keyId]: keys.publicKeyHex }, environment: 'JDV920' },
    )
    expect(devLoaded.meta.id).toBe(SPEC.meta.id)
  })
})

describe('Ed25519 deployable trust pins (packaged artifact -> Player boot)', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function makeTempRoot(): string {
    const dir = mkdtempSync(join(tmpdir(), 'rondo-trust-pins-'))
    tempDirs.push(dir)
    return dir
  }

  function validManifest(keyId: string, publicKeyHex: string): StackTrustManifest {
    const built = buildStackTrustManifest({
      publicKeys: { [keyId]: publicKeyHex },
      allowedEnvironments: ['JPD920'],
    })
    if (!built.ok) {
      throw new Error(built.error)
    }
    return built.manifest
  }

  it('packages a pinned manifest, reads it back from the artifact, and loads a PD-signed Stack through the host', async () => {
    const keys = generateEd25519SigningKeyPair()
    const keyId = 'pd-key-2026'
    const manifest = validManifest(keyId, keys.publicKeyHex)
    const root = makeTempRoot()
    const distDir = join(root, 'apps', 'player', 'dist')
    const releaseDir = join(root, 'release')
    mkdirSync(join(distDir, 'assets'), { recursive: true })
    writeFileSync(
      join(distDir, 'home.html'),
      '<!doctype html><html><head><script type="module" src="./assets/app.js"></script></head><body><div id="player"></div></body></html>',
    )
    writeFileSync(join(distDir, 'assets', 'app.js'), 'export {}')

    const packaged = packageClassicPage({
      page: 'player',
      distDir,
      releaseDir,
      repoRoot: root,
      version: '1.0.0',
      trustManifest: manifest,
    })
    const entries = readZipEntries(readFileSync(packaged.zipPath))
    const manifestEntry = entries.find((entry) => entry.path === TRUST_MANIFEST_FILE)
    expect(manifestEntry).toBeDefined()
    const html = new TextDecoder().decode(
      entries.find((entry) => entry.path === 'home.html')?.data ?? new Uint8Array(),
    )
    expect(html).toContain(`./${TRUST_MANIFEST_FILE}`)

    const script = new TextDecoder().decode(manifestEntry?.data ?? new Uint8Array())
    const parsedScript = parseStackTrustManifestScript(script)
    expect(parsedScript.ok).toBe(true)
    if (!parsedScript.ok) {
      throw new Error(parsedScript.error)
    }
    expect(parsedScript.manifest.publicKeys).toEqual({ [keyId]: keys.publicKeyHex })

    const signedEnvelope = signStackSpecEd25519(SPEC, {
      privateKeyHex: keys.privateKeyHex,
      keyId,
      version: '1.0.0',
      environment: 'JPD920',
    })
    const backend = createFakeMediaObjectBackend('1.0.0')
    backend.mediaObjects.set(SPEC.meta.id, JSON.stringify(signedEnvelope))
    const e1: EnterpriseOne = {
      user: { userId: 'PD_OP', environment: 'JPD920', role: '*ALL' },
      client: backend.client,
    }
    const host = createStackHostController({
      mode: 'catalog',
      enterpriseOne: e1,
      verifyOptions: trustManifestToVerifyOptions(parsedScript.manifest),
    })
    await host.loadCatalog()
    const loaded = await host.openStack(SPEC.meta.id)
    expect(loaded?.meta.id).toBe(SPEC.meta.id)
    expect(host.getSnapshot().phase).toBe('runningSpec')

    // The rendered script defines the same validated manifest under the boot global.
    const rawJson = JSON.stringify(parsedScript.manifest)
    const bootRead = readStackTrustManifestGlobal({ [TRUST_MANIFEST_GLOBAL]: rawJson })
    expect(bootRead.status).toBe('ok')
  })

  it('refuses every PD payload when the trust manifest is absent', async () => {
    const keys = generateEd25519SigningKeyPair()
    const backend = createFakeMediaObjectBackend()
    const e1: EnterpriseOne = {
      user: { userId: 'PD_OP', environment: 'JPD920', role: '*ALL' },
      client: backend.client,
    }
    const host = createStackHostController({ mode: 'catalog', enterpriseOne: e1 })
    expect(readStackTrustManifestGlobal({}).status).toBe('absent')

    backend.mediaObjects.set(SPEC.meta.id, JSON.stringify(SPEC))
    expect(await host.openStack(SPEC.meta.id)).toBeUndefined()
    expect(host.getSnapshot().error).toMatch(/Unsigned Stack definition rejected/i)

    const signedEnvelope = signStackSpecEd25519(SPEC, {
      privateKeyHex: keys.privateKeyHex,
      keyId: 'pd-key-2026',
      version: '1.0.0',
      environment: 'JPD920',
    })
    backend.mediaObjects.set(SPEC.meta.id, JSON.stringify(signedEnvelope))
    expect(await host.openStack(SPEC.meta.id)).toBeUndefined()
    expect(host.getSnapshot().error).toMatch(/Pinned Ed25519 public keys are required/i)
  })

  it('rejects malformed trust manifests at boot with operator-facing errors', () => {
    const keys = generateEd25519SigningKeyPair()
    const goodKey = keys.publicKeyHex
    const duplicateJson = `{"version":1,"publicKeys":{"${'pd-key-2026'}":"${goodKey}","${'pd-key-2026'}":"${goodKey}"},"allowedEnvironments":["JPD920"]}`
    const cases: readonly {
      readonly label: string
      readonly raw: string
      readonly pattern: RegExp
    }[] = [
      {
        label: 'empty map',
        raw: JSON.stringify({ version: 1, publicKeys: {}, allowedEnvironments: ['JPD920'] }),
        pattern: /no pinned public keys/i,
      },
      {
        label: 'bad hex',
        raw: JSON.stringify({
          version: 1,
          publicKeys: { k: 'z'.repeat(64) },
          allowedEnvironments: ['JPD920'],
        }),
        pattern: /64-character hex Ed25519 public key/i,
      },
      {
        label: 'wrong length',
        raw: JSON.stringify({
          version: 1,
          publicKeys: { k: goodKey.slice(0, 62) },
          allowedEnvironments: ['JPD920'],
        }),
        pattern: /64-character hex Ed25519 public key/i,
      },
      {
        label: 'duplicate keyId',
        raw: duplicateJson,
        pattern: /duplicate key ID/i,
      },
      {
        label: 'empty environments',
        raw: JSON.stringify({
          version: 1,
          publicKeys: { k: goodKey },
          allowedEnvironments: [],
        }),
        pattern: /at least one allowed JDE environment/i,
      },
    ]
    for (const entry of cases) {
      const parsed = parseStackTrustManifest(entry.raw)
      expect(parsed.ok, entry.label).toBe(false)
      if (!parsed.ok) {
        expect(parsed.error, entry.label).toMatch(entry.pattern)
      }
      const boot = readStackTrustManifestGlobal({ [TRUST_MANIFEST_GLOBAL]: entry.raw })
      expect(boot.status, entry.label).toBe('invalid')
      if (boot.status === 'invalid') {
        expect(boot.error, entry.label).toMatch(entry.pattern)
      }
    }
    expect(() =>
      renderStackTrustManifestScript({
        version: 1,
        publicKeys: { k: goodKey.slice(0, 62) },
        allowedEnvironments: ['JPD920'],
      }),
    ).toThrow(/64-character hex Ed25519 public key/i)
  })

  it('refuses unsigned specs and unverified v2 envelopes in empty or unknown environments', async () => {
    const keys = generateEd25519SigningKeyPair()
    const envelope = signStackSpecEd25519(SPEC, {
      privateKeyHex: keys.privateKeyHex,
      keyId: 'pd-key-2026',
      version: '1.0.0',
      environment: 'JPD920',
    })
    for (const environment of [undefined, '', '   ', 'JPS920', 'TRAINING']) {
      expect(resolveHostTrustPolicy(environment).requireSignature).toBe(true)
      const unsigned = await verifySignedStackEnvelope(SPEC, { environment })
      expect(unsigned.ok, `unsigned rejected for ${JSON.stringify(environment)}`).toBe(false)
      const unverifiedV2 = await verifySignedStackEnvelope(envelope, { environment })
      expect(unverifiedV2.ok, `v2 rejected for ${JSON.stringify(environment)}`).toBe(false)
    }
    expect(resolveHostTrustPolicy('JDV920').requireSignature).toBeUndefined()
    expect(resolveHostTrustPolicy('JPY920').requireSignature).toBeUndefined()
  })

  it('fails the artifact digest check when the packaged trust manifest is edited afterwards', () => {
    const keys = generateEd25519SigningKeyPair()
    const manifest = validManifest('pd-key-2026', keys.publicKeyHex)
    const root = makeTempRoot()
    const distDir = join(root, 'apps', 'player', 'dist')
    const receiptPath = join(root, '.verifiability-cache', 'dist-digest-player.json')
    mkdirSync(distDir, { recursive: true })
    writeFileSync(
      join(distDir, 'home.html'),
      '<!doctype html><html><head><script type="module" src="./assets/app.js"></script></head><body></body></html>',
    )
    applyClassicPageTrustManifest(distDir, renderStackTrustManifestScript(manifest))
    const written = writeDistDigest(root, distDir, 'player', receiptPath)
    expect(verifyDistDigest({ rootDir: root, distDir, page: 'player', receiptPath }).digest).toBe(
      written.digest,
    )

    packageClassicPage({
      page: 'player',
      distDir,
      releaseDir: join(root, 'release'),
      repoRoot: root,
      version: '1.0.0',
    })

    const manifestPath = join(distDir, TRUST_MANIFEST_FILE)
    const original = readFileSync(manifestPath, 'utf8')
    writeFileSync(manifestPath, original.replace('pd-key-2026', 'attacker-key'), 'utf8')
    expect(() => verifyDistDigest({ rootDir: root, distDir, page: 'player', receiptPath })).toThrow(
      /Immutable dist\/ digest mismatch/i,
    )
  })
})
