import { describe, expect, it } from 'vite-plus/test'

import { parseOrchestrationMetadata, serializeOrchestrationMetadata } from './graph-ir.ts'
import {
  createOfflineStudioWriteClient,
  isAllowedStudioWritePath,
  isWriteAllowedEnvironment,
  reconcileAmbiguousStudioWrite,
  StudioConflictError,
  type StudioReadClient,
} from './studio.ts'

function readMetadata(metaData: Record<string, unknown>): Pick<StudioReadClient, 'getSingleUdo'> {
  return {
    async getSingleUdo(udoType, omwObjectName) {
      return {
        udoType,
        omwObjectName,
        name: 'Example',
        description: '',
        productCode: '55',
        lifecycle: 'personal',
        metaData,
        rawEnvelope: {},
      }
    },
  }
}

describe('Gate 3 Orchestrator Studio write adapter & Oracle 9.2.26.2 wire contracts', () => {
  it.each([
    [15, 'not_committed'],
    [30, 'committed'],
    [45, 'diverged'],
  ] as const)(
    'reconciles the intended schedule against a server interval of %i',
    async (interval, status) => {
      const baseline = { name: 'Example', interval: 15, intervalType: 'Minutes' }
      const intended = { ...baseline, interval: 30 }
      const doc = parseOrchestrationMetadata(baseline, { omwObjectName: 'SCH_1' })
      const read = readMetadata({ ...baseline, interval })
      const result = await reconcileAmbiguousStudioWrite(read, 'SCHEDULE', 'SCH_1', doc, intended)
      expect(result.status).toBe(status)
      const editedDoc = { ...doc, rawSnapshot: intended }
      const implicit = await reconcileAmbiguousStudioWrite(read, 'SCHEDULE', 'SCH_1', editedDoc)
      expect(implicit.status).toBe(status)
    },
  )

  it('requires exact evidence for a transformation edit outside the orchestration summary', async () => {
    const baseline = {
      name: 'Example',
      orchestrationSteps: [
        {
          name: 'Lookup',
          type: 'ServiceRequest',
          subType: 'DATA_REQUEST',
          transformations: [{ input: 'Before', output: 'Item' }],
        },
      ],
    }
    const doc = parseOrchestrationMetadata(baseline, { omwObjectName: 'ORC_1' })
    const edited = {
      ...doc,
      steps: doc.steps.map((step) => ({
        ...step,
        transformations: step.transformations.map((t) => ({ ...t, mapFrom: 'After' })),
      })),
    }
    const intended = serializeOrchestrationMetadata(edited)
    expect(intended).not.toEqual(baseline)
    const reconcile = (server: Record<string, unknown>) =>
      reconcileAmbiguousStudioWrite(readMetadata(server), 'ORCH', 'ORC_1', edited)
    expect((await reconcile(baseline)).status).toBe('not_committed')
    expect((await reconcile(intended)).status).toBe('committed')
    expect((await reconcile({ ...baseline, updateTime: 42 })).status).toBe('diverged')
  })

  it('does not accept the intended payload from a different server object', async () => {
    const doc = parseOrchestrationMetadata(
      { name: 'Example', interval: 15 },
      { omwObjectName: 'SCH_1' },
    )
    const intended = { name: 'Example', interval: 30 }
    const read = readMetadata(intended)
    const result = await reconcileAmbiguousStudioWrite(
      { getSingleUdo: (type) => read.getSingleUdo(type, 'SCH_2') },
      'SCHEDULE',
      'SCH_1',
      doc,
      intended,
    )
    expect(result.status).toBe('diverged')
  })

  it('preserves Jackson polymorphic ServiceRequest wire type and shortDesc on round-trip', () => {
    const rawMeta: Readonly<Record<string, unknown>> = {
      omwObjectName: 'ORC_2104140001JDE',
      studioVersion: '9.2.26.2',
      name: 'Automated Package Build',
      shortDesc: 'Automate the Package Build Process',
      productCode: '99TS',
      updateTime: 1619546668832,
      inputTypes: [{ name: 'Package_Name', type: 'String', required: false }],
      orchestrationSteps: [
        {
          id: 'step_1',
          name: 'OpenP9621',
          type: 'ServiceRequest',
          subType: 'FormRequest',
          udoName: 'SREQ_P9621',
        },
      ],
    }

    const parsed = parseOrchestrationMetadata(rawMeta, {
      omwObjectName: 'ORC_2104140001JDE',
      lifecycle: 'shared',
    })
    expect(parsed.description).toBe('Automate the Package Build Process')
    expect(parsed.steps[0]?.type).toBe('FormRequest')

    const serialized = serializeOrchestrationMetadata({
      ...parsed,
      description: 'Updated Short Desc',
    })
    expect(serialized['shortDesc']).toBe('Updated Short Desc')
    const steps = serialized['orchestrationSteps'] as readonly Record<string, unknown>[]
    expect(steps[0]?.['type']).toBe('ServiceRequest')
    expect(steps[0]?.['subType']).toBe('FormRequest')
    expect(steps[0]?.['_jdeWireType']).toBeUndefined()
    expect(steps[0]?.['_jdeWireSubType']).toBeUndefined()
  })

  it('reconciles committed vs diverged even when Oracle stamps a new updateTime on save', async () => {
    const baselineMeta: Readonly<Record<string, unknown>> = {
      name: 'ZZ_PROBE',
      shortDesc: 'Initial description',
      updateTime: 1000,
      inputTypes: [{ name: 'Key', type: 'String' }],
      orchestrationSteps: [],
    }
    const baselineDoc = parseOrchestrationMetadata(baselineMeta, {
      omwObjectName: 'ORC_PROBE',
      lifecycle: 'personal',
    })
    const editedDoc = {
      ...baselineDoc,
      description: 'Updated description',
    }
    const serverAfterSave: Readonly<Record<string, unknown>> = {
      ...baselineMeta,
      shortDesc: 'Updated description',
      updateTime: 999999999,
    }

    const stubRead = {
      async getSingleUdo() {
        return {
          omwObjectName: 'ORC_PROBE',
          name: 'ZZ_PROBE',
          description: 'Updated description',
          productCode: '55',
          udoType: 'ORCH' as const,
          lifecycle: 'personal' as const,
          metaData: serverAfterSave,
          rawEnvelope: {},
        }
      },
    } as unknown as StudioReadClient

    const committed = await reconcileAmbiguousStudioWrite(stubRead, 'ORCH', 'ORC_PROBE', editedDoc)
    expect(committed.status).toBe('committed')

    const diverged = await reconcileAmbiguousStudioWrite(stubRead, 'ORCH', 'ORC_PROBE', baselineDoc)
    expect(diverged.status).toBe('diverged')
  })

  it('enforces environment guard, path allowlist, and optimistic fingerprint conflict', async () => {
    expect(isWriteAllowedEnvironment('JDV920')).toBe(true)
    expect(isWriteAllowedEnvironment('JPD920')).toBe(false)
    expect(isWriteAllowedEnvironment('JPY920')).toBe(false)
    expect(isAllowedStudioWritePath('/jderest/studio/udo/save/ORCH')).toBe(true)
    expect(isAllowedStudioWritePath('/jderest/studio/udo/save/../delete/ORCH')).toBe(false)

    const writer = createOfflineStudioWriteClient('JDV920')
    const doc = parseOrchestrationMetadata(
      { name: 'ORCH_TEST', shortDesc: 'v1', orchestrationSteps: [] },
      { omwObjectName: 'ORC_1', lifecycle: 'personal' },
    )
    const saved = await writer.saveUdo('ORCH', doc)
    expect(saved.newFingerprint).not.toBe('')

    await expect(
      writer.saveUdo('ORCH', { ...doc, sourceFingerprint: 'stale-fp' }),
    ).rejects.toBeInstanceOf(StudioConflictError)
  })
})
