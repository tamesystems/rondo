import {
  createUniqueId,
  type StackBlock,
  type StackCard,
  type StackSpec,
} from '@tamesystems/rondo-stacks/core'

function nextId(base: string, existingIds: ReadonlySet<string>): string {
  return createUniqueId('', base, existingIds)
}

function buildLotQaDetailBlocks(): readonly StackBlock[] {
  return [
    {
      kind: 'banner',
      id: 'lot-empty-prompt',
      tone: 'info',
      title: 'Select a lot to review',
      message:
        'Choose any lot row from the table on the left to inspect its Certificate of Analysis PDF and record a QA disposition.',
      visible: { op: 'empty', value: { $state: 'selectedLot.F4108_LOTN' } },
    },
    {
      kind: 'facts',
      id: 'lot-facts',
      title: 'Selected Lot',
      visible: { op: 'nonEmpty', value: { $state: 'selectedLot.F4108_LOTN' } },
      items: [
        { label: 'Branch / Plant', value: { $state: 'selectedLot.F4108_MCU' } },
        { label: 'Lot #', value: { $state: 'selectedLot.F4108_LOTN' } },
        { label: 'Item', value: { $state: 'selectedLot.F4108_LITM' } },
        { label: 'Current Status', value: { $state: 'selectedLot.F4108_LOTS' } },
        { label: 'Expires', value: { $state: 'selectedLot.F4108_MMEJ' }, format: 'date' },
      ],
    },
    {
      kind: 'attachments',
      id: 'lot-coa-viewer',
      title: 'Supplier Certificate of Analysis (GT4108)',
      binding: 'loadLotCoa',
      inputs: {
        LotNumber: { $state: 'selectedLot.F4108_LOTN' },
        BranchPlant: { $state: 'selectedLot.F4108_MCU' },
      },
      mediaObject: {
        structure: 'GT4108',
        keyInputs: [
          { $state: 'selectedLot.F4108_MCU' },
          { $state: 'selectedLot.F4108_ITM' },
          { $state: 'selectedLot.F4108_LOTN' },
        ],
      },
      preview: 'split',
      autoLoad: true,
      emptyMessage: 'Select a lot to inspect its attached CoA PDF.',
      visible: { op: 'nonEmpty', value: { $state: 'selectedLot.F4108_LOTN' } },
    },
    {
      kind: 'decisionBar',
      id: 'lot-qa-decision',
      title: 'QA Disposition Sign-Off',
      policyId: 'lotReleasePolicy',
      showSla: false,
      visible: { op: 'nonEmpty', value: { $state: 'selectedLot.F4108_LOTN' } },
    },
    {
      kind: 'actions',
      id: 'lot-custom-disposition-link',
      buttons: [
        {
          id: 'btn-open-lot-custom-disposition',
          label: 'Custom Lot Status & Audit Note',
          variant: 'secondary',
          disabled: { op: 'empty', value: { $state: 'selectedLot.F4108_LOTN' } },
          actions: [{ type: 'navigate', cardId: 'lot-custom-disposition', presentation: 'drawer' }],
        },
      ],
    },
  ]
}

function buildLotCustomDispositionCard(): StackCard {
  return {
    id: 'lot-custom-disposition',
    title: 'Custom Lot Status & Audit Note',
    description:
      'Set a custom 41/L lot status and attach a QA audit note, then submit together with operator confirmation.',
    blocks: [
      {
        kind: 'facts',
        id: 'lot-custom-facts',
        title: 'Selected Lot',
        items: [
          { label: 'Lot #', value: { $state: 'selectedLot.F4108_LOTN' } },
          { label: 'Item', value: { $state: 'selectedLot.F4108_LITM' } },
          { label: 'Branch / Plant', value: { $state: 'selectedLot.F4108_MCU' } },
        ],
      },
      {
        kind: 'form',
        id: 'lot-disposition-form',
        columns: 1,
        fields: [
          {
            id: 'f-lot-status',
            kind: 'select',
            label: 'Set Lot Status To (41/L)',
            stateKey: 'targetLotStatus',
            udc: { sy: '41', rt: 'L' },
            options: [
              { value: 'Q', label: 'Q — Quarantine Hold' },
              { value: 'H', label: 'H — Lab Inspection Hold' },
              { value: ' ', label: 'Blank — Released for Shipment' },
            ],
          },
          {
            id: 'f-lot-audit-note',
            kind: 'textarea',
            label: 'QA Disposition Audit Note (GT4108)',
            stateKey: 'qaDecisionNote',
            placeholder: 'Document CoA assay verification or hold rationale.',
            rows: 3,
          },
        ],
        actions: [
          {
            id: 'btn-run-lot-tx',
            label: 'Update Lot Status & Attach Note',
            variant: 'secondary',
            actions: [
              {
                type: 'runTransaction',
                transactionId: 'disposeLot',
                confirm: true,
                onFailure: [
                  {
                    type: 'callOrchestration',
                    binding: 'loadExpiringLots',
                    inputs: { BranchPlant: { $state: 'branchPlant' } },
                    targetStateKey: 'lots',
                  },
                ],
              },
            ],
          },
          {
            id: 'btn-back-lot-queue',
            label: 'Back to Lot Queue',
            variant: 'ghost',
            actions: [{ type: 'navigate', cardId: 'lot-queue' }],
          },
        ],
      },
    ],
  }
}

