import { createUniqueId, type StackCard, type StackSpec } from '@tamesystems/rondo-stacks/core'

// Reference JD Edwards Business Analyst Lighthouse templates specified in Gherkin in
// `docs/BA_WORKFLOWS.md`.

function nextId(base: string, existingIds: ReadonlySet<string>): string {
  return createUniqueId('', base, existingIds)
}

// ---------------------------------------------------------------------------
// 1. Customer Onboarding Wizard (P01012 + P03013)
// ---------------------------------------------------------------------------

function buildOnboardingDuplicateCard(): StackCard {
  return {
    id: 'duplicate-check',
    title: '1. Duplicate Check',
    description: 'Search F0101 by Alpha Name or Tax ID before creating a new customer record.',
    blocks: [
      {
        kind: 'section',
        id: 'sec-dup-search',
        title: 'Check existing Address Book accounts',
        step: 1,
        blocks: [
          {
            kind: 'form',
            id: 'dup-check-form',
            columns: 2,
            fields: [
              {
                id: 'f-alpha-name',
                kind: 'text',
                label: 'Customer Legal Name',
                stateKey: 'alphaName',
                placeholder: 'e.g. Midwest Steel Fabricators Inc.',
                required: true,
              },
              {
                id: 'f-tax-id',
                kind: 'text',
                label: 'Tax ID / EIN',
                stateKey: 'taxId',
                placeholder: 'e.g. 36-4120981',
                required: true,
              },
            ],
            actions: [
              {
                id: 'btn-check-duplicates',
                label: 'Check Existing Accounts',
                variant: 'primary',
                actions: [
                  {
                    type: 'callOrchestration',
                    binding: 'checkDuplicates',
                    inputs: {
                      AlphaName: { $state: 'alphaName' },
                      TaxId: { $state: 'taxId' },
                    },
                    targetStateKey: 'duplicateMatches',
                  },
                ],
              },
              {
                id: 'btn-continue-setup',
                label: 'Continue to Account Setup',
                variant: 'secondary',
                disabled: {
                  op: 'or',
                  clauses: [
                    { op: 'empty', value: { $state: 'alphaName' } },
                    { op: 'empty', value: { $state: 'taxId' } },
                  ],
                },
                actions: [{ type: 'navigate', cardId: 'account-setup' }],
              },
            ],
          },
        ],
      },
      {
        kind: 'table',
        id: 'dup-results-table',
        title: 'Possible Existing F0101 Matches',
        rowsPath: 'duplicateMatches',
        emptyMessage: 'No duplicate Address Book records found. Proceed to Account Setup.',
        columns: [
          { key: 'F0101_AN8', label: 'Address Number', width: 'compact' },
          { key: 'F0101_ALPH', label: 'Alpha Name', width: 'wide' },
          { key: 'F0101_TAX', label: 'Tax ID', width: 'compact' },
          { key: 'F0101_AT1', label: 'Search Type', width: 'compact' },
        ],
        rowActionLabel: 'Open in P01012',
        rowActions: [
          {
            type: 'openE1App',
            appId: 'P01012',
            formId: 'W01012B',
            params: { AN8: { $item: 'F0101_AN8' } },
          },
        ],
      },
    ],
  }
}

function buildOnboardingSetupCard(): StackCard {
  return {
    id: 'account-setup',
    title: '2. Account & Credit Setup',
    description: 'Standardize Address Book and Customer Master (P03013) defaults in one screen.',
    guard: {
      allow: {
        op: 'and',
        clauses: [
          { op: 'nonEmpty', value: { $state: 'alphaName' } },
          { op: 'nonEmpty', value: { $state: 'taxId' } },
        ],
      },
      message: 'Enter Customer Legal Name and Tax ID on Step 1 before continuing.',
    },
    blocks: [
      {
        kind: 'form',
        id: 'customer-setup-form',
        columns: 2,
        fields: [
          {
            id: 'f-search-type',
            kind: 'select',
            label: 'Search Type (01/ST)',
            stateKey: 'searchType',
            udc: { sy: '01', rt: 'ST' },
            options: [
              { value: 'C', label: 'C — Customer' },
              { value: 'CB', label: 'CB — Customer & Billing' },
            ],
            required: true,
          },
          {
            id: 'f-branch-plant',
            kind: 'text',
            label: 'Default Branch / Plant',
            stateKey: 'branchPlant',
            required: true,
          },
          {
            id: 'f-credit-limit',
            kind: 'number',
            label: 'Credit Limit (USD)',
            stateKey: 'creditLimit',
            min: 0,
            step: 500,
            required: true,
          },
          {
            id: 'f-credit-msg',
            kind: 'select',
            label: 'Credit Message (00/CM)',
            stateKey: 'creditMessage',
            udc: { sy: '00', rt: 'CM' },
            options: [
              { value: '1', label: '1 — Approved Credit' },
              { value: '2', label: '2 — Credit Review Required' },
            ],
            required: true,
          },
          {
            id: 'f-payment-terms',
            kind: 'select',
            label: 'Payment Terms',
            stateKey: 'paymentTerms',
            options: [
              { value: 'N30', label: 'Net 30 Days' },
              { value: 'N45', label: 'Net 45 Days' },
              { value: 'CIA', label: 'Cash In Advance' },
            ],
            required: true,
          },
          {
            id: 'f-currency',
            kind: 'select',
            label: 'Billing Currency',
            stateKey: 'currencyCode',
            options: [
              { value: 'USD', label: 'USD — US Dollar' },
              { value: 'CAD', label: 'CAD — Canadian Dollar' },
              { value: 'EUR', label: 'EUR — Euro' },
            ],
            required: true,
          },
          {
            id: 'f-contact-email',
            kind: 'text',
            label: 'Credit & Billing Contact Email',
            stateKey: 'contactEmail',
            placeholder: 'ap@customer.example.com',
            colSpan: 2,
          },
        ],
        validations: [
          {
            id: 'v-credit-nonneg',
            fieldKey: 'creditLimit',
            when: { op: 'lt', left: { $state: 'creditLimit' }, right: 0 },
            message: 'Credit Limit cannot be negative.',
          },
        ],
        actions: [
          {
            id: 'btn-back-dup',
            label: 'Back to Duplicate Check',
            variant: 'ghost',
            actions: [{ type: 'navigate', cardId: 'duplicate-check' }],
          },
          {
            id: 'btn-to-review',
            label: 'Review & Create',
            variant: 'primary',
            actions: [{ type: 'navigate', cardId: 'review-create' }],
          },
        ],
      },
      {
        kind: 'attachments',
        id: 'customer-w9-upload',
        title: 'W-9 & Signed Credit Application (GT0101)',
        binding: 'checkDuplicates',
        inputs: { AlphaName: { $state: 'alphaName' }, TaxId: { $state: 'taxId' } },
        uploadBinding: 'uploadW9Document',
        acceptedFileTypes: ['.pdf', '.png', '.jpg'],
        maxFileSizeMb: 5,
        emptyMessage: 'Attach a signed W-9 or customer credit application PDF before onboarding.',
      },
    ],
  }
}

