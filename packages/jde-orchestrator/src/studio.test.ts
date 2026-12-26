import { readFileSync } from 'node:fs'

import {
  AisAuthError,
  AisSessionExpiredError,
  OrchestrationTimeoutError,
  OutcomeUnknownError,
} from '@tamesystems/jde-ais'
import { describe, expect, it, vi } from 'vite-plus/test'

import { matchComponentByUdo, normalizeLifecycleState } from './index.ts'
import {
  buildJasLaunchUrl,
  classifyStudioRoute,
  createStudioReadClient,
  createStudioWriteClient,
  isAllowedStudioExecutePath,
  isAllowedStudioReadPath,
  isAllowedStudioWritePath,
  parseOpenApiCatalog3,
  parseStudioDependenciesWithCoverage,
  parseStudioTreeListWithCoverage,
  readStudioComponentTree,
  readStudioDependencies,
  classifyStudioReadError,
  parseStudioDependencies,
  parseStudioTreeList,
  probeStudioGatewayStatus,
  reconcileAmbiguousStudioWrite,
  STUDIO_AUTH_DEVICE,
  STUDIO_CANONICAL_ROUTES,
  STUDIO_EXECUTE_ROUTE_PREFIXES,
  STUDIO_GATEWAY_READ_ROUTE_PREFIXES,
  STUDIO_GATEWAY_WRITE_ROUTE_PREFIXES,
  STUDIO_READ_ROUTE_PREFIXES,
  STUDIO_WRITE_ROUTE_PREFIXES,
  StudioConflictError,
  type FetchResponseLike,
} from './studio.ts'

function jsonResponse(body: unknown, status = 200): FetchResponseLike {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json' },
    async text() {
      return typeof body === 'string' ? body : JSON.stringify(body)
    },
  }
}

