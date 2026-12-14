import { describe, expect, it } from 'vite-plus/test'

import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import { OutcomeUnknownError, type EnterpriseOne } from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'

import {
  mutationCheckpointTokenOf,
  readMutationCheckpointAsync,
  resolveMutationCheckpointAsync,
  type StackRuntimeEnv,
} from './bulk-recovery.ts'
import { SAMPLE_STACKS } from './samples.ts'
import { runStackScript } from './script-runner.ts'
import type { StackSpec } from './spec.ts'
import {
  deriveEd25519PublicKeyHex,
  generateEd25519SigningKeyPair,
  SIGNED_STACK_FORMAT_V2,
  signStackSpecEd25519,
  signStackSpecEnvelope,
  verifySignedStackEnvelope,
} from './spec-signing.ts'
import { StackSession } from './stack-session.ts'

function wrapFakeE1(
  handler: Parameters<typeof createFakeOrchestrationClient>[0],
  options?: Parameters<typeof createFakeOrchestrationClient>[1],
): EnterpriseOne {
  const fake = createFakeOrchestrationClient(handler, options)
  return {
    user: { userId: 'OP01', userName: 'Operator', environment: 'JDV920', role: '*ALL' },
    client: fake.client,
  }
}

function createTestRuntimeEnv(withJournalStore = false): {
  readonly env: StackRuntimeEnv
  readonly data: Map<string, string>
} {
  const data = new Map<string, string>()
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value)
    },
    removeItem: (key: string) => {
      data.delete(key)
    },
  }
  const env: StackRuntimeEnv = {
    ownerId: 'wave-b-frame',
    now: () => 1_770_000_000_000,
    locks: () => undefined,
    storage: () => storage,
    mutationDurability: 'accept-best-effort',
    ...(withJournalStore ? { journalStore: createMemoryJournalStore() } : {}),
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (handle) => globalThis.clearTimeout(handle),
  }
  return { env, data }
}

function buildWaveBSpec(): StackSpec {
  return {
    version: 1,
    meta: { id: 'wave-b-spec', title: 'Wave B Safety Stack' },
    initialState: {},
    initialCard: 'main',
    orchestrations: {
      mutateA: {
        name: 'ORCH_MUTATE_A',
        label: 'Mutate A',
        mode: 'mutation',
        inputFormat: 'inputs',
      },
      mutateB: {
        name: 'ORCH_MUTATE_B',
        label: 'Mutate B',
        mode: 'mutation',
        inputFormat: 'inputs',
      },
      queryX: { name: 'ORCH_QUERY_X', label: 'Query X', mode: 'query', inputFormat: 'inputs' },
    },
    transactions: {
      twoStep: {
        label: 'Two-step post',
        steps: [
          { id: 'step1', label: 'Step 1', kind: 'orchestration', binding: 'mutateA', inputs: {} },
          { id: 'step2', label: 'Step 2', kind: 'orchestration', binding: 'mutateB', inputs: {} },
        ],
      },
    },
    scripts: {
      doubleWrite: {
        label: 'Double write script',
        mutates: true,
        code: `
          await call("mutateA", { order: "1001" })
          await call("mutateB", { order: "1001" })
          return "done"
        `,
      },
    },
    cards: [
      {
        id: 'main',
        title: 'Main',
        blocks: [
          {
            kind: 'actions',
            id: 'act-1',
            buttons: [
              {
                id: 'btn-ube',
                label: 'Run UBE',
                variant: 'primary',
                actions: [
                  {
                    type: 'runUbe',
                    reportName: 'R42565',
                    reportVersion: 'ZJDE0001',
                  },
                ],
              },
              {
                id: 'btn-mut',
                label: 'Mutate A',
                actions: [{ type: 'callOrchestration', binding: 'mutateA', inputs: {} }],
              },
            ],
          },
        ],
      },
    ],
  }
}

