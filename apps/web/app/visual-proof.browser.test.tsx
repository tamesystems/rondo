import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { cdp, page } from 'vite-plus/test/browser'

import { color } from '@tamesystems/rondo-ui'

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

    // In dark mode the teal button already stands out, so it keeps its own edge.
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
