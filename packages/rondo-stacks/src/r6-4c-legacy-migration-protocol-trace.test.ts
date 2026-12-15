import { describe, expect, it } from 'vite-plus/test'

import { runDurableEffect } from '@tamesystems/durable-effects'
import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'

import {
  DurableProtocolTraceRecorder,
  parseProtocolTraceJsonl,
  verifyProtocolTraces,
  type RecordedProtocolTrace,
} from '../../../scripts/protocol-conform.ts'

describe('R6.4c — Single observed protocol trace stream', () => {
  it('rejects malformed/non-monotonic JSONL and crash-without-ownership-release from the single parsed trace stream', async () => {
    const badSeqTrace: RecordedProtocolTrace = {
      name: 'bad-seq',
      source: 'test',
      jsonl: [
        JSON.stringify({ format: 'stately.trace.v1', name: 'bad-seq', source: 'test' }),
        JSON.stringify({
          seq: 2,
          event: { type: 'OWNERSHIP_ACQUIRED_A' },
          expect: { ignored: false, context: { holdsA: 'no', holdsB: 'no' } },
        }),
      ].join('\n'),
    }
    const parsedBad = parseProtocolTraceJsonl(badSeqTrace)
    expect(parsedBad.ok).toBe(false)
    if (!parsedBad.ok) {
      expect(parsedBad.failures.some((msg) => msg.includes('non-monotonic seq=2'))).toBe(true)
    }

    // Negative control: crash without releasing backend ownership MUST fail conformance because
    // `recordCrash` probes the real ownership port instead of faking `holdsA = no`.
    const scopeKey = 'neg:crash-still-held'
    const base = createMemoryJournalStore()
    const committed = new Set<string>()
    const recorder = new DurableProtocolTraceRecorder({
      name: 'neg-crash-still-held',
      source: 'test',
      scopeKey,
      observePersistedRecord: () => base.read(scopeKey),
      isRemoteCommitted: (id) => committed.has(id),
    })
    const storeA = recorder.wrapStore('A', base)
    let entered = false
    void runDurableEffect({
      store: storeA,
      scopeKey,
      payload: { id: 1 },
      dispatch: async (attempt) => {
        await recorder.recordDispatch('A')
        committed.add(attempt.attemptId)
        entered = true
        return new Promise(() => undefined)
      },
    })
    for (let i = 0; i < 100 && !entered; i += 1) {
      await Promise.resolve()
    }
    expect(entered).toBe(true)

    // Probe `base` directly (where worker A's ownership lock is STILL held!) instead of a released realm.
    await recorder.recordCrash('A', { observeOwnershipStore: base })
    const res = await verifyProtocolTraces({ traces: [recorder.finalize()] })
    expect(res.ok).toBe(false)
    expect(res.failures.some((msg) => msg.includes('diverges'))).toBe(true)
    expect(res.failures.some((msg) => msg.includes('open activeHolder="A"'))).toBe(true)
  })
})
