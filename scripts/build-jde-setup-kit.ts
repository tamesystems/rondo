import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { generateSetupKitContractManifest } from '../packages/rondo-contracts/src/jde-contract-registry.ts'
import { createZip, type ZipEntry } from '../packages/rondo-packager/src/zip.ts'

export interface JdeSetupKitOptions {
  readonly version: string
  readonly projectName?: string | undefined
  readonly productCode?: string | undefined
  readonly environment?: string | undefined
  readonly includeWarehouse?: boolean | undefined
  readonly includeLighthouse?: boolean | undefined
  readonly includeIgnition?: boolean | undefined
}

export interface JdeSetupKitResult {
  readonly outputZipPath: string
  readonly manifestPath: string
  readonly fileCount: number
  readonly byteLength: number
  readonly files: readonly string[]
}

interface UdoStepTemplate {
  readonly subType: 'DATA_REQUEST' | 'FORM_REQUEST' | 'ATTACHMENTS' | 'REPORT'
  readonly summary: string
}

interface UdoOrchestrationTemplate {
  readonly omwObjectName: string
  readonly description: string
  readonly mode: 'query' | 'mutation'
  readonly securityRoles: readonly string[]
  readonly inputs: readonly {
    readonly name: string
    readonly type: 'String' | 'Numeric' | 'Boolean' | 'Date' | 'Array' | 'Object' | 'File'
    readonly required: boolean
  }[]
  readonly outputs?:
    | readonly { readonly name: string; readonly type: 'String' | 'Numeric' | 'Array' | 'Object' }[]
    | undefined
  readonly stepSummary: readonly (string | UdoStepTemplate)[]
}

const F55STACKS_COLUMNS = [
  {
    alias: 'KY',
    column: 'F55STACKS_KY',
    type: 'String',
    length: 40,
    primaryKey: true,
    purpose: 'Unique Stack ID (meta.id)',
  },
  {
    alias: 'ROLE',
    column: 'F55STACKS_ROLE',
    type: 'String',
    length: 15,
    primaryKey: true,
    purpose: 'Authorized EnterpriseOne role (*ALL, WH_OP, etc.)',
  },
  {
    alias: 'DL01',
    column: 'F55STACKS_DL01',
    type: 'String',
    length: 60,
    primaryKey: false,
    purpose: 'Display title (meta.title)',
  },
  {
    alias: 'DESC',
    column: 'F55STACKS_DESC',
    type: 'String',
    length: 120,
    primaryKey: false,
    purpose: 'Short subtitle / operator description',
  },
  {
    alias: 'CAT',
    column: 'F55STACKS_CAT',
    type: 'String',
    length: 30,
    primaryKey: false,
    purpose: 'Launcher category',
  },
  {
    alias: 'OBNM',
    column: 'F55STACKS_OBNM',
    type: 'String',
    length: 60,
    primaryKey: false,
    purpose: 'GT55STACKS Media Object key',
  },
  {
    alias: 'MODE',
    column: 'F55STACKS_MODE',
    type: 'String',
    length: 10,
    primaryKey: false,
    purpose: 'QUERY or MUTATION',
  },
  {
    alias: 'STAT',
    column: 'F55STACKS_STAT',
    type: 'String',
    length: 12,
    primaryKey: false,
    purpose: 'DRAFT or PUBLISHED',
  },
  {
    alias: 'VER',
    column: 'F55STACKS_VER',
    type: 'String',
    length: 20,
    primaryKey: false,
    purpose: 'Semantic version (e.g. 1.0.0)',
  },
  {
    alias: 'USER',
    column: 'F55STACKS_USER',
    type: 'String',
    length: 10,
    primaryKey: false,
    purpose: 'Last publishing JDE user ID',
  },
  {
    alias: 'UPMJ',
    column: 'F55STACKS_UPMJ',
    type: 'Date',
    length: 6,
    primaryKey: false,
    purpose: 'Last updated Julian date',
  },
  {
    alias: 'UPMT',
    column: 'F55STACKS_UPMT',
    type: 'Numeric',
    length: 6,
    primaryKey: false,
    purpose: 'Last updated time',
  },
] as const

