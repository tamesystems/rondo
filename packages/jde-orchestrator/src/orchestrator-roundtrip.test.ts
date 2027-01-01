import * as fc from 'fast-check'
import { describe, expect, it } from 'vite-plus/test'

import {
  applyWirePatch,
  buildSampleContractPayload,
  compareUdoSnapshotPair,
  computeSourceFingerprint,
  countLogicExtensionStatements,
  diffOrchestrationDocuments,
  diffOrchestrationToPatches,
  diffWireTrees,
  walkOrchestrationSteps,
  findComponentDescriptor,
  formatLifecycleLabel,
  lintOrchestrationDocument,
  matchComponentByUdo,
  normalizeLifecycleState,
  parseComponentDocument,
  parseOrchestrationMetadata,
  serializeComponentDocument,
  serializeOrchestrationMetadata,
  STUDIO_COMPONENTS,
  validateAndSimulateContract,
  type ComponentCodecDocument,
  type StudioComponentId,
} from './index.ts'

const safeTokenArb = fc.stringMatching(/^[A-Za-z][A-Za-z0-9_-]{0,15}$/)

const vendorExtensionArb = fc.record({
  oracleTools92Flag: fc.boolean(),
  vendorRevision: fc.integer({ min: 1, max: 9999 }),
  undocumentedNested: fc.record({
    zone: safeTokenArb,
    tags: fc.array(safeTokenArb, { maxLength: 3 }),
  }),
})

const FAMILY_PAYLOAD_BUILDERS: Readonly<Record<StudioComponentId, () => Record<string, unknown>>> =
  {
    orchestration: () => ({
      productCode: '41',
      category: 'Inventory',
      version: 'v3',
      stateful: true,
      inputTypes: [
        {
          name: 'BranchPlant',
          type: 'String',
          required: true,
          defaultValue: 'M30',
          jdeDD: 'MCU',
        },
        { name: 'Quantity', type: 'Numeric', required: true, jdeDD: 'TRQT' },
      ],
      outputs: [{ name: 'DocumentNumber', source: 'P4113.DOC', type: 'String', jdeOutTag: 7 }],
      orchestrationSteps: [
        {
          id: 'step_rule_1',
          name: 'Check Qty',
          type: 'Rule',
          udoName: 'RULE_CheckQty',
          transformations: [{ input: 'Quantity', output: 'RuleQty', jdeMapFlag: true }],
          trueActions: [
            {
              id: 'step_form_1',
              name: 'Submit P4113',
              type: 'FormRequest',
              udoName: 'SREQ_P4113',
              errorHandler: 'NTF_Fail',
              transformations: [{ input: 'MCU', mapFrom: 'BranchPlant', customHint: 'trim' }],
              vendorStepMeta: { priority: 1 },
            },
          ],
          falseActions: [
            {
              id: 'step_ntf_1',
              name: 'Alert Short',
              type: 'Notification',
              udoName: 'NTF_Short',
              continueOnError: true,
              transformations: [],
            },
          ],
        },
      ],
    }),
    form_request: () => ({
      application: 'P4113',
      formName: 'W4113A',
      version: 'ZJDE0001',
      formMode: '2',
      bypassER: true,
      returnControlIDs: '1[10]|14',
      formActions: [
        { controlID: '14', command: 'SetControlValue', value: 'M30', oracleActionTag: 'hdr' },
        { controlID: '12', command: 'DoAction', oracleActionTag: 'ok' },
      ],
    }),
    data_request: () => ({
      targetName: 'F41021',
      targetType: 'table',
      actionType: 'select',
      maxRecords: 250,
      filters: [{ column: 'MCU', operator: 'EQUAL', value: 'M30', filterSeq: 1 }],
      returnFields: [{ column: 'PQOH', alias: 'OnHand', aggregate: 'SUM', ddAlias: 'PQOH' }],
    }),
    rule: () => ({
      matchType: 'matchAny',
      customGroovy: true,
      scriptBody: 'return inputMap.qty > 0',
      conditions: [{ left: 'qty', operator: '>=', right: '1', literal: true, ruleMeta: 'c1' }],
    }),
    logic_extension: () => ({
      parameters: [{ name: 'ItemNum', dataType: 'String', ioType: 'in', ddAlias: 'LITM' }],
      statements: [
        {
          id: 's1',
          kind: 'assignment',
          target: 'Total',
          expression: '1 + 2',
          label: 'Init',
          lexAttr: 'a1',
        },
        {
          id: 's2',
          kind: 'if_else',
          condition: 'Total > 0',
          thenStatements: [
            {
              id: 's2_t1',
              kind: 'table_io',
              operation: 'fetchSingle',
              table: 'F4101',
              where: [{ column: 'LITM', variable: 'ItemNum' }],
              mappings: [{ column: 'DSC1', variable: 'Desc' }],
            },
          ],
          elseStatements: [
            { id: 's2_e1', kind: 'diagnostics', level: 'warning', message: 'Zero total' },
          ],
        },
        {
          id: 's3',
          kind: 'while_loop',
          condition: 'Counter < 2',
          bodyStatements: [
            { id: 's3_b1', kind: 'array_op', arrayName: 'Rows', action: 'append', value: 'x' },
          ],
        },
        {
          id: 's4',
          kind: 'business_function',
          bfnName: 'B4200310',
          functionName: 'F4211FSBeginDoc',
          mappings: [{ column: 'szItem', variable: 'ItemNum' }],
        },
      ],
    }),
    connector: () => ({
      connectorType: 'rest',
      connectionName: 'CONN_WarehouseApi',
      httpMethod: 'POST',
      endpointPath: '/v1/dispatch',
      bodyTemplate: '{"item":"${Item}"}',
    }),
    custom_request: () => ({
      scriptType: 'groovy',
      scriptBody: 'return [status: "OK"]',
      className: 'CustomHandler',
    }),
    report: () => ({
      reportName: 'R42565',
      reportVersion: 'XJDE0001',
      fireAndForget: true,
      overrideJobQueue: true,
      jobQueue: 'QBATCH',
    }),
    message: () => ({
      subject: 'Order Alert',
      body: 'Order ${OrderNo} requires review.',
      actionable: true,
      shortcut: { appId: 'P4210', formId: 'W4210E', version: 'ZJDE0001', extraShortcutKey: 42 },
    }),
    notification: () => ({
      subject: 'Order Alert',
      body: 'Order ${OrderNo} requires review.',
      actionable: true,
      shortcut: { appId: 'P4210', formId: 'W4210E', version: 'ZJDE0001', extraShortcutKey: 42 },
    }),
    schedule: () => ({
      cronString: '0 0/15 * * * ?',
      intervalMinutes: 15,
      orchestrationName: 'ORCH_SyncInventory',
    }),
    connection: () => ({
      connectionType: 'REST',
      endpoint: 'https://integration.example.internal/api',
      environment: 'JDV920',
      softCodingKey: 'SC_EXT_API',
    }),
    cross_reference: () => ({
      crossReferenceType: 'STATIC',
      objectType: 'ITEM',
      mappings: [{ inputKey: 'EXT-100', outputValue: '210', xrefExtra: 'active' }],
    }),
    whitelist: () => ({
      entries: ['DEVICE-A', 'DEVICE-B'],
    }),
    watchlist_request: () => ({
      watchlistId: 'WL_OPEN_ORDERS',
      application: 'P4210',
      formName: 'W4210E',
      version: 'ZJDE0001',
    }),
    attachment_request: () => ({
      structureName: 'GT4211A',
      action: 'list',
      mediaObjectKey: '1001|SO|00001|1.000',
    }),
    workflow: () => ({
      processName: 'K4311APPROVAL',
      version: '1',
      action: 'start',
    }),
    widget: () => ({
      widgetType: 'metric',
      orchestrationName: 'ORCH_OpenCount',
      refreshIntervalSeconds: 60,
    }),
    jet_development: () => ({
      application: 'P55001',
      formName: 'W55001A',
      version: 'ZJDE0001',
      entryPoint: 'index.html',
    }),
  }

