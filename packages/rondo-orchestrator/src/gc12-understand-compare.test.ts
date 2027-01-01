import type { EnvComparisonReport } from '@tamesystems/jde-orchestrator'
import type {
  StudioComponentId,
  StudioReadClient,
  StudioSingleUdoResponse,
  StudioUdoType,
} from '@tamesystems/jde-orchestrator/studio'
import { describe, expect, it } from 'vite-plus/test'

import {
  applyOverlayPolicyToComparison,
  createUnderstandEngine,
  effectsOf,
  exportCabImpactReport,
  UNSCANNED_EXTERNAL_CALLER_CLASSES,
  type OverlayPolicy,
} from './core.ts'

function makeUdo(
  partial: Pick<StudioSingleUdoResponse, 'omwObjectName' | 'name' | 'udoType' | 'metaData'> & {
    readonly udoSubtype?: string | undefined
  },
): StudioSingleUdoResponse {
  return {
    ...partial,
    description: partial.name,
    productCode: '55',
    lifecycle: 'shared',
    rawEnvelope: {},
  }
}

function makeMockStudioClient(options: {
  readonly records: Readonly<Record<string, StudioSingleUdoResponse>>
  readonly deniedIds?: readonly string[] | undefined
  readonly depsById?:
    | Readonly<
        Record<string, readonly { udoType: StudioUdoType; omwObjectName: string; name: string }[]>
      >
    | undefined
}): StudioReadClient {
  const denied = new Set(options.deniedIds ?? [])
  const readRecord = async (
    udoType: StudioUdoType,
    id: string,
  ): Promise<StudioSingleUdoResponse> => {
    if (denied.has(id)) {
      throw Object.assign(new Error('HTTP 403'), { code: 'ENV_READ_DENIED', status: 403 })
    }
    const found = options.records[id]
    if (found === undefined) {
      throw Object.assign(new Error(`UDO ${udoType}/${id} not found`), {
        code: 'UDO_NOT_FOUND',
        udoType,
        omwObjectName: id,
      })
    }
    return found
  }
  const deps = async (_t: StudioUdoType, id: string) =>
    (options.depsById?.[id] ?? []).map((d) => ({
      ...d,
      relationship: 'uses' as const,
    }))
  return {
    mode: 'sample',
    environment: 'JDV920',
    username: 'BA1',
    endpoint: 'https://ais.example.com',
    listComponentTree: async () => [],
    listComponentTreeWithCoverage: async (family: StudioComponentId) => ({
      items: [],
      coverage: {
        scope: family,
        complete: true,
        provenance: 'sample',
        totalReturned: 0,
        diagnostic: '',
      },
    }),
    getSingleUdo: readRecord,
    getDependencies: deps,
    getDependenciesWithCoverage: async (t: StudioUdoType, id: string) => {
      const items = await deps(t, id)
      return {
        items,
        coverage: {
          scope: `${t}/${id}`,
          complete: true,
          provenance: 'sample',
          totalReturned: items.length,
          diagnostic: '',
        },
      }
    },
    discoverOrchestrations: async () => [],
    getOpenApiCatalog: async () => [],
    getSchedulerData: async () => ({ jobs: [], serverStatus: 'running' }),
    getStudioVersion: async () => ({ version: '9.2.26.2' }),
    getActionSecurity: async (udoType: StudioUdoType) => ({
      udoType,
      objectTypeEnabled: true,
      createAuthority: true,
      reserveAuthority: true,
      publishAuthority: true,
    }),
    getCategories: async () => [],
    getJasMonitorUrl: async () => undefined,
    getTableOrViewSchema: async () => [],
    getFormMetadata: async () => ({ formName: 'P4210_W4210A', fields: [] }),
    getReportVersions: async () => [],
    listOrchestrations: async () => [],
    getOrchestrationDefinition: async (id: string) => readRecord('ORCH', id),
    requestReadJson: async () => ({}),
  } as unknown as StudioReadClient
}

