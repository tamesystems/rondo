import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { describe, expect, it } from 'vite-plus/test'

import {
  isAttemptConflictError,
  isCheckpointWriteError,
  reconcileAttempt,
  runDurableEffect,
} from './index.ts'
import { createNodeSqliteJournalStore } from './node-sqlite.ts'
import { runJournalStoreConformance } from './testing.ts'

runJournalStoreConformance(
  'node-sqlite (temp file WAL+FULL)',
  () => {
    const dir = mkdtempSync(join(tmpdir(), 'durable-effects-sqlite-'))
    const dbPath = join(dir, 'journal.db')
    const store = createNodeSqliteJournalStore({ path: dbPath })
    return {
      store,
      seedCorruptRaw: async (scopeKey, rawJson) => {
        // Trigger schema initialization first via read, then inject raw corrupt JSON directly.
        await store.read(scopeKey)
        const rawDb = new DatabaseSync(dbPath)
        try {
          rawDb
            .prepare(
              'INSERT INTO "durable_effects_journal" (scope_key, record_json, updated_at_ms) VALUES (?, ?, ?) ON CONFLICT(scope_key) DO UPDATE SET record_json = excluded.record_json',
            )
            .run(scopeKey, rawJson, 1)
        } finally {
          rawDb.close()
        }
      },
      cleanup: async () => {
        await store.close()
        rmSync(dir, { recursive: true, force: true })
      },
    }
  },
  { describe, it },
)

runJournalStoreConformance(
  'node-sqlite (:memory:)',
  () => {
    const store = createNodeSqliteJournalStore({ path: ':memory:' })
    return {
      store,
      cleanup: async () => {
        await store.close()
      },
    }
  },
  { describe, it },
)

describe('node-sqlite specific durability & configuration checks', () => {
  it('enables WAL + FULL synchronous mode on file-backed DB and persists across close/reopen', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'durable-effects-reopen-'))
    const dbPath = join(dir, 'persist.db')
    const storeA = createNodeSqliteJournalStore({ path: dbPath })
    try {
      const res = await runDurableEffect({
        store: storeA,
        scopeKey: 'persist:1',
        payload: { po: '45001' },
        dispatch: async () => ({ outcome: 'confirmed', output: { receipt: 'RC-9' } }),
      })
      expect(res.outcome).toBe('confirmed')
      await storeA.close()

      // Verify SQLite journal_mode is actually WAL on disk
      const inspectDb = new DatabaseSync(dbPath)
      try {
        const mode = inspectDb.prepare('PRAGMA journal_mode').get() as { journal_mode?: string }
        expect(mode.journal_mode?.toLowerCase()).toBe('wal')
      } finally {
        inspectDb.close()
      }

      // Reopen a fresh store instance and read back the durable record
      const storeB = createNodeSqliteJournalStore({ path: dbPath })
      try {
        const loaded = await storeB.read<{ po: string }, { receipt: string }>('persist:1')
        expect(loaded?.status).toBe('confirmed')
        expect(loaded?.payload.po).toBe('45001')
        expect(loaded?.output?.receipt).toBe('RC-9')
      } finally {
        await storeB.close()
      }
    } finally {
      await storeA.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects invalid table names, missing path/database, and operations after close', async () => {
    expect(() => createNodeSqliteJournalStore({})).toThrow()
    expect(() =>
      createNodeSqliteJournalStore({ path: ':memory:', tableName: 'bad; DROP TABLE x' }),
    ).toThrow()

    const store = createNodeSqliteJournalStore({ path: ':memory:' })
    await store.close()
    await expect(store.read('after-close')).rejects.toSatisfy(isCheckpointWriteError)
  })

  it('shares backend-scoped dispatch ownership across separate handles targeting the same SQLite DB path', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'durable-effects-shared-own-'))
    const dbPath = join(dir, 'shared.db')
    const handleA = createNodeSqliteJournalStore({ path: dbPath })
    const handleB = createNodeSqliteJournalStore({ path: dbPath })
    try {
      let releaseDispatch!: (outcome: {
        readonly outcome: 'confirmed'
        readonly output: string
      }) => void
      let markInFlight!: () => void
      const inFlightReady = new Promise<void>((resolve) => {
        markInFlight = resolve
      })

      const running = runDurableEffect<{ readonly order: number }, string>({
        store: handleA,
        scopeKey: 'shared-db:order-1',
        payload: { order: 1 },
        dispatch: async () => {
          markInFlight()
          return await new Promise<{ readonly outcome: 'confirmed'; readonly output: string }>(
            (resolve) => {
              releaseDispatch = resolve
            },
          )
        },
      })

      await inFlightReady
      const pending = await handleB.read('shared-db:order-1')
      expect(pending?.status).toBe('pending')

      let reconcilerCalls = 0
      await expect(
        reconcileAttempt({
          store: handleB,
          scopeKey: 'shared-db:order-1',
          attemptId: pending!.attemptId,
          expectedRevision: pending!.revision,
          reconciler: async () => {
            reconcilerCalls += 1
            return { verdict: 'absent' }
          },
        }),
      ).rejects.toSatisfy(isAttemptConflictError)
      expect(reconcilerCalls).toBe(0)

      releaseDispatch({ outcome: 'confirmed', output: 'ok' })
      const done = await running
      expect(done.outcome).toBe('confirmed')
    } finally {
      await handleA.close()
      await handleB.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
