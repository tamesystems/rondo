/** @jsxImportSource react */
import { act } from 'react'
import { createRoot, type Root, type TestInstance } from 'test-renderer'
import { describe, expect, it, vi } from 'vite-plus/test'

import {
  AisSessionExpiredError,
  OutcomeUnknownError,
  type EnterpriseOne,
} from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import {
  lintStackSpec,
  type StackRuntimeEnv,
  type StackSpec,
  type StackStorage,
} from '@tamesystems/rondo-stacks/core'
import { NativeStackRenderer, NativeThemeProvider } from '@tamesystems/rondo-ui-native'

import { AndroidPlayerApp } from './App.tsx'
import {
  connectSessionToEnterpriseOne,
  signInWithOidcPkce,
  type SecureKeyValueStore,
} from './auth/secure-session.ts'
import { readAndroidManagedConfig } from './config/managed-config-runtime.ts'
import { parseAndroidManagedConfig } from './config/mdm-config.ts'
import { createScannerDriver } from './hardware/scanner-driver.ts'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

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

function hrefOf(input: string | URL | Request): string {
  if (typeof input === 'string') {
    return input
  }
  return input instanceof URL ? input.href : input.url
}

function createMemorySecureStore(): SecureKeyValueStore & { readonly map: Map<string, string> } {
  const map = new Map<string, string>()
  return {
    map,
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

function createMemoryRuntimeEnv(): StackRuntimeEnv {
  const map = new Map<string, string>()
  const storage: StackStorage = {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, val) => {
      map.set(key, val)
    },
    removeItem: (key) => {
      map.delete(key)
    },
  }
  return {
    effectMode: 'live',
    ownerId: 'android-phase7-test',
    now: () => 1_700_000_000_000,
    locks: () => undefined,
    storage: () => storage,
    mutationDurability: 'accept-best-effort',
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (handle) => globalThis.clearTimeout(handle),
  }
}

const RECONCILE_TRANSFER_SPEC: StackSpec = {
  version: 1,
  meta: {
    id: 'reconcile-transfer',
    title: 'Warehouse Transfer',
    targets: ['android'],
  },
  initialCard: 'move',
  initialState: { itemNumber: '', toLocation: 'A-01', qty: 5, stockEvidence: null },
  orchestrations: {
    lookupStock: {
      name: 'ORCH_CHECK_STOCK',
      label: 'Check On-Hand Stock',
      mode: 'query',
      inputFormat: 'inputs',
    },
    postTransfer: {
      name: 'ORCH_POST_TRANSFER',
      label: 'Post Inventory Transfer',
      mode: 'mutation',
      inputFormat: 'inputs',
      reconcileBinding: {
        bindingKey: 'lookupStock',
        inputs: { ItemNumber: { $state: 'itemNumber' }, Location: { $state: 'toLocation' } },
        summaryTemplate: 'Live JDE stock at {{state.toLocation}}: {{item.PQOH}} EA.',
        targetStateKey: 'stockEvidence',
      },
    },
  },
  cards: [
    {
      id: 'move',
      title: 'Move',
      blocks: [
        {
          kind: 'form',
          id: 'move-form',
          fields: [
            {
              id: 'f-item',
              kind: 'scan',
              label: 'Item Barcode',
              stateKey: 'itemNumber',
            },
            {
              id: 'f-qty',
              kind: 'quantity',
              label: 'Quantity',
              stateKey: 'qty',
              unit: 'EA',
            },
          ],
          actions: [],
        },
        {
          kind: 'actions',
          id: 'move-actions',
          buttons: [
            {
              id: 'btn-post',
              label: 'Post Transfer',
              variant: 'primary',
              actions: [
                {
                  type: 'callOrchestration',
                  binding: 'postTransfer',
                  inputs: {
                    ItemNumber: { $state: 'itemNumber' },
                    Quantity: { $state: 'qty' },
                  },
                },
              ],
            },
          ],
        },
      ],
    },
  ],
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

describe('Phase 7 MDM AppConfig, OIDC PKCE rotation, inline 444 re-auth, and GuardedReconcileNotice', () => {
  it('parses Android MDM ManagedConfigurations, enforces HTTPS, and locks server URL in SignInScreen', async () => {
    const parsed = parseAndroidManagedConfig({
      aisBaseUrl: 'https://ais.enterprise.example/jderest',
      lockServerUrl: true,
      scannerPreset: 'zebra-datawedge',
      defaultEnvironment: 'JPD920',
      oidcIssuer: 'https://login.example.com/v2.0',
      oidcClientId: 'jde-handheld-client',
      catalogListOrchestration: 'CUSTOM_LIST_STACKS',
    })
    expect(parsed.aisBaseUrl).toBe('https://ais.enterprise.example/jderest')
    expect(parsed.lockServerUrl).toBe(true)
    expect(parsed.scannerPreset).toBe('zebra-datawedge')
    expect(parsed.oidc?.clientId).toBe('jde-handheld-client')
    expect(parsed.catalogConfig?.stackListOrchestration).toBe('CUSTOM_LIST_STACKS')

    // Rejects insecure HTTP server URL silently without crashing boot.
    const insecure = parseAndroidManagedConfig({ aisBaseUrl: 'http://ais.insecure.example' })
    expect(insecure.aisBaseUrl).toBe('')
    expect(insecure.lockServerUrl).toBe(false)

    // Native MDM module overrides app.json extra defaults.
    const merged = await readAndroidManagedConfig({
      appExtra: { defaultAisBaseUrl: 'https://fallback.example.com', scannerPreset: 'camera' },
      nativeModule: {
        getConfiguration: () => ({
          aisBaseUrl: 'https://mdm.example.com',
          lockServerUrl: true,
          scannerPreset: 'honeywell-intent',
        }),
      },
    })
    expect(merged.aisBaseUrl).toBe('https://mdm.example.com')
    expect(merged.scannerPreset).toBe('honeywell-intent')
    expect(merged.source).toBe('mdm')

    // SignInScreen locks URL input and exposes one-tap SSO button when OIDC is configured.
    const root = createRoot({ textComponentTypes: ['Text'] })
    const store = createMemorySecureStore()
    act(() => {
      root.render(<AndroidPlayerApp managedConfig={parsed} secureStore={store} />)
    })
    await flushMicrotasks()

    expect(queryByTestId(root, 'signin-oidc-sso')).toBeDefined()
    const urlInput = queryByTestId(root, 'signin-url')
    expect(urlInput?.props.editable).toBe(false)
    expect(urlInput?.props.value).toBe('https://ais.enterprise.example/jderest')
    act(() => {
      root.unmount()
    })
  })

  it('completes OIDC PKCE exchange, persists tokens, and rotates refresh_token automatically', async () => {
    let nowMs = 1_000_000
    const store = createMemorySecureStore()
    const authHeaders: string[] = []
    let oidcNonce = ''
    const keyPair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ])
    const publicJwk = (await crypto.subtle.exportKey('jwk', keyPair.publicKey)) as Record<
      string,
      unknown
    >
    const jwk = { ...publicJwk, kid: 'phase7-k1', use: 'sig', alg: 'ES256' }
    const signIdTokenForNonce = async (nonce: string) => {
      const encode = (value: unknown) =>
        Buffer.from(JSON.stringify(value), 'utf8').toString('base64url')
      const header = encode({ alg: 'ES256', typ: 'JWT', kid: 'phase7-k1' })
      const payload = encode({
        iss: 'https://idp.example.com',
        aud: 'e1-android',
        sub: 'WAREHOUSE_OP',
        exp: Math.floor(nowMs / 1000) + 3600,
        iat: Math.floor(nowMs / 1000),
        nonce,
      })
      const sigBuf = await crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' },
        keyPair.privateKey,
        new TextEncoder().encode(`${header}.${payload}`),
      )
      return `${header}.${payload}.${Buffer.from(sigBuf).toString('base64url')}`
    }
    const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const href = hrefOf(url)
      if (href.endsWith('/.well-known/openid-configuration')) {
        return new Response(
          JSON.stringify({
            issuer: 'https://idp.example.com',
            authorization_endpoint: 'https://idp.example.com/authorize',
            token_endpoint: 'https://idp.example.com/token',
            jwks_uri: 'https://idp.example.com/.well-known/jwks.json',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (href === 'https://idp.example.com/.well-known/jwks.json') {
        return new Response(JSON.stringify({ keys: [jwk] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (href === 'https://idp.example.com/token') {
        const body = typeof init?.body === 'string' ? init.body : ''
        if (body.includes('grant_type=authorization_code')) {
          return new Response(
            JSON.stringify({
              access_token: 'tok-v1',
              refresh_token: 'ref-v1',
              id_token: await signIdTokenForNonce(oidcNonce),
              expires_in: 120,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }
        return new Response(
          JSON.stringify({
            access_token: 'tok-v2',
            refresh_token: 'ref-v2',
            expires_in: 3600,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      const hdrs = new Headers(init?.headers)
      authHeaders.push(hdrs.get('Authorization') ?? '')
      return new Response(JSON.stringify({ status: 'ok' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })

    const signedIn = await signInWithOidcPkce(
      {
        baseUrl: 'https://ais.example.com',
        oidc: { issuer: 'https://idp.example.com', clientId: 'e1-android' },
        environment: 'JPD920',
        launchAuth: async (options) => {
          oidcNonce = options.nonce
          return {
            code: 'code-abc',
            codeVerifier: 'verifier-abc',
            redirectUri: 'e1player://auth/callback',
            state: options.state,
          }
        },
      },
      store,
      { fetch: fetcher, now: () => nowMs },
    )
    expect(signedIn.session.token).toBe('tok-v1')
    expect(signedIn.session.refreshToken).toBe('ref-v1')

    // First AIS call uses tok-v1.
    await signedIn.enterpriseOne.client.invoke('ORCH_PING', {})
    expect(authHeaders[0]).toBe('Bearer tok-v1')

    // Advance within refresh skew -> auto-rotates to tok-v2 + persists ref-v2 in SecureStore!
    nowMs += 90_000
    await signedIn.enterpriseOne.client.invoke('ORCH_PING', {})
    expect(authHeaders[1]).toBe('Bearer tok-v2')
    const persisted = JSON.parse(store.map.get('e1_player_ais_session_v1') ?? '{}') as {
      token?: string
      refreshToken?: string
    }
    expect(persisted.token).toBe('tok-v2')
    expect(persisted.refreshToken).toBe('ref-v2')

    // Verify connectSessionToEnterpriseOne reuses stored session seamlessly.
    const reconnected = connectSessionToEnterpriseOne(signedIn.session, {
      store,
      fetch: fetcher,
      now: () => nowMs,
    })
    expect(reconnected.user.environment).toBe('JPD920')
  })

  it('intercepts mid-shift HTTP 444 with inline re-auth modal without losing active form state', async () => {
    const expiredHost: EnterpriseOne = {
      user: { userId: 'SHIFT_OP', environment: 'JPD920' },
      client: createFakeOrchestrationClient(() => {
        throw new AisSessionExpiredError('Your EnterpriseOne session expired (HTTP 444).', 444)
      }).client,
    }
    const postCalls: unknown[] = []
    const refreshedHost: EnterpriseOne = {
      user: { userId: 'SHIFT_OP', environment: 'JPD920' },
      client: createFakeOrchestrationClient((call) => {
        postCalls.push(call.payload)
        return { status: 'transferred' }
      }).client,
    }
    const scanner = createScannerDriver('keyboard-wedge')
    const root = createRoot({ textComponentTypes: ['Text'] })

    act(() => {
      root.render(
        <AndroidPlayerApp
          defaultAisBaseUrl="https://ais.example.com"
          initialEnterpriseOne={expiredHost}
          initialStacks={[RECONCILE_TRANSFER_SPEC]}
          onReauthenticate={async () => refreshedHost}
          runtimeEnv={createMemoryRuntimeEnv()}
          scanner={scanner}
        />,
      )
    })
    await flushMicrotasks()

    // Open the Warehouse Transfer app from the launcher.
    const openBtn = root.container.queryAll(
      (node) =>
        node.props.accessibilityRole === 'button' && node.props.accessibilityLabel === 'Open App',
    )[0]
    expect(openBtn).toBeDefined()
    act(() => {
      ;(openBtn!.props.onPress as () => void)()
    })
    await flushMicrotasks()

    // Operator enters item barcode ITEM-444 via hardware scanner.
    act(() => {
      scanner.emit('ITEM-444')
    })
    await flushMicrotasks()
    expect(queryByTestId(root, 'field-f-item')?.props.value).toBe('ITEM-444')

    // Operator submits -> AIS returns HTTP 444 -> inline re-auth modal opens while stack stays mounted!
    act(() => {
      ;(queryByTestId(root, 'btn-btn-post')!.props.onPress as () => void)()
    })
    await flushMicrotasks()

    expect(queryByTestId(root, 'reauth-modal')).toBeDefined()
    expect(queryByTestId(root, 'field-f-item')?.props.value).toBe('ITEM-444')

    // Operator enters password in inline modal and taps Resume Session.
    act(() => {
      ;(queryByTestId(root, 'reauth-password')!.props.onChangeText as (t: string) => void)('secret')
    })
    act(() => {
      ;(queryByTestId(root, 'reauth-submit')!.props.onPress as () => void)()
    })
    await flushMicrotasks()

    // Modal dismissed, ITEM-444 still intact in StackSession, and resubmitting succeeds on refreshed client!
    expect(queryByTestId(root, 'reauth-modal')).toBeUndefined()
    expect(queryByTestId(root, 'field-f-item')?.props.value).toBe('ITEM-444')

    act(() => {
      ;(queryByTestId(root, 'btn-btn-post')!.props.onPress as () => void)()
    })
    await flushMicrotasks()
    expect(postCalls).toHaveLength(1)
    expect(JSON.stringify(postCalls[0])).toContain('ITEM-444')

    act(() => {
      root.unmount()
    })
  })

  it('wires reconcileBinding to GuardedReconcileNotice for live Check JDE and explicit attestation', async () => {
    // Preflight lint rejects a reconcileBinding pointing to a mutation.
    const invalidSpec: StackSpec = {
      ...RECONCILE_TRANSFER_SPEC,
      orchestrations: {
        ...RECONCILE_TRANSFER_SPEC.orchestrations,
        postTransfer: {
          ...RECONCILE_TRANSFER_SPEC.orchestrations.postTransfer!,
          mode: 'mutation',
          dataService: undefined,
          cacheOffline: undefined,
          reconcileBinding: { bindingKey: 'postTransfer' },
        },
      },
    }
    expect(lintStackSpec(invalidSpec).some((f) => f.code === 'INVALID_RECONCILE_BINDING')).toBe(
      true,
    )

    let transferAttempts = 0
    let checkCalls = 0
    const host: EnterpriseOne = {
      user: { userId: 'WH_OP', environment: 'JPD920' },
      client: createFakeOrchestrationClient((call) => {
        if (call.orchestration === 'ORCH_POST_TRANSFER') {
          transferAttempts += 1
          if (transferAttempts === 1) {
            throw new OutcomeUnknownError('Wi-Fi dropped before AIS replied.')
          }
          return { status: 'ok' }
        }
        if (call.orchestration === 'ORCH_CHECK_STOCK') {
          checkCalls += 1
          return { PQOH: 42, LOCN: 'A-01' }
        }
        return {}
      }).client,
    }

    const root = createRoot({ textComponentTypes: ['Text'] })
    act(() => {
      root.render(
        <NativeThemeProvider>
          <NativeStackRenderer
            enterpriseOne={host}
            runtimeEnv={createMemoryRuntimeEnv()}
            spec={RECONCILE_TRANSFER_SPEC}
          />
        </NativeThemeProvider>,
      )
    })
    await flushMicrotasks()

    // Trigger uncertain transfer (Wi-Fi drop mid-write).
    act(() => {
      ;(queryByTestId(root, 'btn-btn-post')!.props.onPress as () => void)()
    })
    await flushMicrotasks()

    // GuardedReconcileNotice appears; unlock button is hidden until operator checks JDE!
    expect(queryByTestId(root, 'native-guarded-reconcile')).toBeDefined()
    expect(queryByTestId(root, 'native-reconcile-unlock')).toBeUndefined()

    // Subsequent mutation attempts are blocked while reconcile is pending (never auto-replayed).
    act(() => {
      ;(queryByTestId(root, 'btn-btn-post')!.props.onPress as () => void)()
    })
    await flushMicrotasks()
    expect(transferAttempts).toBe(1)

    // Operator taps "Check JDE" -> live query runs and displays live JDE evidence!
    act(() => {
      ;(queryByTestId(root, 'native-reconcile-check')!.props.onPress as () => void)()
    })
    await flushMicrotasks()
    expect(checkCalls).toBe(1)
    expect(collectText(root)).toContain('Live JDE stock at A-01: 42 EA.')

    // Operator taps "Verified in JDE — Unlock" -> explicit ConfirmPanel attestation appears!
    const unlockBtn = queryByTestId(root, 'native-reconcile-unlock')
    expect(unlockBtn).toBeDefined()
    act(() => {
      ;(unlockBtn!.props.onPress as () => void)()
    })
    await flushMicrotasks()

    const confirmBtn = queryByTestId(root, 'native-reconcile-unlock-confirm')
    expect(confirmBtn).toBeDefined()
    act(() => {
      ;(confirmBtn!.props.onPress as () => void)()
    })
    await flushMicrotasks()

    // Reconciliation cleared; operator can now submit a new transfer!
    expect(queryByTestId(root, 'native-guarded-reconcile')).toBeUndefined()
    act(() => {
      ;(queryByTestId(root, 'btn-btn-post')!.props.onPress as () => void)()
    })
    await flushMicrotasks()
    expect(transferAttempts).toBe(2)

    act(() => {
      root.unmount()
    })
  })
})
