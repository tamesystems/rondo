import { describe, expect, it } from 'vite-plus/test'

import { createMemoryJournalStore, runJournalStoreConformance } from './testing.ts'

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
