import {
  adaptCasKeyValueStorageToCasKv,
  createMemoryCasKv,
  type CasKv,
  type CasKvEntry,
  type CasKvMutationOptions,
  type CasKvValue,
  type CasResult,
  type MemoryCasKv,
} from './cas-kv.ts'
import {
  AttemptConflictError,
  CheckpointWriteError,
  isAttemptConflictError,
  isCheckpointWriteError,
  isDurabilityPolicyError,
} from './errors.ts'
import { createJournalStore, JOURNAL_DATA_PREFIX, type CasJournalStore } from './journal-store.ts'
import { reconcileAttempt, runDurableEffect } from './kernel.ts'
import { createInProcessDispatchOwnership } from './ownership.ts'
import {
  decodeJournalRecord,
  type ClaimRequest,
  type ClearRecordOptions,
  type DispatchLockFence,
  type DurabilityTier,
  type EffectAbortSignal,
  type EffectOutcome,
  type JournalDataDeleteOptions,
  type JournalDataEntry,
  type JournalDataPutOptions,
  type JournalDataPutResult,
  type JournalDataStore,
  type JournalDispatchOwnership,
  type JournalReader,
  type JournalRecord,
  type JournalRecordStatus,
  type JournalRecordVersion,
  type JournalStepRecord,
  type JournalStepStatus,
  type JournalStore,
  type SettleRequest,
} from './types.ts'

export { createMemoryCasKv }

export type {
  CasJournalStore,
  CasKv,
  CasKvEntry,
  CasKvMutationOptions,
  CasKvValue,
  CasResult,
  ClaimRequest,
  ClearRecordOptions,
  DurabilityTier,
  EffectOutcome,
  JournalDataDeleteOptions,
  JournalDataEntry,
  JournalDataPutOptions,
  JournalDataPutResult,
  JournalDataStore,
  JournalDispatchOwnership,
  JournalReader,
  JournalRecord,
  JournalRecordStatus,
  JournalRecordVersion,
  JournalStepRecord,
  JournalStepStatus,
  JournalStore,
  MemoryCasKv,
  SettleRequest,
}

/**
 * Options for `createMemoryJournalStore`.
 *
 * @public
 */
export interface MemoryJournalStoreOptions {
  readonly durability?: DurabilityTier | undefined
}

/**
 * In-memory `JournalStore` for unit tests and conformance checks, with raw-entry inspection
 * and corruption seeding helpers.
 *
 * @public
 */
export interface MemoryJournalStore extends CasJournalStore {
  /** Seeds an arbitrary raw string (including corrupt JSON) under `scopeKey`. */
  seedRawRecord(scopeKey: string, rawJson: string): void
  /** Returns the raw serialized JSON stored under `scopeKey`, if any. */
  snapshotRaw(scopeKey: string): string | undefined
  /** Seeds an arbitrary raw string (including corrupt JSON) in the `store.data` namespace under `key`. */
  seedRawData(key: string, rawJson: string): void
  /** Returns the raw serialized JSON stored in the `store.data` namespace under `key`, if any. */
  snapshotRawData(key: string): string | undefined
}

/**
 * Creates a strict in-memory `JournalStore` implementing atomic claim, revision-checked
 * settlement, and corruption quarantine.
 *
 * @public
 */
export function createMemoryJournalStore(options?: MemoryJournalStoreOptions): MemoryJournalStore {
  const casKv = createMemoryCasKv()
  const ownership = createInProcessDispatchOwnership()
  const durability: DurabilityTier = options?.durability ?? 'strict'
  const store = createJournalStore(casKv, ownership, durability)

  return {
    ...store,
    seedRawRecord(scopeKey: string, rawJson: string): void {
      casKv.seedRaw(scopeKey, rawJson)
    },
    snapshotRaw(scopeKey: string): string | undefined {
      return casKv.snapshotRaw(scopeKey)?.value
    },
    seedRawData(key: string, rawJson: string): void {
      casKv.seedRaw(`${JOURNAL_DATA_PREFIX}${key}`, rawJson)
    },
    snapshotRawData(key: string): string | undefined {
      return casKv.snapshotRaw(`${JOURNAL_DATA_PREFIX}${key}`)?.value
    },
  }
}

/**
 * Fault trigger predicate returning `true` to inject a `CheckpointWriteError`, an explicit
 * `Error` to throw, or `false` to let the call pass through to the wrapped store.
 *
 * @public
 */
export type FaultTrigger = boolean | (() => boolean | Error)

/**
 * Fault-injection configuration for `createFaultyJournalStore`.
 *
 * @public
 */
export interface JournalStoreFaults {
  /** Fails `claim` before writing to storage (simulates unavailable/quota-full storage). */
  failClaim?: FaultTrigger | undefined
  /** Fails `read` before touching storage. */
  failRead?: FaultTrigger | undefined
  /** Fails `settle` before committing (simulates crash-after-ack-before-settlement). */
  killBeforeSettle?: FaultTrigger | undefined
  /** Fails `clear` before removing from storage. */
  failClear?: FaultTrigger | undefined
  /** Returns raw corrupt JSON for a scope key so `read`/`claim` exercise quarantine. */
  corruptRecord?: ((scopeKey: string) => string | undefined) | undefined
  /** Overrides advertised `durability` tier (for testing `best-effort` policy refusal). */
  durabilityOverride?: DurabilityTier | undefined
}

function maybeThrowFault(
  trigger: FaultTrigger | undefined,
  defaultMessage: string,
  scopeKey: string,
): void {
  if (trigger === undefined || trigger === false) {
    return
  }
  const outcome = typeof trigger === 'function' ? trigger() : trigger
  if (outcome === false) {
    return
  }
  if (outcome instanceof Error) {
    throw outcome
  }
  throw new CheckpointWriteError(defaultMessage, { scopeKey })
}

/**
 * Wraps any `JournalStore` with controllable fault injection for testing kill-mid-commit,
 * quota/storage unavailability, record corruption, and `best-effort` durability enforcement.
 *
 * @public
 */
