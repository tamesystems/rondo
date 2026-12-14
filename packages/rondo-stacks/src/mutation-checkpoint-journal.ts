import {
  AttemptConflictError,
  CheckpointWriteError,
  decodeJournalRecord,
  encodeJournalRecord,
  JOURNAL_RECORD_VERSION,
  type ClaimRequest,
  type JournalRecord,
  type JournalStore,
  type SettleRequest,
} from '@tamesystems/durable-effects'
import { createIndexedDbJournalStore } from '@tamesystems/durable-effects/indexeddb'

import type { MutationCheckpoint, StackRuntimeEnv } from './bulk-recovery.ts'

// Selective `@tamesystems/durable-effects` `JournalStore` adapter for single-mutation
// checkpoints (`e1-stacks.mutation-checkpoint.<specId>`).
// Preserves full backward compatibility with `v0.1.0` flat `MutationCheckpoint` payloads
// persisted to sessionStorage / SQLite while upgrading new writes to versioned v1
// `JournalRecord` envelopes with fail-closed corruption quarantine and revision checks.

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
  readonly ownerIdentity?: string | undefined
}

const BLOCKING_STATUSES: ReadonlySet<JournalRecord['status']> = new Set([
  'pending',
  'uncertain',
  'quarantined',
])

let nextCheckpointSeq = 0

