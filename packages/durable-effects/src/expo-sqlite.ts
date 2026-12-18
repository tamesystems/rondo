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
const EXPO_SQLITE_SPECIFIER = 'expo-sqlite'

/**
 * Scalar SQL parameter type accepted by `expo-sqlite` queries.
 *
 * @public
 */
export type ExpoSqlParam = string | number

/**
 * Minimal structural subset of `expo-sqlite`'s exclusive transaction connection handle passed to
 * `withExclusiveTransactionAsync(txn)`. All SQL inside an exclusive transaction MUST run on `txn`.
 *
 * @public
 */
export interface ExpoSqliteTransactionLike {
  execAsync(sql: string): Promise<void>
  getAllAsync(sql: string, ...params: readonly ExpoSqlParam[]): Promise<readonly unknown[]>
  runAsync(sql: string, ...params: readonly ExpoSqlParam[]): Promise<unknown>
}

/**
 * Minimal structural subset of `expo-sqlite`'s `SQLiteDatabase` so consumers compile cleanly
 * even when `expo-sqlite` is not installed.
 *
 * @public
 */
export interface ExpoSqliteDatabaseLike extends ExpoSqliteTransactionLike {
  withTransactionAsync(run: () => Promise<void>): Promise<void>
  readonly withExclusiveTransactionAsync?:
    | ((run: (txn: ExpoSqliteTransactionLike) => Promise<void>) => Promise<void>)
    | undefined
}

/**
 * Options for `createExpoSqliteJournalStore`.
 *
 * @public
 */
export interface ExpoSqliteJournalStoreOptions {
  readonly tableName?: string | undefined
  readonly busyTimeoutMs?: number | undefined
}

/**
 * Expo SQLite `JournalStore` configured with `PRAGMA journal_mode = WAL` and
 * `PRAGMA synchronous = FULL`.
 *
 * Explicitly reports `durability: 'best-effort'` until the physical Android handheld crash
 * durability matrix passes; callers dispatching mutations on this store must opt in with
 * `allowBestEffortMutations: true`.
 *
 * @public
 */
export interface ExpoSqliteJournalStore extends JournalStore {
  readonly durability: 'best-effort'
}

interface ExpoSqliteModuleLike {
  readonly openDatabaseAsync: (databaseName: string) => Promise<ExpoSqliteDatabaseLike>
}

function isExpoSqliteModule(value: unknown): value is ExpoSqliteModuleLike {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Readonly<Record<string, unknown>>)['openDatabaseAsync'] === 'function'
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

function runExclusiveTransaction(
  db: ExpoSqliteDatabaseLike,
  work: (txn: ExpoSqliteTransactionLike) => Promise<void>,
): Promise<void> {
  if (typeof db.withExclusiveTransactionAsync === 'function') {
    return db.withExclusiveTransactionAsync((txn) => work(txn ?? db))
  }
  return db.withTransactionAsync(() => work(db))
}

async function initializeExpoDatabase(
  db: ExpoSqliteDatabaseLike,
  tableName: string,
  busyTimeoutMs: number,
): Promise<void> {
  await db.execAsync(
    `PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = ${busyTimeoutMs};`,
  )
  const journalRows = await db.getAllAsync('PRAGMA journal_mode')
  const journalMode = readStringColumn(journalRows[0], 'journal_mode')?.toLowerCase()
  if (journalMode !== 'wal') {
    throw new CheckpointWriteError(
      `Expo SQLite WAL mode could not be enabled (got "${String(journalMode)}").`,
    )
  }
  const syncRows = await db.getAllAsync('PRAGMA synchronous')
  if (readNumberColumn(syncRows[0], 'synchronous') !== 2) {
    throw new CheckpointWriteError('Expo SQLite FULL synchronous durability could not be enabled.')
  }
  await runExclusiveTransaction(db, async (txn) => {
    await txn.execAsync(
      `CREATE TABLE IF NOT EXISTS "${tableName}" (scope_key TEXT PRIMARY KEY COLLATE BINARY NOT NULL, record_json TEXT NOT NULL, updated_at_ms INTEGER NOT NULL);`,
    )
  })
}

