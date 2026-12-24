import type { DiscoveredOrchestration } from '@tamesystems/rondo-host'

import { createOfflineSchedulerJobs } from './debugger-scheduler.ts'
import type {
  StudioAvailableOutputInfo,
  StudioFormControlInfo,
  StudioFormSummary,
  StudioReadClient,
  StudioReadCoverageResult,
  StudioSchedulerData,
  StudioSingleUdoResponse,
  StudioStepInputInfo,
  StudioTableColumnInfo,
  StudioVersionSummary,
} from './studio-client.ts'
import type {
  OpenApiOperationSummary,
  StudioComponentId,
  StudioUdoType,
  StudioVersionInfo,
  UdoActionSecurity,
  UdoCatalogItem,
  UdoDependencyRef,
} from './udo-catalog.ts'

// Vendor-neutral Offline Studio Sandbox providing realistic JD Edwards 9.2.26.2 Orchestrations,
// Form Requests, Data Requests, Rules, Connectors, Notifications, and Schedules so users can
// explore, graph, diff, lint, and dry-run orchestrations immediately without a live JDE server.

interface SampleUdoFixture {
  readonly item: UdoCatalogItem
  readonly metaData: Record<string, unknown>
  readonly dependencies: readonly UdoDependencyRef[]
}

// EnterpriseOne wire discriminators: these three are native step types; every other kind is a ServiceRequest with a subType.
const NATIVE_STEP_TYPES: Readonly<Record<string, string>> = {
  RULE: 'Rule',
  NTF: 'Notification',
  LEX: 'LogicExtension',
}
// A step of the large fulfillment sample; `maps` pairs each value source with a component input.
const step = (
  id: string,
  name: string,
  omwObjectName: string,
  kind: string,
  maps: Record<string, string> = {},
  extra: Record<string, unknown> = {},
) => ({
  id: `step_${id}`,
  name,
  ...(NATIVE_STEP_TYPES[kind]
    ? { type: NATIVE_STEP_TYPES[kind] }
    : { type: 'ServiceRequest', subType: kind }),
  omwObjectName,
  transformations: Object.entries(maps).map(([input, output]) => ({ input, output })),
  ...extra,
})
const uses = (omwObjectName: string, name: string, udoType: StudioUdoType): UdoDependencyRef => ({
  direction: 'uses',
  omwObjectName,
  name,
  udoType,
  lifecycle: 'shared',
})
const stock = (id: string, name: string, extra?: Record<string, unknown>) =>
  step(
    id,
    name,
    'SREQ_F41021_Availability',
    'DATA_REQUEST',
    {
      BranchPlant: 'F41021.MCU',
      'OrderLines.ItemNumber': 'F41021.LITM',
      'OrderLines.Location': 'F41021.LOCN',
      'OrderLines.LotNumber': 'F41021.LOTN',
    },
    extra,
  )
const enough = (id: string, name: string, trueActions: unknown[], falseActions: unknown[]) =>
  step(
    id,
    name,
    'RULE_LotActiveAndAvailable',
    'RULE',
    { 'OrderLines.Quantity': 'RequestedQty', 'step_check_stock.PQOH': 'AvailableQty' },
    { trueActions, falseActions },
  )
const transfer = (id: string, name: string, maps: Record<string, string> = {}) =>
  step(id, name, 'SREQ_P4113_Transfer', 'FORM_REQUEST', {
    BranchPlant: 'BranchPlant',
    'OrderLines.ItemNumber': 'ItemNumber',
    'OrderLines.Location': 'FromLocation',
    StagingLocation: 'ToLocation',
    ...maps,
  })
const shortage = (id: string, name: string) =>
  step(id, name, 'NTF_InventoryShortage', 'NTF', {
    'OrderLines.ItemNumber': 'Item',
    'OrderLines.LotNumber': 'Lot',
    BranchPlant: 'BranchPlant',
  })
const label = (id: string, name: string) =>
  step(id, name, 'SREQ_PlantLabelConnector', 'CONNECTOR', { OrderNumber: 'WorkOrder' })

// The transfer in the first branch leaves the required Quantity input unmapped on purpose.
const FULFILLMENT_STEPS = [
  step('lookup_customer', 'Look up the customer', 'SREQ_F0101_Lookup', 'DATA_REQUEST', {
    CustomerNumber: 'F0101.AN8',
  }),
  step('credit', 'Check credit exposure', 'LEX_CreditExposure', 'LEX', {
    CustomerNumber: 'CustomerAN8',
  }),
  stock('check_stock', 'Check stock for each line', { iterateOver: 'OrderLines' }),
  enough(
    'stock_ok',
    'Enough stock?',
    [
      step(
        'format_lot',
        'Normalize the lot barcode',
        'SREQ_FormatGs1Barcode',
        'CUSTOM',
        {},
        { iterateOver: 'OrderLines' },
      ),
      transfer('stage', 'Stage the stock'),
      enough(
        'lot_ok',
        'Lot still active?',
        [
          step('complete', 'Complete the work order', 'SREQ_P31114_Completion', 'FORM_REQUEST', {
            OrderNumber: 'OrderNumber',
            'OrderLines.Quantity': 'QtyCompleted',
            ScrapQuantity: 'QtyScrapped',
          }),
          label('print', 'Print the shipping label'),
        ],
        [shortage('notify_held', 'Alert the lead about a held lot')],
      ),
    ],
    [
      shortage('notify_short', 'Alert the lead about a shortage'),
      step('find_work_order', 'Find the supply work order', 'SREQ_F4801_Header', 'DATA_REQUEST', {
        OrderNumber: 'F4801.DOCO',
      }),
      stock('recheck', 'Check other locations'),
      enough(
        'alternate_ok',
        'Stock elsewhere?',
        [
          transfer('transfer_alternate', 'Move stock from the other location', {
            'OrderLines.Quantity': 'Quantity',
          }),
          label('label_alternate', 'Print the replenishment label'),
        ],
        [shortage('notify_backorder', 'Report a backorder')],
      ),
    ],
  ),
]