const CATALOG_ORCHESTRATIONS: readonly UdoOrchestrationTemplate[] = [
  {
    omwObjectName: 'E1STACKS_ORCH_USERROLES',
    description: 'Return active EnterpriseOne security roles for a user from V95921 (F95921).',
    mode: 'query',
    securityRoles: ['*PUBLIC'],
    inputs: [{ name: 'USER', type: 'String', required: true }],
    stepSummary: ['DataRequest V95921 where FRUSER = USER returning FRROLE'],
  },
  {
    omwObjectName: 'E1STACKS_ORCH_STACKLIST',
    description: 'Return published Rondo Stacks authorized for a given JDE role from F55STACKS.',
    mode: 'query',
    securityRoles: ['*PUBLIC'],
    inputs: [{ name: 'ROLE', type: 'String', required: true }],
    stepSummary: [
      'DataRequest V55STACKS where ROLE = ROLE and STAT = PUBLISHED returning KY,DL01,DESC,CAT,OBNM,MODE,STAT,VER',
    ],
  },
  {
    omwObjectName: 'E1STACKS_ORCH_GETSPEC',
    description: 'Load validated StackSpec JSON or signed envelope from GT55STACKS Media Object.',
    mode: 'query',
    securityRoles: ['*PUBLIC'],
    inputs: [{ name: 'NAME', type: 'String', required: true }],
    stepSummary: ['AttachmentRequest GT55STACKS GetText with key NAME'],
  },
  {
    omwObjectName: 'E1STACKS_ORCH_PUBLISH',
    description:
      'Upsert F55STACKS catalog row and write versioned GT55STACKS Media Object text (Admin only).',
    mode: 'mutation',
    securityRoles: ['E1STACKS_ADMIN'],
    inputs: [
      { name: 'STACK_ID', type: 'String', required: true },
      { name: 'STACK_TITLE', type: 'String', required: true },
      { name: 'STACK_DESC', type: 'String', required: false },
      { name: 'CATEGORY', type: 'String', required: false },
      { name: 'ROLE', type: 'String', required: true },
      { name: 'VERSION', type: 'String', required: true },
      { name: 'MODE', type: 'String', required: true },
      { name: 'STATUS', type: 'String', required: true },
      { name: 'NOTES', type: 'String', required: false },
      { name: 'EXPECTED_LIVE_SHA256', type: 'String', required: true },
      { name: 'SPEC_JSON', type: 'String', required: true },
    ],
    stepSummary: [
      {
        subType: 'ATTACHMENTS',
        summary:
          'AttachmentRequest GT55STACKS verify EXPECTED_LIVE_SHA256 and PutText under key ${STACK_ID}_v${VERSION}',
      },
      {
        subType: 'FORM_REQUEST',
        summary:
          'TableUpdate F55STACKS upsert KY=STACK_ID, ROLE=ROLE, VER=VERSION, STAT=STATUS, OBNM=${STACK_ID}_v${VERSION}',
      },
    ],
  },
  {
    omwObjectName: 'E1STACKS_ORCH_ROLLBACK',
    description:
      'Repoint F55STACKS active pointer to a previously archived GT55STACKS version key (Admin only).',
    mode: 'mutation',
    securityRoles: ['E1STACKS_ADMIN'],
    inputs: [
      { name: 'STACK_ID', type: 'String', required: true },
      { name: 'TARGET_VERSION', type: 'String', required: true },
      { name: 'REASON', type: 'String', required: true },
      { name: 'EXPECTED_LIVE_SHA256', type: 'String', required: true },
      { name: 'EXPECTED_ARCHIVE_SHA256', type: 'String', required: true },
    ],
    stepSummary: [
      {
        subType: 'ATTACHMENTS',
        summary:
          'AttachmentRequest GT55STACKS verify EXPECTED_LIVE_SHA256 matches active key ${STACK_ID} (CAS precondition)',
      },
      {
        subType: 'ATTACHMENTS',
        summary:
          'AttachmentRequest GT55STACKS require non-empty EXPECTED_ARCHIVE_SHA256 and verify SHA-256 of archive key ${STACK_ID}_v${TARGET_VERSION}',
      },
      {
        subType: 'FORM_REQUEST',
        summary:
          'TableUpdate F55STACKS set VER=TARGET_VERSION, OBNM=${STACK_ID}_v${TARGET_VERSION} where KY=STACK_ID',
      },
    ],
  },
]

const WAREHOUSE_ORCHESTRATIONS: readonly UdoOrchestrationTemplate[] = [
  {
    omwObjectName: 'ORCH_GET_ITEM_AVAILABILITY',
    description:
      'Query F41021 on-hand item availability by BranchPlant, ItemNumber, and optional Location.',
    mode: 'query',
    securityRoles: ['WH_OP'],
    inputs: [
      { name: 'BranchPlant', type: 'String', required: true },
      { name: 'ItemNumber', type: 'String', required: true },
      { name: 'Location', type: 'String', required: false },
    ],
    outputs: [{ name: 'rows', type: 'Array' }],
    stepSummary: [
      { subType: 'DATA_REQUEST', summary: 'DataRequest F41021 returning LOCN, LOTN, PQOH, UOM1' },
    ],
  },
  {
    omwObjectName: 'ORCH_INVENTORY_TRANSFER',
    description: 'Post Inventory Transfer via P4113 / W4113A.',
    mode: 'mutation',
    securityRoles: ['WH_OP'],
    inputs: [
      { name: 'BranchPlant', type: 'String', required: true },
      { name: 'ItemNumber', type: 'String', required: true },
      { name: 'FromLocation', type: 'String', required: true },
      { name: 'ToLocation', type: 'String', required: true },
      { name: 'LotNumber', type: 'String', required: false },
      { name: 'Quantity', type: 'Numeric', required: true },
      { name: 'UnitOfMeasure', type: 'String', required: false },
    ],
    outputs: [{ name: 'DocumentNumber', type: 'String' }],
    stepSummary: [
      { subType: 'FORM_REQUEST', summary: 'FormRequest P4113_W4113A Inventory Transfer' },
    ],
  },
  {
    omwObjectName: 'ORCH_GET_OPEN_PO_LINES',
    description: 'Query open Purchase Order lines from F4311.',
    mode: 'query',
    securityRoles: ['WH_OP'],
    inputs: [
      { name: 'BranchPlant', type: 'String', required: true },
      { name: 'OrderNumber', type: 'String', required: true },
      { name: 'OrderType', type: 'String', required: false },
    ],
    outputs: [{ name: 'rows', type: 'Array' }],
    stepSummary: [
      {
        subType: 'DATA_REQUEST',
        summary: 'DataRequest F4311 returning LNID, LITM, DSC1, UOPN, UOM, LOCN',
      },
    ],
  },
  {
    omwObjectName: 'ORCH_POST_PO_RECEIPT',
    description: 'Post Purchase Order Receipt via P4312 / W4312F.',
    mode: 'mutation',
    securityRoles: ['WH_OP'],
    inputs: [
      { name: 'BranchPlant', type: 'String', required: true },
      { name: 'OrderNumber', type: 'String', required: true },
      { name: 'OrderType', type: 'String', required: true },
      { name: 'LineNumber', type: 'String', required: true },
      { name: 'ReceiveQuantity', type: 'Numeric', required: true },
      { name: 'Location', type: 'String', required: true },
      { name: 'LotNumber', type: 'String', required: false },
    ],
    outputs: [{ name: 'ReceiptDocument', type: 'String' }],
    stepSummary: [{ subType: 'FORM_REQUEST', summary: 'FormRequest P4312_W4312F PO Receipts' }],
  },
  {
    omwObjectName: 'ORCH_GET_CYCLE_COUNT_LINES',
    description: 'Query Cycle Count sheet lines from F4141.',
    mode: 'query',
    securityRoles: ['WH_OP'],
    inputs: [
      { name: 'BranchPlant', type: 'String', required: true },
      { name: 'CycleNumber', type: 'String', required: true },
      { name: 'Location', type: 'String', required: false },
    ],
    outputs: [{ name: 'rows', type: 'Array' }],
    stepSummary: [
      {
        subType: 'DATA_REQUEST',
        summary: 'DataRequest F4141 returning LITM, LOCN, LOTN, TQOH, UOM1',
      },
    ],
  },
  {
    omwObjectName: 'ORCH_SUBMIT_CYCLE_COUNT',
    description: 'Post physical Cycle Count quantity (0 allowed) via P41240 / W41240A.',
    mode: 'mutation',
    securityRoles: ['WH_OP'],
    inputs: [
      { name: 'BranchPlant', type: 'String', required: true },
      { name: 'CycleNumber', type: 'String', required: true },
      { name: 'ItemNumber', type: 'String', required: true },
      { name: 'Location', type: 'String', required: true },
      { name: 'LotNumber', type: 'String', required: false },
      { name: 'CountedQuantity', type: 'Numeric', required: true },
    ],
    outputs: [{ name: 'Status', type: 'String' }],
    stepSummary: [
      { subType: 'FORM_REQUEST', summary: 'FormRequest P41240_W41240A Cycle Count Entry' },
    ],
  },
]

