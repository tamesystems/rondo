import { describe, expect, it } from 'vite-plus/test'

import {
  AisAuthError,
  AisSessionExpiredError,
  createAisTokenAuthClient,
  createOidcTokenManager,
  decodeJwtClaims,
  discoverOidcProvider,
  exchangeOidcAuthorizationCode,
  extractOidcUser,
  isAisAuthError,
  isAisSessionExpiredError,
  parseAisTokenSession,
  refreshOidcTokens,
  type EnterpriseUser,
  type FetchResponseLike,
} from './auth.ts'

function jsonReply(body: unknown, status = 200): FetchResponseLike {
  const text = typeof body === 'string' ? body : JSON.stringify(body)
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    headers: { get: () => null },
    text: async () => text,
    arrayBuffer: async () => new TextEncoder().encode(text).buffer,
  }
}

function makeFakeJwt(claims: Record<string, unknown>): string {
  const encode = (obj: unknown) => Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url')
  return `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode(claims)}.sig`
}

describe('AIS token auth client', () => {
  it('logs in, parses user profile + password expiry, validates, and logs out', async () => {
    const urls: string[] = []
    const client = createAisTokenAuthClient({
      baseUrl: 'https://ais.example.com',
      deviceName: 'tc58-01',
      environment: 'JDV920',
      fetch: async (url) => {
        urls.push(url)
        if (url.endsWith('/tokenrequest')) {
          return jsonReply({
            username: 'JDE_USER',
            environment: 'JDV920',
            role: '*ALL',
            passwordAboutToExpire: true,
            daysUntilPasswordExpiration: 3,
            userInfo: {
              token: 'tok-xyz',
              alphaName: 'Jane Operator',
              addressNumber: 6001,
              locale: 'en_US',
            },
          })
        }
        if (url.endsWith('/validate')) {
          return jsonReply({ isValidSession: true })
        }
        return jsonReply({})
      },
    })

    const session = await client.login({ username: 'jde_user', password: 'secret' })
    expect(session.token).toBe('tok-xyz')
    expect(session.user.userId).toBe('JDE_USER')
    expect(session.user.userName).toBe('Jane Operator')
    expect(session.user.addressNumber).toBe('6001')
    expect(session.passwordExpiryNotice).toBe('Your EnterpriseOne password expires in 3 days.')

    const restored = parseAisTokenSession(JSON.parse(JSON.stringify(session)))
    expect(restored).toEqual(session)

    expect(await client.validate(session)).toBe(true)
    await client.logout(session)
    expect(urls).toEqual([
      'https://ais.example.com/jderest/v2/tokenrequest',
      'https://ais.example.com/jderest/v2/tokenrequest/validate',
      'https://ais.example.com/jderest/v2/tokenrequest/logout',
    ])
  })

  it('rejects bad credentials and detects 444 / invalid token on validate', async () => {
    const client = createAisTokenAuthClient({
      baseUrl: 'https://ais.example.com',
      deviceName: 'tc58-01',
      fetch: async (url) => {
        if (url.endsWith('/tokenrequest')) {
          return jsonReply({ message: 'Bad password' }, 401)
        }
        return jsonReply({ message: 'Invalid Token' }, 444)
      },
    })

    const emptyErr = await client.login({ username: '', password: '' }).catch((e: unknown) => e)
    expect(isAisAuthError(emptyErr) && emptyErr.dispatch === 'not-sent').toBe(true)

    const credErr = await client
      .login({ username: 'JDE', password: 'wrong' })
      .catch((e: unknown) => e)
    expect(
      isAisAuthError(credErr) && credErr.code === 'credentials' && credErr.status === 401,
    ).toBe(true)

    const valid = await client.validate({
      version: 1,
      endpoint: 'https://ais.example.com/jderest',
      deviceName: 'tc58-01',
      token: 'stale',
      user: { userId: 'JDE' },
    })
    expect(valid).toBe(false)
    expect(() => parseAisTokenSession({ version: 2 })).toThrow(AisAuthError)
  })
})

describe('OIDC PKCE discovery, exchange, JWT claims, and single-flight refresh', () => {
  it('decodes JWT claims, extracts user, discovers provider, and exchanges authorization code', async () => {
    const idToken = makeFakeJwt({ jde_user: 'JDE_SSO', name: 'Sam Operator' })
    const accessToken = makeFakeJwt({ exp: 2_000_000 })

    expect(decodeJwtClaims(idToken)).toEqual({ jde_user: 'JDE_SSO', name: 'Sam Operator' })
    expect(decodeJwtClaims('not-a-jwt')).toBeUndefined()
    const displayIdentity = extractOidcUser({ idToken, accessToken }, { environment: 'JPD920' })
    expect(displayIdentity).toEqual({
      userId: 'JDE_SSO',
      userName: 'Sam Operator',
      environment: 'JPD920',
    })
    // @ts-expect-error DisplayOnlyIdentity from unverified JWT claims is not a verified EnterpriseUser
    const rejectedUser: EnterpriseUser = displayIdentity
    expect(rejectedUser.userId).toBe('JDE_SSO')

    const doc = await discoverOidcProvider('https://idp.example.com', {
      fetch: async () =>
        jsonReply({
          issuer: 'https://idp.example.com',
          authorization_endpoint: 'https://idp.example.com/oauth/authorize',
          token_endpoint: 'https://idp.example.com/oauth/token',
        }),
    })
    expect(doc.tokenEndpoint).toBe('https://idp.example.com/oauth/token')

    const exchanged = await exchangeOidcAuthorizationCode({
      tokenEndpoint: doc.tokenEndpoint,
      clientId: 'handheld',
      code: 'auth-code',
      codeVerifier: 'verifier',
      redirectUri: 'app://cb',
      fetch: async () =>
        jsonReply({
          access_token: accessToken,
          refresh_token: 'ref-1',
          id_token: idToken,
          token_type: 'Bearer',
        }),
    })
    expect(exchanged.user.userId).toBe('JDE_SSO')
    expect(exchanged.tokens.expiresAt).toBe(2_000_000_000)
    expect(exchanged.tokens.refreshToken).toBe('ref-1')
  })

  it('deduplicates concurrent OIDC refreshes and raises AisSessionExpiredError on invalid_grant', async () => {
    let refreshCalls = 0
    const nowMs = 1_000_000
    const manager = createOidcTokenManager({
      tokenEndpoint: 'https://idp.example.com/oauth/token',
      clientId: 'handheld',
      now: () => nowMs,
      initialTokens: {
        accessToken: 'old-access',
        tokenType: 'Bearer',
        expiresAt: 1_020_000, // inside 60s skew -> triggers refresh
        refreshToken: 'ref-1',
      },
      fetch: async () => {
        refreshCalls += 1
        return jsonReply({
          access_token: 'new-access',
          refresh_token: 'ref-2',
          expires_in: 3600,
        })
      },
    })

    const [t1, t2] = await Promise.all([manager.getAccessToken(), manager.getAccessToken()])
    expect(t1).toBe('new-access')
    expect(t2).toBe('new-access')
    expect(refreshCalls).toBe(1)
    expect(manager.currentTokens().refreshToken).toBe('ref-2')

    const err = await refreshOidcTokens({
      tokenEndpoint: 'https://idp.example.com/oauth/token',
      clientId: 'handheld',
      refreshToken: 'bad-ref',
      fetch: async () => jsonReply({ error: 'invalid_grant' }, 400),
    }).catch((e: unknown) => e)
    expect(isAisSessionExpiredError(err)).toBe(true)
    expect(err).toBeInstanceOf(AisSessionExpiredError)
  })
})
