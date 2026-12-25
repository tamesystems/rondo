import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import { page } from 'vite-plus/test/browser'

import { Banner } from './Banner.tsx'
import { Button, type ButtonVariant } from './Button.tsx'
import { DetailDrawer } from './DetailDrawer.tsx'
import { ModalDialog } from './ModalDialog.tsx'
import { PageHeader, PageShell, type PageHeaderUser } from './PageShell.tsx'
import { SegmentedControl, type SegmentedOption } from './SegmentedControl.tsx'
import {
  darkColor,
  highContrastColor,
  hmiDensityScope,
  lightColor,
  typeScale,
  type ThemeMode,
} from './styles.ts'

type Rgb = readonly [number, number, number]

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

async function mount(node: RemixNode): Promise<HTMLElement> {
  document.body.style.margin = '0'
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  cleanups.push(() => root.dispose())
  root.render(node)
  root.flush()
  await nextFrames(2)
  return host
}

function hexToRgbText(hex: string): string {
  const channel = (start: number) => Number.parseInt(hex.slice(start, start + 2), 16)
  return `rgb(${channel(1)}, ${channel(3)}, ${channel(5)})`
}

/** Parses a computed `rgb(…)` or `rgba(…)` colour into its channels and alpha. */
function parseComputedColor(value: string): readonly [Rgb, number] {
  const parts = /^rgba?\(([^)]+)\)$/.exec(value)![1]!.split(',').map(Number)
  return [[parts[0]!, parts[1]!, parts[2]!], parts[3] ?? 1]
}

