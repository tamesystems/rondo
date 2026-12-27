import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import { describe, expect, it } from 'vite-plus/test'

import {
  DATA_SERVICE,
  MEDIA_OBJECT_LIST_SERVICE,
  type EnterpriseOne,
} from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'

import {
  DEFAULT_STACK_CATALOG_CONFIG,
  loadJdeStackSpec,
  publishJdeStackSpec,
  rollbackJdeStackVersion,
} from './jde-catalog.ts'
import { runJdeSetupHealthCheck } from './jde-health.ts'
import { SAMPLE_STACKS } from './samples.ts'
import {
  canonicalizeStackSpec,
  generateEd25519SigningKeyPair,
  signStackSpecEd25519,
  verifySignedStackEnvelope,
} from './spec-signing.ts'

const SAMPLE_SPEC = SAMPLE_STACKS[0]!

function fakeDiscovered(name: string) {
  return { name, description: '', inputFormat: 'inputs' as const, inputs: [], outputs: [] }
}

function payloadByName(payload: unknown): Record<string, string> {
  const inputs = (payload as { inputs?: { name: string; value: string }[] }).inputs ?? []
  return Object.fromEntries(inputs.map((entry) => [entry.name, entry.value]))
}

function fakeCatalogRowReply(id: string, ver: string): unknown {
  const rowset = id
    ? [
        {
          F55STACKS_KY: id,
          F55STACKS_OBNM: `${id}_v${ver}`,
          F55STACKS_VER: ver,
          F55STACKS_STAT: 'PUBLISHED',
        },
      ]
    : []
  return {
    ServiceRequest1: {
      [DEFAULT_STACK_CATALOG_CONFIG.stackListForm]: { data: { gridData: { rowset } } },
    },
  }
}

function applyPhase10Publish(
  byName: Record<string, string>,
  media: Map<string, string>,
  setPublishedVersion: (version: string) => void,
): unknown {
  const id = byName.STACK_ID ?? ''
  const ver = byName.VERSION ?? ''
  const json = byName.SPEC_JSON ?? ''
  media.set(`${id}_v${ver}`, json)
  media.set(id, json)
  media.set('__row_id', id)
  media.set('__row_ver', ver)
  setPublishedVersion(ver)
  return { jde__status: 'SUCCESS' }
}

function applyPhase10Rollback(byName: Record<string, string>, media: Map<string, string>): unknown {
  const id = byName.STACK_ID ?? ''
  const ver = byName.TARGET_VERSION ?? ''
  const target = media.get(`${id}_v${ver}`)
  if (target !== undefined) {
    media.set(id, target)
    media.set('__row_id', id)
    media.set('__row_ver', ver)
  }
  return { jde__status: 'SUCCESS', rolledBackTo: byName.TARGET_VERSION }
}

function handlePhase10CatalogCall(
  call: { readonly orchestration: string; readonly payload: unknown },
  media: Map<string, string>,
  setPublishedVersion: (version: string) => void,
): unknown {
  const byName = payloadByName(call.payload)
  if (call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.publishOrchestration) {
    return applyPhase10Publish(byName, media, setPublishedVersion)
  }
  if (call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.stackSpecOrchestration) {
    return { text: media.get(byName.NAME ?? '') ?? '' }
  }
  if (call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.rollbackOrchestration) {
    return applyPhase10Rollback(byName, media)
  }
  if (call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.stackListOrchestration) {
    return fakeCatalogRowReply(media.get('__row_id') ?? '', media.get('__row_ver') ?? '')
  }
  return {}
}

