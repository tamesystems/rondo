import { describe, expect, it } from 'vite-plus/test'

import type { CanvasDataScenario, StackEffectMode } from '@tamesystems/rondo-stacks'

import { resolveStudioScenarioEffectMode } from './studio-helpers.ts'

const EXPECTED_MODES: Readonly<Record<CanvasDataScenario, StackEffectMode>> = {
  sample: 'design',
  sandbox: 'simulation',
  empty: 'design',
  dense: 'design',
  error: 'design',
  unknown: 'design',
}

describe('Studio canvas effect modes', () => {
  it('maps every preview scenario to an explicit non-live mode', () => {
    const scenarios = Object.keys(EXPECTED_MODES) as CanvasDataScenario[]
    for (const scenario of scenarios) {
      const mode = resolveStudioScenarioEffectMode(scenario)
      expect(mode, `scenario ${scenario}`).toBe(EXPECTED_MODES[scenario])
      expect(mode, `scenario ${scenario} must be non-live`).not.toBe('live')
    }
    expect(resolveStudioScenarioEffectMode('sandbox')).toBe('simulation')
    for (const nonSandbox of ['sample', 'empty', 'dense', 'error', 'unknown'] as const) {
      expect(resolveStudioScenarioEffectMode(nonSandbox)).toBe('design')
    }
  })
})
