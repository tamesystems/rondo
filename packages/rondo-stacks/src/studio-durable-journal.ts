import {
  AttemptConflictError,
  attestAttempt,
  CheckpointWriteError,
  createCasKeyValueJournalStore,
  isBlockingStatus,
  reconcileAttempt,
  type CasKeyValueEntry,
  type JournalReader,
  type JournalRecord,
  type JournalStore,
  type KeyValueLockManagerLike,
} from '@tamesystems/durable-effects'

import * as mutationJournal from './mutation-checkpoint-journal.ts'

export type StudioDurableIntentKind =
  | 'studioImportStage'
  | 'studioImportCommit'
  | 'studioDebugStep'
  | 'studioWorkflowAction'
  | 'studioLifecycleWrite'
  | 'studioGitPullRequest'

export interface StudioScopeKeyInput {
  readonly kind: StudioDurableIntentKind
  readonly endpoint: string
  readonly environment: string
  readonly username: string
  readonly targetId: string
  readonly detail?: string | undefined
}

/** Canonical durable scope key shared across Studio ZIP, workflow, and debugger mutations. */
export function studioScopeKey(input: StudioScopeKeyInput): string {
  const detail = input.detail?.trim() ?? ''
  return JSON.stringify([
    'studio-v1',
    input.kind,
    input.endpoint.trim().toLowerCase().replace(/\/+$/, ''),
    input.environment.trim().toUpperCase(),
    input.username.trim().toUpperCase(),
    input.targetId.trim(),
    ...(detail !== '' ? [detail] : []),
  ])
}

