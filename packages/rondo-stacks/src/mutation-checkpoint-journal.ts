import {
  AttemptConflictError,
  attestAttempt,
  createKeyValueJournalStore,
  createLayeredJournalStore,
  isBlockingStatus,
  releaseTerminalRecord,
  type AttemptToken,
  type JournalRecord,
  type JournalStore,
} from '@tamesystems/durable-effects'
import { createIndexedDbJournalStore } from '@tamesystems/durable-effects/indexeddb'

import type {
  BulkLedgerRecord,
  MutationCheckpoint,
  StackRuntimeEnv,
  StackStorage,
} from './bulk-recovery.ts'
import type { DurableWriteIntent } from './durable-write-capability.ts'
import type { SessionExecutionEnvelope } from './execution-envelope.ts'
import {
  BULK_LEDGER_PREFIX,
  MUTATION_CHECKPOINT_PREFIX,
  decodeBulkLedgerJournal,
  decodeLegacyStackRecord,
  decodeMutationCheckpointJournal,
  legacyBulkLedgerScopeKey,
  legacyMutationCheckpointScopeKey,
} from './legacy-migration.ts'
import { effectScopeKey, resolveEffectScope, type EffectScopeInput } from './scope-key.ts'

// Selective `@tamesystems/durable-effects` `JournalStore` adapter for Stack mutation checkpoints,
// bulk ledgers, transaction steps/sub-units, offline entries, and confined scripts.
// Legacy `v0.1.0` decoding and one-shot scope migration live exclusively in `legacy-migration.ts`.

export {
  BULK_LEDGER_PREFIX,
  MUTATION_CHECKPOINT_PREFIX,
  decodeBulkLedgerJournal,
  decodeMutationCheckpointJournal,
  legacyBulkLedgerScopeKey,
  legacyMutationCheckpointScopeKey,
}

export interface MutationCheckpointPayload {
  readonly schemaVersion?: number | undefined
  readonly specId: string
  readonly branchPlant?: string | undefined
  readonly bindingKey: string
  readonly orchestration: string
  readonly label: string
  readonly inputsSummary: string
  readonly unitId?: string | undefined
  readonly resolvedInputs?: Readonly<Record<string, unknown>> | undefined
  readonly mappedPayload?: unknown
  readonly intent?: DurableWriteIntent | undefined
  readonly baselineRows?: readonly Readonly<Record<string, unknown>>[] | undefined
  readonly reconcileInputs?: Readonly<Record<string, unknown>> | undefined
  readonly executionEnvelope?: SessionExecutionEnvelope | undefined
}

export interface BulkLedgerPayload {
  readonly schemaVersion?: number | undefined
  readonly ownerId: string
  readonly executionEnvelope?: SessionExecutionEnvelope | undefined
  readonly specId: string
  readonly branchPlant?: string | undefined
  readonly label: string
  readonly bindingKey?: string | undefined
  readonly orchestration?: string | undefined
  readonly rowIndex?: number | undefined
  readonly rowKey?: string | undefined
  readonly inputsSummary?: string | undefined
  readonly resolvedInputs?: Readonly<Record<string, unknown>> | undefined
  readonly intent?: DurableWriteIntent | undefined
  readonly legacyCountOnly?: boolean | undefined
  readonly total: number
  readonly completed: number
  readonly succeeded: number
  readonly failed: number
}

let fallbackTokenCounter = 0

/** Generates a collision-resistant identifier across reloads and frozen clocks. */
export function createUniqueToken(prefix: string): string {
  const maybeCrypto = (globalThis as { readonly crypto?: { readonly randomUUID?: () => string } })
    .crypto
  if (typeof maybeCrypto?.randomUUID === 'function') {
    return `${prefix}-${maybeCrypto.randomUUID()}`
  }
  fallbackTokenCounter += 1
  const rand = Math.random().toString(36).slice(2, 10)
  return `${prefix}-${Date.now().toString(36)}-${fallbackTokenCounter.toString(36)}-${rand}`
}

