import { describe, expect, it, vi } from 'vite-plus/test'

import {
  AisAuthError,
  AisSessionExpiredError,
  OrchestrationTimeoutError,
  OutcomeUnknownError,
  addMediaObjectText,
  buildAisOrchestrationUrl,
  connectAisRest,
  createAisRestClient,
  createAisTokenAuthClient,
  discoverWidgets,
  executeWidget,
  extractJdeGridRows,
  fetchDataServiceNextPage,
  fetchJargonLabels,
  fetchUdcOptions,
  fetchWatchlistCount,
  formatJdeDate,
  formatJdeTime,
  getMediaObjectText,
  hasContinueOnErrorWarning,
  isInvalidAisTokenReply,
  listMediaObjects,
  mapAisServiceUrl,
  parseAisEndpoint,
  parseAisTokenSession,
  parseJdeCalendarDate,
  toInputs,
  type AisTokenSession,
} from './index.ts'

function requestUrl(input: URL | RequestInfo): string {
  if (typeof input === 'string') {
    return input
  }
  if (input instanceof URL) {
    return input.href
  }
  return input.url
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const SAMPLE_SESSION: AisTokenSession = {
  version: 1,
  endpoint: 'https://ais.example.com/jderest',
  deviceName: 'zebra-tc58-01',
  token: 'tok-abc-123',
  user: {
    userId: 'OP100',
    userName: 'Jordan Operator',
    environment: 'JDV920',
    role: '*ALL',
    addressNumber: '4242',
    locale: 'en_US',
  },
}

describe('AIS REST wire utilities (ais-wire.ts)', () => {
  it('enforces canonical HTTPS endpoints and rejects unsafe URLs', () => {
    expect(parseAisEndpoint('https://ais.example.com/jderest///')).toBe(
      'https://ais.example.com/jderest',
    )
    expect(parseAisEndpoint('http://localhost:9080', { allowInsecureHttp: true })).toBe(
      'http://localhost:9080',
    )
    expect(() => parseAisEndpoint('http://ais.example.com')).toThrow(/HTTPS/i)
    expect(() => parseAisEndpoint('https://user:pass@ais.example.com')).toThrow(/credentials/i)
    expect(() => parseAisEndpoint('https://ais.example.com?foo=1')).toThrow(/query/i)
    expect(() => parseAisEndpoint('https://ais.example.com#frag')).toThrow(/query|fragment/i)
    expect(() => parseAisEndpoint('https://ais.example.com/\n')).toThrow()
  })

  it('maps JAS AISProxy service constants and orchestrations to live /jderest endpoints', () => {
    expect(buildAisOrchestrationUrl('https://ais.example.com', 'ORCH_PO_RECEIVE')).toBe(
      'https://ais.example.com/jderest/orchestrator/ORCH_PO_RECEIVE',
    )
    expect(buildAisOrchestrationUrl('https://ais.example.com', 'ORCH_PO_RECEIVE', 'v3')).toBe(
      'https://ais.example.com/jderest/v3/orchestrator/ORCH_PO_RECEIVE',
    )
    expect(
      buildAisOrchestrationUrl('https://ais.example.com/jderest', 'ORCH_PO_RECEIVE', 'v2'),
    ).toBe('https://ais.example.com/jderest/v2/orchestrator/ORCH_PO_RECEIVE')
    expect(mapAisServiceUrl('https://ais.example.com', '/discover.ais', { version: 'v2' })).toBe(
      'https://ais.example.com/jderest/discover',
    )
    expect(
      mapAisServiceUrl('https://ais.example.com', '/capabilities.ais', { version: 'v2' }),
    ).toBe('https://ais.example.com/jderest/v2/defaultconfig')
    expect(mapAisServiceUrl('https://ais.example.com', '/dataservice.ais', { version: 'v2' })).toBe(
      'https://ais.example.com/jderest/v2/dataservice',
    )
    expect(mapAisServiceUrl('https://ais.example.com/jderest', '/v2/dataservice')).toBe(
      'https://ais.example.com/jderest/v2/dataservice',
    )
    expect(
      mapAisServiceUrl('https://ais.example.com', '/widget.ais', {
        version: 'v2',
        path: ['WGT_HELD_SO'],
      }),
    ).toBe('https://ais.example.com/jderest/v2/widget/WGT_HELD_SO')
    expect(mapAisServiceUrl('https://ais.example.com', '/file/list.ais')).toBe(
      'https://ais.example.com/jderest/v2/file/list',
    )
    expect(() => buildAisOrchestrationUrl('https://ais.example.com', '../secret')).toThrow()
    expect(() => mapAisServiceUrl('https://ais.example.com', '/../etc')).toThrow()
  })

  it('extracts JDE grid rows while rejecting silent truncation (moreRecords or summary.records)', () => {
    const valid = {
      fs_DATABROWSE_F41021: {
        data: {
          gridData: {
            rowset: [{ F41021_ITM: '1001' }, { F41021_ITM: '1002' }],
            summary: { records: 2, moreRecords: false },
          },
        },
      },
    }
    expect(extractJdeGridRows(valid, ['fs_DATABROWSE_F41021'])).toHaveLength(2)

    const truncated = {
      fs_DATABROWSE_F41021: {
        data: {
          gridData: {
            rowset: [{ F41021_ITM: '1001' }],
            summary: { records: 1, moreRecords: true },
          },
        },
      },
    }
    expect(() => extractJdeGridRows(truncated, ['fs_DATABROWSE_F41021'])).toThrow(/moreRecords/i)
    expect(
      extractJdeGridRows(truncated, ['fs_DATABROWSE_F41021'], { allowMoreRecords: true }),
    ).toHaveLength(1)

    const mismatch = {
      fs_DATABROWSE_F41021: {
        data: {
          gridData: {
            rowset: [{ F41021_ITM: '1001' }],
            summary: { records: 5, moreRecords: false },
          },
        },
      },
    }
    expect(() => extractJdeGridRows(mismatch, ['fs_DATABROWSE_F41021'])).toThrow(
      /summary\.records/i,
    )
  })

  it('inspects AIS envelopes for expired tokens and Continue on Error while ignoring grid rowset text', () => {
    expect(isInvalidAisTokenReply({ message: 'JAS session is invalid or expired' })).toBe(true)
    expect(
      hasContinueOnErrorWarning({ jde__simpleMessage: 'Step failed (Continue on Error)' }),
    ).toBe(true)
    // Business text inside a grid rowset must never trigger envelope token-expiry detection.
    expect(
      isInvalidAisTokenReply({
        fs_DATABROWSE_F4201: {
          data: { gridData: { rowset: [{ NOTE: 'Token is expired in customer memo' }] } },
        },
      }),
    ).toBe(false)
  })

  it('formats JDE calendar/Julian dates and rejects impossible calendar dates', () => {
    const date = new Date(2026, 11, 11, 9, 5, 7) // Dec 11, 2026 09:05:07
    expect(formatJdeDate(date, 'MMDDYYYY')).toBe('12112026')
    expect(formatJdeDate(date, 'MM/DD/YY')).toBe('12/11/26')
    expect(formatJdeDate(date, 'MM/DD/YYYY')).toBe('12/11/2026')
    expect(formatJdeDate(date, 'julian')).toBe('126345')
    expect(formatJdeTime(date, 'HHmm')).toBe('0905')
    expect(formatJdeTime(date, 'HHmmss')).toBe('090507')

    expect(parseJdeCalendarDate('12/11/2026')?.getFullYear()).toBe(2026)
    expect(parseJdeCalendarDate('02/30/2026')).toBeNull()
    expect(parseJdeCalendarDate('not-a-date')).toBeNull()
  })
})

describe('direct AIS token auth client (ais-auth.ts)', () => {
  it('logs in, validates, restores, and logs out using standard /jderest/v2/tokenrequest APIs', async () => {
    const calls: { url: string; body: Record<string, unknown> }[] = []
    const fetcher = vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
      const url = requestUrl(input)
      const body =
        typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {}
      calls.push({ url, body })
      if (url.endsWith('/v2/tokenrequest')) {
        return jsonResponse({
          username: 'OP100',
          environment: 'JDV920',
          role: '*ALL',
          passwordAboutToExpire: true,
          daysUntilPasswordExpiration: 5,
          userInfo: {
            token: 'ais-token-xyz',
            alphaName: 'Jordan Operator',
            addressNumber: 4242,
            locale: 'en_US',
            simpleDateFormat: 'MM/dd/yyyy',
            decimalFormat: '.',
            userTimeZone: 'America/New_York',
          },
        })
      }
      if (url.endsWith('/v2/tokenrequest/validate')) {
        return jsonResponse({ isValidSession: true })
      }
      return jsonResponse({})
    })

    const auth = createAisTokenAuthClient({
      baseUrl: 'https://ais.example.com',
      environment: 'JDV920',
      role: '*ALL',
      deviceName: 'zebra-tc58-01',
      appVersion: '1.0.0',
      fetch: fetcher,
    })

    const session = await auth.login({ username: 'op100', password: 'secret' })
    expect(session.token).toBe('ais-token-xyz')
    expect(session.user).toMatchObject({
      userId: 'OP100',
      userName: 'Jordan Operator',
      environment: 'JDV920',
      role: '*ALL',
      addressNumber: '4242',
      dateFormat: 'MM/dd/yyyy',
    })
    expect(session.passwordExpiryNotice).toContain('5 days')

    // Round-trip serialization (simulating expo-secure-store)
    const restored = parseAisTokenSession(JSON.parse(JSON.stringify(session)))
    expect(restored.token).toBe('ais-token-xyz')

    await expect(auth.validate(restored)).resolves.toBe(true)
    await auth.logout(restored)
    expect(calls.map((c) => new URL(c.url).pathname)).toEqual([
      '/jderest/v2/tokenrequest',
      '/jderest/v2/tokenrequest/validate',
      '/jderest/v2/tokenrequest/logout',
    ])
  })

  it('rejects bad credentials as AisAuthError("credentials") and handles HTTP 444 in validate()', async () => {
    const fetcher = vi.fn(async (input: URL | RequestInfo) => {
      const url = requestUrl(input)
      if (url.endsWith('/v2/tokenrequest')) {
        return jsonResponse({ message: 'Invalid credentials' }, 403)
      }
      return jsonResponse({ message: 'Token expired' }, 444)
    })
    const auth = createAisTokenAuthClient({
      baseUrl: 'https://ais.example.com',
      deviceName: 'honeywell-ct47',
      fetch: fetcher,
    })
    await expect(auth.login({ username: 'OP1', password: 'bad' })).rejects.toMatchObject({
      name: 'AisAuthError',
      code: 'credentials',
      status: 403,
    })
    await expect(auth.validate(SAMPLE_SESSION)).resolves.toBe(false)
  })
})