function buildSampleMetaForFamily(
  componentId: StudioComponentId,
  name: string,
  description: string,
  vendorExt: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  return {
    name,
    description,
    vendorExtensionBlock: vendorExt,
    customOracleOpaqueCode: `EXT_${name}`,
    ...FAMILY_PAYLOAD_BUILDERS[componentId](),
  }
}

function stripTransientCodecMeta(doc: ComponentCodecDocument): Record<string, unknown> {
  const { rawSnapshot: _raw, sourceFingerprint: _fp, ...rest } = doc
  if (doc.kind === 'orchestration') {
    const { rawSnapshot: _docRaw, sourceFingerprint: _docFp, ...inner } = doc.document
    return { ...rest, document: inner }
  }
  return rest
}

describe('19-family component codecs lossless round-trip property tests', () => {
  it('registers exactly 19 distinct JD Edwards Orchestrator Studio component families', () => {
    expect(STUDIO_COMPONENTS).toHaveLength(19)
    expect(new Set(STUDIO_COMPONENTS.map((c) => c.id)).size).toBe(19)
  })

  it.each(STUDIO_COMPONENTS.map((c) => [c.id, c.udoType, c.udoSubtype] as const))(
    'preserves domain fields and arbitrary vendor extensions losslessly for %s (%s/%s)',
    async (componentId) => {
      await fc.assert(
        fc.property(safeTokenArb, safeTokenArb, vendorExtensionArb, (name, desc, vendorExt) => {
          const original = buildSampleMetaForFamily(componentId, name, desc, vendorExt)
          const parsed1 = parseComponentDocument(componentId, original, `FALLBACK_${name}`)
          expect(parsed1.kind).toBe(componentId)

          const serialized1 = serializeComponentDocument(parsed1)
          expect(JSON.stringify(serialized1)).toBe(JSON.stringify(original))
          // Unknown vendor fields MUST survive serialization verbatim.
          expect(serialized1['vendorExtensionBlock']).toEqual(vendorExt)
          expect(serialized1['customOracleOpaqueCode']).toBe(`EXT_${name}`)

          const parsed2 = parseComponentDocument(componentId, serialized1, `FALLBACK_${name}`)
          const serialized2 = serializeComponentDocument(parsed2)

          // Parse -> serialize -> parse domain equivalence & serialize idempotence.
          expect(stripTransientCodecMeta(parsed2)).toEqual(stripTransientCodecMeta(parsed1))
          expect(serialized2).toEqual(serialized1)
        }),
        { numRuns: 20 },
      )
    },
  )

  it('counts nested Logic Extension statements recursively', () => {
    const meta = buildSampleMetaForFamily('logic_extension', 'LEX_Calc', 'Calc', {
      oracleTools92Flag: true,
      vendorRevision: 1,
      undocumentedNested: { zone: 'A', tags: [] },
    })
    const doc = parseComponentDocument('logic_extension', meta, 'LEX_Calc')
    expect(doc.kind).toBe('logic_extension')
    if (doc.kind === 'logic_extension') {
      expect(doc.statementCount).toBe(7)
      expect(countLogicExtensionStatements(doc.statements)).toBe(7)
    }
  })
})