export function mutationCheckpointScopeKey(scope: EffectScopeInput): string {
  return effectScopeKey('mutation-checkpoint', scope)
}

export function bulkLedgerScopeKey(scope: EffectScopeInput): string {
  return effectScopeKey('bulk-ledger', scope)
}

export function effectScopeSpecId(scope: EffectScopeInput): string {
  return resolveEffectScope(scope).stackId
}

function isCheckpointPayload(raw: unknown): raw is MutationCheckpointPayload {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return false
  }
  const p = raw as Partial<MutationCheckpointPayload>
  return (
    typeof p.specId === 'string' &&
    typeof p.bindingKey === 'string' &&
    typeof p.orchestration === 'string' &&
    typeof p.label === 'string' &&
    typeof p.inputsSummary === 'string'
  )
}

function isBulkLedgerPayload(raw: unknown): raw is BulkLedgerPayload {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return false
  }
  const p = raw as Partial<BulkLedgerPayload>
  return (
    typeof p.ownerId === 'string' &&
    typeof p.specId === 'string' &&
    typeof p.label === 'string' &&
    typeof p.total === 'number' &&
    typeof p.completed === 'number' &&
    typeof p.succeeded === 'number' &&
    typeof p.failed === 'number'
  )
}

function extractOptionalCheckpointFields(
  payload: MutationCheckpointPayload,
): Partial<MutationCheckpoint> {
  return {
    ...(payload.schemaVersion !== undefined ? { schemaVersion: payload.schemaVersion } : {}),
    ...(payload.branchPlant !== undefined ? { branchPlant: payload.branchPlant } : {}),
    ...(payload.unitId !== undefined ? { unitId: payload.unitId } : {}),
    ...(payload.resolvedInputs !== undefined ? { resolvedInputs: payload.resolvedInputs } : {}),
    ...(payload.mappedPayload !== undefined ? { mappedPayload: payload.mappedPayload } : {}),
    ...(payload.intent !== undefined ? { intent: payload.intent } : {}),
    ...(payload.baselineRows !== undefined ? { baselineRows: payload.baselineRows } : {}),
    ...(payload.reconcileInputs !== undefined ? { reconcileInputs: payload.reconcileInputs } : {}),
    ...(payload.executionEnvelope !== undefined
      ? { executionEnvelope: payload.executionEnvelope }
      : {}),
  }
}

/** Projects an unresolved `JournalRecord` back into the public `MutationCheckpoint` shape. */
export function journalRecordToMutationCheckpoint(
  specId: string,
  record: JournalRecord<MutationCheckpointPayload, undefined> | null,
): MutationCheckpoint | undefined {
  if (record === null || !isBlockingStatus(record.status)) {
    return undefined
  }
  const token = {
    scopeKey: record.scopeKey,
    attemptId: record.attemptId,
    revision: record.revision,
  }
  if (record.status === 'quarantined' || !isCheckpointPayload(record.payload)) {
    return {
      specId,
      ...token,
      quarantined: true,
      bindingKey: '',
      orchestration: 'unknown',
      label: 'Previous update',
      inputsSummary: 'Corrupt or unrecognized checkpoint record',
      status: 'quarantined',
      message:
        record.quarantineReason ??
        'A previously saved update checkpoint could not be read. Verify in JD Edwards before sending another write.',
      updatedAt: record.updatedAtMs,
    }
  }
  return {
    specId: record.payload.specId,
    ...token,
    bindingKey: record.payload.bindingKey,
    orchestration: record.payload.orchestration,
    label: record.payload.label,
    inputsSummary: record.payload.inputsSummary,
    ...extractOptionalCheckpointFields(record.payload),
    status: record.status === 'pending' ? 'pending' : 'uncertain',
    message: record.message ?? 'Waiting for EnterpriseOne to confirm this update.',
    updatedAt: record.updatedAtMs,
  }
}

