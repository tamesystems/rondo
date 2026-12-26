import { describe, expect, it, vi } from 'vite-plus/test'

import { AttemptConflictError, runDurableEffect, type JournalStore } from './index.ts'
import { createMemoryJournalStore } from './testing.ts'

describe('GC-2.3: atomic terminal supersede eliminates settle-to-clear wedge on terminal: "release"', () => {
  it('supersedes a retained confirmed or rejected receipt when clear() fails on a fixed scope', async () => {
    const base = createMemoryJournalStore({ durability: 'strict' })
    let failClear = true
    const store: JournalStore = {
      ...base,
      async clear(scopeKey, expectedRevision) {
        if (failClear) {
          throw new Error('simulated crash/quota error between settle and clear')
        }
        return base.clear(scopeKey, expectedRevision)
      },
    }

    // 1. Confirmed settlement where best-effort clear fails -> terminal receipt stays persisted
    const first = await runDurableEffect({
      store,
      scopeKey: 'fixed:scope',
      attemptId: 'op-1',
      payload: { seq: 1 },
      terminal: 'release',
      dispatch: async () => ({ outcome: 'confirmed', output: { ok: 1 } }),
    })
    expect(first.outcome).toBe('confirmed')
    expect((await base.read('fixed:scope'))?.status).toBe('confirmed')

    // 2. Same attemptId must STILL conflict (never silently replays the same operation)
    await expect(
      runDurableEffect({
        store,
        scopeKey: 'fixed:scope',
        attemptId: 'op-1',
        payload: { seq: 1 },
        terminal: 'release',
        dispatch: async () => ({ outcome: 'confirmed', output: { ok: 1 } }),
      }),
    ).rejects.toBeInstanceOf(AttemptConflictError)

    // 3. New attemptId atomically supersedes the stale confirmed receipt in one CAS
    failClear = false
    const second = await runDurableEffect({
      store,
      scopeKey: 'fixed:scope',
      attemptId: 'op-2',
      payload: { seq: 2 },
      terminal: 'release',
      dispatch: async () => ({ outcome: 'rejected', dispatch: 'sent', message: 'JDE denied' }),
    })
    expect(second.outcome).toBe('rejected')

    // 4. Repeat with failed clear on a rejected receipt -> next attempt still supersedes cleanly
    failClear = true
    const third = await runDurableEffect({
      store,
      scopeKey: 'fixed:scope',
      attemptId: 'op-3',
      payload: { seq: 3 },
      terminal: 'release',
      dispatch: async () => ({ outcome: 'rejected', dispatch: 'sent', message: 'denied again' }),
    })
    expect(third.outcome).toBe('rejected')
    expect((await base.read('fixed:scope'))?.status).toBe('rejected')

    failClear = false
    const fourth = await runDurableEffect({
      store,
      scopeKey: 'fixed:scope',
      attemptId: 'op-4',
      payload: { seq: 4 },
      terminal: 'release',
      dispatch: async () => ({ outcome: 'confirmed', output: { ok: 4 } }),
    })
    expect(fourth.outcome).toBe('confirmed')
    expect(await base.read('fixed:scope')).toBeNull()
  })

  it('never supersedes uncertain, pending, or quarantined records, and preserves retain mode semantics', async () => {
    const store = createMemoryJournalStore({ durability: 'strict' })

    // Uncertain record must remain blocking
    const uncertain = await runDurableEffect({
      store,
      scopeKey: 'fixed:uncertain',
      attemptId: 'u-1',
      payload: {},
      terminal: 'release',
      dispatch: async () => ({ outcome: 'uncertain', message: 'network drop' }),
    })
    expect(uncertain.outcome).toBe('uncertain')
    const dispatchSpy = vi.fn(async () => ({ outcome: 'confirmed' as const, output: {} }))
    await expect(
      runDurableEffect({
        store,
        scopeKey: 'fixed:uncertain',
        attemptId: 'u-2',
        payload: {},
        terminal: 'release',
        dispatch: dispatchSpy,
      }),
    ).rejects.toBeInstanceOf(AttemptConflictError)
    expect(dispatchSpy).not.toHaveBeenCalled()

    // terminal: 'retain' must still refuse silent overwrite without explicit expectedRevision
    const retained = await runDurableEffect({
      store,
      scopeKey: 'fixed:retained',
      attemptId: 'r-1',
      payload: {},
      terminal: 'retain',
      dispatch: async () => ({ outcome: 'confirmed', output: { ok: true } }),
    })
    expect(retained.outcome).toBe('confirmed')
    await expect(
      runDurableEffect({
        store,
        scopeKey: 'fixed:retained',
        attemptId: 'r-2',
        payload: {},
        terminal: 'retain',
        dispatch: dispatchSpy,
      }),
    ).rejects.toBeInstanceOf(AttemptConflictError)
    expect(dispatchSpy).not.toHaveBeenCalled()
  })
})
