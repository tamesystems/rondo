import {
  AttemptConflictError,
  CheckpointWriteError,
  DurabilityPolicyError,
  freezeCanonicalJson,
  runDurableEffect,
  type ClaimedAttempt,
  type DispatchResult,
  type EffectAbortSignal,
  type JournalRecord,
} from '@tamesystems/durable-effects'
import { JdeConfigurationError } from '@tamesystems/jde-wire'
import {
  assertWritePermittedEffectMode,
  requireStackEffectMode,
  type MutationCheckpoint,
  type StackRuntimeEnv,
} from './bulk-recovery.ts'
import { isThrownNotSentRejection, type JdeOutcomeStatus } from './classify.ts'
import { acquireDurableScopeAdmissionLock } from './durable-domain.ts'
import type { DurableWriteIntent } from './durable-write-capability.ts'
import {
  EXECUTION_ENVELOPE_SCHEMA_VERSION,
  type SessionExecutionEnvelope,
} from './execution-envelope.ts'
import {
  bestEffortReleaseTerminalRecord,
  createStackMutationJournalStore,
  createUniqueToken,
  findBlockingScopeClaimAsync,
  journalRecordToMutationCheckpoint,
  mutationCheckpointScopeKey,
  type MutationCheckpointPayload,
} from './mutation-checkpoint-journal.ts'
import { parseEffectScopeKey } from './scope-key.ts'

// Prepared Immutable Dispatch Unit & `@tamesystems/durable-effects` kernel adapter (Wave 2-Pre / 2.1).
// Every JDE mutation freezes its resolved inputs, mapped AIS payload, and optional pre-write
// baseline rows BEFORE claiming a durable checkpoint. Subsequent session state changes can never
// mutate an in-flight, resumed, or reconciled unit.

export interface PreparedDispatchUnit {
  readonly schemaVersion: typeof EXECUTION_ENVELOPE_SCHEMA_VERSION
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
  readonly intent?: DurableWriteIntent | undefined
  readonly baselineRows?: readonly Readonly<Record<string, unknown>>[] | undefined
  readonly reconcileInputs?: Readonly<Record<string, unknown>> | undefined
  readonly executionEnvelope?: SessionExecutionEnvelope | undefined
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
  readonly intent?: DurableWriteIntent | undefined
  readonly baselineRows?: readonly Readonly<Record<string, unknown>>[] | undefined
  readonly reconcileInputs?: Readonly<Record<string, unknown>> | undefined
  readonly executionEnvelope?: SessionExecutionEnvelope | undefined
  readonly now: number
}

/** Deeply clones canonical JSON-serializable data and recursively freezes it to guarantee immutability. */
export function freezeJsonClone<T>(value: T): T {
  return freezeCanonicalJson(value)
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
  Pick<
    PreparedDispatchUnit,
    'branchPlant' | 'intent' | 'baselineRows' | 'reconcileInputs' | 'executionEnvelope'
  >
> {
  const cleanBranch = options.branchPlant?.trim() ?? ''
  return {
    ...(cleanBranch !== '' ? { branchPlant: cleanBranch } : {}),
    ...(options.intent !== undefined ? { intent: freezeJsonClone(options.intent) } : {}),
    ...(options.baselineRows !== undefined
      ? { baselineRows: freezeJsonClone(options.baselineRows) }
      : {}),
    ...(options.reconcileInputs !== undefined
      ? { reconcileInputs: freezeJsonClone(options.reconcileInputs) }
      : {}),
    ...(options.executionEnvelope !== undefined
      ? { executionEnvelope: freezeJsonClone(options.executionEnvelope) }
      : {}),
  }
}

/** Builds a frozen, immutable dispatch unit carrying exact attempted inputs, payload, intent, and envelope. */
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
    schemaVersion: EXECUTION_ENVELOPE_SCHEMA_VERSION,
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
    schemaVersion: unit.schemaVersion,
    specId: unit.specId,
    ...(unit.branchPlant !== undefined ? { branchPlant: unit.branchPlant } : {}),
    bindingKey: unit.bindingKey,
    orchestration: unit.orchestration,
    label: unit.label,
    inputsSummary: unit.inputsSummary,
    unitId: unit.unitId,
    resolvedInputs: unit.resolvedInputs,
    mappedPayload: unit.mappedPayload,
    ...(unit.intent !== undefined ? { intent: unit.intent } : {}),
    ...(unit.baselineRows !== undefined ? { baselineRows: unit.baselineRows } : {}),
    ...(unit.reconcileInputs !== undefined ? { reconcileInputs: unit.reconcileInputs } : {}),
    ...(unit.executionEnvelope !== undefined ? { executionEnvelope: unit.executionEnvelope } : {}),
  }
}

