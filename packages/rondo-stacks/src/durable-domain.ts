import {
  attestAttempt,
  CheckpointWriteError,
  isBlockingStatus,
  reconcileAttempt,
  type JournalReader,
  type JournalRecord,
  type JournalStore,
} from '@tamesystems/durable-effects'

import type { StackRuntimeEnv } from './bulk-recovery.ts'
import { EXECUTION_ENVELOPE_SCHEMA_VERSION } from './execution-envelope.ts'
import type { BulkLedgerPayload, MutationCheckpointPayload } from './mutation-checkpoint-journal.ts'
import { resolveEffectScope, type EffectScopeInput } from './scope-key.ts'
import {
  listUnresolvedStudioClaims,
  reconcileStudioDurableClaim,
} from './studio-durable-journal.ts'

// GC-11.1 (SOL-04 / M2): Single-writer durable scope coordinator, versioned schema epoch
// upcasters, and unified post-reload Studio + Catalog recovery surface.

export const DURABLE_DOMAIN_SCHEMA_EPOCH = 2 as const
export const DURABLE_CURRENT_WRITER_PROTOCOL = 1 as const

export interface DurableDomainMeta {
  readonly schemaEpoch: number
  readonly minWriterProtocol: number
  readonly migratedAtMs?: number | undefined
}

const DOMAIN_LOCK_PREFIX = 'e1-stacks.domain-admit.'
const inProcessCoordinatorChains = new WeakMap<object, Map<string, Promise<void>>>()

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Verifies that a persisted record's `minWriterProtocol` is supported by this writer version.
 * Fails closed when a newer runtime wrote an incompatible durable format.
 */
export function assertDurableWriterProtocolCompatible(
  raw: unknown,
  scopeKey: string,
): DurableDomainMeta | undefined {
  if (!isPlainObject(raw)) {
    return undefined
  }
  const minProtocol = raw['minWriterProtocol']
  if (
    typeof minProtocol === 'number' &&
    Number.isFinite(minProtocol) &&
    minProtocol > DURABLE_CURRENT_WRITER_PROTOCOL
  ) {
    throw new CheckpointWriteError(
      `Durable record on "${scopeKey}" requires writer protocol v${minProtocol}, but this runtime supports up to v${DURABLE_CURRENT_WRITER_PROTOCOL}. Upgrade before modifying this record.`,
      { scopeKey },
    )
  }
  const schemaEpoch =
    typeof raw['schemaEpoch'] === 'number' && Number.isFinite(raw['schemaEpoch'])
      ? raw['schemaEpoch']
      : 1
  return {
    schemaEpoch,
    minWriterProtocol:
      typeof minProtocol === 'number' && Number.isFinite(minProtocol) ? minProtocol : 1,
    ...(typeof raw['migratedAtMs'] === 'number' ? { migratedAtMs: raw['migratedAtMs'] } : {}),
  }
}

function isFutureWriterProtocol(raw: Record<string, unknown>): boolean {
  const minProtocol = raw['minWriterProtocol']
  return (
    typeof minProtocol === 'number' &&
    Number.isFinite(minProtocol) &&
    minProtocol > DURABLE_CURRENT_WRITER_PROTOCOL
  )
}

/**
 * Upcasts legacy (v0/v1) persisted `MutationCheckpointPayload` records into the current schema
 * epoch without dropping unresolved fields or relaxing blocking status. Returns `undefined` if
 * the payload requires an unsupported future writer protocol or lacks mandatory fields.
 */
export function upcastDurableCheckpointPayload(
  raw: unknown,
): (MutationCheckpointPayload & { readonly schemaEpoch?: number | undefined }) | undefined {
  if (!isPlainObject(raw) || isFutureWriterProtocol(raw)) {
    return undefined
  }
  const specId = raw['specId']
  const bindingKey = raw['bindingKey']
  const orchestration = raw['orchestration']
  const label = raw['label']
  const inputsSummary = raw['inputsSummary']
  if (
    typeof specId !== 'string' ||
    typeof bindingKey !== 'string' ||
    typeof orchestration !== 'string' ||
    typeof label !== 'string' ||
    typeof inputsSummary !== 'string'
  ) {
    return undefined
  }
  const rawVersion = raw['schemaVersion']
  if (
    rawVersion !== undefined &&
    rawVersion !== 1 &&
    rawVersion !== EXECUTION_ENVELOPE_SCHEMA_VERSION
  ) {
    return undefined
  }
  return {
    ...(raw as unknown as MutationCheckpointPayload),
    schemaVersion: EXECUTION_ENVELOPE_SCHEMA_VERSION,
    schemaEpoch: DURABLE_DOMAIN_SCHEMA_EPOCH,
  }
}