function udoContract(
  omwObjectName: string,
  description: string,
  mode: 'query' | 'mutation',
  securityRoles: readonly string[],
  subType: UdoStepTemplate['subType'],
  summary: string,
  inputs: UdoOrchestrationTemplate['inputs'],
): UdoOrchestrationTemplate {
  return {
    omwObjectName,
    description,
    mode,
    securityRoles,
    inputs,
    stepSummary: [{ subType, summary }],
  }
}

const LIGHTHOUSE_ORCHESTRATIONS: readonly UdoOrchestrationTemplate[] = [
  // WF 1: Cycle Count Approval
  udoContract(
    'ORCH_GET_CYCLE_COUNT_VARIANCES',
    'Query F4141 cycle count variances by BranchPlant and CycleNumber.',
    'query',
    ['INV_SUPERVISOR'],
    'DATA_REQUEST',
    'DataRequest F4141 returning CYNO, LITM, LOCN, LOTN, TQOH, CNTQ, VARIANCE_AMT, SUBMITTED_AT',
    [
      { name: 'BranchPlant', type: 'String', required: true },
      { name: 'CycleNumber', type: 'String', required: false },
    ],
  ),
  udoContract(
    'ORCH_LAUNCH_CYCLE_COUNT',
    'Launch R41411 Cycle Count Print/Select batch job.',
    'mutation',
    ['INV_SUPERVISOR'],
    'REPORT',
    'ReportRequest R41411 ZJDE0001 Cycle Count Select',
    [{ name: 'BranchPlant', type: 'String', required: true }],
  ),
  udoContract(
    'ORCH_APPROVE_COUNT_VARIANCE',
    'Approve Cycle Count variance via P41240 / W41240A.',
    'mutation',
    ['INV_SUPERVISOR', 'INV_MANAGER'],
    'FORM_REQUEST',
    'FormRequest P41240_W41240A Approve Cycle Count Variance',
    [
      { name: 'BranchPlant', type: 'String', required: true },
      { name: 'CycleNumber', type: 'String', required: true },
      { name: 'ItemNumber', type: 'String', required: true },
      { name: 'Location', type: 'String', required: true },
    ],
  ),
  udoContract(
    'ORCH_REQUEST_RECOUNT',
    'Flag Cycle Count line for floor recount via P41240 / W41240A.',
    'mutation',
    ['INV_SUPERVISOR'],
    'FORM_REQUEST',
    'FormRequest P41240_W41240A Request Recount',
    [
      { name: 'BranchPlant', type: 'String', required: true },
      { name: 'CycleNumber', type: 'String', required: true },
      { name: 'ItemNumber', type: 'String', required: true },
      { name: 'Reason', type: 'String', required: true },
    ],
  ),
  // WF 2: Customer Onboarding
  udoContract(
    'ORCH_CHECK_CUSTOMER_DUPLICATE',
    'Check duplicate F0101 Address Book accounts by AlphaName and TaxId.',
    'query',
    ['AR_CLERK'],
    'DATA_REQUEST',
    'DataRequest F0101 returning AN8, ALPH, TAX, AT1',
    [
      { name: 'AlphaName', type: 'String', required: true },
      { name: 'TaxId', type: 'String', required: false },
    ],
  ),
  udoContract(
    'ORCH_CREATE_CUSTOMER',
    'Create Address Book record via P01012 / W01012A.',
    'mutation',
    ['AR_CLERK'],
    'FORM_REQUEST',
    'FormRequest P01012_W01012A Create Address Book',
    [
      { name: 'AlphaName', type: 'String', required: true },
      { name: 'TaxId', type: 'String', required: true },
      { name: 'SearchType', type: 'String', required: true },
      { name: 'BranchPlant', type: 'String', required: true },
    ],
  ),
  udoContract(
    'ORCH_SETUP_CUSTOMER_CREDIT',
    'Configure Customer Master credit & billing defaults via P03013 / W03013B.',
    'mutation',
    ['AR_CLERK'],
    'FORM_REQUEST',
    'FormRequest P03013_W03013B Setup Customer Credit',
    [
      { name: 'AddressNumber', type: 'String', required: true },
      { name: 'CreditLimit', type: 'Numeric', required: true },
      { name: 'PaymentTerms', type: 'String', required: true },
      { name: 'CurrencyCode', type: 'String', required: true },
    ],
  ),
  udoContract(
    'ORCH_UPLOAD_CUSTOMER_W9',
    'Upload customer W-9 / credit packet to GT0101 Media Object.',
    'mutation',
    ['AR_CLERK'],
    'ATTACHMENTS',
    'AttachmentRequest GT0101 UploadFile W-9 packet',
    [
      { name: 'AddressNumber', type: 'String', required: true },
      { name: 'FileName', type: 'String', required: true },
    ],
  ),
  // WF 3: Equipment Inspection & Maintenance WO
  udoContract(
    'ORCH_GET_ASSET_DETAIL',
    'Query Equipment Master F1201 detail by AssetNumber.',
    'query',
    ['MAINT_TECH'],
    'DATA_REQUEST',
    'DataRequest F1201 returning NUMB, ASID, DL01, EQST',
    [{ name: 'AssetNumber', type: 'String', required: true }],
  ),
  udoContract(
    'ORCH_GET_ASSET_WORK_ORDERS',
    'Query recent Equipment Work Orders from F4801.',
    'query',
    ['MAINT_TECH'],
    'DATA_REQUEST',
    'DataRequest F4801 returning DOCO, DL01, SRST, PRTS',
    [{ name: 'AssetNumber', type: 'String', required: true }],
  ),
  udoContract(
    'ORCH_CREATE_CAM_WO',
    'Create Equipment Maintenance Work Order via P13714 / W13714A.',
    'mutation',
    ['MAINT_TECH'],
    'FORM_REQUEST',
    'FormRequest P13714_W13714A Create Maintenance WO',
    [
      { name: 'AssetNumber', type: 'String', required: true },
      { name: 'MeterHours', type: 'Numeric', required: true },
      { name: 'Priority', type: 'String', required: true },
      { name: 'FaultDescription', type: 'String', required: true },
    ],
  ),
  udoContract(
    'ORCH_GET_ASSET_NOTES',
    'List GT1201 Equipment Media Object notes and attachments.',
    'query',
    ['MAINT_TECH'],
    'ATTACHMENTS',
    'AttachmentRequest GT1201 List',
    [{ name: 'AssetNumber', type: 'String', required: true }],
  ),
  udoContract(
    'ORCH_ADD_ASSET_NOTE',
    'Add GT1201 Equipment inspection note.',
    'mutation',
    ['MAINT_TECH'],
    'ATTACHMENTS',
    'AttachmentRequest GT1201 AddText',
    [
      { name: 'AssetNumber', type: 'String', required: true },
      { name: 'NoteText', type: 'String', required: true },
    ],
  ),
  udoContract(
    'ORCH_UPLOAD_DEFECT_PHOTO',
    'Upload defect photo to GT4801 Work Order Media Object.',
    'mutation',
    ['MAINT_TECH'],
    'ATTACHMENTS',
    'AttachmentRequest GT4801 UploadFile',
    [
      { name: 'WorkOrderNumber', type: 'String', required: true },
      { name: 'FileName', type: 'String', required: true },
    ],
  ),
  // WF 4: AP 3-Way Match Voucher Exceptions
  udoContract(
    'ORCH_GET_AP_EXCEPTIONS',
    'Query F0411 AP voucher exceptions with variance amounts, originator (TORG), and SLA timestamps.',
    'query',
    ['AP_ANALYST'],
    'DATA_REQUEST',
    'DataRequest F0411 returning DOC, VINV, AN8, AG, VARIANCE_AMOUNT, PSTC, TORG, SUBMITTED_AT',
    [{ name: 'Company', type: 'String', required: false }],
  ),
  udoContract(
    'ORCH_AP_VOUCHER_DECISION',
    'Approve, hold, or reject AP voucher exception via P0411 / W0411A.',
    'mutation',
    ['AP_ANALYST', 'AP_MANAGER', 'AP_CONTROLLER'],
    'FORM_REQUEST',
    'FormRequest P0411_W0411A Voucher Decision',
    [
      { name: 'VoucherNumber', type: 'String', required: true },
      { name: 'RequesterUserId', type: 'String', required: true },
      { name: 'Decision', type: 'String', required: true },
      { name: 'Reason', type: 'String', required: false },
    ],
  ),
  udoContract(
    'ORCH_GET_VOUCHER_NOTES',
    'List GT0411 voucher invoice PDFs and notes.',
    'query',
    ['AP_ANALYST'],
    'ATTACHMENTS',
    'AttachmentRequest GT0411 List',
    [{ name: 'VoucherNumber', type: 'String', required: true }],
  ),
  udoContract(
    'ORCH_ADD_VOUCHER_NOTE',
    'Append audit note to GT0411 voucher Media Object.',
    'mutation',
    ['AP_ANALYST'],
    'ATTACHMENTS',
    'AttachmentRequest GT0411 AddText',
    [
      { name: 'VoucherNumber', type: 'String', required: true },
      { name: 'NoteText', type: 'String', required: true },
    ],
  ),
  // WF 5: RFID Ship Confirm
  udoContract(
    'ORCH_GET_SHIPMENT_LINES',
    'Query open shipment lines from F4211 / F4215 by ShipmentNumber.',
    'query',
    ['WH_SHIP'],
    'DATA_REQUEST',
    'DataRequest F4211 returning SHPN, DOCO, LITM, SOQS, LOCN',
    [{ name: 'ShipmentNumber', type: 'String', required: true }],
  ),
  udoContract(
    'ORCH_RFID_SHIP_CONFIRM',
    'Confirm dock shipment with EPC array and GS1-128 fields via P4205 / W4205A.',
    'mutation',
    ['WH_SHIP'],
    'FORM_REQUEST',
    'FormRequest P4205_W4205A RFID Shipment Confirmation',
    [
      { name: 'ShipmentNumber', type: 'String', required: true },
      { name: 'CarrierRoute', type: 'String', required: true },
      { name: 'CapturedEpcs', type: 'Array', required: true },
    ],
  ),
  // WF 6: Checkweigher SPC Monitor
  udoContract(
    'ORCH_GET_QA_EXCEPTIONS',
    'Query F3711 quality test results and SPC exceptions by BranchPlant.',
    'query',
    ['QA_ENG'],
    'DATA_REQUEST',
    'DataRequest F3711 filtered by MCU returning DOCO, QTST, QVAL, QPF',
    [{ name: 'BranchPlant', type: 'String', required: true }],
  ),
  udoContract(
    'ORCH_LOG_QA_EXCEPTION',
    'Record SPC out-of-control QA exception via P3711 / W3711A.',
    'mutation',
    ['QA_ENG'],
    'FORM_REQUEST',
    'FormRequest P3711_W3711A Log QA Exception',
    [
      { name: 'BranchPlant', type: 'String', required: true },
      { name: 'WorkCenter', type: 'String', required: true },
      { name: 'MeasuredWeight', type: 'Numeric', required: true },
    ],
  ),
  // WF 7: Supply Chain CafeOne Triage
  udoContract(
    'ORCH_GET_WO_IMPACTED_SO',
    'Query F4211 Sales Order lines joined by related work order RORN.',
    'query',
    ['CSR_LEAD'],
    'DATA_REQUEST',
    'DataRequest F4211 where RORN = WorkOrder returning DOCO, DCTO, LNID, LITM, PDDJ, HOLD',
    [{ name: 'WorkOrder', type: 'String', required: true }],
  ),
  udoContract(
    'ORCH_SYNC_SO_PROMISE_DATE',
    'Update Sales Order promised delivery date via P4210 / W4210A.',
    'mutation',
    ['CSR_LEAD'],
    'FORM_REQUEST',
    'FormRequest P4210_W4210A Sync Promise Date',
    [
      { name: 'OrderNumber', type: 'String', required: true },
      { name: 'OrderType', type: 'String', required: true },
      { name: 'LineNumber', type: 'String', required: true },
      { name: 'NewPromiseDate', type: 'Date', required: true },
    ],
  ),
  udoContract(
    'ORCH_HOLD_SO_CSR_REVIEW',
    'Place or release Sales Order CSR review hold via P4210 / W4210A.',
    'mutation',
    ['CSR_LEAD'],
    'FORM_REQUEST',
    'FormRequest P4210_W4210A CSR Hold Toggle',
    [
      { name: 'OrderNumber', type: 'String', required: true },
      { name: 'OrderType', type: 'String', required: true },
      { name: 'HoldCode', type: 'String', required: true },
    ],
  ),
  // WF 8: Expiring Lot QA Disposition
  udoContract(
    'ORCH_GET_EXPIRING_LOTS',
    'Query expiring F4108 lots by BranchPlant and LotStatus.',
    'query',
    ['QA_APPROVER'],
    'DATA_REQUEST',
    'DataRequest F4108 returning MCU, LITM, LOTN, LOTS, MMEJ',
    [
      { name: 'BranchPlant', type: 'String', required: true },
      { name: 'LotStatus', type: 'String', required: false },
    ],
  ),
  udoContract(
    'ORCH_GET_LOT_COA_MO',
    'List GT4108 Certificate of Analysis PDFs and QA notes.',
    'query',
    ['QA_APPROVER'],
    'ATTACHMENTS',
    'AttachmentRequest GT4108 List',
    [
      { name: 'BranchPlant', type: 'String', required: true },
      { name: 'LotNumber', type: 'String', required: true },
    ],
  ),
  udoContract(
    'ORCH_UPDATE_LOT_STATUS',
    'Update Lot Status (release/quarantine/scrap) via P4108 / W4108A.',
    'mutation',
    ['QA_APPROVER'],
    'FORM_REQUEST',
    'FormRequest P4108_W4108A Update Lot Status',
    [
      { name: 'BranchPlant', type: 'String', required: true },
      { name: 'ItemNumber', type: 'String', required: true },
      { name: 'LotNumber', type: 'String', required: true },
      { name: 'NewLotStatus', type: 'String', required: true },
    ],
  ),
  udoContract(
    'ORCH_ADD_LOT_QA_NOTE',
    'Add QA disposition audit note to GT4108 Media Object.',
    'mutation',
    ['QA_APPROVER'],
    'ATTACHMENTS',
    'AttachmentRequest GT4108 AddText',
    [
      { name: 'BranchPlant', type: 'String', required: true },
      { name: 'LotNumber', type: 'String', required: true },
      { name: 'NoteText', type: 'String', required: true },
    ],
  ),
]

