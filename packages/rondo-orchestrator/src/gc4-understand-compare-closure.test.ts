import { describe, expect, it } from 'vite-plus/test'

import {
  buildImpactMap,
  buildOmwPromotionChecklist,
  compareEnvironmentChain,
  compareEnvironmentClosure,
  createOfflineStudioClient,
  createOfflineTargetEnvClient,
  effectsOf,
  extractJdeFootprint,
  formatCncCompareReportMarkdown,
  formatImpactManualChecklistMarkdown,
  parseOrchestrationMetadata,
  parseStudioTreeListWithCoverage,
  type EnvCompareSource,
  type UdoDependencyRef,
  type UdoSnapshotRecord,
} from './core.ts'

function memoryEnv(
  environment: string,
  records: Readonly<Record<string, UdoSnapshotRecord>>,
  deps: Readonly<Record<string, readonly UdoDependencyRef[]>> = {},
): EnvCompareSource {
  return {
    environment,
    async getSingleUdo(udoType, omwObjectName) {
      const found = records[omwObjectName]
      if (!found) {
        throw Object.assign(new Error(`${omwObjectName} not found in ${environment}`), {
          code: 'UDO_NOT_FOUND',
          udoType,
          omwObjectName,
        })
      }
      return found
    },
    async getDependencies(_udoType, omwObjectName) {
      return deps[omwObjectName] ?? []
    },
    async getDependenciesWithCoverage(udoType, omwObjectName) {
      const items = deps[omwObjectName] ?? []
      return {
        items,
        coverage: {
          scope: `${udoType}/${omwObjectName}`,
          status: items.length > 0 ? 'ok' : 'empty',
          provenance: 'live',
          skippedCount: 0,
          diagnostic: '',
          direction: 'forward',
        },
      }
    },
  }
}

