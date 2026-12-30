import { createUniqueId, type StackSpec } from '@tamesystems/rondo-stacks'

function nextId(base: string, existingIds: ReadonlySet<string>): string {
  return createUniqueId('', base, existingIds)
}

function buildWoCompletionFormBlock(): StackSpec['cards'][number]['blocks'][number] {
  return {
    kind: 'form',
    id: 'wo-form',
    columns: 2,
    fields: [
      {
        id: 'f-bp',
        kind: 'text',
        label: 'Branch / Plant',
        stateKey: 'branchPlant',
        required: true,
      },
      {
        id: 'f-wo',
        kind: 'text',
        label: 'Work Order Number',
        stateKey: 'workOrder',
        required: true,
      },
      {
        id: 'f-loc',
        kind: 'text',
        label: 'Putaway Location',
        stateKey: 'location',
        required: true,
      },
      {
        id: 'f-lot',
        kind: 'text',
        label: 'Produced Lot / Coil ID',
        stateKey: 'lotNumber',
        placeholder: 'Optional lot/serial',
      },
    ],
    actions: [
      {
        id: 'btn-sync-wo',
        label: 'Load Active PLC WO',
        variant: 'secondary',
        actions: [
          { type: 'setState', key: 'workOrder', value: { $tag: 'activeWorkOrder' } },
          {
            type: 'callOrchestration',
            binding: 'lookupWo',
            inputs: {
              BranchPlant: { $state: 'branchPlant' },
              WorkOrder: { $state: 'workOrder' },
            },
            targetStateKey: 'woDetail',
          },
        ],
      },
      {
        id: 'btn-post-complete',
        label: 'Post Completion to JDE',
        variant: 'primary',
        disabled: { op: 'not', clause: { op: 'tagGood', tag: 'scaleWeight' } },
        actions: [
          {
            type: 'callOrchestration',
            binding: 'completeWo',
            inputs: {
              BranchPlant: { $state: 'branchPlant' },
              WorkOrder: { $state: 'workOrder' },
              QuantityCompleted: { $tag: 'scaleWeight' },
              Location: { $state: 'location' },
              LotNumber: { $state: 'lotNumber' },
            },
            confirm: true,
            onSuccess: [{ type: 'writeTag', tag: 'completeAck', value: true }],
            onFailure: [
              {
                type: 'callOrchestration',
                binding: 'lookupWo',
                inputs: {
                  BranchPlant: { $state: 'branchPlant' },
                  WorkOrder: { $state: 'workOrder' },
                },
                targetStateKey: 'woDetail',
              },
            ],
          },
        ],
      },
    ],
  }
}

/**
 * MES Template 1: Work Order Completion + Live Scale Weight (`P31114`).
 * Demonstrates read-only OPC-UA scale weight (`$tag`), OPC-UA quality gate (`tagGood`),
 * and confirmed `onSuccess` PLC completion handshake (`writeTag`).
 */