export function createFaultyJournalStore(
  inner: JournalStore,
  faults: JournalStoreFaults,
): JournalStore {
  return {
    get durability(): DurabilityTier {
      return faults.durabilityOverride ?? inner.durability
    },
    get ownership(): JournalDispatchOwnership {
      return inner.ownership
    },
    get data(): JournalDataStore | undefined {
      return inner.data
    },
    async read<Payload = unknown, Output = unknown>(
      scopeKey: string,
    ): Promise<JournalRecord<Payload, Output> | null> {
      maybeThrowFault(faults.failRead, 'Injected storage failure during read.', scopeKey)
      const corrupt = faults.corruptRecord?.(scopeKey)
      if (corrupt !== undefined) {
        return decodeJournalRecord<Payload, Output>(scopeKey, corrupt)
      }
      return await inner.read<Payload, Output>(scopeKey)
    },
    async list<Payload = unknown, Output = unknown>(
      prefix = '',
    ): Promise<readonly JournalRecord<Payload, Output>[]> {
      maybeThrowFault(faults.failRead, 'Injected storage failure during list.', prefix || '*')
      const records = await inner.list<Payload, Output>(prefix)
      return records.map((rec) => {
        const corrupt = faults.corruptRecord?.(rec.scopeKey)
        return corrupt !== undefined
          ? decodeJournalRecord<Payload, Output>(rec.scopeKey, corrupt)
          : rec
      })
    },
    async claim<Payload = unknown, Output = unknown>(
      request: ClaimRequest<Payload>,
    ): Promise<JournalRecord<Payload, Output>> {
      maybeThrowFault(faults.failClaim, 'Injected storage failure during claim.', request.scopeKey)
      const corrupt = faults.corruptRecord?.(request.scopeKey)
      if (corrupt !== undefined) {
        const injected = decodeJournalRecord(request.scopeKey, corrupt)
        throw new AttemptConflictError(
          `Claim blocked by injected record on scope "${request.scopeKey}".`,
          {
            scopeKey: request.scopeKey,
            existingStatus: injected.status,
            existingAttemptId: injected.attemptId,
            expectedRevision: request.expectedRevision,
            actualRevision: injected.revision,
          },
        )
      }
      return await inner.claim<Payload, Output>(request)
    },
    async settle<Payload = unknown, Output = unknown>(
      request: SettleRequest<Output>,
    ): Promise<JournalRecord<Payload, Output>> {
      maybeThrowFault(
        faults.killBeforeSettle,
        'Injected crash-after-ack failure during settlement.',
        request.scopeKey,
      )
      return await inner.settle<Payload, Output>(request)
    },
    async clear(
      scopeKey: string,
      expectedRevision: string,
      clearOptions?: ClearRecordOptions,
    ): Promise<void> {
      maybeThrowFault(faults.failClear, 'Injected storage failure during clear.', scopeKey)
      return await inner.clear(scopeKey, expectedRevision, clearOptions)
    },
  }
}

/**
 * Storage operation kind captured by `createTracingJournalStore`.
 *
 * @public
 */
export type JournalTraceOperation =
  | 'read'
  | 'claim'
  | 'settle'
  | 'clear'
  | 'ownership-acquire'
  | 'ownership-release'

/**
 * Outcome classification for one traced `JournalStore` operation.
 *
 * @public
 */
export type JournalTraceOutcome = 'ok' | 'conflict' | 'write-error' | 'error'

/**
 * One ordered `JournalStore` operation recorded by `createTracingJournalStore`.
 *
 * @public
 */
export interface JournalTraceEntry {
  readonly seq: number
  readonly op: JournalTraceOperation
  readonly actor?: string | undefined
  readonly scopeKey: string
  readonly attemptId?: string | undefined
  readonly expectedRevision?: string | undefined
  readonly nextRevision?: string | undefined
  readonly requestedStatus?: EffectOutcome | undefined
  readonly outcome: JournalTraceOutcome
  readonly recordStatus?: JournalRecordStatus | 'none' | undefined
  readonly recordAttemptId?: string | undefined
  readonly recordRevision?: string | undefined
  readonly errorName?: string | undefined
  readonly errorMessage?: string | undefined
}

/**
 * Options for `createTracingJournalStore`.
 *
 * @public
 */
export interface TracingJournalStoreOptions {
  /** Optional actor label (e.g. `'A'`, `'B'`, or a frame `ownerId`) attached to each trace entry. */
  readonly actor?: string | undefined
  /** Optional sink invoked synchronously whenever a store operation settles or rejects. */
  readonly onEvent?: ((entry: JournalTraceEntry) => void) | undefined
}

/**
 * `JournalStore` wrapper that records every `read`, `claim`, `settle`, and `clear` call
 * (including conflicts and injected storage failures) while preserving root store identity
 * for active-dispatch tracking in `runDurableEffect` and `reconcileAttempt`.
 *
 * @public
 */
export interface TracingJournalStore extends JournalStore {
  readonly events: readonly JournalTraceEntry[]
  clearEvents(): void
}

function classifyTraceError(caught: unknown): {
  readonly outcome: Exclude<JournalTraceOutcome, 'ok'>
  readonly errorName: string
  readonly errorMessage: string
} {
  let outcome: Exclude<JournalTraceOutcome, 'ok'> = 'error'
  if (isAttemptConflictError(caught)) {
    outcome = 'conflict'
  } else if (isCheckpointWriteError(caught)) {
    outcome = 'write-error'
  }
  const errorName = caught instanceof Error ? caught.name : typeof caught
  const errorMessage = caught instanceof Error ? caught.message : String(caught)
  return { outcome, errorName, errorMessage }
}

function parseDispatchOwnershipKey(key: string): {
  readonly scopeKey: string
  readonly attemptId: string
} {
  const sep = key.indexOf(':')
  if (sep < 0) {
    return { scopeKey: key, attemptId: '' }
  }
  try {
    return {
      scopeKey: decodeURIComponent(key.slice(0, sep)),
      attemptId: decodeURIComponent(key.slice(sep + 1)),
    }
  } catch {
    return { scopeKey: key.slice(0, sep), attemptId: key.slice(sep + 1) }
  }
}

/**
 * Wraps any `JournalStore` to trace every durable operation for protocol conformance replay
 * and multi-worker fault auditing.
 *
 * @public
 */
