import { describe, expect, it } from 'vite-plus/test'

import type { OrchestrationStepNode } from './graph-ir.ts'
import {
  composeScenarioPairs,
  countScenarioPairs,
  formatScenarioTotal,
  SCENARIO_DISPLAY_CAP,
  sumScenarioPairs,
  type ScenarioCount,
} from './scenario-count.ts'

function step(overrides: Partial<OrchestrationStepNode> = {}): OrchestrationStepNode {
  return {
    id: 'step',
    name: 'Step',
    type: 'Notification',
    transformations: [],
    trueActions: [],
    falseActions: [],
    extra: {},
    ...overrides,
  }
}

function rule(
  id: string,
  trueActions: readonly OrchestrationStepNode[] = [],
  falseActions: readonly OrchestrationStepNode[] = [],
): OrchestrationStepNode {
  return step({ id, type: 'Rule', trueActions, falseActions })
}

function expectExact(
  count: ScenarioCount,
  successful: bigint,
  failed: bigint,
  visitedSteps: number,
): void {
  expect(count).toEqual({
    kind: 'exact',
    successful,
    failed,
    total: successful + failed,
    visitedSteps,
  })
}

describe('pure scenario pair counting kernel', () => {
  it('composes left then right as (s × t, f + s × g)', () => {
    expect(
      composeScenarioPairs({ successful: 2n, failed: 3n }, { successful: 4n, failed: 5n }),
    ).toEqual({ successful: 8n, failed: 13n })
    expect(
      composeScenarioPairs({ successful: 1n, failed: 0n }, { successful: 7n, failed: 2n }),
    ).toEqual({ successful: 7n, failed: 2n })
  })

  it('sums Rule arms componentwise', () => {
    expect(
      sumScenarioPairs({ successful: 2n, failed: 3n }, { successful: 4n, failed: 5n }),
    ).toEqual({ successful: 6n, failed: 8n })
  })

  it('retains successful paths and the distinct error leaves even inside looped branches', () => {
    const handled = step({ errorHandler: 'Handler', iterateOver: 'Rows' })
    const ordinary = step({ errorHandler: '' })
    const projection = countScenarioPairs(
      [rule('r', [ordinary], [handled]), rule('tail')],
      'structural',
    )
    expect(projection.count).toEqual({ kind: 'unmodelled-loop', visitedSteps: 4 })
    expect(projection.structuralSuccessful).toBe(4n)
    expect([...projection.errorSteps]).toEqual([handled])
  })

  it('does not report exact counts for unmodelled loops', () => {
    expect(countScenarioPairs([step({ iterateOver: '' })])).toMatchObject({ kind: 'exact' })
    expect(countScenarioPairs([step({ iterateOver: '   ' })])).toMatchObject({ kind: 'exact' })
    expect(countScenarioPairs([step({ iterateOver: 'Rows' })])).toEqual({
      kind: 'unmodelled-loop',
      visitedSteps: 1,
    })
    expect(countScenarioPairs([step({ extra: { whileLoop: true } })])).toEqual({
      kind: 'unmodelled-loop',
      visitedSteps: 1,
    })
    expect(countScenarioPairs([step({ extra: { whileLoop: false } })])).toMatchObject({
      kind: 'exact',
    })
    expect(countScenarioPairs([step({ extra: { whileLoopMaxIter: 5 } })])).toEqual({
      kind: 'unmodelled-loop',
      visitedSteps: 1,
    })
    expect(countScenarioPairs([step({ extra: { whileLoopWait: 0 } })])).toEqual({
      kind: 'unmodelled-loop',
      visitedSteps: 1,
    })
    expect(
      countScenarioPairs([
        rule('r', [], [step({ id: 'looped', iterateOver: 'Items' })]),
        step({ id: 'tail' }),
      ]),
    ).toEqual({ kind: 'unmodelled-loop', visitedSteps: 3 })
    expect(
      countScenarioPairs([step({ id: 'rootLoop', iterateOver: 'Rows' }), rule('r', [step()], [])]),
    ).toEqual({ kind: 'unmodelled-loop', visitedSteps: 3 })
  })

  it('counts an empty handler only when continueOnError adds a warning exit', () => {
    expectExact(countScenarioPairs([step({ errorHandler: '' })]), 1n, 0n, 1)
    expectExact(countScenarioPairs([step({ errorHandler: '', continueOnError: true })]), 1n, 1n, 1)
  })

  it('counts empty sequences, ordinary leaves and error-capable leaves', () => {
    expectExact(countScenarioPairs([]), 1n, 0n, 0)
    expectExact(countScenarioPairs([step()]), 1n, 0n, 1)
    expectExact(countScenarioPairs([step({ continueOnError: true })]), 1n, 1n, 1)
    expectExact(countScenarioPairs([step({ errorHandler: 'NTF_Failure' })]), 1n, 1n, 1)
    expectExact(
      countScenarioPairs([step({ continueOnError: false, errorHandler: undefined })]),
      1n,
      0n,
      1,
    )
  })

  it('matches the error-order cases: an error-capable step before Rule arms gives 5, after gives 8', () => {
    const errorStep = step({ id: 'err', continueOnError: true })
    const before = countScenarioPairs([errorStep, rule('r1'), rule('r2')])
    const after = countScenarioPairs([rule('r1'), rule('r2'), errorStep])
    expectExact(before, 4n, 1n, 3)
    expectExact(after, 4n, 4n, 3)
    expect(Number(before.kind === 'exact' ? before.total : 0n)).toBe(5)
    expect(Number(after.kind === 'exact' ? after.total : 0n)).toBe(8)
  })

  it('sums Rule arms before composing the rest of the sequence', () => {
    const trueArm = [step({ id: 't1' }), step({ id: 't2', errorHandler: 'NTF_True' })]
    const falseArm = [step({ id: 'f1', continueOnError: true })]
    const nested = rule(
      'outer',
      [rule('inner', [step({ id: 'leaf' })], [])],
      [step({ id: 'fallback' })],
    )
    const count = countScenarioPairs([nested, rule('branch', trueArm, falseArm)])
    // outer = inner(2,0) + fallback(1,0) = (3,0); branch = true(1,1) + false(1,1) = (2,2)
    // compose ((3,0), (2,2)) = (6, 0 + 3*2) = (6, 6), visited 8 nodes.
    expectExact(count, 6n, 6n, 8)
  })

  it('propagates error failures through following steps and nested branches', () => {
    const branchWithError = rule(
      'r',
      [step({ id: 'a', continueOnError: true }), step({ id: 'b' })],
      [step({ id: 'c', errorHandler: 'NTF_Err' })],
    )
    const after = countScenarioPairs([branchWithError, step({ id: 'd', continueOnError: true })])
    // branch = true(1,1) + false(1,1) = (2,2); compose with (1,1) => (2, 2 + 2*1) = (2,4)
    expectExact(after, 2n, 4n, 5)
  })

  it('counts visited steps once per node for linear work', () => {
    const rules = Array.from({ length: 16 }, (_, index) =>
      rule(
        `rule_${index + 1}`,
        [step({ id: `true_${index + 1}` })],
        [step({ id: `false_${index + 1}` })],
      ),
    )
    const count = countScenarioPairs(rules)
    expectExact(count, 65536n, 0n, 48)
  })

  it('formats exact totals with comma grouping and the explicit display cap', () => {
    expect(SCENARIO_DISPLAY_CAP).toBe(1000n)
    expect(formatScenarioTotal(0n)).toBe('0')
    expect(formatScenarioTotal(999n)).toBe('999')
    expect(formatScenarioTotal(1000n)).toBe('1,000')
    expect(formatScenarioTotal(1001n)).toBe('1,000+')
    expect(formatScenarioTotal(65536n)).toBe('1,000+')
    expect(formatScenarioTotal(65536n, 100000n)).toBe('65,536')
    expect(formatScenarioTotal(1234567n, 2000000n)).toBe('1,234,567')
    expect(formatScenarioTotal(5n, 5n)).toBe('5')
    expect(formatScenarioTotal(6n, 5n)).toBe('5+')
    expect(formatScenarioTotal(2000n, 2000n)).toBe('2,000')
    expect(formatScenarioTotal(2001n, 2000n)).toBe('2,000+')
  })
})
