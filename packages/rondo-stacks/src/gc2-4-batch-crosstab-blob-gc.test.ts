import { reconcileAttempt, type JournalStore } from '@tamesystems/durable-effects'
import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import { AisSessionExpiredError, type EnterpriseOne } from '@tamesystems/rondo-host'
import { describe, expect, it, vi } from 'vite-plus/test'

import { collectOrphanedBlobsAsync, createStorageBlobStore } from './blob-store.ts'
import type { StackRuntimeEnv, StackStorage } from './bulk-recovery.ts'
import { compileOrchestrationWriteIntent } from './durable-write-capability.ts'
import { bulkLedgerScopeKey } from './mutation-checkpoint-journal.ts'
import { enqueueOfflineMutationAsync, flushOfflineQueueAsync } from './offline-queue.ts'
import { createPreparedDispatchUnit, dispatchPreparedMutation } from './prepared-dispatch.ts'
import { readBulkBatchManifestAsync } from './session-bulk.ts'
import type { StackSpec } from './spec.ts'
import { StackSession } from './stack-session.ts'

function makeEnv(
  store: JournalStore,
  now: () => number = () => 1_700_000_000_000,
): StackRuntimeEnv {
  return {
    ownerId: 'gc2-4-tab',
    effectMode: 'live',
    now,
    locks: () => undefined,
    storage: () => undefined,
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (handle) => globalThis.clearTimeout(handle),
    journalStore: store,
  }
}

