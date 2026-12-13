import { css, on, type Handle, type RemixNode } from 'remix/component'

import {
  Button,
  card,
  color,
  darkTokens,
  density,
  elevation,
  font,
  Icon,
  pageBounds,
  requestRender,
  RondoMark,
  StatusBadge,
  tokens,
  type IconName,
  type Tone,
  typeScale,
} from '@tamesystems/rondo-ui'

import { GITHUB_REPO_URL } from './docs-catalog.ts'
import { docHref, isModifiedClick, studioHref } from './router.ts'

export interface HomePageProps {
  readonly onNavigate: (href: string) => void
}

interface TargetSurface {
  readonly badge: string
  readonly tone: Tone
  readonly icon: IconName
  readonly title: string
  readonly summary: string
  readonly bullets: readonly string[]
  readonly actionLabel: string
  readonly href: string
  readonly docSlug: string
}

const TARGET_SURFACES: readonly TargetSurface[] = [
  {
    badge: 'Zero Extra Server',
    tone: 'info',
    icon: 'layout',
    title: 'EnterpriseOne Classic Pages',
    summary: 'Runs inside EnterpriseOne using your existing sign-in, roles, and security.',
    bullets: [
      'No separate web server or middleware tier to deploy or patch.',
      'Task-focused Redwood workspace with keyboard speed and clear row status.',
      'Publish live through Rondo Player or bake an upload-ready Classic Page zip.',
    ],
    actionLabel: 'Try Desktop Studio',
    href: studioHref(),
    docSlug: 'classic-pages',
  },
  {
    badge: 'Zebra & Honeywell',
    tone: 'success',
    icon: 'activity',
    title: 'Rugged Warehouse Handhelds',
    summary:
      'Built for industrial scanners, bright aisles, and gloved hands — not a shrunk webpage.',
    bullets: [
      'Native DataWedge & Honeywell barcode wedge, camera reticle, and ZPL label printing.',
      'SQLite WAL durability survives Wi-Fi dead zones, battery swaps, and dropped sessions.',
      'Inline re-authentication keeps operators in place without losing scanned rows.',
    ],
    actionLabel: 'Open Handheld Preview',
    href: studioHref({ preview: 'handheld' }),
    docSlug: 'android-handheld',
  },
  {
    badge: 'Ignition 8.3 + OPC-UA',
    tone: 'warning',
    icon: 'sliders',
    title: 'Plant-Floor HMIs',
    summary: 'Run the exact same workflows inside Ignition Perspective on high-contrast terminals.',
    bullets: [
      'Reads live PLC and machine tags over OPC-UA before writing back to JD Edwards.',
      'Keeps ERP credentials off the plant floor inside the Gateway session vault.',
      'Station mutex locks prevent duplicate posts across shared operator terminals.',
    ],
    actionLabel: 'Open Ignition Preview',
    href: studioHref({ preview: 'ignition' }),
    docSlug: 'ignition-setup',
  },
  {
    badge: 'Graph & Dry-Run',
    tone: 'neutral',
    icon: 'sparkles',
    title: 'Orchestrator Workbench',
    summary:
      'Inspect, visualize, and trace your JD Edwards Orchestrations beside the apps using them.',
    bullets: [
      'Lossless 19-family Orchestrator Graph IR with cycle checks and path analysis.',
      'Reverse impact tracing shows which desktop, scanner, and HMI apps change first.',
      'Dry-run locally with fixture replies before promoting a package.',
    ],
    actionLabel: 'Open Orchestrations',
    href: studioHref({ mode: 'orchestrator' }),
    docSlug: 'architecture',
  },
]

