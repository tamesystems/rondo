import { describe, expect, it } from 'vite-plus/test'
import { createActor } from 'xstate'

import {
  analyzeDependencyGraph,
  analyzeOrchestrationGraph,
  compileOrchestrationToXStateConfig,
  compileOrchestrationToXStateMachine,
  diffOrchestrationGraphs,
} from './analyze.ts'
import { parseOrchestrationMetadata } from './index.ts'

function sequence(...steps: { id: string; errorHandler?: string; continueOnError?: boolean }[]) {
  return parseOrchestrationMetadata(
    {
      name: 'Sequence',
      orchestrationSteps: steps.map((step) => ({ ...step, name: step.id, type: 'Notification' })),
    },
    { omwObjectName: 'ORCH_Sequence' },
  )
}

function buildBranchingOrchestration() {
  return parseOrchestrationMetadata(
    {
      name: 'ORCH_InventoryTransfer',
      orchestrationSteps: [
        {
          id: 'lookup',
          name: 'Lookup Lot',
          type: 'DataRequest',
          udoName: 'SREQ_Lookup',
        },
        {
          id: 'check_qty',
          name: 'Sufficient Qty?',
          type: 'Rule',
          udoName: 'RULE_Qty',
          trueActions: [
            {
              id: 'post_transfer',
              name: 'Post P4113',
              type: 'FormRequest',
              udoName: 'SREQ_P4113',
              errorHandler: 'NTF_Failure',
            },
          ],
          falseActions: [
            {
              id: 'notify_short',
              name: 'Notify Shortage',
              type: 'Notification',
              udoName: 'NTF_Short',
            },
          ],
        },
      ],
    },
    { omwObjectName: 'ORCH_INV_1' },
  )
}

