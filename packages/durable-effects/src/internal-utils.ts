import { AttemptConflictError, CheckpointWriteError } from './errors.ts'
import {
  JOURNAL_RECORD_VERSION,
  encodeJournalRecord,
  type AttemptToken,
  type ClaimRequest,
  type EffectOutcome,
  type JournalRecord,
  type JournalRecordStatus,
  type JournalStepRecord,
  type ReconcileVerdict,
  type SettleRequest,
  type TerminalRecordPolicy,
} from './types.ts'

const KEY_UNITS_MAX = 16_384
const ROW_BYTES_MAX = 33_554_432
const SURROGATE_RE = /[\uD800-\uDFFF]/u

const ALLOWED_SETTLE_TRANSITIONS: Readonly<
  Partial<Record<JournalRecordStatus, ReadonlySet<EffectOutcome>>>
> = {
  pending: new Set<EffectOutcome>(['confirmed', 'rejected', 'uncertain']),
  uncertain: new Set<EffectOutcome>(['confirmed', 'rejected', 'uncertain']),
}

const VERDICT_TO_OUTCOME: Readonly<Record<ReconcileVerdict, EffectOutcome>> = {
  confirmed: 'confirmed',
  absent: 'rejected',
  unknown: 'uncertain',
}

const RECONCILE_FALLBACK_MESSAGES: Readonly<Partial<Record<ReconcileVerdict, string>>> = {
  unknown: 'Reconciliation inconclusive; attempt remains locked.',
  absent: 'Reconciled as absent remotely; ready for a new explicit attempt.',
}

/**
 * Returns true when `status` blocks claiming any new attempt on the same scope.
 *
 * @public
 */
export function isBlockingStatus(status: JournalRecordStatus): boolean {
  return status === 'pending' || status === 'uncertain' || status === 'quarantined'
}

/**
 * Returns true iff the protocol transition table permits settling a record from `from` to `to`.
 * Terminal (`'confirmed'`, `'rejected'`) and `'quarantined'` records can never be re-settled.
 *
 * @public
 */
export function canSettleTransition(from: JournalRecordStatus, to: EffectOutcome): boolean {
  return ALLOWED_SETTLE_TRANSITIONS[from]?.has(to) === true
}

/** Maps a reconciliation verdict to its durable settlement/step outcome. */
export function verdictToStepStatus(verdict: ReconcileVerdict): EffectOutcome {
  return VERDICT_TO_OUTCOME[verdict]
}

/** Returns the default operator message when a reconciler omits one. */
export function reconcileFallbackMessage(verdict: ReconcileVerdict): string | undefined {
  return RECONCILE_FALLBACK_MESSAGES[verdict]
}

/** Returns true when a reconciliation verdict unlocks the scope for subsequent work. */
export function isReconcileVerdictReleased(verdict: ReconcileVerdict): boolean {
  return verdict !== 'unknown'
}

/** Returns true when a settled terminal outcome should be best-effort released under `policy`. */
export function shouldReleaseTerminalRecord(
  policy: TerminalRecordPolicy | undefined,
  outcome: EffectOutcome,
): boolean {
  return policy === 'release' && outcome !== 'uncertain'
}

/** Normalizes rejected dispatch evidence, failing closed to `'sent'` when omitted. */
export function resolveRejectedDispatchMode(
  dispatch: 'not-sent' | 'sent' | undefined,
): 'not-sent' | 'sent' {
  return dispatch === 'not-sent' ? 'not-sent' : 'sent'
}

/** Downgrades any settlement outcome to `'uncertain'` when the settlement checkpoint write fails. */
export function resolveSettlementOutcome(
  requested: EffectOutcome,
  settledPersisted: boolean,
): EffectOutcome {
  return settledPersisted ? requested : 'uncertain'
}

/** Maps a thrown dispatch classification predicate to a fail-closed durable outcome. */
export function decideThrownDispatchOutcome(
  isRejected: boolean,
):
  | { readonly outcome: 'rejected'; readonly dispatch: 'not-sent' }
  | { readonly outcome: 'uncertain' } {
  return isRejected ? { outcome: 'rejected', dispatch: 'not-sent' } : { outcome: 'uncertain' }
}

/** Returns true iff `record` is unresolved (`pending`/`uncertain`) and matches the exact token. */
export function isReconcilableRecord(
  record: JournalRecord<unknown, unknown> | null,
  attemptId: string,
  expectedRevision: string,
): boolean {
  const status = record?.status
  return (
    (status === 'pending' || status === 'uncertain') &&
    record?.attemptId === attemptId &&
    record?.revision === expectedRevision
  )
}

