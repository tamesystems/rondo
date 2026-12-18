import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import {
  CAPABILITIES_SERVICE,
  DISCOVER_SERVICE,
  OrchestrationTimeoutError,
  OutcomeUnknownError,
  SERVICE_VERSION_2,
  addMediaObjectText,
  connectHost,
  createHttpOrchestrationClient,
  discoverWidgets,
  executeWidget,
  extractNextPageHref,
  fetchDataServiceNextPage,
  fetchJargonLabels,
  fetchUdcOptions,
  fetchWatchlistCount,
  findHost,
  getMediaObjectText,
  listMediaObjects,
  parseCapabilitiesResponse,
  parseDevProxy,
  parseDiscoverResponse,
  type EnterpriseOneHost,
} from './index.ts'
import { createFakeHost, embeddedWindow, type HostCallback } from './testing.ts'

const fakeHost = (respond?: (callback: HostCallback) => void) =>
  createFakeHost(respond === undefined ? {} : { respond })
const embeddedIn = embeddedWindow

describe('EnterpriseOne host', () => {
  it('finds the host on the top window', () => {
    const { host } = fakeHost()
    expect(findHost(embeddedIn(host))).toBe(host)
  })

  it('is not found when standalone, partial, or cross-origin', () => {
    expect(findHost(embeddedIn({}))).toBeUndefined()
    expect(findHost(embeddedIn({ AISProxy: {}, getUserId: () => 'U' }))).toBeUndefined()
    expect(findHost(embeddedIn({ AISProxy: { callOrchestration() {} } }))).toBeUndefined()
    expect(findHost(embeddedIn(null))).toBeUndefined()
    const crossOrigin = {
      get top(): never {
        throw new DOMException('Blocked', 'SecurityError')
      },
    }
    expect(findHost(crossOrigin as unknown as Window)).toBeUndefined()
  })

  it('reads identity from the host', () => {
    expect(connectHost(fakeHost().host).user).toEqual({
      userId: 'USER1',
      userName: 'User One',
      environment: 'JPD920',
    })
  })

  it('name and environment are optional', () => {
    const missing: EnterpriseOneHost = {
      AISProxy: { callOrchestration() {} },
      getUserId: () => 'U',
    }
    expect(connectHost(missing).user).toEqual({
      userId: 'U',
      userName: undefined,
      environment: undefined,
    })

    const failing: EnterpriseOneHost = {
      ...missing,
      getUserName: () => {
        throw new TypeError('not available')
      },
      getEnvironment: () => '',
    }
    expect(connectHost(failing).user).toEqual({
      userId: 'U',
      userName: undefined,
      environment: undefined,
    })
  })

  it('calls AISProxy (AIS v1, no version argument) and parses string responses', async () => {
    const { host, calls } = fakeHost((callback) => callback('{"jde__status":"SUCCESS"}'))
    const response = await connectHost(host).client.invoke('ORCH', { inputs: [] })
    expect(response).toEqual({ jde__status: 'SUCCESS' })
    expect(calls).toEqual([['ORCH', { inputs: [] }]])
  })

  it('calls host methods with the host as `this`', async () => {
    class Proxy {
      calls = 0
      callOrchestration(_: string, __: unknown, callback: HostCallback) {
        this.calls++
        callback({})
      }
    }
    class Top {
      AISProxy = new Proxy()
      user = 'USER1'
      getUserId() {
        return this.user
      }
      getUserName() {
        return `${this.user} name`
      }
    }
    const top = new Top()
    const e1 = connectHost(top)
    expect(e1.user).toMatchObject({ userId: 'USER1', userName: 'USER1 name' })
    await e1.client.invoke('ORCH', {})
    expect(top.AISProxy.calls).toBe(1)
  })
})

