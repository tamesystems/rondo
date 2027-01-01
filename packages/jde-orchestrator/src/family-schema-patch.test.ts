import * as fc from 'fast-check'
import { describe, expect, expectTypeOf, it } from 'vite-plus/test'
import {
  applyComponentPatches,
  applyWirePatch,
  applyWirePatches,
  buildFieldPatches,
  buildHeaderPatches,
  diffComponentDocuments,
  diffComponentToPatches,
  diffOrchestrationDocuments,
  diffOrchestrationToPatches,
  diffWireTrees,
  extractKeptAsSavedEntries,
  formatWirePath,
  getFamilySchema,
  isWirePathKnown,
  isWirePathEditable,
  isWirePathVerified,
  openDomainToString,
  parseOpenDomain,
  parseOrchestrationMetadata,
  readSchemaField,
  readWirePath,
  serializeComponentDocument,
  serializeOrchestrationMetadata,
  STUDIO_FAMILY_SCHEMAS,
  UNVERIFIED_WIRE_SPELLINGS,
  viewComponentDocument,
  type ComponentCodecDocument,
  type FamilyFieldSpec,
  type FormRequestDoc,
  type LogicExtensionDoc,
  type StudioComponentId,
  type WirePathSegment,
} from './index.ts'

type Row = Record<string, unknown>
type Sample = readonly [StudioComponentId, Row]
const forms = Array.from({ length: 3 }, (_, i) => ({
  type: 'formRequest',
  appOID: 'P0' + i + '_W0' + i,
  formMode: 'A',
  bypassER: false,
  formTitle: 'Screen ' + i,
  formActions: Array.from({ length: i === 0 ? 4 : 3 }, (_, j) => ({
    ...(j % 2
      ? { controlID: '0' + j, action: 'DoAction' }
      : { controlId: '0' + j, command: 'SetControlValue' }),
    value: 'old',
    title: 'Field',
    input: 'input',
    mappedTo: 'variable',
    type: 'String',
    opaque: { order: j },
  })),
}))
const table = {
  type: 'tableIO',
  lineNumber: 2,
  title: 'Write',
  parameters: {
    operation: 'Insert',
    name: 'F55',
    where: [{ field: 'K', object: { dict: 'Item' } }],
    output: [{ param: 'P', object: { value: 'Status' } }],
  },
  vendor: true,
}
const statements = [
  {
    type: 'assign',
    lineNumber: 1,
    title: 'Init',
    parameters: { target: { dict: 'ID' }, source: { value: '0' } },
  },
  table,
  {
    type: 'if',
    lineNumber: 3,
    parameters: { condition: { operation: '>' }, if: { statements: [] }, else: { statements: [] } },
  },
  { type: 'while', lineNumber: 4, parameters: { condition: { operation: '<' }, statements: [] } },
  { type: 'bsfn', lineNumber: 5, parameters: { templateName: 'B55', name: 'Begin' } },
  { type: 'error', lineNumber: 6, title: 'Failed', description: 'Error', parameters: {} },
]
const lexDefinition = JSON.stringify(
  { structure: [{ dict: 'Item', type: 'String', ioType: 'IN' }], statements, opaque: [1, null] },
  null,
  2,
)
const lexPath = [{ jsonKey: 'lexDefinition' }, 'statements'] as const
const nativeForm = { serviceRequestSteps: forms }
const data = {
  targetName: 'F55',
  targetType: 'table',
  maxPageSize: '500',
  dataServiceType: 'BROWSE',
  returnControlIDs: 'K|Q',
  query: {
    condition: [
      { controlId: 'K', operator: 'EQUAL', value: [{ content: 'A', specialValueId: 'LITERAL' }] },
    ],
  },
}
const branch = {
  stepId: 5,
  type: 'Rule',
  name: 'Check',
  continueOnError: null,
  trueActions: [{ stepId: 7, type: 'Notification' }],
  falseActions: [],
}
const dates = {
  name: 'OrderDate',
  type: 'Date - MM/dd/yyyy',
  required: null,
  defaultValue: '',
  dateFormat: 'MM/dd/yyyy',
}
const mapping = { input: 'OrderDate', output: 'DateParam' }
const orch = {
  version: 'v3',
  inputTypes: [dates, { name: 'Flag', type: 'Boolean', required: false }],
  orchestrationSteps: [
    branch,
    { stepId: 8, type: 'ServiceRequest', subType: 'DATA_REQUEST', transformations: [mapping] },
  ],
}
const subtypes = [
  'FORM_REQUEST',
  'DATA_REQUEST',
  'CUSTOM',
  'CONNECTOR',
  'MESSAGE',
  'REPORT',
  'WATCHLISTS',
  'ATTACHMENTS',
]

function service(id: StudioComponentId, type: string, content: Row): Sample {
  return [id, { serviceRequestSteps: [{ type, ...content }] }]
}
function sample(id: StudioComponentId, raw: Row): Sample {
  return [id, raw]
}

// Synthetic Tools 9.2.26.2 layouts only. No customer data or live calls.
const corpus: Sample[] = [
  ['orchestration', orch],
  [
    'orchestration',
    {
      version: 'v2',
      inputs: [dates],
      steps: [
        { id: 'a', type: 'Rule', transformations: [{ input: 'MCU', mapFrom: 'BranchPlant' }] },
      ],
      outputMappings: [{ alias: 'ID', returnControlID: '001' }],
    },
  ],
  [
    'orchestration',
    {
      inputTypes: [{ type: 'Array', name: 'Rows', children: [dates], defaultRows: [{ ID: 0 }] }],
      variableTypes: [{ name: 'X' }],
    },
  ],
  [
    'orchestration',
    {
      fileInput: { fileList: [{ fileNamePattern: '*.csv', required: false }] },
      fileOutput: { isZipOutput: false, orchOutputFiles: [{ name: 'file' }] },
    },
  ],
  [
    'orchestration',
    {
      name: 'Legacy',
      productCode: '00',
      category: 'IM',
      stateful: false,
      outputs: [{ name: 'Out', source: 'A', type: 'String' }],
      steps: [{ type: 'Pause', retryCount: 0 }],
    },
  ],
  [
    'orchestration',
    {
      orchestrationSteps: [
        { type: 'Rule', trueActions: [branch], falseActions: [{ type: 'LogicExtension' }] },
      ],
      assertions: [{}],
      scheduleInput: {},
    },
  ],
  ...subtypes.map((subType) =>
    sample('orchestration', {
      orchestrationSteps: [
        { type: 'ServiceRequest', subType, omwObjectName: 'SREQ_1', transformations: [mapping] },
      ],
    }),
  ),
  ['form_request', nativeForm],
  [
    'form_request',
    {
      application: 'P01',
      formName: 'W01',
      formActions: [{ controlId: '01', command: 'DoAction' }],
    },
  ],
  service('form_request', 'formRequest', {
    appOID: 'P1_W1',
    version: 'V1',
    formActions: [{ controlID: '1', command: 'DoAction' }],
  }),
  service('data_request', 'dataRequest', { dataRequest: data }),
  service('data_request', 'dataRequest', {
    dataRequest: {
      ...data,
      dataServiceType: 'AGGREGATION',
      aggregation: { aggregations: [{ column: 'Q', aggregation: 'SUM' }] },
    },
  }),
  service('data_request', 'dataRequest', {
    dataRequest: {
      targetName: 'V1',
      pageSize: 0,
      query: { complexQuery: [{ query: data.query }, { query: data.query }] },
    },
  }),
  [
    'data_request',
    {
      tableName: 'F1',
      filters: [{ column: 'K', value: 'A' }],
      returnFields: [{ name: 'K', alias: 'Key' }],
    },
  ],
  [
    'rule',
    {
      matchType: 'MATCH_ALL',
      conditions: [
        { value1: { value: 'X' }, value2: { value: '1', literalValue: true }, operator: '=' },
      ],
    },
  ],
  ['rule', { matchType: 'matchAny', conditions: [{ left: 'X', right: '2', operator: '>' }] }],
  ['rule', { customGroovy: true, scriptLanguage: 'Groovy', groovyMethod: 'return true' }],
  ...['ORCH', 'REST', 'OpenAPI', 'FTP', 'DB'].map((connectionType) =>
    service('connector', 'connectorRequest', {
      connectorRequest: {
        connectionType,
        connectionKey: 'C',
        endpoint: 'test',
        jsoncontentBody: '{}',
      },
    }),
  ),
  ['connector', { connectorType: 'rest', uri: 'test' }],
  service('custom_request', 'customServiceRequest', {
    scriptLanguage: 'Groovy',
    groovyMethod: 'return 0',
  }),
  service('custom_request', 'customServiceRequest', {
    objectName: 'B55',
    functionName: 'Fn',
    dataStructureName: 'D55',
  }),
  ['custom_request', { scriptType: 'java', className: 'Class' }],
  service('message', 'messageRequest', {
    messageRequest: {
      messageDetails: {
        send_message_ext: {
          subject: 'Subject',
          message_text: 'Hi',
          shortcut: { application: 'P1' },
        },
      },
    },
  }),
  ['message', { subject: 'Mail', body: 'Body' }],
  ['notification', { messageSubject: 'Check', messageBody: 'Body', oncePerSubscriber: false }],
  ['notification', { subject: 'Legacy', body: 'Hi', shortcut: { appId: 'P1' } }],
  ['logic_extension', { lexDefinition }],
  ...['Insert', 'Update', 'Delete', 'FetchSingle', 'Select', 'Vendor Upsert'].map((operation) =>
    sample('logic_extension', {
      lexDefinition: JSON.stringify({ statements: [{ ...table, parameters: { operation } }] }),
    }),
  ),
  [
    'logic_extension',
    {
      statements: [{ id: 's', kind: 'table_io', operation: 'FetchNext', targetName: 'F1' }],
      parameters: [{ name: 'Item', ioType: 'O' }],
    },
  ],
  service('report', 'launchUBERequest', { launchUBERequest: { reportName: 'R55' } }),
  ['report', { ubeName: 'R55', version: 'V1' }],
  ...['INSERT', 'UPDATE', 'DELETE', 'SELECT'].map((crudOp) =>
    service('attachment_request', 'attachments', {
      blobTable: true,
      blobTableDetails: { crudOp, tableName: 'F55', fileName: 'file', blobColumnAlias: 'DATA' },
    }),
  ),
  service('attachment_request', 'attachments', { action: 'list', moKey: '0', moStructure: 'GT1' }),
  ['attachment_request', { structureName: 'GT2', action: 'get' }],
  service('watchlist_request', 'watchlistRequest', {
    watchlistRequest: { watchlistObjectName: 'WL1', forceUpdate: false },
  }),
  ['watchlist_request', { watchlistName: 'WL2' }],
  ['schedule', { interval: 15, intervalType: 'Minutes' }],
  ['schedule', { cron: 'old' }],
  ['schedule', { cronString: 'new' }],
  ['schedule', { cronString: 'new', cron: 'old' }],
  ['schedule', { cronEnabled: false, cronString: '', intervalMinutes: 0 }],
  ['cross_reference', { inputKeys: ['MCU'], outputKeys: ['Plant'], outbound: false }],
  ['cross_reference', { mappings: [{ input: 'A', output: 'B' }] }],
  ['whitelist', { inputKeys: ['A'] }],
  ['whitelist', { entries: ['A', 'B'] }],
  ['workflow', { workflowName: 'Test', tasks: { start: {} }, status: 'Active' }],
  ['widget', { widgetType: 'Gauge', refreshIntervalSeconds: 0 }],
  ['connection', { uri: 'local', connectionType: 'REST' }],
  ['jet_development', { application: 'P55', entryPoint: 'index.html' }],
]