describe('studio read-only allowlist guard (Gate 2)', () => {
  it('allows documented read-only Studio and public AIS routes', () => {
    expect(isAllowedStudioReadPath('/jderest/studio/getStudioVersion')).toBe(true)
    expect(isAllowedStudioReadPath('/jderest/studio/udo/getSingle/ORCH/ORCH_1')).toBe(true)
    expect(
      isAllowedStudioReadPath('/jderest/studio/udo/getTreeListForSubType/SREQ/FORM_REQUEST'),
    ).toBe(true)
    expect(isAllowedStudioReadPath('/jderest/discover')).toBe(true)
    expect(isAllowedStudioReadPath('/jderest/v3/open-api-catalog3')).toBe(true)
  })

  it('exports disjoint canonical Studio gateway read, write, and execute route lists', () => {
    expect(STUDIO_EXECUTE_ROUTE_PREFIXES).toEqual(['/jderest/studio/client/orchestrator/'])
    expect(isAllowedStudioExecutePath('/jderest/studio/client/orchestrator/ORCH_1')).toBe(true)
    expect(isAllowedStudioExecutePath('/jderest/studio/client/orchestrator/../save')).toBe(false)
    expect(STUDIO_GATEWAY_READ_ROUTE_PREFIXES).not.toContain('/jderest/studio/client/orchestrator/')
    expect(STUDIO_GATEWAY_WRITE_ROUTE_PREFIXES).toContain('/jderest/studio/workflow/create')
    expect(STUDIO_GATEWAY_WRITE_ROUTE_PREFIXES).toContain('/jderest/studio/workflow/activate')
    expect(STUDIO_GATEWAY_WRITE_ROUTE_PREFIXES).toContain('/jderest/studio/workflow/deactivate')
    expect(STUDIO_GATEWAY_WRITE_ROUTE_PREFIXES).not.toContain('/jderest/studio/udo/getnotes/')
    expect(STUDIO_GATEWAY_READ_ROUTE_PREFIXES).toContain('/jderest/studio/udo/getnotes/')
  })

  it.each([
    '/jderest/studio/udo/save/ORCH/ORCH_1',
    '/jderest/studio/udo/reserve/ORCH/ORCH_1',
    '/jderest/studio/udo/unreserve/ORCH/ORCH_1',
    '/jderest/studio/udo/delete/ORCH/ORCH_1',
    '/jderest/studio/udo/requestpublish/ORCH/ORCH_1',
    '/jderest/studio/udo/create/ORCH',
    '/jderest/studio/udo/getSingle/ORCH/../../save/ORCH/ORCH_1',
    '/jderest/studio/udo/getSingle/ORCH/%2e%2e/save',
    '/jderest/studio/udo/getSingle/ORCH/ORCH_1?action=delete',
    '/jderest/v2/formservice',
    '/jderest/orchestrator/ORCH_1',
  ])('refuses non-allowlisted or write path before dispatch: %s', async (blockedPath) => {
    expect(isAllowedStudioReadPath(blockedPath)).toBe(false)
    const fetchSpy = vi.fn(async () => jsonResponse({}))
    const client = createStudioReadClient({
      session: {
        endpoint: 'https://ais.example.com/jderest',
        token: 'tok-1',
        username: 'JDE_DEV',
        environment: 'JDV920',
        role: '*ALL',
      },
      fetch: fetchSpy,
    })

    await expect(client.requestReadJson('POST', blockedPath, {})).rejects.toThrow(
      /refused non-allowlisted path/i,
    )
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('rejects path-traversal UDO identifiers before invoking fetch', async () => {
    const fetchSpy = vi.fn(async () => jsonResponse({}))
    const client = createStudioReadClient({
      session: {
        endpoint: 'https://ais.example.com/jderest',
        token: 'tok-1',
        username: 'JDE_DEV',
        environment: 'JDV920',
        role: '*ALL',
      },
      fetch: fetchSpy,
    })

    await expect(client.getSingleUdo('ORCH', '../save/ORCH_1')).rejects.toThrow(
      /Invalid Studio path segment/,
    )
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})

describe('createStudioReadClient operations and parsers', () => {
  it('dispatches read endpoints with Studio headers and parses tree, UDO, deps, discover, and OpenAPI', async () => {
    const calls: { url: string; method?: string | undefined; headers?: unknown }[] = []
    const client = createStudioReadClient({
      session: {
        endpoint: 'https://ais.example.com/jderest',
        token: 'ais-token-abc',
        username: 'JDE_DEV',
        environment: 'JDV920',
        role: '*ALL',
      },
      fetch: async (url, init) => {
        calls.push({ url, method: init?.method, headers: init?.headers })
        if (url.endsWith('/getStudioVersion')) {
          return jsonResponse({ version: '9.2.26.2', defaultThreads: '10', maxThreads: '50' })
        }
        if (url.includes('/getTreeListForSubType/SREQ/FORM_REQUEST')) {
          return jsonResponse([
            {
              group: 'Shared',
              children: [
                {
                  attr: {
                    id: '4:SREQ_100',
                    name: 'SREQ_P4113',
                    description: 'Transfer',
                    prodCode: '41',
                  },
                },
              ],
            },
          ])
        }
        if (url.includes('/getSingle/ORCH/ORCH_1')) {
          return jsonResponse({
            activeObject: {
              omwObjectName: 'ORCH_1',
              name: 'ORCH_OrderRelease',
              udoType: 'ORCH',
              group: 'Shared',
              metaData: JSON.stringify({ name: 'ORCH_OrderRelease', orchestrationSteps: [] }),
            },
          })
        }
        if (url.includes('/dependencies/ORCH/ORCH_1')) {
          return jsonResponse([{ id: 'ORCH_CALLER', name: 'Caller', typeCode: 'ORCH', group: 4 }])
        }
        if (url.endsWith('/jderest/discover')) {
          return jsonResponse({
            orchestrations: [{ name: 'ORCH_OrderRelease', description: 'Release', inputs: [] }],
          })
        }
        if (url.endsWith('/jderest/v3/open-api-catalog3')) {
          return jsonResponse({
            paths: {
              '/jderest/orchestrator/ORCH_OrderRelease': {
                post: {
                  summary: 'Run release',
                  requestBody: {
                    content: {
                      'application/json': {
                        schema: { properties: { OrderNo: { type: 'string' } } },
                      },
                    },
                  },
                },
              },
            },
          })
        }
        if (url.endsWith('/getE1LaunchUrl')) {
          return jsonResponse({ genericInput: 'https://jas.example.com:8443/jde/E1Menu.maf' })
        }
        if (url.includes('/getTableOrView/F41021')) {
          return jsonResponse({
            fs_DATABROWSE_F41021: {
              data: {
                gridData: {
                  columnInfo: {
                    F41021_MCU: { ddAlias: 'MCU', title: 'Branch/Plant', dataType: 2 },
                  },
                },
              },
            },
          })
        }
        return jsonResponse({})
      },
    })

    const version = await client.getStudioVersion()
    expect(version).toEqual({ version: '9.2.26.2', defaultThreads: '10', maxThreads: '50' })
    const firstHeaders = calls[0]?.headers as Record<string, string> | undefined
    expect(firstHeaders?.['jde-AIS-Auth-Device']).toBe(STUDIO_AUTH_DEVICE)

    const forms = await client.listComponentTree('form_request')
    expect(forms).toHaveLength(1)
    expect(forms[0]).toMatchObject({
      componentId: 'form_request',
      omwObjectName: 'SREQ_100',
      lifecycle: 'shared',
    })

    const udo = await client.getSingleUdo('ORCH', 'ORCH_1')
    expect(udo.name).toBe('ORCH_OrderRelease')
    expect(udo.metaData['name']).toBe('ORCH_OrderRelease')

    const deps = await client.getDependencies('ORCH', 'ORCH_1')
    expect(deps[0]).toMatchObject({
      direction: 'usedBy',
      omwObjectName: 'ORCH_CALLER',
      lifecycle: 'shared',
    })

    const discovered = await client.discoverOrchestrations()
    expect(discovered[0]?.name).toBe('ORCH_OrderRelease')

    const openApi = await client.getOpenApiCatalog()
    expect(openApi[0]?.requestProperties).toEqual(['OrderNo'])

    const monitorUrl = await client.getJasMonitorUrl('monitor')
    expect(monitorUrl).toBe(
      'https://jas.example.com:8443/jde/ShortcutLauncher?OID=P980060X_W980060XB',
    )

    const cols = await client.getTableOrViewSchema('f41021')
    expect(cols).toEqual([
      { alias: 'MCU', title: 'Branch/Plant', dataType: 'String', table: 'F41021' },
    ])

    expect(new Set(calls.map((call) => call.method))).toEqual(new Set(['GET', 'POST']))
    for (const call of calls) {
      expect(call.headers, call.url).not.toHaveProperty('X-Rondo-Studio-Request')
    }

    const gwHeaders: Record<string, string>[] = []
    const gwClient = createStudioReadClient({
      session: {
        endpoint: '/api/studio',
        token: '',
        username: '',
        environment: 'JDV920',
        role: '*ALL',
      },
      fetch: async (_url, init) => {
        gwHeaders.push({ ...(init?.headers as Record<string, string>) })
        return Response.json({ version: '9.2.26.2' })
      },
    })
    await gwClient.getStudioVersion()
    expect(gwHeaders).toHaveLength(1)
    expect(gwHeaders[0]).toMatchObject({ 'X-Rondo-Studio-Request': '1' })
  })

  it('throws AisSessionExpiredError and invokes onSessionExpired on HTTP 444', async () => {
    const onExpired = vi.fn()
    const client = createStudioReadClient({
      session: {
        endpoint: 'https://ais.example.com/jderest',
        token: 'expired',
        username: 'JDE_DEV',
        environment: 'JDV920',
        role: '*ALL',
      },
      onSessionExpired: onExpired,
      fetch: async () => jsonResponse({ message: 'Invalid token' }, 444),
    })

    await expect(client.getStudioVersion()).rejects.toBeInstanceOf(AisSessionExpiredError)
    expect(onExpired).toHaveBeenCalledTimes(1)
  })

  it('handles gateway status probe, JAS launch URL validation, and empty parser inputs cleanly', async () => {
    expect(buildJasLaunchUrl('https://jas.example.com/jde/E1Menu.maf', 'workflow')).toBe(
      'https://jas.example.com/jde/ShortcutLauncher?OID=P98860X_W98860XA',
    )
    expect(buildJasLaunchUrl('not-a-url', 'monitor')).toBeUndefined()
    expect(parseStudioTreeList(null, 'orchestration')).toEqual([])
    expect(parseStudioDependencies(null)).toEqual([])
    expect(parseOpenApiCatalog3(null)).toEqual([])

    const status = await probeStudioGatewayStatus('/api/studio/', async () =>
      jsonResponse({
        configured: true,
        environment: 'JDV920',
        writesAllowed: false,
        hasDevAuth: true,
        username: 'JDE_DEV',
      }),
    )
    expect(status).toEqual({
      mountPath: '/api/studio',
      environment: 'JDV920',
      writesAllowed: false,
      hasDevAuth: true,
      username: 'JDE_DEV',
    })
  })
})

const session = {
  endpoint: '/api/studio',
  token: 'token',
  username: 'JDE_DEV',
  environment: 'JDV920',
  role: '*ALL',
}

function readClientFor(payload: unknown) {
  return createStudioReadClient({ session, fetch: async () => jsonResponse(payload) })
}

describe('Studio read boundaries', () => {
  it.each([401, 444, 200])(
    'preserves expiry despite observer failure on HTTP %i',
    async (status) => {
      const text = vi.fn(async () => {
        if (status === 444) {
          throw new Error('unreadable')
        }
        return status === 401 ? '' : '{"message":"Invalid token"}'
      })
      const onSessionExpired = vi.fn(() => {
        throw new Error('observer failed')
      })
      const client = createStudioReadClient({
        session,
        onSessionExpired,
        fetch: async () => ({ ...jsonResponse({}, status), text }),
      })
      const error = await client.getStudioVersion().catch((cause: unknown) => cause)
      expect(error).toBeInstanceOf(AisSessionExpiredError)
      expect(error).toMatchObject({ status })
      expect(onSessionExpired).toHaveBeenCalledExactlyOnceWith(error)
      expect(text).toHaveBeenCalledTimes(status === 200 ? 1 : 0)
    },
  )

  it.each(['fetch', 'body'])('bounds a stalled %s even when abort is ignored', async (stage) => {
    vi.useFakeTimers()
    try {
      const stalled = () => new Promise<never>(() => {})
      const client = createStudioReadClient({
        session,
        timeoutMs: 10,
        fetch: async () => (stage === 'fetch' ? stalled() : { ...jsonResponse({}), text: stalled }),
      })
      const result = client.getStudioVersion().catch((cause: unknown) => cause)
      await vi.advanceTimersByTimeAsync(10)
      expect(await Promise.race([result, Promise.resolve('still pending')])).toBeInstanceOf(
        OrchestrationTimeoutError,
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([
    ['error', { error: 'not found' }],
    ['error with metadata', { error: 'not found', metaData: {} }],
    ['nested error', { activeObject: { error: 'not found', metaData: {} } }],
    ['blank body', '  '],
    ['broken JSON', '{"metaData":'],
    ['missing metadata', { activeObject: { name: 'A' } }],
    ['broken metadata', { activeObject: { metaData: '{' } }],
    ['non-object metadata', { metaData: '[]' }],
  ] as const)('rejects a single UDO with %s', async (_, payload) => {
    await expect(readClientFor(payload).getSingleUdo('ORCH', 'A')).rejects.toThrow()
  })

  it('rejects an oversized UDO even if the prefix parses', async () => {
    const body = '{"metaData":{}}'.padEnd(4_194_305)
    await expect(readClientFor(body).getSingleUdo('ORCH', 'A')).rejects.toThrow(/exceeded/)
    const cutMidValue = JSON.stringify('a'.repeat(4_194_303))
    await expect(readClientFor(cutMidValue).getSingleUdo('ORCH', 'A')).rejects.toThrow(/exceeded/)
  })

  it('honors an explicit ban on relative mounts', () => {
    expect(() => createStudioReadClient({ session, allowRelative: false })).toThrow()
  })

  it('joins a root mount with one slash', async () => {
    const fetch = vi.fn(async () => jsonResponse({ version: '9' }))
    await createStudioReadClient({
      session: { ...session, endpoint: '/' },
      fetch,
    }).getStudioVersion()
    expect(fetch).toHaveBeenCalledWith('/jderest/studio/getStudioVersion', expect.anything())
  })
})

describe('Studio catalog evidence', () => {
  it('respects explicit uses alongside live reverse dependencies', () => {
    const edge = { typeCode: 'SREQ', id: 'B' }
    expect(parseStudioDependencies({ uses: [edge] })).toMatchObject([{ direction: 'uses' }])
    expect(parseStudioDependencies({ dependencies: [edge] })).toMatchObject([
      { direction: 'usedBy' },
    ])
  })

  it('preserves personal and unknown single UDO lifecycles', async () => {
    const personal = readClientFor({ activeObject: { group: 0, metaData: {} } })
    expect((await personal.getSingleUdo('ORCH', 'A')).lifecycle).toBe('personal')
    expect((await readClientFor({ metaData: {} }).getSingleUdo('ORCH', 'A')).lifecycle).toBe(
      'unknown',
    )
  })

  it('reads numeric group and status codes at both tree levels and on dependencies', () => {
    expect(
      parseStudioTreeList(
        [
          { attr: { group: 0 }, children: [{ attr: { id: 'A' } }] },
          { group: 'Shared', children: [{ attr: { id: 'B', group: 0 } }] },
          { id: 'C' },
        ],
        'orchestration',
      ),
    ).toMatchObject([
      { group: '0', lifecycle: 'personal' },
      { group: '0', lifecycle: 'personal' },
      { lifecycle: 'unknown' },
    ])
    expect(
      parseStudioDependencies([
        { id: 'A', status: 3 },
        { id: 'B', status: 0, group: 4 },
      ]),
    ).toMatchObject([{ lifecycle: 'reserved' }, { lifecycle: 'personal' }])
  })

  it('omits empty group folders and keeps flat rows', () => {
    const items = parseStudioTreeList(
      [
        { attr: { id: '4', group: 'Shared', groupId: '4' }, children: [] },
        { attr: { id: '4:A', group: 'Shared', groupId: '4' }, children: [] },
      ],
      'orchestration',
    )
    expect(items.map((item) => item.omwObjectName)).toEqual(['A'])
  })

  it('uses the requested tree family for unfamiliar service requests', () => {
    const items = parseStudioTreeList([{ id: 'A', subType: 'FUTURE' }], 'data_request')
    expect(items[0]?.componentId).toBe('data_request')
    expect(matchComponentByUdo('SREQ')).toBeUndefined()
    expect(matchComponentByUdo('SREQ', 'FUTURE')).toBeUndefined()
    expect(matchComponentByUdo('SREQ', 'FORM_REQUEST')?.id).toBe('form_request')
  })

  it.each([
    ['constructor', 'unknown'],
    ['Approval Rejected', 'rework'],
  ])('normalizes %s', (group, expected) => {
    expect(normalizeLifecycleState(group)).toBe(expected)
  })

  it.each([
    ['getApplicationForms', 'F9865', { F9865_FMNM: 'W1' }, { formName: 'W1' }],
    ['getApplicationVersions', 'F983051', { F983051_VERS: 'V1' }, { version: 'V1' }],
  ] as const)('rejects incomplete grids in %s', async (method, table, row, expected) => {
    const grid = (records: number) =>
      readClientFor({
        ['fs_DATABROWSE_' + table]: { data: { gridData: { rowset: [row], summary: { records } } } },
      })
    await expect(readClientFor([row])[method]('P1')).resolves.toMatchObject([expected])
    await expect(grid(1)[method]('P1')).resolves.toMatchObject([expected])
    await expect(grid(2)[method]('P1')).rejects.toThrow(/incomplete JDE grid/i)
  })

  it('lists only OpenAPI operations', () => {
    const ops = parseOpenApiCatalog3({ paths: { '/orders': { post: {}, 'x-info': {} } } })
    expect(ops.map((op) => op.method)).toEqual(['POST'])
  })

  it('reads numeric IDs and types in direct and native form controls', async () => {
    const control = { id: 12, dataType: 9 }
    for (const payload of [{ controls: [control] }, { fs_W1: { data: { amount: control } } }]) {
      await expect(readClientFor(payload).getFormSpecs('W1')).resolves.toMatchObject([
        { controlId: '12', dataType: 'Numeric' },
      ])
    }
  })
})

describe('Studio live orchestrator metadata endpoints (OP1-A3a)', () => {
  it('AT1: getInputs reads UDO metadata via getSingle and extracts typed inputs across ORCH and NTF', async () => {
    const requests: { url: string; method?: string | undefined; body?: string | undefined }[] = []
    const responses: unknown[] = [
      {
        omwObjectName: 'ORCH_260101001',
        name: 'OrderRelease',
        metaData: {
          inputTypes: [
            {
              name: 'BranchPlant',
              type: 'String',
              required: true,
              defaultValue: 'M30',
              description: 'Business Unit',
            },
          ],
        },
      },
      {
        omwObjectName: 'ORCH_260101001',
        name: 'OrderRelease',
        metaData: {
          inputTypes: [{ name: 'Quantity', dataType: 9, required: 'false', defaultValue: 10 }],
        },
      },
      {
        omwObjectName: 'NTF_1712150002JDE',
        name: 'Amortization',
        metaData: {
          messageBody: 'There are ${records} lease(s).',
        },
      },
    ]
    let index = 0
    const client = createStudioReadClient({
      session: {
        endpoint: 'https://ais.example.com/jderest',
        token: 'tok-live',
        username: 'JDE_DEV',
        environment: 'JDV920',
        role: '*ALL',
      },
      fetch: async (url, init) => {
        requests.push({
          url,
          method: init?.method,
          body: typeof init?.body === 'string' ? init.body : undefined,
        })
        return jsonResponse(responses[index++] ?? {})
      },
    })

    const fromInputs = await client.getInputs('ORCH_260101001', 'ORCH')
    expect(fromInputs).toEqual([
      {
        name: 'BranchPlant',
        type: 'String',
        required: true,
        defaultValue: 'M30',
        description: 'Business Unit',
      },
    ])
    expect(requests[0]).toMatchObject({
      url: 'https://ais.example.com/jderest/studio/udo/getSingle/ORCH/ORCH_260101001',
      method: 'POST',
    })

    expect(await client.getInputs('ORCH_260101001')).toEqual([
      { name: 'Quantity', type: 'Numeric', required: false, defaultValue: '10' },
    ])
    expect(await client.getInputs('NTF_1712150002JDE', 'NTF')).toEqual([
      { name: 'records', type: 'String' },
    ])
    expect(requests[2]).toMatchObject({
      url: 'https://ais.example.com/jderest/studio/udo/getSingle/NTF/NTF_1712150002JDE',
      method: 'POST',
    })
    expect(await client.getInputs('   ')).toEqual([])
  })

  it('AT2: getStepInputs reads UDO metadata via getSingle and extracts real service/rule/LEX step inputs', async () => {
    const requests: { url: string; method?: string | undefined; body?: string | undefined }[] = []
    const responses: unknown[] = [
      {
        omwObjectName: 'SREQ_F41021_Availability',
        name: 'SREQ_F41021_Availability',
        metaData: {
          serviceRequestSteps: [
            {
              type: 'dataRequest',
              dataRequest: {
                query: {
                  condition: [
                    {
                      controlId: 'F41021.MCU',
                      value: [{ content: '${BranchPlant}' }],
                    },
                  ],
                },
              },
            },
          ],
        },
      },
      {
        omwObjectName: 'RUL_2104140003JDE',
        name: 'IsUpdate',
        metaData: {
          conditions: [
            {
              operator: '=',
              type: 'Boolean',
              value1: { value: 'Result' },
              value2: { literalValue: true, value: 'true' },
            },
          ],
        },
      },
    ]
    let index = 0
    const client = createStudioReadClient({
      session: {
        endpoint: 'https://ais.example.com/jderest',
        token: 'tok-live',
        username: 'JDE_DEV',
        environment: 'JDV920',
        role: '*ALL',
      },
      fetch: async (url, init) => {
        requests.push({
          url,
          method: init?.method,
          body: typeof init?.body === 'string' ? init.body : undefined,
        })
        return jsonResponse(responses[index++] ?? {})
      },
    })

    const inputs = await client.getStepInputs({
      omwObjectName: 'SREQ_F41021_Availability',
      stepType: 'ServiceRequest',
      subType: 'DATA_REQUEST',
      udoType: 'SREQ',
      metaData: { inputs: [{ name: 'DraftExtra', type: 'String' }] },
    })

    expect(inputs).toEqual([
      { name: 'BranchPlant', type: 'String' },
      { name: 'DraftExtra', type: 'String' },
    ])
    expect(requests[0]).toMatchObject({
      url: 'https://ais.example.com/jderest/studio/udo/getSingle/SREQ/SREQ_F41021_Availability',
      method: 'POST',
    })

    expect(await client.getStepInputs({ omwObjectName: 'RUL_2104140003JDE' })).toEqual([
      { name: 'Result', type: 'Boolean' },
    ])
    expect(requests[1]).toMatchObject({
      url: 'https://ais.example.com/jderest/studio/udo/getSingle/RULE/RUL_2104140003JDE',
      method: 'POST',
    })
    expect(await client.getStepInputs({ omwObjectName: '  ' })).toEqual([])
  })

  it('AT3: dispatches POST /jderest/studio/orchestrator/getAvailableOutputs and parses flat and nested shapes', async () => {
    const requests: { url: string; method?: string | undefined; body?: string | undefined }[] = []
    const responses: unknown[] = [
      {
        array: [
          {
            attr: { id: '-2', stepType: 'orch_system_values', root: true },
            children: [
              {
                attr: {
                  id: '-2-0',
                  outputID: 'User Name',
                  field: 'User Name',
                  type: 'String',
                  grid: false,
                  root: false,
                },
              },
            ],
          },
          {
            attr: { id: '2', stepType: 'RULE', name: 'Check the lot', root: true },
            children: [
              {
                attr: {
                  id: '2-0',
                  outputID: 'AvailableQty',
                  field: 'AvailableQty',
                  type: 'Numeric',
                  grid: false,
                  root: false,
                },
              },
            ],
          },
        ],
      },
      {
        outputs: [{ outputName: 'Rows', type: 'Array', stepName: 'Query F41021' }],
      },
      {
        stepOutputs: [
          {
            stepId: 'step_1',
            stepName: 'Read Balances',
            outputs: [
              { name: 'PQOH', dataType: 9, description: 'On hand' },
              { name: 'LotRows', isArray: true, type: 'Array' },
            ],
          },
        ],
      },
      {
        steps: [
          {
            id: 'step_2',
            name: 'Evaluate Rule',
            availableOutputs: [{ name: 'RuleResult', type: 'Boolean' }],
          },
        ],
      },
      null,
    ]
    let index = 0
    const client = createStudioReadClient({
      session: {
        endpoint: 'https://ais.example.com/jderest',
        token: 'tok-live',
        username: 'JDE_DEV',
        environment: 'JDV920',
        role: '*ALL',
      },
      fetch: async (url, init) => {
        requests.push({
          url,
          method: init?.method,
          body: typeof init?.body === 'string' ? init.body : undefined,
        })
        return jsonResponse(responses[index++] ?? {})
      },
    })

    const meta = { name: 'ORCH_InventoryTransfer', orchestrationSteps: [{ id: 'step_lookup_lot' }] }
    expect(await client.getAvailableOutputs(meta)).toEqual([
      {
        name: 'User Name',
        type: 'String',
        scope: 'system',
      },
      {
        name: 'AvailableQty',
        type: 'Numeric',
        stepId: '2',
        stepName: 'Check the lot',
        scope: 'step',
      },
    ])
    expect(requests[0]).toMatchObject({
      url: 'https://ais.example.com/jderest/studio/orchestrator/getAvailableOutputs',
      method: 'POST',
    })
    expect(
      JSON.parse((JSON.parse(requests[0]?.body ?? '{}') as { genericInput: string }).genericInput),
    ).toEqual(meta)

    expect(await client.getAvailableOutputs(meta)).toEqual([
      { name: 'Rows', type: 'Array', stepName: 'Query F41021', isArray: true },
    ])
    expect(await client.getAvailableOutputs(meta)).toEqual([
      {
        name: 'PQOH',
        type: 'Numeric',
        stepId: 'step_1',
        stepName: 'Read Balances',
        scope: 'step',
        description: 'On hand',
      },
      {
        name: 'LotRows',
        type: 'Array',
        stepId: 'step_1',
        stepName: 'Read Balances',
        scope: 'step',
        isArray: true,
      },
    ])
    expect(await client.getAvailableOutputs(meta)).toEqual([
      {
        name: 'RuleResult',
        type: 'Boolean',
        stepId: 'step_2',
        stepName: 'Evaluate Rule',
        scope: 'step',
      },
    ])
    expect(await client.getAvailableOutputs(meta)).toEqual([])
  })
})

it('documents the public Gate 3 Studio write exports', () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8')
  const manifest = JSON.parse(
    readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
  ) as { description: string }
  expect.soft(manifest.description).toMatch(/write/i)
  expect
    .soft(readme.split('\n').find((line) => line.includes('Gate 3')))
    .toContain('@tamesystems/jde-orchestrator/studio')
  for (const api of [
    createStudioWriteClient,
    isAllowedStudioWritePath,
    StudioConflictError,
    reconcileAmbiguousStudioWrite,
  ]) {
    expect(readme).toContain(api.name)
  }
})

describe('canonical Studio route descriptor table (A10-2a)', () => {
  it('AT1: exposes typed descriptors with binary export, non-idempotent execute, and no studioFormService read', () => {
    expect(STUDIO_CANONICAL_ROUTES.length).toBeGreaterThan(0)
    const paths = new Set<string>()
    for (const entry of STUDIO_CANONICAL_ROUTES) {
      expect(typeof entry.path).toBe('string')
      expect(entry.path.startsWith('/jderest/')).toBe(true)
      expect(paths.has(entry.path)).toBe(false)
      paths.add(entry.path)
      expect(Array.isArray(entry.method)).toBe(true)
      expect(entry.method.length).toBeGreaterThan(0)
      for (const method of entry.method) {
        expect(['GET', 'POST']).toContain(method)
      }
      expect(['read', 'write', 'execute']).toContain(entry.kind)
      expect(['json', 'binary']).toContain(entry.body)
      expect(typeof entry.idempotent).toBe('boolean')
    }

    const exportRoute = STUDIO_CANONICAL_ROUTES.find(
      (entry) => entry.path === '/jderest/studio/importexport/export/',
    )
    expect(exportRoute).toMatchObject({
      path: '/jderest/studio/importexport/export/',
      kind: 'read',
      body: 'binary',
      idempotent: true,
      writeClientAllowed: true,
    })

    const executeRoute = STUDIO_CANONICAL_ROUTES.find(
      (entry) => entry.path === '/jderest/studio/client/orchestrator/',
    )
    expect(executeRoute).toMatchObject({
      path: '/jderest/studio/client/orchestrator/',
      kind: 'execute',
      body: 'json',
      idempotent: false,
    })

    const formServiceRoute = STUDIO_CANONICAL_ROUTES.find(
      (entry) => entry.path === '/jderest/studio/studioFormService',
    )
    expect(formServiceRoute?.kind).not.toBe('read')
    expect(formServiceRoute).toBeUndefined()
  })

  it('AT2: rejects /jderest/studio/studioFormService in isAllowedStudioReadPath', () => {
    expect(isAllowedStudioReadPath('/jderest/studio/studioFormService')).toBe(false)
  })

  it('AT3: classifies canonical (pathname, method) pairs and denies bad methods, non-canonical paths, and unlisted routes', () => {
    expect(classifyStudioRoute('/jderest/studio/udo/getSingle/ORCH/X', 'GET')).toMatchObject({
      path: '/jderest/studio/udo/getSingle/',
      kind: 'read',
      body: 'json',
      idempotent: true,
    })
    expect(classifyStudioRoute('/jderest/studio/udo/getSingle/ORCH/X', 'POST')).toMatchObject({
      path: '/jderest/studio/udo/getSingle/',
      kind: 'read',
      body: 'json',
      idempotent: true,
    })
    expect(classifyStudioRoute('/jderest/studio/udo/save/ORCH/X', 'POST')).toMatchObject({
      path: '/jderest/studio/udo/save/',
      kind: 'write',
      body: 'json',
      idempotent: false,
    })
    expect(classifyStudioRoute('/jderest/studio/client/orchestrator/X', 'POST')).toMatchObject({
      path: '/jderest/studio/client/orchestrator/',
      kind: 'execute',
      body: 'json',
      idempotent: false,
    })
    expect(classifyStudioRoute('/jderest/studio/importexport/export/true', 'POST')).toMatchObject({
      path: '/jderest/studio/importexport/export/',
      kind: 'read',
      body: 'binary',
    })
    expect(
      classifyStudioRoute('/jderest/studio/importexport/uploadFile/pkg.zip/u1/ZIP/true/1', 'post'),
    ).toMatchObject({
      path: '/jderest/studio/importexport/uploadFile/',
      kind: 'write',
      body: 'json',
    })

    // Disallowed HTTP methods for known paths
    expect(classifyStudioRoute('/jderest/studio/udo/getSingle/ORCH/X', 'DELETE')).toBeUndefined()
    expect(classifyStudioRoute('/jderest/studio/udo/save/ORCH/X', 'GET')).toBeUndefined()
    expect(classifyStudioRoute('/jderest/studio/client/orchestrator/X', 'GET')).toBeUndefined()
    expect(
      classifyStudioRoute('/jderest/studio/datarequest/getTableOrView/F41021', 'GET'),
    ).toBeUndefined()
    expect(classifyStudioRoute('/jderest/v3/open-api-catalog3', 'POST')).toBeUndefined()

    // Non-canonical paths: %, ;, //, .., \, single-dot segments, query, fragment, control chars
    for (const badPath of [
      '/jderest/studio/udo/getSingle/ORCH/%2e%2e/save',
      '/jderest/studio/udo/getSingle/ORCH/X;jsessionid=1',
      '/jderest/studio//udo/getSingle/ORCH/X',
      '/jderest/studio/udo/getSingle/ORCH/../save/ORCH/X',
      '/jderest/studio/udo/getSingle/ORCH\\X',
      '/jderest/studio/./getStudioVersion',
      '/jderest/studio/udo/getSingle/.',
      '/jderest/studio/udo/getSingle/ORCH/X?action=delete',
      '/jderest/studio/udo/getSingle/ORCH/X#frag',
      '/jderest/studio/getStudioVersion\r\nX-Inject: 1',
      'jderest/studio/getStudioVersion',
    ]) {
      expect(classifyStudioRoute(badPath, 'GET')).toBeUndefined()
      expect(classifyStudioRoute(badPath, 'POST')).toBeUndefined()
    }

    // Unlisted routes including studioFormService and trailing segments on exact routes
    for (const unlisted of [
      '/jderest/studio/studioFormService',
      '/jderest/studio/udo/delete/ORCH/X',
      '/jderest/studio/workflow/create/extra',
      '/jderest/v2/formservice',
    ]) {
      expect(classifyStudioRoute(unlisted, 'GET')).toBeUndefined()
      expect(classifyStudioRoute(unlisted, 'POST')).toBeUndefined()
    }
  })

  it('AT4: derives all five allowlist prefix arrays from STUDIO_CANONICAL_ROUTES preserving all routes except studioFormService', () => {
    const expectedRead = [
      '/jderest/studio/getStudioVersion',
      '/jderest/studio/getAllSecurity',
      '/jderest/studio/getProductCodes',
      '/jderest/studio/getE1LaunchUrl',
      '/jderest/studio/udo/getActionSecurity/',
      '/jderest/studio/udo/getcategories/',
      '/jderest/studio/udo/getList/',
      '/jderest/studio/udo/getTreeList/',
      '/jderest/studio/udo/getTreeListForSubType/',
      '/jderest/studio/udo/getSingle/',
      '/jderest/studio/udo/readSingle/',
      '/jderest/studio/udo/dependencies/',
      '/jderest/studio/udo/getnotes/',
      '/jderest/studio/orchestrator/getInputs',
      '/jderest/studio/orchestrator/getStepInputs',
      '/jderest/studio/orchestrator/getAvailableOutputs',
      '/jderest/studio/datarequest/getTableOrView/',
      '/jderest/studio/formrequest/getFormList/',
      '/jderest/studio/formrequest/getVersionList/',
      '/jderest/studio/formrequest/getFormSpecs/',
      '/jderest/studio/connector/getSoftCodingList',
      '/jderest/studio/scheduler/getSchedulerData',
      '/jderest/v2/scheduler/discover',
      '/jderest/v2/scheduler/list',
      '/jderest/v2/scheduler/listJobs',
      '/jderest/v2/scheduler/listExecuting',
      '/jderest/v2/scheduler/view',
      '/jderest/discover',
      '/jderest/v3/open-api-catalog3',
      '/jderest/studio/importexport/export/',
    ]
    const expectedGatewayRead = [
      '/jderest/v2/defaultconfig',
      '/jderest/studio/login',
      ...expectedRead,
    ]
    const expectedGatewayWrite = [
      '/jderest/studio/udo/reserve/',
      '/jderest/studio/udo/unreserve/',
      '/jderest/studio/udo/save/',
      '/jderest/studio/udo/saveas/',
      '/jderest/studio/udo/requestpublish/',
      '/jderest/studio/udo/updatenote/',
      '/jderest/studio/udo/deletenote/',
      '/jderest/studio/clearAllUserCaches',
      '/jderest/studio/importexport/uploadFile/',
      '/jderest/studio/importexport/saveUploadedFile/',
      '/jderest/studio/workflow/create',
      '/jderest/studio/workflow/activate',
      '/jderest/studio/workflow/deactivate',
    ]
    const expectedWrite = [
      '/jderest/studio/udo/getnotes/',
      '/jderest/studio/importexport/export/',
      ...expectedGatewayWrite,
    ]
    const expectedExecute = ['/jderest/studio/client/orchestrator/']

    expect(STUDIO_READ_ROUTE_PREFIXES).toEqual(expectedRead)
    expect(STUDIO_GATEWAY_READ_ROUTE_PREFIXES).toEqual(expectedGatewayRead)
    expect([...STUDIO_WRITE_ROUTE_PREFIXES].toSorted()).toEqual([...expectedWrite].toSorted())
    expect(STUDIO_GATEWAY_WRITE_ROUTE_PREFIXES).toEqual(expectedGatewayWrite)
    expect(STUDIO_EXECUTE_ROUTE_PREFIXES).toEqual(expectedExecute)

    expect(STUDIO_READ_ROUTE_PREFIXES).toEqual(
      STUDIO_CANONICAL_ROUTES.filter((r) => r.kind === 'read' && r.gatewayOnly !== true).map(
        (r) => r.path,
      ),
    )
    expect(STUDIO_GATEWAY_READ_ROUTE_PREFIXES).toEqual(
      STUDIO_CANONICAL_ROUTES.filter((r) => r.kind === 'read').map((r) => r.path),
    )
    expect(STUDIO_WRITE_ROUTE_PREFIXES).toEqual(
      STUDIO_CANONICAL_ROUTES.filter(
        (r) => r.kind === 'write' || r.writeClientAllowed === true,
      ).map((r) => r.path),
    )
    expect(STUDIO_GATEWAY_WRITE_ROUTE_PREFIXES).toEqual(
      STUDIO_CANONICAL_ROUTES.filter((r) => r.kind === 'write').map((r) => r.path),
    )
    expect(STUDIO_EXECUTE_ROUTE_PREFIXES).toEqual(
      STUDIO_CANONICAL_ROUTES.filter((r) => r.kind === 'execute').map((r) => r.path),
    )
  })
})

describe('Studio read coverage', () => {
  function live(body: unknown, status = 200) {
    return createStudioReadClient({
      session: {
        endpoint: 'https://ais.example.com',
        token: 'test',
        username: 'DEV',
        environment: 'JDV920',
        role: '*ALL',
      },
      fetch: async () => jsonResponse(body, status),
    })
  }

  it('distinguishes malformed catalog rows from empty folders and retains readable items', () => {
    const tree = (body: unknown) => parseStudioTreeListWithCoverage(body, 'orchestration')
    for (const body of [null, { errorMessage: 'Unknown format' }, { unexpected: [] }]) {
      expect(tree(body)).toMatchObject({
        coverage: { status: 'malformed', diagnostic: expect.stringMatching(/\S/), skippedCount: 0 },
      })
    }
    expect(
      tree([null, {}, { children: [42, { attr: {} }, { id: '4:A' }] }, { id: '4', groupId: '4' }]),
    ).toMatchObject({
      items: [{ omwObjectName: 'A' }],
      coverage: { status: 'malformed', skippedCount: 4, diagnostic: expect.stringMatching(/\S/) },
    })
    expect(tree([{ id: '4', groupId: '4', children: [] }])).toMatchObject({
      coverage: { status: 'empty', skippedCount: 0 },
    })
    expect(tree([{ id: 'A', moreRecords: true }])).toMatchObject({
      coverage: { status: 'truncated' },
    })
  })

  it('reports restricted Studio replies and rejected reads as denied', async () => {
    const denied = { coverage: { status: 'denied', diagnostic: expect.stringMatching(/denied/i) } }
    for (const body of [
      { status: 403, message: 'Access denied' },
      { error: 'Not authorized' },
      { objectTypeEnabled: false },
    ]) {
      expect(parseStudioTreeListWithCoverage(body, 'orchestration')).toMatchObject(denied)
      expect(parseStudioDependenciesWithCoverage(body)).toMatchObject(denied)
    }
    for (const status of [401, 403]) {
      const client = live({ message: 'Restricted' }, status)
      await expect(readStudioComponentTree(client, 'orchestration')).resolves.toMatchObject(denied)
      await expect(readStudioDependencies(client, 'ORCH', 'A')).resolves.toMatchObject(denied)
    }
  })

  it('rejects unknown dependency shapes and counts skipped edges without losing valid references', () => {
    const deps = parseStudioDependenciesWithCoverage
    for (const body of [
      null,
      {},
      { unknownField: [1] },
      { uses: [], errorMessage: 'Failed' },
      { uses: [], errors: [{ message: 'Rejected' }] },
      { uses: [], status: 500 },
      { usedBy: null },
    ]) {
      expect(deps(body)).toMatchObject({
        coverage: { status: 'malformed', diagnostic: expect.stringMatching(/\S/) },
      })
    }
    expect(deps([])).toMatchObject({
      items: [],
      coverage: { status: 'empty', skippedCount: 0, direction: 'reverse' },
    })
    expect(deps({ uses: [], usedBy: [] })).toMatchObject({
      items: [],
      coverage: { status: 'empty', skippedCount: 0, direction: 'both' },
    })
    expect(deps({ uses: [] })).toMatchObject({
      items: [],
      coverage: { status: 'empty', skippedCount: 0, direction: 'forward' },
    })
    expect(deps({ usedBy: [] })).toMatchObject({
      items: [],
      coverage: { status: 'empty', skippedCount: 0, direction: 'reverse' },
    })
    expect(deps([{ id: 'CALLER', typeCode: 'ORCH' }])).toMatchObject({
      items: [{ omwObjectName: 'CALLER', direction: 'usedBy' }],
      coverage: { status: 'ok', skippedCount: 0, direction: 'reverse' },
    })
    // Bare array items without typeCode are still reverse-only (live where-used array shape).
    expect(deps([{ id: 'CALLER_NO_TYPE' }])).toMatchObject({
      items: [{ omwObjectName: 'CALLER_NO_TYPE', direction: 'usedBy' }],
      coverage: { status: 'ok', skippedCount: 0, direction: 'reverse' },
    })
    // Explicit forward keys cover forward even when empty alongside non-empty callers.
    for (const forwardKey of ['uses', 'dependenciesUsed', 'children'] as const) {
      expect(
        deps({ [forwardKey]: [], usedBy: [{ id: 'CALLER', typeCode: 'ORCH' }] }),
      ).toMatchObject({
        items: [{ omwObjectName: 'CALLER', direction: 'usedBy' }],
        coverage: { status: 'ok', skippedCount: 0, direction: 'both' },
      })
    }
    // Ambiguous `dependencies: []` wrapper does NOT prove forward coverage without explicit direction.
    expect(deps({ dependencies: [] })).toMatchObject({
      items: [],
      coverage: { status: 'empty', skippedCount: 0 },
    })
    expect(deps({ dependencies: [] }).coverage.direction).toBeUndefined()
    expect(deps({ dependencies: [], usedBy: [{ id: 'CALLER', typeCode: 'ORCH' }] })).toMatchObject({
      items: [{ omwObjectName: 'CALLER', direction: 'usedBy' }],
      coverage: { status: 'ok', skippedCount: 0, direction: 'reverse' },
    })
    expect(deps({ dependencies: [], direction: 'forward' })).toMatchObject({
      items: [],
      coverage: { status: 'empty', skippedCount: 0, direction: 'forward' },
    })
    expect(deps({ uses: [{}, null, { name: 'A' }], usedBy: [1, { id: 'B' }] })).toMatchObject({
      items: [
        { name: 'A', direction: 'uses' },
        { name: 'B', direction: 'usedBy' },
      ],
      coverage: { status: 'malformed', skippedCount: 3 },
    })
    for (const key of ['truncated', 'moreRecords', 'hasMore']) {
      for (const body of [{ uses: [], [key]: true }, [{ id: 'A', [key]: true }]]) {
        expect(deps(body)).toMatchObject({
          coverage: { status: 'truncated', diagnostic: expect.stringMatching(/\S/) },
        })
      }
    }
  })

  it('identifies live catalog and dependency scope and preserves the array reads', async () => {
    const client = live([{ id: 'A' }])
    const coverage = { status: 'ok', provenance: 'live', skippedCount: 0 }
    expect(await readStudioComponentTree(client, 'orchestration')).toEqual({
      items: await client.listComponentTree('orchestration'),
      coverage: { ...coverage, scope: 'orchestration', diagnostic: '' },
    })
    expect(await readStudioDependencies(client, 'ORCH', 'A')).toEqual({
      items: await client.getDependencies('ORCH', 'A'),
      coverage: { ...coverage, scope: 'ORCH/A', diagnostic: '', direction: 'reverse' },
    })
  })

  it('reports rejected client reads without including sensitive error text', async () => {
    const client = {
      ...live([]),
      async listComponentTreeWithCoverage() {
        throw { status: 403 }
      },
      async getDependenciesWithCoverage() {
        throw new Error('HTTP 401')
      },
    }
    expect((await readStudioComponentTree(client, 'orchestration')).coverage.status).toBe('denied')
    expect((await readStudioDependencies(client, 'ORCH', 'A')).coverage.status).toBe('denied')
    const failure = classifyStudioReadError(new Error('private'), 'A', 'sample')
    expect(failure.status).toBe('malformed')
    expect(failure.diagnostic).not.toContain('private')
    for (const transportError of [
      new TypeError('Failed to fetch'),
      new OrchestrationTimeoutError('Studio read', 15000),
      new AisAuthError('network', 'Secret token host unreachable', { dispatch: 'sent' }),
      new OutcomeUnknownError('Server returned HTTP 503 for Studio read.'),
      Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:443'), { code: 'ECONNREFUSED' }),
      { status: 504 },
    ]) {
      const read = classifyStudioReadError(transportError, 'A', 'live')
      expect(read.status).toBe('unreachable')
      expect(read.diagnostic).toContain('Could not reach Studio')
      expect(read.diagnostic).not.toContain('Secret')
      expect(read.diagnostic).not.toContain('10.0.0.1')
    }
    const invalidJson = new OutcomeUnknownError('Returned invalid JSON for Studio read.', {
      cause: new SyntaxError('Unexpected token'),
    })
    expect(classifyStudioReadError(invalidJson, 'A', 'live').status).toBe('malformed')
    await expect(live({}).getDependencies('ORCH', 'A')).rejects.toThrow(/unreadable/i)
    await expect(
      live([{ id: 'A', hasMore: true }]).listComponentTree('orchestration'),
    ).rejects.toThrow(/part of the list/i)
  })
})
