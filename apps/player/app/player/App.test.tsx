// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it } from 'vite-plus/test'

import { TRUST_MANIFEST_GLOBAL, type OrchestrationPayload } from '@tamesystems/rondo-host'
import { DEFAULT_STACK_CATALOG_CONFIG } from '@tamesystems/rondo-stacks/core'

import { StackPlayerApp } from './App.tsx'
import { createOfflinePlayerHost } from './dev-mock.ts'
import { readPlayerTrustConfiguration } from './trust.ts'

// happy-dom can't parse `@layer` rules Remix inserts for `css()`; styles aren't under test here.
// oxlint-disable-next-line typescript/unbound-method -- re-bound below with .call(this)
const insertRule = CSSStyleSheet.prototype.insertRule
CSSStyleSheet.prototype.insertRule = function (this: CSSStyleSheet, rule: string, index?: number) {
  try {
    return insertRule.call(this, rule, index)
  } catch {
    return 0
  }
}

afterEach(() => {
  document.body.innerHTML = ''
})

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
}

describe('StackPlayerApp (Mode A)', () => {
  it('loads authorized Stacks from JDE and opens a Stack live', async () => {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(<StackPlayerApp enterpriseOne={createOfflinePlayerHost('JDOE')} />)
    root.flush()
    await flushMicrotasks()
    root.flush()

    expect(container.textContent).toContain('Sales Order Hold Release')
    expect(container.textContent).toContain('Address Book Name Update')

    expect(container.querySelectorAll('[aria-label^="Filter by"]').length).toBe(0)
    expect(container.textContent).toContain('Published EnterpriseOne Stacks for your roles')
    const openButtons = [...container.querySelectorAll<HTMLButtonElement>('button')].filter(
      (b) => b.textContent?.trim() === 'Open Stack',
    )
    openButtons[1]!.click()
    await flushMicrotasks()
    root.flush()
    await flushMicrotasks()
    root.flush()

    expect(container.textContent).toContain('240118')
    expect(container.textContent).toContain('All Stacks')
    root.dispose()
  })

  it('shows filters at four visible Stacks and ignores hidden filters when drafts close', async () => {
    const base = createOfflinePlayerHost()
    const { stackListForm, stackListOrchestration } = DEFAULT_STACK_CATALOG_CONFIG
    const rowset = [
      { id: 'one', category: 'Orders' },
      { id: 'two', category: 'Orders' },
      { id: 'three', category: 'Items' },
      { id: 'four', category: 'Items', status: 'DRAFT', mode: 'MUTATION' },
    ]
    const enterpriseOne = {
      ...base,
      client: {
        async invoke(name: string, payload: OrchestrationPayload) {
          if (name === stackListOrchestration) {
            return { ServiceRequest1: { [stackListForm]: { data: { gridData: { rowset } } } } }
          }
          return base.client.invoke(name, payload)
        },
      },
    }
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(<StackPlayerApp enterpriseOne={enterpriseOne} />)
    root.flush()
    await flushMicrotasks()
    root.flush()
    const click = (label: string) => {
      Array.from(container.querySelectorAll('button'))
        .find((b) => b.textContent?.startsWith(label))!
        .click()
      root.flush()
    }
    expect(container.querySelectorAll('[aria-label^="Filter by"]')).toHaveLength(0)
    click('Show drafts')
    expect(container.querySelectorAll('[aria-label^="Filter by"]')).toHaveLength(2)
    click('Action')
    expect(container.textContent).not.toContain('three')
    click('Hide drafts')
    expect(container.querySelectorAll('[aria-label^="Filter by"]')).toHaveLength(0)
    expect(container.textContent).toContain('three')
    root.dispose()
  })

  it('deep-links straight into a specific Stack when initialStackId is given', async () => {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(
      <StackPlayerApp
        enterpriseOne={createOfflinePlayerHost('JDOE')}
        initialStackId="address-book-quick-update"
      />,
    )
    root.flush()
    await flushMicrotasks()
    root.flush()
    await flushMicrotasks()
    root.flush()

    expect(container.textContent).toContain('Address Book details')
    expect(container.textContent).not.toContain('Remix in Studio')
    root.dispose()
  })

  it('reads a valid pinned trust manifest and renders operator-facing errors for malformed ones', async () => {
    const publicKeyHex = 'a'.repeat(64)
    const validRaw = JSON.stringify({
      version: 1,
      publicKeys: { 'pd-key-2026': publicKeyHex },
      allowedEnvironments: ['JPD920'],
    })
    const valid = readPlayerTrustConfiguration({ [TRUST_MANIFEST_GLOBAL]: validRaw })
    expect(valid.error).toBeUndefined()
    expect(valid.verifyOptions?.publicKeys).toEqual({ 'pd-key-2026': publicKeyHex })
    expect(valid.verifyOptions?.allowedEnvironments).toEqual(['JPD920'])

    const invalidRaw = JSON.stringify({
      version: 1,
      publicKeys: { 'pd-key-2026': 'bad-key' },
      allowedEnvironments: ['JPD920'],
    })
    const invalid = readPlayerTrustConfiguration({ [TRUST_MANIFEST_GLOBAL]: invalidRaw })
    expect(invalid.verifyOptions).toBeUndefined()
    expect(invalid.error).toMatch(/trust manifest.*invalid.*64-character hex/i)

    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(
      <StackPlayerApp
        enterpriseOne={createOfflinePlayerHost('JDOE')}
        trustConfigurationError={invalid.error}
      />,
    )
    root.flush()
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('Player trust configuration is invalid')
    expect(container.textContent).toContain('64-character hex Ed25519 public key')
    root.dispose()
  })

  it('shows Remix in Studio only for users with Classic Page UDO Create/Publish authority', async () => {
    const container = document.createElement('div')
    document.body.append(container)
    const base = createOfflinePlayerHost('AUTHOR1')
    const authorE1 = {
      ...base,
      user: {
        ...base.user,
        udoAuthority: { canCreate: true, canPublish: false, canReserve: true },
      },
    }
    const root = createRoot(container)
    root.render(
      <StackPlayerApp enterpriseOne={authorE1} initialStackId="address-book-quick-update" />,
    )
    root.flush()
    await flushMicrotasks()
    root.flush()
    await flushMicrotasks()
    root.flush()

    expect(container.textContent).toContain('Remix in Studio')
    root.dispose()
  })
})
