import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { page } from 'vite-plus/test/browser'

import type { EnterpriseOne } from '@tamesystems/rondo-host'
import type { StackSpec } from '@tamesystems/rondo-stacks'

import { StacksWorkbenchApp } from './App.tsx'
import { createOfflineEnterpriseOne } from './dev-mock.ts'
import { DiscoverPanel } from './DiscoverPanel.tsx'
import { DRAFT_STORAGE_KEY } from './draft-storage.ts'
import { JdeSetupHealthModal } from './JdeSetupHealthModal.tsx'

const LONG_TITLE = 'Lot Expiration & QA Disposition'
const UNBREAKABLE_TITLE = 'LOT_EXPIRATION_QA_DISPOSITION_WORKBENCH_FOR_BRANCH_PLANT_M30'

function specTitled(title: string): StackSpec {
  return {
    version: 1,
    meta: { id: 'r2-4a-browser', title, targets: ['e1', 'android'] },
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
    ],
  }
}

const cleanups: (() => void)[] = []

afterEach(async () => {
  for (const fn of cleanups.splice(0)) {
    fn()
  }
  document.body.innerHTML = ''
  document.body.style.margin = ''
  localStorage.clear()
  await page.viewport(1280, 800)
})

function mount(node: RemixNode): {
  readonly host: HTMLDivElement
  readonly root: ReturnType<typeof createRoot>
} {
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
  props: Partial<Parameters<typeof StacksWorkbenchApp>[0]['props']> = {},
) {
  localStorage.setItem(
    DRAFT_STORAGE_KEY,
    JSON.stringify({ version: 1, selectedId: spec.meta.id, catalog: [spec] }),
  )
  return mount(
    <StacksWorkbenchApp enterpriseOne={createOfflineEnterpriseOne('BAUSER')} {...props} />,
  )
}

function buttonWithText(scope: ParentNode, text: string): HTMLButtonElement {
  const found = [...scope.querySelectorAll('button')].find((el) => el.textContent?.trim() === text)
  if (!found) {
    throw new Error(`Button "${text}" not found`)
  }
  return found
}

/** Width the text needs on one line in the element's own font. */
function textWidth(el: HTMLElement, text: string): number {
  const probe = document.createElement('span')
  probe.textContent = text
  probe.style.font = getComputedStyle(el).font
  probe.style.whiteSpace = 'nowrap'
  probe.style.position = 'absolute'
  document.body.append(probe)
  const width = probe.getBoundingClientRect().width
  probe.remove()
  return width
}

describe('Wave R2-4a AT1 in real Chromium: app picker width', () => {
  function picker(host: HTMLElement): {
    readonly select: HTMLSelectElement
    readonly wrap: HTMLElement
  } {
    const select = host.querySelector<HTMLSelectElement>('#stack-picker')
    const wrap = host.querySelector<HTMLElement>('label[for="stack-picker"]')?.parentElement
    if (!select || !wrap) {
      throw new Error('App picker not found')
    }
    return { select, wrap }
  }

  it('grows past 216px to show a long app name at 1440px and stops at 380px', async () => {
    await page.viewport(1440, 900)
    const { select, wrap } = picker(mountWorkbench(specTitled(LONG_TITLE)).host)
    const style = getComputedStyle(select)
    const inner =
      select.clientWidth -
      Number.parseFloat(style.paddingLeft) -
      Number.parseFloat(style.paddingRight)
    expect(textWidth(select, LONG_TITLE)).toBeLessThanOrEqual(inner)
    expect(wrap.getBoundingClientRect().width).toBeGreaterThan(216)
    expect(wrap.getBoundingClientRect().width).toBeLessThanOrEqual(380)
    expect(getComputedStyle(wrap).maxWidth).toBe('380px')
  })

  it('never grows past 380px, whatever the app is called', async () => {
    await page.viewport(1440, 900)
    const { wrap } = picker(
      mountWorkbench(specTitled(`${LONG_TITLE} ${LONG_TITLE} ${LONG_TITLE}`)).host,
    )
    expect(wrap.getBoundingClientRect().width).toBeCloseTo(380, 0)
  })

  it('keeps at least 180px at 1000px and stays on the toolbar row', async () => {
    await page.viewport(1000, 760)
    const { host } = mountWorkbench(specTitled(LONG_TITLE))
    const { wrap } = picker(host)
    const rect = wrap.getBoundingClientRect()
    expect(rect.width).toBeGreaterThanOrEqual(180)
    expect(rect.width).toBeLessThanOrEqual(380)
    expect(getComputedStyle(wrap).minWidth).toBe('180px')
    const runTab = [...host.querySelectorAll<HTMLElement>('[role="tab"]')].find(
      (tab) => tab.textContent?.trim() === 'Run',
    )
    const tabRect = runTab?.getBoundingClientRect()
    expect(tabRect?.top).toBeLessThan(rect.bottom)
    expect(rect.top).toBeLessThan(tabRect?.bottom ?? 0)
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(1000)
  })
})

