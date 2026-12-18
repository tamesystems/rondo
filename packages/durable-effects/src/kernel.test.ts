import { describe, expect, it } from 'vite-plus/test'

import {
  AttemptConflictError,
  CheckpointWriteError,
  DurabilityPolicyError,
  JOURNAL_RECORD_VERSION,
  QuarantinedRecordError,
  attestAttempt,
  consumeClaimedAttempt,
  decodeJournalRecord,
  isAttemptConflictError,
  isCheckpointWriteError,
  isClaimedAttempt,
  isDurabilityPolicyError,
  isQuarantinedRecordError,
  reconcileAttempt,
  releaseTerminalRecord,
  runDurableEffect,
  dispatchOwnershipKey,
  type DispatchResult,
  type JournalStore,
  type ClaimedAttempt,
} from './index.ts'
import { createMemoryJournalStore } from './testing.ts'

describe('branded errors and guards', () => {
  it('identifies errors via Symbol.for brands independent of instanceof', () => {
    const cp = new CheckpointWriteError('disk full', { scopeKey: 's1' })
    const ac = new AttemptConflictError('locked', {
      scopeKey: 's1',
      existingStatus: 'pending',
    })
    const dp = new DurabilityPolicyError('best effort', {
      durability: 'best-effort',
      scopeKey: 's1',
    })
    const qr = new QuarantinedRecordError('s1', 'bad json', { rawSnapshot: '{' })

    expect(isCheckpointWriteError(cp)).toBe(true)
    expect(isAttemptConflictError(ac)).toBe(true)
    expect(isDurabilityPolicyError(dp)).toBe(true)
    expect(isQuarantinedRecordError(qr)).toBe(true)

    // Cross-copy plain object with matching Symbol.for brand still matches!
    const crossCopy = { [Symbol.for('@tamesystems/durable-effects/CheckpointWriteError')]: true }
    expect(isCheckpointWriteError(crossCopy)).toBe(true)
    expect(isAttemptConflictError(crossCopy)).toBe(false)
    expect(isDurabilityPolicyError(null)).toBe(false)
    expect(isQuarantinedRecordError(new Error('plain'))).toBe(false)
  })
})

describe('decodeJournalRecord and quarantine', () => {
  it('quarantines corrupt JSON, unknown schemaVersion, and scopeKey mismatches deterministically', () => {
    const badJson = decodeJournalRecord('order:1', '{truncated')
    const badJsonAgain = decodeJournalRecord('order:1', '{truncated')
    expect(badJson.status).toBe('quarantined')
    expect(badJson.revision).toBe(badJsonAgain.revision)
    expect(badJson.quarantineReason).toContain('JSON')

    const unknownVersion = decodeJournalRecord(
      'order:1',
      JSON.stringify({
        schemaVersion: 2,
        scopeKey: 'order:1',
        attemptId: 'a1',
        revision: 'r1',
        status: 'pending',
        stepIndex: 0,
        steps: [],
        payload: {},
        createdAtMs: 1,
        updatedAtMs: 1,
      }),
    )
    expect(unknownVersion.status).toBe('quarantined')
    expect(unknownVersion.quarantineReason).toContain('schemaVersion')

    const wrongScope = decodeJournalRecord(
      'order:1',
      JSON.stringify({
        schemaVersion: JOURNAL_RECORD_VERSION,
        scopeKey: 'order:2',
        attemptId: 'a1',
        revision: 'r1',
        status: 'pending',
        stepIndex: 0,
        steps: [],
        payload: {},
        createdAtMs: 1,
        updatedAtMs: 1,
      }),
    )
    expect(wrongScope.status).toBe('quarantined')
    expect(wrongScope.quarantineReason).toContain('scopeKey')
  })

  it('blocks direct store.clear on quarantined records and clears only via attestAttempt discard-quarantined with exact token', async () => {
    const store = createMemoryJournalStore()
    store.seedRawRecord('quarantined:1', '{"schemaVersion":0}')

    const quarantined = await store.read('quarantined:1')
    expect(quarantined?.status).toBe('quarantined')

    await expect(store.clear('quarantined:1', 'wrong-rev')).rejects.toSatisfy(
      isAttemptConflictError,
    )
    await expect(store.clear('quarantined:1', quarantined!.revision)).rejects.toSatisfy(
      isAttemptConflictError,
    )
    await expect(
      attestAttempt({
        store,
        token: {
          scopeKey: 'quarantined:1',
          attemptId: quarantined!.attemptId,
          revision: 'wrong-rev',
        },
        verdict: 'discard-quarantined',
      }),
    ).rejects.toSatisfy(isAttemptConflictError)
    await expect(
      attestAttempt({
        store,
        token: {
          scopeKey: 'quarantined:1',
          attemptId: quarantined!.attemptId,
          revision: quarantined!.revision,
        },
        verdict: 'absent',
      }),
    ).rejects.toSatisfy(isAttemptConflictError)

    const discarded = await attestAttempt({
      store,
      token: {
        scopeKey: 'quarantined:1',
        attemptId: quarantined!.attemptId,
        revision: quarantined!.revision,
      },
      verdict: 'discard-quarantined',
    })
    expect(discarded.verdict).toBe('discard-quarantined')
    expect(discarded.released).toBe(true)
    expect(await store.read('quarantined:1')).toBeNull()
  })
})

