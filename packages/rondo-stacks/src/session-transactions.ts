import {
  AttemptConflictError,
  attestAttempt,
  isBlockingStatus,
  type AttemptConflictErrorOptions,
  type ClaimedAttempt,
  type JournalRecord,
} from '@tamesystems/durable-effects'
import {
  isSensitiveFieldKey,
  JdeConfigurationError,
  redactDiagnosticValue,
  REDACTED_VALUE,
  redactInlineSecrets,
} from '@tamesystems/jde-wire'
import type { EnterpriseOne } from '@tamesystems/rondo-host'

import { enforceSessionApprovalPep, findGoverningApprovalPolicy } from './approval-pep.ts'
import { computeBlobContentId, releaseBlobOwnerBestEffort } from './blob-store.ts'
import {
  WriterMayBeLiveError,
  holdStackBulkLock,
  type MutationCheckpointToken,
  type StackRuntimeEnv,
} from './bulk-recovery.ts'
import { classifyThrown } from './classify.ts'
import { extractRowsForCompare } from './compare.ts'
import { evaluateExpr, evaluateText, formatDisplayValue, type EvalContext } from './eval.ts'
import {
  buildOfflineExecutionEnvelope,
  buildTransactionExecutionEnvelope,
  verifyOfflineExecutionEnvelope,
  verifySessionExecutionEnvelope,
  verifyTransactionExecutionEnvelope,
  type SessionExecutionEnvelope,
} from './execution-envelope.ts'
import { compileBindingWriteIntent, invokeMutation, invokeQuery } from './invoke-binding.ts'
import {
  createStackMutationJournalStore,
  createUniqueToken,
  getJournalIndexRecord,
} from './mutation-checkpoint-journal.ts'
import {
  JournalCorruptionError,
  findOutputRepairSubUnit,
  isJournalStepInFlight,
  journalRunEffectScope,
  stepRequiresOutputRepair,
  transactionBlobScopeKey,
  transactionPrintScopeKey,
  transactionStepScopeKey,
  transactionSubUnitScopeKey,
  type JournalBlobRef,
  type JournalRunRecord,
  type JournalStepRecord,
} from './mutation-journal.ts'
import {
  discardOfflineEntryAsync,
  enqueueOfflineMutationAsync,
  flushOfflineQueueAsync,
  requeueOfflineEntryAsync,
  type OfflineEntryCommandOptions,
  type OfflineQueueEntry,
  type OfflineSyncResult,
} from './offline-queue.ts'
import { prepareZplLabel } from './label-print.ts'
import { buildOrchestrationPayload } from './payload.ts'
import * as RP from './run-plan.ts'
import * as RS from './run-store.ts'
import type { EffectScope } from './scope-key.ts'
import type { SessionControllerHost, SessionWorkTicket } from './session-controller-host.ts'
import type { PreparedActionEnvelope } from './session-dispatch-gate.ts'
import { resolveInputs, summarizeInputs } from './session-helpers.ts'
import {
  buildDispatchedEffectCommitmentPair,
  buildSessionCurrentAuthority,
  buildSessionEffectCommitment,
  extractIntentCommitmentPayload,
  refreshApprovalPolicyContext,
  type ReviewedSessionAuthority,
} from './session-types.ts'
import {
  computeCanonicalDigest,
  getTrustedRunReview,
  recordTrustedRunReview,
  rehydrateAcceptedStepCommitment,
  verifyEffectCommitment,
  type EffectCommitment,
} from './effect-commitment.ts'
import type {
  BindingExpr,
  MutationBinding,
  QueryBinding,
  ReconcileBindingSpec,
  StackAction,
  StackSpec,
} from './spec.ts'
import { prepareForEachSubUnits } from './transaction-foreach.ts'
import {
  attachHookEffectCommitmentVerifier,
  executeJournalRun,
  prepareOrchestrationStepPayload,
  resolveBlobStore,
  stageTransactionBlobs,
  type TransactionExecutionHooks,
} from './transaction-runner.ts'

// Internal durable multi-step transactions (Sagas) & FIFO offline outbox controller.

function validateBlockingClaimToken(
  k: string,
  ex: JournalRecord<unknown, unknown> | null,
  rawId?: string,
  rawRev?: string,
) {
  const [attemptId, revision] = [rawId?.trim() ?? '', rawRev?.trim() ?? '']
  const meta = {
    scopeKey: k,
    expectedRevision: rawRev,
    ...(ex && {
      existingAttemptId: ex.attemptId,
      existingStatus: ex.status,
      actualRevision: ex.revision,
    }),
  }
  const why = ex === null ? 'missing' : `no longer blocking (${ex.status})`
  must(
    ex !== null && isBlockingStatus(ex.status),
    `Cannot reconcile transaction step "${k}": durable claim is ${why}.`,
    meta,
  )
  const ok = ex.attemptId === attemptId && ex.revision === revision && attemptId !== ''
  must(
    ok,
    'Cannot reconcile transaction step: displayed (scopeKey, attemptId, revision) token does not match the active durable claim.',
    meta,
  )
  return { attemptId, revision, status: ex.status }
}

async function reconcileStepScopeInJournalStore(options: {
  readonly scopeKey: string
  readonly attemptId?: string | undefined
  readonly revision?: string | undefined
  readonly verdict: 'confirmed' | 'absent'
  readonly onNonBlocking: 'conflict' | 'skip'
  readonly evidence?: unknown
  readonly message: string
  readonly env: StackRuntimeEnv
}): Promise<boolean> {
  const store = createStackMutationJournalStore(options.env)
  const existing = await store.read(options.scopeKey)
  if (
    (existing === null || !isBlockingStatus(existing.status)) &&
    options.onNonBlocking === 'skip'
  ) {
    return false
  }
  const { attemptId, revision, status } = validateBlockingClaimToken(
    options.scopeKey,
    existing,
    options.attemptId,
    options.revision,
  )
  const result = await attestAttempt({
    store,
    token: { scopeKey: options.scopeKey, attemptId, revision },
    verdict: status === 'quarantined' ? 'discard-quarantined' : options.verdict,
    evidence: options.verdict === 'confirmed' ? options.evidence : undefined,
    terminal: 'retain',
    message: options.message,
    allowBestEffortMutations: options.env.mutationDurability === 'accept-best-effort',
    clock: options.env.now,
    createId: () => createUniqueToken('txr-rev'),
  })
  if (result.verdict === 'retry-after') {
    throw new WriterMayBeLiveError(result.retryAfterMs)
  }
  return true
}

function findBlockingMediaBlobRef(
  run: JournalRunRecord,
  step: JournalStepRecord,
): JournalBlobRef | undefined {
  const stepBlobs = run.blobRefs.filter((ref) => ref.stepId === step.stepId && !ref.uploaded)
  if (stepBlobs.length === 0) {
    return undefined
  }
  if (step.scopeKey !== undefined) {
    const runScope = journalRunEffectScope(run)
    const byScope = stepBlobs.find(
      (ref) =>
        (ref.scopeKey ??
          transactionBlobScopeKey(
            runScope,
            run.runId,
            step.stepId,
            ref.attachmentIndex,
            ref.blobId,
          )) === step.scopeKey,
    )
    if (byScope !== undefined) {
      return byScope
    }
  }
  return (
    stepBlobs.find(
      (ref) =>
        ref.status === 'uncertain' ||
        (ref.status === 'pending' && typeof ref.attemptId === 'string' && ref.attemptId !== ''),
    ) ?? stepBlobs[0]
  )
}

async function reconcileSingleMediaBlobClaimAsync(
  run: JournalRunRecord,
  step: JournalStepRecord,
  ref: JournalBlobRef,
  verdict: 'confirmed' | 'absent',
  message: string,
  env: StackRuntimeEnv,
  onNonBlocking: 'conflict' | 'skip' = 'skip',
): Promise<void> {
  const blobScopeKey =
    ref.scopeKey ??
    transactionBlobScopeKey(
      journalRunEffectScope(run),
      run.runId,
      step.stepId,
      ref.attachmentIndex,
      ref.blobId,
    )
  const matchingStepToken = step.scopeKey === blobScopeKey
  await reconcileStepScopeInJournalStore({
    scopeKey: blobScopeKey,
    attemptId: ref.attemptId ?? (matchingStepToken ? step.attemptId : undefined),
    revision: ref.revision ?? (matchingStepToken ? step.revision : undefined),
    verdict,
    onNonBlocking,
    evidence: verdict === 'confirmed' ? { uploaded: true } : undefined,
    message,
    env,
  })
}

async function reconcileMediaStepClaimsAsync(
  run: JournalRunRecord,
  step: JournalStepRecord,
  verdict: 'confirmed' | 'absent',
  message: string,
  env: StackRuntimeEnv,
  singleBlobOnly: boolean,
): Promise<JournalBlobRef | undefined> {
  if (singleBlobOnly) {
    const target = findBlockingMediaBlobRef(run, step)
    if (target === undefined) {
      throw new AttemptConflictError(
        `Cannot reconcile Media Object upload step "${step.label}": no blocking upload claim found.`,
        { scopeKey: step.scopeKey ?? run.runId },
      )
    }
    await reconcileSingleMediaBlobClaimAsync(run, step, target, verdict, message, env, 'conflict')
    return target
  }
  for (const ref of run.blobRefs) {
    if (ref.stepId !== step.stepId || ref.uploaded) {
      continue
    }
    await reconcileSingleMediaBlobClaimAsync(run, step, ref, verdict, message, env, 'skip')
  }
  return undefined
}

const directStepScopeKey = (run: Run, step: Step) =>
  step.scopeKey ??
  (step.kind === 'printLabel'
    ? transactionPrintScopeKey(scopeOf(run), run.runId, step.stepId)
    : transactionStepScopeKey(scopeOf(run), run.runId, step.stepId))

async function reconcileStepClaimsAsync(
  run: JournalRunRecord,
  step: JournalStepRecord,
  verdict: 'confirmed' | 'absent',
  message: string,
  env: StackRuntimeEnv,
  singleMediaBlobOnly = false,
  ev?: unknown,
): Promise<JournalBlobRef | undefined> {
  const runScope = journalRunEffectScope(run)
  const onNonBlocking = singleMediaBlobOnly ? 'conflict' : 'skip'
  if (step.subUnits !== undefined) {
    let count = 0
    for (const unit of step.subUnits) {
      if (unit.status !== 'uncertain' && !isJournalStepInFlight(unit)) {
        continue
      }
      const scopeKey =
        unit.scopeKey ?? transactionSubUnitScopeKey(runScope, run.runId, step.stepId, unit.unitKey)
      const ok = await reconcileStepScopeInJournalStore({
        scopeKey,
        attemptId: unit.attemptId,
        revision: unit.revision,
        verdict,
        onNonBlocking,
        evidence: ev,
        message,
        env,
      })
      count += Number(ok)
    }
    const err = `Cannot reconcile step "${step.label}": no blocking sub-unit claim remains.`
    must(onNonBlocking === 'skip' || count > 0, err, { scopeKey: step.scopeKey ?? run.runId })
    return undefined
  }
  if (step.kind === 'mediaUpload') {
    return reconcileMediaStepClaimsAsync(run, step, verdict, message, env, singleMediaBlobOnly)
  }
  await reconcileStepScopeInJournalStore({
    scopeKey: directStepScopeKey(run, step),
    attemptId: step.attemptId,
    revision: step.revision,
    verdict,
    onNonBlocking,
    evidence: step.kind === 'printLabel' ? { printed: true } : ev,
    message,
    env,
  })
  return undefined
}

function extractStepAttemptPepContext(
  attempt: ClaimedAttempt,
  host: SessionControllerHost,
): {
  readonly resolvedInputs: Readonly<Record<string, unknown>>
  readonly stepOutputs: Readonly<Record<string, unknown>>
} {
  const rec = attempt.payload as {
    readonly runId?: unknown
    readonly inputs?: unknown
    readonly resolvedInputs?: unknown
  } | null
  const rawPayload = rec?.inputs ?? rec?.resolvedInputs
  const resolvedInputs =
    typeof rawPayload === 'object' && rawPayload !== null && !Array.isArray(rawPayload)
      ? (rawPayload as Readonly<Record<string, unknown>>)
      : {}
  const runId = typeof rec?.runId === 'string' ? rec.runId : undefined
  const stepOutputs =
    runId !== undefined
      ? (host.getJournalRuns().find((r) => r.runId === runId)?.stepOutputs ?? {})
      : {}
  return { resolvedInputs, stepOutputs }
}

function makeApprovalDeniedResult(message: string) {
  const error = new JdeConfigurationError(message, { domainCode: 'APPROVAL_DENIED' })
  return {
    kind: 'thrown' as const,
    mode: 'mutation' as const,
    error,
    thrown: classifyThrown(error),
  }
}

async function enforceStepApprovalAtDispatch(options: {
  readonly spec: StackSpec
  readonly binding: MutationBinding
  readonly attempt: ClaimedAttempt
  readonly host: SessionControllerHost
  readonly ticket: SessionWorkTicket
  readonly e1: EnterpriseOne
  readonly plan: RP.PersistedRunPlan
}) {
  const { spec, binding, attempt, host, ticket, e1, plan } = options
  const bindingEntry = Object.entries(spec.orchestrations).find(
    ([, candidate]) => candidate === binding,
  )
  const bindingKey = bindingEntry?.[0] ?? binding.name
  const governed = findGoverningApprovalPolicy(spec, bindingKey)
  if (governed === undefined) {
    return undefined
  }
  if (ticket.envelope === undefined) {
    return makeApprovalDeniedResult(
      `Approval policy "${governed.policyId}" requires an active execution envelope; write refused.`,
    )
  }
  const { resolvedInputs, stepOutputs } = extractStepAttemptPepContext(attempt, host)
  let evalCtx: EvalContext = RP.buildFrozenEvalContext(plan, stepOutputs, spec)
  if (governed.policy.refreshBeforeDecision !== undefined) {
    const refreshed = await refreshApprovalPolicyContext({
      e1,
      spec,
      bindingKey,
      actionInputs: undefined,
      currentResolvedInputs: resolvedInputs,
      hasCommitment: false,
      baseCtx: evalCtx,
      isCurrent: () => ticket.isCurrent(),
      onRefreshedState: (targetStateKey, value) => {
        ticket.commit(() => {
          host.setStateRecord({ ...host.getState(), [targetStateKey]: value })
        })
      },
    })
    if (!refreshed.ok) {
      return makeApprovalDeniedResult(refreshed.reason)
    }
    evalCtx = refreshed.ctx
  }
  const pep = enforceSessionApprovalPep({
    spec,
    bindingKey,
    resolvedInputs,
    ctx: evalCtx,
    envelope: ticket.envelope,
    nowMs: host.env.now(),
  })
  return pep.allowed ? undefined : makeApprovalDeniedResult(pep.reason)
}

function containsConfirmedTxAction(node: unknown, transactionId: string): boolean {
  if (Array.isArray(node)) {
    return node.some((item) => containsConfirmedTxAction(item, transactionId))
  }
  if (typeof node !== 'object' || node === null) {
    return false
  }
  const rec = node as Readonly<Record<string, unknown>>
  if (
    rec['type'] === 'runTransaction' &&
    rec['transactionId'] === transactionId &&
    rec['confirm'] === true
  ) {
    return true
  }
  return Object.values(rec).some((val) => containsConfirmedTxAction(val, transactionId))
}

