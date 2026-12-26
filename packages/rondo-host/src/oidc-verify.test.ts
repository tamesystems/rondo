import { describe, expect, it } from 'vite-plus/test'

import { AisAuthError, verifyOidcIdToken, type OidcJwkSet } from './index.ts'

function b64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url')
}

function encodeJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url')
}

async function createEcKeyPair(kid = 'ec-key-1') {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])
  const pubJwk = await crypto.subtle.exportKey('jwk', pair.publicKey)
  const jwks: OidcJwkSet = {
    keys: [{ ...(pubJwk as Record<string, unknown>), kty: 'EC', kid, use: 'sig', alg: 'ES256' }],
  }
  const sign = async (
    claims: Record<string, unknown>,
    headerOverrides: Record<string, unknown> = {},
  ) => {
    const header = { alg: 'ES256', typ: 'JWT', kid, ...headerOverrides }
    const input = `${encodeJson(header)}.${encodeJson(claims)}`
    const sig = await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      pair.privateKey,
      new TextEncoder().encode(input),
    )
    return `${input}.${b64url(new Uint8Array(sig))}`
  }
  return { pair, jwks, sign }
}

const NOW_MS = 1_750_000_000_000
const NOW_SEC = Math.floor(NOW_MS / 1_000)

const BASE_CLAIMS = {
  iss: 'https://idp.example.com',
  sub: 'user-sub-1',
  preferred_username: 'JDE_OP1',
  name: 'Operator One',
  aud: 'rondo-client',
  exp: NOW_SEC + 600,
  iat: NOW_SEC - 10,
  nonce: 'nonce-abc-123',
}

describe('M8 / GC-1.2 cryptographic OIDC ID token verification (JWKS)', () => {
  it('accepts a valid ES256 signed ID token matching issuer, audience, expiry, and nonce', async () => {
    const { jwks, sign } = await createEcKeyPair()
    const idToken = await sign(BASE_CLAIMS)
    const verified = await verifyOidcIdToken({
      idToken,
      expectedIssuer: 'https://idp.example.com',
      expectedAudience: 'rondo-client',
      expectedNonce: 'nonce-abc-123',
      jwks,
      now: () => NOW_MS,
    })
    expect(verified.verifiedOidc).toBe(true)
    expect(verified.userId).toBe('JDE_OP1')
    expect(verified.subject).toBe('user-sub-1')
    expect(verified.nonce).toBe('nonce-abc-123')
  })

  it('rejects a tampered payload signature', async () => {
    const { jwks, sign } = await createEcKeyPair()
    const idToken = await sign(BASE_CLAIMS)
    const [h, , s] = idToken.split('.')
    const tampered = `${h}.${encodeJson({ ...BASE_CLAIMS, preferred_username: 'SYSADMIN' })}.${s}`
    await expect(
      verifyOidcIdToken({
        idToken: tampered,
        expectedIssuer: 'https://idp.example.com',
        expectedAudience: 'rondo-client',
        expectedNonce: 'nonce-abc-123',
        jwks,
        now: () => NOW_MS,
      }),
    ).rejects.toThrow(/signature verification failed/i)
  })

  it.each([
    ['alg: none', { alg: 'none' }, /unsupported signing algorithm/i],
    ['HS256 confusion', { alg: 'HS256' }, /unsupported signing algorithm/i],
    ['embedded jwk header', { jwk: { kty: 'EC' } }, /must not embed jwk/i],
    ['embedded jku header', { jku: 'https://evil.example/jwks' }, /must not embed jku/i],
  ] as const)('rejects %s', async (_name, headerOverrides, pattern) => {
    const { jwks, sign } = await createEcKeyPair()
    const idToken = await sign(BASE_CLAIMS, headerOverrides)
    await expect(
      verifyOidcIdToken({
        idToken,
        expectedIssuer: 'https://idp.example.com',
        expectedAudience: 'rondo-client',
        expectedNonce: 'nonce-abc-123',
        jwks,
        now: () => NOW_MS,
      }),
    ).rejects.toThrow(pattern)
  })

  it('rejects wrong issuer, wrong audience, multi-aud without matching azp, expired exp, and wrong nonce', async () => {
    const { jwks, sign } = await createEcKeyPair()
    const badCases: readonly [Record<string, unknown>, RegExp][] = [
      [{ ...BASE_CLAIMS, iss: 'https://other-idp.example.com' }, /issuer/i],
      [{ ...BASE_CLAIMS, aud: 'other-client' }, /audience/i],
      [{ ...BASE_CLAIMS, aud: ['rondo-client', 'second-client'] }, /azp/i],
      [{ ...BASE_CLAIMS, exp: NOW_SEC - 120 }, /expired/i],
      [{ ...BASE_CLAIMS, nonce: 'wrong-nonce' }, /nonce/i],
    ]
    for (const [claims, pattern] of badCases) {
      const idToken = await sign(claims)
      const err = await verifyOidcIdToken({
        idToken,
        expectedIssuer: 'https://idp.example.com',
        expectedAudience: 'rondo-client',
        expectedNonce: 'nonce-abc-123',
        jwks,
        now: () => NOW_MS,
      }).catch((e: unknown) => e)
      expect(err).toBeInstanceOf(AisAuthError)
      expect((err as Error).message).toMatch(pattern)
    }
  })
})
