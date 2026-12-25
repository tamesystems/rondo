import { OutcomeUnknownError } from '@tamesystems/jde-ais'
import { describe, expect, expectTypeOf, it } from 'vite-plus/test'

import {
  diffOrchestrationDocuments,
  extractEffectiveOrchestrationOutputs,
  fromNativeStepDiscriminator,
  getStepKindSpec,
  isValidNativeWireStepType,
  lintOrchestrationDocument,
  parseComponentDocument,
  parseOrchestrationMetadata,
  parseStudioComponentMetadata,
  serializeComponentDocument,
  serializeOrchestrationMetadata,
  serializeStudioComponentMetadata,
  STEP_KIND_TABLE,
  toNativeStepDiscriminator,
  type AttachmentRequestDoc,
  type DataRequestDoc,
  type FormRequestDoc,
  type LogicExtensionDoc,
  type NotificationDoc,
  type OrchestrationStepNode,
  type OrchestrationStepType,
  type RuleDoc,
} from './index.ts'
import { createStudioWriteClient, type StudioWriteClientOptions } from './studio.ts'

describe('Wave 1 (P0) — Native JDE 9.2.26.2 Wire Discriminators & New Step Serialization', () => {
  const NATIVE_CASES = [
    ['FormRequest', 'ServiceRequest', 'FORM_REQUEST'],
    ['DataRequest', 'ServiceRequest', 'DATA_REQUEST'],
    ['Connector', 'ServiceRequest', 'CONNECTOR'],
    ['Custom', 'ServiceRequest', 'CUSTOM'],
    ['Report', 'ServiceRequest', 'REPORT'],
    ['Message', 'ServiceRequest', 'MESSAGE'],
    ['Watchlist', 'ServiceRequest', 'WATCHLISTS'],
    ['Attachment', 'ServiceRequest', 'ATTACHMENTS'],
    ['Rule', 'Rule', undefined],
    ['CrossReference', 'CrossReference', undefined],
    ['WhiteList', 'WhiteList', undefined],
    ['Orchestration', 'Orchestration', undefined],
    ['Notification', 'Notification', undefined],
    ['LogicExtension', 'LogicExtension', undefined],
    ['Pause', 'Pause', undefined],
  ] as const

  it('covers every known IR kind once, including the non-insertable ServiceRequest placeholder', () => {
    type Covered = (typeof NATIVE_CASES)[number][0] | 'ServiceRequest'
    expectTypeOf<Covered>().toEqualTypeOf<Exclude<OrchestrationStepType, 'Unknown'>>()
    expect(STEP_KIND_TABLE.map((row) => row.irType).sort()).toEqual(
      [...NATIVE_CASES.map(([kind]) => kind), 'ServiceRequest'].sort(),
    )
    for (const row of STEP_KIND_TABLE) {
      expect(getStepKindSpec(row.irType)).toBe(row)
      expect(row.insertable).toBe(row.irType !== 'ServiceRequest')
      for (const alias of row.aliases) {
        expect(fromNativeStepDiscriminator(alias)).toBe(row.irType)
      }
    }
    expect(getStepKindSpec('Unknown')).toBeUndefined()
    expect(toNativeStepDiscriminator('ServiceRequest')).toEqual({ type: 'ServiceRequest' })
  })

  it.each(NATIVE_CASES)(
    'bidirectionally maps %s <-> (%s, %s) and validates native wire discriminators',
    (stepType, wireType, wireSubType) => {
      const disc = toNativeStepDiscriminator(stepType)
      expect(disc.type).toBe(wireType)
      expect(disc.subType).toBe(wireSubType)
      expect(isValidNativeWireStepType(disc.type, disc.subType)).toBe(true)
      expect(fromNativeStepDiscriminator(disc.type, disc.subType)).toBe(stepType)
    },
  )

  it.each([
    'Rule',
    'Pause',
    'Notification',
    'LogicExtension',
    'Orchestration',
    'CrossReference',
    'WhiteList',
  ])('rejects a stray subtype on %s without changing its identity or wire data', (type) => {
    const subType = 'FORM_REQUEST'
    expect(isValidNativeWireStepType(type, subType)).toBe(false)
    expect(fromNativeStepDiscriminator(type, subType)).toBe(type)
    const wire = { orchestrationSteps: [{ name: 'Check', type, subType }] }
    const doc = parseOrchestrationMetadata(wire, { omwObjectName: 'ORC_CHECK' })
    expect(doc.steps[0]?.type).toBe(type)
    expect(lintOrchestrationDocument(doc)).toContainEqual(
      expect.objectContaining({ code: 'INVALID_WIRE_STEP_TYPE', severity: 'error' }),
    )
    expect(serializeOrchestrationMetadata(doc)).toEqual(wire)
  })

  it.each([undefined, '', '  ', 'UNRECOGNIZED', 'Rule', 'Pause', 'ServiceRequest'])(
    'cannot resolve a ServiceRequest with subtype %s',
    (subType) => {
      expect(isValidNativeWireStepType('ServiceRequest', subType)).toBe(false)
      expect(fromNativeStepDiscriminator('ServiceRequest', subType)).toBe('Unknown')
    },
  )

  it('only selects a service subtype for the ServiceRequest wire type', () => {
    expect(fromNativeStepDiscriminator('Service Request', 'custom_request')).toBe('Custom')
    expect(fromNativeStepDiscriminator('LEX', 'FORM_REQUEST')).toBe('LogicExtension')
    expect(fromNativeStepDiscriminator('DataRequest', 'FORM_REQUEST')).toBe('DataRequest')
    expect(fromNativeStepDiscriminator('unrecognized', 'FORM_REQUEST')).toBe('Unknown')
  })

  it('rejects all 8 UI-only service request kinds as raw wire step types', () => {
    const uiOnlyTypes = [
      'FormRequest',
      'DataRequest',
      'Connector',
      'Custom',
      'Report',
      'Message',
      'Watchlist',
      'Attachment',
      'Unknown',
    ]
    for (const rawType of uiOnlyTypes) {
      expect(isValidNativeWireStepType(rawType)).toBe(false)
    }
    expect(isValidNativeWireStepType('ServiceRequest', 'NOT_A_REAL_SUBTYPE')).toBe(false)
  })

  it('emits native ServiceRequest+subType and { input: source, output: target } for newly authored steps and mappings', () => {
    const base = parseOrchestrationMetadata(
      {
        name: 'ORCH_AuthorNew',
        shortDesc: 'New steps test',
        productCode: '55',
        inputTypes: [{ name: 'ItemNumber', type: 'String', required: true }],
        orchestrationSteps: [],
      },
      { omwObjectName: 'ORC_NEW_1' },
    )

    const newSteps: OrchestrationStepNode[] = [
      {
        id: '1',
        name: 'Lookup F4101',
        type: 'DataRequest',
        udoName: 'SREQ_F4101',
        transformations: [{ target: 'F4101.LITM', source: 'ItemNumber', extra: {} }],
        trueActions: [],
        falseActions: [],
        extra: {},
      },
      {
        id: '2',
        name: 'Post Form',
        type: 'FormRequest',
        udoName: 'SREQ_P4101',
        transformations: [{ target: 'LITM', source: 'ItemNumber', defaultValue: '210', extra: {} }],
        trueActions: [],
        falseActions: [],
        extra: {},
      },
      {
        id: '3',
        name: 'Wait Approval',
        type: 'Pause',
        transformations: [],
        trueActions: [],
        falseActions: [],
        extra: {},
      },
    ]

    const serialized = serializeOrchestrationMetadata({ ...base, steps: newSteps })
    const wireSteps = serialized['orchestrationSteps'] as Record<string, unknown>[]
    expect(wireSteps).toHaveLength(3)
    expect(wireSteps[0]).toEqual({
      stepId: 1,
      name: 'Lookup F4101',
      type: 'ServiceRequest',
      subType: 'DATA_REQUEST',
      omwObjectName: 'SREQ_F4101',
      transformations: [{ input: 'ItemNumber', output: 'F4101.LITM' }],
    })
    expect(wireSteps[1]).toEqual({
      stepId: 2,
      name: 'Post Form',
      type: 'ServiceRequest',
      subType: 'FORM_REQUEST',
      omwObjectName: 'SREQ_P4101',
      transformations: [{ input: 'ItemNumber', output: 'LITM', defaultValue: '210' }],
    })
    expect(wireSteps[2]).toEqual({
      stepId: 3,
      name: 'Wait Approval',
      type: 'Pause',
    })

    // Linter confirms zero wire-discriminator errors on newly authored native steps
    const issues = lintOrchestrationDocument({ ...base, steps: newSteps })
    expect(issues.filter((i) => i.code === 'INVALID_WIRE_STEP_TYPE')).toEqual([])
  })

  it('re-emits native discriminator when an existing step type is changed and flags invalid legacy wire types in lint', () => {
    const legacy = parseOrchestrationMetadata(
      {
        name: 'ORCH_Legacy',
        shortDesc: 'Legacy',
        orchestrationSteps: [{ name: 'Old Form', type: 'FormRequest', omwObjectName: 'SREQ_1' }],
      },
      { omwObjectName: 'ORC_LEG_1' },
    )
    expect(lintOrchestrationDocument(legacy).some((i) => i.code === 'INVALID_WIRE_STEP_TYPE')).toBe(
      true,
    )

    // Changing step.type to DataRequest emits canonical native wire discriminator
    const updated = {
      ...legacy,
      steps: legacy.steps.map((s) => ({ ...s, type: 'DataRequest' as const })),
    }
    const serialized = serializeOrchestrationMetadata(updated)
    const steps = serialized['orchestrationSteps'] as Record<string, unknown>[]
    expect(steps[0]?.['type']).toBe('ServiceRequest')
    expect(steps[0]?.['subType']).toBe('DATA_REQUEST')
    expect(
      lintOrchestrationDocument(updated).some((i) => i.code === 'INVALID_WIRE_STEP_TYPE'),
    ).toBe(false)
  })

  it('warns instead of failing on Oracle pre-9.2.4 bound ServiceRequest steps without subType, while erroring on unbound ones', () => {
    const boundLegacy = parseOrchestrationMetadata(
      {
        name: 'JDE_ORCH_LegacyBound',
        orchestrationSteps: [
          {
            type: 'ServiceRequest',
            name: 'Legacy_Lookup',
            omwObjectName: 'SRE_1807310009JDE',
          },
        ],
      },
      { omwObjectName: 'ORC_1808010003JDE' },
    )
    expect(lintOrchestrationDocument(boundLegacy)).toContainEqual(
      expect.objectContaining({ code: 'INVALID_WIRE_STEP_TYPE', severity: 'warning' }),
    )

    const unboundLegacy = parseOrchestrationMetadata(
      {
        name: 'JDE_ORCH_Unbound',
        orchestrationSteps: [{ type: 'ServiceRequest', name: 'Missing_Sreq' }],
      },
      { omwObjectName: 'ORC_UNBOUND' },
    )
    expect(lintOrchestrationDocument(unboundLegacy)).toContainEqual(
      expect.objectContaining({ code: 'INVALID_WIRE_STEP_TYPE', severity: 'error' }),
    )
  })
})

