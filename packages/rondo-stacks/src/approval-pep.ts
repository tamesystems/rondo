import { sha256 } from '@noble/hashes/sha2.js'
import { canonicalJson } from '@tamesystems/durable-effects'

import { decideApproval, type ApprovalDecisionOutcome } from './approval-decision.ts'
import { evaluateExpr, evaluateText, type EvalContext } from './eval.ts'
import { sessionEnvelopeIdentityKey, type SessionExecutionEnvelope } from './execution-envelope.ts'
import type { ApprovalPolicySpec, StackSpec } from './spec.ts'

// GC-10.3 / SOL-08 NIST PEP/PDP Approval Receipts & Epoch-Scoped Entitlements.
//
// Moves approval enforcement from UI-only `DecisionBar` checks to the execution boundary:
// - `ApprovalGrant` is opaque, single-use, and bound to `(policyId, tierId, bindingKey,
//   decision, canonicalPayloadHash, amount, approverUserId, requesterUserId, envelopeIdentityKey)`.
// - Enforces SOX Separation of Duties (`approver !== requester`) and required reject reasons.
// - `*ALL` never satisfies a required tier role (enforced in `approval-decision.ts` and here).
// - `EntitlementSnapshot` binds operator entitlements to a monotonic `(epoch, identityKey)`
//   so epoch N entitlements can never authorize epoch N+1 across re-auth or profile switches.

declare const APPROVAL_GRANT_BRAND: unique symbol

const VALID_APPROVAL_GRANTS = new WeakSet<object>()
const CONSUMED_APPROVAL_GRANTS = new WeakSet<object>()

export type ApprovalGrantDecision = 'approve' | 'reject'

export interface ApprovalGrant {
  readonly [APPROVAL_GRANT_BRAND]: true
  readonly policyId: string
  readonly tierId: string
  readonly bindingKey: string
  readonly decision: ApprovalGrantDecision
  readonly canonicalPayloadHash: string
  readonly amount: number
  readonly approverUserId: string
  readonly requesterUserId?: string | undefined
  readonly envelopeIdentityKey: string
  readonly issuedAt: number
}

export type ApprovalGrantMintResult =
  | { readonly ok: true; readonly grant: ApprovalGrant; readonly decision: ApprovalDecisionOutcome }
  | {
      readonly ok: false
      readonly reason: string
      readonly decision?: ApprovalDecisionOutcome | undefined
    }

export type ApprovalPepResult =
  | { readonly allowed: true; readonly grant?: ApprovalGrant | undefined }
  | { readonly allowed: false; readonly reason: string }

/** Epoch-scoped operator entitlement snapshot invalidated atomically on identity/context change. */
export interface EntitlementSnapshot {
  readonly epoch: number
  readonly identityKey: string
  readonly entitlements: readonly string[]
  readonly attestedAt: number
}

export function createEntitlementSnapshot(options: {
  readonly epoch: number
  readonly identityKey: string
  readonly entitlements: readonly string[]
  readonly now?: number | undefined
}): EntitlementSnapshot {
  const normalized = [
    ...new Set(
      options.entitlements
        .map((entry) => entry.trim().toUpperCase())
        .filter((entry) => entry !== '' && entry !== '*ALL'),
    ),
  ].sort()
  return Object.freeze({
    epoch: options.epoch,
    identityKey: options.identityKey,
    entitlements: Object.freeze(normalized),
    attestedAt: options.now ?? Date.now(),
  })
}

export function isEntitlementSnapshotCurrent(
  snapshot: EntitlementSnapshot | undefined,
  expectedEpoch: number,
  expectedIdentityKey: string,
): boolean {
  return (
    snapshot !== undefined &&
    snapshot.epoch === expectedEpoch &&
    snapshot.identityKey === expectedIdentityKey
  )
}

/** Computes a deterministic JCS+SHA-256 digest of a mutation payload for approval grant binding. */
export function computeApprovalPayloadHash(payload: unknown): string {
  const bytes = new TextEncoder().encode(canonicalJson(payload))
  const hash = sha256(bytes)
  let hex = ''
  for (const byte of hash) {
    hex += byte.toString(16).padStart(2, '0')
  }
  return `sha256:${hex}`
}

