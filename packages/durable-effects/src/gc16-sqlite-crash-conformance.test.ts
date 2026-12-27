import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'

import { describe, expect, it } from 'vite-plus/test'

import { isAttemptConflictError, runDurableEffect } from './index.ts'
import { createNodeSqliteJournalStore } from './node-sqlite.ts'

// GC-16.2 (SOL-04 / SOL-15): Real-substrate OS process SIGKILL crash-recovery and concurrent
// multi-writer conformance against built-in `node:sqlite` (WAL + FULL + BEGIN IMMEDIATE).

const INDEX_MODULE_URL = pathToFileURL(resolve(import.meta.dirname, 'index.ts')).href
const NODE_SQLITE_MODULE_URL = pathToFileURL(resolve(import.meta.dirname, 'node-sqlite.ts')).href

function spawnCrashWorker(
  scriptPath: string,
  dbPath: string,
): Promise<{
  readonly code: number | null
  readonly signal: NodeJS.Signals | null
  readonly stdout: string
  readonly stderr: string
}> {
  return new Promise((resolveDone, rejectDone) => {
    const child = spawn(process.execPath, [scriptPath, dbPath], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, NO_COLOR: '1' },
    })
    let stdout = ''
    let stderr = ''
    let killed = false
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
      if (!killed && stdout.includes('READY_FOR_SIGKILL')) {
        killed = true
        child.kill('SIGKILL')
      }
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    child.on('error', rejectDone)
    child.on('close', (code, signal) => {
      resolveDone({ code, signal, stdout, stderr })
    })
  })
}

