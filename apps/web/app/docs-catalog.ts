import impactMapDarkUrl from '../../../docs/images/impact-map-dark.png?url'
import impactMapUrl from '../../../docs/images/impact-map.png?url'

export type DocSectionId = 'understand' | 'governance' | 'build' | 'reference'

export interface DocSection {
  readonly id: DocSectionId
  readonly title: string
}

export interface DocEntry {
  readonly slug: string
  readonly title: string
  readonly summary: string
  readonly section: DocSectionId
  readonly repoPath: string
  readonly load: () => Promise<string>
}

export const DOC_SECTIONS: readonly DocSection[] = [
  { id: 'understand', title: 'Start by understanding' },
  { id: 'governance', title: 'CNC, security & governance' },
  { id: 'build', title: 'Build apps, handhelds & HMIs' },
  { id: 'reference', title: 'SDK & reference' },
]

const ENTRIES: readonly DocEntry[] = [
  {
    slug: 'overview',
    title: 'Overview & Quick Start',
    summary:
      'See what each Orchestration touches before you change it, then run Studio locally in 60 seconds.',
    section: 'understand',
    repoPath: 'README.md',
    load: async () => (await import('../../../README.md?raw')).default,
  },
  {
    slug: 'classic-pages',
    title: 'JDE Classic Pages Rules',
    summary:
      'How EnterpriseOne Upload HTML Content, the EnterpriseOne AIS proxy, CSP, and UDO promotion work.',
    section: 'governance',
    repoPath: 'docs/JDE_CLASSIC_PAGES.md',
    load: async () => (await import('../../../docs/JDE_CLASSIC_PAGES.md?raw')).default,
  },
  {
    slug: 'ba-workflows',
    title: 'Reference BA Workflows',
    summary:
      'Eight real-world manufacturing, warehouse, maintenance, and finance workflows in Gherkin.',
    section: 'build',
    repoPath: 'docs/BA_WORKFLOWS.md',
    load: async () => (await import('../../../docs/BA_WORKFLOWS.md?raw')).default,
  },
  {
    slug: 'tao-of-jde',
    title: 'The Tao of JDE',
    summary: 'From first screen to system mastery in Oracle JD Edwards EnterpriseOne.',
    section: 'understand',
    repoPath: 'docs/TAO_OF_JDE.md',
    load: async () => (await import('../../../docs/TAO_OF_JDE.md?raw')).default,
  },
  {
    slug: 'orchestrator-sdk',
    title: 'Read, diff & lint Orchestrations',
    summary: 'Parse all 19 component families, diff two environments, and lint a definition.',
    section: 'understand',
    repoPath: 'packages/jde-orchestrator/README.md',
    load: async () => (await import('../../../packages/jde-orchestrator/README.md?raw')).default,
  },
  {
    slug: 'setup-kit',
    title: 'CNC Setup Kit',
    summary: 'The CNC installation checklist, DV to PY to PD promotion, and signing key pins.',
    section: 'governance',
    repoPath: 'docs/jde-setup-kit/README.md',
    load: async () => (await import('../../../docs/jde-setup-kit/README.md?raw')).default,
  },
  {
    slug: 'security',
    title: 'Security Policy',
    summary: 'How to report a vulnerability privately, plus the security design notes.',
    section: 'governance',
    repoPath: 'SECURITY.md',
    load: async () => (await import('../../../SECURITY.md?raw')).default,
  },
  {
    slug: 'android-handheld',
    title: 'Android Handheld Guide',
    summary:
      'Building and verifying Zebra and Honeywell rugged scanner apps with SQLite durability.',
    section: 'build',
    repoPath: 'docs/ANDROID_BUILD_AND_DEVICE_GUIDE.md',
    load: async () => (await import('../../../docs/ANDROID_BUILD_AND_DEVICE_GUIDE.md?raw')).default,
  },
  {
    slug: 'ignition-setup',
    title: 'Ignition 8.3 HMI Setup',
    summary:
      'Building, signing, and installing the Rondo module on Ignition 8.3 Perspective with OPC-UA.',
    section: 'build',
    repoPath: 'docs/IGNITION_SETUP.md',
    load: async () => (await import('../../../docs/IGNITION_SETUP.md?raw')).default,
  },
  {
    slug: 'jde-sdk',
    title: '@tamesystems/jde SDK',
    summary: 'Install the standalone, framework-free JD Edwards TypeScript SDK across 8 subpaths.',
    section: 'reference',
    repoPath: 'packages/jde/README.md',
    load: async () => (await import('../../../packages/jde/README.md?raw')).default,
  },
  {
    slug: 'ecosystem-packages',
    title: 'Ecosystem Packages Spec',
    summary:
      'Layered architecture of @tamesystems/jde-wire, ais, jas, durable-effects, floor-io, and more.',
    section: 'reference',
    repoPath: 'docs/ECOSYSTEM_PACKAGES.md',
    load: async () => (await import('../../../docs/ECOSYSTEM_PACKAGES.md?raw')).default,
  },
  {
    slug: 'architecture',
    title: 'Architecture Map',
    summary:
      'Monorepo boundaries, runtime flows, durability invariants, and package dependency order.',
    section: 'reference',
    repoPath: 'docs/ARCHITECTURE.md',
    load: async () => (await import('../../../docs/ARCHITECTURE.md?raw')).default,
  },
  {
    slug: 'design',
    title: 'Interface Design Brief',
    summary:
      'Oracle JET Redwood tokens compiled via Kento, ERP density rules, and WCAG AA/AAA rubric.',
    section: 'reference',
    repoPath: 'docs/DESIGN.md',
    load: async () => (await import('../../../docs/DESIGN.md?raw')).default,
  },
  {
    slug: 'testing',
    title: 'Testing Strategy',
    summary:
      'The evidence that Rondo reports true outcomes and never causes a double entry: unit, model-based, simulation, and browser tests.',
    section: 'reference',
    repoPath: 'docs/TESTING.md',
    load: async () => (await import('../../../docs/TESTING.md?raw')).default,
  },
  {
    slug: 'roadmap',
    title: 'Roadmap',
    summary: 'What ships next, upcoming field validation, and open rollout decisions.',
    section: 'reference',
    repoPath: 'docs/ROADMAP.md',
    load: async () => (await import('../../../docs/ROADMAP.md?raw')).default,
  },
]