const IGNITION_ORCHESTRATIONS: readonly UdoOrchestrationTemplate[] = [
  udoContract(
    'ORCH_P48013_WO_Detail',
    'Query F4801 work order header for Ignition HMI completion station.',
    'query',
    ['MES_OP'],
    'DATA_REQUEST',
    'DataRequest F4801 returning DOCO, MCU, LITM, UORG, SOQS, SRST',
    [
      { name: 'WorkOrderNumber', type: 'String', required: true },
      { name: 'BranchPlant', type: 'String', required: true },
    ],
  ),
  udoContract(
    'ORCH_P31114_WO_Complete',
    'Post shop-floor work order completion via P31114 / W31114A.',
    'mutation',
    ['MES_OP'],
    'FORM_REQUEST',
    'FormRequest P31114_W31114A Work Order Completion',
    [
      { name: 'WorkOrderNumber', type: 'String', required: true },
      { name: 'BranchPlant', type: 'String', required: true },
      { name: 'QuantityCompleted', type: 'Numeric', required: true },
      { name: 'LotNumber', type: 'String', required: false },
    ],
  ),
  udoContract(
    'ORCH_P31114_Report_Scrap',
    'Post shop-floor work order scrap quantity and reason via P31114 / W31114A.',
    'mutation',
    ['MES_OP'],
    'FORM_REQUEST',
    'FormRequest P31114_W31114A Report Scrap',
    [
      { name: 'WorkOrderNumber', type: 'String', required: true },
      { name: 'BranchPlant', type: 'String', required: true },
      { name: 'ScrapQuantity', type: 'Numeric', required: true },
      { name: 'ReasonCode', type: 'String', required: true },
    ],
  ),
  udoContract(
    'ORCH_F41021_Lot_Availability',
    'Query F41021 component lot availability for Ignition material issue station.',
    'query',
    ['MES_OP'],
    'DATA_REQUEST',
    'DataRequest F41021 returning LOCN, LOTN, PQOH, LOTS',
    [
      { name: 'BranchPlant', type: 'String', required: true },
      { name: 'ItemNumber', type: 'String', required: true },
    ],
  ),
  udoContract(
    'ORCH_P31113_Material_Issue',
    'Issue component lot inventory to work order via P31113 / W31113A.',
    'mutation',
    ['MES_OP'],
    'FORM_REQUEST',
    'FormRequest P31113_W31113A Material Issue',
    [
      { name: 'WorkOrderNumber', type: 'String', required: true },
      { name: 'BranchPlant', type: 'String', required: true },
      { name: 'ItemNumber', type: 'String', required: true },
      { name: 'LotNumber', type: 'String', required: true },
      { name: 'Quantity', type: 'Numeric', required: true },
    ],
  ),
  udoContract(
    'ORCH_F00165_List_Notes',
    'List GT4801 shop-floor work order instructions and attachments.',
    'query',
    ['MES_OP'],
    'ATTACHMENTS',
    'AttachmentRequest GT4801 List',
    [{ name: 'WorkOrderNumber', type: 'String', required: true }],
  ),
]

