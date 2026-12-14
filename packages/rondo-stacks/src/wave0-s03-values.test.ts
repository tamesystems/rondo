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
})
