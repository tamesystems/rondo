import { describe, expect, it } from 'vite-plus/test'

import { createAisRestClient } from './ais-rest-client.ts'
import { verifyOidcIdToken, type OidcJwk } from './oidc-verify.ts'

function base64UrlEncode(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url')
}

describe('GC-11.3: AIS GET token-header hygiene & OIDC signature-before-claims verification', () => {
  it('GC-11.3: sends AIS token in jde-AIS-Auth header on GET requests and never leaks token in the URL query string', async () => {
    const secretToken = 'AIS_SECRET_SESSION_TOKEN_XYZZY_999'
    let seenUrl = ''
    let seenHeaders: Readonly<Record<string, string>> = {}

    const client = createAisRestClient({
      auth: {
        mode: 'token',
        session: {
          endpoint: 'https://ais.example.com',
          version: 1,
          token: secretToken,
          deviceName: 'RONDO-WEB',
          user: { userId: 'OP1', environment: 'JDV920', role: '*ALL' },
        },
      },
      fetch: async (url, init) => {
        seenUrl = url
        seenHeaders = (init?.headers ?? {}) as Record<string, string>
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          headers: new Headers({ 'content-type': 'application/json' }),
          text: async () => JSON.stringify({ ok: true }),
        }
      },
    })

    await client.callAISService?.('/v2/discover', { filter: 'test' }, { method: 'GET' })
    expect(seenUrl).not.toContain(secretToken)
    expect(seenUrl).not.toContain('token=')
    expect(seenHeaders['jde-AIS-Auth']).toBe(secretToken)
  })

  it('GC-11.3: verifies OIDC JWS signature BEFORE evaluating untrusted claims', async () => {
    const keyPair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ])
    const pubJwk = (await crypto.subtle.exportKey('jwk', keyPair.publicKey)) as OidcJwk
    const header = base64UrlEncode(
      new TextEncoder().encode(JSON.stringify({ alg: 'ES256', typ: 'JWT', kid: 'k1' })),
    )
    // Intentionally invalid issuer & expired timestamp — if claims were validated before signature,
    // the error would report issuer/expiry instead of signature failure!
    const payload = base64UrlEncode(
      new TextEncoder().encode(
        JSON.stringify({
          iss: 'https://wrong-issuer.example.com',
          aud: 'wrong-aud',
          sub: 'attacker',
          exp: 1,
        }),
      ),
    )
    const bogusSig = base64UrlEncode(new Uint8Array(64).fill(7))
    const forgedToken = `${header}.${payload}.${bogusSig}`

    await expect(
      verifyOidcIdToken({
        idToken: forgedToken,
        expectedIssuer: 'https://idp.example.com',
        expectedAudience: 'rondo-client',
        jwks: { keys: [{ ...pubJwk, kid: 'k1', use: 'sig', alg: 'ES256' }] },
        now: () => 1_800_000_000_000,
      }),
    ).rejects.toThrow(/signature verification failed/i)
  })
})
