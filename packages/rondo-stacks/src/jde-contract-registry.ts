// GC-15.1 (SOL-20): Single-Source JD Edwards Orchestration Contract Registry.
// Defines every core JDE orchestration contract ONCE (inputs, required keys, outputs,
// confirmationEvidence, reconcileBinding, JDE form/table footprint, role security) so setup-kit
// UDO manifests, strict schema-validating mocks, and starter templates can never drift.

export type JdeContractFieldType = 'string' | 'number' | 'boolean' | 'date' | 'decimal' | 'array'

export interface JdeContractFieldSpec {
  readonly name: string
  readonly type: JdeContractFieldType
  readonly required: boolean
  readonly jdeDataItem?: string | undefined
  readonly description: string
}

export interface JdeContractConfirmationRule {
  readonly minAffectedRows?: number | undefined
  readonly requiredKeys?: readonly string[] | undefined
  readonly requiresReadback?: boolean | undefined
}

export interface JdeOrchestrationContract {
  readonly orchestrationName: string
  readonly label: string
  readonly mode: 'query' | 'mutation'
  readonly jdeApplications: readonly string[]
  readonly jdeTables: readonly string[]
  readonly requiredRole?: string | undefined
  readonly inputs: readonly JdeContractFieldSpec[]
  readonly outputs: readonly JdeContractFieldSpec[]
  readonly confirmationEvidence?: JdeContractConfirmationRule | undefined
  readonly reconcileOrchestration?: string | undefined
}

