// @vitest-environment happy-dom
import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { DATA_SERVICE, type EnterpriseOne, type OrchestrationClient } from '@tamesystems/rondo-host'
import {
  createMemoryTagBridge,
  hasLintErrors,
  lintStackSpec,
  parseStackSpec,
  type StackSpec,
} from '@tamesystems/rondo-stacks'

import { StacksWorkbenchApp } from './App.tsx'
import { createOfflineEnterpriseOne } from './dev-mock.ts'
import { DirectAisConnectModal } from './DirectAisConnectModal.tsx'
import { DiscoverPanel } from './DiscoverPanel.tsx'
import { DRAFT_STORAGE_KEY } from './draft-storage.ts'
import { renderIgnitionSimBar } from './IgnitionSimBar.tsx'
import { JdeSetupHealthModal } from './JdeSetupHealthModal.tsx'
import { STACK_TEMPLATES } from './templates.ts'

// happy-dom can't parse the `@layer` rules Remix inserts for `css()`; styles aren't under test here.
const originalInsertRule = Reflect.get(CSSStyleSheet.prototype, 'insertRule') as (
  rule: string,
  index?: number,
) => number
CSSStyleSheet.prototype.insertRule = function safeInsertRule(rule: string, index?: number) {
  try {
    return originalInsertRule.call(this, rule, index)
  } catch {
    return 0
  }
}

const APP_TITLE = 'Lot Desk'

function noScanSpec(): StackSpec {
  return {
    version: 1,
    meta: { id: 'r2-4a-lot-desk', title: APP_TITLE, targets: ['e1', 'android'] },
    initialCard: 'main',
    initialState: {},
    orchestrations: {},
    cards: [
      {
        id: 'main',
        title: 'Pick lot',
        blocks: [
          {
            kind: 'form',
            id: 'frm-1',
            fields: [{ id: 'fld-lot', label: 'Lot', kind: 'text', stateKey: 'lot' }],
            actions: [],
          },
        ],
      },
      { id: 'confirm', title: 'Confirm', blocks: [] },
    ],
  }
}

const roots: ReturnType<typeof createRoot>[] = []
afterEach(() => {
  for (const root of roots.splice(0)) {
    root.dispose()
  }
  document.body.innerHTML = ''
  localStorage.clear()
})

function mount(node: RemixNode): {
  readonly host: HTMLDivElement
  readonly root: ReturnType<typeof createRoot>
} {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  roots.push(root)
  root.render(node)
  root.flush()
  return { host, root }
}

function saveWorkspace(spec: StackSpec): void {
  localStorage.setItem(
    DRAFT_STORAGE_KEY,
    JSON.stringify({ version: 1, selectedId: spec.meta.id, catalog: [spec] }),
  )
}

function savedApp(id: string): StackSpec {
  const saved = JSON.parse(localStorage.getItem(DRAFT_STORAGE_KEY) ?? '{}') as {
    readonly catalog?: readonly { readonly meta: { readonly id: string } }[]
  }
  const parsed = parseStackSpec(saved.catalog?.find((item) => item.meta.id === id))
  if (!parsed.ok) {
    throw new Error(`Saved app ${id} did not parse`)
  }
  return parsed.spec
}

function mountWorkbench(props: Partial<Parameters<typeof StacksWorkbenchApp>[0]['props']> = {}) {
  return mount(
    <StacksWorkbenchApp enterpriseOne={createOfflineEnterpriseOne('BAUSER')} {...props} />,
  )
}

function countOf(haystack: string | null | undefined, needle: string): number {
  return (haystack ?? '').split(needle).length - 1
}

function withExactText(scope: ParentNode, selector: string, text: string): HTMLElement[] {
  return [...scope.querySelectorAll<HTMLElement>(selector)].filter(
    (el) => el.textContent?.trim() === text,
  )
}

function click(scope: ParentNode, selector: string, text: string): void {
  const found = withExactText(scope, selector, text)[0]
  if (found === undefined) {
    throw new Error(`No ${selector} with text "${text}"`)
  }
  found.click()
}

