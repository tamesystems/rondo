import {
  AttemptConflictError,
  attestAttempt,
  type JournalRecord,
  type JournalRecordStatus,
  type JournalStore,
  type KeyValueMutationOptions,
} from '@tamesystems/durable-effects'
import { describeError } from '@tamesystems/rondo-host'

import type { StackBlobStore } from './blob-store.ts'
import type { JdeOutcomeStatus } from './classify.ts'
import type { DurableWriteIntent } from './durable-write-capability.ts'
import {
  verifySessionExecutionEnvelope,
  type SessionExecutionEnvelope,
} from './execution-envelope.ts'
import type { StackTagBridge } from './ignition-tags.ts'
import type { LabelPrinterDriver } from './label-print.ts'
import {
  decodeBulkLedgerJournal,
  decodeMutationCheckpointJournal,
  ensureLegacyScopeMigrated,
  legacyBulkLedgerScopeKey,
  legacyMutationCheckpointScopeKey,
  readSyncBlockingCompatibility,
} from './legacy-migration.ts'
import {
  bulkLedgerScopeKey,
  createBrowserJournalStore,
  createStackMutationJournalStore,
  createUniqueToken,
  effectScopeSpecId,
  journalRecordToBulkLedger,
  journalRecordToMutationCheckpoint,
  mutationCheckpointScopeKey,
  type BulkLedgerPayload,
  type MutationCheckpointPayload,
} from './mutation-checkpoint-journal.ts'
import type { EffectScopeInput } from './scope-key.ts'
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

/** Optional write/delete modifiers (including explicit server lock fence) passed to `StackStorage`. */
export type StackStorageMutationOptions = KeyValueMutationOptions

/** Sync or async key-value storage (`sessionStorage` on web; SQLite/MMKV on Android). */
export interface StackStorage {
  getItem(key: string): string | null | Promise<string | null>
  setItem(key: string, value: string, options?: StackStorageMutationOptions): void | Promise<void>
  removeItem(key: string, options?: StackStorageMutationOptions): void | Promise<void>
  keys?(): readonly string[] | Promise<readonly string[]>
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
  /**
   * Optional host-provided target identity (e.g., Ignition connection profile or AIS endpoint)
   * bound into `SessionExecutionEnvelope` so profile switches with matching user/env never collide.
   */
  readonly targetIdentity?: string | undefined
}

