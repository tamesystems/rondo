import { css, type Handle, type RemixNode } from 'remix/component'

import { color, elevation, typeScale } from '@tamesystems/rondo-ui'

/**
 * Miniature animated wireframes for the `+ New` template gallery.
 *
 * Rest and hover states for every animated property live inside `templateMiniTrigger` on purpose:
 * Remix gives each `css()` call its own `@layer rmx.<hash>`, so a later child layer would win
 * over a parent `:hover` rule regardless of specificity. Child styles hold only non-animated
 * geometry and static visuals.
 */

export interface TemplateMiniPreviewProps {
  readonly templateId: string
}

type Styles = Parameters<typeof css>[0]

interface MiniRoleState {
  readonly rest: Styles
  readonly hover: Styles
}

const EASE = 'cubic-bezier(0.16, 1, 0.3, 1)'
const ANIMATED_PROPERTIES = ['transform', 'opacity', 'background-color', 'border-color', 'color']
const MINI_TRANSITION = ANIMATED_PROPERTIES.map((name) => `${name} 0.5s ${EASE}`).join(', ')
const SCRIM = color.scrim
const LIFT_SHADOW = elevation.sm

const ROLES = {
  plusTile: {
    rest: {
      backgroundColor: color.surface,
      borderColor: color.borderStrong,
      transform: 'scale(1)',
    },
    hover: {
      backgroundColor: color.brandTint,
      borderColor: color.brand,
      transform: 'scale(1.14)',
    },
  },
  plusStroke: {
    rest: { backgroundColor: color.textSecondary },
    hover: { backgroundColor: color.brand },
  },
  rowTint: {
    rest: { backgroundColor: color.surface, borderColor: color.border },
    hover: { backgroundColor: color.brandTint, borderColor: color.brand },
  },
  drawer: {
    rest: { opacity: 0, transform: 'translateX(104%)' },
    hover: { opacity: 1, transform: 'translateX(0)' },
  },
  scrim: {
    rest: { opacity: 0 },
    hover: { opacity: 1 },
  },
  modal: {
    rest: { opacity: 0, transform: 'translateY(6px) scale(0.86)' },
    hover: { opacity: 1, transform: 'translateY(0) scale(1)' },
  },
  bulkBar: {
    rest: { backgroundColor: color.borderStrong, borderColor: color.borderStrong },
    hover: { backgroundColor: color.brand, borderColor: color.brand },
  },
  checkbox: {
    rest: { backgroundColor: color.surface, borderColor: color.borderStrong },
    hover: { backgroundColor: color.brand, borderColor: color.brand },
  },
  checkTick: {
    rest: { opacity: 0, transform: 'scale(0.4)' },
    hover: { opacity: 1, transform: 'scale(1)' },
  },
  dropZone: {
    rest: { backgroundColor: color.surface, borderColor: color.borderStrong },
    hover: { backgroundColor: color.brandTint, borderColor: color.brand },
  },
  fileBadge: {
    rest: { opacity: 0.72, transform: 'translateY(-3px) scale(0.95)' },
    hover: { opacity: 1, transform: 'translateY(0) scale(1.05)' },
  },
  risingRow: {
    rest: { opacity: 0.35, transform: 'translateY(4px)' },
    hover: { opacity: 1, transform: 'translateY(0)' },
  },
  stepConnector: {
    rest: { backgroundColor: color.borderStrong },
    hover: { backgroundColor: color.brand },
  },
  stepPill: {
    rest: {
      backgroundColor: color.surface,
      borderColor: color.borderStrong,
      color: color.textSecondary,
    },
    hover: {
      backgroundColor: color.brand,
      borderColor: color.brand,
      color: color.actionText,
    },
  },
  newGridRow: {
    rest: { opacity: 0.25, transform: 'translateY(-5px)' },
    hover: { opacity: 1, transform: 'translateY(0)' },
  },
  chartBar: {
    rest: { transformOrigin: 'left center', transform: 'scaleX(0.42)' },
    hover: { transform: 'scaleX(1)' },
  },
  noteCard: {
    rest: { backgroundColor: color.surfaceSubtle, borderColor: color.border },
    hover: { backgroundColor: color.warningTint, borderColor: color.warning },
  },
} as const satisfies Record<string, MiniRoleState>

