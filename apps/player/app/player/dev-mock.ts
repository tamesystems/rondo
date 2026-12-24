import type { EnterpriseOne } from '@tamesystems/rondo-host'
import {
  ADDRESS_BOOK_STACK,
  DEFAULT_STACK_CATALOG_CONFIG,
  HELD_ORDERS_STACK,
} from '@tamesystems/rondo-stacks/core'

// Offline EnterpriseOne mock for `apps/player` during `vp dev`: simulates the 3 Mode A
// catalog/Media Object orchestrations plus the sample business orchestrations.

const MOCK_HELD_ORDERS = [
  {
    F4201_DOCO: '240118',
    F4201_DCTO: 'SO',
    F4201_AN8: '4242',
    F4201_MCU: '00030',
    F4201_HOLD: 'C1',
    F4201_OTOT: '14850.00',
  },
  {
    F4201_DOCO: '240145',
    F4201_DCTO: 'SO',
    F4201_AN8: '5180',
    F4201_MCU: '00030',
    F4201_HOLD: 'M1',
    F4201_OTOT: '8420.50',
  },
]

function browse(form: string, rowset: unknown[]) {
  return { ServiceRequest1: { [form]: { data: { gridData: { rowset } } } } }
}

function mockCatalogInvoke(orchestration: string, payload: unknown): unknown {
  const cfg = DEFAULT_STACK_CATALOG_CONFIG
  if (orchestration === cfg.userRolesOrchestration) {
    return browse(cfg.userRolesForm, [{ F95921_FRROLE: 'BUYER' }])
  }
  if (orchestration === cfg.stackListOrchestration) {
    return browse(cfg.stackListForm, [
      {
        F55STACKS_KY: HELD_ORDERS_STACK.meta.id,
        F55STACKS_DL01: HELD_ORDERS_STACK.meta.title,
        F55STACKS_DESC: HELD_ORDERS_STACK.meta.subtitle ?? '',
        F55STACKS_CAT: 'Order Management',
        F55STACKS_OBNM: 'STACK|HELD_ORDERS',
        F55STACKS_MODE: 'MUTATION',
        F55STACKS_OBJ: 'P4210 · Reads F4201 · Writes F4201, F4211',
      },
      {
        F55STACKS_KY: ADDRESS_BOOK_STACK.meta.id,
        F55STACKS_DL01: ADDRESS_BOOK_STACK.meta.title,
        F55STACKS_DESC: ADDRESS_BOOK_STACK.meta.subtitle ?? '',
        F55STACKS_CAT: 'Master Data',
        F55STACKS_OBNM: 'STACK|ADDRESS_BOOK',
        F55STACKS_MODE: 'MUTATION',
        F55STACKS_OBJ: 'P01012 · Writes F0101',
      },
    ])
  }
  if (orchestration === cfg.stackSpecOrchestration) {
    const serialized = JSON.stringify(payload ?? {})
    const spec = serialized.includes('ADDRESS_BOOK') ? ADDRESS_BOOK_STACK : HELD_ORDERS_STACK
    return { text: JSON.stringify(spec) }
  }
  if (orchestration === 'DEMO_ORCH_HELD_ORDERS_GET') {
    return browse('fs_DATABROWSE_F4201', MOCK_HELD_ORDERS)
  }
  if (orchestration === 'DEMO_ORCH_RELEASE_HOLD') {
    return { jde__status: 'SUCCESS', jde__simpleMessage: 'Hold released in EnterpriseOne.' }
  }
  if (orchestration === 'DEMO_ORCH_ADDRESSBOOKUPDATE') {
    return { jde__status: 'SUCCESS', jde__simpleMessage: 'Address Book record updated.' }
  }
  return { jde__status: 'SUCCESS' }
}

export function createOfflinePlayerHost(userId = 'DEV_OPERATOR'): EnterpriseOne {
  return {
    user: { userId, userName: `${userId} (Offline Mock)`, environment: 'JDV920' },
    client: {
      async invoke(orchestration, payload) {
        return mockCatalogInvoke(orchestration, payload)
      },
      async callAISService(service, payload) {
        if (service.includes('dataservice')) {
          const target =
            typeof payload === 'object' &&
            payload !== null &&
            typeof (payload as { targetName?: unknown }).targetName === 'string'
              ? (payload as { targetName: string }).targetName.toUpperCase()
              : 'F4201'
          return browse(`fs_DATABROWSE_${target}`, MOCK_HELD_ORDERS)
        }
        return { jde__status: 'SUCCESS' }
      },
    },
  }
}
