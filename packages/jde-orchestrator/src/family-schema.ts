import type { StudioComponentId } from './udo-catalog.ts'
import {
  diffWireTrees,
  formatWirePath,
  parseOpenDomain,
  readWirePath,
  type WirePatch,
  type WirePathSegment,
} from './wire-patch.ts'

type Snapshot = Readonly<Record<string, unknown>>
type Path = readonly WirePathSegment[]

/** Native field representation. @public */
export type FieldValueCodec =
  | 'string'
  | 'number'
  | 'boolean'
  | 'string-array'
  | 'open-enum'
  | 'json-string'
  | 'record'
  | 'array'
/** Potential execution effects of a field. @public */
export type FieldEffectAnnotation = 'none' | 'read' | 'write' | 'external' | 'dynamic'
/** Presentation metadata for schema-driven editors. @public */
export interface FamilyFieldEditorHint {
  readonly label: string
  readonly section?: string | undefined
  readonly readOnly?: boolean | undefined
  readonly note?: string | undefined
}
/** Paths are in priority order. The primary spelling is used for new documents. @public */
export interface FamilyFieldSpec {
  readonly id: string
  readonly paths: readonly (readonly WirePathSegment[])[]
  readonly codec: FieldValueCodec
  readonly knownValues?: readonly string[]
  readonly clearAliasesOnWrite?: boolean
  readonly verified: boolean
  readonly editorHint?: FamilyFieldEditorHint
  readonly effect?: FieldEffectAnnotation
  readonly containerSeed?: Readonly<Record<string, unknown>>
  readonly required?: boolean
  readonly items?: readonly FamilyFieldSpec[]
}
/** Metadata for one Studio family. @public */
export interface FamilySchema {
  readonly componentId: StudioComponentId
  readonly fields: readonly FamilyFieldSpec[]
}
/** A pending confirmation in section 8 of the Orchestrator UX specification. @public */
export interface UnverifiedWireSpellingSpec {
  readonly id: string
  readonly componentId: StudioComponentId
  readonly wirePaths: readonly string[]
  readonly specSection: string
  readonly description: string
  readonly verified: false
}

const sreq = 'serviceRequestSteps[]'
const dr = sreq + '.dataRequest'
const step = 'orchestrationSteps[]'
const message = sreq + '.messageRequest.messageDetails.send_message_ext'

function gate(
  id: string,
  specSection: string,
  description: string,
  wirePaths: string[],
  componentId: StudioComponentId = 'orchestration',
): UnverifiedWireSpellingSpec {
  return { id, specSection, description, wirePaths, componentId, verified: false }
}

/** Read-only paths, including candidate spellings where the native key is still unknown. @public */
export const UNVERIFIED_WIRE_SPELLINGS: readonly UnverifiedWireSpellingSpec[] = [
  gate('input-format', '3.1', 'Input format values', ['inputFormat']),
  gate('input-type', '3.1', 'Input types and date variants', [
    'inputTypes[].type',
    'inputs[].type',
  ]),
  gate('date-format', '3.1', 'Relationship between type and date format', [
    'inputTypes[].dateFormat',
    'inputs[].dateFormat',
  ]),
  gate('special-default', '3.1', 'Special default values', [
    'inputTypes[].defaultValueCode',
    'inputs[].defaultValueCode',
  ]),
  gate('default-rows', '3.1', 'Storage for default array rows', [
    'inputTypes[].defaultRows',
    'inputTypes[].defaultArray',
    'inputTypes[].defaultValues',
    'defaultArrayRows',
  ]),
  gate('variables', '3.3', 'Variable row keys', ['variableTypes']),
  gate('file-name', '3.2', 'File name override', [
    'fileInput.fileList[].fileNameOverride',
    'fileInput.fileList[].fileName',
    'fileInput.fileList[].overrideFileName',
  ]),
  gate('file-mode', '3.2', 'Individual and array file modes', [
    'fileInput.acceptingFiles',
    'fileInput.fileProcessing',
    'fileInput.arrayProcessing',
  ]),
  gate('job-queue', '3.6', 'Job queue values and scope', ['jobQueue']),
  gate('monitoring', '3.6', 'Monitoring switches', ['monitoringLevel']),
  gate('schedule', '3.7', 'Schedule inputs', ['scheduleInput']),
  gate(
    'grid-rows',
    '4.1',
    'Return every grid row',
    ['returnAllRows', 'returnEveryRow', 'allRows'].map(
      (k) => step + '.outputMappings.formOutputMappings[].gridOutputMappings[].' + k,
    ),
  ),
  gate('assertions', '4.2', 'Assertion row keys', ['assertions']),
  gate('output-script', '4.3', 'Output script and language pairing', [
    'groovyOutputScript',
    'scriptLanguage',
    'outputScript',
  ]),
  gate('file-output', '4.5', 'JSON, single file and ZIP modes', [
    'fileOutput.isZipOutput',
    'fileOutput.useResponseBytes',
    'fileOutput.orchOutputFiles',
  ]),
  gate('exception-process', '5.6', 'Exception process type and object identity', [
    step + '.exceptionProcessType',
    step + '.exceptionProcess',
  ]),
  gate('exception-inputs', '5.6', 'Exception input row keys', [step + '.excInputs']),
  gate('loop-wait', '5.5', 'Loop wait units', [step + '.whileLoopWait']),
  gate('run-behavior', '5.5', 'Placement of run options', [
    step + '.allowInputObject',
    step + '.numberThreads',
    step + '.resumingOrch',
  ]),
  gate(
    'form-actions',
    '6.2',
    'Actions supported by each control',
    [sreq + '.formActions[].action', 'formActions[].action'],
    'form_request',
  ),
  gate(
    'data-request',
    '6.3',
    'Service, target, operator and aggregation values',
    [
      dr + '.dataServiceType',
      dr + '.targetType',
      dr + '.query.condition[].operator',
      dr + '.query.complexQuery[].query.condition[].operator',
      dr + '.aggregation.aggregations[].aggregation',
      dr + '.aggregation.aggregations[].function',
    ],
    'data_request',
  ),
  gate(
    'rule',
    '6.4',
    'Rule operators and types',
    ['conditions[].operator', 'conditions[].type'],
    'rule',
  ),
  gate(
    'connector',
    '6.5',
    'Connection and endpoint types',
    [sreq + '.connectorRequest.connectionType', sreq + '.connectorRequest.endpointType'],
    'connector',
  ),
  gate(
    'message',
    '6.7',
    'To, Cc and Bcc recipient shapes',
    ['to', 'cc', 'bcc', 'recipients', 'to_recipient', 'cc_recipient', 'bcc_recipient'].map(
      (k) => message + '.' + k,
    ),
    'message',
  ),
  gate(
    'media-object',
    '6.10',
    'Media object structure, keys and actions',
    [sreq + '.gtStructureName', sreq + '.moKeys', sreq + '.action'],
    'attachment_request',
  ),
  gate('interval-type', '6.12', 'Schedule interval units', ['intervalType'], 'schedule'),
]