function transactionSpecRequiresReview(
  spec: StackSpec,
  transactionId: string,
  tx: NonNullable<StackSpec['transactions']>[string],
): boolean {
  return (
    (tx.confirmMessage?.trim() ?? '') !== '' || containsConfirmedTxAction(spec.cards, transactionId)
  )
}

function hasRemainingMutatingStep(
  spec: StackSpec,
  tx: NonNullable<StackSpec['transactions']>[string],
  startStepIndex: number,
): boolean {
  return tx.steps.slice(Math.max(0, startStepIndex)).some((step) => {
    if (step.kind === 'mediaUpload' || step.kind === 'forEach' || step.kind === 'printLabel') {
      return true
    }
    return step.kind === 'orchestration' && spec.orchestrations[step.binding]?.mode === 'mutation'
  })
}

function hasTamperedStepCommitments(
  spec: StackSpec,
  tx: NonNullable<StackSpec['transactions']>[string],
  commitments: Readonly<Record<string, EffectCommitment>> | undefined,
  expectedDigests: Readonly<Record<string, string>>,
): boolean {
  return tx.steps.some((step) => {
    if (!isStaticCommittedMutationStep(spec, step)) {
      return false
    }
    const expectedDigest = expectedDigests[step.id]
    if (expectedDigest === undefined) {
      return false
    }
    const persisted = commitments?.[step.id]
    return persisted === undefined || persisted.digest !== expectedDigest
  })
}

function hasTamperedAcceptedRunReview(
  spec: StackSpec,
  tx: NonNullable<StackSpec['transactions']>[string],
  plan: RP.PersistedRunPlan,
  reconfirmed?: ReconfirmedRunReview,
): boolean {
  const accepted = getTrustedRunReview(plan.specId, plan.runId)
  if (accepted === undefined) {
    return false
  }
  if (computeCanonicalDigest(plan.frozenInputs) !== accepted.frozenInputsDigest) {
    return true
  }
  // A legacy/reloaded plan reconfirmed in this session keeps its original disk fields intact;
  // only compare persisted review fields against `accepted` for same-session original plans.
  if (accepted.isReconfirmation === true) {
    return false
  }
  const effectiveAuthority = reconfirmed?.reviewedAuthority ?? plan.reviewedAuthority
  if (
    accepted.reviewedAuthorityDigest !== undefined &&
    computeCanonicalDigest(effectiveAuthority) !== accepted.reviewedAuthorityDigest
  ) {
    return true
  }
  const effectiveCommitments = reconfirmed?.reviewedStepCommitments ?? plan.reviewedStepCommitments
  return hasTamperedStepCommitments(spec, tx, effectiveCommitments, accepted.stepCommitmentDigests)
}

function assertTrustedPlanReviewIntegrity(
  plan: RP.PersistedRunPlan,
  effectiveReviewedAuthority: ReviewedSessionAuthority | undefined,
): ReturnType<typeof getTrustedRunReview> {
  const trustedReview = getTrustedRunReview(plan.specId, plan.runId)
  if (trustedReview === undefined) {
    return undefined
  }
  if (computeCanonicalDigest(plan.frozenInputs) !== trustedReview.frozenInputsDigest) {
    throw new JdeConfigurationError(
      'Refusing write dispatch: persisted transaction inputs do not match the operator-reviewed plan; review and confirm again.',
      { domainCode: 'COMMITMENT_MISMATCH' },
    )
  }
  if (
    trustedReview.reviewedAuthorityDigest !== undefined &&
    computeCanonicalDigest(effectiveReviewedAuthority) !== trustedReview.reviewedAuthorityDigest
  ) {
    throw new JdeConfigurationError(
      'Refusing write dispatch: persisted review authority does not match the operator-reviewed plan; review and confirm again.',
      { domainCode: 'COMMITMENT_MISMATCH' },
    )
  }
  return trustedReview
}

function requiresReviewedStepCommitment(
  spec: StackSpec,
  transaction: NonNullable<StackSpec['transactions']>[string],
  plan: RP.PersistedRunPlan,
  trustedReview: ReturnType<typeof getTrustedRunReview>,
  effectiveReviewedAuthority: ReviewedSessionAuthority | undefined,
  effectiveReviewedStepCommitments: Readonly<Record<string, EffectCommitment>> | undefined,
): boolean {
  return (
    transactionSpecRequiresReview(spec, plan.transactionId, transaction) ||
    trustedReview !== undefined ||
    plan.reviewRequired === true ||
    effectiveReviewedAuthority !== undefined ||
    effectiveReviewedStepCommitments !== undefined
  )
}

interface ReconfirmedRunReview {
  readonly reviewedAuthority?: ReviewedSessionAuthority | undefined
  readonly reviewedStepCommitments?: Readonly<Record<string, EffectCommitment>> | undefined
  readonly commitment?: EffectCommitment | undefined
  readonly stepFacts: readonly { readonly key: string; readonly value: string }[]
}

function resolveForEachUnitsForCommitmentCheck(options: {
  readonly spec: StackSpec
  readonly plan: RP.PersistedRunPlan
  readonly run: JournalRunRecord
  readonly step: Extract<
    NonNullable<StackSpec['transactions']>[string]['steps'][number],
    { kind: 'forEach' }
  >
  readonly stepIndex: number
}): readonly { readonly unitKey: string }[] | undefined {
  const { spec, plan, run, step, stepIndex } = options
  const staged = run.steps[stepIndex]?.subUnits
  if (staged !== undefined) {
    return staged.filter((u) => u.status !== 'confirmed')
  }
  const binding = spec.orchestrations[step.binding]
  if (binding?.mode !== 'mutation') {
    return []
  }
  const ctx = RP.buildFrozenEvalContext(plan, run.stepOutputs, spec)
  const previewRun = { stepOutputs: run.stepOutputs } as unknown as JournalRunRecord
  const previewHooks = {
    getEvalContext: () => ctx,
    env: { now: () => 0 },
  } as unknown as TransactionExecutionHooks
  const prepared = prepareForEachSubUnits(step, binding, previewRun, previewHooks)
  return prepared.ok ? prepared.subUnits : undefined
}

function stepMissingAcceptedCommitment(options: {
  readonly spec: StackSpec
  readonly plan: RP.PersistedRunPlan
  readonly run: JournalRunRecord
  readonly step: NonNullable<StackSpec['transactions']>[string]['steps'][number]
  readonly stepIndex: number
}): boolean {
  const { spec, plan, run, step } = options
  if (!areStepDependenciesSatisfied(step, spec.derived, run.stepOutputs)) {
    return false
  }
  if (step.kind === 'orchestration') {
    if (spec.orchestrations[step.binding]?.mode !== 'mutation') {
      return false
    }
    return rehydrateAcceptedStepCommitment(plan.specId, plan.runId, step.id) === undefined
  }
  if (step.kind === 'printLabel') {
    return rehydrateAcceptedStepCommitment(plan.specId, plan.runId, step.id) === undefined
  }
  if (step.kind === 'mediaUpload') {
    const pendingBlobs = run.blobRefs.filter((ref) => ref.stepId === step.id && !ref.uploaded)
    return pendingBlobs.some(
      (ref) =>
        rehydrateAcceptedStepCommitment(
          plan.specId,
          plan.runId,
          `${step.id}\0blob:${ref.attachmentIndex}:${ref.blobId}`,
        ) === undefined,
    )
  }
  if (step.kind === 'forEach') {
    if (spec.orchestrations[step.binding]?.mode !== 'mutation') {
      return false
    }
    const units = resolveForEachUnitsForCommitmentCheck(
      options as {
        readonly spec: StackSpec
        readonly plan: RP.PersistedRunPlan
        readonly run: JournalRunRecord
        readonly step: Extract<
          NonNullable<StackSpec['transactions']>[string]['steps'][number],
          { kind: 'forEach' }
        >
        readonly stepIndex: number
      },
    )
    if (units === undefined) {
      return true
    }
    return units.some(
      (u) =>
        rehydrateAcceptedStepCommitment(
          plan.specId,
          plan.runId,
          `${step.id}\0unit:${u.unitKey}`,
        ) === undefined,
    )
  }
  return false
}

function planNeedsFreshSessionReview(
  spec: StackSpec,
  tx: NonNullable<StackSpec['transactions']>[string],
  plan: RP.PersistedRunPlan,
  run: JournalRunRecord,
  reconfirmed?: ReconfirmedRunReview,
): boolean {
  if (reconfirmed !== undefined) {
    return false
  }
  const startStepIndex = run.currentStepIndex
  const accepted = getTrustedRunReview(plan.specId, plan.runId)
  const requiresReview = requiresReviewedStepCommitment(
    spec,
    tx,
    plan,
    accepted,
    plan.reviewedAuthority,
    plan.reviewedStepCommitments,
  )
  if (!requiresReview || !hasRemainingMutatingStep(spec, tx, startStepIndex)) {
    return false
  }
  if (accepted === undefined) {
    return true
  }
  const start = Math.max(0, startStepIndex)
  for (let i = start; i < tx.steps.length; i += 1) {
    const step = tx.steps[i]
    if (
      step !== undefined &&
      stepMissingAcceptedCommitment({ spec, plan, run, step, stepIndex: i })
    ) {
      return true
    }
  }
  return false
}

function buildPlanReconfirmationPayload(
  host: SessionControllerHost,
  spec: StackSpec,
  plan: RP.PersistedRunPlan,
  tx: NonNullable<StackSpec['transactions']>[string],
  run?: JournalRunRecord,
): ReconfirmedRunReview {
  const frozenCtx = RP.buildFrozenEvalContext(plan, run?.stepOutputs ?? {}, spec)
  return buildTxReviewedConfirmPayloadForContext(host, spec, plan.transactionId, tx, frozenCtx, {
    plan,
    run,
  })
}

function promptReloadReviewConfirmation(options: {
  readonly host: SessionControllerHost
  readonly spec: StackSpec
  readonly plan: RP.PersistedRunPlan
  readonly tx: NonNullable<StackSpec['transactions']>[string]
  readonly run?: JournalRunRecord | undefined
  readonly title: string
  readonly message: string
  readonly onConfirmed: (reconfirmed: ReconfirmedRunReview) => Promise<void>
}): void {
  const preview = buildPlanReconfirmationPayload(
    options.host,
    options.spec,
    options.plan,
    options.tx,
    options.run,
  )
  options.host.promptConfirm({
    title: options.title,
    message: options.message,
    actionLabel: options.tx.confirmActionLabel?.trim() || options.tx.label,
    facts: preview.stepFacts,
    ...(preview.commitment !== undefined ? { commitment: preview.commitment } : {}),
    run: async () => {
      // Only record accepted run review AFTER operator confirms; dismissing never authorizes.
      recordTrustedRunReview({
        specId: options.plan.specId,
        runId: options.plan.runId,
        frozenInputs: options.plan.frozenInputs,
        reviewedAuthority: preview.reviewedAuthority,
        reviewedStepCommitments: preview.reviewedStepCommitments,
        isReconfirmation: true,
      })
      await options.onConfirmed(preview)
      return true
    },
    remaining: [],
  })
}

const STEP_REVIEW_REQUIRED_MESSAGE =
  'Review required before sending: operator confirmation is required for this resolved step effect; review and confirm before continuing.'

function isPausedAwaitingStepReview(run: JournalRunRecord | undefined): boolean {
  if (run?.status !== 'paused_failed') {
    return false
  }
  const activeStep = run.steps[run.currentStepIndex]
  return activeStep?.message?.startsWith(STEP_REVIEW_REQUIRED_MESSAGE) === true
}

function resolveVerifiedStepCommitment(options: {
  readonly spec: StackSpec
  readonly transaction: NonNullable<StackSpec['transactions']>[string]
  readonly plan: RP.PersistedRunPlan
  readonly commitmentKey: string | undefined
  readonly effectiveReviewedAuthority: ReviewedSessionAuthority | undefined
  readonly effectiveReviewedStepCommitments: Readonly<Record<string, EffectCommitment>> | undefined
}): EffectCommitment | undefined {
  const {
    spec,
    transaction,
    plan,
    commitmentKey,
    effectiveReviewedAuthority,
    effectiveReviewedStepCommitments,
  } = options
  const trustedReview = assertTrustedPlanReviewIntegrity(plan, effectiveReviewedAuthority)
  const rawReviewedCommitment =
    commitmentKey !== undefined ? effectiveReviewedStepCommitments?.[commitmentKey] : undefined
  const rehydrated =
    commitmentKey !== undefined
      ? rehydrateAcceptedStepCommitment(
          plan.specId,
          plan.runId,
          commitmentKey,
          rawReviewedCommitment,
        )
      : undefined
  const requiresReview = requiresReviewedStepCommitment(
    spec,
    transaction,
    plan,
    trustedReview,
    effectiveReviewedAuthority,
    effectiveReviewedStepCommitments,
  )
  if (!requiresReview) {
    return rehydrated ?? rawReviewedCommitment
  }
  if (trustedReview === undefined || rehydrated === undefined) {
    throw new JdeConfigurationError(STEP_REVIEW_REQUIRED_MESSAGE, {
      domainCode: 'COMMITMENT_MISMATCH',
    })
  }
  return rehydrated
}

function createHookEffectCommitmentVerifier(options: {
  readonly host: SessionControllerHost
  readonly ticket: SessionWorkTicket
  readonly spec: StackSpec
  readonly transaction: NonNullable<StackSpec['transactions']>[string]
  readonly e1: EnterpriseOne
  readonly plan: RP.PersistedRunPlan
  readonly effectiveReviewedAuthority: ReviewedSessionAuthority | undefined
  readonly effectiveReviewedStepCommitments: Readonly<Record<string, EffectCommitment>> | undefined
}) {
  const {
    host,
    ticket,
    spec,
    transaction,
    e1,
    plan,
    effectiveReviewedAuthority,
    effectiveReviewedStepCommitments,
  } = options
  return (check: {
    readonly commitmentKey: string
    readonly destination: string
    readonly canonicalPayload: unknown
  }) => {
    try {
      const commitment = resolveVerifiedStepCommitment({
        spec,
        transaction,
        plan,
        commitmentKey: check.commitmentKey,
        effectiveReviewedAuthority,
        effectiveReviewedStepCommitments,
      })
      if (commitment === undefined) {
        return { ok: true as const }
      }
      const roles = host.context().roles
      const fallbackRoles = e1.user.role ? [e1.user.role] : []
      const currentAuthority = buildSessionCurrentAuthority({
        spec,
        environment: e1.user.environment ?? '',
        targetIdentity: e1.targetIdentity ?? host.env.targetIdentity,
        userId: e1.user.userId,
        roles: roles !== undefined && roles.length > 0 ? roles : fallbackRoles,
        branchPlant: ticket.branchPlant,
        destination: check.destination,
        canonicalPayload: check.canonicalPayload,
      })
      verifyEffectCommitment(commitment, currentAuthority)
      return { ok: true as const }
    } catch (caught: unknown) {
      return {
        ok: false as const,
        reason: caught instanceof Error ? caught.message : String(caught),
      }
    }
  }
}

