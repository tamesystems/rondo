import { describe, expect, it } from 'vite-plus/test'

import {
  createOfflineStudioClient,
  createStepBaseline,
  extractJdeFootprint,
  filterCatalogFaceted,
  foldStepIdentity,
  parseOrchestrationMetadata,
  stepNodeKeyMap,
  traceVariableLineage,
} from './core.ts'

describe('JDE Exploration Hillclimb core intelligence', () => {
  it('extracts JDE table, application, and connector touchpoints with read/write/external classification', async () => {
    const client = createOfflineStudioClient()
    const items = await client.listComponentTree('orchestration')
    const transferItem = items.find((i) => i.name === 'ORCH_InventoryTransfer')
    expect(transferItem).toBeDefined()
    const [single, deps] = await Promise.all([
      client.getSingleUdo(transferItem!.udoType, transferItem!.omwObjectName),
      client.getDependencies(transferItem!.udoType, transferItem!.omwObjectName),
    ])
    const doc = parseOrchestrationMetadata(single.metaData, {
      omwObjectName: single.omwObjectName,
      name: single.name,
    })

    const footprint = extractJdeFootprint(doc, deps)
    const f41021 = footprint.find((t) => t.objectId === 'F41021')
    const p4113 = footprint.find((t) => t.objectId === 'P4113')
    expect(f41021).toMatchObject({ kind: 'table', access: 'read' })
    expect(p4113).toMatchObject({ kind: 'application', access: 'write' })
  })

  it('traces orchestration input & step-output data lineage across nested Rule branches', async () => {
    const client = createOfflineStudioClient()
    const items = await client.listComponentTree('orchestration')
    const transferItem = items.find((i) => i.name === 'ORCH_InventoryTransfer')!
    const single = await client.getSingleUdo(transferItem.udoType, transferItem.omwObjectName)
    const doc = parseOrchestrationMetadata(single.metaData, {
      omwObjectName: single.omwObjectName,
      name: single.name,
    })

    const stepIndex = foldStepIdentity(
      createStepBaseline({ namespace: 'hillclimb-lineage', snapshot: doc.rawSnapshot }),
      [],
    ).index
    const keyMap = stepNodeKeyMap(doc, stepIndex)
    const keyById = new Map([...keyMap].map(([step, key]) => [step.id, key]))
    const lineage = traceVariableLineage(doc, (step) => keyMap.get(step))
    const branchPlant = lineage.find((e) => e.variableName === 'BranchPlant')
    const quantity = lineage.find((e) => e.variableName === 'Quantity')
    expect(branchPlant?.origin).toBe('input')
    expect(branchPlant?.consumers.length).toBe(2)
    const ruleKey = keyById.get('step_rule_lot_ok')
    const transferKey = keyById.get('step_p4113_transfer')
    expect(ruleKey).toBeDefined()
    expect(transferKey).toBeDefined()
    expect(quantity?.consumers.map((c) => c.stepKey)).toEqual([ruleKey, transferKey])
    expect(quantity?.consumers.map((c) => c.stepName)).toEqual([
      'Is Lot Active & Sufficient Qty',
      'Post Inventory Transfer (P4113)',
    ])
  })

  it('filters Studio UDO catalogs by text, lifecycle facet, and JDE product code', async () => {
    const client = createOfflineStudioClient()
    const items = await client.listComponentTree('orchestration')
    const all = filterCatalogFaceted(items, { search: '', lifecycle: 'all', productCode: 'all' })
    expect(all.totalCount).toBe(items.length)
    expect(all.productCodes).toContain('41')
    expect(all.productCodes).toContain('31')
    expect(all.lifecycleCounts.shared).toBeGreaterThan(0)
    expect(all.lifecycleCounts.reserved).toBeGreaterThan(0)

    const reservedOnly = filterCatalogFaceted(items, {
      search: '',
      lifecycle: 'reserved',
      productCode: 'all',
    })
    expect(reservedOnly.items.every((i) => i.lifecycle === 'reserved')).toBe(true)

    const sys41 = filterCatalogFaceted(items, {
      search: '',
      lifecycle: 'all',
      productCode: '41',
    })
    expect(sys41.items.every((i) => i.productCode === '41')).toBe(true)
  })
})
