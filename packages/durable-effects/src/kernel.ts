import {
  AttemptConflictError,
  CheckpointWriteError,
  DurabilityPolicyError,
  isAttemptConflictError,
  isCheckpointWriteError,
} from './errors.ts'
import { createDefaultId } from './default-id.ts'
import { isBlockingStatus } from './internal-utils.ts'
import { dispatchOwnershipKey } from './ownership.ts'
import {
  mintClaimedAttempt,
  type AttemptToken,
  type ClaimedAttempt,
  type EffectAbortSignal,
  type JournalRecord,
  type JournalStepRecord,
  type JournalStore,
  type Reconciler,
  type ReconcileVerdict,
} from './types.ts'

/**
 * Outcome returned by a caller-supplied `dispatch` callback in `runDurableEffect` or
 * `runDurableSteps`.
 *
 * @public
 */
export type DispatchResult<Output = unknown> =
  | {
      readonly outcome: 'confirmed'
      readonly output: Output
      readonly message?: string | undefined
    }
  | {
      readonly outcome: 'rejected'
      readonly dispatch?: 'not-sent' | 'sent' | undefined
      readonly message?: string | undefined
      readonly error?: unknown
    }
  | {
      readonly outcome: 'uncertain'
      readonly message?: string | undefined
      readonly error?: unknown
    }

/**
 * Options for `runDurableEffect`.
 *
 * @public
 */
export interface RunDurableEffectOptions<Payload = unknown, Output = unknown> {
  readonly store: JournalStore
  readonly scopeKey: string
  readonly payload: Payload
  readonly dispatch: (
    attempt: ClaimedAttempt<Payload>,
    signal?: EffectAbortSignal,
  ) => Promise<DispatchResult<Output>>
  readonly signal?: EffectAbortSignal | undefined
  readonly expectedRevision?: string | undefined
  readonly allowBestEffortMutations?: boolean | undefined
  /**
   * When `false`, best-effort clears the settled terminal (`'confirmed'` / `'rejected'`) record
   * after releasing dispatch ownership. Unresolved (`'pending'` / `'uncertain'`) records are
   * never cleared. Defaults to `true`.
   */
  readonly retainTerminal?: boolean | undefined
  readonly attemptId?: string | undefined
  readonly clock?: (() => number) | undefined
  readonly createId?: (() => string) | undefined
  readonly isRejectedError?: ((error: unknown) => boolean) | undefined
}

/**
 * Result returned by `runDurableEffect`.
 *
 * @public
 */
export type DurableEffectResult<Payload = unknown, Output = unknown> =
  | {
      readonly outcome: 'confirmed'
      readonly record: JournalRecord<Payload, Output>
      readonly output: Output
      readonly message?: string | undefined
    }
  | {
      readonly outcome: 'rejected'
      readonly dispatch: 'not-sent' | 'sent'
      readonly record: JournalRecord<Payload, Output>
      readonly error?: unknown
      readonly message?: string | undefined
    }
  | {
      readonly outcome: 'uncertain'
      readonly record: JournalRecord<Payload, Output>
      readonly error?: unknown
      readonly message?: string | undefined
    }

/**
 * Options for `reconcileAttempt`.
 *
 * @public
 */
export interface ReconcileAttemptOptions<Payload = unknown, Evidence = unknown> {
  readonly store: JournalStore
  readonly scopeKey: string
  readonly attemptId: string
  readonly expectedRevision: string
  readonly reconciler: Reconciler<Payload, Evidence>
  readonly signal?: EffectAbortSignal | undefined
  readonly allowBestEffortMutations?: boolean | undefined
  readonly releaseMode?: 'reject' | 'clear' | undefined
  readonly clock?: (() => number) | undefined
  readonly createId?: (() => string) | undefined
}

/**
 * Result returned by `reconcileAttempt`.
 *
 * @public
 */
export interface ReconcileAttemptResult<Payload = unknown, Evidence = unknown> {
  readonly verdict: ReconcileVerdict
  readonly record: JournalRecord<Payload, unknown> | null
  readonly evidence?: Evidence | undefined
  readonly message?: string | undefined
  /** True when the scope is no longer locked by the unresolved attempt. */
  readonly released: boolean
}

/**
 * Operator attestation verdict accepted by `attestAttempt`.
 *
 * @public
 */
export type AttestVerdict = 'confirmed' | 'absent' | 'discard-quarantined'

/**
 * Options for `attestAttempt`.
 *
 * @public
 */
