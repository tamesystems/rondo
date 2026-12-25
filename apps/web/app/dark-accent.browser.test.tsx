import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { darkColor, lightColor } from '@tamesystems/rondo-ui'

import { RondoWebApp } from './App.tsx'

type Rgb = readonly [number, number, number]

/** The colour the browser actually resolves for a CSS value inside `scope`. */
function resolved(scope: Element, value: string): Rgb {
  const probe = document.createElement('span')
  probe.style.color = value
  scope.append(probe)
  const channels = getComputedStyle(probe).color.match(/[\d.]+/g) ?? []
  probe.remove()
  return [Number(channels[0]), Number(channels[1]), Number(channels[2])]
}

function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map((channel) => {
    const unit = channel / 255
    return unit <= 0.04045 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4
  }) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(a: Rgb, b: Rgb): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]
  return (light + 0.05) / (dark + 0.05)
}

function isTeal([r, , b]: Rgb): boolean {
  return b > r
}

describe('dark teal accent', () => {
  afterEach(() => {
    document.body.innerHTML = ''
    localStorage.clear()
  })

  it('paints dark-mode actions and links teal, clear of the amber warning, at AA contrast', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    root.render(<RondoWebApp initialHref="/" />)
    root.flush()
    const themed = host.firstElementChild
    const shell = host.querySelector('main')
    // The hero's button is the filled call to action. The header's is an outline in dark mode.
    const cta = [...(shell?.querySelectorAll('button') ?? [])].find(
      (el) => el.textContent.trim() === 'Open the sample Orchestration',
    )
    const headerCta = [...host.querySelectorAll('header button')].find(
      (el) => el.textContent.trim() === 'Open the sample Orchestration',
    )
    if (themed === null || shell === null || cta === undefined || headerCta === undefined) {
      throw new Error('the homepage shell, header and sample buttons must render')
    }

    // Light mode keeps Redwood's own action colour.
    expect(resolved(shell, getComputedStyle(cta).backgroundColor)).toEqual(
      resolved(shell, lightColor.action),
    )

    host.querySelector<HTMLButtonElement>('button[aria-pressed]')?.click()
    root.flush()
    expect(themed.getAttribute('data-theme')).toBe('dark')

    const action = resolved(shell, 'var(--e1-action)')
    const brand = resolved(shell, 'var(--e1-brand)')
    const warning = resolved(shell, 'var(--e1-warning)')
    expect(action).toEqual(resolved(shell, darkColor.action))
    expect(resolved(shell, getComputedStyle(cta).backgroundColor)).toEqual(action)
    await vi.waitFor(() =>
      expect(resolved(shell, getComputedStyle(headerCta).borderTopColor)).toEqual(action),
    )
    expect(warning).toEqual(resolved(shell, darkColor.warning))

    // Stock dark action is now BRAND.md Bright Teal (#38A3C7), distinct from amber warnings.
    expect(isTeal(resolved(shell, darkColor.action))).toBe(true)
    expect(isTeal(warning)).toBe(false)
    for (const name of ['action', 'actionHover', 'brand', 'brandHover', 'focus', 'accent']) {
      expect(isTeal(resolved(shell, `var(--e1-${name})`)), name).toBe(true)
    }

    const surfaces = [darkColor.page, darkColor.surface, darkColor.surfaceSubtle]
    for (const surface of surfaces) {
      expect(contrast(brand, resolved(shell, surface)), surface).toBeGreaterThanOrEqual(4.5)
      expect(
        contrast(resolved(shell, 'var(--e1-brandHover)'), resolved(shell, surface)),
        surface,
      ).toBeGreaterThanOrEqual(4.5)
    }
    const actionText = resolved(shell, getComputedStyle(cta).color)
    expect(contrast(actionText, action)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(actionText, resolved(shell, 'var(--e1-actionHover)'))).toBeGreaterThanOrEqual(
      4.5,
    )
    expect(
      contrast(resolved(shell, 'var(--e1-brandHover)'), resolved(shell, 'var(--e1-brandTint)')),
    ).toBeGreaterThanOrEqual(4.5)
    root.dispose()
  })

  it('paints the dark header tabs and focus ring teal instead of gold', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    root.render(<RondoWebApp initialHref="/" />)
    root.flush()
    host.querySelector<HTMLButtonElement>('button[aria-pressed]')?.click()
    root.flush()
    const header = host.querySelector('header')
    const tab = header?.querySelector('a[aria-current="page"]')
    if (header === null || tab === null || tab === undefined) {
      throw new Error('the header must render its current tab')
    }
    // Negative control: Redwood's stock dark header link is gold.
    expect(isTeal(resolved(header, darkColor.headerLink))).toBe(false)
    for (const name of ['action', 'accent', 'headerLink', 'headerAccent']) {
      expect(isTeal(resolved(header, `var(--e1-${name})`)), name).toBe(true)
    }
    // The tab eases between colours, so wait for it to settle on the new one.
    await vi.waitFor(() =>
      expect(resolved(header, getComputedStyle(tab).color)).toEqual(
        resolved(header, 'var(--e1-headerLink)'),
      ),
    )
    expect(
      contrast(
        resolved(header, getComputedStyle(tab).color),
        resolved(header, getComputedStyle(header).backgroundColor),
      ),
    ).toBeGreaterThanOrEqual(4.5)
    root.dispose()
  })
})
