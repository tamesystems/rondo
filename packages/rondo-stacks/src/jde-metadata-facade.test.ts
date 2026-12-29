import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vite-plus/test'

import {
  AisSessionExpiredError,
  DATA_SERVICE,
  JARGON_SERVICE,
  parseDiscoverResponse,
  type EnterpriseOne,
} from '@tamesystems/rondo-host'

import {
  buildMetadataScopeKey,
  createMetadataCacheStore,
  createStudioJdeMetadataFacade,
  resolveMetadataScope,
} from './jde-metadata-facade.ts'

function makeEnterpriseOne(options: {
  readonly userId?: string
  readonly environment?: string
  readonly role?: string
  readonly locale?: string
  readonly callAISService?: EnterpriseOne['client']['callAISService']
}): EnterpriseOne {
  return {
    user: {
      userId: options.userId ?? 'BA_USER',
      environment: options.environment ?? 'JDV920',
      role: options.role ?? '*ALL',
      locale: options.locale ?? 'en_US',
    },
    client: {
      async invoke() {
        return { jde__status: 'SUCCESS' }
      },
      ...(options.callAISService ? { callAISService: options.callAISService } : {}),
    },
  }
}

describe('Studio live JDE metadata façade', () => {
  it('isolates cached metadata across tenant, environment, user, role, and locale', async () => {
    let calls = 0
    const cache = createMetadataCacheStore()
    const makeClient = (): EnterpriseOne['client']['callAISService'] => async () => {
      calls += 1
      return {
        fs_DATABROWSE_F0005: {
          data: {
            gridData: {
              rowset: [{ F0005_KY: `C${calls}`, F0005_DL01: `Label ${calls}` }],
            },
          },
          errors: [],
        },
        sysErrors: [],
      }
    }

    const base = createStudioJdeMetadataFacade({
      enterpriseOne: makeEnterpriseOne({
        userId: 'ALICE',
        environment: 'JDV920',
        role: '*INV',
        locale: 'en_US',
        callAISService: makeClient(),
      }),
      scope: { tenant: 'acme-us' },
      cache,
    })

    const r1 = await base.lookupUdcValues('41', 'L')
    const r1Hit = await base.lookupUdcValues('41', 'L')
    expect(r1.status).toBe('ok')
    expect(r1Hit.status).toBe('ok')
    if (r1.status === 'ok' && r1Hit.status === 'ok') {
      expect(r1.cached).toBe(false)
      expect(r1Hit.cached).toBe(true)
      expect(r1Hit.data[0]?.code).toBe('C1')
    }
    expect(calls).toBe(1)

    const variants = [
      { tenant: 'acme-eu', environment: 'JDV920', userId: 'ALICE', role: '*INV', locale: 'en_US' },
      { tenant: 'acme-us', environment: 'JPD920', userId: 'ALICE', role: '*INV', locale: 'en_US' },
      { tenant: 'acme-us', environment: 'JDV920', userId: 'BOB', role: '*INV', locale: 'en_US' },
      { tenant: 'acme-us', environment: 'JDV920', userId: 'ALICE', role: '*FIN', locale: 'en_US' },
      { tenant: 'acme-us', environment: 'JDV920', userId: 'ALICE', role: '*INV', locale: 'fr_FR' },
    ]
    for (const variant of variants) {
      const facade = createStudioJdeMetadataFacade({
        enterpriseOne: makeEnterpriseOne({
          userId: variant.userId,
          environment: variant.environment,
          role: variant.role,
          locale: variant.locale,
          callAISService: makeClient(),
        }),
        scope: { tenant: variant.tenant },
        cache,
      })
      expect(facade.scopeKey).not.toBe(base.scopeKey)
      const res = await facade.lookupUdcValues('41', 'L')
      expect(res.status).toBe('ok')
      if (res.status === 'ok') {
        expect(res.cached).toBe(false)
        expect(res.data[0]?.code).not.toBe('C1')
      }
    }
    expect(calls).toBe(6)

    // Invalidating only base scope leaves other scopes cached.
    base.invalidate()
    expect(base.getCacheSize()).toBe(5)
    expect(
      buildMetadataScopeKey(
        resolveMetadataScope(makeEnterpriseOne({ userId: 'alice', environment: 'jdv920' }), {
          tenant: 'ACME',
        }),
      ),
    ).toBe('acme|JDV920|ALICE|*ALL|en_US')
  })

  it('deduplicates concurrent in-flight lookups and preserves blank JDE UDC keys', async () => {
    let calls = 0
    const e1 = makeEnterpriseOne({
      callAISService: async (service) => {
        expect(service).toBe(DATA_SERVICE)
        calls += 1
        await new Promise((resolve) => setTimeout(resolve, 10))
        return {
          fs_DATABROWSE_F0005: {
            data: {
              gridData: {
                rowset: [
                  { F0005_KY: ' ', F0005_DL01: 'Released / Available', F0005_DL02: ' ' },
                  { F0005_KY: '        Q', F0005_DL01: 'QA Quarantine Hold', F0005_DL02: 'Hold' },
                  { F0005_KY: '        Q', F0005_DL01: 'Duplicate Ignored', F0005_DL02: '' },
                ],
              },
            },
            errors: [],
          },
          sysErrors: [],
        }
      },
    })

    const facade = createStudioJdeMetadataFacade({ enterpriseOne: e1 })
    const [a, b] = await Promise.all([
      facade.lookupUdcValues('41', 'L'),
      facade.lookupUdcValues('41', 'L'),
    ])
    expect(calls).toBe(1)
    expect(a.status).toBe('ok')
    expect(b.status).toBe('ok')
    if (a.status === 'ok') {
      expect(a.data).toEqual([
        { code: ' ', description: 'Released / Available' },
        { code: 'Q', description: 'QA Quarantine Hold', description2: 'Hold' },
      ])
    }

    const refreshed = await facade.lookupUdcValues('41', 'L', { forceRefresh: true })
    expect(calls).toBe(2)
    expect(refreshed.status).toBe('ok')
    if (refreshed.status === 'ok') {
      expect(refreshed.cached).toBe(false)
    }
  })

  it('distinguishes empty, View Security denied, session expired, and offline states for F0005', async () => {
    let clock = 1_000
    let mode: 'empty' | 'view-security' | 'http-403' | 'session-444' | 'network' = 'empty'
    const e1 = makeEnterpriseOne({
      callAISService: async () => {
        if (mode === 'empty') {
          return { fs_DATABROWSE_F0005: { data: { gridData: { rowset: [] } }, errors: [] } }
        }
        if (mode === 'view-security') {
          return {
            fs_DATABROWSE_F0005: {
              data: { gridData: { rowset: [] } },
              errors: [{ TITLE: 'View Security', DESC: 'User is not authorized to view F0005' }],
            },
          }
        }
        if (mode === 'http-403') {
          throw new Error('AIS HTTP 403 Forbidden: Action Security denied')
        }
        if (mode === 'session-444') {
          throw new AisSessionExpiredError('AIS token expired (444)', 444)
        }
        throw new Error('Failed to fetch: ECONNREFUSED')
      },
    })

    const facade = createStudioJdeMetadataFacade({
      enterpriseOne: e1,
      deniedTtlMs: 5_000,
      now: () => clock,
    })

    const emptyRes = await facade.lookupUdcValues('55', 'ZZ')
    expect(emptyRes.status).toBe('empty')
    if (emptyRes.status === 'empty') {
      expect(emptyRes.data).toEqual([])
      expect(emptyRes.message).toContain('55/ZZ')
    }

    mode = 'view-security'
    const deniedReply = await facade.lookupUdcValues('41', 'L')
    expect(deniedReply.status).toBe('denied')
    if (deniedReply.status === 'denied') {
      expect(deniedReply.code).toBe('SECURITY_DENIED')
      expect(deniedReply.message).toContain('View Security')
    }

    // Denied result is cached until deniedTtlMs elapses.
    const deniedCached = await facade.lookupUdcValues('41', 'L')
    expect(deniedCached.status).toBe('denied')
    if (deniedCached.status === 'denied') {
      expect(deniedCached.cached).toBe(true)
    }
    clock += 6_000
    mode = 'http-403'
    const denied403 = await facade.lookupUdcValues('41', 'L')
    expect(denied403.status).toBe('denied')
    if (denied403.status === 'denied') {
      expect(denied403.code).toBe('SECURITY_DENIED')
      expect(denied403.cached).toBe(false)
    }

    mode = 'session-444'
    const expired = await facade.lookupUdcValues('42', 'HC')
    expect(expired.status).toBe('denied')
    if (expired.status === 'denied') {
      expect(expired.code).toBe('SESSION_EXPIRED')
    }

    mode = 'network'
    const offlineNet = await facade.lookupUdcValues('00', 'DT')
    expect(offlineNet.status).toBe('offline')
    expect(offlineNet.cached).toBe(false)
  })

  it('loads live Data Dictionary aliases from F9210/F9200 with Jargon enrichment and built-in fallback', async () => {
    const requestedTables: string[] = []
    function ddTableReply(target: string, alias: string): unknown {
      if (target === 'F9210' && alias === 'ZLOT') {
        return {
          fs_DATABROWSE_F9210: {
            data: {
              gridData: {
                rowset: [
                  {
                    F9210_DTAI: 'ZLOT',
                    F9210_DTAT: '2',
                    F9210_DTAS: '3',
                    F9210_SY: '55',
                    F9210_RT: 'LC',
                    F9210_OWDI: 'Lot Classification',
                  },
                ],
              },
            },
          },
        }
      }
      if (target === 'F9210' && alias === 'LOTS') {
        return { sysErrors: [{ TITLE: 'Security Error', DESC: 'Not authorized to browse F9210' }] }
      }
      if (target === 'F9200' && alias === 'F9200ONLY') {
        return {
          fs_DATABROWSE_F9200: {
            data: {
              gridData: {
                rowset: [
                  {
                    F9200_DTAI: 'F9200ONLY',
                    F9200_DTAT: '11',
                    F9200_DSCA: 'Custom Effective Date',
                  },
                ],
              },
            },
          },
        }
      }
      return { [`fs_DATABROWSE_${target}`]: { data: { gridData: { rowset: [] } } } }
    }

    const e1 = makeEnterpriseOne({
      callAISService: async (service, payload) => {
        if (service === JARGON_SERVICE) {
          return { requestedItems: [{ szDict: 'ZLOT', colTitle: 'Custom Lot Class' }] }
        }
        const req = payload as {
          readonly targetName?: string
          readonly query?: {
            readonly condition?: readonly {
              readonly value?: readonly { readonly content?: string }[]
            }[]
          }
        }
        const target = req.targetName ?? ''
        requestedTables.push(target)
        const alias = req.query?.condition?.[0]?.value?.[0]?.content ?? ''
        return ddTableReply(target, alias)
      },
    })

    const facade = createStudioJdeMetadataFacade({ enterpriseOne: e1 })

    const live = await facade.lookupDataDictionaryAlias('zlot')
    expect(live.status).toBe('ok')
    if (live.status === 'ok') {
      expect(live.data.alias).toBe('ZLOT')
      expect(live.data.label).toBe('Custom Lot Class')
      expect(live.data.fieldKind).toBe('select')
      expect(live.data.maxLength).toBe(3)
      expect(live.data.udc).toEqual({ productCode: '55', userDefinedCodes: 'LC' })
    }

    const fallbackF9200 = await facade.lookupDataDictionaryAlias('F9200ONLY')
    expect(fallbackF9200.status).toBe('ok')
    if (fallbackF9200.status === 'ok') {
      expect(fallbackF9200.data.fieldKind).toBe('date')
      expect(fallbackF9200.data.label).toBe('Custom Effective Date')
    }
    expect(requestedTables).toContain('F9200')

    const deniedWithFallback = await facade.lookupDataDictionaryAlias('LOTS')
    expect(deniedWithFallback.status).toBe('denied')
    if (deniedWithFallback.status === 'denied') {
      expect(deniedWithFallback.code).toBe('SECURITY_DENIED')
      expect(deniedWithFallback.message).not.toContain(' · ')
      expect(deniedWithFallback.fallback?.alias).toBe('LOTS')
      expect(deniedWithFallback.fallback?.udc).toEqual({ productCode: '41', userDefinedCodes: 'L' })
    }

    const missing = await facade.lookupDataDictionaryAlias('NONEXISTENT')
    expect(missing.status).toBe('empty')
    if (missing.status === 'empty') {
      expect(missing.data).toBeUndefined()
    }

    const offlineFacade = createStudioJdeMetadataFacade({ enterpriseOne: e1, offline: true })
    const offlineDd = await offlineFacade.lookupDataDictionaryAlias('MCU')
    expect(offlineDd.status).toBe('offline')
    if (offlineDd.status === 'offline') {
      expect(offlineDd.fallback?.alias).toBe('MCU')
      expect(offlineDd.fallback?.maxLength).toBe(12)
    }
  })

  it('searches live F9860 objects, filters by objectKind, and falls back to built-in directory on denial/offline', async () => {
    let deny = false
    const e1 = makeEnterpriseOne({
      callAISService: async () => {
        if (deny) {
          return { sysErrors: [{ TITLE: 'View Security', DESC: 'Not authorized on F9860' }] }
        }
        return {
          fs_DATABROWSE_F9860: {
            data: {
              gridData: {
                rowset: [
                  {
                    F9860_OBNM: 'F4108',
                    F9860_MD: 'Lot Master (Live)',
                    F9860_FUNO: 'TBLE',
                    F9860_SY: '41',
                  },
                  {
                    F9860_OBNM: 'V4211A',
                    F9860_MD: 'Sales Detail View',
                    F9860_FUNO: 'BSVW',
                    F9860_SY: '42',
                  },
                  {
                    F9860_OBNM: 'P4108',
                    F9860_MD: 'Lot Master App',
                    F9860_FUNO: 'APPL',
                    F9860_SY: '41',
                  },
                  {
                    F9860_OBNM: 'R42565',
                    F9860_MD: 'Invoice Print UBE',
                    F9860_FUNO: 'UBE',
                    F9860_SY: '42',
                  },
                ],
              },
            },
          },
        }
      },
    })

    const facade = createStudioJdeMetadataFacade({ enterpriseOne: e1 })
    const allRes = await facade.searchCatalogObjects('41')
    expect(allRes.status).toBe('ok')
    if (allRes.status === 'ok') {
      expect(allRes.data.map((item) => `${item.objectName}:${item.kind}`)).toEqual([
        'F4108:table',
        'V4211A:view',
        'P4108:form',
      ])
      // Enriches known F4108 with built-in returnControlIDs & keyFields.
      expect(allRes.data[0]?.returnControlIDs).toContain('F4108.LOTN')
      expect(allRes.data[0]?.keyFields).toContain('MCU')
    }

    const viewsOnly = await facade.searchCatalogObjects('V4211', { objectKind: 'view' })
    expect(viewsOnly.status).toBe('ok')
    if (viewsOnly.status === 'ok') {
      expect(viewsOnly.data).toHaveLength(1)
      expect(viewsOnly.data[0]?.objectName).toBe('V4211A')
    }

    deny = true
    const deniedRes = await facade.searchCatalogObjects('lot', { forceRefresh: true })
    expect(deniedRes.status).toBe('denied')
    if (deniedRes.status === 'denied') {
      expect(deniedRes.fallback?.some((item) => item.objectName === 'F4108')).toBe(true)
    }

    const offlineRes = await createStudioJdeMetadataFacade({ offline: true }).searchCatalogObjects(
      'F4201',
    )
    expect(offlineRes.status).toBe('offline')
    if (offlineRes.status === 'offline') {
      expect(offlineRes.fallback?.[0]?.objectName).toBe('F4201')
    }
  })

  it('evicts oldest entries when cache reaches maxEntries', async () => {
    const cache = createMetadataCacheStore({ maxEntries: 2 })
    const e1 = makeEnterpriseOne({
      callAISService: async () => ({
        fs_DATABROWSE_F0005: {
          data: { gridData: { rowset: [{ F0005_KY: 'A', F0005_DL01: 'Alpha' }] } },
        },
      }),
    })
    const facade = createStudioJdeMetadataFacade({ enterpriseOne: e1, cache })
    await facade.lookupUdcValues('00', 'A1')
    await facade.lookupUdcValues('00', 'A2')
    expect(facade.getCacheSize()).toBe(2)
    await facade.lookupUdcValues('00', 'A3')
    expect(facade.getCacheSize()).toBe(2)
    facade.clear()
    expect(facade.getCacheSize()).toBe(0)
  })

  it('parses committed live EnterpriseOne 9.2.26.2 F0005, F9210, F9200, and F9860 fixtures cleanly', async () => {
    const loadFixture = (name: string): unknown => {
      const parsed = JSON.parse(
        readFileSync(
          resolve(import.meta.dirname, '..', '..', '..', 'fixtures', 'jde', name),
          'utf8',
        ),
      ) as { readonly response: unknown }
      return parsed.response
    }
    const f0005 = loadFixture('stacks--ais-databrowse-f0005-live--ordinary--success.json')
    const f9210 = loadFixture('stacks--ais-databrowse-f9210-live--ordinary--success.json')
    const f9200 = loadFixture('stacks--ais-databrowse-f9200-live--ordinary--success.json')
    const f9860 = loadFixture('stacks--ais-databrowse-f9860-live--ordinary--success.json')

    let failF9210 = false
    const e1 = makeEnterpriseOne({
      callAISService: async (service, payload) => {
        if (service !== DATA_SERVICE && service !== '/dataservice.ais') {
          return {}
        }
        const target = (payload as { readonly targetName?: string })?.targetName
        if (target === 'F0005') {
          return f0005
        }
        if (target === 'F9210') {
          return failF9210 ? { fs_DATABROWSE_F9210: { data: { gridData: { rowset: [] } } } } : f9210
        }
        if (target === 'F9200') {
          return f9200
        }
        if (target === 'F9860') {
          return f9860
        }
        return {}
      },
    })
    const facade = createStudioJdeMetadataFacade({ enterpriseOne: e1 })

    const udc = await facade.lookupUdcValues('40', 'AT')
    expect(udc.status).toBe('ok')
    if (udc.status === 'ok') {
      expect(udc.data.some((item) => item.code === '05')).toBe(true)
    }

    const ddPrimary = await facade.lookupDataDictionaryAlias('MCU')
    expect(ddPrimary.status).toBe('ok')
    if (ddPrimary.status === 'ok') {
      expect(ddPrimary.data.alias).toBe('MCU')
      expect(ddPrimary.data.maxLength).toBe(12)
      expect(ddPrimary.data.label).toBe('CostCenter')
    }

    failF9210 = true
    const ddFallback = await facade.lookupDataDictionaryAlias('MCU', { forceRefresh: true })
    expect(ddFallback.status).toBe('ok')
    if (ddFallback.status === 'ok') {
      expect(ddFallback.data.alias).toBe('MCU')
    }

    const objects = await facade.searchCatalogObjects('P4101')
    expect(objects.status).toBe('ok')
    if (objects.status === 'ok') {
      expect(objects.data).toEqual([
        expect.objectContaining({
          objectName: 'P4101',
          title: 'Item Master',
          kind: 'form',
          systemCode: '41',
        }),
      ])
    }

    // Replay real live F00950W table-level Data Browser Security HTTP 403 denial on F9860
    const f9860Denied = loadFixture(
      'stacks--ais-databrowse-f9860-denied-live--ordinary--failure.json',
    )
    const deniedReplyFacade = createStudioJdeMetadataFacade({
      enterpriseOne: makeEnterpriseOne({
        callAISService: async () => f9860Denied,
      }),
    })
    const deniedReplyRes = await deniedReplyFacade.searchCatalogObjects('F4108')
    expect(deniedReplyRes.status).toBe('denied')
    if (deniedReplyRes.status === 'denied') {
      expect(deniedReplyRes.code).toBe('SECURITY_DENIED')
      expect(deniedReplyRes.message).toBe(
        'Security: You are not authorized to access this table or view. (F9860)',
      )
      expect(deniedReplyRes.fallback?.some((item) => item.objectName === 'F4108')).toBe(true)
    }

    const deniedThrowFacade = createStudioJdeMetadataFacade({
      enterpriseOne: makeEnterpriseOne({
        callAISService: async () => {
          throw new Error(
            `HTTP 403: ${(f9860Denied as { readonly errorDetails: { readonly errors: readonly { readonly DESC: string }[] } }).errorDetails.errors[0]?.DESC ?? ''}`,
          )
        },
      }),
    })
    const deniedThrowRes = await deniedThrowFacade.searchCatalogObjects('F4108')
    expect(deniedThrowRes.status).toBe('denied')
    if (deniedThrowRes.status === 'denied') {
      expect(deniedThrowRes.code).toBe('SECURITY_DENIED')
      expect(deniedThrowRes.fallback?.some((item) => item.objectName === 'F4108')).toBe(true)
    }

    // Replay real live F00950W ORCH UDO View Security denial (`GET /jderest/discover` returns `{}`)
    const discoverDenied = loadFixture('stacks--ais-discover-denied-live--ordinary--unknown.json')
    expect(parseDiscoverResponse(discoverDenied)).toEqual([])
  })
})