function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map((channel) => {
    const value = channel / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}

function contrast(first: Rgb, second: Rgb): number {
  const [lighter, darker] = [luminance(first), luminance(second)].sort((a, b) => b - a)
  return (lighter! + 0.05) / (darker! + 0.05)
}

/** Contrast as painted: the element's text and fill are both faded by its opacity over the backdrop. */
function paintedContrast(el: HTMLElement, backdrop: Rgb): number {
  const style = getComputedStyle(el)
  const opacity = Number(style.opacity)
  const fade = (colour: Rgb): Rgb => [
    colour[0] * opacity + backdrop[0] * (1 - opacity),
    colour[1] * opacity + backdrop[1] * (1 - opacity),
    colour[2] * opacity + backdrop[2] * (1 - opacity),
  ]
  const [fill, fillAlpha] = parseComputedColor(style.backgroundColor)
  const [text] = parseComputedColor(style.color)
  return contrast(fade(text), fillAlpha === 0 ? backdrop : fade(fill))
}

const noop = () => {}
const VARIANTS = ['secondary', 'primary', 'danger', 'ghost'] as const satisfies ButtonVariant[]
const PALETTES = { light: lightColor, dark: darkColor, 'high-contrast': highContrastColor }

// Keep this block first: its first test must be the first render of any Button in this page, so
// the secondary and small styles enter the cascade before the primary and danger ones.
describe('rondo-ui Button in real Chromium', () => {
  it('Button size="sm" keeps its smaller font size whichever variant style the page inserted first', async () => {
    const host = await mount(
      <div style={{ fontSize: '20px' }}>
        {VARIANTS.map((variant) => (
          <Button key={`sm-${variant}`} variant={variant} size="sm" onPress={noop}>
            {`sm ${variant}`}
          </Button>
        ))}
        {VARIANTS.map((variant) => (
          <Button key={`md-${variant}`} variant={variant} onPress={noop}>
            {`md ${variant}`}
          </Button>
        ))}
        <span data-probe style={{ fontSize: typeScale.sm }} />
      </div>,
    )
    const small = getComputedStyle(host.querySelector<HTMLElement>('[data-probe]')!).fontSize
    expect(Number.parseFloat(small)).toBeLessThan(14)
    for (const button of host.querySelectorAll('button')) {
      const expected = button.textContent.startsWith('sm ') ? small : '14px'
      expect(getComputedStyle(button).fontSize, button.textContent).toBe(expected)
    }
  })

  it.each(['light', 'dark', 'high-contrast'] as const satisfies ThemeMode[])(
    'disabled Button keeps a not-allowed cursor and readable secondary text in every variant (%s theme)',
    async (theme) => {
      const host = await mount(
        <PageShell theme={theme} header={null}>
          {VARIANTS.map((variant) => (
            <Button key={variant} variant={variant} disabled onPress={noop}>
              {variant}
            </Button>
          ))}
        </PageShell>,
      )
      const palette = PALETTES[theme]
      const buttons = [...host.querySelectorAll('button')]
      expect(buttons).toHaveLength(VARIANTS.length)
      for (const button of buttons) {
        const style = getComputedStyle(button)
        expect(style.cursor, `${button.textContent} cursor`).toBe('not-allowed')
        expect(style.color, `${button.textContent} colour`).toBe(
          hexToRgbText(palette.textSecondary),
        )
        // A disabled button can sit on the page, a card or a subtle toolbar.
        for (const backdrop of [palette.page, palette.surface, palette.surfaceSubtle]) {
          expect(
            paintedContrast(button, parseComputedColor(hexToRgbText(backdrop))[0]),
            `${button.textContent} painted contrast on ${backdrop}`,
          ).toBeGreaterThanOrEqual(4.5)
        }
        // Still painted as disabled, not only recoloured.
        expect(Number(style.opacity), `${button.textContent} fade`).toBeLessThan(1)
      }
    },
  )
})

const LONG_OPTIONS: readonly SegmentedOption<string>[] = [
  'Orchestrations',
  'Service requests',
  'Connections',
  'Notifications',
  'Schedules',
  'Run history',
].map((label) => ({ value: label, label }))

describe('rondo-ui SegmentedControl in real Chromium', () => {
  it.each([
    ['inline', false],
    ['full-width', true],
  ] as const)(
    '%s SegmentedControl with more options than fit scrolls inside a 390px screen instead of widening the page',
    async (_name, fullWidth) => {
      await page.viewport(390, 844)
      const host = await mount(
        <SegmentedControl
          role="tablist"
          ariaLabel="Workspace"
          value="Orchestrations"
          options={LONG_OPTIONS}
          fullWidth={fullWidth}
          onChange={noop}
        />,
      )
      const wrap = host.querySelector<HTMLElement>('[role="tablist"]')!
      const tabs = [...wrap.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
      expect(host.clientWidth).toBe(390)
      expect(wrap.getBoundingClientRect().right).toBeLessThanOrEqual(390)
      expect(host.scrollWidth, 'container scrollWidth').toBeLessThanOrEqual(host.clientWidth)
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth)
      // Every label still fits on one line; the strip scrolls sideways to reach the rest.
      expect(wrap.scrollWidth).toBeGreaterThan(wrap.clientWidth)
      for (const tab of tabs) {
        expect(tab.scrollWidth, `${tab.textContent} label`).toBeLessThanOrEqual(tab.clientWidth)
      }
      const last = tabs.at(-1)!
      expect(last.getBoundingClientRect().left).toBeGreaterThan(390)
      last.focus()
      await nextFrames(2)
      const wrapRect = wrap.getBoundingClientRect()
      expect(last.getBoundingClientRect().right).toBeLessThanOrEqual(wrapRect.right)
      expect(last.getBoundingClientRect().left).toBeGreaterThanOrEqual(wrapRect.left)
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth)
      // The scrolling strip clips at its padding edge, so the whole focus ring has to fit inside it.
      expect(last.matches(':focus-visible')).toBe(true)
      const ring = getComputedStyle(last)
      expect(ring.outlineStyle).toBe('solid')
      expect(
        Number.parseFloat(ring.outlineWidth) + Number.parseFloat(ring.outlineOffset),
      ).toBeLessThanOrEqual(Number.parseFloat(getComputedStyle(wrap).paddingTop))
    },
  )

  it('SegmentedControl whose options fit keeps its content width and does not scroll', async () => {
    await page.viewport(390, 844)
    const host = await mount(
      <SegmentedControl
        ariaLabel="View"
        value="list"
        options={[
          { value: 'list', label: 'List' },
          { value: 'grid', label: 'Grid' },
        ]}
        onChange={noop}
      />,
    )
    const wrap = host.querySelector<HTMLElement>('[role="group"]')!
    expect(wrap.getBoundingClientRect().width).toBeLessThan(200)
    expect(wrap.scrollWidth).toBe(wrap.clientWidth)
    expect(wrap.scrollHeight).toBe(wrap.clientHeight)
    expect(getComputedStyle(wrap).maskImage).toBe('none')
  })

  it('SegmentedControl fades its right edge while more tabs sit off-screen and clears the fade once none do', async () => {
    await page.viewport(390, 844)
    const host = await mount(
      <SegmentedControl
        role="tablist"
        ariaLabel="Workspace"
        value="Orchestrations"
        options={LONG_OPTIONS}
        onChange={noop}
      />,
    )
    const wrap = host.querySelector<HTMLElement>('[role="tablist"]')!
    const fade = () => getComputedStyle(wrap).maskImage
    expect(wrap.scrollWidth).toBeGreaterThan(wrap.clientWidth)
    // Opaque up to the last 28px, then fading out towards the right edge.
    expect(fade()).toBe(
      'linear-gradient(to right, rgb(0, 0, 0) calc(100% - 28px), rgba(0, 0, 0, 0))',
    )
    // Scrolled to the last tab there is nothing more to the right, so the edge is solid again.
    wrap.scrollLeft = wrap.scrollWidth
    await nextFrames(3)
    expect(wrap.scrollLeft + wrap.clientWidth).toBeGreaterThanOrEqual(wrap.scrollWidth - 1)
    expect(fade()).toBe('none')
    wrap.scrollLeft = 0
    await nextFrames(3)
    expect(fade()).not.toBe('none')
    // On a screen wide enough for every tab the strip never fades.
    await page.viewport(1280, 800)
    await nextFrames(4)
    expect(wrap.scrollWidth).toBe(wrap.clientWidth)
    expect(fade()).toBe('none')
  })

  it('SegmentedControl used as a plain switcher scrolls without a fade', async () => {
    await page.viewport(390, 844)
    const host = await mount(
      <SegmentedControl
        ariaLabel="Workspace"
        value="Orchestrations"
        options={LONG_OPTIONS}
        onChange={noop}
      />,
    )
    const wrap = host.querySelector<HTMLElement>('[role="group"]')!
    expect(wrap.scrollWidth).toBeGreaterThan(wrap.clientWidth)
    expect(getComputedStyle(wrap).maskImage).toBe('none')
  })

  it('active small SegmentedControl button uses the primary text colour in dark mode and the brand colour in light mode', async () => {
    const activeIn = async (theme: ThemeMode) => {
      const host = await mount(
        <PageShell theme={theme} header={null}>
          <SegmentedControl
            ariaLabel="View"
            value="list"
            options={[
              { value: 'list', label: 'List' },
              { value: 'grid', label: 'Grid' },
            ]}
            onChange={noop}
          />
        </PageShell>,
      )
      return host.querySelector<HTMLElement>('button[aria-pressed="true"]')!
    }
    const dark = await activeIn('dark')
    expect(getComputedStyle(dark).color).toBe(hexToRgbText(darkColor.text))
    expect(getComputedStyle(dark).backgroundColor).toBe(hexToRgbText(darkColor.brandTint))
    expect(paintedContrast(dark, [0, 0, 0])).toBeGreaterThanOrEqual(7)
    const light = await activeIn('light')
    expect(getComputedStyle(light).color).toBe(hexToRgbText(lightColor.brand))
  })
})