const extension = fc.oneof(
  fc.jsonValue(),
  fc.constant(null),
  fc.constant(''),
  fc.boolean(),
  fc.array(fc.jsonValue(), { maxLength: 3 }),
)

function assertIdentity(id: StudioComponentId, raw: Row): void {
  const doc = viewComponentDocument(id, raw, 'Fallback')
  expect(diffComponentToPatches(doc), id).toEqual([])
  const first = serializeComponentDocument(doc)
  expect(diffWireTrees(raw, first), id).toEqual([])
  expect(JSON.stringify(first)).toBe(JSON.stringify(raw))
}

describe('original to first serialization', () => {
  it('covers exactly 68 synthetic shapes across 19 families', () => {
    expect(corpus).toHaveLength(68)
    expect(new Set(corpus.map(([id]) => id))).toEqual(new Set(Object.keys(STUDIO_FAMILY_SCHEMAS)))
    for (const [id, raw] of corpus) {
      assertIdentity(id, raw)
    }
  })
  it('preserves arbitrary vendor trees, falsy values and absent containers on every sample', async () => {
    await fc.assert(
      fc.property(extension, fc.boolean(), (vendor, flag) => {
        for (const [id, raw] of corpus) {
          assertIdentity(id, {
            ...raw,
            shortDesc: '',
            description: 'Long',
            vendor,
            flags: [flag, false, 0, null, '', vendor],
          })
        }
      }),
      { numRuns: 12 },
    )
    for (const id of Object.keys(STUDIO_FAMILY_SCHEMAS) as StudioComponentId[]) {
      assertIdentity(id, {})
    }
  })
  it('keeps incomplete records, mixed aliases and null row fields intact', async () => {
    assertIdentity('form_request', {
      serviceRequestSteps: [{ appOID: 'APP_FORM' }],
      formMode: 'old',
    })
    assertIdentity('data_request', {
      serviceRequestSteps: [
        {
          dataRequest: {
            returnControlIDs: 'K|Q',
            aggregation: { aggregations: [{ name: 'K', aggregation: 'SUM' }] },
            query: { condition: [{ controlId: 'K', column: 'K2' }, { column: 'K2' }] },
          },
        },
      ],
    })
    assertIdentity('orchestration', { orchestrationSteps: false, steps: [{ type: 'Rule' }] })
    await fc.assert(
      fc.property(extension, (value) => {
        assertIdentity('logic_extension', {
          lexDefinition: JSON.stringify({
            statements: [{ type: value, title: value, parameters: { source: value } }, null, table],
          }),
        })
        assertIdentity('form_request', {
          serviceRequestSteps: [
            {
              appOID: 'P1_W1',
              version: value,
              formActions: [{ controlId: value, command: value }, value],
            },
          ],
        })
        assertIdentity('orchestration', {
          inputs: [value, { ...dates, required: value }],
          steps: [
            { stepId: value, type: value, transformations: [value, mapping], trueActions: [value] },
          ],
        })
      }),
    )
  })
  it('has no invented wire values in incomplete views', () => {
    const required: Partial<Record<StudioComponentId, string[]>> = {
      form_request: ['version'],
      report: ['reportVersion'],
      connector: ['httpMethod', 'connectorType'],
      connection: ['connectionType'],
      cross_reference: ['crossReferenceType'],
      widget: ['widgetType'],
      custom_request: ['scriptType'],
    }
    for (const [id, fields] of Object.entries(required)) {
      const view = viewComponentDocument(id as StudioComponentId, { name: 'Only' })
      for (const key of fields) {
        expect(view).toHaveProperty(
          key,
          ['connectorType', 'scriptType'].includes(key) ? undefined : '',
        )
      }
    }
    const doc = viewComponentDocument('logic_extension', {
      statements: [{ kind: 'table_io' }, { kind: 'assignment' }, { kind: 'business_function' }],
    }) as LogicExtensionDoc
    expect(doc.statements).toMatchObject([
      { table: '', operation: '' },
      { target: '', expression: '' },
      { bfnName: '', functionName: '' },
    ])
  })
})

function editsFor(field: FamilyFieldSpec, token: string): [unknown, unknown] {
  if (field.codec === 'boolean') {
    return [false, true]
  }
  if (field.codec === 'number') {
    return [0, token.length + 1]
  }
  if (field.codec === 'string-array') {
    return [['original'], [token]]
  }
  return ['original', token]
}

function checkLeaf(id: StudioComponentId, field: FamilyFieldSpec, token: string): void {
  const [previous, next] = editsFor(field, token)
  const path = field.paths[0]!
  const raw = applyWirePatch(
    { name: 'Header', opaque: { value: 0 } },
    { op: 'set', path, value: previous },
  )
  const doc = viewComponentDocument(id, raw)
  let edit: ComponentCodecDocument = { ...doc, [field.id]: next }
  if (doc.kind === 'orchestration' && !['name', 'description'].includes(field.id)) {
    edit = { ...doc, document: { ...doc.document, [field.id]: next } }
  }
  const diffs = diffWireTrees(raw, serializeComponentDocument(edit))
  const expected = field.codec === 'string-array' ? [...path, 0] : path
  expect(
    diffs.map((d) => d.segments),
    id + '.' + field.id,
  ).toEqual([expected])
  expect(diffs[0]?.after).toEqual(Array.isArray(next) ? next[0] : next)
}

