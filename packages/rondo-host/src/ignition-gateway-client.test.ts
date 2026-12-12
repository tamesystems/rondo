import { describe, expect, it } from 'vite-plus/test'

import { AisSessionExpiredError } from './ais-auth.ts'
import { createIgnitionGatewayClient } from './ignition-gateway-client.ts'
import { OutcomeUnknownError } from './orchestration.ts'

function urlOf(input: RequestInfo | URL): string {
  if (typeof input === 'string') {
    return input
  }
  return input instanceof URL ? input.toString() : input.url
}

function bodyTextOf(body: BodyInit | null | undefined): string {
  return typeof body === 'string' ? body : ''
}

describe('createIgnitionGatewayClient', () => {
  it('posts orchestrations to /data/e1-stacks/ais/invoke with X-CSRF-Token and connection headers', async () => {
    const calls: { url: string; headers: Headers; body: string }[] = []
    const mockFetch: typeof fetch = async (input, init) => {
      calls.push({
        url: urlOf(input),
        headers: new Headers(init?.headers),
        body: bodyTextOf(init?.body),
      })
      return new Response(JSON.stringify({ jde__status: 'SUCCESS', doco: '400125' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    const e1 = createIgnitionGatewayClient({
      connectionProfile: 'plant-prod',
      stationKey: 'line-01-hmi',
      csrfToken: 'csrf-abc-123',
      user: { userId: 'OP01', environment: 'JPD920' },
      fetch: mockFetch,
    })

    const reply = await e1.client.invoke('ORCH_P31114_WO_Complete', {
      inputs: [{ name: 'WO', value: '400125' }],
    })
    expect(reply).toEqual({ jde__status: 'SUCCESS', doco: '400125' })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe('/data/e1-stacks/ais/invoke')
    expect(calls[0]?.headers.get('X-CSRF-Token')).toBe('csrf-abc-123')
    expect(calls[0]?.headers.get('X-E1-Connection-Profile')).toBe('plant-prod')
    expect(calls[0]?.headers.get('X-E1-Station-Key')).toBe('line-01-hmi')
  })

  it('throws AisSessionExpiredError and invokes onSessionExpired on HTTP 444', async () => {
    let expiredCount = 0
    const mockFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ errorCode: 'SESSION_EXPIRED' }), { status: 444 })

    const e1 = createIgnitionGatewayClient({
      user: { userId: 'OP01' },
      fetch: mockFetch,
      onSessionExpired: () => {
        expiredCount += 1
      },
    })

    await expect(e1.client.invoke('ORCH_TEST', {})).rejects.toBeInstanceOf(AisSessionExpiredError)
    expect(expiredCount).toBe(1)
  })

  it('throws OutcomeUnknownError(dispatch: sent) on HTTP 5xx or dropped network sockets', async () => {
    const serverErrorFetch: typeof fetch = async () => new Response('Bad Gateway', { status: 502 })
    const e1ServerErr = createIgnitionGatewayClient({
      user: { userId: 'OP01' },
      fetch: serverErrorFetch,
    })
    await expect(e1ServerErr.client.invoke('ORCH_WRITE', {})).rejects.toBeInstanceOf(
      OutcomeUnknownError,
    )

    const dropFetch: typeof fetch = async () => {
      throw new TypeError('Failed to fetch')
    }
    const e1Drop = createIgnitionGatewayClient({ user: { userId: 'OP01' }, fetch: dropFetch })
    await expect(e1Drop.client.invoke('ORCH_WRITE', {})).rejects.toBeInstanceOf(OutcomeUnknownError)
  })

  it('supports inline kiosk re-authentication and Gateway health diagnostics', async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = urlOf(input)
      if (url.endsWith('/ais/reauth')) {
        return new Response(JSON.stringify({ userId: 'OP02', environment: 'JPD920' }), {
          status: 200,
        })
      }
      return new Response(
        JSON.stringify({
          ok: true,
          gatewayVersion: '8.3.1',
          aisReachable: true,
          sqliteReady: true,
          authMode: 'oidc',
        }),
        { status: 200 },
      )
    }

    const e1 = createIgnitionGatewayClient({
      user: { userId: 'OP01' },
      fetch: mockFetch,
    })
    const user = await e1.authenticateSession({ username: 'OP02', password: 'secret' })
    expect(user.userId).toBe('OP02')
    expect(e1.user.userId).toBe('OP02')

    const health = await e1.checkHealth()
    expect(health.ok).toBe(true)
    expect(health.aisReachable).toBe(true)
    expect(health.sqliteReady).toBe(true)
    expect(health.authMode).toBe('oidc')
  })
})