describe('Wave 1 (P0) — 100% Exact Zero-Delta No-Op Round-Trip Across All 15 Live Families', () => {
  it('round-trips ORCH v2 and v3 with zero added, removed, or changed keys', () => {
    const orchV2Wire: Record<string, unknown> = {
      name: 'JDE_ORCH_SampleV2',
      omwObjectName: 'ORC_00000001JDE',
      shortDesc: 'Sample v2 orchestration',
      productCode: '41',
      locale: 'en',
      version: 'v2',
      inputFormat: 'JDE Standard',
      stateful: false,
      requireStepId: false,
      updateTime: 1700000000000,
      inputTypes: [
        {
          name: 'EffectiveDate',
          displayName: 'Effective Date',
          type: 'Date - MM/dd/yyyy',
          required: false,
          useBlankDefault: false,
        },
      ],
      variableTypes: [],
      orchestrationSteps: [
        {
          name: 'LookupItem',
          omwObjectName: 'SREQ_0001JDE',
          type: 'ServiceRequest',
          continueOnError: false,
          fireAndForget: false,
          includeRawOutput: false,
          transformations: [{ input: 'EffectiveDate', output: 'DateIn' }],
          outputMappings: {
            formOutputMappings: [
              {
                formIndex: 0,
                outputMappings: [{ id: 'F4101.LITM', name: 'ItemNumber' }],
              },
            ],
            ruleOutputMapping: {},
          },
        },
      ],
    }

    const docV2 = parseOrchestrationMetadata(orchV2Wire, { omwObjectName: 'ORC_00000001JDE' })
    expect(docV2.stateful).toBe(false)
    expect(docV2.inputs[0]?.type).toBe('Date')
    expect(docV2.inputs[0]?.required).toBe(false)
    expect(docV2.steps[0]?.continueOnError).toBe(false)
    expect(serializeOrchestrationMetadata(docV2)).toEqual(orchV2Wire)

    const orchV3Wire: Record<string, unknown> = {
      name: 'JDE_ORCH_SampleV3',
      omwObjectName: 'ORC_00000002JDE',
      shortDesc: 'Short header desc',
      description: 'Detailed long description that must never be clobbered by shortDesc',
      productCode: '42',
      version: 'v3',
      studioVersion: '9.2.26.2',
      inputFormat: 'Generic',
      stateful: false,
      requireStepId: true,
      fileInput: {
        acceptingFiles: true,
        fileInputsRequired: true,
        fileList: [
          {
            contentType: 'application/pdf',
            fileNamePattern: '*.pdf',
            required: true,
            variableName: 'InvoicePdf',
          },
        ],
      },
      fileOutput: {
        includeJSONOutputFile: true,
        isZipOutput: false,
        useResponseBytes: false,
        orchOutputFiles: [{ arrayName: '', useArray: false, variable: 'OutFile' }],
      },
      inputsToOutputMappings: [{ id: 'EchoInput', name: 'EchoedInput', type: 'String' }],
      inputTypes: [
        {
          name: 'OrderDate',
          type: 'Date - MM/dd/yyyy',
          required: false,
          defaultValue: '',
          useBlankDefault: true,
        },
      ],
      orchestrationSteps: [
        {
          stepId: 1,
          name: 'CheckRule',
          omwObjectName: 'RULE_0001JDE',
          type: 'Rule',
          iterateOver: '',
          continueOnError: false,
          transformations: [
            { output: 'DefaultOnlyTarget', defaultValue: 'ACTIVE' },
            { input: 'OrderDate', output: 'DateParam', defaultValue: '' },
          ],
          outputMappings: {
            ruleOutputMapping: { id: 'RulePassed', name: 'RuleOutcome', type: 'Boolean' },
          },
          trueActions: [
            {
              stepId: 2,
              name: 'FetchGrid',
              omwObjectName: 'SREQ_0002JDE',
              type: 'ServiceRequest',
              subType: 'DATA_REQUEST',
              iterateOver: '',
              continueOnError: false,
              outputMappings: {
                formOutputMappings: [
                  {
                    formIndex: 0,
                    gridOutputMappings: [
                      {
                        outputMappings: [
                          { id: 'F4211.DOCO', name: 'OrderNumber', type: 'Numeric' },
                          { id: 'F4211.DCTO', name: 'OrderType', type: 'String' },
                        ],
                      },
                    ],
                  },
                ],
              },
            },
          ],
        },
      ],
    }

    const docV3 = parseOrchestrationMetadata(orchV3Wire, { omwObjectName: 'ORC_00000002JDE' })
    expect(serializeOrchestrationMetadata(docV3)).toEqual(orchV3Wire)

    // Verify extractEffectiveOrchestrationOutputs recovers native outputs without injecting root outputs[]
    const effectiveOutputs = extractEffectiveOrchestrationOutputs(docV3)
    expect(effectiveOutputs.map((o) => o.name)).toEqual([
      'EchoedInput',
      'RuleOutcome',
      'OrderNumber',
      'OrderType',
    ])

    // Single-field edit on description updates ONLY shortDesc and preserves long description
    const editedShort = serializeOrchestrationMetadata({
      ...docV3,
      description: 'Updated short desc',
    })
    expect(editedShort['shortDesc']).toBe('Updated short desc')
    expect(editedShort['description']).toBe(
      'Detailed long description that must never be clobbered by shortDesc',
    )

    // Deep wire diff detects fileOutput / errorResponseVariable changes
    const docV3DeepEdited = parseOrchestrationMetadata(
      {
        ...orchV3Wire,
        fileOutput: {
          ...(orchV3Wire['fileOutput'] as Record<string, unknown>),
          isZipOutput: true,
        },
      },
      { omwObjectName: 'ORC_00000002JDE' },
    )
    const diffs = diffOrchestrationDocuments(docV3, docV3DeepEdited)
    expect(
      diffs.some((d) => d.path === 'wire.fileOutput.isZipOutput' && d.kind === 'changed'),
    ).toBe(true)
  })

  it('round-trips multi-form FormRequest (3 forms, 10 actions) losslessly and patches surgically', () => {
    const wire: Record<string, unknown> = {
      name: 'SREQ_MultiForm',
      omwObjectName: 'SREQ_12JDE',
      shortDesc: 'Three-form address update',
      productCode: '01',
      appStack: true,
      bypassER: false,
      returnFromAllForms: false,
      studioVersion: '9.2.26.2',
      serviceRequestSteps: [
        {
          type: 'formRequest',
          appOID: 'P01012_W01012B_ZJDE0001',
          formTitle: 'Work With Addresses',
          bypassER: false,
          formActions: [
            { action: 'SetControlValue', controlID: '54', input: 'SearchType', value: 'C' },
            { action: 'SetControlValue', controlID: '1[19]', input: 'AN8' },
            { action: 'DoAction', controlID: '15', title: 'Find' },
            { action: 'SelectRow', controlID: '1.0' },
          ],
        },
        {
          type: 'formRequest',
          appOID: 'P01012_W01012A',
          version: 'ZJDE0001',
          formTitle: 'Address Book Revision',
          bypassER: false,
          formActions: [
            {
              action: 'SetControlValue',
              controlID: '28',
              input: 'AlphaName',
              defaultValue: { literalValue: true, value: 'DEFAULT' },
            },
            { action: 'SetControlValue', controlID: '34', input: 'TaxId' },
            { action: 'SetControlValue', controlID: '40', input: 'Address1' },
            { action: 'SetControlValue', controlID: '42', input: 'City' },
            { action: 'SetControlValue', controlID: '44', input: 'Postal' },
            { action: 'DoAction', controlID: '12', title: 'OK' },
          ],
        },
        {
          type: 'formRequest',
          appOID: 'P01012_W01012C_ZJDE0001',
          formTitle: 'Confirmation',
          bypassER: false,
          formActions: [],
        },
      ],
    }

    const doc = parseStudioComponentMetadata(
      'form_request',
      wire,
      'SREQ_MultiForm',
    ) as FormRequestDoc
    expect(doc.application).toBe('P01012')
    expect(doc.formName).toBe('W01012B')
    expect(doc.version).toBe('ZJDE0001')
    expect(doc.forms).toHaveLength(3)
    const totalActions = (doc.forms ?? []).reduce((sum, f) => sum + f.actions.length, 0)
    expect(totalActions).toBe(10)
    expect(serializeStudioComponentMetadata(doc)).toEqual(wire)

    // Surgical single-field edit on form 0 version does not inject flat shadow keys
    const edited = serializeStudioComponentMetadata({ ...doc, version: 'ZJDE0002' })
    expect(edited['application']).toBeUndefined()
    expect(edited['formActions']).toBeUndefined()
    const steps = edited['serviceRequestSteps'] as Record<string, unknown>[]
    expect(steps[0]?.['appOID']).toBe('P01012_W01012B_ZJDE0002')
    expect(steps[1]).toEqual((wire['serviceRequestSteps'] as unknown[])[1])
  })

  it('round-trips DataRequest (complexQuery + aggregation) losslessly and patches surgically', () => {
    const wire: Record<string, unknown> = {
      name: 'SREQ_F41021Agg',
      omwObjectName: 'SREQ_13JDE',
      shortDesc: 'Inventory aggregation',
      productCode: '41',
      serviceRequestSteps: [
        {
          type: 'dataRequest',
          dataRequest: {
            targetName: 'F41021',
            targetType: 'table',
            dataServiceType: 'AGGREGATION',
            maxPageSize: '500',
            dataSetVariableName: 'InventoryRows',
            countVariableName: 'RowCount',
            returnControlIDs: 'F41021.MCU|F41021.LITM',
            query: {
              autoClear: true,
              autoFind: true,
              complexQuery: [
                {
                  query: {
                    matchType: 'MATCH_ALL',
                    condition: [
                      {
                        controlId: 'F41021.MCU',
                        operator: 'EQUAL',
                        value: [{ content: 'M30', specialValueId: 'LITERAL' }],
                      },
                    ],
                  },
                },
              ],
            },
            aggregation: {
              aggregations: [{ aggregation: 'SUM', column: 'F41021.PQOH' }],
            },
          },
        },
      ],
    }

    const doc = parseComponentDocument('data_request', wire, 'SREQ_F41021Agg') as DataRequestDoc
    expect(doc.targetName).toBe('F41021')
    expect(doc.actionType).toBe('aggregation')
    expect(doc.maxRecords).toBe(500)
    expect(doc.filters).toHaveLength(1)
    expect(doc.filters[0]?.column).toBe('F41021.MCU')
    expect(doc.filters[0]?.value).toBe('M30')
    expect(doc.returnFields.map((r) => r.column)).toEqual([
      'F41021.PQOH',
      'F41021.MCU',
      'F41021.LITM',
    ])
    expect(serializeComponentDocument(doc)).toEqual(wire)

    // Single-field edit patches ONLY nested dataRequest.targetName
    const edited = serializeComponentDocument({ ...doc, targetName: 'F4101' })
    expect(edited['targetName']).toBeUndefined()
    expect(edited['filters']).toBeUndefined()
    const dr = (edited['serviceRequestSteps'] as Record<string, unknown>[])[0]?.[
      'dataRequest'
    ] as Record<string, unknown>
    expect(dr['targetName']).toBe('F4101')
    expect(dr['dataSetVariableName']).toBe('InventoryRows')
  })

  it('round-trips native Rule (value1/value2 with literalValue) without injecting left/right', () => {
    const wire: Record<string, unknown> = {
      name: 'RULE_CreditCheck',
      omwObjectName: 'RULE_15JDE',
      shortDesc: 'Check credit limit',
      productCode: '42',
      matchType: 'MATCH_ALL',
      scriptLanguage: 'groovy',
      studioVersion: '9.2.26.2',
      conditions: [
        {
          operator: '>',
          type: 'Numeric',
          value1: { value: 'OrderAmount' },
          value2: { literalValue: true, type: 'Numeric', value: '10000' },
        },
      ],
    }

    const doc = parseComponentDocument('rule', wire, 'RULE_CreditCheck') as RuleDoc
    expect(doc.conditions[0]?.left).toBe('OrderAmount')
    expect(doc.conditions[0]?.right).toBe('10000')
    expect(doc.conditions[0]?.literal).toBe(true)
    expect(serializeComponentDocument(doc)).toEqual(wire)

    // Editing condition right value updates value2.value without injecting left/right
    const edited = serializeComponentDocument({
      ...doc,
      conditions: [{ ...doc.conditions[0]!, right: '25000' }],
    })
    const conds = edited['conditions'] as Record<string, unknown>[]
    expect(conds[0]?.['left']).toBeUndefined()
    expect(conds[0]?.['right']).toBeUndefined()
    const val2 = conds[0]?.['value2'] as Record<string, unknown> | undefined
    expect(val2?.['value']).toBe('25000')
    expect(val2?.['literalValue']).toBe(true)
  })

  it('round-trips Connector (ORCH & REST), CustomRequest (Groovy & BSFN), Message vs Notification, and LogicExtension (lexDefinition)', () => {
    const connOrchWire: Record<string, unknown> = {
      name: 'SREQ_ConnOrch',
      shortDesc: 'Local orch connector',
      serviceRequestSteps: [
        {
          type: 'connectorRequest',
          connectorRequest: {
            connectionKey: 'LOCAL',
            connectionType: 'ORCH',
            endpoint: '',
            endpointOMWObjectName: 'ORC_TARGET_1',
            endpointType: 'ORCH',
            fireAndForget: false,
            inputs: [{ name: 'Key', value: 'Val' }],
          },
        },
      ],
    }
    const connRestWire: Record<string, unknown> = {
      name: 'SREQ_ConnRest',
      shortDesc: 'External REST connector',
      serviceRequestSteps: [
        {
          type: 'connectorRequest',
          connectorRequest: {
            connectionKey: 'CONN_EXT',
            connectionType: 'REST',
            endpoint: '/v1/ship',
            httpMethod: 'POST',
            messageBody: '{"id":"1"}',
            headers: [{ key: 'X-Api', value: '1' }],
            outputs: [{ headerColumn: '', output: 'status', variableName: 'ShipStatus' }],
          },
        },
      ],
    }
    const customGroovyWire: Record<string, unknown> = {
      name: 'SREQ_Groovy',
      shortDesc: 'Groovy script',
      serviceRequestSteps: [
        {
          type: 'customServiceRequest',
          scriptLanguage: 'groovy',
          groovyMethod: 'return [ok: true]',
          attributesToSet: [{ name: 'in1', input: 'Var1', defaultValue: { value: '0' } }],
          outputs: [{ headerColumn: '', output: 'ok', variableName: 'OkFlag' }],
          isAsynch: false,
        },
      ],
    }
    const customBsfnWire: Record<string, unknown> = {
      name: 'SREQ_Bsfn',
      shortDesc: 'Call B4200310',
      serviceRequestSteps: [
        {
          type: 'customServiceRequest',
          objectName: 'B4200310',
          functionName: 'F4211FSBeginDoc',
          dataStructureName: 'D4200310A',
          bsfnInputs: [{ controlID: '1', defaultValue: '', input: 'Co', name: 'szCo', type: 'S' }],
          bsfnReturnControls: [{ controlID: '2', title: 'Job', type: 'N', variable: 'JobNo' }],
          isAsynch: false,
        },
      ],
    }
    const messageWire: Record<string, unknown> = {
      name: 'SREQ_Message',
      shortDesc: 'Send alert message',
      serviceRequestSteps: [
        {
          type: 'messageRequest',
          messageRequest: {
            messageDetails: {
              send_message_ext: {
                subject: 'Ship Confirmation',
                message_text: 'Order ${OrderNo} shipped.',
                msgAsRichText: false,
                shortcut: { application: 'P4210', form_name: 'W4210E', version: 'ZJDE0001' },
              },
            },
          },
        },
      ],
    }
    const notificationWire: Record<string, unknown> = {
      name: 'NTF_WatchlistAlert',
      shortDesc: 'Watchlist notification',
      messageSubject: 'Backorder Alert',
      messageBody: 'Threshold reached.',
      oncePerSubscriber: true,
      watchlistUDOName: 'WL_BACKORDER',
      scheduleUDOName: 'SCH_HOURLY',
      shortcut: { application: 'P4210', form_name: 'W4210E', version: 'ZJDE0001' },
      ddTemplate: { parameter: [] },
      attachments: { includeBinaryInEmail: false },
    }
    const lexDef = {
      isValid: true,
      specVersion: '2',
      maxControlId: 10,
      maxStructId: 2,
      maxVarId: 2,
      name: 'LEX_Sample23',
      structure: [
        { id: 1, name: 'InputAmt', dataType: 'Numeric', ioType: 'IN', dict: 'AEXP' },
        { id: 2, name: 'OutStatus', dataType: 'String', ioType: 'OUT', dict: 'EV01' },
      ],
      variables: [],
      statements: [
        {
          type: 'assign',
          lineNumber: 1,
          title: 'Init',
          parameters: { target: { dict: 'EV01' }, source: { value: '0' } },
        },
        {
          type: 'tableIO',
          lineNumber: 2,
          title: 'Fetch F0101',
          parameters: { name: 'F0101', operation: 'fetchSingle' },
        },
        {
          type: 'if',
          lineNumber: 3,
          title: 'Check Amt',
          parameters: {
            condition: { operation: '>' },
            if: { statements: [] },
            else: { statements: [] },
          },
        },
        {
          type: 'while',
          lineNumber: 4,
          title: 'Loop Rows',
          parameters: { condition: { operation: '<' }, statements: [] },
        },
        {
          type: 'bsfn',
          lineNumber: 5,
          title: 'Call BSFN',
          parameters: { templateName: 'B4200310', name: 'BeginDoc' },
        },
        {
          type: 'error',
          lineNumber: 6,
          title: 'Emit Error',
          description: 'Invalid input',
          parameters: {},
        },
      ],
      testSuite: [],
    }
    const lexWire: Record<string, unknown> = {
      name: 'LEX_Sample23',
      shortDesc: 'Six-statement LEX',
      description: 'Native lexDefinition fixture',
      studioVersion: '9.2.26.2',
      udoDependencies: [],
      lexDefinition: JSON.stringify(lexDef),
    }

    expect(
      serializeComponentDocument(parseComponentDocument('connector', connOrchWire, 'c1')),
    ).toEqual(connOrchWire)
    expect(
      serializeComponentDocument(parseComponentDocument('connector', connRestWire, 'c2')),
    ).toEqual(connRestWire)
    expect(
      serializeComponentDocument(parseComponentDocument('custom_request', customGroovyWire, 'g1')),
    ).toEqual(customGroovyWire)
    expect(
      serializeComponentDocument(parseComponentDocument('custom_request', customBsfnWire, 'b1')),
    ).toEqual(customBsfnWire)

    const msgDoc = parseComponentDocument('message', messageWire, 'm1') as NotificationDoc
    expect(msgDoc.subject).toBe('Ship Confirmation')
    expect(msgDoc.body).toBe('Order ${OrderNo} shipped.')
    expect(serializeComponentDocument(msgDoc)).toEqual(messageWire)

    const editedMsg = serializeComponentDocument({ ...msgDoc, subject: 'Updated Msg Subject' })
    expect(editedMsg['subject']).toBeUndefined()
    expect(editedMsg['messageSubject']).toBeUndefined()
    const editedSteps = editedMsg['serviceRequestSteps'] as Record<string, unknown>[]
    const editedMr = editedSteps[0]?.['messageRequest'] as Record<string, unknown> | undefined
    const editedMd = editedMr?.['messageDetails'] as Record<string, unknown> | undefined
    const editedExt = editedMd?.['send_message_ext'] as Record<string, unknown> | undefined
    expect(editedExt?.['subject']).toBe('Updated Msg Subject')

    const ntfDoc = parseComponentDocument('notification', notificationWire, 'n1') as NotificationDoc
    expect(ntfDoc.subject).toBe('Backorder Alert')
    expect(ntfDoc.oncePerSubscriber).toBe(true)
    expect(serializeComponentDocument(ntfDoc)).toEqual(notificationWire)

    const editedNtf = serializeComponentDocument({ ...ntfDoc, subject: 'Updated Ntf Subject' })
    expect(editedNtf['messageSubject']).toBe('Updated Ntf Subject')
    expect(editedNtf['subject']).toBeUndefined()

    const lexDoc = parseComponentDocument(
      'logic_extension',
      lexWire,
      'LEX_Sample23',
    ) as LogicExtensionDoc
    expect(lexDoc.parameters).toHaveLength(2)
    expect(lexDoc.statements).toHaveLength(6)
    expect(lexDoc.statementCount).toBe(6)
    expect(serializeComponentDocument(lexDoc)).toEqual(lexWire)

    // Editing LEX statements updates lexDefinition string without injecting root statements/parameters
    const editedLex = serializeComponentDocument({
      ...lexDoc,
      statements: lexDoc.statements.slice(0, 5),
    })
    expect(editedLex['statements']).toBeUndefined()
    expect(editedLex['parameters']).toBeUndefined()
    const parsedDefAfter = JSON.parse(editedLex['lexDefinition'] as string) as {
      statements: unknown[]
    }
    expect(parsedDefAfter.statements).toHaveLength(5)
  })

  it('round-trips Report, Attachment (BLOB INSERT + MO), WatchlistRequest, Schedule, CrossReference, WhiteList, and Workflow with zero delta', () => {
    const reportWire: Record<string, unknown> = {
      name: 'SREQ_RunR42565',
      shortDesc: 'Print invoice UBE',
      serviceRequestSteps: [
        {
          type: 'launchUBERequest',
          downloadImmediately: false,
          keepTempFiles: false,
          overwriteFile: false,
          launchUBERequest: {
            reportName: 'R42565',
            reportVersion: 'XJDE0001',
            fireAndForget: true,
            jdeLog: false,
            riValues: [{ id: '1', value: '1001' }],
            printOptions: { numberCopies: 1, printImmediate: false },
          },
        },
      ],
    }
    const blobAttachmentWire: Record<string, unknown> = {
      name: 'SREQ_BlobInsert51',
      omwObjectName: 'SREQ_51JDE',
      shortDesc: 'Insert invoice PDF into BLOB table',
      serviceRequestSteps: [
        {
          type: 'attachments',
          appendOnNewLine: false,
          blobTable: true,
          htmlText: false,
          richText: false,
          blobTableDetails: {
            tableName: 'F55BLOB',
            targetType: 'table',
            blobColumnAlias: 'BLOBDATA',
            crudOp: 'INSERT',
            fileName: '${InvoiceFile}',
            removeFile: false,
            statusVariable: 'InsertStatus',
            numRowsChangedVariable: 'RowsInserted',
            blobTableFields: [{ ddAlias: 'DOCO', type: 'Numeric', value: '${OrderNo}' }],
          },
        },
      ],
    }
    const moAttachmentWire: Record<string, unknown> = {
      name: 'SREQ_MoList',
      shortDesc: 'List MO attachments',
      serviceRequestSteps: [
        {
          type: 'attachments',
          moStructure: 'GT4211A',
          action: 'list',
          moKey: '1001|SO|00001',
          appendOnNewLine: false,
          htmlText: false,
          richText: false,
        },
      ],
    }
    const watchlistWire: Record<string, unknown> = {
      name: 'SREQ_Watchlist',
      shortDesc: 'Run watchlist',
      serviceRequestSteps: [
        {
          type: 'watchlistRequest',
          watchlistRequest: {
            watchlistObjectName: 'WL_OPEN_ORDERS',
            forceUpdate: true,
          },
        },
      ],
    }
    const scheduleWire: Record<string, unknown> = {
      name: 'SCH_Every15Min',
      shortDesc: 'Every 15 minutes',
      interval: 15,
      intervalType: 'Minutes',
      intervalMinutes: 15,
      cronString: '',
      productCode: '55',
    }
    const xrefWire: Record<string, unknown> = {
      name: 'XREF_ItemMap',
      shortDesc: 'External item xref',
      objectType: 'ITEM',
      outbound: false,
      thirdPartyAppId: 'WMS',
      inputKeys: ['EXT_SKU'],
      outputKeys: ['JDE_LITM'],
      productCode: '41',
    }
    const whitelistWire: Record<string, unknown> = {
      name: 'WLST_AllowedPlants',
      shortDesc: 'Allowed branches',
      objectType: 'MCU',
      inputKeys: ['BranchPlant'],
      productCode: '41',
    }
    const workflowWire: Record<string, unknown> = {
      name: 'K4311APPROVAL',
      description: 'PO Approval Workflow',
      version: '1',
      status: 'Active',
      prodCode: '43',
      primaryDS: { name: 'D4311A', metaData: [] },
      secondaryDS: { name: 'D4311B', metaData: [] },
      tasks: { START: { name: 'START', type: 'START', nextTask: [{ taskName: 'END' }] } },
      treeStructure: { condition: [], other: [] },
      user: 'JDE',
    }

    expect(serializeComponentDocument(parseComponentDocument('report', reportWire, 'r1'))).toEqual(
      reportWire,
    )

    const blobDoc = parseComponentDocument(
      'attachment_request',
      blobAttachmentWire,
      'SREQ_BlobInsert51',
    ) as AttachmentRequestDoc
    expect(blobDoc.isBlobTable).toBe(true)
    expect(blobDoc.action).toBe('INSERT')
    expect(blobDoc.blobCrudOp).toBe('INSERT')
    expect(blobDoc.blobTableName).toBe('F55BLOB')
    expect(serializeComponentDocument(blobDoc)).toEqual(blobAttachmentWire)

    const editedBlob = serializeComponentDocument({ ...blobDoc, blobCrudOp: 'UPDATE' })
    const btd = (editedBlob['serviceRequestSteps'] as Record<string, unknown>[])[0]?.[
      'blobTableDetails'
    ] as Record<string, unknown>
    expect(btd['crudOp']).toBe('UPDATE')
    expect(editedBlob['structureName']).toBeUndefined()

    expect(
      serializeComponentDocument(
        parseComponentDocument('attachment_request', moAttachmentWire, 'a2'),
      ),
    ).toEqual(moAttachmentWire)
    expect(
      serializeComponentDocument(parseComponentDocument('watchlist_request', watchlistWire, 'w1')),
    ).toEqual(watchlistWire)
    expect(
      serializeComponentDocument(parseComponentDocument('schedule', scheduleWire, 's1')),
    ).toEqual(scheduleWire)
    expect(
      serializeComponentDocument(parseComponentDocument('cross_reference', xrefWire, 'x1')),
    ).toEqual(xrefWire)
    expect(
      serializeComponentDocument(parseComponentDocument('whitelist', whitelistWire, 'wl1')),
    ).toEqual(whitelistWire)
    expect(
      serializeComponentDocument(parseComponentDocument('workflow', workflowWire, 'wf1')),
    ).toEqual(workflowWire)
  })
})

