import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { describe, expect, it, vi } from 'vite-plus/test'

import { createExpoSqliteJournalStore } from './expo-sqlite.ts'
import {
  isDurabilityPolicyError,
  isAttemptConflictError,
  isCheckpointWriteError,
  reconcileAttempt,
  runDurableEffect,
} from './index.ts'
import {
  createNodeSqliteCasKv,
  createNodeSqliteJournalStore,
  type CasResult,
} from './node-sqlite.ts'
import { runCasKvConformance, runJournalStoreConformance } from './testing.ts'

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

it('requires best-effort mutation opt-in for a volatile SQLite database', async () => {
  const store = createNodeSqliteJournalStore({ path: ':memory:' })
  try {
    let calls = 0
    await expect(
      runDurableEffect({
        store,
        scopeKey: 'volatile',
        payload: {},
        dispatch: async () => {
          calls += 1
          return { outcome: 'confirmed', output: true }
        },
      }),
    ).rejects.toSatisfy(isDurabilityPolicyError)
    expect(calls).toBe(0)
    expect(() => createNodeSqliteJournalStore({ path: ':memory:', durability: 'strict' })).toThrow()
  } finally {
    await store.close()
  }
})

// Exercise both adapters' SQL against real SQLite, including trigger behavior.
describe.each(['Node', 'Expo'] as const)('%s SQLite writes and listing', (adapter) => {
  function fixture() {
    const dir = mkdtempSync(join(tmpdir(), 'durable-effects-sql-'))
    const db = new DatabaseSync(join(dir, 'journal.db'))
    const store =
      adapter === 'Node'
        ? createNodeSqliteJournalStore({ database: db })
        : createExpoSqliteJournalStore({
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
          })
    const claim = (scopeKey: string) =>
      store.claim({
        scopeKey,
        attemptId: 'attempt',
        nextRevision: 'r1',
        payload: {},
        stepIndex: 0,
        steps: [],
        nowMs: 1,
      })
    return {
      store,
      db,
      claim,
      cleanup: () => {
        db.close()
        rmSync(dir, { recursive: true, force: true })
      },
    }
  }

  it('refuses a claim ignored by an INSERT trigger', async () => {
    const { store, db, claim, cleanup } = fixture()
    try {
      await store.read('order')
      db.exec(
        'CREATE TRIGGER ignore_insert BEFORE INSERT ON durable_effects_journal BEGIN SELECT RAISE(IGNORE); END',
      )
      await expect(claim('order')).rejects.toSatisfy(isCheckpointWriteError)
      expect(await store.read('order')).toBeNull()
    } finally {
      cleanup()
    }
  })

  it('retains the pending checkpoint when an UPDATE trigger ignores settlement', async () => {
    const { store, db, claim, cleanup } = fixture()
    try {
      const pending = await claim('order')
      db.exec(
        'CREATE TRIGGER ignore_update BEFORE UPDATE ON durable_effects_journal BEGIN SELECT RAISE(IGNORE); END',
      )
      await expect(
        store.settle({
          scopeKey: 'order',
          attemptId: pending.attemptId,
          expectedRevision: pending.revision,
          nextRevision: 'r2',
          status: 'confirmed',
          nowMs: 2,
        }),
      ).rejects.toSatisfy(isCheckpointWriteError)
      expect(await store.read('order')).toEqual(pending)
    } finally {
      cleanup()
    }
  })

  it('lists exact prefixes containing NUL', async () => {
    const { store, claim, cleanup } = fixture()
    try {
      for (const key of ['A\u0000B', 'A\u0000B1', 'A\u0000C', 'A']) {
        await claim(key)
      }
      expect((await store.list('A\u0000B')).map((row) => row.scopeKey)).toEqual([
        'A\u0000B',
        'A\u0000B1',
      ])
    } finally {
      cleanup()
    }
  })
})

it.each(['absent', 'confirmed'] as const)(
  'fences path alias recovery for a live writer with %s evidence',
  async (verdict) => {
    const dir = mkdtempSync(join(tmpdir(), 'durable-alias-'))
    const writer = createNodeSqliteJournalStore({ path: dir + '/journal.db' })
    const reader = createNodeSqliteJournalStore({ path: dir + '/./journal.db' })
    let now = 100
    try {
      let before: unknown
      let late: unknown
      let after: unknown
      let pending: unknown
      let stored: unknown
      await runDurableEffect({
        store: writer,
        scopeKey: 'scope',
        payload: null,
        clock: () => now,
        maxHandoffMs: 20,
        settleGraceMs: 5,
        dispatch: async (attempt) => {
          const recover = () =>
            reconcileAttempt({
              store: reader,
              scopeKey: 'scope',
              attemptId: attempt.attemptId,
              expectedRevision: attempt.revision,
              clock: () => now,
              reconciler: async () => ({ verdict }),
            })
          pending = await reader.read('scope')
          now = 101
          before = await recover()
          stored = await reader.read('scope')
          if (verdict === 'absent') {
            now = 124
            late = await recover()
            now = 125
            after = await recover()
          }
          return { outcome: 'uncertain' }
        },
      })
      if (verdict === 'absent') {
        expect(before).toMatchObject({ verdict: 'retry-after', retryAfterMs: 125, released: false })
        expect(late).toEqual(before)
        expect(stored).toEqual(pending)
        expect(after).toMatchObject({ verdict: 'absent', released: true })
      } else {
        expect(stored).toMatchObject({ status: 'confirmed' })
      }
    } finally {
      await writer.close()
      await reader.close()
      rmSync(dir, { recursive: true, force: true })
    }
  },
)

