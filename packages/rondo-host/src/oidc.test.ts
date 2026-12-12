import { describe, expect, it, vi } from 'vite-plus/test'

import { AisSessionExpiredError } from './ais-auth.ts'
import { observeEnterpriseOneExpiry } from './ais-rest-client.ts'
import {
  createOidcTokenManager,
  decodeJwtClaims,
  discoverOidcProvider,
  exchangeOidcAuthorizationCode,
  extractOidcUser,
} from './oidc.ts'
import type { EnterpriseOne } from './orchestration.ts'
import { createFakeOrchestrationClient } from './testing.ts'

function fakeJwt(claims: Record<string, unknown>): string {
  const encode = (obj: Record<string, unknown>) =>
    Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url')
  return `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode(claims)}.sig`
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('OIDC PKCE discovery, code exchange, and single-flight refresh', () => {
  it('discovers HTTPS OIDC endpoints and rejects insecure HTTP issuers', async () => {
    const fetcher = vi.fn(async () =>
      jsonResponse({
        issuer: 'https://idp.example.com',
        authorization_endpoint: 'https://idp.example.com/oauth2/authorize',
        token_endpoint: 'https://idp.example.com/oauth2/token',
      }),
    )
    const doc = await discoverOidcProvider('https://idp.example.com/', { fetch: fetcher })
    expect(doc.authorizationEndpoint).toBe('https://idp.example.com/oauth2/authorize')
    expect(doc.tokenEndpoint).toBe('https://idp.example.com/oauth2/token')
    expect(fetcher).toHaveBeenCalledWith(
      'https://idp.example.com/.well-known/openid-configuration',
      expect.anything(),
    )

    await expect(discoverOidcProvider('http://idp.example.com')).rejects.toThrow(/HTTPS/i)
  })

  it('exchanges PKCE authorization code and extracts EnterpriseUser from id_token claims', async () => {
    const idToken = fakeJwt({
      sub: 'user-99',
      preferred_username: 'WH_OP_42',
      name: 'Warehouse Operator 42',
    })
    const accessToken = fakeJwt({ sub: 'user-99', exp: 2_000_000 })
    let sentBody = ''
    const fetcher = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      sentBody = typeof init?.body === 'string' ? init.body : ''
      return jsonResponse({
        access_token: accessToken,
        refresh_token: 'ref-initial',
        id_token: idToken,
        token_type: 'Bearer',
        expires_in: 3600,
      })
    })

    const result = await exchangeOidcAuthorizationCode({
      tokenEndpoint: 'https://idp.example.com/oauth2/token',
      clientId: 'e1-player-android',
      code: 'auth-code-123',
      codeVerifier: 'pkce-verifier-xyz',
      redirectUri: 'e1player://auth/callback',
      fetch: fetcher,
      now: () => 1_000_000,
    })

    expect(sentBody).toContain('grant_type=authorization_code')
    expect(sentBody).toContain('code_verifier=pkce-verifier-xyz')
    expect(result.user.userId).toBe('WH_OP_42')
    expect(result.user.userName).toBe('Warehouse Operator 42')
    expect(result.tokens.refreshToken).toBe('ref-initial')
    expect(decodeJwtClaims(idToken)?.preferred_username).toBe('WH_OP_42')
    expect(extractOidcUser({ accessToken: 'not-a-jwt' }, { userId: 'FALLBACK' }).userId).toBe(
      'FALLBACK',
    )
  })

  it('coalesces concurrent refresh rotations and triggers onSessionExpired on invalid_grant', async () => {
    let clock = 1_000_000
    const rotatedUpdates: string[] = []
    let refreshCalls = 0
    const fetcher = vi.fn(async () => {
      refreshCalls += 1
      if (refreshCalls === 1) {
        return jsonResponse({
          access_token: 'access-2',
          refresh_token: 'refresh-2',
          expires_in: 600,
        })
      }
      return jsonResponse(
        { error: 'invalid_grant', error_description: 'Refresh token revoked' },
        400,
      )
    })
    const expiredEvents: AisSessionExpiredError[] = []

    const manager = createOidcTokenManager({
      tokenEndpoint: 'https://idp.example.com/oauth2/token',
      clientId: 'e1-player-android',
      initialTokens: {
        accessToken: 'access-1',
        tokenType: 'Bearer',
        expiresAt: 1_030_000,
        refreshToken: 'refresh-1',
      },
      refreshSkewMs: 60_000,
      fetch: fetcher,
      now: () => clock,
      onTokensUpdated: (next) => {
        rotatedUpdates.push(next.refreshToken ?? '')
      },
      onSessionExpired: (err) => {
        expiredEvents.push(err)
      },
    })

    // Within skew window (30s left < 60s skew): two concurrent callers share ONE refresh request.
    const [t1, t2] = await Promise.all([manager.getAccessToken(), manager.getAccessToken()])
    expect(t1).toBe('access-2')
    expect(t2).toBe('access-2')
    expect(refreshCalls).toBe(1)
    expect(rotatedUpdates).toEqual(['refresh-2'])

    // Still fresh: no network call.
    expect(await manager.getAccessToken()).toBe('access-2')
    expect(refreshCalls).toBe(1)

    // Advance past expiry -> refresh fails with 400 invalid_grant -> AisSessionExpiredError!
    clock = 2_000_000
    await expect(manager.getAccessToken()).rejects.toBeInstanceOf(AisSessionExpiredError)
    expect(expiredEvents).toHaveLength(1)
    expect(expiredEvents[0]?.message).toContain('Refresh token revoked')
  })

  it('observes AisSessionExpiredError through observeEnterpriseOneExpiry without swallowing it', async () => {
    const expired: AisSessionExpiredError[] = []
    const host: EnterpriseOne = {
      user: { userId: 'OP1' },
      client: createFakeOrchestrationClient((call) => {
        if (call.orchestration === 'ORCH_EXPIRED') {
          throw new AisSessionExpiredError('HTTP 444 token expired', 444)
        }
        return { ok: true }
      }).client,
    }
    const observed = observeEnterpriseOneExpiry(host, (err) => expired.push(err))

    await expect(observed.client.invoke('ORCH_OK', {})).resolves.toEqual({ ok: true })
    expect(expired).toHaveLength(0)

    await expect(observed.client.invoke('ORCH_EXPIRED', {})).rejects.toBeInstanceOf(
      AisSessionExpiredError,
    )
    expect(expired).toHaveLength(1)
    expect(expired[0]?.status).toBe(444)
  })
})