describe('Wave GC-4: Sales Safari L1 Understand & L1.5 Compare Closure', () => {
  it('GC-4.1: recurses nested Studio tree folders cleanly beyond 1 level', () => {
    const nestedTree = [
      {
        attr: { id: 'folder-root', groupId: 'folder-root', group: 'Shared' },
        children: [
          {
            attr: { id: 'folder-l2', groupId: 'folder-l2', group: 'Shared' },
            children: [
              {
                attr: { id: 'folder-l3', groupId: 'folder-l3', group: 'Shared' },
                children: [
                  {
                    attr: {
                      id: '1:ORCH_DEEP_1',
                      omwObjectName: 'ORCH_DEEP_1',
                      name: 'Deep Nested Orch',
                      prodCode: '55',
                    },
                  },
                ],
              },
            ],
          },
          {
            attr: { id: 'folder-empty', groupId: 'folder-empty', group: 'Shared' },
            children: [],
          },
        ],
      },
    ]
    const parsed = parseStudioTreeListWithCoverage(nestedTree, 'orchestration')
    expect(parsed.coverage.status).toBe('ok')
    expect(parsed.coverage.skippedCount).toBe(0)
    expect(parsed.items.map((i) => i.omwObjectName)).toEqual(['ORCH_DEEP_1'])
  })

  it('GC-4.1: preserves observed root objects on standalone Data/Form Requests carrying empty orchestrationSteps', () => {
    const standaloneDataReq = parseOrchestrationMetadata(
      {
        name: 'DR_ReadLots',
        omwObjectName: 'SREQ_DR_1',
        udoType: 'SREQ',
        udoSubtype: 'DATA_REQUEST',
        orchestrationSteps: [],
        dataRequest: {
          targetName: 'F41021',
          targetType: 'table',
          dataServiceType: 'BROWSE',
        },
      },
      { omwObjectName: 'SREQ_DR_1' },
    )
    const footprint = extractJdeFootprint(standaloneDataReq)
    expect(footprint).toContainEqual(
      expect.objectContaining({
        objectId: 'F41021',
        kind: 'table',
        access: 'read',
        evidence: 'observed',
      }),
    )
  })

  it('GC-4.2: extracts Workflow task, Notification->Watchlist/Schedule, and Connector->Connection lineage edges', () => {
    const connEdges = effectsOf('connector', {
      name: 'CONN_WMS',
      connectionName: 'CONN_DEF_WMS',
      connectorType: 'orchestration',
      endpointOMWObjectName: 'ORCH_WMS_TARGET',
    })
      .flatMap((e) => (e.edge ? [e.edge] : []))
      .map((e) => `${e.udoType}:${e.omwObjectName}`)
    expect(connEdges).toContain('CONNECTIONS:CONN_DEF_WMS')
    expect(connEdges).toContain('ORCH:ORCH_WMS_TARGET')

    const ntfEdges = effectsOf('notification', {
      name: 'NTF_HoldAlert',
      scheduleUDOName: 'SCHED_HOURLY',
      watchlistUDOName: 'WL_HELD_ORDERS',
    })
      .flatMap((e) => (e.edge ? [e.edge] : []))
      .map((e) => `${e.udoType}:${e.omwObjectName}`)
    expect(ntfEdges).toContain('SCHEDULE:SCHED_HOURLY')
    expect(ntfEdges).toContain('SREQ:WL_HELD_ORDERS')

    const wfEffects = effectsOf('workflow', {
      name: 'WF_PO_APPROVAL',
      workflowTasks: [
        { name: 'Notify Approver', type: 'orchestration', orchestrationName: 'ORCH_NOTIFY_PO' },
        { name: 'Update PO', application: 'P4310' },
      ],
    })
    expect(wfEffects.some((e) => e.edge?.omwObjectName === 'ORCH_NOTIFY_PO')).toBe(true)
    expect(wfEffects.some((e) => e.target?.objectId === 'P4310')).toBe(true)
  })

  it('GC-4.2: builds visual Impact Maps for non-orchestration families with dynamic evidence trail stops and Markdown checklist', () => {
    const drDoc = parseOrchestrationMetadata(
      {
        name: 'DR_F41021_Balance',
        omwObjectName: 'SREQ_DR_41021',
        udoType: 'SREQ',
        udoSubtype: 'DATA_REQUEST',
        dataRequest: { targetName: 'F41021', targetType: 'table', dataServiceType: 'BROWSE' },
      },
      { omwObjectName: 'SREQ_DR_41021' },
    )
    const map = buildImpactMap({
      doc: drDoc,
      dependencies: [
        {
          direction: 'usedBy',
          omwObjectName: 'ORCH_CALLER_1',
          name: 'ORCH_Caller',
          udoType: 'ORCH',
        },
      ],
      usages: [],
      componentId: 'data_request',
      stepKeyOf: () => undefined,
      unresolvedRefs: ['LEX_MISSING_1'],
      hasCycle: true,
      coverage: [
        {
          scope: 'SREQ/SREQ_DR_41021',
          status: 'denied',
          provenance: 'live',
          skippedCount: 0,
          diagnostic: 'Access denied.',
        },
      ],
      incompleteFamilies: ['connector'],
    })
    expect(map).toBeDefined()
    expect(map?.objects.some((o) => o.objectId === 'F41021')).toBe(true)
    expect(map?.callers.some((c) => c.name === 'ORCH_Caller')).toBe(true)
    expect(map?.trailStops.some((s) => s.reason === 'unresolved')).toBe(true)
    expect(map?.trailStops.some((s) => s.reason === 'read-denied')).toBe(true)
    expect(map?.trailStops.some((s) => s.reason === 'cycle')).toBe(true)
    expect(map?.trailStops.some((s) => s.reason === 'incomplete-callers')).toBe(true)

    const md = formatImpactManualChecklistMarkdown(map!)
    expect(md).toContain('# Manual Impact Verification Checklist')
    expect(md).toContain('LEX_MISSING_1')
    expect(md).toContain('read-denied')
  })

  it('GC-4.3: fails closed on target personal/reserved/pending lifecycle, inactive target schedules, and strict missing-in-target', async () => {
    const dv = memoryEnv(
      'JDV920',
      {
        ORCH_1: {
          omwObjectName: 'ORCH_1',
          name: 'ORCH_Main',
          udoType: 'ORCH',
          lifecycle: 'personal',
          metaData: { name: 'ORCH_Main', orchestrationSteps: [] },
        },
        SCHED_1: {
          omwObjectName: 'SCHED_1',
          name: 'SCHED_Nightly',
          udoType: 'SCHEDULE',
          lifecycle: 'shared',
          metaData: { name: 'SCHED_Nightly', active: true },
        },
        LEX_NEW: {
          omwObjectName: 'LEX_NEW',
          name: 'LEX_NewCalc',
          udoType: 'LEX',
          lifecycle: 'shared',
          metaData: { name: 'LEX_NewCalc', statements: [] },
        },
      },
      {
        ORCH_1: [
          {
            direction: 'uses',
            omwObjectName: 'SCHED_1',
            name: 'SCHED_Nightly',
            udoType: 'SCHEDULE',
          },
          { direction: 'uses', omwObjectName: 'LEX_NEW', name: 'LEX_NewCalc', udoType: 'LEX' },
        ],
      },
    )
    const pd = memoryEnv('JPD920', {
      ORCH_1: {
        omwObjectName: 'ORCH_1',
        name: 'ORCH_Main',
        udoType: 'ORCH',
        lifecycle: 'reserved',
        metaData: { name: 'ORCH_Main', orchestrationSteps: [] },
      },
      SCHED_1: {
        omwObjectName: 'SCHED_1',
        name: 'SCHED_Nightly',
        udoType: 'SCHEDULE',
        lifecycle: 'shared',
        metaData: { name: 'SCHED_Nightly', active: false },
      },
    })

    const report = await compareEnvironmentClosure({
      sourceClient: dv,
      targetClient: pd,
      rootUdoType: 'ORCH',
      rootOmwObjectName: 'ORCH_1',
      strictReadiness: true,
    })
    expect(report.readyToPromote).toBe(false)
    expect(
      report.hazards.some(
        (h) => h.code === 'ENV_TARGET_LIFECYCLE_BLOCKED' && h.severity === 'error',
      ),
    ).toBe(true)
    expect(
      report.hazards.some(
        (h) => h.code === 'ENV_TARGET_SCHEDULE_INACTIVE' && h.severity === 'error',
      ),
    ).toBe(true)
    expect(
      report.hazards.some((h) => h.code === 'ENV_MISSING_IN_TARGET' && h.severity === 'error'),
    ).toBe(true)
    expect(
      report.hazards.some((h) => h.code === 'ENV_UNSHARED_FOR_PROD' && h.severity === 'error'),
    ).toBe(true)

    const cncMd = formatCncCompareReportMarkdown(report)
    expect(cncMd).toContain('# CNC Environment Comparison Report')
    expect(cncMd).toContain('ENV_TARGET_LIFECYCLE_BLOCKED')
  })

  it('GC-4.3: produces 3-way DV -> PY -> PD chain matrix & CNC Markdown report and derives forward OMW checklist deps when Studio returns reverse-only edges', async () => {
    const dv = createOfflineStudioClient()
    const py = createOfflineTargetEnvClient('JPY920')
    const pd = createOfflineTargetEnvClient('JPD920')
    const chain = await compareEnvironmentChain({
      stages: [dv, py, pd],
      rootUdoType: 'ORCH',
      rootOmwObjectName: 'ORCH_260101001',
    })
    expect(chain.stages).toEqual(['SANDBOX', 'JPY920', 'JPD920'])
    expect(chain.hops).toHaveLength(2)
    expect(chain.matrix.length).toBeGreaterThan(0)
    expect(chain.markdownReport).toContain('`SANDBOX` → `JPY920` → `JPD920`')

    const udo = await dv.getSingleUdo('ORCH', 'ORCH_260101001')
    const draft = parseOrchestrationMetadata(udo.metaData, udo)
    const checklist = buildOmwPromotionChecklist({
      draft,
      original: draft,
      // Simulate reverse-only live Studio dependency response
      dependencies: [
        { direction: 'usedBy', omwObjectName: 'SCHED_1', name: 'Nightly', udoType: 'SCHEDULE' },
      ],
      usages: [],
      canvasAttention: [],
      sourceEnvironment: 'JDV920',
      sourceMode: 'live',
      targetEnvironment: 'JPY920',
    })
    expect(checklist.dependencies.length).toBeGreaterThan(0)
  })
})
