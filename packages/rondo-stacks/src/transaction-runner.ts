import {
  AttemptConflictError,
  isBlockingStatus,
  runDurableEffect,
  type DispatchResult,
  type JournalStore,
} from '@tamesystems/durable-effects'
import {
  assertNever,
  OutcomeUnknownError,
  uploadMediaObjectFile,
  type EnterpriseOne,
} from '@tamesystems/rondo-host'

import {
  createMemoryBlobStore,
  createStorageBlobStore,
  type BlobUploadInput,
  type StackBlobStore,
} from './blob-store.ts'
import type { StackRuntimeEnv } from './bulk-recovery.ts'
import { classifyJdeMutationOutcome } from './classify.ts'
import { evaluateExpr, evaluateText, readPath, type EvalContext } from './eval.ts'
import {
  createStackMutationJournalStore,
  createUniqueToken,
} from './mutation-checkpoint-journal.ts'
import {
  commitJournalRunAsync,
  isJournalStepInFlight,
  transactionBlobScopeKey,
  transactionStepScopeKey,
  updateJournalStep,
  type JournalBlobRef,
  type JournalRunRecord,
  type JournalStepRecord,
} from './mutation-journal.ts'
import { buildOrchestrationPayload, validateRepeatingPayloadLimits } from './payload.ts'
import { freezeJsonClone } from './prepared-dispatch.ts'
import type {
  OrchestrationBinding,
  StackSpec,
  TransactionSpec,
  TransactionStepSpec,
} from './spec.ts'
import { executeForEachStep, executePrintLabelStep } from './transaction-foreach.ts'
import { executeFreshnessStep } from './transaction-freshness.ts'

// Durable multi-step client Saga runner (Phase 20 — Wave 2 / R5.3).
// Every mutating orchestration step, binary Media Object upload, and `forEach` unit executes
// through `@tamesystems/durable-effects` `runDurableEffect` with revision-checked run commits,
// guaranteeing atomic claim-before-dispatch and zero automatic replay on unconfirmed writes.