function buildTransactionHooks(
  host: SessionControllerHost,
  ticket: SessionWorkTicket,
  spec: StackSpec,
  transaction: NonNullable<StackSpec['transactions']>[string],
  e1: EnterpriseOne,
  plan: RP.PersistedRunPlan,
  reviewedAuthority?: ReviewedSessionAuthority,
  reviewedStepCommitments?: Readonly<Record<string, EffectCommitment>>,
) {
  const acceptedReview = getTrustedRunReview(plan.specId, plan.runId)
  const effectiveReviewedAuthority =
    reviewedAuthority ??
    (acceptedReview?.reviewedAuthority as ReviewedSessionAuthority | undefined) ??
    plan.reviewedAuthority
  const effectiveReviewedStepCommitments =
    reviewedStepCommitments ?? acceptedReview?.stepCommitments ?? plan.reviewedStepCommitments
  const blobStore = resolveBlobStore(host.env)
  const hooks: TransactionExecutionHooks = {
    spec,
    transaction,
    plan,
    e1,
    env: host.env,
    blobStore,
    beforeStepSend: () => ticket.isCurrent(),
    getActiveRuns: () => host.getJournalRuns(),
    getEvalContext: (steps: Readonly<Record<string, unknown>>) =>
      RP.buildFrozenEvalContext(plan, steps, spec),
    invokeQueryStep: (
      binding: QueryBinding,
      resolvedInputs: Readonly<Record<string, unknown>>,
      preparedPayload?: unknown,
    ) =>
      invokeQuery(e1, binding, resolvedInputs, {
        preparedPayload: preparedPayload as
          | ReturnType<typeof buildOrchestrationPayload>
          | undefined,
      }),
    authorizeMutationStep: (
      bindingKey: string,
      _binding: MutationBinding,
      resolvedInputs: Readonly<Record<string, unknown>>,
      stepOutputs: Readonly<Record<string, unknown>>,
    ) => {
      const governed = findGoverningApprovalPolicy(spec, bindingKey)
      if (governed === undefined) {
        return { allowed: true as const }
      }
      if (ticket.envelope === undefined) {
        return {
          allowed: false as const,
          reason: `Approval policy "${governed.policyId}" requires an active execution envelope; write refused.`,
        }
      }
      // Policies with `refreshBeforeDecision` must refresh authoritative JDE records in
      // `invokeMutationStep` before PEP evaluation so stale pre-refresh state never rejects early.
      if (governed.policy.refreshBeforeDecision !== undefined) {
        return { allowed: true as const }
      }
      return enforceSessionApprovalPep({
        spec,
        bindingKey,
        resolvedInputs,
        ctx: RP.buildFrozenEvalContext(plan, stepOutputs, spec),
        envelope: ticket.envelope,
        nowMs: host.env.now(),
      })
    },
    invokeMutationStep: async (binding: MutationBinding, attempt: ClaimedAttempt) => {
      const denied = await enforceStepApprovalAtDispatch({
        spec,
        binding,
        attempt,
        host,
        ticket,
        e1,
        plan,
      })
      if (denied !== undefined) {
        return denied
      }
      const attemptRec = attempt.payload as
        | { readonly stepId?: unknown; readonly unitKey?: unknown; readonly intent?: unknown }
        | undefined
      const stepId = typeof attemptRec?.stepId === 'string' ? attemptRec.stepId : undefined
      const unitKey = typeof attemptRec?.unitKey === 'string' ? attemptRec.unitKey : undefined
      const commitmentKey =
        stepId !== undefined && unitKey !== undefined ? `${stepId}\0unit:${unitKey}` : stepId
      const reviewedCommitment = resolveVerifiedStepCommitment({
        spec,
        transaction,
        plan,
        commitmentKey,
        effectiveReviewedAuthority,
        effectiveReviewedStepCommitments,
      })
      const { commitment, currentAuthority } = buildDispatchedEffectCommitmentPair({
        spec,
        e1,
        fallbackTargetIdentity: host.env.targetIdentity,
        roles: host.context().roles,
        branchPlant: ticket.branchPlant,
        destination: binding.name,
        title: binding.label,
        intent: attemptRec?.intent,
        now: host.env.now(),
        reviewedCommitment,
        reviewedAuthority: effectiveReviewedAuthority,
      })
      return host.withCloseGuard(true, () =>
        invokeMutation(e1, binding, attempt, {
          effectMode: host.env.effectMode,
          commitment,
          currentAuthority,
        }),
      )
    },
    onApplyTargetState: (stateKey: string, value: unknown) => {
      ticket.commit(() => {
        host.setStateRecord({ ...host.getState(), [stateKey]: value })
      })
    },
    onRunUpdated: (run: JournalRunRecord, activeRuns: readonly JournalRunRecord[]) => {
      ticket.commit(() => {
        if (run.steps.some((step) => step.kind === 'freshness' && step.status === 'confirmed')) {
          host.clearOfflineSnapshotGuard()
        }
        host.setJournalRuns(activeRuns)
        host.notify()
      })
    },
  }
  attachHookEffectCommitmentVerifier(
    hooks,
    createHookEffectCommitmentVerifier({
      host,
      ticket,
      spec,
      transaction,
      e1,
      plan,
      effectiveReviewedAuthority,
      effectiveReviewedStepCommitments,
    }),
  )
  return hooks
}

function reportJournalRunResult(host: SessionControllerHost, run: JournalRunRecord): void {
  if (run.status === 'completed') {
    host.setNotice({
      status: 'success',
      headline: `Completed ${run.label}`,
      guidance: `All ${run.steps.length} transaction steps succeeded in EnterpriseOne.`,
    })
    host.invalidateResources()
  } else if (run.status === 'paused_failed') {
    const step = run.steps[run.currentStepIndex]
    host.setNotice({
      status: 'failure',
      headline: `${run.label} paused at step ${run.currentStepIndex + 1}`,
      guidance:
        step?.message ??
        'Correct inputs and click Resume to continue without re-running earlier steps.',
    })
  } else if (run.status === 'paused_unconfirmed') {
    const step = run.steps[run.currentStepIndex]
    host.setNotice({
      status: 'unknown',
      headline: `${run.label} has an unconfirmed step`,
      guidance: step?.message ?? 'Verify in JD Edwards before confirming or retrying this step.',
    })
  }
}

function isOfflineForTransaction(forceOfflineQueue: boolean | undefined): boolean {
  if (forceOfflineQueue === true) {
    return true
  }
  return typeof navigator !== 'undefined' && navigator.onLine === false
}

export interface JournalCommandOptions {
  readonly expectedToken?: MutationCheckpointToken | undefined
  readonly expectedEnvelope?: SessionExecutionEnvelope | undefined
  readonly verdict?: 'confirmed' | 'absent' | 'discard-quarantined' | undefined
}

type Run = JournalRunRecord
type Step = JournalStepRecord
type Plan = RP.PersistedRunPlan
const scopeOf = journalRunEffectScope
const isLive = (r: Run) => r.status !== 'completed' && r.status !== 'discarded'
function must(ok: unknown, msg: string, opts: AttemptConflictErrorOptions): asserts ok {
  if (!ok) {
    throw new AttemptConflictError(msg, opts)
  }
}
async function projectSnap(x: Run, env: StackRuntimeEnv, pause?: boolean) {
  const { runs, plans } = await RS.projectScopeRunsAsync(scopeOf(x), env, 'live')
  const [f, plan] = [runs.find((e) => e.runId === x.runId) ?? x, plans[x.runId]]
  must(plan, `Transaction run "${x.runId}" does not exist.`, { scopeKey: x.runId })
  const run = pause ? { ...f, status: 'paused_failed' as const } : f
  const activeRuns = runs.filter(isLive).map((e) => (e.runId === run.runId ? run : e))
  return { plan, run, activeRuns }
}
async function commitRun(x: Run, n: 'running' | 'paused_failed', e: StackRuntimeEnv, rej?: string) {
  const [s, id] = [scopeOf(x), x.steps[x.currentStepIndex]?.stepId ?? x.steps[0]?.stepId]
  const rec = { status: 'rejected' as const, message: rej }
  await (n === 'running'
    ? RS.resumeRunHeadAsync(s, x.runId, e)
    : id && rej !== undefined && RS.recordLocalStepOutcomeAsync(s, x.runId, id, rec, e))
  return projectSnap(x, e, n === 'paused_failed')
}
function attestEv(plan: Plan, step: Step | undefined, v: 'confirmed' | 'absent', out: unknown) {
  const p = step && v === 'confirmed' ? plan.steps.find((e) => e.stepId === step.stepId) : undefined
  if (!p || !step) {
    return undefined
  }
  const sid = step.kind === 'forEach' ? extractRepairedServerId(out) : undefined
  const fe = sid ? { serverId: sid } : { ...(p.requiresServerId && { requiresServerId: true }) }
  const noOut = p.requiresStepOutput ? undefined : {}
  const or = out !== undefined ? { stepOutput: out } : noOut
  return step.kind === 'forEach' ? fe : or
}

type PlanAdoptionState = 'not-attempted' | 'attempted' | 'committed' | 'proven-not-adopted'
const isPlanSafeToRelease = (s: PlanAdoptionState) =>
  s === 'not-attempted' || s === 'proven-not-adopted'

async function isPlanAbsentAfterWriteError(plan: Plan, env: StackRuntimeEnv, caught: unknown) {
  const k = RP.runPlanScopeKey(scopeOf(plan), plan.runId)
  if (caught instanceof JournalCorruptionError) {
    return true
  }
  let absent = false
  try {
    absent = (await getJournalIndexRecord(createStackMutationJournalStore(env), k)) === null
  } catch {
    absent = false
  }
  return absent
}

async function commitNewPlanAsync(
  plan: Plan,
  env: StackRuntimeEnv,
  adoption: { state: PlanAdoptionState },
) {
  adoption.state = 'attempted'
  try {
    await RS.persistNewRunPlanAsync(plan, env)
    adoption.state = 'committed'
  } catch (caught: unknown) {
    adoption.state = (await isPlanAbsentAfterWriteError(plan, env, caught))
      ? 'proven-not-adopted'
      : 'attempted'
    throw caught
  }
  const loaded = await RS.projectScopeRunsAsync(scopeOf(plan), env, 'live')
  const run = loaded.runs.find((e) => e.runId === plan.runId)
  must(run, `Persisted run plan "${plan.runId}" could not be projected.`, { scopeKey: plan.runId })
  return { run, activeRuns: loaded.runs.filter(isLive) }
}

async function queueTransactionOffline(
  host: SessionControllerHost,
  transactionId: string,
  runId: string,
  blobRefs: readonly JournalBlobRef[],
  adoption: { state: PlanAdoptionState },
  reviewedAuthority?: ReviewedSessionAuthority,
  reviewedStepCommitments?: Readonly<Record<string, EffectCommitment>>,
): Promise<JournalRunRecord | undefined> {
  return host.runWork('reconcile', async (ticket) => {
    const { spec, envelope } = ticket
    const tx = spec.transactions?.[transactionId]
    if (tx === undefined) {
      return undefined
    }
    const executionEnvelope = buildTransactionExecutionEnvelope({
      envelope,
      spec,
      transactionId,
      transaction: tx,
    })
    const queued = RP.buildPersistedRunPlan({
      runId,
      spec,
      evalContext: host.context(),
      branchPlant: ticket.branchPlant,
      executionEnvelope,
      transactionId,
      transaction: tx,
      blobRefs,
      reviewedAuthority,
      reviewedStepCommitments,
      initialStatus: 'queued',
      now: host.env.now(),
    })
    const committed = await commitNewPlanAsync(queued, host.env, adoption)
    ticket.commit(() => {
      host.setJournalRuns(committed.activeRuns)
      host.setNotice({
        status: 'success',
        headline: `Queued ${tx.label} offline`,
        guidance: `Saved ${tx.steps.length} step(s) and ${blobRefs.length} attachment(s) locally for sync when back online.`,
      })
      host.notify()
    })
    return committed.run
  })
}

async function executeTransactionNow(
  host: SessionControllerHost,
  transactionId: string,
  runId: string,
  blobRefs: readonly JournalBlobRef[],
  adoption: { state: PlanAdoptionState },
  reviewedAuthority?: ReviewedSessionAuthority,
  reviewedStepCommitments?: Readonly<Record<string, EffectCommitment>>,
): Promise<JournalRunRecord | undefined> {
  return host.runWork('work', async (ticket) => {
    const { spec, e1, envelope } = ticket
    const tx = spec.transactions?.[transactionId]
    if (tx === undefined) {
      return undefined
    }
    const executionEnvelope = buildTransactionExecutionEnvelope({
      envelope,
      spec,
      transactionId,
      transaction: tx,
    })
    const initial = RP.buildPersistedRunPlan({
      runId,
      spec,
      evalContext: host.context(),
      branchPlant: ticket.branchPlant,
      executionEnvelope,
      transactionId,
      transaction: tx,
      blobRefs,
      reviewedAuthority,
      reviewedStepCommitments,
      initialStatus: 'running',
      now: host.env.now(),
    })
    const { run, activeRuns } = await commitNewPlanAsync(initial, host.env, adoption)
    ticket.commit(() => host.setJournalRuns(activeRuns))
    const finalRun = await executeJournalRun(
      run,
      buildTransactionHooks(
        host,
        ticket,
        spec,
        tx,
        e1,
        initial,
        reviewedAuthority,
        reviewedStepCommitments,
      ),
    )
    ticket.commit(() => {
      reportJournalRunResult(host, finalRun)
      host.notify()
    })
    return finalRun
  })
}

async function awaitHydrationAndPreflightGate(
  host: SessionControllerHost,
  options: Parameters<SessionControllerHost['preflightMutationGate']>[0] & {
    readonly prepared?: PreparedActionEnvelope<unknown>
  },
): Promise<boolean> {
  await host.awaitHydration()
  const stale = options.prepared && !host.isPreparedEnvelopeFresh?.(options.prepared)
  if (host.isDisposed() || stale) {
    return false
  }
  return host.preflightMutationGate(options)
}

function resolveTransactionTarget(
  host: SessionControllerHost,
  transactionId: string,
): NonNullable<StackSpec['transactions']>[string] | undefined {
  const spec = host.getSpec()
  const e1 = host.getEnterpriseOne()
  const tx = spec?.transactions?.[transactionId]
  if (host.isDisposed() || spec === undefined || e1 === undefined || tx === undefined) {
    return undefined
  }
  return tx
}

async function releaseStagedBlobOwners(
  blobStore: ReturnType<typeof resolveBlobStore>,
  runId: string,
  blobRefs: readonly JournalBlobRef[],
): Promise<void> {
  for (const ref of blobRefs) {
    await releaseBlobOwnerBestEffort(blobStore, ref.blobId, {
      runId,
      stepId: ref.stepId,
      attachmentIndex: ref.attachmentIndex,
    })
  }
}

async function runWithStagedBlobs(
  blobStore: ReturnType<typeof resolveBlobStore>,
  runId: string,
  blobRefs: readonly JournalBlobRef[],
  fn: (adoption: { state: PlanAdoptionState }) => Promise<JournalRunRecord | undefined>,
): Promise<JournalRunRecord | undefined> {
  const adoption: { state: PlanAdoptionState } = { state: 'not-attempted' }
  try {
    const result = await fn(adoption)
    if (result === undefined && isPlanSafeToRelease(adoption.state)) {
      await releaseStagedBlobOwners(blobStore, runId, blobRefs)
    }
    return result
  } catch (caught: unknown) {
    if (isPlanSafeToRelease(adoption.state)) {
      await releaseStagedBlobOwners(blobStore, runId, blobRefs)
    }
    throw caught
  }
}

