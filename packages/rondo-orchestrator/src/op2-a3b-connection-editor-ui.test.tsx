// @vitest-environment happy-dom
import { createRoot, type Handle, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { requestRender } from '@tamesystems/rondo-ui'

import { ConnectionEditor, type ConnectionEditorProps } from './connection-editor.tsx'
import {
  applyConnectionSecretOverridesForSubmit,
  MASKED_SERVER_SECRET_LABEL,
  propertySecretTarget,
  readConnectionEditorModel,
  type ConnectionSecretReplacement,
} from './connection-editor-model.ts'
import { applyWirePatches, diffWireTrees, formatWirePath, type WirePatch } from './graph-ir.ts'
import type { StudioWritePolicy } from './studio-write-client.ts'

// happy-dom cannot parse `@layer` rules inserted by Remix `css()`.
CSSStyleSheet.prototype.insertRule = () => 0

function uriAliasedConnectionFixture(): Record<string, unknown> {
  return {
    name: 'CONN_UriAlias',
    connectionType: 'FTP',
    uri: 'sftp://files.example.com:22/outbound',
    environment: 'JDV920',
    role: 'WAREHOUSE',
    owner: 'OPS_OWNER',
    user: 'SFTP_USER',
    softCodingKey: 'SC_SFTP_WH',
    extraWireFlag: 42,
    unknownVendorBlock: { preserved: true, nested: [1, 2, 3] },
  }
}

function canonicalEndpointFixture(): Record<string, unknown> {
  return {
    name: 'CONN_CarrierRest',
    shortDesc: 'Carrier shipment webhook connection',
    connectionType: 'REST',
    endpoint: 'https://carrier.example.com/api',
    environment: 'JDV920',
    role: '*ALL',
    owner: 'JDE_ADMIN',
    user: 'CARRIER_SVC',
    softCodingKey: 'SC_CARRIER_API',
    policy: {
      timeoutMs: 15000,
      maxRetries: 3,
      useConnectionSecurity: true,
      securityPolicy: 'OAUTH2',
      customPolicyFlag: 'keep-me',
    },
    unknownVendorBlock: { preserved: true },
  }
}

function maskedSecretsConnectionFixture(): Record<string, unknown> {
  return {
    name: 'CONN_MaskedSecrets',
    connectionType: 'REST',
    endpoint: 'https://vault.example.com/v2',
    environment: 'JDV920',
    role: '*ALL',
    owner: 'SEC_ADMIN',
    user: 'SVC_USER',
    softCodingKey: 'SC_VAULT',
    password: 'real-plaintext-password-never-expose',
    apiKey: '****',
    policy: {
      timeoutMs: 12000,
      maxRetries: 2,
      useConnectionSecurity: true,
      securityPolicy: 'MTLS',
    },
    oauth: {
      enabled: true,
      grantType: 'client_credentials',
      tokenUrl: 'https://vault.example.com/oauth/token',
      clientId: 'vault-app',
      scope: 'orders:read',
      clientSecret: '••••',
      accessToken: '[masked]',
      issuerTag: 'corp-sso',
    },
    proxy: {
      enabled: true,
      host: 'proxy.corp.example.com',
      port: 3128,
      user: 'proxy-user',
      nonProxyHosts: '*.internal',
      proxyPassword: { value: 'opaque-proxy-ref', isMasked: true, keyVersion: 4 },
    },
    provider: {
      providerType: 'CUSTOM',
      driverClass: 'com.example.VaultDriver',
      properties: [
        { key: 'region', value: 'eu-west-1' },
        { key: 'webhookSecret', value: '****', refId: 'srv-1' },
        { key: 'signingKey', value: '••••', refId: 'srv-2' },
        { key: 'vaultToken', value: '[masked]', refId: 'srv-3' },
        { key: 'maskedFlagSecret', value: 'opaque-ref-a', isMasked: true },
        { key: 'customApiKey', value: 'sk-live-do-not-leak' },
      ],
    },
    unknownRootKey: { keep: 'byte-for-byte' },
  }
}

const RAW_SECRET_LEAKS = [
  'real-plaintext-password-never-expose',
  'opaque-proxy-ref',
  'opaque-ref-a',
  'sk-live-do-not-leak',
  '****',
  '••••',
  '[masked]',
] as const

const mounted: Array<{ root: ReturnType<typeof createRoot>; container: HTMLElement }> = []

function mount(node: RemixNode): {
  container: HTMLElement
  settle: (ms?: number) => Promise<void>
} {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  root.render(node)
  root.flush()
  mounted.push({ root, container })
  return {
    container,
    settle: async (ms = 20) => {
      await new Promise((r) => setTimeout(r, ms))
      root.flush()
    },
  }
}

afterEach(() => {
  for (const { root, container } of mounted.splice(0)) {
    root.dispose()
    container.remove()
  }
  document.body.replaceChildren()
})

function findButton(container: ParentNode, label: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
    (b) => b.getAttribute('aria-label') === label || b.textContent?.trim() === label,
  )
}

