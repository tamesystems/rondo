import type { FormFieldSpec, OrchestrationBinding } from './spec.ts'
import { createUniqueId } from './stack-patch.ts'

// Built-in JD Edwards EnterpriseOne Data Dictionary catalog, common object directory, direct
// F0005 UDC DataService builder, and CaféOne parent-form interconnect presets.

export interface JdeDataDictionaryEntry {
  readonly alias: string
  readonly label: string
  readonly description: string
  readonly fieldKind: FormFieldSpec['kind']
  readonly maxLength: number
  readonly decimals?: number | undefined
  readonly preserveLeadingZeros?: boolean | undefined
  readonly udc?: { readonly productCode: string; readonly userDefinedCodes: string } | undefined
  readonly sampleValue: string
}

export interface JdeObjectCatalogEntry {
  readonly objectName: string
  readonly kind: 'table' | 'form'
  readonly title: string
  readonly systemCode: string
  readonly returnControlIDs?: string | undefined
  readonly keyFields: readonly string[]
  readonly description: string
}

export interface CafeOneParentRowPreset {
  readonly formId: string
  readonly title: string
  readonly interconnects: readonly {
    readonly id: string
    readonly alias: string
    readonly label: string
  }[]
  readonly sampleRows: readonly Readonly<Record<string, string>>[]
}

export const JDE_DATA_DICTIONARY: readonly JdeDataDictionaryEntry[] = [
  {
    alias: 'MCU',
    label: 'Branch / Plant',
    description: 'Business Unit / Warehouse Branch',
    fieldKind: 'text',
    maxLength: 12,
    preserveLeadingZeros: true,
    sampleValue: '00030',
  },
  {
    alias: 'LITM',
    label: '2nd Item Number',
    description: 'Primary user-facing SKU / Item Number',
    fieldKind: 'text',
    maxLength: 25,
    preserveLeadingZeros: true,
    sampleValue: '210-STL-045',
  },
  {
    alias: 'ITM',
    label: 'Short Item Number',
    description: 'Numeric short item ID',
    fieldKind: 'text',
    maxLength: 8,
    sampleValue: '72101',
  },
  {
    alias: 'LOCN',
    label: 'Location',
    description: 'Warehouse bin / aisle location',
    fieldKind: 'text',
    maxLength: 20,
    sampleValue: 'A-01-02',
  },
  {
    alias: 'LOTN',
    label: 'Lot / Serial Number',
    description: 'Inventory lot or batch number',
    fieldKind: 'text',
    maxLength: 30,
    preserveLeadingZeros: true,
    sampleValue: 'LOT-2026-081A',
  },
  {
    alias: 'LOTS',
    label: 'Lot Status Code',
    description: 'Quality quarantine / release status',
    fieldKind: 'select',
    maxLength: 1,
    udc: { productCode: '41', userDefinedCodes: 'L' },
    sampleValue: 'Q',
  },
  {
    alias: 'MMEJ',
    label: 'Lot Expiration Date',
    description: 'Lot expiration date (JDE Julian)',
    fieldKind: 'date',
    maxLength: 6,
    sampleValue: '2026-12-10',
  },
  {
    alias: 'AN8',
    label: 'Address Number',
    description: 'Customer / Supplier / Employee AB#',
    fieldKind: 'text',
    maxLength: 8,
    preserveLeadingZeros: true,
    sampleValue: '00424200',
  },
  {
    alias: 'DOCO',
    label: 'Order Number',
    description: 'Sales, Purchase, or Work Order #',
    fieldKind: 'text',
    maxLength: 8,
    preserveLeadingZeros: true,
    sampleValue: '00240118',
  },
  {
    alias: 'DCTO',
    label: 'Order Type',
    description: 'Document / Order Type UDC 00/DT',
    fieldKind: 'select',
    maxLength: 2,
    udc: { productCode: '00', userDefinedCodes: 'DT' },
    sampleValue: 'SO',
  },
  {
    alias: 'KCOO',
    label: 'Order Company',
    description: 'Document key company',
    fieldKind: 'text',
    maxLength: 5,
    preserveLeadingZeros: true,
    sampleValue: '00001',
  },
  {
    alias: 'HOLD',
    label: 'Hold Orders Code',
    description: 'Sales / Credit hold code UDC 42/HC',
    fieldKind: 'select',
    maxLength: 2,
    udc: { productCode: '42', userDefinedCodes: 'HC' },
    sampleValue: 'C1',
  },
  {
    alias: 'OTOT',
    label: 'Order Gross Amount',
    description: 'Total order monetary amount',
    fieldKind: 'number',
    maxLength: 15,
    decimals: 2,
    sampleValue: '14850.00',
  },
  {
    alias: 'UORG',
    label: 'Units Ordered',
    description: 'Transaction / order quantity',
    fieldKind: 'quantity',
    maxLength: 15,
    decimals: 2,
    sampleValue: '24',
  },
  {
    alias: 'PQOH',
    label: 'Quantity On Hand',
    description: 'Primary stock quantity on hand',
    fieldKind: 'number',
    maxLength: 15,
    decimals: 2,
    sampleValue: '120',
  },
  {
    alias: 'PCOM',
    label: 'Quantity Committed',
    description: 'Hard + soft committed stock',
    fieldKind: 'number',
    maxLength: 15,
    decimals: 2,
    sampleValue: '35',
  },
  {
    alias: 'CRCD',
    label: 'Currency Code',
    description: 'ISO currency code',
    fieldKind: 'text',
    maxLength: 3,
    sampleValue: 'USD',
  },
  {
    alias: 'PST',
    label: 'Pay Status Code',
    description: 'AP/AR payment status UDC 00/PS',
    fieldKind: 'select',
    maxLength: 1,
    udc: { productCode: '00', userDefinedCodes: 'PS' },
    sampleValue: 'A',
  },
  {
    alias: 'VINV',
    label: 'Supplier Invoice',
    description: 'Vendor invoice reference number',
    fieldKind: 'text',
    maxLength: 25,
    sampleValue: 'INV-884102',
  },
  {
    alias: 'PRIO',
    label: 'Work Order Priority',
    description: 'Maintenance/WO priority UDC 00/PR',
    fieldKind: 'select',
    maxLength: 1,
    udc: { productCode: '00', userDefinedCodes: 'PR' },
    sampleValue: '2',
  },
  {
    alias: 'EQST',
    label: 'Equipment Status',
    description: 'CAM Asset status UDC 12/ES',
    fieldKind: 'select',
    maxLength: 2,
    udc: { productCode: '12', userDefinedCodes: 'ES' },
    sampleValue: 'AV',
  },
  {
    alias: 'NUMB',
    label: 'Asset Number',
    description: 'Equipment master numeric ID',
    fieldKind: 'text',
    maxLength: 8,
    preserveLeadingZeros: true,
    sampleValue: '00010482',
  },
  {
    alias: 'TRDJ',
    label: 'Order Date',
    description: 'Transaction / Order date (JDE Julian)',
    fieldKind: 'date',
    maxLength: 6,
    sampleValue: '2026-12-01',
  },
  {
    alias: 'DRQJ',
    label: 'Requested Date',
    description: 'Requested ship/delivery date',
    fieldKind: 'date',
    maxLength: 6,
    sampleValue: '2026-12-20',
  },
]