describe('Orchestration Graph IR, diff, lint, and dry-run contract simulation', () => {
  it('computes key-order-independent deterministic sourceFingerprint', () => {
    const fp1 = computeSourceFingerprint({ b: 2, a: { y: true, x: [1, 2] } })
    const fp2 = computeSourceFingerprint({ a: { x: [1, 2], y: true }, b: 2 })
    expect(fp1).toBe(fp2)
    expect(fp1).toMatch(/^[0-9a-f]{8}$/)
  })

  it('preserves native JDE { input, output } transformations and alternate top-level array keys', () => {
    const raw = {
      name: 'ORCH_AltKeys',
      description: 'Uses inputs / outputMappings / steps',
      inputs: [{ name: 'Item', type: 'String', required: true }],
      outputMappings: [{ name: 'Result', returnControlID: '14' }],
      steps: [
        {
          id: 's1',
          name: 'Lookup',
          type: 'DataRequest',
          transformations: [{ input: 'Item', output: 'F4101.LITM', vendorFlag: 'Y' }],
        },
      ],
      undocumentedRootField: { keep: 123 },
    }
    const doc = parseOrchestrationMetadata(raw, { omwObjectName: 'ORCH_ALT_1' })
    expect(doc.steps[0]?.transformations[0]).toMatchObject({
      target: 'F4101.LITM',
      source: 'Item',
    })
    const serialized = serializeOrchestrationMetadata(doc)
    expect(serialized).toStrictEqual(raw)
    expect(serialized['inputs']).toBeDefined()
    expect(serialized['inputTypes']).toBeUndefined()
    expect(serialized['outputMappings']).toBeDefined()
    expect(serialized['steps']).toBeDefined()
    expect(serialized['undocumentedRootField']).toEqual({ keep: 123 })
    const serializedSteps = serialized['steps'] as Record<string, unknown>[]
    const transforms = serializedSteps[0]?.['transformations'] as
      | Record<string, unknown>[]
      | undefined
    const tr = transforms?.[0]
    expect(tr).toEqual({ input: 'Item', output: 'F4101.LITM', vendorFlag: 'Y' })
  })

  it('computes structural diffs across metadata, inputs, and steps', () => {
    const before = parseOrchestrationMetadata(
      {
        name: 'ORCH_V1',
        description: 'v1',
        inputTypes: [
          { name: 'Item', type: 'String' },
          { name: 'Legacy', type: 'String' },
        ],
        orchestrationSteps: [
          { id: 's1', name: 'Lookup', type: 'DataRequest' },
          { id: 's2', name: 'Post', type: 'FormRequest' },
        ],
      },
      { omwObjectName: 'ORCH_1' },
    )
    const after = parseOrchestrationMetadata(
      {
        name: 'ORCH_V2',
        description: 'v2',
        inputTypes: [
          { name: 'Item', type: 'Numeric' },
          { name: 'Warehouse', type: 'String' },
        ],
        orchestrationSteps: [
          { id: 's2', name: 'Post Updated', type: 'FormRequest' },
          { id: 's1', name: 'Lookup', type: 'DataRequest' },
          { id: 's3', name: 'Notify', type: 'Notification' },
        ],
      },
      { omwObjectName: 'ORCH_1' },
    )
    const diff = diffOrchestrationDocuments(before, after)
    expect(diff.some((d) => d.path === 'meta.name' && d.kind === 'changed')).toBe(true)
    expect(diff.some((d) => d.path === 'inputs.Legacy' && d.kind === 'removed')).toBe(true)
    expect(diff.some((d) => d.path === 'inputs.Warehouse' && d.kind === 'added')).toBe(true)
    expect(diff.some((d) => d.path === 'inputs.Item.type' && d.kind === 'changed')).toBe(true)
    expect(diff.some((d) => d.path === 'steps.s2' && d.kind === 'reordered')).toBe(true)
    expect(diff.some((d) => d.path === 'steps.s2.name' && d.kind === 'changed')).toBe(true)
    expect(diff.some((d) => d.path === 'steps.s3' && d.kind === 'added')).toBe(true)
  })

  it('detects static preflight lint issues including self-recursion and unshared dependencies', () => {
    const doc = parseOrchestrationMetadata(
      {
        name: 'ORCH_Risky',
        inputTypes: [
          { name: 'Item', type: 'String' },
          { name: 'Item', type: 'String' },
        ],
        orchestrationSteps: [
          { id: 'dup', name: 'Empty Rule', type: 'Rule', trueActions: [], falseActions: [] },
          {
            id: 'dup',
            name: 'Self Call',
            type: 'Orchestration',
            udoName: 'ORCH_RISKY_1',
            continueOnError: true,
            iterateOver: 'MissingArray',
          },
          { id: 'c1', name: 'Groovy Step', type: 'ServiceRequest', subType: 'CUSTOM' },
        ],
      },
      { omwObjectName: 'ORCH_RISKY_1' },
    )
    const issues = lintOrchestrationDocument(doc, [
      {
        direction: 'uses',
        omwObjectName: 'SREQ_DRAFT',
        name: 'Draft Form',
        udoType: 'SREQ',
        lifecycle: 'draft',
      },
    ])
    const codes = new Set(issues.map((i) => i.code))
    expect(codes).toEqual(
      new Set([
        'DUPLICATE_INPUT',
        'DUPLICATE_STEP_ID',
        'EMPTY_RULE_BRANCHES',
        'CIRCULAR_ORCHESTRATION',
        'CONTINUE_ON_ERROR_STEP',
        'UNKNOWN_ITERATION_SOURCE',
        'CUSTOM_SCRIPT_REVIEW',
        'UNBOUND_STEP',
        'UNSHARED_DEPENDENCY',
      ]),
    )
  })

  it('validates contracts and simulates Rule branches locally', () => {
    const meta = buildSampleMetaForFamily('orchestration', 'ORCH_Transfer', 'Transfer', {
      oracleTools92Flag: false,
      vendorRevision: 1,
      undocumentedNested: { zone: 'Z1', tags: [] },
    })
    const doc = parseOrchestrationMetadata(meta, { omwObjectName: 'ORCH_TR_1' })
    const sample = buildSampleContractPayload(doc)
    expect(sample['BranchPlant']).toBe('M30')

    const byStepId = (step: { readonly id: string }): string => step.id
    const trueRun = validateAndSimulateContract(
      doc,
      { BranchPlant: 'M30', Quantity: 5 },
      {},
      byStepId,
    )
    expect(trueRun.valid).toBe(true)
    expect(trueRun.trace.map((step) => step.resolvedInputs)).toEqual([
      { RuleQty: 5 },
      { MCU: 'M30' },
    ])
    expect(trueRun.trace.map((s) => s.stepId)).toEqual(['step_rule_1', 'step_form_1'])

    const falseRun = validateAndSimulateContract(
      doc,
      { BranchPlant: 'M30', Quantity: 'bad-num', ExtraKey: 'x' },
      { step_rule_1: false },
      byStepId,
    )
    expect(falseRun.valid).toBe(false)
    expect(falseRun.issues.some((i) => i.field === 'Quantity' && i.severity === 'error')).toBe(true)
    expect(falseRun.issues.some((i) => i.field === 'ExtraKey' && i.severity === 'warning')).toBe(
      true,
    )
    expect(falseRun.trace.map((s) => s.stepId)).toEqual(['step_rule_1', 'step_ntf_1'])
  })

  it('matches UDO descriptors and normalizes numeric/text lifecycle states', () => {
    expect(findComponentDescriptor('logic_extension').udoType).toBe('LEX')
    expect(matchComponentByUdo('SREQ', 'FORM_REQUEST')?.id).toBe('form_request')
    expect(matchComponentByUdo('WLST', 'FORM_REQUEST')?.id).toBe('jet_development')
    expect(normalizeLifecycleState(4)).toBe('shared')
    expect(normalizeLifecycleState('0')).toBe('personal')
    expect(normalizeLifecycleState('Pending Approval')).toBe('pendingApproval')
    expect(formatLifecycleLabel('pendingApproval')).toBe('Pending Approval')
  })
})