export interface TransactionExecutionHooks {
  readonly spec: StackSpec
  readonly transaction: TransactionSpec
  readonly e1: EnterpriseOne
  readonly env: StackRuntimeEnv
  readonly blobStore: StackBlobStore
  readonly getEvalContext: (stepOutputs: Readonly<Record<string, unknown>>) => EvalContext
  readonly invokeStepBinding: (
    binding: OrchestrationBinding,
    resolvedInputs: Readonly<Record<string, unknown>>,
    preparedPayload?: unknown,
  ) => Promise<{ readonly reply: unknown; readonly extracted: unknown }>
  readonly onApplyTargetState: (stateKey: string, value: unknown) => void
  readonly onRunUpdated: (run: JournalRunRecord, activeRuns: readonly JournalRunRecord[]) => void
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isBlobUploadInput(value: unknown): value is BlobUploadInput {
  if (!isPlainRecord(value)) {
    return false
  }
  return (
    typeof value['fileName'] === 'string' &&
    typeof value['mimeType'] === 'string' &&
    value['bytes'] instanceof Uint8Array
  )
}

/** Resolves a durable `StackBlobStore` for `env` (custom bridge -> storage fallback -> memory). */
export function resolveBlobStore(env: StackRuntimeEnv): StackBlobStore {
  const custom = env.blobStore?.()
  if (custom !== undefined) {
    return custom
  }
  const storage = env.storage()
  if (storage !== undefined) {
    return createStorageBlobStore(storage, env.now)
  }
  return createMemoryBlobStore(env.now)
}

/** Persists pending binary files referenced by `mediaUpload` steps into the content-addressed blob store. */
export async function stageTransactionBlobs(
  transaction: TransactionSpec,
  state: Readonly<Record<string, unknown>>,
  blobStore: StackBlobStore,
): Promise<readonly JournalBlobRef[]> {
  const refs: JournalBlobRef[] = []
  for (const step of transaction.steps) {
    if (step.kind !== 'mediaUpload') {
      continue
    }
    const rawFiles = state[step.filesStateKey]
    if (!Array.isArray(rawFiles)) {
      continue
    }
    for (const candidate of rawFiles) {
      if (!isBlobUploadInput(candidate)) {
        continue
      }
      const blobId = await blobStore.put(candidate)
      refs.push({
        stepId: step.id,
        blobId,
        fileName: candidate.fileName,
        mimeType: candidate.mimeType,
        uploaded: false,
      })
    }
  }
  return refs
}

/** Builds a fresh `JournalRunRecord` for a transaction in either `running` or `queued` state. */
export function buildNewJournalRun(options: {
  readonly runId: string
  readonly specId: string
  readonly ownerIdentity?: string | undefined
  readonly transactionId: string
  readonly transaction: TransactionSpec
  readonly blobRefs: readonly JournalBlobRef[]
  readonly initialStatus: 'running' | 'queued'
  readonly now: number
}): JournalRunRecord {
  const steps: JournalStepRecord[] = options.transaction.steps.map((step) => ({
    stepId: step.id,
    label: step.label,
    kind: step.kind,
    status: 'pending',
    attempts: 0,
    updatedAt: options.now,
  }))
  return {
    runId: options.runId,
    specId: options.specId,
    ...(options.ownerIdentity !== undefined && options.ownerIdentity !== ''
      ? { ownerIdentity: options.ownerIdentity }
      : {}),
    transactionId: options.transactionId,
    label: options.transaction.label,
    status: options.initialStatus,
    currentStepIndex: 0,
    steps,
    stepOutputs: {},
    blobRefs: options.blobRefs,
    createdAt: options.now,
    updatedAt: options.now,
  }
}

function captureStepOutput(reply: unknown, extracted: unknown): unknown {
  if (isPlainRecord(reply) && extracted !== undefined && extracted !== reply) {
    return { ...reply, value: extracted }
  }
  return extracted !== undefined ? extracted : reply
}

async function bestEffortClearStepClaim(
  store: JournalStore,
  scopeKey: string,
  revision: string,
): Promise<void> {
  try {
    await store.clear(scopeKey, revision)
  } catch {
    // Settled `confirmed`/`rejected` records are non-blocking.
  }
}

async function haltStepRun(
  run: JournalRunRecord,
  stepIndex: number,
  isUnknown: boolean,
  message: string,
  hooks: TransactionExecutionHooks,
  tokenPatch?: {
    readonly scopeKey?: string | undefined
    readonly attemptId?: string | undefined
    readonly revision?: string | undefined
  },
): Promise<{ readonly run: JournalRunRecord; readonly ok: false }> {
  const halted = updateJournalStep(
    run,
    stepIndex,
    {
      status: isUnknown ? 'uncertain' : 'rejected',
      message,
      ...(tokenPatch?.scopeKey !== undefined ? { scopeKey: tokenPatch.scopeKey } : {}),
      ...(tokenPatch?.attemptId !== undefined ? { attemptId: tokenPatch.attemptId } : {}),
      ...(tokenPatch?.revision !== undefined ? { revision: tokenPatch.revision } : {}),
    },
    { status: isUnknown ? 'paused_unconfirmed' : 'paused_failed', currentStepIndex: stepIndex },
    hooks.env.now(),
  )
  try {
    const committed = await commitJournalRunAsync(halted, hooks.env, {
      expectedRevision: run.revision,
    })
    hooks.onRunUpdated(committed.run, committed.activeRuns)
    return { run: committed.run, ok: false }
  } catch {
    // Storage still holds the pre-dispatch durable claim (which recovers as `paused_unconfirmed`);
    // surface the halted record in memory without turning a confirmed/claimed step into `paused_failed`.
    hooks.onRunUpdated(halted, [halted])
    return { run: halted, ok: false }
  }
}

function prepareOrchestrationStepPayload(
  step: Extract<TransactionStepSpec, { kind: 'orchestration' }>,
  binding: OrchestrationBinding,
  ctx: EvalContext,
):
  | {
      readonly ok: true
      readonly frozenInputs: Readonly<Record<string, unknown>>
      readonly frozenPayload: unknown
    }
  | { readonly ok: false; readonly reason: string } {
  const resolvedInputs: Record<string, unknown> = {}
  for (const [key, expr] of Object.entries(step.inputs)) {
    resolvedInputs[key] = evaluateExpr(expr, ctx)
  }
  const repeatingRows =
    binding.inputFormat === 'repeating' && step.repeatingRowsPath?.trim()
      ? resolveStepRepeatingRows(step, ctx)
      : undefined
  const preparedPayload = buildOrchestrationPayload(binding, resolvedInputs, repeatingRows)
  const limits = validateRepeatingPayloadLimits({
    binding,
    payload: preparedPayload,
    rowCount: repeatingRows?.length,
    maxRows: step.maxRows,
    maxBytes: step.maxBytes,
  })
  if (!limits.ok) {
    return { ok: false, reason: limits.reason ?? 'Payload exceeds limit.' }
  }
  return {
    ok: true,
    frozenInputs: freezeJsonClone(resolvedInputs),
    frozenPayload: freezeJsonClone(preparedPayload),
  }
}

async function handleStepClaimConflict(
  run: JournalRunRecord,
  stepIndex: number,
  scopeKey: string,
  store: JournalStore,
  caught: unknown,
  hooks: TransactionExecutionHooks,
): Promise<{ readonly run: JournalRunRecord; readonly ok: false }> {
  const message = caught instanceof Error ? caught.message : String(caught)
  if (caught instanceof AttemptConflictError) {
    let blockingToken:
      | { readonly scopeKey: string; readonly attemptId: string; readonly revision: string }
      | undefined
    try {
      const existing = await store.read(scopeKey)
      if (existing !== null && isBlockingStatus(existing.status)) {
        blockingToken = {
          scopeKey: existing.scopeKey,
          attemptId: existing.attemptId,
          revision: existing.revision,
        }
      }
    } catch {
      // Fall back to conflict error details without re-sending.
    }
    return haltStepRun(run, stepIndex, true, message, hooks, blockingToken)
  }
  return haltStepRun(run, stepIndex, false, message, hooks)
}

async function settleConfirmedOrchestrationStep(options: {
  readonly dispatchedRun: JournalRunRecord
  readonly stepIndex: number
  readonly step: Extract<TransactionStepSpec, { kind: 'orchestration' }>
  readonly reply: unknown
  readonly extracted: unknown
  readonly message: string
  readonly hooks: TransactionExecutionHooks
}): Promise<{ readonly run: JournalRunRecord; readonly ok: boolean }> {
  const { dispatchedRun, stepIndex, step, reply, extracted, message, hooks } = options
  // JD Edwards confirmed success: any post-reply state/settlement error MUST halt as `paused_unconfirmed`
  // (never `paused_failed`) so resuming can never double-dispatch an already-confirmed step.
  try {
    if (step.targetStateKey !== undefined && step.targetStateKey.trim() !== '') {
      hooks.onApplyTargetState(step.targetStateKey, extracted)
    }
    const nextOutputs = {
      ...dispatchedRun.stepOutputs,
      [step.id]: captureStepOutput(reply, extracted),
    }
    const succeeded = updateJournalStep(
      dispatchedRun,
      stepIndex,
      { status: 'confirmed', message },
      { currentStepIndex: stepIndex + 1, stepOutputs: nextOutputs },
      hooks.env.now(),
    )
    const committed = await commitJournalRunAsync(succeeded, hooks.env, {
      expectedRevision: dispatchedRun.revision,
    })
    hooks.onRunUpdated(committed.run, committed.activeRuns)
    return { run: committed.run, ok: true }
  } catch (caught: unknown) {
    const detail = caught instanceof Error ? caught.message : String(caught)
    return haltStepRun(
      dispatchedRun,
      stepIndex,
      true,
      `EnterpriseOne confirmed this step, but saving the local journal failed (${detail}). Verify in JD Edwards before continuing.`,
      hooks,
    )
  }
}

function classifyStepReply(res: {
  readonly reply: unknown
  readonly extracted: unknown
}): DispatchResult<{ readonly reply: unknown; readonly extracted: unknown }> {
  const outcome = classifyJdeMutationOutcome(res.reply)
  if (outcome.status === 'success') {
    return { outcome: 'confirmed', output: res, message: outcome.message }
  }
  if (outcome.status === 'failure') {
    return { outcome: 'rejected', dispatch: 'sent', message: outcome.message }
  }
  return { outcome: 'uncertain', message: outcome.message }
}

async function executeOrchestrationStep(
  run: JournalRunRecord,
  stepIndex: number,
  step: Extract<TransactionStepSpec, { kind: 'orchestration' }>,
  hooks: TransactionExecutionHooks,
): Promise<{ readonly run: JournalRunRecord; readonly ok: boolean }> {
  const binding = hooks.spec.orchestrations[step.binding]
  if (binding === undefined) {
    return haltStepRun(
      run,
      stepIndex,
      false,
      `Orchestration binding "${step.binding}" is not declared.`,
      hooks,
    )
  }

  const prepared = prepareOrchestrationStepPayload(
    step,
    binding,
    hooks.getEvalContext(run.stepOutputs),
  )
  if (!prepared.ok) {
    return haltStepRun(run, stepIndex, false, prepared.reason, hooks)
  }
  const { frozenInputs, frozenPayload } = prepared
  const store = createStackMutationJournalStore(hooks.env)
  const scopeKey = transactionStepScopeKey(run.specId, run.runId, step.id)
  const prevAttempts = run.steps[stepIndex]?.attempts ?? 0
  let dispatchedRun = run

  let effectResult: Awaited<
    ReturnType<
      typeof runDurableEffect<
        {
          readonly runId: string
          readonly stepId: string
          readonly inputs: Readonly<Record<string, unknown>>
          readonly payload: unknown
        },
        { readonly reply: unknown; readonly extracted: unknown }
      >
    >
  >
  try {
    effectResult = await runDurableEffect({
      store,
      scopeKey,
      attemptId: createUniqueToken('txs'),
      payload: {
        runId: run.runId,
        stepId: step.id,
        inputs: frozenInputs,
        payload: frozenPayload,
      },
      allowBestEffortMutations: hooks.env.mutationDurability === 'accept-best-effort',
      clock: hooks.env.now,
      createId: () => createUniqueToken('txs-rev'),
      isRejectedError: (error) => !(error instanceof OutcomeUnknownError),
      dispatch: async (attempt) => {
        const nextDispatched = updateJournalStep(
          run,
          stepIndex,
          {
            status: 'pending',
            attempts: prevAttempts + 1,
            scopeKey: attempt.scopeKey,
            attemptId: attempt.attemptId,
            revision: attempt.revision,
            preparedInputs: frozenInputs,
            preparedPayload: frozenPayload,
            message: undefined,
          },
          { status: 'running', currentStepIndex: stepIndex },
          hooks.env.now(),
        )
        try {
          const committed = await commitJournalRunAsync(nextDispatched, hooks.env, {
            expectedRevision: run.revision,
          })
          dispatchedRun = committed.run
          hooks.onRunUpdated(committed.run, committed.activeRuns)
        } catch (commitError: unknown) {
          return {
            outcome: 'rejected',
            dispatch: 'not-sent',
            error: commitError,
            message: commitError instanceof Error ? commitError.message : String(commitError),
          }
        }
        return classifyStepReply(
          await hooks.invokeStepBinding(binding, frozenInputs, frozenPayload),
        )
      },
    })
  } catch (caught: unknown) {
    return handleStepClaimConflict(run, stepIndex, scopeKey, store, caught, hooks)
  }

  if (effectResult.outcome === 'rejected') {
    await bestEffortClearStepClaim(store, scopeKey, effectResult.record.revision)
    return haltStepRun(
      dispatchedRun,
      stepIndex,
      false,
      effectResult.message ?? 'EnterpriseOne rejected this step.',
      hooks,
    )
  }
  if (effectResult.outcome === 'uncertain') {
    return haltStepRun(
      dispatchedRun,
      stepIndex,
      true,
      effectResult.message ?? 'EnterpriseOne did not confirm this step.',
      hooks,
      {
        scopeKey: effectResult.record.scopeKey,
        attemptId: effectResult.record.attemptId,
        revision: effectResult.record.revision,
      },
    )
  }
  await bestEffortClearStepClaim(store, scopeKey, effectResult.record.revision)
  return settleConfirmedOrchestrationStep({
    dispatchedRun,
    stepIndex,
    step,
    reply: effectResult.output.reply,
    extracted: effectResult.output.extracted,
    message: effectResult.message ?? 'OK',
    hooks,
  })
}

async function uploadSingleTransactionBlob(options: {
  readonly currentRun: JournalRunRecord
  readonly stepIndex: number
  readonly step: Extract<TransactionStepSpec, { kind: 'mediaUpload' }>
  readonly ref: JournalBlobRef
  readonly keyValues: readonly string[]
  readonly store: JournalStore
  readonly uploadedCount: number
  readonly hooks: TransactionExecutionHooks
  readonly markRemoteAttempted: () => void
}): Promise<{ readonly run: JournalRunRecord; readonly ok: boolean; readonly uploaded: boolean }> {
  const { currentRun, stepIndex, step, ref, keyValues, store, uploadedCount, hooks } = options
  const stored = await hooks.blobStore.get(ref.blobId)
  if (stored === undefined) {
    return { run: currentRun, ok: true, uploaded: false }
  }
  const blobScopeKey = transactionBlobScopeKey(
    currentRun.specId,
    currentRun.runId,
    step.id,
    ref.blobId,
  )
  const uploadEffect = await runDurableEffect({
    store,
    scopeKey: blobScopeKey,
    attemptId: createUniqueToken('txb'),
    payload: {
      runId: currentRun.runId,
      stepId: step.id,
      blobId: ref.blobId,
      structure: step.structure,
      moKey: keyValues,
    },
    allowBestEffortMutations: hooks.env.mutationDurability === 'accept-best-effort',
    clock: hooks.env.now,
    createId: () => createUniqueToken('txb-rev'),
    isRejectedError: (error) => !(error instanceof OutcomeUnknownError),
    dispatch: async () => {
      options.markRemoteAttempted()
      await uploadMediaObjectFile(hooks.e1.client, {
        moStructure: step.structure,
        moKey: keyValues,
        fileName: stored.fileName,
        mimeType: stored.mimeType,
        bytes: stored.bytes,
      })
      return { outcome: 'confirmed', output: { uploaded: true } }
    },
  })
  if (uploadEffect.outcome === 'uncertain') {
    const halted = await haltStepRun(
      currentRun,
      stepIndex,
      true,
      uploadEffect.message ?? 'Media Object upload was not confirmed.',
      hooks,
      {
        scopeKey: uploadEffect.record.scopeKey,
        attemptId: uploadEffect.record.attemptId,
        revision: uploadEffect.record.revision,
      },
    )
    return { ...halted, uploaded: false }
  }
  await bestEffortClearStepClaim(store, blobScopeKey, uploadEffect.record.revision)
  if (uploadEffect.outcome === 'rejected') {
    const halted = await haltStepRun(
      currentRun,
      stepIndex,
      uploadedCount > 0,
      uploadEffect.message ?? 'Media Object upload failed.',
      hooks,
    )
    return { ...halted, uploaded: false }
  }
  await hooks.blobStore.remove(ref.blobId)
  const nextRefs = currentRun.blobRefs.map((entry) =>
    entry.stepId === ref.stepId && entry.blobId === ref.blobId
      ? { ...entry, uploaded: true }
      : entry,
  )
  const committed = await commitJournalRunAsync(
    { ...currentRun, blobRefs: nextRefs, updatedAt: hooks.env.now() },
    hooks.env,
    { expectedRevision: currentRun.revision },
  )
  hooks.onRunUpdated(committed.run, committed.activeRuns)
  return { run: committed.run, ok: true, uploaded: true }
}

function mediaUploadSuccessMessage(uploadedCount: number, structure: string): string {
  return uploadedCount > 0
    ? `Uploaded ${uploadedCount} attachment(s) to ${structure}.`
    : `No pending attachments for ${structure}.`
}

async function commitStartedMediaUploadStep(
  run: JournalRunRecord,
  stepIndex: number,
  hooks: TransactionExecutionHooks,
): Promise<JournalRunRecord> {
  const prevAttempts = run.steps[stepIndex]?.attempts ?? 0
  const started = updateJournalStep(
    run,
    stepIndex,
    {
      status: 'pending',
      attempts: prevAttempts + 1,
      attemptId: createUniqueToken('txm'),
      message: undefined,
    },
    { status: 'running', currentStepIndex: stepIndex },
    hooks.env.now(),
  )
  const committed = await commitJournalRunAsync(started, hooks.env, {
    expectedRevision: run.revision,
  })
  hooks.onRunUpdated(committed.run, committed.activeRuns)
  return committed.run
}

async function executeMediaUploadStep(
  run: JournalRunRecord,
  stepIndex: number,
  step: Extract<TransactionStepSpec, { kind: 'mediaUpload' }>,
  hooks: TransactionExecutionHooks,
): Promise<{ readonly run: JournalRunRecord; readonly ok: boolean }> {
  const ctx = hooks.getEvalContext(run.stepOutputs)
  const keyValues = step.keyInputs.map((expr) => evaluateText(expr, ctx))
  const pendingRefs = run.blobRefs.filter((ref) => ref.stepId === step.id && !ref.uploaded)
  const store = createStackMutationJournalStore(hooks.env)

  let currentRun: JournalRunRecord
  try {
    currentRun = await commitStartedMediaUploadStep(run, stepIndex, hooks)
  } catch (caught: unknown) {
    const message = caught instanceof Error ? caught.message : String(caught)
    return haltStepRun(run, stepIndex, false, message, hooks)
  }

  let uploadedCount = 0
  let remoteUploadAttempted = false
  try {
    for (const ref of pendingRefs) {
      const res = await uploadSingleTransactionBlob({
        currentRun,
        stepIndex,
        step,
        ref,
        keyValues,
        store,
        uploadedCount,
        hooks,
        markRemoteAttempted: () => {
          remoteUploadAttempted = true
        },
      })
      currentRun = res.run
      if (!res.ok) {
        return { run: currentRun, ok: false }
      }
      if (res.uploaded) {
        uploadedCount += 1
      }
    }
    const nextOutputs = {
      ...currentRun.stepOutputs,
      [step.id]: { uploadedCount, moKey: keyValues },
    }
    const succeeded = updateJournalStep(
      currentRun,
      stepIndex,
      {
        status: 'confirmed',
        message: mediaUploadSuccessMessage(uploadedCount, step.structure),
      },
      { currentStepIndex: stepIndex + 1, stepOutputs: nextOutputs },
      hooks.env.now(),
    )
    const committed = await commitJournalRunAsync(succeeded, hooks.env, {
      expectedRevision: currentRun.revision,
    })
    hooks.onRunUpdated(committed.run, committed.activeRuns)
    return { run: committed.run, ok: true }
  } catch (caught: unknown) {
    const isUnknown =
      caught instanceof OutcomeUnknownError || uploadedCount > 0 || remoteUploadAttempted
    const message = caught instanceof Error ? caught.message : String(caught)
    return haltStepRun(currentRun, stepIndex, isUnknown, message, hooks)
  }
}

function resolveStepRepeatingRows(
  step: Extract<TransactionStepSpec, { kind: 'orchestration' }>,
  ctx: EvalContext,
): readonly Readonly<Record<string, unknown>>[] {
  const raw = readPath(ctx.state, step.repeatingRowsPath?.trim() ?? '')
  if (!Array.isArray(raw)) {
    return []
  }
  const rows = raw.filter(isPlainRecord)
  if (step.repeatingInputs === undefined) {
    return rows
  }
  return rows.map((row) => {
    const mapped: Record<string, unknown> = {}
    const rowCtx = { ...ctx, item: row }
    for (const [key, expr] of Object.entries(step.repeatingInputs ?? {})) {
      mapped[key] = evaluateExpr(expr, rowCtx)
    }
    return mapped
  })
}

async function dispatchTransactionStep(
  run: JournalRunRecord,
  stepIndex: number,
  step: TransactionStepSpec,
  hooks: TransactionExecutionHooks,
): Promise<{ readonly run: JournalRunRecord; readonly ok: boolean }> {
  switch (step.kind) {
    case 'orchestration':
      return executeOrchestrationStep(run, stepIndex, step, hooks)
    case 'mediaUpload':
      return executeMediaUploadStep(run, stepIndex, step, hooks)
    case 'forEach':
      return executeForEachStep(run, stepIndex, step, hooks, haltStepRun)
    case 'printLabel':
      return executePrintLabelStep(run, stepIndex, step, hooks, haltStepRun)
    case 'freshness':
      return executeFreshnessStep(run, stepIndex, step, hooks, haltStepRun)
    default:
      return assertNever(step)
  }
}

/**
 * Executes a `JournalRunRecord` starting strictly at `run.currentStepIndex`.
 * Never re-runs previously confirmed steps (`0..currentStepIndex - 1`) and refuses
 * to auto-dispatch any step or sub-unit whose journal status is still in-flight or uncertain.
 */
export async function executeJournalRun(
  initialRun: JournalRunRecord,
  hooks: TransactionExecutionHooks,
): Promise<JournalRunRecord> {
  let run = initialRun
  for (let i = run.currentStepIndex; i < hooks.transaction.steps.length; i += 1) {
    const step = hooks.transaction.steps[i]
    if (step === undefined) {
      continue
    }
    const stepRec = run.steps[i]
    const hasInFlightUnit =
      stepRec?.subUnits?.some((u) => u.status === 'uncertain' || isJournalStepInFlight(u)) === true
    if (
      (stepRec !== undefined &&
        (stepRec.status === 'uncertain' || isJournalStepInFlight(stepRec))) ||
      hasInFlightUnit
    ) {
      const halted = await haltStepRun(
        run,
        i,
        true,
        'Step is still marked in flight from a prior attempt. Verify in JD Edwards before confirming or retrying.',
        hooks,
      )
      return halted.run
    }
    const result = await dispatchTransactionStep(run, i, step, hooks)
    run = result.run
    if (!result.ok) {
      return run
    }
  }
  const completed: JournalRunRecord = {
    ...run,
    status: 'completed',
    currentStepIndex: hooks.transaction.steps.length,
    updatedAt: hooks.env.now(),
  }
  const committed = await commitJournalRunAsync(completed, hooks.env, {
    expectedRevision: run.revision,
  })
  hooks.onRunUpdated(committed.run, committed.activeRuns)
  return committed.run
}