function normalize(path: string): string {
  return path
    .replaceAll(/\[\d*\]/g, '[]')
    .replaceAll(/\.\d+(?=\.|$)/g, '[]')
    .replace(/^steps\[\]/, 'orchestrationSteps[]')
}

function unverified(id: StudioComponentId, path: string): UnverifiedWireSpellingSpec | undefined {
  const normalized = normalize(path)
  return UNVERIFIED_WIRE_SPELLINGS.find(
    (item) =>
      item.componentId === id &&
      item.wirePaths.some(
        (p) => normalized === p || normalized.startsWith(p + '[') || normalized.startsWith(p + '.'),
      ),
  )
}

function pathOf(path: string): Path {
  return path.split('.').map((k) => {
    if (k === '$lex') {
      return { jsonKey: 'lexDefinition' }
    }
    return /^\d+$/.test(k) ? Number(k) : k
  })
}

type Options = Partial<Omit<FamilyFieldSpec, 'id' | 'paths' | 'codec'>>
function field(
  id: string,
  codec: FieldValueCodec = 'string',
  keys: string[] = [id],
  options: Options = {},
): FamilyFieldSpec {
  const label = id.replaceAll(/([a-z])([A-Z])/g, '$1 $2')
  return {
    id,
    codec,
    paths: keys.map(pathOf),
    verified: true,
    effect: 'none',
    editorHint: { label: label.charAt(0).toUpperCase() + label.slice(1) },
    ...options,
  }
}
function text(id: string, ...keys: string[]): FamilyFieldSpec {
  return field(id, 'string', keys.length ? keys : [id], { required: true })
}
function strings(...ids: string[]): FamilyFieldSpec[] {
  return ids.map((id) => field(id))
}
function bool(id: string): FamilyFieldSpec {
  return field(id, 'boolean')
}
function list(id: string, items: readonly FamilyFieldSpec[], ...keys: string[]): FamilyFieldSpec {
  return field(id, 'array', keys.length ? keys : [id], { items, required: true })
}
function domain(id: string, knownValues: string[], ...keys: string[]): FamilyFieldSpec {
  return field(id, 'open-enum', keys.length ? keys : [id], { knownValues, required: true })
}

const flatServicePaths = new WeakMap<Snapshot, Path[]>()

function service(type: string, fields: FamilyFieldSpec[], container = type): FamilyFieldSpec[] {
  const containerSeed = { type }
  flatServicePaths.set(
    containerSeed,
    fields.flatMap((f) => f.paths),
  )
  const prefix: Path = container
    ? ['serviceRequestSteps', 0, ...container.split('.')]
    : ['serviceRequestSteps', 0]
  return fields.map((f) => ({
    ...f,
    containerSeed,
    paths: [...f.paths.map((path) => [...prefix, ...path]), ...f.paths],
  }))
}

const actions = list(
  'actions',
  [
    text('controlId', 'controlID', 'controlId'),
    text('command', 'action', 'command'),
    ...strings('value', 'input', 'mappedTo', 'title'),
    field('actionType', 'string', ['type']),
  ],
  'formActions',
  'actions',
)
const form = [
  text('appOID'),
  ...strings('formTitle', 'formMode'),
  bool('bypassER'),
  field('returnControlIDs'),
  field('version'),
  actions,
]
const filter = [text('column', 'controlId', 'column', 'name'), text('operator'), text('value')]
const returns = [
  text('column', 'column', 'name'),
  field('alias'),
  field('aggregate', 'string', ['aggregation', 'aggregate']),
]
const shortcuts = [
  field('shortcutApp', 'string', ['shortcut.application', 'shortcut.appId', 'shortcutApp']),
  field('shortcutForm', 'string', ['shortcut.form_name', 'shortcut.formId', 'shortcutForm']),
  field('shortcutVersion', 'string', ['shortcut.version', 'shortcutVersion']),
]
const mapping = [
  text('column', 'column', 'field', 'param', 'idItem'),
  text('variable', 'variable', 'value', 'object.dict', 'object.value', 'object.id'),
]
const lexKinds: Record<string, string[]> = {
  assignment: ['assign', 'assignment'],
  table_io: ['tableIO', 'table', 'aggregate', 'aggregation'],
  if_else: ['if', 'ifElse'],
  while_loop: ['while', 'loop', 'foreach'],
  business_function: ['bsfn', 'businessFunction'],
  array_op: ['arrayFunction', 'array'],
  diagnostics: ['error', 'diagnostic', 'diagnostics'],
}
/** Empty for rows that have no editable statement layout. */
export function lexStatementKind(value: unknown): string {
  if (typeof value !== 'string') {
    return ''
  }
  const clean = (key: string) => key.toLowerCase().replaceAll(/[\s_-]/g, '')
  const token = clean(value)
  return (
    Object.keys(lexKinds).find((kind) =>
      [kind, ...(lexKinds[kind] ?? [])].some((alias) => clean(alias) === token),
    ) ?? ''
  )
}

