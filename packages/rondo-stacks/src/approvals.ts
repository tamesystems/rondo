import { evaluateExpr, evaluateText, type EvalContext } from './eval.ts'
import type { ApprovalPolicySpec, ApprovalTierSpec, StackSpec } from './spec.ts'

// Pure declarative ApprovalPolicy evaluator & native JD Edwards Workflow blueprint exporter
// (Phase 20 — Wave 3). Works 100% client-side in static Classic Pages & mobile with ZERO middleware;
// JDE EnterpriseOne Workflow / Orchestrator remains the authoritative server-side routing engine.

export type ApprovalSlaStatus = 'none' | 'ok' | 'warning' | 'breached'

export interface EvaluatedApprovalDecision {
  readonly amount: number
  readonly hasAmount: boolean
  readonly requiredTier: ApprovalTierSpec | undefined
  readonly authorized: boolean
  readonly operatorRoles: readonly string[]
  readonly slaStatus: ApprovalSlaStatus
  readonly hoursElapsed: number | undefined
  readonly hoursRemaining: number | undefined
  readonly nextEscalationRole: string | undefined
}

export interface JdeApprovalWorkflowBlueprint {
  readonly schemaVersion: '1.0'
  readonly stackId: string
  readonly policyId: string
  readonly policyLabel: string
  readonly jdeWorkflowName: string
  readonly approveOrchestration: string
  readonly rejectOrchestration?: string | undefined
  readonly tiers: readonly {
    readonly tierId: string
    readonly label: string
    readonly requiredRole: string
    readonly maxAmount: number | null
    readonly slaHours: number | null
    readonly escalateToRole: string | null
  }[]
  readonly notificationTemplate: {
    readonly subject: string
    readonly requiresReasonOnReject: boolean
  }
}

function parseOptionalAmount(value: unknown): {
  readonly hasAmount: boolean
  readonly amount: number
} {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return { hasAmount: true, amount: value }
  }
  if (typeof value === 'string') {
    const cleaned = value.replaceAll(',', '').trim()
    if (cleaned !== '') {
      const parsed = Number(cleaned)
      if (Number.isFinite(parsed)) {
        return { hasAmount: true, amount: parsed }
      }
    }
  }
  return { hasAmount: false, amount: 0 }
}

/** Selects the lowest approval tier whose `maxAmount` covers `amount`, or the unbounded top tier. */
export function resolveApprovalTier(
  tiers: readonly ApprovalTierSpec[],
  amount: number,
): ApprovalTierSpec | undefined {
  if (tiers.length === 0) {
    return undefined
  }
  const bounded = tiers
    .filter((tier) => tier.maxAmount !== undefined)
    .sort((a, b) => (a.maxAmount ?? 0) - (b.maxAmount ?? 0))
  for (const tier of bounded) {
    if (amount <= (tier.maxAmount ?? 0)) {
      return tier
    }
  }
  const unbounded = tiers.find((tier) => tier.maxAmount === undefined)
  return unbounded ?? bounded[bounded.length - 1]
}

const COMPACT_JDE_DATE = /^(\d{4})(\d{2})(\d{2})$/

function parseSlaTimestampMs(raw: string): number {
  const trimmed = raw.trim()
  const compact = COMPACT_JDE_DATE.exec(trimmed)
  if (compact !== null) {
    return Date.parse(`${compact[1]}-${compact[2]}-${compact[3]}T00:00:00Z`)
  }
  return Date.parse(trimmed)
}

