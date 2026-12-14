import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { browseResponse } from '@tamesystems/rondo-host/testing'
import { describe, expect, it } from 'vite-plus/test'

import { createStackHostController, isStackEntitled } from './host-controller.ts'
import { DEFAULT_STACK_CATALOG_CONFIG } from './jde-catalog.ts'
import type { StackSpec } from './spec.ts'

function makeSpec(id: string, requiredEntitlements?: readonly string[]): StackSpec {
  return {
    version: 1,
    meta: {
      id,
      title: `Stack ${id}`,
      ...(requiredEntitlements !== undefined ? { requiredEntitlements } : {}),
    },
    orchestrations: {},
    initialState: {},
    initialCard: 'main',
    cards: [{ id: 'main', title: 'Main', blocks: [] }],
  }
}

describe('Wave 3-Pre (S3.1): StackHostController lifecycle, warnings, epoch fencing & operatingContext', () => {
  it('preserves catalogWarnings, invalidates in-flight opens on 444, preserves same-scope reauth, and fences cross-user reauth', async () => {
    let resolveSlowSpec: ((value: unknown) => void) | undefined
    const slowSpec = makeSpec('slow-stack')

    const e1A: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920', role: '*ALL' },
      client: {
        async invoke(name, payload) {
          if (name === DEFAULT_STACK_CATALOG_CONFIG.userRolesOrchestration) {
            return browseResponse(DEFAULT_STACK_CATALOG_CONFIG.userRolesForm, [
              { F95921_FRROLE: 'BUYER' },
              { F95921_FRROLE: 'BROKEN_ROLE' },
            ])
          }
          if (name === DEFAULT_STACK_CATALOG_CONFIG.stackListOrchestration) {
            if (JSON.stringify(payload).includes('BROKEN_ROLE')) {
              throw new Error('Role BROKEN_ROLE catalog unavailable')
            }
            return browseResponse(DEFAULT_STACK_CATALOG_CONFIG.stackListForm, [
              {
                F55STACKS_KY: 'slow-stack',
                F55STACKS_DL01: 'Slow',
                F55STACKS_OBNM: 'MO-SLOW',
              },
              {
                F55STACKS_KY: 'fast-stack',
                F55STACKS_DL01: 'Fast',
                F55STACKS_OBNM: 'MO-FAST',
              },
            ])
          }
          return new Promise((resolve) => {
            resolveSlowSpec = resolve
          })
        },
      },
    }

    const ctrl = createStackHostController({
      mode: 'catalog',
      enterpriseOne: e1A,
      operatingContext: {
        branchPlant: '00030',
        authorizedBranches: [
          { code: '00030', label: 'East DC' },
          { code: '00040', label: 'West DC' },
        ],
        entitlements: ['RECEIVING'],
      },
    })

    await ctrl.loadCatalog()
    expect(ctrl.getSnapshot().catalog).toHaveLength(2)
    expect(ctrl.getSnapshot().catalogWarnings).toHaveLength(1)
    expect(ctrl.getSnapshot().catalogWarnings[0]).toContain('BROKEN_ROLE')

    // Start opening slow-stack, then fire HTTP 444 BEFORE it resolves -> requestEpoch invalidates stale reply!
    const pendingOpen = ctrl.openStack('slow-stack')
    ctrl.notifySessionExpired('Session timed out')
    expect(ctrl.getSnapshot().phase).toBe('reauthRequired')
    expect(ctrl.getSnapshot().catalogWarnings).toHaveLength(1)

    resolveSlowSpec?.({ text: JSON.stringify(slowSpec) })
    const ignored = await pendingOpen
    expect(ignored).toBeUndefined()
    expect(ctrl.getSnapshot().phase).toBe('reauthRequired')
    expect(ctrl.getSnapshot().activeSpec).toBeUndefined()

    // Same-user reauth restores cleanly; open fast-stack with immediate reply.
    const fastSpec = makeSpec('fast-stack', ['RECEIVING'])
    const e1ARenewed: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920', role: '*ALL' },
      client: {
        async invoke() {
          return { text: JSON.stringify(fastSpec) }
        },
      },
    }
    ctrl.completeReauth(e1ARenewed)
    const opened = await ctrl.openStack('fast-stack')
    expect(opened?.meta.id).toBe('fast-stack')
    expect(ctrl.getSnapshot().phase).toBe('runningSpec')
    expect(ctrl.getSnapshot().catalogWarnings).toHaveLength(1)

    // Same-scope 444 reauth preserves activeSpec & scopeEpoch!
    const epochBefore = ctrl.getSnapshot().scopeEpoch
    ctrl.notifySessionExpired()
    ctrl.completeReauth(e1ARenewed)
    expect(ctrl.getSnapshot().phase).toBe('runningSpec')
    expect(ctrl.getSnapshot().activeSpec?.meta.id).toBe('fast-stack')
    expect(ctrl.getSnapshot().scopeEpoch).toBe(epochBefore)

    // Cross-user reauth fences and clears previous user's activeSpec & increments scopeEpoch!
    const e1B: EnterpriseOne = {
      user: { userId: 'OP2', environment: 'JDV920', role: '*ALL' },
      client: e1ARenewed.client,
    }
    ctrl.notifySessionExpired()
    ctrl.completeReauth(e1B)
    expect(ctrl.getSnapshot().activeSpec).toBeUndefined()
    expect(ctrl.getSnapshot().catalog).toEqual([])
    expect(ctrl.getSnapshot().scopeEpoch).toBe(epochBefore + 1)

    // switchBranchPlant preserves leading zeros and rejects unauthorized branches.
    expect(ctrl.switchBranchPlant('00040')).toBe(true)
    expect(ctrl.getSnapshot().operatingContext.branchPlant).toBe('00040')
    expect(ctrl.switchBranchPlant('99999')).toBe(false)
    expect(ctrl.getSnapshot().operatingContext.branchPlant).toBe('00040')
  })

  it('enforces requiredEntitlements fail-closed at launcher entry', async () => {
    expect(isStackEntitled(['PICK_PACK'], { entitlements: ['RECEIVING'] })).toBe(false)
    expect(isStackEntitled(['PICK_PACK'], { entitlements: ['pick_pack'] })).toBe(true)
    expect(isStackEntitled(undefined, {})).toBe(true)

    const restrictedSpec = makeSpec('restricted', ['ADMIN_APPROVE'])
    const ctrl = createStackHostController({
      mode: 'baked',
      enterpriseOne: {
        user: { userId: 'OP1', environment: 'JDV920' },
        client: {
          async invoke() {
            return {}
          },
        },
      },
      bakedSpec: restrictedSpec,
      operatingContext: { entitlements: ['RECEIVING'] },
    })

    expect(ctrl.getSnapshot().phase).toBe('error')
    expect(ctrl.getSnapshot().activeSpec).toBeUndefined()
    expect(ctrl.getSnapshot().error).toContain('Access denied')
  })
})
