import {
  AttemptConflictError,
  buildLegacyJournalRecord,
  createKeyValueJournalStore,
  decodeJournalRecord,
  encodeJournalRecord,
  isBlockingStatus,
  type ClaimRequest,
  type JournalRecord,
  type JournalStore,
  type SettleRequest,
} from '@tamesystems/durable-effects'
import { createIndexedDbJournalStore } from '@tamesystems/durable-effects/indexeddb'

import type { MutationCheckpoint, StackRuntimeEnv, StackStorage } from './bulk-recovery.ts'

// Selective `@tamesystems/durable-effects` `JournalStore` adapter for single-mutation
// checkpoints (`e1-stacks.mutation-checkpoint.<specId>`).
// Preserves full backward compatibility with `v0.1.0` flat `MutationCheckpoint` payloads
// persisted to sessionStorage / SQLite while upgrading new writes to versioned v1
// `JournalRecord` envelopes through `@tamesystems/durable-effects`'s single authority.

export const MUTATION_CHECKPOINT_PREFIX = 'e1-stacks.mutation-checkpoint.'

export interface MutationCheckpointPayload {
  readonly specId: string
  readonly bindingKey: string
  readonly orchestration: string
  readonly label: string
  readonly inputsSummary: string
  readonly unitId?: string | undefined
  readonly resolvedInputs?: Readonly<Record<string, unknown>> | undefined
  readonly mappedPayload?: unknown
  readonly baselineRows?: readonly Readonly<Record<string, unknown>>[] | undefined
  readonly reconcileInputs?: Readonly<Record<string, unknown>> | undefined
  readonly ownerIdentity?: string | undefined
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

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

export function mutationCheckpointScopeKey(specId: string): string {
  return `${MUTATION_CHECKPOINT_PREFIX}${specId}`
}

function isLegacyMutationCheckpoint(raw: unknown): raw is MutationCheckpoint {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return false
  }
  const c = raw as Partial<MutationCheckpoint>
  return (
    typeof c.specId === 'string' &&
    typeof c.bindingKey === 'string' &&
    typeof c.orchestration === 'string' &&
    typeof c.label === 'string' &&
    typeof c.inputsSummary === 'string' &&
    typeof c.message === 'string' &&
    typeof c.updatedAt === 'number' &&
    (c.status === 'in-flight' || c.status === 'unknown')
  )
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

function toCheckpointPayload(record: MutationCheckpoint): MutationCheckpointPayload {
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

/** Upgrades a persisted `v0.1.0` flat `MutationCheckpoint` into a v1 `JournalRecord`. */
function upgradeLegacyCheckpoint(
  scopeKey: string,
  legacy: MutationCheckpoint,
  rawJson: string,
): JournalRecord<MutationCheckpointPayload, undefined> {
  const rev = `legacy-v010-${fnv1aHex(rawJson)}`
  return buildLegacyJournalRecord({
    scopeKey,
    attemptId: rev,
    revision: rev,
    status: legacy.status === 'in-flight' ? 'pending' : 'uncertain',
    payload: toCheckpointPayload(legacy),
    message: legacy.message,
    createdAtMs: legacy.updatedAt,
    updatedAtMs: legacy.updatedAt,
  })
}

function decodeLegacyMutationCheckpoint(
  scopeKey: string,
  rawJson: string,
): JournalRecord<MutationCheckpointPayload, undefined> | null {
  try {
    const parsed: unknown = JSON.parse(rawJson)
    if (isLegacyMutationCheckpoint(parsed)) {
      return upgradeLegacyCheckpoint(scopeKey, parsed, rawJson)
    }
  } catch {
    return null
  }
  return null
}

/**
 * Decodes either a v1 `@tamesystems/durable-effects` `JournalRecord` or a legacy `v0.1.0`
 * flat `MutationCheckpoint`. Unparseable or unsupported-version records are fail-closed
 * quarantined rather than discarded as `null`.
 */
export function decodeMutationCheckpointJournal(
  scopeKey: string,
  raw: string | null,
): JournalRecord<MutationCheckpointPayload, undefined> | null {
  if (raw === null) {
    return null
  }
  const upgraded = decodeLegacyMutationCheckpoint(scopeKey, raw)
  if (upgraded !== null) {
    return upgraded
  }
  return decodeJournalRecord<MutationCheckpointPayload, undefined>(scopeKey, raw)
}

function extractOptionalCheckpointFields(
  payload: MutationCheckpointPayload,
): Partial<MutationCheckpoint> {
  return {
    ...(payload.unitId !== undefined ? { unitId: payload.unitId } : {}),
    ...(payload.resolvedInputs !== undefined ? { resolvedInputs: payload.resolvedInputs } : {}),
    ...(payload.mappedPayload !== undefined ? { mappedPayload: payload.mappedPayload } : {}),
    ...(payload.baselineRows !== undefined ? { baselineRows: payload.baselineRows } : {}),
    ...(payload.reconcileInputs !== undefined ? { reconcileInputs: payload.reconcileInputs } : {}),
    ...(payload.ownerIdentity !== undefined ? { ownerIdentity: payload.ownerIdentity } : {}),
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
      ...(record.status === 'quarantined' ? { quarantined: true } : {}),
      bindingKey: '',
      orchestration: 'unknown',
      label: 'Previous update',
      inputsSummary: 'Corrupt or unrecognized checkpoint record',
      status: 'unknown',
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
    status: record.status === 'pending' ? 'in-flight' : 'unknown',
    message: record.message ?? 'Waiting for EnterpriseOne to confirm this update.',
    updatedAt: record.updatedAtMs,
  }
}

/** Encodes a `MutationCheckpoint` as a v1 `@tamesystems/durable-effects` `JournalRecord` JSON string. */
export function encodeMutationCheckpointAsJournal(record: MutationCheckpoint): string {
  const scopeKey = record.scopeKey ?? mutationCheckpointScopeKey(record.specId)
  const attemptId = record.attemptId ?? createUniqueToken('att')
  const revision = record.revision ?? createUniqueToken('rev')
  const journalRecord = buildLegacyJournalRecord({
    scopeKey,
    attemptId,
    revision,
    status: record.status === 'in-flight' ? 'pending' : 'uncertain',
    payload: toCheckpointPayload(record),
    message: record.message,
    createdAtMs: record.updatedAt,
    updatedAtMs: record.updatedAt,
  })
  return encodeJournalRecord(journalRecord)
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
    legacyDecode: decodeLegacyMutationCheckpoint,
  })
}

