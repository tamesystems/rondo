import { css } from 'remix/component'

import { darkTokens, highContrastTokens, resolveTokens, tokens } from './tokens.ts'

// Oracle JET Redwood semantic tokens (compiled via Kento DTCG 2025.10) adapted for desktop
// EnterpriseOne Classic Pages: warm stone surfaces, Redwood Bark primary CTAs, Redwood Teal
// interactive accents & focus rings (Rondo Bright Teal in dark mode), Redwood Warm Gold kept to
// dark-header links and accents, and compact ERP density.

export type ThemeMode = 'light' | 'dark' | 'high-contrast'

export function nextThemeMode(current: ThemeMode): ThemeMode {
  if (current === 'light') {
    return 'dark'
  }
  return current === 'dark' ? 'high-contrast' : 'light'
}

/** Resolved Oracle JET Redwood light palette values (verified for WCAG AA contrast). */
export const lightColor = {
  page: tokens['palette.neutral.20'],
  surface: tokens['palette.neutral.0'],
  surfaceSubtle: tokens['palette.neutral.30'],
  headerBg: tokens['palette.neutral.170'],
  headerBorder: tokens['palette.neutral.160'],
  headerText: tokens['palette.neutral.0'],
  headerMuted: tokens['palette.neutral.50'],
  headerAccent: darkTokens['palette.brand.50'],
  headerLink: darkTokens['palette.brand.40'],
  text: tokens['palette.neutral.190'],
  textSecondary: tokens['palette.neutral.130'],
  border: tokens['palette.neutral.40'],
  borderStrong: tokens['palette.neutral.100'],
  action: tokens['palette.neutral.170'],
  actionHover: tokens['palette.neutral.180'],
  actionText: tokens['palette.neutral.0'],
  brand: tokens['palette.brand.120'],
  brandHover: tokens['palette.brand.140'],
  brandTint: tokens['palette.brand.20'],
  brandTintStrong: tokens['palette.brand.30'],
  success: tokens['palette.success.120'],
  successTint: tokens['palette.success.20'],
  successText: tokens['palette.success.120'],
  danger: tokens['palette.danger.120'],
  dangerHover: tokens['palette.danger.150'],
  dangerTint: tokens['palette.danger.20'],
  dangerRow: tokens['palette.danger.10'],
  dangerText: tokens['palette.danger.120'],
  dangerButtonText: tokens['palette.neutral.0'],
  warning: tokens['palette.warning.120'],
  warningTint: tokens['palette.warning.20'],
  neutral: tokens['palette.neutral.130'],
  neutralTint: tokens['palette.neutral.30'],
  focus: tokens['palette.brand.120'],
  accent: tokens['palette.brand.100'],
  scrim: tokens['core.bg.scrim'],
} as const

/** Resolved Oracle JET Redwood dark palette values (`.oj-color-invert`, WCAG AA verified). */
export const darkColor: Record<keyof typeof lightColor, string> = {
  page: darkTokens['palette.neutral.180'],
  surface: darkTokens['palette.neutral.170'],
  surfaceSubtle: darkTokens['palette.neutral.160'],
  headerBg: darkTokens['palette.neutral.190'],
  headerBorder: darkTokens['palette.neutral.160'],
  headerText: darkTokens['palette.neutral.0'],
  headerMuted: darkTokens['palette.neutral.50'],
  headerAccent: darkTokens['palette.brand.50'],
  headerLink: darkTokens['palette.brand.40'],
  text: darkTokens['palette.neutral.20'],
  textSecondary: darkTokens['palette.neutral.60'],
  border: darkTokens['palette.neutral.140'],
  borderStrong: darkTokens['palette.neutral.90'],
  action: darkTokens['core.brand.1'],
  actionHover: darkTokens['core.brand.2'],
  actionText: darkTokens['core.brand.contrast'],
  brand: darkTokens['core.text.brand'],
  brandHover: darkTokens['core.brand.3'],
  brandTint: darkTokens['core.bg.selected'],
  brandTintStrong: darkTokens['core.dragDrop.color2'],
  success: darkTokens['palette.success.60'],
  successTint: darkTokens['palette.success.160'],
  successText: darkTokens['palette.success.60'],
  danger: darkTokens['core.danger.1'],
  dangerHover: darkTokens['core.danger.2'],
  dangerTint: darkTokens['core.danger.secondary3'],
  dangerRow: darkTokens['core.danger.secondary3'],
  dangerText: darkTokens['core.text.danger'],
  dangerButtonText: darkTokens['core.danger.contrast'],
  warning: darkTokens['palette.warning.50'],
  warningTint: darkTokens['palette.warning.160'],
  neutral: darkTokens['palette.neutral.60'],
  neutralTint: darkTokens['palette.neutral.150'],
  focus: darkTokens['core.brand.1'],
  accent: darkTokens['core.brand.1'],
  scrim: darkTokens['core.bg.scrim'],
}

