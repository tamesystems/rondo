import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { page, userEvent } from 'vite-plus/test/browser'

import { HELD_ORDERS_STACK, LOT_TRANSFER_STACK, type StackSpec } from '@tamesystems/rondo-stacks'
import { color } from '@tamesystems/rondo-ui'

import { StacksWorkbenchApp } from './App.tsx'
import { createOfflineEnterpriseOne } from './dev-mock.ts'
import { DirectAisConnectModal } from './DirectAisConnectModal.tsx'
import { DRAFT_STORAGE_KEY } from './draft-storage.ts'
import { AddOrchestrationModal } from './studio/AddOrchestrationModal.tsx'
import { renderFlowMapView } from './studio/FlowMapView.tsx'
import { STACK_TEMPLATES } from './templates.ts'

const LOT_QA_TITLE = 'Lot Expiration & QA Hold Workbench (P4108)'
const OFFLINE_STATEMENT = 'Device offline — writes queue locally until reconnected'

const cleanups: (() => void)[] = []

afterEach(async () => {
  for (const fn of cleanups.splice(0)) {
    fn()
  }
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
  document.body.style.margin = ''
  localStorage.clear()
  await page.viewport(1280, 800)
})

function nextFrames(count = 6): Promise<void> {
  return new Promise((resolve) => {
    let remaining = count
    const tick = () => {
      remaining -= 1
      if (remaining <= 0) {
        resolve()
      } else {
        requestAnimationFrame(tick)
      }
    }
    requestAnimationFrame(tick)
  })
}

function mount(node: RemixNode) {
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
  return { host, root }
}

function mountWorkbench(
  spec: StackSpec,
  props: Partial<Parameters<typeof StacksWorkbenchApp>[0]['props']>,
) {
  localStorage.setItem(
    DRAFT_STORAGE_KEY,
    JSON.stringify({ version: 1, selectedId: spec.meta.id, catalog: [spec] }),
  )
  return mount(
    <StacksWorkbenchApp enterpriseOne={createOfflineEnterpriseOne('ATLAS_BA')} {...props} />,
  )
}

function buttonByText(scope: ParentNode, text: string): HTMLButtonElement {
  const found = [...scope.querySelectorAll('button')].find((el) => el.textContent?.trim() === text)
  if (!found) {
    throw new Error(`Button "${text}" not found`)
  }
  return found
}

/** Resolves a design token to the colour Chromium actually paints for it. */
function paintedColor(host: HTMLElement, token: string, property: 'color' | 'backgroundColor') {
  const probe = document.createElement('span')
  probe.style[property] = token
  host.append(probe)
  const painted = getComputedStyle(probe)[property]
  probe.remove()
  return painted
}

function within(inner: Element, outer: Element): boolean {
  const a = inner.getBoundingClientRect()
  const b = outer.getBoundingClientRect()
  return (
    a.left >= b.left - 0.5 &&
    a.right <= b.right + 0.5 &&
    a.top >= b.top - 0.5 &&
    a.bottom <= b.bottom + 0.5
  )
}

describe('R5-3 AT1: the connection failure banner holds its Technical details', () => {
  it('opens the raw error inside the banner without widening the dialog', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Failed to fetch')
    })
    const { host, root } = mount(
      <DirectAisConnectModal
        initialEndpoint="https://ais.example.com"
        onConnected={() => undefined}
        onClose={() => undefined}
      />,
    )
    await userEvent.fill(host.querySelector<HTMLInputElement>('#direct-ais-user')!, 'ATLAS_BA')
    await userEvent.fill(host.querySelector<HTMLInputElement>('#direct-ais-password')!, 'secret')
    root.flush()
    await userEvent.click(buttonByText(host, 'Connect to AIS'))
    await vi.waitFor(() => {
      root.flush()
      expect(host.querySelector('[role="alert"] details')).not.toBeNull()
    })
    const alert = host.querySelector<HTMLElement>('[role="alert"]')!
    const details = alert.querySelector('details')!
    const raw = details.querySelector('code')!
    expect(raw.checkVisibility()).toBe(false)
    const closedHeight = alert.getBoundingClientRect().height

    await userEvent.click(details.querySelector('summary')!)
    await nextFrames()
    expect(details.open).toBe(true)
    expect(raw.checkVisibility()).toBe(true)
    expect(alert.getBoundingClientRect().height).toBeGreaterThan(closedHeight)
    expect(within(raw, alert)).toBe(true)
    // The disclosure takes its own row under the guidance, not a column beside it.
    expect(details.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      alert.querySelector('div')!.getBoundingClientRect().bottom - 0.5,
    )
    const dialog = host.querySelector('dialog')!
    expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth)
  })
})