function sha256Hex(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex')
}

function inferStepSubType(summary: string): UdoStepTemplate['subType'] {
  if (/^AttachmentRequest/i.test(summary)) {
    return 'ATTACHMENTS'
  }
  if (/^ReportRequest/i.test(summary)) {
    return 'REPORT'
  }
  if (/^FormRequest|^TableUpdate/i.test(summary)) {
    return 'FORM_REQUEST'
  }
  return 'DATA_REQUEST'
}

function buildUdoJson(
  template: UdoOrchestrationTemplate,
  productCode: string,
  version: string,
): string {
  const orchestrationSteps = template.stepSummary.map((entry, idx) => {
    const summary = typeof entry === 'string' ? entry : entry.summary
    const subType = typeof entry === 'string' ? inferStepSubType(summary) : entry.subType
    return {
      sequence: idx + 1,
      type: 'ServiceRequest',
      subType,
      udoName: `SREQ_${template.omwObjectName}_${idx + 1}`,
      name: `${template.omwObjectName}_STEP_${idx + 1}`,
      description: summary,
    }
  })
  const orchestrationInputs = template.inputs.map((inp) => ({
    name: inp.name,
    type: inp.type,
    required: inp.required,
  }))
  const orchestrationOutputs = (template.outputs ?? []).map((out) => ({
    name: out.name,
    type: out.type,
  }))
  const payload = {
    schema: 'rondo-jde-udo-v2',
    udoType: 'ORCH',
    omwObjectName: template.omwObjectName,
    name: template.omwObjectName,
    shortDesc: template.description,
    description: template.description,
    productCode,
    version,
    mode: template.mode,
    recommendedSecurityRoles: template.securityRoles,
    orchestrationInputs,
    orchestrationOutputs,
    orchestrationSteps,
    orchestration: {
      name: template.omwObjectName,
      description: template.description,
      inputFormat: 'inputs',
      inputs: orchestrationInputs,
      outputs: orchestrationOutputs,
      orchestrationSteps,
    },
  }
  return `${JSON.stringify(payload, null, 2)}\n`
}

