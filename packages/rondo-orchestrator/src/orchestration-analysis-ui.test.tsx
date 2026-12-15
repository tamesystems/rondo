// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import type { AnalyzeOrchestrationGraphOptions } from './stately-graph.ts'
import {
  DIAGRAM_ONLY_ANALYSIS_OPTIONS,
  TEST_TAB_SCENARIO_OPTIONS,
} from './orchestration-analysis.ts'
import { buildOrchestratorGitBundle } from './draft-workspace.ts'
import { createOfflineStudioClient, OrchestratorStudio } from './index.ts'

const analysisSpy = vi.hoisted(() => ({
  calls: [] as Array<{ readonly options: AnalyzeOrchestrationGraphOptions | undefined }>,
}))

vi.mock('./stately-graph.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./stately-graph.ts')>()
  return {
    ...actual,
    analyzeOrchestrationGraph: (
      doc: Parameters<typeof actual.analyzeOrchestrationGraph>[0],
      options?: AnalyzeOrchestrationGraphOptions,
    ) => {
      analysisSpy.calls.push({ options })
      return actual.analyzeOrchestrationGraph(doc, options)
    },
  }
})

// happy-dom can't parse `@layer` rules Remix inserts for `css()`; styles aren't under test here.
// oxlint-disable-next-line typescript/unbound-method -- re-bound below with .call(this)
const insertRule = CSSStyleSheet.prototype.insertRule
CSSStyleSheet.prototype.insertRule = function (this: CSSStyleSheet, rule: string, index?: number) {
  try {
    return insertRule.call(this, rule, index)
  } catch {
    return 0
  }
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 25))
}

function clickButton(container: HTMLElement, text: string, role?: 'tab'): void {
  const selector = role ? `button[role="${role}"]` : 'button'
  const btn = Array.from(container.querySelectorAll<HTMLButtonElement>(selector)).find((b) =>
    b.textContent?.includes(text),
  )
  expect(btn, `Expected button "${text}"`).toBeDefined()
  btn?.click()
}

function manyRulesClient(ruleCount: number) {
  const base = createOfflineStudioClient()
  const rawSteps = Array.from({ length: ruleCount }, (_, index) => ({
    id: `rule_${index + 1}`,
    name: `Rule ${index + 1}`,
    type: 'Rule',
    trueActions: [],
    falseActions: [],
  }))
  return {
    ...base,
    async getSingleUdo(udoType: Parameters<typeof base.getSingleUdo>[0], id: string) {
      const original = await base.getSingleUdo(udoType, id)
      if (udoType !== 'ORCH') {
        return original
      }
      return {
        ...original,
        omwObjectName: id,
        name: 'ORCH_Bounded',
        description: 'Bounded scenario examples fixture',
        metaData: {
          name: 'ORCH_Bounded',
          description: 'Bounded scenario examples fixture',
          productCode: '41',
          orchestrationSteps: rawSteps,
        },
      }
    },
  }
}