const COMPARISON_ROWS: readonly (readonly [string, string, string, string])[] = [
  [
    'Native E1 Widgets & Form Extensions',
    'Days',
    'Desktop KPIs and light form tweaks',
    'Native UDOs, but hits a ceiling on multi-step workflows, scanning, and batch writes.',
  ],
  [
    'Proprietary Bolt-On Vendors',
    'Months',
    'Separate vendor per desktop, scanner, or plant tool',
    'Six-figure annual licenses, extra middleware servers, and permanent vendor lock-in.',
  ],
  [
    'One-Off Custom Development',
    'Quarters',
    'Wherever engineering builds and maintains it',
    'Full control, but every new workflow starts a long IT queue and bespoke upgrade upkeep.',
  ],
  [
    'Rondo',
    'Days',
    'EnterpriseOne desktop, Zebra & Honeywell handhelds, and Ignition HMIs — from one build',
    'MIT open-source, zero extra server for Classic Pages, and clean eject to Git anytime.',
  ],
]

const GENTLE_SLOPE: readonly {
  readonly step: string
  readonly title: string
  readonly persona: string
  readonly detail: string
}[] = [
  {
    step: '01',
    title: 'Run',
    persona: 'Operators',
    detail: 'Execute published workflows inside EnterpriseOne, on warehouse scanners, or at HMIs.',
  },
  {
    step: '02',
    title: 'Adjust',
    persona: 'Power Users',
    detail: 'Tweak labels, columns, default filters, and instructions without waiting on a sprint.',
  },
  {
    step: '03',
    title: 'Compose',
    persona: 'Business Analysts',
    detail: 'Wire Orchestrations into multi-step apps visually with live multi-target preview.',
  },
  {
    step: '04',
    title: 'Automate',
    persona: 'Technical BAs',
    detail: 'Add validation rules, conditional steps, and sandboxed Psychoscript logic.',
  },
  {
    step: '05',
    title: 'Freeze or Eject',
    persona: 'CNC & Engineering',
    detail: 'Bake an immutable Classic Page zip for UDO promotion or eject into a Git repo.',
  },
]

const SAFETY_GUARANTEES: readonly {
  readonly icon: IconName
  readonly title: string
  readonly body: string
}[] = [
  {
    icon: 'lock',
    title: 'No silent double-posting',
    body: 'If a connection drops, a session expires, or JD Edwards returns a warning, Rondo never blindly retries a write. It flags the item clearly so the operator can verify in EnterpriseOne first.',
  },
  {
    icon: 'activity',
    title: 'No tab or station collisions',
    body: 'Shared Web Locks and SQLite station leases prevent the same batch or plant station from running twice at once, and interrupted runs recover cleanly instead of vanishing.',
  },
  {
    icon: 'database',
    title: 'True JD Edwards data integrity',
    body: 'Leading zeros on item numbers, branch/plants, and order numbers are never mangled, and an entered quantity of zero is never mistaken for blank.',
  },
  {
    icon: 'checkCircle',
    title: 'Continuously stress-tested',
    body: 'Backed by automated preflight linting, formal protocol verification and model-based testing, multi-frame failure simulations, real Chrome E1 Shell smoke tests, and AIS drift checks.',
  },
]

const SDK_SUBPATHS: readonly string[] = [
  '@tamesystems/jde/wire',
  '@tamesystems/jde/ais',
  '@tamesystems/jde/jas',
  '@tamesystems/jde/durable',
  '@tamesystems/jde/floor',
  '@tamesystems/jde/testing',
  '@tamesystems/jde/classic-page',
  '@tamesystems/jde/orchestrator',
]

function renderInternalAnchor(
  href: string,
  labelText: string,
  onNavigate: (href: string) => void,
): RemixNode {
  return (
    <a
      href={href}
      mix={[
        cardDocLink,
        on('click', (event) => {
          if (isModifiedClick(event)) {
            return
          }
          event.preventDefault()
          onNavigate(href)
        }),
      ]}
    >
      {labelText}
      <Icon name="arrowRight" size={14} />
    </a>
  )
}

