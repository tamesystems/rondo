import { createMemoryJournalStore, type JournalStore } from '@tamesystems/durable-effects/testing'
import type { OrchestrationClient } from '@tamesystems/rondo-host'
import { describe, expect, it, vi } from 'vite-plus/test'

import {
  buildSupportBundle,
  checkNonInterference,
  createPreparedDispatchUnit,
  createSecretBox,
  dispatchPreparedMutation,
  DURABLE_DOMAIN_SCHEMA_EPOCH,
  effectScopeKey,
  generateEd25519SigningKeyPair,
  isSecretBox,
  journalRecordToBulkLedger,
  journalRecordToMutationCheckpoint,
  listUnifiedUnresolvedDurableClaims,
  publishJdeStackSpec,
  reconcileUnifiedDurableClaim,
  serializeSafe,
  signRootKeyRotation,
  signStackSpecEd25519,
  studioScopeKey,
  unboxSecret,
  verifyRootKeyRotation,
  verifySignedStackEnvelope,
  type StackRuntimeEnv,
  type StackSpec,
} from './core.ts'
import { createMemoryStackRuntimeEnv } from './testing.ts'

function makeTestSpec(id = 'gc11-stack'): StackSpec {
  return {
    version: 1,
    meta: { id, title: 'GC-11 Test Stack' },
    orchestrations: {
      updateOrder: {
        name: 'ORCH_UPDATE_ORDER',
        label: 'Update order',
        mode: 'mutation',
        inputFormat: 'inputs',
        confirmationEvidence: { minAffectedRows: 1 },
      },
    },
    initialState: {},
    initialCard: 'main',
    cards: [{ id: 'main', title: 'Main', blocks: [] }],
  }
}

