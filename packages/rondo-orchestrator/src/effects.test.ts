import { describe, expect, it } from 'vite-plus/test'
import {
  deploymentScopeKey,
  effectsOf,
  extractEffectTouchpoints,
  foldEffects,
  type Effect,
  type EffectKind,
} from './effects.ts'
import { STEP_KIND_TABLE } from './graph-ir.ts'
import { findComponentDescriptor, type StudioComponentId } from './udo-catalog.ts'

const resolved = { hasCycle: false, unresolvedRefs: [] }
const kinds = (effects: readonly Effect[]) => effects.map((e) => e.kind)
const edges = (effects: readonly Effect[]) => effects.flatMap((e) => (e.edge ? [e.edge] : []))
const steps = (...items: unknown[]) => effectsOf(undefined, { steps: items })
const lex = (...statements: unknown[]) => effectsOf('logic_extension', { statements })
const service = (...serviceRequestSteps: unknown[]) => effectsOf(undefined, { serviceRequestSteps })
const read = 'read-jde',
  write = 'write-jde',
  external = 'external-io',
  unknown = 'unverified'
function unverified(effects: readonly Effect[]) {
  expect(kinds(effects)).toContain(unknown)
  expect(foldEffects(effects, resolved)).toMatchObject({
    riskLevel: 'unknown-unverified',
    riskProfile: 'mutates-jde',
    requiresConfirmation: true,
    hasUnresolvedDependencies: true,
  })
}
const table = { kind: 'table', objectId: 'F4108' } as const

it('handles malformed records and missing targets without throwing', () => {
  expect(() => lex({ type: 'if', parameters: null })).not.toThrow()
  expect(() =>
    service({ dataRequest: { formActions: null, dataServiceType: 'browse' } }),
  ).not.toThrow()
  expect(() => {
    const malformed = steps(null, 12, [], { type: 'Unknown' }, { type: 'Rule', errorHandler: null })
    expect(extractEffectTouchpoints(malformed)).toEqual([])
  }).not.toThrow()
  expect(steps([], new Date(), null, 1).map((e) => e.detail)).toEqual(
    Array(4).fill('Invalid step or statement'),
  )
})