/** Reactive semantic colors backed by CSS custom properties so `.oj-color-invert` switches instantaneously. */
export const color = {
  page: `var(--e1-page, ${lightColor.page})`,
  surface: `var(--e1-surface, ${lightColor.surface})`,
  surfaceSubtle: `var(--e1-surfaceSubtle, ${lightColor.surfaceSubtle})`,
  headerBg: `var(--e1-headerBg, ${lightColor.headerBg})`,
  headerBorder: `var(--e1-headerBorder, ${lightColor.headerBorder})`,
  headerText: `var(--e1-headerText, ${lightColor.headerText})`,
  headerMuted: `var(--e1-headerMuted, ${lightColor.headerMuted})`,
  headerAccent: `var(--e1-headerAccent, ${lightColor.headerAccent})`,
  headerLink: `var(--e1-headerLink, ${lightColor.headerLink})`,
  text: `var(--e1-text, ${lightColor.text})`,
  textSecondary: `var(--e1-textSecondary, ${lightColor.textSecondary})`,
  border: `var(--e1-border, ${lightColor.border})`,
  borderStrong: `var(--e1-borderStrong, ${lightColor.borderStrong})`,
  action: `var(--e1-action, ${lightColor.action})`,
  actionHover: `var(--e1-actionHover, ${lightColor.actionHover})`,
  actionText: `var(--e1-actionText, ${lightColor.actionText})`,
  brand: `var(--e1-brand, ${lightColor.brand})`,
  brandHover: `var(--e1-brandHover, ${lightColor.brandHover})`,
  brandTint: `var(--e1-brandTint, ${lightColor.brandTint})`,
  brandTintStrong: `var(--e1-brandTintStrong, ${lightColor.brandTintStrong})`,
  success: `var(--e1-success, ${lightColor.success})`,
  successTint: `var(--e1-successTint, ${lightColor.successTint})`,
  successText: `var(--e1-successText, ${lightColor.successText})`,
  danger: `var(--e1-danger, ${lightColor.danger})`,
  dangerHover: `var(--e1-dangerHover, ${lightColor.dangerHover})`,
  dangerTint: `var(--e1-dangerTint, ${lightColor.dangerTint})`,
  dangerRow: `var(--e1-dangerRow, ${lightColor.dangerRow})`,
  dangerText: `var(--e1-dangerText, ${lightColor.dangerText})`,
  dangerButtonText: `var(--e1-dangerButtonText, ${lightColor.dangerButtonText})`,
  warning: `var(--e1-warning, ${lightColor.warning})`,
  warningTint: `var(--e1-warningTint, ${lightColor.warningTint})`,
  neutral: `var(--e1-neutral, ${lightColor.neutral})`,
  neutralTint: `var(--e1-neutralTint, ${lightColor.neutralTint})`,
  focus: `var(--e1-focus, ${lightColor.focus})`,
  accent: `var(--e1-accent, ${lightColor.accent})`,
  scrim: `var(--e1-scrim, ${lightColor.scrim})`,
} as const

function buildThemeVarMap(palette: Readonly<Record<keyof typeof lightColor, string>>) {
  const vars: Record<string, string> = {}
  for (const [key, val] of Object.entries(palette)) {
    vars[`--e1-${key}`] = val
  }
  return vars
}

const selectChevronLight =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 24 24' fill='none' stroke='%235c5651' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E\")"

const selectChevronDark =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 24 24' fill='none' stroke='%23d4cec9' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E\")"

/** Applies Oracle JET Redwood dark-mode variables, automatically reverting to light paper when printing. */
export const darkThemeScope = css({
  ...buildThemeVarMap(darkColor),
  '--e1-select-chevron': selectChevronDark,
  colorScheme: 'dark',
  '@media print': {
    ...buildThemeVarMap(lightColor),
    '--e1-select-chevron': selectChevronLight,
    colorScheme: 'light',
  },
})

