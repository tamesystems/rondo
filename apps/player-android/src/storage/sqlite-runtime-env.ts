import { createExpoSqliteJournalStore } from '@tamesystems/durable-effects/expo-sqlite'
import type {
  ExportFilePayload,
  StackLockManager,
  StackRuntimeEnv,
  StackStorage,
} from '@tamesystems/rondo-stacks/core'

type SqlParam = string | number

export interface SqliteDatabaseAdapter {
  execAsync(sql: string): Promise<void>
  getAllAsync(sql: string, ...params: readonly SqlParam[]): Promise<readonly unknown[]>
  runAsync(sql: string, ...params: readonly SqlParam[]): Promise<unknown>
  withTransactionAsync(run: () => Promise<void>): Promise<void>
}

const KEY_UNITS_MAX = 16_384
const ROW_BYTES_MAX = 33_554_432
const SURROGATE_RE = /[\uD800-\uDFFF]/u

export class SqlitePersistenceError extends Error {
  constructor(message = 'Saved work storage is unavailable. Reopen the app to try again.') {
    super(message)
    this.name = 'SqlitePersistenceError'
  }
}

function assertValidKey(key: string): void {
  if (key.length > KEY_UNITS_MAX || SURROGATE_RE.test(key)) {
    throw new SqlitePersistenceError('Invalid storage key.')
  }
}

function assertValidValue(key: string, value: string): void {
  if (value.length > ROW_BYTES_MAX) {
    throw new SqlitePersistenceError('Saved value exceeds storage limit.')
  }
  const encoder = new TextEncoder()
  if (encoder.encode(key).length + encoder.encode(value).length > ROW_BYTES_MAX) {
    throw new SqlitePersistenceError('Saved entry exceeds storage byte limit.')
  }
}

function readNumberColumn(row: unknown, column: string): number | undefined {
  if (row === null || typeof row !== 'object') {
    return undefined
  }
  const val = (row as Record<string, unknown>)[column]
  return typeof val === 'number' && Number.isInteger(val) ? val : undefined
}

function readStringColumn(row: unknown, column: string): string | undefined {
  if (row === null || typeof row !== 'object') {
    return undefined
  }
  const val = (row as Record<string, unknown>)[column]
  return typeof val === 'string' ? val : undefined
}

async function runImmediateWrite(
  db: SqliteDatabaseAdapter,
  work: () => Promise<void>,
): Promise<void> {
  await db.execAsync('BEGIN IMMEDIATE')
  try {
    await work()
    await db.execAsync('COMMIT')
  } catch (caught: unknown) {
    try {
      await db.execAsync('ROLLBACK')
    } catch {
      // Best-effort rollback on connection error.
    }
    throw caught
  }
}

async function initializeDurableDatabase(db: SqliteDatabaseAdapter): Promise<void> {
  const versionRows = await db.getAllAsync('PRAGMA user_version')
  const currentVersion = readNumberColumn(versionRows[0], 'user_version')
  if (versionRows.length !== 1 || (currentVersion !== 0 && currentVersion !== 1)) {
    throw new SqlitePersistenceError('Unsupported local database version.')
  }
  await db.execAsync(
    'PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 5000;',
  )
  const journalRows = await db.getAllAsync('PRAGMA journal_mode')
  const journalMode = readStringColumn(journalRows[0], 'journal_mode')?.toLowerCase()
  if (journalMode !== 'wal') {
    throw new SqlitePersistenceError('SQLite WAL mode could not be enabled.')
  }
  const syncRows = await db.getAllAsync('PRAGMA synchronous')
  if (readNumberColumn(syncRows[0], 'synchronous') !== 2) {
    throw new SqlitePersistenceError('SQLite FULL synchronous durability could not be enabled.')
  }
  await runImmediateWrite(db, async () => {
    await db.execAsync(
      'CREATE TABLE IF NOT EXISTS e1_stack_entries (key TEXT PRIMARY KEY COLLATE BINARY NOT NULL, value TEXT NOT NULL); PRAGMA user_version = 1;',
    )
  })
  const finalVersion = await db.getAllAsync('PRAGMA user_version')
  if (readNumberColumn(finalVersion[0], 'user_version') !== 1) {
    throw new SqlitePersistenceError('Local database migration failed.')
  }
}

const storageOwners = new WeakMap<SqliteDatabaseAdapter, StackStorage>()

/**
 * Crash-proof SQLite `StackStorage` backed by WAL + `synchronous = FULL`.
 * Every read/write shares one serialized queue per database connection so checkpoints
 * are guaranteed durable on flash storage before a JDE mutation is sent.
 */