describe('rondo-ui PageShell on a 390px phone in real Chromium', () => {
  function shell(user: PageHeaderUser | undefined, title = 'Purchase Order Workbench'): RemixNode {
    return (
      <PageShell
        compact
        header={
          <PageHeader
            title={title}
            subtitle="Open orders"
            user={user}
            compact
            onToggleTheme={noop}
            onPrint={noop}
          />
        }
      >
        <p>Main content</p>
      </PageShell>
    )
  }
  const chipOf = (host: HTMLElement) =>
    [...host.querySelectorAll<HTMLElement>('header span')].find((span) =>
      span.textContent.includes('JSMITH'),
    )!
  const toolButton = (host: HTMLElement, label: RegExp) =>
    [...host.querySelectorAll<HTMLButtonElement>('header button')].find((button) =>
      label.test(button.getAttribute('aria-label') ?? ''),
    )!
  const sizeOf = (el: HTMLElement) => {
    const rect = el.getBoundingClientRect()
    return [rect.width, rect.height]
  }

  it('PageHeader tool buttons are 44×44 touch targets at 600px and below, and 28×28 above', async () => {
    await page.viewport(390, 844)
    const host = await mount(shell({ userId: 'JSMITH', environment: 'JPD920', role: 'BUYER' }))
    const toggle = toolButton(host, /^Switch to /)
    expect(sizeOf(toggle)).toEqual([44, 44])
    await page.viewport(600, 844)
    await nextFrames(2)
    expect(sizeOf(toggle)).toEqual([44, 44])
    expect(sizeOf(toolButton(host, /^Print/))).toEqual([44, 44])
    await page.viewport(601, 844)
    await nextFrames(2)
    expect(sizeOf(toggle)).toEqual([28, 28])
    expect(sizeOf(toolButton(host, /^Print/))).toEqual([28, 28])
  })

  it('PageHeader hides the print button below 480px and keeps the theme toggle', async () => {
    await page.viewport(479, 844)
    const host = await mount(shell({ userId: 'JSMITH', environment: 'JPD920', role: 'BUYER' }))
    const print = toolButton(host, /^Print/)
    expect(getComputedStyle(print).display).toBe('none')
    expect(sizeOf(toolButton(host, /^Switch to /))).toEqual([44, 44])
    await page.viewport(480, 844)
    await nextFrames(2)
    expect(getComputedStyle(print).display).not.toBe('none')
    expect(sizeOf(print)).toEqual([44, 44])
  })

  it('PageHeader identity chip shows the whole environment, user and role at 390px while the title shortens', async () => {
    await page.viewport(390, 844)
    // Below 480px the title has the first row to itself, so only one longer than that row shortens.
    const host = await mount(
      shell(
        { userId: 'JSMITH', environment: 'JPD920', role: 'BUYER' },
        'Purchase Order Workbench for Northern Europe Distribution Centres',
      ),
    )
    const header = host.querySelector<HTMLElement>('header')!
    const chip = chipOf(host)
    const title = header.querySelector('h1')!
    expect(chip.textContent).toBe('JPD920 · JSMITH · BUYER')
    expect(chip.scrollWidth, 'identity chip is not cut off').toBeLessThanOrEqual(chip.clientWidth)
    expect(title.scrollWidth, 'title gives way first').toBeGreaterThan(title.clientWidth)
    expect(title.clientWidth).toBeGreaterThan(40)
    expect(chip.getBoundingClientRect().right).toBeLessThanOrEqual(390)
    expect(header.scrollWidth).toBeLessThanOrEqual(header.clientWidth)
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth)
  })

  it('PageHeader identity chip stops at 60% of the bar and shortens with an ellipsis only past that', async () => {
    await page.viewport(390, 844)
    const host = await mount(
      shell({ userId: 'JSMITH', environment: 'JPD920', role: 'PURCHASING-SUPERVISOR-EMEA-NORTH' }),
    )
    const header = host.querySelector<HTMLElement>('header')!
    const chip = chipOf(host)
    const bar = chip.parentElement!
    const barStyle = getComputedStyle(bar)
    const barContentWidth =
      bar.clientWidth -
      Number.parseFloat(barStyle.paddingLeft) -
      Number.parseFloat(barStyle.paddingRight)
    expect(chip.scrollWidth).toBeGreaterThan(chip.clientWidth)
    expect(
      Math.abs(chip.getBoundingClientRect().width - barContentWidth * 0.6),
    ).toBeLessThanOrEqual(1)
    expect(sizeOf(toolButton(host, /^Switch to /))).toEqual([44, 44])
    expect(header.scrollWidth).toBeLessThanOrEqual(header.clientWidth)
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth)
  })

  it('compact PageShell main content has equal 16px side gutters at 600px and below', async () => {
    await page.viewport(390, 844)
    const host = await mount(shell({ userId: 'JSMITH', environment: 'JPD920' }))
    const main = host.querySelector<HTMLElement>('main')!
    const padding = () => {
      const style = getComputedStyle(main)
      return [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft]
    }
    expect(padding()).toEqual(['14px', '16px', '20px', '16px'])
    const rect = main.getBoundingClientRect()
    const content = main.querySelector('p')!.getBoundingClientRect()
    expect(content.left - rect.left).toBe(rect.right - content.right)
    await page.viewport(600, 844)
    await nextFrames(2)
    expect(padding()).toEqual(['14px', '16px', '20px', '16px'])
    await page.viewport(601, 844)
    await nextFrames(2)
    expect(padding()).toEqual(['14px', '20px', '20px', '24px'])
  })

  it.each(['Operational Exception Queue', 'Rondo Player'])(
    'compact PageHeader below 480px gives "%s" the whole first row and puts the identity chip and theme toggle on the second',
    async (appTitle) => {
      await page.viewport(390, 844)
      const host = await mount(
        shell({ userId: 'ATLAS_BA', environment: 'JDV920', role: 'BUYER +1' }, appTitle),
      )
      const header = host.querySelector<HTMLElement>('header')!
      const title = header.querySelector('h1')!
      const chip = [...header.querySelectorAll<HTMLElement>('span')].find((span) =>
        span.textContent.includes('ATLAS_BA'),
      )!
      const toggle = toolButton(host, /^Switch to /)
      const bar = chip.parentElement!
      const barStyle = getComputedStyle(bar)
      const rowLeft = bar.getBoundingClientRect().left + Number.parseFloat(barStyle.paddingLeft)
      const rowRight = bar.getBoundingClientRect().right - Number.parseFloat(barStyle.paddingRight)
      const brandRow = bar.firstElementChild!.getBoundingClientRect()
      const chipRect = chip.getBoundingClientRect()
      const toggleRect = toggle.getBoundingClientRect()

      // Row 1: the whole title, across the full bar.
      expect(title.textContent).toBe(appTitle)
      expect(title.scrollWidth, 'title is not cut off').toBeLessThanOrEqual(title.clientWidth)
      expect([brandRow.left, brandRow.right]).toEqual([rowLeft, rowRight])
      // Row 2: the whole identity chip at the start and a 44×44 theme toggle at the end.
      expect(chip.textContent).toBe('JDV920 · ATLAS_BA · BUYER +1')
      expect(chip.scrollWidth, 'identity chip is not cut off').toBeLessThanOrEqual(chip.clientWidth)
      expect(chipRect.top).toBeGreaterThanOrEqual(brandRow.bottom)
      expect(toggleRect.top).toBeGreaterThanOrEqual(brandRow.bottom)
      expect(chipRect.left).toBe(rowLeft)
      expect(toggleRect.right).toBe(rowRight)
      expect(sizeOf(toggle)).toEqual([44, 44])
      expect(chipRect.top + chipRect.height / 2).toBe(toggleRect.top + toggleRect.height / 2)
      expect(header.scrollWidth).toBeLessThanOrEqual(header.clientWidth)
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth)

      // From 480px up the header is one row again.
      await page.viewport(480, 844)
      await nextFrames(2)
      const wideChip = chip.getBoundingClientRect()
      const wideTitle = title.getBoundingClientRect()
      expect(wideChip.top).toBeLessThan(wideTitle.bottom)
      expect(wideChip.left).toBeGreaterThan(wideTitle.right)
      expect(header.scrollWidth).toBeLessThanOrEqual(header.clientWidth)
    },
  )

  it('compact PageHeader with no identity chip keeps its title and theme toggle on one row below 480px', async () => {
    await page.viewport(390, 844)
    const host = await mount(shell(undefined, 'Rondo Player'))
    const header = host.querySelector<HTMLElement>('header')!
    const title = header.querySelector('h1')!.getBoundingClientRect()
    const toggle = toolButton(host, /^Switch to /).getBoundingClientRect()
    expect(toggle.top).toBeLessThan(title.top)
    expect(toggle.bottom).toBeGreaterThan(title.bottom)
    expect(toggle.left).toBeGreaterThan(title.right)
    expect(header.scrollWidth).toBeLessThanOrEqual(header.clientWidth)
  })
})

