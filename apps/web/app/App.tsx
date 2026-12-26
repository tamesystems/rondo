import { css, type Handle, type RemixNode } from 'remix/component'

import type { WorkbenchMode } from '@tamesystems/rondo-studio/workbench'
import {
  Button,
  color,
  darkThemeScope,
  density,
  font,
  pageBounds,
  readSavedTheme,
  requestRender,
  saveTheme,
  StateScreen,
  type ThemeMode,
} from '@tamesystems/rondo-ui'

import { darkTealAccent } from './dark-accent.ts'
import { findDocEntry } from './docs-catalog.ts'
import type { DocsPageProps } from './DocsPage.tsx'
import { HomePage } from './HomePage.tsx'
import { parseRoute, STUDIO_IMPACT_HREF, studioHref, type WebRoute } from './router.ts'
import { SiteHeader } from './SiteHeader.tsx'
import { StudioPage } from './StudioPage.tsx'

type DocsComponent = (handle: Handle<DocsPageProps>) => () => RemixNode
let cachedDocsPage: DocsComponent | undefined

function LazyDocsPage(handle: Handle<DocsPageProps>) {
  let docsPage: DocsComponent | undefined = cachedDocsPage
  let loadError: string | undefined
  let loading = docsPage === undefined

  const loadDocs = () => {
    if (docsPage !== undefined) {
      return
    }
    loading = true
    loadError = undefined
    void import('./DocsPage.tsx')
      .then((mod) => {
        cachedDocsPage = mod.DocsPage
        docsPage = mod.DocsPage
        loading = false
        requestRender(handle)
      })
      .catch((caught: unknown) => {
        loadError = caught instanceof Error ? caught.message : String(caught)
        loading = false
        requestRender(handle)
      })
  }

  if (docsPage === undefined) {
    handle.queueTask(() => {
      loadDocs()
    })
  }

  return () => {
    if (docsPage !== undefined) {
      const LoadedDocs = docsPage
      return <LoadedDocs {...handle.props} />
    }
    return (
      <div aria-busy={loading ? 'true' : undefined} mix={notFoundBounds}>
        {loadError !== undefined ? (
          <StateScreen
            icon="alert"
            tone="danger"
            title="Could not load documentation"
            message={loadError}
            actions={
              <Button variant="primary" onPress={loadDocs}>
                Retry Loading Docs
              </Button>
            }
          />
        ) : (
          <StateScreen
            icon="loader"
            tone="neutral"
            title="Loading documentation…"
            message="Preparing Rondo guides and architecture references."
          />
        )}
      </div>
    )
  }
}

export interface RondoWebAppProps {
  readonly initialHref?: string | undefined
}

function readBrowserRoute(): WebRoute {
  if (typeof window === 'undefined') {
    return { kind: 'home' }
  }
  const route = parseRoute(window.location.pathname, window.location.search)
  // The workbench reads its Orchestrations tab from the address, so a bare Studio URL is spelled out.
  if (route.kind === 'studio' && window.location.search === '') {
    window.history.replaceState(null, '', STUDIO_IMPACT_HREF)
  }
  return route
}

function parseHref(href: string): { pathname: string; search: string; hash: string } {
  const url = new URL(href, 'https://rondo.local')
  return { pathname: url.pathname, search: url.search, hash: url.hash }
}

function titleForRoute(route: WebRoute): string {
  switch (route.kind) {
    case 'home':
      return 'Rondo: The open app and Orchestrator studio for JD Edwards'
    case 'docs': {
      const entry = findDocEntry(route.slug)
      return entry ? `${entry.title} · Rondo Docs` : 'Documentation · Rondo'
    }
    case 'studio':
      return route.mode === 'orchestrator'
        ? 'Orchestrator Workbench · Rondo Studio'
        : 'Rondo Studio — Live Browser Sandbox'
    case 'not-found':
      return 'Page not found · Rondo'
  }
}

function syncDocumentTitle(route: WebRoute): void {
  if (typeof document !== 'undefined') {
    document.title = titleForRoute(route)
  }
}

function scrollAfterNavigation(hash: string): void {
  if (typeof window === 'undefined') {
    return
  }
  if (hash !== '') {
    const id = decodeURIComponent(hash.slice(1))
    const target = document.getElementById(id)
    if (target !== null) {
      target.scrollIntoView()
      return
    }
  }
  window.scrollTo({ top: 0 })
}

