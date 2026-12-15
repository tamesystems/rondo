import {
  createGraph,
  getCycles,
  getPatches,
  getPathNodes,
  getSimplePaths as getGraphSimplePaths,
  getTopologicalSort,
  isAcyclic,
  toDiff,
  type EdgeConfig,
  type Graph,
  type NodeConfig,
} from '@statelyai/graph'
import { toMermaidFlowchart, toMermaidState } from '@statelyai/graph/mermaid'
import { createMachine, type AnyStateMachine } from 'xstate'
import { getSimplePaths } from 'xstate/graph'

import {
  walkOrchestrationSteps,
  type OrchestrationDataType,
  type OrchestrationDocument,
  type OrchestrationInputSpec,
  type OrchestrationOutputSpec,
  type OrchestrationStepNode,
  type OrchestrationStepType,
  type StepTransformation,
} from './graph-ir.ts'
import type { UdoDependencyRef, UdoLifecycleState } from './udo-catalog.ts'
import {
  composeScenarioPairs,
  countScenarioPairs,
  formatScenarioTotal,
  SCENARIO_DISPLAY_CAP,
  sumScenarioPairs,
  type ScenarioCount,
  type ScenarioPair,
} from './scenario-count.ts'

export type {
  AnyStateMachine,
  Graph,
  OrchestrationDataType,
  OrchestrationDocument,
  OrchestrationInputSpec,
  OrchestrationOutputSpec,
  OrchestrationStepNode,
  OrchestrationStepType,
  StepTransformation,
  UdoDependencyRef,
  UdoLifecycleState,
}
export {
  composeScenarioPairs,
  countScenarioPairs,
  formatScenarioTotal,
  SCENARIO_DISPLAY_CAP,
  sumScenarioPairs,
}
export type { ScenarioCount, ScenarioPair }

// Optional-peer graph & statechart analysis subpath (`@tamesystems/jde-orchestrator/analyze`).
// Converts lossless OrchestrationDocuments into:
//   1. Plain-JSON `@statelyai/graph` Graphs (topological sort, cycle checks, graph diffs, Mermaid)
//   2. Executable XState statecharts (`createMachine` + `xstate/graph` `getSimplePaths`)
//      for exhaustive branch/error path enumeration, unreachable-step detection, and Stately Studio
//      JSON export.

/**
 * Node payload metadata attached to `@statelyai/graph` nodes generated from an Orchestration.
 *
 * @public
 */
export interface OrchestrationGraphNodeData {
  readonly kind: 'start' | 'step' | 'complete' | 'error'
  readonly stepId?: string | undefined
  readonly stepType?: string | undefined
  readonly udoName?: string | undefined
}

/**
 * XState object transition target descriptor.
 *
 * @public
 */
export interface XStateTransitionTarget {
  readonly target: string
}

/**
 * XState state node configuration emitted by `compileOrchestrationToXStateConfig`.
 *
 * @public
 */
export type XStateStateConfig =
  | { readonly type: 'final' }
  | {
      readonly description: string
      readonly on: Readonly<Record<string, XStateTransitionTarget>>
    }

/**
 * JSON-serializable XState machine configuration compiled from an `OrchestrationDocument`.
 *
 * @public
 */
export interface OrchestrationXStateConfig {
  readonly id: string
  readonly initial: string
  readonly states: Readonly<Record<string, XStateStateConfig>>
}

/**
 * Single terminal execution path enumerated from an Orchestration statechart.
 *
 * @public
 */
export interface ExecutionPathScenario {
  readonly id: string
  readonly outcome: 'complete' | 'error'
  readonly events: readonly string[]
  readonly visitedStates: readonly string[]
}

/**
 * Options for bounding scenario example materialization during orchestration analysis.
 * When both limits are omitted, `analyzeOrchestrationGraph` keeps its exhaustive public behavior.
 *
 * @public
 */
export interface AnalyzeOrchestrationGraphOptions {
  /** Maximum number of execution scenario examples to materialize. `0` returns none. */
  readonly maxExecutionScenarios?: number | undefined
  /** Maximum number of partial path expansions before stopping example enumeration. */
  readonly maxScenarioExpansions?: number | undefined
}

/**
 * Combined `@statelyai/graph` and `xstate/graph` analysis report for an `OrchestrationDocument`.
 *
 * @public
 */