describe('GC-12.1 & GC-12.2: Unified createUnderstandEngine, 6-tag Epistemic Lattice, 403 isolation & CAB exports', () => {
  it('GC-12.1: normalizes exceptionProcessType="NONE" to absent (zero false warnings) and gates mustReadOnly strictly on closed completeness', async () => {
    const cleanReadOrch = makeUdo({
      omwObjectName: 'ORCH_READ_ONLY',
      name: 'Read Held Orders',
      udoType: 'ORCH',
      metaData: {
        name: 'Read Held Orders',
        exceptionProcessType: 'NONE',
        exceptionProcess: '',
        scheduleUDOName: 'SCH_NIGHTLY',
        orchestrationSteps: [
          {
            name: 'Fetch F4201',
            type: 'ServiceRequest',
            subType: 'DataRequest',
            omwObjectName: 'SREQ_F4201',
          },
        ],
      },
    })
    const dataReq = makeUdo({
      omwObjectName: 'SREQ_F4201',
      name: 'Query F4201',
      udoType: 'SREQ',
      udoSubtype: 'DataRequest',
      metaData: {
        name: 'Query F4201',
        type: 'DataRequest',
        targetName: 'F4201',
        targetType: 'table',
      },
    })
    const groovyOrch = makeUdo({
      omwObjectName: 'ORCH_GROOVY_OUT',
      name: 'Groovy Output Orch',
      udoType: 'ORCH',
      metaData: {
        name: 'Groovy Output Orch',
        exceptionProcessType: 'NONE',
        exceptionProcess: '',
        outputGroovyScript: 'return [ok: true]',
        orchestrationSteps: [
          {
            name: 'Fetch F4201',
            type: 'ServiceRequest',
            subType: 'DataRequest',
            omwObjectName: 'SREQ_F4201',
          },
        ],
      },
    })

    const directEffects = effectsOf('orchestration', cleanReadOrch.metaData, cleanReadOrch.name)
    expect(directEffects.some((e) => e.kind === 'unverified')).toBe(false)
    expect(
      directEffects.some(
        (e) =>
          e.kind === 'dependency-edge' &&
          e.edge?.udoType === 'SCHEDULE' &&
          e.edge.omwObjectName === 'SCH_NIGHTLY',
      ),
    ).toBe(true)

    const client = makeMockStudioClient({
      records: {
        ORCH_READ_ONLY: cleanReadOrch,
        SREQ_F4201: dataReq,
        SCH_NIGHTLY: makeUdo({
          omwObjectName: 'SCH_NIGHTLY',
          name: 'Nightly Schedule',
          udoType: 'SCHEDULE',
          metaData: { name: 'Nightly Schedule' },
        }),
        ORCH_GROOVY_OUT: groovyOrch,
      },
      depsById: {
        ORCH_READ_ONLY: [{ udoType: 'SREQ', omwObjectName: 'SREQ_F4201', name: 'Query F4201' }],
        ORCH_GROOVY_OUT: [{ udoType: 'SREQ', omwObjectName: 'SREQ_F4201', name: 'Query F4201' }],
      },
    })

    const engine = createUnderstandEngine(client, {
      environment: 'JDV920',
      knownDefinitions: [cleanReadOrch, groovyOrch],
    })

    const cleanFp = await engine.footprint({ udoType: 'ORCH', omwObjectName: 'ORCH_READ_ONLY' })
    expect(cleanFp.risk.riskLevel).toBe('read-only')
    expect(cleanFp.provenance.completeness.kind).toBe('closed')
    expect(cleanFp.mustReadOnly).toBe(true)

    const groovyFp = await engine.footprint({ udoType: 'ORCH', omwObjectName: 'ORCH_GROOVY_OUT' })
    expect(groovyFp.mustReadOnly).toBe(false)
    expect(groovyFp.provenance.completeness.kind).toBe('open')
    if (groovyFp.provenance.completeness.kind === 'open') {
      expect(groovyFp.provenance.completeness.reasons).toContain('OpaqueScript')
    }
    expect(groovyFp.opaqueScripts.length).toBeGreaterThan(0)
  })

  it('GC-12.2: isolates 403 ReadDenied children without poisoning siblings, merges definition-derived callers, and exports CAB JSON/CSV/Markdown', async () => {
    const parentOrch = makeUdo({
      omwObjectName: 'ORCH_PARENT',
      name: 'Parent Order Flow',
      udoType: 'ORCH',
      metaData: {
        name: 'Parent Order Flow',
        exceptionProcessType: 'NONE',
        exceptionProcess: '',
        orchestrationSteps: [
          {
            name: 'Fetch F4201',
            type: 'ServiceRequest',
            subType: 'DataRequest',
            omwObjectName: 'SREQ_ALLOWED',
          },
          {
            name: 'Restricted Step',
            type: 'ServiceRequest',
            subType: 'DataRequest',
            omwObjectName: 'SREQ_FORBIDDEN',
          },
        ],
      },
    })
    const allowedReq = makeUdo({
      omwObjectName: 'SREQ_ALLOWED',
      name: 'Allowed Query',
      udoType: 'SREQ',
      udoSubtype: 'DataRequest',
      metaData: {
        name: 'Allowed Query',
        type: 'DataRequest',
        targetName: 'F4201',
        targetType: 'table',
      },
    })
    const client = makeMockStudioClient({
      records: { ORCH_PARENT: parentOrch, SREQ_ALLOWED: allowedReq },
      deniedIds: ['SREQ_FORBIDDEN'],
      depsById: {
        ORCH_PARENT: [
          { udoType: 'SREQ', omwObjectName: 'SREQ_ALLOWED', name: 'Allowed Query' },
          { udoType: 'SREQ', omwObjectName: 'SREQ_FORBIDDEN', name: 'Forbidden Query' },
        ],
      },
    })

    const engine = createUnderstandEngine(client, {
      environment: 'JPY920',
      knownDefinitions: [parentOrch, allowedReq],
    })

    const fp = await engine.footprint({ udoType: 'ORCH', omwObjectName: 'ORCH_PARENT' })
    expect(fp.readDeniedUdos).toEqual(['SREQ/SREQ_FORBIDDEN'])
    expect(fp.mustReadOnly).toBe(false)
    expect(fp.provenance.completeness.kind).toBe('open')
    if (fp.provenance.completeness.kind === 'open') {
      expect(fp.provenance.completeness.reasons).toContain('ReadDenied')
    }
    expect(fp.effectTouchpoints.some((t) => t.objectId === 'F4201')).toBe(true)

    const isolatedRoot = await engine.readUdoIsolated({
      udoType: 'SREQ',
      omwObjectName: 'SREQ_FORBIDDEN',
    })
    expect(isolatedRoot.status).toBe('read-denied')

    const callerRes = await engine.callers({ udoType: 'SREQ', omwObjectName: 'SREQ_ALLOWED' })
    expect(
      callerRes.callers.some(
        (c) => c.omwObjectName === 'ORCH_PARENT' && c.evidence === 'DerivedCallGraph',
      ),
    ).toBe(true)
    expect(callerRes.unscannedExternalCallers).toEqual([...UNSCANNED_EXTERNAL_CALLER_CLASSES])
    expect(callerRes.mustNoCallers).toBe(false)

    const impactRes = await engine.impact({ udoType: 'ORCH', omwObjectName: 'ORCH_PARENT' })
    const cabJson = JSON.parse(exportCabImpactReport(impactRes, 'json')) as Record<string, unknown>
    expect(cabJson['environment']).toBe('JPY920')
    expect(cabJson['fingerprint']).toBe(fp.fingerprint)
    expect(cabJson['unscannedExternalCallers']).toEqual([...UNSCANNED_EXTERNAL_CALLER_CLASSES])

    const cabCsv = exportCabImpactReport(impactRes, 'csv')
    expect(cabCsv).toContain('environment,udoType,omwObjectName,fingerprint,provenanceStrength')
    expect(cabCsv).toContain('JPY920')

    const cabMd = exportCabImpactReport(impactRes, 'markdown')
    expect(cabMd).toContain('# CAB Impact Report — Parent Order Flow')
    expect(cabMd).toContain('Unscanned External Caller Classes')
  })
})