export function buildIgnitionWoCompletionStack(existingIds: ReadonlySet<string>): StackSpec {
  return {
    version: 1,
    meta: {
      id: nextId('ignition-wo-completion', existingIds),
      title: 'Work Order Completion + Scale Weight',
      subtitle: 'Live PLC scale weight + confirmed JDE P31114 completion & PLC handshake',
      description:
        'Plant-floor Ignition Perspective HMI screen reading live OPC-UA scale weight, blocking completion on Bad tag quality, and pulsing the PLC ack tag only after JDE confirms.',
      targets: ['ignition'],
    },
    tags: {
      scaleWeight: {
        label: 'Line Scale Net Weight',
        defaultPath: '[default]Line1/Scale/NetWeight',
        mode: 'read',
        dataType: 'number',
        requireGoodQuality: true,
      },
      activeWorkOrder: {
        label: 'Active Line Work Order',
        defaultPath: '[default]Line1/MES/ActiveWO',
        mode: 'read',
        dataType: 'string',
        requireGoodQuality: false,
      },
      completeAck: {
        label: 'PLC Completion Ack',
        defaultPath: '[default]Line1/MES/CompleteAck',
        mode: 'write',
        dataType: 'boolean',
      },
    },
    orchestrations: {
      lookupWo: {
        name: 'ORCH_P48013_WO_Detail',
        label: 'Load Work Order',
        mode: 'query',
        inputFormat: 'inputs',
        resultPath: 'woDetail',
      },
      completeWo: {
        name: 'ORCH_P31114_WO_Complete',
        label: 'Post Work Order Completion',
        mode: 'mutation',
        inputFormat: 'inputs',
        confirmationEvidence: { requiredKeys: ['completionDocumentNumber'] },
        confirmTitle: 'Confirm Work Order Completion?',
        confirmMessage:
          'Complete Work Order {{state.workOrder}} for {{tag.scaleWeight}} {{state.uom}} in JD Edwards and signal the PLC?',
        confirmActionLabel: 'Post Completion',
      },
    },
    initialState: {
      branchPlant: '30',
      workOrder: '400125',
      location: 'FG-STAGE',
      lotNumber: '',
      uom: 'LB',
      woDetail: {},
    },
    initialCard: 'complete',
    cards: [
      {
        id: 'complete',
        title: 'Work Order Completion',
        blocks: [
          {
            kind: 'facts',
            id: 'plc-signals',
            title: 'Live PLC / Scale Signals',
            items: [
              { label: 'Active Line WO Tag', value: { $tag: 'activeWorkOrder' } },
              { label: 'Live Net Scale Weight', value: { $tag: 'scaleWeight' } },
              { label: 'Scale OPC-UA Quality', value: { $tagQuality: 'scaleWeight' } },
            ],
          },
          buildWoCompletionFormBlock(),
        ],
      },
    ],
  }
}

/**
 * MES Template 2: Production Scrap & Reason Reporting.
 * Uses live JDE `F0005` UDC reason codes (`42/RC`), allows quantity `0`, and reads PLC shift/line context.
 */