const SAMPLE_FIXTURES: readonly SampleUdoFixture[] = [
  {
    item: {
      componentId: 'orchestration',
      udoType: 'ORCH',
      omwObjectName: 'ORCH_260101001',
      name: 'ORCH_InventoryTransfer',
      description:
        'Validates source lot availability and executes P4113 inventory transfer with alert fallback.',
      productCode: '41',
      category: 'Warehouse',
      group: 'Shared',
      lifecycle: 'shared',
      updatedAt: '2026-11-18 14:22:00',
      owner: 'JDE_DEV',
    },
    metaData: {
      name: 'ORCH_InventoryTransfer',
      description:
        'Validates source lot availability and executes P4113 inventory transfer with alert fallback.',
      productCode: '41',
      category: 'Warehouse',
      version: 'v3',
      stateful: false,
      monitoringEnabled: true,
      inputTypes: [
        { name: 'BranchPlant', type: 'String', required: true, defaultValue: 'M30' },
        { name: 'ItemNumber', type: 'String', required: true, defaultValue: '210' },
        { name: 'FromLocation', type: 'String', required: true, defaultValue: 'A01' },
        { name: 'ToLocation', type: 'String', required: true, defaultValue: 'B02' },
        { name: 'LotNumber', type: 'String', defaultValue: 'LOT-2601' },
        { name: 'Quantity', type: 'Numeric', required: true, defaultValue: '10' },
      ],
      outputs: [
        { name: 'DocumentNumber', source: 'P4113_W4113A.DOC', type: 'String' },
        { name: 'Status', source: 'RuleResult', type: 'String' },
      ],
      orchestrationSteps: [
        {
          id: 'step_lookup_lot',
          name: 'Check the lot',
          type: 'ServiceRequest',
          subType: 'DATA_REQUEST',
          omwObjectName: 'SREQ_F41021_Availability',
          description: 'Reads on-hand quantity and lot hold status from F41021.',
          transformations: [
            { input: 'BranchPlant', output: 'F41021.MCU' },
            { input: 'ItemNumber', output: 'F41021.LITM' },
            { input: 'FromLocation', output: 'F41021.LOCN' },
            { input: 'LotNumber', output: 'F41021.LOTN' },
          ],
        },
        {
          id: 'step_rule_lot_ok',
          name: 'Enough quantity?',
          type: 'Rule',
          omwObjectName: 'RULE_LotActiveAndAvailable',
          description: 'Passes when the lot is active and holds at least the requested quantity.',
          transformations: [
            { input: 'Quantity', output: 'RequestedQty' },
            { input: 'step_lookup_lot.PQOH', output: 'AvailableQty' },
          ],
          trueActions: [
            {
              id: 'step_p4113_transfer',
              name: 'Post the transfer',
              type: 'ServiceRequest',
              subType: 'FORM_REQUEST',
              omwObjectName: 'SREQ_P4113_Transfer',
              description: 'Submits the P4113_W4113A transfer, which writes F4111.',
              errorHandler: 'NTF_TransferFailureAlert',
              transformations: [
                { input: 'BranchPlant', output: 'BranchPlant' },
                { input: 'ItemNumber', output: 'ItemNumber' },
                { input: 'FromLocation', output: 'FromLocation' },
                { input: 'ToLocation', output: 'ToLocation' },
                { input: 'Quantity', output: 'Quantity' },
              ],
            },
          ],
          falseActions: [
            {
              id: 'step_notify_hold',
              name: 'Alert the lead',
              type: 'Notification',
              omwObjectName: 'NTF_InventoryShortage',
              description: 'Sends warehouse alert when lot is on hold or short.',
              transformations: [
                { input: 'ItemNumber', output: 'Item' },
                { input: 'LotNumber', output: 'Lot' },
              ],
            },
          ],
        },
      ],
    },
    dependencies: [
      {
        direction: 'uses',
        omwObjectName: 'SREQ_260101010',
        name: 'SREQ_F41021_Availability',
        udoType: 'SREQ',
        udoSubtype: 'DATA_REQUEST',
        description: 'F41021 Item Location availability query',
        lifecycle: 'shared',
      },
      {
        direction: 'uses',
        omwObjectName: 'RULE_260101011',
        name: 'RULE_LotActiveAndAvailable',
        udoType: 'RULE',
        udoSubtype: 'RULE',
        description: 'Checks active lot status and on-hand balance',
        lifecycle: 'shared',
      },
      {
        direction: 'uses',
        omwObjectName: 'SREQ_260101012',
        name: 'SREQ_P4113_Transfer',
        udoType: 'SREQ',
        udoSubtype: 'FORM_REQUEST',
        description: 'P4113_W4113A Inventory Transfer form request',
        lifecycle: 'shared',
      },
      {
        direction: 'uses',
        omwObjectName: 'NTF_260101013',
        name: 'NTF_InventoryShortage',
        udoType: 'NTF',
        description: 'Warehouse supervisor shortage notification',
        lifecycle: 'shared',
      },
      {
        direction: 'usedBy',
        omwObjectName: 'SCH_260101040',
        name: 'Nightly restock',
        udoType: 'SCHEDULE',
        lifecycle: 'shared',
      },
    ],
  },
  {
    item: {
      componentId: 'orchestration',
      udoType: 'ORCH',
      omwObjectName: 'ORCH_260101002',
      name: 'ORCH_WorkOrderCompletion',
      description:
        'Completes shop-floor work order in P31114 and sends ZPL label payload to plant print service.',
      productCode: '31',
      category: 'Manufacturing',
      group: 'Reserved',
      lifecycle: 'reserved',
      updatedAt: '2026-12-04 09:15:00',
      owner: 'MFG_ENG',
    },
    metaData: {
      name: 'ORCH_WorkOrderCompletion',
      description:
        'Completes shop-floor work order in P31114 and sends ZPL label payload to plant print service.',
      productCode: '31',
      category: 'Manufacturing',
      version: 'v3',
      stateful: false,
      inputTypes: [
        { name: 'WorkOrderNumber', type: 'String', required: true, defaultValue: '100452' },
        { name: 'BranchPlant', type: 'String', required: true, defaultValue: 'M30' },
        { name: 'QuantityCompleted', type: 'Numeric', required: true, defaultValue: '24' },
        { name: 'ScrapQuantity', type: 'Numeric', defaultValue: '0' },
      ],
      outputs: [{ name: 'CompletionDoc', source: 'P31114_W31114A.DOC', type: 'String' }],
      orchestrationSteps: [
        {
          id: 'step_read_wo',
          name: 'Fetch Work Order Header (F4801)',
          type: 'ServiceRequest',
          subType: 'DATA_REQUEST',
          omwObjectName: 'SREQ_F4801_Header',
          transformations: [{ input: 'WorkOrderNumber', output: 'F4801.DOCO' }],
        },
        {
          id: 'step_complete_wo',
          name: 'Complete Work Order (P31114)',
          type: 'ServiceRequest',
          subType: 'FORM_REQUEST',
          omwObjectName: 'SREQ_P31114_Completion',
          continueOnError: true,
          transformations: [
            { input: 'WorkOrderNumber', output: 'OrderNumber' },
            { input: 'QuantityCompleted', output: 'QtyCompleted' },
            { input: 'ScrapQuantity', output: 'QtyScrapped' },
          ],
        },
        {
          id: 'step_print_connector',
          name: 'Dispatch Label Webhook',
          type: 'ServiceRequest',
          subType: 'CONNECTOR',
          omwObjectName: 'SREQ_PlantLabelConnector',
          transformations: [{ input: 'WorkOrderNumber', output: 'WorkOrder' }],
        },
      ],
    },
    dependencies: [
      {
        direction: 'uses',
        omwObjectName: 'SREQ_260101020',
        name: 'SREQ_F4801_Header',
        udoType: 'SREQ',
        udoSubtype: 'DATA_REQUEST',
        lifecycle: 'shared',
      },
      {
        direction: 'uses',
        omwObjectName: 'SREQ_260101021',
        name: 'SREQ_P31114_Completion',
        udoType: 'SREQ',
        udoSubtype: 'FORM_REQUEST',
        lifecycle: 'shared',
      },
      {
        direction: 'uses',
        omwObjectName: 'SREQ_260101022',
        name: 'SREQ_PlantLabelConnector',
        udoType: 'SREQ',
        udoSubtype: 'CONNECTOR',
        lifecycle: 'draft',
      },
    ],
  },
  {
    item: {
      componentId: 'orchestration',
      udoType: 'ORCH',
      omwObjectName: 'ORCH_260101003',
      name: 'ORCH_CustomerLookup',
      description: 'Retrieves Address Book customer profile and credit status.',
      productCode: '01',
      category: 'Order Management',
      group: 'Shared',
      lifecycle: 'shared',
      updatedAt: '2026-10-29 11:02:00',
      owner: 'JDE_DEV',
    },
    metaData: {
      name: 'ORCH_CustomerLookup',
      description: 'Retrieves Address Book customer profile and credit status.',
      productCode: '01',
      category: 'Order Management',
      version: 'v3',
      inputTypes: [{ name: 'AddressNumber', type: 'String', required: true, defaultValue: '4242' }],
      outputs: [
        { name: 'AlphaName', source: 'F0101.ALPH', type: 'String' },
        { name: 'CreditLimit', source: 'F03012.ACL', type: 'Numeric' },
      ],
      orchestrationSteps: [
        {
          id: 'step_ab_read',
          name: 'Query F0101 Address Book',
          type: 'ServiceRequest',
          subType: 'DATA_REQUEST',
          omwObjectName: 'SREQ_F0101_Lookup',
          transformations: [{ input: 'AddressNumber', output: 'F0101.AN8' }],
        },
        {
          id: 'step_credit_eval',
          name: 'Evaluate Credit Limit Extension',
          type: 'LogicExtension',
          omwObjectName: 'LEX_CreditExposure',
          transformations: [{ input: 'AddressNumber', output: 'CustomerAN8' }],
        },
      ],
    },
    dependencies: [
      {
        direction: 'uses',
        omwObjectName: 'LEX_260101030',
        name: 'LEX_CreditExposure',
        udoType: 'LEX',
        description: 'Calculates open AR + unbilled SO exposure',
        lifecycle: 'shared',
      },
    ],
  },
  {
    item: {
      componentId: 'form_request',
      udoType: 'SREQ',
      udoSubtype: 'FORM_REQUEST',
      omwObjectName: 'SREQ_260101012',
      name: 'SREQ_P4113_Transfer',
      description: 'Submits Inventory Transfers (P4113_W4113A).',
      productCode: '41',
      group: 'Shared',
      lifecycle: 'shared',
    },
    metaData: {
      name: 'SREQ_P4113_Transfer',
      application: 'P4113',
      formName: 'P4113_W4113A',
      version: 'ZJDE0001',
      inputTypes: [
        { name: 'BranchPlant', type: 'String', required: true },
        { name: 'ItemNumber', type: 'String', required: true },
        { name: 'Quantity', type: 'Numeric', required: true },
      ],
      formActions: [{ controlID: '12', command: 'DoAction' }],
      orchestrationSteps: [],
    },
    dependencies: [
      {
        direction: 'usedBy',
        omwObjectName: 'ORCH_260101001',
        name: 'ORCH_InventoryTransfer',
        udoType: 'ORCH',
        lifecycle: 'shared',
      },
    ],
  },
  {
    item: {
      componentId: 'data_request',
      udoType: 'SREQ',
      udoSubtype: 'DATA_REQUEST',
      omwObjectName: 'SREQ_260101010',
      name: 'SREQ_F41021_Availability',
      description: 'Queries F41021 Item Location balances and lot status.',
      productCode: '41',
      group: 'Shared',
      lifecycle: 'shared',
    },
    metaData: {
      name: 'SREQ_F41021_Availability',
      targetName: 'F41021',
      targetType: 'table',
      actionType: 'select',
      filters: [
        { column: 'F41021.MCU', operator: 'EQUAL', value: '${BranchPlant}' },
        { column: 'F41021.LITM', operator: 'EQUAL', value: '${ItemNumber}' },
        { column: 'F41021.LOCN', operator: 'EQUAL', value: '${FromLocation}' },
        { column: 'F41021.LOTN', operator: 'EQUAL', value: '${LotNumber}' },
      ],
      returnFields: [
        { column: 'F41021.PQOH', alias: 'AvailableQty' },
        { column: 'F41021.LOTS', alias: 'LotStatus' },
      ],
      inputTypes: [
        { name: 'F41021.MCU', type: 'String' },
        { name: 'F41021.LITM', type: 'String' },
      ],
      orchestrationSteps: [],
    },
    dependencies: [
      {
        direction: 'usedBy',
        omwObjectName: 'ORCH_260101001',
        name: 'ORCH_InventoryTransfer',
        udoType: 'ORCH',
        lifecycle: 'shared',
      },
    ],
  },
  {
    item: {
      componentId: 'rule',
      udoType: 'RULE',
      udoSubtype: 'RULE',
      omwObjectName: 'RULE_260101011',
      name: 'RULE_LotActiveAndAvailable',
      description: 'Ensures lot hold code is blank and PQOH >= requested quantity.',
      productCode: '41',
      group: 'Shared',
      lifecycle: 'shared',
    },
    metaData: {
      name: 'RULE_LotActiveAndAvailable',
      matchType: 'matchAll',
      conditions: [
        { left: 'LotStatus', operator: '==', right: '' },
        { left: 'AvailableQty', operator: '>=', right: 'RequestedQty' },
      ],
      orchestrationSteps: [],
    },
    dependencies: [
      {
        direction: 'usedBy',
        omwObjectName: 'ORCH_260101001',
        name: 'ORCH_InventoryTransfer',
        udoType: 'ORCH',
        lifecycle: 'shared',
      },
    ],
  },
  {
    item: {
      componentId: 'logic_extension',
      udoType: 'LEX',
      omwObjectName: 'LEX_260101030',
      name: 'LEX_CreditExposure',
      description: 'Computes net customer credit headroom across F03012 and F4201.',
      productCode: '03B',
      group: 'Shared',
      lifecycle: 'shared',
    },
    metaData: {
      name: 'LEX_CreditExposure',
      description: 'Computes net customer credit headroom across F03012 and F4201.',
      inputTypes: [{ name: 'CustomerAN8', type: 'String', required: true }],
      parameters: [
        { name: 'CustomerAN8', dataType: 'String', ioType: 'in' },
        { name: 'CreditLimit', dataType: 'Numeric', ioType: 'both' },
        { name: 'OpenAR', dataType: 'Numeric', ioType: 'both' },
        { name: 'OpenOrders', dataType: 'Numeric', ioType: 'both' },
        { name: 'AvailableCredit', dataType: 'Numeric', ioType: 'out' },
        { name: 'CreditStatus', dataType: 'String', ioType: 'out' },
      ],
      outputs: [
        { name: 'AvailableCredit', type: 'Numeric' },
        { name: 'CreditStatus', type: 'String' },
      ],
      statements: [
        {
          id: 'lex_1',
          kind: 'table_io',
          operation: 'fetchSingle',
          table: 'F03012',
          where: [{ column: 'AN8', variable: 'CustomerAN8' }],
          mappings: [
            { column: 'ACL', variable: 'CreditLimit' },
            { column: 'APRC', variable: 'OpenAR' },
          ],
          label: 'Fetch Customer Master Credit Limit',
        },
        {
          id: 'lex_2',
          kind: 'table_io',
          operation: 'select',
          table: 'F4201',
          where: [{ column: 'AN8', variable: 'CustomerAN8' }],
          mappings: [{ column: 'OTOT', variable: 'OpenOrders' }],
          label: 'Read Open Sales Orders',
        },
        {
          id: 'lex_3',
          kind: 'assignment',
          target: 'AvailableCredit',
          expression: 'CreditLimit - OpenAR - OpenOrders',
          label: 'Compute Available Headroom',
        },
        {
          id: 'lex_4',
          kind: 'if_else',
          condition: 'AvailableCredit < 0',
          label: 'Flag Over-Limit Customer',
          thenStatements: [
            {
              id: 'lex_4_t1',
              kind: 'assignment',
              target: 'CreditStatus',
              expression: '"HOLD"',
            },
            {
              id: 'lex_4_t2',
              kind: 'diagnostics',
              level: 'warning',
              message:
                'Customer ${CustomerAN8} exceeds credit limit (headroom ${AvailableCredit}).',
            },
          ],
          elseStatements: [
            {
              id: 'lex_4_e1',
              kind: 'assignment',
              target: 'CreditStatus',
              expression: '"OK"',
            },
          ],
        },
      ],
      orchestrationSteps: [],
    },
    dependencies: [
      {
        direction: 'usedBy',
        omwObjectName: 'ORCH_260101003',
        name: 'ORCH_CustomerLookup',
        udoType: 'ORCH',
        lifecycle: 'shared',
      },
    ],
  },
  {
    item: {
      componentId: 'notification',
      udoType: 'NTF',
      omwObjectName: 'NTF_260101013',
      name: 'NTF_InventoryShortage',
      description: 'Alerts warehouse supervisors on short or held lot transfer attempts.',
      productCode: '41',
      group: 'Shared',
      lifecycle: 'shared',
    },
    metaData: {
      name: 'NTF_InventoryShortage',
      subject: 'Inventory Shortage / Lot Hold Alert — ${Item}',
      body: 'Transfer request blocked for Item ${Item}, Lot ${Lot} in Branch/Plant ${BranchPlant}. Verify F41021 on-hand quantity and lot hold code before retrying.',
      inputTypes: ['Item', 'Lot', 'BranchPlant'].map((name) => ({ name, type: 'String' })),
      orchestrationSteps: [],
    },
    dependencies: [],
  },
  {
    item: {
      componentId: 'connector',
      udoType: 'SREQ',
      udoSubtype: 'CONNECTOR',
      omwObjectName: 'SREQ_260101022',
      name: 'SREQ_PlantLabelConnector',
      description: 'Posts work order completion ZPL payloads to plant print gateway.',
      productCode: '31',
      group: 'Local Draft',
      lifecycle: 'draft',
    },
    metaData: {
      name: 'SREQ_PlantLabelConnector',
      description: 'Posts work order completion ZPL payloads to plant print gateway.',
      connectorType: 'rest',
      connectionName: 'CONN_PlantPrintGateway',
      httpMethod: 'POST',
      endpointPath: '/api/v1/labels/print',
      bodyTemplate: '{"workOrder":"${WorkOrder}","copies":1}',
      orchestrationSteps: [],
    },
    dependencies: [],
  },
  {
    item: {
      componentId: 'custom_request',
      udoType: 'SREQ',
      udoSubtype: 'CUSTOM',
      omwObjectName: 'SREQ_260101025',
      name: 'SREQ_FormatGs1Barcode',
      description: 'Normalizes GS1-128 lot strings and validates check digits in Groovy.',
      productCode: '41',
      group: 'Shared',
      lifecycle: 'shared',
    },
    metaData: {
      name: 'SREQ_FormatGs1Barcode',
      description: 'Normalizes GS1-128 lot strings and validates check digits in Groovy.',
      scriptType: 'groovy',
      scriptBody: [
        'import java.util.HashMap;',
        'import com.oracle.e1.common.OrchestrationAttributes;',
        '',
        '// Normalizes GS1-128 lot strings and validates length before F41021 lookup.',
        'HashMap<String, Object> main(OrchestrationAttributes orchAttr, HashMap inputMap) {',
        '  HashMap<String, Object> returnMap = new HashMap<String, Object>();',
        '  String rawLot = inputMap.get("LotNumber")?.toString()?.trim() ?: "";',
        '  String normalized = rawLot.replaceFirst("^\\\\(10\\\\)", "").toUpperCase();',
        '  orchAttr.writeDebug("Normalized GS1 lot: " + normalized);',
        '  returnMap.put("normalizedLot", normalized);',
        '  returnMap.put("isValid", normalized.length() > 0);',
        '  return returnMap;',
        '}',
      ].join('\n'),
      attributesToSet: [{ name: 'LotNumber', input: 'LotNumber' }],
      outputs: ['normalizedLot', 'isValid'].map((output) => ({ output, variableName: output })),
      orchestrationSteps: [],
    },
    dependencies: [],
  },
  {
    item: {
      componentId: 'schedule',
      udoType: 'SCHEDULE',
      omwObjectName: 'SCH_260101040',
      name: 'Nightly restock',
      description: 'Moves stock to the line every night before first shift.',
      productCode: '41',
      group: 'Shared',
      lifecycle: 'shared',
    },
    metaData: {
      name: 'Nightly restock',
      intervalMinutes: 1440,
      orchestrationSteps: [],
    },
    dependencies: [],
  },
  {
    item: {
      componentId: 'workflow',
      udoType: 'WORKFLOW',
      udoSubtype: 'WORKFLOW',
      omwObjectName: 'WF_260101050',
      name: 'WF_CreditApproval',
      description: 'Routes credit limit increases for manager approval.',
      productCode: '03B',
      group: 'Shared',
      lifecycle: 'shared',
    },
    metaData: {
      name: 'WF_CreditApproval',
      processName: 'K03BCRED',
      version: '1',
      tasks: [
        {
          id: 'task-1',
          name: 'Over the manager limit?',
          type: 'rule',
          ruleName: 'CreditIncreaseOverLimit',
          expression: 'RequestedLimit - CurrentLimit > 25000',
          transitions: ['task-2'],
        },
        {
          id: 'task-2',
          name: 'Credit manager approval',
          type: 'approval',
          recipient: 'CREDITMGR',
          escalationMinutes: 240,
          message: 'Review the requested credit limit and approve or reject it.',
          transitions: ['task-3'],
        },
        {
          id: 'task-3',
          name: 'Escalate to the finance director',
          type: 'escalation',
          recipient: 'FINDIR',
          timeoutMinutes: 480,
          message: 'The credit manager has not answered this credit limit request.',
          transitions: ['task-4'],
        },
        {
          id: 'task-4',
          name: 'Tell the requester the decision',
          type: 'information',
          recipient: 'ARCLERK',
          subject: 'Credit limit decision',
          message: 'Your credit limit request has a decision. Open the customer to see it.',
        },
      ],
    },
    dependencies: [],
  },
  {
    item: {
      componentId: 'widget',
      udoType: 'WIDGET',
      omwObjectName: 'WDG_260101055',
      name: 'WDG_OpenTransfers',
      description: 'Displays branch-plant transfer count from ORCH_InventoryTransfer.',
      productCode: '41',
      group: 'Shared',
      lifecycle: 'shared',
    },
    metaData: {
      name: 'WDG_OpenTransfers',
      widgetType: 'badge',
      title: 'Open Transfers',
      subtitle: 'Branch Plant M30',
      orchestrationName: 'ORCH_InventoryTransfer',
      refreshIntervalSeconds: 60,
      inputMappings: [{ name: 'BranchPlant', value: 'M30' }],
      outputFields: [
        { field: 'DocumentNumber', label: 'Last Transfer', format: 'text', visible: true },
      ],
    },
    dependencies: [],
  },
  {
    item: {
      componentId: 'connection',
      udoType: 'CONNECTIONS',
      udoSubtype: 'CONNECTION',
      omwObjectName: 'CONN_260101060',
      name: 'CONN_PlantPrintGateway',
      description: 'REST gateway for plant floor ZPL label printing.',
      productCode: '31',
      group: 'Shared',
      lifecycle: 'shared',
    },
    metaData: {
      name: 'CONN_PlantPrintGateway',
      connectionType: 'REST',
      endpoint: 'https://print-gateway.example.local/api',
      environment: 'JDV920',
      role: '*ALL',
      owner: 'MFG_ENG',
      user: 'PRINT_SVC',
      softCodingKey: 'SC_PLANT_PRINT',
      password: '****',
      policy: {
        timeoutMs: 10000,
        maxRetries: 2,
        useConnectionSecurity: true,
        securityPolicy: 'BASIC',
      },
    },
    dependencies: [],
  },
  {
    item: {
      componentId: 'jet_development',
      udoType: 'WLST',
      udoSubtype: 'FORM_REQUEST',
      omwObjectName: 'JET_260101070',
      name: 'JET_WarehouseBoard',
      description: 'Custom Oracle JET warehouse dispatch board component.',
      productCode: '41',
      group: 'Shared',
      lifecycle: 'shared',
    },
    metaData: {
      name: 'JET_WarehouseBoard',
      application: 'P4113',
      formName: 'W4113A',
      version: 'ZJDE0001',
      entryPoint: 'jet/warehouse-board/index.html',
    },
    dependencies: [],
  },
  {
    item: {
      componentId: 'orchestration',
      udoType: 'ORCH',
      omwObjectName: 'ORCH_260101050',
      name: 'ORCH_50_ComplexFulfillment',
      description: 'Checks credit and stock for each order line, then stages, ships or reports it.',
      productCode: '42',
      category: 'Order Management',
      group: 'Shared',
      lifecycle: 'shared',
    },
    metaData: {
      name: 'ORCH_50_ComplexFulfillment',
      productCode: '42',
      category: 'Order Management',
      version: 'v3',
      inputTypes: [
        { name: 'CustomerNumber', type: 'String', required: true, defaultValue: '4242' },
        { name: 'OrderNumber', type: 'String', required: true, defaultValue: '100452' },
        { name: 'BranchPlant', type: 'String', required: true, defaultValue: 'M30' },
        { name: 'StagingLocation', type: 'String', required: true, defaultValue: 'B02' },
        { name: 'ScrapQuantity', type: 'Numeric', defaultValue: '0' },
        {
          name: 'OrderLines',
          type: 'Array',
          array: [
            { name: 'ItemNumber', type: 'String' },
            { name: 'Location', type: 'String' },
            { name: 'LotNumber', type: 'String' },
            { name: 'Quantity', type: 'Numeric' },
          ],
        },
      ],
      orchestrationSteps: FULFILLMENT_STEPS,
    },
    dependencies: [
      uses('SREQ_260101010', 'SREQ_F41021_Availability', 'SREQ'),
      uses('RULE_260101011', 'RULE_LotActiveAndAvailable', 'RULE'),
      uses('SREQ_260101012', 'SREQ_P4113_Transfer', 'SREQ'),
      uses('NTF_260101013', 'NTF_InventoryShortage', 'NTF'),
      uses('SREQ_260101020', 'SREQ_F4801_Header', 'SREQ'),
      uses('SREQ_260101021', 'SREQ_P31114_Completion', 'SREQ'),
      uses('SREQ_260101022', 'SREQ_PlantLabelConnector', 'SREQ'),
      uses('SREQ_260101025', 'SREQ_FormatGs1Barcode', 'SREQ'),
      uses('LEX_260101030', 'LEX_CreditExposure', 'LEX'),
    ],
  },
]

