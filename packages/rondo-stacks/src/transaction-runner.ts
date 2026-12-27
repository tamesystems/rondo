import {
  runDurableEffect,
  type ClaimedAttempt,
  type JournalStore,
} from '@tamesystems/durable-effects'
import { assertNever, type EnterpriseOne } from '@tamesystems/rondo-host'

import {
  computeBlobContentId,
  releaseBlobOwnerBestEffort,
  type BlobOwner,
  type BlobUploadInput,
  type StackBlobStore,
} from './blob-store.ts'
import type { StackRuntimeEnv } from './bulk-recovery.ts'
import { classifyThrown } from './classify.ts'
import { acquireDurableScopeAdmissionLock } from './durable-domain.ts'
import {
  compileMediaObjectUploadIntent,
  executeIntent,
  type DurableWriteIntent,
} from './durable-write-capability.ts'
import { evaluateExpr, evaluateText, readPath, type EvalContext } from './eval.ts'
import {
  computeTransactionPlanHash,
  EXECUTION_ENVELOPE_SCHEMA_VERSION,
  type TransactionExecutionEnvelope,
} from './execution-envelope.ts'
import {
  bindingResultToDispatchResult,
  compileBindingWriteIntent,
  type InvokeBindingResult,
} from './invoke-binding.ts'
import {
  createStackMutationJournalStore,
  findBlockingScopeClaimAsync,
} from './mutation-checkpoint-journal.ts'
import { verifyPersistedPlanStepsMatchSpec } from './run-plan.ts'
import {
  captureTransactionStepOutput,
  isJournalStepInFlight,
  journalRunEffectScope,
  transactionBlobScopeKey,
  transactionStepScopeKey,
  updateJournalStep,
  type JournalBlobRef,
  type JournalOutputRepairKind,
  type JournalRunRecord,
  type JournalStepRecord,
} from './mutation-journal.ts'
import { buildOrchestrationPayload, validateRepeatingPayloadLimits } from './payload.ts'
import { freezeJsonClone } from './prepared-dispatch.ts'
import { areStepPrerequisitesConfirmed, type ImmutableRunPlan } from './project-run.ts'
import { runChildEffect, type RunChildEffectResult } from './run-child-effect.ts'
import type { PersistedRunPlan } from './run-plan.ts'
import * as RS from './run-store.ts'
import type {
  MutationBinding,
  OrchestrationBinding,
  QueryBinding,
  StackSpec,
  TransactionSpec,
  TransactionStepSpec,
} from './spec.ts'
import {
  assertRunHeadAndSync,
  executeForEachStep,
  executePrintLabelStep,
  notifyHaltedRunFallback,
  syncHaltedRun,
  syncProjectedRunUpdate,
} from './transaction-foreach.ts'
import { executeFreshnessStep } from './transaction-freshness.ts'

// Durable multi-step client Saga runner (Phase 20 — Wave 2 / R5.3).
// Every mutating orchestration step, binary Media Object upload, and `forEach` unit executes
// through `@tamesystems/durable-effects` `runDurableEffect` with revision-checked run commits,
// guaranteeing atomic claim-before-dispatch and zero automatic replay on unconfirmed writes.

export interface StepEffectCommitmentCheck {
  readonly commitmentKey: string
  readonly destination: string
  readonly canonicalPayload: unknown
  readonly title: string
}

export type StepEffectCommitmentVerifier = (
  check: StepEffectCommitmentCheck,
) => { readonly ok: true } | { readonly ok: false; readonly reason: string }

const HOOK_EFFECT_VERIFIERS = new WeakMap<TransactionExecutionHooks, StepEffectCommitmentVerifier>()

/** Attaches an internal reviewed-effect verifier to a `TransactionExecutionHooks` instance. */
export function attachHookEffectCommitmentVerifier(
  hooks: TransactionExecutionHooks,
  verifier: StepEffectCommitmentVerifier,
): void {
  HOOK_EFFECT_VERIFIERS.set(hooks, verifier)
}

/** Verifies a non-orchestration step effect (`mediaUpload` / `printLabel`) against accepted review commitments. */
export function verifyHookEffectCommitment(
  hooks: TransactionExecutionHooks,
  check: StepEffectCommitmentCheck,
): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  const verifier = HOOK_EFFECT_VERIFIERS.get(hooks)
  return verifier !== undefined ? verifier(check) : { ok: true }
}