describe('schema leaf locality', () => {
  it('edits each projected scalar and string-list field across all 19 schemas', async () => {
    await fc.assert(
      fc.property(fc.stringMatching(/^Edit[A-Za-z0-9]{1,9}$/), (token) => {
        for (const schema of Object.values(STUDIO_FAMILY_SCHEMAS)) {
          for (const field of schema.fields) {
            if (!['array', 'json-string', 'record'].includes(field.codec)) {
              checkLeaf(schema.componentId, field, token)
            }
          }
        }
      }),
      { numRuns: 8 },
    )
  })
  it('edits nested rows without disturbing siblings, aliases or vendor fields', async () => {
    const cases: [StudioComponentId, Row, (string | number)[], string][] = [
      [
        'form_request',
        nativeForm,
        ['forms', 1, 'actions', 2, 'value'],
        'serviceRequestSteps[1].formActions[2].value',
      ],
      [
        'form_request',
        nativeForm,
        ['actions', 1, 'command'],
        'serviceRequestSteps[0].formActions[1].action',
      ],
      [
        'form_request',
        nativeForm,
        ['forms', 0, 'actions', 2, 'controlId'],
        'serviceRequestSteps[0].formActions[2].controlId',
      ],
      [
        'rule',
        { conditions: [{ value1: { value: 'A' }, value2: { value: 'B', opaque: 1 } }] },
        ['conditions', 0, 'right'],
        'conditions[0].value2.value',
      ],
      [
        'cross_reference',
        { mappings: [{ input: 'A', output: 'B' }] },
        ['mappings', 0, 'outputValue'],
        'mappings[0].output',
      ],
      [
        'data_request',
        { serviceRequestSteps: [{ dataRequest: data }] },
        ['filters', 0, 'value'],
        'serviceRequestSteps[0].dataRequest.query.condition[0].value[0].content',
      ],
      [
        'data_request',
        {
          serviceRequestSteps: [
            {
              dataRequest: {
                ...data,
                aggregation: { aggregations: [{ aggregation: 'SUM', column: 'X' }] },
              },
            },
          ],
        },
        ['returnFields', 0, 'aggregate'],
        'serviceRequestSteps[0].dataRequest.aggregation.aggregations[0].aggregation',
      ],
      ['orchestration', orch, ['document', 'inputs', 0, 'name'], 'inputTypes[0].name'],
      [
        'orchestration',
        orch,
        ['document', 'steps', 1, 'transformations', 0, 'source'],
        'orchestrationSteps[1].transformations[0].input',
      ],
      [
        'orchestration',
        orch,
        ['document', 'steps', 0, 'trueActions', 0, 'description'],
        'orchestrationSteps[0].trueActions[0].description',
      ],
      [
        'orchestration',
        { outputMappings: [{ name: 'Result', returnControlID: '1' }] },
        ['document', 'outputs', 0, 'source'],
        'outputMappings[0].returnControlID',
      ],
    ]
    await fc.assert(
      fc.property(fc.stringMatching(/^V[A-Za-z0-9]{1,6}$/), (value) => {
        for (const [id, raw, path, expected] of cases) {
          const doc = viewComponentDocument(id, raw)
          const next = applyWirePatch(
            { ...doc },
            { op: 'set', path, value },
          ) as unknown as ComponentCodecDocument
          const diffs = diffComponentDocuments(doc, next)
          expect(
            diffs.map((d) => d.path),
            expected,
          ).toEqual([expected])
          expect(diffs[0]?.after).toBe(value)
        }
      }),
    )
  })
  it('creates native forms, queries and media requests only on an explicit edit', () => {
    const form = viewComponentDocument('form_request', {}) as FormRequestDoc
    expect(serializeComponentDocument({ ...form, application: 'P1', formName: 'W1' })).toEqual({
      serviceRequestSteps: [{ type: 'formRequest', appOID: 'P1_W1' }],
    })
    const query = viewComponentDocument('data_request', {})
    const attachment = viewComponentDocument('attachment_request', {})
    if (query.kind !== 'data_request' || attachment.kind !== 'attachment_request') {
      throw new Error('wrong family')
    }
    const wire = serializeComponentDocument({
      ...query,
      filters: [{ column: 'K', operator: 'EQUAL', value: 'A', extra: {} }],
    })
    expect(wire).toMatchObject({
      serviceRequestSteps: [
        {
          type: 'dataRequest',
          dataRequest: {
            query: {
              complexQuery: [
                {
                  query: {
                    condition: [{ controlId: 'K', operator: 'EQUAL', value: [{ content: 'A' }] }],
                  },
                },
              ],
            },
          },
        },
      ],
    })
    expect(
      serializeComponentDocument({ ...attachment, structureName: 'GT1', action: 'list' }),
    ).toEqual({
      serviceRequestSteps: [{ type: 'attachments', moStructure: 'GT1', action: 'list' }],
    })
  })
  it('seeds only new native containers and keeps header aliases separate', () => {
    const report = getFamilySchema('report')
    expect(applyWirePatches({}, buildFieldPatches(report, {}, 'reportName', 'R55'))).toEqual({
      serviceRequestSteps: [{ type: 'launchUBERequest', launchUBERequest: { reportName: 'R55' } }],
    })
    const existing = { serviceRequestSteps: [{ launchUBERequest: { reportName: 'R1' } }] }
    expect(buildFieldPatches(report, existing, 'reportName', 'R55')).toHaveLength(1)
    expect(readSchemaField(report, existing, 'reportName')).toBe('R1')
    const header = { shortDesc: 'Short', description: 'Never overwrite' }
    expect(buildHeaderPatches(header, 'Fallback', 'New', 'Fallback')).toEqual([
      { op: 'set', path: ['shortDesc'], value: 'New' },
    ])
  })
})

describe('native statement patches', () => {
  it.each([
    ['Insert', 'insert'],
    ['Update', 'update'],
    ['Delete', 'delete'],
    ['FetchNext', 'fetchNext'],
    ['FetchSingle', 'fetchSingle'],
    ['Select', 'select'],
    ['Vendor MERGE ', 'Vendor MERGE '],
  ])('reads %s without coercion', (operation, expected) => {
    const raw = {
      lexDefinition: JSON.stringify({ statements: [{ ...table, parameters: { operation } }] }),
    }
    const doc = viewComponentDocument('logic_extension', raw) as LogicExtensionDoc
    expect(doc.statements[0]).toMatchObject({
      operation: expected,
      table: '',
      operationValue: { kind: operation.startsWith('Vendor') ? 'raw' : 'known', value: expected },
    })
    expect(serializeComponentDocument(doc)).toEqual(raw)
  })
  it('uses the original statement-level alias when parameters contain only vendor data', () => {
    const raw = {
      lexDefinition: JSON.stringify({
        statements: [
          { type: 'tableIO', targetName: 'F1', operation: 'Delete', parameters: { vendor: false } },
        ],
      }),
    }
    const doc = viewComponentDocument('logic_extension', raw) as LogicExtensionDoc
    const statement = doc.statements[0]!
    if (statement.kind !== 'table_io') {
      throw new Error('expected table I/O')
    }
    expect(
      diffComponentToPatches({
        ...doc,
        statements: [{ ...statement, operationValue: { kind: 'known', value: 'update' } }],
      }),
    ).toEqual([{ op: 'set', path: [...lexPath, 0, 'operation'], value: 'update' }])
    expect(diffComponentToPatches({ ...doc, statements: [{ ...statement, table: 'F2' }] })).toEqual(
      [{ op: 'set', path: [...lexPath, 0, 'targetName'], value: 'F2' }],
    )
  })
  it('deletes one native statement without re-encoding any sibling as a view', () => {
    const doc = viewComponentDocument('logic_extension', { lexDefinition }) as LogicExtensionDoc
    const next = { ...doc, statements: doc.statements.filter((_, i) => i !== 3) }
    expect(diffComponentToPatches(next)).toEqual([{ op: 'delete', path: lexPath, index: 3 }])
    const wire = serializeComponentDocument(next)
    expect(readWirePath(wire, lexPath).value).toStrictEqual(statements.filter((_, i) => i !== 3))
    expect(readWirePath(wire, [...lexPath, 1]).value).toStrictEqual(table)
  })
  it('moves and inserts native rows without leaking local identity', () => {
    const doc = viewComponentDocument('logic_extension', { lexDefinition }) as LogicExtensionDoc
    const moved = {
      ...doc,
      statements: [doc.statements[1]!, doc.statements[0]!, ...doc.statements.slice(2)],
    }
    expect(diffComponentToPatches(moved)).toEqual([
      { op: 'move', path: lexPath, fromIndex: 1, toIndex: 0 },
    ])
    const added: LogicExtensionDoc = {
      ...doc,
      statements: [
        {
          kind: 'table_io',
          id: 'draft',
          table: 'F1',
          operation: 'insert',
          where: [],
          mappings: [],
          extra: {},
        },
        ...doc.statements,
      ],
    }
    expect(diffComponentToPatches(added)).toEqual([
      {
        op: 'insert',
        path: lexPath,
        index: 0,
        value: { type: 'tableIO', parameters: { name: 'F1', operation: 'insert' } },
      },
    ])
  })
  it('edits native parameters, objects and mapping aliases one leaf at a time', async () => {
    const cases: [(string | number)[], (string | number)[]][] = [
      [
        ['statements', 1, 'operation'],
        ['statements', 1, 'parameters', 'operation'],
      ],
      [
        ['statements', 1, 'table'],
        ['statements', 1, 'parameters', 'name'],
      ],
      [
        ['statements', 1, 'label'],
        ['statements', 1, 'title'],
      ],
      [
        ['statements', 1, 'mappings', 0, 'variable'],
        ['statements', 1, 'parameters', 'output', 0, 'object', 'value'],
      ],
      [
        ['statements', 0, 'expression'],
        ['statements', 0, 'parameters', 'source', 'value'],
      ],
      [
        ['statements', 2, 'condition'],
        ['statements', 2, 'parameters', 'condition', 'operation'],
      ],
      [
        ['statements', 4, 'functionName'],
        ['statements', 4, 'parameters', 'name'],
      ],
      [
        ['parameters', 0, 'name'],
        ['structure', 0, 'dict'],
      ],
    ]
    await fc.assert(
      fc.property(fc.stringMatching(/^X[0-9]+$/), (value) => {
        for (const [path, wire] of cases) {
          const doc = viewComponentDocument('logic_extension', { lexDefinition })
          const edited = applyWirePatch(
            { ...doc },
            { op: 'set', path, value },
          ) as unknown as LogicExtensionDoc
          expect(diffComponentToPatches(edited)).toEqual([
            { op: 'set', path: [{ jsonKey: 'lexDefinition' }, ...wire], value },
          ])
          const after = readWirePath(serializeComponentDocument(edited), [
            { jsonKey: 'lexDefinition' },
          ]).value
          expect(diffWireTrees(JSON.parse(lexDefinition), after).map((d) => d.segments)).toEqual([
            wire,
          ])
        }
      }),
      { numRuns: 12 },
    )
  })
})

