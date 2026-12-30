import { describe, expect, it } from 'vite-plus/test'
import type { BindingExpr, StackBlock, StackSpec } from './spec.ts'
import { lintStackStaticTypes } from './static-typecheck.ts'

const read = { name: 'Read', label: 'Read', mode: 'query', inputFormat: 'inputs' } as const
function stack(overrides: Partial<StackSpec> = {}, blocks: StackBlock[] = []): StackSpec {
  return {
    version: 1,
    meta: { id: 'types', title: 'Types' },
    initialState: {},
    initialCard: 'main',
    cards: [{ id: 'main', title: 'Main', blocks }],
    orchestrations: {},
    ...overrides,
  }
}
const add = (left: BindingExpr): BindingExpr => ({ $math: { op: 'add', left, right: 1 } })
const compare = (left: BindingExpr, right: BindingExpr, op: 'eq' | 'gt' = 'gt'): BindingExpr => ({
  $cond: { op, left, right },
  whenTrue: 1,
  whenFalse: 0,
})
const strict = { checkUnknownFieldPaths: true }

describe('M11 stack expression types', () => {
  it('checks nested fields from declared outputs, initial records, table selections and form keys', () => {
    const spec = stack(
      {
        initialState: { order: { detail: { id: 1 } }, open: null },
        orchestrations: {
          read: {
            ...read,
            declaredOutputs: [
              { name: 'orderNumber', type: 'String' },
              { name: 'amount', type: 'Numeric' },
            ],
          },
        },
        resources: { selectedRow: { binding: 'read' } },
        derived: {
          bad: { $state: 'selectedRow.bogusColumn' },
          valid: { $state: 'selectedRow.orderNumber' },
          initial: { $state: 'order.detail.typo' },
          good: { $state: 'order.detail.id' },
          unknown: { $state: 'open.untyped' },
          table: { $state: 'picked.missing' },
          price: add({ $state: 'picked.price' }),
          form: { $state: 'address.typo' },
          street: { $state: 'address.street' },
          amount: add({ $state: 'selectedRow.amount' }),
        },
      },
      [
        {
          kind: 'table',
          id: 'lines',
          title: 'Lines',
          rowsPath: 'rows',
          selectStateKey: 'picked',
          columns: [{ key: 'price', label: 'Price', format: 'currency' }],
        },
        {
          kind: 'form',
          actions: [],
          id: 'form',
          fields: [{ id: 'street', label: 'Street', stateKey: 'address.street', kind: 'text' }],
        },
      ],
    )
    const findings = lintStackStaticTypes(spec, strict)
    expect(findings.map((f) => f.code)).toEqual(Array(4).fill('UNKNOWN_FIELD_PATH'))
    expect(findings.map((f) => f.message)).toEqual(
      ['selectedRow.bogusColumn', 'order.detail.typo', 'picked.missing', 'address.typo'].map(
        (path) => expect.stringContaining('"' + path + '"'),
      ),
    )
    expect(lintStackStaticTypes(spec, { checkUnknownFieldPaths: false })).toEqual([])
  })

  it('inspects captured rowsets, including hidden columns, without coercing string amounts', () => {
    const options = {
      ...strict,
      recordedReplies: {
        read: { grid: { rowset: [{ code: '0001', amount: '25.00', F4201_TRDJ: 126300 }] } },
      },
    }
    const spec = stack(
      {
        orchestrations: { read: { ...read, resultPath: 'grid.rowset' } },
        resources: { lines: { binding: 'read' } },
        derived: {
          unknown: { $state: 'picked.missing' },
          valid: { $state: 'picked.code' },
          date: compare({ $state: 'picked.F4201_TRDJ' }, { $today: {} }),
          bad: add({ $state: 'picked.amount' }),
          badSum: { $sum: { from: 'lines', field: 'amount' } },
        },
      },
      [
        {
          kind: 'table',
          id: 'lines',
          title: 'Lines',
          rowsPath: 'lines',
          selectStateKey: 'picked',
          columns: [{ key: 'amount', label: 'Amount', format: 'currency' }],
        },
      ],
    )
    expect(lintStackStaticTypes(spec, options).map((f) => [f.location, f.code])).toEqual([
      ['derived.unknown', 'UNKNOWN_FIELD_PATH'],
      ['derived.bad', 'TYPE_MISMATCH'],
      ['derived.badSum', 'TYPE_MISMATCH'],
    ])
  })

  it('checks JDE dates, padded codes and string amounts through reverse derived chains', () => {
    const spec = stack(
      {
        initialState: { amount: '12.50' },
        derived: {
          alias: { $derived: 'middle' },
          middle: { $derived: 'today' },
          today: { $today: { format: 'jdeJulian' } },
          badDate: compare({ $derived: 'alias' }, 1, 'eq'),
          badToday: add({ $today: {} }),
          badCode: compare({ $state: 'branch' }, 30, 'eq'),
          badUdc: add({ $state: 'status' }),
          badAmount: compare({ $state: 'amount' }, 1),
          badSum: add({ $state: 'amount' }),
          goodCode: compare({ $state: 'branch' }, '00030', 'eq'),
          goodDate: compare({ $state: 'ordered' }, { $derived: 'alias' }),
          goodAmount: add({ $state: 'total' }),
          cycle: { $derived: 'cycle' },
        },
      },
      [
        {
          kind: 'form',
          actions: [],
          id: 'form',
          fields: [
            { id: 'branch', stateKey: 'branch', label: 'Branch', kind: 'number', ddAlias: 'MCU' },
            {
              id: 'status',
              stateKey: 'status',
              label: 'Status',
              kind: 'select',
              udc: { sy: '00', rt: 'DT' },
            },
            { id: 'ordered', stateKey: 'ordered', label: 'Ordered', kind: 'text', ddAlias: 'TRDJ' },
            {
              id: 'total',
              stateKey: 'total',
              label: 'Total',
              kind: 'text',
              ddAlias: 'OTOT',
              decimals: 2,
            },
          ],
        },
      ],
    )
    expect(lintStackStaticTypes(spec).map((f) => [f.location, f.code])).toEqual(
      ['badDate', 'badToday', 'badCode', 'badUdc', 'badAmount', 'badSum'].map((key) => [
        'derived.' + key,
        'TYPE_MISMATCH',
      ]),
    )
  })

  it('checks prior step outputs and passes their types to declared inputs', () => {
    const spec = stack({
      orchestrations: {
        create: { ...read, declaredOutputs: [{ name: 'batchNumber', type: 'number' }] },
        use: {
          ...read,
          declaredInputs: [
            { name: 'date', type: 'Date' },
            { name: 'id', type: 'Numeric' },
          ],
        },
      },
      transactions: {
        save: {
          label: 'Save',
          steps: [
            {
              id: 'createBatch',
              label: 'Create',
              kind: 'orchestration',
              binding: 'create',
              inputs: {},
            },
            {
              id: 'post',
              label: 'Post',
              kind: 'orchestration',
              binding: 'use',
              inputs: {
                invalid: { $step: 'createBatch.nonExistentField' },
                id: { $step: 'createBatch.batchNumber' },
                date: { $step: 'createBatch.batchNumber' },
                template: { $template: '{{step.createBatch.missing}}' },
              },
            },
          ],
        },
      },
    })
    const issues = lintStackStaticTypes(spec)
    expect(issues.filter((f) => f.code === 'UNKNOWN_STEP_OUTPUT').map((f) => f.message)).toEqual([
      expect.stringContaining('nonExistentField'),
      expect.stringContaining('missing'),
    ])
    expect(issues.filter((f) => f.code === 'TYPE_MISMATCH').map((f) => f.message)).toEqual([
      expect.stringContaining('date'),
    ])
    expect(issues).toHaveLength(3)
  })

  it('retains numeric identifier constraints on non-text inputs', () => {
    const spec = stack({
      orchestrations: {
        read: { ...read, declaredInputs: [{ name: 'Supplier_AN8', type: 'Numeric' }] },
      },
      resources: { rows: { binding: 'read', params: { Supplier_AN8: { $today: {} } } } },
    })
    expect(lintStackStaticTypes(spec)).toMatchObject([
      { code: 'TYPE_MISMATCH', location: 'resources.rows' },
    ])
  })

  it('uses registry input and output types for service calls', () => {
    const spec = stack(
      {
        orchestrations: { post: { ...read, mode: 'mutation', name: 'ORCH_P0911_CREATE_JE_BATCH' } },
        derived: {
          bad: add({ $state: 'receipt.batchNumber' }),
          good: add({ $state: 'receipt.rowsUpdated' }),
          missing: { $state: 'receipt.unknown' },
        },
      },
      [
        {
          kind: 'actions',
          id: 'actions',
          buttons: [
            {
              id: 'save',
              label: 'Save',
              actions: [
                {
                  type: 'callOrchestration',
                  binding: 'post',
                  inputs: { Amount: '12.50', GlDate: { $today: {} } },
                  targetStateKey: 'receipt',
                },
              ],
            },
          ],
        },
      ],
    )
    const findings = lintStackStaticTypes(spec, strict)
    expect(findings.map((f) => f.code).sort()).toEqual([
      'TYPE_MISMATCH',
      'TYPE_MISMATCH',
      'UNKNOWN_FIELD_PATH',
    ])
    expect(findings.some((f) => f.message.includes('Amount'))).toBe(true)
  })
})