describe('transport failures', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('a host callback that never fires times out instead of hanging', async () => {
    const { host } = fakeHost(() => {})
    const invoke = connectHost(host, { timeoutMs: 10 }).client.invoke('ORCH', {})
    await expect(invoke).rejects.toBeInstanceOf(OrchestrationTimeoutError)
    await expect(invoke).rejects.toThrow(/may still have been processed/)
  })

  it('the default deadline is two minutes', async () => {
    vi.useFakeTimers()
    const { host } = fakeHost(() => {})
    const settled = vi.fn()
    connectHost(host).client.invoke('ORCH', {}).catch(settled)
    await vi.advanceTimersByTimeAsync(119_999)
    expect(settled).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(settled.mock.calls[0]![0]).toBeInstanceOf(OrchestrationTimeoutError)
  })

  it('malformed JSON from the host leaves the outcome unknown', async () => {
    const { host } = fakeHost((callback) => callback('{oops'))
    const invoke = connectHost(host).client.invoke('ORCH', {})
    await expect(invoke).rejects.toBeInstanceOf(OutcomeUnknownError)
    await expect(invoke).rejects.toThrow(/may still have been processed/)
  })

  it('a synchronous throw from AISProxy.callOrchestration leaves the outcome unknown', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { host } = fakeHost(() => {
      throw new Error('E1AJAX internal error')
    })
    const invoke = connectHost(host).client.invoke('ORCH', {})
    await expect(invoke).rejects.toBeInstanceOf(OutcomeUnknownError)
    await expect(invoke).rejects.toThrow(/couldn’t send ORCH/)
    errorSpy.mockRestore()
  })

  it.each([
    ['blank', '  '],
    ['not text', 12],
  ])('a user ID that is %s stops the connection, not the role lookup', (_, userId) => {
    const { host } = fakeHost(() => {})
    host.getUserId = () => userId as string
    expect(() => connectHost(host)).toThrow(/didn’t provide a user ID/)
  })

  it.each([
    ['not a function', 'JPD920'],
    ['returning a number', () => 5],
    [
      'throwing',
      () => {
        throw new Error('no session')
      },
    ],
  ])('an optional getter that is %s is left out, and the connection stands', (_, getter) => {
    const { host } = fakeHost(() => {})
    Object.assign(host, { getEnvironment: getter })
    expect(connectHost(host).user.environment).toBeUndefined()
  })

  it.each([
    ['a gateway error', () => new Response('bad gateway', { status: 502 })],
    [
      'a dropped connection',
      () => {
        throw new TypeError('Failed to fetch')
      },
    ],
  ])('dev: %s leaves the outcome unknown', async (_, respond) => {
    vi.stubGlobal('window', { location: { href: 'http://localhost:5173/' } })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => respond()),
    )
    await expect(createHttpOrchestrationClient('/ais').invoke('ORCH', {})).rejects.toBeInstanceOf(
      OutcomeUnknownError,
    )
  })

  it('dev: extracts JDE JSON error messages and keeps HTTP 500 unknown for Endpoint not defined', async () => {
    vi.stubGlobal('window', { location: { href: 'http://localhost:5173/' } })
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              message:
                'Endpoint not defined: DEMO_ORCH_HELD_ORDERS_GET. Add the orchestration, or make sure it is shared to this user.',
              status: 'ERROR',
            }),
            { status: 500, statusText: 'Internal Server Error' },
          ),
      ),
    )
    const err = await createHttpOrchestrationClient('/ais')
      .invoke('DEMO_ORCH_HELD_ORDERS_GET', {})
      .catch((caught: unknown) => caught)
    expect(err).toBeInstanceOf(Error)
    expect(err).toBeInstanceOf(OutcomeUnknownError)
    expect((err as Error).message).toBe(
      'Endpoint not defined: DEMO_ORCH_HELD_ORDERS_GET. Add the orchestration, or make sure it is shared to this user.',
    )
  })

  it('dev: keeps generic HTTP 500 JSON errors as OutcomeUnknownError with a clean message', async () => {
    vi.stubGlobal('window', { location: { href: 'http://localhost:5173/' } })
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ message: 'Database connection reset' }), {
            status: 500,
            statusText: 'Internal Server Error',
          }),
      ),
    )
    const err = await createHttpOrchestrationClient('/ais')
      .invoke('ORCH', {})
      .catch((caught: unknown) => caught)
    expect(err).toBeInstanceOf(OutcomeUnknownError)
    expect((err as Error).message).toBe('Database connection reset')
  })

  it('dev: routes callAISService, discover, and capabilities through /__jderest/', async () => {
    vi.stubGlobal('window', { location: { href: 'http://localhost:5173/' } })
    const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const { pathname } = new URL(String(input))
      if (pathname === '/ais/__jderest/v2/dataservice') {
        return new Response(
          JSON.stringify({ fs_DATABROWSE_F4108: { data: { gridData: { rowset: [] } } } }),
          {
            status: 200,
          },
        )
      }
      if (pathname === '/ais/__jderest/discover') {
        return new Response(JSON.stringify({ orchestrations: [{ name: 'ORCH_LIVE' }] }), {
          status: 200,
        })
      }
      if (pathname === '/ais/__jderest/v2/defaultconfig' && init?.method === 'GET') {
        return new Response(JSON.stringify({ aisVersion: '9.2.26.2', capabilityList: [] }), {
          status: 200,
        })
      }
      return new Response('not found', { status: 404 })
    })
    vi.stubGlobal('fetch', fetchMock)
    const client = createHttpOrchestrationClient('/ais')
    const browse = await client.callAISService?.('/dataservice.ais', { targetName: 'F4108' })
    expect(browse).toEqual({ fs_DATABROWSE_F4108: { data: { gridData: { rowset: [] } } } })
    const discovered = await client.discover?.()
    expect(discovered?.map((o) => o.name)).toEqual(['ORCH_LIVE'])
    const caps = await client.capabilities?.()
    expect(caps?.aisVersion).toBe('9.2.26.2')
  })

  it.each([
    ['an absolute URL', 'https://elsewhere.example/x', 'https%3A%2F%2Felsewhere.example%2Fx'],
    ['a rooted path', '/other', '%2Fother'],
    ['a traversal', '../other', '..%2Fother'],
    ['a query', 'ORCH?x=1', 'ORCH%3Fx%3D1'],
  ])('dev: %s stays one segment under the endpoint', async (_, name, encoded) => {
    vi.stubGlobal('window', { location: { href: 'http://localhost:5173/' } })
    const fetchMock = vi.fn(async (_url: string | URL) => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    await createHttpOrchestrationClient('/ais').invoke(name, {})
    expect(String(fetchMock.mock.calls[0]![0])).toBe(`http://localhost:5173/ais/${encoded}`)
  })

  it('dev: a request is a JSON POST of the payload, and its reply reaches the caller', async () => {
    vi.stubGlobal('window', { location: { href: 'http://localhost:5173/' } })
    const fetchMock = vi.fn(
      async (_url: URL, _init: RequestInit) => new Response('{"order":"42"}', { status: 200 }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const payload = { inputs: [{ name: 'Name', value: 'a' }] }
    await expect(createHttpOrchestrationClient('/ais').invoke('ORCH', payload)).resolves.toEqual({
      order: '42',
    })
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
  })

  it('dev: a dot-segment orchestration name is refused', async () => {
    vi.stubGlobal('window', { location: { href: 'http://localhost:5173/' } })
    await expect(
      Promise.resolve().then(() => createHttpOrchestrationClient('/ais').invoke('..', {})),
    ).rejects.toThrow(/Invalid/)
  })

  it('dev: a reply is read only as far as the limit, even if it would have parsed', async () => {
    vi.stubGlobal('window', { location: { href: 'http://localhost:5173/' } })
    let chunksRead = 0
    const padding = new TextEncoder().encode(' '.repeat(1_000_000))
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksRead += 1
        controller.enqueue(chunksRead === 1 ? new TextEncoder().encode('{}') : padding)
        if (chunksRead === 50) {
          controller.close()
        }
      },
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(body, { status: 200 })),
    )
    await expect(createHttpOrchestrationClient('/ais').invoke('ORCH', {})).rejects.toBeInstanceOf(
      OutcomeUnknownError,
    )
    expect(chunksRead).toBeLessThan(45)
  })

  it('a reply too long to read leaves the outcome unknown', async () => {
    const { host } = fakeHost((callback) => callback(`"${'x'.repeat(10_000_001)}"`))
    await expect(connectHost(host).client.invoke('ORCH', {})).rejects.toBeInstanceOf(
      OutcomeUnknownError,
    )
  })

  it('dev: a successful status with an unreadable body leaves the outcome unknown', async () => {
    vi.stubGlobal('window', { location: { href: 'http://localhost:5173/' } })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('<html>', { status: 200 })),
    )
    const invoke = createHttpOrchestrationClient('/ais').invoke('ORCH', {})
    await expect(invoke).rejects.toBeInstanceOf(OutcomeUnknownError)
  })

  it.each([200, 500])(
    'dev HTTP times out and aborts when a %i body never finishes',
    async (status) => {
      vi.stubGlobal('window', { location: { href: 'http://localhost:5173/' } })
      let signal: AbortSignal | undefined
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: URL, init: RequestInit) => {
          signal = init.signal ?? undefined
          return new Response(new ReadableStream({ start() {} }), { status })
        }),
      )
      const client = createHttpOrchestrationClient('/ais', { timeoutMs: 10 })
      await expect(client.invoke('ORCH', {})).rejects.toBeInstanceOf(OrchestrationTimeoutError)
      expect(signal?.aborted).toBe(true)
    },
  )
})