export function buildIgnitionScrapReportingStack(existingIds: ReadonlySet<string>): StackSpec {
  return {
    version: 1,
    meta: {
      id: nextId('ignition-scrap-reporting', existingIds),
      title: 'Production Scrap & Reason Reporting',
      subtitle: 'Report floor scrap with live JDE F0005 UDC reason codes and line context',
      description:
        'Gloved-hand Ignition HMI scrap entry where 0 is a valid count, reason codes come live from JDE UDC 42/RC, and line status is read from PLC tags.',
      targets: ['ignition'],
    },
    tags: {
      lineStatus: {
        label: 'Line Status',
        defaultPath: '[default]Line1/Status',
        mode: 'read',
        dataType: 'string',
        requireGoodQuality: false,
      },
      scrapCounter: {
        label: 'PLC Reject Counter',
        defaultPath: '[default]Line1/MES/RejectCount',
        mode: 'read',
        dataType: 'number',
        requireGoodQuality: false,
      },
    },
    orchestrations: {
      reportScrap: {
        name: 'ORCH_P31114_Report_Scrap',
        label: 'Post Scrap Entry',
        mode: 'mutation',
        inputFormat: 'inputs',
        confirmationEvidence: { requiredKeys: ['scrapDocumentNumber'] },
        confirmTitle: 'Submit production scrap?',
        confirmMessage:
          'Post scrap quantity {{state.scrapQty}} (reason {{state.reasonCode}}) for Work Order {{state.workOrder}}?',
        confirmActionLabel: 'Submit Scrap',
      },
    },
    initialState: {
      workOrder: '400125',
      shift: '1',
      reasonCode: '',
      scrapQty: '0',
      comment: '',
      lastScrapStatus: '',
    },
    initialCard: 'scrap',
    cards: [
      {
        id: 'scrap',
        title: 'Report Scrap',
        blocks: [
          {
            kind: 'facts',
            id: 'line-context',
            title: 'Line Context',
            items: [
              { label: 'PLC Line Status', value: { $tag: 'lineStatus' } },
              { label: 'PLC Reject Counter', value: { $tag: 'scrapCounter' } },
            ],
          },
          {
            kind: 'form',
            id: 'scrap-form',
            columns: 2,
            fields: [
              {
                id: 'f-wo',
                kind: 'text',
                label: 'Work Order Number',
                stateKey: 'workOrder',
                required: true,
              },
              {
                id: 'f-shift',
                kind: 'select',
                label: 'Shift',
                stateKey: 'shift',
                options: [
                  { value: '1', label: 'Shift 1 (Day)' },
                  { value: '2', label: 'Shift 2 (Swing)' },
                  { value: '3', label: 'Shift 3 (Night)' },
                ],
              },
              {
                id: 'f-reason',
                kind: 'select',
                label: 'Scrap Reason Code (UDC 42/RC)',
                stateKey: 'reasonCode',
                required: true,
                udc: { sy: '42', rt: 'RC' },
                options: [
                  { value: 'DMG', label: 'DMG — Surface Damage' },
                  { value: 'DIM', label: 'DIM — Out of Tolerance' },
                  { value: 'SET', label: 'SET — Line Setup Scrap' },
                ],
              },
              {
                id: 'f-qty',
                kind: 'quantity',
                label: 'Scrap Quantity (0 allowed)',
                stateKey: 'scrapQty',
                min: 0,
                step: 1,
                required: true,
              },
              {
                id: 'f-note',
                kind: 'text',
                label: 'Operator Note',
                stateKey: 'comment',
                colSpan: 2,
                placeholder: 'Optional defect detail or coil seam note',
              },
            ],
            actions: [
              {
                id: 'btn-submit-scrap',
                label: 'Submit Scrap Report',
                variant: 'primary',
                actions: [
                  {
                    type: 'callOrchestration',
                    binding: 'reportScrap',
                    inputs: {
                      WorkOrder: { $state: 'workOrder' },
                      Shift: { $state: 'shift' },
                      ReasonCode: { $state: 'reasonCode' },
                      ScrapQuantity: { $state: 'scrapQty' },
                      Comment: { $state: 'comment' },
                    },
                    confirm: true,
                    onFailure: [{ type: 'setState', key: 'lastScrapStatus', value: 'failed' }],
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

function buildMaterialIssueFormBlock(): StackSpec['cards'][number]['blocks'][number] {
  return {
    kind: 'form',
    id: 'issue-form',
    columns: 2,
    fields: [
      {
        id: 'f-scan',
        kind: 'scan',
        label: 'Scan Material / Lot Barcode',
        stateKey: 'scanInput',
        colSpan: 2,
        clearOnScan: true,
        placeholder: 'Scan LOT-* or Item barcode',
        scanRules: [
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
            binding: 'lookupLots',
            inputs: {
              BranchPlant: { $state: 'branchPlant' },
              ItemNumber: { $state: 'itemNumber' },
            },
            targetStateKey: 'rows',
          },
        ],
      },
      {
        id: 'f-wo',
        kind: 'text',
        label: 'Work Order Number',
        stateKey: 'workOrder',
        required: true,
      },
      {
        id: 'f-item',
        kind: 'text',
        label: 'Component Item Number',
        stateKey: 'itemNumber',
        required: true,
      },
      {
        id: 'f-lot',
        kind: 'text',
        label: 'Consumed Lot / Serial',
        stateKey: 'lotNumber',
        required: true,
      },
      {
        id: 'f-qty',
        kind: 'quantity',
        label: 'Issue Quantity',
        stateKey: 'issueQty',
        min: 0,
        step: 1,
        required: true,
      },
    ],
    actions: [
      {
        id: 'btn-check-lots',
        label: 'Check Available Lots',
        variant: 'secondary',
        actions: [
          {
            type: 'callOrchestration',
            binding: 'lookupLots',
            inputs: {
              BranchPlant: { $state: 'branchPlant' },
              ItemNumber: { $state: 'itemNumber' },
            },
            targetStateKey: 'rows',
          },
        ],
      },
      {
        id: 'btn-issue',
        label: 'Issue Material to WO',
        variant: 'primary',
        actions: [
          {
            type: 'callOrchestration',
            binding: 'issueMaterial',
            inputs: {
              BranchPlant: { $state: 'branchPlant' },
              WorkOrder: { $state: 'workOrder' },
              ItemNumber: { $state: 'itemNumber' },
              LotNumber: { $state: 'lotNumber' },
              Location: { $state: 'fromLocation' },
              Quantity: { $state: 'issueQty' },
            },
            confirm: true,
            onSuccess: [{ type: 'writeTag', tag: 'materialIssuedAck', value: true }],
            onFailure: [
              {
                type: 'callOrchestration',
                binding: 'lookupLots',
                inputs: {
                  BranchPlant: { $state: 'branchPlant' },
                  ItemNumber: { $state: 'itemNumber' },
                },
                targetStateKey: 'rows',
              },
            ],
          },
        ],
      },
    ],
  }
}

/**
 * MES Template 3: Line Material Issue & Lot Consumption (`P31113`).
 * Combines barcode scan, F41021 lot availability grid, confirmed material issue + PLC ack,
 * and native `F00165` quality/photo attachments.
 */
export function buildIgnitionMaterialIssueStack(existingIds: ReadonlySet<string>): StackSpec {
  return {
    version: 1,
    meta: {
      id: nextId('ignition-material-issue', existingIds),
      title: 'Line Material Issue & Lot Consumption',
      subtitle:
        'Scan raw material lot, verify F41021 availability, issue to P31113, and attach notes',
      description:
        'Plant-floor Ignition Perspective workstation for line-side material consumption with barcode routing, F41021 lot picking, PLC issue handshake, and F00165 attachments.',
      targets: ['ignition'],
    },
    tags: {
      activeWorkOrder: {
        label: 'Active Line Work Order',
        defaultPath: '[default]Line1/MES/ActiveWO',
        mode: 'read',
        dataType: 'string',
        requireGoodQuality: false,
      },
      materialIssuedAck: {
        label: 'PLC Material Issue Ack',
        defaultPath: '[default]Line1/MES/MaterialIssuedAck',
        mode: 'write',
        dataType: 'boolean',
      },
    },
    orchestrations: {
      lookupLots: {
        name: 'ORCH_F41021_Lot_Availability',
        label: 'Check Lot Availability',
        mode: 'query',
        inputFormat: 'inputs',
        resultPath: 'rows',
      },
      issueMaterial: {
        name: 'ORCH_P31113_Material_Issue',
        label: 'Post Material Issue',
        mode: 'mutation',
        inputFormat: 'inputs',
        confirmationEvidence: { requiredKeys: ['issueDocumentNumber'] },
        confirmTitle: 'Issue material to work order?',
        confirmMessage:
          'Issue {{state.issueQty}} of {{state.itemNumber}} (Lot {{state.lotNumber}}) to Work Order {{state.workOrder}}?',
        confirmActionLabel: 'Issue Material',
      },
      loadNotes: {
        name: 'ORCH_F00165_List_Notes',
        label: 'Load Work Order Notes',
        mode: 'query',
        inputFormat: 'inputs',
        resultPath: 'notes',
      },
    },
    initialState: {
      branchPlant: '30',
      workOrder: '400125',
      scanInput: '',
      itemNumber: '',
      lotNumber: '',
      fromLocation: '',
      issueQty: '1',
      rows: [],
      notes: [],
    },
    initialCard: 'issue',
    cards: [
      {
        id: 'issue',
        title: 'Material Issue',
        blocks: [
          buildMaterialIssueFormBlock(),
          {
            kind: 'table',
            id: 'lot-table',
            title: 'Available Lots (F41021)',
            rowsPath: 'rows',
            columns: [
              { key: 'F41021_LOCN', label: 'Location' },
              { key: 'F41021_LOTN', label: 'Lot / Serial' },
              { key: 'F41021_PQOH', label: 'On Hand', format: 'number' },
            ],
            rowActionLabel: 'Select Lot',
            rowActions: [
              { type: 'setState', key: 'fromLocation', value: { $item: 'F41021_LOCN' } },
              { type: 'setState', key: 'lotNumber', value: { $item: 'F41021_LOTN' } },
            ],
          },
          {
            kind: 'attachments',
            id: 'wo-attachments',
            title: 'Work Order Quality Notes & Photos (F00165)',
            binding: 'loadNotes',
            inputs: { WorkOrder: { $state: 'workOrder' } },
            mediaObject: {
              structure: 'GT4801A',
              keyInputs: [{ $state: 'workOrder' }],
            },
          },
        ],
      },
    ],
  }
}