function hasRequiredBulkFields(raw: Record<string, unknown>): boolean {
  const stringKeys = ['ownerId', 'specId', 'label'] as const
  const numberKeys = ['total', 'completed', 'succeeded', 'failed'] as const
  return (
    stringKeys.every((k) => typeof raw[k] === 'string') &&
    numberKeys.every((k) => typeof raw[k] === 'number')
  )
}

/**
 * Upcasts legacy (v0/v1) persisted `BulkLedgerPayload` records into the current schema epoch
 * while keeping unresolved `pending`/`uncertain` records readable and blocking.
 */
export function upcastDurableBulkLedgerPayload(
  raw: unknown,
): (BulkLedgerPayload & { readonly schemaEpoch?: number | undefined }) | undefined {
  if (!isPlainObject(raw) || isFutureWriterProtocol(raw) || !hasRequiredBulkFields(raw)) {
    return undefined
  }
  const rawVersion = raw['schemaVersion']
  if (
    rawVersion !== undefined &&
    rawVersion !== 1 &&
    rawVersion !== EXECUTION_ENVELOPE_SCHEMA_VERSION
  ) {
    return undefined
  }
  return {
    ...(raw as unknown as BulkLedgerPayload),
    schemaVersion: EXECUTION_ENVELOPE_SCHEMA_EPOCH_VERSION,
    schemaEpoch: DURABLE_DOMAIN_SCHEMA_EPOCH,
  }
}

const EXECUTION_ENVELOPE_SCHEMA_EPOCH_VERSION = EXECUTION_ENVELOPE_SCHEMA_VERSION

function scopeCoordinatorKey(scope: EffectScopeInput): string {
  // Serialize admission across the Stack ID so cross-branch catalog publishes and branch-scoped
  // mutations never race scan-before-claim (released immediately after durable claim persistence).
  return resolveEffectScope(scope).stackId
}

async function acquireInProcessLock(store: object, key: string): Promise<() => void> {
  let map = inProcessCoordinatorChains.get(store)
  if (map === undefined) {
    map = new Map<string, Promise<void>>()
    inProcessCoordinatorChains.set(store, map)
  }
  const previous = map.get(key) ?? Promise.resolve()
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const tail = previous.then(() => gate)
  map.set(key, tail)
  await previous
  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    release()
    if (map?.get(key) === tail) {
      map.delete(key)
    }
  }
}

export interface CoordinatorAdmissionLease {
  readonly release: () => void
}

/**
 * Acquires a single-writer coordinator lock covering cross-scope admission scan + claim write for
 * one `(store, stackId, branchPlant)` scope across both in-process tasks and browser tabs (via
 * Web Locks when available). Call `lease.release()` as soon as the durable claim is persisted
 * (e.g. inside `runDurableEffect({ admit })`) so network dispatch never holds the admission lock.
 */
function resolveCoordinatorLockManager(
  env: Pick<StackRuntimeEnv, 'locks'> | undefined,
): ReturnType<StackRuntimeEnv['locks']> {
  if (env !== undefined) {
    return env.locks()
  }
  const nav = (globalThis as { readonly navigator?: { readonly locks?: unknown } }).navigator
  const webLocks = nav?.locks as
    | {
        readonly request?: <T>(name: string, cb: () => Promise<T> | T) => Promise<T>
      }
    | undefined
  const requestLock = webLocks?.request
  if (typeof requestLock !== 'function') {
    return undefined
  }
  return {
    request: <T>(
      name: string,
      _options: unknown,
      callback: (lock: { readonly name: string }) => Promise<T> | T,
    ): Promise<T> => requestLock.call(webLocks, name, () => callback({ name })) as Promise<T>,
  }
}

export async function acquireDurableScopeAdmissionLock(
  store: JournalStore,
  env: Pick<StackRuntimeEnv, 'locks'> | undefined,
  scope: EffectScopeInput,
): Promise<CoordinatorAdmissionLease> {
  const key = scopeCoordinatorKey(scope)
  const releaseLocal = await acquireInProcessLock(store, key)
  const locks = resolveCoordinatorLockManager(env)
  if (locks === undefined) {
    return { release: releaseLocal }
  }
  let releaseWebLock: (() => void) | undefined
  let webLockReleased = false
  const finishWebLock = () => {
    if (!webLockReleased) {
      webLockReleased = true
      releaseWebLock?.()
    }
  }
  const acquired = new Promise<void>((resolveAcquired, rejectAcquired) => {
    void locks
      .request(
        `${DOMAIN_LOCK_PREFIX}${key}`,
        {},
        () =>
          new Promise<void>((resolveHold) => {
            releaseWebLock = resolveHold
            resolveAcquired()
          }),
      )
      .catch((caught: unknown) => {
        if (!webLockReleased) {
          rejectAcquired(caught)
        }
      })
  })
  try {
    await acquired
  } catch {
    // Web Locks failure falls back to in-process serialization + store CAS rather than leaking the local lock.
    return { release: releaseLocal }
  }
  return {
    release: () => {
      finishWebLock()
      releaseLocal()
    },
  }
}