export interface OrchestrationGraphAnalysis {
  readonly graph: Graph
  readonly xstateConfig: OrchestrationXStateConfig
  readonly isAcyclic: boolean
  readonly cycleCount: number
  readonly topologicalOrder: readonly string[]
  readonly graphSimplePathCount: number
  readonly executionScenarios: readonly ExecutionPathScenario[]
  readonly executionScenarioCount: ScenarioCount
  readonly executionScenariosPartial: boolean
  readonly unreachableStepIds: readonly string[]
  readonly mermaidFlowchart: string
  readonly mermaidState: string
}

/**
 * Cycle and Mermaid analysis report for a UDO dependency graph.
 *
 * @public
 */
export interface DependencyGraphAnalysis {
  readonly graph: Graph
  readonly isAcyclic: boolean
  readonly cycles: readonly (readonly string[])[]
  readonly mermaidFlowchart: string
}

/**
 * Graph-level structural diff summary computed by `diffOrchestrationGraphs`.
 *
 * @public
 */
export interface GraphStructuralDiffSummary {
  readonly addedNodeIds: readonly string[]
  readonly removedNodeIds: readonly string[]
  readonly addedEdgeIds: readonly string[]
  readonly removedEdgeIds: readonly string[]
}

interface BuildEdgesContext {
  readonly nodes: NodeConfig[]
  readonly edges: EdgeConfig[]
  readonly seenNodes: Set<string>
  edgeSeq: number
}

function addUniqueNode(ctx: BuildEdgesContext, node: NodeConfig): void {
  if (ctx.seenNodes.has(node.id)) {
    return
  }
  ctx.seenNodes.add(node.id)
  ctx.nodes.push(node)
}

function addEdge(ctx: BuildEdgesContext, sourceId: string, targetId: string, label: string): void {
  ctx.edgeSeq += 1
  ctx.edges.push({
    id: `e_${ctx.edgeSeq}_${sourceId}_${targetId}`,
    sourceId,
    targetId,
    label,
  })
}

function sanitizeId(raw: string): string {
  const cleaned = raw.replaceAll(/[^a-zA-Z0-9_]/g, '_')
  return cleaned === '' ? 'node' : cleaned
}

function attachStepErrorEdge(
  step: OrchestrationStepNode,
  nodeId: string,
  ctx: BuildEdgesContext,
): void {
  if (step.continueOnError !== true && step.errorHandler === undefined) {
    return
  }
  addUniqueNode(ctx, {
    id: 'error',
    label: step.errorHandler ? `Error (${step.errorHandler})` : 'Error / Warning',
    data: { kind: 'error' },
  })
  addEdge(ctx, nodeId, 'error', step.continueOnError ? 'warning' : 'error')
}

function wireStepSequenceToGraph(
  steps: readonly OrchestrationStepNode[],
  entrySourceIds: readonly { readonly id: string; readonly label: string }[],
  exitTargetId: string,
  ctx: BuildEdgesContext,
): void {
  if (steps.length === 0) {
    for (const entry of entrySourceIds) {
      addEdge(ctx, entry.id, exitTargetId, entry.label)
    }
    return
  }
  let incoming = entrySourceIds
  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i]
    if (step === undefined) {
      continue
    }
    const nodeId = `step_${sanitizeId(step.id)}`
    addUniqueNode(ctx, {
      id: nodeId,
      label: `${step.name} [${step.type}]`,
      data: { kind: 'step', stepId: step.id, stepType: step.type, udoName: step.udoName },
    })
    for (const src of incoming) {
      addEdge(ctx, src.id, nodeId, src.label)
    }
    const nextStep = steps[i + 1]
    const nextTargetId = nextStep ? `step_${sanitizeId(nextStep.id)}` : exitTargetId
    if (step.type === 'Rule') {
      wireStepSequenceToGraph(step.trueActions, [{ id: nodeId, label: 'true' }], nextTargetId, ctx)
      wireStepSequenceToGraph(
        step.falseActions,
        [{ id: nodeId, label: 'false' }],
        nextTargetId,
        ctx,
      )
      incoming = []
    } else {
      attachStepErrorEdge(step, nodeId, ctx)
      incoming = [{ id: nodeId, label: 'next' }]
    }
  }
  for (const tail of incoming) {
    addEdge(ctx, tail.id, exitTargetId, tail.label)
  }
}

/**
 * Projects an `OrchestrationDocument` into a plain-JSON `@statelyai/graph` directed graph.
 *
 * @public
 */
