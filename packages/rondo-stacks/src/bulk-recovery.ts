import {
  AttemptConflictError,
  isBlockingStatus,
  reconcileAttempt,
  type JournalRecord,
  type JournalRecordStatus,
  type JournalStore,
} from '@tamesystems/durable-effects'
import { describeError } from '@tamesystems/rondo-host'

import type { StackBlobStore } from './blob-store.ts'
import type { JdeOutcomeStatus } from './classify.ts'
import type { StackTagBridge } from './ignition-tags.ts'
import type { LabelPrinterDriver } from './label-print.ts'
import {
  bulkLedgerScopeKey,
  createBrowserJournalStore,
  createStackMutationJournalStore,
  createUniqueToken,
  decodeBulkLedgerJournal,
  decodeMutationCheckpointJournal,
  journalRecordToBulkLedger,
  journalRecordToMutationCheckpoint,
  MUTATION_CHECKPOINT_PREFIX,
  mutationCheckpointScopeKey,
  type BulkLedgerPayload,
  type MutationCheckpointPayload,
} from './mutation-checkpoint-journal.ts'
import type { ScriptSupportResult } from './script-capabilities.ts'
import type { StackSignalBridge } from './signal-stream.ts'
import type { TableColumnSpec } from './spec.ts'
import { downloadTableCsv, type FileExportHandler } from './table-utils.ts'

// Multi-tab mutual exclusion (Web Locks) and durable recovery checkpoints for Stack mutations and
// bulk actions backed by `@tamesystems/durable-effects`. All host effects (locks, storage, clock,
// timers) go through `StackRuntimeEnv` so browsers, mobile, Ignition, and deterministic simulation
// tests share the exact same protocol code.

const LOCK_PREFIX = 'e1-stacks.bulk.'
const LOCK_TIMEOUT_MS = 2_000

export type BulkLockResult<T> =
  | { readonly kind: 'finished'; readonly value: T }
  | { readonly kind: 'busy' }

export interface StackLockManager {
  request<T>(
    name: string,
    options: { readonly ifAvailable?: boolean | undefined },
    callback: (lock: object | null) => Promise<T> | T,
  ): Promise<T>
}

/** Sync or async key-value storage (`sessionStorage` on web; SQLite/MMKV on Android). */
export interface StackStorage {
  getItem(key: string): string | null | Promise<string | null>
  setItem(key: string, value: string): void | Promise<void>
  removeItem(key: string): void | Promise<void>
}

function isPromiseLike<T>(value: T | Promise<T>): value is Promise<T> {
  return typeof value === 'object' && value !== null && 'then' in value
}

/** Blocking subset of `@tamesystems/durable-effects` `JournalRecordStatus`. */
export type BlockingJournalStatus = Extract<
  JournalRecordStatus,
  'pending' | 'uncertain' | 'quarantined'
>

/** Explicit host policy governing whether mutations may run on `'best-effort'` journal storage. */
export type StackMutationDurabilityPolicy = 'strict' | 'accept-best-effort'

export interface StackRuntimeEnv {
  readonly ownerId: string
  readonly now: () => number
  readonly locks: () => StackLockManager | undefined
  readonly storage: () => StackStorage | undefined
  readonly setTimeout: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
  readonly clearTimeout: (handle: ReturnType<typeof setTimeout>) => void
  readonly checkScriptSupport?: (() => ScriptSupportResult) | undefined
  /** Optional Zebra ZPL hardware printer bridge (Bluetooth / TCP 9100). */
  readonly labelPrinter?: LabelPrinterDriver | undefined
  /** Optional Ignition Perspective / Studio OPC-UA PLC tag bridge. */
  readonly tagBridge?: StackTagBridge | undefined
  /** Optional live Gateway connectivity status probe (defaults to connected when omitted). */
  readonly isGatewayConnected?: (() => boolean) | undefined
  /** Optional content-addressed binary blob store for offline Media Object uploads (`expo-file-system` / IndexedDB). */
  readonly blobStore?: (() => StackBlobStore | undefined) | undefined
  /** Optional rolling-window hardware/gateway signal stream bridge (fixed RFID portals, checkweigher SPC). */
  readonly signalBridge?: StackSignalBridge | undefined
  /** Optional strict `@tamesystems/durable-effects` `JournalStore` for single-mutation checkpoints. */
  readonly journalStore?: JournalStore | undefined
  /**
   * Host mutation durability policy (defaults to `'strict'`). Mutations on `'best-effort'`
   * storage fail closed with `DurabilityPolicyError` unless the host explicitly opts in with
   * `'accept-best-effort'`.
   */
  readonly mutationDurability?: StackMutationDurabilityPolicy | undefined
}

