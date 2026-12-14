import { OutcomeUnknownError, type EnterpriseOne } from '@tamesystems/rondo-host'

import { holdStackBulkLock } from './bulk-recovery.ts'
import { classifyJdeMutationOutcome, type JdeOutcomeStatus } from './classify.ts'
import {
  updateJournalStep,
  upsertJournalRunAsync,
  type JournalBlobRef,
  type JournalRunRecord,
} from './mutation-journal.ts'
import {
  discardOfflineEntryAsync,
  enqueueOfflineMutationAsync,
  flushOfflineQueueAsync,
  requeueOfflineEntryAsync,
  type OfflineSyncResult,
} from './offline-queue.ts'
import { buildOrchestrationPayload } from './payload.ts'
import type { SessionControllerHost } from './session-controller-host.ts'
import {
  extractResult,
  invokeBindingPayload,
  resolveInputs,
  summarizeInputs,
} from './session-helpers.ts'
import type { BindingExpr, OrchestrationBinding, StackAction, StackSpec } from './spec.ts'
import {
  buildNewJournalRun,
  executeJournalRun,
  resolveBlobStore,
  stageTransactionBlobs,
} from './transaction-runner.ts'

// Internal durable multi-step transactions (Sagas) & FIFO offline outbox controller.

function buildTransactionHooks(
  host: SessionControllerHost,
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
    getEvalContext: (stepOutputs: Readonly<Record<string, unknown>>) => ({
      ...host.context(),
      steps: stepOutputs,
    }),
    invokeStepBinding: async (
      binding: OrchestrationBinding,
      resolvedInputs: Readonly<Record<string, unknown>>,
      preparedPayload?: unknown,
    ) => {
      const payload =
        preparedPayload !== undefined
          ? (preparedPayload as ReturnType<typeof buildOrchestrationPayload>)
          : buildOrchestrationPayload(binding, resolvedInputs)
      const reply = await host.withCloseGuard(binding.mode === 'mutation', () =>
        invokeBindingPayload(e1, binding, resolvedInputs, payload),
      )
      return { reply, extracted: extractResult(binding, reply) }
    },
    onApplyTargetState: (stateKey: string, value: unknown) => {
      host.setStateRecord({ ...host.getState(), [stateKey]: value })
    },
    onRunUpdated: (run: JournalRunRecord, activeRuns: readonly JournalRunRecord[]) => {
      if (run.steps.some((step) => step.kind === 'freshness' && step.status === 'succeeded')) {
        host.clearOfflineSnapshotGuard()
      }
      host.setJournalRuns(activeRuns)
      host.notify()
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

async function queueTransactionOffline(
  host: SessionControllerHost,
  spec: StackSpec,
  transactionId: string,
  tx: NonNullable<StackSpec['transactions']>[string],
  runId: string,
  blobRefs: readonly JournalBlobRef[],
): Promise<JournalRunRecord> {
  const queued = buildNewJournalRun({
    runId,
    specId: host.getActiveSpecId() || spec.meta.id,
    ownerIdentity: host.getActiveHostIdentity(),
    transactionId,
    transaction: tx,
    blobRefs,
    initialStatus: 'queued',
    now: host.env.now(),
  })
  host.setJournalRuns(await upsertJournalRunAsync(queued, host.env))
  host.setNotice({
    status: 'success',
    headline: `Queued ${tx.label} offline`,
    guidance: `Saved ${tx.steps.length} step(s) and ${blobRefs.length} attachment(s) locally for sync when back online.`,
  })
  host.notify()
  return queued
}

async function executeTransactionNow(
  host: SessionControllerHost,
  spec: StackSpec,
  transactionId: string,
  tx: NonNullable<StackSpec['transactions']>[string],
  e1: EnterpriseOne,
  runId: string,
  blobRefs: readonly JournalBlobRef[],
): Promise<JournalRunRecord> {
  host.setBusy(true)
  host.notify()
  try {
    const initial = buildNewJournalRun({
      runId,
      specId: host.getActiveSpecId() || spec.meta.id,
      ownerIdentity: host.getActiveHostIdentity(),
      transactionId,
      transaction: tx,
      blobRefs,
      initialStatus: 'running',
      now: host.env.now(),
    })
    const finalRun = await executeJournalRun(initial, buildTransactionHooks(host, spec, tx, e1))
    reportJournalRunResult(host, finalRun)
    return finalRun
  } finally {
    host.setBusy(false)
    host.notify()
  }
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
    return queueTransactionOffline(host, spec, transactionId, tx, runId, blobRefs)
  }
  const startsWithFreshness = tx.steps[0]?.kind === 'freshness'
  if (
    !host.preflightMutationGate({
      label: tx.label,
      orchestration: transactionId,
      mode: 'mutation',
      allowSnapshotFreshnessStep: startsWithFreshness,
    })
  ) {
    return undefined
  }
  return executeTransactionNow(host, spec, transactionId, tx, e1, runId, blobRefs)
}

export async function resumeSessionJournalRun(
  host: SessionControllerHost,
  runId: string,
): Promise<JournalRunRecord | undefined> {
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
    run.status !== 'paused_failed' ||
    run.steps.some(
      (step) =>
        step.status === 'dispatched' ||
        step.subUnits?.some((u) => u.status === 'dispatched' || u.status === 'unconfirmed') ===
          true,
    )
  ) {
    return undefined
  }
  host.setBusy(true)
  host.notify()
  try {
    const finalRun = await executeJournalRun(
      { ...run, status: 'running', updatedAt: host.env.now() },
      buildTransactionHooks(host, spec, tx, e1),
    )
    reportJournalRunResult(host, finalRun)
    return finalRun
  } finally {
    host.setBusy(false)
    host.notify()
  }
}