const runRetainedEffect: typeof runDurableEffect = (opts) =>
  runDurableEffect({ ...opts, terminal: 'retain' })

export interface TransactionExecutionHooks {
  readonly spec: StackSpec
  readonly transaction: TransactionSpec
  readonly plan: PersistedRunPlan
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
    attempt: ClaimedAttempt,
  ) => Promise<InvokeBindingResult>
  /** Optional pre-claim Policy Enforcement Point checked BEFORE creating a durable journal claim. */
  readonly authorizeMutationStep?:
    | ((
        bindingKey: string,
        binding: MutationBinding,
        resolvedInputs: Readonly<Record<string, unknown>>,
        stepOutputs: Readonly<Record<string, unknown>>,
      ) => { readonly allowed: true } | { readonly allowed: false; readonly reason: string })
    | undefined
  readonly onApplyTargetState: (stateKey: string, value: unknown) => void
  readonly onRunUpdated: (run: JournalRunRecord, activeRuns: readonly JournalRunRecord[]) => void
  /** Optional accessor returning the current in-memory scope runs so halt fallbacks preserve siblings. */
  readonly getActiveRuns?: (() => readonly JournalRunRecord[]) | undefined
  /** Optional ticket-liveness guard bound into each durable attempt permit. */
  readonly beforeStepSend?: (() => boolean) | undefined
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

export { resolveBlobStore } from './blob-store.ts'

function blobOwnerForRef(runId: string, ref: JournalBlobRef): BlobOwner {
  return {
    runId,
    stepId: ref.stepId,
    attachmentIndex: ref.attachmentIndex,
  }
}

/** Persists pending binary files referenced by `mediaUpload` steps with per-owner references. */
export async function stageTransactionBlobs(
  transaction: TransactionSpec,
  state: Readonly<Record<string, unknown>>,
  blobStore: StackBlobStore,
  runId: string,
): Promise<readonly JournalBlobRef[]> {
  const refs: JournalBlobRef[] = []
  try {
    for (const step of transaction.steps) {
      if (step.kind !== 'mediaUpload') {
        continue
      }
      const rawFiles = state[step.filesStateKey]
      if (!Array.isArray(rawFiles)) {
        continue
      }
      let attachmentIndex = 0
      for (const candidate of rawFiles) {
        if (!isBlobUploadInput(candidate)) {
          continue
        }
        const owner: BlobOwner = { runId, stepId: step.id, attachmentIndex }
        const blobId = await blobStore.put(candidate, owner)
        refs.push({
          stepId: step.id,
          attachmentIndex,
          blobId,
          fileName: candidate.fileName,
          mimeType: candidate.mimeType,
          uploaded: false,
        })
        attachmentIndex += 1
      }
    }
    return refs
  } catch (caught: unknown) {
    for (const ref of refs) {
      await releaseBlobOwnerBestEffort(blobStore, ref.blobId, blobOwnerForRef(runId, ref))
    }
    throw caught
  }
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
  outputRepairKind?: JournalOutputRepairKind,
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
            ...(outputRepairKind !== undefined ? { outputRepairKind } : {}),
          }
        : { attemptId: undefined, revision: undefined, outputRepairKind: undefined }),
    },
    { status: isUnknown ? 'paused_unconfirmed' : 'paused_failed', currentStepIndex: stepIndex },
    hooks.env.now(),
  )
  try {
    return await syncHaltedRun(halted, stepIndex, isUnknown, Boolean(tokenPatch), hooks)
  } catch {
    // Storage still holds the pre-dispatch durable claim (which recovers as `paused_unconfirmed`);
    // surface the halted record in memory merged with sibling scope runs without dropping them.
    return notifyHaltedRunFallback(halted, hooks)
  }
}

