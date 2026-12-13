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