async function readRawRowAsync(
  db: ExpoSqliteTransactionLike,
  tableName: string,
  scopeKey: string,
): Promise<string | null> {
  const rows = await db.getAllAsync(
    `SELECT record_json FROM "${tableName}" WHERE scope_key = ? LIMIT 2`,
    scopeKey,
  )
  if (rows.length > 1) {
    throw new CheckpointWriteError('Multiple journal rows found for a single scopeKey.', {
      scopeKey,
    })
  }
  if (rows.length === 0) {
    return null
  }
  const json = readStringColumn(rows[0], 'record_json')
  if (json === undefined) {
    throw new CheckpointWriteError('Persisted SQLite journal row is missing record_json.', {
      scopeKey,
    })
  }
  return json
}

function wrapExpoError(caught: unknown, scopeKey?: string): never {
  if (isAttemptConflictError(caught) || isCheckpointWriteError(caught)) {
    throw caught
  }
  throw new CheckpointWriteError('Expo SQLite journal storage operation failed.', {
    cause: caught,
    scopeKey,
  })
}

const expoDatabaseOwnership = new WeakMap<ExpoSqliteDatabaseLike, Map<string, number>>()

function getExpoOwnershipCounts(database: ExpoSqliteDatabaseLike): Map<string, number> {
  let counts = expoDatabaseOwnership.get(database)
  if (counts === undefined) {
    counts = new Map<string, number>()
    expoDatabaseOwnership.set(database, counts)
  }
  return counts
}