function lexKeys(...keys: string[]): string[] {
  return [...keys.map((k) => 'parameters.' + k), ...keys]
}
function expr(id: string, key = id): FamilyFieldSpec {
  const paths = lexKeys(key).flatMap((k) =>
    ['dict', 'value', 'operation', 'id'].map((part) => k + '.' + part).concat(k),
  )
  return text(id, ...paths, id)
}

/** Statement layouts used by the recursive view and native patch encoder. @public */
export const lexStatementFields: Readonly<Record<string, readonly FamilyFieldSpec[]>> = {
  assignment: [expr('target'), expr('expression', 'source')],
  table_io: [
    {
      ...domain(
        'operation',
        ['fetchSingle', 'select', 'fetchNext', 'insert', 'update', 'delete'],
        ...lexKeys('operation'),
      ),
      effect: 'dynamic',
    },
    text('table', ...lexKeys('name', 'targetName', 'table')),
    list('where', mapping, ...lexKeys('where')),
    list('mappings', mapping, ...lexKeys('output', 'mappings')),
  ],
  if_else: [
    expr('condition'),
    list(
      'thenStatements',
      [],
      'parameters.if.statements',
      'parameters.statements',
      'thenStatements',
      'then',
    ),
    list('elseStatements', [], 'parameters.else.statements', 'elseStatements', 'else'),
  ],
  while_loop: [
    expr('condition'),
    list('bodyStatements', [], 'parameters.statements', 'bodyStatements', 'body'),
  ],
  business_function: [
    text('bfnName', ...lexKeys('templateName', 'bfnName')),
    text('functionName', ...lexKeys('name', 'functionName')),
    list('mappings', mapping, ...lexKeys('input', 'mappings')),
  ],
  array_op: [
    text('arrayName', ...lexKeys('name', 'arrayName')),
    domain('action', ['append', 'clear', 'length'], ...lexKeys('action', 'operation')),
    text('value', ...lexKeys('value')),
  ],
  diagnostics: [
    domain('level', ['info', 'warning', 'error'], 'level', 'parameters.level'),
    text('message', 'description', 'message', 'parameters.message'),
  ],
}

/** Native LEX statement type aliases, in preferred write order. @public */
export const lexDiscriminators: Readonly<Record<string, readonly string[]>> = lexKinds

const statement = [
  text('id', 'id', 'lineNumber'),
  domain('kind', Object.keys(lexKinds), 'type', 'kind'),
  field('label', 'string', ['title', 'label', 'description']),
]
const input = [text('name'), text('type'), field('defaultValue'), bool('required'), field('format')]
const output = [
  text('name'),
  field('source', 'string', ['source', 'returnControlID']),
  ...strings('alias', 'type'),
]
const stepFields = [
  text('id', 'stepId', 'id'),
  text('name'),
  text('type'),
  field('subType'),
  field('udoName', 'string', ['omwObjectName', 'udoName']),
  ...strings('description', 'iterateOver', 'errorHandler'),
  bool('continueOnError'),
  field('retryCount', 'number', ['retryCount'], {
    verified: false,
    editorHint: { label: 'Retry count', readOnly: true },
  }),
  list('transformations', [
    text('source', 'input', 'mapFrom', 'value'),
    text('target', 'output', 'input'),
    field('defaultValue'),
  ]),
  list('trueActions', []),
  list('falseActions', []),
]
function schema(componentId: StudioComponentId, fields: FamilyFieldSpec[]): FamilySchema {
  const all = [text('name'), text('description', 'shortDesc', 'description'), ...fields]
  return { componentId, fields: annotateFields(componentId, all, '') }
}

function annotateFields(
  id: StudioComponentId,
  fields: readonly FamilyFieldSpec[],
  prefix: string,
): FamilyFieldSpec[] {
  return fields.map((field) => {
    const path = prefix + formatWirePath(field.paths[0] ?? [])
    const spec = unverified(id, path)
    if (spec) {
      return {
        ...field,
        verified: false,
        editorHint: {
          label: field.editorHint?.label ?? field.id,
          readOnly: true,
          note: spec.description,
        },
      }
    }
    if (!field.items) {
      return field
    }
    return { ...field, items: annotateFields(id, field.items, path + '[].') }
  })
}

