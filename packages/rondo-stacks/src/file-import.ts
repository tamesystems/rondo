// Safe CSV & Excel (.xlsx/.xls) spreadsheet parser for Stack fileUpload blocks.
// Preserves leading zeros as strings, rejects formula errors and oversized sheets, and lazy-loads
// SheetJS only when an Excel workbook is actually uploaded.

const DEFAULT_MAX_ROWS = 5_000
const MAX_CELLS = 250_000

export interface ParsedSpreadsheet {
  readonly filename: string
  readonly headers: readonly string[]
  readonly rows: readonly Readonly<Record<string, string>>[]
}

export type SpreadsheetParseResult =
  | { readonly ok: true; readonly data: ParsedSpreadsheet }
  | { readonly ok: false; readonly error: string }

export interface ParseSpreadsheetOptions {
  readonly requiredColumns?: readonly string[] | undefined
  readonly maxRows?: number | undefined
}

function readQuotedCsvField(
  source: string,
  start: number,
  rowNumber: number,
): { readonly text: string; readonly end: number } {
  let text = ''
  let index = start
  while (index < source.length) {
    const ch = source.charAt(index)
    if (ch !== '"') {
      text += ch
      index += 1
    } else if (source.charAt(index + 1) === '"') {
      text += '"'
      index += 2
    } else {
      return { text, end: index + 1 }
    }
  }
  throw new Error(`CSV row ${rowNumber} has an unclosed quote.`)
}

function isCsvLineBreak(ch: string): boolean {
  return ch === '\n' || ch === '\r'
}

function assertCsvCellCount(cellCount: number): void {
  if (cellCount > MAX_CELLS) {
    throw new Error('This file has too many cells to load safely in the browser.')
  }
}

function hasPendingCsvRow(field: string, quoted: boolean, row: readonly string[]): boolean {
  return field !== '' || quoted || row.length > 0
}

/** RFC 4180 CSV parser supporting quoted commas, doubled quotes, and CRLF/LF line endings. */
export function parseCsvMatrix(text: string): string[][] {
  const source = text.replace(/^\uFEFF/, '')
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  let index = 0
  let cellCount = 0
  while (index < source.length) {
    const ch = source.charAt(index)
    index += 1
    if (ch === ',' || isCsvLineBreak(ch)) {
      row.push(field)
      cellCount += 1
      field = ''
      quoted = false
      if (ch === '\r' && source.charAt(index) === '\n') {
        index += 1
      }
      if (isCsvLineBreak(ch)) {
        rows.push(row)
        row = []
      }
      assertCsvCellCount(cellCount)
    } else if (quoted) {
      throw new Error(`CSV row ${rows.length + 1} has unexpected text after a closing quote.`)
    } else if (ch === '"' && field === '') {
      const value = readQuotedCsvField(source, index, rows.length + 1)
      field = value.text
      quoted = true
      index = value.end
    } else {
      field += ch
    }
  }
  if (hasPendingCsvRow(field, quoted, row)) {
    rows.push([...row, field])
  }
  return rows
}

function isDateFormatOf(XLSX: typeof import('xlsx')) {
  // oxlint-disable-next-line typescript/no-unsafe-return, typescript/no-unsafe-call, typescript/no-unsafe-member-access -- SheetJS SSF.is_date has no TS typings.
  return (format: string): boolean => XLSX.SSF.is_date(format)
}

function cellToString(
  cell: import('xlsx').CellObject | undefined,
  isDateFormat: (format: string) => boolean,
): string {
  if (cell?.v === undefined || cell.v === null) {
    return ''
  }
  const isDate = cell.t === 'd' || (cell.t === 'n' && isDateFormat(cell.z?.toString() ?? ''))
  return isDate ? (cell.w ?? String(cell.v)) : String(cell.v)
}

async function parseXlsxMatrix(buffer: ArrayBuffer): Promise<string[][]> {
  const XLSX = await import('xlsx')
  const workbook = XLSX.read(buffer, {
    type: 'array',
    cellNF: true,
    sheets: 0,
    nodim: true,
    sheetStubs: true,
  })
  const firstSheet = workbook.SheetNames[0]
  const sheet = firstSheet === undefined ? undefined : workbook.Sheets[firstSheet]
  if (!sheet?.['!ref']) {
    return []
  }
  const range = XLSX.utils.decode_range(sheet['!ref'])
  const cellCount = (range.e.r - range.s.r + 1) * (range.e.c - range.s.c + 1)
  if (cellCount > MAX_CELLS) {
    throw new Error('This workbook has too many cells to load safely in the browser.')
  }
  const isDateFormat = isDateFormatOf(XLSX)
  const rows: string[][] = []
  for (let r = range.s.r; r <= range.e.r; r += 1) {
    const row: string[] = []
    for (let c = range.s.c; c <= range.e.c; c += 1) {
      const address = XLSX.utils.encode_cell({ r, c })
      const cell = sheet[address] as import('xlsx').CellObject | undefined
      if (cell?.t === 'e' || (cell?.t === 'z' && cell.f !== undefined)) {
        throw new Error(`Cell ${address} contains a formula error or uncalculated formula.`)
      }
      row.push(cellToString(cell, isDateFormat))
    }
    rows.push(row)
  }
  return rows
}

function isBlankRow(row: readonly string[]): boolean {
  return row.every((cell) => cell.trim() === '')
}

