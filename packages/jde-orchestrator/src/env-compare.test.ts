import { describe, expect, it } from 'vite-plus/test'

import {
  compareEnvironmentClosure,
  compareUdoSnapshotPair,
  type EnvCompareSource,
  type UdoDependencyRef,
  type UdoSnapshotRecord,
} from './index.ts'

function createMemoryEnvSource(
  environment: string,
  records: Readonly<Record<string, UdoSnapshotRecord>>,
  deps: Readonly<Record<string, readonly UdoDependencyRef[]>> = {},
): EnvCompareSource {
  return {
    environment,
    async getSingleUdo(_udoType, omwObjectName) {
      const found = records[omwObjectName]
      if (!found) {
        throw new Error(`${omwObjectName} missing in ${environment}`)
      }
      return found
    },
    async getDependencies(_udoType, omwObjectName) {
      return deps[omwObjectName] ?? []
    },
  }
}

describe('env-compare multi-environment closure diff and OMW promotion manifest', () => {
  it('flags hardcoded DV host references and unshared prod UDOs as promotion hazards', () => {
    const src: UdoSnapshotRecord = {
      omwObjectName: 'CONN_100',
      name: 'CONN_External',
      udoType: 'CONNECTIONS',
      lifecycle: 'personal',
      metaData: { endpoint: 'https://dv920.example.internal/api' },
    }
    const { entry, hazards } = compareUdoSnapshotPair(src, undefined, 'JPD920')
    expect(entry.status).toBe('missing_in_target')
    expect(hazards.some((h) => h.code === 'ENV_HARDCODED_DV_REF' && h.severity === 'error')).toBe(
      true,
    )
    expect(
      hazards.some((h) => h.code === 'ENV_UNSHARED_FOR_PROD' && h.severity === 'warning'),
    ).toBe(true)
    expect(hazards.some((h) => h.code === 'ENV_MISSING_IN_TARGET')).toBe(true)
  })

  it('compares recursive dependency closures, builds OMW promotion manifest, and captures rollback snapshots', async () => {
    const sourceClient = createMemoryEnvSource(
      'JDV920',
      {
        ORCH_1: {
          omwObjectName: 'ORCH_1',
          name: 'ORCH_OrderRelease',
          udoType: 'ORCH',
          lifecycle: 'shared',
          metaData: {
            name: 'ORCH_OrderRelease',
            description: 'Release held order (v2)',
            orchestrationSteps: [{ id: 's1', name: 'Release', type: 'FormRequest' }],
          },
        },
        SREQ_1: {
          omwObjectName: 'SREQ_1',
          name: 'SREQ_ReleaseForm',
          udoType: 'SREQ',
          lifecycle: 'shared',
          metaData: { name: 'SREQ_ReleaseForm', application: 'P43070', formName: 'W43070A' },
        },
        LEX_1: {
          omwObjectName: 'LEX_1',
          name: 'LEX_ComputeLimit',
          udoType: 'LEX',
          lifecycle: 'shared',
          metaData: { name: 'LEX_ComputeLimit', statements: [] },
        },
      },
      {
        ORCH_1: [
          { direction: 'uses', omwObjectName: 'SREQ_1', name: 'SREQ_ReleaseForm', udoType: 'SREQ' },
          { direction: 'uses', omwObjectName: 'LEX_1', name: 'LEX_ComputeLimit', udoType: 'LEX' },
        ],
        SREQ_1: [
          // Cycle back to root must not loop infinitely
          {
            direction: 'uses',
            omwObjectName: 'ORCH_1',
            name: 'ORCH_OrderRelease',
            udoType: 'ORCH',
          },
        ],
      },
    )

    const targetClient = createMemoryEnvSource('JPY920', {
      ORCH_1: {
        omwObjectName: 'ORCH_1',
        name: 'ORCH_OrderRelease',
        udoType: 'ORCH',
        lifecycle: 'shared',
        metaData: {
          name: 'ORCH_OrderRelease',
          description: 'Release held order (v1)',
          orchestrationSteps: [{ id: 's1', name: 'Release', type: 'FormRequest' }],
        },
      },
      SREQ_1: {
        omwObjectName: 'SREQ_1',
        name: 'SREQ_ReleaseForm',
        udoType: 'SREQ',
        lifecycle: 'shared',
        metaData: { name: 'SREQ_ReleaseForm', application: 'P43070', formName: 'W43070A' },
      },
    })

    const report = await compareEnvironmentClosure({
      sourceClient,
      targetClient,
      rootUdoType: 'ORCH',
      rootOmwObjectName: 'ORCH_1',
      generatedAt: '2026-12-13T00:00:00.000Z',
    })

    expect(report.readyToPromote).toBe(true)
    expect(report.sourceEnv).toBe('JDV920')
    expect(report.targetEnv).toBe('JPY920')
    expect(report.entries.map((e) => [e.omwObjectName, e.status])).toEqual([
      ['ORCH_1', 'modified'],
      ['SREQ_1', 'identical'],
      ['LEX_1', 'missing_in_target'],
    ])
    expect(report.manifest.generatedAt).toBe('2026-12-13T00:00:00.000Z')
    expect(report.manifest.objectsToPromote.map((o) => [o.omwObjectName, o.action])).toEqual([
      ['ORCH_1', 'update'],
      ['SREQ_1', 'skip'],
      ['LEX_1', 'create'],
    ])
    expect(Object.keys(report.manifest.rollbackSnapshots).sort()).toEqual(['ORCH_1', 'SREQ_1'])
    expect(report.manifest.rollbackSnapshots['ORCH_1']?.['description']).toBe(
      'Release held order (v1)',
    )
  })

  it('blocks readyToPromote when any closure node contains a hardcoded DV reference', async () => {
    const sourceClient = createMemoryEnvSource('JDV920', {
      ORCH_BAD: {
        omwObjectName: 'ORCH_BAD',
        name: 'ORCH_BadHost',
        udoType: 'ORCH',
        lifecycle: 'shared',
        metaData: { notes: 'Call http://localhost:9281/jderest' },
      },
    })
    const targetClient = createMemoryEnvSource('JPD920', {})

    const report = await compareEnvironmentClosure({
      sourceClient,
      targetClient,
      rootUdoType: 'ORCH',
      rootOmwObjectName: 'ORCH_BAD',
    })
    expect(report.readyToPromote).toBe(false)
    expect(report.hazards.some((h) => h.code === 'ENV_HARDCODED_DV_REF')).toBe(true)
  })
})