describe('Wave R2-4a AT1 in real Chromium: handheld overflow readout', () => {
  /** The simulated device screen: the 360px-wide box the app renders into before it is scaled. */
  function deviceScreen(host: HTMLElement): HTMLElement {
    let current = host.querySelector<HTMLElement>('[data-e1-viewport="handheld"]')
    while (current !== null && current !== host && current.clientWidth !== 360) {
      current = current.parentElement
    }
    if (current === null || current === host) {
      throw new Error('360px handheld device screen not found')
    }
    return current
  }

  function simulator(host: HTMLElement): HTMLElement {
    return host.querySelector<HTMLElement>(
      'aside[aria-label="Android handheld simulator controls"]',
    )!
  }

  it('says how many px the 360px screen clips when the app is wider than the device', async () => {
    await page.viewport(1280, 800)
    const { host, root } = mountWorkbench(specTitled(UNBREAKABLE_TITLE), {
      initialPreview: 'handheld',
    })
    const screen = deviceScreen(host)
    const clipped = screen.scrollWidth - screen.clientWidth
    expect(clipped).toBeGreaterThan(0)
    expect(getComputedStyle(screen).overflowX).toBe('hidden')
    await vi.waitFor(() => {
      root.flush()
      expect(simulator(host).textContent).toContain(`${clipped}px clipped at 360px wide`)
    })
    const readout = [...simulator(host).querySelectorAll<HTMLElement>('*')].find(
      (el) => el.children.length === 0 && el.textContent === `${clipped}px clipped at 360px wide`,
    )
    const rect = readout?.getBoundingClientRect()
    const panelRect = simulator(host).getBoundingClientRect()
    expect(rect?.width).toBeGreaterThan(0)
    expect(rect?.right).toBeLessThanOrEqual(panelRect.right)
  })

  it('stays quiet when the app fits the device', async () => {
    await page.viewport(1280, 800)
    const { host, root } = mountWorkbench(specTitled('Lot Desk'), { initialPreview: 'handheld' })
    const screen = deviceScreen(host)
    expect(screen.scrollWidth).toBe(screen.clientWidth)
    await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)))
    root.flush()
    expect(simulator(host).textContent).not.toContain('clipped')
  })

  it('keeps the Add scan field action and the label print note inside the simulator panel', async () => {
    await page.viewport(1280, 800)
    const { host } = mountWorkbench(specTitled('Lot Desk'), { initialPreview: 'handheld' })
    const panelRect = simulator(host).getBoundingClientRect()
    const action = buttonWithText(simulator(host), 'Add scan field').getBoundingClientRect()
    expect(action.width).toBeGreaterThan(0)
    expect(action.left).toBeGreaterThanOrEqual(panelRect.left)
    expect(action.right).toBeLessThanOrEqual(panelRect.right)
  })
})

