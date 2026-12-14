import {
  AttemptConflictError,
  isBlockingStatus,
  runDurableEffect,
  type ClaimedAttempt,
  type EffectAbortSignal,
  type JournalStore,
} from '@tamesystems/durable-effects'
import { assertNever, type EnterpriseOne } from '@tamesystems/rondo-host'

import {
  createMemoryBlobStore,
  createStorageBlobStore,
  type BlobUploadInput,
  type StackBlobStore,
} from './blob-store.ts'
import type { StackRuntimeEnv } from './bulk-recovery.ts'
import { classifyThrown, isThrownNotSentRejection } from './classify.ts'
import {
  compileMediaObjectUploadIntent,
  executeIntent,
  type DurableWriteIntent,
} from './durable-write-capability.ts'
import { evaluateExpr, evaluateText, readPath, type EvalContext } from './eval.ts'
import {
  EXECUTION_ENVELOPE_SCHEMA_VERSION,
  type TransactionExecutionEnvelope,
} from './execution-envelope.ts'
import {
  bindingResultToDispatchResult,
  compileBindingWriteIntent,
  type InvokeBindingReplied,
  type InvokeBindingResult,
} from './invoke-binding.ts'
import {
  bestEffortReleaseTerminalRecord,
  createStackMutationJournalStore,
  createUniqueToken,
} from './mutation-checkpoint-journal.ts'
import {
  captureTransactionStepOutput,
  commitJournalRunAsync,
  isJournalStepInFlight,
  journalRunEffectScope,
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
  MutationBinding,
  OrchestrationBinding,
  QueryBinding,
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
  readonly invokeQueryStep: (
    binding: QueryBinding,
    resolvedInputs: Readonly<Record<string, unknown>>,
    preparedPayload?: unknown,
  ) => Promise<InvokeBindingResult>
  readonly invokeMutationStep: (
    binding: MutationBinding,
    resolvedInputs: Readonly<Record<string, unknown>>,
    attempt: ClaimedAttempt,
    preparedPayload?: unknown,
  ) => Promise<InvokeBindingResult>
  readonly onApplyTargetState: (stateKey: string, value: unknown) => void
  readonly onRunUpdated: (run: JournalRunRecord, activeRuns: readonly JournalRunRecord[]) => void
  /** Optional ticket-liveness guard checked before every step dispatch and after durable claim. */
  readonly beforeStepSend?: (() => boolean) | undefined
}

/**
 * Shared live-ownership and work-ticket barrier evaluated immediately before calling remote
 * transport (both before and AFTER any parent journal commit `await`) so stale sessions or
 * lapsed Ignition leases fail closed with `dispatch: 'not-sent'` and zero remote calls.
 */