export interface BulkLedgerRecord {
  readonly ownerId: string
  /** Canonical durable journal scope key owning this bulk ledger. */
  readonly scopeKey?: string | undefined
  /** Collision-resistant attempt ID bound to the claimed durable record. */
  readonly attemptId?: string | undefined
  /** Compare-and-swap revision token required to settle, reconcile, or clear this ledger. */
  readonly revision?: string | undefined
  /** True when this blocking ledger originated from a quarantined corrupt journal record. */
  readonly quarantined?: boolean | undefined
  readonly ownerIdentity?: string | undefined
  readonly specId: string
  readonly label: string
  readonly total: number
  readonly completed: number
  readonly succeeded: number
  readonly failed: number
  readonly status: BlockingJournalStatus
  readonly message: string
  readonly updatedAt: number
}

export interface BulkRowOutcome {
  readonly rowIndex: number
  readonly row: Readonly<Record<string, unknown>>
  readonly status: JdeOutcomeStatus
  readonly message: string
}

/** Immutable claim token binding a persisted checkpoint to its exact `(scopeKey, attemptId, revision)`. */
export interface MutationCheckpointToken {
  readonly scopeKey: string
  readonly attemptId: string
  readonly revision: string
}

/** Persisted single-mutation checkpoint so uncertain writes or tab unmounts require explicit review. */
export interface MutationCheckpoint {
  readonly specId: string
  /** Canonical durable journal scope key owning this checkpoint. */
  readonly scopeKey?: string | undefined
  /** Collision-resistant attempt ID bound to the claimed durable record. */
  readonly attemptId?: string | undefined
  /** Compare-and-swap revision token required to settle, reconcile, or clear this checkpoint. */
  readonly revision?: string | undefined
  /** True when this blocking checkpoint originated from a quarantined corrupt journal record. */
  readonly quarantined?: boolean | undefined
  readonly ownerIdentity?: string | undefined
  readonly bindingKey: string
  readonly orchestration: string
  readonly label: string
  readonly inputsSummary: string
  /** Optional stable dispatch unit ID linking this checkpoint to its frozen attempted payload. */
  readonly unitId?: string | undefined
  /** Frozen resolved inputs captured BEFORE dispatch (used by Wave 2 read-back reconciliation). */
  readonly resolvedInputs?: Readonly<Record<string, unknown>> | undefined
  /** Frozen mapped AIS request payload captured BEFORE dispatch. */
  readonly mappedPayload?: unknown
  /** Optional pre-write baseline rows captured BEFORE dispatch for delta reconciliation. */
  readonly baselineRows?: readonly Readonly<Record<string, unknown>>[] | undefined
  /** Frozen read-only reconciliation query inputs captured BEFORE dispatch (used by Check JDE). */
  readonly reconcileInputs?: Readonly<Record<string, unknown>> | undefined
  readonly status: BlockingJournalStatus
  readonly message: string
  readonly updatedAt: number
}

let nextOwnerSeq = 0

function browserLockManager(): StackLockManager | undefined {
  if (typeof navigator === 'undefined') {
    return undefined
  }
  const locks: LockManager | null | undefined = navigator.locks
  return locks ?? undefined
}

function browserSessionStorage(): StackStorage | undefined {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : undefined
  } catch {
    return undefined
  }
}