describe('Orchestrator Studio analysis cache and bounded Test tab', () => {
  const roots: { dispose(): void }[] = []

  afterEach(() => {
    for (const root of roots.splice(0)) {
      root.dispose()
    }
    vi.clearAllMocks()
    document.body.innerHTML = ''
    analysisSpy.calls.length = 0
    globalThis.localStorage?.clear()
  })

  it('runs zero analyses on selection changes and caches per document revision', async () => {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(<OrchestratorStudio studioClient={createOfflineStudioClient()} />)
    root.flush()
    await flushMicrotasks()
    root.flush()

    expect(analysisSpy.calls.length).toBe(1)
    expect(analysisSpy.calls[0]?.options).toEqual(DIAGRAM_ONLY_ANALYSIS_OPTIONS)
    const afterMount = analysisSpy.calls.length

    const cards = Array.from(container.querySelectorAll<HTMLElement>('[data-step-id]'))
    expect(cards.length).toBeGreaterThanOrEqual(2)
    cards[1]?.click()
    await flushMicrotasks()
    root.flush()
    expect(analysisSpy.calls.length).toBe(afterMount)

    cards[0]?.click()
    await flushMicrotasks()
    root.flush()
    expect(analysisSpy.calls.length).toBe(afterMount)

    clickButton(container, 'Diff & Source', 'tab')
    await flushMicrotasks()
    root.flush()
    expect(analysisSpy.calls.length).toBe(afterMount)
    expect(analysisSpy.calls[0]?.options).toEqual(DIAGRAM_ONLY_ANALYSIS_OPTIONS)

    clickButton(container, 'Flow', 'tab')
    await flushMicrotasks()
    root.flush()
    clickButton(container, 'Add Step')
    await flushMicrotasks()
    clickButton(container, '+ Rule')
    await flushMicrotasks()
    root.flush()
    expect(analysisSpy.calls.length).toBeGreaterThan(afterMount)
  })

  it('Git export uses counts and diagrams only without exhaustive scenario scenarios', () => {
    const rawSteps = Array.from({ length: 8 }, (_, index) => ({
      id: `rule_${index + 1}`,
      name: `Rule ${index + 1}`,
      type: 'Rule' as const,
      transformations: [],
      trueActions: [],
      falseActions: [],
      extra: {},
    }))
    const doc = {
      omwObjectName: 'ORCH_GitRules',
      name: 'ORCH_GitRules',
      description: 'Git export bounded fixture',
      productCode: '41',
      lifecycle: 'personal' as const,
      inputs: [],
      outputs: [],
      steps: rawSteps,
      sourceFingerprint: 'fp_git_rules',
      rawSnapshot: {},
    }
    analysisSpy.calls.length = 0
    const bundle = buildOrchestratorGitBundle(doc, doc)
    expect(analysisSpy.calls).toHaveLength(1)
    expect(analysisSpy.calls[0]?.options).toEqual(DIAGRAM_ONLY_ANALYSIS_OPTIONS)
    const manifestKey = Object.keys(bundle.files).find((key) => key.endsWith('/manifest.json'))
    expect(manifestKey).toBeDefined()
    const manifestText = manifestKey === undefined ? undefined : bundle.files[manifestKey]
    expect(manifestText).toBeDefined()
    const manifest = JSON.parse(manifestText ?? '{}') as { executionPathCount: number }
    expect(manifest.executionPathCount).toBe(256)
  })

  it('requests at most 50 examples with an expansion cap in the Test tab and labels partial results', async () => {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(<OrchestratorStudio studioClient={manyRulesClient(8)} />)
    root.flush()
    await flushMicrotasks()
    root.flush()

    clickButton(container, 'Test', 'tab')
    await flushMicrotasks()
    root.flush()

    const testCall = analysisSpy.calls.find(
      (call) =>
        call.options?.maxExecutionScenarios === TEST_TAB_SCENARIO_OPTIONS.maxExecutionScenarios,
    )
    expect(testCall).toBeDefined()
    expect(testCall?.options).toEqual(TEST_TAB_SCENARIO_OPTIONS)
    expect(testCall?.options?.maxExecutionScenarios).toBe(50)
    expect(testCall?.options?.maxScenarioExpansions).toBeGreaterThan(0)
    expect(testCall?.options?.maxScenarioExpansions).toBeLessThan(10_000)
    expect(container.textContent).toContain('Possible paths (Showing 50 of 256)')

    const callsBeforeDiff = analysisSpy.calls.length
    clickButton(container, 'Diff & Source', 'tab')
    await flushMicrotasks()
    root.flush()
    expect(analysisSpy.calls.length).toBe(callsBeforeDiff)
    expect(
      analysisSpy.calls.every(
        (call) =>
          JSON.stringify(call.options) === JSON.stringify(DIAGRAM_ONLY_ANALYSIS_OPTIONS) ||
          JSON.stringify(call.options) === JSON.stringify(TEST_TAB_SCENARIO_OPTIONS),
      ),
    ).toBe(true)
    expect(container.textContent).toContain('Lossless Export & Graph Source')
    clickButton(container, 'Mermaid Flowchart')
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('flowchart')
  })
})
