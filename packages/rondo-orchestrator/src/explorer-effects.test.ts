import { describe, expect, it } from 'vite-plus/test'

import {
  buildDeploymentGraphSnapshot,
  buildOrchestrationFootprintMap,
  checkDeclaredBindingMode,
  classifyExecutionRisk,
  createOfflineStudioClient,
  deploymentScopeKey,
  extractJdeFootprint,
  extractStepFootprint,
  parseOrchestrationMetadata,
  resolveDeploymentGraphAsync,
  resolveExecutionRiskAsync,
  type StudioReadClient,
} from './core.ts'

function documentFor(raw: Record<string, unknown>) {
  return parseOrchestrationMetadata(raw, { omwObjectName: 'EXAMPLE' })
}

describe('Explorer execution risk and object access', () => {
  it('requires confirmation for malformed or empty Data Request steps', () => {
    const browse = { dataRequest: { dataServiceType: 'BROWSE' } }
    for (const serviceRequestSteps of [[null], {}, [], [browse, null]]) {
      const risk = classifyExecutionRisk({ serviceRequestSteps }, { componentId: 'data_request' })
      expect.soft(risk, JSON.stringify(serviceRequestSteps)).toMatchObject({
        riskLevel: 'unknown-unverified',
        requiresConfirmation: true,
      })
    }
  })

  it('reports standalone attachment writes by operation and allows BLOB reads', () => {
    const options = { componentId: 'attachment_request' } as const
    const blob = (crudOp: string) => ({ blobTableDetails: { crudOp, tableName: 'F00165' } })
    for (const [meta, operation] of [
      [blob('INSERT'), 'INSERT'],
      [{ action: 'UPLOAD' }, 'UPLOAD'],
    ] as const) {
      expect.soft(classifyExecutionRisk(meta, options)).toMatchObject({
        riskLevel: 'mutates-jde',
        requiresConfirmation: true,
        findings: [`UNKNOWN_UDO — ${operation}`],
      })
    }
    expect(classifyExecutionRisk(blob('SELECT'), options)).toMatchObject({
      riskLevel: 'read-only',
      requiresConfirmation: false,
      findings: [],
    })
  })

  it('distinguishes JDE writes from external calls in flat component payloads', () => {
    for (const meta of [
      { objectName: 'B4100120', functionName: 'F41021Update' },
      { launchUBERequest: { reportName: 'R42565' } },
      { type: 'FormRequest', appOID: 'P4113' },
    ]) {
      expect.soft(classifyExecutionRisk(meta), JSON.stringify(meta)).toMatchObject({
        riskLevel: 'mutates-jde',
        requiresConfirmation: true,
      })
    }
    for (const meta of [
      { connectorRequest: { connectionName: 'Orders' } },
      { messageRequest: { messageDetails: {} } },
      { messageSubject: 'Alert', messageBody: 'Order received' },
    ]) {
      expect.soft(classifyExecutionRisk(meta), JSON.stringify(meta)).toMatchObject({
        riskLevel: 'external-io',
        requiresConfirmation: true,
      })
    }
  })

  it('requires confirmation for malformed native and flat Logic Extension statements', () => {
    const malformedCall = { kind: 'business_function', functionName: 'B4100100', parameters: [] }
    for (const meta of [
      { statements: {} },
      { lexDefinition: '{"statements":{}}' },
      { lexDefinition: JSON.stringify({ statements: [malformedCall] }) },
    ]) {
      expect.soft(classifyExecutionRisk(meta), JSON.stringify(meta)).toMatchObject({
        riskLevel: 'unknown-unverified',
        requiresConfirmation: true,
      })
      expect
        .soft(classifyExecutionRisk(meta, { componentId: 'logic_extension' }), JSON.stringify(meta))
        .toMatchObject({
          riskLevel: 'unknown-unverified',
          requiresConfirmation: true,
        })
    }
  })

  it('reports Table I/O writes consistently in risk and footprints', () => {
    for (const statement of [
      { type: 'tableIO', parameters: { operation: 'Insert', table: 'F4108' } },
      { type: 'TABLEIO', parameters: { operation: 'UPDATE', table: 'F4108' } },
      { kind: 'table_io', operation: 'DELETE', table: 'F4108' },
      { kind: 'table_io', operation: 'UPSERT', table: 'F4108' },
    ]) {
      const doc = documentFor({ lexDefinition: JSON.stringify({ statements: [statement] }) })
      const risk = classifyExecutionRisk(doc)
      expect(risk.riskLevel).toBe('mutates-jde')
      expect(risk.findings).toEqual([
        `EXAMPLE — ${(statement.operation ?? statement.parameters.operation).toUpperCase()}`,
      ])
      expect
        .soft(extractJdeFootprint(doc), JSON.stringify(statement))
        .toMatchObject([{ objectId: 'F4108', kind: 'table', access: 'write' }])
    }
  })

  it('retains external and notification findings from nested Logic Extension statements', () => {
    for (const type of ['connector', 'notification']) {
      const statements = [{ type: 'if', thenStatements: [{ type }] }]
      expect(classifyExecutionRisk({ statements })).toMatchObject({
        riskLevel: 'external-io',
        findings: [`UNKNOWN_UDO — ${type}`],
        requiresConfirmation: true,
      })
    }
  })

  it('keeps read targets separate from writes and uses resolved effects for dependency text', () => {
    const doc = documentFor({
      orchestrationSteps: [
        { type: 'LogicExtension', omwObjectName: 'Update lot', name: 'Save F4111' },
      ],
    })
    const dep = {
      direction: 'uses',
      name: 'Update lot',
      udoType: 'LEX',
      omwObjectName: 'LEX_1',
      description: 'Changes F4108',
    } as const
    const resolved = new Map([
      [
        'LEX_1',
        {
          statements: [
            { kind: 'table_io', operation: 'fetchSingle', table: 'F41021' },
            { kind: 'table_io', operation: 'Update', table: 'F03012' },
          ],
        },
      ],
    ])
    const expected = [
      { objectId: 'F03012', access: 'write' },
      { objectId: 'F41021', access: 'read' },
      { objectId: 'F4108', access: 'write' },
      { objectId: 'F4111', access: 'write' },
    ]
    expect.soft(extractJdeFootprint(doc, [dep], resolved)).toMatchObject(expected)
    expect.soft(extractStepFootprint(doc.steps[0]!, [dep], resolved)).toMatchObject(expected)
  })

  it('reports BLOB inserts on standalone attachments and inline steps', () => {
    const attachment = { blobTableDetails: { tableName: 'F00165', crudOp: 'INSERT' } }
    const step = { type: 'ServiceRequest', subType: 'ATTACHMENTS', ...attachment }
    const doc = documentFor({ orchestrationSteps: [step] })
    for (const points of [
      extractJdeFootprint(documentFor(attachment)),
      extractJdeFootprint(doc),
      extractStepFootprint(doc.steps[0]!, []),
    ]) {
      expect.soft(points).toMatchObject([{ objectId: 'F00165', kind: 'table', access: 'write' }])
    }
  })

  it('uses external access for Message and Notification text and dependencies', () => {
    const doc = documentFor({
      orchestrationSteps: [
        { type: 'ServiceRequest', subType: 'MESSAGE', name: 'Send P4113', description: 'F4108' },
        {
          type: 'Notification',
          omwObjectName: 'ALERT',
          transformations: [{ input: 'V1234', output: 'item' }],
        },
      ],
    })
    const dep = {
      direction: 'uses',
      name: 'Notify R1234',
      udoType: 'NTF',
      omwObjectName: 'ALERT',
    } as const
    expect.soft(extractJdeFootprint(doc, [dep])).toMatchObject([
      { objectId: 'P4113', access: 'external' },
      { objectId: 'R1234', access: 'external' },
      { objectId: 'F4108', access: 'external' },
      { objectId: 'V1234', access: 'external' },
    ])
    expect.soft(extractStepFootprint(doc.steps[1]!, [dep])).toMatchObject([
      { objectId: 'R1234', access: 'external' },
      { objectId: 'V1234', access: 'external' },
    ])
  })

  it('uses resolved attachment, Logic Extension and orchestration effects only for the calling step', () => {
    const doc = documentFor({
      orchestrationSteps: [
        { type: 'Attachment', omwObjectName: 'MEDIA' },
        { type: 'LogicExtension', omwObjectName: 'UPDATE', name: 'Post F4111' },
        { type: 'Orchestration', omwObjectName: 'CHILD', name: 'Send F0101' },
      ],
    })
    const resolved = new Map<string, Record<string, unknown>>([
      [
        'MEDIA',
        { serviceRequestSteps: [{ blobTableDetails: { tableName: 'F00165', crudOp: 'INSERT' } }] },
      ],
      ['UPDATE', { statements: [{ kind: 'table_io', operation: 'UPSERT', table: 'F4108' }] }],
      ['CHILD', { orchestrationSteps: [{ type: 'Message' }] }],
      ['OTHER', { reportName: 'R9999' }],
    ])
    const points = [
      { objectId: 'F00165', access: 'write' },
      { objectId: 'F0101', access: 'external' },
      { objectId: 'F4108', access: 'write' },
      { objectId: 'F4111', access: 'write' },
    ]
    expect.soft(extractJdeFootprint(doc, [], resolved)).toMatchObject(points)
    expect.soft(extractStepFootprint(doc.steps[0]!, [], resolved)).toMatchObject([points[0]])
    expect.soft(extractStepFootprint(doc.steps[1]!, [], resolved)).toMatchObject(points.slice(2))
    expect.soft(extractStepFootprint(doc.steps[2]!, [], resolved)).toMatchObject([points[1]])
  })
})

