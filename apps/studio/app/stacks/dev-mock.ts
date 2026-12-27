import {
  CAPABILITIES_SERVICE,
  DATA_SERVICE,
  DATA_SERVICE_NEXT,
  DISCOVER_SERVICE,
  JARGON_SERVICE,
  MEDIA_OBJECT_ADDTEXT_SERVICE,
  MEDIA_OBJECT_DOWNLOAD_SERVICE,
  MEDIA_OBJECT_LIST_SERVICE,
  MEDIA_OBJECT_TEXT_SERVICE,
  WATCHLIST_SERVICE,
  WIDGET_DISCOVERY_SERVICE,
  WIDGET_EXECUTE_SERVICE,
  parseCapabilitiesResponse,
  parseDiscoverResponse,
  type AisCapabilities,
  type DiscoveredOrchestration,
  type EnterpriseOne,
} from '@tamesystems/rondo-host'

import {
  getJdeOrchestrationContract,
  markOfflineMockEnterpriseOne,
  validateOrchestrationContractPayload,
} from '@tamesystems/rondo-stacks'

const SAMPLE_DISCOVER_REPLY = {
  orchestrations: [
    {
      name: 'DEMO_ORCH_HELD_ORDERS_GET',
      udoGroup: 'SALES_OPS',
      description:
        'Returns open sales orders currently on credit or margin hold for a branch plant.',
      inputFormat: 'JDE Standard',
      inputs: [
        { name: 'Branch_Plant', type: 'String', required: true },
        { name: 'Hold_Code', type: 'String', required: false },
      ],
      outputs: [{ name: 'fs_DATABROWSE_F4201', type: 'Array' }],
    },
    {
      name: 'DEMO_ORCH_RELEASE_HOLD',
      udoGroup: 'SALES_OPS',
      description: 'Releases a credit or margin hold on a single sales order with a reason code.',
      inputFormat: 'JDE Standard',
      containsContinueOnError: true,
      inputs: [
        { name: 'Order_Number', type: 'String', required: true },
        { name: 'Order_Type', type: 'String', required: true },
        { name: 'Release_Reason', type: 'String', required: true },
      ],
      outputs: [{ name: 'jde__status', type: 'String' }],
    },
    {
      name: 'DEMO_ORCH_ADDRESSBOOKUPDATE',
      udoGroup: 'MASTER_DATA',
      description: 'Updates an Address Book alpha name.',
      inputFormat: 'JDE Standard',
      inputs: [
        { name: 'Address_Number', type: 'String', required: true },
        { name: 'Name', type: 'String', required: true },
      ],
    },
  ],
}

const SAMPLE_CAPABILITIES_REPLY = {
  aisVersion: '9.2.26.2',
  keepJasSessionOpen: true,
  capabilityList: [
    'orchestrator',
    'orchestrationDiscovery',
    'dataservice',
    'dataServiceAggregation',
    'jargon',
    'watchlist',
    'urlMediaObjects',
  ],
}

const SAMPLE_HELD_ORDERS = [
  {
    F4201_DOCO: '240118',
    F4201_DCTO: 'SO',
    F4201_AN8: '4242',
    F4201_MCU: '00030',
    F4201_HOLD: 'C1',
    F4201_OTOT: '14850.00',
  },
  {
    F4201_DOCO: '240145',
    F4201_DCTO: 'SO',
    F4201_AN8: '5180',
    F4201_MCU: '00030',
    F4201_HOLD: 'M1',
    F4201_OTOT: '8420.50',
  },
  {
    F4201_DOCO: '240209',
    F4201_DCTO: 'SO',
    F4201_AN8: '6104',
    F4201_MCU: '00040',
    F4201_HOLD: 'A1',
    F4201_OTOT: '3250.00',
  },
]

function readPayloadInputString(payload: unknown, name: string): string {
  if (typeof payload !== 'object' || payload === null) {
    return ''
  }
  const obj = payload as Record<string, unknown>
  if (typeof obj[name] === 'string') {
    return obj[name].trim()
  }
  const inputs = obj['inputs']
  if (Array.isArray(inputs)) {
    for (const entry of inputs) {
      if (
        typeof entry === 'object' &&
        entry !== null &&
        (entry as Record<string, unknown>)['name'] === name &&
        typeof (entry as Record<string, unknown>)['value'] === 'string'
      ) {
        return ((entry as Record<string, unknown>)['value'] as string).trim()
      }
    }
  }
  return ''
}

function filterSampleHeldOrders(payload: unknown) {
  const branch = readPayloadInputString(payload, 'Branch_Plant').toUpperCase()
  const hold = readPayloadInputString(payload, 'Hold_Code').toUpperCase()
  return SAMPLE_HELD_ORDERS.filter((row) => {
    if (branch !== '' && !row.F4201_MCU.toUpperCase().includes(branch)) {
      return false
    }
    if (hold !== '' && row.F4201_HOLD.toUpperCase() !== hold) {
      return false
    }
    return true
  })
}

const SAMPLE_VA_F0101 = [
  { F0101_AN8: '4242', F0101_ALPH: 'Midwest Steel Fabricators Inc.' },
  { F0101_AN8: '5180', F0101_ALPH: 'Great Lakes Industrial Supply' },
  { F0101_AN8: '6104', F0101_ALPH: 'Buckeye Precision Stamping LLC' },
  { F0101_AN8: '77410', F0101_ALPH: 'Northern Logistics Partners' },
]

const SAMPLE_VA_F4101 = [
  { F4101_LITM: '210-STL-045', F4101_DSC1: 'Hot Rolled Coil 0.045" × 48"' },
  { F4101_LITM: '220-GAL-060', F4101_DSC1: 'Galvanized Sheet G90 0.060"' },
  { F4101_LITM: '305-CYL-20LB', F4101_DSC1: '20 lb Steel Propane Cylinder' },
]

