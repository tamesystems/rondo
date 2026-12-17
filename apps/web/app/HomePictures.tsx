import { css, type RemixNode } from 'remix/component'

import {
  color,
  density,
  elevation,
  font,
  Icon,
  StatusBadge,
  tokens,
  typeScale,
  type IconName,
} from '@tamesystems/rondo-ui'

// Product pictures for the homepage. Each is one labelled image to assistive technology, so the
// words inside illustrate a screen instead of adding to the page's reading order.

const STACK = '@media (max-width: 1040px)'
const PHONE = '@media (max-width: 720px)'

interface MapNode {
  readonly id: string
  readonly x: number
  readonly y: number
  readonly kind: string
  readonly name: string
  readonly state: 'calm' | 'changed' | 'affected' | 'unknown'
}

const NODE_WIDTH = { usedBy: 200, step: 260, object: 236 } as const
const MAP_WIDTH = 976
const MAP_HEIGHT = 500

const USED_BY: readonly MapNode[] = [
  { id: 'scanner', x: 20, y: 108, kind: 'Scanner app', name: 'Lot transfer', state: 'affected' },
  { id: 'hmi', x: 20, y: 214, kind: 'Ignition HMI', name: 'Line 3 staging', state: 'affected' },
  { id: 'job', x: 20, y: 320, kind: 'Schedule', name: 'Nightly restock', state: 'affected' },
]

const STEPS: readonly MapNode[] = [
  { id: 'check', x: 318, y: 48, kind: 'Data request', name: 'Check the lot', state: 'calm' },
  { id: 'rule', x: 318, y: 158, kind: 'Rule', name: 'Enough quantity?', state: 'changed' },
  {
    id: 'post',
    x: 318,
    y: 268,
    kind: 'Form request',
    name: 'Post the transfer',
    state: 'affected',
  },
  { id: 'alert', x: 318, y: 378, kind: 'Notification', name: 'Alert the lead', state: 'affected' },
]

const OBJECTS: readonly MapNode[] = [
  { id: 'f41021', x: 720, y: 48, kind: 'Table · read', name: 'F41021', state: 'calm' },
  { id: 'p4113', x: 720, y: 268, kind: 'Form', name: 'P4113', state: 'affected' },
  { id: 'f4111', x: 720, y: 352, kind: 'Table · write', name: 'F4111', state: 'affected' },
  {
    id: 'c',
    x: 720,
    y: 436,
    kind: 'Trail stops here',
    name: 'C business function',
    state: 'unknown',
  },
]

const CALM_EDGES = 'M 448 112 V 158 M 578 80 H 720'
const HOT_EDGES =
  'M 448 222 V 268 M 448 332 V 378 M 578 300 H 720 M 838 332 V 352 M 220 140 C 260 140 262 190 302 190 M 220 246 C 260 246 262 190 302 190 M 220 352 C 260 352 262 190 302 190'
const UNKNOWN_EDGES = 'M 838 416 V 436'

const CATALOG: readonly string[] = [
  'ORCH_CustomerLookup',
  'ORCH_CycleCount',
  'ORCH_HoldRelease',
  'ORCH_InventoryTransfer',
  'ORCH_ItemReceipt',
  'ORCH_LotStatus',
  'ORCH_PickConfirm',
  'ORCH_ShipConfirm',
  'ORCH_SupplierSync',
  'ORCH_WorkOrderComplete',
  'ORCH_WorkOrderIssue',
]

function nodeStyle(state: MapNode['state']) {
  if (state === 'changed') {
    return nodeChanged
  }
  if (state === 'affected') {
    return nodeAffected
  }
  return state === 'unknown' ? nodeUnknown : undefined
}