export function createTracingJournalStore(
  inner: JournalStore,
  options?: TracingJournalStoreOptions,
): TracingJournalStore {
  const entries: JournalTraceEntry[] = []
  let seq = 0
  const actor = options?.actor
  const record = (entry: Omit<JournalTraceEntry, 'seq' | 'actor'>): void => {
    seq += 1
    const full: JournalTraceEntry = {
      seq,
      ...(actor !== undefined ? { actor } : {}),
      ...entry,
    }
    entries.push(full)
    options?.onEvent?.(full)
  }

  const tracedOwnership: JournalDispatchOwnership = {
    async hold<T>(
      key: string,
      work: (signal?: EffectAbortSignal, fence?: DispatchLockFence) => Promise<T>,
    ): Promise<T> {
      const { scopeKey, attemptId } = parseDispatchOwnershipKey(key)
      return await inner.ownership.hold(key, async (signal, fence) => {
        record({
          op: 'ownership-acquire',
          scopeKey,
          attemptId,
          outcome: 'ok',
        })
        try {
          return await work(signal, fence)
        } finally {
          record({
            op: 'ownership-release',
            scopeKey,
            attemptId,
            outcome: 'ok',
          })
        }
      })
    },
    isHeld(key: string): boolean | Promise<boolean> {
      return inner.ownership.isHeld(key)
    },
  }

  const wrapper: TracingJournalStore = {
    get durability(): DurabilityTier {
      return inner.durability
    },
    get ownership(): JournalDispatchOwnership {
      return tracedOwnership
    },
    get data(): JournalDataStore | undefined {
      return inner.data
    },
    get events(): readonly JournalTraceEntry[] {
      return entries
    },
    clearEvents(): void {
      entries.length = 0
    },
    async read<Payload = unknown, Output = unknown>(
      scopeKey: string,
    ): Promise<JournalRecord<Payload, Output> | null> {
      try {
        const found = await inner.read<Payload, Output>(scopeKey)
        record({
          op: 'read',
          scopeKey,
          outcome: 'ok',
          recordStatus: found === null ? 'none' : found.status,
          ...(found !== null
            ? { recordAttemptId: found.attemptId, recordRevision: found.revision }
            : {}),
        })
        return found
      } catch (caught: unknown) {
        record({ op: 'read', scopeKey, ...classifyTraceError(caught) })
        throw caught
      }
    },
    async list<Payload = unknown, Output = unknown>(
      prefix = '',
    ): Promise<readonly JournalRecord<Payload, Output>[]> {
      return await inner.list<Payload, Output>(prefix)
    },
    async claim<Payload = unknown, Output = unknown>(
      request: ClaimRequest<Payload>,
    ): Promise<JournalRecord<Payload, Output>> {
      try {
        const claimed = await inner.claim<Payload, Output>(request)
        record({
          op: 'claim',
          scopeKey: request.scopeKey,
          attemptId: request.attemptId,
          expectedRevision: request.expectedRevision,
          nextRevision: request.nextRevision,
          outcome: 'ok',
          recordStatus: claimed.status,
          recordAttemptId: claimed.attemptId,
          recordRevision: claimed.revision,
        })
        return claimed
      } catch (caught: unknown) {
        record({
          op: 'claim',
          scopeKey: request.scopeKey,
          attemptId: request.attemptId,
          expectedRevision: request.expectedRevision,
          nextRevision: request.nextRevision,
          ...classifyTraceError(caught),
        })
        throw caught
      }
    },
    async settle<Payload = unknown, Output = unknown>(
      request: SettleRequest<Output>,
    ): Promise<JournalRecord<Payload, Output>> {
      try {
        const settled = await inner.settle<Payload, Output>(request)
        record({
          op: 'settle',
          scopeKey: request.scopeKey,
          attemptId: request.attemptId,
          expectedRevision: request.expectedRevision,
          nextRevision: request.nextRevision,
          requestedStatus: request.status,
          outcome: 'ok',
          recordStatus: settled.status,
          recordAttemptId: settled.attemptId,
          recordRevision: settled.revision,
        })
        return settled
      } catch (caught: unknown) {
        record({
          op: 'settle',
          scopeKey: request.scopeKey,
          attemptId: request.attemptId,
          expectedRevision: request.expectedRevision,
          nextRevision: request.nextRevision,
          requestedStatus: request.status,
          ...classifyTraceError(caught),
        })
        throw caught
      }
    },
    async clear(
      scopeKey: string,
      expectedRevision: string,
      clearOptions?: ClearRecordOptions,
    ): Promise<void> {
      try {
        await inner.clear(scopeKey, expectedRevision, clearOptions)
        record({
          op: 'clear',
          scopeKey,
          expectedRevision,
          outcome: 'ok',
          recordStatus: 'none',
        })
      } catch (caught: unknown) {
        record({
          op: 'clear',
          scopeKey,
          expectedRevision,
          ...classifyTraceError(caught),
        })
        throw caught
      }
    },
  }
  return wrapper
}

/**
 * Conformance test store factory returning a fresh store (and optional cleanup hook).
 *
 * @public
 */
export interface ConformanceStoreFixture {
  readonly store: JournalStore
  readonly cleanup?: (() => Promise<void> | void) | undefined
  /** Optional hook to write raw corrupt JSON directly into the underlying store. */
  readonly seedCorruptRaw?:
    | ((scopeKey: string, rawJson: string) => Promise<void> | void)
    | undefined
}

/**
 * Factory creating an isolated `JournalStore` fixture for each conformance test case.
 *
 * @public
 */
export type ConformanceStoreFactory = () =>
  | Promise<JournalStore | ConformanceStoreFixture>
  | JournalStore
  | ConformanceStoreFixture

/**
 * Single named conformance test case.
 *
 * @public
 */
export interface ConformanceTestCase {
  readonly name: string
  readonly run: () => Promise<void>
}

/**
 * Structural test-runner adapter (compatible with Vitest, `vite-plus/test`, Jest, etc.).
 *
 * @public
 */
export interface ConformanceTestRunner {
  describe(name: string, fn: () => void): void
  it(name: string, fn: () => Promise<void>): void
}

/**
 * Summary returned when `runJournalStoreConformance` executes directly without a runner.
 *
 * @public
 */
export interface ConformanceRunSummary {
  readonly suiteName: string
  readonly passed: number
  readonly caseNames: readonly string[]
}

function assertCondition(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`Conformance assertion failed: ${message}`)
  }
}

async function withFixture(
  createStore: ConformanceStoreFactory,
  fn: (fixture: ConformanceStoreFixture) => Promise<void>,
): Promise<void> {
  const created = await createStore()
  const fixture: ConformanceStoreFixture = 'store' in created ? created : { store: created }
  try {
    await fn(fixture)
  } finally {
    await fixture.cleanup?.()
  }
}

async function testAtomicClaimAndSettlement(fixture: ConformanceStoreFixture): Promise<void> {
  const { store } = fixture
  const allowBestEffort = store.durability !== 'strict'
  let sawPendingCheckpoint = false

  const result = await runDurableEffect({
    store,
    scopeKey: 'conformance:atomic-claim',
    payload: { orderId: 'ORD-100' },
    allowBestEffortMutations: allowBestEffort,
    dispatch: async (attempt) => {
      const persisted = await store.read('conformance:atomic-claim')
      sawPendingCheckpoint =
        persisted !== null &&
        persisted.status === 'pending' &&
        persisted.attemptId === attempt.attemptId &&
        persisted.revision === attempt.revision
      return { outcome: 'confirmed', output: { receipt: 'R-1' } }
    },
  })

  assertCondition(sawPendingCheckpoint, 'pending checkpoint must be durable BEFORE dispatch runs')
  assertCondition(result.outcome === 'confirmed', 'effect must settle to confirmed')
  const after = await store.read<{ orderId: string }, { receipt: string }>(
    'conformance:atomic-claim',
  )
  assertCondition(after !== null && after.status === 'confirmed', 'confirmed record must persist')
  assertCondition(after?.output?.receipt === 'R-1', 'confirmed output must persist')
}

async function testConcurrentClaimRace(fixture: ConformanceStoreFixture): Promise<void> {
  const { store } = fixture
  const allowBestEffort = store.durability !== 'strict'
  let dispatches = 0

  const racers = Array.from({ length: 8 }, (_, index) =>
    runDurableEffect({
      store,
      scopeKey: 'conformance:race',
      payload: { racer: index },
      allowBestEffortMutations: allowBestEffort,
      dispatch: async () => {
        dispatches += 1
        await Promise.resolve()
        return { outcome: 'confirmed', output: { winner: index } }
      },
    }).then(
      (res) => ({ kind: 'ok' as const, res }),
      (error: unknown) => ({ kind: 'err' as const, error }),
    ),
  )

  const outcomes = await Promise.all(racers)
  const winners = outcomes.filter((o) => o.kind === 'ok')
  const conflicts = outcomes.filter((o) => o.kind === 'err' && isAttemptConflictError(o.error))

  assertCondition(winners.length === 1, `expected exactly 1 winner, got ${winners.length}`)
  assertCondition(
    conflicts.length === 7,
    `expected 7 AttemptConflictError losers, got ${conflicts.length}`,
  )
  assertCondition(dispatches === 1, `expected dispatch to run exactly once, ran ${dispatches}`)
}

