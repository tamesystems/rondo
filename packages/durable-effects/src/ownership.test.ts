import { expect, it } from 'vite-plus/test'

import {
  createInProcessDispatchOwnership,
  createLockManagerDispatchOwnership,
  runDurableEffect,
} from './index.ts'
import { createMemoryJournalStore } from './testing.ts'

it('refuses a second concurrent hold on the same backend key', async () => {
  const backend = new Map<string, number>()
  const first = createInProcessDispatchOwnership(backend)
  const second = createInProcessDispatchOwnership(backend)
  let entries = 0
  await first.hold('k', async () => {
    await expect(second.hold('k', async () => entries++)).rejects.toThrow()
    expect(second.isHeld('k')).toBe(true)
  })
  await second.hold('k', async () => entries++)
  expect(entries).toBe(1)
})

it('reports ownership when a lock probe returns undefined', async () => {
  const ownership = createLockManagerDispatchOwnership({
    locks: () => ({ request: async (_name, _options, callback) => callback(undefined) }),
    lockPrefix: 'lock:',
  })
  expect(await ownership.isHeld('k')).toBe(true)
})

it.each([
  ['\uD800', 'a'],
  ['s', '\uDFFF'],
])('reports a scoped checkpoint error for malformed identifiers', async (scopeKey, attemptId) => {
  let dispatches = 0
  await expect(
    runDurableEffect({
      store: createMemoryJournalStore(),
      scopeKey,
      attemptId,
      payload: null,
      dispatch: async () => {
        dispatches++
        return { outcome: 'confirmed', output: null }
      },
    }),
  ).rejects.toMatchObject({ name: 'CheckpointWriteError', scopeKey })
  expect(dispatches).toBe(0)
})
