import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { describe, expect, it } from 'vite-plus/test'

import {
  ALL_REQUIRED_FAULT_PATHS,
  DurableProtocolTraceRecorder,
  verifyProtocolTraces,
  type RecordedProtocolTrace,
} from '../../../scripts/protocol-conform.ts'
import {
  AttemptConflictError,
  CheckpointWriteError,
  reconcileAttempt,
  runDurableEffect,
  type JournalStore,
} from './index.ts'
import { createNodeSqliteJournalStore } from './node-sqlite.ts'
import { createFaultyJournalStore, createMemoryJournalStore } from './testing.ts'

// Model-driven protocol trace-replay conformance tests for `@tamesystems/durable-effects`.
// Every scenario runs real `runDurableEffect` / `reconcileAttempt` calls over `createTracingJournalStore`
// and replays the recorded `stately.trace.v1` JSONL directly through `.agents/skills/stately/scripts/native-conform.mjs`
// against `docs/models/durable-effects-protocol.json` + `.rules.json`.

const SOURCE = 'packages/durable-effects/src/protocol-conformance.test.ts'

interface BackendFixture {
  readonly name: string
  readonly createStore: () => JournalStore
  readonly reopenStore: () => JournalStore
  readonly seedCorrupt: (scopeKey: string, rawJson: string) => Promise<void> | void
  readonly cleanup: () => Promise<void> | void
}

function createMemoryBackend(): BackendFixture {
  const mem = createMemoryJournalStore()
  return {
    name: 'memory',
    createStore: () => mem,
    reopenStore: (): JournalStore => {
      // Simulate a restarted worker realm sharing the persisted raw bytes without in-memory active dispatches.
      const restarted = createMemoryJournalStore()
      return {
        durability: mem.durability,
        read<Payload = unknown, Output = unknown>(scopeKey: string) {
          const raw = mem.snapshotRaw(scopeKey)
          if (raw !== undefined) {
            restarted.seedRawRecord(scopeKey, raw)
          }
          return restarted.read<Payload, Output>(scopeKey)
        },
        async claim<Payload = unknown, Output = unknown>(
          req: Parameters<JournalStore['claim']>[0],
        ) {
          const raw = mem.snapshotRaw(req.scopeKey)
          if (raw !== undefined) {
            restarted.seedRawRecord(req.scopeKey, raw)
          }
          const res = await restarted.claim<Payload, Output>(req as never)
          const nextRaw = restarted.snapshotRaw(req.scopeKey)
          if (nextRaw !== undefined) {
            mem.seedRawRecord(req.scopeKey, nextRaw)
          }
          return res
        },
        async settle<Payload = unknown, Output = unknown>(
          req: Parameters<JournalStore['settle']>[0],
        ) {
          const raw = mem.snapshotRaw(req.scopeKey)
          if (raw !== undefined) {
            restarted.seedRawRecord(req.scopeKey, raw)
          }
          const res = await restarted.settle<Payload, Output>(req as never)
          const nextRaw = restarted.snapshotRaw(req.scopeKey)
          if (nextRaw !== undefined) {
            mem.seedRawRecord(req.scopeKey, nextRaw)
          }
          return res
        },
        clear: async (scopeKey, expectedRevision) => {
          const raw = mem.snapshotRaw(scopeKey)
          if (raw !== undefined) {
            restarted.seedRawRecord(scopeKey, raw)
          }
          await restarted.clear(scopeKey, expectedRevision)
          await mem.clear(scopeKey, expectedRevision)
        },
      }
    },
    seedCorrupt: (scopeKey, rawJson) => {
      mem.seedRawRecord(scopeKey, rawJson)
    },
    cleanup: () => undefined,
  }
}