type RoleName = keyof typeof ROLES
const ROLE_NAMES = Object.keys(ROLES) as RoleName[]

function buildTemplateTriggerStyles(): Styles {
  const styles: Styles = {
    '& [data-tpl-mini]': { transition: MINI_TRANSITION },
  }
  for (const role of ROLE_NAMES) {
    const def: MiniRoleState = ROLES[role]
    styles[`& [data-tpl-mini="${role}"]`] = def.rest
    styles[`&:hover [data-tpl-mini="${role}"], &:focus-visible [data-tpl-mini="${role}"]`] =
      def.hover
  }
  // Stagger only while entering, so leaving the card settles everything cleanly at once.
  styles['&:hover [data-tpl-step="1"], &:focus-visible [data-tpl-step="1"]'] = {
    transitionDelay: '90ms',
  }
  styles['&:hover [data-tpl-step="2"], &:focus-visible [data-tpl-step="2"]'] = {
    transitionDelay: '180ms',
  }
  styles['&:hover [data-tpl-step="3"], &:focus-visible [data-tpl-step="3"]'] = {
    transitionDelay: '270ms',
  }
  styles['@media (prefers-reduced-motion: reduce)'] = {
    '& [data-tpl-mini]': { transition: 'none' },
  }
  return styles
}

/** Wear this on the template card button: hovering or focusing it plays the preview inside. */
export const templateMiniTrigger = css(buildTemplateTriggerStyles())

function bar(width: string, tone: string = color.borderStrong): RemixNode {
  return <span mix={barBase} style={{ width, backgroundColor: tone }} />
}

function kpiStrip(): RemixNode {
  return (
    <div mix={kpiRow}>
      <span mix={kpiTile}>
        {bar('45%')}
        {bar('62%', color.brand)}
      </span>
      <span mix={kpiTile}>
        {bar('55%')}
        {bar('38%', color.text)}
      </span>
    </div>
  )
}

function renderBlank(): RemixNode {
  return (
    <div mix={blankCanvas}>
      <span mix={plusTile} data-tpl-mini="plusTile">
        <span mix={[plusStroke, plusHorizontal]} data-tpl-mini="plusStroke" />
        <span mix={[plusStroke, plusVertical]} data-tpl-mini="plusStroke" />
      </span>
    </div>
  )
}

function renderLookupDetail(): RemixNode {
  return (
    <div mix={stack}>
      {kpiStrip()}
      <div mix={[rowGeom, rowStatic]}>
        <span mix={searchDot} />
        {bar('46%')}
        <span mix={miniButton} />
      </div>
      <div mix={rowGeom} data-tpl-mini="rowTint">
        {bar('22%')}
        {bar('34%')}
        {bar('16%')}
      </div>
      <div mix={[rowGeom, rowStatic]}>
        {bar('26%')}
        {bar('28%')}
        {bar('18%')}
      </div>
      <div mix={drawer} data-tpl-mini="drawer" data-tpl-step="1">
        {bar('58%', color.brand)}
        {bar('86%')}
        {bar('70%')}
        {bar('78%')}
        <span mix={[miniButton, drawerButton]} />
      </div>
    </div>
  )
}

function formField(labelWidth: string, required: boolean): RemixNode {
  return (
    <span mix={field}>
      <span mix={fieldLabel}>
        {bar(labelWidth)}
        {required ? <span mix={requiredDot} /> : null}
      </span>
      <span mix={fieldInput} />
    </span>
  )
}