describe('GC-11.1: Single-writer durable domain admission, schema epoch upcasters & unified recovery', () => {
  it('GC-11.1: serializes concurrent cross-scope admissions in the same Stack scope with zero TOCTOU double-dispatch', async () => {
    const baseStore = createMemoryJournalStore({ durability: 'strict' })
    let releaseFirstClaim!: () => void
    const firstClaimGate = new Promise<void>((resolve) => {
      releaseFirstClaim = resolve
    })
    let claimCount = 0
    const slowClaimStore: JournalStore = {
      ...baseStore,
      async claim(input) {
        claimCount += 1
        if (claimCount === 1) {
          await firstClaimGate
        }
        return baseStore.claim(input)
      },
    }
    const env: StackRuntimeEnv = {
      ...createMemoryStackRuntimeEnv('tab-1', { effectMode: 'live' }),
      journalStore: slowClaimStore,
    }

    let releaseSend!: () => void
    const sendGate = new Promise<void>((resolve) => {
      releaseSend = resolve
    })
    const sendSpy = vi.fn(async () => {
      await sendGate
      return { ok: true }
    })

    const unitA = createPreparedDispatchUnit({
      specId: 'gc11-race',
      branchPlant: '00030',
      scopeKey: effectScopeKey('mutation-checkpoint', {
        stackId: 'gc11-race',
        branchPlant: '00030',
      }),
      bindingKey: 'updateOrder',
      orchestration: 'ORCH_UPDATE_ORDER',
      label: 'Write A',
      inputsSummary: 'Order=1',
      resolvedInputs: { Order: '1' },
      mappedPayload: { inputs: [{ name: 'Order', value: '1' }] },
      now: 1_000,
    })
    const unitB = createPreparedDispatchUnit({
      specId: 'gc11-race',
      branchPlant: '00030',
      scopeKey: effectScopeKey(
        'offline-entry',
        { stackId: 'gc11-race', branchPlant: '00030' },
        'off-1',
      ),
      bindingKey: 'updateOrder',
      orchestration: 'ORCH_UPDATE_ORDER',
      label: 'Write B',
      inputsSummary: 'Order=2',
      resolvedInputs: { Order: '2' },
      mappedPayload: { inputs: [{ name: 'Order', value: '2' }] },
      now: 1_001,
    })

    const pA = dispatchPreparedMutation({
      unit: unitA,
      env,
      send: sendSpy,
      classify: () => ({ status: 'success', message: 'OK' }),
    })
    const pB = dispatchPreparedMutation({
      unit: unitB,
      env,
      send: sendSpy,
      classify: () => ({ status: 'success', message: 'OK' }),
    })

    // Let unitA's slow claim complete while unitB is serialized behind the scope coordinator lock.
    releaseFirstClaim()
    const resB = await pB
    expect(resB.outcome).toBe('blocked')
    expect(resB.message).toContain('unresolved pending claim')

    releaseSend()
    const resA = await pA
    expect(resA.outcome).toBe('confirmed')
    expect(sendSpy).toHaveBeenCalledTimes(1)
  })

  it('GC-11.1: upcasts legacy v1 unresolved checkpoints & bulk ledgers cleanly while quarantining unsupported future writer protocols', () => {
    const legacyCheckpoint = journalRecordToMutationCheckpoint('gc11-stack', {
      schemaVersion: 1,
      stepIndex: 0,
      steps: [],
      scopeKey: 'v2|mutation-checkpoint|gc11-stack|',
      attemptId: 'att-legacy-1',
      revision: 'rev-1',
      status: 'uncertain',
      createdAtMs: 1_000,
      updatedAtMs: 2_000,
      message: 'Reply lost before upgrade',
      payload: {
        schemaVersion: 1,
        specId: 'gc11-stack',
        bindingKey: 'updateOrder',
        orchestration: 'ORCH_UPDATE_ORDER',
        label: 'Update order',
        inputsSummary: 'Order=99',
      },
    })
    expect(legacyCheckpoint).toBeDefined()
    expect(legacyCheckpoint?.status).toBe('uncertain')
    expect(legacyCheckpoint?.quarantined).toBeUndefined()
    expect(legacyCheckpoint?.schemaVersion).toBe(DURABLE_DOMAIN_SCHEMA_EPOCH)

    const futureCheckpoint = journalRecordToMutationCheckpoint('gc11-stack', {
      schemaVersion: 1,
      stepIndex: 0,
      steps: [],
      scopeKey: 'v2|mutation-checkpoint|gc11-stack|',
      attemptId: 'att-future-1',
      revision: 'rev-9',
      status: 'uncertain',
      createdAtMs: 1_000,
      updatedAtMs: 2_000,
      payload: {
        schemaVersion: 2,
        minWriterProtocol: 99,
        specId: 'gc11-stack',
        bindingKey: 'updateOrder',
        orchestration: 'ORCH_UPDATE_ORDER',
        label: 'Update order',
        inputsSummary: 'Order=99',
      } as never,
    })
    expect(futureCheckpoint?.status).toBe('quarantined')
    expect(futureCheckpoint?.quarantined).toBe(true)

    const legacyBulk = journalRecordToBulkLedger('gc11-stack', {
      schemaVersion: 1,
      stepIndex: 0,
      steps: [],
      scopeKey: 'v2|bulk-ledger|gc11-stack|',
      attemptId: 'bulk-legacy-1',
      revision: 'rev-2',
      status: 'pending',
      createdAtMs: 1_000,
      updatedAtMs: 2_000,
      payload: {
        schemaVersion: 1,
        ownerId: 'tab-old',
        specId: 'gc11-stack',
        label: 'Release orders',
        total: 5,
        completed: 2,
        succeeded: 2,
        failed: 0,
      },
    })
    expect(legacyBulk?.status).toBe('pending')
    expect(legacyBulk?.quarantined).toBeUndefined()
    expect(legacyBulk?.schemaVersion).toBe(DURABLE_DOMAIN_SCHEMA_EPOCH)
  })

  it('GC-11.1: unifies post-reload Studio and Catalog unresolved claim listing and token-bound reconciliation', async () => {
    const store = createMemoryJournalStore({ durability: 'strict' })
    const studioKey = studioScopeKey({
      kind: 'studioLifecycleWrite',
      endpoint: 'https://ais.example.com',
      environment: 'JDV920',
      username: 'BA1',
      targetId: 'ORCH_TEST',
    })
    const catalogKey = 'v2|catalog-publish|gc11-stack||JDV920|https://ais.example.com'

    const c1 = await store.claim({
      scopeKey: studioKey,
      attemptId: 'st-1',
      nextRevision: 'r-st-1',
      stepIndex: 0,
      steps: [],
      payload: { kind: 'studioLifecycleWrite' },
      nowMs: 1_000,
    })
    await store.settle({
      scopeKey: studioKey,
      attemptId: 'st-1',
      expectedRevision: c1.revision,
      nextRevision: 'r-st-2',
      status: 'uncertain',
      message: 'Studio reply lost',
      nowMs: 1_100,
    })

    const c2 = await store.claim({
      scopeKey: catalogKey,
      attemptId: 'cat-1',
      nextRevision: 'r-cat-1',
      stepIndex: 0,
      steps: [],
      payload: { kind: 'catalogPublish' },
      nowMs: 1_200,
    })
    await store.settle({
      scopeKey: catalogKey,
      attemptId: 'cat-1',
      expectedRevision: c2.revision,
      nextRevision: 'r-cat-2',
      status: 'uncertain',
      message: 'Catalog publish reply lost',
      nowMs: 1_300,
    })

    const list = await listUnifiedUnresolvedDurableClaims(store)
    expect(list).toHaveLength(2)
    expect(list.map((x) => x.category)).toEqual(['catalog', 'studio'])

    // Wrong revision token fails closed
    expect(
      await reconcileUnifiedDurableClaim({
        store,
        category: 'catalog',
        scopeKey: catalogKey,
        attemptId: 'cat-1',
        revision: 'stale-rev',
        verdict: 'absent',
        message: 'Verified absent',
      }),
    ).toBe(false)

    // Matching token clears cleanly
    expect(
      await reconcileUnifiedDurableClaim({
        store,
        category: 'catalog',
        scopeKey: catalogKey,
        attemptId: 'cat-1',
        revision: 'r-cat-2',
        verdict: 'absent',
        message: 'Verified absent in F55STACKS',
      }),
    ).toBe(true)
    expect(
      await reconcileUnifiedDurableClaim({
        store,
        category: 'studio',
        scopeKey: studioKey,
        attemptId: 'st-1',
        revision: 'r-st-2',
        verdict: 'confirmed',
        message: 'Verified saved in Studio',
      }),
    ).toBe(true)
    expect(await listUnifiedUnresolvedDurableClaims(store)).toEqual([])
  })
})