function promptDirectTransactionConfirm(
  host: SessionControllerHost,
  spec: StackSpec,
  transactionId: string,
  tx: NonNullable<StackSpec['transactions']>[string],
  forceOfflineQueue?: boolean,
): void {
  promptTxConfirmation({
    host,
    spec,
    action: { type: 'runTransaction', transactionId, confirm: true },
    tx,
    remaining: [],
    executeNow: async (reviewedAuthority, reviewedStepCommitments) => {
      const res = await runSessionTransaction(host, transactionId, {
        forceOfflineQueue,
        reviewedAuthority,
        reviewedStepCommitments,
      })
      return res?.status === 'completed' || res?.status === 'queued'
    },
  })
}

function maybePromptDirectTransactionConfirm(
  host: SessionControllerHost,
  transactionId: string,
  tx: NonNullable<StackSpec['transactions']>[string],
  options?: {
    readonly forceOfflineQueue?: boolean | undefined
    readonly reviewedAuthority?: ReviewedSessionAuthority | undefined
    readonly reviewedStepCommitments?: Readonly<Record<string, EffectCommitment>> | undefined
  },
): boolean {
  if (options?.reviewedAuthority !== undefined || options?.reviewedStepCommitments !== undefined) {
    return false
  }
  const spec = host.getSpec()
  if (spec === undefined || !transactionSpecRequiresReview(spec, transactionId, tx)) {
    return false
  }
  promptDirectTransactionConfirm(host, spec, transactionId, tx, options?.forceOfflineQueue)
  return true
}

export async function runSessionTransaction(
  host: SessionControllerHost,
  transactionId: string,
  options?: {
    readonly forceOfflineQueue?: boolean | undefined
    readonly reviewedAuthority?: ReviewedSessionAuthority | undefined
    readonly reviewedStepCommitments?: Readonly<Record<string, EffectCommitment>> | undefined
  },
): Promise<JournalRunRecord | undefined> {
  const tx = resolveTransactionTarget(host, transactionId)
  if (tx === undefined || maybePromptDirectTransactionConfirm(host, transactionId, tx, options)) {
    return undefined
  }
  const prepared = host.prepareAction?.(transactionId, transactionId)
  if (!prepared) {
    return undefined
  }
  const runId = createUniqueToken('tx')
  const blobStore = resolveBlobStore(host.env)
  const blobRefs = await stageTransactionBlobs(tx, host.getState(), blobStore, runId)
  if (host.isPreparedEnvelopeFresh?.(prepared) !== true) {
    await releaseStagedBlobOwners(blobStore, runId, blobRefs)
    return undefined
  }
  if (isOfflineForTransaction(options?.forceOfflineQueue) && tx.offlineQueueable === true) {
    return runWithStagedBlobs(blobStore, runId, blobRefs, (adoption) =>
      queueTransactionOffline(
        host,
        transactionId,
        runId,
        blobRefs,
        adoption,
        options?.reviewedAuthority,
        options?.reviewedStepCommitments,
      ),
    )
  }
  const allowed = await awaitHydrationAndPreflightGate(host, {
    label: tx.label,
    orchestration: transactionId,
    mode: 'mutation',
    allowSnapshotFreshnessStep: tx.steps[0]?.kind === 'freshness',
    prepared,
  })
  if (!allowed) {
    await releaseStagedBlobOwners(blobStore, runId, blobRefs)
    return undefined
  }
  return runWithStagedBlobs(blobStore, runId, blobRefs, (adoption) =>
    executeTransactionNow(
      host,
      transactionId,
      runId,
      blobRefs,
      adoption,
      options?.reviewedAuthority,
      options?.reviewedStepCommitments,
    ),
  )
}

function hasAnyBlockingStep(run: JournalRunRecord): boolean {
  return run.steps.some(
    (step) =>
      isJournalStepInFlight(step) ||
      step.status === 'uncertain' ||
      step.subUnits?.some((u) => isJournalStepInFlight(u) || u.status === 'uncertain') === true,
  )
}

function findResumableRun(
  host: SessionControllerHost,
  runId: string,
  requiredStatus: 'paused_failed' | 'paused_unconfirmed',
) {
  const spec = host.getSpec()
  const e1 = host.getEnterpriseOne()
  const run = host.getJournalRuns().find((entry) => entry.runId === runId)
  const tx = run !== undefined ? spec?.transactions?.[run.transactionId] : undefined
  if (
    host.isDisposed() ||
    spec === undefined ||
    e1 === undefined ||
    run === undefined ||
    tx === undefined ||
    run.status !== requiredStatus
  ) {
    return undefined
  }
  return { spec, e1, run, tx }
}

async function verifyResumablePlanAndExecute(options: {
  readonly host: SessionControllerHost
  readonly ticket: SessionWorkTicket
  readonly run: JournalRunRecord
  readonly tx: NonNullable<StackSpec['transactions']>[string]
  readonly reconfirmed?: ReconfirmedRunReview | undefined
}): Promise<JournalRunRecord | undefined> {
  const { host, ticket, run, tx, reconfirmed } = options
  const { spec, e1 } = ticket
  const snap = await projectSnap(run, host.env)
  if (
    !RP.verifyPersistedPlanStepsMatchSpec(snap.plan, spec) ||
    hasTamperedAcceptedRunReview(spec, tx, snap.plan, reconfirmed)
  ) {
    const msg = `Paused transaction (not-sent): persisted transaction plan for "${run.transactionId}" does not match the operator-reviewed Stack definition.`
    ticket.commit(() => {
      host.setNotice({
        status: 'failure',
        headline: `Could not resume ${run.label}`,
        guidance: msg,
      })
      host.notify()
    })
    return undefined
  }
  if (planNeedsFreshSessionReview(spec, tx, snap.plan, run, reconfirmed)) {
    ticket.commit(() => {
      promptReloadReviewConfirmation({
        host,
        spec,
        plan: snap.plan,
        tx,
        run,
        title: `Confirm Resume: ${tx.label}`,
        message:
          tx.confirmMessage?.trim() ||
          `Review the saved inputs and confirm before resuming ${tx.label} in JD Edwards.`,
        onConfirmed: async (confirmed) => {
          await resumeSessionJournalRun(host, run.runId, confirmed)
        },
      })
    })
    return undefined
  }
  const committed = await commitRun(run, 'running', host.env)
  ticket.commit(() => {
    host.setJournalRuns(committed.activeRuns)
  })
  const finalRun = await executeJournalRun(
    committed.run,
    buildTransactionHooks(
      host,
      ticket,
      spec,
      tx,
      e1,
      committed.plan,
      reconfirmed?.reviewedAuthority,
      reconfirmed?.reviewedStepCommitments,
    ),
  )
  ticket.commit(() => {
    reportJournalRunResult(host, finalRun)
    host.notify()
  })
  return finalRun
}

export async function resumeSessionJournalRun(
  host: SessionControllerHost,
  runId: string,
  reconfirmed?: ReconfirmedRunReview,
): Promise<JournalRunRecord | undefined> {
  const target = findResumableRun(host, runId, 'paused_failed')
  if (target === undefined || hasAnyBlockingStep(target.run)) {
    return undefined
  }
  const nextStep = target.tx.steps[target.run.currentStepIndex]
  if (
    !(await awaitHydrationAndPreflightGate(host, {
      label: target.tx.label,
      orchestration: target.run.transactionId,
      mode: 'mutation',
      allowSnapshotFreshnessStep: nextStep?.kind === 'freshness',
    }))
  ) {
    return undefined
  }
  return host.runWork('work', async (ticket) => {
    const { spec, envelope: currentEnvelope } = ticket
    const run = host.getJournalRuns().find((entry) => entry.runId === runId)
    const tx = run !== undefined ? spec.transactions?.[run.transactionId] : undefined
    if (run === undefined || tx === undefined || run.status !== 'paused_failed') {
      return undefined
    }
    const envelopeCheck = verifyTransactionExecutionEnvelope({
      persisted: run.executionEnvelope,
      transactionId: run.transactionId,
      spec,
      currentEnvelope,
    })
    if (!envelopeCheck.ok) {
      ticket.commit(() => {
        host.recordActivity({
          orchestration: run.transactionId,
          label: `Transaction resume: ${run.label}`,
          mode: 'mutation',
          status: 'failure',
          durationMs: 0,
          message: envelopeCheck.message,
          inputsSummary: '(blocked: execution envelope mismatch)',
        })
        host.setNotice({
          status: 'failure',
          headline: `Could not resume ${run.label}`,
          guidance: envelopeCheck.message,
        })
        host.notify()
      })
      return undefined
    }
    try {
      return await verifyResumablePlanAndExecute({ host, ticket, run, tx, reconfirmed })
    } catch (caught: unknown) {
      const detail = caught instanceof Error ? caught.message : String(caught)
      ticket.commit(() => {
        host.setNotice({
          status: 'failure',
          headline: `Could not resume ${run.label}`,
          guidance: detail,
        })
        host.notify()
      })
      return undefined
    }
  })
}

async function continueResolvedJournalRun(
  host: SessionControllerHost,
  ticket: SessionWorkTicket,
  committedRun: JournalRunRecord,
  plan: Plan,
  spec: StackSpec,
  tx: NonNullable<StackSpec['transactions']>[string],
  e1: EnterpriseOne,
): Promise<JournalRunRecord> {
  if (committedRun.status === 'paused_unconfirmed') {
    ticket.commit(() => (reportJournalRunResult(host, committedRun), host.notify()))
    return committedRun
  }
  const nextStep = tx.steps[committedRun.currentStepIndex]
  if (committedRun.currentStepIndex < tx.steps.length) {
    const envelopeCheck = verifyTransactionExecutionEnvelope({
      persisted: committedRun.executionEnvelope,
      transactionId: committedRun.transactionId,
      spec,
      currentEnvelope: ticket.envelope,
    })
    const stepsMatch =
      RP.verifyPersistedPlanStepsMatchSpec(plan, spec) &&
      !hasTamperedAcceptedRunReview(spec, tx, plan)
    if (!envelopeCheck.ok || !stepsMatch) {
      const msg = envelopeCheck.ok
        ? `Paused transaction (not-sent): persisted transaction plan for "${committedRun.transactionId}" does not match the operator-reviewed Stack definition.`
        : envelopeCheck.message
      const paused = await commitRun(committedRun, 'paused_failed', host.env, msg)
      ticket.commit(() => {
        host.setJournalRuns(paused.activeRuns)
        host.setNotice({
          status: 'failure',
          headline: `Paused ${committedRun.label}`,
          guidance: msg,
        })
        host.notify()
      })
      return paused.run
    }
    if (planNeedsFreshSessionReview(spec, tx, plan, committedRun)) {
      const msg =
        'Review confirmation expired across session reload; review and confirm before continuing remaining steps.'
      const paused = await commitRun(committedRun, 'paused_failed', host.env, msg)
      ticket.commit(() => {
        host.setJournalRuns(paused.activeRuns)
        promptReloadReviewConfirmation({
          host,
          spec,
          plan,
          tx,
          run: committedRun,
          title: `Confirm Continuation: ${tx.label}`,
          message: tx.confirmMessage?.trim() || msg,
          onConfirmed: async (confirmed) => {
            await resumeSessionJournalRun(host, committedRun.runId, confirmed)
          },
        })
      })
      return paused.run
    }
  }
  if (
    committedRun.currentStepIndex < tx.steps.length &&
    !host.preflightMutationGate({
      label: tx.label,
      orchestration: committedRun.transactionId,
      mode: 'mutation',
      allowSnapshotFreshnessStep: nextStep?.kind === 'freshness',
    })
  ) {
    const paused = await commitRun(committedRun, 'paused_failed', host.env)
    ticket.commit(() => {
      host.setJournalRuns(paused.activeRuns)
      host.notify()
    })
    return paused.run
  }
  const finalRun = await executeJournalRun(
    committedRun,
    buildTransactionHooks(host, ticket, spec, tx, e1, plan),
  )
  ticket.commit(() => {
    reportJournalRunResult(host, finalRun)
    host.notify()
  })
  return finalRun
}

function verifyJournalReconcileEnvelopes(options: {
  readonly run: JournalRunRecord
  readonly resolution: 'confirmed-succeeded' | 'explicit-retry'
  readonly spec: StackSpec
  readonly currentEnvelope: SessionExecutionEnvelope
  readonly expectedEnvelope?: SessionExecutionEnvelope | undefined
}): { readonly ok: true } | { readonly ok: false; readonly message: string } {
  const { run, resolution, spec, currentEnvelope, expectedEnvelope } = options
  if (expectedEnvelope !== undefined) {
    const expectedCheck = verifySessionExecutionEnvelope({
      persisted: expectedEnvelope,
      currentEnvelope,
      noun: 'transaction reconciliation',
    })
    if (!expectedCheck.ok) {
      return expectedCheck
    }
  }
  const sessionCheck = verifySessionExecutionEnvelope({
    persisted: run.executionEnvelope,
    currentEnvelope,
    noun: 'transaction reconciliation',
  })
  if (!sessionCheck.ok) {
    return sessionCheck
  }
  if (resolution === 'explicit-retry') {
    return verifyTransactionExecutionEnvelope({
      persisted: run.executionEnvelope,
      transactionId: run.transactionId,
      spec,
      currentEnvelope,
    })
  }
  return { ok: true }
}

function toCheckpointToken(
  scopeKey: string | undefined,
  attemptId: string | undefined,
  revision: string | undefined,
): MutationCheckpointToken | undefined {
  if (scopeKey && attemptId && revision) {
    return { scopeKey, attemptId, revision }
  }
  return undefined
}

function readSubUnitToken(step: JournalStepRecord): MutationCheckpointToken | undefined {
  const repairUnit = findOutputRepairSubUnit(step)
  if (repairUnit !== undefined) {
    return toCheckpointToken(repairUnit.scopeKey, repairUnit.attemptId, repairUnit.revision)
  }
  const blocking = step.subUnits?.find(
    (unit) => unit.status === 'uncertain' || isJournalStepInFlight(unit),
  )
  return toCheckpointToken(blocking?.scopeKey, blocking?.attemptId, blocking?.revision)
}

export function journalRunTokenOf(run: JournalRunRecord): MutationCheckpointToken | undefined {
  const step = run.steps[run.currentStepIndex]
  if (step === undefined) {
    return undefined
  }
  const unitToken = readSubUnitToken(step)
  if (unitToken !== undefined) {
    return unitToken
  }
  if (step.kind === 'mediaUpload') {
    const blob = findBlockingMediaBlobRef(run, step)
    return toCheckpointToken(
      blob?.scopeKey ?? step.scopeKey,
      blob?.attemptId ?? step.attemptId,
      blob?.revision ?? step.revision,
    )
  }
  return toCheckpointToken(step.scopeKey, step.attemptId, step.revision)
}

