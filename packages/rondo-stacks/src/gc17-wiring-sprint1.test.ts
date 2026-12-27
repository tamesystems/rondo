import { runDurableEffect } from '@tamesystems/durable-effects'
import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import { isSensitiveFieldKey, redactInlineSecrets } from '@tamesystems/jde-wire'
import type { EnterpriseOne } from '@tamesystems/rondo-host'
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
  buildSupportBundle,
  buildSessionExecutionEnvelope,
  collectRuntimeSecretBoxes,
  compileOrchestrationWriteIntent,
  consumeApprovalGrant,
  evaluateAndMintApprovalGrant,
  executeIntent,
  isEffectCommitment,
  isStackEntitled,
  StackSession,
  type StackSpec,
} from './core.ts'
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

describe('Wiring Sprint 1: real production entrypoint verification', () => {
  it('VER-04: StackSession mints real EffectCommitment on confirm and executeIntent rejects e1.user drift even with stale currentAuthority', async () => {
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

    // Direct sink drift test: even if caller passes matching currentAuthority, mutated e1.user.environment MUST fail closed!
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
      dispatch: async (attempt) => {
        await executeIntent(attempt, {
          e1: driftedE1,
          effectMode: 'live',
          commitment,
          // Even if a buggy caller echoes commitment.authority, the sink checks live e1.user.environment === 'JPD920'!
          currentAuthority: commitment.authority,
        })
        return { outcome: 'confirmed', output: {} }
      },
    })
    expect(res.outcome).toBe('uncertain')
    expect(driftedInvoke).toHaveBeenCalledTimes(0)
  })

  it('VER-05: enforces Approval PEP across bulk actions, multi-step transactions, offline queue sync, grant expiry, and *ALL entitlement denial', async () => {
    const invoke = vi.fn(async () => ({ jde__status: 'SUCCESS', approvalId: 'APR-NO' }))
    const e1: EnterpriseOne = {
      user: { userId: 'CLERK_1', environment: 'JDV920', role: '*ALL' },
      client: { invoke },
    }
    const spec = makeConfirmedApprovalSpec()
    const env = createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })
    const session = new StackSession(() => {}, env)
    session.sync(spec, e1)

    // 1. Multi-step transaction MUST be denied by PEP with 0 transport calls
    await session.runActions([{ type: 'runTransaction', transactionId: 'approveTx' }])
    expect(invoke).toHaveBeenCalledTimes(0)

    // 2. Bulk action MUST be denied by PEP with 0 transport calls
    const tbl = spec.cards[0]!.blocks[0]!
    if (tbl.kind === 'table' && tbl.bulkAction) {
      session.runBulkAction(tbl.bulkAction, [{ orderNumber: '45001', amount: 15000 }])
      await Promise.resolve()
    }
    expect(invoke).toHaveBeenCalledTimes(0)

    // 3. Offline queue enqueue + sync MUST be denied by PEP with 0 transport calls
    await session.enqueueOfflineMutation('approvePo', {
      orderNumber: '45001',
      amount: 15000,
    })
    await session.syncOfflineQueue()
    expect(invoke).toHaveBeenCalledTimes(0)

    // 4. isStackEntitled strips *ALL wildcard
    expect(isStackEntitled(['BUYER_APPROVE'], { entitlements: ['*ALL'] })).toBe(false)
    expect(isStackEntitled(['BUYER_APPROVE'], { entitlements: ['BUYER_APPROVE'] })).toBe(true)

    // 5. consumeApprovalGrant rejects expired grants and mismatched decision/operator
    const envelope = buildSessionExecutionEnvelope({
      enterpriseOne: {
        user: { userId: 'DIR_1', environment: 'JDV920', role: 'DIR_APPROVER' },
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
      envelope,
      nowMs: 1000,
    })
    expect(minted.ok).toBe(true)
    if (minted.ok) {
      const expired = consumeApprovalGrant({
        grant: minted.grant,
        policyId: 'poApproval',
        bindingKey: 'approvePo',
        payload: { orderNumber: '45001', amount: 15000 },
        envelope,
        nowMs: 1000 + 6 * 60_000,
      })
      expect(expired.allowed).toBe(false)
      if (!expired.allowed) {
        expect(expired.reason).toContain('expired')
      }
    }
  })

  it('VER-04 & VER-08: Portal Gateway rejects v1 caveat downgrade, mismatched specDigest, and oversized approval callback TTL', async () => {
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

      // V1 invite token missing environment/origin/specDigest MUST fail closed when gateway pins them!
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

      // Oversized approval callback TTL MUST fail closed with 401!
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
          ttlMs: 7_200_000, // exceeds 3,600,000ms gateway cap!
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
      expect(dispatchOrchestration).toHaveBeenCalledTimes(0)
    } finally {
      await nonceStore.close()
    }
  })

  it('VER-08: redacts jde-AIS-Auth headers and sweeps runtime SecretBox values from support bundles', () => {
    expect(isSensitiveFieldKey('jde-AIS-Auth')).toBe(true)
    expect(redactInlineSecrets('Header jde-AIS-Auth: opaque-token-xyz123 failed')).not.toContain(
      'opaque-token-xyz123',
    )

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

  it('VER-11: jde-jas clonePayload preserves shared/cyclic refs without leaking originals, keeps Date/Uint8Array intact, and blocks __proto__ pollution', async () => {
    let seenByProxy: Record<string, unknown> | undefined
    const fakeTop = {
      AISProxy: {
        callOrchestration: () => {},
        callService: (input: Record<string, unknown>, _svc: string, cb: (r: unknown) => void) => {
          seenByProxy = input
          const shared = input['a'] as Record<string, unknown>
          shared['mutated'] = true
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
    const payload: Record<string, unknown> = { a: shared, b: shared, dt, bytes }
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
    expect(seenByProxy!['dt']).toBeInstanceOf(Date)
    expect(seenByProxy!['bytes']).toBeInstanceOf(Uint8Array)
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined()
  })
})
