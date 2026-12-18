import { describe, expect, it } from 'vite-plus/test'

import {
  createFaultyJournalStore,
  createMemoryJournalStore,
  runJournalStoreConformance,
} from './testing.ts'

runJournalStoreConformance(
  'memory',
  () => {
    const store = createMemoryJournalStore()
    return {
      store,
      seedCorruptRaw: (scopeKey, rawJson) => {
        store.seedRawRecord(scopeKey, rawJson)
      },
    }
  },
  { describe, it },
)

describe('runJournalStoreConformance standalone execution', () => {
  it('runs all conformance cases directly and returns a summary', async () => {
    const summary = await runJournalStoreConformance('memory-direct', () =>
      createMemoryJournalStore(),
    )
    expect(summary.suiteName).toBe('memory-direct')
    expect(summary.passed).toBeGreaterThanOrEqual(8)
    expect(summary.caseNames.length).toBe(summary.passed)
  })
})

it('refuses a claim against an injected terminal receipt on empty storage', async () => {
  const inner = createMemoryJournalStore()
  const request = {
    scopeKey: 's',
    attemptId: 'new',
    nextRevision: 'next',
    expectedRevision: 'receipt',
    payload: {},
    steps: [],
    stepIndex: 0,
    nowMs: 1,
  }
  const receipt = {
    schemaVersion: 1,
    scopeKey: 's',
    attemptId: 'old',
    revision: 'receipt',
    status: 'confirmed',
    payload: {},
    steps: [],
    stepIndex: 0,
    createdAtMs: 0,
    updatedAtMs: 0,
  }
  const faulty = createFaultyJournalStore(inner, { corruptRecord: () => JSON.stringify(receipt) })
  expect((await faulty.read('s'))?.status).toBe('confirmed')
  await expect(faulty.claim(request)).rejects.toThrow()
  expect(await inner.read('s')).toBeNull()
})
