import {
  CheckpointWriteError,
  createCasKeyValueJournalStore,
  reconcileAttempt,
  type CasKeyValueEntry,
  type JournalReader,
  type JournalRecord,
  type JournalStore,
  type KeyValueLockManagerLike,
} from '@tamesystems/durable-effects'

import { createBrowserJournalStore } from './mutation-checkpoint-journal.ts'

export type StudioDurableIntentKind =
  | 'studioImportStage'
  | 'studioImportCommit'
  | 'studioDebugStep'
  | 'studioWorkflowAction'
  | 'studioLifecycleWrite'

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

/** Resolves a persistent cross-tab CAS `JournalStore` (IndexedDB or Web-Locks-fenced localStorage). Never ephemeral Map or unfenced localStorage. */
export function resolveStudioDurableJournalStore(
  provided?: JournalStore,
): JournalStore | undefined {
  if (provided !== undefined) {
    return provided
  }
  const idb = createBrowserJournalStore('studio-mutations')
  if (idb !== undefined) {
    return idb
  }
  if (resolveWebLocks() === undefined) {
    return undefined
  }
  const ls = (globalThis as Readonly<Record<string, unknown>>)['localStorage'] as
    | StorageLike
    | undefined
  return ls && typeof ls.getItem === 'function' && typeof ls.setItem === 'function'
    ? createLocalStorageCasJournalStore(ls)
    : undefined
}

/** Reads an unresolved (`pending` or `uncertain`) Studio claim at `scopeKey`, if any. */
export async function inspectStudioUnresolvedClaim(
  store: JournalReader,
  scopeKey: string,
): Promise<JournalRecord | undefined> {
  const record = await store.read(scopeKey)
  return record !== null && (record.status === 'pending' || record.status === 'uncertain')
    ? record
    : undefined
}

/** Lists unresolved (`pending` or `uncertain`) Studio claims matching `scopePrefix`. */
export async function listUnresolvedStudioClaims(
  store: JournalReader,
  scopePrefix = '["studio-v1",',
): Promise<readonly JournalRecord[]> {
  return (await store.list(scopePrefix)).filter(
    (record) => record.status === 'pending' || record.status === 'uncertain',
  )
}

/** Explicitly reconciles an unresolved Studio claim after operator verification in JD Edwards. */
export async function reconcileStudioDurableClaim(options: {
  readonly store: JournalStore
  readonly scopeKey: string
  /** Refuses to settle any attempt other than the one the evidence is about. */
  readonly attemptId?: string | undefined
  readonly verdict: 'confirmed' | 'absent'
  readonly message: string
}): Promise<boolean> {
  const record = await inspectStudioUnresolvedClaim(options.store, options.scopeKey)
  if (record === undefined || (options.attemptId ?? record.attemptId) !== record.attemptId) {
    return false
  }
  const result = await reconcileAttempt({
    store: options.store,
    scopeKey: options.scopeKey,
    attemptId: record.attemptId,
    expectedRevision: record.revision,
    releaseMode: 'clear',
    reconciler: async () => ({ verdict: options.verdict, message: options.message }),
  })
  return result.released
}