function renderGuidedUpdate(): RemixNode {
  return (
    <div mix={stack}>
      <div mix={formGrid}>
        {formField('48%', true)}
        {formField('60%', false)}
        {formField('40%', true)}
        {formField('54%', false)}
      </div>
      <div mix={formFooter}>
        <span mix={miniButton} />
      </div>
      <div mix={scrim} data-tpl-mini="scrim">
        <div mix={modal} data-tpl-mini="modal" data-tpl-step="1">
          {bar('52%', color.text)}
          {bar('90%')}
          {bar('66%')}
          <div mix={modalActions}>
            <span mix={ghostButton} />
            <span mix={miniButton} />
          </div>
        </div>
      </div>
    </div>
  )
}

function approvalRow(step: 1 | 2 | 3, widths: readonly string[]): RemixNode {
  return (
    <div mix={[rowGeom, rowStatic]}>
      <span mix={checkbox} data-tpl-mini="checkbox" data-tpl-step={step}>
        <span mix={checkTick} data-tpl-mini="checkTick" data-tpl-step={step} />
      </span>
      {widths.map((width) => bar(width))}
    </div>
  )
}

function renderBulkApproval(): RemixNode {
  return (
    <div mix={stack}>
      {kpiStrip()}
      <div mix={bulkBar} data-tpl-mini="bulkBar" data-tpl-step="3">
        {bar('30%', color.surface)}
        <span mix={bulkBarChip} />
      </div>
      {approvalRow(1, ['30%', '22%'])}
      {approvalRow(2, ['24%', '28%'])}
      {approvalRow(3, ['34%', '18%'])}
    </div>
  )
}

function renderSpreadsheetUpload(): RemixNode {
  return (
    <div mix={stack}>
      <div mix={dropZone} data-tpl-mini="dropZone">
        <span mix={fileBadge} data-tpl-mini="fileBadge">
          .xlsx
        </span>
        {bar('34%')}
      </div>
      <div mix={[rowGeom, rowStatic]} data-tpl-mini="risingRow" data-tpl-step="1">
        <span mix={okDot} />
        {bar('28%')}
        {bar('36%')}
      </div>
      <div mix={[rowGeom, rowStatic]} data-tpl-mini="risingRow" data-tpl-step="2">
        <span mix={okDot} />
        {bar('34%')}
        {bar('24%')}
      </div>
    </div>
  )
}

function gridLine(widths: readonly string[]): RemixNode {
  return widths.map((width) => <span mix={gridCell}>{bar(width)}</span>)
}

function renderMultiLineEntry(): RemixNode {
  return (
    <div mix={stack}>
      <div mix={stepper}>
        <span mix={[stepPillGeom, stepPillDone]}>1</span>
        <span mix={stepConnector} data-tpl-mini="stepConnector" />
        <span mix={stepPillGeom} data-tpl-mini="stepPill" data-tpl-step="1">
          2
        </span>
        {bar('26%')}
      </div>
      <div mix={[rowGeom, rowStatic]}>
        {bar('24%', color.text)}
        {bar('30%')}
      </div>
      <div mix={entryGrid}>
        <div mix={[gridRow, gridHeadRow]}>{gridLine(['60%', '50%', '40%'])}</div>
        <div mix={gridRow}>{gridLine(['70%', '45%', '55%'])}</div>
        <div mix={[gridRow, newGridRow]} data-tpl-mini="newGridRow" data-tpl-step="2">
          {gridLine(['55%', '65%', '35%'])}
        </div>
      </div>
    </div>
  )
}

function chartBar(width: string, tone: string, step: 1 | 2 | 3): RemixNode {
  return (
    <span
      mix={chartBarBase}
      style={{ width, backgroundColor: tone }}
      data-tpl-mini="chartBar"
      data-tpl-step={step}
    />
  )
}