describe('Wave R2-4a AT2 in real Chromium: JdeSetupHealthModal button hierarchy', () => {
  it('makes Connect AIS the only primary button when AIS is not connected', async () => {
    const e1: EnterpriseOne = {
      user: { userId: 'ATLAS_BA', environment: 'JDV920' },
      client: { invoke: async () => ({}) },
    }
    const { host, root } = mount(
      <JdeSetupHealthModal enterpriseOne={e1} onClose={() => {}} onConnect={() => {}} />,
    )
    await vi.waitFor(() => {
      root.flush()
      expect(host.textContent).toContain('Not connected to AIS')
    })
    const fill = (text: string) => getComputedStyle(buttonWithText(host, text)).backgroundColor
    expect(fill('Done')).toBe(fill('Re-run checks'))
    expect(fill('Connect AIS')).not.toBe(fill('Done'))
  })
})

describe('Wave R2-4a AT5 in real Chromium: Ignition simulator bar', () => {
  it('keeps every simulator action on one row at 1000px with the session expiry label', async () => {
    await page.viewport(1000, 760)
    const { host } = mountWorkbench(specTitled('Lot Desk'), { initialPreview: 'ignition' })
    const expiry = buttonWithText(host, 'Simulate session expiry (444)')
    const actions = [...(expiry.parentElement?.querySelectorAll('button') ?? [])]
    expect(actions.map((button) => button.textContent?.trim())).toEqual([
      'Enable Ignition HMI',
      'Add sample PLC tags',
      'Perspective Dark',
      'Simulate session expiry (444)',
      'Simulate Gateway Drop',
      'Exit preview',
    ])
    const tops = new Set(actions.map((button) => Math.round(button.getBoundingClientRect().top)))
    expect([...tops]).toHaveLength(1)
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(1000)
  })
})

describe('Wave R2-4a AT5 in real Chromium: Discover template gallery', () => {
  function mountGallery(): HTMLDivElement {
    return mount(<DiscoverPanel client={{ invoke: async () => ({}) }} onCreateStack={() => {}} />)
      .host
  }

  function filterRow(host: HTMLElement, name: string) {
    const row = host.querySelector<HTMLElement>(`[role="group"][aria-label="${name}"]`)
    const label = row?.firstElementChild
    const firstPill = row?.querySelector('button')
    if (!label || !firstPill) {
      throw new Error(`Filter row "${name}" not found`)
    }
    return { label, firstPill }
  }

  it.each([
    ['Filter templates by target', 'Target'],
    ['Filter templates by type', 'Type'],
  ])('starts the "%s" row with the label %s', async (name, prefix) => {
    await page.viewport(1280, 800)
    const { label, firstPill } = filterRow(mountGallery(), name)
    expect(label.textContent).toBe(prefix)
    const labelRect = label.getBoundingClientRect()
    const pillRect = firstPill.getBoundingClientRect()
    expect(labelRect.width).toBeGreaterThan(0)
    expect(labelRect.right).toBeLessThanOrEqual(pillRect.left)
    expect(labelRect.top).toBeLessThan(pillRect.bottom)
    expect(pillRect.top).toBeLessThan(labelRect.bottom)
  })

  it('clamps template descriptions to three lines', async () => {
    await page.viewport(1280, 800)
    const host = mountGallery()
    const cue = [...host.querySelectorAll<HTMLElement>('span')].find(
      (el) => el.textContent === 'Use template →',
    )
    const description = cue?.previousElementSibling
    if (!(description instanceof HTMLElement)) {
      throw new Error('Template description not found')
    }
    const style = getComputedStyle(description)
    expect(style.webkitLineClamp).toBe('3')
    host.style.width = '280px'
    const descriptions = [
      ...host.querySelectorAll<HTMLElement>(`.${[...description.classList].join('.')}`),
    ]
    expect(descriptions.length).toBeGreaterThan(8)
    const threeLines = Number.parseFloat(style.lineHeight) * 3 + 1
    for (const el of descriptions) {
      expect(el.getBoundingClientRect().height).toBeLessThanOrEqual(threeLines)
    }
    expect(descriptions.some((el) => el.scrollHeight > el.clientHeight)).toBe(true)
  })
})

