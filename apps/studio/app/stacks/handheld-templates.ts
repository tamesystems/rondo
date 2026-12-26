import { createUniqueId, type StackSpec } from '@tamesystems/rondo-stacks'

function nextId(base: string, existingIds: ReadonlySet<string>): string {
  return createUniqueId('', base, existingIds)
}

function buildPoReceivingFormBlock(): StackSpec['cards'][number]['blocks'][number] {
  return {
    kind: 'form',
    id: 'po-receive-form',
    columns: 2,
    fields: [
      {
        id: 'f-po-scan',
        kind: 'scan',
        label: 'Scan PO, Location, or Lot',
        stateKey: 'scanInput',
        placeholder: 'Scan PO-*, LOC-*, or LOT-*',
        hint: 'Prefix PO- loads open PO lines; LOC- sets putaway location; LOT- sets lot.',
        colSpan: 2,
        clearOnScan: true,
        scanRules: [
          {
            id: 'r-po',
            label: 'Purchase Order',
            tone: 'info',
            prefix: 'PO-',
            stripPrefix: true,
            targetStateKey: 'orderNumber',
          },
          {
            id: 'r-loc',
            label: 'Location',
            tone: 'success',
            prefix: 'LOC-',
            stripPrefix: true,
            targetStateKey: 'location',
          },
          {
            id: 'r-lot',
            label: 'Lot',
            tone: 'warning',
            prefix: 'LOT-',
            stripPrefix: true,
            targetStateKey: 'lotNumber',
          },
        ],
        onScan: [
          {
            type: 'callOrchestration',
            binding: 'lookupPoLines',
            inputs: {
              BranchPlant: { $state: 'branchPlant' },
              OrderNumber: { $state: 'orderNumber' },
            },
            targetStateKey: 'poLines',
          },
        ],
      },
      {
        id: 'f-po-num',
        kind: 'text',
        label: 'PO Number',
        stateKey: 'orderNumber',
        required: true,
      },
      {
        id: 'f-po-qty',
        kind: 'quantity',
        label: 'Receive Quantity',
        stateKey: 'receiveQty',
        unit: 'EA',
        min: 0,
        step: 1,
        required: true,
      },
      {
        id: 'f-po-loc',
        kind: 'text',
        label: 'Putaway Location',
        stateKey: 'location',
        required: true,
      },
      {
        id: 'f-po-lot',
        kind: 'text',
        label: 'Lot / Serial',
        stateKey: 'lotNumber',
      },
    ],
    actions: [
      {
        id: 'btn-post-receipt',
        label: 'Post Receipt',
        variant: 'primary',
        actions: [
          {
            type: 'callOrchestration',
            binding: 'postPoReceipt',
            confirm: true,
            inputs: {
              BranchPlant: { $state: 'branchPlant' },
              OrderNumber: { $state: 'orderNumber' },
              LineNumber: { $state: 'lineNumber' },
              ItemNumber: { $state: 'itemNumber' },
              Location: { $state: 'location' },
              LotNumber: { $state: 'lotNumber' },
              Quantity: { $state: 'receiveQty' },
            },
            onFailure: [
              {
                type: 'callOrchestration',
                binding: 'lookupPoLines',
                inputs: {
                  BranchPlant: { $state: 'branchPlant' },
                  OrderNumber: { $state: 'orderNumber' },
                },
                targetStateKey: 'poLines',
              },
            ],
          },
        ],
      },
    ],
  }
}

