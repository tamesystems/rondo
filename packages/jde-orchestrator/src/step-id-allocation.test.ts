import { describe, expect, it } from 'vite-plus/test'

import {
  diffOrchestrationToPatches,
  lintOrchestrationDocument,
  parseOrchestrationMetadata,
  serializeOrchestrationMetadata,
  type OrchestrationStepNode,
} from './graph-ir.ts'

function draftStep(id: string, name: string): OrchestrationStepNode {
  return {
    id,
    name,
    type: 'Notification',
    transformations: [],
    trueActions: [],
    falseActions: [],
    extra: {},
  }
}

describe('step ID allocation high-water and duplicate lint', () => {
  it('allocates required numeric stepIds from the session high-water without touching existing IDs', () => {
    const raw = {
      name: 'ORC_StepId',
      requireStepId: true,
      orchestrationSteps: [
        { stepId: 1, name: 'A', type: 'Notification' },
        { stepId: 7, name: 'Read as seven', type: 'Notification', vendor: 'keep' },
      ],
    }
    const doc = parseOrchestrationMetadata(raw, { omwObjectName: 'ORC_StepId' })
    expect(diffOrchestrationToPatches(doc)).toEqual([])

    const inserted = diffOrchestrationToPatches(
      { ...doc, steps: [...doc.steps, draftStep('draft_step_b', 'B')] },
      { stepIdHighWater: 1 },
    )
    expect(inserted).toEqual([
      {
        op: 'insert',
        path: ['orchestrationSteps'],
        index: 2,
        value: expect.objectContaining({ stepId: 8, name: 'B' }),
      },
    ])

    const fromSessionHighWater = diffOrchestrationToPatches(
      { ...doc, steps: [...doc.steps, draftStep('draft_step_c', 'C')] },
      { stepIdHighWater: 20 },
    )
    expect(fromSessionHighWater).toEqual([
      {
        op: 'insert',
        path: ['orchestrationSteps'],
        index: 2,
        value: expect.objectContaining({ stepId: 21, name: 'C' }),
      },
    ])

    const serialized = serializeOrchestrationMetadata(
      { ...doc, steps: [...doc.steps, draftStep('draft_step_d', 'D')] },
      { stepIdHighWater: 20 },
    )
    expect((serialized['orchestrationSteps'] as Record<string, unknown>[])[2]?.['stepId']).toBe(21)
    expect((serialized['orchestrationSteps'] as Record<string, unknown>[])[1]).toEqual({
      stepId: 7,
      name: 'Read as seven',
      type: 'Notification',
      vendor: 'keep',
    })
  })

  it('refuses unsafe overflow and invalid high-water only when allocating a new required stepId', () => {
    const raw = {
      name: 'ORC_Overflow',
      requireStepId: true,
      orchestrationSteps: [{ stepId: Number.MAX_SAFE_INTEGER, name: 'Max', type: 'Notification' }],
    }
    const doc = parseOrchestrationMetadata(raw, { omwObjectName: 'ORC_Overflow' })
    expect(diffOrchestrationToPatches(doc)).toEqual([])
    expect(() =>
      diffOrchestrationToPatches(
        { ...doc, steps: [...doc.steps, draftStep('draft_step_b', 'B')] },
        { stepIdHighWater: Number.MAX_SAFE_INTEGER },
      ),
    ).toThrow(/overflow/i)

    const small = parseOrchestrationMetadata(
      {
        name: 'ORC_Small',
        requireStepId: true,
        orchestrationSteps: [{ stepId: 1, name: 'A', type: 'Notification' }],
      },
      { omwObjectName: 'ORC_Small' },
    )
    for (const invalid of [
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      expect(() =>
        diffOrchestrationToPatches(
          { ...small, steps: [...small.steps, draftStep('draft_step_b', 'B')] },
          { stepIdHighWater: invalid },
        ),
      ).toThrow(RangeError)
    }
    expect(() =>
      diffOrchestrationToPatches(
        { ...small, steps: [...small.steps, draftStep('draft_step_b', 'B')] },
        { stepIdHighWater: Number.MAX_SAFE_INTEGER },
      ),
    ).toThrow(RangeError)
  })

  it('does not allocate or refuse overflow when requireStepId is false', () => {
    const raw = {
      name: 'ORC_NoIds',
      requireStepId: false,
      orchestrationSteps: [{ stepId: Number.MAX_SAFE_INTEGER, name: 'Max', type: 'Notification' }],
    }
    const doc = parseOrchestrationMetadata(raw, { omwObjectName: 'ORC_NoIds' })
    const patches = diffOrchestrationToPatches(
      { ...doc, steps: [...doc.steps, draftStep('draft_step_b', 'B')] },
      { stepIdHighWater: Number.MAX_SAFE_INTEGER },
    )
    expect(patches).toHaveLength(1)
    expect(patches[0]).toMatchObject({ op: 'insert', index: 1 })
    const value = patches[0]?.op === 'insert' ? (patches[0].value as Record<string, unknown>) : {}
    expect(Object.hasOwn(value, 'stepId')).toBe(false)
  })

  it('keeps duplicate native step IDs at error severity in lint', () => {
    const doc = parseOrchestrationMetadata(
      {
        name: 'ORC_Dup',
        orchestrationSteps: [
          { id: 'dup', name: 'First', type: 'Notification' },
          { id: 'dup', name: 'Second', type: 'Notification' },
        ],
      },
      { omwObjectName: 'ORC_Dup' },
    )
    expect(lintOrchestrationDocument(doc)).toContainEqual(
      expect.objectContaining({
        code: 'DUPLICATE_STEP_ID',
        severity: 'error',
      }),
    )
  })
})
