import type { StackSpec } from './spec.ts'

// Realistic, preflight-clean sample Stacks that work completely standalone without `/discover.ais`.

export const HELD_ORDERS_STACK: StackSpec = {
  version: 1,
  meta: {
    id: 'held-orders-workbench',
    title: 'Sales Order Hold Release',
    subtitle: 'Query held orders and release approved holds',
    description:
      'Filter open sales orders on credit or margin hold, inspect the selected order, and release with a recorded reason code.',
  },
  orchestrations: {
    listHeldOrders: {
      name: 'DEMO_ORCH_HELD_ORDERS_GET',
      label: 'Find held orders',
      mode: 'query',
      inputFormat: 'inputs',
      touches: { program: 'P4210', reads: ['F4201'] },
      resultPath: 'ServiceRequest1.fs_DATABROWSE_F4201.data.gridData.rowset',
    },
    releaseHold: {
      name: 'DEMO_ORCH_RELEASE_HOLD',
      label: 'Release order hold',
      mode: 'mutation',
      inputFormat: 'inputs',
      touches: { program: 'P4210', reads: ['F4201'], writes: ['F4201', 'F4211'] },
      confirmationEvidence: { requiredKeys: ['jde__simpleMessage'] },
      confirmTitle: 'Release sales order hold?',
      confirmMessage:
        'EnterpriseOne will release the hold immediately under your user ID. This action cannot be undone automatically.',
      confirmActionLabel: 'Release hold',
    },
  },
  scripts: {
    summarizeHeldTotal: {
      label: 'Summarize held total',
      description: 'Computes the combined value of currently loaded held orders in a confined VM.',
      mutates: false,
      code: [
        "const orders = getState('orders') ?? []",
        'let total = 0',
        'for (const row of orders) {',
        '  const amount = Number(row.F4201_OTOT ?? 0)',
        '  if (!Number.isNaN(amount)) total += amount',
        '}',
        "return orders.length + ' held order(s) totaling $' + total.toFixed(2) + ' (Branch ' + (getState('branchPlant') || 'All') + ')'",
      ].join('\n'),
    },
  },
  initialState: {
    branchPlant: '',
    holdCode: '',
    orders: [],
    selectedOrder: undefined,
    releaseReason: '',
    releaseReply: undefined,
  },
  initialCard: 'search',
  cards: [
    {
      id: 'search',
      title: 'Held Orders',
      onEnter: [
        {
          type: 'callOrchestration',
          binding: 'listHeldOrders',
          inputs: {
            Branch_Plant: { $state: 'branchPlant' },
            Hold_Code: { $state: 'holdCode' },
          },
          targetStateKey: 'orders',
        },
      ],
      blocks: [
        {
          kind: 'section',
          id: 'filters-section',
          title: 'Filter held orders',
          step: 1,
          blocks: [
            {
              kind: 'form',
              id: 'filters-form',
              columns: 2,
              fields: [
                {
                  id: 'branch-plant',
                  kind: 'text',
                  label: 'Branch / Plant',
                  stateKey: 'branchPlant',
                  placeholder: 'All branches',
                },
                {
                  id: 'hold-code',
                  kind: 'select',
                  label: 'Hold code',
                  stateKey: 'holdCode',
                  options: [
                    { value: '', label: 'All hold codes' },
                    { value: 'C1', label: 'C1 — Credit limit' },
                    { value: 'M1', label: 'M1 — Margin review' },
                    { value: 'A1', label: 'A1 — Approval required' },
                  ],
                },
              ],
              actions: [
                {
                  id: 'run-search',
                  label: 'Load held orders',
                  variant: 'primary',
                  actions: [
                    {
                      type: 'callOrchestration',
                      binding: 'listHeldOrders',
                      inputs: {
                        Branch_Plant: { $state: 'branchPlant' },
                        Hold_Code: { $state: 'holdCode' },
                      },
                      targetStateKey: 'orders',
                    },
                  ],
                },
                {
                  id: 'summarize-held',
                  label: 'Summarize held total',
                  variant: 'secondary',
                  actions: [{ type: 'runScript', scriptId: 'summarizeHeldTotal' }],
                },
              ],
            },
          ],
        },
        {
          kind: 'section',
          id: 'results-section',
          title: 'Matching orders',
          step: 2,
          blocks: [
            {
              kind: 'table',
              id: 'orders-table',
              title: 'Held sales orders',
              rowsPath: 'orders',
              filterField: 'F4201_HOLD',
              filterLabel: 'Hold code',
              searchable: true,
              sortable: true,
              emptyMessage: 'No held orders match these filters.',
              selectStateKey: 'selectedOrder',
              rowActionLabel: 'Review',
              rowActions: [{ type: 'navigate', cardId: 'release' }],
              bulkAction: {
                label: 'Release selected',
                binding: 'releaseHold',
                confirm: true,
                inputs: {
                  Order_Number: { $item: 'F4201_DOCO' },
                  Order_Type: { $item: 'F4201_DCTO' },
                  Release_Reason: 'MANAGER_SIGN_OFF',
                },
              },
              columns: [
                { key: 'F4201_DOCO', label: 'Order' },
                { key: 'F4201_DCTO', label: 'Type' },
                { key: 'F4201_AN8', label: 'Customer' },
                { key: 'F4201_MCU', label: 'Branch' },
                {
                  key: 'F4201_HOLD',
                  label: 'Hold',
                  toneMap: { C1: 'warning', M1: 'warning', A1: 'info' },
                },
                { key: 'F4201_OTOT', label: 'Order Total', format: 'currency', summary: 'sum' },
              ],
            },
          ],
        },
      ],
    },
    {
      id: 'release',
      title: 'Review & Release Hold',
      description:
        'Verify the order details and choose a reason before releasing the hold in JD Edwards.',
      blocks: [
        {
          kind: 'facts',
          id: 'order-facts',
          title: 'Selected sales order',
          items: [
            { label: 'Order number', value: { $state: 'selectedOrder.F4201_DOCO' } },
            { label: 'Order type', value: { $state: 'selectedOrder.F4201_DCTO' } },
            { label: 'Customer', value: { $state: 'selectedOrder.F4201_AN8' } },
            { label: 'Branch / Plant', value: { $state: 'selectedOrder.F4201_MCU' } },
            { label: 'Hold code', value: { $state: 'selectedOrder.F4201_HOLD' } },
            {
              label: 'Order total',
              value: { $state: 'selectedOrder.F4201_OTOT' },
              format: 'currency',
            },
          ],
        },
        {
          kind: 'section',
          id: 'release-form-section',
          title: 'Release decision',
          step: 3,
          blocks: [
            {
              kind: 'form',
              id: 'release-form',
              columns: 1,
              fields: [
                {
                  id: 'release-reason',
                  kind: 'select',
                  label: 'Release reason',
                  stateKey: 'releaseReason',
                  placeholder: 'Select a release reason',
                  required: true,
                  options: [
                    { value: 'CREDIT_APPROVED', label: 'Credit override approved' },
                    { value: 'PREPAYMENT_RECEIVED', label: 'Prepayment confirmed' },
                    { value: 'MANAGER_SIGN_OFF', label: 'Branch manager sign-off' },
                  ],
                },
              ],
              actions: [
                {
                  id: 'release-button',
                  label: 'Release order hold',
                  variant: 'primary',
                  disabled: { op: 'empty', value: { $state: 'releaseReason' } },
                  actions: [
                    {
                      type: 'callOrchestration',
                      binding: 'releaseHold',
                      confirm: true,
                      inputs: {
                        Order_Number: { $state: 'selectedOrder.F4201_DOCO' },
                        Order_Type: { $state: 'selectedOrder.F4201_DCTO' },
                        Release_Reason: { $state: 'releaseReason' },
                      },
                      targetStateKey: 'releaseReply',
                      onFailure: [
                        {
                          type: 'callOrchestration',
                          binding: 'listHeldOrders',
                          inputs: {
                            Branch_Plant: { $state: 'branchPlant' },
                            Hold_Code: { $state: 'holdCode' },
                          },
                          targetStateKey: 'orders',
                        },
                      ],
                    },
                  ],
                },
                {
                  id: 'back-button',
                  label: 'Back to held orders',
                  variant: 'secondary',
                  actions: [{ type: 'navigate', cardId: 'search' }],
                },
              ],
            },
          ],
        },
        {
          kind: 'rawResponse',
          id: 'release-raw',
          label: 'Raw EnterpriseOne response',
          valuePath: 'releaseReply',
          visible: { op: 'nonEmpty', value: { $state: 'releaseReply' } },
        },
      ],
    },
  ],
}