describe('native orchestration integrity', () => {
  const parse = (raw: Record<string, unknown>) =>
    parseOrchestrationMetadata(raw, { omwObjectName: 'ORC_Test' })

  it.each([{ stepId: '007' }, {}])('transfers a native branch row with identity %o', (identity) => {
    const child = {
      ...identity,
      type: 'VendorPause',
      retryCount: null,
      transformations: [{ mapFrom: 'A', input: 'B' }],
    }
    const rule = { stepId: 1, type: 'Rule', trueActions: [child], falseActions: [] }
    const doc = parse({ steps: [rule] })
    const moved = {
      ...doc,
      steps: doc.steps.map((s) => ({ ...s, trueActions: [], falseActions: s.trueActions })),
    }
    expect(serializeOrchestrationMetadata(moved)).toStrictEqual({
      steps: [{ ...rule, trueActions: [], falseActions: [child] }],
    })
    expect(diffOrchestrationToPatches(moved)).toEqual([
      {
        op: 'transfer',
        fromPath: ['steps', 0, 'trueActions'],
        fromIndex: 0,
        path: ['steps', 0, 'falseActions'],
        index: 0,
      },
    ])
  })

  it('keeps duplicate IDs attached to their own raw rows across branches', () => {
    const first = { stepId: '5', type: 'VendorA', retryCount: null }
    const second = { stepId: 5, type: 'VendorB', continueOnError: null }
    const rule = { type: 'Rule', trueActions: [first], falseActions: [second] }
    const doc = parse({ steps: [rule] })
    const steps = doc.steps.map((s) => ({
      ...s,
      trueActions: s.falseActions,
      falseActions: s.trueActions,
    }))
    expect(serializeOrchestrationMetadata({ ...doc, steps })).toStrictEqual({
      steps: [{ ...rule, trueActions: [second], falseActions: [first] }],
    })
  })

  it('moves a detached copy of a fallback step without storing its display key', () => {
    const child = { type: 'VendorPause', retryCount: null }
    const rule = { type: 'Rule', trueActions: [child] }
    const doc = structuredClone(parse({ steps: [rule] }))
    const steps = doc.steps.map((s) => ({ ...s, trueActions: [], falseActions: s.trueActions }))
    expect(serializeOrchestrationMetadata({ ...doc, steps })).toStrictEqual({
      steps: [{ ...rule, trueActions: [], falseActions: [child] }],
    })
  })

  it('edits a moved row using its original aliases and display name', () => {
    const child = {
      type: 'VendorPause',
      retryCount: null,
      transformations: [{ mapFrom: 'A', input: 'B' }],
    }
    const rule = { stepId: 1, type: 'Rule', trueActions: [null, child] }
    const doc = parse({ steps: [rule] })
    const moved = {
      ...doc,
      steps: doc.steps.map((s) => ({
        ...s,
        trueActions: [],
        falseActions: s.trueActions.map((t) => ({
          ...t,
          transformations: t.transformations.map((m) => ({ ...m, source: 'C' })),
        })),
      })),
    }
    expect(serializeOrchestrationMetadata(moved)).toStrictEqual({
      steps: [
        {
          ...rule,
          trueActions: [null],
          falseActions: [{ ...child, transformations: [{ mapFrom: 'C', input: 'B' }] }],
        },
      ],
    })
  })

  it.each([
    { steps: [null, { type: 'FormRequest' }], path: 'steps[1]' },
    { steps: [{ type: ' Pause ' }], path: 'steps[0]' },
    { steps: [{ type: 'Pause', subType: 1 }], path: 'steps[0]' },
    {
      steps: [{ type: 'Rule', trueActions: [null, { type: 'Pause', subType: ' ' }] }],
      path: 'steps[0].trueActions[1]',
    },
  ])('lints the exact outgoing discriminator in $steps', ({ steps, path }) => {
    expect(lintOrchestrationDocument(parse({ steps }))).toContainEqual(
      expect.objectContaining({ code: 'INVALID_WIRE_STEP_TYPE', path }),
    )
  })

  it('orders distinct Unicode keys consistently for fingerprints', () => {
    expect(computeSourceFingerprint({ é: 1, 'e\u0301': 2 })).toBe(
      computeSourceFingerprint({ 'e\u0301': 2, é: 1 }),
    )
  })

  it('keeps nested projected edits separate from the snapshot', () => {
    const raw = { steps: [{ type: 'Pause', vendor: { n: 1 } }] }
    const doc = parse(raw)
    const vendor = doc.steps[0]!.extra.vendor as { n: number }
    vendor.n = 2
    expect(doc.rawSnapshot).toEqual(raw)
    expect(diffOrchestrationToPatches(doc)).toEqual([
      { op: 'set', path: ['steps', 0, 'vendor'], value: { n: 2 } },
    ])
  })

  it('distinguishes numeric zero defaults from absent defaults', () => {
    const raw = {
      inputs: [
        { name: 'N', type: 'Numeric', defaultValue: 0 },
        { name: 'M', type: 'Numeric' },
      ],
      steps: [{ type: 'Pause', transformations: [{ input: 'N', output: 'X', defaultValue: 0 }] }],
    }
    const doc = parse(raw)
    expect(doc.inputs.map((i) => i.defaultValue)).toEqual(['0', undefined])
    expect(buildSampleContractPayload(doc)).toEqual({ N: '0', M: 1 })
    expect(doc.steps[0]?.transformations[0]?.defaultValue).toBe('0')
    expect(serializeOrchestrationMetadata(doc)).toStrictEqual(raw)
  })

  it('recognizes only complete data type spellings', () => {
    const raw = {
      inputs: ['Enum', 'Profile', 'Date - MM/dd/yyyy', 'Numeric', 'File', 'Update'].map((type) => ({
        name: type,
        type,
      })),
    }
    const doc = parse(raw)
    expect(doc.inputs.map((i) => i.type)).toEqual([
      'Unknown',
      'Unknown',
      'Date',
      'Numeric',
      'File',
      'Unknown',
    ])
    expect(diffOrchestrationToPatches(doc)).toEqual([])
  })

  it('bounds cyclic graphs during parsing, hashing, walking and serialization', () => {
    const raw: Record<string, unknown> = {}
    raw.self = raw
    const doc = parse({ steps: [{ type: 'Rule' }] })
    const step = doc.steps[0]!
    Object.assign(step, { trueActions: [step] })
    expect.soft(() => parse(raw)).toThrow(/cycl/i)
    expect.soft(() => computeSourceFingerprint(raw)).toThrow(/cycl/i)
    expect.soft(() => walkOrchestrationSteps(doc.steps, () => undefined)).toThrow(/cycl/i)
    expect.soft(() => serializeOrchestrationMetadata(doc)).toThrow(/cycl/i)
  })
})

it('clears stale output source aliases through the graph serializer and patches', () => {
  const raw = { outputs: [{ name: 'out', source: 'current', returnControlID: 'old' }] }
  const doc = parseOrchestrationMetadata(raw, { omwObjectName: 'O' })
  const edited = { ...doc, outputs: doc.outputs.map((row) => ({ ...row, source: undefined })) }
  const wire = serializeOrchestrationMetadata(edited)
  expect(
    parseOrchestrationMetadata(wire, { omwObjectName: 'O' }).outputs[0]?.source,
  ).toBeUndefined()
  expect(wire).toEqual({ outputs: [{ name: 'out' }] })
  expect(
    diffOrchestrationToPatches(edited).reduce(applyWirePatch, raw as Record<string, unknown>),
  ).toEqual(wire)
})

