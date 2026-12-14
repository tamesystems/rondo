import {
  AttemptConflictError,
  attestAttempt,
  isBlockingStatus,
  type ClaimedAttempt,
} from '@tamesystems/durable-effects'
import type { EnterpriseOne } from '@tamesystems/rondo-host'

import { holdStackBulkLock, type StackRuntimeEnv } from './bulk-recovery.ts'
import {
  buildOfflineExecutionEnvelope,
  buildSessionExecutionEnvelope,
  buildTransactionExecutionEnvelope,
  EXECUTION_ENVELOPE_SCHEMA_VERSION,
  verifyOfflineExecutionEnvelope,
  verifyTransactionExecutionEnvelope,
  type SessionExecutionEnvelope,
} from './execution-envelope.ts'
import { compileBindingWriteIntent, invokeMutation, invokeQuery } from './invoke-binding.ts'
import {
  createStackMutationJournalStore,
  createUniqueToken,
} from './mutation-checkpoint-journal.ts'
import {
  commitJournalRunAsync,
  isJournalStepInFlight,
  journalRunEffectScope,
  transactionBlobScopeKey,
  transactionPrintScopeKey,
  transactionStepScopeKey,
  transactionSubUnitScopeKey,
  updateJournalStep,
  type JournalBlobRef,
  type JournalRunRecord,
  type JournalStepRecord,
} from './mutation-journal.ts'
import {
  discardOfflineEntryAsync,
  enqueueOfflineMutationAsync,
  flushOfflineQueueAsync,
  requeueOfflineEntryAsync,
  type OfflineSyncResult,
} from './offline-queue.ts'
import { buildOrchestrationPayload } from './payload.ts'
import type { EffectScope } from './scope-key.ts'
import type { SessionControllerHost, SessionWorkTicket } from './session-controller-host.ts'
import { resolveInputs, summarizeInputs } from './session-helpers.ts'
import type { BindingExpr, MutationBinding, QueryBinding, StackAction, StackSpec } from './spec.ts'
import {
  buildNewJournalRun,
  executeJournalRun,
  resolveBlobStore,
  stageTransactionBlobs,
} from './transaction-runner.ts'

// Internal durable multi-step transactions (Sagas) & FIFO offline outbox controller.

async function reconcileStepScopeInJournalStore(options: {
  readonly scopeKey: string
  readonly attemptId?: string | undefined
  readonly revision?: string | undefined
  readonly verdict: 'confirmed' | 'absent'
  readonly message: string
  readonly env: StackRuntimeEnv
}): Promise<void> {
  const store = createStackMutationJournalStore(options.env)
  const existing = await store.read(options.scopeKey)
  if (existing === null || !isBlockingStatus(existing.status)) {
    return
  }
  const attemptId = options.attemptId?.trim() ?? ''
  const revision = options.revision?.trim() ?? ''
  if (attemptId === '' || revision === '') {
    throw new AttemptConflictError(
      'Cannot reconcile transaction step without an immutable (scopeKey, attemptId, revision) token.',
      {
        scopeKey: options.scopeKey,
        existingAttemptId: existing.attemptId,
        existingStatus: existing.status,
        actualRevision: existing.revision,
      },
    )
  }
  await attestAttempt({
    store,
    token: { scopeKey: options.scopeKey, attemptId, revision },
    verdict: existing.status === 'quarantined' ? 'discard-quarantined' : options.verdict,
    message: options.message,
    allowBestEffortMutations: options.env.mutationDurability === 'accept-best-effort',
    clock: options.env.now,
    createId: () => createUniqueToken('txr-rev'),
  })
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
        (ref.scopeKey ?? transactionBlobScopeKey(runScope, run.runId, step.stepId, ref.blobId)) ===
        step.scopeKey,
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
): Promise<void> {
  const blobScopeKey =
    ref.scopeKey ??
    transactionBlobScopeKey(journalRunEffectScope(run), run.runId, step.stepId, ref.blobId)
  const matchingStepToken = step.scopeKey === blobScopeKey
  await reconcileStepScopeInJournalStore({
    scopeKey: blobScopeKey,
    attemptId: ref.attemptId ?? (matchingStepToken ? step.attemptId : undefined),
    revision: ref.revision ?? (matchingStepToken ? step.revision : undefined),
    verdict,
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
      return undefined
    }
    await reconcileSingleMediaBlobClaimAsync(run, step, target, verdict, message, env)
    return target
  }
  for (const ref of run.blobRefs) {
    if (ref.stepId !== step.stepId || ref.uploaded) {
      continue
    }
    await reconcileSingleMediaBlobClaimAsync(run, step, ref, verdict, message, env)
  }
  return undefined
}

