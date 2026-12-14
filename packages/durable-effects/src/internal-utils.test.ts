import fc from 'fast-check'
import { describe, expect, it } from 'vite-plus/test'

import { AttemptConflictError, CheckpointWriteError } from './errors.ts'
import {
  assertCanClearRecord,
  assertValidScopeKey,
  canSettleTransition,
  computeClaimRecord,
  computeSettledRecord,
  KeyedMutex,
  serializeCheckedRecord,
  utf8ByteLength,
} from './internal-utils.ts'
import type { EffectOutcome, JournalRecord, JournalRecordStatus } from './types.ts'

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
      'none',
      'pending',
      'uncertain',
      'quarantined',
      'confirmed',
      'rejected',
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

  it('property: assertValidScopeKey accepts exact length bounds and rejects over-length or unpaired surrogates', () => {
    fc.assert(
      fc.property(fc.integer({ min: 16_380, max: 16_384 }), (len) => {
        expect(() => assertValidScopeKey('a'.repeat(len))).not.toThrow()
      }),
      { numRuns: 10, seed: 2026 },
    )
    fc.assert(
      fc.property(fc.integer({ min: 16_385, max: 16_420 }), (len) => {
        expect(() => assertValidScopeKey('a'.repeat(len))).toThrow(CheckpointWriteError)
      }),
      { numRuns: 20, seed: 2026 },
    )
    fc.assert(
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
})
