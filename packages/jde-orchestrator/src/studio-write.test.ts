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

describe('Gate 3 Orchestrator Studio write adapter & Oracle 9.2.26.2 wire contracts', () => {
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
