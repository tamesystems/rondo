import {
  AttemptConflictError,
  CheckpointWriteError,
  DurabilityPolicyError,
  isBlockingStatus,
  runDurableEffect,
  type ClaimedAttempt,
  type DispatchResult,
  type EffectAbortSignal,
  type JournalRecord,
} from '@tamesystems/durable-effects'
import type { MutationCheckpoint, StackRuntimeEnv } from './bulk-recovery.ts'
import { isThrownNotSentRejection, type JdeOutcomeStatus } from './classify.ts'
import {
  createStackMutationJournalStore,
  createUniqueToken,
  journalRecordToMutationCheckpoint,
  legacyMutationCheckpointScopeKey,
  mutationCheckpointScopeKey,
  type MutationCheckpointPayload,
} from './mutation-checkpoint-journal.ts'

// Prepared Immutable Dispatch Unit & `@tamesystems/durable-effects` kernel adapter (Wave 2-Pre / 2.1).
// Every JDE mutation freezes its resolved inputs, mapped AIS payload, and optional pre-write
// baseline rows BEFORE claiming a durable checkpoint. Subsequent session state changes can never
// mutate an in-flight, resumed, or reconciled unit.

export interface PreparedDispatchUnit {
  readonly unitId: string
  readonly scopeKey: string
  readonly specId: string
  readonly branchPlant?: string | undefined
  readonly bindingKey: string
  readonly orchestration: string
  readonly label: string
  readonly inputsSummary: string
  readonly resolvedInputs: Readonly<Record<string, unknown>>
  readonly mappedPayload: unknown
  readonly baselineRows?: readonly Readonly<Record<string, unknown>>[] | undefined
  readonly reconcileInputs?: Readonly<Record<string, unknown>> | undefined
  readonly ownerIdentity?: string | undefined
  readonly createdAt: number
  readonly payloadBytes: number
}

export interface CreatePreparedDispatchUnitOptions {
  readonly unitId?: string | undefined
  readonly scopeKey?: string | undefined
  readonly specId: string
  readonly branchPlant?: string | undefined
  readonly bindingKey: string
  readonly orchestration: string
  readonly label: string
  readonly inputsSummary: string
  readonly resolvedInputs: Readonly<Record<string, unknown>>
  readonly mappedPayload: unknown
  readonly baselineRows?: readonly Readonly<Record<string, unknown>>[] | undefined
  readonly reconcileInputs?: Readonly<Record<string, unknown>> | undefined
  readonly ownerIdentity?: string | undefined
  readonly now: number
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return value
  }
  if (Object.isFrozen(value)) {
    return value
  }
  Object.freeze(value)
  if (Array.isArray(value)) {
    for (const entry of value) {
      deepFreeze(entry)
    }
    return value
  }
  for (const val of Object.values(value as Record<string, unknown>)) {
    deepFreeze(val)
  }
  return value
}

/** Deeply clones JSON-serializable data and recursively freezes it to guarantee immutability. */
export function freezeJsonClone<T>(value: T): T {
  if (value === undefined || value === null || typeof value !== 'object') {
    return value
  }
  try {
    const cloned = JSON.parse(JSON.stringify(value)) as T
    return deepFreeze(cloned)
  } catch {
    return deepFreeze(value)
  }
}

/** Measures the exact UTF-8 byte length of a string or JSON-serialized payload. */
export function measureUtf8Bytes(value: unknown): number {
  const text = typeof value === 'string' ? value : (JSON.stringify(value) ?? '')
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).byteLength
  }
  let bytes = 0
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code < 0x80) {
      bytes += 1
    } else if (code < 0x800) {
      bytes += 2
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      bytes += 4
      i += 1
    } else {
      bytes += 3
    }
  }
  return bytes
}

function optionalPreparedUnitFields(
  options: CreatePreparedDispatchUnitOptions,
): Partial<
  Pick<PreparedDispatchUnit, 'branchPlant' | 'baselineRows' | 'reconcileInputs' | 'ownerIdentity'>
> {
  const cleanBranch = options.branchPlant?.trim() ?? ''
  return {
    ...(cleanBranch !== '' ? { branchPlant: cleanBranch } : {}),
    ...(options.baselineRows !== undefined
      ? { baselineRows: freezeJsonClone(options.baselineRows) }
      : {}),
    ...(options.reconcileInputs !== undefined
      ? { reconcileInputs: freezeJsonClone(options.reconcileInputs) }
      : {}),
    ...(options.ownerIdentity !== undefined && options.ownerIdentity !== ''
      ? { ownerIdentity: options.ownerIdentity }
      : {}),
  }
}