export interface DispatchPreparedMutationOptions<T> {
  readonly unit: PreparedDispatchUnit
  readonly env: StackRuntimeEnv
  /** Optional check executed right after durable claim, before remote send. Returning false aborts as `not-sent`. */
  readonly beforeSend?: (() => boolean) | undefined
  /** True only when dispatching against a verified in-memory Offline Sandbox mock (`isOfflineMockEnterpriseOne`). */
  readonly offlineMock?: boolean | undefined
  /** Terminal journal retention policy after confirmation/rejection (defaults to `'release'`). */
  readonly terminal?: 'release' | 'retain' | 'retain-confirmed' | undefined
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
    schemaVersion: unit.schemaVersion,
    specId: unit.specId,
    ...(unit.branchPlant !== undefined ? { branchPlant: unit.branchPlant } : {}),
    scopeKey: record.scopeKey,
    attemptId: record.attemptId,
    revision: record.revision,
    ...(unit.executionEnvelope !== undefined ? { executionEnvelope: unit.executionEnvelope } : {}),
    bindingKey: unit.bindingKey,
    orchestration: unit.orchestration,
    label: unit.label,
    inputsSummary: unit.inputsSummary,
    unitId: unit.unitId,
    resolvedInputs: unit.resolvedInputs,
    mappedPayload: unit.mappedPayload,
    ...(unit.intent !== undefined ? { intent: unit.intent } : {}),
    ...(unit.baselineRows !== undefined ? { baselineRows: unit.baselineRows } : {}),
    ...(unit.reconcileInputs !== undefined ? { reconcileInputs: unit.reconcileInputs } : {}),
    status: 'uncertain',
    message,
    updatedAt: nowMs,
  }
}