describe('Wave 1 (P0) — StudioWriteClient Project/Note Preservation, Phantom ID Rejection & Payload Guards', () => {
  function makeReadClient(
    metaData: Record<string, unknown>,
  ): StudioWriteClientOptions['readClient'] {
    return {
      async getActionSecurity(udoType) {
        return {
          udoType,
          objectTypeEnabled: true,
          createAuthority: true,
          reserveAuthority: true,
          publishAuthority: true,
        }
      },
      async getSingleUdo(udoType, omwObjectName) {
        const snapshot =
          omwObjectName === 'ORC_SAFE_COPY_99'
            ? { ...metaData, name: 'ORCH_Safe_Copy', shortDesc: 'Copy', productCode: '55' }
            : metaData
        return {
          omwObjectName,
          name: typeof snapshot['name'] === 'string' ? snapshot['name'] : omwObjectName,
          udoType,
          description: typeof snapshot['shortDesc'] === 'string' ? snapshot['shortDesc'] : '',
          productCode: typeof snapshot['productCode'] === 'string' ? snapshot['productCode'] : '',
          lifecycle: 'personal',
          metaData: snapshot,
          rawEnvelope: {},
        }
      },
    }
  }

  function saveWithReply(reply: unknown, omwObjectName = 'ORC_CHECK') {
    const metaData = { name: 'Check', orchestrationSteps: [] }
    const client = createStudioWriteClient({
      allowInsecureHttp: true,
      readClient: makeReadClient(metaData),
      session: {
        endpoint: 'http://localhost:7077',
        token: 'TOK',
        username: 'JDE',
        environment: 'JDV920',
        role: '*ALL',
      },
      fetch: async () => new Response(JSON.stringify(reply), { status: 200 }),
    })
    return client.saveUdo('ORCH', parseOrchestrationMetadata(metaData, { omwObjectName }))
  }

  it.each([
    {},
    { activeObject: {} },
    { activeObject: { omwObjectName: '   ' } },
    { message: 'Processing' },
    { success: true, jde__status: 'WARNING' },
    { omwObjectName: 'ORC_CHECK', warnings: ['partial'] },
    { activeObject: { processing: true } },
    { metaData: {} },
    { omwObjectName: 'ORC_OTHER' },
    { omwObjectName: 'ORC_CHECK', activeObject: { omwObjectName: 'ORC_OTHER' } },
    { omwObjectName: 'ORC_CHECK', success: false },
    { omwObjectName: 'ORC_CHECK', status: 'FAILED' },
    { success: true, errors: ['Invalid field'] },
    { success: true, error: 'Duplicate name' },
    { success: true, errorMessage: 'Invalid field' },
    { success: true, message: 'Save failed' },
    { activeObject: { omwObjectName: 'ORC_CHECK', success: false } },
  ])(
    'leaves the outcome unknown for an unconfirmed or contradictory save reply %j',
    async (reply) => {
      await expect(saveWithReply(reply)).rejects.toBeInstanceOf(OutcomeUnknownError)
    },
  )

  it.each([
    { activeObject: { omwObjectName: 'ORC_CHECK' } },
    { activeObject: { name: 'Check' } },
    { omwObjectName: 'ORC_CHECK' },
    { success: true, errors: [] },
    { status: 'Saved' },
    { status: 'OK' },
    { status: 'SUCCESS' },
    { metaData: { name: 'Check' } },
  ])('accepts a positive acknowledgement for an existing object %j', async (reply) => {
    await expect(saveWithReply(reply)).resolves.toMatchObject({ omwObjectName: 'ORC_CHECK' })
  })

  it('requires a returned object ID for a new object even on an affirmative save', async () => {
    await expect(saveWithReply({ success: true }, '')).rejects.toBeInstanceOf(OutcomeUnknownError)
  })

  it('preserves tokenProjectName and noteSequence across save, saveAs, publish, and notes, and rejects missing OMW copy IDs', async () => {
    const sent: { url: string; body: Record<string, unknown> }[] = []
    let returnSaveAsId: string | undefined = undefined

    const baseMeta = {
      name: 'ORCH_Safe',
      shortDesc: 'Safe',
      orchestrationSteps: [
        {
          name: 'Step 1',
          type: 'ServiceRequest',
          subType: 'DATA_REQUEST',
          omwObjectName: 'SREQ_1',
        },
      ],
    }
    const doc = parseOrchestrationMetadata(baseMeta, {
      omwObjectName: 'ORC_SAFE_1',
      lifecycle: 'personal',
    })

    const client = createStudioWriteClient({
      allowInsecureHttp: true,
      readClient: makeReadClient(baseMeta),
      session: {
        endpoint: 'http://localhost:7077',
        token: 'TOK',
        username: 'JDE',
        environment: 'JDV920',
        role: '*ALL',
      },
      fetch: async (input, init) => {
        const body =
          typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {}
        sent.push({ url: String(input), body })
        if (String(input).includes('/udo/saveas/')) {
          return new Response(
            JSON.stringify(
              returnSaveAsId !== undefined
                ? { activeObject: { omwObjectName: returnSaveAsId } }
                : { activeObject: {} },
            ),
            { status: 200 },
          )
        }
        if (
          String(input).includes('/udo/updatenote/') ||
          String(input).includes('/udo/deletenote/')
        ) {
          return Response.json({ success: true, noteId: 'n1', noteSequence: 4 })
        }
        if (String(input).includes('/udo/getnotes/')) {
          return new Response(
            JSON.stringify({
              notes: [{ noteId: 'n1', noteSequence: 4, user: 'JDE', note: 'Tracked note' }],
            }),
            { status: 200 },
          )
        }
        return new Response(JSON.stringify({ activeObject: { omwObjectName: 'ORC_SAFE_1' } }), {
          status: 200,
        })
      },
    })

    await client.saveUdo('ORCH', doc, undefined, { tokenProjectName: 'PRJ_PARITY_01' })
    expect(sent.at(-1)?.body['tokenProjectName']).toBe('PRJ_PARITY_01')

    await client.requestPublish('ORCH', doc, 'Approve', 'PRJ_PARITY_01')
    expect(sent.at(-1)?.body['tokenProjectName']).toBe('PRJ_PARITY_01')

    const notes = await client.getNotes('ORCH', 'ORC_SAFE_1')
    expect(notes[0]?.noteSequence).toBe(4)

    await client.updateNote('ORCH', 'ORC_SAFE_1', 'Edited note', {
      noteSequence: 4,
      tokenProjectName: 'PRJ_PARITY_01',
      productCode: '42',
    })
    expect(sent.at(-1)?.body['noteSequence']).toBe(4)
    expect(sent.at(-1)?.body['tokenProjectName']).toBe('PRJ_PARITY_01')
    expect(sent.at(-1)?.body['productCode']).toBe('42')

    await client.deleteNote('ORCH', 'ORC_SAFE_1', {
      noteSequence: 4,
      tokenProjectName: 'PRJ_PARITY_01',
      productCode: '42',
    })
    expect(sent.at(-1)?.body['noteSequence']).toBe(4)
    expect(sent.at(-1)?.body['tokenProjectName']).toBe('PRJ_PARITY_01')

    // Missing copy OMW ID MUST throw OutcomeUnknownError instead of fabricating _COPY
    await expect(
      client.saveAsUdo({
        sourceOmwObjectName: 'ORC_SAFE_1',
        newName: 'ORCH_Safe_Copy',
        description: 'Copy',
        productCode: '55',
        udoType: 'ORCH',
        tokenProjectName: 'PRJ_PARITY_01',
        doc,
      }),
    ).rejects.toBeInstanceOf(OutcomeUnknownError)

    // With server-returned copy ID it succeeds and carries tokenProjectName
    returnSaveAsId = 'ORC_SAFE_COPY_99'
    const copied = await client.saveAsUdo({
      sourceOmwObjectName: 'ORC_SAFE_1',
      newName: 'ORCH_Safe_Copy',
      description: 'Copy',
      productCode: '55',
      udoType: 'ORCH',
      tokenProjectName: 'PRJ_PARITY_01',
      doc,
    })
    expect(copied.omwObjectName).toBe('ORC_SAFE_COPY_99')
    expect(sent.at(-1)?.body['tokenProjectName']).toBe('PRJ_PARITY_01')
  })

  it('blocks saving ORCH payloads with non-native UI step types and non-ORCH payloads contaminated with orchestrationSteps', async () => {
    const badOrchMeta = {
      name: 'ORCH_BadStep',
      orchestrationSteps: [{ name: 'Bad Form', type: 'FormRequest', omwObjectName: 'SREQ_1' }],
    }
    const badOrchDoc = parseOrchestrationMetadata(badOrchMeta, {
      omwObjectName: 'ORC_BAD_1',
      lifecycle: 'personal',
    })

    const client = createStudioWriteClient({
      allowInsecureHttp: true,
      readClient: makeReadClient(badOrchMeta),
      session: {
        endpoint: 'http://localhost:7077',
        token: 'TOK',
        username: 'JDE',
        environment: 'JDV920',
        role: '*ALL',
      },
      fetch: async () => new Response(JSON.stringify({ activeObject: { omwObjectName: 'X' } })),
    })

    await expect(client.saveUdo('ORCH', badOrchDoc)).rejects.toThrow(
      /non-native wire discriminator/i,
    )

    // Non-ORCH family contaminated with orchestrationSteps MUST be rejected
    await expect(
      client.saveUdo('SREQ', badOrchDoc, 'FORM_REQUEST', {
        metaData: { name: 'SREQ_Bad', orchestrationSteps: [] },
      }),
    ).rejects.toThrow(/contaminated with ORCH-only field "orchestrationSteps"/i)

    // Clean non-ORCH family payload with family codec metadata succeeds
    const cleanSreqMeta = {
      name: 'SREQ_Clean',
      shortDesc: 'Clean form',
      serviceRequestSteps: [{ type: 'formRequest', appOID: 'P01012_W01012B_ZJDE0001' }],
    }
    const cleanSreqClient = createStudioWriteClient({
      allowInsecureHttp: true,
      readClient: makeReadClient(cleanSreqMeta),
      session: {
        endpoint: 'http://localhost:7077',
        token: 'TOK',
        username: 'JDE',
        environment: 'JDV920',
        role: '*ALL',
      },
      fetch: async () =>
        new Response(JSON.stringify({ activeObject: { omwObjectName: 'SREQ_CLEAN_1' } })),
    })
    const sreqWrapper = parseOrchestrationMetadata(cleanSreqMeta, {
      omwObjectName: 'SREQ_CLEAN_1',
      lifecycle: 'personal',
    })
    const saved = await cleanSreqClient.saveUdo('SREQ', sreqWrapper, 'FORM_REQUEST', {
      metaData: cleanSreqMeta,
    })
    expect(saved.omwObjectName).toBe('SREQ_CLEAN_1')
  })
})