export interface BulkLedgerRecord {
  readonly schemaVersion?: number | undefined
  readonly ownerId: string
  /** Canonical durable journal scope key owning this bulk ledger. */
  readonly scopeKey?: string | undefined
  /** Collision-resistant attempt ID bound to the claimed durable record. */
  readonly attemptId?: string | undefined
  /** Compare-and-swap revision token required to settle, reconcile, or clear this ledger. */
  readonly revision?: string | undefined
  /** True when this blocking ledger originated from a quarantined corrupt journal record. */
  readonly quarantined?: boolean | undefined
  /** True when this blocking ledger originated from a legacy v0.1.0 count-only record lacking frozen row inputs. */
  readonly legacyCountOnly?: boolean | undefined
  readonly executionEnvelope?: SessionExecutionEnvelope | undefined
  readonly specId: string
  readonly branchPlant?: string | undefined
  readonly label: string
  readonly bindingKey?: string | undefined
  readonly orchestration?: string | undefined
  /** Zero-based index of the frozen row currently claimed or unconfirmed. */
  readonly rowIndex?: number | undefined
  /** Stable business row identity key computed via `identity-key.ts`. */
  readonly rowKey?: string | undefined
  readonly inputsSummary?: string | undefined
  readonly resolvedInputs?: Readonly<Record<string, unknown>> | undefined
  readonly intent?: DurableWriteIntent | undefined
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
  readonly schemaVersion?: number | undefined
  readonly specId: string
  readonly branchPlant?: string | undefined
  /** Canonical durable journal scope key owning this checkpoint. */
  readonly scopeKey?: string | undefined
  /** Collision-resistant attempt ID bound to the claimed durable record. */
  readonly attemptId?: string | undefined
  /** Compare-and-swap revision token required to settle, reconcile, or clear this checkpoint. */
  readonly revision?: string | undefined
  /** True when this blocking checkpoint originated from a quarantined corrupt journal record. */
  readonly quarantined?: boolean | undefined
  readonly executionEnvelope?: SessionExecutionEnvelope | undefined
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
  /** Frozen canonical `DurableWriteIntent` captured BEFORE dispatch. */
  readonly intent?: DurableWriteIntent | undefined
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
    keys: () => Array.from(data.keys()),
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

function bulkLockName(scope: EffectScopeInput): string {
  const specId = effectScopeSpecId(scope)
  return specId !== '' ? `${LOCK_PREFIX}${bulkLedgerScopeKey(scope)}` : LOCK_PREFIX
}

/** Ensures only one tab or frame runs a bulk batch for the same Stack at a time. */
export async function holdStackBulkLock<T>(
  scope: EffectScopeInput,
  task: () => Promise<T>,
  env: StackRuntimeEnv = DEFAULT_ENV,
): Promise<BulkLockResult<T>> {
  const granted = async () => ({ kind: 'finished' as const, value: await task() })
  const locks = env.locks()
  if (locks === undefined) {
    return granted()
  }
  const result = await requestLock(bulkLockName(scope), locks, env, granted)
  return result === 'busy' ? { kind: 'busy' } : result
}

/** Reads while no bulk batch is holding the lock; returns undefined if another tab is active. */
export async function readWhileBulkIdle<T>(
  scope: EffectScopeInput,
  read: () => T | Promise<T>,
  env: StackRuntimeEnv = DEFAULT_ENV,
): Promise<T | undefined> {
  const locks = env.locks()
  if (locks === undefined) {
    return read()
  }
  try {
    const result = await requestLock(bulkLockName(scope), locks, env, async () => ({
      value: await read(),
    }))
    return result === 'busy' ? undefined : result.value
  } catch (error: unknown) {
    console.error('E1 Stacks: bulk lock check failed.', describeError(error))
    return undefined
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

/** Returns a stable token key binding UI bulk attestation strictly to `(scopeKey, attemptId, revision)`. */
export function bulkLedgerTokenKey(ledger: BulkLedgerRecord): string | undefined {
  const token = bulkLedgerTokenOf(ledger)
  return token !== undefined
    ? `${token.scopeKey}\0${token.attemptId}\0${token.revision}`
    : undefined
}

/**
 * Explicit operator attestation verdict required to resolve an unresolved bulk ledger:
 * - `'confirmed'`: Operator verified the frozen bulk row committed in JD Edwards.
 * - `'absent'`: Operator verified the frozen bulk row did NOT commit in JD Edwards.
 * - `'manual-legacy-ack'`: Explicit manual recovery path allowed ONLY for legacy v0.1.0 count-only
 *   bulk ledgers that predate frozen row inputs / `DurableWriteIntent`.
 */
export type BulkRecoveryVerdict =
  | 'confirmed'
  | 'absent'
  | 'manual-legacy-ack'
  | 'discard-quarantined'

export interface ResolveBulkLedgerOptions {
  readonly ledger: BulkLedgerRecord
  readonly verdict: BulkRecoveryVerdict
  readonly currentEnvelope?: SessionExecutionEnvelope | undefined
  readonly expectedEnvelope?: SessionExecutionEnvelope | undefined
  readonly message?: string | undefined
  readonly env?: StackRuntimeEnv | undefined
}

function assertReconcileEnvelopesMatch(options: {
  readonly scopeKey: string
  readonly attemptId: string
  readonly revision: string
  readonly persistedEnvelope: SessionExecutionEnvelope | undefined
  readonly recordSchemaVersion?: number | undefined
  readonly currentEnvelope: SessionExecutionEnvelope | undefined
  readonly expectedEnvelope: SessionExecutionEnvelope | undefined
  readonly skipPersistedCheck: boolean
  readonly noun: string
}): void {
  if (options.currentEnvelope === undefined) {
    return
  }
  if (options.expectedEnvelope !== undefined) {
    const expectedCheck = verifySessionExecutionEnvelope({
      persisted: options.expectedEnvelope,
      currentEnvelope: options.currentEnvelope,
      noun: options.noun,
    })
    if (!expectedCheck.ok) {
      throw new AttemptConflictError(expectedCheck.message, {
        scopeKey: options.scopeKey,
        existingAttemptId: options.attemptId,
        actualRevision: options.revision,
      })
    }
  }
  if (options.skipPersistedCheck) {
    return
  }
  const persistedCheck = verifySessionExecutionEnvelope({
    persisted: options.persistedEnvelope,
    recordSchemaVersion: options.recordSchemaVersion,
    currentEnvelope: options.currentEnvelope,
    noun: options.noun,
  })
  if (!persistedCheck.ok) {
    throw new AttemptConflictError(persistedCheck.message, {
      scopeKey: options.scopeKey,
      existingAttemptId: options.attemptId,
      actualRevision: options.revision,
    })
  }
}

function isLegacyCountOnlyBulkLedger(ledger: BulkLedgerRecord): boolean {
  return (
    ledger.legacyCountOnly === true ||
    (ledger.intent === undefined &&
      ledger.resolvedInputs === undefined &&
      ledger.rowKey === undefined)
  )
}

function resolveBulkAttestVerdict(
  isQuarantined: boolean,
  verdict: BulkRecoveryVerdict,
): 'confirmed' | 'absent' | 'discard-quarantined' {
  if (isQuarantined || verdict === 'discard-quarantined') {
    return 'discard-quarantined'
  }
  if (verdict === 'manual-legacy-ack') {
    return 'absent'
  }
  return verdict
}

function defaultBulkAttestMessage(verdict: BulkRecoveryVerdict): string {
  if (verdict === 'confirmed') {
    return 'Operator confirmed bulk row in JD Edwards.'
  }
  if (verdict === 'manual-legacy-ack') {
    return 'Operator completed manual recovery for legacy count-only bulk record.'
  }
  if (verdict === 'discard-quarantined') {
    return 'Operator discarded corrupt bulk ledger record after verifying JD Edwards.'
  }
  return 'Operator verified bulk row absent in JD Edwards.'
}

/**
 * Resolves an unresolved or quarantined `BulkLedgerRecord` strictly bound to its immutable
 * `(scopeKey, attemptId, revision)` claim token via `@tamesystems/durable-effects` `attestAttempt`.
 * Requires an explicit operator verdict (`'confirmed' | 'absent'`, or `'manual-legacy-ack'` strictly
 * for legacy count-only bulk ledgers) — never defaults to `'absent'`.
 */
const VALID_BULK_VERDICTS: ReadonlySet<string> = new Set([
  'confirmed',
  'absent',
  'manual-legacy-ack',
  'discard-quarantined',
])

function assertValidBulkVerdict(
  ledger: BulkLedgerRecord,
  token: MutationCheckpointToken,
  verdict: BulkRecoveryVerdict,
): { readonly isQuarantined: boolean; readonly allowMissingLegacyEnvelope: boolean } {
  if (!VALID_BULK_VERDICTS.has(verdict)) {
    throw new AttemptConflictError(
      'Cannot resolve bulk ledger without an explicit operator verdict ("confirmed", "absent", "manual-legacy-ack", or "discard-quarantined").',
      {
        scopeKey: token.scopeKey,
        existingAttemptId: token.attemptId,
        actualRevision: token.revision,
      },
    )
  }
  const isQuarantined = ledger.status === 'quarantined' || ledger.quarantined === true
  if (!isQuarantined && verdict === 'discard-quarantined') {
    throw new AttemptConflictError(
      'Discard-quarantined verdict is only permitted for corrupt/quarantined bulk ledgers.',
      {
        scopeKey: token.scopeKey,
        existingAttemptId: token.attemptId,
        actualRevision: token.revision,
      },
    )
  }
  const isLegacy = isLegacyCountOnlyBulkLedger(ledger)
  if (!isQuarantined && verdict === 'manual-legacy-ack' && !isLegacy) {
    throw new AttemptConflictError(
      'Manual legacy recovery is only permitted for legacy count-only bulk records; attest "confirmed" or "absent" against the frozen row inputs.',
      {
        scopeKey: token.scopeKey,
        existingAttemptId: token.attemptId,
        actualRevision: token.revision,
      },
    )
  }
  return {
    isQuarantined,
    allowMissingLegacyEnvelope:
      verdict === 'manual-legacy-ack' && isLegacy && ledger.executionEnvelope === undefined,
  }
}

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
        scopeKey:
          options.ledger.scopeKey ??
          bulkLedgerScopeKey({
            stackId: options.ledger.specId,
            branchPlant: options.ledger.branchPlant,
          }),
      },
    )
  }
  const { isQuarantined, allowMissingLegacyEnvelope } = assertValidBulkVerdict(
    options.ledger,
    token,
    options.verdict,
  )
  assertReconcileEnvelopesMatch({
    scopeKey: token.scopeKey,
    attemptId: token.attemptId,
    revision: token.revision,
    persistedEnvelope: options.ledger.executionEnvelope,
    recordSchemaVersion: options.ledger.schemaVersion,
    currentEnvelope: options.currentEnvelope,
    expectedEnvelope: options.expectedEnvelope,
    skipPersistedCheck: isQuarantined || allowMissingLegacyEnvelope,
    noun: 'bulk reconciliation',
  })
  const store = createStackMutationJournalStore(env)
  const attested = await attestAttempt<BulkLedgerPayload, unknown>({
    store,
    token,
    verdict: resolveBulkAttestVerdict(isQuarantined, options.verdict),
    message: options.message ?? defaultBulkAttestMessage(options.verdict),
    allowBestEffortMutations: env.mutationDurability === 'accept-best-effort',
    clock: env.now,
    createId: () => createUniqueToken('bl-rev'),
  })
  return { resolved: true, record: attested.record }
}