describe('Business function lineage', () => {
  const observed = { kind: 'bsfn', access: 'write', evidence: 'observed' }
  const called = { objectName: 'B4200310', functionName: 'F4211FSBeginDoc' }

  it('observes the business function in Custom Request metadata', () => {
    for (const row of [called, { ...called, bsfnInputs: [{ name: 'szCo' }] }]) {
      const body = { serviceRequestSteps: [{ type: 'customServiceRequest', ...row }] }
      const inline = documentFor({
        orchestrationSteps: [{ type: 'Custom', name: 'Begin', ...row }],
      })
      const linked = documentFor({ orchestrationSteps: [{ type: 'Custom', omwObjectName: 'CRQ' }] })
      const resolved = new Map([['CRQ', body]])
      for (const points of [
        extractJdeFootprint(documentFor(body)),
        extractJdeFootprint(inline),
        extractStepFootprint(inline.steps[0]!, []),
        extractJdeFootprint(linked, [], resolved),
        extractStepFootprint(linked.steps[0]!, [], resolved),
      ]) {
        expect.soft(points).toMatchObject([{ objectId: 'B4200310', ...observed }])
      }
    }
  })

  it('observes the business function in Logic Extension statements', () => {
    for (const statement of [
      { kind: 'business_function', bfnName: 'B4100120', functionName: 'Post' },
      { kind: 'bsfn', objectName: 'B4100120' },
      { kind: 'bsfn', bfnTemplate: 'B4100120' },
      { kind: 'business_function', functionName: 'B4100120' },
      { type: 'bsfn', parameters: { templateName: 'B4100120', name: 'Post' } },
    ]) {
      const linked = documentFor({
        orchestrationSteps: [{ type: 'LogicExtension', omwObjectName: 'LEX' }],
      })
      for (const body of [
        { statements: [statement] },
        { lexDefinition: JSON.stringify({ statements: [statement] }) },
      ]) {
        const resolved = new Map([['LEX', body]])
        for (const points of [
          extractJdeFootprint(documentFor(body)),
          extractJdeFootprint(linked, [], resolved),
          extractStepFootprint(linked.steps[0]!, [], resolved),
        ]) {
          expect
            .soft(points, JSON.stringify(statement))
            .toMatchObject([{ objectId: 'B4100120', ...observed }])
        }
      }
    }
  })

  it('infers a business function named only in a description or script', () => {
    const script = 'def out = [:]\nB4200310.call(out)'
    for (const step of [
      { type: 'Custom', name: 'Begin', description: 'Calls B4200310' },
      { type: 'Custom', name: 'Begin', groovyScript: script },
      { type: 'Custom', name: 'Begin', options: [{ body: script }] },
    ]) {
      const doc = documentFor({ orchestrationSteps: [step] })
      for (const points of [extractJdeFootprint(doc), extractStepFootprint(doc.steps[0]!, [])]) {
        expect
          .soft(points, JSON.stringify(step))
          .toMatchObject([{ objectId: 'B4200310', kind: 'bsfn', evidence: 'inferred' }])
      }
    }
  })

  it('infers a business function named only in a linked component script', () => {
    const doc = documentFor({ orchestrationSteps: [{ type: 'Custom', omwObjectName: 'CRQ' }] })
    const body = { serviceRequestSteps: [{ groovyMethod: 'callBSFN("B4200310")' }] }
    const dep = { direction: 'uses', name: 'Begin', udoType: 'SREQ', omwObjectName: 'CRQ' } as const
    const resolved = new Map([['CRQ', body]])
    const snapshot = buildDeploymentGraphSnapshot({
      scope: { connectionOrigin: '', environment: '', udoType: 'ORCH', omwObjectName: 'EXAMPLE' },
      generation: 1,
      rootView: doc.rawSnapshot,
      resolveNode: (_, edge) => resolved.get(edge.omwObjectName),
    })
    for (const points of [
      extractStepFootprint(doc.steps[0]!, [], resolved),
      extractStepFootprint(doc.steps[0]!, [{ ...dep }], resolved),
      extractJdeFootprint(documentFor({}), [{ ...dep }], resolved),
      extractJdeFootprint(doc, [], snapshot),
    ]) {
      expect
        .soft(points)
        .toMatchObject([
          { objectId: 'B4200310', kind: 'bsfn', access: 'external', evidence: 'inferred' },
        ])
    }
  })

  it('keeps observed evidence when text names the same business function', () => {
    const text = { type: 'Notification', name: 'Tell B4200310', description: 'B4200310' }
    const call = { type: 'Custom', name: 'Begin B4200310', description: 'B4200310', ...called }
    for (const orchestrationSteps of [
      [call, text],
      [text, call],
    ]) {
      const doc = documentFor({ orchestrationSteps })
      expect.soft(extractJdeFootprint(doc)).toMatchObject([{ objectId: 'B4200310', ...observed }])
    }
    const doc = documentFor({ orchestrationSteps: [call] })
    expect
      .soft(extractStepFootprint(doc.steps[0]!, []))
      .toMatchObject([{ objectId: 'B4200310', ...observed }])
  })

  it('separates tables read from metadata and tables named in text', () => {
    const doc = documentFor({
      orchestrationSteps: [
        { type: 'DataRequest', name: 'Read F4101', targetName: 'F41021', description: 'B12 B4101' },
      ],
    })
    expect(extractStepFootprint(doc.steps[0]!, [])).toMatchObject([
      { objectId: 'F4101', evidence: 'inferred' },
      { objectId: 'F41021', evidence: 'observed' },
    ])
  })
})

