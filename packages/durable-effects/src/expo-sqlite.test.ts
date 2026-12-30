import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { describe, expect, it, vi } from 'vite-plus/test'

import {
  createExpoSqliteCasKv,
  type CasResult,
  createExpoSqliteJournalStore,
  type ExpoSqliteCasKv,
  type ExpoSqlParam,
  type ExpoSqliteDatabaseLike,
  type ExpoSqliteTransactionLike,
} from './expo-sqlite.ts'
import { isCheckpointWriteError, isDurabilityPolicyError, runDurableEffect } from './index.ts'
import { runCasKvConformance, runJournalStoreConformance } from './testing.ts'

interface FakeExpoRow {
  readonly record_json: string
  readonly updated_at_ms: number
  readonly write_seq?: number
}

interface FakeExpoDb {
  readonly db: ExpoSqliteDatabaseLike
  readonly rows: Map<string, FakeExpoRow>
  readonly pragmasExecuted: string[]
}

function queryFakeExpoRows(
  map: Map<string, FakeExpoRow>,
  sql: string,
  params: readonly ExpoSqlParam[],
): readonly unknown[] {
  if (sql.includes('pragma_table_info')) {
    return [{ n: 1 }]
  }
  if (sql.includes('SELECT scope_key, record_json')) {
    const prefix = params.length > 0 ? String(params[0] ?? '') : ''
    return Array.from(map.entries())
      .filter(([k]) => k.startsWith(prefix))
      .sort(([a], [b]) => {
        if (a < b) {
          return -1
        }
        return a > b ? 1 : 0
      })
      .map(([scope_key, row]) => ({
        scope_key,
        record_json: row.record_json,
        updated_at_ms: row.updated_at_ms,
        write_seq: row.write_seq ?? 0,
      }))
  }
  if (sql.includes('SELECT record_json')) {
    const key = String(params[0] ?? '')
    const row = map.get(key)
    return row === undefined
      ? []
      : [
          {
            record_json: row.record_json,
            updated_at_ms: row.updated_at_ms,
            write_seq: row.write_seq ?? 0,
          },
        ]
  }
  return []
}

function fakeExpoRow(
  json: ExpoSqlParam | undefined,
  updatedAtMs: ExpoSqlParam | undefined,
  writeSeq: ExpoSqlParam | undefined,
): FakeExpoRow {
  return {
    record_json: String(json ?? ''),
    updated_at_ms: Number(updatedAtMs ?? 0),
    write_seq: Number(writeSeq ?? 0),
  }
}

function applyFakeExpoSql(
  target: Map<string, FakeExpoRow>,
  sql: string,
  params: readonly ExpoSqlParam[],
): void {
  if (sql.startsWith('INSERT INTO')) {
    target.set(String(params[0] ?? ''), fakeExpoRow(params[1], params[2], params[3]))
  } else if (sql.startsWith('UPDATE')) {
    target.set(String(params[3] ?? ''), fakeExpoRow(params[0], params[1], params[2]))
  } else if (sql.startsWith('DELETE FROM')) {
    target.delete(String(params[0] ?? ''))
  }
}

function readFakePragmaRows(
  sql: string,
  options: {
    readonly journalMode?: string
    readonly synchronous?: number
    readonly fullFsync?: number
    readonly quickCheck?: () => string
  } = {},
): readonly unknown[] | undefined {
  const { journalMode = 'wal', synchronous = 2, fullFsync = 1, quickCheck } = options
  if (sql === 'PRAGMA journal_mode') {
    return [{ journal_mode: journalMode }]
  }
  if (sql === 'PRAGMA synchronous') {
    return [{ synchronous }]
  }
  if (sql === 'PRAGMA fullfsync') {
    return [{ fullfsync: fullFsync }]
  }
  if (sql === 'PRAGMA quick_check') {
    return [{ quick_check: quickCheck ? quickCheck() : 'ok' }]
  }
  return undefined
}

