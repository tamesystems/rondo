import { css, on, type Handle, type RemixNode } from 'remix/component'

import {
  Button,
  card,
  color,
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
import { OrchestrationMap } from './OrchestrationMap.tsx'
import { docHref, isModifiedClick, studioHref } from './router.ts'

export interface HomePageProps {
  readonly onNavigate: (href: string) => void
}

type Navigate = HomePageProps['onNavigate']

const HERO_LEAD =
  'See what each one touches, how DV, PY, and PD differ, and which failures came back as success. Then turn them into Classic Pages, exception queues, scanner apps, and Ignition HMIs, with no custom base code.'
const HERO_NOTE = 'Open source · Alpha · No JD Edwards server needed to try it'

const LEVELS: readonly { readonly title: string; readonly detail: string }[] = [
  {
    title: 'Understand',
    detail: 'Map every Orchestration you inherited, with its forms, tables, and UBEs.',
  },
  {
    title: 'Edit and test',
    detail: 'Change all 19 component types, review the diff in Git, and test before you promote.',
  },
  {
    title: 'Work the exceptions',
    detail: 'Replace Data Browser, Excel, and re-keying with a live queue people can act on.',
  },
  {
    title: 'Ship the app',
    detail: 'One build for EnterpriseOne, Zebra and Honeywell scanners, and Ignition.',
  },
  {
    title: 'Own the code',
    detail: 'Package a Classic Page zip for OMW, or move the app into your own Git repository.',
  },
]

const STOPPED_TRANSFERS: readonly {
  readonly lot: string
  readonly item: string
  readonly move: string
  readonly needed: string
  readonly available: string
  readonly icon: IconName
  readonly reason: string
  readonly action: string
}[] = [
  {
    lot: '0048213',
    item: '00210',
    move: '1.A.1 → 3.C.2',
    needed: '240',
    available: '180',
    icon: 'alert',
    reason: 'Short by 60',
    action: 'Split transfer',
  },
  {
    lot: '0048377',
    item: '00210',
    move: '1.A.4 → 3.C.2',
    needed: '96',
    available: '96',
    icon: 'lock',
    reason: 'Quality hold',
    action: 'Pick another lot',
  },
  {
    lot: '0047990',
    item: '00655',
    move: '2.B.1 → 3.A.1',
    needed: '40',
    available: '0',
    icon: 'alert',
    reason: 'None on hand',
    action: 'Find stock',
  },
]

const APP_TARGETS: readonly {
  readonly title: string
  readonly detail: string
  readonly action: string
  readonly href: string
}[] = [
  {
    title: 'Inside EnterpriseOne',
    detail:
      'A Classic Page for work that outgrew Form Extensions and CafeOne. No extra server and no second sign-in.',
    action: 'Try a desktop app',
    href: studioHref(),
  },
  {
    title: 'On Zebra and Honeywell scanners',
    detail:
      'Large targets for a 4-inch screen, work that survives a dead zone, and ZPL labels sent straight to the printer.',
    action: 'Try the scanner preview',
    href: studioHref({ preview: 'handheld' }),
  },
  {
    title: 'On Ignition 8.3 HMIs',
    detail:
      'The Gateway stands between the line and the ERP. Bad tag quality blocks a posting instead of sending a zero.',
    action: 'Try the Ignition preview',
    href: studioHref({ preview: 'ignition' }),
  },
]

const OUTCOMES: readonly {
  readonly reply: string
  readonly tone: Tone
  readonly icon: IconName
  readonly label: string
  readonly next: string
}[] = [
  {
    reply: 'JD Edwards confirms the transfer',
    tone: 'success',
    icon: 'checkCircle',
    label: 'Confirmed',
    next: 'The ZPL label prints.',
  },
  {
    reply: 'JD Edwards says success, but nothing posted',
    tone: 'warning',
    icon: 'alert',
    label: 'Unconfirmed',
    next: 'Rondo catches it and holds the row for review.',
  },
  {
    reply: 'The Wi-Fi drops mid-transfer',
    tone: 'warning',
    icon: 'alert',
    label: 'Unconfirmed',
    next: 'The row waits. Nobody posts it twice by accident.',
  },
  {
    reply: 'The lot is short',
    tone: 'danger',
    icon: 'xCircle',
    label: 'Rejected',
    next: 'Nothing posted. Fix the quantity and send it again.',
  },
]

const CNC_QUESTIONS: readonly { readonly question: string; readonly answer: string }[] = [
  {
    question: 'Is there another server to run?',
    answer:
      'Not for Classic Pages. They upload as a zip and run inside EnterpriseOne. Scanner apps run on the device, and Ignition apps run on your Gateway.',
  },
  {
    question: 'Whose security applies?',
    answer:
      'Yours. People use their EnterpriseOne sign-in and role, and JD Edwards decides what they can see and post.',
  },
  {
    question: 'Can someone change PD by accident?',
    answer:
      'Orchestration edits are allowed in DV and blocked in PY and PD unless an administrator opens them.',
  },
  {
    question: 'How do changes get promoted?',
    answer:
      'DV → PY → PD, through the UDO and OMW steps you already use. Rondo lists the objects that have to move together.',
  },
  {
    question: 'How do I know the map is complete?',
    answer:
      'Rondo marks where the trail stops, such as logic inside a C business function. You see the gap instead of finding it in PD.',
  },
  {
    question: 'Does it replace our financial reports?',
    answer:
      'No. Keep the tools you have for statements and customer documents. Rondo is for lists people act on.',
  },
]

const START_BODY =
  'Explore the sample in your browser, then connect your DV environment when you are ready.'

const INSTALL_COMMAND = 'pnpm add @tamesystems/jde'
const APPS_LEAD =
  'Turn that same transfer into a scanner app for the aisle and a live queue for the lots that need a decision. No more exporting Data Browser to Excel and re‑keying rows one by one.'
const OUTCOMES_LEAD =
  'Rondo saves each transaction before sending it, and calls it done only when JD Edwards confirms it. Anything in doubt waits for a person.'
const SDK_BODY =
  'Sign-in, AIS calls, JD Edwards data types, and safe writes, without adopting the rest of Rondo.'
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
      <Icon name="arrowRight" size={14} />
    </a>
  )
}