const OFFLINE_TABLE_SCHEMAS: Readonly<Record<string, readonly StudioTableColumnInfo[]>> = {
  F41021: [
    { alias: 'MCU', title: 'Business Unit', dataType: 'String', table: 'F41021' },
    { alias: 'ITM', title: 'Item Number - Short', dataType: 'Numeric', table: 'F41021' },
    { alias: 'LOCN', title: 'Location', dataType: 'String', table: 'F41021' },
    { alias: 'LOTN', title: 'Lot/Serial Number', dataType: 'String', table: 'F41021' },
    { alias: 'LOTS', title: 'Lot Status Code', dataType: 'String', table: 'F41021' },
    { alias: 'PQOH', title: 'Quantity on Hand - Primary', dataType: 'Numeric', table: 'F41021' },
  ],
  F4801: [
    { alias: 'DOCO', title: 'Order Number', dataType: 'Numeric', table: 'F4801' },
    { alias: 'DCTO', title: 'Order Type', dataType: 'String', table: 'F4801' },
    { alias: 'MCU', title: 'Branch/Plant', dataType: 'String', table: 'F4801' },
    { alias: 'LITM', title: '2nd Item Number', dataType: 'String', table: 'F4801' },
    { alias: 'UORG', title: 'Units - Order/Transaction', dataType: 'Numeric', table: 'F4801' },
    { alias: 'SRST', title: 'Status Code W.O.', dataType: 'String', table: 'F4801' },
  ],
  F0101: [
    { alias: 'AN8', title: 'Address Number', dataType: 'Numeric', table: 'F0101' },
    { alias: 'ALPH', title: 'Name - Alpha', dataType: 'String', table: 'F0101' },
    { alias: 'AT1', title: 'Search Type', dataType: 'String', table: 'F0101' },
    { alias: 'MCU', title: 'Business Unit', dataType: 'String', table: 'F0101' },
  ],
  F03012: [
    { alias: 'AN8', title: 'Address Number', dataType: 'Numeric', table: 'F03012' },
    { alias: 'CO', title: 'Company', dataType: 'String', table: 'F03012' },
    { alias: 'ACL', title: 'Credit Limit', dataType: 'Numeric', table: 'F03012' },
    { alias: 'APRC', title: 'Amount - Open A/R', dataType: 'Numeric', table: 'F03012' },
    { alias: 'CRCD', title: 'Currency Code', dataType: 'String', table: 'F03012' },
    { alias: 'HOLD', title: 'Credit Hold Code', dataType: 'String', table: 'F03012' },
  ],
  F4201: [
    { alias: 'DOCO', title: 'Order Number', dataType: 'Numeric', table: 'F4201' },
    { alias: 'DCTO', title: 'Order Type', dataType: 'String', table: 'F4201' },
    { alias: 'AN8', title: 'Address Number', dataType: 'Numeric', table: 'F4201' },
    { alias: 'OTOT', title: 'Amount - Order Gross', dataType: 'Numeric', table: 'F4201' },
    { alias: 'HOLD', title: 'Hold Orders Code', dataType: 'String', table: 'F4201' },
  ],
}

