import {
  checkClaimedAttemptAuthority,
  isAttemptConflictError,
  isBlockingStatus,
  runDurableEffect,
  type AttemptConflictError,
  type AttemptToken,
  type ClaimedAttempt,
  type DispatchResult,
  type DurableEffectResult,
  type EffectAbortSignal,
  type JournalRecord,
  type JournalStore,
  type RunDurableEffectOptions,
} from '@tamesystems/durable-effects'
import { assertNever } from '@tamesystems/rondo-host'

import { isThrownNotSentRejection } from './classify.ts'
import { createUniqueToken } from './mutation-checkpoint-journal.ts'

// Unified durable child-effect runner for transaction steps, forEach units, media uploads, and
// prints (R6.4e-3a): already-confirmed short-circuit, prior-rejected CAS retry, terminal retain,
// pre-dispatch onClaimed hook, and AttemptConflictError blocking-token extraction.

export interface RunChildEffectOptions<Payload = unknown, Output = unknown> extends Omit<
  RunDurableEffectOptions<Payload, Output>,
  'expectedRevision' | 'terminal'
> {
  /** Invoked after durable claim commits and strictly before `dispatch` runs. */
  readonly onClaimed?: ((attempt: ClaimedAttempt<Payload>) => Promise<void> | void) | undefined
  /** Prefix used when generating default `attemptId` and revision tokens. */
  readonly attemptPrefix?: string | undefined
  /** Optional durable-effect runner override (defaults to `runDurableEffect`). */
  readonly runEffect?: typeof runDurableEffect | undefined
}

interface ChildEffectReceipt<Payload, Output> {
  readonly message: string | undefined
  readonly token: AttemptToken
  readonly record: JournalRecord<Payload, Output>
}

export type RunChildEffectResult<Payload = unknown, Output = unknown> =
  | (ChildEffectReceipt<Payload, Output> & {
      readonly kind: 'confirmed'
      readonly alreadyConfirmed: boolean
      readonly output: Output
    })
  | (ChildEffectReceipt<Payload, Output> & {
      readonly kind: 'rejected'
      readonly dispatch: 'not-sent' | 'sent'
      readonly error?: unknown
    })
  | (ChildEffectReceipt<Payload, Output> & { readonly kind: 'uncertain'; readonly error?: unknown })
  | {
      readonly kind: 'conflict'
      readonly message: string
      readonly blockingToken: AttemptToken | undefined
      readonly error: AttemptConflictError
    }
  | { readonly kind: 'error'; readonly message: string; readonly error: unknown }

const formatErrorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

const tokenFromRecord = (record: JournalRecord<unknown, unknown>): AttemptToken => ({
  scopeKey: record.scopeKey,
  attemptId: record.attemptId,
  revision: record.revision,
})

const confirmedResult = <Payload, Output>(
  record: JournalRecord<Payload, Output>,
  output: Output,
  message: string | undefined,
  alreadyConfirmed: boolean,
): RunChildEffectResult<Payload, Output> => ({
  kind: 'confirmed',
  alreadyConfirmed,
  output,
  message,
  token: tokenFromRecord(record),
  record,
})

function tokenFromConflictError(
  scopeKey: string,
  conflict: AttemptConflictError,
): AttemptToken | undefined {
  if (
    conflict.existingAttemptId !== undefined &&
    conflict.actualRevision !== undefined &&
    (conflict.existingStatus === undefined || isBlockingStatus(conflict.existingStatus))
  ) {
    return {
      scopeKey: conflict.scopeKey ?? scopeKey,
      attemptId: conflict.existingAttemptId,
      revision: conflict.actualRevision,
    }
  }
  return undefined
}