const SAMPLE_VA_F0006 = [
  { F0006_MCU: '00030', F0006_DL01: 'Columbus Processing Plant' },
  { F0006_MCU: '00040', F0006_DL01: 'Monroe Distribution Center' },
  { F0006_MCU: '00050', F0006_DL01: 'Delta Steel Mill' },
]

const SAMPLE_UDC_F0005 = [
  { F0005_KY: 'C1', F0005_DL01: 'Credit Limit Hold' },
  { F0005_KY: 'M1', F0005_DL01: 'Margin Review Hold' },
  { F0005_KY: 'A1', F0005_DL01: 'Management Approval Hold' },
  { F0005_KY: 'SO', F0005_DL01: 'Sales Order' },
  { F0005_KY: 'OP', F0005_DL01: 'Purchase Order' },
  { F0005_KY: 'RI', F0005_DL01: 'Invoice' },
]

function filterMockRows<T extends Record<string, string>>(
  rows: readonly T[],
  payload: unknown,
): T[] {
  const raw = JSON.stringify(payload ?? '').toLowerCase()
  const match = /"value"\s*:\s*"([^"]*)"/.exec(raw)
  const needle = (match?.[1] ?? '').trim()
  if (needle === '') {
    return [...rows]
  }
  return rows.filter((row) => Object.values(row).some((val) => val.toLowerCase().includes(needle)))
}

const SAMPLE_F95921_ROLES = [
  { F95921_RLFRROLE: 'DEV_BA', F95921_RLTOROLE: 'AR_MGR' },
  { F95921_RLFRROLE: 'DEV_BA', F95921_RLTOROLE: 'BUYER' },
  { F95921_RLFRROLE: 'DEV_BA', F95921_RLTOROLE: 'CLERK' },
]

const MOCK_LOOKUP_TABLES: Readonly<Record<string, readonly Record<string, string>[]>> = {
  E1STACKS_ORCH_VA_F0101: SAMPLE_VA_F0101,
  E1STACKS_ORCH_VA_F4101: SAMPLE_VA_F4101,
  E1STACKS_ORCH_VA_F0006: SAMPLE_VA_F0006,
  E1STACKS_ORCH_UDC_F0005: SAMPLE_UDC_F0005,
}