describe('GC-11.2: Uptane/TUF key lifecycle states, dual-signed root rotation & server-side F55STACKS CAS', () => {
  it('GC-11.2: distinguishes active, retired (rollback-valid, publish-denied), and compromised (pre-revocation timestamp only) keys + dual-signed rotation', async () => {
    const spec = makeTestSpec('tuf-stack')
    const key1 = generateEd25519SigningKeyPair()
    const key2 = generateEd25519SigningKeyPair()

    const signedV1 = signStackSpecEd25519(spec, {
      privateKeyHex: key1.privateKeyHex,
      keyId: 'root-2026-q1',
      version: '1.0.0',
      environment: 'JPD920',
      signedAt: '2026-01-10T00:00:00Z',
    })

    // Dual-signed Uptane/TUF root key rotation transitions root-2026-q1 -> retired, root-2026-q2 -> active.
    const rotation = signRootKeyRotation({
      oldKeyId: 'root-2026-q1',
      oldPrivateKeyHex: key1.privateKeyHex,
      newKeyId: 'root-2026-q2',
      newPrivateKeyHex: key2.privateKeyHex,
      rotatedAt: '2026-04-01T00:00:00Z',
      environment: 'JPD920',
    })
    const rotated = verifyRootKeyRotation(rotation, { 'root-2026-q1': key1.publicKeyHex })
    expect(rotated.ok).toBe(true)
    if (!rotated.ok) {
      return
    }
    expect(rotated.keyStates['root-2026-q1']?.state).toBe('retired')
    expect(rotated.keyStates['root-2026-q2']?.state).toBe('active')

    // Retired key still verifies historical rollback, but is rejected for new publishes.
    const rollbackCheck = await verifySignedStackEnvelope(signedV1, {
      publicKeys: rotated.publicKeys,
      keyStates: rotated.keyStates,
      environment: 'JPD920',
      requireSignature: true,
      verificationPurpose: 'rollback',
    })
    expect(rollbackCheck.ok).toBe(true)

    const publishCheck = await verifySignedStackEnvelope(signedV1, {
      publicKeys: rotated.publicKeys,
      keyStates: rotated.keyStates,
      environment: 'JPD920',
      requireSignature: true,
      verificationPurpose: 'publish',
    })
    expect(publishCheck.ok).toBe(false)

    // Compromised key rejects without pre-revocation trusted timestamp, and accepts only with trustedTimestampAt < revokedAt.
    const compromisedStates = {
      'root-2026-q1': { state: 'compromised' as const, revokedAt: '2026-03-01T00:00:00Z' },
    }
    const rejectedNoTs = await verifySignedStackEnvelope(signedV1, {
      publicKeys: { 'root-2026-q1': key1.publicKeyHex },
      keyStates: compromisedStates,
      environment: 'JPD920',
      requireSignature: true,
      verificationPurpose: 'rollback',
    })
    expect(rejectedNoTs.ok).toBe(false)

    const acceptedPreRevocation = await verifySignedStackEnvelope(signedV1, {
      publicKeys: { 'root-2026-q1': key1.publicKeyHex },
      keyStates: compromisedStates,
      environment: 'JPD920',
      requireSignature: true,
      verificationPurpose: 'rollback',
      trustedTimestampAt: '2026-02-01T00:00:00Z',
    })
    expect(acceptedPreRevocation.ok).toBe(true)

    const rejectedPostRevocation = await verifySignedStackEnvelope(signedV1, {
      publicKeys: { 'root-2026-q1': key1.publicKeyHex },
      keyStates: compromisedStates,
      environment: 'JPD920',
      requireSignature: true,
      verificationPurpose: 'rollback',
      trustedTimestampAt: '2026-03-02T00:00:00Z',
    })
    expect(rejectedPostRevocation.ok).toBe(false)
  })

  it('GC-11.2: fails closed when F55STACKS publish returns server-side CAS_CONFLICT', async () => {
    const spec = makeTestSpec('cas-stack')
    const store = createMemoryJournalStore({ durability: 'strict' })
    const env: StackRuntimeEnv = {
      ...createMemoryStackRuntimeEnv('pub-1', { effectMode: 'live' }),
      targetIdentity: 'https://ais.example.com',
      journalStore: store,
    }
    const client: OrchestrationClient = {
      invoke: vi.fn(async (name: string) => {
        if (name === 'E1STACKS_ORCH_GET_SPEC') {
          return { text: '' }
        }
        return {
          jde__status: 'SUCCESS',
          casConflict: true,
          errorCode: 'CAS_CONFLICT',
          message: 'Head revision moved concurrently on F55STACKHEAD.',
        }
      }),
    }

    const res = await publishJdeStackSpec(client, spec, {
      category: 'Operations',
      role: 'BUYER',
      version: '1.1.0',
      environment: 'JDV920',
      reviewedLiveText: null,
      env,
      journalStore: store,
    })
    expect(res.status).toBe('failure')
    expect(res.message).toContain('Head revision moved concurrently')
  })
})

