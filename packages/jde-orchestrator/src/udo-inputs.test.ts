import { describe, expect, it } from 'vite-plus/test'

import { extractUdoInputsFromMetaData, resolveStepUdoType } from './udo-inputs.ts'

describe('extractUdoInputsFromMetaData across real EnterpriseOne 9.2.26.2 UDO shapes', () => {
  it('extracts ORCH inputTypes with required/default metadata', () => {
    expect(
      extractUdoInputsFromMetaData({
        inputTypes: [
          {
            name: 'Package_Name',
            type: 'String',
            required: true,
            defaultValue: 'PY920FA',
            displayName: 'Package_Name',
          },
          { name: 'MaxRows', dataType: 9, required: false },
        ],
      }),
    ).toEqual([
      { name: 'Package_Name', type: 'String', required: true, defaultValue: 'PY920FA' },
      { name: 'MaxRows', type: 'Numeric', required: false },
    ])
  })

  it('extracts FormRequest, DataRequest, Connector, and Report inputs from serviceRequestSteps', () => {
    expect(
      extractUdoInputsFromMetaData({
        serviceRequestSteps: [
          {
            type: 'formRequest',
            formActions: [
              { type: 'input', input: 'Package_Name', action: 'SetQBEValue', title: 'Grid' },
              { type: 'action', controlID: '15', action: 'DoAction', title: 'Find' },
            ],
            formInterconnects: [{ value: '${Path_Code}' }],
          },
          {
            type: 'dataRequest',
            dataRequest: {
              variableNames: 'Count',
              query: {
                complexQuery: [
                  {
                    query: {
                      condition: [
                        {
                          controlId: 'F20111.EMPLOYID',
                          value: [{ content: '${Employee ID 1}', specialValueId: '0' }],
                        },
                      ],
                    },
                  },
                ],
              },
            },
          },
          {
            type: 'batch',
            launchUBERequest: {
              riValues: [
                { id: 4, value: '${OrderCompany}' },
                { id: 8, value: 'EP90CA24' },
              ],
            },
          },
          {
            type: 'connector',
            connectorRequest: {
              inputs: [{ name: 'TenantId', type: 'String', required: true }],
            },
          },
        ],
      }),
    ).toEqual([
      { name: 'Package_Name', type: 'String', description: 'Grid' },
      { name: 'Path_Code', type: 'String' },
      { name: 'Employee ID 1', type: 'String' },
      { name: 'OrderCompany', type: 'String' },
      { name: 'TenantId', type: 'String', required: true },
    ])
  })

  it('extracts Rule conditions (both JDE value1/value2 and simplified left/right), LEX inputs, and Notification template vars', () => {
    expect(
      extractUdoInputsFromMetaData({
        conditions: [
          {
            operator: '=',
            type: 'Boolean',
            value1: { value: 'Result' },
            value2: { literalValue: true, value: 'true' },
          },
        ],
      }),
    ).toEqual([{ name: 'Result', type: 'Boolean' }])

    expect(
      extractUdoInputsFromMetaData({
        lexDefinition: JSON.stringify({
          structure: [
            { type: 'DS', name: 'Company List', dataType: 2, ioType: 1, isRequired: true },
            { type: 'DS', name: 'OutputOnly', dataType: 9, ioType: 2, isRequired: false },
            { type: 'DS', name: 'InOutDate', dataType: 11, ioType: 3, isRequired: false },
          ],
        }),
      }),
    ).toEqual([
      { name: 'Company List', type: 'String', required: true },
      { name: 'InOutDate', type: 'Date' },
    ])

    expect(
      extractUdoInputsFromMetaData({
        messageBody: 'There are ${records} lease(s) in ${branch}.',
      }),
    ).toEqual([
      { name: 'records', type: 'String' },
      { name: 'branch', type: 'String' },
    ])
  })

  it('infers UDO type from explicit type, stepType, or OMW prefix', () => {
    expect(resolveStepUdoType('ORC_2104140001JDE', undefined, undefined, 'SREQ')).toBe('ORCH')
    expect(resolveStepUdoType('SRE_1810230001JDE', undefined, undefined, 'ORCH')).toBe('SREQ')
    expect(resolveStepUdoType('RUL_2104140003JDE', undefined, undefined, 'SREQ')).toBe('RULE')
    expect(resolveStepUdoType('NTF_1712150002JDE', undefined, undefined, 'ORCH')).toBe('NTF')
    expect(resolveStepUdoType('LEX_2512120001JDE', undefined, undefined, 'SREQ')).toBe('LEX')
    expect(resolveStepUdoType('CUSTOM_ID', undefined, 'Rule', 'SREQ')).toBe('RULE')
    expect(resolveStepUdoType('CUSTOM_ID', 'NTF', 'Rule', 'SREQ')).toBe('NTF')
  })
})
