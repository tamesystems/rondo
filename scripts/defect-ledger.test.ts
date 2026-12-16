import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vite-plus/test'

import { parseLedger, summarize } from './defect-ledger.ts'

const ROOT = resolve(import.meta.dirname, '..')

const line = (overrides: Record<string, unknown>): string =>
  JSON.stringify({
    date: '2026-12-15',
    task: 't',
    result: 'accepted',
    rounds: 0,
    causes: [],
    caughtBy: null,
    note: '',
    ...overrides,
  })

describe('defect ledger', () => {
  it('the committed ledger is valid', () => {
    const text = readFileSync(join(ROOT, 'docs', 'verifiability', 'defect-ledger.jsonl'), 'utf8')
    expect(parseLedger(text).length).toBeGreaterThan(0)
  })

  it('rejects unknown causes and causes without caughtBy', () => {
    expect(() => parseLedger(line({ causes: ['typo'] }))).toThrow('line 1: causes must be a list')
    expect(() => parseLedger(line({ causes: ['lint'] }))).toThrow(
      'an entry with causes needs caughtBy',
    )
  })

  it('computes the first-pass rate, send-back rounds and who caught each defect', () => {
    const summary = summarize(
      parseLedger(
        [
          line({}),
          line({ result: 'sent-back', rounds: 2, causes: ['silent-fallback'], caughtBy: 'review' }),
          line({
            result: 'sent-back',
            rounds: 1,
            causes: ['lint', 'silent-fallback'],
            caughtBy: 'gate',
          }),
          line({ result: 'defect', causes: ['brief-error'], caughtBy: 'user' }),
        ].join('\n'),
      ),
    )
    expect(summary).toEqual({
      delegated: 3,
      firstPass: 1,
      sendBackRounds: 3,
      caughtBy: { review: 1, gate: 1, user: 1 },
      causes: [
        ['silent-fallback', 2],
        ['lint', 1],
        ['brief-error', 1],
      ],
    })
  })
})
