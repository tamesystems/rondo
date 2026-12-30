import {
  AttemptConflictError,
  attestAttempt,
  decodeJournalRecord,
  type JournalRecord,
  type JournalRecordStatus,
  type JournalStore,
  type KeyValueMutationOptions,
} from '@tamesystems/durable-effects'
import { JdeConfigurationError } from '@tamesystems/jde-wire'
import { describeError } from '@tamesystems/rondo-host'

import type { StackBlobStore } from './blob-store.ts'
import type { JdeOutcomeStatus } from './classify.ts'
import type { DurableWriteIntent } from './durable-write-capability.ts'
import { assertRealmPermitsEffect, formatRehearsalBlockedMessage } from './effect-realm.ts'
import {
  verifySessionExecutionEnvelope,
  type SessionExecutionEnvelope,
} from './execution-envelope.ts'
import type { StackTagBridge } from './ignition-tags.ts'
import type { LabelPrinterDriver } from './label-print.ts'
import {
  bulkLedgerScopeKey,
  createBrowserJournalStore,
  createStackMutationJournalStore,
  createUniqueToken,
  effectScopeSpecId,
  extractDestinationFromScopeKey,
  journalRecordToBulkLedger,
  journalRecordToMutationCheckpoint,
  matchesDestinationIdentity,
  mutationCheckpointScopeKey,
  tagWriteScopePrefix,
  type BulkLedgerPayload,
  type MutationCheckpointPayload,
} from './mutation-checkpoint-journal.ts'
import { effectScopePrefix, type EffectScopeInput } from './scope-key.ts'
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

export type StackEffectMode = 'live' | 'preview' | 'simulation' | 'design' | 'read-only' | 'demo'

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
   * Optional host-specific operator explanation used when `DurabilityPolicyError` blocks a
   * mutation before dispatch. Falls back to the durable-effects error message when omitted.
   */
  readonly durabilityPolicyMessage?: string | undefined
  /**
   * Optional host-provided target identity (e.g., Ignition connection profile or AIS endpoint)
   * bound into `SessionExecutionEnvelope` so profile switches with matching user/env never collide.
   */
  readonly targetIdentity?: string | undefined
  /**
   * Required execution mode (R10.2/R10.3). Restricted modes (`preview`, `simulation`, `design`,
   * `read-only`, `demo`) refuse physical effects such as label printing with zero transport calls.
   */
  readonly effectMode: StackEffectMode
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

export function browserSessionStorage(): StackStorage | undefined {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : undefined
  } catch {
    return undefined
  }
}

const STACK_EFFECT_MODES: readonly StackEffectMode[] = [
  'live',
  'preview',
  'simulation',
  'design',
  'read-only',
  'demo',
]

function isStackEffectMode(value: unknown): value is StackEffectMode {
  return typeof value === 'string' && (STACK_EFFECT_MODES as readonly string[]).includes(value)
}

/**
 * Requires an explicit, valid `StackRuntimeEnv.effectMode` before dispatching any effect (R10.2/R10.3).
 * Throws a typed `JdeConfigurationError` rather than silently defaulting to live.
 */
export function requireStackEffectMode(env: StackRuntimeEnv): StackEffectMode {
  const mode: unknown = env.effectMode
  if (!isStackEffectMode(mode)) {
    throw new JdeConfigurationError(
      'StackRuntimeEnv.effectMode is required and must be "live", "preview", "simulation", "design", "read-only", or "demo"; refusing effects from an unconfigured host runtime environment.',
    )
  }
  return mode
}

/** True for host modes that must block every state-changing effect against live transports. */
export function isWriteBlockedEffectMode(mode: StackEffectMode, offlineMock = false): boolean {
  if (mode === 'live') {
    return false
  }
  return !(mode === 'simulation' && offlineMock === true)
}

/** Operator-facing explanation when a write effect is refused by the active `StackEffectMode`. */
export function formatWriteBlockedMessage(
  mode: StackEffectMode,
  label: string,
  hostPolicyMessage?: string,
): string {
  if (mode === 'live') {
    return `"${label}" is permitted in Live mode.`
  }
  return formatRehearsalBlockedMessage(mode, label, hostPolicyMessage)
}

/**
 * Capability-layer `effectMode` guard enforced before any durable write claim or transport handoff
 * (R10.2 / GC-10.1 / M5). Physical label printing requires `'live'`; all non-live modes fail
 * closed against live transports with `dispatch: 'not-sent'`.
 */