function renderNode(node: MapNode, width: number): RemixNode {
  return (
    <div
      key={node.id}
      mix={[nodeBox, mapNode, nodeStyle(node.state)]}
      style={{ left: `${node.x}px`, top: `${node.y}px`, width: `${width}px` }}
    >
      <span mix={nodeKind}>{node.kind}</span>
      <strong mix={nodeName}>{node.name}</strong>
      {node.state === 'affected' ? (
        <span mix={nodeFlag}>
          <Icon name="alert" size={14} color={color.warning} />
        </span>
      ) : null}
    </div>
  )
}

function renderWindowBar(title: string, badge: RemixNode): RemixNode {
  return (
    <div mix={windowBar}>
      <span mix={windowTitle}>
        <Icon name="flow" size={16} color={color.brand} />
        <code mix={codeName}>{title}</code>
      </span>
      {badge}
    </div>
  )
}

function renderPhoneMap(): RemixNode {
  const affected = [STEPS[2], STEPS[3], ...USED_BY].filter((node) => node !== undefined)
  return (
    <div mix={phoneMap}>
      <div mix={[nodeBox, phoneNode, nodeChanged]}>
        <span mix={nodeKind}>Rule</span>
        <strong mix={nodeName}>Enough quantity?</strong>
      </div>
      <div mix={[question, questionInline]}>What breaks if I change this?</div>
      {affected.map((node) => (
        <div key={node.id} mix={[nodeBox, phoneNode, nodeAffected]}>
          <span mix={nodeKind}>{node.kind}</span>
          <strong mix={nodeName}>{node.name}</strong>
          <span mix={nodeFlag}>
            <Icon name="alert" size={14} color={color.warning} />
          </span>
        </div>
      ))}
    </div>
  )
}

export function renderMapPicture(): RemixNode {
  return (
    <div
      role="img"
      aria-label="Rondo map of an inventory transfer Orchestration. Changing its quantity rule affects two later steps, form P4113, table F4111, a scanner app, an Ignition HMI, and a nightly schedule."
      mix={windowFrame}
    >
      {renderWindowBar(
        'ORCH_InventoryTransfer',
        <StatusBadge tone="neutral" icon="lock" label="Read-only" />,
      )}
      <div mix={mapBody}>
        <div mix={catalog}>
          {CATALOG.map((name) => (
            <span
              key={name}
              mix={[catalogRow, name === 'ORCH_InventoryTransfer' ? catalogRowOn : undefined]}
            >
              {name}
            </span>
          ))}
        </div>
        <div mix={mapCanvas}>
          <div mix={mapStage}>
            <span mix={stepGroup} />
            <svg
              width={MAP_WIDTH}
              height={MAP_HEIGHT}
              viewBox={`0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`}
              fill="none"
              stroke-width="2"
              mix={edgeLayer}
            >
              <path d={CALM_EDGES} stroke={color.borderStrong} />
              <path d={HOT_EDGES} stroke={color.warning} />
              <path d={UNKNOWN_EDGES} stroke={color.borderStrong} stroke-dasharray="4 4" />
            </svg>
            {USED_BY.map((node) => renderNode(node, NODE_WIDTH.usedBy))}
            {STEPS.map((node) => renderNode(node, NODE_WIDTH.step))}
            {OBJECTS.map((node) => renderNode(node, NODE_WIDTH.object))}
            <div mix={[question, questionPinned]}>What breaks if I change this?</div>
          </div>
        </div>
        {renderPhoneMap()}
      </div>
    </div>
  )
}

interface EnvironmentCell {
  readonly step: string
  readonly version: string
  readonly state: 'same' | 'older' | 'missing'
}

const CURRENT: readonly EnvironmentCell[] = [
  { step: 'Lot check', version: 'v4', state: 'same' },
  { step: 'Rule', version: 'v7', state: 'same' },
  { step: 'Transfer', version: 'v5', state: 'same' },
  { step: 'Alert', version: 'v2', state: 'same' },
]

