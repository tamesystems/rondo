import type { ApprovalTierSpec } from './spec.ts'

// Pure Tier-0 approval policy decision kernel (R13.B2).
// Fail-closed: missing/non-numeric/negative amounts and missing tier roles refuse with a reason;
// only an explicit `anyone: true` marker opts a tier out of the JDE role check.

export type ApprovalSlaStatus = 'none' | 'ok' | 'warning' | 'breached'

export interface ApprovalDecisionInput {
  readonly tiers: readonly ApprovalTierSpec[]
  readonly amountValue: unknown
  readonly operatorRoles: readonly string[]
  readonly submittedAtMs: number | undefined
  readonly nowMs: number
}

export interface ApprovalDecisionOutcome {
  readonly amount: number
  readonly hasAmount: boolean
  readonly requiredTier: ApprovalTierSpec | undefined
  readonly authorized: boolean
  readonly blockedReason: string | undefined
  readonly slaStatus: ApprovalSlaStatus
  readonly hoursElapsed: number | undefined
  readonly hoursRemaining: number | undefined
}

function parseApprovalAmount(value: unknown): number | undefined {
  if (typeof value === 'number') {
    if (Number.isFinite(value) && value >= 0) {
      return value
    }
    return undefined
  }
  if (typeof value === 'string') {
    const cleaned = value.replaceAll(',', '').trim()
    if (cleaned === '') {
      return undefined
    }
    const parsed = Number(cleaned)
    if (Number.isFinite(parsed) && parsed >= 0) {
      return parsed
    }
    return undefined
  }
  return undefined
}

/** Selects the lowest tier whose `maxAmount` covers `amount`, or the unbounded top tier; refuses invalid amounts. */
export function resolveApprovalTier(
  tiers: readonly ApprovalTierSpec[],
  amount: number,
): ApprovalTierSpec | undefined {
  if (!Number.isFinite(amount) || amount < 0) {
    return undefined
  }
  const bounded: { readonly tier: ApprovalTierSpec; readonly max: number }[] = []
  for (const tier of tiers) {
    const max = tier.maxAmount
    if (typeof max === 'number' && Number.isFinite(max) && max >= 0) {
      bounded.push({ tier, max })
    }
  }
  bounded.sort((a, b) => a.max - b.max)
  const matchedTier = bounded.find((entry) => amount <= entry.max)?.tier
  if (matchedTier !== undefined) {
    return matchedTier
  }
  return tiers.find((tier) => tier.maxAmount === undefined)
}

function evaluateSla(
  submittedAtMs: number | undefined,
  slaHours: number | undefined,
  nowMs: number,
): {
  readonly slaStatus: ApprovalSlaStatus
  readonly hoursElapsed: number | undefined
  readonly hoursRemaining: number | undefined
} {
  if (
    slaHours === undefined ||
    !Number.isFinite(slaHours) ||
    slaHours <= 0 ||
    submittedAtMs === undefined ||
    !Number.isFinite(submittedAtMs) ||
    !Number.isFinite(nowMs)
  ) {
    return { slaStatus: 'none', hoursElapsed: undefined, hoursRemaining: undefined }
  }
  const hoursElapsed = Math.max(0, (nowMs - submittedAtMs) / 3_600_000)
  const hoursRemaining = slaHours - hoursElapsed
  if (hoursRemaining <= 0) {
    return { slaStatus: 'breached', hoursElapsed, hoursRemaining: 0 }
  }
  const warningCutoff = Math.max(1, slaHours * 0.25)
  return {
    slaStatus: hoursRemaining <= warningCutoff ? 'warning' : 'ok',
    hoursElapsed,
    hoursRemaining,
  }
}

function authorizeTier(
  tier: ApprovalTierSpec | undefined,
  operatorRoles: readonly string[],
): { readonly authorized: boolean; readonly blockedReason: string | undefined } {
  const anyone = tier?.anyone === true
  if (anyone) {
    return { authorized: true, blockedReason: undefined }
  }
  const rawRole = tier?.role
  const role = typeof rawRole === 'string' ? rawRole.trim() : ''
  if (role === '') {
    return {
      authorized: false,
      blockedReason:
        'Approval tier has no role configured, so approval is blocked. Set a JDE role or mark the tier as anyone.',
    }
  }
  const target = role.toUpperCase()
  const authorized = operatorRoles.some((operatorRole) => {
    const clean = operatorRole.trim().toUpperCase()
    return clean === '*ALL' || clean === target
  })
  return { authorized, blockedReason: undefined }
}

/** Evaluates tier selection, role authority, and SLA countdown over plain values (pure, deterministic). */
export function decideApproval(input: ApprovalDecisionInput): ApprovalDecisionOutcome {
  const amount = parseApprovalAmount(input.amountValue)
  if (amount === undefined) {
    return {
      amount: 0,
      hasAmount: false,
      requiredTier: undefined,
      authorized: false,
      blockedReason:
        'Approval amount is missing or is not a non-negative number, so approval is blocked.',
      slaStatus: 'none',
      hoursElapsed: undefined,
      hoursRemaining: undefined,
    }
  }
  const tier = resolveApprovalTier(input.tiers, amount)
  const authorization =
    tier === undefined
      ? {
          authorized: false,
          blockedReason: 'No approval tier covers this amount, so approval is blocked.',
        }
      : authorizeTier(tier, input.operatorRoles)
  const sla = evaluateSla(input.submittedAtMs, tier?.slaHours, input.nowMs)
  return {
    amount,
    hasAmount: true,
    requiredTier: tier,
    authorized: authorization.authorized,
    blockedReason: authorization.blockedReason,
    slaStatus: sla.slaStatus,
    hoursElapsed: sla.hoursElapsed,
    hoursRemaining: sla.hoursRemaining,
  }
}