describe('runDurableEffect', () => {
  it('revokes the failed dispatch permit before classification and settlement', async () => {
    const inner = createMemoryJournalStore()
    let captured: unknown
    let liveDuringClassification: boolean | undefined
    let lateHandoffs = 0
    const store: JournalStore = {
      ...inner,
      async settle(request) {
        await Promise.resolve()
        if (consumeClaimedAttempt(captured)) {
          lateHandoffs++
        }
        return inner.settle(request)
      },
    }
    const result = await runDurableEffect({
      store,
      scopeKey: 'order',
      payload: {},
      dispatch: async (attempt) => {
        captured = attempt
        throw new Error('before handoff')
      },
      isRejectedError: () => {
        liveDuringClassification = isClaimedAttempt(captured)
        return true
      },
    })
    expect(result).toMatchObject({ outcome: 'rejected', dispatch: 'not-sent' })
    expect((await store.read('order'))?.status).toBe('rejected')
    expect(lateHandoffs).toBe(0)
    expect(liveDuringClassification).toBe(false)
  })

  it('claims and settles the locked store and scope when the options alias changes', async () => {
    const original = createMemoryJournalStore()
    const replacement = createMemoryJournalStore()
    const store: JournalStore = {
      ...original,
      ownership: {
        isHeld: (key) => original.ownership.isHeld(key),
        hold(key, work) {
          return original.ownership.hold(key, async () => {
            options.store = replacement
            options.scopeKey = 'other'
            return work()
          })
        },
      },
    }
    const options = {
      store,
      scopeKey: 'order',
      attemptId: 'attempt',
      payload: {},
      dispatch: async () => {
        expect(await original.ownership.isHeld(dispatchOwnershipKey('order', 'attempt'))).toBe(true)
        return { outcome: 'confirmed' as const, output: 1 }
      },
    }
    const result = await runDurableEffect(options)
    expect(result).toMatchObject({ outcome: 'confirmed', record: { scopeKey: 'order' } })
    expect(await original.read('order')).toEqual(result.record)
    expect(await replacement.read('other')).toBeNull()
  })

  it.each(['classifier', 'formatting'] as const)(
    'preserves the dispatch error after %s fails',
    async (failure) => {
      const store = createMemoryJournalStore()
      const error: unknown =
        failure === 'formatting' ? Object.create(null) : new Error('reply lost')
      let handoffs = 0
      const result = await runDurableEffect({
        store,
        scopeKey: 'order',
        payload: {},
        dispatch: async () => {
          handoffs++
          throw error
        },
        isRejectedError: () => {
          if (failure === 'classifier') {
            throw new CheckpointWriteError('classification failed')
          }
          return true
        },
      })
      expect(handoffs).toBe(1)
      expect(result.outcome).toBe('uncertain')
      expect(result.outcome === 'uncertain' && result.error).toBe(error)
      expect(result.record.status).toBe('pending')
      expect(await store.read('order')).toEqual(result.record)
    },
  )

  it.each([
    null,
    {},
    { outcome: 'invalid' },
    { outcome: 'confirmed' },
    { outcome: 'rejected', dispatch: 'invalid' },
    { outcome: 'uncertain', message: 42 },
  ])('keeps the checkpoint for invalid dispatch result %j', async (invalid) => {
    const store = createMemoryJournalStore()
    const result = await runDurableEffect({
      store,
      scopeKey: 'order',
      payload: {},
      dispatch: async () => invalid as unknown as DispatchResult,
    })
    expect(result.outcome).toBe('uncertain')
    expect(result.outcome === 'uncertain' && result.error).toBe(invalid)
    expect(result.record.status).toBe('pending')
    expect(await store.read('order')).toEqual(result.record)
  })

  it.each(['clock', 'createId'] as const)(
    'keeps the checkpoint when settlement %s throws',
    async (source) => {
      const store = createMemoryJournalStore()
      let sent = false
      const error = new Error(source)
      function failAfterDispatch<T>(value: T): T {
        if (sent) {
          throw error
        }
        return value
      }
      const result = await runDurableEffect({
        store,
        scopeKey: 'order',
        attemptId: 'attempt',
        payload: {},
        clock: () => (source === 'clock' ? failAfterDispatch(1) : 1),
        createId: () => (source === 'createId' ? failAfterDispatch('revision') : 'revision'),
        dispatch: async () => {
          sent = true
          return { outcome: 'confirmed', output: 1 }
        },
      })
      expect(result.outcome).toBe('uncertain')
      expect(result.outcome === 'uncertain' && result.error).toBe(error)
      expect(result.record.status).toBe('pending')
      expect(await store.read('order')).toEqual(result.record)
    },
  )

  it('settles a throwing initial admission as rejected before handoff', async () => {
    const store = createMemoryJournalStore()
    const error = new Error('admission unavailable')
    let handoffs = 0
    const result = await runDurableEffect({
      store,
      scopeKey: 'order',
      payload: {},
      admit: () => {
        throw error
      },
      dispatch: async () => {
        handoffs++
        return { outcome: 'confirmed', output: 1 }
      },
    })
    expect(handoffs).toBe(0)
    expect(result).toMatchObject({
      outcome: 'rejected',
      dispatch: 'not-sent',
      error,
      record: { status: 'rejected' },
    })
    expect(await store.read('order')).toEqual(result.record)
  })

  it('defaults thrown errors (including plain duck-typed dispatch objects) to uncertain unless caller-supplied isRejectedError matches, and propagates dispatch evidence', async () => {
    const store = createMemoryJournalStore()

    // Plain object duck-typing (`{ dispatch: 'not-sent' }`) MUST NOT bypass caller policy.
    const duckTyped = Object.assign(new Error('Untrusted duck-typed error'), {
      dispatch: 'not-sent' as const,
    })
    const first = await runDurableEffect({
      store,
      scopeKey: 'eff:duck-1',
      payload: { sku: 'A' },
      dispatch: async (attempt) => {
        expect(isClaimedAttempt(attempt)).toBe(true)
        throw duckTyped
      },
    })
    expect(first.outcome).toBe('uncertain')
    expect((await store.read('eff:duck-1'))?.status).toBe('uncertain')

    const nestedDuckTyped = Object.assign(new Error('Untrusted nested duck-typed error'), {
      details: { dispatch: 'not-sent' as const },
    })
    const second = await runDurableEffect({
      store,
      scopeKey: 'eff:duck-2',
      payload: { sku: 'A' },
      dispatch: async () => {
        throw nestedDuckTyped
      },
    })
    expect(second.outcome).toBe('uncertain')
    expect((await store.read('eff:duck-2'))?.status).toBe('uncertain')

    // Plain lookalike does NOT satisfy runtime isClaimedAttempt
    const persisted = await store.read('eff:duck-1')
    expect(isClaimedAttempt(persisted)).toBe(false)
    expect(
      isClaimedAttempt({
        ...persisted,
        status: 'pending',
        __claimedAttemptBrand: 'ClaimedAttempt',
      }),
    ).toBe(false)

    // Caller-supplied rejection predicate settles rejected with dispatch: 'not-sent'
    const third = await runDurableEffect({
      store,
      scopeKey: 'eff:1',
      payload: { sku: 'A' },
      isRejectedError: (err) => err instanceof Error && err.message === 'BUSINESS_REJECT',
      dispatch: async () => {
        throw new Error('BUSINESS_REJECT')
      },
    })
    expect(third.outcome).toBe('rejected')
    if (third.outcome === 'rejected') {
      expect(third.dispatch).toBe('not-sent')
    }
    expect((await store.read('eff:1'))?.status).toBe('rejected')

    // Explicit rejected dispatch with error preserves dispatch: 'sent'
    const fourth = await runDurableEffect({
      store,
      scopeKey: 'eff:1',
      expectedRevision: third.record.revision,
      payload: { sku: 'A' },
      dispatch: async () => ({
        outcome: 'rejected',
        dispatch: 'sent',
        error: new Error('Remote JDE validation failure'),
        message: 'Rejected by JDE',
      }),
    })
    expect(fourth.outcome).toBe('rejected')
    if (fourth.outcome === 'rejected') {
      expect(fourth.dispatch).toBe('sent')
    }
  })

  it('settles uncertain on ambiguous thrown errors and never auto-replays', async () => {
    const store = createMemoryJournalStore()
    let calls = 0

    const result = await runDurableEffect({
      store,
      scopeKey: 'eff:ambiguous',
      payload: { qty: 5 },
      dispatch: async () => {
        calls += 1
        throw new Error('ECONNRESET')
      },
    })

    expect(result.outcome).toBe('uncertain')
    expect(calls).toBe(1)
    expect((await store.read('eff:ambiguous'))?.status).toBe('uncertain')

    await expect(
      runDurableEffect({
        store,
        scopeKey: 'eff:ambiguous',
        payload: { qty: 5 },
        dispatch: async () => {
          calls += 1
          return { outcome: 'confirmed', output: true }
        },
      }),
    ).rejects.toSatisfy(isAttemptConflictError)
    expect(calls).toBe(1)
  })

  it('rejects pre-aborted signals before claiming anything in storage', async () => {
    const store = createMemoryJournalStore()
    let dispatched = false

    await expect(
      runDurableEffect({
        store,
        scopeKey: 'eff:aborted',
        payload: {},
        signal: { aborted: true, reason: new Error('user cancelled') },
        dispatch: async () => {
          dispatched = true
          return { outcome: 'confirmed', output: true }
        },
      }),
    ).rejects.toThrow('user cancelled')

    expect(dispatched).toBe(false)
    expect(await store.read('eff:aborted')).toBeNull()
  })

  it('enforces durability policy on best-effort stores before touching storage', async () => {
    const store = createMemoryJournalStore({ durability: 'best-effort' })
    let dispatched = false

    await expect(
      runDurableEffect({
        store,
        scopeKey: 'eff:policy',
        payload: {},
        dispatch: async () => {
          dispatched = true
          return { outcome: 'confirmed', output: true }
        },
      }),
    ).rejects.toSatisfy(isDurabilityPolicyError)
    expect(dispatched).toBe(false)
    expect(await store.read('eff:policy')).toBeNull()
  })

  it('clears terminal records automatically when terminal is "release" while keeping uncertain records intact', async () => {
    const store = createMemoryJournalStore()
    const confirmed = await runDurableEffect({
      store,
      scopeKey: 'eff:retain-false-ok',
      payload: { n: 1 },
      terminal: 'release',
      dispatch: async () => ({ outcome: 'confirmed', output: 'ok' }),
    })
    expect(confirmed.outcome).toBe('confirmed')
    expect(await store.read('eff:retain-false-ok')).toBeNull()

    const rejected = await runDurableEffect({
      store,
      scopeKey: 'eff:retain-false-rej',
      payload: { n: 2 },
      terminal: 'release',
      dispatch: async () => ({ outcome: 'rejected', dispatch: 'sent', message: 'Denied' }),
    })
    expect(rejected.outcome).toBe('rejected')
    expect(await store.read('eff:retain-false-rej')).toBeNull()

    const uncertain = await runDurableEffect({
      store,
      scopeKey: 'eff:retain-false-unc',
      payload: { n: 3 },
      terminal: 'release',
      dispatch: async () => ({ outcome: 'uncertain', message: 'Timeout' }),
    })
    expect(uncertain.outcome).toBe('uncertain')
    expect((await store.read('eff:retain-false-unc'))?.status).toBe('uncertain')
  })

  it('acquires dispatch ownership BEFORE committing pending claim and revokes single-use ClaimedAttempt permits', async () => {
    const base = createMemoryJournalStore()
    let heldDuringClaim = false
    const instrumented = {
      ...base,
      async claim<P, O>(req: Parameters<typeof base.claim<P, O>>[0]) {
        heldDuringClaim = Boolean(
          await base.ownership.isHeld(
            `${encodeURIComponent(req.scopeKey)}:${encodeURIComponent(req.attemptId)}`,
          ),
        )
        return await base.claim<P, O>(req)
      },
    }

    let leakedAttempt: ClaimedAttempt | undefined
    let firstConsume = false
    let secondConsume = true

    const res = await runDurableEffect({
      store: instrumented,
      scopeKey: 'eff:own-before-claim',
      payload: { order: 42 },
      dispatch: async (attempt) => {
        leakedAttempt = attempt
        expect(isClaimedAttempt(attempt)).toBe(true)
        firstConsume = consumeClaimedAttempt(attempt)
        secondConsume = consumeClaimedAttempt(attempt)
        return { outcome: 'confirmed', output: 'done' }
      },
    })
    expect(res.outcome).toBe('confirmed')
    expect(heldDuringClaim).toBe(true)
    expect(firstConsume).toBe(true)
    expect(secondConsume).toBe(false)
    expect(isClaimedAttempt(leakedAttempt)).toBe(false)

    // Unconsumed attempt is ALSO revoked automatically when dispatch/hold exits.
    let unconsumedAttempt: ClaimedAttempt | undefined
    await runDurableEffect({
      store: base,
      scopeKey: 'eff:auto-revoke',
      payload: { order: 43 },
      dispatch: async (attempt) => {
        unconsumedAttempt = attempt
        expect(isClaimedAttempt(attempt)).toBe(true)
        return { outcome: 'confirmed', output: 'ok' }
      },
    })
    expect(isClaimedAttempt(unconsumedAttempt)).toBe(false)
    expect(consumeClaimedAttempt(unconsumedAttempt)).toBe(false)

    // Symbol.for forgery can NEVER pass isClaimedAttempt / consumeClaimedAttempt.
    const forged: Record<string | symbol, unknown> = {
      schemaVersion: 1,
      scopeKey: 'eff:forged',
      attemptId: 'att-forged',
      revision: 'rev-forged',
      status: 'pending',
      stepIndex: 0,
      steps: [],
      payload: {},
      createdAtMs: 1,
      updatedAtMs: 1,
      [Symbol.for('@tamesystems/durable-effects/ClaimedAttempt')]: true,
    }
    expect(isClaimedAttempt(forged)).toBe(false)
    expect(consumeClaimedAttempt(forged)).toBe(false)
  })
})

