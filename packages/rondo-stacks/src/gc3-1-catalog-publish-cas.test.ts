import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import type { OrchestrationClient } from '@tamesystems/rondo-host'
import { browseResponse } from '@tamesystems/rondo-host/testing'
import { describe, expect, it } from 'vite-plus/test'

import {
  DEFAULT_STACK_CATALOG_CONFIG,
  generateEd25519SigningKeyPair,
  loadJdeStackRevision,
  loadJdeStackSpecForCatalogEntry,
  publishJdeStackSpec,
  rollbackJdeStackVersion,
  signStackSpecEd25519,
  type StackSpec,
} from './core.ts'

function makeSpec(title: string): StackSpec {
  return {
    version: 1,
    meta: { id: 'gc3-1-orders', title, targets: ['e1'] },
    initialCard: 'main',
    initialState: {},
    orchestrations: {
      load: { name: 'ORCH_LOAD', label: 'Load', mode: 'query', inputFormat: 'inputs' },
    },
    cards: [{ id: 'main', title: 'Main', blocks: [] }],
  }
}

function makeStatefulCatalogClient() {
  const media = new Map<string, string>()
  const rows = new Map<string, { version: string; mediaObjectKey: string }>()
  const calls: { readonly name: string; readonly inputs: Record<string, string> }[] = []

  const readInputs = (payload: unknown): Record<string, string> => {
    const list = (payload as { inputs?: { name: string; value: string }[] }).inputs ?? []
    return Object.fromEntries(list.map((entry) => [entry.name, entry.value]))
  }

  const handlePublishOrRollback = (name: string, inputs: Record<string, string>) => {
    const stackId = inputs['STACK_ID'] ?? ''
    if (name === DEFAULT_STACK_CATALOG_CONFIG.publishOrchestration) {
      const version = inputs['VERSION'] ?? ''
      const specJson = inputs['SPEC_JSON'] ?? ''
      const moKey = `${stackId}_v${version}`
      media.set(moKey, specJson)
      media.set(stackId, specJson)
      rows.set(stackId, { version, mediaObjectKey: moKey })
      return { jde__status: 'SUCCESS' }
    }
    const targetVersion = inputs['TARGET_VERSION'] ?? ''
    const moKey = `${stackId}_v${targetVersion}`
    const archived = media.get(moKey)
    if (archived === undefined) {
      return { jde__status: 'ERROR', message: 'Missing archive' }
    }
    media.set(stackId, archived)
    rows.set(stackId, { version: targetVersion, mediaObjectKey: moKey })
    return { jde__status: 'SUCCESS' }
  }

  const client: OrchestrationClient = {
    async invoke(name, payload) {
      const inputs = readInputs(payload)
      calls.push({ name, inputs })
      if (name === DEFAULT_STACK_CATALOG_CONFIG.stackSpecOrchestration) {
        const text = media.get(inputs['NAME'] ?? '')
        return text !== undefined ? { text } : {}
      }
      if (name === DEFAULT_STACK_CATALOG_CONFIG.stackListOrchestration) {
        return browseResponse(
          DEFAULT_STACK_CATALOG_CONFIG.stackListForm,
          [...rows.entries()].map(([id, row]) => ({
            F55STACKS_KY: id,
            F55STACKS_DL01: id,
            F55STACKS_OBNM: row.mediaObjectKey,
            F55STACKS_VER: row.version,
            F55STACKS_STAT: 'PUBLISHED',
          })),
        )
      }
      if (
        name === DEFAULT_STACK_CATALOG_CONFIG.publishOrchestration ||
        name === DEFAULT_STACK_CATALOG_CONFIG.rollbackOrchestration
      ) {
        return handlePublishOrRollback(name, inputs)
      }
      return { jde__status: 'SUCCESS' }
    },
  }

  return { client, media, rows, calls }
}

