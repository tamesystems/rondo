import { css, on, type Handle, type RemixNode } from 'remix/component'

import { ActionLink } from './Button.tsx'
import { Icon, RondoMark, type IconName } from './icons.tsx'
import {
  color,
  darkThemeScope,
  density,
  font,
  highContrastThemeScope,
  lightColor,
  pageBounds,
  typeScale,
  type ThemeMode,
} from './styles.ts'
import { darkTokens, tokens } from './tokens.ts'

export interface PageHeaderLink {
  readonly label: string
  readonly href: string
}

export interface PageHeaderUser {
  readonly userId: string
  readonly environment?: string | undefined
  readonly role?: string | undefined
}

export interface PageHeaderProps {
  title: string
  subtitle?: string | undefined
  /** Short identifiers after the subtitle, such as JDE objects. A compact header never cuts them: the subtitle shortens first. */
  detail?: string | undefined
  version?: string | undefined
  icon?: IconName | undefined
  links?: readonly PageHeaderLink[] | undefined
  user?: PageHeaderUser | undefined
  theme?: ThemeMode | undefined
  /** Compact header bar height (hides the version and shortens the user chip to environment, user and role). */
  compact?: boolean | undefined
  onToggleTheme?: (() => void) | undefined
  onPrint?: (() => void) | undefined
}

function themeToggleCopy(theme: ThemeMode): {
  readonly ariaLabel: string
  readonly title: string
  readonly icon: IconName
} {
  if (theme === 'dark') {
    return {
      ariaLabel: 'Switch to WCAG AAA High-Contrast theme',
      title: 'Dark mode active — click for High Contrast',
      icon: 'sun',
    }
  }
  if (theme === 'high-contrast') {
    return {
      ariaLabel: 'Switch to Oracle Redwood Light theme',
      title: 'High Contrast active — click for Light mode',
      icon: 'contrast',
    }
  }
  return {
    ariaLabel: 'Switch to Oracle Redwood Dark theme',
    title: 'Light mode active — click for Redwood Dark',
    icon: 'moon',
  }
}

function renderHeaderTools(options: {
  readonly theme: ThemeMode
  readonly stacked: boolean
  readonly onToggleTheme: (() => void) | undefined
  readonly onPrint: (() => void) | undefined
}): RemixNode {
  const { theme, stacked, onToggleTheme, onPrint } = options
  if (!onPrint && !onToggleTheme) {
    return null
  }
  const toggle = themeToggleCopy(theme)
  return (
    <div mix={[headerTools, stacked ? headerToolsStacked : undefined]}>
      {onPrint ? (
        <button
          type="button"
          aria-label="Print or save as PDF"
          title="Print or save as PDF"
          data-tool="print"
          mix={[headerToolBtn, on('click', onPrint)]}
        >
          <Icon name="printer" size={14} />
        </button>
      ) : null}
      {onToggleTheme ? (
        <button
          type="button"
          aria-label={toggle.ariaLabel}
          aria-pressed={theme !== 'light'}
          title={toggle.title}
          mix={[headerToolBtn, on('click', onToggleTheme)]}
        >
          <Icon name={toggle.icon} size={14} />
        </button>
      ) : null}
    </div>
  )
}

function renderHeaderBrand(options: {
  readonly title: string
  readonly subtitle: string | undefined
  readonly detail: string | undefined
  readonly version: string | undefined
  readonly icon: IconName | undefined
  readonly compact: boolean
  readonly stacked: boolean
}): RemixNode {
  const { title, subtitle, detail, version, icon, compact, stacked } = options
  return (
    <div mix={[brand, stacked ? brandStacked : undefined]}>
      <span aria-hidden="true" mix={icon ? logo : brandLogo}>
        {icon ? (
          <Icon name={icon} size={14} color={color.headerAccent} />
        ) : (
          <RondoMark size={18} tone="dark" />
        )}
      </span>
      <div
        mix={css({
          display: 'flex',
          alignItems: 'baseline',
          gap: '8px 10px',
          flexWrap: compact ? 'nowrap' : 'wrap',
          minWidth: 0,
        })}
      >
        <h1 mix={[headerTitle, compact ? headerTitleCompact : undefined]}>{title}</h1>
        {subtitle ? (
          <p mix={[headerSub, compact ? headerSubCompact : undefined]}>{subtitle}</p>
        ) : null}
        {detail ? (
          <p mix={[headerSub, compact ? headerDetailCompact : undefined]}>{detail}</p>
        ) : null}
        {version && !compact ? <span mix={headerVersion}>Version {version}</span> : null}
      </div>
    </div>
  )
}

