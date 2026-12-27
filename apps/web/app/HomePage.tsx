import { css, on, type Handle, type RemixNode } from 'remix/component'

import {
  Button,
  color,
  density,
  Icon,
  pageBounds,
  RondoMark,
  tokens,
  typeScale,
} from '@tamesystems/rondo-ui'

import { GITHUB_REPO_URL } from './docs-catalog.ts'
import {
  renderDesktopPicture,
  renderEnvironmentPicture,
  renderHmiPicture,
  renderMapPicture,
  renderProofPicture,
  renderScannerPicture,
  renderSoftwarePicture,
} from './HomePictures.tsx'
import { docHref, isModifiedClick, STUDIO_IMPACT_HREF } from './router.ts'

export interface HomePageProps {
  readonly onNavigate: (href: string) => void
}

type Navigate = HomePageProps['onNavigate']

interface Fact {
  readonly title: string
  readonly detail: string
}

const HERO_VALUE =
  'Start read-only in minutes across all 19 Orchestrator UDO families, with no extra servers and no custom base code.'

const PLATFORM_FIT =
  'JD Edwards EnterpriseOne 9.2 · Tools 9.2.26+ · AIS and Orchestrator active · MIT open source'

const UNDERSTAND: readonly Fact[] = [
  {
    title: 'All 19 UDO families',
    detail: 'Every Orchestrator component type, in one read-only map',
  },
  { title: 'Past the P980011 gaps', detail: 'Follows the steps that cross-reference leaves out' },
  { title: 'No F9524840 blob parsing', detail: 'Reads each definition without a custom parser' },
  { title: 'Down to root objects', detail: 'P4113, F4111, R* reports, and B* business functions' },
]

const COMPARE: readonly Fact[] = [
  { title: 'Semantic DV-vs-PY diffs', detail: 'Compared by what each step does, not by XML line' },
  { title: 'Gaps called out', detail: 'A component missing in PD shows before you promote' },
]

const AUTHOR: readonly Fact[] = [
  {
    title: 'Lossless edits',
    detail: 'All 19 families round-trip unchanged on Tools 9.2.26.2',
  },
  {
    title: 'Semantic Git diffs',
    detail: 'Review a changed step as a changed step, in your own Git',
  },
  { title: 'Contract test suites', detail: 'Pin the inputs and outputs your callers depend on' },
  { title: 'PY and PD write guards', detail: 'Writes outside DV start blocked' },
]

const SILENT: readonly Fact[] = [
  {
    title: 'HTTP 200 / jde__status: SUCCESS',
    detail: 'Not done until JD Edwards shows what posted',
  },
  { title: 'No blind retries', detail: 'An unconfirmed write waits for a person to check' },
]

const DESKTOP: readonly Fact[] = [
  { title: 'Clean Excel exports', detail: 'Display decimals applied, leading zeros kept' },
  { title: 'Live UDC labels', detail: 'Dropdowns read codes and descriptions from JD Edwards' },
  { title: '1-click actions', detail: 'Act on a row without leaving the queue' },
  { title: 'Inline UBE PDFs', detail: 'Launch a report and read its output in place' },
]

const SCANNER: readonly Fact[] = [
  {
    title: '4-inch scanners, offline SQLite',
    detail: 'Saved on device first; writes opt in via MDM',
  },
  { title: 'Zebra ZPL over port 9100', detail: 'Labels print only after JD Edwards confirms' },
  { title: 'F00165 Media Object photos', detail: 'Attached natively, with no shared folder' },
  { title: 'F4111 stays clean', detail: 'A dropped connection is held for review, never re-sent' },
]

const HMI: readonly Fact[] = [
  {
    title: 'Local Gateway SQLite',
    detail: 'Stations checkpoint locally, decoupled from JD Edwards',
  },
  { title: 'OPC-UA tag-quality gates', detail: 'A tag that is not Good blocks the write' },
  { title: 'Gateway station locks', detail: 'One station posts at a time' },
  {
    title: 'Post-commit PLC handshake',
    detail: 'The PLC hears back only after JD Edwards confirms',
  },
]

const INHERITED: readonly Fact[] = [
  { title: 'Sign-in', detail: 'The users and roles you have' },
  { title: 'Security', detail: 'F00950 and F00950W still decide' },
  { title: 'Promotion', detail: 'OMW Web (P98220W) and P98220U, DV → PY → PD' },
  { title: 'Hosting', detail: 'One immutable Classic Page .zip' },
]

const BUILT_IN: readonly Fact[] = [
  { title: 'Write guard', detail: 'PY and PD start blocked' },
  { title: 'Open source', detail: 'MIT, in your own Git' },
]

