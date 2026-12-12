import { css, on, type Handle, type RemixNode } from 'remix/component'

import { ActionLink } from './Button.tsx'
import { Icon, RondoMark, type IconName } from './icons.tsx'
import { color, darkThemeScope, font, pageBounds, type ThemeMode } from './styles.ts'
import { tokens } from './tokens.ts'

export interface PageHeaderLink {
  readonly label: string
  readonly href: string
}

export interface PageHeaderUser {
  readonly userId: string
  readonly environment?: string | undefined
}

export interface PageHeaderProps {
  title: string
  subtitle?: string | undefined
  version?: string | undefined
  icon?: IconName | undefined
  links?: readonly PageHeaderLink[] | undefined
  user?: PageHeaderUser | undefined
  theme?: ThemeMode | undefined
  onToggleTheme?: (() => void) | undefined
  onPrint?: (() => void) | undefined
}

function renderHeaderTools(
  theme: ThemeMode,
  onToggleTheme?: () => void,
  onPrint?: () => void,
): RemixNode {
  if (!onPrint && !onToggleTheme) {
    return null
  }
  const isDark = theme === 'dark'
  return (
    <div mix={headerTools}>
      {onPrint ? (
        <button
          type="button"
          aria-label="Print or save as PDF"
          title="Print or save as PDF"
          mix={[headerToolBtn, on('click', onPrint)]}
        >
          <Icon name="printer" size={14} />
        </button>
      ) : null}
      {onToggleTheme ? (
        <button
          type="button"
          aria-label={
            isDark ? 'Switch to Oracle Redwood Light theme' : 'Switch to Oracle Redwood Dark theme'
          }
          aria-pressed={isDark}
          title={isDark ? 'Switch to Light mode' : 'Switch to Redwood Dark mode'}
          mix={[headerToolBtn, on('click', onToggleTheme)]}
        >
          <Icon name={isDark ? 'sun' : 'moon'} size={14} />
        </button>
      ) : null}
    </div>
  )
}

/** Standard Oracle JET Redwood EnterpriseOne Classic Page global header bar (.oj-color-invert). */
export function PageHeader(handle: Handle<PageHeaderProps>) {
  return () => {
    const {
      title,
      subtitle,
      version,
      icon,
      links = [],
      user,
      theme = 'light',
      onToggleTheme,
      onPrint,
    } = handle.props
    return (
      <header mix={headerShell}>
        <div mix={bar}>
          <div mix={css({ display: 'flex', alignItems: 'center', gap: '10px', flex: '1 1 auto' })}>
            <span aria-hidden="true" mix={icon ? logo : brandLogo}>
              {icon ? (
                <Icon name={icon} size={14} color={color.headerAccent} />
              ) : (
                <RondoMark size={18} tone="dark" />
              )}
            </span>
            <div
              mix={css({ display: 'flex', alignItems: 'baseline', gap: '10px', flexWrap: 'wrap' })}
            >
              <h1 mix={headerTitle}>{title}</h1>
              {subtitle ? <p mix={headerSub}>{subtitle}</p> : null}
              {version ? <span mix={headerVersion}>Version {version}</span> : null}
            </div>
          </div>
          {links.length > 0 ? (
            <nav aria-label="Help" mix={css({ display: 'flex', gap: '16px', fontSize: '13px' })}>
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
          {renderHeaderTools(theme, onToggleTheme, onPrint)}
          {user ? (
            <span mix={userChip}>
              Signed in as{' '}
              <strong mix={css({ color: color.headerText, fontWeight: 600 })}>{user.userId}</strong>
              {user.environment ? ` · ${user.environment}` : ''}
            </span>
          ) : null}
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
}

/** Standard outer shell for an EnterpriseOne Classic Page (Oracle JET Redwood warm stone canvas). */
export function PageShell(handle: Handle<PageShellProps>) {
  return () => {
    const { header, children, overlay, theme = 'light', dir, accessibilityMode } = handle.props
    return (
      <div
        dir={dir}
        class={theme === 'dark' ? 'oj-color-invert' : undefined}
        data-theme={theme}
        data-a11y={accessibilityMode ? 'true' : undefined}
        mix={[page, theme === 'dark' ? darkThemeScope : undefined]}
      >
        {header}
        <main mix={content}>{children}</main>
        {overlay}
      </div>
    )
  }
}

const headerShell = css({
  background: color.headerBg,
  color: color.headerText,
  '@media print': {
    background: '#ffffff',
    color: '#161513',
    borderBottom: '1px solid #d4cfca',
  },
})

const redwoodStripe = css({
  height: '3px',
  background: `linear-gradient(90deg, ${tokens['palette.brand.120']} 0%, ${tokens['palette.brand.90']} 42%, ${color.headerAccent} 78%, ${tokens['palette.danger.100']} 100%)`,
})

const headerTitle = css({
  margin: 0,
  fontSize: '16px',
  fontWeight: 700,
  lineHeight: 1.2,
  letterSpacing: '-0.01em',
  color: color.headerText,
})

const headerSub = css({
  margin: 0,
  fontSize: '13px',
  color: color.headerMuted,
})

const headerVersion = css({
  fontSize: '12px',
  color: color.headerMuted,
  opacity: 0.85,
  fontVariantNumeric: 'tabular-nums',
})

const page = css({
  minHeight: '100vh',
  background: color.page,
  color: color.text,
  fontFamily: font.family,
  fontSize: '14px',
  lineHeight: 1.45,
  WebkitFontSmoothing: 'antialiased',
  '& *, & *::before, & *::after': { boxSizing: 'border-box' },
})

const content = css({
  padding: '24px',
  display: 'grid',
  gap: '16px',
  gridTemplateColumns: 'minmax(0, 1fr)',
  ...pageBounds,
})

const bar = css({
  padding: '9px 24px',
  display: 'flex',
  alignItems: 'center',
  gap: '8px 24px',
  flexWrap: 'wrap',
  ...pageBounds,
})

const brandLogo = css({
  display: 'grid',
  placeItems: 'center',
  width: '28px',
  height: '28px',
  borderRadius: '7px',
  background: 'rgb(255 255 255 / 0.08)',
  border: '1px solid rgb(255 255 255 / 0.14)',
})

const logo = css({
  display: 'grid',
  placeItems: 'center',
  width: '26px',
  height: '26px',
  borderRadius: '6px',
  background: 'rgb(240 204 113 / 0.14)',
  border: '1px solid rgb(240 204 113 / 0.34)',
  color: color.headerAccent,
})

const headerTools = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  '@media print': { display: 'none' },
})
const headerToolBtn = css({
  appearance: 'none',
  margin: 0,
  width: '28px',
  height: '28px',
  padding: 0,
  borderRadius: '999px',
  border: '1px solid rgb(255 255 255 / 0.18)',
  background: 'rgb(255 255 255 / 0.08)',
  color: color.headerText,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
  transition: 'background-color 120ms ease, border-color 120ms ease',
  '&:hover': {
    background: 'rgb(255 255 255 / 0.18)',
    borderColor: color.headerAccent,
  },
  '&:focus-visible': { outline: `2px solid ${color.headerAccent}`, outlineOffset: '2px' },
})
const userChip = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  height: '28px',
  padding: '0 11px',
  borderRadius: '999px',
  background: 'rgb(255 255 255 / 0.09)',
  border: '1px solid rgb(255 255 255 / 0.15)',
  fontSize: '12px',
  color: color.headerMuted,
})
