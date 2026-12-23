import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { page } from 'vite-plus/test/browser'

import { RondoWebApp } from './App.tsx'
import { DocsPage } from './DocsPage.tsx'

const QUESTION = 'What breaks if I change this?'

function mount(node: RemixNode): {
  readonly host: HTMLDivElement
  readonly root: ReturnType<typeof createRoot>
} {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  root.render(node)
  root.flush()
  return { host, root }
}

function must<T extends Element>(scope: ParentNode, selector: string): T {
  const found = scope.querySelector<T>(selector)
  if (found === null) {
    throw new Error(`nothing matches ${selector}`)
  }
  return found
}

function isShown(el: Element): boolean {
  return el.getClientRects().length > 0
}

/** The hero map's wide canvas, its fixed-size stage and the stacked map that replaces them. */
function heroMap(host: HTMLElement) {
  const picture = must<HTMLElement>(host, '[role="img"][aria-label^="Rondo map"]')
  const stage = must<SVGElement>(picture, 'svg:has(> path[stroke-dasharray])').parentElement
  const canvas = stage?.parentElement
  const stacked = canvas?.nextElementSibling
  if (stage === null || canvas === null || canvas === undefined || stacked === null) {
    throw new Error('the hero map must hold a canvas and a stacked map')
  }
  return { picture, stage, canvas, stacked: stacked as HTMLElement }
}

describe('public site layout', () => {
  afterEach(() => {
    document.body.innerHTML = ''
    document.body.style.margin = ''
  })

  it('keeps the hero value on one line and the impact question above the fold at 1440px', async () => {
    await page.viewport(1440, 900)
    document.body.style.margin = '0'
    const { host, root } = mount(<RondoWebApp initialHref="/" />)
    const hero = must<HTMLElement>(host, 'section')
    const value = must<HTMLElement>(hero, 'p')
    const style = getComputedStyle(value)
    expect(value.getBoundingClientRect().height).toBeLessThan(parseFloat(style.fontSize) * 2)

    // Marketing content stops near 1280px instead of stretching to the app shell's 1600px.
    expect(hero.getBoundingClientRect().width).toBeLessThanOrEqual(1280)
    expect(hero.getBoundingClientRect().width).toBeGreaterThan(1100)

    const { canvas, stage, stacked } = heroMap(host)
    expect(isShown(canvas)).toBe(true)
    expect(isShown(stacked)).toBe(false)
    const question = [...stage.children].find((el) => el.textContent === QUESTION)
    expect(question?.getBoundingClientRect().bottom).toBeLessThanOrEqual(900)
    root.dispose()
  })

  it('draws the full map down to 901px and stacks it from 900px', async () => {
    document.body.style.margin = '0'
    await page.viewport(1000, 900)
    const { host, root } = mount(<RondoWebApp initialHref="/" />)
    const wide = heroMap(host)
    expect(isShown(wide.canvas)).toBe(true)
    expect(isShown(wide.stacked)).toBe(false)
    await page.viewport(901, 900)
    // Nothing on the fixed stage is cut off by the window frame.
    const frame = wide.picture.getBoundingClientRect()
    const stage = wide.stage.getBoundingClientRect()
    expect(stage.left).toBeGreaterThanOrEqual(frame.left)
    expect(stage.right).toBeLessThanOrEqual(frame.right)

    await page.viewport(900, 900)
    expect(isShown(wide.canvas)).toBe(false)
    expect(isShown(wide.stacked)).toBe(true)
    root.dispose()
  })

  it('gives a 390px phone a full-width 48px call to action and the stacked map IDs', async () => {
    await page.viewport(390, 844)
    document.body.style.margin = '0'
    const { host, root } = mount(<RondoWebApp initialHref="/" />)
    const hero = must<HTMLElement>(host, 'section')
    const cta = must<HTMLButtonElement>(hero, 'button').getBoundingClientRect()
    expect(cta.height).toBeGreaterThanOrEqual(48)
    expect(cta.width).toBeGreaterThanOrEqual(hero.getBoundingClientRect().width - 1)

    const { picture, stacked } = heroMap(host)
    expect(isShown(stacked)).toBe(true)
    // Above the fold: the stacked map starts inside the first screen.
    expect(picture.getBoundingClientRect().top).toBeLessThan(844)
    for (const id of ['P4113', 'F4111', 'Trail stops here']) {
      expect(stacked.textContent, id).toContain(id)
    }
    expect(stacked.scrollWidth).toBeLessThanOrEqual(stacked.clientWidth)

    // The reply card no longer leaves a tall empty band under the JSON.
    const reply = must<HTMLElement>(host, '[role="img"][aria-label^="JD Edwards replied"]')
    const card = reply.firstElementChild
    expect(card?.textContent).toContain('HTTP/1.1 200 OK')
    expect(parseFloat(getComputedStyle(card as Element).paddingBottom)).toBeLessThanOrEqual(64)
    root.dispose()
  })

  it('lands the sample call to action on the impact map the hero draws', async () => {
    await page.viewport(1440, 900)
    // Without `initialHref` the app follows the address bar, as it does on the live site.
    const here = `${location.pathname}${location.search}`
    history.replaceState(null, '', '/')
    const { host, root } = mount(<RondoWebApp />)
    const hero = must<HTMLElement>(host, 'section')
    expect(hero.textContent).toContain('ORCH_InventoryTransfer')
    must<HTMLButtonElement>(hero, 'button').click()
    try {
      await vi.waitFor(
        () =>
          expect(must(host, '#impact-map-question').textContent).toBe(
            'What this orchestration touches',
          ),
        { timeout: 20_000 },
      )
      // Whole-orchestration Impact scope lands on the same Orchestration with full object counts.
      const studio = host.textContent
      expect(studio).toContain('ORCH_InventoryTransfer')
      expect(studio).toContain('4 steps · 3 JD Edwards objects · Writes 2 · Reads 1 · 3 callers')
      expect(studio).toContain('Enough quantity?')
    } finally {
      root.dispose()
      history.replaceState(null, '', here)
    }
  }, 30_000)

  it('caps documentation prose near 72 characters a line', async () => {
    await page.viewport(1440, 900)
    const { host, root } = mount(<DocsPage slug="overview" onNavigate={() => {}} />)
    await vi.waitFor(() => expect(host.querySelector('article h1')).not.toBeNull(), {
      timeout: 5_000,
    })
    const paragraph = [...host.querySelectorAll<HTMLElement>('article p')].find(
      (el) => el.textContent.length > 120,
    )
    if (paragraph === undefined) {
      throw new Error('the overview must hold a long paragraph')
    }
    const ruler = document.createElement('span')
    ruler.style.cssText = 'display:block;width:72ch'
    paragraph.append(ruler)
    const limit = ruler.getBoundingClientRect().width
    ruler.remove()
    expect(paragraph.getBoundingClientRect().width).toBeLessThanOrEqual(limit + 1)
    expect(paragraph.getBoundingClientRect().width).toBeGreaterThan(limit * 0.7)
    // Wide blocks keep the full column.
    const table = must<HTMLElement>(host, 'article table')
    expect(table.getBoundingClientRect().width).toBeGreaterThan(limit)
    root.dispose()
  })
})