/** Creates an in-memory `StackRuntimeEnv` with durable-compatible key/value storage for tests or headless runs. */
export function createMemoryStackRuntimeEnv(
  ownerId?: string,
  options?: { readonly mutationDurability?: StackMutationDurabilityPolicy | undefined },
): StackRuntimeEnv {
  nextOwnerSeq += 1
  const data = new Map<string, string>()
  const storage: StackStorage = {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value)
    },
    removeItem: (key) => {
      data.delete(key)
    },
  }
  return {
    ownerId: ownerId ?? `mem-${nextOwnerSeq}`,
    now: () => Date.now(),
    locks: () => undefined,
    storage: () => storage,
    mutationDurability: options?.mutationDurability ?? 'accept-best-effort',
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (handle) => globalThis.clearTimeout(handle),
  }
}

/** Creates a browser-backed runtime environment with a distinct frame owner ID. */
export function defaultStackRuntimeEnv(ownerId?: string): StackRuntimeEnv {
  nextOwnerSeq += 1
  const journalStore = createBrowserJournalStore()
  return {
    ownerId: ownerId ?? `frame-${nextOwnerSeq}`,
    now: () => Date.now(),
    locks: browserLockManager,
    storage: browserSessionStorage,
    ...(journalStore !== undefined ? { journalStore } : {}),
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (handle) => globalThis.clearTimeout(handle),
  }
}

const DEFAULT_ENV = defaultStackRuntimeEnv('default')

function requestLock<T>(
  lockName: string,
  locks: StackLockManager,
  env: StackRuntimeEnv,
  granted: () => T | Promise<T>,
): Promise<T | 'busy'> {
  let abandoned = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const request = locks.request(lockName, { ifAvailable: true }, async (lock) => {
    if (lock === null || abandoned) {
      return 'busy' as const
    }
    if (timer !== undefined) {
      env.clearTimeout(timer)
    }
    return granted()
  })
  const safeRequest = request.catch((error: unknown) => {
    if (abandoned) {
      return 'busy' as const
    }
    throw error
  })
  const deadline = new Promise<'busy'>((resolve) => {
    timer = env.setTimeout(() => {
      abandoned = true
      resolve('busy')
    }, LOCK_TIMEOUT_MS)
  })
  return Promise.race([safeRequest, deadline]).finally(() => {
    if (timer !== undefined) {
      env.clearTimeout(timer)
    }
  })
}

/** Ensures only one tab or frame runs a bulk batch for the same Stack at a time. */
export async function holdStackBulkLock<T>(
  specId: string,
  task: () => Promise<T>,
  env: StackRuntimeEnv = DEFAULT_ENV,
): Promise<BulkLockResult<T>> {
  const granted = async () => ({ kind: 'finished' as const, value: await task() })
  const locks = env.locks()
  if (locks === undefined) {
    return granted()
  }
  const result = await requestLock(`${LOCK_PREFIX}${specId}`, locks, env, granted)
  return result === 'busy' ? { kind: 'busy' } : result
}

/** Reads while no bulk batch is holding the lock; returns undefined if another tab is active. */
export async function readWhileBulkIdle<T>(
  specId: string,
  read: () => T | Promise<T>,
  env: StackRuntimeEnv = DEFAULT_ENV,
): Promise<T | undefined> {
  const locks = env.locks()
  if (locks === undefined) {
    return read()
  }
  try {
    const result = await requestLock(`${LOCK_PREFIX}${specId}`, locks, env, async () => ({
      value: await read(),
    }))
    return result === 'busy' ? undefined : result.value
  } catch (error: unknown) {
    console.error('E1 Stacks: bulk lock check failed.', describeError(error))
    return undefined
  }
}

function bulkLedgerPayloadOf(record: BulkLedgerRecord): BulkLedgerPayload {
  return {
    ownerId: record.ownerId,
    ...(record.ownerIdentity !== undefined && record.ownerIdentity !== ''
      ? { ownerIdentity: record.ownerIdentity }
      : {}),
    specId: record.specId,
    label: record.label,
    total: record.total,
    completed: record.completed,
    succeeded: record.succeeded,
    failed: record.failed,
  }
}

