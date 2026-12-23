import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import { page, userEvent } from 'vite-plus/test/browser'

import { createOfflineStudioWriteClient } from './core.ts'
import { createOfflineStudioClient } from './index.ts'
import { OrchestratorStudio } from './OrchestratorStudio.tsx'
import type { StudioReadClient } from './studio-client.ts'

function nextFrames(count = 3): Promise<void> {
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

async function waitUntil(predicate: () => boolean, maxAttempts = 40): Promise<void> {
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    if (predicate()) {
      return
    }
    await nextFrames(2)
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

type Lifecycle = Awaited<ReturnType<StudioReadClient['getSingleUdo']>>['lifecycle']

/** A live JDV920 session whose every object reports one lifecycle state. */
function liveClient(lifecycle: Lifecycle): StudioReadClient {
  const base = createOfflineStudioClient()
  return {
    ...base,
    mode: 'live',
    environment: 'JDV920',
    async getSingleUdo(udoType, id) {
      return { ...(await base.getSingleUdo(udoType, id)), lifecycle }
    },
    // Draft dependencies raise one lint warning each without touching the local draft.
    async getDependencies(...args) {
      const dependencies = await base.getDependencies(...args)
      return dependencies.map((dependency) => ({ ...dependency, lifecycle: 'draft' as const }))
    },
  }
}

/** The sandbox whose orchestrations also name two more tables, taking the footprint past the chip cap. */
function widerFootprintClient(): StudioReadClient {
  const base = createOfflineStudioClient()
  return {
    ...base,
    async getSingleUdo(udoType, id) {
      const single = await base.getSingleUdo(udoType, id)
      return {
        ...single,
        metaData: { ...single.metaData, description: 'Also checks F4101 and F4102.' },
      }
    },
  }
}

interface MountOptions {
  readonly lifecycle?: Lifecycle
  readonly client?: StudioReadClient
}

async function mountStudio(width: number, height: number, options: MountOptions = {}) {
  const { lifecycle } = options
  await page.viewport(width, height)
  document.body.style.margin = '0'
  const container = document.createElement('div')
  Object.assign(container.style, {
    width: '100vw',
    height: '100vh',
    display: 'flex',
    flexDirection: 'column',
    boxSizing: 'border-box',
  })
  document.body.append(container)
  const root = createRoot(container)
  cleanups.push(() => {
    root.dispose()
    container.remove()
  })
  root.render(
    lifecycle === undefined ? (
      <OrchestratorStudio studioClient={options.client ?? createOfflineStudioClient()} />
    ) : (
      <OrchestratorStudio
        studioClient={liveClient(lifecycle)}
        studioWriteClient={createOfflineStudioWriteClient('JDV920')}
      />
    ),
  )
  root.flush()

  const all = <T extends HTMLElement = HTMLElement>(selector: string) =>
    Array.from(container.querySelectorAll<T>(selector))
  const header = () => container.querySelector<HTMLElement>('section > header')!
  const bars = () => Array.from(header().children) as HTMLElement[]
  const button = (label: string) =>
    all<HTMLButtonElement>('button').find(
      (node) => node.textContent?.trim() === label || node.getAttribute('aria-label') === label,
    )
  const inspector = () =>
    container.querySelector<HTMLElement>('aside[aria-label="Step and Orchestration Inspector"]')
  const catalog = () => container.querySelector<HTMLElement>('#orch-catalog-sidebar')
  const tab = (label: string) =>
    all('[role="tab"]').find((node) => node.textContent?.startsWith(label))!
  const chips = () =>
    all<HTMLButtonElement>('section > header button').filter((node) =>
      /^(Writes|Reads|Calls)/.test(node.textContent ?? ''),
    )

  await waitUntil(() => container.querySelector('[data-flow-node="start"]') !== null)
  await nextFrames(3)
  return { container, all, header, bars, button, inspector, catalog, tab, chips }
}

function isShown(el: HTMLElement): boolean {
  const rect = el.getBoundingClientRect()
  return getComputedStyle(el).display !== 'none' && rect.width > 0 && rect.height > 0
}

function text(node: Element): string {
  return node.textContent?.trim() ?? ''
}

function chipLabel(chip: HTMLElement): string {
  return Array.from(chip.children, (part) => part.textContent ?? '').join(' ')
}

/** Every control of the bar sits on one line, none clipped, overlapping, or scrolled out of view. */
function expectSingleRow(bar: HTMLElement): void {
  const rects = Array.from(bar.querySelectorAll<HTMLElement>('button, h2, [data-env-mode]'))
    .filter(isShown)
    .map((el) => el.getBoundingClientRect())
    .sort((a, b) => a.left - b.left)
  expect(rects.length).toBeGreaterThan(2)
  // One shared horizontal band: nothing wrapped onto a second line.
  expect(Math.max(...rects.map((rect) => rect.top))).toBeLessThan(
    Math.min(...rects.map((rect) => rect.bottom)),
  )
  for (const [index, rect] of rects.entries()) {
    const previous = rects[index - 1]
    if (previous) {
      expect(rect.left).toBeGreaterThanOrEqual(previous.right - 0.5)
    }
  }
  const box = bar.getBoundingClientRect()
  expect(rects[0]!.left).toBeGreaterThanOrEqual(box.left)
  expect(rects.at(-1)!.right).toBeLessThanOrEqual(box.right + 0.5)
  expect(bar.scrollWidth).toBeLessThanOrEqual(bar.clientWidth)
}

function expectHeaderOnSingleRows(ui: Awaited<ReturnType<typeof mountStudio>>): void {
  const [topBar, subBar] = ui.bars()
  expectSingleRow(topBar!)
  expectSingleRow(subBar!)
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth)
}

async function renameLookupStep(ui: Awaited<ReturnType<typeof mountStudio>>): Promise<void> {
  ui.container.querySelector<HTMLElement>('[data-step-id="step_lookup_lot"]')!.click()
  await waitUntil(() => ui.container.querySelector('#insp-step-name-step_lookup_lot') !== null)
  const name = ui.container.querySelector<HTMLInputElement>('#insp-step-name-step_lookup_lot')!
  await userEvent.fill(name, 'Verify the lot')
  await userEvent.tab()
  await nextFrames(3)
}

describe('Orchestrator Studio chrome at the 1000×760 Classic Page size in Chromium', () => {
  it('keeps write-first object chips visible on a single-row header', async () => {
    const ui = await mountStudio(1000, 760)

    const chips = ui.chips()
    expect(chips).toHaveLength(3)
    for (const chip of chips) {
      expect(isShown(chip)).toBe(true)
    }
    expect(chips.map(chipLabel)).toEqual(['Writes P4113', 'Writes F4111', 'Reads F41021'])
    expect(ui.all('section > header button').some((node) => /^\+\d+$/.test(text(node)))).toBe(false)
    expectHeaderOnSingleRows(ui)
  })

  it('caps the chips at 3 and links the +N overflow to the Impact tab', async () => {
    const ui = await mountStudio(1000, 760, { client: widerFootprintClient() })

    expect(ui.chips().map(chipLabel)).toEqual(['Writes P4113', 'Writes F4111', 'Reads F4101'])
    const overflow = ui
      .all<HTMLButtonElement>('section > header button')
      .find((node) => /^\+\d+$/.test(text(node)))!
    expect(overflow).toBeDefined()
    expect(isShown(overflow)).toBe(true)
    expect(text(overflow)).toBe('+2')
    expectHeaderOnSingleRows(ui)

    expect(ui.tab('Impact').getAttribute('aria-selected')).toBe('false')
    await userEvent.click(overflow)
    await waitUntil(() => ui.tab('Impact').getAttribute('aria-selected') === 'true')
    expect(ui.tab('Impact').getAttribute('aria-selected')).toBe('true')
  })

  it('tucks Walkthrough, Reorder and AI Architect into More and drops pane-toggle text at 1000px', async () => {
    const ui = await mountStudio(1000, 760)
    const secondary = () =>
      ui
        .all<HTMLButtonElement>('section > header button')
        .filter((node) => /Walkthrough|Reorder|AI Architect/.test(node.textContent ?? ''))
    expect(secondary()).toHaveLength(0)
    for (const label of ['Show Catalog', 'Hide Inspector']) {
      const toggle = ui.button(label)!
      expect(toggle).toBeDefined()
      expect(toggle.getBoundingClientRect().width).toBeLessThan(40)
    }
    await userEvent.click(ui.button('More')!)
    await waitUntil(() => secondary().length === 3)
    expect(secondary().map((node) => node.textContent?.replace(/ \(\d+\)$/, ''))).toEqual([
      'Walkthrough',
      'Reorder',
      'AI Architect',
    ])
  })

  it('hides the review button until there are local wire changes, then shows the count', async () => {
    // A reserved live object is the widest header: the longest pill plus every dirty-state action.
    const ui = await mountStudio(1000, 760, { lifecycle: 'reserved' })
    const review = () =>
      ui.all<HTMLButtonElement>('button').filter((node) => node.textContent?.includes('Review'))
    expect(review()).toHaveLength(0)

    await renameLookupStep(ui)
    await waitUntil(() => review().length === 1)
    expect(review().map((node) => node.textContent?.trim())).toEqual(['Review changes (1)'])
    expect(isShown(review()[0]!)).toBe(true)
    expectHeaderOnSingleRows(ui)

    await userEvent.click(review()[0]!)
    await waitUntil(() => ui.container.querySelector('[role="dialog"]') !== null)
    expect(ui.container.querySelector('[role="dialog"]')?.textContent).toContain(
      'Outgoing wire changes',
    )
  })

  it('dims the canvas behind the catalog overlay and collapses the inspector below 1360px', async () => {
    const ui = await mountStudio(1000, 760)
    expect(ui.inspector()).not.toBeNull()
    expect(ui.catalog()).toBeNull()

    await userEvent.click(ui.button('Show Catalog')!)
    await waitUntil(() => ui.catalog() !== null)
    await nextFrames(2)

    expect(getComputedStyle(ui.catalog()!).position).toBe('absolute')
    expect(ui.inspector()).toBeNull()
    const grid = ui.catalog()!.parentElement!
    const scrim = ui.catalog()!.previousElementSibling as HTMLElement
    expect(scrim).not.toBeNull()
    const gridBox = grid.getBoundingClientRect()
    const scrimBox = scrim.getBoundingClientRect()
    expect(scrimBox.width).toBeCloseTo(gridBox.width, 0)
    expect(scrimBox.height).toBeCloseTo(gridBox.height, 0)
    // The scrim token is a translucent dark wash, never an opaque or missing fill.
    const [, alpha] = /\/ ([\d.]+)\)$/.exec(getComputedStyle(scrim).backgroundColor) ?? []
    expect(Number(alpha)).toBeGreaterThan(0)
    expect(Number(alpha)).toBeLessThan(1)
    // The catalog paints above the scrim, and the canvas beside it sits below the scrim.
    const catalogBox = ui.catalog()!.getBoundingClientRect()
    const midY = gridBox.top + gridBox.height / 2
    expect(ui.catalog()!.contains(document.elementFromPoint(catalogBox.left + 20, midY))).toBe(true)
    expect(document.elementFromPoint(catalogBox.right + 80, midY)).toBe(scrim)

    await userEvent.click(scrim, { position: { x: catalogBox.width + 80, y: 200 } })
    await waitUntil(() => ui.catalog() === null)
    expect(ui.catalog()).toBeNull()
  })

  it('leaves the docked catalog and inspector alone at 1440px', async () => {
    const ui = await mountStudio(1440, 800)
    expect(ui.catalog()).not.toBeNull()
    expect(ui.inspector()).not.toBeNull()
    await userEvent.click(ui.button('Hide Catalog')!)
    await waitUntil(() => ui.catalog() === null)
    await userEvent.click(ui.button('Show Catalog')!)
    await waitUntil(() => ui.catalog() !== null)
    await nextFrames(2)
    expect(getComputedStyle(ui.catalog()!).position).not.toBe('absolute')
    expect(ui.inspector()).not.toBeNull()
    const scrim = ui.catalog()!.previousElementSibling as HTMLElement | null
    expect(scrim === null || !isShown(scrim)).toBe(true)
    // Wide chrome keeps the labelled toggles and inline secondary tools.
    expect(ui.button('Hide Catalog')!.getBoundingClientRect().width).toBeGreaterThan(60)
    expect(ui.button('Reorder')).toBeDefined()
    expect(ui.button('AI Architect')).toBeDefined()
  })
})