/** In section order, so the sidebar and the previous/next pager always agree. */
export const DOC_ENTRIES: readonly DocEntry[] = DOC_SECTIONS.flatMap((section) =>
  ENTRIES.filter((entry) => entry.section === section.id),
)

const BY_SLUG = new Map<string, DocEntry>(DOC_ENTRIES.map((entry) => [entry.slug, entry]))
const BY_REPO_PATH = new Map<string, DocEntry>(
  DOC_ENTRIES.map((entry) => [entry.repoPath.toLowerCase(), entry]),
)

export const GITHUB_REPO_URL = 'https://github.com/tamesystems/rondo'

export function findDocEntry(slug: string): DocEntry | undefined {
  return BY_SLUG.get(slug)
}

function normalizeRelativeRepoPath(fromRepoPath: string, relativeTarget: string): string {
  const dirParts = fromRepoPath.split('/').slice(0, -1)
  const targetParts = relativeTarget.split('/')
  const combined = [...dirParts]
  for (const part of targetParts) {
    if (part === '' || part === '.') {
      continue
    }
    if (part === '..') {
      combined.pop()
    } else {
      combined.push(part)
    }
  }
  return combined.join('/')
}

const IMAGES: Readonly<Record<string, string>> = {
  'docs/images/impact-map.png': impactMapUrl,
  'docs/images/impact-map-dark.png': impactMapDarkUrl,
}

/** The bundled URL of a picture a doc embeds, or nothing when the site does not ship that file. */
export function resolveDocImage(currentRepoPath: string, src: string): string | undefined {
  return IMAGES[normalizeRelativeRepoPath(currentRepoPath, src)]
}

/** Resolves a Markdown link found inside a doc into either an internal `/docs/:slug` or a GitHub URL. */
export function resolveDocLink(
  currentRepoPath: string,
  rawHref: string,
): { readonly kind: 'internal' | 'hash' | 'external'; readonly href: string } {
  const trimmed = rawHref.trim()
  if (trimmed.startsWith('#')) {
    return { kind: 'hash', href: trimmed }
  }
  if (/^https?:\/\//i.test(trimmed) || /^mailto:/i.test(trimmed)) {
    return { kind: 'external', href: trimmed }
  }
  const [pathPart = '', hashPart] = trimmed.split('#', 2)
  const resolvedPath = normalizeRelativeRepoPath(currentRepoPath, pathPart)
  const doc = BY_REPO_PATH.get(resolvedPath.toLowerCase())
  if (doc !== undefined) {
    const base = doc.slug === 'overview' ? '/docs' : `/docs/${encodeURIComponent(doc.slug)}`
    return { kind: 'internal', href: hashPart ? `${base}#${hashPart}` : base }
  }
  const suffix = hashPart ? `#${hashPart}` : ''
  return { kind: 'external', href: `${GITHUB_REPO_URL}/blob/main/${resolvedPath}${suffix}` }
}