function findButtonContaining(
  container: ParentNode,
  snippet: string,
): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
    (b.textContent ?? '').includes(snippet),
  )
}

function expectMaskedInput(container: ParentNode, label: string): void {
  const input = findControlByLabel<HTMLInputElement>(container, label)
  expect(input?.value).toBe(MASKED_SERVER_SECRET_LABEL)
  expect(input?.disabled).toBe(true)
}

function findTab(container: ParentNode, label: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find((b) =>
    (b.textContent ?? '').trim().startsWith(label),
  )
}

function findControlByLabel<T extends HTMLElement>(
  container: ParentNode,
  labelText: string,
): T | undefined {
  const label = Array.from(container.querySelectorAll<HTMLLabelElement>('label')).find(
    (el) => el.textContent?.trim() === labelText,
  )
  const id = label?.getAttribute('for')
  return id
    ? ((container.querySelector<T>(`#${CSS.escape(id)}`) ?? undefined) as T | undefined)
    : undefined
}

function setInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function rowEditorFor(btn: HTMLButtonElement): Element {
  const editor = btn.closest('[data-inspector-row]')?.nextElementSibling
  expect(editor).not.toBeNull()
  return editor!
}

function assertNoSecretLeakInDom(container: HTMLElement): void {
  const text = container.textContent ?? ''
  for (const leaked of RAW_SECRET_LEAKS) {
    expect(text, `DOM text must never contain ${leaked}`).not.toContain(leaked)
  }
  for (const input of container.querySelectorAll<HTMLInputElement>('input')) {
    for (const leaked of RAW_SECRET_LEAKS) {
      expect(input.value, `input value must never contain ${leaked}`).not.toContain(leaked)
    }
  }
}

interface HarnessProps {
  readonly initial: Record<string, unknown>
  readonly environment: string
  readonly canWriteInEnvironment: boolean
  readonly readOnly: boolean
  readonly policy?: StudioWritePolicy | undefined
  readonly canReserve?: boolean | undefined
  readonly onReserve?: (() => void) | undefined
  readonly onPatches?:
    | ((patches: readonly WirePatch[], nextSnapshot: Record<string, unknown>) => void)
    | undefined
  readonly onStageSecret?: ((replacement: ConnectionSecretReplacement) => void) | undefined
}

function ConnectionHarness(handle: Handle<HarnessProps>) {
  let snapshot = handle.props.initial
  let pendingSecrets: readonly ConnectionSecretReplacement[] = []
  return () => {
    const p = handle.props
    const props: ConnectionEditorProps = {
      rawSnapshot: snapshot,
      environment: p.environment,
      canWriteInEnvironment: p.canWriteInEnvironment,
      readOnly: p.readOnly,
      policy: p.policy,
      canReserve: p.canReserve,
      onReserve: p.onReserve,
      pendingSecrets,
      onStageSecretReplacement: (replacement) => {
        pendingSecrets = [...pendingSecrets, replacement]
        p.onStageSecret?.(replacement)
        requestRender(handle)
      },
      onPatchWire: (patches) => {
        snapshot = applyWirePatches(snapshot, patches)
        p.onPatches?.(patches, snapshot)
        requestRender(handle)
      },
    }
    return <ConnectionEditor {...props} />
  }
}

