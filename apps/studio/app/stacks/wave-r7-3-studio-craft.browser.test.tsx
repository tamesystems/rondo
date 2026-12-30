import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import { cdp, page, userEvent } from 'vite-plus/test/browser'

import { type StackSpec } from '@tamesystems/rondo-stacks'

import { StacksWorkbenchApp } from './App.tsx'
import { createOfflineEnterpriseOne } from './dev-mock.ts'
import { DRAFT_STORAGE_KEY } from './draft-storage.ts'
import { STACK_TEMPLATES } from './templates.ts'

const P4108 = 'Lot Expiration & QA Hold Workbench (P4108)'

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

function templateSpec(titleIncludes: string): StackSpec {
  const spec = STACK_TEMPLATES.map((template) => template.build(new Set())).find((built) =>
    built.meta.title.includes(titleIncludes),
  )
  if (!spec) {
    throw new Error(`Template "${titleIncludes}" not found`)
  }
  return spec
}

/** Opens Studio in Design mode on one saved app, with the URL switches a practitioner would use. */
function mountDesign(spec: StackSpec, query = '') {
  localStorage.setItem(
    DRAFT_STORAGE_KEY,
    JSON.stringify({ version: 1, selectedId: spec.meta.id, catalog: [spec] }),
  )
  const search = window.location.search
  history.replaceState(null, '', query === '' ? '?' : query)
  cleanups.push(() => history.replaceState(null, '', search === '' ? '?' : search))
  return mount(
    <StacksWorkbenchApp
      enterpriseOne={createOfflineEnterpriseOne('ATLAS_BA')}
      initialMode="design"
    />,
  )
}

function buttonByText(scope: ParentNode, text: string): HTMLButtonElement {
  const found = [...scope.querySelectorAll('button')].find((el) => el.textContent?.trim() === text)
  if (!found) {
    throw new Error(`Button "${text}" not found`)
  }
  return found
}

/** The drawn width of an element's own text, however its box clips it. */
function textWidth(el: Element): number {
  const range = document.createRange()
  range.selectNodeContents(el)
  return range.getBoundingClientRect().width
}

/** True when the element shows all of its text: nothing cut off sideways or below. */
function showsWholeText(el: HTMLElement): boolean {
  return el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight
}

async function withForcedColors(run: () => Promise<void>): Promise<void> {
  const session = cdp()
  await session.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'forced-colors', value: 'active' }],
  })
  try {
    expect(matchMedia('(forced-colors: active)').matches).toBe(true)
    await run()
  } finally {
    await session.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'forced-colors', value: 'none' }],
    })
  }
}