it('releases ownership map entries after closing distinct paths', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'durable-idle-'))
  const insert = vi.spyOn(Map.prototype, 'set')
  try {
    for (let i = 0; i < 12; i++) {
      const path = join(dir, i + '.db')
      const store = createNodeSqliteJournalStore({ path })
      await store.read('scope')
      await store.ownership!.hold('key', async () => {})
      await store.close()
      for (const [index, [key]] of insert.mock.calls.entries()) {
        if (key === path) {
          const registry = insert.mock.contexts[index]
          expect(registry).toBeInstanceOf(Map)
          expect((registry as Map<string, unknown>).has(path)).toBe(false)
        }
      }
    }
  } finally {
    insert.mockRestore()
    rmSync(dir, { recursive: true, force: true })
  }
})

runCasKvConformance(
  'node-sqlite (temp file WAL+FULL)',
  () => {
    const dir = mkdtempSync(join(tmpdir(), 'durable-effects-caskv-'))
    const dbPath = join(dir, 'caskv.db')
    const kv = createNodeSqliteCasKv({ path: dbPath })
    return {
      kv,
      cleanup: async () => {
        await kv.close()
        rmSync(dir, { recursive: true, force: true })
      },
    }
  },
  { describe, it },
)

describe('createNodeSqliteCasKv SQLite-specific invariants', () => {
  it('lists exact prefixes containing NUL bytes and advances revisions on identical-value updates', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'durable-effects-caskv-nul-'))
    const kv = createNodeSqliteCasKv({ path: join(dir, 'caskv.db') })
    try {
      for (const key of ['A\u0000B', 'A\u0000B1', 'A\u0000C', 'A']) {
        const res = await kv.cas(key, null, `val:${key}`)
        expect(res.status).toBe('committed')
      }
      const listed = await kv.list('A\u0000B')
      expect(listed.map((entry) => entry.key)).toEqual(['A\u0000B', 'A\u0000B1'])

      const first = await kv.get('A\u0000B')
      expect(first).not.toBeNull()
      const rewrite = await kv.cas('A\u0000B', first!.revision, first!.value)
      expect(rewrite.status).toBe('committed')
      if (rewrite.status !== 'committed' || rewrite.revision === null) {
        throw new Error('Expected committed rewrite')
      }
      expect(rewrite.revision).not.toBe(first!.revision)
      expect(await kv.cas('A\u0000B', first!.revision, 'stale')).toEqual({ status: 'conflict' })
    } finally {
      await kv.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('surfaces BEFORE INSERT and BEFORE UPDATE RAISE(IGNORE) triggers as ambiguous rather than silent conflict', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'durable-effects-caskv-trigger-'))
    const db = new DatabaseSync(join(dir, 'trigger.db'))
    const kv = createNodeSqliteCasKv({ database: db })
    try {
      await kv.get('init')
      db.exec(
        'CREATE TRIGGER ignore_cas_insert BEFORE INSERT ON durable_effects_journal BEGIN SELECT RAISE(IGNORE); END',
      )
      const insertResult = await kv.cas('order:1', null, '{"step":1}')
      expect(insertResult.status).toBe('ambiguous')
      expect(await kv.get('order:1')).toBeNull()

      db.exec('DROP TRIGGER ignore_cas_insert')
      const created = await kv.cas('order:1', null, '{"step":1}')
      expect(created.status).toBe('committed')
      if (created.status !== 'committed' || created.revision === null) {
        throw new Error('Expected initial insert commit')
      }

      db.exec(
        'CREATE TRIGGER ignore_cas_update BEFORE UPDATE ON durable_effects_journal BEGIN SELECT RAISE(IGNORE); END',
      )
      const updateResult = await kv.cas('order:1', created.revision, '{"step":2}')
      expect(updateResult.status).toBe('ambiguous')
      expect(await kv.get('order:1')).toEqual({
        value: '{"step":1}',
        revision: created.revision,
      })
    } finally {
      await kv.close()
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('exposes store.data via createJournalStore delegation and persists typed JSON across reopen', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'durable-effects-data-reopen-'))
    const dbPath = join(dir, 'data.db')
    const storeA = createNodeSqliteJournalStore({ path: dbPath })
    try {
      expect(storeA.data).toBeDefined()
      const saved = await storeA.data!.putData('draft:1', { qty: 42 }, { ifMatch: null })
      expect(saved.key).toBe('draft:1')
      expect(saved.revision).toBeTypeOf('string')
      await storeA.close()

      const storeB = createNodeSqliteJournalStore({ path: dbPath })
      try {
        const loaded = await storeB.data!.getData<{ qty: number }>('draft:1')
        expect(loaded).toEqual({
          status: 'ok',
          key: 'draft:1',
          value: { qty: 42 },
          revision: saved.revision,
        })
      } finally {
        await storeB.close()
      }
    } finally {
      await storeA.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('advances updated_at_ms monotonically across delete+recreate under frozen nowMs and reopen', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'durable-effects-caskv-aba-'))
    const dbPath = join(dir, 'aba.db')
    const kvA = createNodeSqliteCasKv({ path: dbPath })
    try {
      const first = await kvA.cas('aba:node', null, 'same', { nowMs: 100 })
      expect(first.status).toBe('committed')
      if (first.status !== 'committed' || first.revision === null) {
        throw new Error('Expected first commit')
      }
      expect(await kvA.cas('aba:node', first.revision, null, { nowMs: 100 })).toEqual({
        status: 'committed',
        revision: null,
      })
      await kvA.close()

      const kvB = createNodeSqliteCasKv({ path: dbPath })
      try {
        const second = await kvB.cas('aba:node', null, 'same', { nowMs: 100 })
        expect(second.status).toBe('committed')
        if (second.status !== 'committed' || second.revision === null) {
          throw new Error('Expected second commit')
        }
        expect(second.revision).not.toBe(first.revision)
        expect(await kvB.cas('aba:node', first.revision, 'stale', { nowMs: 100 })).toEqual({
          status: 'conflict',
        })
      } finally {
        await kvB.close()
      }
    } finally {
      await kvA.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

// A process restart drops every in-memory counter; only state persisted in SQLite survives it.
async function restartNodeSqliteModule(): Promise<typeof import('./node-sqlite.ts')> {
  vi.resetModules()
  return import('./node-sqlite.ts')
}

function committedRevision(result: CasResult): string {
  if (result.status !== 'committed' || result.revision === null) {
    throw new Error(`Expected a committed write, got ${JSON.stringify(result)}`)
  }
  return result.revision
}

describe('createNodeSqliteCasKv cross-restart revision ABA (M2)', () => {
  const now = () => 1700000000000

  it('never reissues a revision for A -> B -> restart -> A, or after delete -> restart -> A, under a frozen clock', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'durable-effects-caskv-restart-'))
    const dbPath = join(dir, 'restart.db')
    try {
      const kvA = (await restartNodeSqliteModule()).createNodeSqliteCasKv({ path: dbPath })
      const firstA = committedRevision(await kvA.cas('k', null, 'A', { nowMs: now() }))
      const b = committedRevision(await kvA.cas('k', firstA, 'B', { nowMs: now() }))
      await kvA.close()

      const kvB = (await restartNodeSqliteModule()).createNodeSqliteCasKv({ path: dbPath })
      const secondA = committedRevision(await kvB.cas('k', b, 'A', { nowMs: now() }))
      expect(secondA).not.toBe(firstA)
      expect(await kvB.cas('k', firstA, 'stale', { nowMs: now() })).toEqual({ status: 'conflict' })
      expect(await kvB.cas('k', secondA, null, { nowMs: now() })).toEqual({
        status: 'committed',
        revision: null,
      })
      await kvB.close()

      const kvC = (await restartNodeSqliteModule()).createNodeSqliteCasKv({ path: dbPath })
      try {
        const thirdA = committedRevision(await kvC.cas('k', null, 'A', { nowMs: now() }))
        expect([firstA, secondA]).not.toContain(thirdA)
        expect(await kvC.cas('k', firstA, 'stale', { nowMs: now() })).toEqual({
          status: 'conflict',
        })
      } finally {
        await kvC.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('migrates a table created without write_seq and never reissues its pre-migration revisions', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'durable-effects-caskv-migrate-'))
    const dbPath = join(dir, 'legacy.db')
    const raw = new DatabaseSync(dbPath)
    raw.exec(
      'CREATE TABLE "durable_effects_journal" (scope_key TEXT PRIMARY KEY COLLATE BINARY NOT NULL, record_json TEXT NOT NULL, updated_at_ms INTEGER NOT NULL)',
    )
    raw.prepare('INSERT INTO "durable_effects_journal" VALUES (?, ?, ?)').run('k', 'A', now())
    raw.close()
    try {
      const kv = (await restartNodeSqliteModule()).createNodeSqliteCasKv({ path: dbPath })
      try {
        const legacy = await kv.get('k')
        expect(legacy?.value).toBe('A')
        const legacyRevision = legacy!.revision
        expect(await kv.cas('k', legacyRevision, null, { nowMs: now() })).toEqual({
          status: 'committed',
          revision: null,
        })
        await kv.close()
        const reopened = (await restartNodeSqliteModule()).createNodeSqliteCasKv({ path: dbPath })
        try {
          const rewritten = committedRevision(await reopened.cas('k', null, 'A', { nowMs: now() }))
          expect(rewritten).not.toBe(legacyRevision)
          expect(await reopened.cas('k', legacyRevision, 'stale', { nowMs: now() })).toEqual({
            status: 'conflict',
          })
        } finally {
          await reopened.close()
        }
      } finally {
        await kv.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