/** Runtime anti-forgery check proving `value` was minted by `evaluateAndMintApprovalGrant`. */
export function isApprovalGrant(value: unknown): value is ApprovalGrant {
  return typeof value === 'object' && value !== null && VALID_APPROVAL_GRANTS.has(value)
}

function collectStrictOperatorRoles(ctx: EvalContext): readonly string[] {
  const out: string[] = []
  const add = (role: string | undefined) => {
    const clean = role?.trim().toUpperCase() ?? ''
    if (clean !== '' && clean !== '*ALL') {
      out.push(clean)
    }
  }
  for (const role of ctx.roles ?? []) {
    add(role)
  }
  add(ctx.user.role)
  for (const role of ctx.user.roles ?? []) {
    add(role)
  }
  return out
}

function firstNonEmptyString(values: readonly unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.trim() !== '') {
      return value.trim()
    }
  }
  return undefined
}

function resolveRequesterUserId(
  explicit: string | undefined,
  policy: ApprovalPolicySpec,
  ctx: EvalContext,
  resolvedInputs: Readonly<Record<string, unknown>>,
  requesterOverride?: { readonly value: unknown },
): string | undefined {
  if (requesterOverride !== undefined) {
    return firstNonEmptyString([requesterOverride.value])
  }
  const fromExpr =
    policy.requesterExpr !== undefined ? evaluateExpr(policy.requesterExpr, ctx) : undefined
  return firstNonEmptyString([
    explicit,
    fromExpr,
    resolvedInputs['requesterUserId'],
    resolvedInputs['RequesterUserId'],
    resolvedInputs['F0411_TORG'],
    resolvedInputs['TORG'],
    ctx.state['requesterUserId'],
    ctx.state['RequesterUserId'],
    ctx.item?.['requesterUserId'],
    ctx.item?.['RequesterUserId'],
    ctx.item?.['F0411_TORG'],
    ctx.item?.['TORG'],
    ctx.item?.['SUBMITTED_BY'],
  ])
}

function normalizeDecisionKeyword(raw: unknown): ApprovalGrantDecision | undefined {
  if (typeof raw !== 'string') {
    return undefined
  }
  const clean = raw.trim().toUpperCase()
  if (clean === 'APPROVE' || clean === 'APPROVED') {
    return 'approve'
  }
  if (
    clean === 'REJECT' ||
    clean === 'REJECTED' ||
    clean === 'DENY' ||
    clean === 'DENIED' ||
    clean === 'DECLINE' ||
    clean === 'DECLINED'
  ) {
    return 'reject'
  }
  return undefined
}

function isStaticLiteralString(value: unknown): value is string {
  return typeof value === 'string' && !value.includes('{{') && value.trim() !== ''
}

type DecisionDetectionResult =
  | {
      readonly ok: true
      readonly decision: ApprovalGrantDecision | undefined
      readonly hasDistinguishingField: boolean
    }
  | { readonly ok: false; readonly reason: string }

function matchDistinguishingPolicyField(
  policyLabel: string,
  key: string,
  approveLiteral: string,
  rejectLiteral: string,
  resolvedInputs: Readonly<Record<string, unknown>>,
):
  | { readonly ok: true; readonly decision: ApprovalGrantDecision }
  | { readonly ok: false; readonly reason: string } {
  const actualRaw = resolvedInputs[key]
  const actual = typeof actualRaw === 'string' ? actualRaw.trim().toUpperCase() : ''
  if (actual === approveLiteral) {
    return { ok: true, decision: 'approve' }
  }
  if (actual === rejectLiteral) {
    return { ok: true, decision: 'reject' }
  }
  return {
    ok: false,
    reason: `Transmitted "${key}" value does not match an authorized approve or reject decision for "${policyLabel}"; write refused.`,
  }
}

function fallbackDecisionFromStandardKeys(
  resolvedInputs: Readonly<Record<string, unknown>>,
): ApprovalGrantDecision | undefined {
  for (const key of ['Decision', 'decision', 'ApprovalDecision', 'approvalDecision']) {
    const kw = normalizeDecisionKeyword(resolvedInputs[key])
    if (kw !== undefined) {
      return kw
    }
  }
  return undefined
}