async function claimPending(store: JournalStore, scopeKey: string) {
  return store.claim({
    scopeKey,
    attemptId: scopeKey + '-attempt',
    nextRevision: scopeKey + '-revision',
    payload: {},
    stepIndex: 0,
    steps: [],
    nowMs: 1,
  })
}

describe('attestAttempt', () => {
  it('rejects an unknown verdict without changing the inspected record', async () => {
    const store = createMemoryJournalStore()
    const token = await claimPending(store, 'unknown')
    await expect(
      // @ts-expect-error A JavaScript caller can pass a reconciliation-only verdict.
      attestAttempt({ store, token, verdict: 'unknown' }),
    ).rejects.toThrow('Invalid attestation verdict.')
    expect(await store.read(token.scopeKey)).toEqual(token)
  })

  it.each(['retain', 'release'] as const)(
    'reports a remaining receipt after %s',
    async (terminal) => {
      const inner = createMemoryJournalStore()
      const store = {
        ...inner,
        clear: async () => {
          throw new Error('clear failed')
        },
      }
      const token = await claimPending(store, 'receipt')
      const result = await attestAttempt({ store, token, verdict: 'confirmed', terminal })
      expect(result.record?.status).toBe('confirmed')
      expect(await store.read(token.scopeKey)).toEqual(result.record)
      expect(result.released).toBe(false)
    },
  )

  it('attests the entry token when its caller immediately reuses it', async () => {
    const store = createMemoryJournalStore()
    const a = await claimPending(store, 'A')
    const b = await claimPending(store, 'B')
    const token = { scopeKey: a.scopeKey, attemptId: a.attemptId, revision: a.revision }
    const result = attestAttempt({ store, token, verdict: 'absent' })
    Object.assign(token, b)
    expect((await result).released).toBe(true)
    expect(await store.read('A')).toBeNull()
    expect(await store.read('B')).toEqual(b)
  })

  it('requires exact non-empty (scopeKey, attemptId, revision) token, enforces terminal-only clear, and checks active dispatch ownership', async () => {
    const store = createMemoryJournalStore()
    const unc = await runDurableEffect({
      store,
      scopeKey: 'att:1',
      payload: { order: 1 },
      dispatch: async () => ({ outcome: 'uncertain', message: 'Timed out' }),
    })

    // Direct store.clear on uncertain record must fail closed.
    await expect(store.clear('att:1', unc.record.revision)).rejects.toSatisfy(
      isAttemptConflictError,
    )

    // Missing/blank token fields fail closed.
    await expect(
      attestAttempt({
        store,
        token: { scopeKey: 'att:1', attemptId: '', revision: unc.record.revision },
        verdict: 'absent',
      }),
    ).rejects.toSatisfy(isAttemptConflictError)

    // discard-quarantined rejects non-quarantined records.
    await expect(
      attestAttempt({
        store,
        token: {
          scopeKey: 'att:1',
          attemptId: unc.record.attemptId,
          revision: unc.record.revision,
        },
        verdict: 'discard-quarantined',
      }),
    ).rejects.toSatisfy(isAttemptConflictError)

    // Attesting confirmed settles and clears terminal record by default.
    const confirmed = await attestAttempt({
      store,
      token: {
        scopeKey: 'att:1',
        attemptId: unc.record.attemptId,
        revision: unc.record.revision,
      },
      verdict: 'confirmed',
      evidence: { doc: 'SO-1' },
      message: 'Verified in JDE',
    })
    expect(confirmed.verdict).toBe('confirmed')
    expect(confirmed.released).toBe(true)
    expect(confirmed.record).toBeNull()
    expect(await store.read('att:1')).toBeNull()
  })
})