export function orchestrationToStatelyGraph(doc: OrchestrationDocument): Graph {
  const ctx: BuildEdgesContext = {
    nodes: [],
    edges: [],
    seenNodes: new Set(),
    edgeSeq: 0,
  }
  addUniqueNode(ctx, { id: 'start', label: 'Start', data: { kind: 'start' } })
  addUniqueNode(ctx, { id: 'complete', label: 'Complete', data: { kind: 'complete' } })
  wireStepSequenceToGraph(doc.steps, [{ id: 'start', label: 'begin' }], 'complete', ctx)
  return createGraph({
    id: sanitizeId(doc.omwObjectName),
    mode: 'directed',
    initialNodeId: 'start',
    nodes: ctx.nodes,
    edges: ctx.edges,
  })
}

function wireStepSequenceToXState(
  steps: readonly OrchestrationStepNode[],
  exitStateId: string,
  states: Record<string, XStateStateConfig>,
): string {
  if (steps.length === 0) {
    return exitStateId
  }
  const firstStep = steps[0]
  if (firstStep === undefined) {
    return exitStateId
  }
  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i]
    if (step === undefined) {
      continue
    }
    const stateId = `step_${sanitizeId(step.id)}`
    const nextStateId =
      i + 1 < steps.length ? `step_${sanitizeId(steps[i + 1]?.id ?? `next_${i}`)}` : exitStateId
    const transitions: Record<string, XStateTransitionTarget> = {}
    if (step.type === 'Rule') {
      const trueEntry = wireStepSequenceToXState(step.trueActions, nextStateId, states)
      const falseEntry = wireStepSequenceToXState(step.falseActions, nextStateId, states)
      transitions['RULE_TRUE'] = { target: trueEntry }
      transitions['RULE_FALSE'] = { target: falseEntry }
    } else {
      transitions['STEP_OK'] = { target: nextStateId }
      if (step.continueOnError === true || step.errorHandler !== undefined) {
        transitions['STEP_ERROR'] = { target: 'failed' }
      }
    }
    states[stateId] = {
      description: `${step.name} [${step.type}]${step.udoName ? ` (${step.udoName})` : ''}`,
      on: transitions,
    }
  }
  return `step_${sanitizeId(firstStep.id)}`
}

/**
 * Compiles an `OrchestrationDocument` into an XState machine config with object transitions
 * and explicit `type: 'final'` terminal states.
 *
 * @public
 */
export function compileOrchestrationToXStateConfig(
  doc: OrchestrationDocument,
): OrchestrationXStateConfig {
  const states: Record<string, XStateStateConfig> = {}
  const entry = wireStepSequenceToXState(doc.steps, 'complete', states)
  states['complete'] = { type: 'final' }
  const hasErrorTransition = Object.values(states).some(
    (s) => 'on' in s && s.on['STEP_ERROR'] !== undefined,
  )
  if (hasErrorTransition) {
    states['failed'] = { type: 'final' }
  }
  return {
    id: sanitizeId(doc.omwObjectName),
    initial: entry,
    states,
  }
}

/**
 * Instantiates a live XState machine from an `OrchestrationDocument`.
 *
 * @public
 */
export function compileOrchestrationToXStateMachine(doc: OrchestrationDocument): AnyStateMachine {
  const config = compileOrchestrationToXStateConfig(doc)
  return createMachine(config)
}

const DEFAULT_SCENARIO_EXPANSION_CAP = 10_000

interface ScenarioBounds {
  readonly maxExamples: number
  readonly maxExpansions: number
}