function buildImportScript(projectName: string): string {
  return `#!/usr/bin/env node
// Guarded DV-only UDO import helper for ${projectName}.
// Usage:
//   JDE_STUDIO_URL=https://ais.dv.example.com JDE_STUDIO_TOKEN=<token> JDE_ENV=JDV920 node scripts/import-udos.mjs [--dry-run]

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const dryRun = process.argv.includes('--dry-run')
const baseUrl = (process.env.JDE_STUDIO_URL || '').replace(/\\/$/, '')
const token = process.env.JDE_STUDIO_TOKEN || ''
const envName = process.env.JDE_ENV || 'JDV920'

if (!/^J?DV|DEV|SANDBOX/i.test(envName)) {
  process.stderr.write(\`Refusing direct UDO import into non-DV environment "\${envName}". Promote through OMW instead.\\n\`)
  process.exit(1)
}

const manifest = JSON.parse(readFileSync(resolve(import.meta.dirname, '..', 'omw-project.manifest.json'), 'utf8'))
const udos = manifest.objects.filter((o) => o.objectType === 'UDO_ORCH')

if (dryRun || !baseUrl || !token) {
  process.stdout.write(\`[dry-run] Would import \${udos.length} UDO definitions from \${manifest.projectName} into \${envName}\\n\`)
  for (const item of udos) {
    process.stdout.write(\`  - \${item.name} (\${item.path})\\n\`)
  }
  if (!dryRun) {
    process.stderr.write('Set JDE_STUDIO_URL (HTTPS) and JDE_STUDIO_TOKEN to execute import.\\n')
    process.exit(1)
  }
  process.exit(0)
}

if (!baseUrl.startsWith('https://')) {
  process.stderr.write('JDE_STUDIO_URL must use https://\\n')
  process.exit(1)
}

for (const item of udos) {
  const udoBody = readFileSync(resolve(import.meta.dirname, '..', item.path), 'utf8')
  const res = await fetch(\`\${baseUrl}/jderest/studio/udo/save/ORCH\`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'jde-AIS-Auth': token,
      'jde-AIS-Auth-Device': 'JDE__Studio',
    },
    body: udoBody,
  })
  if (!res.ok) {
    process.stderr.write(\`Failed importing \${item.name}: HTTP \${res.status}\\n\`)
    process.exit(1)
  }
  process.stdout.write(\`Imported \${item.name} -> HTTP \${res.status}\\n\`)
}
`
}

