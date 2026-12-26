import { getSimplePaths as getGraphSimplePaths } from '@statelyai/graph'
import * as fc from 'fast-check'
import { describe, expect, it, vi } from 'vite-plus/test'
import { createMachine } from 'xstate'
import { getSimplePaths } from 'xstate/graph'

import {
  analyzeOrchestrationGraph,
  compileOrchestrationToXStateConfig,
  countScenarioPairs,
  formatScenarioTotal,
  type OrchestrationDocument,
  type OrchestrationStepNode,
} from './analyze.ts'

// Fail before an accidental enumeration can allocate all 2^N paths.
vi.mock('@statelyai/graph', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@statelyai/graph')>()),
  getSimplePaths: vi.fn(() => {
    throw new Error('Unexpected structural path enumeration')
  }),
}))

function makeStep(
  id: string,
  overrides: Partial<OrchestrationStepNode> = {},
): OrchestrationStepNode {
  return {
    id,
    name: `Step ${id}`,
    type: overrides.type ?? 'Notification',
    transformations: [],
    trueActions: overrides.trueActions ?? [],
    falseActions: overrides.falseActions ?? [],
    extra: overrides.extra ?? {},
    ...(overrides.iterateOver !== undefined ? { iterateOver: overrides.iterateOver } : {}),
    ...(overrides.continueOnError !== undefined
      ? { continueOnError: overrides.continueOnError }
      : {}),
    ...(overrides.errorHandler !== undefined ? { errorHandler: overrides.errorHandler } : {}),
  }
}

function makeRule(
  id: string,
  trueActions: readonly OrchestrationStepNode[] = [],
  falseActions: readonly OrchestrationStepNode[] = [],
): OrchestrationStepNode {
  return makeStep(id, { type: 'Rule', trueActions, falseActions })
}

function makeDoc(steps: readonly OrchestrationStepNode[]): OrchestrationDocument {
  return {
    omwObjectName: 'ORCH_Scenarios',
    name: 'Scenario Analysis Test',
    description: 'Scenario analysis test fixture',
    productCode: '41',
    lifecycle: 'personal',
    inputs: [],
    outputs: [],
    steps,
    sourceFingerprint: 'fp_scenarios',
    rawSnapshot: {},
  }
}

export function rules16Doc(): OrchestrationDocument {
  const steps: OrchestrationStepNode[] = []
  for (let index = 1; index <= 16; index += 1) {
    steps.push(makeRule(`rule_${index}`, [makeStep(`true_${index}`)], [makeStep(`false_${index}`)]))
  }
  const doc = makeDoc(steps)
  return { ...doc, omwObjectName: 'ORCH_rules-16', name: 'rules-16' }
}

function sdkEnumerationCounts(doc: OrchestrationDocument): {
  readonly successful: number
  readonly failed: number
  readonly total: number
} {
  const machine = createMachine(compileOrchestrationToXStateConfig(doc))
  const paths = getSimplePaths(machine)
  let successful = 0
  let failed = 0
  for (const path of paths) {
    const finalState = String(path.state.value)
    if (finalState === 'complete') {
      successful += 1
    } else if (finalState === 'failed') {
      failed += 1
    }
  }
  return { successful, failed, total: successful + failed }
}

// Independent recursive terminal-scenario enumerator (does not use the kernel or XState).
function independentOracle(doc: OrchestrationDocument): {
  readonly successful: number
  readonly failed: number
  readonly total: number
} {
  let successful = 0
  let failed = 0
  const visitList = (
    list: readonly OrchestrationStepNode[],
    index: number,
    continuation: () => void,
  ): void => {
    if (index >= list.length) {
      continuation()
      return
    }
    const step = list[index]
    if (step === undefined) {
      continuation()
      return
    }
    if (step.type === 'Rule') {
      visitList(step.trueActions, 0, () => visitList(list, index + 1, continuation))
      visitList(step.falseActions, 0, () => visitList(list, index + 1, continuation))
      return
    }
    visitList(list, index + 1, continuation)
    if (step.continueOnError === true || step.errorHandler) {
      failed += 1
    }
  }
  visitList(doc.steps, 0, () => {
    successful += 1
  })
  return { successful, failed, total: successful + failed }
}