describe('reconcileAttempt', () => {
  it('applies read-back evidence to the inspected attempt when options are reused', async () => {
    const store = createMemoryJournalStore()
    const other = createMemoryJournalStore()
    const a = await claimPending(store, 'A')
    const b = await claimPending(other, 'B')
    let finish!: () => void
    const reading = new Promise<void>((resolve) => {
      finish = resolve
    })
    let inspected!: () => void
    const started = new Promise<void>((resolve) => {
      inspected = resolve
    })
    const options = {
      store,
      scopeKey: a.scopeKey,
      attemptId: a.attemptId,
      expectedRevision: a.revision,
      reconciler: async (record: { scopeKey: string }) => {
        inspected()
        await reading
        return { verdict: 'confirmed' as const, evidence: record.scopeKey }
      },
    }
    const result = reconcileAttempt(options)
    await started
    Object.assign(options, {
      store: other,
      scopeKey: b.scopeKey,
      attemptId: b.attemptId,
      expectedRevision: b.revision,
    })
    finish()
    expect((await result).record?.scopeKey).toBe('A')
    expect(await store.read('A')).toMatchObject({ status: 'confirmed', output: 'A' })
    expect(await other.read('B')).toEqual(b)
  })

  it('preserves the unresolved record when cancelled during read-back', async () => {
    const store = createMemoryJournalStore()
    const token = await claimPending(store, 'cancel')
    const controller = new AbortController()
    const reason = new Error('session changed')
    await expect(
      reconcileAttempt({
        store,
        scopeKey: token.scopeKey,
        attemptId: token.attemptId,
        expectedRevision: token.revision,
        releaseMode: 'clear',
        signal: controller.signal,
        reconciler: async () => {
          await Promise.resolve()
          controller.abort(reason)
          return { verdict: 'absent' }
        },
      }),
    ).rejects.toBe(reason)
    expect(await store.read(token.scopeKey)).toEqual(token)
  })

  it('advances to confirmed, keeps unknown locked, and unlocks absent without auto-replay', async () => {
    const store = createMemoryJournalStore()

    // Case 1: confirmed
    const u1 = await runDurableEffect({
      store,
      scopeKey: 'rec:confirm',
      payload: { doc: 1 },
      dispatch: async () => ({ outcome: 'uncertain' }),
    })
    const r1 = await reconcileAttempt({
      store,
      scopeKey: 'rec:confirm',
      attemptId: u1.record.attemptId,
      expectedRevision: u1.record.revision,
      reconciler: async () => ({ verdict: 'confirmed', evidence: { jdeDoc: 42 } }),
    })
    expect(r1.verdict).toBe('confirmed')
    expect(r1.released).toBe(true)
    expect(r1.record?.status).toBe('confirmed')
    expect(r1.record?.output).toEqual({ jdeDoc: 42 })

    // Reconciling an already confirmed attempt throws AttemptConflictError
    await expect(
      reconcileAttempt({
        store,
        scopeKey: 'rec:confirm',
        attemptId: u1.record.attemptId,
        expectedRevision: r1.record!.revision,
        reconciler: async () => ({ verdict: 'confirmed' }),
      }),
    ).rejects.toSatisfy(isAttemptConflictError)

    // Case 2: absent with releaseMode: 'clear'
    const u2 = await runDurableEffect({
      store,
      scopeKey: 'rec:clear',
      payload: { doc: 2 },
      dispatch: async () => ({ outcome: 'uncertain' }),
    })
    const r2 = await reconcileAttempt({
      store,
      scopeKey: 'rec:clear',
      attemptId: u2.record.attemptId,
      expectedRevision: u2.record.revision,
      releaseMode: 'clear',
      reconciler: async () => ({ verdict: 'absent', message: 'not found in ledger' }),
    })
    expect(r2.verdict).toBe('absent')
    expect(r2.released).toBe(true)
    expect(r2.record).toBeNull()
    expect(await store.read('rec:clear')).toBeNull()
  })

  it('rejects concurrent reconcileAttempt while a pending runDurableEffect attempt is actively dispatching, while still allowing orphaned pending recovery', async () => {
    const store = createMemoryJournalStore()
    let releaseDispatch!: (result: {
      readonly outcome: 'uncertain'
      readonly message: string
    }) => void
    let markDispatched!: () => void
    const dispatched = new Promise<void>((resolve) => {
      markDispatched = resolve
    })

    const inFlight = runDurableEffect({
      store,
      scopeKey: 'rec:live-pending',
      payload: { doc: 99 },
      dispatch: async () => {
        markDispatched()
        return new Promise((resolve) => {
          releaseDispatch = resolve
        })
      },
    })

    await dispatched
    const pendingRec = await store.read('rec:live-pending')
    expect(pendingRec?.status).toBe('pending')

    let reconcilerCalls = 0
    await expect(
      reconcileAttempt({
        store,
        scopeKey: 'rec:live-pending',
        attemptId: pendingRec!.attemptId,
        expectedRevision: pendingRec!.revision,
        releaseMode: 'clear',
        reconciler: async () => {
          reconcilerCalls += 1
          return { verdict: 'absent' }
        },
      }),
    ).rejects.toSatisfy(isAttemptConflictError)
    expect(reconcilerCalls).toBe(0)
    expect((await store.read('rec:live-pending'))?.status).toBe('pending')

    // Once the live dispatch finishes as uncertain, reconciliation succeeds on the settled revision.
    releaseDispatch({ outcome: 'uncertain', message: 'Timeout after send' })
    const settled = await inFlight
    expect(settled.outcome).toBe('uncertain')
    const afterDone = await reconcileAttempt({
      store,
      scopeKey: 'rec:live-pending',
      attemptId: settled.record.attemptId,
      expectedRevision: settled.record.revision,
      releaseMode: 'clear',
      reconciler: async () => ({ verdict: 'absent', message: 'Verified absent' }),
    })
    expect(afterDone.verdict).toBe('absent')
    expect(afterDone.released).toBe(true)
    expect(await store.read('rec:live-pending')).toBeNull()

    // An orphaned pending record (e.g. from a crashed process with no active dispatch) CAN be reconciled.
    const orphaned = await store.claim({
      scopeKey: 'rec:orphaned-pending',
      attemptId: 'orphan-attempt',
      nextRevision: 'orphan-rev-1',
      payload: { doc: 101 },
      stepIndex: 0,
      steps: [],
      nowMs: 1_700_000_000_000,
    })
    const recovered = await reconcileAttempt({
      store,
      scopeKey: 'rec:orphaned-pending',
      attemptId: orphaned.attemptId,
      expectedRevision: orphaned.revision,
      reconciler: async () => ({ verdict: 'confirmed', evidence: { doc: 101 } }),
    })
    expect(recovered.verdict).toBe('confirmed')
    expect(recovered.released).toBe(true)
  })
})