describe('R7-3 AT1: the flow diagram has no sideways scrollbar at 1440×900', () => {
  async function flowMap(width: number, height: number) {
    await page.viewport(width, height)
    const spec = templateSpec('(P4108)')
    const { host } = mountDesign(spec, '?panel=flowMap')
    await nextFrames()
    const stage = host.querySelector<HTMLElement>(
      '[role="region"][aria-label="Workflow flow map"]',
    )!
    const svg = () =>
      host.querySelector<SVGSVGElement>('svg[aria-label="Card workflow transitions diagram"]')!
    return { spec, host, stage, svg, panel: svg().parentElement! }
  }

  /** The diagram is whole inside a panel that has nothing to scroll sideways. */
  function expectNoSidewaysScroll(panel: HTMLElement, svg: SVGSVGElement) {
    expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth)
    const inner = panel.getBoundingClientRect()
    const drawn = svg.getBoundingClientRect()
    expect(drawn.left).toBeGreaterThanOrEqual(inner.left + panel.clientLeft)
    expect(drawn.right).toBeLessThanOrEqual(inner.left + panel.clientLeft + panel.clientWidth)
    // Drawn at its natural size, not as a scaled-down picture.
    expect(svg.getScreenCTM()!.a).toBeCloseTo(1, 3)
  }

  it('draws the P4108 flow inside its panel', async () => {
    const { stage, panel, svg } = await flowMap(1440, 900)
    expectNoSidewaysScroll(panel, svg())
    expect(stage.scrollWidth).toBeLessThanOrEqual(stage.clientWidth)
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(1440)
  })

  it('still fits once a classic scrollbar takes 15px from the flow map', async () => {
    const { spec, stage, panel, svg } = await flowMap(1440, 900)
    // The flow map is taller than the window, so Windows and Linux draw a 15px scrollbar beside it.
    expect(stage.scrollHeight).toBeGreaterThan(stage.clientHeight)
    // Headless Chromium draws no scrollbar: a border the same width takes its place.
    stage.style.borderRight = '15px solid transparent'
    await nextFrames()
    expectNoSidewaysScroll(panel, svg())
    panel.scrollLeft = 40
    expect(panel.scrollLeft).toBe(0)
    // Both cards and the connector between them are still drawn whole.
    const boxes = [...svg().querySelectorAll<SVGRectElement>('g > rect')]
    expect(boxes).toHaveLength(spec.cards.length)
    const frame = svg().getBoundingClientRect()
    for (const box of boxes) {
      expect(box.getBoundingClientRect().left).toBeGreaterThanOrEqual(frame.left)
      expect(box.getBoundingClientRect().right).toBeLessThanOrEqual(frame.right)
    }
  })

  it.each([1400, 1410, 1425, 1440, 1456, 1480])(
    'has nothing to scroll sideways at %ipx wide, with or without the scrollbar',
    async (width) => {
      const { stage, panel, svg } = await flowMap(width, 900)
      expectNoSidewaysScroll(panel, svg())
      stage.style.borderRight = '15px solid transparent'
      await nextFrames()
      expectNoSidewaysScroll(panel, svg())
    },
  )

  it('follows the panel when the outline rail closes', async () => {
    const { host, panel, svg } = await flowMap(1440, 900)
    const before = svg().getBoundingClientRect().width
    await userEvent.click(
      host.querySelector<HTMLElement>('[aria-label="Toggle structure outline"]')!,
    )
    await nextFrames()
    expect(svg().getBoundingClientRect().width).toBeGreaterThan(before)
    expectNoSidewaysScroll(panel, svg())
  })
})

