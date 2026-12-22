/** @jsxImportSource react */
import { act } from 'react'
import { createRoot, type Root } from 'test-renderer'
import { describe, expect, it } from 'vite-plus/test'

import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { browseResponse, createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import {
  DEFAULT_STACK_CATALOG_CONFIG,
  generateEd25519SigningKeyPair,
  signStackSpecEd25519,
  type StackSpec,
} from '@tamesystems/rondo-stacks/core'

import { AndroidPlayerApp } from './App.tsx'
import type { SecureKeyValueStore } from './auth/secure-session.ts'
import { loadAndroidJdeCatalog } from './catalog.ts'
import { createMemoryStackRuntimeEnv } from '@tamesystems/rondo-stacks/testing'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function makeSpec(id: string, title: string): StackSpec {
  return {
    version: 1,
    meta: { id, title, targets: ['android'] },
    orchestrations: {
      loadB: {
        name: 'ORCH_STACK_B_STARTUP',
        label: 'Startup query',
        mode: 'query',
        inputFormat: 'inputs',
      },
    },
    resources: {
      startup: { binding: 'loadB' },
    },
    initialState: {},
    initialCard: 'main',
    cards: [{ id: 'main', title: 'Main', blocks: [] }],
  }
}

const STACK_B = makeSpec('stack-b', 'Stack B')

function createFakeSecureStore(): SecureKeyValueStore {
  const map = new Map<string, string>()
  return {
    async getItemAsync(key) {
      return map.get(key) ?? null
    },
    async setItemAsync(key, value) {
      map.set(key, value)
    },
    async deleteItemAsync(key) {
      map.delete(key)
    },
  }
}

function createCatalogBackend(payload: unknown) {
  return createFakeOrchestrationClient((call) => {
    if (call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.userRolesOrchestration) {
      return browseResponse(DEFAULT_STACK_CATALOG_CONFIG.userRolesForm, [{ F95921_FRROLE: '*ALL' }])
    }
    if (call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.stackListOrchestration) {
      return browseResponse(DEFAULT_STACK_CATALOG_CONFIG.stackListForm, [
        {
          F55STACKS_KY: 'stack-a',
          F55STACKS_DL01: 'Stack A',
          F55STACKS_CAT: 'Operations',
          F55STACKS_OBNM: 'MO-A',
          F55STACKS_MODE: 'QUERY',
          F55STACKS_VER: '1.0.0',
        },
      ])
    }
    if (call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.stackSpecOrchestration) {
      return { text: JSON.stringify(payload) }
    }
    return { jde__status: 'SUCCESS', rows: [] }
  })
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

describe('R9 item 17: Android catalog verifies entry identity', () => {
  it('refuses a catalog entry for stack-a that serves a validly signed stack-b', async () => {
    const keys = generateEd25519SigningKeyPair()
    const signedB = signStackSpecEd25519(STACK_B, {
      privateKeyHex: keys.privateKeyHex,
      keyId: 'pd-key-2026',
      version: '1.0.0',
      environment: 'JPD920',
    })
    const backend = createCatalogBackend(signedB)
    const e1: EnterpriseOne = {
      user: { userId: 'PD_OP', environment: 'JPD920', role: '*ALL' },
      client: backend.client,
    }

    const result = await loadAndroidJdeCatalog(e1, {
      verifyOptions: {
        publicKeys: { 'pd-key-2026': keys.publicKeyHex },
        environment: 'JPD920',
      },
    })

    expect(result.stacks).toEqual([])
    expect(result.warning).toContain('Stack A')
    expect(result.warning).toContain('Catalog entry "stack-a"')
    expect(result.warning).toContain('Stack "stack-b"')
    expect(result.warning).toMatch(/refused/i)
    expect(
      backend.calls.filter((call) => call.orchestration === 'ORCH_STACK_B_STARTUP'),
    ).toHaveLength(0)
  })

  it('shows the mismatch explanation in the Android launcher and never launches stack-b', async () => {
    const keys = generateEd25519SigningKeyPair()
    const signedB = signStackSpecEd25519(STACK_B, {
      privateKeyHex: keys.privateKeyHex,
      keyId: 'dev-key',
      version: '1.0.0',
      environment: 'JDV920',
    })
    const backend = createCatalogBackend(signedB)
    const e1: EnterpriseOne = {
      user: { userId: 'DEV_OP', environment: 'JDV920', role: '*ALL' },
      client: backend.client,
    }
    const root = createRoot({ textComponentTypes: ['Text'] })
    await act(async () => {
      root.render(
        <AndroidPlayerApp
          feedback={{ notify: () => {} }}
          initialEnterpriseOne={e1}
          runtimeEnv={createMemoryStackRuntimeEnv('device-1', { effectMode: 'live' })}
          secureStore={createFakeSecureStore()}
        />,
      )
      await new Promise((resolve) => setTimeout(resolve, 30))
    })

    const text = collectText(root)
    expect(text).toContain('Catalog note')
    expect(text).toContain('Catalog entry "stack-a"')
    expect(text).toContain('Stack "stack-b"')
    expect(text).not.toContain('Stack B')

    const openButton = root.container.queryAll(
      (node) =>
        node.props.accessibilityRole === 'button' && node.props.accessibilityLabel === 'Open App',
    )[0]
    if (openButton !== undefined) {
      await act(async () => {
        openButton.props.onPress()
        await new Promise((resolve) => setTimeout(resolve, 20))
      })
    }
    expect(
      backend.calls.filter((call) => call.orchestration === 'ORCH_STACK_B_STARTUP'),
    ).toHaveLength(0)

    act(() => {
      root.unmount()
    })
  })
})