function createSqliteBackend(): BackendFixture {
  const dir = mkdtempSync(join(tmpdir(), 'durable-effects-conform-'))
  const dbPath = join(dir, 'journal.sqlite')
  const stores: ReturnType<typeof createNodeSqliteJournalStore>[] = []
  const open = () => {
    const s = createNodeSqliteJournalStore({ path: dbPath })
    stores.push(s)
    return s
  }
  return {
    name: 'node-sqlite',
    createStore: open,
    reopenStore: open,
    seedCorrupt: async (scopeKey, rawJson) => {
      const s = open()
      await s.read(scopeKey)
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
      await Promise.all(stores.map((s) => s.close()))
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

async function runFailedClaimScenario(backend: BackendFixture): Promise<RecordedProtocolTrace> {
  const scopeKey = `proto:${backend.name}:claim-fail`
  const recorder = new DurableProtocolTraceRecorder({
    name: `${backend.name}-failed-claim`,
    source: SOURCE,
    scopeKey,
  })
  const base = backend.createStore()
  const failing = createFaultyJournalStore(base, { failClaim: true })
  const storeA = recorder.wrapStore('A', failing)

  let dispatched = 0
  await expect(
    runDurableEffect({
      store: storeA,
      scopeKey,
      payload: { qty: 1 },
      dispatch: async () => {
        dispatched += 1
        recorder.recordDispatch('A')
        return { outcome: 'confirmed', output: undefined }
      },
    }),
  ).rejects.toThrow(CheckpointWriteError)

  expect(dispatched).toBe(0)
  expect(await base.read(scopeKey)).toBeNull()
  return recorder.finalize()
}

async function runLiveReconcileAndStaleAckScenario(
  backend: BackendFixture,
): Promise<RecordedProtocolTrace> {
  const scopeKey = `proto:${backend.name}:live-reconcile-stale-ack`
  const recorder = new DurableProtocolTraceRecorder({
    name: `${backend.name}-live-reconcile-and-stale-ack`,
    source: SOURCE,
    scopeKey,
  })
  const base = backend.createStore()
  const storeA = recorder.wrapStore('A', base)
  const storeB = recorder.wrapStore('B', base)

  let releaseDispatch!: () => void
  const dispatchGate = new Promise<void>((resolve) => {
    releaseDispatch = resolve
  })
  let inFlight!: { readonly attemptId: string; readonly revision: string }

  const pendingRun = runDurableEffect({
    store: storeA,
    scopeKey,
    payload: { order: 'SO-100' },
    dispatch: async (attempt) => {
      inFlight = { attemptId: attempt.attemptId, revision: attempt.revision }
      recorder.recordDispatch('A')
      await dispatchGate
      recorder.setRemoteCommitted(true)
      return { outcome: 'confirmed', output: { receipt: 'R-100' } }
    },
  })

  // Wait until Worker A has claimed and entered dispatch.
  await viWaitUntil(() => inFlight !== undefined)

  // Worker B attempts competing claim while A is live -> must fail with AttemptConflictError.
  await expect(
    runDurableEffect({
      store: storeB,
      scopeKey,
      payload: { order: 'SO-100' },
      dispatch: async () => ({ outcome: 'confirmed', output: undefined }),
    }),
  ).rejects.toThrow(AttemptConflictError)

  // Worker B attempts live reconcile while A is actively dispatching -> must fail closed!
  await expect(
    reconcileAttempt({
      store: storeB,
      scopeKey,
      attemptId: inFlight.attemptId,
      expectedRevision: inFlight.revision,
      reconciler: async () => ({ verdict: 'confirmed', message: 'should never run' }),
    }),
  ).rejects.toThrow(AttemptConflictError)
  recorder.recordReconcileRejected('B', 'confirmed', 'match')

  // Stale settlement attempt with wrong revision while A is live -> must fail closed!
  await expect(
    storeA.settle({
      scopeKey,
      attemptId: inFlight.attemptId,
      expectedRevision: 'rev-stale',
      nextRevision: 'rev-next',
      status: 'confirmed',
      nowMs: 2000,
    }),
  ).rejects.toThrow(AttemptConflictError)

  releaseDispatch()
  const confirmed = await pendingRun
  expect(confirmed.outcome).toBe('confirmed')

  // Stale clear with old revision rejected, matching clear succeeds.
  await expect(storeA.clear(scopeKey, 'rev-stale')).rejects.toThrow(AttemptConflictError)
  await storeA.clear(scopeKey, confirmed.record.revision)
  expect(await base.read(scopeKey)).toBeNull()
  return recorder.finalize()
}

async function runSettleWriteFailAndLostReplyScenario(
  backend: BackendFixture,
): Promise<RecordedProtocolTrace> {
  const scopeKey = `proto:${backend.name}:settle-fail-and-lost-reply`
  const recorder = new DurableProtocolTraceRecorder({
    name: `${backend.name}-settle-write-fail-and-lost-reply`,
    source: SOURCE,
    scopeKey,
  })
  const base = backend.createStore()
  let failSettle = true
  const flakyA = createFaultyJournalStore(base, {
    killBeforeSettle: () => failSettle,
  })
  const storeA = recorder.wrapStore('A', flakyA)
  const storeB = recorder.wrapStore('B', base)

  // 1. Settle write fails after remote commit -> stays pending, blocks Worker B, then reconciles confirmed.
  const writeFailRes = await runDurableEffect({
    store: storeA,
    scopeKey,
    payload: { doc: '100' },
    dispatch: async () => {
      recorder.recordDispatch('A')
      recorder.setRemoteCommitted(true)
      return { outcome: 'confirmed', output: { doc: '100' } }
    },
  })
  expect(writeFailRes.outcome).toBe('uncertain')
  const stuck = await base.read(scopeKey)
  expect(stuck?.status).toBe('pending')

  await expect(
    runDurableEffect({
      store: storeB,
      scopeKey,
      payload: { doc: '100' },
      dispatch: async () => ({ outcome: 'confirmed', output: undefined }),
    }),
  ).rejects.toThrow(AttemptConflictError)

  failSettle = false
  const reconciled1 = await reconcileAttempt({
    store: storeB,
    scopeKey,
    attemptId: stuck!.attemptId,
    expectedRevision: stuck!.revision,
    reconciler: async () => ({ verdict: 'confirmed', message: 'Observed committed' }),
  })
  expect(reconciled1.record?.status).toBe('confirmed')

  // 2. Next attempt: remote commits, reply is lost (thrown ECONNRESET) -> settles uncertain,
  //    blocks competing claim, stale reconcile rejected, unknown reconcile stays locked,
  //    then confirmed reconcile settles cleanly.
  const lostReplyRes = await runDurableEffect({
    store: storeA,
    scopeKey,
    payload: { doc: '101' },
    dispatch: async () => {
      recorder.recordDispatch('A')
      recorder.setRemoteCommitted(true)
      throw new Error('ECONNRESET after remote commit')
    },
  })
  expect(lostReplyRes.outcome).toBe('uncertain')

  await expect(
    runDurableEffect({
      store: storeB,
      scopeKey,
      payload: { doc: '101' },
      dispatch: async () => ({ outcome: 'confirmed', output: undefined }),
    }),
  ).rejects.toThrow(AttemptConflictError)

  await expect(
    reconcileAttempt({
      store: storeB,
      scopeKey,
      attemptId: lostReplyRes.record.attemptId,
      expectedRevision: 'rev-stale-token',
      reconciler: async () => ({ verdict: 'confirmed', message: 'stale' }),
    }),
  ).rejects.toThrow(AttemptConflictError)
  recorder.recordReconcileRejected('B', 'confirmed', 'stale')

  const unknownCheck = await reconcileAttempt({
    store: storeB,
    scopeKey,
    attemptId: lostReplyRes.record.attemptId,
    expectedRevision: lostReplyRes.record.revision,
    reconciler: async () => ({ verdict: 'unknown', message: 'JDE read-back unavailable' }),
  })
  expect(unknownCheck.record?.status).toBe('uncertain')

  const confirmedCheck = await reconcileAttempt({
    store: storeB,
    scopeKey,
    attemptId: unknownCheck.record!.attemptId,
    expectedRevision: unknownCheck.record!.revision,
    reconciler: async () => ({ verdict: 'confirmed', message: 'Verified in JDE' }),
  })
  expect(confirmedCheck.record?.status).toBe('confirmed')
  return recorder.finalize()
}

async function runFrameCrashWithRemoteCommitScenario(
  backend: BackendFixture,
): Promise<RecordedProtocolTrace> {
  const scopeKey = `proto:${backend.name}:crash-remote-commit`
  const recorder = new DurableProtocolTraceRecorder({
    name: `${backend.name}-frame-crash-remote-commit`,
    source: SOURCE,
    scopeKey,
  })
  const storeARaw = backend.createStore()
  const storeA = recorder.wrapStore('A', storeARaw)

  let enteredDispatch = false
  // Worker A claims and dispatches, then its JS realm vanishes before settlement while JDE commits!
  const abandonedPromise = runDurableEffect({
    store: storeA,
    scopeKey,
    payload: { order: 'SO-CRASH' },
    dispatch: async () => {
      enteredDispatch = true
      recorder.recordDispatch('A')
      return new Promise(() => {
        // Crashed frame never resolves its continuation.
      })
    },
  })
  void abandonedPromise

  await viWaitUntil(() => enteredDispatch)
  recorder.recordCrash('A', { remoteCommitted: true })

  // Worker B opens the same durable store in a separate process/frame realm.
  const storeBRaw = backend.reopenStore()
  const storeB = recorder.wrapStore('B', storeBRaw)

  // Competing claim is blocked by the orphaned pending checkpoint.
  await expect(
    runDurableEffect({
      store: storeB,
      scopeKey,
      payload: { order: 'SO-CRASH' },
      dispatch: async () => ({ outcome: 'confirmed', output: undefined }),
    }),
  ).rejects.toThrow(AttemptConflictError)

  const orphaned = await storeBRaw.read(scopeKey)
  expect(orphaned?.status).toBe('pending')

  // Worker B reconciles against JDE and confirms the remote commit.
  const reconciled = await reconcileAttempt({
    store: storeB,
    scopeKey,
    attemptId: orphaned!.attemptId,
    expectedRevision: orphaned!.revision,
    reconciler: async () => ({
      verdict: 'confirmed',
      message: 'Remote commit verified after crash',
    }),
  })
  expect(reconciled.record?.status).toBe('confirmed')

  // Crashed frame A can later reopen cleanly.
  recorder.recordRestart('A')
  return recorder.finalize()
}

async function runQuarantinedRecordScenario(
  backend: BackendFixture,
): Promise<RecordedProtocolTrace> {
  const scopeKey = `proto:${backend.name}:quarantined`
  const recorder = new DurableProtocolTraceRecorder({
    name: `${backend.name}-quarantined-blocked-and-cleared`,
    source: SOURCE,
    scopeKey,
  })
  await backend.seedCorrupt(scopeKey, '{corrupt json record')
  const base = backend.createStore()
  const storeA = recorder.wrapStore('A', base)
  const storeB = recorder.wrapStore('B', base)

  const quarantined = await storeA.read(scopeKey)
  expect(quarantined?.status).toBe('quarantined')

  // New claim over quarantined record is blocked.
  await expect(
    runDurableEffect({
      store: storeB,
      scopeKey,
      payload: { retry: true },
      dispatch: async () => ({ outcome: 'confirmed', output: undefined }),
    }),
  ).rejects.toThrow(AttemptConflictError)

  // Stale clear fails closed; matching revision clears quarantine cleanly.
  await expect(storeB.clear(scopeKey, 'wrong-quarantine-rev')).rejects.toThrow(AttemptConflictError)
  await storeB.clear(scopeKey, quarantined!.revision)

  // After explicit clear, Worker B can claim, dispatch, and settle normally.
  const afterClear = await runDurableEffect({
    store: storeB,
    scopeKey,
    payload: { retry: true },
    dispatch: async () => {
      recorder.recordDispatch('B')
      recorder.setRemoteCommitted(true)
      return { outcome: 'confirmed', output: 'ok' }
    },
  })
  expect(afterClear.outcome).toBe('confirmed')
  return recorder.finalize()
}

async function viWaitUntil(predicate: () => boolean): Promise<void> {
  for (let i = 0; i < 50; i += 1) {
    if (predicate()) {
      return
    }
    await Promise.resolve()
  }
  throw new Error('Timed out waiting for async dispatch state')
}

describe('durable-effects model-driven protocol trace conformance (native-conform.mjs)', () => {
  for (const makeBackend of [createMemoryBackend, createSqliteBackend]) {
    it(`conforms to docs/models/durable-effects-protocol.json across all required fault paths (${makeBackend === createMemoryBackend ? 'memory' : 'node-sqlite'})`, async () => {
      const backend = makeBackend()
      try {
        const traces = [
          await runFailedClaimScenario(backend),
          await runLiveReconcileAndStaleAckScenario(backend),
          await runSettleWriteFailAndLostReplyScenario(backend),
          await runFrameCrashWithRemoteCommitScenario(backend),
          await runQuarantinedRecordScenario(backend),
        ]
        const verification = await verifyProtocolTraces({
          traces,
          requiredFaultPaths: ALL_REQUIRED_FAULT_PATHS,
        })
        expect(verification.failures, verification.report).toEqual([])
        expect(verification.ok).toBe(true)
        expect(verification.missingFaultPaths).toEqual([])
      } finally {
        await backend.cleanup()
      }
    })
  }

  describe('strict conformance harness negative self-tests', () => {
    it('rejects unknown events and unexplored payloads', async () => {
      const unknownEventTrace: RecordedProtocolTrace = {
        name: 'unknown-event',
        source: SOURCE,
        activeHolderAtEnd: 'none',
        steps: [
          {
            seq: 1,
            event: { type: 'BOGUS_UNMODELED_EVENT' },
            expect: { ignored: true, context: { recordStatus: 'none', activeHolder: 'none' } },
          },
        ],
        jsonl: [
          JSON.stringify({ format: 'stately.trace.v1', name: 'unknown-event', source: SOURCE }),
          JSON.stringify({
            seq: 1,
            event: { type: 'BOGUS_UNMODELED_EVENT' },
            expect: { ignored: true, context: { recordStatus: 'none', activeHolder: 'none' } },
          }),
        ].join('\n'),
      }
      const res = await verifyProtocolTraces({ traces: [unknownEventTrace] })
      expect(res.ok).toBe(false)
      expect(res.failures.some((msg) => msg.includes('unknown-event'))).toBe(true)
    })

    it('rejects incomplete traces (empty steps or unclosed active dispatch)', async () => {
      const emptyTrace: RecordedProtocolTrace = {
        name: 'empty-trace',
        source: SOURCE,
        activeHolderAtEnd: 'none',
        steps: [],
        jsonl: JSON.stringify({ format: 'stately.trace.v1', name: 'empty-trace', source: SOURCE }),
      }
      const emptyRes = await verifyProtocolTraces({ traces: [emptyTrace] })
      expect(emptyRes.ok).toBe(false)
      expect(emptyRes.failures.some((msg) => msg.includes('contains 0 steps'))).toBe(true)

      const unclosedTrace: RecordedProtocolTrace = {
        name: 'unclosed-active-dispatch',
        source: SOURCE,
        activeHolderAtEnd: 'A',
        steps: [
          {
            seq: 1,
            event: { type: 'CLAIM_A' },
            expect: {
              in: ['workerA.claimed'],
              context: { recordStatus: 'pending', activeHolder: 'A' },
              ignored: false,
            },
          },
        ],
        jsonl: [
          JSON.stringify({
            format: 'stately.trace.v1',
            name: 'unclosed-active-dispatch',
            source: SOURCE,
          }),
          JSON.stringify({
            seq: 1,
            event: { type: 'CLAIM_A' },
            expect: {
              in: ['workerA.claimed'],
              context: { recordStatus: 'pending', activeHolder: 'A' },
              ignored: false,
            },
          }),
        ].join('\n'),
      }
      const unclosedRes = await verifyProtocolTraces({ traces: [unclosedTrace] })
      expect(unclosedRes.ok).toBe(false)
      expect(unclosedRes.failures.some((msg) => msg.includes('open activeHolder="A"'))).toBe(true)
    })

    it('rejects a trace suite missing required fault paths', async () => {
      const backend = createMemoryBackend()
      const partial = await runFailedClaimScenario(backend)
      const res = await verifyProtocolTraces({
        traces: [partial],
        requiredFaultPaths: ALL_REQUIRED_FAULT_PATHS,
      })
      expect(res.ok).toBe(false)
      expect(res.missingFaultPaths).toContain('live-reconcile-rejected')
      expect(res.missingFaultPaths).toContain('remote-commit-after-frame-loss')
      expect(res.missingFaultPaths).toContain('stale-ack-rejected')
    })

    it('rejects a divergent trace that accepts live reconcile during active dispatch', async () => {
      const steps = [
        {
          seq: 1,
          event: { type: 'CLAIM_A' },
          expect: {
            in: ['workerA.claimed'],
            context: { recordStatus: 'pending' as const, activeHolder: 'A' as const },
            ignored: false,
          },
        },
        {
          seq: 2,
          event: { type: 'RECONCILE_CONFIRM_B', token: 'match' as const },
          expect: {
            context: { recordStatus: 'confirmed' as const, activeHolder: 'none' as const },
            ignored: false,
          },
        },
      ]
      const badTrace: RecordedProtocolTrace = {
        name: 'broken-live-reconcile',
        source: SOURCE,
        activeHolderAtEnd: 'none',
        steps,
        jsonl: [
          JSON.stringify({
            format: 'stately.trace.v1',
            name: 'broken-live-reconcile',
            source: SOURCE,
          }),
          ...steps.map((s) => JSON.stringify(s)),
        ].join('\n'),
      }
      const res = await verifyProtocolTraces({ traces: [badTrace] })
      expect(res.ok).toBe(false)
      expect(res.failures.some((msg) => msg.includes('diverges'))).toBe(true)
    })
  })
})
