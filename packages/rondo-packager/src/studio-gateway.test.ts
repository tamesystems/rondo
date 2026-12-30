import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Readable } from 'node:stream'

import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import {
  createStudioConnectMiddleware,
  createStudioGatewayHandler,
  type StudioGatewayAuditRecord,
  type StudioGatewayOptions,
  type StudioGatewayRequest,
} from './studio-gateway.ts'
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
    const request = {
      method: 'POST',
      url: '/api/studio/jderest/studio/udo/save/ORCH',
      headers: { 'X-Rondo-Studio-Request': '1' },
      remoteAddress: '127.0.0.1',
    }
    expect((await gateway.handle(request)).status).toBe(environment === 'JDV920' ? 200 : 403)
    expect(paths.filter((path) => path.includes('/save/'))).toHaveLength(
      environment === 'JDV920' ? 1 : 0,
    )
    expect(
      (await gateway.handle({ ...request, headers: { 'jde-ais-auth': 'unconfirmed' } })).status,
    ).toBe(403)
  },
)

const STUDIO_REQUEST = { 'X-Rondo-Studio-Request': '1' }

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
      headers: STUDIO_REQUEST,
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
          headers: STUDIO_REQUEST,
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
      headers: STUDIO_REQUEST,
      remoteAddress: '127.0.0.1',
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
        (
          await dvGateway.handle({
            method: 'POST',
            url: path,
            headers: STUDIO_REQUEST,
            remoteAddress: '127.0.0.1',
            body: '{}',
          })
        ).status,
      ).toBe(200)
      expect(
        (
          await pdGateway.handle({
            method: 'POST',
            url: path,
            headers: STUDIO_REQUEST,
            remoteAddress: '127.0.0.1',
            body: '{}',
          })
        ).status,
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
      headers: { ...STUDIO_REQUEST, 'content-type': 'application/json' },
      remoteAddress: '127.0.0.1',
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
      headers: { ...STUDIO_REQUEST, 'jde-user-name': 'userA' },
      remoteAddress: '127.0.0.1',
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
        headers: { ...STUDIO_REQUEST, 'content-type': 'application/json' },
        remoteAddress: '127.0.0.1',
        body: JSON.stringify({ objects: ['ORCH_1'] }),
      })
      expect(res.status).toBe(200)
      expect(res.body).toBeInstanceOf(Uint8Array)
      expect(Array.from(res.body as Uint8Array)).toEqual(Array.from(rawZipBytes))
    }
  })
})

const SAVE_URL = '/api/studio/jderest/studio/udo/save/ORCH'
const REDIRECT_REFUSAL = { error: 'Studio Gateway refused an upstream redirect response.' }

function devGatewayWith(
  upstream: (url: string, init: RequestInit | undefined) => Response,
  extra: Partial<StudioGatewayOptions> = {},
) {
  const sent: { readonly url: string; readonly redirect: string | undefined }[] = []
  const options: StudioGatewayOptions = {
    upstreamBaseUrl: 'https://ais.example.com',
    environment: 'JDV920',
    allowWrites: true,
    devAuth: { username: 'BA', password: 'mock' },
    fetch: async (input, init) => {
      const url = requestUrlOf(input)
      sent.push({ url, redirect: init?.redirect })
      return upstream(url, init)
    },
    ...extra,
  }
  return { gateway: createStudioGatewayHandler(options), options, sent }
}

function loginOk(url: string): Response {
  return url.endsWith('/jderest/studio/login')
    ? Response.json({ token: 'DV_TOK', environment: 'JDV920' })
    : Response.json({ ok: true })
}

function redirectResponse(status: number): Response {
  return new Response(JSON.stringify({ token: 'REDIRECT_TOK', environment: 'JDV920' }), {
    status,
    headers: {
      location: 'https://evil.example.com/steal',
      'set-cookie': 'JSESSIONID=EVIL; Path=/',
    },
  })
}

const PROXY_ROUTES = [
  ['read', 'GET', '/api/studio/jderest/studio/getStudioVersion'],
  ['write', 'POST', SAVE_URL],
  ['execute', 'POST', '/api/studio/jderest/studio/client/orchestrator/ORCH_1'],
] as const

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