/** Complete Studio registry shared by codecs and inspection tools. @public */
export const STUDIO_FAMILY_SCHEMAS: Readonly<Record<StudioComponentId, FamilySchema>> = {
  orchestration: schema('orchestration', [
    ...strings('productCode', 'category', 'version'),
    bool('stateful'),
    list('inputs', input, 'inputTypes', 'inputs'),
    list('outputs', output, 'outputs', 'outputMappings'),
    { ...list('steps', stepFields, 'orchestrationSteps', 'steps'), effect: 'dynamic' },
  ]),
  form_request: schema('form_request', [
    { ...list('forms', form, 'serviceRequestSteps'), required: false, effect: 'dynamic' },
    text('application'),
    text('formName'),
    text('version'),
    field('formMode'),
    bool('bypassER'),
    field('returnControlIDs'),
    actions,
  ]),
  data_request: schema(
    'data_request',
    service('dataRequest', [
      { ...text('targetName', 'targetName', 'tableName'), effect: 'read' },
      domain('targetType', ['table', 'view']),
      domain('actionType', ['select', 'aggregation'], 'dataServiceType', 'actionType'),
      field('maxRecords', 'number', ['maxPageSize', 'maxRecords']),
      field('pageSize', 'number'),
      ...strings('dataServiceType', 'returnControlIDs', 'dataSetVariableName', 'countVariableName'),
      list('filters', filter, 'query.complexQuery.0.query.condition', 'query.condition', 'filters'),
      list('returnFields', returns, 'aggregation.aggregations', 'returnFields'),
    ]),
  ),
  rule: schema('rule', [
    domain('matchType', ['matchAll', 'matchAny']),
    list('conditions', [
      text('left', 'value1.value', 'left'),
      text('operator'),
      text('right', 'value2.value', 'right'),
      field('literal', 'boolean', ['value2.literalValue', 'literal']),
      field('conditionType', 'string', ['type']),
      field('value2Type', 'string', ['value2.type']),
    ]),
    bool('customGroovy'),
    field('groovyScript', 'string', ['scriptBody', 'groovyMethod', 'groovy'], {
      effect: 'dynamic',
    }),
    field('scriptLanguage'),
  ]),
  custom_request: schema(
    'custom_request',
    service(
      'customServiceRequest',
      [
        domain('scriptType', ['groovy', 'java'], 'scriptLanguage', 'scriptType'),
        { ...text('scriptBody', 'groovyMethod', 'scriptBody', 'groovy'), effect: 'dynamic' },
        field('className', 'string', ['objectName', 'className']),
        ...strings('scriptLanguage', 'objectName', 'functionName', 'dataStructureName'),
      ],
      '',
    ),
  ),
  connector: schema(
    'connector',
    service('connectorRequest', [
      domain(
        'connectorType',
        ['rest', 'orchestration', 'ftp', 'database', 'openApi'],
        'connectionType',
        'connectorType',
        'endpointType',
      ),
      text('connectionName', 'connectionKey', 'connectionName'),
      text('httpMethod'),
      {
        ...text('endpointPath', 'endpoint', 'endpointOMWObjectName', 'endpointPath', 'uri'),
        effect: 'external',
      },
      field('bodyTemplate', 'string', ['messageBody', 'jsoncontentBody', 'bodyTemplate']),
      ...strings('endpointOMWObjectName', 'endpointType'),
      bool('fireAndForget'),
      field('groovyScript'),
    ]),
  ),
  message: schema('message', [
    ...service(
      'messageRequest',
      [
        text('subject'),
        { ...text('body', 'message_text', 'body'), effect: 'external' },
        ...shortcuts,
      ],
      'messageRequest.messageDetails.send_message_ext',
    ),
    bool('actionable'),
  ]),
  notification: schema('notification', [
    text('subject', 'messageSubject', 'subject'),
    text('body', 'messageBody', 'body'),
    ...shortcuts,
    bool('actionable'),
    bool('oncePerSubscriber'),
    ...strings('watchlistUDOName', 'scheduleUDOName'),
  ]),
  logic_extension: schema('logic_extension', [
    field('lexDefinition', 'json-string', ['lexDefinition'], {
      editorHint: { label: 'Definition', readOnly: true },
    }),
    list(
      'parameters',
      [
        text('name', 'name', 'dict'),
        text('dataType', 'dataType', 'type'),
        domain('ioType', ['in', 'out', 'both']),
      ],
      '$lex.structure',
      '$lex.parameters',
      '$lex.inputTypes',
      'parameters',
      'inputTypes',
    ),
    { ...list('statements', statement, '$lex.statements', 'statements'), effect: 'dynamic' },
  ]),
  report: schema(
    'report',
    service('launchUBERequest', [
      text('reportName', 'reportName', 'ubeName'),
      text('reportVersion', 'reportVersion', 'version'),
      bool('fireAndForget'),
      bool('overrideJobQueue'),
      field('jobQueue'),
    ]),
  ),
  schedule: schema('schedule', [
    field('cronString', 'string', ['cronString', 'cron'], { clearAliasesOnWrite: true }),
    field('interval', 'number'),
    field('intervalType', 'open-enum'),
    field('intervalMinutes', 'number'),
    bool('cronEnabled'),
    field('orchestrationName'),
  ]),
  connection: schema(
    'connection',
    [
      text('connectionType'),
      text('endpoint', 'endpoint', 'uri'),
      ...strings('environment', 'softCodingKey', 'role', 'owner'),
      field('user', 'string', ['user', 'username']),
      field('timeoutMs', 'number', ['policy.timeoutMs', 'policy.timeout', 'timeoutMs', 'timeout']),
      field('maxRetries', 'number', ['policy.maxRetries', 'maxRetries', 'retries']),
      field('useConnectionSecurity', 'boolean', [
        'policy.useConnectionSecurity',
        'useConnectionSecurity',
      ]),
      field('securityPolicy', 'string', [
        'policy.securityPolicy',
        'policy.name',
        'securityPolicy',
        'policyName',
      ]),
      field('oauthEnabled', 'boolean', ['oauth.enabled', 'oauthEnabled']),
      field('grantType', 'string', ['oauth.grantType', 'grantType']),
      field('tokenUrl', 'string', ['oauth.tokenUrl', 'tokenUrl']),
      field('clientId', 'string', ['oauth.clientId', 'clientId']),
      field('scope', 'string', ['oauth.scope', 'scope']),
      field('proxyEnabled', 'boolean', ['proxy.enabled', 'useProxy', 'proxyEnabled']),
      field('proxyHost', 'string', ['proxy.host', 'proxy.proxyHost', 'proxyHost']),
      field('proxyPort', 'number', ['proxy.port', 'proxy.proxyPort', 'proxyPort']),
      field('proxyUser', 'string', ['proxy.user', 'proxy.proxyUser', 'proxyUser']),
      field('nonProxyHosts', 'string', ['proxy.nonProxyHosts', 'nonProxyHosts']),
      field('providerType', 'string', ['provider.providerType', 'provider.type', 'providerType']),
      field('driverClass', 'string', ['provider.driverClass', 'driverClass']),
      list(
        'properties',
        [field('key', 'string', ['key', 'name']), field('value')],
        'provider.properties',
        'properties',
      ),
      field('password', 'string', ['password'], {
        editorHint: { label: 'Password', readOnly: true },
      }),
      field('apiKey', 'string', ['apiKey'], { editorHint: { label: 'API key', readOnly: true } }),
      field('clientSecret', 'string', ['oauth.clientSecret', 'clientSecret'], {
        editorHint: { label: 'Client secret', readOnly: true },
      }),
      field('accessToken', 'string', ['oauth.accessToken', 'accessToken'], {
        editorHint: { label: 'Access token', readOnly: true },
      }),
      field('proxyPassword', 'string', ['proxy.proxyPassword', 'proxy.password', 'proxyPassword'], {
        editorHint: { label: 'Proxy password', readOnly: true },
      }),
    ].map((f) => ({ ...f, effect: 'external' as const })),
  ),
  cross_reference: schema('cross_reference', [
    text('crossReferenceType'),
    field('objectType'),
    field('inputKeys', 'string-array'),
    field('outputKeys', 'string-array'),
    bool('outbound'),
    field('thirdPartyAppId'),
    list('mappings', [
      text('inputKey', 'inputKey', 'input'),
      text('outputValue', 'outputValue', 'output'),
    ]),
  ]),
  whitelist: schema('whitelist', [
    field('entries', 'string-array', ['entries', 'inputKeys'], { required: true }),
    field('inputKeys', 'string-array'),
    field('objectType'),
  ]),
  watchlist_request: schema(
    'watchlist_request',
    service('watchlistRequest', [
      text('watchlistId', 'watchlistObjectName', 'watchlistName', 'watchlistId'),
      bool('forceUpdate'),
      ...strings('application', 'formName', 'version'),
    ]),
  ),
  attachment_request: schema(
    'attachment_request',
    service(
      'attachments',
      [
        text('structureName', 'moStructure', 'structureName', 'blobTableDetails.tableName'),
        { ...text('action', 'action', 'blobTableDetails.crudOp'), effect: 'dynamic' },
        field('mediaObjectKey', 'string', ['moKey', 'mediaObjectKey']),
        field('isBlobTable', 'boolean', ['blobTable', 'isBlobTable']),
        field('blobTableName', 'string', ['blobTableDetails.tableName', 'blobTableName']),
        field('blobCrudOp', 'open-enum', ['blobTableDetails.crudOp', 'blobCrudOp'], {
          knownValues: ['INSERT', 'UPDATE', 'DELETE', 'SELECT'],
          effect: 'write',
        }),
        field('blobColumnAlias', 'string', ['blobTableDetails.blobColumnAlias', 'blobColumnAlias']),
        field('blobFileName', 'string', ['blobTableDetails.fileName', 'blobFileName']),
      ],
      '',
    ),
  ),
  workflow: schema('workflow', [
    text('processName', 'processName', 'workflowName'),
    ...strings('version', 'action'),
    field('status', 'string', ['status'], { editorHint: { label: 'Status', readOnly: true } }),
  ]),
  widget: schema('widget', [
    text('widgetType'),
    field('orchestrationName'),
    field('refreshIntervalSeconds', 'number'),
  ]),
  jet_development: schema('jet_development', [
    text('application'),
    ...strings('formName', 'version', 'entryPoint'),
  ]),
}

