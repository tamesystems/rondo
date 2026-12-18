import { describe, expect, expectTypeOf, it } from 'vite-plus/test'

import {
  classifyScannedBarcode,
  evaluateScanSubmission,
  formatQuantity,
  parseGs1Barcode,
  parseQuantity,
  positiveQuantityMessage,
  SCAN_PATTERN_MAX_CHARS,
  SILENT_OPERATOR_FEEDBACK,
  validateScanRulePattern,
  type OperatorFeedback,
  type OperatorFeedbackKind,
  type ScanClassification,
  type ScannerDriver,
  type ScannerEvent,
  type ScanRule,
  type ScanSymbology,
} from './index.ts'

describe('Scanner & OperatorFeedback ports', () => {
  it('provides a silent no-op feedback port and clean port types', () => {
    expect(() => SILENT_OPERATOR_FEEDBACK.notify('success')).not.toThrow()
    expect(() => SILENT_OPERATOR_FEEDBACK.notify('error')).not.toThrow()

    expectTypeOf(SILENT_OPERATOR_FEEDBACK).toMatchTypeOf<OperatorFeedback>()
    expectTypeOf<OperatorFeedbackKind>().toEqualTypeOf<'error' | 'success'>()
    expectTypeOf<ScannerEvent['symbology']>().toEqualTypeOf<ScanSymbology | undefined>()
    expectTypeOf<ScannerDriver['scannerMode']>().toEqualTypeOf<boolean>()
  })
})

describe('Scan submission & declarative classification', () => {
  it('distinguishes empty, accumulate-suffix, and scan submissions', () => {
    expect(evaluateScanSubmission('   ')).toEqual({ kind: 'ignore' })
    expect(evaluateScanSubmission('ITEM-100.')).toEqual({ kind: 'scan', value: 'ITEM-100.' })
    expect(evaluateScanSubmission('ITEM-100.', '.')).toEqual({ kind: 'accumulate' })
    expect(evaluateScanSubmission('  ITEM-100  ', '.')).toEqual({
      kind: 'scan',
      value: 'ITEM-100',
    })
  })

  it('matches the accumulation suffix against the untrimmed buffer', () => {
    expect(evaluateScanSubmission('A ', ' ')).toEqual({ kind: 'accumulate' })
    expect(evaluateScanSubmission('A.\t', '.\t')).toEqual({ kind: 'accumulate' })
    expect(evaluateScanSubmission('A. ', '.')).toEqual({ kind: 'scan', value: 'A.' })
  })

  it('strips exactly the source characters matched by a folded prefix', () => {
    const rule = { id: 'ss', label: 'Stock', prefix: 'SS', stripPrefix: true }
    expect(classifyScannedBarcode('ß123', [rule])).toMatchObject({ rule, value: '123' })
    expect(classifyScannedBarcode('ß123', [{ ...rule, prefix: 'S' }]).rule).toBeUndefined()
  })

  it('validates regex patterns and enforces SCAN_PATTERN_MAX_CHARS', () => {
    expect(validateScanRulePattern('^LOC-[A-Z0-9]+$')).toBeUndefined()
    expect(validateScanRulePattern('[unclosed')).toBeDefined()
    expect(validateScanRulePattern('a'.repeat(SCAN_PATTERN_MAX_CHARS + 1))).toContain(
      String(SCAN_PATTERN_MAX_CHARS),
    )
  })

  it('classifies barcodes with first-match-wins, case-insensitive prefix stripping, and generic metadata', () => {
    interface ExtendedRule extends ScanRule {
      readonly targetKey: string
    }
    const rules: readonly ExtendedRule[] = [
      { id: 'loc', label: 'Location', prefix: 'LOC-', stripPrefix: true, targetKey: 'location' },
      { id: 'lot', label: 'Lot', pattern: '^LOT\\d{4}$', targetKey: 'lot' },
      { id: 'bad', label: 'Invalid', pattern: '[broken', targetKey: 'never' },
    ]

    const locMatch = classifyScannedBarcode('  loc-A01-04  ', rules)
    expectTypeOf(locMatch).toEqualTypeOf<ScanClassification<ExtendedRule>>()
    expect(locMatch.rawValue).toBe('loc-A01-04')
    expect(locMatch.value).toBe('A01-04')
    expect(locMatch.rule?.id).toBe('loc')
    expect(locMatch.rule?.targetKey).toBe('location')

    const lotMatch = classifyScannedBarcode('LOT4201', rules)
    expect(lotMatch.value).toBe('LOT4201')
    expect(lotMatch.rule?.id).toBe('lot')

    const unmatched = classifyScannedBarcode('ITEM-999', rules)
    expect(unmatched).toEqual({ rawValue: 'ITEM-999', value: 'ITEM-999' })
    expect(unmatched.rule).toBeUndefined()

    const noRules = classifyScannedBarcode('  RAW-1  ', undefined)
    expect(noRules).toEqual({ rawValue: 'RAW-1', value: 'RAW-1' })
  })
})