function buildLotQaQueueCard(): StackCard {
  return {
    id: 'lot-queue',
    title: 'Expiring Lots & CoA',
    description:
      'Review expiring lots and certificates of analysis, then quarantine or release lots with QA approval.',
    blocks: [
      {
        kind: 'split',
        id: 'lot-overview-split',
        ratio: 'equal',
        left: [
          {
            kind: 'metrics',
            id: 'lot-qa-metrics',
            title: 'Lot summary',
            items: [
              {
                id: 'm-lot-count',
                label: 'Loaded Lots',
                rowsPath: 'lots',
                aggregate: 'count',
                format: 'number',
              },
              {
                id: 'm-lot-quarantine',
                label: 'Quarantined (Q)',
                rowsPath: 'lots',
                aggregate: 'count',
                where: { op: 'eq', left: { $item: 'F4108_LOTS' }, right: 'Q' },
                format: 'number',
              },
              {
                id: 'm-lot-with-expiry',
                label: 'With Expiration',
                rowsPath: 'lots',
                aggregate: 'count',
                where: { op: 'nonEmpty', value: { $item: 'F4108_MMEJ' } },
                format: 'number',
              },
            ],
          },
          {
            kind: 'form',
            id: 'lot-filter-form',
            columns: 1,
            fields: [
              {
                id: 'f-lot-mcu',
                kind: 'text',
                label: 'Branch / Plant Filter (MCU)',
                stateKey: 'branchPlant',
                hint: 'Leave blank for all branches, or enter one such as 20 or 30.',
              },
            ],
            actions: [
              {
                id: 'btn-refresh-lots',
                label: 'Refresh lots',
                variant: 'secondary',
                actions: [
                  {
                    type: 'callOrchestration',
                    binding: 'loadExpiringLots',
                    inputs: { BranchPlant: { $state: 'branchPlant' } },
                    targetStateKey: 'lots',
                  },
                ],
              },
            ],
          },
        ],
        right: [
          {
            kind: 'chart',
            id: 'lot-branch-chart',
            title: 'Lots by branch/plant',
            chartType: 'horizontalBar',
            rowsPath: 'lots',
            labelKey: 'F4108_MCU',
            aggregate: 'count',
            maxBars: 6,
            emptyMessage: 'Load lots to see how many are in each branch/plant.',
          },
        ],
      },
      {
        kind: 'split',
        id: 'lot-qa-split',
        ratio: 'wideLeft',
        left: [
          {
            kind: 'table',
            id: 'lot-table',
            title: 'Lot expiration dates',
            rowsPath: 'lots',
            selectStateKey: 'selectedLot',
            filterField: 'F4108_LOTS',
            filterStateKey: 'lotStatusFilter',
            filterLabel: 'Lot Status',
            groupBy: 'F4108_MCU',
            groupHeader: {
              aggregates: [{ label: 'Lots', op: 'count', format: 'number' }],
            },
            searchable: true,
            sortable: true,
            emptyMessage: 'No lots match this branch/plant.',
            bulkAction: {
              label: 'Release selected lots',
              binding: 'updateLotStatus',
              approvalPolicyId: 'lotReleasePolicy',
              approvalAmountExpr: {
                $cond: { op: 'nonEmpty', value: { $item: 'F4108_VAL' } },
                whenTrue: { $item: 'F4108_VAL' },
                whenFalse: 0,
              },
              confirm: true,
              inputs: {
                BranchPlant: { $item: 'F4108_MCU' },
                LotNumber: { $item: 'F4108_LOTN' },
                LotStatus: ' ',
              },
            },
            columns: [
              { key: 'F4108_MCU', label: 'Branch', width: 'compact' },
              { key: 'F4108_LOTN', label: 'Lot #', width: 'compact' },
              { key: 'F4108_LITM', label: 'Item', width: 'compact' },
              { key: 'F4108_LOTS', label: 'Status', width: 'compact' },
              { key: 'F4108_MMEJ', label: 'Expires', format: 'date' },
              { key: 'F4108_UPMJ', label: 'Updated', format: 'date' },
            ],
            rowRules: [
              {
                id: 'lot-quarantined',
                label: 'Quarantine',
                when: { op: 'eq', left: { $item: 'F4108_LOTS' }, right: 'Q' },
                tone: 'warning',
              },
            ],
          },
        ],
        right: buildLotQaDetailBlocks(),
      },
    ],
  }
}

