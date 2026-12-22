import type { IncomingMessage, ServerResponse } from 'node:http'

import { buildCanvasFixtures } from './canvas-fixtures.ts'

// Deterministic mock AIS Studio REST handler used exclusively by `scripts/shots.ts` to drive
// the OP1-A and OP2-B visual sign-off states (§9 of docs/ORCHESTRATOR_UX_SPEC.md) through the
// real `createStudioReadClient` and `/jderest/v2/defaultconfig` code paths.

interface ShotFixtureUdo {
  readonly omwObjectName: string
  readonly name: string
  readonly description: string
  readonly productCode: string
  readonly category: string
  readonly group: string
  readonly udoType: string
  readonly subType?: string
  readonly metaData: Record<string, unknown>
}

const STEPS_15 = buildCanvasFixtures()['steps-15']

const OP1A_UDOS: readonly ShotFixtureUdo[] = [
  {
    omwObjectName: 'ORCH_OP1A_FULL',
    name: 'ORCH_OrderFulfillment',
    description:
      'Checks lot availability, posts P4113 transfer, and shapes response outputs with escalation fallback.',
    productCode: '41',
    category: 'Warehouse',
    group: 'Reserved',
    udoType: 'ORCH',
    metaData: {
      name: 'ORCH_OrderFulfillment',
      description:
        'Checks lot availability, posts P4113 transfer, and shapes response outputs with escalation fallback.',
      productCode: '41',
      category: 'Warehouse',
      version: 'v3',
      inputFormat: 'Generic',
      stateful: true,
      requireStepId: true,
      statefulVersion: '2',
      monitorOnStart: true,
      monitoringLevel: ['ORCH_DETAILS', 'STEP_DETAILS'],
      scheduleUDOName: 'SCH_OP1A_15MIN',
      scheduleName: 'Every 15 minutes',
      fileInput: {
        acceptingFiles: true,
        overwriteFile: true,
        keepTempFiles: false,
        fileInputsRequired: true,
        fileList: [
          {
            fileNamePattern: '*.csv',
            contentType: 'text/csv',
            variableName: 'UploadedCsvFile',
            required: true,
          },
        ],
      },
      variableTypes: [
        { name: 'transferErrorJson', type: 'String', defaultValue: '' },
        { name: 'retryBatchId', type: 'String', defaultValue: 'B-01' },
      ],
      inputTypes: [
        { name: 'BranchPlant', type: 'String', required: true, defaultValue: 'M30' },
        { name: 'CustomerNumber', type: 'Numeric', required: true, defaultValue: '4242' },
        { name: 'OrderDate', type: 'Date - MM/dd/yyyy', required: false },
        {
          name: 'OrderLines',
          type: 'Array',
          required: true,
          array: [
            { name: 'ItemNumber', type: 'String', required: true },
            { name: 'Quantity', type: 'Numeric', required: true },
            { name: 'LotNumber', type: 'String', required: false },
          ],
        },
        { name: 'AttachmentFileName', type: 'String', required: false, defaultValue: 'orders.csv' },
        { name: 'PriorityCode', type: 'String', required: false, defaultValue: 'STD' },
      ],
      inputsToOutputMappings: [{ id: 'BranchPlant', name: 'BranchPlant', type: 'String' }],
      outputs: [{ name: 'LegacyBatchId', source: 'step_removed_legacy.BATCH', type: 'String' }],
      scriptLanguage: 'Groovy',
      groovyOutputScript: [
        'import java.util.HashMap',
        'HashMap<String, Object> main(HashMap inputMap) {',
        '  return inputMap',
        '}',
      ].join('\n'),
      orchestrationSteps: [
        {
          id: 'step_check_lot',
          name: 'Check the lot',
          type: 'ServiceRequest',
          subType: 'DATA_REQUEST',
          omwObjectName: 'SREQ_F41021_Availability',
          transformations: [
            { input: 'BranchPlant', output: 'BranchPlant' },
            { input: '', output: 'Company', defaultValue: '00001' },
            { input: 'DeletedUpstreamField', output: 'LegacyLotRef' },
          ],
          outputMappings: {
            formOutputMappings: [
              {
                formIndex: 0,
                name: 'F41021 Availability',
                outputMappings: [
                  { id: '1[20]', name: 'AvailableQty', type: 'Numeric' },
                  { id: '1[22]', name: 'LotStatus', type: 'String' },
                ],
                gridOutputMappings: [
                  {
                    name: 'Lot availability grid',
                    rowsOnly: true,
                    outputToFile: true,
                    outputFileName: 'lot-summary.csv',
                    outputType: 'CSV',
                    outputMappings: [
                      { id: '1[40]', name: 'ItemNumber', type: 'String' },
                      { id: '1[42]', name: 'QuantityOnHand', type: 'Numeric' },
                    ],
                  },
                ],
              },
            ],
          },
        },
        {
          id: 'step_post_transfer',
          name: 'Post the transfer',
          type: 'ServiceRequest',
          subType: 'FORM_REQUEST',
          omwObjectName: 'SREQ_P4113_Transfer',
          continueOnError: true,
          errorResponseVariable: 'transferErrorJson',
          additionalErrorText: 'Transfer failed during fulfillment',
          exceptionProcessType: 'ORCH',
          exceptionProcess: 'ORCH_OP1A_ESCALATE',
          exceptionProcessName: 'ORCH_FailureEscalation',
          exProcFireAndForget: false,
          excInputs: [
            { input: 'BranchPlant', output: 'Branch' },
            { input: 'transferErrorJson', output: 'ErrorPayload' },
          ],
          transformations: [
            { input: 'BranchPlant', output: 'BranchPlant' },
            { input: 'CustomerNumber', output: 'CustomerNumber' },
          ],
        },
      ],
    },
  },
  {
    omwObjectName: 'ORCH_OP1A_EMPTY',
    name: 'ORCH_EmptyDraft',
    description: 'Fresh orchestration with no inputs, steps, or outputs configured yet.',
    productCode: '55',
    category: 'Warehouse',
    group: 'Reserved',
    udoType: 'ORCH',
    metaData: {
      name: 'ORCH_EmptyDraft',
      description: 'Fresh orchestration with no inputs, steps, or outputs configured yet.',
      productCode: '55',
      version: 'v3',
      inputTypes: [],
      orchestrationSteps: [],
    },
  },
  {
    omwObjectName: 'ORCH_OP1A_15STEP',
    name: 'ORCH_Branched15',
    description: '15-step branched orchestration with nested True/False rules.',
    productCode: '41',
    category: 'Warehouse',
    group: 'Reserved',
    udoType: 'ORCH',
    metaData: {
      ...STEPS_15.metaData,
      name: 'ORCH_Branched15',
      description: '15-step branched orchestration with nested True/False rules.',
    },
  },
  {
    omwObjectName: 'ORCH_OP1A_READONLY',
    name: 'ORCH_SharedReadOnly',
    description: 'Shared production orchestration requiring reservation before edits.',
    productCode: '41',
    category: 'Warehouse',
    group: 'Shared',
    udoType: 'ORCH',
    metaData: {
      name: 'ORCH_SharedReadOnly',
      description: 'Shared production orchestration requiring reservation before edits.',
      productCode: '41',
      version: 'v3',
      inputTypes: [
        { name: 'BranchPlant', type: 'String', required: true, defaultValue: 'M30' },
        { name: 'ItemNumber', type: 'String', required: true, defaultValue: '210' },
      ],
      orchestrationSteps: [
        {
          id: 'step_ro_lookup',
          name: 'Check the lot',
          type: 'ServiceRequest',
          subType: 'DATA_REQUEST',
          omwObjectName: 'SREQ_F41021_Availability',
          transformations: [{ input: 'BranchPlant', output: 'BranchPlant' }],
        },
      ],
    },
  },
  {
    omwObjectName: 'ORCH_OP1A_ESCALATE',
    name: 'ORCH_FailureEscalation',
    description: 'Logs failed fulfillment transfers and alerts operations.',
    productCode: '41',
    category: 'Warehouse',
    group: 'Shared',
    udoType: 'ORCH',
    metaData: {
      name: 'ORCH_FailureEscalation',
      inputTypes: [
        { name: 'Branch', type: 'String', required: true },
        { name: 'ErrorPayload', type: 'String', required: true },
      ],
      orchestrationSteps: [],
    },
  },
  {
    omwObjectName: 'ORCH_OP2B_RETRY',
    name: 'ORCH_CheckAvailability',
    description: 'Check stock before fulfillment.',
    productCode: '41',
    category: 'Warehouse',
    group: 'Reserved',
    udoType: 'ORCH',
    metaData: {
      name: 'ORCH_CheckAvailability',
      version: 'v3',
      inputTypes: [{ name: 'BranchPlant', type: 'String', required: true }],
      orchestrationSteps: [
        {
          id: 'step_availability',
          name: 'Check availability',
          type: 'ServiceRequest',
          subType: 'DATA_REQUEST',
          omwObjectName: 'SREQ_OP2B_FAIL',
          transformations: [{ input: 'BranchPlant', output: 'BranchPlant' }],
        },
      ],
    },
  },
]