/** Resolved Oracle JET Redwood WCAG AAA (7:1) high-contrast desktop palette compiled by Kento. */
export const highContrastColor: Record<keyof typeof lightColor, string> = {
  page: highContrastTokens['palette.neutral.20'],
  surface: highContrastTokens['palette.neutral.0'],
  surfaceSubtle: highContrastTokens['palette.neutral.30'],
  headerBg: highContrastTokens['palette.neutral.190'],
  headerBorder: highContrastTokens['palette.neutral.190'],
  headerText: highContrastTokens['palette.neutral.0'],
  headerMuted: highContrastTokens['palette.neutral.40'],
  headerAccent: darkTokens['palette.brand.40'],
  headerLink: darkTokens['palette.brand.40'],
  text: highContrastTokens['palette.neutral.190'],
  textSecondary: highContrastTokens['palette.neutral.170'],
  border: highContrastTokens['palette.neutral.140'],
  borderStrong: highContrastTokens['palette.neutral.190'],
  action: highContrastTokens['core.brand.1'],
  actionHover: highContrastTokens['core.brand.3'],
  actionText: highContrastTokens['core.brand.contrast'],
  brand: highContrastTokens['core.brand.1'],
  brandHover: highContrastTokens['core.brand.3'],
  brandTint: highContrastTokens['core.bg.selected'],
  brandTintStrong: highContrastTokens['palette.brand.30'],
  success: highContrastTokens['core.text.success'],
  successTint: highContrastTokens['core.success.secondary2'],
  successText: highContrastTokens['core.text.success'],
  danger: highContrastTokens['core.danger.1'],
  dangerHover: highContrastTokens['palette.danger.150'],
  dangerTint: highContrastTokens['core.danger.secondary2'],
  dangerRow: highContrastTokens['palette.danger.10'],
  dangerText: highContrastTokens['core.text.danger'],
  dangerButtonText: highContrastTokens['core.danger.contrast'],
  warning: highContrastTokens['core.text.warning'],
  warningTint: highContrastTokens['core.warning.secondary2'],
  neutral: highContrastTokens['palette.neutral.170'],
  neutralTint: highContrastTokens['palette.neutral.30'],
  focus: highContrastTokens['core.border.focus'],
  accent: highContrastTokens['core.brand.1'],
  scrim: highContrastTokens['core.bg.scrim'],
}

/** Applies Oracle JET Redwood WCAG AAA high-contrast variables. */
export const highContrastThemeScope = css({
  ...buildThemeVarMap(highContrastColor),
  '--e1-select-chevron': selectChevronLight,
  colorScheme: 'light',
})

const THEME_STORAGE_KEY = 'e1-pages.theme.v1'

export function readSavedTheme(): ThemeMode {
  try {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem(THEME_STORAGE_KEY)
      if (saved === 'dark' || saved === 'high-contrast') {
        return saved
      }
    }
  } catch {
    // Ignore storage access restrictions inside sandboxed iframes.
  }
  return 'light'
}

export function saveTheme(mode: ThemeMode): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(THEME_STORAGE_KEY, mode)
    }
  } catch {
    // Ignore storage quota/sandbox errors.
  }
}

/** Oracle JET Redwood 12-color Data Visualization (DVT) categorical palette. */
export const dvt = [
  tokens['palette.dvt.1'],
  tokens['palette.dvt.2'],
  tokens['palette.dvt.3'],
  tokens['palette.dvt.4'],
  tokens['palette.dvt.5'],
  tokens['palette.dvt.6'],
  tokens['palette.dvt.7'],
  tokens['palette.dvt.8'],
  tokens['palette.dvt.9'],
  tokens['palette.dvt.10'],
  tokens['palette.dvt.11'],
  tokens['palette.dvt.12'],
] as const

/** Oracle JET Redwood elevation shadows compiled from DTCG shadow tokens. */
export const elevation = {
  xs: tokens['shadow.xs'],
  sm: tokens['shadow.sm'],
  md: tokens['shadow.md'],
  lg: tokens['shadow.lg'],
  xl: tokens['shadow.xl'],
} as const

export const font = {
  family: tokens['font.family.sans'],
  mono: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace',
} as const

/** Oracle JET Redwood typographic scale compiled via Kento DTCG tokens. */
export const typeScale = {
  xxs: tokens['font.size.body.2xs'],
  xs: tokens['font.size.body.xs'],
  sm: tokens['font.size.body.sm'],
  md: tokens['font.size.body.md'],
  lg: tokens['font.size.body.lg'],
  xl: tokens['font.size.heading.xs'],
  xxl: tokens['font.size.heading.sm'],
} as const

