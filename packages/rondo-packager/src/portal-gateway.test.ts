import { describe, expect, it } from 'vite-plus/test'

import {
  buildTeamsApprovalCard,
  createPortalGatewayHandler,
  signApprovalCallbackToken,
  signPortalInviteToken,
  type PortalAuditRecord,
  type PortalNonceStore,
} from './portal-gateway.ts'

function createMapNonceStore(): PortalNonceStore & { readonly entries: Map<string, number> } {
  const entries = new Map<string, number>()
  return {
    entries,
    consume(nonce, expiresAtMs, nowMs) {
      for (const [key, expires] of entries) {
        if (expires <= nowMs) {
          entries.delete(key)
        }
      }
      const existing = entries.get(nonce)
      if (existing !== undefined && existing > nowMs) {
        return false
      }
      entries.set(nonce, expiresAtMs)
      return true
    },
    size: () => entries.size,
  }
}

const TEST_SECRET = 'SUPER_SECRET_HMAC_KEY_NEVER_LOG'

function tamperSignature(token: string): string {
  const [encoded, signature] = token.split('.')
  if (encoded === undefined || signature === undefined || signature === '') {
    throw new Error(`Cannot tamper a malformed token: ${token}`)
  }
  const replacement = signature.endsWith('A') ? 'B' : 'A'
  return `${encoded}.${signature.slice(0, -1)}${replacement}`
}

function findInviteTokenEndingIn(replacement: string): string {
  for (let seed = 0; seed < 10_000; seed += 1) {
    const token = signPortalInviteToken(
      {
        specId: 'spec-tamper',
        allowedOrchestration: 'ORCH_STAGE_SUPPLIER_ONBOARD',
        recipientRef: 'vendor@example.com',
        ttlMs: 60_000,
        nowMs: 1_700_000_000_000,
        nonce: `tamper-seed-${seed}`,
      },
      TEST_SECRET,
    )
    if (token.endsWith(replacement)) {
      return token
    }
  }
  throw new Error(`No invite token signature ended in "${replacement}" after 10000 seeds.`)
}

function createGatewayOptions(
  overrides: Partial<Parameters<typeof createPortalGatewayHandler>[0]> = {},
): Parameters<typeof createPortalGatewayHandler>[0] {
  const dispatched: {
    readonly orchestration: string
    readonly inputs: Record<string, unknown>
  }[] = []
  return {
    signingSecret: TEST_SECRET,
    allowedInviteOrchestrations: ['ORCH_STAGE_SUPPLIER_ONBOARD'],
    allowedApprovalOrchestrations: ['ORCH_AP_VOUCHER_DECISION'],
    nonceStore: createMapNonceStore(),
    adapter: {
      async dispatchOrchestration(orchestration, inputs) {
        dispatched.push({ orchestration, inputs: { ...inputs } })
        return { status: 200, body: { jde__status: 'SUCCESS', orchestration } }
      },
    },
    ...overrides,
  }
}

