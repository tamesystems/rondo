import { css, on, type Handle, type RemixNode } from 'remix/component'

import {
  Button,
  color,
  darkTokens,
  Icon,
  lightColor,
  pageBounds,
  RondoMark,
  tokens,
  type ThemeMode,
  typeScale,
  zIndex,
} from '@tamesystems/rondo-ui'

import { darkTealAccent } from './dark-accent.ts'
import { GITHUB_REPO_URL } from './docs-catalog.ts'
import { isModifiedClick, STUDIO_IMPACT_HREF, type WebRoute } from './router.ts'

export interface SiteHeaderProps {
  readonly route: WebRoute
  readonly theme: ThemeMode
  readonly compact?: boolean | undefined
  readonly onNavigate: (href: string) => void
  readonly onToggleTheme: () => void
}

interface NavItem {
  readonly id: 'home' | 'docs' | 'studio'
  readonly label: string
  readonly href: string
  readonly active: boolean
}

function buildNavItems(route: WebRoute): readonly NavItem[] {
  return [
    { id: 'home', label: 'Overview', href: '/', active: route.kind === 'home' },
    { id: 'docs', label: 'Docs', href: '/docs', active: route.kind === 'docs' },
    { id: 'studio', label: 'Studio', href: STUDIO_IMPACT_HREF, active: route.kind === 'studio' },
  ]
}

function renderNavLink(item: NavItem, onNavigate: (href: string) => void): RemixNode {
  return (
    <a
      key={item.id}
      href={item.href}
      aria-current={item.active ? 'page' : undefined}
      mix={[
        navLink,
        item.active ? navLinkActive : undefined,
        on('click', (event) => {
          if (isModifiedClick(event)) {
            return
          }
          event.preventDefault()
          onNavigate(item.href)
        }),
      ]}
    >
      {item.label}
    </a>
  )
}

export function SiteHeader(handle: Handle<SiteHeaderProps>) {
  return () => {
    const { route, theme, compact = false, onNavigate, onToggleTheme } = handle.props
    const items = buildNavItems(route)
    const isDark = theme === 'dark'
    const inStudio = route.kind === 'studio'
    return (
      <header
        mix={[headerShell, compact ? undefined : headerSticky, isDark ? darkTealAccent : undefined]}
      >
        <div mix={[bar, compact ? barCompact : undefined]}>
          <a
            href="/"
            aria-label="Rondo home"
            mix={[
              brandLink,
              on('click', (event) => {
                if (isModifiedClick(event)) {
                  return
                }
                event.preventDefault()
                onNavigate('/')
              }),
            ]}
          >
            <span aria-hidden="true" mix={brandMarkBox}>
              <RondoMark size={18} tone="dark" />
            </span>
            <span mix={brandWord}>Rondo</span>
            {inStudio ? <span mix={brandSub}>Studio</span> : null}
          </a>

          <nav aria-label="Primary" mix={navList}>
            {items.map((item) => renderNavLink(item, onNavigate))}
          </nav>

          <div mix={tools}>
            <a
              href={GITHUB_REPO_URL}
              target="_blank"
              rel="noopener noreferrer"
              mix={repoLink}
              aria-label="Rondo on GitHub"
            >
              <Icon name="code" size={14} />
              <span mix={hideOnNarrow}>GitHub</span>
              <Icon name="external" size={12} />
            </a>
            <button
              type="button"
              aria-label={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
              aria-pressed={isDark}
              title={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
              mix={[themeBtn, on('click', onToggleTheme)]}
            >
              <Icon name={isDark ? 'sun' : 'moon'} size={14} />
            </button>
            {!inStudio ? (
              <span mix={[ctaWrap, isDark ? ctaOutlinedDark : ctaOutlined]}>
                <Button size="sm" variant="primary" onPress={() => onNavigate(STUDIO_IMPACT_HREF)}>
                  <Icon name="play" size={13} />
                  Open the sample Orchestration
                </Button>
              </span>
            ) : null}
          </div>
        </div>
        <div aria-hidden="true" mix={redwoodStripe} />
      </header>
    )
  }
}

const headerShell = css({
  background: color.headerBg,
  color: color.headerText,
  flexShrink: 0,
  '@media print': {
    background: lightColor.surface,
    color: lightColor.text,
    borderBottom: `1px solid ${lightColor.border}`,
  },
})

const headerSticky = css({
  position: 'sticky',
  top: 0,
  zIndex: zIndex.sticky,
})

const redwoodStripe = css({
  height: '3px',
  background: `linear-gradient(90deg, ${tokens['palette.brand.120']} 0%, ${tokens['palette.brand.90']} 42%, ${color.headerAccent} 78%, ${tokens['palette.danger.100']} 100%)`,
})

const PHONE = '@media (max-width: 720px)'

const bar = css({
  ...pageBounds,
  padding: '10px 24px',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '12px 24px',
  flexWrap: 'wrap',
  [PHONE]: {
    padding: '10px 16px',
    gap: '8px 12px',
  },
})

const barCompact = css({
  maxWidth: '100%',
  padding: '7px 14px',
  gap: '8px 16px',
})

const brandLink = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '10px',
  color: color.headerText,
  textDecoration: 'none',
  borderRadius: '6px',
  '&:focus-visible': { outline: `2px solid ${color.headerAccent}`, outlineOffset: '3px' },
})