function assertExpectedStepTokenMatches(
  run: JournalRunRecord,
  expectedToken: MutationCheckpointToken | undefined,
): void {
  const actual = journalRunTokenOf(run)
  if (expectedToken === actual) {
    return
  }
  if (
    expectedToken === undefined ||
    actual === undefined ||
    actual.scopeKey !== expectedToken.scopeKey ||
    actual.attemptId !== expectedToken.attemptId ||
    actual.revision !== expectedToken.revision
  ) {
    throw new AttemptConflictError(
      `Cannot reconcile transaction "${run.runId}": displayed claim token does not match the active step receipt.`,
      {
        scopeKey: (actual ?? expectedToken)?.scopeKey,
        existingAttemptId: actual?.attemptId,
        expectedRevision: expectedToken?.revision,
        actualRevision: actual?.revision,
      },
    )
  }
}

function extractRepairedServerId(confirmedOutput: unknown): string | undefined {
  if (typeof confirmedOutput === 'string') {
    return confirmedOutput.trim() || undefined
  }
  if (
    typeof confirmedOutput === 'object' &&
    confirmedOutput !== null &&
    !Array.isArray(confirmedOutput) &&
    typeof (confirmedOutput as Record<string, unknown>)['serverId'] === 'string'
  ) {
    return ((confirmedOutput as Record<string, unknown>)['serverId'] as string).trim() || undefined
  }
  return undefined
}

async function repairOutput(run: Run, step: Step, out: unknown, env: StackRuntimeEnv) {
  const u = findOutputRepairSubUnit(step)
  const opt = { scopeKey: (u ?? step).scopeKey ?? run.runId }
  const [sub, want, sid] = u
    ? [`unit "${u.unitKey}"`, 'a non-empty JD Edwards serverId', extractRepairedServerId(out)]
    : [`step "${step.label}"`, 'the confirmed step output', undefined]
  must(u ? sid : out !== undefined, `Cannot repair confirmed ${sub}: provide ${want}.`, opt)
  const token = journalRunTokenOf(run)
  must(token, `Cannot repair confirmed ${sub} without an immutable receipt token.`, opt)
  const o = u
    ? { kind: 'missing-server-id' as const, unitKey: u.unitKey, repairedServerId: sid }
    : { kind: 'missing-step-output' as const, repairedOutput: out }
  const req = { scope: scopeOf(run), runId: run.runId, stepId: step.stepId, ...o, token, env }
  return (await RS.recordOutputRepairAsync(req), projectSnap(run, env))
}

async function runUnconfirmedResolutionWork(options: {
  readonly host: SessionControllerHost
  readonly ticket: SessionWorkTicket
  readonly run: JournalRunRecord
  readonly activeStep: JournalStepRecord | undefined
  readonly tx: NonNullable<StackSpec['transactions']>[string]
  readonly resolution: 'confirmed-succeeded' | 'explicit-retry'
  readonly confirmedOutput: unknown
  readonly commandOptions?: JournalCommandOptions | undefined
}): Promise<JournalRunRecord | undefined> {
  const { host, ticket, run, activeStep, tx, resolution, confirmedOutput, commandOptions } = options
  const isRepair = activeStep !== undefined && stepRequiresOutputRepair(activeStep)
  if (isRepair && resolution === 'explicit-retry') {
    ticket.commit(() => {
      host.setNotice({
        status: 'failure',
        headline: `Resending is blocked for ${run.label}`,
        guidance:
          'EnterpriseOne already confirmed this step/unit and its durable receipt is retained. Supply the confirmed output or server ID to repair the receipt without resending.',
      })
      host.notify()
    })
    return undefined
  }
  const verdict = resolution === 'confirmed-succeeded' ? 'confirmed' : 'absent'
  const reason =
    resolution === 'confirmed-succeeded'
      ? 'Confirmed in JD Edwards by operator.'
      : 'Operator confirmed absent in JDE; releasing lock for explicit retry.'
  const expectedToken = commandOptions?.expectedToken
  try {
    assertExpectedStepTokenMatches(run, expectedToken)
    const [live, { spec, e1 }] = [await projectSnap(run, host.env), ticket]
    assertExpectedStepTokenMatches(live.run, expectedToken)
    if (isRepair) {
      const out = await repairOutput(run, activeStep, confirmedOutput, host.env)
      ticket.commit(() => host.setJournalRuns(out.activeRuns))
      return await continueResolvedJournalRun(host, ticket, out.run, out.plan, spec, tx, e1)
    }
    must(activeStep, `Cannot reconcile transaction "${run.runId}": no active step.`, {
      scopeKey: run.runId,
    })
    const ev = attestEv(live.plan, activeStep, verdict, confirmedOutput)
    const reconciledMediaBlob = await reconcileStepClaimsAsync(
      run,
      activeStep,
      verdict,
      reason,
      host.env,
      true,
      ev,
    )
    const committed = await projectSnap(run, host.env)
    // Release staged bytes ONLY AFTER upload confirmation has been durably committed.
    if (resolution === 'confirmed-succeeded' && reconciledMediaBlob !== undefined) {
      await releaseStagedBlobOwners(resolveBlobStore(host.env), run.runId, [reconciledMediaBlob])
    }
    ticket.commit(() => {
      host.setJournalRuns(committed.activeRuns)
    })
    return await continueResolvedJournalRun(host, ticket, committed.run, live.plan, spec, tx, e1)
  } catch (caught: unknown) {
    ticket.commit(() => {
      host.setNotice({
        status: 'failure',
        headline: isRepair
          ? `Could not repair missing output for ${run.label}`
          : `Could not resolve unconfirmed step for ${run.label}`,
        guidance: caught instanceof Error ? caught.message : String(caught),
      })
      host.notify()
    })
    return undefined
  }
}

export async function resolveSessionUnconfirmedJournalStep(
  host: SessionControllerHost,
  runId: string,
  resolution: 'confirmed-succeeded' | 'explicit-retry',
  confirmedOutput?: unknown,
  options?: JournalCommandOptions,
): Promise<JournalRunRecord | undefined> {
  const target = findResumableRun(host, runId, 'paused_unconfirmed')
  if (target === undefined) {
    return undefined
  }
  return host.runWork('work', async (ticket) => {
    const run = host.getJournalRuns().find((entry) => entry.runId === runId)
    const tx = run !== undefined ? ticket.spec.transactions?.[run.transactionId] : undefined
    if (run === undefined || tx === undefined || run.status !== 'paused_unconfirmed') {
      return undefined
    }
    const envelopeCheck = verifyJournalReconcileEnvelopes({
      run,
      resolution,
      spec: ticket.spec,
      currentEnvelope: ticket.envelope,
      expectedEnvelope: options?.expectedEnvelope,
    })
    if (!envelopeCheck.ok) {
      ticket.commit(() => {
        host.setNotice({
          status: 'failure',
          headline: `Could not resolve unconfirmed step for ${run.label}`,
          guidance: envelopeCheck.message,
        })
        host.notify()
      })
      return undefined
    }
    const activeStep = run.steps[run.currentStepIndex]
    return runUnconfirmedResolutionWork({
      host,
      ticket,
      run,
      activeStep,
      tx,
      resolution,
      confirmedOutput,
      commandOptions: options,
    })
  })
}

const ORPHAN_ATTEST_MESSAGES: Readonly<
  Record<'confirmed' | 'absent' | 'discard-quarantined', string>
> = {
  confirmed: 'Operator confirmed orphaned transaction claim posted in JD Edwards.',
  absent:
    'Operator verified orphaned transaction claim did not post in JD Edwards and discarded it.',
  'discard-quarantined':
    'Operator checked JD Edwards and cleared a quarantined orphaned transaction claim.',
}

function resolveOrphanVerdict(
  isQuarantined: boolean,
  verdict: JournalCommandOptions['verdict'],
  scopeKey: string,
): 'confirmed' | 'absent' | 'discard-quarantined' {
  if (isQuarantined) {
    must(
      verdict === 'discard-quarantined',
      'Confirm clearing this quarantined claim with verdict "discard-quarantined" after checking JD Edwards.',
      { scopeKey },
    )
    return 'discard-quarantined'
  }
  must(
    verdict === 'confirmed' || verdict === 'absent',
    'Select an explicit verification verdict ("confirmed" or "absent") before clearing this orphaned claim.',
    { scopeKey },
  )
  return verdict
}

/** An orphaned claim has no plan or envelope to check, so only its exact displayed token releases it. */
async function discardOrphanedRun(
  host: SessionControllerHost,
  ticket: SessionWorkTicket,
  run: JournalRunRecord,
  options: JournalCommandOptions | undefined,
): Promise<boolean> {
  const token = options?.expectedToken
  const isQuarantined = run.steps[run.currentStepIndex]?.quarantined === true
  try {
    must(
      token !== undefined && ticket.effectScope !== undefined,
      'This claim has no saved run plan. Discard it with the exact claim token shown for it after checking JD Edwards.',
      { scopeKey: run.runId },
    )
    const resolvedVerdict = resolveOrphanVerdict(isQuarantined, options?.verdict, token.scopeKey)
    const activeRuns = await RS.attestOrphanRunClaimAsync({
      scope: ticket.effectScope,
      runId: run.runId,
      token,
      verdict: resolvedVerdict,
      message: ORPHAN_ATTEST_MESSAGES[resolvedVerdict],
      env: host.env,
    })
    ticket.commit(() => {
      host.setJournalRuns(activeRuns)
      host.notify()
    })
    return true
  } catch (caught: unknown) {
    ticket.commit(() => {
      host.setNotice({
        status: 'failure',
        headline: `Could not discard ${run.label}`,
        guidance: caught instanceof Error ? caught.message : String(caught),
      })
      host.notify()
    })
    return false
  }
}

export async function discardSessionJournalRun(
  host: SessionControllerHost,
  runId: string,
  options?: JournalCommandOptions,
): Promise<boolean> {
  const result = await host.runWork('reconcile', async (ticket) => {
    const run = host.getJournalRuns().find((entry) => entry.runId === runId)
    if (run === undefined) {
      return false
    }
    if (options?.expectedEnvelope !== undefined) {
      const expectedCheck = verifySessionExecutionEnvelope({
        persisted: options.expectedEnvelope,
        currentEnvelope: ticket.envelope,
        noun: 'transaction discard',
      })
      if (!expectedCheck.ok) {
        ticket.commit(() => {
          host.setNotice({
            status: 'failure',
            headline: `Could not discard ${run.label}`,
            guidance: expectedCheck.message,
          })
          host.notify()
        })
        return false
      }
    }
    if (run.transactionId === RP.ORPHANED_TRANSACTION_ID) {
      return discardOrphanedRun(host, ticket, run, options)
    }
    const persistedCheck = verifySessionExecutionEnvelope({
      persisted: run.executionEnvelope,
      currentEnvelope: ticket.envelope,
      noun: 'transaction discard',
    })
    if (!persistedCheck.ok) {
      ticket.commit(() => {
        host.setNotice({
          status: 'failure',
          headline: `Could not discard ${run.label}`,
          guidance: persistedCheck.message,
        })
        host.notify()
      })
      return false
    }
    try {
      const expectedToken = options?.expectedToken
      assertExpectedStepTokenMatches(run, expectedToken)
      const live = await RS.projectLiveRunAsync(scopeOf(run), runId, host.env)
      must(live, `Transaction run "${runId}" does not exist.`, { scopeKey: runId })
      assertExpectedStepTokenMatches(live.run, expectedToken)
      for (const step of run.steps) {
        await reconcileStepClaimsAsync(
          run,
          step,
          'absent',
          'Operator discarded transaction run after verifying JD Edwards.',
          host.env,
        )
      }
      const committed = await RS.discardRunPlanAsync(scopeOf(run), run.runId, host.env)
      // Release staged bytes ONLY AFTER the durable discard commit succeeded.
      await releaseStagedBlobOwners(resolveBlobStore(host.env), run.runId, committed.run.blobRefs)
      ticket.commit(() => {
        host.setJournalRuns(committed.activeRuns)
        host.notify()
      })
      return true
    } catch (caught: unknown) {
      const detail = caught instanceof Error ? caught.message : String(caught)
      ticket.commit(() => {
        host.setNotice({
          status: 'failure',
          headline: `Could not discard ${run.label}`,
          guidance: detail,
        })
        host.notify()
      })
      return false
    }
  })
  return result === true
}

async function checkQueuedRunPlanEligibility(
  host: SessionControllerHost,
  ticket: SessionWorkTicket,
  run: JournalRunRecord,
  reconfirmed?: ReconfirmedRunReview,
) {
  const { spec, envelope: currentEnvelope } = ticket
  const envelopeCheck = verifyTransactionExecutionEnvelope({
    persisted: run.executionEnvelope,
    transactionId: run.transactionId,
    spec,
    currentEnvelope,
  })
  if (!envelopeCheck.ok) {
    return { ok: false as const, message: envelopeCheck.message }
  }
  const tx = spec.transactions?.[run.transactionId]
  if (tx === undefined) {
    return {
      ok: false as const,
      message: `Paused transaction (not-sent): transaction "${run.transactionId}" no longer exists in Stack "${spec.meta.id}".`,
    }
  }
  const snap = await projectSnap(run, host.env)
  if (
    !RP.verifyPersistedPlanStepsMatchSpec(snap.plan, spec) ||
    hasTamperedAcceptedRunReview(spec, tx, snap.plan, reconfirmed)
  ) {
    return {
      ok: false as const,
      message: `Paused transaction (not-sent): persisted transaction plan for "${run.transactionId}" does not match the operator-reviewed Stack definition.`,
    }
  }
  return { ok: true as const, tx, snap }
}

async function syncSingleQueuedRun(options: {
  readonly host: SessionControllerHost
  readonly ticket: SessionWorkTicket
  readonly run: JournalRunRecord
  readonly reconfirmed?: ReconfirmedRunReview | undefined
}): Promise<{ readonly run?: JournalRunRecord | undefined; readonly continueSync: boolean }> {
  const { host, ticket, run, reconfirmed } = options
  const { spec, e1 } = ticket
  const eligible = await checkQueuedRunPlanEligibility(host, ticket, run, reconfirmed)
  if (!eligible.ok) {
    const mismatchMessage = eligible.message
    const paused = await commitRun(run, 'paused_failed', host.env, mismatchMessage)
    ticket.commit(() => {
      host.setJournalRuns(paused.activeRuns)
      host.recordActivity({
        orchestration: run.transactionId,
        label: `Queued transaction sync: ${run.label}`,
        mode: 'mutation',
        status: 'failure',
        durationMs: 0,
        message: mismatchMessage,
        inputsSummary: '(blocked: execution envelope mismatch)',
      })
      host.setNotice({
        status: 'failure',
        headline: `${run.label} paused (not-sent)`,
        guidance: mismatchMessage,
      })
      host.notify()
    })
    return { run: paused.run, continueSync: false }
  }
  const { tx, snap } = eligible
  if (planNeedsFreshSessionReview(spec, tx, snap.plan, run, reconfirmed)) {
    ticket.commit(() => {
      promptReloadReviewConfirmation({
        host,
        spec,
        plan: snap.plan,
        tx,
        run,
        title: `Confirm Queued Sync: ${tx.label}`,
        message:
          tx.confirmMessage?.trim() ||
          `Review the queued inputs and confirm before syncing ${tx.label} to JD Edwards.`,
        onConfirmed: async (confirmed) => {
          await syncSessionQueuedTransactions(host, { [run.runId]: confirmed })
        },
      })
    })
    return { continueSync: false }
  }
  const committed = await commitRun(run, 'running', host.env)
  ticket.commit(() => {
    host.setJournalRuns(committed.activeRuns)
  })
  const finalRun = await executeJournalRun(
    committed.run,
    buildTransactionHooks(
      host,
      ticket,
      spec,
      tx,
      e1,
      committed.plan,
      reconfirmed?.reviewedAuthority,
      reconfirmed?.reviewedStepCommitments,
    ),
  )
  ticket.commit(() => {
    reportJournalRunResult(host, finalRun)
    host.notify()
  })
  return { run: finalRun, continueSync: finalRun.status === 'completed' }
}