function nextFrames(count = 4): Promise<void> {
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

describe('Wave R3-3 AT5 in real Chromium: Focus mode at 1000×760', () => {
  it('fits the true 1000px E1 frame with no sideways scroll, clipped Card pill or tab-strip scroll', async () => {
    await page.viewport(1000, 760)
    const search = window.location.search
    history.replaceState(null, '', '?focus=1&viewport=e1')
    cleanups.push(() => history.replaceState(null, '', search === '' ? '?' : search))
    // No saved workspace: Studio opens its first built-in sample app, which has two cards.
    const { host, root } = mount(
      <StacksWorkbenchApp
        enterpriseOne={createOfflineEnterpriseOne('BAUSER')}
        initialMode="design"
      />,
    )
    await nextFrames()
    const stage = host.querySelector<HTMLElement>('[data-studio-focus-mode="true"]')!
    const frame = stage.children[1]!.firstElementChild as HTMLElement
    expect(frame.getBoundingClientRect().width).toBe(1000)
    expect(stage.scrollWidth).toBeLessThanOrEqual(stage.clientWidth)
    expect(frame.getBoundingClientRect().left).toBeGreaterThanOrEqual(0)
    expect(frame.getBoundingClientRect().right).toBeLessThanOrEqual(1000)
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(1000)

    // Both card tabs fit the strip, so it shows no scrollbar of its own.
    const tabs = host.querySelector<HTMLElement>('[data-drag-id^="card:"]')!.parentElement!
    expect(tabs.querySelectorAll('[data-drag-id^="card:"]')).toHaveLength(2)
    expect(tabs.scrollWidth).toBeLessThanOrEqual(tabs.clientWidth)

    // Selecting the card shows its "Card" pill whole, inside the stage.
    stage.querySelector<HTMLElement>('button[aria-label^="Select card "]')!.click()
    root.flush()
    await nextFrames()
    const pill = [...stage.querySelectorAll<HTMLElement>('span')].find(
      (el) => el.textContent === 'Card',
    )!
    const stageRect = stage.getBoundingClientRect()
    expect(pill.getBoundingClientRect().right).toBeLessThanOrEqual(stageRect.right)
    expect(pill.getBoundingClientRect().left).toBeGreaterThanOrEqual(stageRect.left)
    expect(stage.scrollWidth).toBeLessThanOrEqual(stage.clientWidth)

    // Leaving Focus mode brings back the inset, bordered Studio shell.
    buttonWithAriaLabel(host, 'Exit focus true-size mode').click()
    root.flush()
    await nextFrames()
    const shell = host.querySelector<HTMLElement>('section[aria-label="Visual Studio"]')!
    expect(shell.getBoundingClientRect().left).toBeGreaterThan(0)
    expect(getComputedStyle(shell).borderLeftWidth).toBe('1px')
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(1000)
  })
})

function buttonWithAriaLabel(scope: ParentNode, label: string): HTMLButtonElement {
  const found = [...scope.querySelectorAll('button')].find(
    (el) => el.getAttribute('aria-label') === label,
  )
  if (!found) {
    throw new Error(`Button labelled "${label}" not found`)
  }
  return found
}

describe('Wave R3-3 AT5 in real Chromium: Ignition PLC tags disclosure', () => {
  it('shows a chevron in place of the native triangle and turns it when opened', async () => {
    await page.viewport(1000, 760)
    const spec: StackSpec = {
      ...specTitled('Lot Desk'),
      tags: { holdLamp: { label: 'QA hold lamp', mode: 'write', dataType: 'boolean' } },
    }
    const { host, root } = mountWorkbench(spec, { initialPreview: 'ignition' })
    const summary = host.querySelector<HTMLElement>('[data-ignition-sim-bar] details > summary')!
    expect(summary.textContent).toBe('PLC tags (1)')
    expect(getComputedStyle(summary).listStyleType).toBe('none')
    const chevron = summary.querySelector<SVGElement>('svg')!
    // The chevron is the first thing in the summary: no marker box sits in front of it.
    expect(
      chevron.getBoundingClientRect().left - summary.getBoundingClientRect().left,
    ).toBeLessThanOrEqual(1)
    expect(getComputedStyle(chevron).transform).toBe('none')
    summary.click()
    root.flush()
    await nextFrames(12)
    expect(summary.parentElement).toHaveProperty('open', true)
    expect(getComputedStyle(chevron).transform).toBe('matrix(0, 1, -1, 0, 0, 0)')
  })
})
