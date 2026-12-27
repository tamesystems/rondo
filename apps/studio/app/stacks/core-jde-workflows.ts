import type { StackSpec } from '@tamesystems/rondo-stacks/core'

// GC-15.3: Everyday Core JD Edwards Operational Workflows (P4312, P4205, P43081, P4114,
// P0911/F0011/R09801, and WSJ/F986110). Every mutation binds directly to the Single-Source
// JDE Contract Registry, requires positive `confirmationEvidence` (refusing bare SUCCESS),
// and compiles cleanly to a strict `CompiledExecutablePlan`.

export const CORE_JDE_WORKFLOW_TEMPLATES: readonly StackSpec[] = [
  {
    version: 1,
    meta: {
      id: 'core-po-receiving-p4312',
      title: 'PO Receiving (P4312)',
      subtitle: 'Multi-line partial purchase order receiving with lot/serial and putaway location',
      requiredEntitlements: ['RECEIVING'],
    },
    orchestrations: {
      loadOpenPoLines: {
        name: 'ORCH_F4311_OPEN_PO_LINES',
        label: 'Load open PO lines',
        mode: 'query',
        inputFormat: 'inputs',
        resultPath: 'rows',
      },
      receivePoLine: {
        name: 'ORCH_P4312_RECEIVE_PO_LINES',
        label: 'Post PO Receipt (P4312)',
        mode: 'mutation',
        inputFormat: 'inputs',
        offlineQueueable: true,
        confirmationEvidence: { minAffectedRows: 1, requiredKeys: ['receiptDocumentNumber'] },
        reconcileBinding: {
          bindingKey: 'loadOpenPoLines',
          inputs: { BranchPlant: '{{state.branchPlant}}', OrderNumber: '{{state.orderNumber}}' },
          match: { keys: ['OrderNumber', 'LineNumber'] },
        },
        confirmTitle: 'Post Purchase Order Receipt',
        confirmMessage: 'Post partial/full receipt to JD Edwards P4312?',
        confirmActionLabel: 'Post Receipt',
      },
    },
    initialState: {
      branchPlant: '00030',
      orderNumber: '45001',
      orderType: 'OP',
      lineNumber: '1.000',
      quantityReceived: '5',
      location: 'RCV-01',
      lotSerial: 'LOT-2601',
      openLines: [],
    },
    initialCard: 'main',
    cards: [
      {
        id: 'main',
        title: 'Purchase Order Receiving (P4312)',
        onEnter: [
          {
            type: 'callOrchestration',
            binding: 'loadOpenPoLines',
            inputs: { BranchPlant: '{{state.branchPlant}}' },
            targetStateKey: 'openLines',
          },
        ],
        blocks: [
          {
            kind: 'form',
            id: 'po-receive-form',
            fields: [
              {
                id: 'f-po',
                label: 'PO Number',
                stateKey: 'orderNumber',
                kind: 'text',
                required: true,
              },
              {
                id: 'f-line',
                label: 'Line #',
                stateKey: 'lineNumber',
                kind: 'text',
                required: true,
              },
              {
                id: 'f-qty',
                label: 'Qty Received',
                stateKey: 'quantityReceived',
                kind: 'number',
                required: true,
              },
              {
                id: 'f-loc',
                label: 'Putaway Location',
                stateKey: 'location',
                kind: 'text',
                required: true,
              },
              { id: 'f-lot', label: 'Lot / Serial', stateKey: 'lotSerial', kind: 'text' },
            ],
            actions: [
              {
                id: 'submit-po-receipt',
                label: 'Post Receipt',
                variant: 'primary',
                actions: [
                  {
                    type: 'callOrchestration',
                    binding: 'receivePoLine',
                    inputs: {
                      OrderNumber: '{{state.orderNumber}}',
                      OrderType: '{{state.orderType}}',
                      BranchPlant: '{{state.branchPlant}}',
                      LineNumber: '{{state.lineNumber}}',
                      QuantityReceived: '{{state.quantityReceived}}',
                      Location: '{{state.location}}',
                      LotSerial: '{{state.lotSerial}}',
                    },
                    onFailure: [
                      { type: 'setState', key: 'lastError', value: '{{response.message}}' },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  },
  {
    version: 1,
    meta: {
      id: 'core-pick-pack-ship-p4205',
      title: 'Pick / Pack / Ship (P4205)',
      subtitle: 'Confirm sales order shipments and capture carrier tracking numbers',
      requiredEntitlements: ['SHIPPING'],
    },
    orchestrations: {
      loadPickQueue: {
        name: 'ORCH_F4211_PICK_QUEUE',
        label: 'Load pick queue',
        mode: 'query',
        inputFormat: 'inputs',
        resultPath: 'rows',
      },
      confirmShipment: {
        name: 'ORCH_P4205_SHIP_CONFIRM',
        label: 'Confirm Shipment (P4205)',
        mode: 'mutation',
        inputFormat: 'inputs',
        offlineQueueable: true,
        confirmationEvidence: { minAffectedRows: 1, requiredKeys: ['shipmentNumber'] },
        reconcileBinding: {
          bindingKey: 'loadPickQueue',
          inputs: { BranchPlant: '{{state.branchPlant}}' },
          match: { keys: ['OrderNumber', 'LineNumber'] },
        },
        confirmTitle: 'Confirm Shipment',
        confirmMessage: 'Confirm shipment in JD Edwards P4205?',
        confirmActionLabel: 'Confirm Shipment',
      },
    },
    initialState: {
      branchPlant: '00030',
      orderNumber: '88201',
      orderType: 'SO',
      lineNumber: '1.000',
      quantityShipped: '12',
      trackingNumber: '1Z999AA10123456784',
      pickQueue: [],
    },
    initialCard: 'main',
    cards: [
      {
        id: 'main',
        title: 'Shipment Confirmation (P4205)',
        onEnter: [
          {
            type: 'callOrchestration',
            binding: 'loadPickQueue',
            inputs: { BranchPlant: '{{state.branchPlant}}' },
            targetStateKey: 'pickQueue',
          },
        ],
        blocks: [
          {
            kind: 'form',
            id: 'ship-form',
            fields: [
              {
                id: 'f-so',
                label: 'Sales Order #',
                stateKey: 'orderNumber',
                kind: 'text',
                required: true,
              },
              {
                id: 'f-qty',
                label: 'Qty Shipped',
                stateKey: 'quantityShipped',
                kind: 'number',
                required: true,
              },
              { id: 'f-trk', label: 'Tracking #', stateKey: 'trackingNumber', kind: 'text' },
            ],
            actions: [
              {
                id: 'submit-ship-confirm',
                label: 'Confirm Shipment',
                variant: 'primary',
                actions: [
                  {
                    type: 'callOrchestration',
                    binding: 'confirmShipment',
                    inputs: {
                      OrderNumber: '{{state.orderNumber}}',
                      OrderType: '{{state.orderType}}',
                      BranchPlant: '{{state.branchPlant}}',
                      LineNumber: '{{state.lineNumber}}',
                      QuantityShipped: '{{state.quantityShipped}}',
                      TrackingNumber: '{{state.trackingNumber}}',
                    },
                    onFailure: [
                      { type: 'setState', key: 'lastError', value: '{{response.message}}' },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  },
  {
    version: 1,
    meta: {
      id: 'core-po-approval-p43081',
      title: 'Requisition & PO Approval (P43081)',
      subtitle: 'Tiered purchasing approval workbench with SOX separation of duties',
      requiredEntitlements: ['BUYER_APPROVER'],
    },
    approvals: {
      poApprovalPolicy: {
        label: 'PO Approval Policy',
        amountExpr: {
          $find: {
            from: 'pendingApprovals',
            where: {
              op: 'and',
              clauses: [
                {
                  op: 'eq',
                  left: { $item: 'OrderNumber' },
                  right: { $state: 'selectedOrderNumber' },
                },
                {
                  op: 'eq',
                  left: { $item: 'OrderType' },
                  right: { $state: 'selectedOrderType' },
                },
                {
                  op: 'eq',
                  left: { $item: 'BranchPlant' },
                  right: { $state: 'selectedBranchPlant' },
                },
              ],
            },
            field: 'OrderTotal',
          },
        },
        requesterExpr: {
          $find: {
            from: 'pendingApprovals',
            where: {
              op: 'and',
              clauses: [
                {
                  op: 'eq',
                  left: { $item: 'OrderNumber' },
                  right: { $state: 'selectedOrderNumber' },
                },
                {
                  op: 'eq',
                  left: { $item: 'OrderType' },
                  right: { $state: 'selectedOrderType' },
                },
                {
                  op: 'eq',
                  left: { $item: 'BranchPlant' },
                  right: { $state: 'selectedBranchPlant' },
                },
              ],
            },
            field: 'RequesterUserId',
          },
        },
        requireRequesterForSod: true,
        requireReasonOnReject: true,
        refreshBeforeDecision: {
          binding: 'loadPendingApprovals',
          inputs: { BranchPlant: { $state: 'branchPlant' } },
          targetStateKey: 'pendingApprovals',
        },
        tiers: [
          { id: 'buyer', label: 'Buyer (<= $25,000)', maxAmount: 25_000, role: 'BUYER_APPROVER' },
          { id: 'director', label: 'Director (> $25,000)', role: 'FIN_DIRECTOR' },
        ],
        approveBinding: 'decidePoApproval',
        rejectBinding: 'decidePoApproval',
        approveInputs: {
          OrderNumber: {
            $find: {
              from: 'pendingApprovals',
              where: {
                op: 'and',
                clauses: [
                  {
                    op: 'eq',
                    left: { $item: 'OrderNumber' },
                    right: { $state: 'selectedOrderNumber' },
                  },
                  {
                    op: 'eq',
                    left: { $item: 'OrderType' },
                    right: { $state: 'selectedOrderType' },
                  },
                  {
                    op: 'eq',
                    left: { $item: 'BranchPlant' },
                    right: { $state: 'selectedBranchPlant' },
                  },
                ],
              },
              field: 'OrderNumber',
            },
          },
          OrderType: {
            $find: {
              from: 'pendingApprovals',
              where: {
                op: 'and',
                clauses: [
                  {
                    op: 'eq',
                    left: { $item: 'OrderNumber' },
                    right: { $state: 'selectedOrderNumber' },
                  },
                  {
                    op: 'eq',
                    left: { $item: 'OrderType' },
                    right: { $state: 'selectedOrderType' },
                  },
                  {
                    op: 'eq',
                    left: { $item: 'BranchPlant' },
                    right: { $state: 'selectedBranchPlant' },
                  },
                ],
              },
              field: 'OrderType',
            },
          },
          BranchPlant: {
            $find: {
              from: 'pendingApprovals',
              where: {
                op: 'and',
                clauses: [
                  {
                    op: 'eq',
                    left: { $item: 'OrderNumber' },
                    right: { $state: 'selectedOrderNumber' },
                  },
                  {
                    op: 'eq',
                    left: { $item: 'OrderType' },
                    right: { $state: 'selectedOrderType' },
                  },
                  {
                    op: 'eq',
                    left: { $item: 'BranchPlant' },
                    right: { $state: 'selectedBranchPlant' },
                  },
                ],
              },
              field: 'BranchPlant',
            },
          },
          RequesterUserId: {
            $find: {
              from: 'pendingApprovals',
              where: {
                op: 'and',
                clauses: [
                  {
                    op: 'eq',
                    left: { $item: 'OrderNumber' },
                    right: { $state: 'selectedOrderNumber' },
                  },
                  {
                    op: 'eq',
                    left: { $item: 'OrderType' },
                    right: { $state: 'selectedOrderType' },
                  },
                  {
                    op: 'eq',
                    left: { $item: 'BranchPlant' },
                    right: { $state: 'selectedBranchPlant' },
                  },
                ],
              },
              field: 'RequesterUserId',
            },
          },
          Decision: 'APPROVE',
          ApproverRemark: { $state: 'approverRemark' },
        },
        rejectInputs: {
          OrderNumber: {
            $find: {
              from: 'pendingApprovals',
              where: {
                op: 'and',
                clauses: [
                  {
                    op: 'eq',
                    left: { $item: 'OrderNumber' },
                    right: { $state: 'selectedOrderNumber' },
                  },
                  {
                    op: 'eq',
                    left: { $item: 'OrderType' },
                    right: { $state: 'selectedOrderType' },
                  },
                  {
                    op: 'eq',
                    left: { $item: 'BranchPlant' },
                    right: { $state: 'selectedBranchPlant' },
                  },
                ],
              },
              field: 'OrderNumber',
            },
          },
          OrderType: {
            $find: {
              from: 'pendingApprovals',
              where: {
                op: 'and',
                clauses: [
                  {
                    op: 'eq',
                    left: { $item: 'OrderNumber' },
                    right: { $state: 'selectedOrderNumber' },
                  },
                  {
                    op: 'eq',
                    left: { $item: 'OrderType' },
                    right: { $state: 'selectedOrderType' },
                  },
                  {
                    op: 'eq',
                    left: { $item: 'BranchPlant' },
                    right: { $state: 'selectedBranchPlant' },
                  },
                ],
              },
              field: 'OrderType',
            },
          },
          BranchPlant: {
            $find: {
              from: 'pendingApprovals',
              where: {
                op: 'and',
                clauses: [
                  {
                    op: 'eq',
                    left: { $item: 'OrderNumber' },
                    right: { $state: 'selectedOrderNumber' },
                  },
                  {
                    op: 'eq',
                    left: { $item: 'OrderType' },
                    right: { $state: 'selectedOrderType' },
                  },
                  {
                    op: 'eq',
                    left: { $item: 'BranchPlant' },
                    right: { $state: 'selectedBranchPlant' },
                  },
                ],
              },
              field: 'BranchPlant',
            },
          },
          RequesterUserId: {
            $find: {
              from: 'pendingApprovals',
              where: {
                op: 'and',
                clauses: [
                  {
                    op: 'eq',
                    left: { $item: 'OrderNumber' },
                    right: { $state: 'selectedOrderNumber' },
                  },
                  {
                    op: 'eq',
                    left: { $item: 'OrderType' },
                    right: { $state: 'selectedOrderType' },
                  },
                  {
                    op: 'eq',
                    left: { $item: 'BranchPlant' },
                    right: { $state: 'selectedBranchPlant' },
                  },
                ],
              },
              field: 'RequesterUserId',
            },
          },
          Decision: 'REJECT',
          ApproverRemark: { $state: 'approverRemark' },
        },
        reasonStateKey: 'approverRemark',
      },
    },
    orchestrations: {
      loadPendingApprovals: {
        name: 'ORCH_F4209_PENDING_APPROVALS',
        label: 'Load pending approvals',
        mode: 'query',
        inputFormat: 'inputs',
        resultPath: 'rows',
      },
      decidePoApproval: {
        name: 'ORCH_P43081_APPROVE_PO',
        label: 'Approve / Reject PO (P43081)',
        mode: 'mutation',
        inputFormat: 'inputs',
        confirmationEvidence: { minAffectedRows: 1, requiredKeys: ['approvalStatus'] },
        reconcileBinding: {
          bindingKey: 'loadPendingApprovals',
          inputs: { BranchPlant: '{{state.branchPlant}}' },
          match: { keys: ['OrderNumber', 'OrderType', 'BranchPlant'] },
        },
        confirmTitle: 'Submit PO Approval Decision',
        confirmMessage:
          'Record approval decision for PO {{state.selectedOrderNumber}} ({{state.selectedOrderType}}, branch {{state.selectedBranchPlant}}) in JD Edwards P43081?',
        confirmActionLabel: 'Submit Decision',
      },
    },
    initialState: {
      branchPlant: '00030',
      approverRemark: '',
      pendingApprovals: [],
    },
    initialCard: 'main',
    cards: [
      {
        id: 'main',
        title: 'PO Approval Queue (P43081)',
        onEnter: [
          {
            type: 'callOrchestration',
            binding: 'loadPendingApprovals',
            inputs: { BranchPlant: '{{state.branchPlant}}' },
            targetStateKey: 'pendingApprovals',
          },
        ],
        blocks: [
          {
            kind: 'table',
            id: 'po-approval-queue-table',
            title: 'Pending Purchase Orders',
            rowsPath: 'pendingApprovals',
            columns: [
              { key: 'OrderNumber', label: 'PO #' },
              { key: 'OrderType', label: 'Type' },
              { key: 'BranchPlant', label: 'Branch' },
              { key: 'SupplierName', label: 'Supplier' },
              { key: 'RequesterUserId', label: 'Requester' },
              { key: 'OrderTotal', label: 'Total', format: 'currency' },
            ],
            rowActions: [
              { type: 'setState', key: 'selectedOrderNumber', value: { $item: 'OrderNumber' } },
              { type: 'setState', key: 'selectedOrderType', value: { $item: 'OrderType' } },
              { type: 'setState', key: 'selectedBranchPlant', value: { $item: 'BranchPlant' } },
            ],
          },
          {
            kind: 'form',
            id: 'po-approval-remark-form',
            fields: [
              {
                id: 'f-po-approve-remark',
                label: 'Approver Remark',
                stateKey: 'approverRemark',
                kind: 'text',
              },
            ],
            actions: [],
          },
          {
            kind: 'decisionBar',
            id: 'po-decision-bar',
            title: 'PO Approval Decision',
            policyId: 'poApprovalPolicy',
          },
        ],
      },
    ],
  },
  {
    version: 1,
    meta: {
      id: 'core-inventory-adjust-p4114',
      title: 'Inventory Adjustment (P4114)',
      subtitle: 'Post audited item-location quantity adjustments with reason codes',
      requiredEntitlements: ['INV_CONTROL'],
    },
    orchestrations: {
      loadBalances: {
        name: 'ORCH_F41021_ITEM_BALANCES',
        label: 'Load item balances',
        mode: 'query',
        inputFormat: 'inputs',
        resultPath: 'rows',
      },
      postAdjustment: {
        name: 'ORCH_P4114_INVENTORY_ADJUST',
        label: 'Post Inventory Adjustment (P4114)',
        mode: 'mutation',
        inputFormat: 'inputs',
        confirmationEvidence: { minAffectedRows: 1, requiredKeys: ['documentNumber'] },
        reconcileBinding: {
          bindingKey: 'loadBalances',
          inputs: { BranchPlant: '{{state.branchPlant}}' },
          match: { keys: ['ItemNumber', 'Location'] },
        },
        confirmTitle: 'Post Inventory Adjustment',
        confirmMessage: 'Post inventory adjustment (IA) in JD Edwards P4114?',
        confirmActionLabel: 'Post Adjustment',
      },
    },
    initialState: {
      branchPlant: '00030',
      itemNumber: 'PUMP-400',
      location: 'A-01-01',
      quantityDelta: '-2',
      reasonCode: 'CYCLE_VAR',
      balances: [],
    },
    initialCard: 'main',
    cards: [
      {
        id: 'main',
        title: 'Inventory Adjustment (P4114)',
        onEnter: [
          {
            type: 'callOrchestration',
            binding: 'loadBalances',
            inputs: { BranchPlant: '{{state.branchPlant}}' },
            targetStateKey: 'balances',
          },
        ],
        blocks: [
          {
            kind: 'form',
            id: 'inv-adj-form',
            fields: [
              {
                id: 'f-item',
                label: 'Item Number',
                stateKey: 'itemNumber',
                kind: 'text',
                required: true,
              },
              {
                id: 'f-loc',
                label: 'Location',
                stateKey: 'location',
                kind: 'text',
                required: true,
              },
              {
                id: 'f-qty',
                label: 'Quantity (+/-)',
                stateKey: 'quantityDelta',
                kind: 'number',
                required: true,
              },
              {
                id: 'f-rsn',
                label: 'Reason Code',
                stateKey: 'reasonCode',
                kind: 'text',
                required: true,
              },
            ],
            actions: [
              {
                id: 'submit-inv-adj',
                label: 'Post Adjustment',
                variant: 'primary',
                actions: [
                  {
                    type: 'callOrchestration',
                    binding: 'postAdjustment',
                    inputs: {
                      BranchPlant: '{{state.branchPlant}}',
                      ItemNumber: '{{state.itemNumber}}',
                      Location: '{{state.location}}',
                      QuantityDelta: '{{state.quantityDelta}}',
                      ReasonCode: '{{state.reasonCode}}',
                    },
                    onFailure: [
                      { type: 'setState', key: 'lastError', value: '{{response.message}}' },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  },
  {
    version: 1,
    meta: {
      id: 'core-gl-journal-p0911',
      title: 'G/L Journal Entry & Batch Review (P0911)',
      subtitle: 'Create balanced general ledger journal entries and inspect F0011 batches',
      requiredEntitlements: ['GL_ACCOUNTANT'],
    },
    orchestrations: {
      loadBatches: {
        name: 'ORCH_F0011_GL_BATCHES',
        label: 'Load G/L batches',
        mode: 'query',
        inputFormat: 'inputs',
        resultPath: 'rows',
      },
      createJournalEntry: {
        name: 'ORCH_P0911_CREATE_JE_BATCH',
        label: 'Create Journal Entry (P0911)',
        mode: 'mutation',
        inputFormat: 'inputs',
        confirmationEvidence: {
          minAffectedRows: 1,
          requiredKeys: ['batchNumber', 'documentNumber'],
        },
        reconcileBinding: {
          bindingKey: 'loadBatches',
          inputs: { BatchStatus: 'A' },
          match: { keys: ['BatchNumber'] },
        },
        confirmTitle: 'Create G/L Journal Entry',
        confirmMessage: 'Create balanced G/L journal batch in JD Edwards P0911?',
        confirmActionLabel: 'Create Batch',
      },
    },
    initialState: {
      company: '00001',
      glDate: '2026-12-26',
      debitAccount: '1.1110.BEAR',
      creditAccount: '1.2110',
      amount: '4250.00',
      explanation: 'Month-end inventory accrual',
      batches: [],
    },
    initialCard: 'main',
    cards: [
      {
        id: 'main',
        title: 'G/L Journal Entry (P0911)',
        onEnter: [
          {
            type: 'callOrchestration',
            binding: 'loadBatches',
            inputs: { BatchStatus: 'A' },
            targetStateKey: 'batches',
          },
        ],
        blocks: [
          {
            kind: 'form',
            id: 'gl-je-form',
            fields: [
              { id: 'f-co', label: 'Company', stateKey: 'company', kind: 'text', required: true },
              { id: 'f-dt', label: 'G/L Date', stateKey: 'glDate', kind: 'date', required: true },
              {
                id: 'f-dr',
                label: 'Debit Account',
                stateKey: 'debitAccount',
                kind: 'text',
                required: true,
              },
              {
                id: 'f-cr',
                label: 'Credit Account',
                stateKey: 'creditAccount',
                kind: 'text',
                required: true,
              },
              { id: 'f-amt', label: 'Amount', stateKey: 'amount', kind: 'number', required: true },
              {
                id: 'f-exp',
                label: 'Explanation',
                stateKey: 'explanation',
                kind: 'text',
                required: true,
              },
            ],
            actions: [
              {
                id: 'submit-gl-je',
                label: 'Create Batch',
                variant: 'primary',
                actions: [
                  {
                    type: 'callOrchestration',
                    binding: 'createJournalEntry',
                    inputs: {
                      Company: '{{state.company}}',
                      GlDate: '{{state.glDate}}',
                      DebitAccount: '{{state.debitAccount}}',
                      CreditAccount: '{{state.creditAccount}}',
                      Amount: '{{state.amount}}',
                      Explanation: '{{state.explanation}}',
                    },
                    onFailure: [
                      { type: 'setState', key: 'lastError', value: '{{response.message}}' },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  },
  {
    version: 1,
    meta: {
      id: 'core-ube-monitor-wsj',
      title: 'Batch UBE Monitor & Submit (WSJ)',
      subtitle: 'Monitor F986110 submitted jobs and submit parameterized UBE versions',
      requiredEntitlements: ['BATCH_OPERATOR'],
    },
    orchestrations: {
      loadJobQueue: {
        name: 'ORCH_F986110_JOB_QUEUE',
        label: 'Load submitted jobs',
        mode: 'query',
        inputFormat: 'inputs',
        resultPath: 'rows',
      },
      submitUbeJob: {
        name: 'ORCH_WSJ_SUBMIT_UBE_JOB',
        label: 'Submit UBE Report (WSJ)',
        mode: 'mutation',
        inputFormat: 'inputs',
        confirmationEvidence: { minAffectedRows: 1, requiredKeys: ['jobNumber'] },
        reconcileBinding: {
          bindingKey: 'loadJobQueue',
          inputs: { ReportName: '{{state.reportName}}' },
          match: { keys: ['JobNumber', 'ReportName'] },
        },
        confirmTitle: 'Submit Batch UBE Job',
        confirmMessage: 'Submit this batch UBE report version to JD Edwards WSJ?',
        confirmActionLabel: 'Submit UBE',
      },
    },
    initialState: {
      reportName: 'R09801',
      version: 'ZJDE0001',
      jobQueue: 'QBATCH',
      jobQueueRows: [],
    },
    initialCard: 'main',
    cards: [
      {
        id: 'main',
        title: 'Batch UBE Monitor (WSJ)',
        onEnter: [
          {
            type: 'callOrchestration',
            binding: 'loadJobQueue',
            inputs: { ReportName: '{{state.reportName}}' },
            targetStateKey: 'jobQueueRows',
          },
        ],
        blocks: [
          {
            kind: 'form',
            id: 'wsj-form',
            fields: [
              {
                id: 'f-ube',
                label: 'Report ID',
                stateKey: 'reportName',
                kind: 'text',
                required: true,
              },
              { id: 'f-ver', label: 'Version', stateKey: 'version', kind: 'text', required: true },
              { id: 'f-q', label: 'Job Queue', stateKey: 'jobQueue', kind: 'text' },
            ],
            actions: [
              {
                id: 'submit-ube-job',
                label: 'Submit UBE',
                variant: 'primary',
                actions: [
                  {
                    type: 'callOrchestration',
                    binding: 'submitUbeJob',
                    inputs: {
                      ReportName: '{{state.reportName}}',
                      Version: '{{state.version}}',
                      JobQueue: '{{state.jobQueue}}',
                    },
                    onFailure: [
                      { type: 'setState', key: 'lastError', value: '{{response.message}}' },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  },
]