function extractOptionalBulkLedgerFields(payload: BulkLedgerPayload): Partial<BulkLedgerRecord> {
  return {
    ...(payload.schemaVersion !== undefined ? { schemaVersion: payload.schemaVersion } : {}),
    ...(payload.executionEnvelope !== undefined
      ? { executionEnvelope: payload.executionEnvelope }
      : {}),
    ...(payload.branchPlant !== undefined ? { branchPlant: payload.branchPlant } : {}),
    ...(payload.bindingKey !== undefined ? { bindingKey: payload.bindingKey } : {}),
    ...(payload.orchestration !== undefined ? { orchestration: payload.orchestration } : {}),
    ...(payload.rowIndex !== undefined ? { rowIndex: payload.rowIndex } : {}),
    ...(payload.rowKey !== undefined ? { rowKey: payload.rowKey } : {}),
    ...(payload.inputsSummary !== undefined ? { inputsSummary: payload.inputsSummary } : {}),
    ...(payload.resolvedInputs !== undefined ? { resolvedInputs: payload.resolvedInputs } : {}),
    ...(payload.intent !== undefined ? { intent: payload.intent } : {}),
    ...(payload.legacyCountOnly === true ? { legacyCountOnly: true } : {}),
  }
}

/** Projects an unresolved `JournalRecord` back into the public `BulkLedgerRecord` shape. */
export function journalRecordToBulkLedger(
  specId: string,
  record: JournalRecord<BulkLedgerPayload, unknown> | null,
): BulkLedgerRecord | undefined {
  if (record === null || !isBlockingStatus(record.status)) {
    return undefined
  }
  const token = {
    scopeKey: record.scopeKey,
    attemptId: record.attemptId,
    revision: record.revision,
  }
  if (record.status === 'quarantined' || !isBulkLedgerPayload(record.payload)) {
    return {
      ownerId: 'unknown',
      ...token,
      quarantined: true,
      specId,
      label: 'Previous batch',
      total: 0,
      completed: 0,
      succeeded: 0,
      failed: 0,
      status: 'quarantined',
      message:
        record.quarantineReason ??
        'A previously saved batch ledger could not be read. Verify in JD Edwards before starting another batch.',
      updatedAt: record.updatedAtMs,
    }
  }
  return {
    ownerId: record.payload.ownerId,
    ...token,
    ...extractOptionalBulkLedgerFields(record.payload),
    specId: record.payload.specId,
    label: record.payload.label,
    total: record.payload.total,
    completed: record.payload.completed,
    succeeded: record.payload.succeeded,
    failed: record.payload.failed,
    status: record.status === 'pending' ? 'pending' : 'uncertain',
    message: record.message ?? 'Batch stopped before EnterpriseOne confirmed every row.',
    updatedAt: record.updatedAtMs,
  }
}

const browserJournalCache = new Map<string, JournalStore>()

function resolveDefaultBrowserNamespace(): string {
  try {
    const loc = globalThis.location
    if (loc !== undefined && typeof loc.origin === 'string' && typeof loc.pathname === 'string') {
      const raw = `${loc.origin}${loc.pathname}`.trim()
      if (raw !== '' && raw !== 'null') {
        return raw.slice(0, 240)
      }
    }
  } catch {
    // Fall back to static namespace when location is inaccessible.
  }
  return 'rondo-stacks'
}

/**
 * Returns an origin-scoped IndexedDB `JournalStore` (with Web Locks mutual exclusion and
 * `durability: 'strict'` transactions) when IndexedDB is available in the current runtime.
 * Returns `undefined` in DOM-less Node/test runtimes so callers fall back cleanly.
 */
export function createBrowserJournalStore(namespace?: string): JournalStore | undefined {
  const g = globalThis as Readonly<Record<string, unknown>>
  const idb = g['indexedDB']
  if (
    typeof idb !== 'object' ||
    idb === null ||
    typeof (idb as { open?: unknown }).open !== 'function'
  ) {
    return undefined
  }
  const resolvedNamespace = (namespace ?? resolveDefaultBrowserNamespace()).trim() || 'rondo-stacks'
  const cached = browserJournalCache.get(resolvedNamespace)
  if (cached !== undefined) {
    return cached
  }
  const store = createIndexedDbJournalStore({
    namespace: resolvedNamespace,
    databaseName: 'rondo-stacks-durable-journal',
  })
  browserJournalCache.set(resolvedNamespace, store)
  return store
}