describe('R5-3 AT2: the handheld preview stays inside the device while it queues offline', () => {
  async function fillTransfer(host: HTMLElement) {
    const device = host.querySelector<HTMLElement>('[data-e1-viewport="handheld"]')
    const scope = device ?? host
    for (const [id, value] of [
      ['lot', 'LOT-2601'],
      ['item', 'ITEM-4012'],
      ['from', 'LOC-A01'],
      ['to', 'LOC-B02'],
      ['quantity', '5'],
    ] as const) {
      await userEvent.fill(scope.querySelector<HTMLInputElement>(`#${id}`)!, value)
    }
  }

  it('keeps the confirm dialog at handheld width and counts the queued write on the bezel', async () => {
    const { host, root } = mountWorkbench(LOT_TRANSFER_STACK, {
      initialMode: 'run',
      initialPreview: 'handheld',
    })
    await nextFrames()
    await userEvent.click(buttonByText(host, 'Simulate Offline Queue'))
    root.flush()
    await nextFrames()

    const notice = host.querySelector<HTMLElement>('[data-handheld-offline-sim="true"]')!
    const screen = notice.parentElement!.parentElement!
    const bezel = screen.parentElement!.parentElement!
    expect(getComputedStyle(bezel).width).toBe('348px')
    const statement = [...bezel.querySelectorAll('p')].find(
      (el) => el.textContent === OFFLINE_STATEMENT,
    )!
    expect(statement).toBeDefined()
    expect(within(statement, bezel)).toBe(true)
    expect(statement.scrollWidth).toBeLessThanOrEqual(statement.clientWidth)
    expect(statement.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      screen.getBoundingClientRect().top,
    )
    // The statement pairs an icon and a tint with its words.
    expect(statement.querySelector('svg')).not.toBeNull()
    expect(getComputedStyle(statement).backgroundColor).toBe(
      paintedColor(host, color.warningTint, 'backgroundColor'),
    )

    await fillTransfer(host)
    root.flush()
    await userEvent.click(buttonByText(screen, 'Post transfer'))
    root.flush()
    await nextFrames()
    const dialog = screen.querySelector('dialog')!
    expect(getComputedStyle(dialog).maxWidth).toBe('340px')
    expect(dialog.getBoundingClientRect().width).toBeLessThanOrEqual(340)
    expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth)
    const confirm = buttonByText(dialog, 'Post transfer')
    expect(within(confirm, dialog)).toBe(true)
    expect(within(buttonByText(dialog, 'Cancel'), dialog)).toBe(true)

    await userEvent.click(confirm)
    await vi.waitFor(() => {
      root.flush()
      expect(notice.textContent).toBe('Offline · 1 queued')
    })
    await nextFrames()
    // The longer count still fits the title row of the 360px screen.
    expect(notice.getBoundingClientRect().height).toBeLessThanOrEqual(36)
    expect(screen.scrollWidth).toBeLessThanOrEqual(screen.clientWidth)

    const sidebar = host.querySelector<HTMLElement>(
      'aside[aria-label="Android handheld simulator controls"]',
    )!
    const flush = buttonByText(sidebar, 'Flush queued (1)')
    expect(within(flush, sidebar)).toBe(true)
    await userEvent.click(flush)
    root.flush()
    expect(notice.textContent).toBe('Offline · 0 queued')
  })

  it('leaves the Classic Page confirm dialog at its desktop width', async () => {
    const { host, root } = mountWorkbench(LOT_TRANSFER_STACK, {
      initialMode: 'run',
      initialPreview: 'desktop',
    })
    await nextFrames()
    await fillTransfer(host)
    root.flush()
    await userEvent.click(buttonByText(host, 'Post transfer'))
    root.flush()
    await nextFrames()
    expect(host.querySelector('dialog')!.getBoundingClientRect().width).toBe(520)
  })
})

