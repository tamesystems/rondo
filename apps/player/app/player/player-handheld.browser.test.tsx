import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import { page } from 'vite-plus/test/browser'

import type { EnterpriseOne, OrchestrationPayload } from '@tamesystems/rondo-host'
import { DEFAULT_STACK_CATALOG_CONFIG, type StackSpec } from '@tamesystems/rondo-stacks/core'
import { StatusBadge } from '@tamesystems/rondo-ui'

import { StackPlayerApp } from './App.tsx'
import { createOfflinePlayerHost } from './dev-mock.ts'

const TOUCH_TARGET_PX = 44

function nextFrames(count = 2): Promise<void> {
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

const disposers: (() => void)[] = []

afterEach(async () => {
  for (const dispose of disposers.splice(0)) {
    dispose()
  }
  document.body.innerHTML = ''
  document.body.style.margin = ''
  await page.viewport(1280, 800)
})

function mountPlayer(
  containerWidth: string,
  embeddedStackId?: string,
  enterpriseOne: EnterpriseOne = createOfflinePlayerHost('JDOE'),
) {
  document.body.style.margin = '0'
  const container = document.createElement('div')
  container.style.width = containerWidth
  document.body.append(container)
  const root = createRoot(container)
  root.render(
    <StackPlayerApp
      enterpriseOne={enterpriseOne}
      embedded={embeddedStackId !== undefined}
      initialStackId={embeddedStackId}
    />,
  )
  root.flush()
  disposers.push(() => root.dispose())
  const buttons = (label: string) =>
    [...container.querySelectorAll<HTMLButtonElement>('button')].filter(
      (b) => b.textContent?.trim() === label,
    )
  const rendererViewport = () =>
    container.querySelector('[data-e1-viewport]')?.getAttribute('data-e1-viewport')
  const openFirstApp = async () => {
    await waitUntil(() => buttons('Open').length > 0)
    buttons('Open')[0]!.click()
    await waitUntil(() => rendererViewport() !== undefined)
  }
  return { container, buttons, rendererViewport, openFirstApp }
}

function expectTouchTarget(node: HTMLElement): void {
  const label = node.textContent?.trim() || node.getAttribute('aria-label') || node.id
  expect(node.getBoundingClientRect().height, `"${label}" height`).toBeGreaterThanOrEqual(
    TOUCH_TARGET_PX,
  )
}

function expectNoHorizontalOverflow(container: HTMLElement): void {
  expect(container.scrollWidth, 'player content width').toBeLessThanOrEqual(
    container.clientWidth + 1,
  )
}

describe('Rondo Player handheld viewport in real Chromium', () => {
  it('turns a container under 600px into handheld touch chrome and a handheld StackRenderer', async () => {
    await page.viewport(1280, 800)
    const player = mountPlayer('390px')
    await waitUntil(() => player.buttons('Open').length > 0)
    await waitUntil(
      () => player.buttons('Open')[0]!.getBoundingClientRect().height >= TOUCH_TARGET_PX,
    )

    const catalogControls = [
      ...player.container.querySelectorAll<HTMLElement>('main button, main input'),
    ]
    expect(catalogControls.map((node) => node.textContent?.trim())).toEqual(
      expect.arrayContaining(['Open', 'Pin', 'Copy link', 'Refresh']),
    )
    expect(player.container.querySelector('#player-search')).not.toBeNull()
    for (const control of catalogControls) {
      expectTouchTarget(control)
    }
    expectNoHorizontalOverflow(player.container)

    await player.openFirstApp()
    expect(player.rendererViewport()).toBe('handheld')
    expect(player.buttons('More actions'), '"More actions" button').toHaveLength(1)
    player.buttons('More actions')[0]!.click()
    await waitUntil(() => player.buttons('Personalize').length > 0)
    for (const label of ['← All apps', 'Copy direct link', 'Personalize']) {
      expect(player.buttons(label), `"${label}" button`).toHaveLength(1)
      expectTouchTarget(player.buttons(label)[0]!)
    }
    player.buttons('Personalize')[0]!.click()
    await waitUntil(() => player.buttons('Reset to default').length > 0)
    expectTouchTarget(player.buttons('Reset to default')[0]!)
    expectNoHorizontalOverflow(player.container)
  })

  it('stays overflow-free in a 320px container', async () => {
    await page.viewport(1280, 800)
    const player = mountPlayer('320px')
    await waitUntil(() => player.buttons('Open').length > 0)
    await nextFrames(4)
    expectNoHorizontalOverflow(player.container)

    await player.openFirstApp()
    await waitUntil(() => player.rendererViewport() === 'handheld')
    expect(player.rendererViewport()).toBe('handheld')
    expectNoHorizontalOverflow(player.container)
  })

  it('follows the Player body across the 600px threshold as the window and container resize', async () => {
    await page.viewport(1280, 800)
    const player = mountPlayer('100%')
    await waitUntil(() => player.buttons('Open').length > 0)
    await nextFrames(4)
    expect(player.buttons('Open')[0]!.getBoundingClientRect().height).toBeLessThan(TOUCH_TARGET_PX)

    await player.openFirstApp()
    expect(player.rendererViewport()).toBe('desktop')

    await page.viewport(500, 800)
    await waitUntil(() => player.rendererViewport() === 'handheld')
    expect(player.rendererViewport()).toBe('handheld')
    expectTouchTarget(player.buttons('← All apps')[0]!)

    await page.viewport(1280, 800)
    await waitUntil(() => player.rendererViewport() === 'desktop')
    expect(player.rendererViewport()).toBe('desktop')
    expect(player.buttons('← All apps')[0]!.getBoundingClientRect().height).toBeLessThan(
      TOUCH_TARGET_PX,
    )

    // The threshold applies to the Player body: the width the app has left inside the page shell.
    const bodyWidth = () =>
      player.container.querySelector('main')!.firstElementChild!.getBoundingClientRect().width
    const shellChrome = player.container.getBoundingClientRect().width - bodyWidth()
    player.container.style.width = `${599 + shellChrome}px`
    await waitUntil(() => player.rendererViewport() === 'handheld')
    expect(bodyWidth()).toBe(599)
    expect(player.rendererViewport()).toBe('handheld')

    player.container.style.width = `${600 + shellChrome}px`
    await waitUntil(() => player.rendererViewport() === 'desktop')
    expect(bodyWidth()).toBe(600)
    expect(player.rendererViewport()).toBe('desktop')
  })

  it('derives the viewport from the embedded frame width when the Player runs without its shell', async () => {
    await page.viewport(1280, 800)
    const player = mountPlayer('390px', 'address-book-quick-update')
    await waitUntil(() => player.rendererViewport() === 'handheld')
    expect(player.container.querySelector('[data-embed-mode="cafeone"]')).not.toBeNull()
    expect(player.rendererViewport()).toBe('handheld')

    player.container.style.width = '600px'
    await waitUntil(() => player.rendererViewport() === 'desktop')
    expect(player.rendererViewport()).toBe('desktop')
  })

  it('paints the Updates JDE badge in the shared warning tone, unlike Read-only', async () => {
    await page.viewport(1280, 800)
    const player = mountPlayer('100%')
    await waitUntil(() => player.container.querySelector('[title="Updates JDE"]') !== null)

    const reference = document.createElement('div')
    document.body.append(reference)
    const referenceRoot = createRoot(reference)
    referenceRoot.render(
      <>
        <StatusBadge tone="warning" icon="alert" label="warning reference" />
        <StatusBadge tone="info" icon="info" label="info reference" />
      </>,
    )
    referenceRoot.flush()
    disposers.push(() => referenceRoot.dispose())

    const paint = (root: ParentNode, title: string) => {
      const style = getComputedStyle(root.querySelector<HTMLElement>(`[title="${title}"]`)!)
      return { background: style.backgroundColor, color: style.color }
    }
    expect(paint(player.container, 'Updates JDE')).toEqual(paint(reference, 'warning reference'))
    expect(paint(player.container, 'Updates JDE')).not.toEqual(paint(reference, 'info reference'))
  })

  it('starts every catalog card title at the same height across a row, whatever the copy length', async () => {
    await page.viewport(1280, 800)
    const base = createOfflinePlayerHost('JDOE')
    const { stackListForm, stackListOrchestration } = DEFAULT_STACK_CATALOG_CONFIG
    const rowset = [
      { id: 'short', description: 'Release holds.' },
      {
        id: 'long',
        description:
          'Review every held sales order for the branch, compare credit limits and open balances, and release the hold once the customer account has been cleared by the credit team.',
      },
      { id: 'none', description: '' },
    ].map((row) => ({
      F55STACKS_KY: row.id,
      F55STACKS_DL01: `App ${row.id}`,
      F55STACKS_DESC: row.description,
      F55STACKS_CAT: 'Orders',
      F55STACKS_OBNM: `STACK|${row.id}`,
      F55STACKS_MODE: 'QUERY',
    }))
    const player = mountPlayer('100%', undefined, {
      ...base,
      client: {
        async invoke(name: string, payload: OrchestrationPayload) {
          if (name === stackListOrchestration) {
            return { ServiceRequest1: { [stackListForm]: { data: { gridData: { rowset } } } } }
          }
          return base.client.invoke(name, payload)
        },
      },
    })
    await waitUntil(() => player.buttons('Open').length === 3)
    await nextFrames(4)

    const cards = [...player.container.querySelectorAll<HTMLElement>('article')]
    expect(cards).toHaveLength(3)
    const rects = cards.map((card) => ({
      card: card.getBoundingClientRect(),
      title: card.querySelector('h2')!.getBoundingClientRect(),
      open: [...card.querySelectorAll('button')].at(-1)!.getBoundingClientRect(),
    }))
    // One row of equal-height cards: the long description sets the height for all three.
    expect(new Set(rects.map((rect) => rect.card.top)).size).toBe(1)
    expect(new Set(rects.map((rect) => rect.card.height)).size).toBe(1)
    expect(rects[1]!.card.height).toBeGreaterThan(160)
    expect(new Set(rects.map((rect) => rect.title.top)).size).toBe(1)
    // The footer still sits on the bottom edge of every card.
    expect(new Set(rects.map((rect) => rect.open.bottom)).size).toBe(1)
  })

  it('packs a short catalog card body at the top instead of spreading it down a taller row', async () => {
    await page.viewport(1280, 800)
    const base = createOfflinePlayerHost('JDOE')
    const { stackListForm, stackListOrchestration } = DEFAULT_STACK_CATALOG_CONFIG
    const rowset = [
      { id: 'short', description: 'Release holds.' },
      {
        id: 'long',
        description:
          'Review every held sales order for the branch, compare credit limits and open balances, and release the hold once the customer account has been cleared by the credit team.',
      },
    ].map((row) => ({
      F55STACKS_KY: row.id,
      F55STACKS_DL01: `App ${row.id}`,
      F55STACKS_DESC: row.description,
      F55STACKS_OBNM: `STACK|${row.id}`,
      F55STACKS_MODE: 'MUTATION',
      F55STACKS_OBJ: 'P4210 · Reads F4201 · Writes F4201, F4211',
    }))
    const player = mountPlayer('100%', undefined, {
      ...base,
      client: {
        async invoke(name: string, payload: OrchestrationPayload) {
          if (name === stackListOrchestration) {
            return { ServiceRequest1: { [stackListForm]: { data: { gridData: { rowset } } } } }
          }
          return base.client.invoke(name, payload)
        },
      },
    })
    await waitUntil(() => player.buttons('Open').length === 2)
    await nextFrames(4)

    const [long, short] = [...player.container.querySelectorAll<HTMLElement>('article')]
    expect(short!.textContent).toContain('App short')
    expect(short!.getBoundingClientRect().height).toBe(long!.getBoundingClientRect().height)
    const linesOf = (card: HTMLElement) =>
      [...card.querySelectorAll('h2, p')].map((line) => line.getBoundingClientRect())
    const [title, copy, touches] = linesOf(short!)
    const [longTitle, , longTouches] = linesOf(long!)
    // Each line keeps its own height, the same as in the card whose copy fills the row.
    expect(title!.height).toBe(longTitle!.height)
    expect(touches!.height).toBe(longTouches!.height)
    // Title, description and JDE objects stay one tight block: 4px apart, plus the objects line's 2px margin.
    expect(copy!.top - title!.bottom).toBe(4)
    expect(touches!.top - copy!.bottom).toBe(6)
    // The spare height sits between the body and the footer.
    const footer = [...short!.querySelectorAll('button')].at(-1)!.getBoundingClientRect()
    expect(footer.top - touches!.bottom).toBeGreaterThan(30)
  })

  it('makes Open a full-width button on screens under 640px and an inline one from 640px up', async () => {
    await page.viewport(390, 844)
    const player = mountPlayer('100%')
    await waitUntil(() => player.buttons('Open').length > 0)
    await nextFrames(4)
    const card = player.container.querySelector<HTMLElement>('article')!
    const cardStyle = getComputedStyle(card)
    const contentWidth = () =>
      card.clientWidth -
      Number.parseFloat(cardStyle.paddingLeft) -
      Number.parseFloat(cardStyle.paddingRight)
    const open = () => player.buttons('Open')[0]!.getBoundingClientRect()
    const copyLink = () => player.buttons('Copy link')[0]!.getBoundingClientRect()

    expect(open().width).toBe(contentWidth())
    expect(open().top).toBeGreaterThanOrEqual(copyLink().bottom)
    expectTouchTarget(player.buttons('Open')[0]!)
    expectNoHorizontalOverflow(player.container)

    await page.viewport(639, 844)
    await nextFrames(4)
    expect(open().width).toBe(contentWidth())

    await page.viewport(640, 844)
    await nextFrames(4)
    expect(open().width).toBeLessThan(contentWidth() / 2)
    expect(open().top).toBeLessThan(copyLink().bottom)
    expect(open().left).toBeGreaterThan(copyLink().right)
  })

  it('folds Copy direct link and Personalize into a More actions menu on a handheld so the app starts one row higher', async () => {
    await page.viewport(390, 844)
    const player = mountPlayer('100%')
    await player.openFirstApp()
    await waitUntil(() => player.rendererViewport() === 'handheld')
    await waitUntil(() => player.buttons('More actions').length > 0)

    expect(player.buttons('More actions'), '"More actions" button').toHaveLength(1)
    const more = () => player.buttons('More actions')[0]!
    const chrome = more().parentElement!
    const appTop = () =>
      player.container.querySelector('[data-e1-viewport]')!.getBoundingClientRect().top
    expect(player.buttons('Copy direct link')).toHaveLength(0)
    expect(player.buttons('Personalize')).toHaveLength(0)
    expect(more().getAttribute('aria-expanded')).toBe('false')
    expectTouchTarget(more())
    // One row of touch-size chrome: back and More side by side, then the app.
    expect(more().getBoundingClientRect().top).toBe(
      player.buttons('← All apps')[0]!.getBoundingClientRect().top,
    )
    expect(chrome.getBoundingClientRect().height).toBeLessThan(TOUCH_TARGET_PX * 1.5)
    const closedAppTop = appTop()
    expect(closedAppTop - chrome.getBoundingClientRect().top).toBeLessThan(TOUCH_TARGET_PX * 1.5)

    more().click()
    await waitUntil(() => player.buttons('Personalize').length > 0)
    expect(more().getAttribute('aria-expanded')).toBe('true')
    const menu = player.container.querySelector<HTMLElement>(
      '[role="group"][aria-label="More actions"]',
    )!
    for (const label of ['Copy direct link', 'Personalize']) {
      expect(player.buttons(label), `"${label}" button`).toHaveLength(1)
      expect(menu.contains(player.buttons(label)[0]!), `"${label}" in the menu`).toBe(true)
      expectTouchTarget(player.buttons(label)[0]!)
    }
    expect(menu.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      more().getBoundingClientRect().bottom,
    )
    expect(appTop()).toBeGreaterThan(closedAppTop)
    expectNoHorizontalOverflow(player.container)

    player.buttons('Personalize')[0]!.click()
    await waitUntil(() => player.buttons('Reset to default').length > 0)
    expect(player.container.querySelector('[data-player-personalize]')).not.toBeNull()

    more().click()
    await waitUntil(() => player.buttons('Personalize').length === 0)
    expect(player.buttons('Copy direct link')).toHaveLength(0)
    expect(more().getAttribute('aria-expanded')).toBe('false')
  })

  it('keeps Copy direct link and Personalize in the running app chrome on a desktop, with no More actions menu', async () => {
    await page.viewport(1280, 800)
    const player = mountPlayer('100%')
    await player.openFirstApp()
    expect(player.rendererViewport()).toBe('desktop')
    expect(player.buttons('More actions')).toHaveLength(0)
    const back = player.buttons('← All apps')[0]!.getBoundingClientRect()
    for (const label of ['Copy direct link', 'Personalize']) {
      expect(player.buttons(label), `"${label}" button`).toHaveLength(1)
      expect(player.buttons(label)[0]!.getBoundingClientRect().top).toBe(back.top)
    }
  })
})

const EXCEPTION_QUEUE_OBJECTS = 'P4210 · Reads F4201 · Writes F4201, F4211'
const EXCEPTION_QUEUE_SPEC: StackSpec = {
  version: 1,
  meta: {
    id: 'exception-queue',
    title: 'Operational Exception Queue',
    subtitle:
      'Review held sales orders, compare credit limits and release approved holds for the branch',
  },
  orchestrations: {
    loadQueue: {
      name: 'ORCH_EXCEPTION_QUEUE',
      label: 'Load queue',
      mode: 'query',
      inputFormat: 'inputs',
    },
  },
  initialState: { exceptions: [] },
  initialCard: 'queue',
  cards: [
    {
      id: 'queue',
      title: 'Queue',
      onEnter: [
        {
          type: 'callOrchestration',
          binding: 'loadQueue',
          inputs: {},
          targetStateKey: 'exceptions',
        },
      ],
      blocks: [
        {
          kind: 'section',
          id: 'summary',
          title: 'Queue summary',
          blocks: [
            {
              kind: 'facts',
              id: 'summary-facts',
              items: [{ label: 'Open exceptions', value: '2' }],
            },
          ],
        },
      ],
    },
  ],
}

/** Offline host whose catalog holds the one exception queue app. */
function exceptionQueueHost(): EnterpriseOne {
  const base = createOfflinePlayerHost('JDOE')
  const { stackListForm, stackListOrchestration, stackSpecOrchestration } =
    DEFAULT_STACK_CATALOG_CONFIG
  const rowset = [
    {
      F55STACKS_KY: EXCEPTION_QUEUE_SPEC.meta.id,
      F55STACKS_DL01: EXCEPTION_QUEUE_SPEC.meta.title,
      F55STACKS_DESC: EXCEPTION_QUEUE_SPEC.meta.subtitle,
      F55STACKS_CAT: 'Order Management',
      F55STACKS_OBNM: 'STACK|EXCEPTION_QUEUE',
      F55STACKS_MODE: 'MUTATION',
      F55STACKS_OBJ: EXCEPTION_QUEUE_OBJECTS,
    },
  ]
  return {
    ...base,
    client: {
      async invoke(name: string, payload: OrchestrationPayload) {
        if (name === stackListOrchestration) {
          return { ServiceRequest1: { [stackListForm]: { data: { gridData: { rowset } } } } }
        }
        if (name === stackSpecOrchestration) {
          return { text: JSON.stringify(EXCEPTION_QUEUE_SPEC) }
        }
        return base.client.invoke(name, payload)
      },
    },
  }
}

describe('Rondo Player running app chrome at 1000x760 in real Chromium', () => {
  /** Makes the page look like it runs inside JD Edwards, where the Player header is compact. */
  function runInsideJdEdwards(): void {
    const top = window.top as unknown as Record<string, unknown>
    top['AISProxy'] = { callOrchestration: () => undefined }
    top['getUserId'] = () => 'JDOE'
    disposers.push(() => {
      delete top['AISProxy']
      delete top['getUserId']
    })
  }

  it('keeps the whole app title and every JDE object in the header: the description shortens first', async () => {
    await page.viewport(1000, 760)
    runInsideJdEdwards()
    const player = mountPlayer('100%', undefined, exceptionQueueHost())
    await player.openFirstApp()
    await nextFrames(4)

    const header = player.container.querySelector<HTMLElement>('header')!
    expect(header.getAttribute('data-compact')).toBe('true')
    const title = header.querySelector('h1')!
    expect(title.textContent).toBe('Operational Exception Queue')
    expect(title.scrollWidth, 'app title').toBeLessThanOrEqual(title.clientWidth)
    const lines = [...header.querySelectorAll<HTMLElement>('p')]
    const objects = lines.find((line) => line.textContent.includes('Writes F4201, F4211'))!
    expect(getComputedStyle(objects).display).not.toBe('none')
    expect(objects.scrollWidth, 'JDE objects').toBeLessThanOrEqual(objects.clientWidth)
    expect(objects.textContent).toBe(EXCEPTION_QUEUE_OBJECTS)
    // The prose description is the part that gives way, on the same row.
    const description = lines.find((line) => line.textContent.startsWith('Review held'))!
    expect(description.scrollWidth, 'description').toBeGreaterThan(description.clientWidth)
    expect(description.getBoundingClientRect().left).toBeGreaterThan(
      title.getBoundingClientRect().right,
    )
    expect(objects.getBoundingClientRect().left).toBeGreaterThanOrEqual(
      description.getBoundingClientRect().right,
    )
    expect(header.scrollWidth).toBeLessThanOrEqual(header.clientWidth)
  })

  it('puts Activity in the Player chrome row, so the app starts with Queue summary and no row above it', async () => {
    await page.viewport(1000, 760)
    const player = mountPlayer('100%', undefined, exceptionQueueHost())
    await player.openFirstApp()
    await waitUntil(() => player.buttons('Activity (1)').length > 0)
    await nextFrames(4)

    expect(player.buttons('Activity (1)'), '"Activity (1)" button').toHaveLength(1)
    const activity = player.buttons('Activity (1)')[0]!
    const back = player.buttons('← All apps')[0]!.getBoundingClientRect()
    const renderer = player.container.querySelector<HTMLElement>('[data-e1-viewport]')!
    expect(renderer.contains(activity), 'Activity inside the app').toBe(false)
    expect(activity.getBoundingClientRect().top).toBe(back.top)
    // The first thing in the app is its Queue summary, one 14px gap under the chrome row.
    const summary = renderer.firstElementChild!
    expect(summary.textContent).toContain('Queue summary')
    expect(summary.getBoundingClientRect().top - back.bottom).toBeLessThanOrEqual(16)

    activity.click()
    await waitUntil(() => player.container.textContent.includes('Session activity log'))
    expect(player.container.textContent).toContain('Session activity log')
    expect(player.container.textContent).toContain('ORCH_EXCEPTION_QUEUE')
  })

  it('keeps Activity in the handheld More actions menu, leaving one row of chrome above the app', async () => {
    await page.viewport(390, 844)
    const player = mountPlayer('100%', undefined, exceptionQueueHost())
    await player.openFirstApp()
    await waitUntil(() => player.rendererViewport() === 'handheld')
    await waitUntil(() => player.buttons('More actions').length > 0)
    await nextFrames(4)

    const renderer = player.container.querySelector<HTMLElement>('[data-e1-viewport]')!
    expect(player.buttons('Activity (1)')).toHaveLength(0)
    expect(renderer.firstElementChild!.textContent).toContain('Queue summary')
    player.buttons('More actions')[0]!.click()
    await waitUntil(() => player.buttons('Activity (1)').length > 0)
    const activity = player.buttons('Activity (1)')
    expect(activity).toHaveLength(1)
    expect(renderer.contains(activity[0]!)).toBe(false)
    expectTouchTarget(activity[0]!)
    expectNoHorizontalOverflow(player.container)
  })
})