describe('alias and clearing regressions', () => {
  it('merges independent flat and step edits, including clears and actions', () => {
    const doc = viewComponentDocument('form_request', nativeForm) as FormRequestDoc
    const edited = {
      ...doc,
      formMode: undefined,
      application: 'P99',
      actions: doc.actions.map((a, i) => (i === 0 ? { ...a, command: 'Edited' } : a)),
      forms: doc.forms!.map((form, i) =>
        i === 0
          ? {
              ...form,
              formName: 'W99',
              actions: form.actions.map((a, j) => (j === 0 ? { ...a, value: 'New' } : a)),
            }
          : form,
      ),
    }
    expect(diffComponentToPatches(edited)).toContainEqual({
      op: 'clear',
      path: ['serviceRequestSteps', 0, 'formMode'],
    })
    const wire = serializeComponentDocument(edited)
    const first = forms[0]!
    const { formMode: _mode, ...rest } = first
    expect(wire.serviceRequestSteps).toStrictEqual([
      {
        ...rest,
        appOID: 'P99_W99',
        formActions: [
          { ...first.formActions[0], command: 'Edited', value: 'New' },
          ...first.formActions.slice(1),
        ],
      },
      ...forms.slice(1),
    ])
  })
  it.each([{ cron: 'old' }, { cronString: 'old' }, { cron: 'old', cronString: 'preferred' }])(
    'updates and clears cron aliases in %o',
    (raw) => {
      const doc = viewComponentDocument('schedule', raw)
      if (doc.kind !== 'schedule') {
        throw new Error('wrong family')
      }
      const updated = { ...doc, cronString: 'new' }
      expect(serializeComponentDocument(updated)).toEqual(
        'cronString' in raw ? { cronString: 'new' } : { cron: 'new' },
      )
      expect(serializeComponentDocument({ ...doc, cronString: undefined })).toStrictEqual({})
      expect(
        diffComponentToPatches({ ...doc, cronString: undefined }).every((p) => p.op === 'clear'),
      ).toBe(true)
    },
  )
  it('removes every optional schedule field including false, zero and empty strings', () => {
    const raw = {
      interval: 0,
      intervalType: 'Minutes',
      intervalMinutes: 0,
      cronEnabled: false,
      cronString: '',
      orchestrationName: '',
    }
    const doc = viewComponentDocument('schedule', raw)
    for (const key of Object.keys(raw)) {
      expect(diffComponentToPatches({ ...doc, [key]: undefined })).toEqual([
        { op: 'clear', path: [key] },
      ])
    }
  })
})

const parse = (raw: Row) => parseOrchestrationMetadata(raw, { omwObjectName: 'ORC_1' })
describe('orchestration wire fidelity', () => {
  it('preserves nulls and numeric IDs but omits absent lists and synthetic IDs on insert', () => {
    for (const required of [true, false]) {
      const raw = { ...orch, requireStepId: required }
      const doc = parse(raw)
      expect(diffOrchestrationToPatches(doc)).toEqual([])
      const added = {
        id: 'draft_step_1',
        name: 'New',
        type: 'DataRequest' as const,
        transformations: [{ source: 'ItemNumber', target: 'F4101.LITM', extra: {} }],
        extra: {},
        trueActions: [],
        falseActions: [],
      }
      const wire = serializeOrchestrationMetadata({ ...doc, steps: [...doc.steps, added] })
      expect(wire).toStrictEqual({
        ...raw,
        orchestrationSteps: [
          ...raw.orchestrationSteps,
          {
            ...(required ? { stepId: 9 } : {}),
            type: 'ServiceRequest',
            subType: 'DATA_REQUEST',
            name: 'New',
            transformations: [{ input: 'ItemNumber', output: 'F4101.LITM' }],
          },
        ],
      })
    }
  })
  it('clears optional booleans and emits no shadow flags', () => {
    const raw = {
      inputs: [{ ...dates, required: true, vendor: 0 }],
      steps: [{ ...branch, continueOnError: false, vendor: false }],
    }
    const doc = parse(raw)
    expect(doc.steps[0]?.extra).toEqual({ vendor: false })
    expect(doc.inputs[0]?.extra).toEqual({ dateFormat: dates.dateFormat, vendor: 0 })
    const next = {
      ...doc,
      steps: doc.steps.map((s) => ({ ...s, continueOnError: undefined })),
      inputs: doc.inputs.map((i) => ({ ...i, required: undefined })),
    }
    expect(diffOrchestrationToPatches(next)).toEqual([
      { op: 'clear', path: ['inputs', 0, 'required'] },
      { op: 'clear', path: ['steps', 0, 'continueOnError'] },
    ])
    expect(diffWireTrees(raw, serializeOrchestrationMetadata(next)).map((d) => d.kind)).toEqual([
      'removed',
      'removed',
    ])
  })
  it('preserves source and target direction across native and legacy spellings', () => {
    const transformations = [
      mapping,
      { input: 'MCU', mapFrom: 'BranchPlant' },
      { input: 'MCU2', value: 'BranchPlant' },
    ]
    const doc = parse({ steps: [{ type: 'Rule', transformations }] })
    expect(doc.steps[0]?.transformations).toMatchObject([
      { source: 'OrderDate', target: 'DateParam', extra: {} },
      { source: 'BranchPlant', target: 'MCU', extra: {} },
      { source: 'BranchPlant', target: 'MCU2', extra: {} },
    ])
    const next = {
      ...doc,
      steps: doc.steps.map((step) => ({
        ...step,
        transformations: step.transformations.map((t) => ({ ...t, source: 'New' })),
      })),
    }
    expect(serializeOrchestrationMetadata(next)).toEqual({
      steps: [
        {
          type: 'Rule',
          transformations: [
            { ...mapping, input: 'New' },
            { input: 'MCU', mapFrom: 'New' },
            { input: 'MCU2', value: 'New' },
          ],
        },
      ],
    })
  })
  it('reports exact opaque array leaves and suppresses phantom display changes', () => {
    const raw = {
      ...orch,
      fileInput: { fileList: [{ fileNamePattern: '*.csv' }] },
      fileOutput: { isZipOutput: false },
    }
    const doc = parse(raw)
    const after = parse({
      ...raw,
      fileInput: { fileList: [{ fileNamePattern: '*.txt' }] },
      fileOutput: { isZipOutput: true },
    })
    expect(diffOrchestrationDocuments(doc, after).map((d) => d.path)).toEqual([
      'wire.fileInput.fileList[0].fileNamePattern',
      'wire.fileOutput.isZipOutput',
    ])
    expect(diffOrchestrationDocuments(doc, { ...doc, lifecycle: 'shared' })).toEqual([])
    expect(
      diffOrchestrationDocuments(
        doc,
        parse({ ...raw, inputTypes: [{ ...dates, required: false }, orch.inputTypes[1]] }),
      ),
    ).toMatchObject([{ kind: 'changed', path: 'inputs.OrderDate.required' }])
  })
})