async function testStaleRevisionSettlementRejected(
  fixture: ConformanceStoreFixture,
): Promise<void> {
  const { store } = fixture
  const claimed = await store.claim({
    scopeKey: 'conformance:stale-rev',
    attemptId: 'att-1',
    nextRevision: 'rev-1',
    payload: { v: 1 },
    stepIndex: 0,
    steps: [],
    nowMs: 1000,
  })

  assertCondition(
    (await store.read(claimed.scopeKey))?.handoffDeadlineMs === 31000,
    'claim must persist the default handoff deadline',
  )

  let staleError: unknown
  try {
    await store.settle({
      scopeKey: 'conformance:stale-rev',
      attemptId: 'att-1',
      expectedRevision: 'rev-wrong',
      nextRevision: 'rev-2',
      status: 'confirmed',
      nowMs: 1001,
    })
  } catch (caught: unknown) {
    staleError = caught
  }
  assertCondition(
    isAttemptConflictError(staleError),
    'stale revision settle must throw AttemptConflictError',
  )

  let wrongAttemptError: unknown
  try {
    await store.settle({
      scopeKey: 'conformance:stale-rev',
      attemptId: 'att-other',
      expectedRevision: claimed.revision,
      nextRevision: 'rev-2',
      status: 'confirmed',
      nowMs: 1002,
    })
  } catch (caught: unknown) {
    wrongAttemptError = caught
  }
  assertCondition(
    isAttemptConflictError(wrongAttemptError),
    'mismatched attemptId settle must throw AttemptConflictError',
  )

  const current = await store.read('conformance:stale-rev')
  assertCondition(
    current !== null && current.status === 'pending' && current.revision === 'rev-1',
    'rejected stale settles must leave pending record untouched',
  )
}

async function testKillMidCommitBlocksReplay(fixture: ConformanceStoreFixture): Promise<void> {
  const faulty = createFaultyJournalStore(fixture.store, { killBeforeSettle: true })
  const allowBestEffort = faulty.durability !== 'strict'
  let dispatchCount = 0

  const first = await runDurableEffect({
    store: faulty,
    scopeKey: 'conformance:kill-mid-commit',
    payload: { qty: 10 },
    allowBestEffortMutations: allowBestEffort,
    dispatch: async () => {
      dispatchCount += 1
      return { outcome: 'confirmed', output: { docNumber: 'DOC-9' } }
    },
  })

  assertCondition(first.outcome === 'uncertain', 'crash-after-ack must return uncertain')
  assertCondition(dispatchCount === 1, 'first dispatch must have run once')

  const persisted = await fixture.store.read('conformance:kill-mid-commit')
  assertCondition(
    persisted !== null && persisted.status === 'pending',
    'pending checkpoint must remain intact after settlement failure',
  )

  let replayError: unknown
  try {
    await runDurableEffect({
      store: fixture.store,
      scopeKey: 'conformance:kill-mid-commit',
      payload: { qty: 10 },
      allowBestEffortMutations: allowBestEffort,
      dispatch: async () => {
        dispatchCount += 1
        return { outcome: 'confirmed', output: { docNumber: 'DOC-10' } }
      },
    })
  } catch (caught: unknown) {
    replayError = caught
  }

  assertCondition(
    isAttemptConflictError(replayError),
    'second dispatch while unresolved must throw AttemptConflictError',
  )
  assertCondition(dispatchCount === 1, 'second dispatch MUST NEVER run before reconciliation')
}

async function testStorageUnavailableFailClosed(fixture: ConformanceStoreFixture): Promise<void> {
  const faulty = createFaultyJournalStore(fixture.store, { failClaim: true })
  const allowBestEffort = faulty.durability !== 'strict'
  let dispatched = false
  let caughtError: unknown

  try {
    await runDurableEffect({
      store: faulty,
      scopeKey: 'conformance:storage-fail',
      payload: { sku: 'A-1' },
      allowBestEffortMutations: allowBestEffort,
      dispatch: async () => {
        dispatched = true
        return { outcome: 'confirmed', output: true }
      },
    })
  } catch (caught: unknown) {
    caughtError = caught
  }

  assertCondition(
    isCheckpointWriteError(caughtError),
    'unavailable storage on claim must throw CheckpointWriteError',
  )
  assertCondition(!dispatched, 'dispatch MUST NEVER execute when checkpoint write fails')
}

async function testCorruptAndUnknownVersionRecordQuarantine(
  fixture: ConformanceStoreFixture,
): Promise<void> {
  const scopeKey = 'conformance:corrupt-record'
  const corruptJson = JSON.stringify({
    schemaVersion: 99,
    scopeKey,
    attemptId: 'old',
    revision: 'r',
  })
  let targetStore: JournalStore = fixture.store
  if (fixture.seedCorruptRaw !== undefined) {
    await fixture.seedCorruptRaw(scopeKey, '{not valid json')
  } else {
    targetStore = createFaultyJournalStore(fixture.store, {
      corruptRecord: (key) => (key === scopeKey ? corruptJson : undefined),
    })
  }

  const readBack = await targetStore.read(scopeKey)
  assertCondition(
    readBack !== null && readBack.status === 'quarantined',
    'undecodable or unknown-version record must be returned as quarantined, never null',
  )

  let dispatchRan = false
  let conflictError: unknown
  try {
    await runDurableEffect({
      store: targetStore,
      scopeKey,
      payload: { retry: true },
      allowBestEffortMutations: targetStore.durability !== 'strict',
      dispatch: async () => {
        dispatchRan = true
        return { outcome: 'confirmed', output: true }
      },
    })
  } catch (caught: unknown) {
    conflictError = caught
  }

  assertCondition(
    isAttemptConflictError(conflictError),
    'quarantined record must block new claims with AttemptConflictError',
  )
  assertCondition(!dispatchRan, 'dispatch must never run over a quarantined record')
}

async function testBestEffortMutationRefusal(fixture: ConformanceStoreFixture): Promise<void> {
  const bestEffortStore = createFaultyJournalStore(fixture.store, {
    durabilityOverride: 'best-effort',
  })
  let dispatched = false
  let policyError: unknown

  try {
    await runDurableEffect({
      store: bestEffortStore,
      scopeKey: 'conformance:best-effort',
      payload: { item: 'X' },
      dispatch: async () => {
        dispatched = true
        return { outcome: 'confirmed', output: true }
      },
    })
  } catch (caught: unknown) {
    policyError = caught
  }

  assertCondition(
    isDurabilityPolicyError(policyError),
    'best-effort store must throw DurabilityPolicyError by default',
  )
  assertCondition(!dispatched, 'dispatch must not execute when durability policy refuses')

  const optedIn = await runDurableEffect({
    store: bestEffortStore,
    scopeKey: 'conformance:best-effort',
    payload: { item: 'X' },
    allowBestEffortMutations: true,
    dispatch: async () => {
      dispatched = true
      return { outcome: 'confirmed', output: 'ok' }
    },
  })
  assertCondition(
    optedIn.outcome === 'confirmed' && dispatched,
    'explicit allowBestEffortMutations: true must allow mutation to proceed',
  )
}

