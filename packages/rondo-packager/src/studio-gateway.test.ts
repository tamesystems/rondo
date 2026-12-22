import { describe, expect, it } from 'vite-plus/test'

import { createStudioGatewayHandler, type StudioGatewayAuditRecord } from './studio-gateway.ts'
import { parseStudioGatewayEnv, studioGatewayPlugin } from './vite.ts'

describe('same-origin Studio Gateway middleware', () => {
  it('enforces route allowlisting, DV write gating, server-side cookie affinity, and body-free audit logs', async () => {
    const audits: StudioGatewayAuditRecord[] = []
    const upstreamCookies: (string | undefined)[] = []
    const upstreamEncodings: (string | undefined)[] = []

    const fakeFetch: typeof globalThis.fetch = async (input, init) => {
      let url: string
      if (typeof input === 'string') {
        url = input
      } else if (input instanceof URL) {
        url = input.href
      } else {
        url = input.url
      }
      const hdrs = (init?.headers ?? {}) as Record<string, string>
      upstreamCookies.push(hdrs['Cookie'])
      upstreamEncodings.push(hdrs['Accept-Encoding'])
      if (url.endsWith('/jderest/studio/login')) {
        return new Response(
          JSON.stringify({ userAuthorized: true, token: 'SECRET_TOK', environment: 'JDV920' }),
          {
            status: 200,
            headers: { 'set-cookie': 'JSESSIONID=SRV_COOKIE_123; Path=/; HttpOnly' },
          },
        )
      }
      return new Response(JSON.stringify({ version: '9.2.26.2' }), { status: 200 })
    }

    // Read-only / non-DV environment blocks write routes
    const pdGateway = createStudioGatewayHandler({
      upstreamBaseUrl: 'http://localhost:7077',
      allowInsecureHttp: true,
      environment: 'JPD920',
      allowWrites: true,
      fetch: fakeFetch,
      onAudit: (rec) => audits.push(rec),
    })

    const blockedWrite = await pdGateway.handle({
      method: 'POST',
      url: '/api/studio/jderest/studio/udo/save/ORCH',
      headers: { 'jde-user-name': 'JDE' },
      body: '{"secret":"do_not_log"}',
    })
    expect(blockedWrite.status).toBe(403)

    const blockedUnknown = await pdGateway.handle({
      method: 'POST',
      url: '/api/studio/jderest/studio/udo/delete/ORCH/ORCH_1',
      headers: { 'jde-user-name': 'JDE' },
    })
    expect(blockedUnknown.status).toBe(403)

    // DV environment allows writes and keeps JSESSIONID cookie server-side
    const dvGateway = createStudioGatewayHandler({
      upstreamBaseUrl: 'http://localhost:7077',
      allowInsecureHttp: true,
      environment: 'JDV920',
      allowWrites: true,
      fetch: fakeFetch,
      onAudit: (rec) => audits.push(rec),
    })

    const loginRes = await dvGateway.handle({
      method: 'POST',
      url: '/api/studio/jderest/studio/login',
      headers: { 'jde-user-name': 'JDE', 'content-type': 'application/json' },
      body: '{"username":"JDE","password":"TOP_SECRET_PASSWORD"}',
    })
    expect(loginRes.status).toBe(200)
    expect(loginRes.headers['x-e1-request-id']).toBeTruthy()
    // Response never forwards raw Set-Cookie to browser
    expect(loginRes.headers['set-cookie']).toBeUndefined()

    const saveRes = await dvGateway.handle({
      method: 'POST',
      url: '/api/studio/jderest/studio/udo/save/ORCH',
      headers: { 'jde-user-name': 'JDE', 'jde-ais-auth': 'SECRET_TOK' },
      body: '{"omwObjectName":"ORCH_1"}',
    })
    expect(saveRes.status).toBe(200)
    expect(upstreamCookies[1]).toBe('JSESSIONID=SRV_COOKIE_123')
    expect(upstreamEncodings).toEqual(['identity', 'identity'])

    // Audit records never contain passwords, tokens, cookies, or wire bodies
    const serializedAudits = JSON.stringify(audits)
    expect(serializedAudits).not.toContain('TOP_SECRET_PASSWORD')
    expect(serializedAudits).not.toContain('SECRET_TOK')
    expect(serializedAudits).not.toContain('SRV_COOKIE_123')
    expect(serializedAudits).not.toContain('do_not_log')
    expect(audits.some((a) => a.writeOperation && a.status === 200)).toBe(true)
  })

  it('parses E1_STUDIO_* env settings and configures both dev and preview Vite servers', () => {
    expect(parseStudioGatewayEnv({})).toBeUndefined()
    const opts = parseStudioGatewayEnv({
      E1_STUDIO_URL: 'https://ais.dv.example.com',
      E1_STUDIO_ENV: 'JDV920',
      E1_STUDIO_ALLOW_WRITES: 'true',
    })
    expect(opts).toEqual({
      upstreamBaseUrl: 'https://ais.dv.example.com',
      environment: 'JDV920',
      mountPath: '/api/studio',
      allowWrites: true,
      allowInsecureHttp: false,
    })
    const plugin = studioGatewayPlugin(opts!)
    expect(plugin.name).toBe('e1-pages:studio-gateway')
    expect(typeof plugin.configureServer).toBe('function')
    expect(typeof plugin.configurePreviewServer).toBe('function')
  })
})

