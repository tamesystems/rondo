import { describe, expect, it } from 'vite-plus/test'

import {
  computeMetricValue,
  csvFilenameForTable,
  formatCellValue,
  formatRowsAsCsv,
  nextTableSort,
  paginateRows,
  readAllowedUrlParams,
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
})
