import { describe, expect, it } from 'vite-plus/test'

import {
  AttemptConflictError,
  CheckpointWriteError,
  DurabilityPolicyError,
  JOURNAL_RECORD_VERSION,
  QuarantinedRecordError,
  attestAttempt,
  decodeJournalRecord,
  isAttemptConflictError,
  isCheckpointWriteError,
  isClaimedAttempt,
  isDurabilityPolicyError,
  isQuarantinedRecordError,
  reconcileAttempt,
  runDurableEffect,
  runDurableSteps,
} from './index.ts'
import { createFaultyJournalStore, createMemoryJournalStore } from './testing.ts'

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
    store.seedRawRecord('legacy:1', '{"schemaVersion":0}')

    const quarantined = await store.read('legacy:1')
    expect(quarantined?.status).toBe('quarantined')

    await expect(store.clear('legacy:1', 'wrong-rev')).rejects.toSatisfy(isAttemptConflictError)
    await expect(store.clear('legacy:1', quarantined!.revision)).rejects.toSatisfy(
      isAttemptConflictError,
    )
    await expect(
      attestAttempt({
        store,
        token: {
          scopeKey: 'legacy:1',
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
          scopeKey: 'legacy:1',
          attemptId: quarantined!.attemptId,
          revision: quarantined!.revision,
        },
        verdict: 'absent',
      }),
    ).rejects.toSatisfy(isAttemptConflictError)

    const discarded = await attestAttempt({
      store,
      token: {
        scopeKey: 'legacy:1',
        attemptId: quarantined!.attemptId,
        revision: quarantined!.revision,
      },
      verdict: 'discard-quarantined',
    })
    expect(discarded.verdict).toBe('discard-quarantined')
    expect(discarded.released).toBe(true)
    expect(await store.read('legacy:1')).toBeNull()
  })
})

describe('runDurableEffect', () => {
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

  it('clears terminal records automatically when retainTerminal is false while keeping uncertain records intact', async () => {
    const store = createMemoryJournalStore()
    const confirmed = await runDurableEffect({
      store,
      scopeKey: 'eff:retain-false-ok',
      payload: { n: 1 },
      retainTerminal: false,
      dispatch: async () => ({ outcome: 'confirmed', output: 'ok' }),
    })
    expect(confirmed.outcome).toBe('confirmed')
    expect(await store.read('eff:retain-false-ok')).toBeNull()

    const rejected = await runDurableEffect({
      store,
      scopeKey: 'eff:retain-false-rej',
      payload: { n: 2 },
      retainTerminal: false,
      dispatch: async () => ({ outcome: 'rejected', dispatch: 'sent', message: 'Denied' }),
    })
    expect(rejected.outcome).toBe('rejected')
    expect(await store.read('eff:retain-false-rej')).toBeNull()

    const uncertain = await runDurableEffect({
      store,
      scopeKey: 'eff:retain-false-unc',
      payload: { n: 3 },
      retainTerminal: false,
      dispatch: async () => ({ outcome: 'uncertain', message: 'Timeout' }),
    })
    expect(uncertain.outcome).toBe('uncertain')
    expect((await store.read('eff:retain-false-unc'))?.status).toBe('uncertain')
  })
})

