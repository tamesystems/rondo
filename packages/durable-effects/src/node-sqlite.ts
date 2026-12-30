import { SerialQueue } from './async-mutex.ts'
import {
  computeOpaqueCasRevision,
  type CasKv,
  type CasKvEntry,
  type CasKvMutationOptions,
  type CasKvValue,
  type CasResult,
} from './cas-kv.ts'
import { CheckpointWriteError, isCheckpointWriteError } from './errors.ts'
import { createJournalStore, type CasJournalStore } from './journal-store.ts'
import { createInProcessDispatchOwnership } from './ownership.ts'
import {
  type ClaimRequest,
  type ClearRecordOptions,
  type DurabilityTier,
  type EffectOutcome,
  type JournalDispatchOwnership,
  type JournalRecord,
  type JournalRecordStatus,
  type JournalRecordVersion,
  type JournalStepRecord,
  type JournalStepStatus,
  type JournalStore,
  type SettleRequest,
} from './types.ts'

export type {
  CasJournalStore,
  CasKv,
  CasKvEntry,
  CasKvMutationOptions,
  CasKvValue,
  CasResult,
  ClaimRequest,
  ClearRecordOptions,
  DurabilityTier,
  EffectOutcome,
  JournalDispatchOwnership,
  JournalRecord,
  JournalRecordStatus,
  JournalRecordVersion,
  JournalStepRecord,
  JournalStepStatus,
  JournalStore,
  SettleRequest,
}

const DEFAULT_TABLE_NAME = 'durable_effects_journal'
const DEFAULT_BUSY_TIMEOUT_MS = 5000
const TABLE_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/
const NODE_SQLITE_SPECIFIER = 'node:sqlite'

// Share dispatch ownership across handles targeting the same SQLite database path or
// injected `DatabaseSync` instance so concurrent handles observe active dispatches.
const nodeSqlitePathOwnership = new Map<string, Map<string, number>>()
const nodeSqliteDatabaseOwnership = new WeakMap<NodeSqliteDatabaseLike, Map<string, number>>()

function normalizeSqlitePathKey(rawPath: string): string {
  const normalized = rawPath.trim().replaceAll('\\', '/').replace(/\/+/g, '/')
  return normalized.length > 1 && normalized.endsWith('/') ? normalized.slice(0, -1) : normalized
}

function resolveNodeSqliteOwnership(
  options: NodeSqliteJournalStoreOptions,
): JournalDispatchOwnership {
  if (options.database !== undefined) {
    let counts = nodeSqliteDatabaseOwnership.get(options.database)
    if (counts === undefined) {
      counts = new Map<string, number>()
      nodeSqliteDatabaseOwnership.set(options.database, counts)
    }
    return createInProcessDispatchOwnership(counts)
  }
  const rawPath = options.path?.trim() ?? ''
  if (rawPath === '' || rawPath === ':memory:') {
    return createInProcessDispatchOwnership()
  }
  const key = normalizeSqlitePathKey(rawPath)
  return {
    isHeld: (lock) => nodeSqlitePathOwnership.get(key)?.has(lock) === true,
    async hold(lock, work) {
      const counts = nodeSqlitePathOwnership.get(key) ?? new Map<string, number>()
      nodeSqlitePathOwnership.set(key, counts)
      try {
        return await createInProcessDispatchOwnership(counts).hold(lock, work)
      } finally {
        if (counts.size === 0 && nodeSqlitePathOwnership.get(key) === counts) {
          nodeSqlitePathOwnership.delete(key)
        }
      }
    },
  }
}

/**
 * Minimal structural subset of `node:sqlite`'s `StatementSync` kept free of `@types/node`.
 *
 * @public
 */
export interface NodeSqliteStatementLike {
  get(...params: readonly (string | number)[]): unknown
  all?(...params: readonly (string | number)[]): readonly unknown[]
  run(...params: readonly (string | number)[]): unknown
}

