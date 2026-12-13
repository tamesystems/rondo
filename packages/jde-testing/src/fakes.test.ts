import { describe, expect, it } from 'vite-plus/test'

import {
  browseResponse,
  createFakeHost,
  createFakeOrchestrationClient,
  createMockFetch,
  embeddedHostWindow,
} from './index.ts'

describe('createFakeOrchestrationClient', () => {
  it('records orchestration invocations and optional capabilities/discovery/services', async () => {
    const { client, calls, serviceCalls } = createFakeOrchestrationClient(
      (call) => ({ echoed: call.orchestration, jde__status: 'SUCCESS' }),
      {
        discovered: [
          {
            name: 'DEMO_ORCH_ADJUST',
            description: 'Demo inventory adjustment',
            inputFormat: 'JDE Standard',
            inputs: [{ name: 'Item', type: 'String', required: true }],
          },
        ],
        capabilities: { aisVersion: '9.2.26.2', capabilities: ['orchestrator', 'grid'] },
        serviceHandler: (service, payload) => ({ service, payload }),
        fileHandler: (orchestration, _payload, files, options) => ({
          orchestration,
          fileCount: files?.length ?? 0,
          isDownload: options?.isDownload ?? false,
        }),
      },
    )

    const reply = await client.invoke('DEMO_ORCH_ADJUST', {
      inputs: [{ name: 'Item', value: 'ITEM-1001' }],
    })
    expect(reply).toEqual({ echoed: 'DEMO_ORCH_ADJUST', jde__status: 'SUCCESS' })
    expect(calls).toEqual([
      {
        orchestration: 'DEMO_ORCH_ADJUST',
        payload: { inputs: [{ name: 'Item', value: 'ITEM-1001' }] },
      },
    ])

    const serviceReply = await client.callAISService?.(
      '/discover.ais',
      { include: true },
      {
        version: 'v2',
        method: 'POST',
        path: ['orchestrations'],
      },
    )
    expect(serviceReply).toEqual({ service: '/discover.ais', payload: { include: true } })
    expect(serviceCalls).toEqual([
      {
        service: '/discover.ais',
        payload: { include: true },
        version: 'v2',
        method: 'POST',
        path: ['orchestrations'],
      },
    ])

    const discovered = await client.discover?.()
    expect(discovered).toHaveLength(1)
    expect(discovered?.[0]?.name).toBe('DEMO_ORCH_ADJUST')

    const caps = await client.capabilities?.()
    expect(caps?.capabilities).toEqual(['orchestrator', 'grid'])

    const fileReply = await client.invokeWithFiles?.(
      'DEMO_UPLOAD',
      { inputs: [] },
      [{ fileName: 'proof.txt', mimeType: 'text/plain', bytes: new Uint8Array([65, 66]) }],
      { isDownload: false },
    )
    expect(fileReply).toEqual({ orchestration: 'DEMO_UPLOAD', fileCount: 1, isDownload: false })
  })

  it('omits optional client methods when handlers are not configured', () => {
    const { client } = createFakeOrchestrationClient(() => ({}))
    expect('callAISService' in client).toBe(false)
    expect('discover' in client).toBe(false)
    expect('capabilities' in client).toBe(false)
    expect('invokeWithFiles' in client).toBe(false)
  })
})

describe('browseResponse', () => {
  it('builds a default ServiceRequest1 browse envelope and optional summary metadata', () => {
    const basic = browseResponse('fs_DATABROWSE_F41021', [{ F41021_ITM: '1001' }])
    expect(basic).toEqual({
      ServiceRequest1: {
        fs_DATABROWSE_F41021: {
          data: {
            gridData: {
              rowset: [{ F41021_ITM: '1001' }],
            },
          },
        },
      },
    })

    const withSummary = browseResponse('fs_DATABROWSE_F41021', [{ F41021_ITM: '1001' }], {
      serviceIndex: 2,
      summaryRecords: 1,
      moreRecords: false,
    })
    expect(withSummary).toEqual({
      ServiceRequest2: {
        fs_DATABROWSE_F41021: {
          data: {
            gridData: {
              rowset: [{ F41021_ITM: '1001' }],
              summary: { records: 1, moreRecords: false },
            },
          },
        },
      },
    })
  })
})