export function assertWritePermittedEffectMode(
  mode: StackEffectMode,
  intentKind: DurableWriteIntent['kind'],
  label: string,
  hostPolicyMessage?: string,
  offlineMock = false,
): void {
  assertRealmPermitsEffect({
    mode,
    intentKind,
    label,
    hostPolicyMessage,
    offlineMock,
  })
}

/** Creates a browser-backed runtime environment with a distinct frame owner ID and explicit effect mode. */
export function defaultStackRuntimeEnv(
  ownerId: string | undefined,
  effectMode: StackEffectMode,
): StackRuntimeEnv {
  nextOwnerSeq += 1
  const journalStore = createBrowserJournalStore()
  return {
    ownerId: ownerId ?? `frame-${nextOwnerSeq}`,
    now: () => Date.now(),
    locks: browserLockManager,
    storage: browserSessionStorage,
    ...(journalStore !== undefined ? { journalStore } : {}),
    effectMode,
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (handle) => globalThis.clearTimeout(handle),
  }
}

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
  env: StackRuntimeEnv,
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
  env: StackRuntimeEnv,
): Promise<T | undefined> {
  const locks = env.locks()
  if (locks === undefined) {
    return read()
  }
  let readThrew = false
  let readError: unknown
  try {
    const result = await requestLock(bulkLockName(scope), locks, env, async () => {
      try {
        return { value: await read() }
      } catch (err: unknown) {
        readThrew = true
        readError = err
        return { value: undefined as T }
      }
    })
    if (readThrew) {
      throw readError
    }
    return result === 'busy' ? undefined : result.value
  } catch (error: unknown) {
    if (readThrew) {
      throw error
    }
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
 */
export type BulkRecoveryVerdict = 'confirmed' | 'absent' | 'discard-quarantined'

export interface ResolveBulkLedgerOptions {
  readonly ledger: BulkLedgerRecord
  readonly verdict: BulkRecoveryVerdict
  readonly currentEnvelope: SessionExecutionEnvelope
  readonly expectedEnvelope?: SessionExecutionEnvelope | undefined
  readonly message?: string | undefined
  readonly env: StackRuntimeEnv
}

function assertReconcileEnvelopesMatch(options: {
  readonly scopeKey: string
  readonly attemptId: string
  readonly revision: string
  readonly persistedEnvelope: SessionExecutionEnvelope | undefined
  readonly currentEnvelope: SessionExecutionEnvelope | undefined
  readonly expectedEnvelope: SessionExecutionEnvelope | undefined
  readonly skipPersistedCheck: boolean
  readonly noun: string
}): void {
  if (options.currentEnvelope === undefined) {
    throw new TypeError('A current execution envelope is required for reconciliation.')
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

function resolveBulkAttestVerdict(
  isQuarantined: boolean,
  verdict: BulkRecoveryVerdict,
): 'confirmed' | 'absent' | 'discard-quarantined' {
  return isQuarantined || verdict === 'discard-quarantined' ? 'discard-quarantined' : verdict
}

function defaultBulkAttestMessage(verdict: BulkRecoveryVerdict): string {
  if (verdict === 'confirmed') {
    return 'Operator confirmed bulk row in JD Edwards.'
  }
  if (verdict === 'discard-quarantined') {
    return 'Operator discarded corrupt bulk ledger record after verifying JD Edwards.'
  }
  return 'Operator verified bulk row absent in JD Edwards.'
}

/**
 * Resolves an unresolved or quarantined `BulkLedgerRecord` strictly bound to its immutable
 * `(scopeKey, attemptId, revision)` claim token via `@tamesystems/durable-effects` `attestAttempt`.
 * Requires an explicit operator verdict — never defaults to `'absent'`.
 */
const VALID_BULK_VERDICTS: ReadonlySet<string> = new Set([
  'confirmed',
  'absent',
  'discard-quarantined',
])

function assertValidBulkVerdict(
  ledger: BulkLedgerRecord,
  token: MutationCheckpointToken,
  verdict: BulkRecoveryVerdict,
): boolean {
  if (!VALID_BULK_VERDICTS.has(verdict)) {
    throw new AttemptConflictError(
      'Cannot resolve bulk ledger without an explicit operator verdict ("confirmed", "absent", or "discard-quarantined").',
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
  return isQuarantined
}

export class WriterMayBeLiveError extends Error {
  readonly retryAfterMs: number

  constructor(retryAfterMs: number) {
    super(`The writer may still be live. Retry after ${new Date(retryAfterMs).toISOString()}.`)
    this.name = 'WriterMayBeLiveError'
    this.retryAfterMs = retryAfterMs
  }
}

type RecoveryResult<Payload> =
  | { readonly resolved: true; readonly record: JournalRecord<Payload, unknown> | null }
  | {
      readonly resolved: false
      readonly retryAfterMs: number
      readonly record: JournalRecord<Payload, unknown>
    }

export async function resolveBulkLedgerAsync(
  options: ResolveBulkLedgerOptions,
): Promise<RecoveryResult<BulkLedgerPayload>> {
  const { env } = options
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
  const isQuarantined = assertValidBulkVerdict(options.ledger, token, options.verdict)
  assertReconcileEnvelopesMatch({
    scopeKey: token.scopeKey,
    attemptId: token.attemptId,
    revision: token.revision,
    persistedEnvelope: options.ledger.executionEnvelope,
    currentEnvelope: options.currentEnvelope,
    expectedEnvelope: options.expectedEnvelope,
    skipPersistedCheck: isQuarantined,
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
  if (attested.verdict === 'retry-after') {
    return { resolved: false, retryAfterMs: attested.retryAfterMs, record: attested.record }
  }
  return { resolved: true, record: attested.record }
}

/**
 * Reads a synchronously persisted bulk ledger from `env.storage()` when no async `JournalStore`
 * is configured. Propagates storage read errors instead of failing open.
 */
export function readBulkLedger(
  scope: EffectScopeInput,
  env: StackRuntimeEnv,
): BulkLedgerRecord | undefined {
  const specId = effectScopeSpecId(scope)
  if (specId === '' || env.journalStore !== undefined) {
    return undefined
  }
  const storage = env.storage()
  if (storage === undefined) {
    return undefined
  }
  const key = bulkLedgerScopeKey(scope)
  const raw = storage.getItem(key)
  if (typeof raw !== 'string') {
    if (raw !== null) {
      raw.catch(() => undefined)
    }
    return undefined
  }
  return journalRecordToBulkLedger(
    specId,
    decodeJournalRecord<BulkLedgerPayload, undefined>(key, raw),
  )
}

function bulkLedgerMatchesDestination(
  ledger: BulkLedgerRecord,
  destination:
    | {
        readonly environment?: string | undefined
        readonly targetIdentity?: string | undefined
      }
    | undefined,
): boolean {
  if (destination === undefined) {
    return true
  }
  let recordDest:
    | { readonly environment?: string | undefined; readonly targetIdentity?: string | undefined }
    | undefined
  if (ledger.executionEnvelope !== undefined) {
    recordDest = {
      environment: ledger.executionEnvelope.environment,
      targetIdentity: ledger.executionEnvelope.targetIdentity,
    }
  } else if (ledger.scopeKey !== undefined) {
    recordDest = extractDestinationFromScopeKey(ledger.scopeKey)
  }
  if (recordDest === undefined) {
    return true
  }
  return matchesDestinationIdentity(destination, recordDest)
}

/**
 * Reads the persisted bulk ledger through the `JournalStore` authority. Propagates storage read
 * errors instead of failing open. When `destination` is provided, ledgers recorded for a different
 * `(environment, targetIdentity)` destination are isolated instead of blocking unrelated targets.
 */
export async function readBulkLedgerAsync(
  scope: EffectScopeInput,
  env: StackRuntimeEnv,
  destination?: {
    readonly environment?: string | undefined
    readonly targetIdentity?: string | undefined
  },
): Promise<BulkLedgerRecord | undefined> {
  const specId = effectScopeSpecId(scope)
  if (specId === '') {
    return undefined
  }
  const store = createStackMutationJournalStore(env)
  const exactRecord = await store.read<BulkLedgerPayload, undefined>(bulkLedgerScopeKey(scope))
  const candidates: JournalRecord<BulkLedgerPayload, undefined>[] = []
  if (exactRecord !== null) {
    candidates.push(exactRecord)
  }
  const prefix = effectScopePrefix('bulk-ledger', scope)
  if (prefix !== '') {
    const listed = await store.list<BulkLedgerPayload, undefined>(prefix)
    for (const rec of listed) {
      if (exactRecord === null || rec.scopeKey !== exactRecord.scopeKey) {
        candidates.push(rec)
      }
    }
  }
  for (const record of candidates) {
    const ledger = journalRecordToBulkLedger(specId, record)
    if (ledger !== undefined && bulkLedgerMatchesDestination(ledger, destination)) {
      return ledger
    }
  }
  return undefined
}

/** Extracts the immutable `(scopeKey, attemptId, revision)` claim token from a checkpoint. */
export function mutationCheckpointTokenOf(
  checkpoint: Pick<MutationCheckpoint, 'scopeKey' | 'attemptId' | 'revision'>,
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

export type MutationReconcileVerdict = 'confirmed' | 'absent' | 'discard-quarantined'

export interface ResolveMutationCheckpointOptions {
  readonly checkpoint: MutationCheckpoint
  readonly verdict: MutationReconcileVerdict
  readonly currentEnvelope: SessionExecutionEnvelope
  readonly expectedEnvelope?: SessionExecutionEnvelope | undefined
  readonly evidence?: unknown
  readonly message?: string | undefined
  readonly env: StackRuntimeEnv
}

function resolveCheckpointAttestVerdict(
  isQuarantined: boolean,
  verdict: MutationReconcileVerdict,
): 'confirmed' | 'absent' | 'discard-quarantined' {
  return isQuarantined || verdict === 'discard-quarantined' ? 'discard-quarantined' : verdict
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
): boolean {
  if (verdict !== 'confirmed' && verdict !== 'absent' && verdict !== 'discard-quarantined') {
    throw new AttemptConflictError(
      'Cannot resolve mutation checkpoint without an explicit operator verdict ("confirmed", "absent", or "discard-quarantined").',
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
  return isQuarantined
}

export async function resolveMutationCheckpointAsync(
  options: ResolveMutationCheckpointOptions,
): Promise<RecoveryResult<MutationCheckpointPayload>> {
  const { env } = options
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
  const isQuarantined = assertValidCheckpointVerdict(options.checkpoint, token, options.verdict)
  assertReconcileEnvelopesMatch({
    scopeKey: token.scopeKey,
    attemptId: token.attemptId,
    revision: token.revision,
    persistedEnvelope: options.checkpoint.executionEnvelope,
    currentEnvelope: options.currentEnvelope,
    expectedEnvelope: options.expectedEnvelope,
    skipPersistedCheck: isQuarantined,
    noun: 'mutation reconciliation',
  })
  const store = createStackMutationJournalStore(env)
  const attestVerdict = resolveCheckpointAttestVerdict(isQuarantined, options.verdict)
  const attested = await attestAttempt<MutationCheckpointPayload, unknown>({
    store,
    token,
    verdict: attestVerdict,
    evidence: options.evidence,
    message: options.message,
    allowBestEffortMutations: env.mutationDurability === 'accept-best-effort',
    clock: env.now,
    createId: () => createUniqueToken('rev'),
  })
  if (attested.verdict === 'retry-after') {
    return { resolved: false, retryAfterMs: attested.retryAfterMs, record: attested.record }
  }
  return { resolved: true, record: attested.record }
}

export type SyncMutationCheckpointInspection =
  | { readonly kind: 'ready'; readonly checkpoint: MutationCheckpoint | undefined }
  | { readonly kind: 'async' }

export interface CheckpointReadFilter {
  /** Restrict tag-write claims to this JDE environment (and host target identity). */
  readonly environment: string
  readonly targetIdentity: string
}

function tagCheckpointPrefix(scope: EffectScopeInput, filter?: CheckpointReadFilter): string {
  return filter !== undefined
    ? tagWriteScopePrefix(scope, filter.environment, filter.targetIdentity)
    : effectScopePrefix('tag-write', scope)
}

function compareCodePoints(left: string, right: string): number {
  if (left < right) {
    return -1
  }
  return left > right ? 1 : 0
}

function firstBlockingCheckpoint(
  checkpoints: readonly (MutationCheckpoint | undefined)[],
): MutationCheckpoint | undefined {
  return checkpoints
    .filter((item): item is MutationCheckpoint => item !== undefined)
    .sort(
      (a, b) => a.updatedAt - b.updatedAt || compareCodePoints(a.scopeKey ?? '', b.scopeKey ?? ''),
    )[0]
}

function inspectTagCheckpointsSync(
  scope: EffectScopeInput,
  specId: string,
  storage: NonNullable<ReturnType<StackRuntimeEnv['storage']>>,
  filter?: CheckpointReadFilter,
): SyncMutationCheckpointInspection {
  if (typeof storage.keys !== 'function') {
    return { kind: 'ready', checkpoint: undefined }
  }
  const rawKeys = storage.keys()
  if (!Array.isArray(rawKeys)) {
    const pendingKeys = rawKeys as Promise<readonly string[]>
    pendingKeys.catch(() => undefined)
    return { kind: 'async' }
  }
  const keys = rawKeys as readonly string[]
  const prefix = tagCheckpointPrefix(scope, filter)
  const matchingKeys = keys
    .filter((candidate: string) => candidate.startsWith(prefix))
    .sort(compareCodePoints)
  const checkpoints: (MutationCheckpoint | undefined)[] = []
  for (const key of matchingKeys) {
    const raw = storage.getItem(key)
    if (typeof raw !== 'string') {
      if (raw !== null) {
        raw.catch(() => undefined)
        return { kind: 'async' }
      }
      continue
    }
    checkpoints.push(
      journalRecordToMutationCheckpoint(
        specId,
        decodeJournalRecord<MutationCheckpointPayload, undefined>(key, raw),
      ),
    )
  }
  return { kind: 'ready', checkpoint: firstBlockingCheckpoint(checkpoints) }
}

/**
 * Synchronously inspects the current-format checkpoint in `env.storage()` when no async
 * `JournalStore` is configured. Propagates storage read exceptions instead of failing open.
 */
export function inspectMutationCheckpointSync(
  scope: EffectScopeInput,
  env: StackRuntimeEnv,
  filter?: CheckpointReadFilter,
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
  const key = mutationCheckpointScopeKey(scope)
  const raw = storage.getItem(key)
  if (typeof raw !== 'string') {
    if (raw !== null) {
      raw.catch(() => undefined)
      return { kind: 'async' }
    }
    return inspectTagCheckpointsSync(scope, specId, storage, filter)
  }
  const primary = journalRecordToMutationCheckpoint(
    specId,
    decodeJournalRecord<MutationCheckpointPayload, undefined>(key, raw),
  )
  if (primary !== undefined) {
    return { kind: 'ready', checkpoint: primary }
  }
  return inspectTagCheckpointsSync(scope, specId, storage, filter)
}

/**
 * Reads a synchronously persisted mutation checkpoint. Returns `undefined` only when storage is
 * empty, absent, or asynchronous; storage read errors propagate instead of failing open.
 */
export function readMutationCheckpoint(
  scope: EffectScopeInput,
  env: StackRuntimeEnv,
  filter?: CheckpointReadFilter,
): MutationCheckpoint | undefined {
  const inspected = inspectMutationCheckpointSync(scope, env, filter)
  return inspected.kind === 'ready' ? inspected.checkpoint : undefined
}

/**
 * Reads the persisted mutation checkpoint (or the earliest unresolved tag-write claim for the
 * active environment/target) through the `JournalStore` authority. Propagates storage read errors
 * rather than swallowing them as `undefined`.
 */
export async function readMutationCheckpointAsync(
  scope: EffectScopeInput,
  env: StackRuntimeEnv,
  filter?: CheckpointReadFilter,
): Promise<MutationCheckpoint | undefined> {
  const specId = effectScopeSpecId(scope)
  if (specId === '') {
    return undefined
  }
  const store = createStackMutationJournalStore(env)
  const record = await store.read<MutationCheckpointPayload, undefined>(
    mutationCheckpointScopeKey(scope),
  )
  const primary = journalRecordToMutationCheckpoint(specId, record)
  if (primary !== undefined) {
    return primary
  }
  const scopedMutationRecords = await store.list<MutationCheckpointPayload, undefined>(
    effectScopePrefix('mutation-checkpoint', scope),
  )
  const scopedPrimary = firstBlockingCheckpoint(
    scopedMutationRecords.map((item) => journalRecordToMutationCheckpoint(specId, item)),
  )
  if (scopedPrimary !== undefined) {
    return scopedPrimary
  }
  const tagRecords = await store.list<MutationCheckpointPayload, undefined>(
    tagCheckpointPrefix(scope, filter),
  )
  return firstBlockingCheckpoint(
    tagRecords.map((tagRecord) => journalRecordToMutationCheckpoint(specId, tagRecord)),
  )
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
