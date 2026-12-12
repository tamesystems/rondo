import { describe, expect, it } from 'vite-plus/test'

import {
  clampQuantityValue,
  evaluateWatchlistStatus,
  resolveHandheldCardFields,
  resolveQuantityUnit,
  resolveSelectOptions,
  selectAttachmentsViewModel,
  uiStateKey,
  type EvalContext,
  type FormFieldSpec,
  type StackBlock,
} from './core.ts'

const baseCtx = (state: Record<string, unknown>): EvalContext => ({
  state,
  user: { userId: 'OP01' },
})

describe('Headless Block ViewModels (@tamesystems/rondo-stacks/core)', () => {
  it('resolves UDC -> dynamic rows -> static options in strict priority order', () => {
    const field: FormFieldSpec = {
      id: 'f-reason',
      kind: 'select',
      label: 'Reason',
      stateKey: 'reason',
      udc: { sy: '41', rt: 'RC' },
      optionsSource: { rowsPath: 'rows', valueKey: 'code', labelKey: 'desc' },
      options: [{ value: 'STATIC', label: 'Static' }],
    }
    expect(
      resolveSelectOptions(
        field,
        baseCtx({ [uiStateKey.udc('41', 'RC')]: [{ value: 'DMG', label: 'DMG — Damage' }] }),
      ),
    ).toEqual([{ value: 'DMG', label: 'DMG — Damage' }])

    expect(
      resolveSelectOptions(field, baseCtx({ rows: [{ code: 'DYN', desc: 'Dynamic' }] })),
    ).toEqual([{ value: 'DYN', label: 'Dynamic' }])

    expect(resolveSelectOptions(field, baseCtx({}))).toEqual([{ value: 'STATIC', label: 'Static' }])
  })

  it('clamps quantity values safely, preserves zero, and resolves dynamic units', () => {
    expect(clampQuantityValue(0, -1, 0, 10)).toBe(0)
    expect(clampQuantityValue(0.1, 0.2, 0, 10)).toBe(0.3)
    expect(clampQuantityValue(9.5, 2, 0, 10)).toBe(10)

    const field: FormFieldSpec = {
      id: 'q1',
      kind: 'quantity',
      label: 'Qty',
      stateKey: 'qty',
      unit: 'EA',
      unitKey: 'uom',
    }
    expect(resolveQuantityUnit(field, baseCtx({ uom: 'LB' }))).toBe('LB')
    expect(resolveQuantityUnit(field, baseCtx({}))).toBe('EA')
  })

  it('evaluates watchlist thresholds, handheld card fields, and sanitized attachment links', () => {
    expect(
      evaluateWatchlistStatus(
        {
          id: 'm1',
          label: 'Held',
          rowsPath: 'rows',
          aggregate: 'count',
          warningThreshold: 5,
          criticalThreshold: 10,
        },
        12,
      ),
    ).toBe('critical')

    const tableBlock: Extract<StackBlock, { kind: 'table' }> = {
      kind: 'table',
      id: 't1',
      title: 'Stock',
      rowsPath: 'rows',
      columns: [
        { key: 'LOCN', label: 'Location' },
        { key: 'STATUS', label: 'Status', toneMap: { OK: 'success' } },
        { key: 'QTY', label: 'Qty', format: 'number' },
        { key: 'LOTN', label: 'Lot' },
      ],
    }
    const cardFields = resolveHandheldCardFields(tableBlock, tableBlock.columns)
    expect(cardFields.titleCol?.key).toBe('LOCN')
    expect(cardFields.badgeCol?.key).toBe('STATUS')
    expect(cardFields.metricCol?.key).toBe('QTY')
    expect(cardFields.subtitleCol?.key).toBe('LOTN')

    const att = selectAttachmentsViewModel(
      { kind: 'attachments', id: 'a1', title: 'Notes', binding: 'b', inputs: {} },
      {
        text: '  Check pallet seal  ',
        attachments: [
          { name: 'Spec PDF', url: 'https://docs.example.com/spec.pdf' },
          { name: 'Bad JS', url: 'javascript:alert(1)' },
        ],
      },
    )
    expect(att.noteText).toBe('Check pallet seal')
    expect(att.items).toEqual([
      { name: 'Spec PDF', url: 'https://docs.example.com/spec.pdf' },
      { name: 'Bad JS', url: undefined },
    ])
  })
})
