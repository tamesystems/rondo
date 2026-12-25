import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import { page } from 'vite-plus/test/browser'

import { Banner } from './Banner.tsx'
import { Button } from './Button.tsx'
import { PageShell } from './PageShell.tsx'
import type { ThemeMode } from './styles.ts'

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

const cleanups: (() => void)[] = []

afterEach(async () => {
  for (const fn of cleanups.splice(0)) {
    fn()
  }
  document.body.innerHTML = ''
  document.body.style.margin = ''
  await page.viewport(1280, 800)
})

function mountHost() {
  document.body.style.margin = '0'
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  let disposed = false
  const dispose = () => {
    if (!disposed) {
      disposed = true
      root.dispose()
      host.remove()
    }
  }
  cleanups.push(dispose)
  return { host, root, dispose }
}

const rootScheme = () => getComputedStyle(document.documentElement).colorScheme

describe('Wave R7-4: a dark PageShell darkens the page root in real Chromium', () => {
  it('gives the document root the dark colour scheme only while a dark shell is mounted', async () => {
    const { host, root, dispose } = mountHost()
    const render = (theme: ThemeMode) => {
      root.render(
        <PageShell theme={theme} header={<header>Rondo Player</header>}>
          <p>Held orders</p>
        </PageShell>,
      )
      root.flush()
    }
    render('light')
    await nextFrames()
    expect(rootScheme()).not.toContain('dark')

    render('dark')
    await nextFrames()
    expect(rootScheme()).toContain('dark')
    // The shell itself was dark already; the root now matches it.
    expect(getComputedStyle(host.firstElementChild!).colorScheme).toBe('dark')

    render('high-contrast')
    await nextFrames()
    expect(rootScheme()).not.toContain('dark')

    render('dark')
    await nextFrames()
    expect(rootScheme()).toContain('dark')
    render('light')
    await nextFrames()
    expect(rootScheme()).not.toContain('dark')

    render('dark')
    await nextFrames()
    dispose()
    await nextFrames()
    expect(rootScheme()).not.toContain('dark')
  })
})

describe('Wave R7-4: Banner spacing on a phone in real Chromium', () => {
  const GUIDANCE = 'Queued on this simulated device. Nothing was sent to JD Edwards.'

  function mountBanner(inlineAction: boolean) {
    const { host, root } = mountHost()
    host.style.padding = '12px'
    root.render(
      <Banner
        tone="warning"
        headline="Post transfer queued locally"
        guidance={GUIDANCE}
        inlineAction={inlineAction}
        action={
          <Button size="sm" variant="ghost" onPress={() => undefined}>
            Dismiss
          </Button>
        }
      />,
    )
    root.flush()
    const banner = host.querySelector<HTMLElement>('[role="status"]')!
    const parts = () => {
      const [headline, guidance] = [...banner.children[1]!.children].map((el) =>
        el.getBoundingClientRect(),
      )
      return {
        box: banner.getBoundingClientRect(),
        icon: banner.querySelector('svg')!.getBoundingClientRect(),
        headline: headline!,
        guidance: guidance!,
        dismiss: banner.querySelector('button')!.getBoundingClientRect(),
      }
    }
    return { banner, parts }
  }

  it.each([360, 390])(
    'keeps an inline action on the headline row with the guidance under both at %ipx',
    async (width) => {
      await page.viewport(width, 800)
      const { banner, parts } = mountBanner(true)
      await nextFrames()
      const { box, icon, headline, guidance, dismiss } = parts()
      expect(dismiss.top).toBeLessThan(headline.bottom)
      expect(dismiss.bottom).toBeGreaterThan(headline.top)
      expect(dismiss.left).toBeGreaterThanOrEqual(headline.right)
      expect(icon.right).toBeLessThanOrEqual(headline.left)
      expect(guidance.top).toBeGreaterThanOrEqual(Math.max(headline.bottom, dismiss.bottom) - 1)
      expect(guidance.left).toBe(headline.left)
      expect(guidance.right).toBeCloseTo(dismiss.right, 0)
      expect(guidance.bottom).toBeLessThanOrEqual(box.bottom)
      expect(banner.scrollWidth).toBeLessThanOrEqual(banner.clientWidth)
      expect(banner.textContent).toBe(`Post transfer queued locally${GUIDANCE}Dismiss`)
    },
  )

  it('pads a phone banner 8px by 12px and a desktop banner 11px by 16px', async () => {
    await page.viewport(390, 844)
    const { banner, parts } = mountBanner(false)
    await nextFrames()
    expect(getComputedStyle(banner).padding).toBe('8px 12px')
    // Without the inline action a phone gives the button a row of its own under the message.
    expect(parts().dismiss.top).toBeGreaterThanOrEqual(parts().guidance.bottom)

    await page.viewport(1280, 800)
    await nextFrames()
    expect(getComputedStyle(banner).padding).toBe('11px 16px')
  })
})