/** Generic PO Receiving template (P4312) targeting both E1 Classic Pages and Android handhelds. */
export function buildHandheldPoReceivingStack(existingIds: ReadonlySet<string>): StackSpec {
  return {
    version: 1,
    meta: {
      id: nextId('handheld-po-receiving', existingIds),
      title: 'PO Receiving (Handheld + E1)',
      subtitle: 'Scan PO or item barcode, enter received quantity, and post receipt to JDE',
      description:
        'Generic Purchase Order Receiving workflow (F4311 / P4312) supporting Zebra/Honeywell scanners and desktop browsers.',
      targets: ['e1', 'android'],
    },
    orchestrations: {
      lookupPoLines: {
        name: 'ORCH_GET_OPEN_PO_LINES',
        label: 'Lookup Open PO Lines',
        mode: 'query',
        inputFormat: 'inputs',
        resultPath: 'ServiceRequest1.fs_DATABROWSE_F4311.data.gridData.rowset',
      },
      postPoReceipt: {
        name: 'ORCH_POST_PO_RECEIPT',
        label: 'Post PO Receipt',
        mode: 'mutation',
        inputFormat: 'inputs',
        confirmationEvidence: { requiredKeys: ['receiptNumber'] },
        confirmTitle: 'Post purchase order receipt?',
        confirmMessage: 'Record this received quantity in JD Edwards EnterpriseOne?',
        confirmActionLabel: 'Post Receipt',
      },
    },
    initialState: {
      branchPlant: '30',
      scanInput: '',
      orderNumber: '',
      lineNumber: '',
      itemNumber: '',
      location: '',
      lotNumber: '',
      receiveQty: '0',
      poLines: [],
    },
    initialCard: 'receive',
    cards: [
      {
        id: 'receive',
        title: 'Scan & Receive',
        blocks: [
          buildPoReceivingFormBlock(),
          {
            kind: 'table',
            id: 'po-lines-table',
            title: 'Open PO Lines',
            rowsPath: 'poLines',
            mobileCardTemplate: {
              titleKey: 'F4311_LITM',
              subtitleKey: 'F4311_DSC1',
              metricKey: 'F4311_UOPN',
            },
            columns: [
              { key: 'F4311_LNID', label: 'Line' },
              { key: 'F4311_LITM', label: 'Item' },
              { key: 'F4311_DSC1', label: 'Description' },
              { key: 'F4311_UOPN', label: 'Open Qty', format: 'number' },
            ],
            rowActionLabel: 'Select Line',
            rowActions: [
              { type: 'setState', key: 'lineNumber', value: { $item: 'F4311_LNID' } },
              { type: 'setState', key: 'itemNumber', value: { $item: 'F4311_LITM' } },
              { type: 'setState', key: 'receiveQty', value: { $item: 'F4311_UOPN' } },
            ],
          },
        ],
      },
    ],
  }
}

function buildCycleCountFormBlock(): StackSpec['cards'][number]['blocks'][number] {
  return {
    kind: 'form',
    id: 'cycle-count-form',
    columns: 2,
    fields: [
      {
        id: 'f-cc-scan',
        kind: 'scan',
        label: 'Scan Cycle, Location, or Item',
        stateKey: 'scanInput',
        placeholder: 'Scan CC-*, LOC-*, or Item',
        colSpan: 2,
        clearOnScan: true,
        scanRules: [
          {
            id: 'r-cc',
            label: 'Cycle Sheet',
            tone: 'info',
            prefix: 'CC-',
            stripPrefix: true,
            targetStateKey: 'cycleNumber',
          },
          {
            id: 'r-cc-loc',
            label: 'Location',
            tone: 'success',
            prefix: 'LOC-',
            stripPrefix: true,
            targetStateKey: 'location',
          },
          {
            id: 'r-cc-item',
            label: 'Item',
            tone: 'neutral',
            pattern: '^.+$',
            targetStateKey: 'itemNumber',
          },
        ],
        onScan: [
          {
            type: 'callOrchestration',
            binding: 'lookupCountLines',
            inputs: {
              BranchPlant: { $state: 'branchPlant' },
              CycleNumber: { $state: 'cycleNumber' },
            },
            targetStateKey: 'countLines',
          },
        ],
      },
      {
        id: 'f-cc-loc-val',
        kind: 'text',
        label: 'Location',
        stateKey: 'location',
        required: true,
      },
      {
        id: 'f-cc-qty',
        kind: 'quantity',
        label: 'Counted Quantity',
        stateKey: 'countedQty',
        unit: 'EA',
        min: 0,
        step: 1,
        required: true,
      },
    ],
    actions: [
      {
        id: 'btn-submit-count',
        label: 'Submit Count',
        variant: 'primary',
        actions: [
          {
            type: 'callOrchestration',
            binding: 'submitCount',
            confirm: true,
            inputs: {
              BranchPlant: { $state: 'branchPlant' },
              CycleNumber: { $state: 'cycleNumber' },
              Location: { $state: 'location' },
              ItemNumber: { $state: 'itemNumber' },
              LotNumber: { $state: 'lotNumber' },
              CountedQuantity: { $state: 'countedQty' },
            },
            onFailure: [
              {
                type: 'callOrchestration',
                binding: 'lookupCountLines',
                inputs: {
                  BranchPlant: { $state: 'branchPlant' },
                  CycleNumber: { $state: 'cycleNumber' },
                },
                targetStateKey: 'countLines',
              },
            ],
          },
        ],
      },
    ],
  }
}

