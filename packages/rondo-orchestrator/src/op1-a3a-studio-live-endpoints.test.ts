import { describe, expect, it } from 'vite-plus/test'

import { createOfflineStudioClient } from './sample-studio.ts'
import {
  createStudioReadClient,
  isAllowedStudioReadPath,
  type FetchResponseLike,
} from './studio-client.ts'

function jsonResponse(body: unknown, status = 200): FetchResponseLike {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json' },
    async text() {
      return JSON.stringify(body)
    },
  }
}

describe('OP1-A3a: StudioReadClient live & offline metadata endpoints', () => {
  it('AT1-AT3: live client dispatches allowlisted getInputs, getStepInputs, and getAvailableOutputs through rondo-orchestrator', async () => {
    expect(isAllowedStudioReadPath('/jderest/studio/orchestrator/getInputs')).toBe(true)
    expect(isAllowedStudioReadPath('/jderest/studio/orchestrator/getStepInputs')).toBe(true)
    expect(isAllowedStudioReadPath('/jderest/studio/orchestrator/getAvailableOutputs')).toBe(true)

    const seenPaths: string[] = []
    const client = createStudioReadClient({
      session: {
        endpoint: 'https://ais.example.com/jderest',
        token: 'tok-a3a',
        username: 'JDE_DEV',
        environment: 'JDV920',
        role: '*ALL',
      },
      fetch: async (url) => {
        seenPaths.push(new URL(url).pathname)
        if (url.includes('/udo/getSingle/ORCH/')) {
          return jsonResponse({
            omwObjectName: 'ORCH_OrderRelease',
            name: 'ORCH_OrderRelease',
            metaData: {
              name: 'ORCH_OrderRelease',
              inputTypes: [{ name: 'OrderNumber', type: 'String', required: true }],
              orchestrationSteps: [],
            },
          })
        }
        if (url.includes('/udo/getSingle/SREQ/')) {
          return jsonResponse({
            omwObjectName: 'SREQ_F41021_Availability',
            name: 'SREQ_F41021_Availability',
            metaData: {
              serviceRequestSteps: [
                {
                  type: 'formRequest',
                  formActions: [{ type: 'input', input: 'F41021.MCU', defaultValue: 'M30' }],
                },
              ],
            },
          })
        }
        return jsonResponse({
          stepOutputs: {
            step_lookup: [{ name: 'AvailableQty', type: 'Numeric', isArray: false }],
          },
        })
      },
    })

    expect(await client.getInputs('ORCH_OrderRelease', 'ORCH')).toEqual([
      { name: 'OrderNumber', type: 'String', required: true },
    ])
    expect(
      await client.getStepInputs({
        omwObjectName: 'SREQ_F41021_Availability',
        stepType: 'ServiceRequest',
        subType: 'DATA_REQUEST',
      }),
    ).toEqual([{ name: 'F41021.MCU', type: 'String', defaultValue: 'M30' }])
    expect(await client.getAvailableOutputs({ name: 'ORCH_OrderRelease' })).toEqual([
      {
        name: 'AvailableQty',
        type: 'Numeric',
        stepName: 'step_lookup',
        scope: 'step',
        isArray: false,
      },
    ])
    expect(seenPaths).toEqual([
      '/jderest/studio/udo/getSingle/ORCH/ORCH_OrderRelease',
      '/jderest/studio/udo/getSingle/SREQ/SREQ_F41021_Availability',
      '/jderest/studio/orchestrator/getAvailableOutputs',
    ])
  })

  it('AT4: offline studio client derives typed getInputs, getStepInputs, and getAvailableOutputs for sample UDOs and returns [] for unknown IDs', async () => {
    const offline = createOfflineStudioClient()

    const orchInputs = await offline.getInputs('ORCH_260101001', 'ORCH')
    expect(orchInputs.map((i) => i.name)).toEqual([
      'BranchPlant',
      'ItemNumber',
      'FromLocation',
      'ToLocation',
      'LotNumber',
      'Quantity',
    ])
    expect(orchInputs.find((i) => i.name === 'Quantity')).toMatchObject({
      type: 'Numeric',
      required: true,
      defaultValue: '10',
    })

    const dataReqInputs = await offline.getStepInputs({
      omwObjectName: 'SREQ_F41021_Availability',
      stepType: 'ServiceRequest',
      subType: 'DATA_REQUEST',
      udoType: 'SREQ',
    })
    expect(dataReqInputs.map((i) => i.name)).toEqual([
      'F41021.MCU',
      'F41021.LITM',
      'F41021.LOCN',
      'F41021.LOTN',
    ])
    expect(dataReqInputs.every((i) => i.type === 'String')).toBe(true)

    const formReqInputs = await offline.getStepInputs({
      omwObjectName: 'SREQ_P4113_Transfer',
      stepType: 'ServiceRequest',
      subType: 'FORM_REQUEST',
      udoType: 'SREQ',
    })
    expect(formReqInputs.map((i) => i.name)).toEqual([
      'BranchPlant',
      'ItemNumber',
      'Quantity',
      'FromLocation',
      'ToLocation',
    ])
    expect(formReqInputs.find((i) => i.name === 'Quantity')).toMatchObject({
      type: 'Numeric',
      required: true,
    })

    const ruleInputs = await offline.getStepInputs({
      omwObjectName: 'RULE_LotActiveAndAvailable',
      stepType: 'Rule',
      udoType: 'RULE',
    })
    expect(ruleInputs.map((i) => i.name)).toEqual(['LotStatus', 'AvailableQty', 'RequestedQty'])
    expect(ruleInputs.find((i) => i.name === 'AvailableQty')?.type).toBe('Numeric')
    expect(ruleInputs.find((i) => i.name === 'RequestedQty')?.type).toBe('Numeric')

    const ntfInputs = await offline.getInputs('NTF_InventoryShortage', 'NTF')
    expect(ntfInputs.map((i) => i.name)).toEqual(['Item', 'Lot', 'BranchPlant'])
    expect(
      await offline.getStepInputs({
        omwObjectName: 'NTF_InventoryShortage',
        stepType: 'Notification',
        udoType: 'NTF',
      }),
    ).toEqual(ntfInputs)

    const orchSingle = await offline.getSingleUdo('ORCH', 'ORCH_260101001')
    const outputs = await offline.getAvailableOutputs(orchSingle.metaData)
    expect(outputs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'AvailableQty',
          type: 'Numeric',
          stepId: 'step_lookup_lot',
          stepName: 'Check the lot',
          scope: 'step',
        }),
        expect.objectContaining({
          name: 'LotStatus',
          type: 'String',
          stepId: 'step_lookup_lot',
          stepName: 'Check the lot',
          scope: 'step',
        }),
        expect.objectContaining({
          name: 'RuleResult',
          type: 'Boolean',
          stepId: 'step_rule_lot_ok',
          stepName: 'Enough quantity?',
          scope: 'step',
        }),
        expect.objectContaining({
          name: 'DocumentNumber',
          type: 'String',
          scope: 'orchestration',
        }),
      ]),
    )

    expect(await offline.getInputs('ORCH_UNKNOWN_999')).toEqual([])
    expect(await offline.getStepInputs({ omwObjectName: 'SREQ_UNKNOWN_999' })).toEqual([])
    expect(await offline.getAvailableOutputs({ omwObjectName: 'ORCH_UNKNOWN_999' })).toEqual([])
    expect(await offline.getAvailableOutputs({})).toEqual([])
  })
})