describe('GS1-128 / GS1 DataMatrix parser', () => {
  it.each([
    '(01)7(37)ABC',
    '10',
    'plain(10)LOT',
    ']C101006141419999961712',
    '(01)00614141999996(10)',
    '(01)00614141999996(88)X',
    '0100614141999996XX',
    '(37)ABC',
    '37ABC',
    '(01)0061414199999X',
    '010061414199999X',
    '(10)' + 'X'.repeat(21),
    '241' + 'X'.repeat(31),
    '(30)123456789',
  ])('rejects the whole malformed GS1 input %j', (raw) => {
    expect(parseGs1Barcode(raw)).toBeUndefined()
  })

  it.each(['(17)260231', '17260231', '(15)AB0101', '11250229', '(13)261300'])(
    'rejects invalid GS1 calendar date %j',
    (raw) => {
      expect(parseGs1Barcode(raw)).toBeUndefined()
    },
  )

  it('resolves leap day and day zero using the encoded month', () => {
    expect(parseGs1Barcode('(11)240229(17)240200')).toMatchObject({
      productionDate: '2024-02-29',
      expiryDate: '2024-02-29',
    })
  })

  it.each([']C110LOT(A)', '(10)LOT(A)'])('preserves literal parentheses in %j', (raw) => {
    expect(parseGs1Barcode(raw)?.lot).toBe('LOT(A)')
  })

  it('treats even AI-shaped parentheses as literal in a symbology-identified field', () => {
    expect(parseGs1Barcode(']d210LOT(17)')?.lot).toBe('LOT(17)')
  })

  it('parses parenthesized human-readable GS1 barcodes with normalized dates', () => {
    const parsed = parseGs1Barcode(
      '(01)00614141999996(11)250315(17)271200(10)LOT-88A(37)24(21)SER9001',
    )
    expect(parsed).toEqual({
      ais: {
        '01': '00614141999996',
        '11': '2025-03-15',
        '17': '2027-12-31',
        '10': 'LOT-88A',
        '37': '24',
        '21': 'SER9001',
      },
      gtin: '00614141999996',
      productionDate: '2025-03-15',
      expiryDate: '2027-12-31',
      lot: 'LOT-88A',
      quantity: '24',
      serial: 'SER9001',
    })
  })

  it('parses raw FNC1 payloads with symbology prefixes and GS delimiters', () => {
    const raw = ']C101006141419999961799063010LOT-XYZ\u001d3712\u001d00000123456789012345'
    const parsed = parseGs1Barcode(raw)
    expect(parsed).toEqual({
      ais: {
        '01': '00614141999996',
        '17': '1999-06-30',
        '10': 'LOT-XYZ',
        '37': '12',
        '00': '000123456789012345',
      },
      gtin: '00614141999996',
      expiryDate: '1999-06-30',
      lot: 'LOT-XYZ',
      quantity: '12',
      sscc: '000123456789012345',
    })
  })

  it('returns undefined for blank or non-GS1 payloads and stops cleanly on truncated fixed AIs', () => {
    expect(parseGs1Barcode('   ')).toBeUndefined()
    expect(parseGs1Barcode('PLAIN-SKU-1234')).toBeUndefined()
    expect(parseGs1Barcode(']d20112345')).toBeUndefined()
  })
})

describe('Quantity & UoM input model', () => {
  it('distinguishes empty from zero and rejects ambiguous partial edits without coercion', () => {
    expect(parseQuantity('  ', 2)).toEqual({ kind: 'empty' })
    expect(parseQuantity('0', 2)).toEqual({ kind: 'valid', value: 0 })
    expect(positiveQuantityMessage).toBe('Enter a quantity greater than 0.')

    for (const bad of ['1.', '.5', '-1', '1e3', 'Infinity', '1,000', '0x10', '2 units', 'NaN']) {
      expect(parseQuantity(bad, 2)).toEqual({ kind: 'invalid' })
    }
  })

  it('enforces precision bounds, safe-integer scaling, and range checks', () => {
    expect(parseQuantity(' 002.50 ', 2)).toEqual({ kind: 'valid', value: 2.5 })
    expect(parseQuantity('2.501', 2)).toEqual({ kind: 'invalid' })
    expect(parseQuantity('2.0', 0)).toEqual({ kind: 'invalid' })
    expect(parseQuantity('9007199254740992', 0)).toEqual({ kind: 'invalid' })
    expect(parseQuantity('9007199254740990.9', 2)).toEqual({ kind: 'invalid' })
    expect(() => parseQuantity('1', -1)).toThrow(RangeError)
    expect(() => parseQuantity('1', 7)).toThrow(RangeError)
    expect(() => parseQuantity('1', 1.5)).toThrow(RangeError)
  })

  it('rejects quantities that change at the requested resolution or on display', () => {
    for (const input of ['90071992547409.01', '90071992547409.09', '90071992547409.10']) {
      expect(parseQuantity(input, 2)).toEqual({
        kind: 'invalid',
        message: 'Enter a smaller quantity to preserve the decimal places.',
      })
    }
    expect(parseQuantity('0090071992547409.02', 2)).toEqual({
      kind: 'valid',
      value: 90071992547409.02,
    })
  })

  it('formats quantities with non-breaking space units and rejects non-finite numbers', () => {
    expect(formatQuantity(24, 'EA')).toBe('24\u00A0EA')
    expect(formatQuantity(' 12.5 ', ' LB ')).toBe('12.5\u00A0LB')
    expect(formatQuantity(0)).toBe('0')
    expect(formatQuantity(5, '   ')).toBe('5')
    expect(() => formatQuantity(Number.NaN, 'EA')).toThrow(RangeError)
    expect(() => formatQuantity(Number.POSITIVE_INFINITY, 'EA')).toThrow(RangeError)
  })
})
