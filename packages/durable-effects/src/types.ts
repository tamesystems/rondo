/**
 * Durability tier advertised by a `JournalStore` adapter.
 *
 * - `'strict'`: Atomic claim, revision-checked settlement, and crash-durable writes verified by
 *   the conformance suite.
 * - `'best-effort'`: Writes are not guaranteed crash-durable across abrupt power loss or
 *   multi-tab races. Mutations fail closed unless `allowBestEffortMutations: true` is passed.
 *
 * @public
 */
export type DurabilityTier = 'strict' | 'best-effort'

/**
 * Terminal or unresolved outcome returned by a durable effect or step execution.
 *
 * @public
 */
export type EffectOutcome = 'confirmed' | 'rejected' | 'uncertain'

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
 * Verdict returned by a caller-supplied `Reconciler` when checking an unresolved attempt.
 *
 * - `'confirmed'`: Remote state positively proves the effect committed.
 * - `'absent'`: Remote state positively proves the effect never committed (enables a new explicit attempt; never auto-replays).
 * - `'unknown'`: Remote state is inconclusive; attempt remains locked in `'uncertain'`.
 *
 * @public
 */
export type ReconcileVerdict = 'confirmed' | 'absent' | 'unknown'

/**
 * Persistent lifecycle status of a `JournalRecord`.
 *
 * @public
 */
export type JournalRecordStatus = 'pending' | 'confirmed' | 'rejected' | 'uncertain' | 'quarantined'

/**
 * Persistent lifecycle status of a step inside a multi-step `JournalRecord`.
 *
 * @public
 */
export type JournalStepStatus = 'pending' | 'confirmed' | 'rejected' | 'uncertain'

/**
 * Current schema version of persisted `JournalRecord` snapshots.
 *
 * @public
 */
export type JournalRecordVersion = 1

/**
 * Constant schema version tag written into every persisted `JournalRecord`.
 *
 * @public
 */
export const JOURNAL_RECORD_VERSION: JournalRecordVersion = 1

/**
 * Minimal structural subset of standard `AbortSignal` kept DOM-free for ES2022-only consumers.
 * Standard browser, Node, and Hermes `AbortSignal` instances satisfy this interface.
 *
 * @public
 */
export interface EffectAbortSignal {
  readonly aborted: boolean
  readonly reason?: unknown
}

/**
 * Persisted progress record for a single step inside a multi-step durable journal.
 *
 * @public
 */
export interface JournalStepRecord<StepOutput = unknown> {
  readonly stepId: string
  readonly status: JournalStepStatus
  readonly attemptId?: string | undefined
  readonly attempts: number
  readonly output?: StepOutput | undefined
  readonly message?: string | undefined
  readonly updatedAtMs: number
}

/**
 * Versioned persistent checkpoint record stored under a single `scopeKey`.
 *
 * @public
 */
export interface JournalRecord<Payload = unknown, Output = unknown> {
  readonly schemaVersion: JournalRecordVersion
  readonly scopeKey: string
  readonly attemptId: string
  readonly revision: string
  readonly status: JournalRecordStatus
  readonly stepIndex: number
  readonly steps: readonly JournalStepRecord[]
  readonly payload: Payload
  readonly output?: Output | undefined
  readonly message?: string | undefined
  readonly quarantineReason?: string | undefined
  readonly rawCorruptSnapshot?: string | undefined
  readonly createdAtMs: number
  readonly updatedAtMs: number
}

/**
 * Atomic compare-and-swap claim request written BEFORE dispatching any side effect.
 *
 * @public
 */
export interface ClaimRequest<Payload = unknown> {
  readonly scopeKey: string
  readonly attemptId: string
  readonly nextRevision: string
  readonly expectedRevision?: string | undefined
  readonly payload: Payload
  readonly stepIndex: number
  readonly steps: readonly JournalStepRecord[]
  readonly output?: unknown
  readonly message?: string | undefined
  readonly nowMs: number
}

/**
 * Atomic revision-checked settlement request transitioning a claimed attempt.
 *
 * @public
 */