describe('parseDevProxy', () => {
  const base = { VITE_AIS_PROXY_PATH: '/ais', AIS_URL: 'https://ais.example' }

  it('is off without a proxy path', () => {
    expect(parseDevProxy({})).toBeUndefined()
  })

  it('collects the settings, with credentials joined for the proxy', () => {
    expect(parseDevProxy({ ...base, AIS_USERNAME: 'u', AIS_PASSWORD: 'p' })).toEqual({
      path: '/ais',
      target: 'https://ais.example',
      insecureTls: false,
      auth: 'u:p',
    })
  })

  it('keeps a password exactly as written', () => {
    const proxy = parseDevProxy({ ...base, AIS_USERNAME: 'u', AIS_PASSWORD: ' pass word ' })
    expect(proxy?.auth).toBe('u: pass word ')
  })

  it.each([
    ['no target', { VITE_AIS_PROXY_PATH: '/ais' }, /AIS_URL/],
    ['a bad target', { ...base, AIS_URL: 'ais' }, /AIS_URL/],
    ['a username alone', { ...base, AIS_USERNAME: 'u' }, /AIS_PASSWORD/],
    ['a password alone', { ...base, AIS_PASSWORD: 'p' }, /AIS_USERNAME/],
    ['an unknown TLS value', { ...base, AIS_INSECURE_TLS: 'yes' }, /AIS_INSECURE_TLS/],
  ])('fails early on %s', (_, environment, message) => {
    expect(() => parseDevProxy(environment)).toThrow(message)
  })
})

