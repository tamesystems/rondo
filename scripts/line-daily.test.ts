import { describe, expect, it } from 'vite-plus/test'

import type { DailySnapshot } from './line-daily.ts'
import { dailyAlerts, formatDaily } from './line-daily.ts'

const healthy: DailySnapshot = {
  at: '2026-12-16T08:00:00.000Z',
  head: 'abcdef1234',
  gate: 'passed',
  andon: false,
  escapes: 5,
  escapeRate: 40,
  firstPassShare: 0.5,
  gateCatchShare: 0.1,
  recall: 0.9,
  userShare: 0.3,
  flakes24h: 0,
}

describe('dailyAlerts', () => {
  it('is quiet when nothing moved the wrong way', () => {
    expect(dailyAlerts(healthy, { ...healthy, firstPassShare: 0.49 })).toEqual([])
    expect(formatDaily(healthy, [])).toContain('No alerts.')
  })

  it('alerts on a red, ungated or stopped line and on flakes, even on the first day', () => {
    expect(dailyAlerts(undefined, { ...healthy, gate: 'failed' })).toHaveLength(1)
    expect(dailyAlerts(undefined, { ...healthy, gate: 'missing' })[0]).toContain('gate:main')
    expect(dailyAlerts(undefined, { ...healthy, andon: true })[0]).toContain('stopped')
    expect(dailyAlerts(undefined, { ...healthy, flakes24h: 2 })[0]).toContain('flaky')
  })

  it('alerts on new escapes, falling shares and a jump in user approvals', () => {
    const alerts = dailyAlerts(healthy, {
      ...healthy,
      escapes: 6,
      escapeRate: 45,
      firstPassShare: 0.4,
      gateCatchShare: 0.05,
      recall: 0.8,
      userShare: 0.45,
    })
    expect(alerts).toHaveLength(5)
    expect(alerts[0]).toContain('1 new defect')
  })
})
