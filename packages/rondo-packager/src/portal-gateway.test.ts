import { describe, expect, it } from 'vite-plus/test'

import {
  buildTeamsApprovalCard,
  createPortalGatewayHandler,
  signApprovalCallbackToken,
  signPortalInviteToken,
  type PortalAuditRecord,
} from './portal-gateway.ts'

describe('Mountable Rondo Portal Gateway (Kiosk, External Invite & Teams Approval Callbacks)', () => {
  it('enforces kiosk station key, operator badge audit, per-Stack allowlist, invite single-use expiry, and signed Teams callbacks', async () => {
    const audits: PortalAuditRecord[] = []
    const dispatched: {
      readonly orchestration: string
      readonly inputs: Record<string, unknown>
    }[] = []
    let clockMs = 1_700_000_000_000

    const gateway = createPortalGatewayHandler({
      signingSecret: 'SUPER_SECRET_HMAC_KEY_NEVER_LOG',
      kioskStationKey: 'STATION_KEY_DOCK_4',
      allowedKioskOrchestrations: ['ORCH_SUBMIT_CYCLE_COUNT'],
      allowedInviteOrchestrations: ['ORCH_STAGE_SUPPLIER_ONBOARD'],
      allowedApprovalOrchestrations: ['ORCH_AP_VOUCHER_DECISION'],
      now: () => clockMs,
      onAudit: (rec) => audits.push(rec),
      adapter: {
        async dispatchOrchestration(orchestration, inputs) {
          dispatched.push({ orchestration, inputs: { ...inputs } })
          return { status: 200, body: { jde__status: 'SUCCESS', orchestration } }
        },
      },
    })

    // 1. Scoped Kiosk — blocks bad key (401), missing badge (400), and unlisted orchestration (403)
    expect(
      (
        await gateway.handle({
          method: 'POST',
          url: '/api/portal/kiosk/invoke',
          headers: { 'x-e1-kiosk-key': 'WRONG', 'x-e1-operator-badge': 'BADGE-42' },
          body: JSON.stringify({ orchestration: 'ORCH_SUBMIT_CYCLE_COUNT' }),
        })
      ).status,
    ).toBe(401)

    expect(
      (
        await gateway.handle({
          method: 'POST',
          url: '/api/portal/kiosk/invoke',
          headers: { 'x-e1-kiosk-key': 'STATION_KEY_DOCK_4' },
          body: JSON.stringify({ orchestration: 'ORCH_SUBMIT_CYCLE_COUNT' }),
        })
      ).status,
    ).toBe(400)

    expect(
      (
        await gateway.handle({
          method: 'POST',
          url: '/api/portal/kiosk/invoke',
          headers: { 'x-e1-kiosk-key': 'STATION_KEY_DOCK_4', 'x-e1-operator-badge': 'BADGE-42' },
          body: JSON.stringify({ orchestration: 'ORCH_DELETE_EVERYTHING' }),
        })
      ).status,
    ).toBe(403)

    const kioskOk = await gateway.handle({
      method: 'POST',
      url: '/api/portal/kiosk/invoke',
      headers: { 'x-e1-kiosk-key': 'STATION_KEY_DOCK_4', 'x-e1-operator-badge': 'BADGE-42' },
      body: JSON.stringify({
        orchestration: 'ORCH_SUBMIT_CYCLE_COUNT',
        inputs: { Item: '210-STL-045', Count: '0', secretNote: 'DO_NOT_LOG_BODY' },
      }),
    })
    expect(kioskOk.status).toBe(200)
    expect(dispatched[0]?.inputs['jde__operatorBadge']).toBe('BADGE-42')

    // 2. External Invite — valid once (200), replay rejected (409), expired rejected (401)
    const inviteToken = signPortalInviteToken(
      {
        specId: 'ba-customer-onboarding',
        allowedOrchestration: 'ORCH_STAGE_SUPPLIER_ONBOARD',
        recipientRef: 'vendor@steel.example.com',
        ttlMs: 60_000,
        nowMs: clockMs,
      },
      'SUPER_SECRET_HMAC_KEY_NEVER_LOG',
    )

    // Forged / tampered HMAC signature returns 401
    const [encodedClaims] = inviteToken.split('.')
    const forgedToken = `${encodedClaims}.FORGED_SIGNATURE_VALUE_INVALID`
    expect(
      (
        await gateway.handle({
          method: 'POST',
          url: '/api/portal/invite/submit',
          headers: {},
          body: JSON.stringify({ token: forgedToken, inputs: { TaxId: '36-4120981' } }),
        })
      ).status,
    ).toBe(401)

    const inviteOk = await gateway.handle({
      method: 'POST',
      url: '/api/portal/invite/submit',
      headers: {},
      body: JSON.stringify({ token: inviteToken, inputs: { TaxId: '36-4120981' } }),
    })
    expect(inviteOk.status).toBe(200)
    expect(dispatched[1]?.inputs['jde__inviteRecipient']).toBe('vendor@steel.example.com')

    // Replay of the exact same single-use invite token returns 409
    const inviteReplay = await gateway.handle({
      method: 'POST',
      url: '/api/portal/invite/submit',
      headers: {},
      body: JSON.stringify({ token: inviteToken, inputs: { TaxId: '36-4120981' } }),
    })
    expect(inviteReplay.status).toBe(409)

    // Expired token returns 401
    const expiredToken = signPortalInviteToken(
      {
        specId: 'ba-customer-onboarding',
        allowedOrchestration: 'ORCH_STAGE_SUPPLIER_ONBOARD',
        recipientRef: 'late@steel.example.com',
        ttlMs: 1_000,
        nowMs: clockMs,
      },
      'SUPER_SECRET_HMAC_KEY_NEVER_LOG',
    )
    clockMs += 5_000
    expect(
      (
        await gateway.handle({
          method: 'POST',
          url: '/api/portal/invite/submit',
          headers: {},
          body: JSON.stringify({ token: expiredToken }),
        })
      ).status,
    ).toBe(401)

    // 3. Teams Adaptive Card + Signed Approval Callback
    const approveTok = signApprovalCallbackToken(
      {
        approvalId: 'APR-550112',
        decision: 'APPROVE',
        actorId: 'VP_FIN_JSMITH',
        orchestration: 'ORCH_AP_VOUCHER_DECISION',
        inputs: { VoucherNumber: '550112' },
        nowMs: clockMs,
      },
      'SUPER_SECRET_HMAC_KEY_NEVER_LOG',
    )
    const rejectTok = signApprovalCallbackToken(
      {
        approvalId: 'APR-550112',
        decision: 'REJECT',
        actorId: 'VP_FIN_JSMITH',
        orchestration: 'ORCH_AP_VOUCHER_DECISION',
        inputs: { VoucherNumber: '550112' },
        nowMs: clockMs,
      },
      'SUPER_SECRET_HMAC_KEY_NEVER_LOG',
    )
    const card = buildTeamsApprovalCard({
      title: 'AP Voucher Exception #550112',
      summary: 'Price variance of $6,420.50 exceeds analyst tolerance.',
      facts: [{ title: 'Supplier', value: 'Midwest Bearings' }],
      callbackUrl: 'https://portal.example.com/api/portal/approvals/callback',
      approveToken: approveTok,
      rejectToken: rejectTok,
    })
    expect(card['type']).toBe('AdaptiveCard')
    expect(card['version']).toBe('1.5')

    const cbOk = await gateway.handle({
      method: 'POST',
      url: '/api/portal/approvals/callback',
      headers: {},
      body: JSON.stringify({ token: approveTok }),
    })
    expect(cbOk.status).toBe(200)
    expect(dispatched[2]?.inputs['Decision']).toBe('APPROVE')
    expect(dispatched[2]?.inputs['ApproverId']).toBe('VP_FIN_JSMITH')

    // Replay blocked (409)
    expect(
      (
        await gateway.handle({
          method: 'POST',
          url: '/api/portal/approvals/callback',
          headers: {},
          body: JSON.stringify({ token: approveTok }),
        })
      ).status,
    ).toBe(409)

    // Body-free audit log never leaks signing secrets, station keys, tokens, or wire bodies
    const serializedAudits = JSON.stringify(audits)
    expect(serializedAudits).not.toContain('SUPER_SECRET_HMAC_KEY_NEVER_LOG')
    expect(serializedAudits).not.toContain('STATION_KEY_DOCK_4')
    expect(serializedAudits).not.toContain('DO_NOT_LOG_BODY')
    expect(serializedAudits).not.toContain(approveTok)
  })
})