describe('attestAttempt', () => {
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

  it('rejects concurrent reconcileAttempt while a pending runDurableEffect or runDurableSteps attempt is actively dispatching, while still allowing orphaned pending recovery', async () => {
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

    // Live runDurableSteps step is also protected while actively dispatching.
    let releaseStep!: (result: { readonly outcome: 'confirmed'; readonly output: string }) => void
    let markStepDispatched!: () => void
    const stepDispatched = new Promise<void>((resolve) => {
      markStepDispatched = resolve
    })
    const stepRun = runDurableSteps({
      store,
      scopeKey: 'rec:live-step',
      payload: { doc: 100 },
      steps: [
        {
          stepId: 's1',
          dispatch: async () => {
            markStepDispatched()
            return new Promise((resolve) => {
              releaseStep = resolve
            })
          },
        },
      ],
    })
    await stepDispatched
    const liveStepRec = await store.read('rec:live-step')
    expect(liveStepRec?.status).toBe('pending')
    await expect(
      reconcileAttempt({
        store,
        scopeKey: 'rec:live-step',
        attemptId: liveStepRec!.attemptId,
        expectedRevision: liveStepRec!.revision,
        reconciler: async () => ({ verdict: 'confirmed' }),
      }),
    ).rejects.toSatisfy(isAttemptConflictError)
    releaseStep({ outcome: 'confirmed', output: 'ok' })
    expect((await stepRun).outcome).toBe('confirmed')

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

describe('runDurableSteps', () => {
  it('executes sequential steps, persists outputs, halts on uncertain, and resumes after reconciliation without re-running completed steps', async () => {
    const store = createMemoryJournalStore()
    const log: string[] = []
    let failStep2 = true

    const steps = [
      {
        stepId: 'create-header',
        dispatch: async () => {
          log.push('create-header')
          return { outcome: 'confirmed' as const, output: { orderNumber: 'SO-700' } }
        },
      },
      {
        stepId: 'issue-inventory',
        dispatch: async (ctx: { readonly stepOutputs: Readonly<Record<string, unknown>> }) => {
          log.push(`issue-inventory:${JSON.stringify(ctx.stepOutputs['create-header'])}`)
          if (failStep2) {
            return { outcome: 'uncertain' as const, message: 'timeout on inventory issue' }
          }
          return { outcome: 'confirmed' as const, output: { batchId: 'B-9' } }
        },
      },
      {
        stepId: 'print-label',
        dispatch: async (ctx: { readonly stepOutputs: Readonly<Record<string, unknown>> }) => {
          log.push(`print-label:${JSON.stringify(ctx.stepOutputs['issue-inventory'])}`)
          return { outcome: 'confirmed' as const, output: { printed: true } }
        },
      },
    ]

    // First run halts at step 1 (issue-inventory) as uncertain; step 2 never runs.
    const first = await runDurableSteps({
      store,
      scopeKey: 'saga:order-700',
      payload: { lineCount: 3 },
      steps,
    })
    expect(first.outcome).toBe('uncertain')
    expect(first.completedSteps).toBe(1)
    expect(first.failedStepIndex).toBe(1)
    expect(first.stepOutputs).toEqual({ 'create-header': { orderNumber: 'SO-700' } })
    expect(log).toEqual(['create-header', 'issue-inventory:{"orderNumber":"SO-700"}'])

    // Blind resume while step 1 is uncertain is BLOCKED!
    await expect(
      runDurableSteps({
        store,
        scopeKey: 'saga:order-700',
        payload: { lineCount: 3 },
        steps,
      }),
    ).rejects.toSatisfy(isAttemptConflictError)

    // Reconcile step 1 as CONFIRMED remotely -> advances stepIndex to 2 with evidence!
    const reconciled = await reconcileAttempt({
      store,
      scopeKey: 'saga:order-700',
      attemptId: first.record.attemptId,
      expectedRevision: first.record.revision,
      reconciler: async () => ({ verdict: 'confirmed', evidence: { batchId: 'B-9-RECONCILED' } }),
    })
    expect(reconciled.verdict).toBe('confirmed')
    expect(reconciled.record?.stepIndex).toBe(2)

    // Resume now executes ONLY step 2 (print-label) using reconciled output from step 1!
    const resumed = await runDurableSteps({
      store,
      scopeKey: 'saga:order-700',
      payload: { lineCount: 3 },
      steps,
    })
    expect(resumed.outcome).toBe('confirmed')
    expect(resumed.completedSteps).toBe(3)
    expect(resumed.stepOutputs).toEqual({
      'create-header': { orderNumber: 'SO-700' },
      'issue-inventory': { batchId: 'B-9-RECONCILED' },
      'print-label': { printed: true },
    })
    expect(log).toEqual([
      'create-header',
      'issue-inventory:{"orderNumber":"SO-700"}',
      'print-label:{"batchId":"B-9-RECONCILED"}',
    ])

    // Also test absent verdict resuming AT the absent step without re-running step 0!
    log.length = 0
    failStep2 = true
    const runB = await runDurableSteps({
      store,
      scopeKey: 'saga:order-701',
      payload: { lineCount: 1 },
      steps,
    })
    expect(runB.outcome).toBe('uncertain')

    await reconcileAttempt({
      store,
      scopeKey: 'saga:order-701',
      attemptId: runB.record.attemptId,
      expectedRevision: runB.record.revision,
      reconciler: async () => ({ verdict: 'absent', message: 'not posted' }),
    })

    failStep2 = false
    const resumedB = await runDurableSteps({
      store,
      scopeKey: 'saga:order-701',
      payload: { lineCount: 1 },
      steps,
    })
    expect(resumedB.outcome).toBe('confirmed')
    // create-header ran ONCE, issue-inventory ran twice (initial uncertain + new explicit attempt), print-label ran ONCE
    expect(log).toEqual([
      'create-header',
      'issue-inventory:{"orderNumber":"SO-700"}',
      'issue-inventory:{"orderNumber":"SO-700"}',
      'print-label:{"batchId":"B-9"}',
    ])
  })

  it('halts in uncertain when settlement fails mid-saga and rejects invalid step definitions', async () => {
    const inner = createMemoryJournalStore()
    let stepCalls = 0
    const faulty = createFaultyJournalStore(inner, {
      killBeforeSettle: () => stepCalls === 2,
    })

    const res = await runDurableSteps({
      store: faulty,
      scopeKey: 'saga:kill',
      payload: {},
      steps: [
        {
          stepId: 's1',
          dispatch: async () => {
            stepCalls += 1
            return { outcome: 'confirmed', output: 1 }
          },
        },
        {
          stepId: 's2',
          dispatch: async () => {
            stepCalls += 1
            return { outcome: 'confirmed', output: 2 }
          },
        },
        {
          stepId: 's3',
          dispatch: async () => {
            stepCalls += 1
            return { outcome: 'confirmed', output: 3 }
          },
        },
      ],
    })

    expect(res.outcome).toBe('uncertain')
    expect(res.failedStepIndex).toBe(1)
    expect(stepCalls).toBe(2)

    await expect(
      runDurableSteps({ store: inner, scopeKey: 'saga:empty', payload: {}, steps: [] }),
    ).rejects.toThrow(RangeError)

    await expect(
      runDurableSteps({
        store: inner,
        scopeKey: 'saga:dup',
        payload: {},
        steps: [
          { stepId: 'a', dispatch: async () => ({ outcome: 'confirmed', output: 1 }) },
          { stepId: 'a', dispatch: async () => ({ outcome: 'confirmed', output: 2 }) },
        ],
      }),
    ).rejects.toThrow(RangeError)
  })
})
