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

describe('wire identities and display keys', () => {
  const parse = (steps: unknown[]) =>
    parseOrchestrationMetadata({ requireStepId: true, steps }, { omwObjectName: 'ORC_Test' })

  it.each(['localA', '007'])('allocates a required native ID for %s', (id) => {
    const doc = parse([])
    expect(
      serializeOrchestrationMetadata(
        { ...doc, steps: [draftStep(id, 'A')] },
        { stepIdHighWater: 20 },
      ).steps,
    ).toStrictEqual([{ name: 'A', type: 'Notification', stepId: 21 }])
  })

  it('keeps explicit numeric authoring and allocates above nested and retired IDs', () => {
    const doc = parse([
      { stepId: 1, type: 'Pause' },
      { stepId: 2, type: 'Pause' },
    ])
    for (const stepIdHighWater of [undefined, 1]) {
      expect(
        serializeOrchestrationMetadata(
          { ...doc, steps: [doc.steps[0]!, draftStep('draft_step_B', 'B')] },
          { stepIdHighWater },
        ).steps,
      ).toStrictEqual([
        { stepId: 1, type: 'Pause' },
        { stepId: 3, name: 'B', type: 'Notification' },
      ])
    }
    const nested = parse([
      { stepId: 1, type: 'Rule', trueActions: [{ stepId: '009', type: 'Pause' }] },
    ])
    expect(
      serializeOrchestrationMetadata({
        ...nested,
        steps: [draftStep('4', 'B'), draftStep('local', 'C')],
      }).steps,
    ).toStrictEqual([
      { stepId: 4, name: 'B', type: 'Notification' },
      { stepId: 10, name: 'C', type: 'Notification' },
    ])
  })

  it('allocates for a replacement even when its local key matches a saved id', () => {
    const doc = parse([{ id: 'draft_step_B', type: 'Pause' }])
    expect(diffOrchestrationToPatches(doc)).toEqual([])
    expect(
      serializeOrchestrationMetadata({ ...doc, steps: [draftStep('draft_step_B', 'B')] }).steps,
    ).toStrictEqual([{ name: 'B', type: 'Notification', stepId: 1 }])
  })

  it('reserves saved IDs across branches before assigning fallback IDs', () => {
    const doc = parse([
      { type: 'Pause' },
      { id: 'step_1', type: 'Pause' },
      { stepId: 1, type: 'Rule', trueActions: [{ type: 'Pause' }] },
      { id: '1_T_1', type: 'Pause' },
    ])
    expect(lintOrchestrationDocument(doc).filter((i) => i.code === 'DUPLICATE_STEP_ID')).toEqual([])
    expect(diffOrchestrationToPatches(doc)).toEqual([])
    expect(doc.steps[1]?.id).toBe('step_1')
    expect(doc.steps[3]?.id).toBe('1_T_1')
  })
})