/**
 * Minimal structural subset of `node:sqlite`'s `DatabaseSync` kept free of `@types/node`.
 *
 * @public
 */
export interface NodeSqliteDatabaseLike {
  exec(sql: string): void
  prepare(sql: string): NodeSqliteStatementLike
  close(): void
}

/**
 * Options for `createNodeSqliteJournalStore`. Provide either `path` (opened lazily via Node's
 * built-in `node:sqlite` `DatabaseSync`) or an already-open `database` instance.
 *
 * @public
 */
export interface NodeSqliteJournalStoreOptions {
  readonly path?: string | undefined
  readonly database?: NodeSqliteDatabaseLike | undefined
  readonly tableName?: string | undefined
  readonly busyTimeoutMs?: number | undefined
  readonly durability?: DurabilityTier | undefined
}

/** Options for `createNodeSqliteCasKv`. @public */
export type NodeSqliteCasKvOptions = Omit<NodeSqliteJournalStoreOptions, 'durability'>

/** Node SQLite `CasKv` backed by `node:sqlite` (`WAL`, `FULL`, `BEGIN IMMEDIATE`). @public */
export interface NodeSqliteCasKv extends CasKv {
  close(): Promise<void>
}

/**
 * Node SQLite `JournalStore` backed by built-in `node:sqlite` (`DatabaseSync`) with
 * `PRAGMA journal_mode = WAL`, `PRAGMA synchronous = FULL`, and `BEGIN IMMEDIATE` atomic writes.
 *
 * @public
 */
export interface NodeSqliteJournalStore extends CasJournalStore {
  close(): Promise<void>
}

interface NodeSqliteModuleLike {
  readonly DatabaseSync: new (location: string) => NodeSqliteDatabaseLike
}

function isNodeSqliteModule(value: unknown): value is NodeSqliteModuleLike {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Readonly<Record<string, unknown>>)['DatabaseSync'] === 'function'
  )
}

function readStringColumn(row: unknown, column: string): string | undefined {
  if (typeof row !== 'object' || row === null) {
    return undefined
  }
  const value = (row as Readonly<Record<string, unknown>>)[column]
  return typeof value === 'string' ? value : undefined
}

function readNumberColumn(row: unknown, column: string): number | undefined {
  if (typeof row !== 'object' || row === null) {
    return undefined
  }
  const value = (row as Readonly<Record<string, unknown>>)[column]
  return typeof value === 'number' && Number.isInteger(value) ? value : undefined
}

function validateTableName(tableName: string): string {
  if (!TABLE_NAME_RE.test(tableName)) {
    throw new CheckpointWriteError(`Invalid SQLite journal table name "${tableName}".`)
  }
  return tableName
}

function validateBusyTimeout(busyTimeoutMs: number): number {
  if (!Number.isInteger(busyTimeoutMs) || busyTimeoutMs < 0 || busyTimeoutMs > 300_000) {
    throw new CheckpointWriteError(`Invalid SQLite busyTimeoutMs value: ${String(busyTimeoutMs)}.`)
  }
  return busyTimeoutMs
}

function initializeNodeSqlite(
  db: NodeSqliteDatabaseLike,
  tableName: string,
  busyTimeoutMs: number,
  isMemoryPath: boolean,
): void {
  db.exec(
    `PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = ${busyTimeoutMs};`,
  )
  const journalRow = db.prepare('PRAGMA journal_mode').get()
  const journalMode = readStringColumn(journalRow, 'journal_mode')?.toLowerCase()
  if (!isMemoryPath && journalMode !== 'wal') {
    throw new CheckpointWriteError(
      `SQLite WAL mode could not be enabled (got "${String(journalMode)}").`,
    )
  }
  const syncRow = db.prepare('PRAGMA synchronous').get()
  if (readNumberColumn(syncRow, 'synchronous') !== 2) {
    throw new CheckpointWriteError('SQLite FULL synchronous durability could not be enabled.')
  }
  withImmediateTransaction(db, () => migrateNodeSqliteSchema(db, tableName))
}