interface StorageLike {
  readonly length: number
  key(index: number): string | null
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

const STUDIO_STORAGE_PREFIX = 'e1.studio.cas-journal.v1::'
const localStorageJournalCache = new WeakMap<object, JournalStore>()
const fallbackJournalByPrimary = new WeakMap<JournalReader, JournalStore>()

function readCasEntry(storage: StorageLike, fullKey: string, key: string): CasKeyValueEntry | null {
  const raw = storage.getItem(fullKey)
  if (raw === null) {
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (cause: unknown) {
    throw new CheckpointWriteError('Corrupted Studio journal entry.', { scopeKey: key, cause })
  }
  const p = parsed as { value?: unknown; revision?: unknown } | null
  if (!p || typeof p.value !== 'string' || typeof p.revision !== 'string') {
    throw new CheckpointWriteError('Corrupted Studio journal entry.', { scopeKey: key })
  }
  return { key, value: p.value, revision: p.revision }
}

function resolveWebLocks(): KeyValueLockManagerLike | undefined {
  const nav = (globalThis as Readonly<Record<string, unknown>>)['navigator'] as
    | { readonly locks?: KeyValueLockManagerLike | undefined }
    | undefined
  return typeof nav?.locks?.request === 'function' ? nav.locks : undefined
}

function createLocalStorageCasJournalStore(storage: StorageLike): JournalStore {
  const cached = localStorageJournalCache.get(storage)
  if (cached !== undefined) {
    return cached
  }
  const store = createCasKeyValueJournalStore({
    durability: 'strict',
    locks: () => resolveWebLocks(),
    lockPrefix: 'e1.studio.cas-journal.v1.',
    storage: {
      get: async (key) => readCasEntry(storage, STUDIO_STORAGE_PREFIX + key, key),
      async list(prefix) {
        const out: CasKeyValueEntry[] = []
        for (let i = 0; i < storage.length; i += 1) {
          const fullKey = storage.key(i)
          if (fullKey?.startsWith(STUDIO_STORAGE_PREFIX)) {
            const key = fullKey.slice(STUDIO_STORAGE_PREFIX.length)
            const entry = key.startsWith(prefix) ? readCasEntry(storage, fullKey, key) : null
            if (entry !== null) {
              out.push(entry)
            }
          }
        }
        return out
      },
      async cas(key, expected, value, options) {
        const fullKey = STUDIO_STORAGE_PREFIX + key
        if ((readCasEntry(storage, fullKey, key)?.revision ?? null) !== expected) {
          return false
        }
        if (value === null) {
          storage.removeItem(fullKey)
          return true
        }
        if (options?.nextRevision === undefined) {
          return false
        }
        storage.setItem(fullKey, JSON.stringify({ value, revision: options.nextRevision }))
        return true
      },
    },
  })
  localStorageJournalCache.set(storage, store)
  return store
}

function resolveLocalStorageLike(): StorageLike | undefined {
  const ls = (globalThis as Readonly<Record<string, unknown>>)['localStorage'] as
    | StorageLike
    | undefined
  return ls && typeof ls.getItem === 'function' && typeof ls.setItem === 'function' ? ls : undefined
}

/** Resolves a persistent cross-tab CAS `JournalStore` (IndexedDB or Web-Locks-fenced localStorage). Never ephemeral Map or unfenced localStorage. */
export function resolveStudioDurableJournalStore(
  provided?: JournalStore,
): JournalStore | undefined {
  if (provided !== undefined) {
    return provided
  }
  const ls = resolveLocalStorageLike()
  const idb = mutationJournal.createBrowserJournalStore('studio-mutations')
  if (idb !== undefined) {
    if (ls !== undefined) {
      fallbackJournalByPrimary.set(idb, createLocalStorageCasJournalStore(ls))
    }
    return idb
  }
  if (resolveWebLocks() === undefined) {
    return undefined
  }
  return ls !== undefined ? createLocalStorageCasJournalStore(ls) : undefined
}

/** Rejects new writes on `store` when an unresolved claim still resides in localStorage fallback. */
export async function assertNoTransitionStudioClaim(
  store: JournalStore,
  scopeKey: string,
): Promise<void> {
  const fallback = fallbackJournalByPrimary.get(store)
  if (fallback === undefined) {
    return
  }
  const prior = await fallback.read(scopeKey)
  if (prior !== null && isBlockingStatus(prior.status)) {
    throw new AttemptConflictError(
      `Unresolved Studio claim in localStorage blocks "${scopeKey}". Reconcile it before retrying.`,
      {
        scopeKey,
        existingAttemptId: prior.attemptId,
        existingStatus: prior.status,
        actualRevision: prior.revision,
      },
    )
  }
}

export type StudioBlankCreationScopeInput = Omit<
  StudioScopeKeyInput,
  'kind' | 'targetId' | 'detail'
> & { readonly udoType: string }

/** Single stable durable scope key for blank UDO creation per connection and family. */
export function studioBlankCreationScopeKey(input: StudioBlankCreationScopeInput): string {
  return studioScopeKey({
    ...input,
    kind: 'studioLifecycleWrite',
    targetId: 'new:',
    detail: input.udoType,
  })
}

function isUnresolvedRecord(record: JournalRecord | null): record is JournalRecord {
  return record !== null && isBlockingStatus(record.status)
}

/** Reads an unresolved (`pending`, `uncertain`, or `quarantined`) Studio claim at `scopeKey`. */
export async function inspectStudioUnresolvedClaim(
  store: JournalReader,
  scopeKey: string,
): Promise<JournalRecord | undefined> {
  const record = await store.read(scopeKey)
  if (isUnresolvedRecord(record)) {
    return record
  }
  const fallback = fallbackJournalByPrimary.get(store)
  if (fallback === undefined) {
    return undefined
  }
  const fallbackRecord = await fallback.read(scopeKey)
  return isUnresolvedRecord(fallbackRecord) ? fallbackRecord : undefined
}

/** Lists unresolved (`pending`, `uncertain`, or `quarantined`) Studio claims matching `scopePrefix`. */
export async function listUnresolvedStudioClaims(
  store: JournalReader,
  scopePrefix = '["studio-v1",',
): Promise<readonly JournalRecord[]> {
  const primaryRows = (await store.list(scopePrefix)).filter(isUnresolvedRecord)
  const fallback = fallbackJournalByPrimary.get(store)
  if (fallback === undefined) {
    return primaryRows
  }
  const seen = new Set(primaryRows.map((row) => row.scopeKey))
  const fallbackRows = (await fallback.list(scopePrefix)).filter(
    (row) => isUnresolvedRecord(row) && !seen.has(row.scopeKey),
  )
  return [...primaryRows, ...fallbackRows]
}

/** Finds any blocking blank-creation claim for the connection and UDO family. */
export async function inspectStudioBlankCreationClaim(
  store: JournalReader,
  input: StudioBlankCreationScopeInput,
): Promise<JournalRecord | undefined> {
  const scopeKey = studioBlankCreationScopeKey(input)
  const direct = await inspectStudioUnresolvedClaim(store, scopeKey)
  if (direct !== undefined) {
    return direct
  }
  const prefix = scopeKey.slice(0, scopeKey.indexOf('"new:') + '"new:'.length)
  const suffix = `,${JSON.stringify(input.udoType.trim())}]`
  return (await listUnresolvedStudioClaims(store, prefix)).find((r) => r.scopeKey.endsWith(suffix))
}

/** Explicitly reconciles an unresolved or quarantined Studio claim after operator verification in JD Edwards. */
export async function reconcileStudioDurableClaim(options: {
  readonly store: JournalStore
  readonly scopeKey: string
  /** Refuses to settle any attempt other than the one the evidence is about. */
  readonly attemptId?: string | undefined
  readonly verdict: 'confirmed' | 'absent'
  readonly message: string
}): Promise<boolean> {
  let targetStore = options.store
  let record = await options.store.read(options.scopeKey)
  if (!isUnresolvedRecord(record)) {
    const fallback = fallbackJournalByPrimary.get(options.store)
    const fallbackRecord = fallback ? await fallback.read(options.scopeKey) : null
    if (!fallback || !isUnresolvedRecord(fallbackRecord)) {
      return false
    }
    targetStore = fallback
    record = fallbackRecord
  }
  if ((options.attemptId ?? record.attemptId) !== record.attemptId) {
    return false
  }
  if (record.status === 'quarantined') {
    return (
      await attestAttempt({
        store: targetStore,
        token: {
          scopeKey: options.scopeKey,
          attemptId: record.attemptId,
          revision: record.revision,
        },
        verdict: 'discard-quarantined',
        message: options.message,
      })
    ).released
  }
  const result = await reconcileAttempt({
    store: targetStore,
    scopeKey: options.scopeKey,
    attemptId: record.attemptId,
    expectedRevision: record.revision,
    releaseMode: 'clear',
    reconciler: async () => ({ verdict: options.verdict, message: options.message }),
  })
  return result.released
}