const LOT_QA_APPROVALS: NonNullable<StackSpec['approvals']> = {
  lotReleasePolicy: {
    label: 'QA Lot Release Authority',
    amountExpr: {
      $cond: { op: 'nonEmpty', value: { $state: 'selectedLot.F4108_VAL' } },
      whenTrue: { $state: 'selectedLot.F4108_VAL' },
      whenFalse: 0,
    },
    tiers: [
      {
        id: 'qa-specialist',
        label: 'QA Specialist',
        maxAmount: 25000,
        role: 'QA_SPEC',
        slaHours: 12,
        escalateToRole: 'QA_MGR',
      },
      {
        id: 'qa-manager',
        label: 'QA Manager',
        role: 'QA_MGR',
        slaHours: 24,
      },
    ],
    approveBinding: 'updateLotStatus',
    approveInputs: {
      BranchPlant: { $state: 'branchPlant' },
      LotNumber: { $state: 'selectedLot.F4108_LOTN' },
      LotStatus: ' ',
      Reason: { $state: 'qaDecisionNote' },
    },
    rejectBinding: 'updateLotStatus',
    rejectInputs: {
      BranchPlant: { $state: 'branchPlant' },
      LotNumber: { $state: 'selectedLot.F4108_LOTN' },
      LotStatus: 'Q',
      Reason: { $state: 'qaDecisionNote' },
    },
    reasonStateKey: 'qaDecisionNote',
    requireReasonOnReject: true,
  },
}