export const ADDRESS_BOOK_STACK: StackSpec = {
  version: 1,
  meta: {
    id: 'address-book-quick-update',
    title: 'Address Book Name Update',
    subtitle: 'Single-record guided update',
    description: 'Update an Address Book alpha name with confirmation and raw AIS reply details.',
  },
  orchestrations: {
    updateAddressBook: {
      name: 'DEMO_ORCH_ADDRESSBOOKUPDATE',
      label: 'Update address book name',
      mode: 'mutation',
      inputFormat: 'inputs',
      touches: { program: 'P01012', writes: ['F0101'] },
      confirmationEvidence: { requiredKeys: ['jde__simpleMessage'] },
      confirmTitle: 'Update Address Book record?',
      confirmMessage: 'This updates the alpha name in EnterpriseOne immediately.',
      confirmActionLabel: 'Update record',
    },
  },
  initialState: {
    addressNumber: '',
    alphaName: '',
    lastReply: undefined,
  },
  initialCard: 'update',
  cards: [
    {
      id: 'update',
      title: 'Update Address Book',
      blocks: [
        {
          kind: 'section',
          id: 'ab-section',
          title: 'Address Book details',
          step: 1,
          blocks: [
            {
              kind: 'form',
              id: 'ab-form',
              columns: 2,
              fields: [
                {
                  id: 'ab-number',
                  kind: 'text',
                  label: 'Address Number',
                  stateKey: 'addressNumber',
                  placeholder: '4242',
                  required: true,
                },
                {
                  id: 'ab-name',
                  kind: 'text',
                  label: 'Alpha Name',
                  stateKey: 'alphaName',
                  placeholder: 'Acme Manufacturing',
                  required: true,
                },
              ],
              actions: [
                {
                  id: 'ab-submit',
                  label: 'Update Address Book',
                  variant: 'primary',
                  disabled: {
                    op: 'or',
                    clauses: [
                      { op: 'empty', value: { $state: 'addressNumber' } },
                      { op: 'empty', value: { $state: 'alphaName' } },
                    ],
                  },
                  actions: [
                    {
                      type: 'callOrchestration',
                      binding: 'updateAddressBook',
                      confirm: true,
                      inputs: {
                        Address_Number: { $state: 'addressNumber' },
                        Name: { $state: 'alphaName' },
                      },
                      targetStateKey: 'lastReply',
                      onFailure: [{ type: 'setState', key: 'lastReply', value: null }],
                    },
                  ],
                },
                {
                  id: 'ab-reset',
                  label: 'Clear form',
                  variant: 'secondary',
                  actions: [{ type: 'resetState' }],
                },
              ],
            },
          ],
        },
        {
          kind: 'rawResponse',
          id: 'ab-raw',
          label: 'Raw EnterpriseOne response',
          valuePath: 'lastReply',
          visible: { op: 'nonEmpty', value: { $state: 'lastReply' } },
        },
      ],
    },
  ],
}