describe('read-only wire inspection', () => {
  it('keeps every section 8 item read-only, including actual array indices', () => {
    expect(UNVERIFIED_WIRE_SPELLINGS.map((s) => s.specSection)).toEqual([
      '3.1',
      '3.1',
      '3.1',
      '3.1',
      '3.1',
      '3.3',
      '3.2',
      '3.2',
      '3.6',
      '3.6',
      '3.7',
      '4.1',
      '4.2',
      '4.3',
      '4.5',
      '5.6',
      '5.6',
      '5.5',
      '5.5',
      '6.2',
      '6.3',
      '6.4',
      '6.5',
      '6.7',
      '6.10',
      '6.12',
    ])
    expect(new Set(UNVERIFIED_WIRE_SPELLINGS.map((s) => s.id)).size).toBe(26)
    for (const item of UNVERIFIED_WIRE_SPELLINGS) {
      expect(item.verified).toBe(false)
      expect(item.wirePaths.length).toBeGreaterThan(0)
      for (const spelling of item.wirePaths) {
        const path: WirePathSegment[] = spelling
          .split('.')
          .flatMap((key) => (key.endsWith('[]') ? [key.slice(0, -2), 0] : [key]))
        const snapshot = applyWirePatch({}, { op: 'set', path, value: false })
        expect(isWirePathVerified(item.componentId, spelling)).toBe(false)
        expect(isWirePathVerified(item.componentId, formatWirePath(path))).toBe(false)
        expect(extractKeptAsSavedEntries(item.componentId, snapshot), spelling).toContainEqual(
          expect.objectContaining({
            path: formatWirePath(path),
            reason: 'unverified-wire-spelling',
            specRef: item.specSection,
            value: false,
          }),
        )
      }
    }
  })
  it('finds opaque values inside known containers without exposing verified fields', () => {
    const kept = extractKeptAsSavedEntries('form_request', { ...nativeForm, vendor: [1, 2] })
    expect(kept).toContainEqual({
      path: 'vendor',
      key: 'vendor',
      value: [1, 2],
      reason: 'unmodeled',
    })
    expect(kept).toContainEqual(
      expect.objectContaining({
        path: 'serviceRequestSteps[1].formActions[0].opaque',
        reason: 'unmodeled',
      }),
    )
    expect(kept.some((entry) => entry.key === 'value')).toBe(false)
    expect(extractKeptAsSavedEntries('logic_extension', { lexDefinition })).toContainEqual(
      expect.objectContaining({ path: 'lexDefinition.statements[1].vendor' }),
    )
  })
})

describe('wire patch primitives', () => {
  it('clones without mutation and preserves untouched JSON text, even for inner no-ops', () => {
    const raw = { lexDefinition, items: [{ value: 1 }, null, 0] }
    const clone = applyWirePatches(raw, [])
    expect(clone.items).not.toBe(raw.items)
    expect(readWirePath(clone, ['items', 0]).value).not.toBe(raw.items[0])
    expect(
      applyWirePatch(raw, {
        op: 'set',
        path: [...lexPath, 1, 'parameters', 'operation'],
        value: 'Insert',
      }),
    ).toStrictEqual(raw)
    expect(applyWirePatch(raw, { op: 'clear', path: [...lexPath, 0, 'missing'] })).toStrictEqual(
      raw,
    )
    const next = applyWirePatches(raw, [
      { op: 'insert', path: ['items'], index: 1, value: false },
      { op: 'move', path: ['items'], fromIndex: 0, toIndex: 3 },
      { op: 'delete', path: ['items'], index: 1 },
    ])
    expect(next.items).toEqual([false, 0, { value: 1 }])
    expect(raw.items).toEqual([{ value: 1 }, null, 0])
    expect(readWirePath(raw, ['items', 1])).toEqual({ present: true, value: null })
    expect(readWirePath(raw, ['items', 4])).toEqual({ present: false, value: undefined })
    expect(() => applyWirePatch(raw, { op: 'delete', path: ['items'], index: -1 })).toThrow(
      RangeError,
    )
  })
  it('reads and reapplies explicit edits without silently normalizing unknown enum values', () => {
    expect(parseOpenDomain('', [])).toBeUndefined()
    expect(parseOpenDomain(null, [])).toBeUndefined()
    expect(parseOpenDomain('Other ', ['Insert'], true)).toEqual({ kind: 'raw', value: 'Other ' })
    expect(openDomainToString(parseOpenDomain('Insert', ['insert'], true))).toBe('insert')
    const doc = applyComponentPatches(
      'schedule',
      { cron: 'old' },
      [{ op: 'set', path: ['cron'], value: 'new' }],
      'S1',
    )
    expect(doc).toMatchObject({ name: 'S1', cronString: 'new' })
    expect(diffComponentToPatches(doc)).toEqual([])
  })
  it('distinguishes every falsy value and reports added and removed elements', async () => {
    const before = { a: [null, false, 0, '', {}], gone: 0 }
    const after = { a: [false, 0, '', null, {}, []], new: null }
    expect(diffWireTrees(before, after).map((d) => [d.path, d.kind])).toEqual([
      ['a[0]', 'changed'],
      ['a[1]', 'changed'],
      ['a[2]', 'changed'],
      ['a[3]', 'changed'],
      ['a[5]', 'added'],
      ['gone', 'removed'],
      ['new', 'added'],
    ])
    expect(diffWireTrees(after, before)[4]?.kind).toBe('removed')
    await fc.assert(
      fc.property(fc.jsonValue(), fc.jsonValue(), (a, b) => {
        expect(diffWireTrees(a, JSON.parse(JSON.stringify(a)))).toEqual([])
        expect(diffWireTrees(a, b).length === 0).toBe(JSON.stringify(a) === JSON.stringify(b))
      }),
    )
  })
})