describe('op2-a3b-connection-editor-ui', () => {
  it('AT1: preserves existing uri/endpoint wire spelling with zero shadow writes on DV edits and shows extra unknown keys read-only in KeptAsSavedSection', async () => {
    const emitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []
    const { container, settle } = mount(
      <ConnectionHarness
        initial={uriAliasedConnectionFixture()}
        environment="JDV920"
        canWriteInEnvironment={true}
        readOnly={false}
        onPatches={(patches, next) => emitted.push({ patches, next })}
      />,
    )

    // 5-band surface renders without warnings in allowed DV session
    expect(container.querySelector('[data-component-editor-surface]')).not.toBeNull()
    expect(container.querySelector('[data-editor-band="notices"]')).toBeNull()
    expect(container.querySelector('[data-editor-band="target"]')).not.toBeNull()
    expect(container.querySelector('[data-editor-band="mode"]')).not.toBeNull()
    expect(container.querySelector('[data-editor-band="work"]')).not.toBeNull()
    expect(container.querySelector('[data-editor-band="more"]')).not.toBeNull()

    // Displays target and ownership fields from snapshot
    const endpointInput = findControlByLabel<HTMLInputElement>(container, 'Endpoint')
    const roleInput = findControlByLabel<HTMLInputElement>(container, 'Role')
    const envInput = findControlByLabel<HTMLInputElement>(container, 'Environment')
    const ownerInput = findControlByLabel<HTMLInputElement>(container, 'Owner')
    const userInput = findControlByLabel<HTMLInputElement>(container, 'User')
    const scKeyInput = findControlByLabel<HTMLInputElement>(container, 'Soft coding key')
    expect(endpointInput?.value).toBe('sftp://files.example.com:22/outbound')
    expect(roleInput?.value).toBe('WAREHOUSE')
    expect(envInput?.value).toBe('JDV920')
    expect(ownerInput?.value).toBe('OPS_OWNER')
    expect(userInput?.value).toBe('SFTP_USER')
    expect(scKeyInput?.value).toBe('SC_SFTP_WH')

    // Edit Endpoint -> preserves `uri` spelling with zero shadow `endpoint` key
    setInputValue(endpointInput!, 'sftp://files.example.com:22/inbox')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['uri'], value: 'sftp://files.example.com:22/inbox' },
    ])
    expect(Object.hasOwn(emitted.at(-1)!.next, 'endpoint')).toBe(false)

    // Edit Role and Soft coding key -> minimal surgical patches
    setInputValue(roleInput!, 'LOGISTICS')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([{ op: 'set', path: ['role'], value: 'LOGISTICS' }])

    setInputValue(scKeyInput!, 'SC_SFTP_V2')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['softCodingKey'], value: 'SC_SFTP_V2' },
    ])

    // Extra unknown keys remain untouched and show read-only in KeptAsSavedSection
    const latest = emitted.at(-1)!.next
    expect(latest['extraWireFlag']).toBe(42)
    expect(latest['unknownVendorBlock']).toEqual({ preserved: true, nested: [1, 2, 3] })
    const keptRegion = container.querySelector<HTMLElement>(
      '[aria-label="Can\'t be changed in Rondo. Saved to JD Edwards as it is."]',
    )
    expect(keptRegion).not.toBeNull()
    keptRegion!.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!.click()
    await settle()
    expect(keptRegion!.textContent).toContain('Extra wire flag')
    expect(keptRegion!.textContent).toContain('42')
    expect(keptRegion!.textContent).toContain('Unknown vendor block')
    expect(keptRegion!.querySelectorAll('input, textarea, select')).toHaveLength(0)

    // Canonical `endpoint` snapshot preserves `endpoint` with zero shadow `uri` key
    const emittedCanonical: Array<{
      patches: readonly WirePatch[]
      next: Record<string, unknown>
    }> = []
    const canonical = mount(
      <ConnectionHarness
        initial={canonicalEndpointFixture()}
        environment="JDV920"
        canWriteInEnvironment={true}
        readOnly={false}
        onPatches={(patches, next) => emittedCanonical.push({ patches, next })}
      />,
    )
    const ep2 = findControlByLabel<HTMLInputElement>(canonical.container, 'Endpoint')!
    setInputValue(ep2, 'https://carrier.example.com/v2')
    await canonical.settle()
    expect(emittedCanonical.at(-1)!.patches).toEqual([
      { op: 'set', path: ['endpoint'], value: 'https://carrier.example.com/v2' },
    ])
    expect(Object.hasOwn(emittedCanonical.at(-1)!.next, 'uri')).toBe(false)
    const kept2 = canonical.container.querySelector<HTMLElement>(
      '[aria-label="Can\'t be changed in Rondo. Saved to JD Edwards as it is."]',
    )!
    kept2.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!.click()
    await canonical.settle()
    expect(kept2.textContent).toContain('Policy custom policy flag')
    expect(kept2.textContent).toContain('keep-me')
  })

  it('AT2: displays Hidden by the server for every masked secret across Policy, OAuth, Proxy, and Provider tabs and emits zero patches to secrets when switching tabs or editing non-secret fields', async () => {
    const allPatches: WirePatch[] = []
    let latestSnapshot = maskedSecretsConnectionFixture()
    const initialSecrets = {
      password: latestSnapshot['password'],
      apiKey: latestSnapshot['apiKey'],
      clientSecret: (latestSnapshot['oauth'] as Record<string, unknown>)['clientSecret'],
      accessToken: (latestSnapshot['oauth'] as Record<string, unknown>)['accessToken'],
      proxyPassword: structuredClone(
        (latestSnapshot['proxy'] as Record<string, unknown>)['proxyPassword'],
      ),
      maskedProps: structuredClone(
        ((latestSnapshot['provider'] as Record<string, unknown>)['properties'] as unknown[]).slice(
          1,
        ),
      ),
    }

    const { container, settle } = mount(
      <ConnectionHarness
        initial={latestSnapshot}
        environment="JDV920"
        canWriteInEnvironment={true}
        readOnly={false}
        onPatches={(patches, next) => {
          allPatches.push(...patches)
          latestSnapshot = next
        }}
      />,
    )

    // Policy tab: password and apiKey display Hidden by the server
    expectMaskedInput(container, 'Password')
    expectMaskedInput(container, 'API key')
    assertNoSecretLeakInDom(container)

    // Edit non-secret Policy field
    const timeoutInput = findControlByLabel<HTMLInputElement>(container, 'Timeout (ms)')!
    setInputValue(timeoutInput, '25000')
    await settle()
    expect(allPatches.at(-1)).toEqual({ op: 'set', path: ['policy', 'timeoutMs'], value: 25000 })

    // Switch to OAuth tab -> zero patches emitted on tab switch
    const countBeforeOauth = allPatches.length
    findTab(container, 'OAuth')!.click()
    await settle()
    expect(allPatches).toHaveLength(countBeforeOauth)
    expectMaskedInput(container, 'Client secret')
    expectMaskedInput(container, 'Access token')
    assertNoSecretLeakInDom(container)

    // Edit non-secret OAuth field
    setInputValue(findControlByLabel<HTMLInputElement>(container, 'Scope')!, 'orders:write')
    await settle()
    expect(allPatches.at(-1)).toEqual({
      op: 'set',
      path: ['oauth', 'scope'],
      value: 'orders:write',
    })

    // Switch to Proxy tab -> zero patches emitted on tab switch
    const countBeforeProxy = allPatches.length
    findTab(container, 'Proxy')!.click()
    await settle()
    expect(allPatches).toHaveLength(countBeforeProxy)
    expectMaskedInput(container, 'Proxy password')
    assertNoSecretLeakInDom(container)

    // Edit non-secret Proxy field
    setInputValue(
      findControlByLabel<HTMLInputElement>(container, 'Proxy host')!,
      'proxy2.corp.example.com',
    )
    await settle()
    expect(allPatches.at(-1)).toEqual({
      op: 'set',
      path: ['proxy', 'host'],
      value: 'proxy2.corp.example.com',
    })

    // Switch to Provider tab -> zero patches emitted on tab switch
    const countBeforeProvider = allPatches.length
    findTab(container, 'Provider')!.click()
    await settle()
    expect(allPatches).toHaveLength(countBeforeProvider)
    expect(container.textContent).toContain(MASKED_SERVER_SECRET_LABEL)
    assertNoSecretLeakInDom(container)

    // Expand masked Provider property row -> shows Hidden by the server
    const webhookBtn = findButtonContaining(container, 'webhookSecret')!
    webhookBtn.click()
    await settle()
    expectMaskedInput(rowEditorFor(webhookBtn), 'Value')
    assertNoSecretLeakInDom(container)

    // Edit non-secret Provider field and plain property row, then add and remove a plain row
    setInputValue(
      findControlByLabel<HTMLInputElement>(container, 'Driver class')!,
      'com.example.V2',
    )
    await settle()
    expect(allPatches.at(-1)).toEqual({
      op: 'set',
      path: ['provider', 'driverClass'],
      value: 'com.example.V2',
    })
    const regionBtn = findButtonContaining(container, 'region')!
    regionBtn.click()
    await settle()
    setInputValue(
      findControlByLabel<HTMLInputElement>(rowEditorFor(regionBtn), 'Value')!,
      'us-east-2',
    )
    await settle()
    expect(allPatches.at(-1)).toEqual({
      op: 'set',
      path: ['provider', 'properties', 0, 'value'],
      value: 'us-east-2',
    })
    findButton(container, 'Add property')!.click()
    await settle()
    expect(allPatches.at(-1)).toEqual({
      op: 'insert',
      path: ['provider', 'properties'],
      index: 6,
      value: { key: '', value: '' },
    })
    const removeButtons = Array.from(
      container.querySelectorAll<HTMLButtonElement>('button[aria-label="Remove property"]'),
    )
    const countBeforeMaskedDelete = allPatches.length
    removeButtons[1]!.click()
    await settle()
    expect(allPatches).toHaveLength(countBeforeMaskedDelete)
    removeButtons.at(-1)!.click()
    await settle()
    expect(allPatches.at(-1)).toEqual({
      op: 'delete',
      path: ['provider', 'properties'],
      index: 6,
    })

    // Expand KeptAsSavedSection and ensure no secret ever leaked into it
    const keptRegion = container.querySelector<HTMLElement>(
      '[aria-label="Can\'t be changed in Rondo. Saved to JD Edwards as it is."]',
    )!
    keptRegion.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!.click()
    await settle()
    assertNoSecretLeakInDom(container)

    // Verify ZERO patches touched any masked secret path and all secret wire values are intact
    const secretPaths = allPatches.filter((patch) =>
      /password|apiKey|clientSecret|accessToken|proxyPassword|properties\[[1-5]\]/.test(
        formatWirePath(patch.path),
      ),
    )
    expect(secretPaths).toEqual([])
    expect(latestSnapshot['password']).toBe(initialSecrets.password)
    expect(latestSnapshot['apiKey']).toBe(initialSecrets.apiKey)
    expect((latestSnapshot['oauth'] as Record<string, unknown>)['clientSecret']).toBe(
      initialSecrets.clientSecret,
    )
    expect((latestSnapshot['oauth'] as Record<string, unknown>)['accessToken']).toBe(
      initialSecrets.accessToken,
    )
    expect((latestSnapshot['proxy'] as Record<string, unknown>)['proxyPassword']).toEqual(
      initialSecrets.proxyPassword,
    )
    expect(
      ((latestSnapshot['provider'] as Record<string, unknown>)['properties'] as unknown[]).slice(1),
    ).toEqual(initialSecrets.maskedProps)
  })

  it('AT3: supports explicit Replace secret confirmation for masked fields and masked Provider property rows while canceling or submitting masked sentinels emits zero patches', async () => {
    const emitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []
    const staged: ConnectionSecretReplacement[] = []
    const initial = maskedSecretsConnectionFixture()
    const { container, settle } = mount(
      <ConnectionHarness
        initial={initial}
        environment="JDV920"
        canWriteInEnvironment={true}
        readOnly={false}
        onPatches={(patches, next) => emitted.push({ patches, next })}
        onStageSecret={(replacement) => staged.push(replacement)}
      />,
    )

    // Switch to OAuth tab and click Replace secret on Client secret
    findTab(container, 'OAuth')!.click()
    await settle()
    const clientSecretSlot = container.querySelector<HTMLElement>(
      '[data-secret-field="clientSecret"]',
    )!
    expect(clientSecretSlot).not.toBeNull()
    findButton(clientSecretSlot, 'Replace secret')!.click()
    await settle()

    // Canceling emits zero patches and stages zero secrets
    const dialog1 = container.querySelector<HTMLDialogElement>('dialog')
    expect(dialog1).not.toBeNull()
    findButton(dialog1!, 'Cancel')!.click()
    await settle()
    expect(container.querySelector('dialog')).toBeNull()
    expect(emitted).toHaveLength(0)
    expect(staged).toHaveLength(0)

    // Reopen and attempt to submit masked sentinel values -> zero patches and zero staged secrets
    findButton(clientSecretSlot, 'Replace secret')!.click()
    await settle()
    const dialog2 = container.querySelector<HTMLDialogElement>('dialog')!
    const secretInput = dialog2.querySelector<HTMLInputElement>('input[type="password"]')!
    setInputValue(secretInput, MASKED_SERVER_SECRET_LABEL)
    await settle()
    findButton(dialog2, 'Save new secret')!.click()
    await settle()
    expect(emitted).toHaveLength(0)
    expect(staged).toHaveLength(0)
    expect(container.querySelector('dialog')).not.toBeNull()

    setInputValue(secretInput, '****')
    await settle()
    findButton(dialog2, 'Save new secret')!.click()
    await settle()
    expect(emitted).toHaveLength(0)
    expect(staged).toHaveLength(0)

    // Submitting a real non-masked value stages into the in-memory channel with ZERO WirePatches emitted
    setInputValue(secretInput, 'rotated-oauth-secret-2026')
    await settle()
    findButton(dialog2, 'Save new secret')!.click()
    await settle()
    expect(container.querySelector('dialog')).toBeNull()
    expect(emitted).toHaveLength(0)
    expect(staged).toHaveLength(1)
    expect(staged[0]).toEqual({
      target: { kind: 'field', field: 'clientSecret' },
      nextValue: 'rotated-oauth-secret-2026',
    })
    expect(container.textContent).not.toContain('rotated-oauth-secret-2026')

    // Switch to Provider tab, open masked property row webhookSecret, test cancel + masked + valid replace
    findTab(container, 'Provider')!.click()
    await settle()
    const webhookBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => (b.textContent ?? '').includes('webhookSecret'),
    )!
    webhookBtn.click()
    await settle()
    const webhookEditor = rowEditorFor(webhookBtn)
    findButton(webhookEditor, 'Replace secret')!.click()
    await settle()

    // Cancel stages nothing
    const propDialog1 = container.querySelector<HTMLDialogElement>('dialog')!
    findButton(propDialog1, 'Cancel')!.click()
    await settle()
    expect(staged).toHaveLength(1)

    // Reopen, reject '****', then confirm real replacement via in-memory channel (still zero WirePatches)
    findButton(webhookEditor, 'Replace secret')!.click()
    await settle()
    const propDialog2 = container.querySelector<HTMLDialogElement>('dialog')!
    const propSecretInput = propDialog2.querySelector<HTMLInputElement>('input[type="password"]')!
    setInputValue(propSecretInput, '****')
    await settle()
    findButton(propDialog2, 'Save new secret')!.click()
    await settle()
    expect(staged).toHaveLength(1)

    setInputValue(propSecretInput, 'rotated-webhook-secret-2026')
    await settle()
    findButton(propDialog2, 'Save new secret')!.click()
    await settle()
    expect(container.querySelector('dialog')).toBeNull()
    expect(emitted).toHaveLength(0)
    expect(staged).toHaveLength(2)
    expect(staged[1]).toEqual({
      target: propertySecretTarget(readConnectionEditorModel(initial).provider.properties[1]!)!,
      nextValue: 'rotated-webhook-secret-2026',
    })

    // Switch to Proxy tab and stage object-wrapped proxyPassword preserving sibling metadata
    findTab(container, 'Proxy')!.click()
    await settle()
    const proxySlot = container.querySelector<HTMLElement>('[data-secret-field="proxyPassword"]')!
    findButton(proxySlot, 'Replace secret')!.click()
    await settle()
    const proxyDialog = container.querySelector<HTMLDialogElement>('dialog')!
    setInputValue(
      proxyDialog.querySelector<HTMLInputElement>('input[type="password"]')!,
      'rotated-proxy-secret-2026',
    )
    await settle()
    findButton(proxyDialog, 'Save new secret')!.click()
    await settle()
    expect(emitted).toHaveLength(0)
    expect(staged).toHaveLength(3)
    expect(staged[2]).toEqual({
      target: { kind: 'field', field: 'proxyPassword' },
      nextValue: 'rotated-proxy-secret-2026',
    })
    const submitted = applyConnectionSecretOverridesForSubmit({
      serverSnapshot: initial,
      draftSnapshot: initial,
      pendingSecrets: staged,
    })
    const props = (submitted['provider'] as Record<string, unknown>)['properties'] as Record<
      string,
      unknown
    >[]
    expect(props[1]).toEqual({
      key: 'webhookSecret',
      value: 'rotated-webhook-secret-2026',
      refId: 'srv-1',
    })
    expect((submitted['proxy'] as Record<string, unknown>)['proxyPassword']).toEqual({
      value: 'rotated-proxy-secret-2026',
      isMasked: true,
      keyVersion: 4,
    })
  })

  it('AT4: fails closed on PY/PD, blank environment, and canWriteInEnvironment: false with a Band 1 warning Banner, disabled controls, and zero emitted patches', async () => {
    const blockedCases = [
      {
        label: 'PY environment',
        environment: 'JPY920',
        canWriteInEnvironment: true,
        snapshotEnv: 'JDV920',
        expectFragment: 'JPY920',
      },
      {
        label: 'PD environment',
        environment: 'JPD920',
        canWriteInEnvironment: true,
        snapshotEnv: 'JDV920',
        expectFragment: 'JPD920',
      },
      {
        label: 'blank unconfirmed environment',
        environment: '',
        canWriteInEnvironment: true,
        snapshotEnv: 'JDV920',
        expectFragment: 'Confirm the JD Edwards environment',
      },
      {
        label: 'canWriteInEnvironment false on DV',
        environment: 'JDV920',
        canWriteInEnvironment: false,
        snapshotEnv: 'JDV920',
        expectFragment: 'cannot save connections in JDV920',
      },
      {
        label: 'connection targeting PD from DV session',
        environment: 'JDV920',
        canWriteInEnvironment: true,
        snapshotEnv: 'JPD920',
        expectFragment: 'targeting JPD920 is blocked',
      },
    ] as const

    for (const tc of blockedCases) {
      const onPatchWire = vi.fn()
      const initial = { ...maskedSecretsConnectionFixture(), environment: tc.snapshotEnv }
      const baseline = structuredClone(initial)
      const { container, settle } = mount(
        <ConnectionEditor
          rawSnapshot={initial}
          environment={tc.environment}
          canWriteInEnvironment={tc.canWriteInEnvironment}
          readOnly={false}
          onPatchWire={onPatchWire}
        />,
      )

      const noticeBand = container.querySelector<HTMLElement>('[data-editor-band="notices"]')
      expect(noticeBand, tc.label).not.toBeNull()
      expect(noticeBand!.textContent, tc.label).toContain(tc.expectFragment)

      // All inputs and switches in target band and every tab are disabled
      for (const tabLabel of ['Policy', 'OAuth', 'Proxy', 'Provider']) {
        findTab(container, tabLabel)!.click()
        await settle()
        const inputs = Array.from(
          container.querySelectorAll<HTMLInputElement>('input, textarea, select'),
        )
        expect(inputs.length, `${tc.label} ${tabLabel}`).toBeGreaterThan(0)
        for (const el of inputs) {
          expect(el.disabled, `${tc.label} ${tabLabel} ${el.id}`).toBe(true)
        }
        const replaceButtons = Array.from(
          container.querySelectorAll<HTMLButtonElement>('button'),
        ).filter((b) => b.textContent?.trim() === 'Replace secret')
        for (const btn of replaceButtons) {
          expect(btn.disabled, `${tc.label} ${tabLabel} Replace secret`).toBe(true)
          btn.click()
        }
      }

      // Attempted input dispatch on disabled control still emits zero patches
      const ep = findControlByLabel<HTMLInputElement>(container, 'Endpoint')!
      setInputValue(ep, 'https://blocked.example.com')
      await settle()
      expect(onPatchWire, tc.label).not.toHaveBeenCalled()
      expect(diffWireTrees(initial, baseline)).toEqual([])
    }
  })

  it('AT5: shows the shared renderEditorReadOnlyBanner notice when readOnly is true and disables all editable fields and secret-replacement buttons', async () => {
    const onReserve = vi.fn()
    const onPatchWire = vi.fn()
    const { container, settle } = mount(
      <ConnectionEditor
        rawSnapshot={maskedSecretsConnectionFixture()}
        environment="JDV920"
        canWriteInEnvironment={true}
        readOnly={true}
        canReserve={true}
        onReserve={onReserve}
        onPatchWire={onPatchWire}
      />,
    )

    // Band 1 shows shared renderEditorReadOnlyBanner notice with Reserve action
    const noticeBand = container.querySelector<HTMLElement>('[data-editor-band="notices"]')
    expect(noticeBand).not.toBeNull()
    expect(noticeBand!.textContent).toContain('Reserve this component to make changes')
    const reserveBtn = findButton(noticeBand!, 'Reserve')
    expect(reserveBtn).toBeDefined()
    reserveBtn!.click()
    expect(onReserve).toHaveBeenCalledOnce()

    // All inputs and Replace secret buttons across tabs are disabled
    for (const tabLabel of ['Policy', 'OAuth', 'Proxy', 'Provider']) {
      findTab(container, tabLabel)!.click()
      await settle()
      for (const el of container.querySelectorAll<HTMLInputElement>('input, textarea, select')) {
        expect(el.disabled, `${tabLabel} ${el.id}`).toBe(true)
      }
      const replaceButtons = Array.from(
        container.querySelectorAll<HTMLButtonElement>('button'),
      ).filter((b) => b.textContent?.trim() === 'Replace secret')
      if (tabLabel !== 'Provider') {
        expect(replaceButtons.length, `${tabLabel} replace buttons`).toBeGreaterThan(0)
      }
      for (const btn of replaceButtons) {
        expect(btn.disabled, `${tabLabel} Replace secret`).toBe(true)
        btn.click()
      }
    }

    // Provider row editor also disables Replace secret in readOnly mode and omits Add property
    const webhookBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => (b.textContent ?? '').includes('webhookSecret'),
    )!
    webhookBtn.click()
    await settle()
    const webhookEditor = rowEditorFor(webhookBtn)
    const propReplaceBtn = findButton(webhookEditor, 'Replace secret')
    expect(propReplaceBtn).toBeDefined()
    expect(propReplaceBtn!.disabled).toBe(true)
    expect(findButton(container, 'Add property')).toBeUndefined()
    expect(onPatchWire).not.toHaveBeenCalled()

    // Without reserve authority, shared read-only banner omits Reserve button
    const noReserve = mount(
      <ConnectionEditor
        rawSnapshot={maskedSecretsConnectionFixture()}
        environment="JDV920"
        canWriteInEnvironment={true}
        readOnly={true}
        canReserve={false}
        onPatchWire={vi.fn()}
      />,
    )
    const noticeBand2 = noReserve.container.querySelector<HTMLElement>(
      '[data-editor-band="notices"]',
    )!
    expect(noticeBand2.textContent).toContain('You can view this component but not change it')
    expect(findButton(noticeBand2, 'Reserve')).toBeUndefined()
  })

  it('AT6 (a10-3a AT5): keeps staged secret indicator bound to moved masked property after deleting a non-masked row above it and submits without leaking into neighboring rows', async () => {
    const initial: Record<string, unknown> = {
      name: 'CONN_ShiftUi',
      connectionType: 'REST',
      endpoint: 'https://api.example.com/v1',
      environment: 'JDV920',
      role: '*ALL',
      owner: 'SEC_ADMIN',
      user: 'SVC_USER',
      softCodingKey: 'SC_SHIFT_UI',
      provider: {
        providerType: 'CUSTOM',
        properties: [
          { key: 'host', value: 'api.example.com' },
          { key: 'clientSecret', value: '****', refId: 'srv-client-secret' },
          { key: 'region', value: 'us-east-1' },
        ],
      },
    }
    let latestSnapshot = initial
    const staged: ConnectionSecretReplacement[] = []
    const { container, settle } = mount(
      <ConnectionHarness
        initial={initial}
        environment="JDV920"
        canWriteInEnvironment={true}
        readOnly={false}
        onPatches={(_patches, next) => {
          latestSnapshot = next
        }}
        onStageSecret={(replacement) => staged.push(replacement)}
      />,
    )

    findTab(container, 'Provider')!.click()
    await settle()

    // Expand clientSecret (row 1) and stage a replacement secret
    const secretRowBtn = findButtonContaining(container, 'clientSecret')!
    secretRowBtn.click()
    await settle()
    findButton(rowEditorFor(secretRowBtn), 'Replace secret')!.click()
    await settle()
    const dialog = container.querySelector<HTMLDialogElement>('dialog')!
    setInputValue(
      dialog.querySelector<HTMLInputElement>('input[type="password"]')!,
      'rotated-ui-secret-2026',
    )
    await settle()
    findButton(dialog, 'Save new secret')!.click()
    await settle()

    expect(staged).toHaveLength(1)
    expect(staged[0]?.target).toEqual(
      propertySecretTarget(readConnectionEditorModel(initial).provider.properties[1]!)!,
    )
    expect(rowEditorFor(findButtonContaining(container, 'clientSecret')!).textContent).toContain(
      'Replacement staged in memory until Save',
    )

    // Delete non-masked row 0 ("host") above "clientSecret"
    const removeButtons = Array.from(
      container.querySelectorAll<HTMLButtonElement>('button[aria-label="Remove property"]'),
    )
    removeButtons[0]!.click()
    await settle()

    // Staged indicator stays bound to moved "clientSecret" row (now at index 0)
    const movedSecretBtn = findButtonContaining(container, 'clientSecret')!
    expect(rowEditorFor(movedSecretBtn).textContent).toContain(
      'Replacement staged in memory until Save',
    )

    // Submit produces the exact shifted secret without leaking into "region"
    const submitted = applyConnectionSecretOverridesForSubmit({
      serverSnapshot: initial,
      draftSnapshot: latestSnapshot,
      pendingSecrets: staged,
    })
    const props = (submitted['provider'] as Record<string, unknown>)['properties'] as Record<
      string,
      unknown
    >[]
    expect(props).toEqual([
      { key: 'clientSecret', value: 'rotated-ui-secret-2026', refId: 'srv-client-secret' },
      { key: 'region', value: 'us-east-1' },
    ])
  })
})