function buildOnboardingReviewCard(): StackCard {
  return {
    id: 'review-create',
    title: '3. Review & Create',
    description: 'Confirm consolidated P01012 + P03013 onboarding payload before writing to JDE.',
    blocks: [
      {
        kind: 'facts',
        id: 'customer-review-facts',
        title: 'Onboarding Summary',
        items: [
          { label: 'Legal Name', value: { $state: 'alphaName' } },
          { label: 'Tax ID / EIN', value: { $state: 'taxId' } },
          { label: 'Search Type', value: { $state: 'searchType' } },
          { label: 'Branch / Plant', value: { $state: 'branchPlant' } },
          { label: 'Credit Limit', value: { $state: 'creditLimit' }, format: 'currency' },
          { label: 'Payment Terms', value: { $state: 'paymentTerms' } },
          { label: 'Currency', value: { $state: 'currencyCode' } },
          { label: 'Created AN8', value: { $state: 'createdAddressNumber' } },
        ],
      },
      {
        kind: 'actions',
        id: 'customer-review-actions',
        buttons: [
          {
            id: 'btn-create-customer',
            label: 'Create Customer in JDE',
            variant: 'primary',
            actions: [
              {
                type: 'runTransaction',
                transactionId: 'onboardCustomer',
                confirm: true,
                onFailure: [
                  {
                    type: 'callOrchestration',
                    binding: 'checkDuplicates',
                    inputs: {
                      AlphaName: { $state: 'alphaName' },
                      TaxId: { $state: 'taxId' },
                    },
                    targetStateKey: 'duplicateMatches',
                  },
                ],
              },
            ],
          },
          {
            id: 'btn-email-credit',
            label: 'Email Credit Team',
            variant: 'secondary',
            disabled: { op: 'empty', value: { $state: 'createdAddressNumber' } },
            actions: [
              {
                type: 'sendE1Email',
                formTitle: {
                  $template:
                    'New Customer Onboarded: {{state.alphaName}} (AN8 {{state.createdAddressNumber}})',
                },
                parameterizedURL: {
                  $template: 'P03013_W03013B?AN8={{state.createdAddressNumber}}',
                },
                recipients: { $state: 'contactEmail' },
                showParameterizedURL: true,
              },
            ],
          },
          {
            id: 'btn-open-p03013',
            label: 'Open in P03013',
            variant: 'ghost',
            disabled: { op: 'empty', value: { $state: 'createdAddressNumber' } },
            actions: [
              {
                type: 'openE1App',
                appId: 'P03013',
                formId: 'W03013B',
                params: { AN8: { $state: 'createdAddressNumber' } },
              },
            ],
          },
        ],
      },
    ],
  }
}

/** Reference Customer Onboarding Wizard (P01012 + P03013). */
export function buildCustomerOnboardingStack(existingIds: ReadonlySet<string>): StackSpec {
  return {
    version: 1,
    meta: {
      id: nextId('ba-customer-onboarding', existingIds),
      title: 'Customer Onboarding Wizard (P01012 + P03013)',
      subtitle: 'Duplicate check, UDC-validated AR credit setup, and single-button JDE creation',
      description:
        'Replaces 4–6 manual JDE screens (Address Book, Customer Master, Credit Limits, Billing) with a 3-step guided wizard with duplicate checks and durable Saga recovery.',
      targets: ['e1'],
    },
    orchestrations: {
      checkDuplicates: {
        name: 'ORCH_CHECK_CUSTOMER_DUPLICATE',
        label: 'Check Duplicate F0101 Accounts',
        mode: 'query',
        inputFormat: 'inputs',
        resultPath: 'ServiceRequest1.fs_DATABROWSE_F0101.data.gridData.rowset',
      },
      createCustomer: {
        name: 'ORCH_CREATE_CUSTOMER',
        label: 'Create Address Book & Customer Master',
        mode: 'mutation',
        inputFormat: 'inputs',
        resultPath: 'addressNumber',
        confirmationEvidence: { requiredKeys: ['addressNumber'] },
        confirmTitle: 'Create customer in EnterpriseOne?',
        confirmMessage: 'Create Address Book (P01012) and Customer Master (P03013) records in JDE?',
        confirmActionLabel: 'Create Customer',
        reconcileBinding: {
          bindingKey: 'checkDuplicates',
          inputs: { AlphaName: { $state: 'alphaName' }, TaxId: { $state: 'taxId' } },
          summaryTemplate:
            'Check F0101 duplicate search for {{state.alphaName}} ({{state.taxId}}).',
          targetStateKey: 'duplicateMatches',
        },
      },
      setupCustomerCredit: {
        name: 'ORCH_SETUP_CUSTOMER_CREDIT',
        label: 'Configure Customer Master Credit & Billing (P03013)',
        mode: 'mutation',
        inputFormat: 'inputs',
        confirmationEvidence: { expectFields: { creditConfigured: true } },
        confirmTitle: 'Configure customer credit?',
        confirmMessage: 'Save Customer Master (P03013) credit and billing defaults in JDE?',
      },
      uploadW9Document: {
        name: 'ORCH_UPLOAD_CUSTOMER_W9',
        label: 'Upload W-9 / Credit Document (GT0101)',
        mode: 'mutation',
        inputFormat: 'inputs',
        confirmationEvidence: { expectFields: { fileUploaded: true } },
      },
    },
    transactions: {
      onboardCustomer: {
        label: 'Onboard Customer (P01012 → P03013)',
        description:
          'Creates Address Book AN8 first, then configures Customer Master credit limits using $step.createAddressBook.addressNumber so failures resume cleanly at Step 2 without duplicate AN8s.',
        confirmTitle: 'Onboard customer in EnterpriseOne?',
        confirmMessage:
          'Create Address Book (P01012) and configure Customer Master (P03013) in JDE?',
        confirmActionLabel: 'Create Customer',
        steps: [
          {
            id: 'createAddressBook',
            label: 'Create Address Book (P01012)',
            kind: 'orchestration',
            binding: 'createCustomer',
            targetStateKey: 'createdAddressNumber',
            inputs: {
              AlphaName: { $state: 'alphaName' },
              TaxId: { $state: 'taxId' },
              SearchType: { $state: 'searchType' },
              BranchPlant: { $state: 'branchPlant' },
            },
          },
          {
            id: 'setupCustomerCredit',
            label: 'Setup AR Credit & Billing (P03013)',
            kind: 'orchestration',
            binding: 'setupCustomerCredit',
            inputs: {
              AddressNumber: { $step: 'createAddressBook.addressNumber' },
              CreditLimit: { $state: 'creditLimit' },
              CreditMessage: { $state: 'creditMessage' },
              PaymentTerms: { $state: 'paymentTerms' },
              CurrencyCode: { $state: 'currencyCode' },
              ContactEmail: { $state: 'contactEmail' },
            },
          },
        ],
      },
    },
    initialState: {
      alphaName: '',
      taxId: '',
      searchType: 'C',
      branchPlant: '00030',
      creditLimit: 25000,
      creditMessage: '1',
      paymentTerms: 'N30',
      currencyCode: 'USD',
      contactEmail: '',
      duplicateMatches: [],
      createdAddressNumber: '',
    },
    initialCard: 'duplicate-check',
    cards: [
      buildOnboardingDuplicateCard(),
      buildOnboardingSetupCard(),
      buildOnboardingReviewCard(),
    ],
  }
}

// ---------------------------------------------------------------------------
// 2. Equipment Inspection & Maintenance WO (P1201 + P13714)
// ---------------------------------------------------------------------------