describe('Wave B: unified fail-closed writes, host JournalStore fallback & Ed25519 signing', () => {
  it('B.1: UBE timeout settles to unknown with persisted checkpoint and blocks subsequent writes', async () => {
    const spec = buildWaveBSpec()
    const { env } = createTestRuntimeEnv(true)
    let mutateCalls = 0
    const e1 = wrapFakeE1(
      (call) => {
        if (call.orchestration === 'ORCH_MUTATE_A') {
          mutateCalls += 1
          return { jde__status: 'SUCCESS' }
        }
        return { jde__status: 'SUCCESS' }
      },
      {
        serviceHandler: () => {
          throw new OutcomeUnknownError('Network dropped after UBE submit')
        },
      },
    )

    const session = new StackSession(() => undefined, env)
    session.sync(spec, e1)
    await session.runActions([
      {
        type: 'runUbe',
        reportName: 'R42565',
        reportVersion: 'ZJDE0001',
      },
    ])

    const snap = session.snapshot
    expect(snap.pendingReconcile).toBeDefined()
    expect(snap.pendingReconcile?.status).toBe('uncertain')
    expect(snap.notice?.status).toBe('unknown')

    // Checkpoint is durably stored in JournalStore
    const stored = await readMutationCheckpointAsync(spec.meta.id, env)
    expect(stored?.status).toBe('uncertain')

    // Subsequent mutations are blocked until operator reconciles
    await session.runActions([{ type: 'callOrchestration', binding: 'mutateA', inputs: {} }])
    expect(mutateCalls).toBe(0)
  })

  it('B.1: native attachment upload timeout settles to unknown and creates pending reconcile gate', async () => {
    const spec = buildWaveBSpec()
    const { env } = createTestRuntimeEnv(true)
    const e1 = wrapFakeE1(() => ({ jde__status: 'SUCCESS' }), {
      serviceHandler: () => {
        throw new OutcomeUnknownError('Connection reset during F00165 text write')
      },
    })

    const session = new StackSession(() => undefined, env)
    session.sync(spec, e1)
    const ok = await session.addNativeAttachmentNote('att-1', 'GT4211', ['1001'], 'Check pallet')
    expect(ok).toBe(false)
    expect(session.snapshot.pendingReconcile).toBeDefined()
    expect(session.snapshot.pendingReconcile?.status).toBe('uncertain')
  })

  it('B.1: email summary timeout settles to unknown and creates pending reconcile gate', async () => {
    const spec = buildWaveBSpec()
    const { env } = createTestRuntimeEnv(true)
    const e1 = wrapFakeE1(() => {
      throw new OutcomeUnknownError('SMTP relay timed out')
    })

    const session = new StackSession(() => undefined, env)
    session.sync(spec, e1)
    const ok = await session.sendEmailSummary('mutateA', {
      to: 'ops@example.com',
      subject: 'Report',
      body: 'Hello',
    })
    expect(ok).toBe(false)
    expect(session.snapshot.pendingReconcile).toBeDefined()
    expect(session.snapshot.pendingReconcile?.status).toBe('uncertain')
  })

  it('B.1: unified reconcile gate blocks new mutations while a transaction run is paused_unconfirmed', async () => {
    const spec = buildWaveBSpec()
    const { env } = createTestRuntimeEnv(false)
    let mutateACalls = 0
    let failStep1 = true
    const e1 = wrapFakeE1((call) => {
      if (call.orchestration === 'ORCH_MUTATE_A') {
        mutateACalls += 1
        if (failStep1) {
          throw new OutcomeUnknownError('Timeout on step 1')
        }
        return { jde__status: 'SUCCESS' }
      }
      return { jde__status: 'SUCCESS' }
    })

    const session = new StackSession(() => undefined, env)
    session.sync(spec, e1)
    await session.runTransaction('twoStep')
    expect(session.snapshot.journalRuns[0]?.status).toBe('paused_unconfirmed')
    expect(mutateACalls).toBe(1)

    // Attempting an unrelated mutation while paused_unconfirmed MUST be blocked
    failStep1 = false
    await session.runActions([{ type: 'callOrchestration', binding: 'mutateA', inputs: {} }])
    expect(mutateACalls).toBe(1)
    expect(session.snapshot.notice?.status).toBe('unknown')
  })

  it('B.1: Psychoscript runner halts further mutation calls immediately after an unknown write', async () => {
    const spec = buildWaveBSpec()
    const invoked: string[] = []
    const script = spec.scripts?.doubleWrite
    expect(script).toBeDefined()

    const e1 = wrapFakeE1((call) => {
      invoked.push(call.orchestration)
      if (call.orchestration === 'ORCH_MUTATE_A') {
        throw new OutcomeUnknownError('Timed out waiting for JDE')
      }
      return { jde__status: 'SUCCESS' }
    })

    const result = await runStackScript({
      spec,
      script: script!,
      enterpriseOne: e1,
      env: createTestRuntimeEnv(false).env,
      getState: () => ({}),
      setState: () => undefined,
      navigate: () => undefined,
    })

    expect(result.status).toBe('unknown')
    expect(invoked).toEqual(['ORCH_MUTATE_A'])
    expect(result.message).toMatch(/Blocked mutation "ORCH_MUTATE_B"/i)
  })

  it('B.2: readMutationCheckpointAsync falls back to legacy v0.1.0 storage when JournalStore is empty and clears both', async () => {
    const { env, data } = createTestRuntimeEnv(true)
    const legacyKey = 'e1-stacks.mutation-checkpoint.legacy-app'
    data.set(
      legacyKey,
      JSON.stringify({
        specId: 'legacy-app',
        bindingKey: 'post',
        orchestration: 'ORCH_POST',
        label: 'Post Order',
        inputsSummary: 'Order 42',
        status: 'unknown',
        message: 'Legacy v0.1.0 uncertain checkpoint',
        updatedAt: 1_770_000_000_000,
      }),
    )

    const recovered = await readMutationCheckpointAsync('legacy-app', env)
    expect(recovered?.status).toBe('uncertain')
    expect(recovered?.message).toBe('Legacy v0.1.0 uncertain checkpoint')

    const token = mutationCheckpointTokenOf(recovered!)
    expect(token).toBeDefined()
    await resolveMutationCheckpointAsync({ checkpoint: recovered!, verdict: 'absent', env })
    expect(await readMutationCheckpointAsync('legacy-app', env)).toBeUndefined()
    expect(data.has(legacyKey)).toBe(false)
  })

  it('B.3: Ed25519 asymmetric signing verifies pinned keys, supports key rotation, rejects tampering & rejects legacy HMAC in PD', async () => {
    const spec = SAMPLE_STACKS[0]!
    const key2026 = generateEd25519SigningKeyPair()
    const key2027 = generateEd25519SigningKeyPair()
    expect(deriveEd25519PublicKeyHex(key2026.privateKeyHex)).toBe(key2026.publicKeyHex)

    const envelopeV2 = signStackSpecEd25519(spec, {
      privateKeyHex: key2026.privateKeyHex,
      keyId: 'pd-key-2026',
      version: '2.0.0',
      environment: 'JPD920',
      releaseNotes: 'Signed in CI with Ed25519',
    })
    expect(envelopeV2.format).toBe(SIGNED_STACK_FORMAT_V2)
    expect(envelopeV2.algorithm).toBe('Ed25519')

    const pinnedKeys = {
      'pd-key-2026': key2026.publicKeyHex,
      'pd-key-2027': key2027.publicKeyHex,
    }

    // Valid signature passes with signed: true
    const verified = await verifySignedStackEnvelope(envelopeV2, {
      publicKeys: pinnedKeys,
      requireSignature: true,
      environment: 'JPD920',
    })
    expect(verified.ok).toBe(true)
    if (verified.ok) {
      expect(verified.signed).toBe(true)
      expect(verified.algorithm).toBe('Ed25519')
      expect(verified.keyId).toBe('pd-key-2026')
    }

    // Tampered spec fails closed
    const tampered = {
      ...envelopeV2,
      spec: { ...spec, meta: { ...spec.meta, title: 'Tampered PD Spec' } },
    }
    const tamperedRes = await verifySignedStackEnvelope(tampered, {
      publicKeys: pinnedKeys,
      requireSignature: true,
      environment: 'JPD920',
    })
    expect(tamperedRes.ok).toBe(false)

    // Unknown keyId fails closed when pinned keys are configured
    const unknownKeyRes = await verifySignedStackEnvelope(envelopeV2, {
      publicKeys: { 'pd-key-2027': key2027.publicKeyHex },
      requireSignature: true,
    })
    expect(unknownKeyRes.ok).toBe(false)

    // Without pinned keys and without requireSignature, v2 envelope never falsely reports signed: true
    const unverifiedRes = await verifySignedStackEnvelope(envelopeV2)
    expect(unverifiedRes.ok).toBe(true)
    if (unverifiedRes.ok) {
      expect(unverifiedRes.signed).toBe(false)
    }

    // Legacy v1 HMAC envelope is rejected in Production (JPD920) even with matching secret
    const legacyV1 = await signStackSpecEnvelope(spec, {
      secret: 'legacy-shared-secret',
      keyId: 'legacy-2025',
      version: '1.0.0',
      environment: 'JDV920',
    })
    const rejectedInPd = await verifySignedStackEnvelope(legacyV1, {
      secret: 'legacy-shared-secret',
      environment: 'JPD920',
      requireSignature: true,
    })
    expect(rejectedInPd.ok).toBe(false)
    if (!rejectedInPd.ok) {
      expect(rejectedInPd.error).toMatch(/Ed25519/i)
    }
  })
})