/** Returns true iff `record` is `'quarantined'` and matches the exact immutable token. */
export function canDiscardQuarantinedRecord(
  record: JournalRecord<unknown, unknown> | null,
  token: AttemptToken,
): boolean {
  return (
    record?.status === 'quarantined' &&
    record?.attemptId === token.attemptId &&
    record?.revision === token.revision
  )
}

/** Returns true iff `record` is terminal (`confirmed`/`rejected`) and matches the exact token. */
export function canReleaseTerminalRecord(
  record: JournalRecord<unknown, unknown> | null,
  token: AttemptToken,
): boolean {
  const status = record?.status
  return (
    (status === 'confirmed' || status === 'rejected') &&
    record?.attemptId === token.attemptId &&
    record?.revision === token.revision
  )
}

function isPlainObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Computes the next step index, step ledger, and merged step output for a reconciled record. */
export function buildReconciledStepPatch(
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
  const nextSteps = current.steps.map((step, idx) =>
    idx === current.stepIndex
      ? {
          ...step,
          status: nextStatus,
          output: verdict === 'confirmed' ? evidence : step.output,
          message,
          updatedAtMs: nowMs,
        }
      : step,
  )
  const priorOutputs = isPlainObjectRecord(current.output) ? current.output : {}
  const nextOutput =
    verdict === 'confirmed' ? { ...priorOutputs, [activeStep.stepId]: evidence } : priorOutputs
  return {
    stepIndex: verdict === 'confirmed' ? current.stepIndex + 1 : current.stepIndex,
    steps: nextSteps,
    output: nextOutput,
  }
}

/** Validates a scope key against empty strings, length limits, and unpaired UTF-16 surrogates. */
export function assertValidScopeKey(scopeKey: string): void {
  if (scopeKey.trim().length === 0) {
    throw new CheckpointWriteError('Journal scopeKey must be a non-empty string.', { scopeKey })
  }
  if (scopeKey.length > KEY_UNITS_MAX || SURROGATE_RE.test(scopeKey)) {
    throw new CheckpointWriteError('Journal scopeKey is invalid or exceeds key length limits.', {
      scopeKey,
    })
  }
}

/** Computes UTF-8 byte length using pure ES2022 without requiring DOM `TextEncoder` types. */
export function utf8ByteLength(text: string): number {
  let bytes = 0
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code <= 0x7f) {
      bytes += 1
    } else if (code <= 0x7ff) {
      bytes += 2
    } else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4
      i += 1
    } else {
      bytes += 3
    }
  }
  return bytes
}

/** Validates serialized JSON size before writing to durable storage. */
export function serializeCheckedRecord(
  scopeKey: string,
  record: JournalRecord<unknown, unknown>,
): string {
  let encoded: string
  try {
    encoded = encodeJournalRecord(record)
  } catch (caught: unknown) {
    throw new CheckpointWriteError('Journal record could not be serialized.', {
      cause: caught,
      scopeKey,
    })
  }
  if (utf8ByteLength(scopeKey) + utf8ByteLength(encoded) > ROW_BYTES_MAX) {
    throw new CheckpointWriteError('Journal record exceeds maximum storage byte limit.', {
      scopeKey,
    })
  }
  return encoded
}

/**
 * Validates claim preconditions against `existing` and produces the next `'pending'` record.
 * - Blocks claiming over `'pending'`, `'uncertain'`, or `'quarantined'` records.
 * - Forbids silently overwriting an unconsumed retained terminal (`'confirmed'` / `'rejected'`)
 *   receipt unless the caller explicitly supplies the matching `expectedRevision`.
 */
export function computeClaimRecord<Payload, Output>(
  existing: JournalRecord<unknown, unknown> | null,
  request: ClaimRequest<Payload>,
): JournalRecord<Payload, Output> {
  if (existing !== null) {
    if (isBlockingStatus(existing.status)) {
      throw new AttemptConflictError(
        `Scope "${request.scopeKey}" is locked by ${existing.status} attempt "${existing.attemptId}".`,
        {
          scopeKey: request.scopeKey,
          existingAttemptId: existing.attemptId,
          existingStatus: existing.status,
          expectedRevision: request.expectedRevision,
          actualRevision: existing.revision,
        },
      )
    }
    if (request.expectedRevision !== existing.revision) {
      throw new AttemptConflictError(
        `Cannot overwrite retained ${existing.status} receipt on scope "${request.scopeKey}" without matching expectedRevision.`,
        {
          scopeKey: request.scopeKey,
          existingAttemptId: existing.attemptId,
          existingStatus: existing.status,
          expectedRevision: request.expectedRevision,
          actualRevision: existing.revision,
        },
      )
    }
  } else if (request.expectedRevision !== undefined) {
    throw new AttemptConflictError(
      `Revision mismatch while claiming scope "${request.scopeKey}".`,
      {
        scopeKey: request.scopeKey,
        expectedRevision: request.expectedRevision,
      },
    )
  }
  return {
    schemaVersion: JOURNAL_RECORD_VERSION,
    scopeKey: request.scopeKey,
    attemptId: request.attemptId,
    revision: request.nextRevision,
    status: 'pending',
    stepIndex: request.stepIndex,
    steps: request.steps,
    payload: request.payload,
    output: request.output as Output | undefined,
    message: request.message,
    createdAtMs: request.nowMs,
    updatedAtMs: request.nowMs,
  }
}

