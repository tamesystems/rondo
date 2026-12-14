import { describe, expect, it } from 'vite-plus/test'

import {
  AttemptConflictError,
  CheckpointWriteError,
  reconcileAttempt,
  runDurableEffect,
  type JournalStore,
} from './index.ts'
import { createMemoryJournalStore } from './testing.ts'

// Direct trace-replay conformance tests proving that the live `runDurableEffect` / `reconcileAttempt`
// runtime obeys every modeled fault transition in `docs/models/durable-effects-protocol.json`:
// - CLAIM_FAIL: failed claim never dispatches and leaves no orphan pending record
// - SETTLE_UNCERTAIN_REMOTE_COMMIT: remote commit + lost reply settles uncertain & blocks second worker
// - SETTLE_WRITE_FAIL: failed settlement write leaves record pending & blocks second worker until reconcile
// - Stale revision / wrong attemptId settlement is unconditionally rejected

describe('durable-effects protocol trace-replay conformance', () => {
  it('CLAIM_FAIL: failed claim never calls dispatch and leaves scope clean', async () => {
    const base = createMemoryJournalStore()
    const failingStore: JournalStore = {
      ...base,
      claim: async () => {
        throw new CheckpointWriteError('Simulated disk full on claim')
      },
    }
    let dispatched = 0
    await expect(
      runDurableEffect({
        store: failingStore,
        scopeKey: 'proto:claim-fail',
        payload: { qty: 1 },
        dispatch: async () => {
          dispatched += 1
          return { outcome: 'confirmed', output: undefined }
        },
      }),
    ).rejects.toThrow(CheckpointWriteError)
    expect(dispatched).toBe(0)
    expect(await base.read('proto:claim-fail')).toBeNull()
  })

  it('SETTLE_UNCERTAIN_REMOTE_COMMIT: remote commit with lost reply stays uncertain, blocks second worker, and reconciles to confirmed', async () => {
    const store = createMemoryJournalStore()
    let remoteCommitted = false
    let dispatches = 0

    const workerAResult = await runDurableEffect({
      store,
      scopeKey: 'proto:remote-commit',
      payload: { order: 'SO-9001' },
      dispatch: async () => {
        dispatches += 1
        remoteCommitted = true
        throw new Error('ECONNRESET after remote commit')
      },
    })
    expect(workerAResult.outcome).toBe('uncertain')
    expect(remoteCommitted).toBe(true)
    expect(dispatches).toBe(1)

    await expect(
      runDurableEffect({
        store,
        scopeKey: 'proto:remote-commit',
        payload: { order: 'SO-9001' },
        dispatch: async () => {
          dispatches += 1
          return { outcome: 'confirmed', output: undefined }
        },
      }),
    ).rejects.toThrow(AttemptConflictError)
    expect(dispatches).toBe(1)

    const current = await store.read('proto:remote-commit')
    expect(current?.status).toBe('uncertain')

    const reconciled = await reconcileAttempt({
      store,
      scopeKey: 'proto:remote-commit',
      attemptId: current!.attemptId,
      expectedRevision: current!.revision,
      reconciler: async () => ({
        verdict: remoteCommitted ? 'confirmed' : 'absent',
        message: 'Verified in remote system',
      }),
    })
    expect(reconciled.record?.status).toBe('confirmed')
    expect((await store.read('proto:remote-commit'))?.status).toBe('confirmed')
  })

  it('SETTLE_WRITE_FAIL: failed settlement write leaves record pending and blocks Worker B until explicit reconcile', async () => {
    const base = createMemoryJournalStore()
    let failSettle = true
    const flakyStore: JournalStore = {
      durability: base.durability,
      read: (k) => base.read(k),
      claim: (r) => base.claim(r),
      settle: async (r) => {
        if (failSettle) {
          throw new CheckpointWriteError('Simulated SQLITE_IOERR on settle')
        }
        return base.settle(r)
      },
      clear: (k, rev) => base.clear(k, rev),
    }

    let remoteDispatches = 0
    const res = await runDurableEffect({
      store: flakyStore,
      scopeKey: 'proto:settle-fail',
      payload: { doc: '100' },
      dispatch: async () => {
        remoteDispatches += 1
        return { outcome: 'confirmed', output: undefined }
      },
    })
    expect(res.outcome).toBe('uncertain')
    const stuck = await base.read('proto:settle-fail')
    expect(stuck?.status).toBe('pending')

    await expect(
      runDurableEffect({
        store: base,
        scopeKey: 'proto:settle-fail',
        payload: { doc: '100' },
        dispatch: async () => {
          remoteDispatches += 1
          return { outcome: 'confirmed', output: undefined }
        },
      }),
    ).rejects.toThrow(AttemptConflictError)
    expect(remoteDispatches).toBe(1)

    failSettle = false
    const reconciled = await reconcileAttempt({
      store: flakyStore,
      scopeKey: 'proto:settle-fail',
      attemptId: stuck!.attemptId,
      expectedRevision: stuck!.revision,
      reconciler: async () => ({ verdict: 'confirmed', message: 'Observed committed' }),
    })
    expect(reconciled.record?.status).toBe('confirmed')
  })

  it('rejects stale-revision and wrong-attemptId settlement writes', async () => {
    const store = createMemoryJournalStore()
    const claimed = await store.claim({
      scopeKey: 'proto:cas',
      attemptId: 'att-A',
      nextRevision: 'rev-1',
      stepIndex: 0,
      steps: [],
      payload: { x: 1 },
      nowMs: 1000,
    })

    await expect(
      store.settle({
        scopeKey: 'proto:cas',
        attemptId: 'att-B',
        expectedRevision: claimed.revision,
        nextRevision: 'rev-2',
        status: 'confirmed',
        nowMs: 2000,
      }),
    ).rejects.toThrow(AttemptConflictError)

    await expect(
      store.settle({
        scopeKey: 'proto:cas',
        attemptId: 'att-A',
        expectedRevision: 'rev-stale',
        nextRevision: 'rev-2',
        status: 'confirmed',
        nowMs: 2000,
      }),
    ).rejects.toThrow(AttemptConflictError)

    const settled = await store.settle({
      scopeKey: 'proto:cas',
      attemptId: 'att-A',
      expectedRevision: claimed.revision,
      nextRevision: 'rev-2',
      status: 'confirmed',
      nowMs: 2000,
    })
    expect(settled.status).toBe('confirmed')
    expect(settled.revision).toBe('rev-2')
  })
})
