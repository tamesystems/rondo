import * as fc from 'fast-check'
import { describe, expect, it } from 'vite-plus/test'

import { decideApproval, resolveApprovalTier } from './approval-decision.ts'
import type { ApprovalTierSpec } from './spec.ts'

const AMOUNT_BLOCKED =
  'Approval amount is missing or is not a non-negative number, so approval is blocked.'
const NO_TIER = 'No approval tier covers this amount, so approval is blocked.'
const NO_ROLE =
  'Approval tier has no role configured, so approval is blocked. Set a JDE role or mark the tier as anyone.'

const HOUR_MS = 3_600_000
const NOW = Date.UTC(2026, 11, 12, 12, 0, 0)

function ladder(): readonly ApprovalTierSpec[] {
  return [
    { id: 'low', label: 'Low', role: 'LOW', maxAmount: 1000 },
    { id: 'mid', label: 'Mid', role: 'MID', maxAmount: 5000 },
    { id: 'top', label: 'Top', role: 'TOP' },
  ]
}

function decide(
  overrides: Partial<Parameters<typeof decideApproval>[0]> = {},
): ReturnType<typeof decideApproval> {
  return decideApproval({
    tiers: ladder(),
    amountValue: 100,
    operatorRoles: ['LOW'],
    submittedAtMs: undefined,
    nowMs: NOW,
    ...overrides,
  })
}

function slaTier(slaHours: number): ApprovalTierSpec {
  return { id: 'sla', label: 'SLA', role: 'LOW', slaHours }
}

