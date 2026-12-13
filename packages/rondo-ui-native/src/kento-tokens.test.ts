import { describe, expect, it } from 'vite-plus/test'

import { axes, resolveTokens, themes, tokens } from './kento-tokens.ts'

describe('Kento React Native Redwood tokens', () => {
  it('emits React Native-compatible colors without CSS Color 4 slash syntax across all themes', () => {
    const rnColor = /^(?:#[0-9a-f]{6}|rgba?\(\d+, \d+, \d+(?:, [0-9.]+)?\))$/
    for (const theme of [themes.light, themes.dark, themes['high-contrast']] as const) {
      for (const [name, value] of Object.entries(theme)) {
        if (
          (name.startsWith('core.') || name.startsWith('palette.')) &&
          typeof value === 'string'
        ) {
          expect(value, `${name} (${value})`).toMatch(rnColor)
        }
      }
    }
    expect(themes.light['core.bg.body']).toBe('#fbf9f8')
    expect(themes.dark['core.bg.body']).toBe('#201e1c')
    expect(themes['high-contrast']['core.text.primary']).toBe('#000000')
  })

  it('emits numeric dp dimensions, ms durations, z-indices, Android elevation shadows, and multi-axis density', () => {
    expect(tokens['spacing.4x']).toBe(16)
    expect(tokens['size.touchTargetMin']).toBe(36)
    expect(tokens['radius.sm']).toBe(2)
    expect(tokens['animation.duration.medium']).toBe(200)
    expect(tokens['zIndex.dialog']).toBe(1050)
    expect(tokens['shadow.md']).toMatchObject({
      shadowColor: '#000000',
      elevation: 6,
    })
    expect(axes.density.hmi['density.controlHeight']).toBe(52)
    expect(resolveTokens({ theme: 'dark', density: 'hmi' })['density.bodyFontSize']).toBe(16)
  })
})