describe('releaseTerminalRecord', () => {
  it('clears retained confirmed/rejected terminal receipts strictly by immutable token and refuses blocking or stale records', async () => {
    const store = createMemoryJournalStore()
    const confirmed = await runDurableEffect({
      store,
      scopeKey: 'term:confirmed',
      payload: { doc: 1 },
      terminal: 'retain',
      dispatch: async () => ({ outcome: 'confirmed', output: { ok: true } }),
    })
    expect((await store.read('term:confirmed'))?.status).toBe('confirmed')

    // Wrong revision or attemptId is rejected and preserves the receipt.
    await expect(
      releaseTerminalRecord({
        store,
        token: {
          scopeKey: 'term:confirmed',
          attemptId: confirmed.record.attemptId,
          revision: 'wrong-rev',
        },
      }),
    ).rejects.toSatisfy(isAttemptConflictError)
    expect((await store.read('term:confirmed'))?.status).toBe('confirmed')

    // Matching token clears the retained terminal receipt cleanly.
    const released = await releaseTerminalRecord({
      store,
      token: {
        scopeKey: confirmed.record.scopeKey,
        attemptId: confirmed.record.attemptId,
        revision: confirmed.record.revision,
      },
    })
    expect(released).toBe(true)
    expect(await store.read('term:confirmed')).toBeNull()

    // Non-terminal uncertain record cannot be released via releaseTerminalRecord.
    const uncertain = await runDurableEffect({
      store,
      scopeKey: 'term:uncertain',
      payload: { doc: 2 },
      dispatch: async () => ({ outcome: 'uncertain', message: 'timeout' }),
    })
    await expect(
      releaseTerminalRecord({
        store,
        token: {
          scopeKey: uncertain.record.scopeKey,
          attemptId: uncertain.record.attemptId,
          revision: uncertain.record.revision,
        },
      }),
    ).rejects.toSatisfy(isAttemptConflictError)
    expect((await store.read('term:uncertain'))?.status).toBe('uncertain')
  })
})

