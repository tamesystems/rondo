import { describe, expect, it } from 'vite-plus/test'

import { analyzeOrchestrationGraph, type OrchestrationGraphAnalysis } from './stately-graph.ts'
import {
  createOrchestrationAnalysisCache,
  DIAGRAM_ONLY_ANALYSIS_OPTIONS,
  orchestrationAnalysisCacheKey,
  TEST_TAB_SCENARIO_OPTIONS,
  type OrchestrationAnalysisRevision,
} from './orchestration-analysis.ts'
import type { OrchestrationDocument } from './graph-ir.ts'

function doc(): OrchestrationDocument {
  return {
    omwObjectName: 'ORCH_Cache',
    name: 'Cache Test',
    description: 'Cache test fixture',
    productCode: '41',
    lifecycle: 'personal',
    inputs: [],
    outputs: [],
    sourceFingerprint: 'fp_cache',
    rawSnapshot: {},
    steps: [
      {
        id: 's1',
        name: 'Step 1',
        type: 'Notification',
        transformations: [],
        trueActions: [],
        falseActions: [],
        extra: {},
      },
    ],
  }
}

function revision(
  overrides: Partial<OrchestrationAnalysisRevision> = {},
): OrchestrationAnalysisRevision {
  return {
    sessionId: 1,
    docLoadId: 2,
    family: 'orchestration',
    omwObjectName: 'ORCH_Cache',
    baseFingerprint: 'fp_cache',
    revision: 0,
    ...overrides,
  }
}

describe('orchestration analysis projection cache', () => {
  it('caches one analysis per document revision and mode, and re-runs only when revision changes', () => {
    const calls: Array<{ readonly options: unknown }> = []
    const cache = createOrchestrationAnalysisCache((document, options) => {
      calls.push({ options })
      return analyzeOrchestrationGraph(document, options)
    })
    const draft = doc()
    const flowKey = orchestrationAnalysisCacheKey(revision(), DIAGRAM_ONLY_ANALYSIS_OPTIONS)
    const first = cache.getOrAnalyze(flowKey, draft, DIAGRAM_ONLY_ANALYSIS_OPTIONS)
    const second = cache.getOrAnalyze(flowKey, draft, DIAGRAM_ONLY_ANALYSIS_OPTIONS)
    expect(second).toBe(first)
    expect(calls).toHaveLength(1)
    expect(calls[0]?.options).toEqual(DIAGRAM_ONLY_ANALYSIS_OPTIONS)
    expect(first.executionScenarios).toEqual([])
    expect(first.executionScenarioCount).toMatchObject({ kind: 'exact', total: 1n })

    const testKey = orchestrationAnalysisCacheKey(revision(), TEST_TAB_SCENARIO_OPTIONS)
    const third = cache.getOrAnalyze(testKey, draft, TEST_TAB_SCENARIO_OPTIONS)
    expect(third).not.toBe(first)
    expect(calls).toHaveLength(2)
    expect(calls[1]?.options).toEqual(TEST_TAB_SCENARIO_OPTIONS)
    expect(cache.size).toBe(2)

    const nextRevisionKey = orchestrationAnalysisCacheKey(
      revision({ revision: 1 }),
      DIAGRAM_ONLY_ANALYSIS_OPTIONS,
    )
    const fourth = cache.getOrAnalyze(nextRevisionKey, draft, DIAGRAM_ONLY_ANALYSIS_OPTIONS)
    expect(fourth).not.toBe(first)
    expect(calls).toHaveLength(3)
    expect(cache.size).toBe(3)

    cache.clear()
    expect(cache.size).toBe(0)
  })

  it('keys by session, document load, identity, base fingerprint, revision and options', () => {
    const base = orchestrationAnalysisCacheKey(revision())
    expect(orchestrationAnalysisCacheKey(revision())).toBe(base)
    expect(orchestrationAnalysisCacheKey(revision({ revision: 1 }))).not.toBe(base)
    expect(orchestrationAnalysisCacheKey(revision({ sessionId: 9 }))).not.toBe(base)
    expect(orchestrationAnalysisCacheKey(revision({ docLoadId: 9 }))).not.toBe(base)
    expect(orchestrationAnalysisCacheKey(revision({ omwObjectName: 'ORCH_Other' }))).not.toBe(base)
    expect(orchestrationAnalysisCacheKey(revision({ baseFingerprint: 'fp_other' }))).not.toBe(base)
    expect(orchestrationAnalysisCacheKey(revision(), DIAGRAM_ONLY_ANALYSIS_OPTIONS)).not.toBe(base)
    expect(orchestrationAnalysisCacheKey(revision(), TEST_TAB_SCENARIO_OPTIONS)).not.toBe(
      orchestrationAnalysisCacheKey(revision(), DIAGRAM_ONLY_ANALYSIS_OPTIONS),
    )
  })

  it('keeps the Test tab example request bounded at 50 with an expansion cap', () => {
    expect(TEST_TAB_SCENARIO_OPTIONS.maxExecutionScenarios).toBe(50)
    expect(TEST_TAB_SCENARIO_OPTIONS.maxScenarioExpansions).toBeGreaterThan(0)
    expect(TEST_TAB_SCENARIO_OPTIONS.maxScenarioExpansions).toBeLessThan(10_000)
    expect(DIAGRAM_ONLY_ANALYSIS_OPTIONS.maxExecutionScenarios).toBe(0)
  })

  it('returns the cached analysis reference for repeated keys without invoking the analyzer', () => {
    const calls: string[] = []
    const fake = (): OrchestrationGraphAnalysis =>
      analyzeOrchestrationGraph(doc(), DIAGRAM_ONLY_ANALYSIS_OPTIONS)
    const cache = createOrchestrationAnalysisCache(() => {
      calls.push('analyze')
      return fake()
    })
    const a = cache.getOrAnalyze('k', doc())
    const b = cache.getOrAnalyze('k', doc())
    expect(a).toBe(b)
    expect(calls).toEqual(['analyze'])
  })
})