it('never infers a writable environment from the gateway URL or write flag', () => {
  expect(
    parseStudioGatewayEnv({ AIS_URL: 'https://ais.example.com', E1_STUDIO_ALLOW_WRITES: 'true' }),
  ).toMatchObject({ environment: '', allowWrites: false })
})

it.each([undefined, ' ', 'JPD920', 'JDV920'])(
  'checks the gateway login environment %j before dispatch',
  async (environment) => {
    const paths: string[] = []
    const gateway = createStudioGatewayHandler({
      upstreamBaseUrl: 'https://ais.example.com',
      environment: 'JDV920',
      allowWrites: true,
      devAuth: { username: 'BA', password: 'mock' },
      fetch: async (url) => {
        paths.push(url instanceof Request ? url.url : url.toString())
        return Response.json({ token: 'mock', environment })
      },
    })
    const status = await gateway.handle({ method: 'GET', url: '/api/studio/__status', headers: {} })
    expect(typeof status.body).toBe('string')
    expect(JSON.parse(status.body as string)).toMatchObject({
      writesAllowed: environment === 'JDV920',
    })
    const request = { method: 'POST', url: '/api/studio/jderest/studio/udo/save/ORCH', headers: {} }
    expect((await gateway.handle(request)).status).toBe(environment === 'JDV920' ? 200 : 403)
    expect(paths.filter((path) => path.includes('/save/'))).toHaveLength(
      environment === 'JDV920' ? 1 : 0,
    )
    expect(
      (await gateway.handle({ ...request, headers: { 'jde-ais-auth': 'unconfirmed' } })).status,
    ).toBe(403)
  },
)

function requestUrlOf(input: string | Request | URL): string {
  if (typeof input === 'string') {
    return input
  }
  return input instanceof URL ? input.href : input.url
}