const TRADEMARK_NOTICE =
  'Oracle, JD Edwards, EnterpriseOne, Oracle JET, and Redwood are registered trademarks of Oracle and/or its affiliates. Ignition and Perspective are trademarks of Inductive Automation. Zebra, Honeywell, and other names are trademarks of their owners. Rondo is an independent open-source project and is not affiliated with or endorsed by any of them.'

function renderInternalAnchor(href: string, labelText: string, onNavigate: Navigate): RemixNode {
  return (
    <a
      href={href}
      mix={[
        textLink,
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
    </a>
  )
}

function renderSampleButton(onNavigate: Navigate): RemixNode {
  return (
    <Button onPress={() => onNavigate(STUDIO_IMPACT_HREF)}>
      Open the sample Orchestration
      <Icon name="arrowRight" size={16} />
    </Button>
  )
}

function renderHeading(job: string, statement: string, support: string): RemixNode {
  return (
    <div>
      <p mix={label}>{job}</p>
      <h2 mix={sectionTitle}>
        <span mix={headingLine}>{statement}</span>{' '}
        <span mix={[headingLine, headingSupport]}>{support}</span>
      </h2>
    </div>
  )
}

function renderProof(facts: readonly Fact[], list = proofGrid): RemixNode {
  return (
    <ul mix={list}>
      {facts.map((fact) => (
        <li key={fact.title} mix={proofItem}>
          <strong mix={captionTitle}>{fact.title}</strong>
          <span mix={proofDetail}>{fact.detail}</span>
        </li>
      ))}
    </ul>
  )
}

function renderDevice(
  picture: RemixNode,
  title: string,
  detail: string,
  proof: readonly Fact[],
): RemixNode {
  return (
    <figure mix={device}>
      {picture}
      <figcaption mix={caption}>
        <strong mix={captionTitle}>{title}</strong> {detail}
      </figcaption>
      {renderProof(proof, deviceFacts)}
    </figure>
  )
}

function renderFacts(title: string, facts: readonly Fact[]): RemixNode {
  return (
    <div mix={factGroup}>
      <h3 mix={factHeading}>{title}</h3>
      <ul mix={factGrid}>
        {facts.map((fact) => (
          <li key={fact.title} mix={factTile}>
            <strong mix={captionTitle}>{fact.title}</strong>
            <span mix={caption}>{fact.detail}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

function renderFooter(onNavigate: Navigate): RemixNode {
  return (
    <footer mix={footerShell}>
      <div mix={footerInner}>
        <span mix={footerBrand}>
          <RondoMark size={18} tone="mono" />
          <strong mix={captionTitle}>Rondo</strong>
          <span mix={footerMuted}>Alpha · MIT License</span>
        </span>
        <div mix={footerLinks}>
          {renderInternalAnchor('/docs', 'Docs', onNavigate)}
          {renderInternalAnchor(STUDIO_IMPACT_HREF, 'Studio', onNavigate)}
          {renderInternalAnchor(docHref('jde-sdk'), 'SDK', onNavigate)}
          <a href={GITHUB_REPO_URL} target="_blank" rel="noopener noreferrer" mix={textLink}>
            GitHub
            <Icon name="external" size={13} />
          </a>
        </div>
      </div>
      <div mix={footerInner}>
        <p mix={footerLegal}>{TRADEMARK_NOTICE}</p>
      </div>
    </footer>
  )
}

export function HomePage(handle: Handle<HomePageProps>) {
  return () => {
    const { onNavigate } = handle.props
    return (
      <div mix={page}>
        <div mix={content}>
          <section mix={hero}>
            <h1 mix={heroTitle}>
              <span mix={headingLine}>Understand every JD Edwards Orchestration you own.</span>{' '}
              <span mix={headingLine}>Build the apps your teams actually need.</span>
            </h1>
            <p mix={heroValue}>{HERO_VALUE}</p>
            <div mix={heroAction}>
              {renderSampleButton(onNavigate)}
              <span mix={heroNote}>No JD Edwards server needed</span>
            </div>
            <p mix={heroFit}>{PLATFORM_FIT}</p>
            <div mix={heroPicture}>{renderMapPicture()}</div>
            {renderProof(UNDERSTAND)}
          </section>

          <section mix={section}>
            {renderHeading('Compare', 'See what’s different in PD.', 'Before you promote.')}
            {renderEnvironmentPicture()}
            {renderProof(COMPARE)}
          </section>

          <section mix={section}>
            {renderHeading(
              'Author and test',
              'Build and test Orchestrations like software.',
              'Not fragile clicks.',
            )}
            {renderSoftwarePicture()}
            {renderProof(AUTHOR)}
          </section>

          <section mix={[section, split]}>
            <div mix={proofColumn}>
              {renderHeading('Verify', '“Success” with nothing posted?', 'Rondo catches it.')}
              {renderProof(SILENT)}
            </div>
            {renderProofPicture()}
          </section>

          <section mix={section}>
            {renderHeading('Build apps', 'One build. Every screen.', 'No custom base code.')}
            <div mix={devices}>
              {renderDevice(
                renderDesktopPicture(),
                'EnterpriseOne.',
                'Live operational views and exception queues.',
                DESKTOP,
              )}
              {renderDevice(
                renderScannerPicture(),
                'Zebra and Honeywell.',
                'Keeps working in dead zones.',
                SCANNER,
              )}
              {renderDevice(
                renderHmiPicture(),
                'Ignition 8.3 Perspective.',
                'Bad readings never post.',
                HMI,
              )}
            </div>
          </section>

          <section mix={[section, split]}>
            {renderHeading(
              'Stay inside EnterpriseOne',
              'Nothing new for your CNC to run.',
              'No extra server. No second sign-in.',
            )}
            <div mix={factGroups}>
              {renderFacts('From EnterpriseOne', INHERITED)}
              {renderFacts('From Rondo', BUILT_IN)}
            </div>
          </section>

          <section mix={[section, closing]}>
            {renderHeading('Get started', 'Start with the Orchestration', 'nobody wants to touch.')}
            <div mix={heroAction}>{renderSampleButton(onNavigate)}</div>
          </section>
        </div>
        {renderFooter(onNavigate)}
      </div>
    )
  }
}

const PHONE = '@media (max-width: 720px)'
const STACK = '@media (max-width: 1040px)'
const BESIDE = '@media (min-width: 721px)'
const TABLET = '@media (min-width: 721px) and (max-width: 1040px)'

const page = css({ background: color.surface })

// Marketing copy reads best in a narrower column than the app shell's bounds.
const bounds = { ...pageBounds, maxWidth: '1280px', boxSizing: 'border-box' } as const

const content = css({ ...bounds, padding: '0 24px', [PHONE]: { padding: '0 16px' } })

const hero = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: '28px',
  padding: '72px 0 0',
  // A short laptop window keeps the changed rule, its question and P4113 above the fold.
  [STACK]: { padding: '32px 0 0', gap: '16px' },
  [PHONE]: { padding: '40px 0 0', gap: '24px' },
})

const heroTitle = css({
  margin: 0,
  fontSize: `calc(${tokens['font.size.heading.2xl']} * 1.2)`,
  fontWeight: 700,
  lineHeight: 1.1,
  letterSpacing: '-0.03em',
  textWrap: 'balance',
  color: color.text,
  '@media (max-width: 1240px)': { fontSize: tokens['font.size.heading.2xl'] },
  [STACK]: { fontSize: tokens['font.size.heading.xl'] },
  [PHONE]: { fontSize: tokens['font.size.heading.lg'] },
})

const headingLine = css({ display: 'block' })

const headingSupport = css({ color: color.textSecondary })

const heroValue = css({
  margin: 0,
  fontSize: tokens['font.size.body.xl'],
  lineHeight: 1.45,
  textWrap: 'balance',
  color: color.textSecondary,
  [PHONE]: { fontSize: tokens['font.size.body.lg'] },
})

const heroFit = css({ margin: 0, fontSize: typeScale.sm, fontWeight: 600, color: color.text })

const heroAction = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '10px 20px',
  [PHONE]: { '& > button': { width: '100%', minHeight: '48px' } },
})

const heroNote = css({ fontSize: typeScale.md, color: color.textSecondary })

const heroPicture = css({ marginTop: '12px', [STACK]: { marginTop: '4px' } })

const section = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: '40px',
  padding: '96px 0 0',
  [PHONE]: { gap: '28px', padding: '64px 0 0' },
})

const split = css({
  gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
  alignItems: 'center',
  [STACK]: { gridTemplateColumns: 'minmax(0, 1fr)' },
})

const closing = css({
  justifyItems: 'center',
  textAlign: 'center',
  gap: '28px',
  paddingBottom: '96px',
  [PHONE]: { paddingBottom: '64px', justifyItems: 'stretch' },
})

const label = css({
  margin: '0 0 8px',
  fontSize: typeScale.sm,
  fontWeight: 700,
  color: color.brand,
})

const sectionTitle = css({
  margin: 0,
  fontSize: tokens['font.size.heading.2xl'],
  fontWeight: 700,
  lineHeight: 1.15,
  letterSpacing: '-0.025em',
  textWrap: 'balance',
  color: color.text,
  [PHONE]: { fontSize: tokens['font.size.heading.md'] },
})

const devices = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1.25fr) minmax(0, 0.85fr) minmax(0, 1fr)',
  gap: '24px',
  [STACK]: {
    gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
    '& > :first-child': { gridColumn: '1 / -1' },
  },
  [PHONE]: { gridTemplateColumns: 'minmax(0, 1fr)', gap: '40px' },
})