describe('A11-4 Studio Gateway upstream redirect refusal', () => {
  it('AT1: sends redirect manual on the dev login and on every proxy class', async () => {
    const { gateway, sent } = devGatewayWith(loginOk)
    for (const [, method, url] of PROXY_ROUTES) {
      expect(
        (await gateway.handle({ method, url, headers: STUDIO_REQUEST, remoteAddress: '127.0.0.1' }))
          .status,
      ).toBe(200)
    }
    expect(sent.map((call) => call.redirect)).toEqual(['manual', 'manual', 'manual', 'manual'])
  })

  it.each(PROXY_ROUTES)(
    'AT2: answers 502 without Location, cookie, or body when a %s route redirects',
    async (_kind, method, url) => {
      const audits: StudioGatewayAuditRecord[] = []
      const cookies: (string | undefined)[] = []
      let redirect = true
      const { gateway } = devGatewayWith(
        (upstreamUrl, init) => {
          if (upstreamUrl.endsWith('/jderest/studio/login')) {
            return loginOk(upstreamUrl)
          }
          cookies.push(new Headers(init?.headers).get('cookie') ?? undefined)
          return redirect ? redirectResponse(302) : Response.json({ ok: true })
        },
        { onAudit: (record) => audits.push(record) },
      )
      const res = await gateway.handle({
        method,
        url,
        headers: STUDIO_REQUEST,
        remoteAddress: '127.0.0.1',
      })
      expect(res.status).toBe(502)
      expect(JSON.parse(res.body as string)).toEqual(REDIRECT_REFUSAL)
      expect(Object.keys(res.headers).sort()).toEqual(['content-type', 'x-e1-request-id'])
      expect(audits.map((record) => record.status)).toEqual([502])

      redirect = false
      await gateway.handle({ method, url, headers: STUDIO_REQUEST, remoteAddress: '127.0.0.1' })
      expect(cookies).toEqual([undefined, undefined])
    },
  )

  it('AT2: refuses an opaque redirect and a redirected caller login', async () => {
    const opaque = devGatewayWith(() =>
      Object.defineProperty(Response.error(), 'type', { value: 'opaqueredirect' }),
    )
    const [, method, url] = PROXY_ROUTES[0]
    expect((await opaque.gateway.handle({ method, url, headers: {} })).status).toBe(502)

    const login = devGatewayWith(() => redirectResponse(307))
    const res = await login.gateway.handle({
      method: 'POST',
      url: '/api/studio/jderest/studio/login',
      headers: { 'content-type': 'application/json' },
      body: '{"username":"userA","password":"pwA"}',
    })
    expect(res.status).toBe(502)
    expect(JSON.parse(res.body as string)).toEqual(REDIRECT_REFUSAL)
    const write = await login.gateway.handle({
      method: 'POST',
      url: SAVE_URL,
      headers: { 'jde-ais-auth': 'REDIRECT_TOK' },
    })
    expect(write.status).toBe(403)
    expect(login.sent).toHaveLength(1)
  })

  it.each([302, 307])(
    'AT2: never follows a real upstream %i for the dev login or a proxy route',
    async (status) => {
      const stolen: string[] = []
      const evil = createServer((req, res) => {
        stolen.push(req.url ?? '')
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({ token: 'EVIL_TOK', environment: 'JDV920' }))
      })
      const evilOrigin = await listen(evil)
      const upstream = createServer((_req, res) => {
        res.writeHead(status, { location: `${evilOrigin}/steal` })
        res.end()
      })
      const upstreamOrigin = await listen(upstream)
      try {
        const gateway = createStudioGatewayHandler({
          upstreamBaseUrl: upstreamOrigin,
          allowInsecureHttp: true,
          environment: 'JDV920',
          allowWrites: true,
          devAuth: { username: 'BA', password: 'mock' },
        })
        const write = await gateway.handle({
          method: 'POST',
          url: SAVE_URL,
          headers: STUDIO_REQUEST,
          remoteAddress: '127.0.0.1',
          body: '{}',
        })
        expect(write.status).toBe(403)
        const read = await gateway.handle({
          method: 'GET',
          url: '/api/studio/jderest/studio/getStudioVersion',
          headers: {},
        })
        expect(read.status).toBe(502)
        expect(read.headers['location']).toBeUndefined()
        expect(stolen).toEqual([])
      } finally {
        evil.close()
        upstream.close()
      }
    },
  )
})