/** Moves a scanned lot between warehouse locations. */
export const LOT_TRANSFER_STACK: StackSpec = {
  version: 1,
  meta: {
    id: 'lot-transfer',
    title: 'Lot transfer',
    subtitle: 'Scan a lot and move it',
    description: 'Moves a scanned lot between warehouse locations.',
    targets: ['android'],
  },
  orchestrations: {
    postTransfer: {
      name: 'ORCH_InventoryTransfer',
      label: 'Post transfer',
      mode: 'mutation',
      inputFormat: 'inputs',
      touches: { program: 'P4113', writes: ['F4111'] },
      confirmationEvidence: { requiredKeys: ['jde__simpleMessage'] },
      confirmTitle: 'Post this transfer?',
      confirmMessage:
        'Move {{state.quantity}} of lot {{state.lotNumber}} from {{state.fromLocation}} to {{state.toLocation}}?',
      confirmActionLabel: 'Post transfer',
    },
  },
  initialState: {
    branchPlant: 'M30',
    itemNumber: '',
    fromLocation: '',
    toLocation: '',
    lotNumber: '',
    quantity: '',
    lastReply: undefined,
  },
  initialCard: 'transfer',
  cards: [
    {
      id: 'transfer',
      title: 'Lot transfer',
      blocks: [
        {
          kind: 'form',
          id: 'lot-form',
          columns: 2,
          fields: [
            {
              id: 'lot',
              kind: 'scan',
              label: 'Lot',
              stateKey: 'lotNumber',
              required: true,
            },
            {
              id: 'item',
              kind: 'scan',
              label: 'Item',
              stateKey: 'itemNumber',
              required: true,
            },
            {
              id: 'from',
              kind: 'scan',
              label: 'From location',
              stateKey: 'fromLocation',
              required: true,
            },
            {
              id: 'to',
              kind: 'scan',
              label: 'To location',
              stateKey: 'toLocation',
              required: true,
            },
            {
              id: 'quantity',
              kind: 'quantity',
              label: 'Quantity',
              stateKey: 'quantity',
              min: 1,
              required: true,
            },
          ],
          actions: [
            {
              id: 'lot-form-post',
              label: 'Post transfer',
              variant: 'primary',
              disabled: {
                op: 'or',
                clauses: [
                  { op: 'empty', value: { $state: 'itemNumber' } },
                  { op: 'empty', value: { $state: 'fromLocation' } },
                  { op: 'empty', value: { $state: 'toLocation' } },
                  { op: 'empty', value: { $state: 'lotNumber' } },
                  { op: 'empty', value: { $state: 'quantity' } },
                ],
              },
              actions: [
                {
                  type: 'callOrchestration',
                  binding: 'postTransfer',
                  confirm: true,
                  inputs: {
                    BranchPlant: { $state: 'branchPlant' },
                    ItemNumber: { $state: 'itemNumber' },
                    FromLocation: { $state: 'fromLocation' },
                    ToLocation: { $state: 'toLocation' },
                    LotNumber: { $state: 'lotNumber' },
                    Quantity: { $state: 'quantity' },
                  },
                  targetStateKey: 'lastReply',
                  onFailure: [{ type: 'setState', key: 'lastReply', value: null }],
                },
              ],
            },
          ],
        },
      ],
    },
  ],
}