/** Generic Cycle Count template (P41240) supporting zero counts (zero is not blank). */
export function buildHandheldCycleCountStack(existingIds: ReadonlySet<string>): StackSpec {
  return {
    version: 1,
    meta: {
      id: nextId('handheld-cycle-count', existingIds),
      title: 'Cycle Count Entry (Handheld + E1)',
      subtitle: 'Scan count sheet, location, or item and submit verified physical counts',
      description:
        'Generic JDE Cycle Count entry workflow (F4141 / P41240) where 0 is a valid physical count.',
      targets: ['e1', 'android'],
    },
    orchestrations: {
      lookupCountLines: {
        name: 'ORCH_GET_CYCLE_COUNT_LINES',
        label: 'Lookup Cycle Count Lines',
        mode: 'query',
        inputFormat: 'inputs',
        resultPath: 'ServiceRequest1.fs_DATABROWSE_F4141.data.gridData.rowset',
      },
      submitCount: {
        name: 'ORCH_SUBMIT_CYCLE_COUNT',
        label: 'Submit Cycle Count',
        mode: 'mutation',
        inputFormat: 'inputs',
        offlineQueueable: true,
        confirmationEvidence: { expectFields: { countSubmitted: true } },
        confirmTitle: 'Submit cycle count?',
        confirmMessage: 'Record this physical count in JD Edwards EnterpriseOne?',
        confirmActionLabel: 'Submit Count',
      },
    },
    initialState: {
      branchPlant: '30',
      cycleNumber: '',
      scanInput: '',
      location: '',
      itemNumber: '',
      lotNumber: '',
      countedQty: '',
      countLines: [],
    },
    initialCard: 'count',
    cards: [
      {
        id: 'count',
        title: 'Cycle Count',
        blocks: [
          buildCycleCountFormBlock(),
          {
            kind: 'table',
            id: 'cc-lines-table',
            title: 'Cycle Count Lines',
            rowsPath: 'countLines',
            mobileCardTemplate: {
              titleKey: 'F4141_LOCN',
              subtitleKey: 'F4141_LITM',
              metricKey: 'F4141_TQOH',
            },
            columns: [
              { key: 'F4141_LOCN', label: 'Location' },
              { key: 'F4141_LITM', label: 'Item' },
              { key: 'F4141_LOTN', label: 'Lot' },
              { key: 'F4141_TQOH', label: 'Expected', format: 'number' },
            ],
            rowActionLabel: 'Count Line',
            rowActions: [
              { type: 'setState', key: 'location', value: { $item: 'F4141_LOCN' } },
              { type: 'setState', key: 'itemNumber', value: { $item: 'F4141_LITM' } },
              { type: 'setState', key: 'lotNumber', value: { $item: 'F4141_LOTN' } },
            ],
          },
        ],
      },
    ],
  }
}