export function prepareOrchestrationStepPayload(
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

async function settleConfirmedOrchestrationStep(options: {
  readonly dispatchedRun: JournalRunRecord
  readonly stepIndex: number
  readonly step: Extract<TransactionStepSpec, { kind: 'orchestration' }>
  readonly reply: unknown
  readonly extracted: unknown
  readonly receiptToken: {
    readonly scopeKey: string
    readonly attemptId: string
    readonly revision: string
  }
  readonly hooks: TransactionExecutionHooks
}): Promise<{ readonly run: JournalRunRecord; readonly ok: boolean }> {
  const { dispatchedRun, stepIndex, step, reply, extracted, receiptToken, hooks } = options
  // JD Edwards confirmed success: retain the 'confirmed' receipt until the parent run commits.
  // Any post-reply commit error leaves the 'confirmed' receipt intact for recovery instead of
  // demoting a confirmed write into an unrecoverable uncertain state.
  try {
    const capturedOutput = captureStepOutput(reply, extracted)
    if (capturedOutput === undefined && dispatchedRun.stepOutputs[step.id] === undefined) {
      // EnterpriseOne confirmed this step, but captured step output is absent.
      // Retain the durable 'confirmed' receipt and enter explicit no-resend output-repair state.
      return haltStepRun(
        dispatchedRun,
        stepIndex,
        true,
        `JD Edwards confirmed step "${step.label}", but did not return the value needed by the next step. Enter the confirmed value from JD Edwards to continue without resending.`,
        hooks,
        receiptToken,
        'missing-step-output',
      )
    }
    if (step.targetStateKey !== undefined && step.targetStateKey.trim() !== '') {
      hooks.onApplyTargetState(step.targetStateKey, extracted)
    }
    const committed = await syncProjectedRunUpdate(dispatchedRun, hooks)
    return { run: committed, ok: true }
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
  readonly effectResult: RunChildEffectResult<unknown, OrchestrationStepDispatchOutput | undefined>
  readonly dispatchedRun: JournalRunRecord
  readonly stepIndex: number
  readonly step: Extract<TransactionStepSpec, { kind: 'orchestration' }>
  readonly hooks: TransactionExecutionHooks
}): Promise<{ readonly run: JournalRunRecord; readonly ok: boolean }> {
  const { effectResult, dispatchedRun, stepIndex, step, hooks } = options
  if (effectResult.kind === 'conflict' || effectResult.kind === 'error') {
    const token = effectResult.kind === 'conflict' ? effectResult.blockingToken : undefined
    return haltStepRun(
      dispatchedRun,
      stepIndex,
      effectResult.kind === 'conflict',
      effectResult.message,
      hooks,
      token,
    )
  }
  const receiptToken = effectResult.token
  if (effectResult.kind === 'rejected') {
    const halted = await haltStepRun(
      dispatchedRun,
      stepIndex,
      false,
      effectResult.message ?? 'EnterpriseOne rejected this step.',
      hooks,
    )
    return halted
  }
  if (effectResult.kind === 'uncertain') {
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
    reply: effectResult.output?.reply ?? effectResult.output,
    extracted: effectResult.output?.extracted,
    receiptToken,
    hooks,
  })
}

function runDestinationFilter(run: JournalRunRecord) {
  return run.executionEnvelope !== undefined
    ? {
        environment: run.executionEnvelope.environment,
        targetIdentity: run.executionEnvelope.targetIdentity,
      }
    : undefined
}

