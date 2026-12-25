import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { cdp, page } from 'vite-plus/test/browser'

import { color, typeScale } from '@tamesystems/rondo-ui'

import { RondoWebApp } from './App.tsx'
import { DocsPage } from './DocsPage.tsx'
import { STUDIO_IMPACT_HREF } from './router.ts'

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

/** The colour the browser resolves for a CSS value inside `scope`, as computed styles spell it. */
function resolved(scope: Element, value: string): string {
  const probe = document.createElement('span')
  probe.style.color = value
  scope.append(probe)
  const found = getComputedStyle(probe).color
  probe.remove()
  return found
}

/** The node on the hero map's wide canvas that carries `name`. */
function mapNode(stage: Element, name: string): HTMLElement {
  const found = [...stage.children].find((el) => el.querySelector('strong')?.textContent === name)
  if (!(found instanceof HTMLElement)) {
    throw new Error(`the hero map must draw ${name}`)
  }
  return found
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

/** The DV, PY and PD comparison and its bordered boxes: four step labels and twelve version cells. */
function environmentTable(host: HTMLElement) {
  const grid = must<HTMLElement>(
    host,
    '[role="img"][aria-label^="The same Orchestration in three environments"]',
  )
  const boxes = [...grid.querySelectorAll<HTMLElement>('strong, div')].filter(
    (el) => getComputedStyle(el).borderTopStyle !== 'none',
  )
  return { grid, boxes }
}

/** The element inside `scope` whose whole text is `text`. */
function withText(scope: ParentNode, selector: string, text: string): HTMLElement {
  const found = [...scope.querySelectorAll<HTMLElement>(selector)].find(
    (el) => el.textContent === text,
  )
  if (found === undefined) {
    throw new Error(`nothing in ${selector} reads ${text}`)
  }
  return found
}

/** Where the first line of text in `el` sits: an empty inline box rests on the baseline. */
function baseline(el: HTMLElement): number {
  const probe = document.createElement('span')
  probe.style.cssText = 'display:inline-block;width:0;height:0'
  el.prepend(probe)
  const found = probe.getBoundingClientRect().bottom
  probe.remove()
  return found
}

/** The summed red, green and blue of a loaded picture's top-left pixel: 0 is black, 765 white. */
function cornerBrightness(image: HTMLImageElement): number {
  const canvas = document.createElement('canvas')
  canvas.width = 1
  canvas.height = 1
  const context = canvas.getContext('2d')
  if (context === null) {
    throw new Error('the browser must offer a 2D canvas')
  }
  context.drawImage(image, 0, 0)
  const [red = 0, green = 0, blue = 0] = context.getImageData(0, 0, 1, 1).data
  return red + green + blue
}

/** The lines of text a reader sees inside `el`, top to bottom: clipped characters do not count. */
function renderedLines(el: HTMLElement): string[] {
  el.scrollIntoView({ block: 'center' })
  const lines = new Map<number, string>()
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const text = node.textContent ?? ''
    // Range offsets count UTF-16 units, as string indexes do.
    for (let index = 0; index < text.length; index += 1) {
      range.setStart(node, index)
      range.setEnd(node, index + 1)
      const rect = range.getClientRects()[0]
      const hit =
        rect === undefined
          ? null
          : document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
      if (rect !== undefined && node.parentElement?.contains(hit) === true) {
        const top = Math.round(rect.top)
        lines.set(top, `${lines.get(top) ?? ''}${text.charAt(index)}`)
      }
    }
  }
  return [...lines.entries()].sort(([a], [b]) => a - b).map(([, text]) => text.trim())
}

/** The box around the words and icons inside `el`, without its own padding. */
function contentBox(el: Element): DOMRect {
  const range = document.createRange()
  range.selectNodeContents(el)
  return range.getBoundingClientRect()
}

