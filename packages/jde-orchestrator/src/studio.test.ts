import { AisSessionExpiredError } from '@tamesystems/jde-ais'
import { describe, expect, it, vi } from 'vite-plus/test'

import {
  buildJasLaunchUrl,
  createStudioReadClient,
  isAllowedStudioReadPath,
  parseOpenApiCatalog3,
  parseStudioDependencies,
  parseStudioTreeList,
  probeStudioGatewayStatus,
  STUDIO_AUTH_DEVICE,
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