async function executeOrchestrationStep(
  run: JournalRunRecord,
  stepIndex: number,
  step: Extract<TransactionStepSpec, { kind: 'orchestration' }>,
  hooks: TransactionExecutionHooks,
  headEpoch: number,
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
  if (binding.mode === 'mutation' && hooks.authorizeMutationStep !== undefined) {
    const auth = hooks.authorizeMutationStep(step.binding, binding, frozenInputs, run.stepOutputs)
    if (!auth.allowed) {
      return haltStepRun(run, stepIndex, false, auth.reason, hooks)
    }
  }
  const store = createStackMutationJournalStore(hooks.env)
  const scopeKey = transactionStepScopeKey(journalRunEffectScope(run), run.runId, step.id)
  let dispatchedRun = run

  const intent: DurableWriteIntent | undefined =
    binding.mode === 'mutation'
      ? compileBindingWriteIntent(binding, frozenInputs, {
          preparedPayload: frozenPayload as ReturnType<typeof buildOrchestrationPayload>,
        })
      : undefined
  const runScope = journalRunEffectScope(run)
  const admissionLease =
    binding.mode === 'mutation'
      ? await acquireDurableScopeAdmissionLock(store, hooks.env, runScope)
      : undefined
  let leaseReleased = false
  const releaseAdmission = () => {
    if (!leaseReleased && admissionLease !== undefined) {
      leaseReleased = true
      admissionLease.release()
    }
  }
  let effectResult: RunChildEffectResult<unknown, OrchestrationStepDispatchOutput | undefined>
  try {
    if (binding.mode === 'mutation') {
      const crossBlocking = await findBlockingScopeClaimAsync(
        store,
        runScope,
        scopeKey,
        runDestinationFilter(run),
      )
      if (crossBlocking !== undefined) {
        releaseAdmission()
        return haltStepRun(
          run,
          stepIndex,
          false,
          `Another tab or earlier action has an unresolved ${crossBlocking.status} claim ("${crossBlocking.scopeKey}") in this Stack. Refresh and reconcile before continuing.`,
          hooks,
        )
      }
    }
    effectResult = await runChildEffect<unknown, OrchestrationStepDispatchOutput | undefined>({
      store,
      scopeKey,
      attemptPrefix: 'txs',
      runEffect: runRetainedEffect,
      payload: {
        runId: run.runId,
        stepId: step.id,
        orchestration: binding.name,
        inputs: frozenInputs,
        payload: frozenPayload,
        ...(intent !== undefined ? { intent } : {}),
        ...(run.executionEnvelope !== undefined
          ? { executionEnvelope: run.executionEnvelope }
          : {}),
      },
      admit: () => {
        releaseAdmission()
        return hooks.beforeStepSend !== undefined ? hooks.beforeStepSend() : true
      },
      allowBestEffortMutations: hooks.env.mutationDurability === 'accept-best-effort',
      clock: hooks.env.now,
      onClaimed: async () => {
        dispatchedRun = await assertRunHeadAndSync(run, headEpoch, store, hooks)
      },
      dispatch: async (attempt) => {
        const invoked =
          binding.mode === 'mutation'
            ? await hooks.invokeMutationStep(binding, attempt)
            : await hooks.invokeQueryStep(binding, frozenInputs, frozenPayload)
        const dispatched = bindingResultToDispatchResult(invoked)
        if (dispatched.outcome === 'confirmed') {
          const stepOutput = captureStepOutput(dispatched.output.reply, dispatched.output.extracted)
          return {
            ...dispatched,
            output: stepOutput === undefined ? undefined : { ...dispatched.output, stepOutput },
          }
        }
        return dispatched
      },
    })
  } finally {
    releaseAdmission()
  }

  return settleOrchestrationStepOutcome({
    effectResult,
    dispatchedRun,
    stepIndex,
    step,
    hooks,
  })
}

function patchRunBlobRef(
  run: JournalRunRecord,
  ref: JournalBlobRef,
  patch: Partial<JournalBlobRef>,
): readonly JournalBlobRef[] {
  return run.blobRefs.map((entry) =>
    entry.stepId === ref.stepId && entry.attachmentIndex === ref.attachmentIndex
      ? { ...entry, ...patch }
      : entry,
  )
}

