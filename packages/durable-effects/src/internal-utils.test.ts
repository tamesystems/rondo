import * as fc from 'fast-check'
import { describe, expect, it } from 'vite-plus/test'

import { KeyedMutex } from './async-mutex.ts'
import { AttemptConflictError, CheckpointWriteError } from './errors.ts'
import {
  assertCanClearRecord,
  assertValidScopeKey,
  buildReconciledStepPatch,
  canDiscardQuarantinedRecord,
  canReleaseTerminalRecord,
  canSettleTransition,
  computeClaimRecord,
  computeSettledRecord,
  decideThrownDispatchOutcome,
  isReconcilableRecord,
  isReconcileVerdictReleased,
  reconcileFallbackMessage,
  resolveRejectedDispatchMode,
  resolveSettlementOutcome,
  serializeCheckedRecord,
  shouldReleaseTerminalRecord,
  utf8ByteLength,
  verdictToStepStatus,
} from './internal-utils.ts'
import type {
  EffectOutcome,
  JournalRecord,
  JournalRecordStatus,
  ReconcileVerdict,
  TerminalRecordPolicy,
} from './types.ts'

function makeClearTestRecord(
  status: 'none' | JournalRecordStatus,
): JournalRecord<unknown, unknown> | null {
  if (status === 'none') {
    return null
  }
  return {
    schemaVersion: 1,
    scopeKey: 'scope:clear',
    attemptId: 'att-1',
    revision: 'rev-1',
    status,
    stepIndex: 0,
    steps: [],
    payload: {},
    createdAtMs: 1,
    updatedAtMs: 1,
  }
}

function shouldAllowClear(
  status: 'none' | JournalRecordStatus,
  revMatch: boolean,
  allowQuarantined: boolean,
): boolean {
  if (!revMatch) {
    return false
  }
  return (
    status === 'confirmed' ||
    status === 'rejected' ||
    (status === 'quarantined' && allowQuarantined)
  )
}

