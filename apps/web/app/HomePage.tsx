import { css, on, type Handle, type RemixNode } from 'remix/component'

import {
  Button,
  color,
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
} from './HomePictures.tsx'
import { docHref, isModifiedClick, studioHref } from './router.ts'

export interface HomePageProps {
  readonly onNavigate: (href: string) => void
}

type Navigate = HomePageProps['onNavigate']

interface Fact {
  readonly title: string
  readonly detail: string
}

const INHERITED: readonly Fact[] = [
  { title: 'Sign-in', detail: 'The users and roles you have' },
  { title: 'Security', detail: 'F00950 still decides' },
  { title: 'Promotion', detail: 'OMW, from DV to PY to PD' },
  { title: 'Hosting', detail: 'Runs inside Classic Pages' },
]

const BUILT_IN: readonly Fact[] = [
  { title: 'Write guard', detail: 'PY and PD start blocked' },
  { title: 'Open source', detail: 'MIT, in your own Git' },
]

const TRADEMARK_NOTICE =
  'Oracle, JD Edwards, EnterpriseOne, Oracle JET, and Redwood are registered trademarks of Oracle and/or its affiliates. Ignition and Perspective are trademarks of Inductive Automation. Rondo is an independent open-source project and is not affiliated with or endorsed by Oracle or Inductive Automation.'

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
    <Button
      onPress={() => onNavigate(studioHref({ mode: 'orchestrator', orchestratorTab: 'impact' }))}
    >
      Open the sample Orchestration
      <Icon name="arrowRight" size={16} />
    </Button>
  )
}

function renderHeading(statement: string, support: string): RemixNode {
  return (
    <h2 mix={sectionTitle}>
      <span mix={headingLine}>{statement}</span>{' '}
      <span mix={[headingLine, headingSupport]}>{support}</span>
    </h2>
  )
}

function renderDevice(picture: RemixNode, title: string, detail: string): RemixNode {
  return (
    <figure mix={device}>
      {picture}
      <figcaption mix={caption}>
        <strong mix={captionTitle}>{title}</strong> {detail}
      </figcaption>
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
          {renderInternalAnchor(studioHref(), 'Studio', onNavigate)}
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
            <div mix={heroAction}>
              {renderSampleButton(onNavigate)}
              <span mix={heroNote}>No JD Edwards server needed</span>
            </div>
            <div mix={heroPicture}>{renderMapPicture()}</div>
          </section>

          <section mix={section}>
            {renderHeading('See what’s different in PD.', 'Before you promote.')}
            {renderEnvironmentPicture()}
          </section>

          <section mix={[section, split]}>
            {renderHeading('“Success” with nothing posted?', 'Rondo catches it.')}
            {renderProofPicture()}
          </section>

          <section mix={section}>
            {renderHeading('One build. Every screen.', 'No custom base code.')}
            <div mix={devices}>
              {renderDevice(
                renderDesktopPicture(),
                'EnterpriseOne.',
                'No more exporting to Excel.',
              )}
              {renderDevice(
                renderScannerPicture(),
                'Zebra and Honeywell.',
                'Keeps working in dead zones.',
              )}
              {renderDevice(renderHmiPicture(), 'Ignition.', 'Bad readings never post.')}
            </div>
          </section>

          <section mix={[section, split]}>
            {renderHeading(
              'Nothing new for your CNC to run.',
              'No extra server. No second sign-in.',
            )}
            <div mix={factGroups}>
              {renderFacts('From EnterpriseOne', INHERITED)}
              {renderFacts('From Rondo', BUILT_IN)}
            </div>
          </section>

          <section mix={[section, closing]}>
            {renderHeading('Start with the Orchestration', 'nobody wants to touch.')}
            <div>{renderSampleButton(onNavigate)}</div>
          </section>
        </div>
        {renderFooter(onNavigate)}
      </div>
    )
  }
}

const PHONE = '@media (max-width: 720px)'
const STACK = '@media (max-width: 1040px)'

const page = css({ background: color.surface })

const content = css({ ...pageBounds, padding: '0 24px', [PHONE]: { padding: '0 16px' } })

const hero = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: '28px',
  padding: '72px 0 0',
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
  [PHONE]: { fontSize: tokens['font.size.heading.lg'] },
})

const headingLine = css({ display: 'block' })

const headingSupport = css({ color: color.textSecondary })

const heroAction = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '10px 20px',
})

const heroNote = css({ fontSize: typeScale.md, color: color.textSecondary })

const heroPicture = css({ marginTop: '12px' })

const section = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: '48px',
  padding: '144px 0 0',
  [PHONE]: { gap: '28px', padding: '88px 0 0' },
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
  paddingBottom: '144px',
  [PHONE]: { paddingBottom: '88px' },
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

const device = css({ margin: 0, display: 'grid', gap: '16px', alignContent: 'start' })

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
  borderRadius: '12px',
  border: `1px solid ${color.border}`,
})

const footerShell = css({
  display: 'grid',
  gap: '12px',
  borderTop: `1px solid ${color.border}`,
  padding: '28px 0 36px',
})

const footerInner = css({
  ...pageBounds,
  width: '100%',
  boxSizing: 'border-box',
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

const footerLinks = css({ display: 'flex', flexWrap: 'wrap', gap: '4px 24px' })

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
  '&:hover': { textDecoration: 'underline', color: color.brandHover },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '2px' },
})
