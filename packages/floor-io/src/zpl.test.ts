import { describe, expect, expectTypeOf, it } from 'vite-plus/test'

import {
  clampLabelCopies,
  MAX_LABEL_COPIES,
  renderZplLabel,
  sanitizeZplValue,
  type LabelPrinterDriver,
  type LabelPrintReceipt,
  type LabelPrintRequest,
} from './zpl.ts'

describe('Zebra ZPL rendering and sanitization', () => {
  it('strips ZPL control prefixes and whitespace control chars from dynamic values', () => {
    expect(sanitizeZplValue('ITEM^XA~JR\r\n\tLOT-1')).toBe('ITEMXAJR LOT-1')
    expect(sanitizeZplValue(42)).toBe('42')
    expect(sanitizeZplValue(true)).toBe('true')
    expect(sanitizeZplValue(undefined)).toBe('')
    expect(sanitizeZplValue(null)).toBe('')
  })

  it('clamps label copies into safe 1..50 bounds', () => {
    expect(MAX_LABEL_COPIES).toBe(50)
    expect(clampLabelCopies(0)).toBe(1)
    expect(clampLabelCopies(-5)).toBe(1)
    expect(clampLabelCopies('not-a-number')).toBe(1)
    expect(clampLabelCopies(3.9)).toBe(3)
    expect(clampLabelCopies(999)).toBe(50)
  })

  it('renders templates with a resolver function or record and blocks prototype traversal', () => {
    const template = '^XA^FO20,20^FD{{item.sku}} {{lot}} {{__proto__.polluted}}^FS^XZ'

    const fromRecord = renderZplLabel(template, { item: { sku: 'SKU^100' }, lot: 'LOT~42\nA' }, 3)
    expect(fromRecord).toBe('^XA^FO20,20^FDSKU100 LOT42 A ^FS^PQ3\n^XZ')

    const lookup: Record<string, string> = { 'item.sku': 'BOLT-9', lot: 'L01' }
    const fromResolver = renderZplLabel(template, (path) => lookup[path], 1)
    expect(fromResolver).toBe('^XA^FO20,20^FDBOLT-9 L01 ^FS^XZ')
  })

  it('does not duplicate ^PQ when already present in the template', () => {
    const zpl = renderZplLabel('^XA^PQ2^FD{{code}}^FS^XZ', { code: 'A1' }, 5)
    expect(zpl).toBe('^XA^PQ2^FDA1^FS^XZ')
    expectTypeOf<LabelPrinterDriver['printZpl']>().toEqualTypeOf<
      (request: LabelPrintRequest) => Promise<LabelPrintReceipt>
    >()
  })

  it('requires printZpl drivers to resolve a LabelPrintReceipt', () => {
    const acknowledged: LabelPrinterDriver = {
      printZpl: async () => ({ acknowledged: true }),
    }
    expect(acknowledged).toBeDefined()

    const returnedVoid: LabelPrinterDriver = {
      // @ts-expect-error printZpl must resolve a LabelPrintReceipt, not void
      printZpl: async () => {},
    }
    expect(returnedVoid).toBeDefined()
  })
})