function renderTriageDashboard(): RemixNode {
  return (
    <div mix={triageSplit}>
      <div mix={triageMain}>
        <div mix={chart}>
          {chartBar('92%', color.brand, 1)}
          {chartBar('64%', color.warning, 2)}
          {chartBar('38%', color.danger, 3)}
        </div>
        <div mix={rowGeom} data-tpl-mini="rowTint">
          <span mix={alertDot} />
          {bar('30%')}
          {bar('24%')}
        </div>
        <div mix={[rowGeom, rowStatic]}>
          <span mix={alertDot} />
          {bar('24%')}
          {bar('32%')}
        </div>
      </div>
      <div mix={triagePane}>
        {bar('64%', color.brand)}
        {bar('88%')}
        {bar('72%')}
        <div mix={noteCard} data-tpl-mini="noteCard" data-tpl-step="2">
          {bar('80%')}
          {bar('54%')}
        </div>
      </div>
    </div>
  )
}

function renderHandheldScan(): RemixNode {
  return (
    <div mix={handheldFrame}>
      <div mix={handheldBezel}>
        <div mix={handheldStatus} />
        <div mix={[rowGeom, handheldScanRow]} data-tpl-mini="rowTint">
          <span mix={barcodeBars} />
          {bar('52%', color.brand)}
        </div>
        <div mix={handheldCards}>
          <div mix={[rowGeom, rowStatic]}>
            {bar('42%')}
            {bar('22%', color.brand)}
          </div>
          <div mix={[rowGeom, rowStatic]} data-tpl-mini="risingRow" data-tpl-step="1">
            {bar('50%')}
            {bar('18%')}
          </div>
        </div>
        <div mix={handheldCta} data-tpl-mini="bulkBar" data-tpl-step="2" />
      </div>
    </div>
  )
}

function renderIgnitionHmi(): RemixNode {
  return (
    <div mix={hmiFrame}>
      <div mix={hmiHeader}>
        <span mix={hmiTagDot} />
        {bar('36%', color.success)}
        <span mix={hmiTagDot} />
        {bar('28%', color.brand)}
      </div>
      <div mix={hmiBody}>
        <div mix={hmiGauge}>
          {bar('45%')}
          <div mix={hmiBarTrack}>
            <span mix={hmiBarFill} data-tpl-mini="chartBar" />
          </div>
          {bar('60%', color.brand)}
        </div>
        <div mix={hmiControls}>
          <span mix={hmiBigBtn} data-tpl-mini="bulkBar" data-tpl-step="1" />
          <span mix={hmiSecBtn} data-tpl-mini="rowTint" data-tpl-step="2" />
        </div>
      </div>
    </div>
  )
}

const PREVIEWS: ReadonlyMap<string, () => RemixNode> = new Map([
  ['blank', renderBlank],
  ['lookup-detail', renderLookupDetail],
  ['guided-update', renderGuidedUpdate],
  ['bulk-approval', renderBulkApproval],
  ['spreadsheet-upload', renderSpreadsheetUpload],
  ['multi-line-entry', renderMultiLineEntry],
  ['triage-dashboard', renderTriageDashboard],
  ['ux-one-workspace', renderTriageDashboard],
  ['handheld-inventory-transfer', renderHandheldScan],
  ['handheld-po-receiving', renderHandheldScan],
  ['handheld-cycle-count', renderHandheldScan],
  ['handheld-item-inquiry', renderHandheldScan],
  ['ignition-wo-completion', renderIgnitionHmi],
  ['ignition-scrap-reporting', renderIgnitionHmi],
  ['ignition-material-issue', renderIgnitionHmi],
  ['ba-customer-onboarding', renderGuidedUpdate],
  ['ba-cam-equipment-inspection', renderHandheldScan],
  ['ba-ap-voucher-exceptions', renderTriageDashboard],
  ['ba-cycle-count-approval', renderBulkApproval],
  ['ba-rfid-ship-confirm', renderHandheldScan],
  ['ba-lot-qa-disposition', renderTriageDashboard],
  ['ba-checkweigher-spc-monitor', renderIgnitionHmi],
  ['ba-supply-chain-cafeone-triage', renderLookupDetail],
])

