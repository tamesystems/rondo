// @vitest-environment happy-dom

import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { RondoWebApp } from './App.tsx'
import { DOC_ENTRIES, DOC_SECTIONS } from './docs-catalog.ts'
import { DocsPage } from './DocsPage.tsx'
import { HomePage } from './HomePage.tsx'
import { STUDIO_IMPACT_HREF } from './router.ts'
import { SiteHeader } from './SiteHeader.tsx'

// happy-dom can't parse `@layer` rules Remix inserts for `css()`; styles aren't under test here.
// oxlint-disable-next-line typescript/unbound-method -- re-bound below with .call(this)
const insertRule = CSSStyleSheet.prototype.insertRule
CSSStyleSheet.prototype.insertRule = function (this: CSSStyleSheet, rule: string, index?: number) {
  try {
    return insertRule.call(this, rule, index)
  } catch {
    return 0
  }
}

/** Words of homepage prose outside the pictures. Raise it only with a reason to say more. */
const PROSE_BUDGET = 450

async function flushUi(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 60))
}

function mount(node: RemixNode): {
  readonly host: HTMLDivElement
  readonly root: ReturnType<typeof createRoot>
} {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  root.render(node)
  root.flush()
  return { host, root }
}

function wordCount(text: string | null): number {
  return (text ?? '').trim().split(/\s+/).length
}

function selectedTab(host: HTMLElement, label: string): Element | undefined {
  return [...host.querySelectorAll('button[role="tab"]')].find(
    (el) => el.textContent?.trim() === label && el.getAttribute('aria-selected') === 'true',
  )
}

/** What each Sales Safari worldview segment must be able to check on the homepage. */
const SEGMENT_PROOF: Readonly<Record<string, readonly string[]>> = {
  'inherited-system detective': [
    'All 19 UDO families',
    'Past the P980011 gaps',
    'No F9524840 blob parsing',
    'P4113, F4111, R* reports, and B* business functions',
    'Semantic DV-vs-PY diffs',
  ],
  'production-grade builder': [
    'All 19 families round-trip in the Tools 9.2.26.2 wire format',
    'Semantic Git diffs',
    'Contract test suites',
    'PY and PD write guards',
    'HTTP 200 / jde__status: SUCCESS',
  ],
  'keep JDE clean lead': [
    'Live operational views and exception queues.',
    'Clean Excel exports',
    'Display decimals applied',
    'Live UDC labels',
    '1-click actions',
    'Inline UBE PDFs',
  ],
  'heavy-footprint escapee': [
    '4-inch scanners, offline SQLite',
    'Zebra ZPL over port 9100',
    'Labels print only after JD Edwards confirms',
    'F00165 Media Object photos',
    'F4111 stays clean',
    'Ignition 8.3 Perspective.',
    'Local Gateway SQLite',
    'OPC-UA tag-quality gates',
  ],
  'skeptical guardian': [
    'F00950 and F00950W still decide',
    'OMW Web (P98220W, P98220U), DV → PY → PD',
    'Mode B: one immutable Classic Page .zip',
    'No extra server.',
  ],
}

/** Vendor-speak the Sales Safari never heard from a practitioner, plus contributor-only wording. */
const FORBIDDEN_WORDING = [
  'zero-mod',
  'micro-frontend',
  'BI dashboard',
  'new JDE report',
  'governance fabric',
  'citizen-developer',
  'No more exporting to Excel',
  'gentle slope',
  'LTL fuzzing',
  'E1Stacks',
  'Oracle Redwood',
  'Live Studio',
]