// Revisions fold in a write sequence persisted in `<table>_seq`, so they never repeat across
// deletes or process restarts even when the clock stands still.
function migrateNodeSqliteSchema(db: NodeSqliteDatabaseLike, tableName: string): void {
  db.exec(
    `CREATE TABLE IF NOT EXISTS "${tableName}" (scope_key TEXT PRIMARY KEY COLLATE BINARY NOT NULL, record_json TEXT NOT NULL, updated_at_ms INTEGER NOT NULL, write_seq INTEGER NOT NULL DEFAULT 0);`,
  )
  const column = db
    .prepare(`SELECT COUNT(*) AS n FROM pragma_table_info(?) WHERE name = 'write_seq'`)
    .get(tableName)
  if (readNumberColumn(column, 'n') !== 1) {
    db.exec(`ALTER TABLE "${tableName}" ADD COLUMN write_seq INTEGER NOT NULL DEFAULT 0`)
  }
  db.exec(
    `CREATE TABLE IF NOT EXISTS "${tableName}_seq" (id INTEGER PRIMARY KEY CHECK (id = 1), last_seq INTEGER NOT NULL); INSERT OR IGNORE INTO "${tableName}_seq" (id, last_seq) SELECT 1, COALESCE(MAX(write_seq), 0) FROM "${tableName}";`,
  )
}

function allocateNodeWriteSeq(conn: NodeSqliteDatabaseLike, tableName: string): number {
  const row = conn
    .prepare(
      `UPDATE "${tableName}_seq" SET last_seq = last_seq + 1 WHERE id = 1 RETURNING last_seq`,
    )
    .get()
  const writeSeq = readNumberColumn(row, 'last_seq')
  if (writeSeq === undefined) {
    throw new CheckpointWriteError(`SQLite write sequence table "${tableName}_seq" has no row.`)
  }
  return writeSeq
}

function withImmediateTransaction<T>(db: NodeSqliteDatabaseLike, work: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = work()
    db.exec('COMMIT')
    return result
  } catch (caught: unknown) {
    try {
      db.exec('ROLLBACK')
    } catch {
      // Ignore rollback errors after a failed statement.
    }
    throw caught
  }
}

interface StoredSqliteRow {
  readonly value: string
  readonly writeSeq: number
  readonly revision: string
}

function readRawRow(
  db: NodeSqliteDatabaseLike,
  tableName: string,
  scopeKey: string,
): StoredSqliteRow | null {
  const row = db
    .prepare(`SELECT record_json, write_seq FROM "${tableName}" WHERE scope_key = ? LIMIT 1`)
    .get(scopeKey)
  if (row === undefined || row === null) {
    return null
  }
  const value = readStringColumn(row, 'record_json')
  const writeSeq = readNumberColumn(row, 'write_seq')
  if (value === undefined || writeSeq === undefined) {
    throw new CheckpointWriteError(
      'Persisted SQLite journal row is missing record_json or write_seq.',
      { scopeKey },
    )
  }
  return { value, writeSeq, revision: computeOpaqueCasRevision(value, writeSeq) }
}

function wrapStorageError(caught: unknown, scopeKey?: string): never {
  if (isCheckpointWriteError(caught)) {
    throw caught
  }
  throw new CheckpointWriteError('SQLite journal storage operation failed.', {
    cause: caught,
    scopeKey,
  })
}

async function openNodeSqliteDatabase(path: string): Promise<NodeSqliteDatabaseLike> {
  const mod: unknown = await import(NODE_SQLITE_SPECIFIER)
  if (!isNodeSqliteModule(mod)) {
    throw new CheckpointWriteError('Built-in node:sqlite module does not export DatabaseSync.')
  }
  return new mod.DatabaseSync(path)
}