/**
 * Reads a synchronously persisted bulk ledger from `env.storage()` when no async `JournalStore`
 * is configured. Propagates storage read errors instead of failing open.
 */
export function readBulkLedger(
  scope: EffectScopeInput,
  env: StackRuntimeEnv = DEFAULT_ENV,
): BulkLedgerRecord | undefined {
  const specId = effectScopeSpecId(scope)
  if (specId === '' || env.journalStore !== undefined) {
    return undefined
  }
  const storage = env.storage()
  if (storage === undefined) {
    return undefined
  }
  const inspected = readSyncBlockingCompatibility<BulkLedgerPayload>({
    storage,
    v2Key: bulkLedgerScopeKey(scope),
    legacyKey: legacyBulkLedgerScopeKey(scope),
    decode: decodeBulkLedgerJournal,
    subjectLabel: 'blocking bulk ledgers',
  })
  return inspected.kind === 'ready'
    ? journalRecordToBulkLedger(specId, inspected.record)
    : undefined
}

/**
 * Reads the persisted bulk ledger through the unified `JournalStore` authority after ensuring
 * one-shot legacy scope migration has run. Propagates storage read errors instead of failing open.
 */
export async function readBulkLedgerAsync(
  scope: EffectScopeInput,
  env: StackRuntimeEnv = DEFAULT_ENV,
): Promise<BulkLedgerRecord | undefined> {
  const specId = effectScopeSpecId(scope)
  if (specId === '') {
    return undefined
  }
  const store = createStackMutationJournalStore(env)
  const migration = await ensureLegacyScopeMigrated(scope, env, store)
  if (migration.bulkConflict !== undefined) {
    return journalRecordToBulkLedger(specId, migration.bulkConflict)
  }
  const record = await store.read<BulkLedgerPayload, undefined>(bulkLedgerScopeKey(scope))
  return journalRecordToBulkLedger(specId, record)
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

export type MutationReconcileVerdict =
  | 'confirmed'
  | 'absent'
  | 'manual-legacy-ack'
  | 'discard-quarantined'

export interface ResolveMutationCheckpointOptions {
  readonly checkpoint: MutationCheckpoint
  readonly verdict: MutationReconcileVerdict
  readonly currentEnvelope?: SessionExecutionEnvelope | undefined
  readonly expectedEnvelope?: SessionExecutionEnvelope | undefined
  readonly evidence?: unknown
  readonly message?: string | undefined
  readonly env?: StackRuntimeEnv | undefined
}

function isLegacyV1MutationCheckpoint(checkpoint: MutationCheckpoint): boolean {
  return checkpoint.schemaVersion === 1 && checkpoint.executionEnvelope === undefined
}

function resolveCheckpointAttestVerdict(
  isQuarantined: boolean,
  verdict: MutationReconcileVerdict,
): 'confirmed' | 'absent' | 'discard-quarantined' {
  if (isQuarantined || verdict === 'discard-quarantined') {
    return 'discard-quarantined'
  }
  if (verdict === 'manual-legacy-ack') {
    return 'absent'
  }
  return verdict
}

/**
 * Resolves an unresolved or quarantined `MutationCheckpoint` strictly bound to its immutable
 * `(scopeKey, attemptId, revision)` claim token via `@tamesystems/durable-effects` `attestAttempt`.
 * Requires an explicit operator verdict and verifies `SessionExecutionEnvelope` at durable commit.
 * Throws `AttemptConflictError` if the token/verdict/envelope is missing, stale, or still actively dispatching.
 */
function assertValidCheckpointVerdict(
  checkpoint: MutationCheckpoint,
  token: MutationCheckpointToken,
  verdict: MutationReconcileVerdict,
): { readonly isQuarantined: boolean; readonly allowMissingLegacyEnvelope: boolean } {
  if (
    verdict !== 'confirmed' &&
    verdict !== 'absent' &&
    verdict !== 'manual-legacy-ack' &&
    verdict !== 'discard-quarantined'
  ) {
    throw new AttemptConflictError(
      'Cannot resolve mutation checkpoint without an explicit operator verdict ("confirmed", "absent", "manual-legacy-ack", or "discard-quarantined").',
      {
        scopeKey: token.scopeKey,
        existingAttemptId: token.attemptId,
        actualRevision: token.revision,
      },
    )
  }
  const isQuarantined = checkpoint.status === 'quarantined' || checkpoint.quarantined === true
  if (!isQuarantined && verdict === 'discard-quarantined') {
    throw new AttemptConflictError(
      'Discard-quarantined verdict is only permitted for corrupt/quarantined mutation checkpoints.',
      {
        scopeKey: token.scopeKey,
        existingAttemptId: token.attemptId,
        actualRevision: token.revision,
      },
    )
  }
  const isLegacyV1 = isLegacyV1MutationCheckpoint(checkpoint)
  if (!isQuarantined && verdict === 'manual-legacy-ack' && !isLegacyV1) {
    throw new AttemptConflictError(
      'Manual legacy recovery is only permitted for legacy v1 checkpoints lacking an execution envelope; attest "confirmed" or "absent" against the active session envelope.',
      {
        scopeKey: token.scopeKey,
        existingAttemptId: token.attemptId,
        actualRevision: token.revision,
      },
    )
  }
  return {
    isQuarantined,
    allowMissingLegacyEnvelope: verdict === 'manual-legacy-ack' && isLegacyV1,
  }
}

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
          options.checkpoint.scopeKey ??
          mutationCheckpointScopeKey({
            stackId: options.checkpoint.specId,
            branchPlant: options.checkpoint.branchPlant,
          }),
      },
    )
  }
  const { isQuarantined, allowMissingLegacyEnvelope } = assertValidCheckpointVerdict(
    options.checkpoint,
    token,
    options.verdict,
  )
  assertReconcileEnvelopesMatch({
    scopeKey: token.scopeKey,
    attemptId: token.attemptId,
    revision: token.revision,
    persistedEnvelope: options.checkpoint.executionEnvelope,
    recordSchemaVersion: options.checkpoint.schemaVersion,
    currentEnvelope: options.currentEnvelope,
    expectedEnvelope: options.expectedEnvelope,
    skipPersistedCheck: isQuarantined || allowMissingLegacyEnvelope,
    noun: 'mutation reconciliation',
  })
  const store = createStackMutationJournalStore(env)
  const attestVerdict = resolveCheckpointAttestVerdict(isQuarantined, options.verdict)
  const attested = await attestAttempt<MutationCheckpointPayload, unknown>({
    store,
    token,
    verdict: attestVerdict,
    evidence: options.evidence,
    message:
      options.message ??
      (options.verdict === 'manual-legacy-ack'
        ? 'Operator completed manual recovery for legacy v1 checkpoint.'
        : undefined),
    allowBestEffortMutations: env.mutationDurability === 'accept-best-effort',
    clock: env.now,
    createId: () => createUniqueToken('rev'),
  })
  return { resolved: true, record: attested.record }
}