/** Extracts the immutable `(scopeKey, attemptId, revision)` claim token from a bulk ledger. */
export function bulkLedgerTokenOf(ledger: BulkLedgerRecord): MutationCheckpointToken | undefined {
  const { scopeKey, attemptId, revision } = ledger
  if (
    typeof scopeKey !== 'string' ||
    scopeKey.trim() === '' ||
    typeof attemptId !== 'string' ||
    attemptId.trim() === '' ||
    typeof revision !== 'string' ||
    revision.trim() === ''
  ) {
    return undefined
  }
  return { scopeKey, attemptId, revision }
}

async function claimBulkLedgerInJournalStore(
  store: JournalStore,
  scopeKey: string,
  record: BulkLedgerRecord,
): Promise<JournalRecord<BulkLedgerPayload, undefined>> {
  const attemptId = record.attemptId?.trim() || createUniqueToken('bl-att')
  return store.claim<BulkLedgerPayload, undefined>({
    scopeKey,
    attemptId,
    nextRevision: createUniqueToken('bl-rev'),
    payload: bulkLedgerPayloadOf(record),
    stepIndex: 0,
    steps: [],
    message: record.message,
    nowMs: record.updatedAt,
  })
}

async function settleUncertainBulkLedgerInJournalStore(
  store: JournalStore,
  scopeKey: string,
  existing: JournalRecord<BulkLedgerPayload, undefined> | null,
  record: BulkLedgerRecord,
): Promise<JournalRecord<BulkLedgerPayload, undefined>> {
  if (existing !== null && existing.status === 'pending') {
    return store.settle<BulkLedgerPayload, undefined>({
      scopeKey,
      attemptId: record.attemptId ?? existing.attemptId,
      expectedRevision: record.revision ?? existing.revision,
      nextRevision: createUniqueToken('bl-rev'),
      status: 'uncertain',
      message: record.message,
      nowMs: record.updatedAt,
    })
  }
  if (existing !== null && isBlockingStatus(existing.status)) {
    return existing
  }
  if (existing !== null) {
    await store.clear(scopeKey, existing.revision)
  }
  const claimed = await claimBulkLedgerInJournalStore(store, scopeKey, record)
  return store.settle<BulkLedgerPayload, undefined>({
    scopeKey,
    attemptId: claimed.attemptId,
    expectedRevision: claimed.revision,
    nextRevision: createUniqueToken('bl-rev'),
    status: 'uncertain',
    message: record.message,
    nowMs: record.updatedAt,
  })
}

/**
 * Persists a bulk recovery ledger record through the unified `JournalStore` authority and returns
 * the committed `BulkLedgerRecord` carrying its `(scopeKey, attemptId, revision)` claim token.
 * Fails closed on quota/storage errors or existing blocking claims instead of swallowing them.
 */
export async function writeBulkLedgerAsync(
  record: BulkLedgerRecord,
  env: StackRuntimeEnv = DEFAULT_ENV,
): Promise<BulkLedgerRecord> {
  const store = createStackMutationJournalStore(env)
  const scopeKey = record.scopeKey?.trim() || bulkLedgerScopeKey(record.specId)
  const existing = await store.read<BulkLedgerPayload, undefined>(scopeKey)
  let saved: JournalRecord<BulkLedgerPayload, undefined>
  if (record.status === 'pending') {
    if (existing !== null && isBlockingStatus(existing.status)) {
      throw new AttemptConflictError(
        'Cannot claim a new bulk ledger while an unresolved batch record exists.',
        {
          scopeKey,
          existingAttemptId: existing.attemptId,
          existingStatus: existing.status,
          actualRevision: existing.revision,
        },
      )
    }
    if (existing !== null) {
      await store.clear(scopeKey, existing.revision)
    }
    saved = await claimBulkLedgerInJournalStore(store, scopeKey, record)
  } else {
    saved = await settleUncertainBulkLedgerInJournalStore(store, scopeKey, existing, record)
  }
  return (
    journalRecordToBulkLedger(record.specId, saved) ?? {
      ...record,
      scopeKey: saved.scopeKey,
      attemptId: saved.attemptId,
      revision: saved.revision,
    }
  )
}