describe('rondo-ui Banner message and actions in real Chromium', () => {
  /** Shaped like the Player recovery banner: one wrapper holding a row of buttons wider than half the page. */
  const actionButtons = [
    'Check JD Edwards',
    'It posted',
    'It did not post',
    'Copy support bundle',
  ].map((label) => (
    <Button key={label} size="sm" variant="secondary" onPress={noop}>
      {label}
    </Button>
  ))
  const wideActions = (
    <div style={{ display: 'flex', gap: '8px', width: '900px' }}>{actionButtons}</div>
  )
  const partsOf = (host: HTMLElement) => {
    const banner = host.querySelector<HTMLElement>('[role="status"]')!
    const [icon, body, actions] = [...banner.children].map((el) => el.getBoundingClientRect())
    const style = getComputedStyle(banner)
    const edge = banner.getBoundingClientRect()
    const contentLeft = edge.left + banner.clientLeft + Number.parseFloat(style.paddingLeft)
    const contentRight = contentLeft + banner.clientWidth - Number.parseFloat(style.paddingLeft) * 2
    return { banner, icon: icon!, body: body!, actions: actions!, contentLeft, contentRight }
  }
  const message = {
    tone: 'warning',
    headline: 'Release order hold unconfirmed',
    guidance:
      'JD Edwards did not confirm this update. Check EnterpriseOne before you send it again.',
  } as const

  it('Banner at 1280px keeps its message at least 360px wide by moving wide multi-button actions to a full-width second row', async () => {
    await page.viewport(1280, 800)
    const host = await mount(<Banner {...message} action={wideActions} />)
    const { banner, body, actions, contentLeft, contentRight } = partsOf(host)
    expect(body.width, 'message width').toBeGreaterThanOrEqual(360)
    expect(actions.top, 'actions sit below the message').toBeGreaterThanOrEqual(body.bottom)
    expect([actions.left, actions.right]).toEqual([contentLeft, contentRight])
    const buttons = [...banner.querySelectorAll('button')].map((b) => b.getBoundingClientRect())
    expect(buttons).toHaveLength(4)
    expect(new Set(buttons.map((rect) => rect.top)).size, 'buttons share one row').toBe(1)
    expect(banner.scrollWidth).toBeLessThanOrEqual(banner.clientWidth)
  })

  it('Banner at 1280px keeps a single action button inline at the end of the message row', async () => {
    await page.viewport(1280, 800)
    const host = await mount(
      <Banner
        {...message}
        action={
          <Button size="sm" variant="secondary" onPress={noop}>
            Check JD Edwards
          </Button>
        }
      />,
    )
    const { banner, body, actions, contentRight } = partsOf(host)
    const button = banner.querySelector('button')!.getBoundingClientRect()
    expect(body.width).toBeGreaterThanOrEqual(360)
    expect(actions.top).toBe(body.top)
    expect(button.left).toBeGreaterThanOrEqual(body.right)
    expect(button.top).toBeLessThan(body.bottom)
    expect(contentRight - button.right, 'button ends at the banner edge').toBeLessThan(1)
  })

  it('Banner in a 340px handheld container keeps its message beside the icon with the actions below', async () => {
    await page.viewport(390, 844)
    const host = await mount(
      <div style={{ width: '340px' }}>
        <Banner {...message} action={actionButtons} />
      </div>,
    )
    const { banner, icon, body, actions, contentRight } = partsOf(host)
    expect(body.left).toBeGreaterThan(icon.right)
    expect(body.top).toBeLessThan(icon.bottom)
    expect(body.right).toBe(contentRight)
    expect(actions.top).toBeGreaterThanOrEqual(body.bottom)
    expect(banner.scrollWidth).toBeLessThanOrEqual(banner.clientWidth)
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth)
  })
})

