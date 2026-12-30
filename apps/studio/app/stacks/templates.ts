import { createUniqueId, type StackSpec } from '@tamesystems/rondo-stacks'
import type { IconName } from '@tamesystems/rondo-ui'

import { CORE_JDE_WORKFLOW_TEMPLATES } from './core-jde-workflows.ts'
import {
  buildHandheldCycleCountStack,
  buildHandheldItemInquiryStack,
  buildHandheldPoReceivingStack,
} from './handheld-templates.ts'
import {
  buildIgnitionMaterialIssueStack,
  buildIgnitionScrapReportingStack,
  buildIgnitionWoCompletionStack,
} from './ignition-templates.ts'
import {
  buildApVoucherExceptionsStack,
  buildCamEquipmentInspectionStack,
  buildCustomerOnboardingStack,
  buildCycleCountApprovalStack,
  buildRfidShipConfirmStack,
} from './lighthouse-templates.ts'
import {
  buildCheckweigherSpcMonitorStack,
  buildLotQaDispositionStack,
  buildSupplyChainCafeOneStack,
} from './lighthouse-wave3-templates.ts'

export interface StackTemplateOption {
  readonly id: string
  readonly title: string
  readonly category: string
  readonly icon: IconName
  readonly description: string
  readonly build: (existingIds: ReadonlySet<string>) => StackSpec
}

function nextId(base: string, existingIds: ReadonlySet<string>): string {
  return createUniqueId('', base, existingIds)
}

function buildBlankStack(existingIds: ReadonlySet<string>): StackSpec {
  return {
    version: 1,
    meta: {
      id: nextId('blank-stack', existingIds),
      title: 'New EnterpriseOne App',
      description: 'Add sections, forms, tables, and JD Edwards orchestrations.',
    },
    orchestrations: {},
    initialState: {},
    initialCard: 'home',
    cards: [
      {
        id: 'home',
        title: 'Home',
        description: 'Click + Add block below to start building this card.',
        blocks: [
          {
            kind: 'banner',
            id: 'welcome-banner',
            tone: 'info',
            title: 'Ready to customize',
            message: 'Add a JD Edwards orchestration in the left rail, then add blocks below.',
          },
        ],
      },
    ],
  }
}

function buildLookupDetailStack(existingIds: ReadonlySet<string>): StackSpec {
  return {
    version: 1,
    meta: {
      id: nextId('lookup-detail-app', existingIds),
      title: 'Lookup & Detail App',
      description: 'Search records in JD Edwards, summarize totals, and drill into a detail card.',
    },
    orchestrations: {
      searchRecords: {
        name: 'ORCH_SEARCH_RECORDS',
        label: 'Search records',
        mode: 'query',
        inputFormat: 'inputs',
        resultPath: 'ServiceRequest1.fs_DATABROWSE_F4201.data.gridData.rowset',
      },
    },
    initialState: { filterKey: '', results: [], selectedRecord: undefined },
    urlParams: ['filterKey'],
    initialCard: 'search',
    cards: [
      {
        id: 'search',
        title: 'Search',
        description: 'Filter records and click Review on any row.',
        blocks: [
          {
            kind: 'metrics',
            id: 'summary-metrics',
            items: [
              {
                id: 'm-count',
                label: 'Matching records',
                rowsPath: 'results',
                aggregate: 'count',
                format: 'number',
              },
              {
                id: 'm-total',
                label: 'Total amount',
                rowsPath: 'results',
                aggregate: 'sum',
                fieldKey: 'AMOUNT',
                format: 'currency',
              },
            ],
          },
          {
            kind: 'section',
            id: 'sec-filter',
            title: 'Search criteria',
            step: 1,
            blocks: [
              {
                kind: 'form',
                id: 'search-form',
                columns: 2,
                fields: [
                  {
                    id: 'f-key',
                    kind: 'text',
                    label: 'Branch / Plant',
                    stateKey: 'filterKey',
                    placeholder: '30',
                  },
                ],
                actions: [
                  {
                    id: 'btn-search',
                    label: 'Search',
                    variant: 'primary',
                    actions: [
                      {
                        type: 'callOrchestration',
                        binding: 'searchRecords',
                        inputs: { Branch_Plant: { $state: 'filterKey' } },
                        targetStateKey: 'results',
                      },
                    ],
                  },
                ],
              },
            ],
          },
          {
            kind: 'section',
            id: 'sec-results',
            title: 'Results',
            step: 2,
            blocks: [
              {
                kind: 'table',
                id: 'results-table',
                title: 'Matching records',
                rowsPath: 'results',
                columns: [
                  { key: 'RECORD_ID', label: 'Record' },
                  { key: 'STATUS', label: 'Status' },
                  { key: 'AMOUNT', label: 'Amount', format: 'currency' },
                ],
                selectStateKey: 'selectedRecord',
                rowActionLabel: 'Review',
                rowActions: [{ type: 'navigate', cardId: 'detail' }],
              },
            ],
          },
        ],
      },
      {
        id: 'detail',
        title: 'Record Detail',
        description: 'Inspect the selected record.',
        blocks: [
          {
            kind: 'facts',
            id: 'record-facts',
            title: 'Selected record',
            items: [
              { label: 'Record', value: { $state: 'selectedRecord.RECORD_ID' } },
              { label: 'Status', value: { $state: 'selectedRecord.STATUS' } },
              { label: 'Amount', value: { $state: 'selectedRecord.AMOUNT' }, format: 'currency' },
            ],
          },
          {
            kind: 'actions',
            id: 'detail-actions',
            buttons: [
              {
                id: 'btn-back',
                label: 'Back to search',
                variant: 'secondary',
                actions: [{ type: 'navigate', cardId: 'search' }],
              },
            ],
          },
        ],
      },
    ],
  }
}

