import * as fc from 'fast-check'
import { describe, expect, it } from 'vite-plus/test'

import {
  addDecimal,
  aggregate,
  computeChartSeries,
  computeMetricValue,
  decimalAdd,
  decimalDiv,
  decimalMul,
  decimalSub,
  evaluatePredicate,
  formatDisplayValue,
  lintStackSpec,
  normalizeDecimal,
  parseDecimal,
  validateEditableCell,
  validateValue,
  type EvalContext,
  type StackSpec,
  type TableColumnSpec,
  type ValidationSeverity,
} from './core.ts'

const BASE_CTX: EvalContext = {
  state: {},
  user: { userId: 'OP1', environment: 'JDV920' },
}

describe('Wave 0 S0.3 — canonical values, aggregate, and field-rules', () => {
  it('distinguishes blank, valid decimal, and invalid values without coercing blank/null/false to 0', () => {
    expect(parseDecimal('')).toEqual({ kind: 'blank' })
    expect(parseDecimal('   ')).toEqual({ kind: 'blank' })
    expect(parseDecimal(null)).toEqual({ kind: 'blank' })
    expect(parseDecimal(undefined)).toEqual({ kind: 'blank' })
    expect(parseDecimal(0)).toEqual({ kind: 'number', value: 0 })
    expect(parseDecimal('0')).toEqual({ kind: 'number', value: 0 })
    expect(parseDecimal('-12.5')).toEqual({ kind: 'number', value: -12.5 })
    expect(parseDecimal('00042')).toEqual({ kind: 'number', value: 42 })
    expect(parseDecimal(false)).toEqual({ kind: 'invalid' })
    expect(parseDecimal(true)).toEqual({ kind: 'invalid' })
    expect(parseDecimal('1,250.50')).toEqual({ kind: 'invalid' })
    expect(parseDecimal('$1,250.50', { allowCurrencyAndCommas: true })).toEqual({
      kind: 'number',
      value: 1250.5,
    })
    expect(parseDecimal('.25')).toEqual({ kind: 'number', value: 0.25 })
    expect(parseDecimal('.25', { allowCurrencyAndCommas: true })).toEqual({
      kind: 'number',
      value: 0.25,
    })
    expect(parseDecimal('$.25', { allowCurrencyAndCommas: true })).toEqual({
      kind: 'number',
      value: 0.25,
    })
    expect(parseDecimal(Number.NaN)).toEqual({ kind: 'invalid' })
    expect(parseDecimal(Number.POSITIVE_INFINITY)).toEqual({ kind: 'invalid' })
  })

  it('prevents blank/null/false from evaluating as 0 in numeric predicates', () => {
    for (const blankVal of ['', '   ', null, undefined, false]) {
      const ctx: EvalContext = { ...BASE_CTX, state: { qty: blankVal } }
      expect(evaluatePredicate({ op: 'lt', left: { $state: 'qty' }, right: 5 }, ctx)).toBe(false)
      expect(evaluatePredicate({ op: 'lte', left: { $state: 'qty' }, right: 0 }, ctx)).toBe(false)
      expect(evaluatePredicate({ op: 'gte', left: { $state: 'qty' }, right: 0 }, ctx)).toBe(false)
    }
    const zeroCtx: EvalContext = { ...BASE_CTX, state: { qty: '0' } }
    expect(evaluatePredicate({ op: 'lt', left: { $state: 'qty' }, right: 5 }, zeroCtx)).toBe(true)
    expect(evaluatePredicate({ op: 'lte', left: { $state: 'qty' }, right: 0 }, zeroCtx)).toBe(true)
  })

  it('performs decimal-safe math and shares one aggregation engine across metrics and charts', () => {
    expect(decimalAdd(0.1, 0.2)).toBe(0.3)
    expect(decimalAdd(Number.MAX_VALUE, 0)).toBe(Number.MAX_VALUE)
    expect(normalizeDecimal(Number.MAX_VALUE)).toBe(Number.MAX_VALUE)
    expect(addDecimal('$1,250.50', 249.5, { allowCurrencyAndCommas: true })).toEqual({
      ok: true,
      value: 1500,
    })
    expect(addDecimal('', 5)).toEqual({ ok: true, value: 5 })
    expect(addDecimal(1.5, null)).toEqual({ ok: true, value: 1.5 })
    expect(addDecimal(Number.MAX_VALUE, Number.MAX_VALUE)).toEqual({
      ok: false,
      reason: 'non-finite',
    })
    expect(addDecimal(-Number.MAX_VALUE, -Number.MAX_VALUE)).toEqual({
      ok: false,
      reason: 'non-finite',
    })
    expect(addDecimal('not-a-number', 1)).toEqual({ ok: false, reason: 'non-numeric' })
    expect(addDecimal(1, 'not-a-number')).toEqual({ ok: false, reason: 'non-numeric' })
    expect(addDecimal(Number.MAX_VALUE, 0)).toEqual({ ok: true, value: Number.MAX_VALUE })
    expect(decimalSub(1.0, 0.9)).toBe(0.1)
    expect(decimalMul(0.1, 0.2)).toBe(0.02)
    expect(decimalDiv(1, 0)).toBeUndefined()

    const rows = [
      { group: 'A', qty: '0.1' },
      { group: 'A', qty: '0.2' },
      { group: 'A', qty: '' },
      { group: 'A', qty: null },
      { group: 'B', qty: '$1,000.50' },
    ]
    expect(aggregate(rows, 'count')).toBe(5)
    expect(aggregate(rows, 'sum', (r) => r.qty, { allowCurrencyAndCommas: true })).toBe(1000.8)
    // Average skips blanks (divides by 3 valid numbers, not 5)
    expect(aggregate(rows, 'avg', (r) => r.qty, { allowCurrencyAndCommas: true })).toBe(333.6)
    expect(aggregate([], 'min', () => 1)).toBe(0)
    expect(aggregate([{ q: 2 }, { q: 8 }, { q: 5 }], 'min', (r) => r.q)).toBe(2)
    expect(aggregate([{ q: 2 }, { q: 8 }, { q: 5 }], 'max', (r) => r.q)).toBe(8)

    expect(computeMetricValue(rows, 'sum', 'qty')).toBe(1000.8)
    const series = computeChartSeries(rows, {
      labelKey: 'group',
      valueKey: 'qty',
      aggregate: 'sum',
    })
    expect(series.find((b) => b.label === 'A')?.value).toBe(0.3)
    expect(series.find((b) => b.label === 'B')?.value).toBe(1000.5)
  })

  it('unifies field-rules validation with explicit severity and removes hidden grid min=0 default', () => {
    const warnIssue = validateValue(
      { label: 'Variance', kind: 'number', max: 10, severity: 'warn' },
      '15',
    )
    expect(warnIssue).toEqual({
      severity: 'warn',
      message: 'Variance must be at most 10.',
    })

    // Editable numeric column without explicit min allows negative JDE inventory adjustments
    const adjCol: TableColumnSpec = {
      key: 'adjQty',
      label: 'Adjustment Qty',
      editable: true,
      editType: 'number',
    }
    expect(validateEditableCell(adjCol, '-5')).toBeUndefined()

    const nonNegCol: TableColumnSpec = { ...adjCol, min: 0 }
    expect(validateEditableCell(nonNegCol, '-5')).toBe('Adjustment Qty must be at least 0.')
  })

  it('exercises all field-rules boundaries (formatRawText, max, pattern, maxLength, switch)', () => {
    // formatRawText: null/undefined/object become empty, number/boolean stringify
    expect(validateValue({ label: 'Field', required: true }, null)?.message).toContain('required')
    expect(validateValue({ label: 'Field', required: true }, undefined)?.message).toContain(
      'required',
    )
    expect(validateValue({ label: 'Field', required: true }, { nested: 1 })?.message).toContain(
      'required',
    )
    expect(validateValue({ label: 'Field', required: true }, 42)).toBeUndefined()
    expect(validateValue({ label: 'Field', required: true }, false)).toBeUndefined()

    // Exact numeric min and max boundaries (min: 0 passes 0, fails -1; max: 10 passes 10, fails 11)
    expect(validateValue({ label: 'Qty', kind: 'number', min: 0 }, '0')).toBeUndefined()
    expect(validateValue({ label: 'Qty', kind: 'number', min: 0 }, '-1')?.message).toContain(
      'at least 0',
    )
    expect(validateValue({ label: 'Qty', kind: 'number' }, '-5')).toBeUndefined()
    expect(validateValue({ label: 'Qty', kind: 'number', max: 10 }, '10')).toBeUndefined()
    expect(validateValue({ label: 'Qty', kind: 'number', max: 10 }, '11')?.message).toContain(
      'at most 10',
    )

    // Pattern validation (blank pattern ignored, match passes, mismatch fails)
    expect(validateValue({ label: 'Code', pattern: '   ' }, 'anything')).toBeUndefined()
    expect(validateValue({ label: 'Code', pattern: '^[A-Z]+$' }, 'ABC')).toBeUndefined()
    expect(validateValue({ label: 'Code', pattern: '^[A-Z]+$' }, '123')?.message).toContain(
      'does not match',
    )

    // maxLength (<= 0 ignored, exact length passes, checkRawLength true vs false)
    expect(validateValue({ label: 'Note', maxLength: 0 }, 'abcdef')).toBeUndefined()
    expect(validateValue({ label: 'Note', maxLength: 3 }, 'abc')).toBeUndefined()
    expect(validateValue({ label: 'Note', maxLength: 3 }, 'abcd')?.message).toContain(
      '3 characters or fewer',
    )
    expect(
      validateValue({ label: 'Note', maxLength: 3, checkRawLength: false }, '  ab  '),
    ).toBeUndefined()
    expect(
      validateValue({ label: 'Note', maxLength: 3, checkRawLength: true }, '  ab  ')?.message,
    ).toContain('3 characters or fewer')

    // Switch kind required check
    expect(
      validateValue({ label: 'Confirm', kind: 'switch', required: true }, false)?.message,
    ).toContain('required')
    expect(
      validateValue({ label: 'Confirm', kind: 'switch', required: true }, true),
    ).toBeUndefined()

    // explicitBlankAllowed (JDE UDC explicit space option)
    expect(
      validateValue({ label: 'UDC', required: true, explicitBlankAllowed: true }, ' '),
    ).toBeUndefined()
    expect(
      validateValue({ label: 'UDC', required: true, explicitBlankAllowed: false }, ' ')?.message,
    ).toContain('required')
  })

  it('emits preflight warning when lt/lte predicate reads an optional blankable form field', () => {
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'blankable-lint', title: 'Blankable Lint' },
      orchestrations: {},
      initialState: { qty: '' },
      initialCard: 'c1',
      cards: [
        {
          id: 'c1',
          title: 'Count',
          blocks: [
            {
              kind: 'form',
              id: 'f1',
              fields: [{ id: 'qty', kind: 'number', label: 'Quantity', stateKey: 'qty' }],
              actions: [],
            },
            {
              kind: 'banner',
              id: 'b1',
              tone: 'warning',
              message: 'Low qty',
              visible: { op: 'lt', left: { $state: 'qty' }, right: 5 },
            },
          ],
        },
      ],
    }
    const findings = lintStackSpec(spec)
    expect(findings.some((f) => f.code === 'NUMERIC_PREDICATE_ON_BLANKABLE_FIELD')).toBe(true)
  })

  it('formats display values consistently across primitives, nullish values, and objects', () => {
    expect(formatDisplayValue(undefined)).toBe('')
    expect(formatDisplayValue(null)).toBe('')
    expect(formatDisplayValue('0042')).toBe('0042')
    expect(formatDisplayValue(0)).toBe('0')
    expect(formatDisplayValue(Number.NaN)).toBe('NaN')
    expect(formatDisplayValue(false)).toBe('false')
    expect(formatDisplayValue(true)).toBe('true')
    expect(formatDisplayValue({ a: 1 })).toBe('{"a":1}')
  })

  it('returns 0 from numeric aggregates when no selector is provided', () => {
    expect(aggregate([{ amount: 10 }], 'sum')).toBe(0)
    expect(aggregate([{ amount: 10 }], 'avg')).toBe(0)
    expect(aggregate([{ amount: 10 }], 'min')).toBe(0)
    expect(aggregate([{ amount: 10 }], 'max')).toBe(0)
  })
})

