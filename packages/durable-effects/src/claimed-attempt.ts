import { deepFreezeValue, freezeCanonicalJson } from './canonical-json.ts'
import type { ClaimedAttempt, JournalRecord } from './types.ts'

// Module-private live permit registry for active `ClaimedAttempt` tokens. Separated from pure
// `types.ts` so Tier-0 `internal-utils.ts` has zero mutable module-level state in its closure.

const LIVE_CLAIMED_ATTEMPTS: WeakSet<object> = new WeakSet()

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

/**
 * Runtime guard verifying that `value` is a live, unrevoked `'pending'` `ClaimedAttempt` minted
 * by `runDurableEffect` (rejecting plain-object lookalikes, forged symbols, and post-settlement
 * or already-consumed permits).
 *
 * @public
 */
export function isClaimedAttempt(value: unknown): value is ClaimedAttempt {
  if (!isPlainObject(value)) {
    return false
  }
  return (
    LIVE_CLAIMED_ATTEMPTS.has(value) &&
    value['status'] === 'pending' &&
    isNonEmptyString(value['scopeKey']) &&
    isNonEmptyString(value['attemptId']) &&
    isNonEmptyString(value['revision'])
  )
}

/**
 * Atomically verifies and consumes a single-use live `ClaimedAttempt` permit.
 * Returns `true` at most once per live attempt (immediately revoking the permit so it cannot
 * authorize a second remote write or be replayed after settlement).
 *
 * @public
 */
export function consumeClaimedAttempt(value: unknown): value is ClaimedAttempt {
  if (!isClaimedAttempt(value)) {
    return false
  }
  LIVE_CLAIMED_ATTEMPTS.delete(value)
  return true
}

/**
 * Internal helper minting a revocable live `ClaimedAttempt` from a persisted `'pending'`
 * record immediately after `store.claim` commits. Not exported from the public package entrypoint.
 */
export function mintClaimedAttempt<Payload>(
  record: JournalRecord<Payload, unknown>,
): ClaimedAttempt<Payload> {
  if (record.status !== 'pending') {
    throw new TypeError(
      `Cannot mint ClaimedAttempt from record with status "${record.status}" (expected "pending").`,
    )
  }
  const frozenPayload = freezeCanonicalJson(record.payload)
  const cloned = deepFreezeValue({ ...record, payload: frozenPayload })
  LIVE_CLAIMED_ATTEMPTS.add(cloned)
  return cloned as ClaimedAttempt<Payload>
}

/**
 * Internal helper revoking a minted `ClaimedAttempt` permit when dispatch ownership exits.
 * Not exported from the public package entrypoint.
 */
export function revokeClaimedAttempt(attempt: ClaimedAttempt<unknown>): void {
  LIVE_CLAIMED_ATTEMPTS.delete(attempt)
}