/** JD Edwards production environments are named `PD…` or `JPD…` (e.g. `JPD920`). */
function isProductionEnvironment(environment: string | undefined): boolean {
  return environment !== undefined && /^J?PD/i.test(environment)
}

function renderHeaderUserChip(user: PageHeaderUser | undefined, compact: boolean): RemixNode {
  if (!user) {
    return null
  }
  if (compact) {
    const production = isProductionEnvironment(user.environment)
    return (
      <span
        title={production ? 'Production environment' : undefined}
        mix={production ? productionIdentityChip : identityChip}
      >
        {[user.environment, user.userId, user.role].filter(Boolean).join(' · ')}
      </span>
    )
  }
  return (
    <span mix={userChip}>
      Signed in as{' '}
      <strong mix={css({ color: color.headerText, fontWeight: 600 })}>{user.userId}</strong>
      {user.environment ? ` · ${user.environment}` : ''}
    </span>
  )
}

/** Standard Oracle JET Redwood EnterpriseOne Classic Page global header bar (.oj-color-invert). */
export function PageHeader(handle: Handle<PageHeaderProps>) {
  return () => {
    const {
      title,
      subtitle,
      detail,
      version,
      icon,
      links = [],
      user,
      theme = 'light',
      compact = false,
      onToggleTheme,
      onPrint,
    } = handle.props
    // On a phone, a compact header with an identity chip stacks: title row, then chip and tools.
    const stacked = compact && user !== undefined
    return (
      <header data-compact={compact ? 'true' : undefined} mix={headerShell}>
        <div mix={[bar, compact ? barCompact : undefined, stacked ? barStacked : undefined]}>
          {renderHeaderBrand({ title, subtitle, detail, version, icon, compact, stacked })}
          {links.length > 0 ? (
            <nav
              aria-label="Help"
              mix={css({ display: 'flex', gap: '16px', fontSize: typeScale.sm })}
            >
              {links.map((entry) => (
                <ActionLink
                  key={entry.label}
                  href={entry.href}
                  label={entry.label}
                  external
                  inverted
                />
              ))}
            </nav>
          ) : null}
          {renderHeaderTools({ theme, stacked, onToggleTheme, onPrint })}
          {renderHeaderUserChip(user, compact)}
        </div>
        <div aria-hidden="true" mix={redwoodStripe} />
      </header>
    )
  }
}

export interface PageShellProps {
  header: RemixNode
  children: RemixNode
  overlay?: RemixNode | undefined
  theme?: ThemeMode | undefined
  dir?: 'ltr' | 'rtl' | undefined
  accessibilityMode?: boolean | undefined
  /** Compact padding for embedded EnterpriseOne Classic Page iframes. */
  compact?: boolean | undefined
  /** Locks the outer shell to `100dvh` with an internal flex viewport for zero-outer-scroll workbenches. */
  fullHeight?: boolean | undefined
}

