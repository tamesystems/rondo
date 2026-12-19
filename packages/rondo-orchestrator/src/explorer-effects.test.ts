import { describe, expect, it } from 'vite-plus/test'

import {
  classifyExecutionRisk,
  extractJdeFootprint,
  extractStepFootprint,
  parseOrchestrationMetadata,
} from './core.ts'
import { deploymentScopeKey } from './effects.ts'
import { buildDeploymentGraphSnapshot } from './explorer.ts'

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
})