const OFFLINE_APP_FORMS: Readonly<Record<string, readonly StudioFormSummary[]>> = {
  P4113: [
    { formName: 'P4113_W4113A', title: 'Inventory Transfers' },
    { formName: 'P4113_W4113B', title: 'Work With Inventory Transfers' },
  ],
  P31114: [{ formName: 'P31114_W31114A', title: 'Work Order Completions' }],
  P01012: [
    { formName: 'P01012_W01012B', title: 'Work With Addresses' },
    { formName: 'P01012_W01012A', title: 'Address Book Revision' },
  ],
}

const OFFLINE_FORM_CONTROLS: Readonly<Record<string, readonly StudioFormControlInfo[]>> = {
  P4113_W4113A: [
    { controlId: '1[20]', label: 'Branch/Plant', dataType: 'String', editable: true },
    { controlId: '1[22]', label: 'Item Number', dataType: 'String', editable: true },
    { controlId: '1[26]', label: 'From Location', dataType: 'String', editable: true },
    { controlId: '1[28]', label: 'To Location', dataType: 'String', editable: true },
    { controlId: '1[30]', label: 'Quantity', dataType: 'Numeric', editable: true },
    { controlId: '12', label: 'OK', dataType: 'Action', editable: false },
  ],
  P31114_W31114A: [
    { controlId: '18', label: 'Order Number', dataType: 'Numeric', editable: true },
    { controlId: '24', label: 'Quantity Completed', dataType: 'Numeric', editable: true },
    { controlId: '26', label: 'Quantity Scrapped', dataType: 'Numeric', editable: true },
    { controlId: '12', label: 'OK', dataType: 'Action', editable: false },
  ],
}

