import { describe, expect, it } from 'vite-plus/test'

import {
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
  parseDecimal,
  validateEditableCell,
  validateValue,
  type EvalContext,
  type StackSpec,
  type TableColumnSpec,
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