function evaluateSla(
  submittedAtRaw: string | undefined,
  slaHours: number | undefined,
  nowMs: number,
): {
  readonly slaStatus: ApprovalSlaStatus
  readonly hoursElapsed: number | undefined
  readonly hoursRemaining: number | undefined
} {
  if (slaHours === undefined || slaHours <= 0 || !submittedAtRaw) {
    return { slaStatus: 'none', hoursElapsed: undefined, hoursRemaining: undefined }
  }
  const submittedMs = parseSlaTimestampMs(submittedAtRaw)
  if (!Number.isFinite(submittedMs)) {
    return { slaStatus: 'none', hoursElapsed: undefined, hoursRemaining: undefined }
  }
  const hoursElapsed = Math.max(0, (nowMs - submittedMs) / 3_600_000)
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

function isRoleAuthorized(
  requiredRole: string | undefined,
  operatorRoles: readonly string[],
): boolean {
  if (requiredRole === undefined || requiredRole.trim() === '') {
    return true
  }
  const target = requiredRole.trim().toUpperCase()
  return operatorRoles.some((role) => {
    const clean = role.trim().toUpperCase()
    return clean === '*ALL' || clean === target
  })
}

function collectOperatorRoles(ctx: EvalContext): readonly string[] {
  const base = ctx.roles ?? []
  const userRole = ctx.user.role?.trim() ?? ''
  return userRole !== '' ? [...base, userRole] : [...base]
}

/** Evaluates required approval tier, operator role authority, and SLA countdown for a policy. */
export function evaluateApprovalDecision(
  policy: ApprovalPolicySpec,
  ctx: EvalContext,
  options?: {
    readonly submittedAtExpr?: Parameters<typeof evaluateText>[0] | undefined
    readonly nowMs?: number | undefined
  },
): EvaluatedApprovalDecision {
  const { hasAmount, amount } = parseOptionalAmount(evaluateExpr(policy.amountExpr, ctx))
  const requiredTier = resolveApprovalTier(policy.tiers, amount)
  const operatorRoles = collectOperatorRoles(ctx)
  const authorized = isRoleAuthorized(requiredTier?.role, operatorRoles)
  const submittedAtRaw =
    options?.submittedAtExpr !== undefined ? evaluateText(options.submittedAtExpr, ctx) : undefined
  const nowMs = options?.nowMs ?? ctx.now?.getTime() ?? Date.now()
  const sla = evaluateSla(submittedAtRaw, requiredTier?.slaHours, nowMs)

  return {
    amount,
    hasAmount,
    requiredTier,
    authorized,
    operatorRoles,
    slaStatus: sla.slaStatus,
    hoursElapsed: sla.hoursElapsed,
    hoursRemaining: sla.hoursRemaining,
    nextEscalationRole: requiredTier?.escalateToRole,
  }
}

/** Compiles a declarative `ApprovalPolicySpec` into an exportable JDE Workflow / Notification blueprint. */
export function exportJdeApprovalWorkflowBlueprint(
  spec: StackSpec,
  policyId: string,
): JdeApprovalWorkflowBlueprint | undefined {
  const policy = spec.approvals?.[policyId]
  if (policy === undefined) {
    return undefined
  }
  const approveOrch = spec.orchestrations[policy.approveBinding]?.name ?? policy.approveBinding
  const rejectOrch =
    policy.rejectBinding !== undefined
      ? (spec.orchestrations[policy.rejectBinding]?.name ?? policy.rejectBinding)
      : undefined
  const safeId = policyId
    .replace(/[^A-Za-z0-9]/g, '')
    .toUpperCase()
    .slice(0, 12)
  return {
    schemaVersion: '1.0',
    stackId: spec.meta.id,
    policyId,
    policyLabel: policy.label,
    jdeWorkflowName: `WF_${safeId || 'APPROVAL'}`,
    approveOrchestration: approveOrch,
    ...(rejectOrch !== undefined ? { rejectOrchestration: rejectOrch } : {}),
    tiers: policy.tiers.map((tier) => ({
      tierId: tier.id,
      label: tier.label,
      requiredRole: tier.role,
      maxAmount: tier.maxAmount ?? null,
      slaHours: tier.slaHours ?? null,
      escalateToRole: tier.escalateToRole ?? null,
    })),
    notificationTemplate: {
      subject: `Approval Required: ${policy.label}`,
      requiresReasonOnReject: policy.requireReasonOnReject !== false,
    },
  }
}