describe('optional /discover.ais support', () => {
  it('parses /discover.ais orchestration lists, deduplicates, and sorts naturally', () => {
    const discovered = parseDiscoverResponse({
      orchestrations: [
        {
          name: 'ORCH_10',
          description: ' Tenth ',
          inputFormat: 'JDE Standard',
          inputs: [
            { name: 'Branch_Plant', type: 'String' },
            { name: 'Branch_Plant', type: 'String' },
            { name: 'Qty', type: 'Numeric' },
          ],
        },
        {
          name: 'ORCH_2',
          inputs: ['Order_Number'],
        },
        { name: '   ' },
        null,
      ],
    })
    expect(discovered).toEqual([
      {
        name: 'ORCH_2',
        description: '',
        inputFormat: undefined,
        inputs: [{ name: 'Order_Number', type: 'String' }],
      },
      {
        name: 'ORCH_10',
        description: 'Tenth',
        inputFormat: 'JDE Standard',
        inputs: [
          { name: 'Branch_Plant', type: 'String' },
          { name: 'Qty', type: 'Numeric' },
        ],
      },
    ])
  })

  it('prefers window.callAISService and window.DISCOVER_SERVICE when present', async () => {
    const { host } = fakeHost()
    const calls: unknown[][] = []
    const pageWindow = {
      DISCOVER_SERVICE: '/discover.ais',
      callAISService(input: unknown, service: string, cb: HostCallback) {
        calls.push([input, service])
        cb(JSON.stringify({ orchestrations: [{ name: 'ORCH_A', inputs: [] }] }))
      },
    }
    const e1 = connectHost(host, { pageWindow })
    expect('discover' in e1.client).toBe(true)
    const result = await e1.client.discover!()
    expect(calls).toEqual([[{}, DISCOVER_SERVICE]])
    expect(result).toEqual([
      { name: 'ORCH_A', description: '', inputFormat: undefined, inputs: [] },
    ])
  })

  it('falls back to top.AISProxy.callService when pageWindow has no helper', async () => {
    const { host, serviceCalls } = createFakeHost({
      respondService(cb) {
        cb({ orchestrations: [{ name: 'ORCH_B', inputFormat: 'Generic', inputs: [] }] })
      },
    })
    const e1 = connectHost(host, { pageWindow: {} })
    const result = await e1.client.discover!()
    expect(serviceCalls).toEqual([{ service: DISCOVER_SERVICE, payload: {} }])
    expect(result).toEqual([
      { name: 'ORCH_B', description: '', inputFormat: 'Generic', inputs: [] },
    ])
  })

  it('clones payload before AISProxy.callService mutates it', async () => {
    const { host, serviceCalls } = createFakeHost({
      respondService(cb, _service, payload) {
        ;(payload as Record<string, unknown>).aliasNaming = true
        ;(payload as Record<string, unknown>).outputType = ''
        cb({ fs_DATABROWSE_F4201: { data: { gridData: { rowset: [] } } } })
      },
    })
    const original = Object.freeze({ targetName: 'F4201', targetType: 'table' })
    const e1 = connectHost(host, { pageWindow: {} })
    await e1.client.callAISService!('/dataservice.ais', original, { version: SERVICE_VERSION_2 })
    expect(serviceCalls).toHaveLength(1)
    expect(serviceCalls[0]!.service).toBe('/dataservice.ais')
    expect(serviceCalls[0]!.version).toBe(SERVICE_VERSION_2)
    expect(original).toEqual({ targetName: 'F4201', targetType: 'table' })
  })

  it('preserves rich live /discover.ais metadata and parses /capabilities.ais', async () => {
    const discovered = parseDiscoverResponse({
      orchestrations: [
        {
          name: 'ORCH_UPLOAD_INVOICE',
          omwObjectName: 'ORCH_2109300001',
          udoGroup: 'AP_AUTOMATION',
          version: '3',
          scheduleUDOName: 'SCH_AP_NIGHTLY',
          description: 'Uploads an invoice PDF and creates a voucher.',
          inputFormat: 'JDE Standard',
          containsContinueOnError: true,
          inputs: [
            { name: 'Supplier_AN8', type: 'Numeric', required: true },
            { name: 'Invoice_Note', type: 'String', required: false },
          ],
          outputs: [{ name: 'Voucher_Number', type: 'Numeric' }],
          fileInputs: true,
          fileInputsRequired: true,
          fileOutputs: false,
        },
      ],
    })
    expect(discovered).toEqual([
      {
        name: 'ORCH_UPLOAD_INVOICE',
        omwObjectName: 'ORCH_2109300001',
        udoGroup: 'AP_AUTOMATION',
        version: '3',
        scheduleUDOName: 'SCH_AP_NIGHTLY',
        description: 'Uploads an invoice PDF and creates a voucher.',
        inputFormat: 'JDE Standard',
        containsContinueOnError: true,
        inputs: [
          { name: 'Supplier_AN8', type: 'Numeric', required: true },
          { name: 'Invoice_Note', type: 'String', required: false },
        ],
        outputs: [{ name: 'Voucher_Number', type: 'Numeric' }],
        fileInputs: true,
        fileInputsRequired: true,
        fileOutputs: false,
      },
    ])

    const caps = parseCapabilitiesResponse({
      aisVersion: '9.2.26.2',
      keepJasSessionOpen: true,
      capabilityList: [{ name: 'orchestrator' }, { name: 'dataservice' }, { name: 'orchestrator' }],
    })
    expect(caps).toEqual({
      aisVersion: '9.2.26.2',
      keepJasSessionOpen: true,
      capabilities: ['orchestrator', 'dataservice'],
    })

    const { host, serviceCalls } = createFakeHost({
      respondService(cb, service) {
        if (service === CAPABILITIES_SERVICE) {
          cb({
            aisVersion: '9.2.26.2',
            keepJasSessionOpen: true,
            capabilityList: ['orchestrator', 'jargon'],
          })
          return
        }
        cb({})
      },
    })
    const e1 = connectHost(host, { pageWindow: {} })
    expect(await e1.client.capabilities!()).toEqual({
      aisVersion: '9.2.26.2',
      keepJasSessionOpen: true,
      capabilities: ['orchestrator', 'jargon'],
    })
    expect(serviceCalls[0]!.service).toBe(CAPABILITIES_SERVICE)
  })

  it('hydrates profile in a single getUserInfo() call without redundant getUserId/getEnvironment sync XHRs', () => {
    const getUserIdSpy = vi.fn(() => 'FALLBACK')
    const getEnvSpy = vi.fn(() => 'FALLBACK_ENV')
    const { host } = createFakeHost({
      userInfo: {
        userId: 'JDEUSER',
        fullName: 'Jane Analyst',
        env: 'JDV920',
        role: 'FIN_MGR',
        addressNumber: 4242,
        servicePack: '9.2.26.2',
        locale: 'en_US',
        country: 'US',
        lang: 'en',
        simpleDateFormat: 'MM/dd/yyyy',
        dateSeperator: '/',
        decimalFormat: '.',
        userTimeZone: 'America/New_York',
      },
    })
    host.getUserId = getUserIdSpy
    host.getEnvironment = getEnvSpy
    const e1 = connectHost(host, { pageWindow: {} })
    expect(e1.user).toEqual({
      userId: 'JDEUSER',
      userName: 'Jane Analyst',
      environment: 'JDV920',
      role: 'FIN_MGR',
      addressNumber: '4242',
      servicePack: '9.2.26.2',
      locale: 'en_US',
      country: 'US',
      language: 'en',
      dateFormat: 'MM/dd/yyyy',
      dateSeparator: '/',
      decimalFormat: '.',
      timeZone: 'America/New_York',
    })
    expect(getUserIdSpy).not.toHaveBeenCalled()
    expect(getEnvSpy).not.toHaveBeenCalled()
  })

  it('leaves discover undefined when neither page helper nor AISProxy exposes callService', () => {
    const { host } = fakeHost()
    const e1 = connectHost(host, { pageWindow: {} })
    expect('callAISService' in e1.client).toBe(false)
    expect('discover' in e1.client).toBe(false)
    expect('capabilities' in e1.client).toBe(false)
  })

  it('wires 8-argument top.runE1App with menuSysCode, taskName, interconnect values, and mode', () => {
    const { host, appLaunches } = createFakeHost({ enableRunE1App: true })
    const e1 = connectHost(host, { pageWindow: {} })
    expect(typeof e1.openApp).toBe('function')
    expect(e1.openApp!({ appId: 'P4210', formId: 'W4210E', params: { '2': 'SO|BAD' } })).toBe(false)
    expect(appLaunches).toEqual([])
    const ok = e1.openApp!({
      appId: 'p4210',
      formId: 'w4210e',
      version: 'zjde0001',
      params: { '1': '240118', '2': 'SO' },
    })
    expect(ok).toBe(true)
    expect(appLaunches).toEqual([
      {
        appId: 'P4210',
        formId: 'W4210E',
        version: 'ZJDE0001',
        menuSysCode: '',
        taskName: '',
        formDSTmpl: '|1|2|',
        formDSData: '|240118|SO|',
        mode: 1,
      },
    ])
  })

  it('wires 7-argument pageWindow.runE1App without trailing mode argument', () => {
    const { host } = fakeHost()
    const pageCalls: unknown[][] = []
    const e1 = connectHost(host, {
      pageWindow: {
        runE1App(...args: unknown[]) {
          pageCalls.push(args)
        },
      },
    })
    expect(e1.openApp!({ appId: 'P01012', formId: 'W01012B', params: { '1': '4242' } })).toBe(true)
    expect(pageCalls).toEqual([['P01012', 'W01012B', '', '', '', '|1|', '|4242|']])
  })

  it('wires optional runE1UBE, launchE1Page, and AISProxy.callOrchestrationHandleFiles', async () => {
    const fileCalls: unknown[][] = []
    const { host, ubeLaunches, pageLaunches } = createFakeHost({
      enableRunE1UBE: true,
      enableLaunchE1Page: true,
      respondFiles(cb, orchestration, payload, files, isDownload) {
        fileCalls.push([orchestration, payload, files?.length ?? 0, isDownload])
        cb({ jde__status: 'SUCCESS' })
      },
    })
    const e1 = connectHost(host, { pageWindow: {} })
    expect(e1.runUbe!({ ubeId: 'r014021', version: 'xjde0001' })).toBe(true)
    expect(ubeLaunches).toEqual([
      { ubeId: 'R014021', launchAction: '', version: 'XJDE0001', promptPO: '' },
    ])
    expect(e1.openPage!('E1P_EXAMPLE_0001', 'nav')).toBe(true)
    expect(pageLaunches).toEqual([{ pageKey: 'E1P_EXAMPLE_0001', pageNav: 'nav' }])
    await expect(
      e1.client.invokeWithFiles!('ORCH_UPLOAD', { inputs: [] }, [], { isDownload: false }),
    ).resolves.toEqual({ jde__status: 'SUCCESS' })
    expect(fileCalls).toEqual([['ORCH_UPLOAD', { inputs: [] }, 0, false]])
  })

  it('rejects invalid EnterpriseOne app or form identifiers before calling runE1App', () => {
    const { host, appLaunches } = createFakeHost({ enableRunE1App: true })
    const e1 = connectHost(host, { pageWindow: {} })
    expect(() => e1.openApp!({ appId: 'javascript:alert(1)', formId: 'W4210E' })).toThrow(
      /Application ID/i,
    )
    expect(() => e1.openApp!({ appId: 'P4210', formId: 'BAD FORM' })).toThrow(/Form ID/i)
    expect(appLaunches).toEqual([])
  })

  it('wires SSO detection, CHP_SP UDO authority, RTL/a11y, Fast Path, Work Center, close guard, adhoc query, and CafeOne', async () => {
    const fastPaths: string[] = []
    const closeGuards: boolean[] = []
    const queryLaunches: unknown[][] = []
    const watchlistLaunches: unknown[][] = []
    const emailPayloads: Record<string, unknown>[] = []
    const meetingPayloads: Record<string, unknown>[] = []
    let msgCenterCalls = 0
    let recentReportCalls = 0

    const { host } = createFakeHost({
      respond(cb) {
        cb('<html><body>Oracle SSO Login</body></html>')
      },
    })
    Object.assign(host, {
      CheckForOracleSSOLoginPage: (text: string) => text.includes('Oracle SSO Login'),
      CHP_SP: {
        userHasCreateAuthority: true,
        userHasPublishAuthority: false,
        userHasReserveAuthority: true,
        activeE1page: { omwObjectName: 'E1P_TEST', prodCode: '55', name: 'Test Page' },
      },
      jdeMenuParent: { isRtlEnabled: true, isAccessibilityEnabled: true },
      doFastPath: (cmd: string) => fastPaths.push(cmd),
      openMessageCenter: () => {
        msgCenterCalls += 1
      },
      sendEmailRequest: (payload: Record<string, unknown>) => emailPayloads.push(payload),
      sendMeetingInviteRequest: (payload: Record<string, unknown>) => meetingPayloads.push(payload),
      syncRecentReports: () => {
        recentReportCalls += 1
      },
      setCloseMainWin: (allow: boolean) => closeGuards.push(allow),
      runE1App: () => {},
      runE1AppWithQuery: (...args: unknown[]) => queryLaunches.push(args),
      runE1AppFromWatchlist: (...args: unknown[]) => watchlistLaunches.push(args),
      formInterconnectAvailable: () => true,
      getFormInterconnectById: (id: string) => (id === '1' ? '240118' : ''),
    })

    const e1 = connectHost(host, { pageWindow: {} })
    expect(e1.user.isRtl).toBe(true)
    expect(e1.user.accessibilityMode).toBe(true)
    expect(e1.user.udoAuthority).toEqual({ canCreate: true, canPublish: false, canReserve: true })
    expect(e1.user.activePage).toEqual({
      omwObjectName: 'E1P_TEST',
      prodCode: '55',
      name: 'Test Page',
    })

    await expect(e1.client.invoke('ORCH_TEST', {})).rejects.toThrow(
      /session appears to have expired/i,
    )
    expect(e1.openFastPath!('WSJ')).toBe(true)
    expect(fastPaths).toEqual(['WSJ'])
    expect(() => e1.openFastPath!('bad;rm')).toThrow(/Fast Path/i)
    expect(e1.openMessageCenter!()).toBe(true)
    expect(msgCenterCalls).toBe(1)
    expect(
      e1.sendE1Email!({
        formTitle: 'Held Order 240118',
        parameterizedURL: 'https://jde.example/jde/E1Menu.maf?id=240118',
        recipients: 'buyer@example.com',
        showParameterizedURL: true,
        mailtoInNewWindow: true,
      }),
    ).toBe(true)
    expect(emailPayloads).toEqual([
      {
        formTitle: 'Held Order 240118',
        parameterizedURL: 'https://jde.example/jde/E1Menu.maf?id=240118',
        emailReceipients: 'buyer@example.com',
        showParameterizedURL: true,
        mailtoInNewWindow: true,
      },
    ])
    expect(
      e1.sendE1MeetingInvite!({
        formTitle: 'Hold Review',
        parameterizedURL: 'https://jde.example/jde/E1Menu.maf?id=240118',
        recipients: 'planner@example.com',
        showParameterizedURL: true,
        useThunderbird: false,
      }),
    ).toBe(true)
    expect(meetingPayloads).toEqual([
      {
        formTitle: 'Hold Review',
        parameterizedURL: 'https://jde.example/jde/E1Menu.maf?id=240118',
        meetingInviteReceipients: 'planner@example.com',
        showParameterizedURL: true,
        useThunderbird: false,
      },
    ])
    expect(e1.syncRecentReports!(true)).toBe(true)
    expect(recentReportCalls).toBe(1)
    e1.setCloseGuard!(false)
    e1.setCloseGuard!(true)
    expect(closeGuards).toEqual([false, true])
    expect(e1.readCafeOneInterconnect!('1')).toBe('240118')

    expect(
      e1.openApp!({
        appId: 'P4210',
        formId: 'W4210E',
        adhocQueryJSON: { matchType: 'MATCH_ALL', condition: [] },
      }),
    ).toBe(true)
    expect(queryLaunches).toHaveLength(1)
    expect(queryLaunches[0]![6]).toBe('{"matchType":"MATCH_ALL","condition":[]}')

    expect(e1.openApp!({ appId: 'P4210', formId: 'W4210E', watchlistId: 'WL_HELD_ORDERS' })).toBe(
      true,
    )
    expect(watchlistLaunches).toEqual([['P4210', 'W4210E', '', 'WL_HELD_ORDERS']])
  })

  it('provides typed AIS servlet helpers for UDCs, Jargon, cursor pagination, Watchlists, Widgets, and Media Objects', async () => {
    const { host, serviceCalls } = createFakeHost({
      respondService(cb, service, payload) {
        if (service === '/dataservice.ais') {
          // Live Tools 9.2.26.2 default v2 wraps cell values in `{ internalValue, value }`.
          cb({
            fs_DATABROWSE_F0005: {
              data: {
                gridData: {
                  rowset: [
                    {
                      F0005_KY: { internalValue: 'C1', value: 'C1' },
                      F0005_DL01: { internalValue: 'Credit Hold', value: 'Credit Hold' },
                    },
                    {
                      F0005_KY: 'M1',
                      F0005_DL01: 'Margin Hold',
                      F0005_DL02: 'Approval Required',
                    },
                  ],
                },
              },
              links: [{ rel: 'next', href: '/jderest/v2/dataservice/next?stackId=1&stateId=2' }],
            },
          })
          return
        }
        if (service === '/dataservice/next.ais') {
          cb({
            fs_DATABROWSE_F4201: { data: { gridData: { rowset: [{ F4201_DOCO: '240999' }] } } },
            echo: payload,
          })
          return
        }
        if (service === '/jargonservice.ais') {
          expect(payload).toMatchObject({
            requestedDataItems: [{ szDict: 'DOCO' }, { szDict: 'OTOT' }],
          })
          cb({
            requestedItems: [
              { szDict: 'DOCO', colTitle: 'Order Number' },
              { szDict: 'OTOT', colTitle: 'Order Total' },
            ],
          })
          return
        }
        if (service === '/watchlist.ais') {
          cb({
            rowcount: { records: 14 },
            warningThreshold: 5,
            criticalThreshold: 10,
            name: 'Held Orders',
          })
          return
        }
        if (service === '/widget/discover.ais') {
          cb({ widgets: [{ id: 'WGT_OPEN_SO', name: 'Open Sales Orders', type: 'BADGE' }] })
          return
        }
        if (service === '/widget.ais') {
          cb({ value: 42 })
          return
        }
        if (service === '/file/list.ais') {
          cb({
            mediaObjects: [
              {
                sequence: 1,
                itemName: 'Invoice.pdf',
                moType: 'FILE',
                link: 'https://example.com/inv.pdf',
              },
            ],
          })
          return
        }
        if (service === '/file/gettext.ais') {
          cb({ text: 'Approved by credit team' })
          return
        }
        cb({ ok: true })
      },
    })
    const { client } = connectHost(host, { pageWindow: {} })

    const udcs = await fetchUdcOptions(client, '42', 'HC')
    expect(udcs).toEqual([
      { code: 'C1', description: 'Credit Hold' },
      { code: 'M1', description: 'Margin Hold', description2: 'Approval Required' },
    ])

    const labels = await fetchJargonLabels(client, ['F4201_DOCO', 'F4201.OTOT'])
    expect(labels).toEqual({ DOCO: 'Order Number', OTOT: 'Order Total' })

    const firstPage = await client.callAISService!('/dataservice.ais', { targetName: 'F0005' })
    const nextHref = extractNextPageHref(firstPage)
    expect(nextHref).toContain('stackId=1')
    const secondPage = (await fetchDataServiceNextPage(client, nextHref!)) as Record<
      string,
      unknown
    >
    expect(secondPage.echo).toEqual({ stackId: '1', stateId: '2' })

    const wl = await fetchWatchlistCount(client, 'WL_HELD')
    expect(wl).toEqual({
      watchlistId: 'WL_HELD',
      count: 14,
      status: 'critical',
      warningThreshold: 5,
      criticalThreshold: 10,
      label: 'Held Orders',
    })

    const widgets = await discoverWidgets(client)
    expect(widgets).toEqual([{ id: 'WGT_OPEN_SO', name: 'Open Sales Orders', type: 'BADGE' }])
    expect(await executeWidget(client, 'WGT_OPEN_SO')).toEqual({ value: 42 })
    expect(serviceCalls.find((c) => c.service === '/widget.ais')?.path).toEqual(['WGT_OPEN_SO'])

    const moList = await listMediaObjects(client, 'GT4201', ['240118', 'SO', '00001'])
    expect(moList[0]?.name).toBe('Invoice.pdf')
    expect(await getMediaObjectText(client, 'GT4201', ['240118', 'SO', '00001'])).toBe(
      'Approved by credit team',
    )
    expect(await addMediaObjectText(client, 'GT4201', ['240118', 'SO', '00001'], 'Note')).toEqual({
      ok: true,
    })
  })
})