describe('Wave A9-1b Studio Gateway execute class, workflow routes, and binary ZIP preservation', () => {
  it('treats /jderest/studio/client/orchestrator/ as execute (requires writesAllowed + confirmed env + zero 444 replay)', async () => {
    const audits: StudioGatewayAuditRecord[] = []
    let executeCalls = 0
    const fetch444: typeof globalThis.fetch = async (input) => {
      if (requestUrlOf(input).endsWith('/jderest/studio/login')) {
        return Response.json({ token: 'DV_TOK', environment: 'JDV920' })
      }
      executeCalls += 1
      return new Response(JSON.stringify({ message: 'session expired' }), { status: 444 })
    }

    // Blocked when allowWrites is false (even in JDV920)
    const readOnlyDv = createStudioGatewayHandler({
      upstreamBaseUrl: 'https://ais.example.com',
      environment: 'JDV920',
      allowWrites: false,
      devAuth: { username: 'BA', password: 'mock' },
      fetch: fetch444,
      onAudit: (r) => audits.push(r),
    })
    const blockedReadOnly = await readOnlyDv.handle({
      method: 'POST',
      url: '/api/studio/jderest/studio/client/orchestrator/ORCH_1',
      headers: {},
    })
    expect(blockedReadOnly.status).toBe(403)
    expect(executeCalls).toBe(0)

    // Blocked in PD even when allowWrites is true
    const pdGateway = createStudioGatewayHandler({
      upstreamBaseUrl: 'https://ais.example.com',
      environment: 'JPD920',
      allowWrites: true,
      devAuth: { username: 'BA', password: 'mock' },
      fetch: fetch444,
      onAudit: (r) => audits.push(r),
    })
    expect(
      (
        await pdGateway.handle({
          method: 'POST',
          url: '/api/studio/jderest/studio/client/orchestrator/ORCH_1',
          headers: {},
        })
      ).status,
    ).toBe(403)
    expect(executeCalls).toBe(0)

    // Blocked when caller token is unconfirmed
    const dvGateway = createStudioGatewayHandler({
      upstreamBaseUrl: 'https://ais.example.com',
      environment: 'JDV920',
      allowWrites: true,
      devAuth: { username: 'BA', password: 'mock' },
      fetch: fetch444,
      onAudit: (r) => audits.push(r),
    })
    expect(
      (
        await dvGateway.handle({
          method: 'POST',
          url: '/api/studio/jderest/studio/client/orchestrator/ORCH_1',
          headers: { 'jde-ais-auth': 'UNCONFIRMED_TOK' },
        })
      ).status,
    ).toBe(403)
    expect(executeCalls).toBe(0)

    // Confirmed DV session dispatches ONCE and NEVER auto-replays on HTTP 444
    const res444 = await dvGateway.handle({
      method: 'POST',
      url: '/api/studio/jderest/studio/client/orchestrator/ORCH_1',
      headers: {},
      body: '{}',
    })
    expect(res444.status).toBe(444)
    expect(executeCalls).toBe(1)
    expect(
      audits.some((a) => a.upstreamPath.includes('/client/orchestrator/') && a.writeOperation),
    ).toBe(true)
  })

  it('allowlists workflow create/activate/deactivate in confirmed DV and blocks them in PD', async () => {
    const dvGateway = createStudioGatewayHandler({
      upstreamBaseUrl: 'https://ais.example.com',
      environment: 'JDV920',
      allowWrites: true,
      devAuth: { username: 'BA', password: 'mock' },
      fetch: async (input) => {
        if (requestUrlOf(input).endsWith('/jderest/studio/login')) {
          return Response.json({ token: 'DV_TOK', environment: 'JDV920' })
        }
        return Response.json({ success: true })
      },
    })
    const pdGateway = createStudioGatewayHandler({
      upstreamBaseUrl: 'https://ais.example.com',
      environment: 'JPD920',
      allowWrites: true,
      devAuth: { username: 'BA', password: 'mock' },
      fetch: async () => Response.json({ success: true }),
    })

    for (const path of [
      '/api/studio/jderest/studio/workflow/create',
      '/api/studio/jderest/studio/workflow/activate',
      '/api/studio/jderest/studio/workflow/deactivate',
    ]) {
      expect(
        (await dvGateway.handle({ method: 'POST', url: path, headers: {}, body: '{}' })).status,
      ).toBe(200)
      expect(
        (await pdGateway.handle({ method: 'POST', url: path, headers: {}, body: '{}' })).status,
      ).toBe(403)
    }
  })

  it('forwards binary ZIP export responses as raw bytes without UTF-8 corruption', async () => {
    const rawZipBytes = Uint8Array.from([
      0x50, 0x4b, 0x03, 0x04, 0xff, 0x00, 0x80, 0xfe, 0x14, 0x00,
    ])
    const dvGateway = createStudioGatewayHandler({
      upstreamBaseUrl: 'https://ais.example.com',
      environment: 'JDV920',
      allowWrites: true,
      devAuth: { username: 'BA', password: 'mock' },
      fetch: async (input) => {
        if (requestUrlOf(input).endsWith('/jderest/studio/login')) {
          return Response.json({ token: 'DV_TOK', environment: 'JDV920' })
        }
        return new Response(rawZipBytes, {
          status: 200,
          headers: {
            'content-type': 'application/zip',
            'content-disposition': 'attachment; filename="ORCH_1.zip"',
          },
        })
      },
    })

    const res = await dvGateway.handle({
      method: 'POST',
      url: '/api/studio/jderest/studio/importexport/export/ORCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ objects: ['ORCH_1'] }),
    })
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toBe('application/zip')
    expect(res.headers['content-disposition']).toBe('attachment; filename="ORCH_1.zip"')
    expect(res.body).toBeInstanceOf(Uint8Array)
    expect(Array.from(res.body as Uint8Array)).toEqual(Array.from(rawZipBytes))
  })
})

