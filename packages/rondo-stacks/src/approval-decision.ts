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

function parseExactDecimalParts(raw: string): {
  readonly matched: boolean
  readonly sig: string
  readonly exp: number
} {
  const match = /^\+?(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(raw)
  const intPart = match?.[1] ?? ''
  const fracPart = match?.[2] ?? ''
  const exp = match?.[3] !== undefined ? Number.parseInt(match[3], 10) : 0
  const combined = `${intPart}${fracPart}`
  const trimmedLeading = combined.replace(/^0+/, '')
  const sig = trimmedLeading.replace(/0+$/, '')
  const leadingZeros = combined.length - trimmedLeading.length
  return {
    matched: match !== null,
    sig,
    exp: sig === '' ? Number.NEGATIVE_INFINITY : intPart.length + exp - leadingZeros,
  }
}

function parseApprovalAmount(raw: string): number | undefined {
  const parts = parseExactDecimalParts(raw)
  const numeric = Number(raw)
  if (parts.matched && Number.isFinite(numeric)) {
    return numeric
  }
  return undefined
}

function isGreaterExactDecimal(aExp: number, aSig: string, bExp: number, bSig: string): boolean {
  if (aExp > bExp) {
    return true
  }
  if (aExp < bExp) {
    return false
  }
  return aSig > bSig
}

function resolveApprovalTierExact(
  tiers: readonly ApprovalTierSpec[],
  rawAmount: string,
): ApprovalTierSpec | undefined {
  const exactAmount = parseExactDecimalParts(rawAmount)
  let bestTier: ApprovalTierSpec | undefined
  let bestExp = Number.POSITIVE_INFINITY
  let bestSig = ''
  for (const tier of tiers) {
    const max = typeof tier.maxAmount === 'number' ? tier.maxAmount : Number.NaN
    if (Number.isFinite(max) && max >= 0) {
      const maxParts = parseExactDecimalParts(String(max))
      if (
        !isGreaterExactDecimal(exactAmount.exp, exactAmount.sig, maxParts.exp, maxParts.sig) &&
        isGreaterExactDecimal(bestExp, bestSig, maxParts.exp, maxParts.sig)
      ) {
        bestTier = tier
        bestExp = maxParts.exp
        bestSig = maxParts.sig
      }
    }
  }
  return bestTier ?? tiers.find((tier) => tier.maxAmount === undefined)
}

/** Selects the lowest tier whose `maxAmount` covers `amount`, or the unbounded top tier; refuses invalid amounts. */
export function resolveApprovalTier(
  tiers: readonly ApprovalTierSpec[],
  amount: number,
): ApprovalTierSpec | undefined {
  if (!Number.isFinite(amount) || amount < 0) {
    return undefined
  }
  return resolveApprovalTierExact(tiers, String(amount))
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
  const authorized = operatorRoles.some(
    (operatorRole) => operatorRole.trim().toUpperCase() === target,
  )
  return { authorized, blockedReason: undefined }
}

/** Evaluates tier selection, role authority, and SLA countdown over plain values (pure, deterministic). */
export function decideApproval(input: ApprovalDecisionInput): ApprovalDecisionOutcome {
  let rawAmount = ''
  if (typeof input.amountValue === 'number') {
    rawAmount = String(input.amountValue)
  } else if (typeof input.amountValue === 'string') {
    rawAmount = input.amountValue.replaceAll(',', '').trim()
  }
  const amount = parseApprovalAmount(rawAmount)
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
  const tier = resolveApprovalTierExact(input.tiers, rawAmount)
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