describe('platform-neutral HTTP client URL resolution', () => {
  it('invokes absolute http(s) endpoints without relying on window.location', async () => {
    const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
    const originalLocation = Object.getOwnPropertyDescriptor(globalThis, 'location')
    const seen: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: URL | RequestInfo) => {
        if (typeof input === 'string') {
          seen.push(input)
        } else if (input instanceof URL) {
          seen.push(input.href)
        } else {
          seen.push(input.url)
        }
        return new Response(JSON.stringify({ jde__status: 'SUCCESS' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }),
    )
    Object.defineProperty(globalThis, 'window', {
      value: undefined,
      configurable: true,
      writable: true,
    })
    Object.defineProperty(globalThis, 'location', {
      value: undefined,
      configurable: true,
      writable: true,
    })
    try {
      const absoluteClient = createHttpOrchestrationClient(
        'https://ais.example.com/jderest/v3/orchestrator',
      )
      await expect(absoluteClient.invoke('ORCH_LOOKUP', { inputs: [] })).resolves.toEqual({
        jde__status: 'SUCCESS',
      })
      expect(seen).toEqual(['https://ais.example.com/jderest/v3/orchestrator/ORCH_LOOKUP'])

      const relativeClient = createHttpOrchestrationClient('/api/ais')
      await expect(
        Promise.resolve().then(() => relativeClient.invoke('ORCH_LOOKUP', { inputs: [] })),
      ).rejects.toThrow(/requires a browser origin or an absolute http\(s\) URL/i)
    } finally {
      if (originalWindow) {
        Object.defineProperty(globalThis, 'window', originalWindow)
      }
      if (originalLocation) {
        Object.defineProperty(globalThis, 'location', originalLocation)
      }
      vi.unstubAllGlobals()
    }
  })
})