describe('Mountable Rondo Portal Gateway (Kiosk, External Invite & Teams Approval Callbacks)', () => {
  it('enforces kiosk station key, operator badge audit, per-Stack allowlist, invite single-use expiry, and signed Teams callbacks', async () => {
    const audits: PortalAuditRecord[] = []
    const dispatched: {
      readonly orchestration: string
      readonly inputs: Record<string, unknown>
    }[] = []
    let clockMs = 1_700_000_000_000

    const gateway = createPortalGatewayHandler({
      signingSecret: TEST_SECRET,
      kioskStationKey: 'STATION_KEY_DOCK_4',
      allowedKioskOrchestrations: ['ORCH_SUBMIT_CYCLE_COUNT'],
      allowedInviteOrchestrations: ['ORCH_STAGE_SUPPLIER_ONBOARD'],
      allowedApprovalOrchestrations: ['ORCH_AP_VOUCHER_DECISION'],
      nonceStore: createMapNonceStore(),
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
    expect(serializedAudits).not.toContain(TEST_SECRET)
    expect(serializedAudits).not.toContain('STATION_KEY_DOCK_4')
    expect(serializedAudits).not.toContain('DO_NOT_LOG_BODY')
    expect(serializedAudits).not.toContain(approveTok)
  })

  it('refuses replayed invite and approval nonces with 409', async () => {
    const clockMs = 1_700_000_000_000
    const gateway = createPortalGatewayHandler(createGatewayOptions({ now: () => clockMs }))
    const inviteToken = signPortalInviteToken(
      {
        specId: 'spec-1',
        allowedOrchestration: 'ORCH_STAGE_SUPPLIER_ONBOARD',
        recipientRef: 'vendor@example.com',
        ttlMs: 60_000,
        nowMs: clockMs,
      },
      TEST_SECRET,
    )
    const inviteRequest = {
      method: 'POST',
      url: '/api/portal/invite/submit',
      headers: {},
      body: JSON.stringify({ token: inviteToken }),
    }
    expect((await gateway.handle(inviteRequest)).status).toBe(200)
    expect((await gateway.handle(inviteRequest)).status).toBe(409)

    const approvalToken = signApprovalCallbackToken(
      {
        approvalId: 'APR-1',
        decision: 'APPROVE',
        actorId: 'ACTOR-1',
        orchestration: 'ORCH_AP_VOUCHER_DECISION',
        inputs: { VoucherNumber: '1' },
        ttlMs: 60_000,
        nowMs: clockMs,
      },
      TEST_SECRET,
    )
    const approvalRequest = {
      method: 'POST',
      url: '/api/portal/approvals/callback',
      headers: {},
      body: JSON.stringify({ token: approvalToken }),
    }
    expect((await gateway.handle(approvalRequest)).status).toBe(200)
    expect((await gateway.handle(approvalRequest)).status).toBe(409)
  })

  it('refuses expired tokens and tampered HMAC signatures with 401', async () => {
    let clockMs = 1_700_000_000_000
    const gateway = createPortalGatewayHandler(createGatewayOptions({ now: () => clockMs }))
    const token = signPortalInviteToken(
      {
        specId: 'spec-1',
        allowedOrchestration: 'ORCH_STAGE_SUPPLIER_ONBOARD',
        recipientRef: 'vendor@example.com',
        ttlMs: 1_000,
        nowMs: clockMs,
      },
      TEST_SECRET,
    )
    const tampered = tamperSignature(token)
    expect(
      (
        await gateway.handle({
          method: 'POST',
          url: '/api/portal/invite/submit',
          headers: {},
          body: JSON.stringify({ token: tampered }),
        })
      ).status,
    ).toBe(401)
    expect(
      (
        await gateway.handle({
          method: 'POST',
          url: '/api/portal/invite/submit',
          headers: {},
          body: JSON.stringify({ token }),
        })
      ).status,
    ).toBe(200)
    clockMs += 1_001
    const expiredToken = signPortalInviteToken(
      {
        specId: 'spec-2',
        allowedOrchestration: 'ORCH_STAGE_SUPPLIER_ONBOARD',
        recipientRef: 'late@example.com',
        ttlMs: 1_000,
        nowMs: clockMs - 2_000,
      },
      TEST_SECRET,
    )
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
  })

  it('tampers the signature to a different value and refuses it with 401 for every token', async () => {
    const clockMs = 1_700_000_000_000
    const gateway = createPortalGatewayHandler(createGatewayOptions({ now: () => clockMs }))
    const tokens = Array.from({ length: 16 }, (_, seed) =>
      signPortalInviteToken(
        {
          specId: 'spec-tamper',
          allowedOrchestration: 'ORCH_STAGE_SUPPLIER_ONBOARD',
          recipientRef: 'vendor@example.com',
          ttlMs: 60_000,
          nowMs: clockMs,
          nonce: `tamper-seed-${seed}`,
        },
        TEST_SECRET,
      ),
    )
    tokens.push(findInviteTokenEndingIn('A'))
    for (const token of tokens) {
      const tampered = tamperSignature(token)
      expect(tampered).not.toBe(token)
      const response = await gateway.handle({
        method: 'POST',
        url: '/api/portal/invite/submit',
        headers: {},
        body: JSON.stringify({ token: tampered }),
      })
      expect(response.status).toBe(401)
    }
  })

  it('refuses replay after a simulated restart using a new gateway over the same store', async () => {
    const clockMs = 1_700_000_000_000
    const sharedStore = createMapNonceStore()
    const token = signApprovalCallbackToken(
      {
        approvalId: 'APR-RESTART',
        decision: 'APPROVE',
        actorId: 'ACTOR-1',
        orchestration: 'ORCH_AP_VOUCHER_DECISION',
        inputs: { VoucherNumber: '7' },
        ttlMs: 60_000,
        nowMs: clockMs,
      },
      TEST_SECRET,
    )
    const request = {
      method: 'POST',
      url: '/api/portal/approvals/callback',
      headers: {},
      body: JSON.stringify({ token }),
    }
    const firstProcess = createPortalGatewayHandler(
      createGatewayOptions({ now: () => clockMs, nonceStore: sharedStore }),
    )
    expect((await firstProcess.handle(request)).status).toBe(200)

    const restartedProcess = createPortalGatewayHandler(
      createGatewayOptions({ now: () => clockMs, nonceStore: sharedStore }),
    )
    expect((await restartedProcess.handle(request)).status).toBe(409)
  })

  it('accepts expiry within the configured clock skew bound and refuses beyond it', async () => {
    let clockMs = 1_700_000_000_000
    const gateway = createPortalGatewayHandler(
      createGatewayOptions({ now: () => clockMs, clockSkewMs: 5_000 }),
    )
    const withinSkew = signPortalInviteToken(
      {
        specId: 'spec-skew-1',
        allowedOrchestration: 'ORCH_STAGE_SUPPLIER_ONBOARD',
        recipientRef: 'skew1@example.com',
        ttlMs: 1_000,
        nowMs: 1_700_000_000_000,
      },
      TEST_SECRET,
    )
    clockMs = 1_700_000_005_500
    expect(
      (
        await gateway.handle({
          method: 'POST',
          url: '/api/portal/invite/submit',
          headers: {},
          body: JSON.stringify({ token: withinSkew }),
        })
      ).status,
    ).toBe(200)

    const beyondSkew = signPortalInviteToken(
      {
        specId: 'spec-skew-2',
        allowedOrchestration: 'ORCH_STAGE_SUPPLIER_ONBOARD',
        recipientRef: 'skew2@example.com',
        ttlMs: 1_000,
        nowMs: 1_700_000_000_000,
      },
      TEST_SECRET,
    )
    clockMs = 1_700_000_006_001
    expect(
      (
        await gateway.handle({
          method: 'POST',
          url: '/api/portal/invite/submit',
          headers: {},
          body: JSON.stringify({ token: beyondSkew }),
        })
      ).status,
    ).toBe(401)

    const futureIssued = signPortalInviteToken(
      {
        specId: 'spec-skew-3',
        allowedOrchestration: 'ORCH_STAGE_SUPPLIER_ONBOARD',
        recipientRef: 'skew3@example.com',
        ttlMs: 1_000,
        nowMs: 1_700_000_030_000,
      },
      TEST_SECRET,
    )
    expect(
      (
        await gateway.handle({
          method: 'POST',
          url: '/api/portal/invite/submit',
          headers: {},
          body: JSON.stringify({ token: futureIssued }),
        })
      ).status,
    ).toBe(401)
    expect(() => createPortalGatewayHandler(createGatewayOptions({ clockSkewMs: -1 }))).toThrow()
    expect(() =>
      createPortalGatewayHandler(createGatewayOptions({ clockSkewMs: 300_001 })),
    ).toThrow()
  })

  it('accepts exactly one of two concurrent duplicate submissions', async () => {
    const clockMs = 1_700_000_000_000
    const dispatched: string[] = []
    const gateway = createPortalGatewayHandler(
      createGatewayOptions({
        now: () => clockMs,
        adapter: {
          async dispatchOrchestration(orchestration) {
            dispatched.push(orchestration)
            return { status: 200, body: { ok: true } }
          },
        },
      }),
    )
    const token = signApprovalCallbackToken(
      {
        approvalId: 'APR-CONCURRENT',
        decision: 'APPROVE',
        actorId: 'ACTOR-1',
        orchestration: 'ORCH_AP_VOUCHER_DECISION',
        inputs: { VoucherNumber: '9' },
        ttlMs: 60_000,
        nowMs: clockMs,
      },
      TEST_SECRET,
    )
    const request = {
      method: 'POST',
      url: '/api/portal/approvals/callback',
      headers: {},
      body: JSON.stringify({ token }),
    }
    const responses = await Promise.all([
      gateway.handle(request),
      gateway.handle(request),
      gateway.handle(request),
      gateway.handle(request),
    ])
    expect(responses.map((response) => response.status).sort((a, b) => a - b)).toEqual([
      200, 409, 409, 409,
    ])
    expect(dispatched).toHaveLength(1)
  })
})