describe('GC-16.2 real-substrate node:sqlite SIGKILL crash recovery & concurrent queue', () => {
  it('preserves every acknowledged claim & committed settlement across real OS SIGKILL and blocks silent duplicate dispatch', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gc16-sqlite-sigkill-'))
    const dbPath = join(dir, 'crash.db')
    const workerPath = join(dir, 'worker.mjs')

    writeFileSync(
      workerPath,
      [
        `import { runDurableEffect } from ${JSON.stringify(INDEX_MODULE_URL)}`,
        `import { createNodeSqliteJournalStore } from ${JSON.stringify(NODE_SQLITE_MODULE_URL)}`,
        'const dbPath = process.argv[2]',
        'const store = createNodeSqliteJournalStore({ path: dbPath })',
        'const committed = await runDurableEffect({',
        '  store,',
        '  scopeKey: "po:committed:1",',
        '  payload: { orderNumber: "45001", qty: 10 },',
        '  dispatch: async () => ({ outcome: "confirmed", output: { receiptNumber: "RC-9901" } }),',
        '})',
        'if (committed.outcome !== "confirmed") {',
        '  throw new Error(`Expected confirmed, got ${committed.outcome}`)',
        '}',
        'await runDurableEffect({',
        '  store,',
        '  scopeKey: "po:inflight:2",',
        '  payload: { orderNumber: "45002", qty: 5 },',
        '  dispatch: async ({ attemptId }) => {',
        '    process.stdout.write(`READY_FOR_SIGKILL:${attemptId}\\n`)',
        '    await new Promise((resolve) => { setTimeout(resolve, 60_000) })',
        '    return { outcome: "confirmed", output: { receiptNumber: "NEVER" } }',
        '  },',
        '})',
      ].join('\n'),
      'utf8',
    )

    try {
      const outcome = await spawnCrashWorker(workerPath, dbPath)
      expect(outcome.stderr).toBe('')
      expect(outcome.signal).toBe('SIGKILL')
      expect(outcome.stdout).toContain('READY_FOR_SIGKILL:')

      // Fresh SQLite connection verifies WAL integrity via PRAGMA quick_check
      const rawDb = new DatabaseSync(dbPath)
      try {
        const check = rawDb.prepare('PRAGMA quick_check').get() as { quick_check?: string }
        expect(check.quick_check).toBe('ok')
      } finally {
        rawDb.close()
      }

      // Fresh journal store recovers both records faithfully
      const recovered = createNodeSqliteJournalStore({ path: dbPath })
      try {
        const settled = await recovered.read<{ orderNumber: string }, { receiptNumber: string }>(
          'po:committed:1',
        )
        expect(settled?.status).toBe('confirmed')
        expect(settled?.output?.receiptNumber).toBe('RC-9901')

        const orphaned = await recovered.read<{ orderNumber: string }>('po:inflight:2')
        expect(orphaned?.status).toBe('pending')
        expect(orphaned?.payload.orderNumber).toBe('45002')

        // Attempting to re-run the crashed in-flight scope MUST NOT dispatch a duplicate write
        let duplicateDispatches = 0
        await expect(
          runDurableEffect({
            store: recovered,
            scopeKey: 'po:inflight:2',
            payload: { orderNumber: '45002', qty: 5 },
            dispatch: async () => {
              duplicateDispatches += 1
              return { outcome: 'confirmed', output: { receiptNumber: 'DUPLICATE' } }
            },
          }),
        ).rejects.toSatisfy(isAttemptConflictError)
        expect(duplicateDispatches).toBe(0)
      } finally {
        await recovered.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('handles concurrent multi-handle writes across overlapping and distinct scopes with zero lost updates or torn rows', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gc16-sqlite-concurrent-'))
    const dbPath = join(dir, 'concurrent.db')
    const storeA = createNodeSqliteJournalStore({ path: dbPath, busyTimeoutMs: 5000 })
    const storeB = createNodeSqliteJournalStore({ path: dbPath, busyTimeoutMs: 5000 })
    try {
      // 20 distinct scopes written concurrently across two independent handles
      const distinctWork = Array.from({ length: 20 }, (_, idx) => {
        const target = idx % 2 === 0 ? storeA : storeB
        return runDurableEffect({
          store: target,
          scopeKey: `batch:row:${idx}`,
          payload: { row: idx },
          dispatch: async () => ({ outcome: 'confirmed', output: { ok: idx } }),
        })
      })
      const distinctResults = await Promise.all(distinctWork)
      expect(distinctResults.every((r) => r.outcome === 'confirmed')).toBe(true)

      // 8 concurrent contenders racing on the SAME scope key — exactly ONE dispatches,
      // and all others either observe blocked or fail closed with AttemptConflictError.
      let contendedDispatches = 0
      const raceSettled = await Promise.allSettled(
        Array.from({ length: 8 }, (_, idx) => {
          const target = idx % 2 === 0 ? storeA : storeB
          return runDurableEffect({
            store: target,
            scopeKey: 'batch:contended:single',
            payload: { attempt: idx },
            dispatch: async () => {
              contendedDispatches += 1
              await new Promise((r) => setTimeout(r, 15))
              return { outcome: 'confirmed', output: { winner: idx } }
            },
          })
        }),
      )
      expect(contendedDispatches).toBe(1)
      let confirmedCount = 0
      for (const item of raceSettled) {
        if (item.status === 'fulfilled') {
          if (item.value.outcome === 'confirmed') {
            confirmedCount += 1
          } else {
            expect(item.value.outcome).toBe('blocked')
          }
        } else {
          expect(isAttemptConflictError(item.reason)).toBe(true)
        }
      }
      expect(confirmedCount).toBe(1)

      // Verify SQLite integrity + all 21 scopes persisted
      const verifyStore = createNodeSqliteJournalStore({ path: dbPath })
      try {
        for (let idx = 0; idx < 20; idx += 1) {
          const row = await verifyStore.read<{ row: number }, { ok: number }>(`batch:row:${idx}`)
          expect(row?.status).toBe('confirmed')
          expect(row?.output?.ok).toBe(idx)
        }
        const winner = await verifyStore.read('batch:contended:single')
        expect(winner?.status).toBe('confirmed')
      } finally {
        await verifyStore.close()
      }
    } finally {
      await storeA.close()
      await storeB.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
