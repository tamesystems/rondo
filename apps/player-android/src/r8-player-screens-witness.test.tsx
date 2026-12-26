/** @jsxImportSource react */
import { act } from 'react'
import { createRoot, type Root, type TestInstance } from 'test-renderer'
import { describe, expect, it } from 'vite-plus/test'

import { AisSessionExpiredError, type EnterpriseOne } from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import type { StackRuntimeEnv, StackSpec } from '@tamesystems/rondo-stacks/core'

import { AndroidPlayerApp } from './App.tsx'
import type { SecureKeyValueStore } from './auth/secure-session.ts'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function makeRoot(): Root {
  return createRoot({ textComponentTypes: ['Text'] })
}

function findByTestId(root: Root, testID: string): TestInstance {
  const found = root.container.queryAll((node) => node.props.testID === testID)[0]
  if (found === undefined) {
    throw new Error(`testID "${testID}" not found`)
  }
  return found
}

function queryByTestId(root: Root, testID: string): TestInstance | undefined {
  return root.container.queryAll((node) => node.props.testID === testID)[0]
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

async function flush(turns = 8): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
}

function createMemoryRuntimeEnv(
  effectMode: StackRuntimeEnv['effectMode'] = 'read-only',
): StackRuntimeEnv {
  const map = new Map<string, string>()
  return {
    ownerId: 'r8-android-witness',
    effectMode,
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
    mutationDurability: 'accept-best-effort',
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (handle) => globalThis.clearTimeout(handle),
  }
}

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

function buildReauthSpec(): StackSpec {
  return {
    version: 1,
    meta: { id: 'r8-reauth', title: 'R8 Reauth Stack', targets: ['android'] },
    initialCard: 'main',
    initialState: {},
    orchestrations: {
      postItem: {
        name: 'ORCH_POST_ITEM',
        label: 'Post Item',
        mode: 'mutation',
        inputFormat: 'inputs',
      },
    },
    cards: [
      {
        id: 'main',
        title: 'Main',
        blocks: [
          {
            kind: 'actions',
            id: 'act',
            buttons: [
              {
                id: 'post',
                label: 'Post Item',
                variant: 'primary',
                actions: [{ type: 'callOrchestration', binding: 'postItem', inputs: {} }],
              },
            ],
          },
        ],
      },
    ],
  }
}

async function openStack(root: Root, stackId: string): Promise<void> {
  const row = findByTestId(root, `launcher-app-${stackId}`)
  const openButton = row.queryAll((node) => typeof node.props.onPress === 'function')[0]
  if (openButton === undefined) {
    throw new Error(`Open control for "${stackId}" not found`)
  }
  await act(async () => {
    openButton.props.onPress()
    await new Promise((resolve) => setTimeout(resolve, 15))
  })
}