async function reconcileStepClaimsAsync(
  run: JournalRunRecord,
  step: JournalStepRecord,
  verdict: 'confirmed' | 'absent',
  message: string,
  env: StackRuntimeEnv,
  singleMediaBlobOnly = false,
): Promise<JournalBlobRef | undefined> {
  const runScope = journalRunEffectScope(run)
  if (step.subUnits !== undefined) {
    for (const unit of step.subUnits) {
      if (unit.status !== 'uncertain' && !isJournalStepInFlight(unit)) {
        continue
      }
      const scopeKey =
        unit.scopeKey ?? transactionSubUnitScopeKey(runScope, run.runId, step.stepId, unit.unitKey)
      await reconcileStepScopeInJournalStore({
        scopeKey,
        attemptId: unit.attemptId,
        revision: unit.revision,
        verdict,
        message,
        env,
      })
    }
    return undefined
  }
  if (step.kind === 'mediaUpload') {
    return reconcileMediaStepClaimsAsync(run, step, verdict, message, env, singleMediaBlobOnly)
  }
  const scopeKey =
    step.scopeKey ??
    (step.kind === 'printLabel'
      ? transactionPrintScopeKey(runScope, run.runId, step.stepId)
      : transactionStepScopeKey(runScope, run.runId, step.stepId))
  await reconcileStepScopeInJournalStore({
    scopeKey,
    attemptId: step.attemptId,
    revision: step.revision,
    verdict,
    message,
    env,
  })
  return undefined
}

