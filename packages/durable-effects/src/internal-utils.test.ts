import { describe, expect, it } from 'vite-plus/test'

import { AttemptConflictError, CheckpointWriteError } from './errors.ts'
import {
  assertCanClearRecord,
  assertValidScopeKey,
  KeyedMutex,
  serializeCheckedRecord,
  utf8ByteLength,
} from './internal-utils.ts'
import type { JournalRecord, JournalRecordStatus } from './types.ts'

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
    for (const status of statuses) {
      const existing = makeClearTestRecord(status)
      for (const revMatch of [false, true]) {
        const expectedRevision = revMatch ? 'rev-1' : 'rev-wrong'
        for (const allowQuarantined of [false, true]) {
          const run = () =>
            assertCanClearRecord('scope:clear', existing, expectedRevision, allowQuarantined)
          if (shouldAllowClear(status, revMatch, allowQuarantined)) {
            expect(run).not.toThrow()
          } else {
            expect(run).toThrow(AttemptConflictError)
          }
        }
      }
    }
  })
})