function createAttemptId(nowMs: number): string {
  nextCheckpointSeq += 1
  return `mc-${nowMs}-${nextCheckpointSeq}`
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

/** Upgrades a persisted `v0.1.0` flat `MutationCheckpoint` into a v1 `JournalRecord`. */
function upgradeLegacyCheckpoint(
  scopeKey: string,
  legacy: MutationCheckpoint,
): JournalRecord<MutationCheckpointPayload, undefined> {
  const rev = `legacy-v010-${legacy.updatedAt}`
  return {
    schemaVersion: JOURNAL_RECORD_VERSION,
    scopeKey,
    attemptId: rev,
    revision: rev,
    status: legacy.status === 'in-flight' ? 'pending' : 'uncertain',
    stepIndex: 0,
    steps: [],
    payload: {
      specId: legacy.specId,
      bindingKey: legacy.bindingKey,
      orchestration: legacy.orchestration,
      label: legacy.label,
      inputsSummary: legacy.inputsSummary,
      ...(legacy.unitId !== undefined ? { unitId: legacy.unitId } : {}),
      ...(legacy.resolvedInputs !== undefined ? { resolvedInputs: legacy.resolvedInputs } : {}),
      ...(legacy.mappedPayload !== undefined ? { mappedPayload: legacy.mappedPayload } : {}),
      ...(legacy.baselineRows !== undefined ? { baselineRows: legacy.baselineRows } : {}),
      ...(legacy.ownerIdentity !== undefined ? { ownerIdentity: legacy.ownerIdentity } : {}),
    },
    message: legacy.message,
    createdAtMs: legacy.updatedAt,
    updatedAtMs: legacy.updatedAt,
  }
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
  try {
    const parsed: unknown = JSON.parse(raw)
    if (isLegacyMutationCheckpoint(parsed)) {
      return upgradeLegacyCheckpoint(scopeKey, parsed)
    }
  } catch {
    // Fall through to `decodeJournalRecord`, which deterministically quarantines corrupt JSON.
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
    ...(payload.ownerIdentity !== undefined ? { ownerIdentity: payload.ownerIdentity } : {}),
  }
}

/** Projects an unresolved `JournalRecord` back into the public `MutationCheckpoint` shape. */
export function journalRecordToMutationCheckpoint(
  specId: string,
  record: JournalRecord<MutationCheckpointPayload, undefined> | null,
): MutationCheckpoint | undefined {
  if (record === null || !BLOCKING_STATUSES.has(record.status)) {
    return undefined
  }
  if (record.status === 'quarantined' || !isCheckpointPayload(record.payload)) {
    return {
      specId,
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
  const scopeKey = mutationCheckpointScopeKey(record.specId)
  const attemptId = createAttemptId(record.updatedAt)
  const journalRecord: JournalRecord<MutationCheckpointPayload, undefined> = {
    schemaVersion: JOURNAL_RECORD_VERSION,
    scopeKey,
    attemptId,
    revision: attemptId,
    status: record.status === 'in-flight' ? 'pending' : 'uncertain',
    stepIndex: 0,
    steps: [],
    payload: {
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
    },
    message: record.message,
    createdAtMs: record.updatedAt,
    updatedAtMs: record.updatedAt,
  }
  return encodeJournalRecord(journalRecord)
}

async function persistRecord(
  env: StackRuntimeEnv,
  scopeKey: string,
  record: JournalRecord<unknown, unknown>,
): Promise<void> {
  const storage = env.storage()
  if (storage === undefined) {
    throw new CheckpointWriteError('No checkpoint storage configured.', { scopeKey })
  }
  try {
    await storage.setItem(scopeKey, encodeJournalRecord(record))
  } catch (cause: unknown) {
    throw new CheckpointWriteError('Failed to write mutation checkpoint.', { scopeKey, cause })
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

const fallbackStoreMutexes = new WeakMap<object, Map<string, Promise<unknown>>>()

function withFallbackScopeMutex<T>(
  env: StackRuntimeEnv,
  scopeKey: string,
  task: () => Promise<T>,
): Promise<T> {
  const storageKey = (env.storage() as object | undefined) ?? (env as object)
  let byScope = fallbackStoreMutexes.get(storageKey)
  if (byScope === undefined) {
    byScope = new Map<string, Promise<unknown>>()
    fallbackStoreMutexes.set(storageKey, byScope)
  }
  const previous = byScope.get(scopeKey) ?? Promise.resolve()
  const runTask = async (): Promise<T> => {
    const locks = env.locks()
    if (locks !== undefined) {
      return locks.request(`e1-stacks.claim.${scopeKey}`, { ifAvailable: false }, async () =>
        task(),
      )
    }
    return task()
  }
  const current = previous.then(runTask, runTask)
  const settled = current.then(
    () => undefined,
    () => undefined,
  )
  byScope.set(scopeKey, settled)
  void settled.finally(() => {
    if (byScope.get(scopeKey) === settled) {
      byScope.delete(scopeKey)
    }
  })
  return current
}

/**
 * Returns the host's strict `JournalStore` if configured on `env.journalStore`, or adapts
 * `env.storage()` as a `'best-effort'` `JournalStore` with per-scope serialized atomic claims
 * and v0.1.0 legacy upgrade support.
 */
export function createStackMutationJournalStore(env: StackRuntimeEnv): JournalStore {
  if (env.journalStore !== undefined) {
    return env.journalStore
  }
  const readRecord = async <Payload = unknown, Output = unknown>(
    scopeKey: string,
  ): Promise<JournalRecord<Payload, Output> | null> => {
    const storage = env.storage()
    if (storage === undefined) {
      return null
    }
    const raw = await storage.getItem(scopeKey)
    return decodeMutationCheckpointJournal(scopeKey, raw) as JournalRecord<Payload, Output> | null
  }
  return {
    durability: 'best-effort',
    read: readRecord,
    claim<Payload = unknown, Output = unknown>(
      request: ClaimRequest<Payload>,
    ): Promise<JournalRecord<Payload, Output>> {
      return withFallbackScopeMutex(env, request.scopeKey, async () => {
        const existing = await readRecord<Payload, Output>(request.scopeKey)
        if (existing !== null && BLOCKING_STATUSES.has(existing.status)) {
          throw new AttemptConflictError(
            `Scope "${request.scopeKey}" already has an unresolved checkpoint (${existing.status}).`,
            {
              scopeKey: request.scopeKey,
              existingAttemptId: existing.attemptId,
            },
          )
        }
        if (
          request.expectedRevision !== undefined &&
          existing?.revision !== request.expectedRevision
        ) {
          throw new AttemptConflictError(
            `Revision mismatch while claiming "${request.scopeKey}".`,
            { scopeKey: request.scopeKey },
          )
        }
        const record: JournalRecord<Payload, Output> = {
          schemaVersion: JOURNAL_RECORD_VERSION,
          scopeKey: request.scopeKey,
          attemptId: request.attemptId,
          revision: request.nextRevision,
          status: 'pending',
          stepIndex: request.stepIndex,
          steps: request.steps,
          payload: request.payload,
          ...(request.output !== undefined ? { output: request.output as Output } : {}),
          ...(request.message !== undefined ? { message: request.message } : {}),
          createdAtMs: request.nowMs,
          updatedAtMs: request.nowMs,
        }
        await persistRecord(env, request.scopeKey, record)
        return record
      })
    },
    settle<Payload = unknown, Output = unknown>(
      request: SettleRequest<Output>,
    ): Promise<JournalRecord<Payload, Output>> {
      return withFallbackScopeMutex(env, request.scopeKey, async () => {
        const existing = await readRecord<Payload, Output>(request.scopeKey)
        if (
          existing === null ||
          existing.status === 'quarantined' ||
          existing.attemptId !== request.attemptId ||
          existing.revision !== request.expectedRevision
        ) {
          throw new AttemptConflictError(
            `Cannot settle "${request.scopeKey}": attempt or revision mismatch.`,
            {
              scopeKey: request.scopeKey,
              existingAttemptId: existing?.attemptId,
            },
          )
        }
        const next: JournalRecord<Payload, Output> = {
          ...existing,
          revision: request.nextRevision,
          status: request.status,
          stepIndex: request.stepIndex ?? existing.stepIndex,
          steps: request.steps ?? existing.steps,
          ...(request.output !== undefined ? { output: request.output } : {}),
          ...(request.message !== undefined ? { message: request.message } : {}),
          updatedAtMs: request.nowMs,
        }
        await persistRecord(env, request.scopeKey, next)
        return next
      })
    },
    clear(scopeKey: string, expectedRevision: string): Promise<void> {
      return withFallbackScopeMutex(env, scopeKey, async () => {
        const storage = env.storage()
        if (storage === undefined) {
          return
        }
        const existing = await readRecord(scopeKey)
        if (existing === null) {
          return
        }
        if (existing.revision !== expectedRevision) {
          throw new AttemptConflictError(`Revision mismatch while clearing "${scopeKey}".`, {
            scopeKey,
          })
        }
        try {
          await storage.removeItem(scopeKey)
        } catch (cause: unknown) {
          throw new CheckpointWriteError('Failed to clear mutation checkpoint.', {
            scopeKey,
            cause,
          })
        }
      })
    },
  }
}
