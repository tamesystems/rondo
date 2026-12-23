import { describe, expect, it, vi } from 'vite-plus/test'

import {
  buildCatalogReverseDependencyIndex,
  createOfflineStudioClient,
  deploymentScopeKey,
  findComponentDescriptor,
  searchAcrossStudioCatalog,
  searchAcrossStudioCatalogWithCoverage,
  STUDIO_COMPONENTS,
  type StudioComponentId,
  type StudioReadClient,
  type StudioReadCoverage,
  type StudioUdoType,
  type UdoCatalogItem,
  type UdoDependencyRef,
} from './core.ts'

const ORIGIN = 'https://ais.example'
const key = (type: StudioUdoType, id: string) => deploymentScopeKey(ORIGIN, 'DV', type, id)

function item(componentId: StudioComponentId, omwObjectName: string): UdoCatalogItem {
  const { udoType, udoSubtype } = findComponentDescriptor(componentId)
  return {
    componentId,
    udoType,
    udoSubtype,
    omwObjectName,
    name: `${omwObjectName} name`,
    description: '',
    productCode: '55',
    group: 'Shared',
    lifecycle: 'shared',
  }
}

function dep(
  direction: UdoDependencyRef['direction'],
  udoType: string,
  omwObjectName: string,
): UdoDependencyRef {
  return { direction, udoType, omwObjectName, name: `${omwObjectName} name` }
}

function coverage(
  scope: string,
  status: StudioReadCoverage['status'],
  skippedCount = 0,
): StudioReadCoverage {
  const diagnostic = status === 'ok' || status === 'empty' ? '' : `${scope} is ${status}`
  return { scope, status, skippedCount, diagnostic, provenance: 'live' }
}

type Trees = Partial<Record<StudioComponentId, readonly UdoCatalogItem[]>>

function catalogClient(
  trees: Trees,
  dependencies: Readonly<Record<string, readonly UdoDependencyRef[]>> = {},
): StudioReadClient {
  return {
    ...createOfflineStudioClient(),
    mode: 'live',
    endpoint: ORIGIN,
    environment: 'DV',
    listComponentTree: async (family) => trees[family] ?? [],
    getDependencies: async (type, id) => dependencies[`${type}/${id}`] ?? [],
  }
}

describe('whole-catalog search', () => {
  it('queries and returns all 19 Studio component families', async () => {
    const families = STUDIO_COMPONENTS.map((component) => component.id)
    const trees = Object.fromEntries(families.map((id) => [id, [item(id, `UDO_${id}`)]]))
    const client = catalogClient(trees)
    const list = vi.spyOn(client, 'listComponentTree')
    const items = await searchAcrossStudioCatalog(client, '')
    expect(families).toHaveLength(19)
    expect(items.map((found) => found.componentId)).toEqual(families)
    expect(list.mock.calls.map(([family]) => family)).toEqual(families)

    const covered = await searchAcrossStudioCatalogWithCoverage(client, '')
    expect(covered.items).toEqual(items)
    expect([...covered.familyCoverage.keys()]).toEqual(families)
    expect(covered.incompleteFamilies).toEqual([])
  })

  it('keeps UDOs that share an object name across types and drops a repeat within one type', async () => {
    const client = catalogClient({
      orchestration: [item('orchestration', 'SHARED')],
      form_request: [item('form_request', 'SHARED')],
      data_request: [item('data_request', 'SHARED')],
      whitelist: [item('whitelist', 'SHARED')],
    })
    const items = await searchAcrossStudioCatalog(client, 'shared')
    expect(items.map((found) => found.componentId)).toEqual([
      'orchestration',
      'form_request',
      'whitelist',
    ])
    expect((await searchAcrossStudioCatalogWithCoverage(client, 'shared')).items).toEqual(items)
  })

  it('reports each denied, malformed or failed family and keeps the readable items', async () => {
    const kept = item('cross_reference', 'XREF_1')
    const client: StudioReadClient = {
      ...catalogClient({}),
      async listComponentTreeWithCoverage(family) {
        if (family === 'connection') {
          return { items: [], coverage: coverage(family, 'denied') }
        }
        if (family === 'cross_reference') {
          return { items: [kept], coverage: coverage(family, 'malformed', 2) }
        }
        if (family === 'widget') {
          throw new Error('network down')
        }
        return { items: [], coverage: coverage(family, 'empty') }
      },
    }
    const found = await searchAcrossStudioCatalogWithCoverage(client, 'xref')
    expect(found.items).toEqual([kept])
    expect(found.incompleteFamilies).toEqual(['connection', 'cross_reference', 'widget'])
    expect(found.familyCoverage.get('connection')?.status).toBe('denied')
    expect(found.familyCoverage.get('cross_reference')).toEqual(
      coverage('cross_reference', 'malformed', 2),
    )
    expect(found.familyCoverage.get('widget')).toMatchObject({
      scope: 'widget',
      provenance: 'live',
    })
    expect(found.familyCoverage.get('widget')?.diagnostic).not.toBe('')
    expect(found.familyCoverage.get('rule')?.status).toBe('empty')
  })
})