function detectPolicyDistinguishingDecision(
  policy: ApprovalPolicySpec,
  resolvedInputs: Readonly<Record<string, unknown>>,
): DecisionDetectionResult {
  let hasDistinguishingField = false
  let transmitted: ApprovalGrantDecision | undefined
  const approveInputs = policy.approveInputs ?? {}
  const rejectInputs = policy.rejectInputs ?? {}
  for (const key of Object.keys(approveInputs)) {
    const a = approveInputs[key]
    const r = rejectInputs[key]
    if (!isStaticLiteralString(a) || !isStaticLiteralString(r)) {
      continue
    }
    const aNorm = a.trim().toUpperCase()
    const rNorm = r.trim().toUpperCase()
    if (aNorm === rNorm) {
      continue
    }
    hasDistinguishingField = true
    const matched = matchDistinguishingPolicyField(policy.label, key, aNorm, rNorm, resolvedInputs)
    if (!matched.ok) {
      return matched
    }
    if (transmitted !== undefined && transmitted !== matched.decision) {
      return {
        ok: false,
        reason: `Transmitted payload contains conflicting approve and reject decision values for "${policy.label}"; write refused.`,
      }
    }
    transmitted = matched.decision
  }
  return {
    ok: true,
    decision: transmitted ?? fallbackDecisionFromStandardKeys(resolvedInputs),
    hasDistinguishingField,
  }
}

function resolveSharedBindingDecision(
  policyLabel: string,
  explicitDecision: ApprovalGrantDecision | undefined,
  transmitted: ApprovalGrantDecision | undefined,
  hasDistinguishingField: boolean,
):
  | { readonly ok: true; readonly decision: ApprovalGrantDecision }
  | { readonly ok: false; readonly reason: string } {
  if (hasDistinguishingField && transmitted === undefined) {
    return {
      ok: false,
      reason: `Shared approve/reject binding for "${policyLabel}" requires an unambiguous Decision payload; write refused.`,
    }
  }
  const resolved = transmitted ?? explicitDecision
  return resolved !== undefined
    ? { ok: true, decision: resolved }
    : {
        ok: false,
        reason: `Shared approve/reject binding for "${policyLabel}" requires an explicit or unambiguous decision; write refused.`,
      }
}

function resolveAndVerifyApprovalDecision(
  governed: {
    readonly policyId: string
    readonly policy: ApprovalPolicySpec
    readonly decision: ApprovalGrantDecision
  },
  bindingKey: string,
  explicitDecision: ApprovalGrantDecision | undefined,
  resolvedInputs: Readonly<Record<string, unknown>>,
):
  | { readonly ok: true; readonly decision: ApprovalGrantDecision }
  | { readonly ok: false; readonly reason: string } {
  const { policy } = governed
  const detected = detectPolicyDistinguishingDecision(policy, resolvedInputs)
  if (!detected.ok) {
    return detected
  }
  const transmitted = detected.decision
  if (
    explicitDecision !== undefined &&
    transmitted !== undefined &&
    explicitDecision !== transmitted
  ) {
    return {
      ok: false,
      reason: `Approval decision "${explicitDecision}" contradicts transmitted payload decision "${transmitted}" for "${policy.label}"; write refused.`,
    }
  }
  if (policy.approveBinding === bindingKey && policy.rejectBinding === bindingKey) {
    return resolveSharedBindingDecision(
      policy.label,
      explicitDecision,
      transmitted,
      detected.hasDistinguishingField,
    )
  }
  if (
    (explicitDecision !== undefined && explicitDecision !== governed.decision) ||
    (transmitted !== undefined && transmitted !== governed.decision)
  ) {
    return {
      ok: false,
      reason: `Approval decision does not match binding role "${governed.decision}" for "${policy.label}"; write refused.`,
    }
  }
  return { ok: true, decision: governed.decision }
}

export function findGoverningApprovalPolicy(
  spec: StackSpec,
  bindingKey: string,
  explicitPolicyId?: string,
):
  | {
      readonly policyId: string
      readonly policy: ApprovalPolicySpec
      readonly decision: ApprovalGrantDecision
    }
  | undefined {
  const approvals = spec.approvals
  if (approvals === undefined) {
    return undefined
  }
  if (explicitPolicyId !== undefined) {
    const policy = approvals[explicitPolicyId]
    if (policy === undefined) {
      return undefined
    }
    const decision: ApprovalGrantDecision =
      policy.rejectBinding === bindingKey && policy.approveBinding !== bindingKey
        ? 'reject'
        : 'approve'
    return { policyId: explicitPolicyId, policy, decision }
  }
  for (const [policyId, policy] of Object.entries(approvals)) {
    if (policy.approveBinding === bindingKey) {
      return { policyId, policy, decision: 'approve' }
    }
    if (policy.rejectBinding === bindingKey) {
      return { policyId, policy, decision: 'reject' }
    }
  }
  return undefined
}

