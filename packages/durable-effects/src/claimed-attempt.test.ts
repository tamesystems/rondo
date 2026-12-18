import { expect, expectTypeOf, it } from 'vite-plus/test'

import {
  consumeClaimedAttempt,
  createLockManagerDispatchOwnership,
  runDurableEffect,
  reconcileAttempt,
  type ClaimedAttempt,
} from './index.ts'
import { createMemoryJournalStore } from './testing.ts'

it('allows exactly one handoff when admission reenters consumption', async () => {
  let reenter: (() => void) | undefined
  let handoffs = 0
  await runDurableEffect({
    store: createMemoryJournalStore(),
    scopeKey: 's',
    payload: null,
    admit: () => {
      const callback = reenter
      reenter = undefined
      callback?.()
      return true
    },
    dispatch: async (attempt) => {
      const send = () => {
        if (consumeClaimedAttempt(attempt)) {
          handoffs++
        }
      }
      reenter = send
      send()
      return { outcome: 'confirmed', output: null }
    },
  })
  expect(handoffs).toBe(1)
})

it('refuses handoff when admission aborts the dispatch signal', async () => {
  const controller = new AbortController()
  let consuming = false
  let authorized: boolean | undefined
  await runDurableEffect({
    store: createMemoryJournalStore(),
    scopeKey: 's',
    payload: null,
    signal: controller.signal,
    admit: () => {
      if (consuming) {
        controller.abort()
      }
      return true
    },
    dispatch: async (attempt) => {
      consuming = true
      authorized = consumeClaimedAttempt(attempt)
      return { outcome: 'uncertain' }
    },
  })
  expect(authorized).toBe(false)
})

it.each([
  { scopeKey: 'other' },
  { attemptId: 'other' },
  { revision: 'other' },
  { scopeKey: ' s ' },
  { attemptId: '' },
])('refuses a fence with mismatched identity %j before dispatch', async (identity) => {
  const ownership = createLockManagerDispatchOwnership({
    locks: () => ({
      request: async (_name, _options, callback) =>
        callback({ ownerId: 'o', fenceToken: 'f', ...identity }),
    }),
    lockPrefix: 'lock:',
  })
  let dispatches = 0
  const store = { ...createMemoryJournalStore(), ownership }
  await expect(
    runDurableEffect({
      store,
      scopeKey: 's',
      payload: null,
      dispatch: async () => {
        dispatches++
        return { outcome: 'confirmed', output: null }
      },
    }),
  ).rejects.toThrow()
  expect(dispatches).toBe(0)
  expect((await store.read('s'))?.status).toBe('pending')
})

it('promises only the runtime string keys of a claimed attempt', async () => {
  expectTypeOf<'__claimedAttemptBrand'>().not.toMatchTypeOf<keyof ClaimedAttempt>()
  let present = false
  await runDurableEffect({
    store: createMemoryJournalStore(),
    scopeKey: 's',
    payload: null,
    dispatch: async (attempt) => {
      present = '__claimedAttemptBrand' in attempt
      return { outcome: 'confirmed', output: null }
    },
  })
  expect(present).toBe(false)
})

it.each([9, 10, 11])('checks the persisted deadline at handoff after %i ms', async (elapsed) => {
  let now = 1
  let sends = 0
  await runDurableEffect({
    store: createMemoryJournalStore(),
    scopeKey: 's',
    payload: null,
    maxHandoffMs: 10,
    clock: () => now,
    dispatch: async (attempt) => {
      now += elapsed
      if (consumeClaimedAttempt(attempt)) {
        sends++
      }
      return { outcome: 'uncertain' }
    },
  })
  expect(sends).toBe(elapsed < 10 ? 1 : 0)
})

it.each([
  { maxHandoffMs: 0 },
  { maxHandoffMs: 1.5 },
  { settleGraceMs: -1 },
  { settleGraceMs: Infinity },
  { maxHandoffMs: 86400001 },
])('refuses invalid liveness settings %j before claim', async (options) => {
  const store = createMemoryJournalStore()
  await expect(
    runDurableEffect({
      store,
      scopeKey: 's',
      payload: null,
      ...options,
      dispatch: async () => ({ outcome: 'uncertain' }),
    }),
  ).rejects.toMatchObject({ code: 'CHECKPOINT_WRITE_FAILED' })
  expect(await store.read('s')).toBeNull()
})

it.each([undefined, 0, '30000'])(
  'quarantines a pending record with deadline %j',
  async (handoffDeadlineMs) => {
    const store = createMemoryJournalStore()
    const claim = await store.claim({
      scopeKey: 's',
      attemptId: 'a',
      nextRevision: 'r',
      payload: null,
      steps: [],
      stepIndex: 0,
      nowMs: 1,
    })
    store.seedRawRecord('s', JSON.stringify({ ...claim, handoffDeadlineMs }))
    expect((await store.read('s'))?.status).toBe('quarantined')
  },
)

it('keeps the pending fence across an inconclusive read and a delayed absence result', async () => {
  const store = createMemoryJournalStore()
  const claim = await store.claim({
    scopeKey: 'order',
    attemptId: 'a',
    nextRevision: 'r',
    stepIndex: 0,
    steps: [],
    payload: null,
    nowMs: 100,
  })
  let now = 101
  const options = {
    store,
    scopeKey: claim.scopeKey,
    attemptId: claim.attemptId,
    expectedRevision: claim.revision,
    clock: () => now,
  }
  await reconcileAttempt({ ...options, reconciler: async () => ({ verdict: 'unknown' }) })
  expect(await store.read('order')).toEqual(claim)
  const result = await reconcileAttempt({
    ...options,
    reconciler: async () => {
      now = 60100
      return { verdict: 'absent' }
    },
  })
  expect(result).toMatchObject({ verdict: 'retry-after', retryAfterMs: 60100, released: false })
  expect(await store.read('order')).toEqual(claim)
})