async function listExpoRowsAsync<Payload, Output>(
  database: ExpoSqliteDatabaseLike,
  tableName: string,
  prefix: string,
): Promise<readonly JournalRecord<Payload, Output>[]> {
  const rows =
    prefix === ''
      ? await database.getAllAsync(
          `SELECT scope_key, record_json FROM "${tableName}" ORDER BY scope_key ASC`,
        )
      : await database.getAllAsync(
          `SELECT scope_key, record_json FROM "${tableName}" WHERE instr(CAST(scope_key AS BLOB), CAST(? AS BLOB)) = 1 ORDER BY scope_key ASC`,
          prefix,
        )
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

/**
 * Creates a `JournalStore` backed by an `expo-sqlite` database configured with
 * `PRAGMA journal_mode = WAL` and `PRAGMA synchronous = FULL`.
 *
 * Reports `durability: 'best-effort'` until verified on the physical Android device matrix.
 *
 * @public
 */
export function createExpoSqliteJournalStore(
  database: ExpoSqliteDatabaseLike,
  options?: ExpoSqliteJournalStoreOptions,
): ExpoSqliteJournalStore {
  const tableName = validateTableName(options?.tableName ?? DEFAULT_TABLE_NAME)
  const busyTimeoutMs = validateBusyTimeout(options?.busyTimeoutMs ?? DEFAULT_BUSY_TIMEOUT_MS)

  const queue = new SerialQueue()
  const ownership = createInProcessDispatchOwnership(getExpoOwnershipCounts(database))
  let initialized = false

  async function ensureReady(): Promise<void> {
    if (!initialized) {
      await initializeExpoDatabase(database, tableName, busyTimeoutMs)
      initialized = true
    }
  }

  return {
    durability: 'best-effort',
    ownership,
    read<Payload = unknown, Output = unknown>(
      scopeKey: string,
    ): Promise<JournalRecord<Payload, Output> | null> {
      return queue.run(async () => {
        try {
          assertValidScopeKey(scopeKey)
          await ensureReady()
          const raw = await readRawRowAsync(database, tableName, scopeKey)
          return raw === null ? null : decodeJournalRecord<Payload, Output>(scopeKey, raw)
        } catch (caught: unknown) {
          wrapExpoError(caught, scopeKey)
        }
      })
    },
    list<Payload = unknown, Output = unknown>(
      prefix = '',
    ): Promise<readonly JournalRecord<Payload, Output>[]> {
      return queue.run(async () => {
        try {
          await ensureReady()
          return await listExpoRowsAsync<Payload, Output>(database, tableName, prefix)
        } catch (caught: unknown) {
          wrapExpoError(caught, prefix || undefined)
        }
      })
    },
    claim<Payload = unknown, Output = unknown>(
      request: ClaimRequest<Payload>,
    ): Promise<JournalRecord<Payload, Output>> {
      return queue.run(async () => {
        try {
          assertValidScopeKey(request.scopeKey)
          await ensureReady()
          let claimed: JournalRecord<Payload, Output> | undefined
          await runExclusiveTransaction(database, async (txn) => {
            const raw = await readRawRowAsync(txn, tableName, request.scopeKey)
            const existing = raw === null ? null : decodeJournalRecord(request.scopeKey, raw)
            const next = computeClaimRecord<Payload, Output>(existing, request)
            const encoded = serializeCheckedRecord(request.scopeKey, next)
            await txn.runAsync(
              `INSERT INTO "${tableName}" (scope_key, record_json, updated_at_ms) VALUES (?, ?, ?) ON CONFLICT(scope_key) DO UPDATE SET record_json = excluded.record_json, updated_at_ms = excluded.updated_at_ms`,
              request.scopeKey,
              encoded,
              next.updatedAtMs,
            )
            if ((await readRawRowAsync(txn, tableName, next.scopeKey)) !== encoded) {
              throw new CheckpointWriteError('Expo SQLite failed to persist the journal record.', {
                scopeKey: next.scopeKey,
              })
            }
            claimed = next
          })
          if (claimed === undefined) {
            throw new CheckpointWriteError('Expo SQLite claim transaction did not complete.', {
              scopeKey: request.scopeKey,
            })
          }
          return claimed
        } catch (caught: unknown) {
          wrapExpoError(caught, request.scopeKey)
        }
      })
    },
    settle<Payload = unknown, Output = unknown>(
      request: SettleRequest<Output>,
    ): Promise<JournalRecord<Payload, Output>> {
      return queue.run(async () => {
        try {
          assertValidScopeKey(request.scopeKey)
          await ensureReady()
          let settled: JournalRecord<Payload, Output> | undefined
          await runExclusiveTransaction(database, async (txn) => {
            const raw = await readRawRowAsync(txn, tableName, request.scopeKey)
            const existing = raw === null ? null : decodeJournalRecord(request.scopeKey, raw)
            const next = computeSettledRecord<Payload, Output>(existing, request)
            const encoded = serializeCheckedRecord(request.scopeKey, next)
            await txn.runAsync(
              `UPDATE "${tableName}" SET record_json = ?, updated_at_ms = ? WHERE scope_key = ?`,
              encoded,
              next.updatedAtMs,
              request.scopeKey,
            )
            if ((await readRawRowAsync(txn, tableName, next.scopeKey)) !== encoded) {
              throw new CheckpointWriteError('Expo SQLite failed to persist the journal record.', {
                scopeKey: next.scopeKey,
              })
            }
            settled = next
          })
          if (settled === undefined) {
            throw new CheckpointWriteError('Expo SQLite settle transaction did not complete.', {
              scopeKey: request.scopeKey,
            })
          }
          return settled
        } catch (caught: unknown) {
          wrapExpoError(caught, request.scopeKey)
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
          await ensureReady()
          await runExclusiveTransaction(database, async (txn) => {
            const raw = await readRawRowAsync(txn, tableName, scopeKey)
            const existing = raw === null ? null : decodeJournalRecord(scopeKey, raw)
            assertCanClearRecord(
              scopeKey,
              existing,
              expectedRevision,
              clearOptions?.allowQuarantined === true,
            )
            await txn.runAsync(`DELETE FROM "${tableName}" WHERE scope_key = ?`, scopeKey)
          })
        } catch (caught: unknown) {
          wrapExpoError(caught, scopeKey)
        }
      })
    },
  }
}

/**
 * Convenience helper that dynamically imports optional peer `expo-sqlite`, opens `databaseName`,
 * and wraps it in `createExpoSqliteJournalStore`.
 *
 * @public
 */
export async function openExpoSqliteJournalStore(
  databaseName: string,
  options?: ExpoSqliteJournalStoreOptions,
): Promise<ExpoSqliteJournalStore> {
  if (databaseName.trim().length === 0) {
    throw new CheckpointWriteError('Expo SQLite databaseName must be a non-empty string.')
  }
  let mod: unknown
  try {
    mod = await import(EXPO_SQLITE_SPECIFIER)
  } catch (caught: unknown) {
    throw new CheckpointWriteError('Optional peer dependency "expo-sqlite" could not be loaded.', {
      cause: caught,
    })
  }
  if (!isExpoSqliteModule(mod)) {
    throw new CheckpointWriteError('Loaded "expo-sqlite" module does not export openDatabaseAsync.')
  }
  const db = await mod.openDatabaseAsync(databaseName)
  return createExpoSqliteJournalStore(db, options)
}