/**
 * Wraps a primary `JournalStore` so unresolved or corrupt legacy `v0.1.0` records persisted in
 * `env.storage()` continue to block new claims under the exact same admission authority.
 */
function withLegacyStorageAdmission(primary: JournalStore, env: StackRuntimeEnv): JournalStore {
  const legacyStore = createEnvKeyValueJournalStore(env, 'e1-stacks.legacy-claim.')
  return {
    durability: primary.durability,
    async read<Payload = unknown, Output = unknown>(
      scopeKey: string,
    ): Promise<JournalRecord<Payload, Output> | null> {
      const found = await primary.read<Payload, Output>(scopeKey)
      if (found !== null) {
        return found
      }
      return legacyStore.read<Payload, Output>(scopeKey)
    },
    async claim<Payload = unknown, Output = unknown>(
      request: ClaimRequest<Payload>,
    ): Promise<JournalRecord<Payload, Output>> {
      const legacy = await legacyStore.read(request.scopeKey)
      if (legacy !== null && isBlockingStatus(legacy.status)) {
        throw new AttemptConflictError(
          `Scope "${request.scopeKey}" is locked by unresolved legacy ${legacy.status} attempt "${legacy.attemptId}".`,
          {
            scopeKey: request.scopeKey,
            existingAttemptId: legacy.attemptId,
            existingStatus: legacy.status,
            expectedRevision: request.expectedRevision,
            actualRevision: legacy.revision,
          },
        )
      }
      return primary.claim<Payload, Output>(request)
    },
    async settle<Payload = unknown, Output = unknown>(
      request: SettleRequest<Output>,
    ): Promise<JournalRecord<Payload, Output>> {
      const found = await primary.read(request.scopeKey)
      if (found !== null) {
        return primary.settle<Payload, Output>(request)
      }
      const legacy = await legacyStore.read(request.scopeKey)
      if (legacy !== null) {
        return legacyStore.settle<Payload, Output>(request)
      }
      return primary.settle<Payload, Output>(request)
    },
    async clear(scopeKey: string, expectedRevision: string): Promise<void> {
      const found = await primary.read(scopeKey)
      if (found !== null) {
        await primary.clear(scopeKey, expectedRevision)
        return
      }
      const legacy = await legacyStore.read(scopeKey)
      if (legacy !== null) {
        await legacyStore.clear(scopeKey, expectedRevision)
        return
      }
      await primary.clear(scopeKey, expectedRevision)
    },
  }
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
