import * as fc from 'fast-check'
import { describe, expect, it } from 'vite-plus/test'

import {
  applyWirePatch,
  buildSampleContractPayload,
  computeSourceFingerprint,
  countLogicExtensionStatements,
  diffOrchestrationDocuments,
  diffOrchestrationToPatches,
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
    expect(diff.some((d) => d.path === 'inputs.Item' && d.kind === 'changed')).toBe(true)
    expect(diff.some((d) => d.path === 'steps.s2' && d.kind === 'reordered')).toBe(true)
    expect(diff.some((d) => d.path === 'steps.s2' && d.kind === 'changed')).toBe(true)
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
