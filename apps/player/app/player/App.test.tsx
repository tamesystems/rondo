// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import {
  TRUST_MANIFEST_GLOBAL,
  type EnterpriseOne,
  type OrchestrationPayload,
} from '@tamesystems/rondo-host'
import {
  ADDRESS_BOOK_STACK,
  DEFAULT_STACK_CATALOG_CONFIG,
  HELD_ORDERS_STACK,
  type BindingTouchesSpec,
  type StackSpec,
} from '@tamesystems/rondo-stacks/core'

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

/** Offline host whose role service returns `roles`, signed in with `role` when one is given. */
function hostWithRoles(roles: readonly string[], role?: string): EnterpriseOne {
  const base = createOfflinePlayerHost('JDOE')
  const { userRolesForm, userRolesOrchestration } = DEFAULT_STACK_CATALOG_CONFIG
  const rowset = roles.map((name) => ({ F95921_FRROLE: name }))
  return {
    user: { ...base.user, ...(role === undefined ? {} : { role }) },
    client: {
      async invoke(name: string, payload: OrchestrationPayload) {
        if (name === userRolesOrchestration) {
          return { ServiceRequest1: { [userRolesForm]: { data: { gridData: { rowset } } } } }
        }
        return base.client.invoke(name, payload)
      },
    },
  }
}

/** Offline host whose app list is `rowset`. */
function hostListing(rowset: readonly Record<string, string>[]): EnterpriseOne {
  const base = createOfflinePlayerHost('JDOE')
  const { stackListForm, stackListOrchestration } = DEFAULT_STACK_CATALOG_CONFIG
  return {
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
  }
}