describe('R8 Android Player screens witness', () => {
  it('renders sign-in, launcher, stack, alerts, diagnostics, printer, shift handoff and camera sheets', async () => {
    const root = makeRoot()
    await act(async () => {
      root.render(
        <AndroidPlayerApp
          feedback={{ notify: () => {} }}
          renderCamera={() => null}
          runtimeEnv={createMemoryRuntimeEnv()}
          secureStore={createFakeSecureStore()}
        />,
      )
    })
    await flush()
    expect(collectText(root)).toContain('Rondo Player Sign In')
    expect(findByTestId(root, 'signin-submit')).toBeDefined()
    expect(findByTestId(root, 'signin-demo')).toBeDefined()

    await act(async () => {
      findByTestId(root, 'signin-demo').props.onPress()
      await new Promise((resolve) => setTimeout(resolve, 15))
    })
    await flush()
    expect(findByTestId(root, 'android-player-launcher')).toBeDefined()
    expect(collectText(root)).toContain('Offline Demo Mode')
    expect(findByTestId(root, 'launcher-app-demo-handheld-transfer')).toBeDefined()

    await act(async () => {
      findByTestId(root, 'launcher-alerts').props.onPress()
    })
    await flush(2)
    const alerts = findByTestId(root, 'alerts-drawer-sheet')
    expect(collectText(root)).toContain('JDE Alerts')
    const alertsClose = alerts.queryAll((node) => node.props.accessibilityLabel === 'Close')[0]
    expect(alertsClose).toBeDefined()
    await act(async () => {
      alertsClose?.props.onPress?.()
    })
    expect(queryByTestId(root, 'alerts-drawer-sheet')).toBeUndefined()

    await act(async () => {
      findByTestId(root, 'launcher-diagnostics').props.onPress()
    })
    await flush(2)
    expect(findByTestId(root, 'fleet-diagnostics-sheet')).toBeDefined()
    expect(collectText(root)).toContain('Fleet Diagnostics')
    await act(async () => {
      findByTestId(root, 'diag-close-btn').props.onPress()
    })
    expect(queryByTestId(root, 'fleet-diagnostics-sheet')).toBeUndefined()

    await act(async () => {
      findByTestId(root, 'launcher-printer').props.onPress()
    })
    await flush(2)
    const printer = findByTestId(root, 'printer-setup-sheet')
    expect(collectText(root)).toContain('Label Printer Setup')
    const printerClose = printer.queryAll((node) => node.props.accessibilityLabel === 'Close')[0]
    expect(printerClose).toBeDefined()
    await act(async () => {
      printerClose?.props.onPress?.()
    })
    expect(queryByTestId(root, 'printer-setup-sheet')).toBeUndefined()

    await act(async () => {
      findByTestId(root, 'launcher-shift').props.onPress()
    })
    await flush(2)
    expect(findByTestId(root, 'shift-handoff-sheet')).toBeDefined()
    expect(collectText(root)).toContain('Switch Shift Operator')
    await act(async () => {
      findByTestId(root, 'shift-cancel-btn').props.onPress()
    })
    expect(queryByTestId(root, 'shift-handoff-sheet')).toBeUndefined()

    await openStack(root, 'demo-handheld-transfer')
    await flush()
    expect(findByTestId(root, 'native-stack-demo-handheld-transfer')).toBeDefined()
    await act(async () => {
      findByTestId(root, 'field-f-scan-camera').props.onPress()
    })
    await flush(2)
    expect(findByTestId(root, 'camera-scan-modal')).toBeDefined()
    expect(findByTestId(root, 'camera-scan-viewfinder')).toBeDefined()
    await act(async () => {
      findByTestId(root, 'camera-scan-cancel').props.onPress()
    })
    expect(queryByTestId(root, 'camera-scan-modal')).toBeUndefined()

    act(() => {
      root.unmount()
    })
  })

  it('negative control: a live connection with an empty catalog refuses to offer demo Stacks', async () => {
    const e1: EnterpriseOne = {
      user: { userId: 'LIVE_OP', environment: 'JPD920' },
      client: createFakeOrchestrationClient(() => ({})).client,
    }
    const root = makeRoot()
    await act(async () => {
      root.render(
        <AndroidPlayerApp
          feedback={{ notify: () => {} }}
          initialEnterpriseOne={e1}
          runtimeEnv={createMemoryRuntimeEnv()}
          secureStore={createFakeSecureStore()}
        />,
      )
    })
    await flush()
    expect(queryByTestId(root, 'launcher-app-demo-handheld-transfer')).toBeUndefined()
    expect(collectText(root)).not.toContain('Inventory Transfer')
    act(() => {
      root.unmount()
    })
  })

  it('opens the inline re-authentication sheet on HTTP 444 and resumes the active Stack', async () => {
    const expiredHost: EnterpriseOne = {
      user: { userId: 'SHIFT_OP', environment: 'JPD920' },
      client: createFakeOrchestrationClient(() => {
        throw new AisSessionExpiredError('Your EnterpriseOne session expired (HTTP 444).', 444)
      }).client,
    }
    const refreshedHost: EnterpriseOne = {
      user: { userId: 'SHIFT_OP', environment: 'JPD920' },
      client: createFakeOrchestrationClient(() => ({ jde__status: 'SUCCESS' })).client,
    }
    const root = makeRoot()
    await act(async () => {
      root.render(
        <AndroidPlayerApp
          defaultAisBaseUrl="https://ais.example.com"
          feedback={{ notify: () => {} }}
          initialEnterpriseOne={expiredHost}
          initialStacks={[buildReauthSpec()]}
          onReauthenticate={async () => refreshedHost}
          runtimeEnv={createMemoryRuntimeEnv('live')}
          secureStore={createFakeSecureStore()}
        />,
      )
    })
    await flush()
    await openStack(root, 'r8-reauth')
    await flush()
    expect(findByTestId(root, 'native-stack-r8-reauth')).toBeDefined()
    await act(async () => {
      findByTestId(root, 'btn-post').props.onPress()
      await new Promise((resolve) => setTimeout(resolve, 15))
    })
    await flush()
    expect(findByTestId(root, 'reauth-modal')).toBeDefined()
    expect(collectText(root)).toContain('Session Expired — Sign In Again')
    await act(async () => {
      ;(findByTestId(root, 'reauth-password').props.onChangeText as (value: string) => void)(
        'secret',
      )
    })
    await act(async () => {
      findByTestId(root, 'reauth-submit').props.onPress()
      await new Promise((resolve) => setTimeout(resolve, 15))
    })
    await flush()
    expect(queryByTestId(root, 'reauth-modal')).toBeUndefined()
    act(() => {
      root.unmount()
    })
  })
})