function buildTransactionHooks(
  host: SessionControllerHost,
  ticket: SessionWorkTicket,
  spec: StackSpec,
  transaction: NonNullable<StackSpec['transactions']>[string],
  e1: EnterpriseOne,
) {
  const blobStore = resolveBlobStore(host.env)
  return {
    spec,
    transaction,
    e1,
    env: host.env,
    blobStore,
    beforeStepSend: () => ticket.isCurrent(),
    getEvalContext: (stepOutputs: Readonly<Record<string, unknown>>) => ({
      ...host.context(),
      steps: stepOutputs,
    }),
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
    invokeMutationStep: (
      binding: MutationBinding,
      resolvedInputs: Readonly<Record<string, unknown>>,
      attempt: ClaimedAttempt,
      preparedPayload?: unknown,
    ) =>
      host.withCloseGuard(true, () =>
        invokeMutation(e1, binding, resolvedInputs, attempt, {
          preparedPayload: preparedPayload as
            | ReturnType<typeof buildOrchestrationPayload>
            | undefined,
        }),
      ),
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

function resolveTicketEnvelope(
  host: SessionControllerHost,
  ticket: SessionWorkTicket,
  spec: StackSpec,
  e1: EnterpriseOne,
): SessionExecutionEnvelope {
  return (
    ticket.envelope ??
    buildSessionExecutionEnvelope({
      spec,
      enterpriseOne: e1,
      branchPlant: ticket.branchPlant,
      targetIdentity: host.env.targetIdentity,
    })
  )
}

async function queueTransactionOffline(
  host: SessionControllerHost,
  spec: StackSpec,
  e1: EnterpriseOne,
  transactionId: string,
  tx: NonNullable<StackSpec['transactions']>[string],
  runId: string,
  blobRefs: readonly JournalBlobRef[],
): Promise<JournalRunRecord> {
  const branchPlant = host.getActiveBranchPlant?.()
  const activeEnvelope =
    host.getActiveEnvelope() ??
    buildSessionExecutionEnvelope({
      spec,
      enterpriseOne: e1,
      branchPlant,
      targetIdentity: host.env.targetIdentity,
    })
  const executionEnvelope = buildTransactionExecutionEnvelope({
    envelope: activeEnvelope,
    spec,
    transactionId,
    transaction: tx,
  })
  const queued = buildNewJournalRun({
    runId,
    specId: host.getActiveSpecId() || spec.meta.id,
    branchPlant,
    executionEnvelope,
    transactionId,
    transaction: tx,
    blobRefs,
    initialStatus: 'queued',
    now: host.env.now(),
  })
  const committed = await commitJournalRunAsync(queued, host.env)
  host.setJournalRuns(committed.activeRuns)
  host.setNotice({
    status: 'success',
    headline: `Queued ${tx.label} offline`,
    guidance: `Saved ${tx.steps.length} step(s) and ${blobRefs.length} attachment(s) locally for sync when back online.`,
  })
  host.notify()
  return committed.run
}

async function executeTransactionNow(
  host: SessionControllerHost,
  transactionId: string,
  runId: string,
  blobRefs: readonly JournalBlobRef[],
): Promise<JournalRunRecord | undefined> {
  return host.runWork('work', async (ticket) => {
    const spec = ticket.spec
    const e1 = ticket.e1
    const tx = spec?.transactions?.[transactionId]
    if (spec === undefined || e1 === undefined || tx === undefined) {
      return undefined
    }
    const activeEnvelope = resolveTicketEnvelope(host, ticket, spec, e1)
    const executionEnvelope = buildTransactionExecutionEnvelope({
      envelope: activeEnvelope,
      spec,
      transactionId,
      transaction: tx,
    })
    const initial = buildNewJournalRun({
      runId,
      specId: ticket.scopeId || spec.meta.id,
      branchPlant: ticket.branchPlant,
      executionEnvelope,
      transactionId,
      transaction: tx,
      blobRefs,
      initialStatus: 'running',
      now: host.env.now(),
    })
    const finalRun = await executeJournalRun(
      initial,
      buildTransactionHooks(host, ticket, spec, tx, e1),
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
  options: Parameters<SessionControllerHost['preflightMutationGate']>[0],
): Promise<boolean> {
  await host.awaitHydration()
  if (host.isDisposed()) {
    return false
  }
  return host.preflightMutationGate(options)
}

export async function runSessionTransaction(
  host: SessionControllerHost,
  transactionId: string,
  options?: { readonly forceOfflineQueue?: boolean | undefined },
): Promise<JournalRunRecord | undefined> {
  const spec = host.getSpec()
  const e1 = host.getEnterpriseOne()
  const tx = spec?.transactions?.[transactionId]
  if (host.isDisposed() || spec === undefined || e1 === undefined || tx === undefined) {
    return undefined
  }
  const blobRefs = await stageTransactionBlobs(tx, host.getState(), resolveBlobStore(host.env))
  const runId = `tx_${host.env.now()}_${host.nextTxSeq()}`
  if (isOfflineForTransaction(options?.forceOfflineQueue) && tx.offlineQueueable === true) {
    return queueTransactionOffline(host, spec, e1, transactionId, tx, runId, blobRefs)
  }
  const startsWithFreshness = tx.steps[0]?.kind === 'freshness'
  if (
    !(await awaitHydrationAndPreflightGate(host, {
      label: tx.label,
      orchestration: transactionId,
      mode: 'mutation',
      allowSnapshotFreshnessStep: startsWithFreshness,
    }))
  ) {
    return undefined
  }
  return executeTransactionNow(host, transactionId, runId, blobRefs)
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

export async function resumeSessionJournalRun(
  host: SessionControllerHost,
  runId: string,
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
    const spec = ticket.spec
    const e1 = ticket.e1
    const run = host.getJournalRuns().find((entry) => entry.runId === runId)
    const tx = run !== undefined ? spec?.transactions?.[run.transactionId] : undefined
    if (
      spec === undefined ||
      e1 === undefined ||
      run === undefined ||
      tx === undefined ||
      run.status !== 'paused_failed'
    ) {
      return undefined
    }
    const currentEnvelope = resolveTicketEnvelope(host, ticket, spec, e1)
    const envelopeCheck = verifyTransactionExecutionEnvelope({
      persisted: run.executionEnvelope,
      recordSchemaVersion: run.schemaVersion,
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
      const committed = await commitJournalRunAsync(
        { ...run, status: 'running', updatedAt: host.env.now() },
        host.env,
        { expectedRevision: run.revision },
      )
      ticket.commit(() => {
        host.setJournalRuns(committed.activeRuns)
      })
      const finalRun = await executeJournalRun(
        committed.run,
        buildTransactionHooks(host, ticket, spec, tx, e1),
      )
      ticket.commit(() => {
        reportJournalRunResult(host, finalRun)
        host.notify()
      })
      return finalRun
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

function buildResolvedMediaStepRun(
  run: JournalRunRecord,
  step: JournalStepRecord,
  targetBlob: JournalBlobRef,
  resolution: 'confirmed-succeeded' | 'explicit-retry',
  now: number,
): JournalRunRecord {
  const nextBlobRefs = run.blobRefs.map((ref) => {
    if (ref.stepId !== targetBlob.stepId || ref.blobId !== targetBlob.blobId) {
      return ref
    }
    if (resolution === 'confirmed-succeeded') {
      return {
        ...ref,
        uploaded: true,
        status: 'confirmed' as const,
        scopeKey: undefined,
        attemptId: undefined,
        revision: undefined,
        message: 'Confirmed in JD Edwards by operator.',
      }
    }
    return {
      ...ref,
      uploaded: false,
      status: 'pending' as const,
      scopeKey: undefined,
      attemptId: undefined,
      revision: undefined,
      message: 'Operator confirmed absent in JDE; retrying attachment.',
    }
  })
  const allUploaded = nextBlobRefs.every((ref) => ref.stepId !== step.stepId || ref.uploaded)
  if (resolution === 'confirmed-succeeded' && allUploaded) {
    return updateJournalStep(
      run,
      run.currentStepIndex,
      {
        status: 'confirmed',
        scopeKey: undefined,
        attemptId: undefined,
        revision: undefined,
        message: 'Confirmed in JD Edwards by operator.',
      },
      {
        status: 'running',
        currentStepIndex: run.currentStepIndex + 1,
        blobRefs: nextBlobRefs,
      },
      now,
    )
  }
  return updateJournalStep(
    run,
    run.currentStepIndex,
    {
      status: 'pending',
      scopeKey: undefined,
      attemptId: undefined,
      revision: undefined,
      message:
        resolution === 'confirmed-succeeded'
          ? 'Operator confirmed attachment upload; continuing remaining attachments.'
          : 'Operator confirmed attachment absent in JDE; retrying upload.',
    },
    { status: 'running', blobRefs: nextBlobRefs },
    now,
  )
}

function buildResolvedUnconfirmedRun(
  run: JournalRunRecord,
  resolution: 'confirmed-succeeded' | 'explicit-retry',
  now: number,
  confirmedOutput?: unknown,
  reconciledMediaBlob?: JournalBlobRef,
): JournalRunRecord {
  const step = run.steps[run.currentStepIndex]
  if (step?.kind === 'mediaUpload' && reconciledMediaBlob !== undefined) {
    return buildResolvedMediaStepRun(run, step, reconciledMediaBlob, resolution, now)
  }
  if (resolution === 'confirmed-succeeded' && step !== undefined) {
    if (
      step.subUnits !== undefined &&
      step.subUnits.some((u) => u.status === 'uncertain' || isJournalStepInFlight(u))
    ) {
      const nextSubUnits = step.subUnits.map((u) =>
        u.status === 'uncertain' || isJournalStepInFlight(u)
          ? {
              ...u,
              status: 'confirmed' as const,
              message: 'Confirmed in JD Edwards by operator.',
              updatedAt: now,
            }
          : u,
      )
      return updateJournalStep(
        run,
        run.currentStepIndex,
        {
          status: 'pending',
          attemptId: undefined,
          revision: undefined,
          subUnits: nextSubUnits,
          message: 'Operator confirmed unconfirmed unit.',
        },
        { status: 'running' },
        now,
      )
    }
    const stepOutputs =
      confirmedOutput !== undefined
        ? { ...run.stepOutputs, [step.stepId]: confirmedOutput }
        : run.stepOutputs
    return updateJournalStep(
      run,
      run.currentStepIndex,
      {
        status: 'confirmed',
        message: 'Confirmed in JD Edwards by operator.',
      },
      { status: 'running', currentStepIndex: run.currentStepIndex + 1, stepOutputs },
      now,
    )
  }
  const retrySubUnits =
    step?.subUnits !== undefined
      ? step.subUnits.map((u) =>
          u.status === 'uncertain' || isJournalStepInFlight(u)
            ? {
                ...u,
                status: 'pending' as const,
                attemptId: undefined,
                revision: undefined,
                message: 'Operator confirmed absent in JDE; retrying unit.',
                updatedAt: now,
              }
            : u,
        )
      : undefined
  return updateJournalStep(
    run,
    run.currentStepIndex,
    {
      status: 'pending',
      attemptId: undefined,
      revision: undefined,
      ...(retrySubUnits !== undefined ? { subUnits: retrySubUnits } : {}),
      message: 'Operator confirmed absent in JDE; retrying step.',
    },
    { status: 'running' },
    now,
  )
}

async function continueResolvedJournalRun(
  host: SessionControllerHost,
  ticket: SessionWorkTicket,
  committedRun: JournalRunRecord,
  spec: StackSpec,
  tx: NonNullable<StackSpec['transactions']>[string],
  e1: EnterpriseOne,
): Promise<JournalRunRecord> {
  const nextStep = tx.steps[committedRun.currentStepIndex]
  if (committedRun.currentStepIndex < tx.steps.length) {
    const currentEnvelope = resolveTicketEnvelope(host, ticket, spec, e1)
    const envelopeCheck = verifyTransactionExecutionEnvelope({
      persisted: committedRun.executionEnvelope,
      recordSchemaVersion: committedRun.schemaVersion,
      transactionId: committedRun.transactionId,
      spec,
      currentEnvelope,
    })
    if (!envelopeCheck.ok) {
      const paused = await commitJournalRunAsync(
        updateJournalStep(
          committedRun,
          committedRun.currentStepIndex,
          { status: 'rejected', message: envelopeCheck.message },
          { status: 'paused_failed' },
          host.env.now(),
        ),
        host.env,
        { expectedRevision: committedRun.revision },
      )
      ticket.commit(() => {
        host.setJournalRuns(paused.activeRuns)
        host.setNotice({
          status: 'failure',
          headline: `Paused ${committedRun.label}`,
          guidance: envelopeCheck.message,
        })
        host.notify()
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
    const paused = await commitJournalRunAsync(
      { ...committedRun, status: 'paused_failed', updatedAt: host.env.now() },
      host.env,
      { expectedRevision: committedRun.revision },
    )
    ticket.commit(() => {
      host.setJournalRuns(paused.activeRuns)
      host.notify()
    })
    return paused.run
  }
  const finalRun = await executeJournalRun(
    committedRun,
    buildTransactionHooks(host, ticket, spec, tx, e1),
  )
  ticket.commit(() => {
    reportJournalRunResult(host, finalRun)
    host.notify()
  })
  return finalRun
}

function canRetryUnconfirmedWithEnvelope(
  host: SessionControllerHost,
  ticket: SessionWorkTicket,
  run: JournalRunRecord,
  spec: StackSpec,
  e1: EnterpriseOne,
): boolean {
  const currentEnvelope = resolveTicketEnvelope(host, ticket, spec, e1)
  const envelopeCheck = verifyTransactionExecutionEnvelope({
    persisted: run.executionEnvelope,
    recordSchemaVersion: run.schemaVersion,
    transactionId: run.transactionId,
    spec,
    currentEnvelope,
  })
  if (!envelopeCheck.ok) {
    ticket.commit(() => {
      host.setNotice({
        status: 'failure',
        headline: `Could not retry ${run.label}`,
        guidance: envelopeCheck.message,
      })
      host.notify()
    })
    return false
  }
  return true
}

function canProceedWithUnconfirmedResolution(
  host: SessionControllerHost,
  ticket: SessionWorkTicket,
  run: JournalRunRecord,
  resolution: 'confirmed-succeeded' | 'explicit-retry',
  spec: StackSpec,
  e1: EnterpriseOne,
): boolean {
  if (resolution !== 'explicit-retry') {
    return true
  }
  return canRetryUnconfirmedWithEnvelope(host, ticket, run, spec, e1)
}

export async function resolveSessionUnconfirmedJournalStep(
  host: SessionControllerHost,
  runId: string,
  resolution: 'confirmed-succeeded' | 'explicit-retry',
  confirmedOutput?: unknown,
): Promise<JournalRunRecord | undefined> {
  const target = findResumableRun(host, runId, 'paused_unconfirmed')
  if (target === undefined) {
    return undefined
  }
  const { run } = target
  const verdict = resolution === 'confirmed-succeeded' ? 'confirmed' : 'absent'
  const reason =
    resolution === 'confirmed-succeeded'
      ? 'Confirmed in JD Edwards by operator.'
      : 'Operator confirmed absent in JDE; releasing lock for explicit retry.'
  return host.runWork('work', async (ticket) => {
    const spec = ticket.spec
    const e1 = ticket.e1
    const tx = spec?.transactions?.[run.transactionId]
    if (spec === undefined || e1 === undefined || tx === undefined) {
      return undefined
    }
    if (!canProceedWithUnconfirmedResolution(host, ticket, run, resolution, spec, e1)) {
      return undefined
    }
    try {
      const activeStep = run.steps[run.currentStepIndex]
      const reconciledMediaBlob =
        activeStep !== undefined
          ? await reconcileStepClaimsAsync(run, activeStep, verdict, reason, host.env, true)
          : undefined
      const nextRun = buildResolvedUnconfirmedRun(
        run,
        resolution,
        host.env.now(),
        confirmedOutput,
        reconciledMediaBlob,
      )
      const committed = await commitJournalRunAsync(nextRun, host.env, {
        expectedRevision: run.revision,
      })
      // Delete staged bytes ONLY AFTER upload confirmation has been durably committed.
      if (resolution === 'confirmed-succeeded' && reconciledMediaBlob !== undefined) {
        await resolveBlobStore(host.env).remove(reconciledMediaBlob.blobId)
      }
      ticket.commit(() => {
        host.setJournalRuns(committed.activeRuns)
      })
      return await continueResolvedJournalRun(host, ticket, committed.run, spec, tx, e1)
    } catch (caught: unknown) {
      const detail = caught instanceof Error ? caught.message : String(caught)
      ticket.commit(() => {
        host.setNotice({
          status: 'failure',
          headline: `Could not resolve unconfirmed step for ${run.label}`,
          guidance: detail,
        })
        host.notify()
      })
      return undefined
    }
  })
}

export async function discardSessionJournalRun(
  host: SessionControllerHost,
  runId: string,
): Promise<void> {
  const run = host.getJournalRuns().find((entry) => entry.runId === runId)
  if (run === undefined) {
    return
  }
  for (const step of run.steps) {
    await reconcileStepClaimsAsync(
      run,
      step,
      'absent',
      'Operator discarded transaction run after verifying JD Edwards.',
      host.env,
    )
  }
  const blobStore = resolveBlobStore(host.env)
  for (const ref of run.blobRefs) {
    if (!ref.uploaded) {
      await blobStore.remove(ref.blobId)
    }
  }
  const committed = await commitJournalRunAsync(
    { ...run, status: 'discarded', updatedAt: host.env.now() },
    host.env,
    { expectedRevision: run.revision },
  )
  host.setJournalRuns(committed.activeRuns)
  host.notify()
}

export async function syncSessionQueuedTransactions(
  host: SessionControllerHost,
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
    const spec = ticket.spec
    const e1 = ticket.e1
    if (spec === undefined || e1 === undefined) {
      return []
    }
    const queued = host.getJournalRuns().filter((entry) => entry.status === 'queued')
    const results: JournalRunRecord[] = []
    const currentEnvelope = resolveTicketEnvelope(host, ticket, spec, e1)
    for (const run of queued) {
      if (!ticket.isCurrent()) {
        break
      }
      const envelopeCheck = verifyTransactionExecutionEnvelope({
        persisted: run.executionEnvelope,
        recordSchemaVersion: run.schemaVersion,
        transactionId: run.transactionId,
        spec,
        currentEnvelope,
      })
      const tx = spec.transactions?.[run.transactionId]
      if (!envelopeCheck.ok || tx === undefined) {
        const mismatchMessage = envelopeCheck.ok
          ? `Paused transaction (not-sent): transaction "${run.transactionId}" no longer exists in Stack "${spec.meta.id}".`
          : envelopeCheck.message
        const paused = await commitJournalRunAsync(
          updateJournalStep(
            run,
            run.currentStepIndex,
            { status: 'rejected', message: mismatchMessage },
            { status: 'paused_failed' },
            host.env.now(),
          ),
          host.env,
          { expectedRevision: run.revision },
        )
        results.push(paused.run)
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
        break
      }
      const committed = await commitJournalRunAsync(
        { ...run, status: 'running', updatedAt: host.env.now() },
        host.env,
        { expectedRevision: run.revision },
      )
      ticket.commit(() => {
        host.setJournalRuns(committed.activeRuns)
      })
      const finalRun = await executeJournalRun(
        committed.run,
        buildTransactionHooks(host, ticket, spec, tx, e1),
      )
      results.push(finalRun)
      ticket.commit(() => {
        reportJournalRunResult(host, finalRun)
        host.notify()
      })
      if (finalRun.status !== 'completed') {
        break
      }
    }
    return results
  })
  return synced ?? []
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
  const needsConfirm = Boolean(action.confirm || tx.confirmMessage?.trim())
  const executeNow = async (): Promise<boolean> => {
    const result = await runSessionTransaction(host, action.transactionId)
    const ok = result?.status === 'completed' || result?.status === 'queued'
    if (ok && action.onSuccess) {
      await host.runActions(action.onSuccess, item)
    }
    return ok
  }
  if (needsConfirm) {
    host.promptConfirm({
      title: tx.confirmTitle?.trim() || `Run ${tx.label}?`,
      message: tx.confirmMessage?.trim() || `Execute all ${tx.steps.length} steps in JD Edwards?`,
      actionLabel: tx.confirmActionLabel?.trim() || tx.label,
      run: executeNow,
      remaining,
      item,
    })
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

export async function enqueueSessionOfflineMutation(
  host: SessionControllerHost,
  bindingKey: string,
  inputs: Readonly<Record<string, BindingExpr>>,
  item?: Record<string, unknown>,
): Promise<boolean> {
  const spec = host.getSpec()
  const e1 = host.getEnterpriseOne()
  const activeScope = resolveActiveHostScope(host)
  if (host.isDisposed() || spec === undefined || e1 === undefined || activeScope === undefined) {
    return false
  }
  const binding = spec.orchestrations[bindingKey]
  if (binding === undefined || binding.offlineQueueable !== true) {
    host.setNotice({
      status: 'failure',
      headline: 'Offline queuing is not enabled for this action',
      guidance: 'Only orchestrations marked offlineQueueable: true can be queued while offline.',
    })
    host.notify()
    return false
  }
  const resolvedInputs = resolveInputs(inputs, host.context(item))
  const payload = buildOrchestrationPayload(binding, resolvedInputs)
  const intent =
    binding.mode === 'mutation'
      ? compileBindingWriteIntent(binding, resolvedInputs, { preparedPayload: payload })
      : undefined
  const entryId = createUniqueToken('oq')
  const activeEnvelope =
    host.getActiveEnvelope() ??
    buildSessionExecutionEnvelope({
      spec,
      enterpriseOne: e1,
      branchPlant: activeScope.branchPlant,
      targetIdentity: host.env.targetIdentity,
    })
  const executionEnvelope = buildOfflineExecutionEnvelope({
    envelope: activeEnvelope,
    bindingKey,
    binding,
  })
  const nextQueue = await enqueueOfflineMutationAsync(
    {
      schemaVersion: EXECUTION_ENVELOPE_SCHEMA_VERSION,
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
      inputsSummary: summarizeInputs(resolvedInputs),
      createdAt: host.env.now(),
    },
    host.env,
  )
  host.setOfflineQueue(nextQueue)
  host.setNotice({
    status: 'success',
    headline: `Queued "${binding.label}" offline`,
    guidance: `${nextQueue.length} transaction${nextQueue.length === 1 ? '' : 's'} waiting to sync with JD Edwards.`,
  })
  host.notify()
  return true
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
        const ticketSpec = ticket.spec ?? spec
        const ticketE1 = ticket.e1 ?? e1
        const ticketScope = ticket.effectScope ?? activeScope
        const ticketEnvelope = resolveTicketEnvelope(host, ticket, ticketSpec, ticketE1)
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
              const invoked =
                binding.mode === 'mutation'
                  ? await invokeMutation(ticketE1, binding, entry.resolvedInputs, attempt, {
                      preparedPayload: entry.payload,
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
                verifyOfflineExecutionEnvelope({
                  persisted: entry.executionEnvelope,
                  recordSchemaVersion: entry.schemaVersion,
                  bindingKey: entry.bindingKey,
                  spec: ticketSpec,
                  currentEnvelope: ticketEnvelope,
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
): Promise<void> {
  const activeScope = resolveActiveHostScope(host)
  if (activeScope === undefined) {
    return
  }
  host.setOfflineQueue(await requeueOfflineEntryAsync(activeScope, entryId, host.env))
  host.notify()
}

export async function discardSessionOfflineEntry(
  host: SessionControllerHost,
  entryId: string,
): Promise<void> {
  const activeScope = resolveActiveHostScope(host)
  if (activeScope === undefined) {
    return
  }
  host.setOfflineQueue(await discardOfflineEntryAsync(activeScope, entryId, host.env))
  host.notify()
}