describe('Logic Extension', () => {
  it('requires confirmation for malformed Logic Extension statements', () => {
    for (const view of [
      { statements: {} },
      { statements: null },
      { statements: [null] },
      { statements: [[]] },
      ...['{', 'null', '[]', '{}', '{"statements":{}}', null, {}, false, { statements: 1 }].map(
        (lexDefinition) => ({ lexDefinition }),
      ),
    ]) {
      unverified(effectsOf('logic_extension', view))
    }
    expect(effectsOf('logic_extension', {})).toMatchObject([
      { kind: unknown, detail: 'Invalid step or statement' },
    ])
    expect(effectsOf('logic_extension', { lexDefinition: '{' })).toMatchObject([
      { detail: 'Invalid Logic Extension JSON' },
    ])
    unverified(effectsOf(undefined, { statements: {} }))
    unverified(
      effectsOf(undefined, { lexDefinition: { statements: [{ kind: 'if' }] }, statements: [null] }),
    )
  })
  it('inspects every statement list in both wire layouts and rejects malformed branches', () => {
    const branches = (statements: unknown) => [
      ...['thenStatements', 'elseStatements', 'bodyStatements', 'body', 'statements'].map((k) => ({
        [k]: statements,
      })),
      { parameters: { statements } },
      ...['if', 'else'].map((k) => ({ parameters: { [k]: { statements } } })),
      ...['cases', 'elseif'].map((k) => ({ parameters: { [k]: [{ statements }] } })),
    ]
    for (const value of [null, {}, [null], [false]]) {
      for (const branch of branches(value)) {
        unverified(lex({ type: 'if', ...branch }))
      }
    }
    for (const parameters of [
      null,
      [],
      { if: null },
      { else: [] },
      { cases: {} },
      { elseif: [null] },
    ]) {
      unverified(lex({ type: 'IfElse', parameters }))
    }
    for (const branch of branches([
      {
        type: 'while',
        body: [{ kind: 'TableIO', parameters: { operation: 'Insert', table: 'F4108' } }],
      },
    ])) {
      const effects = effectsOf(undefined, {
        lexDefinition: JSON.stringify({ statements: [{ type: 'IfElse', ...branch }] }),
      })
      expect(kinds(effects)).toEqual([read, read, write])
      expect(effects[2]?.target).toEqual(table)
    }
    expect(
      kinds(effectsOf('logic_extension', { lexDefinition: { statements: [{ kind: 'assign' }] } })),
    ).toEqual([read])
  })
  it('uses one case-insensitive table operation policy for risk and access', () => {
    for (const [ops, kind] of [
      ['FetchSingle select open fetchNext close get read count exists', read],
      ['Insert update Delete upsert UPDATEALL deleteAll', write],
    ] as const) {
      for (const operation of ops.split(' ')) {
        const effects = lex({ kind: 'table_io', operation, table: ' F4108 ' })
        expect(effects).toMatchObject([{ kind, target: table, detail: operation.toUpperCase() }])
        expect(extractEffectTouchpoints(effects)).toEqual([
          { ...table, access: kind === read ? 'read' : 'write', sources: ['Service'] },
        ])
      }
    }
    for (const operation of [undefined, '', 'merge']) {
      const effects = lex({ type: 'TableIO', table: 'F4108', operation })
      unverified(effects)
      expect(extractEffectTouchpoints(effects)).toEqual([])
    }
    expect(lex({ type: 'TableIO' })).toMatchObject([{ detail: 'Missing operation' }])
  })
  it('distinguishes known statements from unsupported operations', () => {
    const groups = [
      [
        read,
        'assignment Assign if_else if while loop for foreach switch case array string math date datastructure variable return comment break continue noop',
      ],
      [write, 'bsfn business_function formrequest report ube workflow'],
      [external, 'connector custom rest'],
      ['notification', 'notification message'],
      [unknown, 'unrecognized lex orchestration logicextension'],
    ] as const
    for (const [kind, names] of groups) {
      for (const type of names.split(' ')) {
        expect(lex({ type })).toMatchObject([
          { kind, detail: type.toLowerCase().replaceAll('_', '') },
        ])
      }
    }
    expect(lex({})).toMatchObject([{ kind: unknown, detail: 'Unknown statement' }])
  })
  it.each(['Orchestration', 'LogicExtension', 'LEX'])(
    'keeps %s calls unverified even with a reference',
    (type) => {
      const orch = type === 'Orchestration'
      const effects = lex(
        { type, omwObjectName: 'X' },
        { kind: type, parameters: { omwObjectName: 'Y' } },
      )
      unverified(effects)
      expect(edges(effects)).toEqual(
        ['X', 'Y'].map((omwObjectName) => ({
          udoType: orch ? 'ORCH' : 'LEX',
          omwObjectName,
          componentId: orch ? 'orchestration' : 'logic_extension',
          reason: 'lex-call',
          requiresResolution: true,
        })),
      )
    },
  )
})