interface StepSpec {
  readonly kind: 'leaf' | 'error' | 'rule'
  readonly useContinue?: boolean
  readonly trueSteps?: readonly StepSpec[]
  readonly falseSteps?: readonly StepSpec[]
}

function specToSteps(specs: readonly StepSpec[], nextId: () => string): OrchestrationStepNode[] {
  return specs.map((spec) => {
    const id = nextId()
    if (spec.kind === 'rule') {
      return makeRule(
        id,
        specToSteps(spec.trueSteps ?? [], nextId),
        specToSteps(spec.falseSteps ?? [], nextId),
      )
    }
    if (spec.kind === 'error') {
      if (spec.useContinue === true) {
        return makeStep(id, { continueOnError: true })
      }
      return makeStep(id, { errorHandler: 'NTF_GeneratedFailure' })
    }
    return makeStep(id)
  })
}

function stepsArb(depth: number): fc.Arbitrary<readonly StepSpec[]> {
  const leafArb: fc.Arbitrary<StepSpec> = fc.oneof(
    fc.constant<StepSpec>({ kind: 'leaf' }),
    fc.record<StepSpec>({
      kind: fc.constant('error'),
      useContinue: fc.boolean(),
    }),
  )
  if (depth === 0) {
    return fc.array(leafArb, { maxLength: 2 })
  }
  const ruleArb: fc.Arbitrary<StepSpec> = fc.record<StepSpec>({
    kind: fc.constant('rule'),
    trueSteps: stepsArb(depth - 1),
    falseSteps: stepsArb(depth - 1),
  })
  return fc.array(fc.oneof(leafArb, ruleArb), { maxLength: 2 })
}

const generatedTreeArb: fc.Arbitrary<OrchestrationDocument> = stepsArb(2).map((specs) => {
  let counter = 0
  const nextId = (): string => {
    counter += 1
    return `step_${counter}`
  }
  return makeDoc(specToSteps(specs, nextId))
})