describe('R7-3 AT3: the app name and the card tabs stay whole', () => {
  async function expectWholeAppName(width: number, height: number) {
    await page.viewport(width, height)
    const { host } = mountDesign(templateSpec('(P4108)'))
    await nextFrames()
    const picker = host.querySelector<HTMLSelectElement>('#stack-picker')!
    const shown = picker.querySelector<HTMLElement>('selectedcontent')!
    expect(shown.textContent).toBe(P4108)
    expect(shown.textContent).toContain('P4108')
    // The label is as wide as its own text needs: nothing is cut off, P4108 included.
    expect(textWidth(shown)).toBeLessThanOrEqual(shown.clientWidth)
    expect(shown.scrollWidth).toBeLessThanOrEqual(shown.clientWidth)

    // The toolbar is still one row, and every action on it is still there to press.
    const tabs = host.querySelector<HTMLElement>(
      '[role="tablist"][aria-label="Active Stack view"]',
    )!
    const toolbar = tabs.parentElement!
    const bounds = toolbar.getBoundingClientRect()
    expect(bounds.height).toBeLessThanOrEqual(48)
    for (const name of ['+ New', 'Import', 'Health', 'Promote', 'Export / Deploy']) {
      const button = buttonByText(toolbar, name)
      const box = button.getBoundingClientRect()
      expect(button.checkVisibility()).toBe(true)
      expect(box.width).toBeGreaterThanOrEqual(24)
      expect(box.left).toBeGreaterThanOrEqual(bounds.left)
      expect(box.right).toBeLessThanOrEqual(bounds.right)
    }
    // A button that shows only its icon keeps its name for assistive technology and a styled Tooltip.
    for (const name of ['Import', 'Health']) {
      const button = buttonByText(toolbar, name)
      expect(button.getAttribute('aria-label')).toBe(name)
      expect(button.title).toBe('')
      expect(button.querySelector('svg')!.checkVisibility()).toBe(true)
      button.dispatchEvent(new Event('focusin', { bubbles: true }))
      await nextFrames()
      expect(toolbar.querySelector('[role="tooltip"]')?.textContent).toBe(name)
      button.dispatchEvent(new Event('focusout', { bubbles: true }))
      await nextFrames()
    }
    for (const group of [...toolbar.children] as HTMLElement[]) {
      expect(group.scrollWidth).toBeLessThanOrEqual(group.clientWidth)
    }
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width)
    return { toolbar }
  }

  for (const [width, height] of [
    [1280, 800],
    [1440, 900],
  ] as const) {
    it(`shows the whole P4108 app name in forced colours at ${width}×${height}`, async () => {
      await withForcedColors(async () => {
        await expectWholeAppName(width, height)
      })
    })
  }

  it.each([1280, 1320, 1366, 1419, 1420])(
    'shows the whole P4108 app name at %ipx',
    async (width) => {
      await expectWholeAppName(width, 800)
    },
  )

  it('spells Import and Health out once the toolbar has the room', async () => {
    const { toolbar } = await expectWholeAppName(1440, 900)
    for (const name of ['Import', 'Health']) {
      const label = [...buttonByText(toolbar, name).querySelectorAll('span')].find(
        (el) => el.textContent === name,
      )!
      expect(label.checkVisibility()).toBe(true)
    }
    expect(toolbar.querySelector<HTMLElement>('label[for="stack-picker"]')!.checkVisibility()).toBe(
      true,
    )
  })

  it('shows every card tab title whole in Focus mode at 1000×760', async () => {
    await page.viewport(1000, 760)
    const spec = templateSpec('(P4108)')
    const { host } = mountDesign(spec, '?focus=1&viewport=e1')
    await nextFrames()
    expect(host.querySelector('[data-studio-focus-mode="true"]')).not.toBeNull()
    const group = host.querySelector<HTMLElement>('[role="group"][aria-label="Cards in this app"]')!
    const labels = [...group.querySelectorAll<HTMLElement>('button > span[title]')]
    expect(labels.map((label) => label.textContent)).toEqual([
      'Expiring Lots & CoA',
      'Custom Lot Status & Audit Note',
    ])
    for (const label of labels) {
      expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth)
      expect(textWidth(label)).toBeLessThanOrEqual(label.getBoundingClientRect().width + 0.5)
    }
    // The tabs fit the strip: nothing to scroll, and the bar stays one row.
    expect(group.scrollWidth).toBeLessThanOrEqual(group.clientWidth)
    const bar = group.parentElement!.parentElement!
    expect(bar.scrollWidth).toBeLessThanOrEqual(bar.clientWidth)
    expect(bar.getBoundingClientRect().height).toBeLessThanOrEqual(44)
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(1000)

    // The panel toggles gave up their captions, not their place: each is a whole, named target.
    for (const [name, caption] of [
      ['Toggle structure outline', 'Outline'],
      ['Toggle workflow flow map', 'Flow'],
      ['Show inspector', 'Inspector'],
    ] as const) {
      const toggle = bar.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!
      const box = toggle.getBoundingClientRect()
      expect(toggle.textContent).toBe(caption)
      expect(toggle.querySelector('svg')!.checkVisibility()).toBe(true)
      expect(box.width).toBeGreaterThanOrEqual(24)
      expect(box.height).toBeGreaterThanOrEqual(24)
      expect(box.left).toBeGreaterThanOrEqual(bar.getBoundingClientRect().left)
      expect(box.right).toBeLessThanOrEqual(bar.getBoundingClientRect().right)
    }
    for (const [ariaLabel, tipText] of [
      ['Toggle structure outline', 'Show structure outline'],
      ['Toggle workflow flow map', 'Show workflow flow map'],
    ] as const) {
      const toggle = bar.querySelector<HTMLElement>(`[aria-label="${ariaLabel}"]`)!
      expect(toggle.title).toBe('')
      toggle.dispatchEvent(new Event('focusin', { bubbles: true }))
      await nextFrames()
      expect(bar.querySelector('[role="tooltip"]')?.textContent).toBe(tipText)
      toggle.dispatchEvent(new Event('focusout', { bubbles: true }))
      await nextFrames()
    }
  })

  it('keeps the Outline, Flow and Inspector captions outside Focus mode', async () => {
    await page.viewport(1000, 760)
    const { host } = mountDesign(templateSpec('(P4108)'))
    await nextFrames()
    for (const toggle of [
      host.querySelector<HTMLButtonElement>('button[aria-label="Toggle structure outline"]')!,
      host.querySelector<HTMLButtonElement>('button[aria-label="Toggle workflow flow map"]')!,
      host.querySelector<HTMLButtonElement>('button[data-studio-inspector-toggle="true"]')!,
    ]) {
      expect(toggle.querySelector('span')!.checkVisibility()).toBe(true)
      expect(toggle.title).toBe('')
    }
  })
})