function buildCamInspectionActions(): Extract<
  StackCard['blocks'][number],
  { kind: 'form' }
>['actions'] {
  return [
    {
      id: 'btn-lookup-asset',
      label: 'Lookup Asset',
      variant: 'secondary',
      disabled: { op: 'empty', value: { $state: 'assetNumber' } },
      actions: [
        {
          type: 'callOrchestration',
          binding: 'lookupAsset',
          inputs: { AssetNumber: { $state: 'assetNumber' } },
          targetStateKey: 'assetRows',
        },
      ],
    },
    {
      id: 'btn-create-wo',
      label: 'Create Maintenance WO',
      variant: 'primary',
      actions: [
        {
          type: 'runTransaction',
          transactionId: 'logInspectionWithPhotos',
          confirm: true,
          onFailure: [
            {
              type: 'callOrchestration',
              binding: 'lookupAsset',
              inputs: { AssetNumber: { $state: 'assetNumber' } },
              targetStateKey: 'assetRows',
            },
          ],
        },
      ],
    },
  ]
}

function buildCamInspectionForm(): StackCard['blocks'][number] {
  return {
    kind: 'form',
    id: 'cam-inspection-form',
    columns: 2,
    fields: [
      {
        id: 'f-asset-scan',
        kind: 'scan',
        label: 'Scan Equipment Asset Tag',
        stateKey: 'scanInput',
        placeholder: 'Scan EQ-* asset tag or enter Asset Number',
        hint: 'Prefix EQ- routes to Asset Number and loads live F1201 equipment details.',
        colSpan: 2,
        clearOnScan: true,
        scanRules: [
          {
            id: 'r-asset-eq',
            label: 'Equipment Tag',
            tone: 'info',
            prefix: 'EQ-',
            stripPrefix: true,
            targetStateKey: 'assetNumber',
          },
          {
            id: 'r-asset-any',
            label: 'Asset ID',
            tone: 'success',
            pattern: '^.+$',
            targetStateKey: 'assetNumber',
          },
        ],
        onScan: [
          {
            type: 'callOrchestration',
            binding: 'lookupAsset',
            inputs: { AssetNumber: { $state: 'assetNumber' } },
            targetStateKey: 'assetRows',
          },
        ],
      },
      {
        id: 'f-asset-num',
        kind: 'text',
        label: 'Asset Number (NUMB)',
        stateKey: 'assetNumber',
        required: true,
      },
      {
        id: 'f-meter-hours',
        kind: 'quantity',
        label: 'Current Meter Reading',
        stateKey: 'meterHours',
        unit: 'HR',
        min: 0,
        step: 1,
        required: true,
      },
      {
        id: 'f-wo-priority',
        kind: 'select',
        label: 'Work Order Priority (00/PR)',
        stateKey: 'woPriority',
        udc: { sy: '00', rt: 'PR' },
        options: [
          { value: '1', label: '1 — Emergency / Safety Stop' },
          { value: '2', label: '2 — High / Production Impact' },
          { value: '3', label: '3 — Routine Preventive' },
        ],
        required: true,
      },
      {
        id: 'f-equip-status',
        kind: 'select',
        label: 'Equipment Condition (12/ES)',
        stateKey: 'equipmentStatus',
        udc: { sy: '12', rt: 'ES' },
        options: [
          { value: 'OP', label: 'OP — Operational' },
          { value: 'RP', label: 'RP — Needs Repair' },
          { value: 'DN', label: 'DN — Down / Tagged Out' },
        ],
        required: true,
      },
      {
        id: 'f-fault-desc',
        kind: 'textarea',
        label: 'Inspection Findings / Fault Description',
        stateKey: 'faultDescription',
        placeholder: 'Describe vibration, hydraulic leak, belt wear, or safety observation.',
        rows: 3,
        colSpan: 2,
        required: true,
      },
      {
        id: 'f-site-gps',
        kind: 'location',
        label: 'Inspection Site GPS',
        stateKey: 'gpsCoords',
        geofence: {
          latitude: 39.9612,
          longitude: -82.9988,
          radiusMeters: 2500,
          label: 'Plant / Quarry Yard',
        },
      },
      {
        id: 'f-inspector-sig',
        kind: 'signature',
        label: 'Technician Sign-Off',
        stateKey: 'technicianSignature',
        required: true,
      },
    ],
    actions: buildCamInspectionActions(),
  }
}

function buildCamInspectionCard(): StackCard {
  return {
    id: 'inspect',
    title: 'Inspect & Log WO',
    description: 'Scan equipment tag, capture field evidence, and submit to P13714.',
    blocks: [
      buildCamInspectionForm(),
      {
        kind: 'table',
        id: 'asset-summary-table',
        title: 'Matched Asset Master (F1201)',
        rowsPath: 'assetRows',
        emptyMessage: 'Scan an asset tag or tap Lookup Asset to verify equipment details.',
        mobileCardTemplate: {
          titleKey: 'F1201_DL01',
          subtitleKey: 'F1201_ASID',
          badgeKey: 'F1201_EQST',
          metricKey: 'F1201_NUMB',
        },
        columns: [
          { key: 'F1201_NUMB', label: 'Asset #', width: 'compact' },
          { key: 'F1201_ASID', label: 'Serial / Unit', width: 'compact' },
          { key: 'F1201_DL01', label: 'Description', width: 'wide' },
          { key: 'F1201_EQST', label: 'Status', width: 'compact' },
        ],
        rowActionLabel: 'Select Asset',
        rowActions: [{ type: 'setState', key: 'assetNumber', value: { $item: 'F1201_NUMB' } }],
      },
      {
        kind: 'attachments',
        id: 'asset-mo-notes',
        title: 'Equipment Inspection Notes (GT1201)',
        binding: 'loadAssetNotes',
        inputs: { AssetNumber: { $state: 'assetNumber' } },
        mediaObject: {
          structure: 'GT1201',
          keyInputs: [{ $state: 'assetNumber' }],
        },
        preview: 'inline',
        autoLoad: true,
        addBinding: 'addAssetNote',
        uploadBinding: 'uploadDefectPhoto',
        acceptedFileTypes: ['.jpg', '.jpeg', '.png', '.pdf'],
        maxFileSizeMb: 5,
        emptyMessage: 'No inspection notes or defect photos recorded yet for this equipment asset.',
        visible: { op: 'nonEmpty', value: { $state: 'assetNumber' } },
      },
    ],
  }
}