type Rec = Readonly<Record<string, unknown>>
const recs = (v: unknown): Rec[] =>
  Array.isArray(v)
    ? v.filter((x): x is Rec => x !== null && typeof x === 'object' && !Array.isArray(x))
    : []
const str = (r: Rec, k: string) => (typeof r[k] === 'string' ? r[k].trim() : '')
const mkIn = (name: string, type = 'String', description?: string): StudioStepInputInfo => ({
  name,
  type,
  ...(description && { description }),
})
const findSample = (id: string, t?: StudioUdoType) =>
  SAMPLE_FIXTURES.find(
    (f) =>
      id.trim() !== '' &&
      (f.item.omwObjectName === id.trim() || f.item.name === id.trim()) &&
      (!t || f.item.udoType === t),
  )
const lookupCol = (ref: string) => {
  const [tbl = '', alias = ref] = ref.includes('.') ? ref.split('.') : []
  return OFFLINE_TABLE_SCHEMAS[tbl.toUpperCase()]?.find(
    (c) => c.alias.toUpperCase() === alias.toUpperCase(),
  )
}
const flatSteps = (v: unknown): Rec[] =>
  recs(v).flatMap((s) => [s, ...flatSteps(s['trueActions']), ...flatSteps(s['falseActions'])])
const dedupeBy = <T>(xs: readonly T[], key: (x: T) => string, s = new Set<string>()): T[] =>
  xs.filter((x) => {
    const k = key(x)
    return k !== '' && !s.has(k) && Boolean(s.add(k))
  })