describe('bounded orchestration scenario analysis', () => {
  it.each([0, 2])(
    'projects rules-16 with a loop without enumerating paths for %i examples',
    (limit) => {
      const doc = makeDoc([...rules16Doc().steps, makeStep('rows', { iterateOver: 'Rows' })])
      const analysis = analyzeOrchestrationGraph(doc, { maxExecutionScenarios: limit })
      expect(getGraphSimplePaths).not.toHaveBeenCalled()
      expect(analysis.graphSimplePathCount).toBe(65536)
      expect(analysis.executionScenarioCount).toEqual({ kind: 'unmodelled-loop', visitedSteps: 49 })
      expect(analysis.executionScenarios).toHaveLength(limit)
      expect(analysis.executionScenariosPartial).toBe(true)
    },
  )

  it('keeps parallel empty Rule arms distinct and reports unreachable non-Rule children', () => {
    const doc = makeDoc([makeRule('r'), makeStep('a-b', { trueActions: [makeStep('a_b')] })])
    const analysis = analyzeOrchestrationGraph(doc)
    const arms = analysis.graph.edges.filter((edge) => edge.sourceId === 'step_r')
    expect(arms.map((edge) => edge.label)).toEqual(['true', 'false'])
    expect(new Set(arms.map((edge) => edge.id)).size).toBe(2)
    expect(analysis.unreachableStepIds).toEqual(['a_b'])
  })

  it('saturates the numeric structural projection while preserving the exact bigint total', () => {
    const doc = makeDoc(Array.from({ length: 53 }, (_, index) => makeRule(String(index))))
    const analysis = analyzeOrchestrationGraph(doc, { maxExecutionScenarios: 0 })
    expect(analysis.graphSimplePathCount).toBe(Number.MAX_SAFE_INTEGER)
    expect(analysis.executionScenarioCount).toMatchObject({ kind: 'exact', total: 2n ** 53n })
  })

  it.each([
    { steps: [], paths: [['complete']] },
    { steps: [makeStep('A')], paths: [['step_A', 'complete']] },
    {
      steps: [makeStep('A', { errorHandler: 'H' })],
      paths: [
        ['step_A', 'complete'],
        ['step_A', 'failed'],
      ],
    },
  ])('visits each terminal once for $paths', ({ steps, paths }) => {
    const doc = makeDoc(steps)
    const exhaustive = analyzeOrchestrationGraph(doc).executionScenarios
    const bounded = analyzeOrchestrationGraph(doc, { maxExecutionScenarios: 5 }).executionScenarios
    expect(exhaustive.map((path) => path.visitedStates)).toEqual(paths)
    expect(exhaustive).toEqual(bounded)
  })

  it('independent oracle verifies 65,536 terminal scenarios for rules-16 before capping', () => {
    const doc = rules16Doc()
    const oracle = independentOracle(doc)
    expect(oracle).toEqual({ successful: 65536, failed: 0, total: 65536 })
    expect(oracle.total).toBe(2 ** 16)

    const count = countScenarioPairs(doc.steps)
    expect(count).toEqual({
      kind: 'exact',
      successful: 65536n,
      failed: 0n,
      total: 65536n,
      visitedSteps: 48,
    })
    if (count.kind !== 'exact') {
      throw new Error('expected exact count')
    }
    expect(formatScenarioTotal(count.total)).toBe('1,000+')
    expect(formatScenarioTotal(count.total, 100000n)).toBe('65,536')

    const analysis = analyzeOrchestrationGraph(doc, {
      maxExecutionScenarios: 50,
      maxScenarioExpansions: 1000,
    })
    expect(analysis.executionScenarioCount).toEqual(count)
    expect(analysis.executionScenarios).toHaveLength(50)
    expect(analysis.executionScenarios.every((scenario) => scenario.outcome === 'complete')).toBe(
      true,
    )
    expect(analysis.executionScenariosPartial).toBe(true)
    expect(analysis.graphSimplePathCount).toBe(65536)
    expect(analysis.unreachableStepIds).toEqual([])
    expect(analysis.mermaidFlowchart).toContain('flowchart')
    expect(analysis.xstateConfig.initial).toBe('step_rule_1')

    const sameCount = countScenarioPairs(doc.steps)
    expect(sameCount.kind === 'exact' ? sameCount.visitedSteps : -1).toBe(48)
  })

  it('returns zero materialized examples when diagram-only analysis requests them', () => {
    const analysis = analyzeOrchestrationGraph(rules16Doc(), { maxExecutionScenarios: 0 })
    expect(analysis.executionScenarios).toEqual([])
    expect(analysis.executionScenariosPartial).toBe(true)
    expect(analysis.executionScenarioCount).toEqual({
      kind: 'exact',
      successful: 65536n,
      failed: 0n,
      total: 65536n,
      visitedSteps: 48,
    })
    expect(analysis.graphSimplePathCount).toBe(65536)
    expect(analysis.mermaidState).toContain('stateDiagram')
  })

  it('stops bounded example expansion at the expansion cap before materializing more scenarios', () => {
    const analysis = analyzeOrchestrationGraph(rules16Doc(), {
      maxExecutionScenarios: 50,
      maxScenarioExpansions: 5,
    })
    expect(analysis.executionScenarios.length).toBeLessThan(50)
    expect(analysis.executionScenariosPartial).toBe(true)
    expect(analysis.executionScenarioCount).toEqual({
      kind: 'exact',
      successful: 65536n,
      failed: 0n,
      total: 65536n,
      visitedSteps: 48,
    })
  })

  it('keeps the public exhaustive API for explicit callers', () => {
    const steps = [
      makeStep('lookup'),
      makeRule('check', [makeStep('ok')], [makeStep('short')]),
      makeStep('err', { continueOnError: true }),
    ]
    const analysis = analyzeOrchestrationGraph(makeDoc(steps))
    // Rule leaves (2,0) composed with error leaf (1,1) => (2, 2) => 4 scenarios.
    expect(analysis.executionScenarios).toHaveLength(4)
    expect(analysis.executionScenariosPartial).toBe(false)
    expect(analysis.executionScenarioCount).toMatchObject({
      kind: 'exact',
      successful: 2n,
      failed: 2n,
      total: 4n,
    })
    const outcomes = analysis.executionScenarios.map((scenario) => scenario.outcome)
    expect(outcomes.filter((outcome) => outcome === 'complete')).toHaveLength(2)
    expect(outcomes.filter((outcome) => outcome === 'error')).toHaveLength(2)
  })

  it('marks loops as having no exact scenario count', () => {
    const looped = makeDoc([makeStep('rows', { iterateOver: 'Rows' })])
    const count = countScenarioPairs(looped.steps)
    expect(count).toEqual({ kind: 'unmodelled-loop', visitedSteps: 1 })
    const analysis = analyzeOrchestrationGraph(looped, {
      maxExecutionScenarios: 10,
      maxScenarioExpansions: 100,
    })
    expect(analysis.executionScenarioCount).toEqual({
      kind: 'unmodelled-loop',
      visitedSteps: 1,
    })
    expect(analysis.executionScenariosPartial).toBe(true)
  })

  it('counts match SDK enumeration on 250+ generated small trees (fast-check)', async () => {
    let checked = 0
    await fc.assert(
      fc.property(generatedTreeArb, (doc) => {
        checked += 1
        const sdk = sdkEnumerationCounts(doc)
        const oracle = independentOracle(doc)
        expect(oracle).toEqual(sdk)
        const count = countScenarioPairs(doc.steps)
        expect(count.kind).toBe('exact')
        if (count.kind !== 'exact') {
          return
        }
        expect(count.successful).toBe(BigInt(sdk.successful))
        expect(count.failed).toBe(BigInt(sdk.failed))
        expect(count.total).toBe(BigInt(sdk.total))
        const bounded = analyzeOrchestrationGraph(doc, {
          maxExecutionScenarios: 7,
          maxScenarioExpansions: 100,
        })
        expect(bounded.executionScenarioCount).toEqual(count)
        expect(bounded.executionScenarios.length).toBeLessThanOrEqual(7)
        expect(bounded.graphSimplePathCount).toBe(sdk.successful)
        if (sdk.total > 7) {
          expect(bounded.executionScenariosPartial).toBe(true)
        }
      }),
      { numRuns: 300 },
    )
    expect(checked).toBe(300)
  })

  it('includes error-order cases: an error-capable step before vs after two Rules gives 5 vs 8 scenarios', () => {
    const errorStep = makeStep('err', { continueOnError: true })
    const beforeDoc = makeDoc([errorStep, makeRule('r1'), makeRule('r2')])
    const afterDoc = makeDoc([makeRule('r1'), makeRule('r2'), errorStep])
    for (const [doc, expectedTotal, expectedFailed] of [
      [beforeDoc, 5, 1],
      [afterDoc, 8, 4],
    ] as const) {
      const sdk = sdkEnumerationCounts(doc)
      expect(sdk.total).toBe(expectedTotal)
      expect(sdk.failed).toBe(expectedFailed)
      const oracle = independentOracle(doc)
      expect(oracle).toEqual(sdk)
      const count = countScenarioPairs(doc.steps)
      expect(count).toMatchObject({
        kind: 'exact',
        successful: BigInt(expectedTotal - expectedFailed),
        failed: BigInt(expectedFailed),
        total: BigInt(expectedTotal),
      })
    }
  })
})