describe('orchestration', () => {
  it('matches the graph schema for native discriminators, aliases and required references', () => {
    const direct: Record<string, EffectKind> = {
      DataRequest: read,
      FormRequest: write,
      Report: write,
      Custom: external,
      Connector: external,
      Message: external,
      Notification: 'notification',
      Rule: read,
      CrossReference: read,
      WhiteList: read,
      Watchlist: read,
      Pause: read,
    }
    for (const row of STEP_KIND_TABLE) {
      const { irType, componentId, requiresResolution } = row
      const kindsExpected = direct[irType] ? [direct[irType]] : []
      expect(kinds(steps({ type: irType }))).toEqual(requiresResolution ? [unknown] : kindsExpected)
      for (const shape of [
        { type: irType },
        { type: row.wireType, subType: row.subType },
        ...row.aliases.map((type) => ({ type })),
      ]) {
        const effects = steps({ ...shape, omwObjectName: ' UDO ', name: 'Step' })
        expect(kinds(effects).filter((k) => k !== 'dependency-edge')).toEqual(kindsExpected)
        expect(effects.map((e) => e.label)).toEqual(effects.map(() => 'Step'))
        const udoType = componentId ? findComponentDescriptor(componentId).udoType : 'SREQ'
        expect(edges(effects)).toEqual(
          irType === 'Pause'
            ? []
            : [
                {
                  udoType,
                  omwObjectName: 'UDO',
                  componentId,
                  reason: irType === 'Orchestration' ? 'nested-orchestration' : 'step',
                  requiresResolution,
                },
              ],
        )
      }
    }
  })
  it('walks both rule paths and both loop shapes at arbitrary depth', () => {
    const call = { type: 'Orchestration', udoName: 'Nested' }
    const effects = effectsOf(
      'orchestration',
      {
        orchestrationSteps: [
          {
            type: 'Rule',
            trueActions: [{ type: 'Rule', udoName: 'T', whileLoop: [call] }],
            falseActions: [call],
            whileActions: [call],
          },
        ],
      },
      'Root',
    )
    expect(edges(effects).map((e) => e.reason)).toEqual([
      'rule-true',
      'while-loop',
      'rule-false',
      'while-loop',
    ])
    expect(effects.every((e) => e.label === 'Root')).toBe(true)
    for (const k of ['trueActions', 'falseActions', 'whileLoop', 'whileActions']) {
      unverified(steps({ type: 'Rule', [k]: [null] }))
    }
    expect(kinds(steps({ type: 'Rule', whileLoop: true }))).toEqual([read])
    unverified(steps({ type: 'Unknown' }))
    unverified(steps(null))
    unverified(effectsOf('orchestration', { steps: null }))
    expect(kinds(effectsOf('orchestration', {}))).toEqual([read])
    expect(kinds(steps())).toEqual([read])
  })
  it('requires resolution of each exception process on a read-only step', () => {
    const id = 'ORCH_MutatingFallback'
    for (const field of ['errorHandler', 'exceptionProcess']) {
      for (const ref of [id, { name: id }, { omwObjectName: id, name: 'display name' }]) {
        const effects = steps({ type: 'DataRequest', [field]: ref })
        expect(edges(effects)).toEqual([
          {
            udoType: 'ORCH',
            omwObjectName: id,
            reason: 'exception-process',
            requiresResolution: true,
            componentId: 'orchestration',
          },
        ])
        expect(foldEffects(effects, { hasCycle: false, unresolvedRefs: [id] })).toMatchObject({
          riskLevel: 'unknown-unverified',
          requiresConfirmation: true,
        })
      }
    }
    expect(
      edges(
        effectsOf('orchestration', { exceptionProcessType: 'NTF', exceptionProcess: 'Notify' }),
      ),
    ).toEqual([
      {
        udoType: 'NTF',
        omwObjectName: 'Notify',
        componentId: 'notification',
        reason: 'exception-process',
        requiresResolution: true,
      },
    ])
    unverified(steps({ type: 'Rule', exceptionProcess: {} }))
    unverified(steps({ type: 'Rule', exceptionProcess: 'X', exceptionProcessType: 'Invalid' }))
  })
})

