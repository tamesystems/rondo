import type { ColumnFormat, FactItemSpec, StackBlock, TableColumnSpec } from './spec.ts'

// Pure JD Edwards AIS response inspector.
// Walks live or pasted AIS JSON replies to detect `rowset` paths, returned columns,
// and display formats while preserving leading-zero JDE IDs strictly as `text`.

export interface DetectedColumn {
  readonly key: string
  readonly label: string
  readonly sample: string
  readonly format: ColumnFormat
}

export interface DetectedReplyShape {
  readonly resultPath?: string | undefined
  readonly rowCount: number
  readonly columns: readonly DetectedColumn[]
  /** Sample rows (up to 20) from the detected rowset for live Design-mode preview. */
  readonly sampleRows?: readonly Readonly<Record<string, unknown>>[] | undefined
}

const JDE_TABLE_PREFIX = /^[FV]\d{2}[A-Z0-9]{2,5}_/i
const JDE_ID_KEY =
  /(?:^|_)(?:MCU|OMCU|DOCO|DCTO|KCOO|KCO|AN8|SHAN|LITM|AITM|ITM|LOTN|LOCN|UKID|LNID|CO|AID|ANI|OBJ|SUB|VINV|PST|ID|NUM|NUMBER|CODE|ZIP|PHONE|SERIAL|PALLET|TICKET|CLOCK)(?:$|_)/i
const CURRENCY_KEY =
  /(?:^|_)(?:AMT|AMOUNT|OTOT|AEXP|UPRC|UNCS|ACST|AG|AAP|AA|ADSC|PRICE|COST|TOTAL|BAL|BALANCE)(?:$|_)/i
const PERCENT_KEY = /(?:^|_)(?:PCT|PERCENT|RATE|MARGIN|RATIO)(?:$|_)/i
const DATE_KEY = /(?:^|_)(?:DATE|DT|DRQJ|TRDJ|IVD|DGL|DGJ|DDJ|DDNJ|PDDJ|RCDJ|ADDJ|UPMJ)(?:$|_)/i
const ISO_OR_JDE_DATE = /^(?:\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{2,4})$/
const JDE_JULIAN_SAMPLE = /^[012]\d{2}(?:00[1-9]|0[1-9]\d|[12]\d{2}|3[0-5]\d|36[0-6])$/
const LEADING_ZERO_ID = /^0\d+$/
const SAMPLE_ROWS_MAX = 20

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const JDE_GLOSSARY: Readonly<Record<string, string>> = {
  DOCO: 'Order Number',
  DCTO: 'Order Type',
  KCOO: 'Order Company',
  CO: 'Company',
  MCU: 'Branch / Plant',
  AN8: 'Address Number',
  SHAN: 'Ship To',
  ALPH: 'Name',
  HOLD: 'Hold Code',
  OTOT: 'Order Total',
  AEXP: 'Extended Price',
  UPRC: 'Unit Price',
  UORG: 'Quantity',
  QTY: 'Quantity',
  ITM: 'Short Item',
  LITM: 'Item Number',
  AITM: 'Catalog Item',
  DSC1: 'Description',
  DSC2: 'Description 2',
  DESC: 'Description',
  LOCN: 'Location',
  LOTN: 'Lot / Serial',
  UOM: 'UOM',
  TRDJ: 'Order Date',
  DRQJ: 'Requested Date',
  IVD: 'Invoice Date',
  DGL: 'G/L Date',
  NXTR: 'Next Status',
  LTTR: 'Last Status',
  CRCD: 'Currency',
  DOC: 'Document Number',
  DCT: 'Document Type',
  LNID: 'Line Number',
  VR01: 'Reference',
  VR02: 'Reference 2',
  GLC: 'G/L Class',
  KCO: 'Document Company',
  AG: 'Gross Amount',
  AAP: 'Open Amount',
  ADSC: 'Discount Available',
  AA: 'Ledger Amount',
  UNCS: 'Unit Cost',
  ACST: 'Extended Cost',
  DDJ: 'Due Date',
  DDNJ: 'Due Date',
  DGJ: 'G/L Date',
  PDDJ: 'Scheduled Pick Date',
  RCDJ: 'Receipt Date',
  UPMJ: 'Updated Date',
  PQOH: 'Qty On Hand',
  PCOM: 'Soft Committed',
  HCOM: 'Hard Committed',
  UOPN: 'Open Quantity',
  UREC: 'Received Qty',
  AID: 'Account ID',
  ANI: 'Account Number',
  OMCU: 'Business Unit',
  OBJ: 'Object Account',
  SUB: 'Subsidiary',
  VINV: 'Supplier Invoice',
  PST: 'Pay Status',
  TORG: 'Originator',
  USER: 'User ID',
  SRTX: 'Search Text',
  SHPN: 'Shipment Number',
}

