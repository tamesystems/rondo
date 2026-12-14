import { describe, expect, it } from 'vite-plus/test'

import {
  formatTableColumnValue,
  resolveActionAvailability,
  resolveDecisionBarViewModel,
  resolveTableFilterStateKey,
  resolveTableRowIdentityKey,
  uiStateKey,
} from './block-viewmodels.ts'
import type { EvalContext } from './eval.ts'
import type { ApprovalPolicySpec, StackBlock, TableColumnSpec } from './spec.ts'

describe('Wave E: unified headless block view models across Web, Handheld & Native', () => {
  it('resolves per-row currencyKey, decimalShift, filterStateKey, and rowKey identity consistently', () => {
    const col: TableColumnSpec = {
      key: 'AEXP',
      label: 'Extended Amount',
      format: 'currency',
      decimalShift: 2,
      currencyKey: 'CRCD',
      currencyCode: 'USD',
    }
    expect(formatTableColumnValue({ AEXP: 125050, CRCD: 'EUR' }, col)).toContain('€')
    expect(formatTableColumnValue({ AEXP: 125050, CRCD: '' }, col)).toContain('$')

    const tableWithCustomFilter: Extract<StackBlock, { kind: 'table' }> = {
      kind: 'table',
      id: 'orders',
      title: 'Orders',
      rowsPath: 'orders',
      filterStateKey: 'selectedStatus',
      mobileCardTemplate: { titleKey: 'DOCO' },
      columns: [col],
    }
    expect(resolveTableFilterStateKey(tableWithCustomFilter)).toBe('selectedStatus')
    expect(resolveTableRowIdentityKey(tableWithCustomFilter, { DOCO: '240118' }, 0)).toBe(
      'orders:240118:0',
    )
    expect(resolveTableRowIdentityKey(tableWithCustomFilter, {}, 3)).toBe('orders:3')

    const tableDefaultFilter: Extract<StackBlock, { kind: 'table' }> = {
      kind: 'table',
      id: 'items',
      title: 'Items',
      rowsPath: 'items',
      columns: [col],
    }
    expect(resolveTableFilterStateKey(tableDefaultFilter)).toBe(uiStateKey.tableFilter('items'))
  })

  it('produces identical decisionBar escalation currency, SLA tone/rounding, and post-decision reason reset actions', () => {
    const policy: ApprovalPolicySpec = {
      label: 'PO Approval',
      amountExpr: { $state: 'amount' },
      approveBinding: 'approvePo',
      approveInputs: { Order: { $state: 'orderNo' } },
      rejectBinding: 'rejectPo',
      rejectInputs: { Order: { $state: 'orderNo' }, Reason: { $state: 'reasonText' } },
      reasonStateKey: 'reasonText',
      tiers: [{ id: 'vp', label: 'VP Finance', role: 'VP_FIN', maxAmount: 100_000, slaHours: 24 }],
    }
    const block: Extract<StackBlock, { kind: 'decisionBar' }> = {
      kind: 'decisionBar',
      id: 'po-decision',
      policyId: 'poApproval',
      submittedAtExpr: { $state: 'submittedAt' },
    }
    const nowMs = Date.UTC(2026, 5, 10, 12, 0, 0)
    const submittedAt = new Date(nowMs - 4.2 * 3_600_000).toISOString()

    // Unauthorized operator sees locale-formatted escalation note and SLA ok tone ('success') + ceil rounding
    const unauthCtx: EvalContext = {
      state: { amount: 25_000, orderNo: 'PO-1', submittedAt, reasonText: '' },
      user: { userId: 'BUYER', environment: 'JDV920', role: 'BUYER' },
      roles: ['BUYER'],
    }
    const unauthVm = resolveDecisionBarViewModel(block, policy, unauthCtx, { nowMs })
    expect(unauthVm.canApprove).toBe(false)
    expect(unauthVm.escalationNote).toContain('VP_FIN')
    expect(unauthVm.escalationNote).toContain('25,000')
    expect(unauthVm.slaBadge.visible).toBe(true)
    expect(unauthVm.slaBadge.tone).toBe('success')
    expect(unauthVm.slaBadge.label).toBe('20h SLA left')

    // Authorized operator: reject requires reason, and both approve/reject reset reasonKey onSuccess
    const authCtx: EvalContext = {
      state: { amount: 25_000, orderNo: 'PO-1', submittedAt, reasonText: 'Pricing mismatch' },
      user: { userId: 'VP1', environment: 'JDV920', role: 'VP_FIN' },
      roles: ['VP_FIN'],
    }
    const authVm = resolveDecisionBarViewModel(block, policy, authCtx, { nowMs })
    expect(authVm.canApprove).toBe(true)
    expect(authVm.canReject).toBe(true)
    const approveCall = authVm.approveActions[0]
    const rejectCall = authVm.rejectActions[0]
    expect(approveCall?.type === 'callOrchestration' && approveCall.onSuccess).toEqual([
      { type: 'setState', key: 'reasonText', value: '' },
    ])
    expect(rejectCall?.type === 'callOrchestration' && rejectCall.onSuccess).toEqual([
      { type: 'setState', key: 'reasonText', value: '' },
    ])
  })

  it('evaluates action button visibility and disabled availability consistently', () => {
    const ctx: EvalContext = {
      state: { status: 'HOLD' },
      user: { userId: 'OP1', environment: 'JDV920' },
    }
    const av = resolveActionAvailability(
      {
        id: 'btn-1',
        label: 'Release',
        visible: { op: 'eq', left: { $state: 'status' }, right: 'HOLD' },
        disabled: { op: 'eq', left: { $state: 'status' }, right: 'CLOSED' },
        actions: [],
      },
      ctx,
      false,
    )
    expect(av).toEqual({ visible: true, disabled: false })
  })
})