// Devices that sit beside one another share a picture row, a caption row and four fact rows, so
// their facts line up and their lists end together. At tablet width the first device has a row to itself.
const device = css({
  margin: 0,
  display: 'grid',
  gap: '16px',
  alignContent: 'start',
  [BESIDE]: { gridRow: 'span 6', gridTemplateRows: 'subgrid' },
  [TABLET]: { '&:first-child': { gridRow: 'auto', gridTemplateRows: 'none' } },
})

const caption = css({
  fontSize: tokens['font.size.body.lg'],
  lineHeight: 1.4,
  color: color.textSecondary,
})

const captionTitle = css({
  fontSize: tokens['font.size.body.lg'],
  fontWeight: 600,
  lineHeight: 1.4,
  color: color.text,
})

const proofColumn = css({ display: 'grid', gap: '28px' })

const proofList = {
  listStyle: 'none',
  margin: 0,
  padding: 0,
  display: 'grid',
  gap: '20px 32px',
} as const

const proofGrid = css({
  ...proofList,
  gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
})

// One fact a row on the device's shared rows. Across a whole tablet row, two full rows of two.
const deviceFacts = css({
  ...proofList,
  gridTemplateColumns: 'minmax(0, 1fr)',
  [BESIDE]: { gridRow: 'span 4', gridTemplateRows: 'subgrid' },
  [TABLET]: {
    'figure:first-child > &': {
      gridRow: 'auto',
      gridTemplateRows: 'none',
      gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
    },
  },
})