export interface SettleRequest<Output = unknown> {
  readonly scopeKey: string
  readonly attemptId: string
  readonly expectedRevision: string
  readonly nextRevision: string
  readonly status: EffectOutcome
  readonly stepIndex?: number | undefined
  readonly steps?: readonly JournalStepRecord[] | undefined
  readonly output?: Output | undefined
  readonly message?: string | undefined
  readonly nowMs: number
}

/**
 * Result returned by a caller-supplied `Reconciler`.
 *
 * @public
 */
export interface ReconcileResult<Evidence = unknown> {
  readonly verdict: ReconcileVerdict
  readonly evidence?: Evidence | undefined
  readonly message?: string | undefined
}

/**
 * Callback port implemented by callers (for example, an ERP read-back check) to determine
 * whether an unresolved attempt committed remotely.
 *
 * @public
 */
export type Reconciler<Payload = unknown, Evidence = unknown> = (
  record: JournalRecord<Payload, unknown>,
  signal?: EffectAbortSignal,
) => Promise<ReconcileResult<Evidence>>

/**
 * Immutable claim token binding an attempt strictly to its persisted
 * `(scopeKey, attemptId, revision)` identity.
 *
 * @public
 */
export interface AttemptToken {
  readonly scopeKey: string
  readonly attemptId: string
  readonly revision: string
}

const LIVE_CLAIMED_ATTEMPTS: WeakSet<object> = new WeakSet()

/**
 * Active durable attempt minted by `runDurableEffect` strictly AFTER acquiring dispatch ownership
 * and committing a `'pending'` checkpoint. Revoked automatically when dispatch ownership exits
 * or when consumed once by a permitted remote write capability.
 *
 * @public
 */
