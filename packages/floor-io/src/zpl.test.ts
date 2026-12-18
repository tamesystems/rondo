import { describe, expect, expectTypeOf, it } from 'vite-plus/test'

import {
  clampLabelCopies,
  MAX_LABEL_COPIES,
  prepareZplLabel,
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

  it('refuses an inline quantity outside 1..50 before rendering', () => {
    for (const quantity of [51, 0, -1]) {
      expect(() => renderZplLabel('^XA^PQ' + quantity + '^XZ', {}, 1)).toThrow(
        'Set the label template quantity to a number from 1 to 50.',
      )
    }
    expect(renderZplLabel('^XA^PQ50,0,1,N^XZ', {}, 1)).toBe('^XA^PQ50,0,1,N^XZ')
  })

  it('removes scanner separators and other C0 controls while preserving printable Unicode', () => {
    expect(renderZplLabel('^FD{{lot}}^FS', { lot: 'LOT\u001dA' })).toBe('^FDLOTA^FS')
    for (let code = 0; code < 32; code++) {
      const expected = [9, 10, 13].includes(code) ? 'é 碼' : 'é碼'
      expect(sanitizeZplValue('é' + String.fromCharCode(code) + '碼')).toBe(expected)
    }
  })

  it('renders a blank for empty, noncanonical and inherited array-index segments', () => {
    const items = [{ name: 'A' }, { name: 'B' }]
    const inherited: unknown[] = []
    inherited.length = 1
    Object.setPrototypeOf(inherited, items)
    expect(
      renderZplLabel('{{items..name}}|{{items.01.name}}|{{inherited.0.name}}|{{items.1.name}}', {
        items,
        inherited,
      }),
    ).toBe('|||B')
  })

  const cyclic: Record<string, unknown> = {}
  cyclic.self = cyclic
  it.each([
    ['bigint', 1n],
    ['cycle', cyclic],
    ['symbol', Symbol()],
  ] as const)(
    'normalizes unsupported %s fields and rejects them during rendering',
    (_name, value) => {
      expect(sanitizeZplValue(value)).toBe('')
      expect(prepareZplLabel('^XA^XZ', {}, value)).toEqual({
        error: 'Use a number for the requested label copies.',
      })
      expect(() => renderZplLabel('^FD{{value}}^FS', () => value)).toThrow(
        'Use a supported value for label field "value".',
      )
    },
  )

  it('defaults unsupported copy inputs to one without coercing them', () => {
    expect(clampLabelCopies(Symbol())).toBe(1)
    expect(clampLabelCopies(3n)).toBe(1)
    expect(clampLabelCopies(cyclic)).toBe(1)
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