/** Standard outer shell for an EnterpriseOne Classic Page (Oracle JET Redwood warm stone canvas). */
export function PageShell(handle: Handle<PageShellProps>) {
  return () => {
    const {
      header,
      children,
      overlay,
      theme = 'light',
      dir,
      accessibilityMode,
      compact = false,
      fullHeight = false,
    } = handle.props
    return (
      <div
        dir={dir}
        class={theme === 'dark' ? 'oj-color-invert' : undefined}
        data-theme={theme}
        data-a11y={accessibilityMode ? 'true' : undefined}
        data-full-height={fullHeight ? 'true' : undefined}
        mix={[page, fullHeight ? pageFullHeight : undefined, ...THEME_SCOPES[theme]]}
      >
        {header}
        <main
          mix={[
            content,
            compact ? contentCompact : undefined,
            fullHeight ? contentFullHeight : undefined,
          ]}
        >
          {children}
        </main>
        {overlay}
      </div>
    )
  }
}

/** While a dark shell is on screen the page root is dark too, so the viewport scrollbar matches it. Print stays light. */
const darkRootScheme = css({ '@media screen': { ':root:has(&)': { colorScheme: 'dark' } } })
const THEME_SCOPES = {
  light: [],
  dark: [darkThemeScope, darkRootScheme],
  'high-contrast': [highContrastThemeScope],
} satisfies Record<ThemeMode, readonly unknown[]>

const headerShell = css({
  background: color.headerBg,
  color: color.headerText,
  '@media print': {
    background: lightColor.surface,
    color: lightColor.text,
    borderBottom: `1px solid ${lightColor.border}`,
  },
})

const redwoodStripe = css({
  height: '3px',
  background: `linear-gradient(90deg, ${tokens['palette.brand.120']} 0%, ${tokens['palette.brand.90']} 42%, ${color.headerAccent} 78%, ${tokens['palette.danger.100']} 100%)`,
})

const headerTitle = css({
  margin: 0,
  fontSize: typeScale.md,
  fontWeight: 700,
  lineHeight: 1.2,
  letterSpacing: '-0.01em',
  color: color.headerText,
})

const headerTitleCompact = css({
  fontSize: density.bodyFontSize,
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
})

const headerSub = css({
  margin: 0,
  fontSize: typeScale.sm,
  color: color.headerMuted,
})

/** Beside a compact title the subtitle takes all the shrinking, so the title is cut only once it is gone. */
const headerSubCompact = css({
  flex: '0 999999 auto',
  minWidth: 0,
  fontSize: typeScale.xs,
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  '@media (max-width: 900px)': { display: 'none' },
})

/** The detail keeps its full width beside a compact title, and hides where the compact subtitle does. */
const headerDetailCompact = css({
  flex: 'none',
  fontSize: typeScale.xs,
  whiteSpace: 'nowrap',
  '@media (max-width: 900px)': { display: 'none' },
})

const headerVersion = css({
  fontSize: typeScale.xs,
  color: color.headerMuted,
  opacity: 0.85,
  fontVariantNumeric: 'tabular-nums',
})

const page = css({
  minHeight: '100vh',
  background: color.page,
  color: color.text,
  fontFamily: font.family,
  fontSize: density.bodyFontSize,
  lineHeight: 1.45,
  WebkitFontSmoothing: 'antialiased',
  '& *, & *::before, & *::after': { boxSizing: 'border-box' },
})

const pageFullHeight = css({
  height: '100dvh',
  minHeight: '100dvh',
  display: 'flex',
  flexDirection: 'column',
  overflow: 'hidden',
  '@media print': { height: 'auto', overflow: 'visible' },
})

const content = css({
  padding: '24px',
  display: 'grid',
  gap: '16px',
  gridTemplateColumns: 'minmax(0, 1fr)',
  ...pageBounds,
  '@media (max-width: 1100px)': { padding: '14px 16px' },
})

const contentCompact = css({
  padding: '14px 20px 20px 24px',
  gap: '12px',
  '@media (max-width: 600px)': { padding: '14px 16px 20px' },
})

const contentFullHeight = css({
  width: '100%',
  maxWidth: '100%',
  flex: '1 1 auto',
  minHeight: 0,
  overflowY: 'auto',
  display: 'flex',
  flexDirection: 'column',
  padding: '10px 14px',
  gap: '10px',
  '@media (max-width: 1100px)': { padding: '6px 8px' },
  '@media print': { overflow: 'visible' },
})

