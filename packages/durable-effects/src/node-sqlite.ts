import { SerialQueue } from './async-mutex.ts'
import { CheckpointWriteError, isAttemptConflictError, isCheckpointWriteError } from './errors.ts'
import {
  assertCanClearRecord,
  assertValidScopeKey,
  computeClaimRecord,
  computeSettledRecord,
  serializeCheckedRecord,
} from './internal-utils.ts'
import { createInProcessDispatchOwnership } from './ownership.ts'
import {
  decodeJournalRecord,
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

/**
 * Node SQLite `JournalStore` backed by built-in `node:sqlite` (`DatabaseSync`) with
 * `PRAGMA journal_mode = WAL`, `PRAGMA synchronous = FULL`, and `BEGIN IMMEDIATE` atomic writes.
 *
 * @public
 */
export interface NodeSqliteJournalStore extends JournalStore {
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
  db.exec(
    `CREATE TABLE IF NOT EXISTS "${tableName}" (scope_key TEXT PRIMARY KEY COLLATE BINARY NOT NULL, record_json TEXT NOT NULL, updated_at_ms INTEGER NOT NULL);`,
  )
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

function readRawRow(
  db: NodeSqliteDatabaseLike,
  tableName: string,
  scopeKey: string,
): string | null {
  const row = db
    .prepare(`SELECT record_json FROM "${tableName}" WHERE scope_key = ? LIMIT 1`)
    .get(scopeKey)
  if (row === undefined || row === null) {
    return null
  }
  const json = readStringColumn(row, 'record_json')
  if (json === undefined) {
    throw new CheckpointWriteError('Persisted SQLite journal row is missing record_json.', {
      scopeKey,
    })
  }
  return json
}

function wrapStorageError(caught: unknown, scopeKey?: string): never {
  if (isAttemptConflictError(caught) || isCheckpointWriteError(caught)) {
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

function listNodeRows<Payload, Output>(
  conn: NodeSqliteDatabaseLike,
  tableName: string,
  prefix: string,
): readonly JournalRecord<Payload, Output>[] {
  const stmt =
    prefix === ''
      ? conn.prepare(`SELECT scope_key, record_json FROM "${tableName}" ORDER BY scope_key ASC`)
      : conn.prepare(
          `SELECT scope_key, record_json FROM "${tableName}" WHERE instr(CAST(scope_key AS BLOB), CAST(? AS BLOB)) = 1 ORDER BY scope_key ASC`,
        )
  if (typeof stmt.all !== 'function') {
    throw new CheckpointWriteError('SQLite statement does not support all() for list().')
  }
  const rows = prefix === '' ? stmt.all() : stmt.all(prefix)
  const records: JournalRecord<Payload, Output>[] = []
  for (const row of rows) {
    const scopeKey = readStringColumn(row, 'scope_key')
    const raw = readStringColumn(row, 'record_json')
    if (scopeKey === undefined || raw === undefined) {
      throw new CheckpointWriteError(
        'Persisted SQLite journal row is missing scope_key or record_json.',
      )
    }
    records.push(decodeJournalRecord<Payload, Output>(scopeKey, raw))
  }
  return records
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

function verifyStoredRecord(
  conn: NodeSqliteDatabaseLike,
  tableName: string,
  scopeKey: string,
  encoded: string,
): void {
  if (readRawRow(conn, tableName, scopeKey) !== encoded) {
    throw new CheckpointWriteError('SQLite failed to persist the journal record.', { scopeKey })
  }
}

/**
 * Creates a crash-durable `JournalStore` backed by Node's built-in `node:sqlite` (`DatabaseSync`).
 * Configures `PRAGMA journal_mode = WAL`, `PRAGMA synchronous = FULL`, and uses `BEGIN IMMEDIATE`
 * transactions for atomic claim, settlement, and clear operations.
 *
 * @public
 */
export function createNodeSqliteJournalStore(
  options: NodeSqliteJournalStoreOptions,
): NodeSqliteJournalStore {
  const { tableName, busyTimeoutMs, isMemoryPath, durability } = resolveNodeSqliteConfig(options)
  const ownsDatabase = options.database === undefined

  const queue = new SerialQueue()
  const ownership = resolveNodeSqliteOwnership(options)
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
    durability,
    ownership,
    read<Payload = unknown, Output = unknown>(
      scopeKey: string,
    ): Promise<JournalRecord<Payload, Output> | null> {
      return queue.run(async () => {
        try {
          assertValidScopeKey(scopeKey)
          const conn = await ensureReady()
          const raw = readRawRow(conn, tableName, scopeKey)
          return raw === null ? null : decodeJournalRecord<Payload, Output>(scopeKey, raw)
        } catch (caught: unknown) {
          wrapStorageError(caught, scopeKey)
        }
      })
    },
    list<Payload = unknown, Output = unknown>(
      prefix = '',
    ): Promise<readonly JournalRecord<Payload, Output>[]> {
      return queue.run(async () => {
        try {
          const conn = await ensureReady()
          return listNodeRows<Payload, Output>(conn, tableName, prefix)
        } catch (caught: unknown) {
          wrapStorageError(caught, prefix || undefined)
        }
      })
    },
    claim<Payload = unknown, Output = unknown>(
      request: ClaimRequest<Payload>,
    ): Promise<JournalRecord<Payload, Output>> {
      return queue.run(async () => {
        try {
          assertValidScopeKey(request.scopeKey)
          const conn = await ensureReady()
          return withImmediateTransaction(conn, () => {
            const raw = readRawRow(conn, tableName, request.scopeKey)
            const existing = raw === null ? null : decodeJournalRecord(request.scopeKey, raw)
            const next = computeClaimRecord<Payload, Output>(existing, request)
            const encoded = serializeCheckedRecord(request.scopeKey, next)
            conn
              .prepare(
                `INSERT INTO "${tableName}" (scope_key, record_json, updated_at_ms) VALUES (?, ?, ?) ON CONFLICT(scope_key) DO UPDATE SET record_json = excluded.record_json, updated_at_ms = excluded.updated_at_ms`,
              )
              .run(request.scopeKey, encoded, next.updatedAtMs)
            verifyStoredRecord(conn, tableName, next.scopeKey, encoded)
            return next
          })
        } catch (caught: unknown) {
          wrapStorageError(caught, request.scopeKey)
        }
      })
    },
    settle<Payload = unknown, Output = unknown>(
      request: SettleRequest<Output>,
    ): Promise<JournalRecord<Payload, Output>> {
      return queue.run(async () => {
        try {
          assertValidScopeKey(request.scopeKey)
          const conn = await ensureReady()
          return withImmediateTransaction(conn, () => {
            const raw = readRawRow(conn, tableName, request.scopeKey)
            const existing = raw === null ? null : decodeJournalRecord(request.scopeKey, raw)
            const next = computeSettledRecord<Payload, Output>(existing, request)
            const encoded = serializeCheckedRecord(request.scopeKey, next)
            conn
              .prepare(
                `UPDATE "${tableName}" SET record_json = ?, updated_at_ms = ? WHERE scope_key = ?`,
              )
              .run(encoded, next.updatedAtMs, request.scopeKey)
            verifyStoredRecord(conn, tableName, next.scopeKey, encoded)
            return next
          })
        } catch (caught: unknown) {
          wrapStorageError(caught, request.scopeKey)
        }
      })
    },
    clear(
      scopeKey: string,
      expectedRevision: string,
      clearOptions?: ClearRecordOptions,
    ): Promise<void> {
      return queue.run(async () => {
        try {
          assertValidScopeKey(scopeKey)
          const conn = await ensureReady()
          withImmediateTransaction(conn, () => {
            const raw = readRawRow(conn, tableName, scopeKey)
            const existing = raw === null ? null : decodeJournalRecord(scopeKey, raw)
            assertCanClearRecord(
              scopeKey,
              existing,
              expectedRevision,
              clearOptions?.allowQuarantined === true,
            )
            conn.prepare(`DELETE FROM "${tableName}" WHERE scope_key = ?`).run(scopeKey)
          })
        } catch (caught: unknown) {
          wrapStorageError(caught, scopeKey)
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