/** Generic Item & Location Availability Inquiry template (P41202 / F41021). */
export function buildHandheldItemInquiryStack(existingIds: ReadonlySet<string>): StackSpec {
  return {
    version: 1,
    meta: {
      id: nextId('handheld-item-inquiry', existingIds),
      title: 'Item & Location Inquiry (Handheld + E1)',
      subtitle: 'Scan any item, lot, or bin location to check live JDE availability',
      description:
        'Read-only JDE Item Availability inquiry (F41021 / P41202) built for instant warehouse floor lookups.',
      targets: ['e1', 'android'],
    },
    orchestrations: {
      queryAvailability: {
        name: 'ORCH_GET_ITEM_AVAILABILITY',
        label: 'Query Item Availability',
        mode: 'query',
        inputFormat: 'inputs',
        resultPath: 'ServiceRequest1.fs_DATABROWSE_F41021.data.gridData.rowset',
      },
    },
    initialState: {
      branchPlant: '30',
      scanInput: '',
      itemNumber: '',
      location: '',
      availabilityRows: [],
    },
    initialCard: 'inquiry',
    cards: [
      {
        id: 'inquiry',
        title: 'Availability',
        blocks: [
          {
            kind: 'form',
            id: 'inquiry-form',
            columns: 2,
            fields: [
              {
                id: 'f-inq-scan',
                kind: 'scan',
                label: 'Scan Item or Location',
                stateKey: 'scanInput',
                placeholder: 'Scan LOC-* or Item Number',
                colSpan: 2,
                clearOnScan: true,
                scanRules: [
                  {
                    id: 'r-inq-loc',
                    label: 'Location',
                    tone: 'info',
                    prefix: 'LOC-',
                    stripPrefix: true,
                    targetStateKey: 'location',
                  },
                  {
                    id: 'r-inq-item',
                    label: 'Item',
                    tone: 'success',
                    pattern: '^.+$',
                    targetStateKey: 'itemNumber',
                  },
                ],
                onScan: [
                  {
                    type: 'callOrchestration',
                    binding: 'queryAvailability',
                    inputs: {
                      BranchPlant: { $state: 'branchPlant' },
                      ItemNumber: { $state: 'itemNumber' },
                      Location: { $state: 'location' },
                    },
                    targetStateKey: 'availabilityRows',
                  },
                ],
              },
              {
                id: 'f-inq-branch',
                kind: 'text',
                label: 'Branch / Plant',
                stateKey: 'branchPlant',
              },
              {
                id: 'f-inq-item',
                kind: 'text',
                label: 'Item Number',
                stateKey: 'itemNumber',
              },
            ],
            actions: [
              {
                id: 'btn-run-inquiry',
                label: 'Check Availability',
                variant: 'primary',
                actions: [
                  {
                    type: 'callOrchestration',
                    binding: 'queryAvailability',
                    inputs: {
                      BranchPlant: { $state: 'branchPlant' },
                      ItemNumber: { $state: 'itemNumber' },
                      Location: { $state: 'location' },
                    },
                    targetStateKey: 'availabilityRows',
                  },
                ],
              },
            ],
          },
          {
            kind: 'metrics',
            id: 'inq-metrics',
            items: [
              {
                id: 'm-total-oh',
                label: 'Total On Hand',
                rowsPath: 'availabilityRows',
                aggregate: 'sum',
                fieldKey: 'F41021_PQOH',
                format: 'number',
              },
            ],
          },
          {
            kind: 'table',
            id: 'inq-table',
            title: 'Stock by Location',
            rowsPath: 'availabilityRows',
            searchable: true,
            mobileCardTemplate: {
              titleKey: 'F41021_LOCN',
              subtitleKey: 'F41021_LOTN',
              metricKey: 'F41021_PQOH',
            },
            columns: [
              { key: 'F41021_LOCN', label: 'Location' },
              { key: 'F41021_LOTN', label: 'Lot / Serial' },
              { key: 'F41021_PQOH', label: 'On Hand', format: 'number' },
              { key: 'F41021_PCOM', label: 'Committed', format: 'number' },
            ],
          },
        ],
      },
    ],
  }
}