const STEP_INPUTS_BY_UDO: Readonly<Record<string, readonly Record<string, unknown>[]>> = {
  'NTF_SyntheticStep_s15-lead': [{ name: 'Recipient', type: 'String', required: true }],
  'RULE_s15-rule-1': [{ name: 'Warehouse', type: 'String', required: true }],
  SREQ_F41021_Availability: [
    { name: 'BranchPlant', type: 'String', required: true },
    { name: 'Company', type: 'String', required: false },
    { name: 'WarehouseCode', type: 'String', required: true },
    { name: 'LegacyLotRef', type: 'String', required: false },
  ],
  SREQ_P4113_Transfer: [
    { name: 'BranchPlant', type: 'String', required: true },
    { name: 'CustomerNumber', type: 'Numeric', required: true },
  ],
  ORCH_OP1A_ESCALATE: [
    { name: 'Branch', type: 'String', required: true },
    { name: 'ErrorPayload', type: 'String', required: true },
  ],
}

const COMPONENT_TREES: Readonly<Record<string, readonly Record<string, unknown>[]>> = {
  ORCH: OP1A_UDOS.map((u) => ({
    attr: {
      omwObjectName: u.omwObjectName,
      name: u.name,
      description: u.description,
      prodCode: u.productCode,
      category: u.category,
      group: u.group,
      status: u.group,
      user: 'SHOTS_BA',
      dateTime: '2026-12-20 12:00:00',
    },
  })),
  SCHEDULE: [
    {
      attr: {
        omwObjectName: 'SCH_OP1A_15MIN',
        name: 'Every 15 minutes',
        description: 'Runs every 15 minutes during warehouse shifts.',
        prodCode: '41',
        group: 'Shared',
      },
    },
  ],
  SREQ: [
    {
      attr: {
        omwObjectName: 'SREQ_F41021_Availability',
        name: 'F41021 Availability',
        description: 'Reads F41021 Item Location balances and lot hold status.',
        subType: 'DATA_REQUEST',
        prodCode: '41',
        group: 'Shared',
      },
    },
    {
      attr: {
        omwObjectName: 'SREQ_P4113_Transfer',
        name: 'P4113 Inventory Transfer',
        description: 'Submits P4113_W4113A inventory transfer.',
        subType: 'FORM_REQUEST',
        prodCode: '41',
        group: 'Shared',
      },
    },
  ],
}