/** Look up a Studio family by catalog ID. @public */
export function getFamilySchema(componentId: StudioComponentId): FamilySchema {
  return STUDIO_FAMILY_SCHEMAS[componentId]
}

function findField(schema: FamilySchema, id: string): FamilyFieldSpec {
  const result = schema.fields.find((f) => f.id === id)
  if (!result) {
    throw new RangeError('Unknown field ' + schema.componentId + '.' + id)
  }
  return result
}

function activePaths(field: FamilyFieldSpec, snapshot: Snapshot): readonly Path[] {
  if (
    field.containerSeed?.type !== 'attachments' ||
    !['action', 'structureName'].includes(field.id)
  ) {
    return field.paths
  }
  const step = readWirePath(snapshot, ['serviceRequestSteps', 0]).value
  if (!step || typeof step !== 'object') {
    return field.paths
  }
  if (!('blobTableDetails' in step) && !('blobTable' in step && step.blobTable === true)) {
    return field.paths
  }
  return field.paths.filter((path) => path[2] === 'blobTableDetails')
}

function transformationPath(
  field: FamilyFieldSpec,
  paths: readonly Path[],
  snapshot: Snapshot,
): Path | undefined {
  // Transformation direction depends on the complete pair, including for missing leaves.
  if (
    (field.id === 'source' || field.id === 'target') &&
    paths[0]?.[0] === (field.id === 'source' ? 'input' : 'output')
  ) {
    const source = field.id === 'source'
    if ('output' in snapshot || !('mapFrom' in snapshot || 'value' in snapshot)) {
      return [source ? 'input' : 'output']
    }
    const from = 'mapFrom' in snapshot ? 'mapFrom' : 'value'
    return [source ? from : 'input']
  }
  return undefined
}

