export type DocSectionId = 'start' | 'jde' | 'targets' | 'sdk' | 'engineering'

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
  { id: 'start', title: 'Start here' },
  { id: 'jde', title: 'JD Edwards & workflows' },
  { id: 'targets', title: 'Deployment targets' },
  { id: 'sdk', title: 'Reusable SDK' },
  { id: 'engineering', title: 'Design & engineering' },
]

export const DOC_ENTRIES: readonly DocEntry[] = [
  {
    slug: 'overview',
    title: 'Overview & Quick Start',
    summary: 'What Rondo builds, why it exists, and how to run Studio locally in 60 seconds.',
    section: 'start',
    repoPath: 'README.md',
    load: async () => (await import('../../../README.md?raw')).default,
  },
  {
    slug: 'architecture',
    title: 'Architecture Map',
    summary:
      'Monorepo boundaries, runtime flows, durability invariants, and package dependency order.',
    section: 'start',
    repoPath: 'docs/ARCHITECTURE.md',
    load: async () => (await import('../../../docs/ARCHITECTURE.md?raw')).default,
  },
  {
    slug: 'roadmap',
    title: 'Roadmap',
    summary: 'The 5-level gentle slope, upcoming field validation, and open rollout decisions.',
    section: 'start',
    repoPath: 'docs/ROADMAP.md',
    load: async () => (await import('../../../docs/ROADMAP.md?raw')).default,
  },
  {
    slug: 'classic-pages',
    title: 'JDE Classic Pages Rules',
    summary:
      'How EnterpriseOne Upload HTML Content, the EnterpriseOne AIS proxy, CSP, and UDO promotion work.',
    section: 'jde',
    repoPath: 'docs/JDE_CLASSIC_PAGES.md',
    load: async () => (await import('../../../docs/JDE_CLASSIC_PAGES.md?raw')).default,
  },
  {
    slug: 'ba-workflows',
    title: 'Reference BA Workflows',
    summary:
      'Eight real-world manufacturing, warehouse, maintenance, and finance workflows in Gherkin.',
    section: 'jde',
    repoPath: 'docs/BA_WORKFLOWS.md',
    load: async () => (await import('../../../docs/BA_WORKFLOWS.md?raw')).default,
  },
  {
    slug: 'tao-of-jde',
    title: 'The Tao of JDE',
    summary: 'From first screen to system mastery in Oracle JD Edwards EnterpriseOne.',
    section: 'jde',
    repoPath: 'docs/TAO_OF_JDE.md',
    load: async () => (await import('../../../docs/TAO_OF_JDE.md?raw')).default,
  },
  {
    slug: 'android-handheld',
    title: 'Android Handheld Guide',
    summary:
      'Building and verifying Zebra and Honeywell rugged scanner apps with SQLite durability.',
    section: 'targets',
    repoPath: 'docs/ANDROID_BUILD_AND_DEVICE_GUIDE.md',
    load: async () => (await import('../../../docs/ANDROID_BUILD_AND_DEVICE_GUIDE.md?raw')).default,
  },
  {
    slug: 'ignition-setup',
    title: 'Ignition 8.3 HMI Setup',
    summary:
      'Building, signing, and installing E1Stacks.modl on Ignition 8.3 Perspective with OPC-UA.',
    section: 'targets',
    repoPath: 'docs/IGNITION_SETUP.md',
    load: async () => (await import('../../../docs/IGNITION_SETUP.md?raw')).default,
  },
  {
    slug: 'jde-sdk',
    title: '@tamesystems/jde SDK',
    summary: 'Install the standalone, framework-free JD Edwards TypeScript SDK across 8 subpaths.',
    section: 'sdk',
    repoPath: 'packages/jde/README.md',
    load: async () => (await import('../../../packages/jde/README.md?raw')).default,
  },
  {
    slug: 'ecosystem-packages',
    title: 'Ecosystem Packages Spec',
    summary:
      'Layered architecture of @tamesystems/jde-wire, ais, jas, durable-effects, floor-io, and more.',
    section: 'sdk',
    repoPath: 'docs/ECOSYSTEM_PACKAGES.md',
    load: async () => (await import('../../../docs/ECOSYSTEM_PACKAGES.md?raw')).default,
  },
  {
    slug: 'design',
    title: 'Interface Design Brief',
    summary:
      'Oracle JET Redwood tokens compiled via Kento, ERP density rules, and WCAG AA/AAA rubric.',
    section: 'engineering',
    repoPath: 'docs/DESIGN.md',
    load: async () => (await import('../../../docs/DESIGN.md?raw')).default,
  },
  {
    slug: 'brand',
    title: 'Brand Identity',
    summary:
      'The Quadrant Shift mark, approved Redwood colors, sub-brand typography, and SVG rules.',
    section: 'engineering',
    repoPath: 'docs/brand/BRAND.md',
    load: async () => (await import('../../../docs/brand/BRAND.md?raw')).default,
  },
  {
    slug: 'writing-style',
    title: 'Operator Writing Style',
    summary: 'Plain, sentence-case copy rules for EnterpriseOne operators enforced by lint.',
    section: 'engineering',
    repoPath: 'WRITING_STYLE.md',
    load: async () => (await import('../../../WRITING_STYLE.md?raw')).default,
  },
  {
    slug: 'testing',
    title: 'Testing Strategy',
    summary:
      'Unit, formal protocol and model-based tests, deterministic simulation, browser LTL fuzzing, and drift checks.',
    section: 'engineering',
    repoPath: 'docs/TESTING.md',
    load: async () => (await import('../../../docs/TESTING.md?raw')).default,
  },
  {
    slug: 'releasing',
    title: 'Releasing Guide',
    summary: 'Versioning, packaging Classic Page zips, and cutting tagged releases.',
    section: 'engineering',
    repoPath: 'docs/RELEASING.md',
    load: async () => (await import('../../../docs/RELEASING.md?raw')).default,
  },
]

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