describe('GC-2.4: cross-tab gate, durable bulk manifest, resumable offline not-sent, blob GC, and clock-skew guard', () => {
  it('blocks Tab B across categories when Tab A leaves an unresolved bulk claim after Tab B opened', async () => {
    const sharedStore = createMemoryJournalStore({ durability: 'strict' })
    const tabBEnv = makeEnv(sharedStore)
    const specId = 'gc2-4-crosstab'

    // Tab A writes an uncertain bulk-ledger claim AFTER Tab B already booted
    const bulkScope = bulkLedgerScopeKey(specId)
    const claimed = await sharedStore.claim({
      scopeKey: bulkScope,
      attemptId: 'bulk-att-1',
      nextRevision: 'rev-1',
      payload: { specId, label: 'Release Holds' },
      stepIndex: 0,
      steps: [],
      nowMs: 1_700_000_000_000,
    })
    await sharedStore.settle({
      scopeKey: bulkScope,
      attemptId: 'bulk-att-1',
      expectedRevision: claimed.revision,
      nextRevision: 'rev-2',
      status: 'uncertain',
      nowMs: 1_700_000_001_000,
    })

    // Tab B tries a DIFFERENT category (single mutation-checkpoint) -> must block with zero send!
    const sendSpy = vi.fn(async () => ({ jde__status: 'SUCCESS' }))
    const unit = createPreparedDispatchUnit({
      specId,
      bindingKey: 'postSingle',
      orchestration: 'ORCH_SINGLE',
      label: 'Post Single',
      inputsSummary: 'Order=1001',
      resolvedInputs: { Order: '1001' },
      mappedPayload: { inputs: [] },
      intent: compileOrchestrationWriteIntent('ORCH_SINGLE', { inputs: [] }),
      now: 1_700_000_002_000,
    })
    const result = await dispatchPreparedMutation({
      unit,
      env: tabBEnv,
      send: sendSpy,
      classify: () => ({ status: 'success', message: 'OK' }),
    })
    expect(result.outcome).toBe('blocked')
    expect(sendSpy).not.toHaveBeenCalled()
  })

  it('persists durable bulk batch manifest across 444 pause and skips already-confirmed rows on resume', async () => {
    const store = createMemoryJournalStore({ durability: 'strict' })
    const env = makeEnv(store)
    const dispatchedOrders: string[] = []
    let failSecondWith444 = true

    const client: EnterpriseOne['client'] = {
      invoke: async (_orch, payload) => {
        const inputs = (payload as { inputs?: { name: string; value: string }[] }).inputs ?? []
        const orderNo = inputs.find((i) => i.name === 'OrderNo')?.value ?? ''
        if (orderNo === 'SO-2' && failSecondWith444) {
          throw new AisSessionExpiredError('Session expired before dispatch', 444)
        }
        dispatchedOrders.push(orderNo)
        return { jde__status: 'SUCCESS', orderNo }
      },
    }
    const e1: EnterpriseOne = { user: { userId: 'OP1', environment: 'JDV920' }, client }
    const bulkAction = {
      label: 'Release Selected',
      binding: 'releaseOrder',
      rowKeyFields: ['orderNo'],
      inputs: { OrderNo: { $item: 'orderNo' } },
    } as const
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'gc2-4-bulk-manifest', title: 'Bulk Manifest' },
      initialCard: 'main',
      initialState: {
        rows: [{ orderNo: 'SO-1' }, { orderNo: 'SO-2' }],
      },
      orchestrations: {
        releaseOrder: {
          name: 'ORCH_RELEASE_ORDER',
          label: 'Release Order',
          mode: 'mutation',
          inputFormat: 'inputs',
        },
      },
      cards: [
        {
          id: 'main',
          title: 'Main',
          blocks: [
            {
              kind: 'table',
              id: 'orders',
              title: 'Orders',
              rowsPath: 'rows',
              columns: [{ key: 'orderNo', label: 'Order' }],
              bulkAction,
            },
          ],
        },
      ],
    }

    const session1 = new StackSession(() => {}, env)
    session1.sync(spec, e1)
    await new Promise((resolve) => setTimeout(resolve, 10))
    session1.runBulkAction(bulkAction, [{ orderNo: 'SO-1' }, { orderNo: 'SO-2' }])
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(session1.snapshot.notice?.headline).toContain('paused before row 2')
    expect(dispatchedOrders).toEqual(['SO-1'])

    const manifestAfterPause = await readBulkBatchManifestAsync(
      'gc2-4-bulk-manifest',
      'releaseOrder',
      env,
    )
    expect(manifestAfterPause?.rows.map((r) => [r.rowKey, r.status])).toEqual([
      ['SO-1', 'confirmed'],
      ['SO-2', 'unsent'],
    ])
    session1.dispose()

    // Reload into a fresh StackSession after re-authentication and resume the same batch:
    // SO-1 is skipped (never re-dispatched) and only SO-2 is sent!
    failSecondWith444 = false
    const session2 = new StackSession(() => {}, env)
    session2.sync(spec, e1)
    await new Promise((resolve) => setTimeout(resolve, 10))
    session2.runBulkAction(bulkAction, [{ orderNo: 'SO-1' }, { orderNo: 'SO-2' }])
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(dispatchedOrders).toEqual(['SO-1', 'SO-2'])
    expect(
      await readBulkBatchManifestAsync('gc2-4-bulk-manifest', 'releaseOrder', env),
    ).toBeUndefined()
    session2.dispose()
  })

  it('keeps known-unsent offline queue aborts resumable as queued instead of permanent rejected conflict', async () => {
    const store = createMemoryJournalStore({ durability: 'strict' })
    const env = makeEnv(store)
    const specId = 'gc2-4-offline-not-sent'

    await enqueueOfflineMutationAsync(
      {
        id: 'oq-1',
        specId,
        bindingKey: 'post',
        orchestration: 'ORCH_POST',
        label: 'Post',
        inputsSummary: 'Order=1',
        resolvedInputs: { Order: '1' },
        payload: { inputs: [] },
        intent: compileOrchestrationWriteIntent('ORCH_POST', { inputs: [] }),
        createdAt: 1_700_000_000_000,
      },
      env,
    )

    const paused = await flushOfflineQueueAsync(specId, env, async () => {
      throw new AisSessionExpiredError('Pre-send 444 before dispatch', 444)
    })
    expect(paused.synced).toBe(0)
    expect(paused.conflicts).toBe(0)
    expect(paused.remaining).toHaveLength(1)
    expect(paused.remaining[0]?.status).toBe('queued')

    // Re-running after sign-in drains cleanly!
    const resumed = await flushOfflineQueueAsync(specId, env, async () => ({
      status: 'success',
      message: 'Confirmed',
    }))
    expect(resumed.synced).toBe(1)
    expect(resumed.remaining).toHaveLength(0)
  })

  it('collects orphaned blobs whose owners are absent from liveRunIds while retaining live blobs', async () => {
    const map = new Map<string, string>()
    const storage: StackStorage = {
      getItem: (k) => map.get(k) ?? null,
      setItem: (k, v) => {
        map.set(k, v)
      },
      removeItem: (k) => {
        map.delete(k)
      },
      keys: () => Array.from(map.keys()),
    }
    const blobStore = createStorageBlobStore(storage, () => 1_000)
    const liveBlob = await blobStore.put(
      { fileName: 'live.png', mimeType: 'image/png', bytes: new Uint8Array([1, 2, 3]) },
      { runId: 'run-live', stepId: 'upload', attachmentIndex: 0 },
    )
    const orphanBlob = await blobStore.put(
      { fileName: 'orphan.png', mimeType: 'image/png', bytes: new Uint8Array([4, 5, 6]) },
      { runId: 'run-gone', stepId: 'upload', attachmentIndex: 0 },
    )

    const gc = await collectOrphanedBlobsAsync(blobStore, new Set(['run-live']), { nowMs: 2_000 })
    expect(gc.scanned).toBe(2)
    expect(gc.removed).toEqual([orphanBlob])
    expect(gc.retained).toEqual([liveBlob])
    expect(await blobStore.get(orphanBlob)).toBeUndefined()
    expect(await blobStore.get(liveBlob)).toBeDefined()
  })

  it('guards reconcileAttempt against backward wall-clock skew', async () => {
    const store = createMemoryJournalStore({ durability: 'strict' })
    const claimed = await store.claim({
      scopeKey: 'clock-skew:1',
      attemptId: 'att-clock',
      nextRevision: 'rev-1',
      payload: {},
      stepIndex: 0,
      steps: [],
      nowMs: 100_000,
      maxHandoffMs: 5_000,
      settleGraceMs: 5_000,
    })

    // Wall clock jumps backward to 50_000 (< createdAtMs 100_000): must return retry-after, never absent!
    const res = await reconcileAttempt({
      store,
      scopeKey: claimed.scopeKey,
      attemptId: claimed.attemptId,
      expectedRevision: claimed.revision,
      clock: () => 50_000,
      reconciler: async () => ({ verdict: 'absent', message: 'Not seen yet' }),
    })
    expect(res.verdict).toBe('retry-after')
    expect(res.released).toBe(false)
  })
})
