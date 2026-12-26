import { css, on, type Handle, type RemixNode } from 'remix/component'

import {
  Banner,
  Button,
  card,
  color,
  density,
  Icon,
  pageBounds,
  requestRender,
  StateScreen,
  TextInput,
  typeScale,
  type ThemeMode,
} from '@tamesystems/rondo-ui'

import {
  DOC_ENTRIES,
  DOC_SECTIONS,
  findDocEntry,
  GITHUB_REPO_URL,
  type DocEntry,
} from './docs-catalog.ts'
import { parseMarkdown, type ParsedMarkdown, type TocHeading } from './markdown.ts'
import { MarkdownView } from './MarkdownView.tsx'
import { docHref, isModifiedClick, STUDIO_IMPACT_HREF } from './router.ts'

export interface DocsPageProps {
  readonly slug: string
  readonly theme: ThemeMode
  readonly onNavigate: (href: string) => void
}

const DOC_CACHE = new Map<string, ParsedMarkdown>()

const SANDBOX_COPY =
  'Map what a sample Orchestration touches and what breaks if you change it. The sandbox is offline, so nothing reaches a JD Edwards server.'

function filterEntries(query: string): readonly DocEntry[] {
  const needle = query.trim().toLowerCase()
  if (needle === '') {
    return DOC_ENTRIES
  }
  return DOC_ENTRIES.filter(
    (entry) =>
      entry.title.toLowerCase().includes(needle) ||
      entry.summary.toLowerCase().includes(needle) ||
      entry.slug.toLowerCase().includes(needle),
  )
}

function renderSidebar(options: {
  readonly activeSlug: string
  readonly filterQuery: string
  readonly onFilterChange: (next: string) => void
  readonly onNavigate: (href: string) => void
}): RemixNode {
  const visible = filterEntries(options.filterQuery)
  return (
    <aside aria-label="Documentation navigation" mix={sidebar}>
      <div mix={sidebarSticky}>
        <TextInput
          type="search"
          size="sm"
          ariaLabel="Filter documentation"
          placeholder="Filter docs…"
          value={options.filterQuery}
          onChange={options.onFilterChange}
        />
        <nav mix={navGroups}>
          {DOC_SECTIONS.map((section) => {
            const items = visible.filter((entry) => entry.section === section.id)
            if (items.length === 0) {
              return null
            }
            return (
              <div key={section.id} mix={navGroup}>
                <h2 mix={navGroupTitle}>{section.title}</h2>
                <ul mix={navList}>
                  {items.map((entry) => {
                    const active = entry.slug === options.activeSlug
                    const href = docHref(entry.slug)
                    return (
                      <li key={entry.slug}>
                        <a
                          href={href}
                          aria-current={active ? 'page' : undefined}
                          mix={[
                            sidebarLink,
                            active ? sidebarLinkActive : undefined,
                            on('click', (event) => {
                              if (isModifiedClick(event)) {
                                return
                              }
                              event.preventDefault()
                              options.onNavigate(href)
                            }),
                          ]}
                        >
                          {entry.title}
                        </a>
                      </li>
                    )
                  })}
                </ul>
              </div>
            )
          })}
          {visible.length === 0 ? (
            <p mix={emptyFilter}>No documentation pages match that filter.</p>
          ) : null}
        </nav>
      </div>
    </aside>
  )
}