/** Reference Equipment Inspection & Maintenance WO (P1201 + P13714). */
export function buildCamEquipmentInspectionStack(existingIds: ReadonlySet<string>): StackSpec {
  return {
    version: 1,
    meta: {
      id: nextId('ba-cam-equipment-inspection', existingIds),
      title: 'Equipment Inspection & Maintenance WO (CAM)',
      subtitle: 'Scan asset tag, record meter hours, GPS & signature, and log a P13714 work order',
      description:
        'Reliability-centered plant and field maintenance inspection workflow with offline photo outbox and meter capture. Runs on E1 Classic Pages, Android, and iOS.',
      targets: ['e1', 'android', 'ios'],
    },
    orchestrations: {
      lookupAsset: {
        name: 'ORCH_GET_ASSET_DETAIL',
        label: 'Lookup Asset Master (F1201)',
        mode: 'query',
        inputFormat: 'inputs',
        resultPath: 'ServiceRequest1.fs_DATABROWSE_F1201.data.gridData.rowset',
      },
      checkRecentWo: {
        name: 'ORCH_GET_ASSET_WORK_ORDERS',
        label: 'Check Open Equipment Work Orders (F4801)',
        mode: 'query',
        inputFormat: 'inputs',
        resultPath: 'ServiceRequest1.fs_DATABROWSE_F4801.data.gridData.rowset',
      },
      createMaintenanceWo: {
        name: 'ORCH_CREATE_CAM_WO',
        label: 'Create Equipment Maintenance Work Order (P13714)',
        mode: 'mutation',
        inputFormat: 'inputs',
        offlineQueueable: true,
        resultPath: 'workOrderNumber',
        confirmationEvidence: { requiredKeys: ['workOrderNumber'] },
        confirmTitle: 'Create maintenance work order?',
        confirmMessage: 'Log meter reading and create an Equipment Work Order (P13714) in JDE?',
        confirmActionLabel: 'Create Work Order',
        reconcileBinding: {
          bindingKey: 'checkRecentWo',
          inputs: { AssetNumber: { $state: 'assetNumber' } },
          summaryTemplate:
            'Verify recent open Work Orders in F4801 for Asset {{state.assetNumber}}.',
        },
      },
      loadAssetNotes: {
        name: 'ORCH_GET_ASSET_NOTES',
        label: 'Load Asset Media Object Notes (GT1201)',
        mode: 'query',
        inputFormat: 'inputs',
      },
      addAssetNote: {
        name: 'ORCH_ADD_ASSET_NOTE',
        label: 'Add Asset Inspection Note (GT1201)',
        mode: 'mutation',
        inputFormat: 'inputs',
        confirmationEvidence: { expectFields: { addTextStatus: 'Success' } },
        confirmTitle: 'Save inspection note?',
        confirmMessage: 'Append this inspection note to Asset Media Objects (F00165)?',
      },
      uploadDefectPhoto: {
        name: 'ORCH_UPLOAD_DEFECT_PHOTO',
        label: 'Upload Equipment Defect Photo (GT4801)',
        mode: 'mutation',
        inputFormat: 'inputs',
        confirmationEvidence: { expectFields: { fileUploaded: true } },
      },
    },
    transactions: {
      logInspectionWithPhotos: {
        label: 'Log Inspection WO & Attach Defect Photos',
        description:
          'Creates P13714 Equipment Work Order and attaches staged defect photos to GT4801 using $step.createWo.workOrderNumber — fully queueable offline.',
        offlineQueueable: true,
        confirmTitle: 'Create maintenance work order?',
        confirmMessage:
          'Log meter reading, create Equipment Work Order (P13714), and upload defect photos to JDE?',
        confirmActionLabel: 'Create Work Order',
        steps: [
          {
            id: 'createWo',
            label: 'Create Equipment WO (P13714)',
            kind: 'orchestration',
            binding: 'createMaintenanceWo',
            targetStateKey: 'createdWoNumber',
            inputs: {
              AssetNumber: { $state: 'assetNumber' },
              MeterHours: { $state: 'meterHours' },
              Priority: { $state: 'woPriority' },
              EquipmentStatus: { $state: 'equipmentStatus' },
              FaultDescription: { $state: 'faultDescription' },
              GpsCoordinates: { $state: 'gpsCoords' },
              TechnicianSignature: { $state: 'technicianSignature' },
            },
          },
          {
            id: 'attachDefectPhotos',
            label: 'Upload Defect Photos (GT4801)',
            kind: 'mediaUpload',
            structure: 'GT4801',
            keyInputs: [{ $step: 'createWo.workOrderNumber' }],
            filesStateKey: 'defectPhotos',
          },
        ],
      },
    },
    initialState: {
      scanInput: '',
      assetNumber: '',
      meterHours: '',
      woPriority: '2',
      equipmentStatus: 'RP',
      faultDescription: '',
      gpsCoords: '',
      technicianSignature: '',
      defectPhotos: [],
      assetRows: [],
      createdWoNumber: '',
    },
    initialCard: 'inspect',
    cards: [buildCamInspectionCard()],
  }
}

// ---------------------------------------------------------------------------
// 3. AP 3-Way Match Exception & Voucher Approval (P0411 + P43081)
// ---------------------------------------------------------------------------

function buildApQueueCard(): StackCard {
  return {
    id: 'ap-queue',
    title: 'AP Exceptions',
    description: 'Cross-filter mismatched vouchers by variance reason and approve or escalate.',
    blocks: [
      {
        kind: 'metrics',
        id: 'ap-kpis',
        items: [
          {
            id: 'm-open-exc',
            label: 'Open Exceptions',
            rowsPath: 'vouchers',
            aggregate: 'count',
            format: 'number',
            warningThreshold: 5,
            criticalThreshold: 12,
            thresholdDirection: 'above',
          },
          {
            id: 'm-at-risk',
            label: 'Total Variance Amount',
            rowsPath: 'vouchers',
            aggregate: 'sum',
            fieldKey: 'VARIANCE_AMOUNT',
            format: 'currency',
          },
          {
            id: 'm-over-tol',
            label: 'Over $5,000 Tolerance',
            rowsPath: 'vouchers',
            aggregate: 'count',
            where: { op: 'gt', left: { $item: 'F0411_AG' }, right: 5000 },
            warningThreshold: 1,
            criticalThreshold: 3,
            thresholdDirection: 'above',
          },
        ],
      },
      {
        kind: 'split',
        id: 'ap-split',
        ratio: 'wideLeft',
        left: [
          {
            kind: 'table',
            id: 'ap-exceptions-table',
            title: '3-Way Match Exception Queue (F0411)',
            rowsPath: 'vouchers',
            filterField: 'VARIANCE_REASON',
            filterStateKey: 'reasonFilter',
            filterLabel: 'Exception Reason',
            selectStateKey: 'selectedVoucher',
            searchable: true,
            sortable: true,
            exportable: true,
            columns: [
              { key: 'F0411_DOC', label: 'Voucher #', width: 'compact' },
              { key: 'SUPPLIER_NAME', label: 'Supplier', width: 'wide' },
              { key: 'F0411_PO', label: 'PO #', width: 'compact' },
              {
                key: 'VARIANCE_REASON',
                label: 'Exception',
                width: 'compact',
                toneMap: {
                  'Price Variance': 'warning',
                  'Qty Variance': 'danger',
                  'Missing Receipt': 'info',
                },
              },
              { key: 'VARIANCE_AMOUNT', label: 'Variance', format: 'currency', summary: 'sum' },
              { key: 'F0411_AG', label: 'Gross Amount', format: 'currency', summary: 'sum' },
            ],
            rowRules: [
              {
                id: 'rr-high-var',
                when: { op: 'gt', left: { $item: 'F0411_AG' }, right: 5000 },
                tone: 'danger',
                label: 'Exceeds $5,000 AP tolerance',
              },
            ],
            rowActionLabel: 'Review',
            rowActions: [{ type: 'navigate', cardId: 'voucher-review', presentation: 'drawer' }],
            bulkAction: {
              label: 'Approve Selected Vouchers',
              binding: 'decideVoucher',
              approvalPolicyId: 'voucherApproval',
              approvalAmountExpr: { $item: 'F0411_AG' },
              approvalRequesterExpr: { $item: 'F0411_TORG' },
              confirm: true,
              inputs: {
                VoucherNumber: { $item: 'F0411_DOC' },
                RequesterUserId: { $item: 'F0411_TORG' },
                Decision: 'APPROVE',
                DecisionNote: 'Bulk approved within AP tolerance',
              },
            },
          },
        ],
        right: [
          {
            kind: 'chart',
            id: 'ap-reason-chart',
            title: 'Exposure by Exception Reason',
            chartType: 'horizontalBar',
            rowsPath: 'vouchers',
            labelKey: 'VARIANCE_REASON',
            valueKey: 'F0411_AG',
            aggregate: 'sum',
            format: 'currency',
            filterStateKey: 'reasonFilter',
          },
        ],
      },
      {
        kind: 'decisionBar',
        id: 'voucher-decision-bar',
        title: 'Tiered Approval Decision (P43081 / P0411)',
        policyId: 'voucherApproval',
        submittedAtExpr: { $state: 'selectedVoucher.SUBMITTED_AT' },
        showSla: true,
        visible: { op: 'nonEmpty', value: { $state: 'selectedVoucher.F0411_DOC' } },
      },
    ],
  }
}

