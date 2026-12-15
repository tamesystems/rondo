import { describe, expect, it } from 'vite-plus/test'

import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { browseResponse, createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'

import { createStackHostController } from './host-controller.ts'
import { DEFAULT_STACK_CATALOG_CONFIG } from './jde-catalog.ts'
import type { StackSpec } from './spec.ts'
import { generateEd25519SigningKeyPair, signStackSpecEd25519 } from './spec-signing.ts'

function makeSpec(id: string, title: string): StackSpec {
  return {
    version: 1,
    meta: { id, title, targets: ['e1', 'android', 'ignition'] },
    orchestrations: {
      load: {
        name: 'ORCH_LOAD_ROW',
        label: 'Load row',
        mode: 'query',
        inputFormat: 'inputs',
      },
    },
    resources: {
      startup: { binding: 'load' },
    },
    initialState: {},
    initialCard: 'main',
    cards: [{ id: 'main', title: 'Main', blocks: [] }],
  }
}

const STACK_A = makeSpec('stack-a', 'Stack A')
const STACK_B = makeSpec('stack-b', 'Stack B')

interface CatalogFixtureEntry {
  readonly id: string
  readonly title: string
  readonly moKey: string
  readonly version?: string
}

function createCatalogBackend(
  entries: readonly CatalogFixtureEntry[],
  payloads: Record<string, unknown>,
) {
  const fake = createFakeOrchestrationClient((call) => {
    if (call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.userRolesOrchestration) {
      return browseResponse(DEFAULT_STACK_CATALOG_CONFIG.userRolesForm, [{ F95921_FRROLE: '*ALL' }])
    }
    if (call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.stackListOrchestration) {
      return browseResponse(
        DEFAULT_STACK_CATALOG_CONFIG.stackListForm,
        entries.map((entry) => ({
          F55STACKS_KY: entry.id,
          F55STACKS_DL01: entry.title,
          F55STACKS_CAT: 'Operations',
          F55STACKS_OBNM: entry.moKey,
          F55STACKS_MODE: 'QUERY',
          ...(entry.version !== undefined ? { F55STACKS_VER: entry.version } : {}),
        })),
      )
    }
    if (call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.stackSpecOrchestration) {
      const payload = call.payload as {
        readonly inputs?: readonly { name: string; value: string }[]
      }
      const moKey = payload.inputs?.find((input) => input.name === 'NAME')?.value ?? ''
      return { text: JSON.stringify(payloads[moKey] ?? {}) }
    }
    return { jde__status: 'SUCCESS' }
  })
  return fake
}

function nonCatalogCalls(calls: readonly { readonly orchestration: string }[]): string[] {
  return calls
    .map((call) => call.orchestration)
    .filter(
      (name) =>
        name !== DEFAULT_STACK_CATALOG_CONFIG.userRolesOrchestration &&
        name !== DEFAULT_STACK_CATALOG_CONFIG.stackListOrchestration &&
        name !== DEFAULT_STACK_CATALOG_CONFIG.stackSpecOrchestration,
    )
}

describe('R9 item 17: catalog entry identity is verified before opening a Stack', () => {
  it('refuses a catalog entry for stack-a that serves a validly signed stack-b with zero JDE dispatch', async () => {
    const keys = generateEd25519SigningKeyPair()
    const keyId = 'pd-key-2026'
    const signedB = signStackSpecEd25519(STACK_B, {
      privateKeyHex: keys.privateKeyHex,
      keyId,
      version: '1.0.0',
      environment: 'JPD920',
    })
    const backend = createCatalogBackend(
      [{ id: 'stack-a', title: 'Stack A', moKey: 'MO-A', version: '1.0.0' }],
      { 'MO-A': signedB },
    )
    const e1: EnterpriseOne = {
      user: { userId: 'PD_OP', environment: 'JPD920', role: '*ALL' },
      client: backend.client,
    }
    const host = createStackHostController({
      mode: 'catalog',
      enterpriseOne: e1,
      verifyOptions: { publicKeys: { [keyId]: keys.publicKeyHex } },
    })

    const catalog = await host.loadCatalog()
    expect(catalog.map((entry) => entry.id)).toEqual(['stack-a'])
    const opened = await host.openStack('stack-a')
    const snapshot = host.getSnapshot()

    expect(opened).toBeUndefined()
    expect(snapshot.phase).toBe('error')
    expect(snapshot.activeSpec).toBeUndefined()
    expect(snapshot.error).toContain('Catalog entry "stack-a"')
    expect(snapshot.error).toContain('Stack "stack-b"')
    expect(snapshot.error).toMatch(/refused/i)
    expect(nonCatalogCalls(backend.calls)).toEqual([])
  })

  it('refuses a catalog entry whose version differs from the verified signed envelope version', async () => {
    const keys = generateEd25519SigningKeyPair()
    const keyId = 'pd-key-2026'
    const signedA = signStackSpecEd25519(STACK_A, {
      privateKeyHex: keys.privateKeyHex,
      keyId,
      version: '2.0.0',
      environment: 'JPD920',
    })
    const backend = createCatalogBackend(
      [{ id: 'stack-a', title: 'Stack A', moKey: 'MO-A', version: '1.0.0' }],
      { 'MO-A': signedA },
    )
    const e1: EnterpriseOne = {
      user: { userId: 'PD_OP', environment: 'JPD920', role: '*ALL' },
      client: backend.client,
    }
    const host = createStackHostController({
      mode: 'catalog',
      enterpriseOne: e1,
      verifyOptions: { publicKeys: { [keyId]: keys.publicKeyHex } },
    })

    await host.loadCatalog()
    const opened = await host.openStack('stack-a')
    const snapshot = host.getSnapshot()

    expect(opened).toBeUndefined()
    expect(snapshot.phase).toBe('error')
    expect(snapshot.activeSpec).toBeUndefined()
    expect(snapshot.error).toContain('Catalog entry "stack-a" version "1.0.0"')
    expect(snapshot.error).toContain('"2.0.0"')
    expect(snapshot.error).toMatch(/refused/i)
    expect(nonCatalogCalls(backend.calls)).toEqual([])
  })

  it('opens a matching catalog entry normally (negative control)', async () => {
    const keys = generateEd25519SigningKeyPair()
    const keyId = 'pd-key-2026'
    const signedA = signStackSpecEd25519(STACK_A, {
      privateKeyHex: keys.privateKeyHex,
      keyId,
      version: '1.0.0',
      environment: 'JPD920',
    })
    const backend = createCatalogBackend(
      [{ id: 'stack-a', title: 'Stack A', moKey: 'MO-A', version: '1.0.0' }],
      { 'MO-A': signedA },
    )
    const e1: EnterpriseOne = {
      user: { userId: 'PD_OP', environment: 'JPD920', role: '*ALL' },
      client: backend.client,
    }
    const host = createStackHostController({
      mode: 'catalog',
      enterpriseOne: e1,
      verifyOptions: { publicKeys: { [keyId]: keys.publicKeyHex } },
    })

    await host.loadCatalog()
    const entry = host.getSnapshot().catalog[0]
    if (entry === undefined) {
      throw new Error('Expected a catalog entry')
    }
    const opened = await host.openStack(entry)
    const snapshot = host.getSnapshot()

    expect(opened?.meta.id).toBe('stack-a')
    expect(snapshot.phase).toBe('runningSpec')
    expect(snapshot.activeSpec?.meta.id).toBe('stack-a')
    expect(snapshot.error).toBeUndefined()
    expect(nonCatalogCalls(backend.calls)).toEqual([])
  })
})