function isSelfApproval(approverUserId: string, requesterUserId: string | undefined): boolean {
  return (
    requesterUserId !== undefined &&
    approverUserId !== '' &&
    requesterUserId.toUpperCase() === approverUserId.toUpperCase()
  )
}

function formatApprovalDenial(
  policy: ApprovalPolicySpec,
  outcome: ApprovalDecisionOutcome,
): string {
  if (outcome.blockedReason !== undefined) {
    return outcome.blockedReason
  }
  const tier = outcome.requiredTier
  const roleName = typeof tier?.role === 'string' ? tier.role.trim() : ''
  if (roleName !== '') {
    return `Approval denied for "${policy.label}": requires role "${roleName}" (${tier?.label ?? ''}).`
  }
  return `Approval denied for "${policy.label}".`
}

function resolveDecisionReasonText(
  policy: ApprovalPolicySpec,
  ctx: EvalContext,
  explicit: string | undefined,
): string {
  if (explicit !== undefined) {
    return explicit.trim()
  }
  if (policy.reasonStateKey === undefined) {
    return ''
  }
  return evaluateText({ $state: policy.reasonStateKey }, ctx).trim()
}

function checkRejectionReasonRequired(
  policy: ApprovalPolicySpec,
  decision: ApprovalGrantDecision,
  ctx: EvalContext,
  explicitReason: string | undefined,
): string | undefined {
  if (decision !== 'reject' || policy.requireReasonOnReject === false) {
    return undefined
  }
  return resolveDecisionReasonText(policy, ctx, explicitReason) === ''
    ? `Rejection for "${policy.label}" requires a justification reason.`
    : undefined
}

/**
 * Policy Decision Point (PDP): evaluates tier authority, SOX separation of duties
 * (`approver !== requester`), and required rejection reason, then mints an opaque, single-use,
 * payload-hash-bound `ApprovalGrant`.
 */
function checkSodViolation(
  policy: ApprovalPolicySpec,
  approverUserId: string,
  requesterUserId: string | undefined,
): string | undefined {
  if (policy.requireRequesterForSod === true && requesterUserId === undefined) {
    return 'Separation of duties requires a non-empty requester identity; cannot verify approver differs from requester.'
  }
  if (isSelfApproval(approverUserId, requesterUserId)) {
    return 'Self-approval is blocked by separation of duties; a different authorized operator must approve.'
  }
  return undefined
}

export function evaluateAndMintApprovalGrant(options: {
  readonly policyId: string
  readonly policy: ApprovalPolicySpec
  readonly bindingKey: string
  readonly decision: ApprovalGrantDecision
  readonly payload: unknown
  readonly ctx: EvalContext
  readonly envelope: SessionExecutionEnvelope
  readonly amountOverride?: unknown
  readonly requesterUserId?: string | undefined
  readonly reason?: string | undefined
  readonly nowMs?: number | undefined
}): ApprovalGrantMintResult {
  const { policyId, policy, bindingKey, decision, payload, ctx, envelope } = options
  const approverUserId = envelope.userId.trim()
  const requesterUserId = options.requesterUserId?.trim() || undefined
  const sodErr = checkSodViolation(policy, approverUserId, requesterUserId)
  if (sodErr !== undefined) {
    return { ok: false, reason: sodErr }
  }
  const amountValue =
    options.amountOverride === undefined
      ? evaluateExpr(policy.amountExpr, ctx)
      : options.amountOverride
  const nowMs = options.nowMs ?? ctx.now?.getTime() ?? Date.now()
  const outcome = decideApproval({
    tiers: policy.tiers,
    amountValue,
    operatorRoles: collectStrictOperatorRoles(ctx),
    submittedAtMs: undefined,
    nowMs,
  })
  if (!outcome.authorized || outcome.requiredTier === undefined) {
    return { ok: false, reason: formatApprovalDenial(policy, outcome), decision: outcome }
  }
  const reasonErr = checkRejectionReasonRequired(policy, decision, ctx, options.reason)
  if (reasonErr !== undefined) {
    return { ok: false, reason: reasonErr, decision: outcome }
  }
  const grant = Object.freeze({
    policyId,
    tierId: outcome.requiredTier.id,
    bindingKey,
    decision,
    canonicalPayloadHash: computeApprovalPayloadHash(payload),
    amount: outcome.amount,
    approverUserId,
    ...(requesterUserId !== undefined ? { requesterUserId } : {}),
    envelopeIdentityKey: sessionEnvelopeIdentityKey(envelope),
    issuedAt: nowMs,
  }) as unknown as ApprovalGrant
  VALID_APPROVAL_GRANTS.add(grant)
  return { ok: true, grant, decision: outcome }
}