export const CORE_JDE_ORCHESTRATION_CONTRACTS: readonly JdeOrchestrationContract[] = [
  {
    orchestrationName: 'ORCH_P4312_RECEIVE_PO_LINES',
    label: 'Receive PO Lines (P4312)',
    mode: 'mutation',
    jdeApplications: ['P4312'],
    jdeTables: ['F4311', 'F43121', 'F41021', 'F4108'],
    requiredRole: 'RECEIVING',
    inputs: [
      {
        name: 'OrderNumber',
        type: 'string',
        required: true,
        jdeDataItem: 'DOCO',
        description: 'Purchase Order number',
      },
      {
        name: 'OrderType',
        type: 'string',
        required: true,
        jdeDataItem: 'DCTO',
        description: 'Order type (OP)',
      },
      {
        name: 'BranchPlant',
        type: 'string',
        required: true,
        jdeDataItem: 'MCU',
        description: 'Receiving branch/plant',
      },
      {
        name: 'LineNumber',
        type: 'string',
        required: true,
        jdeDataItem: 'LNID',
        description: 'PO line number',
      },
      {
        name: 'QuantityReceived',
        type: 'decimal',
        required: true,
        jdeDataItem: 'UREC',
        description: 'Partial or full receipt quantity',
      },
      {
        name: 'Location',
        type: 'string',
        required: true,
        jdeDataItem: 'LOCN',
        description: 'Putaway location',
      },
      {
        name: 'LotSerial',
        type: 'string',
        required: false,
        jdeDataItem: 'LOTN',
        description: 'Lot or serial number',
      },
    ],
    outputs: [
      {
        name: 'receiptDocumentNumber',
        type: 'string',
        required: true,
        jdeDataItem: 'DOC',
        description: 'Posted OV receipt document',
      },
      { name: 'rowsUpdated', type: 'number', required: true, description: 'Affected PO lines' },
    ],
    confirmationEvidence: { minAffectedRows: 1, requiredKeys: ['receiptDocumentNumber'] },
    reconcileOrchestration: 'ORCH_F4311_OPEN_PO_LINES',
  },
  {
    orchestrationName: 'ORCH_F4311_OPEN_PO_LINES',
    label: 'Open PO Lines (F4311)',
    mode: 'query',
    jdeApplications: ['P4312'],
    jdeTables: ['F4311'],
    inputs: [
      {
        name: 'BranchPlant',
        type: 'string',
        required: true,
        jdeDataItem: 'MCU',
        description: 'Branch/plant',
      },
      {
        name: 'OrderNumber',
        type: 'string',
        required: false,
        jdeDataItem: 'DOCO',
        description: 'Optional PO filter',
      },
    ],
    outputs: [{ name: 'rows', type: 'array', required: true, description: 'Open PO lines' }],
  },
  {
    orchestrationName: 'ORCH_P4205_SHIP_CONFIRM',
    label: 'Confirm Shipment (P4205)',
    mode: 'mutation',
    jdeApplications: ['P4205'],
    jdeTables: ['F4211', 'F41021'],
    requiredRole: 'SHIPPING',
    inputs: [
      {
        name: 'OrderNumber',
        type: 'string',
        required: true,
        jdeDataItem: 'DOCO',
        description: 'Sales Order number',
      },
      {
        name: 'OrderType',
        type: 'string',
        required: true,
        jdeDataItem: 'DCTO',
        description: 'Sales Order type (SO)',
      },
      {
        name: 'BranchPlant',
        type: 'string',
        required: true,
        jdeDataItem: 'MCU',
        description: 'Shipping branch/plant',
      },
      {
        name: 'LineNumber',
        type: 'string',
        required: true,
        jdeDataItem: 'LNID',
        description: 'Order line number',
      },
      {
        name: 'QuantityShipped',
        type: 'decimal',
        required: true,
        jdeDataItem: 'SOQS',
        description: 'Confirmed quantity shipped',
      },
      {
        name: 'TrackingNumber',
        type: 'string',
        required: false,
        description: 'Carrier tracking reference',
      },
    ],
    outputs: [
      {
        name: 'shipmentNumber',
        type: 'string',
        required: true,
        description: 'Confirmed shipment ID',
      },
      { name: 'rowsUpdated', type: 'number', required: true, description: 'Affected SO lines' },
    ],
    confirmationEvidence: { minAffectedRows: 1, requiredKeys: ['shipmentNumber'] },
    reconcileOrchestration: 'ORCH_F4211_PICK_QUEUE',
  },
  {
    orchestrationName: 'ORCH_F4211_PICK_QUEUE',
    label: 'Open Pick/Ship Queue (F4211)',
    mode: 'query',
    jdeApplications: ['P4205'],
    jdeTables: ['F4211'],
    inputs: [
      {
        name: 'BranchPlant',
        type: 'string',
        required: true,
        jdeDataItem: 'MCU',
        description: 'Branch/plant',
      },
    ],
    outputs: [
      { name: 'rows', type: 'array', required: true, description: 'Lines ready to pick/ship' },
    ],
  },
  {
    orchestrationName: 'ORCH_P43081_APPROVE_PO',
    label: 'Approve Requisition / PO (P43081)',
    mode: 'mutation',
    jdeApplications: ['P43081'],
    jdeTables: ['F4301', 'F4311', 'F4209'],
    requiredRole: 'BUYER_APPROVER',
    inputs: [
      {
        name: 'OrderNumber',
        type: 'string',
        required: true,
        jdeDataItem: 'DOCO',
        description: 'PO or Requisition number',
      },
      {
        name: 'OrderType',
        type: 'string',
        required: true,
        jdeDataItem: 'DCTO',
        description: 'Order type (OR/OP)',
      },
      {
        name: 'BranchPlant',
        type: 'string',
        required: true,
        jdeDataItem: 'MCU',
        description: 'Branch/plant (MCU)',
      },
      { name: 'Decision', type: 'string', required: true, description: 'APPROVE or REJECT' },
      {
        name: 'RequesterUserId',
        type: 'string',
        required: true,
        jdeDataItem: 'TORG',
        description: 'Originating requester user ID for SOX separation of duties',
      },
      { name: 'ApproverRemark', type: 'string', required: false, description: 'Audit remark' },
    ],
    outputs: [
      {
        name: 'approvalStatus',
        type: 'string',
        required: true,
        description: 'Updated F4209 hold/approval status',
      },
      { name: 'rowsUpdated', type: 'number', required: true, description: 'Updated approval rows' },
    ],
    confirmationEvidence: { minAffectedRows: 1, requiredKeys: ['approvalStatus'] },
    reconcileOrchestration: 'ORCH_F4209_PENDING_APPROVALS',
  },
  {
    orchestrationName: 'ORCH_F4209_PENDING_APPROVALS',
    label: 'Pending PO Approvals (F4209)',
    mode: 'query',
    jdeApplications: ['P43081'],
    jdeTables: ['F4209', 'F4301'],
    inputs: [
      {
        name: 'BranchPlant',
        type: 'string',
        required: false,
        jdeDataItem: 'MCU',
        description: 'Optional branch filter',
      },
    ],
    outputs: [{ name: 'rows', type: 'array', required: true, description: 'Pending PO approvals' }],
  },
  {
    orchestrationName: 'ORCH_P4114_INVENTORY_ADJUST',
    label: 'Post Inventory Adjustment (P4114)',
    mode: 'mutation',
    jdeApplications: ['P4114'],
    jdeTables: ['F4111', 'F41021'],
    requiredRole: 'INV_CONTROL',
    inputs: [
      {
        name: 'BranchPlant',
        type: 'string',
        required: true,
        jdeDataItem: 'MCU',
        description: 'Branch/plant',
      },
      {
        name: 'ItemNumber',
        type: 'string',
        required: true,
        jdeDataItem: 'LITM',
        description: 'Item number',
      },
      {
        name: 'Location',
        type: 'string',
        required: true,
        jdeDataItem: 'LOCN',
        description: 'Location',
      },
      {
        name: 'QuantityDelta',
        type: 'decimal',
        required: true,
        jdeDataItem: 'TRQT',
        description: 'Signed adjustment quantity',
      },
      {
        name: 'ReasonCode',
        type: 'string',
        required: true,
        jdeDataItem: 'TREX',
        description: 'Adjustment reason code',
      },
    ],
    outputs: [
      {
        name: 'documentNumber',
        type: 'string',
        required: true,
        jdeDataItem: 'DOC',
        description: 'IA ledger document number',
      },
      { name: 'rowsUpdated', type: 'number', required: true, description: 'Adjusted ledger lines' },
    ],
    confirmationEvidence: { minAffectedRows: 1, requiredKeys: ['documentNumber'] },
    reconcileOrchestration: 'ORCH_F41021_ITEM_BALANCES',
  },
  {
    orchestrationName: 'ORCH_F41021_ITEM_BALANCES',
    label: 'Item Location Balances (F41021)',
    mode: 'query',
    jdeApplications: ['P4114'],
    jdeTables: ['F41021'],
    inputs: [
      {
        name: 'BranchPlant',
        type: 'string',
        required: true,
        jdeDataItem: 'MCU',
        description: 'Branch/plant',
      },
    ],
    outputs: [{ name: 'rows', type: 'array', required: true, description: 'On-hand balances' }],
  },
  {
    orchestrationName: 'ORCH_P0911_CREATE_JE_BATCH',
    label: 'Create G/L Journal Entry (P0911)',
    mode: 'mutation',
    jdeApplications: ['P0911', 'R09801'],
    jdeTables: ['F0911', 'F0011'],
    requiredRole: 'GL_ACCOUNTANT',
    inputs: [
      {
        name: 'Company',
        type: 'string',
        required: true,
        jdeDataItem: 'CO',
        description: 'JDE Company',
      },
      {
        name: 'GlDate',
        type: 'date',
        required: true,
        jdeDataItem: 'DGJ',
        description: 'G/L posting date',
      },
      {
        name: 'DebitAccount',
        type: 'string',
        required: true,
        jdeDataItem: 'ANI',
        description: 'Debit account',
      },
      {
        name: 'CreditAccount',
        type: 'string',
        required: true,
        jdeDataItem: 'ANI',
        description: 'Credit account',
      },
      {
        name: 'Amount',
        type: 'decimal',
        required: true,
        jdeDataItem: 'AA',
        description: 'Balanced journal amount',
      },
      {
        name: 'Explanation',
        type: 'string',
        required: true,
        jdeDataItem: 'EXA',
        description: 'Journal explanation',
      },
    ],
    outputs: [
      {
        name: 'batchNumber',
        type: 'string',
        required: true,
        jdeDataItem: 'ICU',
        description: 'Created F0011 batch number',
      },
      {
        name: 'documentNumber',
        type: 'string',
        required: true,
        jdeDataItem: 'DOC',
        description: 'JE document number',
      },
      { name: 'rowsUpdated', type: 'number', required: true, description: 'Posted F0911 lines' },
    ],
    confirmationEvidence: { minAffectedRows: 1, requiredKeys: ['batchNumber', 'documentNumber'] },
    reconcileOrchestration: 'ORCH_F0011_GL_BATCHES',
  },
  {
    orchestrationName: 'ORCH_F0011_GL_BATCHES',
    label: 'G/L Batch Review (F0011)',
    mode: 'query',
    jdeApplications: ['P0011'],
    jdeTables: ['F0011'],
    inputs: [
      {
        name: 'BatchStatus',
        type: 'string',
        required: false,
        jdeDataItem: 'IST',
        description: 'Batch status filter',
      },
    ],
    outputs: [{ name: 'rows', type: 'array', required: true, description: 'F0011 batch headers' }],
  },
  {
    orchestrationName: 'ORCH_WSJ_SUBMIT_UBE_JOB',
    label: 'Submit Batch UBE Job (WSJ)',
    mode: 'mutation',
    jdeApplications: ['P986110B'],
    jdeTables: ['F986110'],
    requiredRole: 'BATCH_OPERATOR',
    inputs: [
      {
        name: 'ReportName',
        type: 'string',
        required: true,
        jdeDataItem: 'FNDFUF2',
        description: 'UBE report ID (e.g. R09801)',
      },
      {
        name: 'Version',
        type: 'string',
        required: true,
        jdeDataItem: 'VERS',
        description: 'UBE version (e.g. ZJDE0001)',
      },
      { name: 'JobQueue', type: 'string', required: false, description: 'Target JDE job queue' },
    ],
    outputs: [
      {
        name: 'jobNumber',
        type: 'string',
        required: true,
        description: 'Submitted F986110 job number',
      },
      { name: 'rowsUpdated', type: 'number', required: true, description: 'Submitted job count' },
    ],
    confirmationEvidence: { minAffectedRows: 1, requiredKeys: ['jobNumber'] },
    reconcileOrchestration: 'ORCH_F986110_JOB_QUEUE',
  },
  {
    orchestrationName: 'ORCH_F986110_JOB_QUEUE',
    label: 'Submitted Jobs Queue (F986110)',
    mode: 'query',
    jdeApplications: ['P986110B'],
    jdeTables: ['F986110'],
    inputs: [
      {
        name: 'ReportName',
        type: 'string',
        required: false,
        description: 'Optional UBE report filter',
      },
    ],
    outputs: [
      { name: 'rows', type: 'array', required: true, description: 'Submitted job queue rows' },
    ],
  },
]

