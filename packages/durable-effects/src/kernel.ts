import { createDefaultId } from './default-id.ts'
import {
  AttemptConflictError,
  CheckpointWriteError,
  DurabilityPolicyError,
  isAttemptConflictError,
  isCheckpointWriteError,
} from './errors.ts'
import { parseWireJsonValue } from './canonical-json.ts'
import { mintClaimedAttempt, revokeClaimedAttempt } from './claimed-attempt.ts'
import {
  buildReconciledStepPatch,
  canDiscardQuarantinedRecord,
  canReleaseTerminalRecord,
  decideThrownDispatchOutcome,
  isReconcilableRecord,
  isReconcileVerdictReleased,
  reconcileFallbackMessage,
  resolveRejectedDispatchMode,
  resolveSettlementOutcome,
  shouldReleaseTerminalRecord,
  verdictToStepStatus,
} from './internal-utils.ts'
import { dispatchOwnershipKey } from './ownership.ts'
import {
  validateHandoffOptions,
  type HandoffOptions,
  type ClaimRequest,
  type AttemptToken,
  type ClaimedAttempt,
  type EffectAbortSignal,
  type JournalRecord,
  type JournalStepRecord,
  type JournalStore,
  type Reconciler,
  type ReconcileVerdict,
  type TerminalRecordPolicy,
} from './types.ts'

export type { TerminalRecordPolicy }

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
export interface RunDurableEffectOptions<
  Payload = unknown,
  Output = unknown,
