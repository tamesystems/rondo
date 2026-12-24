// @vitest-environment happy-dom
import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import type { EnterpriseOne } from '@tamesystems/rondo-host'
import type { StackSpec } from '@tamesystems/rondo-stacks'

import { StacksWorkbenchApp } from './App.tsx'
import { createOfflineEnterpriseOne } from './dev-mock.ts'
import { DirectAisConnectModal } from './DirectAisConnectModal.tsx'
import { DRAFT_STORAGE_KEY } from './draft-storage.ts'
import { buildHandheldPoReceivingStack } from './handheld-templates.ts'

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

const SUBTITLE = 'Understand and build on your JD Edwards Orchestrations'
const SHARED_DESCRIPTION = 'Move a scanned lot between two warehouse locations.'
const ZPL_CUE = 'Labels print after JDE confirms (ZPL :9100)'
const NO_SCAN_CUE = 'No scan field yet'
const INTRO =
  'Sign in with your JDE user. Rondo uses your existing roles and F00950 / F00950W (UDO) security. Credentials stay in this tab.'

function twoCardSpec(metaDescription: string): StackSpec {
  return {
    version: 1,
    meta: {
      id: 'ui5b2-lot-desk',
      title: 'Lot Desk',
      description: metaDescription,
      targets: ['e1', 'android'],
    },
    initialCard: 'main',
    initialState: {},
    orchestrations: {},
    cards: [
      {
        id: 'main',
        title: 'Pick lot',
        description: SHARED_DESCRIPTION,
        blocks: [
          {
            kind: 'form',
            id: 'frm-1',
            fields: [{ id: 'fld-lot', label: 'Lot', kind: 'text', stateKey: 'lot' }],
            actions: [],
          },
        ],
      },
      {
        id: 'confirm',
        title: 'Confirm',
        description: 'Check the target location before you confirm.',
        blocks: [
          {
            kind: 'form',
            id: 'frm-2',
            fields: [{ id: 'fld-loc', label: 'Location', kind: 'text', stateKey: 'loc' }],
            actions: [],
          },
        ],
      },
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
  vi.unstubAllGlobals()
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

function modeTabs(host: HTMLElement): HTMLElement[] {
  return [
    ...host.querySelectorAll<HTMLElement>(
      '[role="tablist"][aria-label="Active Stack view"] [role="tab"]',
    ),
  ]
}

function toolsMenu(host: HTMLElement): HTMLElement {
  const summary = host.querySelector<HTMLElement>('summary[aria-label="More Stack tools"]')
  if (summary === null) {
    throw new Error('Workbench tools menu not found')
  }
  return summary
}

function type(host: HTMLElement, selector: string, value: string): void {
  const input = host.querySelector<HTMLInputElement>(selector)
  if (input === null) {
    throw new Error(`Input ${selector} not found`)
  }
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('Wave UI-5b2 AT1: Studio shell leads with Orchestrations', () => {
  it('states the L1 promise in the header subtitle', () => {
    const { host } = mountWorkbench()
    expect(withExactText(host, '*', SUBTITLE).length).toBeGreaterThan(0)
    expect(host.textContent).not.toContain('Interactive EnterpriseOne apps')
  })

  it('keeps the subtitle and names the UDO when Studio runs as a JDE page', () => {
    const base = createOfflineEnterpriseOne('BAUSER')
    const e1: EnterpriseOne = {
      ...base,
      user: { ...base.user, activePage: { omwObjectName: 'CP_RONDO_1' } },
    }
    const { host } = mountWorkbench({ enterpriseOne: e1 })
    expect(withExactText(host, '*', `${SUBTITLE} · UDO CP_RONDO_1`).length).toBeGreaterThan(0)
  })

  it('puts Orchestrations first in the mode bar and still opens in Run', () => {
    const { host } = mountWorkbench()
    expect(modeTabs(host).map((tab) => tab.textContent?.trim())).toEqual([
      'Orchestrations',
      'Run',
      'Design',
      'JSON',
    ])
    const selected = modeTabs(host).filter((tab) => tab.getAttribute('aria-selected') === 'true')
    expect(selected.map((tab) => tab.textContent?.trim())).toEqual(['Run'])
  })

  it('labels the workbench menu Tools, so no More button sits outside Orchestrations', () => {
    const { host, root } = mountWorkbench()
    expect(toolsMenu(host).textContent?.trim()).toBe('Tools')
    click(host, '[role="tab"]', 'Orchestrations')
    root.flush()
    expect(host.querySelector('section[aria-label="JDE Orchestrator Studio"]')).not.toBeNull()
    expect(toolsMenu(host).textContent?.trim()).toBe('Tools')
    const outsideOrchestrator = withExactText(host, 'button, summary', 'More').filter(
      (el) => el.closest('section[aria-label="JDE Orchestrator Studio"]') === null,
    )
    expect(outsideOrchestrator).toHaveLength(0)
  })

  it('labels the app picker App', () => {
    const { host } = mountWorkbench()
    expect(host.querySelector('label[for="stack-picker"]')?.textContent?.trim()).toBe('App')
    expect(host.querySelector('#stack-picker')?.getAttribute('aria-label')).toBe('Active app')
  })

  it('says App not found in the picker when the link names an app this browser lacks', () => {
    const { host } = mountWorkbench({ initialStackId: 'ui5b2-not-saved-here' })
    const picker = host.querySelector<HTMLSelectElement>('#stack-picker')
    expect(picker?.disabled).toBe(true)
    expect(picker?.selectedOptions[0]?.textContent).toBe('App not found')
    expect(picker?.textContent).not.toContain('Stack not found')
  })

  it('opens the connection dialog from the JDE connection check when not connected', async () => {
    const e1: EnterpriseOne = {
      user: { userId: 'ATLAS_BA', environment: 'JDV920' },
      client: { invoke: async () => ({}) },
    }
    const { host, root } = mountWorkbench({ enterpriseOne: e1 })
    const menu = toolsMenu(host).closest('details')
    expect(menu?.textContent).not.toContain('AIS Health Check')
    click(menu ?? host, 'button', 'JDE connection check')
    root.flush()
    await vi.waitFor(() => {
      root.flush()
      expect(host.textContent).toContain('Not connected to AIS')
    })
    expect(host.textContent).not.toContain('Connect Studio to JD Edwards AIS')

    click(host, 'dialog button', 'Connect AIS')
    root.flush()
    expect(host.textContent).toContain('Connect Studio to JD Edwards AIS')
    expect(host.textContent).not.toContain('Not connected to AIS')
  })
})

describe('Wave UI-5b2 AT2: Run stage header description', () => {
  it('shows a description once when the app and the open card share it', () => {
    saveWorkspace(twoCardSpec(SHARED_DESCRIPTION))
    const { host } = mountWorkbench()
    expect(host.textContent).toContain('Lot Desk')
    expect(countOf(host.textContent, SHARED_DESCRIPTION)).toBe(1)
  })

  it('keeps the app description when the open card says something else', () => {
    const appDescription = 'Lot moves for the receiving dock.'
    saveWorkspace(twoCardSpec(appDescription))
    const { host } = mountWorkbench()
    expect(countOf(host.textContent, appDescription)).toBe(1)
    expect(countOf(host.textContent, SHARED_DESCRIPTION)).toBe(1)
  })
})

describe('Wave UI-5b2 AT3: handheld preview cues', () => {
  function simulator(host: HTMLElement): HTMLElement {
    const panel = host.querySelector<HTMLElement>(
      'aside[aria-label="Android handheld simulator controls"]',
    )
    if (panel === null) {
      throw new Error('Handheld simulator panel not found')
    }
    return panel
  }

  it('says when labels print and that an app without a scan field has none yet', () => {
    saveWorkspace(twoCardSpec(SHARED_DESCRIPTION))
    const { host } = mountWorkbench({ initialPreview: 'handheld' })
    const panel = simulator(host)
    expect(panel.textContent).toContain(ZPL_CUE)
    expect(panel.textContent).toContain(NO_SCAN_CUE)
    expect(panel.querySelector('[aria-label="Simulated barcode value"]')).toBeNull()
    expect(withExactText(panel, 'button', 'Simulate Scan')).toHaveLength(0)
    expect(withExactText(panel, 'button', 'Simulate Wi-Fi Drop')).toHaveLength(1)
  })

  it('keeps the scan tools and drops the no-scan cue when the app has a scan field', () => {
    saveWorkspace(buildHandheldPoReceivingStack(new Set()))
    const { host } = mountWorkbench({ initialPreview: 'handheld' })
    const panel = simulator(host)
    expect(panel.textContent).toContain(ZPL_CUE)
    expect(panel.textContent).not.toContain(NO_SCAN_CUE)
    expect(panel.querySelector('[aria-label="Simulated barcode value"]')).not.toBeNull()
    expect(withExactText(panel, 'button', 'Simulate Scan')).toHaveLength(1)
  })
})

describe('Wave UI-5b2 AT4: DirectAisConnectModal', () => {
  function mountModal() {
    return mount(<DirectAisConnectModal onConnected={() => {}} onClose={() => {}} />)
  }

  it('opens with the short F00950 / F00950W security intro', () => {
    const { host } = mountModal()
    expect(withExactText(host, 'p', INTRO)).toHaveLength(1)
    expect(host.textContent).not.toContain('Sign in directly to any JD Edwards')
  })

  it('shows this Studio origin beside the CORS note and copies it', async () => {
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const { host, root } = mountModal()
    const origin = withExactText(host, 'code', window.location.origin)[0]
    const row = origin?.parentElement
    expect(row?.textContent).toContain('AIS CORS must allow this Studio origin')

    click(row ?? host, 'button', 'Copy origin')
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(writeText).toHaveBeenCalledWith(window.location.origin)
    await vi.waitFor(() => {
      root.flush()
      expect(withExactText(row ?? host, 'button', 'Copied')).toHaveLength(1)
    })
  })

  it.each([
    [
      'refuses to copy',
      {
        writeText: async () => {
          throw new Error('denied')
        },
      },
    ],
    ['has no clipboard', undefined],
  ])('says so when the browser %s', async (_case, clipboard) => {
    vi.stubGlobal('navigator', { clipboard })
    const { host, root } = mountModal()
    click(host, 'button', 'Copy origin')
    await vi.waitFor(() => {
      root.flush()
      expect(host.textContent).toContain('Could not copy. Select the origin and copy it yourself.')
    })
    expect(withExactText(host, 'button', 'Copied')).toHaveLength(0)
  })

  it('warns before a sign-in to a PY or PD environment and not for DV', () => {
    const { host, root } = mountModal()
    const warnings = () =>
      [...host.querySelectorAll('[role="status"]')]
        .map((el) => el.textContent ?? '')
        .filter((text) => text.includes('looks like a'))
    const headline = (text: string) => withExactText(host, '*', text).length > 0
    expect(warnings()).toEqual([])

    type(host, '#direct-ais-env', 'JDV920')
    root.flush()
    expect(warnings()).toEqual([])

    type(host, '#direct-ais-env', 'JPY920')
    root.flush()
    expect(warnings()).toHaveLength(1)
    expect(headline('JPY920 looks like a prototype (PY) environment')).toBe(true)

    type(host, '#direct-ais-env', 'jpd920')
    root.flush()
    expect(warnings()).toHaveLength(1)
    expect(headline('JPD920 looks like a production (PD) environment')).toBe(true)
    expect(warnings()[0]).toContain('Sign in to a DV environment to build and test.')

    type(host, '#direct-ais-env', '')
    root.flush()
    expect(warnings()).toEqual([])
  })
})