function buildCncRunbook(
  projectName: string,
  productCode: string,
  version: string,
  environment: string,
  udoNames: readonly string[],
): string {
  return `# CNC Import Runbook — ${projectName} (v${version})

- **OMW Project:** \`${projectName}\`
- **Product Code:** \`${productCode}\`
- **Initial Target Environment:** \`${environment}\`
- **Minimum Tools Release:** JD Edwards EnterpriseOne Tools 9.2.26+

## 1. Create Data Dictionary & Database Objects (OMW)
1. Create OMW Project \`${projectName}\` in \`${environment}\`.
2. Create Table \`F55STACKS\` from \`schema/F55STACKS.table.json\` (Primary Key: \`KY\`, \`ROLE\`) and generate in DV/PY/PD (\`GH9011\`).
3. Create Business View \`V55STACKS\` from \`schema/V55STACKS.view.json\`.
4. Create Media Object Data Structure \`GT55STACKS\` from \`schema/GT55STACKS.gt.json\` (Key 1: \`OBNM\`).

## 2. Import Orchestrator Studio UDO Definitions
Import each JSON definition under \`udo/\` via Orchestrator Studio **Tools → Import** or run the DV-only helper:
\`\`\`sh
JDE_STUDIO_URL=https://ais.dv.example.com JDE_STUDIO_TOKEN=<token> JDE_ENV=${environment} node scripts/import-udos.mjs --dry-run
\`\`\`

Included UDO objects:
${udoNames.map((n) => `- \`${n}\``).join('\n')}

## 3. UDO Security & Verification
1. Grant **View + Run** security (\`P00950\` / \`P98220U\`) on query orchestrations to operator roles.
2. Restrict \`E1STACKS_ORCH_PUBLISH\` and \`E1STACKS_ORCH_ROLLBACK\` strictly to \`E1STACKS_ADMIN\`.
3. Open Rondo Studio → **Health** and verify all 5 read-only probes pass before promoting \`${projectName}\` via OMW (\`DV → PY → PD\`).
`
}

function collectSelectedUdos(options: JdeSetupKitOptions): readonly UdoOrchestrationTemplate[] {
  const includeWarehouse = options.includeWarehouse ?? true
  const includeLighthouse = options.includeLighthouse ?? includeWarehouse
  const includeIgnition = options.includeIgnition ?? includeWarehouse
  return [
    ...CATALOG_ORCHESTRATIONS,
    ...(includeWarehouse ? WAREHOUSE_ORCHESTRATIONS : []),
    ...(includeLighthouse ? LIGHTHOUSE_ORCHESTRATIONS : []),
    ...(includeIgnition ? IGNITION_ORCHESTRATIONS : []),
  ]
}