export type SyncMutationCheckpointInspection =
  | { readonly kind: 'ready'; readonly checkpoint: MutationCheckpoint | undefined }
  | { readonly kind: 'async' }

/**
 * Synchronously inspects `env.storage()` when no async `JournalStore` is configured, including
 * read-only legacy key lookup (failing closed if both current and legacy keys are blocking).
 * Propagates storage read exceptions instead of swallowing them as `undefined`.
 */
export function inspectMutationCheckpointSync(
  scope: EffectScopeInput,
  env: StackRuntimeEnv = DEFAULT_ENV,
): SyncMutationCheckpointInspection {
  const specId = effectScopeSpecId(scope)
  if (specId === '') {
    return { kind: 'ready', checkpoint: undefined }
  }
  if (env.journalStore !== undefined) {
    return { kind: 'async' }
  }
  const storage = env.storage()
  if (storage === undefined) {
    return { kind: 'ready', checkpoint: undefined }
  }
  const inspected = readSyncBlockingCompatibility<MutationCheckpointPayload>({
    storage,
    v2Key: mutationCheckpointScopeKey(scope),
    legacyKey: legacyMutationCheckpointScopeKey(scope),
    decode: decodeMutationCheckpointJournal,
    subjectLabel: 'blocking checkpoints',
  })
  if (inspected.kind === 'async') {
    return { kind: 'async' }
  }
  return { kind: 'ready', checkpoint: journalRecordToMutationCheckpoint(specId, inspected.record) }
}

