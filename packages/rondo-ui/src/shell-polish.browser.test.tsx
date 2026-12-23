import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import { page } from 'vite-plus/test/browser'

import { Banner } from './Banner.tsx'
import { Button } from './Button.tsx'
import { DetailDrawer } from './DetailDrawer.tsx'
import { PageHeader, PageShell, type PageHeaderUser } from './PageShell.tsx'
import { ScrollingTable } from './ScrollingTable.tsx'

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

async function waitUntil(predicate: () => boolean, maxAttempts = 30): Promise<void> {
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
  await page.viewport(1280, 800)
})

async function mount(node: RemixNode, widthPx?: number): Promise<HTMLElement> {
  document.body.style.margin = '0'
  const host = document.createElement('div')
  if (widthPx !== undefined) {
    host.style.width = `${widthPx}px`
  }
  document.body.append(host)
  const root = createRoot(host)
  cleanups.push(() => root.dispose())
  root.render(node)
  root.flush()
  await nextFrames(2)
  return host
}

const noop = () => {}

describe('rondo-ui Banner, PageShell, DetailDrawer and ScrollingTable in real Chromium', () => {
  it.each([
    [
      'two actions',
      <>
        <Button size="sm" variant="primary" onPress={noop}>
          Apply proposal
        </Button>
        <Button size="sm" variant="ghost" onPress={noop}>
          Exit preview
        </Button>
      </>,
    ],
    [
      'three long actions',
      <>
        <Button size="sm" variant="primary" onPress={noop}>
          Export 1,204 failed rows
        </Button>
        <Button size="sm" variant="secondary" onPress={noop}>
          Check 37 unconfirmed rows in JD Edwards
        </Button>
        <Button size="sm" variant="ghost" onPress={noop}>
          Start a new upload
        </Button>
      </>,
    ],
    [
      'one action wider than the banner',
      <Button size="sm" variant="secondary" onPress={noop}>
        Check 37 unconfirmed purchase order rows in JD Edwards EnterpriseOne
      </Button>,
    ],
  ] as const)(
    'Banner with %s wraps inside a 360px handheld container without horizontal overflow',
    async (_name, action) => {
      const host = await mount(
        <Banner
          tone="warning"
          headline="37 rows are unconfirmed"
          note="Batch 1,204"
          guidance="JD Edwards did not confirm these rows. Check them in EnterpriseOne before you send them again."
          action={action}
        />,
        360,
      )
      const banner = host.querySelector<HTMLElement>('[role="status"]')!
      const bounds = banner.getBoundingClientRect()
      expect(bounds.width).toBe(360)
      expect(banner.scrollWidth, 'banner scrollWidth').toBeLessThanOrEqual(banner.clientWidth)
      expect(host.scrollWidth, 'container scrollWidth').toBeLessThanOrEqual(host.clientWidth)
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth)
      const buttons = [...banner.querySelectorAll('button')]
      expect(buttons.length).toBeGreaterThan(0)
      for (const button of buttons) {
        const rect = button.getBoundingClientRect()
        expect(rect.left, `${button.textContent} left`).toBeGreaterThanOrEqual(bounds.left)
        expect(rect.right, `${button.textContent} right`).toBeLessThanOrEqual(bounds.right)
        expect(button.scrollWidth, `${button.textContent} label`).toBeLessThanOrEqual(
          button.clientWidth,
        )
      }
    },
  )

  it('Banner wraps its actions below the message as one group instead of stranding the last one', async () => {
    // At 440px the message and the first action fit on one row, but both actions do not.
    const host = await mount(
      <Banner
        tone="info"
        headline="Previewing AI Co-Pilot proposal on canvas"
        guidance="Highlighted blocks show additions and edits."
        action={
          <>
            <Button size="sm" variant="primary" onPress={noop}>
              Apply proposal
            </Button>
            <Button size="sm" variant="ghost" onPress={noop}>
              Exit preview
            </Button>
          </>
        }
      />,
      440,
    )
    const banner = host.querySelector<HTMLElement>('[role="status"]')!
    const [apply, exit] = [...banner.querySelectorAll('button')].map((button) =>
      button.getBoundingClientRect(),
    )
    const headline = [...banner.querySelectorAll('span')]
      .find((span) => span.textContent === 'Previewing AI Co-Pilot proposal on canvas')!
      .getBoundingClientRect()
    expect(exit!.top).toBe(apply!.top)
    expect(exit!.left).toBeGreaterThan(apply!.right)
    expect(apply!.top).toBeGreaterThan(headline.bottom)
    expect(banner.scrollWidth).toBeLessThanOrEqual(banner.clientWidth)
  })

  function shellWithDrawer(user?: PageHeaderUser): RemixNode {
    return (
      <PageShell
        compact
        header={
          <PageHeader
            title="Purchase Order Workbench"
            subtitle="Open orders"
            user={user}
            compact
            onToggleTheme={noop}
          />
        }
        overlay={
          <DetailDrawer title="Order 4500012345" subtitle="Line 1.000" onClose={noop}>
            <p>Detail body</p>
          </DetailDrawer>
        }
      >
        <p>Main content</p>
      </PageShell>
    )
  }

  it('DetailDrawer at 640px and below spans the full width below the global header with a 16px title', async () => {
    await page.viewport(600, 800)
    const host = await mount(shellWithDrawer())
    const header = host.querySelector<HTMLElement>('header')!
    const panel = host.querySelector<HTMLElement>('[role="dialog"][aria-modal="true"]')!
    await waitUntil(
      () => panel.getBoundingClientRect().top >= header.getBoundingClientRect().bottom - 1,
    )
    const headerRect = header.getBoundingClientRect()
    const panelRect = panel.getBoundingClientRect()
    expect(headerRect.height).toBeGreaterThan(30)
    expect(panelRect.left).toBe(0)
    expect(panelRect.width).toBe(window.innerWidth)
    expect(Math.abs(panelRect.top - headerRect.bottom)).toBeLessThanOrEqual(1)
    expect(Math.abs(panelRect.bottom - window.innerHeight)).toBeLessThanOrEqual(1)
    expect(getComputedStyle(panel.querySelector('h3')!).fontSize).toBe('16px')

    // The brand and the theme toggle stay visible and clickable above the open drawer.
    const toggle = header.querySelector<HTMLButtonElement>('button[aria-pressed]')!
    const toggleRect = toggle.getBoundingClientRect()
    const hit = document.elementFromPoint(
      toggleRect.left + toggleRect.width / 2,
      toggleRect.top + toggleRect.height / 2,
    )
    expect(hit !== null && toggle.contains(hit)).toBe(true)
    const brand = header.querySelector('h1')!.getBoundingClientRect()
    expect(document.elementFromPoint(brand.left + 4, brand.top + brand.height / 2)).toBe(
      header.querySelector('h1'),
    )
  })

  it('DetailDrawer stays a 520px side panel below the header on a wide viewport and goes full width only at 640px', async () => {
    await page.viewport(1280, 800)
    const host = await mount(shellWithDrawer())
    const header = host.querySelector<HTMLElement>('header')!
    const panel = host.querySelector<HTMLElement>('[role="dialog"][aria-modal="true"]')!
    await waitUntil(
      () => panel.getBoundingClientRect().top >= header.getBoundingClientRect().bottom - 1,
    )
    const panelRect = panel.getBoundingClientRect()
    expect(panelRect.width).toBe(520)
    expect(panelRect.right).toBe(window.innerWidth)
    expect(Math.abs(panelRect.top - header.getBoundingClientRect().bottom)).toBeLessThanOrEqual(1)

    await page.viewport(641, 800)
    await waitUntil(() => panel.getBoundingClientRect().width < 641)
    expect(panel.getBoundingClientRect().width).toBeLessThan(641)
    await page.viewport(640, 800)
    await waitUntil(() => panel.getBoundingClientRect().width === 640)
    expect(panel.getBoundingClientRect().width).toBe(640)
  })

  it('DetailDrawer follows a header that wraps taller and takes the full height once the header scrolls away', async () => {
    await page.viewport(1280, 600)
    const host = await mount(
      <PageShell
        header={
          <PageHeader
            title="Purchase Order Workbench"
            subtitle="Open orders for branch plant M30"
            version="1.2.0"
            links={[{ label: 'Open the purchasing guide', href: 'https://example.com/docs' }]}
            user={{ userId: 'JSMITH', environment: 'JPD920' }}
            onToggleTheme={noop}
          />
        }
        overlay={
          <DetailDrawer title="Order 4500012345" onClose={noop}>
            <p>Detail body</p>
          </DetailDrawer>
        }
      >
        <div style={{ height: '2000px' }}>Long page</div>
      </PageShell>,
    )
    const header = host.querySelector<HTMLElement>('header')!
    const panel = host.querySelector<HTMLElement>('[role="dialog"][aria-modal="true"]')!
    const gap = () => panel.getBoundingClientRect().top - header.getBoundingClientRect().bottom
    await waitUntil(() => Math.abs(gap()) <= 1)
    const wideHeaderHeight = header.getBoundingClientRect().height
    expect(Math.abs(gap())).toBeLessThanOrEqual(1)

    await page.viewport(360, 600)
    await waitUntil(
      () => header.getBoundingClientRect().height > wideHeaderHeight && Math.abs(gap()) <= 1,
    )
    expect(header.getBoundingClientRect().height).toBeGreaterThan(wideHeaderHeight + 20)
    expect(Math.abs(gap())).toBeLessThanOrEqual(1)

    window.scrollTo(0, 400)
    await waitUntil(() => panel.getBoundingClientRect().top === 0)
    expect(header.getBoundingClientRect().bottom).toBeLessThan(0)
    expect(panel.getBoundingClientRect().top).toBe(0)
    expect(panel.getBoundingClientRect().height).toBe(window.innerHeight)

    window.scrollTo(0, 0)
    await waitUntil(() => Math.abs(gap()) <= 1 && panel.getBoundingClientRect().top > 0)
    expect(Math.abs(gap())).toBeLessThanOrEqual(1)
    expect(panel.getBoundingClientRect().top).toBeGreaterThan(40)
  })

  it('DetailDrawer without a page header still fills the viewport height', async () => {
    await page.viewport(600, 800)
    const host = await mount(
      <DetailDrawer title="Order 4500012345" onClose={noop}>
        <p>Detail body</p>
      </DetailDrawer>,
    )
    const panelRect = host
      .querySelector<HTMLElement>('[role="dialog"][aria-modal="true"]')!
      .getBoundingClientRect()
    expect(panelRect.top).toBe(0)
    expect(panelRect.height).toBe(window.innerHeight)
  })

  it('PageHeader identity chip stays inside a 360px JAS frame and tints production differently', async () => {
    await page.viewport(360, 640)
    const chipOf = (host: HTMLElement, text: string) =>
      [...host.querySelectorAll<HTMLElement>('header span')].find(
        (span) => span.textContent === text,
      ) as HTMLElement
    const prodHost = await mount(
      shellWithDrawer({ userId: 'JSMITH', environment: 'JPD920', role: 'BUYER' }),
    )
    const devHost = await mount(
      <PageHeader
        title="Purchase Order Workbench"
        user={{ userId: 'JSMITH', environment: 'JDV920', role: 'BUYER' }}
        compact
        onToggleTheme={noop}
      />,
    )
    const prodChip = chipOf(prodHost, 'JPD920 · JSMITH · BUYER')
    const devChip = chipOf(devHost, 'JDV920 · JSMITH · BUYER')
    expect(prodChip, 'production identity chip').toBeDefined()
    expect(devChip, 'development identity chip').toBeDefined()
    for (const chip of [prodChip, devChip]) {
      const rect = chip.getBoundingClientRect()
      expect(rect.width).toBeGreaterThan(40)
      expect(rect.right).toBeLessThanOrEqual(window.innerWidth)
      const header = chip.closest('header')!
      expect(header.scrollWidth).toBeLessThanOrEqual(header.clientWidth)
    }
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth)
    const prodStyle = getComputedStyle(prodChip)
    const devStyle = getComputedStyle(devChip)
    expect(prodStyle.backgroundColor).not.toBe(devStyle.backgroundColor)
    expect(prodStyle.borderTopColor).not.toBe(devStyle.borderTopColor)
  })

  it('ScrollingTable shows only its summary beside the pager buttons, with no scroll hint', async () => {
    const host = await mount(
      <ScrollingTable label="Wide results" summary="2 rows · 8 columns" rowCount={2}>
        <table style={{ width: '760px', borderCollapse: 'collapse' }}>
          <thead>
            <tr>
              {Array.from({ length: 8 }, (_, idx) => (
                <th key={idx} style={{ width: '95px', textAlign: 'left', padding: '6px' }}>
                  Col {idx + 1}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr data-row>
              {Array.from({ length: 8 }, (_, idx) => (
                <td key={idx} style={{ padding: '6px' }}>
                  Val {idx + 1}
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </ScrollingTable>,
      420,
    )
    await waitUntil(() => host.querySelector('button[aria-label="Scroll table right"]') !== null)
    const pager = host.querySelector<HTMLButtonElement>('button[aria-label="Scroll table right"]')!
    expect(pager.getBoundingClientRect().width).toBeGreaterThan(0)
    expect(pager.parentElement!.textContent).toBe('2 rows · 8 columns')
    expect(host.textContent).not.toContain('Scroll to see more')
  })
})
