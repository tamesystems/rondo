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
  type AISCapabilities,
  type DiscoveredOrchestration,
  type EnterpriseOne,
} from '@tamesystems/rondo-host'

// Offline EnterpriseOne mock used only during `vp dev` when no host or AIS proxy is configured.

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
                F0411_AG: 6420.5,
                BUYER_EMAIL: 'buyer.ops@example.com',
              },
              {
                F0411_DOC: '550134',
                SUPPLIER_NAME: 'Great Lakes Industrial Gases',
                F0411_PO: '4500944',
                VARIANCE_REASON: 'Qty Variance',
                F0411_AG: 2890,
                BUYER_EMAIL: 'buyer.ops@example.com',
              },
              {
                F0411_DOC: '550177',
                SUPPLIER_NAME: 'Heartland Freight Logistics',
                F0411_PO: '4500981',
                VARIANCE_REASON: 'Missing Receipt',
                F0411_AG: 8150,
                BUYER_EMAIL: 'receiving.lead@example.com',
              },
            ],
          },
        },
      },
    },
  },
  ORCH_AP_VOUCHER_DECISION: {
    jde__status: 'SUCCESS',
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
    jde__simpleMessage: 'Launched cycle count batch 260412 in P41240.',
  },
  ORCH_APPROVE_COUNT_VARIANCE: {
    jde__status: 'SUCCESS',
    jde__simpleMessage: 'Posted P4114 inventory adjustment for approved cycle count variance.',
  },
  ORCH_REQUEST_RECOUNT: {
    jde__status: 'SUCCESS',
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

function mockInvoke(orchestration: string, payload: unknown): unknown {
  const serialized = JSON.stringify(payload ?? {})
  if (serialized.includes('FAIL')) {
    return { status: 'ERROR', message: 'Simulated EnterpriseOne rejection for FAIL input.' }
  }
  if (serialized.includes('WARN')) {
    return { status: 'WARNING', message: 'Simulated EnterpriseOne Continue on Error warning.' }
  }
  if (orchestration === 'E1STACKS_ORCH_USER_ROLES') {
    return { rowset: SAMPLE_F95921_ROLES }
  }
  const tableRows = MOCK_LOOKUP_TABLES[orchestration]
  if (tableRows !== undefined) {
    return { rowset: filterMockRows(tableRows, payload) }
  }
  const lighthouseReply = MOCK_LIGHTHOUSE_REPLIES[orchestration]
  if (lighthouseReply !== undefined) {
    return lighthouseReply
  }
  if (orchestration === 'DEMO_ORCH_HELD_ORDERS_GET') {
    return {
      ServiceRequest1: {
        fs_DATABROWSE_F4201: { data: { gridData: { rowset: SAMPLE_HELD_ORDERS } } },
      },
    }
  }
  if (orchestration === 'DEMO_ORCH_RELEASE_HOLD') {
    return { jde__status: 'SUCCESS', jde__simpleMessage: 'Hold released in EnterpriseOne.' }
  }
  if (orchestration === 'DEMO_ORCH_ADDRESSBOOKUPDATE') {
    return { jde__status: 'SUCCESS', jde__simpleMessage: 'Address Book record updated.' }
  }
  if (orchestration === 'E1STACKS_ORCH_PUBLISH') {
    return {
      jde__status: 'SUCCESS',
      jde__simpleMessage: 'Published Stack definition to EnterpriseOne F55 catalog (offline mock).',
    }
  }
  return {
    jde__status: 'SUCCESS',
    jde__simpleMessage: `Completed ${orchestration}.`,
    echo: payload,
  }
}

function mockDataService(payload: unknown): unknown {
  const rawTarget =
    typeof payload === 'object' && payload !== null && 'targetName' in payload
      ? (payload as { readonly targetName?: unknown }).targetName
      : undefined
  const target =
    typeof rawTarget === 'string' && rawTarget.trim() !== '' ? rawTarget.toUpperCase() : 'F4201'
  if (target === 'F41021') {
    return {
      fs_DATABROWSE_F41021: {
        data: {
          gridData: {
            rowset: [
              {
                F41021_ITM: '10042',
                F41021_MCU: '00030',
                F41021_LOCN: 'A-01-02',
                F41021_PQOH: 4500000,
              },
              {
                F41021_ITM: '10088',
                F41021_MCU: '00040',
                F41021_LOCN: 'B-04-01',
                F41021_PQOH: 1200000,
              },
            ],
          },
        },
      },
    }
  }
  if (target === 'F03B11') {
    return {
      fs_DATABROWSE_F03B11: {
        data: {
          gridData: {
            rowset: [
              {
                F03B11_AN8: '4242',
                F03B11_DOC: '900112',
                F03B11_DCT: 'RI',
                F03B11_AG: 1850000,
                F03B11_CRCD: 'USD',
                F03B11_DDJ: 126115,
              },
              {
                F03B11_AN8: '5180',
                F03B11_DOC: '900145',
                F03B11_DCT: 'RI',
                F03B11_AG: 940050,
                F03B11_CRCD: 'EUR',
                F03B11_DDJ: 126120,
              },
            ],
          },
        },
      },
    }
  }
  return {
    [`fs_DATABROWSE_${target}`]: {
      data: { gridData: { rowset: SAMPLE_HELD_ORDERS } },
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
  [MEDIA_OBJECT_LIST_SERVICE]: {
    mediaObjects: [{ sequence: 1, itemName: 'CreditApproval.pdf', moType: 'FILE' }],
  },
  [MEDIA_OBJECT_TEXT_SERVICE]: { text: 'Credit review approved for standard release.' },
  [MEDIA_OBJECT_ADDTEXT_SERVICE]: { jde__status: 'SUCCESS' },
}

function mockAuxAisService(service: string, payload: unknown): unknown {
  if (service === DATA_SERVICE || service === '/v2/dataservice') {
    return mockDataService(payload)
  }
  if (service === MEDIA_OBJECT_DOWNLOAD_SERVICE) {
    return new TextEncoder().encode('%PDF-1.4\n% Rondo Offline Sample Invoice\n%%EOF\n')
  }
  return STATIC_AIS_MOCKS[service] ?? {}
}

export function createOfflineEnterpriseOne(userId = 'DEV_BA'): EnterpriseOne {
  return {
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
        return mockInvoke(orchestration, payload)
      },
      async callAISService(service, payload) {
        return mockAuxAisService(service, payload)
      },
      async discover(): Promise<DiscoveredOrchestration[]> {
        return parseDiscoverResponse(SAMPLE_DISCOVER_REPLY)
      },
      async capabilities(): Promise<AISCapabilities> {
        return parseCapabilitiesResponse(SAMPLE_CAPABILITIES_REPLY)
      },
    },
  }
}