describe('rondo-ui compact PageHeader title and subtitle in real Chromium', () => {
  const identity = { userId: 'ATLAS_BA', environment: 'JDV920', role: 'BUYER +1' }
  const header = (subtitle: string): RemixNode => (
    <PageHeader
      compact
      title="Operational Exception Queue"
      subtitle={subtitle}
      user={identity}
      onToggleTheme={noop}
      onPrint={noop}
    />
  )

  it.each([
    ['the JDE objects subtitle', 'P4210 · Reads F4201 · Writes F4201, F4211'],
    [
      'a subtitle wider than the bar',
      'Query held orders and release approved holds · P4210 · Reads F4201 · Writes F4201, F4211',
    ],
  ])(
    'compact PageHeader at 1000x760 never clips its title beside %s: the subtitle shortens first',
    async (_name, subtitle) => {
      await page.viewport(1000, 760)
      const host = await mount(header(subtitle))
      const bar = host.querySelector<HTMLElement>('header')!
      const title = bar.querySelector('h1')!
      const sub = bar.querySelector('p')!
      const chip = [...bar.querySelectorAll<HTMLElement>('span')].find((span) =>
        span.textContent.includes('ATLAS_BA'),
      )!
      const whole = () => {
        expect(title.textContent).toBe('Operational Exception Queue')
        expect(title.scrollWidth, `title at ${window.innerWidth}px`).toBeLessThanOrEqual(
          title.clientWidth,
        )
        expect(chip.scrollWidth, `chip at ${window.innerWidth}px`).toBeLessThanOrEqual(
          chip.clientWidth,
        )
        expect(bar.scrollWidth).toBeLessThanOrEqual(bar.clientWidth)
      }
      whole()
      expect(getComputedStyle(sub).display).not.toBe('none')
      // The subtitle stays on the title's row and ends in an ellipsis when it runs out of room.
      expect(sub.getBoundingClientRect().left).toBeGreaterThan(title.getBoundingClientRect().right)
      expect(sub.getBoundingClientRect().right).toBeLessThanOrEqual(
        chip.getBoundingClientRect().left,
      )
      // Just above the width where the compact subtitle hides, the title is still whole.
      await page.viewport(901, 760)
      await nextFrames(2)
      whole()
    },
  )

  it('compact PageHeader keeps its whole title and detail at 1000x760 and 901px: only the subtitle shortens', async () => {
    await page.viewport(1000, 760)
    const host = await mount(
      <PageHeader
        compact
        title="Operational Exception Queue"
        subtitle="Review held sales orders, compare credit limits and release approved holds for the branch"
        detail="P4210 · Reads F4201 · Writes F4201, F4211"
        user={identity}
        onToggleTheme={noop}
        onPrint={noop}
      />,
    )
    const bar = host.querySelector<HTMLElement>('header')!
    const title = bar.querySelector('h1')!
    const [sub, detail] = [...bar.querySelectorAll<HTMLElement>('p')]
    const chip = [...bar.querySelectorAll<HTMLElement>('span')].find((span) =>
      span.textContent.includes('ATLAS_BA'),
    )!
    for (const width of [1000, 901]) {
      await page.viewport(width, 760)
      await nextFrames(2)
      expect(title.scrollWidth, `title at ${width}px`).toBeLessThanOrEqual(title.clientWidth)
      expect(detail!.textContent).toBe('P4210 · Reads F4201 · Writes F4201, F4211')
      expect(detail!.scrollWidth, `detail at ${width}px`).toBeLessThanOrEqual(detail!.clientWidth)
      expect(sub!.scrollWidth, `subtitle at ${width}px`).toBeGreaterThan(sub!.clientWidth)
      // One row: title, shortened subtitle, whole detail, identity chip.
      expect(sub!.getBoundingClientRect().left).toBeGreaterThan(title.getBoundingClientRect().right)
      expect(detail!.getBoundingClientRect().left).toBeGreaterThanOrEqual(
        sub!.getBoundingClientRect().right,
      )
      expect(detail!.getBoundingClientRect().right).toBeLessThanOrEqual(
        chip.getBoundingClientRect().left,
      )
      expect(
        detail!.getBoundingClientRect().height,
        `detail is one line at ${width}px`,
      ).toBeLessThan(2 * Number.parseFloat(getComputedStyle(detail!).fontSize))
      expect(bar.scrollWidth).toBeLessThanOrEqual(bar.clientWidth)
    }
    // Where the compact subtitle hides, the detail hides with it and the title stays whole.
    await page.viewport(900, 760)
    await nextFrames(2)
    expect(getComputedStyle(sub!).display).toBe('none')
    expect(getComputedStyle(detail!).display).toBe('none')
    expect(title.scrollWidth).toBeLessThanOrEqual(title.clientWidth)
  })

  it('full-size PageHeader wraps a long subtitle and its detail instead of cutting either', async () => {
    await page.viewport(1000, 760)
    const host = await mount(
      <PageHeader
        title="Operational Exception Queue"
        subtitle="Review held sales orders, compare credit limits and release approved holds for the branch"
        detail="P4210 · Reads F4201 · Writes F4201, F4211"
        user={identity}
      />,
    )
    const bar = host.querySelector<HTMLElement>('header')!
    const [sub, detail] = [...bar.querySelectorAll<HTMLElement>('p')]
    expect(sub!.scrollWidth).toBeLessThanOrEqual(sub!.clientWidth)
    expect(detail!.textContent).toBe('P4210 · Reads F4201 · Writes F4201, F4211')
    expect(detail!.scrollWidth).toBeLessThanOrEqual(detail!.clientWidth)
    expect(bar.scrollWidth).toBeLessThanOrEqual(bar.clientWidth)
  })
})