function normalizeScenarioLimit(value: number | undefined, name: string): number | undefined {
  if (value === undefined) {
    return undefined
  }
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative safe integer`)
  }
  return value
}

function resolveScenarioBounds(
  options: AnalyzeOrchestrationGraphOptions | undefined,
): ScenarioBounds | undefined {
  if (options === undefined) {
    return undefined
  }
  const maxExecutionScenarios = normalizeScenarioLimit(
    options.maxExecutionScenarios,
    'maxExecutionScenarios',
  )
  const maxScenarioExpansions = normalizeScenarioLimit(
    options.maxScenarioExpansions,
    'maxScenarioExpansions',
  )
  if (maxExecutionScenarios === undefined && maxScenarioExpansions === undefined) {
    return undefined
  }
  return {
    maxExamples: maxExecutionScenarios ?? Number.POSITIVE_INFINITY,
    maxExpansions: maxScenarioExpansions ?? DEFAULT_SCENARIO_EXPANSION_CAP,
  }
}

function safeCountNumber(value: bigint): number {
  const maxSafe = BigInt(Number.MAX_SAFE_INTEGER)
  return value > maxSafe ? Number.MAX_SAFE_INTEGER : Number(value)
}

function collectExhaustiveScenarios(
  xstateConfig: OrchestrationXStateConfig,
): readonly ExecutionPathScenario[] {
  const machine = createMachine(xstateConfig)
  const paths = getSimplePaths(machine)
  const scenarios: ExecutionPathScenario[] = []
  let scenarioIndex = 0
  for (const path of paths) {
    const finalState = String(path.state.value)
    if (finalState !== 'complete' && finalState !== 'failed') {
      continue
    }
    const visited: string[] = []
    for (const step of path.steps) {
      visited.push(String(step.state.value))
    }
    visited.push(finalState)
    scenarioIndex += 1
    scenarios.push({
      id: `path_${scenarioIndex}`,
      outcome: finalState === 'complete' ? 'complete' : 'error',
      events: path.steps.map((s) => s.event.type).filter((evt) => evt !== 'xstate.init'),
      visitedStates: visited,
    })
  }
  return scenarios
}

function collectBoundedScenarios(
  steps: readonly OrchestrationStepNode[],
  bounds: ScenarioBounds,
): { readonly scenarios: readonly ExecutionPathScenario[]; readonly stopped: boolean } {
  const scenarios: ExecutionPathScenario[] = []
  const events: string[] = []
  const visitedStates: string[] = []
  let expansions = 0
  let stopped = false
  if (bounds.maxExamples === 0 || bounds.maxExpansions === 0) {
    return { scenarios, stopped: true }
  }
  const finish = (outcome: 'complete' | 'error'): void => {
    if (scenarios.length >= bounds.maxExamples) {
      stopped = true
      return
    }
    scenarios.push({
      id: `path_${scenarios.length + 1}`,
      outcome,
      events: [...events],
      visitedStates: [...visitedStates],
    })
    if (scenarios.length >= bounds.maxExamples) {
      stopped = true
    }
  }
  const visitList = (
    list: readonly OrchestrationStepNode[],
    index: number,
    continuation: () => void,
  ): void => {
    if (stopped) {
      return
    }
    if (index >= list.length) {
      continuation()
      return
    }
    const step = list[index]
    if (step === undefined) {
      visitList(list, index + 1, continuation)
      return
    }
    expansions += 1
    if (expansions > bounds.maxExpansions) {
      stopped = true
      return
    }
    const stateId = `step_${sanitizeId(step.id)}`
    visitedStates.push(stateId)
    const eventMark = events.length
    if (step.type === 'Rule') {
      events.push('RULE_TRUE')
      visitList(step.trueActions, 0, () => {
        if (stopped) {
          return
        }
        visitList(list, index + 1, continuation)
      })
      events.length = eventMark
      if (!stopped) {
        events.push('RULE_FALSE')
        visitList(step.falseActions, 0, () => {
          if (stopped) {
            return
          }
          visitList(list, index + 1, continuation)
        })
        events.length = eventMark
      }
    } else {
      events.push('STEP_OK')
      visitList(list, index + 1, continuation)
      events.length = eventMark
      if (!stopped && (step.continueOnError === true || step.errorHandler !== undefined)) {
        expansions += 1
        if (expansions > bounds.maxExpansions) {
          stopped = true
        } else {
          events.push('STEP_ERROR')
          visitedStates.push('failed')
          finish('error')
          visitedStates.pop()
          events.length = eventMark
        }
      }
    }
    visitedStates.pop()
  }
  visitList(steps, 0, () => {
    if (stopped) {
      return
    }
    visitedStates.push('complete')
    finish('complete')
    visitedStates.pop()
  })
  return { scenarios, stopped }
}

function collectReachableStateIds(xstateConfig: OrchestrationXStateConfig): Set<string> {
  const visited = new Set<string>()
  const stack: string[] = [xstateConfig.initial]
  while (stack.length > 0) {
    const stateId = stack.pop()
    if (stateId === undefined || visited.has(stateId)) {
      continue
    }
    visited.add(stateId)
    const state = xstateConfig.states[stateId]
    if (state === undefined || !('on' in state)) {
      continue
    }
    for (const target of Object.values(state.on)) {
      if (!visited.has(target.target)) {
        stack.push(target.target)
      }
    }
  }
  return visited
}

function collectUnreachableStepIds(
  doc: OrchestrationDocument,
  reachableStateIds: ReadonlySet<string>,
): readonly string[] {
  const unreachableStepIds: string[] = []
  walkOrchestrationSteps(doc.steps, (step) => {
    const stateId = `step_${sanitizeId(step.id)}`
    if (!reachableStateIds.has(stateId)) {
      unreachableStepIds.push(step.id)
    }
  })
  return unreachableStepIds
}

/**
 * Runs combined `@statelyai/graph` and `xstate/graph` analysis on an `OrchestrationDocument`:
 * cycle detection, topological order, Mermaid exports, XState compilation, simple path counting,
 * bounded or exhaustive scenario examples, and unreachable step detection.
 *
 * @public
 */
export function analyzeOrchestrationGraph(
  doc: OrchestrationDocument,
  options?: AnalyzeOrchestrationGraphOptions,
): OrchestrationGraphAnalysis {
  const graph = orchestrationToStatelyGraph(doc)
  const acyclic = isAcyclic(graph)
  const cycles = acyclic ? [] : getCycles(graph)
  const topologicalOrder = acyclic ? (getTopologicalSort(graph)?.map((node) => node.id) ?? []) : []
  const xstateConfig = compileOrchestrationToXStateConfig(doc)
  const executionScenarioCount = countScenarioPairs(doc.steps)
  const graphSimplePathCount =
    executionScenarioCount.kind === 'exact'
      ? safeCountNumber(executionScenarioCount.successful)
      : getGraphSimplePaths(graph, { from: 'start', to: 'complete' }).length
  const bounds = resolveScenarioBounds(options)
  const scenarios =
    bounds === undefined
      ? collectExhaustiveScenarios(xstateConfig)
      : collectBoundedScenarios(doc.steps, bounds).scenarios
  const executionScenariosPartial =
    executionScenarioCount.kind === 'unmodelled-loop'
      ? true
      : BigInt(scenarios.length) < executionScenarioCount.total
  const reachableStateIds = collectReachableStateIds(xstateConfig)
  const unreachableStepIds = collectUnreachableStepIds(doc, reachableStateIds)
  return {
    graph,
    xstateConfig,
    isAcyclic: acyclic,
    cycleCount: cycles.length,
    topologicalOrder,
    graphSimplePathCount,
    executionScenarios: scenarios,
    executionScenarioCount,
    executionScenariosPartial,
    unreachableStepIds,
    mermaidFlowchart: toMermaidFlowchart(graph),
    mermaidState: toMermaidState(graph),
  }
}

/**
 * Projects UDO dependency relationships into a `@statelyai/graph` directed graph with cycle detection
 * and Mermaid flowchart export.
 *
 * @public
 */
export function analyzeDependencyGraph(
  rootOmwObjectName: string,
  rootLabel: string,
  dependencies: readonly UdoDependencyRef[],
): DependencyGraphAnalysis {
  const rootId = sanitizeId(rootOmwObjectName)
  const nodes: NodeConfig[] = [{ id: rootId, label: `${rootLabel} (${rootOmwObjectName})` }]
  const seen = new Set<string>([rootId])
  const edges: EdgeConfig[] = []
  let seq = 0
  for (const dep of dependencies) {
    const depId = sanitizeId(dep.omwObjectName)
    if (!seen.has(depId)) {
      seen.add(depId)
      nodes.push({ id: depId, label: `${dep.name} [${dep.udoType}]` })
    }
    seq += 1
    edges.push(
      dep.direction === 'uses'
        ? { id: `dep_${seq}`, sourceId: rootId, targetId: depId, label: 'uses' }
        : { id: `dep_${seq}`, sourceId: depId, targetId: rootId, label: 'calls' },
    )
  }
  const graph = createGraph({
    id: `deps_${rootId}`,
    mode: 'directed',
    nodes,
    edges,
  })
  const acyclic = isAcyclic(graph)
  const cycles = acyclic ? [] : getCycles(graph).map((path) => getPathNodes(path).map((n) => n.id))
  return {
    graph,
    isAcyclic: acyclic,
    cycles,
    mermaidFlowchart: toMermaidFlowchart(graph),
  }
}

/**
 * Computes a graph-level structural diff between two `OrchestrationDocument` instances via `@statelyai/graph`.
 *
 * @public
 */
export function diffOrchestrationGraphs(
  before: OrchestrationDocument,
  after: OrchestrationDocument,
): GraphStructuralDiffSummary {
  const gBefore = orchestrationToStatelyGraph(before)
  const gAfter = orchestrationToStatelyGraph(after)
  const diff = toDiff(getPatches(gBefore, gAfter))
  return {
    addedNodeIds: diff.nodes.added.map((n) => n.id),
    removedNodeIds: diff.nodes.removed.map((n) => n.id),
    addedEdgeIds: diff.edges.added.map((e) => e.id),
    removedEdgeIds: diff.edges.removed.map((e) => e.id),
  }
}