function createFakeExpoDatabase(options?: {
  readonly journalMode?: string
  readonly synchronous?: number
  readonly fullFsync?: number
  readonly quickCheck?: () => string
  readonly ignoreWrite?: (sql: string) => boolean
  readonly throwOnRun?: (sql: string) => Error | undefined
  readonly omitExclusiveTransaction?: boolean
  readonly onExclusiveTransactionCalled?: () => void
}): FakeExpoDb {
  const rows = new Map<string, FakeExpoRow>()
  const pragmasExecuted: string[] = []
  let lastWriteSeq = 0
  let activeSnapshot: Map<string, FakeExpoRow> | undefined

  const currentMap = (): Map<string, FakeExpoRow> => activeSnapshot ?? rows

  const makeExecutor = (): ExpoSqliteTransactionLike => ({
    async execAsync(sql: string): Promise<void> {
      pragmasExecuted.push(sql)
      const trimmed = sql.trim().toUpperCase()
      if (trimmed === 'BEGIN IMMEDIATE') {
        activeSnapshot = new Map(rows)
        return
      }
      if (trimmed === 'COMMIT') {
        if (activeSnapshot !== undefined) {
          rows.clear()
          for (const [k, v] of activeSnapshot.entries()) {
            rows.set(k, v)
          }
          activeSnapshot = undefined
        }
        return
      }
      if (trimmed === 'ROLLBACK') {
        activeSnapshot = undefined
      }
    },
    async getAllAsync(
      sql: string,
      ...params: readonly ExpoSqlParam[]
    ): Promise<readonly unknown[]> {
      if (sql.includes('RETURNING last_seq')) {
        lastWriteSeq += 1
        return [{ last_seq: lastWriteSeq }]
      }
      return readFakePragmaRows(sql, options) ?? queryFakeExpoRows(currentMap(), sql, params)
    },
    async runAsync(sql: string, ...params: readonly ExpoSqlParam[]): Promise<unknown> {
      const thrown = options?.throwOnRun?.(sql)
      if (thrown !== undefined) {
        throw thrown
      }
      if (options?.ignoreWrite?.(sql) === true) {
        return {}
      }
      applyFakeExpoSql(currentMap(), sql, params)
      return {}
    },
  })

  const outerExec = makeExecutor()

  const db: ExpoSqliteDatabaseLike = {
    execAsync: (sql) => outerExec.execAsync(sql),
    getAllAsync: (sql, ...params) => outerExec.getAllAsync(sql, ...params),
    runAsync: (sql, ...params) => outerExec.runAsync(sql, ...params),
    async withTransactionAsync(run: () => Promise<void>): Promise<void> {
      await outerExec.execAsync('BEGIN IMMEDIATE')
      try {
        await run()
        await outerExec.execAsync('COMMIT')
      } catch (err) {
        await outerExec.execAsync('ROLLBACK')
        throw err
      }
    },
    ...(options?.omitExclusiveTransaction === true
      ? {}
      : {
          async withExclusiveTransactionAsync(
            run: (txn: ExpoSqliteTransactionLike) => Promise<void>,
          ): Promise<void> {
            options?.onExclusiveTransactionCalled?.()
            await run(outerExec)
          },
        }),
  }

  return { db, rows, pragmasExecuted }
}

runCasKvConformance(
  'expo-sqlite (WAL+FULL)',
  () => {
    const fake = createFakeExpoDatabase()
    const kv: ExpoSqliteCasKv = createExpoSqliteCasKv(fake.db)
    return { kv }
  },
  { describe, it },
)

runJournalStoreConformance(
  'expo-sqlite (WAL+FULL, best-effort tier)',
  () => {
    const fake = createFakeExpoDatabase()
    const store = createExpoSqliteJournalStore(fake.db)
    return {
      store,
      seedCorruptRaw: (scopeKey, rawJson) => {
        fake.rows.set(scopeKey, { record_json: rawJson, updated_at_ms: 1 })
      },
    }
  },
  { describe, it },
)

