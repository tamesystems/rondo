import { runDurableEffect } from '@tamesystems/durable-effects'
import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import { isSensitiveFieldKey, redactInlineSecrets } from '@tamesystems/jde-wire'
import {
  buildStackTrustManifest,
  createAisRestClient,
  parseStackTrustManifest,
  stringifyStackTrustManifest,
  trustManifestToVerifyOptions,
  type EnterpriseOne,
} from '@tamesystems/rondo-host'
import { describe, expect, it, vi } from 'vite-plus/test'

import { connectHost } from '../../jde-jas/src/host-client.ts'

import {
  createPortalGatewayHandler,
  createSqlitePortalNonceStore,
  signApprovalCallbackToken,
  signPortalInviteToken,
} from '../../rondo-packager/src/portal-gateway.ts'
import {
  buildEffectCommitment,
  buildSessionExecutionEnvelope,
  buildSupportBundle,
  collectRuntimeSecretBoxes,
  compileOrchestrationWriteIntent,
  consumeApprovalGrant,
  createEntitlementSnapshot,
  createReadOnlyHostMembrane,
  createStackHostController,
  createStackMutationJournalStore,
  effectScopeKey,
  enforceEffectRealmHost,
  evaluateAndMintApprovalGrant,
  executeIntent,
  generateEd25519SigningKeyPair,
  HELD_ORDERS_STACK,
  isEffectCommitment,
  isReadOnlyHost,
  isStackEntitled,
  isThrownNotSentRejection,
  lintStackSpec,
  publishJdeStackSpec,
  signStackSpecEd25519,
  StackSession,
  verifySignedStackEnvelope,
  type StackSpec,
} from './core.ts'
import { compileFormServiceWriteIntent } from './durable-write-capability.ts'
import { sameOperatingContext } from './host-controller.ts'
import { resolveBindingCommitmentPayload } from './invoke-binding.ts'
import { tagWriteScopeKey } from './mutation-checkpoint-journal.ts'
import { transactionStepScopeKey } from './mutation-journal.ts'
import { createMemoryStackRuntimeEnv } from './testing.ts'

function makeConfirmedApprovalSpec(): StackSpec {
  return {
    version: 1,
    meta: { id: 'wiring-sprint1-test', title: 'Wiring Sprint 1 Test' },
    initialCard: 'main',
    initialState: {
      orderNumber: '45001',
      amount: 15000,
      rows: [{ orderNumber: '45001', amount: 15000 }],
    },
    orchestrations: {
      approvePo: {
        name: 'ORCH_APPROVE_PO',
        label: 'Approve PO',
        mode: 'mutation',
        inputFormat: 'inputs',
        offlineQueueable: true,
        confirmMessage: 'Approve PO {{state.orderNumber}}?',
        confirmationEvidence: { requiredKeys: ['approvalId'] },
      },
    },
    approvals: {
      poApproval: {
        label: 'PO Approval',
        approveBinding: 'approvePo',
        approveInputs: {},
        amountExpr: { $state: 'amount' },
        tiers: [{ id: 't1', label: 'Director', maxAmount: 50000, role: 'DIR_APPROVER' }],
      },
    },
    transactions: {
      approveTx: {
        label: 'Approve PO Transaction',
        steps: [
          {
            id: 'step1',
            label: 'Approve PO',
            kind: 'orchestration',
            binding: 'approvePo',
            inputs: {
              orderNumber: { $state: 'orderNumber' },
              amount: { $state: 'amount' },
            },
          },
        ],
      },
    },
    cards: [
      {
        id: 'main',
        title: 'Main',
        blocks: [
          {
            kind: 'table',
            id: 'tbl',
            title: 'Orders',
            rowsPath: 'rows',
            columns: [{ key: 'orderNumber', label: 'Order' }],
            bulkAction: {
              label: 'Bulk Approve',
              binding: 'approvePo',
              approvalPolicyId: 'poApproval',
              inputs: {
                orderNumber: { $item: 'orderNumber' },
                amount: { $item: 'amount' },
              },
            },
          },
          {
            kind: 'actions',
            id: 'actions',
            buttons: [
              {
                id: 'btnApprove',
                label: 'Approve',
                actions: [
                  {
                    type: 'callOrchestration',
                    binding: 'approvePo',
                    inputs: {
                      orderNumber: { $state: 'orderNumber' },
                      amount: { $state: 'amount' },
                    },
                  },
                ],
              },
              {
                id: 'btnTx',
                label: 'Approve Tx',
                actions: [{ type: 'runTransaction', transactionId: 'approveTx' }],
              },
            ],
          },
        ],
      },
    ],
  }
}

