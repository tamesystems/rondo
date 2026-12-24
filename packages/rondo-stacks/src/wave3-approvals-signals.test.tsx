// @vitest-environment happy-dom

import { createRoot } from 'remix/component'
import { describe, expect, it } from 'vite-plus/test'

import { OutcomeUnknownError, type EnterpriseOne } from '@tamesystems/rondo-host'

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
    root.render(<StackRenderer effectMode="live" spec={spec} enterpriseOne={e1Unauthorized} />)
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
    root.render(<StackRenderer effectMode="live" spec={spec} enterpriseOne={e1Mgr} />)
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
      effectMode: 'live',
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

  it('omits "$0" escalation copy for non-monetary policies, disables unauthorized textarea, and parses compact YYYYMMDD SLA dates', async () => {
    const nonMonetaryDecision = evaluateApprovalDecision(
      {
        label: 'QA Sign-Off',
        amountExpr: { $state: 'missingAmount' },
        approveBinding: 'approve',
        approveInputs: {},
        tiers: [{ id: 'qa', label: 'QA Specialist', role: 'QA_SPEC', slaHours: 24 }],
      },
      {
        state: {},
        user: { userId: 'CLERK', role: 'OPERATOR', environment: 'JPS920' },
        now: new Date('2026-12-12T12:00:00Z'),
      },
      { submittedAtExpr: '20261210' },
    )
    expect(nonMonetaryDecision.hasAmount).toBe(false)
    expect(nonMonetaryDecision.requiredTier).toBeUndefined()
    expect(nonMonetaryDecision.authorized).toBe(false)
    expect(nonMonetaryDecision.blockedReason).toBe(
      'Approval amount is missing or is not a non-negative number, so approval is blocked.',
    )
    expect(nonMonetaryDecision.slaStatus).toBe('none')

    const compactSla = evaluateApprovalDecision(
      {
        label: 'QA Sign-Off',
        amountExpr: { $state: 'amount' },
        approveBinding: 'approve',
        approveInputs: {},
        tiers: [{ id: 'qa', label: 'QA Specialist', role: 'QA_SPEC', slaHours: 24 }],
      },
      {
        state: { amount: 100 },
        user: { userId: 'CLERK', role: 'OPERATOR', environment: 'JPS920' },
        now: new Date('2026-12-12T12:00:00Z'),
      },
      { submittedAtExpr: '20261210' },
    )
    expect(compactSla.requiredTier?.id).toBe('qa')
    expect(compactSla.slaStatus).toBe('breached')
    expect(compactSla.hoursElapsed).toBe(60)

    const spec: StackSpec = {
      version: 1,
      meta: { id: 'sprint1-qa-ui', title: 'QA Disposition' },
      orchestrations: {
        approve: {
          name: 'ORCH_QA_APPROVE',
          label: 'Approve Lot',
          mode: 'mutation',
          inputFormat: 'inputs',
        },
      },
      approvals: {
        qaSignOff: {
          label: 'QA Sign-Off',
          amountExpr: { $state: 'missingAmount' },
          approveBinding: 'approve',
          approveInputs: {},
          tiers: [{ id: 'qa', label: 'QA Specialist', role: 'QA_SPEC' }],
        },
      },
      initialState: {
        lots: [{ lot: 'L-1', status: ' ' }],
        emptyRows: [],
        selectedLot: { lot: 'L-1', status: ' ' },
      },
      initialCard: 'main',
      cards: [
        {
          id: 'main',
          title: 'Main',
          blocks: [
            {
              kind: 'table',
              id: 'lots-table',
              title: 'Lots',
              rowsPath: 'lots',
              selectStateKey: 'selectedLot',
              columns: [{ key: 'lot', label: 'Lot' }],
            },
            {
              kind: 'table',
              id: 'empty-table',
              title: 'Empty Watchlist',
              rowsPath: 'emptyRows',
              emptyMessage: 'No quarantined lots.',
              columns: [{ key: 'lot', label: 'Lot' }],
            },
            {
              kind: 'facts',
              id: 'lot-facts',
              title: 'Selected Lot',
              items: [{ label: 'Lot Status', value: { $state: 'selectedLot.status' } }],
            },
            { kind: 'decisionBar', id: 'qa-bar', policyId: 'qaSignOff' },
          ],
        },
      ],
    }

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    root.render(
      <StackRenderer
        effectMode="live"
        spec={spec}
        enterpriseOne={{
          user: { userId: 'CLERK', role: 'OPERATOR', environment: 'JPS920' },
          client: {
            async invoke() {
              return { jde__status: 'SUCCESS' }
            },
          },
        }}
      />,
    )
    await flushUi()

    // A blocked missing amount explains why and must never show "$0"
    expect(host.textContent).toContain(
      'Approval amount is missing or is not a non-negative number, so approval is blocked.',
    )
    expect(host.textContent).not.toContain('$0')

    // Unauthorized justification textarea is disabled
    const textarea = host.querySelector<HTMLTextAreaElement>('textarea')
    expect(textarea?.disabled).toBe(true)

    // Whitespace-only JDE value ' ' renders em-dash fallback in facts
    const ddText = host.querySelector('dd')?.textContent?.trim()
    expect(ddText).toBe('—')

    // Select-only table omits redundant "Action" column
    const headers = [...host.querySelectorAll('th')].map((th) => th.textContent?.trim())
    expect(headers).not.toContain('Action')

    // Empty table is framed in a section with its heading
    const emptySection = host.querySelector('section[aria-label="Empty Watchlist"]')
    expect(emptySection?.querySelector('h3')?.textContent).toBe('Empty Watchlist')
    expect(emptySection?.textContent).toContain('No quarantined lots.')

    root.dispose()
    host.remove()
  })

  it('guards web reconcile continuation until Check JDE runs or operator checks explicit attestation', async () => {
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'sprint1-reconcile-guard', title: 'Reconcile Guard' },
      orchestrations: {
        writeOrder: {
          name: 'ORCH_WRITE',
          label: 'Release Order',
          mode: 'mutation',
          inputFormat: 'inputs',
          reconcileBinding: { bindingKey: 'checkOrder', inputs: {} },
        },
        checkOrder: {
          name: 'ORCH_CHECK',
          label: 'Check Order',
          mode: 'query',
          inputFormat: 'inputs',
        },
      },
      initialState: {},
      initialCard: 'home',
      cards: [
        {
          id: 'home',
          title: 'Home',
          blocks: [
            {
              kind: 'actions',
              id: 'acts',
              buttons: [
                {
                  id: 'go',
                  label: 'Release',
                  actions: [{ type: 'callOrchestration', binding: 'writeOrder', inputs: {} }],
                },
              ],
            },
          ],
        },
      ],
    }

    const storageMap = new Map<string, string>()
    const memStorage = {
      getItem: (k: string) => storageMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storageMap.set(k, v)
      },
      removeItem: (k: string) => {
        storageMap.delete(k)
      },
      clear: () => storageMap.clear(),
      key: (i: number) => [...storageMap.keys()][i] ?? null,
      get length() {
        return storageMap.size
      },
    }
    const env: StackRuntimeEnv = {
      effectMode: 'live',
      ownerId: 'reconcile-ui-test',
      now: () => 1_700_000_000_000,
      locks: () => undefined,
      storage: () => memStorage,
      mutationDurability: 'accept-best-effort',
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (h) => clearTimeout(h),
    }

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    root.render(
      <StackRenderer
        effectMode="live"
        spec={spec}
        runtimeEnv={env}
        enterpriseOne={{
          user: { userId: 'OP', environment: 'JDV920' },
          client: {
            async invoke(name) {
              if (name === 'ORCH_WRITE') {
                throw new OutcomeUnknownError('504 Gateway Timeout')
              }
              return { status: 'Not Posted' }
            },
          },
        }}
      />,
    )
    await flushUi()

    const releaseBtn = [...host.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === 'Release',
    )
    releaseBtn?.click()
    await flushUi(30)

    const banner = host.querySelector(
      'section[aria-label="Reconcile unconfirmed update"] [role="status"]',
    )
    expect.soft(host.textContent?.match(/504 Gateway Timeout/g)).toHaveLength(1)
    expect.soft(banner?.querySelector('input[type="checkbox"]')).not.toBeNull()
    expect
      .soft([...banner!.querySelectorAll('button')].map((button) => button.textContent?.trim()))
      .toEqual([
        'Check JD Edwards',
        'Confirmed in JD Edwards — continue',
        'Not posted in JD Edwards — allow retry',
        'Copy details for support',
      ])

    // Explicit verdict buttons must start DISABLED until checkbox checked or conclusive Check JDE completes
    const findConfirmedBtn = () =>
      [...host.querySelectorAll('button')].find(
        (b) => b.textContent?.trim() === 'Confirmed in JD Edwards — continue',
      )
    const findAbsentBtn = () =>
      [...host.querySelectorAll('button')].find(
        (b) => b.textContent?.trim() === 'Not posted in JD Edwards — allow retry',
      )
    expect(findConfirmedBtn()?.disabled).toBe(true)
    expect(findAbsentBtn()?.disabled).toBe(true)

    // Checking explicit attestation unlocks explicit verdict buttons (no continue-without-verdict)
    const checkbox = host.querySelector<HTMLInputElement>(
      'section[aria-label="Reconcile unconfirmed update"] input[type="checkbox"]',
    )
    expect(checkbox).not.toBeNull()
    checkbox!.checked = true
    checkbox!.dispatchEvent(new Event('change', { bubbles: true }))
    await flushUi()
    expect(findConfirmedBtn()?.disabled).toBe(false)
    expect(findAbsentBtn()?.disabled).toBe(false)

    // A new attempt produces a distinct warning while the same checkpoint is active.
    releaseBtn?.click()
    await flushUi()
    expect(host.textContent).toContain(
      'Review unconfirmed Release Order before running Release Order',
    )
    expect(host.textContent?.match(/Copy details for support/g)).toHaveLength(1)

    root.dispose()
    host.remove()
  })
})