export function RondoWebApp(handle: Handle<RondoWebAppProps>) {
  let theme: ThemeMode = readSavedTheme()
  let route: WebRoute =
    handle.props.initialHref !== undefined
      ? (() => {
          const parsed = parseHref(handle.props.initialHref)
          return parseRoute(parsed.pathname, parsed.search)
        })()
      : readBrowserRoute()

  syncDocumentTitle(route)

  const navigate = (href: string) => {
    const parsed = parseHref(href)
    if (typeof window !== 'undefined' && handle.props.initialHref === undefined) {
      const nextUrl = `${parsed.pathname}${parsed.search}${parsed.hash}`
      if (
        `${window.location.pathname}${window.location.search}${window.location.hash}` !== nextUrl
      ) {
        window.history.pushState(null, '', nextUrl)
      }
    }
    route = parseRoute(parsed.pathname, parsed.search)
    syncDocumentTitle(route)
    requestRender(handle)
    scrollAfterNavigation(parsed.hash)
  }

  const toggleTheme = () => {
    theme = theme === 'dark' ? 'light' : 'dark'
    saveTheme(theme)
    requestRender(handle)
  }

  if (typeof window !== 'undefined' && handle.props.initialHref === undefined) {
    const onPopState = () => {
      route = readBrowserRoute()
      syncDocumentTitle(route)
      requestRender(handle)
    }
    window.addEventListener('popstate', onPopState)
    handle.signal.addEventListener(
      'abort',
      () => window.removeEventListener('popstate', onPopState),
      {
        once: true,
      },
    )
  }

  const syncStudioMode = (mode: WorkbenchMode) => {
    if (route.kind !== 'studio') {
      return
    }
    const nextHref = studioHref({ mode, preview: route.preview, stack: route.stack })
    if (typeof window !== 'undefined' && handle.props.initialHref === undefined) {
      window.history.replaceState(null, '', nextHref)
    }
    route = { ...route, mode, tab: undefined }
    syncDocumentTitle(route)
    requestRender(handle)
  }

  return () => {
    const header: RemixNode = (
      <SiteHeader
        route={route}
        theme={theme}
        compact={route.kind === 'studio'}
        onNavigate={navigate}
        onToggleTheme={toggleTheme}
      />
    )

    if (route.kind === 'studio') {
      return (
        <StudioPage
          header={header}
          theme={theme}
          mode={route.mode}
          preview={route.preview}
          stack={route.stack}
          onModeChange={syncStudioMode}
          onToggleTheme={toggleTheme}
          onNavigate={navigate}
        />
      )
    }

    return (
      <div
        class={theme === 'dark' ? 'oj-color-invert' : undefined}
        data-theme={theme}
        mix={[siteShell, theme === 'dark' ? darkThemeScope : undefined]}
      >
        {header}
        <main mix={[siteMain, theme === 'dark' ? darkTealAccent : undefined]}>
          {route.kind === 'home' ? <HomePage onNavigate={navigate} /> : null}
          {route.kind === 'docs' ? (
            <LazyDocsPage slug={route.slug} theme={theme} onNavigate={navigate} />
          ) : null}
          {route.kind === 'not-found' ? (
            <div mix={notFoundBounds}>
              <StateScreen
                icon="alert"
                tone="warning"
                title="Page not found"
                message={`No page exists at ${route.path}. Visit the Rondo overview, documentation, or interactive sandbox.`}
                actions={
                  <>
                    <Button variant="primary" onPress={() => navigate('/')}>
                      Go to Overview
                    </Button>
                    <Button variant="secondary" onPress={() => navigate('/docs')}>
                      Open Docs
                    </Button>
                    <Button variant="secondary" onPress={() => navigate(STUDIO_IMPACT_HREF)}>
                      Explore Interactive Sandbox
                    </Button>
                  </>
                }
              />
            </div>
          ) : null}
        </main>
      </div>
    )
  }
}

const siteShell = css({
  minHeight: '100vh',
  display: 'flex',
  flexDirection: 'column',
  background: color.page,
  color: color.text,
  fontFamily: font.family,
  fontSize: density.bodyFontSize,
  lineHeight: 1.5,
  WebkitFontSmoothing: 'antialiased',
  '& *, & *::before, & *::after': { boxSizing: 'border-box' },
})

const siteMain = css({
  flex: '1 1 auto',
  minWidth: 0,
})

const notFoundBounds = css({
  ...pageBounds,
  padding: '48px 24px',
})