export async function syncSessionQueuedTransactions(
  host: SessionControllerHost,
  reconfirmedByRunId?: Readonly<Record<string, ReconfirmedRunReview>>,
): Promise<readonly JournalRunRecord[]> {
  if (host.isDisposed() || host.getSpec() === undefined || host.getEnterpriseOne() === undefined) {
    return []
  }
  const queuedPreview = host.getJournalRuns().filter((entry) => entry.status === 'queued')
  if (queuedPreview.length === 0) {
    return []
  }
  const specPreview = host.getSpec()
  const allStartWithFreshness = queuedPreview.every(
    (entry) => specPreview?.transactions?.[entry.transactionId]?.steps[0]?.kind === 'freshness',
  )
  if (
    !(await awaitHydrationAndPreflightGate(host, {
      label: 'Queued transaction sync',
      orchestration: 'transaction:sync',
      mode: 'mutation',
      allowSnapshotFreshnessStep: allStartWithFreshness,
    }))
  ) {
    return []
  }
  const synced = await host.runWork('work', async (ticket) => {
    const queued = host.getJournalRuns().filter((entry) => entry.status === 'queued')
    const results: JournalRunRecord[] = []
    for (const run of queued) {
      if (!ticket.isCurrent()) {
        break
      }
      const outcome = await syncSingleQueuedRun({
        host,
        ticket,
        run,
        reconfirmed: reconfirmedByRunId?.[run.runId],
      })
      if (outcome.run !== undefined) {
        results.push(outcome.run)
      }
      if (!outcome.continueSync) {
        break
      }
    }
    return results
  })
  return synced ?? []
}

type MediaBlobDescriptor = Pick<
  JournalBlobRef,
  'stepId' | 'attachmentIndex' | 'blobId' | 'fileName' | 'mimeType'
>

function isBlobUploadCandidate(
  value: unknown,
): value is { readonly fileName: string; readonly mimeType: string; readonly bytes: Uint8Array } {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as { fileName?: unknown }).fileName === 'string' &&
    typeof (value as { mimeType?: unknown }).mimeType === 'string' &&
    (value as { bytes?: unknown }).bytes instanceof Uint8Array
  )
}

function resolveMediaUploadBlobDescriptors(
  step: Extract<
    NonNullable<StackSpec['transactions']>[string]['steps'][number],
    { kind: 'mediaUpload' }
  >,
  ctx: EvalContext,
  persistedRefs: readonly MediaBlobDescriptor[],
): readonly MediaBlobDescriptor[] {
  const existing = persistedRefs.filter((ref) => ref.stepId === step.id)
  if (existing.length > 0) {
    return existing
  }
  const rawFiles = ctx.state[step.filesStateKey]
  if (!Array.isArray(rawFiles)) {
    return []
  }
  const derived: MediaBlobDescriptor[] = []
  let attachmentIndex = 0
  for (const candidate of rawFiles) {
    if (isBlobUploadCandidate(candidate)) {
      derived.push({
        stepId: step.id,
        attachmentIndex,
        blobId: computeBlobContentId(candidate),
        fileName: candidate.fileName,
        mimeType: candidate.mimeType,
      })
      attachmentIndex += 1
    }
  }
  return derived
}

function summarizeMediaStepInputs(
  spec: StackSpec,
  step: Extract<
    NonNullable<StackSpec['transactions']>[string]['steps'][number],
    { kind: 'mediaUpload' }
  >,
  ctx: EvalContext,
  blobRefs: readonly MediaBlobDescriptor[],
): Readonly<Record<string, unknown>> {
  const files = resolveMediaUploadBlobDescriptors(step, ctx, blobRefs).map(
    (r) => `#${r.attachmentIndex + 1} ${r.fileName} (${r.mimeType})`,
  )
  const keyReady = areStepDependenciesSatisfied(step, spec.derived, ctx.steps)
  const moKey = keyReady ? step.keyInputs.map((expr) => evaluateText(expr, ctx)).join('|') : ''
  return {
    structure: step.structure,
    ...(moKey !== '' ? { moKey } : {}),
    ...(files.length > 0 ? { files: files.join(', ') } : {}),
  }
}

function summarizePrintStepInputs(
  spec: StackSpec,
  step: Extract<
    NonNullable<StackSpec['transactions']>[string]['steps'][number],
    { kind: 'printLabel' }
  >,
  ctx: EvalContext,
): Readonly<Record<string, unknown>> {
  if (!areStepDependenciesSatisfied(step, spec.derived, ctx.steps)) {
    return {}
  }
  const requested = step.copies !== undefined ? evaluateExpr(step.copies, ctx) : 1
  const job = prepareZplLabel(step.zplTemplate, ctx, requested)
  if ('error' in job) {
    return {}
  }
  const endpoint = step.printerEndpoint ? evaluateText(step.printerEndpoint, ctx).trim() : ''
  return { copies: job.copies, ...(endpoint !== '' ? { endpoint } : {}), zpl: job.zpl }
}

function summarizeOrchestrationStepInputs(
  spec: StackSpec,
  step: Extract<
    NonNullable<StackSpec['transactions']>[string]['steps'][number],
    { kind: 'orchestration' }
  >,
  ctx: EvalContext,
): Readonly<Record<string, unknown>> {
  const baseInputs = step.inputs !== undefined ? resolveInputs(step.inputs, ctx) : {}
  if (step.repeatingRowsPath === undefined) {
    return baseInputs
  }
  const binding = spec.orchestrations[step.binding]
  if (binding === undefined || !areStepDependenciesSatisfied(step, spec.derived, ctx.steps)) {
    return baseInputs
  }
  const prepared = prepareOrchestrationStepPayload(step, binding, ctx)
  if (!prepared.ok) {
    return baseInputs
  }
  return {
    ...baseInputs,
    repeatingRows: JSON.stringify(redactDiagnosticValue(prepared.frozenPayload)),
  }
}

function formatPlannedStepInputsForConfirmation(
  inputs: Readonly<Record<string, unknown>>,
  stepKind?: NonNullable<StackSpec['transactions']>[string]['steps'][number]['kind'],
): string {
  const entries = Object.entries(inputs)
  if (entries.length === 0) {
    return ''
  }
  return entries
    .map(([key, value]) => {
      if (stepKind === 'printLabel' && key === 'zpl' && typeof value === 'string') {
        // Print confirmation must show the exact unredacted ZPL text sent to the printer.
        return `${key}=${value}`
      }
      if (isSensitiveFieldKey(key)) {
        return `${key}=${REDACTED_VALUE}`
      }
      const text = redactInlineSecrets(formatDisplayValue(value))
      return `${key}=${text}`
    })
    .join(', ')
}

function summarizeForEachStepInputs(
  stagedForEachUnits?: readonly {
    readonly unitKey: string
    readonly resolvedInputs: Readonly<Record<string, unknown>>
    readonly mappedPayload?: unknown
  }[],
): Readonly<Record<string, unknown>> {
  if (stagedForEachUnits === undefined || stagedForEachUnits.length === 0) {
    return {}
  }
  return {
    units: stagedForEachUnits.length,
    unitPayloads: stagedForEachUnits
      .map((u) => {
        const inputsPart = formatPlannedStepInputsForConfirmation(u.resolvedInputs, 'forEach')
        if (u.mappedPayload !== undefined) {
          const payloadPart = JSON.stringify(redactDiagnosticValue(u.mappedPayload))
          return `${u.unitKey}(${inputsPart ? `${inputsPart}, ` : ''}payload=${payloadPart})`
        }
        return `${u.unitKey}(${inputsPart})`
      })
      .join('; '),
  }
}

function summarizeStepResolvedInputs(
  spec: StackSpec,
  step: NonNullable<StackSpec['transactions']>[string]['steps'][number],
  ctx: EvalContext,
  blobRefs: readonly MediaBlobDescriptor[],
  stagedForEachUnits?: readonly {
    readonly unitKey: string
    readonly resolvedInputs: Readonly<Record<string, unknown>>
    readonly mappedPayload?: unknown
  }[],
): Readonly<Record<string, unknown>> {
  switch (step.kind) {
    case 'orchestration':
      return summarizeOrchestrationStepInputs(spec, step, ctx)
    case 'forEach':
      return summarizeForEachStepInputs(stagedForEachUnits)
    case 'mediaUpload':
      return summarizeMediaStepInputs(spec, step, ctx, blobRefs)
    case 'printLabel':
      return summarizePrintStepInputs(spec, step, ctx)
    case 'freshness':
      return step.inputs !== undefined ? resolveInputs(step.inputs, ctx) : {}
  }
}

function summarizePlannedTransactionStep(
  spec: StackSpec,
  step: NonNullable<StackSpec['transactions']>[string]['steps'][number],
  ctx: EvalContext,
  blobRefs: readonly MediaBlobDescriptor[] = [],
  stagedForEachUnits?: readonly {
    readonly unitKey: string
    readonly resolvedInputs: Readonly<Record<string, unknown>>
    readonly mappedPayload?: unknown
  }[],
) {
  const bindingKey = 'binding' in step ? step.binding : undefined
  const binding = bindingKey !== undefined ? spec.orchestrations[bindingKey] : undefined
  const resolvedInputs = summarizeStepResolvedInputs(spec, step, ctx, blobRefs, stagedForEachUnits)
  const destination =
    binding?.name ??
    bindingKey ??
    (step.kind === 'mediaUpload' ? `F00165:${step.structure}` : step.label)
  return {
    stepId: step.id,
    kind: step.kind,
    destination,
    resolvedInputs,
    isMutation: binding?.mode === 'mutation',
  }
}

function stepDependsOnPriorStepOutputs(
  step: NonNullable<StackSpec['transactions']>[string]['steps'][number],
): boolean {
  const serialized = JSON.stringify(step)
  return serialized.includes('steps.') || serialized.includes('"$step"')
}

function isStaticCommittedMutationStep(
  spec: StackSpec,
  step: NonNullable<StackSpec['transactions']>[string]['steps'][number],
): step is Extract<
  NonNullable<StackSpec['transactions']>[string]['steps'][number],
  { kind: 'orchestration' }
> {
  if (
    step.kind !== 'orchestration' ||
    step.repeatingRowsPath !== undefined ||
    stepDependsOnPriorStepOutputs(step)
  ) {
    return false
  }
  return spec.orchestrations[step.binding]?.mode === 'mutation'
}

function areStepDependenciesSatisfied(
  step: NonNullable<StackSpec['transactions']>[string]['steps'][number],
  derivedDefs: StackSpec['derived'],
  stepOutputs: Readonly<Record<string, unknown>> | undefined,
): boolean {
  const deps = RP.extractStepDependencies(step, derivedDefs)
  return deps.every((depId) => stepOutputs !== undefined && Object.hasOwn(stepOutputs, depId))
}

function addOrchestrationStepCommitment(options: {
  readonly spec: StackSpec
  readonly step: Extract<
    NonNullable<StackSpec['transactions']>[string]['steps'][number],
    { kind: 'orchestration' }
  >
  readonly ctx: EvalContext
  readonly baseAuthority: Omit<
    Parameters<typeof buildSessionEffectCommitment>[0],
    'destination' | 'canonicalPayload' | 'title' | 'facts' | 'now'
  >
  readonly facts: readonly { readonly key: string; readonly value: string }[]
  readonly now: number
  readonly commitments: Record<string, EffectCommitment>
}): void {
  const { spec, step, ctx, baseAuthority, facts, now, commitments } = options
  const binding = spec.orchestrations[step.binding]
  if (
    binding?.mode !== 'mutation' ||
    !areStepDependenciesSatisfied(step, spec.derived, ctx.steps)
  ) {
    return
  }
  const prepared = prepareOrchestrationStepPayload(step, binding, ctx)
  if (!prepared.ok) {
    return
  }
  const intent = compileBindingWriteIntent(binding, prepared.frozenInputs, {
    preparedPayload: prepared.frozenPayload as ReturnType<typeof buildOrchestrationPayload>,
  })
  commitments[step.id] = buildSessionEffectCommitment({
    ...baseAuthority,
    destination: binding.name,
    canonicalPayload: extractIntentCommitmentPayload(intent),
    title: binding.label,
    facts,
    now,
  })
}

function addForEachStepCommitments(options: {
  readonly spec: StackSpec
  readonly step: Extract<
    NonNullable<StackSpec['transactions']>[string]['steps'][number],
    { kind: 'forEach' }
  >
  readonly stepIndex: number
  readonly ctx: EvalContext
  readonly run?: JournalRunRecord | undefined
  readonly baseAuthority: Omit<
    Parameters<typeof buildSessionEffectCommitment>[0],
    'destination' | 'canonicalPayload' | 'title' | 'facts' | 'now'
  >
  readonly facts: readonly { readonly key: string; readonly value: string }[]
  readonly now: number
  readonly commitments: Record<string, EffectCommitment>
}): void {
  const { spec, step, stepIndex, ctx, run, baseAuthority, facts, now, commitments } = options
  const binding = spec.orchestrations[step.binding]
  if (binding?.mode !== 'mutation') {
    return
  }
  const stagedUnits = run?.steps[stepIndex]?.subUnits
  let units = stagedUnits
  if (units === undefined && areStepDependenciesSatisfied(step, spec.derived, ctx.steps)) {
    const previewRun = {
      stepOutputs: ctx.steps ?? {},
    } as unknown as JournalRunRecord
    const previewHooks = {
      getEvalContext: () => ctx,
      env: { now: () => now },
    } as unknown as TransactionExecutionHooks
    const prepared = prepareForEachSubUnits(step, binding, previewRun, previewHooks)
    if (prepared.ok) {
      units = prepared.subUnits
    }
  }
  if (units === undefined) {
    return
  }
  for (const unit of units) {
    const intent = compileBindingWriteIntent(
      binding,
      unit.resolvedInputs,
      unit.mappedPayload !== undefined
        ? { preparedPayload: unit.mappedPayload as ReturnType<typeof buildOrchestrationPayload> }
        : {},
    )
    commitments[`${step.id}\0unit:${unit.unitKey}`] = buildSessionEffectCommitment({
      ...baseAuthority,
      destination: binding.name,
      canonicalPayload: extractIntentCommitmentPayload(intent),
      title: `${binding.label} (${unit.unitKey})`,
      facts,
      now,
    })
  }
}