async function testReconciliationAndRevisionCheckedClear(
  fixture: ConformanceStoreFixture,
): Promise<void> {
  const { store } = fixture
  const allowBestEffort = store.durability !== 'strict'

  const uncertain = await runDurableEffect({
    store,
    scopeKey: 'conformance:reconcile',
    payload: { batch: 1 },
    allowBestEffortMutations: allowBestEffort,
    dispatch: async () => ({ outcome: 'uncertain', message: 'timeout' }),
  })
  assertCondition(uncertain.outcome === 'uncertain', 'initial effect must be uncertain')

  let nonTerminalClearErr: unknown
  try {
    await store.clear('conformance:reconcile', uncertain.record.revision)
  } catch (caught: unknown) {
    nonTerminalClearErr = caught
  }
  assertCondition(
    isAttemptConflictError(nonTerminalClearErr),
    'clear on non-terminal uncertain record must throw AttemptConflictError',
  )

  const unknownCheck = await reconcileAttempt({
    store,
    scopeKey: 'conformance:reconcile',
    attemptId: uncertain.record.attemptId,
    expectedRevision: uncertain.record.revision,
    allowBestEffortMutations: allowBestEffort,
    reconciler: async () => ({ verdict: 'unknown', message: 'grid unavailable' }),
  })
  assertCondition(
    unknownCheck.verdict === 'unknown' && !unknownCheck.released && unknownCheck.record !== null,
    'unknown verdict must keep attempt locked',
  )

  const absentCheck = await reconcileAttempt({
    store,
    scopeKey: 'conformance:reconcile',
    attemptId: uncertain.record.attemptId,
    expectedRevision: unknownCheck.record?.revision ?? '',
    allowBestEffortMutations: allowBestEffort,
    reconciler: async () => ({ verdict: 'absent', message: 'verified not posted' }),
  })
  assertCondition(
    absentCheck.verdict === 'absent' && absentCheck.released && absentCheck.record !== null,
    'absent verdict must unlock scope for a new explicit attempt',
  )

  let wrongClearErr: unknown
  try {
    await store.clear('conformance:reconcile', 'wrong-revision')
  } catch (caught: unknown) {
    wrongClearErr = caught
  }
  assertCondition(
    isAttemptConflictError(wrongClearErr),
    'clear with wrong expectedRevision must throw AttemptConflictError',
  )

  await store.clear('conformance:reconcile', absentCheck.record?.revision ?? '')
  const afterClear = await store.read('conformance:reconcile')
  assertCondition(afterClear === null, 'clear with matching revision must remove record')
}

async function testPrefixListAndQuarantineInclusion(
  fixture: ConformanceStoreFixture,
): Promise<void> {
  const { store } = fixture
  const allowBestEffort = store.durability === 'best-effort'
  const first = await runDurableEffect({
    store,
    scopeKey: 'conformance:list:b',
    payload: { order: 2 },
    allowBestEffortMutations: allowBestEffort,
    terminal: 'retain',
    dispatch: async () => ({ outcome: 'confirmed', output: 'ok-b' }),
  })
  await runDurableEffect({
    store,
    scopeKey: 'conformance:list:a',
    payload: { order: 1 },
    allowBestEffortMutations: allowBestEffort,
    dispatch: async () => ({ outcome: 'uncertain', message: 'timeout-a' }),
  })
  await runDurableEffect({
    store,
    scopeKey: 'conformance:other:z',
    payload: { order: 3 },
    allowBestEffortMutations: allowBestEffort,
    terminal: 'retain',
    dispatch: async () => ({ outcome: 'confirmed', output: 'ok-z' }),
  })
  if (fixture.seedCorruptRaw !== undefined) {
    await fixture.seedCorruptRaw('conformance:list:corrupt', '{not-json')
  }

  const listed = await store.list('conformance:list:')
  const expectedKeys =
    fixture.seedCorruptRaw !== undefined
      ? ['conformance:list:a', 'conformance:list:b', 'conformance:list:corrupt']
      : ['conformance:list:a', 'conformance:list:b']
  assertCondition(
    listed.length === expectedKeys.length &&
      listed.every((rec, idx) => rec.scopeKey === expectedKeys[idx]),
    `list(prefix) must return sorted matching keys ${expectedKeys.join(', ')} (got ${listed.map((r) => r.scopeKey).join(', ')})`,
  )
  assertCondition(
    listed[0]?.status === 'uncertain' && listed[1]?.status === 'confirmed',
    'list(prefix) must preserve record statuses',
  )
  if (fixture.seedCorruptRaw !== undefined) {
    assertCondition(
      listed[2]?.status === 'quarantined',
      'list(prefix) must surface corrupt records as quarantined rather than dropping them',
    )
  }

  await store.clear('conformance:list:b', first.record.revision)
  const afterClear = await store.list('conformance:list:')
  assertCondition(
    afterClear.every((rec) => rec.scopeKey !== 'conformance:list:b'),
    'list(prefix) must omit cleared records',
  )
}

async function testTerminalTransitionAndRetainedReceiptGuard(
  fixture: ConformanceStoreFixture,
): Promise<void> {
  const { store } = fixture
  const allowBestEffort = store.durability !== 'strict'

  const confirmed = await runDurableEffect({
    store,
    scopeKey: 'conformance:terminal-guard',
    payload: { doc: 'SO-900' },
    allowBestEffortMutations: allowBestEffort,
    terminal: 'retain',
    dispatch: async () => ({ outcome: 'confirmed', output: { doc: 'SO-900' } }),
  })
  assertCondition(confirmed.outcome === 'confirmed', 'initial effect must settle confirmed')

  // Terminal re-settlement (`confirmed -> rejected`) must throw AttemptConflictError.
  let resettleErr: unknown
  try {
    await store.settle({
      scopeKey: 'conformance:terminal-guard',
      attemptId: confirmed.record.attemptId,
      expectedRevision: confirmed.record.revision,
      nextRevision: 'rev-illegal',
      status: 'rejected',
      nowMs: Date.now(),
    })
  } catch (caught: unknown) {
    resettleErr = caught
  }
  assertCondition(
    isAttemptConflictError(resettleErr),
    're-settling a terminal confirmed record must throw AttemptConflictError',
  )

  // Silent overwrite of an unconsumed retained receipt without matching expectedRevision must fail.
  let overwriteDispatched = false
  let overwriteErr: unknown
  try {
    await runDurableEffect({
      store,
      scopeKey: 'conformance:terminal-guard',
      payload: { doc: 'SO-901' },
      allowBestEffortMutations: allowBestEffort,
      dispatch: async () => {
        overwriteDispatched = true
        return { outcome: 'confirmed', output: true }
      },
    })
  } catch (caught: unknown) {
    overwriteErr = caught
  }
  assertCondition(
    isAttemptConflictError(overwriteErr),
    'claiming over an unconsumed retained receipt without expectedRevision must throw AttemptConflictError',
  )
  assertCondition(
    !overwriteDispatched,
    'dispatch must not run when retained receipt guard blocks overwrite',
  )
}

/**
 * Returns the full set of adapter conformance test cases bound to `createStore`.
 *
 * @public
 */