function renderToc(toc: readonly TocHeading[], onNavigate: (href: string) => void): RemixNode {
  return (
    <aside aria-label="On this page" mix={tocRail}>
      <div mix={tocSticky}>
        {toc.length > 0 ? (
          <div mix={tocBlock}>
            <h2 mix={tocTitle}>On this page</h2>
            <ul mix={tocList}>
              {toc.slice(0, 24).map((heading) => (
                <li key={heading.id}>
                  <a
                    href={`#${heading.id}`}
                    mix={[tocLink, heading.level === 3 ? tocLinkNested : undefined]}
                  >
                    {heading.text}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <div mix={[card, tryCard]}>
          <strong mix={tryTitle}>Try it in your browser</strong>
          <p mix={tryCopy}>{SANDBOX_COPY}</p>
          <Button size="sm" variant="primary" onPress={() => onNavigate(STUDIO_IMPACT_HREF)}>
            Open the sample
          </Button>
        </div>
      </div>
    </aside>
  )
}

function renderPager(entry: DocEntry, onNavigate: (href: string) => void): RemixNode {
  const index = DOC_ENTRIES.findIndex((item) => item.slug === entry.slug)
  const prev = index > 0 ? DOC_ENTRIES[index - 1] : undefined
  const next = index >= 0 && index + 1 < DOC_ENTRIES.length ? DOC_ENTRIES[index + 1] : undefined
  return (
    <nav aria-label="Documentation pagination" mix={pagerRow}>
      {prev ? (
        <Button variant="secondary" onPress={() => onNavigate(docHref(prev.slug))}>
          <Icon name="chevronLeft" size={14} />
          {prev.title}
        </Button>
      ) : (
        <span />
      )}
      {next ? (
        <Button variant="secondary" onPress={() => onNavigate(docHref(next.slug))}>
          {next.title}
          <Icon name="chevronRight" size={14} />
        </Button>
      ) : null}
    </nav>
  )
}

function renderArticleHeader(entry: DocEntry, loading: boolean): RemixNode {
  const sectionTitle = DOC_SECTIONS.find((s) => s.id === entry.section)?.title ?? 'Docs'
  return (
    <div mix={docMetaBar}>
      <span mix={breadcrumb}>
        {sectionTitle} · <code mix={repoPathChip}>{entry.repoPath}</code>
      </span>
      <div mix={metaRight}>
        {loading ? <span mix={loadingTag}>Loading…</span> : null}
        <a
          href={`${GITHUB_REPO_URL}/blob/main/${entry.repoPath}`}
          target="_blank"
          rel="noopener noreferrer"
          mix={sourceLink}
        >
          View source
          <Icon name="external" size={12} />
        </a>
      </div>
    </div>
  )
}

export function DocsPage(handle: Handle<DocsPageProps>) {
  let filterQuery = ''
  let loadedSlug: string | undefined
  let activeSlugInFlight: string | undefined
  let parsed: ParsedMarkdown | undefined
  let loadError: string | undefined
  let loading = false

  const loadEntry = (entry: DocEntry) => {
    const cached = DOC_CACHE.get(entry.slug)
    if (cached !== undefined) {
      loadedSlug = entry.slug
      parsed = cached
      loadError = undefined
      loading = false
      return
    }
    if (activeSlugInFlight === entry.slug) {
      return
    }
    activeSlugInFlight = entry.slug
    loading = true
    loadError = undefined
    void entry
      .load()
      .then((raw) => {
        const result = parseMarkdown(raw)
        DOC_CACHE.set(entry.slug, result)
        if (handle.props.slug === entry.slug) {
          loadedSlug = entry.slug
          parsed = result
          loading = false
          activeSlugInFlight = undefined
          requestRender(handle)
        }
      })
      .catch((caught: unknown) => {
        if (handle.props.slug === entry.slug) {
          loadError = caught instanceof Error ? caught.message : String(caught)
          loading = false
          activeSlugInFlight = undefined
          requestRender(handle)
        }
      })
  }

  return () => {
    const { slug, theme, onNavigate } = handle.props
    const entry = findDocEntry(slug)
    if (entry === undefined) {
      return (
        <div mix={notFoundWrap}>
          <StateScreen
            icon="file"
            tone="warning"
            title="Documentation page not found"
            message={`No guide exists at /docs/${slug}. Pick a guide from the documentation overview.`}
            actions={
              <Button variant="primary" onPress={() => onNavigate('/docs')}>
                Open Documentation Home
              </Button>
            }
          />
        </div>
      )
    }
    if (loadedSlug !== entry.slug) {
      handle.queueTask(() => {
        loadEntry(entry)
      })
    }
    const displayDoc = loadedSlug === entry.slug ? parsed : (DOC_CACHE.get(entry.slug) ?? parsed)
    return (
      <div mix={docsLayout}>
        {renderSidebar({
          activeSlug: entry.slug,
          filterQuery,
          onFilterChange: (next) => {
            filterQuery = next
            requestRender(handle)
          },
          onNavigate,
        })}
        <article mix={[card, articleCard]} aria-busy={loading ? 'true' : undefined}>
          {renderArticleHeader(entry, loading)}
          {loadError !== undefined ? (
            <Banner
              tone="danger"
              headline="Could not load documentation page"
              guidance={loadError}
            />
          ) : null}
          {displayDoc !== undefined ? (
            <MarkdownView
              blocks={displayDoc.blocks}
              repoPath={entry.repoPath}
              theme={theme}
              onNavigate={onNavigate}
            />
          ) : (
            <p mix={loadingState}>Loading {entry.title}…</p>
          )}
          {renderPager(entry, onNavigate)}
        </article>
        {renderToc(displayDoc?.toc ?? [], onNavigate)}
      </div>
    )
  }
}

const docsLayout = css({
  ...pageBounds,
  width: '100%',
  padding: '24px',
  display: 'grid',
  gap: '24px',
  gridTemplateColumns: '250px minmax(0, 1fr) 250px',
  alignItems: 'start',
  '@media (max-width: 1180px)': {
    gridTemplateColumns: '230px minmax(0, 1fr)',
  },
  '@media (max-width: 820px)': {
    gridTemplateColumns: 'minmax(0, 1fr)',
    padding: '16px',
  },
})

const sidebar = css({
  minWidth: 0,
})

const sidebarSticky = css({
  position: 'sticky',
  top: '72px',
  maxHeight: 'calc(100vh - 96px)',
  overflowY: 'auto',
  display: 'grid',
  gap: '16px',
  paddingRight: '4px',
  '@media (max-width: 820px)': {
    position: 'static',
    maxHeight: 'none',
  },
})

const navGroups = css({
  display: 'grid',
  gap: '16px',
})

const navGroup = css({
  display: 'grid',
  gap: '6px',
})

const navGroupTitle = css({
  margin: 0,
  padding: '0 8px',
  fontSize: typeScale.xs,
  fontWeight: 700,
  textTransform: 'uppercase',
  letterSpacing: '0.05em',
  color: color.textSecondary,
})

const navList = css({
  margin: 0,
  padding: 0,
  listStyle: 'none',
  display: 'grid',
  gap: '2px',
})

const sidebarLink = css({
  display: 'block',
  padding: '6px 10px',
  borderRadius: '6px',
  fontSize: typeScale.sm,
  color: color.text,
  textDecoration: 'none',
  transition: 'background-color 120ms ease, color 120ms ease',
  '&:hover': {
    background: color.surfaceSubtle,
    color: color.brandHover,
  },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '2px' },
})

const sidebarLinkActive = css({
  background: color.brandTint,
  color: color.brandHover,
  fontWeight: 600,
})

const emptyFilter = css({
  margin: 0,
  padding: '8px',
  fontSize: typeScale.sm,
  color: color.textSecondary,
})

const articleCard = css({
  padding: '28px 32px',
  display: 'grid',
  gap: '20px',
  minWidth: 0,
  '@media (max-width: 720px)': {
    padding: '20px 18px',
  },
})

const docMetaBar = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '12px',
  flexWrap: 'wrap',
  paddingBottom: '12px',
  borderBottom: `1px solid ${color.border}`,
})

const breadcrumb = css({
  fontSize: typeScale.xs,
  color: color.textSecondary,
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  flexWrap: 'wrap',
})

const repoPathChip = css({
  fontSize: typeScale.xs,
  padding: '1px 6px',
  borderRadius: '4px',
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
  color: color.text,
})

const metaRight = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '12px',
})