function buildApReviewDrawerCard(): StackCard {
  return {
    id: 'voucher-review',
    title: 'Voucher Review',
    description: 'Inspect Media Object invoice notes, approve/reject, or escalate to Buyer.',
    blocks: [
      {
        kind: 'facts',
        id: 'voucher-facts',
        title: 'Voucher Exception Summary',
        items: [
          { label: 'Voucher Number', value: { $state: 'selectedVoucher.F0411_DOC' } },
          { label: 'Supplier', value: { $state: 'selectedVoucher.SUPPLIER_NAME' } },
          { label: 'Purchase Order', value: { $state: 'selectedVoucher.F0411_PO' } },
          { label: 'Exception Reason', value: { $state: 'selectedVoucher.VARIANCE_REASON' } },
          {
            label: 'Gross Amount',
            value: { $state: 'selectedVoucher.F0411_AG' },
            format: 'currency',
          },
        ],
      },
      {
        kind: 'attachments',
        id: 'voucher-mo',
        title: 'Invoice Attachments & Notes (GT0411)',
        binding: 'loadVoucherNotes',
        inputs: { VoucherNumber: { $state: 'selectedVoucher.F0411_DOC' } },
        mediaObject: {
          structure: 'GT0411',
          keyInputs: [{ $state: 'selectedVoucher.F0411_DOC' }],
        },
        preview: 'split',
        autoLoad: true,
        addBinding: 'addVoucherNote',
        emptyMessage: 'No AP Media Object notes attached yet.',
      },
      {
        kind: 'actions',
        id: 'voucher-followup-actions',
        buttons: [
          {
            id: 'btn-hold-voucher',
            label: 'Place Pay Hold',
            variant: 'secondary',
            actions: [
              {
                type: 'callOrchestration',
                binding: 'decideVoucher',
                confirm: true,
                inputs: {
                  VoucherNumber: { $state: 'selectedVoucher.F0411_DOC' },
                  Decision: 'HOLD',
                  DecisionNote: { $state: 'decisionNote' },
                },
                onFailure: [
                  {
                    type: 'callOrchestration',
                    binding: 'loadApExceptions',
                    inputs: { Company: { $state: 'companyCode' } },
                    targetStateKey: 'vouchers',
                  },
                ],
              },
            ],
          },
          {
            id: 'btn-escalate-buyer',
            label: 'Escalate to Buyer',
            variant: 'secondary',
            actions: [
              {
                type: 'sendE1Email',
                formTitle: {
                  $template:
                    'AP Match Exception: Voucher {{state.selectedVoucher.F0411_DOC}} (PO {{state.selectedVoucher.F0411_PO}})',
                },
                parameterizedURL: {
                  $template: 'P0411_W0411G?DOC={{state.selectedVoucher.F0411_DOC}}',
                },
                recipients: { $state: 'selectedVoucher.BUYER_EMAIL' },
                showParameterizedURL: true,
              },
            ],
          },
          {
            id: 'btn-open-p0411',
            label: 'Open in P0411',
            variant: 'ghost',
            actions: [
              {
                type: 'openE1App',
                appId: 'P0411',
                formId: 'W0411G',
                params: { DOC: { $state: 'selectedVoucher.F0411_DOC' } },
              },
            ],
          },
        ],
      },
    ],
  }
}

/** Reference AP 3-Way Match Exception Workbench (P0411). */
export function buildApVoucherExceptionsStack(existingIds: ReadonlySet<string>): StackSpec {
  return {
    version: 1,
    meta: {
      id: nextId('ba-ap-voucher-exceptions', existingIds),
      title: 'AP 3-Way Match Exception & Voucher Approval',
      subtitle: 'Triage mismatched vouchers, inspect GT0411 notes, approve, or escalate to buyers',
      description:
        'Replaces email-driven AP voucher exception tracking with a cross-filtered queue, inline invoice PDF preview, and tiered approval drawer.',
      targets: ['e1'],
    },
    orchestrations: {
      loadApExceptions: {
        name: 'ORCH_GET_AP_EXCEPTIONS',
        label: 'Load AP Match Exceptions (F0411)',
        mode: 'query',
        inputFormat: 'inputs',
        resultPath: 'ServiceRequest1.fs_DATABROWSE_F0411.data.gridData.rowset',
      },
      decideVoucher: {
        name: 'ORCH_AP_VOUCHER_DECISION',
        label: 'Approve or Hold AP Voucher (P0411 / P43081)',
        mode: 'mutation',
        inputFormat: 'inputs',
        confirmationEvidence: { expectFields: { decisionRecorded: true } },
        confirmTitle: 'Submit AP voucher decision?',
        confirmMessage: 'Update pay status and approval audit record for this voucher in JDE?',
        confirmActionLabel: 'Submit Decision',
        reconcileBinding: {
          bindingKey: 'loadApExceptions',
          inputs: { Company: { $state: 'companyCode' } },
          summaryTemplate:
            'Reload F0411 exception queue to verify voucher {{state.selectedVoucher.F0411_DOC}}.',
          targetStateKey: 'vouchers',
        },
      },
      loadVoucherNotes: {
        name: 'ORCH_GET_VOUCHER_NOTES',
        label: 'Load Voucher Media Objects (GT0411)',
        mode: 'query',
        inputFormat: 'inputs',
      },
      addVoucherNote: {
        name: 'ORCH_ADD_VOUCHER_NOTE',
        label: 'Add Voucher Review Note (GT0411)',
        mode: 'mutation',
        inputFormat: 'inputs',
        confirmationEvidence: { expectFields: { addTextStatus: 'Success' } },
        confirmTitle: 'Save voucher note?',
        confirmMessage: 'Append this review note to GT0411 in F00165?',
      },
    },
    approvals: {
      voucherApproval: {
        label: 'AP Voucher Exception Approval',
        amountExpr: { $state: 'selectedVoucher.F0411_AG' },
        requesterExpr: { $state: 'selectedVoucher.F0411_TORG' },
        requireRequesterForSod: true,
        reasonStateKey: 'decisionNote',
        requireReasonOnReject: true,
        approveBinding: 'decideVoucher',
        rejectBinding: 'decideVoucher',
        approveInputs: {
          VoucherNumber: { $state: 'selectedVoucher.F0411_DOC' },
          RequesterUserId: { $state: 'selectedVoucher.F0411_TORG' },
          Decision: 'APPROVE',
          DecisionNote: { $state: 'decisionNote' },
        },
        rejectInputs: {
          VoucherNumber: { $state: 'selectedVoucher.F0411_DOC' },
          RequesterUserId: { $state: 'selectedVoucher.F0411_TORG' },
          Decision: 'REJECT',
          DecisionNote: { $state: 'decisionNote' },
        },
        tiers: [
          {
            id: 't-analyst',
            label: 'AP Analyst',
            role: 'AP_ANALYST',
            maxAmount: 5000,
            slaHours: 24,
            escalateToRole: 'AP_MANAGER',
          },
          {
            id: 't-manager',
            label: 'AP Manager',
            role: 'AP_MANAGER',
            maxAmount: 25000,
            slaHours: 24,
            escalateToRole: 'VP_FINANCE',
          },
          {
            id: 't-exec',
            label: 'VP Finance',
            role: 'VP_FINANCE',
            slaHours: 48,
          },
        ],
      },
    },
    resources: {
      vouchers: {
        binding: 'loadApExceptions',
        params: { Company: { $state: 'companyCode' } },
        enabled: { op: 'nonEmpty', value: { $state: 'companyCode' } },
      },
    },
    signals: {
      cafeOneCompany: {
        label: 'CafeOne Company Interconnect',
        source: 'cafeone',
        key: 'CO',
        targetStateKey: 'companyCode',
      },
    },
    initialState: {
      companyCode: '00001',
      reasonFilter: '',
      vouchers: [],
      selectedVoucher: {},
      decisionNote: '',
    },
    initialCard: 'ap-queue',
    cards: [buildApQueueCard(), buildApReviewDrawerCard()],
  }
}

