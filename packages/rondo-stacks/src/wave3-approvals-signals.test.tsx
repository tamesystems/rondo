// @vitest-environment happy-dom

import { createRoot } from 'remix/component'
import { describe, expect, it } from 'vite-plus/test'

import type { EnterpriseOne } from '@tamesystems/rondo-host'

import {
  computeSpcWindowStats,
  createMemorySignalBridge,
  evaluateApprovalDecision,
  exportJdeApprovalWorkflowBlueprint,
  lintStackSpec,
  parseStackSpec,
  StackRenderer,
  StackSession,
  type ApprovalPolicySpec,
  type StackRuntimeEnv,
  type StackSpec,
} from './index.ts'

// happy-dom can't parse `@layer` rules Remix inserts for `css()`; styles aren't under test here.
// oxlint-disable-next-line typescript/unbound-method -- re-bound below with .call(this)
const insertRule = CSSStyleSheet.prototype.insertRule
CSSStyleSheet.prototype.insertRule = function (this: CSSStyleSheet, rule: string, index?: number) {
  try {
    return insertRule.call(this, rule, index)
  } catch {
    return 0
  }
}

async function flushUi(ms = 30): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

const SAMPLE_POLICY: ApprovalPolicySpec = {
  label: 'AP Voucher Exception Approval',
  amountExpr: { $state: 'amount' },
  reasonStateKey: 'reason',
  requireReasonOnReject: true,
  approveBinding: 'decideVoucher',
  rejectBinding: 'decideVoucher',
  approveInputs: { Decision: 'APPROVE', Note: { $state: 'reason' } },
  rejectInputs: { Decision: 'REJECT', Note: { $state: 'reason' } },
  tiers: [
    {
      id: 't1',
      label: 'AP Analyst',
      role: 'AP_ANALYST',
      maxAmount: 5000,
      slaHours: 24,
      escalateToRole: 'AP_MANAGER',
    },
    {
      id: 't2',
      label: 'AP Manager',
      role: 'AP_MANAGER',
      maxAmount: 25000,
      slaHours: 24,
      escalateToRole: 'VP_FINANCE',
    },
    { id: 't3', label: 'VP Finance', role: 'VP_FINANCE', slaHours: 48 },
  ],
}