describe('analyze subpath (@statelyai/graph + xstate)', () => {
  it('keeps a-b and a_b distinct across graph, machine and both path modes', () => {
    const doc = sequence({ id: 'a-b' }, { id: 'a_b' })
    const analysis = analyzeOrchestrationGraph(doc)
    expect(analysis.isAcyclic).toBe(true)
    const first = analysis.xstateConfig.initial
    expect(first).not.toBe('step_a_b')
    expect(analysis.topologicalOrder).toEqual(['start', first, 'step_a_b', 'complete'])
    expect(analysis.unreachableStepIds).toEqual([])
    for (const options of [undefined, { maxExecutionScenarios: 1 }]) {
      expect(analyzeOrchestrationGraph(doc, options).executionScenarios).toMatchObject([
        { events: ['STEP_OK', 'STEP_OK'], visitedStates: [first, 'step_a_b', 'complete'] },
      ])
    }
    expect(analyzeOrchestrationGraph(sequence({ id: 'a-b' })).xstateConfig.initial).toBe(first)
  })

  it('diagnoses duplicate raw IDs while keeping both occurrences reachable', () => {
    const analysis = analyzeOrchestrationGraph(sequence({ id: 'A' }, { id: 'A' }))
    expect(analysis.graph.nodes.map((node) => node.label)).toContain(
      'A [Notification] (Duplicate step ID A)',
    )
    expect(analysis.isAcyclic).toBe(true)
    expect(analysis.executionScenarios[0]?.events).toEqual(['STEP_OK', 'STEP_OK'])
    expect(analysis.unreachableStepIds).toEqual([])
  })

  it('keeps literal encoded IDs distinct from escaped and repeated IDs', () => {
    const ids = ['-', 'encoded_002d', 'A', 'A', 'encoded_repeat_2_A']
    const analysis = analyzeOrchestrationGraph(sequence(...ids.map((id) => ({ id }))))
    expect(analysis.isAcyclic).toBe(true)
    expect(analysis.topologicalOrder).toHaveLength(7)
    expect(analysis.executionScenarios[0]?.visitedStates).toEqual(
      analysis.topologicalOrder.slice(1),
    )
  })

  it('preserves parallel dependency edges when an unrelated dependency is inserted', () => {
    const child = { direction: 'uses', omwObjectName: 'B', name: 'Child', udoType: 'ORCH' } as const
    const original = analyzeDependencyGraph('A', 'Root', [child, child])
    const inserted = analyzeDependencyGraph('A', 'Root', [
      { ...child, omwObjectName: 'X' },
      child,
      child,
    ])
    const ids = original.graph.edges.map((edge) => edge.id)
    expect(new Set(ids).size).toBe(2)
    expect(inserted.graph.edges.slice(1).map((edge) => edge.id)).toEqual(ids)
  })

  it('distinguishes dependency A_B from root A-B', () => {
    const analysis = analyzeDependencyGraph('A-B', 'Root', [
      { direction: 'uses', omwObjectName: 'A_B', name: 'Child', udoType: 'ORCH' },
    ])
    expect(analysis.isAcyclic).toBe(true)
    expect(analysis.graph.nodes).toHaveLength(2)
    expect(analysis.cycles).toEqual([])
  })

  it('reports only the replaced entry edge and its two replacements when inserting X before A', () => {
    const before = sequence({ id: 'A' }, { id: 'B' })
    const after = sequence({ id: 'X' }, { id: 'A' }, { id: 'B' })
    const diff = diffOrchestrationGraphs(before, after)
    expect(diff.removedEdgeIds).toHaveLength(1)
    expect(diff.addedEdgeIds).toHaveLength(2)
    expect(diff.addedNodeIds).toEqual(['step_X'])
  })

  it('labels each error or warning edge with its own handler', () => {
    const doc = sequence(
      { id: 'A', errorHandler: 'First' },
      { id: 'B', errorHandler: 'Second', continueOnError: true },
    )
    const { graph } = analyzeOrchestrationGraph(doc)
    expect(graph.edges.filter((edge) => edge.targetId === 'error')).toMatchObject([
      { sourceId: 'step_A', label: 'error (First)' },
      { sourceId: 'step_B', label: 'warning (Second)' },
    ])
    expect(graph.nodes.find((node) => node.id === 'error')?.label).toBe('Error / Warning')
  })

  it('treats an empty handler like an absent handler in diagrams, counts and paths', () => {
    for (const options of [undefined, { maxExecutionScenarios: 3 }]) {
      const empty = analyzeOrchestrationGraph(sequence({ id: 'A', errorHandler: '' }), options)
      const absent = analyzeOrchestrationGraph(sequence({ id: 'A' }), options)
      expect(empty.executionScenarioCount).toEqual(absent.executionScenarioCount)
      expect(empty.executionScenarios).toEqual(absent.executionScenarios)
      expect(empty.xstateConfig).toEqual(absent.xstateConfig)
      expect(empty.graph).toEqual(absent.graph)
    }
  })

  it('analyzes acyclic branching orchestrations, enumerates simple paths, and emits Mermaid diagrams', () => {
    const doc = buildBranchingOrchestration()
    const analysis = analyzeOrchestrationGraph(doc)

    expect(analysis.isAcyclic).toBe(true)
    expect(analysis.cycleCount).toBe(0)
    expect(analysis.topologicalOrder[0]).toBe('start')
    expect(analysis.graphSimplePathCount).toBe(2)
    expect(analysis.unreachableStepIds).toEqual([])
    expect(analysis.executionScenarios.length).toBeGreaterThanOrEqual(3)
    expect(analysis.executionScenarios.some((s) => s.outcome === 'complete')).toBe(true)
    expect(analysis.executionScenarios.some((s) => s.outcome === 'error')).toBe(true)
    expect(analysis.mermaidFlowchart).toContain('flowchart')
    expect(analysis.mermaidState).toContain('stateDiagram')
  })

  it('compiles an executable XState machine with final states', () => {
    const doc = buildBranchingOrchestration()
    const config = compileOrchestrationToXStateConfig(doc)
    expect(config.initial).toBe('step_lookup')
    expect(config.states['complete']).toEqual({ type: 'final' })
    expect(config.states['failed']).toEqual({ type: 'final' })

    const machine = compileOrchestrationToXStateMachine(doc)
    const actor = createActor(machine).start()
    expect(actor.getSnapshot().value).toBe('step_lookup')
    actor.send({ type: 'STEP_OK' })
    expect(actor.getSnapshot().value).toBe('step_check_qty')
    actor.send({ type: 'RULE_TRUE' })
    expect(actor.getSnapshot().value).toBe('step_post_transfer')
    actor.send({ type: 'STEP_OK' })
    expect(actor.getSnapshot().value).toBe('complete')
    expect(actor.getSnapshot().status).toBe('done')
  })

  it('detects both acyclic and cyclic UDO dependency graphs', () => {
    const acyclic = analyzeDependencyGraph('ORCH_A', 'Order Flow', [
      { direction: 'uses', omwObjectName: 'SREQ_1', name: 'Form 1', udoType: 'SREQ' },
      { direction: 'usedBy', omwObjectName: 'ORCH_PARENT', name: 'Parent', udoType: 'ORCH' },
    ])
    expect(acyclic.isAcyclic).toBe(true)
    expect(acyclic.cycles).toEqual([])
    expect(acyclic.mermaidFlowchart).toContain('flowchart')

    const cyclic = analyzeDependencyGraph('ORCH_A', 'Recursive Flow', [
      { direction: 'uses', omwObjectName: 'ORCH_B', name: 'Child Flow', udoType: 'ORCH' },
      { direction: 'usedBy', omwObjectName: 'ORCH_B', name: 'Child Flow', udoType: 'ORCH' },
    ])
    expect(cyclic.isAcyclic).toBe(false)
    expect(cyclic.cycles.length).toBeGreaterThanOrEqual(1)
  })

  it('diffs graph nodes and edges between orchestration revisions', () => {
    const before = parseOrchestrationMetadata(
      {
        name: 'ORCH_Diff',
        orchestrationSteps: [{ id: 's1', name: 'Lookup', type: 'DataRequest' }],
      },
      { omwObjectName: 'ORCH_D_1' },
    )
    const after = parseOrchestrationMetadata(
      {
        name: 'ORCH_Diff',
        orchestrationSteps: [
          { id: 's1', name: 'Lookup', type: 'DataRequest' },
          { id: 's2', name: 'Notify', type: 'Notification' },
        ],
      },
      { omwObjectName: 'ORCH_D_1' },
    )
    const diff = diffOrchestrationGraphs(before, after)
    expect(diff.addedNodeIds).toContain('step_s2')
    expect(diff.removedNodeIds).toEqual([])
    expect(diff.addedEdgeIds.length).toBeGreaterThan(0)
  })
})
