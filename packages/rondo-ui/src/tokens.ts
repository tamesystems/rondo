import { themes } from './kento-tokens.ts'

export {
  axes,
  contextAttributes,
  cssVar,
  cssVarNames,
  cssVars,
  defaultContexts,
  defaultTheme,
  invariantTokens,
  resolveTokens,
  themes,
  tokens,
  type AxisName,
  type ContextSelection,
  type CssVar,
  type CssVarName,
  type InvariantTokenName,
  type ResolvedContexts,
  type ThemeName,
  type TokenMap,
  type TokenName,
} from './kento-tokens.ts'

/** Resolved Oracle JET Redwood inverted dark theme (`.oj-color-invert`) tokens compiled by Kento. */
export const darkTokens = themes.dark

/** Resolved Oracle JET Redwood WCAG AAA high-contrast theme tokens compiled by Kento. */
export const highContrastTokens = themes['high-contrast']
