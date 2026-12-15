import {
  analyzeOrchestrationGraph,
  type AnalyzeOrchestrationGraphOptions,
  type OrchestrationDocument,
  type OrchestrationGraphAnalysis,
} from './stately-graph.ts'

export const DIAGRAM_ONLY_ANALYSIS_OPTIONS: AnalyzeOrchestrationGraphOptions = {
  maxExecutionScenarios: 0,
}

export const TEST_TAB_SCENARIO_OPTIONS: AnalyzeOrchestrationGraphOptions = {
  maxExecutionScenarios: 50,
  maxScenarioExpansions: 4096,
}

export interface OrchestrationAnalysisRevision {
  readonly sessionId: number
  readonly docLoadId: number
  readonly family: string
  readonly omwObjectName: string
  readonly baseFingerprint: string
  readonly revision: number
}

export interface OrchestrationAnalysisCache {
  readonly size: number
  getOrAnalyze(
    key: string,
    draft: OrchestrationDocument,
    options?: AnalyzeOrchestrationGraphOptions,
  ): OrchestrationGraphAnalysis
  clear(): void
}

export function orchestrationAnalysisCacheKey(
  revision: OrchestrationAnalysisRevision,
  options?: AnalyzeOrchestrationGraphOptions,
): string {
  return JSON.stringify([
    revision.sessionId,
    revision.docLoadId,
    revision.family,
    revision.omwObjectName,
    revision.baseFingerprint,
    revision.revision,
    options?.maxExecutionScenarios ?? null,
    options?.maxScenarioExpansions ?? null,
  ])
}

export function createOrchestrationAnalysisCache(
  analyze: (
    doc: OrchestrationDocument,
    options?: AnalyzeOrchestrationGraphOptions,
  ) => OrchestrationGraphAnalysis = analyzeOrchestrationGraph,
): OrchestrationAnalysisCache {
  const entries = new Map<string, OrchestrationGraphAnalysis>()
  return {
    get size() {
      return entries.size
    },
    getOrAnalyze(key, draft, options) {
      const cached = entries.get(key)
      if (cached !== undefined) {
        return cached
      }
      const analysis = analyze(draft, options)
      entries.set(key, analysis)
      return analysis
    },
    clear() {
      entries.clear()
    },
  }
}