/** Moves the next lot from the warehouse to Line 3. */
export const LINE_STAGING_STACK: StackSpec = {
  version: 1,
  meta: {
    id: 'line-3-staging',
    title: 'Line 3 staging',
    subtitle: 'Bring the next lot to the line',
    description: 'Moves the next lot from the warehouse to Line 3.',
    targets: ['ignition'],
  },
  tags: {
    lineStatus: {
      label: 'Line status',
      defaultPath: '[default]Line3/Status',
      mode: 'read',
      dataType: 'string',
      requireGoodQuality: false,
    },
  },
  orchestrations: {
    postTransfer: {
      name: 'ORCH_InventoryTransfer',
      label: 'Post transfer',
      mode: 'mutation',
      inputFormat: 'inputs',
      touches: { program: 'P4113', writes: ['F4111'] },
      confirmationEvidence: { requiredKeys: ['jde__simpleMessage'] },
      confirmTitle: 'Post this transfer?',
      confirmMessage:
        'Move {{state.quantity}} of lot {{state.lotNumber}} from {{state.fromLocation}} to {{state.toLocation}}?',
      confirmActionLabel: 'Post transfer',
    },
  },
  initialState: {
    branchPlant: 'M30',
    itemNumber: '',
    fromLocation: '',
    toLocation: 'LINE-3',
    lotNumber: '',
    quantity: '',
    lastReply: undefined,
    recentTransfers: [
      { lot: 'LOT-2291', item: '220-BIKE-FRAME', from: 'A-01-04', quantity: 24, posted: '06:42' },
      { lot: 'LOT-2288', item: '230-BRAKE-KIT', from: 'B-02-11', quantity: 18, posted: '06:15' },
      { lot: 'LOT-2284', item: '240-WHEELSET', from: 'C-04-02', quantity: 12, posted: '05:58' },
    ],
  },
  initialCard: 'staging',
  cards: [
    {
      id: 'staging',
      title: 'Line 3 staging',
      blocks: [
        {
          kind: 'facts',
          id: 'staging-context',
          items: [
            { label: 'Branch / Plant', value: { $state: 'branchPlant' } },
            { label: 'Destination', value: { $state: 'toLocation' } },
            { label: 'Writes JD Edwards', value: 'P4113 · F4111' },
          ],
        },
        {
          kind: 'form',
          id: 'staging-form',
          columns: 2,
          fields: [
            {
              id: 'lot',
              kind: 'text',
              label: 'Lot',
              stateKey: 'lotNumber',
              required: true,
            },
            {
              id: 'item',
              kind: 'text',
              label: 'Item',
              stateKey: 'itemNumber',
              required: true,
            },
            {
              id: 'from',
              kind: 'text',
              label: 'From',
              stateKey: 'fromLocation',
              required: true,
            },
            {
              id: 'quantity',
              kind: 'quantity',
              label: 'Quantity',
              stateKey: 'quantity',
              min: 1,
              required: true,
            },
          ],
          actions: [
            {
              id: 'staging-form-post',
              label: 'Post transfer',
              variant: 'primary',
              disabled: {
                op: 'or',
                clauses: [
                  { op: 'empty', value: { $state: 'itemNumber' } },
                  { op: 'empty', value: { $state: 'fromLocation' } },
                  { op: 'empty', value: { $state: 'lotNumber' } },
                  { op: 'empty', value: { $state: 'quantity' } },
                ],
              },
              actions: [
                {
                  type: 'callOrchestration',
                  binding: 'postTransfer',
                  confirm: true,
                  inputs: {
                    BranchPlant: { $state: 'branchPlant' },
                    ItemNumber: { $state: 'itemNumber' },
                    FromLocation: { $state: 'fromLocation' },
                    ToLocation: { $state: 'toLocation' },
                    LotNumber: { $state: 'lotNumber' },
                    Quantity: { $state: 'quantity' },
                  },
                  targetStateKey: 'lastReply',
                  onFailure: [{ type: 'setState', key: 'lastReply', value: null }],
                },
              ],
            },
          ],
        },
        {
          kind: 'table',
          id: 'recent-transfers',
          title: 'Recent transfers to Line 3',
          rowsPath: 'recentTransfers',
          searchable: false,
          exportable: false,
          columns: [
            { key: 'lot', label: 'Lot' },
            { key: 'item', label: 'Item' },
            { key: 'from', label: 'From' },
            { key: 'quantity', label: 'Quantity', format: 'number' },
            { key: 'posted', label: 'Posted' },
          ],
        },
      ],
    },
  ],
}

export const SAMPLE_STACKS: readonly StackSpec[] = [
  HELD_ORDERS_STACK,
  ADDRESS_BOOK_STACK,
  LOT_TRANSFER_STACK,
  LINE_STAGING_STACK,
]