/** Oracle JET Redwood z-index layering scale compiled via Kento DTCG tokens. */
export const zIndex = {
  sticky: Number(tokens['zIndex.sticky']),
  stickyActive: Number(tokens['zIndex.stickyActive']),
  floating: Number(tokens['zIndex.floating']),
  dropdown: Number(tokens['zIndex.dropdown']),
  fixed: Number(tokens['zIndex.fixed']),
  drawer: Number(tokens['zIndex.offCanvas']),
  tooltip: Number(tokens['zIndex.tooltip']),
  resizable: Number(tokens['zIndex.resizable']),
  popover: Number(tokens['zIndex.popup']),
  modal: Number(tokens['zIndex.dialog']),
  messages: Number(tokens['zIndex.messages']),
} as const

const hmiTokens = resolveTokens({ density: 'hmi' })

export const density = {
  controlHeight: `var(--e1-control-height, ${tokens['density.controlHeight']})`,
  controlHeightSmall: `var(--e1-control-height-sm, ${tokens['density.controlHeightSmall']})`,
  rowHeight: `var(--e1-row-height, ${tokens['density.rowHeight']})`,
  bodyFontSize: `var(--e1-font-body, ${tokens['density.bodyFontSize']})`,
  checkboxSize: `var(--e1-checkbox-size, ${tokens['density.checkboxSize']})`,
  /** Flex basis of a footer or banner action: its own width, or a whole row in the touch density scope. */
  actionBasis: 'var(--e1-action-basis, auto)',
  radiusControl: tokens['radius.md'],
  radiusCard: tokens['radius.xl'],
  radiusBadge: tokens['radius.badge'],
  radiusPill: '999px',
} as const

/** Plant-floor HMI touch density scope compiled from Kento's `density=hmi` axis (52px targets, 26px checkboxes, 16px body copy). */
export const hmiDensityScope = css({
  '--e1-control-height': hmiTokens['density.controlHeight'],
  '--e1-control-height-sm': hmiTokens['density.controlHeightSmall'],
  '--e1-row-height': hmiTokens['density.rowHeight'],
  '--e1-font-body': hmiTokens['density.bodyFontSize'],
  '--e1-checkbox-size': hmiTokens['density.checkboxSize'],
  '--e1-action-basis': '100%',
  fontSize: `var(--e1-font-body, ${hmiTokens['density.bodyFontSize']})`,
})

const focusRing = {
  outline: `2px solid ${color.focus}`,
  outlineOffset: '2px',
}

const focusVisible = { '&:focus-visible': focusRing }

export const card = css({
  background: color.surface,
  border: `1px solid ${color.border}`,
  borderRadius: density.radiusCard,
  boxShadow: elevation.xs,
})

/** Page width and gutters, shared by the header and main content. */
export const pageBounds = {
  maxWidth: '1600px',
  margin: '0 auto',
  '@media (max-width: 720px)': { paddingInline: '16px' },
} as const

/** Side-by-side cards that stack in a narrow viewport or narrow container (e.g. handheld/CafeOne frames). */
export const twoColumns = css({
  display: 'grid',
  gap: '16px',
  gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
  alignItems: 'stretch',
  '@media (max-width: 880px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
  '@container (max-width: 640px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
})

export const sectionTitle = css({
  margin: 0,
  fontSize: typeScale.md,
  fontWeight: 600,
  lineHeight: 1.3,
  color: color.text,
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
})

export const muted = css({ color: color.textSecondary })

export const label = css({
  display: 'block',
  fontSize: typeScale.sm,
  fontWeight: 600,
  color: color.text,
  marginBottom: '4px',
})

export const input = css({
  boxSizing: 'border-box',
  font: 'inherit',
  fontSize: density.bodyFontSize,
  height: density.controlHeight,
  width: '100%',
  padding: '0 12px',
  border: `1px solid ${color.borderStrong}`,
  borderRadius: density.radiusControl,
  backgroundColor: color.surface,
  color: color.text,
  '&::placeholder': {
    color: color.textSecondary,
    opacity: 1,
  },
  '&:hover:not(:disabled)': { borderColor: color.text },
  '&:disabled': {
    background: color.surfaceSubtle,
    color: color.textSecondary,
    cursor: 'not-allowed',
  },
  '&[aria-invalid="true"]': {
    borderColor: color.danger,
  },
  ...focusVisible,
})

