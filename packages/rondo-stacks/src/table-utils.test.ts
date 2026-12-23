import { describe, expect, it } from 'vite-plus/test'
import * as XLSX from 'xlsx'

import type { JdeLocalePreferences } from './i18n.ts'
import type { TableColumnSpec } from './spec.ts'
import {
  buildTableXlsxBytes,
  buildXlsxCell,
  computeMetricValue,
  csvFilenameForTable,
  formatCellValue,
  formatRowsAsCsv,
  nextTableSort,
  paginateRows,
  readAllowedUrlParams,
  resolveExportCell,
  searchTableRows,
  sortTableRows,
} from './table-utils.ts'

const COLUMNS = [
  { key: 'DOCO', label: 'Order' },
  { key: 'HOLD', label: 'Hold' },
  { key: 'OTOT', label: 'Order Total' },
] as const

const ROWS = [
  { DOCO: '240145', HOLD: 'M1', OTOT: '8,420.50' },
  { DOCO: '240118', HOLD: 'C1', OTOT: '14,850.00' },
  { DOCO: '240199', HOLD: '', OTOT: '950.00' },
] as const

describe('table-utils', () => {
  it('searches across all displayed columns case-insensitively', () => {
    expect(searchTableRows(ROWS, COLUMNS, 'c1')).toHaveLength(1)
    expect(searchTableRows(ROWS, COLUMNS, '240145')[0]?.DOCO).toBe('240145')
    expect(searchTableRows(ROWS, COLUMNS, '')).toHaveLength(3)
  })

  it('sorts numeric strings numerically and keeps blanks at the bottom', () => {
    const asc = sortTableRows(ROWS, { key: 'OTOT', dir: 'asc' })
    expect(asc.map((r) => r.OTOT)).toEqual(['950.00', '8,420.50', '14,850.00'])

    const desc = sortTableRows(ROWS, { key: 'OTOT', dir: 'desc' })
    expect(desc.map((r) => r.OTOT)).toEqual(['14,850.00', '8,420.50', '950.00'])

    const byHoldDesc = sortTableRows(ROWS, { key: 'HOLD', dir: 'desc' })
    expect(byHoldDesc.map((r) => r.HOLD)).toEqual(['M1', 'C1', ''])
  })

  it('cycles sort direction none -> asc -> desc -> none', () => {
    const s1 = nextTableSort(undefined, 'OTOT')
    expect(s1).toEqual({ key: 'OTOT', dir: 'asc' })
    const s2 = nextTableSort(s1, 'OTOT')
    expect(s2).toEqual({ key: 'OTOT', dir: 'desc' })
    expect(nextTableSort(s2, 'OTOT')).toBeUndefined()
    expect(nextTableSort(s1, 'DOCO')).toEqual({ key: 'DOCO', dir: 'asc' })
  })

  it('formats Excel-friendly UTF-8 BOM CSV with quote escaping and formula sanitization', () => {
    const csv = formatRowsAsCsv(
      [
        { key: 'note', label: 'Note, "Quoted"' },
        { key: 'formula', label: 'Formula' },
      ],
      [{ note: 'Hello, "JDE"', formula: '=SUM(A1:A5)' }],
    )
    expect(csv.startsWith('\uFEFF')).toBe(true)
    expect(csv).toContain('"Note, ""Quoted""",Formula\r\n')
    expect(csv).toContain('"Hello, ""JDE""",\'=SUM(A1:A5)\r\n')
  })

  it('generates clean dated CSV filenames', () => {
    expect(csvFilenameForTable('Held Sales Orders!', new Date('2026-12-10T12:00:00Z'))).toBe(
      'held-sales-orders-2026-12-10.csv',
    )
  })

  it('formats currency, number, percent, and ISO date values', () => {
    expect(formatCellValue('14850', 'currency')).toBe('$14,850.00')
    expect(formatCellValue('14850.5', 'number')).toBe('14,850.5')
    expect(formatCellValue('0.185', 'percent')).toBe('18.5%')
    expect(formatCellValue('2026-12-10', 'date')).toBe('12/10/2026')
    expect(formatCellValue('raw', 'text')).toBe('raw')
  })

  it('computes count, sum, avg, min, and max KPI metrics', () => {
    expect(computeMetricValue(ROWS, 'count')).toBe(3)
    expect(computeMetricValue(ROWS, 'sum', 'OTOT')).toBeCloseTo(24220.5)
    expect(computeMetricValue(ROWS, 'avg', 'OTOT')).toBeCloseTo(8073.5)
    expect(computeMetricValue(ROWS, 'min', 'OTOT')).toBe(950)
    expect(computeMetricValue(ROWS, 'max', 'OTOT')).toBe(14850)
  })

  it('paginates rows and clamps page bounds', () => {
    const p1 = paginateRows(ROWS, 1, 2)
    expect(p1).toEqual({
      items: ROWS.slice(0, 2),
      page: 1,
      totalPages: 2,
      startIndex: 1,
      endIndex: 2,
    })
    const p2 = paginateRows(ROWS, 99, 2)
    expect(p2).toEqual({
      items: ROWS.slice(2, 3),
      page: 2,
      totalPages: 2,
      startIndex: 3,
      endIndex: 3,
    })
    expect(paginateRows(ROWS, 1, 0).items).toHaveLength(3)
  })

  it('extracts only allowlisted safe URL query parameters', () => {
    expect(
      readAllowedUrlParams('?branchPlant=30&ignored=1&__proto__=bad', ['branchPlant', '__proto__']),
    ).toEqual({ branchPlant: '30' })
  })

  it('formats live JDE 8-digit YYYYMMDD dates across MDY, DMY, and YMD without misparsing IDs', () => {
    expect(formatCellValue('20411231', 'date')).toBe('12/31/2041')
    expect(
      formatCellValue('20160921', 'date', {
        localePrefs: {
          locale: 'en-GB',
          dateFormat: 'DMY',
          decimalSeparator: '.',
          thousandsSeparator: ',',
        },
      }),
    ).toBe('21/09/2016')
    expect(
      formatCellValue('20111230', 'date', {
        localePrefs: {
          locale: 'ja-JP',
          dateFormat: 'YMD',
          decimalSeparator: '.',
          thousandsSeparator: ',',
        },
      }),
    ).toBe('2011-12-30')
    expect(formatCellValue('00240118', 'date')).toBe('00240118')
    expect(formatCellValue(null, 'date')).toBe('')
  })

  it('aligns decimalShift, currencyKey, dates, and leading-zero IDs across display, CSV, and XLSX', async () => {
    const columns: readonly TableColumnSpec[] = [
      { key: 'LITM', label: 'Item', format: 'text' },
      { key: 'DOCO', label: 'Order' },
      { key: 'UORG', label: 'Quantity', format: 'number', decimalShift: 2 },
      {
        key: 'AEXP',
        label: 'Amount',
        format: 'currency',
        decimalShift: 2,
        currencyKey: 'CRCD',
      },
      { key: 'TRDJ', label: 'Order Date', format: 'jdeJulian' },
      { key: 'DRQJ', label: 'Requested', format: 'date' },
    ]
    const rows = [
      {
        LITM: '000421',
        DOCO: '00123',
        UORG: 12550,
        AEXP: 12500,
        CRCD: 'EUR',
        TRDJ: '126101',
        DRQJ: '20260921',
      },
      {
        LITM: '009870',
        DOCO: '00456',
        UORG: -350,
        AEXP: -4250,
        CRCD: 'USD',
        TRDJ: '126101',
        DRQJ: '2026-12-10',
      },
    ] as const
    const dmyPrefs: JdeLocalePreferences = {
      locale: 'en-US',
      dateFormat: 'DMY',
      decimalSeparator: '.',
      thousandsSeparator: ',',
    }

    // Display formatting via formatCellValue
    expect(formatCellValue(rows[0].LITM, columns[0]!.format, { localePrefs: dmyPrefs })).toBe(
      '000421',
    )
    expect(formatCellValue(rows[0].DOCO, columns[1]!.format, { localePrefs: dmyPrefs })).toBe(
      '00123',
    )
    expect(
      formatCellValue(rows[0].UORG, columns[2]!.format, {
        decimalShift: 2,
        localePrefs: dmyPrefs,
      }),
    ).toBe('125.5')
    expect(
      formatCellValue(rows[0].AEXP, columns[3]!.format, {
        decimalShift: 2,
        currencyCode: rows[0].CRCD,
        localePrefs: dmyPrefs,
      }),
    ).toBe('€125.00')
    expect(formatCellValue(rows[0].TRDJ, columns[4]!.format, { localePrefs: dmyPrefs })).toBe(
      '11/04/2026',
    )
    expect(formatCellValue(rows[0].DRQJ, columns[5]!.format, { localePrefs: dmyPrefs })).toBe(
      '21/09/2026',
    )

    // CSV formatting matches display contract and does not corrupt negative formatted numbers
    const csv = formatRowsAsCsv(columns, rows)
    const lines = csv
      .replace(/^\uFEFF/, '')
      .trim()
      .split('\r\n')
    expect(lines[1]).toBe('000421,00123,125.5,€125.00,04/11/2026,09/21/2026')
    expect(lines[2]).toBe('009870,00456,-3.5,-$42.50,04/11/2026,12/10/2026')

    // XLSX exports scaled numeric values + text leading-zero IDs
    const xlsxBytes = await buildTableXlsxBytes('Orders', columns, rows)
    const wb = XLSX.read(xlsxBytes, { type: 'array', cellNF: true })
    const sheet = wb.Sheets[wb.SheetNames[0]!]!
    expect(sheet['A2']).toMatchObject({ t: 's', v: '000421', z: '@' })
    expect(sheet['B2']).toMatchObject({ t: 's', v: '00123', z: '@' })
    expect(sheet['C2']).toMatchObject({ t: 'n', v: 125.5 })
    expect(sheet['D2']).toMatchObject({ t: 'n', v: 125 })
    expect(String(sheet['D2']!.z)).toContain('EUR')
    expect(sheet['C3']).toMatchObject({ v: -3.5 })
    expect(sheet['D3']).toMatchObject({ v: -42.5 })
    expect(sheet['E2']).toMatchObject({ v: '04/11/2026' })
    expect(sheet['F2']).toMatchObject({ v: '09/21/2026' })
  })

  it('preserves four shifted decimal places in numeric Excel cells', () => {
    const column = { key: 'qty', label: 'Qty', format: 'number', decimalShift: 4 } as const
    const row = { qty: 123456 }
    expect(resolveExportCell(column, row).excelNumber).toBe(12.3456)
    const cell = buildXlsxCell(column, row)
    expect(XLSX.SSF.format(cell.z, cell.v)).toBe('12.3456')
  })

  it('escapes a leading newline before a formula in raw and formatted CSV', () => {
    const rows = [{ note: '\n=CMD()' }]
    const columns = [{ key: 'note', label: 'Note' }]
    expect(formatRowsAsCsv(columns, rows, { valueStyle: 'raw' })).toContain('"\'\n=CMD()"')
    expect(formatRowsAsCsv(columns, rows)).toContain("'=CMD()")
  })

  it('trims implicit and explicit text cells while retaining raw export padding', () => {
    const columns = [
      { key: 'a', label: 'A' },
      { key: 'b', label: 'B', format: 'text' },
    ] as const
    const row = { a: '  ABC  ', b: '  ABC  ' }
    for (const column of columns) {
      expect(resolveExportCell(column, row)).toMatchObject({
        rawText: '  ABC  ',
        formattedText: 'ABC',
      })
      expect(buildXlsxCell(column, row).v).toBe('ABC')
      expect(buildXlsxCell(column, row, { valueStyle: 'raw' }).v).toBe('  ABC  ')
    }
    expect(formatRowsAsCsv(columns, [row])).toContain('\r\nABC,ABC\r\n')
    expect(formatRowsAsCsv(columns, [row], { valueStyle: 'raw' })).toContain(
      '\r\n  ABC  ,  ABC  \r\n',
    )
  })

  it('protects CSV cells from formula injection across =, +, -, @, tab, and CR while keeping negative numbers and leading-zero IDs intact', () => {
    const columns: readonly TableColumnSpec[] = [
      { key: 'id', label: 'ID', format: 'text' },
      { key: 'note', label: 'Note', format: 'text' },
      { key: 'qty', label: 'Qty', format: 'number', decimalShift: 2 },
    ]
    const rows = [
      { id: '000421', note: '=CMD|calc', qty: -250 },
      { id: '000422', note: '+2+3', qty: 100 },
      { id: '000423', note: '-SUM(A1)', qty: -100000 },
      { id: '000424', note: '@SUM(1,2)', qty: 0 },
      { id: '000425', note: '\t=1+1', qty: 50 },
      { id: '000426', note: '\r=1+1', qty: 50 },
    ]
    const csv = formatRowsAsCsv(columns, rows)
    expect(csv).toContain("000421,'=CMD|calc,-2.5\r\n")
    expect(csv).toContain("000422,'+2+3,1\r\n")
    expect(csv).toContain('000423,\'-SUM(A1),"-1,000"\r\n')
    expect(csv).toContain('000424,"\'@SUM(1,2)",0\r\n')
    expect(csv).toContain("000425,'=1+1,0.5\r\n")
    expect(csv).toContain("000426,'=1+1,0.5\r\n")
    const rawCsv = formatRowsAsCsv(columns, rows, { valueStyle: 'raw' })
    expect(rawCsv).toContain("000425,'\t=1+1,50\r\n")
    expect(rawCsv).toContain('000426,"\'\r=1+1",50\r\n')
  })

  it('exposes the explicit raw vs formatted export contract via resolveExportCell, CSV, and XLSX', async () => {
    const columns: readonly TableColumnSpec[] = [
      { key: 'LITM', label: 'Item', format: 'text' },
      { key: 'AEXP', label: 'Amount', format: 'currency', decimalShift: 2, currencyKey: 'CRCD' },
      { key: 'TRDJ', label: 'Order Date', format: 'jdeJulian' },
    ]
    const row = { LITM: '000421', AEXP: 12500, CRCD: 'EUR', TRDJ: '126101' }
    const dmyPrefs: JdeLocalePreferences = {
      locale: 'en-US',
      dateFormat: 'DMY',
      decimalSeparator: '.',
      thousandsSeparator: ',',
    }

    expect(resolveExportCell(columns[0]!, row, dmyPrefs)).toEqual({
      rawText: '000421',
      formattedText: '000421',
      isNumeric: false,
      excelNumber: undefined,
      excelFormat: '@',
    })
    expect(resolveExportCell(columns[1]!, row, dmyPrefs)).toEqual({
      rawText: '12500',
      formattedText: '€125.00',
      isNumeric: true,
      excelNumber: 125,
      excelFormat: '#,##0.00 "EUR"',
    })
    expect(resolveExportCell(columns[2]!, row, dmyPrefs)).toEqual({
      rawText: '126101',
      formattedText: '11/04/2026',
      isNumeric: false,
      excelNumber: undefined,
      excelFormat: '@',
    })

    // Formatted vs raw CSV contract
    const formattedCsv = formatRowsAsCsv(columns, [row], { localePrefs: dmyPrefs })
    expect(formattedCsv).toContain('000421,€125.00,11/04/2026\r\n')
    const rawCsv = formatRowsAsCsv(columns, [row], { localePrefs: dmyPrefs, valueStyle: 'raw' })
    expect(rawCsv).toContain('000421,12500,126101\r\n')

    // Formatted vs raw XLSX contract
    expect(buildXlsxCell(columns[1]!, row, { localePrefs: dmyPrefs })).toEqual({
      t: 'n',
      v: 125,
      z: '#,##0.00 "EUR"',
    })
    expect(buildXlsxCell(columns[1]!, row, { localePrefs: dmyPrefs, valueStyle: 'raw' })).toEqual({
      t: 's',
      v: '12500',
      z: '@',
    })
    const rawXlsxBytes = await buildTableXlsxBytes('Raw Orders', columns, [row], {
      localePrefs: dmyPrefs,
      valueStyle: 'raw',
    })
    const rawWb = XLSX.read(rawXlsxBytes, { type: 'array', cellNF: true })
    const rawSheet = rawWb.Sheets[rawWb.SheetNames[0]!]!
    expect(rawSheet['A2']?.v).toBe('000421')
    expect(rawSheet['B2']?.t).toBe('s')
    expect(rawSheet['B2']?.v).toBe('12500')
    expect(rawSheet['C2']?.v).toBe('126101')
  })
})
