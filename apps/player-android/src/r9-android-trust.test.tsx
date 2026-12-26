/** @jsxImportSource react */
import { act } from 'react'
import { createRoot, type Root, type TestInstance } from 'test-renderer'
import { describe, expect, it } from 'vite-plus/test'

import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { browseResponse, createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import {
  DEFAULT_STACK_CATALOG_CONFIG,
  generateEd25519SigningKeyPair,
  signStackSpecEd25519,
  type StackRuntimeEnv,
  type StackSpec,
} from '@tamesystems/rondo-stacks/core'

import { AndroidPlayerApp } from './App.tsx'
import { loadAndroidJdeCatalog } from './catalog.ts'
import { parseAndroidManagedConfig, type AndroidManagedConfig } from './config/mdm-config.ts'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function buildCatalogSpec(id: string, title: string): StackSpec {
  return {
    version: 1,
    meta: { id, title, targets: ['android'] },
    initialCard: 'main',
    initialState: {},
    orchestrations: {},
    cards: [{ id: 'main', title: 'Main', blocks: [] }],
  }
}

function readInputValues(call: { readonly payload?: unknown }): Readonly<Record<string, string>> {
  const payload = call.payload as { readonly inputs?: readonly { name: string; value: string }[] }
  const inputs = payload.inputs ?? []
  return Object.fromEntries(inputs.map((input) => [input.name, input.value]))
}

function createCatalogBackend(
  stacks: readonly StackSpec[],
  mediaObjectText: Readonly<Record<string, string>>,
) {
  const fake = createFakeOrchestrationClient((call) => {
    const byName = readInputValues(call)
    if (call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.stackSpecOrchestration) {
      return { text: mediaObjectText[byName['NAME'] ?? ''] ?? '' }
    }
    if (call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.userRolesOrchestration) {
      return browseResponse(DEFAULT_STACK_CATALOG_CONFIG.userRolesForm, [{ F95921_FRROLE: '*ALL' }])
    }
    if (call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.stackListOrchestration) {
      return browseResponse(
        DEFAULT_STACK_CATALOG_CONFIG.stackListForm,
        stacks.map((spec) => ({
          F55STACKS_KY: spec.meta.id,
          F55STACKS_DL01: spec.meta.title,
          F55STACKS_CAT: 'Operations',
          F55STACKS_OBNM: spec.meta.id,
          F55STACKS_MODE: 'QUERY',
          F55STACKS_VER: '1.0.0',
        })),
      )
    }
    return {}
  })
  return fake
}

function createMemoryRuntimeEnv(): StackRuntimeEnv {
  const map = new Map<string, string>()
  return {
    effectMode: 'live',
    ownerId: 'device-trust-test',
    now: () => Date.now(),
    locks: () => undefined,
    storage: () => ({
      getItem: async (key) => map.get(key) ?? null,
      setItem: async (key, value) => {
        map.set(key, value)
      },
      removeItem: async (key) => {
        map.delete(key)
      },
    }),
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (handle) => globalThis.clearTimeout(handle),
  }
}

function findByTestId(root: Root, testID: string): TestInstance {
  const found = root.container.queryAll((node) => node.props.testID === testID)[0]
  if (found === undefined) {
    throw new Error(`testID "${testID}" not found`)
  }
  return found
}

function collectText(root: Root): string {
  const out: string[] = []
  const visit = (node: unknown): void => {
    if (typeof node === 'string' || typeof node === 'number') {
      out.push(String(node))
      return
    }
    if (Array.isArray(node)) {
      for (const item of node) {
        visit(item)
      }
      return
    }
    if (node !== null && typeof node === 'object' && 'children' in node) {
      visit((node as { children?: unknown }).children)
    }
  }
  visit(root.container.toJSON())
  return out.join(' ')
}

async function flush(turns = 12): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
}

async function renderApp(
  e1: EnterpriseOne,
  options?: {
    readonly managedConfig?: Partial<AndroidManagedConfig>
    readonly appExtra?: unknown
  },
): Promise<Root> {
  const root = createRoot({ textComponentTypes: ['Text'] })
  await act(async () => {
    root.render(
      <AndroidPlayerApp
        appExtra={options?.appExtra}
        feedback={{ notify: () => {} }}
        initialEnterpriseOne={e1}
        managedConfig={options?.managedConfig}
        runtimeEnv={createMemoryRuntimeEnv()}
      />,
    )
  })
  await flush()
  return root
}