describe('durable-effects internal-utils exact boundaries', () => {
  it('enforces scopeKey length (16,384) and rejects unpaired UTF-16 surrogates', () => {
    expect(() => assertValidScopeKey('a'.repeat(16_384))).not.toThrow()
    expect(() => assertValidScopeKey('a'.repeat(16_385))).toThrow(CheckpointWriteError)
    // Short key containing an unpaired surrogate must still fail
    expect(() => assertValidScopeKey('ok-\uD800-bad')).toThrow(CheckpointWriteError)
  })

  it('computes exact UTF-8 byte lengths across every Unicode plane boundary', () => {
    expect(utf8ByteLength('')).toBe(0)
    expect(utf8ByteLength('\u007F')).toBe(1) // max 1-byte ASCII
    expect(utf8ByteLength('\u0080')).toBe(2) // min 2-byte UTF-8
    expect(utf8ByteLength('\u07FF')).toBe(2) // max 2-byte UTF-8
    expect(utf8ByteLength('\u0800')).toBe(3) // min 3-byte UTF-8
    expect(utf8ByteLength('\uD800\uDC00')).toBe(4) // min surrogate pair (U+10000)
    expect(utf8ByteLength('\uDBFF\uDFFF')).toBe(4) // max surrogate pair (U+10FFFF)
    expect(utf8ByteLength('\uE000')).toBe(3) // BMP private use above surrogates
  })

  it('enforces exact ROW_BYTES_MAX (33,554,432) boundary in serializeCheckedRecord', () => {
    const scopeKey = 'scope:max'
    const baseRecord: JournalRecord<string, unknown> = {
      schemaVersion: 1,
      scopeKey,
      attemptId: 'a1',
      revision: 'r1',
      status: 'pending',
      stepIndex: 0,
      steps: [],
      payload: '',
      createdAtMs: 1,
      handoffDeadlineMs: 30001,
      settleGraceMs: 30000,
      updatedAtMs: 1,
    }
    const overhead = utf8ByteLength(scopeKey) + utf8ByteLength(JSON.stringify(baseRecord))
    const exactFill = 33_554_432 - overhead
    expect(() =>
      serializeCheckedRecord(scopeKey, { ...baseRecord, payload: 'x'.repeat(exactFill) }),
    ).not.toThrow()
    expect(() =>
      serializeCheckedRecord(scopeKey, { ...baseRecord, payload: 'x'.repeat(exactFill + 1) }),
    ).toThrow(CheckpointWriteError)
  })

  it('KeyedMutex preserves strict FIFO serialization across 3 overlapping callers on the same key', async () => {
    const mutex = new KeyedMutex()
    const events: string[] = []
    let releaseFirst: (() => void) | undefined
    let releaseSecond: (() => void) | undefined
    const gate1 = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    const gate2 = new Promise<void>((resolve) => {
      releaseSecond = resolve
    })

    const p1 = mutex.run('k', async () => {
      events.push('start-1')
      await gate1
      events.push('end-1')
    })
    const p2 = mutex.run('k', async () => {
      events.push('start-2')
      await gate2
      events.push('end-2')
    })

    releaseFirst?.()
    await p1
    // Enqueue a 3rd caller while caller 2 is still active — must NOT overlap with caller 2
    const p3 = mutex.run('k', async () => {
      events.push('start-3')
      events.push('end-3')
    })
    await Promise.resolve()
    expect(events).toEqual(['start-1', 'end-1', 'start-2'])
    releaseSecond?.()
    await Promise.all([p2, p3])
    expect(events).toEqual(['start-1', 'end-1', 'start-2', 'end-2', 'start-3', 'end-3'])
  })

  it('assertCanClearRecord restricts clear strictly to terminal records (and quarantined only when allowQuarantined is true)', () => {
    const statuses: readonly ('none' | JournalRecordStatus)[] = [
      'none',
      'pending',
      'uncertain',
      'quarantined',
      'confirmed',
      'rejected',
    ]
    const quarantined = makeClearTestRecord('quarantined')
    expect(() => assertCanClearRecord('scope:clear', quarantined, 'rev-1')).toThrow(
      AttemptConflictError,
    )
    const cases: {
      readonly status: 'none' | JournalRecordStatus
      readonly revMatch: boolean
      readonly allowQuarantined: boolean
      readonly allowed: boolean
    }[] = []
    for (const status of statuses) {
      const existing = makeClearTestRecord(status)
      for (const revMatch of [false, true]) {
        const expectedRevision = revMatch ? 'rev-1' : 'rev-wrong'
        for (const allowQuarantined of [false, true]) {
          const run = () =>
            assertCanClearRecord('scope:clear', existing, expectedRevision, allowQuarantined)
          const allowed = shouldAllowClear(status, revMatch, allowQuarantined)
          if (allowed) {
            expect(run).not.toThrow()
          } else {
            expect(run).toThrow(AttemptConflictError)
          }
          cases.push({ status, revMatch, allowQuarantined, allowed })
        }
      }
    }
    expect(
      cases.filter((c) => c.allowed && (c.status === 'confirmed' || c.status === 'rejected'))
        .length,
    ).toBeGreaterThan(0)
    expect(
      cases.filter(
        (c) =>
          !c.allowed &&
          (c.status === 'pending' || c.status === 'uncertain') &&
          c.revMatch &&
          c.allowQuarantined,
      ).length,
    ).toBeGreaterThan(0)
    expect(
      cases.filter(
        (c) => !c.allowed && c.status === 'quarantined' && c.revMatch && !c.allowQuarantined,
      ).length,
    ).toBeGreaterThan(0)
    expect(
      cases.filter((c) => c.allowed && c.status === 'quarantined' && c.allowQuarantined).length,
    ).toBeGreaterThan(0)
  })

  it('exhaustive decision table: computeClaimRecord blocks pending/uncertain/quarantined and forbids silent overwrite of retained terminal receipts', () => {
    const statuses: readonly ('none' | JournalRecordStatus)[] = [
      'pending',
      'uncertain',
      'quarantined',
      'confirmed',
      'rejected',
      'none',
    ]
    const revModes: readonly { readonly name: string; readonly rev: string | undefined }[] = [
      { name: 'omitted', rev: undefined },
      { name: 'match', rev: 'rev-1' },
      { name: 'mismatch', rev: 'rev-stale' },
    ]
    const blockingStatuses = new Set<string>(['pending', 'uncertain', 'quarantined'])
    let allowedCount = 0
    let blockedByActiveStatus = 0
    let blockedSilentRetainedOverwrite = 0

    for (const status of statuses) {
      const existing = makeClearTestRecord(status)
      const isBlocking = blockingStatuses.has(status)
      for (const mode of revModes) {
        const shouldAllow =
          status === 'none' ? mode.name === 'omitted' : !isBlocking && mode.name === 'match'
        const run = () =>
          computeClaimRecord(existing, {
            scopeKey: 'scope:clear',
            attemptId: 'att-2',
            expectedRevision: mode.rev,
            nextRevision: 'rev-2',
            stepIndex: 0,
            steps: [],
            payload: { qty: 2 },
            nowMs: 2000,
          })
        if (shouldAllow) {
          expect(run).not.toThrow()
          const next = run()
          expect(next.status).toBe('pending')
          expect(next.revision).toBe('rev-2')
          allowedCount += 1
        } else {
          expect(run).toThrow(AttemptConflictError)
          if (isBlocking) {
            blockedByActiveStatus += 1
          } else if (existing !== null && mode.name === 'omitted') {
            blockedSilentRetainedOverwrite += 1
          }
        }
      }
    }
    expect(allowedCount).toBe(3)
    expect(blockedByActiveStatus).toBe(9)
    expect(blockedSilentRetainedOverwrite).toBe(2)

    // Negative control: a broken claim guard that lets 'quarantined' slip through must violate the invariant.
    const brokenClaimAllows = (status: 'none' | JournalRecordStatus) => status !== 'pending'
    const violations = statuses.filter(
      (status) => blockingStatuses.has(status) && brokenClaimAllows(status),
    )
    expect(violations).toEqual(['uncertain', 'quarantined'])
  })

  it('exhaustive decision table: canSettleTransition and computeSettledRecord enforce the strict state transition table', () => {
    const statuses: readonly ('none' | JournalRecordStatus)[] = [
      'none',
      'pending',
      'uncertain',
      'quarantined',
      'confirmed',
      'rejected',
    ]
    const targets: readonly EffectOutcome[] = ['confirmed', 'rejected', 'uncertain']
    const settleable = new Set<string>(['pending', 'uncertain'])
    const terminal = new Set<string>(['confirmed', 'rejected'])
    const tokenPairs: readonly {
      readonly attemptId: string
      readonly rev: string
      readonly valid: boolean
    }[] = [
      { attemptId: 'att-wrong', rev: 'rev-stale', valid: false },
      { attemptId: 'att-wrong', rev: 'rev-1', valid: false },
      { attemptId: 'att-1', rev: 'rev-stale', valid: false },
      { attemptId: 'att-1', rev: 'rev-1', valid: true },
    ]
    let allowedCount = 0
    let terminalBlocked = 0
    let quarantinedBlocked = 0

    for (const status of statuses) {
      const existing = makeClearTestRecord(status)
      const isSettleable = settleable.has(status)
      for (const targetStatus of targets) {
        if (status !== 'none') {
          expect(canSettleTransition(status, targetStatus)).toBe(isSettleable)
        }
        for (const tok of tokenPairs) {
          const run = () =>
            computeSettledRecord(existing, {
              scopeKey: 'scope:clear',
              attemptId: tok.attemptId,
              expectedRevision: tok.rev,
              nextRevision: 'rev-2',
              status: targetStatus,
              nowMs: 2000,
            })
          if (isSettleable && tok.valid) {
            expect(run).not.toThrow()
            const settled = run()
            expect(settled.status).toBe(targetStatus)
            expect(settled.revision).toBe('rev-2')
            allowedCount += 1
          } else {
            expect(run).toThrow(AttemptConflictError)
            if (tok.valid && status === 'quarantined') {
              quarantinedBlocked += 1
            }
            if (tok.valid && terminal.has(status)) {
              terminalBlocked += 1
            }
          }
        }
      }
    }
    expect(allowedCount).toBe(6)
    expect(terminalBlocked).toBe(6)
    expect(quarantinedBlocked).toBe(3)
  })

  it('exhaustive decision tables: verdict/outcome mappings, release policy, and token record guards', () => {
    const verdicts: readonly {
      readonly verdict: ReconcileVerdict
      readonly outcome: EffectOutcome
      readonly released: boolean
      readonly fallbackMessage: string | undefined
    }[] = [
      { verdict: 'confirmed', outcome: 'confirmed', released: true, fallbackMessage: undefined },
      {
        verdict: 'absent',
        outcome: 'rejected',
        released: true,
        fallbackMessage: 'Reconciled as absent remotely; ready for a new explicit attempt.',
      },
      {
        verdict: 'unknown',
        outcome: 'uncertain',
        released: false,
        fallbackMessage: 'Reconciliation inconclusive; attempt remains locked.',
      },
    ]
    for (const row of verdicts) {
      expect(verdictToStepStatus(row.verdict)).toBe(row.outcome)
      expect(isReconcileVerdictReleased(row.verdict)).toBe(row.released)
      expect(reconcileFallbackMessage(row.verdict)).toBe(row.fallbackMessage)
    }

    const policies: readonly (TerminalRecordPolicy | undefined)[] = [undefined, 'retain', 'release']
    const outcomes: readonly EffectOutcome[] = ['confirmed', 'rejected', 'uncertain']
    for (const policy of policies) {
      for (const outcome of outcomes) {
        expect(shouldReleaseTerminalRecord(policy, outcome)).toBe(
          policy === 'release' && outcome !== 'uncertain',
        )
      }
    }

    expect(resolveRejectedDispatchMode('not-sent')).toBe('not-sent')
    expect(resolveRejectedDispatchMode('sent')).toBe('sent')
    expect(resolveRejectedDispatchMode(undefined)).toBe('sent')

    for (const outcome of outcomes) {
      expect(resolveSettlementOutcome(outcome, true)).toBe(outcome)
      expect(resolveSettlementOutcome(outcome, false)).toBe('uncertain')
    }

    expect(decideThrownDispatchOutcome(true)).toEqual({ outcome: 'rejected', dispatch: 'not-sent' })
    expect(decideThrownDispatchOutcome(false)).toEqual({ outcome: 'uncertain' })
  })

  it('exhaustive decision table: isReconcilableRecord, canDiscardQuarantinedRecord, and canReleaseTerminalRecord', () => {
    const statuses: readonly ('none' | JournalRecordStatus)[] = [
      'none',
      'pending',
      'uncertain',
      'quarantined',
      'confirmed',
      'rejected',
    ]
    const tokens = [
      { scopeKey: 'scope:clear', attemptId: 'att-1', revision: 'rev-1', match: true },
      { scopeKey: 'scope:clear', attemptId: 'att-wrong', revision: 'rev-1', match: false },
      { scopeKey: 'scope:clear', attemptId: 'att-1', revision: 'rev-wrong', match: false },
    ]
    for (const status of statuses) {
      const rec = makeClearTestRecord(status)
      for (const tok of tokens) {
        expect(isReconcilableRecord(rec, tok.attemptId, tok.revision)).toBe(
          (status === 'pending' || status === 'uncertain') && tok.match,
        )
        expect(canDiscardQuarantinedRecord(rec, tok)).toBe(status === 'quarantined' && tok.match)
        expect(canReleaseTerminalRecord(rec, tok)).toBe(
          (status === 'confirmed' || status === 'rejected') && tok.match,
        )
      }
    }
  })

  it('buildReconciledStepPatch updates active step, merges plain outputs, and preserves prior outputs on non-confirm', () => {
    const noStepsRecord: JournalRecord<unknown, unknown> = {
      schemaVersion: 1,
      scopeKey: 'scope:single',
      attemptId: 'att-1',
      revision: 'rev-1',
      status: 'uncertain',
      stepIndex: 0,
      steps: [],
      payload: {},
      output: { existing: true },
      createdAtMs: 1,
      updatedAtMs: 1,
    }

    const multiStepRecord: JournalRecord<unknown, unknown> = {
      ...noStepsRecord,
      stepIndex: 1,
      output: { s0: 'prev' },
      steps: [
        { stepId: 's0', status: 'confirmed', attempts: 1, output: 'prev', updatedAtMs: 10 },
        { stepId: 's1', status: 'uncertain', attempts: 1, output: 'old-s1', updatedAtMs: 20 },
      ],
    }

    const confirmed = buildReconciledStepPatch(multiStepRecord, 'confirmed', 'new-s1', 'done', 99)
    expect(confirmed.stepIndex).toBe(2)
    expect(confirmed.output).toEqual({ s0: 'prev', s1: 'new-s1' })
    expect(confirmed.steps[0]).toEqual(multiStepRecord.steps[0])
    expect(confirmed.steps[1]).toEqual({
      stepId: 's1',
      status: 'confirmed',
      attempts: 1,
      output: 'new-s1',
      message: 'done',
      updatedAtMs: 99,
    })

    const absent = buildReconciledStepPatch(multiStepRecord, 'absent', 'ignored', 'absent', 100)
    expect(absent.stepIndex).toBe(1)
    expect(absent.output).toEqual({ s0: 'prev' })
    expect(absent.steps[1]?.status).toBe('rejected')
    expect(absent.steps[1]?.output).toBe('old-s1')

    // Non-object / array / null prior outputs reset to `{}` rather than spreading array indices or primitives
    for (const badPrior of [null, 'str', ['arr-item']] as const) {
      const patch = buildReconciledStepPatch(
        { ...multiStepRecord, output: badPrior },
        'confirmed',
        'val',
        undefined,
        101,
      )
      expect(patch.output).toEqual({ s1: 'val' })
    }

    expect(buildReconciledStepPatch(noStepsRecord, 'confirmed', { id: 9 }, 'ok', 50)).toEqual({
      stepIndex: 0,
      steps: [],
      output: { id: 9 },
    })
    expect(buildReconciledStepPatch(noStepsRecord, 'absent', { id: 9 }, 'no', 50)).toEqual({
      stepIndex: 0,
      steps: [],
      output: { existing: true },
    })
  })

  it('property: assertValidScopeKey accepts exact length bounds and rejects over-length or unpaired surrogates', async () => {
    expect(() => assertValidScopeKey('')).toThrow(CheckpointWriteError)
    expect(() => assertValidScopeKey('   \t\n ')).toThrow(CheckpointWriteError)
    await fc.assert(
      fc.property(fc.integer({ min: 16_380, max: 16_384 }), (len) => {
        expect(() => assertValidScopeKey('a'.repeat(len))).not.toThrow()
      }),
      { numRuns: 10, seed: 2026 },
    )
    await fc.assert(
      fc.property(fc.integer({ min: 16_385, max: 16_420 }), (len) => {
        expect(() => assertValidScopeKey('a'.repeat(len))).toThrow(CheckpointWriteError)
      }),
      { numRuns: 20, seed: 2026 },
    )
    await fc.assert(
      fc.property(
        fc.string({ maxLength: 16 }),
        fc.string({ maxLength: 16 }),
        fc.constantFrom('\uD800', '\uDBFF', '\uDC00', '\uDFFF'),
        (prefix, suffix, loneSurrogate) => {
          const candidate = `${prefix}${loneSurrogate}${suffix}`
          if (!candidate.isWellFormed()) {
            expect(() => assertValidScopeKey(candidate)).toThrow(CheckpointWriteError)
          }
        },
      ),
      { numRuns: 60, seed: 2026 },
    )
  })

  it('computeSettledRecord applies explicit stepIndex/steps overrides and assertCanClearRecord populates AttemptConflictError metadata', () => {
    const existing: JournalRecord = {
      schemaVersion: 1,
      scopeKey: 'scope-step-test',
      attemptId: 'att-1',
      revision: 'rev-1',
      status: 'pending',
      stepIndex: 0,
      steps: [{ stepId: 's1', status: 'pending', attempts: 1, updatedAtMs: 10 }],
      payload: { ok: true },
      createdAtMs: 10,
      updatedAtMs: 10,
    }
    const updatedSteps = [
      { stepId: 's1', status: 'confirmed' as const, attempts: 1, updatedAtMs: 25 },
      { stepId: 's2', status: 'pending' as const, attempts: 1, updatedAtMs: 25 },
    ]
    const settled = computeSettledRecord(existing, {
      scopeKey: 'scope-step-test',
      attemptId: 'att-1',
      expectedRevision: 'rev-1',
      nextRevision: 'rev-2',
      status: 'confirmed',
      stepIndex: 2,
      steps: updatedSteps,
      nowMs: 25,
    })
    expect(settled.stepIndex).toBe(2)
    expect(settled.steps).toEqual(updatedSteps)

    let caught: unknown
    try {
      assertCanClearRecord('scope-step-test', existing, 'stale-rev')
    } catch (err: unknown) {
      caught = err
    }
    expect(caught).toBeInstanceOf(AttemptConflictError)
    const conflict = caught as AttemptConflictError
    expect(conflict.existingAttemptId).toBe('att-1')
    expect(conflict.existingStatus).toBe('pending')
    expect(conflict.actualRevision).toBe('rev-1')
  })
})