/**
 * Revision-checked bulk ledger clear. Requires the exact `(scopeKey, attemptId, revision)` token
 * and fails closed with `AttemptConflictError` / `CheckpointWriteError` on mismatch or I/O error.
 */
export async function clearBulkLedgerByTokenAsync(
  token: MutationCheckpointToken,
  env: StackRuntimeEnv = DEFAULT_ENV,
): Promise<void> {
  const store = createStackMutationJournalStore(env)
  await store.clear(token.scopeKey, token.revision)
}

export interface ResolveBulkLedgerOptions {
  readonly ledger: BulkLedgerRecord
  readonly verdict?: 'confirmed' | 'absent' | undefined
  readonly message?: string | undefined
  readonly env?: StackRuntimeEnv | undefined
}

/**
 * Resolves an unresolved or quarantined `BulkLedgerRecord` strictly bound to its immutable
 * `(scopeKey, attemptId, revision)` claim token via `@tamesystems/durable-effects` `reconcileAttempt`.
 */
export async function resolveBulkLedgerAsync(options: ResolveBulkLedgerOptions): Promise<{
  readonly resolved: true
  readonly record: JournalRecord<BulkLedgerPayload, unknown> | null
}> {
  const env = options.env ?? DEFAULT_ENV
  const token = bulkLedgerTokenOf(options.ledger)
  if (token === undefined) {
    throw new AttemptConflictError(
      'Cannot resolve bulk ledger without an immutable (scopeKey, attemptId, revision) token.',
      {
        scopeKey: options.ledger.scopeKey ?? bulkLedgerScopeKey(options.ledger.specId),
      },
    )
  }
  const store = createStackMutationJournalStore(env)
  if (options.ledger.status === 'quarantined' || options.ledger.quarantined === true) {
    await store.clear(token.scopeKey, token.revision)
    return { resolved: true, record: null }
  }
  const verdict = options.verdict ?? 'absent'
  const reconciled = await reconcileAttempt<BulkLedgerPayload, unknown>({
    store,
    scopeKey: token.scopeKey,
    attemptId: token.attemptId,
    expectedRevision: token.revision,
    allowBestEffortMutations: env.mutationDurability === 'accept-best-effort',
    releaseMode: verdict === 'absent' ? 'clear' : 'reject',
    clock: env.now,
    createId: () => createUniqueToken('bl-rev'),
    reconciler: async () => ({
      verdict,
      message: options.message ?? 'Operator acknowledged bulk recovery notice.',
    }),
  })
  if (verdict === 'confirmed' && reconciled.record !== null) {
    try {
      await store.clear(token.scopeKey, reconciled.record.revision)
    } catch {
      // Settled `confirmed` records are non-blocking.
    }
  }
  return { resolved: true, record: reconciled.record }
}

/**
 * Reads a synchronously persisted bulk ledger from `env.storage()` when no async `JournalStore`
 * is configured. Propagates storage read errors instead of failing open.
 */
export function readBulkLedger(
  specId: string,
  env: StackRuntimeEnv = DEFAULT_ENV,
): BulkLedgerRecord | undefined {
  if (env.journalStore !== undefined) {
    return undefined
  }
  const storage = env.storage()
  if (storage === undefined) {
    return undefined
  }
  const raw = storage.getItem(bulkLedgerScopeKey(specId))
  if (isPromiseLike(raw)) {
    raw.catch(() => undefined)
    return undefined
  }
  const journal = decodeBulkLedgerJournal(bulkLedgerScopeKey(specId), raw)
  return journalRecordToBulkLedger(specId, journal)
}

/**
 * Reads the persisted bulk ledger through the unified `JournalStore` authority.
 * Propagates storage read errors rather than swallowing them as `undefined`.
 */
export async function readBulkLedgerAsync(
  specId: string,
  env: StackRuntimeEnv = DEFAULT_ENV,
): Promise<BulkLedgerRecord | undefined> {
  const store = createStackMutationJournalStore(env)
  const record = await store.read<BulkLedgerPayload, undefined>(bulkLedgerScopeKey(specId))
  return journalRecordToBulkLedger(specId, record)
}