const selectChevronSvg = `var(--e1-select-chevron, ${selectChevronLight})`

export const select = css({
  boxSizing: 'border-box',
  font: 'inherit',
  fontSize: density.bodyFontSize,
  height: density.controlHeight,
  width: '100%',
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  padding: '0 36px 0 12px',
  appearance: 'none',
  backgroundImage: selectChevronSvg,
  backgroundRepeat: 'no-repeat',
  backgroundPosition: 'right 12px center',
  border: `1px solid ${color.borderStrong}`,
  borderRadius: density.radiusControl,
  backgroundColor: color.surface,
  color: color.text,
  cursor: 'pointer',
  transition: 'border-color 120ms ease, background-color 120ms ease, box-shadow 120ms ease',
  '&:hover:not(:disabled)': { borderColor: color.text },
  '&:disabled': {
    background: color.surfaceSubtle,
    color: color.textSecondary,
    cursor: 'not-allowed',
  },
  '&[aria-invalid="true"]': {
    borderColor: color.danger,
  },
  ...focusVisible,
  '@supports (appearance: base-select)': {
    '&:has(selectedcontent)': {
      appearance: 'base-select',
      alignItems: 'center',
      gap: '8px',
      padding: '0 10px 0 12px',
      backgroundImage: 'none',
      whiteSpace: 'nowrap',
      overflow: 'hidden',
    },
    '&:open': {
      borderColor: color.brand,
      boxShadow: `0 0 0 2px color-mix(in srgb, ${color.brand} 18%, transparent)`,
    },
    '& > button': {
      display: 'flex',
      alignItems: 'center',
      gap: '8px',
      flex: '1 1 auto',
      height: '100%',
      padding: 0,
      margin: 0,
      border: 'none',
      background: 'transparent',
      font: 'inherit',
      color: 'inherit',
      cursor: 'inherit',
      minWidth: 0,
      overflow: 'hidden',
      whiteSpace: 'nowrap',
    },
    '& selectedcontent': {
      display: 'flex',
      alignItems: 'center',
      gap: '8px',
      flex: '1 1 auto',
      minWidth: 0,
      overflow: 'hidden',
      whiteSpace: 'nowrap',
    },
    '& selectedcontent span': {
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
      minWidth: 0,
    },
    '& selectedcontent svg': {
      flexShrink: 0,
      color: color.textSecondary,
    },
    '&::picker-icon': {
      content: '""',
      display: 'inline-block',
      width: '14px',
      height: '14px',
      flexShrink: 0,
      marginLeft: 'auto',
      backgroundImage: selectChevronSvg,
      backgroundRepeat: 'no-repeat',
      backgroundPosition: 'center',
      backgroundSize: '14px 14px',
      transition: 'transform 160ms ease',
    },
    '&:open::picker-icon': {
      transform: 'rotate(180deg)',
    },
    '&::picker(select)': {
      appearance: 'base-select',
      border: `1px solid ${color.border}`,
      borderRadius: '8px',
      background: color.surface,
      padding: '4px',
      marginBlock: '4px',
      minWidth: 'anchor-size(width)',
      maxWidth: 'min(420px, 90vw)',
      maxHeight: 'min(360px, 60vh)',
      overflowY: 'auto',
      boxShadow: elevation.md,
    },
    '& optgroup': {
      padding: '4px 0 2px',
      fontSize: typeScale.xxs,
      fontWeight: 700,
      color: color.textSecondary,
    },
    '& option': {
      display: 'flex',
      alignItems: 'center',
      gap: '8px',
      padding: '7px 10px',
      borderRadius: '5px',
      fontSize: typeScale.sm,
      lineHeight: 1.35,
      color: color.text,
      background: 'transparent',
      cursor: 'pointer',
      whiteSpace: 'nowrap',
      transition: 'background-color 100ms ease, color 100ms ease',
    },
    '& option svg': {
      flexShrink: 0,
      color: color.textSecondary,
    },
    '& option:checked svg': {
      color: color.brand,
    },
    '& option:hover': {
      background: color.surfaceSubtle,
    },
    '& option:focus-visible': {
      background: color.surfaceSubtle,
      outline: `2px solid ${color.focus}`,
      outlineOffset: '-2px',
    },
    '& option:checked': {
      background: color.brandTint,
      color: color.brandHover,
      fontWeight: 600,
    },
    '& option:disabled': {
      color: color.textSecondary,
      opacity: 0.55,
      cursor: 'not-allowed',
    },
    '& option::checkmark': {
      order: 1,
      marginLeft: 'auto',
      paddingLeft: '8px',
      color: color.brand,
      fontSize: typeScale.sm,
      fontWeight: 700,
      content: '"✓"',
    },
  },
})

