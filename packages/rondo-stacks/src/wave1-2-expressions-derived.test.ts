import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import { describe, expect, it } from 'vite-plus/test'

import {
  collectTableValidationErrors,
  evaluateExpr,
  evaluatePredicate,
  evaluateText,
  lintStackSpec,
  StackSession,
  validateEditableCell,
  type EvalContext,
  type StackSpec,
  type TableColumnSpec,
} from './core.ts'
import { createMemoryStackRuntimeEnv } from './testing.ts'

describe('Wave 1.2 — typed collection expressions, pure derived values, and dynamic bounds', () => {
  const baseCtx: EvalContext = {
    user: { userId: 'OP1', environment: 'JDV920' },
    state: {
      lines: [
        { lineNo: '1', item: '00500', openQty: 10, stagedQty: 0.1, status: 'OPEN' },
        { lineNo: '2', item: '00501', openQty: 5, stagedQty: 0.2, status: 'OPEN' },
        { lineNo: '3', item: '00502', openQty: 0, stagedQty: 4, status: 'DONE' },
      ],
      blankQty: '',
      zeroQty: '0',
    },
    derivedDefs: {
      totalStaged: { $sum: { from: 'lines', field: 'stagedQty' } },
      openStaged: {
        $sum: {
          from: 'lines',
          field: 'stagedQty',
          where: { op: 'eq', left: { $item: 'status' }, right: 'OPEN' },
        },
      },
      remainingTotal: {
        $math: {
          op: 'sub',
          left: { $sum: { from: 'lines', field: 'openQty' } },
          right: { $derived: 'openStaged' },
        },
      },
    },
  }

  it('evaluates $sum, filtered $count, $find, decimal-safe $math, $derived, and some/every predicates', () => {
    expect(evaluateExpr({ $derived: 'openStaged' }, baseCtx)).toBe(0.3)
    expect(evaluateExpr({ $derived: 'totalStaged' }, baseCtx)).toBe(4.3)
    expect(evaluateExpr({ $derived: 'remainingTotal' }, baseCtx)).toBe(14.7)
    expect(evaluateText({ $template: 'Open staged: {{derived.openStaged}}' }, baseCtx)).toBe(
      'Open staged: 0.3',
    )

    expect(
      evaluateExpr(
        {
          $count: {
            from: 'lines',
            where: { op: 'eq', left: { $item: 'status' }, right: 'OPEN' },
          },
        },
        baseCtx,
      ),
    ).toBe(2)

    expect(
      evaluateExpr(
        {
          $find: {
            from: 'lines',
            where: { op: 'eq', left: { $item: 'item' }, right: '00501' },
            field: 'openQty',
          },
        },
        baseCtx,
      ),
    ).toBe(5)

    // $math distinguishes blank from 0 and protects against divide-by-zero
    expect(
      evaluateExpr({ $math: { op: 'add', left: { $state: 'blankQty' }, right: 5 } }, baseCtx),
    ).toBeNull()
    expect(
      evaluateExpr({ $math: { op: 'add', left: { $state: 'zeroQty' }, right: 5 } }, baseCtx),
    ).toBe(5)
    expect(evaluateExpr({ $math: { op: 'div', left: 10, right: 0 } }, baseCtx)).toBeNull()

    // some / every quantifiers
    expect(
      evaluatePredicate(
        {
          op: 'some',
          from: 'lines',
          where: { op: 'eq', left: { $item: 'status' }, right: 'DONE' },
        },
        baseCtx,
      ),
    ).toBe(true)
    expect(
      evaluatePredicate(
        {
          op: 'every',
          from: 'lines',
          where: { op: 'gt', left: { $item: 'stagedQty' }, right: 0 },
        },
        baseCtx,
      ),
    ).toBe(true)
  })

  it('lints cyclic and unknown derived references', () => {
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'derived-lint', title: 'Derived Lint' },
      orchestrations: {},
      derived: {
        a: { $derived: 'b' },
        b: { $derived: 'a' },
      },
      initialState: {},
      initialCard: 'c1',
      cards: [
        {
          id: 'c1',
          title: 'Main',
          blocks: [
            {
              kind: 'banner',
              id: 'ban1',
              tone: 'info',
              message: { $derived: 'doesNotExist' },
            },
          ],
        },
      ],
    }
    const findings = lintStackSpec(spec)
    expect(findings.some((f) => f.code === 'DERIVED_CYCLE')).toBe(true)
    expect(findings.some((f) => f.code === 'UNKNOWN_DERIVED_KEY')).toBe(true)
  })

  it('enforces $item-bound dynamic minExpr/maxExpr/requiredWhen on rows and warn-severity form confirmations', async () => {
    const qtyCol: TableColumnSpec = {
      key: 'receiveQty',
      label: 'Receive Qty',
      editable: true,
      editType: 'number',
      min: 0,
      maxExpr: { $item: 'openQty' },
      requiredWhen: { op: 'eq', left: { $item: 'mandatory' }, right: true },
    }
    const rowOver = { openQty: 5, receiveQty: '8', mandatory: true }
    expect(validateEditableCell(qtyCol, '8', { ...baseCtx, item: rowOver })).toBe(
      'Receive Qty must be at most 5.',
    )
    expect(validateEditableCell(qtyCol, '', { ...baseCtx, item: rowOver })).toBe(
      'Receive Qty is required.',
    )
    expect(collectTableValidationErrors([qtyCol], [rowOver], baseCtx)).toHaveLength(1)

    // Warn-severity form validation prompts confirmation instead of hard-blocking
    let calls = 0
    const { client } = createFakeOrchestrationClient(() => {
      calls += 1
      return { jde__status: 'SUCCESS' }
    })
    const e1: EnterpriseOne = { user: { userId: 'OP1', environment: 'JDV920' }, client }
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'warn-confirm', title: 'Warn Confirm' },
      orchestrations: {
        postCount: {
          name: 'ORCH_COUNT',
          label: 'Post Count',
          mode: 'mutation',
          inputFormat: 'inputs',
        },
      },
      initialState: { countedQty: '15', expectedQty: '10' },
      initialCard: 'c1',
      cards: [
        {
          id: 'c1',
          title: 'Count',
          blocks: [
            {
              kind: 'form',
              id: 'f1',
              fields: [
                {
                  id: 'q1',
                  kind: 'number',
                  label: 'Counted',
                  stateKey: 'countedQty',
                  required: true,
                },
              ],
              validations: [
                {
                  id: 'v-var',
                  severity: 'warn',
                  when: {
                    op: 'gt',
                    left: { $state: 'countedQty' },
                    right: { $state: 'expectedQty' },
                  },
                  message: 'Count exceeds expected quantity by more than 0.',
                },
              ],
              actions: [
                {
                  id: 'submit',
                  label: 'Post',
                  actions: [{ type: 'callOrchestration', binding: 'postCount', inputs: {} }],
                },
              ],
            },
          ],
        },
      ],
    }
    const session = new StackSession(
      () => {},
      createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' }),
    )
    session.sync(spec, e1)
    const form = spec.cards[0]!.blocks[0]!
    if (form.kind !== 'form') {
      throw new Error('expected form')
    }
    session.runFormActions(form.fields, form.actions[0]!.actions, form.validations)
    expect(calls).toBe(0)
    expect(session.snapshot.pendingConfirm?.title).toContain('Warning')
    expect(session.snapshot.pendingConfirm?.message).toContain('Count exceeds expected quantity')

    // Confirming proceeds with the action
    session.snapshot.pendingConfirm!.onConfirm()
    await new Promise((r) => setTimeout(r, 15))
    expect(calls).toBe(1)
  })
})