const MOCK_LIGHTHOUSE_REPLIES: Readonly<Record<string, unknown>> = {
  ORCH_CHECK_CUSTOMER_DUPLICATE: {
    ServiceRequest1: {
      fs_DATABROWSE_F0101: {
        data: {
          gridData: {
            rowset: [
              {
                F0101_AN8: '004242',
                F0101_ALPH: 'Midwest Steel Fabricators Inc.',
                F0101_TAX: '36-4120981',
                F0101_AT1: 'C',
              },
            ],
          },
        },
      },
    },
  },
  ORCH_CREATE_CUSTOMER: {
    jde__status: 'SUCCESS',
    addressNumber: '0088412',
    jde__simpleMessage: 'Created Address Book AN8 0088412 and Customer Master P03013.',
  },
  ORCH_GET_ASSET_DETAIL: {
    ServiceRequest1: {
      fs_DATABROWSE_F1201: {
        data: {
          gridData: {
            rowset: [
              {
                F1201_NUMB: '0010482',
                F1201_ASID: 'CRUSH-04B',
                F1201_DL01: 'Primary Jaw Crusher — Quarry Line 2',
                F1201_EQST: 'OP',
              },
            ],
          },
        },
      },
    },
  },
  ORCH_GET_ASSET_WORK_ORDERS: {
    ServiceRequest1: {
      fs_DATABROWSE_F4801: {
        data: {
          gridData: {
            rowset: [{ F4801_DOCO: '910422', F4801_SRST: '10', F4801_DL01: 'Belt inspection' }],
          },
        },
      },
    },
  },
  ORCH_CREATE_CAM_WO: {
    jde__status: 'SUCCESS',
    workOrderNumber: '910488',
    jde__simpleMessage: 'Created Equipment Maintenance Work Order 910488 in P13714.',
  },
  ORCH_GET_AP_EXCEPTIONS: {
    ServiceRequest1: {
      fs_DATABROWSE_F0411: {
        data: {
          gridData: {
            rowset: [
              {
                F0411_DOC: '550112',
                SUPPLIER_NAME: 'Midwest Bearings & Drive Supply',
                F0411_PO: '4500918',
                VARIANCE_REASON: 'Price Variance',
                VARIANCE_AMOUNT: 642.5,
                F0411_AG: 6420.5,
                F0411_TORG: 'AP_ENTRY_1',
                SUBMITTED_AT: '2026-12-25T12:00:00Z',
                BUYER_EMAIL: 'buyer.ops@example.com',
              },
              {
                F0411_DOC: '550134',
                SUPPLIER_NAME: 'Great Lakes Industrial Gases',
                F0411_PO: '4500944',
                VARIANCE_REASON: 'Qty Variance',
                VARIANCE_AMOUNT: 289,
                F0411_AG: 2890,
                F0411_TORG: 'AP_ENTRY_2',
                SUBMITTED_AT: '2026-12-26T08:00:00Z',
                BUYER_EMAIL: 'buyer.ops@example.com',
              },
              {
                F0411_DOC: '550177',
                SUPPLIER_NAME: 'Heartland Freight Logistics',
                F0411_PO: '4500981',
                VARIANCE_REASON: 'Missing Receipt',
                VARIANCE_AMOUNT: 815,
                F0411_AG: 8150,
                F0411_TORG: 'AP_ENTRY_3',
                SUBMITTED_AT: '2026-12-24T09:00:00Z',
                BUYER_EMAIL: 'receiving.lead@example.com',
              },
            ],
          },
        },
      },
    },
  },
  ORCH_SETUP_CUSTOMER_CREDIT: {
    jde__status: 'SUCCESS',
    creditConfigured: true,
    jde__simpleMessage: 'Configured Customer Master (P03013) credit and billing defaults.',
  },
  ORCH_UPLOAD_CUSTOMER_W9: {
    jde__status: 'SUCCESS',
    sequence: 1,
    fileUploaded: true,
    jde__simpleMessage: 'Uploaded customer W-9 document to GT0101.',
  },
  ORCH_UPLOAD_DEFECT_PHOTO: {
    jde__status: 'SUCCESS',
    sequence: 1,
    fileUploaded: true,
    jde__simpleMessage: 'Uploaded defect photo to GT4801.',
  },
  ORCH_ADD_ASSET_NOTE: { jde__status: 'SUCCESS', addTextStatus: 'Success' },
  ORCH_GET_ASSET_NOTES: { text: 'Prior quarterly inspection passed.', attachments: [] },
  ORCH_ADD_VOUCHER_NOTE: { jde__status: 'SUCCESS', addTextStatus: 'Success' },
  ORCH_GET_VOUCHER_NOTES: { text: 'Supplier invoice attached.', attachments: [] },
  ORCH_UPDATE_LOT_STATUS: { jde__status: 'SUCCESS', updated: true },
  ORCH_ADD_LOT_QA_NOTE: { jde__status: 'SUCCESS', addTextStatus: 'Success' },
  ORCH_GET_LOT_COA_MO: { text: 'CoA verified in QA lab.', attachments: [] },
  ORCH_LOG_QA_EXCEPTION: { jde__status: 'SUCCESS', testId: 'SPC-3711-01' },
  ORCH_SYNC_SO_PROMISE_DATE: { jde__status: 'SUCCESS', updated: true },
  ORCH_HOLD_SO_CSR_REVIEW: { jde__status: 'SUCCESS', holdCode: 'CR' },
  ORCH_POST_PO_RECEIPT: { jde__status: 'SUCCESS', receiptNumber: 'OV-90211' },
  ORCH_SUBMIT_CYCLE_COUNT: { jde__status: 'SUCCESS', countSubmitted: true },
  ORCH_AP_VOUCHER_DECISION: {
    jde__status: 'SUCCESS',
    decisionRecorded: true,
    jde__simpleMessage: 'Updated AP voucher approval status in EnterpriseOne.',
  },
  ORCH_GET_CYCLE_COUNT_VARIANCES: {
    ServiceRequest1: {
      fs_DATABROWSE_F4141: {
        data: {
          gridData: {
            rowset: [
              {
                F4141_CYNO: '260412',
                F4141_LITM: '210-STL-045',
                F4141_LOCN: 'A-01-02',
                F4141_TQOH: 120,
                F4141_TQCT: 108,
                VARIANCE_QTY: -12,
                ABS_VARIANCE_PCT: 10,
              },
              {
                F4141_CYNO: '260412',
                F4141_LITM: '220-GAL-060',
                F4141_LOCN: 'B-04-01',
                F4141_TQOH: 80,
                F4141_TQCT: 79,
                VARIANCE_QTY: -1,
                ABS_VARIANCE_PCT: 1.25,
              },
            ],
          },
        },
      },
    },
  },
  ORCH_LAUNCH_CYCLE_COUNT: {
    jde__status: 'SUCCESS',
    cycleNumber: '260412',
    jde__simpleMessage: 'Launched cycle count batch 260412 in P41240.',
  },
  ORCH_APPROVE_COUNT_VARIANCE: {
    jde__status: 'SUCCESS',
    adjustmentDocumentNumber: 'IA-4114-01',
    jde__simpleMessage: 'Posted P4114 inventory adjustment for approved cycle count variance.',
  },
  ORCH_REQUEST_RECOUNT: {
    jde__status: 'SUCCESS',
    recountRequested: true,
    jde__simpleMessage: 'Flagged cycle count line for floor recount.',
  },
  ORCH_GET_SHIPMENT_LINES: {
    ServiceRequest1: {
      fs_DATABROWSE_F49211: {
        data: {
          gridData: {
            rowset: [
              {
                F49211_DOCO: '240118',
                F49211_LITM: '210-STL-045',
                F49211_SOQS: 24,
                F49211_NXTR: '560',
              },
              {
                F49211_DOCO: '240145',
                F49211_LITM: '220-GAL-060',
                F49211_SOQS: 12,
                F49211_NXTR: '560',
              },
            ],
          },
        },
      },
    },
  },
  ORCH_RFID_SHIP_CONFIRM: {
    jde__status: 'SUCCESS',
    billOfLading: 'BOL-88410-01',
    jde__simpleMessage: 'Confirmed P4205 shipment and updated carrier route.',
  },
}

const STATIC_DEMO_REPLIES: Readonly<Record<string, unknown>> = {
  DEMO_ORCH_RELEASE_HOLD: {
    jde__status: 'SUCCESS',
    holdReleased: true,
    jde__simpleMessage: 'Hold released in EnterpriseOne.',
  },
  DEMO_ORCH_ADDRESSBOOKUPDATE: {
    jde__status: 'SUCCESS',
    addressUpdated: true,
    jde__simpleMessage: 'Address Book record updated.',
  },
  ORCH_UPDATE_RECORD: {
    jde__status: 'SUCCESS',
    recordUpdated: true,
    jde__simpleMessage: 'Record updated in EnterpriseOne.',
  },
  ORCH_POST_GRID_LINES: {
    jde__status: 'SUCCESS',
    linesPosted: 1,
    jde__simpleMessage: 'Posted detail grid lines to EnterpriseOne.',
  },
  ORCH_INVENTORY_TRANSFER: {
    jde__status: 'SUCCESS',
    transferDocumentNumber: 'IT-90412',
    jde__simpleMessage: 'Posted inventory transfer IT-90412 in P4113.',
  },
  ORCH_InventoryTransfer: {
    jde__status: 'SUCCESS',
    transferDocumentNumber: 'IT-90412',
    jde__simpleMessage: 'Completed ORCH_InventoryTransfer.',
  },
  ORCH_P31114_WO_Complete: {
    jde__status: 'SUCCESS',
    completionDocumentNumber: 'IC-31114-01',
    jde__simpleMessage: 'Posted Work Order completion IC-31114-01 in P31114.',
  },
  ORCH_P31114_Report_Scrap: {
    jde__status: 'SUCCESS',
    scrapDocumentNumber: 'IS-31114-01',
    jde__simpleMessage: 'Posted production scrap IS-31114-01 in P31114.',
  },
  ORCH_P31113_Material_Issue: {
    jde__status: 'SUCCESS',
    issueDocumentNumber: 'IM-31113-01',
    jde__simpleMessage: 'Posted material issue IM-31113-01 in P31113.',
  },
  E1STACKS_ORCH_PUBLISH: {
    jde__status: 'SUCCESS',
    jde__simpleMessage: 'Published Stack definition to EnterpriseOne F55 catalog (offline mock).',
  },
}