describe('Logic Extension statement preservation', () => {
  const saved = { id: 'a', type: 'assign' }
  const branch = { id: 'i', type: 'if', parameters: { if: { statements: [] } } }
  const added = { id: 'new', kind: 'assignment', target: 'T', expression: 'X', extra: {} } as const
  const encoded = { type: 'assign', parameters: { target: { dict: 'T' }, source: { dict: 'X' } } }

  function native(rows: Row[]): LogicExtensionDoc {
    return viewComponentDocument('logic_extension', {
      lexDefinition: JSON.stringify({ statements: rows }),
    }) as LogicExtensionDoc
  }

  function ifRow(doc: LogicExtensionDoc, index: number) {
    const row = doc.statements[index]
    if (row?.kind !== 'if_else') {
      throw new Error('Expected an If statement')
    }
    return row
  }

  it('snapshots parent inserts before adding children during a move', () => {
    const doc = native([saved, branch])
    const next: LogicExtensionDoc = {
      ...doc,
      statements: [
        { ...ifRow(doc, 1), thenStatements: [doc.statements[0]!] },
        { kind: 'while_loop', id: 'loop', condition: '', bodyStatements: [added], extra: {} },
      ],
    }
    const patches = diffComponentToPatches(next)
    expect(patches.find((p) => p.op === 'insert')).toMatchObject({ value: { type: 'while' } })
    expect(patches.find((p) => p.op === 'insert')).not.toHaveProperty('value.parameters.statements')
    for (let replay = 0; replay < 2; replay++) {
      const wire = applyWirePatches(doc.rawSnapshot, patches)
      expect(readWirePath(wire, lexPath).value).toEqual([
        { ...branch, parameters: { if: { statements: [saved] } } },
        { type: 'while', parameters: { statements: [encoded] } },
      ])
    }
  })

  it.each([{}, { lineNumber: 1 }, { id: 'same' }])(
    'keeps vendor data with each occurrence when moving duplicate local identities %j',
    (identity) => {
      const a = { kind: 'assignment', target: 'A', vendor: 1, ...identity }
      const b = { kind: 'assignment', target: 'B', vendor: 2, ...identity }
      const parent = { type: 'if', thenStatements: [a], elseStatements: [b] }
      const doc = viewComponentDocument('logic_extension', {
        statements: [parent],
      }) as LogicExtensionDoc
      expect(diffComponentToPatches(doc)).toEqual([])
      const row = ifRow(doc, 0)
      const wire = serializeComponentDocument({
        ...doc,
        statements: [
          {
            ...row,
            thenStatements: [...row.elseStatements, ...row.thenStatements],
            elseStatements: [],
          },
        ],
      })
      expect(wire.statements).toEqual([{ ...parent, thenStatements: [b, a], elseStatements: [] }])
    },
  )

  it('reserves explicit IDs when disambiguating duplicate rows on the same list', () => {
    const first = { ...saved, vendor: 'first' }
    const second = { ...saved, vendor: 'second' }
    const last = { ...saved, id: 'a_1', vendor: 'last' }
    const doc = native([first, second, last])
    const [a, b, c] = doc.statements
    expect(new Set(doc.statements.map((row) => row.id)).size).toBe(3)
    expect(c?.id).toBe('a_1')
    const wire = serializeComponentDocument({ ...doc, statements: [b!, a!, c!] })
    expect(readWirePath(wire, lexPath).value).toEqual([second, first, last])
  })

  it('keeps opaque rows in place when moving a sibling into another list', () => {
    const future = { kind: 'FutureInstruction', vendor: 'keep' }
    const doc = native([future, saved, branch])
    const wire = serializeComponentDocument({
      ...doc,
      statements: [{ ...ifRow(doc, 1), thenStatements: [doc.statements[0]!] }],
    })
    expect(readWirePath(wire, lexPath).value).toEqual([
      future,
      { ...branch, parameters: { if: { statements: [saved] } } },
    ])
  })

  it.each([{ statements: null }, { lexDefinition: '{"statements":{}}' }])(
    'preserves malformed roots through header edits and refuses statement edits %j',
    (raw) => {
      const doc = viewComponentDocument('logic_extension', raw) as LogicExtensionDoc
      expect(diffComponentToPatches(doc)).toEqual([])
      expect(serializeComponentDocument(doc)).toEqual(raw)
      expect(serializeComponentDocument({ ...doc, name: 'Updated' })).toEqual({
        ...raw,
        name: 'Updated',
      })
      expect(() => diffComponentToPatches({ ...doc, statements: [added] })).toThrow(
        'The Logic Extension statements are malformed, so the move was not applied.',
      )
    },
  )

  it('creates a new If before moving a saved row into it', () => {
    const doc = native([saved])
    const wire = serializeComponentDocument({
      ...doc,
      statements: [
        {
          id: 'wrap',
          kind: 'if_else',
          condition: '',
          thenStatements: doc.statements,
          elseStatements: [],
          extra: {},
        },
      ],
    })
    expect(readWirePath(wire, lexPath).value).toEqual([
      { type: 'if', parameters: { if: { statements: [saved] } } },
    ])
  })

  it('moves a surviving child out before deleting its parent', () => {
    const doc = native([{ ...branch, parameters: { if: { statements: [saved] } } }])
    const wire = serializeComponentDocument({ ...doc, statements: ifRow(doc, 0).thenStatements })
    expect(readWirePath(wire, lexPath).value).toEqual([saved])
  })

  it('inserts the first row before moving a second into an absent branch', () => {
    const doc = native([saved, { id: 'i', type: 'if' }])
    const wire = serializeComponentDocument({
      ...doc,
      statements: [{ ...ifRow(doc, 1), thenStatements: [added, doc.statements[0]!] }],
    })
    expect(readWirePath(wire, lexPath).value).toEqual([
      { ...branch, parameters: { if: { statements: [encoded, saved] } } },
    ])
  })

  it.each([
    ['assign', 'source', 'expression'],
    ['assign', 'target', 'target'],
    ['if', 'condition', 'condition'],
    ['while', 'condition', 'condition'],
  ])('protects unrecognized %s %s objects from scalar edits', (type, key, field) => {
    const doc = native([{ type, parameters: { [key]: { vendor: 'keep' } } }])
    expect(diffComponentToPatches(doc)).toEqual([])
    expect(() =>
      serializeComponentDocument({
        ...doc,
        statements: [{ ...doc.statements[0]!, [field]: 'X' }],
      }),
    ).toThrow('This Logic Extension expression contains unsupported data and cannot be changed.')
  })

  it('keeps unsupported native rows with their discriminator outside the editable statements', () => {
    const future = { type: 'FutureInstruction', lineNumber: 1 }
    const doc = native([future, saved])
    expect(doc.statements.map((row) => row.kind)).toEqual(['assignment'])
    expect(extractKeptAsSavedEntries('logic_extension', doc.rawSnapshot)).toContainEqual({
      path: 'lexDefinition.statements[0]',
      key: '0',
      value: future,
      reason: 'unmodeled',
    })
    expect(diffComponentToPatches(doc)).toEqual([])
    const wire = serializeComponentDocument({ ...doc, statements: [] })
    expect(readWirePath(wire, lexPath).value).toEqual([future])
  })
})

function component<K extends ComponentCodecDocument['kind']>(kind: K, raw: Row) {
  return viewComponentDocument(kind, raw) as Extract<ComponentCodecDocument, { kind: K }>
}
function request(dataRequest: Row) {
  return { serviceRequestSteps: [{ dataRequest }] }
}

