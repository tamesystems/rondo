import {
  AttemptConflictError,
  CheckpointWriteError,
  DurabilityPolicyError,
  isAttemptConflictError,
  isCheckpointWriteError,
} from './errors.ts'
import { createDefaultId } from './default-id.ts'
import { dispatchOwnershipKey } from './ownership.ts'
import {
  mintClaimedAttempt,
  revokeClaimedAttempt,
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
 * Policy governing persisted terminal (`'confirmed'` / `'rejected'`) records after settlement.
 *
 * - `'retain'`: keeps the terminal receipt persisted until explicitly cleared via `releaseTerminalRecord`.
 * - `'release'`: best-effort clears the terminal record after settlement releases ownership.
 *
 * @public
 */
export type TerminalRecordPolicy = 'retain' | 'release'

/**
 * Outcome returned by a caller-supplied `dispatch` callback in `runDurableEffect`.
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
   * Controls whether settled terminal (`'confirmed'` / `'rejected'`) records are retained as
   * receipts (`'retain'`, default) or best-effort cleared (`'release'`) after releasing dispatch
   * ownership. Unresolved (`'pending'` / `'uncertain'`) records are never cleared.
   */
  readonly terminal?: TerminalRecordPolicy | undefined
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
   * Controls whether settled terminal (`'confirmed'` / `'rejected'`) records are retained
   * (`'retain'`) or cleared (`'release'`, default) after attestation (ignored for
   * `'discard-quarantined'`, which always deletes the quarantined record).
   */
  readonly terminal?: TerminalRecordPolicy | undefined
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
 * Options for `releaseTerminalRecord`, clearing a retained terminal (`'confirmed'` or `'rejected'`)
 * journal receipt strictly bound to its immutable `(scopeKey, attemptId, revision)` token.
 *
 * @public
 */
export interface ReleaseTerminalRecordOptions {
  readonly store: JournalStore
  readonly token: AttemptToken
  readonly allowBestEffortMutations?: boolean | undefined
  readonly signal?: EffectAbortSignal | undefined
}

function requireOwnership(store: JournalStore, scopeKey: string) {
  const ownership = store.ownership
  if (
    ownership === undefined ||
    typeof ownership.hold !== 'function' ||
    typeof ownership.isHeld !== 'function'
  ) {
    throw new CheckpointWriteError(
      `JournalStore for scope "${scopeKey}" is missing required backend-scoped ownership.`,
      { scopeKey },
    )
  }
  return ownership
}

async function holdDispatchOwnership<T>(
  store: JournalStore,
  scopeKey: string,
  attemptId: string,
  work: () => Promise<T>,
): Promise<T> {
  const ownership = requireOwnership(store, scopeKey)
  return ownership.hold(dispatchOwnershipKey(scopeKey, attemptId), work)
}

async function isActiveDispatch(
  store: JournalStore,
  scopeKey: string,
  attemptId: string,
): Promise<boolean> {
  const ownership = requireOwnership(store, scopeKey)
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

  // Acquire backend-scoped dispatch ownership BEFORE committing the `'pending'` checkpoint so
  // no concurrent reconciler can ever observe an unowned live pending record.
  const result = await holdDispatchOwnership(
    options.store,
    options.scopeKey,
    attemptId,
    async (): Promise<DurableEffectResult<Payload, Output>> => {
      assertNotAborted(options.signal)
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
      } finally {
        revokeClaimedAttempt(claimedAttempt)
      }

      return await finalizeEffectResult(options.store, claimed, dispatchResult, clock, createId)
    },
  )

  if (options.terminal === 'release' && result.outcome !== 'uncertain') {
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
  if (options.terminal !== 'retain' && reconciled.record !== null) {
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

/**
 * Releases a retained terminal (`'confirmed'` or `'rejected'`) journal receipt strictly bound
 * to its immutable `(scopeKey, attemptId, revision)` token after parent/outbox state commits.
 *
 * Rejects with `AttemptConflictError` if the stored record is missing, non-terminal, or has a
 * mismatched `attemptId` / `revision`.
 *
 * @public
 */
export async function releaseTerminalRecord(
  options: ReleaseTerminalRecordOptions,
): Promise<boolean> {
  const { store, token } = options
  assertValidAttemptToken(token)
  assertDurabilityPolicy(store, token.scopeKey, options.allowBestEffortMutations)
  assertNotAborted(options.signal)

  const current = await store.read(token.scopeKey)
  if (
    current === null ||
    (current.status !== 'confirmed' && current.status !== 'rejected') ||
    current.attemptId !== token.attemptId ||
    current.revision !== token.revision
  ) {
    throw new AttemptConflictError(
      `Cannot release terminal record on scope "${token.scopeKey}": record is missing, non-terminal, or token is stale.`,
      {
        scopeKey: token.scopeKey,
        existingAttemptId: current?.attemptId,
        existingStatus: current?.status,
        expectedRevision: token.revision,
        actualRevision: current?.revision,
      },
    )
  }
  await store.clear(token.scopeKey, token.revision)
  return true
}