function listNodeRows(
  conn: NodeSqliteDatabaseLike,
  tableName: string,
  prefix: string,
): readonly CasKvEntry[] {
  const stmt =
    prefix === ''
      ? conn.prepare(
          `SELECT scope_key, record_json, write_seq FROM "${tableName}" ORDER BY scope_key ASC`,
        )
      : conn.prepare(
          `SELECT scope_key, record_json, write_seq FROM "${tableName}" WHERE instr(CAST(scope_key AS BLOB), CAST(? AS BLOB)) = 1 ORDER BY scope_key ASC`,
        )
  if (typeof stmt.all !== 'function') {
    throw new CheckpointWriteError('SQLite statement does not support all() for list().')
  }
  const rows = prefix === '' ? stmt.all() : stmt.all(prefix)
  const entries: CasKvEntry[] = []
  for (const row of rows) {
    const key = readStringColumn(row, 'scope_key')
    const value = readStringColumn(row, 'record_json')
    const writeSeq = readNumberColumn(row, 'write_seq')
    if (key === undefined || value === undefined || writeSeq === undefined) {
      throw new CheckpointWriteError(
        'Persisted SQLite journal row is missing scope_key, record_json, or write_seq.',
      )
    }
    entries.push({ key, value, revision: computeOpaqueCasRevision(value, writeSeq) })
  }
  return entries
}

function resolveNodeSqliteConfig(options: NodeSqliteJournalStoreOptions) {
  if (options.database === undefined && (options.path === undefined || options.path.length === 0)) {
    throw new CheckpointWriteError(
      'createNodeSqliteJournalStore requires either a non-empty path or a database instance.',
    )
  }
  const tableName = validateTableName(options.tableName ?? DEFAULT_TABLE_NAME)
  const busyTimeoutMs = validateBusyTimeout(options.busyTimeoutMs ?? DEFAULT_BUSY_TIMEOUT_MS)
  const isMemoryPath = options.path === ':memory:'
  const durability: DurabilityTier = options.durability ?? (isMemoryPath ? 'best-effort' : 'strict')
  if (isMemoryPath && durability === 'strict') {
    throw new CheckpointWriteError('In-memory SQLite journals require best-effort durability.')
  }
  return { tableName, busyTimeoutMs, isMemoryPath, durability }
}

function writeNodeRow(
  conn: NodeSqliteDatabaseLike,
  tableName: string,
  key: string,
  current: StoredSqliteRow | null,
  value: string,
  nowMs: number | undefined,
): CasResult {
  const updatedAtMs = typeof nowMs === 'number' && Number.isInteger(nowMs) ? nowMs : Date.now()
  const writeSeq = allocateNodeWriteSeq(conn, tableName)
  if (current === null) {
    conn
      .prepare(
        `INSERT INTO "${tableName}" (scope_key, record_json, updated_at_ms, write_seq) VALUES (?, ?, ?, ?)`,
      )
      .run(key, value, updatedAtMs, writeSeq)
  } else {
    conn
      .prepare(
        `UPDATE "${tableName}" SET record_json = ?, updated_at_ms = ?, write_seq = ? WHERE scope_key = ?`,
      )
      .run(value, updatedAtMs, writeSeq, key)
  }
  const stored = readRawRow(conn, tableName, key)
  if (stored === null || stored.value !== value || stored.writeSeq !== writeSeq) {
    throw new CheckpointWriteError('SQLite failed to persist the journal record.', {
      scopeKey: key,
    })
  }
  return { status: 'committed', revision: stored.revision }
}

