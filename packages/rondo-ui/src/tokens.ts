import { resolveTokens } from './kento-tokens.ts'

export {
  axes,
  compoundOverrides,
  contextAttributes,
  cssVar,
  cssVars,
  getTheme,
  invariantTokens,
  resolveTokens,
  themes,
  tokens,
  type ThemeName,
  type TokenMap,
  type TokenName,
} from './kento-tokens.ts'

/** Resolved Oracle JET Redwood inverted dark theme (`.oj-color-invert`) tokens compiled by Kento. */
export const darkTokens = resolveTokens({ theme: 'dark' })

/** Resolved Oracle JET Redwood WCAG AAA high-contrast theme tokens compiled by Kento. */
export const highContrastTokens = resolveTokens({ theme: 'high-contrast' })