function renderHero(onNavigate: (href: string) => void): RemixNode {
  return (
    <section mix={heroSection}>
      <div mix={heroInner}>
        <div mix={heroCopy}>
          <div mix={heroEyebrowRow}>
            <StatusBadge
              icon="sparkles"
              tone="info"
              label="Open-Source MIT · Live Browser Sandbox"
            />
            <span mix={heroNote}>No JD Edwards server required to try Studio</span>
          </div>
          <h1 mix={heroTitle}>The open workflow builder for JD Edwards.</h1>
          <p mix={heroLead}>
            Turn your JD Edwards Orchestrations into real apps for the office, the warehouse, and
            the plant floor — with no extra middleware servers, no vendor lock-in, and zero risk of
            double-posting.
          </p>
          <div mix={heroActions}>
            <Button variant="primary" onPress={() => onNavigate(studioHref())}>
              <Icon name="play" size={15} />
              Launch Live Studio
            </Button>
            <Button variant="secondary" onPress={() => onNavigate('/docs')}>
              <Icon name="file" size={15} />
              Read Documentation
            </Button>
            <Button
              variant="ghost"
              onPress={() => onNavigate(studioHref({ mode: 'orchestrator' }))}
            >
              <Icon name="sparkles" size={15} />
              Explore Orchestrations
            </Button>
          </div>
        </div>

        <aside mix={heroPreviewCard} aria-label="Interactive sandbox launchers">
          <div mix={previewTop}>
            <span mix={previewTitleRow}>
              <RondoMark size={18} tone="dark" />
              <strong mix={previewHeading}>Interactive Rondo Sandbox</strong>
            </span>
            <span mix={previewChip}>Runs 100% in your browser</span>
          </div>
          <p mix={previewLead}>
            Jump straight into Rondo Studio preloaded with offline EnterpriseOne Orchestrations,
            sample stacks, and live device simulators — or connect directly to your own AIS server.
          </p>
          <div mix={quickLaunchGrid}>
            <button type="button" mix={[quickTile, on('click', () => onNavigate(studioHref()))]}>
              <Icon name="layout" size={16} color={color.headerAccent} />
              <span mix={quickTileText}>
                <strong mix={quickTileTitle}>Sales Order Hold Release</strong>
                <span mix={quickTileSub}>EnterpriseOne Desktop Classic Page</span>
              </span>
              <Icon name="chevronRight" size={15} color={color.headerMuted} />
            </button>
            <button
              type="button"
              mix={[quickTile, on('click', () => onNavigate(studioHref({ preview: 'handheld' })))]}
            >
              <Icon name="activity" size={16} color={color.headerAccent} />
              <span mix={quickTileText}>
                <strong mix={quickTileTitle}>Handheld Scanner Simulator</strong>
                <span mix={quickTileSub}>360×640 Zebra &amp; Honeywell barcode preview</span>
              </span>
              <Icon name="chevronRight" size={15} color={color.headerMuted} />
            </button>
            <button
              type="button"
              mix={[quickTile, on('click', () => onNavigate(studioHref({ preview: 'ignition' })))]}
            >
              <Icon name="sliders" size={16} color={color.headerAccent} />
              <span mix={quickTileText}>
                <strong mix={quickTileTitle}>Ignition 8.3 Plant HMI</strong>
                <span mix={quickTileSub}>OPC-UA tag quality gate &amp; 444 re-auth sim</span>
              </span>
              <Icon name="chevronRight" size={15} color={color.headerMuted} />
            </button>
            <button
              type="button"
              mix={[quickTile, on('click', () => onNavigate(studioHref({ mode: 'orchestrator' })))]}
            >
              <Icon name="sparkles" size={16} color={color.headerAccent} />
              <span mix={quickTileText}>
                <strong mix={quickTileTitle}>Orchestrator Workbench</strong>
                <span mix={quickTileSub}>Flow graph, impact analysis &amp; dry-run</span>
              </span>
              <Icon name="chevronRight" size={15} color={color.headerMuted} />
            </button>
          </div>
        </aside>
      </div>
    </section>
  )
}