function mutationKey(specId: string): string {
  return `${MUTATION_CHECKPOINT_PREFIX}${specId}`
}

/** Extracts the immutable `(scopeKey, attemptId, revision)` claim token from a checkpoint. */
export function mutationCheckpointTokenOf(
  checkpoint: MutationCheckpoint,
): MutationCheckpointToken | undefined {
  const { scopeKey, attemptId, revision } = checkpoint
  if (
    typeof scopeKey !== 'string' ||
    scopeKey.trim() === '' ||
    typeof attemptId !== 'string' ||
    attemptId.trim() === '' ||
    typeof revision !== 'string' ||
    revision.trim() === ''
  ) {
    return undefined
  }
  return { scopeKey, attemptId, revision }
}

/** Returns a stable token key binding UI attestation strictly to `(scopeKey, attemptId, revision)`. */
export function mutationCheckpointTokenKey(checkpoint: MutationCheckpoint): string | undefined {
  const token = mutationCheckpointTokenOf(checkpoint)
  return token !== undefined
    ? `${token.scopeKey}\0${token.attemptId}\0${token.revision}`
    : undefined
}

function checkpointPayloadOf(record: MutationCheckpoint): MutationCheckpointPayload {
  return {
    specId: record.specId,
    bindingKey: record.bindingKey,
    orchestration: record.orchestration,
    label: record.label,
    inputsSummary: record.inputsSummary,
    ...(record.unitId !== undefined ? { unitId: record.unitId } : {}),
    ...(record.resolvedInputs !== undefined ? { resolvedInputs: record.resolvedInputs } : {}),
    ...(record.mappedPayload !== undefined ? { mappedPayload: record.mappedPayload } : {}),
    ...(record.baselineRows !== undefined ? { baselineRows: record.baselineRows } : {}),
    ...(record.reconcileInputs !== undefined ? { reconcileInputs: record.reconcileInputs } : {}),
    ...(record.ownerIdentity !== undefined ? { ownerIdentity: record.ownerIdentity } : {}),
  }
}

async function claimCheckpointInJournalStore(
  store: JournalStore,
  scopeKey: string,
  record: MutationCheckpoint,
): Promise<JournalRecord<MutationCheckpointPayload, undefined>> {
  const attemptId = record.attemptId?.trim() || record.unitId?.trim() || createUniqueToken('att')
  return store.claim<MutationCheckpointPayload, undefined>({
    scopeKey,
    attemptId,
    nextRevision: createUniqueToken('rev'),
    payload: checkpointPayloadOf(record),
    stepIndex: 0,
    steps: [],
    message: record.message,
    nowMs: record.updatedAt,
  })
}

async function settleUnknownCheckpointInJournalStore(
  store: JournalStore,
  scopeKey: string,
  existing: JournalRecord<MutationCheckpointPayload, undefined> | null,
  record: MutationCheckpoint,
): Promise<JournalRecord<MutationCheckpointPayload, undefined>> {
  if (existing !== null && existing.status === 'pending') {
    return store.settle<MutationCheckpointPayload, undefined>({
      scopeKey,
      attemptId: record.attemptId ?? existing.attemptId,
      expectedRevision: record.revision ?? existing.revision,
      nextRevision: createUniqueToken('rev'),
      status: 'uncertain',
      message: record.message,
      nowMs: record.updatedAt,
    })
  }
  if (existing !== null && isBlockingStatus(existing.status)) {
    return existing
  }
  if (existing !== null) {
    await store.clear(scopeKey, existing.revision)
  }
  const claimed = await claimCheckpointInJournalStore(store, scopeKey, record)
  return store.settle<MutationCheckpointPayload, undefined>({
    scopeKey,
    attemptId: claimed.attemptId,
    expectedRevision: claimed.revision,
    nextRevision: createUniqueToken('rev'),
    status: 'uncertain',
    message: record.message,
    nowMs: record.updatedAt,
  })
}