describe('service requests and flat component metadata', () => {
  it('requires confirmation for every malformed service request step', () => {
    for (const serviceRequestSteps of [
      null,
      {},
      [],
      [null],
      [[]],
      [{ watchlistRequest: {} }, null],
      [{}],
      [{ objectName: 'B' }],
      [{ functionName: 'Fn' }],
    ]) {
      unverified(effectsOf('data_request', { serviceRequestSteps }))
    }
    expect(
      kinds(service({ dataRequest: { dataServiceType: 'browse' } }, null, { bsfnInputs: [] })),
    ).toEqual([read, unknown, write])
  })
  it('checks BLOB details before media actions', () => {
    for (const crudOp of 'select read GET list fetch download'.split(' ')) {
      expect(service({ blobTableDetails: { crudOp, tableName: 'F4108' } })).toMatchObject([
        { kind: read, target: table, detail: crudOp.toUpperCase() },
      ])
    }
    for (const step of [
      { blobTable: true, action: 'GET' },
      { blobTableDetails: {}, action: 'GET' },
      { type: 'attachments' },
      { moStructure: 'X' },
    ]) {
      unverified(service(step))
    }
    expect(service({ blobTable: true })).toMatchObject([{ detail: 'Missing attachment action' }])
    for (const action of 'list get download text_get get_text list_attachments get_attachment view'.split(
      ' ',
    )) {
      expect(kinds(effectsOf('attachment_request', { action }))).toEqual([read])
    }
    for (const key of ['action', 'mediaObjectAction', 'moAction', 'attachmentAction']) {
      expect(kinds(service({ type: 'attachments', [key]: 'upload' }))).toEqual([write])
    }
    expect(
      kinds(effectsOf('attachment_request', { blobTableDetails: { crudOp: 'update' } })),
    ).toEqual([write])
    // Flat BLOB aliases (isBlobTable, blobCrudOp, blobTableName) agree with attachment-editor-model
    expect(
      effectsOf('attachment_request', {
        isBlobTable: true,
        blobCrudOp: 'INSERT',
        blobTableName: 'F4108',
      }),
    ).toMatchObject([{ kind: write, target: table, detail: 'INSERT' }])
    expect(service({ blobCrudOp: 'SELECT', blobTableName: 'F4108' })).toMatchObject([
      { kind: read, target: table, detail: 'SELECT' },
    ])
    expect(kinds(service({ blobCrudOp: 'DELETE' }))).toEqual([write])
    unverified(service({ isBlobTable: true, action: 'GET' }))
    unverified(service({ blobTableName: 'F4108', action: 'GET' }))
    expect(kinds(effectsOf('attachment_request', { isBlobTable: false, action: 'GET' }))).toEqual([
      read,
    ])
  })
  it('distinguishes query targets from form actions, updates, reports, BSFNs and external requests', () => {
    for (const dataServiceType of 'browse aggregation count select query databrowse'.split(' ')) {
      expect(service({ dataRequest: { targetName: 'F4108', dataServiceType } })).toMatchObject([
        { kind: read, target: table, detail: dataServiceType.toUpperCase() },
      ])
    }
    expect(
      service({
        dataRequest: { targetType: 'View', tableName: 'Object', dataServiceType: 'browse' },
      }),
    ).toMatchObject([
      { kind: read, target: { objectId: 'Object', kind: 'view' }, detail: 'BROWSE' },
    ])
    expect(effectsOf('data_request', { targetName: 'V4108', actionType: 'select' })).toMatchObject([
      { kind: read, target: { objectId: 'V4108', kind: 'view' } },
    ])
    expect(kinds(effectsOf('data_request', { actionType: 'update' }))).toEqual([write])
    expect(effectsOf('data_request', { tableName: 'F4108' })).toMatchObject([
      { kind: read, target: table, detail: 'Data request' },
    ])
    for (const step of [
      { dataRequest: { dataServiceType: 'Update' } },
      { dataRequest: {} },
      { dataRequest: { formActions: [{}], dataServiceType: 'browse' } },
      { dataRequest: { formActions: null, dataServiceType: 'browse' } },
      { formActions: [] },
      { appOID: 'P1' },
      { objectName: 'B1', functionName: 'Fn' },
      { bsfnInputs: [] },
      { launchUBERequest: {} },
    ]) {
      expect(kinds(service(step))).toEqual([write])
    }
    expect(kinds(service({ dataRequest: { dataServiceType: 'browse', formActions: [] } }))).toEqual(
      [read],
    )
    expect(kinds(effectsOf('data_request', { actionType: null }))).toEqual([write])
    expect(kinds(service({ watchlistRequest: {} }))).toEqual([read])
    for (const key of ['connectorRequest', 'messageRequest', 'customServiceRequest']) {
      expect(kinds(service({ [key]: {} }))).toEqual([external])
    }
  })
  it('classifies all flat families and honors stronger evidence', () => {
    const cases: [EffectKind, StudioComponentId[]][] = [
      [
        read,
        [
          'rule',
          'cross_reference',
          'whitelist',
          'watchlist_request',
          'schedule',
          'widget',
          'jet_development',
          'data_request',
        ],
      ],
      [external, ['connector', 'connection', 'custom_request', 'message']],
      [write, ['workflow', 'form_request', 'report']],
      ['notification', ['notification']],
      [unknown, ['attachment_request', 'logic_extension']],
    ]
    for (const [kind, families] of cases) {
      for (const family of families) {
        expect(kinds(effectsOf(family, {}))).toEqual([kind])
      }
    }
    for (const key of ['messageSubject', 'messageBody']) {
      expect(kinds(effectsOf(undefined, { [key]: 'Hi' }))).toEqual(['notification'])
    }
    expect(kinds(effectsOf('rule', { groovyScript: 'code' }))).toEqual([external])
    expect(kinds(effectsOf('widget', { formRequests: [{}] }))).toEqual([write])
    expect(effectsOf('message', { messageSubject: 'Hello', name: 'Msg' })).toMatchObject([
      { kind: external, detail: 'message', target: undefined },
    ])
    expect(kinds(effectsOf('report', { messageBody: 'Body' }))).toEqual([write])
    expect(kinds(effectsOf('data_request', { formActions: [{}] }))).toEqual([write])
    // Schedule & Widget referencing orchestrationName emit a required dependency-edge and are NOT read-only until resolved
    for (const family of ['schedule', 'widget'] as const) {
      const refEffects = effectsOf(family, { orchestrationName: ' ORC_Target ' }, 'Caller')
      expect(refEffects).toEqual([
        {
          kind: 'dependency-edge',
          label: 'Caller',
          detail: 'ORC_Target',
          edge: {
            udoType: 'ORCH',
            omwObjectName: 'ORC_Target',
            componentId: 'orchestration',
            reason: 'step',
            requiresResolution: true,
          },
        },
      ])
      expect(foldEffects(refEffects, resolved)).toMatchObject({
        riskLevel: 'unknown-unverified',
        requiresConfirmation: true,
      })
      expect(foldEffects([...refEffects, sample(write, 'ORC_Target')], resolved)).toMatchObject({
        riskLevel: 'mutates-jde',
        requiresConfirmation: true,
      })
    }
    expect(kinds(effectsOf('jet_development', { orchestrationName: 'ORC_Ignored' }))).toEqual([
      read,
    ])
  })
})