const DEFAULT_MAX_GRANT_AGE_MS = 5 * 60_000

function checkGrantContext(options: {
  readonly grant: ApprovalGrant
  readonly policyId: string
  readonly bindingKey: string
  readonly payload: unknown
  readonly envelope: SessionExecutionEnvelope
  readonly expectedDecision?: ApprovalGrantDecision | undefined
  readonly nowMs?: number | undefined
  readonly maxAgeMs?: number | undefined
}): string | undefined {
  const { grant, policyId, bindingKey, payload, envelope } = options
  if (grant.policyId !== policyId || grant.bindingKey !== bindingKey) {
    return 'Approval grant does not match this approval policy or binding.'
  }
  if (options.expectedDecision !== undefined && grant.decision !== options.expectedDecision) {
    return 'Approval grant decision does not match this action; re-authorize first.'
  }
  if (grant.approverUserId.trim().toUpperCase() !== envelope.userId.trim().toUpperCase()) {
    return 'Approval grant approver does not match the active operator; re-authorize first.'
  }
  const nowMs = options.nowMs ?? Date.now()
  const maxAgeMs = options.maxAgeMs ?? DEFAULT_MAX_GRANT_AGE_MS
  if (nowMs - grant.issuedAt > maxAgeMs || grant.issuedAt - nowMs > maxAgeMs) {
    return 'Approval grant expired before dispatch; re-authorize before sending.'
  }
  if (grant.canonicalPayloadHash !== computeApprovalPayloadHash(payload)) {
    return 'Payload changed after approval was granted; re-authorize before sending.'
  }
  if (grant.envelopeIdentityKey !== sessionEnvelopeIdentityKey(envelope)) {
    return 'Operator session context changed after approval was granted; re-authorize first.'
  }
  return undefined
}

/** Consumes a previously minted `ApprovalGrant`, verifying anti-forgery, single-use, payload hash, actor, expiry, and envelope identity. */
export function consumeApprovalGrant(options: {
  readonly grant: ApprovalGrant
  readonly policyId: string
  readonly bindingKey: string
  readonly payload: unknown
  readonly envelope: SessionExecutionEnvelope
  readonly expectedDecision?: ApprovalGrantDecision | undefined
  readonly nowMs?: number | undefined
  readonly maxAgeMs?: number | undefined
}): ApprovalPepResult {
  const { grant } = options
  if (!isApprovalGrant(grant)) {
    return { allowed: false, reason: 'Approval grant is forged or invalid; write refused.' }
  }
  if (CONSUMED_APPROVAL_GRANTS.has(grant)) {
    return {
      allowed: false,
      reason: 'Approval grant was already used; re-authorize before retrying.',
    }
  }
  const contextErr = checkGrantContext(options)
  if (contextErr !== undefined) {
    return { allowed: false, reason: contextErr }
  }
  CONSUMED_APPROVAL_GRANTS.add(grant)
  return { allowed: true, grant }
}

/**
 * Policy Enforcement Point (PEP) executed at the session/script/bulk mutation boundary BEFORE
 * claiming a durable journal record or touching any transport.
 */
