import { describe, expect, it } from 'vite-plus/test'

import {
  ORCHESTRATION_INPUT_TYPES,
  ORCHESTRATION_SYSTEM_VALUES,
  parseOrchestrationMetadata,
  type OrchestrationDataType,
  type OrchestrationInputSpec,
} from '@tamesystems/jde-orchestrator'

import {
  ORCHESTRATION_INPUT_TYPES as reexportedInputTypes,
  ORCHESTRATION_SYSTEM_VALUES as reexportedSystemValues,
} from './graph-ir.ts'
import { optionMatches } from './inspector-primitives.tsx'
import {
  buildExampleRequest,
  collectStartStepValues,
  isDuplicateInputName,
  isKnownInputWireType,
  nextUnusedInputName,
  rawInputWireType,
  readArrayChildFields,
  START_OPTIONS,
  writeArrayChildFields,
  type ArrayChildField,
} from './start-inspector-model.ts'

describe('op1-a1a-1 Start inspector data tables, option registry, and pure model helpers', () => {
  it('AT1: exports all 11 native ORCHESTRATION_SYSTEM_VALUES in §3.4 order and the 7 ORCHESTRATION_INPUT_TYPES with plain labels', () => {
    expect(ORCHESTRATION_SYSTEM_VALUES).toEqual([
      { name: "User's Address Book Number", type: 'Numeric' },
      { name: "User's Name", type: 'String' },
      { name: 'User ID', type: 'String' },
      { name: 'User ID Long', type: 'String' },
      { name: 'System Date', type: 'Date' },
      { name: 'System Time', type: 'String' },
      { name: 'Orchestration Input', type: 'Object' },
      { name: 'Environment', type: 'String' },
      { name: 'Orchestration Name', type: 'String' },
      { name: 'Orchestration ID', type: 'String' },
      { name: "User's Language", type: 'String' },
    ])
    expect(reexportedSystemValues).toBe(ORCHESTRATION_SYSTEM_VALUES)

    expect(ORCHESTRATION_INPUT_TYPES).toEqual([
      { value: 'String', label: 'Text' },
      { value: 'Numeric', label: 'Number' },
      { value: 'Boolean', label: 'Yes/No' },
      { value: 'Date', label: 'Date' },
      { value: 'Array', label: 'Array' },
      { value: 'Object', label: 'Object' },
      { value: 'File', label: 'File' },
    ])
    expect(reexportedInputTypes).toBe(ORCHESTRATION_INPUT_TYPES)
  })

  it('AT2: allocates the first unused Input_N name and checks duplicate sibling names while ignoring self', () => {
    expect(nextUnusedInputName([])).toBe('Input_1')
    expect(nextUnusedInputName([{ name: 'Input_1' }, { name: 'Input_3' }])).toBe('Input_2')
    expect(nextUnusedInputName([{ name: 'Input_1' }, { name: 'Input_2' }])).toBe('Input_3')
    expect(nextUnusedInputName([{ name: '  Input_1  ' }, { name: 'BranchPlant' }])).toBe('Input_2')

    const rows = [{ name: 'Input_1' }, { name: 'Input_3' }, { name: 'BranchPlant' }]
    expect(isDuplicateInputName(rows, 'Input_1', 0)).toBe(false)
    expect(isDuplicateInputName(rows, 'Input_3', 0)).toBe(true)
    expect(isDuplicateInputName(rows, ' Input_3 ', 0)).toBe(true)
    expect(isDuplicateInputName(rows, 'Input_2', 0)).toBe(false)
    expect(isDuplicateInputName(rows, '   ', 0)).toBe(false)
  })

  it('AT3: reads raw wire input types from rawSnapshot and distinguishes known from unknown wire types', () => {
    const doc = parseOrchestrationMetadata(
      {
        name: 'ORCH_RawTypes',
        inputTypes: [
          { name: 'LegacyField', type: 'CustomJdeType' },
          { name: 'OrderDate', type: 'Date - MM/dd/yyyy' },
          { name: 'Quantity', type: 'Numeric' },
        ],
      },
      { omwObjectName: 'ORC_RAW_1' },
    )

    expect(rawInputWireType(doc, 0)).toBe('CustomJdeType')
    expect(isKnownInputWireType(rawInputWireType(doc, 0))).toBe(false)
    expect(rawInputWireType(doc, 1)).toBe('Date - MM/dd/yyyy')
    expect(isKnownInputWireType(rawInputWireType(doc, 1))).toBe(true)
    expect(rawInputWireType(doc, 2)).toBe('Numeric')
    expect(rawInputWireType(doc, 99)).toBe('')

    // Edited type diverges from rawSnapshot -> reflects updated IR type; new row falls back to IR type.
    const editedDoc = {
      ...doc,
      inputs: [
        { ...doc.inputs[0]!, type: 'String' as OrchestrationDataType },
        doc.inputs[1]!,
        doc.inputs[2]!,
        { name: 'Added', type: 'Boolean' as OrchestrationDataType, extra: {} },
      ],
    }
    expect(rawInputWireType(editedDoc, 0)).toBe('String')
    expect(rawInputWireType(editedDoc, 3)).toBe('Boolean')

    // Also supports rawSnapshot.inputs alias and renamed row fallback by index.
    const aliasDoc = parseOrchestrationMetadata(
      { name: 'ORCH_Alias', inputs: [{ name: 'OldName', type: 'CustomAliasType' }] },
      { omwObjectName: 'ORC_RAW_2' },
    )
    const renamedAliasDoc = {
      ...aliasDoc,
      inputs: [{ ...aliasDoc.inputs[0]!, name: 'RenamedField' }],
    }
    expect(rawInputWireType(renamedAliasDoc, 0)).toBe('CustomAliasType')

    const knownTypes = [
      'String',
      'Numeric',
      'Boolean',
      'Date',
      'Date - MM/dd/yyyy',
      'Array',
      'Object',
      'File',
    ]
    for (const wireType of knownTypes) {
      expect(isKnownInputWireType(wireType), wireType).toBe(true)
    }
    for (const unknownType of ['CustomJdeType', '', '   ', 'Unknown', 'Date - ', 'Date - bogus']) {
      expect(isKnownInputWireType(unknownType), unknownType).toBe(false)
    }
  })

  it('AT4: preserves nested array[] child fields alongside unrelated extra keys and emits updating pretty-printed example JSON', () => {
    const baseArrayInput: OrchestrationInputSpec = {
      name: 'Lines',
      type: 'Array',
      required: true,
      extra: {
        displayName: 'Order Lines',
        customOracleTag: 'KEEP_ME',
      },
    }
    expect(readArrayChildFields(baseArrayInput)).toEqual([])

    const initialChildren: readonly ArrayChildField[] = [
      {
        name: 'ItemNumber',
        displayName: 'Item Number',
        type: 'String',
        required: true,
        useBlankDefault: false,
        extra: { oracleSeq: 1 },
      },
      {
        name: 'Qty',
        displayName: 'Quantity',
        type: 'Numeric',
        required: true,
        useBlankDefault: false,
      },
      {
        name: 'Notes',
        type: 'String',
        useBlankDefault: true,
      },
    ]

    const withChildren = writeArrayChildFields(baseArrayInput, initialChildren)
    expect(withChildren.extra['displayName']).toBe('Order Lines')
    expect(withChildren.extra['customOracleTag']).toBe('KEEP_ME')
    expect(withChildren.extra['array']).toEqual([
      {
        oracleSeq: 1,
        name: 'ItemNumber',
        displayName: 'Item Number',
        type: 'String',
        required: true,
        useBlankDefault: false,
      },
      {
        name: 'Qty',
        displayName: 'Quantity',
        type: 'Numeric',
        required: true,
        useBlankDefault: false,
      },
      {
        name: 'Notes',
        type: 'String',
        useBlankDefault: true,
      },
    ])
    expect(readArrayChildFields(withChildren)).toEqual(initialChildren)

    // Non-record entries in raw array[] are ignored safely without throwing.
    const dirtyArrayInput: OrchestrationInputSpec = {
      name: 'Dirty',
      type: 'Array',
      extra: { array: [null, 'bad', { name: 'DateCol', type: 'Date - MM/dd/yyyy' }] },
    }
    expect(readArrayChildFields(dirtyArrayInput)).toEqual([{ name: 'DateCol', type: 'Date' }])

    const inputs: readonly OrchestrationInputSpec[] = [
      { name: 'BranchPlant', type: 'String', defaultValue: 'M30', extra: {} },
      { name: 'BlankText', type: 'String', extra: { useBlankDefault: true } },
      { name: 'PlainText', type: 'String', extra: {} },
      { name: 'Limit', type: 'Numeric', defaultValue: '25', extra: {} },
      { name: 'BadNum', type: 'Numeric', defaultValue: 'not-a-num', extra: {} },
      { name: 'DefaultNum', type: 'Numeric', extra: {} },
      { name: 'Approve', type: 'Boolean', defaultValue: 'true', extra: {} },
      { name: 'Reject', type: 'Boolean', defaultValue: 'false', extra: {} },
      { name: 'Flag', type: 'Boolean', extra: {} },
      { name: 'OrderDate', type: 'Date', extra: {} },
      { name: 'Payload', type: 'Object', extra: {} },
      { name: 'Attachment', type: 'File', extra: {} },
      { name: 'EmptyList', type: 'Array', extra: {} },
      withChildren,
    ]

    const genericJson = buildExampleRequest(inputs)
    expect(genericJson).toContain('\n  ')
    expect(JSON.parse(genericJson)).toEqual({
      BranchPlant: 'M30',
      BlankText: '',
      PlainText: 'string',
      Limit: 25,
      BadNum: 'not-a-num',
      DefaultNum: 0,
      Approve: true,
      Reject: false,
      Flag: false,
      OrderDate: '2026-01-01',
      Payload: {},
      Attachment: 'example.dat',
      EmptyList: [],
      Lines: [{ ItemNumber: 'string', Qty: 0, Notes: '' }],
    })

    // Updating inputs and array children immediately updates the generated JSON.
    const updatedChildren: readonly ArrayChildField[] = [
      ...initialChildren,
      { name: 'LotNumber', type: 'String', required: false },
    ]
    const updatedInputs: readonly OrchestrationInputSpec[] = [
      { name: 'BranchPlant', type: 'String', defaultValue: 'D30', extra: {} },
      writeArrayChildFields(baseArrayInput, updatedChildren),
    ]
    const updatedJson = buildExampleRequest(updatedInputs)
    expect(JSON.parse(updatedJson)).toEqual({
      BranchPlant: 'D30',
      Lines: [{ ItemNumber: 'string', Qty: 0, Notes: '', LotNumber: 'string' }],
    })

    // JDE Standard format emits inputs[] and detailInputs[].repeatingInputs[].
    const standardJson = buildExampleRequest(updatedInputs, 'JDE Standard')
    expect(standardJson).toContain('\n  ')
    expect(JSON.parse(standardJson)).toEqual({
      inputs: [{ name: 'BranchPlant', value: 'D30' }],
      detailInputs: [
        {
          name: 'Lines',
          repeatingInputs: [
            {
              inputs: [
                { name: 'ItemNumber', value: 'string' },
                { name: 'Qty', value: '0' },
                { name: 'Notes', value: '' },
                { name: 'LotNumber', value: 'string' },
              ],
            },
          ],
        },
      ],
    })

    const scalarOnlyStandard = buildExampleRequest(
      [{ name: 'BranchPlant', type: 'String', defaultValue: 'M30', extra: {} }],
      'JDE Standard',
    )
    expect(JSON.parse(scalarOnlyStandard)).toEqual({
      inputs: [{ name: 'BranchPlant', value: 'M30' }],
    })
  })

  it('AT5: extracts step-produced values across form, grid, rule, direct, and branch outputMappings, returning [] when none exist', () => {
    const doc = parseOrchestrationMetadata(
      {
        name: 'ORCH_StepOutputs',
        orchestrationSteps: [
          {
            id: 'step_form',
            name: 'Lookup Order Form',
            type: 'ServiceRequest',
            subType: 'FORM_REQUEST',
            outputMappings: {
              formOutputMappings: [
                {
                  formIndex: 0,
                  outputMappings: [
                    { id: 'F4201.DOCO', name: 'OrderNumber', type: 'Numeric' },
                    { id: 'F4201.DCTO', name: 'OrderType' },
                    { id: 'F4201.DOCO', name: 'OrderNumber', type: 'Numeric' },
                  ],
                  gridOutputMappings: [
                    {
                      outputMappings: [
                        { id: 'F4211.LITM', outputName: 'LineItem', type: 'String' },
                      ],
                    },
                  ],
                },
              ],
              gridOutputMappings: [
                {
                  outputMappings: [{ id: 'F4211.UORG', variableName: 'LineQty', type: 'Numeric' }],
                },
              ],
            },
          },
          {
            id: 'step_rule',
            name: 'Check Credit',
            type: 'Rule',
            outputMappings: {
              ruleOutputMapping: { id: 'RulePass', name: 'CreditApproved', type: 'Boolean' },
            },
            trueActions: [
              {
                id: 'step_custom_true',
                name: 'Calculate Discount',
                type: 'ServiceRequest',
                subType: 'CUSTOM',
                outputMappings: {
                  outputMappings: [{ id: 'DiscountAmt', type: 'Numeric' }],
                },
              },
            ],
            falseActions: [
              {
                id: 'step_direct_array',
                name: 'Capture Hold',
                type: 'LogicExtension',
                outputMappings: [{ name: 'HoldDate', type: 'Date - MM/dd/yyyy' }],
                outputs: [{ name: 'HoldCode', type: 'CustomCode' }],
              },
            ],
          },
          {
            id: 'step_empty_rule',
            name: 'Silent Rule',
            type: 'Rule',
            outputMappings: { ruleOutputMapping: {} },
          },
        ],
      },
      { omwObjectName: 'ORC_STEPS_1' },
    )

    expect(collectStartStepValues(doc)).toEqual([
      { name: 'OrderNumber', stepId: 'step_form', stepName: 'Lookup Order Form', type: 'Numeric' },
      { name: 'OrderType', stepId: 'step_form', stepName: 'Lookup Order Form', type: 'String' },
      { name: 'LineItem', stepId: 'step_form', stepName: 'Lookup Order Form', type: 'String' },
      { name: 'LineQty', stepId: 'step_form', stepName: 'Lookup Order Form', type: 'Numeric' },
      { name: 'CreditApproved', stepId: 'step_rule', stepName: 'Check Credit', type: 'Boolean' },
      {
        name: 'DiscountAmt',
        stepId: 'step_custom_true',
        stepName: 'Calculate Discount',
        type: 'Numeric',
      },
      {
        name: 'HoldDate',
        stepId: 'step_direct_array',
        stepName: 'Capture Hold',
        type: 'Date',
      },
      {
        name: 'HoldCode',
        stepId: 'step_direct_array',
        stepName: 'Capture Hold',
        type: 'Unknown',
      },
    ])

    const noOutputsDoc = parseOrchestrationMetadata(
      {
        name: 'ORCH_NoOutputs',
        orchestrationSteps: [
          {
            id: 'step_notify',
            name: 'Notify Operator',
            type: 'Notification',
            transformations: [{ input: 'OrderNumber', output: 'Subject' }],
          },
        ],
      },
      { omwObjectName: 'ORC_EMPTY_1' },
    )
    expect(collectStartStepValues(noOutputsDoc)).toEqual([])
  })

  it('AT6: matches START_OPTIONS against optionMatches for sections and Oracle wire keywords', () => {
    const ids = START_OPTIONS.map((option) => option.id)
    expect(new Set(ids).size).toBe(START_OPTIONS.length)
    expect(START_OPTIONS.length).toBe(19)

    const matchIds = (query: string) =>
      START_OPTIONS.filter((option) => optionMatches(option, query)).map((option) => option.id)

    expect(matchIds('Inputs')).toEqual([
      'start-input-format',
      'start-inputs',
      'start-input-array',
      'start-files-required',
    ])
    expect(matchIds('System values')).toEqual(['start-system-values'])
    expect(matchIds('Values from steps')).toEqual(['start-step-values'])
    expect(matchIds('inputTypes')).toEqual(['start-inputs', 'start-input-array'])
    expect(matchIds('useBlankDefault')).toEqual(['start-inputs'])
    expect(matchIds('displayName')).toEqual(['start-inputs'])
    expect(matchIds('defaultValue')).toEqual(['start-inputs'])
    expect(matchIds('array')).toEqual([
      'start-input-array',
      'start-files-array-name',
      'start-files-array-content-type',
    ])
    expect(matchIds('system values')).toEqual(['start-system-values'])
    expect(matchIds('step values')).toEqual(['start-step-values'])
    expect(matchIds('Run options')).toEqual([
      'start-stateful',
      'start-require-step-id',
      'start-stateful-version',
      'start-monitor-on-start',
      'start-monitor-environments',
      'start-monitor-users',
    ])
    expect(matchIds('scheduleUDOName')).toEqual(['start-schedule'])
    expect(matchIds('monitorOnStart')).toEqual(['start-monitor-on-start'])
    expect(matchIds('zzzz-no-match')).toEqual([])
  })
})