function mapEffectResult<Payload, Output>(
  effectResult: DurableEffectResult<Payload, Output>,
): RunChildEffectResult<Payload, Output> {
  const token = tokenFromRecord(effectResult.record)
  switch (effectResult.outcome) {
    case 'confirmed':
      return confirmedResult(effectResult.record, effectResult.output, effectResult.message, false)
    case 'rejected':
      return {
        kind: 'rejected',
        dispatch: effectResult.dispatch,
        message: effectResult.message,
        ...(effectResult.error !== undefined ? { error: effectResult.error } : {}),
        token,
        record: effectResult.record,
      }
    case 'uncertain':
      return {
        kind: 'uncertain',
        message: effectResult.message,
        ...(effectResult.error !== undefined ? { error: effectResult.error } : {}),
        token,
        record: effectResult.record,
      }
    default:
      return assertNever(effectResult)
  }
}

async function resolveConflict<Payload, Output>(
  store: JournalStore,
  scopeKey: string,
  conflict: AttemptConflictError,
): Promise<RunChildEffectResult<Payload, Output>> {
  try {
    const existing = await store.read<Payload, Output>(scopeKey)
    if (existing !== null && existing.status === 'confirmed') {
      return confirmedResult(existing, existing.output as Output, existing.message, true)
    }
    const blockingToken =
      existing !== null && isBlockingStatus(existing.status)
        ? tokenFromRecord(existing)
        : tokenFromConflictError(scopeKey, conflict)
    return { kind: 'conflict', message: conflict.message, blockingToken, error: conflict }
  } catch (readError: unknown) {
    const detail = formatErrorMessage(readError)
    return {
      kind: 'conflict',
      message: `${conflict.message} (Failed to inspect blocking record: ${detail})`,
      blockingToken: tokenFromConflictError(scopeKey, conflict),
      error: conflict,
    }
  }
}

const notSent = (message: string, error: unknown): DispatchResult<never> => ({
  outcome: 'rejected',
  dispatch: 'not-sent',
  error,
  message,
})

async function runClaimedDispatch<Payload, Output>(
  attempt: ClaimedAttempt<Payload>,
  effectiveSignal: EffectAbortSignal | undefined,
  options: Pick<RunChildEffectOptions<Payload, Output>, 'onClaimed' | 'dispatch'>,
): Promise<DispatchResult<Output>> {
  if (options.onClaimed !== undefined) {
    try {
      await options.onClaimed(attempt)
    } catch (claimError: unknown) {
      return notSent(formatErrorMessage(claimError), claimError)
    }
    const authority = checkClaimedAttemptAuthority(attempt)
    if (!authority.ok) {
      return notSent(authority.detail, authority.cause)
    }
  }
  return options.dispatch(attempt, effectiveSignal)
}

/** Runs one durable child effect with `terminal: 'retain'`, idempotent confirm, and CAS retry. */
export async function runChildEffect<Payload = unknown, Output = unknown>(
  options: RunChildEffectOptions<Payload, Output>,
): Promise<RunChildEffectResult<Payload, Output>> {
  const { store, scopeKey } = options
  const prefix = options.attemptPrefix ?? 'tx'
  try {
    const existing = await store.read<Payload, Output>(scopeKey)
    if (existing !== null && existing.status === 'confirmed') {
      return confirmedResult(existing, existing.output as Output, existing.message, true)
    }
    const priorRejectedRevision =
      existing !== null && existing.status === 'rejected' ? existing.revision : undefined
    const runEffect = options.runEffect ?? runDurableEffect
    const effectResult = await runEffect<Payload, Output>({
      ...options,
      attemptId: options.attemptId ?? createUniqueToken(prefix),
      createId: options.createId ?? (() => createUniqueToken(`${prefix}-rev`)),
      isRejectedError: options.isRejectedError ?? isThrownNotSentRejection,
      expectedRevision: priorRejectedRevision,
      terminal: 'retain',
      dispatch: (attempt, effectiveSignal) => runClaimedDispatch(attempt, effectiveSignal, options),
    })
    return mapEffectResult(effectResult)
  } catch (caught: unknown) {
    if (isAttemptConflictError(caught)) {
      return resolveConflict<Payload, Output>(store, scopeKey, caught)
    }
    return { kind: 'error', message: formatErrorMessage(caught), error: caught }
  }
}