export function enforceSessionApprovalPep(options: {
  readonly spec: StackSpec
  readonly bindingKey: string
  readonly resolvedInputs: Readonly<Record<string, unknown>>
  readonly ctx: EvalContext
  readonly envelope: SessionExecutionEnvelope
  readonly policyId?: string | undefined
  readonly amountOverride?: unknown
  readonly requesterOverride?: { readonly value: unknown } | undefined
  readonly decision?: ApprovalGrantDecision | undefined
  readonly requesterUserId?: string | undefined
  readonly reason?: string | undefined
  readonly grant?: ApprovalGrant | undefined
  readonly nowMs?: number | undefined
}): ApprovalPepResult {
  const governed = findGoverningApprovalPolicy(options.spec, options.bindingKey, options.policyId)
  if (governed === undefined) {
    return { allowed: true }
  }
  const decisionCheck = resolveAndVerifyApprovalDecision(
    governed,
    options.bindingKey,
    options.decision,
    options.resolvedInputs,
  )
  if (!decisionCheck.ok) {
    return { allowed: false, reason: decisionCheck.reason }
  }
  const expectedDecision = decisionCheck.decision
  if (options.grant !== undefined) {
    return consumeApprovalGrant({
      grant: options.grant,
      policyId: governed.policyId,
      bindingKey: options.bindingKey,
      expectedDecision,
      payload: options.resolvedInputs,
      envelope: options.envelope,
      nowMs: options.nowMs,
    })
  }
  const requesterUserId = resolveRequesterUserId(
    options.requesterUserId,
    governed.policy,
    options.ctx,
    options.resolvedInputs,
    options.requesterOverride,
  )
  const minted = evaluateAndMintApprovalGrant({
    policyId: governed.policyId,
    policy: governed.policy,
    bindingKey: options.bindingKey,
    decision: expectedDecision,
    payload: options.resolvedInputs,
    ctx: options.ctx,
    envelope: options.envelope,
    amountOverride: options.amountOverride,
    requesterUserId,
    reason: options.reason,
    nowMs: options.nowMs,
  })
  if (!minted.ok) {
    return { allowed: false, reason: minted.reason }
  }
  return consumeApprovalGrant({
    grant: minted.grant,
    policyId: governed.policyId,
    bindingKey: options.bindingKey,
    expectedDecision,
    payload: options.resolvedInputs,
    envelope: options.envelope,
    nowMs: options.nowMs,
  })
}

/** Shared fail-closed entitlement check returning an operator denial message or `undefined`. */
export function entitlementDeniedReasonForSpec(
  required: readonly string[] | undefined,
  entitlements: readonly string[] | undefined,
): string | undefined {
  if (required === undefined || required.length === 0) {
    return undefined
  }
  const granted = new Set(
    (entitlements ?? []).map((e) => e.trim().toUpperCase()).filter((e) => e !== '' && e !== '*ALL'),
  )
  const ok = required.some((r) => granted.has(r.trim().toUpperCase()))
  return ok
    ? undefined
    : `Your operator profile lacks the required workflow entitlement (${required.join(' or ')}) to submit updates in this Stack.`
}

/**
 * Epoch-aware entitlement gate used by `StackSession`: when a host-attested `EntitlementSnapshot`
 * is present, verifies `isEntitlementSnapshotCurrent` against the active `(scopeEpoch, identityKey)`
 * before accepting entitlements (failing closed on stale snapshots across re-auth or profile switch).
 */
export function entitlementDeniedReasonForContext(
  required: readonly string[] | undefined,
  context: {
    readonly entitlements?: readonly string[] | undefined
    readonly entitlementSnapshot?: EntitlementSnapshot | undefined
    readonly scopeEpoch?: number | undefined
  },
  user?: { readonly userId: string; readonly environment?: string | undefined },
): string | undefined {
  const snapshot = context.entitlementSnapshot
  if (snapshot !== undefined) {
    const expectedIdentityKey =
      user !== undefined
        ? `${user.userId.trim().toLowerCase()}|${(user.environment ?? '').trim().toLowerCase()}`
        : ''
    if (
      context.scopeEpoch === undefined ||
      !isEntitlementSnapshotCurrent(snapshot, context.scopeEpoch, expectedIdentityKey)
    ) {
      return 'Your operator entitlement snapshot is stale for the current session identity or epoch; refresh your session before submitting updates.'
    }
    return entitlementDeniedReasonForSpec(required, snapshot.entitlements)
  }
  return entitlementDeniedReasonForSpec(required, context.entitlements)
}