describe('Wave A10-2b Studio Gateway canonical URL classification, session binding, and binary ZIP hardening', () => {
  it('AT1: rejects %2e%2e, %2E%2E, ;, //, dot-segment, control-char, and cross-origin traversal with 403 and zero upstream fetch calls', async () => {
    let fetchCalls = 0
    const gateway = createStudioGatewayHandler({
      upstreamBaseUrl: 'https://ais.example.com',
      environment: 'JDV920',
      allowWrites: true,
      devAuth: { username: 'BA', password: 'mock' },
      fetch: async () => {
        fetchCalls += 1
        return Response.json({ ok: true })
      },
    })

    const traversalUrls = [
      '/api/studio/jderest/studio/udo/getSingle/%2e%2e/%2e%2e/%2e%2e/v2/orchestrator/X',
      '/api/studio/jderest/studio/udo/getSingle/ORCH/%2e%2e/X',
      '/api/studio/jderest/studio/udo/getSingle/%2E%2E/%2E%2E/v2/orchestrator/X',
      '/api/studio/jderest/studio/udo/getSingle/ORCH;jsessionid=1/X',
      '/api/studio/jderest/studio/udo/getSingle//ORCH/X',
      '/api/studio/jderest/studio/udo/getSingle/./ORCH/X',
      '/api/studio/jderest/studio/udo/getSingle/ORCH/.',
      '/api/studio/jderest/studio/udo/getSingle/ORCH/..',
      '/api/studio/jderest/studio/udo/getSingle/ORCH/X\\Y',
      '/api/studio/jderest/studio/udo/getSingle/ORCH/X\0',
      '/api/studio//evil.example/jderest/studio/getStudioVersion',
      'https://evil.example/jderest/studio/getStudioVersion',
    ]

    for (const url of traversalUrls) {
      const res = await gateway.handle({ method: 'GET', url, headers: {} })
      expect(res.status, `expected 403 for ${url}`).toBe(403)
    }
    expect(fetchCalls).toBe(0)
  })

  it('AT2: rejects /jderest/studio/studioFormService and disallowed HTTP methods with 403 and zero upstream fetch calls', async () => {
    let fetchCalls = 0
    const gateway = createStudioGatewayHandler({
      upstreamBaseUrl: 'https://ais.example.com',
      environment: 'JDV920',
      allowWrites: true,
      devAuth: { username: 'BA', password: 'mock' },
      fetch: async () => {
        fetchCalls += 1
        return Response.json({ ok: true })
      },
    })

    const deniedCases: readonly { method: string; url: string }[] = [
      { method: 'POST', url: '/api/studio/jderest/studio/studioFormService' },
      { method: 'GET', url: '/api/studio/jderest/studio/studioFormService' },
      { method: 'DELETE', url: '/api/studio/jderest/studio/udo/getSingle/ORCH/X' },
      { method: 'PUT', url: '/api/studio/jderest/studio/udo/getSingle/ORCH/X' },
      { method: 'GET', url: '/api/studio/jderest/studio/udo/save/ORCH' },
      { method: 'GET', url: '/api/studio/jderest/studio/client/orchestrator/ORCH_1' },
      { method: 'POST', url: '/api/studio/jderest/v3/open-api-catalog3' },
    ]

    for (const { method, url } of deniedCases) {
      const res = await gateway.handle({ method, url, headers: {} })
      expect(res.status, `expected 403 for ${method} ${url}`).toBe(403)
    }
    expect(fetchCalls).toBe(0)
  })

  it('AT3: isolates caller sessions by token hash so spoofed jde-user-name never steals cookies or confirmed-env write grants', async () => {
    const sentRequests: { url: string; cookie: string | undefined; user: string | undefined }[] = []
    const fakeFetch: typeof globalThis.fetch = async (input, init) => {
      const url = requestUrlOf(input)
      const hdrs = (init?.headers ?? {}) as Record<string, string>
      sentRequests.push({ url, cookie: hdrs['Cookie'], user: hdrs['jde-user-name'] })
      if (url.endsWith('/jderest/studio/login')) {
        return new Response(
          JSON.stringify({ userAuthorized: true, token: 'TOK_USER_A', environment: 'JDV920' }),
          {
            status: 200,
            headers: { 'set-cookie': 'JSESSIONID=A; Path=/; HttpOnly' },
          },
        )
      }
      return Response.json({ ok: true })
    }

    const gateway = createStudioGatewayHandler({
      upstreamBaseUrl: 'https://ais.example.com',
      environment: 'JDV920',
      allowWrites: true,
      fetch: fakeFetch,
    })

    // Caller A logs in and receives JSESSIONID=A + confirmed JDV920
    const loginA = await gateway.handle({
      method: 'POST',
      url: '/api/studio/jderest/studio/login',
      headers: { 'jde-user-name': 'userA', 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'userA', password: 'pwA' }),
    })
    expect(loginA.status).toBe(200)

    // Caller B spoofs jde-user-name: userA with a different token on a read route -> NEVER gets JSESSIONID=A
    const readWithDifferentTok = await gateway.handle({
      method: 'GET',
      url: '/api/studio/jderest/studio/getStudioVersion',
      headers: { 'jde-user-name': 'userA', 'jde-ais-auth': 'TOK_USER_B' },
    })
    expect(readWithDifferentTok.status).toBe(200)
    expect(sentRequests.at(-1)?.cookie).toBeUndefined()

    // Caller B spoofs jde-user-name: userA with NO token on a read route -> NEVER gets JSESSIONID=A
    const readWithNoTok = await gateway.handle({
      method: 'GET',
      url: '/api/studio/jderest/studio/getStudioVersion',
      headers: { 'jde-user-name': 'userA' },
    })
    expect(readWithNoTok.status).toBe(200)
    expect(sentRequests.at(-1)?.cookie).toBeUndefined()

    const beforeBlockedWrites = sentRequests.length

    // Caller B spoofs jde-user-name: userA with different token or no token on a write route -> 403
    const writeWithDifferentTok = await gateway.handle({
      method: 'POST',
      url: '/api/studio/jderest/studio/udo/save/ORCH',
      headers: { 'jde-user-name': 'userA', 'jde-ais-auth': 'TOK_USER_B' },
      body: '{}',
    })
    expect(writeWithDifferentTok.status).toBe(403)

    const writeWithNoTok = await gateway.handle({
      method: 'POST',
      url: '/api/studio/jderest/studio/udo/save/ORCH',
      headers: { 'jde-user-name': 'userA' },
      body: '{}',
    })
    expect(writeWithNoTok.status).toBe(403)

    // Mismatched jde-user-name against bound session token -> 403
    const mismatchedUser = await gateway.handle({
      method: 'GET',
      url: '/api/studio/jderest/studio/getStudioVersion',
      headers: { 'jde-user-name': 'userB', 'jde-ais-auth': 'TOK_USER_A' },
    })
    expect(mismatchedUser.status).toBe(403)
    expect(sentRequests).toHaveLength(beforeBlockedWrites)

    // Caller A with matching token and username still succeeds with JSESSIONID=A
    const validWriteA = await gateway.handle({
      method: 'POST',
      url: '/api/studio/jderest/studio/udo/save/ORCH',
      headers: { 'jde-user-name': 'userA', 'jde-ais-auth': 'TOK_USER_A' },
      body: '{}',
    })
    expect(validWriteA.status).toBe(200)
    expect(sentRequests.at(-1)?.cookie).toBe('JSESSIONID=A')

    // Even when devAuth is configured in its own slot, spoofed jde-user-name: userA with no token
    // is rejected with 403 and never receives either userA's cookie or devAuth's write grant.
    const devSentCookies: (string | undefined)[] = []
    const devGateway = createStudioGatewayHandler({
      upstreamBaseUrl: 'https://ais.example.com',
      environment: 'JDV920',
      allowWrites: true,
      devAuth: { username: 'DEV_BA', password: 'devpw' },
      fetch: async (input, init) => {
        const url = requestUrlOf(input)
        const hdrs = (init?.headers ?? {}) as Record<string, string>
        devSentCookies.push(hdrs['Cookie'])
        if (url.endsWith('/jderest/studio/login')) {
          const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {}
          const isDev = body.username === 'DEV_BA'
          return new Response(
            JSON.stringify({
              userAuthorized: true,
              token: isDev ? 'DEV_TOK' : 'TOK_USER_A',
              environment: 'JDV920',
            }),
            {
              status: 200,
              headers: {
                'set-cookie': isDev
                  ? 'JSESSIONID=DEV; Path=/; HttpOnly'
                  : 'JSESSIONID=A; Path=/; HttpOnly',
              },
            },
          )
        }
        return Response.json({ ok: true })
      },
    })
    expect(
      (
        await devGateway.handle({
          method: 'POST',
          url: '/api/studio/jderest/studio/login',
          headers: { 'jde-user-name': 'userA', 'content-type': 'application/json' },
          body: JSON.stringify({ username: 'userA', password: 'pwA' }),
        })
      ).status,
    ).toBe(200)
    const spoofedOnDevGateway = await devGateway.handle({
      method: 'POST',
      url: '/api/studio/jderest/studio/udo/save/ORCH',
      headers: { 'jde-user-name': 'userA' },
      body: '{}',
    })
    expect(spoofedOnDevGateway.status).toBe(403)
    expect(devSentCookies).not.toContain('JSESSIONID=A')
  })

  it('AT4: preserves exact raw ZIP bytes when upstream 200 export returns text/plain or omits content-type', async () => {
    const rawZipBytes = Uint8Array.from([
      0x50, 0x4b, 0x03, 0x04, 0xff, 0xfe, 0x00, 0x80, 0xc3, 0x28, 0x14, 0x00,
    ])
    const responseHeadersCases: readonly Record<string, string>[] = [
      { 'content-type': 'text/plain' },
      { 'content-type': '' },
      {},
    ]

    for (const upstreamHeaders of responseHeadersCases) {
      const gateway = createStudioGatewayHandler({
        upstreamBaseUrl: 'https://ais.example.com',
        environment: 'JDV920',
        allowWrites: true,
        devAuth: { username: 'BA', password: 'mock' },
        fetch: async (input) => {
          if (requestUrlOf(input).endsWith('/jderest/studio/login')) {
            return Response.json({ token: 'DV_TOK', environment: 'JDV920' })
          }
          return new Response(rawZipBytes, {
            status: 200,
            headers: upstreamHeaders,
          })
        },
      })

      const res = await gateway.handle({
        method: 'POST',
        url: '/api/studio/jderest/studio/importexport/export/ORCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ objects: ['ORCH_1'] }),
      })
      expect(res.status).toBe(200)
      expect(res.body).toBeInstanceOf(Uint8Array)
      expect(Array.from(res.body as Uint8Array)).toEqual(Array.from(rawZipBytes))
    }
  })
})