describe('rondo-ui touch action buttons in real Chromium', () => {
  const TOUCH_PX = 44
  const confirmFooter = (
    <>
      <Button variant="secondary" onPress={noop}>
        Cancel
      </Button>
      <Button variant="primary" onPress={noop}>
        Release hold
      </Button>
    </>
  )
  const bannerActions = ['Check JD Edwards', 'It posted', 'It did not post'].map((label, index) => (
    <Button key={label} size="sm" variant={index === 0 ? 'primary' : 'secondary'} onPress={noop}>
      {label}
    </Button>
  ))
  const cases = {
    'ModalDialog footer': {
      node: (
        <ModalDialog title="Release this hold?" onCancel={noop} footer={confirmFooter}>
          <p>Release the hold on order 240118?</p>
        </ModalDialog>
      ),
      labels: ['Cancel', 'Release hold'],
    },
    'DetailDrawer footer': {
      node: (
        <DetailDrawer title="Order 240118" onClose={noop} footer={confirmFooter}>
          <p>Detail body</p>
        </DetailDrawer>
      ),
      labels: ['Cancel', 'Release hold'],
    },
    'Banner actions': {
      node: (
        <Banner
          tone="warning"
          headline="Release order hold unconfirmed"
          guidance="JD Edwards did not confirm this update."
          action={bannerActions}
        />
      ),
      labels: ['Check JD Edwards', 'It posted', 'It did not post'],
    },
  } as const
  type CaseName = keyof typeof cases
  const names = Object.keys(cases) as CaseName[]

  function actionRects(host: HTMLElement, labels: readonly string[]) {
    const buttons = labels.map((label) =>
      [...host.querySelectorAll('button')].find((b) => b.textContent === label)!,
    )
    const container = buttons[0]!.parentElement!
    const style = getComputedStyle(container)
    const contentWidth =
      container.clientWidth -
      Number.parseFloat(style.paddingLeft) -
      Number.parseFloat(style.paddingRight)
    return { rects: buttons.map((button) => button.getBoundingClientRect()), contentWidth }
  }

  function expectStackedFullWidth(host: HTMLElement, name: CaseName) {
    const { labels } = cases[name]
    const { rects, contentWidth } = actionRects(host, labels)
    expect(contentWidth).toBeGreaterThan(200)
    rects.forEach((rect, index) => {
      const label = `${name} ${labels[index]}`
      expect(rect.width, `${label} width`).toBeGreaterThanOrEqual(contentWidth * 0.9)
      expect(rect.height, `${label} height`).toBeGreaterThanOrEqual(TOUCH_PX)
      // One button a row, in reading order: the last one sits nearest the thumb.
      if (index > 0) {
        expect(rect.top, `${label} row`).toBeGreaterThanOrEqual(rects[index - 1]!.bottom)
      }
    })
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth)
  }

  it.each(names)(
    '%s buttons each span the row at 44px or taller on a 390px phone',
    async (name) => {
      await page.viewport(390, 844)
      expectStackedFullWidth(await mount(cases[name].node), name)
      await page.viewport(599, 844)
      await nextFrames(2)
      expectStackedFullWidth(document.body, name)
    },
  )

  it.each(names)(
    '%s buttons each span the row inside the touch density scope at 1280px',
    async (name) => {
      await page.viewport(1280, 800)
      const host = await mount(<div mix={hmiDensityScope}>{cases[name].node}</div>)
      expectStackedFullWidth(host, name)
    },
  )

  it.each(names)(
    '%s buttons keep their own width on one row at 600px and wider outside the touch density scope',
    async (name) => {
      await page.viewport(600, 844)
      const host = await mount(cases[name].node)
      const { labels } = cases[name]
      const { rects, contentWidth } = actionRects(host, labels)
      expect(new Set(rects.map((rect) => rect.top)).size, 'one row').toBe(1)
      for (const rect of rects) {
        expect(rect.width).toBeLessThan(contentWidth / 2)
      }
    },
  )
})