function selectedPath(
  field: FamilyFieldSpec,
  paths: readonly Path[],
  snapshot: Snapshot,
): Path | undefined {
  if (field.codec === 'array') {
    const array = paths.find((path) => Array.isArray(readWirePath(snapshot, path).value))
    if (array) {
      return array
    }
  }
  return (
    transformationPath(field, paths, snapshot) ??
    paths.find((path) => readWirePath(snapshot, path).present)
  )
}

function hasFlatService(field: FamilyFieldSpec, snapshot: Snapshot): boolean {
  if (!field.containerSeed || 'serviceRequestSteps' in snapshot) {
    return false
  }
  const paths = flatServicePaths.get(field.containerSeed)
  return paths?.some((path) => readWirePath(snapshot, path).present) ?? false
}

/** Chooses the existing spelling first and a matching container for absent fields. @public */
export function schemaFieldPath(
  field: FamilyFieldSpec,
  snapshot: Readonly<Record<string, unknown>>,
): readonly WirePathSegment[] {
  const paths = activePaths(field, snapshot)
  const existing = selectedPath(field, paths, snapshot)
  if (existing) {
    return existing
  }
  const primary = paths[0]
  if (!primary) {
    throw new RangeError('Missing wire path for ' + field.id)
  }
  if (Object.keys(snapshot).length === 0) {
    return primary
  }
  if (hasFlatService(field, snapshot)) {
    const flat = field.paths.filter((path) => path[0] !== 'serviceRequestSteps')
    return flat.find((p) => p[0] === field.id) ?? flat[0] ?? primary
  }
  if (typeof primary[0] === 'object' && !(primary[0].jsonKey in snapshot)) {
    return field.paths.find((p) => typeof p[0] === 'string') ?? primary
  }
  return (
    paths.find((path) => path.length > 1 && readWirePath(snapshot, path.slice(0, -1)).present) ??
    primary
  )
}

/** Decode one field without assigning a default for an invalid or absent value. @public */
export function readSchemaField(
  schema: FamilySchema,
  snapshot: Readonly<Record<string, unknown>>,
  fieldId: string,
): unknown {
  const spec = findField(schema, fieldId)
  const path = schemaFieldPath(spec, snapshot)
  const raw = readWirePath(snapshot, path).value
  if (spec.codec === 'json-string') {
    return readWirePath(snapshot, [{ jsonKey: formatWirePath(path) }]).value
  }
  if (spec.codec === 'open-enum') {
    return parseOpenDomain(raw, spec.knownValues ?? [], true)
  }
  return decodeField(spec.codec, raw)
}

function decodeField(codec: FieldValueCodec, raw: unknown): unknown {
  if (codec === 'number') {
    return numberValue(raw)
  }
  if (codec === 'record') {
    return raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : undefined
  }
  return decodeSimple(codec, raw)
}
function numberValue(raw: unknown): number | undefined {
  if (typeof raw === 'string' && raw.trim() !== '') {
    return Number.isFinite(Number(raw)) ? Number(raw) : undefined
  }
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : undefined
}
function decodeSimple(codec: FieldValueCodec, raw: unknown): unknown {
  if (codec === 'string-array') {
    return Array.isArray(raw) ? raw.filter((value) => typeof value === 'string') : undefined
  }
  if (codec === 'array') {
    return Array.isArray(raw) ? raw : undefined
  }
  if (codec === 'string' && typeof raw === 'number') {
    return String(raw)
  }
  return typeof raw === codec ? raw : undefined
}

function stringListValue(value: unknown, raw: unknown): unknown {
  if (Array.isArray(raw) && raw.some((item) => typeof item !== 'string')) {
    const strings: unknown[] = Array.isArray(value) ? value : []
    let i = 0
    const mixed: unknown[] = []
    for (const item of raw) {
      if (typeof item !== 'string') {
        mixed.push(item)
      } else if (i < strings.length) {
        mixed.push(strings[i++])
      }
    }
    return [...mixed, ...strings.slice(i)]
  }
  return value
}

function encodedValue(spec: FamilyFieldSpec, value: unknown, raw: unknown): unknown {
  if (spec.codec === 'string-array') {
    return stringListValue(value, raw)
  }
  if (spec.codec === 'open-enum' && value && typeof value === 'object' && 'value' in value) {
    return value.value
  }
  if (spec.codec === 'number' && typeof raw === 'string' && typeof value === 'number') {
    return String(value)
  }
  if (spec.codec === 'json-string' && typeof value === 'object') {
    return JSON.stringify(value)
  }
  return value
}