/** Decorative miniature of a template's workflow. Unknown ids fall back to the blank canvas. */
export function TemplateMiniPreview(handle: Handle<TemplateMiniPreviewProps>) {
  return () => {
    const render = PREVIEWS.get(handle.props.templateId) ?? renderBlank
    return (
      <div mix={stage} aria-hidden="true" data-tpl-stage={handle.props.templateId}>
        {render()}
      </div>
    )
  }
}

const stage = css({
  position: 'relative',
  display: 'block',
  height: '88px',
  padding: '8px',
  boxSizing: 'border-box',
  overflow: 'hidden',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
  pointerEvents: 'none',
  userSelect: 'none',
})
const handheldFrame = css({
  display: 'grid',
  placeItems: 'center',
  height: '100%',
})
const handheldBezel = css({
  width: '66px',
  height: '100%',
  boxSizing: 'border-box',
  padding: '4px 5px',
  borderRadius: '8px',
  border: `2px solid ${color.text}`,
  background: color.surface,
  display: 'grid',
  gridTemplateRows: '3px auto 1fr 10px',
  gap: '4px',
})
const handheldStatus = css({
  width: '18px',
  height: '2px',
  borderRadius: '2px',
  background: color.borderStrong,
  justifySelf: 'center',
})
const handheldScanRow = css({ height: '12px', gap: '4px', padding: '0 4px' })
const barcodeBars = css({
  width: '8px',
  height: '6px',
  borderRadius: '1px',
  background: `repeating-linear-gradient(90deg, ${color.text} 0 1px, transparent 1px 2px)`,
  flexShrink: 0,
})
const handheldCards = css({ display: 'grid', gap: '3px', alignContent: 'start' })
const handheldCta = css({
  height: '10px',
  borderRadius: '3px',
  borderWidth: '1px',
  borderStyle: 'solid',
})
const hmiFrame = css({
  display: 'grid',
  gridTemplateRows: 'auto 1fr',
  gap: '5px',
  height: '100%',
  padding: '5px',
  boxSizing: 'border-box',
  borderRadius: '5px',
  border: `1px solid ${color.borderStrong}`,
  background: color.headerBg,
})
const hmiHeader = css({
  display: 'flex',
  alignItems: 'center',
  gap: '4px',
})
const hmiTagDot = css({
  width: '5px',
  height: '5px',
  borderRadius: '50%',
  background: color.success,
  flexShrink: 0,
})
const hmiBody = css({
  display: 'grid',
  gridTemplateColumns: '1.2fr 0.8fr',
  gap: '5px',
  alignItems: 'stretch',
})
const hmiGauge = css({
  display: 'grid',
  alignContent: 'center',
  gap: '4px',
  padding: '4px 6px',
  borderRadius: '4px',
  background: color.surface,
})
const hmiBarTrack = css({
  height: '6px',
  borderRadius: '3px',
  background: color.surfaceSubtle,
  overflow: 'hidden',
})
const hmiBarFill = css({
  display: 'block',
  width: '82%',
  height: '100%',
  borderRadius: '3px',
  background: color.brand,
})
const hmiControls = css({ display: 'grid', gap: '4px' })
const hmiBigBtn = css({
  display: 'block',
  borderRadius: '4px',
  borderWidth: '1px',
  borderStyle: 'solid',
})
const hmiSecBtn = css({
  display: 'block',
  borderRadius: '4px',
  borderWidth: '1px',
  borderStyle: 'solid',
})
const stack = css({ display: 'grid', alignContent: 'start', gap: '4px', height: '100%' })
const barBase = css({ display: 'block', height: '3px', borderRadius: '2px', flexShrink: 0 })
const rowGeom = css({
  display: 'flex',
  alignItems: 'center',
  gap: '5px',
  height: '11px',
  padding: '0 5px',
  boxSizing: 'border-box',
  borderRadius: '3px',
  borderWidth: '1px',
  borderStyle: 'solid',
})
const rowStatic = css({
  borderColor: color.border,
  backgroundColor: color.surface,
})
const kpiRow = css({ display: 'flex', gap: '4px' })
const kpiTile = css({
  flex: '1 1 0',
  display: 'grid',
  alignContent: 'center',
  gap: '3px',
  height: '15px',
  padding: '0 5px',
  boxSizing: 'border-box',
  borderRadius: '3px',
  border: `1px solid ${color.border}`,
  background: color.surface,
})
const miniButton = css({
  display: 'block',
  width: '18px',
  height: '6px',
  borderRadius: '2px',
  background: color.brand,
  marginLeft: 'auto',
  flexShrink: 0,
})
const ghostButton = css({
  display: 'block',
  width: '16px',
  height: '6px',
  boxSizing: 'border-box',
  borderRadius: '2px',
  border: `1px solid ${color.borderStrong}`,
  background: color.surface,
  marginLeft: 'auto',
})