export const JDE_COMMON_OBJECTS: readonly JdeObjectCatalogEntry[] = [
  {
    objectName: 'F4108',
    kind: 'table',
    title: 'Lot Master',
    systemCode: '41',
    returnControlIDs: 'F4108.MCU|F4108.LOTN|F4108.ITM|F4108.LOTS|F4108.MMEJ|F4108.UPMJ',
    keyFields: ['MCU', 'LOTN', 'ITM'],
    description: 'Lot expiration dates, status holds, and retest controls',
  },
  {
    objectName: 'F4201',
    kind: 'table',
    title: 'Sales Order Header',
    systemCode: '42',
    returnControlIDs: 'F4201.DOCO|F4201.DCTO|F4201.AN8|F4201.MCU|F4201.HOLD|F4201.OTOT|F4201.CRCD',
    keyFields: ['DOCO', 'DCTO', 'KCOO'],
    description: 'Open sales orders, credit/margin holds, and totals',
  },
  {
    objectName: 'F4211',
    kind: 'table',
    title: 'Sales Order Detail',
    systemCode: '42',
    returnControlIDs:
      'F4211.DOCO|F4211.DCTO|F4211.LNID|F4211.LITM|F4211.UORG|F4211.AEXP|F4211.NXTR',
    keyFields: ['DOCO', 'DCTO', 'LNID'],
    description: 'Sales order line items, promised dates, and status codes',
  },
  {
    objectName: 'F4101',
    kind: 'table',
    title: 'Item Master',
    systemCode: '41',
    returnControlIDs: 'F4101.ITM|F4101.LITM|F4101.DSC1|F4101.UOM1|F4101.STKT',
    keyFields: ['ITM', 'LITM'],
    description: 'Master SKU definitions, descriptions, and stocking types',
  },
  {
    objectName: 'F41021',
    kind: 'table',
    title: 'Item Location File',
    systemCode: '41',
    returnControlIDs: 'F41021.ITM|F41021.MCU|F41021.LOCN|F41021.LOTN|F41021.PQOH|F41021.PCOM',
    keyFields: ['ITM', 'MCU', 'LOCN', 'LOTN'],
    description: 'Branch/plant on-hand inventory and commitments',
  },
  {
    objectName: 'F4801',
    kind: 'table',
    title: 'Work Order Master',
    systemCode: '48',
    returnControlIDs: 'F4801.DOCO|F4801.DCTO|F4801.MCU|F4801.LITM|F4801.SRST|F4801.UORG|F4801.DRQJ',
    keyFields: ['DOCO', 'DCTO'],
    description: 'Manufacturing & maintenance work orders',
  },
  {
    objectName: 'F0101',
    kind: 'table',
    title: 'Address Book Master',
    systemCode: '01',
    returnControlIDs: 'F0101.AN8|F0101.ALPH|F0101.AT1|F0101.TAX|F0101.MCU',
    keyFields: ['AN8'],
    description: 'Customers, suppliers, employees, and plants',
  },
  {
    objectName: 'F03B11',
    kind: 'table',
    title: 'Customer Ledger (A/R)',
    systemCode: '03B',
    returnControlIDs: 'F03B11.AN8|F03B11.DOC|F03B11.DCT|F03B11.AG|F03B11.AAP|F03B11.CRCD',
    keyFields: ['DOC', 'DCT', 'KCO'],
    description: 'Open accounts receivable invoices and aging balances',
  },
  {
    objectName: 'F0411',
    kind: 'table',
    title: 'Accounts Payable Ledger',
    systemCode: '04',
    returnControlIDs: 'F0411.AN8|F0411.DOC|F0411.VINV|F0411.AG|F0411.AAP|F0411.PST',
    keyFields: ['DOC', 'DCT', 'KCO'],
    description: 'Supplier vouchers, 3-way match holds, and pay status',
  },
  {
    objectName: 'F4311',
    kind: 'table',
    title: 'Purchase Order Detail',
    systemCode: '43',
    returnControlIDs: 'F4311.DOCO|F4311.DCTO|F4311.AN8|F4311.LITM|F4311.UORG|F4311.AEXP',
    keyFields: ['DOCO', 'DCTO', 'LNID'],
    description: 'Open PO lines, buyer branches, and receipt status',
  },
  {
    objectName: 'F1201',
    kind: 'table',
    title: 'Asset Master (CAM)',
    systemCode: '12',
    returnControlIDs: 'F1201.NUMB|F1201.ASII|F1201.DL01|F1201.MCU|F1201.EQST',
    keyFields: ['NUMB'],
    description: 'Plant equipment, serial numbers, and maintenance status',
  },
  {
    objectName: 'F0005',
    kind: 'table',
    title: 'User Defined Codes (UDC)',
    systemCode: '00',
    returnControlIDs: 'F0005.DRSY|F0005.DRRT|F0005.DRKY|F0005.DRDL01',
    keyFields: ['DRSY', 'DRRT', 'DRKY'],
    description: 'Direct zero-orchestration UDC lookup table',
  },
  {
    objectName: 'P4108_W4108A',
    kind: 'form',
    title: 'Lot Master Revisions',
    systemCode: '41',
    keyFields: ['MCU', 'LOTN', 'LOTS'],
    description: 'Standard form for updating lot status and expiration',
  },
  {
    objectName: 'P4114_W4114A',
    kind: 'form',
    title: 'Inventory Adjustments',
    systemCode: '41',
    keyFields: ['MCU', 'LITM', 'LOCN', 'UORG'],
    description: 'Post cycle count or scrap inventory adjustments',
  },
]