describe('expo-sqlite durability tier and PRAGMA enforcement', () => {
  it('explicitly reports best-effort durability and refuses mutations without allowBestEffortMutations', async () => {
    const fake = createFakeExpoDatabase()
    const store = createExpoSqliteJournalStore(fake.db)

    expect(store.durability).toBe('best-effort')

    let dispatched = false
    await expect(
      runDurableEffect({
        store,
        scopeKey: 'handheld:scan-1',
        payload: { barcode: '00123' },
        dispatch: async () => {
          dispatched = true
          return { outcome: 'confirmed', output: true }
        },
      }),
    ).rejects.toSatisfy(isDurabilityPolicyError)
    expect(dispatched).toBe(false)

    const optedIn = await runDurableEffect({
      store,
      scopeKey: 'handheld:scan-1',
      payload: { barcode: '00123' },
      allowBestEffortMutations: true,
      dispatch: async () => {
        dispatched = true
        return { outcome: 'confirmed', output: { ok: true } }
      },
    })
    expect(optedIn.outcome).toBe('confirmed')
    expect(dispatched).toBe(true)
    expect(
      fake.pragmasExecuted.some(
        (sql) =>
          sql.includes('PRAGMA journal_mode = WAL') && sql.includes('PRAGMA synchronous = FULL'),
      ),
    ).toBe(true)
  })

  it('fails closed with CheckpointWriteError when WAL or FULL synchronous cannot be verified', async () => {
    const nonWal = createFakeExpoDatabase({ journalMode: 'delete', synchronous: 2 })
    const nonWalStore = createExpoSqliteJournalStore(nonWal.db)
    await expect(nonWalStore.read('k1')).rejects.toSatisfy(isCheckpointWriteError)

    const nonFull = createFakeExpoDatabase({ journalMode: 'wal', synchronous: 1 })
    const nonFullStore = createExpoSqliteJournalStore(nonFull.db)
    await expect(nonFullStore.read('k1')).rejects.toSatisfy(isCheckpointWriteError)
  })

  it('returns ambiguous on post-write verification failure or thrown transaction error and falls back to withTransactionAsync', async () => {
    const faults: { ignoreSql?: string | undefined; throwErr?: Error | undefined } = {}
    const fake = createFakeExpoDatabase({
      ignoreWrite: (sql) => faults.ignoreSql !== undefined && sql.startsWith(faults.ignoreSql),
      throwOnRun: () => faults.throwErr,
    })
    const kv = createExpoSqliteCasKv(fake.db)

    faults.ignoreSql = 'INSERT INTO'
    const failedInsert = await kv.cas('k:insert', null, 'v1')
    expect(failedInsert.status).toBe('ambiguous')
    expect(await kv.get('k:insert')).toBeNull()

    faults.ignoreSql = undefined
    const created = await kv.cas('k:update', null, 'v1')
    expect(created.status).toBe('committed')
    const rev1 = created.status === 'committed' && created.revision !== null ? created.revision : ''

    faults.ignoreSql = 'UPDATE'
    const failedUpdate = await kv.cas('k:update', rev1, 'v2')
    expect(failedUpdate.status).toBe('ambiguous')
    expect((await kv.get('k:update'))?.value).toBe('v1')

    faults.ignoreSql = 'DELETE FROM'
    const failedDelete = await kv.cas('k:update', rev1, null)
    expect(failedDelete.status).toBe('ambiguous')
    expect((await kv.get('k:update'))?.value).toBe('v1')

    faults.ignoreSql = undefined
    const ioErr = new Error('sqlite disk full')
    faults.throwErr = ioErr
    const thrownOutcome = await kv.cas('k:update', rev1, 'v3')
    expect(thrownOutcome.status).toBe('ambiguous')
    if (thrownOutcome.status === 'ambiguous') {
      expect(thrownOutcome.cause).toBe(ioErr)
    }

    const fallbackFake = createFakeExpoDatabase({ omitExclusiveTransaction: true })
    const fallbackKv = createExpoSqliteCasKv(fallbackFake.db)
    const fallbackRes = await fallbackKv.cas('k:fallback', null, 'ok')
    expect(fallbackRes.status).toBe('committed')
    expect((await fallbackKv.get('k:fallback'))?.value).toBe('ok')
  })

  it('delegates createExpoSqliteJournalStore to createJournalStore and exposes typed data store', async () => {
    const fake = createFakeExpoDatabase()
    const store = createExpoSqliteJournalStore(fake.db)

    expect(store.data).toBeDefined()
    const saved = await store.data.putData('draft:scan-1', { qty: 4 }, { ifMatch: null })
    expect(saved.key).toBe('draft:scan-1')
    expect(await store.data.getData<{ qty: number }>('draft:scan-1')).toEqual({
      status: 'ok',
      key: 'draft:scan-1',
      value: { qty: 4 },
      revision: saved.revision,
    })
  })

  it('advances updated_at_ms monotonically under frozen nowMs across separate ExpoSqliteCasKv instances after delete+recreate', async () => {
    const fake = createFakeExpoDatabase()
    const kvA = createExpoSqliteCasKv(fake.db)
    const kvB = createExpoSqliteCasKv(fake.db)

    const first = await kvA.cas('aba:expo', null, 'same', { nowMs: 100 })
    expect(first.status).toBe('committed')
    if (first.status !== 'committed' || first.revision === null) {
      throw new Error('Expected first commit')
    }
    expect(await kvA.cas('aba:expo', first.revision, null, { nowMs: 100 })).toEqual({
      status: 'committed',
      revision: null,
    })
    const second = await kvB.cas('aba:expo', null, 'same', { nowMs: 100 })
    expect(second.status).toBe('committed')
    if (second.status !== 'committed' || second.revision === null) {
      throw new Error('Expected second commit')
    }
    expect(second.revision).not.toBe(first.revision)
    expect(await kvA.cas('aba:expo', first.revision, 'stale', { nowMs: 100 })).toEqual({
      status: 'conflict',
    })
  })

  it('commits on a single serialized BEGIN IMMEDIATE connection (never withExclusiveTransactionAsync), verifies fullfsync, and runs PRAGMA quick_check after ambiguous I/O failure', async () => {
    let exclusiveCalls = 0
    let quickCheckVerdict = 'ok'
    let failNextWrite = false
    const fake = createFakeExpoDatabase({
      fullFsync: 1,
      quickCheck: () => quickCheckVerdict,
      throwOnRun: () => (failNextWrite ? new Error('SQLITE_IOERR') : undefined),
      onExclusiveTransactionCalled: () => {
        exclusiveCalls += 1
      },
    })
    const kv = createExpoSqliteCasKv(fake.db, { enableFullFsync: true })

    const res1 = await kv.cas('single-writer:1', null, 'v1')
    expect(res1.status).toBe('committed')
    expect(exclusiveCalls).toBe(0)
    expect(fake.pragmasExecuted).toContain('BEGIN IMMEDIATE')
    expect(fake.pragmasExecuted).toContain('COMMIT')
    expect(fake.pragmasExecuted.some((sql) => sql.includes('PRAGMA fullfsync = ON'))).toBe(true)

    failNextWrite = true
    const failed = await kv.cas('single-writer:2', null, 'v2')
    expect(failed.status).toBe('ambiguous')
    expect(fake.pragmasExecuted).toContain('ROLLBACK')

    failNextWrite = false
    quickCheckVerdict = 'row 1 missing from index'
    await expect(kv.get('single-writer:1')).rejects.toSatisfy(isCheckpointWriteError)

    quickCheckVerdict = 'ok'
    expect((await kv.get('single-writer:1'))?.value).toBe('v1')

    const badFsync = createFakeExpoDatabase({ fullFsync: 0 })
    const badFsyncKv = createExpoSqliteCasKv(badFsync.db, { enableFullFsync: true })
    await expect(badFsyncKv.get('k')).rejects.toSatisfy(isCheckpointWriteError)
  })
})