async function writeMutationCheckpointToJournalStore(
  store: JournalStore,
  record: MutationCheckpoint,
): Promise<JournalRecord<MutationCheckpointPayload, undefined>> {
  const scopeKey = record.scopeKey?.trim() || mutationCheckpointScopeKey(record.specId)
  const existing = await store.read<MutationCheckpointPayload, undefined>(scopeKey)
  if (record.status === 'pending') {
    if (existing !== null && isBlockingStatus(existing.status)) {
      throw new AttemptConflictError(
        'Cannot claim a new mutation checkpoint while an unresolved checkpoint exists.',
        {
          scopeKey,
          existingAttemptId: existing.attemptId,
          existingStatus: existing.status,
          actualRevision: existing.revision,
        },
      )
    }
    if (existing !== null) {
      await store.clear(scopeKey, existing.revision)
    }
    return claimCheckpointInJournalStore(store, scopeKey, record)
  }
  return settleUnknownCheckpointInJournalStore(store, scopeKey, existing, record)
}

/**
 * Persists a single-mutation checkpoint through the unified `JournalStore` authority and returns
 * the committed `MutationCheckpoint` carrying its `(scopeKey, attemptId, revision)` claim token.
 */
export async function writeMutationCheckpointAsync(
  record: MutationCheckpoint,
  env: StackRuntimeEnv = DEFAULT_ENV,
): Promise<MutationCheckpoint> {
  const store = createStackMutationJournalStore(env)
  const saved = await writeMutationCheckpointToJournalStore(store, record)
  return (
    journalRecordToMutationCheckpoint(record.specId, saved) ?? {
      ...record,
      scopeKey: saved.scopeKey,
      attemptId: saved.attemptId,
      revision: saved.revision,
    }
  )
}

/**
 * Revision-checked checkpoint clear. Requires the exact `(scopeKey, attemptId, revision)` token
 * and fails closed with `AttemptConflictError` / `CheckpointWriteError` on mismatch or I/O error.
 */
export async function clearMutationCheckpointByTokenAsync(
  token: MutationCheckpointToken,
  env: StackRuntimeEnv = DEFAULT_ENV,
): Promise<void> {
  const store = createStackMutationJournalStore(env)
  await store.clear(token.scopeKey, token.revision)
}

export interface ResolveMutationCheckpointOptions {
  readonly checkpoint: MutationCheckpoint
  readonly verdict: 'confirmed' | 'absent'
  readonly evidence?: unknown
  readonly message?: string | undefined
  readonly env?: StackRuntimeEnv | undefined
}

/**
 * Resolves an unresolved or quarantined `MutationCheckpoint` strictly bound to its immutable
 * `(scopeKey, attemptId, revision)` claim token via `@tamesystems/durable-effects` `reconcileAttempt`.
 * Throws `AttemptConflictError` if the token is missing, stale, or still actively dispatching.
 */
export async function resolveMutationCheckpointAsync(
  options: ResolveMutationCheckpointOptions,
): Promise<{
  readonly resolved: true
  readonly record: JournalRecord<MutationCheckpointPayload, unknown> | null
}> {
  const env = options.env ?? DEFAULT_ENV
  const token = mutationCheckpointTokenOf(options.checkpoint)
  if (token === undefined) {
    throw new AttemptConflictError(
      'Cannot resolve mutation checkpoint without an immutable (scopeKey, attemptId, revision) token.',
      {
        scopeKey:
          options.checkpoint.scopeKey ?? mutationCheckpointScopeKey(options.checkpoint.specId),
      },
    )
  }
  const store = createStackMutationJournalStore(env)
  if (options.checkpoint.status === 'quarantined' || options.checkpoint.quarantined === true) {
    await store.clear(token.scopeKey, token.revision)
    return { resolved: true, record: null }
  }
  const reconciled = await reconcileAttempt<MutationCheckpointPayload, unknown>({
    store,
    scopeKey: token.scopeKey,
    attemptId: token.attemptId,
    expectedRevision: token.revision,
    allowBestEffortMutations: env.mutationDurability === 'accept-best-effort',
    releaseMode: options.verdict === 'absent' ? 'clear' : 'reject',
    clock: env.now,
    createId: () => createUniqueToken('rev'),
    reconciler: async () => ({
      verdict: options.verdict,
      evidence: options.evidence,
      message: options.message,
    }),
  })
  if (options.verdict === 'confirmed' && reconciled.record !== null) {
    try {
      await store.clear(token.scopeKey, reconciled.record.revision)
    } catch {
      // Settled `confirmed` records are already non-blocking; cleanup failure never reopens a write.
    }
  }
  return { resolved: true, record: reconciled.record }
}