function renderSurfaces(onNavigate: (href: string) => void): RemixNode {
  return (
    <section mix={band}>
      <div mix={sectionHead}>
        <h2 mix={sectionH2}>Build once. Run everywhere JD Edwards work happens.</h2>
        <p mix={sectionSub}>
          Design a workflow once in Rondo Studio on top of your existing Orchestrations, then
          publish to every operational surface without rebuilding for each device.
        </p>
      </div>
      <div mix={surfaceGrid}>
        {TARGET_SURFACES.map((surface) => (
          <article key={surface.title} mix={[card, surfaceCard]}>
            <div mix={surfaceHeader}>
              <StatusBadge icon={surface.icon} tone={surface.tone} label={surface.badge} />
            </div>
            <h3 mix={cardTitle}>{surface.title}</h3>
            <p mix={cardSummary}>{surface.summary}</p>
            <ul mix={bulletList}>
              {surface.bullets.map((bullet) => (
                <li key={bullet} mix={bulletItem}>
                  {bullet}
                </li>
              ))}
            </ul>
            <div mix={surfaceActions}>
              <Button size="sm" variant="secondary" onPress={() => onNavigate(surface.href)}>
                <Icon name="play" size={13} />
                {surface.actionLabel}
              </Button>
              {renderInternalAnchor(docHref(surface.docSlug), 'Read guide', onNavigate)}
            </div>
          </article>
        ))}
      </div>
    </section>
  )
}