function extractMockInputRecord(payload: unknown): Record<string, unknown> {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return {}
  }
  const rec = payload as Record<string, unknown>
  if (Array.isArray(rec['inputs'])) {
    const out: Record<string, unknown> = {}
    for (const item of rec['inputs']) {
      if (typeof item === 'object' && item !== null && 'name' in item) {
        const entry = item as { readonly name?: unknown; readonly value?: unknown }
        if (typeof entry.name === 'string' && entry.name.trim() !== '') {
          out[entry.name] = entry.value
        }
      }
    }
    return out
  }
  return rec
}

const CORE_CONTRACT_QUERY_ROWS: Readonly<Record<string, readonly Record<string, unknown>[]>> = {
  ORCH_F4311_OPEN_PO_LINES: [
    {
      OrderNumber: '45001',
      OrderType: 'OP',
      BranchPlant: '00030',
      LineNumber: '1.000',
      ItemNumber: 'PUMP-400',
      OpenQuantity: '25',
      Location: 'RCV-01',
    },
    {
      OrderNumber: '45001',
      OrderType: 'OP',
      BranchPlant: '00030',
      LineNumber: '2.000',
      ItemNumber: 'SEAL-210',
      OpenQuantity: '100',
      Location: 'RCV-02',
    },
  ],
  ORCH_F4211_PICK_QUEUE: [
    {
      OrderNumber: '88201',
      OrderType: 'SO',
      BranchPlant: '00030',
      LineNumber: '1.000',
      ItemNumber: 'VALVE-90',
      QuantityToShip: '12',
      Location: 'STAGE-A',
    },
  ],
  ORCH_F4209_PENDING_APPROVALS: [
    {
      OrderNumber: '45099',
      OrderType: 'OP',
      BranchPlant: '00030',
      SupplierName: 'Midwest Industrial Supply',
      RequesterUserId: 'REQ_BUYER1',
      OrderTotal: '18450.00',
      Currency: 'USD',
    },
    {
      OrderNumber: '45100',
      OrderType: 'OP',
      BranchPlant: '00030',
      SupplierName: 'Precision Turbine Systems',
      RequesterUserId: 'REQ_ENG2',
      OrderTotal: '42000.00',
      Currency: 'USD',
    },
  ],
  ORCH_F41021_ITEM_BALANCES: [
    {
      BranchPlant: '00030',
      ItemNumber: 'PUMP-400',
      Location: 'A-01-01',
      LotSerial: 'LOT-2601',
      QuantityOnHand: '42',
    },
  ],
  ORCH_F0011_GL_BATCHES: [
    {
      BatchNumber: '74102',
      BatchType: 'G',
      Company: '00001',
      BatchStatus: 'P',
      TotalAmount: '4250.00',
    },
  ],
  ORCH_F986110_JOB_QUEUE: [
    {
      JobNumber: '99104',
      ReportName: 'R42565',
      ReportVersion: 'ZJDE0001',
      ExecutionServer: 'ENTSRV01',
      JobStatus: 'D',
    },
  ],
}

function buildContractMockReply(orchestration: string, payload: unknown): unknown {
  const contract = getJdeOrchestrationContract(orchestration)
  if (contract === undefined) {
    return undefined
  }
  const inputRec = extractMockInputRecord(payload)
  const validation = validateOrchestrationContractPayload(orchestration, inputRec)
  if (!validation.ok) {
    return {
      status: 'ERROR',
      message: validation.errors.join(' '),
    }
  }
  if (contract.mode === 'query') {
    const rows = (CORE_CONTRACT_QUERY_ROWS[orchestration] ?? []).map((r) => ({ ...r }))
    return { rows, rowset: rows, jde__status: 'SUCCESS' }
  }
  const out: Record<string, unknown> = {
    jde__status: 'SUCCESS',
    rowsUpdated: 1,
    affectedRows: 1,
  }
  for (const key of contract.confirmationEvidence?.requiredKeys ?? []) {
    out[key] = `MOCK-${orchestration.slice(-6)}-001`
  }
  return out
}

function mockInvoke(orchestration: string, payload: unknown, strictUnknown = false): unknown {
  const serialized = JSON.stringify(payload ?? {})
  if (serialized.includes('FAIL')) {
    return { status: 'ERROR', message: 'Simulated EnterpriseOne rejection for FAIL input.' }
  }
  if (serialized.includes('WARN')) {
    return { status: 'WARNING', message: 'Simulated EnterpriseOne Continue on Error warning.' }
  }
  const contractReply = buildContractMockReply(orchestration, payload)
  if (contractReply !== undefined) {
    return contractReply
  }
  const directReply =
    MOCK_TEMPLATE_QUERY_REPLIES[orchestration] ??
    MOCK_LIGHTHOUSE_REPLIES[orchestration] ??
    STATIC_DEMO_REPLIES[orchestration]
  if (directReply !== undefined) {
    return directReply
  }
  const tableRows = MOCK_LOOKUP_TABLES[orchestration]
  if (tableRows !== undefined) {
    return { rowset: filterMockRows(tableRows, payload) }
  }
  if (orchestration === 'DEMO_ORCH_HELD_ORDERS_GET') {
    return {
      ServiceRequest1: {
        fs_DATABROWSE_F4201: { data: { gridData: { rowset: filterSampleHeldOrders(payload) } } },
      },
    }
  }
  if (strictUnknown) {
    return {
      status: 'ERROR',
      message: `Unknown mock orchestration "${orchestration}" — add an explicit fixture before testing.`,
    }
  }
  return {
    jde__status: 'SUCCESS',
    jde__simpleMessage: `Completed ${orchestration}.`,
    echo: payload,
  }
}