export function getJournalStoreConformanceCases(
  createStore: ConformanceStoreFactory,
): readonly ConformanceTestCase[] {
  return [
    {
      name: 'atomic claim commits pending checkpoint before dispatch and settles confirmed',
      run: () => withFixture(createStore, testAtomicClaimAndSettlement),
    },
    {
      name: 'concurrent claim race allows exactly one winner and rejects all others',
      run: () => withFixture(createStore, testConcurrentClaimRace),
    },
    {
      name: 'stale revision or mismatched attemptId settlement is rejected with AttemptConflictError',
      run: () => withFixture(createStore, testStaleRevisionSettlementRejected),
    },
    {
      name: 'kill-mid-commit leaves pending checkpoint intact and blocks replay until reconciled',
      run: () => withFixture(createStore, testKillMidCommitBlocksReplay),
    },
    {
      name: 'unavailable storage fails closed on claim and never invokes dispatch',
      run: () => withFixture(createStore, testStorageUnavailableFailClosed),
    },
    {
      name: 'undecodable or unknown-version records are quarantined and block dispatch',
      run: () => withFixture(createStore, testCorruptAndUnknownVersionRecordQuarantine),
    },
    {
      name: 'best-effort storage refuses mutations by default unless allowBestEffortMutations is true',
      run: () => withFixture(createStore, testBestEffortMutationRefusal),
    },
    {
      name: 'reconciliation enforces unknown lock, absent unlock without replay, and revision-checked clear',
      run: () => withFixture(createStore, testReconciliationAndRevisionCheckedClear),
    },
    {
      name: 'list(prefix) returns sorted matching records including quarantined entries and omits cleared records',
      run: () => withFixture(createStore, testPrefixListAndQuarantineInclusion),
    },
    {
      name: 'forbids terminal re-settlement and silent overwrite of unconsumed retained receipts',
      run: () => withFixture(createStore, testTerminalTransitionAndRetainedReceiptGuard),
    },
  ]
}

/**
 * Runs or registers the full `JournalStore` conformance suite.
 *
 * When `runner` (`{ describe, it }`) is provided, each case is registered individually with that
 * test runner. When omitted, all cases execute sequentially and return a summary (throwing on
 * the first failure).
 *
 * @public
 */
export function runJournalStoreConformance(
  name: string,
  createStore: ConformanceStoreFactory,
  runner: ConformanceTestRunner,
): void
/**
 * Runs the full `JournalStore` conformance suite sequentially and returns a summary.
 *
 * @public
 */
export function runJournalStoreConformance(
  name: string,
  createStore: ConformanceStoreFactory,
): Promise<ConformanceRunSummary>
export function runJournalStoreConformance(
  name: string,
  createStore: ConformanceStoreFactory,
  runner?: ConformanceTestRunner,
): void | Promise<ConformanceRunSummary> {
  const cases = getJournalStoreConformanceCases(createStore)
  if (runner !== undefined) {
    runner.describe(`JournalStore conformance: ${name}`, () => {
      for (const testCase of cases) {
        runner.it(testCase.name, testCase.run)
      }
    })
    return
  }
  return (async () => {
    const caseNames: string[] = []
    for (const testCase of cases) {
      await testCase.run()
      caseNames.push(testCase.name)
    }
    return {
      suiteName: name,
      passed: caseNames.length,
      caseNames,
    }
  })()
}

/**
 * Conformance test fixture returning a fresh `CasKv` instance (and optional cleanup /
 * lost-response fault hooks).
 *
 * @public
 */
export interface CasKvConformanceFixture {
  readonly kv: CasKv
  readonly cleanup?: (() => Promise<void> | void) | undefined
  /**
   * Optional hook returning a `CasKv` view whose `cas(...)` simulates a lost/ambiguous response.
   * When omitted, the suite wraps `kv` via `adaptCasKeyValueStorageToCasKv` with a commit-then-throw
   * transport to validate ambiguous-commit handling.
   */
  readonly createLostResponseKv?: ((inner: CasKv) => CasKv) | undefined
}

/**
 * Factory creating an isolated `CasKv` fixture for each conformance test case.
 *
 * @public
 */
export type CasKvConformanceFactory = () =>
  | Promise<CasKv | CasKvConformanceFixture>
  | CasKv
  | CasKvConformanceFixture

async function withCasKvFixture(
  createKv: CasKvConformanceFactory,
  fn: (fixture: CasKvConformanceFixture) => Promise<void>,
): Promise<void> {
  const created = await createKv()
  const fixture: CasKvConformanceFixture = 'kv' in created ? created : { kv: created }
  try {
    await fn(fixture)
  } finally {
    await fixture.cleanup?.()
  }
}

async function testCasKvAbsentGetAndCreate(fixture: CasKvConformanceFixture): Promise<void> {
  const { kv } = fixture
  const key = 'conformance:cas:create'
  assertCondition((await kv.get(key)) === null, 'absent key must return null')

  const created = await kv.cas(key, null, '{"step":1}')
  assertCondition(
    created.status === 'committed' &&
      typeof created.revision === 'string' &&
      created.revision.length > 0,
    'cas(key, null, value) on absent key must commit with a non-empty opaque revision',
  )
  const stored = await kv.get(key)
  assertCondition(
    stored !== null &&
      stored.value === '{"step":1}' &&
      created.status === 'committed' &&
      stored.revision === created.revision,
    'get(key) after create must return the committed { value, revision }',
  )
}

async function testCasKvConflictAndStaleRevision(fixture: CasKvConformanceFixture): Promise<void> {
  const { kv } = fixture
  const key = 'conformance:cas:conflict'
  const created = await kv.cas(key, null, 'v1')
  assertCondition(
    created.status === 'committed' && created.revision !== null,
    'initial create must commit',
  )
  const rev1 = created.status === 'committed' && created.revision !== null ? created.revision : ''

  const duplicateCreate = await kv.cas(key, null, 'overwrite-null')
  assertCondition(
    duplicateCreate.status === 'conflict',
    'cas(key, null, value) on existing key must return conflict',
  )

  const wrongRev = await kv.cas(key, 'wrong-revision', 'overwrite-wrong')
  assertCondition(
    wrongRev.status === 'conflict',
    'cas(key, wrongRevision, value) must return conflict',
  )

  const stillV1 = await kv.get(key)
  assertCondition(
    stillV1 !== null && stillV1.value === 'v1' && stillV1.revision === rev1,
    'rejected CAS writes must leave stored value and revision unchanged',
  )

  const updated = await kv.cas(key, rev1, 'v2')
  assertCondition(
    updated.status === 'committed' && updated.revision !== null && updated.revision !== rev1,
    'cas(key, rev1, v2) must commit with a new revision',
  )
  const rev2 = updated.status === 'committed' && updated.revision !== null ? updated.revision : ''

  const stale = await kv.cas(key, rev1, 'v3-stale')
  assertCondition(stale.status === 'conflict', 'cas with stale prior revision must return conflict')

  const stillV2 = await kv.get(key)
  assertCondition(
    stillV2 !== null && stillV2.value === 'v2' && stillV2.revision === rev2,
    'rejected stale CAS write must leave v2 and rev2 intact',
  )
}