/** WCAG contrast between two computed `rgb()` colours. */
function contrast(a: string, b: string): number {
  const luminance = (value: string): number => {
    const [red = 0, green = 0, blue = 0] = (value.match(/[\d.]+/g) ?? []).map((channel) => {
      const unit = Number(channel) / 255
      return unit <= 0.04045 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue
  }
  const [light = 0, dark = 0] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (light + 0.05) / (dark + 0.05)
}

/** The share of a loaded picture drawn in Bright Teal: pixels far bluer and greener than red. */
function tealShare(image: HTMLImageElement): number {
  const canvas = document.createElement('canvas')
  canvas.width = 240
  canvas.height = Math.round((240 * image.naturalHeight) / image.naturalWidth)
  const context = canvas.getContext('2d')
  if (context === null) {
    throw new Error('the browser must offer a 2D canvas')
  }
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height)
  let teal = 0
  for (let index = 0; index < data.length; index += 4) {
    const red = data[index] ?? 0
    if ((data[index + 2] ?? 0) > red + 60 && (data[index + 1] ?? 0) > red + 40) {
      teal += 1
    }
  }
  return teal / (data.length / 4)
}

/** The mean and the lightest of the red, green and blue values in a loaded picture's last row. */
function bottomRow(image: HTMLImageElement): { readonly mean: number; readonly lightest: number } {
  const canvas = document.createElement('canvas')
  canvas.width = image.naturalWidth
  canvas.height = 1
  const context = canvas.getContext('2d')
  if (context === null) {
    throw new Error('the browser must offer a 2D canvas')
  }
  context.drawImage(image, 0, image.naturalHeight - 1, image.naturalWidth, 1, 0, 0, canvas.width, 1)
  const { data } = context.getImageData(0, 0, canvas.width, 1)
  let sum = 0
  let lightest = 255
  for (let index = 0; index < data.length; index += 4) {
    const red = data[index] ?? 0
    const green = data[index + 1] ?? 0
    const blue = data[index + 2] ?? 0
    sum += red + green + blue
    lightest = Math.min(lightest, red, green, blue)
  }
  return { mean: sum / ((data.length / 4) * 3), lightest }
}

/** The fact tiles each "Build apps" device lists, device by device. */
function deviceFacts(host: HTMLElement): HTMLElement[][] {
  const section = [...host.querySelectorAll<HTMLElement>('section')].find((el) =>
    el.textContent.includes('One build. Every screen.'),
  )
  if (section === undefined) {
    throw new Error('the homepage must hold the Build apps section')
  }
  return [...section.querySelectorAll('figure')].map((figure) => [
    ...must<HTMLElement>(figure, 'ul').querySelectorAll<HTMLElement>(':scope > li'),
  ])
}

/** Checks that the fact lists in `columns` keep step: tile for tile, the same top and bottom. */
function expectSameRows(label: string, columns: readonly (readonly HTMLElement[])[]): void {
  const edges = columns.map((tiles) =>
    tiles.map((tile) => {
      const rect = tile.getBoundingClientRect()
      return [Math.round(rect.top), Math.round(rect.bottom)]
    }),
  )
  expect(edges[0], label).toHaveLength(4)
  for (const column of edges) {
    expect(column, label).toEqual(edges[0])
  }
}

/** How many tiles sit on each row of a fact list, top to bottom. */
function rowCounts(tiles: readonly HTMLElement[]): number[] {
  const rows = new Map<number, number>()
  for (const tile of tiles) {
    const top = Math.round(tile.getBoundingClientRect().top)
    rows.set(top, (rows.get(top) ?? 0) + 1)
  }
  return [...rows.entries()].sort(([a], [b]) => a - b).map(([, count]) => count)
}

describe('public site layout', () => {
  afterEach(() => {
    document.body.innerHTML = ''
    document.body.style.margin = ''
    localStorage.clear()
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

  it('keeps the Writes badge clear of the connector under it and fills only the safe next step', async () => {
    await page.viewport(1440, 900)
    const { host, root } = mount(<RondoWebApp initialHref="/" />)
    const post = mapNode(heroMap(host).stage, 'Post the transfer')
    const badge = post.lastElementChild
    // The Post → Alert connector leaves the middle of the step's bottom edge.
    const step = post.getBoundingClientRect()
    expect(badge?.getBoundingClientRect().left).toBeGreaterThan(step.left + step.width / 2 + 4)
    expect(badge?.getBoundingClientRect().right).toBeLessThanOrEqual(step.right)
    expect(badge?.textContent).toBe('Writes')

    const proof = must<HTMLElement>(host, '[role="img"][aria-label^="JD Edwards replied"]')
    const chip = (label: string): CSSStyleDeclaration => {
      const found = [...proof.querySelectorAll('span')].find((el) => el.textContent === label)
      if (found === undefined) {
        throw new Error(`the verdict must offer ${label}`)
      }
      return getComputedStyle(found)
    }
    const check = chip('Check P4113 in JD Edwards')
    const mark = chip('Mark as posted')
    expect(check.backgroundColor).toBe(resolved(proof, color.action))
    expect(check.color).toBe(resolved(proof, color.actionText))
    expect(mark.backgroundColor).toBe('rgba(0, 0, 0, 0)')
    expect(mark.borderTopWidth).toBe('1px')
    expect(mark.color).toBe(resolved(proof, color.text))
    root.dispose()
  })

  it('rounds every homepage card to the 8px card radius', async () => {
    await page.viewport(1440, 900)
    const { host, root } = mount(<RondoWebApp initialHref="/" />)
    const proof = must<HTMLElement>(host, '[role="img"][aria-label^="JD Edwards replied"]')
    const factTile = [...host.querySelectorAll('section li')].find((el) =>
      el.textContent.startsWith('Sign-in'),
    )
    const cards = [
      heroMap(host).picture,
      must(host, '[role="img"][aria-label^="The same Orchestration in three environments"]'),
      must(host, '[role="img"][aria-label^="A one-step diff"] > div'),
      proof.children[0],
      proof.children[1],
      must(host, '[role="img"][aria-label^="Lot transfers waiting"]'),
      must(host, '[role="img"][aria-label^="Lot transfer on a rugged handheld"]'),
      must(host, '[role="img"][aria-label^="Ignition HMI"]'),
      [...heroMap(host).stage.children].find((el) => el.textContent === QUESTION),
      factTile,
    ]
    for (const card of cards) {
      if (card === undefined) {
        throw new Error('every homepage card must render')
      }
      const style = getComputedStyle(card)
      expect(style.borderTopLeftRadius, card.textContent.slice(0, 40)).toBe('8px')
      expect(style.borderBottomRightRadius, card.textContent.slice(0, 40)).toBe('8px')
    }
    root.dispose()
  })

  it('tells the changed, affected and untraceable nodes apart in forced colours', async () => {
    await page.viewport(1440, 900)
    const session = cdp()
    await session.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'forced-colors', value: 'active' }],
    })
    try {
      expect(matchMedia('(forced-colors: active)').matches).toBe(true)
      const { host, root } = mount(<RondoWebApp initialHref="/" />)
      const { stage } = heroMap(host)
      const highlight = resolved(stage, 'Highlight')
      const canvasText = resolved(stage, 'CanvasText')
      expect(highlight).not.toBe(canvasText)

      const changed = getComputedStyle(mapNode(stage, 'Enough quantity?'))
      expect(changed.outlineStyle).toBe('solid')
      expect(changed.outlineColor).toBe(highlight)
      const calm = getComputedStyle(mapNode(stage, 'Check the lot'))
      expect(calm.borderTopWidth).toBe('1px')
      expect(calm.borderTopStyle).toBe('solid')
      expect(calm.outlineStyle).toBe('none')
      // An affected node keeps its alert icon and gains a heavier border, since its tint is gone.
      for (const name of ['Post the transfer', 'P4113', 'Lot transfer']) {
        const affected = getComputedStyle(mapNode(stage, name))
        expect(affected.borderTopWidth, name).toBe('2px')
        expect(affected.borderTopStyle, name).toBe('solid')
      }
      const unknown = getComputedStyle(mapNode(stage, 'P4113 business functions'))
      expect(unknown.borderTopStyle).toBe('dashed')
      expect(unknown.borderTopWidth).toBe('1px')

      // Edges and the question drop their palette colours for ones the user's theme guarantees.
      const edges = [...stage.querySelectorAll(':scope > svg > path')]
      expect(edges).toHaveLength(3)
      for (const edge of edges) {
        expect(getComputedStyle(edge).stroke).toBe(canvasText)
      }
      const question = [...stage.children].find((el) => el.textContent === QUESTION)
      if (question === undefined) {
        throw new Error('the hero map must ask its question')
      }
      expect(getComputedStyle(question).borderTopStyle).toBe('solid')
      expect(getComputedStyle(question).borderTopColor).toBe(highlight)
      root.dispose()
    } finally {
      await session.send('Emulation.setEmulatedMedia', {
        features: [{ name: 'forced-colors', value: 'none' }],
      })
    }
  })

  it('gives phone header links and the theme switch 44px targets on one row', async () => {
    document.body.style.margin = '0'
    const { host, root } = mount(<RondoWebApp initialHref="/" />)
    const header = must<HTMLElement>(host, 'header')
    const targets = [
      ...header.querySelectorAll<HTMLElement>('nav a'),
      must<HTMLElement>(header, 'button[aria-pressed]'),
    ]
    expect(targets.map((el) => el.textContent.trim())).toEqual(['Overview', 'Docs', 'Studio', ''])
    for (const width of [390, 720]) {
      await page.viewport(width, 844)
      const rects = targets.map((el) => el.getBoundingClientRect())
      for (const [index, rect] of rects.entries()) {
        expect(rect.height, `${width}px target ${index}`).toBeGreaterThanOrEqual(44)
        expect(rect.width, `${width}px target ${index}`).toBeGreaterThanOrEqual(44)
      }
      // One header row: every target shares a centre line, and nothing spills sideways.
      const centres = rects.map((rect) => Math.round(rect.top + rect.height / 2))
      expect(Math.max(...centres) - Math.min(...centres), `${width}px`).toBeLessThanOrEqual(1)
      expect(header.scrollWidth).toBeLessThanOrEqual(header.clientWidth)
    }
    // The theme switch is a 44px square on a phone and stays compact beside a pointer.
    const themeSwitch = targets[3]?.getBoundingClientRect()
    expect(themeSwitch?.width).toBe(44)
    expect(themeSwitch?.height).toBe(44)
    await page.viewport(1440, 900)
    expect(targets[3]?.getBoundingClientRect().height).toBe(30)
    root.dispose()
  })

  it('outlines the header call to action on the dark header in light mode', async () => {
    await page.viewport(1440, 900)
    const { host, root } = mount(<RondoWebApp initialHref="/" />)
    const header = must<HTMLElement>(host, 'header')
    const cta = (): CSSStyleDeclaration => {
      const found = [...header.querySelectorAll('button')].find(
        (el) => el.textContent.trim() === 'Open the sample Orchestration',
      )
      if (found === undefined) {
        throw new Error('the header must offer the sample')
      }
      return getComputedStyle(found)
    }
    const muted = resolved(header, color.headerMuted)
    expect(must(host, '[data-theme]').getAttribute('data-theme')).toBe('light')
    expect(cta().borderTopWidth).toBe('1px')
    expect(cta().borderTopStyle).toBe('solid')
    expect(cta().borderTopColor).toBe(muted)
    expect(cta().borderBottomColor).toBe(muted)
    // The border is a real edge: it differs from the header it sits on.
    expect(muted).not.toBe(getComputedStyle(header).backgroundColor)

    // In dark mode the edge turns Bright Teal instead of the muted header grey.
    must<HTMLButtonElement>(header, 'button[aria-pressed]').click()
    root.flush()
    expect(must(host, '[data-theme]').getAttribute('data-theme')).toBe('dark')
    await vi.waitFor(() => expect(cta().borderTopColor).not.toBe(muted))
    root.dispose()
  })

  it('fits the docs rail call to action inside the rail at 1440px', async () => {
    await page.viewport(1440, 900)
    const { host, root } = mount(<RondoWebApp initialHref="/docs" />)
    await vi.waitFor(() => expect(host.querySelector('article h1')).not.toBeNull(), {
      timeout: 5_000,
    })
    const rail = must<HTMLElement>(host, '[aria-label="On this page"]')
    const scroller = must<HTMLElement>(rail, ':scope > div')
    const button = must<HTMLButtonElement>(rail, 'button')
    const tryCard = button.parentElement
    if (tryCard === null) {
      throw new Error('the rail button must sit in its card')
    }
    expect(tryCard.textContent).toContain('Try it in your browser')
    // Nothing in the rail is wider than the rail, so it never grows a sideways scrollbar.
    expect(scroller.scrollWidth).toBeLessThanOrEqual(scroller.clientWidth)
    expect(getComputedStyle(scroller).overflowX).toBe('hidden')
    const railBox = rail.getBoundingClientRect()
    const cardBox = tryCard.getBoundingClientRect()
    expect(cardBox.right).toBeLessThanOrEqual(railBox.right)
    expect(cardBox.width).toBeGreaterThan(railBox.width - 1)
    expect(getComputedStyle(tryCard).padding).toBe('16px')
    expect(button.getBoundingClientRect().right).toBeLessThanOrEqual(cardBox.right - 16)
    expect(button.textContent.trim()).toBe('Open the sample')
    root.dispose()
  })

  it('caps documentation prose near 72 characters a line', async () => {
    await page.viewport(1440, 900)
    const { host, root } = mount(<DocsPage slug="overview" theme="light" onNavigate={() => {}} />)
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

  it('fits the comparison, closing call to action, footer links and Writes pill on a 390px phone', async () => {
    await page.viewport(390, 844)
    document.body.style.margin = '0'
    const { host, root } = mount(<RondoWebApp initialHref="/" />)
    const { grid, boxes } = environmentTable(host)
    const card = grid.getBoundingClientRect()
    expect(boxes).toHaveLength(16)
    expect(grid.scrollWidth).toBeLessThanOrEqual(grid.clientWidth)
    for (const box of boxes) {
      const rect = box.getBoundingClientRect()
      const label = `${box.textContent} at ${Math.round(rect.left)}px`
      expect(rect.right, label).toBeLessThanOrEqual(card.right - 1)
      // The words stay inside their own box: nothing spills sideways or is cut off below.
      const words = document.createRange()
      words.selectNodeContents(box)
      const text = words.getBoundingClientRect()
      expect(text.left, label).toBeGreaterThanOrEqual(rect.left)
      expect(text.right, label).toBeLessThanOrEqual(rect.right)
      expect(text.top, label).toBeGreaterThanOrEqual(rect.top)
      expect(text.bottom, label).toBeLessThanOrEqual(rect.bottom)
      expect(box.scrollHeight, label).toBeLessThanOrEqual(box.clientHeight)
    }
    const icons = [...grid.querySelectorAll('svg')]
    expect(icons).toHaveLength(13)
    for (const icon of icons) {
      expect(icon.getBoundingClientRect().width).toBe(16)
      expect(icon.getBoundingClientRect().height).toBe(16)
    }
    // "older" wraps onto its own lines inside the amber cell instead of running under the border.
    const older = withText(grid, 'div', '3 Mar · JDOE · older')
    expect(older.getBoundingClientRect().height).toBeGreaterThan(40)
    expect(getComputedStyle(older).overflow).toBe('visible')

    const closing = [...host.querySelectorAll<HTMLElement>('section')].at(-1)
    if (closing === undefined) {
      throw new Error('the homepage must end on a closing section')
    }
    const cta = must<HTMLButtonElement>(closing, 'button').getBoundingClientRect()
    expect(cta.width).toBeGreaterThanOrEqual(closing.getBoundingClientRect().width - 1)
    expect(cta.height).toBeGreaterThanOrEqual(48)

    const footerLinks = [...host.querySelectorAll<HTMLElement>('footer a')]
    expect(footerLinks.map((el) => el.textContent)).toEqual(['Docs', 'Studio', 'SDK', 'GitHub'])
    for (const link of footerLinks) {
      expect(link.getBoundingClientRect().height, link.textContent).toBeGreaterThanOrEqual(44)
    }

    const { stacked } = heroMap(host)
    const post = withText(stacked, 'strong', 'Post the transfer').parentElement
    const pill = post?.lastElementChild
    const next = post?.nextElementSibling
    if (
      post === null ||
      pill === null ||
      pill === undefined ||
      next === null ||
      next === undefined
    ) {
      throw new Error('the stacked map must draw the writing step above another card')
    }
    expect(pill.textContent).toBe('Writes')
    expect(next.textContent).toContain('Alert the lead')
    expect(
      next.getBoundingClientRect().top - pill.getBoundingClientRect().bottom,
    ).toBeGreaterThanOrEqual(12)
    root.dispose()
  })

  it('draws every picture icon in the text colour a forced-colours theme guarantees', async () => {
    await page.viewport(1440, 900)
    const session = cdp()
    await session.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'forced-colors', value: 'active' }],
    })
    try {
      expect(matchMedia('(forced-colors: active)').matches).toBe(true)
      const { host, root } = mount(<RondoWebApp initialHref="/" />)
      const { picture, stage } = heroMap(host)
      const canvasText = resolved(stage, 'CanvasText')
      const fill = (icon: Element | null | undefined, name: string): string => {
        if (icon === null || icon === undefined) {
          throw new Error(`${name} must draw an icon`)
        }
        return getComputedStyle(icon).fill
      }
      const proof = must<HTMLElement>(host, '[role="img"][aria-label^="JD Edwards replied"]')
      const named: readonly (readonly [string, Element | null | undefined])[] = [
        ['the P4113 warning triangle', mapNode(stage, 'P4113').querySelector('svg')],
        ['the Writes badge', mapNode(stage, 'Post the transfer').querySelector('[title] svg')],
        ['the Read-only lock', picture.querySelector('[title="Read-only"] svg')],
        ['the Unconfirmed badge', proof.querySelector('[title="Unconfirmed"] svg')],
      ]
      for (const [name, icon] of named) {
        expect(fill(icon, name), name).toBe(canvasText)
      }
      for (const label of [
        'Rondo map',
        'The same Orchestration in three environments',
        'JD Edwards replied',
        'Lot transfers waiting',
        'Lot transfer on a rugged handheld',
        'Ignition HMI',
      ]) {
        const icons = [
          ...must(host, `[role="img"][aria-label^="${label}"]`).querySelectorAll(
            'svg[aria-hidden]',
          ),
        ]
        expect(icons.length, label).toBeGreaterThan(0)
        for (const icon of icons) {
          expect(fill(icon, label), label).toBe(canvasText)
        }
      }
      // The map's connectors stay lines: recolouring the icons never fills the edge layer.
      expect(getComputedStyle(must(stage, ':scope > svg')).fill).toBe('none')
      root.dispose()
    } finally {
      await session.send('Emulation.setEmulatedMedia', {
        features: [{ name: 'forced-colors', value: 'none' }],
      })
    }
  })

  it('gives every footer link a centred 44px square target on a 390px phone', async () => {
    await page.viewport(390, 844)
    document.body.style.margin = '0'
    const { host, root } = mount(<RondoWebApp initialHref="/" />)
    const footer = must<HTMLElement>(host, 'footer')
    const links = [...footer.querySelectorAll<HTMLElement>('a')]
    expect(links.map((el) => el.textContent)).toEqual(['Docs', 'Studio', 'SDK', 'GitHub'])
    for (const link of links) {
      const rect = link.getBoundingClientRect()
      expect(rect.height, link.textContent).toBeGreaterThanOrEqual(44)
      expect(rect.width, link.textContent).toBeGreaterThanOrEqual(44)
      const words = contentBox(link)
      const centre = rect.left + rect.width / 2
      expect(Math.abs(words.left + words.width / 2 - centre), link.textContent).toBeLessThanOrEqual(
        1,
      )
      expect(rect.right, link.textContent).toBeLessThanOrEqual(390)
    }
    // The wider targets still share one row and never push the page sideways.
    expect(new Set(links.map((el) => Math.round(el.getBoundingClientRect().top))).size).toBe(1)
    expect(footer.scrollWidth).toBeLessThanOrEqual(footer.clientWidth)
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390)
    root.dispose()
  })

  it('never ends a comparison line on a middot, from a 390px phone to a 1440px desktop', async () => {
    document.body.style.margin = '0'
    const { host, root } = mount(<RondoWebApp initialHref="/" />)
    const { grid, boxes } = environmentTable(host)
    const cells = boxes.filter((el) => el.tagName === 'DIV')
    expect(cells).toHaveLength(12)
    for (const width of [390, 720, 721, 900, 1040, 1041, 1440]) {
      await page.viewport(width, 844)
      for (const cell of cells) {
        const lines = renderedLines(cell)
        expect(lines.join('').length, `${width}px ${cell.textContent}`).toBeGreaterThan(0)
        for (const line of lines) {
          expect(line, `${width}px ${cell.textContent}`).not.toMatch(/^·|·$/)
        }
      }
      expect(grid.scrollWidth, `${width}px`).toBeLessThanOrEqual(grid.clientWidth)
    }
    // On a phone the date and the user each keep a whole line of their own.
    await page.viewport(390, 844)
    expect(renderedLines(withText(grid, 'div', '4 Sep · KLEE'))).toEqual(['4 Sep', 'KLEE'])
    expect(renderedLines(withText(grid, 'div', '3 Mar · JDOE · older'))).toEqual([
      '3 Mar',
      'JDOE',
      'older',
    ])
    // A desktop column has room for the date and the user side by side.
    await page.viewport(1440, 900)
    expect(renderedLines(withText(grid, 'div', '4 Sep · KLEE'))).toEqual(['4 Sep · KLEE'])
    root.dispose()
  })

  it('fits the whole EnterpriseOne table inside its tile on 390px and 360px phones', async () => {
    document.body.style.margin = '0'
    const { host, root } = mount(<RondoWebApp initialHref="/" />)
    const tile = must<HTMLElement>(host, '[role="img"][aria-label^="Lot transfers waiting"]')
    const rows = [...tile.querySelectorAll<HTMLElement>('strong')]
      .filter((el) => /^\d{7}$/.test(el.textContent))
      .map((el) => [...(el.parentElement?.children ?? [])])
    expect(rows).toHaveLength(5)
    for (const width of [390, 360]) {
      await page.viewport(width, 844)
      const frame = tile.getBoundingClientRect()
      expect(frame.right, `${width}px`).toBeLessThanOrEqual(width)
      const table = must<HTMLElement>(tile, ':scope > div').getBoundingClientRect()
      // The window sits inside the tile with the same margin on both sides.
      expect(table.left - frame.left, `${width}px`).toBeGreaterThanOrEqual(12)
      expect(
        Math.abs(table.left - frame.left - (frame.right - table.right)),
        `${width}px`,
      ).toBeLessThanOrEqual(1)
      const heading = contentBox(withText(tile, 'span', 'Quantity'))
      expect(heading.right, `${width}px`).toBeLessThanOrEqual(table.right - 8)
      for (const [lot, reason, action, quantity] of rows) {
        if (
          lot === undefined ||
          reason === undefined ||
          action === undefined ||
          quantity === undefined
        ) {
          throw new Error('each row must hold a lot, a reason, an action and a quantity')
        }
        const name = `${width}px lot ${lot.textContent}`
        expect(action.textContent, name).toBe('Review lot')
        const button = action.getBoundingClientRect()
        // Each column clears the next, and the action keeps clear air before the window's edge.
        expect(contentBox(lot).right, name).toBeLessThanOrEqual(contentBox(reason).left - 4)
        expect(contentBox(reason).right, name).toBeLessThanOrEqual(button.left - 4)
        expect(button.right, name).toBeLessThanOrEqual(contentBox(quantity).left - 8)
        expect(button.right, name).toBeLessThanOrEqual(table.right - 40)
        expect(contentBox(quantity).right, name).toBeLessThanOrEqual(table.right - 8)
        // The quantity sits under its heading, and nothing is shortened to make room.
        expect(Math.abs(contentBox(quantity).left - heading.left), name).toBeLessThanOrEqual(1)
        const reasonLabel = must<HTMLElement>(reason, '[title] > span')
        expect(reasonLabel.scrollWidth, name).toBeLessThanOrEqual(reasonLabel.clientWidth)
      }
    }
    root.dispose()
  })

  it('draws both unconfirmed-verdict actions as full-width touch buttons on a 390px phone', async () => {
    document.body.style.margin = '0'
    const { host, root } = mount(<RondoWebApp initialHref="/" />)
    const proof = must<HTMLElement>(host, '[role="img"][aria-label^="JD Edwards replied"]')
    const verdict = must<HTMLElement>(proof, ':scope > :has(> strong)')
    expect(verdict.textContent).toContain('No document number')
    const check = withText(verdict, 'span', 'Check P4113 in JD Edwards')
    const mark = withText(verdict, 'span', 'Mark as posted')
    await page.viewport(390, 844)
    const card = verdict.getBoundingClientRect()
    const inset = parseFloat(getComputedStyle(verdict).paddingLeft)
    for (const action of [check, mark]) {
      const name = action.textContent
      const rect = action.getBoundingClientRect()
      expect(rect.height, name).toBeGreaterThanOrEqual(44)
      expect(rect.left, name).toBeLessThanOrEqual(card.left + inset + 3)
      expect(rect.right, name).toBeGreaterThanOrEqual(card.right - inset - 3)
      expect(rect.right, name).toBeLessThanOrEqual(card.right - inset)
      // The label sits in the middle of its button.
      const words = contentBox(action)
      expect(
        Math.abs(words.left + words.width / 2 - (rect.left + rect.width / 2)),
        name,
      ).toBeLessThanOrEqual(1)
      expect(
        Math.abs(words.top + words.height / 2 - (rect.top + rect.height / 2)),
        name,
      ).toBeLessThanOrEqual(1)
    }
    // One button under the other, with a gap a thumb can tell apart.
    expect(
      mark.getBoundingClientRect().top - check.getBoundingClientRect().bottom,
    ).toBeGreaterThanOrEqual(8)
    expect(card.right).toBeLessThanOrEqual(390)

    // Beside a pointer they stay compact and share a row.
    await page.viewport(1440, 900)
    expect(check.getBoundingClientRect().height).toBeLessThan(40)
    expect(
      Math.abs(check.getBoundingClientRect().top - mark.getBoundingClientRect().top),
    ).toBeLessThanOrEqual(1)
    root.dispose()
  })

  it('puts each step label on the row of its DV, PY and PD cells at 1440px', async () => {
    await page.viewport(1440, 900)
    const { host, root } = mount(<RondoWebApp initialHref="/" />)
    const { grid, boxes } = environmentTable(host)
    expect(boxes).toHaveLength(16)
    for (const step of ['Lot check', 'Rule', 'Transfer', 'Alert']) {
      const label = withText(grid, 'strong', step)
      const row = label.getBoundingClientRect()
      const cells = boxes.filter(
        (el) => el !== label && Math.abs(el.getBoundingClientRect().top - row.top) < 0.5,
      )
      expect(cells, step).toHaveLength(3)
      for (const cell of cells) {
        expect(Math.abs(cell.getBoundingClientRect().bottom - row.bottom), step).toBeLessThan(0.5)
      }
      expect(new Set(cells.map((el) => Math.round(el.getBoundingClientRect().left))).size).toBe(3)
    }
    // "Step" reads as the fourth column heading: on the same baseline as DV, PY and PD.
    const headings = ['Step', 'DV', 'PY', 'PD'].map((name) =>
      baseline(withText(grid, 'span, strong', name)),
    )
    expect(Math.max(...headings) - Math.min(...headings)).toBeLessThanOrEqual(1)
    const firstRow = withText(grid, 'strong', 'Lot check').getBoundingClientRect()
    expect(Math.max(...headings)).toBeLessThan(firstRow.top)
    root.dispose()
  })

  it('clears the rule, its question and P4113 above a 760px fold at 1000px, with a key for amber', async () => {
    await page.viewport(1000, 760)
    document.body.style.margin = '0'
    const { host, root } = mount(<RondoWebApp initialHref="/" />)
    const { picture, stage } = heroMap(host)
    const question = [...stage.children].find((el) => el.textContent === QUESTION)
    const parts = [mapNode(stage, 'Enough quantity?'), question, mapNode(stage, 'P4113')]
    for (const part of parts) {
      expect(part?.getBoundingClientRect().bottom, part?.textContent).toBeLessThanOrEqual(760)
    }
    const key = withText(picture, 'span', 'Affected by this change')
    expect(isShown(key)).toBe(true)
    expect(key.getBoundingClientRect().bottom).toBeLessThanOrEqual(760)
    // The key's swatch is drawn the way an affected node is: the same amber fill and edge.
    const swatch = getComputedStyle(must(key, 'span'))
    const affected = getComputedStyle(mapNode(stage, 'P4113'))
    expect(swatch.backgroundColor).toBe(affected.backgroundColor)
    expect(swatch.borderTopColor).toBe(affected.borderTopColor)
    expect(swatch.backgroundColor).not.toBe(
      getComputedStyle(mapNode(stage, 'Check the lot')).backgroundColor,
    )
    // The key stays inside the window frame on a phone too.
    await page.viewport(390, 844)
    expect(isShown(key)).toBe(true)
    expect(key.getBoundingClientRect().right).toBeLessThanOrEqual(
      picture.getBoundingClientRect().right,
    )
    root.dispose()
  })

  it('shows the dark impact map in dark docs, never the light slab', async () => {
    await page.viewport(1440, 900)
    const { host, root } = mount(<RondoWebApp initialHref="/docs" />)
    const loaded = async (name: RegExp): Promise<HTMLImageElement> => {
      await vi.waitFor(
        () => {
          const image = host.querySelector<HTMLImageElement>('article img')
          expect(image?.currentSrc).toMatch(name)
          expect(image?.complete).toBe(true)
          expect(image?.naturalWidth).toBeGreaterThan(0)
        },
        { timeout: 5_000 },
      )
      return must<HTMLImageElement>(host, 'article img')
    }
    expect(cornerBrightness(await loaded(/impact-map(?!-dark)/))).toBeGreaterThan(600)

    must<HTMLButtonElement>(host, 'header button[aria-pressed]').click()
    root.flush()
    expect(must(host, '[data-theme]').getAttribute('data-theme')).toBe('dark')
    const dark = await loaded(/impact-map-dark/)
    expect(cornerBrightness(dark)).toBeLessThan(240)
    expect(host.querySelectorAll('article img')).toHaveLength(1)
    expect(dark.alt).toContain('What breaks if I change this?')
    root.dispose()
  })

  it('outlines the dark header call to action, leaving the hero button the only filled one above the fold', async () => {
    await page.viewport(1440, 900)
    document.body.style.margin = '0'
    const { host, root } = mount(<RondoWebApp initialHref="/" />)
    const header = must<HTMLElement>(host, 'header')
    must<HTMLButtonElement>(header, 'button[aria-pressed]').click()
    root.flush()
    expect(must(host, '[data-theme]').getAttribute('data-theme')).toBe('dark')
    const samples = [...host.querySelectorAll<HTMLButtonElement>('button')].filter(
      (el) =>
        el.textContent.trim() === 'Open the sample Orchestration' &&
        isShown(el) &&
        el.getBoundingClientRect().bottom <= 900,
    )
    const headerCta = samples.find((el) => header.contains(el))
    const heroCta = samples.find((el) => !header.contains(el))
    if (headerCta === undefined || heroCta === undefined) {
      throw new Error('the header and the hero must both offer the sample above the fold')
    }
    expect(samples).toHaveLength(2)
    const teal = resolved(header, color.action)
    const headerBg = getComputedStyle(header).backgroundColor
    await vi.waitFor(() =>
      expect(getComputedStyle(headerCta).backgroundColor).toBe('rgba(0, 0, 0, 0)'),
    )
    const outlined = getComputedStyle(headerCta)
    // A crisp Bright Teal edge on the header's own dark surface, with the header's text colour.
    expect(outlined.borderTopWidth).toBe('1px')
    expect(outlined.borderTopStyle).toBe('solid')
    for (const edge of ['Top', 'Right', 'Bottom', 'Left'] as const) {
      expect(outlined[`border${edge}Color`], edge).toBe(teal)
    }
    expect(contrast(teal, headerBg)).toBeGreaterThanOrEqual(3)
    expect(outlined.color).toBe(resolved(header, color.headerText))
    expect(contrast(outlined.color, headerBg)).toBeGreaterThanOrEqual(4.5)
    // The hero keeps the one filled teal button a first screen shows.
    expect(getComputedStyle(heroCta).backgroundColor).toBe(teal)
    expect(samples.filter((el) => getComputedStyle(el).backgroundColor === teal)).toEqual([heroCta])
    // Both themes draw the header button the same size.
    const dark = headerCta.getBoundingClientRect()
    must<HTMLButtonElement>(header, 'button[aria-pressed]').click()
    root.flush()
    expect(must(host, '[data-theme]').getAttribute('data-theme')).toBe('light')
    expect(headerCta.getBoundingClientRect().width).toBe(dark.width)
    expect(headerCta.getBoundingClientRect().height).toBe(dark.height)
    root.dispose()
  })

  it('draws the EnterpriseOne table at full size, with no zoom, on 390px and 375px phones', async () => {
    document.body.style.margin = '0'
    const { host, root } = mount(<RondoWebApp initialHref="/" />)
    const tile = must<HTMLElement>(host, '[role="img"][aria-label^="Lot transfers waiting"]')
    const table = must<HTMLElement>(tile, ':scope > div')
    const heading = withText(tile, 'span', 'Quantity')
    await page.viewport(1440, 900)
    const desktopHeading = contentBox(heading).width
    const scale = [typeScale.xs, typeScale.sm, typeScale.md].map((token) => {
      const probe = document.createElement('span')
      probe.style.fontSize = token
      table.append(probe)
      const size = getComputedStyle(probe).fontSize
      probe.remove()
      return size
    })
    for (const [width, height] of [
      [390, 844],
      [375, 812],
    ] as const) {
      await page.viewport(width, height)
      for (const el of [tile, ...tile.querySelectorAll<HTMLElement>('*')]) {
        expect(getComputedStyle(el).zoom, `${width}px ${el.tagName}`).toBe('1')
        expect(getComputedStyle(el).transform, `${width}px ${el.tagName}`).toBe('none')
      }
      // Nothing is scaled: a heading that keeps its type size is as wide as it is on a desktop.
      expect(Math.abs(contentBox(heading).width - desktopHeading), `${width}px`).toBeLessThan(0.1)
      // Every word keeps a size from the type scale that a phone reader can make out.
      const words = [...table.querySelectorAll<HTMLElement>('strong, span')].filter(
        (el) => el.children.length === 0 && el.textContent !== '',
      )
      expect(words.length, `${width}px`).toBeGreaterThanOrEqual(26)
      for (const word of words) {
        const size = getComputedStyle(word).fontSize
        expect(scale, `${width}px ${word.textContent}`).toContain(size)
        expect(parseFloat(size), `${width}px ${word.textContent}`).toBeGreaterThanOrEqual(12)
      }
      // The table fits by layout alone: no box holds more than it shows from side to side.
      for (const box of [tile, table, ...table.querySelectorAll<HTMLElement>(':scope > div')]) {
        expect(box.scrollWidth, `${width}px`).toBeLessThanOrEqual(box.clientWidth)
      }
      // The window's title, its headings and its lots share one left edge.
      const edges = ['Lots that need a decision', 'Lot', '0048213'].map(
        (text) => contentBox(withText(table, 'strong, span', text)).left,
      )
      expect(Math.max(...edges) - Math.min(...edges), `${width}px`).toBeLessThanOrEqual(1)
      expect(tile.getBoundingClientRect().left, `${width}px`).toBeGreaterThanOrEqual(0)
      expect(tile.getBoundingClientRect().right, `${width}px`).toBeLessThanOrEqual(width)
      expect(document.documentElement.scrollWidth, `${width}px`).toBeLessThanOrEqual(width)
    }
    root.dispose()
  })

  it('keeps the scanner offline note on one line from a 1440px desktop to a 390px phone', async () => {
    document.body.style.margin = '0'
    const { host, root } = mount(<RondoWebApp initialHref="/" />)
    const tile = must<HTMLElement>(host, '[role="img"][aria-label^="Lot transfer on a rugged"]')
    const note = withText(tile, 'span', 'Offline · 3 scans saved on device')
    const screen = note.parentElement
    const scanner = screen?.parentElement
    if (screen === null || scanner === null || scanner === undefined) {
      throw new Error('the offline note must sit on the scanner screen')
    }
    for (const [width, height] of [
      [1440, 900],
      [1000, 760],
      [390, 844],
    ] as const) {
      await page.viewport(width, height)
      // "device" never drops to a line of its own.
      expect(renderedLines(note), `${width}px`).toEqual(['Offline · 3 scans saved on device'])
      const words = contentBox(note)
      const box = screen.getBoundingClientRect()
      const inset = parseFloat(getComputedStyle(screen).paddingLeft)
      expect(words.left, `${width}px`).toBeGreaterThanOrEqual(box.left + inset - 0.5)
      expect(words.right, `${width}px`).toBeLessThanOrEqual(box.right - inset + 0.5)
      expect(screen.scrollWidth, `${width}px`).toBeLessThanOrEqual(screen.clientWidth)
      // The handheld still stands whole inside its tile.
      expect(scanner.getBoundingClientRect().left, `${width}px`).toBeGreaterThanOrEqual(
        tile.getBoundingClientRect().left + 16,
      )
      expect(scanner.getBoundingClientRect().right, `${width}px`).toBeLessThanOrEqual(
        tile.getBoundingClientRect().right - 16,
      )
      expect(document.documentElement.scrollWidth, `${width}px`).toBeLessThanOrEqual(width)
    }
    root.dispose()
  })

  it('starts the footer Docs label on the brand and legal left margin of a 390px phone', async () => {
    await page.viewport(390, 844)
    document.body.style.margin = '0'
    const { host, root } = mount(<RondoWebApp initialHref="/" />)
    const footer = must<HTMLElement>(host, 'footer')
    const links = [...footer.querySelectorAll<HTMLElement>('a')]
    const docs = withText(footer, 'a', 'Docs')
    const brand = must<SVGElement>(footer, 'svg').getBoundingClientRect().left
    const legal = contentBox(must(footer, 'p')).left
    expect(Math.abs(brand - legal)).toBeLessThanOrEqual(1)
    expect(Math.abs(contentBox(docs).left - brand)).toBeLessThanOrEqual(2)
    expect(Math.abs(contentBox(docs).left - legal)).toBeLessThanOrEqual(2)
    // The touch target reaches into the gutter without leaving the screen or covering its neighbour.
    expect(docs.getBoundingClientRect().left).toBeGreaterThanOrEqual(0)
    for (const [index, link] of links.entries()) {
      const next = links[index + 1]
      if (next !== undefined) {
        expect(next.getBoundingClientRect().left, link.textContent).toBeGreaterThanOrEqual(
          link.getBoundingClientRect().right,
        )
      }
    }
    expect(footer.scrollWidth).toBeLessThanOrEqual(footer.clientWidth)
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390)
    root.dispose()
  })

  it('ships both docs maps as sharp 2x pictures of the hero map, teal where dark mode selects', async () => {
    await page.viewport(1440, 900)
    const { host, root } = mount(<RondoWebApp initialHref="/docs" />)
    const loaded = async (name: RegExp): Promise<HTMLImageElement> => {
      await vi.waitFor(
        () => {
          const image = host.querySelector<HTMLImageElement>('article img')
          expect(image?.currentSrc).toMatch(name)
          expect(image?.complete).toBe(true)
          expect(image?.naturalWidth).toBeGreaterThan(0)
        },
        { timeout: 5_000 },
      )
      return must<HTMLImageElement>(host, 'article img')
    }
    const light = await loaded(/impact-map(?!-dark)/)
    const lightSize = [light.naturalWidth, light.naturalHeight]
    expect(light.naturalWidth).toBeGreaterThanOrEqual(1200)
    // At 2x every CSS pixel is two device pixels, so both sides are even.
    expect(light.naturalWidth % 2).toBe(0)
    expect(light.naturalHeight % 2).toBe(0)
    // The page draws it at half its pixel width or less, so it stays sharp on a 2x screen.
    expect(light.getBoundingClientRect().width).toBeLessThanOrEqual(light.naturalWidth / 2)
    // Light mode selects in the dark action colour: no teal fill anywhere.
    expect(tealShare(light)).toBeLessThan(0.002)

    must<HTMLButtonElement>(host, 'header button[aria-pressed]').click()
    root.flush()
    const dark = await loaded(/impact-map-dark/)
    expect([dark.naturalWidth, dark.naturalHeight]).toEqual(lightSize)
    // The question and the selection ring are Bright Teal, as the live dark map draws them.
    expect(tealShare(dark)).toBeGreaterThan(0.01)
    root.dispose()
  })

  it('ends both docs maps on the picture itself, with no white hairline under the dark one', async () => {
    await page.viewport(1440, 900)
    const { host, root } = mount(<RondoWebApp initialHref="/docs" />)
    const loaded = async (name: RegExp): Promise<HTMLImageElement> => {
      await vi.waitFor(
        () => {
          const image = host.querySelector<HTMLImageElement>('article img')
          expect(image?.currentSrc).toMatch(name)
          expect(image?.complete).toBe(true)
          expect(image?.naturalWidth).toBeGreaterThan(0)
        },
        { timeout: 5_000 },
      )
      return must<HTMLImageElement>(host, 'article img')
    }
    const light = await loaded(/impact-map(?!-dark)/)
    expect(light.naturalWidth).toBeGreaterThanOrEqual(1200)
    // The last row still shows the frame's edges and the canvas dots, so it is never all white.
    expect(bottomRow(light).lightest).toBeLessThan(250)

    must<HTMLButtonElement>(host, 'header button[aria-pressed]').click()
    root.flush()
    const dark = await loaded(/impact-map-dark/)
    expect(dark.naturalWidth).toBeGreaterThanOrEqual(1200)
    expect(dark.naturalHeight % 2).toBe(0)
    expect(bottomRow(dark).mean).toBeLessThanOrEqual(180)
    // The picture's last row is as dark as its first: both are the dark map, edge to edge.
    expect(cornerBrightness(dark)).toBeLessThan(240)
    root.dispose()
  })

  it('tints the dark impact question, leaving the hero button the only Bright Teal fill above the fold', async () => {
    await page.viewport(1440, 900)
    document.body.style.margin = '0'
    const { host, root } = mount(<RondoWebApp initialHref="/" />)
    const { stage, stacked } = heroMap(host)
    const question = withText(stage, 'div', QUESTION)
    // Light mode's action colour is not the hero button's teal, so there the question stays filled.
    expect(getComputedStyle(question).backgroundColor).toBe(resolved(stage, color.action))

    must<HTMLButtonElement>(host, 'header button[aria-pressed]').click()
    root.flush()
    expect(must(host, '[data-theme]').getAttribute('data-theme')).toBe('dark')
    const teal = resolved(stage, color.action)
    expect(teal).toBe('rgb(56, 163, 199)')
    const heroCta = must<HTMLButtonElement>(must(host, 'section'), 'button')
    expect(heroCta.textContent.trim()).toBe('Open the sample Orchestration')
    await vi.waitFor(() => expect(getComputedStyle(heroCta).backgroundColor).toBe(teal))

    const tint = resolved(stage, color.brandTint)
    for (const callout of [question, withText(stacked, 'div', QUESTION)]) {
      const style = getComputedStyle(callout)
      expect(style.backgroundColor).toBe(tint)
      expect(style.backgroundColor).not.toBe(teal)
      for (const edge of ['Top', 'Right', 'Bottom', 'Left'] as const) {
        expect(style[`border${edge}Width`], edge).toBe('1px')
        expect(style[`border${edge}Style`], edge).toBe('solid')
        expect(style[`border${edge}Color`], edge).toBe(teal)
      }
      expect(style.color).toBe(resolved(stage, color.text))
      expect(contrast(style.color, style.backgroundColor)).toBeGreaterThanOrEqual(4.5)
      expect(contrast(teal, style.backgroundColor)).toBeGreaterThanOrEqual(3)
    }
    // The pointer toward the rule is cut from the same tint and carries the same edge.
    const pointer = getComputedStyle(question, '::before')
    expect(pointer.backgroundColor).toBe(tint)
    expect(pointer.borderLeftColor).toBe(teal)
    expect(pointer.borderBottomColor).toBe(teal)
    expect(pointer.borderLeftWidth).toBe('1px')
    expect(pointer.borderTopWidth).toBe('0px')

    // The header button eases out of its fill, so wait for the first screen to settle.
    const filled = (): HTMLElement[] =>
      [...host.querySelectorAll<HTMLElement>('*')].filter(
        (el) =>
          isShown(el) &&
          el.getBoundingClientRect().top < 900 &&
          getComputedStyle(el).backgroundColor === teal,
      )
    await vi.waitFor(() => expect(filled()).toEqual([heroCta]))
    root.dispose()
  })

  it('draws the Affected key as a flat amber bar, never a checkbox square, in light, dark and forced colours', async () => {
    await page.viewport(1440, 900)
    const { host, root } = mount(<RondoWebApp initialHref="/" />)
    const { picture } = heroMap(host)
    const key = withText(picture, 'span', 'Affected by this change')
    const bar = must<HTMLElement>(key, 'span')
    const flatBar = (mode: string): CSSStyleDeclaration => {
      const rect = bar.getBoundingClientRect()
      expect(rect.width, mode).toBeGreaterThanOrEqual(16)
      expect(rect.height, mode).toBeLessThanOrEqual(6)
      expect(rect.height, mode).toBeGreaterThanOrEqual(4)
      expect(rect.width, mode).toBeGreaterThanOrEqual(rect.height * 3)
      // The bar sits on the middle of its label's line.
      const words = contentBox(key)
      expect(
        Math.abs(rect.top + rect.height / 2 - (words.top + words.height / 2)),
        mode,
      ).toBeLessThanOrEqual(2)
      const style = getComputedStyle(bar)
      expect(style.borderTopStyle, mode).toBe('solid')
      expect(parseFloat(style.borderTopWidth), mode).toBeGreaterThanOrEqual(1)
      return style
    }
    const amber = (mode: string): string => {
      const style = flatBar(mode)
      expect(style.borderTopColor, mode).toBe(resolved(picture, color.warning))
      expect(style.backgroundColor, mode).toBe(resolved(picture, color.warningTint))
      return style.borderTopColor
    }
    const lightAmber = amber('light')
    must<HTMLButtonElement>(host, 'header button[aria-pressed]').click()
    root.flush()
    expect(must(host, '[data-theme]').getAttribute('data-theme')).toBe('dark')
    expect(amber('dark')).not.toBe(lightAmber)

    const session = cdp()
    await session.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'forced-colors', value: 'active' }],
    })
    try {
      expect(matchMedia('(forced-colors: active)').matches).toBe(true)
      const forced = flatBar('forced colours')
      // With its tint gone the bar is still an edge the theme guarantees against the window.
      expect(forced.borderTopColor).not.toBe(resolved(picture, 'Canvas'))
      root.dispose()
    } finally {
      await session.send('Emulation.setEmulatedMedia', {
        features: [{ name: 'forced-colors', value: 'none' }],
      })
    }
  })

  it('balances the hero value at 1000px so "base code." never dangles, and keeps one line at 1440px', async () => {
    document.body.style.margin = '0'
    await page.viewport(1000, 760)
    const { host, root } = mount(<RondoWebApp initialHref="/" />)
    const value = must<HTMLElement>(must(host, 'section'), 'p')
    expect(value.textContent).toMatch(/no custom base code\.$/)
    expect(['balance', 'pretty']).toContain(
      getComputedStyle(value).getPropertyValue('text-wrap-style'),
    )
    const lines = renderedLines(value)
    expect(lines).toHaveLength(2)
    expect(lines.join(' ')).toBe(value.textContent)
    const [first = '', last = ''] = lines
    expect(last.split(' ').length, last).toBeGreaterThanOrEqual(4)
    // Balanced: the second line is no stub beside the first.
    expect(last.length / first.length).toBeGreaterThan(0.6)

    await page.viewport(1440, 900)
    expect(renderedLines(value)).toEqual([value.textContent])
    root.dispose()
  })

  it('lines the three Build apps fact lists up row for row, with no void under the first', async () => {
    document.body.style.margin = '0'
    await page.viewport(1440, 900)
    const { host, root } = mount(<RondoWebApp initialHref="/" />)
    const lists = deviceFacts(host)
    expect(lists.map((tiles) => tiles.map((tile) => must(tile, 'strong').textContent))).toEqual([
      ['Clean Excel exports', 'Live UDC labels', '1-click actions', 'Inline UBE PDFs'],
      [
        '4-inch scanners, offline SQLite',
        'Zebra ZPL over port 9100',
        'F00165 Media Object photos',
        'F4111 stays clean',
      ],
      [
        'Local Gateway SQLite',
        'OPC-UA tag-quality gates',
        'Gateway station locks',
        'Post-commit PLC handshake',
      ],
    ])
    const [desktop = [], scanner = [], hmi = []] = lists
    const right = (el: Element): number => el.getBoundingClientRect().right
    // Side by side, each device stacks four facts and every fact shares a row with its neighbours.
    for (const tiles of lists) {
      expect(rowCounts(tiles)).toEqual([1, 1, 1, 1])
    }
    expectSameRows('1440px', [desktop, scanner, hmi])
    // The EnterpriseOne list ends where the other two end: nothing is left blank under it.
    const ends = [...host.querySelectorAll('figure > ul')].map((el) =>
      Math.round(el.getBoundingClientRect().bottom),
    )
    expect(ends).toHaveLength(3)
    expect(new Set(ends).size).toBe(1)

    // At 1000px EnterpriseOne takes a whole row, and its four facts fill two full rows of two.
    await page.viewport(1000, 760)
    const list = must<HTMLElement>(host, 'figure:first-child > ul')
    expect(desktop.every((tile) => tile.parentElement === list)).toBe(true)
    expect(rowCounts(desktop)).toEqual([2, 2])
    expect(desktop.filter((tile) => Math.abs(right(tile) - right(list)) <= 1)).toHaveLength(2)
    expect(rowCounts(scanner)).toEqual([1, 1, 1, 1])
    expect(rowCounts(hmi)).toEqual([1, 1, 1, 1])
    expectSameRows('1000px', [scanner, hmi])
    // A narrow tablet wraps the longer details, and the two lists still keep step.
    await page.viewport(760, 900)
    expect(rowCounts(desktop)).toEqual([2, 2])
    expectSameRows('760px', [scanner, hmi])

    // A phone stacks everything in one column.
    await page.viewport(390, 844)
    for (const tiles of lists) {
      expect(rowCounts(tiles)).toEqual([1, 1, 1, 1])
    }
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390)
    root.dispose()
  })

  it('opens a bare /studio address on the impact map and keeps Run one explicit mode away', async () => {
    await page.viewport(1440, 900)
    const here = `${location.pathname}${location.search}`
    history.replaceState(null, '', '/studio')
    const { host, root } = mount(<RondoWebApp />)
    const selected = (): string | undefined =>
      host.querySelector('button[role="tab"][aria-selected="true"]')?.textContent.trim()
    try {
      await vi.waitFor(
        () =>
          expect(must(host, '#impact-map-question').textContent).toBe(
            'What this orchestration touches',
          ),
        { timeout: 20_000 },
      )
      expect(`${location.pathname}${location.search}`).toBe(STUDIO_IMPACT_HREF)
      expect(selected()).toBe('Orchestrations')
      // Choosing Run is written to the address, so a reload stays in Run.
      withText(host, 'button[role="tab"]', 'Run').click()
      await vi.waitFor(() => expect(selected()).toBe('Run'))
      expect(`${location.pathname}${location.search}`).toBe('/studio?mode=run')
    } finally {
      root.dispose()
      history.replaceState(null, '', here)
    }
  }, 30_000)
})
