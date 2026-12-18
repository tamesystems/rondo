import { KeyedMutex } from './async-mutex.ts'
import {
  AttemptConflictError,
  CheckpointWriteError,
  isAttemptConflictError,
  isCheckpointWriteError,
  isDurabilityPolicyError,
} from './errors.ts'
import {
  assertCanClearRecord,
  assertValidScopeKey,
  computeClaimRecord,
  computeSettledRecord,
  serializeCheckedRecord,
} from './internal-utils.ts'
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
  type JournalDispatchOwnership,
  type JournalRecord,
  type JournalRecordStatus,
  type JournalRecordVersion,
  type JournalStepRecord,
  type JournalStepStatus,
  type JournalStore,
  type SettleRequest,
} from './types.ts'

export type {
  ClaimRequest,
  ClearRecordOptions,
  DurabilityTier,
  EffectOutcome,
  JournalDispatchOwnership,
  JournalRecord,
  JournalRecordStatus,
  JournalRecordVersion,
  JournalStepRecord,
  JournalStepStatus,
  JournalStore,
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
export interface MemoryJournalStore extends JournalStore {
  /** Seeds an arbitrary raw string (including corrupt JSON) under `scopeKey`. */
  seedRawRecord(scopeKey: string, rawJson: string): void
  /** Returns the raw serialized JSON stored under `scopeKey`, if any. */
  snapshotRaw(scopeKey: string): string | undefined
}

/**
 * Creates a strict in-memory `JournalStore` implementing atomic claim, revision-checked
 * settlement, and corruption quarantine.
 *
 * @public
 */
export function createMemoryJournalStore(options?: MemoryJournalStoreOptions): MemoryJournalStore {
  const entries = new Map<string, string>()
  const mutex = new KeyedMutex()
  const ownership = createInProcessDispatchOwnership()
  const durability: DurabilityTier = options?.durability ?? 'strict'

  return {
    durability,
    ownership,
    seedRawRecord(scopeKey: string, rawJson: string): void {
      entries.set(scopeKey, rawJson)
    },
    snapshotRaw(scopeKey: string): string | undefined {
      return entries.get(scopeKey)
    },
    read<Payload = unknown, Output = unknown>(
      scopeKey: string,
    ): Promise<JournalRecord<Payload, Output> | null> {
      return mutex.run(scopeKey, async () => {
        assertValidScopeKey(scopeKey)
        const raw = entries.get(scopeKey)
        return raw === undefined ? null : decodeJournalRecord<Payload, Output>(scopeKey, raw)
      })
    },
    async list<Payload = unknown, Output = unknown>(
      prefix = '',
    ): Promise<readonly JournalRecord<Payload, Output>[]> {
      const matching = Array.from(entries.keys())
        .filter((key) => key.startsWith(prefix))
        .sort()
      const records: JournalRecord<Payload, Output>[] = []
      for (const scopeKey of matching) {
        const raw = entries.get(scopeKey)
        if (raw !== undefined) {
          records.push(decodeJournalRecord<Payload, Output>(scopeKey, raw))
        }
      }
      return records
    },
    claim<Payload = unknown, Output = unknown>(
      request: ClaimRequest<Payload>,
    ): Promise<JournalRecord<Payload, Output>> {
      return mutex.run(request.scopeKey, async () => {
        assertValidScopeKey(request.scopeKey)
        const raw = entries.get(request.scopeKey)
        const existing = raw === undefined ? null : decodeJournalRecord(request.scopeKey, raw)
        const next = computeClaimRecord<Payload, Output>(existing, request)
        entries.set(request.scopeKey, serializeCheckedRecord(request.scopeKey, next))
        return next
      })
    },
    settle<Payload = unknown, Output = unknown>(
      request: SettleRequest<Output>,
    ): Promise<JournalRecord<Payload, Output>> {
      return mutex.run(request.scopeKey, async () => {
        assertValidScopeKey(request.scopeKey)
        const raw = entries.get(request.scopeKey)
        const existing = raw === undefined ? null : decodeJournalRecord(request.scopeKey, raw)
        const next = computeSettledRecord<Payload, Output>(existing, request)
        entries.set(request.scopeKey, serializeCheckedRecord(request.scopeKey, next))
        return next
      })
    },
    clear(
      scopeKey: string,
      expectedRevision: string,
      clearOptions?: ClearRecordOptions,
    ): Promise<void> {
      return mutex.run(scopeKey, async () => {
        assertValidScopeKey(scopeKey)
        const raw = entries.get(scopeKey)
        const existing = raw === undefined ? null : decodeJournalRecord(scopeKey, raw)
        assertCanClearRecord(
          scopeKey,
          existing,
          expectedRevision,
          clearOptions?.allowQuarantined === true,
        )
        entries.delete(scopeKey)
      })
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