function metaInputs(m: Rec): StudioStepInputInfo[] {
  return [
    ...[...recs(m['inputTypes']), ...recs(m['inputs'])].map((r) => ({
      ...mkIn(str(r, 'name'), str(r, 'type') || 'String', str(r, 'description') || undefined),
      ...(typeof r['required'] === 'boolean' && { required: r['required'] }),
      ...(str(r, 'defaultValue') && { defaultValue: str(r, 'defaultValue') }),
    })),
    ...recs(m['parameters'])
      .filter((p) => str(p, 'ioType') !== 'out')
      .map((p) => mkIn(str(p, 'name'), str(p, 'dataType') || str(p, 'type') || 'String')),
    ...recs(m['filters']).map((f) => {
      const c = lookupCol(str(f, 'column'))
      return mkIn(str(f, 'column'), c?.dataType ?? 'String', c?.title)
    }),
    ...recs(m['conditions']).flatMap((c) => {
      const type = ['>', '>=', '<', '<='].includes(str(c, 'operator')) ? 'Numeric' : 'String'
      const rhs = str(c, 'right')
      return (/^[A-Za-z_][A-Za-z0-9_.]*$/.test(rhs) ? [str(c, 'left'), rhs] : [str(c, 'left')]).map(
        (n) => mkIn(n, type),
      )
    }),
    ...(['subject', 'body', 'bodyTemplate'] as const).flatMap((k) =>
      [...str(m, k).matchAll(/\$\{([A-Za-z_][A-Za-z0-9_.]*)\}/g)].map((g) => mkIn(g[1] ?? '')),
    ),
  ]
}