describe('Wiring Sprint 1 + 1.5 + 2: real production entrypoint verification', () => {
  it('VER-03 & VER-04: StackSession mints EffectCommitment on confirm, executeIntent rejects e1.user drift as not-sent, and ReadOnlyHost membrane blocks executeIntent even without effectMode', async () => {
    const invoke = vi.fn(async () => ({ jde__status: 'SUCCESS', approvalId: 'APR-1' }))
    const e1: EnterpriseOne = {
      user: { userId: 'DIR_1', environment: 'JDV920', role: 'DIR_APPROVER' },
      client: { invoke },
    }
    const spec = makeConfirmedApprovalSpec()
    const env = createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })
    const session = new StackSession(() => {}, env)
    session.sync(spec, e1)

    await session.runActions([
      {
        type: 'callOrchestration',
        binding: 'approvePo',
        inputs: { orderNumber: '45001', amount: 15000 },
      },
    ])
    const pending = session.snapshot.pendingConfirm
    expect(pending).toBeDefined()
    expect(isEffectCommitment(pending?.commitment)).toBe(true)
    expect(pending?.commitment?.display.environment).toBe('JDV920')
    expect(pending?.commitment?.display.userId).toBe('DIR_1')
    expect(invoke).toHaveBeenCalledTimes(0)

    // Confirming with matching authority dispatches cleanly
    pending!.onConfirm()
    await vi.waitFor(() => {
      expect(invoke).toHaveBeenCalledTimes(1)
    })

    // Direct sink drift test: even if caller passes matching currentAuthority, mutated e1.user.environment MUST fail closed as rejected/not-sent!
    const store = createMemoryJournalStore()
    const driftedInvoke = vi.fn(async () => ({ jde__status: 'SUCCESS', approvalId: 'APR-2' }))
    const driftedE1: EnterpriseOne = {
      user: { userId: 'DIR_1', environment: 'JPD920', role: 'DIR_APPROVER' },
      client: { invoke: driftedInvoke },
    }
    const intent = compileOrchestrationWriteIntent('ORCH_APPROVE_PO', {
      inputs: [
        { name: 'orderNumber', value: '45001' },
        { name: 'amount', value: '15000' },
      ],
    })
    const commitment = buildEffectCommitment({
      origin: 'same-origin',
      environment: 'JDV920',
      userId: 'DIR_1',
      roles: ['DIR_APPROVER'],
      branchPlant: '',
      specDigest: 'sha256:spec',
      destination: 'ORCH_APPROVE_PO',
      canonicalPayload: intent.kind === 'orchestration' ? intent.payload : {},
      title: 'Confirm Approve PO?',
    })

    const res = await runDurableEffect({
      store,
      scopeKey: 'drift-sink-test',
      payload: { intent },
      isRejectedError: isThrownNotSentRejection,
      dispatch: async (attempt) => {
        await executeIntent(attempt, {
          e1: driftedE1,
          effectMode: 'live',
          commitment,
          currentAuthority: commitment.authority,
        })
        return { outcome: 'confirmed', output: {} }
      },
    })
    expect(res.outcome).toBe('rejected')
    if (res.outcome === 'rejected') {
      expect(res.dispatch).toBe('not-sent')
    }
    expect(driftedInvoke).toHaveBeenCalledTimes(0)

    // OCap ReadOnlyHost membrane is branded and blocked at executeIntent even if effectMode is omitted
    const ro = createReadOnlyHostMembrane(driftedE1)
    expect(isReadOnlyHost(ro)).toBe(true)
    expect(isReadOnlyHost(ro.enterpriseOne)).toBe(true)
    expect(isReadOnlyHost(ro.enterpriseOne.client)).toBe(true)
    const roRes = await runDurableEffect({
      store,
      scopeKey: 'readonly-membrane-sink-test',
      payload: { intent },
      isRejectedError: isThrownNotSentRejection,
      dispatch: async (attempt) => {
        await executeIntent(attempt, { e1: ro.enterpriseOne })
        return { outcome: 'confirmed', output: {} }
      },
    })
    expect(roRes.outcome).toBe('rejected')
    if (roRes.outcome === 'rejected') {
      expect(roRes.dispatch).toBe('not-sent')
    }
    expect(driftedInvoke).toHaveBeenCalledTimes(0)
  })

  it('VER-05: enforces pre-claim Approval PEP across multi-step transactions and offline queue sync (zero journal claims), plus grant expiry/decision/operator checks and *ALL stripping', async () => {
    const invoke = vi.fn(async () => ({ jde__status: 'SUCCESS', approvalId: 'APR-NO' }))
    const e1: EnterpriseOne = {
      user: { userId: 'CLERK_1', environment: 'JDV920', role: '*ALL' },
      client: { invoke },
    }
    const spec = makeConfirmedApprovalSpec()
    const env = createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })
    const store = createStackMutationJournalStore(env)
    const session = new StackSession(() => {}, env)
    session.sync(spec, e1)

    // 1. Multi-step transaction MUST be denied BEFORE claiming a tx-step durable record, with 0 transport calls
    await session.runActions([{ type: 'runTransaction', transactionId: 'approveTx' }])
    expect(invoke).toHaveBeenCalledTimes(0)
    const txStepClaims = (await store.list('v2|')).filter((r) => r.scopeKey.includes('tx-step'))
    expect(txStepClaims).toHaveLength(0)

    // 2. Offline queue enqueue MUST succeed (`offlineQueueable: true`), then sync MUST deny BEFORE claiming an offline-entry durable record
    const enqueued = await session.enqueueOfflineMutation('approvePo', {
      orderNumber: '45001',
      amount: 15000,
    })
    expect(enqueued).toBe(true)
    expect(session.snapshot.offlineQueue).toHaveLength(1)
    expect(session.snapshot.offlineQueue[0]?.status).toBe('queued')

    await session.syncOfflineQueue()
    expect(invoke).toHaveBeenCalledTimes(0)
    expect(session.snapshot.offlineQueue[0]?.status).toBe('rejected')
    const offlineClaims = (await store.list('v2|')).filter((r) =>
      r.scopeKey.includes('offline-entry'),
    )
    expect(offlineClaims).toHaveLength(0)

    // 3. isStackEntitled strips *ALL wildcard
    expect(isStackEntitled(['BUYER_APPROVE'], { entitlements: ['*ALL'] })).toBe(false)
    expect(isStackEntitled(['BUYER_APPROVE'], { entitlements: ['BUYER_APPROVE'] })).toBe(true)

    // 4. consumeApprovalGrant rejects expired grants, mismatched decision, and mismatched operator
    const dirEnvelope = buildSessionExecutionEnvelope({
      enterpriseOne: {
        user: { userId: 'DIR_1', environment: 'JDV920', role: 'DIR_APPROVER' },
        client: { invoke },
      },
      spec,
    })
    const otherEnvelope = buildSessionExecutionEnvelope({
      enterpriseOne: {
        user: { userId: 'DIR_2', environment: 'JDV920', role: 'DIR_APPROVER' },
        client: { invoke },
      },
      spec,
    })
    const minted = evaluateAndMintApprovalGrant({
      policyId: 'poApproval',
      policy: spec.approvals!.poApproval!,
      bindingKey: 'approvePo',
      decision: 'approve',
      payload: { orderNumber: '45001', amount: 15000 },
      ctx: {
        state: { amount: 15000 },
        user: {
          userId: 'DIR_1',
          environment: 'JDV920',
          role: 'DIR_APPROVER',
          roles: ['DIR_APPROVER'],
        },
        now: new Date(1000),
      },
      envelope: dirEnvelope,
      nowMs: 1000,
    })
    expect(minted.ok).toBe(true)
    if (minted.ok) {
      const expired = consumeApprovalGrant({
        grant: minted.grant,
        policyId: 'poApproval',
        bindingKey: 'approvePo',
        payload: { orderNumber: '45001', amount: 15000 },
        envelope: dirEnvelope,
        nowMs: 1000 + 6 * 60_000,
      })
      expect(expired.allowed).toBe(false)
      if (!expired.allowed) {
        expect(expired.reason).toContain('expired')
      }

      const wrongDecision = consumeApprovalGrant({
        grant: minted.grant,
        policyId: 'poApproval',
        bindingKey: 'approvePo',
        expectedDecision: 'reject',
        payload: { orderNumber: '45001', amount: 15000 },
        envelope: dirEnvelope,
        nowMs: 1500,
      })
      expect(wrongDecision.allowed).toBe(false)

      const wrongOperator = consumeApprovalGrant({
        grant: minted.grant,
        policyId: 'poApproval',
        bindingKey: 'approvePo',
        expectedDecision: 'approve',
        payload: { orderNumber: '45001', amount: 15000 },
        envelope: otherEnvelope,
        nowMs: 1500,
      })
      expect(wrongOperator.allowed).toBe(false)
    }
  })

  it('VER-04 & VER-08: Portal Gateway rejects v1 downgrade, mismatched specDigest, and oversized TTL, and accepts valid v2 tokens', async () => {
    const secret = 'rondo-strong-signing-secret-9f2a8c4e7b1d6a3f0e5c8b2a4d7e1f90'
    const nonceStore = createSqlitePortalNonceStore({ path: ':memory:' })
    try {
      const dispatchOrchestration = vi.fn(async () => ({ status: 200, body: { ok: true } }))
      const gw = createPortalGatewayHandler({
        signingSecret: secret,
        nonceStore,
        allowedInviteOrchestrations: ['ORCH_STAGE_VENDOR'],
        allowedApprovalOrchestrations: ['ORCH_APPROVE_PO'],
        expectedOrigin: 'https://portal.example.com',
        expectedEnvironment: 'JDV920',
        expectedSpecDigest: 'sha256:expected-spec',
        maxTokenTtlMs: 3_600_000,
        adapter: { dispatchOrchestration },
        now: () => 1_700_000_000_000,
      })

      // 1. V1 invite token missing pinned caveats MUST fail closed (403)
      const v1Invite = signPortalInviteToken(
        {
          specId: 'vendor-quote',
          recipientRef: 'vendor@example.com',
          allowedOrchestration: 'ORCH_STAGE_VENDOR',
          ttlMs: 300_000,
          nowMs: 1_700_000_000_000,
        },
        secret,
      )
      const resV1 = await gw.handle({
        method: 'POST',
        url: '/api/portal/invite/submit',
        headers: {},
        body: JSON.stringify({ token: v1Invite, inputs: { name: 'Acme' } }),
      })
      expect(resV1.status).toBe(403)
      expect(dispatchOrchestration).toHaveBeenCalledTimes(0)

      // 2. V2 invite token with mismatched specDigest MUST fail closed (403)
      const badDigestInvite = signPortalInviteToken(
        {
          specId: 'vendor-quote',
          recipientRef: 'vendor@example.com',
          allowedOrchestration: 'ORCH_STAGE_VENDOR',
          origin: 'https://portal.example.com',
          environment: 'JDV920',
          specDigest: 'sha256:tampered-spec',
          ttlMs: 300_000,
          nowMs: 1_700_000_000_000,
        },
        secret,
      )
      const resBadDigest = await gw.handle({
        method: 'POST',
        url: '/api/portal/invite/submit',
        headers: {},
        body: JSON.stringify({ token: badDigestInvite, inputs: { name: 'Acme' } }),
      })
      expect(resBadDigest.status).toBe(403)
      expect(dispatchOrchestration).toHaveBeenCalledTimes(0)

      // 3. Valid V2 invite token with matching caveats succeeds (200)
      const goodInvite = signPortalInviteToken(
        {
          specId: 'vendor-quote',
          recipientRef: 'vendor@example.com',
          allowedOrchestration: 'ORCH_STAGE_VENDOR',
          origin: 'https://portal.example.com',
          environment: 'JDV920',
          specDigest: 'sha256:expected-spec',
          ttlMs: 300_000,
          nowMs: 1_700_000_000_000,
        },
        secret,
      )
      const resGood = await gw.handle({
        method: 'POST',
        url: '/api/portal/invite/submit',
        headers: {},
        body: JSON.stringify({ token: goodInvite, inputs: { name: 'Acme' } }),
      })
      expect(resGood.status).toBe(200)
      expect(dispatchOrchestration).toHaveBeenCalledTimes(1)

      // 4. Oversized approval callback TTL MUST fail closed (401)
      const longApproval = signApprovalCallbackToken(
        {
          approvalId: 'APR-1',
          actorId: 'DIR_1',
          requesterId: 'REQ_1',
          orchestration: 'ORCH_APPROVE_PO',
          decision: 'APPROVE',
          inputs: { orderNumber: '45001' },
          origin: 'https://portal.example.com',
          environment: 'JDV920',
          specDigest: 'sha256:expected-spec',
          ttlMs: 7_200_000,
          nowMs: 1_700_000_000_000,
        },
        secret,
      )
      const resTtl = await gw.handle({
        method: 'POST',
        url: '/api/portal/approvals/callback',
        headers: {},
        body: JSON.stringify({ token: longApproval }),
      })
      expect(resTtl.status).toBe(401)
      expect(dispatchOrchestration).toHaveBeenCalledTimes(1)
    } finally {
      await nonceStore.close()
    }
  })

  it('VER-08: redacts jde-AIS-Auth in headers and URLs, scrubs echoed AIS session tokens in REST errors, and sweeps SecretBox values without unboxing at AuthSink', async () => {
    expect(isSensitiveFieldKey('jde-AIS-Auth')).toBe(true)
    expect(redactInlineSecrets('Header jde-AIS-Auth: opaque-token-xyz123 failed')).not.toContain(
      'opaque-token-xyz123',
    )
    expect(
      redactInlineSecrets('GET https://ais.example.com/jderest?jde-AIS-Auth=url-tok-778899'),
    ).not.toContain('url-tok-778899')

    // AIS REST client scrubs echoed session tokens from HTTP error messages
    const echoedToken = 'raw-ais-session-token-echoed-987654'
    const aisClient = createAisRestClient({
      baseUrl: 'https://ais.example.com/jderest',
      auth: {
        mode: 'token',
        session: {
          version: 1,
          endpoint: 'https://ais.example.com/jderest',
          deviceName: 'test-dev',
          token: echoedToken,
          user: { userId: 'OP1', environment: 'JDV920' },
        },
      },
      fetch: async () => ({
        ok: false,
        status: 400,
        statusText: 'Bad Request',
        text: async () => `Server rejected token value ${echoedToken} unexpectedly`,
        headers: { get: () => null },
      }),
    })
    await expect(aisClient.invoke('ORCH_TEST', {})).rejects.toThrow()
    try {
      await aisClient.invoke('ORCH_TEST', {})
    } catch (caught: unknown) {
      expect(caught instanceof Error ? caught.message : String(caught)).not.toContain(echoedToken)
    }

    const spec = makeConfirmedApprovalSpec()
    const secretVal = 'super-secret-bearer-token-998877'
    const boxes = collectRuntimeSecretBoxes({
      apiKey: secretVal,
      nested: { sessionToken: 'nested-tok-665544' },
    })
    expect(boxes.length).toBe(2)
    const bundle = buildSupportBundle({
      spec,
      user: { userId: 'OP1', environment: 'JDV920' },
      activeCardId: 'main',
      activity: [],
      notice: {
        status: 'failure',
        headline: 'Failed',
        guidance: `Leaked ${secretVal} and nested-tok-665544`,
      },
      boxedSecrets: boxes,
    })
    expect(bundle).not.toContain(secretVal)
    expect(bundle).not.toContain('nested-tok-665544')
  })

  it('VER-11: jde-jas clonePayload deep-clones shared/cyclic refs AND Date/Uint8Array/Map/Set with full mutation isolation and __proto__ safety', async () => {
    let seenByProxy: Record<string, unknown> | undefined
    const fakeTop = {
      AISProxy: {
        callOrchestration: () => {},
        callService: (input: Record<string, unknown>, _svc: string, cb: (r: unknown) => void) => {
          seenByProxy = input
          const shared = input['a'] as Record<string, unknown>
          shared['mutated'] = true
          ;(input['dt'] as Date).setUTCFullYear(1999)
          ;(input['bytes'] as Uint8Array)[0] = 99
          ;(input['map'] as Map<string, string>).set('k', 'mutated')
          ;(input['set'] as Set<string>).add('mutated')
          cb({ ok: true })
        },
      },
      getUserId: () => 'OP1',
      getUserEnvironment: () => 'JDV920',
    }
    const host = connectHost(fakeTop as unknown as Parameters<typeof connectHost>[0])
    const shared = { tag: 'orig' }
    const dt = new Date('2026-01-01T00:00:00Z')
    const bytes = new Uint8Array([1, 2, 3])
    const map = new Map([['k', 'orig']])
    const set = new Set(['orig'])
    const payload: Record<string, unknown> = { a: shared, b: shared, dt, bytes, map, set }
    Object.defineProperty(payload, '__proto__', {
      value: { polluted: true },
      enumerable: true,
      configurable: true,
      writable: true,
    })
    payload['self'] = payload

    await host.client.callAISService!('dataservice', payload)
    expect(seenByProxy).toBeDefined()
    expect(seenByProxy!['a']).not.toBe(shared)
    expect(seenByProxy!['b']).not.toBe(shared)
    expect(seenByProxy!['a']).toBe(seenByProxy!['b'])
    expect(seenByProxy!['self']).toBe(seenByProxy)
    expect((shared as Record<string, unknown>)['mutated']).toBeUndefined()
    // Non-plain built-ins must be distinct clones so proxy mutation never leaks to caller
    expect(seenByProxy!['dt']).toBeInstanceOf(Date)
    expect(seenByProxy!['dt']).not.toBe(dt)
    expect(dt.getUTCFullYear()).toBe(2026)
    expect(seenByProxy!['bytes']).toBeInstanceOf(Uint8Array)
    expect(seenByProxy!['bytes']).not.toBe(bytes)
    expect(bytes[0]).toBe(1)
    expect(seenByProxy!['map']).toBeInstanceOf(Map)
    expect(seenByProxy!['map']).not.toBe(map)
    expect(map.get('k')).toBe('orig')
    expect(seenByProxy!['set']).toBeInstanceOf(Set)
    expect(seenByProxy!['set']).not.toBe(set)
    expect(set.has('mutated')).toBe(false)
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined()
  })

  it('VER-07: StackTrustManifest round-trips TUF keyStates and forwards retired/compromised enforcement into verifySignedStackEnvelope', async () => {
    const retiredPair = generateEd25519SigningKeyPair()
    const compromisedPair = generateEd25519SigningKeyPair()
    const built = buildStackTrustManifest({
      publicKeys: {
        'k-retired': retiredPair.publicKeyHex,
        'k-compromised': compromisedPair.publicKeyHex,
      },
      allowedEnvironments: ['JPD920'],
      keyStates: {
        'k-retired': { state: 'retired' },
        'k-compromised': { state: 'compromised', revokedAt: '2026-06-01T00:00:00Z' },
      },
    })
    expect(built.ok).toBe(true)
    if (!built.ok) {
      return
    }
    const reparsed = parseStackTrustManifest(stringifyStackTrustManifest(built.manifest))
    expect(reparsed.ok).toBe(true)
    if (!reparsed.ok) {
      return
    }
    const verifyOpts = trustManifestToVerifyOptions(reparsed.manifest)
    expect(verifyOpts.keyStates?.['k-retired']?.state).toBe('retired')
    expect(verifyOpts.keyStates?.['k-compromised']?.state).toBe('compromised')

    const spec = makeConfirmedApprovalSpec()
    const retiredEnv = signStackSpecEd25519(spec, {
      privateKeyHex: retiredPair.privateKeyHex,
      keyId: 'k-retired',
      version: '1.0.0',
      environment: 'JPD920',
      signedAt: '2026-05-01T00:00:00Z',
    })
    // Retired key verifies historical rollback, but rejects new publish
    expect(
      (
        await verifySignedStackEnvelope(retiredEnv, {
          ...verifyOpts,
          environment: 'JPD920',
          requireSignature: true,
          verificationPurpose: 'rollback',
        })
      ).ok,
    ).toBe(true)
    expect(
      (
        await verifySignedStackEnvelope(retiredEnv, {
          ...verifyOpts,
          environment: 'JPD920',
          requireSignature: true,
          verificationPurpose: 'publish',
        })
      ).ok,
    ).toBe(false)

    // Compromised key rejects without a pre-revocation trustedTimestampAt
    const compEnv = signStackSpecEd25519(spec, {
      privateKeyHex: compromisedPair.privateKeyHex,
      keyId: 'k-compromised',
      version: '1.0.0',
      environment: 'JPD920',
      signedAt: '2026-05-01T00:00:00Z',
    })
    expect(
      (
        await verifySignedStackEnvelope(compEnv, {
          ...verifyOpts,
          environment: 'JPD920',
          requireSignature: true,
        })
      ).ok,
    ).toBe(false)
  })

  it('Sprint 5.1 SOL-04: publishJdeStackSpec blocks on real branch-scoped tx-step and tag-write claims while preserving cross-env/target isolation', async () => {
    const spec = HELD_ORDERS_STACK
    const env = createMemoryStackRuntimeEnv('http://ais.local:9200', {
      effectMode: 'live',
      mutationDurability: 'accept-best-effort',
    })
    const store = createStackMutationJournalStore(env)
    const publishedSpecs = new Map<string, string>()
    const readInputsMap = (payload: unknown): Record<string, string> => {
      const list = (
        payload as {
          readonly inputs?: readonly { readonly name: string; readonly value: string }[]
        }
      )?.inputs
      return Object.fromEntries((list ?? []).map((entry) => [entry.name, entry.value]))
    }
    const invoke = vi.fn(async (orch: string, payload?: unknown) => {
      const map = readInputsMap(payload)
      if (orch === 'E1STACKS_ORCH_GETSPEC') {
        return { text: publishedSpecs.get(map['NAME'] ?? '') ?? '' }
      }
      if (orch === 'E1STACKS_ORCH_PUBLISH') {
        publishedSpecs.set(
          `${map['STACK_ID'] ?? ''}_v${map['VERSION'] ?? ''}`,
          map['SPEC_JSON'] ?? '',
        )
      }
      return { jde__status: 'SUCCESS', affectedRows: 1 }
    })
    const client = { invoke }
    const e1Jdv: EnterpriseOne = { user: { userId: 'DEV1', environment: 'JDV920' }, client }
    const envelopeJdv = buildSessionExecutionEnvelope({
      spec,
      enterpriseOne: e1Jdv,
      targetIdentity: 'http://ais.local:9200',
    })

    // Persist a REAL production tx-step claim under branchPlant '00030' with executionEnvelope
    const txScope = transactionStepScopeKey(
      { stackId: spec.meta.id, branchPlant: '00030' },
      'run-1',
      'step-1',
    )
    const claimed = await runDurableEffect({
      store,
      scopeKey: txScope,
      attemptId: 'tx-blocking-1',
      payload: {
        runId: 'run-1',
        stepId: 'step-1',
        intent: compileOrchestrationWriteIntent('ORCH_APPROVE_PO', { orderNo: '1' }),
        executionEnvelope: envelopeJdv,
      },
      allowBestEffortMutations: true,
      terminal: 'retain',
      clock: env.now,
      dispatch: async () => ({ outcome: 'uncertain', message: 'Pending reconcile' }),
    })
    expect(claimed.outcome).toBe('uncertain')

    // 1. Same (stackId, JDV920, http://ais.local:9200) with env: MUST refuse publish BEFORE invoking JDE
    const resWithEnv = await publishJdeStackSpec(client, spec, {
      category: 'Ops',
      role: '*ALL',
      version: '1.0.0',
      environment: 'JDV920',
      status: 'published',
      notes: 'test',
      reviewedLiveText: null,
      currentEnvelope: envelopeJdv,
      env,
    })
    expect(resWithEnv.status).toBe('failure')
    expect(resWithEnv.message).toContain('unresolved uncertain claim')
    expect(
      invoke.mock.calls.some((args) => (args as unknown[])[0] === 'E1STACKS_ORCH_PUBLISH'),
    ).toBe(false)

    // 2. Same destination with journalStore-only (env omitted): MUST STILL refuse publish
    invoke.mockClear()
    const resStoreOnly = await publishJdeStackSpec(client, spec, {
      category: 'Ops',
      role: '*ALL',
      version: '1.0.0',
      environment: 'JDV920',
      status: 'published',
      notes: 'test',
      reviewedLiveText: null,
      currentEnvelope: envelopeJdv,
      journalStore: { ...store, durability: 'strict' },
    })
    expect(resStoreOnly.status).toBe('failure')
    expect(resStoreOnly.message).toContain('unresolved uncertain claim')
    expect(
      invoke.mock.calls.some((args) => (args as unknown[])[0] === 'E1STACKS_ORCH_PUBLISH'),
    ).toBe(false)

    // 3. Different environment (JPY920 on same target): MUST NOT be blocked by JDV920 tx-step claim
    invoke.mockClear()
    const e1Jpy: EnterpriseOne = { user: { userId: 'DEV1', environment: 'JPY920' }, client }
    const envelopeJpy = buildSessionExecutionEnvelope({
      spec,
      enterpriseOne: e1Jpy,
      targetIdentity: 'http://ais.local:9200',
    })
    const resOtherEnv = await publishJdeStackSpec(client, spec, {
      category: 'Ops',
      role: '*ALL',
      version: '1.0.0',
      environment: 'JPY920',
      status: 'published',
      notes: 'test',
      reviewedLiveText: null,
      currentEnvelope: envelopeJpy,
      env,
    })
    expect(resOtherEnv.message ?? '').not.toContain('unresolved uncertain claim')
    expect(
      invoke.mock.calls.some((args) => (args as unknown[])[0] === 'E1STACKS_ORCH_PUBLISH'),
    ).toBe(true)

    // 4. Different targetIdentity in JDV920: MUST NOT be blocked by http://ais.local:9200 claim
    invoke.mockClear()
    const envOtherTarget = createMemoryStackRuntimeEnv('http://other-ais:9200', {
      effectMode: 'live',
      mutationDurability: 'accept-best-effort',
    })
    const envelopeOtherTarget = buildSessionExecutionEnvelope({
      spec,
      enterpriseOne: e1Jdv,
      targetIdentity: 'http://other-ais:9200',
    })
    const resOtherTarget = await publishJdeStackSpec(client, spec, {
      category: 'Ops',
      role: '*ALL',
      version: '1.0.1',
      environment: 'JDV920',
      status: 'published',
      notes: 'test',
      reviewedLiveText: null,
      currentEnvelope: envelopeOtherTarget,
      journalStore: { ...store, durability: 'strict' },
      env: { ...envOtherTarget, journalStore: { ...store, durability: 'strict' } },
    })
    expect(resOtherTarget.message ?? '').not.toContain('unresolved uncertain claim')
    expect(
      invoke.mock.calls.some((args) => (args as unknown[])[0] === 'E1STACKS_ORCH_PUBLISH'),
    ).toBe(true)

    // 5. Real tag-write claim (per-kind segment parsing without executionEnvelope) blocks same destination, not JPY920
    const tagStore = createMemoryJournalStore({ durability: 'strict' })
    const tagScope = tagWriteScopeKey(
      { stackId: spec.meta.id, branchPlant: '00030' },
      'JDV920',
      'http://ais.local:9200',
      '[default]Line1/Start',
    )
    await runDurableEffect({
      store: tagStore,
      scopeKey: tagScope,
      attemptId: 'tag-blocking-1',
      payload: { tagPath: '[default]Line1/Start' },
      allowBestEffortMutations: false,
      terminal: 'retain',
      clock: env.now,
      dispatch: async () => ({ outcome: 'uncertain', message: 'PLC write uncertain' }),
    })
    publishedSpecs.clear()
    invoke.mockClear()
    const resTagBlocked = await publishJdeStackSpec(client, spec, {
      category: 'Ops',
      role: '*ALL',
      version: '1.0.2',
      environment: 'JDV920',
      status: 'published',
      notes: 'test',
      reviewedLiveText: null,
      currentEnvelope: envelopeJdv,
      journalStore: tagStore,
    })
    expect(resTagBlocked.status).toBe('failure')
    expect(resTagBlocked.message).toContain('unresolved uncertain claim')

    invoke.mockClear()
    const resTagOtherEnv = await publishJdeStackSpec(client, spec, {
      category: 'Ops',
      role: '*ALL',
      version: '1.0.3',
      environment: 'JPY920',
      status: 'published',
      notes: 'test',
      reviewedLiveText: null,
      currentEnvelope: envelopeJpy,
      journalStore: tagStore,
    })
    expect(resTagOtherEnv.message ?? '').not.toContain('unresolved uncertain claim')
    expect(
      invoke.mock.calls.some((args) => (args as unknown[])[0] === 'E1STACKS_ORCH_PUBLISH'),
    ).toBe(true)
  })

  it('Sprint 5.1 SOL-05: executeIntent binds FormServiceWriteIntent.request against EffectCommitment and rejects drifted requests', async () => {
    const formBinding = {
      name: 'UPDATE_ORDER_FORM',
      label: 'Update Order Form',
      mode: 'mutation' as const,
      inputFormat: 'inputs' as const,
      formService: {
        formName: 'P4310_W4310A',
        version: 'ZJDE0001',
        formServiceAction: 'U' as const,
        controlMap: { amount: '18' },
        submitControlId: '12',
      },
    }
    const originalRequest = resolveBindingCommitmentPayload(
      formBinding,
      { amount: '100' },
      { amount: '100' },
    )
    const driftedRequest = resolveBindingCommitmentPayload(
      formBinding,
      { amount: '999999' },
      { amount: '999999' },
    )
    const authority = {
      origin: 'https://rondo.example',
      environment: 'JDV920',
      userId: 'DEV1',
      roleSetHash: 'role-hash',
      branchPlant: '00030',
      specDigest: 'spec-digest-1',
      destination: formBinding.name,
      canonicalPayload: originalRequest,
    }
    const commitment = buildEffectCommitment({
      ...authority,
      title: 'Confirm Update Order Form?',
      facts: [{ key: 'amount', value: '100' }],
    })
    const mockFetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            fs_P4310_W4310A: { title: 'Order Detail', data: {} },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    )
    const client = createAisRestClient({
      baseUrl: 'https://ais.local:9200/jderest',
      auth: {
        mode: 'bearer',
        getAccessToken: () => 'test-token',
        user: { userId: 'DEV1', environment: 'JDV920' },
      },
      fetch: mockFetch as typeof globalThis.fetch,
    })
    const e1: EnterpriseOne = { user: { userId: 'DEV1', environment: 'JDV920' }, client }
    const store = createMemoryJournalStore({ durability: 'strict' })

    // 1. Drifted FormServiceWriteIntent.request MUST fail closed with COMMITMENT_MISMATCH before transport
    let caughtError: unknown
    await runDurableEffect({
      store,
      scopeKey: effectScopeKey('mutation-checkpoint', { stackId: 'fs-drift-test' }, 'drifted'),
      attemptId: 'fs-drift-1',
      payload: {
        intent: compileFormServiceWriteIntent(
          formBinding.name,
          driftedRequest as Parameters<typeof compileFormServiceWriteIntent>[1],
        ),
      },
      allowBestEffortMutations: false,
      terminal: 'release',
      dispatch: async (attempt) => {
        try {
          await executeIntent(attempt, {
            e1,
            client,
            expectedKind: 'formService',
            effectMode: 'live',
            commitment,
            currentAuthority: authority,
          })
          return { outcome: 'confirmed' as const, output: undefined }
        } catch (err) {
          caughtError = err
          return { outcome: 'rejected' as const, message: String(err) }
        }
      },
    })
    expect(isThrownNotSentRejection(caughtError)).toBe(true)
    expect((caughtError as { readonly domainCode?: string }).domainCode).toBe('COMMITMENT_MISMATCH')
    expect(String(caughtError)).toContain(
      'execution authority or payload changed after confirmation',
    )
    expect(mockFetch).not.toHaveBeenCalled()

    // 2. Untampered FormServiceWriteIntent.request passes commitment check and dispatches cleanly
    const cleanRes = await runDurableEffect({
      store,
      scopeKey: effectScopeKey('mutation-checkpoint', { stackId: 'fs-drift-test' }, 'clean'),
      attemptId: 'fs-clean-1',
      payload: {
        intent: compileFormServiceWriteIntent(
          formBinding.name,
          originalRequest as Parameters<typeof compileFormServiceWriteIntent>[1],
        ),
      },
      allowBestEffortMutations: false,
      terminal: 'release',
      dispatch: async (attempt) => {
        const executed = await executeIntent(attempt, {
          e1,
          client,
          expectedKind: 'formService',
          effectMode: 'live',
          commitment,
          currentAuthority: authority,
        })
        return { outcome: 'confirmed' as const, output: executed }
      },
    })
    expect(cleanRes.outcome).toBe('confirmed')
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })

  it('Sprint 6 SOL-02: StackSession structurally wraps raw live hosts in ReadOnlyHost membrane under RehearsalRealm', async () => {
    const rawInvoke = vi.fn(async () => ({ jde__status: 'SUCCESS' }))
    const openApp = vi.fn(() => true)
    const rawLiveE1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JPD920' },
      client: { invoke: rawInvoke },
      openApp,
    }
    const previewEnv = createMemoryStackRuntimeEnv('https://ais.prod/jderest', {
      effectMode: 'preview',
    })
    const guarded = enforceEffectRealmHost(previewEnv, rawLiveE1)
    expect(isReadOnlyHost(guarded)).toBe(true)
    expect(guarded.openApp).toBeUndefined()
    await expect(
      guarded.client.invoke('ORCH_APPROVE_PO', { orderNumber: '1' }, { mode: 'mutation' }),
    ).rejects.toThrow(/blocked/i)
    expect(rawInvoke).not.toHaveBeenCalled()

    // Read-only queries still pass through ReadOnlyHost membrane
    await guarded.client.invoke('ORCH_GET_ORDERS', {}, { mode: 'read' })
    expect(rawInvoke).toHaveBeenCalledTimes(1)

    // StackSession in preview mode automatically applies enforceEffectRealmHost on sync()
    const session = new StackSession(() => {}, previewEnv)
    const spec = makeConfirmedApprovalSpec()
    session.sync(spec, rawLiveE1, undefined, ['DIR_APPROVER'])
    const store = createStackMutationJournalStore(previewEnv)
    await session.runActions([
      {
        type: 'callOrchestration',
        binding: 'approvePo',
        inputs: { orderNumber: '45001', amount: 15000 },
      },
    ])
    expect(rawInvoke).toHaveBeenCalledTimes(1) // no mutation reached underlying client
    expect(await store.list('v2|')).toHaveLength(0)
  })

  it('Sprint 6 SOL-08: StackSession rejects stale EntitlementSnapshot epoch/identity and per-row bulk PEP blocks SOX self-approval', async () => {
    const invoke = vi.fn(async () => ({ jde__status: 'SUCCESS', affectedRows: 1 }))
    const env = createMemoryStackRuntimeEnv('https://ais.local/jderest', {
      effectMode: 'live',
      mutationDurability: 'accept-best-effort',
    })
    const e1OpB: EnterpriseOne = {
      user: { userId: 'OP_B', environment: 'JDV920', role: 'MGR_APPROVER' },
      client: { invoke },
    }
    const entitledSpec: StackSpec = {
      ...makeConfirmedApprovalSpec(),
      meta: {
        id: 'entitlement-epoch-test',
        title: 'Entitlement Epoch Test',
        requiredEntitlements: ['PO_APPROVAL'],
      },
    }
    // 1. Stale EntitlementSnapshot: prove BOTH identity-only staleness, epoch-only staleness,
    // missing scopeEpoch fail-closed, AND stale-snapshot rejection even without requiredEntitlements
    const staleIdentitySnapshot = createEntitlementSnapshot({
      epoch: 1,
      identityKey: 'op_a|jdv920',
      entitlements: ['PO_APPROVAL'],
      now: 1000,
    })
    const staleEpochOnlySnapshot = createEntitlementSnapshot({
      epoch: 1,
      identityKey: 'op_b|jdv920',
      entitlements: ['PO_APPROVAL'],
      now: 1000,
    })
    const session = new StackSession(() => {}, env)
    session.sync(entitledSpec, e1OpB, undefined, ['DIR_APPROVER'])
    // 1a. Missing scopeEpoch fails closed (no tautological fallback)
    session.setOperatingContext({
      entitlements: ['PO_APPROVAL'],
      entitlementSnapshot: staleEpochOnlySnapshot,
    })
    expect(session.snapshot.entitlementDenied).toContain('stale')
    // 1b. Same identity, mismatched epoch fails closed and blocks confirmed mutation execution
    session.setOperatingContext({
      entitlements: ['PO_APPROVAL'],
      entitlementSnapshot: staleEpochOnlySnapshot,
      scopeEpoch: 2,
    })
    expect(session.snapshot.entitlementDenied).toContain('stale')
    const suspended = await session.runActions([
      {
        type: 'callOrchestration',
        binding: 'approvePo',
        inputs: { orderNumber: '45001', amount: 500 },
      },
    ])
    expect(suspended).toBe('suspended')
    session.snapshot.pendingConfirm?.onConfirm()
    await vi.waitFor(() => {
      expect(session.snapshot.notice?.guidance).toContain('stale')
    })
    // Also verify a non-confirming mutation halts directly with 'halted'
    const directSpec: StackSpec = {
      ...entitledSpec,
      meta: { id: 'entitlement-direct-halt', title: 'Entitlement Direct Halt' },
      orchestrations: {
        ...entitledSpec.orchestrations,
        approvePo: { ...entitledSpec.orchestrations.approvePo!, confirmMessage: undefined },
      },
    }
    const directSession = new StackSession(() => {}, env)
    directSession.sync(directSpec, e1OpB, undefined, ['DIR_APPROVER'])
    directSession.setOperatingContext({
      entitlements: ['PO_APPROVAL'],
      entitlementSnapshot: staleEpochOnlySnapshot,
      scopeEpoch: 2,
    })
    // Stale snapshot is rejected even when requiredEntitlements is omitted on directSpec
    expect(directSession.snapshot.entitlementDenied).toContain('stale')
    const haltedEpoch = await directSession.runActions([
      {
        type: 'callOrchestration',
        binding: 'approvePo',
        inputs: { orderNumber: '45001', amount: 500 },
      },
    ])
    expect(haltedEpoch).toBe('halted')
    // 1c. Identity mismatch fails closed and sameOperatingContext detects snapshot/epoch updates
    expect(
      sameOperatingContext(
        {
          entitlements: ['PO_APPROVAL'],
          entitlementSnapshot: staleEpochOnlySnapshot,
          scopeEpoch: 1,
        },
        {
          entitlements: ['PO_APPROVAL'],
          entitlementSnapshot: staleEpochOnlySnapshot,
          scopeEpoch: 2,
        },
      ),
    ).toBe(false)
    session.setOperatingContext({
      entitlements: ['PO_APPROVAL'],
      entitlementSnapshot: staleIdentitySnapshot,
      scopeEpoch: 1,
    })
    expect(session.snapshot.entitlementDenied).toContain('stale')
    expect(invoke).not.toHaveBeenCalled()
    expect(await createStackMutationJournalStore(env).list('v2|')).toHaveLength(0)

    // 1d. HostController bumps scopeEpoch on entitlement-only changes (same identity/branch)
    const ctrl = createStackHostController({
      mode: 'catalog',
      enterpriseOne: e1OpB,
      operatingContext: { branchPlant: '00030', entitlements: ['PO_APPROVAL'] },
    })
    const epochBefore = ctrl.getSnapshot().scopeEpoch
    ctrl.setOperatingContext({ branchPlant: '00030', entitlements: ['RECEIVING'] })
    const snapAfter = ctrl.getSnapshot()
    expect(snapAfter.scopeEpoch).toBe(epochBefore + 1)
    expect(snapAfter.entitlementSnapshot?.epoch).toBe(epochBefore + 1)
    expect(snapAfter.operatingContext.scopeEpoch).toBe(epochBefore + 1)

    // 2. Bulk per-row PEP: operator holds MGR_APPROVER (passes pre-gate), row 1 succeeds, row 2 self-approval blocked pre-claim
    const bulkSpec: StackSpec = {
      version: 1,
      meta: { id: 'bulk-sod-pep-test', title: 'Bulk SoD PEP Test' },
      initialCard: 'main',
      initialState: {
        rows: [
          { id: 'PO-1', amount: 500, requesterUserId: 'BUYER1' },
          { id: 'PO-2', amount: 500, requesterUserId: 'MGR1' },
        ],
      },
      approvals: {
        poApproval: {
          label: 'PO Approval',
          amountExpr: { $item: 'amount' },
          approveBinding: 'approvePo',
          approveInputs: { orderNumber: { $item: 'id' } },
          tiers: [{ id: 'mgr', label: 'Manager', maxAmount: 1000, role: 'MGR_APPROVER' }],
        },
      },
      orchestrations: {
        approvePo: {
          name: 'ORCH_APPROVE_PO',
          label: 'Approve PO',
          mode: 'mutation',
          inputFormat: 'inputs',
          confirmationEvidence: { minAffectedRows: 1 },
        },
      },
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }
    const bulkInvoke = vi.fn(async () => ({ jde__status: 'SUCCESS', affectedRows: 1 }))
    const bulkEnv = createMemoryStackRuntimeEnv('https://ais.local/jderest', {
      effectMode: 'live',
      mutationDurability: 'accept-best-effort',
    })
    const bulkSession = new StackSession(() => {}, bulkEnv)
    bulkSession.sync(
      bulkSpec,
      {
        user: { userId: 'MGR1', environment: 'JDV920', role: 'MGR_APPROVER' },
        client: { invoke: bulkInvoke },
      },
      undefined,
      ['MGR_APPROVER'],
    )
    bulkSession.runBulkAction(
      {
        label: 'Approve Selected',
        binding: 'approvePo',
        approvalPolicyId: 'poApproval',
        inputs: {
          orderNumber: { $item: 'id' },
          requesterUserId: { $item: 'requesterUserId' },
        },
      },
      [
        { id: 'PO-1', amount: 500, requesterUserId: 'BUYER1' },
        { id: 'PO-2', amount: 500, requesterUserId: 'MGR1' },
      ],
    )
    await vi.waitFor(() => {
      expect(bulkSession.snapshot.bulkSummary).toBeDefined()
    })
    const summary = bulkSession.snapshot.bulkSummary
    expect(summary?.succeeded).toBe(1)
    expect(summary?.failed).toBe(1)
    expect(summary?.outcomes[1]?.message).toMatch(/self-approval/i)
    expect(bulkInvoke).toHaveBeenCalledTimes(1)
  })

  it('Sprint 6 SOL-16: jde-jas clonePayload isolates ArrayBuffer, DataView, Float64Array, URL, and class instances from in-place AISProxy mutation', async () => {
    class CustomPayload {
      label: string
      constructor(label: string) {
        this.label = label
      }
    }
    const buf = new ArrayBuffer(8)
    new Uint8Array(buf)[0] = 42
    const view = new DataView(new ArrayBuffer(8))
    view.setInt32(0, 123456)
    const floats = new Float64Array([1.5, 2.5])
    const link = new URL('https://jde.example.com/path')
    const custom = new CustomPayload('original')

    let seenArg: Record<string, unknown> | undefined
    const host = {
      getUserId: () => 'DEV1',
      AISProxy: {
        callOrchestration: (
          _orch: string,
          input: Record<string, unknown>,
          cb: (res: unknown) => void,
        ) => {
          seenArg = input
          // Mutate EVERY non-plain object in place inside AISProxy
          new Uint8Array(input['buf'] as ArrayBuffer)[0] = 99
          ;(input['view'] as DataView).setInt32(0, 999999)
          ;(input['floats'] as Float64Array)[0] = 999.9
          ;(input['link'] as URL).pathname = '/mutated'
          ;(input['custom'] as { label: string }).label = 'mutated'
          cb({ ok: true })
        },
      },
    }
    const e1 = connectHost(host)
    await e1.client.invoke('ORCH_CLONE_NONPLAIN', {
      buf,
      view,
      floats,
      link,
      custom,
    } as unknown as Record<string, unknown>)

    expect(seenArg).toBeDefined()
    expect(seenArg?.['buf']).not.toBe(buf)
    expect(seenArg?.['view']).not.toBe(view)
    expect(seenArg?.['floats']).not.toBe(floats)
    expect(seenArg?.['link']).not.toBe(link)
    expect(seenArg?.['custom']).not.toBe(custom)
    // Original caller-owned values MUST remain untouched
    expect(new Uint8Array(buf)[0]).toBe(42)
    expect(view.getInt32(0)).toBe(123456)
    expect(floats[0]).toBe(1.5)
    expect(link.pathname).toBe('/path')
    expect(custom.label).toBe('original')
  })

  it('Sprint 7A P0 #2, #3, #4: lints constant approval amounts, invalidates in-flight tickets on entitlement revocation, and blocks branch-scoped runtime writes on unresolved catalog claims', async () => {
    // P0 #2 poka-yoke: constant initialState approval amount on a Stack with user-editable PO input fails publish lint
    const badConstantApprovalSpec: StackSpec = {
      ...makeConfirmedApprovalSpec(),
      initialState: { orderNumber: '45001', fixedAmount: 5_000 },
      cards: [
        {
          id: 'main',
          title: 'Main',
          blocks: [
            {
              kind: 'form',
              id: 'select-po',
              fields: [{ id: 'po', label: 'PO', stateKey: 'orderNumber', kind: 'text' }],
              actions: [],
            },
          ],
        },
      ],
      approvals: {
        poApproval: {
          label: 'Bad PO Approval',
          approveBinding: 'approvePo',
          approveInputs: { orderNumber: '{{state.orderNumber}}' },
          amountExpr: '{{state.fixedAmount}}',
          tiers: [{ id: 't1', label: 'Buyer', maxAmount: 25_000, role: 'BUYER' }],
        },
      },
    }
    const lintFindings = lintStackSpec(badConstantApprovalSpec)
    expect(lintFindings.some((f) => f.code === 'APPROVAL_CONSTANT_AMOUNT')).toBe(true)

    // P0 #3: revoking entitlements mid-flight invalidates admitted work ticket BEFORE dispatch
    const env = {
      ...createMemoryStackRuntimeEnv('https://ais.local/jderest', {
        effectMode: 'live',
        mutationDurability: 'accept-best-effort',
      }),
      targetIdentity: 'https://ais.local/jderest',
    }
    const invoke = vi.fn(async () => ({ jde__status: 'SUCCESS', approvalId: 'APP-1' }))
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920', role: 'DIR_APPROVER' },
      client: { invoke },
    }
    const entitledSpec: StackSpec = {
      ...makeConfirmedApprovalSpec(),
      meta: {
        id: 'p0-3-revoke-inflight',
        title: 'Revoke Inflight Test',
        requiredEntitlements: ['PO_APPROVAL'],
      },
      orchestrations: {
        approvePo: {
          ...makeConfirmedApprovalSpec().orchestrations.approvePo!,
          confirmMessage: undefined,
        },
      },
    }
    const session = new StackSession(() => {}, env)
    session.sync(entitledSpec, e1, undefined, ['DIR_APPROVER'])
    session.setOperatingContext({ entitlements: ['PO_APPROVAL'] })
    // Hold the admission lock briefly so dispatch waits while entitlements are revoked
    const store = createStackMutationJournalStore(env)
    const { acquireDurableScopeAdmissionLock } = await import('./durable-domain.ts')
    const lease = await acquireDurableScopeAdmissionLock(store, env, {
      stackId: entitledSpec.meta.id,
    })
    const pendingRun = session.runActions([
      {
        type: 'callOrchestration',
        binding: 'approvePo',
        inputs: { orderNumber: '45001', amount: 15000 },
      },
    ])
    // Revoke entitlement while work is waiting on the admission lock
    session.setOperatingContext({ entitlements: [] })
    lease.release()
    await pendingRun
    expect(invoke).not.toHaveBeenCalled()

    // P0 #4 reverse direction: an unresolved branchless (*NONE) catalog claim blocks a branch-scoped ('00030') runtime write
    const catStore = createStackMutationJournalStore(env)
    const catScope = effectScopeKey(
      'mutation-checkpoint',
      { stackId: entitledSpec.meta.id },
      'catalog',
      'JDV920',
      'https://ais.local/jderest',
    )
    await runDurableEffect({
      store: catStore,
      scopeKey: catScope,
      attemptId: 'cat-unresolved-1',
      payload: { intent: compileOrchestrationWriteIntent('E1STACKS_ORCH_PUBLISH', {}) },
      allowBestEffortMutations: true,
      terminal: 'retain',
      clock: env.now,
      dispatch: async () => ({ outcome: 'uncertain', message: 'Catalog publish uncertain' }),
    })
    session.setOperatingContext({ branchPlant: '00030', entitlements: ['PO_APPROVAL'] })
    await session.runActions([
      {
        type: 'callOrchestration',
        binding: 'approvePo',
        inputs: { orderNumber: '45001', amount: 15000 },
      },
    ])
    expect(invoke).not.toHaveBeenCalled()
    expect(session.snapshot.notice?.guidance).toMatch(/unresolved uncertain claim/i)
  })
})