describe('Phase 10 cryptographic spec signing, versioned publishing, rollback & JDE health check', () => {
  it('signs and verifies StackSpec envelopes and rejects tampering or unsigned PD payloads', async () => {
    const spec = SAMPLE_SPEC
    const keys = generateEd25519SigningKeyPair()
    const envelope = signStackSpecEd25519(spec, {
      privateKeyHex: keys.privateKeyHex,
      keyId: 'jde-pd-2026',
      version: '1.2.0',
      environment: 'JPD920',
      releaseNotes: 'Added barcode scan rules',
    })

    expect(envelope.format).toBe('e1-signed-stack-v2')
    expect(envelope.algorithm).toBe('Ed25519')
    expect(canonicalizeStackSpec(spec)).toBe(canonicalizeStackSpec({ ...spec }))

    const verifyOptions = {
      publicKeys: { 'jde-pd-2026': keys.publicKeyHex },
      environment: 'JPD920',
      requireSignature: true,
    }
    const valid = await verifySignedStackEnvelope(envelope, verifyOptions)
    expect(valid.ok).toBe(true)
    if (valid.ok) {
      expect(valid.signed).toBe(true)
      expect(valid.version).toBe('1.2.0')
      expect(valid.keyId).toBe('jde-pd-2026')
    }

    // Tampering with title invalidates the Ed25519 signature.
    const tampered = {
      ...envelope,
      spec: { ...spec, meta: { ...spec.meta, title: 'Tampered App' } },
    }
    const tamperedResult = await verifySignedStackEnvelope(tampered, verifyOptions)
    expect(tamperedResult.ok).toBe(false)

    // Unsigned raw StackSpec is accepted only in an explicitly known DV/PY environment when optional.
    const unsignedAllowed = await verifySignedStackEnvelope(spec, { environment: 'JDV920' })
    expect(unsignedAllowed.ok).toBe(true)
    const unsignedRejected = await verifySignedStackEnvelope(spec, { requireSignature: true })
    expect(unsignedRejected.ok).toBe(false)
  })

  it('publishes signed versioned StackSpecs, verifies on load, and supports rollback', async () => {
    const media = new Map<string, string>()
    let publishedVersion = ''
    const previousSpec = {
      ...SAMPLE_SPEC,
      meta: { ...SAMPLE_SPEC.meta, title: 'Previous Release' },
    }
    media.set(`${SAMPLE_SPEC.meta.id}_v2.0.0`, JSON.stringify(previousSpec))
    const fake = createFakeOrchestrationClient((call) =>
      handlePhase10CatalogCall(call, media, (version) => {
        publishedVersion = version
      }),
    )

    const journalStore = createMemoryJournalStore({ durability: 'strict' })
    const keys = generateEd25519SigningKeyPair()
    const wrongKeys = generateEd25519SigningKeyPair()
    const previousSigned = signStackSpecEd25519(previousSpec, {
      privateKeyHex: keys.privateKeyHex,
      keyId: 'key-2026',
      version: '2.0.0',
      environment: 'JPD920',
    })
    media.set(`${SAMPLE_SPEC.meta.id}_v2.0.0`, JSON.stringify(previousSigned))
    const pub = await publishJdeStackSpec(fake.client, SAMPLE_SPEC, {
      category: 'Warehouse',
      role: 'WH_OP',
      version: '2.1.0',
      environment: 'JPD920',
      notes: 'Verified in PY',
      signing: { privateKeyHex: keys.privateKeyHex, keyId: 'key-2026' },
      verifyOptions: {
        publicKeys: { 'key-2026': keys.publicKeyHex },
        environment: 'JPD920',
        requireSignature: true,
      },
      journalStore,
      reviewedLiveText: null,
    })
    expect(pub.status).toBe('success')
    expect(publishedVersion).toBe('2.1.0')

    const loaded = await loadJdeStackSpec(
      fake.client,
      SAMPLE_SPEC.meta.id,
      DEFAULT_STACK_CATALOG_CONFIG,
      {
        publicKeys: { 'key-2026': keys.publicKeyHex },
        environment: 'JPD920',
        requireSignature: true,
      },
    )
    expect(loaded.meta.id).toBe(SAMPLE_SPEC.meta.id)

    await expect(
      loadJdeStackSpec(fake.client, SAMPLE_SPEC.meta.id, DEFAULT_STACK_CATALOG_CONFIG, {
        publicKeys: { 'key-2026': wrongKeys.publicKeyHex },
        environment: 'JPD920',
        requireSignature: true,
      }),
    ).rejects.toThrow(/signature verification failed/i)

    const rb = await rollbackJdeStackVersion(fake.client, {
      stackId: SAMPLE_SPEC.meta.id,
      targetVersion: '2.0.0',
      role: '*ALL',
      environment: 'JPD920',
      reason: 'Revert layout change',
      journalStore,
      reviewedLiveText: media.get(SAMPLE_SPEC.meta.id) ?? null,
      verifyOptions: {
        publicKeys: { 'key-2026': keys.publicKeyHex },
        environment: 'JPD920',
        requireSignature: true,
      },
    })
    expect(rb.status).toBe('success')
  })

  it('runs non-destructive JDE setup health checks across ready, partial, and blocked environments', async () => {
    const readyE1: EnterpriseOne = {
      user: { userId: 'CNC_ADMIN', environment: 'JDV920' },
      client: {
        invoke: async () => ({}),
        capabilities: async () => ({
          capabilities: ['orchestrator', 'dataservice'],
        }),
        discover: async () => [
          fakeDiscovered('E1STACKS_ORCH_USERROLES'),
          fakeDiscovered('E1STACKS_ORCH_STACKLIST'),
          fakeDiscovered('E1STACKS_ORCH_GETSPEC'),
          fakeDiscovered('E1STACKS_ORCH_PUBLISH'),
        ],
        callAISService: async (service) => {
          if (service === DATA_SERVICE) {
            return {
              fs_DATABROWSE_F0005: {
                data: { gridData: { rowset: [{ F0005_KY: '01', F0005_DL01: 'Address Book' }] } },
              },
            }
          }
          if (service === MEDIA_OBJECT_LIST_SERVICE) {
            return { mediaObjects: [] }
          }
          return {}
        },
      },
    }
    const readyReport = await runJdeSetupHealthCheck(readyE1)
    expect(readyReport.overall).toBe('ready')
    expect(readyReport.missingCatalogObjects).toEqual([])

    const partialE1: EnterpriseOne = {
      ...readyE1,
      client: {
        ...readyE1.client,
        discover: async () => [fakeDiscovered('E1STACKS_ORCH_USERROLES')],
      },
    }
    const partialReport = await runJdeSetupHealthCheck(partialE1)
    expect(partialReport.overall).toBe('partial')
    expect(partialReport.missingCatalogObjects).toEqual([
      'E1STACKS_ORCH_STACKLIST',
      'E1STACKS_ORCH_GETSPEC',
      'E1STACKS_ORCH_PUBLISH',
    ])

    const blockedE1: EnterpriseOne = {
      ...readyE1,
      client: {
        ...readyE1.client,
        capabilities: async () => {
          throw new Error('HTTP 403 Forbidden')
        },
      },
    }
    const blockedReport = await runJdeSetupHealthCheck(blockedE1)
    expect(blockedReport.overall).toBe('blocked')
  })
})
