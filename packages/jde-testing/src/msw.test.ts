import { describe, expect, it } from 'vite-plus/test'

import {
  createAisMswHandlers,
  type MswHttpLike,
  type MswHttpResponseInit,
  type MswHttpResponseLike,
  type MswJsonValue,
  type MswRequestLike,
  type MswResolverInfo,
} from './msw.ts'

interface FakeMswResponse {
  readonly status: number
  readonly headers: Readonly<Record<string, string>>
  readonly body: MswJsonValue
}

interface FakeMswHandler {
  readonly method: 'POST' | 'GET'
  readonly path: string
  readonly resolver: (info: MswResolverInfo) => FakeMswResponse | Promise<FakeMswResponse>
}

function createFakeMswRuntime(): {
  readonly http: MswHttpLike<FakeMswHandler, FakeMswResponse>
  readonly HttpResponse: MswHttpResponseLike<FakeMswResponse>
} {
  const http: MswHttpLike<FakeMswHandler, FakeMswResponse> = {
    post: (path, resolver) => ({ method: 'POST', path, resolver }),
    get: (path, resolver) => ({ method: 'GET', path, resolver }),
  }
  const HttpResponse: MswHttpResponseLike<FakeMswResponse> = {
    json: (body: MswJsonValue, init?: MswHttpResponseInit): FakeMswResponse => ({
      status: init?.status ?? 200,
      headers: init?.headers ?? {},
      body,
    }),
  }
  return { http, HttpResponse }
}

function makeRequest(url: string, body: unknown): MswRequestLike {
  const raw = JSON.stringify(body)
  return {
    url,
    method: 'POST',
    headers: { get: () => 'application/json' },
    async json() {
      return JSON.parse(raw) as unknown
    },
    async text() {
      return raw
    },
  }
}

describe('createAisMswHandlers', () => {
  it('registers all 6 AIS REST routes with normalized baseUrl and sensible synthetic defaults', async () => {
    const { http, HttpResponse } = createFakeMswRuntime()
    const handlers = createAisMswHandlers(http, HttpResponse, {
      baseUrl: 'https://ais.example.com/jderest/',
      defaultToken: 'tok-test-1',
    })

    expect(handlers.map((h) => h.path)).toEqual([
      'https://ais.example.com/jderest/v2/tokenrequest',
      'https://ais.example.com/jderest/v2/tokenrequest/validate',
      'https://ais.example.com/jderest/v2/tokenrequest/logout',
      'https://ais.example.com/jderest/orchestrator/:name',
      'https://ais.example.com/jderest/v3/orchestrator/:name',
      'https://ais.example.com/jderest/v2/dataservice',
    ])

    const byPath = new Map(handlers.map((h) => [h.path, h]))

    // 1. Login
    const loginRes = await byPath.get('https://ais.example.com/jderest/v2/tokenrequest')!.resolver({
      request: makeRequest('https://ais.example.com/jderest/v2/tokenrequest', {
        username: 'OP1',
        environment: 'JDV920',
      }),
      params: {},
    })
    expect(loginRes.status).toBe(200)
    expect((loginRes.body as Record<string, Record<string, unknown>>)['userInfo']?.['token']).toBe(
      'tok-test-1',
    )

    // 2. Validate (valid + expired)
    const validateHandler = byPath.get('https://ais.example.com/jderest/v2/tokenrequest/validate')!
    const validRes = await validateHandler.resolver({
      request: makeRequest('https://ais.example.com/jderest/v2/tokenrequest/validate', {
        token: 'tok-test-1',
      }),
      params: {},
    })
    expect(validRes.status).toBe(200)
    expect(validRes.body).toEqual({ isValidSession: true })

    const invalidRes = await validateHandler.resolver({
      request: makeRequest('https://ais.example.com/jderest/v2/tokenrequest/validate', {
        token: 'stale-token',
      }),
      params: {},
    })
    expect(invalidRes.status).toBe(444)

    // 3. Logout
    const logoutRes = await byPath
      .get('https://ais.example.com/jderest/v2/tokenrequest/logout')!
      .resolver({
        request: makeRequest('https://ais.example.com/jderest/v2/tokenrequest/logout', {
          token: 'tok-test-1',
        }),
        params: {},
      })
    expect(logoutRes.status).toBe(200)
    expect(logoutRes.body).toEqual({ deprecated: false })

    // 4 & 5. Orchestrator v2 & v3
    const v2Res = await byPath.get('https://ais.example.com/jderest/orchestrator/:name')!.resolver({
      request: makeRequest('https://ais.example.com/jderest/orchestrator/DEMO_OP', { inputs: [] }),
      params: { name: 'DEMO_OP' },
    })
    expect(v2Res.status).toBe(200)
    expect((v2Res.body as Record<string, unknown>)['jde__status']).toBe('SUCCESS')

    const v3Res = await byPath
      .get('https://ais.example.com/jderest/v3/orchestrator/:name')!
      .resolver({
        request: makeRequest('https://ais.example.com/jderest/v3/orchestrator/DEMO_OP', {}),
        params: { name: 'DEMO_OP' },
      })
    expect(v3Res.status).toBe(200)

    // 6. Data service
    const dataRes = await byPath.get('https://ais.example.com/jderest/v2/dataservice')!.resolver({
      request: makeRequest('https://ais.example.com/jderest/v2/dataservice', {
        targetName: 'F41021',
      }),
      params: {},
    })
    expect(dataRes.status).toBe(200)
    expect(dataRes.body).toHaveProperty('fs_DATABROWSE_F41021')
  })

  it('delegates to custom endpoint callbacks and defaults to wildcard origin when baseUrl is omitted', async () => {
    const { http, HttpResponse } = createFakeMswRuntime()
    const seen: string[] = []
    const handlers = createAisMswHandlers(http, HttpResponse, {
      onOrchestration: ({ name, version }) => {
        seen.push(`${version}:${name}`)
        return {
          status: 202,
          headers: { 'x-orch-version': version },
          body: { jde__status: 'SUCCESS', name, version },
        }
      },
      onDataService: () => ({
        status: 200,
        body: { customRows: [1, 2] },
      }),
    })

    expect(handlers[0]?.path).toBe('*/jderest/v2/tokenrequest')
    const v3Handler = handlers.find((h) => h.path === '*/jderest/v3/orchestrator/:name')!
    const reply = await v3Handler.resolver({
      request: makeRequest('https://any.example.com/jderest/v3/orchestrator/DEMO_V3', {}),
      params: { name: 'DEMO_V3' },
    })

    expect(reply.status).toBe(202)
    expect(reply.headers).toEqual({ 'x-orch-version': 'v3' })
    expect(reply.body).toEqual({ jde__status: 'SUCCESS', name: 'DEMO_V3', version: 'v3' })
    expect(seen).toEqual(['v3:DEMO_V3'])
  })
})