const FIELD_KINDS = ['text', 'number', 'select', 'switch'] as const
const FIELD_INPUT_CASES = [
  'empty',
  'whitespace',
  'valid',
  'below-min',
  'above-max',
  'invalid-num',
  'over-length',
  'pattern-fail',
] as const

function rawValueForFieldCase(
  kind: (typeof FIELD_KINDS)[number],
  inputCase: (typeof FIELD_INPUT_CASES)[number],
): unknown {
  if (kind === 'switch') {
    return inputCase === 'valid'
  }
  switch (inputCase) {
    case 'empty':
      return ''
    case 'whitespace':
      return '   '
    case 'valid':
      return '50'
    case 'below-min':
      return '5'
    case 'above-max':
      return '150'
    case 'invalid-num':
      return 'ABC'
    case 'over-length':
      return '1234567'
    case 'pattern-fail':
      return 'bad!'
  }
}

const VALUE_PARTITION_SAMPLES: readonly {
  readonly inputClass: 'blank' | 'zero' | 'strict-number' | 'formatted-currency' | 'invalid'
  readonly raw: unknown
}[] = [
  { inputClass: 'blank', raw: undefined },
  { inputClass: 'blank', raw: null },
  { inputClass: 'blank', raw: '' },
  { inputClass: 'blank', raw: '   ' },
  { inputClass: 'blank', raw: '\t\n' },
  { inputClass: 'zero', raw: 0 },
  { inputClass: 'zero', raw: -0 },
  { inputClass: 'zero', raw: '0' },
  { inputClass: 'zero', raw: '-0.0' },
  { inputClass: 'strict-number', raw: 42 },
  { inputClass: 'strict-number', raw: '-12.5' },
  { inputClass: 'strict-number', raw: '.25' },
  { inputClass: 'formatted-currency', raw: '$1,234.50' },
  { inputClass: 'formatted-currency', raw: '1,000' },
  { inputClass: 'invalid', raw: Number.NaN },
  { inputClass: 'invalid', raw: Number.POSITIVE_INFINITY },
  { inputClass: 'invalid', raw: true },
  { inputClass: 'invalid', raw: false },
  { inputClass: 'invalid', raw: {} },
  { inputClass: 'invalid', raw: '12abc' },
]