export const JDE_CAFEONE_PRESETS: readonly CafeOneParentRowPreset[] = [
  {
    formId: 'P4210_W4210E',
    title: 'P4210 — Sales Order Inquiry',
    interconnects: [
      { id: '1', alias: 'DOCO', label: 'Order Number (1)' },
      { id: '2', alias: 'DCTO', label: 'Order Type (2)' },
      { id: '3', alias: 'AN8', label: 'Customer AB# (3)' },
      { id: '4', alias: 'MCU', label: 'Branch / Plant (4)' },
    ],
    sampleRows: [
      { '1': '00240118', '2': 'SO', '3': '00424200', '4': '00030' },
      { '1': '00240145', '2': 'SO', '3': '00518000', '4': '00020' },
    ],
  },
  {
    formId: 'P48013_W48013J',
    title: 'P48013 — Work Order Search',
    interconnects: [
      { id: '1', alias: 'DOCO', label: 'Work Order # (1)' },
      { id: '2', alias: 'MCU', label: 'Branch / Plant (2)' },
      { id: '3', alias: 'LITM', label: 'Item Number (3)' },
    ],
    sampleRows: [
      { '1': '00718402', '2': '00030', '3': '210-STL-045' },
      { '1': '00718419', '2': '00030', '3': '330-AL-110' },
    ],
  },
  {
    formId: 'P4108_W4108A',
    title: 'P4108 — Lot Master Inquiry',
    interconnects: [
      { id: '1', alias: 'MCU', label: 'Branch / Plant (1)' },
      { id: '2', alias: 'LOTN', label: 'Lot Number (2)' },
      { id: '3', alias: 'ITM', label: 'Short Item (3)' },
    ],
    sampleRows: [
      { '1': '00030', '2': 'LOT-2026-081A', '3': '72101' },
      { '1': '00020', '2': 'LOT-2026-094B', '3': '4201' },
    ],
  },
]