// Tracks KV journal stores that are already backed by a specific `StackStorage` instance
// so `createStackMutationJournalStore` does not double-read the exact same backend.
const kvStoreBacking = new WeakMap<JournalStore, StackStorage>()

// Caches the resolved `JournalStore` per `StackRuntimeEnv` (invalidated if `journalStore` or
// `storage()` identity changes) so active-dispatch ownership in `@tamesystems/durable-effects`
// shares the exact same `JournalStore` handle across claim, dispatch, reconcile, and clear.
const envJournalStoreCache = new WeakMap<
  StackRuntimeEnv,
  {
    readonly primary: JournalStore | undefined
    readonly storage: StackStorage | undefined
    readonly store: JournalStore
  }
>()

function createEnvKeyValueJournalStore(
  env: StackRuntimeEnv,
  lockPrefix: string = 'e1-stacks.claim.',
): JournalStore {
  return createKeyValueJournalStore({
    storage: () => env.storage(),
    locks: () => env.locks(),
    lockPrefix,
    legacyDecode: decodeLegacyStackRecord,
  })
}

function withLegacyStorageAdmission(primary: JournalStore, env: StackRuntimeEnv): JournalStore {
  const legacyStore = createEnvKeyValueJournalStore(env, 'e1-stacks.legacy-claim.')
  return createLayeredJournalStore(primary, legacyStore)
}

/**
 * Returns the host's configured `JournalStore` (guarded against unresolved legacy checkpoints in
 * `env.storage()`), or adapts `env.storage()` via `@tamesystems/durable-effects`'s
 * `createKeyValueJournalStore` with v0.1.0 legacy upgrade support.
 */
export function createStackMutationJournalStore(env: StackRuntimeEnv): JournalStore {
  const currentStorage = env.storage()
  const cached = envJournalStoreCache.get(env)
  if (
    cached !== undefined &&
    cached.primary === env.journalStore &&
    cached.storage === currentStorage
  ) {
    return cached.store
  }
  let store: JournalStore
  if (env.journalStore !== undefined) {
    if (currentStorage === undefined || kvStoreBacking.get(env.journalStore) === currentStorage) {
      store = env.journalStore
    } else {
      store = withLegacyStorageAdmission(env.journalStore, env)
    }
  } else {
    store = createEnvKeyValueJournalStore(env)
    if (currentStorage !== undefined) {
      kvStoreBacking.set(store, currentStorage)
    }
  }
  envJournalStoreCache.set(env, {
    primary: env.journalStore,
    storage: currentStorage,
    store,
  })
  return store
}

/**
 * Persists a workflow index document (transaction run or offline outbox entry) directly inside
 * `JournalStore` so workflow indexes share the exact same durability domain as their claims.
 * Uses `claim` + `settle('confirmed')` with optional compare-and-swap `expectedRevision`.
 */