function buildRecordsFromMatrix(
  filename: string,
  matrix: readonly (readonly string[])[],
  options: ParseSpreadsheetOptions,
): SpreadsheetParseResult {
  const nonEmpty = matrix.filter((row) => !isBlankRow(row))
  const headerRow = nonEmpty[0]
  if (headerRow === undefined || headerRow.length === 0) {
    return { ok: false, error: 'The file is empty or has no header row.' }
  }
  const headers = headerRow.map((h) => h.trim())
  if (headers.some((h) => h === '')) {
    return { ok: false, error: 'Every column in the header row must have a name.' }
  }
  const required = (options.requiredColumns ?? []).map((col) => col.trim()).filter((c) => c !== '')
  const headerSet = new Set(headers)
  const missing = required.filter((col) => !headerSet.has(col))
  if (missing.length > 0) {
    return {
      ok: false,
      error: `Missing required ${missing.length === 1 ? 'column' : 'columns'}: ${missing.join(', ')}.`,
    }
  }
  const dataRows = nonEmpty.slice(1)
  if (dataRows.length === 0) {
    return { ok: false, error: 'The file has a header row but no data rows.' }
  }
  const maxRows = options.maxRows ?? DEFAULT_MAX_ROWS
  if (maxRows > 0 && dataRows.length > maxRows) {
    return {
      ok: false,
      error: `File has ${dataRows.length.toLocaleString()} rows, which exceeds the limit of ${maxRows.toLocaleString()} rows.`,
    }
  }
  const rows = dataRows.map((cells) => {
    const record: Record<string, string> = {}
    headers.forEach((header, idx) => {
      Object.defineProperty(record, header, {
        value: cells[idx] ?? '',
        enumerable: true,
        writable: true,
        configurable: true,
      })
    })
    return record
  })
  return { ok: true, data: { filename, headers, rows } }
}

/** Parses a CSV text string into validated row objects keyed by header names. */
export function parseCsvRecords(
  filename: string,
  text: string,
  options: ParseSpreadsheetOptions = {},
): SpreadsheetParseResult {
  try {
    return buildRecordsFromMatrix(filename, parseCsvMatrix(text), options)
  } catch (caught: unknown) {
    return { ok: false, error: caught instanceof Error ? caught.message : String(caught) }
  }
}

function normalizeHeaderToken(header: string): string {
  return header.toLowerCase().replaceAll(/[^a-z0-9]/g, '')
}

const COLUMN_SYNONYMS: Readonly<Record<string, readonly string[]>> = {
  order: ['doco', 'so', 'sonum', 'ordernum', 'ordernumber', 'orderno', 'po'],
  type: ['dcto', 'ordtype', 'ordertype', 'doctype'],
  branch: ['mcu', 'plant', 'branchplant', 'warehouse'],
  customer: ['an8', 'cust', 'customerno', 'addressbook', 'client'],
  item: ['itm', 'litm', 'sku', 'part', 'itemnumber', 'itemno'],
  quantity: ['qty', 'uorg', 'count', 'units'],
  reason: ['note', 'notes', 'comment', 'comments', 'holdreason', 'description'],
}

function scoreHeaderMatch(requiredCol: string, header: string): number {
  const reqNorm = normalizeHeaderToken(requiredCol)
  const hdrNorm = normalizeHeaderToken(header)
  if (reqNorm === '' || hdrNorm === '') {
    return 0
  }
  if (reqNorm === hdrNorm) {
    return 100
  }
  if (hdrNorm.includes(reqNorm) || reqNorm.includes(hdrNorm)) {
    return 70
  }
  const syns = COLUMN_SYNONYMS[reqNorm] ?? []
  if (syns.some((syn) => hdrNorm === syn || hdrNorm.includes(syn))) {
    return 60
  }
  return 0
}

/** Suggests a `{ requiredColumn -> sourceHeader }` mapping using exact, substring, and JDE synonym matching. */
export function suggestColumnMapping(
  headers: readonly string[],
  requiredColumns: readonly string[],
): Record<string, string> {
  const mapping: Record<string, string> = {}
  const used = new Set<string>()
  for (const req of requiredColumns) {
    let bestHeader = ''
    let bestScore = 0
    for (const hdr of headers) {
      if (used.has(hdr)) {
        continue
      }
      const score = scoreHeaderMatch(req, hdr)
      if (score > bestScore) {
        bestScore = score
        bestHeader = hdr
      }
    }
    if (bestHeader !== '') {
      mapping[req] = bestHeader
      used.add(bestHeader)
    } else {
      mapping[req] = ''
    }
  }
  return mapping
}

/** Remaps uploaded spreadsheet rows so each required column name receives the mapped source header value. */
export function applyColumnMapping(
  rows: readonly Readonly<Record<string, string>>[],
  mapping: Readonly<Record<string, string>>,
): Readonly<Record<string, string>>[] {
  return rows.map((row) => {
    const next: Record<string, string> = { ...row }
    for (const [targetCol, sourceHeader] of Object.entries(mapping)) {
      if (sourceHeader && sourceHeader in row) {
        next[targetCol] = row[sourceHeader] ?? ''
      }
    }
    return next
  })
}

/** Parses a browser File (.csv, .xlsx, or .xls) into validated row objects keyed by header names. */
export async function parseSpreadsheetFile(
  file: File,
  options: ParseSpreadsheetOptions = {},
): Promise<SpreadsheetParseResult> {
  const lower = file.name.toLowerCase()
  try {
    if (lower.endsWith('.csv') || lower.endsWith('.txt')) {
      const buffer = await file.arrayBuffer()
      const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer)
      return parseCsvRecords(file.name, text, options)
    }
    if (lower.endsWith('.xlsx') || lower.endsWith('.xls')) {
      const buffer = await file.arrayBuffer()
      const matrix = await parseXlsxMatrix(buffer)
      return buildRecordsFromMatrix(file.name, matrix, options)
    }
    return { ok: false, error: 'Choose a .csv or .xlsx spreadsheet file.' }
  } catch (caught: unknown) {
    return { ok: false, error: caught instanceof Error ? caught.message : String(caught) }
  }
}