describe('GC-11.3: IFC SecretBox, allowlist serializeSafe & Non-Interference Canaries', () => {
  it('GC-11.3: keeps SecretBox opaque to JSON/string coercion and unboxes only at allowlisted AuthSinks', () => {
    const raw = 'SUPER_LIVE_AIS_TOKEN_987654321'
    const box = createSecretBox(raw, 'ais-token')
    expect(isSecretBox(box)).toBe(true)
    expect(JSON.stringify({ token: box })).not.toContain(raw)
    expect(String(box)).toBe('[REDACTED]')
    expect(box.toString()).toBe('[REDACTED]')
    expect(unboxSecret(box, 'ais-auth-header')).toBe(raw)
    expect(() => unboxSecret(box, 'unapproved-sink' as never)).toThrow(/refused/)
    expect(() => unboxSecret({} as never, 'ais-auth-header')).toThrow(/Invalid or forged/)
  })

  it('GC-11.3: satisfies formal Non-Interference across serializeSafe and buildSupportBundle (headers, URLs, SecretBox, knownSecrets)', async () => {
    const safeCheck = await checkNonInterference((secret, box) =>
      JSON.stringify(
        serializeSafe(
          {
            endpoint: `https://svc:${secret}@ais.example.com/jderest/v2/dataservice?token=${secret}&env=JDV920`,
            headers: [{ name: 'Authorization', value: `Bearer ${secret}` }],
            boxed: box,
            password: secret,
            echo: `JDE rejected request with ${secret}`,
          },
          { knownSecrets: [secret] },
        ),
      ),
    )
    expect(safeCheck.ok).toBe(true)
    expect(safeCheck.outputA).toBe(safeCheck.outputB)

    const spec = makeTestSpec('ifc-bundle')
    const bundleCheck = await checkNonInterference((secret, box) =>
      buildSupportBundle({
        spec,
        user: { userId: 'OP1', environment: 'JDV920' },
        activeCardId: 'main',
        timestamp: '2026-12-26T00:00:00Z',
        activeFilters: {
          search: `https://ais.example.com?token=${secret}`,
          boxed: box,
          headers: [{ name: 'x-api-key', value: secret }],
        },
        notice: {
          status: 'failure',
          headline: 'Call failed',
          guidance: `Auth error for ${secret}`,
          technicalDetail: `Authorization: Bearer ${secret}`,
        },
        activity: [
          {
            id: 1,
            timestamp: '2026-12-26T00:00:00Z',
            orchestration: 'ORCH_UPDATE_ORDER',
            label: 'Update order',
            mode: 'mutation',
            status: 'failure',
            durationMs: 42,
            message: `Rejected token=${secret}`,
            inputsSummary: `apiKey=${secret}`,
          },
        ],
        knownSecrets: [secret],
      }),
    )
    expect(bundleCheck.ok).toBe(true)
    expect(bundleCheck.outputA).toBe(bundleCheck.outputB)
  })
})