const ENVIRONMENTS: readonly {
  readonly name: string
  readonly cells: readonly EnvironmentCell[]
}[] = [
  { name: 'DV', cells: CURRENT },
  { name: 'PY', cells: CURRENT },
  {
    name: 'PD',
    cells: [
      { step: 'Lot check', version: 'v4', state: 'same' },
      { step: 'Rule', version: 'v3, old', state: 'older' },
      { step: 'Transfer', version: 'v5', state: 'same' },
      { step: 'Alert', version: 'Missing', state: 'missing' },
    ],
  },
]

function cellStyle(state: EnvironmentCell['state']) {
  if (state === 'older') {
    return cellOlder
  }
  return state === 'missing' ? cellMissing : undefined
}

function cellIcon(state: EnvironmentCell['state']): RemixNode {
  if (state === 'same') {
    return <Icon name="check" size={16} color={color.textSecondary} />
  }
  return state === 'older' ? (
    <Icon name="history" size={16} color={color.warning} />
  ) : (
    <Icon name="xCircle" size={16} color={color.danger} />
  )
}

export function renderEnvironmentPicture(): RemixNode {
  return (
    <div
      role="img"
      aria-label="The same Orchestration in three environments. DV and PY match. PD has an older quantity rule, and its short-lot alert is missing."
      mix={environmentGrid}
    >
      {ENVIRONMENTS.map((environment) => (
        <div
          key={environment.name}
          mix={[environmentColumn, environment.name === 'PD' ? environmentColumnOn : undefined]}
        >
          <strong mix={environmentName}>{environment.name}</strong>
          {environment.cells.map((cell) => (
            <div key={cell.step} mix={[environmentCell, cellStyle(cell.state)]}>
              <span mix={cellStep}>{cell.step}</span>
              <span mix={cellVersion}>
                {cellIcon(cell.state)}
                {cell.version}
              </span>
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}

export function renderProofPicture(): RemixNode {
  return (
    <div
      role="img"
      aria-label="JD Edwards replied SUCCESS with no document number. Rondo marks the transfer unconfirmed and holds it for a person."
      mix={proofStage}
    >
      <div mix={replyCard}>
        <span mix={replyLine}>{'"jde__status": "SUCCESS",'}</span>
        <span mix={replyLine}>{'"document": "",'}</span>
        <span mix={replyLine}>{'"rowsWritten": 0'}</span>
      </div>
      <div mix={verdictCard}>
        <StatusBadge tone="warning" icon="alert" label="Unconfirmed" />
        <strong mix={verdictTitle}>No document number</strong>
        <span mix={verdictMeta}>Lot 0048213 · 240 EA · held for you</span>
      </div>
    </div>
  )
}

const QUEUE: readonly {
  readonly lot: string
  readonly icon: IconName
  readonly reason: string
  readonly quantity: string
}[] = [
  { lot: '0048213', icon: 'alert', reason: 'Short by 60', quantity: '240' },
  { lot: '0048377', icon: 'lock', reason: 'Quality hold', quantity: '96' },
  { lot: '0047990', icon: 'alert', reason: 'None on hand', quantity: '40' },
  { lot: '0048120', icon: 'alert', reason: 'Short by 12', quantity: '72' },
  { lot: '0048402', icon: 'lock', reason: 'Quality hold', quantity: '18' },
]

export function renderDesktopPicture(): RemixNode {
  return (
    <div
      role="img"
      aria-label="Lot transfers waiting for a decision, inside EnterpriseOne"
      mix={tile}
    >
      <div mix={[windowFrame, desktopWindow]}>
        <div mix={windowBar}>
          <strong mix={nodeName}>Lots that need a decision</strong>
        </div>
        {QUEUE.map((row) => (
          <div key={row.lot} mix={queueRow}>
            <strong mix={nodeName}>{row.lot}</strong>
            <span>
              <StatusBadge tone="warning" icon={row.icon} label={row.reason} />
            </span>
            <span mix={queueQuantity}>{row.quantity}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

export function renderScannerPicture(): RemixNode {
  return (
    <div role="img" aria-label="The same lot transfer on a handheld scanner" mix={tile}>
      <div mix={scannerBody}>
        <div mix={scannerScreen}>
          <strong mix={nodeName}>Lot transfer</strong>
          <span mix={scannerField}>
            <Icon name="check" size={18} color={color.brand} />
            0048213
          </span>
          <span mix={scannerReading}>
            <span mix={nodeKind}>Quantity</span>
            <strong mix={scannerQuantity}>180</strong>
          </span>
          <span mix={bigAction}>Post transfer</span>
        </div>
      </div>
    </div>
  )
}

export function renderHmiPicture(): RemixNode {
  return (
    <div role="img" aria-label="The same lot transfer on an Ignition HMI" mix={tile}>
      <div mix={hmiBody}>
        <div mix={hmiScreen}>
          <div mix={hmiTop}>
            <strong mix={nodeName}>Lot transfer</strong>
            <StatusBadge tone="success" icon="checkCircle" label="Scale good" />
          </div>
          <div mix={hmiReadings}>
            <span mix={hmiReading}>
              <span mix={nodeKind}>Lot</span>
              <strong mix={hmiValue}>0048213</strong>
            </span>
            <span mix={hmiReading}>
              <span mix={nodeKind}>On scale</span>
              <strong mix={hmiValue}>180</strong>
            </span>
          </div>
          <span mix={bigAction}>Post transfer</span>
        </div>
      </div>
    </div>
  )
}

const windowFrame = css({
  background: color.surface,
  border: `1px solid ${color.border}`,
  borderRadius: '12px',
  boxShadow: elevation.lg,
  overflow: 'hidden',
})

const windowBar = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '12px',
  minHeight: '52px',
  padding: '0 16px',
  borderBottom: `1px solid ${color.border}`,
})

const windowTitle = css({ display: 'inline-flex', alignItems: 'center', gap: '8px', minWidth: 0 })

const codeName = css({
  fontFamily: font.mono,
  fontSize: typeScale.sm,
  fontWeight: 600,
  color: color.text,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
})

const mapBody = css({ display: 'flex' })

const catalog = css({
  flex: '0 0 220px',
  display: 'grid',
  alignContent: 'start',
  gap: '2px',
  padding: '12px 8px',
  borderRight: `1px solid ${color.border}`,
  '@media (max-width: 1240px)': { display: 'none' },
})

const catalogRow = css({
  padding: '9px 10px',
  borderRadius: '6px',
  fontSize: typeScale.xs,
  color: color.textSecondary,
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
})

const catalogRowOn = css({ background: color.brandTint, color: color.text, fontWeight: 600 })

const mapCanvas = css({
  flex: 1,
  minWidth: 0,
  display: 'grid',
  justifyContent: 'center',
  background: `radial-gradient(${color.border} 1px, transparent 1px) 0 0 / 20px 20px ${color.page}`,
  [STACK]: { display: 'none' },
})

const mapStage = css({
  position: 'relative',
  width: `${MAP_WIDTH}px`,
  height: `${MAP_HEIGHT + 16}px`,
})

const edgeLayer = css({ position: 'absolute', inset: 0 })

const stepGroup = css({
  position: 'absolute',
  left: '302px',
  top: '28px',
  width: '292px',
  height: '434px',
  boxSizing: 'border-box',
  border: `1px dashed ${color.borderStrong}`,
  borderRadius: '12px',
})

// Declared and used before the state styles so their tint wins.
const nodeBox = css({
  background: color.surface,
  border: `1px solid ${color.borderStrong}`,
  borderRadius: '8px',
})

const mapNode = css({
  position: 'absolute',
  boxSizing: 'border-box',
  height: '64px',
  display: 'grid',
  alignContent: 'center',
  gap: '2px',
  padding: '0 16px',
})

const phoneNode = css({
  position: 'relative',
  display: 'grid',
  gap: '2px',
  padding: '12px 16px',
})

const nodeAffected = css({ borderColor: color.warning, background: color.warningTint })

const nodeChanged = css({
  borderColor: color.action,
  outline: `2px solid ${color.action}`,
  boxShadow: elevation.md,
})

const nodeUnknown = css({ borderStyle: 'dashed', background: color.page })

const nodeKind = css({ fontSize: typeScale.xs, color: color.textSecondary })

const nodeName = css({
  fontSize: typeScale.md,
  fontWeight: 600,
  lineHeight: 1.3,
  color: color.text,
  fontVariantNumeric: 'tabular-nums',
})

const nodeFlag = css({ position: 'absolute', top: '8px', right: '10px', display: 'flex' })

const question = css({
  boxSizing: 'border-box',
  padding: '14px 20px',
  borderRadius: '10px',
  background: color.action,
  color: color.actionText,
  fontSize: tokens['font.size.heading.xs'],
  fontWeight: 600,
  lineHeight: 1.25,
  boxShadow: elevation.lg,
  [PHONE]: { padding: '12px 16px', fontSize: tokens['font.size.body.lg'] },
})

const questionPinned = css({
  position: 'absolute',
  left: '604px',
  top: '162px',
  whiteSpace: 'nowrap',
  '&::before': {
    content: '""',
    position: 'absolute',
    left: '-6px',
    top: '50%',
    width: '14px',
    height: '14px',
    background: 'inherit',
    transform: 'translateY(-50%) rotate(45deg)',
  },
})

const questionInline = css({ justifySelf: 'start', margin: '2px 0' })

const phoneMap = css({
  display: 'none',
  [STACK]: {
    flex: 1,
    display: 'grid',
    gap: '10px',
    padding: '16px',
    background: color.page,
  },
})

const environmentGrid = css({
  display: 'grid',
  gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
  gap: '24px',
  [PHONE]: { gap: '8px' },
})

const environmentColumn = css({
  display: 'grid',
  gap: '12px',
  padding: '24px',
  borderRadius: '12px',
  background: color.surface,
  border: `1px solid ${color.border}`,
  [PHONE]: { padding: '12px 8px', gap: '8px' },
})

const environmentColumnOn = css({ borderColor: color.borderStrong, boxShadow: elevation.lg })

const environmentName = css({
  fontSize: tokens['font.size.heading.md'],
  fontWeight: 700,
  lineHeight: 1.2,
  color: color.text,
})

const environmentCell = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  minHeight: '56px',
  boxSizing: 'border-box',
  padding: '8px 16px',
  borderRadius: '8px',
  border: `1px solid ${color.border}`,
  [STACK]: {
    flexDirection: 'column',
    alignItems: 'flex-start',
    justifyContent: 'center',
    gap: '2px',
    height: '72px',
    padding: '8px 12px',
  },
})

const cellOlder = css({ background: color.warningTint, borderColor: color.warning })

const cellMissing = css({
  background: color.dangerTint,
  border: `2px dashed ${color.danger}`,
})

const cellStep = css({
  fontSize: typeScale.md,
  fontWeight: 600,
  color: color.text,
  [PHONE]: { fontSize: typeScale.xs },
})

const cellVersion = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  fontSize: typeScale.md,
  color: color.text,
  [PHONE]: { fontSize: typeScale.xs, gap: '4px' },
})

const proofStage = css({
  display: 'grid',
  gridTemplateColumns: 'repeat(12, minmax(0, 1fr))',
  alignItems: 'start',
})

const replyCard = css({
  gridColumn: '1 / 11',
  gridRow: 1,
  display: 'grid',
  gap: '12px',
  padding: '32px 32px 96px',
  borderRadius: '12px',
  background: color.headerBg,
  color: color.headerText,
  border: `1px solid ${color.headerBorder}`,
  [PHONE]: { gridColumn: '1 / 13', padding: '24px 20px 88px' },
})

const replyLine = css({
  fontFamily: font.mono,
  fontSize: tokens['font.size.body.lg'],
  lineHeight: 1.5,
  [PHONE]: { fontSize: typeScale.sm },
})

const verdictCard = css({
  gridColumn: '4 / 13',
  gridRow: 1,
  marginTop: '136px',
  display: 'grid',
  justifyItems: 'start',
  gap: '8px',
  padding: '24px',
  borderRadius: '12px',
  background: color.surface,
  border: `2px solid ${color.warning}`,
  boxShadow: elevation.lg,
  [PHONE]: { gridColumn: '2 / 13', marginTop: '124px', padding: '16px' },
})

const verdictTitle = css({
  fontSize: tokens['font.size.heading.sm'],
  fontWeight: 700,
  lineHeight: 1.2,
  color: color.text,
  [PHONE]: { fontSize: tokens['font.size.heading.xs'] },
})

const verdictMeta = css({ fontSize: typeScale.md, color: color.textSecondary })

const tile = css({
  position: 'relative',
  height: '400px',
  boxSizing: 'border-box',
  overflow: 'hidden',
  borderRadius: '12px',
  background: color.neutralTint,
  [PHONE]: { height: '340px' },
})

const desktopWindow = css({
  position: 'absolute',
  left: '40px',
  top: '48px',
  width: 'max(100%, 480px)',
  [PHONE]: { left: '24px', top: '32px', width: '420px' },
})

const queueRow = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(88px, 0.6fr) minmax(132px, 1fr) 1fr',
  alignItems: 'center',
  gap: '12px',
  minHeight: '72px',
  padding: '0 16px',
  borderBottom: `1px solid ${color.border}`,
})

const queueQuantity = css({
  fontSize: typeScale.md,
  color: color.text,
  fontVariantNumeric: 'tabular-nums',
})

const scannerBody = css({
  position: 'absolute',
  left: '50%',
  top: '40px',
  width: '232px',
  boxSizing: 'border-box',
  transform: 'translateX(-50%)',
  padding: '28px 12px 120px',
  borderRadius: '28px',
  background: color.headerBg,
  border: `1px solid ${color.headerBorder}`,
  boxShadow: elevation.lg,
  [PHONE]: { top: '28px' },
})

const scannerScreen = css({
  display: 'grid',
  gap: '14px',
  padding: '16px 12px',
  borderRadius: '8px',
  background: color.surface,
})

const scannerField = css({
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  minHeight: '44px',
  padding: '0 12px',
  border: `2px solid ${color.brand}`,
  borderRadius: density.radiusControl,
  fontSize: typeScale.md,
  fontWeight: 600,
  color: color.text,
})

const scannerReading = css({
  display: 'grid',
  justifyItems: 'center',
  gap: '4px',
  padding: '12px 0',
})

const scannerQuantity = css({
  fontSize: tokens['font.size.heading.2xl'],
  fontWeight: 700,
  lineHeight: 1.1,
  textAlign: 'center',
  color: color.text,
})

const bigAction = css({
  display: 'grid',
  placeItems: 'center',
  minHeight: '52px',
  borderRadius: density.radiusControl,
  background: color.action,
  color: color.actionText,
  fontSize: typeScale.md,
  fontWeight: 700,
})

const hmiBody = css({
  position: 'absolute',
  left: '24px',
  right: '24px',
  top: '64px',
  padding: '14px',
  borderRadius: '12px',
  background: color.headerBg,
  border: `1px solid ${color.headerBorder}`,
  boxShadow: elevation.lg,
  [PHONE]: { top: '40px' },
})

const hmiScreen = css({
  display: 'grid',
  gap: '16px',
  padding: '16px',
  borderRadius: '4px',
  background: color.surface,
})

const hmiTop = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})

const hmiReadings = css({ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' })

const hmiReading = css({
  display: 'grid',
  gap: '4px',
  padding: '12px',
  borderRadius: '6px',
  background: color.surfaceSubtle,
})

const hmiValue = css({
  fontSize: tokens['font.size.heading.sm'],
  fontWeight: 700,
  lineHeight: 1.2,
  color: color.text,
  fontVariantNumeric: 'tabular-nums',
})
