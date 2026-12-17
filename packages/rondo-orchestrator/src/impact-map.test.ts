import { describe, expect, it } from 'vite-plus/test'

import { SAMPLE_STACKS } from '@tamesystems/rondo-stacks/core'

import { parseOrchestrationMetadata, walkOrchestrationSteps } from './graph-ir.ts'
import { buildImpactMap, type ImpactMap } from './impact-map.ts'
import { traceOrchestrationImpact } from './impact.ts'
import { createOfflineStudioClient } from './sample-studio.ts'
import type { StepKey } from './step-index.ts'
import type { UdoDependencyRef } from './udo-catalog.ts'

function mapOf(
  metaData: Record<string, unknown>,
  focusId?: string,
  dependencies: readonly UdoDependencyRef[] = [],
): ImpactMap {
  const doc = parseOrchestrationMetadata(metaData, { omwObjectName: 'ORCH_260101001' })
  let focusKey: StepKey | undefined
  walkOrchestrationSteps(doc.steps, (step) => {
    if (step.id === focusId) {
      focusKey = step.id as StepKey
    }
  })
  const map = buildImpactMap({
    doc,
    dependencies,
    usages: traceOrchestrationImpact(doc, SAMPLE_STACKS),
    stepKeyOf: (step) => step.id as StepKey,
    focusKey,
  })
  expect(map).toBeDefined()
  return map!
}

function stepStates(map: ImpactMap): Record<string, string> {
  return Object.fromEntries(map.steps.map((node) => [node.step.name, node.state]))
}

async function sampleMap(focusId?: string): Promise<ImpactMap> {
  const client = createOfflineStudioClient()
  const udo = await client.getSingleUdo('ORCH', 'ORCH_260101001')
  return mapOf(udo.metaData, focusId, await client.getDependencies('ORCH', 'ORCH_260101001'))
}

describe('buildImpactMap', () => {
  it('answers the homepage question for the sample inventory transfer', async () => {
    const map = await sampleMap()

    expect(map.focus.step.name).toBe('Enough quantity?')
    expect(stepStates(map)).toEqual({
      'Check the lot': 'calm',
      'Enough quantity?': 'changed',
      'Post the transfer': 'affected',
      'Alert the lead': 'affected',
    })
    expect(map.objects.map((o) => [o.objectId, o.access, o.state])).toEqual([
      ['F41021', 'read', 'calm'],
      ['P4113', 'write', 'affected'],
      ['F4111', 'write', 'affected'],
    ])
    expect(map.trailStops.map((stop) => stop.label)).toEqual(['P4113 business functions'])
    expect(map.callers.map((caller) => [caller.kind, caller.name])).toEqual([
      ['Scanner app', 'Lot transfer'],
      ['Ignition HMI', 'Line 3 staging'],
      ['Schedule', 'Nightly restock'],
    ])
  })

  it('follows a changed lookup through the rule that reads it', async () => {
    expect(stepStates(await sampleMap('step_lookup_lot'))).toEqual({
      'Check the lot': 'changed',
      'Enough quantity?': 'affected',
      'Post the transfer': 'affected',
      'Alert the lead': 'affected',
    })
  })

  it('leaves earlier steps and the other branch alone', async () => {
    const map = await sampleMap('step_notify_hold')
    expect(stepStates(map)).toEqual({
      'Check the lot': 'calm',
      'Enough quantity?': 'calm',
      'Post the transfer': 'calm',
      'Alert the lead': 'changed',
    })
    expect(map.objects.every((object) => object.state === 'calm')).toBe(true)
  })

  it('reaches a later step through a table the changed step writes', () => {
    const map = mapOf({
      name: 'ORCH_Receipt',
      orchestrationSteps: [
        {
          id: 'post',
          name: 'Post receipt',
          type: 'ServiceRequest',
          subType: 'FORM_REQUEST',
          description: 'Writes F43121.',
        },
        {
          id: 'read',
          name: 'Read receipt',
          type: 'ServiceRequest',
          subType: 'DATA_REQUEST',
          description: 'Reads F43121.',
        },
        {
          id: 'other',
          name: 'Read item',
          type: 'ServiceRequest',
          subType: 'DATA_REQUEST',
          description: 'Reads F4101.',
        },
      ],
    })
    expect(stepStates(map)).toEqual({
      'Post receipt': 'changed',
      'Read receipt': 'affected',
      'Read item': 'calm',
    })
    const table = map.objects.find((object) => object.objectId === 'F43121')
    expect(table).toMatchObject({ access: 'write', state: 'affected', stepKeys: ['post', 'read'] })
  })

  it('never calls a step safe when the value it reads has no named source', () => {
    const map = mapOf({
      name: 'ORCH_Loose',
      inputTypes: [{ name: 'Item', type: 'String' }],
      orchestrationSteps: [
        { id: 'first', name: 'First', type: 'ServiceRequest', subType: 'DATA_REQUEST' },
        {
          id: 'known',
          name: 'Known',
          type: 'Notification',
          transformations: [{ input: 'Item', output: 'Item' }],
        },
        {
          id: 'loose',
          name: 'Loose',
          type: 'Notification',
          transformations: [{ input: 'Available', output: 'Qty' }],
        },
      ],
    })
    expect(stepStates(map)).toEqual({ First: 'changed', Known: 'calm', Loose: 'unsure' })
    expect(map.trailStops).toEqual([{ stepKey: 'first', label: 'No table or form named' }])
  })

  it('has no map without steps', () => {
    const doc = parseOrchestrationMetadata(
      { name: 'ORCH_Empty', orchestrationSteps: [] },
      { omwObjectName: 'ORCH_1' },
    )
    expect(
      buildImpactMap({ doc, dependencies: [], usages: [], stepKeyOf: () => undefined }),
    ).toBeUndefined()
  })
})