describe('Deployment graph', () => {
  const scope = {
    connectionOrigin: 'https://ais.example',
    environment: 'DV',
    udoType: 'ORCH',
    omwObjectName: 'ORCH_A',
  } as const
  const read = { type: 'DataRequest', targetName: 'F4101' }
  const call = (omwObjectName: string) => ({ type: 'Orchestration', omwObjectName })
  const write = { statements: [{ kind: 'table_io', operation: 'UPDATE', table: 'F4108' }] }
  const key = (type: 'ORCH' | 'SREQ' | 'LEX', id: string) => deploymentScopeKey('', '', type, id)

  it('requires confirmation for unresolved exception handlers and follows their writes', () => {
    const handler = 'ORCH_MutatingHandler'
    for (const rootView of [
      { orchestrationSteps: [{ ...read, exceptionProcess: handler }] },
      { orchestrationSteps: [read], errorHandler: handler },
    ]) {
      expect.soft(classifyExecutionRisk(rootView)).toMatchObject({
        riskLevel: 'unknown-unverified',
        requiresConfirmation: true,
        unresolvedRefs: [handler],
      })
      const child = { orchestrationSteps: [{ type: 'FormRequest', appOID: 'P4113' }] }
      const resolvedComponents = new Map([[handler, child]])
      expect
        .soft(classifyExecutionRisk(rootView, { resolvedComponents }).riskLevel)
        .toBe('mutates-jde')
      const snapshot = buildDeploymentGraphSnapshot({
        scope,
        generation: 1,
        rootView,
        resolveNode: (_, edge) => resolvedComponents.get(edge.omwObjectName),
      })
      expect(snapshot.risk.riskLevel).toBe('mutates-jde')
      expect(snapshot.edges).toMatchObject([
        { reason: 'exception-process', omwObjectName: handler },
      ])
    }
  })

  it('keeps same-name SREQ and LEX dependencies separate by deployment scope', () => {
    const rootView = {
      orchestrationSteps: [
        { type: 'ServiceRequest', omwObjectName: 'Shared' },
        { type: 'LogicExtension', omwObjectName: 'Shared' },
      ],
    }
    const resolvedComponents = new Map<string, Record<string, unknown>>([
      [key('SREQ', 'Shared'), read],
      [key('LEX', 'Shared'), write],
      ['Shared', read],
    ])
    expect(classifyExecutionRisk(rootView, { resolvedComponents })).toMatchObject({
      riskLevel: 'mutates-jde',
      unresolvedRefs: [],
    })
    const sreq = deploymentScopeKey(scope.connectionOrigin, scope.environment, 'SREQ', 'Shared')
    const lex = deploymentScopeKey(scope.connectionOrigin, scope.environment, 'LEX', 'Shared')
    const byScope = new Map<string, Record<string, unknown>>([
      [sreq, read],
      [lex, write],
    ])
    const snapshot = buildDeploymentGraphSnapshot({
      scope,
      generation: 7,
      rootView,
      resolveNode: (id) => byScope.get(id),
    })
    expect(snapshot.scopeKey).toBe(
      deploymentScopeKey(scope.connectionOrigin, scope.environment, 'ORCH', 'ORCH_A'),
    )
    expect(snapshot.generation).toBe(7)
    expect(snapshot.nodes.size).toBe(3)
    expect(snapshot.nodes.get(sreq)).toMatchObject({
      udoType: 'SREQ',
      effects: [{ kind: 'read-jde' }],
    })
    expect(snapshot.nodes.get(lex)).toMatchObject({
      udoType: 'LEX',
      effects: [{ kind: 'write-jde' }],
    })
    expect(byScope.size).toBe(2)
    byScope.clear()
    expect([...snapshot.resolvedByScopeKey]).toEqual([
      [sreq, read],
      [lex, write],
    ])
  })

  it('follows a while loop into a mutating Logic Extension and reports its table', () => {
    const whileLoop = [{ type: 'LogicExtension', omwObjectName: 'Update' }]
    const rootView = { orchestrationSteps: [{ type: 'Rule', whileLoop }] }
    const resolvedComponents = new Map([['Update', write]])
    expect(classifyExecutionRisk(rootView, { resolvedComponents }).riskLevel).toBe('mutates-jde')
    expect(classifyExecutionRisk(rootView)).toMatchObject({
      riskLevel: 'unknown-unverified',
      unresolvedRefs: ['Update'],
    })
    const snapshot = buildDeploymentGraphSnapshot({
      scope,
      generation: 1,
      rootView,
      resolveNode: (_, edge) => resolvedComponents.get(edge.omwObjectName),
    })
    expect(snapshot.edges).toMatchObject([{ reason: 'while-loop', omwObjectName: 'Update' }])
    expect(snapshot.risk.riskLevel).toBe('mutates-jde')
    expect(snapshot.touchpoints).toEqual([
      { objectId: 'F4108', kind: 'table', access: 'write', sources: ['Update'] },
    ])
  })

  it('follows both rule branches and calls from Logic Extensions', () => {
    const rule = {
      type: 'Rule',
      trueActions: [{ type: 'LogicExtension', omwObjectName: 'Dispatch' }],
      falseActions: [call('Read')],
    }
    const children = new Map<string, Record<string, unknown>>([
      ['Dispatch', { statements: [{ type: 'Orchestration', omwObjectName: 'Send' }] }],
      ['Send', { orchestrationSteps: [{ type: 'Connector', connectionName: 'Orders' }] }],
      ['Read', { orchestrationSteps: [read] }],
    ])
    const snapshot = buildDeploymentGraphSnapshot({
      scope,
      generation: 1,
      rootView: { orchestrationSteps: [rule] },
      resolveNode: (_, edge) => children.get(edge.omwObjectName),
    })
    expect(snapshot.edges.map((edge) => edge.reason)).toEqual([
      'rule-true',
      'rule-false',
      'lex-call',
    ])
    expect(snapshot.risk.riskLevel).toBe('external-io')
    expect(snapshot.touchpoints).toMatchObject([
      { objectId: 'Orders', access: 'external' },
      { objectId: 'F4101', access: 'read' },
    ])
  })

  it('distinguishes a scoped back edge from a shared read on two branches', () => {
    const rootView = { omwObjectName: 'ORCH_A', orchestrationSteps: [call('ORCH_B')] }
    const child = { orchestrationSteps: [call('ORCH_A')] }
    const cycle = new Map([[key('ORCH', 'ORCH_B'), child]])
    expect.soft(classifyExecutionRisk(rootView, { resolvedComponents: cycle })).toMatchObject({
      hasCycle: true,
      riskLevel: 'unknown-unverified',
    })
    const options = { scope: { ...scope, connectionOrigin: '', environment: '' }, generation: 1 }
    const cyclic = buildDeploymentGraphSnapshot({
      ...options,
      rootView,
      resolveNode: (id) => cycle.get(id),
    })
    expect(cyclic.risk).toMatchObject({ hasCycle: true, riskLevel: 'unknown-unverified' })
    const branch = { orchestrationSteps: [{ type: 'ServiceRequest', omwObjectName: 'SREQ_R' }] }
    const diamond = { orchestrationSteps: [call('Read1'), call('Read2')] }
    const resolvedComponents = new Map<string, Record<string, unknown>>([
      [key('ORCH', 'Read1'), branch],
      [key('ORCH', 'Read2'), branch],
      [key('SREQ', 'SREQ_R'), read],
    ])
    expect(classifyExecutionRisk(diamond, { resolvedComponents })).toMatchObject({
      hasCycle: false,
      riskLevel: 'read-only',
    })
    const snapshot = buildDeploymentGraphSnapshot({
      ...options,
      rootView: diamond,
      resolveNode: (id) => resolvedComponents.get(id),
    })
    expect(snapshot.risk).toMatchObject({ hasCycle: false, riskLevel: 'read-only' })
    expect(snapshot.nodes.size).toBe(4)
    expect(snapshot.edges).toHaveLength(4)
    expect(snapshot.effects.filter((effect) => effect.kind === 'read-jde')).toHaveLength(1)
  })

  function graphClient(metadata: Record<string, Record<string, unknown>>) {
    const calls: string[] = []
    const client: StudioReadClient = {
      ...createOfflineStudioClient(),
      endpoint: scope.connectionOrigin,
      environment: scope.environment,
      async getSingleUdo(udoType, omwObjectName) {
        const id = [udoType, omwObjectName].join('/')
        calls.push(id)
        const metaData = metadata[id]
        if (!metaData) {
          throw new Error('Fetch denied')
        }
        return {
          omwObjectName,
          name: omwObjectName,
          udoType,
          description: '',
          productCode: '55',
          lifecycle: 'shared',
          metaData,
          rawEnvelope: {},
        }
      },
    }
    return { client, calls }
  }

  const graph = { scope, generation: 42 }
  const rootDoc = (view: Record<string, unknown>) => parseOrchestrationMetadata(view, scope)
  const scoped = (type: 'SREQ' | 'LEX', name: string) =>
    deploymentScopeKey(scope.connectionOrigin, scope.environment, type, name)

  it('resolves exception handlers before assessing an otherwise read-only orchestration', async () => {
    const handler = 'ORCH_MutatingHandler'
    for (const doc of [
      rootDoc({ orchestrationSteps: [{ ...read, exceptionProcess: handler }] }),
      rootDoc({ orchestrationSteps: [read], errorHandler: handler }),
    ]) {
      const { client, calls } = graphClient({
        'ORCH/ORCH_MutatingHandler': { orchestrationSteps: [{ type: 'FormRequest' }] },
      })
      const snapshot = await resolveDeploymentGraphAsync(doc, { ...graph, client })
      const { risk } = snapshot
      expect(snapshot.generation).toBe(42)
      expect(snapshot.edges).toMatchObject([
        { reason: 'exception-process', omwObjectName: handler },
      ])
      expect(risk.riskLevel).toBe('mutates-jde')
      expect(calls).toEqual(['ORCH/ORCH_MutatingHandler'])
      await expect(
        resolveExecutionRiskAsync(doc, { client, initialResolved: snapshot.resolvedByScopeKey }),
      ).resolves.toEqual(risk)
      expect(calls).toHaveLength(1)
    }
  })

  it('reuses only matching scoped metadata and isolates same-name async dependencies', async () => {
    const doc = rootDoc({
      orchestrationSteps: [
        { type: 'ServiceRequest', omwObjectName: 'Shared' },
        { type: 'LogicExtension', omwObjectName: 'Shared' },
      ],
    })
    const sreq = scoped('SREQ', 'Shared')
    const lex = scoped('LEX', 'Shared')
    const initialResolved = new Map([
      [sreq, read],
      [deploymentScopeKey(scope.connectionOrigin, 'PY', 'LEX', 'Shared'), read],
      [deploymentScopeKey('https://other.example', scope.environment, 'LEX', 'Shared'), read],
      ['Shared', read],
    ])
    const before = [...initialResolved]
    const { client, calls } = graphClient({ 'LEX/Shared': write })
    const snapshot = await resolveDeploymentGraphAsync(doc, { ...graph, client, initialResolved })
    const { risk } = snapshot
    expect(snapshot.nodes.size).toBe(3)
    expect(snapshot.nodes.get(sreq)?.udoType).toBe('SREQ')
    expect(snapshot.nodes.get(lex)?.udoType).toBe('LEX')
    expect([...snapshot.resolvedByScopeKey]).toEqual([
      [sreq, read],
      [lex, write],
    ])
    expect(risk.riskLevel).toBe('mutates-jde')
    expect(calls).toEqual(['LEX/Shared'])
    expect([...initialResolved]).toEqual(before)
    expect(initialResolved.has(lex)).toBe(false)
  })

  it('fetches while-loop dependencies and follows Logic Extension calls breadth first', async () => {
    const whileLoop = [{ type: 'LogicExtension', omwObjectName: 'Dispatch' }]
    const doc = rootDoc({
      orchestrationSteps: [
        { type: 'Rule', whileLoop },
        { type: 'ServiceRequest', omwObjectName: 'Read' },
      ],
    })
    const { client, calls } = graphClient({
      'LEX/Dispatch': { statements: [{ type: 'LogicExtension', omwObjectName: 'Update' }] },
      'LEX/Update': write,
      'SREQ/Read': read,
    })
    const snapshot = await resolveDeploymentGraphAsync(doc.rawSnapshot, { ...graph, client })
    const { risk } = snapshot
    expect(snapshot.edges.map((edge) => edge.reason)).toEqual(['while-loop', 'step', 'lex-call'])
    expect(snapshot.effects).toContainEqual(
      expect.objectContaining({ kind: 'write-jde', label: 'Update' }),
    )
    expect(snapshot.touchpoints).toMatchObject([
      { objectId: 'F4101', access: 'read' },
      { objectId: 'F4108', access: 'write' },
    ])
    expect(risk.riskLevel).toBe('mutates-jde')
    expect(calls).toEqual(['LEX/Dispatch', 'SREQ/Read', 'LEX/Update'])
  })

  it('requires confirmation when a read dependency fails or exceeds the depth limit', async () => {
    const branch = { orchestrationSteps: [{ ...read, omwObjectName: 'Read' }] }
    const { client, calls } = graphClient({ 'ORCH/Branch': branch })
    const { risk: failed } = await resolveDeploymentGraphAsync(rootDoc(branch), {
      ...graph,
      client,
    })
    expect.soft(failed).toMatchObject({ requiresConfirmation: true, unresolvedRefs: ['Read'] })
    const missing = await resolveExecutionRiskAsync(
      rootDoc({ orchestrationSteps: [call('Missing')] }),
      {
        client: createOfflineStudioClient(),
      },
    )
    expect.soft(missing).toMatchObject({ requiresConfirmation: true, unresolvedRefs: ['Missing'] })
    const doc = rootDoc({ orchestrationSteps: [call('Branch')] })
    const { risk: limited } = await resolveDeploymentGraphAsync(doc, {
      ...graph,
      client,
      maxDepth: 1,
      initialResolved: new Map([[scoped('SREQ', 'Read'), read]]),
    })
    expect.soft(limited).toMatchObject({ requiresConfirmation: true, unresolvedRefs: ['Read'] })
    expect(calls).toEqual(['SREQ/Read', 'ORCH/Branch'])
  })

  it('detects async back edges and fetches a shared read once across a diamond', async () => {
    const branch = { orchestrationSteps: [{ type: 'ServiceRequest', omwObjectName: 'Read' }] }
    const { client, calls } = graphClient({
      'ORCH/ORCH_B': { orchestrationSteps: [call('ORCH_A')] },
      'ORCH/Left': branch,
      'ORCH/Right': branch,
      'SREQ/Read': read,
    })
    const cycle = rootDoc({ orchestrationSteps: [read], errorHandler: 'ORCH_B' })
    const { risk: cyclic } = await resolveDeploymentGraphAsync(cycle, { ...graph, client })
    expect.soft(cyclic).toMatchObject({ requiresConfirmation: true, hasCycle: true })
    const rule = { type: 'Rule', trueActions: [call('Left')], falseActions: [call('Right')] }
    const diamond = rootDoc({ orchestrationSteps: [rule] })
    const { risk } = await resolveDeploymentGraphAsync(diamond, { ...graph, client })
    expect(risk).toMatchObject({ riskLevel: 'read-only', hasCycle: false })
    expect(calls).toEqual(['ORCH/ORCH_B', 'ORCH/Left', 'ORCH/Right', 'SREQ/Read'])
  })
})