const bar = css({
  padding: '9px 24px',
  display: 'flex',
  alignItems: 'center',
  gap: '8px 24px',
  flexWrap: 'wrap',
  ...pageBounds,
})

const barCompact = css({
  maxWidth: '100%',
  padding: '7px 14px',
  gap: '8px 14px',
  flexWrap: 'nowrap',
})

const brand = css({
  display: 'flex',
  alignItems: 'center',
  gap: '10px',
  flex: '1 1 auto',
  minWidth: 0,
})

// Stacked header, below 480px: the whole title on the first row, then the identity chip with the
// tools at the far edge. Each class follows the one it overrides, here and where it is mixed in.
const STACKED = '@media (max-width: 479px)'
const barStacked = css({ [STACKED]: { flexWrap: 'wrap' } })
const brandStacked = css({ [STACKED]: { flexBasis: '100%' } })

const brandLogo = css({
  display: 'grid',
  placeItems: 'center',
  width: '28px',
  height: '28px',
  borderRadius: '7px',
  background: darkTokens['core.bg.hover'],
  border: `1px solid ${darkTokens['core.neutral.secondary1']}`,
  '@media (forced-colors: active)': {
    forcedColorAdjust: 'none',
    border: '1px solid CanvasText',
    background: 'Canvas',
    color: 'CanvasText',
  },
})

const logo = css({
  display: 'grid',
  placeItems: 'center',
  width: '26px',
  height: '26px',
  borderRadius: '6px',
  background: `color-mix(in srgb, ${color.headerAccent} 14%, transparent)`,
  border: `1px solid color-mix(in srgb, ${color.headerAccent} 34%, transparent)`,
  color: color.headerAccent,
})

const headerTools = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  '@media print': { display: 'none' },
})
const headerToolsStacked = css({ [STACKED]: { order: 1, marginInlineStart: 'auto' } })
const headerToolBtn = css({
  appearance: 'none',
  margin: 0,
  width: '28px',
  height: '28px',
  padding: 0,
  borderRadius: '999px',
  border: `1px solid ${darkTokens['core.neutral.secondary1']}`,
  background: darkTokens['core.bg.hover'],
  color: color.headerText,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
  transition: 'background-color 120ms ease, border-color 120ms ease',
  '&:hover': {
    background: darkTokens['core.neutral.secondary1'],
    borderColor: color.headerAccent,
  },
  '&:focus-visible': { outline: `2px solid ${color.headerAccent}`, outlineOffset: '2px' },
  // Handheld widths: 44px touch targets, and printing gives way to the identity chip.
  '@media (max-width: 600px)': { width: '44px', height: '44px' },
  '@media (max-width: 479px)': { '&[data-tool="print"]': { display: 'none' } },
})
const userChip = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  height: '28px',
  padding: '0 11px',
  borderRadius: '999px',
  background: darkTokens['core.bg.hover'],
  border: `1px solid ${darkTokens['core.neutral.secondary1']}`,
  fontSize: typeScale.xs,
  color: color.headerMuted,
})

/** Compact `ENV · USER · ROLE` chip: one line the title shortens for, up to 60% of the bar; past that it ends in an ellipsis. */
const identityChipBase = {
  flex: '0 0 auto',
  maxWidth: '60%',
  height: '28px',
  padding: '0 11px',
  borderRadius: '999px',
  fontSize: typeScale.xs,
  fontWeight: 600,
  lineHeight: '26px',
  color: color.headerText,
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  fontVariantNumeric: 'tabular-nums',
} as const
const identityChip = css({
  ...identityChipBase,
  background: darkTokens['core.bg.hover'],
  border: `1px solid ${darkTokens['core.neutral.secondary1']}`,
})
const productionIdentityChip = css({
  ...identityChipBase,
  background: darkTokens['core.danger.secondary1'],
  border: `1px solid ${darkTokens['core.danger.1']}`,
})