describe('v1 journal write and recovery boundaries', () => {
  const claim = {
    scopeKey: 'order:0001',
    attemptId: '0001',
    nextRevision: 'r',
    payload: {},
    stepIndex: 0,
    steps: [],
    nowMs: 1,
  }
  const pending =
    '{"schemaVersion":1,"scopeKey":"order:0001","attemptId":"0001","revision":"r","status":"pending","handoffDeadlineMs":30001,"settleGraceMs":30000,"stepIndex":0,"steps":[],"payload":{},"createdAtMs":1,"updatedAtMs":1}'
  const receipt =
    '{"schemaVersion":1,"scopeKey":"order:0001","attemptId":"0","revision":"0001","status":"confirmed","stepIndex":1,"steps":[{"stepId":"01","status":"confirmed","attempts":1,"updatedAtMs":2}],"payload":{"order":"0001"},"output":{"01":"0"},"createdAtMs":1,"updatedAtMs":2}'

  it.each([pending, receipt])(
    'reads an existing v1 checkpoint without changing its fields',
    (raw) => {
      expect(decodeJournalRecord(claim.scopeKey, raw)).toStrictEqual(JSON.parse(raw))
    },
  )

  it('preserves omitted output when a v1 pending checkpoint remains unresolved', async () => {
    const store = createMemoryJournalStore()
    store.seedRawRecord(claim.scopeKey, pending)
    await reconcileAttempt({
      store,
      scopeKey: claim.scopeKey,
      attemptId: '0001',
      expectedRevision: 'r',
      reconciler: async () => ({ verdict: 'unknown' }),
    })
    const retained = await store.read(claim.scopeKey)
    expect(retained?.status).toBe('uncertain')
    expect(retained).not.toHaveProperty('output')
  })

  it.each(['settle', 'claim'])(
    'rejects an unchanged revision during %s without replacing the checkpoint',
    async (operation) => {
      const store = createMemoryJournalStore()
      await store.claim(claim)
      if (operation === 'claim') {
        await store.settle({
          ...claim,
          expectedRevision: 'r',
          nextRevision: 'r2',
          status: 'confirmed',
        })
      }
      const before = store.snapshotRaw(claim.scopeKey)
      const write =
        operation === 'claim'
          ? store.claim({ ...claim, expectedRevision: 'r2', nextRevision: 'r2' })
          : store.settle({ ...claim, expectedRevision: 'r', status: 'uncertain' })
      await expect(write).rejects.toSatisfy(isCheckpointWriteError)
      expect(store.snapshotRaw(claim.scopeKey)).toBe(before)
    },
  )

  it.each([
    { attemptId: '' },
    { attemptId: '  ' },
    { stepIndex: -1 },
    { stepIndex: 0.5 },
    { nowMs: Infinity },
  ])('rejects invalid claim metadata %j before storage', async (patch) => {
    const store = createMemoryJournalStore()
    await expect(store.claim({ ...claim, ...patch })).rejects.toSatisfy(isCheckpointWriteError)
    expect(await store.read(claim.scopeKey)).toBeNull()
  })

  it('refuses dispatch with a blank attempt id', async () => {
    const store = createMemoryJournalStore()
    let calls = 0
    await expect(
      runDurableEffect({
        ...claim,
        store,
        attemptId: '',
        dispatch: async () => {
          calls++
          return { outcome: 'confirmed', output: 1 }
        },
      }),
    ).rejects.toSatisfy(isCheckpointWriteError)
    expect(calls).toBe(0)
  })

  it.each([NaN, new Map(), new Date(0), () => 1])(
    'retains pending when confirmed evidence cannot survive JSON (%s)',
    async (output) => {
      const store = createMemoryJournalStore()
      const result = await runDurableEffect({
        ...claim,
        store,
        dispatch: async () => ({ outcome: 'confirmed', output }),
      })
      expect(result.outcome).toBe('uncertain')
      expect(await store.read(claim.scopeKey)).toMatchObject({
        status: 'pending',
        attemptId: '0001',
      })
    },
  )

  it.each([
    { schemaVersion: { toString: null, valueOf: null } },
    { status: { toString: null, valueOf: null } },
    { message: 123 },
    { stepIndex: 1 },
    { attemptId: '  ' },
  ])('lists past a malformed v1 field %j', async (patch) => {
    const store = createMemoryJournalStore()
    store.seedRawRecord(
      'bad',
      JSON.stringify({ ...JSON.parse(pending), scopeKey: 'bad', ...patch }),
    )
    store.seedRawRecord(claim.scopeKey, pending)
    expect((await store.list()).map((row) => row.status)).toEqual(['quarantined', 'pending'])
  })

  it('keeps quarantine revisions bounded and private while identifying the full raw string', () => {
    const prefix = 'private-order-detail'.repeat(8192)
    const revision = decodeJournalRecord(claim.scopeKey, prefix + 'A').revision
    expect(revision.length).toBeLessThanOrEqual(64)
    expect(revision).toMatch(/^quarantined:v2:163841:[0-9a-f]{32}$/)
    expect(revision).not.toContain('private-order-detail')
    expect(decodeJournalRecord(claim.scopeKey, prefix + 'B').revision).not.toBe(revision)
    expect(decodeJournalRecord(claim.scopeKey, '\u0100\uD800').revision).toBe(
      'quarantined:v2:2:66ad33f193757277b806e89d2ca45b92',
    )
  })

  it('keeps the colliding damaged replacement at atomic discard', async () => {
    const inner = createMemoryJournalStore()
    inner.seedRawRecord(claim.scopeKey, 'costarring')
    const token = await inner.read(claim.scopeKey)
    const store: JournalStore = {
      ...inner,
      clear(scope, revision, options) {
        inner.seedRawRecord(scope, 'liquid')
        return inner.clear(scope, revision, options)
      },
    }
    await expect(
      attestAttempt({ store, token: token!, verdict: 'discard-quarantined' }),
    ).rejects.toSatisfy(isAttemptConflictError)
    expect(inner.snapshotRaw(claim.scopeKey)).toBe('liquid')
  })
})
