import { describe, expect, it, vi } from 'vite-plus/test'

import {
  applyStackPatch,
  parseStackSpec,
  type StackDragTarget,
  type StackSpec,
} from '@tamesystems/rondo-stacks'

import {
  buildVisualStudioMovePlan,
  chooseNeighbourCandidate,
  commitVisualStudioMove,
} from './visual-studio-moves.ts'

function fixture(): StackSpec {
  const parsed = parseStackSpec({
    version: 1,
    meta: { id: 'visual-studio-plan', title: 'Plan' },
    orchestrations: {},
    initialState: {},
    initialCard: 'card-a',
    cards: [
      {
        id: 'card-a',
        title: 'Card A',
        blocks: [
          { kind: 'section', id: 'section-a', title: 'Section A', blocks: [] },
          {
            kind: 'form',
            id: 'form-a',
            fields: [
              { id: 'field-a', kind: 'text', label: 'Field A', stateKey: 'fieldA' },
              { id: 'field-b', kind: 'text', label: 'Field B', stateKey: 'fieldB' },
            ],
            actions: [],
          },
          {
            kind: 'table',
            id: 'table-a',
            title: 'Table A',
            rowsPath: 'rows',
            columns: [
              { key: 'col-a', label: 'Column A' },
              { key: 'col-b', label: 'Column B' },
            ],
          },
        ],
      },
      { id: 'card-b', title: 'Card B', blocks: [] },
    ],
  })
  if (!parsed.ok) {
    throw new Error(parsed.errors.join(', '))
  }
  return parsed.spec
}

const TARGETS: readonly StackDragTarget[] = [
  { kind: 'card', cardId: 'card-a' },
  { kind: 'block', cardId: 'card-a', blockId: 'section-a' },
  { kind: 'field', cardId: 'card-a', formId: 'form-a', fieldId: 'field-a' },
  { kind: 'column', cardId: 'card-a', tableId: 'table-a', columnKey: 'col-a' },
]

describe('VisualStudio move plan and checked commit', () => {
  it('declares one origin and pure commands whose patches produce every candidate state', () => {
    const spec = fixture()
    for (const target of TARGETS) {
      const plan = buildVisualStudioMovePlan(spec, target)
      expect(plan.candidates.filter((candidate) => candidate.command === null)).toHaveLength(1)
      expect(plan.origin?.state).toBe(spec)
      expect(plan.draggable.length).toBeGreaterThan(0)
      expect(new Set(plan.draggable.map((candidate) => candidate.label)).size).toBe(
        plan.draggable.length,
      )
      for (const candidate of plan.draggable) {
        const applied = applyStackPatch(spec, candidate.command!)
        expect(applied.ok, `${target.kind} ${candidate.id}`).toBe(true)
        if (applied.ok) {
          expect(applied.spec).toEqual(candidate.state)
        }
      }
    }
  })

  it('stale command injected directly is refused without calling commit', () => {
    const spec = fixture()
    const plan = buildVisualStudioMovePlan(spec, TARGETS[0]!)
    const candidate = plan.draggable[0]!
    const commit = vi.fn()
    const result = commitVisualStudioMove({
      ticket: { documentId: spec.meta.id, revision: 4 },
      currentDocumentId: spec.meta.id,
      currentRevision: 5,
      currentSpec: spec,
      candidate,
      commit,
    })
    expect(result).toBe('rejected')
    expect(commit).not.toHaveBeenCalled()
    // Control: the same candidate with a matching ticket is applied exactly once.
    const fresh = commitVisualStudioMove({
      ticket: { documentId: spec.meta.id, revision: 5 },
      currentDocumentId: spec.meta.id,
      currentRevision: 5,
      currentSpec: spec,
      candidate,
      commit,
    })
    expect(fresh).toBe('applied')
    expect(commit).toHaveBeenCalledTimes(1)
    expect(commit).toHaveBeenCalledWith(candidate.state, candidate.command)
  })

  it('returns unchanged for the origin without committing', () => {
    const spec = fixture()
    const plan = buildVisualStudioMovePlan(spec, TARGETS[0]!)
    const commit = vi.fn()
    const result = commitVisualStudioMove({
      ticket: { documentId: spec.meta.id, revision: 1 },
      currentDocumentId: spec.meta.id,
      currentRevision: 1,
      currentSpec: spec,
      candidate: plan.origin!,
      commit,
    })
    expect(result).toBe('unchanged')
    expect(commit).not.toHaveBeenCalled()
  })

  it('picks neighbouring candidates in one lane and reports the edge', () => {
    const spec = fixture()
    const plan = buildVisualStudioMovePlan(spec, TARGETS[2]!)
    const originId = plan.origin?.id
    expect(chooseNeighbourCandidate(plan, originId, -1)).toEqual({
      candidate: undefined,
      edge: 'top',
    })
    expect(chooseNeighbourCandidate(plan, originId, 1).candidate?.command).toEqual({
      op: 'transferFormField',
      cardId: 'card-a',
      fromFormId: 'form-a',
      fieldId: 'field-a',
      toFormId: 'form-a',
      toIndex: 1,
    })
  })
})