/** Workflow 8: Lot Expiration & Quality Hold Workbench (P4108 / F4108). */
export function buildLotQaDispositionStack(existingIds: ReadonlySet<string>): StackSpec {
  return {
    version: 1,
    meta: {
      id: nextId('ba-lot-qa-disposition', existingIds),
      title: 'Lot Expiration & QA Hold Workbench (P4108)',
      subtitle: 'Review expiring lots, inspect supplier CoAs, and sign off on QA holds',
      description:
        'Review expiring lots and certificates of analysis, then quarantine or release lots with QA approval.',
      targets: ['e1'],
      printable: true,
    },
    orchestrations: {
      loadExpiringLots: {
        name: 'ORCH_GET_EXPIRING_LOTS',
        label: 'Load expiring lots',
        mode: 'query',
        inputFormat: 'inputs',
        dataService: {
          targetName: 'F4108',
          targetType: 'table',
          returnControlIDs:
            'F4108.LOTN|F4108.LITM|F4108.MCU|F4108.LOTS|F4108.MMEJ|F4108.ITM|F4108.UPMJ',
          queryConditions: [{ field: 'MCU', operator: 'EQUAL', valueInput: 'BranchPlant' }],
          maxPageSize: 25,
        },
        resultPath: 'fs_DATABROWSE_F4108.data.gridData.rowset',
      },
      loadLotCoa: {
        name: 'ORCH_GET_LOT_COA_MO',
        label: 'Load Lot CoA Attachments (GT4108)',
        mode: 'query',
        inputFormat: 'inputs',
      },
      updateLotStatus: {
        name: 'ORCH_UPDATE_LOT_STATUS',
        label: 'Update Lot Status (P4108)',
        mode: 'mutation',
        inputFormat: 'inputs',
        confirmationEvidence: { expectFields: { updated: true } },
        confirmTitle: 'Update JDE Lot Status?',
        confirmMessage: 'Post the new 41/L Lot Status code to P4108?',
        confirmActionLabel: 'Update Lot',
        reconcileBinding: {
          bindingKey: 'loadExpiringLots',
          inputs: { BranchPlant: { $state: 'branchPlant' } },
          summaryTemplate: 'Check lot status again in branch {{state.branchPlant}}.',
          targetStateKey: 'lots',
        },
      },
      appendLotAuditNote: {
        name: 'ORCH_ADD_LOT_QA_NOTE',
        label: 'Append QA Audit Note (GT4108)',
        mode: 'mutation',
        inputFormat: 'inputs',
        confirmationEvidence: { expectFields: { addTextStatus: 'Success' } },
        confirmTitle: 'Save QA Audit Note?',
        confirmMessage: 'Attach the QA inspection note to GT4108?',
        confirmActionLabel: 'Save Note',
      },
    },
    resources: {
      lots: {
        binding: 'loadExpiringLots',
        params: { BranchPlant: { $state: 'branchPlant' } },
      },
    },
    transactions: {
      disposeLot: {
        label: 'Update Lot Status & Record QA Audit Note',
        confirmTitle: 'Execute QA Lot Disposition?',
        confirmMessage:
          'Step 1 updates P4108 Lot Status; Step 2 attaches your QA disposition note to GT4108.',
        steps: [
          {
            id: 'updateStatus',
            label: 'Update Lot Status (P4108)',
            kind: 'orchestration',
            binding: 'updateLotStatus',
            inputs: {
              BranchPlant: { $state: 'branchPlant' },
              LotNumber: { $state: 'selectedLot.F4108_LOTN' },
              LotStatus: { $state: 'targetLotStatus' },
            },
          },
          {
            id: 'attachNote',
            label: 'Attach QA Audit Note (GT4108)',
            kind: 'orchestration',
            binding: 'appendLotAuditNote',
            inputs: {
              LotNumber: { $state: 'selectedLot.F4108_LOTN' },
              Note: { $state: 'qaDecisionNote' },
            },
          },
        ],
      },
    },
    approvals: LOT_QA_APPROVALS,
    initialState: {
      branchPlant: '',
      lotStatusFilter: '',
      targetLotStatus: 'Q',
      lots: [],
      selectedLot: undefined,
      qaDecisionNote: '',
    },
    initialCard: 'lot-queue',
    cards: [buildLotQaQueueCard(), buildLotCustomDispositionCard()],
  }
}

function buildCheckweigherSpcCard(): StackCard {
  return {
    id: 'spc-monitor',
    title: 'Live Line SPC Monitor',
    description:
      'Monitor continuous checkweigher weight stream and log confirmed P3711 QA exceptions.',
    blocks: [
      {
        kind: 'facts',
        id: 'live-stream-facts',
        title: 'Live Edge Stream & PLC Telemetry',
        items: [
          { label: 'Work Center', value: { $state: 'workCenter' } },
          { label: 'Latest Checkweigher Stream (lb)', value: { $state: 'lineWeightStream' } },
          { label: 'OPC-UA Scale Tag (lb)', value: { $tag: 'conveyorScaleWeight' } },
          { label: 'OPC-UA Quality', value: { $tagQuality: 'conveyorScaleWeight' } },
          { label: 'Last Dock-Door RFID EPC', value: { $state: 'dockPortalEpc' } },
        ],
      },
      {
        kind: 'form',
        id: 'qa-exception-form',
        columns: 2,
        fields: [
          {
            id: 'f-wc',
            kind: 'text',
            label: 'Work Center',
            stateKey: 'workCenter',
            required: true,
          },
          {
            id: 'f-exc-notes',
            kind: 'text',
            label: 'Operator Corrective Note',
            stateKey: 'exceptionNotes',
            placeholder: 'Adjusted filler head pressure after 5-carton drift',
          },
        ],
        actions: [
          {
            id: 'btn-log-qa-exc',
            label: 'Log P3711 Quality Exception',
            variant: 'primary',
            disabled: { op: 'not', clause: { op: 'tagGood', tag: 'conveyorScaleWeight' } },
            actions: [
              {
                type: 'callOrchestration',
                binding: 'logQaException',
                inputs: {
                  WorkCenter: { $state: 'workCenter' },
                  MeasuredWeight: { $tag: 'conveyorScaleWeight' },
                  Notes: { $state: 'exceptionNotes' },
                },
                confirm: true,
                onSuccess: [{ type: 'writeTag', tag: 'plcRejectDiverter', value: true }],
                onFailure: [
                  {
                    type: 'callOrchestration',
                    binding: 'loadLineExceptions',
                    inputs: { BranchPlant: { $state: 'branchPlant' } },
                    targetStateKey: 'openExceptions',
                  },
                ],
              },
            ],
          },
        ],
      },
      {
        kind: 'table',
        id: 'qa-exc-table',
        title: 'Recent Line QA Exceptions (F3711)',
        rowsPath: 'openExceptions',
        emptyMessage: 'No open quality exceptions for this work center.',
        columns: [
          { key: 'F3711_DOCO', label: 'Work Order', width: 'compact' },
          { key: 'F3711_QTST', label: 'Test ID', width: 'compact' },
          { key: 'F3711_QVAL', label: 'Measured', format: 'number' },
          { key: 'F3711_QPF', label: 'Pass/Fail', width: 'compact' },
        ],
      },
    ],
  }
}

