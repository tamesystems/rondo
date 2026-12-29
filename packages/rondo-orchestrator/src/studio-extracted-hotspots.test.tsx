// @vitest-environment happy-dom
import { describe, expect, it } from 'vite-plus/test'

import { createBlankNewUdo, starterMetaForFamily } from './studio-catalog.tsx'
import { mergeEstateReverseCallers, stageConnectionSecret } from './studio-tabs.tsx'
import { activeConnectionSecrets, type StudioWorkbenchState } from './studio-workbench-types.ts'
import type { UdoDependencyRef } from './udo-catalog.ts'
import { openWorkbenchDoc } from './workbench-doc.ts'

describe('OrchestratorStudio extracted hotspot characterization', () => {
  it('starterMetaForFamily and createBlankNewUdo produce valid starter envelopes per family', () => {
    expect(starterMetaForFamily('data_request')).toMatchObject({
      targetType: 'table',
      actionType: 'select',
    })
    expect(starterMetaForFamily('form_request')).toMatchObject({
      version: 'ZJDE0001',
      formActions: [],
    })
    expect(starterMetaForFamily('rule')).toMatchObject({ conditions: [] })
    expect(starterMetaForFamily('notification')).toEqual({ name: '' })

    const blankRule = createBlankNewUdo('rule')
    expect(blankRule.udoType).toBe('RULE')
    expect(blankRule.omwObjectName).toBe('')
    expect(blankRule.lifecycle).toBe('personal')
    expect(blankRule.metaData).toEqual({ name: '', conditions: [] })
  })

  it('mergeEstateReverseCallers appends unseen estate callers without duplicating existing usedBy refs', () => {
    const existing: readonly UdoDependencyRef[] = [
      {
        omwObjectName: 'ORCH_EXISTING_CALLER',
        name: 'Existing Caller',
        udoType: 'ORCH',
        direction: 'usedBy',
      },
    ]
    const fakeState = {
      reverseDepIndex: {
        getCallersOf: () => [
          { omwObjectName: 'ORCH_EXISTING_CALLER', name: 'Existing Caller', udoType: 'ORCH' },
          { omwObjectName: 'ORCH_NEW_CALLER', name: 'New Caller', udoType: 'ORCH' },
        ],
      },
    } as unknown as StudioWorkbenchState

    const merged = mergeEstateReverseCallers(
      fakeState,
      {
        omwObjectName: 'ORCH_TARGET',
        udoType: 'ORCH',
        name: 'Target',
        description: '',
        productCode: '55',
        lifecycle: 'shared',
        family: 'orchestration',
        baseFingerprint: 'fp-1',
        serverFingerprint: 'fp-1',
      },
      existing,
    )
    expect(merged.map((d) => d.omwObjectName)).toEqual(['ORCH_EXISTING_CALLER', 'ORCH_NEW_CALLER'])
    expect(merged[1]?.direction).toBe('usedBy')
  })

  it('stageConnectionSecret and activeConnectionSecrets bind secrets to current docLoadId and drop stale entries', () => {
    const connDoc = openWorkbenchDoc({
      family: 'connection',
      single: {
        udoType: 'SFTCON',
        omwObjectName: 'CONN_REST_01',
        name: 'REST Conn',
        description: '',
        productCode: '55',
        lifecycle: 'personal',
        metaData: {
          name: 'REST Conn',
          type: 'REST',
          connectionInfo: {
            endpoint: 'https://api.example.com',
            authType: 'BASIC',
            username: 'svc_user',
            password: '********',
          },
        },
        rawEnvelope: {},
      },
    })
    const st = {
      doc: connDoc,
      docLoadId: 7,
      connectionSecrets: new Map(),
      connectionSecretsDocLoadId: 7,
    } as unknown as StudioWorkbenchState

    stageConnectionSecret(st, {
      target: { kind: 'field', field: 'password' },
      nextValue: 's3cr3t',
    })
    expect(activeConnectionSecrets(st)).toHaveLength(1)

    // Switching docLoadId clears previously staged connection secrets automatically
    st.docLoadId = 8
    expect(activeConnectionSecrets(st)).toEqual([])
    expect(st.connectionSecrets.size).toBe(0)
  })
})