describe('direct AIS REST client (ais-rest-client.ts)', () => {
  it('supports token auth across orchestrations, files, discovery, capabilities, and all AIS v2 helpers', async () => {
    const routes: Record<string, unknown> = {
      '/jderest/orchestrator/ORCH_RECEIVE': { jde__status: 'SUCCESS', doco: '240118' },
      '/jderest/discover': {
        orchestrations: [{ name: 'ORCH_RECEIVE', description: 'Receive PO' }],
      },
      '/jderest/v2/defaultconfig': {
        aisVersion: '9.2.26.2',
        keepJasSessionOpen: true,
        capabilityList: [],
      },
      '/jderest/v2/dataservice': {
        fs_DATABROWSE_F0005: {
          data: { gridData: { rowset: [{ F0005_KY: 'C1', F0005_DL01: 'Credit Hold' }] } },
        },
      },
      '/jderest/v2/dataservice/next': { nextOk: true },
      '/jderest/v2/jargonservice': {
        requestedItems: [{ alias: 'DOCO', label: 'Order\nNumber' }],
      },
      '/jderest/v2/watchlist': { records: 7, warningThreshold: 5, criticalThreshold: 10 },
      '/jderest/v2/widget/discover': { widgets: [{ id: 'WGT_1', name: 'Open Orders' }] },
      '/jderest/v2/widget/WGT_1': { value: 42 },
      '/jderest/v2/file/list': {
        mediaObjects: [{ sequence: 1, itemName: 'Damage.jpg', moType: 'FILE' }],
      },
      '/jderest/v2/file/gettext': { text: 'Pallet damaged on arrival' },
      '/jderest/v2/file/addtext': { addTextStatus: 'Success' },
    }
    const requests: { url: string; method: string; body?: unknown; isFormData: boolean }[] = []
    const fetcher = vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
      const url = requestUrl(input)
      const method = init?.method ?? 'GET'
      const isFormData = init?.body instanceof FormData
      const body = !isFormData && typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
      requests.push({ url, method, body, isFormData })
      const { pathname } = new URL(url)
      return pathname in routes ? jsonResponse(routes[pathname]) : jsonResponse({}, 404)
    })

    const e1 = connectAisRest({ auth: { mode: 'token', session: SAMPLE_SESSION }, fetch: fetcher })
    expect(e1.user.userId).toBe('OP100')

    const callerPayload = toInputs({ PO: '00123' })
    const orchReply = await e1.client.invoke('ORCH_RECEIVE', callerPayload)
    expect(orchReply).toEqual({ jde__status: 'SUCCESS', doco: '240118' })
    // Never mutates caller's payload object when injecting token/deviceName.
    expect('token' in callerPayload).toBe(false)
    expect(requests[0]?.body).toMatchObject({ token: 'tok-abc-123', deviceName: 'zebra-tc58-01' })

    expect((await e1.client.discover!())[0]?.name).toBe('ORCH_RECEIVE')
    expect((await e1.client.capabilities!()).aisVersion).toBe('9.2.26.2')
    expect(await fetchUdcOptions(e1.client, '42', 'HC')).toEqual([
      { code: 'C1', description: 'Credit Hold' },
    ])
    expect(await fetchJargonLabels(e1.client, ['F4201_DOCO'])).toEqual({ DOCO: 'Order Number' })
    expect(
      await fetchDataServiceNextPage(e1.client, '/jderest/v2/dataservice/next?stackId=1&stateId=2'),
    ).toEqual({ nextOk: true })
    expect((await fetchWatchlistCount(e1.client, 'WL_1')).status).toBe('warning')
    expect(await discoverWidgets(e1.client)).toEqual([{ id: 'WGT_1', name: 'Open Orders' }])
    expect(await executeWidget(e1.client, 'WGT_1')).toEqual({ value: 42 })
    expect((await listMediaObjects(e1.client, 'GT4311', ['240118', 'OP']))[0]?.name).toBe(
      'Damage.jpg',
    )
    expect(await getMediaObjectText(e1.client, 'GT4311', ['240118', 'OP'])).toBe(
      'Pallet damaged on arrival',
    )
    expect(await addMediaObjectText(e1.client, 'GT4311', ['240118', 'OP'], 'Checked')).toEqual({
      addTextStatus: 'Success',
    })

    const photo = new File([new Uint8Array([1, 2, 3])], 'pallet.jpg', { type: 'image/jpeg' })
    await e1.client.invokeWithFiles!('ORCH_RECEIVE', toInputs({ PO: '00123' }), [photo])
    expect(requests.at(-1)?.isFormData).toBe(true)
  })

  it('supports OAuth 2.0 / OIDC Bearer JWT auth with async token provider', async () => {
    const authHeaders: (string | null)[] = []
    const fetcher = vi.fn(async (_input: URL | RequestInfo, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      authHeaders.push(headers.get('Authorization'))
      return jsonResponse({ jde__status: 'SUCCESS' })
    })

    let seq = 0
    const client = createAisRestClient({
      baseUrl: 'https://ais.example.com',
      auth: {
        mode: 'bearer',
        user: { userId: 'OP200', environment: 'JPD920' },
        getAccessToken: async () => `jwt-token-${++seq}`,
      },
      fetch: fetcher,
    })

    await client.invoke('ORCH_A', { inputs: [] })
    await client.invoke('ORCH_B', { inputs: [] })
    expect(authHeaders).toEqual(['Bearer jwt-token-1', 'Bearer jwt-token-2'])

    const failingBearer = createAisRestClient({
      baseUrl: 'https://ais.example.com',
      auth: {
        mode: 'bearer',
        user: { userId: 'OP200' },
        getAccessToken: async () => {
          throw new Error('OIDC refresh failed')
        },
      },
      fetch: fetcher,
    })
    const err = await failingBearer.invoke('ORCH_C', { inputs: [] }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(AisAuthError)
    expect((err as AisAuthError).dispatch).toBe('not-sent')
    expect(err).not.toBeInstanceOf(OutcomeUnknownError)
  })

  it('maps HTTP 444, 5xx, 4xx, network drops, truncated bodies, and timeouts safely without retrying', async () => {
    const expiredEvents: AisSessionExpiredError[] = []

    // 1. HTTP 444 -> AisSessionExpiredError (not OutcomeUnknownError), zero retries
    const fetch444 = vi.fn(async () => jsonResponse({ message: 'Invalid token' }, 444))
    const c444 = createAisRestClient({
      auth: { mode: 'token', session: SAMPLE_SESSION },
      fetch: fetch444,
      onSessionExpired: (e) => expiredEvents.push(e),
    })
    const err444 = await c444.invoke('ORCH_MUTATE', { inputs: [] }).catch((e: unknown) => e)
    expect(err444).toBeInstanceOf(AisSessionExpiredError)
    expect(err444).not.toBeInstanceOf(OutcomeUnknownError)
    expect(fetch444).toHaveBeenCalledTimes(1)
    expect(expiredEvents).toHaveLength(1)

    // 2. HTTP 200 with invalid-token envelope -> AisSessionExpiredError
    const c200Expired = createAisRestClient({
      auth: { mode: 'token', session: SAMPLE_SESSION },
      fetch: vi.fn(async () => jsonResponse({ message: 'JAS session is invalid' }, 200)),
    })
    await expect(c200Expired.invoke('ORCH_MUTATE', { inputs: [] })).rejects.toBeInstanceOf(
      AisSessionExpiredError,
    )

    // 3. HTTP 502 -> OutcomeUnknownError (write may have succeeded!)
    const c502 = createAisRestClient({
      auth: { mode: 'token', session: SAMPLE_SESSION },
      fetch: vi.fn(async () => new Response('Bad Gateway', { status: 502 })),
    })
    await expect(c502.invoke('ORCH_MUTATE', { inputs: [] })).rejects.toBeInstanceOf(
      OutcomeUnknownError,
    )

    // 4. HTTP 400 -> plain Error (not OutcomeUnknownError)
    const c400 = createAisRestClient({
      auth: { mode: 'token', session: SAMPLE_SESSION },
      fetch: vi.fn(async () => jsonResponse({ message: 'Bad input' }, 400)),
    })
    const err400 = await c400.invoke('ORCH_MUTATE', { inputs: [] }).catch((e: unknown) => e)
    expect(err400).toBeInstanceOf(Error)
    expect(err400).not.toBeInstanceOf(OutcomeUnknownError)

    // 5. Dropped socket -> OutcomeUnknownError
    const cDrop = createAisRestClient({
      auth: { mode: 'token', session: SAMPLE_SESSION },
      fetch: vi.fn(async () => {
        throw new TypeError('Network request failed')
      }),
    })
    await expect(cDrop.invoke('ORCH_MUTATE', { inputs: [] })).rejects.toBeInstanceOf(
      OutcomeUnknownError,
    )

    // 6. Unreadable 200 HTML/truncated body -> OutcomeUnknownError
    const cHtml = createAisRestClient({
      auth: { mode: 'token', session: SAMPLE_SESSION },
      fetch: vi.fn(async () => new Response('<html>SSO login</html>', { status: 200 })),
    })
    await expect(cHtml.invoke('ORCH_MUTATE', { inputs: [] })).rejects.toBeInstanceOf(
      OutcomeUnknownError,
    )

    // 7. Hung request -> aborts AbortSignal & throws OrchestrationTimeoutError
    let aborted = false
    const cHang = createAisRestClient({
      auth: { mode: 'token', session: SAMPLE_SESSION },
      timeoutMs: 30,
      fetch: vi.fn(
        async (_url: URL | RequestInfo, init?: RequestInit) =>
          new Promise<Response>(() => {
            init?.signal?.addEventListener('abort', () => {
              aborted = true
            })
          }),
      ),
    })
    await expect(cHang.invoke('ORCH_MUTATE', { inputs: [] })).rejects.toBeInstanceOf(
      OrchestrationTimeoutError,
    )
    expect(aborted).toBe(true)
  })
})