/** Workflows 5 & 6: Continuous Checkweigher & Dock-Door RFID SPC Line Monitor. */
export function buildCheckweigherSpcMonitorStack(existingIds: ReadonlySet<string>): StackSpec {
  return {
    version: 1,
    meta: {
      id: nextId('ba-checkweigher-spc-monitor', existingIds),
      title: 'Checkweigher & RFID Portal SPC Monitor (P3711)',
      subtitle:
        'Live gatewayStream checkweigher SPC rolling window, OPC-UA quality gate, and P3711 QA exception post',
      description:
        'Streams continuous inline checkweigher readings with non-Good quality exclusion and confirmed JDE P3711 exception logging with PLC acknowledgment.',
      targets: ['e1', 'ignition'],
    },
    orchestrations: {
      loadLineExceptions: {
        name: 'ORCH_GET_QA_EXCEPTIONS',
        label: 'Load Line Quality Exceptions (F3711)',
        mode: 'query',
        inputFormat: 'inputs',
        dataService: {
          targetName: 'F3711',
          targetType: 'table',
          returnControlIDs:
            'F3711.DOCO|F3711.DCTO|F3711.MCU|F3711.ITM|F3711.QTST|F3711.QVAL|F3711.QPF',
          queryConditions: [{ field: 'MCU', operator: 'EQUAL', valueInput: 'BranchPlant' }],
          maxPageSize: 25,
        },
        resultPath: 'fs_DATABROWSE_F3711.data.gridData.rowset',
      },
      logQaException: {
        name: 'ORCH_LOG_QA_EXCEPTION',
        label: 'Log Overpack / Checkweigher Exception (P3711)',
        mode: 'mutation',
        inputFormat: 'inputs',
        confirmationEvidence: { requiredKeys: ['testId'] },
        confirmTitle: 'Log Quality Exception in JDE?',
        confirmMessage: 'Create a P3711 quality test exception and pulse the line reject diverter?',
        confirmActionLabel: 'Log Exception',
      },
    },
    tags: {
      conveyorScaleWeight: {
        label: 'Inline Checkweigher Net Weight (lb)',
        defaultPath: '[default]Line2/Checkweigher/NetWeight',
        mode: 'read',
        dataType: 'number',
        requireGoodQuality: true,
      },
      plcRejectDiverter: {
        label: 'PLC Reject Diverter Ack',
        defaultPath: '[default]Line2/Checkweigher/DiverterAck',
        mode: 'write',
        dataType: 'boolean',
      },
    },
    signals: {
      lineWeightStream: {
        label: 'Inline Checkweigher Stream (60/min)',
        source: 'gatewayStream',
        key: 'line2.checkweigher.weight',
        targetStateKey: 'lineWeightStream',
        dataType: 'number',
        requireGoodQuality: true,
      },
      dockPortalEpc: {
        label: 'Fixed Dock-Door 4 RFID Portal',
        source: 'gatewayStream',
        key: 'dock4.rfid.epc',
        targetStateKey: 'dockPortalEpc',
        dataType: 'string',
        requireGoodQuality: true,
      },
    },
    derived: {
      openExceptionCount: { $count: 'openExceptions' },
    },
    resources: {
      openExceptions: {
        binding: 'loadLineExceptions',
        params: { BranchPlant: { $state: 'branchPlant' } },
        enabled: { op: 'nonEmpty', value: { $state: 'branchPlant' } },
      },
    },
    initialState: {
      branchPlant: '00030',
      workCenter: 'LINE-02',
      lineWeightStream: '',
      dockPortalEpc: '',
      exceptionNotes: '',
      openExceptions: [],
    },
    initialCard: 'spc-monitor',
    cards: [buildCheckweigherSpcCard()],
  }
}

