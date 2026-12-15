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
    let storedSpecJson = ''
    let publishedVersion = ''
    const fake = createFakeOrchestrationClient((call) => {
      const inputs = (call.payload as { inputs?: { name: string; value: string }[] }).inputs ?? []
      const byName = Object.fromEntries(inputs.map((i) => [i.name, i.value]))
      if (call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.publishOrchestration) {
        storedSpecJson = byName.SPEC_JSON ?? ''
        publishedVersion = byName.VERSION ?? ''
        return { jde__status: 'SUCCESS' }
      }
      if (call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.stackSpecOrchestration) {
        return { text: storedSpecJson }
      }
      if (call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.rollbackOrchestration) {
        return { jde__status: 'SUCCESS', rolledBackTo: byName.TARGET_VERSION }
      }
      return {}
    })

    const keys = generateEd25519SigningKeyPair()
    const wrongKeys = generateEd25519SigningKeyPair()
    const pub = await publishJdeStackSpec(fake.client, SAMPLE_SPEC, {
      category: 'Warehouse',
      role: 'WH_OP',
      version: '2.1.0',
      environment: 'JPD920',
      notes: 'Verified in PY',
      signing: { privateKeyHex: keys.privateKeyHex, keyId: 'key-2026' },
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
      reason: 'Revert layout change',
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
