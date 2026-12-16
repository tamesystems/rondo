import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vite-plus/test'

import { escapeRate, parseLedger, summarize } from './defect-ledger.ts'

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
    expect(summary).toMatchObject({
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

describe('escapes', () => {
  it('counts defects that reached main per 1,000 merged commits', () => {
    const summary = summarize(
      parseLedger(
        [
          line({
            result: 'found-on-main',
            causes: ['not-in-gate'],
            caughtBy: 'gate',
            date: '2026-12-14',
          }),
          line({ result: 'reverted', causes: ['merge-order'], caughtBy: 'post-merge' }),
          line({ result: 'sent-back', rounds: 1, causes: ['lint'], caughtBy: 'gate' }),
        ].join('\n'),
      ),
    )
    expect(summary.escapes).toBe(2)
    expect(summary.since).toBe('2026-12-14')
    expect(escapeRate(summary, 400)).toBe(5)
    expect(escapeRate(summary, 0)).toBe(0)
  })
})