function seedPatches(
  spec: FamilyFieldSpec,
  snapshot: Snapshot,
  path: Path,
  value: unknown,
): WirePatch[] {
  const patches: WirePatch[] = []
  if (
    spec.containerSeed &&
    path[0] === 'serviceRequestSteps' &&
    !readWirePath(snapshot, path.slice(0, 2)).present &&
    value !== undefined
  ) {
    for (const [key, seed] of Object.entries(spec.containerSeed)) {
      patches.push({ op: 'set', path: [...path.slice(0, 2), key], value: seed })
    }
  }
  return patches
}

function opaqueLexOperand(fieldId: string, value: unknown): boolean {
  return (
    ['target', 'expression', 'condition'].includes(fieldId) &&
    value !== null &&
    typeof value === 'object'
  )
}

function clearAliases(spec: FamilyFieldSpec, path: Path, value: unknown): boolean {
  return (
    spec.clearAliasesOnWrite === true ||
    (value === undefined &&
      (spec.id === 'bodyTemplate' || (spec.id === 'source' && path[0] === 'source')))
  )
}

/** Emit only edits to the chosen native spelling and explicitly conflicting aliases. @public */
export function buildFieldPatches(
  schema: FamilySchema,
  snapshot: Readonly<Record<string, unknown>>,
  fieldId: string,
  nextValue: unknown,
): readonly WirePatch[] {
  const spec = findField(schema, fieldId)
  const path = schemaFieldPath(spec, snapshot)
  const current = readWirePath(snapshot, path)
  const value = encodedValue(spec, nextValue, current.value)
  if (!diffWireTrees(current.value, value).length) {
    return []
  }
  if (
    nextValue !== undefined &&
    !diffWireTrees(readSchemaField(schema, snapshot, fieldId), nextValue).length
  ) {
    return []
  }
  if (schema.componentId === 'logic_extension' && opaqueLexOperand(fieldId, current.value)) {
    throw new TypeError(
      'This Logic Extension expression contains unsupported data and cannot be changed.',
    )
  }
  const patches = seedPatches(spec, snapshot, path, value)
  if (value === undefined) {
    patches.push({ op: 'clear', path })
  } else {
    patches.push({ op: 'set', path, value })
  }
  if (clearAliases(spec, path, value)) {
    for (const alias of spec.paths) {
      if (alias !== path && readWirePath(snapshot, alias).present) {
        patches.push({ op: 'clear', path: alias })
      }
    }
  }
  return patches
}

function header(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim() : ''
}

/** Keep long descriptions separate when a short description is present. @public */
export function buildHeaderPatches(
  snapshot: Readonly<Record<string, unknown>>,
  nextName: string,
  nextDescription: string,
  fallbackName: string,
): readonly WirePatch[] {
  const patches: WirePatch[] = []
  if (nextName !== (header(snapshot.name) || fallbackName)) {
    patches.push({ op: 'set', path: ['name'], value: nextName })
  }
  if (nextDescription !== (header(snapshot.shortDesc) || header(snapshot.description))) {
    const key =
      'shortDesc' in snapshot || !('description' in snapshot) ? 'shortDesc' : 'description'
    patches.push({ op: 'set', path: [key], value: nextDescription })
  }
  return patches
}

/** A field displayed without an editing control. @public */
export interface KeptAsSavedEntry {
  readonly path: string
  readonly key: string
  readonly value: unknown
  readonly reason: 'unmodeled' | 'unverified-wire-spelling' | 'read-only'
  readonly specRef?: string | undefined
  readonly note?: string | undefined
}

interface WireNode {
  children: Map<string, WireNode>
  modeled: boolean
  field?: FamilyFieldSpec
  gate?: UnverifiedWireSpellingSpec
}

function segmentsOf(path: string): string[] {
  return path
    .replaceAll(/\[(\d*)\](?=\.|$)/g, (_, index: string) => '.' + (index || '[]'))
    .split('.')
}

function addPath(root: WireNode, keys: string[], modeled: boolean): WireNode {
  let node = root
  for (const key of keys) {
    // Service schemas project only row zero. Complex query filters span every block.
    const segment = key === '[]' && node.children.has('0') ? '0' : key
    const child: WireNode = node.children.get(segment) ?? { children: new Map(), modeled }
    node.children.set(segment, child)
    node = child
  }
  return node
}

function rowLayout(
  field: FamilyFieldSpec,
  prefix: WireNode,
  id: StudioComponentId,
  name: string,
): WireNode | undefined {
  if (field.items?.length === 0) {
    // Step and statement branches contain the same row layout as their parent.
    return prefix
  }
  if (!field.items && field.codec !== 'string-array') {
    return undefined
  }
  const row: WireNode = { children: new Map(), modeled: true }
  collectPaths(field.items ?? [], row, id, name + '[].')
  if (field.id === 'statements') {
    for (const layout of Object.values(lexStatementFields)) {
      collectPaths(layout, row, id)
    }
  }
  return row
}