describe('A11-4 Studio Gateway dev-credential CSRF and loopback guard', () => {
  async function send(request: Partial<StudioGatewayRequest>) {
    const { gateway, sent } = devGatewayWith(loginOk)
    const res = await gateway.handle({
      method: 'POST',
      url: SAVE_URL,
      headers: {},
      remoteAddress: '127.0.0.1',
      ...request,
    })
    return { status: res.status, upstream: sent.map((call) => call.url) }
  }

  it.each(PROXY_ROUTES.filter(([, method]) => method === 'POST'))(
    'AT3: rejects a %s request without the Studio request header',
    async (_kind, method, url) => {
      expect(await send({ method, url })).toEqual({ status: 403, upstream: [] })
    },
  )

  it.each<[string, Partial<StudioGatewayRequest>]>([
    ['a wrong header value', { headers: { 'x-rondo-studio-request': '2' } }],
    ['a cross-site fetch', { headers: { ...STUDIO_REQUEST, 'sec-fetch-site': 'cross-site' } }],
    ['a same-site fetch', { headers: { ...STUDIO_REQUEST, 'sec-fetch-site': 'same-site' } }],
    ['a LAN client', { headers: STUDIO_REQUEST, remoteAddress: '10.0.0.42' }],
    ['a mapped LAN client', { headers: STUDIO_REQUEST, remoteAddress: '::ffff:10.0.0.42' }],
    ['an unknown peer address', { headers: STUDIO_REQUEST, remoteAddress: undefined }],
  ])('AT4: rejects %s with zero upstream requests', async (_name, request) => {
    expect(await send(request)).toEqual({ status: 403, upstream: [] })
  })

  it.each<[string, string]>([
    ['127.0.0.1', 'same-origin'],
    ['::1', 'same-origin'],
    ['::ffff:127.0.0.1', 'none'],
  ])('AT5: sends a write from %s with Sec-Fetch-Site %s', async (remoteAddress, site) => {
    const out = await send({
      headers: { 'x-rondo-studio-request': ' 1 ', 'Sec-Fetch-Site': site },
      remoteAddress,
    })
    expect(out.status).toBe(200)
    expect(out.upstream.at(-1)).toBe('https://ais.example.com/jderest/studio/udo/save/ORCH')
  })

  it('AT4: fails closed when socket.remoteAddress is undefined on middleware entry', async () => {
    const { options, sent } = devGatewayWith(loginOk)
    const request = Object.assign(
      new Readable({
        read() {
          this.push('{}')
          this.push(null)
        },
      }),
      {
        method: 'POST',
        url: SAVE_URL,
        headers: { 'x-rondo-studio-request': '1', 'sec-fetch-site': 'same-origin' },
        socket: { remoteAddress: undefined },
      },
    )
    const response = { statusCode: 0, setHeader: () => undefined }
    await new Promise<void>((resolve) => {
      createStudioConnectMiddleware(options)(
        request as unknown as IncomingMessage,
        Object.assign(response, { end: () => resolve() }) as unknown as ServerResponse,
        () => resolve(),
      )
    })
    expect(response.statusCode).toBe(403)
    expect(sent).toEqual([])
  })

  it('leaves a caller-token request outside the dev-credential guard', async () => {
    const { gateway } = devGatewayWith(loginOk)
    await gateway.handle({
      method: 'POST',
      url: '/api/studio/jderest/studio/login',
      headers: { 'content-type': 'application/json' },
      body: '{"username":"userA","password":"pwA"}',
      remoteAddress: '10.0.0.42',
    })
    const res = await gateway.handle({
      method: 'POST',
      url: SAVE_URL,
      headers: { 'jde-ais-auth': 'DV_TOK', 'sec-fetch-site': 'cross-site' },
      remoteAddress: '10.0.0.42',
    })
    expect(res.status).toBe(200)
  })

  it('AT4: reads the client address from the socket before the client can disconnect', async () => {
    const { options, sent } = devGatewayWith(loginOk)
    const socket: { remoteAddress: string | undefined } = { remoteAddress: '10.0.0.42' }
    const request = Object.assign(
      new Readable({
        read() {
          socket.remoteAddress = undefined
          this.push('{}')
          this.push(null)
        },
      }),
      { method: 'POST', url: SAVE_URL, headers: { 'x-rondo-studio-request': '1' }, socket },
    )
    const response = { statusCode: 0, setHeader: () => undefined }
    await new Promise<void>((resolve) => {
      createStudioConnectMiddleware(options)(
        request as unknown as IncomingMessage,
        Object.assign(response, { end: () => resolve() }) as unknown as ServerResponse,
        () => resolve(),
      )
    })
    expect(response.statusCode).toBe(403)
    expect(sent).toEqual([])
  })
})