describe('business function targets', () => {
  const bsfn = (objectId: string) => ({ kind: 'bsfn', objectId })
  const called = { objectName: ' B4200310 ', functionName: 'F4211FSBeginDoc' }

  it('names the business function a service request step calls without changing its risk', () => {
    for (const row of [called, { ...called, bsfnInputs: [] }]) {
      const typed = { type: 'customServiceRequest', ...row }
      for (const effects of [service(row), service(typed), effectsOf(undefined, row)]) {
        expect(effects).toEqual([
          { kind: write, label: 'Service', detail: 'formrequest', target: bsfn('B4200310') },
        ])
      }
    }
    // The family is external, so the call is a second effect and the external risk stays.
    const custom = effectsOf('custom_request', called)
    expect(custom).toEqual([
      { kind: external, label: 'Service', detail: 'customrequest' },
      { kind: write, label: 'Service', detail: 'B4200310', target: bsfn('B4200310') },
    ])
    expect(foldEffects(custom, resolved).riskLevel).toBe('external-io')
    expect(extractEffectTouchpoints(custom)).toEqual([
      { ...bsfn('B4200310'), access: 'write', sources: ['Service'] },
    ])
    // A form target is kept beside the function.
    expect(service({ appOID: 'P4210', ...called })).toMatchObject([
      { kind: write, target: { kind: 'application', objectId: 'P4210' } },
      { kind: write, target: bsfn('B4200310') },
    ])
    // An object name without a function name still leaves the step unverified.
    const partial = service({ objectName: 'B4200310' })
    expect(partial).toMatchObject([{ kind: unknown }, { kind: write, target: bsfn('B4200310') }])
    expect(foldEffects(partial, resolved)).toMatchObject({
      requiresConfirmation: true,
      hasUnresolvedDependencies: true,
    })
  })

  it('names the business function an orchestration step calls', () => {
    expect(steps({ type: 'Custom', name: 'Begin', ...called })).toEqual([
      { kind: external, label: 'Begin', detail: 'custom' },
      { kind: write, label: 'Begin', detail: 'B4200310', target: bsfn('B4200310') },
    ])
  })

  it('reads every Logic Extension name for a business function, object names before function names', () => {
    for (const kind of ['bsfn', 'business_function', 'businessFunction']) {
      for (const key of [
        'bfnName',
        'objectName',
        'bfnTemplate',
        'templateName',
        'functionName',
      ] as const) {
        const named = { [key]: 'B4100120' }
        for (const statement of [
          { kind, ...named },
          { type: kind, parameters: named },
        ]) {
          expect(lex(statement)).toMatchObject([{ kind: write, target: bsfn('B4100120') }])
        }
      }
    }
    expect(
      lex({ type: 'bsfn', functionName: 'B4100100', parameters: { templateName: 'B4100120' } }),
    ).toMatchObject([{ target: bsfn('B4100120') }])
  })

  it('accepts only business function object names, and only on business function statements', () => {
    for (const objectName of ['B34A1010', 'B90CA000', 'B550012345']) {
      expect(service({ ...called, objectName })).toMatchObject([{ target: bsfn(objectName) }])
    }
    for (const objectName of ['BeginDoc', 'b4200310', 'P4210', 'XB4200310', 'B4200310.c', 'B42']) {
      expect(service({ ...called, objectName })[0]?.target).toBeUndefined()
    }
    expect(lex({ type: 'assign', functionName: 'B4100120' })[0]?.target).toBeUndefined()
    expect(lex({ type: 'report', objectName: 'B4100120' })[0]?.target).toBeUndefined()
  })
})