describe('component edit fidelity', () => {
  it('B02 keeps surviving filters in their original complex query', () => {
    const a = { matchType: 'MATCH_ALL', condition: [{ controlId: 'A', vendor: 1 }] }
    const b = { matchType: 'MATCH_ANY', condition: [{ controlId: 'B', vendor: 2 }] }
    const grouped = (query: Row) => request({ query: { complexQuery: [{ query }, { query: b }] } })
    const doc = component('data_request', grouped(a))
    expect(serializeComponentDocument({ ...doc, filters: doc.filters.slice(1) })).toEqual(
      grouped({ ...a, condition: [] }),
    )
  })

  const aggregation = { aggregations: [{ column: 'Q', aggregation: 'SUM', vendor: 1 }] }
  it('B03 keeps controls when deleting the last aggregate', () => {
    const doc = component('data_request', request({ aggregation, returnControlIDs: 'K' }))
    expect(serializeComponentDocument({ ...doc, returnFields: doc.returnFields.slice(1) })).toEqual(
      request({ aggregation: { aggregations: [] }, returnControlIDs: 'K' }),
    )
  })
  it('B03 preserves a control also selected as an aggregate', () => {
    const doc = component('data_request', request({ aggregation, returnControlIDs: 'Q|K' }))
    const returnFields = doc.returnFields.map((r) => (r.column === 'K' ? { ...r, column: 'L' } : r))
    expect(serializeComponentDocument({ ...doc, returnFields })).toEqual(
      request({ aggregation, returnControlIDs: 'Q|L' }),
    )
  })
  it.each([{ alias: 'Key' }, { aggregate: 'SUM' }])(
    'B03 refuses unsupported control edits %o',
    (edit) => {
      const doc = component('data_request', request({ returnControlIDs: 'K' }))
      const returnFields = [{ ...doc.returnFields[0]!, ...edit }]
      expect(() => serializeComponentDocument({ ...doc, returnFields })).toThrow(/returned control/)
    },
  )

  const left = { controlID: '1', action: 'A', vendor: 'left' }
  const right = { controlID: '1', action: 'B', vendor: 'right' }
  const added = { controlId: '2', command: 'C', extra: {} }
  it('B07 keeps duplicate action identities on delete and reorder', () => {
    const doc = component('form_request', { formActions: [left, right] })
    expect(serializeComponentDocument({ ...doc, actions: doc.actions.slice(1) })).toEqual({
      formActions: [right],
    })
    expect(serializeComponentDocument({ ...doc, actions: [...doc.actions].reverse() })).toEqual({
      formActions: [right, left],
    })
  })
  it('B07 replaces a row without reusing its vendor fields', () => {
    const doc = component('form_request', { formActions: [left] })
    expect(serializeComponentDocument({ ...doc, actions: [added] })).toEqual({
      formActions: [{ controlId: '2', command: 'C' }],
    })
  })
  it('B07 keeps original conditions and mappings with repeated keys', () => {
    const conditions = [1, 2].map((vendor) => ({ left: 'K', right: 'V', vendor }))
    const rule = component('rule', { conditions })
    expect(serializeComponentDocument({ ...rule, conditions: rule.conditions.slice(1) })).toEqual({
      conditions: [conditions[1]],
    })
    const mappings = [1, 2].map((vendor) => ({ inputKey: 'K', outputValue: 'V', vendor }))
    const cross = component('cross_reference', { mappings })
    expect(
      serializeComponentDocument({ ...cross, mappings: [...cross.mappings].reverse() }),
    ).toEqual({ mappings: [mappings[1], mappings[0]] })
  })

  it.each([
    [0, '0', '1', 1],
    [[{ content: 0 }, { content: '01' }], '0,01', '0,02', [{ content: 0 }, { content: '02' }]],
    [
      [{ content: 'A,B', specialValueId: 'LITERAL' }],
      'A,B',
      'A,C',
      [{ content: 'A,C', specialValueId: 'LITERAL' }],
    ],
    [[{ content: '' }, { content: 0 }], ',0', ',2', [{ content: '' }, { content: 2 }]],
  ] as const)(
    'B10 preserves condition boundaries and scalar representations for %j',
    (before, text, value, after) => {
      const wire = (v: unknown) => request({ query: { condition: [{ controlId: 'K', value: v }] } })
      const doc = component('data_request', wire(before))
      expect(doc.filters[0]?.value).toBe(text)
      expect(
        serializeComponentDocument({ ...doc, filters: [{ ...doc.filters[0]!, value }] }),
      ).toEqual(wire(after))
    },
  )

  it('B13 leaves empty and opaque step lists untouched', () => {
    for (const serviceRequestSteps of [[], [null]]) {
      assertIdentity('form_request', { application: 'P1', formName: 'W1', serviceRequestSteps })
    }
  })
  it('B18 combines flat insertions and deletions with nested edits', () => {
    const wire = (formActions: Row[]) => ({ serviceRequestSteps: [{ formActions }] })
    const doc = component('form_request', wire([left]))
    const first = doc.forms![0]!
    const nested = [{ ...first, actions: [{ ...first.actions[0]!, value: 'edited' }] }]
    expect(
      serializeComponentDocument({ ...doc, forms: nested, actions: [...doc.actions, added] }),
    ).toEqual(
      wire([
        { ...left, value: 'edited' },
        { controlID: '2', action: 'C' },
      ]),
    )
    expect(() => serializeComponentDocument({ ...doc, forms: nested, actions: [] })).toThrow(
      /conflict/i,
    )
  })
  it.each(['whitelist', 'cross_reference'] as const)('B19 retains opaque slots in %s', (kind) => {
    const key = kind === 'whitelist' ? 'entries' : 'inputKeys'
    const wire = (v: string) => ({ [key]: ['001', null, { vendor: 1 }, v] })
    const doc = component(kind, wire('002'))
    expect(serializeComponentDocument({ ...doc, [key]: ['001', '003'] })).toEqual(wire('003'))
  })

  const schema = getFamilySchema('orchestration')
  const outputs = {
    componentId: schema.componentId,
    fields: schema.fields.find((f) => f.id === 'outputs')!.items!,
  }
  const out = { name: 'out', source: 'current', returnControlID: 'old' }
  it('B20 clears the fallback source on an output row', () => {
    expect(applyWirePatches(out, buildFieldPatches(outputs, out, 'source', undefined))).toEqual({
      name: 'out',
    })
  })
  it('B20 clears the fallback source through the component wrapper', () => {
    const doc = component('orchestration', { outputs: [out] })
    const document = {
      ...doc.document,
      outputs: [{ ...doc.document.outputs[0]!, source: undefined }],
    }
    expect(serializeComponentDocument({ ...doc, document })).toEqual({ outputs: [{ name: 'out' }] })
  })
  it('B20 clears connector body aliases without clearing unrelated fields', () => {
    const doc = component('connector', {
      messageBody: 'current',
      bodyTemplate: 'old',
      endpoint: 'keep',
    })
    expect(serializeComponentDocument({ ...doc, bodyTemplate: undefined })).toEqual({
      endpoint: 'keep',
    })
  })
  it.each([{ name: 'Header' }, { serviceRequestSteps: [] }])(
    'B21 creates typed service steps on %o',
    (raw) => {
      const report = component('report', raw)
      const expected = {
        ...raw,
        serviceRequestSteps: [{ type: 'launchUBERequest', launchUBERequest: { reportName: 'R1' } }],
      }
      expect(serializeComponentDocument({ ...report, reportName: 'R1' })).toEqual(expected)
      expect(
        applyWirePatches(
          raw,
          buildFieldPatches(getFamilySchema('report'), raw, 'reportName', 'R1'),
        ),
      ).toEqual(expected)
    },
  )
  it('B21 creates native forms on header-only documents and preserves flat services', () => {
    const form = component('form_request', { name: 'Header' })
    expect(serializeComponentDocument({ ...form, application: 'P1', formName: 'W1' })).toEqual({
      name: 'Header',
      serviceRequestSteps: [{ type: 'formRequest', appOID: 'P1_W1' }],
    })
    const report = component('report', { name: 'Header', reportName: 'R1' })
    expect(serializeComponentDocument({ ...report, reportVersion: 'V' })).toEqual({
      name: 'Header',
      reportName: 'R1',
      reportVersion: 'V',
    })
  })
  it('B22 selects both transformation keys as a pair', () => {
    const steps = schema.fields.find((f) => f.id === 'steps')!.items!
    const row = {
      componentId: schema.componentId,
      fields: steps.find((f) => f.id === 'transformations')!.items!,
    }
    for (const key of ['mapFrom', 'value']) {
      const mapping = { input: 'To', [key]: 'From' }
      expect(readSchemaField(row, mapping, 'source')).toBe('From')
      expect(readSchemaField(row, mapping, 'target')).toBe('To')
      expect(applyWirePatches(mapping, buildFieldPatches(row, mapping, 'source', 'S'))).toEqual({
        input: 'To',
        [key]: 'S',
      })
    }
  })
  it('B22 prefers the actual inputs array', () => {
    const raw = { inputTypes: null, inputs: [{ name: 'X' }] }
    expect(readSchemaField(schema, raw, 'inputs')).toEqual(raw.inputs)
  })
  it('B23 separates the maximum row count from page size', () => {
    const doc = component('data_request', request({ pageSize: 25 }))
    expect(doc.maxRecords).toBeUndefined()
    expect(readSchemaField(getFamilySchema('data_request'), doc.rawSnapshot, 'pageSize')).toBe(25)
    expect(serializeComponentDocument({ ...doc, maxRecords: 100 })).toEqual(
      request({ pageSize: 25, maxPageSize: 100 }),
    )
    const flat = component('data_request', { maxRecords: 25 })
    expect(serializeComponentDocument({ ...flat, maxRecords: 100 })).toEqual({ maxRecords: 100 })
  })
  it('B24 refuses conflicting edits to the same service type', () => {
    const doc = component('data_request', request({ dataServiceType: 'BROWSE' }))
    expect(() =>
      serializeComponentDocument({ ...doc, actionType: 'aggregation', dataServiceType: undefined }),
    ).toThrow(/conflict/i)
  })
  it('B24 refuses conflicting class and BLOB edits', () => {
    const custom = component('custom_request', { objectName: 'X' })
    expect(() =>
      serializeComponentDocument({ ...custom, className: 'A', objectName: 'B' }),
    ).toThrow(/conflict/i)
    const blob = component('attachment_request', {
      serviceRequestSteps: [{ blobTableDetails: { crudOp: 'SELECT' } }],
    })
    expect(() =>
      serializeComponentDocument({ ...blob, action: 'INSERT', blobCrudOp: 'DELETE' }),
    ).toThrow(/conflict/i)
  })
})

describe('component edit conflicts and independent edits', () => {
  it('B10 refuses ambiguous edits to multiple values containing literal commas', () => {
    const condition = [{ controlId: 'K', value: [{ content: 'A,B' }, { content: 'C' }] }]
    const doc = component('data_request', request({ query: { condition } }))
    expect(diffComponentToPatches(doc)).toEqual([])
    const filters = [{ ...doc.filters[0]!, value: 'A,D' }]
    expect(() => serializeComponentDocument({ ...doc, filters })).toThrow(/boundaries/)
  })
  it('B18 applies duplicate-key deletions and edits to different actions across opaque slots', () => {
    const a = { controlID: '1', action: 'A', vendor: 1 }
    const b = { controlID: '1', action: 'B', vendor: 2 }
    const wire = (formActions: unknown[]) => ({ serviceRequestSteps: [null, { formActions }] })
    const doc = component('form_request', wire([a, null, b]))
    const actions = doc.actions.slice(1)
    const edited = { ...doc.actions[1]!, value: 'X' }
    const nested = { ...doc.forms![0]!, actions: [doc.actions[0]!, edited] }
    expect(serializeComponentDocument({ ...doc, actions, forms: [nested] })).toEqual(
      wire([null, { ...b, value: 'X' }]),
    )
    expect(
      serializeComponentDocument({ ...doc, actions, forms: [{ ...nested, actions }] }),
    ).toEqual(wire([null, b]))
  })
  it('B19 preserves opaque items on clear and append', () => {
    const doc = component('cross_reference', { inputKeys: ['A', null, { vendor: 1 }] })
    expect(serializeComponentDocument({ ...doc, inputKeys: undefined })).toEqual({
      inputKeys: [null, { vendor: 1 }],
    })
    expect(serializeComponentDocument({ ...doc, inputKeys: ['X', 'Y'] })).toEqual({
      inputKeys: ['X', null, { vendor: 1 }, 'Y'],
    })
  })
  it('B24 permits consistent edits and emits a single write', () => {
    const doc = component('data_request', request({ dataServiceType: 'BROWSE' }))
    expect(
      diffComponentToPatches({ ...doc, actionType: 'aggregation', dataServiceType: 'AGGREGATION' }),
    ).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'dataRequest', 'dataServiceType'],
        value: 'AGGREGATION',
      },
    ])
  })
})