function deriveOfflineInputs(fx: SampleUdoFixture | undefined, extra?: Rec) {
  const bound = fx
    ? SAMPLE_FIXTURES.flatMap((o) => {
        const types = new Map(
          recs(o.metaData['inputTypes']).map((i) => [str(i, 'name'), str(i, 'type') || 'String']),
        )
        const ids = [fx.item.omwObjectName, fx.item.name]
        return flatSteps(o.metaData['orchestrationSteps']).flatMap((s) =>
          ids.includes(str(s, 'omwObjectName'))
            ? recs(s['transformations']).map((t) =>
                mkIn(str(t, 'output'), types.get(str(t, 'input'))),
              )
            : [],
        )
      })
    : []
  return dedupeBy(
    [...(fx ? metaInputs(fx.metaData) : []), ...(extra ? metaInputs(extra) : []), ...bound],
    (x) => x.name,
  )
}

function stepOutputsFor(step: Rec): StudioAvailableOutputInfo[] {
  const b = {
    stepId: str(step, 'id') || undefined,
    stepName: str(step, 'name') || str(step, 'omwObjectName') || undefined,
    scope: 'step',
  }
  const mk = (name: string, type = 'String', description?: string) => ({
    ...b,
    name,
    type,
    ...(description && { description }),
  })
  const fx = findSample(str(step, 'omwObjectName'))
  return [
    ...recs(fx?.metaData['returnFields']).map((f) => {
      const c = lookupCol(str(f, 'column'))
      return mk(str(f, 'alias') || str(f, 'column'), c?.dataType ?? 'String', c?.title)
    }),
    ...[...recs(fx?.metaData['outputs']), ...recs(step['outputs'])].map((o) =>
      mk(str(o, 'name'), str(o, 'type') || 'String'),
    ),
    ...recs(fx?.metaData['parameters'])
      .filter((p) => ['out', 'both'].includes(str(p, 'ioType')))
      .map((p) => mk(str(p, 'name'), str(p, 'dataType') || 'String')),
    ...(fx?.item.componentId === 'rule' ? [mk('RuleResult', 'Boolean', fx.item.description)] : []),
  ]
}

function deriveOfflineOutputs(input: Rec): readonly StudioAvailableOutputInfo[] {
  const hasInline = recs(input['orchestrationSteps']).length + recs(input['outputs']).length > 0
  const m = hasInline
    ? input
    : findSample(str(input, 'omwObjectName') || str(input, 'name'))?.metaData
  if (!m) {
    return []
  }
  const orchOuts = recs(m['outputs']).map((o) => ({
    name: str(o, 'name'),
    type: str(o, 'type') || 'String',
    scope: 'orchestration',
    ...(str(o, 'source') && { description: `From ${str(o, 'source')}` }),
  }))
  return dedupeBy<StudioAvailableOutputInfo>(
    [...flatSteps(m['orchestrationSteps']).flatMap(stepOutputsFor), ...orchOuts],
    (e) => (e.name ? `${e.stepId ?? ''}\0${e.scope ?? ''}\0${e.name}` : ''),
  )
}

const OFFLINE_METADATA_METHODS: Pick<
  StudioReadClient,
  'getInputs' | 'getStepInputs' | 'getAvailableOutputs'
> &
  Pick<StudioReadClient, 'listComponentTreeWithCoverage' | 'getDependenciesWithCoverage'> = {
  async listComponentTreeWithCoverage(this: StudioReadClient, family) {
    return sample(await this.listComponentTree(family), family)
  },
  async getDependenciesWithCoverage(this: StudioReadClient, type, id) {
    return sample(await this.getDependencies(type, id), `${type}/${id}`, 'both')
  },

  getInputs: async (omw, t) => deriveOfflineInputs(findSample(omw, t)),
  getStepInputs: async (r) =>
    deriveOfflineInputs(findSample(r.omwObjectName, r.udoType), r.metaData),
  getAvailableOutputs: async (m) => deriveOfflineOutputs(m),
}

