import { expect, expectTypeOf, it } from 'vite-plus/test'

import {
  consumeClaimedAttempt,
  createLockManagerDispatchOwnership,
  runDurableEffect,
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
