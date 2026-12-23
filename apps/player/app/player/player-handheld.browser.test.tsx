import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import { page } from 'vite-plus/test/browser'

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

function mountPlayer(containerWidth: string, embeddedStackId?: string) {
  document.body.style.margin = '0'
  const container = document.createElement('div')
  container.style.width = containerWidth
  document.body.append(container)
  const root = createRoot(container)
  root.render(
    <StackPlayerApp
      enterpriseOne={createOfflinePlayerHost('JDOE')}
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
})