function renderComparison(): RemixNode {
  return (
    <section mix={band}>
      <div mix={sectionHead}>
        <h2 mix={sectionH2}>Turn the JD Edwards you already own into the apps teams need</h2>
        <p mix={sectionSub}>
          You have already invested in Orchestrator, AIS, Classic Pages, and EnterpriseOne security.
          Rondo turns that foundation into purpose-built operational apps in days instead of
          quarters.
        </p>
      </div>
      <div mix={[card, tableFrame]}>
        <table mix={compareTable}>
          <thead>
            <tr>
              <th mix={compareTh}>Approach</th>
              <th mix={compareTh}>Time to ship</th>
              <th mix={compareTh}>Where it runs</th>
              <th mix={compareTh}>Long-term ownership</th>
            </tr>
          </thead>
          <tbody>
            {COMPARISON_ROWS.map(([approach, speed, where, ownership]) => {
              const isRondo = approach === 'Rondo'
              return (
                <tr key={approach} mix={isRondo ? compareRowHighlight : compareRow}>
                  <td mix={compareTd}>
                    <strong mix={isRondo ? rondoHighlightLabel : undefined}>{approach}</strong>
                  </td>
                  <td mix={compareTd}>
                    {isRondo ? (
                      <StatusBadge icon="checkCircle" tone="success" label={speed} />
                    ) : (
                      speed
                    )}
                  </td>
                  <td mix={compareTd}>{where}</td>
                  <td mix={compareTd}>{ownership}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </section>
  )
}

function renderGentleSlope(): RemixNode {
  return (
    <section mix={band}>
      <div mix={sectionHead}>
        <h2 mix={sectionH2}>Start in minutes. Never hit a ceiling.</h2>
        <p mix={sectionSub}>
          A smooth 5-level slope from business analysts composing visually to engineers freezing
          immutable UDO zips or ejecting to Git.
        </p>
      </div>
      <div mix={slopeGrid}>
        {GENTLE_SLOPE.map((level) => (
          <div key={level.step} mix={[card, slopeCard]}>
            <div mix={slopeTop}>
              <span mix={slopeNum}>{level.step}</span>
              <span mix={slopePersona}>{level.persona}</span>
            </div>
            <h3 mix={slopeTitle}>{level.title}</h3>
            <p mix={slopeBody}>{level.detail}</p>
          </div>
        ))}
      </div>
    </section>
  )
}

function renderSafety(): RemixNode {
  return (
    <section mix={band}>
      <div mix={sectionHead}>
        <h2 mix={sectionH2}>Built for real ERP transactions, not demos</h2>
        <p mix={sectionSub}>
          In JD Edwards, an unhandled timeout is a duplicate shipment or a broken journal batch.
          Rondo bakes ERP safety into every workflow automatically.
        </p>
      </div>
      <div mix={safetyGrid}>
        {SAFETY_GUARANTEES.map((item) => (
          <div key={item.title} mix={[card, safetyCard]}>
            <span mix={safetyIconBox} aria-hidden="true">
              <Icon name={item.icon} size={18} color={color.brand} />
            </span>
            <div mix={safetyCopy}>
              <h3 mix={safetyTitle}>{item.title}</h3>
              <p mix={safetyBody}>{item.body}</p>
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}

function renderSdkSection(
  copiedCmd: boolean,
  onCopyCmd: () => void,
  onNavigate: (href: string) => void,
): RemixNode {
  return (
    <section mix={band}>
      <div mix={[card, sdkCard]}>
        <div mix={sdkTop}>
          <div mix={sdkCopy}>
            <StatusBadge icon="code" tone="info" label="Standalone TypeScript SDK" />
            <h2 mix={sdkTitle}>Building custom JDE apps? Use @tamesystems/jde directly.</h2>
            <p mix={sectionSub}>
              Install the framework-free JD Edwards SDK to get wire codecs, AIS REST &amp; OIDC
              auth, Classic Page JAS adapters, durable mutation kernels, shop-floor I/O, and
              Orchestrator IR without adopting Rondo Studio.
            </p>
          </div>
          <div mix={installBox}>
            <code mix={installCode}>pnpm add @tamesystems/jde</code>
            <Button size="sm" variant="secondary" onPress={onCopyCmd}>
              <Icon name={copiedCmd ? 'check' : 'copy'} size={13} />
              {copiedCmd ? 'Copied' : 'Copy'}
            </Button>
          </div>
        </div>
        <div mix={subpathRow}>
          {SDK_SUBPATHS.map((subpath) => (
            <code key={subpath} mix={subpathChip}>
              {subpath}
            </code>
          ))}
        </div>
        <div mix={sdkActions}>
          <Button variant="primary" onPress={() => onNavigate(docHref('jde-sdk'))}>
            <Icon name="file" size={14} />
            Explore SDK Docs
          </Button>
          <Button variant="secondary" onPress={() => onNavigate(docHref('ecosystem-packages'))}>
            Read Ecosystem Architecture
          </Button>
        </div>
      </div>
    </section>
  )
}

function renderFooter(onNavigate: (href: string) => void): RemixNode {
  return (
    <footer mix={footerShell}>
      <div mix={footerInner}>
        <div mix={footerBrand}>
          <span mix={footerLogoRow}>
            <RondoMark size={18} tone="light" />
            <strong mix={footerWord}>Rondo</strong>
            <span mix={footerMuted}>by Tame Systems · MIT License</span>
          </span>
          <p mix={footerDisclaimer}>
            Oracle, JD Edwards, EnterpriseOne, Oracle JET, and Redwood are registered trademarks of
            Oracle and/or its affiliates. Ignition and Perspective are trademarks of Inductive
            Automation. Rondo is an independent open-source project and is not affiliated with or
            endorsed by Oracle or Inductive Automation.
          </p>
        </div>
        <div mix={footerLinks}>
          {renderInternalAnchor('/docs', 'Documentation', onNavigate)}
          {renderInternalAnchor(studioHref(), 'Live Studio', onNavigate)}
          {renderInternalAnchor(docHref('jde-sdk'), '@tamesystems/jde', onNavigate)}
          <a href={GITHUB_REPO_URL} target="_blank" rel="noopener noreferrer" mix={cardDocLink}>
            GitHub
            <Icon name="external" size={13} />
          </a>
        </div>
      </div>
    </footer>
  )
}

export function HomePage(handle: Handle<HomePageProps>) {
  let copiedCmd = false
  let timer: ReturnType<typeof setTimeout> | undefined
  handle.signal.addEventListener(
    'abort',
    () => {
      if (timer !== undefined) {
        clearTimeout(timer)
      }
    },
    { once: true },
  )
  const copyInstallCmd = () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard !== undefined) {
      void navigator.clipboard.writeText('pnpm add @tamesystems/jde').catch(() => undefined)
    }
    copiedCmd = true
    requestRender(handle)
    if (timer !== undefined) {
      clearTimeout(timer)
    }
    timer = setTimeout(() => {
      copiedCmd = false
      requestRender(handle)
    }, 1_800)
  }

  return () => {
    const { onNavigate } = handle.props
    return (
      <div mix={homeRoot}>
        {renderHero(onNavigate)}
        <div mix={bandsWrap}>
          {renderSurfaces(onNavigate)}
          {renderComparison()}
          {renderGentleSlope()}
          {renderSafety()}
          {renderSdkSection(copiedCmd, copyInstallCmd, onNavigate)}
        </div>
        {renderFooter(onNavigate)}
      </div>
    )
  }
}

const homeRoot = css({
  display: 'grid',
  gap: '48px',
})

const heroSection = css({
  background: `linear-gradient(180deg, ${color.surface} 0%, ${color.page} 100%)`,
  borderBottom: `1px solid ${color.border}`,
  padding: '56px 24px 48px',
  '@media (max-width: 720px)': {
    padding: '32px 16px 32px',
  },
})

const heroInner = css({
  ...pageBounds,
  display: 'grid',
  gap: '32px',
  gridTemplateColumns: 'minmax(0, 1.15fr) minmax(0, 0.85fr)',
  alignItems: 'center',
  '@media (max-width: 980px)': {
    gridTemplateColumns: 'minmax(0, 1fr)',
  },
})

const heroCopy = css({
  display: 'grid',
  gap: '18px',
  alignContent: 'start',
})

const heroEyebrowRow = css({
  display: 'flex',
  alignItems: 'center',
  gap: '12px',
  flexWrap: 'wrap',
})

const heroNote = css({
  fontSize: typeScale.sm,
  color: color.textSecondary,
})

const heroTitle = css({
  margin: 0,
  fontSize: tokens['font.size.heading.2xl'],
  fontWeight: 700,
  lineHeight: 1.08,
  letterSpacing: '-0.03em',
  color: color.text,
  '@media (max-width: 720px)': {
    fontSize: tokens['font.size.heading.lg'],
  },
})

const heroLead = css({
  margin: 0,
  fontSize: tokens['font.size.body.lg'],
  lineHeight: 1.55,
  color: color.textSecondary,
  maxWidth: '62ch',
})

const heroActions = css({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '10px',
  paddingTop: '4px',
})

const heroPreviewCard = css({
  borderRadius: density.radiusCard,
  background: color.headerBg,
  color: color.headerText,
  border: `1px solid ${color.headerBorder}`,
  boxShadow: elevation.md,
  padding: '20px',
  display: 'grid',
  gap: '14px',
})

const previewTop = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '10px',
  flexWrap: 'wrap',
})

const previewTitleRow = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '8px',
})

const previewHeading = css({
  fontSize: typeScale.md,
  fontWeight: 700,
  color: color.headerText,
})

const previewChip = css({
  fontSize: typeScale.xs,
  color: color.headerLink,
  padding: '3px 9px',
  borderRadius: density.radiusPill,
  background: darkTokens['core.bg.hover'],
  border: `1px solid ${darkTokens['core.neutral.secondary1']}`,
})

const previewLead = css({
  margin: 0,
  fontSize: typeScale.sm,
  lineHeight: 1.5,
  color: color.headerMuted,
})

const quickLaunchGrid = css({
  display: 'grid',
  gap: '8px',
})

const quickTile = css({
  appearance: 'none',
  width: '100%',
  textAlign: 'left',
  font: 'inherit',
  display: 'flex',
  alignItems: 'center',
  gap: '12px',
  padding: '11px 13px',
  borderRadius: '6px',
  border: `1px solid ${darkTokens['core.neutral.secondary1']}`,
  background: darkTokens['core.bg.hover'],
  color: color.headerText,
  cursor: 'pointer',
  transition: 'border-color 120ms ease, background-color 120ms ease',
  '&:hover': {
    borderColor: color.headerAccent,
    background: darkTokens['core.neutral.secondary1'],
  },
  '&:focus-visible': { outline: `2px solid ${color.headerAccent}`, outlineOffset: '2px' },
})

const quickTileText = css({
  display: 'grid',
  gap: '2px',
  flex: '1 1 auto',
  minWidth: 0,
})

const quickTileTitle = css({
  fontSize: typeScale.sm,
  fontWeight: 600,
  color: color.headerText,
})

const quickTileSub = css({
  fontSize: typeScale.xs,
  color: color.headerMuted,
})

const bandsWrap = css({
  ...pageBounds,
  width: '100%',
  padding: '0 24px',
  display: 'grid',
  gap: '56px',
  '@media (max-width: 720px)': { padding: '0 16px', gap: '40px' },
})

const band = css({
  display: 'grid',
  gap: '22px',
})

const sectionHead = css({
  display: 'grid',
  gap: '8px',
  maxWidth: '72ch',
})

const sectionH2 = css({
  margin: 0,
  fontSize: tokens['font.size.heading.md'],
  fontWeight: 700,
  lineHeight: 1.2,
  letterSpacing: '-0.02em',
  color: color.text,
})

const sectionSub = css({
  margin: 0,
  fontSize: typeScale.md,
  lineHeight: 1.55,
  color: color.textSecondary,
})

const surfaceGrid = css({
  display: 'grid',
  gap: '16px',
  gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
  '@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
})

const surfaceCard = css({
  padding: '22px',
  display: 'flex',
  flexDirection: 'column',
  gap: '12px',
})

const surfaceHeader = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
})