export interface AttestAttemptOptions<Evidence = unknown> {
  readonly store: JournalStore
  /** Required exact immutable `(scopeKey, attemptId, revision)` claim token. */
  readonly token: AttemptToken
  readonly verdict: AttestVerdict
  readonly evidence?: Evidence | undefined
  readonly message?: string | undefined
  readonly signal?: EffectAbortSignal | undefined
  readonly allowBestEffortMutations?: boolean | undefined
  /**
   * When `true`, retains the settled terminal (`'confirmed'` / `'rejected'`) record instead of
   * clearing it after settlement (ignored for `'discard-quarantined'`, which always deletes the
   * quarantined record). Defaults to `false`.
   */
  readonly retainTerminal?: boolean | undefined
  readonly clock?: (() => number) | undefined
  readonly createId?: (() => string) | undefined
}

/**
 * Result returned by `attestAttempt`.
 *
 * @public
 */
export interface AttestAttemptResult<Payload = unknown, Evidence = unknown> {
  readonly verdict: AttestVerdict
  readonly record: JournalRecord<Payload, unknown> | null
  readonly evidence?: Evidence | undefined
  readonly message?: string | undefined
  readonly released: true
}

/**
 * Context passed to each step's `dispatch` callback in `runDurableSteps`.
 *
 * @public
 */
export interface DurableStepContext<Payload = unknown> {
  readonly record: ClaimedAttempt<Payload>
  readonly stepId: string
  readonly stepIndex: number
  readonly payload: Payload
  readonly stepOutputs: Readonly<Record<string, unknown>>
}

/**
 * Definition of one sequential step inside `runDurableSteps`.
 *
 * @public
 */
export interface DurableStepDefinition<Payload = unknown, Output = unknown> {
  readonly stepId: string
  readonly dispatch: (
    context: DurableStepContext<Payload>,
    signal?: EffectAbortSignal,
  ) => Promise<DispatchResult<Output>>
}

/**
 * Options for `runDurableSteps`.
 *
 * @public
 */
export interface RunDurableStepsOptions<Payload = unknown> {
  readonly store: JournalStore
  readonly scopeKey: string
  readonly payload: Payload
  readonly steps: readonly DurableStepDefinition<Payload>[]
  readonly signal?: EffectAbortSignal | undefined
  readonly expectedRevision?: string | undefined
  readonly allowBestEffortMutations?: boolean | undefined
  readonly resume?: boolean | undefined
  readonly clock?: (() => number) | undefined
  readonly createId?: (() => string) | undefined
  readonly isRejectedError?: ((error: unknown) => boolean) | undefined
}

/**
 * Result returned by `runDurableSteps`.
 *
 * @public
 */
export interface DurableStepsResult<Payload = unknown> {
  readonly outcome: 'confirmed' | 'rejected' | 'uncertain'
  readonly record: JournalRecord<Payload, Readonly<Record<string, unknown>>>
  readonly completedSteps: number
  readonly failedStepIndex?: number | undefined
  readonly stepOutputs: Readonly<Record<string, unknown>>
  readonly error?: unknown
  readonly message?: string | undefined
}

async function holdDispatchOwnership<T>(
  store: JournalStore,
  scopeKey: string,
  attemptId: string,
  work: () => Promise<T>,
): Promise<T> {
  const ownership = store.ownership
  if (ownership === undefined) {
    return work()
  }
  return ownership.hold(dispatchOwnershipKey(scopeKey, attemptId), work)
}

async function isActiveDispatch(
  store: JournalStore,
  scopeKey: string,
  attemptId: string,
): Promise<boolean> {
  const ownership = store.ownership
  if (ownership === undefined) {
    return false
  }
  return await ownership.isHeld(dispatchOwnershipKey(scopeKey, attemptId))
}

async function assertNotActivelyDispatching(
  store: JournalStore,
  scopeKey: string,
  attemptId: string,
  expectedRevision: string,
  actualRevision?: string,
): Promise<void> {
  if (await isActiveDispatch(store, scopeKey, attemptId)) {
    throw new AttemptConflictError(
      `Cannot reconcile scope "${scopeKey}": attempt "${attemptId}" is still actively dispatching.`,
      {
        scopeKey,
        existingAttemptId: attemptId,
        existingStatus: 'pending',
        expectedRevision,
        actualRevision,
      },
    )
  }
}

async function bestEffortClearTerminalRecord(
  store: JournalStore,
  scopeKey: string,
  revision: string,
): Promise<boolean> {
  try {
    await store.clear(scopeKey, revision)
    return true
  } catch {
    // Settled terminal (`confirmed` / `rejected`) records are already non-blocking.
    return false
  }
}

