import { describe, expect, it } from 'vite-plus/test'

import {
  AttemptConflictError,
  CheckpointWriteError,
  DurabilityPolicyError,
  JOURNAL_RECORD_VERSION,
  QuarantinedRecordError,
  decodeJournalRecord,
  isAttemptConflictError,
  isCheckpointWriteError,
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

  it('allows explicit clear of a quarantined record only with its exact revision', async () => {
    const store = createMemoryJournalStore()
    store.seedRawRecord('legacy:1', '{"schemaVersion":0}')

    const quarantined = await store.read('legacy:1')
    expect(quarantined?.status).toBe('quarantined')

    await expect(store.clear('legacy:1', 'wrong-rev')).rejects.toSatisfy(isAttemptConflictError)
    await store.clear('legacy:1', quarantined!.revision)
    expect(await store.read('legacy:1')).toBeNull()
  })
})

describe('runDurableEffect', () => {
  it('settles rejected when dispatch throws a not-sent error or matches isRejectedError', async () => {
    const store = createMemoryJournalStore()

    const notSentErr = Object.assign(new Error('Validation failed before send'), {
      dispatch: 'not-sent' as const,
    })
    const first = await runDurableEffect({
      store,
      scopeKey: 'eff:1',
      payload: { sku: 'A' },
      dispatch: async () => {
        throw notSentErr
      },
    })
    expect(first.outcome).toBe('rejected')
    expect((await store.read('eff:1'))?.status).toBe('rejected')

    // Nested auth error shape (`details.dispatch === 'not-sent'`)
    const nestedNotSent = Object.assign(new Error('Auth cancelled'), {
      details: { dispatch: 'not-sent' as const },
    })
    const second = await runDurableEffect({
      store,
      scopeKey: 'eff:1',
      payload: { sku: 'A' },
      dispatch: async () => {
        throw nestedNotSent
      },
    })
    expect(second.outcome).toBe('rejected')

    // Custom rejection predicate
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
