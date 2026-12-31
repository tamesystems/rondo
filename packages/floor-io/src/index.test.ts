import { describe, expect, expectTypeOf, it } from 'vite-plus/test'

import {
  classifyScannedBarcode,
  evaluateScanSubmission,
  formatQuantity,
  normalizeScannedBarcode,
  parseGs1Barcode,
  parseQuantity,
  parseQuantityWithRule,
  positiveQuantityMessage,
  SCAN_PATTERN_MAX_CHARS,
  SILENT_OPERATOR_FEEDBACK,
  validateScanRulePattern,
  type OperatorFeedback,
  type OperatorFeedbackKind,
  type QuantityRule,
  type ScanClassification,
  type ScanNormalizationStep,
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
    expect(locMatch.rawValue).toBe('  loc-A01-04  ')
    expect(locMatch.value).toBe('A01-04')
    expect(locMatch.rule?.id).toBe('loc')
    expect(locMatch.rule?.targetKey).toBe('location')

    const lotMatch = classifyScannedBarcode('LOT4201', rules)
    expect(lotMatch.value).toBe('LOT4201')
    expect(lotMatch.rule?.id).toBe('lot')

    const unmatched = classifyScannedBarcode('  ITEM-999  ', rules)
    expect(unmatched).toEqual({ rawValue: '  ITEM-999  ', value: 'ITEM-999' })
    expect(unmatched.rule).toBeUndefined()

    const noRules = classifyScannedBarcode('  RAW-1  ', undefined)
    expect(noRules).toEqual({ rawValue: '  RAW-1  ', value: 'RAW-1' })
  })

  it('normalizes a routed scan and preserves the exact scanner input', () => {
    const code = '123456789012'
    const rawValue = `  ${code}  `
    const normalizedValue = '0123456789012'
    const appliedSteps = [{ kind: 'padStart', before: code, after: normalizedValue }]
    const normalize = [
      { kind: 'padStart', length: 13, fill: '0', whenLength: 12, digitsOnly: true },
    ] as const
    const rule = { id: 'lookup', label: 'Lookup', pattern: '^\\d{12}$', normalize }

    expect.soft(classifyScannedBarcode(rawValue, [rule])).toEqual({
      rawValue,
      value: normalizedValue,
      normalizedValue,
      appliedSteps,
      rule,
    })
    expect(normalizeScannedBarcode(code, normalize)).toEqual({
      rawValue: code,
      normalizedValue,
      changed: true,
      appliedSteps,
    })
    expect(normalizeScannedBarcode('ABC456789012', normalize)).toEqual({
      rawValue: 'ABC456789012',
      normalizedValue: 'ABC456789012',
      changed: false,
      appliedSteps: [],
    })
    for (const guardedTrim of [
      { kind: 'trim', digitsOnly: true },
      { kind: 'trim', whenLength: 12 },
    ] as const) {
      const guardedRule = { ...rule, normalize: [guardedTrim, ...normalize] }
      expect(classifyScannedBarcode(rawValue, [guardedRule])).toEqual({
        rawValue,
        value: normalizedValue,
        normalizedValue,
        appliedSteps,
        rule: guardedRule,
      })
    }
    const prependRule = {
      id: 'tag',
      label: 'Tag',
      pattern: '^[A-Z]{3}$',
      normalize: [
        { kind: 'trim', whenLength: 3 },
        { kind: 'prepend', value: 'X-' },
      ] as const,
    }
    expect(classifyScannedBarcode('  ABC ', [prependRule])).toMatchObject({
      rawValue: '  ABC ',
      value: 'X-ABC',
      normalizedValue: 'X-ABC',
      appliedSteps: [{ kind: 'prepend', before: 'ABC', after: 'X-ABC' }],
    })
  })

  it('traces only changes in order and applies guards to the current scan', () => {
    const input = '  X-ß!  '
    const normalize = [
      { kind: 'trim' },
      { kind: 'stripPrefix', value: 'X-' },
      { kind: 'stripSuffix', value: '!' },
      { kind: 'case', to: 'upper', whenLength: [1, 3] },
      { kind: 'padEnd', fill: '0', length: 3, digitsOnly: true },
      { kind: 'padEnd', fill: '0', length: 3 },
      { kind: 'prepend', value: 'A' },
      { kind: 'append', value: 'Z' },
      { kind: 'stripSuffix', value: '' },
    ] as const
    const appliedSteps = [
      { kind: 'trim', before: input, after: 'X-ß!' },
      { kind: 'stripPrefix', before: 'X-ß!', after: 'ß!' },
      { kind: 'stripSuffix', before: 'ß!', after: 'ß' },
      { kind: 'case', before: 'ß', after: 'SS' },
      { kind: 'padEnd', before: 'SS', after: 'SS0' },
      { kind: 'prepend', before: 'SS0', after: 'ASS0' },
      { kind: 'append', before: 'ASS0', after: 'ASS0Z' },
    ]
    const rule = { id: 'lookup', label: 'Lookup', prefix: 'x-', normalize }
    expect(classifyScannedBarcode(input, [rule])).toEqual({
      rawValue: input,
      value: 'ASS0Z',
      normalizedValue: 'ASS0Z',
      appliedSteps,
      rule,
    })
    const stripRule = { ...rule, stripPrefix: true }
    expect(classifyScannedBarcode('  X- ß!  ', [stripRule])).toMatchObject({
      value: 'ASS0Z',
      appliedSteps: appliedSteps.slice(2),
    })
    expect(
      normalizeScannedBarcode('a', [
        { kind: 'case', to: 'upper' },
        { kind: 'case', to: 'lower' },
      ]),
    ).toMatchObject({ normalizedValue: 'a', changed: false })
    expect(classifyScannedBarcode(input, [{ ...rule, normalize: [] }])).toEqual({
      rawValue: input,
      value: 'X-ß!',
      rule: { ...rule, normalize: [] },
    })
  })

  it('rejects malformed normalization steps even when their guards miss', () => {
    const malformedSteps = [
      null,
      1,
      { kind: 'bogus', whenLength: 12 },
      { kind: 'prepend', whenLength: 12 },
      { kind: 'append', value: 7, whenLength: 12 },
      { kind: 'stripPrefix', value: null, whenLength: 12 },
      { kind: 'stripSuffix', whenLength: 12 },
      { kind: 'case', to: 'title', whenLength: 12 },
      { kind: 'padStart', fill: '😀', length: 13, whenLength: 12 },
      { kind: 'padEnd', fill: '0', length: 4097, whenLength: 12 },
      { kind: 'padStart', fill: '0', length: 1.5, whenLength: 12 },
      { kind: 'padEnd', fill: 0, length: 13, whenLength: 12 },
      { kind: 'padStart', fill: '0', length: -1, whenLength: 12 },
      { kind: 'trim', whenLength: '3' },
      { kind: 'trim', whenLength: [-1, 12] },
      { kind: 'trim', whenLength: Number.MAX_SAFE_INTEGER + 1 },
      { kind: 'trim', digitsOnly: 'false' },
    ]
    for (const step of malformedSteps) {
      const normalize = [step] as unknown as readonly ScanNormalizationStep[]
      const rule = { id: 'lookup', label: 'Lookup', normalize }
      expect(() => classifyScannedBarcode('abc', [rule]), JSON.stringify(step)).toThrow(RangeError)
      expect(() => normalizeScannedBarcode('abc', normalize), JSON.stringify(step)).toThrow(
        RangeError,
      )
    }
    expect(() =>
      normalizeScannedBarcode('abc', null as unknown as readonly ScanNormalizationStep[]),
    ).toThrow(RangeError)
  })

  it('rejects scan growth beyond 4096 UTF-16 code units and permits oversized no-ops', () => {
    const rawValue = 'ß'.repeat(4096)
    const rule = { id: 'lookup', label: 'Lookup' }
    for (const step of [
      { kind: 'prepend', value: 'X' },
      { kind: 'append', value: 'X' },
      { kind: 'case', to: 'upper' },
    ] as const) {
      expect(() => classifyScannedBarcode(rawValue, [{ ...rule, normalize: [step] }])).toThrow(
        RangeError,
      )
      expect(() => normalizeScannedBarcode(rawValue, [step])).toThrow(RangeError)
    }
    for (const kind of ['padStart', 'padEnd'] as const) {
      expect(
        normalizeScannedBarcode('X', [{ kind, length: 4096, fill: '0' }]).normalizedValue,
      ).toHaveLength(4096)
    }
    const oversized = '1'.repeat(4097)
    expect(
      normalizeScannedBarcode(oversized, [
        { kind: 'padStart', length: 13, fill: '0', whenLength: 12 },
        { kind: 'append', value: '' },
      ]),
    ).toEqual({
      rawValue: oversized,
      normalizedValue: oversized,
      changed: false,
      appliedSteps: [],
    })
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

  it('accepts whole-number counts and enforces the operation zero policy', () => {
    const count = { syntax: 'integer', allowZero: true } as const
    for (const rawValue of ['0', '42']) {
      expect(parseQuantityWithRule(rawValue, count)).toEqual({
        kind: 'valid',
        rawValue,
        normalizedValue: rawValue,
        value: Number(rawValue),
      })
    }
    expect(parseQuantityWithRule('1.25', count)).toMatchObject({
      kind: 'invalid',
      reason: 'integer-only',
      message: 'Enter a whole number.',
    })
    expect(parseQuantityWithRule('0', { ...count, allowZero: false })).toMatchObject({
      kind: 'invalid',
      reason: 'zero-not-allowed',
      message: positiveQuantityMessage,
    })
  })

  it('rejects malformed quantity rules even with empty input', () => {
    const rule = { syntax: 'decimal', allowZero: false } as const
    for (const malformed of [
      null,
      { syntax: 'Integer' },
      { ...rule, syntax: 'mixed' },
      { ...rule, allowZero: 'false' },
      { ...rule, syntax: 'integer', precision: 2 },
      { ...rule, precision: -1 },
      { ...rule, precision: 1.5 },
      { ...rule, precision: 7 },
      { ...rule, precision: null },
      { ...rule, min: Number.NaN },
      { ...rule, max: Number.POSITIVE_INFINITY },
      { ...rule, min: '1' },
      { ...rule, min: 1, max: 0 },
    ]) {
      expect(() => parseQuantityWithRule(' ', malformed as unknown as QuantityRule)).toThrow(
        RangeError,
      )
    }
  })

  it('reports decimal syntax, precision and bounds separately and preserves submitted text', () => {
    const issue = {
      syntax: 'decimal',
      precision: 2,
      allowZero: false,
      min: 0.01,
      max: 100,
    } as const
    expect(parseQuantityWithRule(' 12.50 ', issue)).toEqual({
      kind: 'valid',
      rawValue: ' 12.50 ',
      normalizedValue: '12.50',
      value: 12.5,
    })
    expect(parseQuantityWithRule('0.01', issue)).toEqual({
      kind: 'valid',
      rawValue: '0.01',
      normalizedValue: '0.01',
      value: 0.01,
    })
    expect(parseQuantityWithRule('100', issue)).toEqual({
      kind: 'valid',
      rawValue: '100',
      normalizedValue: '100',
      value: 100,
    })
    expect(parseQuantityWithRule(' 000.10 ', issue).normalizedValue).toBe('000.10')
    expect(parseQuantityWithRule(' ', issue)).toEqual({
      kind: 'empty',
      rawValue: ' ',
      normalizedValue: '',
    })
    for (const [input, reason, message] of [
      ['1e1', 'syntax', 'Enter a quantity, such as 12 or 12.5.'],
      ['0', 'zero-not-allowed', positiveQuantityMessage],
      ['1.234', 'precision-exceeded', 'Enter a quantity with at most 2 decimal places.'],
      ['100.01', 'above-max', 'Enter a quantity of at most 100.'],
      [
        '90071992547409.01',
        'out-of-range',
        'Enter a smaller quantity to preserve the decimal places.',
      ],
    ]) {
      expect(parseQuantityWithRule(` ${input} `, issue)).toEqual({
        kind: 'invalid',
        rawValue: ` ${input} `,
        normalizedValue: input,
        reason,
        message,
      })
    }
    expect(parseQuantityWithRule('0.01', { ...issue, min: 0.02 })).toMatchObject({
      reason: 'below-min',
      message: 'Enter a quantity of at least 0.02.',
    })
    expect(parseQuantityWithRule('1.23', { ...issue, precision: 1 })).toMatchObject({
      reason: 'precision-exceeded',
      message: 'Enter a quantity with at most 1 decimal place.',
    })
    expect(parseQuantityWithRule('1', { ...issue, max: 1e-7, min: undefined })).toMatchObject({
      reason: 'above-max',
      message: 'Enter a quantity of at most 0.0000001.',
    })
    expect(parseQuantityWithRule('1', { ...issue, min: 1e21, max: undefined })).toMatchObject({
      reason: 'below-min',
      message: 'Enter a quantity of at least 1000000000000000000000.',
    })
  })
})
