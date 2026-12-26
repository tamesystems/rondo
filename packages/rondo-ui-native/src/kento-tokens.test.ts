import { describe, expect, it } from 'vite-plus/test'

import { axes, resolveTokens, themes, tokens } from './kento-tokens.ts'

describe('Kento React Native Redwood tokens', () => {
  it('emits React Native-compatible colors without CSS Color 4 slash syntax across all themes', () => {
    const rnColor = /^(?:#[0-9a-f]{6}|rgba?\(\d+, \d+, \d+(?:, [0-9.]+)?\))$/
    const light = resolveTokens({ theme: 'light' })
    const dark = resolveTokens({ theme: 'dark' })
    const highContrast = resolveTokens({ theme: 'high-contrast' })
    for (const theme of [light, dark, highContrast] as const) {
      for (const [name, value] of Object.entries(theme)) {
        if (
          (name.startsWith('core.') || name.startsWith('palette.')) &&
          typeof value === 'string'
        ) {
          expect(value, `${name} (${value})`).toMatch(rnColor)
        }
      }
    }
    expect(light['core.bg.body']).toBe('#fbf9f8')
    expect(dark['core.bg.body']).toBe('#201e1c')
    expect(highContrast['core.text.primary']).toBe('#000000')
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
    expect(axes.density).toContain('hmi')
    expect(themes['density=hmi']['density.controlHeight']).toBe(52)
    expect(resolveTokens({ theme: 'dark', density: 'hmi' })['density.bodyFontSize']).toBe(16)
  })
})
