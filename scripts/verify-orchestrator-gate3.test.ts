import { describe, expect, it } from 'vite-plus/test'

import { runOfflineGate3Verification } from './verify-orchestrator-gate3.ts'

describe('Orchestrator Gate 3 write-graduation harness', () => {
  it('passes all 4 offline Gate 3 contract invariants', async () => {
    const report = await runOfflineGate3Verification()
    expect(report.mode).toBe('offline-contract')
    expect(report.checks).toHaveLength(4)
    for (const check of report.checks) {
      expect(check.status, `${check.id}: ${check.detail}`).toBe('pass')
    }
    expect(report.passed).toBe(true)
  })
})
