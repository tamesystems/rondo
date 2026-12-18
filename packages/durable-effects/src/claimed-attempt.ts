import { deepFreezeValue, parseWireJsonValue } from './canonical-json.ts'
import type {
  ClaimedAttempt,
  DispatchLockFence,
  EffectAbortSignal,
  JournalRecord,
} from './types.ts'

// Module-private live permit registry for active `ClaimedAttempt` tokens. Separated from pure
// `types.ts` so Tier-0 `internal-utils.ts` has zero mutable module-level state in its closure.
// Stores the live abort signal, claim-bound `admit()` predicate, and explicit lock `fence`
// so `consumeClaimedAttempt` / `checkClaimedAttemptAuthority` can enforce dispatch authority
// synchronously right at transport handoff.

interface LivePermitEntry {
  readonly clock: () => number
  readonly deadline: number
  checking: boolean
  readonly signal?: EffectAbortSignal | undefined
  readonly admit?: (() => boolean) | undefined
  readonly fence?: DispatchLockFence | undefined
}

const LIVE_CLAIMED_ATTEMPTS: WeakMap<object, LivePermitEntry> = new WeakMap()

/**
 * Structured result of checking whether a `ClaimedAttempt` permit currently authorizes a
 * remote transport handoff.
 *
 * @public
 */
export type ClaimedAttemptAuthorityCheck =
  | { readonly ok: true }
  | {
      readonly ok: false
      readonly reason: 'invalid' | 'lease-lost' | 'aborted' | 'not-admitted'
      readonly detail: string
      readonly cause?: unknown
    }

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function checkEntrySignals(
  entry: LivePermitEntry,
): Exclude<ClaimedAttemptAuthorityCheck, { readonly ok: true }> | undefined {
  if (entry.fence?.signal?.aborted === true) {
    const reason = entry.fence.signal.reason
    return {
      ok: false,
      reason: 'lease-lost',
      detail:
        reason instanceof Error
          ? reason.message
          : `Active lock lease "${entry.fence.lockName}" was lost before transport handoff.`,
      cause: reason,
    }
  }
  if (entry.signal?.aborted === true) {
    const reason = entry.signal.reason
    return {
      ok: false,
      reason: 'aborted',
      detail:
        reason instanceof Error
          ? reason.message
          : 'Active dispatch signal aborted before transport handoff.',
      cause: reason,
    }
  }
  return undefined
}

function checkEntryAdmission(
  entry: LivePermitEntry,
): Exclude<ClaimedAttemptAuthorityCheck, { readonly ok: true }> | undefined {
  if (entry.admit === undefined) {
    return undefined
  }
  try {
    if (entry.admit() === true) {
      return undefined
    }
  } catch (caught: unknown) {
    return {
      ok: false,
      reason: 'not-admitted',
      detail:
        caught instanceof Error
          ? caught.message
          : 'Dispatch admission predicate threw before transport handoff.',
      cause: caught,
    }
  }
  return {
    ok: false,
    reason: 'not-admitted',
    detail: 'Session changed before transport handoff.',
  }
}

function isLivePendingRecord(value: Record<string, unknown>): boolean {
  return (
    value['status'] === 'pending' &&
    isNonEmptyString(value['scopeKey']) &&
    isNonEmptyString(value['attemptId']) &&
    isNonEmptyString(value['revision'])
  )
}

function evaluatePermitAuthority(value: unknown): ClaimedAttemptAuthorityCheck {
  if (!isPlainObject(value)) {
    return {
      ok: false,
      reason: 'invalid',
      detail:
        'Refusing to execute durable write without a live ClaimedAttempt from runDurableEffect.',
    }
  }
  const entry = LIVE_CLAIMED_ATTEMPTS.get(value)
  if (entry === undefined || entry.checking || !isLivePendingRecord(value)) {
    return {
      ok: false,
      reason: 'invalid',
      detail: 'ClaimedAttempt permit is missing, forged, already consumed, or revoked.',
    }
  }
  // Admission can call back into any public authority check on this same permit.
  entry.checking = true
  try {
    const denied =
      checkEntrySignals(entry) ?? checkEntryAdmission(entry) ?? checkEntrySignals(entry)
    if (denied !== undefined) {
      return denied
    }
    if (!(entry.clock() < entry.deadline)) {
      return {
        ok: false,
        reason: 'not-admitted',
        detail: 'The transport handoff deadline has passed.',
      }
    }
    return { ok: true }
  } finally {
    entry.checking = false
  }
}

