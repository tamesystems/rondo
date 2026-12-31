import { describe, expect, it, vi } from 'vite-plus/test'
import { createAisRestClient } from './index.ts'
import { fetchDataServiceNextPage } from './data-service.ts'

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
  type AisIdentityPolicy,
  type EnterpriseUser,
  type FetchResponseLike,
  type ParseAisTokenSessionOptions,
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
      displayOnly: true,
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

const session = {
  version: 1 as const,
  endpoint: 'https://ais.example/jderest',
  token: 'live',
  deviceName: 'scanner',
  user: { userId: 'USER' },
}
const login = { username: 'USER', password: 'password' }
const managerOptions = {
  tokenEndpoint: 'https://issuer.example/token',
  clientId: 'app',
  now: () => 100,
  initialTokens: { accessToken: 'old', tokenType: 'Bearer', expiresAt: 100, refreshToken: 'one' },
}
const exchangeRequest = {
  ...managerOptions,
  code: 'code',
  codeVerifier: 'proof',
  redirectUri: 'app://callback',
}

describe('session evidence', () => {
  it.each([null, false, '', { isValidSession: 'false' }, {}])(
    'requires affirmative validation for %j',
    async (body) => {
      const client = createAisTokenAuthClient({
        baseUrl: session.endpoint,
        deviceName: session.deviceName,
        fetch: async () => jsonReply(body),
      })
      await expect(client.validate(session)).resolves.toBe(false)
    },
  )
  it('reports a refused logout', async () => {
    const client = createAisTokenAuthClient({
      baseUrl: session.endpoint,
      deviceName: session.deviceName,
      fetch: async () => jsonReply({ message: 'refused' }, 500),
    })
    await expect(client.logout(session)).rejects.toMatchObject({ status: 500, dispatch: 'sent' })
  })
  it.each([
    { token: 1 },
    { deviceName: 1 },
    { user: { userId: 1 } },
    ...[
      { roles: 'OP' },
      { roles: [1] },
      { role: 2 },
      { isRtl: 'yes' },
      { displayOnly: true },
      { udoAuthority: {} },
      { activePage: { name: 2 } },
    ].map((fields) => ({ user: { ...session.user, ...fields } })),
  ])('rejects malformed saved fields %j', (fields) => {
    expect(() => parseAisTokenSession({ ...session, ...fields })).toThrow(AisAuthError)
  })
  it.each([
    [1, 'TEST'],
    ['  ', 'TEST'],
    ['token', undefined],
    [1, undefined],
  ])('verifies login token %j and requested environment %j', async (token, environment) => {
    const client = createAisTokenAuthClient({
      baseUrl: session.endpoint,
      deviceName: session.deviceName,
      environment: 'TEST',
      fetch: async () => jsonReply({ username: 'USER', environment, userInfo: { token } }),
    })
    await expect(client.login(login)).rejects.toMatchObject({ code: 'protocol', dispatch: 'sent' })
  })
  it('joins login to the relative root', async () => {
    const fetch = vi.fn(async () => jsonReply({ username: 'USER', userInfo: { token: 'token' } }))
    const client = createAisTokenAuthClient({
      baseUrl: '/',
      allowRelative: true,
      deviceName: 'scanner',
      fetch,
    })
    await client.login(login)
    expect(fetch).toHaveBeenCalledWith('/jderest/v2/tokenrequest', expect.anything())
  })
  it.each(['token', 'bearer'] as const)(
    'binds the next page to live %s credentials',
    async (mode) => {
      const urls: string[] = []
      const seenHeaders: Readonly<Record<string, string>>[] = []
      const client = createAisRestClient({
        baseUrl: session.endpoint,
        auth:
          mode === 'token'
            ? { mode, session }
            : {
                mode,
                user: session.user,
                getAccessToken: () => 'bearer',
                environment: 'TEST',
                role: 'OP',
                deviceName: 'scanner',
              },
        fetch: async (url, init) => {
          urls.push(url)
          seenHeaders.push((init?.headers ?? {}) as Record<string, string>)
          return jsonReply({})
        },
      })
      await fetchDataServiceNextPage(
        client,
        '/next?page=2&token=stale&deviceName=old&role=OLD&environment=OLD',
      )
      expect(Object.fromEntries(new URL(urls[0]!).searchParams)).toEqual({
        page: '2',
        deviceName: 'scanner',
        ...(mode === 'token' ? {} : { environment: 'TEST', role: 'OP' }),
      })
      if (mode === 'token') {
        expect(seenHeaders[0]?.['jde-AIS-Auth']).toBe('live')
      }
    },
  )
})