function buildGuidedUpdateStack(existingIds: ReadonlySet<string>): StackSpec {
  return {
    version: 1,
    meta: {
      id: nextId('guided-update-app', existingIds),
      title: 'Guided Update Form',
      description: 'Collect required inputs and confirm before updating JD Edwards.',
    },
    orchestrations: {
      submitUpdate: {
        name: 'ORCH_UPDATE_RECORD',
        label: 'Update record',
        mode: 'mutation',
        inputFormat: 'inputs',
        confirmationEvidence: { expectFields: { recordUpdated: true } },
        confirmTitle: 'Update JD Edwards record?',
        confirmMessage: 'This will update the record in JD Edwards immediately.',
        confirmActionLabel: 'Update record',
      },
    },
    initialState: { recordId: '', newValue: '', updateReply: undefined },
    initialCard: 'update',
    cards: [
      {
        id: 'update',
        title: 'Update',
        blocks: [
          {
            kind: 'section',
            id: 'sec-update',
            title: 'Enter update details',
            step: 1,
            blocks: [
              {
                kind: 'form',
                id: 'update-form',
                columns: 2,
                fields: [
                  {
                    id: 'f-record',
                    kind: 'text',
                    label: 'Record number',
                    stateKey: 'recordId',
                    required: true,
                  },
                  {
                    id: 'f-value',
                    kind: 'text',
                    label: 'New value',
                    stateKey: 'newValue',
                    required: true,
                  },
                ],
                actions: [
                  {
                    id: 'btn-submit',
                    label: 'Update record',
                    variant: 'primary',
                    actions: [
                      {
                        type: 'callOrchestration',
                        binding: 'submitUpdate',
                        confirm: true,
                        inputs: {
                          Record_Number: { $state: 'recordId' },
                          New_Value: { $state: 'newValue' },
                        },
                        targetStateKey: 'updateReply',
                        onFailure: [{ type: 'setState', key: 'updateReply', value: null }],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  }
}

function buildBulkApprovalStack(existingIds: ReadonlySet<string>): StackSpec {
  return {
    version: 1,
    meta: {
      id: nextId('approval-queue-app', existingIds),
      title: 'Approval Queue (Bulk Action)',
      description: 'Review pending items, check multiple rows, and approve them in one batch.',
    },
    orchestrations: {
      loadQueue: {
        name: 'DEMO_ORCH_HELD_ORDERS_GET',
        label: 'Load pending queue',
        mode: 'query',
        inputFormat: 'inputs',
        resultPath: 'ServiceRequest1.fs_DATABROWSE_F4201.data.gridData.rowset',
      },
      approveItem: {
        name: 'DEMO_ORCH_RELEASE_HOLD',
        label: 'Approve selected',
        mode: 'mutation',
        inputFormat: 'inputs',
        confirmationEvidence: { expectFields: { holdReleased: true } },
        confirmTitle: 'Approve selected items?',
        confirmMessage: 'Each checked item will be approved in JD Edwards.',
        confirmActionLabel: 'Approve items',
      },
    },
    initialState: { queueRows: [] },
    initialCard: 'queue',
    cards: [
      {
        id: 'queue',
        title: 'Pending Queue',
        description: 'Check rows below to approve together, or filter by hold code.',
        onEnter: [
          {
            type: 'callOrchestration',
            binding: 'loadQueue',
            inputs: {},
            targetStateKey: 'queueRows',
          },
        ],
        blocks: [
          {
            kind: 'metrics',
            id: 'queue-kpis',
            items: [
              {
                id: 'kpi-cnt',
                label: 'Pending items',
                rowsPath: 'queueRows',
                aggregate: 'count',
                format: 'number',
              },
              {
                id: 'kpi-sum',
                label: 'Total value',
                rowsPath: 'queueRows',
                aggregate: 'sum',
                fieldKey: 'F4201_OTOT',
                format: 'currency',
              },
            ],
          },
          {
            kind: 'section',
            id: 'sec-queue',
            title: 'Select items to approve',
            blocks: [
              {
                kind: 'table',
                id: 'queue-table',
                title: 'Pending items',
                rowsPath: 'queueRows',
                filterField: 'F4201_HOLD',
                pageSize: 25,
                columns: [
                  { key: 'F4201_DOCO', label: 'Order' },
                  { key: 'F4201_AN8', label: 'Customer' },
                  {
                    key: 'F4201_HOLD',
                    label: 'Hold',
                    toneMap: { C1: 'warning', M1: 'danger', A1: 'info' },
                  },
                  { key: 'F4201_OTOT', label: 'Order Total', format: 'currency' },
                ],
                bulkAction: {
                  label: 'Approve selected',
                  binding: 'approveItem',
                  confirm: true,
                  inputs: {
                    Order_Number: { $item: 'F4201_DOCO' },
                    Order_Type: { $item: 'F4201_DCTO' },
                  },
                  onSuccess: [
                    {
                      type: 'callOrchestration',
                      binding: 'loadQueue',
                      inputs: {},
                      targetStateKey: 'queueRows',
                    },
                  ],
                },
              },
            ],
          },
        ],
      },
    ],
  }
}

function buildSpreadsheetUploadStack(existingIds: ReadonlySet<string>): StackSpec {
  return {
    version: 1,
    meta: {
      id: nextId('spreadsheet-upload-app', existingIds),
      title: 'Spreadsheet Upload & Bulk Run',
      description:
        'Upload a CSV or Excel file, review parsed rows, and submit selected rows to JD Edwards.',
    },
    orchestrations: {
      submitRow: {
        name: 'DEMO_ORCH_RELEASE_HOLD',
        label: 'Submit uploaded row',
        mode: 'mutation',
        inputFormat: 'inputs',
        confirmationEvidence: { expectFields: { holdReleased: true } },
        confirmTitle: 'Submit selected spreadsheet rows?',
        confirmMessage: 'Each checked row will be submitted to JD Edwards EnterpriseOne.',
        confirmActionLabel: 'Submit rows',
      },
    },
    initialState: { uploadRows: [] },
    initialCard: 'upload',
    cards: [
      {
        id: 'upload',
        title: 'Upload & Submit',
        description: 'Choose a CSV or Excel file with Order, Type, and Reason columns.',
        blocks: [
          {
            kind: 'section',
            id: 'sec-upload',
            title: 'Load spreadsheet',
            step: 1,
            blocks: [
              {
                kind: 'fileUpload',
                id: 'sheet-upload',
                title: 'Upload CSV or Excel file',
                description: 'First worksheet only. Leading zeros stay text.',
                targetStateKey: 'uploadRows',
                requiredColumns: ['Order', 'Type', 'Reason'],
                maxRows: 500,
              },
            ],
          },
          {
            kind: 'metrics',
            id: 'upload-kpis',
            visible: { op: 'nonEmpty', value: { $state: 'uploadRows' } },
            items: [
              {
                id: 'kpi-upload-rows',
                label: 'Rows loaded',
                rowsPath: 'uploadRows',
                aggregate: 'count',
                format: 'number',
              },
            ],
          },
          {
            kind: 'section',
            id: 'sec-preview',
            title: 'Review and submit',
            step: 2,
            blocks: [
              {
                kind: 'table',
                id: 'upload-table',
                title: 'Uploaded rows',
                rowsPath: 'uploadRows',
                emptyMessage: 'Upload a CSV or Excel file above to preview rows here.',
                pageSize: 25,
                columns: [
                  { key: 'Order', label: 'Order' },
                  { key: 'Type', label: 'Type' },
                  { key: 'Reason', label: 'Reason' },
                ],
                bulkAction: {
                  label: 'Submit selected',
                  binding: 'submitRow',
                  confirm: true,
                  inputs: {
                    Order_Number: { $item: 'Order' },
                    Order_Type: { $item: 'Type' },
                    Reason_Code: { $item: 'Reason' },
                  },
                },
              },
            ],
          },
        ],
      },
    ],
  }
}

function multiLineEnterCard(): StackSpec['cards'][number] {
  return {
    id: 'enter',
    title: 'Enter header & lines',
    description: 'Fill header details and add one or more detail rows below.',
    blocks: [
      {
        kind: 'section',
        id: 'sec-header',
        title: 'Document header',
        step: 1,
        blocks: [
          {
            kind: 'form',
            id: 'header-form',
            columns: 2,
            fields: [
              {
                id: 'f-branch',
                kind: 'text',
                label: 'Branch / Plant',
                stateKey: 'branch',
                required: true,
              },
              {
                id: 'f-order',
                kind: 'text',
                label: 'Order number',
                stateKey: 'orderNumber',
                required: true,
              },
              {
                id: 'f-customer',
                kind: 'lookup',
                label: 'Customer (AN8)',
                stateKey: 'customerNumber',
                placeholder: 'Search F0101 Address Book…',
                lookupBinding: 'vaCustomer',
                lookupQueryInput: 'Query',
                lookupValueKey: 'F0101_AN8',
                lookupLabelKey: 'F0101_ALPH',
              },
              { id: 'f-date', kind: 'date', label: 'Transaction date', stateKey: 'receiptDate' },
            ],
            actions: [],
          },
        ],
      },
      {
        kind: 'metrics',
        id: 'lines-summary-metrics',
        items: [
          {
            id: 'm-line-count',
            label: 'Line count',
            rowsPath: 'lines',
            aggregate: 'count',
            format: 'number',
          },
          {
            id: 'm-total-qty',
            label: 'Total quantity',
            rowsPath: 'lines',
            aggregate: 'sum',
            fieldKey: 'quantity',
            format: 'number',
          },
          {
            id: 'm-order-subtotal',
            label: 'Order subtotal',
            rowsPath: 'lines',
            aggregate: 'sum',
            formula: { op: 'mul', leftKey: 'quantity', rightKey: 'unitPrice' },
            format: 'currency',
          },
        ],
      },
      {
        kind: 'section',
        id: 'sec-lines',
        title: 'Detail lines',
        step: 2,
        blocks: [
          {
            kind: 'table',
            id: 'lines-table',
            title: 'Line items',
            rowsPath: 'lines',
            allowAddRow: true,
            allowDeleteRow: true,
            searchable: false,
            sortable: false,
            exportable: false,
            newRowTemplate: { item: '', quantity: 1, unitPrice: 0, location: 'PRIMARY' },
            columns: [
              {
                key: 'item',
                label: 'Item number',
                editable: true,
                editType: 'text',
                required: true,
              },
              {
                key: 'quantity',
                label: 'Quantity',
                format: 'number',
                width: 'compact',
                summary: 'sum',
                editable: true,
                editType: 'number',
                required: true,
                min: 1,
              },
              {
                key: 'unitPrice',
                label: 'Unit price',
                format: 'currency',
                width: 'compact',
                editable: true,
                editType: 'number',
              },
              {
                key: 'extendedPrice',
                label: 'Extended price',
                format: 'currency',
                summary: 'sum',
                formula: { op: 'mul', leftKey: 'quantity', rightKey: 'unitPrice' },
              },
              { key: 'location', label: 'Location', editable: true, editType: 'text' },
            ],
          },
        ],
      },
    ],
  }
}

function multiLineReviewCard(): StackSpec['cards'][number] {
  return {
    id: 'review',
    title: 'Review & post',
    description: 'Confirm header values and detail row count before posting to JD Edwards.',
    guard: {
      allow: {
        op: 'and',
        clauses: [
          { op: 'nonEmpty', value: { $state: 'branch' } },
          { op: 'nonEmpty', value: { $state: 'orderNumber' } },
          { op: 'nonEmpty', value: { $state: 'lines' } },
        ],
      },
      message: 'Enter Branch / Plant, Order number, and at least one detail line first.',
    },
    blocks: [
      {
        kind: 'facts',
        id: 'review-facts',
        title: 'Submission summary',
        items: [
          { label: 'Branch / Plant', value: { $state: 'branch' } },
          { label: 'Order number', value: { $state: 'orderNumber' } },
          { label: 'Detail lines', value: { $count: 'lines' }, format: 'number' },
        ],
      },
      {
        kind: 'actions',
        id: 'review-actions',
        buttons: [
          {
            id: 'btn-post-grid',
            label: 'Post to EnterpriseOne',
            variant: 'primary',
            actions: [
              {
                type: 'callOrchestration',
                binding: 'postLines',
                inputs: {
                  BRANCH: { $state: 'branch' },
                  ORDERNUM: { $state: 'orderNumber' },
                  TRANDATE: { $state: 'receiptDate' },
                },
                repeatingRowsPath: 'lines',
                repeatingInputs: {
                  ITEM: { $item: 'item' },
                  QTY: { $item: 'quantity' },
                  LOCATION: { $item: 'location' },
                },
                targetStateKey: 'lastResult',
                confirm: true,
                onFailure: [{ type: 'setState', key: 'lastResult', value: null }],
              },
            ],
          },
        ],
      },
    ],
  }
}

function buildMultiLineEntryStack(existingIds: ReadonlySet<string>): StackSpec {
  return {
    version: 1,
    meta: {
      id: nextId('multi-line-entry', existingIds),
      title: 'Multi-Line Grid Entry',
      description:
        'Enter document header details and line items, then review and post to JD Edwards.',
      navigation: 'stepper',
    },
    orchestrations: {
      vaCustomer: {
        name: 'E1STACKS_ORCH_VA_F0101',
        label: 'Customer Visual Assist (F0101)',
        mode: 'query',
        inputFormat: 'inputs',
        declaredInputs: [{ name: 'Query', type: 'String' }],
        resultPath: 'rowset',
      },
      postLines: {
        name: 'ORCH_POST_GRID_LINES',
        label: 'Post detail lines',
        mode: 'mutation',
        inputFormat: 'repeating',
        detailName: 'GridData',
        confirmationEvidence: { minAffectedRows: 1, affectedRowsPath: 'linesPosted' },
        confirmTitle: 'Post lines to EnterpriseOne?',
        confirmMessage:
          'This submits all entered detail rows for order {{orderNumber}} in branch {{branch}}.',
        confirmActionLabel: 'Post lines',
      },
    },
    initialState: {
      branch: '00030',
      orderNumber: '',
      customerNumber: '',
      receiptDate: '',
      lines: [{ item: '210-STL-045', quantity: 10, unitPrice: 145.5, location: 'PRIMARY' }],
      lastResult: undefined,
    },
    initialCard: 'enter',
    cards: [multiLineEnterCard(), multiLineReviewCard()],
  }
}

function triageSplitBlock(): StackSpec['cards'][number]['blocks'][number] {
  return {
    kind: 'split',
    id: 'triage-split',
    ratio: 'wideLeft',
    left: [
      {
        kind: 'chart',
        id: 'triage-chart',
        title: 'Held value by hold code',
        chartType: 'horizontalBar',
        rowsPath: 'orders',
        labelKey: 'F4201_HOLD',
        valueKey: 'F4201_OTOT',
        aggregate: 'sum',
        format: 'currency',
      },
      {
        kind: 'table',
        id: 'triage-table',
        title: 'Exception queue',
        rowsPath: 'orders',
        selectStateKey: 'selectedOrder',
        rowActionLabel: 'Inspect',
        columns: [
          { key: 'F4201_DOCO', label: 'Order' },
          { key: 'F4201_MCU', label: 'Branch' },
          { key: 'F4201_HOLD', label: 'Hold', toneMap: { C1: 'danger', M1: 'warning' } },
          { key: 'F4201_OTOT', label: 'Amount', format: 'currency' },
        ],
        rowButtons: [
          {
            id: 'btn-e1-p4210',
            label: 'Open in P4210',
            variant: 'ghost',
            actions: [
              {
                type: 'openE1App',
                appId: 'P4210',
                formId: 'W4210E',
                version: 'ZJDE0001',
                params: { '1': { $item: 'F4201_DOCO' }, '2': { $item: 'F4201_DCTO' } },
              },
            ],
          },
        ],
      },
    ],
    right: [
      {
        kind: 'facts',
        id: 'triage-detail-facts',
        title: 'Selected order',
        items: [
          { label: 'Order', value: { $state: 'selectedOrder.F4201_DOCO' } },
          { label: 'Branch', value: { $state: 'selectedOrder.F4201_MCU' } },
          { label: 'Hold code', value: { $state: 'selectedOrder.F4201_HOLD' } },
          { label: 'Total', value: { $state: 'selectedOrder.F4201_OTOT' }, format: 'currency' },
        ],
      },
      {
        kind: 'attachments',
        id: 'triage-notes',
        title: 'Order notes & attachments',
        binding: 'loadNotes',
        inputs: { Order_Number: { $state: 'selectedOrder.F4201_DOCO' } },
      },
      {
        kind: 'section',
        id: 'triage-action-section',
        title: 'Release decision',
        blocks: [
          {
            kind: 'form',
            id: 'triage-action-form',
            columns: 1,
            fields: [
              {
                id: 'f-reason',
                kind: 'textarea',
                label: 'Release justification',
                stateKey: 'reason',
                placeholder: 'Explain why this hold can be released…',
                rows: 2,
              },
            ],
            validations: [
              {
                id: 'val-sel',
                when: { op: 'empty', value: { $state: 'selectedOrder.F4201_DOCO' } },
                message: 'Select an order from the queue first.',
              },
              {
                id: 'val-reason',
                fieldKey: 'reason',
                when: { op: 'empty', value: { $state: 'reason' } },
                message: 'Enter a justification before releasing the hold.',
              },
            ],
            actions: [
              {
                id: 'btn-release',
                label: 'Release hold',
                variant: 'primary',
                actions: [
                  {
                    type: 'callOrchestration',
                    binding: 'releaseHold',
                    inputs: {
                      Order_Number: { $state: 'selectedOrder.F4201_DOCO' },
                      Order_Type: { $state: 'selectedOrder.F4201_DCTO' },
                      Release_Reason: { $state: 'reason' },
                    },
                    confirm: true,
                    onSuccess: [
                      {
                        type: 'callOrchestration',
                        binding: 'loadQueue',
                        inputs: {},
                        targetStateKey: 'orders',
                      },
                    ],
                    onFailure: [
                      {
                        type: 'callOrchestration',
                        binding: 'loadQueue',
                        inputs: {},
                        targetStateKey: 'orders',
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  }
}

function buildTriageWorkbenchStack(existingIds: ReadonlySet<string>): StackSpec {
  return {
    version: 1,
    meta: {
      id: nextId('triage-dashboard', existingIds),
      title: 'Operations Triage Workbench',
      description:
        'Review open exceptions side by side, read order notes, and jump straight to JD Edwards P4210.',
    },
    orchestrations: {
      loadQueue: {
        name: 'DEMO_ORCH_HELD_ORDERS_GET',
        label: 'Load held orders',
        mode: 'query',
        inputFormat: 'inputs',
        resultPath: 'ServiceRequest1.fs_DATABROWSE_F4201.data.gridData.rowset',
      },
      loadNotes: {
        name: 'ORCH_GET_ORDER_NOTES',
        label: 'Load order notes',
        mode: 'query',
        inputFormat: 'inputs',
      },
      releaseHold: {
        name: 'DEMO_ORCH_RELEASE_HOLD',
        label: 'Release hold',
        mode: 'mutation',
        inputFormat: 'inputs',
        confirmationEvidence: { expectFields: { holdReleased: true } },
        confirmTitle: 'Release sales order hold?',
        confirmMessage: 'Release hold on order {{selectedOrder.F4201_DOCO}} in EnterpriseOne?',
        confirmActionLabel: 'Release hold',
      },
    },
    initialState: {
      orders: [],
      selectedOrder: undefined,
      decision: 'RELEASE',
      reason: '',
    },
    initialCard: 'workbench',
    cards: [
      {
        id: 'workbench',
        title: 'Triage Workbench',
        description:
          'Inspect exceptions on the left, review notes and act in the sticky right pane.',
        onEnter: [
          { type: 'callOrchestration', binding: 'loadQueue', inputs: {}, targetStateKey: 'orders' },
        ],
        blocks: [
          {
            kind: 'metrics',
            id: 'triage-kpis',
            items: [
              {
                id: 'kpi-cnt',
                label: 'Open exceptions',
                rowsPath: 'orders',
                aggregate: 'count',
                format: 'number',
              },
              {
                id: 'kpi-val',
                label: 'Held value',
                rowsPath: 'orders',
                aggregate: 'sum',
                fieldKey: 'F4201_OTOT',
                format: 'currency',
              },
            ],
          },
          triageSplitBlock(),
        ],
      },
    ],
  }
}

function uxOneAlertAnalyzeBlocks(): StackSpec['cards'][number]['blocks'] {
  return [
    {
      kind: 'metrics',
      id: 'ux1-watchlist',
      title: 'Alert — Watchlist Thresholds',
      items: [
        {
          id: 'w-held-count',
          label: 'Orders on Hold',
          rowsPath: 'orders',
          aggregate: 'count',
          format: 'number',
          warningThreshold: 2,
          criticalThreshold: 5,
        },
        {
          id: 'w-held-value',
          label: 'Held Order Value',
          rowsPath: 'orders',
          aggregate: 'sum',
          fieldKey: 'F4201_OTOT',
          format: 'currency',
          warningThreshold: 25000,
          criticalThreshold: 50000,
        },
        {
          id: 'w-credit-filter',
          label: 'Credit Holds (C1)',
          rowsPath: 'orders',
          aggregate: 'count',
          format: 'number',
          where: { op: 'eq', left: { $item: 'F4201_HOLD' }, right: 'C1' },
          warningThreshold: 1,
          criticalThreshold: 3,
          filterStateKey: 'activeHoldFilter',
          filterValue: 'C1',
        },
      ],
    },
    {
      kind: 'split',
      id: 'ux1-analyze-split',
      ratio: 'wideLeft',
      left: [
        {
          kind: 'table',
          id: 'ux1-orders-table',
          title: 'Analyze — Open Exceptions',
          rowsPath: 'orders',
          filterField: 'F4201_HOLD',
          filterStateKey: 'activeHoldFilter',
          filterLabel: 'Hold code',
          rowRules: [
            {
              id: 'rule-credit-hold',
              when: { op: 'eq', left: { $item: 'F4201_HOLD' }, right: 'C1' },
              tone: 'danger',
              label: 'Credit hold (C1) — review customer credit before releasing',
            },
          ],
          columns: [
            { key: 'F4201_DOCO', label: 'Order', width: 'compact' },
            { key: 'F4201_DCTO', label: 'Type', width: 'compact' },
            { key: 'F4201_AN8', label: 'Customer', width: 'compact' },
            { key: 'F4201_MCU', label: 'Branch', width: 'compact' },
            {
              key: 'F4201_HOLD',
              label: 'Hold',
              width: 'compact',
              toneMap: { C1: 'danger', M1: 'warning' },
            },
            { key: 'F4201_OTOT', label: 'Order Total', format: 'currency', summary: 'sum' },
          ],
          selectStateKey: 'selectedOrder',
          rowActionLabel: 'Open P4210',
          rowActions: [
            {
              type: 'openE1App',
              appId: 'P4210',
              formId: 'W4210E',
              params: { Order: { $item: 'F4201_DOCO' }, Type: { $item: 'F4201_DCTO' } },
            },
          ],
        },
      ],
      right: [
        {
          kind: 'chart',
          id: 'ux1-hold-chart',
          title: 'Held Value by Hold Code (click to filter)',
          chartType: 'donut',
          rowsPath: 'orders',
          labelKey: 'F4201_HOLD',
          valueKey: 'F4201_OTOT',
          aggregate: 'sum',
          format: 'currency',
          filterStateKey: 'activeHoldFilter',
        },
      ],
    },
    {
      kind: 'section',
      id: 'ux1-springboard-sec',
      title: 'Act — EnterpriseOne Springboard',
      description: 'Launch directly into JD Edwards applications to resolve exceptions.',
      blocks: [
        {
          kind: 'actions',
          id: 'ux1-springboard',
          layout: 'tiles',
          buttons: [
            {
              id: 'tile-p4210',
              label: 'Sales Order Entry',
              description: 'Review and release sales order holds in P4210.',
              badge: 'P4210',
              actions: [{ type: 'openE1App', appId: 'P4210', formId: 'W4210E' }],
            },
            {
              id: 'tile-p41202',
              label: 'Item Availability',
              description: 'Check warehouse stock and commitments by Branch/Plant.',
              badge: 'P41202',
              actions: [{ type: 'openE1App', appId: 'P41202', formId: 'W41202A' }],
            },
            {
              id: 'tile-p03b2002',
              label: 'Customer Ledger Inquiry',
              description: 'Inspect open A/R balances and credit status.',
              badge: 'P03B2002',
              actions: [{ type: 'openE1App', appId: 'P03B2002', formId: 'W03B2002A' }],
            },
          ],
        },
      ],
    },
  ]
}

function buildUxOneWorkspaceStack(existingIds: ReadonlySet<string>): StackSpec {
  return {
    version: 1,
    meta: {
      id: nextId('ux-one-workspace', existingIds),
      title: 'UX One Alert-Analyze-Act Workspace',
      subtitle: 'Watchlist alerts, cross-filtering chart, and JDE App Springboard',
      description:
        'Monitor threshold Watchlists, click chart bars to cross-filter exceptions, and launch P4210/P41202/P03B2002.',
      printable: true,
    },
    orchestrations: {
      loadOrders: {
        name: 'DEMO_ORCH_HELD_ORDERS_GET',
        label: 'Load held sales orders',
        mode: 'query',
        inputFormat: 'inputs',
        resultPath: 'ServiceRequest1.fs_DATABROWSE_F4201.data.gridData.rowset',
      },
    },
    initialState: {
      branchPlant: '00030',
      activeHoldFilter: '',
      orders: [],
      selectedOrder: undefined,
    },
    initialCard: 'workspace',
    cards: [
      {
        id: 'workspace',
        title: 'UX One Workspace',
        refreshSeconds: 60,
        onEnter: [
          {
            type: 'callOrchestration',
            binding: 'loadOrders',
            inputs: { Branch_Plant: { $state: 'branchPlant' } },
            targetStateKey: 'orders',
          },
        ],
        blocks: uxOneAlertAnalyzeBlocks(),
      },
    ],
  }
}

export const STACK_TEMPLATES: readonly StackTemplateOption[] = [
  {
    id: 'blank',
    title: 'Blank app',
    category: 'Starter',
    icon: 'plus',
    description: 'Start with a clean page and add your own forms, tables, and JD Edwards actions.',
    build: buildBlankStack,
  },
  {
    id: 'lookup-detail',
    title: 'Lookup & Detail',
    category: 'Inquiry',
    icon: 'search',
    description: 'Summary totals, search filters, a sortable table, and a record detail view.',
    build: buildLookupDetailStack,
  },
  {
    id: 'guided-update',
    title: 'Guided Update Form',
    category: 'Data entry',
    icon: 'pencil',
    description:
      'Collect required inputs with inline checks and a confirmation step before saving.',
    build: buildGuidedUpdateStack,
  },
  {
    id: 'bulk-approval',
    title: 'Approval Queue',
    category: 'Batch work',
    icon: 'checkCircle',
    description: 'Check multiple rows and approve them together with live batch progress.',
    build: buildBulkApprovalStack,
  },
  {
    id: 'spreadsheet-upload',
    title: 'Spreadsheet Upload',
    category: 'Import',
    icon: 'upload',
    description:
      'Upload a CSV or Excel file, preview every row, and submit selected rows in a batch.',
    build: buildSpreadsheetUploadStack,
  },
  {
    id: 'multi-line-entry',
    title: 'Header + Lines Order Entry (P4210)',
    category: 'Multi-line',
    icon: 'rows',
    description:
      'Enter order header with Customer Visual Assist, edit repeating line items with live subtotals, and submit together with operator confirmation.',
    build: buildMultiLineEntryStack,
  },
  {
    id: 'triage-dashboard',
    title: 'Operations Triage Workbench',
    category: 'Exception queue',
    icon: 'panelRight',
    description:
      'Side-by-side exception queue, summary chart, order notes, and one-click links to JD Edwards.',
    build: buildTriageWorkbenchStack,
  },
  {
    id: 'ux-one-workspace',
    title: 'UX One Alert-Analyze-Act',
    category: 'UX One',
    icon: 'activity',
    description:
      'Watchlist KPI thresholds, interactive cross-filtering chart, exception totals, and a JDE App Springboard.',
    build: buildUxOneWorkspaceStack,
  },
  {
    id: 'handheld-inventory-transfer',
    title: 'Warehouse Inventory Transfer (Handheld + E1)',
    category: 'Handheld',
    icon: 'search',
    description:
      'Multi-target Zebra/Honeywell + E1 workflow with barcode prefix routing (LOC-/LOT-/Item), quantity stepper, handheld cards, and confirmed JDE transfer.',
    build: buildHandheldTransferStack,
  },
  {
    id: 'handheld-po-receiving',
    title: 'PO Receiving (Handheld + E1)',
    category: 'Handheld',
    icon: 'upload',
    description:
      'Scan PO, location, or lot barcodes, pick open F4311 lines, adjust received quantity, and post confirmed receipts.',
    build: buildHandheldPoReceivingStack,
  },
  {
    id: 'handheld-cycle-count',
    title: 'Cycle Count Entry (Handheld + E1)',
    category: 'Handheld',
    icon: 'check',
    description:
      'Scan count sheet, bin location, or item and submit verified physical counts (0 is valid) for F4141 / P41240.',
    build: buildHandheldCycleCountStack,
  },
  {
    id: 'handheld-item-inquiry',
    title: 'Item & Location Inquiry (Handheld + E1)',
    category: 'Handheld',
    icon: 'search',
    description:
      'Instant floor lookup of F41021 on-hand and committed stock by scanning any item or bin location.',
    build: buildHandheldItemInquiryStack,
  },
  {
    id: 'ignition-wo-completion',
    title: 'Work Order Completion + Scale Weight (Ignition HMI)',
    category: 'Ignition HMI',
    icon: 'check',
    description:
      'Plant-floor Ignition Perspective screen with live OPC-UA net scale weight, quality gate blocking, P31114 completion, and confirmed PLC ack handshake.',
    build: buildIgnitionWoCompletionStack,
  },
  {
    id: 'ignition-scrap-reporting',
    title: 'Production Scrap & Reason Reporting (Ignition HMI)',
    category: 'Ignition HMI',
    icon: 'alert',
    description:
      'Gloved-hand HMI scrap entry with live JDE F0005 UDC 42/RC reason codes, zero-allowed quantity stepper, and PLC line context.',
    build: buildIgnitionScrapReportingStack,
  },
  {
    id: 'ignition-material-issue',
    title: 'Line Material Issue & Lot Consumption (Ignition HMI)',
    category: 'Ignition HMI',
    icon: 'upload',
    description:
      'Line-side P31113 material issue combining barcode routing, F41021 lot availability grid, PLC ack handshake, and F00165 attachments.',
    build: buildIgnitionMaterialIssueStack,
  },
  {
    id: 'ba-customer-onboarding',
    title: 'Customer Onboarding Wizard (P01012 + P03013)',
    category: 'JDE workbenches',
    icon: 'checkCircle',
    description:
      'Duplicate Tax ID validation against F0101, UDC-validated credit setup, confirmed customer creation, and Credit Team email handoff.',
    build: buildCustomerOnboardingStack,
  },
  {
    id: 'ba-cam-equipment-inspection',
    title: 'Equipment Inspection & Maintenance WO (CAM)',
    category: 'JDE workbenches',
    icon: 'search',
    description:
      'Field asset barcode scan, meter hours, GPS geofence, signature capture, equipment notes, and offline-capable P13714 work order creation.',
    build: buildCamEquipmentInspectionStack,
  },
  {
    id: 'ba-ap-voucher-exceptions',
    title: 'AP 3-Way Match Exception & Voucher Approval',
    category: 'JDE workbenches',
    icon: 'check',
    description:
      'Cross-filtered F0411 invoice exception workbench with tolerance chart, voucher notes drawer, and Buyer email escalation.',
    build: buildApVoucherExceptionsStack,
  },
  {
    id: 'ba-cycle-count-approval',
    title: 'Cycle Count Launch & Variance Approval',
    category: 'JDE workbenches',
    icon: 'check',
    description:
      'One-click P41240 count launch, F4141 variance queue, and electronic P4114 adjustment approval or recount.',
    build: buildCycleCountApprovalStack,
  },
  {
    id: 'ba-rfid-ship-confirm',
    title: 'RFID Ship Confirm & Carton Label (P4205)',
    category: 'JDE workbenches',
    icon: 'upload',
    description:
      'Multi-EPC UHF RFID carton sweep, carrier route update, P4205 ship confirmation, and ZPL pallet label printing.',
    build: buildRfidShipConfirmStack,
  },
  {
    id: 'ba-lot-qa-disposition',
    title: 'Lot Expiration & QA Hold Workbench (P4108)',
    category: 'JDE workbenches',
    icon: 'checkCircle',
    description:
      'Review expiring lots and supplier certificates, then place lots on hold or request approval to release them.',
    build: buildLotQaDispositionStack,
  },
  {
    id: 'ba-checkweigher-spc-monitor',
    title: 'Checkweigher & RFID Portal SPC Monitor (P3711)',
    category: 'JDE workbenches',
    icon: 'activity',
    description:
      'Continuous checkweigher SPC window with OPC-UA scale quality gate and confirmed P3711 exception logging with PLC acknowledgment.',
    build: buildCheckweigherSpcMonitorStack,
  },
  {
    id: 'ba-supply-chain-cafeone-triage',
    title: 'WO-to-SO CafeOne Sync & Staging Review',
    category: 'JDE workbenches',
    icon: 'panelRight',
    description:
      'Live CafeOne P48013 parent-row listener with reactive impacted F4211 sales orders and tiered CSR hold/sync decisions.',
    build: buildSupplyChainCafeOneStack,
  },
  ...CORE_JDE_WORKFLOW_TEMPLATES.map((tpl): StackTemplateOption => ({
    id: tpl.meta.id,
    title: tpl.meta.title,
    category: 'Core JDE workflows',
    icon: 'checkCircle',
    description: tpl.meta.subtitle ?? tpl.meta.description ?? tpl.meta.title,
    build: (existingIds) => ({
      ...tpl,
      meta: { ...tpl.meta, id: nextId(tpl.meta.id, existingIds) },
    }),
  })),
]

function buildHandheldTransferFormBlock(): StackSpec['cards'][number]['blocks'][number] {
  return {
    kind: 'form',
    id: 'scan-form',
    columns: 2,
    fields: [
      {
        id: 'f-scan',
        kind: 'scan',
        label: 'Scan Barcode',
        stateKey: 'scanInput',
        placeholder: 'Scan LOC-*, LOT-*, or Item',
        hint: 'Prefix LOC- routes to To Location; LOT- routes to Lot; anything else routes to Item.',
        colSpan: 2,
        clearOnScan: true,
        scanRules: [
          {
            id: 'r-loc',
            label: 'Location',
            tone: 'info',
            prefix: 'LOC-',
            stripPrefix: true,
            targetStateKey: 'toLocation',
          },
          {
            id: 'r-lot',
            label: 'Lot',
            tone: 'warning',
            prefix: 'LOT-',
            stripPrefix: true,
            targetStateKey: 'lotNumber',
          },
          {
            id: 'r-item',
            label: 'Item',
            tone: 'success',
            pattern: '^.+$',
            targetStateKey: 'itemNumber',
          },
        ],
        onScan: [
          {
            type: 'callOrchestration',
            binding: 'lookupStock',
            inputs: {
              BranchPlant: { $state: 'branchPlant' },
              ItemNumber: { $state: 'itemNumber' },
            },
            targetStateKey: 'stockRows',
          },
        ],
      },
      {
        id: 'f-item',
        kind: 'text',
        label: 'Item Number',
        stateKey: 'itemNumber',
        required: true,
      },
      {
        id: 'f-qty',
        kind: 'quantity',
        label: 'Transfer Quantity',
        stateKey: 'quantity',
        unit: 'EA',
        min: 0,
        step: 1,
        required: true,
      },
      {
        id: 'f-from',
        kind: 'text',
        label: 'From Location',
        stateKey: 'fromLocation',
        required: true,
      },
      {
        id: 'f-to',
        kind: 'text',
        label: 'To Location',
        stateKey: 'toLocation',
        required: true,
      },
    ],
    actions: [
      {
        id: 'btn-post-transfer',
        label: 'Post Transfer',
        variant: 'primary',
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
            onFailure: [
              {
                type: 'callOrchestration',
                binding: 'lookupStock',
                inputs: {
                  BranchPlant: { $state: 'branchPlant' },
                  ItemNumber: { $state: 'itemNumber' },
                },
                targetStateKey: 'stockRows',
              },
            ],
          },
        ],
      },
    ],
  }
}

function buildHandheldTransferStack(existingIds: ReadonlySet<string>): StackSpec {
  return {
    version: 1,
    meta: {
      id: nextId('handheld-inventory-transfer', existingIds),
      title: 'Warehouse Inventory Transfer',
      subtitle: 'Scan item, lot, or location and post a confirmed JDE transfer',
      description:
        'Targets both EnterpriseOne Classic Pages and Android Zebra/Honeywell rugged handhelds using Tier-1 declarative barcode routing.',
      targets: ['e1', 'android'],
    },
    orchestrations: {
      lookupStock: {
        name: 'ORCH_GET_ITEM_AVAILABILITY',
        label: 'Check On-Hand Stock',
        mode: 'query',
        inputFormat: 'inputs',
        resultPath: 'ServiceRequest1.fs_DATABROWSE_F41021.data.gridData.rowset',
      },
      postTransfer: {
        name: 'ORCH_INVENTORY_TRANSFER',
        label: 'Post Inventory Transfer',
        mode: 'mutation',
        inputFormat: 'inputs',
        confirmationEvidence: { requiredKeys: ['transferDocumentNumber'] },
        confirmTitle: 'Confirm inventory transfer?',
        confirmMessage: 'Post this quantity transfer to JD Edwards EnterpriseOne?',
        confirmActionLabel: 'Post Transfer',
      },
    },
    initialState: {
      branchPlant: '30',
      scanInput: '',
      itemNumber: '',
      fromLocation: '',
      toLocation: '',
      lotNumber: '',
      quantity: '1',
      stockRows: [],
    },
    initialCard: 'transfer',
    cards: [
      {
        id: 'transfer',
        title: 'Scan & Transfer',
        blocks: [
          buildHandheldTransferFormBlock(),
          {
            kind: 'table',
            id: 'stock-table',
            title: 'On-Hand Stock Locations',
            rowsPath: 'stockRows',
            mobileCardTemplate: {
              titleKey: 'F41021_LOCN',
              subtitleKey: 'F41021_LOTN',
              metricKey: 'F41021_PQOH',
            },
            columns: [
              { key: 'F41021_LOCN', label: 'Location' },
              { key: 'F41021_LOTN', label: 'Lot / Serial' },
              { key: 'F41021_PQOH', label: 'On Hand', format: 'number' },
            ],
            rowActionLabel: 'Use From Loc',
            rowActions: [
              { type: 'setState', key: 'fromLocation', value: { $item: 'F41021_LOCN' } },
              { type: 'setState', key: 'lotNumber', value: { $item: 'F41021_LOTN' } },
            ],
          },
        ],
      },
    ],
  }
}