export function createSqliteStackStorage(db: SqliteDatabaseAdapter): StackStorage {
  const existing = storageOwners.get(db)
  if (existing !== undefined) {
    return existing
  }
  let tail: Promise<unknown> = Promise.resolve()
  let initialized = false

  const serialize = <T>(run: () => Promise<T>): Promise<T> => {
    const result = tail.then(run).catch((caught: unknown) => {
      if (caught instanceof SqlitePersistenceError) {
        throw caught
      }
      throw new SqlitePersistenceError()
    })
    tail = result.catch(() => undefined)
    return result
  }

  const ready = async (): Promise<void> => {
    if (!initialized) {
      await initializeDurableDatabase(db)
      initialized = true
    }
  }

  const storage: StackStorage = {
    getItem(key) {
      return serialize(async () => {
        await ready()
        assertValidKey(key)
        const rows = await db.getAllAsync(
          'SELECT value FROM e1_stack_entries WHERE key = ? LIMIT 2',
          key,
        )
        if (rows.length > 1) {
          throw new SqlitePersistenceError()
        }
        if (rows.length === 0) {
          return null
        }
        const val = readStringColumn(rows[0], 'value')
        if (val === undefined) {
          throw new SqlitePersistenceError()
        }
        return val
      })
    },
    setItem(key, value) {
      return serialize(async () => {
        await ready()
        assertValidKey(key)
        assertValidValue(key, value)
        await runImmediateWrite(db, async () => {
          await db.runAsync(
            'INSERT INTO e1_stack_entries (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
            key,
            value,
          )
        })
      })
    },
    removeItem(key) {
      return serialize(async () => {
        await ready()
        assertValidKey(key)
        await runImmediateWrite(db, async () => {
          await db.runAsync('DELETE FROM e1_stack_entries WHERE key = ?', key)
        })
      })
    },
  }

  storageOwners.set(db, storage)
  return storage
}

/** In-process exclusive lock manager matching `StackLockManager` for single-app RN runtimes. */
export function createInProcessLockManager(): StackLockManager {
  const chains = new Map<string, Promise<unknown>>()
  const active = new Set<string>()
  return {
    async request<T>(
      name: string,
      options: { readonly ifAvailable?: boolean | undefined },
      callback: (lock: object | null) => Promise<T> | T,
    ): Promise<T> {
      if (options.ifAvailable === true && active.has(name)) {
        return await callback(null)
      }
      const prev = chains.get(name) ?? Promise.resolve()
      const next = prev.then(async () => {
        active.add(name)
        try {
          return await callback({ name })
        } finally {
          active.delete(name)
        }
      })
      const settled = next.catch(() => undefined)
      chains.set(name, settled)
      try {
        return await next
      } finally {
        if (chains.get(name) === settled) {
          chains.delete(name)
        }
      }
    },
  }
}

/** Exports a generated CSV/XLSX payload via Expo cache + Android share sheet. */
export async function exportFileViaAndroidShare(payload: ExportFilePayload): Promise<void> {
  const fs = await import('expo-file-system')
  const sharing = await import('expo-sharing')
  const safeName = payload.filename.replaceAll(/[^A-Za-z0-9._-]/g, '_')
  const targetFile = new fs.File(fs.Paths.cache, safeName)
  await targetFile.write(payload.data)
  if (await sharing.isAvailableAsync()) {
    await sharing.shareAsync(targetFile.uri, { mimeType: payload.mimeType })
  }
}

let idCounter = 0

function createFallbackOwnerId(): string {
  idCounter += 1
  return `e1-android-${Date.now()}-${idCounter}`
}

/** Creates a complete durable `StackRuntimeEnv` for Android handheld execution. */
export function createAndroidStackRuntimeEnv(
  db: SqliteDatabaseAdapter,
  options?: {
    readonly ownerId?: string | undefined
    /** Explicit administrator opt-in enabling writes on unqualified Expo SQLite storage. */
    readonly allowUnqualifiedWrites?: boolean | undefined
  },
): StackRuntimeEnv {
  const storage = createSqliteStackStorage(db)
  const locks = createInProcessLockManager()
  // Expo SQLite remains `'best-effort'` until the physical Zebra/Honeywell device matrix passes.
  const journalStore = createExpoSqliteJournalStore(db)
  return {
    ownerId: options?.ownerId ?? createFallbackOwnerId(),
    storage: () => storage,
    locks: () => locks,
    journalStore,
    // Read-only (strict) by default; only an explicit administrator deployment opt-in enables writes.
    mutationDurability: options?.allowUnqualifiedWrites === true ? 'accept-best-effort' : 'strict',
    durabilityPolicyMessage:
      'Write blocked: device journal storage is not qualified for durable writes. An administrator must enable unqualified writes for this deployment or restore qualified storage.',
    effectMode: options?.allowUnqualifiedWrites === true ? 'live' : 'read-only',
    now: () => Date.now(),
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (handle) => globalThis.clearTimeout(handle),
  }
}

/** Opens the default Android `expo-sqlite` database and wraps it as a `StackRuntimeEnv`. */
export async function openDefaultAndroidStackRuntimeEnv(options?: {
  readonly allowUnqualifiedWrites?: boolean | undefined
}): Promise<StackRuntimeEnv> {
  const sqlite = await import('expo-sqlite')
  const cryptoMod = await import('expo-crypto')
  const db = await sqlite.openDatabaseAsync('e1-player-work.db')
  return createAndroidStackRuntimeEnv(db, {
    ownerId: cryptoMod.randomUUID(),
    allowUnqualifiedWrites: options?.allowUnqualifiedWrites,
  })
}