export function checkStepSendBarrier(
  hooks: Pick<TransactionExecutionHooks, 'beforeStepSend'>,
  signal: EffectAbortSignal | undefined,
):
  | {
      readonly outcome: 'rejected'
      readonly dispatch: 'not-sent'
      readonly error?: unknown
      readonly message: string
    }
  | undefined {
  if (signal?.aborted === true) {
    return {
      outcome: 'rejected',
      dispatch: 'not-sent',
      error: signal.reason,
      message:
        signal.reason instanceof Error
          ? signal.reason.message
          : 'Active lock lease aborted before sending.',
    }
  }
  if (hooks.beforeStepSend !== undefined && !hooks.beforeStepSend()) {
    return {
      outcome: 'rejected',
      dispatch: 'not-sent',
      message: 'Session changed before sending.',
    }
  }
  return undefined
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
  readonly branchPlant?: string | undefined
  readonly executionEnvelope?: TransactionExecutionEnvelope | undefined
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
    schemaVersion: EXECUTION_ENVELOPE_SCHEMA_VERSION,
    runId: options.runId,
    specId: options.specId,
    ...(options.branchPlant !== undefined && options.branchPlant.trim() !== ''
      ? { branchPlant: options.branchPlant.trim() }
      : {}),
    ...(options.executionEnvelope !== undefined
      ? { executionEnvelope: options.executionEnvelope }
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
  return captureTransactionStepOutput(reply, extracted)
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
      ...(isUnknown
        ? {
            ...(tokenPatch?.scopeKey !== undefined ? { scopeKey: tokenPatch.scopeKey } : {}),
            ...(tokenPatch?.attemptId !== undefined ? { attemptId: tokenPatch.attemptId } : {}),
            ...(tokenPatch?.revision !== undefined ? { revision: tokenPatch.revision } : {}),
          }
        : { attemptId: undefined, revision: undefined }),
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
  readonly store: JournalStore
  readonly receiptToken: {
    readonly scopeKey: string
    readonly attemptId: string
    readonly revision: string
  }
  readonly hooks: TransactionExecutionHooks
}): Promise<{ readonly run: JournalRunRecord; readonly ok: boolean }> {
  const { dispatchedRun, stepIndex, step, reply, extracted, message, store, receiptToken, hooks } =
    options
  // JD Edwards confirmed success: retain the 'confirmed' receipt until the parent run commits.
  // Any post-reply commit error leaves the 'confirmed' receipt intact for recovery instead of
  // demoting a confirmed write into an unrecoverable uncertain state.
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
      { status: 'confirmed', attemptId: undefined, revision: undefined, message },
      { currentStepIndex: stepIndex + 1, stepOutputs: nextOutputs },
      hooks.env.now(),
    )
    const committed = await commitJournalRunAsync(succeeded, hooks.env, {
      expectedRevision: dispatchedRun.revision,
    })
    await bestEffortReleaseTerminalRecord({ store, token: receiptToken, env: hooks.env })
    hooks.onRunUpdated(committed.run, committed.activeRuns)
    return { run: committed.run, ok: true }
  } catch (caught: unknown) {
    const detail = caught instanceof Error ? caught.message : String(caught)
    return haltStepRun(
      dispatchedRun,
      stepIndex,
      true,
      `EnterpriseOne confirmed this step, but saving the local journal failed (${detail}). Receipt retained for automatic recovery.`,
      hooks,
    )
  }
}

interface OrchestrationStepDispatchOutput {
  readonly reply: unknown
  readonly extracted: unknown
  readonly stepOutput?: unknown
}

async function settleOrchestrationStepOutcome(options: {
  readonly effectResult: Awaited<
    ReturnType<typeof runDurableEffect<unknown, OrchestrationStepDispatchOutput>>
  >
  readonly dispatchedRun: JournalRunRecord
  readonly stepIndex: number
  readonly step: Extract<TransactionStepSpec, { kind: 'orchestration' }>
  readonly store: ReturnType<typeof createStackMutationJournalStore>
  readonly hooks: TransactionExecutionHooks
}): Promise<{ readonly run: JournalRunRecord; readonly ok: boolean }> {
  const { effectResult, dispatchedRun, stepIndex, step, store, hooks } = options
  const receiptToken = {
    scopeKey: effectResult.record.scopeKey,
    attemptId: effectResult.record.attemptId,
    revision: effectResult.record.revision,
  }
  if (effectResult.outcome === 'rejected') {
    const halted = await haltStepRun(
      dispatchedRun,
      stepIndex,
      false,
      effectResult.message ?? 'EnterpriseOne rejected this step.',
      hooks,
    )
    await bestEffortReleaseTerminalRecord({ store, token: receiptToken, env: hooks.env })
    return halted
  }
  if (effectResult.outcome === 'uncertain') {
    return haltStepRun(
      dispatchedRun,
      stepIndex,
      true,
      effectResult.message ?? 'EnterpriseOne did not confirm this step.',
      hooks,
      receiptToken,
    )
  }
  return settleConfirmedOrchestrationStep({
    dispatchedRun,
    stepIndex,
    step,
    reply: effectResult.output.reply,
    extracted: effectResult.output.extracted,
    message: effectResult.message ?? 'OK',
    store,
    receiptToken,
    hooks,
  })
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
  const scopeKey = transactionStepScopeKey(journalRunEffectScope(run), run.runId, step.id)
  const prevAttempts = run.steps[stepIndex]?.attempts ?? 0
  let dispatchedRun = run

  const intent: DurableWriteIntent | undefined =
    binding.mode === 'mutation'
      ? compileBindingWriteIntent(binding, frozenInputs, {
          preparedPayload: frozenPayload as ReturnType<typeof buildOrchestrationPayload>,
        })
      : undefined
  let effectResult: Awaited<
    ReturnType<
      typeof runDurableEffect<
        {
          readonly runId: string
          readonly stepId: string
          readonly orchestration: string
          readonly inputs: Readonly<Record<string, unknown>>
          readonly payload: unknown
          readonly intent?: DurableWriteIntent | undefined
        },
        InvokeBindingReplied & { readonly stepOutput: unknown }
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
        orchestration: binding.name,
        inputs: frozenInputs,
        payload: frozenPayload,
        ...(intent !== undefined ? { intent } : {}),
      },
      allowBestEffortMutations: hooks.env.mutationDurability === 'accept-best-effort',
      terminal: 'retain',
      clock: hooks.env.now,
      createId: () => createUniqueToken('txs-rev'),
      isRejectedError: isThrownNotSentRejection,
      dispatch: async (attempt, signal) => {
        const preCommitAbort = checkStepSendBarrier(hooks, signal)
        if (preCommitAbort !== undefined) {
          return preCommitAbort
        }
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
        const postCommitAbort = checkStepSendBarrier(hooks, signal)
        if (postCommitAbort !== undefined) {
          return postCommitAbort
        }
        const invoked =
          binding.mode === 'mutation'
            ? await hooks.invokeMutationStep(binding, frozenInputs, attempt, frozenPayload)
            : await hooks.invokeQueryStep(binding, frozenInputs, frozenPayload)
        const dispatched = bindingResultToDispatchResult(invoked)
        if (dispatched.outcome === 'confirmed') {
          return {
            ...dispatched,
            output: {
              ...dispatched.output,
              stepOutput: captureStepOutput(dispatched.output.reply, dispatched.output.extracted),
            },
          }
        }
        return dispatched
      },
    })
  } catch (caught: unknown) {
    return handleStepClaimConflict(run, stepIndex, scopeKey, store, caught, hooks)
  }

  return settleOrchestrationStepOutcome({
    effectResult,
    dispatchedRun,
    stepIndex,
    step,
    store,
    hooks,
  })
}