const blankCanvas = css({
  display: 'grid',
  placeItems: 'center',
  height: '100%',
  boxSizing: 'border-box',
  borderRadius: '4px',
  border: `1px dashed ${color.borderStrong}`,
})
const plusTile = css({
  position: 'relative',
  display: 'block',
  width: '28px',
  height: '28px',
  boxSizing: 'border-box',
  borderRadius: '7px',
  borderWidth: '1px',
  borderStyle: 'solid',
})
const plusStroke = css({
  position: 'absolute',
  top: '50%',
  left: '50%',
  borderRadius: '1px',
})
const plusHorizontal = css({ width: '12px', height: '2px', margin: '-1px 0 0 -6px' })
const plusVertical = css({ width: '2px', height: '12px', margin: '-6px 0 0 -1px' })

const searchDot = css({
  display: 'block',
  width: '5px',
  height: '5px',
  boxSizing: 'border-box',
  borderRadius: '50%',
  border: `1px solid ${color.textSecondary}`,
  flexShrink: 0,
})
const drawer = css({
  position: 'absolute',
  top: 0,
  right: 0,
  bottom: 0,
  width: '44%',
  display: 'grid',
  alignContent: 'start',
  gap: '6px',
  padding: '10px 8px',
  boxSizing: 'border-box',
  borderLeft: `1px solid ${color.borderStrong}`,
  background: color.surface,
  boxShadow: LIFT_SHADOW,
})
const drawerButton = css({ marginLeft: 0, marginTop: '4px' })