// Real SQLite behind the expo-sqlite surface; a restart re-imports the module and reopens the file,
// so only state persisted in SQLite survives it.
function openRealExpoDatabase(dbPath: string): ExpoSqliteDatabaseLike & { close(): void } {
  const db = new DatabaseSync(dbPath)
  return {
    execAsync: async (sql) => db.exec(sql),
    runAsync: async (sql, ...params) => db.prepare(sql).run(...params),
    getAllAsync: async (sql, ...params) => db.prepare(sql).all(...params),
    async withTransactionAsync(work) {
      db.exec('BEGIN IMMEDIATE')
      try {
        await work()
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    },
    close: () => db.close(),
  }
}

async function restartExpoSqliteModule(dbPath: string) {
  vi.resetModules()
  const { createExpoSqliteCasKv: create } = await import('./expo-sqlite.ts')
  const db = openRealExpoDatabase(dbPath)
  return { kv: create(db), close: () => db.close() }
}

function committedRevision(result: CasResult): string {
  if (result.status !== 'committed' || result.revision === null) {
    throw new Error(`Expected a committed write, got ${JSON.stringify(result)}`)
  }
  return result.revision
}

describe('expo-sqlite cross-restart revision ABA (M2)', () => {
  const now = () => 1700000000000

  it('never reissues a revision for A -> B -> restart -> A, or after delete -> restart -> A, under a frozen clock', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'durable-effects-expo-restart-'))
    const dbPath = join(dir, 'restart.db')
    try {
      const first = await restartExpoSqliteModule(dbPath)
      const firstA = committedRevision(await first.kv.cas('k', null, 'A', { nowMs: now() }))
      const b = committedRevision(await first.kv.cas('k', firstA, 'B', { nowMs: now() }))
      first.close()

      const second = await restartExpoSqliteModule(dbPath)
      const secondA = committedRevision(await second.kv.cas('k', b, 'A', { nowMs: now() }))
      expect(secondA).not.toBe(firstA)
      expect(await second.kv.cas('k', firstA, 'stale', { nowMs: now() })).toEqual({
        status: 'conflict',
      })
      expect(await second.kv.cas('k', secondA, null, { nowMs: now() })).toEqual({
        status: 'committed',
        revision: null,
      })
      second.close()

      const third = await restartExpoSqliteModule(dbPath)
      try {
        const thirdA = committedRevision(await third.kv.cas('k', null, 'A', { nowMs: now() }))
        expect([firstA, secondA]).not.toContain(thirdA)
        expect(await third.kv.cas('k', firstA, 'stale', { nowMs: now() })).toEqual({
          status: 'conflict',
        })
      } finally {
        third.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('migrates a table created without write_seq and never reissues its pre-migration revisions', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'durable-effects-expo-migrate-'))
    const dbPath = join(dir, 'legacy.db')
    const raw = new DatabaseSync(dbPath)
    raw.exec(
      'CREATE TABLE "durable_effects_journal" (scope_key TEXT PRIMARY KEY COLLATE BINARY NOT NULL, record_json TEXT NOT NULL, updated_at_ms INTEGER NOT NULL)',
    )
    raw.prepare('INSERT INTO "durable_effects_journal" VALUES (?, ?, ?)').run('k', 'A', now())
    raw.close()
    try {
      const first = await restartExpoSqliteModule(dbPath)
      const legacy = await first.kv.get('k')
      expect(legacy?.value).toBe('A')
      const legacyRevision = legacy!.revision
      expect(await first.kv.cas('k', legacyRevision, null, { nowMs: now() })).toEqual({
        status: 'committed',
        revision: null,
      })
      first.close()
      const second = await restartExpoSqliteModule(dbPath)
      try {
        const rewritten = committedRevision(await second.kv.cas('k', null, 'A', { nowMs: now() }))
        expect(rewritten).not.toBe(legacyRevision)
        expect(await second.kv.cas('k', legacyRevision, 'stale', { nowMs: now() })).toEqual({
          status: 'conflict',
        })
      } finally {
        second.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
