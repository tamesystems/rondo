// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import {
  TRUST_MANIFEST_GLOBAL,
  type EnterpriseOne,
  type OrchestrationPayload,
} from '@tamesystems/rondo-host'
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
  vi.unstubAllGlobals()
})

/** Offline host whose named catalog orchestration fails the way a JDE call would. */
function hostFailing(orchestration: string, message: string): EnterpriseOne {
  const base = createOfflinePlayerHost('JDOE')
  return {
    ...base,
    client: {
      ...base.client,
      async invoke(name: string, payload: OrchestrationPayload) {
        if (name === orchestration) {
          throw new Error(message)
        }
        return base.client.invoke(name, payload)
      },
    },
  }
}

async function mountPlayer(enterpriseOne: EnterpriseOne) {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  root.render(<StackPlayerApp enterpriseOne={enterpriseOne} />)
  const settle = async () => {
    root.flush()
    await flushMicrotasks()
    root.flush()
  }
  await settle()
  const button = (label: string) =>
    [...container.querySelectorAll<HTMLButtonElement>('button')].filter(
      (b) => b.textContent?.trim() === label,
    )
  return { container, root, settle, button }
}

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
    expect(container.textContent).toContain('Published EnterpriseOne apps for your roles')
    const openButtons = [...container.querySelectorAll<HTMLButtonElement>('button')].filter(
      (b) => b.textContent?.trim() === 'Open',
    )
    openButtons[1]!.click()
    await flushMicrotasks()
    root.flush()
    await flushMicrotasks()
    root.flush()

    expect(container.textContent).toContain('240118')
    expect(container.textContent).toContain('← All apps')
    expect(container.textContent).not.toContain('All Stacks')
    root.dispose()
  })

  it('shows filters at eight visible apps and ignores hidden filters when drafts close', async () => {
    const base = createOfflinePlayerHost()
    const { stackListForm, stackListOrchestration } = DEFAULT_STACK_CATALOG_CONFIG
    const rowset = [
      { id: 'one', category: 'Orders' },
      { id: 'two', category: 'Orders' },
      { id: 'three', category: 'Items' },
      { id: 'four', category: 'Items' },
      { id: 'five', category: 'Orders' },
      { id: 'six', category: 'Orders' },
      { id: 'seven', category: 'Items' },
      { id: 'eight', category: 'Items', status: 'DRAFT', mode: 'MUTATION' },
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
    click('Updates JDE')
    expect(container.textContent).not.toContain('three')
    click('Hide drafts')
    expect(container.querySelectorAll('[aria-label^="Filter by"]')).toHaveLength(0)
    expect(container.textContent).toContain('three')
    root.dispose()
  })

  it('keeps the setup command and raw error out of the catalog error message, inside copyable technical details', async () => {
    const writeText = vi.fn(async (_text: string) => undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const raw = 'Orchestration endpoint not defined: E1STACKS_ORCH_LIST'
    const { container, root, button } = await mountPlayer(
      hostFailing(DEFAULT_STACK_CATALOG_CONFIG.stackListOrchestration, raw),
    )

    const screen = container.querySelector<HTMLElement>('[role="alert"]')!
    const details = screen.querySelector('details')!
    const operatorCopy = [...screen.querySelectorAll('h2, p')]
      .filter((node) => !details.contains(node))
      .map((node) => node.textContent)
      .join(' ')
    expect(operatorCopy).toContain(
      'Your apps could not be loaded. Ask your JDE administrator to check the Rondo catalog setup.',
    )
    expect(operatorCopy).not.toContain('jde:setup-kit')
    expect(operatorCopy).not.toContain('E1STACKS_ORCH_LIST')
    expect(operatorCopy).not.toContain('Stack')
    expect(details.textContent).toContain(raw)
    expect(details.textContent).toContain('pnpm run jde:setup-kit')

    button('Copy details')[0]!.click()
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(writeText.mock.calls[0]![0]).toContain(raw)
    expect(writeText.mock.calls[0]![0]).toContain('pnpm run jde:setup-kit')
    expect(button('Try loading again')).toHaveLength(1)
    root.dispose()
  })

  it('badges write-capable apps as Updates JDE and read-only apps as Read-only in app wording', async () => {
    const base = createOfflinePlayerHost('JDOE')
    const { stackListForm, stackListOrchestration } = DEFAULT_STACK_CATALOG_CONFIG
    const rowset = [
      { id: 'writer', title: 'Hold Release', mode: 'MUTATION' },
      { id: 'reader', title: 'Order Inquiry', mode: 'QUERY' },
    ]
    const { container, root, settle } = await mountPlayer({
      ...base,
      client: {
        ...base.client,
        async invoke(name: string, payload: OrchestrationPayload) {
          if (name === stackListOrchestration) {
            return { ServiceRequest1: { [stackListForm]: { data: { gridData: { rowset } } } } }
          }
          return base.client.invoke(name, payload)
        },
      },
    })

    const cards = [...container.querySelectorAll('article')]
    const badgesOf = (title: string) =>
      [...cards.find((card) => card.textContent?.includes(title))!.querySelectorAll('[title]')].map(
        (badge) => badge.getAttribute('title'),
      )
    expect(badgesOf('Hold Release')).toEqual(['Updates JDE'])
    expect(badgesOf('Order Inquiry')).toEqual(['Read-only'])

    const search = container.querySelector<HTMLInputElement>('#player-search')!
    expect(container.querySelector('label[for="player-search"]')?.textContent).toContain(
      'Find an app by name or category',
    )
    search.value = 'zzz-no-match'
    search.dispatchEvent(new Event('input', { bubbles: true }))
    await settle()
    expect(container.textContent).toContain('No matching apps')
    expect(container.textContent).toContain('No published apps match your search')
    expect(container.textContent).not.toContain('Stack')
    root.dispose()
  })

  it('reports a failed open as Could not open app', async () => {
    const { container, root, settle, button } = await mountPlayer(
      hostFailing(
        DEFAULT_STACK_CATALOG_CONFIG.stackSpecOrchestration,
        'Media Object fetch refused',
      ),
    )

    button('Open')[0]!.click()
    await settle()
    await settle()
    expect(container.textContent).toContain('Could not open app')
    expect(container.textContent).toContain('Media Object fetch refused')
    expect(container.textContent).not.toContain('Could not open Stack')
    root.dispose()
  })

  it('toggles the Personalize panel from a shared Button that reports its expanded state', async () => {
    const { container, root, settle, button } = await mountPlayer(createOfflinePlayerHost('JDOE'))
    button('Open')[0]!.click()
    await settle()
    await settle()

    const toggle = () => button('Personalize')[0]!
    expect(toggle().getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelector('[data-player-personalize]')).toBeNull()
    toggle().click()
    await settle()
    expect(toggle().getAttribute('aria-expanded')).toBe('true')
    expect(container.querySelector('[data-player-personalize]')).not.toBeNull()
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