function assertDurabilityPolicy(
  store: JournalStore,
  scopeKey: string,
  allowBestEffortMutations: boolean | undefined,
): void {
  if (store.durability !== 'strict' && allowBestEffortMutations !== true) {
    throw new DurabilityPolicyError(
      `Refusing mutation on scope "${scopeKey}": store durability is "${store.durability}". Pass allowBestEffortMutations: true to opt in explicitly.`,
      { durability: store.durability, scopeKey },
    )
  }
}

function assertNotAborted(signal: EffectAbortSignal | undefined): void {
  if (signal?.aborted === true) {
    throw signal.reason !== undefined ? signal.reason : new Error('Durable effect aborted.')
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function formatErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function claimCheckpoint<Payload>(
  store: JournalStore,
  params: {
    readonly scopeKey: string
    readonly attemptId: string
    readonly nextRevision: string
    readonly expectedRevision: string | undefined
    readonly payload: Payload
    readonly stepIndex: number
    readonly steps: readonly JournalStepRecord[]
    readonly output?: unknown
    readonly nowMs: number
  },
): Promise<JournalRecord<Payload, unknown>> {
  try {
    return await store.claim<Payload, unknown>(params)
  } catch (caught: unknown) {
    if (isAttemptConflictError(caught) || isCheckpointWriteError(caught)) {
      throw caught
    }
    throw new CheckpointWriteError(
      `Failed to persist pending checkpoint for scope "${params.scopeKey}" before dispatch.`,
      { cause: caught, scopeKey: params.scopeKey },
    )
  }
}

async function settleOrKeepUncertain<Payload, Output>(
  store: JournalStore,
  claimed: JournalRecord<Payload, unknown>,
  request: {
    readonly status: 'confirmed' | 'rejected' | 'uncertain'
    readonly nextRevision: string
    readonly stepIndex?: number | undefined
    readonly steps?: readonly JournalStepRecord[] | undefined
    readonly output?: Output | undefined
    readonly message?: string | undefined
    readonly nowMs: number
  },
): Promise<{
  readonly settled: JournalRecord<Payload, Output> | null
  readonly error?: unknown
}> {
  try {
    const settled = await store.settle<Payload, Output>({
      scopeKey: claimed.scopeKey,
      attemptId: claimed.attemptId,
      expectedRevision: claimed.revision,
      nextRevision: request.nextRevision,
      status: request.status,
      stepIndex: request.stepIndex,
      steps: request.steps,
      output: request.output,
      message: request.message,
      nowMs: request.nowMs,
    })
    return { settled }
  } catch (caught: unknown) {
    return { settled: null, error: caught }
  }
}

async function finalizeEffectResult<Payload, Output>(
  store: JournalStore,
  claimed: JournalRecord<Payload, unknown>,
  result: DispatchResult<Output>,
  clock: () => number,
  createId: () => string,
): Promise<DurableEffectResult<Payload, Output>> {
  if (result.outcome === 'confirmed') {
    const settlement = await settleOrKeepUncertain<Payload, Output>(store, claimed, {
      status: 'confirmed',
      nextRevision: createId(),
      output: result.output,
      message: result.message,
      nowMs: clock(),
    })
    if (settlement.settled === null) {
      return {
        outcome: 'uncertain',
        record: claimed as JournalRecord<Payload, Output>,
        error: settlement.error,
        message: 'Effect confirmed remotely, but settlement checkpoint could not be persisted.',
      }
    }
    return {
      outcome: 'confirmed',
      record: settlement.settled,
      output: result.output,
      message: result.message,
    }
  }

  if (result.outcome === 'rejected') {
    const dispatch: 'not-sent' | 'sent' = result.dispatch === 'not-sent' ? 'not-sent' : 'sent'
    const settlement = await settleOrKeepUncertain<Payload, Output>(store, claimed, {
      status: 'rejected',
      nextRevision: createId(),
      message: result.message,
      nowMs: clock(),
    })
    if (settlement.settled === null) {
      return {
        outcome: 'uncertain',
        record: claimed as JournalRecord<Payload, Output>,
        error: settlement.error,
        message: 'Effect rejected, but settlement checkpoint could not be persisted.',
      }
    }
    return {
      outcome: 'rejected',
      dispatch,
      record: settlement.settled,
      error: result.error,
      message: result.message,
    }
  }

  const settlement = await settleOrKeepUncertain<Payload, Output>(store, claimed, {
    status: 'uncertain',
    nextRevision: createId(),
    message: result.message,
    nowMs: clock(),
  })
  return {
    outcome: 'uncertain',
    record: settlement.settled ?? (claimed as JournalRecord<Payload, Output>),
    error: result.error,
    message: result.message,
  }
}

async function handleThrownDispatch<Payload, Output>(
  store: JournalStore,
  claimed: JournalRecord<Payload, unknown>,
  caught: unknown,
  isRejectedError: ((error: unknown) => boolean) | undefined,
  clock: () => number,
  createId: () => string,
): Promise<DurableEffectResult<Payload, Output>> {
  const rejected = isRejectedError?.(caught) === true
  const message = formatErrorMessage(caught)
  if (rejected) {
    return finalizeEffectResult(
      store,
      claimed,
      { outcome: 'rejected', dispatch: 'not-sent', error: caught, message },
      clock,
      createId,
    )
  }
  return finalizeEffectResult(
    store,
    claimed,
    { outcome: 'uncertain', error: caught, message },
    clock,
    createId,
  )
}

/**
 * Executes a single side effect with strict checkpoint-before-dispatch durability.
 *
 * Invariants:
 * 1. Fails closed with `DurabilityPolicyError` on `best-effort` storage unless
 *    `allowBestEffortMutations: true` is passed.
 * 2. Atomically claims and commits a `'pending'` checkpoint BEFORE calling `dispatch`.
 *    Storage or conflict errors throw `CheckpointWriteError` / `AttemptConflictError` and
 *    guarantee `dispatch` never runs.
 * 3. Any ambiguous error, timeout, or post-ack settlement write failure settles or stays in
 *    `'uncertain'` (keeping the unresolved checkpoint intact) and NEVER auto-replays.
 *
 * @public
 */
export async function runDurableEffect<Payload = unknown, Output = unknown>(
  options: RunDurableEffectOptions<Payload, Output>,
): Promise<DurableEffectResult<Payload, Output>> {
  assertDurabilityPolicy(options.store, options.scopeKey, options.allowBestEffortMutations)
  assertNotAborted(options.signal)

  const clock = options.clock ?? Date.now
  const createId = options.createId ?? createDefaultId
  const attemptId = options.attemptId ?? createId()

  const claimed = await claimCheckpoint<Payload>(options.store, {
    scopeKey: options.scopeKey,
    attemptId,
    nextRevision: createId(),
    expectedRevision: options.expectedRevision,
    payload: options.payload,
    stepIndex: 0,
    steps: [],
    nowMs: clock(),
  })

  const result = await holdDispatchOwnership(
    options.store,
    claimed.scopeKey,
    claimed.attemptId,
    async (): Promise<DurableEffectResult<Payload, Output>> => {
      if (options.signal?.aborted === true) {
        return await finalizeEffectResult(
          options.store,
          claimed,
          {
            outcome: 'rejected',
            dispatch: 'not-sent',
            error: options.signal.reason,
            message: 'Effect aborted before dispatch.',
          },
          clock,
          createId,
        )
      }

      let dispatchResult: DispatchResult<Output>
      const claimedAttempt = mintClaimedAttempt(claimed)
      try {
        dispatchResult = await options.dispatch(claimedAttempt, options.signal)
      } catch (caught: unknown) {
        return await handleThrownDispatch(
          options.store,
          claimed,
          caught,
          options.isRejectedError,
          clock,
          createId,
        )
      }

      return await finalizeEffectResult(options.store, claimed, dispatchResult, clock, createId)
    },
  )

  if (options.retainTerminal === false && result.outcome !== 'uncertain') {
    await bestEffortClearTerminalRecord(
      options.store,
      result.record.scopeKey,
      result.record.revision,
    )
  }
  return result
}

function patchStepAt(
  steps: readonly JournalStepRecord[],
  index: number,
  patch: Partial<JournalStepRecord>,
  nowMs: number,
): readonly JournalStepRecord[] {
  return steps.map((step, idx) =>
    idx === index ? { ...step, ...patch, updatedAtMs: nowMs } : step,
  )
}

function verdictToStepStatus(verdict: ReconcileVerdict): 'confirmed' | 'rejected' | 'uncertain' {
  switch (verdict) {
    case 'confirmed':
      return 'confirmed'
    case 'absent':
      return 'rejected'
    case 'unknown':
      return 'uncertain'
  }
}

function buildReconciledStepPatch(
  current: JournalRecord<unknown, unknown>,
  verdict: ReconcileVerdict,
  evidence: unknown,
  message: string | undefined,
  nowMs: number,
): {
  readonly stepIndex: number
  readonly steps: readonly JournalStepRecord[]
  readonly output: unknown
} {
  const activeStep = current.steps[current.stepIndex]
  if (activeStep === undefined) {
    return {
      stepIndex: current.stepIndex,
      steps: current.steps,
      output: verdict === 'confirmed' ? evidence : current.output,
    }
  }
  const nextStatus = verdictToStepStatus(verdict)
  const nextSteps = patchStepAt(
    current.steps,
    current.stepIndex,
    {
      status: nextStatus,
      output: verdict === 'confirmed' ? evidence : activeStep.output,
      message,
    },
    nowMs,
  )
  const priorOutputs =
    isPlainRecord(current.output) && !Array.isArray(current.output) ? current.output : {}
  const nextOutput =
    verdict === 'confirmed' ? { ...priorOutputs, [activeStep.stepId]: evidence } : priorOutputs
  return {
    stepIndex: verdict === 'confirmed' ? current.stepIndex + 1 : current.stepIndex,
    steps: nextSteps,
    output: nextOutput,
  }
}

async function loadUnresolvedForReconcile<Payload>(
  options: ReconcileAttemptOptions<Payload, unknown>,
): Promise<JournalRecord<Payload, unknown>> {
  await assertNotActivelyDispatching(
    options.store,
    options.scopeKey,
    options.attemptId,
    options.expectedRevision,
  )
  const current = await options.store.read<Payload, unknown>(options.scopeKey)
  const isUnresolved = current?.status === 'pending' || current?.status === 'uncertain'
  if (
    current === null ||
    !isUnresolved ||
    current.attemptId !== options.attemptId ||
    current.revision !== options.expectedRevision
  ) {
    throw new AttemptConflictError(
      `Cannot reconcile scope "${options.scopeKey}": attempt or revision is stale or not unresolved.`,
      {
        scopeKey: options.scopeKey,
        existingAttemptId: current?.attemptId,
        existingStatus: current?.status,
        expectedRevision: options.expectedRevision,
        actualRevision: current?.revision,
      },
    )
  }
  await assertNotActivelyDispatching(
    options.store,
    options.scopeKey,
    options.attemptId,
    options.expectedRevision,
    current.revision,
  )
  return current
}

async function applyReconcileVerdict<Payload, Evidence>(
  options: ReconcileAttemptOptions<Payload, Evidence>,
  current: JournalRecord<Payload, unknown>,
  check: {
    readonly verdict: ReconcileVerdict
    readonly evidence?: Evidence | undefined
    readonly message?: string | undefined
  },
  nowMs: number,
  createId: () => string,
): Promise<ReconcileAttemptResult<Payload, Evidence>> {
  const stepUpdate = buildReconciledStepPatch(
    current,
    check.verdict,
    check.evidence,
    check.message,
    nowMs,
  )

  const nextStatus = verdictToStepStatus(check.verdict)
  let fallbackMessage: string | undefined
  if (check.verdict === 'unknown') {
    fallbackMessage = 'Reconciliation inconclusive; attempt remains locked.'
  } else if (check.verdict === 'absent') {
    fallbackMessage = 'Reconciled as absent remotely; ready for a new explicit attempt.'
  }

  const settled = await options.store.settle<Payload, unknown>({
    scopeKey: options.scopeKey,
    attemptId: options.attemptId,
    expectedRevision: options.expectedRevision,
    nextRevision: createId(),
    status: nextStatus,
    stepIndex: stepUpdate.stepIndex,
    steps: stepUpdate.steps,
    output: stepUpdate.output,
    message: check.message ?? fallbackMessage,
    nowMs,
  })
  if (check.verdict === 'absent' && options.releaseMode === 'clear') {
    await options.store.clear(options.scopeKey, settled.revision)
    return {
      verdict: 'absent',
      record: null,
      evidence: check.evidence,
      message: check.message,
      released: true,
    }
  }
  return {
    verdict: check.verdict,
    record: settled,
    evidence: check.evidence,
    message: check.message,
    released: check.verdict !== 'unknown',
  }
}

/**
 * Reconciles an unresolved (`'pending'` or `'uncertain'`) attempt bound strictly to its
 * `attemptId` and `expectedRevision` using a caller-supplied `Reconciler`.
 *
 * - `'confirmed'` atomically settles the journal to `'confirmed'`.
 * - `'unknown'` keeps the attempt locked in `'uncertain'`.
 * - `'absent'` records verified non-execution and unlocks the scope ONLY for an explicit new
 *   operator-approved attempt; it NEVER triggers automatic replay.
 *
 * @public
 */
export async function reconcileAttempt<Payload = unknown, Evidence = unknown>(
  options: ReconcileAttemptOptions<Payload, Evidence>,
): Promise<ReconcileAttemptResult<Payload, Evidence>> {
  assertDurabilityPolicy(options.store, options.scopeKey, options.allowBestEffortMutations)
  assertNotAborted(options.signal)

  const clock = options.clock ?? Date.now
  const createId = options.createId ?? createDefaultId
  const current = await loadUnresolvedForReconcile(options)
  const check = await options.reconciler(current, options.signal)
  await assertNotActivelyDispatching(
    options.store,
    options.scopeKey,
    options.attemptId,
    options.expectedRevision,
    current.revision,
  )
  return applyReconcileVerdict(options, current, check, clock(), createId)
}

function assertValidAttemptToken(token: AttemptToken): void {
  if (
    token.scopeKey.trim().length === 0 ||
    token.attemptId.trim().length === 0 ||
    token.revision.trim().length === 0
  ) {
    throw new AttemptConflictError(
      'Cannot attest attempt without an immutable (scopeKey, attemptId, revision) token.',
      {
        scopeKey: token.scopeKey,
        existingAttemptId: token.attemptId,
        expectedRevision: token.revision,
      },
    )
  }
}

/**
 * Single authorized release path for unresolved (`'pending'` / `'uncertain'`) and
 * `'quarantined'` journal records.
 *
 * Requires an exact immutable `(scopeKey, attemptId, revision)` token, verifies via the store's
 * backend-scoped ownership port that the attempt is not actively dispatching, and atomically
 * settles (`'confirmed'` / `'absent'`) or discards (`'discard-quarantined'`) the record.
 *
 * @public
 */
export async function attestAttempt<Payload = unknown, Evidence = unknown>(
  options: AttestAttemptOptions<Evidence>,
): Promise<AttestAttemptResult<Payload, Evidence>> {
  const { store, token, verdict } = options
  assertValidAttemptToken(token)
  assertDurabilityPolicy(store, token.scopeKey, options.allowBestEffortMutations)
  assertNotAborted(options.signal)

  await assertNotActivelyDispatching(store, token.scopeKey, token.attemptId, token.revision)

  if (verdict === 'discard-quarantined') {
    const current = await store.read<Payload, unknown>(token.scopeKey)
    if (
      current === null ||
      current.status !== 'quarantined' ||
      current.attemptId !== token.attemptId ||
      current.revision !== token.revision
    ) {
      throw new AttemptConflictError(
        `Cannot discard quarantined record on scope "${token.scopeKey}": record is missing, not quarantined, or token is stale.`,
        {
          scopeKey: token.scopeKey,
          existingAttemptId: current?.attemptId,
          existingStatus: current?.status,
          expectedRevision: token.revision,
          actualRevision: current?.revision,
        },
      )
    }
    await store.clear(token.scopeKey, token.revision, { allowQuarantined: true })
    return {
      verdict: 'discard-quarantined',
      record: null,
      evidence: options.evidence,
      message: options.message,
      released: true,
    }
  }

  const reconciled = await reconcileAttempt<Payload, Evidence>({
    store,
    scopeKey: token.scopeKey,
    attemptId: token.attemptId,
    expectedRevision: token.revision,
    allowBestEffortMutations: options.allowBestEffortMutations,
    signal: options.signal,
    releaseMode: 'reject',
    clock: options.clock,
    createId: options.createId,
    reconciler: async () => ({
      verdict,
      evidence: options.evidence,
      message: options.message,
    }),
  })
  if (options.retainTerminal !== true && reconciled.record !== null) {
    const cleared = await bestEffortClearTerminalRecord(
      store,
      token.scopeKey,
      reconciled.record.revision,
    )
    return {
      verdict,
      record: cleared ? null : reconciled.record,
      evidence: options.evidence,
      message: options.message,
      released: true,
    }
  }
  return {
    verdict,
    record: reconciled.record,
    evidence: options.evidence,
    message: options.message,
    released: true,
  }
}

function validateStepDefinitions<Payload>(steps: readonly DurableStepDefinition<Payload>[]): void {
  if (steps.length === 0) {
    throw new RangeError('runDurableSteps requires at least one step definition.')
  }
  const seen = new Set<string>()
  for (const step of steps) {
    if (step.stepId.trim().length === 0) {
      throw new RangeError('Every durable step must have a non-empty stepId.')
    }
    if (seen.has(step.stepId)) {
      throw new RangeError(`Duplicate durable stepId "${step.stepId}".`)
    }
    seen.add(step.stepId)
  }
}

function canResumeExistingSteps<Payload>(
  existing: JournalRecord<Payload, unknown>,
  steps: readonly DurableStepDefinition<Payload>[],
): boolean {
  if (existing.steps.length !== steps.length || existing.stepIndex >= steps.length) {
    return false
  }
  for (let i = 0; i < steps.length; i += 1) {
    const existingStep = existing.steps[i]
    const defStep = steps[i]
    if (
      existingStep === undefined ||
      defStep === undefined ||
      existingStep.stepId !== defStep.stepId
    ) {
      return false
    }
    if (i < existing.stepIndex && existingStep.status !== 'confirmed') {
      return false
    }
  }
  return true
}

function collectCompletedStepOutputs(
  stepRecords: readonly JournalStepRecord[],
  completedCount: number,
): Record<string, unknown> {
  const outputs: Record<string, unknown> = {}
  for (let i = 0; i < completedCount; i += 1) {
    const entry = stepRecords[i]
    if (entry !== undefined && entry.output !== undefined) {
      outputs[entry.stepId] = entry.output
    }
  }
  return outputs
}

interface InitialStepPlan {
  readonly startIndex: number
  readonly stepRecords: readonly JournalStepRecord[]
  readonly stepOutputs: Record<string, unknown>
  readonly currentRevision: string | undefined
}

async function resolveInitialStepPlan<Payload>(
  options: RunDurableStepsOptions<Payload>,
  nowMs: number,
): Promise<InitialStepPlan> {
  const existing = await options.store.read<Payload, unknown>(options.scopeKey)
  if (existing !== null) {
    if (options.expectedRevision !== undefined && existing.revision !== options.expectedRevision) {
      throw new AttemptConflictError(
        `Revision mismatch while starting durable steps for scope "${options.scopeKey}".`,
        {
          scopeKey: options.scopeKey,
          existingAttemptId: existing.attemptId,
          existingStatus: existing.status,
          expectedRevision: options.expectedRevision,
          actualRevision: existing.revision,
        },
      )
    }
    if (isBlockingStatus(existing.status)) {
      throw new AttemptConflictError(
        `Scope "${options.scopeKey}" is locked by ${existing.status} attempt "${existing.attemptId}".`,
        {
          scopeKey: options.scopeKey,
          existingAttemptId: existing.attemptId,
          existingStatus: existing.status,
          expectedRevision: options.expectedRevision,
          actualRevision: existing.revision,
        },
      )
    }
    if (options.resume !== false && canResumeExistingSteps(existing, options.steps)) {
      return {
        startIndex: existing.stepIndex,
        stepRecords: existing.steps,
        stepOutputs: collectCompletedStepOutputs(existing.steps, existing.stepIndex),
        currentRevision: existing.revision,
      }
    }
  } else if (options.expectedRevision !== undefined) {
    throw new AttemptConflictError(
      `Revision mismatch while starting durable steps for scope "${options.scopeKey}": no existing record.`,
      {
        scopeKey: options.scopeKey,
        expectedRevision: options.expectedRevision,
      },
    )
  }

  return {
    startIndex: 0,
    stepRecords: options.steps.map((step) => ({
      stepId: step.stepId,
      status: 'pending',
      attempts: 0,
      updatedAtMs: nowMs,
    })),
    stepOutputs: {},
    currentRevision: existing?.revision,
  }
}

async function executeSingleStep<Payload>(
  options: RunDurableStepsOptions<Payload>,
  step: DurableStepDefinition<Payload>,
  stepIndex: number,
  stepRecords: readonly JournalStepRecord[],
  stepOutputs: Record<string, unknown>,
  expectedRevision: string | undefined,
  clock: () => number,
  createId: () => string,
): Promise<{
  readonly outcome: 'confirmed' | 'rejected' | 'uncertain'
  readonly record: JournalRecord<Payload, Readonly<Record<string, unknown>>>
  readonly stepRecords: readonly JournalStepRecord[]
  readonly error?: unknown
  readonly message?: string | undefined
}> {
  const prevAttempts = stepRecords[stepIndex]?.attempts ?? 0
  const stepAttemptId = createId()
  const claimNow = clock()
  const claimedSteps = patchStepAt(
    stepRecords,
    stepIndex,
    { status: 'pending', attemptId: stepAttemptId, attempts: prevAttempts + 1, message: undefined },
    claimNow,
  )

  const claimed = await claimCheckpoint<Payload>(options.store, {
    scopeKey: options.scopeKey,
    attemptId: stepAttemptId,
    nextRevision: createId(),
    expectedRevision,
    payload: options.payload,
    stepIndex,
    steps: claimedSteps,
    output: { ...stepOutputs },
    nowMs: claimNow,
  })

  return await holdDispatchOwnership(
    options.store,
    claimed.scopeKey,
    claimed.attemptId,
    async () => {
      let result: DispatchResult<unknown>
      const claimedAttempt = mintClaimedAttempt(claimed)
      try {
        result = await step.dispatch(
          {
            record: claimedAttempt,
            stepId: step.stepId,
            stepIndex,
            payload: options.payload,
            stepOutputs: { ...stepOutputs },
          },
          options.signal,
        )
      } catch (caught: unknown) {
        const rejected = options.isRejectedError?.(caught) === true
        result = rejected
          ? {
              outcome: 'rejected',
              dispatch: 'not-sent',
              error: caught,
              message: formatErrorMessage(caught),
            }
          : { outcome: 'uncertain', error: caught, message: formatErrorMessage(caught) }
      }

      const settleNow = clock()
      if (result.outcome === 'confirmed') {
        stepOutputs[step.stepId] = result.output
        const confirmedSteps = patchStepAt(
          claimedSteps,
          stepIndex,
          { status: 'confirmed', output: result.output, message: result.message },
          settleNow,
        )
        const settlement = await settleOrKeepUncertain<Payload, Readonly<Record<string, unknown>>>(
          options.store,
          claimed,
          {
            status: 'confirmed',
            nextRevision: createId(),
            stepIndex: stepIndex + 1,
            steps: confirmedSteps,
            output: { ...stepOutputs },
            message: result.message,
            nowMs: settleNow,
          },
        )
        if (settlement.settled === null) {
          return {
            outcome: 'uncertain',
            record: claimed as JournalRecord<Payload, Readonly<Record<string, unknown>>>,
            stepRecords: claimedSteps,
            error: settlement.error,
            message: 'Step confirmed remotely, but settlement checkpoint could not be persisted.',
          }
        }
        return {
          outcome: 'confirmed',
          record: settlement.settled,
          stepRecords: confirmedSteps,
          message: result.message,
        }
      }

      const haltStatus = result.outcome === 'rejected' ? 'rejected' : 'uncertain'
      const haltedSteps = patchStepAt(
        claimedSteps,
        stepIndex,
        { status: haltStatus, message: result.message },
        settleNow,
      )
      const settlement = await settleOrKeepUncertain<Payload, Readonly<Record<string, unknown>>>(
        options.store,
        claimed,
        {
          status: haltStatus,
          nextRevision: createId(),
          stepIndex,
          steps: haltedSteps,
          output: { ...stepOutputs },
          message: result.message,
          nowMs: settleNow,
        },
      )
      if (settlement.settled === null) {
        return {
          outcome: 'uncertain',
          record: claimed as JournalRecord<Payload, Readonly<Record<string, unknown>>>,
          stepRecords: claimedSteps,
          error: settlement.error ?? result.error,
          message: result.message,
        }
      }
      return {
        outcome: haltStatus,
        record: settlement.settled,
        stepRecords: haltedSteps,
        error: result.error,
        message: result.message,
      }
    },
  )
}

/**
 * Executes a sequential multi-step durable journal built on the same checkpoint-before-dispatch
 * and revision-checked settlement invariants as `runDurableEffect`.
 *
 * Halts immediately at the first `'rejected'` or `'uncertain'` step, persists completed step
 * outputs before advancing, and resumes cleanly from the next pending step after explicit
 * reconciliation without re-running previously confirmed steps.
 *
 * @public
 */
export async function runDurableSteps<Payload = unknown>(
  options: RunDurableStepsOptions<Payload>,
): Promise<DurableStepsResult<Payload>> {
  assertDurabilityPolicy(options.store, options.scopeKey, options.allowBestEffortMutations)
  validateStepDefinitions(options.steps)
  assertNotAborted(options.signal)

  const clock = options.clock ?? Date.now
  const createId = options.createId ?? createDefaultId

  const plan = await resolveInitialStepPlan(options, clock())
  let stepRecords = plan.stepRecords
  let currentRevision = plan.currentRevision
  const stepOutputs = plan.stepOutputs
  let lastRecord: JournalRecord<Payload, Readonly<Record<string, unknown>>> | undefined

  for (let i = plan.startIndex; i < options.steps.length; i += 1) {
    assertNotAborted(options.signal)
    const step = options.steps[i]
    if (step === undefined) {
      continue
    }
    const stepResult = await executeSingleStep(
      options,
      step,
      i,
      stepRecords,
      stepOutputs,
      currentRevision,
      clock,
      createId,
    )
    lastRecord = stepResult.record
    stepRecords = stepResult.stepRecords
    currentRevision = stepResult.record.revision
    if (stepResult.outcome !== 'confirmed') {
      return {
        outcome: stepResult.outcome,
        record: stepResult.record,
        completedSteps: i,
        failedStepIndex: i,
        stepOutputs: { ...stepOutputs },
        error: stepResult.error,
        message: stepResult.message,
      }
    }
  }

  if (lastRecord === undefined) {
    throw new AttemptConflictError(
      `No executable steps remained for scope "${options.scopeKey}".`,
      { scopeKey: options.scopeKey },
    )
  }

  return {
    outcome: 'confirmed',
    record: lastRecord,
    completedSteps: options.steps.length,
    stepOutputs: { ...stepOutputs },
  }
}
