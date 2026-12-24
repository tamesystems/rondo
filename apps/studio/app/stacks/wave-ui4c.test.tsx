// @vitest-environment happy-dom
import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import type { EnterpriseOne, OrchestrationClient } from '@tamesystems/rondo-host'
import { createMemoryTagBridge, type StackSpec } from '@tamesystems/rondo-stacks'
import { Icon, tone, type IconName } from '@tamesystems/rondo-ui'

import { DiscoverPanel } from './DiscoverPanel.tsx'
import { renderIgnitionSimBar } from './IgnitionSimBar.tsx'
import { JdeSetupHealthModal } from './JdeSetupHealthModal.tsx'
import { buildLotQaDispositionStack } from './lighthouse-wave3-templates.ts'
import {
  defaultSimulatorConfig,
  RunSimulatorBar,
  wrapSimulatedEnterpriseOne,
} from './RunSimulatorBar.tsx'
import { AiCopilotDrawer, buildCopilotMessages } from './studio/AiCopilotDrawer.tsx'
import { renderCardInspector } from './studio/InspectorParts.tsx'
import { StudioOutlineRail } from './studio/StudioOutlineRail.tsx'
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

const roots: ReturnType<typeof createRoot>[] = []
afterEach(() => {
  for (const root of roots.splice(0)) {
    root.dispose()
  }
  document.body.innerHTML = ''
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

function buttonWithText(scope: ParentNode, text: string): HTMLButtonElement {
  const found = [...scope.querySelectorAll('button')].find((el) => el.textContent?.includes(text))
  if (!found) {
    throw new Error(`Button containing "${text}" not found`)
  }
  return found
}

/** The smallest ancestor of `start` that also contains `text`: the row a control sits in. */
function rowContaining(start: Element, text: string): Element {
  let current: Element | null = start
  while (current !== null && !current.textContent?.includes(text)) {
    current = current.parentElement
  }
  if (current === null) {
    throw new Error(`No ancestor containing "${text}"`)
  }
  return current
}

function countOf(haystack: string | null | undefined, needle: string): number {
  return (haystack ?? '').split(needle).length - 1
}

const SPEC: StackSpec = {
  version: 1,
  meta: { id: 'ui4c', title: 'Receiving Desk', targets: ['e1', 'android'] },
  initialCard: 'main',
  initialState: { scanCode: 'PALLET-SECRET-0042' },
  orchestrations: {
    receive: {
      name: 'ORCH_PO_RECEIVE',
      label: 'Receive PO',
      mode: 'mutation',
      inputFormat: 'inputs',
      declaredInputs: [{ name: 'Order_Number', type: 'String' }],
    },
  },
  tags: {
    weight: { label: 'Scale weight', mode: 'read', dataType: 'number', defaultPath: '[d]L1/Wt' },
    running: { label: 'Line running', mode: 'read', dataType: 'boolean' },
  },
  cards: [
    {
      id: 'main',
      title: 'Receiving',
      blocks: [
        {
          kind: 'form',
          id: 'frm-1',
          fields: [{ id: 'fld-scan', label: 'Scan Pallet', kind: 'text', stateKey: 'scanCode' }],
          actions: [],
        },
      ],
    },
  ],
}

function specWithTargets(targets: NonNullable<StackSpec['meta']['targets']>): StackSpec {
  return { ...SPEC, meta: { ...SPEC.meta, targets } }
}

describe('Wave UI-4c AT1: template copy', () => {
  it('names the triage template an exception-queue workbench, never a dashboard', () => {
    const triage = STACK_TEMPLATES.find((tpl) => tpl.id === 'triage-dashboard')
    expect(triage?.title).toBe('Operations Triage Workbench')
    expect(triage?.category).toBe('Exception queue')
    expect(triage?.build(new Set()).meta.title).toBe('Operations Triage Workbench')
    for (const tpl of STACK_TEMPLATES) {
      const copy = `${tpl.title}|${tpl.category}|${tpl.description}|${JSON.stringify(tpl.build(new Set()))}`
      expect(copy, tpl.id).not.toContain('Dashboard')
    }
  })

  it('promises a confirmed submit, never an atomic post or a single transaction', () => {
    const multiLine = STACK_TEMPLATES.find((tpl) => tpl.id === 'multi-line-entry')
    expect(multiLine?.description).toContain('submit together with operator confirmation')
    const lotQa = JSON.stringify(buildLotQaDispositionStack(new Set()))
    expect(lotQa).toContain('submit together with operator confirmation')
    for (const tpl of STACK_TEMPLATES) {
      const copy = `${tpl.description}|${JSON.stringify(tpl.build(new Set()))}`
      expect(copy, tpl.id).not.toMatch(/atomically|in one transaction/)
    }
  })

  it('words the empty lot table plainly', () => {
    const lotQa = JSON.stringify(buildLotQaDispositionStack(new Set()))
    expect(lotQa).toContain('No lots match this branch/plant.')
    expect(lotQa).not.toContain('No lots matching this branch plant.')
  })
})

describe('Wave UI-4c AT2: IgnitionSimBar', () => {
  function mountSimBar() {
    const bridge = createMemoryTagBridge({
      weight: { value: 12.5, quality: 'good', timestamp: 1 },
      running: { value: false, quality: 'good', timestamp: 1 },
    })
    const mounted = mount(
      renderIgnitionSimBar({
        spec: SPEC,
        bridge,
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
    return { ...mounted, bridge }
  }

  it('starts with the tag simulator collapsed inside a disclosure that names the tag count', () => {
    const { host } = mountSimBar()
    const panel = host.querySelector('details')
    expect(panel).not.toBeNull()
    expect(panel?.open).toBe(false)
    expect(panel?.querySelector('summary')?.textContent).toContain('PLC tags (2)')
    expect(panel?.querySelector('[aria-label="PLC tag value for Scale weight"]')).not.toBeNull()
  })

  it('shows quality once per tag: one select and no second badge', () => {
    const { host } = mountSimBar()
    const select = host.querySelector('select[aria-label="OPC-UA quality for Scale weight"]')
    expect(select).not.toBeNull()
    const row = rowContaining(select!, 'Scale weight')
    expect(row.querySelectorAll('select')).toHaveLength(1)
    expect(countOf(row.textContent, 'GOOD')).toBe(1)
  })

  it('edits a boolean tag with a switch instead of a text box', () => {
    const { host, bridge } = mountSimBar()
    const select = host.querySelector('select[aria-label="OPC-UA quality for Line running"]')
    const row = rowContaining(select!, 'Line running')
    expect(row.querySelector('input')).toBeNull()
    const toggle = row.querySelector<HTMLButtonElement>('button[role="switch"]')
    expect(toggle?.getAttribute('aria-checked')).toBe('false')
    toggle?.click()
    expect(bridge.getSnapshot()['running']).toMatchObject({ value: true, quality: 'good' })
  })
})

describe('Wave UI-4c AT3: JdeSetupHealthModal without an AIS connection', () => {
  it('says it is not connected, marks each check not available with a fix, and offers to connect', async () => {
    const e1: EnterpriseOne = {
      user: { userId: 'ATLAS_BA', environment: 'JDV920' },
      client: { invoke: async () => ({}) },
    }
    const onConnect = vi.fn()
    const { host, root } = mount(
      <JdeSetupHealthModal enterpriseOne={e1} onClose={() => {}} onConnect={onConnect} />,
    )
    await vi.waitFor(() => {
      root.flush()
      expect(host.textContent).toContain('Not connected to AIS')
    })

    const text = host.textContent ?? ''
    expect(text).toContain('JDE connection check')
    expect(text).toContain('Not connected to AIS: 5 checks skipped')
    expect(text).not.toContain('Core AIS Connected')
    expect(countOf(text, 'Not available on this connection')).toBe(5)
    expect(countOf(text, 'Fix: ')).toBe(5)
    expect(text).toContain('Rondo Player catalog orchestrations')
    expect(text).toContain('Table reads and UDCs (F0005)')
    expect(text).not.toContain('Attention')

    buttonWithText(host, 'Connect to JDE').click()
    expect(onConnect).toHaveBeenCalledTimes(1)
  })
})

describe('Wave UI-4c AT4: DiscoverPanel', () => {
  const liveClient: OrchestrationClient = {
    invoke: async () => ({}),
    callAISService: async () => ({}),
    discover: async () => [],
  }

  function tabs(host: HTMLElement): HTMLElement[] {
    return [...host.querySelectorAll<HTMLElement>('[role="tab"]')]
  }

  it('orders the sources JDE data, templates, spreadsheet and opens JDE data on live AIS', () => {
    const { host } = mount(<DiscoverPanel client={liveClient} liveAis onCreateStack={() => {}} />)
    expect(tabs(host).map((tab) => tab.textContent)).toEqual([
      'From JDE data',
      `Templates (${STACK_TEMPLATES.length})`,
      'From Excel / CSV',
    ])
    const selected = tabs(host).filter((tab) => tab.getAttribute('aria-selected') === 'true')
    expect(selected.map((tab) => tab.textContent)).toEqual(['From JDE data'])
    expect(host.textContent).toContain('Start from a live JD Edwards table')
  })

  it('opens templates when the connection is not live AIS', () => {
    const { host } = mount(<DiscoverPanel client={liveClient} onCreateStack={() => {}} />)
    const selected = tabs(host).filter((tab) => tab.getAttribute('aria-selected') === 'true')
    expect(selected.map((tab) => tab.textContent)).toEqual([
      `Templates (${STACK_TEMPLATES.length})`,
    ])
    expect(host.textContent).toContain('Blank Stack')
  })

  it('tucks the by-name builder under a closed disclosure after the table starters', () => {
    const { host } = mount(<DiscoverPanel client={liveClient} liveAis onCreateStack={() => {}} />)
    const disclosure = [...host.querySelectorAll('details')].find(
      (el) => el.querySelector('summary')?.textContent === 'Connect an orchestration by name',
    )
    expect(disclosure).toBeDefined()
    expect(disclosure?.open).toBe(false)
    const nameField = disclosure?.querySelector('#manual-orch-name')
    expect(nameField).not.toBeNull()
    const tableHeading = [...host.querySelectorAll('h2, h3')].find((el) =>
      el.textContent?.includes('Start from a live JD Edwards table'),
    )
    expect(tableHeading).toBeDefined()
    expect(
      tableHeading!.compareDocumentPosition(disclosure!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })
})

describe('Wave UI-4c AT5: RunSimulatorBar', () => {
  const base: EnterpriseOne = {
    user: { userId: 'ATLAS_BA', environment: 'JDV920' },
    client: { invoke: async () => ({}) },
  }

  function leafWithText(host: HTMLElement, text: string): Element | undefined {
    return [...host.querySelectorAll('*')].find(
      (el) => el.children.length === 0 && el.textContent === text,
    )
  }

  it('shows the JDE identity apart from a "Simulating" chip when a network fault is on', () => {
    const { host } = mount(
      <RunSimulatorBar
        base={base}
        config={{ ...defaultSimulatorConfig(base), network: 'error' }}
        onChange={() => {}}
        onReset={() => {}}
      />,
    )
    expect(leafWithText(host, 'JDV920 · ATLAS_BA · role *ALL')).toBeDefined()
    expect(leafWithText(host, 'Simulating: Error reply')).toBeDefined()
    expect(host.textContent).not.toContain('Error reply · JDV920')
  })

  function iconPaths(scope: ParentNode | null | undefined): (string | null)[] {
    return [...(scope?.querySelectorAll('svg path') ?? [])].map((el) => el.getAttribute('d'))
  }

  function simulatingChip(network: 'error' | 'unknown' | 'dryRun'): HTMLElement | null {
    const { host } = mount(
      <RunSimulatorBar
        base={base}
        config={{ ...defaultSimulatorConfig(base), network }}
        onChange={() => {}}
        onReset={() => {}}
      />,
    )
    return host.querySelector<HTMLElement>('span[title^="Simulating:"]')
  }

  it.each([
    { network: 'error', bg: tone.danger.bg, icon: 'xCircle' },
    { network: 'unknown', bg: tone.warning.bg, icon: 'alert' },
    { network: 'dryRun', bg: tone.warning.bg, icon: 'alert' },
  ] as const)('paints the Simulating chip for $network with the $icon icon', (row) => {
    const chip = simulatingChip(row.network)
    expect(chip?.getAttribute('style')).toContain(row.bg)
    const expected: IconName = row.icon
    expect(iconPaths(chip)).toEqual(iconPaths(mount(<Icon name={expected} />).host))
    expect(iconPaths(chip).length).toBeGreaterThan(0)
  })

  it('labels state lineage "Set by:" and "Used by:" and names every tool toggle', () => {
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'r2-5b-lineage', title: 'Receiving Desk' },
      initialCard: 'main',
      initialState: {},
      orchestrations: {},
      cards: [
        {
          id: 'main',
          title: 'Receiving',
          blocks: [
            {
              kind: 'form',
              id: 'frm-1',
              fields: [
                { id: 'fld-scan', label: 'Scan Pallet', kind: 'text', stateKey: 'scanCode' },
              ],
              actions: [
                {
                  id: 'btn-go',
                  label: 'Submit',
                  variant: 'primary',
                  disabled: { op: 'empty', value: { $state: 'scanCode' } },
                  actions: [{ type: 'setState', key: 'scanCode', value: '' }],
                },
              ],
            },
          ],
        },
      ],
    }
    const { host, root } = mount(
      <RunSimulatorBar
        base={base}
        spec={spec}
        config={defaultSimulatorConfig(base)}
        liveState={{ scanCode: '0012' }}
        activeCardId="main"
        onChange={() => {}}
        onReset={() => {}}
        onToggleInspectMode={() => {}}
      />,
    )
    buttonWithText(host, 'Dev tools').click()
    root.flush()
    buttonWithText(host, 'Live state').click()
    root.flush()
    const panel = host.querySelector('[aria-label="Live Stack state"]')
    const chips = [...(panel?.querySelectorAll('button') ?? [])]
      .map((el) => el.textContent ?? '')
      .filter((text) => /^[A-Z][a-z]+(?: by)?: /.test(text))
    expect(chips.length).toBeGreaterThan(1)
    expect(chips.filter((text) => text.startsWith('Set by: ')).length).toBeGreaterThan(0)
    expect(chips.filter((text) => text.startsWith('Used by: ')).length).toBeGreaterThan(0)
    expect(chips.filter((text) => !/^(?:Set|Used) by: /.test(text))).toEqual([])

    const tools = [...host.querySelectorAll('button[aria-pressed]')]
    expect(tools.map((el) => el.textContent)).toEqual([
      'Inspect element',
      'Edge-case check',
      'Live state (1)',
      'Call log',
      'Simulate edge states',
    ])
    expect(tools.map((el) => el.getAttribute('aria-label'))).toEqual(
      tools.map((el) => el.textContent),
    )
  })

  it('shows the identity and no chip on a normal network', () => {
    const { host } = mount(
      <RunSimulatorBar
        base={base}
        config={{ ...defaultSimulatorConfig(base), roles: ['CLERK', 'BUYER'] }}
        onChange={() => {}}
        onReset={() => {}}
      />,
    )
    expect(leafWithText(host, 'JDV920 · ATLAS_BA · role CLERK, BUYER')).toBeDefined()
    expect(host.textContent).not.toContain('Simulating:')
  })

  it('leaves the verify instruction to the recovery banner on a simulated timeout', async () => {
    const wrapped = wrapSimulatedEnterpriseOne(base, {
      ...defaultSimulatorConfig(base),
      network: 'unknown',
    })
    const failure = await wrapped.client.invoke('ORCH_PO_RECEIVE', {}).then(
      () => undefined,
      (caught: unknown) => caught,
    )
    expect(failure).toBeInstanceOf(Error)
    const message = (failure as Error).message
    expect(message).toContain('Simulated network timeout from ORCH_PO_RECEIVE')
    expect(message).not.toMatch(/verify/i)
  })

  it('leads live values with the field label and keeps the state key as a code alias', () => {
    const { host, root } = mount(
      <RunSimulatorBar
        base={base}
        spec={SPEC}
        config={defaultSimulatorConfig(base)}
        liveState={{ scanCode: '0012', draftQty: 4 }}
        onChange={() => {}}
        onReset={() => {}}
        onOverrideStateKey={() => {}}
      />,
    )
    buttonWithText(host, 'Dev tools').click()
    root.flush()
    buttonWithText(host, 'Live state').click()
    root.flush()
    const state = host.querySelector('[aria-label="Live Stack state"]')
    const aliases = [...(state?.querySelectorAll('code') ?? [])].map((el) => el.textContent)
    expect(aliases).toEqual(['(scanCode)', 'draftQty'])
    const alias = state?.querySelector('code')
    expect(alias?.parentElement?.textContent).toBe('Scan Pallet (scanCode)')
    expect(alias?.parentElement?.tagName).not.toBe('CODE')
  })
})

describe('Wave UI-4c AT6: Co-Pilot drawer, outline rail and card inspector', () => {
  const PRIVACY_LINE =
    "Sends your request, recent chat, and this Stack's title, card and selection IDs, service names and field names to your AI provider. Values from failed JD Edwards calls are redacted first."

  it('offers a read-only F41021 lookup prompt and states what is sent', () => {
    mount(
      <AiCopilotDrawer
        spec={SPEC}
        onApplySpec={() => {}}
        onInspectInPatchModal={() => {}}
        onClose={() => {}}
      />,
    )
    const text = document.body.textContent ?? ''
    expect(text).toContain('Add a read-only F41021 lookup for item availability')
    expect(text).not.toContain('zero-orchestration')
    expect(text).toContain(PRIVACY_LINE)
  })

  it('sends only what the privacy line names', () => {
    const sent = JSON.stringify(
      buildCopilotMessages(SPEC, [], 'Add a filter', {
        selection: { kind: 'field', cardId: 'main', formId: 'frm-1', fieldId: 'fld-scan' },
        lastFailedTrace: {
          id: 't1',
          time: '10:00:00',
          orchestration: 'ORCH_PO_RECEIVE',
          mode: 'write',
          status: 'error',
          durationMs: 12,
          inputs: { Order_Number: '00451234' },
          reply: { message: 'Order 00451234 is on hold' },
          errorMessage: 'Order 00451234 is on hold',
        },
      }),
    )
    expect(sent).toContain('Receiving Desk')
    expect(sent).toContain('cards: main')
    expect(sent).toContain('fld-scan')
    expect(sent).toContain('ORCH_PO_RECEIVE')
    expect(sent).toContain('Order_Number')
    expect(sent).toContain('Add a filter')
    expect(sent).not.toContain('PALLET-SECRET-0042')
    expect(sent).not.toContain('Scan Pallet')
    expect(sent).not.toContain('00451234')
  })

  it('uses a short data heading in the outline rail', () => {
    const { host } = mount(
      <StudioOutlineRail
        spec={SPEC}
        activeCard={SPEC.cards[0]!}
        selection={{ kind: 'card', cardId: 'main' }}
        onSelect={() => {}}
        onSelectCard={() => {}}
        onAddOrchestration={() => {}}
        onAddScript={() => {}}
        onOpenAiPrompt={() => {}}
        onOpenPatchPreview={() => {}}
        onOpenCopilot={() => {}}
        onOpenSnapshots={() => {}}
        onOpenPublish={() => {}}
      />,
    )
    expect(host.textContent).toContain('Data (1)')
    expect(host.textContent).not.toContain('Data & orchestrations')
  })

  function voiceLabel(spec: StackSpec, tab: 'setup' | 'advanced'): string | null | undefined {
    const { host } = mount(
      renderCardInspector(spec.cards[0]!, { spec, tab, onPatch: () => {}, onSelect: () => {} }),
    )
    return host.querySelector('label[for="insp-card-speak"]')?.textContent
  }

  it('labels the voice prompt as handheld only when a handheld target is enabled', () => {
    expect(voiceLabel(specWithTargets(['e1', 'android']), 'setup')).toBe('Voice prompt (handheld)')
    expect(voiceLabel(specWithTargets(['e1', 'ios']), 'setup')).toBe('Voice prompt (handheld)')
    expect(voiceLabel(specWithTargets(['e1']), 'advanced')).toBe(
      'Voice prompt (needs a handheld target)',
    )
  })
})