describe('field-path semantic diffs', () => {
  type Raw = Record<string, unknown>
  const parse = (raw: Raw) => parseOrchestrationMetadata(raw, { omwObjectName: 'ORC_Test' })
  const diff = (a: Raw, b: Raw) => diffOrchestrationDocuments(parse(a), parse(b))
  const brief = (a: Raw, b: Raw) => diff(a, b).map((d) => [d.kind, d.path, d.before, d.after])
  const names = (a: Raw, b: Raw) => diff(a, b).map((d) => `${d.kind} ${d.path}`)
  const labels = (a: Raw, b: Raw) => {
    const record = (metaData: Raw) => ({
      omwObjectName: 'ORC_Test',
      name: 'ORC_Test',
      udoType: 'ORCH',
      lifecycle: 'shared' as const,
      metaData,
    })
    // The promotion source is the incoming document, so it is the `after` side.
    const { entry } = compareUdoSnapshotPair(record(b), record(a), 'JPY920')
    return entry.fieldDiffs.map((d) => d.summary)
  }
  const reversed = (value: unknown): unknown => {
    if (Array.isArray(value)) {
      return value.map(reversed)
    }
    return value !== null && typeof value === 'object'
      ? Object.fromEntries(
          Object.entries(value)
            .reverse()
            .map(([key, item]) => [key, reversed(item)]),
        )
      : value
  }

  const code = { id: 'RC', name: 'ResultCode', type: 'String' }
  const studio92: Raw = {
    name: 'JDE_ORCH_Fidelity',
    omwObjectName: 'ORC_00000003JDE',
    shortDesc: 'Short text',
    description: 'Long text',
    productCode: '42',
    version: 'v3',
    studioVersion: '9.2.26.2',
    inputFormat: 'Generic',
    stateful: false,
    requireStepId: true,
    inputTypes: [
      { name: 'LookupKey', type: 'String' },
      { name: 'OrderNo', type: 'Numeric', required: true, defaultValue: 0, jdeDD: 'DOCO' },
      { name: 'Flag', type: 'Boolean', required: 'false', defaultValue: '' },
      { name: 'Site', type: 'String', required: 'true', format: ' keep ' },
      { name: 'Odd', type: 'CustomJdeType', required: null, defaultValue: null },
      {
        name: 'Lines',
        type: 'Array',
        required: false,
        array: [
          { name: 'Item', type: 'String', required: 'true' },
          { name: 'Qty', type: 'Numeric', defaultValue: 1.5 },
        ],
      },
    ],
    variableTypes: [{ name: 'Status', type: 'String', defaultValue: 'NEW' }],
    inputsToOutputMappings: [{ id: 'LookupKey', name: 'EchoKey', type: 'String' }],
    variablesToOutputMappings: [{ id: 'Status', name: 'FinalStatus' }],
    systemValuesToOutputMappings: [{ id: 'User ID', name: 'RanBy' }],
    outputs: [{ name: 'Doc', returnControlID: '14', type: 'Numeric', vendorTag: 7 }],
    orchestrationSteps: [
      {
        stepId: 1,
        name: 'Check',
        omwObjectName: 'RULE_0001JDE',
        type: 'Rule',
        iterateOver: '',
        retryCount: null,
        outputMappings: { ruleOutputMapping: { ...code } },
        transformations: [
          { input: 'OrderNo', output: 'Order', defaultValue: 0 },
          { mapFrom: 'LookupKey', input: 'Key' },
          { value: 'Site', input: 'Branch', vendorFlag: 'Y' },
        ],
        trueActions: [
          {
            stepId: 2,
            name: 'Fetch',
            type: 'ServiceRequest',
            subType: 'FORM_REQUEST',
            vendorStep: { nested: [1, { deep: true }] },
            outputMappings: {
              ruleOutputMapping: {},
              formOutputMappings: [
                {
                  formIndex: 0,
                  outputMappings: [{ id: '14', name: 'Hold' }],
                  gridOutputMappings: [
                    {
                      name: 'Rows',
                      rowsOnly: false,
                      outputMappings: [{ id: 'F4211.DOCO', name: 'Order', type: 'Numeric' }],
                    },
                  ],
                },
              ],
            },
          },
        ],
        falseActions: [],
      },
    ],
    vendorRoot: { keep: ['a', null, 3] },
  }

  it.each<[string, Raw]>([
    ['native 9.2.26.2 definition with step IDs required', studio92],
    [
      'steps without IDs and the secondary array spellings',
      {
        inputs: [{ name: 'A', type: 'String', required: 'false' }],
        outputMappings: [{ alias: 'Out', source: 'Read.X' }],
        steps: [
          { name: 'Read', type: 'DataRequest' },
          { type: 'Rule', falseActions: [{ type: 'Pause' }, { type: 'VendorPause' }] },
        ],
      },
    ],
    [
      'steps still waiting for the IDs their definition requires',
      {
        requireStepId: true,
        orchestrationSteps: [{ stepId: 3, type: 'Rule', trueActions: [{ type: 'Pause' }] }],
      },
    ],
    [
      'an empty primary step list beside a populated sibling',
      { orchestrationSteps: [], steps: [{ id: 's1', name: 'Read', type: 'DataRequest' }] },
    ],
    [
      'every array spelled both ways',
      {
        inputTypes: [],
        inputs: [{ name: 'A', required: 'true' }],
        outputs: [],
        outputMappings: [{ name: 'B' }],
        orchestrationSteps: [{ id: 's1', type: 'Pause' }],
        steps: [{ id: 's2', type: 'Pause' }],
      },
    ],
    [
      'an array of mappings and literal branch-like keys on a step',
      { steps: [{ id: 'p', type: 'Rule', true: 1, false: 0, wire: 'w', outputMappings: [code] }] },
    ],
  ])('round-trips %s without edits', (_label, raw) => {
    const doc = parseOrchestrationMetadata(raw, {
      omwObjectName: 'ORC_Test',
      name: 'Catalog name',
      description: 'Catalog text',
      productCode: '55',
      category: 'Catalog',
      lifecycle: 'shared',
    })
    const wire = serializeOrchestrationMetadata(doc)
    expect(diffWireTrees(raw, wire)).toEqual([])
    expect(JSON.stringify(wire)).toBe(JSON.stringify(raw))
    expect(diffOrchestrationDocuments(doc, parse(wire))).toEqual([])
    expect(diffOrchestrationDocuments(doc, { ...doc, lifecycle: 'draft' })).toEqual([])
  })

  it('names the exact field for every single-field edit', () => {
    const step = ['orchestrationSteps', 0]
    const child = [...step, 'trueActions', 0]
    const form = [...child, 'outputMappings', 'formOutputMappings', 0]
    const fields: readonly (readonly [string, readonly (string | number)[]])[] = [
      ['inputs.LookupKey.defaultValue', ['inputTypes', 0, 'defaultValue']],
      ['inputs.OrderNo.type', ['inputTypes', 1, 'type']],
      ['inputs.OrderNo.jdeDD', ['inputTypes', 1, 'jdeDD']],
      ['inputs.Site.format', ['inputTypes', 3, 'format']],
      ['inputs.Lines.array[1].defaultValue', ['inputTypes', 5, 'array', 1, 'defaultValue']],
      ['outputs.Doc.returnControlID', ['outputs', 0, 'returnControlID']],
      ['inputsToOutputMappings.EchoKey.type', ['inputsToOutputMappings', 0, 'type']],
      ['variablesToOutputMappings.FinalStatus.id', ['variablesToOutputMappings', 0, 'id']],
      ['systemValuesToOutputMappings.RanBy.id', ['systemValuesToOutputMappings', 0, 'id']],
      ['steps.1.name', [...step, 'name']],
      ['steps.1.transformations[0].input', [...step, 'transformations', 0, 'input']],
      ['steps.1.transformations[1].mapFrom', [...step, 'transformations', 1, 'mapFrom']],
      ['steps.1.transformations[2].value', [...step, 'transformations', 2, 'value']],
      [
        'steps.1.outputMappings.ruleOutputMapping.ResultCode.type',
        [...step, 'outputMappings', 'ruleOutputMapping', 'type'],
      ],
      ['steps.1.true.2.description', [...child, 'description']],
      ['steps.1.true.2.vendorStep.nested[1].deep', [...child, 'vendorStep', 'nested', 1, 'deep']],
      ['steps.1.true.2.outputMappings.formOutputMappings[0].formIndex', [...form, 'formIndex']],
      [
        'steps.1.true.2.outputMappings.formOutputMappings[0].outputMappings.Hold.id',
        [...form, 'outputMappings', 0, 'id'],
      ],
      [
        'steps.1.true.2.outputMappings.formOutputMappings[0].gridOutputMappings[0].rowsOnly',
        [...form, 'gridOutputMappings', 0, 'rowsOnly'],
      ],
      [
        'steps.1.true.2.outputMappings.formOutputMappings[0].gridOutputMappings[0].outputMappings.Order.type',
        [...form, 'gridOutputMappings', 0, 'outputMappings', 0, 'type'],
      ],
      ['steps.1.wire.true', [...step, 'true']],
      ['steps.1.wire.false', [...step, 'false']],
    ]
    void fc.assert(
      fc.property(
        fc.constantFrom(...fields),
        fc.uniqueArray(fc.string(), { minLength: 2, maxLength: 2 }),
        ([path, wirePath], [before, after]) => {
          const edit = (value: unknown) =>
            applyWirePatch(studio92, { op: 'set', path: wirePath, value })
          expect(diff(edit(before), edit(after))).toEqual([
            { kind: 'changed', path, summary: `Changed ${path}`, before, after },
          ])
        },
      ),
      { numRuns: 300 },
    )
  })

  it.each<[string, Raw, string]>([
    ['omitted', {}, 'false'],
    ['false', { required: false }, 'false'],
    ['"false"', { required: 'false' }, 'false'],
  ])('reports %s becoming required', (_label, field, value) => {
    const a = { inputTypes: [{ name: 'LookupKey', type: 'String', ...field }] }
    const b = { inputTypes: [{ name: 'LookupKey', type: 'String', required: true }] }
    expect(brief(a, b)).toEqual([['changed', 'inputs.LookupKey.required', value, 'true']])
    expect(brief(b, a)).toEqual([['changed', 'inputs.LookupKey.required', 'true', value]])
    expect(labels(a, b)).toEqual(['Input "LookupKey" changed'])
  })

  it('reads string requiredness and keeps a change of spelling visible', () => {
    const input = (required?: unknown) => ({
      inputs: [{ name: 'A', ...(required === undefined ? {} : { required }) }],
    })
    expect(
      [true, 'true', false, 'false', 'maybe', null].map((v) => parse(input(v)).inputs[0]?.required),
    ).toEqual([true, true, false, false, undefined, undefined])
    expect(brief(input('true'), input(true))).toEqual([
      ['changed', 'inputs.A.required', '"true"', 'true'],
    ])
    expect(brief(input(), input(false))).toEqual([
      ['changed', 'inputs.A.required', undefined, 'false'],
    ])
    const doc = parse(input('false'))
    const edited = { ...doc, inputs: doc.inputs.map((i) => ({ ...i, required: true })) }
    expect(diffOrchestrationToPatches(edited)).toEqual([
      { op: 'set', path: ['inputs', 0, 'required'], value: true },
    ])
    expect(diffOrchestrationDocuments(doc, edited)).toMatchObject([
      { kind: 'changed', path: 'inputs.A.required', before: 'false', after: 'true' },
    ])
  })

  it('keeps long and differently typed values distinct', () => {
    const prefix = 'x'.repeat(100)
    const input = (defaultValue: unknown) => ({ inputs: [{ name: 'A', defaultValue }] })
    const long: [string, string] = [prefix + 'dev', prefix + 'prod']
    expect(brief(input(long[0]), input(long[1]))).toEqual([
      ['changed', 'inputs.A.defaultValue', ...long],
    ])
    expect(brief(input('5'), input(5))).toEqual([['changed', 'inputs.A.defaultValue', '"5"', '5']])
    expect(brief({ shortDesc: long[0] }, { shortDesc: long[1] })).toEqual([
      ['changed', 'meta.description', ...long],
    ])
  })

  it('reports a long description shared with the UDO record once', () => {
    const record = (text: string) => ({
      omwObjectName: 'ORC_Test',
      name: 'ORC_Test',
      udoType: 'ORCH',
      lifecycle: 'shared' as const,
      description: text.repeat(60),
      metaData: { shortDesc: text.repeat(60) },
    })
    const { entry } = compareUdoSnapshotPair(record('new'), record('old'), 'JPY920')
    expect(entry.fieldDiffs.map((d) => d.path)).toEqual(['envelope.description'])
  })

  const step = (outputMappings: unknown) => ({
    steps: [{ id: 's1', name: 'Post', type: 'FormRequest', outputMappings }],
  })
  const forms = (rows: unknown) => step({ formOutputMappings: [{ outputMappings: rows }] })
  const grids = (rows: unknown) =>
    step({ formOutputMappings: [{ gridOutputMappings: [{ outputMappings: rows }] }] })
  const inForm = 'steps.s1.outputMappings.formOutputMappings[0].'
  it.each<[string, (rows: unknown) => Raw]>([
    ['outputs', (rows) => ({ outputs: rows })],
    ['outputs', (rows) => ({ outputMappings: rows })],
    ['inputsToOutputMappings', (rows) => ({ inputsToOutputMappings: rows })],
    ['variablesToOutputMappings', (rows) => ({ variablesToOutputMappings: rows })],
    ['systemValuesToOutputMappings', (rows) => ({ systemValuesToOutputMappings: rows })],
    [inForm + 'outputMappings', forms],
    [inForm + 'gridOutputMappings[0].outputMappings', grids],
    ['steps.s1.outputMappings.outputMappings', (rows) => step({ outputMappings: rows })],
    ['steps.s1.outputMappings', step],
  ])('names an output added to or removed from %s', (path, build) => {
    const other = { id: 'K', name: 'Kept' }
    for (const [a, b] of [
      [build([]), build([code])],
      [build([other]), build([other, code])],
    ] as const) {
      expect(names(a, b)).toEqual([`added ${path}.ResultCode`])
      expect(names(b, a)).toEqual([`removed ${path}.ResultCode`])
      const owner = path.startsWith('steps') ? 'Step "Post" output mapping' : 'Output "ResultCode"'
      expect(labels(a, b)).toEqual([`${owner} added`])
    }
  })

  it('names outputs of a form mapping added as a whole', () => {
    const form = { formIndex: 0, outputMappings: [code] }
    expect(names(step(undefined), step({ formOutputMappings: [form] }))).toEqual([
      `changed ${inForm}formIndex`,
      `added ${inForm}outputMappings.ResultCode`,
    ])
    expect(names(step({ formOutputMappings: [{}] }), step({ formOutputMappings: [] }))).toEqual([
      'removed steps.s1.outputMappings.formOutputMappings[0]',
    ])
  })

  it('treats an empty rule output as no rows, without hiding opaque records', () => {
    const rule = (ruleOutputMapping?: unknown) =>
      step(ruleOutputMapping === undefined ? {} : { ruleOutputMapping })
    const path = 'steps.s1.outputMappings.ruleOutputMapping'
    const named = { id: 'RC', name: 'ResultCode' }
    expect(diff(rule(named), rule({}))).toEqual([
      {
        kind: 'removed',
        path: path + '.ResultCode',
        summary: `Removed ${path}.ResultCode`,
        before: '{"id":"RC","name":"ResultCode"}',
        after: undefined,
      },
    ])
    expect(names(rule({}), rule(named))).toEqual([`added ${path}.ResultCode`])
    expect(names(rule(), rule(named))).toEqual([`added ${path}.ResultCode`])
    expect(names(rule({ ...named, name: 'Old' }), rule(named))).toEqual([
      `removed ${path}.Old`,
      `added ${path}.ResultCode`,
    ])
    expect(brief(rule({ opaque: 1 }), rule({}))).toEqual([
      ['changed', 'steps.s1.outputMappings.wire.ruleOutputMapping.opaque', '1', undefined],
    ])
    expect(brief(rule(), rule({}))).toEqual([
      ['changed', 'steps.s1.outputMappings.wire.ruleOutputMapping', undefined, '{}'],
    ])
    expect(diff(rule({}), rule({}))).toEqual([])
  })

  it('keeps literal true, false and wire fields apart from branch paths', () => {
    const rule = (value: string, name: string) => ({
      steps: [
        {
          id: 'p',
          type: 'Rule',
          true: { c: { name: value } },
          false: { d: { name: value } },
          wire: { true: { c: { name: value } } },
          trueActions: [{ id: 'c', name }],
          falseActions: [{ id: 'd', name }],
        },
      ],
    })
    const paths = names(rule('old', 'Before'), rule('new', 'After'))
    expect(paths).toEqual([
      'changed steps.p.wire.false.d.name',
      'changed steps.p.wire.true.c.name',
      'changed steps.p.wire.wire.true.c.name',
      'changed steps.p.false.d.name',
      'changed steps.p.true.c.name',
    ])
    expect(new Set(paths).size).toBe(paths.length)
  })

  it('reports edits to both step arrays and never drops the unselected one', () => {
    const dual = (name: string) => ({ orchestrationSteps: [], steps: [{ id: 's1', name }] })
    expect(parse(dual('A')).steps).toEqual([])
    expect(names(dual('A'), dual('B'))).toEqual(['changed wire.steps[0].name'])
    const both = (name: string) => ({ orchestrationSteps: [{ id: 'a', name }], steps: [{ name }] })
    expect(names(both('A'), both('B'))).toEqual([
      'changed steps.a.name',
      'changed wire.steps[0].name',
    ])
    expect(names({ steps: [{ id: 'a' }] }, { ...both('A'), steps: [{ id: 'a' }] })).toEqual([
      'added wire.orchestrationSteps',
    ])
  })

  it('reports added, removed and reshaped transformations', () => {
    const maps = (transformations?: unknown) => ({
      steps: [{ id: 's1', name: 'Post', ...(transformations ? { transformations } : {}) }],
    })
    const row = { input: 'A', output: 'B' }
    const added = [
      ['added', 'steps.s1.transformations[0]', undefined, '{"input":"A","output":"B"}'],
    ]
    expect(brief(maps(), maps([row]))).toEqual(added)
    expect(brief(maps([]), maps([row]))).toEqual(added)
    expect(names(maps([row]), maps([null]))).toEqual(['changed steps.s1.transformations[0]'])
    expect(names(maps(), maps([]))).toEqual(['changed steps.s1.transformations'])
    expect(labels(maps(), maps([row]))).toEqual(['Step "Post" input mapping added'])
    expect(labels(maps([row]), maps([{ ...row, input: 'C' }]))).toEqual([
      'Step "Post" input mapping changed',
    ])
  })

  it('orders entries the same for equivalent key orders', () => {
    const edited = JSON.parse(
      JSON.stringify(studio92)
        .replaceAll('"Numeric"', '"String"')
        .replaceAll('"name":"Fetch"', '"name":"Get","zed":1,"alpha":2')
        .replace('"vendorRoot"', '"aNew":1,"vendorRoot"')
        .replace('"Long text"', '"Other"'),
    ) as Raw
    const entries = diff(studio92, edited)
    expect(entries.length).toBeGreaterThan(8)
    expect(diff(reversed(studio92) as Raw, edited)).toEqual(entries)
    expect(diff(studio92, reversed(edited) as Raw)).toEqual(entries)
    expect(new Set(entries.map((d) => `${d.kind}:${d.path}`)).size).toBe(entries.length)
  })

  it('labels a step by its name whatever its ID looks like', () => {
    const steps = (description: string) => ({
      steps: ['transformations', 'outputMappings', 'a', 'a.b', 'true'].map((id) => ({
        id,
        name: `Step ${id}`,
        description,
        'x.y': description,
      })),
    })
    expect(new Set(labels(steps('old'), steps('new')))).toEqual(
      new Set([
        'Step "Step transformations" changed',
        'Step "Step outputMappings" changed',
        'Step "Step a" changed',
        'Step "Step a.b" changed',
        'Step "Step true" changed',
      ]),
    )
  })

  it('names removed and added branch children, with or without IDs', () => {
    const rule = (...trueActions: Raw[]) => ({
      steps: [{ id: 'p', name: 'Parent', type: 'Rule', trueActions }],
    })
    const child = { id: 'c', name: 'Child' }
    expect(labels(rule(child), rule())).toEqual(['Step "Child" removed'])
    expect(labels(rule(), rule(child))).toEqual(['Step "Child" added'])
    expect(labels(rule(child, { id: 'c.d', name: 'Dotted' }), rule(child))).toEqual([
      'Step "Dotted" removed',
    ])
    expect(labels(rule(child, { name: 'Second' }), rule(child))).toEqual(['Step "Second" removed'])
    expect(labels(rule({ name: 'First' }, { name: 'Second' }), rule(child, { id: 'd' }))).toEqual([
      'Step "First" removed',
      'Step "Second" removed',
      'Step "Child" added',
      'Step "Step 2" added',
    ])
  })

  it('labels inputs and outputs whose names contain dots', () => {
    const doc = (type: string, ...names: string[]) => ({
      inputs: names.map((name) => ({ name, type })),
      outputs: names.map((name) => ({ name, type })),
    })
    expect(labels(doc('String'), doc('String', 'Host.v1'))).toEqual([
      'Input "Host.v1" added',
      'Output "Host.v1" added',
    ])
    expect(labels(doc('String', 'Host.v1'), doc('Numeric', 'Host.v1'))).toEqual([
      'Input "Host.v1" changed',
      'Output "Host.v1" changed',
    ])
    const lines = (type: string) => ({ inputs: [{ name: 'Lines', array: [{ type }] }] })
    expect(labels(lines('String'), lines('Date'))).toEqual(['Input "Lines" changed'])
  })

  it('routes mixed-case vendor branch/wire keys under .wire and quotes punctuated identities without collisions', () => {
    const mixed = (val: string) => ({
      steps: [
        {
          id: 'p',
          type: 'Rule',
          True: { c: { name: val } },
          TRUE: { c: { name: val } },
          False: { d: { name: val } },
          WIRE: { x: val },
          trueActions: [{ id: 'c', name: 'Real child' }],
        },
      ],
    })
    expect(names(mixed('old'), mixed('new'))).toEqual([
      'changed steps.p.wire.False.d.name',
      'changed steps.p.wire.TRUE.c.name',
      'changed steps.p.wire.True.c.name',
      'changed steps.p.wire.WIRE.x',
    ])

    const collideInputs = (nestedType: string, siblingType: string) => ({
      inputTypes: [
        { name: 'Lines', type: 'Array', array: [{ name: 'Item', type: nestedType }] },
        { name: 'Lines.array[0]', type: siblingType },
      ],
    })
    const inputDiffs = diff(collideInputs('String', 'String'), collideInputs('Numeric', 'Date'))
    expect(inputDiffs.map((d) => `${d.kind}:${d.path}`)).toEqual([
      'changed:inputs.Lines.array[0].type',
      'changed:inputs["Lines.array[0]"].type',
    ])
    expect(labels(collideInputs('String', 'String'), collideInputs('Numeric', 'Date'))).toEqual([
      'Input "Lines" changed',
      'Input "Lines.array[0]" changed',
    ])

    const collideSteps = (branchName: string, literalName: string) => ({
      steps: [
        { id: 'p', name: 'Parent', type: 'Rule', trueActions: [{ id: 'c', name: branchName }] },
        { id: 'p.true.c', name: literalName },
      ],
    })
    expect(names(collideSteps('BranchOld', 'LitOld'), collideSteps('BranchNew', 'LitNew'))).toEqual(
      ['changed steps.p.true.c.name', 'changed steps["p.true.c"].name'],
    )

    expect(labels({ inputs: [] }, { inputs: [{ name: 'Host.required', type: 'String' }] })).toEqual(
      ['Input "Host.required" added'],
    )
    expect(
      labels(
        { inputs: [{ name: 'Host', vendorTag: 'a' }] },
        { inputs: [{ name: 'Host', vendorTag: 'b' }] },
      ),
    ).toEqual(['Input "Host" changed'])
  })

  it('falls back to wire path when ruleOutputMapping changes to an array or opaque shape', () => {
    const before = step({ ruleOutputMapping: { id: 'RC', name: 'ResultCode' } })
    const after = step({ ruleOutputMapping: [{ id: 'XX', name: 'ResultCode' }] })
    expect(names(before, after)).toEqual(['changed steps.s1.outputMappings.wire.ruleOutputMapping'])

    const opaque = (id: string) => step({ ruleOutputMapping: { ResultCode: { id } } })
    expect(names(opaque('RC'), opaque('XX'))).toEqual([
      'changed steps.s1.outputMappings.wire.ruleOutputMapping.ResultCode.id',
    ])

    const aliasOnly = step({ ruleOutputMapping: { alias: 'ResultCode', id: 'RC' } })
    const aliasDroppedId = step({ ruleOutputMapping: { alias: 'ResultCode' } })
    expect(names(aliasOnly, aliasDroppedId)).toEqual([
      'changed steps.s1.outputMappings.wire.ruleOutputMapping.id',
    ])

    const vendorCase = (val: string) => ({
      inputs: [{ name: 'Host', Required: val, DefaultValue: val }],
      outputs: [{ name: 'ResultCode', Source: val }],
      steps: [
        {
          id: 'p',
          Transformations: [{ input: val }],
          transformations: [{ Input: val }],
          outputMappings: { ruleOutputMapping: { name: 'ResultCode', ID: val } },
        },
      ],
    })
    expect(names(vendorCase('a'), vendorCase('b'))).toEqual([
      'changed inputs.Host.wire.DefaultValue',
      'changed inputs.Host.wire.Required',
      'changed outputs.ResultCode.wire.Source',
      'changed steps.p.wire.Transformations[0].input',
      'changed steps.p.outputMappings.ruleOutputMapping.ResultCode.wire.ID',
      'changed steps.p.transformations[0].wire.Input',
    ])

    const wireNamedRow = (id?: string) =>
      step([{ name: 'wire', ruleOutputMapping: id ? { id } : {} }])
    expect(names(wireNamedRow('RC'), wireNamedRow())).toEqual([
      'changed steps.s1.outputMappings["wire"].ruleOutputMapping.id',
    ])

    const nestedInputVendor = (val: string) => ({
      inputs: [
        { name: 'Lines', array: [{ name: 'Item', DefaultValue: val, Type: val, Array: val }] },
      ],
    })
    expect(names(nestedInputVendor('a'), nestedInputVendor('b'))).toEqual([
      'changed inputs.Lines.array[0].wire.Array',
      'changed inputs.Lines.array[0].wire.DefaultValue',
      'changed inputs.Lines.array[0].wire.Type',
    ])

    expect(
      names(step([{ name: 'ResultCode', id: 'RC' }]), step([{ name: 'ResultCode', id: 'XX' }])),
    ).toEqual(['changed steps.s1.outputMappings.ResultCode.id'])
    expect(names(step({ ResultCode: { id: 'RC' } }), step({ ResultCode: { id: 'XX' } }))).toEqual([
      'changed steps.s1.outputMappings.wire.ResultCode.id',
    ])
  })

  it('compares full header values before deduplicating envelope vs metadata changes', () => {
    const makeRec = (desc: string, metaDesc: string, name = 'ORC_Test', metaName = 'ORC_Test') => ({
      omwObjectName: 'ORC_Test',
      name,
      udoType: 'ORCH',
      lifecycle: 'shared' as const,
      description: desc,
      metaData: { name: metaName, shortDesc: metaDesc },
    })
    const sameLong = 'x'.repeat(110)
    expect(
      compareUdoSnapshotPair(
        makeRec(sameLong + 'B', sameLong + 'B'),
        makeRec(sameLong + 'A', sameLong + 'A'),
        'JPY920',
      ).entry.fieldDiffs.map((d) => d.path),
    ).toEqual(['envelope.description'])

    const oldLong = 'old'.repeat(50)
    const newLong = 'new'.repeat(50)
    expect(
      compareUdoSnapshotPair(
        makeRec(newLong, newLong + 'EXTRA'),
        makeRec(oldLong, oldLong),
        'JPY920',
      ).entry.fieldDiffs.map((d) => d.path),
    ).toEqual(['envelope.description', 'meta.description'])

    const nullMetaRec = {
      omwObjectName: 'ORC_Test',
      name: 'ORC_Test',
      udoType: 'ORCH',
      lifecycle: 'shared' as const,
      description: 'null',
      metaData: { name: 'ORC_Test', shortDesc: null },
    }
    expect(
      compareUdoSnapshotPair(nullMetaRec, makeRec('old', 'old'), 'JPY920').entry.fieldDiffs.map(
        (d) => d.path,
      ),
    ).toEqual(['envelope.description', 'meta.description'])
  })

  it('keeps generated branch child IDs with trailing underscores distinct from explicit siblings and resolves removals against before', () => {
    const rule = (secondDesc: string) => ({
      steps: [
        {
          id: 'p',
          name: 'Parent',
          type: 'Rule',
          trueActions: [
            { id: 'p_T_2', name: 'Explicit Sibling' },
            { name: 'Second Unidentified', detail: secondDesc },
          ],
        },
      ],
    })
    expect(labels(rule('a'), rule('b'))).toEqual(['Step "Second Unidentified" changed'])

    const beforeRemoval = {
      steps: [
        {
          id: 'p',
          name: 'Parent',
          type: 'Rule',
          trueActions: [
            { id: 'p_T_2', name: 'Explicit Sibling' },
            { name: 'First Anon' },
            { name: 'Second Anon' },
          ],
        },
      ],
    }
    const afterRemoval = {
      steps: [
        {
          id: 'p',
          name: 'Parent',
          type: 'Rule',
          trueActions: [{ name: 'First Anon' }, { name: 'Second Anon' }],
        },
      ],
    }
    expect(labels(beforeRemoval, afterRemoval)).toContain('Step "Explicit Sibling" removed')
  })
})
