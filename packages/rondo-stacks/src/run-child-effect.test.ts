import {
  AttemptConflictError,
  createInProcessDispatchOwnership,
  createJournalStore,
  isAttemptConflictError,
  isDurabilityPolicyError,
  runDurableEffect,
  type ClaimRequest,
  type ClaimedAttempt,
  type JournalStore,
  type RunDurableEffectOptions,
} from '@tamesystems/durable-effects'
import { createMemoryCasKv } from '@tamesystems/durable-effects/testing'
import { describe, expect, it, vi } from 'vite-plus/test'

import { runChildEffect } from './run-child-effect.ts'

function createStrictStore() {
  const casKv = createMemoryCasKv()
  const store = createJournalStore(casKv, createInProcessDispatchOwnership(), 'strict')
  return { casKv, store }
}

function createClock(start = 1_750_000_000_000): () => number {
  let now = start
  return () => {
    now += 100
    return now
  }
}

describe('runChildEffect (R6.4e-3a)', () => {
  it('AT1: claims with terminal retain, invokes onClaimed before dispatch, and retains confirmed receipt', async () => {
    const { store } = createStrictStore()
    const scopeKey = 'v2|tx-step|stack-1|run-1|step-1'
    const events: string[] = []
    let pendingStatusDuringOnClaimed: string | undefined
    let claimedAttemptId: string | undefined
    let claimedRevision: string | undefined

    const result = await runChildEffect({
      store,
      scopeKey,
      attemptPrefix: 'txs',
      clock: createClock(),
      payload: { runId: 'run-1', stepId: 'step-1', amount: 42 },
      onClaimed: async (attempt) => {
        events.push('onClaimed')
        claimedAttemptId = attempt.attemptId
        claimedRevision = attempt.revision
        const persisted = await store.read(scopeKey)
        pendingStatusDuringOnClaimed = persisted?.status
      },
      dispatch: async (attempt) => {
        events.push('dispatch')
        expect(attempt.attemptId).toBe(claimedAttemptId)
        expect(attempt.revision).toBe(claimedRevision)
        return {
          outcome: 'confirmed',
          output: { docNumber: 'SO-1001' },
          message: 'Created order SO-1001.',
        }
      },
    })

    expect(events).toEqual(['onClaimed', 'dispatch'])
    expect(pendingStatusDuringOnClaimed).toBe('pending')
    expect(result.kind).toBe('confirmed')
    if (result.kind !== 'confirmed') {
      return
    }
    expect(result.alreadyConfirmed).toBe(false)
    expect(result.output).toEqual({ docNumber: 'SO-1001' })
    expect(result.message).toBe('Created order SO-1001.')
    expect(result.token).toEqual({
      scopeKey,
      attemptId: result.record.attemptId,
      revision: result.record.revision,
    })
    expect(result.record.status).toBe('confirmed')

    const retained = await store.read<{ runId: string }, { docNumber: string }>(scopeKey)
    expect(retained).not.toBeNull()
    expect(retained?.status).toBe('confirmed')
    expect(retained?.output).toEqual({ docNumber: 'SO-1001' })
    expect(retained?.attemptId).toBe(result.token.attemptId)
    expect(retained?.revision).toBe(result.token.revision)
  })

  it('AT2: short-circuits on a retained confirmed receipt with zero onClaimed or dispatch calls', async () => {
    const { store } = createStrictStore()
    const scopeKey = 'v2|tx-unit|stack-1|run-1|step-2|unit-a'

    const first = await runChildEffect({
      store,
      scopeKey,
      attemptPrefix: 'txu',
      clock: createClock(),
      payload: { unitKey: 'unit-a' },
      dispatch: async () => ({
        outcome: 'confirmed',
        output: { serverId: 'DOC-900' },
        message: 'Confirmed unit-a.',
      }),
    })
    expect(first.kind).toBe('confirmed')
    if (first.kind !== 'confirmed') {
      return
    }

    const onClaimed = vi.fn()
    const dispatch = vi.fn()

    const second = await runChildEffect<{ unitKey: string }, { serverId: string }>({
      store,
      scopeKey,
      attemptPrefix: 'txu',
      clock: createClock(),
      payload: { unitKey: 'unit-a' },
      onClaimed,
      dispatch,
    })

    expect(onClaimed).not.toHaveBeenCalled()
    expect(dispatch).not.toHaveBeenCalled()
    expect(second.kind).toBe('confirmed')
    if (second.kind !== 'confirmed') {
      return
    }
    expect(second.alreadyConfirmed).toBe(true)
    expect(second.output).toEqual({ serverId: 'DOC-900' })
    expect(second.message).toBe('Confirmed unit-a.')
    expect(second.token).toEqual(first.token)
    expect(second.record).toEqual(first.record)
  })

  it('AT3: replaces a retained rejected receipt via expectedRevision CAS on explicit resume', async () => {
    const { store } = createStrictStore()
    const scopeKey = 'v2|tx-blob|stack-1|run-1|upload-1|0|blob-1'

    const claimCalls: ClaimRequest<unknown>[] = []
    const spiedStore: JournalStore = {
      durability: store.durability,
      ownership: store.ownership,
      data: store.data,
      read: (key) => store.read(key),
      list: (prefix) => store.list(prefix),
      claim: (req) => {
        claimCalls.push(req)
        return store.claim(req)
      },
      settle: (req) => store.settle(req),
      clear: (key, expectedRev, opts) => store.clear(key, expectedRev, opts),
    }

    const failed = await runChildEffect({
      store: spiedStore,
      scopeKey,
      attemptPrefix: 'txb',
      clock: createClock(),
      payload: { blobId: 'blob-1' },
      dispatch: async () => ({
        outcome: 'rejected',
        dispatch: 'sent',
        message: 'EnterpriseOne rejected attachment metadata.',
      }),
    })
    expect(failed.kind).toBe('rejected')
    if (failed.kind !== 'rejected') {
      return
    }
    const rejectedRevision = failed.token.revision
    const rejectedAttemptId = failed.token.attemptId

    const events: string[] = []
    const resumed = await runChildEffect({
      store: spiedStore,
      scopeKey,
      attemptPrefix: 'txb',
      clock: createClock(1_750_000_010_000),
      payload: { blobId: 'blob-1' },
      onClaimed: () => {
        events.push('onClaimed')
      },
      dispatch: async () => {
        events.push('dispatch')
        return {
          outcome: 'confirmed',
          output: { uploaded: true, sequence: 7 },
          message: 'Uploaded attachment.',
        }
      },
    })

    expect(claimCalls).toHaveLength(2)
    expect(claimCalls[1]?.expectedRevision).toBe(rejectedRevision)
    expect(events).toEqual(['onClaimed', 'dispatch'])
    expect(resumed.kind).toBe('confirmed')
    if (resumed.kind !== 'confirmed') {
      return
    }
    expect(resumed.alreadyConfirmed).toBe(false)
    expect(resumed.output).toEqual({ uploaded: true, sequence: 7 })
    expect(resumed.token.attemptId).not.toBe(rejectedAttemptId)
    expect(resumed.token.revision).not.toBe(rejectedRevision)

    const retained = await store.read(scopeKey)
    expect(retained?.status).toBe('confirmed')
    expect(retained?.attemptId).toBe(resumed.token.attemptId)
    expect(retained?.revision).toBe(resumed.token.revision)
  })

  it('AT4: blocks pending, uncertain, and quarantined records with zero dispatches and exact blockingToken', async () => {
    const scopeBase = 'v2|tx-print|stack-1|run-1'

    // 1. Pending blocking record
    {
      const { store } = createStrictStore()
      const scopeKey = `${scopeBase}|pending-step`
      const pending = await store.claim({
        scopeKey,
        attemptId: 'txp-pending-1',
        nextRevision: 'txp-rev-pending-1',
        payload: { label: 'Pallet' },
        stepIndex: 0,
        steps: [],
        nowMs: 1_750_000_000_000,
      })

      const onClaimed = vi.fn()
      const dispatch = vi.fn()
      const res = await runChildEffect({
        store,
        scopeKey,
        payload: { label: 'Pallet' },
        onClaimed,
        dispatch,
      })

      expect(onClaimed).not.toHaveBeenCalled()
      expect(dispatch).not.toHaveBeenCalled()
      expect(res.kind).toBe('conflict')
      if (res.kind !== 'conflict') {
        return
      }
      expect(isAttemptConflictError(res.error)).toBe(true)
      expect(res.blockingToken).toEqual({
        scopeKey: pending.scopeKey,
        attemptId: pending.attemptId,
        revision: pending.revision,
      })
    }

    // 2. Uncertain blocking record
    {
      const { store } = createStrictStore()
      const scopeKey = `${scopeBase}|uncertain-step`
      const first = await runChildEffect({
        store,
        scopeKey,
        clock: createClock(),
        payload: { label: 'Pallet' },
        dispatch: async () => ({
          outcome: 'uncertain',
          message: 'Printer socket dropped before ACK.',
        }),
      })
      expect(first.kind).toBe('uncertain')
      if (first.kind !== 'uncertain') {
        return
      }

      const onClaimed = vi.fn()
      const dispatch = vi.fn()
      const res = await runChildEffect({
        store,
        scopeKey,
        clock: createClock(),
        payload: { label: 'Pallet' },
        onClaimed,
        dispatch,
      })

      expect(onClaimed).not.toHaveBeenCalled()
      expect(dispatch).not.toHaveBeenCalled()
      expect(res.kind).toBe('conflict')
      if (res.kind !== 'conflict') {
        return
      }
      expect(isAttemptConflictError(res.error)).toBe(true)
      expect(res.blockingToken).toEqual(first.token)
    }

    // 3. Quarantined (corrupt JSON) blocking record
    {
      const { casKv, store } = createStrictStore()
      const scopeKey = `${scopeBase}|quarantined-step`
      await casKv.cas(scopeKey, null, '{corrupt-json')
      const quarantined = await store.read(scopeKey)
      expect(quarantined?.status).toBe('quarantined')

      const onClaimed = vi.fn()
      const dispatch = vi.fn()
      const res = await runChildEffect({
        store,
        scopeKey,
        clock: createClock(),
        payload: { label: 'Pallet' },
        onClaimed,
        dispatch,
      })

      expect(onClaimed).not.toHaveBeenCalled()
      expect(dispatch).not.toHaveBeenCalled()
      expect(res.kind).toBe('conflict')
      if (res.kind !== 'conflict') {
        return
      }
      expect(isAttemptConflictError(res.error)).toBe(true)
      expect(res.blockingToken).toEqual({
        scopeKey: quarantined!.scopeKey,
        attemptId: quarantined!.attemptId,
        revision: quarantined!.revision,
      })
    }
  })

  it('AT5a: returns typed rejected (not-sent/sent) and uncertain results with retained receipts', async () => {
    for (const dispatchMode of ['not-sent', 'sent'] as const) {
      const { store } = createStrictStore()
      const scopeKey = `v2|tx-step|stack-1|run-5|rejected-${dispatchMode}`
      const res = await runChildEffect({
        store,
        scopeKey,
        clock: createClock(),
        payload: { step: dispatchMode },
        dispatch: async () => ({
          outcome: 'rejected',
          dispatch: dispatchMode,
          message: `Rejected (${dispatchMode}).`,
        }),
      })
      expect(res.kind).toBe('rejected')
      if (res.kind !== 'rejected') {
        return
      }
      expect(res.dispatch).toBe(dispatchMode)
      expect(res.message).toBe(`Rejected (${dispatchMode}).`)
      const retained = await store.read(scopeKey)
      expect(retained?.status).toBe('rejected')
      expect(res.token).toEqual({
        scopeKey,
        attemptId: retained?.attemptId,
        revision: retained?.revision,
      })
    }

    const { store } = createStrictStore()
    const scopeKey = 'v2|tx-step|stack-1|run-5|uncertain'
    const res = await runChildEffect({
      store,
      scopeKey,
      clock: createClock(),
      payload: { step: 'uncertain' },
      dispatch: async () => ({
        outcome: 'uncertain',
        message: 'AIS response timed out.',
      }),
    })
    expect(res.kind).toBe('uncertain')
    if (res.kind !== 'uncertain') {
      return
    }
    expect(res.message).toBe('AIS response timed out.')
    const retained = await store.read(scopeKey)
    expect(retained?.status).toBe('uncertain')
    expect(res.token).toEqual({
      scopeKey,
      attemptId: retained?.attemptId,
      revision: retained?.revision,
    })
  })

  it('AT5b: handles onClaimed throws, admit loss, ambiguous dispatch throws, and DurabilityPolicyError with zero swallowed errors', async () => {
    // 1. onClaimed throws before dispatch -> zero dispatch calls, rejected not-sent, retained receipt
    const { store } = createStrictStore()
    const hookScope = 'v2|tx-step|stack-1|run-5|on-claimed-throw'
    const hookError = new Error('Parent run CAS revision mismatch.')
    const dispatch = vi.fn()
    const hookRes = await runChildEffect({
      store,
      scopeKey: hookScope,
      clock: createClock(),
      payload: { step: 'on-claimed-throw' },
      onClaimed: async () => {
        throw hookError
      },
      dispatch,
    })
    expect(dispatch).not.toHaveBeenCalled()
    expect(hookRes.kind).toBe('rejected')
    if (hookRes.kind === 'rejected') {
      expect(hookRes.dispatch).toBe('not-sent')
      expect(hookRes.message).toBe('Parent run CAS revision mismatch.')
      expect(hookRes.error).toBe(hookError)
      const retained = await store.read(hookScope)
      expect(retained?.status).toBe('rejected')
      expect(hookRes.token).toEqual({
        scopeKey: hookScope,
        attemptId: retained?.attemptId,
        revision: retained?.revision,
      })
    }

    // 2. Admit flips false during onClaimed await -> zero dispatch calls, rejected not-sent
    const admitScope = 'v2|tx-step|stack-1|run-5|admit-flips'
    let admitted = true
    const admitDispatch = vi.fn()
    const admitRes = await runChildEffect({
      store,
      scopeKey: admitScope,
      clock: createClock(),
      payload: { step: 'admit-flips' },
      admit: () => admitted,
      onClaimed: async (_attempt: ClaimedAttempt<unknown>) => {
        admitted = false
      },
      dispatch: admitDispatch,
    })
    expect(admitDispatch).not.toHaveBeenCalled()
    expect(admitRes.kind).toBe('rejected')
    if (admitRes.kind === 'rejected') {
      expect(admitRes.dispatch).toBe('not-sent')
      expect((await store.read(admitScope))?.status).toBe('rejected')
    }

    // 3. DurabilityPolicyError on best-effort store when strict durability is required
    const bestEffortStore = createJournalStore(
      createMemoryCasKv(),
      createInProcessDispatchOwnership(),
      'best-effort',
    )
    const policyScope = 'v2|tx-step|stack-1|run-5|best-effort'
    const policyOnClaimed = vi.fn()
    const policyDispatch = vi.fn()
    const policyRes = await runChildEffect({
      store: bestEffortStore,
      scopeKey: policyScope,
      clock: createClock(),
      payload: { step: 'best-effort' },
      onClaimed: policyOnClaimed,
      dispatch: policyDispatch,
    })
    expect(policyOnClaimed).not.toHaveBeenCalled()
    expect(policyDispatch).not.toHaveBeenCalled()
    expect(policyRes.kind).toBe('error')
    if (policyRes.kind === 'error') {
      expect(isDurabilityPolicyError(policyRes.error)).toBe(true)
      expect(policyRes.message).toMatch(/best-effort/i)
    }
    expect(await bestEffortStore.read(policyScope)).toBeNull()
  })

  it('AT5c: fails closed on ambiguous dispatch throws, non-Error hook throws, and conflict re-read races', async () => {
    // 1. Ambiguous thrown error in dispatch -> uncertain with retained receipt
    const { store } = createStrictStore()
    const thrownScope = 'v2|tx-step|stack-1|run-5|thrown-ambiguous'
    const netErr = new Error('TCP connection reset by peer')
    const thrownRes = await runChildEffect({
      store,
      scopeKey: thrownScope,
      clock: createClock(),
      payload: { step: 'thrown-ambiguous' },
      dispatch: async () => {
        throw netErr
      },
    })
    expect(thrownRes.kind).toBe('uncertain')
    if (thrownRes.kind === 'uncertain') {
      expect(thrownRes.message).toBe('TCP connection reset by peer')
      expect(thrownRes.error).toBe(netErr)
      expect((await store.read(thrownScope))?.status).toBe('uncertain')
    }

    // 2. Non-Error throw in onClaimed preserves message and allows clean CAS resume
    const strScope = 'v2|tx-step|stack-1|run-5|string-throw'
    const failed = await runChildEffect({
      store,
      scopeKey: strScope,
      clock: createClock(),
      payload: { step: 'string-throw' },
      onClaimed: () => {
        throw 'journal write locked'
      },
      dispatch: vi.fn(),
    })
    expect(failed.kind).toBe('rejected')
    if (failed.kind === 'rejected') {
      expect(failed.dispatch).toBe('not-sent')
      expect(failed.message).toBe('journal write locked')
      expect(failed.error).toBe('journal write locked')
    }
    const resumed = await runChildEffect({
      store,
      scopeKey: strScope,
      clock: createClock(1_750_000_020_000),
      payload: { step: 'string-throw' },
      dispatch: async () => ({ outcome: 'confirmed', output: { ok: true }, message: 'Done.' }),
    })
    expect(resumed.kind).toBe('confirmed')
    if (resumed.kind === 'confirmed') {
      expect(resumed.alreadyConfirmed).toBe(false)
      expect(resumed.output).toEqual({ ok: true })
    }

    // 3. Concurrent race: another tab confirms between read and claim -> alreadyConfirmed: true
    const raceScope = 'v2|tx-step|stack-1|run-5|race-confirmed'
    let readCount = 0
    const racingStore: JournalStore = {
      durability: store.durability,
      ownership: store.ownership,
      data: store.data,
      read: async (key) => {
        readCount += 1
        return readCount === 1 ? null : store.read(key)
      },
      list: (prefix) => store.list(prefix),
      claim: async (req) => {
        await runChildEffect({
          store,
          scopeKey: raceScope,
          clock: createClock(),
          payload: { winner: true },
          dispatch: async () => ({
            outcome: 'confirmed',
            output: { winner: 'tab-2' },
            message: 'Winner confirmed.',
          }),
        })
        return store.claim(req)
      },
      settle: (req) => store.settle(req),
      clear: (key, rev, opts) => store.clear(key, rev, opts),
    }
    const raceDispatch = vi.fn()
    const raceRes = await runChildEffect<{ winner?: boolean }, { winner: string }>({
      store: racingStore,
      scopeKey: raceScope,
      clock: createClock(),
      payload: { winner: false },
      dispatch: raceDispatch,
    })
    expect(raceDispatch).not.toHaveBeenCalled()
    expect(raceRes.kind).toBe('confirmed')
    if (raceRes.kind === 'confirmed') {
      expect(raceRes.alreadyConfirmed).toBe(true)
      expect(raceRes.output).toEqual({ winner: 'tab-2' })
    }

    // 4. Conflict re-read failure surfaces read error while preserving blockingToken from error
    const flakyScope = 'v2|tx-step|stack-1|run-5|conflict-reread-fail'
    const pending = await store.claim({
      scopeKey: flakyScope,
      attemptId: 'tx-blocked-1',
      nextRevision: 'tx-rev-blocked-1',
      payload: { a: 1 },
      stepIndex: 0,
      steps: [],
      nowMs: 1_750_000_000_000,
    })
    let reads = 0
    const flakyReadStore: JournalStore = {
      durability: store.durability,
      ownership: store.ownership,
      data: store.data,
      read: async (key) => {
        reads += 1
        if (reads >= 2) {
          throw new Error('IndexedDB disconnected')
        }
        return store.read(key)
      },
      list: (prefix) => store.list(prefix),
      claim: (req) => store.claim(req),
      settle: (req) => store.settle(req),
      clear: (key, rev, opts) => store.clear(key, rev, opts),
    }
    const flakyRes = await runChildEffect({
      store: flakyReadStore,
      scopeKey: flakyScope,
      clock: createClock(),
      payload: { a: 1 },
      dispatch: vi.fn(),
    })
    expect(flakyRes.kind).toBe('conflict')
    if (flakyRes.kind === 'conflict') {
      expect(flakyRes.message).toContain('IndexedDB disconnected')
      expect(flakyRes.blockingToken).toEqual({
        scopeKey: pending.scopeKey,
        attemptId: pending.attemptId,
        revision: pending.revision,
      })
    }

    // 5. Bare CAS AttemptConflictError (no metadata on error) still extracts blockingToken from store.read,
    //    or returns undefined blockingToken when the conflicting record is gone
    const bareRaceScope = 'v2|tx-step|stack-1|run-5|bare-cas-conflict'
    const bareBlocking = await store.claim({
      scopeKey: bareRaceScope,
      attemptId: 'tx-bare-1',
      nextRevision: 'tx-rev-bare-1',
      payload: { b: 1 },
      stepIndex: 0,
      steps: [],
      nowMs: 1_750_000_000_000,
    })
    const bareConflictStore: JournalStore = {
      ...store,
      claim: async () => {
        throw new AttemptConflictError('CAS revision conflict')
      },
    }
    const bareRes = await runChildEffect({
      store: bareConflictStore,
      scopeKey: bareRaceScope,
      clock: createClock(),
      payload: { b: 1 },
      dispatch: vi.fn(),
    })
    expect(bareRes.kind).toBe('conflict')
    if (bareRes.kind === 'conflict') {
      expect(bareRes.blockingToken).toEqual({
        scopeKey: bareBlocking.scopeKey,
        attemptId: bareBlocking.attemptId,
        revision: bareBlocking.revision,
      })
    }

    const emptyConflictRes = await runChildEffect({
      store: bareConflictStore,
      scopeKey: 'v2|tx-step|stack-1|run-5|bare-cas-missing',
      clock: createClock(),
      payload: { b: 2 },
      dispatch: vi.fn(),
    })
    expect(emptyConflictRes.kind).toBe('conflict')
    if (emptyConflictRes.kind === 'conflict') {
      expect(emptyConflictRes.blockingToken).toBeUndefined()
    }
  })

  it('AT6: forwards claim/dispatch through custom runEffect while preserving terminal retain, CAS retry, short-circuit, onClaimed, and conflict extraction', async () => {
    const { store } = createStrictStore()
    const scopeKey = 'v2|tx-unit|stack-1|run-6|step-1|unit-1'
    const capturedCalls: RunDurableEffectOptions<unknown, unknown>[] = []
    const customRunEffect: typeof runDurableEffect = (opts) => {
      capturedCalls.push(opts as RunDurableEffectOptions<unknown, unknown>)
      return runDurableEffect(opts)
    }

    // 1. Initial call rejected -> routed through custom runEffect with terminal: 'retain'
    const rejected = await runChildEffect({
      store,
      scopeKey,
      attemptPrefix: 'txu',
      clock: createClock(),
      payload: { unitKey: 'unit-1' },
      runEffect: customRunEffect,
      dispatch: async () => ({
        outcome: 'rejected',
        dispatch: 'sent',
        message: 'First attempt rejected.',
      }),
    })
    expect(capturedCalls).toHaveLength(1)
    expect(capturedCalls[0]?.terminal).toBe('retain')
    expect(capturedCalls[0]?.expectedRevision).toBeUndefined()
    expect(rejected.kind).toBe('rejected')
    if (rejected.kind !== 'rejected') {
      return
    }

    // 2. Retry replaces rejected receipt via expectedRevision CAS and runs onClaimed before dispatch
    const events: string[] = []
    const confirmed = await runChildEffect({
      store,
      scopeKey,
      attemptPrefix: 'txu',
      clock: createClock(1_750_000_010_000),
      payload: { unitKey: 'unit-1' },
      runEffect: customRunEffect,
      onClaimed: () => {
        events.push('onClaimed')
      },
      dispatch: async () => {
        events.push('dispatch')
        return { outcome: 'confirmed', output: { serverId: 'SO-77' }, message: 'Confirmed.' }
      },
    })
    expect(capturedCalls).toHaveLength(2)
    expect(capturedCalls[1]?.terminal).toBe('retain')
    expect(capturedCalls[1]?.expectedRevision).toBe(rejected.token.revision)
    expect(events).toEqual(['onClaimed', 'dispatch'])
    expect(confirmed.kind).toBe('confirmed')
    if (confirmed.kind !== 'confirmed') {
      return
    }
    expect(confirmed.alreadyConfirmed).toBe(false)
    expect(confirmed.output).toEqual({ serverId: 'SO-77' })

    // 3. Subsequent call short-circuits on retained confirmed receipt with zero customRunEffect calls
    const replay = await runChildEffect<{ unitKey: string }, { serverId: string }>({
      store,
      scopeKey,
      attemptPrefix: 'txu',
      clock: createClock(1_750_000_020_000),
      payload: { unitKey: 'unit-1' },
      runEffect: customRunEffect,
      dispatch: vi.fn(),
    })
    expect(capturedCalls).toHaveLength(2)
    expect(replay.kind).toBe('confirmed')
    if (replay.kind === 'confirmed') {
      expect(replay.alreadyConfirmed).toBe(true)
      expect(replay.output).toEqual({ serverId: 'SO-77' })
    }

    // 4. Blocking pending record triggers AttemptConflictError through customRunEffect and extracts blockingToken
    const conflictScope = 'v2|tx-print|stack-1|run-6|print-1'
    const pending = await store.claim({
      scopeKey: conflictScope,
      attemptId: 'txp-pending-6',
      nextRevision: 'txp-rev-pending-6',
      payload: { label: 'Tag' },
      stepIndex: 0,
      steps: [],
      nowMs: 1_750_000_000_000,
    })
    const conflict = await runChildEffect({
      store,
      scopeKey: conflictScope,
      attemptPrefix: 'txp',
      clock: createClock(),
      payload: { label: 'Tag' },
      runEffect: customRunEffect,
      dispatch: vi.fn(),
    })
    expect(capturedCalls).toHaveLength(3)
    expect(conflict.kind).toBe('conflict')
    if (conflict.kind === 'conflict') {
      expect(conflict.blockingToken).toEqual({
        scopeKey: pending.scopeKey,
        attemptId: pending.attemptId,
        revision: pending.revision,
      })
    }
  })
})