function executeNodeSqliteCas(
  conn: NodeSqliteDatabaseLike,
  tableName: string,
  key: string,
  expectedRevision: string | null,
  value: string | null,
  casOptions: CasKvMutationOptions | undefined,
): CasResult {
  const current = readRawRow(conn, tableName, key)
  const matches =
    expectedRevision === null ? current === null : current?.revision === expectedRevision
  if (!matches) {
    return { status: 'conflict' }
  }
  if (value !== null) {
    return writeNodeRow(conn, tableName, key, current, value, casOptions?.nowMs)
  }
  if (current !== null) {
    conn.prepare(`DELETE FROM "${tableName}" WHERE scope_key = ?`).run(key)
    if (readRawRow(conn, tableName, key) !== null) {
      throw new CheckpointWriteError('SQLite failed to delete the journal record.', {
        scopeKey: key,
      })
    }
  }
  return { status: 'committed', revision: null }
}

/** Creates a crash-durable `CasKv` backed by Node's built-in `node:sqlite` (`DatabaseSync`). @public */
export function createNodeSqliteCasKv(options: NodeSqliteCasKvOptions): NodeSqliteCasKv {
  const { tableName, busyTimeoutMs, isMemoryPath } = resolveNodeSqliteConfig(options)
  const ownsDatabase = options.database === undefined

  const queue = new SerialQueue()
  let db: NodeSqliteDatabaseLike | undefined = options.database
  let initialized = false
  let closed = false

  async function ensureReady(): Promise<NodeSqliteDatabaseLike> {
    if (closed) {
      throw new CheckpointWriteError('SQLite journal store has been closed.')
    }
    if (db === undefined) {
      const targetPath = options.path
      if (targetPath === undefined) {
        throw new CheckpointWriteError('SQLite database path is missing.')
      }
      db = await openNodeSqliteDatabase(targetPath)
    }
    if (!initialized) {
      initializeNodeSqlite(db, tableName, busyTimeoutMs, isMemoryPath)
      initialized = true
    }
    return db
  }

  return {
    get(key: string): Promise<CasKvValue | null> {
      return queue.run(async () => {
        try {
          const conn = await ensureReady()
          const row = readRawRow(conn, tableName, key)
          return row === null ? null : { value: row.value, revision: row.revision }
        } catch (caught: unknown) {
          wrapStorageError(caught, key)
        }
      })
    },
    list(prefix: string): Promise<readonly CasKvEntry[]> {
      return queue.run(async () => {
        try {
          const conn = await ensureReady()
          return listNodeRows(conn, tableName, prefix)
        } catch (caught: unknown) {
          wrapStorageError(caught, prefix || undefined)
        }
      })
    },
    cas(
      key: string,
      expectedRevision: string | null,
      value: string | null,
      casOptions?: CasKvMutationOptions,
    ): Promise<CasResult> {
      return queue.run(async () => {
        let conn: NodeSqliteDatabaseLike
        try {
          conn = await ensureReady()
        } catch (caught: unknown) {
          wrapStorageError(caught, key)
        }
        try {
          return withImmediateTransaction(conn, () =>
            executeNodeSqliteCas(conn, tableName, key, expectedRevision, value, casOptions),
          )
        } catch (caught: unknown) {
          const message =
            caught instanceof Error && caught.message.trim() !== ''
              ? caught.message
              : `SQLite CAS operation outcome is ambiguous for key "${key}".`
          return { status: 'ambiguous', message, cause: caught }
        }
      })
    },
    close(): Promise<void> {
      return queue.run(async () => {
        if (closed) {
          return
        }
        closed = true
        if (ownsDatabase && db !== undefined) {
          db.close()
        }
      })
    },
  }
}

/** Creates a crash-durable `JournalStore` backed by Node's built-in `node:sqlite`. @public */
export function createNodeSqliteJournalStore(
  options: NodeSqliteJournalStoreOptions,
): NodeSqliteJournalStore {
  const { durability } = resolveNodeSqliteConfig(options)
  const casKv = createNodeSqliteCasKv(options)
  const store = createJournalStore(casKv, resolveNodeSqliteOwnership(options), durability)
  return { ...store, close: () => casKv.close() }
}