describe('whole-catalog reverse dependency index', () => {
  const trees: Trees = {
    orchestration: [item('orchestration', 'A'), item('orchestration', 'B')],
    form_request: [item('form_request', 'X')],
    schedule: [item('schedule', 'S')],
  }

  it('finds every caller across the catalog from both dependency directions', async () => {
    const index = await buildCatalogReverseDependencyIndex(
      catalogClient(trees, {
        'ORCH/A': [dep('uses', 'SREQ', 'X'), dep('usedBy', 'SCHEDULE', 'S')],
        'SCHEDULE/S': [dep('uses', 'orch', 'A')],
        'SREQ/X': [dep('usedBy', 'ORCH', 'A'), dep('usedBy', 'NTF', 'HIDDEN')],
      }),
    )
    expect(index.getCallersOf({ udoType: 'SREQ', omwObjectName: 'X' })).toEqual([
      {
        scopeKey: key('ORCH', 'A'),
        componentId: 'orchestration',
        udoType: 'ORCH',
        omwObjectName: 'A',
        name: 'A name',
      },
      {
        scopeKey: key('NTF', 'HIDDEN'),
        componentId: 'notification',
        udoType: 'NTF',
        omwObjectName: 'HIDDEN',
        name: 'HIDDEN name',
      },
    ])
    const callersOfA = index.getCallersOf({ udoType: 'ORCH', omwObjectName: 'A' })
    expect(callersOfA.map((caller) => caller.scopeKey)).toEqual([key('SCHEDULE', 'S')])
    expect(index.getCallersOf({ udoType: 'SREQ', omwObjectName: 'A' })).toEqual([])
    expect(index.incompleteFamilies).toEqual([])
    expect(index.incompleteDependencies).toEqual([])
    expect(index.dependencyCoverage.size).toBe(4)
  })

  it('records every incomplete family and dependency read beside the callers it found', async () => {
    const base = catalogClient(trees)
    const index = await buildCatalogReverseDependencyIndex({
      ...base,
      async listComponentTreeWithCoverage(family) {
        const status = family === 'orchestration' ? 'truncated' : 'ok'
        return { items: trees[family] ?? [], coverage: coverage(family, status) }
      },
      async getDependenciesWithCoverage(type, id) {
        const scope = `${type}/${id}`
        if (id === 'B') {
          throw new Error('HTTP 403')
        }
        if (id === 'X') {
          return { items: [], coverage: coverage(scope, 'malformed', 1) }
        }
        const target = id === 'A' ? dep('uses', 'SREQ', 'X') : dep('uses', 'ORCH', 'A')
        return { items: [target], coverage: coverage(scope, 'ok') }
      },
    })
    const names = (udoType: StudioUdoType, omwObjectName: string) =>
      index.getCallersOf({ udoType, omwObjectName }).map((caller) => caller.omwObjectName)
    expect(names('SREQ', 'X')).toEqual(['A'])
    expect(names('ORCH', 'A')).toEqual(['S'])
    expect(index.incompleteFamilies).toEqual(['orchestration'])
    expect(index.familyCoverage.get('orchestration')?.status).toBe('truncated')
    expect(index.incompleteDependencies).toEqual([key('ORCH', 'B'), key('SREQ', 'X')])
    expect(index.dependencyCoverage.get(key('ORCH', 'B'))?.status).toBe('denied')
    expect(index.dependencyCoverage.get(key('SREQ', 'X'))?.skippedCount).toBe(1)
  })

  it('counts a dependency of an unknown type as skipped instead of dropping it silently', async () => {
    const index = await buildCatalogReverseDependencyIndex(
      catalogClient(trees, { 'ORCH/A': [dep('uses', 'MYSTERY', 'M'), dep('uses', 'SREQ', 'X')] }),
    )
    expect(index.getCallersOf({ udoType: 'SREQ', omwObjectName: 'X' })).toHaveLength(1)
    expect(index.incompleteDependencies).toEqual([key('ORCH', 'A')])
    expect(index.dependencyCoverage.get(key('ORCH', 'A'))).toMatchObject({
      status: 'malformed',
      skippedCount: 1,
      diagnostic: 'Studio listed a dependency with an unknown component type.',
    })
  })

  it('reads each UDO once and limits how many dependency reads run together', async () => {
    const many = Array.from({ length: 40 }, (_, i) => item('orchestration', `ORCH_${i}`))
    const client = catalogClient({ orchestration: many })
    let active = 0
    let peak = 0
    const getDependencies = vi.fn(async (type: StudioUdoType, id: string) => {
      active += 1
      peak = Math.max(peak, active)
      await new Promise((resolve) => setTimeout(resolve, 0))
      active -= 1
      return id === 'ORCH_0' ? [] : [dep('uses', type, 'ORCH_0')]
    })
    const index = await buildCatalogReverseDependencyIndex({ ...client, getDependencies })
    expect(getDependencies).toHaveBeenCalledTimes(40)
    expect(peak).toBeGreaterThan(1)
    expect(peak).toBeLessThanOrEqual(8)
    const callers = index.getCallersOf({ udoType: 'ORCH', omwObjectName: 'ORCH_0' })
    expect(callers.map((caller) => caller.omwObjectName)).toEqual(
      many.slice(1).map((entry) => entry.omwObjectName),
    )
  })
})