const brandMarkBox = css({
  display: 'grid',
  placeItems: 'center',
  width: '28px',
  height: '28px',
  borderRadius: '7px',
  background: darkTokens['core.bg.hover'],
  border: `1px solid ${darkTokens['core.neutral.secondary1']}`,
})

const brandWord = css({
  fontSize: typeScale.md,
  fontWeight: 700,
  letterSpacing: '-0.03em',
  color: color.headerText,
})

const brandSub = css({
  fontSize: typeScale.sm,
  fontWeight: 400,
  color: color.headerMuted,
})

const navList = css({
  display: 'flex',
  alignItems: 'center',
  gap: '4px',
  flexWrap: 'wrap',
})

const navLink = css({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: '6px 11px',
  [PHONE]: { minWidth: '44px', minHeight: '44px' },
  '@media (max-width: 480px)': { paddingInline: '7px' },
  borderRadius: '6px',
  fontSize: typeScale.sm,
  fontWeight: 500,
  color: color.headerMuted,
  textDecoration: 'none',
  transition: 'background-color 120ms ease, color 120ms ease',
  '&:hover': {
    color: color.headerText,
    background: darkTokens['core.bg.hover'],
  },
  '&:focus-visible': { outline: `2px solid ${color.headerAccent}`, outlineOffset: '2px' },
})

const navLinkActive = css({
  color: color.headerLink,
  background: darkTokens['core.bg.hover'],
  fontWeight: 600,
})

const tools = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '8px',
  marginLeft: 'auto',
})

const repoLink = css({
  display: 'inline-flex',
  // Phones need one header row; the footer also links to GitHub.
  '@media (max-width: 480px)': { display: 'none' },
  alignItems: 'center',
  gap: '5px',
  padding: '5px 10px',
  borderRadius: '6px',
  fontSize: typeScale.xs,
  fontWeight: 600,
  color: color.headerMuted,
  textDecoration: 'none',
  '&:hover': {
    color: color.headerText,
    background: darkTokens['core.bg.hover'],
  },
  '&:focus-visible': { outline: `2px solid ${color.headerAccent}`, outlineOffset: '2px' },
})

const themeBtn = css({
  appearance: 'none',
  margin: 0,
  width: '30px',
  height: '30px',
  padding: 0,
  borderRadius: '999px',
  border: `1px solid ${darkTokens['core.neutral.secondary1']}`,
  background: darkTokens['core.bg.hover'],
  color: color.headerText,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
  [PHONE]: { width: '44px', height: '44px' },
  transition: 'background-color 120ms ease, border-color 120ms ease',
  '&:hover': {
    background: darkTokens['core.neutral.secondary1'],
    borderColor: color.headerAccent,
  },
  '&:focus-visible': { outline: `2px solid ${color.headerAccent}`, outlineOffset: '2px' },
})

const ctaWrap = css({
  '@media (max-width: 900px)': { display: 'none' },
})

// Light mode's action colour matches the header, so the button needs an edge to read as one.
// Each css() class has its own cascade layer, so only `!important` overrides what the button sets.
const ctaOutlined = css({ '& > button': { borderColor: `${color.headerMuted} !important` } })

// Dark mode's action colour is Bright Teal, so here it draws only the edge and the hover wash.
// That leaves the hero's button as the one filled call to action on a first screen.
const ctaOutlinedDark = css({
  '& > button': {
    background: 'transparent !important',
    borderColor: `${color.action} !important`,
    color: `${color.headerText} !important`,
    '&:hover': { background: `${darkTokens['core.bg.hover']} !important` },
  },
})

const hideOnNarrow = css({
  '@media (max-width: 520px)': { display: 'none' },
})