const cardTitle = css({
  margin: 0,
  fontSize: tokens['font.size.heading.xs'],
  fontWeight: 700,
  color: color.text,
})

const cardSummary = css({
  margin: 0,
  fontSize: typeScale.sm,
  lineHeight: 1.5,
  color: color.textSecondary,
})

const bulletList = css({
  margin: 0,
  paddingLeft: '18px',
  display: 'grid',
  gap: '6px',
  fontSize: typeScale.sm,
  lineHeight: 1.5,
  color: color.text,
})

const bulletItem = css({
  paddingLeft: '2px',
})

const surfaceActions = css({
  marginTop: 'auto',
  paddingTop: '8px',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '12px',
  flexWrap: 'wrap',
})

const cardDocLink = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '5px',
  fontSize: typeScale.sm,
  fontWeight: 600,
  color: color.brand,
  textDecoration: 'none',
  borderRadius: '3px',
  '&:hover': { textDecoration: 'underline', color: color.brandHover },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '2px' },
})

const tableFrame = css({
  overflowX: 'auto',
})

const compareTable = css({
  width: '100%',
  borderCollapse: 'collapse',
  fontSize: typeScale.sm,
  lineHeight: 1.5,
})

const compareTh = css({
  textAlign: 'left',
  padding: '12px 14px',
  background: color.surfaceSubtle,
  borderBottom: `1px solid ${color.border}`,
  fontWeight: 600,
  color: color.text,
  whiteSpace: 'nowrap',
})

