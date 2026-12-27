// @vitest-environment happy-dom

import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { RondoWebApp } from './App.tsx'
import { DOC_ENTRIES, DOC_SECTIONS } from './docs-catalog.ts'
import { DocsPage } from './DocsPage.tsx'
import { HomePage } from './HomePage.tsx'
import { parseRoute, STUDIO_IMPACT_HREF } from './router.ts'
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

/** The text inside the homepage picture whose text alternative starts with `label`. */
function pictureIn(host: HTMLElement, label: string): string {
  const picture = host.querySelector(`[role="img"][aria-label^="${label}"]`)
  expect(picture, label).not.toBeNull()
  return picture?.textContent ?? ''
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
    'All 19 families round-trip unchanged on Tools 9.2.26.2',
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
    'Gateway station locks',
    'Post-commit PLC handshake',
  ],
  'skeptical guardian': [
    'F00950 and F00950W still decide',
    'OMW Web (P98220W) and P98220U, DV → PY → PD',
    'One immutable Classic Page .zip',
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
  'wire format',
  'Mode B',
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
    const hero = host.querySelector('section')!
    const [value, fit] = [...hero.querySelectorAll('p')].map((el) => el.textContent)
    // One concise line, so the impact picture stays above the fold.
    expect(value).toBe(
      'Start read-only in minutes across all 19 Orchestrator UDO families, with no extra servers and no custom base code.',
    )
    expect(wordCount(value!)).toBeLessThanOrEqual(24)
    expect(fit).toBe(
      'JD Edwards EnterpriseOne 9.2 · Tools 9.2.26+ · AIS and Orchestrator active · MIT open source',
    )
    // The platform fit line sits below the call to action, not between the value and the button.
    const cta = hero.querySelector('button')!
    expect(cta.textContent.trim()).toBe('Open the sample Orchestration')
    expect(
      cta.compareDocumentPosition(hero.querySelectorAll('p')[1]!) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    // What left the hero line is still said once further down the page.
    const page = host.textContent ?? ''
    for (const claim of ['Live operational views and exception queues.', 'No blind retries']) {
      expect(page).toContain(claim)
    }
    root.dispose()
  })

  it('labels every section below the hero with the job it does', () => {
    const { host, root } = mount(<HomePage onNavigate={() => {}} />)
    const labels = [...host.querySelectorAll('section h2')].map((heading) => {
      const label = heading.previousElementSibling
      expect(label?.tagName, heading.textContent).toBe('P')
      return label?.textContent ?? ''
    })
    expect(labels).toEqual([
      'Compare',
      'Author and test',
      'Verify',
      'Build apps',
      'Stay inside EnterpriseOne',
      'Get started',
    ])
    root.dispose()
  })

  it('draws the hero impact map like the real one, and keeps the object IDs on a phone', () => {
    const { host, root } = mount(<HomePage onNavigate={() => {}} />)
    const map = pictureIn(host, 'Rondo map')
    for (const cue of [
      '2 later steps · 2 JD Edwards objects · 3 callers',
      'Affected by this change',
      'Writes',
      'Sandbox · 9.2.26.2',
      'Form request · if yes',
      'Notification · if no',
      'Table · reads',
      'Form · writes',
      'Table · writes',
    ]) {
      expect(map, cue).toContain(cue)
    }
    // Objects say what the Orchestration does to them, as the Studio map does, not how they were found.
    for (const evidence of ['Changes JD Edwards data', 'Found in metadata', 'Inferred from text']) {
      expect(map, evidence).not.toContain(evidence)
    }
    // The wide canvas and the stacked phone map each name the objects and where the trail stops.
    for (const id of ['F4111', 'Trail stops here', 'P4113 business functions', 'Scanner app']) {
      expect(map.split(id), id).toHaveLength(3)
    }
    // P4113 is named as the form and again where its business functions end the trail.
    expect(map.split('P4113')).toHaveLength(5)
    // The catalog rail spells the sandbox Orchestrations the way the sandbox does.
    for (const name of [
      'ORCH_CustomerLookup',
      'ORCH_InventoryTransfer',
      'ORCH_WorkOrderCompletion',
    ]) {
      expect(map, name).toContain(name)
    }
    expect(map).not.toMatch(/ORCH_WorkOrderComplete(?!ion)/)
    for (const group of ['Later steps', 'JD Edwards objects', 'Callers']) {
      expect(map, group).toContain(group)
    }
    root.dispose()
  })

  it('proves the software claim with a one-step diff beside a contract run', () => {
    const { host, root } = mount(<HomePage onNavigate={() => {}} />)
    const section = [...host.querySelectorAll('section')].find((el) =>
      el.textContent.includes('Build and test Orchestrations like software.'),
    )
    const proof = section?.querySelector('[role="img"]')
    expect(proof?.getAttribute('aria-label')).toContain('contract')
    expect(proof?.textContent).toContain('on hand ≥ 60 → ≥ 1')
    expect(proof?.textContent).toContain('6 of 6 caller contracts pass · PY write blocked')
    root.dispose()
  })

  it('compares DV, PY and PD in one step-level table without invented version numbers', () => {
    const { host, root } = mount(<HomePage onNavigate={() => {}} />)
    const table = pictureIn(host, 'The same Orchestration in three environments')
    for (const once of ['DV', 'PY', 'Lot check', 'Rule', 'Transfer', 'Alert']) {
      expect(table.split(once), once).toHaveLength(2)
    }
    expect(table).toContain('12 Nov · KLEE')
    expect(table).toContain('3 Mar · JDOE · older')
    expect(table).toContain('Missing')
    expect(table).toContain('PD still requires ≥ 60')
    expect(table).not.toMatch(/\bv\d/)
    expect(host.textContent).not.toContain('v7')
    root.dispose()
  })

  it('shows the silent success as a 200 reply with a way to recover', () => {
    const { host, root } = mount(<HomePage onNavigate={() => {}} />)
    const proof = pictureIn(host, 'JD Edwards replied')
    expect(proof.startsWith('HTTP/1.1 200 OK')).toBe(true)
    expect(proof).toContain('"jde__status": "SUCCESS"')
    // Only keys a real Orchestrator reply carries: it has no row count or document field to read.
    expect(proof).toContain('"jde__serverExecutionSeconds"')
    expect(proof).not.toContain('rowsWritten')
    expect(proof).not.toContain('"document"')
    expect(proof).toContain('Check P4113 in JD Edwards')
    expect(proof).toContain('Mark as posted')
    root.dispose()
  })

  it('keeps the word dashboard out of the BA workflows guide, except in a template id', async () => {
    const guide = await DOC_ENTRIES.find((entry) => entry.slug === 'ba-workflows')!.load()
    expect(guide).toContain('`triage-dashboard`')
    expect(guide).toContain('Operations Triage Workbench')
    const prose = guide.replaceAll(/`[^`\n]*`|@template:[\w-]+/g, '')
    expect(prose).not.toMatch(/dashboard/i)
  })

  it('makes each device tile show the claim under it', () => {
    const { host, root } = mount(<HomePage onNavigate={() => {}} />)
    const desktop = pictureIn(host, 'Lot transfers waiting')
    for (const part of ['Why held', 'Next step', 'Quantity', 'Excel (5)', 'Review lot']) {
      expect(desktop, part).toContain(part)
    }
    const scanner = pictureIn(host, 'Lot transfer on a rugged handheld scanner')
    expect(scanner).toContain('Offline · 3 scans saved on device')
    const hmi = pictureIn(host, 'Ignition HMI blocking a transfer')
    expect(hmi).toContain('Scale: bad quality, post blocked')
    expect(hmi).not.toContain('Scale good')
    root.dispose()
  })

  it('renders the README picture, one rule per heading and the shared call to action in docs', async () => {
    const { host, root } = mount(<DocsPage slug="overview" theme="light" onNavigate={() => {}} />)
    await vi.waitFor(() => expect(host.querySelector('article h1')).not.toBeNull(), {
      timeout: 5_000,
    })
    const images = [...host.querySelectorAll('article img')]
    expect(images).toHaveLength(1)
    expect(images[0]?.getAttribute('src')).toContain('impact-map')
    expect(images[0]?.getAttribute('alt')).toContain('What breaks if I change this?')
    // An h2 draws its own top rule, so a Markdown rule right before it would double the line.
    expect(host.querySelectorAll('article h2').length).toBeGreaterThan(3)
    expect(host.querySelectorAll('article hr + h2')).toHaveLength(0)
    const nav = host.querySelector('[aria-label="Documentation navigation"]')?.textContent ?? ''
    for (const guide of ['Read, diff & lint Orchestrations', 'CNC Setup Kit', 'Security Policy']) {
      expect(nav, guide).toContain(guide)
    }
    const rail = host.querySelector('[aria-label="On this page"]')
    expect(rail?.querySelector('button')?.textContent.trim()).toBe('Open the sample')
    root.dispose()
  })

  it('swaps the README picture for its dark variant in dark docs', async () => {
    const pictureIn = async (theme: 'light' | 'dark'): Promise<string | null | undefined> => {
      const { host, root } = mount(<DocsPage slug="overview" theme={theme} onNavigate={() => {}} />)
      await vi.waitFor(() => expect(host.querySelector('article h1')).not.toBeNull(), {
        timeout: 5_000,
      })
      const images = [...host.querySelectorAll('article img')]
      expect(images, theme).toHaveLength(1)
      expect(images[0]?.getAttribute('alt'), theme).toContain('What breaks if I change this?')
      root.dispose()
      return images[0]?.getAttribute('src')
    }
    expect(await pictureIn('dark')).toContain('impact-map-dark')
    expect(await pictureIn('light')).toContain('impact-map')
    expect(await pictureIn('light')).not.toContain('dark')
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
    const docs = mount(<DocsPage slug="overview" theme="light" onNavigate={() => {}} />)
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
      mount(<DocsPage slug="overview" theme="light" onNavigate={onNavigate} />),
    ]
    const entryPoints = [...document.querySelectorAll<HTMLElement>('a, button')].filter(
      (el) =>
        el.getAttribute('href')?.startsWith('/studio') === true ||
        (el.tagName === 'BUTTON' && /Studio|Sandbox|Open the sample/.test(el.textContent)),
    )
    expect(entryPoints.map((el) => el.textContent.trim())).toEqual([
      'Studio',
      'Open the sample Orchestration',
      'Open the sample Orchestration',
      'Open the sample Orchestration',
      'Studio',
      'Open the sample',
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
    expect(pictures).toHaveLength(7)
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
        expect(host.textContent).toContain('ORCH_InventoryTransfer')
      },
      { timeout: 15_000 },
    )
    expect(host.textContent).toContain('Sandbox · sample data')
    expect(host.textContent).not.toContain('Rondo Studio (Standalone)')

    // A bare /studio URL opens Orchestrations, the read-only side every public entry point uses.
    expect(selectedTab(host, 'Orchestrations')).toBeDefined()
    expect(selectedTab(host, 'Run')).toBeUndefined()
    expect(document.title).toBe('Orchestrator Workbench · Rondo Studio')
    expect(host.querySelector('a[href="/studio"]')).toBeNull()
    root.dispose()
  }, 25_000)

  it('parses a bare /studio URL as the Orchestrations impact map and keeps explicit modes', () => {
    const impact = { kind: 'studio', mode: 'orchestrator', tab: 'impact' }
    expect(parseRoute('/studio')).toEqual(impact)
    expect(parseRoute('/studio/', '')).toEqual(impact)
    expect(parseRoute('/playground')).toEqual(impact)
    expect(parseRoute('/studio', '?mode=orchestrator&tab=impact')).toEqual(impact)
    expect(parseRoute('/studio', '?mode=run')).toEqual({ kind: 'studio', mode: 'run' })
    expect(parseRoute('/studio', '?mode=design')).toEqual({ kind: 'studio', mode: 'design' })
    expect(parseRoute('/studio', '?mode=orchestrator')).toEqual({
      kind: 'studio',
      mode: 'orchestrator',
    })
    // Negative control: a link that names a stack or a device is not bare, so it keeps Run mode.
    expect(parseRoute('/studio', '?stack=held-orders&preview=handheld')).toEqual({
      kind: 'studio',
      preview: 'handheld',
      stack: 'held-orders',
    })
  })

  it('keeps Run mode for an explicit ?mode=run URL and returns to Orchestrations from the header', async () => {
    const { host, root } = mount(<RondoWebApp initialHref="/studio?mode=run" />)
    await vi.waitFor(() => expect(selectedTab(host, 'Run')).toBeDefined(), { timeout: 15_000 })
    expect(host.textContent).toContain('Sales Order Hold Release')
    expect(document.title).toBe('Rondo Studio — Live Browser Sandbox')

    // The header's Studio link is a public entry point, so it moves the workbench to Orchestrations.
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