function addMediaAndPrintStepCommitments(options: {
  readonly spec: StackSpec
  readonly step: NonNullable<StackSpec['transactions']>[string]['steps'][number]
  readonly ctx: EvalContext
  readonly blobRefs: readonly MediaBlobDescriptor[]
  readonly baseAuthority: Omit<
    Parameters<typeof buildSessionEffectCommitment>[0],
    'destination' | 'canonicalPayload' | 'title' | 'facts' | 'now'
  >
  readonly facts: readonly { readonly key: string; readonly value: string }[]
  readonly now: number
  readonly commitments: Record<string, EffectCommitment>
}): void {
  const { spec, step, ctx, blobRefs, baseAuthority, facts, now, commitments } = options
  if (!areStepDependenciesSatisfied(step, spec.derived, ctx.steps)) {
    return
  }
  if (step.kind === 'mediaUpload') {
    const moKey = step.keyInputs.map((expr) => evaluateText(expr, ctx))
    for (const ref of resolveMediaUploadBlobDescriptors(step, ctx, blobRefs)) {
      commitments[`${step.id}\0blob:${ref.attachmentIndex}:${ref.blobId}`] =
        buildSessionEffectCommitment({
          ...baseAuthority,
          destination: `F00165:${step.structure}`,
          canonicalPayload: {
            structure: step.structure,
            moKey,
            attachmentIndex: ref.attachmentIndex,
            blobId: ref.blobId,
            contentDigest: ref.blobId,
            fileName: ref.fileName,
            mimeType: ref.mimeType,
          },
          title: step.label,
          facts,
          now,
        })
    }
    return
  }
  if (step.kind === 'printLabel') {
    const requested = step.copies !== undefined ? evaluateExpr(step.copies, ctx) : 1
    const job = prepareZplLabel(step.zplTemplate, ctx, requested)
    if ('error' in job) {
      return
    }
    const endpoint = step.printerEndpoint
      ? evaluateText(step.printerEndpoint, ctx).trim()
      : undefined
    commitments[step.id] = buildSessionEffectCommitment({
      ...baseAuthority,
      destination: endpoint ?? 'printer',
      canonicalPayload: {
        label: step.label,
        copies: job.copies,
        ...(endpoint !== undefined ? { endpoint } : {}),
        zpl: job.zpl,
      },
      title: step.label,
      facts,
      now,
    })
  }
}

function buildResolvableStepCommitments(options: {
  readonly spec: StackSpec
  readonly tx: NonNullable<StackSpec['transactions']>[string]
  readonly ctx: EvalContext
  readonly run?: JournalRunRecord | undefined
  readonly plan?: RP.PersistedRunPlan | undefined
  readonly baseAuthority: Omit<
    Parameters<typeof buildSessionEffectCommitment>[0],
    'destination' | 'canonicalPayload' | 'title' | 'facts' | 'now'
  >
  readonly facts: readonly { readonly key: string; readonly value: string }[]
  readonly now: number
}): Readonly<Record<string, EffectCommitment>> {
  const commitments: Record<string, EffectCommitment> = {}
  const blobRefs = options.run?.blobRefs ?? options.plan?.blobRefs ?? []
  for (let i = 0; i < options.tx.steps.length; i += 1) {
    const step = options.tx.steps[i]
    if (step === undefined) {
      continue
    }
    if (step.kind === 'orchestration') {
      addOrchestrationStepCommitment({ ...options, step, commitments })
    } else if (step.kind === 'forEach') {
      addForEachStepCommitments({ ...options, step, stepIndex: i, commitments })
    } else if (step.kind === 'mediaUpload' || step.kind === 'printLabel') {
      addMediaAndPrintStepCommitments({ ...options, step, blobRefs, commitments })
    }
  }
  return commitments
}

function buildTxReviewedConfirmPayload(
  host: SessionControllerHost,
  spec: StackSpec,
  transactionId: string,
  tx: NonNullable<StackSpec['transactions']>[string],
): ReconfirmedRunReview {
  return buildTxReviewedConfirmPayloadForContext(host, spec, transactionId, tx, host.context())
}

function resolveForEachPreviewUnits(options: {
  readonly spec: StackSpec
  readonly step: Extract<
    NonNullable<StackSpec['transactions']>[string]['steps'][number],
    { kind: 'forEach' }
  >
  readonly ctx: EvalContext
  readonly stagedUnits?:
    | readonly {
        readonly unitKey: string
        readonly resolvedInputs: Readonly<Record<string, unknown>>
        readonly mappedPayload?: unknown
      }[]
    | undefined
}):
  | readonly {
      readonly unitKey: string
      readonly resolvedInputs: Readonly<Record<string, unknown>>
      readonly mappedPayload?: unknown
    }[]
  | undefined {
  if (options.stagedUnits !== undefined) {
    return options.stagedUnits
  }
  const binding = options.spec.orchestrations[options.step.binding]
  if (
    binding?.mode !== 'mutation' ||
    !areStepDependenciesSatisfied(options.step, options.spec.derived, options.ctx.steps)
  ) {
    return undefined
  }
  const previewRun = { stepOutputs: options.ctx.steps ?? {} } as unknown as JournalRunRecord
  const previewHooks = {
    getEvalContext: () => options.ctx,
    env: { now: () => 0 },
  } as unknown as TransactionExecutionHooks
  const prepared = prepareForEachSubUnits(options.step, binding, previewRun, previewHooks)
  return prepared.ok ? prepared.subUnits : undefined
}

function isMutatingPlannedStep(
  step: NonNullable<StackSpec['transactions']>[string]['steps'][number],
  isMutation: boolean,
): boolean {
  return (
    isMutation ||
    step.kind === 'mediaUpload' ||
    step.kind === 'printLabel' ||
    step.kind === 'forEach'
  )
}

function collectPlannedTransactionStepsAndFacts(options: {
  readonly spec: StackSpec
  readonly tx: NonNullable<StackSpec['transactions']>[string]
  readonly ctx: EvalContext
  readonly recovery?:
    | {
        readonly plan?: RP.PersistedRunPlan | undefined
        readonly run?: JournalRunRecord | undefined
      }
    | undefined
  readonly baseFacts: { key: string; value: string }[]
}) {
  const { spec, tx, ctx, recovery, baseFacts } = options
  const previewBlobRefs = recovery?.run?.blobRefs ?? recovery?.plan?.blobRefs ?? []
  return tx.steps.map((step, idx) => {
    const stagedUnits =
      step.kind === 'forEach'
        ? resolveForEachPreviewUnits({
            spec,
            step,
            ctx,
            stagedUnits: recovery?.run?.steps[idx]?.subUnits,
          })
        : undefined
    const info = summarizePlannedTransactionStep(spec, step, ctx, previewBlobRefs, stagedUnits)
    const isAlreadyConfirmed = recovery?.run?.steps[idx]?.status === 'confirmed'
    if (isMutatingPlannedStep(step, info.isMutation) && !isAlreadyConfirmed) {
      baseFacts.push({
        key: `Step ${idx + 1} (${info.destination})`,
        value: formatPlannedStepInputsForConfirmation(info.resolvedInputs, step.kind) || step.label,
      })
    }
    return {
      stepId: info.stepId,
      kind: info.kind,
      destination: info.destination,
      resolvedInputs: info.resolvedInputs,
    }
  })
}

function buildTxReviewedConfirmPayloadForContext(
  host: SessionControllerHost,
  spec: StackSpec,
  transactionId: string,
  tx: NonNullable<StackSpec['transactions']>[string],
  ctx: EvalContext,
  recovery?: {
    readonly plan?: RP.PersistedRunPlan | undefined
    readonly run?: JournalRunRecord | undefined
  },
): ReconfirmedRunReview {
  const e1 = host.getEnterpriseOne()
  const baseFacts: { key: string; value: string }[] = [
    { key: 'Transaction', value: `${tx.label} (${tx.steps.length} steps)` },
  ]
  if (e1 === undefined) {
    return { stepFacts: baseFacts }
  }
  const fallbackRoles = e1.user.role ? [e1.user.role] : []
  const effectiveRoles = ctx.roles !== undefined && ctx.roles.length > 0 ? ctx.roles : fallbackRoles
  const plannedSteps = collectPlannedTransactionStepsAndFacts({
    spec,
    tx,
    ctx,
    recovery,
    baseFacts,
  })
  const baseAuthority = {
    spec,
    environment: e1.user.environment ?? '',
    targetIdentity: e1.targetIdentity ?? host.env.targetIdentity,
    userId: e1.user.userId,
    roles: effectiveRoles,
    branchPlant: host.getActiveBranchPlant?.(),
  }
  const base = {
    ...baseAuthority,
    destination: transactionId,
    canonicalPayload: { transactionId, steps: plannedSteps },
  }
  const {
    destination: _dest,
    canonicalPayload: _payload,
    ...reviewedAuthority
  } = buildSessionCurrentAuthority(base)
  const now = host.env.now()
  const commitment = buildSessionEffectCommitment({
    ...base,
    title: tx.confirmTitle?.trim() || tx.label,
    facts: baseFacts,
    now,
  })
  const reviewedStepCommitments = buildResolvableStepCommitments({
    spec,
    tx,
    ctx,
    run: recovery?.run,
    plan: recovery?.plan,
    baseAuthority,
    facts: baseFacts,
    now,
  })
  return { reviewedAuthority, reviewedStepCommitments, commitment, stepFacts: baseFacts }
}

function promptTxConfirmation(options: {
  readonly host: SessionControllerHost
  readonly spec: StackSpec
  readonly action: Extract<StackAction, { type: 'runTransaction' }>
  readonly tx: NonNullable<StackSpec['transactions']>[string]
  readonly remaining: readonly StackAction[]
  readonly item?: Record<string, unknown> | undefined
  readonly executeNow: (
    reviewedAuthority?: ReviewedSessionAuthority,
    reviewedStepCommitments?: Readonly<Record<string, EffectCommitment>>,
  ) => Promise<boolean>
}): void {
  const { host, spec, action, tx, remaining, item, executeNow } = options
  const { reviewedAuthority, reviewedStepCommitments, commitment, stepFacts } =
    buildTxReviewedConfirmPayload(host, spec, action.transactionId, tx)
  host.promptConfirm({
    title: tx.confirmTitle?.trim() || `Run ${tx.label}?`,
    message: tx.confirmMessage?.trim() || `Execute all ${tx.steps.length} steps in JD Edwards?`,
    actionLabel: tx.confirmActionLabel?.trim() || tx.label,
    facts: stepFacts,
    ...(commitment !== undefined ? { commitment } : {}),
    run: () => executeNow(reviewedAuthority, reviewedStepCommitments),
    remaining,
    item,
  })
}

function shouldRunTransactionFailureActions(
  result: JournalRunRecord | undefined,
  onFailure: readonly StackAction[] | undefined,
): onFailure is readonly StackAction[] {
  return (
    result?.status === 'paused_failed' &&
    !isPausedAwaitingStepReview(result) &&
    onFailure !== undefined &&
    onFailure.length > 0
  )
}

export async function runSessionTransactionAction(
  host: SessionControllerHost,
  spec: StackSpec,
  action: Extract<StackAction, { type: 'runTransaction' }>,
  remaining: readonly StackAction[],
  item?: Record<string, unknown>,
): Promise<boolean> {
  const tx = spec.transactions?.[action.transactionId]
  if (tx === undefined) {
    return false
  }
  const executeNow = async (
    reviewedAuthority?: ReviewedSessionAuthority,
    reviewedStepCommitments?: Readonly<Record<string, EffectCommitment>>,
  ): Promise<boolean> => {
    const result = await runSessionTransaction(
      host,
      action.transactionId,
      reviewedAuthority !== undefined || reviewedStepCommitments !== undefined
        ? { reviewedAuthority, reviewedStepCommitments }
        : undefined,
    )
    const ok = result?.status === 'completed' || result?.status === 'queued'
    if (ok && action.onSuccess) {
      return (await host.runActions(action.onSuccess, item)) === 'completed'
    }
    if (shouldRunTransactionFailureActions(result, action.onFailure)) {
      await host.runActions(action.onFailure, item)
    }
    return ok
  }
  if (action.confirm || transactionSpecRequiresReview(spec, action.transactionId, tx)) {
    promptTxConfirmation({ host, spec, action, tx, remaining, item, executeNow })
    return false
  }
  return executeNow()
}

function resolveActiveHostScope(host: SessionControllerHost): EffectScope | undefined {
  const existing = host.getActiveEffectScope?.()
  if (existing !== undefined) {
    return existing
  }
  const activeSpecId = host.getActiveSpecId().trim()
  if (activeSpecId === '') {
    return undefined
  }
  const branchPlant = host.getActiveBranchPlant?.()?.trim()
  return branchPlant !== undefined && branchPlant !== ''
    ? { stackId: activeSpecId, branchPlant }
    : { stackId: activeSpecId }
}

function inferOfflineApprovalDecision(
  explicit: 'approve' | 'reject' | undefined,
  resolvedInputs: Readonly<Record<string, unknown>>,
): 'approve' | 'reject' | undefined {
  if (explicit !== undefined) {
    return explicit
  }
  const raw = resolvedInputs['Decision'] ?? resolvedInputs['decision']
  if (typeof raw !== 'string') {
    return undefined
  }
  const upper = raw.trim().toUpperCase()
  if (upper === 'APPROVE') {
    return 'approve'
  }
  if (upper === 'REJECT') {
    return 'reject'
  }
  return undefined
}

export async function enqueueSessionOfflineMutation(
  host: SessionControllerHost,
  bindingKey: string,
  inputs: Readonly<Record<string, BindingExpr>>,
  item?: Record<string, unknown>,
  options?: {
    readonly expectedEnvelope?: SessionExecutionEnvelope | undefined
    readonly approvalDecision?: 'approve' | 'reject' | undefined
  },
): Promise<boolean> {
  const result = await host.runWork('reconcile', async (ticket) => {
    const { spec, effectScope: activeScope, envelope: activeEnvelope } = ticket
    if (activeScope === undefined) {
      return false
    }
    if (options?.expectedEnvelope !== undefined) {
      const check = verifySessionExecutionEnvelope({
        persisted: options.expectedEnvelope,
        currentEnvelope: activeEnvelope,
        noun: 'offline queue enqueue',
      })
      if (!check.ok) {
        ticket.commit(() => {
          host.setNotice({
            status: 'failure',
            headline: 'Could not queue offline action',
            guidance: check.message,
          })
          host.notify()
        })
        return false
      }
    }
    const binding = spec.orchestrations[bindingKey]
    if (binding === undefined || binding.offlineQueueable !== true) {
      ticket.commit(() => {
        host.setNotice({
          status: 'failure',
          headline: 'Offline queuing is not enabled for this action',
          guidance:
            'Only orchestrations marked offlineQueueable: true can be queued while offline.',
        })
        host.notify()
      })
      return false
    }
    const resolvedInputs = resolveInputs(inputs, host.context(item))
    const payload = buildOrchestrationPayload(binding, resolvedInputs)
    const intent =
      binding.mode === 'mutation'
        ? compileBindingWriteIntent(binding, resolvedInputs, { preparedPayload: payload })
        : undefined
    const entryId = createUniqueToken('oq')
    const executionEnvelope = buildOfflineExecutionEnvelope({
      envelope: activeEnvelope,
      bindingKey,
      binding,
    })
    const approvalDecision = inferOfflineApprovalDecision(options?.approvalDecision, resolvedInputs)
    const nextQueue = await enqueueOfflineMutationAsync(
      {
        id: entryId,
        specId: activeScope.stackId,
        ...(activeScope.branchPlant !== undefined ? { branchPlant: activeScope.branchPlant } : {}),
        executionEnvelope,
        bindingKey,
        orchestration: binding.name,
        label: binding.label,
        resolvedInputs,
        payload,
        ...(intent !== undefined ? { intent } : {}),
        ...(approvalDecision !== undefined ? { approvalDecision } : {}),
        inputsSummary: summarizeInputs(resolvedInputs),
        createdAt: host.env.now(),
      },
      host.env,
    )
    ticket.commit(() => {
      host.setOfflineQueue(nextQueue)
      host.setNotice({
        status: 'success',
        headline: `Queued "${binding.label}" offline`,
        guidance: `${nextQueue.length} transaction${nextQueue.length === 1 ? '' : 's'} waiting to sync with JD Edwards.`,
      })
      host.notify()
    })
    return true
  })
  return result === true
}