describe('createFakeHost', () => {
  it('provides a jde-jas compatible hostWindow and OrchestrationClient backed by AISProxy', async () => {
    const fake = createFakeHost({
      userId: 'OP_100',
      userName: 'Warehouse Operator',
      environment: 'JDV920',
      role: 'WAREHOUSE',
      userInfo: { addressNumber: '4242', lang: 'EN' },
      respond: (cb, orchestration, payload) => {
        cb({ jde__status: 'SUCCESS', orchestration, payload })
      },
      respondService: (cb, service, payload) => {
        cb({ service, payload })
      },
      respondFiles: (cb, orchestration, _payload, files, isDownload) => {
        cb({ orchestration, files: files?.map((f) => f.name) ?? [], isDownload })
      },
    })

    expect(fake.hostWindow.top).toBe(fake.host)
    expect(embeddedHostWindow(fake.host).top).toBe(fake.host)
    expect(fake.host.getUserId()).toBe('OP_100')
    expect(fake.host.getUserName?.()).toBe('Warehouse Operator')
    expect(fake.host.getEnvironment?.()).toBe('JDV920')
    expect(fake.host.getRole?.()).toBe('WAREHOUSE')
    expect(fake.host.getUserInfo?.()).toEqual({ addressNumber: '4242', lang: 'EN' })

    const invokeResult = await fake.client.invoke('DEMO_MOVE', { inputs: [] })
    expect(invokeResult).toEqual({
      jde__status: 'SUCCESS',
      orchestration: 'DEMO_MOVE',
      payload: { inputs: [] },
    })
    expect(fake.calls).toEqual([['DEMO_MOVE', { inputs: [] }]])

    const serviceResult = await fake.client.callAISService?.(
      '/capabilities.ais',
      {},
      { version: 'v2', method: 'GET' },
    )
    expect(serviceResult).toEqual({ service: '/capabilities.ais', payload: {} })
    expect(fake.serviceCalls).toHaveLength(1)

    const fileResult = await fake.client.invokeWithFiles?.(
      'DEMO_ATTACH',
      { inputs: [] },
      [{ fileName: 'label.zpl', mimeType: 'text/plain', bytes: new Uint8Array([94, 88, 65]) }],
      { isDownload: false },
    )
    expect(fileResult).toEqual({
      orchestration: 'DEMO_ATTACH',
      files: ['label.zpl'],
      isDownload: false,
    })
  })

  it('records E1 shell launchers and parses capabilities/discover payloads', () => {
    const fake = createFakeHost({
      enableRunE1App: true,
      enableRunE1UBE: true,
      enableLaunchE1Page: true,
      enableFastPath: true,
    })

    fake.host.runE1App?.('P4114', 'W4114A', 'ZJDE0001', 'G41', 'Adjust', 'tmpl', 'data', 1)
    fake.host.runE1UBE?.('R41540', 'SUBMIT', 'XJDE0001', '0')
    fake.host.launchE1Page?.('E1P_DEMO', 'nav')
    fake.host.doFastPath?.('P4114')

    expect(fake.appLaunches[0]?.appId).toBe('P4114')
    expect(fake.ubeLaunches[0]?.ubeId).toBe('R41540')
    expect(fake.pageLaunches[0]?.pageKey).toBe('E1P_DEMO')
    expect(fake.fastPathCalls).toEqual(['P4114'])

    const parsedCaps = fake.parseCapabilitiesResponse({
      aisVersion: '9.2.26.2',
      capabilityList: [{ name: 'grid' }],
    })
    expect(parsedCaps.capabilities).toEqual(['grid'])
  })
})

describe('createMockFetch', () => {
  it('records normalized requests and builds DOM-free FetchResponseLike replies', async () => {
    const mock = createMockFetch((req) => ({
      status: 201,
      headers: { 'X-Trace-Id': 'trace-123' },
      body: { receivedUrl: req.url, receivedBody: req.body },
    }))

    const response = await mock.fetch('https://ais.example.com/jderest/orchestrator/DEMO_OP', {
      method: 'post',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok' },
      body: JSON.stringify({ item: '1001' }),
    })

    expect(response.ok).toBe(true)
    expect(response.status).toBe(201)
    expect(response.headers.get('x-trace-id')).toBe('trace-123')
    expect(response.headers.get('content-type')).toBe('application/json')

    const text = await response.text()
    expect(JSON.parse(text)).toEqual({
      receivedUrl: 'https://ais.example.com/jderest/orchestrator/DEMO_OP',
      receivedBody: { item: '1001' },
    })

    const buf = await response.arrayBuffer?.()
    expect(buf?.byteLength).toBeGreaterThan(0)
    expect(mock.requests).toHaveLength(1)
    expect(mock.requests[0]?.method).toBe('POST')
    expect(mock.requests[0]?.headers['authorization']).toBe('Bearer tok')
  })
})