function sendJson(response: ServerResponse, payload: unknown): void {
  response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(payload))
}

async function readJsonBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer))
  }
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (!text) {
    return {}
  }
  try {
    const parsed: unknown = JSON.parse(text)
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

const EXACT_RESPONSES: Readonly<Record<string, unknown>> = {
  '/jderest/v2/tokenrequest': {
    username: 'SHOTS_BA',
    environment: 'JDV920',
    role: '*ALL',
    userInfo: {
      token: 'shots-mock-token',
      alphaName: 'Shots Analyst',
      addressNumber: 6001,
      locale: 'en_US',
    },
  },
  '/jderest/v2/tokenrequest/validate': { isValidSession: true },
  // Groovy intentionally omitted so Output script displays the §4.3 runtime warning banner.
  '/jderest/v2/defaultconfig': { capabilities: ['orchestrator', 'Jython'], aisVersion: '9.2.26.2' },
  '/jderest/studio/getStudioVersion': {
    version: '9.2.26.2',
    defaultThreads: '10',
    maxThreads: '40',
  },
  '/jderest/studio/orchestrator/getAvailableOutputs': {
    outputs: [
      {
        stepId: 'step_check_lot',
        stepName: 'Check the lot',
        name: 'AvailableQty',
        type: 'Numeric',
        scope: 'step',
      },
      {
        stepId: 'step_check_lot',
        stepName: 'Check the lot',
        name: 'LotStatus',
        type: 'String',
        scope: 'step',
      },
    ],
  },
  '/jderest/discover': { orchestrations: [] },
  '/jderest/v3/open-api-catalog3': { paths: {} },
}

function resolveTreeListResponse(path: string): unknown {
  const parts = path.split('/').filter(Boolean)
  const udoType = decodeURIComponent(parts[4] ?? 'ORCH')
  const subType = parts[5] ? decodeURIComponent(parts[5]) : undefined
  const all = COMPONENT_TREES[udoType] ?? []
  return subType
    ? all.filter(
        (entry) => (entry['attr'] as Record<string, unknown> | undefined)?.['subType'] === subType,
      )
    : all
}

function resolveSingleUdoResponse(path: string): unknown {
  const parts = path.split('/').filter(Boolean)
  const udoType = decodeURIComponent(parts[4] ?? 'ORCH')
  const id = decodeURIComponent(parts[5] ?? '')
  const found = OP1A_UDOS.find((u) => u.omwObjectName === id || u.name === id)
  if (!found) {
    return {
      omwObjectName: id,
      name: id,
      udoType,
      group: 'Shared',
      metaData: { name: id, orchestrationSteps: [] },
    }
  }
  return { ...found, status: found.group }
}

const PREFIX_HANDLERS: readonly (readonly [
  string,
  (path: string, body: Record<string, unknown>) => unknown,
])[] = [
  [
    '/jderest/studio/udo/getActionSecurity/',
    (path) => ({
      udoType: decodeURIComponent(path.split('/').pop() ?? 'ORCH'),
      objectTypeEnabled: true,
      createAuthority: true,
      reserveAuthority: true,
      publishAuthority: false,
    }),
  ],
  [
    '/jderest/studio/udo/getcategories/',
    () => ({ categories: ['Warehouse', 'Manufacturing', 'Order Management'] }),
  ],
  ['/jderest/studio/udo/getTreeList/', (path) => resolveTreeListResponse(path)],
  ['/jderest/studio/udo/getTreeListForSubType/', (path) => resolveTreeListResponse(path)],
  ['/jderest/studio/udo/getSingle/', (path) => resolveSingleUdoResponse(path)],
  ['/jderest/studio/udo/dependencies/', () => ({ uses: [], usedBy: [] })],
  [
    '/jderest/studio/orchestrator/getStepInputs',
    (_path, body) => ({
      inputs:
        STEP_INPUTS_BY_UDO[
          typeof body['omwObjectName'] === 'string' ? body['omwObjectName'] : ''
        ] ?? [],
    }),
  ],
  [
    '/jderest/studio/orchestrator/getInputs',
    (_path, body) => ({
      inputs:
        STEP_INPUTS_BY_UDO[
          typeof body['omwObjectName'] === 'string' ? body['omwObjectName'] : ''
        ] ?? [],
    }),
  ],
]

function resolveMockAisPayload(path: string, body: Record<string, unknown>): unknown {
  if (Object.hasOwn(EXACT_RESPONSES, path)) {
    return EXACT_RESPONSES[path]
  }
  const matched = PREFIX_HANDLERS.find(([prefix]) => path.startsWith(prefix))
  return matched ? matched[1](path, body) : {}
}

/** Handles `/jderest/*` requests from Studio's real AIS REST & Studio Read clients during shots. */
export function handleMockAisStudioRoute(
  path: string,
  request: IncomingMessage,
  response: ServerResponse,
): boolean {
  if (!path.startsWith('/jderest/')) {
    return false
  }
  void readJsonBody(request).then((body) => {
    if (
      path.startsWith('/jderest/studio/orchestrator/getStepInputs') &&
      body['omwObjectName'] === 'SREQ_OP2B_FAIL'
    ) {
      response
        .writeHead(500, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ message: 'Availability service unavailable.' }))
      return
    }
    sendJson(response, resolveMockAisPayload(path, body))
  })
  return true
}