const CONTRACT_BY_NAME = new Map<string, JdeOrchestrationContract>(
  CORE_JDE_ORCHESTRATION_CONTRACTS.map((c) => [c.orchestrationName, c]),
)

export function getJdeOrchestrationContract(
  orchestrationName: string,
): JdeOrchestrationContract | undefined {
  return CONTRACT_BY_NAME.get(orchestrationName.trim())
}

export interface ContractPayloadValidationResult {
  readonly ok: boolean
  readonly errors: readonly string[]
}

const CONTRACT_DECIMAL_RE = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/
const CONTRACT_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

const isNumericContractValue = (value: unknown): boolean =>
  (typeof value === 'number' && Number.isFinite(value)) ||
  (typeof value === 'string' && CONTRACT_DECIMAL_RE.test(value.trim()))

const CONTRACT_TYPE_CHECKS: Readonly<
  Record<
    JdeContractFieldType,
    { readonly check: (value: unknown) => boolean; readonly expected: string }
  >
> = {
  string: { check: (v) => typeof v === 'string', expected: 'a string' },
  boolean: { check: (v) => typeof v === 'boolean', expected: 'a boolean' },
  array: { check: (v) => Array.isArray(v), expected: 'an array' },
  number: { check: isNumericContractValue, expected: 'a finite number' },
  decimal: { check: isNumericContractValue, expected: 'an exact decimal' },
  date: {
    check: (v) => typeof v === 'string' && CONTRACT_DATE_RE.test(v.trim()),
    expected: 'an ISO date (YYYY-MM-DD)',
  },
}