describe('RondoWebApp', () => {
  afterEach(() => {
    document.body.innerHTML = ''
    localStorage.clear()
  })

  it('renders the marketing homepage and navigates into docs', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    root.render(<RondoWebApp initialHref="/" />)
    root.flush()

    expect(host.textContent).toContain('Understand every JD Edwards Orchestration you own.')
    expect(host.textContent).toContain('Open the sample Orchestration')
    expect(host.textContent).not.toContain('XState')

    const docsLink = [...host.querySelectorAll('a')].find(
      (el) => el.getAttribute('href') === '/docs',
    )
    expect(docsLink).toBeDefined()
    docsLink!.click()
    await flushUi()

    expect(host.textContent).toContain('Start by understanding')
    expect(host.textContent).toContain('README.md')
    root.dispose()
  })

  it('lets a buyer self-qualify from the hero', () => {
    const { host, root } = mount(<RondoWebApp initialHref="/" />)
    const hero = host.querySelector('section')?.textContent ?? ''
    expect(hero).toContain('Start read-only in minutes across all 19 Orchestrator UDO families.')
    expect(hero).toContain(
      'E1 Classic Pages, live exception queues, Zebra and Honeywell scanner apps, and Ignition HMIs',
    )
    expect(hero).toContain(
      'no extra servers, no custom base code, and no blind retries that double-post',
    )
    expect(hero).toContain(
      'JD Edwards EnterpriseOne 9.2 · Tools 9.2.6+ · AIS and Orchestrator active · MIT open source',
    )
    root.dispose()
  })

  it('backs every worldview segment with proof a JD Edwards team can check', () => {
    const { host, root } = mount(<RondoWebApp initialHref="/" />)
    const text = host.textContent ?? ''
    for (const [segment, proofs] of Object.entries(SEGMENT_PROOF)) {
      for (const proof of proofs) {
        expect(text, segment).toContain(proof)
      }
    }
    root.dispose()
  })

  it('keeps vendor jargon and contributor-only wording off the public pages', () => {
    const home = mount(<RondoWebApp initialHref="/" />)
    const missing = mount(<RondoWebApp initialHref="/missing-page" />)
    const docs = mount(<DocsPage slug="overview" onNavigate={() => {}} />)
    const publicCopy = [
      home.host.innerHTML,
      missing.host.innerHTML,
      docs.host.querySelector('[aria-label="Documentation navigation"]')?.textContent,
      docs.host.querySelector('[aria-label="On this page"]')?.textContent,
      ...DOC_SECTIONS.map((section) => section.title),
      ...DOC_ENTRIES.flatMap((entry) => [entry.title, entry.summary]),
    ]
      .join('\n')
      .toLowerCase()
    expect(publicCopy).toContain('explore interactive sandbox')
    for (const wording of FORBIDDEN_WORDING) {
      expect(publicCopy, wording).not.toContain(wording.toLowerCase())
    }
    for (const view of [home, missing, docs]) {
      view.root.dispose()
    }
  })

  it('sends every public Studio entry point to the Orchestration impact map', () => {
    const onNavigate = vi.fn<(href: string) => void>()
    const views = [
      mount(
        <SiteHeader
          route={{ kind: 'home' }}
          theme="light"
          onNavigate={onNavigate}
          onToggleTheme={() => {}}
        />,
      ),
      mount(<HomePage onNavigate={onNavigate} />),
      mount(<DocsPage slug="overview" onNavigate={onNavigate} />),
    ]
    const entryPoints = [...document.querySelectorAll<HTMLElement>('a, button')].filter(
      (el) =>
        el.getAttribute('href')?.startsWith('/studio') === true ||
        (el.tagName === 'BUTTON' && /Studio|Sandbox|sample Orchestration/.test(el.textContent)),
    )
    expect(entryPoints.map((el) => el.textContent.trim())).toEqual([
      'Studio',
      'Open Studio',
      'Open the sample Orchestration',
      'Open the sample Orchestration',
      'Studio',
      'Explore Interactive Sandbox',
    ])
    for (const entryPoint of entryPoints) {
      onNavigate.mockClear()
      entryPoint.click()
      expect(onNavigate.mock.calls).toEqual([[STUDIO_IMPACT_HREF]])
    }
    expect(STUDIO_IMPACT_HREF).toBe('/studio?mode=orchestrator&tab=impact')
    for (const view of views) {
      view.root.dispose()
    }
  })

  it('labels the theme switch by what it does', () => {
    const { host, root } = mount(<RondoWebApp initialHref="/" />)
    const themeSwitch = (): HTMLButtonElement | null => host.querySelector('button[aria-pressed]')
    expect(themeSwitch()?.getAttribute('aria-label')).toBe('Switch to dark theme')
    expect(themeSwitch()?.title).toBe('Switch to dark theme')
    themeSwitch()?.click()
    root.flush()
    expect(host.firstElementChild?.getAttribute('data-theme')).toBe('dark')
    expect(themeSwitch()?.getAttribute('aria-label')).toBe('Switch to light theme')
    expect(themeSwitch()?.getAttribute('aria-pressed')).toBe('true')
    root.dispose()
  })

  it('gives every homepage product picture a text alternative and keeps the prose scannable', () => {
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    root.render(<RondoWebApp initialHref="/" />)
    root.flush()

    const pictures = [...host.querySelectorAll('[role="img"][aria-label]')].filter(
      (el) => el.tagName !== 'svg',
    )
    expect(pictures).toHaveLength(6)
    for (const picture of pictures) {
      expect(picture.getAttribute('aria-label')).not.toBe('')
      expect(picture.querySelector('a, button, input')).toBeNull()
    }

    const prose = [...host.querySelectorAll('section')].map((section) => {
      const copy = section.cloneNode(true) as HTMLElement
      for (const picture of copy.querySelectorAll('[role="img"]')) {
        picture.remove()
      }
      return [...copy.querySelectorAll('h1, h2, h3, p, li, figcaption, button')]
        .map((el) => el.textContent)
        .join(' ')
    })
    // Proof points are terse checkable facts, never paragraphs: a hard cap per point and per page.
    expect(wordCount(prose.join(' '))).toBeLessThanOrEqual(PROSE_BUDGET)
    const points = [...host.querySelectorAll('section li')]
    expect(points.length).toBeGreaterThanOrEqual(20)
    for (const point of points) {
      expect(wordCount(point.textContent), point.textContent).toBeLessThanOrEqual(16)
    }
    root.dispose()
  })

  it('renders Mermaid code blocks as Pele SVGs in documentation pages', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    root.render(<RondoWebApp initialHref="/docs/tao-of-jde" />)
    root.flush()

    await vi.waitFor(
      () => {
        const svgs = host.querySelectorAll('[data-mermaid-diagram="true"] svg')
        expect(svgs.length).toBeGreaterThan(0)
      },
      { timeout: 5_000 },
    )
    root.dispose()
  })

  it('boots /studio directly into the offline EnterpriseOne sandbox', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    root.render(<RondoWebApp initialHref="/studio" />)
    root.flush()
    await flushUi()

    // Studio loads lazily and boots directly into the offline sandbox without the standalone gate.
    await vi.waitFor(
      () => {
        expect(host.textContent).toContain('Sales Order Hold Release')
      },
      { timeout: 15_000 },
    )
    expect(host.textContent).not.toContain('Rondo Studio (Standalone)')

    // A bare /studio URL still opens Run mode. The header's Studio link is a public entry point,
    // so it moves the workbench to Orchestrations.
    expect(selectedTab(host, 'Run')).toBeDefined()
    expect(host.querySelector('a[href="/studio"]')).toBeNull()
    const studioLink = host.querySelector<HTMLAnchorElement>(`a[href="${STUDIO_IMPACT_HREF}"]`)
    expect(studioLink?.textContent).toBe('Studio')
    studioLink?.click()
    await flushUi()

    await vi.waitFor(() => expect(selectedTab(host, 'Orchestrations')).toBeDefined(), {
      timeout: 5_000,
    })
    expect(document.title).toBe('Orchestrator Workbench · Rondo Studio')
    root.dispose()
  }, 25_000)

  it('opens the Orchestrations workbench from the not-found page', async () => {
    const { host, root } = mount(<RondoWebApp initialHref="/missing-page" />)
    const sandbox = [...host.querySelectorAll('button')].find(
      (el) => el.textContent.trim() === 'Explore Interactive Sandbox',
    )
    expect(sandbox).toBeDefined()
    sandbox?.click()
    await vi.waitFor(() => expect(selectedTab(host, 'Orchestrations')).toBeDefined(), {
      timeout: 15_000,
    })
    expect(selectedTab(host, 'Run')).toBeUndefined()
    root.dispose()
  }, 25_000)
})