/** The `Program · Reads … · Writes …` line covering every object an app's services declare. */
function touchesOf(spec: StackSpec): string {
  const declared = Object.values(spec.orchestrations).flatMap((binding) => binding.touches ?? [])
  const unique = (pick: (touches: BindingTouchesSpec) => readonly string[]) => [
    ...new Set(declared.flatMap(pick)),
  ]
  const reads = unique((touches) => touches.reads ?? [])
  const writes = unique((touches) => touches.writes ?? [])
  return [
    unique((touches) => (touches.program ? [touches.program] : [])).join(', '),
    reads.length > 0 ? `Reads ${reads.join(', ')}` : '',
    writes.length > 0 ? `Writes ${writes.join(', ')}` : '',
  ]
    .filter((part) => part !== '')
    .join(' · ')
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

  it('names the environment when the catalog is not installed and keeps commands out of the copyable details', async () => {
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
      "Rondo apps aren't set up on JDV920 yet. Ask your JDE administrator to install the Rondo catalog.",
    )
    expect(operatorCopy).not.toContain("JD Edwards didn't respond")
    expect(operatorCopy).not.toContain('jde:setup-kit')
    expect(operatorCopy).not.toContain('E1STACKS_ORCH_LIST')
    expect(operatorCopy).not.toContain('Stack')
    expect(details.textContent).toBe(
      `Technical detailsCould not load Stacks for role BUYER: ${raw}`,
    )
    expect(details.textContent).not.toContain('`')
    expect(details.textContent).not.toContain('pnpm')

    button('Copy details')[0]!.click()
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(writeText.mock.calls[0]![0]).toBe(`Could not load Stacks for role BUYER: ${raw}`)
    expect(button('Try loading again')).toHaveLength(1)
    root.dispose()
  })

  it('says JD Edwards did not respond when the catalog fails for any other reason', async () => {
    const raw = 'Request timed out after 30000 ms'
    const { container, root, button } = await mountPlayer(
      hostFailing(DEFAULT_STACK_CATALOG_CONFIG.stackListOrchestration, raw),
    )

    const screen = container.querySelector<HTMLElement>('[role="alert"]')!
    const details = screen.querySelector('details')!
    const operatorCopy = [...screen.querySelectorAll('h2, p')]
      .filter((node) => !details.contains(node))
      .map((node) => node.textContent)
      .join(' ')
    expect(operatorCopy).toContain("JD Edwards didn't respond. Check your sign-in and try again.")
    expect(operatorCopy).not.toContain("aren't set up")
    expect(operatorCopy).not.toContain(raw)
    expect(details.textContent).toBe(
      `Technical detailsCould not load Stacks for role BUYER: ${raw}`,
    )
    expect(button('Try loading again')).toHaveLength(1)
    root.dispose()
  })

  it('falls back to the loaded roles when the sign-in carries none: the first in the header, every one in the confirm dialog', async () => {
    // Inside JD Edwards the compact header carries the environment, user and role chip.
    vi.stubGlobal('AISProxy', { callOrchestration: () => undefined })
    vi.stubGlobal('getUserId', () => 'JDOE')
    const headerChip = (container: HTMLElement) => container.querySelector('header')!.textContent

    const two = await mountPlayer(hostWithRoles(['BUYER', 'AP_CLERK']))
    expect(headerChip(two.container)).toContain('JDV920 · JDOE · BUYER +1')

    // The opened app's write confirmation names every role the user acts under.
    two.button('Open')[1]!.click()
    await two.settle()
    await two.settle()
    const setField = (id: string, value: string) => {
      const input = two.container.querySelector<HTMLInputElement>(`#${id}`)!
      input.value = value
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }
    setField('ab-number', '4242')
    setField('ab-name', 'Acme Manufacturing')
    await two.settle()
    two.button('Update Address Book')[0]!.click()
    await two.settle()
    expect(
      two.container.querySelector('[role="group"][aria-label="Target environment and user"]')
        ?.textContent,
    ).toBe('EnvironmentJDV920UserJDOERoleBUYER, AP_CLERK')
    expect(
      two.container.querySelector('[role="group"][aria-label="JD Edwards objects"]')?.textContent,
    ).toBe('JDE objectsP01012 · Writes F0101')
    expect(two.container.querySelector('dl[aria-label="Record details"]')?.textContent).toBe(
      'Address Number4242Alpha NameAcme Manufacturing',
    )
    two.root.dispose()

    const one = await mountPlayer(hostWithRoles(['BUYER']))
    expect(headerChip(one.container)).toContain('JDV920 · JDOE · BUYER')
    expect(headerChip(one.container)).not.toContain('BUYER +')
    expect(one.container.textContent).toContain('P4210 · Reads F4201 · Writes F4201, F4211')
    expect(one.container.textContent).toContain('P01012 · Writes F0101')
    one.root.dispose()

    // A role from the sign-in itself always wins over the loaded list.
    const signedIn = await mountPlayer(hostWithRoles(['BUYER', 'AP_CLERK'], 'WHSE_LEAD'))
    expect(headerChip(signedIn.container)).toContain('JDV920 · JDOE · WHSE_LEAD')
    expect(headerChip(signedIn.container)).not.toContain('BUYER')
    signedIn.root.dispose()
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

  it('lists each offline demo app with exactly the JDE objects its services declare', async () => {
    const { stackListForm, stackListOrchestration } = DEFAULT_STACK_CATALOG_CONFIG
    const reply = (await createOfflinePlayerHost().client.invoke(stackListOrchestration, {})) as {
      ServiceRequest1: Record<string, { data: { gridData: { rowset: Record<string, string>[] } } }>
    }
    const rows = reply.ServiceRequest1[stackListForm]!.data.gridData.rowset
    const listed = (spec: StackSpec) =>
      rows.find((row) => row['F55STACKS_KY'] === spec.meta.id)?.['F55STACKS_OBJ']

    expect(touchesOf(HELD_ORDERS_STACK)).toBe('P4210 · Reads F4201 · Writes F4201, F4211')
    expect(listed(HELD_ORDERS_STACK)).toBe(touchesOf(HELD_ORDERS_STACK))
    expect(touchesOf(ADDRESS_BOOK_STACK)).toBe('P01012 · Writes F0101')
    expect(listed(ADDRESS_BOOK_STACK)).toBe(touchesOf(ADDRESS_BOOK_STACK))
    expect(rows).toHaveLength(2)
  })

  it('tells a user with no published apps to ask their JDE administrator, without a search to clear', async () => {
    const { container, root, button } = await mountPlayer(hostListing([]))

    const empty = container.querySelector<HTMLElement>('main [role="status"]:has(h2)')!
    expect(empty.querySelector('h2')?.textContent).toBe('No apps yet')
    expect(empty.querySelector('p')?.textContent).toBe(
      'No apps are published for your roles on JDV920. Ask your JDE administrator to publish an app for one of your roles.',
    )
    expect(container.textContent).not.toContain('No matching apps')
    expect(button('Clear search')).toHaveLength(0)
    expect(container.querySelectorAll('article')).toHaveLength(0)
    root.dispose()
  })

  it('says no apps match the filters when a filter hides every app, with no search to clear', async () => {
    const rowset = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'].map((id) => ({
      id,
      category: 'Orders',
      mode: 'MUTATION',
    }))
    const { container, root, settle, button } = await mountPlayer(hostListing(rowset))
    expect(container.querySelectorAll('article')).toHaveLength(8)

    const readOnly = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.startsWith('Read-only'),
    )!
    readOnly.click()
    await settle()
    const empty = container.querySelector<HTMLElement>('main [role="status"]:has(h2)')!
    expect(empty.querySelector('h2')?.textContent).toBe('No matching apps')
    expect(empty.querySelector('p')?.textContent).toBe('No published apps match these filters.')
    expect(container.textContent).not.toContain('Ask your JDE administrator')
    expect(button('Clear search')).toHaveLength(0)
    expect(container.querySelectorAll('article')).toHaveLength(0)
    root.dispose()
  })

  it('says nothing matches an active search and brings every app back with Clear search', async () => {
    const { container, root, settle, button } = await mountPlayer(createOfflinePlayerHost('JDOE'))
    const search = () => container.querySelector<HTMLInputElement>('#player-search')!
    expect(container.querySelectorAll('article')).toHaveLength(2)

    search().value = 'zzz-no-match'
    search().dispatchEvent(new Event('input', { bubbles: true }))
    await settle()
    const empty = container.querySelector<HTMLElement>('main [role="status"]:has(h2)')!
    expect(empty.querySelector('h2')?.textContent).toBe('No matching apps')
    expect(empty.querySelector('p')?.textContent).toBe('No published apps match your search.')
    expect(container.textContent).not.toContain('Ask your JDE administrator')
    expect(container.querySelectorAll('article')).toHaveLength(0)

    expect(button('Clear search')).toHaveLength(1)
    button('Clear search')[0]!.click()
    await settle()
    expect(search().value).toBe('')
    expect(container.querySelectorAll('article')).toHaveLength(2)
    expect(container.textContent).not.toContain('No matching apps')
    root.dispose()
  })

  it('shows a one-sentence catalog card subtitle without its closing period, and leaves longer copy and an ellipsis as published', async () => {
    const published = [
      ['lot', 'Moves a scanned lot between warehouse locations.'],
      ['held', 'Query held orders and release approved holds'],
      ['two', 'Review held orders. Release the approved ones.'],
      ['busy', 'Loads the open orders for your branch…'],
      ['trail', 'Orders, holds and more...'],
    ] as const
    const { container, root, settle } = await mountPlayer(
      hostListing(
        published.map(([id, description]) => ({
          F55STACKS_KY: id,
          F55STACKS_DL01: `App ${id}`,
          F55STACKS_DESC: description,
          F55STACKS_OBNM: `STACK|${id}`,
          F55STACKS_MODE: 'QUERY',
        })),
      ),
    )
    const subtitles = () =>
      Object.fromEntries(
        [...container.querySelectorAll('article')].map((card) => [
          card.querySelector('h2')?.textContent,
          card.querySelector('h2 + p')?.textContent,
        ]),
      )
    expect(subtitles()).toEqual({
      'App lot': 'Moves a scanned lot between warehouse locations',
      'App held': 'Query held orders and release approved holds',
      'App two': 'Review held orders. Release the approved ones.',
      'App busy': 'Loads the open orders for your branch…',
      'App trail': 'Orders, holds and more...',
    })

    // Search still matches the subtitle as it was published.
    const search = container.querySelector<HTMLInputElement>('#player-search')!
    search.value = 'warehouse locations.'
    search.dispatchEvent(new Event('input', { bubbles: true }))
    await settle()
    expect(Object.keys(subtitles())).toEqual(['App lot'])
    root.dispose()
  })

  it('adds the JDE objects an app touches after the running app header subtitle, and nothing when the catalog lists none', async () => {
    const openApp = async (player: Awaited<ReturnType<typeof mountPlayer>>) => {
      const card = [...player.container.querySelectorAll('article')].find((article) =>
        article.textContent?.includes(HELD_ORDERS_STACK.meta.title),
      )!
      ;[...card.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Open')!.click()
      await player.settle()
      await player.settle()
      expect(player.container.textContent).toContain('← All apps')
      return [...player.container.querySelectorAll('header p')].map((line) => line.textContent)
    }

    const listed = await mountPlayer(createOfflinePlayerHost('JDOE'))
    expect(listed.container.querySelector('header p')?.textContent).toBe(
      'Published EnterpriseOne apps for your roles',
    )
    expect(await openApp(listed)).toEqual([
      'Query held orders and release approved holds',
      'P4210 · Reads F4201 · Writes F4201, F4211',
    ])
    listed.root.dispose()

    const unlisted = await mountPlayer(
      hostListing([
        {
          F55STACKS_KY: HELD_ORDERS_STACK.meta.id,
          F55STACKS_DL01: HELD_ORDERS_STACK.meta.title,
          F55STACKS_OBNM: 'STACK|HELD_ORDERS',
          F55STACKS_MODE: 'MUTATION',
        },
      ]),
    )
    expect(await openApp(unlisted)).toEqual(['Query held orders and release approved holds'])
    unlisted.root.dispose()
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