function buildResolvedUnconfirmedRun(
  run: JournalRunRecord,
  resolution: 'confirmed-succeeded' | 'explicit-retry',
  now: number,
  confirmedOutput?: unknown,
): JournalRunRecord {
  const step = run.steps[run.currentStepIndex]
  if (resolution === 'confirmed-succeeded' && step !== undefined) {
    if (step.subUnits !== undefined && step.subUnits.some((u) => u.status === 'unconfirmed')) {
      const nextSubUnits = step.subUnits.map((u) =>
        u.status === 'unconfirmed'
          ? {
              ...u,
              status: 'succeeded' as const,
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
      { status: 'succeeded', message: 'Confirmed in JD Edwards by operator.' },
      { status: 'running', currentStepIndex: run.currentStepIndex + 1, stepOutputs },
      now,
    )
  }
  const retrySubUnits =
    step?.subUnits !== undefined
      ? step.subUnits.map((u) =>
          u.status === 'unconfirmed'
            ? {
                ...u,
                status: 'pending' as const,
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
      ...(retrySubUnits !== undefined ? { subUnits: retrySubUnits } : {}),
      message: 'Operator confirmed absent in JDE; retrying step.',
    },
    { status: 'running' },
    now,
  )
}

export async function resolveSessionUnconfirmedJournalStep(
  host: SessionControllerHost,
  runId: string,
  resolution: 'confirmed-succeeded' | 'explicit-retry',
  confirmedOutput?: unknown,
): Promise<JournalRunRecord | undefined> {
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
    run.status !== 'paused_unconfirmed'
  ) {
    return undefined
  }
  const nextRun = buildResolvedUnconfirmedRun(run, resolution, host.env.now(), confirmedOutput)
  host.setBusy(true)
  host.notify()
  try {
    const finalRun = await executeJournalRun(nextRun, buildTransactionHooks(host, spec, tx, e1))
    reportJournalRunResult(host, finalRun)
    return finalRun
  } finally {
    host.setBusy(false)
    host.notify()
  }
}

export async function discardSessionJournalRun(
  host: SessionControllerHost,
  runId: string,
): Promise<void> {
  const run = host.getJournalRuns().find((entry) => entry.runId === runId)
  if (run === undefined) {
    return
  }
  const blobStore = resolveBlobStore(host.env)
  for (const ref of run.blobRefs) {
    if (!ref.uploaded) {
      await blobStore.remove(ref.blobId)
    }
  }
  host.setJournalRuns(
    await upsertJournalRunAsync(
      { ...run, status: 'discarded', updatedAt: host.env.now() },
      host.env,
    ),
  )
  host.notify()
}

export async function syncSessionQueuedTransactions(
  host: SessionControllerHost,
): Promise<readonly JournalRunRecord[]> {
  const spec = host.getSpec()
  const e1 = host.getEnterpriseOne()
  if (host.isDisposed() || spec === undefined || e1 === undefined) {
    return []
  }
  const queued = host.getJournalRuns().filter((entry) => entry.status === 'queued')
  const results: JournalRunRecord[] = []
  host.setBusy(true)
  host.notify()
  try {
    for (const run of queued) {
      const tx = spec.transactions?.[run.transactionId]
      if (tx === undefined) {
        continue
      }
      const finalRun = await executeJournalRun(
        { ...run, status: 'running', updatedAt: host.env.now() },
        buildTransactionHooks(host, spec, tx, e1),
      )
      results.push(finalRun)
      reportJournalRunResult(host, finalRun)
    }
    return results
  } finally {
    host.setBusy(false)
    host.notify()
  }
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

export async function enqueueSessionOfflineMutation(
  host: SessionControllerHost,
  bindingKey: string,
  inputs: Readonly<Record<string, BindingExpr>>,
  item?: Record<string, unknown>,
): Promise<boolean> {
  const spec = host.getSpec()
  const activeSpecId = host.getActiveSpecId()
  if (host.isDisposed() || spec === undefined || activeSpecId === '') {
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
  const entryId = `oq-${host.env.now()}-${host.nextActivitySeq()}`
  const ownerIdentity = host.getActiveHostIdentity()
  const nextQueue = await enqueueOfflineMutationAsync(
    {
      id: entryId,
      specId: activeSpecId,
      ...(ownerIdentity !== '' ? { ownerIdentity } : {}),
      bindingKey,
      orchestration: binding.name,
      label: binding.label,
      resolvedInputs,
      payload,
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
  const activeSpecId = host.getActiveSpecId()
  if (host.isDisposed() || spec === undefined || e1 === undefined || activeSpecId === '') {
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
    activeSpecId,
    async () => {
      host.setBusy(true)
      host.transitionPhase({ type: 'START_WORK' })
      host.notify()
      try {
        syncResult = await host.withCloseGuard(true, () =>
          flushOfflineQueueAsync(activeSpecId, host.env, async (entry) => {
            const binding = spec.orchestrations[entry.bindingKey]
            if (binding === undefined) {
              return {
                status: 'failure',
                message: `Orchestration "${entry.bindingKey}" no longer exists.`,
              }
            }
            const startedAt = host.env.now()
            try {
              const reply = await invokeBindingPayload(
                e1,
                binding,
                entry.resolvedInputs,
                entry.payload,
              )
              const outcome = classifyJdeMutationOutcome(reply)
              host.recordActivity({
                orchestration: binding.name,
                label: `Offline sync: ${binding.label}`,
                mode: binding.mode,
                status: outcome.status,
                durationMs: Math.max(0, host.env.now() - startedAt),
                message: outcome.message,
                inputsSummary: entry.inputsSummary,
              })
              return { status: outcome.status, message: outcome.message }
            } catch (caught: unknown) {
              const status: JdeOutcomeStatus =
                caught instanceof OutcomeUnknownError ? 'unknown' : 'failure'
              const message = caught instanceof Error ? caught.message : String(caught)
              host.recordActivity({
                orchestration: binding.name,
                label: `Offline sync: ${binding.label}`,
                mode: binding.mode,
                status,
                durationMs: Math.max(0, host.env.now() - startedAt),
                message,
                inputsSummary: entry.inputsSummary,
              })
              return { status, message }
            }
          }),
        )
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
      } finally {
        host.setBusy(false)
        host.transitionPhase({ type: 'FINISH_WORK' })
        host.notify()
      }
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
  const activeSpecId = host.getActiveSpecId()
  if (activeSpecId === '') {
    return
  }
  host.setOfflineQueue(await requeueOfflineEntryAsync(activeSpecId, entryId, host.env))
  host.notify()
}

export async function discardSessionOfflineEntry(
  host: SessionControllerHost,
  entryId: string,
): Promise<void> {
  const activeSpecId = host.getActiveSpecId()
  if (activeSpecId === '') {
    return
  }
  host.setOfflineQueue(await discardOfflineEntryAsync(activeSpecId, entryId, host.env))
  host.notify()
}
