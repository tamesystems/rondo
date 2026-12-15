import { describe, expect, it } from 'vite-plus/test'

import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { browseResponse, createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'

import {
  buildPromotionPlan,
  createStackHostController,
  DEFAULT_ENVIRONMENT_PROFILES,
  DEFAULT_STACK_CATALOG_CONFIG,
  generateEd25519SigningKeyPair,
  loadJdeStackSpec,
  publishJdeStackSpec,
  signStackSpecEd25519,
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

function createFakeMediaObjectBackend() {
  const mediaObjects = new Map<string, string>()
  const fake = createFakeOrchestrationClient((call) => {
    const byName = readInputValues(call)
    if (call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.publishOrchestration) {
      const stackId = byName['STACK_ID'] ?? ''
      const version = byName['VERSION'] ?? ''
      const json = byName['SPEC_JSON'] ?? ''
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