function classifyPreClaimError(
  caught: unknown,
  env: StackRuntimeEnv,
): {
  readonly outcome: 'blocked'
  readonly error: unknown
  readonly message: string
} {
  if (
    caught instanceof CheckpointWriteError ||
    caught instanceof AttemptConflictError ||
    caught instanceof DurabilityPolicyError
  ) {
    const message =
      caught instanceof DurabilityPolicyError
        ? (env.durabilityPolicyMessage ?? caught.message)
        : caught.message
    return { outcome: 'blocked', error: caught, message }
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
async function maybeClearStaleRejectedRecord(
  store: ReturnType<typeof createStackMutationJournalStore>,
  env: StackRuntimeEnv,
  terminalMode: 'release' | 'retain' | 'retain-confirmed',
  scopeKey: string,
): Promise<void> {
  if (terminalMode !== 'retain-confirmed') {
    return
  }
  const existing = await store.read(scopeKey)
  if (existing !== null && existing.status === 'rejected') {
    await bestEffortReleaseTerminalRecord({
      store,
      env,
      token: {
        scopeKey,
        attemptId: existing.attemptId,
        revision: existing.revision,
      },
    })
  }
}

async function maybeClearRetainedRejection<T>(
  store: ReturnType<typeof createStackMutationJournalStore>,
  env: StackRuntimeEnv,
  terminalMode: 'release' | 'retain' | 'retain-confirmed',
  scopeKey: string,
  effectResult: Awaited<ReturnType<typeof runDurableEffect<MutationCheckpointPayload, T>>>,
): Promise<void> {
  if (
    terminalMode === 'retain-confirmed' &&
    effectResult.outcome === 'rejected' &&
    effectResult.record !== null
  ) {
    await bestEffortReleaseTerminalRecord({
      store,
      env,
      token: {
        scopeKey,
        attemptId: effectResult.record.attemptId,
        revision: effectResult.record.revision,
      },
    })
  }
}

export async function dispatchPreparedMutation<T>(
  options: DispatchPreparedMutationOptions<T>,
): Promise<DispatchPreparedMutationResult<T>> {
  const { unit, env } = options
  try {
    const mode = requireStackEffectMode(env)
    assertWritePermittedEffectMode(
      mode,
      unit.intent?.kind ?? 'orchestration',
      unit.label,
      env.durabilityPolicyMessage,
      options.offlineMock === true,
    )
  } catch (caught: unknown) {
    return classifyPreClaimError(
      caught instanceof JdeConfigurationError ? caught : new JdeConfigurationError(String(caught)),
      env,
    )
  }
  const store = createStackMutationJournalStore(env)
  const scope = { stackId: unit.specId, branchPlant: unit.branchPlant }
  const isScriptCall = parseEffectScopeKey(unit.scopeKey)?.kind === 'script-call'
  const excludedKeys = isScriptCall
    ? [unit.scopeKey, mutationCheckpointScopeKey(scope)]
    : unit.scopeKey
  let capturedValue: T | undefined

  const admissionLease = await acquireDurableScopeAdmissionLock(store, env, scope)
  let leaseReleased = false
  const releaseAdmission = () => {
    if (!leaseReleased) {
      leaseReleased = true
      admissionLease.release()
    }
  }
  try {
    const destination =
      unit.executionEnvelope !== undefined
        ? {
            environment: unit.executionEnvelope.environment,
            targetIdentity: unit.executionEnvelope.targetIdentity,
          }
        : undefined
    const crossScopeBlocking = await findBlockingScopeClaimAsync(
      store,
      scope,
      excludedKeys,
      destination,
    )
    if (crossScopeBlocking !== undefined) {
      releaseAdmission()
      const conflict = new AttemptConflictError(
        `Another tab or earlier action has an unresolved ${crossScopeBlocking.status} claim ("${crossScopeBlocking.scopeKey}") in this Stack. Refresh and reconcile before sending another write.`,
        {
          scopeKey: crossScopeBlocking.scopeKey,
          existingAttemptId: crossScopeBlocking.attemptId,
          existingStatus: crossScopeBlocking.status,
          actualRevision: crossScopeBlocking.revision,
        },
      )
      return { outcome: 'blocked', error: conflict, message: conflict.message }
    }
    const terminalMode = options.terminal ?? 'release'
    await maybeClearStaleRejectedRecord(store, env, terminalMode, unit.scopeKey)
    const effectResult = await runDurableEffect<MutationCheckpointPayload, T>({
      store,
      scopeKey: unit.scopeKey,
      attemptId: unit.unitId,
      payload: preparedUnitToCheckpointPayload(unit),
      admit: () => {
        releaseAdmission()
        return options.beforeSend !== undefined ? options.beforeSend() : true
      },
      allowBestEffortMutations: env.mutationDurability === 'accept-best-effort',
      terminal: terminalMode === 'release' ? 'release' : 'retain',
      clock: env.now,
      createId: () => createUniqueToken('rev'),
      isRejectedError: isThrownNotSentRejection,
      dispatch: async (attempt, signal): Promise<DispatchResult<T>> => {
        const value = await options.send(attempt, signal)
        capturedValue = value
        return classifyDispatchReply(value, options.classify)
      },
    })
    await maybeClearRetainedRejection(store, env, terminalMode, unit.scopeKey, effectResult)
    return projectDurableEffectResult({
      unit,
      env,
      effectResult,
      capturedValue,
    })
  } catch (caught: unknown) {
    return classifyPreClaimError(caught, env)
  } finally {
    releaseAdmission()
  }
}