function type(host: HTMLElement, selector: string, value: string): void {
  const input = host.querySelector<HTMLInputElement>(selector)
  if (input === null) {
    throw new Error(`Input ${selector} not found`)
  }
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

const disconnectedE1: EnterpriseOne = {
  user: { userId: 'ATLAS_BA', environment: 'JDV920' },
  client: { invoke: async () => ({}) },
}

describe('Wave R2-4a AT1: Studio shell says app, not Stack', () => {
  it('lists each app in the picker by its title alone, with no card count', () => {
    saveWorkspace(noScanSpec())
    const { host } = mountWorkbench()
    const picker = host.querySelector<HTMLSelectElement>('#stack-picker')
    expect([...(picker?.options ?? [])].map((option) => option.textContent)).toEqual([APP_TITLE])
  })

  it('titles the create screen for a new app and offers the way back to the app', () => {
    saveWorkspace(noScanSpec())
    const { host, root } = mountWorkbench()
    click(host, 'button', '+ New')
    root.flush()
    expect(withExactText(host, 'h2', 'Create a new app')).toHaveLength(1)
    expect(
      withExactText(
        host,
        'p',
        'Pick a ready-made template, connect a JD Edwards orchestration, or import a saved app file.',
      ),
    ).toHaveLength(1)
    expect(withExactText(host, 'button', '← Back to app')).toHaveLength(1)
    expect(host.querySelector('[role="tablist"][aria-label="Create app source"]')).not.toBeNull()
    for (const old of ['Create a new Stack', 'Stack file', 'Back to Stack', 'Blank Stack']) {
      expect(host.textContent, old).not.toContain(old)
    }

    click(host, 'button', '← Back to app')
    root.flush()
    expect(withExactText(host, 'h2', 'Create a new app')).toHaveLength(0)
    expect(host.textContent).toContain(APP_TITLE)
  })

  it('says an app was not found when the link names one this browser lacks', () => {
    const { host } = mountWorkbench({ initialStackId: 'r2-4a-not-saved-here' })
    expect(host.textContent).toContain('App "r2-4a-not-saved-here" was not found')
    expect(host.textContent).toContain(
      'This browser does not have a local draft with that app ID. Open your default app, import a saved .stack.json file, or create a new app.',
    )
    expect(withExactText(host, 'button', 'Open default app')).toHaveLength(1)
    expect(withExactText(host, 'button', 'Create new app')).toHaveLength(1)
    expect(host.textContent).not.toMatch(/\bStack\b/)
  })

  it('says the sample apps were restored after a reset from the app settings', () => {
    saveWorkspace(noScanSpec())
    const { host, root } = mountWorkbench({ initialMode: 'design' })
    click(host, 'button', APP_TITLE)
    root.flush()
    click(host, 'button, [role="tab"], [role="radio"]', 'Advanced')
    root.flush()
    click(host, 'button', 'Reset built-in samples')
    root.flush()
    expect(host.textContent).toContain('Restored built-in sample apps')
    expect(host.textContent).not.toContain('sample Stacks')
  })
})

describe('Wave R2-4a AT1: handheld preview cues', () => {
  function simulator(host: HTMLElement): HTMLElement {
    const panel = host.querySelector<HTMLElement>(
      'aside[aria-label="Android handheld simulator controls"]',
    )
    if (panel === null) {
      throw new Error('Handheld simulator panel not found')
    }
    return panel
  }

  it('says when labels print instead of posing as a button', () => {
    saveWorkspace(noScanSpec())
    const { host } = mountWorkbench({ initialPreview: 'handheld' })
    expect(
      withExactText(simulator(host), 'span', 'Labels print after JDE confirms (ZPL :9100)'),
    ).toHaveLength(1)
    expect(simulator(host).textContent).not.toContain('Simulate label print')
  })

  it('offers to add a scan field to an app that has none, and the app can then be scanned', () => {
    saveWorkspace(noScanSpec())
    const { host, root } = mountWorkbench({ initialPreview: 'handheld' })
    expect(simulator(host).textContent).toContain('No scan field yet — Add scan field')
    expect(simulator(host).querySelector('[aria-label="Simulated barcode value"]')).toBeNull()

    click(simulator(host), 'button', 'Add scan field')
    root.flush()

    expect(simulator(host).textContent).not.toContain('No scan field yet')
    expect(simulator(host).querySelector('[aria-label="Simulated barcode value"]')).not.toBeNull()
    expect(withExactText(simulator(host), 'button', 'Simulate Scan')).toHaveLength(1)

    const saved = savedApp('r2-4a-lot-desk')
    const [first, second] = saved.cards[0]?.blocks ?? []
    expect(first).toMatchObject({
      kind: 'form',
      fields: [{ kind: 'scan', label: 'Scan barcode', stateKey: 'scanInput' }],
    })
    expect(second).toMatchObject({ kind: 'form', id: 'frm-1' })
    expect(saved.cards[1]?.blocks).toEqual([])
    expect(hasLintErrors(lintStackSpec(saved))).toBe(false)
  })

  it('gives the added scan field ids the app does not use yet', () => {
    const spec = noScanSpec()
    const taken: StackSpec = {
      ...spec,
      cards: [
        spec.cards[0]!,
        {
          id: 'confirm',
          title: 'Confirm',
          blocks: [
            {
              kind: 'form',
              id: 'scan-form',
              fields: [{ id: 'scan-field', label: 'Note', kind: 'text', stateKey: 'note' }],
              actions: [],
            },
          ],
        },
      ],
    }
    saveWorkspace(taken)
    const { host, root } = mountWorkbench({ initialPreview: 'handheld' })
    click(simulator(host), 'button', 'Add scan field')
    root.flush()

    const added = savedApp('r2-4a-lot-desk').cards[0]?.blocks[0]
    expect(added).toMatchObject({ kind: 'form', fields: [{ kind: 'scan' }] })
    expect(added?.id).not.toBe('scan-form')
    expect(added?.kind === 'form' ? added.fields[0]?.id : undefined).not.toBe('scan-field')
  })
})

describe('Wave R2-4a AT2: JdeSetupHealthModal', () => {
  async function mountDisconnected(onConnect?: () => void) {
    const mounted = mount(
      <JdeSetupHealthModal
        enterpriseOne={disconnectedE1}
        onClose={() => {}}
        onConnect={onConnect}
      />,
    )
    await vi.waitFor(() => {
      mounted.root.flush()
      expect(mounted.host.textContent).toContain('Not connected to AIS')
    })
    return mounted
  }

  it('marks every check skipped once, without a fix line per check, when AIS is not connected', async () => {
    const { host } = await mountDisconnected()
    const text = host.textContent ?? ''
    expect(text).toContain('Not connected to AIS: 5 checks skipped')
    expect(countOf(text, 'Skipped · not connected')).toBe(5)
    expect(countOf(text, 'Not available on this connection')).toBe(0)
    expect(countOf(text, 'Fix: ')).toBe(0)
    expect(text).toContain(
      'These checks read from an AIS server. Connect AIS, then re-run the checks.',
    )
  })

  it('names what it verifies in JDE terms and uses one verb for connecting', async () => {
    const onConnect = vi.fn()
    const { host } = await mountDisconnected(onConnect)
    const text = host.textContent ?? ''
    expect(text).toContain(
      'to verify orchestration discovery, table reads (F0005), F00165 media objects and the Rondo Player catalog.',
    )
    for (const internal of ['DataBrowse', 'Mode A', 'UDOs', 'Connect to JDE']) {
      expect(text, internal).not.toContain(internal)
    }
    click(host, 'dialog button', 'Connect AIS')
    expect(onConnect).toHaveBeenCalledTimes(1)
  })

  it('reports a fully passing server in JDE terms', async () => {
    const e1: EnterpriseOne = {
      user: { userId: 'CNC_USER', environment: 'JDV920' },
      client: {
        invoke: async () => ({}),
        capabilities: async () => ({ capabilities: ['orchestrator'] }),
        discover: async () =>
          ['USERROLES', 'STACKLIST', 'GETSPEC', 'PUBLISH'].map((suffix) => ({
            name: `E1STACKS_ORCH_${suffix}`,
            description: '',
            inputFormat: 'inputs',
            inputs: [],
            outputs: [],
          })),
        callAISService: async (service) =>
          service === DATA_SERVICE
            ? { fs_DATABROWSE_F0005: { data: { gridData: { rowset: [] } } } }
            : { mediaObjects: [] },
      },
    }
    const { host, root } = mount(<JdeSetupHealthModal enterpriseOne={e1} onClose={() => {}} />)
    await vi.waitFor(() => {
      root.flush()
      expect(host.textContent).toContain('EnterpriseOne AIS and the Rondo Player catalog are ready')
    })
    const text = host.textContent ?? ''
    expect(text).toContain(
      'Orchestration discovery, table reads (F0005), F00165 media objects and the Rondo Player catalog all passed.',
    )
    expect(countOf(text, 'Fix: ')).toBe(0)
    for (const internal of ['DataBrowse', 'Mode A', 'UDOs']) {
      expect(text, internal).not.toContain(internal)
    }
  })

  it('keeps the fix line and the plain status on a connected server that cannot list orchestrations', async () => {
    const e1: EnterpriseOne = {
      user: { userId: 'CNC_USER', environment: 'JDV920' },
      client: {
        invoke: async () => ({}),
        capabilities: async () => ({ capabilities: ['orchestrator'] }),
        callAISService: async (service) =>
          service === DATA_SERVICE
            ? { fs_DATABROWSE_F0005: { data: { gridData: { rowset: [] } } } }
            : { mediaObjects: [] },
      },
    }
    const { host, root } = mount(<JdeSetupHealthModal enterpriseOne={e1} onClose={() => {}} />)
    await vi.waitFor(() => {
      root.flush()
      expect(host.textContent).toContain('Core AIS Connected')
    })
    const text = host.textContent ?? ''
    expect(countOf(text, 'Not available on this connection')).toBe(2)
    expect(text).not.toContain('Skipped · not connected')
    expect(countOf(text, 'Fix: ')).toBe(2)
    expect(text).toContain(
      'Install any missing Rondo Player catalog objects from docs/jde-setup-kit/ to enable live publishing.',
    )
    for (const internal of ['DataBrowse', 'Mode A', 'UDOs']) {
      expect(text, internal).not.toContain(internal)
    }
  })
})

describe('Wave R2-4a AT4: DirectAisConnectModal', () => {
  const DISABLED_HINT = 'Enter the AIS server URL to connect'

  function mountModal() {
    return mount(<DirectAisConnectModal onConnected={() => {}} onClose={() => {}} />)
  }

  function connectButton(host: HTMLElement): HTMLButtonElement {
    const found = withExactText(host, 'button', 'Connect to AIS')[0]
    if (!(found instanceof HTMLButtonElement)) {
      throw new Error('Connect to AIS button not found')
    }
    return found
  }

  it('names both F00950 and F00950W security in the intro', () => {
    const { host } = mountModal()
    expect(
      withExactText(
        host,
        'p',
        'Sign in with your JDE user. Rondo uses your existing roles and F00950 / F00950W (UDO) security. Credentials stay in this tab.',
      ),
    ).toHaveLength(1)
  })

  it('marks sample values as examples and optional fields in lower case', () => {
    const { host } = mountModal()
    const placeholder = (id: string) => host.querySelector(id)?.getAttribute('placeholder') ?? ''
    expect(placeholder('#direct-ais-env')).toBe('e.g. JDV920')
    expect(placeholder('#direct-ais-role')).toBe('e.g. *ALL')
    expect(placeholder('#direct-ais-user')).toBe('')
    expect(host.querySelector('label[for="direct-ais-env"]')?.textContent).toContain(
      'Environment (optional)',
    )
    expect(host.querySelector('label[for="direct-ais-role"]')?.textContent).toContain(
      'Role (optional)',
    )
    expect(host.textContent).not.toContain('(Optional)')
  })

  it('says why Connect to AIS is disabled until the server URL is entered', () => {
    const { host, root } = mountModal()
    expect(connectButton(host).disabled).toBe(true)
    expect(withExactText(host, 'span', DISABLED_HINT)).toHaveLength(1)

    type(host, '#direct-ais-url', 'https://ais.example.com')
    root.flush()
    expect(connectButton(host).disabled).toBe(false)
    expect(host.textContent).not.toContain(DISABLED_HINT)

    type(host, '#direct-ais-url', '   ')
    root.flush()
    expect(connectButton(host).disabled).toBe(true)
    expect(withExactText(host, 'span', DISABLED_HINT)).toHaveLength(1)
  })
})

describe('Wave R2-4a AT5: templates, Discover and Ignition simulator copy', () => {
  const offlineClient: OrchestrationClient = { invoke: async () => ({}) }

  it('names the starter Blank app and files the lighthouse templates under JDE workbenches', () => {
    expect(STACK_TEMPLATES[0]?.title).toBe('Blank app')
    const categories = STACK_TEMPLATES.map((tpl) => tpl.category)
    expect(categories.filter((category) => category === 'JDE workbenches')).toHaveLength(8)
    expect(categories).not.toContain('Real-World BA')
    for (const tpl of STACK_TEMPLATES) {
      expect(`${tpl.title}|${tpl.category}`, tpl.id).not.toMatch(/\bStack\b/)
    }
  })

  it('prefixes the two template filter rows with Target and Type', () => {
    const { host } = mount(<DiscoverPanel client={offlineClient} onCreateStack={() => {}} />)
    const row = (name: string) =>
      host.querySelector<HTMLElement>(`[role="group"][aria-label="${name}"]`)
    const target = row('Filter templates by target')
    const kind = row('Filter templates by type')
    expect(target?.firstElementChild?.textContent).toBe('Target')
    expect(target?.firstElementChild?.tagName).toBe('SPAN')
    expect(kind?.firstElementChild?.textContent).toBe('Type')
    expect(kind?.firstElementChild?.tagName).toBe('SPAN')
    expect(withExactText(kind ?? host, 'button', 'JDE workbenches')).toHaveLength(1)
    expect(host.textContent).toContain('Blank app')
    expect(host.textContent).not.toContain('Real-World BA')
  })

  it('filters the gallery to the JDE workbenches type', () => {
    const { host, root } = mount(<DiscoverPanel client={offlineClient} onCreateStack={() => {}} />)
    click(host, 'button[aria-pressed]', 'JDE workbenches')
    root.flush()
    expect(withExactText(host, 'span', 'Use template →')).toHaveLength(8)
  })

  it('builds a starter app from an orchestration name, with no Stack wording on the way', async () => {
    const onCreateStack = vi.fn()
    const { host, root } = mount(
      <DiscoverPanel client={offlineClient} liveAis onCreateStack={onCreateStack} />,
    )
    const build = withExactText(host, 'button', 'Build starter app')[0]
    expect(build).toBeInstanceOf(HTMLButtonElement)
    expect((build as HTMLButtonElement).disabled).toBe(true)
    expect(host.textContent).toContain('edit the app JSON directly.')
    expect(host.textContent).not.toMatch(/\bStack\b/)

    type(host, '#manual-orch-name', 'ORCH_CUSTOM_CHECK')
    await vi.waitFor(() => {
      root.flush()
      expect(withExactText(host, 'button', 'Build starter app')[0]).toHaveProperty(
        'disabled',
        false,
      )
    })
    click(host, 'button', 'Build starter app')
    expect(onCreateStack).toHaveBeenCalledTimes(1)
  })

  it('labels the Ignition 444 toggle as a session expiry', () => {
    const spec = noScanSpec()
    const bar = (reauthSimulated: boolean) =>
      renderIgnitionSimBar({
        spec,
        bridge: createMemoryTagBridge(),
        gatewayConnected: true,
        perspectiveDark: false,
        reauthSimulated,
        onToggleGateway: () => {},
        onToggleDarkTheme: () => {},
        onToggleReauth: () => {},
        onResetTags: () => {},
        onExit: () => {},
      })
    const { host, root } = mount(bar(false))
    expect(withExactText(host, 'button', 'Simulate session expiry (444)')).toHaveLength(1)
    expect(host.textContent).not.toContain('Re-Auth')

    root.render(bar(true))
    root.flush()
    expect(withExactText(host, 'button', 'Dismiss session expiry (444)')).toHaveLength(1)
    expect(host.textContent).not.toContain('Re-Auth')
  })
})

describe('Wave R3-3 AT1: the Design session is honest before AIS is connected', () => {
  it('marks the session as sample data while the toolbar still offers Connect AIS', () => {
    saveWorkspace(noScanSpec())
    const { host } = mountWorkbench({ initialMode: 'design' })
    expect(withExactText(host, 'button', 'Connect AIS')).toHaveLength(1)
    const chips = [
      ...host.querySelectorAll<HTMLElement>('span[title^="E1 session"], span[title^="Live"]'),
    ]
    expect(chips.map((chip) => chip.textContent)).toEqual([
      'E1 session · JDV920 · BAUSER · *ALL · sample data',
    ])
  })

  it('says the health check probes an AIS session, without claiming one is active', async () => {
    const { host, root } = mount(
      <JdeSetupHealthModal enterpriseOne={disconnectedE1} onClose={() => {}} />,
    )
    await vi.waitFor(() => {
      root.flush()
      expect(host.textContent).toContain('Not connected to AIS')
    })
    expect(host.textContent).toContain(
      'Runs read-only probes against an EnterpriseOne AIS session (never modifies JDE data) to verify',
    )
    expect(host.textContent).not.toContain('your active EnterpriseOne AIS session')
  })
})

describe('Wave R3-3 AT5: the Ignition PLC tags disclosure', () => {
  it('opens from a chevron summary and keeps every tag control inside it', () => {
    const spec: StackSpec = {
      ...noScanSpec(),
      tags: { holdLamp: { label: 'QA hold lamp', mode: 'write', dataType: 'boolean' } },
    }
    const { host } = mount(
      renderIgnitionSimBar({
        spec,
        bridge: createMemoryTagBridge(),
        gatewayConnected: true,
        perspectiveDark: false,
        reauthSimulated: false,
        onToggleGateway: () => {},
        onToggleDarkTheme: () => {},
        onToggleReauth: () => {},
        onResetTags: () => {},
        onExit: () => {},
      }),
    )
    const summary = host.querySelector<HTMLElement>('details > summary')
    expect(summary?.textContent).toBe('PLC tags (1)')
    expect(summary?.querySelectorAll('svg[aria-hidden="true"]')).toHaveLength(1)
    expect(summary?.parentElement?.textContent).toContain('QA hold lamp')
  })
})
