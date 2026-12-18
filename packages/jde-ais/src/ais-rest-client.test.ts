import { JdeConfigurationError } from '@tamesystems/jde-wire'
import { describe, expect, expectTypeOf, it, vi } from 'vite-plus/test'

import {
  AisAuthError,
  AisSessionExpiredError,
  connectAisRest,
  createAisRestClient,
  createLatestTracker,
  createResourceCache,
  describeError,
  errorMessage,
  isAisSessionExpiredError,
  isOrchestrationTimeoutError,
  isOutcomeUnknownError,
  isValidE1AppId,
  isValidE1FormId,
  isValidE1Version,
  observeEnterpriseOneExpiry,
  OrchestrationTimeoutError,
  outcomeUnknown,
  OutcomeUnknownError,
  parseResponse,
  sendAisJsonRequest,
  validateE1AppLaunch,
  validateE1UbeLaunch,
  validateFastPathCommand,
  withDeadline,
  withTimeout,
  wrapOrchestrationClient,
  type AbortSignalLike,
  type AisTokenSession,
  type FetchInitLike,
  type FetchLike,
  type FetchResponseLike,
  type OrchestrationClient,
} from './index.ts'

function jsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): FetchResponseLike {
  const text = typeof body === 'string' ? body : JSON.stringify(body)
  const lowerHeaders = new Map(
    Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]),
  )
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    headers: {
      get: (name: string) => lowerHeaders.get(name.toLowerCase()) ?? null,
    },
    text: async () => text,
    arrayBuffer: async () => new TextEncoder().encode(text).buffer,
  }
}

const SAMPLE_SESSION: AisTokenSession = {
  version: 1,
  endpoint: 'https://ais.example.com/jderest',
  deviceName: 'scanner-01',
  token: 'tok-123',
  user: { userId: 'JDE_OP', environment: 'JDV920', role: '*ALL' },
}