/** Builds a frozen, immutable dispatch unit carrying exact attempted inputs, payload, and baseline. */
export function createPreparedDispatchUnit(
  options: CreatePreparedDispatchUnitOptions,
): PreparedDispatchUnit {
  const unitId = options.unitId?.trim() || createUniqueToken('du')
  const scopeKey =
    options.scopeKey?.trim() ||
    mutationCheckpointScopeKey({
      stackId: options.specId,
      branchPlant: options.branchPlant,
    })
  const resolvedInputs = freezeJsonClone(options.resolvedInputs)
  const mappedPayload = freezeJsonClone(options.mappedPayload)
  const payloadBytes = measureUtf8Bytes(mappedPayload)
  return Object.freeze({
    unitId,
    scopeKey,
    specId: options.specId,
    bindingKey: options.bindingKey,
    orchestration: options.orchestration,
    label: options.label,
    inputsSummary: options.inputsSummary,
    resolvedInputs,
    mappedPayload,
    ...optionalPreparedUnitFields(options),
    createdAt: options.now,
    payloadBytes,
  })
}

/** Converts a `PreparedDispatchUnit` into a versioned `MutationCheckpointPayload`. */
export function preparedUnitToCheckpointPayload(
  unit: PreparedDispatchUnit,
): MutationCheckpointPayload {
  return {
    specId: unit.specId,
    ...(unit.branchPlant !== undefined ? { branchPlant: unit.branchPlant } : {}),
    bindingKey: unit.bindingKey,
    orchestration: unit.orchestration,
    label: unit.label,
    inputsSummary: unit.inputsSummary,
    unitId: unit.unitId,
    resolvedInputs: unit.resolvedInputs,
    mappedPayload: unit.mappedPayload,
    ...(unit.baselineRows !== undefined ? { baselineRows: unit.baselineRows } : {}),
    ...(unit.reconcileInputs !== undefined ? { reconcileInputs: unit.reconcileInputs } : {}),
    ...(unit.ownerIdentity !== undefined ? { ownerIdentity: unit.ownerIdentity } : {}),
  }
}

export interface DispatchPreparedMutationOptions<T> {
  readonly unit: PreparedDispatchUnit
  readonly env: StackRuntimeEnv
  /** Optional check executed right after durable claim, before remote send. Returning false aborts as `not-sent`. */
  readonly beforeSend?: (() => boolean) | undefined
  readonly send: (
    attempt: ClaimedAttempt<MutationCheckpointPayload>,
    signal?: EffectAbortSignal,
  ) => Promise<T>
  readonly classify: (value: T) => { readonly status: JdeOutcomeStatus; readonly message: string }
}

export type DispatchPreparedMutationResult<T> =
  | {
      readonly outcome: 'confirmed'
      readonly value: T
      readonly message: string
    }
  | {
      readonly outcome: 'rejected'
      readonly notSent: boolean
      readonly value?: T | undefined
      readonly error?: unknown
      readonly message: string
    }
  | {
      readonly outcome: 'uncertain'
      readonly value?: T | undefined
      readonly error?: unknown
      readonly message: string
      readonly checkpoint: MutationCheckpoint
    }
  | {
      readonly outcome: 'blocked'
      readonly error: unknown
      readonly message: string
    }

function buildFallbackUnknownCheckpoint(
  unit: PreparedDispatchUnit,
  record: JournalRecord<MutationCheckpointPayload, unknown>,
  message: string,
  nowMs: number,
): MutationCheckpoint {
  return {
    specId: unit.specId,
    ...(unit.branchPlant !== undefined ? { branchPlant: unit.branchPlant } : {}),
    scopeKey: record.scopeKey,
    attemptId: record.attemptId,
    revision: record.revision,
    ...(unit.ownerIdentity !== undefined ? { ownerIdentity: unit.ownerIdentity } : {}),
    bindingKey: unit.bindingKey,
    orchestration: unit.orchestration,
    label: unit.label,
    inputsSummary: unit.inputsSummary,
    unitId: unit.unitId,
    resolvedInputs: unit.resolvedInputs,
    mappedPayload: unit.mappedPayload,
    ...(unit.baselineRows !== undefined ? { baselineRows: unit.baselineRows } : {}),
    ...(unit.reconcileInputs !== undefined ? { reconcileInputs: unit.reconcileInputs } : {}),
    status: 'uncertain',
    message,
    updatedAt: nowMs,
  }
}

function classifyPreClaimError(caught: unknown): {
  readonly outcome: 'blocked'
  readonly error: unknown
  readonly message: string
} {
  if (
    caught instanceof CheckpointWriteError ||
    caught instanceof AttemptConflictError ||
    caught instanceof DurabilityPolicyError
  ) {
    return { outcome: 'blocked', error: caught, message: caught.message }
  }
  const message = caught instanceof Error ? caught.message : String(caught)
  return { outcome: 'blocked', error: caught, message }
}

function classifyDispatchReply<T>(
  value: T,
  classify: (value: T) => { readonly status: JdeOutcomeStatus; readonly message: string },
): DispatchResult<T> {
  const classified = classify(value)
  if (classified.status === 'success') {
    return { outcome: 'confirmed', output: value, message: classified.message }
  }
  if (classified.status === 'failure') {
    return { outcome: 'rejected', dispatch: 'sent', message: classified.message }
  }
  return { outcome: 'uncertain', message: classified.message }
}