describe('Orchestrator Studio lifecycle pill and catalog labels in Chromium', () => {
  it('shows one "Viewing · env · Shared" pill for an unreserved shared orchestration, on one row at 1000px', async () => {
    const ui = await mountStudio(1000, 760, { lifecycle: 'shared' })
    await waitUntil(() => ui.container.querySelector('[data-env-mode="authoring"]') !== null)
    const pills = ui.all('[data-env-mode]')
    expect(pills.map((pill) => pill.textContent)).toEqual(['Viewing · JDV920 · Shared'])
    expect(ui.container.textContent).not.toContain('Authoring JDV920')
    expectHeaderOnSingleRows(ui)
  })

  it('shows one "Editing · env · Reserved by you" pill for a reserved orchestration, on one row at 1000px', async () => {
    const reserved = await mountStudio(1000, 760, { lifecycle: 'reserved' })
    await waitUntil(() => reserved.container.querySelector('[data-env-mode="authoring"]') !== null)
    expect(reserved.all('[data-env-mode]').map((pill) => pill.textContent)).toEqual([
      'Editing · JDV920 · Reserved by you',
    ])
    expect(reserved.container.textContent).not.toContain('Authoring JDV920')
    expectHeaderOnSingleRows(reserved)
  })

  it('names the catalog scope, system codes, warnings badge and Rondo app usage in plain words', async () => {
    const ui = await mountStudio(1440, 800, { lifecycle: 'shared' })
    const scope = ui.button('All 19 component types')!
    expect(scope).toBeDefined()
    expect(ui.button('All types')).toBeUndefined()
    // The longer label wraps under the family picker instead of crushing it or leaving the rail.
    const rail = ui.catalog()!.getBoundingClientRect()
    expect(scope.getBoundingClientRect().right).toBeLessThanOrEqual(rail.right)
    expect(
      ui.container.querySelector('#orch-component-type')!.getBoundingClientRect().width,
    ).toBeGreaterThan(150)

    const facets = ui.all('[aria-label="Filter by JDE product code"] button')
    const facet = (label: string) => facets.find((node) => node.textContent?.trim() === label)
    expect(facet('41 Inventory')?.getAttribute('title')).toBe('System 41 — Inventory Management')
    expect(facet('01 Address Book')?.getAttribute('title')).toBe('System 01 — Address Book')
    expect(facets.some((node) => /^Sys \d/.test(node.textContent?.trim() ?? ''))).toBe(false)

    expect(ui.tab('Impact').getAttribute('title')).toMatch(
      /^\d+ dependenc(y|ies), \d+ Rondo app usages?$/,
    )
    expect(ui.tab('Diff & Source').textContent).toMatch(/^Diff & Source\d+ warnings?$/)
    expect(ui.container.textContent).not.toMatch(/\d+ lint/)
  })
})