describe('GC-12.3: Versioned OverlayPolicy drift classification', () => {
  it('GC-12.3: classifies expected environment overlays separately from unexpected promotion drift', () => {
    const report: EnvComparisonReport = {
      sourceEnv: 'JDV920',
      targetEnv: 'JPY920',
      rootOmwObjectName: 'ORCH_SYNC',
      truncated: false,
      truncationNotices: [],
      supplementedEdges: [],
      hazards: [],
      unresolved: [],
      readyToPromote: true,
      manifest: {
        status: 'ready',
        generatedAt: '2026-12-26T00:00:00Z',
        sourceEnv: 'JDV920',
        targetEnv: 'JPY920',
        rootOmwObjectName: 'ORCH_SYNC',
        rootName: 'Sync Orders',
        totalObjects: 2,
        objectsToPromote: [],
        rollbackSnapshots: {},
      },
      entries: [
        {
          omwObjectName: 'CONN_ERP_WEBHOOK',
          name: 'ERP Webhook',
          udoType: 'CONNECTIONS',
          status: 'modified',
          fieldDiffs: [
            {
              kind: 'changed',
              path: 'connection.url',
              summary: 'URL differs between DV and PY',
              before: 'https://dv-api.corp.internal/orders',
              after: 'https://py-api.corp.internal/orders',
            },
          ],
        },
        {
          omwObjectName: 'ORCH_SYNC',
          name: 'Sync Orders',
          udoType: 'ORCH',
          status: 'modified',
          fieldDiffs: [
            {
              kind: 'changed',
              path: 'steps[0].mappings.branchPlant',
              summary: 'Unexpected branch mapping change',
              before: '00030',
              after: '00099',
            },
          ],
        },
      ],
    }

    const policy: OverlayPolicy = {
      version: 1,
      name: 'dv-to-py-standard',
      rules: [
        {
          id: 'conn-url-overlay',
          reason: 'Expected DV/PY API host URL overlay',
          udoType: 'CONNECTIONS',
          pathPattern: '^connection\\.url$',
          sourceValuePattern: 'dv-api\\.corp\\.internal',
          targetValuePattern: 'py-api\\.corp\\.internal',
        },
      ],
    }

    const evaluated = applyOverlayPolicyToComparison(report, policy)
    expect(evaluated.expectedDifferenceCount).toBe(1)
    expect(evaluated.unexpectedDriftCount).toBe(1)
    expect(evaluated.hasUnexpectedDrift).toBe(true)
    expect(evaluated.entries[0]?.classification).toBe('expected_env_difference')
    expect(evaluated.entries[1]?.classification).toBe('unexpected')

    const onlyExpected = applyOverlayPolicyToComparison(
      { ...report, entries: [report.entries[0]!] },
      policy,
    )
    expect(onlyExpected.hasUnexpectedDrift).toBe(false)
    expect(onlyExpected.expectedDifferenceCount).toBe(1)
  })
})
