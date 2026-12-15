import { describe, expect, it } from 'vite-plus/test'

import {
  evaluateApprovalDecision,
  parseStackSpec,
  resolveApprovalTier,
  resolveDecisionBarViewModel,
  type ApprovalPolicySpec,
  type StackSpec,
} from './core.ts'
import { lintStackSpec } from './lint.ts'
import type { StackAction } from './spec.ts'

const ANYONE_POLICY: ApprovalPolicySpec = {
  label: 'Release approval',
  amountExpr: { $state: 'amount' },
  approveBinding: 'release',
  approveInputs: {},
  tiers: [{ id: 'top', label: 'Top', role: 'APPROVER' }],
}

const ADMIN_CTX = {
  state: { amount: 100 },
  user: { userId: 'U1', role: 'APPROVER', environment: 'JDV920' },
}

describe('R13.B2 fail-closed approvals', () => {
  it('refuses an empty or missing tier role with a plain-language reason', () => {
    for (const tier of [
      { id: 't1', label: 'Tier', role: '', maxAmount: 1000 },
      { id: 't2', label: 'Tier', role: '   ', maxAmount: 1000 },
      { id: 't3', label: 'Tier', maxAmount: 1000 },
    ]) {
      const decision = evaluateApprovalDecision(
        { ...ANYONE_POLICY, tiers: [tier] },
        { ...ADMIN_CTX, state: { amount: 100 } },
      )
      expect(decision.authorized, `tier ${tier.id}`).toBe(false)
      expect(decision.blockedReason, `tier ${tier.id}`).toBe(
        'Approval tier has no role configured, so approval is blocked. Set a JDE role or mark the tier as anyone.',
      )
    }
  })

  it('authorizes anyone only when the tier has an explicit anyone marker', () => {
    const decision = evaluateApprovalDecision(
      {
        ...ANYONE_POLICY,
        tiers: [{ id: 'any', label: 'Any', anyone: true, maxAmount: 1000 }],
      },
      { state: { amount: 100 }, user: { userId: 'U1', environment: 'JDV920' } },
    )
    expect(decision.authorized).toBe(true)
    expect(decision.blockedReason).toBeUndefined()
  })

  it('blocks non-numeric, missing, NaN, infinite or negative amounts with a reason', () => {
    const values: readonly unknown[] = [
      'abc',
      undefined,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      -1,
      '-5',
    ]
    for (const value of values) {
      const decision = evaluateApprovalDecision(
        { ...ANYONE_POLICY, amountExpr: value as never },
        ADMIN_CTX,
      )
      expect(decision.authorized, `value ${String(value)}`).toBe(false)
      expect(decision.hasAmount, `value ${String(value)}`).toBe(false)
      expect(decision.requiredTier, `value ${String(value)}`).toBeUndefined()
      expect(decision.blockedReason, `value ${String(value)}`).toBe(
        'Approval amount is missing or is not a non-negative number, so approval is blocked.',
      )
    }
    expect(resolveApprovalTier(ANYONE_POLICY.tiers, Number.NaN)).toBeUndefined()
    expect(resolveApprovalTier(ANYONE_POLICY.tiers, Number.POSITIVE_INFINITY)).toBeUndefined()
    expect(resolveApprovalTier(ANYONE_POLICY.tiers, -1)).toBeUndefined()
    expect(resolveApprovalTier(ANYONE_POLICY.tiers, 0)?.id).toBe('top')
  })

  it('exposes the blocked or missing-role reason through the decision viewmodel', () => {
    const blocked = resolveDecisionBarViewModel(
      { kind: 'decisionBar', id: 'bar', policyId: 'policy' },
      ANYONE_POLICY,
      { state: { amount: 'not-a-number' }, user: { userId: 'U1', environment: 'JDV920' } },
    )
    expect(blocked.canApprove).toBe(false)
    expect(blocked.escalationNote).toBe(
      'Approval amount is missing or is not a non-negative number, so approval is blocked.',
    )
    const missingRole = resolveDecisionBarViewModel(
      { kind: 'decisionBar', id: 'bar', policyId: 'policy' },
      { ...ANYONE_POLICY, tiers: [{ id: 't1', label: 'Tier', maxAmount: 1000 }] },
      ADMIN_CTX,
    )
    expect(missingRole.canApprove).toBe(false)
    expect(missingRole.tierLabel).toBe('Tier')
    expect(missingRole.escalationNote).toBe(
      'Approval tier has no role configured, so approval is blocked. Set a JDE role or mark the tier as anyone.',
    )
    const anyone = resolveDecisionBarViewModel(
      { kind: 'decisionBar', id: 'bar', policyId: 'policy' },
      { ...ANYONE_POLICY, tiers: [{ id: 'any', label: 'Any', anyone: true }] },
      { state: { amount: 100 }, user: { userId: 'U1', environment: 'JDV920' } },
    )
    expect(anyone.canApprove).toBe(true)
    expect(anyone.tierLabel).toBe('Any (anyone)')
  })

  it('rejects unknown keys inside approval policies and tiers with paths', () => {
    const base = approvalSpec({})
    const withPolicyUnknown = structuredClone(base) as unknown as Record<string, unknown>
    const approvals = withPolicyUnknown['approvals'] as Record<string, Record<string, unknown>>
    approvals['policy']!['extraPolicy'] = true
    const policyParsed = parseStackSpec(withPolicyUnknown)
    expect(policyParsed.ok).toBe(false)
    if (!policyParsed.ok) {
      expect(policyParsed.errors.join(' ')).toContain('approvals.policy.extraPolicy')
    }
    const withTierUnknown = structuredClone(base) as unknown as Record<string, unknown>
    const tierApprovals = withTierUnknown['approvals'] as Record<string, Record<string, unknown>>
    const tiers = tierApprovals['policy']!['tiers'] as Array<Record<string, unknown>>
    tiers[0]!['extraTier'] = true
    const tierParsed = parseStackSpec(withTierUnknown)
    expect(tierParsed.ok).toBe(false)
    if (!tierParsed.ok) {
      expect(tierParsed.errors.join(' ')).toContain('approvals.policy.tiers[0].extraTier')
    }
    const anyoneUnknown = structuredClone(base) as unknown as Record<string, unknown>
    const anyoneApprovals = anyoneUnknown['approvals'] as Record<string, Record<string, unknown>>
    const anyoneTiers = anyoneApprovals['policy']!['tiers'] as Array<Record<string, unknown>>
    anyoneTiers[0] = { id: 'any', label: 'Any', anyone: true, unexpected: 1 }
    const anyoneParsed = parseStackSpec(anyoneUnknown)
    expect(anyoneParsed.ok).toBe(false)
    if (!anyoneParsed.ok) {
      expect(anyoneParsed.errors.join(' ')).toContain('approvals.policy.tiers[0].unexpected')
    }
    expect(parseStackSpec(base).ok).toBe(true)
  })

  it('lint fixture: rejects a missing tier role unless anyone is explicit', () => {
    const negative = approvalSpec({
      tiers: [{ id: 't1', label: 'Tier', maxAmount: 1000 }],
    })
    expect(
      lintStackSpec(negative).some(
        (finding) => finding.severity === 'error' && finding.code === 'APPROVAL_TIER_MISSING_ROLE',
      ),
    ).toBe(true)
    const negativeBlank = approvalSpec({
      tiers: [{ id: 't1', label: 'Tier', role: '  ' }],
    })
    expect(
      lintStackSpec(negativeBlank).some(
        (finding) => finding.severity === 'error' && finding.code === 'APPROVAL_TIER_MISSING_ROLE',
      ),
    ).toBe(true)
    const positiveRole = approvalSpec({
      tiers: [
        { id: 't1', label: 'Tier', role: 'APPROVER', maxAmount: 1000 },
        { id: 't2', label: 'Top', role: 'DIRECTOR' },
      ],
    })
    expect(lintStackSpec(positiveRole)).toEqual([])
    const positiveAnyone = approvalSpec({
      tiers: [
        { id: 't1', label: 'Tier', anyone: true, maxAmount: 1000 },
        { id: 't2', label: 'Top', anyone: true },
      ],
    })
    expect(lintStackSpec(positiveAnyone)).toEqual([])
  })

  it('lint fixture: rejects gaps and overlaps in the amount tier ladder', () => {
    const positive = approvalSpec({
      tiers: [
        { id: 't1', label: 'One', role: 'A', maxAmount: 1000 },
        { id: 't2', label: 'Two', role: 'B', maxAmount: 5000 },
        { id: 't3', label: 'Top', role: 'C' },
      ],
    })
    expect(lintStackSpec(positive)).toEqual([])
    const gapFixture = approvalSpec({
      tiers: [
        { id: 't1', label: 'One', role: 'A', maxAmount: 1000 },
        { id: 't2', label: 'Two', role: 'B', maxAmount: 5000 },
      ],
    })
    expect(
      lintStackSpec(gapFixture).some((finding) => finding.code === 'APPROVAL_TIERS_NOT_CONTIGUOUS'),
    ).toBe(true)
    const invalidMaxFixture = approvalSpec({
      tiers: [
        { id: 't1', label: 'One', role: 'A', maxAmount: -1 },
        { id: 't2', label: 'Top', role: 'B' },
      ],
    })
    expect(
      lintStackSpec(invalidMaxFixture).some(
        (finding) => finding.code === 'APPROVAL_TIERS_NOT_CONTIGUOUS',
      ),
    ).toBe(true)
    for (const tiers of [
      [
        { id: 't1', label: 'One', role: 'A', maxAmount: 1000 },
        { id: 't2', label: 'Two', role: 'B', maxAmount: 1000 },
        { id: 't3', label: 'Top', role: 'C' },
      ],
      [
        { id: 't1', label: 'One', role: 'A', maxAmount: 5000 },
        { id: 't2', label: 'Two', role: 'B', maxAmount: 1000 },
        { id: 't3', label: 'Top', role: 'C' },
      ],
      [
        { id: 't1', label: 'Top', role: 'A' },
        { id: 't2', label: 'Late', role: 'B', maxAmount: 1000 },
      ],
    ]) {
      const overlapFixture = approvalSpec({ tiers })
      expect(
        lintStackSpec(overlapFixture).some((finding) => finding.code === 'APPROVAL_TIERS_OVERLAP'),
      ).toBe(true)
    }
  })

  it('lint fixture: rejects an ungated mutation reachable from an approval card', () => {
    const baseSpec = approvalSpec({ tiers: [{ id: 't1', label: 'Top', role: 'A' }] })
    const withActions = (actions: readonly StackAction[]): StackSpec => ({
      ...baseSpec,
      orchestrations: {
        release: {
          name: 'ORCH_RELEASE',
          label: 'Release',
          mode: 'mutation',
          inputFormat: 'inputs',
          confirmMessage: 'Release?',
        },
        reject: {
          name: 'ORCH_REJECT',
          label: 'Reject',
          mode: 'mutation',
          inputFormat: 'inputs',
          confirmMessage: 'Reject?',
        },
        bypass: {
          name: 'ORCH_BYPASS',
          label: 'Bypass',
          mode: 'mutation',
          inputFormat: 'inputs',
          confirmMessage: 'Bypass?',
        },
        lookup: {
          name: 'ORCH_LOOKUP',
          label: 'Lookup',
          mode: 'query',
          inputFormat: 'inputs',
        },
      },
      approvals: {
        policy: {
          ...baseSpec.approvals!.policy!,
          rejectBinding: 'reject',
          rejectInputs: {},
        },
      },
      scripts: {
        mutate: {
          label: 'Mutate script',
          code: 'return 1',
          mutates: true,
          confirmMessage: 'Mutate?',
        },
      },
      transactions: {
        tx: {
          label: 'Gated transaction',
          steps: [
            {
              id: 's1',
              label: 'Release',
              kind: 'orchestration',
              binding: 'release',
              inputs: {},
            },
          ],
        },
        bypassTx: {
          label: 'Bypass transaction',
          steps: [
            {
              id: 's1',
              label: 'Bypass',
              kind: 'orchestration',
              binding: 'bypass',
              inputs: {},
            },
          ],
        },
      },
      cards: [
        {
          id: 'main',
          title: 'Main',
          blocks: [
            { kind: 'decisionBar', id: 'bar', policyId: 'policy' },
            {
              kind: 'actions',
              id: 'acts',
              buttons: [
                {
                  id: 'approve',
                  label: 'Approve',
                  actions: [{ type: 'callOrchestration', binding: 'release', inputs: {} }],
                },
                {
                  id: 'reject',
                  label: 'Reject',
                  actions: [{ type: 'callOrchestration', binding: 'reject', inputs: {} }],
                },
                {
                  id: 'lookup',
                  label: 'Lookup',
                  actions: [{ type: 'callOrchestration', binding: 'lookup', inputs: {} }],
                },
                {
                  id: 'gated-tx',
                  label: 'Gated transaction',
                  actions: [{ type: 'runTransaction', transactionId: 'tx' }],
                },
                {
                  id: 'extra',
                  label: 'Extra',
                  actions: [...actions],
                },
              ],
            },
          ],
        },
      ],
    })
    expect(
      lintStackSpec(withActions([])).filter((finding) => finding.severity === 'error'),
    ).toEqual([])
    const negativeCases: readonly (readonly StackAction[])[] = [
      [{ type: 'callOrchestration', binding: 'bypass', inputs: {} }],
      [{ type: 'runTransaction', transactionId: 'bypassTx' }],
      [{ type: 'runScript', scriptId: 'mutate' }],
    ]
    for (const actions of negativeCases) {
      expect(
        lintStackSpec(withActions(actions)).some(
          (finding) =>
            finding.severity === 'error' && finding.code === 'APPROVAL_MUTATION_NOT_GATED',
        ),
      ).toBe(true)
    }
    const attachmentsBypass: StackSpec = {
      ...baseSpec,
      orchestrations: {
        ...baseSpec.orchestrations,
        addNote: {
          name: 'ORCH_ADD_NOTE',
          label: 'Add note',
          mode: 'mutation',
          inputFormat: 'inputs',
          confirmMessage: 'Add note?',
        },
        loadNotes: {
          name: 'ORCH_LOAD_NOTES',
          label: 'Load notes',
          mode: 'query',
          inputFormat: 'inputs',
        },
      },
      cards: [
        {
          id: 'main',
          title: 'Main',
          blocks: [
            { kind: 'decisionBar', id: 'bar', policyId: 'policy' },
            {
              kind: 'attachments',
              id: 'files',
              title: 'Notes',
              binding: 'loadNotes',
              inputs: {},
              addBinding: 'addNote',
            },
          ],
        },
      ],
    }
    expect(
      lintStackSpec(attachmentsBypass).some(
        (finding) => finding.severity === 'error' && finding.code === 'APPROVAL_MUTATION_NOT_GATED',
      ),
    ).toBe(true)
  })
})

function approvalSpec(policy: Partial<ApprovalPolicySpec>): StackSpec {
  return {
    version: 1,
    meta: { id: 'approval-spec', title: 'Approval Spec' },
    orchestrations: {
      release: { name: 'ORCH_RELEASE', label: 'Release', mode: 'mutation', inputFormat: 'inputs' },
    },
    approvals: {
      policy: {
        label: 'Policy',
        amountExpr: { $state: 'amount' },
        approveBinding: 'release',
        approveInputs: {},
        tiers: [{ id: 'top', label: 'Top', role: 'APPROVER' }],
        ...policy,
      },
    },
    initialState: { amount: 100 },
    initialCard: 'main',
    cards: [
      {
        id: 'main',
        title: 'Main',
        blocks: [{ kind: 'decisionBar', id: 'bar', policyId: 'policy' }],
      },
    ],
  }
}