describe('Phase 20 Wave 3 — ApprovalPolicy, DecisionBar, JDE Workflow export, and Signal SPC', () => {
  it('resolves approval tiers, role authority, SLA countdowns, and exports a JDE Workflow blueprint', () => {
    const nowMs = Date.parse('2026-12-12T18:00:00Z')

    const low = evaluateApprovalDecision(
      SAMPLE_POLICY,
      { state: { amount: 3200 }, user: { userId: 'CLERK', role: 'AP_ANALYST' } },
      { submittedAtExpr: '2026-12-12T12:00:00Z', nowMs },
    )
    expect(low.requiredTier?.id).toBe('t1')
    expect(low.authorized).toBe(true)
    expect(low.slaStatus).toBe('ok')
    expect(low.hoursRemaining).toBe(18)

    const midUnauthorized = evaluateApprovalDecision(
      SAMPLE_POLICY,
      { state: { amount: 14500 }, user: { userId: 'CLERK', role: 'AP_ANALYST' } },
      { submittedAtExpr: '2026-12-11T16:00:00Z', nowMs },
    )
    expect(midUnauthorized.requiredTier?.id).toBe('t2')
    expect(midUnauthorized.authorized).toBe(false)
    expect(midUnauthorized.slaStatus).toBe('breached')
    expect(midUnauthorized.nextEscalationRole).toBe('VP_FINANCE')

    const exec = evaluateApprovalDecision(SAMPLE_POLICY, {
      state: { amount: 42000 },
      user: { userId: 'CFO', role: 'VP_FINANCE' },
    })
    expect(exec.requiredTier?.id).toBe('t3')
    expect(exec.authorized).toBe(true)

    const spec: StackSpec = {
      version: 1,
      meta: { id: 'ap-policy-demo', title: 'AP Policy' },
      orchestrations: {
        decideVoucher: {
          name: 'ORCH_AP_DECISION',
          label: 'Decide Voucher',
          mode: 'mutation',
          inputFormat: 'inputs',
          confirmMessage: 'Proceed?',
        },
      },
      approvals: { voucherApproval: SAMPLE_POLICY },
      initialState: { amount: 14500, reason: '' },
      initialCard: 'review',
      cards: [
        {
          id: 'review',
          title: 'Review',
          blocks: [{ kind: 'decisionBar', id: 'db1', policyId: 'voucherApproval' }],
        },
      ],
    }

    expect(parseStackSpec(spec).ok).toBe(true)
    expect(lintStackSpec(spec)).toEqual([])
    const bp = exportJdeApprovalWorkflowBlueprint(spec, 'voucherApproval')
    expect(bp?.jdeWorkflowName).toBe('WF_VOUCHERAPPRO')
    expect(bp?.approveOrchestration).toBe('ORCH_AP_DECISION')
    expect(bp?.tiers).toHaveLength(3)
    expect(bp?.tiers[1]?.escalateToRole).toBe('VP_FINANCE')
  })

  it('renders DecisionBar in DOM with role gating and mandatory rejection justification', async () => {
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'decision-bar-ui', title: 'Decision Bar UI' },
      orchestrations: {
        decideVoucher: {
          name: 'ORCH_AP_DECISION',
          label: 'Decide Voucher',
          mode: 'mutation',
          inputFormat: 'inputs',
          confirmMessage: 'Submit?',
        },
      },
      approvals: { voucherApproval: SAMPLE_POLICY },
      initialState: { amount: 14500, reason: '' },
      initialCard: 'review',
      cards: [
        {
          id: 'review',
          title: 'Review',
          blocks: [
            {
              kind: 'decisionBar',
              id: 'db-ui',
              policyId: 'voucherApproval',
              submittedAtExpr: '2026-12-10T00:00:00Z',
            },
          ],
        },
      ],
    }

    const e1Unauthorized: EnterpriseOne = {
      user: { userId: 'CLERK', role: 'AP_ANALYST', environment: 'JDV920' },
      client: {
        async invoke() {
          return { jde__status: 'SUCCESS' }
        },
      },
    }
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    root.render(<StackRenderer spec={spec} enterpriseOne={e1Unauthorized} />)
    await flushUi()

    expect(host.textContent).toContain('Tier: AP Manager (AP_MANAGER)')
    expect(host.textContent).toContain('Escalation Required')
    expect(host.textContent).toContain('SLA Breached')
    const approveBtn = Array.from(host.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Approve',
    )
    expect(approveBtn?.disabled).toBe(true)

    // Re-render as authorized AP_MANAGER — Approve enabled, Reject disabled until reason entered
    const e1Mgr: EnterpriseOne = {
      user: { userId: 'MGR', role: 'AP_MANAGER', environment: 'JDV920' },
      client: {
        async invoke() {
          return { jde__status: 'SUCCESS' }
        },
      },
    }
    root.render(<StackRenderer spec={spec} enterpriseOne={e1Mgr} />)
    await flushUi()

    const mgrApprove = Array.from(host.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Approve',
    )
    const mgrReject = Array.from(host.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Reject',
    )
    expect(mgrApprove?.disabled).toBe(false)
    expect(mgrReject?.disabled).toBe(true)

    root.dispose()
    host.remove()
  })

  it('computes rolling-window SPC stats ignoring bad-quality readings and streams good samples into StackSession', () => {
    const bridge = createMemorySignalBridge(10)
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'spc-stream-demo', title: 'Checkweigher SPC' },
      orchestrations: {},
      signals: {
        lineWeight: {
          label: 'Inline Checkweigher',
          source: 'gatewayStream',
          targetStateKey: 'latestWeight',
          requireGoodQuality: true,
        },
      },
      initialState: { latestWeight: 0 },
      initialCard: 'home',
      cards: [{ id: 'home', title: 'Home', blocks: [] }],
    }

    const env: StackRuntimeEnv = {
      ownerId: 'spc-test',
      now: () => 1_700_000_000_000,
      locks: () => undefined,
      storage: () => undefined,
      signalBridge: bridge,
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (h) => clearTimeout(h),
    }

    const session = new StackSession(() => {}, env)
    session.sync(spec, {
      user: { userId: 'OP', environment: 'JDV920' },
      client: {
        async invoke() {
          return {}
        },
      },
    })

    bridge.push('lineWeight', { value: 10.0, quality: 'good', timestamp: 1, unit: 'LB' })
    bridge.push('lineWeight', { value: 10.1, quality: 'good', timestamp: 2, unit: 'LB' })
    bridge.push('lineWeight', { value: 9.9, quality: 'good', timestamp: 3, unit: 'LB' })
    // Bad sensor reading must NEVER overwrite latestWeight or poison SPC mean
    bridge.push('lineWeight', { value: 0, quality: 'bad', timestamp: 4, unit: 'LB' })
    expect(session.snapshot.state['latestWeight']).toBe(9.9)

    // Two consecutive overpack cartons exceed upperLimit 10.5
    bridge.push('lineWeight', { value: 10.8, quality: 'good', timestamp: 5, unit: 'LB' })
    bridge.push('lineWeight', { value: 10.9, quality: 'good', timestamp: 6, unit: 'LB' })
    expect(session.snapshot.state['latestWeight']).toBe(10.9)

    const stats = computeSpcWindowStats(bridge.getHistory('lineWeight'), {
      lowerLimit: 9.5,
      upperLimit: 10.5,
      alarmConsecutive: 2,
    })
    expect(stats.totalSamples).toBe(6)
    expect(stats.goodSamples).toBe(5)
    expect(stats.badSamples).toBe(1)
    expect(stats.outOfControlCount).toBe(2)
    expect(stats.status).toBe('out-of-control')
    // Mean excludes the bad 0 reading: (10.0 + 10.1 + 9.9 + 10.8 + 10.9) / 5 = 10.34
    expect(stats.mean).toBeCloseTo(10.34, 4)

    session.dispose()
    bridge.dispose?.()
  })
})
