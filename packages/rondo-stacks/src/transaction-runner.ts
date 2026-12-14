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
  updateJournalStep,
  upsertJournalRunAsync,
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

// Durable multi-step client Saga runner (Phase 20 — Wave 2).
// Guarantees checkpoint-before-dispatch on every step, `$step.<id>.*` output chaining across
// orchestration & binary Media Object upload steps, and zero automatic replay on unconfirmed writes.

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

async function haltStepRun(
  run: JournalRunRecord,
  stepIndex: number,
  isUnknown: boolean,
  message: string,
  hooks: TransactionExecutionHooks,
): Promise<{ readonly run: JournalRunRecord; readonly ok: false }> {
  const halted = updateJournalStep(
    run,
    stepIndex,
    { status: isUnknown ? 'unconfirmed' : 'failed', message },
    { status: isUnknown ? 'paused_unconfirmed' : 'paused_failed', currentStepIndex: stepIndex },
    hooks.env.now(),
  )
  try {
    hooks.onRunUpdated(halted, await upsertJournalRunAsync(halted, hooks.env))
  } catch {
    // Storage still holds the pre-dispatch `dispatched` record (which recovers as `paused_unconfirmed`);
    // surface the halted record in memory without turning a confirmed/dispatched step into `paused_failed`.
    hooks.onRunUpdated(halted, [halted])
  }
  return { run: halted, ok: false }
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

  // Checkpoint `dispatched` + frozen payload durably BEFORE sending the AIS write.
  const prevAttempts = run.steps[stepIndex]?.attempts ?? 0
  const dispatched = updateJournalStep(
    run,
    stepIndex,
    {
      status: 'dispatched',
      attempts: prevAttempts + 1,
      preparedInputs: frozenInputs,
      preparedPayload: frozenPayload,
      message: undefined,
    },
    { status: 'running', currentStepIndex: stepIndex },
    hooks.env.now(),
  )
  hooks.onRunUpdated(dispatched, await upsertJournalRunAsync(dispatched, hooks.env))

  let reply: unknown
  let extracted: unknown
  try {
    const res = await hooks.invokeStepBinding(binding, frozenInputs, frozenPayload)
    reply = res.reply
    extracted = res.extracted
  } catch (caught: unknown) {
    const message = caught instanceof Error ? caught.message : String(caught)
    return haltStepRun(dispatched, stepIndex, caught instanceof OutcomeUnknownError, message, hooks)
  }

  const outcome = classifyJdeMutationOutcome(reply)
  if (outcome.status !== 'success') {
    return haltStepRun(dispatched, stepIndex, outcome.status === 'unknown', outcome.message, hooks)
  }

  // JD Edwards confirmed success: any post-reply state/settlement error MUST halt as `paused_unconfirmed`
  // (never `paused_failed`) so resuming can never double-dispatch an already-confirmed step.
  try {
    if (step.targetStateKey !== undefined && step.targetStateKey.trim() !== '') {
      hooks.onApplyTargetState(step.targetStateKey, extracted)
    }
    const nextOutputs = {
      ...dispatched.stepOutputs,
      [step.id]: captureStepOutput(reply, extracted),
    }
    const succeeded = updateJournalStep(
      dispatched,
      stepIndex,
      { status: 'succeeded', message: outcome.message },
      { currentStepIndex: stepIndex + 1, stepOutputs: nextOutputs },
      hooks.env.now(),
    )
    hooks.onRunUpdated(succeeded, await upsertJournalRunAsync(succeeded, hooks.env))
    return { run: succeeded, ok: true }
  } catch (caught: unknown) {
    const detail = caught instanceof Error ? caught.message : String(caught)
    return haltStepRun(
      dispatched,
      stepIndex,
      true,
      `EnterpriseOne confirmed this step, but saving the local journal failed (${detail}). Verify in JD Edwards before continuing.`,
      hooks,
    )
  }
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

  const prevAttempts = run.steps[stepIndex]?.attempts ?? 0
  let currentRun = updateJournalStep(
    run,
    stepIndex,
    { status: 'dispatched', attempts: prevAttempts + 1, message: undefined },
    { status: 'running', currentStepIndex: stepIndex },
    hooks.env.now(),
  )
  hooks.onRunUpdated(currentRun, await upsertJournalRunAsync(currentRun, hooks.env))

  let uploadedCount = 0
  let remoteUploadAttempted = false
  try {
    for (const ref of pendingRefs) {
      const stored = await hooks.blobStore.get(ref.blobId)
      if (stored === undefined) {
        continue
      }
      remoteUploadAttempted = true
      await uploadMediaObjectFile(hooks.e1.client, {
        moStructure: step.structure,
        moKey: keyValues,
        fileName: stored.fileName,
        mimeType: stored.mimeType,
        bytes: stored.bytes,
      })
      await hooks.blobStore.remove(ref.blobId)
      uploadedCount += 1
      const nextRefs = currentRun.blobRefs.map((entry) =>
        entry.stepId === ref.stepId && entry.blobId === ref.blobId
          ? { ...entry, uploaded: true }
          : entry,
      )
      currentRun = { ...currentRun, blobRefs: nextRefs, updatedAt: hooks.env.now() }
      hooks.onRunUpdated(currentRun, await upsertJournalRunAsync(currentRun, hooks.env))
    }

    const nextOutputs = {
      ...currentRun.stepOutputs,
      [step.id]: { uploadedCount, moKey: keyValues },
    }
    const succeeded = updateJournalStep(
      currentRun,
      stepIndex,
      {
        status: 'succeeded',
        message:
          uploadedCount > 0
            ? `Uploaded ${uploadedCount} attachment(s) to ${step.structure}.`
            : `No pending attachments for ${step.structure}.`,
      },
      { currentStepIndex: stepIndex + 1, stepOutputs: nextOutputs },
      hooks.env.now(),
    )
    hooks.onRunUpdated(succeeded, await upsertJournalRunAsync(succeeded, hooks.env))
    return { run: succeeded, ok: true }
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
 * Never re-runs previously succeeded steps (`0..currentStepIndex - 1`) and refuses
 * to auto-dispatch any step or sub-unit whose journal status is still `dispatched`.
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
    const hasDispatchedUnit = stepRec?.subUnits?.some((u) => u.status === 'dispatched') === true
    if (stepRec?.status === 'dispatched' || hasDispatchedUnit) {
      const halted = await haltStepRun(
        run,
        i,
        true,
        'Step is still marked dispatched from a prior attempt. Verify in JD Edwards before confirming or retrying.',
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
  const active = await upsertJournalRunAsync(completed, hooks.env)
  hooks.onRunUpdated(completed, active)
  return completed
}