function patchRunBlobRef(
  run: JournalRunRecord,
  ref: JournalBlobRef,
  patch: Partial<JournalBlobRef>,
): readonly JournalBlobRef[] {
  return run.blobRefs.map((entry) =>
    entry.stepId === ref.stepId && entry.blobId === ref.blobId ? { ...entry, ...patch } : entry,
  )
}

async function settleSingleUploadedBlob(options: {
  readonly dispatchedRun: JournalRunRecord
  readonly stepIndex: number
  readonly ref: JournalBlobRef
  readonly store: JournalStore
  readonly uploadedCount: number
  readonly hooks: TransactionExecutionHooks
  readonly uploadEffect: Awaited<ReturnType<typeof runDurableEffect>>
}): Promise<{ readonly run: JournalRunRecord; readonly ok: boolean; readonly uploaded: boolean }> {
  const { dispatchedRun, stepIndex, ref, store, uploadedCount, hooks, uploadEffect } = options
  const receiptToken = {
    scopeKey: uploadEffect.record.scopeKey,
    attemptId: uploadEffect.record.attemptId,
    revision: uploadEffect.record.revision,
  }
  if (uploadEffect.outcome === 'uncertain') {
    // Keep staged bytes intact in blobStore until upload confirmation or explicit discard!
    const uncertainRefs = patchRunBlobRef(dispatchedRun, ref, {
      status: 'uncertain',
      scopeKey: receiptToken.scopeKey,
      attemptId: receiptToken.attemptId,
      revision: receiptToken.revision,
      message: uploadEffect.message ?? 'Media Object upload was not confirmed.',
    })
    const halted = await haltStepRun(
      { ...dispatchedRun, blobRefs: uncertainRefs },
      stepIndex,
      true,
      uploadEffect.message ?? 'Media Object upload was not confirmed.',
      hooks,
      receiptToken,
    )
    return { ...halted, uploaded: false }
  }
  if (uploadEffect.outcome === 'rejected') {
    const rejectedRefs = patchRunBlobRef(dispatchedRun, ref, {
      status: 'rejected',
      scopeKey: undefined,
      attemptId: undefined,
      revision: undefined,
      message: uploadEffect.message ?? 'Media Object upload failed.',
    })
    const halted = await haltStepRun(
      { ...dispatchedRun, blobRefs: rejectedRefs },
      stepIndex,
      uploadedCount > 0,
      uploadEffect.message ?? 'Media Object upload failed.',
      hooks,
    )
    await bestEffortReleaseTerminalRecord({ store, token: receiptToken, env: hooks.env })
    return { ...halted, uploaded: false }
  }
  // Commit uploaded: true FIRST before deleting staged bytes or releasing the 'confirmed' receipt!
  const nextRefs = patchRunBlobRef(dispatchedRun, ref, {
    uploaded: true,
    status: 'confirmed',
    scopeKey: undefined,
    attemptId: undefined,
    revision: undefined,
    message: uploadEffect.message,
  })
  const committedRun = updateJournalStep(
    dispatchedRun,
    stepIndex,
    {
      status: 'pending',
      scopeKey: undefined,
      attemptId: undefined,
      revision: undefined,
    },
    { blobRefs: nextRefs },
    hooks.env.now(),
  )
  const committed = await commitJournalRunAsync(committedRun, hooks.env, {
    expectedRevision: dispatchedRun.revision,
  })
  await hooks.blobStore.remove(ref.blobId)
  await bestEffortReleaseTerminalRecord({ store, token: receiptToken, env: hooks.env })
  hooks.onRunUpdated(committed.run, committed.activeRuns)
  return { run: committed.run, ok: true, uploaded: true }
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
    const halted = await haltStepRun(
      currentRun,
      stepIndex,
      uploadedCount > 0,
      `Staged attachment "${ref.fileName}" is missing from local storage and cannot be uploaded.`,
      hooks,
    )
    return { ...halted, uploaded: false }
  }
  const blobScopeKey = transactionBlobScopeKey(
    journalRunEffectScope(currentRun),
    currentRun.runId,
    step.id,
    ref.blobId,
  )
  const uploadIntent = compileMediaObjectUploadIntent({
    moStructure: step.structure,
    moKey: keyValues,
    fileName: stored.fileName,
    mimeType: stored.mimeType,
    bytes: stored.bytes,
  })
  let dispatchedRun = currentRun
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
      intent: uploadIntent,
    },
    allowBestEffortMutations: hooks.env.mutationDurability === 'accept-best-effort',
    terminal: 'retain',
    clock: hooks.env.now,
    createId: () => createUniqueToken('txb-rev'),
    isRejectedError: isThrownNotSentRejection,
    dispatch: async (attempt, signal) => {
      const preCommitAbort = checkStepSendBarrier(hooks, signal)
      if (preCommitAbort !== undefined) {
        return preCommitAbort
      }
      const nextRefs = patchRunBlobRef(currentRun, ref, {
        status: 'pending',
        scopeKey: attempt.scopeKey,
        attemptId: attempt.attemptId,
        revision: attempt.revision,
        message: undefined,
      })
      const claimedRun = updateJournalStep(
        currentRun,
        stepIndex,
        {
          status: 'pending',
          scopeKey: attempt.scopeKey,
          attemptId: attempt.attemptId,
          revision: attempt.revision,
          message: undefined,
        },
        { status: 'running', currentStepIndex: stepIndex, blobRefs: nextRefs },
        hooks.env.now(),
      )
      try {
        const committed = await commitJournalRunAsync(claimedRun, hooks.env, {
          expectedRevision: currentRun.revision,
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
      const postCommitAbort = checkStepSendBarrier(hooks, signal)
      if (postCommitAbort !== undefined) {
        return postCommitAbort
      }
      options.markRemoteAttempted()
      const executed = await executeIntent(attempt, {
        client: hooks.e1.client,
        mediaUploadBytes: stored.bytes,
        expectedKind: 'moUpload',
      })
      if (executed.kind !== 'moUpload') {
        throw new Error(`Unexpected write intent kind "${executed.kind}" for Media Object upload.`)
      }
      const uploaded = executed.result
      if (uploaded.outcome === 'confirmed') {
        return {
          outcome: 'confirmed',
          output: {
            uploaded: true,
            ...(uploaded.sequence !== undefined ? { sequence: uploaded.sequence } : {}),
          },
          message: uploaded.message,
        }
      }
      if (uploaded.outcome === 'rejected') {
        return {
          outcome: 'rejected',
          dispatch: 'sent',
          message: uploaded.message ?? 'JD Edwards rejected the Media Object upload.',
        }
      }
      return {
        outcome: 'uncertain',
        message: uploaded.message ?? 'JD Edwards did not confirm the Media Object upload.',
      }
    },
  })

  return settleSingleUploadedBlob({
    dispatchedRun,
    stepIndex,
    ref,
    store,
    uploadedCount,
    hooks,
    uploadEffect,
  })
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
      scopeKey: undefined,
      attemptId: undefined,
      revision: undefined,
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

  const alreadyUploaded = run.blobRefs.filter(
    (ref) => ref.stepId === step.id && ref.uploaded,
  ).length
  let uploadedCount = alreadyUploaded
  let remoteUploadAttempted = false
  try {
    for (const ref of pendingRefs) {
      if (hooks.beforeStepSend !== undefined && !hooks.beforeStepSend()) {
        return haltStepRun(currentRun, stepIndex, false, 'Session changed before sending.', hooks)
      }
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
    const thrown = classifyThrown(caught)
    const isUnknown = thrown.outcome === 'uncertain' || uploadedCount > 0 || remoteUploadAttempted
    return haltStepRun(currentRun, stepIndex, isUnknown, thrown.message, hooks)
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
function findMissingDependentStepOutput(
  step: TransactionStepSpec,
  run: JournalRunRecord,
): string | undefined {
  if (step.kind === 'forEach' && step.parentStepId?.trim()) {
    const parentId = step.parentStepId.trim()
    if (run.stepOutputs[parentId] === undefined) {
      return `Dependent step "${step.label}" requires confirmed output from parent step "${parentId}", which is missing.`
    }
  }
  const serialized = JSON.stringify(step)
  for (let idx = 0; idx < run.currentStepIndex; idx += 1) {
    const prior = run.steps[idx]
    if (prior === undefined || prior.status !== 'confirmed') {
      continue
    }
    const referencesPrior =
      serialized.includes(`steps.${prior.stepId}`) || serialized.includes(`"steps.${prior.stepId}`)
    if (referencesPrior && run.stepOutputs[prior.stepId] === undefined) {
      return `Dependent step "${step.label}" references output from confirmed step "${prior.stepId}", which is missing.`
    }
  }
  return undefined
}

function hasStepInFlightPriorWork(
  run: JournalRunRecord,
  step: TransactionStepSpec,
  stepRec: JournalRunRecord['steps'][number] | undefined,
): boolean {
  if (stepRec !== undefined && (stepRec.status === 'uncertain' || isJournalStepInFlight(stepRec))) {
    return true
  }
  if (stepRec?.subUnits?.some((u) => u.status === 'uncertain' || isJournalStepInFlight(u))) {
    return true
  }
  return run.blobRefs.some(
    (ref) =>
      ref.stepId === step.id &&
      !ref.uploaded &&
      (ref.status === 'uncertain' ||
        (ref.status === 'pending' && typeof ref.attemptId === 'string' && ref.attemptId !== '')),
  )
}

export async function executeJournalRun(
  initialRun: JournalRunRecord,
  hooks: TransactionExecutionHooks,
): Promise<JournalRunRecord> {
  let run = initialRun
  for (let i = run.currentStepIndex; i < hooks.transaction.steps.length; i += 1) {
    if (hooks.beforeStepSend !== undefined && !hooks.beforeStepSend()) {
      return run
    }
    const step = hooks.transaction.steps[i]
    if (step === undefined) {
      continue
    }
    const missingOutputReason = findMissingDependentStepOutput(step, run)
    if (missingOutputReason !== undefined) {
      return (await haltStepRun(run, i, true, missingOutputReason, hooks)).run
    }
    if (hasStepInFlightPriorWork(run, step, run.steps[i])) {
      return (
        await haltStepRun(
          run,
          i,
          true,
          'Step is still marked in flight from a prior attempt. Verify in JD Edwards before confirming or retrying.',
          hooks,
        )
      ).run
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