describe('GC-3.1: PD second-publish/rollback review, version immutability, CAS, and VER binding', () => {
  it('supports PD second-publish and verified PD rollback while refusing duplicate version overwrites', async () => {
    const { client, calls } = makeStatefulCatalogClient()
    const keys = generateEd25519SigningKeyPair()
    const signing = { privateKeyHex: keys.privateKeyHex, keyId: 'pd-key-1' }
    const verifyOptions = {
      publicKeys: { 'pd-key-1': keys.publicKeyHex },
      environment: 'JPD920',
      requireSignature: true,
    }
    const store = createMemoryJournalStore({ durability: 'strict' })

    // 1. First PD publish (v1.0.0)
    const v1 = await publishJdeStackSpec(client, makeSpec('Orders v1'), {
      category: 'Operations',
      role: '*ALL',
      version: '1.0.0',
      environment: 'JPD920',
      signing,
      verifyOptions,
      reviewedLiveText: null,
      journalStore: store,
    })
    expect(v1.status).toBe('success')
    const pub1Inputs = calls.find(
      (c) => c.name === DEFAULT_STACK_CATALOG_CONFIG.publishOrchestration,
    )?.inputs
    expect(pub1Inputs?.['EXPECTED_LIVE_SHA256']).toBe('')

    // 2. Second PD publish review succeeds when pinned public keys are provided
    const reviewed = await loadJdeStackRevision(
      client,
      'gc3-1-orders',
      DEFAULT_STACK_CATALOG_CONFIG,
      verifyOptions,
    )
    expect(reviewed.present).toBe(true)
    expect(reviewed.spec?.meta.title).toBe('Orders v1')

    // 3. Re-publishing immutable version 1.0.0 is refused with zero publish call
    const publishCallsBeforeDup = calls.filter(
      (c) => c.name === DEFAULT_STACK_CATALOG_CONFIG.publishOrchestration,
    ).length
    const duplicate = await publishJdeStackSpec(client, makeSpec('Orders v1 overwrite'), {
      category: 'Operations',
      role: '*ALL',
      version: '1.0.0',
      environment: 'JPD920',
      signing,
      verifyOptions,
      reviewedLiveText: reviewed.rawText,
      journalStore: store,
    })
    expect(duplicate.status).toBe('failure')
    expect(duplicate.message).toMatch(/already exists|immutable/i)
    expect(
      calls.filter((c) => c.name === DEFAULT_STACK_CATALOG_CONFIG.publishOrchestration),
    ).toHaveLength(publishCallsBeforeDup)

    // 4. Second PD publish (v2.0.0) sends non-empty EXPECTED_LIVE_SHA256 CAS hash and succeeds
    const v2 = await publishJdeStackSpec(client, makeSpec('Orders v2'), {
      category: 'Operations',
      role: '*ALL',
      version: '2.0.0',
      environment: 'JPD920',
      signing,
      verifyOptions,
      reviewedLiveText: reviewed.rawText,
      journalStore: store,
    })
    expect(v2.status).toBe('success')
    const pub2Inputs = calls
      .filter((c) => c.name === DEFAULT_STACK_CATALOG_CONFIG.publishOrchestration)
      .at(-1)?.inputs
    expect(pub2Inputs?.['EXPECTED_LIVE_SHA256']).toMatch(/^[0-9a-f]{64}$/)

    // 5. PD rollback without trust keys fails closed; with pinned keys succeeds
    const liveAfterV2 = await loadJdeStackRevision(
      client,
      'gc3-1-orders',
      DEFAULT_STACK_CATALOG_CONFIG,
      verifyOptions,
    )
    const unverifiedRb = await rollbackJdeStackVersion(client, {
      stackId: 'gc3-1-orders',
      targetVersion: '1.0.0',
      role: '*ALL',
      environment: 'JPD920',
      reviewedLiveText: liveAfterV2.rawText,
      journalStore: store,
    })
    expect(unverifiedRb.status).toBe('failure')
    expect(unverifiedRb.message).toMatch(/integrity verification|Pinned Ed25519/i)

    const verifiedRb = await rollbackJdeStackVersion(client, {
      stackId: 'gc3-1-orders',
      targetVersion: '1.0.0',
      role: '*ALL',
      environment: 'JPD920',
      reviewedLiveText: liveAfterV2.rawText,
      verifyOptions,
      journalStore: store,
    })
    expect(verifiedRb.status).toBe('success')
  })

  it('refuses blank F55STACKS_VER when opening a signed Stack catalog entry', async () => {
    const { client, media } = makeStatefulCatalogClient()
    const keys = generateEd25519SigningKeyPair()
    const signed = signStackSpecEd25519(makeSpec('Signed Orders'), {
      privateKeyHex: keys.privateKeyHex,
      keyId: 'pd-key-1',
      version: '1.0.0',
      environment: 'JPD920',
    })
    media.set('gc3-1-orders_v1.0.0', JSON.stringify(signed))

    await expect(
      loadJdeStackSpecForCatalogEntry(
        client,
        {
          id: 'gc3-1-orders',
          title: 'Signed Orders',
          subtitle: '',
          category: 'Operations',
          mediaObjectKey: 'gc3-1-orders_v1.0.0',
          mutating: false,
        },
        DEFAULT_STACK_CATALOG_CONFIG,
        {
          publicKeys: { 'pd-key-1': keys.publicKeyHex },
          environment: 'JPD920',
          requireSignature: true,
        },
      ),
    ).rejects.toThrow(/missing a version \(F55STACKS_VER\)/i)
  })
})