const compareRow = css({
  '&:not(:last-child) td': { borderBottom: `1px solid ${color.border}` },
})

const compareRowHighlight = css({
  background: color.brandTint,
  '&:not(:last-child) td': { borderBottom: `1px solid ${color.border}` },
})

const compareTd = css({
  padding: '12px 14px',
  verticalAlign: 'top',
  color: color.text,
})

const rondoHighlightLabel = css({
  color: color.brandHover,
})

const slopeGrid = css({
  display: 'grid',
  gap: '12px',
  gridTemplateColumns: 'repeat(5, minmax(0, 1fr))',
  '@media (max-width: 1080px)': { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' },
  '@media (max-width: 600px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
})

const slopeCard = css({
  padding: '16px',
  display: 'grid',
  gap: '8px',
  alignContent: 'start',
})

const slopeTop = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})

const slopeNum = css({
  fontFamily: font.mono,
  fontSize: typeScale.xs,
  fontWeight: 700,
  color: color.brand,
  padding: '2px 7px',
  borderRadius: density.radiusPill,
  background: color.brandTint,
})

const slopePersona = css({
  fontSize: typeScale.xs,
  color: color.textSecondary,
  fontWeight: 600,
})

const slopeTitle = css({
  margin: 0,
  fontSize: typeScale.md,
  fontWeight: 700,
  color: color.text,
})