function renderHero(onNavigate: Navigate): RemixNode {
  return (
    <section mix={heroSection}>
      <div mix={heroInner}>
        <h1 mix={heroTitle}>
          <span mix={heroLine}>Understand every JD Edwards Orchestration you own.</span>{' '}
          <span mix={heroLine}>Build the apps your teams actually need.</span>
        </h1>
        <div mix={heroIntro}>
          <p mix={heroLead}>{HERO_LEAD}</p>
          <div mix={heroSide}>
            <div mix={heroActions}>
              <Button onPress={() => onNavigate(studioHref({ mode: 'orchestrator' }))}>
                Open the sample Orchestration
              </Button>
              <Button variant="secondary" onPress={() => onNavigate(studioHref())}>
                Try a sample app
              </Button>
            </div>
            <p mix={heroNote}>{HERO_NOTE}</p>
          </div>
        </div>
        <OrchestrationMap />
      </div>
    </section>
  )
}

function renderLevels(): RemixNode {
  return (
    <section mix={band}>
      <h2 mix={sectionH2}>Start read-only. Go further when you’re ready.</h2>
      <ol mix={levelList}>
        {LEVELS.map((level, index) => (
          <li key={level.title} mix={levelItem}>
            <span aria-hidden="true" mix={levelNumber}>
              {index + 1}
            </span>
            <h3 mix={itemTitle}>{level.title}</h3>
            <p mix={itemBody}>{level.detail}</p>
          </li>
        ))}
      </ol>
    </section>
  )
}