/**
 * Validates settlement preconditions against `existing` using `canSettleTransition` and produces
 * the settled record. Forbids settling missing, quarantined, or already-terminal records.
 */
export function computeSettledRecord<Payload, Output>(
  existing: JournalRecord<unknown, unknown> | null,
  request: SettleRequest<Output>,
): JournalRecord<Payload, Output> {
  if (existing === null) {
    throw new AttemptConflictError(
      `Cannot settle scope "${request.scopeKey}": no journal record exists.`,
      {
        scopeKey: request.scopeKey,
        expectedRevision: request.expectedRevision,
      },
    )
  }
  if (!canSettleTransition(existing.status, request.status)) {
    throw new AttemptConflictError(
      `Cannot settle ${existing.status} record to "${request.status}" on scope "${request.scopeKey}".`,
      {
        scopeKey: request.scopeKey,
        existingAttemptId: existing.attemptId,
        existingStatus: existing.status,
        expectedRevision: request.expectedRevision,
        actualRevision: existing.revision,
      },
    )
  }
  if (existing.attemptId !== request.attemptId || existing.revision !== request.expectedRevision) {
    throw new AttemptConflictError(
      `Stale attempt or revision while settling scope "${request.scopeKey}".`,
      {
        scopeKey: request.scopeKey,
        existingAttemptId: existing.attemptId,
        existingStatus: existing.status,
        expectedRevision: request.expectedRevision,
        actualRevision: existing.revision,
      },
    )
  }
  return {
    schemaVersion: JOURNAL_RECORD_VERSION,
    scopeKey: existing.scopeKey,
    attemptId: existing.attemptId,
    revision: request.nextRevision,
    status: request.status,
    stepIndex: request.stepIndex ?? existing.stepIndex,
    steps: request.steps ?? existing.steps,
    payload: existing.payload as Payload,
    output: request.output !== undefined ? request.output : (existing.output as Output | undefined),
    message: request.message,
    createdAtMs: existing.createdAtMs,
    updatedAtMs: request.nowMs,
  }
}

/**
 * Validates clear preconditions against `existing`.
 * Only terminal (`'confirmed'` / `'rejected'`) records may be cleared directly unless
 * `allowQuarantined` is explicitly enabled to discard a `'quarantined'` record.
 */
export function assertCanClearRecord(
  scopeKey: string,
  existing: JournalRecord<unknown, unknown> | null,
  expectedRevision: string,
  allowQuarantined = false,
): void {
  if (existing === null || existing.revision !== expectedRevision) {
    throw new AttemptConflictError(`Revision mismatch while clearing scope "${scopeKey}".`, {
      scopeKey,
      existingAttemptId: existing?.attemptId,
      existingStatus: existing?.status,
      expectedRevision,
      actualRevision: existing?.revision,
    })
  }
  const isTerminal = existing.status === 'confirmed' || existing.status === 'rejected'
  const canDiscardQuarantined = allowQuarantined && existing.status === 'quarantined'
  if (!isTerminal && !canDiscardQuarantined) {
    throw new AttemptConflictError(
      `Cannot clear non-terminal ${existing.status} record on scope "${scopeKey}".`,
      {
        scopeKey,
        existingAttemptId: existing.attemptId,
        existingStatus: existing.status,
        expectedRevision,
        actualRevision: existing.revision,
      },
    )
  }
}

/** Keyed in-process async mutex preserving strict FIFO serialization per key. */
export class KeyedMutex {
  private readonly chains: Map<string, Promise<unknown>> = new Map()

  run<T>(key: string, work: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(key) ?? Promise.resolve()
    const next = prev.then(work)
    const settled = next.then(
      () => undefined,
      () => undefined,
    )
    this.chains.set(key, settled)
    return next.finally(() => {
      if (this.chains.get(key) === settled) {
        this.chains.delete(key)
      }
    })
  }
}

/** Serializes all operations on a single resource in strict FIFO order. */
export class SerialQueue {
  private tail: Promise<unknown> = Promise.resolve()

  run<T>(work: () => Promise<T>): Promise<T> {
    const next = this.tail.then(work)
    this.tail = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }
}