export async function putJournalIndexRecord<Payload>(options: {
  readonly store: JournalStore
  readonly scopeKey: string
  readonly payload: Payload
  readonly expectedRevision?: string | undefined
  readonly nowMs: number
  readonly idPrefix?: string | undefined
}): Promise<JournalRecord<Payload, undefined>> {
  const prefix = options.idPrefix ?? 'idx'
  let expectedRevision = options.expectedRevision
  const existing = await options.store.read(options.scopeKey)
  if (existing !== null && existing.status === 'pending') {
    // Recover an interrupted pure-local index write before advancing to the next revision.
    if (expectedRevision !== undefined && existing.revision !== expectedRevision) {
      throw new AttemptConflictError(
        `Revision mismatch while updating index scope "${options.scopeKey}".`,
        {
          scopeKey: options.scopeKey,
          existingAttemptId: existing.attemptId,
          existingStatus: existing.status,
          expectedRevision,
          actualRevision: existing.revision,
        },
      )
    }
    const settledPending = await options.store.settle({
      scopeKey: options.scopeKey,
      attemptId: existing.attemptId,
      expectedRevision: existing.revision,
      nextRevision: createUniqueToken(`${prefix}-rec`),
      status: 'confirmed',
      nowMs: options.nowMs,
    })
    expectedRevision = settledPending.revision
  } else if (
    expectedRevision === undefined &&
    existing !== null &&
    (existing.status === 'confirmed' || existing.status === 'rejected')
  ) {
    expectedRevision = existing.revision
  }
  const attemptId = createUniqueToken(`${prefix}-att`)
  const claimed = await options.store.claim<Payload, undefined>({
    scopeKey: options.scopeKey,
    attemptId,
    nextRevision: createUniqueToken(`${prefix}-rev`),
    ...(expectedRevision !== undefined ? { expectedRevision } : {}),
    payload: options.payload,
    stepIndex: 0,
    steps: [],
    nowMs: options.nowMs,
  })
  return options.store.settle<Payload, undefined>({
    scopeKey: options.scopeKey,
    attemptId: claimed.attemptId,
    expectedRevision: claimed.revision,
    nextRevision: createUniqueToken(`${prefix}-rev`),
    status: 'confirmed',
    nowMs: options.nowMs,
  })
}

/**
 * Removes a workflow index document from `JournalStore` via `@tamesystems/durable-effects`
 * `releaseTerminalRecord` (or `attestAttempt` with `'discard-quarantined'` when explicitly
 * discarding a quarantined index entry).
 */
export async function deleteJournalIndexRecord(options: {
  readonly store: JournalStore
  readonly scopeKey: string
  readonly nowMs: number
  readonly allowQuarantined?: boolean | undefined
}): Promise<void> {
  const existing = await options.store.read(options.scopeKey)
  if (existing === null) {
    return
  }
  if (existing.status === 'quarantined') {
    if (options.allowQuarantined !== true) {
      throw new AttemptConflictError(
        `Cannot remove quarantined index record on scope "${options.scopeKey}" without explicit discard.`,
        {
          scopeKey: options.scopeKey,
          existingAttemptId: existing.attemptId,
          existingStatus: existing.status,
          actualRevision: existing.revision,
        },
      )
    }
    await attestAttempt({
      store: options.store,
      token: {
        scopeKey: existing.scopeKey,
        attemptId: existing.attemptId,
        revision: existing.revision,
      },
      verdict: 'discard-quarantined',
      allowBestEffortMutations: true,
      clock: () => options.nowMs,
      createId: () => createUniqueToken('idx-disc'),
    })
    return
  }
  let target = existing
  if (target.status === 'pending') {
    target = await options.store.settle({
      scopeKey: target.scopeKey,
      attemptId: target.attemptId,
      expectedRevision: target.revision,
      nextRevision: createUniqueToken('idx-fin'),
      status: 'confirmed',
      nowMs: options.nowMs,
    })
  }
  if (target.status === 'confirmed' || target.status === 'rejected') {
    await releaseTerminalRecord({
      store: options.store,
      token: {
        scopeKey: target.scopeKey,
        attemptId: target.attemptId,
        revision: target.revision,
      },
      allowBestEffortMutations: true,
    })
  }
}

/**
 * Releases a retained terminal (`'confirmed'` / `'rejected'`) remote-effect receipt AFTER parent
 * or outbox state has durably committed. Swallows cleanup errors because the retained terminal
 * receipt is already safely non-blocking and idempotent on recovery.
 */
export async function bestEffortReleaseTerminalRecord(options: {
  readonly store: JournalStore
  readonly token: AttemptToken
  readonly env: StackRuntimeEnv
}): Promise<boolean> {
  try {
    return await releaseTerminalRecord({
      store: options.store,
      token: options.token,
      allowBestEffortMutations: options.env.mutationDurability === 'accept-best-effort',
    })
  } catch {
    return false
  }
}