const sample = (kind: EffectKind, label = 'A'): Effect => ({
  kind,
  label,
  detail: 'operation',
  target: table,
})
it('folds by precedence and requires positive read evidence', () => {
  const cases = [
    [external, 'external-io', 'This service can call external systems.'],
    [write, 'mutates-jde', 'This service can change EnterpriseOne data.'],
    ['notification', 'external-io', 'This service sends notifications.'],
    [unknown, 'unknown-unverified', 'Read-only access could not be verified.'],
    [read, 'read-only', 'This service only reads data.'],
  ] as const
  for (const [i, [kind, riskLevel, riskReason]] of cases.entries()) {
    const effects = cases.slice(i).map(([k]) => sample(k))
    const riskProfile = kind === unknown ? 'mutates-jde' : riskLevel
    expect(
      foldEffects([...effects.reverse(), sample('dependency-edge'), sample(kind)], resolved),
    ).toEqual({
      riskLevel,
      riskProfile,
      riskReason,
      requiresConfirmation: kind !== read,
      hasCycle: false,
      hasUnresolvedDependencies: kind !== read,
      unresolvedRefs: [],
      findings: kind === read ? [] : ['A — operation'],
    })
  }
  for (const effects of [[], [sample('dependency-edge')]]) {
    expect(foldEffects(effects, resolved)).toMatchObject({
      riskLevel: 'unknown-unverified',
      requiresConfirmation: true,
    })
  }
  expect(foldEffects([sample(read)], { hasCycle: true, unresolvedRefs: [] })).toMatchObject({
    riskLevel: 'unknown-unverified',
    requiresConfirmation: true,
    hasCycle: true,
    hasUnresolvedDependencies: true,
  })
  expect(
    foldEffects([sample(read)], { hasCycle: false, unresolvedRefs: ['a', 'B', 'a'] }),
  ).toMatchObject({
    riskLevel: 'unknown-unverified',
    requiresConfirmation: true,
    unresolvedRefs: ['B', 'a'],
    hasUnresolvedDependencies: true,
  })
})
it('agrees on write and external access across BLOB, Table I/O, Message and Notification', () => {
  const blob = service({ blobTableDetails: { crudOp: 'INSERT', tableName: 'F4108' } })
  const insert = lex({ type: 'TableIO', operation: 'Insert', table: 'F4108' })
  for (const effects of [blob, insert]) {
    expect(extractEffectTouchpoints(effects)).toEqual([
      { ...table, access: 'write', sources: ['Service'] },
    ])
    expect(foldEffects(effects, resolved).riskLevel).toBe('mutates-jde')
  }
  for (const type of ['Message', 'Notification']) {
    const effects = steps({ type })
    expect(foldEffects(effects, resolved)).toMatchObject({
      riskLevel: 'external-io',
      requiresConfirmation: true,
    })
    expect(extractEffectTouchpoints(effects)).toEqual([])
  }
})
it('combines targets by kind and ID, with write above external above read and distinct sorted sources', () => {
  const points = (...k: EffectKind[]) => extractEffectTouchpoints(k.map((kind) => sample(kind)))
  expect(points('notification', read)).toEqual([{ ...table, access: 'external', sources: ['A'] }])
  expect(points(read, external)).toEqual(points(external, read))
  expect(points(unknown, 'dependency-edge')).toEqual([])
  const effects = [
    sample(external, 'a'),
    sample(write, 'Z'),
    sample(read, 'Z'),
    sample('notification', 'b'),
    ...steps(
      { type: 'Connector', omwObjectName: 'S', name: 'Send' },
      { type: 'FormRequest', appOID: 'P1', name: 'Run' },
    ),
    ...service(
      { launchUBERequest: { reportName: 'R1' } },
      { dataRequest: { targetName: 'F1', dataServiceType: 'query' } },
      { dataRequest: { targetType: 'view', targetName: 'F4108', dataServiceType: 'query' } },
    ),
  ]
  const expected = [
    { kind: 'application', objectId: 'P1', access: 'write', sources: ['Run'] },
    { kind: 'connector', objectId: 'S', access: 'external', sources: ['Send'] },
    { kind: 'report', objectId: 'R1', access: 'write', sources: ['Service'] },
    { kind: 'table', objectId: 'F1', access: 'read', sources: ['Service'] },
    { ...table, access: 'write', sources: ['Z', 'a', 'b'] },
    { kind: 'view', objectId: 'F4108', access: 'read', sources: ['Service'] },
  ]
  expect(extractEffectTouchpoints(effects)).toEqual(expected)
  expect(extractEffectTouchpoints(effects.reverse())).toEqual(expected)
})
it('isolates deployment scope by origin, environment, UDO type and OMW ID', () => {
  const tuples = [
    ['a:b', 'c', 'LEX', 'x:/y'],
    ['a', 'b:c', 'LEX', 'x:/y'],
    ['a:b', 'c', 'SREQ', 'x:/y'],
    ['a:b', 'c', 'LEX', 'x:/y/'],
    ['a/b', 'c', 'LEX', 'x:/y'],
    ['a', 'b/c', 'LEX', 'x:/y'],
  ] as const
  expect(new Set(tuples.map(([o, e, t, id]) => deploymentScopeKey(o, e, t, id))).size).toBe(
    tuples.length,
  )
})
function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze)
    Object.freeze(value)
  }
  return value
}
it('preserves deep-frozen inputs across interleaved calls to every export', () => {
  const a = freeze({
    name: 'A',
    steps: [{ type: 'Rule', trueActions: [{ type: 'Connector', udoName: 'X' }] }],
  })
  const b = freeze({
    name: 'B',
    lexDefinition: {
      statements: [{ kind: 'TableIO', parameters: { operation: 'Insert', table: 'F4108' } }],
    },
  })
  function run(view: typeof a | typeof b) {
    const effects = freeze(effectsOf(undefined, view))
    const options = freeze({ hasCycle: false, unresolvedRefs: ['z', 'A', view.name] })
    return [
      deploymentScopeKey('a/b', 'c', 'ORCH', view.name),
      effects,
      foldEffects(effects, options),
      extractEffectTouchpoints(effects),
    ]
  }
  const first = run(a),
    second = run(b)
  expect(first).not.toEqual(second)
  expect([run(a), run(b), run(a)]).toEqual([first, second, first])
})