describe('R9 Android production trust pins (M6)', () => {
  it('opens a PD stack signed by the embedded pinned key and refuses one signed by another key', async () => {
    const pinnedKeys = generateEd25519SigningKeyPair()
    const otherKeys = generateEd25519SigningKeyPair()
    const keyId = 'pd-key-2026'
    const manifest = {
      version: 1 as const,
      publicKeys: { [keyId]: pinnedKeys.publicKeyHex },
      allowedEnvironments: ['JPD920'],
    }
    const goodSpec = buildCatalogSpec('good-pd-stack', 'Good PD Stack')
    const badSpec = buildCatalogSpec('bad-pd-stack', 'Bad PD Stack')
    const goodEnvelope = signStackSpecEd25519(goodSpec, {
      privateKeyHex: pinnedKeys.privateKeyHex,
      keyId,
      version: '1.0.0',
      environment: 'JPD920',
    })
    const badEnvelope = signStackSpecEd25519(badSpec, {
      privateKeyHex: otherKeys.privateKeyHex,
      keyId,
      version: '1.0.0',
      environment: 'JPD920',
    })
    const backend = createCatalogBackend([goodSpec, badSpec], {
      [goodSpec.meta.id]: JSON.stringify(goodEnvelope),
      [badSpec.meta.id]: JSON.stringify(badEnvelope),
    })
    const e1: EnterpriseOne = {
      user: { userId: 'PD_OP', environment: 'JPD920', role: '*ALL' },
      client: backend.client,
    }

    const root = await renderApp(e1, { managedConfig: { trustManifest: manifest } })
    expect(findByTestId(root, 'launcher-app-good-pd-stack')).toBeDefined()
    expect(
      root.container.queryAll((node) => node.props.testID === 'launcher-app-bad-pd-stack'),
    ).toHaveLength(0)
    expect(collectText(root)).toContain('Ed25519 signature verification failed')

    const openButton = findByTestId(root, 'launcher-app-good-pd-stack').queryAll(
      (node) => typeof node.props.onPress === 'function',
    )[0]
    expect(openButton).toBeDefined()
    await act(async () => {
      openButton?.props.onPress?.()
    })
    await flush()
    expect(findByTestId(root, 'native-stack-good-pd-stack')).toBeDefined()
    act(() => root.unmount())
  })

  it('refuses catalog stacks in PD with an explanation when no manifest is embedded', async () => {
    const spec = buildCatalogSpec('unsigned-pd-stack', 'Unsigned PD Stack')
    const backend = createCatalogBackend([spec], {
      [spec.meta.id]: JSON.stringify(spec),
    })
    const e1: EnterpriseOne = {
      user: { userId: 'PD_OP', environment: 'JPD920', role: '*ALL' },
      client: backend.client,
    }

    const root = await renderApp(e1)
    const text = collectText(root)
    expect(text).toContain('trust manifest is missing')
    expect(text).toContain('JPD920')
    expect(text).not.toContain('Unsigned PD Stack')
    expect(findByTestId(root, 'catalog-trust-error')).toBeDefined()
    expect(backend.calls).toHaveLength(0)
    act(() => root.unmount())
  })

  it('reads the manifest embedded in Expo app extra and MDM managed configuration', async () => {
    const keys = generateEd25519SigningKeyPair()
    const keyId = 'pd-key-2026'
    const manifest = {
      version: 1 as const,
      publicKeys: { [keyId]: keys.publicKeyHex },
      allowedEnvironments: ['JPD920'],
    }
    const parsed = parseAndroidManagedConfig({ trustManifest: JSON.stringify(manifest) })
    expect(parsed.trustManifest).toEqual(manifest)
    expect(parsed.trustManifestError).toBeUndefined()

    const malformed = parseAndroidManagedConfig({ trustManifest: '{"version":1}' })
    expect(malformed.trustManifest).toBeUndefined()
    expect(malformed.trustManifestError).toContain('publicKeys')

    const spec = buildCatalogSpec('embedded-pd-stack', 'Embedded PD Stack')
    const envelope = signStackSpecEd25519(spec, {
      privateKeyHex: keys.privateKeyHex,
      keyId,
      version: '1.0.0',
      environment: 'JPD920',
    })
    const backend = createCatalogBackend([spec], {
      [spec.meta.id]: JSON.stringify(envelope),
    })
    const e1: EnterpriseOne = {
      user: { userId: 'PD_OP', environment: 'JPD920', role: '*ALL' },
      client: backend.client,
    }

    const root = await renderApp(e1, {
      appExtra: { trustManifest: JSON.stringify(manifest) },
    })
    expect(findByTestId(root, 'launcher-app-embedded-pd-stack')).toBeDefined()
    act(() => root.unmount())
  })

  it('refuses catalog stacks with an explanation when the embedded manifest is malformed', async () => {
    const spec = buildCatalogSpec('malformed-pd-stack', 'Malformed Manifest PD Stack')
    const backend = createCatalogBackend([spec], {
      [spec.meta.id]: JSON.stringify(spec),
    })
    const e1: EnterpriseOne = {
      user: { userId: 'PD_OP', environment: 'JPD920', role: '*ALL' },
      client: backend.client,
    }
    const malformedManifest = {
      version: 1,
      publicKeys: { 'pd-key-2026': 'bad-key' },
      allowedEnvironments: ['JPD920'],
    } as unknown as AndroidManagedConfig['trustManifest']

    const root = await renderApp(e1, { managedConfig: { trustManifest: malformedManifest } })
    const text = collectText(root)
    expect(text).toContain('trust manifest')
    expect(text).toContain('64-character hex Ed25519 public key')
    expect(text).not.toContain('Malformed Manifest PD Stack')
    act(() => root.unmount())
  })

  it('refuses production catalog loading directly when no pinned keys are supplied', async () => {
    const spec = buildCatalogSpec('direct-pd-stack', 'Direct PD Stack')
    const backend = createCatalogBackend([spec], {
      [spec.meta.id]: JSON.stringify(spec),
    })
    const e1: EnterpriseOne = {
      user: { userId: 'PD_OP', environment: 'JPD920', role: '*ALL' },
      client: backend.client,
    }

    const result = await loadAndroidJdeCatalog(e1)
    expect(result.stacks).toEqual([])
    expect(result.warning).toContain('trust manifest is missing')
    expect(backend.calls).toHaveLength(0)
  })

  it('keeps DV unsigned catalog behavior unchanged when no manifest is embedded', async () => {
    const spec = buildCatalogSpec('dv-stack', 'DV Unsigned Stack')
    const backend = createCatalogBackend([spec], {
      [spec.meta.id]: JSON.stringify(spec),
    })
    const e1: EnterpriseOne = {
      user: { userId: 'DV_OP', environment: 'JDV920', role: '*ALL' },
      client: backend.client,
    }

    const root = await renderApp(e1)
    expect(collectText(root)).toContain('DV Unsigned Stack')
    act(() => root.unmount())
  })
})
