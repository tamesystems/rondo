import { describe, expect, it } from 'vite-plus/test'
import * as XLSX from 'xlsx'

import { parseCsvRecords, parseSpreadsheetFile } from './file-import.ts'

describe('spreadsheet file import', () => {
  it('parses UTF-8 BOM CSV with quoted commas and preserves leading zeros', () => {
    const csv =
      '\uFEFFOrder,Branch,Note\r\n00240118,0030,"Released, approved"\r\n00240145,0040,"5"" pipe"'
    const result = parseCsvRecords('orders.csv', csv, { requiredColumns: ['Order', 'Branch'] })
    expect(result.ok).toBe(true)
    if (!result.ok) {
      return
    }
    expect(result.data.headers).toEqual(['Order', 'Branch', 'Note'])
    expect(result.data.rows).toEqual([
      { Order: '00240118', Branch: '0030', Note: 'Released, approved' },
      { Order: '00240145', Branch: '0040', Note: '5" pipe' },
    ])
  })

  it('refuses files missing required columns, exceeding maxRows, or with malformed quotes', () => {
    const missing = parseCsvRecords('bad.csv', 'Order,Type\n101,SO', {
      requiredColumns: ['Order', 'Reason'],
    })
    expect(missing).toEqual({ ok: false, error: 'Missing required column: Reason.' })

    const tooMany = parseCsvRecords('big.csv', 'Order\n1\n2\n3', { maxRows: 2 })
    expect(tooMany.ok).toBe(false)
    if (!tooMany.ok) {
      expect(tooMany.error).toContain('exceeds the limit of 2 rows')
    }

    const unclosed = parseCsvRecords('broken.csv', 'Order\n"unclosed')
    expect(unclosed.ok).toBe(false)
    if (!unclosed.ok) {
      expect(unclosed.error).toContain('unclosed quote')
    }
  })

  it('parses Excel .xlsx workbooks via lazy SheetJS and preserves text columns', async () => {
    const sheet = XLSX.utils.aoa_to_sheet([
      ['Order', 'Type', 'Reason'],
      ['00240118', 'SO', 'CRED'],
      ['00240145', 'SO', 'MARG'],
    ])
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, sheet, 'Orders')
    const out = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer
    const file = new File([out], 'orders.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    })

    const result = await parseSpreadsheetFile(file, {
      requiredColumns: ['Order', 'Type', 'Reason'],
    })
    expect(result.ok).toBe(true)
    if (!result.ok) {
      return
    }
    expect(result.data.rows).toEqual([
      { Order: '00240118', Type: 'SO', Reason: 'CRED' },
      { Order: '00240145', Type: 'SO', Reason: 'MARG' },
    ])
  })
})