export type UnifiedDurableClaimCategory = 'studio' | 'catalog'

export interface UnifiedDurableClaimSummary {
  readonly category: UnifiedDurableClaimCategory
  readonly scopeKey: string
  readonly attemptId: string
  readonly revision: string
  readonly status: 'pending' | 'uncertain' | 'quarantined'
  readonly updatedAtMs: number
  readonly message: string
}

function summarizeDurableRecord(
  category: UnifiedDurableClaimCategory,
  record: JournalRecord,
): UnifiedDurableClaimSummary {
  return {
    category,
    scopeKey: record.scopeKey,
    attemptId: record.attemptId,
    revision: record.revision,
    status: record.status as 'pending' | 'uncertain' | 'quarantined',
    updatedAtMs: record.updatedAtMs,
    message:
      record.quarantineReason ??
      record.message ??
      `Unresolved ${category} claim (${record.status}) requires operator verification in JD Edwards.`,
  }
}

/**
 * Lists every unresolved (`pending`, `uncertain`, `quarantined`) Studio and Catalog durable claim
 * in one unified post-reload recovery view.
 */
export async function listUnifiedUnresolvedDurableClaims(
  store: JournalReader,
): Promise<readonly UnifiedDurableClaimSummary[]> {
  const [studioRecords, catalogRecords] = await Promise.all([
    listUnresolvedStudioClaims(store),
    store.list('v2|catalog-'),
  ])
  const out: UnifiedDurableClaimSummary[] = studioRecords.map((record) =>
    summarizeDurableRecord('studio', record),
  )
  const seen = new Set(out.map((item) => item.scopeKey))
  for (const record of catalogRecords) {
    if (isBlockingStatus(record.status) && !seen.has(record.scopeKey)) {
      seen.add(record.scopeKey)
      out.push(summarizeDurableRecord('catalog', record))
    }
  }
  out.sort((a, b) => b.updatedAtMs - a.updatedAtMs)
  return out
}

/**
 * Reconciles any unresolved Studio or Catalog durable claim with strict `(attemptId, revision)`
 * token binding (`confirmed`, `absent`, or `discard-quarantined`).
 */
export async function reconcileUnifiedDurableClaim(options: {
  readonly store: JournalStore
  readonly category: UnifiedDurableClaimCategory
  readonly scopeKey: string
  readonly attemptId: string
  readonly revision: string
  readonly verdict: 'confirmed' | 'absent' | 'discard-quarantined'
  readonly message: string
}): Promise<boolean> {
  if (options.category === 'studio') {
    const existing = await options.store.read(options.scopeKey)
    if (existing !== null && existing.revision !== options.revision) {
      return false
    }
    return reconcileStudioDurableClaim({
      store: options.store,
      scopeKey: options.scopeKey,
      attemptId: options.attemptId,
      verdict: options.verdict === 'confirmed' ? 'confirmed' : 'absent',
      message: options.message,
    })
  }
  const existing = await options.store.read(options.scopeKey)
  if (
    existing === null ||
    !isBlockingStatus(existing.status) ||
    existing.attemptId !== options.attemptId ||
    existing.revision !== options.revision
  ) {
    return false
  }
  if (existing.status === 'quarantined' || options.verdict === 'discard-quarantined') {
    const res = await attestAttempt({
      store: options.store,
      token: {
        scopeKey: options.scopeKey,
        attemptId: existing.attemptId,
        revision: existing.revision,
      },
      verdict: 'discard-quarantined',
      message: options.message,
    })
    return res.released
  }
  const res = await reconcileAttempt({
    store: options.store,
    scopeKey: options.scopeKey,
    attemptId: existing.attemptId,
    expectedRevision: existing.revision,
    releaseMode: 'clear',
    reconciler: async () => ({
      verdict: options.verdict === 'confirmed' ? 'confirmed' : 'absent',
      message: options.message,
    }),
  })
  return res.released
}