const BLANK_FIELD_CASES = new Set<string>(['empty', 'whitespace'])

function assertFieldRuleMatrixRow(params: {
  readonly kind: (typeof FIELD_KINDS)[number]
  readonly required: boolean
  readonly explicitBlankAllowed: boolean
  readonly severity: ValidationSeverity
  readonly inputCase: (typeof FIELD_INPUT_CASES)[number]
}): {
  readonly blankPass: boolean
  readonly requiredFail: boolean
  readonly emitted?: ValidationSeverity
} {
  const { kind, required, explicitBlankAllowed, severity, inputCase } = params
  const issue = validateValue(
    {
      label: 'Qty',
      kind,
      required,
      explicitBlankAllowed,
      severity,
      min: 10,
      max: 100,
      maxLength: 6,
      pattern: '^[A-Z0-9]+$',
    },
    rawValueForFieldCase(kind, inputCase),
  )
  const isOptionalBlank =
    kind !== 'switch' && !required && !explicitBlankAllowed && BLANK_FIELD_CASES.has(inputCase)
  if (isOptionalBlank) {
    expect(issue).toBeUndefined()
  }
  if (issue !== undefined) {
    expect(issue.severity).toBe(severity)
  }
  const isEmptyNumber = kind === 'number' && inputCase === 'empty'
  return {
    blankPass: isEmptyNumber && isOptionalBlank,
    requiredFail: isEmptyNumber && required && issue !== undefined,
    ...(issue !== undefined ? { emitted: issue.severity } : {}),
  }
}

