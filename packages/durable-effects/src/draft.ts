import { CheckpointWriteError } from './errors.ts'
import type { EffectAbortSignal, EffectOutcome } from './types.ts'

/**
 * Single-record durable draft checkpoint storage port.
 * Used by screens and sessions that persist an application draft object rather than a multi-row
 * `JournalStore`.
 *
 * @public
 */
export interface DraftStore<T> {
  read(): Promise<T | null>
  write(value: T): Promise<void>
  clear?(): Promise<void>
}

/**
 * Outcome returned by a `submitDurably` dispatch callback.
 *
 * @public
 */
export interface DraftSubmissionStatus {
  readonly outcome: EffectOutcome
  readonly error?: unknown
}

/**
 * Definitive settlement passed to `submitDurably`'s `settle` callback once the remote outcome is
 * known (`confirmed` or `rejected`).
 *
 * @public
 */
export interface DraftSettlement {
  readonly outcome: 'confirmed' | 'rejected'
  readonly error?: unknown
}

/**
 * Result returned by `submitDurably`. When `outcome` is `'uncertain'`, `draft` remains the pending
 * checkpoint so the caller can reconcile before any retry.
 *
 * @public
 */
export interface DraftSubmissionResult<T> {
  readonly draft: T
  readonly outcome: EffectOutcome
  readonly error?: unknown
}

/**
 * Options for `submitDurably`.
 *
 * @public
 */
export interface SubmitDurablyOptions<T, Signal extends EffectAbortSignal = EffectAbortSignal> {
  readonly store: Pick<DraftStore<T>, 'write'>
  readonly pending: T
  readonly signal: Signal
  readonly submit: (pending: T, signal: Signal) => Promise<DraftSubmissionStatus>
  readonly settle: (pending: T, result: DraftSettlement) => T
}

/**
 * Result returned by `runDurableDraftEffect`.
 *
 * @public
 */
export type DraftEffectResult<Draft, Result, RejectedError = unknown> =
  | { readonly outcome: 'confirmed'; readonly draft: Draft; readonly result: Result }
  | { readonly outcome: 'rejected'; readonly draft: Draft; readonly error: RejectedError }
  | { readonly outcome: 'uncertain'; readonly draft: Draft; readonly error?: unknown }

/**
 * Options for `runDurableDraftEffect`.
 *
 * @public
 */
export interface RunDurableDraftEffectOptions<
  Draft,
  Result,
  RejectedError = unknown,
  Signal extends EffectAbortSignal = EffectAbortSignal,