function renderDesktopApp(): RemixNode {
  return (
    <div mix={[card, desktopFrame]}>
      <div mix={desktopTop}>
        <strong mix={itemTitle}>Transfers that need a decision</strong>
        <span mix={mutedSmall}>EnterpriseOne Classic Page</span>
      </div>
      <div
        role="region"
        tabIndex={0}
        aria-label="Transfers that need a decision"
        data-scroll
        mix={tableScroll}
      >
        <table mix={queueTable}>
          <thead>
            <tr>
              <th mix={queueTh}>Lot</th>
              <th mix={[queueTh, hideMedium]}>Item</th>
              <th mix={[queueTh, hideNarrow]}>From → to</th>
              <th mix={[queueTh, numeric]}>Needed</th>
              <th mix={[queueTh, numeric, hideNarrow]}>Available</th>
              <th mix={queueTh}>Why it stopped</th>
              <th mix={[queueTh, hideNarrow]}>Next step</th>
            </tr>
          </thead>
          <tbody>
            {STOPPED_TRANSFERS.map((row) => (
              <tr key={row.lot}>
                <td mix={[queueTd, strongCell]}>{row.lot}</td>
                <td mix={[queueTd, hideMedium]}>{row.item}</td>
                <td mix={[queueTd, hideNarrow]}>{row.move}</td>
                <td mix={[queueTd, numeric]}>{row.needed}</td>
                <td mix={[queueTd, numeric, hideNarrow]}>{row.available}</td>
                <td mix={queueTd}>
                  <StatusBadge tone="warning" icon={row.icon} label={row.reason} />
                </td>
                <td mix={[queueTd, hideNarrow]}>
                  <span mix={mockAction}>{row.action}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div mix={desktopFoot}>
        <span>3 stopped · 41 posted today</span>
        <span>Branch/plant 00030</span>
      </div>
    </div>
  )
}

function renderScannerApp(): RemixNode {
  return (
    <div mix={scannerFrame}>
      <div mix={scannerScreen}>
        <strong mix={itemTitle}>Transfer a lot</strong>
        <span mix={scannerField}>
          <Icon name="check" size={18} color={color.brand} />
          <strong mix={strongCell}>0048102</strong>
          Scanned
        </span>
        <dl mix={scannerFacts}>
          <dt>Item</dt>
          <dd mix={scannerValue}>00210</dd>
          <dt>From</dt>
          <dd mix={scannerValue}>1.A.2</dd>
          <dt>To</dt>
          <dd mix={scannerValue}>3.C.2</dd>
          <dt>Quantity</dt>
          <dd mix={scannerValue}>120 EA</dd>
        </dl>
        <span mix={scannerAction}>Post transfer</span>
      </div>
    </div>
  )
}

function renderApps(onNavigate: Navigate): RemixNode {
  return (
    <section mix={band}>
      <div mix={sectionHead}>
        <h2 mix={sectionH2}>One screen for the job, without custom base code.</h2>
        <p mix={sectionSub}>{APPS_LEAD}</p>
      </div>
      <div mix={appStage}>
        {renderDesktopApp()}
        {renderScannerApp()}
      </div>
      <div mix={threeUp}>
        {APP_TARGETS.map((target) => (
          <div key={target.title} mix={stackItem}>
            <h3 mix={itemTitle}>{target.title}</h3>
            <p mix={itemBody}>{target.detail}</p>
            {renderInternalAnchor(target.href, target.action, onNavigate)}
          </div>
        ))}
      </div>
    </section>
  )
}

function renderOutcomes(): RemixNode {
  return (
    <section mix={[band, splitBand]}>
      <div mix={sectionHead}>
        <h2 mix={sectionH2}>Never silently double‑post when the Wi-Fi drops.</h2>
        <p mix={sectionSub}>{OUTCOMES_LEAD}</p>
      </div>
      <ul mix={[card, outcomeList]}>
        {OUTCOMES.map((outcome) => (
          <li key={outcome.reply} mix={outcomeRow}>
            <span mix={outcomeReply}>{outcome.reply}</span>
            <span>
              <StatusBadge tone={outcome.tone} icon={outcome.icon} label={outcome.label} />
            </span>
            <span mix={itemBody}>{outcome.next}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

function renderCncQuestions(): RemixNode {
  return (
    <section mix={[band, splitBand]}>
      <div mix={sectionHead}>
        <h2 mix={sectionH2}>Your security, your servers, your promotion path.</h2>
      </div>
      <dl mix={questionGrid}>
        {CNC_QUESTIONS.map((item) => (
          <div key={item.question} mix={stackItem}>
            <dt mix={itemTitle}>{item.question}</dt>
            <dd mix={[itemBody, noMargin]}>{item.answer}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

function renderStart(onNavigate: Navigate): RemixNode {
  return (
    <section mix={startBand}>
      <div mix={sectionHead}>
        <h2 mix={sectionH2}>Start with the Orchestration nobody wants to touch.</h2>
        <p mix={sectionSub}>{START_BODY}</p>
      </div>
      <div mix={heroActions}>
        <Button onPress={() => onNavigate(studioHref({ mode: 'orchestrator' }))}>
          Open the sample Orchestration
        </Button>
        <Button variant="secondary" onPress={() => onNavigate('/docs')}>
          Read the docs
        </Button>
      </div>
    </section>
  )
}

function renderSdkSection(
  copiedCmd: boolean,
  onCopyCmd: () => void,
  onNavigate: Navigate,
): RemixNode {
  return (
    <section mix={sdkBand}>
      <div mix={sectionHead}>
        <h2 mix={sdkTitle}>Writing your own JD Edwards code?</h2>
        <p mix={sectionSub}>{SDK_BODY}</p>
      </div>
      <div mix={sdkSide}>
        <div mix={installBox}>
          <code mix={installCode}>{INSTALL_COMMAND}</code>
          <Button size="sm" variant="secondary" onPress={onCopyCmd}>
            <Icon name={copiedCmd ? 'check' : 'copy'} size={13} />
            {copiedCmd ? 'Copied' : 'Copy'}
          </Button>
        </div>
        {renderInternalAnchor(docHref('jde-sdk'), 'Read the SDK guide', onNavigate)}
      </div>
    </section>
  )
}

function renderFooter(onNavigate: Navigate): RemixNode {
  return (
    <footer mix={footerShell}>
      <div mix={footerInner}>
        <div mix={footerBrand}>
          <span mix={footerLogoRow}>
            <RondoMark size={18} tone="mono" />
            <strong mix={itemTitle}>Rondo</strong>
            <span mix={mutedSmall}>by Tame Systems · MIT License</span>
          </span>
          <p mix={footerDisclaimer}>{TRADEMARK_NOTICE}</p>
        </div>
        <div mix={footerLinks}>
          {renderInternalAnchor('/docs', 'Documentation', onNavigate)}
          {renderInternalAnchor(studioHref(), 'Studio', onNavigate)}
          <a href={GITHUB_REPO_URL} target="_blank" rel="noopener noreferrer" mix={textLink}>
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
  const showCopied = () => {
    if (handle.signal.aborted) {
      return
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
  // Say "Copied" only after the browser confirms it; the command stays selectable either way.
  const copyInstallCmd = () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard !== undefined) {
      void navigator.clipboard.writeText(INSTALL_COMMAND).then(showCopied, () => undefined)
    }
  }

  return () => {
    const { onNavigate } = handle.props
    return (
      <div>
        {renderHero(onNavigate)}
        <div mix={bandsWrap}>
          {renderLevels()}
          {renderApps(onNavigate)}
          {renderOutcomes()}
          {renderCncQuestions()}
          {renderStart(onNavigate)}
          {renderSdkSection(copiedCmd, copyInstallCmd, onNavigate)}
        </div>
        {renderFooter(onNavigate)}
      </div>
    )
  }
}

const NARROW = '@media (max-width: 720px)'
const MEDIUM = '@media (max-width: 1000px)'

const heroSection = css({
  background: color.surface,
  borderBottom: `1px solid ${color.border}`,
  padding: '48px 0',
  [NARROW]: { padding: '32px 0' },
})

const heroInner = css({
  ...pageBounds,
  padding: '0 24px',
  display: 'grid',
  gap: '24px',
  [NARROW]: { padding: '0 16px' },
})

const heroTitle = css({
  margin: 0,
  fontSize: tokens['font.size.heading.2xl'],
  fontWeight: 700,
  lineHeight: 1.15,
  letterSpacing: '-0.025em',
  textWrap: 'balance',
  color: color.text,
  [MEDIUM]: { fontSize: tokens['font.size.heading.lg'] },
  [NARROW]: { fontSize: tokens['font.size.heading.md'] },
})

const heroLine = css({ display: 'block' })

const heroIntro = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) auto',
  gap: '20px 48px',
  alignItems: 'start',
  [MEDIUM]: { gridTemplateColumns: 'minmax(0, 1fr)' },
})

const heroLead = css({
  margin: 0,
  fontSize: tokens['font.size.body.lg'],
  lineHeight: 1.55,
  color: color.textSecondary,
  maxWidth: '76ch',
})

const heroSide = css({ display: 'grid', gap: '10px' })

const heroActions = css({ display: 'flex', flexWrap: 'wrap', gap: '10px' })

const heroNote = css({ margin: 0, fontSize: typeScale.sm, color: color.textSecondary })

const bandsWrap = css({
  ...pageBounds,
  padding: '64px 24px',
  display: 'grid',
  gap: '80px',
  [NARROW]: { padding: '40px 16px', gap: '56px' },
})

const band = css({ display: 'grid', gap: '24px', minWidth: 0 })

const splitBand = css({
  gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 2fr)',
  gap: '24px 48px',
  alignItems: 'start',
  [MEDIUM]: { gridTemplateColumns: 'minmax(0, 1fr)' },
})

const sectionHead = css({ display: 'grid', gap: '8px', maxWidth: '72ch' })

const sectionH2 = css({
  margin: 0,
  fontSize: tokens['font.size.heading.md'],
  fontWeight: 700,
  lineHeight: 1.2,
  letterSpacing: '-0.02em',
  textWrap: 'balance',
  color: color.text,
  [NARROW]: { fontSize: tokens['font.size.heading.sm'] },
})

const sectionSub = css({
  margin: 0,
  fontSize: typeScale.md,
  lineHeight: 1.55,
  color: color.textSecondary,
})

const itemTitle = css({
  margin: 0,
  fontSize: typeScale.md,
  fontWeight: 700,
  lineHeight: 1.35,
  color: color.text,
})

const itemBody = css({
  margin: 0,
  fontSize: typeScale.md,
  lineHeight: 1.5,
  color: color.textSecondary,
})

const noMargin = css({ margin: 0 })

const mutedSmall = css({ fontSize: typeScale.sm, color: color.textSecondary })

const stackItem = css({ display: 'grid', gap: '6px', alignContent: 'start', justifyItems: 'start' })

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

const levelList = css({
  listStyle: 'none',
  margin: 0,
  padding: 0,
  display: 'grid',
  gap: '24px',
  gridTemplateColumns: 'repeat(5, minmax(0, 1fr))',
  [MEDIUM]: { gridTemplateColumns: 'minmax(0, 1fr)', gap: '0' },
})

const levelItem = css({
  display: 'grid',
  gap: '6px',
  alignContent: 'start',
  paddingTop: '14px',
  borderTop: `2px solid ${color.borderStrong}`,
  '&:first-child': { borderTopColor: color.brand },
  [MEDIUM]: {
    gridTemplateColumns: '28px minmax(0, 1fr)',
    padding: '14px 0',
    borderTop: `1px solid ${color.border}`,
    '& > p': { gridColumn: 2 },
  },
})

const levelNumber = css({
  fontFamily: font.mono,
  fontSize: typeScale.md,
  fontWeight: 700,
  lineHeight: 1.35,
  color: color.brand,
})

const appStage = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) 280px',
  gap: '32px',
  alignItems: 'center',
  [MEDIUM]: { gridTemplateColumns: 'minmax(0, 1fr)', justifyItems: 'center' },
})

const desktopFrame = css({ width: '100%', minWidth: 0, overflow: 'hidden' })

const desktopTop = css({
  display: 'flex',
  flexWrap: 'wrap',
  justifyContent: 'space-between',
  alignItems: 'baseline',
  gap: '2px 16px',
  padding: '14px 20px',
  borderBottom: `1px solid ${color.border}`,
})

const desktopFoot = css({
  display: 'flex',
  flexWrap: 'wrap',
  justifyContent: 'space-between',
  gap: '2px 16px',
  padding: '14px 20px',
  fontSize: typeScale.md,
  color: color.textSecondary,
  background: color.surfaceSubtle,
})

const tableScroll = css({
  overflowX: 'auto',
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '-2px' },
})

const queueTable = css({
  width: '100%',
  borderCollapse: 'collapse',
  fontSize: typeScale.md,
  fontVariantNumeric: 'tabular-nums',
})

const queueTh = css({
  whiteSpace: 'nowrap',
  textAlign: 'left',
  padding: '10px 14px',
  '&:first-child': { paddingLeft: '20px' },
  fontSize: typeScale.sm,
  fontWeight: 600,
  color: color.textSecondary,
  background: color.surfaceSubtle,
  [NARROW]: { padding: '10px 12px' },
})

const queueTd = css({
  whiteSpace: 'nowrap',
  padding: '16px 14px',
  '&:first-child': { paddingLeft: '20px' },
  borderBottom: `1px solid ${color.border}`,
  color: color.text,
  [NARROW]: { padding: '12px' },
})

const numeric = css({ textAlign: 'right' })

const strongCell = css({ fontWeight: 700, color: color.text })

const scannerFrame = css({
  width: '280px',
  boxSizing: 'border-box',
  padding: '14px 10px',
  borderRadius: '20px',
  background: color.headerBg,
  border: `1px solid ${color.headerBorder}`,
  boxShadow: elevation.md,
})

const scannerScreen = css({
  display: 'grid',
  gap: '10px',
  padding: '14px 12px',
  borderRadius: '8px',
  background: color.surface,
})

const scannerField = css({
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  minHeight: '48px',
  padding: '0 12px',
  border: `2px solid ${color.brand}`,
  borderRadius: density.radiusControl,
  fontSize: typeScale.md,
  color: color.textSecondary,
})

const scannerFacts = css({
  margin: 0,
  display: 'grid',
  gridTemplateColumns: 'auto 1fr',
  gap: '8px 16px',
  fontSize: typeScale.md,
  color: color.textSecondary,
  fontVariantNumeric: 'tabular-nums',
})

const scannerValue = css({ margin: 0, textAlign: 'right', fontWeight: 700, color: color.text })

const scannerAction = css({
  display: 'grid',
  placeItems: 'center',
  minHeight: '52px',
  borderRadius: density.radiusControl,
  background: color.action,
  color: color.actionText,
  fontSize: typeScale.md,
  fontWeight: 700,
})

const mockAction = css({ fontWeight: 600, color: color.brand, whiteSpace: 'nowrap' })

const hideMedium = css({ [MEDIUM]: { display: 'none' } })

const hideNarrow = css({ [NARROW]: { display: 'none' } })

const threeUp = css({
  display: 'grid',
  gap: '32px',
  gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
  [MEDIUM]: { gridTemplateColumns: 'minmax(0, 1fr)', gap: '20px' },
})

const outcomeList = css({ listStyle: 'none', margin: 0, padding: 0 })

const outcomeRow = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1.1fr) 130px minmax(0, 1fr)',
  gap: '6px 20px',
  alignItems: 'center',
  padding: '16px 20px',
  '&:not(:last-child)': { borderBottom: `1px solid ${color.border}` },
  [NARROW]: { gridTemplateColumns: 'minmax(0, 1fr)', padding: '14px 16px' },
})

const outcomeReply = css({ fontSize: typeScale.md, fontWeight: 600, color: color.text })

const questionGrid = css({
  margin: 0,
  display: 'grid',
  gap: '28px 40px',
  gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
  [NARROW]: { gridTemplateColumns: 'minmax(0, 1fr)', gap: '20px' },
})

const startBand = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '20px 48px',
  padding: '32px',
  borderRadius: density.radiusCard,
  background: color.brandTint,
  [NARROW]: { padding: '24px 16px' },
})

const sdkBand = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '20px 48px',
})

