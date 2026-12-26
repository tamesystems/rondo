import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import {
  buildStackTrustManifest,
  DATA_SERVICE,
  parseStackTrustManifest,
  stringifyStackTrustManifest,
  trustManifestToVerifyOptions,
  type EnterpriseOne,
} from '@tamesystems/rondo-host'
import { browseResponse } from '@tamesystems/rondo-host/testing'
import { describe, expect, it, vi } from 'vite-plus/test'

import {
  createStackHostController,
  DEFAULT_STACK_CATALOG_CONFIG,
  generateEd25519SigningKeyPair,
  loadJdeUserEntitlements,
  signStackSpecEd25519,
  StackSession,
  verifySignedStackEnvelope,
  type StackRuntimeEnv,
  type StackSpec,
} from './core.ts'

function makeEnv(): StackRuntimeEnv {
  return {
    ownerId: 'gc3-2-tab',
    effectMode: 'live',
    now: () => 1_700_000_000_000,
    locks: () => undefined,
    storage: () => undefined,
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (handle) => globalThis.clearTimeout(handle),
    journalStore: createMemoryJournalStore({ durability: 'strict' }),
  }
}

const ENTITLED_SPEC: StackSpec = {
  version: 1,
  meta: {
    id: 'gc3-2-entitled',
    title: 'Receiving Console',
    requiredEntitlements: ['P4312', 'WHSE_RECV'],
  },
  initialCard: 'main',
  initialState: { rows: [] },
  orchestrations: {
    loadOrders: { name: 'ORCH_LOAD_PO', label: 'Load POs', mode: 'query', inputFormat: 'inputs' },
    postReceipt: {
      name: 'ORCH_POST_RECEIPT',
      label: 'Post Receipt',
      mode: 'mutation',
      inputFormat: 'inputs',
    },
  },
  resources: {
    openPos: { binding: 'loadOrders', targetStateKey: 'rows' },
  },
  cards: [{ id: 'main', title: 'Main', blocks: [] }],
}

describe('GC-3.2: JDE F00950/role entitlements before queries & mutations + trust key lifecycle', () => {
  it('blocks BOTH query calls and reactive resources before dispatch when operator lacks requiredEntitlements', async () => {
    const invokeSpy = vi.fn(async () => ({ jde__status: 'SUCCESS', rows: [{ po: '100' }] }))
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JPD920', role: 'VIEW_ONLY' },
      client: { invoke: invokeSpy },
    }
    const session = new StackSession(() => {}, makeEnv())
    session.setOperatingContext({ entitlements: ['VIEW_ONLY'] })
    session.sync(ENTITLED_SPEC, e1)
    session.startCurrentCard()
    await new Promise((r) => setTimeout(r, 20))

    // Reactive resource did not send any JDE query
    expect(invokeSpy).toHaveBeenCalledTimes(0)

    // Explicit query action is blocked before dispatch
    const queryResult = await session.runActions([
      { type: 'callOrchestration', binding: 'loadOrders', inputs: {}, targetStateKey: 'rows' },
    ])
    expect(queryResult).toBe('halted')
    expect(invokeSpy).toHaveBeenCalledTimes(0)
    expect(session.snapshot.notice?.status).toBe('failure')
    expect(session.snapshot.notice?.guidance).toMatch(/P4312|WHSE_RECV/i)

    // Granting F00950 entitlement P4312 allows the query to run
    session.setOperatingContext({ entitlements: ['P4312'] })
    const allowedResult = await session.runActions([
      { type: 'callOrchestration', binding: 'loadOrders', inputs: {}, targetStateKey: 'rows' },
    ])
    expect(allowedResult).toBe('completed')
    expect(invokeSpy).toHaveBeenCalledTimes(1)
    session.dispose()
  })

  it('loads F95921 roles and F00950 object security grants and hydrates host controller entitlements', async () => {
    const client: EnterpriseOne['client'] = {
      async invoke(name) {
        if (name === DEFAULT_STACK_CATALOG_CONFIG.userRolesOrchestration) {
          return browseResponse(DEFAULT_STACK_CATALOG_CONFIG.userRolesForm, [
            { F95921_FRROLE: 'WHSE_RECV' },
          ])
        }
        if (name === DEFAULT_STACK_CATALOG_CONFIG.stackListOrchestration) {
          return browseResponse(DEFAULT_STACK_CATALOG_CONFIG.stackListForm, [])
        }
        return { jde__status: 'SUCCESS' }
      },
      async callAISService(service) {
        if (service === DATA_SERVICE) {
          return {
            ServiceRequest1: {
              fs_DATABROWSE_F00950: {
                data: {
                  gridData: {
                    rowset: [
                      { F00950_FSOBNM: 'P4312', F00950_FSRUN: 'Y' },
                      { F00950_FSOBNM: 'P4114', F00950_FSRUN: 'N' },
                    ],
                  },
                },
              },
            },
          }
        }
        return {}
      },
    }

    const sourced = await loadJdeUserEntitlements(client, 'OP1', { includeF00950: true })
    expect(sourced).toContain('WHSE_RECV')
    expect(sourced).toContain('P4312')
    expect(sourced).not.toContain('P4114')

    const host = createStackHostController({
      mode: 'catalog',
      enterpriseOne: { user: { userId: 'OP1', environment: 'JDV920' }, client },
    })
    await host.loadCatalog()
    expect(host.getSnapshot().operatingContext.entitlements).toContain('WHSE_RECV')
  })

  it('enforces trust manifest keyNotAfter expiry and revokedKeyIds fail-closed during signature verification', async () => {
    const keys = generateEd25519SigningKeyPair()
    const signed = signStackSpecEd25519(ENTITLED_SPEC, {
      privateKeyHex: keys.privateKeyHex,
      keyId: 'prod-2026',
      version: '1.0.0',
      environment: 'JPD920',
    })

    const built = buildStackTrustManifest({
      publicKeys: { 'prod-2026': keys.publicKeyHex },
      allowedEnvironments: ['JPD920'],
      keyNotAfter: { 'prod-2026': '2026-12-31T23:59:59Z' },
    })
    expect(built.ok).toBe(true)
    if (!built.ok) {
      return
    }
    const roundTripped = parseStackTrustManifest(stringifyStackTrustManifest(built.manifest))
    expect(roundTripped.ok).toBe(true)

    const verifyOpts = trustManifestToVerifyOptions(built.manifest)
    // Before expiry -> accepted
    const valid = await verifySignedStackEnvelope(signed, {
      ...verifyOpts,
      environment: 'JPD920',
      now: () => Date.parse('2026-12-26T12:00:00Z'),
    })
    expect(valid.ok).toBe(true)

    // After expiry -> refused fail-closed
    const expired = await verifySignedStackEnvelope(signed, {
      ...verifyOpts,
      environment: 'JPD920',
      now: () => Date.parse('2027-01-01T00:00:00Z'),
    })
    expect(expired.ok).toBe(false)
    if (!expired.ok) {
      expect(expired.error).toMatch(/expired/i)
    }

    // Revoked key -> refused immediately even before expiry
    const revoked = await verifySignedStackEnvelope(signed, {
      ...verifyOpts,
      revokedKeyIds: ['prod-2026'],
      environment: 'JPD920',
      now: () => Date.parse('2026-12-26T12:00:00Z'),
    })
    expect(revoked.ok).toBe(false)
    if (!revoked.ok) {
      expect(revoked.error).toMatch(/revoked/i)
    }
  })
})
