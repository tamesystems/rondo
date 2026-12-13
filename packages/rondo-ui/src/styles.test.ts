import { describe, expect, it } from 'vite-plus/test'

import { darkColor, lightColor, type Tone } from './styles.ts'
import { axes, cssVar, resolveTokens, tokens } from './tokens.ts'

type Rgb = readonly [number, number, number]

function parseHex(hex: string): Rgb {
  return [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16),
  ]
}

function parseRgbAlpha(value: string): readonly [Rgb, number] {
  const rgbMatch = /^rgb\(\s*(\d+)\s+(\d+)\s+(\d+)\s*\/\s*([0-9.]+)\s*\)$/.exec(value)
  if (rgbMatch !== null) {
    return [[Number(rgbMatch[1]), Number(rgbMatch[2]), Number(rgbMatch[3])], Number(rgbMatch[4])]
  }
  const srgbMatch = /^color\(srgb\s+([0-9.]+)\s+([0-9.]+)\s+([0-9.]+)\s*\/\s*([0-9.]+)\s*\)$/.exec(
    value,
  )
  if (srgbMatch !== null) {
    return [
      [
        Math.round(Number(srgbMatch[1]) * 255),
        Math.round(Number(srgbMatch[2]) * 255),
        Math.round(Number(srgbMatch[3]) * 255),
      ],
      Number(srgbMatch[4]),
    ]
  }
  throw new Error(`Unsupported color format: ${value}`)
}

function compositeOver(rgba: string, backgroundHex: string): Rgb {
  const [[r, g, b], alpha] = parseRgbAlpha(rgba)
  const [br, bg, bb] = parseHex(backgroundHex)
  return [
    Math.round(r * alpha + br * (1 - alpha)),
    Math.round(g * alpha + bg * (1 - alpha)),
    Math.round(b * alpha + bb * (1 - alpha)),
  ]
}

function linearChannel(channel: number): number {
  const value = channel / 255
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
}

function luminance([r, g, b]: Rgb): number {
  return 0.2126 * linearChannel(r) + 0.7152 * linearChannel(g) + 0.0722 * linearChannel(b)
}

function contrast(first: Rgb, second: Rgb): number {
  const l1 = luminance(first)
  const l2 = luminance(second)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

function buildToneEntries(
  palette: Readonly<Record<keyof typeof lightColor, string>>,
): Record<Tone, { fg: string; bg: string; icon: string }> {
  return {
    success: { fg: palette.successText, bg: palette.successTint, icon: palette.success },
    danger: { fg: palette.dangerText, bg: palette.dangerTint, icon: palette.danger },
    warning: { fg: palette.warning, bg: palette.warningTint, icon: palette.warning },
    neutral: { fg: palette.textSecondary, bg: palette.neutralTint, icon: palette.neutral },
    info: { fg: palette.brandHover, bg: palette.brandTint, icon: palette.brand },
  }
}

describe.each([
  ['light', lightColor],
  ['dark (.oj-color-invert)', darkColor],
] as const)('design token WCAG contrast (%s)', (_themeName, palette) => {
  it('meets WCAG AA (4.5:1) for primary, secondary, and brand text across page surfaces', () => {
    for (const surface of [palette.page, palette.surface, palette.surfaceSubtle]) {
      const bg = parseHex(surface)
      expect(contrast(parseHex(palette.text), bg), `text on ${surface}`).toBeGreaterThanOrEqual(4.5)
      expect(
        contrast(parseHex(palette.textSecondary), bg),
        `textSecondary on ${surface}`,
      ).toBeGreaterThanOrEqual(4.5)
      expect(contrast(parseHex(palette.brand), bg), `brand on ${surface}`).toBeGreaterThanOrEqual(
        4.5,
      )
      expect(
        contrast(parseHex(palette.brandHover), bg),
        `brandHover on ${surface}`,
      ).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('meets WCAG AA (4.5:1) for primary action, dark header, and danger button text', () => {
    expect(contrast(parseHex(palette.actionText), parseHex(palette.action))).toBeGreaterThanOrEqual(
      4.5,
    )
    expect(
      contrast(parseHex(palette.actionText), parseHex(palette.actionHover)),
    ).toBeGreaterThanOrEqual(4.5)
    expect(
      contrast(parseHex(palette.headerText), parseHex(palette.headerBg)),
    ).toBeGreaterThanOrEqual(4.5)
    expect(
      contrast(parseHex(palette.headerLink), parseHex(palette.headerBg)),
    ).toBeGreaterThanOrEqual(4.5)
    expect(
      contrast(parseHex(palette.dangerButtonText), parseHex(palette.danger)),
    ).toBeGreaterThanOrEqual(4.5)
  })

  const tones = buildToneEntries(palette)
  it.each(Object.keys(tones) as Tone[])(
    'meets WCAG AA (4.5:1) for %s tone foreground and primary text on its tinted surface',
    (name) => {
      const entry = tones[name]
      const bg = parseHex(entry.bg)
      expect(contrast(parseHex(entry.fg), bg), `${name}.fg on ${name}.bg`).toBeGreaterThanOrEqual(
        4.5,
      )
      expect(contrast(parseHex(palette.text), bg), `text on ${name}.bg`).toBeGreaterThanOrEqual(4.5)
      expect(
        contrast(parseHex(entry.icon), bg),
        `${name}.icon on ${name}.bg`,
      ).toBeGreaterThanOrEqual(3)
    },
  )

  it('meets WCAG AA (4.5:1) for danger row tint with body and danger text', () => {
    const rowBg = parseHex(palette.dangerRow)
    expect(contrast(parseHex(palette.text), rowBg)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(parseHex(palette.dangerText), rowBg)).toBeGreaterThanOrEqual(4.5)
  })

  it('keeps input borders at >= 3:1 contrast and visibly stronger than divider borders', () => {
    const parseColor = (value: string, surface: string): Rgb =>
      value.startsWith('#') ? parseHex(value) : compositeOver(value, surface)
    for (const surface of [palette.page, palette.surface]) {
      const bg = parseHex(surface)
      const dividerContrast = contrast(parseColor(palette.border, surface), bg)
      const inputContrast = contrast(parseColor(palette.borderStrong, surface), bg)
      expect(inputContrast, `borderStrong on ${surface}`).toBeGreaterThanOrEqual(3)
      expect(inputContrast).toBeGreaterThan(dividerContrast)
    }
  })
})

describe('Kento multi-axis Redwood tokens', () => {
  it('resolves desktop and HMI density axes alongside theme contexts', () => {
    expect(tokens['density.controlHeight']).toBe('36px')
    expect(tokens['density.bodyFontSize']).toBe('14px')
    expect(axes.density.hmi['density.controlHeight']).toBe('52px')
    expect(axes.density.hmi['density.checkboxSize']).toBe('26px')

    const darkHmi = resolveTokens({ theme: 'dark', density: 'hmi' })
    expect(darkHmi['core.bg.body']).toBe('#201e1c')
    expect(darkHmi['density.controlHeight']).toBe('52px')
    expect(darkHmi['density.bodyFontSize']).toBe('16px')
    expect(cssVar('density.controlHeight')).toBe('var(--rw-density-controlHeight)')
  })
})
