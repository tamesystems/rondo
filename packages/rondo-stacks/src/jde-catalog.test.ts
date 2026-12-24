import { describe, expect, it } from 'vite-plus/test'

import { browseResponse, createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'

import {
  DEFAULT_STACK_CATALOG_CONFIG,
  HELD_ORDERS_STACK,
  loadJdeStackCatalog,
  loadJdeStackSpec,
} from './core.ts'

describe('JDE Media Object Stack catalog loader (Mode A)', () => {
  it('loads roles, deduplicates and sorts role stacks, and tolerates a partial role failure', async () => {
    const { client } = createFakeOrchestrationClient((call) => {
      if (call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.userRolesOrchestration) {
        return browseResponse(DEFAULT_STACK_CATALOG_CONFIG.userRolesForm, [
          { F95921_FRROLE: 'BUYER' },
          { F95921_FRROLE: 'BROKEN_ROLE' },
        ])
      }
      if (call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.stackListOrchestration) {
        const text = JSON.stringify(call.payload)
        if (text.includes('BROKEN_ROLE')) {
          throw new Error('Role table offline')
        }
        return browseResponse(DEFAULT_STACK_CATALOG_CONFIG.stackListForm, [
          {
            F55STACKS_KY: 'held-orders',
            F55STACKS_DL01: 'Sales Order Hold Release',
            F55STACKS_DESC: 'Release credit and margin holds',
            F55STACKS_CAT: 'Order Management',
            F55STACKS_OBNM: 'STACK|HELD_ORDERS',
            F55STACKS_MODE: 'MUTATION',
            F55STACKS_OBJ: 'P4210 · Reads F4201 · Writes F4211',
          },
          {
            F55STACKS_KY: 'ab-inquiry',
            F55STACKS_DL01: 'Address Book Lookup',
            F55STACKS_CAT: 'Master Data',
            F55STACKS_OBNM: 'STACK|AB_LOOKUP',
            F55STACKS_MODE: 'QUERY',
          },
        ])
      }
      return {}
    })

    const result = await loadJdeStackCatalog(client, 'JDOE')
    expect(result.stacks.map((s) => s.id)).toEqual(['ab-inquiry', 'held-orders'])
    expect(result.stacks[0]?.mutating).toBe(false)
    expect(result.stacks[0]?.touches).toBeUndefined()
    expect(result.stacks[1]?.mutating).toBe(true)
    expect(result.stacks[1]?.touches).toBe('P4210 · Reads F4201 · Writes F4211')
    expect(result.warnings).toHaveLength(1)
    expect(result.warnings[0]).toContain('BROKEN_ROLE')
  })

  it('parses and preflight-checks StackSpec JSON loaded from Media Object GetText', async () => {
    const { client } = createFakeOrchestrationClient((call) => {
      if (call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.stackSpecOrchestration) {
        return { text: JSON.stringify(HELD_ORDERS_STACK) }
      }
      return {}
    })
    const loaded = await loadJdeStackSpec(client, 'STACK|HELD_ORDERS', undefined, {
      environment: 'JDV920',
    })
    expect(loaded.meta.id).toBe(HELD_ORDERS_STACK.meta.id)
  })

  it('refuses invalid or unsafe Stack definitions from EnterpriseOne', async () => {
    const { client } = createFakeOrchestrationClient(() => ({ text: '{bad json' }))
    await expect(loadJdeStackSpec(client, 'STACK|BAD')).rejects.toThrow(/not valid JSON/)
  })

  it('falls back to the signed-in host role when F95921 returns no roles', async () => {
    const { client } = createFakeOrchestrationClient((call) => {
      if (call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.userRolesOrchestration) {
        return browseResponse(DEFAULT_STACK_CATALOG_CONFIG.userRolesForm, [])
      }
      if (call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.stackListOrchestration) {
        return browseResponse(DEFAULT_STACK_CATALOG_CONFIG.stackListForm, [
          {
            F55STACKS_KY: 'role-fallback-stack',
            F55STACKS_DL01: 'Fallback Role Stack',
            F55STACKS_CAT: 'Sales',
            F55STACKS_OBNM: 'STACK|FALLBACK',
            F55STACKS_MODE: 'QUERY',
          },
        ])
      }
      return {}
    })
    const result = await loadJdeStackCatalog(client, 'JDOE', undefined, 'SALES_MGR')
    expect(result.stacks.map((s) => s.id)).toEqual(['role-fallback-stack'])
  })
})
