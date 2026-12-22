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
    expect(JSON.parse(status.body)).toMatchObject({ writesAllowed: environment === 'JDV920' })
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