const MOCK_TEMPLATE_QUERY_REPLIES: Readonly<Record<string, unknown>> = {
  E1STACKS_ORCH_USERROLES: { rowset: SAMPLE_F95921_ROLES },
  E1STACKS_ORCH_USER_ROLES: { rowset: SAMPLE_F95921_ROLES },
  ORCH_SEARCH_RECORDS: {
    rows: [
      { id: '10042', name: 'Mountain Touring Bike', status: 'Active', branch: 'M30' },
      { id: '10088', name: 'Carbon Rim Assembly', status: 'Hold', branch: 'S30' },
    ],
  },
  ORCH_GET_ITEM_AVAILABILITY: {
    rows: [
      {
        item: '210',
        branch: 'M30',
        location: 'A-01-02',
        lot: 'LOT-2601',
        onHand: 140,
        available: 120,
      },
      {
        item: '220',
        branch: 'M30',
        location: 'B-02-01',
        lot: 'LOT-2604',
        onHand: 45,
        available: 45,
      },
    ],
  },
  ORCH_GET_OPEN_PO_LINES: {
    rows: [
      {
        orderNumber: '450018',
        lineNumber: '1.000',
        item: '210',
        openQty: 25,
        uom: 'EA',
        location: 'RCV-01',
      },
      {
        orderNumber: '450018',
        lineNumber: '2.000',
        item: '220',
        openQty: 12,
        uom: 'EA',
        location: 'RCV-01',
      },
    ],
  },
  ORCH_GET_CYCLE_COUNT_LINES: {
    rows: [
      {
        countNumber: 'CC-2604',
        item: '210',
        location: 'A-01-02',
        lot: 'LOT-2601',
        systemQty: 120,
        countedQty: 0,
      },
      {
        countNumber: 'CC-2604',
        item: '220',
        location: 'B-02-01',
        lot: 'LOT-2604',
        systemQty: 45,
        countedQty: 0,
      },
    ],
  },
  ORCH_P48013_WO_Detail: {
    workOrder: 'WO-88412',
    itemNumber: '210',
    branchPlant: 'M30',
    quantityOrdered: 100,
    quantityCompleted: 64,
    status: '40',
  },
  ORCH_F41021_Lot_Availability: {
    rows: [
      {
        F41021_ITM: '210',
        F41021_MCU: 'M30',
        F41021_LOCN: 'A-01-02',
        F41021_LOTN: 'LOT-2601',
        F41021_PQOH: 140,
      },
    ],
  },
  ORCH_F00165_List_Notes: {
    text: 'Standard QA & packaging notes verified.',
    attachments: [{ sequence: 1, name: 'COA-LOT-2601.pdf', type: 'FILE' }],
  },
  ORCH_GET_ORDER_NOTES: {
    text: 'Customer requested expedited shipment once credit hold clears.',
    attachments: [],
  },
}