> {
  readonly store: Pick<DraftStore<Draft>, 'write'>
  readonly pending: Draft
  readonly signal: Signal
  readonly dispatch: (signal: Signal) => Promise<Result>
  readonly validate?: ((result: Result) => boolean) | undefined
  readonly settle: (pending: Draft, result: Result) => Draft
  readonly rollback?: ((pending: Draft) => Draft) | undefined
  /**
   * Optional predicate proving that a thrown error occurred strictly before dispatch and is safe
   * to roll back. Defaults to `isNotSentError`.
   */
  readonly isNotSentError?: ((error: unknown) => error is RejectedError) | undefined
  /**
   * Optional factory for the pre-dispatch cancellation error when `signal` aborts while writing
   * the pending checkpoint.
   */
  readonly createAbortedError?: ((reason: unknown) => RejectedError) | undefined
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/**
 * Returns `true` when an error carries positive evidence (`dispatch: 'not-sent'` directly or on
 * `error.details`) that no remote request was transmitted.
 *
 * @public
 */
export function isNotSentError(error: unknown): boolean {
  if (!isPlainRecord(error)) {
    return false
  }
  const direct = Object.hasOwn(error, 'dispatch')
  const details = Object.hasOwn(error, 'details') ? error['details'] : undefined
  const nested = isPlainRecord(details) && Object.hasOwn(details, 'dispatch')
  return (
    (direct || nested) &&
    (!direct || error['dispatch'] === 'not-sent') &&
    (!nested || details['dispatch'] === 'not-sent')
  )
}

function throwIfAborted(signal: EffectAbortSignal): void {
  if (signal.aborted) {
    throw signal.reason !== undefined ? signal.reason : new Error('Durable submission aborted.')
  }
}

async function writePendingCheckpoint<T>(
  store: Pick<DraftStore<T>, 'write'>,
  pending: T,
  signal: EffectAbortSignal,
): Promise<void> {
  throwIfAborted(signal)
  try {
    await store.write(pending)
  } catch (cause: unknown) {
    throw new CheckpointWriteError('Cannot save the pending submission.', { cause })
  }
}

/**
 * Persists a pending draft checkpoint before calling `submit`, then persists the settled draft
 * once a definitive outcome (`confirmed` or `rejected`) is known.
 *
 * Safety invariants:
 * - Throws `CheckpointWriteError` before `submit` ever runs if the pending write fails.
 * - Retains the pending checkpoint and returns `'uncertain'` if `submit` throws, returns
 *   `'uncertain'`, or if the settlement write fails after dispatch.
 * - Unlocks without dispatching if `signal` aborts while the checkpoint is being written.
 *
 * @public
 */
export async function submitDurably<T, Signal extends EffectAbortSignal = EffectAbortSignal>(
  options: SubmitDurablyOptions<T, Signal>,
): Promise<DraftSubmissionResult<T>> {
  const { store, pending, signal, submit, settle } = options
  await writePendingCheckpoint(store, pending, signal)

  try {
    const result: DraftSubmissionStatus = signal.aborted
      ? { outcome: 'rejected', error: signal.reason }
      : await submit(pending, signal)
    const { outcome, error } = result
    if (outcome !== 'confirmed' && outcome !== 'rejected') {
      return { draft: pending, outcome: 'uncertain', error }
    }
    const draft = settle(pending, { outcome, error })
    await store.write(draft)
    return { draft, outcome, error }
  } catch (error: unknown) {
    // Dispatch or settlement could not be verified. Keep the pending checkpoint intact.
    return { draft: pending, outcome: 'uncertain', error }
  }
}

async function dispatchDraftEffect<Draft, Result, RejectedError, Signal extends EffectAbortSignal>(
  options: RunDurableDraftEffectOptions<Draft, Result, RejectedError, Signal>,
): Promise<
  | { readonly kind: 'result'; readonly result: Result }
  | {
      readonly kind: 'short-circuit'
      readonly output: DraftEffectResult<Draft, Result, RejectedError>
    }
> {
  const { store, pending, signal, dispatch, rollback, createAbortedError } = options
  const uncertain: DraftEffectResult<Draft, Result, RejectedError> = {
    outcome: 'uncertain',
    draft: pending,
  }
  const canRollback = (error: unknown): error is RejectedError => {
    if (options.isNotSentError !== undefined) {
      return options.isNotSentError(error)
    }
    return isNotSentError(error)
  }
  try {
    if (signal.aborted) {
      throw createAbortedError !== undefined
        ? createAbortedError(signal.reason)
        : Object.assign(new Error('Durable effect cancelled before dispatch.'), {
            dispatch: 'not-sent' as const,
            cause: signal.reason,
          })
    }
    return { kind: 'result', result: await dispatch(signal) }
  } catch (error: unknown) {
    if (rollback !== undefined) {
      try {
        if (!canRollback(error)) {
          return { kind: 'short-circuit', output: uncertain }
        }
      } catch {
        return { kind: 'short-circuit', output: { ...uncertain, error } }
      }
      try {
        const draft = rollback(pending)
        await store.write(draft)
        return { kind: 'short-circuit', output: { outcome: 'rejected', draft, error } }
      } catch {
        return { kind: 'short-circuit', output: uncertain }
      }
    }
    return { kind: 'short-circuit', output: uncertain }
  }
}

/**
 * Executes a typed single-record durable effect backed by a `DraftStore`.
 *
 * Persists `pending` prior to dispatch (failing closed with `CheckpointWriteError`), validates
 * replies post-dispatch (`validate` returning `false` settles `'uncertain'`, never `'rejected'`),
 * and rolls back only when an error proves the request was never transmitted (`not-sent`).
 *
 * @public
 */
export async function runDurableDraftEffect<
  Draft,
  Result,
  RejectedError = unknown,
  Signal extends EffectAbortSignal = EffectAbortSignal,
>(
  options: RunDurableDraftEffectOptions<Draft, Result, RejectedError, Signal>,
): Promise<DraftEffectResult<Draft, Result, RejectedError>> {
  const { store, pending, signal, validate, settle } = options
  await writePendingCheckpoint(store, pending, signal)
  const uncertain: DraftEffectResult<Draft, Result, RejectedError> = {
    outcome: 'uncertain',
    draft: pending,
  }
  const step = await dispatchDraftEffect(options)
  if (step.kind === 'short-circuit') {
    return step.output
  }
  try {
    if (validate !== undefined && !validate(step.result)) {
      return uncertain
    }
    const draft = settle(pending, step.result)
    await store.write(draft)
    return { outcome: 'confirmed', draft, result: step.result }
  } catch {
    return uncertain
  }
}