const slopeBody = css({
  margin: 0,
  fontSize: typeScale.sm,
  lineHeight: 1.5,
  color: color.textSecondary,
})

const safetyGrid = css({
  display: 'grid',
  gap: '16px',
  gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
  '@media (max-width: 860px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
})

const safetyCard = css({
  padding: '20px',
  display: 'flex',
  alignItems: 'flex-start',
  gap: '14px',
})

const safetyIconBox = css({
  width: '36px',
  height: '36px',
  borderRadius: '8px',
  background: color.brandTint,
  display: 'grid',
  placeItems: 'center',
  flexShrink: 0,
})

const safetyCopy = css({
  display: 'grid',
  gap: '6px',
})

const safetyTitle = css({
  margin: 0,
  fontSize: typeScale.md,
  fontWeight: 700,
  color: color.text,
})

const safetyBody = css({
  margin: 0,
  fontSize: typeScale.sm,
  lineHeight: 1.55,
  color: color.textSecondary,
})

const sdkCard = css({
  padding: '28px',
  display: 'grid',
  gap: '18px',
  background: `linear-gradient(135deg, ${color.surface} 0%, ${color.surfaceSubtle} 100%)`,
})

const sdkTop = css({
  display: 'flex',
  alignItems: 'flex-start',
  justifyContent: 'space-between',
  gap: '20px',
  flexWrap: 'wrap',
})

const sdkCopy = css({
  display: 'grid',
  gap: '10px',
  maxWidth: '64ch',
  justifyItems: 'start',
})

const sdkTitle = css({
  margin: 0,
  fontSize: tokens['font.size.heading.sm'],
  fontWeight: 700,
  lineHeight: 1.25,
  color: color.text,
})

const installBox = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '10px',
  padding: '8px 10px 8px 14px',
  borderRadius: '6px',
  border: `1px solid ${color.borderStrong}`,
  background: color.surface,
})

const installCode = css({
  fontFamily: font.mono,
  fontSize: typeScale.sm,
  color: color.text,
})

const subpathRow = css({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '8px',
})

const subpathChip = css({
  fontFamily: font.mono,
  fontSize: typeScale.xs,
  padding: '4px 9px',
  borderRadius: '5px',
  background: color.surface,
  border: `1px solid ${color.border}`,
  color: color.text,
})

const sdkActions = css({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '10px',
})

const footerShell = css({
  borderTop: `1px solid ${color.border}`,
  background: color.surface,
  padding: '28px 24px 36px',
})

const footerInner = css({
  ...pageBounds,
  display: 'flex',
  alignItems: 'flex-start',
  justifyContent: 'space-between',
  gap: '24px',
  flexWrap: 'wrap',
})

const footerBrand = css({
  display: 'grid',
  gap: '10px',
  maxWidth: '72ch',
})

const footerLogoRow = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '8px',
})

const footerWord = css({
  fontSize: typeScale.md,
  fontWeight: 700,
  color: color.text,
})

const footerMuted = css({
  fontSize: typeScale.xs,
  color: color.textSecondary,
})

const footerDisclaimer = css({
  margin: 0,
  fontSize: typeScale.xs,
  lineHeight: 1.55,
  color: color.textSecondary,
})

const footerLinks = css({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '16px',
  alignItems: 'center',
})