> extends HandoffOptions {
  readonly store: JournalStore
  readonly scopeKey: string
  readonly payload: Payload
  readonly dispatch: (
    attempt: ClaimedAttempt<Payload>,
    signal?: EffectAbortSignal,
  ) => Promise<DispatchResult<Output>>
  readonly signal?: EffectAbortSignal | undefined
  /**
   * Optional synchronous admission predicate bound to the `ClaimedAttempt` permit (e.g.
   * `() => ticket.isCurrent()`). Checked after claim and again inside `consumeClaimedAttempt` /
   * `checkClaimedAttemptAuthority` right at transport handoff.
   */
  readonly admit?: (() => boolean) | undefined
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

/** Recovery must repeat the read-back at or after retryAfterMs (Unix epoch milliseconds). @public */
export interface WriterRetry<Payload = unknown> {
  readonly verdict: 'retry-after'
  readonly retryAfterMs: number
  readonly released: false
  readonly record: JournalRecord<Payload, unknown>
  readonly evidence?: undefined
  readonly message?: undefined
}

/**
 * Result returned by `reconcileAttempt`.
 *
 * @public
 */
export type ReconcileAttemptResult<Payload = unknown, Evidence = unknown> =
  | WriterRetry<Payload>
  | {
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
export type AttestAttemptResult<Payload = unknown, Evidence = unknown> =
  | WriterRetry<Payload>
  | {
      readonly verdict: AttestVerdict
      readonly record: JournalRecord<Payload, unknown> | null
      readonly evidence?: Evidence | undefined
      readonly message?: string | undefined
      /** True when attestation cleared the record. */
      readonly released: boolean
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

function combineAbortSignals(
  callerSignal: EffectAbortSignal | undefined,
  ownershipSignal: EffectAbortSignal | undefined,
): EffectAbortSignal | undefined {
  if (callerSignal === undefined) {
    return ownershipSignal
  }
  if (ownershipSignal === undefined) {
    return callerSignal
  }
  return {
    get aborted(): boolean {
      return callerSignal.aborted || ownershipSignal.aborted
    },
    get reason(): unknown {
      return callerSignal.aborted ? callerSignal.reason : ownershipSignal.reason
    },
  }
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
      `Refusing mutation on scope "${scopeKey}": store durability is "${store.durability}"; best-effort mutations are not enabled.`,
      { durability: store.durability, scopeKey },
    )
  }
}

function assertNotAborted(signal: EffectAbortSignal | undefined): void {
  if (signal?.aborted === true) {
    throw signal.reason !== undefined ? signal.reason : new Error('Durable effect aborted.')
  }
}

function formatErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function claimCheckpointWithTerminalSupersede<Payload>(
  store: JournalStore,
  params: ClaimRequest<Payload>,
  terminal: RunDurableEffectOptions['terminal'],
): Promise<JournalRecord<Payload, unknown>> {
  try {
    return await claimCheckpoint<Payload>(store, params)
  } catch (caught: unknown) {
    if (
      params.expectedRevision === undefined &&
      terminal === 'release' &&
      isAttemptConflictError(caught) &&
      (caught.existingStatus === 'confirmed' || caught.existingStatus === 'rejected') &&
      caught.existingAttemptId !== params.attemptId &&
      caught.actualRevision !== undefined
    ) {
      return await claimCheckpoint<Payload>(store, {
        ...params,
        expectedRevision: caught.actualRevision,
      })
    }
    throw caught
  }
}

async function claimCheckpoint<Payload>(
  store: JournalStore,
  params: ClaimRequest<Payload>,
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

function uncertainCheckpoint<Payload>(claimed: JournalRecord<Payload, unknown>, error: unknown) {
  // The pending claim has no output.
  return { outcome: 'uncertain' as const, record: claimed as JournalRecord<Payload, never>, error }
}

function readDispatchResult<Output>(result: DispatchResult<Output>): DispatchResult<Output> | null {
  const outcome = result?.outcome
  const message = result?.message
  if (message !== undefined && typeof message !== 'string') {
    return null
  }
  switch (outcome) {
    case 'confirmed':
      return 'output' in result ? { outcome, output: result.output, message } : null
    case 'rejected': {
      const dispatch = result.dispatch
      if (dispatch !== undefined && dispatch !== 'sent' && dispatch !== 'not-sent') {
        return null
      }
      return { outcome, dispatch, message, error: result.error }
    }
    case 'uncertain':
      return { outcome, message, error: result.error }
    default:
      return null
  }
}

function monotonicRecordNow(
  rawNowMs: number,
  record: Pick<JournalRecord, 'createdAtMs' | 'updatedAtMs'>,
): number {
  const baseline = Math.max(record.createdAtMs, record.updatedAtMs)
  if (!Number.isFinite(rawNowMs)) {
    return baseline
  }
  return Math.max(rawNowMs, baseline)
}

async function finalizeEffectResult<Payload, Output>(
  store: JournalStore,
  claimed: JournalRecord<Payload, unknown>,
  result: DispatchResult<Output>,
  clock: () => number,
  createId: () => string,
): Promise<DurableEffectResult<Payload, Output>> {
  const settledAtMs = monotonicRecordNow(clock(), claimed)
  if (result.outcome === 'confirmed') {
    const settlement = await settleOrKeepUncertain<Payload, Output>(store, claimed, {
      status: 'confirmed',
      nextRevision: createId(),
      output: result.output,
      message: result.message,
      nowMs: settledAtMs,
    })
    if (resolveSettlementOutcome('confirmed', settlement.settled !== null) !== 'confirmed') {
      return {
        outcome: 'uncertain',
        record: claimed as JournalRecord<Payload, Output>,
        error: settlement.error,
        message: 'Effect confirmed remotely, but settlement checkpoint could not be persisted.',
      }
    }
    return {
      outcome: 'confirmed',
      record: settlement.settled as JournalRecord<Payload, Output>,
      output: result.output,
      message: result.message,
    }
  }

  if (result.outcome === 'rejected') {
    const dispatch = resolveRejectedDispatchMode(result.dispatch)
    const settlement = await settleOrKeepUncertain<Payload, Output>(store, claimed, {
      status: 'rejected',
      nextRevision: createId(),
      message: result.message,
      nowMs: settledAtMs,
    })
    if (resolveSettlementOutcome('rejected', settlement.settled !== null) !== 'rejected') {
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
      record: settlement.settled as JournalRecord<Payload, Output>,
      error: result.error,
      message: result.message,
    }
  }

  const settlement = await settleOrKeepUncertain<Payload, Output>(store, claimed, {
    status: 'uncertain',
    nextRevision: createId(),
    message: result.message,
    nowMs: settledAtMs,
  })
  return {
    outcome: 'uncertain',
    record: settlement.settled ?? (claimed as JournalRecord<Payload, Output>),
    error: result.error,
    message: result.message,
  }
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
  const { store, scopeKey, admit } = options
  const { maxHandoffMs, settleGraceMs } = validateHandoffOptions(options)
  assertDurabilityPolicy(store, scopeKey, options.allowBestEffortMutations)
  assertNotAborted(options.signal)
  const ownership = requireOwnership(store, scopeKey)

  const clock = options.clock ?? Date.now
  const createId = options.createId ?? createDefaultId
  const attemptId = options.attemptId ?? createId()

  // Acquire backend-scoped dispatch ownership BEFORE committing the `'pending'` checkpoint so
  // no concurrent reconciler can ever observe an unowned live pending record.
  const result = await ownership.hold(
    dispatchOwnershipKey(scopeKey, attemptId),
    async (ownershipSignal, ownershipFence): Promise<DurableEffectResult<Payload, Output>> => {
      const effectiveSignal = combineAbortSignals(options.signal, ownershipSignal)
      assertNotAborted(effectiveSignal)
      const frozenPayload =
        options.payload === undefined
          ? (undefined as Payload)
          : (parseWireJsonValue(options.payload) as Payload)
      const claimed = await claimCheckpointWithTerminalSupersede<Payload>(
        store,
        {
          scopeKey,
          attemptId,
          nextRevision: createId(),
          expectedRevision: options.expectedRevision,
          maxHandoffMs,
          settleGraceMs,
          payload: frozenPayload,
          stepIndex: 0,
          steps: [],
          nowMs: clock(),
        },
        options.terminal,
      )

      if (effectiveSignal?.aborted === true) {
        return await finalizeEffectResult(
          store,
          claimed,
          {
            outcome: 'rejected',
            dispatch: 'not-sent',
            error: effectiveSignal.reason,
            message: 'Effect aborted before dispatch.',
          },
          clock,
          createId,
        )
      }

      let admitted: boolean
      let admissionError: unknown
      try {
        admitted = admit === undefined || admit() === true
      } catch (caught) {
        admitted = false
        admissionError = caught
      }
      if (!admitted) {
        return await finalizeEffectResult(
          store,
          claimed,
          {
            outcome: 'rejected',
            dispatch: 'not-sent',
            error: admissionError,
            message: 'Session changed before sending.',
          },
          clock,
          createId,
        )
      }

      let dispatchResult: DispatchResult<Output>
      const claimedAttempt = mintClaimedAttempt(claimed, {
        signal: effectiveSignal,
        admit,
        fence: ownershipFence,
        clock,
      })
      try {
        try {
          dispatchResult = await options.dispatch(claimedAttempt, effectiveSignal)
        } finally {
          revokeClaimedAttempt(claimedAttempt)
        }
      } catch (caught) {
        try {
          const decision = decideThrownDispatchOutcome(options.isRejectedError?.(caught) === true)
          dispatchResult = { ...decision, error: caught, message: formatErrorMessage(caught) }
        } catch {
          return uncertainCheckpoint(claimed, caught)
        }
      }

      try {
        const result = readDispatchResult(dispatchResult)
        if (result === null) {
          return uncertainCheckpoint(claimed, dispatchResult)
        }
        return await finalizeEffectResult(store, claimed, result, clock, createId)
      } catch (caught) {
        return uncertainCheckpoint(claimed, caught)
      }
    },
  )

  if (shouldReleaseTerminalRecord(options.terminal, result.outcome)) {
    await bestEffortClearTerminalRecord(store, result.record.scopeKey, result.record.revision)
  }
  return result
}

type ReconcileTarget = Pick<
  ReconcileAttemptOptions,
  'store' | 'scopeKey' | 'attemptId' | 'expectedRevision'
>

async function loadUnresolvedForReconcile<Payload>(
  options: ReconcileTarget,
): Promise<JournalRecord<Payload, unknown>> {
  await assertNotActivelyDispatching(
    options.store,
    options.scopeKey,
    options.attemptId,
    options.expectedRevision,
  )
  const current = await options.store.read<Payload, unknown>(options.scopeKey)
  if (
    current === null ||
    !isReconcilableRecord(current, options.attemptId, options.expectedRevision)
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
  options: ReconcileTarget & Pick<ReconcileAttemptOptions, 'releaseMode'>,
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
  const fallbackMessage = reconcileFallbackMessage(check.verdict)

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
    released: isReconcileVerdictReleased(check.verdict),
  }
}

function resolvePendingWindowDeadline(
  current: JournalRecord<unknown, unknown>,
  scopeKey: string,
): number | undefined {
  if (current.status !== 'pending') {
    return undefined
  }
  if (current.handoffDeadlineMs === undefined || current.settleGraceMs === undefined) {
    throw new CheckpointWriteError('Pending attempt is missing its handoff window.', { scopeKey })
  }
  return current.handoffDeadlineMs + current.settleGraceMs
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
  const { store, scopeKey, attemptId, expectedRevision, releaseMode, signal, reconciler } = options
  const target = { store, scopeKey, attemptId, expectedRevision, releaseMode }
  assertDurabilityPolicy(store, scopeKey, options.allowBestEffortMutations)
  assertNotAborted(signal)

  const clock = options.clock ?? Date.now
  const createId = options.createId ?? createDefaultId
  const current = await loadUnresolvedForReconcile<Payload>(target)
  // Absence must be observed after the window, even if a slow read-back returns later.
  const rawObservedAtMs = clock()
  const clockRolledBack = !Number.isFinite(rawObservedAtMs) || rawObservedAtMs < current.createdAtMs
  const observedAtMs = clockRolledBack ? current.createdAtMs : rawObservedAtMs
  const retryAfterMs = resolvePendingWindowDeadline(current, scopeKey)
  const { verdict, evidence, message } = await reconciler(current, signal)
  const check = { verdict, evidence, message }
  await assertNotActivelyDispatching(store, scopeKey, attemptId, expectedRevision, current.revision)
  assertNotAborted(signal)
  const windowStillOpen =
    retryAfterMs !== undefined && (clockRolledBack || observedAtMs < retryAfterMs)
  if (windowStillOpen && check.verdict === 'absent') {
    return { verdict: 'retry-after', retryAfterMs, record: current, released: false }
  }
  if (windowStillOpen && check.verdict === 'unknown') {
    // Keep the pending fence across inconclusive probes by other handles.
    return { ...check, record: current, released: false }
  }
  return applyReconcileVerdict(
    target,
    current,
    check,
    monotonicRecordNow(clock(), current),
    createId,
  )
}

const ATTEST_VERDICTS = new Set<AttestVerdict>(['confirmed', 'absent', 'discard-quarantined'])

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
  const {
    store,
    verdict,
    terminal,
    evidence,
    message,
    signal,
    allowBestEffortMutations,
    clock,
    createId,
  } = options
  const { scopeKey, attemptId, revision } = options.token
  const token = { scopeKey, attemptId, revision }
  if (!ATTEST_VERDICTS.has(verdict)) {
    throw new TypeError('Invalid attestation verdict.')
  }
  assertValidAttemptToken(token)
  assertDurabilityPolicy(store, scopeKey, allowBestEffortMutations)
  assertNotAborted(signal)

  await assertNotActivelyDispatching(store, scopeKey, attemptId, revision)

  if (verdict === 'discard-quarantined') {
    const current = await store.read<Payload, unknown>(scopeKey)
    if (!canDiscardQuarantinedRecord(current, token)) {
      throw new AttemptConflictError(
        `Cannot discard quarantined record on scope "${scopeKey}": record is missing, not quarantined, or token is stale.`,
        {
          scopeKey,
          existingAttemptId: current?.attemptId,
          existingStatus: current?.status,
          expectedRevision: revision,
          actualRevision: current?.revision,
        },
      )
    }
    await store.clear(scopeKey, revision, { allowQuarantined: true })
    return {
      verdict: 'discard-quarantined',
      record: null,
      evidence,
      message,
      released: true,
    }
  }

  const reconciled = await reconcileAttempt<Payload, Evidence>({
    store,
    scopeKey,
    attemptId,
    expectedRevision: revision,
    allowBestEffortMutations,
    signal,
    releaseMode: 'reject',
    clock,
    createId,
    reconciler: async () => ({
      verdict,
      evidence,
      message,
    }),
  })
  if (reconciled.verdict === 'retry-after') {
    return reconciled
  }
  const cleared =
    terminal !== 'retain' &&
    reconciled.record !== null &&
    (await bestEffortClearTerminalRecord(store, scopeKey, reconciled.record.revision))
  return {
    verdict,
    record: cleared ? null : reconciled.record,
    evidence,
    message,
    released: cleared,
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
  if (!canReleaseTerminalRecord(current, token)) {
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