describe('R5-3 AT3: the app picker shows a long app name at 1000px', () => {
  function lotQaSpec(): StackSpec {
    const spec = STACK_TEMPLATES.map((template) => template.build(new Set())).find(
      (built) => built.meta.title === LOT_QA_TITLE,
    )
    if (!spec) {
      throw new Error(`Template "${LOT_QA_TITLE}" not found`)
    }
    return spec
  }

  function toolbarParts(host: HTMLElement) {
    const picker = host.querySelector<HTMLElement>('label[for="stack-picker"]')!.parentElement!
    const tabs = host.querySelector<HTMLElement>(
      '[role="tablist"][aria-label="Active Stack view"]',
    )!
    const toolbar = tabs.parentElement!
    return { picker, tabs, toolbar, groups: [...toolbar.children] as HTMLElement[] }
  }

  it('gives the picker at least 280px on one toolbar row with nothing clipped', async () => {
    await page.viewport(1000, 760)
    const { host } = mountWorkbench(lotQaSpec(), { initialMode: 'design' })
    await nextFrames()
    const { picker, tabs, toolbar, groups } = toolbarParts(host)
    expect(picker.getBoundingClientRect().width).toBeGreaterThanOrEqual(280)
    expect(getComputedStyle(picker).flexBasis).toBe('260px')

    const top = groups[0]!.getBoundingClientRect().top
    for (const group of groups) {
      expect(Math.abs(group.getBoundingClientRect().top - top)).toBeLessThan(8)
      expect(group.scrollWidth).toBeLessThanOrEqual(group.clientWidth)
      expect(within(group, toolbar)).toBe(true)
    }
    expect(
      [...tabs.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent?.trim()),
    ).toEqual(['Orchestrations', 'Run', 'Design', 'JSON'])
    for (const tab of tabs.querySelectorAll('[role="tab"]')) {
      expect(within(tab, tabs)).toBe(true)
    }
    expect(within(buttonByText(toolbar, 'Export / Deploy'), toolbar)).toBe(true)
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(1000)
  })

  it('keeps the picker and the tabs on one row at 640px with nothing clipped', async () => {
    await page.viewport(640, 760)
    const { host } = mountWorkbench(lotQaSpec(), { initialMode: 'design' })
    await nextFrames()
    const { picker, tabs, toolbar, groups } = toolbarParts(host)
    // 206px before: the picker now holds its 260px basis beside the tabs.
    expect(picker.getBoundingClientRect().width).toBeGreaterThanOrEqual(260)
    expect(
      Math.abs(groups[0]!.getBoundingClientRect().top - tabs.getBoundingClientRect().top),
    ).toBeLessThan(8)
    for (const group of groups) {
      expect(group.scrollWidth).toBeLessThanOrEqual(group.clientWidth)
      expect(within(group, toolbar)).toBe(true)
    }
    // Two rows, as before: the app and its tabs, then the session tools.
    expect(toolbar.getBoundingClientRect().height).toBeLessThanOrEqual(84)
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(640)
  })
})

describe('R5-3 AT4: picked samples and flow arrows carry the brand colour', () => {
  it('tints and borders only the picked sample orchestration', async () => {
    const { host, root } = mount(
      <AddOrchestrationModal
        client={{ invoke: async () => ({}) }}
        existingKeys={[]}
        onAdd={() => undefined}
        onClose={() => undefined}
      />,
    )
    const samples = () => [
      ...host.querySelectorAll<HTMLButtonElement>(
        '[role="group"][aria-label="Sample orchestrations"] button',
      ),
    ]
    await userEvent.click(samples()[1]!)
    root.flush()
    // Move the pointer and focus off the list so neither hover nor focus paints a row.
    await userEvent.click(host.querySelector<HTMLInputElement>('#add-orch-name')!)
    await nextFrames()
    const tint = paintedColor(host, color.brandTint, 'backgroundColor')
    const brand = paintedColor(host, color.brand, 'color')
    const painted = samples().map((el) => {
      const style = getComputedStyle(el)
      return [style.backgroundColor === tint, style.borderTopColor === brand]
    })
    expect(painted).toEqual([
      [false, false],
      [true, true],
      [false, false],
    ])
  })

  it('paints flow map arrowheads the colour of their connector lines', () => {
    const { host } = mount(
      renderFlowMapView({
        spec: HELD_ORDERS_STACK,
        activeCardId: HELD_ORDERS_STACK.initialCard,
        selection: { kind: 'stack' },
        onSelectCard: () => undefined,
        onOpenCardCanvas: () => undefined,
        onSelectEdge: () => undefined,
        onAddCard: () => undefined,
        onClose: () => undefined,
      }),
    )
    const svg = host.querySelector('svg[aria-label="Card workflow transitions diagram"]')!
    const arrowhead = svg.querySelector('marker#rondo-flow-arrow path')!
    const connectors = [...svg.querySelectorAll('path[marker-end="url(#rondo-flow-arrow)"]')]
    expect(connectors.length).toBeGreaterThan(0)
    const brand = paintedColor(host, color.brand, 'color')
    expect(getComputedStyle(arrowhead).fill).toBe(brand)
    for (const connector of connectors) {
      expect(getComputedStyle(connector).stroke).toBe(brand)
    }
  })
})
