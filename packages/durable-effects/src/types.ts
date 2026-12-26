import { CheckpointWriteError } from './errors.ts'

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
  readonly handoffDeadlineMs?: number | undefined
  readonly settleGraceMs?: number | undefined
  readonly quarantineReason?: string | undefined
  readonly rawCorruptSnapshot?: string | undefined
  readonly createdAtMs: number
  readonly updatedAtMs: number
}

/** Per-effect bounds on transport handoff and subsequent remote settlement. @public */
export interface HandoffOptions {
  readonly maxHandoffMs?: number | undefined
  readonly settleGraceMs?: number | undefined
}

const MAX_WINDOW_MS = 86_400_000

function validWindow(value: unknown, minimum: number): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= minimum &&
    value <= MAX_WINDOW_MS
  )
}

export function validateHandoffOptions(request: HandoffOptions & { readonly scopeKey: string }): {
  maxHandoffMs: number
  settleGraceMs: number
} {
  const { maxHandoffMs = 30_000, settleGraceMs = 30_000 } = request
  if (!validWindow(maxHandoffMs, 1) || !validWindow(settleGraceMs, 0)) {
    throw new CheckpointWriteError('Invalid durable effect handoff or settlement window.', {
      scopeKey: request.scopeKey,
    })
  }
  return { maxHandoffMs, settleGraceMs }
}

export function claimWindow(request: ClaimRequest): {
  handoffDeadlineMs: number
  settleGraceMs: number
} {
  if (!Number.isFinite(request.nowMs)) {
    throw new CheckpointWriteError('Durable effect clock returned a non-finite timestamp.', {
      scopeKey: request.scopeKey,
    })
  }
  const { maxHandoffMs, settleGraceMs } = validateHandoffOptions(request)
  return { handoffDeadlineMs: request.nowMs + maxHandoffMs, settleGraceMs }
}

/**
 * Atomic compare-and-swap claim request written BEFORE dispatching any side effect.
 *
 * @public
 */