const formGrid = css({ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px 8px' })
const field = css({ display: 'grid', gap: '3px', minWidth: 0 })
const fieldLabel = css({ display: 'flex', alignItems: 'center', gap: '3px' })
const requiredDot = css({
  display: 'block',
  width: '3px',
  height: '3px',
  borderRadius: '50%',
  background: color.danger,
  flexShrink: 0,
})
const fieldInput = css({
  display: 'block',
  height: '11px',
  boxSizing: 'border-box',
  borderRadius: '3px',
  border: `1px solid ${color.borderStrong}`,
  background: color.surface,
})
const formFooter = css({ display: 'flex', marginTop: '3px' })
const scrim = css({
  position: 'absolute',
  inset: 0,
  display: 'grid',
  placeItems: 'center',
  background: SCRIM,
})
const modal = css({
  width: '58%',
  display: 'grid',
  gap: '5px',
  padding: '8px',
  boxSizing: 'border-box',
  borderRadius: '5px',
  background: color.surface,
  boxShadow: LIFT_SHADOW,
})
const modalActions = css({ display: 'flex', gap: '4px', marginTop: '2px' })

const bulkBar = css({
  display: 'flex',
  alignItems: 'center',
  gap: '5px',
  height: '11px',
  padding: '0 5px',
  boxSizing: 'border-box',
  borderRadius: '3px',
  borderWidth: '1px',
  borderStyle: 'solid',
})
const bulkBarChip = css({
  display: 'block',
  width: '16px',
  height: '5px',
  borderRadius: '2px',
  background: color.surface,
  marginLeft: 'auto',
})
const checkbox = css({
  display: 'grid',
  placeItems: 'center',
  width: '7px',
  height: '7px',
  boxSizing: 'border-box',
  borderRadius: '2px',
  borderWidth: '1px',
  borderStyle: 'solid',
  flexShrink: 0,
})
const checkTick = css({
  display: 'block',
  width: '3px',
  height: '3px',
  borderRadius: '1px',
  background: color.surface,
})

const dropZone = css({
  display: 'grid',
  justifyItems: 'center',
  alignContent: 'center',
  gap: '4px',
  height: '40px',
  boxSizing: 'border-box',
  borderRadius: '4px',
  borderWidth: '1px',
  borderStyle: 'dashed',
})
const fileBadge = css({
  display: 'block',
  padding: '1px 5px',
  borderRadius: '3px',
  border: `1px solid ${color.success}`,
  background: color.successTint,
  color: color.successText,
  fontSize: typeScale.xxs,
  fontWeight: 700,
  lineHeight: 1.4,
  letterSpacing: '0.02em',
})
const okDot = css({
  display: 'block',
  width: '4px',
  height: '4px',
  borderRadius: '50%',
  background: color.success,
  flexShrink: 0,
})

const stepper = css({ display: 'flex', alignItems: 'center', gap: '4px', height: '13px' })
const stepPillGeom = css({
  display: 'grid',
  placeItems: 'center',
  width: '13px',
  height: '13px',
  boxSizing: 'border-box',
  borderRadius: '50%',
  borderWidth: '1px',
  borderStyle: 'solid',
  fontSize: typeScale.xxs,
  fontWeight: 700,
  lineHeight: 1,
  flexShrink: 0,
})
const stepPillDone = css({
  borderColor: color.brand,
  backgroundColor: color.brand,
  color: color.actionText,
})
const stepConnector = css({
  display: 'block',
  width: '14px',
  height: '2px',
  borderRadius: '1px',
  flexShrink: 0,
})
const entryGrid = css({
  display: 'grid',
  borderRadius: '3px',
  border: `1px solid ${color.border}`,
  background: color.surface,
  overflow: 'hidden',
})
const gridRow = css({
  display: 'grid',
  gridTemplateColumns: '1.4fr 1fr 1fr',
  height: '11px',
  borderTop: `1px solid ${color.border}`,
  boxSizing: 'border-box',
  '&:first-child': { borderTop: 'none' },
})
const gridHeadRow = css({ background: color.surfaceSubtle })
const newGridRow = css({ background: color.brandTint })
const gridCell = css({
  display: 'flex',
  alignItems: 'center',
  padding: '0 4px',
  borderLeft: `1px solid ${color.border}`,
  '&:first-child': { borderLeft: 'none' },
})

const triageSplit = css({ display: 'flex', gap: '5px', height: '100%' })
const triageMain = css({
  flex: '1.5 1 0',
  minWidth: 0,
  display: 'grid',
  alignContent: 'start',
  gap: '4px',
})
const chart = css({
  display: 'grid',
  alignContent: 'center',
  gap: '3px',
  height: '32px',
  padding: '0 5px',
  boxSizing: 'border-box',
  borderRadius: '3px',
  border: `1px solid ${color.border}`,
  background: color.surface,
})
const chartBarBase = css({
  display: 'block',
  height: '5px',
  borderRadius: '2px',
})
const alertDot = css({
  display: 'block',
  width: '4px',
  height: '4px',
  borderRadius: '50%',
  background: color.danger,
  flexShrink: 0,
})
const triagePane = css({
  flex: '1 1 0',
  minWidth: 0,
  display: 'grid',
  alignContent: 'start',
  gap: '5px',
  padding: '6px',
  boxSizing: 'border-box',
  borderRadius: '3px',
  border: `1px solid ${color.border}`,
  background: color.surface,
})
const noteCard = css({
  display: 'grid',
  gap: '3px',
  marginTop: '2px',
  padding: '5px',
  borderRadius: '3px',
  borderWidth: '1px',
  borderStyle: 'solid',
})