async function testCasKvConcurrentCreateRace(fixture: CasKvConformanceFixture): Promise<void> {
  const { kv } = fixture
  const key = 'conformance:cas:race'
  const outcomes = await Promise.all(
    Array.from({ length: 8 }, (_, index) => kv.cas(key, null, `racer-${index}`)),
  )
  const committed = outcomes.filter((result) => result.status === 'committed')
  const conflicts = outcomes.filter((result) => result.status === 'conflict')

  assertCondition(
    committed.length === 1,
    `expected exactly 1 committed winner, got ${committed.length}`,
  )
  assertCondition(
    conflicts.length === 7,
    `expected exactly 7 conflict losers, got ${conflicts.length}`,
  )

  const winnerIndex = outcomes.findIndex((result) => result.status === 'committed')
  const winner = committed[0]
  const stored = await kv.get(key)
  assertCondition(
    stored !== null &&
      winner?.status === 'committed' &&
      stored.value === `racer-${winnerIndex}` &&
      stored.revision === winner.revision,
    'stored entry must match the single winning racer',
  )
}

async function testCasKvPrefixListAndCheckedDelete(
  fixture: CasKvConformanceFixture,
): Promise<void> {
  const { kv } = fixture
  const seeds: readonly (readonly [string, string])[] = [
    ['conformance:list:b', 'val-b'],
    ['conformance:list:B', 'val-B'],
    ['conformance:list:a:10', 'val-a10'],
    ['conformance:list:a:2', 'val-a2'],
    ['conformance:list2:overlap', 'val-overlap'],
    ['conformance:other:z', 'val-z'],
  ]
  const revisions = new Map<string, string>()
  for (const [key, value] of seeds) {
    const res = await kv.cas(key, null, value)
    assertCondition(
      res.status === 'committed' && res.revision !== null,
      `seed create failed for ${key}`,
    )
    if (res.status === 'committed' && res.revision !== null) {
      revisions.set(key, res.revision)
    }
  }

  const expectedBefore = [
    'conformance:list:B',
    'conformance:list:a:10',
    'conformance:list:a:2',
    'conformance:list:b',
  ]
  const listedBefore = await kv.list('conformance:list:')
  assertCondition(
    listedBefore.length === expectedBefore.length &&
      listedBefore.every(
        (entry, index) =>
          entry.key === expectedBefore[index] && entry.revision === revisions.get(entry.key),
      ),
    `list(prefix) must return code-point sorted matching entries (got ${listedBefore.map((e) => e.key).join(', ')})`,
  )

  const revB = revisions.get('conformance:list:b') ?? ''
  const wrongDelete = await kv.cas('conformance:list:b', 'wrong-rev', null)
  assertCondition(
    wrongDelete.status === 'conflict',
    'delete with wrong revision must return conflict',
  )
  const nullDelete = await kv.cas('conformance:list:b', null, null)
  assertCondition(
    nullDelete.status === 'conflict',
    'delete with null expectedRevision on existing key must return conflict',
  )

  const deleted = await kv.cas('conformance:list:b', revB, null)
  assertCondition(
    deleted.status === 'committed' && deleted.revision === null,
    'delete with matching revision must commit with null revision',
  )
  assertCondition(
    (await kv.get('conformance:list:b')) === null,
    'get(key) after delete must return null',
  )

  const listedAfter = await kv.list('conformance:list:')
  assertCondition(
    listedAfter.map((entry) => entry.key).join(',') ===
      'conformance:list:B,conformance:list:a:10,conformance:list:a:2',
    'list(prefix) after delete must omit the deleted key and preserve sort order',
  )

  const doubleDelete = await kv.cas('conformance:list:b', revB, null)
  assertCondition(
    doubleDelete.status === 'conflict',
    'deleting an already-deleted key with its old revision must return conflict',
  )

  const recreated = await kv.cas('conformance:list:b', null, 'reborn')
  assertCondition(
    recreated.status === 'committed' && recreated.revision !== null,
    're-creating a deleted key with expectedRevision null must commit',
  )
}

async function testCasKvOpaquePayloads(fixture: CasKvConformanceFixture): Promise<void> {
  const { kv } = fixture
  const emptyRes = await kv.cas('conformance:opaque:empty', null, '')
  const corruptRes = await kv.cas('conformance:opaque:corrupt', null, '{not valid json')
  assertCondition(
    emptyRes.status === 'committed' &&
      emptyRes.revision !== null &&
      corruptRes.status === 'committed' &&
      corruptRes.revision !== null,
    'CasKv must commit empty strings and arbitrary non-JSON payloads without parsing',
  )
  const emptyEntry = await kv.get('conformance:opaque:empty')
  const corruptEntry = await kv.get('conformance:opaque:corrupt')
  assertCondition(
    emptyEntry !== null &&
      emptyEntry.value === '' &&
      corruptEntry !== null &&
      corruptEntry.value === '{not valid json',
    'CasKv must return opaque payloads verbatim',
  )
}

function createSimulatedLostResponseKv(kv: CasKv, lostError: Error): CasKv {
  return adaptCasKeyValueStorageToCasKv({
    async get(k) {
      const entry = await kv.get(k)
      return entry === null ? null : { key: k, value: entry.value, revision: entry.revision }
    },
    async list(prefix) {
      return await kv.list(prefix)
    },
    async cas(k, expectedRevision, value, options) {
      await kv.cas(k, expectedRevision, value, options)
      throw lostError
    },
  })
}

async function assertPostLossReconciliationState(
  kv: CasKv,
  key: string,
  initialRev: string,
): Promise<void> {
  const after = await kv.get(key)
  assertCondition(
    after !== null,
    'lost CAS response must leave storage readable for reconciliation',
  )
  if (after === null) {
    return
  }
  if (after.value !== 'after-lost-reply') {
    assertCondition(
      after.value === 'initial' && after.revision === initialRev,
      'uncommitted write behind a lost response must leave prior value and revision intact',
    )
    return
  }
  assertCondition(
    after.revision !== initialRev,
    'committed write behind a lost response must advance the stored revision',
  )
  const staleRetry = await kv.cas(key, initialRev, 'blind-retry')
  assertCondition(
    staleRetry.status === 'conflict',
    'blind retry with pre-loss revision after a landed write must return conflict',
  )
  const verified = await kv.get(key)
  assertCondition(
    verified !== null &&
      verified.value === 'after-lost-reply' &&
      verified.revision === after.revision,
    'rejected blind retry must leave the landed write untouched',
  )
}

async function testCasKvLostAmbiguousResponse(fixture: CasKvConformanceFixture): Promise<void> {
  const { kv } = fixture
  const key = 'conformance:cas:ambiguous'
  const created = await kv.cas(key, null, 'initial')
  if (created.status !== 'committed' || created.revision === null || created.revision === '') {
    throw new Error(
      'Conformance assertion failed: initial CAS create must commit with a non-empty opaque revision',
    )
  }
  const initialRev = created.revision
  const lostError = new Error('Simulated lost CAS response after write')
  const lostKv =
    fixture.createLostResponseKv !== undefined
      ? fixture.createLostResponseKv(kv)
      : createSimulatedLostResponseKv(kv, lostError)

  const outcome = await lostKv.cas(key, initialRev, 'after-lost-reply')
  assertCondition(
    outcome.status === 'ambiguous',
    `lost CAS response must surface status "ambiguous", never "${outcome.status}"`,
  )
  if (outcome.status === 'ambiguous') {
    assertCondition(
      outcome.message.trim().length > 0,
      'ambiguous CAS result must carry a non-empty diagnostic message',
    )
    if (fixture.createLostResponseKv === undefined) {
      assertCondition(
        outcome.cause === lostError,
        'ambiguous CAS result must preserve the underlying error cause',
      )
    }
  }
  await assertPostLossReconciliationState(kv, key, initialRev)
}