describe('open component domains', () => {
  it('distinguishes absent, unknown and known values without inventing defaults', () => {
    for (const value of [undefined, 'FUTURE']) {
      const connector = viewComponentDocument(
        'connector',
        value ? { connectorType: value } : { name: 'Only' },
      )
      const rule = viewComponentDocument('rule', { matchType: value })
      const custom = viewComponentDocument('custom_request', { scriptType: value })
      const request = viewComponentDocument('data_request', {
        targetType: value,
        actionType: value,
      })
      const lex = viewComponentDocument('logic_extension', {
        parameters: [{ ioType: value }],
        statements: [
          { kind: 'array_op', action: value },
          { kind: 'diagnostics', level: value },
        ],
      })
      expect.soft(connector).toHaveProperty('connectorType', value)
      expect.soft(rule).toHaveProperty('matchType', value)
      expect.soft(custom).toHaveProperty('scriptType', value)
      expect.soft(request).toMatchObject({ targetType: value, actionType: value })
      expect.soft(lex).toMatchObject({
        parameters: [{ ioType: value }],
        statements: [{ action: value }, { level: value }],
      })
      for (const doc of [connector, rule, custom, request, lex]) {
        expect(diffComponentToPatches(doc)).toEqual([])
      }
      if (rule.kind === 'rule') {
        expectTypeOf(value).toExtend<typeof rule.matchType>()
      }
    }
    expect(viewComponentDocument('connector', { connectionType: 'FutureDatabase' })).toHaveProperty(
      'connectorType',
      'FutureDatabase',
    )
    expect(viewComponentDocument('rule', { matchType: 'MATCH_ANY' })).toHaveProperty(
      'matchType',
      'matchAny',
    )
  })

  it('infers aggregation only from explicit aggregations when service type is absent', () => {
    const aggregation = { aggregations: [{ column: 'X' }] }
    const parse = (dataRequest: Row) =>
      viewComponentDocument('data_request', {
        serviceRequestSteps: [{ type: 'dataRequest', dataRequest }],
      })
    const doc = parse({ aggregation })
    expect(doc).toHaveProperty('actionType', 'aggregation')
    expect(diffComponentToPatches(doc)).toEqual([])
    expect(parse({ aggregation, dataServiceType: 'FUTURE' })).toHaveProperty('actionType', 'FUTURE')
    expect(parse({ returnFields: [{ column: 'X' }] })).toHaveProperty('actionType', undefined)
    expect(parse({ aggregation, dataServiceType: ' ' })).toHaveProperty('actionType', undefined)
  })

  it('rejects notification-only edits on messages and saves them on notifications', () => {
    const message = viewComponentDocument('message', { subject: 'S' })
    const notification = viewComponentDocument('notification', { subject: 'S' })
    if (message.kind !== 'message' || notification.kind !== 'notification') {
      throw new Error('Wrong family')
    }
    for (const edit of [
      { oncePerSubscriber: true },
      { watchlistUDOName: 'W' },
      { scheduleUDOName: 'S' },
    ]) {
      const changed = { ...message, ...edit }
      expectTypeOf(changed).not.toExtend<ComponentCodecDocument>()
      expect(() =>
        serializeComponentDocument(changed as unknown as ComponentCodecDocument),
      ).toThrow(/notification/i)
      expect(serializeComponentDocument({ ...notification, ...edit })).toMatchObject(edit)
    }
    expect(serializeComponentDocument({ ...message, subject: 'New' })).toEqual({ subject: 'New' })
  })
})

describe('wire inspection', () => {
  it('follows only valid list, branch and service positions', () => {
    expect.soft(isWirePathVerified('orchestration', 'name[0]')).toBe(false)
    expect
      .soft(isWirePathVerified('orchestration', 'steps[0].transformations[0].trueActions[0].input'))
      .toBe(false)
    expect
      .soft(isWirePathVerified('logic_extension', 'statements[0].thenStatements[0].target'))
      .toBe(true)
    expect
      .soft(isWirePathVerified('data_request', 'serviceRequestSteps[1].dataRequest.targetName'))
      .toBe(false)
    expect(
      isWirePathVerified('data_request', 'serviceRequestSteps[0].dataRequest.targetName'),
    ).toBe(true)
    expect(
      isWirePathVerified(
        'data_request',
        'serviceRequestSteps[0].dataRequest.query.complexQuery[2].query.condition[1].value',
      ),
    ).toBe(true)
    expect(
      isWirePathVerified(
        'orchestration',
        'steps.0.falseActions.2.trueActions.1.transformations.0.input',
      ),
    ).toBe(true)
    expect(
      isWirePathVerified(
        'logic_extension',
        'lexDefinition.statements[0].parameters.if.statements[2].body[0].target',
      ),
    ).toBe(true)
    expect(isWirePathVerified('logic_extension', 'statements[0].unknown.then[0].target')).toBe(
      false,
    )
  })

  it('keeps unsupported fields, opaque slots and malformed modeled values', () => {
    for (const [steps, path, value] of [
      [[{ type: 'Pause', retryCount: 3 }], 'steps[0].retryCount', 3],
      [[null, { type: 'Pause' }], 'steps[0]', null],
      ['legacy', 'steps', 'legacy'],
      [[{ type: 'Pause', transformations: [false] }], 'steps[0].transformations[0]', false],
      [[{ type: 'Pause', continueOnError: 'unknown' }], 'steps[0].continueOnError', 'unknown'],
    ] as const) {
      expect
        .soft(extractKeptAsSavedEntries('orchestration', { steps }))
        .toEqual([expect.objectContaining({ path, value })])
    }
    expect(extractKeptAsSavedEntries('whitelist', { entries: ['OK', null] })).toEqual([
      expect.objectContaining({ path: 'entries[1]', value: null }),
    ])
    const other = { dataRequest: { targetName: 'Other' } }
    expect(
      extractKeptAsSavedEntries('data_request', { serviceRequestSteps: [{}, other] }),
    ).toContainEqual(expect.objectContaining({ path: 'serviceRequestSteps[1]', value: other }))
  })

  it('reports the form action gate on the command alias', () => {
    const path = 'serviceRequestSteps[0].formActions[0].command'
    expect(
      extractKeptAsSavedEntries('form_request', {
        serviceRequestSteps: [{ formActions: [{ command: 'Press' }] }],
      }),
    ).toEqual([
      expect.objectContaining({ path, reason: 'unverified-wire-spelling', specRef: '6.2' }),
    ])
    expect(
      extractKeptAsSavedEntries('orchestration', {
        steps: [{ trueActions: [{ exceptionProcess: 'X' }] }],
      }),
    ).toContainEqual(
      expect.objectContaining({ path: 'steps[0].trueActions[0].exceptionProcess', specRef: '5.6' }),
    )
    expect(isWirePathKnown('form_request', path)).toBe(true)
    expect(isWirePathVerified('form_request', path)).toBe(false)
    expect(isWirePathEditable('form_request', path)).toBe(false)
    expect(isWirePathKnown('logic_extension', 'lexDefinition')).toBe(true)
    expect(isWirePathEditable('logic_extension', 'lexDefinition')).toBe(false)
    expect(isWirePathEditable('logic_extension', 'lexDefinition.statements[0].target')).toBe(true)
    expect(isWirePathKnown('orchestration', 'name[0]')).toBe(false)
    expect(isWirePathEditable('orchestration', 'steps[1].trueActions[3].retryCount')).toBe(false)
    expect(
      isWirePathEditable('data_request', 'serviceRequestSteps[1].dataRequest.targetName'),
    ).toBe(false)
    expect(isWirePathVerified('logic_extension', 'lexDefinition')).toBe(true)
  })
})
