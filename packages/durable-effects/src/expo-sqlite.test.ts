import { describe, expect, it } from 'vite-plus/test'

import {
  createExpoSqliteJournalStore,
  type ExpoSqlParam,
  type ExpoSqliteDatabaseLike,
  type ExpoSqliteTransactionLike,
} from './expo-sqlite.ts'
import { isCheckpointWriteError, isDurabilityPolicyError, runDurableEffect } from './index.ts'
import { runJournalStoreConformance } from './testing.ts'

interface FakeExpoDb {
  readonly db: ExpoSqliteDatabaseLike
  readonly rows: Map<string, string>
  readonly pragmasExecuted: string[]
}

function queryFakeExpoRows(
  map: Map<string, string>,
  sql: string,
  params: readonly ExpoSqlParam[],
): readonly unknown[] {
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
      .map(([scope_key, record_json]) => ({ scope_key, record_json }))
  }
  if (sql.includes('SELECT record_json')) {
    const key = String(params[0] ?? '')
    const val = map.get(key)
    return val === undefined ? [] : [{ record_json: val }]
  }
  return []
}

function createFakeExpoDatabase(options?: {
  readonly journalMode?: string
  readonly synchronous?: number
}): FakeExpoDb {
  const rows = new Map<string, string>()
  const pragmasExecuted: string[] = []
  let activeSnapshot: Map<string, string> | undefined

  const currentMap = (): Map<string, string> => activeSnapshot ?? rows

  let inExclusiveTxn = false
  const assertNotOuterInTxn = (method: string): void => {
    if (inExclusiveTxn) {
      throw new Error(`Outer database.${method} called inside withExclusiveTransactionAsync!`)
    }
  }

  const makeExecutor = (isTxnHandle: boolean): ExpoSqliteTransactionLike => ({
    async execAsync(sql: string): Promise<void> {
      if (!isTxnHandle) {
        assertNotOuterInTxn('execAsync')
      }
      pragmasExecuted.push(sql)
    },
    async getAllAsync(
      sql: string,
      ...params: readonly ExpoSqlParam[]
    ): Promise<readonly unknown[]> {
      if (!isTxnHandle) {
        assertNotOuterInTxn('getAllAsync')
      }
      if (sql === 'PRAGMA journal_mode') {
        return [{ journal_mode: options?.journalMode ?? 'wal' }]
      }
      if (sql === 'PRAGMA synchronous') {
        return [{ synchronous: options?.synchronous ?? 2 }]
      }
      return queryFakeExpoRows(currentMap(), sql, params)
    },
    async runAsync(sql: string, ...params: readonly ExpoSqlParam[]): Promise<unknown> {
      if (!isTxnHandle) {
        assertNotOuterInTxn('runAsync')
      }
      const target = currentMap()
      if (sql.startsWith('INSERT INTO')) {
        target.set(String(params[0] ?? ''), String(params[1] ?? ''))
      } else if (sql.startsWith('UPDATE')) {
        target.set(String(params[2] ?? ''), String(params[0] ?? ''))
      } else if (sql.startsWith('DELETE FROM')) {
        target.delete(String(params[0] ?? ''))
      }
      return {}
    },
  })

  const outerExec = makeExecutor(false)
  const txnExec = makeExecutor(true)

  const db: ExpoSqliteDatabaseLike = {
    execAsync: (sql) => outerExec.execAsync(sql),
    getAllAsync: (sql, params) => outerExec.getAllAsync(sql, params),
    runAsync: (sql, params) => outerExec.runAsync(sql, params),
    async withTransactionAsync(run: () => Promise<void>): Promise<void> {
      activeSnapshot = new Map(rows)
      try {
        await run()
        rows.clear()
        for (const [k, v] of activeSnapshot.entries()) {
          rows.set(k, v)
        }
      } finally {
        activeSnapshot = undefined
      }
    },
    async withExclusiveTransactionAsync(
      run: (txn: ExpoSqliteTransactionLike) => Promise<void>,
    ): Promise<void> {
      activeSnapshot = new Map(rows)
      inExclusiveTxn = true
      try {
        await run(txnExec)
        rows.clear()
        for (const [k, v] of activeSnapshot.entries()) {
          rows.set(k, v)
        }
      } finally {
        inExclusiveTxn = false
        activeSnapshot = undefined
      }
    },
  }

  return { db, rows, pragmasExecuted }
}

runJournalStoreConformance(
  'expo-sqlite (WAL+FULL, best-effort tier)',
  () => {
    const fake = createFakeExpoDatabase()
    const store = createExpoSqliteJournalStore(fake.db)
    return {
      store,
      seedCorruptRaw: (scopeKey, rawJson) => {
        fake.rows.set(scopeKey, rawJson)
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
})