async function testCasKvLateArrivingRacer(fixture: CasKvConformanceFixture): Promise<void> {
  const { kv } = fixture
  const key = 'conformance:cas:late-racer'
  const seeded = await kv.cas(key, null, 'v0')
  assertCondition(
    seeded.status === 'committed' && seeded.revision !== null,
    'initial seed must commit before late-arriving race',
  )
  const rev0 = seeded.status === 'committed' && seeded.revision !== null ? seeded.revision : ''

  const staggered: Promise<CasResult>[] = [kv.cas(key, rev0, 'A')]
  for (let tick = 0; tick < 4; tick += 1) {
    await Promise.resolve()
    staggered.push(kv.cas(key, rev0, `B-${tick}`))
  }
  const outcomes = await Promise.all(staggered)
  const committed = outcomes.filter((result) => result.status === 'committed')
  const conflicts = outcomes.filter((result) => result.status === 'conflict')

  assertCondition(
    committed.length === 1,
    `expected exactly 1 committed winner among late-arriving racers, got ${committed.length}`,
  )
  assertCondition(
    conflicts.length === staggered.length - 1,
    `expected ${staggered.length - 1} conflict losers among late-arriving racers, got ${conflicts.length}`,
  )

  const winnerIndex = outcomes.findIndex((result) => result.status === 'committed')
  const winner = committed[0]
  const expectedValue = winnerIndex === 0 ? 'A' : `B-${winnerIndex - 1}`
  const stored = await kv.get(key)
  assertCondition(
    stored !== null &&
      winner?.status === 'committed' &&
      stored.value === expectedValue &&
      stored.revision === winner.revision,
    'stored entry must match the single winning late-arriving racer',
  )
}

async function testCasKvDeleteRecreateIdenticalBytesAba(
  fixture: CasKvConformanceFixture,
): Promise<void> {
  const { kv } = fixture
  const key = 'conformance:cas:aba-delete-recreate'
  const created = await kv.cas(key, null, 'same', { nowMs: 100 })
  assertCondition(
    created.status === 'committed' && created.revision !== null && created.revision !== '',
    'initial create for ABA test must commit with a non-empty revision',
  )
  const rev1 = created.status === 'committed' && created.revision !== null ? created.revision : ''

  const deleted = await kv.cas(key, rev1, null, { nowMs: 100 })
  assertCondition(
    deleted.status === 'committed' && deleted.revision === null,
    'revision-checked delete for ABA test must commit with null revision',
  )

  const recreated = await kv.cas(key, null, 'same', { nowMs: 100 })
  assertCondition(
    recreated.status === 'committed' && recreated.revision !== null && recreated.revision !== '',
    'recreating deleted key with identical bytes must commit with a non-empty revision',
  )
  const rev2 =
    recreated.status === 'committed' && recreated.revision !== null ? recreated.revision : ''

  assertCondition(
    rev2 !== rev1,
    `recreating a deleted key with identical bytes must issue a strictly new revision (got "${rev2}" === "${rev1}")`,
  )

  const staleWrite = await kv.cas(key, rev1, 'stale', { nowMs: 100 })
  assertCondition(
    staleWrite.status === 'conflict',
    'stale CAS write using pre-delete revision must return conflict after identical-bytes recreate',
  )

  const stored = await kv.get(key)
  assertCondition(
    stored !== null && stored.value === 'same' && stored.revision === rev2,
    'rejected stale ABA write must leave recreated value and rev2 intact',
  )
}

/**
 * Returns the full set of `CasKv` conformance test cases bound to `createKv`.
 *
 * @public
 */
export function getCasKvConformanceCases(
  createKv: CasKvConformanceFactory,
): readonly ConformanceTestCase[] {
  return [
    {
      name: 'absent key returns null and cas(key, null, value) commits { value, revision }',
      run: () => withCasKvFixture(createKv, testCasKvAbsentGetAndCreate),
    },
    {
      name: 'null or stale expectedRevision returns conflict without mutating stored entry',
      run: () => withCasKvFixture(createKv, testCasKvConflictAndStaleRevision),
    },
    {
      name: 'concurrent create race allows exactly one committed winner and rejects all others',
      run: () => withCasKvFixture(createKv, testCasKvConcurrentCreateRace),
    },
    {
      name: 'late-arriving racer after await never bypasses lock or double-commits against the same revision',
      run: () => withCasKvFixture(createKv, testCasKvLateArrivingRacer),
    },
    {
      name: 'list(prefix) returns code-point sorted matching entries and omits revision-checked deletes',
      run: () => withCasKvFixture(createKv, testCasKvPrefixListAndCheckedDelete),
    },
    {
      name: 'preserves arbitrary opaque string payloads including empty strings and malformed JSON',
      run: () => withCasKvFixture(createKv, testCasKvOpaquePayloads),
    },
    {
      name: 'delete then recreate with identical bytes issues a strictly new revision and rejects stale pre-delete CAS (ABA)',
      run: () => withCasKvFixture(createKv, testCasKvDeleteRecreateIdenticalBytesAba),
    },
    {
      name: 'lost or ambiguous CAS response surfaces status ambiguous and never silently reports conflict',
      run: () => withCasKvFixture(createKv, testCasKvLostAmbiguousResponse),
    },
  ]
}

/**
 * Runs or registers the full `CasKv` conformance suite.
 *
 * When `runner` (`{ describe, it }`) is provided, each case is registered individually with that
 * test runner. When omitted, all cases execute sequentially and return a summary (throwing on
 * the first failure).
 *
 * @public
 */
export function runCasKvConformance(
  name: string,
  createKv: CasKvConformanceFactory,
  runner: ConformanceTestRunner,
): void
/**
 * Runs the full `CasKv` conformance suite sequentially and returns a summary.
 *
 * @public
 */
export function runCasKvConformance(
  name: string,
  createKv: CasKvConformanceFactory,
): Promise<ConformanceRunSummary>
export function runCasKvConformance(
  name: string,
  createKv: CasKvConformanceFactory,
  runner?: ConformanceTestRunner,
): void | Promise<ConformanceRunSummary> {
  const cases = getCasKvConformanceCases(createKv)
  if (runner !== undefined) {
    runner.describe(`CasKv conformance: ${name}`, () => {
      for (const testCase of cases) {
        runner.it(testCase.name, testCase.run)
      }
    })
    return
  }
  return (async () => {
    const caseNames: string[] = []
    for (const testCase of cases) {
      await testCase.run()
      caseNames.push(testCase.name)
    }
    return {
      suiteName: name,
      passed: caseNames.length,
      caseNames,
    }
  })()
}