function collectPaths(
  fields: readonly FamilyFieldSpec[],
  prefix: WireNode,
  id: StudioComponentId,
  primary = '',
): void {
  for (const field of fields) {
    const name = primary + formatWirePath(field.paths[0] ?? [])
    const gateInfo = unverified(id, name)
    const row = rowLayout(field, prefix, id, name)
    for (const path of field.paths) {
      const keys = path.map((part, i) => {
        if (path[i - 1] === 'complexQuery') {
          return '[]'
        }
        return typeof part === 'object' ? part.jsonKey : String(part)
      })
      const node = addPath(prefix, keys, true)
      node.field = field
      if (gateInfo) {
        node.gate = gateInfo
      } else {
        delete node.gate
      }
      if (row) {
        node.children.set('[]', row)
      }
    }
  }
}

function knownPaths(schema: FamilySchema): WireNode {
  const root: WireNode = { children: new Map(), modeled: true }
  collectPaths(schema.fields, root, schema.componentId)
  for (const item of UNVERIFIED_WIRE_SPELLINGS) {
    if (item.componentId !== schema.componentId) {
      continue
    }
    for (const path of item.wirePaths) {
      addPath(root, segmentsOf(path), false).gate = item
    }
  }
  return root
}

const modeled = new Map(
  Object.values(STUDIO_FAMILY_SCHEMAS).map((s) => [s.componentId, knownPaths(s)]),
)
function wireNode(id: StudioComponentId, path: string): WireNode | undefined {
  let node = modeled.get(id)
  for (const key of segmentsOf(path)) {
    if (!node) {
      return undefined
    }
    node = node.children.get(key) ?? (/^\d+$/.test(key) ? node.children.get('[]') : undefined)
  }
  return node
}

/** Includes modeled fields and pending spellings. @public */
export function isWirePathKnown(componentId: StudioComponentId, dotPath: string): boolean {
  return wireNode(componentId, dotPath) !== undefined
}

/** Unknown and pending paths are both read-only. @public */
export function isWirePathVerified(componentId: StudioComponentId, dotPath: string): boolean {
  const node = wireNode(componentId, dotPath)
  return node?.modeled === true && !node.gate && node.field?.verified !== false
}

/** A verified path may still have a read-only editor. @public */
export function isWirePathEditable(componentId: StudioComponentId, dotPath: string): boolean {
  return (
    isWirePathVerified(componentId, dotPath) &&
    !wireNode(componentId, dotPath)?.field?.editorHint?.readOnly
  )
}

const lexListKeys = new Set<WirePathSegment | undefined>([
  'statements',
  ...Object.values(lexStatementFields).flatMap((fields) =>
    fields
      .filter((spec) => spec.id.endsWith('Statements'))
      .flatMap((spec) => spec.paths.map((path) => path.at(-1))),
  ),
])

function acceptsValue(node: WireNode, value: unknown): boolean {
  const codec = node.field?.codec
  if (codec === 'open-enum') {
    return parseOpenDomain(value, []) !== undefined
  }
  if (codec && decodeField(codec, value) !== undefined) {
    return true
  }
  if (!node.children.size || !value || typeof value !== 'object') {
    return false
  }
  return Array.isArray(value) === (node.children.has('[]') || node.children.has('0'))
}

/** Lists opaque subtrees once, descending into modeled containers and JSON definitions. @public */
export function extractKeptAsSavedEntries(
  componentId: StudioComponentId,
  rawSnapshot: Readonly<Record<string, unknown>>,
): readonly KeptAsSavedEntry[] {
  const entries: KeptAsSavedEntry[] = []
  function visit(raw: unknown, segments: Path, parent: WireNode | undefined): void {
    if (!parent || !raw || typeof raw !== 'object') {
      return
    }
    if (Array.isArray(raw)) {
      const statements = componentId === 'logic_extension' && lexListKeys.has(segments.at(-1))
      const strings = parent.field?.codec === 'string-array'
      raw.forEach((item: unknown, i) => {
        const row = [...segments, i]
        const path = formatWirePath(row)
        const saved = item as Snapshot
        const node = parent.children.get(String(i)) ?? parent.children.get('[]')
        if (strings && typeof item === 'string') {
          return
        }
        if (
          strings ||
          !item ||
          typeof item !== 'object' ||
          Array.isArray(item) ||
          !node ||
          (statements && !lexStatementKind(saved.type ?? saved.kind))
        ) {
          entries.push({ path, key: String(i), value: item, reason: 'unmodeled' })
          return
        }
        visit(item, row, node)
      })
      return
    }
    visitFields(raw, segments, parent)
  }
  function visitFields(raw: object, segments: Path, parent: WireNode): void {
    for (const [key, value] of Object.entries(raw)) {
      const child = [...segments, key]
      const path = formatWirePath(child)
      const node = parent.children.get(key)
      if (!node) {
        entries.push({ path, key, value, reason: 'unmodeled' })
        continue
      }
      const { gate: gateInfo, field } = node
      if (gateInfo) {
        entries.push({
          path,
          key,
          value,
          reason: 'unverified-wire-spelling',
          specRef: gateInfo.specSection,
          note: gateInfo.description,
        })
      } else if (field?.codec === 'json-string') {
        const inner = readWirePath(raw, [{ jsonKey: key }])
        if (decodeField('record', inner.value)) {
          visit(inner.value, child, node)
        } else {
          entries.push({ path, key, value, reason: 'unmodeled' })
        }
      } else if (field?.editorHint?.readOnly) {
        entries.push({ path, key, value, reason: 'read-only' })
      } else if (acceptsValue(node, value)) {
        visit(value, child, node)
      } else {
        entries.push({ path, key, value, reason: 'unmodeled' })
      }
    }
  }
  visit(rawSnapshot, [], modeled.get(componentId))
  return entries
}