/** Turns JDE column codes like `F4201_DOCO` or `F4201_ORDER_NUM` into readable BA headings. */
export function humanizeColumnKey(key: string): string {
  const stripped = key.replace(JDE_TABLE_PREFIX, '')
  const exact = JDE_GLOSSARY[stripped.toUpperCase()]
  if (exact !== undefined) {
    return exact
  }
  const words = stripped
    .replaceAll(/([a-z])([A-Z])/g, '$1 $2')
    .replaceAll(/[._-]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((word) => word !== '')
  if (words.length === 0) {
    return key
  }
  return words
    .map((word) =>
      word === word.toUpperCase() && word.length <= 4
        ? word
        : word.charAt(0).toUpperCase() + word.slice(1).toLowerCase(),
    )
    .join(' ')
}

function sampleText(value: unknown): string {
  if (value === null || value === undefined) {
    return ''
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  return JSON.stringify(value)
}

function isNumericSample(value: unknown): boolean {
  if (typeof value === 'number') {
    return Number.isFinite(value)
  }
  if (typeof value !== 'string') {
    return false
  }
  const trimmed = value.trim()
  if (trimmed === '' || LEADING_ZERO_ID.test(trimmed)) {
    return false
  }
  return Number.isFinite(Number(trimmed))
}

/** Infers a display format while protecting leading-zero JDE identifiers from numeric coercion. */
export function inferColumnFormat(key: string, samples: readonly unknown[]): ColumnFormat {
  const nonEmpty = samples.filter((val) => val !== null && val !== undefined && val !== '')
  if (nonEmpty.length === 0) {
    return 'text'
  }
  const hasLeadingZeroString = nonEmpty.some(
    (val) => typeof val === 'string' && LEADING_ZERO_ID.test(val.trim()),
  )
  if (hasLeadingZeroString || JDE_ID_KEY.test(key)) {
    return 'text'
  }
  const allJulian = nonEmpty.every((val) => {
    const text = typeof val === 'number' || typeof val === 'string' ? String(val).trim() : ''
    return JDE_JULIAN_SAMPLE.test(text)
  })
  if (DATE_KEY.test(key) && allJulian) {
    return 'jdeJulian'
  }
  const allDates = nonEmpty.every(
    (val) => typeof val === 'string' && ISO_OR_JDE_DATE.test(val.trim()),
  )
  if (allDates || (DATE_KEY.test(key) && nonEmpty.every((val) => typeof val === 'string'))) {
    return 'date'
  }
  if (nonEmpty.every(isNumericSample)) {
    if (CURRENCY_KEY.test(key)) {
      return 'currency'
    }
    if (PERCENT_KEY.test(key)) {
      return 'percent'
    }
    return 'number'
  }
  return 'text'
}

function extractColumnsFromRows(rows: readonly Record<string, unknown>[]): DetectedColumn[] {
  const sampleSlice = rows.slice(0, SAMPLE_ROWS_MAX)
  const keys: string[] = []
  const seen = new Set<string>()
  for (const row of sampleSlice) {
    for (const [key, val] of Object.entries(row)) {
      if (key.startsWith('jde__') || isPlainRecord(val) || Array.isArray(val) || seen.has(key)) {
        continue
      }
      seen.add(key)
      keys.push(key)
    }
  }
  return keys.map((key) => {
    const samples = sampleSlice.map((row) => row[key])
    const firstNonEmpty = samples.find((val) => val !== undefined && val !== null && val !== '')
    return {
      key,
      label: humanizeColumnKey(key),
      sample: sampleText(firstNonEmpty),
      format: inferColumnFormat(key, samples),
    }
  })
}

function findRowsetRecursive(
  node: unknown,
  path: readonly string[],
  depth: number,
): { readonly path: string; readonly rows: readonly Record<string, unknown>[] } | undefined {
  if (depth > 8) {
    return undefined
  }
  if (Array.isArray(node)) {
    const records = node.filter(isPlainRecord)
    if (records.length > 0) {
      return { path: path.join('.'), rows: records }
    }
    return undefined
  }
  if (!isPlainRecord(node)) {
    return undefined
  }
  // Prefer `rowset` keys first so JDE `gridData.rowset` wins over auxiliary arrays like `errors`.
  if (Object.hasOwn(node, 'rowset')) {
    const preferred = findRowsetRecursive(node.rowset, [...path, 'rowset'], depth + 1)
    if (preferred !== undefined) {
      return preferred
    }
  }
  for (const [key, value] of Object.entries(node)) {
    if (key === 'rowset' || key === 'errors' || key === 'warnings') {
      continue
    }
    const found = findRowsetRecursive(value, [...path, key], depth + 1)
    if (found !== undefined) {
      return found
    }
  }
  return undefined
}

/** Walks an AIS JSON reply to locate the primary data rowset and infer its columns & formats. */
export function detectReplyShape(reply: unknown): DetectedReplyShape {
  const found = findRowsetRecursive(reply, [], 0)
  if (found !== undefined) {
    return {
      resultPath: found.path || undefined,
      rowCount: found.rows.length,
      columns: extractColumnsFromRows(found.rows),
      sampleRows: found.rows.slice(0, SAMPLE_ROWS_MAX),
    }
  }
  if (isPlainRecord(reply)) {
    return {
      rowCount: 1,
      columns: extractColumnsFromRows([reply]),
      sampleRows: [reply],
    }
  }
  return { rowCount: 0, columns: [], sampleRows: [] }
}

const CURRENCY_CODE_KEY = /(?:^|_)(?:CRCD|CURRENCY_?CODE)(?:$|_)/i

/** Converts detected columns into typed `TableColumnSpec` entries with inferred display formats and auto-CRCD wiring. */
export function toDetectedTableColumns(columns: readonly DetectedColumn[]): TableColumnSpec[] {
  const currencyCol = columns.find((col) => CURRENCY_CODE_KEY.test(col.key))
  return columns.map((col) => ({
    key: col.key,
    label: col.label,
    ...(col.format !== 'text' ? { format: col.format } : {}),
    ...(col.format === 'currency' && currencyCol !== undefined
      ? { currencyKey: currencyCol.key }
      : {}),
  }))
}

/** Builds a ready-to-add `facts` summary block from detected single-record or selected-row fields. */
export function buildFactsBlockFromDetected(options: {
  readonly id: string
  readonly title: string
  readonly statePrefix: string
  readonly columns: readonly DetectedColumn[]
}): Extract<StackBlock, { kind: 'facts' }> {
  const items: FactItemSpec[] = options.columns.slice(0, 12).map((col) => ({
    label: col.label,
    value: { $state: `${options.statePrefix}.${col.key}` },
    ...(col.format !== 'text' ? { format: col.format } : {}),
  }))
  return {
    kind: 'facts',
    id: options.id,
    title: options.title,
    items,
  }
}

function extractAliasFromKey(key: string): string {
  const upper = key.trim().toUpperCase()
  const cut = Math.max(upper.lastIndexOf('.'), upper.lastIndexOf('_'))
  return cut >= 0 ? upper.slice(cut + 1) : upper
}

/** Replaces heuristic column labels with live JD Edwards Data Dictionary titles from `/jargon.ais`. */
export function applyJargonLabelsToColumns(
  columns: readonly DetectedColumn[],
  jargonLabels: Readonly<Record<string, string>>,
): DetectedColumn[] {
  return columns.map((col) => {
    const label = jargonLabels[extractAliasFromKey(col.key)]
    return label && label.trim() !== '' ? { ...col, label: label.trim() } : col
  })
}
