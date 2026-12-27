import { readZipEntries } from '@tamesystems/jde-classic-page'
import { buildStackTrustManifest } from '@tamesystems/rondo-host'
import { describe, expect, it, vi } from 'vite-plus/test'

import { bakeStackClassicPageZip, computeSubresourceIntegrity } from './browser-zip.ts'
import {
  createPortalGatewayHandler,
  createSqlitePortalNonceStore,
  signPortalInviteToken,
  type GatewayWorkflowAdapter,
} from './portal-gateway.ts'

const STRONG_SECRET = 'gc11-strong-portal-hmac-secret-0123456789abcdef'

describe('GC-11.2 & GC-11.3: Mode B SRI integrity and Portal Gateway hardening', () => {
  it('GC-11.2: stamps W3C SHA-384 Subresource Integrity hashes onto baked Mode B Classic Page scripts', async () => {
    const entryBytes = new TextEncoder().encode('console.log("rondo player entry");')
    const baked = await bakeStackClassicPageZip({
      spec: { version: 1, meta: { id: 'sri-stack', title: 'SRI Stack' } },
      title: 'SRI Stack',
      version: '2.0.0',
      entryScriptPath: 'assets/index.js',
      extraAssets: [{ path: 'assets/index.js', data: entryBytes }],
    })
    const expectedEntrySri = await computeSubresourceIntegrity(entryBytes)
    expect(baked.stackIntegrity).toMatch(/^sha384-[A-Za-z0-9+/=]+$/)
    expect(baked.entryScriptIntegrity).toBe(expectedEntrySri)
    expect(baked.files).toContain('home.html')
    expect(baked.files).toContain('stack.js')

    // Sprint 6 SOL-16: trust-manifest.js also receives a W3C sha384 SRI attribute in home.html
    const builtTrust = buildStackTrustManifest({
      allowedEnvironments: ['JPD920'],
      publicKeys: { 'prod-k1': 'a'.repeat(64) },
    })
    expect(builtTrust.ok).toBe(true)
    if (!builtTrust.ok) {
      throw new Error(builtTrust.error)
    }
    const trustedBaked = await bakeStackClassicPageZip({
      spec: { version: 1, meta: { id: 'sri-stack', title: 'SRI Stack' } },
      title: 'SRI Stack',
      version: '2.0.1',
      entryScriptPath: 'assets/index.js',
      extraAssets: [{ path: 'assets/index.js', data: entryBytes }],
      trustManifest: builtTrust.manifest,
    })
    expect(trustedBaked.trustManifestIntegrity).toMatch(/^sha384-[A-Za-z0-9+/=]+$/)
    const zipEntries = readZipEntries(trustedBaked.bytes)
    const homeEntry = zipEntries.find((entry) => entry.path === 'home.html')
    const homeHtml = new TextDecoder().decode(homeEntry?.data ?? new Uint8Array())
    expect(homeHtml).toContain(
      `<script src="./trust-manifest.js" integrity="${trustedBaked.trustManifestIntegrity}"></script>`,
    )
    expect(homeHtml).toContain(
      `<script src="./stack.js" integrity="${trustedBaked.stackIntegrity}"></script>`,
    )
    expect(homeHtml).toContain(
      `<script type="module" src="./assets/index.js" integrity="${trustedBaked.entryScriptIntegrity}"></script>`,
    )
  })

  it('GC-11.3: rejects weak signing secrets, oversized bodies, unexpected input keys, excessive TTL, and kiosk nonce replays with security headers', async () => {
    const nonceStore = createSqlitePortalNonceStore({ path: ':memory:' })
    const dispatch = vi.fn(async () => ({ status: 200, body: { ok: true } }))
    const adapter: GatewayWorkflowAdapter = { dispatchOrchestration: dispatch }

    // Weak / short / low-entropy secrets fail closed at construction and signing time.
    expect(() =>
      createPortalGatewayHandler({
        signingSecret: 'too-short',
        nonceStore,
        adapter,
      }),
    ).toThrow(/at least 32 characters/)
    expect(() =>
      createPortalGatewayHandler({
        signingSecret: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        nonceStore,
        adapter,
      }),
    ).toThrow(/insufficient entropy/)

    const gateway = createPortalGatewayHandler({
      signingSecret: STRONG_SECRET,
      nonceStore,
      kioskStationKey: 'kiosk-key-1234567890',
      allowedKioskOrchestrations: ['ORCH_KIOSK'],
      allowedInviteOrchestrations: ['ORCH_INVITE'],
      allowedInputKeys: {
        ORCH_KIOSK: ['orderNumber'],
        ORCH_INVITE: ['supplierNote'],
      },
      requireKioskNonce: true,
      maxBodyBytes: 512,
      maxTokenTtlMs: 3_600_000,
      now: () => 1_700_000_000_000,
      adapter,
    })

    // Oversized body -> 413 + security headers
    const tooBig = await gateway.handle({
      method: 'POST',
      url: '/api/portal/kiosk/invoke',
      headers: { 'x-e1-kiosk-key': 'kiosk-key-1234567890', 'x-e1-operator-badge': 'B-100' },
      body: JSON.stringify({ orchestration: 'ORCH_KIOSK', inputs: { pad: 'x'.repeat(800) } }),
    })
    expect(tooBig.status).toBe(413)
    expect(tooBig.headers['cache-control']).toBe('no-store')
    expect(tooBig.headers['x-content-type-options']).toBe('nosniff')
    expect(tooBig.headers['referrer-policy']).toBe('no-referrer')

    // Unexpected input key -> 400
    const badKey = await gateway.handle({
      method: 'POST',
      url: '/api/portal/kiosk/invoke',
      headers: {
        'x-e1-kiosk-key': 'kiosk-key-1234567890',
        'x-e1-operator-badge': 'B-100',
        'x-e1-kiosk-nonce': 'kn-1',
      },
      body: JSON.stringify({
        orchestration: 'ORCH_KIOSK',
        inputs: { orderNumber: '100', evilExtra: 'injected' },
      }),
    })
    expect(badKey.status).toBe(400)

    // Missing kiosk nonce when requireKioskNonce: true -> 400
    const noNonce = await gateway.handle({
      method: 'POST',
      url: '/api/portal/kiosk/invoke',
      headers: { 'x-e1-kiosk-key': 'kiosk-key-1234567890', 'x-e1-operator-badge': 'B-100' },
      body: JSON.stringify({ orchestration: 'ORCH_KIOSK', inputs: { orderNumber: '100' } }),
    })
    expect(noNonce.status).toBe(400)

    // Valid kiosk nonce succeeds once, then replays -> 409
    const okKiosk = await gateway.handle({
      method: 'POST',
      url: '/api/portal/kiosk/invoke',
      headers: {
        'x-e1-kiosk-key': 'kiosk-key-1234567890',
        'x-e1-operator-badge': 'B-100',
        'x-e1-kiosk-nonce': 'kn-once',
      },
      body: JSON.stringify({ orchestration: 'ORCH_KIOSK', inputs: { orderNumber: '100' } }),
    })
    expect(okKiosk.status).toBe(200)
    const replayKiosk = await gateway.handle({
      method: 'POST',
      url: '/api/portal/kiosk/invoke',
      headers: {
        'x-e1-kiosk-key': 'kiosk-key-1234567890',
        'x-e1-operator-badge': 'B-100',
        'x-e1-kiosk-nonce': 'kn-once',
      },
      body: JSON.stringify({ orchestration: 'ORCH_KIOSK', inputs: { orderNumber: '100' } }),
    })
    expect(replayKiosk.status).toBe(409)
    expect(dispatch).toHaveBeenCalledTimes(1)

    // Excessive invite token TTL (> maxTokenTtlMs) -> 401
    const overTtlToken = signPortalInviteToken(
      {
        specId: 'vendor-stack',
        allowedOrchestration: 'ORCH_INVITE',
        recipientRef: 'vendor@example.com',
        nowMs: 1_700_000_000_000,
        ttlMs: 48 * 3_600_000,
      },
      STRONG_SECRET,
    )
    const overTtlRes = await gateway.handle({
      method: 'POST',
      url: '/api/portal/invite/submit',
      headers: {},
      body: JSON.stringify({ token: overTtlToken, inputs: { supplierNote: 'ok' } }),
    })
    expect(overTtlRes.status).toBe(401)
    await nonceStore.close()
  })
})