function sample<T>(
  items: readonly T[],
  scope: string,
  direction?: StudioReadCoverageResult<T>['coverage']['direction'],
): StudioReadCoverageResult<T> {
  const status = items.length ? 'ok' : 'empty'
  return {
    items,
    coverage: {
      status,
      scope,
      skippedCount: 0,
      diagnostic: '',
      provenance: 'sample',
      ...(direction !== undefined ? { direction } : {}),
    },
  }
}

/** Creates a rich offline read-only Studio client for local exploration, authoring, and testing. */
export function createOfflineStudioClient(): StudioReadClient {
  return {
    mode: 'offline',
    environment: 'SANDBOX',
    username: 'STUDIO_SANDBOX',
    endpoint: 'offline://studio-sandbox',

    async requestReadJson(): Promise<unknown> {
      return {}
    },

    async getSchedulerData(): Promise<StudioSchedulerData> {
      return {
        provenance: 'sample',
        engineStatus: 'running',
        autoStartScheduler: true,
        services: createOfflineSchedulerJobs().map(({ orchestrationName, ...job }) => ({
          ...job,
          serviceName: orchestrationName,
          omwObjectName: findSample(orchestrationName, 'ORCH')?.item.omwObjectName,
          scheduleName: job.jobName,
        })),
      }
    },

    async getStudioVersion(): Promise<StudioVersionInfo> {
      return { version: '9.2.26.2 (Offline Sandbox)', defaultThreads: '10', maxThreads: '40' }
    },

    async getActionSecurity(udoType: StudioUdoType): Promise<UdoActionSecurity> {
      return {
        udoType,
        objectTypeEnabled: true,
        createAuthority: true,
        reserveAuthority: true,
        publishAuthority: false,
      }
    },

    async getCategories(): Promise<readonly string[]> {
      return ['Warehouse', 'Manufacturing', 'Order Management']
    },

    async listComponentTree(componentId: StudioComponentId): Promise<readonly UdoCatalogItem[]> {
      return SAMPLE_FIXTURES.filter((f) => f.item.componentId === componentId).map((f) => f.item)
    },

    async getSingleUdo(
      udoType: StudioUdoType,
      omwObjectName: string,
    ): Promise<StudioSingleUdoResponse> {
      const found = SAMPLE_FIXTURES.find(
        (f) => f.item.omwObjectName === omwObjectName || f.item.name === omwObjectName,
      )
      if (!found) {
        return {
          omwObjectName,
          name: omwObjectName,
          udoType,
          description: '',
          productCode: '55',
          lifecycle: 'unknown',
          metaData: { name: omwObjectName, orchestrationSteps: [] },
          rawEnvelope: {},
        }
      }
      return {
        omwObjectName: found.item.omwObjectName,
        name: found.item.name,
        udoType: found.item.udoType,
        udoSubtype: found.item.udoSubtype,
        description: found.item.description,
        productCode: found.item.productCode,
        category: found.item.category,
        lifecycle: found.item.lifecycle,
        metaData: structuredClone(found.metaData),
        rawEnvelope: {
          omwObjectName: found.item.omwObjectName,
          name: found.item.name,
          group: found.item.group,
        },
      }
    },

    async getDependencies(
      _udoType: StudioUdoType,
      omwObjectName: string,
    ): Promise<readonly UdoDependencyRef[]> {
      const found = SAMPLE_FIXTURES.find(
        (f) => f.item.omwObjectName === omwObjectName || f.item.name === omwObjectName,
      )
      return found ? found.dependencies : []
    },

    async discoverOrchestrations(): Promise<readonly DiscoveredOrchestration[]> {
      return SAMPLE_FIXTURES.filter((f) => f.item.componentId === 'orchestration').map((f) => {
        const inputs = Array.isArray(f.metaData['inputTypes'])
          ? (f.metaData['inputTypes'] as readonly Record<string, unknown>[]).map((i) => ({
              name: typeof i['name'] === 'string' ? i['name'] : '',
              type: typeof i['type'] === 'string' ? i['type'] : 'String',
            }))
          : []
        const outputs = Array.isArray(f.metaData['outputs'])
          ? (f.metaData['outputs'] as readonly Record<string, unknown>[]).map((o) => ({
              name: typeof o['name'] === 'string' ? o['name'] : '',
              type: typeof o['type'] === 'string' ? o['type'] : 'String',
            }))
          : []
        return {
          name: f.item.name,
          description: f.item.description,
          inputFormat: 'JDE Standard' as const,
          version: 'v3',
          udoGroup: f.item.group,
          omwObjectName: f.item.omwObjectName,
          inputs,
          outputs,
        }
      })
    },

    async getOpenApiCatalog(): Promise<readonly OpenApiOperationSummary[]> {
      return SAMPLE_FIXTURES.filter((f) => f.item.componentId === 'orchestration').map((f) => ({
        path: `/jderest/orchestrator/${f.item.name}`,
        method: 'POST',
        summary: f.item.name,
        description: f.item.description,
        requestProperties: Array.isArray(f.metaData['inputTypes'])
          ? (f.metaData['inputTypes'] as readonly Record<string, unknown>[]).map((i) =>
              typeof i['name'] === 'string' ? i['name'] : '',
            )
          : [],
        responseProperties: Array.isArray(f.metaData['outputs'])
          ? (f.metaData['outputs'] as readonly Record<string, unknown>[]).map((o) =>
              typeof o['name'] === 'string' ? o['name'] : '',
            )
          : [],
      }))
    },

    async getJasMonitorUrl(): Promise<string | undefined> {
      return undefined
    },

    async getTableOrViewSchema(tableOrView: string): Promise<readonly StudioTableColumnInfo[]> {
      return OFFLINE_TABLE_SCHEMAS[tableOrView.trim().toUpperCase()] ?? []
    },

    async getApplicationForms(application: string): Promise<readonly StudioFormSummary[]> {
      return OFFLINE_APP_FORMS[application.trim().toUpperCase()] ?? []
    },

    async getApplicationVersions(): Promise<readonly StudioVersionSummary[]> {
      return [
        { version: 'ZJDE0001', title: 'Standard JDE Version' },
        { version: 'ZJDE0002', title: 'Warehouse / Plant Version' },
      ]
    },

    async getFormSpecs(formName: string): Promise<readonly StudioFormControlInfo[]> {
      return OFFLINE_FORM_CONTROLS[formName.trim().toUpperCase()] ?? []
    },

    ...OFFLINE_METADATA_METHODS,
  }
}