describe('OIDC credential boundaries', () => {
  it.each([undefined, 'https://other.example', 'https://issuer.example/'])(
    'rejects discovery issuer %j',
    async (issuer) => {
      await expect(
        discoverOidcProvider('https://issuer.example', {
          fetch: async () =>
            jsonReply({
              issuer,
              token_endpoint: managerOptions.tokenEndpoint,
              authorization_endpoint: 'https://issuer.example/auth',
            }),
        }),
      ).rejects.toMatchObject({ code: 'configuration' })
    },
  )
  it('honors cancellation before refresh dispatch', async () => {
    const fetch = vi.fn(async () => jsonReply({ access_token: 'new' }))
    const manager = createOidcTokenManager({
      ...managerOptions,
      signal: AbortSignal.abort(),
      fetch,
    })
    await expect(manager.getAccessToken()).rejects.toMatchObject({
      code: 'cancelled',
      dispatch: 'not-sent',
    })
    expect(fetch).not.toHaveBeenCalled()
  })
  it('allows a configured relative refresh endpoint', async () => {
    const manager = createOidcTokenManager({
      ...managerOptions,
      tokenEndpoint: '/token',
      allowRelative: true,
      fetch: async () => jsonReply({ access_token: 'new' }),
    })
    await expect(manager.getAccessToken()).resolves.toBe('new')
  })
  it('keeps invalid_request distinct from invalid_grant', async () => {
    const onSessionExpired = vi.fn()
    const manager = createOidcTokenManager({
      ...managerOptions,
      onSessionExpired,
      fetch: async () => jsonReply({ error: 'invalid_request' }, 400),
    })
    await expect(manager.getAccessToken()).rejects.toMatchObject({ code: 'protocol', status: 400 })
    expect(onSessionExpired).not.toHaveBeenCalled()
  })
  it('reports a provider outage on exchange', async () => {
    await expect(
      exchangeOidcAuthorizationCode({ ...exchangeRequest, fetch: async () => jsonReply('', 503) }),
    ).rejects.toMatchObject({ code: 'network', status: 503 })
  })
  it('honors zero token lifetime', async () => {
    const { tokens } = await exchangeOidcAuthorizationCode({
      ...exchangeRequest,
      fetch: async () => jsonReply({ access_token: 'opaque', expires_in: 0 }),
    })
    expect(tokens.expiresAt).toBe(100)
  })
  it('uses an unrefreshable token until its actual expiry', async () => {
    let now = 100
    const manager = createOidcTokenManager({
      ...managerOptions,
      now: () => now,
      initialTokens: { accessToken: 'valid', tokenType: 'Bearer', expiresAt: 30100 },
    })
    await expect(manager.getAccessToken()).resolves.toBe('valid')
    now = 30100
    await expect(manager.getAccessToken()).rejects.toBeInstanceOf(AisSessionExpiredError)
  })
  it('shares persistence failure and retries saving the same rotation', async () => {
    const fetch = vi.fn(async () => jsonReply({ access_token: 'new', refresh_token: 'two' }))
    const started = Promise.withResolvers<void>()
    const save = Promise.withResolvers<void>()
    const onTokensUpdated = vi
      .fn()
      .mockImplementationOnce(() => {
        started.resolve()
        return save.promise
      })
      .mockResolvedValue(undefined)
    const manager = createOidcTokenManager({ ...managerOptions, fetch, onTokensUpdated })
    const first = manager.getAccessToken()
    await started.promise
    const second = manager.getAccessToken()
    const visible = manager.currentTokens()
    const results = Promise.allSettled([first, second])
    const error = new Error('storage unavailable')
    save.reject(error)
    expect(await results).toEqual([
      { status: 'rejected', reason: error },
      { status: 'rejected', reason: error },
    ])
    expect(visible.accessToken).toBe('old')
    await expect(manager.getAccessToken()).resolves.toBe('new')
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(onTokensUpdated).toHaveBeenCalledTimes(2)
    expect(manager.currentTokens().refreshToken).toBe('two')
  })
})

