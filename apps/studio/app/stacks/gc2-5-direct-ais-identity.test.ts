import { describe, expect, it, vi } from 'vite-plus/test'

import { connectStandaloneAis, riskyPathCode } from './DirectAisConnectModal.tsx'

describe('GC-2.5: Studio AIS identity binding and broadened PD/PY detection', () => {
  it('detects broadened production and prototype environment names while excluding DV', () => {
    for (const env of ['JPD920', 'JPD920B', 'PRODJDE', 'PROD920', 'PRODUCTION', 'E1_PD']) {
      expect(riskyPathCode(env), env).toBe('PD')
    }
    for (const env of ['JPY920', 'JPY920B', 'PROTO920', 'E1_PY']) {
      expect(riskyPathCode(env), env).toBe('PY')
    }
    for (const env of ['JDV920', 'DV920B', '']) {
      expect(riskyPathCode(env), env).toBeUndefined()
    }
  })

  it('confirms OIDC identity against AIS defaultconfig when confirmServerIdentity is enabled', async () => {
    const fetcher = vi.fn<typeof fetch>(
      async () =>
        new Response(
          JSON.stringify({
            username: 'SERVER_CONFIRMED_OP',
            environment: 'JPD920B',
            role: 'PROD_ROLE',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    )

    const conn = await connectStandaloneAis({
      mode: 'oidc',
      baseUrl: 'https://ais.enterprise.example',
      username: 'TYPED_WRONG_USER',
      bearerToken: 'jwt-live',
      environment: 'JDV920',
      role: 'TYPED_ROLE',
      confirmServerIdentity: true,
      fetch: fetcher as unknown as typeof fetch,
    })

    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(conn.enterpriseOne.user.userId).toBe('SERVER_CONFIRMED_OP')
    expect(conn.enterpriseOne.user.environment).toBe('JPD920B')
    expect(conn.enterpriseOne.user.role).toBe('PROD_ROLE')
  })

  it('refuses OIDC connection when AIS rejects the bearer token during identity confirmation', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response('Unauthorized', { status: 401 }))
    await expect(
      connectStandaloneAis({
        mode: 'oidc',
        baseUrl: 'https://ais.enterprise.example',
        username: 'OP1',
        bearerToken: 'bad-jwt',
        confirmServerIdentity: true,
        fetch: fetcher as unknown as typeof fetch,
      }),
    ).rejects.toThrow(/HTTP 401/)
  })
})
