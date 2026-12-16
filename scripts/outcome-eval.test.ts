import { describe, expect, it } from 'vite-plus/test'

import type { CommitReplay, OutcomeCase } from './outcome-eval.ts'
import { formatOutcomeReport, removedRanges, scoreOutcomes } from './outcome-eval.ts'

describe('removedRanges', () => {
  it('reads the old-side lines each hunk removes or changes', () => {
    const diff = [
      'diff --git a/x.ts b/x.ts',
      '@@ -3,2 +3,4 @@ fn',
      '@@ -10 +12 @@',
      '@@ -20,0 +23,5 @@',
    ].join('\n')
    expect(removedRanges(diff)).toEqual([
      [3, 4],
      [10, 10],
    ])
  })
})

describe('scoreOutcomes', () => {
  const replays: CommitReplay[] = [
    { commit: 'a', rules: ['swallowed-error'], tier: 'auto' },
    { commit: 'b', rules: [], tier: 'user', groups: ['signing'] },
    { commit: 'c', rules: [], tier: 'auto' },
    { commit: 'd', rules: ['swallowed-error'], tier: 'review', groups: ['writes'] },
  ]
  const cases: OutcomeCase[] = [
    { commit: 'a', defect: 'caught by a rule', source: 'szz' },
    { commit: 'b', defect: 'routed to the user', source: 'curated' },
    { commit: 'c', defect: 'missed', source: 'szz' },
    { commit: 'gone', defect: 'not on main', source: 'szz' },
  ]
  const report = scoreOutcomes(replays, cases)

  it('counts only causing commits that were replayed', () => {
    expect(report.commits).toBe(4)
    expect(report.causing).toBe(3)
  })

  it('scores hygiene, tiers and their union separately', () => {
    expect(report.caughtByHygiene).toBe(1)
    expect(report.routedToUser).toBe(1)
    expect(report.routedToReview).toBe(0)
    expect(report.caughtByEither).toBe(2)
    expect(report.userShare).toBe(0.25)
    expect(report.reviewShare).toBe(0.25)
  })

  it('gives each rule and area its precision against causing commits', () => {
    expect(report.rules).toEqual([{ rule: 'swallowed-error', flagged: 2, onCausing: 1 }])
    expect(report.groups).toContainEqual({ rule: 'signing', flagged: 1, onCausing: 1 })
    expect(report.groups).toContainEqual({ rule: 'writes', flagged: 1, onCausing: 0 })
  })

  it('lists the defects nothing would have stopped', () => {
    expect(report.missed.map((entry) => entry.commit)).toEqual(['c'])
    expect(formatOutcomeReport(report)).toContain('Missed (1)')
  })
})