const loadingTag = css({
  fontSize: typeScale.xs,
  color: color.brand,
  fontWeight: 600,
})

const sourceLink = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  fontSize: typeScale.xs,
  fontWeight: 600,
  color: color.brand,
  textDecoration: 'none',
  '&:hover': { textDecoration: 'underline' },
})

const loadingState = css({
  margin: 0,
  padding: '24px 0',
  color: color.textSecondary,
  fontSize: typeScale.md,
})

const pagerRow = css({
  marginTop: '12px',
  paddingTop: '16px',
  borderTop: `1px solid ${color.border}`,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '12px',
  flexWrap: 'wrap',
})

const tocRail = css({
  '@media (max-width: 1180px)': { display: 'none' },
})

const tocSticky = css({
  position: 'sticky',
  top: '72px',
  maxHeight: 'calc(100vh - 96px)',
  overflowX: 'hidden',
  overflowY: 'auto',
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: '18px',
})

const tocBlock = css({
  display: 'grid',
  gap: '8px',
})

const tocTitle = css({
  margin: 0,
  fontSize: typeScale.xs,
  fontWeight: 700,
  textTransform: 'uppercase',
  letterSpacing: '0.05em',
  color: color.textSecondary,
})

const tocList = css({
  margin: 0,
  padding: 0,
  listStyle: 'none',
  display: 'grid',
  gap: '4px',
  borderLeft: `1px solid ${color.border}`,
  paddingLeft: '10px',
})

const tocLink = css({
  display: 'block',
  fontSize: typeScale.xs,
  lineHeight: 1.4,
  color: color.textSecondary,
  textDecoration: 'none',
  padding: '2px 0',
  '&:hover': { color: color.brand },
})

const tocLinkNested = css({
  paddingLeft: '10px',
})

const tryCard = css({
  padding: '16px',
  display: 'grid',
  gap: '8px',
  background: color.surfaceSubtle,
  borderRadius: density.radiusCard,
})

const tryTitle = css({
  fontSize: typeScale.sm,
  color: color.text,
})

const tryCopy = css({
  margin: 0,
  fontSize: typeScale.xs,
  lineHeight: 1.5,
  color: color.textSecondary,
})

const notFoundWrap = css({
  ...pageBounds,
  padding: '48px 24px',
})