const MOCK_DATASERVICE_TABLES: Readonly<Record<string, readonly Record<string, unknown>[]>> = {
  F4108: [
    {
      F4108_MCU: 'M30',
      F4108_LOTN: 'LOT-2601',
      F4108_LITM: '210',
      F4108_ITM: '10042',
      F4108_LOTS: 'Q',
      F4108_MMEJ: '126140',
      F4108_UPMJ: '126101',
    },
    {
      F4108_MCU: 'S30',
      F4108_LOTN: 'LOT-2604',
      F4108_LITM: '220',
      F4108_ITM: '10088',
      F4108_LOTS: ' ',
      F4108_MMEJ: '126180',
      F4108_UPMJ: '126102',
    },
    {
      F4108_MCU: 'M30',
      F4108_LOTN: 'LOT-2609',
      F4108_LITM: '72101',
      F4108_ITM: '72101',
      F4108_LOTS: 'Q',
      F4108_MMEJ: '126125',
      F4108_UPMJ: '126100',
    },
  ],
  F3711: [
    {
      F3711_DOCO: '88412',
      F3711_DCTO: 'WO',
      F3711_MCU: 'M30',
      F3711_ITM: '10042',
      F3711_QTST: 'NETWT',
      F3711_QVAL: '14.82',
      F3711_QPF: 'F',
    },
    {
      F3711_DOCO: '88415',
      F3711_DCTO: 'WO',
      F3711_MCU: 'M30',
      F3711_ITM: '10088',
      F3711_QTST: 'NETWT',
      F3711_QVAL: '15.01',
      F3711_QPF: 'P',
    },
  ],
  F4211: [
    {
      F4211_DOCO: '240118',
      F4211_DCTO: 'SO',
      F4211_KCOO: '00001',
      F4211_LNID: '1.000',
      F4211_LITM: '210',
      F4211_MCU: 'M30',
      F4211_PDDJ: '126150',
      F4211_AEXP: 1845000,
      F4211_NXTR: '560',
      F4211_LTTR: '540',
    },
    {
      F4211_DOCO: '240145',
      F4211_DCTO: 'SO',
      F4211_KCOO: '00001',
      F4211_LNID: '2.000',
      F4211_LITM: '220',
      F4211_MCU: 'S30',
      F4211_PDDJ: '126165',
      F4211_AEXP: 920000,
      F4211_NXTR: '540',
      F4211_LTTR: '520',
    },
  ],
  F41021: [
    {
      F41021_ITM: '10042',
      F41021_MCU: 'M30',
      F41021_LOCN: 'A-01-02',
      F41021_LOTN: 'LOT-2601',
      F41021_PQOH: 4500000,
      F41021_PCOM: 200000,
    },
    {
      F41021_ITM: '10088',
      F41021_MCU: 'S30',
      F41021_LOCN: 'B-04-01',
      F41021_LOTN: 'LOT-2604',
      F41021_PQOH: 1200000,
      F41021_PCOM: 100000,
    },
  ],
  F03B11: [
    {
      F03B11_AN8: '4242',
      F03B11_DOC: '900112',
      F03B11_DCT: 'RI',
      F03B11_AG: 1850000,
      F03B11_AAP: 450000,
      F03B11_CRCD: 'USD',
      F03B11_DDJ: 126115,
    },
    {
      F03B11_AN8: '5180',
      F03B11_DOC: '900145',
      F03B11_DCT: 'RI',
      F03B11_AG: 940050,
      F03B11_AAP: 940050,
      F03B11_CRCD: 'EUR',
      F03B11_DDJ: 126120,
    },
  ],
  F0411: [
    {
      F0411_AN8: '4343',
      F0411_DOC: '77102',
      F0411_VINV: 'INV-88412',
      F0411_AG: 642500,
      F0411_AAP: 642500,
      F0411_CRCD: 'USD',
      F0411_PST: 'A',
    },
    {
      F0411_AN8: '4388',
      F0411_DOC: '77119',
      F0411_VINV: 'INV-90211',
      F0411_AG: 315000,
      F0411_AAP: 0,
      F0411_CRCD: 'USD',
      F0411_PST: 'P',
    },
  ],
  F4311: [
    {
      F4311_DOCO: '450018',
      F4311_DCTO: 'OP',
      F4311_AN8: '4343',
      F4311_LITM: '210',
      F4311_MCU: 'M30',
      F4311_UORG: 25,
      F4311_AEXP: 425000,
    },
    {
      F4311_DOCO: '450021',
      F4311_DCTO: 'OP',
      F4311_AN8: '4388',
      F4311_LITM: '220',
      F4311_MCU: 'S30',
      F4311_UORG: 12,
      F4311_AEXP: 192000,
    },
  ],
  F0005: [
    { F0005_SY: '41', F0005_RT: 'L', F0005_KY: ' ', F0005_DL01: 'Released / Available' },
    { F0005_SY: '41', F0005_RT: 'L', F0005_KY: 'Q', F0005_DL01: 'QA Quarantine Hold' },
    { F0005_SY: '41', F0005_RT: 'L', F0005_KY: 'E', F0005_DL01: 'Expired — Do Not Ship' },
    { F0005_SY: '42', F0005_RT: 'HC', F0005_KY: 'C1', F0005_DL01: 'Credit Limit Exceeded' },
    { F0005_SY: '42', F0005_RT: 'HC', F0005_KY: 'M1', F0005_DL01: 'Margin Below Floor' },
    { F0005_SY: '00', F0005_RT: 'DT', F0005_KY: 'SO', F0005_DL01: 'Sales Order' },
    { F0005_SY: '00', F0005_RT: 'DT', F0005_KY: 'OP', F0005_DL01: 'Purchase Order' },
  ],
  F9210: [
    {
      F9210_DTAI: 'LOTS',
      F9210_DTAT: '2',
      F9210_DTAS: '1',
      F9210_SY: '41',
      F9210_RT: 'L',
      F9210_OWDI: 'Lot Status Code',
    },
    {
      F9210_DTAI: 'HOLD',
      F9210_DTAT: '2',
      F9210_DTAS: '2',
      F9210_SY: '42',
      F9210_RT: 'HC',
      F9210_OWDI: 'Hold Orders Code',
    },
    {
      F9210_DTAI: 'MCU',
      F9210_DTAT: '2',
      F9210_DTAS: '12',
      F9210_OWDI: 'Business Unit',
    },
  ],
  F9860: [
    { F9860_OBNM: 'F4108', F9860_MD: 'Lot Master', F9860_FUNO: 'TBLE', F9860_SY: '41' },
    {
      F9860_OBNM: 'F4201',
      F9860_MD: 'Sales Order Header File',
      F9860_FUNO: 'TBLE',
      F9860_SY: '42',
    },
    {
      F9860_OBNM: 'F4211',
      F9860_MD: 'Sales Order Detail File',
      F9860_FUNO: 'TBLE',
      F9860_SY: '42',
    },
    {
      F9860_OBNM: 'V4211A',
      F9860_MD: 'Sales Order Detail View',
      F9860_FUNO: 'BSVW',
      F9860_SY: '42',
    },
    { F9860_OBNM: 'F41021', F9860_MD: 'Item Location File', F9860_FUNO: 'TBLE', F9860_SY: '41' },
  ],
}

function readMockScalar(value: unknown): string {
  if (typeof value === 'string') {
    return value.trim()
  }
  return typeof value === 'number' || typeof value === 'boolean' ? String(value) : ''
}

function filterDataServiceMockRows(
  rows: readonly Record<string, unknown>[],
  payload: unknown,
): readonly Record<string, unknown>[] {
  if (typeof payload !== 'object' || payload === null) {
    return rows
  }
  const query = (payload as { readonly query?: { readonly condition?: unknown } }).query
  const conditions = Array.isArray(query?.condition) ? query.condition : []
  if (conditions.length === 0) {
    return rows
  }
  return rows.filter((row) =>
    conditions.every((cond) => {
      if (typeof cond !== 'object' || cond === null) {
        return true
      }
      const c = cond as {
        readonly controlId?: unknown
        readonly value?: readonly { readonly content?: unknown }[]
      }
      const key = typeof c.controlId === 'string' ? c.controlId.replace('.', '_') : ''
      const expected = readMockScalar(c.value?.[0]?.content)
      if (key === '' || expected === '' || !Object.hasOwn(row, key)) {
        return true
      }
      return readMockScalar(row[key]).toUpperCase().includes(expected.toUpperCase())
    }),
  )
}

