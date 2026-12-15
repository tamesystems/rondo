import { describe, expect, it } from 'vite-plus/test'

import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'

import { createStackHostController, resolveHostTrustPolicy } from './host-controller.ts'
import { DEFAULT_STACK_CATALOG_CONFIG } from './jde-catalog.ts'
import { SAMPLE_STACKS } from './samples.ts'
import { generateEd25519SigningKeyPair, signStackSpecEd25519 } from './spec-signing.ts'

describe('Wave F.2: framework-agnostic StackHostController & centralized PD trust policy', () => {
  it('enforces Ed25519-only trust policy in Production PD and refuses unsigned payloads', async () => {
    const spec = SAMPLE_STACKS[0]!
    const keys = generateEd25519SigningKeyPair()
    const publicKeys = { 'pd-2026': keys.publicKeyHex }
    const pdPolicy = resolveHostTrustPolicy('JPD920', { publicKeys })
    expect(pdPolicy.requireSignature).toBe(true)
    expect(pdPolicy.environment).toBe('JPD920')
    expect(resolveHostTrustPolicy('JPD920').requireSignature).toBe(true)
    expect(resolveHostTrustPolicy('JDV920').requireSignature).toBeUndefined()
    expect(resolveHostTrustPolicy('').requireSignature).toBe(true)
    expect(resolveHostTrustPolicy(undefined).requireSignature).toBe(true)
    expect(resolveHostTrustPolicy('JPS920').requireSignature).toBe(true)

    const v2Envelope = signStackSpecEd25519(spec, {
      privateKeyHex: keys.privateKeyHex,
      keyId: 'pd-2026',
      version: '1.0.0',
      environment: 'JPD920',
    })

    let payloadToServe: unknown = spec
    const fake = createFakeOrchestrationClient((call) => {
      if (call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.stackSpecOrchestration) {
        return { text: JSON.stringify(payloadToServe) }
      }
      return {
        ServiceRequest1: {
          fs_DATABROWSE_F55STACKS: {
            data: {
              gridData: {
                rowset: [
                  {
                    F55STACKS_STACKID: spec.meta.id,
                    F55STACKS_TITLE: spec.meta.title,
                    F55STACKS_MOKEY: spec.meta.id,
                  },
                ],
              },
            },
          },
        },
      }
    })
    const e1: EnterpriseOne = {
      user: { userId: 'PD_OP', environment: 'JPD920', role: '*ALL' },
      client: fake.client,
    }

    const host = createStackHostController({
      mode: 'catalog',
      enterpriseOne: e1,
      verifyOptions: { publicKeys },
    })

    // Unsigned raw StackSpec is rejected in JPD920
    const rejected = await host.openStack(spec.meta.id)
    expect(rejected).toBeUndefined()
    expect(host.getSnapshot().phase).toBe('error')
    expect(host.getSnapshot().error).toMatch(/Unsigned Stack definition rejected/i)

    // Signed v2 Ed25519 envelope loads cleanly
    payloadToServe = v2Envelope
    const loaded = await host.openStack(spec.meta.id)
    expect(loaded?.meta.id).toBe(spec.meta.id)
    expect(host.getSnapshot().phase).toBe('runningSpec')

    // HTTP 444 re-auth preserves activeSpec and returns directly to runningSpec on completion
    host.notifySessionExpired('Session timed out')
    expect(host.getSnapshot().phase).toBe('reauthRequired')
    expect(host.getSnapshot().activeSpec?.meta.id).toBe(spec.meta.id)

    host.completeReauth()
    expect(host.getSnapshot().phase).toBe('runningSpec')
    expect(host.getSnapshot().activeSpec?.meta.id).toBe(spec.meta.id)
  })
})