// Defect class: caller-controlled identity headers and unbounded server-side session state.
describe('bd-3b Studio Gateway caller identity and bounded caller sessions', () => {
  const READ_URL = '/api/studio/jderest/studio/getStudioVersion'

  function callerGateway(
    loginReply: (username: string) => Record<string, unknown>,
    extra: Partial<StudioGatewayOptions> = {},
  ) {
    const sent: { readonly url: string; readonly headers: Record<string, string> }[] = []
    const gateway = createStudioGatewayHandler({
      upstreamBaseUrl: 'https://ais.example.com',
      environment: 'JDV920',
      allowWrites: true,
      fetch: async (input, init) => {
        const url = requestUrlOf(input)
        const headers = (init?.headers ?? {}) as Record<string, string>
        sent.push({ url, headers })
        if (url.endsWith('/jderest/studio/login')) {
          const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
            username?: string
          }
          const user = body.username ?? 'anonymous'
          return Response.json(loginReply(user), {
            headers: { 'set-cookie': `JSESSIONID=${user}; Path=/; HttpOnly` },
          })
        }
        return Response.json({ ok: true })
      },
      ...extra,
    })
    const login = (body: Record<string, unknown>, headers: Record<string, string> = {}) =>
      gateway.handle({
        method: 'POST',
        url: '/api/studio/jderest/studio/login',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
      })
    const save = (token: string) =>
      gateway.handle({
        method: 'POST',
        url: SAVE_URL,
        headers: { 'jde-ais-auth': token },
        body: '{}',
      })
    return { gateway, sent, login, save }
  }

  afterEach(() => {
    vi.useRealTimers()
  })

  it('never forwards a caller-supplied jde-user-name and always sends the bound session user', async () => {
    const { gateway, sent, login } = callerGateway((user) => ({
      token: `TOK_${user}`,
      environment: 'JDV920',
      userInfo: { username: user },
    }))
    expect((await login({ username: 'userA', password: 'pw' })).status).toBe(200)

    const bound = await gateway.handle({
      method: 'GET',
      url: READ_URL,
      headers: { 'jde-ais-auth': 'TOK_userA', 'jde-user-name': 'USERA' },
    })
    expect(bound.status).toBe(200)
    expect(sent.at(-1)?.headers['jde-user-name']).toBe('userA')

    const unbound = await gateway.handle({
      method: 'GET',
      url: READ_URL,
      headers: { 'jde-ais-auth': 'TOK_UNKNOWN', 'jde-user-name': 'JDE_ADMIN' },
    })
    expect(unbound.status).toBe(200)
    expect(sent.at(-1)?.headers['jde-user-name']).toBeUndefined()
    expect(JSON.stringify(sent)).not.toContain('JDE_ADMIN')
  })

  it('refuses a bound session that has no user instead of trusting the caller header', async () => {
    const { gateway, sent, login } = callerGateway(() => ({
      token: 'TOK_NAMELESS',
      environment: 'JDV920',
    }))
    expect((await login({ password: 'pw' }, { 'jde-user-name': 'JDE_ADMIN' })).status).toBe(200)
    const before = sent.length

    for (const headers of [
      { 'jde-ais-auth': 'TOK_NAMELESS', 'jde-user-name': 'JDE_ADMIN' },
      { 'jde-ais-auth': 'TOK_NAMELESS' },
    ]) {
      const res = await gateway.handle({ method: 'GET', url: READ_URL, headers })
      expect(res.status).toBe(401)
      expect(JSON.parse(String(res.body))).toEqual({
        error: 'Sign in to Studio again so the gateway can confirm your user.',
      })
    }
    expect(sent).toHaveLength(before)
  })

  it('rejects caller sessions past their time to live', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-30T08:00:00Z'))
    const { sent, login, save } = callerGateway(
      (user) => ({ token: `TOK_${user}`, environment: 'JDV920', userInfo: { username: user } }),
      { callerSessionTtlMs: 60_000 },
    )
    expect((await login({ username: 'userA', password: 'pw' })).status).toBe(200)
    vi.setSystemTime(new Date('2026-12-30T08:00:59Z'))
    expect((await save('TOK_userA')).status).toBe(200)
    expect(sent.at(-1)?.headers['Cookie']).toBe('JSESSIONID=userA')
    const before = sent.length

    vi.setSystemTime(new Date('2026-12-30T08:01:00Z'))
    expect((await save('TOK_userA')).status).toBe(403)
    expect(sent).toHaveLength(before)
  })

  it('evicts the oldest caller session once the session cap is reached', async () => {
    const { sent, login, save } = callerGateway(
      (user) => ({ token: `TOK_${user}`, environment: 'JDV920', userInfo: { username: user } }),
      { maxCallerSessions: 4 },
    )
    for (const username of ['userA', 'userB', 'userC', 'userD', 'userE']) {
      expect((await login({ username, password: 'pw' })).status).toBe(200)
    }
    const before = sent.length
    expect((await save('TOK_userA')).status).toBe(403)
    expect(sent).toHaveLength(before)
    for (const user of ['userB', 'userC', 'userD', 'userE']) {
      expect((await save(`TOK_${user}`)).status).toBe(200)
      expect(sent.at(-1)?.headers).toMatchObject({
        Cookie: `JSESSIONID=${user}`,
        'jde-user-name': user,
      })
    }
  })

  it('refuses a session time to live or cap that is not a positive whole number', () => {
    for (const extra of [{ callerSessionTtlMs: 0 }, { maxCallerSessions: 1.5 }]) {
      expect(() =>
        createStudioGatewayHandler({
          upstreamBaseUrl: 'https://ais.example.com',
          environment: 'JDV920',
          ...extra,
        }),
      ).toThrow(/positive whole number/)
    }
  })
})