function parseMutationCheckpointJson(
  specId: string,
  raw: string | null,
): MutationCheckpoint | undefined {
  const journal = decodeMutationCheckpointJournal(mutationKey(specId), raw)
  return journalRecordToMutationCheckpoint(specId, journal)
}

export type SyncMutationCheckpointInspection =
  | { readonly kind: 'ready'; readonly checkpoint: MutationCheckpoint | undefined }
  | { readonly kind: 'async' }

/**
 * Synchronously inspects `env.storage()` when no async `JournalStore` is configured.
 * Propagates storage read exceptions instead of swallowing them as `undefined`.
 */
export function inspectMutationCheckpointSync(
  specId: string,
  env: StackRuntimeEnv = DEFAULT_ENV,
): SyncMutationCheckpointInspection {
  if (env.journalStore !== undefined) {
    return { kind: 'async' }
  }
  const storage = env.storage()
  if (storage === undefined) {
    return { kind: 'ready', checkpoint: undefined }
  }
  const raw = storage.getItem(mutationKey(specId))
  if (isPromiseLike(raw)) {
    raw.catch(() => undefined)
    return { kind: 'async' }
  }
  return { kind: 'ready', checkpoint: parseMutationCheckpointJson(specId, raw) }
}

/**
 * Reads a synchronously persisted mutation checkpoint. Returns `undefined` only when storage is
 * empty, absent, or asynchronous; storage read errors propagate instead of failing open.
 */
export function readMutationCheckpoint(
  specId: string,
  env: StackRuntimeEnv = DEFAULT_ENV,
): MutationCheckpoint | undefined {
  const inspected = inspectMutationCheckpointSync(specId, env)
  return inspected.kind === 'ready' ? inspected.checkpoint : undefined
}

/**
 * Reads the persisted mutation checkpoint through the unified `JournalStore` authority.
 * Propagates storage read errors rather than swallowing them as `undefined`.
 */
export async function readMutationCheckpointAsync(
  specId: string,
  env: StackRuntimeEnv = DEFAULT_ENV,
): Promise<MutationCheckpoint | undefined> {
  const store = createStackMutationJournalStore(env)
  const record = await store.read<MutationCheckpointPayload, undefined>(
    mutationCheckpointScopeKey(specId),
  )
  return journalRecordToMutationCheckpoint(specId, record)
}

/** Downloads failed or unconfirmed batch rows with Status and Message columns for follow-up. */
export function downloadBulkIssuesCsv(
  label: string,
  outcomes: readonly BulkRowOutcome[],
  onExport?: FileExportHandler,
): void {
  const issues = outcomes.filter((item) => item.status !== 'success')
  if (issues.length === 0) {
    return
  }
  const dataKeys: string[] = []
  const seen = new Set<string>()
  for (const item of issues) {
    for (const key of Object.keys(item.row)) {
      if (!seen.has(key)) {
        seen.add(key)
        dataKeys.push(key)
      }
    }
  }
  const columns: TableColumnSpec[] = [
    { key: '__rowNumber', label: 'Row' },
    { key: '__status', label: 'Status' },
    { key: '__message', label: 'Message' },
    ...dataKeys.map((key) => ({ key, label: key })),
  ]
  const rows = issues.map((item) => ({
    ...item.row,
    __rowNumber: item.rowIndex + 1,
    __status: item.status === 'unknown' ? 'Unconfirmed' : 'Failed',
    __message: item.message,
  }))
  downloadTableCsv(`${label} issues`, columns, rows, onExport)
}