/** Searches the built-in JD Edwards Data Dictionary catalog by alias, label, description, or UDC. */
export function lookupJdeDataDictionary(query: string): readonly JdeDataDictionaryEntry[] {
  const clean = query.trim().toLowerCase()
  if (clean === '') {
    return JDE_DATA_DICTIONARY
  }
  return JDE_DATA_DICTIONARY.filter((entry) => {
    const udcCode = entry.udc ? `${entry.udc.productCode}/${entry.udc.userDefinedCodes}` : ''
    return (
      entry.alias.toLowerCase().includes(clean) ||
      entry.label.toLowerCase().includes(clean) ||
      entry.description.toLowerCase().includes(clean) ||
      udcCode.toLowerCase().includes(clean)
    )
  })
}

/** Searches common JDE tables and forms by object ID, title, system code, or business description. */
export function searchJdeObjects(query: string): readonly JdeObjectCatalogEntry[] {
  const clean = query.trim().toLowerCase()
  if (clean === '') {
    return JDE_COMMON_OBJECTS
  }
  return JDE_COMMON_OBJECTS.filter(
    (entry) =>
      entry.objectName.toLowerCase().includes(clean) ||
      entry.title.toLowerCase().includes(clean) ||
      entry.systemCode.toLowerCase().includes(clean) ||
      entry.description.toLowerCase().includes(clean),
  )
}

/** Builds a FormFieldSpec pre-populated from a JD Edwards Data Dictionary alias. */
export function buildFieldFromDdAlias(
  alias: string,
  existingIds: readonly string[],
): FormFieldSpec | undefined {
  const entry = JDE_DATA_DICTIONARY.find(
    (d) => d.alias.toUpperCase() === alias.trim().toUpperCase(),
  )
  if (entry === undefined) {
    return undefined
  }
  const id = createUniqueId('fld', entry.alias.toLowerCase(), new Set(existingIds))
  return {
    id,
    kind: entry.fieldKind,
    label: entry.label,
    stateKey: entry.alias.toLowerCase(),
    placeholder: `e.g. ${entry.sampleValue}`,
    hint: entry.udc
      ? `JDE DD ${entry.alias} · UDC ${entry.udc.productCode}/${entry.udc.userDefinedCodes}`
      : `JDE DD ${entry.alias} (max ${entry.maxLength}${entry.preserveLeadingZeros ? ', preserves leading zeros' : ''})`,
    maxLength: entry.maxLength,
    ddAlias: entry.alias,
    ...(entry.decimals !== undefined ? { decimals: entry.decimals } : {}),
    metadataSource: 'jde',
    ...(entry.udc
      ? {
          udc: {
            sy: entry.udc.productCode,
            rt: entry.udc.userDefinedCodes,
          },
        }
      : {}),
  }
}

/** Builds a direct zero-orchestration AIS v2 Data Service binding against F0005 for a UDC table. */
export function buildDirectF0005UdcBinding(
  productCode: string,
  userDefinedCodes: string,
): { readonly key: string; readonly binding: OrchestrationBinding } {
  const sy = productCode.trim().toUpperCase()
  const rt = userDefinedCodes.trim().toUpperCase()
  const key = `udc_${sy}_${rt}`.toLowerCase().replaceAll(/[^a-z0-9_]/g, '_')
  return {
    key,
    binding: {
      name: `DATASERVICE_F0005_${sy}_${rt}`,
      label: `UDC ${sy}/${rt} (Direct F0005)`,
      mode: 'query',
      inputFormat: 'inputs',
      resultPath: 'fs_DATABROWSE_F0005.data.gridData.rowset',
      dataService: {
        targetName: 'F0005',
        targetType: 'table',
        maxPageSize: 200,
        returnControlIDs: 'F0005.DRKY|F0005.DRDL01',
        matchType: 'MATCH_ALL',
        queryConditions: [
          { field: 'F0005.DRSY', operator: 'EQUAL', valueInput: 'productCode', defaultValue: sy },
          {
            field: 'F0005.DRRT',
            operator: 'EQUAL',
            valueInput: 'userDefinedCodes',
            defaultValue: rt,
          },
        ],
        orderBy: [{ field: 'F0005.DRKY', direction: 'ASC' }],
      },
    },
  }
}