const buttonDisabled = '&:disabled, &[aria-disabled="true"]'

const buttonBase = {
  font: 'inherit',
  // Size styles set this property instead of `fontSize`. Each `css` style is its own cascade layer,
  // so a `fontSize` of theirs would lose to the `font` shorthand whenever this style is inserted later.
  fontSize: 'var(--e1-button-font-size, inherit)',
  fontWeight: 600,
  borderRadius: '4px',
  border: '1px solid transparent',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '8px',
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  textDecoration: 'none',
  '& svg': { flex: 'none' },
  ...focusVisible,
} as const

/** Disabled buttons fade only slightly: at 0.9 their secondary text keeps 4.5:1 or better in every theme. */
const buttonDisabledFade = {
  color: color.textSecondary,
  opacity: 0.9,
  cursor: 'not-allowed',
} as const

const filledButtonDisabled = {
  background: color.surface,
  borderColor: color.border,
  ...buttonDisabledFade,
} as const

export const button = {
  primary: css({
    ...buttonBase,
    background: color.action,
    color: color.actionText,
    '&:hover:not(:disabled)': { background: color.actionHover },
    [buttonDisabled]: filledButtonDisabled,
  }),
  secondary: css({
    ...buttonBase,
    background: color.surface,
    color: color.text,
    borderColor: color.borderStrong,
    '&:hover:not(:disabled)': { background: color.surfaceSubtle },
    [buttonDisabled]: filledButtonDisabled,
  }),
  ghost: css({
    ...buttonBase,
    background: 'transparent',
    color: color.brand,
    '&:hover:not(:disabled)': { background: color.brandTint },
    [buttonDisabled]: {
      background: 'transparent',
      borderColor: 'transparent',
      ...buttonDisabledFade,
    },
  }),
  danger: css({
    ...buttonBase,
    background: color.danger,
    color: color.dangerButtonText,
    '&:hover:not(:disabled)': { background: color.dangerHover },
    [buttonDisabled]: filledButtonDisabled,
  }),
  medium: css({
    height: density.controlHeight,
    '--e1-button-font-size': density.bodyFontSize,
    padding: '0 16px',
  }),
  mediumGhost: css({
    height: density.controlHeight,
    '--e1-button-font-size': density.bodyFontSize,
    padding: '0 8px',
  }),
  small: css({
    height: density.controlHeightSmall,
    '--e1-button-font-size': typeScale.sm,
    padding: '0 10px',
  }),
  smallGhost: css({
    height: density.controlHeightSmall,
    '--e1-button-font-size': typeScale.sm,
    padding: '0 8px',
  }),
}

export const link = css({
  color: color.brand,
  fontWeight: 600,
  textDecoration: 'none',
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  borderRadius: '2px',
  '&:hover': { textDecoration: 'underline' },
  ...focusVisible,
})

export const invertedLink = css({
  color: color.headerLink,
  fontWeight: 600,
  textDecoration: 'none',
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  borderRadius: '2px',
  '&:hover': { textDecoration: 'underline', color: color.headerText },
  '&:focus-visible': { outline: `2px solid ${color.headerAccent}`, outlineOffset: '2px' },
})

export const visuallyHidden = css({
  position: 'absolute',
  width: '1px',
  height: '1px',
  padding: 0,
  margin: '-1px',
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
  border: 0,
})

export type Tone = 'success' | 'danger' | 'warning' | 'neutral' | 'info'

export const tone: Record<Tone, { fg: string; bg: string; icon: string }> = {
  success: { fg: color.successText, bg: color.successTint, icon: color.success },
  danger: { fg: color.dangerText, bg: color.dangerTint, icon: color.danger },
  warning: { fg: color.warning, bg: color.warningTint, icon: color.warning },
  neutral: { fg: color.textSecondary, bg: color.neutralTint, icon: color.neutral },
  info: { fg: color.brandHover, bg: color.brandTint, icon: color.brand },
}