describe('R7-3 AT4: template descriptions and outline labels are whole at 1440×900', () => {
  it.each([
    [1440, 900],
    [1280, 800],
  ])('shows every template description to its last word at %i×%i', async (width, height) => {
    await page.viewport(width, height)
    const { host, root } = mountDesign(templateSpec('(P4108)'))
    await nextFrames()
    await userEvent.click(buttonByText(host, '+ New'))
    root.flush()
    await nextFrames()
    const tab = [...host.querySelectorAll<HTMLElement>('[role="tab"]')].find(
      (el) => el.textContent?.trim() === `Templates (${STACK_TEMPLATES.length})`,
    )
    expect(tab?.textContent?.trim()).toBe('Templates (29)')
    await userEvent.click(tab!)
    root.flush()
    await nextFrames()
    const cards = [...host.querySelectorAll<HTMLButtonElement>('button')].filter((el) =>
      el.textContent?.includes('Use template →'),
    )
    expect(cards).toHaveLength(STACK_TEMPLATES.length)
    const cut: string[] = []
    const checked: string[] = []
    for (const template of STACK_TEMPLATES) {
      const card = cards.find((el) => el.querySelector('strong')?.textContent === template.title)!
      const description = [...card.querySelectorAll<HTMLElement>('span')].find(
        (el) => el.textContent === template.description,
      )!
      checked.push(template.title)
      const box = description.getBoundingClientRect()
      const whole =
        showsWholeText(description) &&
        // The card holds the description and the cue under it.
        box.bottom <= card.getBoundingClientRect().bottom &&
        box.right <= card.getBoundingClientRect().right
      if (!whole) {
        cut.push(template.title)
      }
    }
    expect(cut).toEqual([])
    expect(checked.filter((title) => title.startsWith('Header + Lines Order Entry'))).toHaveLength(
      1,
    )
    expect(
      checked.filter((title) => title.startsWith('Warehouse Inventory Transfer')),
    ).toHaveLength(1)
    // Cards in a row end level, each with its cue on the bottom edge.
    const firstRow = cards.filter(
      (card) => card.getBoundingClientRect().top === cards[0]!.getBoundingClientRect().top,
    )
    expect(firstRow.length).toBeGreaterThanOrEqual(3)
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width)
    for (const card of firstRow) {
      expect(card.getBoundingClientRect().bottom).toBe(cards[0]!.getBoundingClientRect().bottom)
    }
  })

  it('gives the outline rail room for whole block names', async () => {
    await page.viewport(1440, 900)
    const { host } = mountDesign(templateSpec('(P4108)'))
    await nextFrames()
    const rail = host.querySelector<HTMLElement>('aside[aria-label="App outline and resources"]')!
    expect(rail.getBoundingClientRect().width).toBeGreaterThanOrEqual(240)
    const labels = [...rail.querySelectorAll<HTMLElement>('button > span > span[title]')]
    const named = (text: string) => labels.find((label) => label.textContent === text)!
    for (const name of [
      'Expiring Lots & CoA',
      'Branch / Plant Filter (MCU)',
      'Lots by branch/plant',
    ]) {
      const label = named(name)
      expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth)
      expect(textWidth(label)).toBeLessThanOrEqual(label.getBoundingClientRect().width + 0.5)
    }
    // A name longer than the rail still shortens, and keeps its whole text on hover.
    for (const label of labels) {
      expect(label.title).toBe(label.textContent)
    }
    // The canvas keeps the larger share of the window.
    const canvas = rail.parentElement!.nextElementSibling as HTMLElement
    expect(canvas.getBoundingClientRect().width).toBeGreaterThanOrEqual(800)
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(1440)
  })

  it('keeps the narrower rail below 1400px, where the canvas needs the room', async () => {
    await page.viewport(1280, 800)
    const { host } = mountDesign(templateSpec('(P4108)'))
    await nextFrames()
    const rail = host.querySelector<HTMLElement>('aside[aria-label="App outline and resources"]')!
    expect(rail.getBoundingClientRect().width).toBe(228)
  })
})