describe('exhaustive decision tables & properties for field-rules and values', () => {
  it('verifies optional-blank safety and warn/block severity lattice across all 256 field-rule combinations', () => {
    const observations: ReturnType<typeof assertFieldRuleMatrixRow>[] = []

    for (const kind of FIELD_KINDS) {
      for (const required of [false, true]) {
        for (const explicitBlankAllowed of [false, true]) {
          for (const severity of ['block', 'warn'] as readonly ValidationSeverity[]) {
            for (const inputCase of FIELD_INPUT_CASES) {
              observations.push(
                assertFieldRuleMatrixRow({
                  kind,
                  required,
                  explicitBlankAllowed,
                  severity,
                  inputCase,
                }),
              )
            }
          }
        }
      }
    }

    expect(observations.filter((o) => o.blankPass).length).toBeGreaterThan(0)
    expect(observations.filter((o) => o.requiredFail).length).toBeGreaterThan(0)
    expect(observations.filter((o) => o.emitted === 'warn').length).toBeGreaterThan(0)
    expect(observations.filter((o) => o.emitted === 'block').length).toBeGreaterThan(0)
  })

  it('property: numeric range warn rules pass optional blank and in-range values and warn outside bounds', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: -50, max: 50 }),
        fc.integer({ min: 1, max: 50 }),
        fc.integer({ min: 1, max: 10 }),
        fc.integer({ min: 1, max: 10 }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        (min, span, underOffset, overOffset, ratio) => {
          const max = min + span
          const inside = Math.min(max, Math.max(min, Math.round(min + span * ratio)))
          const rule = {
            label: 'Qty',
            kind: 'number' as const,
            min,
            max,
            severity: 'warn' as const,
          }
          expect(validateValue(rule, '')).toBeUndefined()
          expect(validateValue(rule, inside)).toBeUndefined()
          expect(validateValue(rule, min - underOffset)?.severity).toBe('warn')
          expect(validateValue(rule, max + overOffset)?.severity).toBe('warn')
        },
      ),
      { numRuns: 80, seed: 2026 },
    )
  })

  it('verifies strict disjointness of blank, number(0), strict, formatted, and invalid partitions across all 40 cases', () => {
    let blankHits = 0
    let zeroHits = 0
    let invalidHits = 0

    for (const sample of VALUE_PARTITION_SAMPLES) {
      for (const allowCurrencyAndCommas of [false, true]) {
        const parsed = parseDecimal(sample.raw, { allowCurrencyAndCommas })
        if (sample.inputClass === 'blank') {
          expect(parsed).toEqual({ kind: 'blank' })
          blankHits += 1
        } else if (sample.inputClass === 'zero') {
          expect(parsed.kind).toBe('number')
          expect(parsed.kind === 'number' && parsed.value === 0).toBe(true)
          zeroHits += 1
        } else if (sample.inputClass === 'strict-number') {
          expect(parsed.kind).toBe('number')
        } else if (sample.inputClass === 'formatted-currency') {
          expect(parsed.kind).toBe(allowCurrencyAndCommas ? 'number' : 'invalid')
          if (!allowCurrencyAndCommas) {
            invalidHits += 1
          }
        } else {
          expect(parsed).toEqual({ kind: 'invalid' })
          invalidHits += 1
        }
      }
    }

    expect(blankHits).toBeGreaterThan(0)
    expect(zeroHits).toBeGreaterThan(0)
    expect(invalidHits).toBeGreaterThan(0)
  })

  it('property: aggregate skips blanks/invalids and decimal helpers remain exact with div-by-zero returning undefined', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: -20, max: 0 }),
        fc.integer({ min: 1, max: 25 }),
        fc.integer({ min: 1, max: 25 }),
        (a, b, cStep) => {
          const c = b + cStep
          const list = [{ q: '' }, { q: a }, { q: '  ' }, { q: b }, { q: 'bad' }, { q: c }]
          expect(aggregate(list, 'count')).toBe(6)
          expect(aggregate(list, 'sum', (r) => r.q)).toBe(a + b + c)
          expect(aggregate(list, 'min', (r) => r.q)).toBe(a)
          expect(aggregate(list, 'max', (r) => r.q)).toBe(c)
          const expectedAvg = Math.round(((a + b + c) / 3) * 1e10) / 1e10
          expect(aggregate(list, 'avg', (r) => r.q)).toBe(expectedAvg)
          expect(decimalAdd(a, b)).toBe(a + b)
          expect(decimalSub(c, a)).toBe(c - a)
          expect(decimalDiv(a, 0)).toBeUndefined()
          expect(decimalDiv(a * b, b)).toBe(a)
        },
      ),
      { numRuns: 80, seed: 2026 },
    )
  })

  it('rejects non-decimal numeric literals (scientific/hex) and enforces custom field-rule messages and strict undefined returns', () => {
    expect(parseDecimal('1e5')).toEqual({ kind: 'invalid' })
    expect(parseDecimal('0x10')).toEqual({ kind: 'invalid' })
    expect(parseDecimal('Infinity')).toEqual({ kind: 'invalid' })

    expect(
      validateValue(
        { label: 'Qty', kind: 'number', min: 1, max: 10, invalidNumberMessage: 'Custom bad num' },
        'not-a-number',
      ),
    ).toEqual({ severity: 'block', message: 'Custom bad num' })
    expect(
      validateValue(
        { label: 'Code', kind: 'text', pattern: '^[A-Z]+$', patternMessage: 'Custom bad pattern' },
        '123',
      ),
    ).toEqual({ severity: 'block', message: 'Custom bad pattern' })
    expect(
      validateValue(
        { label: 'Code', kind: 'text', required: true, requiredMessage: 'Custom required' },
        '',
      ),
    ).toEqual({ severity: 'block', message: 'Custom required' })
    // Strict undefined returns (never null) for invalid regex and passing/disabled maxLength
    expect(validateValue({ label: 'Code', kind: 'text', pattern: '[' }, 'abc')).toBeUndefined()
    expect(validateValue({ label: 'Code', kind: 'text', maxLength: 0 }, 'abcdef')).toBeUndefined()
    expect(validateValue({ label: 'Code', kind: 'text', maxLength: 5 }, 'abc')).toBeUndefined()
  })
})