function buildSupplyChainCafeOneCard(): StackCard {
  return {
    id: 'wo-so-sync',
    title: 'CafeOne WO → SO Impact',
    description:
      'Automatically refreshes when a planner selects a different Work Order row in the parent P48013 CafeOne grid.',
    blocks: [
      {
        kind: 'facts',
        id: 'wo-context-facts',
        title: 'Active Parent Work Order (Live CafeOne Signal)',
        items: [
          { label: 'Parent Work Order (F4801)', value: { $state: 'parentWorkOrder' } },
          { label: 'Selected Sales Order', value: { $state: 'selectedOrder.F4211_DOCO' } },
          {
            label: 'Order Exposure',
            value: { $state: 'selectedOrder.F4211_AEXP' },
            format: 'currency',
          },
        ],
      },
      {
        kind: 'table',
        id: 'impacted-so-table',
        title: 'Impacted Sales Orders (F4211)',
        rowsPath: 'impactedOrders',
        selectStateKey: 'selectedOrder',
        searchable: true,
        emptyMessage: 'Select a Work Order row in P48013 to load linked Sales Orders.',
        columns: [
          { key: 'F4211_DOCO', label: 'Order #', width: 'compact' },
          { key: 'F4211_DCTO', label: 'Type', width: 'compact' },
          { key: 'F4211_LITM', label: 'Item', width: 'compact' },
          { key: 'F4211_PDDJ', label: 'Promise Date', format: 'date' },
          { key: 'F4211_AEXP', label: 'Extended Amount', format: 'currency' },
        ],
      },
      {
        kind: 'decisionBar',
        id: 'slip-decision-bar',
        title: 'Promise Date Sync / CSR Hold Decision',
        policyId: 'scheduleSlipApproval',
        showSla: true,
        visible: { op: 'nonEmpty', value: { $state: 'selectedOrder.F4211_DOCO' } },
      },
      {
        kind: 'attachments',
        id: 'so-mo-notes',
        title: 'Sales Order Notes (GT4201)',
        binding: 'loadImpactedOrders',
        inputs: { WorkOrder: { $state: 'parentWorkOrder' } },
        mediaObject: {
          structure: 'GT4201',
          keyInputs: [
            { $state: 'selectedOrder.F4211_DOCO' },
            { $state: 'selectedOrder.F4211_DCTO' },
          ],
        },
        preview: 'inline',
        emptyMessage: 'Select an impacted Sales Order to inspect GT4201 notes.',
        visible: { op: 'nonEmpty', value: { $state: 'selectedOrder.F4211_DOCO' } },
      },
      {
        kind: 'actions',
        id: 'so-csr-followup',
        visible: { op: 'nonEmpty', value: { $state: 'selectedOrder.F4211_DOCO' } },
        buttons: [
          {
            id: 'btn-email-csr',
            label: 'Email CSR Team',
            variant: 'secondary',
            actions: [
              {
                type: 'sendE1Email',
                formTitle: {
                  $template:
                    'Work Order {{state.parentWorkOrder}} impact on SO {{state.selectedOrder.F4211_DOCO}}',
                },
                parameterizedURL: {
                  $template: 'P4210_W4210E?DOCO={{state.selectedOrder.F4211_DOCO}}',
                },
                showParameterizedURL: true,
              },
            ],
          },
        ],
      },
    ],
  }
}

