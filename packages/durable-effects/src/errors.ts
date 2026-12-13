import type { DurabilityTier, JournalRecordStatus } from './types.ts'

const CHECKPOINT_WRITE_ERROR_BRAND = Symbol.for('@tamesystems/durable-effects/CheckpointWriteError')

const ATTEMPT_CONFLICT_ERROR_BRAND = Symbol.for('@tamesystems/durable-effects/AttemptConflictError')

const DURABILITY_POLICY_ERROR_BRAND = Symbol.for(
  '@tamesystems/durable-effects/DurabilityPolicyError',
)

const QUARANTINED_RECORD_ERROR_BRAND = Symbol.for(
  '@tamesystems/durable-effects/QuarantinedRecordError',
)

function defineBrand(target: object, brand: symbol): void {
  Object.defineProperty(target, brand, {
    value: true,
    enumerable: false,
    configurable: false,
    writable: false,
  })
}

function hasBrand(value: unknown, brand: symbol): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as Readonly<Record<symbol, unknown>>)[brand] === true
  )
}

/**
 * Options for constructing a `CheckpointWriteError`.
 *
 * @public
 */
export interface CheckpointWriteErrorOptions {
  readonly cause?: unknown
  readonly scopeKey?: string | undefined
}

/**
 * Thrown when a `JournalStore` fails to read, claim, or persist a durable checkpoint.
 * When thrown prior to dispatch, the remote effect MUST NOT have been invoked.
 *
 * @public
 */
export class CheckpointWriteError extends Error {
  readonly code = 'CHECKPOINT_WRITE_FAILED' as const
  readonly scopeKey: string | undefined

  constructor(
    message: string = 'Cannot persist the durable effect checkpoint.',
    options?: CheckpointWriteErrorOptions,
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined)
    this.name = 'CheckpointWriteError'
    this.scopeKey = options?.scopeKey
    defineBrand(this, CHECKPOINT_WRITE_ERROR_BRAND)
  }
}

/**
 * Options for constructing an `AttemptConflictError`.
 *
 * @public
 */
export interface AttemptConflictErrorOptions {
  readonly scopeKey?: string | undefined
  readonly existingAttemptId?: string | undefined
  readonly existingStatus?: JournalRecordStatus | undefined
  readonly expectedRevision?: string | undefined
  readonly actualRevision?: string | undefined
  readonly cause?: unknown
}

/**
 * Thrown when an atomic claim, settlement, clear, or reconciliation fails due to an active
 * pending/uncertain/quarantined attempt or a stale compare-and-swap revision.
 *
 * @public
 */
export class AttemptConflictError extends Error {
  readonly code = 'ATTEMPT_CONFLICT' as const
  readonly scopeKey: string | undefined
  readonly existingAttemptId: string | undefined
  readonly existingStatus: JournalRecordStatus | undefined
  readonly expectedRevision: string | undefined
  readonly actualRevision: string | undefined

  constructor(
    message: string = 'Effect attempt conflicts with an existing journal record.',
    options?: AttemptConflictErrorOptions,
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined)
    this.name = 'AttemptConflictError'
    this.scopeKey = options?.scopeKey
    this.existingAttemptId = options?.existingAttemptId
    this.existingStatus = options?.existingStatus
    this.expectedRevision = options?.expectedRevision
    this.actualRevision = options?.actualRevision
    defineBrand(this, ATTEMPT_CONFLICT_ERROR_BRAND)
  }
}

/**
 * Options for constructing a `DurabilityPolicyError`.
 *
 * @public
 */
export interface DurabilityPolicyErrorOptions {
  readonly durability: DurabilityTier
  readonly scopeKey?: string | undefined
}

/**
 * Thrown when a mutation is attempted on a `best-effort` store without the caller explicitly
 * opting in via `allowBestEffortMutations: true`.
 *
 * @public
 */
export class DurabilityPolicyError extends Error {
  readonly code = 'DURABILITY_POLICY_VIOLATION' as const
  readonly durability: DurabilityTier
  readonly scopeKey: string | undefined

  constructor(
    message: string = 'Refusing to dispatch mutation on best-effort storage without allowBestEffortMutations: true.',
    options?: DurabilityPolicyErrorOptions,
  ) {
    super(message)
    this.name = 'DurabilityPolicyError'
    this.durability = options?.durability ?? 'best-effort'
    this.scopeKey = options?.scopeKey
    defineBrand(this, DURABILITY_POLICY_ERROR_BRAND)
  }
}

/**
 * Options for constructing a `QuarantinedRecordError`.
 *
 * @public
 */
export interface QuarantinedRecordErrorOptions {
  readonly rawSnapshot?: string | undefined
  readonly cause?: unknown
}

/**
 * Represents a persisted journal record that could not be safely decoded or upgraded and
 * has been quarantined to prevent conflicting dispatch.
 *
 * @public
 */
export class QuarantinedRecordError extends Error {
  readonly code = 'QUARANTINED_RECORD' as const
  readonly scopeKey: string
  readonly reason: string
  readonly rawSnapshot: string | undefined

  constructor(scopeKey: string, reason: string, options?: QuarantinedRecordErrorOptions) {
    super(
      `Journal record for scope "${scopeKey}" is quarantined: ${reason}`,
      options?.cause !== undefined ? { cause: options.cause } : undefined,
    )
    this.name = 'QuarantinedRecordError'
    this.scopeKey = scopeKey
    this.reason = reason
    this.rawSnapshot = options?.rawSnapshot
    defineBrand(this, QUARANTINED_RECORD_ERROR_BRAND)
  }
}

/**
 * Cross-copy safe type guard for `CheckpointWriteError`.
 *
 * @public
 */
export function isCheckpointWriteError(value: unknown): value is CheckpointWriteError {
  return hasBrand(value, CHECKPOINT_WRITE_ERROR_BRAND)
}

/**
 * Cross-copy safe type guard for `AttemptConflictError`.
 *
 * @public
 */
export function isAttemptConflictError(value: unknown): value is AttemptConflictError {
  return hasBrand(value, ATTEMPT_CONFLICT_ERROR_BRAND)
}

/**
 * Cross-copy safe type guard for `DurabilityPolicyError`.
 *
 * @public
 */
export function isDurabilityPolicyError(value: unknown): value is DurabilityPolicyError {
  return hasBrand(value, DURABILITY_POLICY_ERROR_BRAND)
}

/**
 * Cross-copy safe type guard for `QuarantinedRecordError`.
 *
 * @public
 */
export function isQuarantinedRecordError(value: unknown): value is QuarantinedRecordError {
  return hasBrand(value, QUARANTINED_RECORD_ERROR_BRAND)
}
