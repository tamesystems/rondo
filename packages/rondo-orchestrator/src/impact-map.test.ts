import { describe, expect, it } from 'vite-plus/test'

import { SAMPLE_STACKS } from '@tamesystems/rondo-stacks/core'

import type { ResolvedComponentLookup } from './explorer.ts'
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
  resolvedComponents?: ResolvedComponentLookup,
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
    resolvedComponents,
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
  it('maps everything the orchestration touches when no step is selected', async () => {
    const map = await sampleMap()

    expect(map.focus).toBeNull()
    expect(map.name).toBe('ORCH_InventoryTransfer')
    expect(stepStates(map)).toEqual({
      'Check the lot': 'calm',
      'Enough quantity?': 'calm',
      'Post the transfer': 'calm',
      'Alert the lead': 'calm',
    })
    expect(map.objects.map((o) => [o.objectId, o.access, o.state])).toEqual([
      ['F41021', 'read', 'calm'],
      ['P4113', 'write', 'calm'],
      ['F4111', 'write', 'calm'],
    ])
    expect(map.callers.map((caller) => caller.name)).toEqual([
      'Lot transfer',
      'Line 3 staging',
      'Nightly restock',
    ])
  })

  it('keeps the whole-orchestration scope calm even when a step reads an unnamed value', () => {
    const map = mapOf({
      orchestrationSteps: [
        {
          id: 'loose',
          name: 'Loose',
          type: 'Notification',
          transformations: [{ input: 'Nowhere', output: 'Qty' }],
        },
      ],
    })
    expect(map.focus).toBeNull()
    expect(stepStates(map)).toEqual({ Loose: 'calm' })
  })

  it('answers the homepage question for the sample inventory transfer', async () => {
    const map = await sampleMap('step_rule_lot_ok')

    expect(map.focus?.step.name).toBe('Enough quantity?')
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
    const map = mapOf(
      {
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
      },
      'post',
    )
    expect(stepStates(map)).toEqual({
      'Post receipt': 'changed',
      'Read receipt': 'affected',
      'Read item': 'calm',
    })
    const table = map.objects.find((object) => object.objectId === 'F43121')
    expect(table).toMatchObject({ access: 'write', state: 'affected', stepKeys: ['post', 'read'] })
  })

  it('never calls a step safe when the value it reads has no named source', () => {
    const map = mapOf(
      {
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
      },
      'first',
    )
    expect(stepStates(map)).toEqual({ First: 'changed', Known: 'calm', Loose: 'unsure' })
    expect(map.trailStops).toEqual([{ stepKey: 'first', label: 'No table or form named' }])
  })

  it('maps business functions from inline steps and resolved components', () => {
    const orchestrationSteps = [
      { id: 'note', name: 'Note', type: 'Custom', groovyScript: 'callBSFN("B4200310")' },
      {
        id: 'inline',
        name: 'Begin',
        type: 'Custom',
        objectName: 'B4200310',
        functionName: 'F4211FSBeginDoc',
      },
      { id: 'text', name: 'Text', type: 'DataRequest', description: 'Same item as B4200310' },
      { id: 'lex', name: 'Price', type: 'LogicExtension', omwObjectName: 'LEX_1' },
    ]
    const resolved = new Map([
      ['LEX_1', { statements: [{ kind: 'business_function', bfnName: 'B4100120' }] }],
    ])
    const map = mapOf({ orchestrationSteps }, 'note', [], resolved)
    expect(map.objects).toMatchObject([
      {
        objectId: 'B4200310',
        kind: 'bsfn',
        access: 'write',
        evidence: 'observed',
        stepKeys: ['note', 'inline', 'text'],
      },
      { objectId: 'B4100120', kind: 'bsfn', evidence: 'observed', stepKeys: ['lex'] },
    ])
    expect(map.trailStops.map((stop) => stop.label)).toEqual([
      'Code inside Note',
      'Code inside B4200310',
      'No table or form named',
      'Code inside B4100120',
    ])
    expect(mapOf({ orchestrationSteps }, 'note').objects.map((o) => o.objectId)).toEqual([
      'B4200310',
    ])
  })

  it('stops the trail inside a business function called by a data request step', () => {
    const map = mapOf({
      orchestrationSteps: [
        { name: 'Begin', type: 'DataRequest', objectName: 'B4200310', functionName: 'Begin' },
      ],
    })
    expect(map.trailStops.map((stop) => stop.label)).toEqual(['Code inside B4200310'])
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