/**
 * Reads a synchronously persisted mutation checkpoint. Returns `undefined` only when storage is
 * empty, absent, or asynchronous; storage read errors propagate instead of failing open.
 */
export function readMutationCheckpoint(
  scope: EffectScopeInput,
  env: StackRuntimeEnv = DEFAULT_ENV,
): MutationCheckpoint | undefined {
  const inspected = inspectMutationCheckpointSync(scope, env)
  return inspected.kind === 'ready' ? inspected.checkpoint : undefined
}

/**
 * Reads the persisted mutation checkpoint through the unified `JournalStore` authority after
 * ensuring one-shot legacy scope migration has run. Propagates storage read errors rather than
 * swallowing them as `undefined`.
 */
export async function readMutationCheckpointAsync(
  scope: EffectScopeInput,
  env: StackRuntimeEnv = DEFAULT_ENV,
): Promise<MutationCheckpoint | undefined> {
  const specId = effectScopeSpecId(scope)
  if (specId === '') {
    return undefined
  }
  const store = createStackMutationJournalStore(env)
  const migration = await ensureLegacyScopeMigrated(scope, env, store)
  if (migration.checkpointConflict !== undefined) {
    return journalRecordToMutationCheckpoint(specId, migration.checkpointConflict)
  }
  const record = await store.read<MutationCheckpointPayload, undefined>(
    mutationCheckpointScopeKey(scope),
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