const proofItem = css({
  display: 'grid',
  gap: '2px',
  alignContent: 'start',
  paddingTop: '12px',
  borderTop: `1px solid ${color.border}`,
})

const proofDetail = css({ fontSize: typeScale.md, lineHeight: 1.45, color: color.textSecondary })

const factGroups = css({ display: 'grid', gap: '28px' })

const factGroup = css({ display: 'grid', gap: '12px' })

const factHeading = css({
  margin: 0,
  fontSize: typeScale.sm,
  fontWeight: 600,
  color: color.textSecondary,
})

const factGrid = css({
  listStyle: 'none',
  margin: 0,
  padding: 0,
  display: 'grid',
  gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
  gap: '12px',
  '@media (max-width: 480px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
})

const factTile = css({
  display: 'grid',
  gap: '2px',
  alignContent: 'start',
  padding: '16px 20px',
  borderRadius: density.radiusCard,
  border: `1px solid ${color.border}`,
})

const footerShell = css({
  display: 'grid',
  gap: '12px',
  borderTop: `1px solid ${color.border}`,
  padding: '28px 0 36px',
})

const footerInner = css({
  ...bounds,
  width: '100%',
  padding: '0 24px',
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '12px 24px',
  [PHONE]: { padding: '0 16px' },
})

const footerBrand = css({ display: 'inline-flex', alignItems: 'center', gap: '8px' })

const footerMuted = css({ fontSize: typeScale.sm, color: color.textSecondary })

// On a phone each link is padded out to a touch target. The group hangs that padding into the
// gutter, so "Docs" starts on the same left edge as the brand above it and the notice below.
const FOOTER_TOUCH_PAD = '10px'

const footerLinks = css({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '4px 24px',
  [PHONE]: { gap: '4px', margin: `0 -${FOOTER_TOUCH_PAD}` },
})

const footerLegal = css({
  margin: 0,
  maxWidth: '100ch',
  fontSize: typeScale.xs,
  lineHeight: 1.55,
  color: color.textSecondary,
})

const textLink = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '5px',
  minHeight: '32px',
  fontSize: typeScale.sm,
  fontWeight: 600,
  color: color.brand,
  textDecoration: 'none',
  borderRadius: '3px',
  [PHONE]: {
    minHeight: '44px',
    minWidth: '44px',
    padding: `0 ${FOOTER_TOUCH_PAD}`,
    justifyContent: 'center',
  },
  '&:hover': { textDecoration: 'underline', color: color.brandHover },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '2px' },
})