function validateContractFieldType(
  field: JdeContractFieldSpec,
  value: unknown,
  orchestrationName: string,
): string | undefined {
  const spec = CONTRACT_TYPE_CHECKS[field.type]
  return spec.check(value)
    ? undefined
    : `Input "${field.name}" for "${orchestrationName}" must be ${spec.expected}.`
}

/**
 * Strict contract-registry payload validator for mocks and pre-dispatch tests:
 * rejects unknown/invented keys (zero silent reshaping!), missing/blank required inputs,
 * and field type mismatches.
 */
export function validateOrchestrationContractPayload(
  orchestrationName: string,
  payload: Readonly<Record<string, unknown>>,
): ContractPayloadValidationResult {
  const contract = getJdeOrchestrationContract(orchestrationName)
  if (contract === undefined) {
    return {
      ok: false,
      errors: [
        `Unknown orchestration "${orchestrationName}" is not registered in the JDE Contract Registry.`,
      ],
    }
  }
  const errors: string[] = []
  const allowed = new Set(contract.inputs.map((f) => f.name))
  for (const key of Object.keys(payload)) {
    if (!allowed.has(key)) {
      errors.push(
        `Unexpected/invented input key "${key}" for "${orchestrationName}" (allowed: ${[...allowed].join(', ')}).`,
      )
    }
  }
  for (const field of contract.inputs) {
    const val = payload[field.name]
    const isMissing =
      val === undefined || val === null || (typeof val === 'string' && val.trim() === '')
    if (isMissing) {
      if (field.required) {
        errors.push(`Missing required input "${field.name}" for "${orchestrationName}".`)
      }
      continue
    }
    const typeError = validateContractFieldType(field, val, orchestrationName)
    if (typeError !== undefined) {
      errors.push(typeError)
    }
  }
  return { ok: errors.length === 0, errors }
}