function mockDataService(payload: unknown): unknown {
  const rawTarget =
    typeof payload === 'object' && payload !== null && 'targetName' in payload
      ? (payload as { readonly targetName?: unknown }).targetName
      : undefined
  const target =
    typeof rawTarget === 'string' && rawTarget.trim() !== '' ? rawTarget.toUpperCase() : 'F4201'
  const tableRows =
    MOCK_DATASERVICE_TABLES[target] ?? (target.startsWith('F9') ? [] : SAMPLE_HELD_ORDERS)
  const filtered = filterDataServiceMockRows(tableRows, payload)
  return {
    [`fs_DATABROWSE_${target}`]: {
      data: { gridData: { rowset: filtered } },
    },
  }
}

const STATIC_AIS_MOCKS: Readonly<Record<string, unknown>> = {
  [DISCOVER_SERVICE]: SAMPLE_DISCOVER_REPLY,
  [CAPABILITIES_SERVICE]: SAMPLE_CAPABILITIES_REPLY,
  [DATA_SERVICE_NEXT]: { fs_DATABROWSE_F4201: { data: { gridData: { rowset: [] } } } },
  [JARGON_SERVICE]: {
    requestedItems: [
      { szDict: 'DOCO', colTitle: 'Order Number' },
      { szDict: 'DCTO', colTitle: 'Order Type' },
      { szDict: 'AN8', colTitle: 'Address Number' },
      { szDict: 'MCU', colTitle: 'Branch / Plant' },
      { szDict: 'HOLD', colTitle: 'Hold Code' },
      { szDict: 'OTOT', colTitle: 'Order Total' },
    ],
  },
  [WATCHLIST_SERVICE]: {
    rowcount: { records: 14 },
    warningThreshold: 5,
    criticalThreshold: 10,
    name: 'Held Orders',
  },
  [WIDGET_DISCOVERY_SERVICE]: {
    widgets: [{ id: 'WGT_OPEN_SO', name: 'Open Sales Orders', type: 'BADGE' }],
  },
  [WIDGET_EXECUTE_SERVICE]: { value: 42 },
}

const mockMediaNotes = new Map<string, string>()

function escapePdfText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')
}

