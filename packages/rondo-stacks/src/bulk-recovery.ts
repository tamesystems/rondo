import {
  AttemptConflictError,
  CheckpointWriteError,
  isBlockingStatus,
  type JournalStore,
} from '@tamesystems/durable-effects'
import { describeError } from '@tamesystems/rondo-host'

import type { StackBlobStore } from './blob-store.ts'
import type { JdeOutcomeStatus } from './classify.ts'
import type { StackTagBridge } from './ignition-tags.ts'
import type { LabelPrinterDriver } from './label-print.ts'
import {
  createBrowserJournalStore,
  createStackMutationJournalStore,
  decodeMutationCheckpointJournal,
  encodeMutationCheckpointAsJournal,
  journalRecordToMutationCheckpoint,
  MUTATION_CHECKPOINT_PREFIX,
  mutationCheckpointScopeKey,
} from './mutation-checkpoint-journal.ts'
import type { ScriptSupportResult } from './script-capabilities.ts'
import type { StackSignalBridge } from './signal-stream.ts'
import type { TableColumnSpec } from './spec.ts'
import { downloadTableCsv, type FileExportHandler } from './table-utils.ts'

// Multi-tab mutual exclusion (Web Locks) and sessionStorage recovery ledger for Stack bulk actions.
// All host effects (locks, storage, clock, timers) go through `StackRuntimeEnv` so both real
// browsers and deterministic simulation tests share the exact same protocol code.

const LOCK_PREFIX = 'e1-stacks.bulk.'
const LEDGER_PREFIX = 'e1-stacks.bulk-ledger.'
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

function ignoreAsyncError(result: void | Promise<void>): void {
  if (isPromiseLike(result)) {
    result.catch(() => undefined)
  }
}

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
  readonly ownerIdentity?: string | undefined
  readonly specId: string
  readonly label: string
  readonly total: number
  readonly completed: number
  readonly succeeded: number
  readonly failed: number
  readonly status: 'running' | 'stopped'
  readonly message: string
  readonly updatedAt: number
}

export interface BulkRowOutcome {
  readonly rowIndex: number
  readonly row: Readonly<Record<string, unknown>>
  readonly status: JdeOutcomeStatus
  readonly message: string
}

/** Persisted single-mutation checkpoint so uncertain writes or tab unmounts require explicit review. */
export interface MutationCheckpoint {
  readonly specId: string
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
  readonly status: 'in-flight' | 'unknown'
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

function ledgerKey(specId: string): string {
  return `${LEDGER_PREFIX}${specId}`
}

export function writeBulkLedger(
  record: BulkLedgerRecord,
  env: StackRuntimeEnv = DEFAULT_ENV,
): void {
  const storage = env.storage()
  if (storage === undefined) {
    return
  }
  try {
    ignoreAsyncError(storage.setItem(ledgerKey(record.specId), JSON.stringify(record)))
  } catch {
    // Quota or private-browsing failures must never block an active JDE batch.
  }
}

export async function writeBulkLedgerAsync(
  record: BulkLedgerRecord,
  env: StackRuntimeEnv = DEFAULT_ENV,
): Promise<void> {
  const storage = env.storage()
  if (storage === undefined) {
    return
  }
  try {
    await storage.setItem(ledgerKey(record.specId), JSON.stringify(record))
  } catch {
    // Quota or storage errors must never block an active JDE batch.
  }
}

export function clearBulkLedger(specId: string, env: StackRuntimeEnv = DEFAULT_ENV): void {
  const storage = env.storage()
  if (storage === undefined) {
    return
  }
  try {
    ignoreAsyncError(storage.removeItem(ledgerKey(specId)))
  } catch {
    // Ignore storage errors on cleanup.
  }
}

export async function clearBulkLedgerAsync(
  specId: string,
  env: StackRuntimeEnv = DEFAULT_ENV,
): Promise<void> {
  const storage = env.storage()
  if (storage === undefined) {
    return
  }
  try {
    await storage.removeItem(ledgerKey(specId))
  } catch {
    // Ignore storage errors on cleanup.
  }
}

function hasLedgerNumbers(candidate: Partial<BulkLedgerRecord>): boolean {
  return (
    typeof candidate.total === 'number' &&
    typeof candidate.completed === 'number' &&
    typeof candidate.succeeded === 'number' &&
    typeof candidate.failed === 'number' &&
    typeof candidate.updatedAt === 'number'
  )
}

function hasLedgerStrings(candidate: Partial<BulkLedgerRecord>): boolean {
  return (
    typeof candidate.ownerId === 'string' &&
    typeof candidate.specId === 'string' &&
    typeof candidate.label === 'string' &&
    typeof candidate.message === 'string'
  )
}

function isLedgerRecord(raw: unknown): raw is BulkLedgerRecord {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return false
  }
  const candidate = raw as Partial<BulkLedgerRecord>
  return (
    hasLedgerStrings(candidate) &&
    (candidate.status === 'running' || candidate.status === 'stopped') &&
    hasLedgerNumbers(candidate)
  )
}

