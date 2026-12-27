import { describe, expect, it, vi } from 'vite-plus/test'

import {
  computePortalInputsDigest,
  createPortalGatewayHandler,
  createSqlitePortalNonceStore,
  signApprovalCallbackToken,
  signPortalInviteToken,
} from './portal-gateway.ts'

const SECRET = 'gc10-test-portal-signing-secret-0123456789abcdef'

describe('GC-10.2 / GC-10.3: Portal Gateway v2 caveats, PY/PD write gate & SOX SoD', () => {
  it('enforces v2 origin, environment, aud, inputsDigest, and PY/PD write policy on invite tokens', async () => {
    const nonceStore = createSqlitePortalNonceStore({ path: ':memory:' })
    const dispatchSpy = vi.fn(async () => ({ status: 200, body: { ok: true } }))
    const handler = createPortalGatewayHandler({
      signingSecret: SECRET,
      nonceStore,
      allowedInviteOrchestrations: ['ORCH_STAGE_VENDOR'],
      expectedOrigin: 'https://portal.example.com',
      expectedEnvironment: 'JDV920',
      expectedAudience: 'vendor-portal',
      adapter: { dispatchOrchestration: dispatchSpy },
    })

    const boundInputs = { VendorId: '4242', Quote: '1250' }
    const token = signPortalInviteToken(
      {
        specId: 'vendor-quote',
        allowedOrchestration: 'ORCH_STAGE_VENDOR',
        recipientRef: 'vendor@acme.com',
        origin: 'https://portal.example.com',
        environment: 'JDV920',
        aud: 'vendor-portal',
        inputsDigest: computePortalInputsDigest(boundInputs),
      },
      SECRET,
    )

    // Tampered inputs rejected before consuming nonce or calling adapter.
    const drifted = await handler.handle({
      method: 'POST',
      url: '/api/portal/invite/submit',
      headers: {},
      body: JSON.stringify({ token, inputs: { VendorId: '4242', Quote: '999999' } }),
    })
    expect(drifted.status).toBe(403)
    expect(dispatchSpy).not.toHaveBeenCalled()

    // Exact matching inputs succeed once.
    const ok = await handler.handle({
      method: 'POST',
      url: '/api/portal/invite/submit',
      headers: {},
      body: JSON.stringify({ token, inputs: boundInputs }),
    })
    expect(ok.status).toBe(200)
    expect(dispatchSpy).toHaveBeenCalledTimes(1)

    // Non-DV environment (JPD920) is blocked by default when allowNonDevEnvironments is not set.
    const pdToken = signPortalInviteToken(
      {
        specId: 'vendor-quote',
        allowedOrchestration: 'ORCH_STAGE_VENDOR',
        recipientRef: 'vendor@acme.com',
        origin: 'https://portal.example.com',
        environment: 'JPD920',
        aud: 'vendor-portal',
      },
      SECRET,
    )
    const pdBlocked = await handler.handle({
      method: 'POST',
      url: '/api/portal/invite/submit',
      headers: {},
      body: JSON.stringify({ token: pdToken, inputs: boundInputs }),
    })
    expect(pdBlocked.status).toBe(403)
    expect(dispatchSpy).toHaveBeenCalledTimes(1)
    await nonceStore.close()
  })

  it('enforces SOX separation of duties (requesterId !== actorId) on approval callbacks', async () => {
    const nonceStore = createSqlitePortalNonceStore({ path: ':memory:' })
    const dispatchSpy = vi.fn(async () => ({ status: 200, body: { approved: true } }))
    const handler = createPortalGatewayHandler({
      signingSecret: SECRET,
      nonceStore,
      allowedApprovalOrchestrations: ['ORCH_APPROVE_VOUCHER'],
      expectedOrigin: 'https://portal.example.com',
      expectedEnvironment: 'JDV920',
      adapter: { dispatchOrchestration: dispatchSpy },
    })

    const selfToken = signApprovalCallbackToken(
      {
        approvalId: 'APR-1',
        decision: 'APPROVE',
        actorId: 'JDOE',
        requesterId: 'jdoe',
        orchestration: 'ORCH_APPROVE_VOUCHER',
        inputs: { VoucherId: 'V-100' },
        origin: 'https://portal.example.com',
        environment: 'JDV920',
      },
      SECRET,
    )
    const blocked = await handler.handle({
      method: 'POST',
      url: '/api/portal/approvals/callback',
      headers: {},
      body: JSON.stringify({ token: selfToken }),
    })
    expect(blocked.status).toBe(403)
    expect(blocked.body).toContain('separation of duties')
    expect(dispatchSpy).not.toHaveBeenCalled()

    const distinctToken = signApprovalCallbackToken(
      {
        approvalId: 'APR-2',
        decision: 'APPROVE',
        actorId: 'MGR_2',
        requesterId: 'JDOE',
        orchestration: 'ORCH_APPROVE_VOUCHER',
        inputs: { VoucherId: 'V-100' },
        origin: 'https://portal.example.com',
        environment: 'JDV920',
      },
      SECRET,
    )
    const allowed = await handler.handle({
      method: 'POST',
      url: '/api/portal/approvals/callback',
      headers: {},
      body: JSON.stringify({ token: distinctToken }),
    })
    expect(allowed.status).toBe(200)
    expect(dispatchSpy).toHaveBeenCalledTimes(1)
    await nonceStore.close()
  })
})