/** Workflows 2 & 7: CafeOne Live WO-to-SO Sync & External Staging Queue. */
export function buildSupplyChainCafeOneStack(existingIds: ReadonlySet<string>): StackSpec {
  return {
    version: 1,
    meta: {
      id: nextId('ba-supply-chain-cafeone-triage', existingIds),
      title: 'WO-to-SO CafeOne Sync & Staging Review (P48013 → P4210)',
      subtitle:
        'Live CafeOne parent-row signal listener, reactive impacted sales orders, and tiered CSR approval',
      description:
        'Live BI-to-Action & external vendor staging portal workflow. Reacts live to parent P48013 grid clicks without iframe reload and reviews staged external portal updates with approval tiers.',
      targets: ['e1'],
    },
    orchestrations: {
      loadImpactedOrders: {
        name: 'ORCH_GET_WO_IMPACTED_SO',
        label: 'Load Impacted Sales Orders (F4211)',
        mode: 'query',
        inputFormat: 'inputs',
        dataService: {
          targetName: 'F4211',
          targetType: 'table',
          returnControlIDs:
            'F4211.DOCO|F4211.DCTO|F4211.KCOO|F4211.LNID|F4211.LITM|F4211.MCU|F4211.PDDJ|F4211.AEXP|F4211.NXTR|F4211.LTTR|F4211.RORN',
          queryConditions: [{ field: 'RORN', operator: 'EQUAL', valueInput: 'WorkOrder' }],
          maxPageSize: 25,
        },
        resultPath: 'fs_DATABROWSE_F4211.data.gridData.rowset',
      },
      syncPromiseDate: {
        name: 'ORCH_SYNC_SO_PROMISE_DATE',
        label: 'Sync Sales Order Promise Date (P4210)',
        mode: 'mutation',
        inputFormat: 'inputs',
        confirmationEvidence: { expectFields: { updated: true } },
        confirmTitle: 'Update Sales Order Promise Dates?',
        confirmMessage:
          'Propagate the revised work order completion date to impacted P4210 orders?',
        confirmActionLabel: 'Sync Promise Dates',
      },
      holdForCsrReview: {
        name: 'ORCH_HOLD_SO_CSR_REVIEW',
        label: 'Place Sales Order on CSR Review Hold (P42070)',
        mode: 'mutation',
        inputFormat: 'inputs',
        confirmationEvidence: { requiredKeys: ['holdCode'] },
        confirmTitle: 'Hold Order for CSR Outreach?',
        confirmMessage: 'Place the selected order on CSR hold and log escalation rationale?',
        confirmActionLabel: 'Place Hold',
      },
    },
    cafeOneParams: {
      parentWorkOrder: 'F4801_DOCO',
    },
    signals: {
      parentWorkOrder: {
        label: 'Parent P48013 Work Order (CafeOne Live)',
        source: 'cafeone',
        key: 'F4801_DOCO',
        targetStateKey: 'parentWorkOrder',
        dataType: 'string',
      },
    },
    resources: {
      impactedOrders: {
        binding: 'loadImpactedOrders',
        params: { WorkOrder: { $state: 'parentWorkOrder' } },
        enabled: { op: 'nonEmpty', value: { $state: 'parentWorkOrder' } },
      },
    },
    approvals: {
      scheduleSlipApproval: {
        label: 'Schedule Slip Authorization',
        amountExpr: { $state: 'selectedOrder.F4211_AEXP' },
        tiers: [
          {
            id: 'cs-lead',
            label: 'Customer Service Lead',
            maxAmount: 15000,
            role: 'CS_LEAD',
            slaHours: 8,
            escalateToRole: 'VP_OPS',
          },
          {
            id: 'vp-ops',
            label: 'VP Operations',
            role: 'VP_OPS',
            slaHours: 16,
          },
        ],
        approveBinding: 'syncPromiseDate',
        approveInputs: {
          WorkOrder: { $state: 'parentWorkOrder' },
          SalesOrder: { $state: 'selectedOrder.F4211_DOCO' },
          Reason: { $state: 'slipDecisionReason' },
        },
        rejectBinding: 'holdForCsrReview',
        rejectInputs: {
          SalesOrder: { $state: 'selectedOrder.F4211_DOCO' },
          Reason: { $state: 'slipDecisionReason' },
        },
        reasonStateKey: 'slipDecisionReason',
        requireReasonOnReject: true,
      },
    },
    initialState: {
      parentWorkOrder: '',
      impactedOrders: [],
      selectedOrder: undefined,
      slipDecisionReason: '',
    },
    initialCard: 'wo-so-sync',
    cards: [buildSupplyChainCafeOneCard()],
  }
}