/** Builds a valid, spec-compliant PDF 1.4 document with exact xref byte offsets for Chrome PDFium. */
function buildValidSamplePdf(
  title: string,
  subtitle: string,
  rows: readonly (readonly [string, string])[],
  footer: string,
): Uint8Array {
  const enc = new TextEncoder()
  const pageHeight = Math.max(340, 148 + rows.length * 28 + 64)
  const topY = pageHeight - 62
  const streamLines: string[] = [
    '0.19 0.18 0.16 rg',
    `32 ${topY} 548 44 re f`,
    'BT',
    '/F2 14 Tf',
    '1 1 1 rg',
    `44 ${topY + 24} Td`,
    `(${escapePdfText(title)}) Tj`,
    '/F1 9.5 Tf',
    '0.92 0.90 0.87 rg',
    '0 -14 Td',
    `(${escapePdfText(subtitle)}) Tj`,
    'ET',
    '0.85 0.84 0.82 RG',
    '0.75 w',
    `32 ${topY - 14} m 580 ${topY - 14} l S`,
  ]
  let y = topY - 38
  for (const [k, v] of rows) {
    streamLines.push(
      'BT',
      '/F2 10 Tf',
      '0.36 0.34 0.32 rg',
      `44 ${y} Td`,
      `(${escapePdfText(k)}) Tj`,
      '/F1 10.5 Tf',
      '0.09 0.08 0.07 rg',
      '170 0 Td',
      `(${escapePdfText(v)}) Tj`,
      'ET',
      '0.92 0.91 0.89 RG',
      '0.5 w',
      `44 ${y - 10} m 568 ${y - 10} l S`,
    )
    y -= 28
  }
  streamLines.push(
    '0.92 0.97 0.87 rg',
    `44 ${y - 20} 524 28 re f`,
    'BT',
    '/F2 10 Tf',
    '0.26 0.42 0.11 rg',
    `56 ${y - 10} Td`,
    `(${escapePdfText(footer)}) Tj`,
    'ET',
  )
  const content = streamLines.join('\n')
  const contentLen = enc.encode(content).byteLength
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 ${pageHeight}] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>\nendobj\n`,
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n',
    `6 0 obj\n<< /Length ${contentLen} >>\nstream\n${content}\nendstream\nendobj\n`,
  ]
  const header = '%PDF-1.4\n'
  const offsets: number[] = []
  let body = header
  for (const obj of objects) {
    offsets.push(enc.encode(body).byteLength)
    body += obj
  }
  const xrefOffset = enc.encode(body).byteLength
  const xrefLines = [
    `xref\n0 ${objects.length + 1}\n`,
    '0000000000 65535 f \n',
    ...offsets.map((off) => `${String(off).padStart(10, '0')} 00000 n \n`),
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
  ]
  return enc.encode(body + xrefLines.join(''))
}

function readMockMoKey(payload: unknown): { readonly structure: string; readonly keyId: string } {
  const rec =
    typeof payload === 'object' && payload !== null ? (payload as Record<string, unknown>) : {}
  const structure = typeof rec['moStructure'] === 'string' ? rec['moStructure'].toUpperCase() : ''
  const rawKeys = Array.isArray(rec['moKey']) ? rec['moKey'] : []
  const keyId =
    rawKeys
      .map((k) => String(k ?? '').trim())
      .filter(Boolean)
      .join('_') || 'SAMPLE'
  return { structure, keyId }
}

function defaultMockMoNote(isLotQa: boolean): string {
  return isLotQa
    ? '[M. Chen · QA Lab · Today]\nQA potency & microbiological assay passed within specification (CoA #COA-2026-4108). Moisture 0.42%, Purity 99.4%.'
    : '[K. Patel · Credit Desk · Today]\nCredit review approved for standard release.'
}

function buildMockMoPdf(isLotQa: boolean, keyId: string): Uint8Array {
  if (isLotQa) {
    return buildValidSamplePdf(
      'Supplier Certificate of Analysis (GT4108)',
      'JD Edwards EnterpriseOne | Quality Assurance Lab Record (Sandbox)',
      [
        ['Lot Key / Reference', keyId],
        ['Certificate ID', 'COA-2026-4108-A'],
        ['Assay Purity (HPLC)', '99.4%  (Spec: >= 98.5%)'],
        ['Moisture (Karl Fischer)', '0.42%  (Spec: <= 0.75%)'],
        ['Microbiological Screen', 'PASS - No growth detected'],
        ['Storage Condition', '15 C - 25 C dry controlled'],
        ['QA Lab Reviewer', 'M. Chen, Senior QA Analyst'],
      ],
      'DISPOSITION STATUS: WITHIN SPECIFICATION - READY FOR QA SIGN-OFF',
    )
  }
  return buildValidSamplePdf(
    'Credit Hold Release Approval',
    'JD Edwards EnterpriseOne | Order Management Media Object (Sandbox)',
    [
      ['Record Key', keyId],
      ['Credit Analyst', 'K. Patel, AR Credit Desk'],
      ['Payment History', 'Current - 0 invoices > 30 days'],
      ['Authorized Limit', '$250,000.00 USD'],
      ['Release Authority', 'Standard Manager Release'],
    ],
    'APPROVAL STATUS: APPROVED FOR STANDARD ORDER RELEASE',
  )
}

function appendMockMoNote(
  storeKey: string,
  isLotQa: boolean,
  payload: unknown,
): { jde__status: string } {
  const rec =
    typeof payload === 'object' && payload !== null ? (payload as Record<string, unknown>) : {}
  const added = typeof rec['inputText'] === 'string' ? rec['inputText'].trim() : ''
  if (added !== '') {
    const prev = mockMediaNotes.get(storeKey) ?? defaultMockMoNote(isLotQa)
    mockMediaNotes.set(storeKey, `${prev}\n\n[DEV_BA · Just now]\n${added}`)
  }
  return { jde__status: 'SUCCESS' }
}

function listMockMediaObjects(
  isLotQa: boolean,
  keyId: string,
): {
  readonly mediaObjects: readonly {
    readonly sequence: number
    readonly itemName: string
    readonly moType: string
  }[]
} {
  const fileName = isLotQa ? `CoA_Lot_${keyId}.pdf` : `CreditApproval_${keyId}.pdf`
  const showEdgeFiles =
    typeof window !== 'undefined' && window.location.search.includes('mo-edge=1')
  if (showEdgeFiles && isLotQa) {
    return {
      mediaObjects: [
        { sequence: 1, itemName: fileName, moType: 'FILE' },
        {
          sequence: 2,
          itemName: 'Supplier_Microbiological_Stability_Study_Rev14_2026_Final_Signed.pdf',
          moType: 'FILE',
        },
        { sequence: 99, itemName: 'Corrupted_Scan.pdf', moType: 'FILE' },
      ],
    }
  }
  return { mediaObjects: [{ sequence: 1, itemName: fileName, moType: 'FILE' }] }
}

function mockMediaObjectService(service: string, payload: unknown): unknown {
  const { structure, keyId } = readMockMoKey(payload)
  const storeKey = `${structure}:${keyId}`
  const isLotQa = structure === 'GT4108'
  if (service === MEDIA_OBJECT_LIST_SERVICE) {
    return listMockMediaObjects(isLotQa, keyId)
  }
  if (service === MEDIA_OBJECT_TEXT_SERVICE) {
    return { text: mockMediaNotes.get(storeKey) ?? defaultMockMoNote(isLotQa) }
  }
  if (service === MEDIA_OBJECT_ADDTEXT_SERVICE) {
    return appendMockMoNote(storeKey, isLotQa, payload)
  }
  if (service === MEDIA_OBJECT_DOWNLOAD_SERVICE) {
    const rec =
      typeof payload === 'object' && payload !== null ? (payload as Record<string, unknown>) : {}
    return rec['sequence'] === 99
      ? new TextEncoder().encode('%PDF-1.4\n% truncated\n')
      : buildMockMoPdf(isLotQa, keyId)
  }
  return undefined
}

function mockAuxAisService(service: string, payload: unknown): unknown {
  if (service === DATA_SERVICE || service === '/v2/dataservice') {
    return mockDataService(payload)
  }
  const moReply = mockMediaObjectService(service, payload)
  if (moReply !== undefined) {
    return moReply
  }
  return STATIC_AIS_MOCKS[service] ?? {}
}

export function createOfflineEnterpriseOne(
  userId = 'DEV_BA',
  options?: { readonly strictUnknownOrchestrations?: boolean | undefined },
): EnterpriseOne {
  const strictUnknown = options?.strictUnknownOrchestrations === true
  return markOfflineMockEnterpriseOne({
    user: {
      userId,
      userName: `${userId} (Offline Mock)`,
      environment: 'JDV920',
      role: '*ALL',
      addressNumber: '4242',
      servicePack: '9.2.26.2',
      locale: 'en_US',
      dateFormat: 'MM/dd/yyyy',
      decimalFormat: '.',
      timeZone: 'America/New_York',
      udoAuthority: { canCreate: true, canPublish: true, canReserve: true },
    },
    client: {
      async invoke(orchestration, payload) {
        return mockInvoke(orchestration, payload, strictUnknown)
      },
      async callAISService(service, payload) {
        return mockAuxAisService(service, payload)
      },
      async discover(): Promise<DiscoveredOrchestration[]> {
        return parseDiscoverResponse(SAMPLE_DISCOVER_REPLY)
      },
      async capabilities(): Promise<AisCapabilities> {
        return parseCapabilitiesResponse(SAMPLE_CAPABILITIES_REPLY)
      },
    },
  })
}
