import { createInProcessDispatchOwnership, createJournalStore } from '@tamesystems/durable-effects'
import { expect, it, vi } from 'vite-plus/test'

import {
  enqueueOfflineMutationAsync,
  flushOfflineQueueAsync,
  offlineEntryScopeKey,
  offlineItemScopeKey,
  readOfflineQueueAsync,
  type OfflineQueueEntry,
} from './offline-queue.ts'
import { createMemoryCasKv, createMemoryStackRuntimeEnv } from './testing.ts'

const specId = 'offline'
const id = 'order'
const claimKey = offlineEntryScopeKey(specId, id)
const itemKey = offlineItemScopeKey(specId, id)

async function queuedOrder(afterDispatch?: () => Promise<void>) {
  const kv = createMemoryCasKv()
  const ownership = createInProcessDispatchOwnership()
  const store = createJournalStore(
    kv,
    {
      isHeld: (key) => ownership.isHeld(key),
      async hold(key, work) {
        const result = await ownership.hold(key, work)
        await afterDispatch?.()
        return result
      },
    },
    'strict',
  )
  const env = {
    ...createMemoryStackRuntimeEnv('operator', {
      effectMode: 'live',
      mutationDurability: 'strict',
    }),
    journalStore: store,
  }
  await enqueueOfflineMutationAsync(
    {
      specId,
      id,
      bindingKey: 'order',
      orchestration: 'POST_ORDER',
      label: 'Order',
      resolvedInputs: {},
      payload: {},
      inputsSummary: '',
      createdAt: 1,
    },
    env,
  )
  const item = () => store.data.getData<OfflineQueueEntry>(itemKey)
  return { kv, store, env, item }
}

it('persists uncertainty when the dispatch owner throws after sending', async () => {
  const { store, env, item } = await queuedOrder(async () => {
    throw new Error('lost dispatch ownership')
  })
  vi.spyOn(store, 'settle').mockRejectedValueOnce(new Error('settlement unavailable'))
  const execute = vi.fn(async () => ({ status: 'success' as const, message: 'sent' }))
  const result = await flushOfflineQueueAsync(specId, env, execute)
  expect(execute).toHaveBeenCalledOnce()
  expect(result.conflicts).toBe(1)
  expect(result.remaining[0]?.status).toBe('uncertain')
  expect(await item()).toMatchObject({
    value: { status: 'uncertain', lastError: 'lost dispatch ownership' },
  })
  await flushOfflineQueueAsync(specId, env, execute)
  expect(execute).toHaveBeenCalledOnce()
})

it('blocks retry after an unclassified journal error with no receipt', async () => {
  // The claim committed, then both pending persistence and settlement failed before send.
  const { store, env } = await queuedOrder(async () => {
    throw new Error('journal unavailable')
  })
  vi.spyOn(store.data, 'putData').mockRejectedValueOnce(new Error('pending unavailable'))
  vi.spyOn(store, 'settle').mockRejectedValueOnce(new Error('settlement unavailable'))
  const execute = vi.fn()
  const result = await flushOfflineQueueAsync(specId, env, execute)
  expect(result.remaining[0]).toMatchObject({
    status: 'uncertain',
    lastError: 'journal unavailable',
    scopeKey: claimKey,
    attemptId: expect.any(String),
    revision: expect.any(String),
  })
  await flushOfflineQueueAsync(specId, env, execute)
  expect(execute).not.toHaveBeenCalled()
})

it.each(['failure', 'unknown'] as const)('preserves a concurrent edit after %s', async (status) => {
  const { store, env, item } = await queuedOrder()
  let edited: Awaited<ReturnType<typeof item>> | undefined
  const result = await flushOfflineQueueAsync(specId, env, async (entry) => {
    const pending = await item()
    await store.data.putData(
      itemKey,
      { ...entry, label: 'Updated' },
      { ifMatch: pending!.revision },
    )
    edited = await item()
    return { status, message: 'stale result' }
  })
  expect(result.conflicts).toBe(1)
  expect(await item()).toEqual(edited)
})

it('does not recreate a discarded outbox item on an uncertain reply', async () => {
  const { store, env, item } = await queuedOrder()
  await flushOfflineQueueAsync(specId, env, async () => {
    await store.data.deleteData(itemKey, { ifMatch: (await item())!.revision })
    return { status: 'unknown', message: 'lost reply' }
  })
  expect(await item()).toBeNull()
  expect((await store.read(claimKey))?.status).toBe('uncertain')
})

it('refuses a stale receipt when the claim revision changes without an item edit', async () => {
  const { store, env, item } = await queuedOrder(async () => {
    const rejected = await store.read(claimKey)
    await store.claim({
      scopeKey: claimKey,
      attemptId: rejected!.attemptId,
      expectedRevision: rejected!.revision,
      nextRevision: 'new-claim',
      payload: rejected!.payload,
      stepIndex: 0,
      steps: [],
      nowMs: Date.now(),
    })
  })
  const result = await flushOfflineQueueAsync(specId, env, async () => ({
    status: 'failure',
    message: 'old rejection',
  }))
  expect(result.remaining[0]?.revision).toBe('new-claim')
  expect(await item()).toMatchObject({ value: { status: 'pending' } })
})

it('refuses another attempt even if it reuses the receipt revision', async () => {
  const { store, env, item } = await queuedOrder(async () => {
    const rejected = await store.read(claimKey)
    await store.clear(claimKey, rejected!.revision)
    await store.claim({
      scopeKey: claimKey,
      attemptId: 'another-attempt',
      nextRevision: rejected!.revision,
      payload: rejected!.payload,
      stepIndex: 0,
      steps: [],
      nowMs: Date.now(),
    })
  })
  const result = await flushOfflineQueueAsync(specId, env, async () => ({
    status: 'failure',
    message: 'old rejection',
  }))
  expect(result.remaining[0]?.attemptId).toBe('another-attempt')
  expect(await item()).toMatchObject({ value: { status: 'pending' } })
})

it('projects confirmed entries without storage mutations and cleans them up on flush', async () => {
  const { kv, store, env, item } = await queuedOrder()
  const busy = vi.spyOn(store.data, 'deleteData').mockRejectedValue(new Error('busy'))
  const execute = vi.fn(async () => ({ status: 'success' as const, message: 'confirmed' }))
  await flushOfflineQueueAsync(specId, env, execute)
  busy.mockRestore()
  const remove = vi.spyOn(store.data, 'deleteData')
  const cas = vi.spyOn(kv, 'cas')
  const clear = vi.spyOn(store, 'clear')
  expect(await readOfflineQueueAsync(specId, env)).toEqual([])
  expect(cas).not.toHaveBeenCalled()
  expect(remove).not.toHaveBeenCalled()
  expect(clear).not.toHaveBeenCalled()
  expect(await item()).not.toBeNull()
  expect((await store.read(claimKey))?.status).toBe('confirmed')
  await flushOfflineQueueAsync(specId, env, execute)
  expect(await item()).toBeNull()
  expect(await store.read(claimKey)).toBeNull()
  expect(execute).toHaveBeenCalledOnce()
})