/**
 * Checks whether `value` is a live, unconsumed, unrevoked `ClaimedAttempt` whose lease signal
 * and claim-bound `admit()` predicate still authorize transport handoff, without consuming it.
 *
 * @public
 */
export function checkClaimedAttemptAuthority(value: unknown): ClaimedAttemptAuthorityCheck {
  return evaluatePermitAuthority(value)
}

/**
 * Runtime guard verifying that `value` is a live, unrevoked `'pending'` `ClaimedAttempt` minted
 * by `runDurableEffect` whose lease signal and `admit()` predicate are still valid (rejecting
 * plain-object lookalikes, forged symbols, post-settlement, aborted, stale, or consumed permits).
 *
 * @public
 */
export function isClaimedAttempt(value: unknown): value is ClaimedAttempt {
  return evaluatePermitAuthority(value).ok
}

/**
 * Atomically verifies live dispatch authority (`!signal.aborted && admit()`) and consumes a
 * single-use live `ClaimedAttempt` permit. Returns `true` at most once per live attempt
 * (immediately revoking the permit so it cannot authorize a second remote write or be replayed
 * after settlement).
 *
 * @public
 */
export function consumeClaimedAttempt(value: unknown): value is ClaimedAttempt {
  if (!evaluatePermitAuthority(value).ok) {
    return false
  }
  return LIVE_CLAIMED_ATTEMPTS.delete(value as object)
}

/**
 * Internal options for `mintClaimedAttempt`.
 */
export interface MintClaimedAttemptOptions {
  readonly clock?: (() => number) | undefined
  readonly signal?: EffectAbortSignal | undefined
  readonly admit?: (() => boolean) | undefined
  readonly fence?: DispatchLockFence | undefined
}

function bindFence(
  fence: DispatchLockFence | undefined,
  record: JournalRecord,
): DispatchLockFence | undefined {
  if (fence === undefined) {
    return undefined
  }
  for (const key of ['scopeKey', 'attemptId', 'revision'] as const) {
    const identifier = fence[key]
    if (identifier !== undefined && identifier !== record[key]) {
      throw new TypeError(`Dispatch fence ${key} differs from the persisted claim.`)
    }
  }
  return Object.freeze({
    lockName: fence.lockName,
    ownerId: fence.ownerId,
    fenceToken: fence.fenceToken,
    scopeKey: record.scopeKey,
    attemptId: record.attemptId,
    revision: record.revision,
    ...(fence.signal !== undefined ? { signal: fence.signal } : {}),
  })
}

/**
 * Internal helper minting a revocable live `ClaimedAttempt` from a persisted `'pending'`
 * record immediately after `store.claim` commits. Not exported from the public package entrypoint.
 */
export function mintClaimedAttempt<Payload>(
  record: JournalRecord<Payload, unknown>,
  options?: MintClaimedAttemptOptions,
): ClaimedAttempt<Payload> {
  if (record.status !== 'pending' || typeof record.handoffDeadlineMs !== 'number') {
    throw new TypeError(
      `Cannot mint ClaimedAttempt from record with status "${record.status}" (expected "pending").`,
    )
  }
  const frozenPayload =
    record.payload === undefined ? undefined : (parseWireJsonValue(record.payload) as Payload)
  const frozenFence = bindFence(options?.fence, record)
  const cloned = Object.freeze({
    ...record,
    steps: deepFreezeValue(record.steps.map((step) => ({ ...step }))),
    payload: frozenPayload,
    ...(frozenFence !== undefined ? { fence: frozenFence } : {}),
  })
  LIVE_CLAIMED_ATTEMPTS.set(cloned, {
    clock: options?.clock ?? Date.now,
    deadline: record.handoffDeadlineMs,
    checking: false,
    signal: options?.signal,
    admit: options?.admit,
    fence: frozenFence,
  })
  return cloned as unknown as ClaimedAttempt<Payload>
}

/**
 * Internal helper revoking a minted `ClaimedAttempt` permit when dispatch ownership exits.
 * Not exported from the public package entrypoint.
 */
export function revokeClaimedAttempt(attempt: ClaimedAttempt<unknown>): void {
  LIVE_CLAIMED_ATTEMPTS.delete(attempt)
}