describe('createAisRestClient & connectAisRest', () => {
  it('uses the effective REST root for the target identity', async () => {
    const urls: string[] = []
    for (const baseUrl of ['https://ais.example', 'https://ais.example/jderest']) {
      const connection = connectAisRest({
        baseUrl,
        auth: { mode: 'token', session: SAMPLE_SESSION },
        fetch: async (url) => {
          urls.push(url)
          return jsonResponse({})
        },
      })
      await connection.client.invoke('POST', {})
      expect(connection.targetIdentity).toBe('ais:https://ais.example/jderest')
    }
    expect(urls).toEqual(Array(2).fill('https://ais.example/jderest/orchestrator/POST'))
  })

  it('closes the handoff when file bytes resolve after the REST deadline', async () => {
    vi.useFakeTimers()
    try {
      const bytes = Promise.withResolvers<Uint8Array>()
      const fetch = vi.fn(async () => jsonResponse({}))
      const beforeSend = vi.fn()
      const client = createAisRestClient({
        auth: { mode: 'token', session: SAMPLE_SESSION },
        timeoutMs: 10,
        fetch,
      })
      const pending = client.invokeWithFiles!(
        'POST',
        {},
        [{ name: 'upload.txt', bytes: () => bytes.promise }],
        { beforeSend },
      ).catch((error) => error)
      await vi.advanceTimersByTimeAsync(10)
      const error = await pending
      bytes.resolve(new Uint8Array([1]))
      await vi.advanceTimersByTimeAsync(0)
      expect(fetch).not.toHaveBeenCalled()
      expect(beforeSend).not.toHaveBeenCalled()
      expect(error).toMatchObject({ code: 'network', dispatch: 'not-sent' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('bounds a bearer provider that never settles', async () => {
    vi.useFakeTimers()
    try {
      const fetch = vi.fn(async () => jsonResponse({}))
      const client = createAisRestClient({
        baseUrl: SAMPLE_SESSION.endpoint,
        auth: {
          mode: 'bearer',
          user: SAMPLE_SESSION.user,
          getAccessToken: () => new Promise<string>(() => {}),
        },
        timeoutMs: 10,
        fetch,
      })
      const rejected = vi.fn()
      void client.invoke('POST', {}).catch(rejected)
      await vi.advanceTimersByTimeAsync(10)
      expect(rejected).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'network', dispatch: 'not-sent' }),
      )
      expect(fetch).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it.each(['network', 'expired'] as const)(
    'preserves bearer %s failures before dispatch',
    async (code) => {
      const providerError =
        code === 'network'
          ? new AisAuthError(code, 'offline', { dispatch: 'sent', status: 503 })
          : new AisSessionExpiredError('refresh expired', 400)
      const fetch = vi.fn(async () => jsonResponse({}))
      const observed = vi.fn()
      const onSessionExpired = vi.fn()
      const e1 = observeEnterpriseOneExpiry(
        connectAisRest({
          baseUrl: SAMPLE_SESSION.endpoint,
          auth: {
            mode: 'bearer',
            user: SAMPLE_SESSION.user,
            getAccessToken: async () => {
              throw providerError
            },
          },
          fetch,
          onSessionExpired,
        }),
        observed,
      )
      const error = await e1.client.invoke('POST', {}).catch((e) => e)
      expect(error).toMatchObject({ code, dispatch: 'not-sent', status: providerError.status })
      expect(fetch).not.toHaveBeenCalled()
      expect(observed).toHaveBeenCalledTimes(code === 'expired' ? 1 : 0)
      expect(onSessionExpired).toHaveBeenCalledTimes(code === 'expired' ? 1 : 0)
      if (code === 'expired') {
        expect(error).toBeInstanceOf(AisSessionExpiredError)
        expect(observed).toHaveBeenCalledWith(error)
      }
    },
  )

  it.each(['rest', 'wrapper', 'json'])(
    'keeps sent expiry when a %s observer throws',
    async (kind) => {
      const observer = vi.fn(() => {
        throw new JdeConfigurationError('observer failed')
      })
      const fetch = async () => jsonResponse({ message: 'Invalid Token' })
      const e1 = connectAisRest({
        auth: { mode: 'token', session: SAMPLE_SESSION },
        onSessionExpired: kind === 'rest' ? observer : undefined,
        fetch,
      })
      const request =
        kind === 'json'
          ? sendAisJsonRequest({
              url: SAMPLE_SESSION.endpoint,
              label: 'POST',
              fetch,
              onSessionExpired: observer,
            })
          : (kind === 'wrapper' ? observeEnterpriseOneExpiry(e1, observer) : e1).client.invoke(
              'POST',
              {},
            )
      await expect(request).rejects.toMatchObject({
        code: 'expired',
        dispatch: 'sent',
        status: 200,
      })
      expect(observer).toHaveBeenCalledTimes(1)
    },
  )

  it('invokes orchestrations with token auth fields and parses JSON', async () => {
    const calls: { url: string; init: FetchInitLike | undefined }[] = []
    const fetchMock: FetchLike = async (url, init) => {
      calls.push({ url, init })
      return jsonResponse({ jde__status: 'SUCCESS', ok: true })
    }
    const e1 = connectAisRest({
      auth: { mode: 'token', session: SAMPLE_SESSION },
      fetch: fetchMock,
    })

    const reply = await e1.client.invoke('ORCH_TEST', { inputs: [{ name: 'A', value: '1' }] })
    expect(reply).toEqual({ jde__status: 'SUCCESS', ok: true })
    expect(e1.user.userId).toBe('JDE_OP')
    expect(calls[0]?.url).toBe('https://ais.example.com/jderest/orchestrator/ORCH_TEST')
    const sentBody = JSON.parse(String(calls[0]?.init?.body))
    expect(sentBody).toMatchObject({
      token: 'tok-123',
      deviceName: 'scanner-01',
      inputs: [{ name: 'A', value: '1' }],
    })
  })

  it('supports v3 orchestration version and Bearer auth header', async () => {
    let seenAuth = ''
    let seenUrl = ''
    const client = createAisRestClient({
      baseUrl: 'https://ais.example.com',
      orchestrationVersion: 'v3',
      auth: {
        mode: 'bearer',
        getAccessToken: async () => 'jwt-abc',
        user: { userId: 'SSO_USER' },
        deviceName: 'ios-1',
        environment: 'JPD920',
      },
      fetch: async (url, init) => {
        seenUrl = url
        const headers = init?.headers as Record<string, string>
        seenAuth = headers['Authorization'] ?? ''
        return jsonResponse({ jde__status: 'SUCCESS' })
      },
    })

    await client.invoke('ORCH_V3', { item: '100' })
    expect(seenUrl).toBe('https://ais.example.com/jderest/v3/orchestrator/ORCH_V3')
    expect(seenAuth).toBe('Bearer jwt-abc')
  })

  it('throws AisSessionExpiredError (not OutcomeUnknownError) on HTTP 444 and invalid-token body', async () => {
    const expiredEvents: AisSessionExpiredError[] = []
    const client444 = createAisRestClient({
      auth: { mode: 'token', session: SAMPLE_SESSION },
      onSessionExpired: (err) => expiredEvents.push(err),
      fetch: async () => jsonResponse({ message: 'Token expired' }, 444),
    })

    const err444 = await client444.invoke('ORCH_A', {}).catch((e: unknown) => e)
    expect(isAisSessionExpiredError(err444)).toBe(true)
    expect(isOutcomeUnknownError(err444)).toBe(false)
    expect(expiredEvents).toHaveLength(1)

    const clientBody = createAisRestClient({
      auth: { mode: 'token', session: SAMPLE_SESSION },
      fetch: async () => jsonResponse({ message: 'Invalid Token' }, 200),
    })
    const errBody = await clientBody.invoke('ORCH_A', {}).catch((e: unknown) => e)
    expect(isAisSessionExpiredError(errBody)).toBe(true)
    expect(isOutcomeUnknownError(errBody)).toBe(false)
  })

  it('throws OutcomeUnknownError on HTTP 5xx, network drop, invalid JSON, and timeout', async () => {
    const client500 = createAisRestClient({
      auth: { mode: 'token', session: SAMPLE_SESSION },
      fetch: async () => jsonResponse('gateway fail', 502),
    })
    expect(isOutcomeUnknownError(await client500.invoke('ORCH_500', {}).catch((e) => e))).toBe(true)

    const clientDrop = createAisRestClient({
      auth: { mode: 'token', session: SAMPLE_SESSION },
      fetch: async () => {
        throw new TypeError('socket hang up')
      },
    })
    expect(isOutcomeUnknownError(await clientDrop.invoke('ORCH_DROP', {}).catch((e) => e))).toBe(
      true,
    )

    const clientBadJson = createAisRestClient({
      auth: { mode: 'token', session: SAMPLE_SESSION },
      fetch: async () => jsonResponse('{not-json', 200),
    })
    expect(isOutcomeUnknownError(await clientBadJson.invoke('ORCH_BAD', {}).catch((e) => e))).toBe(
      true,
    )

    const clientSlow = createAisRestClient({
      auth: { mode: 'token', session: SAMPLE_SESSION },
      timeoutMs: 15,
      fetch: () => new Promise<FetchResponseLike>(() => undefined),
    })
    const timeoutErr = await clientSlow.invoke('ORCH_SLOW', {}).catch((e: unknown) => e)
    expect(isOrchestrationTimeoutError(timeoutErr)).toBe(true)
    expect(isOutcomeUnknownError(timeoutErr)).toBe(true)
  })

  it('supports binary downloads, multipart uploads, discover, capabilities, and observeEnterpriseOneExpiry', async () => {
    const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46])
    let observedExpired = 0
    const e1 = observeEnterpriseOneExpiry(
      connectAisRest({
        auth: { mode: 'token', session: SAMPLE_SESSION },
        fetch: async (url) => {
          if (url.endsWith('/discover')) {
            return jsonResponse({
              orchestrations: [{ name: 'ORCH_1', description: 'Demo', inputs: [] }],
            })
          }
          if (url.includes('/defaultconfig')) {
            return jsonResponse({ aisVersion: '9.2.8', capabilityList: [{ name: 'orchestrator' }] })
          }
          if (url.endsWith('/file/download')) {
            return {
              ok: true,
              status: 200,
              statusText: 'OK',
              headers: {
                get: (name: string) => {
                  if (name.toLowerCase() === 'content-type') {
                    return 'application/pdf'
                  }
                  if (name.toLowerCase() === 'content-disposition') {
                    return 'attachment; filename="report.pdf"'
                  }
                  return null
                },
              },
              text: async () => '',
              arrayBuffer: async () => bytes.buffer,
            }
          }
          if (url.endsWith('/orchestrator/EXPIRE_ME')) {
            return jsonResponse({ message: 'Expired' }, 444)
          }
          return jsonResponse({ uploaded: true })
        },
      }),
      () => {
        observedExpired += 1
      },
    )

    const discovered = await e1.client.discover?.()
    expect(discovered?.[0]?.name).toBe('ORCH_1')

    const caps = await e1.client.capabilities?.()
    expect(caps?.aisVersion).toBe('9.2.8')
    expect(caps?.capabilities).toEqual(['orchestrator'])

    const bin = (await e1.client.callAISService?.(
      '/file/download.ais',
      { sequence: 1 },
      { responseType: 'binary' },
    )) as { bytes: Uint8Array; mimeType: string; fileName: string }
    expect(bin.mimeType).toBe('application/pdf')
    expect(bin.fileName).toBe('report.pdf')
    expect(Array.from(bin.bytes)).toEqual([0x25, 0x50, 0x44, 0x46])

    const upload = await e1.client.invokeWithFiles?.('ORCH_UPLOAD', { key: '1' }, [
      { name: 'photo.jpg', type: 'image/jpeg', bytes },
    ])
    expect(upload).toEqual({ uploaded: true })

    await expect(e1.client.invoke('EXPIRE_ME', {})).rejects.toBeInstanceOf(AisSessionExpiredError)
    expect(observedExpired).toBe(1)
  })
})

describe('sendAisJsonRequest & middleware & helpers', () => {
  it('handles JSON success, 444/SESSION_EXPIRED, and 5xx OutcomeUnknownError', async () => {
    const ok = await sendAisJsonRequest({
      url: 'https://ais.example.com/jderest/v2/test',
      label: 'test',
      body: { ping: true },
      fetch: async () => jsonResponse({ pong: true }),
    })
    expect(ok).toEqual({ pong: true })

    let expiredCalls = 0
    await expect(
      sendAisJsonRequest({
        url: 'https://ais.example.com/jderest/v2/test',
        label: 'test',
        onSessionExpired: () => {
          expiredCalls += 1
        },
        fetch: async () => jsonResponse({ errorCode: 'SESSION_EXPIRED' }, 200),
      }),
    ).rejects.toBeInstanceOf(AisSessionExpiredError)
    expect(expiredCalls).toBe(1)

    await expect(
      sendAisJsonRequest({
        url: 'https://ais.example.com/jderest/v2/test',
        label: 'test',
        fetch: async () => jsonResponse({}, 503),
      }),
    ).rejects.toBeInstanceOf(OutcomeUnknownError)
  })

  it('forwards prototype capabilities and methods with their original receiver', async () => {
    class Client {
      #active = true as const
      get supportsDispatchBarrier() {
        return this.#active
      }
      get supportsResponseByteLimit() {
        return this.#active
      }
      get supportsOrchestrationVersion() {
        return this.#active
      }
      async invoke() {
        return this.#active
      }
      async callAISService() {
        return this.#active
      }
      async discover() {
        expect(this.#active).toBe(true)
        return []
      }
      async capabilities() {
        return { capabilities: this.#active ? ['v3'] : [] }
      }
      async invokeWithFiles() {
        return this.#active
      }
    }
    const wrapped = wrapOrchestrationClient(new Client(), (_call, next) => next())
    expect(wrapped.supportsDispatchBarrier).toBe(true)
    expect(wrapped.supportsResponseByteLimit).toBe(true)
    expect(wrapped.supportsOrchestrationVersion).toBe(true)
    expect(await wrapped.invoke('POST', {})).toBe(true)
    expect(await wrapped.callAISService?.('GET', {})).toBe(true)
    expect(await wrapped.discover?.()).toEqual([])
    expect(await wrapped.capabilities?.()).toEqual({ capabilities: ['v3'] })
    expect(await wrapped.invokeWithFiles?.('POST', {}, null)).toBe(true)
  })

  it('wraps both invoke and callAISService via wrapOrchestrationClient', async () => {
    const seen: string[] = []
    const base: OrchestrationClient = {
      invoke: async (name) => ({ invoked: name }),
      callAISService: async (service) => ({ service }),
    }
    const wrapped = wrapOrchestrationClient(base, (ctx, next) => {
      seen.push(`${ctx.kind}:${ctx.target}`)
      return next()
    })

    expect(await wrapped.invoke('O1', {})).toEqual({ invoked: 'O1' })
    expect(await wrapped.callAISService?.('/dataservice.ais', {})).toEqual({
      service: '/dataservice.ais',
    })
    expect(seen).toEqual(['orchestration:O1', 'service:/dataservice.ais'])
  })

  it('supports withDeadline, withTimeout, parseResponse, resource cache, and latest tracker', async () => {
    await expect(
      withDeadline(new Promise(() => undefined), 10, () => new Error('custom expiry')),
    ).rejects.toThrow('custom expiry')
    await expect(withTimeout(new Promise(() => undefined), 'ORCH_X', 10)).rejects.toBeInstanceOf(
      OrchestrationTimeoutError,
    )
    expect(parseResponse('{"a":1}')).toEqual({ a: 1 })
    expect(outcomeUnknown('Dropped.').message).toContain('EnterpriseOne')

    const tracker = createLatestTracker()
    const t1 = tracker.begin()
    expect(tracker.isCurrent(t1)).toBe(true)
    const t2 = tracker.begin()
    expect(tracker.isCurrent(t1)).toBe(false)
    expect(tracker.isCurrent(t2)).toBe(true)
    tracker.cancel()
    expect(tracker.isCurrent(t2)).toBe(false)

    const cache = createResourceCache({ maxEntries: 2 })
    let loads = 0
    const [r1, r2] = await Promise.all([
      cache.load('udc:41/L', async () => {
        loads += 1
        return 'ok'
      }),
      cache.load('udc:41/L', async () => {
        loads += 1
        return 'ok'
      }),
    ])
    expect(r1).toBe('ok')
    expect(r2).toBe('ok')
    expect(loads).toBe(1)
    cache.set('udc:41/S', 's')
    cache.set('other:1', 'o')
    expect(cache.size()).toBe(2)
    cache.invalidate('udc:')
    expect(cache.has('udc:41/S')).toBe(false)
    cache.clear()
    expect(cache.size()).toBe(0)
  })

  it('validates E1 app/UBE/fast-path identifiers and formats errors safely', () => {
    expect(isValidE1AppId('P4210')).toBe(true)
    expect(isValidE1FormId('W4210E')).toBe(true)
    expect(isValidE1Version('ZJDE0001')).toBe(true)
    expect(validateE1AppLaunch({ appId: 'P4210', formId: 'W4210E', version: 'ZJDE0001' })).toBe(
      undefined,
    )
    expect(validateE1AppLaunch({ appId: 'bad id!', formId: 'W4210E' })).toBeDefined()
    expect(validateE1UbeLaunch({ ubeId: 'R014021', version: 'XJDE0001' })).toBe(undefined)
    expect(validateE1UbeLaunch({ ubeId: '123INVALID' })).toBeDefined()
    expect(validateFastPathCommand('P4210')).toBe(undefined)
    expect(validateFastPathCommand('bad;cmd')).toBeDefined()

    expect(errorMessage(new Error('boom'))).toBe('boom')
    expect(errorMessage(null)).toBe('Unknown error')
    expect(describeError(new TypeError('bad input'))).toBe('TypeError: bad input')
  })

  it('accepts standard browser/Node fetch and AbortSignal structurally', () => {
    expectTypeOf<typeof globalThis.fetch>().toExtend<FetchLike>()
    const ac = new AbortController()
    expectTypeOf(ac.signal).toExtend<AbortSignalLike>()
  })
})
