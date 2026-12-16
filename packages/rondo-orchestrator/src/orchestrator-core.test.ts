import { describe, expect, it } from 'vite-plus/test'

import { AisSessionExpiredError } from '@tamesystems/rondo-host'
import type { StackSpec } from '@tamesystems/rondo-stacks/core'

import {
  analyzeDependencyGraph,
  analyzeOrchestrationGraph,
  buildJasLaunchUrl,
  buildSampleContractPayload,
  compileOrchestrationToXStateConfig,
  createOfflineStudioClient,
  createStepBaseline,
  foldStepIdentity,
  createStudioReadClient,
  diffOrchestrationDocuments,
  diffOrchestrationGraphs,
  isAllowedStudioReadPath,
  isValidNativeWireStepType,
  lintOrchestrationDocument,
  parseOpenApiCatalog3,
  parseOrchestrationMetadata,
  parseStudioTreeList,
  serializeComponentDocument,
  stepNodeKeyMap,
  serializeOrchestrationMetadata,
  STUDIO_COMPONENTS,
  synthesizeOrchestrationBlueprint,
  traceOrchestrationImpact,
  validateAndSimulateContract,
} from './core.ts'

describe('@tamesystems/rondo-orchestrator/core', () => {
  it('registers all 19 EnterpriseOne Studio component mappings and allowlists read-only routes', () => {
    expect(STUDIO_COMPONENTS).toHaveLength(19)
    expect(isAllowedStudioReadPath('/jderest/studio/getStudioVersion')).toBe(true)
    expect(isAllowedStudioReadPath('/jderest/studio/udo/getTreeList/ORCH')).toBe(true)
    expect(isAllowedStudioReadPath('/jderest/studio/udo/getSingle/ORCH/ORCH_1')).toBe(true)
    expect(isAllowedStudioReadPath('/jderest/discover')).toBe(true)
    expect(isAllowedStudioReadPath('/jderest/v3/open-api-catalog3')).toBe(true)
    // Mutating and traversal routes must be refused
    expect(isAllowedStudioReadPath('/jderest/studio/udo/save/ORCH')).toBe(false)
    expect(isAllowedStudioReadPath('/jderest/studio/udo/delete/ORCH/ORCH_1')).toBe(false)
    expect(isAllowedStudioReadPath('/jderest/studio/udo/reserve/ORCH/ORCH_1')).toBe(false)
    expect(isAllowedStudioReadPath('/jderest/studio/udo/getSingle/ORCH/../save')).toBe(false)
  })

  it('sends Studio auth headers, parses responses, and handles HTTP 444 expiry', async () => {
    const seenHeaders: Record<string, string>[] = []
    const seenBodies: Record<string, string | undefined> = {}
    let expiredFired = false
    const client = createStudioReadClient({
      allowInsecureHttp: true,
      session: {
        endpoint: 'http://localhost:7077',
        token: 'STUDIO_TOK_123',
        username: 'JDE',
        environment: 'JDV920',
        role: '*ALL',
      },
      onSessionExpired: () => {
        expiredFired = true
      },
      fetch: async (input, init) => {
        const url = input
        seenHeaders.push((init?.headers ?? {}) as Record<string, string>)
        seenBodies[url] = typeof init?.body === 'string' ? init.body : undefined
        if (url.endsWith('/getStudioVersion')) {
          return new Response(
            JSON.stringify({ version: '9.2.26.2', defaultThreads: '10', maxThreads: '40' }),
            { status: 200 },
          )
        }
        if (url.includes('/getTreeList/ORCH')) {
          return new Response(
            JSON.stringify([
              {
                attr: { group: 'Shared' },
                children: [
                  {
                    attr: {
                      omwObjectName: 'ORCH_999',
                      name: 'ORCH_Test',
                      description: 'Demo',
                      prodCode: '41',
                      group: 'Shared',
                    },
                  },
                ],
              },
            ]),
            { status: 200 },
          )
        }
        if (url.includes('/getSingle/ORCH/ORCH_EXPIRED')) {
          return new Response(JSON.stringify({ message: 'Invalid token' }), { status: 444 })
        }
        return new Response(JSON.stringify({ genericInput: 'https://jas.example.com/jde' }), {
          status: 200,
        })
      },
    })

    const ver = await client.getStudioVersion()
    expect(ver.version).toBe('9.2.26.2')
    expect(seenHeaders[0]?.['Accept-Encoding']).toBe('identity')
    expect(seenHeaders[0]?.['jde-AIS-Auth']).toBe('STUDIO_TOK_123')
    expect(seenHeaders[0]?.['jde-AIS-Auth-Device']).toBe('JDE__Studio')
    expect(seenHeaders[0]?.['jde-User-Name']).toBe('JDE')

    const tree = await client.listComponentTree('orchestration')
    expect(tree).toHaveLength(1)
    expect(tree[0]?.omwObjectName).toBe('ORCH_999')
    expect(tree[0]?.lifecycle).toBe('shared')

    const monitorUrl = await client.getJasMonitorUrl('monitor')
    expect(monitorUrl).toBe('https://jas.example.com/jde/ShortcutLauncher?OID=P980060X_W980060XB')
    expect(buildJasLaunchUrl('https://jas.example.com/jde', 'stateful')).toContain(
      'P980080_W980080A',
    )

    await expect(client.getSingleUdo('ORCH', 'ORCH_EXPIRED')).rejects.toBeInstanceOf(
      AisSessionExpiredError,
    )
    expect(seenBodies['http://localhost:7077/jderest/studio/udo/getSingle/ORCH/ORCH_EXPIRED']).toBe(
      '{}',
    )
    expect(expiredFired).toBe(true)
  })

  it('preserves undocumented Oracle metadata fields across lossless round-trip serialization', () => {
    const rawMeta: Record<string, unknown> = {
      name: 'ORCH_RoundTrip',
      description: 'Original',
      productCode: '41',
      undocumentedOracleFlag: { keepMe: 42 },
      statefulVersion: '3',
      inputTypes: [{ name: 'ItemNumber', type: 'String', required: true, oracleHint: 'LITM' }],
      outputs: [{ name: 'DocNum', source: 'P4113.DOC', customAliasFlag: true }],
      orchestrationSteps: [
        {
          id: 'rule_1',
          name: 'Check Qty',
          type: 'Rule',
          vendorPosition: { x: 120, y: 80 },
          trueActions: [{ id: 's_ok', name: 'Post Transfer', type: 'FormRequest', extraKey: 'ok' }],
          falseActions: [{ id: 's_no', name: 'Send Alert', type: 'Notification' }],
        },
      ],
    }

    const doc = parseOrchestrationMetadata(rawMeta, {
      omwObjectName: 'ORCH_RT_01',
      lifecycle: 'shared',
    })
    const edited = { ...doc, description: 'Updated locally' }
    const serialized = serializeOrchestrationMetadata(edited)

    expect(serialized['description']).toBe('Updated locally')
    expect(serialized['undocumentedOracleFlag']).toEqual({ keepMe: 42 })
    expect(serialized['statefulVersion']).toBe('3')
    const serializedSteps = serialized['orchestrationSteps'] as Record<string, unknown>[]
    expect(serializedSteps[0]?.['vendorPosition']).toEqual({ x: 120, y: 80 })
    const trueActions = serializedSteps[0]?.['trueActions'] as Record<string, unknown>[]
    expect(trueActions[0]?.['extraKey']).toBe('ok')

    const diffs = diffOrchestrationDocuments(doc, edited)
    expect(diffs).toHaveLength(1)
    expect(diffs[0]?.path).toBe('meta.description')
  })

  it('analyzes orchestrations via @statelyai/graph + XState v6 and exports Mermaid & XState JSON', async () => {
    const client = createOfflineStudioClient()
    const single = await client.getSingleUdo('ORCH', 'ORCH_260101001')
    const doc = parseOrchestrationMetadata(single.metaData, {
      omwObjectName: single.omwObjectName,
      name: single.name,
      description: single.description,
      lifecycle: single.lifecycle,
    })

    const analysis = analyzeOrchestrationGraph(doc)
    expect(analysis.isAcyclic).toBe(true)
    expect(analysis.cycleCount).toBe(0)
    expect(analysis.unreachableStepIds).toEqual([])
    expect(analysis.graphSimplePathCount).toBeGreaterThanOrEqual(2)
    expect(analysis.executionScenarios.length).toBeGreaterThanOrEqual(2)
    expect(analysis.mermaidFlowchart).toContain('flowchart')
    expect(analysis.mermaidState).toContain('stateDiagram')

    const xcfg = compileOrchestrationToXStateConfig(doc)
    expect(xcfg.states['complete']).toEqual({ type: 'final' })
    expect(xcfg.states['failed']).toEqual({ type: 'final' })

    const modified = {
      ...doc,
      steps: [
        ...doc.steps,
        {
          id: 'step_extra',
          name: 'Extra Step',
          type: 'Connector' as const,
          transformations: [],
          trueActions: [],
          falseActions: [],
          extra: {},
        },
      ],
    }
    const gDiff = diffOrchestrationGraphs(doc, modified)
    expect(gDiff.addedNodeIds).toContain('step_step_extra')

    const depAnalysis = analyzeDependencyGraph('ORCH_A', 'Orch A', [
      { direction: 'uses', omwObjectName: 'ORCH_B', name: 'Orch B', udoType: 'ORCH' },
      { direction: 'usedBy', omwObjectName: 'ORCH_B', name: 'Orch B', udoType: 'ORCH' },
    ])
    expect(depAnalysis.isAcyclic).toBe(false)
    expect(depAnalysis.cycles.length).toBeGreaterThan(0)
  })

  it('lints structural issues, traces Stack impact & contract drift, and runs local dry-run traces', async () => {
    const client = createOfflineStudioClient()
    const single = await client.getSingleUdo('ORCH', 'ORCH_260101001')
    const doc = parseOrchestrationMetadata(single.metaData, {
      omwObjectName: single.omwObjectName,
      name: single.name,
      lifecycle: single.lifecycle,
    })

    const badDoc = {
      ...doc,
      steps: [
        ...doc.steps,
        {
          id: 'step_self',
          name: 'Self Call',
          type: 'Orchestration' as const,
          udoName: doc.omwObjectName,
          transformations: [],
          trueActions: [],
          falseActions: [],
          extra: {},
        },
      ],
    }
    const lintIssues = lintOrchestrationDocument(badDoc, [
      {
        direction: 'uses',
        omwObjectName: 'SREQ_DRAFT',
        name: 'Draft Req',
        udoType: 'SREQ',
        lifecycle: 'draft',
      },
    ])
    expect(lintIssues.some((i) => i.code === 'CIRCULAR_ORCHESTRATION')).toBe(true)
    expect(lintIssues.some((i) => i.code === 'UNSHARED_DEPENDENCY')).toBe(true)

    const sampleStack: StackSpec = {
      version: 1,
      meta: { id: 'transfer-handheld', title: 'Handheld Transfer', targets: ['e1', 'android'] },
      initialState: {},
      initialCard: 'home',
      orchestrations: {
        postTransfer: {
          name: 'ORCH_InventoryTransfer',
          label: 'Post Inventory Transfer',
          mode: 'mutation',
          inputFormat: 'inputs',
        },
      },
      cards: [
        {
          id: 'home',
          title: 'Home',
          onEnter: [
            {
              type: 'callOrchestration',
              binding: 'postTransfer',
              inputs: { BranchPlant: '   M30', UnknownInput: 'X' },
            },
          ],
          blocks: [],
        },
      ],
    }
    const usages = traceOrchestrationImpact(doc, [sampleStack])
    expect(usages).toHaveLength(1)
    expect(usages[0]?.stackId).toBe('transfer-handheld')
    expect(usages[0]?.driftWarnings.some((w) => w.includes('UnknownInput'))).toBe(true)
    expect(usages[0]?.driftWarnings.some((w) => w.includes('ItemNumber'))).toBe(true)

    const samplePayload = buildSampleContractPayload(doc)
    const stepIndex = foldStepIdentity(
      createStepBaseline({ namespace: 'core-test', snapshot: doc.rawSnapshot }),
      [],
    ).index
    const keyMap = stepNodeKeyMap(doc, stepIndex)
    const ruleKey = [...keyMap].find(([step]) => step.id === 'step_rule_lot_ok')?.[1] as string
    const dryTrue = validateAndSimulateContract(doc, samplePayload, { [ruleKey]: true }, (step) =>
      keyMap.get(step),
    )
    expect(dryTrue.valid).toBe(true)
    expect(dryTrue.trace.some((t) => t.stepId === 'step_p4113_transfer')).toBe(true)

    const dryFalse = validateAndSimulateContract(doc, samplePayload, { [ruleKey]: false }, (step) =>
      keyMap.get(step),
    )
    expect(dryFalse.trace.some((t) => t.stepId === 'step_notify_hold')).toBe(true)

    // Tree and OpenAPI helper edge parsing
    expect(parseStudioTreeList([], 'orchestration')).toEqual([])
    const ops = parseOpenApiCatalog3({
      paths: {
        '/jderest/orchestrator/ORCH_Demo': {
          post: {
            summary: 'Demo',
            requestBody: {
              content: {
                'application/json': { schema: { properties: { Item: { type: 'string' } } } },
              },
            },
          },
        },
      },
    })
    expect(ops[0]?.requestProperties).toEqual(['Item'])
  })

  it('parses live Tools 9.2.26.2 fs_DATABROWSE_* envelopes for tables, forms, and versions', async () => {
    const client = createStudioReadClient({
      allowInsecureHttp: true,
      session: {
        endpoint: 'http://localhost:7077',
        token: 'STUDIO_TOK_DB',
        username: 'JDE',
        environment: 'JDV920',
        role: '*ALL',
      },
      fetch: async (input) => {
        const url = input
        if (url.includes('/getTableOrView/F41021')) {
          return new Response(
            JSON.stringify({
              fs_DATABROWSE_F41021: {
                data: {
                  gridData: {
                    columnInfo: {
                      F41021_ITM: {
                        dataType: 9,
                        tableName: 'F41021',
                        ddAlias: 'ITM',
                        title: 'Short Item No',
                      },
                      F41021_MCU: {
                        dataType: 2,
                        tableName: 'F41021',
                        ddAlias: 'MCU',
                        title: 'Business Unit',
                      },
                    },
                  },
                },
              },
            }),
            { status: 200 },
          )
        }
        if (url.includes('/getFormList/P4210')) {
          return new Response(
            JSON.stringify({
              fs_DATABROWSE_F9865: {
                data: {
                  gridData: {
                    rowset: [{ F9865_FMNM: 'W4210A', F9865_MD: 'Sales Order Detail Revisions' }],
                  },
                },
              },
            }),
            { status: 200 },
          )
        }
        return new Response(
          JSON.stringify({
            fs_DATABROWSE_F983051: {
              data: {
                gridData: {
                  rowset: [{ F983051_VERS: 'ZJDE0001', F983051_JD: 'Sales Order Entry' }],
                },
              },
            },
          }),
          { status: 200 },
        )
      },
    })

    const cols = await client.getTableOrViewSchema('F41021')
    expect(cols).toEqual([
      { alias: 'ITM', title: 'Short Item No', dataType: 'Numeric', table: 'F41021' },
      { alias: 'MCU', title: 'Business Unit', dataType: 'String', table: 'F41021' },
    ])
    const forms = await client.getApplicationForms('P4210')
    expect(forms).toEqual([{ formName: 'W4210A', title: 'Sales Order Detail Revisions' }])
    const versions = await client.getApplicationVersions('P4210')
    expect(versions).toEqual([{ version: 'ZJDE0001', title: 'Sales Order Entry' }])
  })

  it('parses and losslessly round-trips live Tools 9.2 { input, output } step transformations', () => {
    const rawMeta = {
      name: 'Automated Package Build',
      inputTypes: [{ name: 'Package_Name', type: 'String' }],
      orchestrationSteps: [
        {
          type: 'ServiceRequest',
          subType: 'FORM_REQUEST',
          name: 'Delete Package',
          omwObjectName: 'SRE_2104140012JDE',
          transformations: [
            { input: 'Package_Name', output: 'Target_Package_Name', defaultValue: '' },
          ],
        },
      ],
    }
    const doc = parseOrchestrationMetadata(rawMeta, { omwObjectName: 'ORC_2104140001JDE' })
    expect(doc.steps[0]?.transformations[0]?.target).toBe('Target_Package_Name')
    expect(doc.steps[0]?.transformations[0]?.source).toBe('Package_Name')
    const serialized = serializeOrchestrationMetadata(doc)
    const steps = serialized['orchestrationSteps'] as readonly Record<string, unknown>[]
    const trs = steps[0]?.['transformations'] as readonly Record<string, unknown>[]
    expect(trs[0]).toEqual({
      input: 'Package_Name',
      output: 'Target_Package_Name',
      defaultValue: '',
    })
  })

  it('emits valid native 9.2.26.2 wire discriminators across offline sample orchestrations and AI blueprints', async () => {
    const client = createOfflineStudioClient()
    const items = await client.listComponentTree('orchestration')
    expect(items.length).toBeGreaterThanOrEqual(3)

    const assertNativeWireSteps = (rawSteps: unknown): void => {
      if (!Array.isArray(rawSteps)) {
        return
      }
      for (const raw of rawSteps as readonly Record<string, unknown>[]) {
        const wireType = typeof raw['type'] === 'string' ? raw['type'] : ''
        const wireSubType = typeof raw['subType'] === 'string' ? raw['subType'] : undefined
        expect(isValidNativeWireStepType(wireType, wireSubType)).toBe(true)
        assertNativeWireSteps(raw['trueActions'])
        assertNativeWireSteps(raw['falseActions'])
      }
    }

    for (const item of items) {
      const single = await client.getSingleUdo(item.udoType, item.omwObjectName)
      const doc = parseOrchestrationMetadata(single.metaData, {
        omwObjectName: single.omwObjectName,
        name: single.name,
        lifecycle: single.lifecycle,
      })
      const lint = lintOrchestrationDocument(doc)
      expect(lint.filter((i) => i.code === 'INVALID_WIRE_STEP_TYPE')).toEqual([])
      const serialized = serializeOrchestrationMetadata(doc)
      assertNativeWireSteps(serialized['orchestrationSteps'])
    }

    const blueprint = await synthesizeOrchestrationBlueprint(
      'Parse GS1 barcode in Groovy, check F41021 availability, compute ATP in a Logic Extension, post P4113 transfer or notify buyer.',
      client,
    )
    expect(blueprint.verification.allPassed).toBe(true)
    expect(
      lintOrchestrationDocument(blueprint.orchestration).filter(
        (i) => i.code === 'INVALID_WIRE_STEP_TYPE',
      ),
    ).toEqual([])
    const blueprintWire = serializeOrchestrationMetadata(blueprint.orchestration)
    assertNativeWireSteps(blueprintWire['orchestrationSteps'])
    const firstWireStep = (
      blueprintWire['orchestrationSteps'] as readonly Record<string, unknown>[]
    )[0]
    const firstTransforms = firstWireStep?.['transformations'] as
      | readonly Record<string, unknown>[]
      | undefined
    expect(firstTransforms?.[0]).toEqual({ input: 'ItemNumber', output: 'InputValue' })

    expect(blueprint.groovyScript).toBeDefined()
    const groovyWire = serializeComponentDocument(blueprint.groovyScript!)
    expect('scriptBody' in groovyWire).toBe(false)
    expect(Array.isArray(groovyWire['serviceRequestSteps'])).toBe(true)

    expect(blueprint.logicExtension).toBeDefined()
    const lexWire = serializeComponentDocument(blueprint.logicExtension!)
    expect(typeof lexWire['lexDefinition']).toBe('string')
    expect('parameters' in lexWire).toBe(false)
    expect('statements' in lexWire).toBe(false)
  })
})
