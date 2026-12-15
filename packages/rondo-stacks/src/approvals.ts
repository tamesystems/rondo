import { parseJdeDateUtcMs } from '@tamesystems/rondo-host'

import { decideApproval, type ApprovalDecisionOutcome } from './approval-decision.ts'
import { evaluateExpr, evaluateText, type EvalContext } from './eval.ts'
import type { ApprovalPolicySpec, ApprovalTierSpec, StackSpec } from './spec.ts'

export { resolveApprovalTier, type ApprovalSlaStatus } from './approval-decision.ts'

// Declarative ApprovalPolicy evaluator & native JD Edwards Workflow blueprint exporter
// (Phase 20 — Wave 3). Works 100% client-side in static Classic Pages & mobile with ZERO middleware;
// JDE EnterpriseOne Workflow / Orchestrator remains the authoritative server-side routing engine.

export interface EvaluatedApprovalDecision extends ApprovalDecisionOutcome {
  readonly operatorRoles: readonly string[]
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
  const operatorRoles = collectOperatorRoles(ctx)
  const submittedAtRaw =
    options?.submittedAtExpr !== undefined ? evaluateText(options.submittedAtExpr, ctx) : undefined
  const submittedAtMs = submittedAtRaw !== undefined ? parseJdeDateUtcMs(submittedAtRaw) : undefined
  const nowMs = options?.nowMs ?? ctx.now?.getTime() ?? Date.now()
  const outcome = decideApproval({
    tiers: policy.tiers,
    amountValue: evaluateExpr(policy.amountExpr, ctx),
    operatorRoles,
    submittedAtMs,
    nowMs,
  })
  return {
    ...outcome,
    operatorRoles,
    nextEscalationRole: outcome.requiredTier?.escalateToRole,
  }
}

function blueprintRole(tier: ApprovalTierSpec): string {
  if (tier.anyone === true) {
    return 'ANYONE'
  }
  return typeof tier.role === 'string' ? tier.role : ''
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
      requiredRole: blueprintRole(tier),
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