describe('R13.B3.2: declared binding mode against the orchestration definition', () => {
  const doc = (name: string, ...types: string[]) =>
    documentFor({
      name,
      orchestrationSteps: types.map((type, index) => ({ type, name: `step ${index}` })),
    })
  const binding = (name: string, mode: 'query' | 'mutation' = 'query') =>
    ({ name, label: 'Lookup', mode, inputFormat: 'inputs' }) as const

  it.each([
    ['FormRequest', 'writes to EnterpriseOne'],
    ['Connector', 'calls external systems or sends notifications'],
    ['Mystery', 'could not be verified as read-only'],
  ])('rejects a query binding over a %s step', (type, reason) => {
    const finding = checkDeclaredBindingMode('read', binding('ORCH_X'), doc('ORCH_X', type))
    expect(finding).toMatchObject({
      severity: 'error',
      code: 'BINDING_MODE_FOOTPRINT_MISMATCH',
      location: 'orchestrations.read',
    })
    expect(finding?.message).toContain(reason)
  })

  it('accepts a read-only query and a mutation over a write', () => {
    const read = doc('ORCH_X', 'DataRequest')
    expect(checkDeclaredBindingMode('read', binding('ORCH_X'), read)).toBeUndefined()
    const write = doc('ORCH_X', 'FormRequest')
    expect(checkDeclaredBindingMode('post', binding('ORCH_X', 'mutation'), write)).toBeUndefined()
  })

  it('fails closed on a definition with no readable steps', () => {
    const finding = checkDeclaredBindingMode('read', binding('ORCH_X'), documentFor({}))
    expect(finding?.code).toBe('BINDING_MODE_FOOTPRINT_MISMATCH')
  })

  it('builds a footprint map by orchestration name for the Stack linter', () => {
    const map = buildOrchestrationFootprintMap([
      doc('ORCH_READ', 'DataRequest'),
      doc('ORCH_WRITE', 'FormRequest'),
      doc('ORCH_SEND', 'Connector'),
      doc('ORCH_NESTED', 'Orchestration'),
    ])
    expect(Object.fromEntries(map)).toMatchObject({
      ORCH_READ: 'read-only',
      ORCH_WRITE: 'mutates',
      ORCH_SEND: 'external-io',
      ORCH_NESTED: 'unknown-unverified',
    })
  })

  it('keeps the unsafe footprint when two definitions share a name', () => {
    const write = doc('ORCH_X', 'FormRequest')
    const read = doc('ORCH_X', 'DataRequest')
    for (const docs of [
      [write, read],
      [read, write],
    ]) {
      expect(buildOrchestrationFootprintMap(docs).get('ORCH_X')).toBe('mutates')
    }
  })
})