function verifyOfflineEntryEnvelopeAndPep(options: {
  readonly entry: OfflineQueueEntry
  readonly spec: StackSpec
  readonly currentEnvelope: SessionExecutionEnvelope
  readonly host: SessionControllerHost
}) {
  const envCheck = verifyOfflineExecutionEnvelope({
    persisted: options.entry.executionEnvelope,
    bindingKey: options.entry.bindingKey,
    spec: options.spec,
    currentEnvelope: options.currentEnvelope,
  })
  if (!envCheck.ok) {
    return envCheck
  }
  const binding = options.spec.orchestrations[options.entry.bindingKey]
  if (binding?.mode !== 'mutation') {
    return envCheck
  }
  const governed = findGoverningApprovalPolicy(options.spec, options.entry.bindingKey)
  if (governed === undefined || governed.policy.refreshBeforeDecision !== undefined) {
    // Policies with `refreshBeforeDecision` refresh authoritative JDE records in
    // `assertOfflineMutationPepAtDispatch` right before transport handoff.
    return envCheck
  }
  const pep = enforceSessionApprovalPep({
    spec: options.spec,
    bindingKey: options.entry.bindingKey,
    decision: options.entry.approvalDecision,
    resolvedInputs: options.entry.resolvedInputs,
    ctx: options.host.context(),
    envelope: options.currentEnvelope,
    nowMs: options.host.env.now(),
  })
  if (!pep.allowed) {
    return { ok: false as const, reasons: [pep.reason], message: pep.reason }
  }
  return envCheck
}

async function assertOfflineMutationPepAtDispatch(options: {
  readonly entry: OfflineQueueEntry
  readonly spec: StackSpec
  readonly e1: EnterpriseOne
  readonly envelope: SessionExecutionEnvelope | undefined
  readonly host: SessionControllerHost
  readonly isCurrent: () => boolean
  readonly nowMs: number
}): Promise<void> {
  const governed = findGoverningApprovalPolicy(options.spec, options.entry.bindingKey)
  if (governed === undefined) {
    return
  }
  if (options.envelope === undefined) {
    throw new JdeConfigurationError(
      `Approval policy "${governed.policyId}" requires an active execution envelope; offline replay refused.`,
      { domainCode: 'APPROVAL_DENIED' },
    )
  }
  let evalCtx = options.host.context()
  if (governed.policy.refreshBeforeDecision !== undefined) {
    const refreshed = await refreshApprovalPolicyContext({
      e1: options.e1,
      spec: options.spec,
      bindingKey: options.entry.bindingKey,
      decision: options.entry.approvalDecision,
      actionInputs: undefined,
      currentResolvedInputs: options.entry.resolvedInputs,
      hasCommitment: false,
      baseCtx: evalCtx,
      isCurrent: options.isCurrent,
      onRefreshedState: (targetStateKey, value) => {
        options.host.setStateRecord({ ...options.host.getState(), [targetStateKey]: value })
      },
    })
    if (!refreshed.ok) {
      throw new JdeConfigurationError(refreshed.reason, { domainCode: 'APPROVAL_DENIED' })
    }
    evalCtx = refreshed.ctx
  }
  const pep = enforceSessionApprovalPep({
    spec: options.spec,
    bindingKey: options.entry.bindingKey,
    decision: options.entry.approvalDecision,
    resolvedInputs: options.entry.resolvedInputs,
    ctx: evalCtx,
    envelope: options.envelope,
    nowMs: options.nowMs,
  })
  if (!pep.allowed) {
    throw new JdeConfigurationError(pep.reason, { domainCode: 'APPROVAL_DENIED' })
  }
}

export async function syncSessionOfflineQueue(
  host: SessionControllerHost,
): Promise<OfflineSyncResult> {
  const spec = host.getSpec()
  const e1 = host.getEnterpriseOne()
  const activeScope = resolveActiveHostScope(host)
  if (host.isDisposed() || spec === undefined || e1 === undefined || activeScope === undefined) {
    return { synced: 0, conflicts: 0, remaining: host.getOfflineQueue() }
  }
  await host.awaitHydration()
  if (host.isDisposed()) {
    return { synced: 0, conflicts: 0, remaining: host.getOfflineQueue() }
  }
  if (
    !host.preflightMutationGate({
      label: 'Offline queue sync',
      orchestration: 'offline:sync',
      mode: 'mutation',
    })
  ) {
    return { synced: 0, conflicts: 0, remaining: host.getOfflineQueue() }
  }
  let syncResult: OfflineSyncResult = { synced: 0, conflicts: 0, remaining: host.getOfflineQueue() }
  const lockResult = await holdStackBulkLock(
    activeScope,
    async () => {
      await host.runWork('work', async (ticket) => {
        const { spec: ticketSpec, e1: ticketE1, envelope: ticketEnvelope } = ticket
        const ticketScope = ticket.effectScope ?? activeScope
        syncResult = await host.withCloseGuard(true, () =>
          flushOfflineQueueAsync(
            ticketScope,
            host.env,
            async (entry, attempt) => {
              const binding = ticketSpec.orchestrations[entry.bindingKey]
              if (binding === undefined) {
                return {
                  status: 'failure',
                  message: `Orchestration "${entry.bindingKey}" no longer exists.`,
                }
              }
              const startedAt = host.env.now()
              if (binding.mode === 'mutation') {
                await assertOfflineMutationPepAtDispatch({
                  entry,
                  spec: ticketSpec,
                  e1: ticketE1,
                  envelope: ticketEnvelope,
                  host,
                  isCurrent: () => ticket.isCurrent(),
                  nowMs: startedAt,
                })
              }
              const invoked =
                binding.mode === 'mutation'
                  ? await invokeMutation(ticketE1, binding, attempt, {
                      effectMode: host.env.effectMode,
                    })
                  : await invokeQuery(ticketE1, binding, entry.resolvedInputs, {
                      preparedPayload: entry.payload,
                    })
              const status =
                invoked.kind === 'replied' ? invoked.outcome.status : invoked.thrown.status
              const message =
                invoked.kind === 'replied' ? invoked.outcome.message : invoked.thrown.message
              ticket.commit(() => {
                host.recordActivity({
                  orchestration: binding.name,
                  label: `Offline sync: ${binding.label}`,
                  mode: binding.mode,
                  status,
                  durationMs: Math.max(0, host.env.now() - startedAt),
                  message,
                  inputsSummary: entry.inputsSummary,
                })
              })
              return { status, message }
            },
            {
              beforeSend: () => ticket.isCurrent(),
              prepareIntent: (entry) => {
                const binding = ticketSpec.orchestrations[entry.bindingKey]
                if (binding === undefined || binding.mode !== 'mutation') {
                  return undefined
                }
                return compileBindingWriteIntent(binding, entry.resolvedInputs, {
                  preparedPayload: entry.payload,
                })
              },
              verifyEnvelope: (entry) =>
                verifyOfflineEntryEnvelopeAndPep({
                  entry,
                  spec: ticketSpec,
                  currentEnvelope: ticketEnvelope,
                  host,
                }),
            },
          ),
        )
        ticket.commit(() => {
          host.setOfflineQueue(syncResult.remaining)
          host.setNotice(
            syncResult.conflicts > 0
              ? {
                  status: 'failure',
                  headline: `Offline sync paused (${syncResult.conflicts} conflict)`,
                  guidance:
                    'JD Edwards rejected or could not confirm a queued transaction. Review the conflict before retrying or discarding.',
                }
              : {
                  status: 'success',
                  headline: `Synced ${syncResult.synced} queued transaction${syncResult.synced === 1 ? '' : 's'}`,
                  guidance: 'All offline transactions were confirmed by JD Edwards.',
                },
          )
          host.notify()
        })
      })
    },
    host.env,
  )
  if (lockResult.kind === 'busy') {
    host.setNotice({
      status: 'unknown',
      headline: 'Offline sync is already running',
      guidance: 'Another tab is currently syncing or running a batch for this Stack.',
    })
    host.notify()
  }
  return syncResult
}

export async function retrySessionOfflineEntry(
  host: SessionControllerHost,
  entryId: string,
  options?: Omit<OfflineEntryCommandOptions, 'currentEnvelope'>,
): Promise<boolean> {
  const result = await host.runWork('reconcile', async (ticket) => {
    if (ticket.effectScope === undefined) {
      return false
    }
    try {
      const nextQueue = await requeueOfflineEntryAsync(ticket.effectScope, entryId, host.env, {
        expectedToken: options?.expectedToken,
        expectedEnvelope: options?.expectedEnvelope,
        currentEnvelope: ticket.envelope,
      })
      ticket.commit(() => {
        host.setOfflineQueue(nextQueue)
        host.notify()
      })
      return true
    } catch (caught: unknown) {
      const detail = caught instanceof Error ? caught.message : String(caught)
      ticket.commit(() => {
        host.setNotice({
          status: 'failure',
          headline: 'Could not requeue offline entry',
          guidance: detail,
        })
        host.notify()
      })
      return false
    }
  })
  return result === true
}

export interface JournalStepReconcileResult {
  readonly ok: boolean
  readonly summary: string
  readonly rows: readonly Readonly<Record<string, unknown>>[]
}

function resolveStepReconcileBinding(
  spec: StackSpec,
  tx: NonNullable<StackSpec['transactions']>[string],
  stepId: string,
): { readonly reconcile: ReconcileBindingSpec; readonly queryBinding: QueryBinding } | undefined {
  const stepSpec = tx.steps.find((candidate) => candidate.id === stepId)
  if (stepSpec === undefined) {
    return undefined
  }
  const bindingRec =
    stepSpec.kind === 'orchestration'
      ? spec.orchestrations[stepSpec.binding]?.reconcileBinding
      : undefined
  const reconcile =
    stepSpec.kind === 'orchestration' ? (stepSpec.reconcile ?? bindingRec) : undefined
  if (reconcile === undefined) {
    return undefined
  }
  const queryBinding = spec.orchestrations[reconcile.bindingKey]
  return queryBinding?.mode === 'query' ? { reconcile, queryBinding } : undefined
}

async function runStepReconcileQuery(
  host: SessionControllerHost,
  ticket: SessionWorkTicket,
  activeStep: JournalStepRecord,
  resolved: { readonly reconcile: ReconcileBindingSpec; readonly queryBinding: QueryBinding },
): Promise<JournalStepReconcileResult> {
  const ctx = host.context()
  const resolvedInputs = resolveInputs(resolved.reconcile.inputs ?? {}, ctx)
  const payload = buildOrchestrationPayload(resolved.queryBinding, resolvedInputs)
  const invoked = await invokeQuery(ticket.e1, resolved.queryBinding, resolvedInputs, {
    preparedPayload: payload,
  })
  if (invoked.kind === 'thrown' || invoked.outcome.status !== 'success') {
    const detail = invoked.kind === 'thrown' ? invoked.thrown.message : invoked.outcome.message
    const summary = `Reconciliation check failed (${detail}). Verify directly in JD Edwards before attesting.`
    ticket.commit(() => {
      host.setNotice({
        status: 'failure',
        headline: `Reconciliation query failed for ${activeStep.label}`,
        guidance: summary,
      })
      host.notify()
    })
    return { ok: false, summary, rows: [] }
  }
  const rows = extractRowsForCompare(invoked.extracted)
  const templateSummary = resolved.reconcile.summaryTemplate
    ? evaluateText(resolved.reconcile.summaryTemplate, ctx).trim()
    : ''
  const summary =
    templateSummary !== ''
      ? `${templateSummary} Found ${rows.length} live JDE record(s).`
      : `Reconciliation check returned ${rows.length} live JDE record(s).`
  ticket.commit(() => {
    if (resolved.reconcile.targetStateKey) {
      host.setStateRecord({ ...host.getState(), [resolved.reconcile.targetStateKey]: rows })
    }
    host.setNotice({
      status: rows.length > 0 ? 'unknown' : 'success',
      headline: `Reconciliation check: ${activeStep.label}`,
      guidance: summary,
    })
    host.notify()
  })
  return { ok: true, summary, rows }
}

/**
 * Executes the read-only `reconcile` / `reconcileBinding` query for a paused unconfirmed
 * transaction step against live JD Edwards so operators can inspect evidence (e.g. F0101
 * duplicate accounts) before attesting. Strictly read-only — never auto-replays the write.
 */
export async function reconcileSessionJournalStep(
  host: SessionControllerHost,
  runId: string,
): Promise<JournalStepReconcileResult | undefined> {
  const target = findResumableRun(host, runId, 'paused_unconfirmed')
  if (target === undefined) {
    return undefined
  }
  return host.runWork('reconcile', async (ticket) => {
    const run = host.getJournalRuns().find((entry) => entry.runId === runId)
    const tx = run !== undefined ? ticket.spec.transactions?.[run.transactionId] : undefined
    const activeStep = run?.steps[run.currentStepIndex]
    if (run === undefined || tx === undefined || activeStep === undefined) {
      return undefined
    }
    const resolved = resolveStepReconcileBinding(ticket.spec, tx, activeStep.stepId)
    if (resolved === undefined) {
      const summary =
        'No automatic reconciliation query is configured for this step. Verify directly in JD Edwards before attesting.'
      ticket.commit(() => {
        host.setNotice({
          status: 'unknown',
          headline: `Check ${activeStep.label} in JD Edwards`,
          guidance: summary,
        })
        host.notify()
      })
      return { ok: false, summary, rows: [] }
    }
    return runStepReconcileQuery(host, ticket, activeStep, resolved)
  })
}

export async function discardSessionOfflineEntry(
  host: SessionControllerHost,
  entryId: string,
  options?: Omit<OfflineEntryCommandOptions, 'currentEnvelope'>,
): Promise<boolean> {
  const result = await host.runWork('reconcile', async (ticket) => {
    if (ticket.effectScope === undefined) {
      return false
    }
    try {
      const nextQueue = await discardOfflineEntryAsync(ticket.effectScope, entryId, host.env, {
        expectedToken: options?.expectedToken,
        expectedEnvelope: options?.expectedEnvelope,
        currentEnvelope: ticket.envelope,
      })
      ticket.commit(() => {
        host.setOfflineQueue(nextQueue)
        host.notify()
      })
      return true
    } catch (caught: unknown) {
      const detail = caught instanceof Error ? caught.message : String(caught)
      ticket.commit(() => {
        host.setNotice({
          status: 'failure',
          headline: 'Could not discard offline entry',
          guidance: detail,
        })
        host.notify()
      })
      return false
    }
  })
  return result === true
}