function parseLedgerJson(raw: string | null): BulkLedgerRecord | undefined {
  if (raw === null) {
    return undefined
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    return isLedgerRecord(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

export function readBulkLedger(
  specId: string,
  env: StackRuntimeEnv = DEFAULT_ENV,
): BulkLedgerRecord | undefined {
  const storage = env.storage()
  if (storage === undefined) {
    return undefined
  }
  try {
    const raw = storage.getItem(ledgerKey(specId))
    return isPromiseLike(raw) ? undefined : parseLedgerJson(raw)
  } catch {
    return undefined
  }
}

export async function readBulkLedgerAsync(
  specId: string,
  env: StackRuntimeEnv = DEFAULT_ENV,
): Promise<BulkLedgerRecord | undefined> {
  const storage = env.storage()
  if (storage === undefined) {
    return undefined
  }
  try {
    return parseLedgerJson(await storage.getItem(ledgerKey(specId)))
  } catch {
    return undefined
  }
}

function mutationKey(specId: string): string {
  return `${MUTATION_CHECKPOINT_PREFIX}${specId}`
}

export function writeMutationCheckpoint(
  record: MutationCheckpoint,
  env: StackRuntimeEnv = DEFAULT_ENV,
): void {
  const storage = env.storage()
  if (storage === undefined) {
    return
  }
  try {
    ignoreAsyncError(
      storage.setItem(mutationKey(record.specId), encodeMutationCheckpointAsJournal(record)),
    )
  } catch {
    // Storage quota failures must never block an active JDE request.
  }
}

function checkpointPayloadOf(record: MutationCheckpoint) {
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
    ...(record.ownerIdentity !== undefined ? { ownerIdentity: record.ownerIdentity } : {}),
  }
}

async function claimCheckpointInJournalStore(
  store: JournalStore,
  scopeKey: string,
  record: MutationCheckpoint,
) {
  const rev = `mc-${record.updatedAt}`
  return store.claim({
    scopeKey,
    attemptId: rev,
    nextRevision: `${rev}-1`,
    payload: checkpointPayloadOf(record),
    stepIndex: 0,
    steps: [],
    message: record.message,
    nowMs: record.updatedAt,
  })
}

async function writeMutationCheckpointToJournalStore(
  store: JournalStore,
  record: MutationCheckpoint,
): Promise<void> {
  const scopeKey = mutationCheckpointScopeKey(record.specId)
  const existing = await store.read(scopeKey)
  if (record.status === 'in-flight') {
    if (existing !== null && isBlockingStatus(existing.status)) {
      throw new AttemptConflictError(
        'Cannot claim a new mutation checkpoint while an unresolved checkpoint exists.',
        { scopeKey, existingAttemptId: existing.attemptId },
      )
    }
    if (existing !== null) {
      await store.clear(scopeKey, existing.revision)
    }
    await claimCheckpointInJournalStore(store, scopeKey, record)
    return
  }

  // Settling a dispatched mutation to `unknown`: preserve existing attempt & revision check.
  if (existing !== null && existing.status === 'pending') {
    await store.settle({
      scopeKey,
      attemptId: existing.attemptId,
      expectedRevision: existing.revision,
      nextRevision: `${existing.attemptId}-uncertain-${record.updatedAt}`,
      status: 'uncertain',
      message: record.message,
      nowMs: record.updatedAt,
    })
    return
  }
  if (existing !== null && isBlockingStatus(existing.status)) {
    return
  }
  if (existing !== null) {
    await store.clear(scopeKey, existing.revision)
  }
  const claimed = await claimCheckpointInJournalStore(store, scopeKey, record)
  await store.settle({
    scopeKey,
    attemptId: claimed.attemptId,
    expectedRevision: claimed.revision,
    nextRevision: `${claimed.attemptId}-2`,
    status: 'uncertain',
    message: record.message,
    nowMs: record.updatedAt,
  })
}

export async function writeMutationCheckpointAsync(
  record: MutationCheckpoint,
  env: StackRuntimeEnv = DEFAULT_ENV,
): Promise<void> {
  if (env.journalStore !== undefined) {
    await writeMutationCheckpointToJournalStore(env.journalStore, record)
    return
  }
  const storage = env.storage()
  const scopeKey = mutationKey(record.specId)
  if (storage === undefined) {
    throw new CheckpointWriteError(
      'Durable checkpoint storage is unavailable; update blocked before sending.',
      { scopeKey },
    )
  }
  try {
    await storage.setItem(scopeKey, encodeMutationCheckpointAsJournal(record))
  } catch (cause: unknown) {
    throw new CheckpointWriteError(
      'Failed to persist mutation checkpoint before sending update to JD Edwards.',
      { scopeKey, cause },
    )
  }
}

export function clearMutationCheckpoint(specId: string, env: StackRuntimeEnv = DEFAULT_ENV): void {
  const storage = env.storage()
  if (storage === undefined) {
    return
  }
  try {
    ignoreAsyncError(storage.removeItem(mutationKey(specId)))
  } catch {
    // Ignore storage cleanup errors.
  }
}

export async function clearMutationCheckpointAsync(
  specId: string,
  env: StackRuntimeEnv = DEFAULT_ENV,
): Promise<void> {
  if (env.journalStore !== undefined) {
    try {
      const scopeKey = mutationCheckpointScopeKey(specId)
      const existing = await env.journalStore.read(scopeKey)
      if (existing !== null) {
        await env.journalStore.clear(scopeKey, existing.revision)
      }
    } catch {
      // Ignore storage cleanup errors.
    }
  }
  const storage = env.storage()
  if (storage === undefined) {
    return
  }
  try {
    await storage.removeItem(mutationKey(specId))
  } catch {
    // Ignore storage cleanup errors.
  }
}

function parseMutationCheckpointJson(
  specId: string,
  raw: string | null,
): MutationCheckpoint | undefined {
  const journal = decodeMutationCheckpointJournal(mutationKey(specId), raw)
  return journalRecordToMutationCheckpoint(specId, journal)
}

export function readMutationCheckpoint(
  specId: string,
  env: StackRuntimeEnv = DEFAULT_ENV,
): MutationCheckpoint | undefined {
  const storage = env.storage()
  if (storage === undefined) {
    return undefined
  }
  try {
    const raw = storage.getItem(mutationKey(specId))
    return isPromiseLike(raw) ? undefined : parseMutationCheckpointJson(specId, raw)
  } catch {
    return undefined
  }
}

export async function readMutationCheckpointAsync(
  specId: string,
  env: StackRuntimeEnv = DEFAULT_ENV,
): Promise<MutationCheckpoint | undefined> {
  const store = createStackMutationJournalStore(env)
  try {
    const record = await store.read(mutationCheckpointScopeKey(specId))
    const found = journalRecordToMutationCheckpoint(
      specId,
      record as Parameters<typeof journalRecordToMutationCheckpoint>[1],
    )
    if (found !== undefined) {
      return found
    }
  } catch {
    // Fall through to legacy v0.1.0 storage read fallback when journal store is empty/unavailable.
  }
  if (env.journalStore !== undefined) {
    const storage = env.storage()
    if (storage !== undefined) {
      try {
        const raw = await storage.getItem(mutationKey(specId))
        return parseMutationCheckpointJson(specId, raw)
      } catch {
        return undefined
      }
    }
  }
  return undefined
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