export interface SetupKitContractManifestEntry {
  readonly orchestrationName: string
  readonly mode: 'query' | 'mutation'
  readonly jdeApplications: readonly string[]
  readonly jdeTables: readonly string[]
  readonly inputNames: readonly string[]
  readonly outputNames: readonly string[]
  readonly reconcileOrchestration?: string | undefined
}

/** Generates deterministic Setup-Kit contract entries directly from the single-source registry. */
export function generateSetupKitContractManifest(
  contracts: readonly JdeOrchestrationContract[] = CORE_JDE_ORCHESTRATION_CONTRACTS,
): readonly SetupKitContractManifestEntry[] {
  return contracts.map((c) => ({
    orchestrationName: c.orchestrationName,
    mode: c.mode,
    jdeApplications: [...c.jdeApplications],
    jdeTables: [...c.jdeTables],
    inputNames: c.inputs.map((i) => i.name),
    outputNames: c.outputs.map((o) => o.name),
    ...(c.reconcileOrchestration !== undefined
      ? { reconcileOrchestration: c.reconcileOrchestration }
      : {}),
  }))
}

/**
 * Immutable host/contract-verified read-only orchestration names permitted to run live in
 * Studio Preview / ReadOnlyHost membranes. Editable StackSpecs can never expand this set.
 */
export const VERIFIED_READ_ONLY_ORCHESTRATIONS: ReadonlySet<string> = new Set([
  ...CORE_JDE_ORCHESTRATION_CONTRACTS.filter((c) => c.mode === 'query').map(
    (c) => c.orchestrationName,
  ),
  'E1STACKS_ORCH_LIST',
  'E1STACKS_ORCH_GETSPEC',
  'E1STACKS_ORCH_USER_ENTITLEMENTS',
])