describe('Connector, Notification, and Workflow lineage edges (GC-4.2)', () => {
  it('emits Connector -> Connection and nested Orchestration edges only when configured', () => {
    const restConn = effectsOf('connector', {
      name: 'CONN_REST',
      connectionName: 'CONN_EXT_API',
      connectorType: 'rest',
      endpointOMWObjectName: 'ORCH_IGNORED',
    })
    expect(edges(restConn)).toEqual([
      {
        udoType: 'CONNECTIONS',
        omwObjectName: 'CONN_EXT_API',
        componentId: 'connection',
        reason: 'step',
        requiresResolution: false,
      },
    ])
    expect(restConn.find((e) => e.edge)?.kind).toBe('dependency-edge')

    const orchConn = effectsOf('connector', {
      name: 'CONN_ORCH',
      connectionName: 'CONN_E1_LOOP',
      connectorType: 'orchestration',
      endpointOMWObjectName: 'ORCH_CHILD',
    })
    expect(edges(orchConn)).toEqual([
      {
        udoType: 'CONNECTIONS',
        omwObjectName: 'CONN_E1_LOOP',
        componentId: 'connection',
        reason: 'step',
        requiresResolution: false,
      },
      {
        udoType: 'ORCH',
        omwObjectName: 'ORCH_CHILD',
        componentId: 'orchestration',
        reason: 'nested-orchestration',
        requiresResolution: true,
      },
    ])
  })

  it('emits Notification -> Schedule, Watchlist, and input Orchestration edges', () => {
    const ntf = effectsOf('notification', {
      name: 'NTF_HOLD',
      scheduleUDOName: 'SCHED_1',
      watchlistRequest: { omwObjectName: 'WL_1' },
      inputOrchestration: 'ORCH_IN',
    })
    expect(edges(ntf)).toEqual([
      {
        udoType: 'SCHEDULE',
        omwObjectName: 'SCHED_1',
        componentId: 'schedule',
        reason: 'step',
        requiresResolution: false,
      },
      {
        udoType: 'SREQ',
        omwObjectName: 'WL_1',
        componentId: 'watchlist_request',
        reason: 'step',
        requiresResolution: false,
      },
      {
        udoType: 'ORCH',
        omwObjectName: 'ORCH_IN',
        componentId: 'orchestration',
        reason: 'step',
        requiresResolution: true,
      },
    ])
  })

  it('extracts Workflow task orchestration, form, report, notification, and BSFN effects', () => {
    const wf = effectsOf('workflow', {
      name: 'WF_APPROVAL',
      tasks: [
        null,
        {
          orchestrationName: 'ORCH_STEP',
          application: 'P4310',
          reportName: 'R43500',
          notificationName: 'NTF_APPR',
          bfnName: 'B4300130',
        },
      ],
    })
    expect(edges(wf)).toEqual([
      {
        udoType: 'ORCH',
        omwObjectName: 'ORCH_STEP',
        componentId: 'orchestration',
        reason: 'step',
        requiresResolution: true,
      },
    ])
    expect(wf.some((e) => e.label === 'WF_APPROVAL' && e.target?.objectId === 'P4310')).toBe(true)
    expect(wf.some((e) => e.target?.objectId === 'R43500')).toBe(true)
    expect(wf.some((e) => e.target?.objectId === 'B4300130')).toBe(true)
    expect(wf.some((e) => e.kind === 'notification' && e.detail === 'workflow-task')).toBe(true)

    const nonWf = effectsOf('data_request', {
      name: 'DR_NO_TASKS',
      tasks: [{ orchestrationName: 'ORCH_SHOULD_IGNORE' }],
    })
    expect(edges(nonWf)).toEqual([])

    const explicitWfTasks = effectsOf('data_request', {
      name: 'DR_WITH_WF_TASKS',
      workflowTasks: [{ name: 'SubTask', orchestrationName: 'ORCH_SUB' }],
    })
    expect(edges(explicitWfTasks)).toEqual([
      {
        udoType: 'ORCH',
        omwObjectName: 'ORCH_SUB',
        componentId: 'orchestration',
        reason: 'step',
        requiresResolution: true,
      },
    ])
    expect(explicitWfTasks.find((e) => e.edge)?.label).toBe('SubTask')
  })

  it('normalizes exceptionProcessType="NONE" with empty target, flags root Groovy output scripts, and tracks root scheduleUDOName', () => {
    const absentNone = effectsOf('orchestration', {
      name: 'ORCH_CLEAN',
      exceptionProcessType: 'none',
      exceptionProcess: '',
      orchestrationSteps: [{ type: 'DataRequest', name: 'DR_1' }],
    })
    expect(absentNone.some((e) => e.kind === 'unverified')).toBe(false)

    const noneWithObj = effectsOf('orchestration', {
      name: 'ORCH_OBJ_NONE',
      exceptionProcessType: 'NONE',
      exceptionProcess: { omwObjectName: '' },
      orchestrationSteps: [{ type: 'DataRequest', name: 'DR_1' }],
    })
    expect(noneWithObj.some((e) => e.kind === 'unverified')).toBe(false)

    const noneWithTarget = effectsOf('orchestration', {
      name: 'ORCH_TARGET_NONE',
      exceptionProcessType: 'NONE',
      exceptionProcess: 'ORCH_FALLBACK',
      orchestrationSteps: [{ type: 'DataRequest', name: 'DR_1' }],
    })
    expect(edges(noneWithTarget)).toEqual([
      {
        udoType: 'ORCH',
        omwObjectName: 'ORCH_FALLBACK',
        componentId: 'orchestration',
        reason: 'exception-process',
        requiresResolution: true,
      },
    ])

    const noneWithObjTarget = effectsOf('orchestration', {
      name: 'ORCH_OBJ_TARGET_NONE',
      exceptionProcessType: 'NONE',
      exceptionProcess: { omwObjectName: 'ORCH_OBJ_FALLBACK' },
      orchestrationSteps: [{ type: 'DataRequest', name: 'DR_1' }],
    })
    expect(edges(noneWithObjTarget)).toEqual([
      {
        udoType: 'ORCH',
        omwObjectName: 'ORCH_OBJ_FALLBACK',
        componentId: 'orchestration',
        reason: 'exception-process',
        requiresResolution: true,
      },
    ])

    for (const key of ['outputGroovyScript', 'groovyScript', 'customOutputScript'] as const) {
      const groovy = effectsOf('orchestration', {
        name: 'ORCH_GROOVY',
        [key]: 'return [ok: true]',
        orchestrationSteps: [],
      })
      expect(groovy).toContainEqual({
        kind: unknown,
        label: 'ORCH_GROOVY',
        detail: 'Opaque root output Groovy script',
        target: undefined,
      })
    }

    for (const key of ['scheduleUDOName', 'scheduleName'] as const) {
      const sched = effectsOf('orchestration', {
        name: 'ORCH_SCHED',
        [key]: 'SCH_HOURLY',
        orchestrationSteps: [],
      })
      expect(edges(sched)).toEqual([
        {
          udoType: 'SCHEDULE',
          omwObjectName: 'SCH_HOURLY',
          componentId: 'schedule',
          reason: 'step',
          requiresResolution: false,
        },
      ])
    }
  })
})