/** Builds deterministic, importable JDE OMW manifest, schema specs, UDO JSONs, and CNC runbook. */
export function buildJdeSetupKitFiles(options: JdeSetupKitOptions): Record<string, string> {
  const projectName = (options.projectName?.trim() || 'E1STACKS_BASE').toUpperCase()
  const productCode = (options.productCode?.trim() || '55').toUpperCase()
  const environment = (options.environment?.trim() || 'JDV920').toUpperCase()
  const udos = collectSelectedUdos(options)

  const files: Record<string, string> = {}

  files['schema/F55STACKS.table.json'] = `${JSON.stringify(
    {
      schema: 'rondo-jde-table-v1',
      objectType: 'TBLE',
      name: 'F55STACKS',
      productCode,
      description: 'Rondo Mode A Published Stacks Catalog',
      primaryKey: ['KY', 'ROLE'],
      columns: F55STACKS_COLUMNS,
    },
    null,
    2,
  )}\n`

  files['schema/V55STACKS.view.json'] = `${JSON.stringify(
    {
      schema: 'rondo-jde-bsvw-v1',
      objectType: 'BSVW',
      name: 'V55STACKS',
      baseTable: 'F55STACKS',
      productCode,
      description: 'Business View over F55STACKS for AIS DataBrowse',
      columns: F55STACKS_COLUMNS.map((c) => c.column),
    },
    null,
    2,
  )}\n`

  files['schema/GT55STACKS.gt.json'] = `${JSON.stringify(
    {
      schema: 'rondo-jde-gt-v1',
      objectType: 'GT',
      name: 'GT55STACKS',
      productCode,
      description:
        'Media Object Data Structure storing validated StackSpec JSON or signed envelopes',
      keys: [
        {
          sequence: 1,
          alias: 'OBNM',
          description: 'Media Object key (<STACK_ID> or <STACK_ID>_v<VERSION>)',
        },
      ],
      maxRecommendedBytes: 512_000,
    },
    null,
    2,
  )}\n`

  for (const udo of udos) {
    files[`udo/${udo.omwObjectName}.udo.json`] = buildUdoJson(udo, productCode, options.version)
  }

  files['scripts/import-udos.mjs'] = buildImportScript(projectName)
  files['CNC_IMPORT_RUNBOOK.md'] = buildCncRunbook(
    projectName,
    productCode,
    options.version,
    environment,
    udos.map((u) => u.omwObjectName),
  )

  const objectEntries = [
    {
      objectType: 'TBLE',
      name: 'F55STACKS',
      productCode,
      path: 'schema/F55STACKS.table.json',
      sha256: sha256Hex(files['schema/F55STACKS.table.json']),
    },
    {
      objectType: 'BSVW',
      name: 'V55STACKS',
      productCode,
      path: 'schema/V55STACKS.view.json',
      sha256: sha256Hex(files['schema/V55STACKS.view.json']),
    },
    {
      objectType: 'GT',
      name: 'GT55STACKS',
      productCode,
      path: 'schema/GT55STACKS.gt.json',
      sha256: sha256Hex(files['schema/GT55STACKS.gt.json']),
    },
    ...udos.map((u) => {
      const path = `udo/${u.omwObjectName}.udo.json`
      return {
        objectType: 'UDO_ORCH',
        name: u.omwObjectName,
        productCode,
        mode: u.mode,
        securityRoles: u.securityRoles,
        path,
        sha256: sha256Hex(files[path] ?? ''),
      }
    }),
  ]

  files['contracts/jde-contract-manifest.json'] = `${JSON.stringify(
    {
      schema: 'rondo-jde-contracts-v1',
      version: options.version,
      contracts: generateSetupKitContractManifest(),
    },
    null,
    2,
  )}\n`

  files['omw-project.manifest.json'] = `${JSON.stringify(
    {
      schema: 'rondo-omw-kit-v1',
      projectName,
      productCode,
      version: options.version,
      initialEnvironment: environment,
      toolsMinimum: '9.2.26',
      contractManifestPath: 'contracts/jde-contract-manifest.json',
      contractManifestSha256: sha256Hex(files['contracts/jde-contract-manifest.json']),
      objects: objectEntries,
    },
    null,
    2,
  )}\n`

  return files
}

/** Writes the customer installer kit as an exploded directory + deterministic `.zip` (OMW `.par`-style archive). */
export function writeJdeSetupKitBundle(
  options: JdeSetupKitOptions & { readonly outputDir: string },
): JdeSetupKitResult {
  const files = buildJdeSetupKitFiles(options)
  const outRoot = resolve(options.outputDir)
  const explodedDir = join(outRoot, `rondo-jde-setup-kit-${options.version}`)
  mkdirSync(explodedDir, { recursive: true })

  const sortedPaths = Object.keys(files).sort()
  const zipEntries: ZipEntry[] = []
  for (const relPath of sortedPaths) {
    const content = files[relPath] ?? ''
    const targetFile = join(explodedDir, relPath)
    mkdirSync(dirname(targetFile), { recursive: true })
    writeFileSync(targetFile, content, 'utf8')
    zipEntries.push({ path: relPath, data: Buffer.from(content, 'utf8') })
  }

  const zipBytes = createZip(zipEntries)
  const outputZipPath = join(outRoot, `rondo-jde-setup-kit-${options.version}.zip`)
  writeFileSync(outputZipPath, zipBytes)

  return {
    outputZipPath,
    manifestPath: join(explodedDir, 'omw-project.manifest.json'),
    fileCount: sortedPaths.length,
    byteLength: zipBytes.byteLength,
    files: sortedPaths,
  }
}

function parseCliFlag(args: readonly string[], prefix: string): string | undefined {
  const found = args.find((arg) => arg.startsWith(prefix))
  return found ? found.slice(prefix.length) : undefined
}

const isMain =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isMain) {
  const args = process.argv.slice(2)
  const version = parseCliFlag(args, '--version=') ?? '1.0.0'
  const outDir = parseCliFlag(args, '--out=') ?? resolve(process.cwd(), 'release/jde-setup-kit')
  const projectName = parseCliFlag(args, '--project=')
  const productCode = parseCliFlag(args, '--product=')
  const environment = parseCliFlag(args, '--env=')
  const includeWarehouse = !args.includes('--catalog-only')
  const result = writeJdeSetupKitBundle({
    version,
    outputDir: outDir,
    projectName,
    productCode,
    environment,
    includeWarehouse,
  })
  process.stdout.write(
    `Built JDE Setup Kit (${result.fileCount} files, ${result.byteLength} bytes): ${result.outputZipPath}\n`,
  )
}
