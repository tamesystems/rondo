import type { OrchestrationStepNode } from './graph-ir.ts'

// Pure Tier-0 scenario counting kernel for Orchestration analysis.
// Counts terminal (successful, failed) execution scenarios without enumerating them:
// - empty sequence or ordinary leaf: (1, 0)
// - leaf with an error exit: (1, 1)
// - Rule: componentwise sum of both branch sequences
// - compose left (s, f) then right (t, g): (s × t, f + s × g)

/**
 * Exact successful and failed terminal scenario counts.
 *
 * @public
 */
export interface ScenarioPair {
  readonly successful: bigint
  readonly failed: bigint
}

/**
 * Exact scenario pair count, or an explicit marker when an unmodelled loop prevents an exact count.
 *
 * @public
 */
export type ScenarioCount =
  | {
      readonly kind: 'exact'
      readonly successful: bigint
      readonly failed: bigint
      readonly total: bigint
      readonly visitedSteps: number
    }
  | {
      readonly kind: 'unmodelled-loop'
      readonly visitedSteps: number
    }

/**
 * Default display cap for the Flow analysis strip and Test tab labels.
 *
 * @public
 */
export const SCENARIO_DISPLAY_CAP: bigint = 1000n

/**
 * Composes a left sequence pair `(s, f)` followed by a right sequence pair `(t, g)` as
 * `(s × t, f + s × g)`.
 *
 * @public
 */
export function composeScenarioPairs(left: ScenarioPair, right: ScenarioPair): ScenarioPair {
  return {
    successful: left.successful * right.successful,
    failed: left.failed + left.successful * right.failed,
  }
}

/**
 * Sums two branch pairs componentwise.
 *
 * @public
 */
export function sumScenarioPairs(left: ScenarioPair, right: ScenarioPair): ScenarioPair {
  return {
    successful: left.successful + right.successful,
    failed: left.failed + right.failed,
  }
}

function isUnmodelledLoopStep(step: OrchestrationStepNode): boolean {
  if (step.iterateOver !== undefined && step.iterateOver.trim() !== '') {
    return true
  }
  const extra = step.extra
  if (extra['whileLoop'] === true) {
    return true
  }
  return extra['whileLoopMaxIter'] !== undefined || extra['whileLoopWait'] !== undefined
}

interface WalkResult {
  readonly pair: ScenarioPair
  readonly loop: boolean
  readonly visitedSteps: number
}

function walkSteps(
  steps: readonly OrchestrationStepNode[],
  errorSteps: Set<OrchestrationStepNode>,
): WalkResult {
  let successful = 1n
  let failed = 0n
  let loop = false
  let visitedSteps = 0
  for (const step of steps) {
    visitedSteps += 1
    if (isUnmodelledLoopStep(step)) {
      loop = true
    }
    let stepPair: ScenarioPair
    if (step.type === 'Rule') {
      const trueArm = walkSteps(step.trueActions, errorSteps)
      const falseArm = walkSteps(step.falseActions, errorSteps)
      visitedSteps += trueArm.visitedSteps + falseArm.visitedSteps
      if (trueArm.loop || falseArm.loop) {
        loop = true
      }
      stepPair = sumScenarioPairs(trueArm.pair, falseArm.pair)
    } else if (step.continueOnError === true || Boolean(step.errorHandler)) {
      errorSteps.add(step)
      stepPair = { successful: 1n, failed: 1n }
    } else {
      stepPair = { successful: 1n, failed: 0n }
    }
    const next = composeScenarioPairs({ successful, failed }, stepPair)
    successful = next.successful
    failed = next.failed
  }
  return { pair: { successful, failed }, loop, visitedSteps }
}

function executionCount(result: WalkResult): ScenarioCount {
  if (result.loop) {
    return { kind: 'unmodelled-loop', visitedSteps: result.visitedSteps }
  }
  return {
    kind: 'exact',
    successful: result.pair.successful,
    failed: result.pair.failed,
    total: result.pair.successful + result.pair.failed,
    visitedSteps: result.visitedSteps,
  }
}

// Keep structural facts even when loop iterations make the execution count unknown.
// Every projection consumes the same set of leaves with a modelled error exit.
interface ScenarioProjection {
  readonly count: ScenarioCount
  readonly structuralSuccessful: bigint
  readonly errorSteps: ReadonlySet<OrchestrationStepNode>
}

export function countScenarioPairs(steps: readonly OrchestrationStepNode[]): ScenarioCount
export function countScenarioPairs(
  steps: readonly OrchestrationStepNode[],
  mode: 'structural',
): ScenarioProjection
export function countScenarioPairs(
  steps: readonly OrchestrationStepNode[],
  mode: 'count' | 'structural' = 'count',
): ScenarioCount | ScenarioProjection {
  const errorSteps = new Set<OrchestrationStepNode>()
  const result = walkSteps(steps, errorSteps)
  const count = executionCount(result)
  return mode === 'structural'
    ? { count, structuralSuccessful: result.pair.successful, errorSteps }
    : count
}

function groupThousands(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

/**
 * Formats an exact scenario total with comma grouping, saturating above `displayCap` as
 * `"<cap>+"` (for example `"1,000+"` above the default 1,000 cap).
 *
 * @public
 */
export function formatScenarioTotal(
  total: bigint,
  displayCap: bigint = SCENARIO_DISPLAY_CAP,
): string {
  return total > displayCap
    ? `${groupThousands(displayCap.toString())}+`
    : groupThousands(total.toString())
}