describe('Tier-0 approval decision kernel', () => {
  it('parses valid amounts and blocks invalid amounts with a reason', () => {
    // Valid amounts: numbers, numeric strings, commas, and zero.
    for (const [value, expected, tierId] of [
      [0, 0, 'low'],
      [12.5, 12.5, 'low'],
      ['0', 0, 'low'],
      [' 1,250.50 ', 1250.5, 'mid'],
    ] as const) {
      const decision = decide({
        amountValue: value,
        operatorRoles: ['LOW', 'MID'],
      })
      expect(decision.hasAmount, String(value)).toBe(true)
      expect(decision.amount, String(value)).toBe(expected)
      expect(decision.requiredTier?.id, String(value)).toBe(tierId)
      expect(decision.authorized, String(value)).toBe(true)
      expect(decision.blockedReason, String(value)).toBeUndefined()
    }

    // Invalid amount values all block with the same reason and no tier.
    const invalidValues: readonly unknown[] = [
      undefined,
      null,
      true,
      {},
      [],
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      -1,
      -0.01,
      '',
      '   ',
      ',',
      'abc',
      '-5',
      'Infinity',
      'NaN',
    ]
    for (const [index, value] of invalidValues.entries()) {
      const decision = decide({ amountValue: value })
      expect(decision, `value #${index}`).toEqual({
        amount: 0,
        hasAmount: false,
        requiredTier: undefined,
        authorized: false,
        blockedReason: AMOUNT_BLOCKED,
        slaStatus: 'none',
        hoursElapsed: undefined,
        hoursRemaining: undefined,
      })
    }
  })

  it('selects contiguous tiers by amount and refuses uncovered amounts', () => {
    const tiers = ladder()
    expect(resolveApprovalTier(tiers, 0)?.id).toBe('low')
    expect(resolveApprovalTier(tiers, 1000)?.id).toBe('low')
    expect(resolveApprovalTier(tiers, 1000.01)?.id).toBe('mid')
    expect(resolveApprovalTier(tiers, 5000)?.id).toBe('mid')
    expect(resolveApprovalTier(tiers, 5000.01)?.id).toBe('top')
    expect(resolveApprovalTier(tiers, Number.NaN)).toBeUndefined()
    expect(resolveApprovalTier(tiers, Number.POSITIVE_INFINITY)).toBeUndefined()
    expect(resolveApprovalTier(tiers, -1)).toBeUndefined()
    const unsorted: readonly ApprovalTierSpec[] = [
      { id: 'top', label: 'Top', role: 'TOP' },
      { id: 'mid', label: 'Mid', role: 'MID', maxAmount: 5000 },
      { id: 'low', label: 'Low', role: 'LOW', maxAmount: 1000 },
      { id: 'zero', label: 'Zero', role: 'ZERO', maxAmount: 0 },
    ]
    expect(resolveApprovalTier(unsorted, 0)?.id).toBe('zero')
    expect(resolveApprovalTier(unsorted, 5000)?.id).toBe('mid')
    expect(resolveApprovalTier(unsorted, 5001)?.id).toBe('top')
    const invalidBounds: readonly ApprovalTierSpec[] = [
      { id: 'nan', label: 'NaN', role: 'A', maxAmount: Number.NaN },
      { id: 'inf', label: 'Inf', role: 'A', maxAmount: Number.POSITIVE_INFINITY },
      { id: 'neg', label: 'Neg', role: 'A', maxAmount: -5 },
      { id: 'str', label: 'Str', role: 'A', maxAmount: '100' as never },
    ]
    expect(resolveApprovalTier(invalidBounds, 0)).toBeUndefined()
    expect(resolveApprovalTier(invalidBounds, 10)).toBeUndefined()
    expect(
      resolveApprovalTier([...invalidBounds, { id: 'top', label: 'Top', role: 'TOP' }], 10)?.id,
    ).toBe('top')
    expect(resolveApprovalTier([], 10)).toBeUndefined()

    const uncovered = decide({
      tiers: [{ id: 'low', label: 'Low', role: 'LOW', maxAmount: 50 }],
      amountValue: 51,
      operatorRoles: ['LOW'],
    })
    expect(uncovered.requiredTier).toBeUndefined()
    expect(uncovered.authorized).toBe(false)
    expect(uncovered.hasAmount).toBe(true)
    expect(uncovered.amount).toBe(51)
    expect(uncovered.blockedReason).toBe(NO_TIER)
    expect(uncovered.slaStatus).toBe('none')
    expect(uncovered.hoursElapsed).toBeUndefined()
    expect(uncovered.hoursRemaining).toBeUndefined()
    expect(decide({ tiers: [], amountValue: 10 }).blockedReason).toBe(NO_TIER)
  })

  it('requires a role unless the tier explicitly marks anyone', () => {
    const anyone = decide({
      tiers: [{ id: 'any', label: 'Any', anyone: true }],
      amountValue: 10,
      operatorRoles: [],
    })
    expect(anyone.authorized).toBe(true)
    expect(anyone.blockedReason).toBeUndefined()
    expect(
      decide({
        tiers: [{ id: 'any', label: 'Any', anyone: true, role: '' }],
        amountValue: 10,
        operatorRoles: [],
      }).authorized,
    ).toBe(true)

    for (const tier of [
      { id: 'missing', label: 'Missing' },
      { id: 'empty', label: 'Empty', role: '' },
      { id: 'blank', label: 'Blank', role: '   ' },
      { id: 'false', label: 'False', role: '', anyone: false },
    ] as readonly ApprovalTierSpec[]) {
      const decision = decide({ tiers: [tier], amountValue: 10, operatorRoles: ['*ALL'] })
      expect(decision.authorized, tier.id).toBe(false)
      expect(decision.blockedReason, tier.id).toBe(NO_ROLE)
      expect(decision.requiredTier?.id, tier.id).toBe(tier.id)
    }

    const lowTier = ladder()[0]!
    expect(decide({ tiers: [lowTier], amountValue: 10, operatorRoles: [' low '] }).authorized).toBe(
      true,
    )
    expect(decide({ tiers: [lowTier], amountValue: 10, operatorRoles: ['*all'] }).authorized).toBe(
      false,
    )
    expect(decide({ tiers: [lowTier], amountValue: 10, operatorRoles: ['*ALL'] }).authorized).toBe(
      false,
    )
    expect(
      decide({
        tiers: [{ id: 'x', label: 'X', role: ' ap_mgr ' }],
        amountValue: 10,
        operatorRoles: ['AP_MGR'],
      }).authorized,
    ).toBe(true)
    const mismatch = decide({
      tiers: [lowTier],
      amountValue: 10,
      operatorRoles: ['MID', 'TOP'],
    })
    expect(mismatch.authorized).toBe(false)
    expect(mismatch.blockedReason).toBeUndefined()
    expect(decide({ tiers: [lowTier], amountValue: 10, operatorRoles: [] }).authorized).toBe(false)
  })

  it('computes SLA none, ok, warning, and breached states', () => {
    const slaCases: readonly [
      string,
      ReturnType<typeof decide>,
      string,
      number | undefined,
      number | undefined,
    ][] = [
      [
        'no sla hours',
        decide({ tiers: [{ id: 'x', label: 'X', role: 'LOW' }], submittedAtMs: NOW }),
        'none',
        undefined,
        undefined,
      ],
      [
        'zero sla hours',
        decide({ tiers: [slaTier(0)], submittedAtMs: NOW - HOUR_MS }),
        'none',
        undefined,
        undefined,
      ],
      [
        'negative sla hours',
        decide({ tiers: [slaTier(-2)], submittedAtMs: NOW - HOUR_MS }),
        'none',
        undefined,
        undefined,
      ],
      [
        'non-finite sla hours',
        decide({ tiers: [slaTier(Number.NaN)], submittedAtMs: NOW }),
        'none',
        undefined,
        undefined,
      ],
      [
        'infinite sla hours',
        decide({ tiers: [slaTier(Number.POSITIVE_INFINITY)], submittedAtMs: NOW }),
        'none',
        undefined,
        undefined,
      ],
      [
        'no submitted timestamp',
        decide({ tiers: [slaTier(8)], submittedAtMs: undefined }),
        'none',
        undefined,
        undefined,
      ],
      [
        'non-finite submitted timestamp',
        decide({ tiers: [slaTier(8)], submittedAtMs: Number.NaN }),
        'none',
        undefined,
        undefined,
      ],
      [
        'infinite submitted timestamp',
        decide({ tiers: [slaTier(8)], submittedAtMs: Number.POSITIVE_INFINITY }),
        'none',
        undefined,
        undefined,
      ],
      [
        'non-finite now',
        decide({ tiers: [slaTier(8)], submittedAtMs: NOW, nowMs: Number.NaN }),
        'none',
        undefined,
        undefined,
      ],
      [
        'future submission clamps elapsed to zero',
        decide({ tiers: [slaTier(8)], submittedAtMs: NOW + 2 * HOUR_MS }),
        'ok',
        0,
        8,
      ],
      [
        'ok countdown',
        decide({ tiers: [slaTier(8)], submittedAtMs: NOW - 5 * HOUR_MS }),
        'ok',
        5,
        3,
      ],
      [
        'warning at exact cutoff',
        decide({ tiers: [slaTier(8)], submittedAtMs: NOW - 6 * HOUR_MS }),
        'warning',
        6,
        2,
      ],
      [
        'minimum one-hour warning cutoff ok side',
        decide({ tiers: [slaTier(2)], submittedAtMs: NOW - 0.5 * HOUR_MS }),
        'ok',
        0.5,
        1.5,
      ],
      [
        'minimum one-hour warning cutoff warning side',
        decide({ tiers: [slaTier(2)], submittedAtMs: NOW - 1.5 * HOUR_MS }),
        'warning',
        1.5,
        0.5,
      ],
      [
        'breached at exact zero remaining',
        decide({ tiers: [slaTier(8)], submittedAtMs: NOW - 8 * HOUR_MS }),
        'breached',
        8,
        0,
      ],
      [
        'breached past zero remaining',
        decide({ tiers: [slaTier(8)], submittedAtMs: NOW - 9 * HOUR_MS }),
        'breached',
        9,
        0,
      ],
    ]
    for (const [label, decision, status, elapsed, remaining] of slaCases) {
      expect(decision.slaStatus, label).toBe(status)
      expect(decision.hoursElapsed, label).toBe(elapsed)
      expect(decision.hoursRemaining, label).toBe(remaining)
    }

    // Invalid amounts never compute SLA even when the tier has an SLA.
    const blockedSla = decide({
      tiers: [slaTier(8)],
      amountValue: 'bad',
      submittedAtMs: NOW - 20 * HOUR_MS,
    })
    expect(blockedSla.slaStatus).toBe('none')
    expect(blockedSla.hoursElapsed).toBeUndefined()
    expect(blockedSla.hoursRemaining).toBeUndefined()
  })

  it('property: tier selection is monotone in amount within a contiguous ladder', async () => {
    const tiers = ladder()
    const indexOf = (amount: number): number => {
      const tier = resolveApprovalTier(tiers, amount)
      return tiers.findIndex((candidate) => candidate.id === tier?.id)
    }
    await fc.assert(
      fc.property(
        fc.double({ min: 0, max: 10_000, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0, max: 10_000, noNaN: true, noDefaultInfinity: true }),
        (a, b) => {
          const low = Math.min(a, b)
          const high = Math.max(a, b)
          expect(indexOf(low)).toBeGreaterThanOrEqual(0)
          expect(indexOf(low)).toBeLessThanOrEqual(indexOf(high))
        },
      ),
      { numRuns: 300 },
    )
  })

  it('property: never authorizes when the role check fails', async () => {
    const rolePool = ['', ' ', 'LOW', 'MID', 'low', 'mid', 'OTHER', '*ALL', '*all']
    await fc.assert(
      fc.property(
        fc.option(fc.constantFrom(...rolePool)),
        fc.option(fc.boolean()),
        fc.array(fc.constantFrom(...rolePool), { maxLength: 4 }),
        fc.double({ min: 0, max: 5000, noNaN: true, noDefaultInfinity: true }),
        (role, anyone, operatorRoles, amount) => {
          const tier: ApprovalTierSpec = {
            id: 't',
            label: 'T',
            ...(role === null || role === undefined ? {} : { role }),
            ...(anyone === null || anyone === undefined ? {} : { anyone }),
          }
          const trimmedRole = (role ?? '').trim().toUpperCase()
          const roleCheckFails =
            anyone !== true &&
            (trimmedRole === '' ||
              !operatorRoles.some(
                (operatorRole) => operatorRole.trim().toUpperCase() === trimmedRole,
              ))
          const decision = decide({
            tiers: [tier],
            amountValue: amount,
            operatorRoles,
          })
          if (roleCheckFails) {
            expect(decision.authorized).toBe(false)
          }
          if (decision.authorized) {
            expect(decision.requiredTier).toBeDefined()
            expect(decision.hasAmount).toBe(true)
          }
        },
      ),
      { numRuns: 500 },
    )
  })

  it('property: total over arbitrary inputs and never throws', async () => {
    const tierArb = fc.record({
      id: fc.string(),
      label: fc.string(),
      role: fc.option(fc.string(), { nil: undefined }),
      anyone: fc.option(fc.boolean(), { nil: undefined }),
      maxAmount: fc.option(
        fc.oneof(
          fc.double({ min: 0, max: 100_000, noNaN: true, noDefaultInfinity: true }),
          fc.constant(Number.NaN),
          fc.constant(Number.POSITIVE_INFINITY),
          fc.constant(-1),
        ),
        { nil: undefined },
      ),
      slaHours: fc.option(
        fc.oneof(
          fc.double({ min: 0, max: 100, noNaN: true, noDefaultInfinity: true }),
          fc.constant(Number.NaN),
        ),
        { nil: undefined },
      ),
    })
    const amountArb = fc.oneof(
      fc.anything(),
      fc.constant(Number.NaN),
      fc.constant(Number.POSITIVE_INFINITY),
      fc.constant(-1),
      fc.string(),
    )
    const timestampArb = fc.oneof(
      fc.constant(undefined),
      fc.double({ noNaN: true, noDefaultInfinity: true }),
      fc.constant(Number.NaN),
      fc.constant(Number.POSITIVE_INFINITY),
    )
    const nowArb = fc.oneof(
      fc.double({ noNaN: true, noDefaultInfinity: true }),
      fc.constant(Number.NaN),
    )
    await fc.assert(
      fc.property(
        fc.array(tierArb, { maxLength: 5 }),
        amountArb,
        fc.array(fc.string(), { maxLength: 4 }),
        timestampArb,
        nowArb,
        (tiers, amountValue, operatorRoles, submittedAtMs, nowMs) => {
          const decision = decideApproval({
            tiers: tiers as readonly ApprovalTierSpec[],
            amountValue,
            operatorRoles,
            submittedAtMs,
            nowMs,
          })
          expect(['none', 'ok', 'warning', 'breached']).toContain(decision.slaStatus)
          if (!decision.hasAmount) {
            expect(decision.authorized).toBe(false)
            expect(decision.requiredTier).toBeUndefined()
            expect(decision.blockedReason).toBeDefined()
          }
          if (decision.blockedReason !== undefined) {
            expect(decision.authorized).toBe(false)
          }
          if (decision.authorized) {
            expect(decision.hasAmount).toBe(true)
            expect(decision.requiredTier).toBeDefined()
            expect(decision.blockedReason).toBeUndefined()
          }
        },
      ),
      { numRuns: 500 },
    )
  })

  it('compares exact decimal boundaries without IEEE-754 rounding errors', () => {
    const tiers: readonly ApprovalTierSpec[] = [
      { id: 'mid', label: 'Mid', role: 'MID', maxAmount: 25_000.5 },
      { id: 'low', label: 'Low', role: 'LOW', maxAmount: 25_000 },
      { id: 'top', label: 'Top', role: 'TOP' },
    ]
    expect(
      decide({ tiers, amountValue: '25000.00', operatorRoles: ['LOW'] }).requiredTier?.id,
    ).toBe('low')
    expect(
      decide({ tiers, amountValue: '25000.000000000001', operatorRoles: ['LOW'] }).requiredTier?.id,
    ).toBe('mid')
    expect(
      decide({ tiers, amountValue: '25000.500000000001', operatorRoles: ['MID'] }).requiredTier?.id,
    ).toBe('top')
    expect(decide({ tiers, amountValue: '1e2', operatorRoles: ['LOW'] }).requiredTier?.id).toBe(
      'low',
    )
    expect(decide({ tiers, amountValue: '1e5', operatorRoles: ['TOP'] }).requiredTier?.id).toBe(
      'top',
    )
    expect(decide({ tiers, amountValue: '5e-2', operatorRoles: ['LOW'] }).requiredTier?.id).toBe(
      'low',
    )
    expect(decide({ tiers, amountValue: '1e500', operatorRoles: ['TOP'] }).hasAmount).toBe(false)
    expect(
      decide({
        tiers: [
          { id: 'a', label: 'A', role: 'A', maxAmount: 9 },
          { id: 'b', label: 'B', role: 'B', maxAmount: 10 },
        ],
        amountValue: '9.5',
        operatorRoles: ['B'],
      }).requiredTier?.id,
    ).toBe('b')
    expect(
      decide({
        tiers: [
          { id: 'a', label: 'A', role: 'A', maxAmount: 10.2 },
          { id: 'b', label: 'B', role: 'B', maxAmount: 10.1 },
        ],
        amountValue: '10.15',
        operatorRoles: ['A'],
      }).requiredTier?.id,
    ).toBe('a')
    expect(
      decide({
        tiers: [
          { id: 'zero', label: 'Zero', role: 'Z', maxAmount: 0 },
          { id: 'tiny', label: 'Tiny', role: 'A', maxAmount: 0.005 },
          { id: 'small', label: 'Small', role: 'B', maxAmount: 0.05 },
        ],
        amountValue: '0.005',
        operatorRoles: ['A'],
      }).requiredTier?.id,
    ).toBe('tiny')
    expect(
      decide({
        tiers: [
          { id: 'tiny', label: 'Tiny', role: 'A', maxAmount: 0.005 },
          { id: 'small', label: 'Small', role: 'B', maxAmount: 0.05 },
        ],
        amountValue: '0.006',
        operatorRoles: ['B'],
      }).requiredTier?.id,
    ).toBe('small')
    expect(
      decide({
        tiers: [
          { id: 'first', label: 'First', role: 'A', maxAmount: 100 },
          { id: 'second', label: 'Second', role: 'B', maxAmount: 100 },
        ],
        amountValue: '100',
        operatorRoles: ['A'],
      }).requiredTier?.id,
    ).toBe('first')
  })
})