export interface ClaimedAttempt<Payload = unknown> extends JournalRecord<Payload, unknown> {
  readonly status: 'pending'
  readonly __claimedAttemptBrand: 'ClaimedAttempt'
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
  const cloned = { ...record }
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

/**
 * Optional modifiers for `JournalStore.clear`.
 *
 * @public
 */
export interface ClearRecordOptions {
  /**
   * Explicitly permits deleting a `'quarantined'` corrupt/legacy record.
   * Non-terminal `'pending'` and `'uncertain'` records are NEVER clearable directly.
   */
  readonly allowQuarantined?: boolean | undefined
}

/**
 * Backend-scoped dispatch ownership port held for the lifetime of an active remote dispatch.
 *
 * Implementations bind ownership to the shared storage backend (Web Locks for browser
 * IndexedDB/KV stores, Gateway lock leases for Ignition, or a backend-scoped map for
 * single-process SQLite/memory stores) so separate handles, wrappers, frames, or tabs
 * observe active dispatch ownership and release it automatically on completion or crash.
 *
 * @public
 */
export interface JournalDispatchOwnership {
  /**
   * Holds exclusive active-dispatch ownership for `key` across `work`.
   * Backends with renewable leases (such as Ignition Gateway locks) pass a live
   * `EffectAbortSignal` that aborts immediately if lease renewal fails.
   */
  hold<T>(key: string, work: (signal?: EffectAbortSignal) => Promise<T>): Promise<T>
  /** Returns true when `key` is actively held by any handle on the same backend. */
  isHeld(key: string): boolean | Promise<boolean>
}

/**
 * Storage port enforcing atomic claim, revision-checked settlement, and fail-closed corruption
 * quarantine. Generic key-value `getItem`/`setItem` pairs are insufficient to implement this port.
 *
 * @public
 */
export interface JournalStore {
  /** Declared durability tier verified by `@tamesystems/durable-effects/testing`. */
  readonly durability: DurabilityTier
  /**
   * Required backend-scoped active-dispatch ownership port used by `runDurableEffect`,
   * `reconcileAttempt`, and `attestAttempt` to coordinate ownership before claim and block
   * concurrent reconciliation of live in-flight dispatches.
   */
  readonly ownership: JournalDispatchOwnership
  /**
   * Reads the persisted record for `scopeKey`, returning `null` if absent.
   * Undecodable or unknown-version records MUST be returned with `status: 'quarantined'`
   * rather than discarded as `null`.
   */
  read<Payload = unknown, Output = unknown>(
    scopeKey: string,
  ): Promise<JournalRecord<Payload, Output> | null>
  /**
   * Lists persisted records whose `scopeKey` starts with `prefix` (or all records when
   * `prefix` is omitted or empty), sorted deterministically by `scopeKey`.
   * Undecodable or unknown-version records matching `prefix` MUST be returned with
   * `status: 'quarantined'` rather than skipped or discarded.
   */
  list<Payload = unknown, Output = unknown>(
    prefix?: string,
  ): Promise<readonly JournalRecord<Payload, Output>[]>
  /**
   * Atomically claims `scopeKey` by persisting a `'pending'` record before dispatch.
   * Rejects with `AttemptConflictError` if an unresolved/quarantined record exists or
   * `expectedRevision` does not match, and `CheckpointWriteError` if storage fails.
   */
  claim<Payload = unknown, Output = unknown>(
    request: ClaimRequest<Payload>,
  ): Promise<JournalRecord<Payload, Output>>
  /**
   * Atomically settles an existing record matching both `attemptId` and `expectedRevision`.
   * Rejects with `AttemptConflictError` on revision/attempt mismatch or quarantine.
   */
  settle<Payload = unknown, Output = unknown>(
    request: SettleRequest<Output>,
  ): Promise<JournalRecord<Payload, Output>>
  /**
   * Atomically removes a terminal (`'confirmed'` or `'rejected'`) record for `scopeKey` if and
   * only if its revision matches `expectedRevision` (or a `'quarantined'` record when
   * `options.allowQuarantined` is true). Rejects with `AttemptConflictError` otherwise.
   */
  clear(scopeKey: string, expectedRevision: string, options?: ClearRecordOptions): Promise<void>
}

const VALID_RECORD_STATUSES: ReadonlySet<string> = new Set([
  'pending',
  'confirmed',
  'rejected',
  'uncertain',
  'quarantined',
])

const VALID_STEP_STATUSES: ReadonlySet<string> = new Set([
  'pending',
  'confirmed',
  'rejected',
  'uncertain',
])

const QUARANTINE_SNAPSHOT_MAX = 4096

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/**
 * Options for `buildLegacyJournalRecord`, upgrading a recognized pre-v1 checkpoint record
 * into a validated v1 `JournalRecord`.
 *
 * @public
 */
export interface LegacyJournalRecordOptions<Payload = unknown> {
  readonly scopeKey: string
  readonly attemptId: string
  readonly revision: string
  readonly status: 'pending' | 'uncertain'
  readonly payload: Payload
  readonly message?: string | undefined
  readonly createdAtMs: number
  readonly updatedAtMs: number
}

/**
 * Builds a validated v1 `JournalRecord` representing a legacy pre-v1 persisted record upgraded
 * on read by a `legacyDecode` hook.
 *
 * @public
 */
export function buildLegacyJournalRecord<Payload = unknown>(
  options: LegacyJournalRecordOptions<Payload>,
): JournalRecord<Payload, undefined> {
  return {
    schemaVersion: JOURNAL_RECORD_VERSION,
    scopeKey: options.scopeKey,
    attemptId: options.attemptId,
    revision: options.revision,
    status: options.status,
    stepIndex: 0,
    steps: [],
    payload: options.payload,
    ...(options.message !== undefined ? { message: options.message } : {}),
    createdAtMs: options.createdAtMs,
    updatedAtMs: options.updatedAtMs,
  }
}

/**
 * Builds a deterministic quarantined `JournalRecord` representing an undecodable or
 * unsupported-version persisted entry so callers can inspect or explicitly clear it
 * while blocking any conflicting dispatch.
 *
 * @public
 */
export function buildQuarantinedRecord(
  scopeKey: string,
  reason: string,
  rawSnapshot: string,
): JournalRecord<undefined, undefined> {
  return {
    schemaVersion: JOURNAL_RECORD_VERSION,
    scopeKey,
    attemptId: 'quarantined',
    revision: `quarantined:${fnv1aHex(rawSnapshot)}`,
    status: 'quarantined',
    stepIndex: 0,
    steps: [],
    payload: undefined,
    quarantineReason: reason,
    rawCorruptSnapshot: rawSnapshot.slice(0, QUARANTINE_SNAPSHOT_MAX),
    createdAtMs: 0,
    updatedAtMs: 0,
  }
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function isOptionalString(value: unknown): boolean {
  return value === undefined || typeof value === 'string'
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

function isValidStepRecord(value: unknown): value is JournalStepRecord {
  if (!isPlainObject(value)) {
    return false
  }
  const status = value['status']
  const updatedAtMs = value['updatedAtMs']
  return (
    isNonEmptyString(value['stepId']) &&
    typeof status === 'string' &&
    VALID_STEP_STATUSES.has(status) &&
    isNonNegativeInt(value['attempts']) &&
    typeof updatedAtMs === 'number' &&
    Number.isFinite(updatedAtMs) &&
    isOptionalString(value['attemptId']) &&
    isOptionalString(value['message'])
  )
}

function validateRecordMetadata(raw: Record<string, unknown>, scopeKey: string): string | null {
  if (raw['schemaVersion'] !== JOURNAL_RECORD_VERSION) {
    return `Unsupported journal schemaVersion: ${String(raw['schemaVersion'])}.`
  }
  if (raw['scopeKey'] !== scopeKey) {
    return 'Persisted journal scopeKey does not match requested scope.'
  }
  if (typeof raw['attemptId'] !== 'string' || raw['attemptId'].length === 0) {
    return 'Persisted journal record is missing a valid attemptId.'
  }
  if (typeof raw['revision'] !== 'string' || raw['revision'].length === 0) {
    return 'Persisted journal record is missing a valid revision.'
  }
  if (typeof raw['status'] !== 'string' || !VALID_RECORD_STATUSES.has(raw['status'])) {
    return `Persisted journal record has invalid status: ${String(raw['status'])}.`
  }
  return null
}

function validateRecordShape(raw: Record<string, unknown>, scopeKey: string): string | null {
  const metaError = validateRecordMetadata(raw, scopeKey)
  if (metaError !== null) {
    return metaError
  }
  const stepIndex = raw['stepIndex']
  if (typeof stepIndex !== 'number' || !Number.isInteger(stepIndex) || stepIndex < 0) {
    return 'Persisted journal record has an invalid stepIndex.'
  }
  const steps = raw['steps']
  if (!Array.isArray(steps) || !steps.every(isValidStepRecord)) {
    return 'Persisted journal record contains malformed step entries.'
  }
  const createdAtMs = raw['createdAtMs']
  const updatedAtMs = raw['updatedAtMs']
  if (
    typeof createdAtMs !== 'number' ||
    !Number.isFinite(createdAtMs) ||
    typeof updatedAtMs !== 'number' ||
    !Number.isFinite(updatedAtMs)
  ) {
    return 'Persisted journal record contains invalid timestamps.'
  }
  return null
}

/**
 * Parses and validates a serialized `JournalRecord` JSON string.
 * Any corrupt JSON, unknown schema version, or invalid field produces a deterministic
 * `'quarantined'` record instead of throwing or silently returning `null`.
 *
 * @public
 */
export function decodeJournalRecord<Payload = unknown, Output = unknown>(
  scopeKey: string,
  rawJson: string,
): JournalRecord<Payload, Output> {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  } catch {
    return buildQuarantinedRecord(
      scopeKey,
      'Persisted journal record is not valid JSON.',
      rawJson,
    ) as JournalRecord<Payload, Output>
  }
  if (!isPlainObject(parsed)) {
    return buildQuarantinedRecord(
      scopeKey,
      'Persisted journal record must be a JSON object.',
      rawJson,
    ) as JournalRecord<Payload, Output>
  }
  const validationError = validateRecordShape(parsed, scopeKey)
  if (validationError !== null) {
    return buildQuarantinedRecord(scopeKey, validationError, rawJson) as JournalRecord<
      Payload,
      Output
    >
  }
  return parsed as unknown as JournalRecord<Payload, Output>
}

/**
 * Serializes a `JournalRecord` to JSON for durable storage.
 *
 * @public
 */
export function encodeJournalRecord(record: JournalRecord<unknown, unknown>): string {
  const encoded = JSON.stringify(record)
  if (typeof encoded !== 'string') {
    throw new TypeError('Journal record could not be serialized to JSON.')
  }
  return encoded
}
