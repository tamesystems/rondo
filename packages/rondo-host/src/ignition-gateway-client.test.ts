import { isJdeError } from '@tamesystems/jde-wire'
import { describe, expect, it, vi } from 'vite-plus/test'

import {
  AisSessionExpiredError,
  OutcomeUnknownError,
  createIgnitionGatewayClient,
  type IgnitionLockLease,
} from './index.ts'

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

  it('forwards active lease fencing headers/body on AIS invoke and fails closed not-sent on aborted or 409 LOCK_LOST leases', async () => {
    const controller = new AbortController()
    const activeLease: IgnitionLockLease = {
      lockName: 'e1-stacks.dispatch.wo:att-1',
      ownerId: 'sess-1::nonce-1',
      fenceToken: 'ft-abc-999',
      scopeKey: 'v2|mutation-checkpoint|wo|M30',
      attemptId: 'att-1',
      revision: 'rev-1',
      signal: controller.signal,
    }
    const calls: { headers: Headers; body: Record<string, unknown> }[] = []
    let nextStatus = 200
    let nextErrorCode = 'LOCK_LOST'
    const mockFetch: typeof fetch = async (_input, init) => {
      calls.push({
        headers: new Headers(init?.headers),
        body: JSON.parse(bodyTextOf(init?.body)) as Record<string, unknown>,
      })
      if (nextStatus === 409) {
        return new Response(
          JSON.stringify({ error: nextErrorCode, message: 'Lease expired on Gateway' }),
          { status: 409 },
        )
      }
      return new Response(JSON.stringify({ jde__status: 'SUCCESS' }), { status: 200 })
    }

    const e1 = createIgnitionGatewayClient({
      stationKey: 'line-01',
      user: { userId: 'OP01' },
      fetch: mockFetch,
    })

    await e1.client.invoke('ORCH_WO', { wo: '100' }, { fence: activeLease, mode: 'mutation' })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.headers.get('X-E1-Lock-Name')).toBe('e1-stacks.dispatch.wo:att-1')
    expect(calls[0]?.headers.get('X-E1-Lock-Owner')).toBe('sess-1::nonce-1')
    expect(calls[0]?.headers.get('X-E1-Lock-Fence')).toBe('ft-abc-999')
    expect(calls[0]?.headers.get('X-E1-Scope-Key')).toBe('v2|mutation-checkpoint|wo|M30')
    expect(calls[0]?.headers.get('X-E1-Attempt-Id')).toBe('att-1')
    expect(calls[0]?.headers.get('X-E1-Revision')).toBe('rev-1')
    expect(calls[0]?.body['lockFenceToken']).toBe('ft-abc-999')
    expect(calls[0]?.body['scopeKey']).toBe('v2|mutation-checkpoint|wo|M30')
    expect(calls[0]?.body['attemptId']).toBe('att-1')
    expect(calls[0]?.body['revision']).toBe('rev-1')
    expect(calls[0]?.body['mode']).toBe('mutation')

    nextStatus = 409
    nextErrorCode = 'LOCK_LOST'
    const serverDenied = await e1.client
      .invoke('ORCH_WO', { wo: '100' }, { fence: activeLease })
      .catch((e: unknown) => e)
    expect(serverDenied).toMatchObject({ dispatch: 'not-sent', domainCode: 'LOCK_LOST' })
    expect(isJdeError(serverDenied)).toBe(true)

    nextErrorCode = 'DISPATCH_ALREADY_ADMITTED'
    const dupDenied = await e1.client
      .invoke('ORCH_WO', { wo: '100' }, { fence: activeLease })
      .catch((e: unknown) => e)
    expect(dupDenied).toMatchObject({
      dispatch: 'not-sent',
      domainCode: 'DISPATCH_ALREADY_ADMITTED',
    })

    controller.abort(new Error('Renewal failed'))
    const preSendDenied = await e1.client
      .invoke('ORCH_WO', { wo: '100' }, { fence: activeLease })
      .catch((e: unknown) => e)
    expect(preSendDenied).toMatchObject({ dispatch: 'not-sent', domainCode: 'LOCK_LOST' })
    expect(calls).toHaveLength(3)
  })

  it('Round 4 P1-4: authenticateSession never inherits prior user roles when server reply omits role', async () => {
    const e1 = createIgnitionGatewayClient({
      stationKey: 'line-01',
      user: {
        userId: 'SUP1',
        environment: 'JDV920',
        role: 'SUPERVISOR',
        roles: ['SUPERVISOR', 'APPROVER'],
      },
      fetch: async () =>
        Response.json({
          authenticated: true,
          userId: 'OP2',
          environment: 'JDV920',
          role: '',
        }),
    })
    await e1.authenticateSession({
      username: 'OP2',
      password: 'secret',
      role: 'SPOOFED_ADMIN',
    })
    expect(e1.user.userId).toBe('OP2')
    expect(e1.user.role).toBeUndefined()
    expect(e1.user.roles).toBeUndefined()
  })

  it('Round 5 P1-2: acquireStationFence defers on blank Perspective token and discards stale responses after rotation', async () => {
    let token: string | undefined = ''
    let resolveFence!: (res: Response) => void
    const fetchSpy: typeof fetch = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFence = resolve
        }),
    )
    const e1 = createIgnitionGatewayClient({
      stationKey: 'line-01',
      user: { userId: 'OP1' },
      perspectiveSessionToken: () => token,
      fetch: fetchSpy,
    })

    // Blank Perspective token getter fails closed without calling Gateway (no servlet fallback).
    await expect(e1.acquireStationFence?.()).rejects.toThrow(/not ready/i)
    expect(fetchSpy).not.toHaveBeenCalled()

    // Rotation while acquireStationFence is in flight discards the stale response.
    token = 'tok-1'
    const inflight = e1.acquireStationFence?.()
    token = 'tok-2'
    resolveFence(
      Response.json({
        stationKey: 'line-01',
        sessionId: 'sess-1',
        generation: 7,
        updatedAtMs: Date.now(),
      }),
    )
    await expect(inflight).rejects.toThrow(/rotated/i)
    expect(e1.getStationFenceGeneration?.()).toBeUndefined()

    // Round 6 P1-2: Read-only AIS calls must NOT extend or revive an expired station fence TTL.
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-12-27T12:00:00Z'))
      const readClient = createIgnitionGatewayClient({
        stationKey: 'line-01',
        user: { userId: 'OP1' },
        perspectiveSessionToken: () => 'tok-ttl',
        fetch: async (input) => {
          let url = ''
          if (typeof input === 'string') {
            url = input
          } else if (input instanceof URL) {
            url = input.href
          } else {
            url = input.url
          }
          if (url.endsWith('/fence')) {
            return Response.json({
              stationKey: 'line-01',
              sessionId: 'sess-1',
              generation: 11,
              updatedAtMs: Date.now(),
            })
          }
          return Response.json({ ok: true })
        },
      })
      await readClient.acquireStationFence?.()
      expect(readClient.getStationFenceGeneration?.()).toBe(11)
      vi.advanceTimersByTime(60_000)
      await readClient.client.invoke('ORCH_LOOKUP', {}, { mode: 'read' })
      vi.advanceTimersByTime(35_000)
      // 95s since acquisition with only a read in between -> must be expired (> 90s)!
      expect(readClient.getStationFenceGeneration?.()).toBeUndefined()
      // Subsequent read must NOT revive the expired generation.
      await readClient.client.invoke('ORCH_LOOKUP', {}, { mode: 'read' })
      expect(readClient.getStationFenceGeneration?.()).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('Round 7 P1-2: read-only invokeWithFiles and delayed mutation responses do not extend replacement fence TTL', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-12-27T12:00:00Z'))
      let fenceGen = 20
      let releaseDelayedMutation: (() => void) | undefined
      const raceClient = createIgnitionGatewayClient({
        stationKey: 'line-01',
        user: { userId: 'OP1' },
        perspectiveSessionToken: () => 'tok-ttl-race',
        fetch: async (input) => {
          let url = ''
          if (typeof input === 'string') {
            url = input
          } else if (input instanceof URL) {
            url = input.href
          } else {
            url = input.url
          }
          if (url.endsWith('/fence')) {
            fenceGen += 1
            return Response.json({
              stationKey: 'line-01',
              sessionId: 'sess-1',
              generation: fenceGen,
              updatedAtMs: Date.now(),
            })
          }
          if (url.endsWith('/ais/invoke')) {
            await new Promise<void>((resolve) => {
              releaseDelayedMutation = resolve
            })
          }
          return Response.json({ ok: true })
        },
      })
      await raceClient.acquireStationFence?.()
      expect(raceClient.getStationFenceGeneration?.()).toBe(21)
      vi.advanceTimersByTime(60_000)
      await raceClient.client.invokeWithFiles?.('ORCH_DOWNLOAD', {}, null, {
        mode: 'read',
        isDownload: true,
      })
      vi.advanceTimersByTime(35_000)
      expect(raceClient.getStationFenceGeneration?.()).toBeUndefined()

      await raceClient.acquireStationFence?.()
      expect(raceClient.getStationFenceGeneration?.()).toBe(22)
      const delayedMutation = raceClient.client.invoke('ORCH_WRITE', {}, { mode: 'mutation' })
      await raceClient.acquireStationFence?.()
      expect(raceClient.getStationFenceGeneration?.()).toBe(23)
      vi.advanceTimersByTime(60_000)
      releaseDelayedMutation?.()
      await delayedMutation
      vi.advanceTimersByTime(35_000)
      expect(raceClient.getStationFenceGeneration?.()).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('Round 8 P1-3: delayed STALE_FENCE_TOKEN and out-of-order acquire replies do not clobber newer fence generations', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-12-27T12:00:00Z'))
      let releaseStaleConflict: (() => void) | undefined
      let releaseOldAcquire: (() => void) | undefined
      let acquireCalls = 0
      const guardClient = createIgnitionGatewayClient({
        stationKey: 'line-01',
        user: { userId: 'OP1' },
        perspectiveSessionToken: () => 'tok-guard',
        fetch: async (input) => {
          let url = ''
          if (typeof input === 'string') {
            url = input
          } else if (input instanceof URL) {
            url = input.href
          } else {
            url = input.url
          }
          if (url.endsWith('/fence')) {
            acquireCalls += 1
            if (acquireCalls === 1) {
              return Response.json({
                stationKey: 'line-01',
                sessionId: 'sess-1',
                generation: 30,
                updatedAtMs: Date.now(),
              })
            }
            if (acquireCalls === 2) {
              await new Promise<void>((resolve) => {
                releaseOldAcquire = resolve
              })
              return Response.json({
                stationKey: 'line-01',
                sessionId: 'sess-1',
                generation: 31,
                updatedAtMs: Date.now(),
              })
            }
            return Response.json({
              stationKey: 'line-01',
              sessionId: 'sess-1',
              generation: 32,
              updatedAtMs: Date.now(),
            })
          }
          await new Promise<void>((resolve) => {
            releaseStaleConflict = resolve
          })
          return Response.json(
            { error: 'STALE_FENCE_TOKEN', message: 'Old fence expired.' },
            { status: 409 },
          )
        },
      })
      await guardClient.acquireStationFence?.()
      expect(guardClient.getStationFenceGeneration?.()).toBe(30)
      const staleReq = guardClient.client.invoke('ORCH_WRITE', {}, { mode: 'mutation' })
      const slowOldAcquire = guardClient.acquireStationFence?.()
      await guardClient.acquireStationFence?.()
      expect(guardClient.getStationFenceGeneration?.()).toBe(32)
      releaseStaleConflict?.()
      await expect(staleReq).rejects.toThrow(/old fence expired/i)
      expect(guardClient.getStationFenceGeneration?.()).toBe(32)
      releaseOldAcquire?.()
      await expect(slowOldAcquire).rejects.toThrow(/out-of-order/i)
      expect(guardClient.getStationFenceGeneration?.()).toBe(32)
    } finally {
      vi.useRealTimers()
    }
  })

  it('Round 10 P1-4: reauthenticate keeps roles unset for wildcard *ALL while binding concrete scalar roles', async () => {
    let returnedRole = '*ALL'
    const gw = createIgnitionGatewayClient({
      stationKey: 'line-01',
      user: { userId: 'OP1', environment: 'JDV920', role: 'OLD_ROLE', roles: ['OLD_ROLE'] },
      perspectiveSessionToken: () => 'tok-reauth-role',
      fetch: async () =>
        Response.json({
          userId: 'OP1',
          environment: 'JDV920',
          role: returnedRole,
        }),
    })
    const allUser = await gw.authenticateSession({ username: 'OP1', password: 'pw' })
    expect(allUser.role).toBe('*ALL')
    expect(allUser.roles).toBeUndefined()

    returnedRole = 'SHOP_FLOOR'
    const concreteUser = await gw.authenticateSession({ username: 'OP1', password: 'pw' })
    expect(concreteUser.role).toBe('SHOP_FLOOR')
    expect(concreteUser.roles).toEqual(['SHOP_FLOOR'])
  })
})