const sdkTitle = css({
  margin: 0,
  fontSize: tokens['font.size.heading.xs'],
  fontWeight: 700,
  lineHeight: 1.25,
  color: color.text,
})

const sdkSide = css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px 20px' })

const installBox = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '10px',
  padding: '8px 10px 8px 14px',
  borderRadius: '6px',
  border: `1px solid ${color.borderStrong}`,
  background: color.surface,
})

const installCode = css({ fontFamily: font.mono, fontSize: typeScale.sm, color: color.text })

const footerShell = css({
  borderTop: `1px solid ${color.border}`,
  background: color.surface,
  padding: '28px 0 36px',
})

const footerInner = css({
  ...pageBounds,
  padding: '0 24px',
  [NARROW]: { padding: '0 16px' },
  display: 'flex',
  alignItems: 'flex-start',
  justifyContent: 'space-between',
  gap: '24px',
  flexWrap: 'wrap',
})

const footerBrand = css({ display: 'grid', gap: '10px', maxWidth: '72ch' })

const footerLogoRow = css({ display: 'inline-flex', alignItems: 'center', gap: '8px' })

const footerDisclaimer = css({
  margin: 0,
  fontSize: typeScale.xs,
  lineHeight: 1.55,
  color: color.textSecondary,
})

const footerLinks = css({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '4px 16px',
  alignItems: 'center',
})
