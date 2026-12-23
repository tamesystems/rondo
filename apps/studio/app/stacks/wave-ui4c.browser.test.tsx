import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import { page } from 'vite-plus/test/browser'

import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { createMemoryTagBridge, type StackSpec } from '@tamesystems/rondo-stacks'

import { renderIgnitionSimBar } from './IgnitionSimBar.tsx'
import {
  defaultSimulatorConfig,
  RunSimulatorBar,
  type SimulatorCallTrace,
} from './RunSimulatorBar.tsx'

const SPEC: StackSpec = {
  version: 1,
  meta: { id: 'ui4c-browser', title: 'Receiving Desk', targets: ['e1', 'ignition'] },
  initialCard: 'main',
  initialState: {},
  orchestrations: {},
  tags: {
    weight: { label: 'Scale weight', mode: 'read', dataType: 'number', defaultPath: '[d]L1/Wt' },
    running: { label: 'Line running', mode: 'read', dataType: 'boolean' },
    recipe: { label: 'Active recipe', mode: 'write', dataType: 'string', defaultPath: '[d]L1/R' },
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

const BASE: EnterpriseOne = {
  user: { userId: 'ATLAS_BA', environment: 'JDV920' },
  client: { invoke: async () => ({}) },
}

const TRACES: readonly SimulatorCallTrace[] = ['t1', 't2'].map((id) => ({
  id,
  time: '10:00:00',
  orchestration: 'ORCH_PO_RECEIVE',
  mode: 'read',
  status: 'ok',
  durationMs: 12,
  inputs: {},
}))

const cleanups: (() => void)[] = []

afterEach(async () => {
  for (const fn of cleanups.splice(0)) {
    fn()
  }
  document.body.innerHTML = ''
  document.body.style.margin = ''
  await page.viewport(1280, 800)
})

function mount(node: RemixNode): { readonly host: HTMLDivElement; readonly flush: () => void } {
  document.body.style.margin = '0'
  const host = document.createElement('div')
  host.style.width = '100vw'
  document.body.append(host)
  const root = createRoot(host)
  root.render(node)
  root.flush()
  cleanups.push(() => {
    root.dispose()
    host.remove()
  })
  return { host, flush: () => root.flush() }
}

function buttonWithText(scope: ParentNode, text: string): HTMLButtonElement {
  const found = [...scope.querySelectorAll('button')].find((el) => el.textContent?.includes(text))
  if (!found) {
    throw new Error(`Button containing "${text}" not found`)
  }
  return found
}

function leafWithText(scope: ParentNode, text: string): HTMLElement {
  const found = [...scope.querySelectorAll<HTMLElement>('*')].find(
    (el) => el.children.length === 0 && el.textContent === text,
  )
  if (!found) {
    throw new Error(`Element with text "${text}" not found`)
  }
  return found
}

function mountSimulator(liveState: Readonly<Record<string, unknown>>) {
  return mount(
    <RunSimulatorBar
      base={BASE}
      spec={SPEC}
      config={{ ...defaultSimulatorConfig(BASE), network: 'error' }}
      connectionLabel="Live AIS"
      traces={TRACES}
      liveState={liveState}
      activeCardId="main"
      onChange={() => {}}
      onReset={() => {}}
      onToggleInspectMode={() => {}}
      onOverrideStateKey={() => {}}
    />,
  )
}

describe('Wave UI-4c AT5 in real Chromium: RunSimulatorBar at 1000px', () => {
  it('keeps the identity, the Simulating chip and every dev tool on one row', async () => {
    await page.viewport(1000, 800)
    const { host } = mountSimulator({ scanCode: '0012', qty: 4, lot: 'L1' })
    const bar = host.querySelector<HTMLElement>('section[aria-label="Run-mode simulator"]')!
    const barRect = bar.getBoundingClientRect()
    expect(barRect.width).toBeLessThanOrEqual(1000)

    const buttons = [...bar.querySelectorAll('button')]
    expect(buttons.map((el) => el.textContent)).toEqual([
      'Inspect element',
      'Edge-case check',
      'Live state (3)',
      'Call log (2)',
      'Simulate edge states',
      'Reset',
      'Hide dev tools',
    ])
    const centres = buttons.map((el) => {
      const rect = el.getBoundingClientRect()
      expect(rect.right, el.textContent ?? '').toBeLessThanOrEqual(barRect.right)
      expect(rect.left, el.textContent ?? '').toBeGreaterThanOrEqual(barRect.left)
      return rect.top + rect.height / 2
    })
    const chip = leafWithText(bar, 'Simulating: Error reply').getBoundingClientRect()
    const identity = leafWithText(bar, 'JDV920 · ATLAS_BA · role *ALL').getBoundingClientRect()
    centres.push(chip.top + chip.height / 2, identity.top + identity.height / 2)
    expect(Math.max(...centres) - Math.min(...centres)).toBeLessThanOrEqual(4)

    expect(chip.width).toBeGreaterThan(0)
    expect(identity.width).toBeGreaterThan(100)
    expect(chip.right).toBeLessThanOrEqual(buttons[0]!.getBoundingClientRect().left)
    expect(barRect.height).toBeLessThanOrEqual(48)
  })

  it('sets live-value labels in the UI font, aliases in mono, inside one scroll region', async () => {
    await page.viewport(1000, 800)
    const liveState = Object.fromEntries(
      ['scanCode', ...Array.from({ length: 30 }, (_, index) => `key${index}`)].map((key) => [
        key,
        'value',
      ]),
    )
    const { host, flush } = mountSimulator(liveState)
    buttonWithText(host, 'Live state').click()
    flush()
    const panel = host.querySelector<HTMLElement>('[aria-label="Live Stack state"]')!
    expect(panel.textContent).toContain('Why controls are shown, hidden, or disabled')

    const alias = [...panel.querySelectorAll('code')].find((el) => el.textContent === '(scanCode)')!
    const label = alias.parentElement!
    expect(label.textContent).toBe('Scan Pallet (scanCode)')
    expect(getComputedStyle(alias).fontFamily).toMatch(/mono/i)
    expect(getComputedStyle(label).fontFamily).not.toMatch(/mono/i)
    expect(getComputedStyle(label).fontFamily).toBe(getComputedStyle(document.body).fontFamily)

    const scrollers = [panel, ...panel.querySelectorAll<HTMLElement>('*')].filter((el) =>
      ['auto', 'scroll'].includes(getComputedStyle(el).overflowY),
    )
    expect(scrollers).toHaveLength(1)
    expect(scrollers[0]!.scrollHeight).toBeGreaterThan(scrollers[0]!.clientHeight)
    expect(scrollers[0]!.contains(alias)).toBe(true)
    expect(scrollers[0]!.textContent).toContain('Why controls are shown, hidden, or disabled')
  })
})

describe('Wave UI-4c AT2 in real Chromium: IgnitionSimBar', () => {
  function mountSimBar() {
    const bridge = createMemoryTagBridge({
      weight: { value: 12.5, quality: 'good', timestamp: 1 },
      running: { value: true, quality: 'uncertain', timestamp: 1 },
      recipe: { value: 'R-100', quality: 'bad', timestamp: 1 },
    })
    return mount(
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
  }

  it('starts collapsed so three tags add one summary line, not three rows, above the HMI frame', async () => {
    await page.viewport(1000, 800)
    const { host } = mountSimBar()
    const bar = host.querySelector<HTMLElement>('[data-ignition-sim-bar="true"]')!
    const input = bar.querySelector<HTMLElement>('[aria-label="PLC tag value for Scale weight"]')!
    expect(input.checkVisibility()).toBe(false)
    expect(bar.getBoundingClientRect().height).toBeLessThanOrEqual(84)
  })

  it('lays each expanded tag out on one compact row', async () => {
    await page.viewport(1000, 800)
    const { host } = mountSimBar()
    const panel = host.querySelector('details')!
    panel.open = true
    const selects = [...panel.querySelectorAll<HTMLElement>('select')]
    expect(selects).toHaveLength(3)
    for (const select of selects) {
      const row = select.closest<HTMLElement>('details > div')!
      const rowRect = row.getBoundingClientRect()
      expect(rowRect.height, row.textContent ?? '').toBeLessThanOrEqual(40)
      const control = row.querySelector<HTMLElement>('input, button[role="switch"]')!
      const parts = [select, control, row.querySelector<HTMLElement>('span')!]
      const centres = parts.map((el) => {
        const rect = el.getBoundingClientRect()
        expect(rect.width).toBeGreaterThan(0)
        return rect.top + rect.height / 2
      })
      expect(Math.max(...centres) - Math.min(...centres)).toBeLessThanOrEqual(6)
    }
  })
})