// ---------------------------------------------------------------------------
// 4. Cycle Count Launch & Variance Approval (P41240 + P4114)
// ---------------------------------------------------------------------------

function buildCycleCountLaunchCard(): StackCard {
  return {
    id: 'launch-triage',
    title: 'Launch & Variance Queue',
    description:
      'Start a cycle count in one click and triage F4141 variances without 24-click menus.',
    blocks: [
      {
        kind: 'section',
        id: 'sec-launch-cc',
        title: '1-Click Cycle Count Launch (P41240)',
        step: 1,
        blocks: [
          {
            kind: 'form',
            id: 'cc-launch-form',
            columns: 2,
            fields: [
              {
                id: 'f-cc-mcu',
                kind: 'text',
                label: 'Branch / Plant',
                stateKey: 'branchPlant',
                required: true,
              },
              {
                id: 'f-cc-category',
                kind: 'select',
                label: 'Cycle Count Category',
                stateKey: 'cycleCategory',
                options: [
                  { value: 'A-MOVERS', label: 'A — High-Velocity Items' },
                  { value: 'B-MOVERS', label: 'B — Standard Stock' },
                  { value: 'NEG-OH', label: 'Negative On-Hand Audit' },
                ],
                required: true,
              },
            ],
            actions: [
              {
                id: 'btn-launch-cc',
                label: 'Launch Cycle Count',
                variant: 'primary',
                actions: [
                  {
                    type: 'callOrchestration',
                    binding: 'launchCycleCount',
                    confirm: true,
                    inputs: {
                      BranchPlant: { $state: 'branchPlant' },
                      CycleCategory: { $state: 'cycleCategory' },
                    },
                    onFailure: [
                      {
                        type: 'callOrchestration',
                        binding: 'loadVariances',
                        inputs: { BranchPlant: { $state: 'branchPlant' } },
                        targetStateKey: 'varianceRows',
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
        kind: 'table',
        id: 'cc-variance-table',
        title: 'Pending Cycle Count Variances (F4141)',
        rowsPath: 'varianceRows',
        selectStateKey: 'selectedVariance',
        searchable: true,
        sortable: true,
        mobileCardTemplate: {
          titleKey: 'F4141_LITM',
          subtitleKey: 'F4141_LOCN',
          badgeKey: 'F4141_CYNO',
          metricKey: 'VARIANCE_QTY',
        },
        columns: [
          { key: 'F4141_CYNO', label: 'Count #', width: 'compact' },
          { key: 'F4141_LITM', label: 'Item Number', width: 'auto' },
          { key: 'F4141_LOCN', label: 'Location', width: 'compact' },
          { key: 'F4141_TQOH', label: 'Book Qty', format: 'number' },
          { key: 'F4141_TQCT', label: 'Counted Qty', format: 'number' },
          { key: 'VARIANCE_QTY', label: 'Variance', format: 'number' },
        ],
        rowRules: [
          {
            id: 'rr-var-high',
            when: { op: 'gt', left: { $item: 'ABS_VARIANCE_PCT' }, right: 5 },
            tone: 'danger',
            label: 'Variance exceeds 5% threshold',
          },
        ],
        rowActionLabel: 'Review Variance',
        rowActions: [{ type: 'navigate', cardId: 'variance-detail' }],
      },
    ],
  }
}

function buildCycleCountDetailCard(): StackCard {
  return {
    id: 'variance-detail',
    title: 'Variance Approval',
    description: 'Approve inventory adjustment (P4114) or trigger a floor recount.',
    blocks: [
      {
        kind: 'facts',
        id: 'cc-variance-facts',
        title: 'Selected Count Sheet Line',
        items: [
          { label: 'Count Number', value: { $state: 'selectedVariance.F4141_CYNO' } },
          { label: 'Item Number', value: { $state: 'selectedVariance.F4141_LITM' } },
          { label: 'Bin Location', value: { $state: 'selectedVariance.F4141_LOCN' } },
          {
            label: 'Book On-Hand',
            value: { $state: 'selectedVariance.F4141_TQOH' },
            format: 'number',
          },
          {
            label: 'Physical Count',
            value: { $state: 'selectedVariance.F4141_TQCT' },
            format: 'number',
          },
          {
            label: 'Net Variance',
            value: { $state: 'selectedVariance.VARIANCE_QTY' },
            format: 'number',
          },
        ],
      },
      {
        kind: 'decisionBar',
        id: 'cc-variance-decision-bar',
        title: 'Tiered Variance Approval (P4114)',
        policyId: 'varianceApproval',
        submittedAtExpr: { $state: 'selectedVariance.SUBMITTED_AT' },
        showSla: true,
        visible: { op: 'nonEmpty', value: { $state: 'selectedVariance.F4141_CYNO' } },
      },
      {
        kind: 'form',
        id: 'cc-approval-form',
        columns: 2,
        fields: [
          {
            id: 'f-adj-reason',
            kind: 'select',
            label: 'Adjustment Reason Code (41/RC)',
            stateKey: 'reasonCode',
            udc: { sy: '41', rt: 'RC' },
            options: [
              { value: 'CC', label: 'CC — Cycle Count Variance' },
              { value: 'DM', label: 'DM — Damaged Stock' },
              { value: 'RC', label: 'RC — Recount Required' },
            ],
            required: true,
          },
          {
            id: 'f-adj-note',
            kind: 'text',
            label: 'Supervisor Audit Note',
            stateKey: 'approvalNote',
            placeholder: 'Verified physical bin and lot tag.',
          },
        ],
        actions: [
          {
            id: 'btn-approve-adj',
            label: 'Approve & Post Adjustment',
            variant: 'primary',
            actions: [
              {
                type: 'callOrchestration',
                binding: 'approveVariance',
                confirm: true,
                inputs: {
                  CountNumber: { $state: 'selectedVariance.F4141_CYNO' },
                  ItemNumber: { $state: 'selectedVariance.F4141_LITM' },
                  Location: { $state: 'selectedVariance.F4141_LOCN' },
                  ReasonCode: { $state: 'reasonCode' },
                  AuditNote: { $state: 'approvalNote' },
                },
                onSuccess: [{ type: 'navigate', cardId: 'launch-triage' }],
                onFailure: [
                  {
                    type: 'callOrchestration',
                    binding: 'loadVariances',
                    inputs: { BranchPlant: { $state: 'branchPlant' } },
                    targetStateKey: 'varianceRows',
                  },
                ],
              },
            ],
          },
          {
            id: 'btn-request-recount',
            label: 'Request Recount',
            variant: 'secondary',
            actions: [
              {
                type: 'callOrchestration',
                binding: 'requestRecount',
                confirm: true,
                inputs: {
                  CountNumber: { $state: 'selectedVariance.F4141_CYNO' },
                  ItemNumber: { $state: 'selectedVariance.F4141_LITM' },
                  Location: { $state: 'selectedVariance.F4141_LOCN' },
                  Note: { $state: 'approvalNote' },
                },
                onSuccess: [{ type: 'navigate', cardId: 'launch-triage' }],
                onFailure: [
                  {
                    type: 'callOrchestration',
                    binding: 'loadVariances',
                    inputs: { BranchPlant: { $state: 'branchPlant' } },
                    targetStateKey: 'varianceRows',
                  },
                ],
              },
            ],
          },
          {
            id: 'btn-back-cc',
            label: 'Back to Queue',
            variant: 'ghost',
            actions: [{ type: 'navigate', cardId: 'launch-triage' }],
          },
        ],
      },
    ],
  }
}

/** Reference Cycle Count Launch & Variance Approval (P41240 + P4114). */
export function buildCycleCountApprovalStack(existingIds: ReadonlySet<string>): StackSpec {
  return {
    version: 1,
    meta: {
      id: nextId('ba-cycle-count-approval', existingIds),
      title: 'Cycle Count Launch & Variance Approval',
      subtitle:
        'One-click P41240 cycle count launch and electronic F4141 / P4114 variance sign-off',
      description:
        'Streamlines cycle count launch and electronic variance approval across P41240, F4141, and P4114.',
      targets: ['e1', 'android'],
    },
    orchestrations: {
      loadVariances: {
        name: 'ORCH_GET_CYCLE_COUNT_VARIANCES',
        label: 'Load Pending Cycle Count Variances (F4141)',
        mode: 'query',
        inputFormat: 'inputs',
        resultPath: 'ServiceRequest1.fs_DATABROWSE_F4141.data.gridData.rowset',
      },
      launchCycleCount: {
        name: 'ORCH_LAUNCH_CYCLE_COUNT',
        label: 'Launch Cycle Count (P41240)',
        mode: 'mutation',
        inputFormat: 'inputs',
        confirmationEvidence: { requiredKeys: ['cycleNumber'] },
        confirmTitle: 'Launch new cycle count?',
        confirmMessage: 'Create a new cycle count batch in JD Edwards P41240?',
        confirmActionLabel: 'Launch Count',
      },
      approveVariance: {
        name: 'ORCH_APPROVE_COUNT_VARIANCE',
        label: 'Approve & Post Inventory Adjustment (P4114)',
        mode: 'mutation',
        inputFormat: 'inputs',
        confirmationEvidence: { requiredKeys: ['adjustmentDocumentNumber'] },
        confirmTitle: 'Post inventory adjustment?',
        confirmMessage: 'Approve this variance and post an Inventory Adjustment (P4114) in JDE?',
        confirmActionLabel: 'Approve & Post',
        reconcileBinding: {
          bindingKey: 'loadVariances',
          inputs: { BranchPlant: { $state: 'branchPlant' } },
          summaryTemplate:
            'Check F4141 open variances for count {{state.selectedVariance.F4141_CYNO}}.',
          targetStateKey: 'varianceRows',
        },
      },
      requestRecount: {
        name: 'ORCH_REQUEST_RECOUNT',
        label: 'Flag Line for Floor Recount',
        mode: 'mutation',
        inputFormat: 'inputs',
        confirmationEvidence: { expectFields: { recountRequested: true } },
        confirmTitle: 'Send line back for recount?',
        confirmMessage: 'Flag this count line for a second physical count on the floor?',
        confirmActionLabel: 'Request Recount',
      },
    },
    resources: {
      varianceRows: {
        binding: 'loadVariances',
        params: { BranchPlant: { $state: 'branchPlant' } },
        enabled: { op: 'nonEmpty', value: { $state: 'branchPlant' } },
      },
    },
    approvals: {
      varianceApproval: {
        label: 'Cycle Count Variance Approval',
        amountExpr: {
          $cond: { op: 'nonEmpty', value: { $state: 'selectedVariance.VARIANCE_VALUE' } },
          whenTrue: { $state: 'selectedVariance.VARIANCE_VALUE' },
          whenFalse: 0,
        },
        reasonStateKey: 'approvalNote',
        requireReasonOnReject: true,
        approveBinding: 'approveVariance',
        rejectBinding: 'requestRecount',
        approveInputs: {
          CountNumber: { $state: 'selectedVariance.F4141_CYNO' },
          ItemNumber: { $state: 'selectedVariance.F4141_LITM' },
          Location: { $state: 'selectedVariance.F4141_LOCN' },
          ReasonCode: { $state: 'reasonCode' },
          AuditNote: { $state: 'approvalNote' },
        },
        rejectInputs: {
          CountNumber: { $state: 'selectedVariance.F4141_CYNO' },
          ItemNumber: { $state: 'selectedVariance.F4141_LITM' },
          Location: { $state: 'selectedVariance.F4141_LOCN' },
          Note: { $state: 'approvalNote' },
        },
        tiers: [
          {
            id: 'cc-supervisor',
            label: 'Warehouse Supervisor',
            role: 'WHSE_SUP',
            maxAmount: 2500,
            slaHours: 8,
            escalateToRole: 'INV_MGR',
          },
          {
            id: 'cc-manager',
            label: 'Inventory Manager',
            role: 'INV_MGR',
            slaHours: 24,
          },
        ],
      },
    },
    initialState: {
      branchPlant: '00030',
      cycleCategory: 'A-MOVERS',
      varianceRows: [],
      selectedVariance: {},
      reasonCode: 'CC',
      approvalNote: '',
    },
    initialCard: 'launch-triage',
    cards: [buildCycleCountLaunchCard(), buildCycleCountDetailCard()],
  }
}

// ---------------------------------------------------------------------------
// 5. RFID Ship Confirm & Carton Label (P4205 + P4915)
// ---------------------------------------------------------------------------

function buildRfidShipConfirmForm(): StackCard['blocks'][number] {
  return {
    kind: 'form',
    id: 'rfid-ship-form',
    columns: 2,
    fields: [
      {
        id: 'f-ship-scan',
        kind: 'scan',
        label: 'Scan Shipment or Order Barcode',
        stateKey: 'scanInput',
        placeholder: 'Scan SHP-* shipment number',
        hint: 'Prefix SHP- routes to Shipment Number and loads open shipment lines.',
        colSpan: 2,
        clearOnScan: true,
        gs1Map: { '01': 'scannedGtin', '10': 'scannedLot', '37': 'scannedQty' },
        scanRules: [
          {
            id: 'r-shp',
            label: 'Shipment',
            tone: 'info',
            prefix: 'SHP-',
            stripPrefix: true,
            targetStateKey: 'shipmentNumber',
          },
          {
            id: 'r-shp-any',
            label: 'Shipment ID',
            tone: 'success',
            pattern: '^.+$',
            targetStateKey: 'shipmentNumber',
          },
        ],
        onScan: [
          {
            type: 'callOrchestration',
            binding: 'lookupShipment',
            inputs: { ShipmentNumber: { $state: 'shipmentNumber' } },
            targetStateKey: 'shipmentLines',
          },
        ],
      },
      {
        id: 'f-ship-num',
        kind: 'text',
        label: 'Shipment Number (SHPN)',
        stateKey: 'shipmentNumber',
        required: true,
      },
      {
        id: 'f-route-code',
        kind: 'text',
        label: 'Carrier / Delivery Route',
        stateKey: 'carrierRoute',
        placeholder: 'e.g. MIDWEST-EXP-02',
        required: true,
      },
      {
        id: 'f-rfid-cartons',
        kind: 'rfidBatch',
        label: 'Sweep UHF RFID Carton Tags',
        stateKey: 'capturedEpcs',
        colSpan: 2,
        rfid: {
          epcPrefix: '3034',
          maxTags: 200,
          minRssiDbm: -68,
          deduplicate: true,
        },
        required: true,
      },
      {
        id: 'f-printer-ep',
        kind: 'text',
        label: 'Zebra Label Printer Endpoint',
        stateKey: 'printerEndpoint',
        placeholder: 'tcp://192.168.10.45:9100',
        colSpan: 2,
      },
    ],
    actions: [
      {
        id: 'btn-confirm-ship',
        label: 'Confirm Shipment in JDE',
        variant: 'primary',
        actions: [
          {
            type: 'callOrchestration',
            binding: 'confirmRfidShipment',
            confirm: true,
            inputs: {
              ShipmentNumber: { $state: 'shipmentNumber' },
              CarrierRoute: { $state: 'carrierRoute' },
              CapturedEpcs: { $state: 'capturedEpcs' },
            },
            targetStateKey: 'confirmedBol',
            onFailure: [
              {
                type: 'callOrchestration',
                binding: 'lookupShipment',
                inputs: { ShipmentNumber: { $state: 'shipmentNumber' } },
                targetStateKey: 'shipmentLines',
              },
            ],
          },
        ],
      },
      {
        id: 'btn-print-carton',
        label: 'Print ZPL Pallet Label',
        variant: 'secondary',
        disabled: { op: 'empty', value: { $state: 'shipmentNumber' } },
        actions: [
          {
            type: 'printLabel',
            label: 'Print ZPL Pallet Label',
            format: 'zpl',
            printerEndpoint: { $state: 'printerEndpoint' },
            copies: 1,
            zplTemplate:
              '^XA^FO40,40^A0N,40,40^FDSHIPMENT {{state.shipmentNumber}}^FS^FO40,100^A0N,30,30^FDROUTE {{state.carrierRoute}}^FS^FO40,150^BCN,80,Y,N,N^FD{{state.shipmentNumber}}^FS^XZ',
          },
        ],
      },
    ],
  }
}

/** Reference RFID Ship Confirm & ZPL Carton Label (P4205). */
export function buildRfidShipConfirmStack(existingIds: ReadonlySet<string>): StackSpec {
  return {
    version: 1,
    meta: {
      id: nextId('ba-rfid-ship-confirm', existingIds),
      title: 'RFID Ship Confirm & Carton Label (P4205)',
      subtitle:
        'Multi-EPC UHF RFID carton sweep, route update, P4205 confirmation, and ZPL printing',
      description:
        'Combines multi-EPC UHF RFID carton sweeps with self-service carrier route updates, P4205 ship confirmation, and ZPL carton labeling.',
      targets: ['e1', 'android'],
    },
    orchestrations: {
      lookupShipment: {
        name: 'ORCH_GET_SHIPMENT_LINES',
        label: 'Lookup Shipment Lines (F49211)',
        mode: 'query',
        inputFormat: 'inputs',
        resultPath: 'ServiceRequest1.fs_DATABROWSE_F49211.data.gridData.rowset',
      },
      confirmRfidShipment: {
        name: 'ORCH_RFID_SHIP_CONFIRM',
        label: 'Confirm RFID Shipment & Route (P4205 / P4915)',
        mode: 'mutation',
        inputFormat: 'inputs',
        resultPath: 'billOfLading',
        confirmationEvidence: { requiredKeys: ['billOfLading'] },
        confirmTitle: 'Confirm shipment in EnterpriseOne?',
        confirmMessage:
          'Post P4205 ship confirmation and carrier route update for captured RFID cartons?',
        confirmActionLabel: 'Confirm Shipment',
        reconcileBinding: {
          bindingKey: 'lookupShipment',
          inputs: { ShipmentNumber: { $state: 'shipmentNumber' } },
          summaryTemplate: 'Check F49211 shipment status for {{state.shipmentNumber}}.',
          targetStateKey: 'shipmentLines',
        },
      },
    },
    initialState: {
      scanInput: '',
      shipmentNumber: '',
      carrierRoute: '',
      capturedEpcs: [],
      printerEndpoint: 'tcp://192.168.10.45:9100',
      shipmentLines: [],
      confirmedBol: '',
    },
    initialCard: 'dock-ship',
    cards: [
      {
        id: 'dock-ship',
        title: 'Dock RFID Confirm',
        description: 'Sweep carton EPCs, update carrier route, confirm P4205, and print ZPL label.',
        blocks: [
          buildRfidShipConfirmForm(),
          {
            kind: 'table',
            id: 'shipment-lines-table',
            title: 'Shipment Lines (F49211)',
            rowsPath: 'shipmentLines',
            emptyMessage: 'Scan a SHP-* barcode to inspect shipment lines.',
            mobileCardTemplate: {
              titleKey: 'F49211_LITM',
              subtitleKey: 'F49211_DOCO',
              badgeKey: 'F49211_NXTR',
              metricKey: 'F49211_SOQS',
            },
            columns: [
              { key: 'F49211_DOCO', label: 'Sales Order', width: 'compact' },
              { key: 'F49211_LITM', label: 'Item Number', width: 'auto' },
              { key: 'F49211_SOQS', label: 'Qty Shipped', format: 'number' },
              { key: 'F49211_NXTR', label: 'Next Status', width: 'compact' },
            ],
          },
        ],
      },
    ],
  }
}