export interface ClaimRequest<Payload = unknown> extends HandoffOptions {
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

/**
 * Explicit backend lock/lease fencing handle acquired by `JournalDispatchOwnership.hold`
 * and threaded through `ClaimedAttempt.fence` to transport handoff.
 *
 * @public
 */
export interface DispatchLockFence {
  readonly lockName: string
  readonly ownerId: string
  readonly fenceToken: string
  readonly scopeKey?: string | undefined
  readonly attemptId?: string | undefined
  readonly revision?: string | undefined
  readonly signal?: EffectAbortSignal | undefined
}

declare const claimedAttemptBrand: unique symbol

/**
 * Active durable attempt minted by `runDurableEffect` strictly AFTER acquiring dispatch ownership
 * and committing a `'pending'` checkpoint. Revoked automatically when dispatch ownership exits
 * or when consumed once by a permitted remote write capability.
 *
 * @public
 */
export interface ClaimedAttempt<Payload = unknown> extends JournalRecord<Payload, unknown> {
  readonly status: 'pending'
  /** Explicit server/backend lock lease fencing handle bound to this attempt, if provided by ownership. */
  readonly fence?: DispatchLockFence | undefined
  readonly [claimedAttemptBrand]: true
}

/**
 * Optional modifiers for `JournalStore.clear`.
 *
 * @public
 */
export interface ClearRecordOptions {
  /**
   * Explicitly permits deleting a `'quarantined'` corrupt record.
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
   * Backends with renewable server leases (such as Ignition Gateway locks) pass a live
   * `EffectAbortSignal` and explicit `DispatchLockFence` bound strictly to this held lock.
   */
  hold<T>(
    key: string,
    work: (signal?: EffectAbortSignal, fence?: DispatchLockFence) => Promise<T>,
  ): Promise<T>
  /** Returns true when `key` is actively held by any handle on the same backend. */
  isHeld(key: string): boolean | Promise<boolean>
}

/** Read-only view of a `JournalStore` without claim, settle, clear, or ownership authority. @public */
export interface JournalReader {
  /** Declared durability tier verified by `@tamesystems/durable-effects/testing`. */
  readonly durability: DurabilityTier
  read<Payload = unknown, Output = unknown>(
    scopeKey: string,
  ): Promise<JournalRecord<Payload, Output> | null>
  list<Payload = unknown, Output = unknown>(
    prefix?: string,
  ): Promise<readonly JournalRecord<Payload, Output>[]>
}

/**
 * Storage port enforcing atomic claim, revision-checked settlement, and fail-closed corruption
 * quarantine. Generic key-value `getItem`/`setItem` pairs are insufficient to implement this port.
 *
 * @public
 */
export interface JournalStore extends JournalReader {
  /**
   * Required backend-scoped active-dispatch ownership port used by `runDurableEffect`,
   * `reconcileAttempt`, and `attestAttempt` to coordinate ownership before claim and block
   * concurrent reconciliation of live in-flight dispatches.
   */
  readonly ownership: JournalDispatchOwnership
  /** Optional ordinary typed JSON data store backed by the same storage primitive. */
  readonly data?: JournalDataStore | undefined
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

// FNV-1a-128 over UTF-16LE preserves every JS code unit, including lone surrogates.
function quarantineRevision(raw: string): string {
  const prime = 0x0000000001000000000000000000013bn
  let hash = 0x6c62272e07bb014262b821756295c58dn
  for (let i = 0; i < raw.length; i++) {
    const unit = raw.charCodeAt(i)
    hash = BigInt.asUintN(128, (hash ^ BigInt(unit & 0xff)) * prime)
    hash = BigInt.asUintN(128, (hash ^ BigInt(unit >>> 8)) * prime)
  }
  return `quarantined:v2:${raw.length}:${hash.toString(16).padStart(32, '0')}`
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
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
    // The adapter compares this opaque revision again inside its clear transaction.
    revision: quarantineRevision(rawSnapshot),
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
    return 'Unsupported journal schemaVersion.'
  }
  if (raw['scopeKey'] !== scopeKey) {
    return 'Persisted journal scopeKey does not match requested scope.'
  }
  if (typeof raw['attemptId'] !== 'string' || raw['attemptId'].trim().length === 0) {
    return 'Persisted journal record is missing a valid attemptId.'
  }
  if (typeof raw['revision'] !== 'string' || raw['revision'].trim().length === 0) {
    return 'Persisted journal record is missing a valid revision.'
  }
  if (typeof raw['status'] !== 'string' || !VALID_RECORD_STATUSES.has(raw['status'])) {
    return 'Persisted journal record has invalid status.'
  }
  return null
}

function validateRecordShape(raw: Record<string, unknown>, scopeKey: string): string | null {
  const metaError = validateRecordMetadata(raw, scopeKey)
  if (metaError !== null) {
    return metaError
  }
  const stepIndex = raw['stepIndex']
  if (!isNonNegativeInt(stepIndex)) {
    return 'Persisted journal record has an invalid stepIndex.'
  }
  const steps = raw['steps']
  if (!Array.isArray(steps) || !steps.every(isValidStepRecord)) {
    return 'Persisted journal record contains malformed step entries.'
  }
  if (stepIndex > steps.length) {
    return 'Persisted journal stepIndex exceeds the step count.'
  }
  if (
    !isOptionalString(raw['message']) ||
    !isOptionalString(raw['quarantineReason']) ||
    !isOptionalString(raw['rawCorruptSnapshot'])
  ) {
    return 'Persisted journal record contains malformed text fields.'
  }
  const createdAtMs = raw['createdAtMs']
  const updatedAtMs = raw['updatedAtMs']
  if (!Number.isFinite(createdAtMs) || !Number.isFinite(updatedAtMs)) {
    return 'Persisted journal record contains invalid timestamps.'
  }
  return validatePendingWindow(raw, createdAtMs)
}

function validatePendingWindow(raw: Record<string, unknown>, createdAtMs: unknown): string | null {
  if (raw['status'] === 'pending') {
    const deadline = raw['handoffDeadlineMs']
    if (
      typeof deadline !== 'number' ||
      typeof createdAtMs !== 'number' ||
      !validWindow(deadline - createdAtMs, 1) ||
      !validWindow(raw['settleGraceMs'], 0)
    ) {
      return 'Persisted pending record has an invalid handoff deadline or settlement grace.'
    }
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

// JSON omits optional undefined object properties. All other enumerable data must survive.
export function survivesEncoding(value: unknown, wire: unknown): boolean {
  if (Object.is(value, wire)) {
    return true
  }
  if (Array.isArray(value)) {
    return (
      Array.isArray(wire) &&
      value.length === wire.length &&
      Object.keys(value).length === wire.length &&
      wire.every((item, index) => survivesEncoding(value[index], item))
    )
  }
  if (!isPlainObject(value) || !isPlainObject(wire)) {
    return false
  }
  const prototype: unknown = Object.getPrototypeOf(value)
  if (prototype !== null && prototype !== Object.prototype) {
    return false
  }
  const keys = Object.keys(value).filter((key) => value[key] !== undefined)
  return (
    keys.length === Object.keys(wire).length &&
    keys.every((key) => Object.hasOwn(wire, key) && survivesEncoding(value[key], wire[key]))
  )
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
  const wire: unknown = JSON.parse(encoded)
  if (!isPlainObject(wire) || !survivesEncoding(record, wire)) {
    throw new TypeError('Journal evidence cannot be preserved in JSON.')
  }
  const error = validateRecordShape(wire, record.scopeKey)
  if (error !== null) {
    throw new TypeError(error)
  }
  return encoded
}

/** Typed JSON entry or fail-closed corrupt diagnostic returned by `JournalDataStore`. @public */
export type JournalDataEntry<T = unknown> =
  | { readonly status: 'ok'; readonly key: string; readonly value: T; readonly revision: string }
  | {
      readonly status: 'corrupt'
      readonly key: string
      readonly revision: string
      readonly reason: string
      readonly raw: string
    }

/** Result of a committed `JournalDataStore.putData` write. @public */
export interface JournalDataPutResult {
  readonly key: string
  readonly revision: string
}

/** Optional compare-and-swap precondition for `JournalDataStore.putData`. @public */
export interface JournalDataPutOptions {
  readonly ifMatch?: string | null | undefined
}

/** Optional compare-and-swap precondition for `JournalDataStore.deleteData`. @public */
export type JournalDataDeleteOptions = JournalDataPutOptions

/** Ordinary typed JSON data store over `CasKv` without remote-effect `JournalRecord` envelopes. @public */
export interface JournalDataStore {
  getData<T = unknown>(key: string): Promise<JournalDataEntry<T> | null>
  listData<T = unknown>(prefix?: string): Promise<readonly JournalDataEntry<T>[]>
  putData<T>(key: string, value: T, options?: JournalDataPutOptions): Promise<JournalDataPutResult>
  deleteData(key: string, options?: JournalDataDeleteOptions): Promise<void>
}