function projectDurableEffectResult<T>(options: {
  readonly unit: PreparedDispatchUnit
  readonly env: StackRuntimeEnv
  readonly effectResult: Awaited<ReturnType<typeof runDurableEffect<MutationCheckpointPayload, T>>>
  readonly capturedValue: T | undefined
}): DispatchPreparedMutationResult<T> {
  const { unit, env, effectResult, capturedValue } = options
  if (effectResult.outcome === 'confirmed') {
    return {
      outcome: 'confirmed',
      value: effectResult.output,
      message: effectResult.message ?? 'OK',
    }
  }
  if (effectResult.outcome === 'rejected') {
    return {
      outcome: 'rejected',
      notSent: effectResult.dispatch === 'not-sent',
      ...(capturedValue !== undefined ? { value: capturedValue } : {}),
      ...(effectResult.error !== undefined ? { error: effectResult.error } : {}),
      message: effectResult.message ?? 'Update rejected by EnterpriseOne.',
    }
  }
  const message = effectResult.message ?? 'EnterpriseOne did not confirm this update.'
  const checkpoint =
    journalRecordToMutationCheckpoint(
      unit.specId,
      effectResult.record as JournalRecord<MutationCheckpointPayload, undefined>,
    ) ?? buildFallbackUnknownCheckpoint(unit, effectResult.record, message, env.now())
  return {
    outcome: 'uncertain',
    ...(capturedValue !== undefined ? { value: capturedValue } : {}),
    ...(effectResult.error !== undefined ? { error: effectResult.error } : {}),
    message,
    checkpoint,
  }
}

/**
 * Executes a single `PreparedDispatchUnit` through `@tamesystems/durable-effects` `runDurableEffect`.
 *
 * Guarantees:
 * - Atomic durable claim of the frozen `PreparedDispatchUnit` BEFORE `send()` runs.
 * - Claim/storage errors return `{ outcome: 'blocked' }` with zero remote calls.
 * - Definitive success (`confirmed`) or definitive failure (`rejected`) settles and clears the claim.
 * - `OutcomeUnknownError`, `'unknown'` replies, or post-ack settlement failures keep the blocking
 *   checkpoint intact (including frozen `resolvedInputs`, `mappedPayload`, and `baselineRows`).
 */
export async function dispatchPreparedMutation<T>(
  options: DispatchPreparedMutationOptions<T>,
): Promise<DispatchPreparedMutationResult<T>> {
  const { unit, env } = options
  const store = createStackMutationJournalStore(env)
  let capturedValue: T | undefined

  try {
    // Read-only legacy admission gate: an unresolved legacy checkpoint for this scope MUST block
    // new v2 claims instead of allowing concurrent dispatch across key versions.
    const legacyKey = legacyMutationCheckpointScopeKey({
      stackId: unit.specId,
      branchPlant: unit.branchPlant,
    })
    if (legacyKey !== '' && legacyKey !== unit.scopeKey) {
      const legacyRecord = await store.read(legacyKey)
      if (legacyRecord !== null && isBlockingStatus(legacyRecord.status)) {
        throw new AttemptConflictError(
          `Blocked mutation: unresolved legacy checkpoint "${legacyKey}" must be reconciled before sending a new update.`,
          {
            scopeKey: legacyKey,
            existingAttemptId: legacyRecord.attemptId,
            existingStatus: legacyRecord.status,
            actualRevision: legacyRecord.revision,
          },
        )
      }
    }
    const effectResult = await runDurableEffect<MutationCheckpointPayload, T>({
      store,
      scopeKey: unit.scopeKey,
      attemptId: unit.unitId,
      payload: preparedUnitToCheckpointPayload(unit),
      allowBestEffortMutations: env.mutationDurability === 'accept-best-effort',
      terminal: 'release',
      clock: env.now,
      createId: () => createUniqueToken('rev'),
      isRejectedError: isThrownNotSentRejection,
      dispatch: async (attempt, signal): Promise<DispatchResult<T>> => {
        if (signal?.aborted === true) {
          return {
            outcome: 'rejected',
            dispatch: 'not-sent',
            error: signal.reason,
            message:
              signal.reason instanceof Error
                ? signal.reason.message
                : 'Active lock lease aborted before sending.',
          }
        }
        if (options.beforeSend !== undefined && !options.beforeSend()) {
          return {
            outcome: 'rejected',
            dispatch: 'not-sent',
            message: 'Session changed before sending.',
          }
        }
        const value = await options.send(attempt, signal)
        capturedValue = value
        return classifyDispatchReply(value, options.classify)
      },
    })
    return projectDurableEffectResult({
      unit,
      env,
      effectResult,
      capturedValue,
    })
  } catch (caught: unknown) {
    return classifyPreClaimError(caught)
  }
}