describe('AIS token auth identity policy (strict vs standard)', () => {
  it('AT1: enforces strict environment and role confirmation on login and returns a frozen trimmed session', async () => {
    for (const badEnv of [undefined, '', '   ', 123]) {
      const fetch = vi.fn(async () =>
        jsonReply({
          username: 'JDE_USER',
          ...(badEnv !== undefined ? { environment: badEnv } : {}),
          userInfo: { token: 'tok-1' },
        }),
      )
      const client = createAisTokenAuthClient({
        baseUrl: 'https://ais.example.com',
        deviceName: 'tc58-01',
        identityPolicy: 'strict',
        fetch,
      })
      await expect(
        client.login({ username: 'jde_user', password: 'secret' }),
      ).rejects.toMatchObject({
        code: 'protocol',
        dispatch: 'sent',
        status: 200,
        message: 'EnterpriseOne did not return the signed-in environment.',
      })
      expect(fetch).toHaveBeenCalledTimes(1)
    }

    for (const badRole of [undefined, '', '   ', 123, '*ALL', 'READ  ONLY']) {
      const fetch = vi.fn(async () =>
        jsonReply({
          username: 'JDE_USER',
          environment: 'JDV920',
          ...(badRole !== undefined ? { role: badRole } : {}),
          userInfo: { token: 'tok-2' },
        }),
      )
      const client = createAisTokenAuthClient({
        baseUrl: 'https://ais.example.com',
        deviceName: 'tc58-01',
        environment: 'JDV920',
        role: 'READ ONLY',
        identityPolicy: 'strict',
        fetch,
      })
      await expect(
        client.login({ username: 'jde_user', password: 'secret' }),
      ).rejects.toMatchObject({
        code: 'protocol',
        dispatch: 'sent',
        status: 200,
        message: 'EnterpriseOne did not confirm the requested role READ ONLY.',
      })
      expect(fetch).toHaveBeenCalledTimes(1)
    }

    const unicodeClient = createAisTokenAuthClient({
      baseUrl: 'https://ais.example.com',
      deviceName: 'tc58-01',
      environment: 'tést',
      identityPolicy: 'strict',
      fetch: async () =>
        jsonReply({
          username: 'MÜLLER',
          environment: 'TÉST',
          userInfo: { token: 'tok-u' },
        }),
    })
    await expect(
      unicodeClient.login({ username: 'müller', password: 'secret' }),
    ).rejects.toMatchObject({ code: 'protocol', dispatch: 'sent', status: 200 })

    const noRoleClient = createAisTokenAuthClient({
      baseUrl: 'https://ais.example.com',
      deviceName: 'tc58-01',
      identityPolicy: 'strict',
      fetch: async () =>
        jsonReply({
          username: 'JDE_USER',
          environment: '  JDV920  ',
          userInfo: { token: 'tok-no-role' },
        }),
    })
    const noRoleSession = await noRoleClient.login({ username: 'jde_user', password: 'secret' })
    expect(Object.isFrozen(noRoleSession)).toBe(true)
    expect(noRoleSession.user.environment).toBe('JDV920')
    expect(noRoleSession.user.role).toBeUndefined()

    const strictClient = createAisTokenAuthClient({
      baseUrl: 'https://ais.example.com',
      deviceName: 'tc58-01',
      environment: '  JDV920 ',
      role: '  READ_ONLY ',
      identityPolicy: 'strict',
      fetch: async () =>
        jsonReply({
          username: '  JDE_USER ',
          environment: '  jdv920  ',
          role: '  read_only  ',
          userInfo: { token: 'tok-ok' },
        }),
    })
    const okSession = await strictClient.login({ username: 'jde_user', password: 'secret' })
    expect(Object.isFrozen(okSession)).toBe(true)
    expect(okSession.user.environment).toBe('jdv920')
    expect(okSession.user.role).toBe('read_only')
  })

  it('AT2: rejects invalid identityPolicy and non-string environment/role inputs before fetch in both modes', async () => {
    for (const badPolicy of ['STRICT', '', null, 123] as unknown[]) {
      expect(() =>
        createAisTokenAuthClient({
          baseUrl: 'https://ais.example.com',
          deviceName: 'tc58-01',
          identityPolicy: badPolicy as never,
          fetch: vi.fn(),
        }),
      ).toThrowError(
        expect.objectContaining({
          name: 'AisAuthError',
          code: 'configuration',
          dispatch: 'not-sent',
        }),
      )
      expect(() =>
        parseAisTokenSession(session, { identityPolicy: badPolicy as never }),
      ).toThrowError(
        expect.objectContaining({
          name: 'AisAuthError',
          code: 'configuration',
          dispatch: 'not-sent',
        }),
      )
    }

    for (const policy of ['standard', 'strict'] as readonly AisIdentityPolicy[]) {
      for (const badValue of [123, ['READ_ONLY'], null] as unknown[]) {
        expect(() =>
          createAisTokenAuthClient({
            baseUrl: 'https://ais.example.com',
            deviceName: 'tc58-01',
            identityPolicy: policy,
            environment: badValue as never,
            fetch: vi.fn(),
          }),
        ).toThrowError(
          expect.objectContaining({
            name: 'AisAuthError',
            code: 'configuration',
            dispatch: 'not-sent',
          }),
        )

        expect(() =>
          createAisTokenAuthClient({
            baseUrl: 'https://ais.example.com',
            deviceName: 'tc58-01',
            identityPolicy: policy,
            role: badValue as never,
            fetch: vi.fn(),
          }),
        ).toThrowError(
          expect.objectContaining({
            name: 'AisAuthError',
            code: 'configuration',
            dispatch: 'not-sent',
          }),
        )

        const fetch = vi.fn(async () =>
          jsonReply({ username: 'USER', environment: 'JDV920', userInfo: { token: 'tok' } }),
        )
        const client = createAisTokenAuthClient({
          baseUrl: 'https://ais.example.com',
          deviceName: 'tc58-01',
          identityPolicy: policy,
          fetch,
        })
        await expect(
          client.login({ username: 'USER', password: 'secret', environment: badValue as never }),
        ).rejects.toMatchObject({ code: 'configuration', dispatch: 'not-sent' })
        await expect(
          client.login({ username: 'USER', password: 'secret', role: badValue as never }),
        ).rejects.toMatchObject({ code: 'configuration', dispatch: 'not-sent' })
        expect(fetch).not.toHaveBeenCalled()

        expect(() =>
          parseAisTokenSession(
            { ...session, user: { userId: 'USER', environment: 'JDV920', role: 'READ_ONLY' } },
            { identityPolicy: policy, expectedEnvironment: badValue as never },
          ),
        ).toThrowError(
          expect.objectContaining({
            name: 'AisAuthError',
            code: 'configuration',
            dispatch: 'not-sent',
          }),
        )
        expect(() =>
          parseAisTokenSession(
            { ...session, user: { userId: 'USER', environment: 'JDV920', role: 'READ_ONLY' } },
            { identityPolicy: policy, expectedRole: badValue as never },
          ),
        ).toThrowError(
          expect.objectContaining({
            name: 'AisAuthError',
            code: 'configuration',
            dispatch: 'not-sent',
          }),
        )
      }
    }
  })

  it('AT3: rejects blank config/expected environment and role under strict policy while blank credentials fall back to config', async () => {
    for (const blank of ['', '   ']) {
      expect(() =>
        createAisTokenAuthClient({
          baseUrl: 'https://ais.example.com',
          deviceName: 'tc58-01',
          identityPolicy: 'strict',
          role: blank,
          fetch: vi.fn(),
        }),
      ).toThrowError(
        expect.objectContaining({
          name: 'AisAuthError',
          code: 'configuration',
          dispatch: 'not-sent',
        }),
      )
      expect(() =>
        createAisTokenAuthClient({
          baseUrl: 'https://ais.example.com',
          deviceName: 'tc58-01',
          identityPolicy: 'strict',
          environment: blank,
          fetch: vi.fn(),
        }),
      ).toThrowError(
        expect.objectContaining({
          name: 'AisAuthError',
          code: 'configuration',
          dispatch: 'not-sent',
        }),
      )
      expect(() =>
        parseAisTokenSession(
          { ...session, user: { userId: 'USER', environment: 'JDV920', role: 'READ_ONLY' } },
          { identityPolicy: 'strict', expectedRole: blank },
        ),
      ).toThrowError(
        expect.objectContaining({
          name: 'AisAuthError',
          code: 'configuration',
          dispatch: 'not-sent',
        }),
      )
      expect(() =>
        parseAisTokenSession(
          { ...session, user: { userId: 'USER', environment: 'JDV920', role: 'READ_ONLY' } },
          { identityPolicy: 'strict', expectedEnvironment: blank },
        ),
      ).toThrowError(
        expect.objectContaining({
          name: 'AisAuthError',
          code: 'configuration',
          dispatch: 'not-sent',
        }),
      )
    }

    const fallbackClient = createAisTokenAuthClient({
      baseUrl: 'https://ais.example.com',
      deviceName: 'tc58-01',
      environment: 'JDV920',
      role: 'READ_ONLY',
      identityPolicy: 'strict',
      fetch: async () =>
        jsonReply({
          username: 'USER',
          environment: 'JDV920',
          role: '*ALL',
          userInfo: { token: 'tok-fallback' },
        }),
    })
    await expect(
      fallbackClient.login({
        username: 'USER',
        password: 'secret',
        environment: '   ',
        role: '   ',
      }),
    ).rejects.toMatchObject({
      code: 'protocol',
      dispatch: 'sent',
      message: 'EnterpriseOne did not confirm the requested role READ_ONLY.',
    })

    const fallbackOkClient = createAisTokenAuthClient({
      baseUrl: 'https://ais.example.com',
      deviceName: 'tc58-01',
      environment: 'JDV920',
      role: 'READ_ONLY',
      identityPolicy: 'strict',
      fetch: async () =>
        jsonReply({
          username: 'USER',
          environment: 'JDV920',
          role: 'READ_ONLY',
          userInfo: { token: 'tok-fallback-ok' },
        }),
    })
    const fallbackSession = await fallbackOkClient.login({
      username: 'USER',
      password: 'secret',
      environment: '   ',
      role: '   ',
    })
    expect(fallbackSession.user.environment).toBe('JDV920')
    expect(fallbackSession.user.role).toBe('READ_ONLY')
  })

  it('AT4: preserves standard Unicode login/role behavior and trims/binds restored sessions in both modes', async () => {
    const standardClient = createAisTokenAuthClient({
      baseUrl: 'https://ais.example.com',
      deviceName: 'tc58-01',
      environment: 'tést',
      role: 'READ_ONLY',
      fetch: async () =>
        jsonReply({
          username: 'MÜLLER',
          environment: 'TÉST',
          role: '*ALL',
          userInfo: { token: 'tok-std' },
        }),
    })
    const stdSession = await standardClient.login({ username: 'müller', password: 'secret' })
    expect(stdSession.user.userId).toBe('MÜLLER')
    expect(stdSession.user.environment).toBe('TÉST')
    expect(stdSession.user.role).toBe('*ALL')

    const trimmedStandard = parseAisTokenSession(
      {
        ...session,
        user: { userId: 'USER', environment: '  tést  ', role: '  read_only  ' },
      },
      { expectedEnvironment: 'TÉST', expectedRole: 'READ_ONLY' },
    )
    expect(Object.isFrozen(trimmedStandard)).toBe(true)
    expect(trimmedStandard.user.environment).toBe('tést')
    expect(trimmedStandard.user.role).toBe('read_only')

    const strictRestoreOptions: ParseAisTokenSessionOptions = {
      identityPolicy: 'strict',
      expectedEnvironment: 'jdv920',
      expectedRole: 'read_only',
    }
    const trimmedStrict = parseAisTokenSession(
      {
        ...session,
        user: { userId: 'USER', environment: '  JDV920 ', role: '  READ_ONLY ' },
      },
      strictRestoreOptions,
    )
    expect(Object.isFrozen(trimmedStrict)).toBe(true)
    expect(trimmedStrict.user.environment).toBe('JDV920')
    expect(trimmedStrict.user.role).toBe('READ_ONLY')

    expect(() =>
      parseAisTokenSession(
        { ...session, user: { userId: 'USER', environment: '   ' } },
        { identityPolicy: 'strict' },
      ),
    ).toThrowError(
      expect.objectContaining({
        name: 'AisAuthError',
        code: 'configuration',
        dispatch: 'not-sent',
      }),
    )

    expect(() =>
      parseAisTokenSession(
        { ...session, user: { userId: 'USER', environment: 'JDV920', role: '*ALL' } },
        { expectedEnvironment: 'JDV920', expectedRole: 'READ_ONLY' },
      ),
    ).toThrowError(
      expect.objectContaining({
        name: 'AisAuthError',
        code: 'configuration',
        dispatch: 'not-sent',
      }),
    )

    expect(() =>
      parseAisTokenSession(
        { ...session, user: { userId: 'USER', environment: 'tést', role: 'READ_ONLY' } },
        { identityPolicy: 'strict', expectedEnvironment: 'TÉST' },
      ),
    ).toThrowError(
      expect.objectContaining({
        name: 'AisAuthError',
        code: 'configuration',
        dispatch: 'not-sent',
      }),
    )
  })
})