async function settleSingleUploadedBlob(options: {
  readonly dispatchedRun: JournalRunRecord
  readonly stepIndex: number
  readonly ref: JournalBlobRef
  readonly uploadedCount: number
  readonly hooks: TransactionExecutionHooks
  readonly uploadEffect: RunChildEffectResult<unknown, unknown>
}): Promise<{ readonly run: JournalRunRecord; readonly ok: boolean; readonly uploaded: boolean }> {
  const { dispatchedRun, stepIndex, ref, uploadedCount, hooks, uploadEffect } = options
  if (uploadEffect.kind === 'conflict' || uploadEffect.kind === 'error') {
    const token = uploadEffect.kind === 'conflict' ? uploadEffect.blockingToken : undefined
    const isUnknown = uploadEffect.kind === 'conflict' || uploadedCount > 0
    const blobRefs =
      uploadEffect.kind === 'conflict'
        ? patchRunBlobRef(dispatchedRun, ref, {
            status: 'uncertain',
            ...token,
            message: uploadEffect.message,
          })
        : dispatchedRun.blobRefs
    const halted = await haltStepRun(
      { ...dispatchedRun, blobRefs },
      stepIndex,
      isUnknown,
      uploadEffect.message,
      hooks,
      token,
    )
    return { ...halted, uploaded: false }
  }
  const receiptToken = uploadEffect.token
  if (uploadEffect.kind === 'uncertain') {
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
  if (uploadEffect.kind === 'rejected') {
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
    return { ...halted, uploaded: false }
  }
  // Commit uploaded: true FIRST before deleting staged bytes or releasing the 'confirmed' receipt!
  const committed = await syncProjectedRunUpdate(dispatchedRun, hooks)
  await releaseBlobOwnerBestEffort(
    hooks.blobStore,
    ref.blobId,
    blobOwnerForRef(dispatchedRun.runId, ref),
  )
  return { run: committed, ok: true, uploaded: true }
}

async function dispatchSingleBlobUploadAttempt(options: {
  readonly attempt: Parameters<Parameters<typeof runChildEffect>[0]['dispatch']>[0]
  readonly step: Extract<TransactionStepSpec, { kind: 'mediaUpload' }>
  readonly ref: JournalBlobRef
  readonly keyValues: readonly string[]
  readonly stored: {
    readonly fileName: string
    readonly mimeType: string
    readonly bytes: Uint8Array
  }
  readonly hooks: TransactionExecutionHooks
  readonly markRemoteAttempted: () => void
}): Promise<
  | {
      readonly outcome: 'confirmed'
      readonly output: {
        readonly uploaded: true
        readonly moKey: readonly string[]
        readonly sequence?: number | undefined
      }
      readonly message?: string | undefined
    }
  | {
      readonly outcome: 'rejected'
      readonly dispatch: 'sent' | 'not-sent'
      readonly message: string
    }
  | {
      readonly outcome: 'uncertain'
      readonly message: string
    }
> {
  const { attempt, step, ref, keyValues, stored, hooks, markRemoteAttempted } = options
  const actualBlobId = computeBlobContentId({
    bytes: stored.bytes,
    fileName: stored.fileName,
    mimeType: stored.mimeType,
  })
  if (actualBlobId !== ref.blobId) {
    return {
      outcome: 'rejected',
      dispatch: 'not-sent',
      message: `Staged attachment "${stored.fileName}" bytes do not match its reviewed content digest; re-stage and confirm again.`,
    }
  }
  const verified = verifyHookEffectCommitment(hooks, {
    commitmentKey: `${step.id}\0blob:${ref.attachmentIndex}:${ref.blobId}`,
    destination: `F00165:${step.structure}`,
    canonicalPayload: {
      structure: step.structure,
      moKey: keyValues,
      attachmentIndex: ref.attachmentIndex,
      blobId: actualBlobId,
      contentDigest: actualBlobId,
      fileName: stored.fileName,
      mimeType: stored.mimeType,
    },
    title: step.label,
  })
  if (!verified.ok) {
    return { outcome: 'rejected', dispatch: 'not-sent', message: verified.reason }
  }
  const executed = await executeIntent(attempt, {
    client: hooks.e1.client,
    mediaUploadBytes: stored.bytes,
    expectedKind: 'moUpload',
    effectMode: hooks.env.effectMode,
    onHandoffCommitted: markRemoteAttempted,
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
        moKey: keyValues,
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
  readonly headEpoch: number
  readonly markRemoteAttempted: () => void
}): Promise<{ readonly run: JournalRunRecord; readonly ok: boolean; readonly uploaded: boolean }> {
  const { currentRun, stepIndex, step, ref, keyValues, store, uploadedCount, hooks, headEpoch } =
    options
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
  const runScope = journalRunEffectScope(currentRun)
  const blobScopeKey = transactionBlobScopeKey(
    runScope,
    currentRun.runId,
    step.id,
    ref.attachmentIndex,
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
  const admissionLease = await acquireDurableScopeAdmissionLock(store, hooks.env, runScope)
  let leaseReleased = false
  const releaseAdmission = () => {
    if (!leaseReleased) {
      leaseReleased = true
      admissionLease.release()
    }
  }
  let uploadEffect: RunChildEffectResult<
    unknown,
    {
      readonly uploaded: true
      readonly moKey: readonly string[]
      readonly sequence?: number | undefined
    }
  >
  try {
    const crossBlocking = await findBlockingScopeClaimAsync(
      store,
      runScope,
      blobScopeKey,
      runDestinationFilter(currentRun),
    )
    if (crossBlocking !== undefined) {
      releaseAdmission()
      const halted = await haltStepRun(
        currentRun,
        stepIndex,
        false,
        `Another tab or earlier action has an unresolved ${crossBlocking.status} claim ("${crossBlocking.scopeKey}") in this Stack. Refresh and reconcile before continuing.`,
        hooks,
      )
      return { ...halted, uploaded: false }
    }
    uploadEffect = await runChildEffect({
      store,
      scopeKey: blobScopeKey,
      attemptPrefix: 'txb',
      runEffect: runRetainedEffect,
      payload: {
        runId: currentRun.runId,
        stepId: step.id,
        blobId: ref.blobId,
        structure: step.structure,
        moKey: keyValues,
        intent: uploadIntent,
        ...(currentRun.executionEnvelope !== undefined
          ? { executionEnvelope: currentRun.executionEnvelope }
          : {}),
      },
      admit: () => {
        releaseAdmission()
        return hooks.beforeStepSend !== undefined ? hooks.beforeStepSend() : true
      },
      allowBestEffortMutations: hooks.env.mutationDurability === 'accept-best-effort',
      clock: hooks.env.now,
      onClaimed: async () => {
        dispatchedRun = await assertRunHeadAndSync(currentRun, headEpoch, store, hooks)
      },
      dispatch: (attempt) =>
        dispatchSingleBlobUploadAttempt({
          attempt,
          step,
          ref,
          keyValues,
          stored,
          hooks,
          markRemoteAttempted: options.markRemoteAttempted,
        }),
    })
  } finally {
    releaseAdmission()
  }

  return settleSingleUploadedBlob({
    dispatchedRun,
    stepIndex,
    ref,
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

async function executeMediaUploadStep(
  run: JournalRunRecord,
  stepIndex: number,
  step: Extract<TransactionStepSpec, { kind: 'mediaUpload' }>,
  hooks: TransactionExecutionHooks,
  headEpoch: number,
): Promise<{ readonly run: JournalRunRecord; readonly ok: boolean }> {
  const ctx = hooks.getEvalContext(run.stepOutputs)
  const keyValues = step.keyInputs.map((expr) => evaluateText(expr, ctx))
  const pendingRefs = run.blobRefs.filter((ref) => ref.stepId === step.id && !ref.uploaded)
  const store = createStackMutationJournalStore(hooks.env)

  let currentRun: JournalRunRecord
  try {
    currentRun = await syncProjectedRunUpdate(run, hooks)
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
        headEpoch,
        markRemoteAttempted: () => {
          remoteUploadAttempted = true
        },
      })
      currentRun = res.run
      if (!res.ok) {
        return { run: currentRun, ok: false }
      }
      uploadedCount += Number(res.uploaded)
    }
    if (!currentRun.blobRefs.some((b) => b.stepId === step.id)) {
      const outcome = {
        status: 'confirmed' as const,
        output: { uploadedCount, moKey: keyValues },
        message: mediaUploadSuccessMessage(uploadedCount, step.structure),
      }
      const sc = journalRunEffectScope(currentRun)
      await RS.recordLocalStepOutcomeAsync(sc, currentRun.runId, step.id, outcome, hooks.env)
    }
    return { run: await syncProjectedRunUpdate(currentRun, hooks), ok: true }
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
  headEpoch: number,
): Promise<{ readonly run: JournalRunRecord; readonly ok: boolean }> {
  switch (step.kind) {
    case 'orchestration':
      return executeOrchestrationStep(run, stepIndex, step, hooks, headEpoch)
    case 'mediaUpload':
      return executeMediaUploadStep(run, stepIndex, step, hooks, headEpoch)
    case 'forEach':
      return executeForEachStep(run, stepIndex, step, hooks, haltStepRun, headEpoch)
    case 'printLabel':
      return executePrintLabelStep(run, stepIndex, step, hooks, haltStepRun, headEpoch)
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
  planStep: ImmutableRunPlan['steps'][number],
  run: JournalRunRecord,
  plan: ImmutableRunPlan,
): string | undefined {
  if (planStep.dependsOnStepIds.length === 0) {
    return undefined
  }
  const prereqs = areStepPrerequisitesConfirmed(plan, run, planStep.stepId)
  if (prereqs.ok) {
    return undefined
  }
  const dep = run.steps.find((entry) => entry.stepId === prereqs.missingStepId)
  return dep?.status !== 'confirmed'
    ? `Dependent step "${planStep.label}" requires confirmed prerequisite step "${prereqs.missingStepId}".`
    : `Dependent step "${planStep.label}" references output from confirmed step "${prereqs.missingStepId}", which is missing.`
}

function hasStepInFlightPriorWork(
  run: JournalRunRecord,
  step: TransactionStepSpec,
  stepRec: JournalRunRecord['steps'][number] | undefined,
): boolean {
  if (
    stepRec !== undefined &&
    (stepRec.status === 'uncertain' ||
      stepRec.outputRepairKind !== undefined ||
      isJournalStepInFlight(stepRec))
  ) {
    return true
  }
  if (
    stepRec?.subUnits?.some(
      (u) =>
        u.status === 'uncertain' || u.outputRepairKind !== undefined || isJournalStepInFlight(u),
    )
  ) {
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

function validatePlannedStep(
  planStep: ImmutableRunPlan['steps'][number],
  step: TransactionStepSpec | undefined,
  run: JournalRunRecord,
  hooks: TransactionExecutionHooks,
) {
  if (step === undefined || step.kind !== planStep.kind) {
    const message = `Planned step "${planStep.stepId}" is missing from transaction "${hooks.plan.transactionId}".`
    return { ok: false as const, isUnknown: false, message }
  }
  const missing = findMissingDependentStepOutput(planStep, run, hooks.plan)
  if (missing !== undefined) {
    return { ok: false as const, isUnknown: true, message: missing }
  }
  return { ok: true as const, step }
}

function mismatchPersistedStepsMessage(hooks: TransactionExecutionHooks): string | undefined {
  const envelope = hooks.plan.executionEnvelope
  if (envelope === undefined) {
    return `Paused transaction (not-sent): missing persisted execution envelope for "${hooks.plan.transactionId}".`
  }
  const stepIds = new Set(hooks.transaction.steps.map((s) => s.id))
  const missingStep = hooks.plan.steps.find((s) => !stepIds.has(s.stepId))
  if (missingStep !== undefined) {
    return `Paused transaction (not-sent): planned step "${missingStep.stepId}" is missing from transaction "${hooks.plan.transactionId}".`
  }
  const expectedHash = computeTransactionPlanHash(
    hooks.spec,
    hooks.plan.transactionId,
    hooks.transaction,
  )
  if (
    envelope.planHash !== expectedHash ||
    !verifyPersistedPlanStepsMatchSpec(hooks.plan, hooks.spec)
  ) {
    return `Paused transaction (not-sent): persisted step plan for "${hooks.plan.transactionId}" does not match the current Stack definition.`
  }
  return undefined
}

export async function executeJournalRun(
  initialRun: JournalRunRecord,
  hooks: TransactionExecutionHooks,
): Promise<JournalRunRecord> {
  let run = initialRun
  const stepMismatchMessage = mismatchPersistedStepsMessage(hooks)
  if (stepMismatchMessage !== undefined) {
    const stepIdx = Math.min(run.currentStepIndex, Math.max(0, hooks.plan.steps.length - 1))
    return (await haltStepRun(run, stepIdx, false, stepMismatchMessage, hooks)).run
  }
  let activeHeadEpoch: number | undefined
  const stepsById = new Map(hooks.transaction.steps.map((s) => [s.id, s]))
  for (let i = run.currentStepIndex; i < hooks.plan.steps.length; i += 1) {
    if (hooks.beforeStepSend !== undefined && !hooks.beforeStepSend()) {
      return run
    }
    const planStep = hooks.plan.steps[i]
    if (planStep === undefined) {
      continue
    }
    const ready = validatePlannedStep(planStep, stepsById.get(planStep.stepId), run, hooks)
    if (!ready.ok) {
      return (await haltStepRun(run, i, ready.isUnknown, ready.message, hooks)).run
    }
    const { step } = ready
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
    if (activeHeadEpoch === undefined) {
      try {
        const st = createStackMutationJournalStore(hooks.env)
        activeHeadEpoch = (
          await RS.assertRunHeadRunningAsync(journalRunEffectScope(run), run.runId, undefined, st)
        ).head.epoch
      } catch (caught: unknown) {
        const msg = caught instanceof Error ? caught.message : String(caught)
        return (await haltStepRun(run, i, false, msg, hooks)).run
      }
    }
    const result = await dispatchTransactionStep(run, i, step, hooks, activeHeadEpoch)
    run = result.run
    if (!result.ok) {
      return run
    }
  }
  const done = await RS.finalizeCompletedRunForSpecAsync(
    journalRunEffectScope(run),
    run.runId,
    hooks.env,
    hooks.spec,
  )
  return (hooks.onRunUpdated(done.run, done.activeRuns), done.run)
}
