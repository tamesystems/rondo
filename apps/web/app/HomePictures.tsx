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
const MAP_STACK = '@media (max-width: 900px)'
const PHONE = '@media (max-width: 720px)'
const NARROW = '@media (max-width: 480px)'

interface MapNode {
  readonly id: string
  readonly x: number
  readonly y: number
  readonly kind: string
  readonly name: string
  readonly state: 'calm' | 'changed' | 'affected' | 'unknown'
  readonly mutates?: boolean | undefined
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
    kind: 'Form request · if yes',
    name: 'Post the transfer',
    state: 'affected',
    mutates: true,
  },
  {
    id: 'alert',
    x: 318,
    y: 378,
    kind: 'Notification · if no',
    name: 'Alert the lead',
    state: 'affected',
  },
]

const OBJECTS: readonly MapNode[] = [
  { id: 'f41021', x: 720, y: 48, kind: 'Table · reads', name: 'F41021', state: 'calm' },
  {
    id: 'p4113',
    x: 720,
    y: 268,
    kind: 'Form · writes',
    name: 'P4113',
    state: 'affected',
  },
  {
    id: 'f4111',
    x: 720,
    y: 352,
    kind: 'Table · writes',
    name: 'F4111',
    state: 'affected',
  },
  {
    id: 'c',
    x: 720,
    y: 436,
    kind: 'Trail stops here',
    name: 'P4113 business functions',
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
  'ORCH_WorkOrderCompletion',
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

const PHONE_GROUPS: readonly (readonly [string, readonly MapNode[]])[] = [
  ['Later steps', STEPS.slice(2)],
  ['JD Edwards objects', OBJECTS.slice(1)],
  ['Callers', USED_BY],
]

/** With a `width` the node sits on the wide canvas; without one it stacks in the phone map. */
function renderNode(node: MapNode, width?: number): RemixNode {
  const wide = width !== undefined
  return (
    <div
      key={node.id}
      mix={[nodeBox, wide ? mapNode : phoneNode, nodeStyle(node.state)]}
      style={wide ? { left: `${node.x}px`, top: `${node.y}px`, width: `${width}px` } : {}}
    >
      <span mix={nodeKind}>{node.kind}</span>
      <strong mix={nodeName}>{node.name}</strong>
      {node.state === 'affected' ? (
        <span mix={nodeFlag}>
          <Icon name="alert" size={14} color={color.warning} />
        </span>
      ) : null}
      {node.mutates === true ? (
        <span mix={wide ? nodeBadge : nodeBadgeStacked}>
          <StatusBadge tone="warning" icon="alert" label="Writes" />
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
  return (
    <div mix={phoneMap}>
      <div mix={[nodeBox, phoneNode, nodeChanged]}>
        <span mix={nodeKind}>Rule</span>
        <strong mix={nodeName}>Enough quantity?</strong>
      </div>
      <div mix={[question, questionInline]}>What breaks if I change this?</div>
      {PHONE_GROUPS.map(([label, nodes]) => (
        <div key={label} mix={phoneGroup}>
          <span mix={nodeKind}>{label}</span>
          {nodes.map((node) => renderNode(node))}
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
        <span mix={windowTitle}>
          <span mix={nodeKind}>Sandbox · 9.2.26.2</span>
          <StatusBadge tone="neutral" icon="lock" label="Read-only" />
        </span>,
      )}
      <div mix={windowBar}>
        <strong mix={nodeName}>Enough quantity?</strong>
        <span mix={windowTitle} style={{ flexWrap: 'wrap' }}>
          <span mix={[windowTitle, nodeKind]}>
            <span mix={[nodeBox, nodeAffected, affectedSwatch]} />
            Affected by this change
          </span>
          <span mix={nodeKind}>2 later steps · 2 JD Edwards objects · 3 callers</span>
        </span>
      </div>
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

export function renderSoftwarePicture(): RemixNode {
  return (
    <div
      role="img"
      aria-label="A one-step diff beside a contract test run. The quantity rule drops from at least 60 on hand to at least 1, all six caller contracts pass, and the write to PY is blocked."
      mix={pair}
    >
      <div mix={[windowFrame, softwareCard]}>
        <span mix={nodeKind}>Rule · Enough quantity?</span>
        <strong mix={verdictTitle}>
          on hand <del>≥ 60</del> → ≥ 1
        </strong>
        <span mix={nodeKind}>1 step changed, 3 the same</span>
      </div>
      <div mix={[windowFrame, softwareCard]}>
        <span mix={nodeKind}>Contract run in PY</span>
        <strong mix={verdictTitle}>6 of 6 caller contracts pass · PY write blocked</strong>
        <span mix={nodeKind}>Lot transfer · Line 3 staging · Nightly restock</span>
      </div>
    </div>
  )
}

interface EnvironmentCell {
  readonly step: string
  readonly changed: readonly string[]
  readonly state: 'same' | 'older' | 'missing'
}

const CURRENT: readonly EnvironmentCell[] = [
  { step: 'Lot check', changed: ['4 Sep', 'KLEE'], state: 'same' },
  { step: 'Rule', changed: ['12 Nov', 'KLEE'], state: 'same' },
  { step: 'Transfer', changed: ['4 Sep', 'KLEE'], state: 'same' },
  { step: 'Alert', changed: ['12 Nov', 'KLEE'], state: 'same' },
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
      { step: 'Lot check', changed: ['4 Sep', 'KLEE'], state: 'same' },
      { step: 'Rule', changed: ['3 Mar', 'JDOE', 'older'], state: 'older' },
      { step: 'Transfer', changed: ['4 Sep', 'KLEE'], state: 'same' },
      { step: 'Alert', changed: ['Missing'], state: 'missing' },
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
      aria-label="The same Orchestration in three environments, step by step. DV and PY match. PD has an older quantity rule, and its short-lot alert is missing."
      mix={environmentGrid}
    >
      <div mix={environmentColumn}>
        <span mix={[environmentName, cellStep]}>Step</span>
        {CURRENT.map((cell) => (
          <strong key={cell.step} mix={[environmentCell, cellStep]}>
            {cell.step}
          </strong>
        ))}
      </div>
      {ENVIRONMENTS.map((environment) => (
        <div key={environment.name} mix={environmentColumn}>
          <strong mix={environmentName}>{environment.name}</strong>
          {environment.cells.map((cell) => (
            <div key={cell.step} mix={[environmentCell, cellStyle(cell.state)]}>
              <span mix={cellVersion}>
                {cellIcon(cell.state)}
                <span mix={cellFacts}>
                  {cell.changed.map((fact, index) => (
                    <span key={fact} mix={cellFact}>
                      {index > 0 ? <span mix={cellDot}>{' · '}</span> : null}
                      {fact}
                    </span>
                  ))}
                </span>
              </span>
            </div>
          ))}
        </div>
      ))}
      <span mix={[cellVersion, environmentNote]}>
        <Icon name="history" size={16} color={color.warning} />
        PD still requires ≥ 60 on hand, and has no short-lot alert
      </span>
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
        <span mix={replyLine}>HTTP/1.1 200 OK</span>
        <span mix={replyLine}>{'"jde__status": "SUCCESS",'}</span>
        <span mix={replyLine}>{'"jde__serverExecutionSeconds": 0.41'}</span>
      </div>
      <div mix={verdictCard}>
        <StatusBadge tone="warning" icon="alert" label="Unconfirmed" />
        <strong mix={verdictTitle}>No document number</strong>
        <span mix={verdictMeta}>Lot 0048213 · 240 EA · held for you</span>
        <span mix={verdictActions}>
          <span mix={[chip, chipFilled]}>Check P4113 in JD Edwards</span>
          <span mix={chip}>Mark as posted</span>
        </span>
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
        <div mix={[windowBar, queueBar]}>
          <strong mix={nodeName}>Lots that need a decision</strong>
          <span mix={chip}>Excel (5)</span>
        </div>
        <div mix={[queueRow, queueHead]}>
          <span>Lot</span>
          <span>Why held</span>
          <span>Next step</span>
          <span>Quantity</span>
        </div>
        {QUEUE.map((row) => (
          <div key={row.lot} mix={queueRow}>
            <strong mix={[nodeName, queueLot]}>{row.lot}</strong>
            <span mix={queueReason}>
              <StatusBadge tone="warning" icon={row.icon} label={row.reason} />
            </span>
            <span mix={[chip, queueAction]}>Review lot</span>
            <span mix={queueQuantity}>{row.quantity}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

export function renderScannerPicture(): RemixNode {
  return (
    <div role="img" aria-label="Lot transfer on a rugged handheld scanner, offline" mix={tile}>
      <div mix={scannerBody}>
        <span mix={scanKey} />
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
          <span mix={nodeKind}>Offline · 3 scans saved on device</span>
          <span mix={bigAction}>Post transfer</span>
        </div>
      </div>
    </div>
  )
}

export function renderHmiPicture(): RemixNode {
  return (
    <div role="img" aria-label="Ignition HMI blocking a transfer on a bad scale reading" mix={tile}>
      <div mix={hmiBody}>
        <div mix={hmiScreen}>
          <div mix={hmiTop}>
            <strong mix={nodeName}>Lot transfer</strong>
            <StatusBadge tone="danger" icon="xCircle" label="Scale: bad quality, post blocked" />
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
          <span mix={[bigAction, blocked]}>Post transfer</span>
        </div>
      </div>
    </div>
  )
}

const FORCED_COLORS = '@media (forced-colors: active)'

// Forced colours leave an SVG's palette fill alone, so each picture redraws its icons in the theme's text colour.
const forcedIcons = { [FORCED_COLORS]: { '& svg[aria-hidden]': { fill: 'CanvasText' } } } as const

const windowFrame = css({
  ...forcedIcons,
  background: color.surface,
  border: `1px solid ${color.border}`,
  borderRadius: density.radiusCard,
  boxShadow: elevation.lg,
  overflow: 'hidden',
})

const windowBar = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  flexWrap: 'wrap',
  gap: '4px 12px',
  minHeight: '52px',
  padding: '8px 16px',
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
  [MAP_STACK]: { display: 'none' },
})

const mapStage = css({
  position: 'relative',
  width: `${MAP_WIDTH}px`,
  height: `${MAP_HEIGHT + 16}px`,
  // Between the stacked map and the full width, the fixed stage shrinks to fit the frame.
  [STACK]: { zoom: 0.86 },
})

const edgeLayer = css({
  position: 'absolute',
  inset: 0,
  [FORCED_COLORS]: { '& path': { stroke: 'CanvasText' } },
})

const stepGroup = css({
  position: 'absolute',
  left: '302px',
  top: '28px',
  width: '292px',
  height: '434px',
  boxSizing: 'border-box',
  border: `1px dashed ${color.borderStrong}`,
  borderRadius: density.radiusCard,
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

// Forced colours drop every tint, so each state also differs by line: heavy, highlighted or dashed.
const nodeAffected = css({
  borderColor: color.warning,
  background: color.warningTint,
  [FORCED_COLORS]: { borderWidth: '2px' },
})

const nodeChanged = css({
  borderColor: color.action,
  outline: `2px solid ${color.action}`,
  boxShadow: elevation.md,
  [FORCED_COLORS]: { outlineColor: 'Highlight' },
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

const nodeBadge = css({ position: 'absolute', right: '12px', bottom: '-14px', display: 'flex' })

// Stacked cards sit close together, so the badge stays inside its own card.
const nodeBadgeStacked = css({
  position: 'absolute',
  right: '12px',
  bottom: '10px',
  display: 'flex',
})

// A flat bar reads as a map key. A square the size of the text reads as an empty checkbox.
const affectedSwatch = css({
  flexShrink: 0,
  boxSizing: 'border-box',
  width: '20px',
  height: '6px',
  borderRadius: '3px',
})

// Dark mode's action colour is the hero button's Bright Teal. There the question keeps only a teal
// edge on a teal tint, so the button stays the one filled call to action. Print reverts to light.
const SCREEN = '@media screen'
const DARK = '[data-theme="dark"] &'

const question = css({
  boxSizing: 'border-box',
  padding: '13px 19px',
  border: `1px solid ${color.action}`,
  borderRadius: density.radiusCard,
  background: color.action,
  color: color.actionText,
  fontSize: tokens['font.size.heading.xs'],
  fontWeight: 600,
  lineHeight: 1.25,
  boxShadow: elevation.lg,
  [PHONE]: { padding: '11px 15px', fontSize: tokens['font.size.body.lg'] },
  [SCREEN]: { [DARK]: { background: color.brandTint, color: color.text } },
  [FORCED_COLORS]: { border: '2px solid Highlight' },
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
    // The pointer's two outer sides carry the question's edge on to its tip.
    borderLeft: 'inherit',
    borderBottom: 'inherit',
    transform: 'translateY(-50%) rotate(45deg)',
  },
})

const questionInline = css({ justifySelf: 'start', margin: '2px 0' })

const phoneGroup = css({ display: 'grid', gap: '14px', '& > span': { marginTop: '8px' } })

const phoneMap = css({
  display: 'none',
  [MAP_STACK]: {
    flex: 1,
    display: 'grid',
    gap: '10px',
    padding: '16px',
    background: color.page,
  },
})

const pair = css({ display: 'flex', flexWrap: 'wrap', gap: '24px', '& > *': { flex: '1 1 280px' } })

const softwareCard = css({ display: 'grid', justifyItems: 'start', gap: '8px', padding: '24px' })

const environmentGrid = css({
  ...forcedIcons,
  display: 'grid',
  // Each column flows down one shared set of rows, so a step label and its cells share a track.
  gridAutoFlow: 'column',
  gridTemplateRows: `repeat(${CURRENT.length + 1}, auto)`,
  gridTemplateColumns: 'auto repeat(3, minmax(0, 1fr))',
  gap: '12px 16px',
  padding: '24px',
  borderRadius: density.radiusCard,
  background: color.surface,
  border: `1px solid ${color.border}`,
  [PHONE]: { padding: '12px 8px', gap: '8px 6px' },
})

const environmentColumn = css({ display: 'contents' })

const environmentNote = css({ gridColumn: '1 / -1', gridRow: `${CURRENT.length + 2}` })

const environmentName = css({
  alignSelf: 'baseline',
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
    minHeight: '72px',
    padding: '8px 12px',
  },
  [PHONE]: { padding: '8px 6px' },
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
  '& > svg': { flexShrink: 0 },
  [PHONE]: { fontSize: typeScale.xs, gap: '4px' },
})

// Each fact keeps its middot in its own left padding, and the clip hides the one that starts a line.
const DOT_WIDTH = '0.8em'

const cellFacts = css({
  display: 'flex',
  flexWrap: 'wrap',
  marginLeft: `-${DOT_WIDTH}`,
  clipPath: `inset(0 0 0 ${DOT_WIDTH})`,
})

const cellFact = css({ position: 'relative', paddingLeft: DOT_WIDTH, whiteSpace: 'nowrap' })

const cellDot = css({ position: 'absolute', left: 0, width: DOT_WIDTH, textAlign: 'center' })

const proofStage = css({
  ...forcedIcons,
  display: 'grid',
  gridTemplateColumns: 'repeat(12, minmax(0, 1fr))',
  alignItems: 'start',
})

const replyCard = css({
  gridColumn: '1 / 11',
  gridRow: 1,
  display: 'grid',
  gap: '12px',
  padding: '32px 32px 56px',
  borderRadius: density.radiusCard,
  background: color.headerBg,
  color: color.headerText,
  border: `1px solid ${color.headerBorder}`,
  [PHONE]: { gridColumn: '1 / 13', padding: '24px 20px 48px' },
})

const replyLine = css({
  fontFamily: font.mono,
  fontSize: tokens['font.size.body.lg'],
  lineHeight: 1.5,
  [PHONE]: { fontSize: typeScale.sm },
})

const verdictCard = css({
  gridColumn: '4 / 13',
  // Overlaps the reply card's bottom padding, however many lines the reply runs to.
  gridRow: 2,
  marginTop: '-48px',
  display: 'grid',
  justifyItems: 'start',
  gap: '8px',
  padding: '24px',
  borderRadius: density.radiusCard,
  background: color.surface,
  border: `2px solid ${color.warning}`,
  boxShadow: elevation.lg,
  [PHONE]: { gridColumn: '2 / 13', marginTop: '-40px', padding: '16px' },
})

const verdictTitle = css({
  fontSize: tokens['font.size.heading.sm'],
  fontWeight: 700,
  lineHeight: 1.2,
  color: color.text,
  [PHONE]: { fontSize: tokens['font.size.heading.xs'] },
})

const verdictMeta = css({ fontSize: typeScale.md, color: color.textSecondary })

const verdictActions = css({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '8px',
  // On a phone the two next steps are thumb-sized buttons, one under the other.
  [PHONE]: {
    justifySelf: 'stretch',
    display: 'grid',
    '& > span': {
      boxSizing: 'border-box',
      display: 'grid',
      placeItems: 'center',
      minHeight: '44px',
    },
  },
})

const chip = css({
  padding: '5px 10px',
  borderRadius: density.radiusControl,
  border: `1px solid ${color.borderStrong}`,
  fontSize: typeScale.sm,
  fontWeight: 600,
  color: color.text,
  whiteSpace: 'nowrap',
})

const chipFilled = css({
  background: color.action,
  borderColor: color.action,
  color: color.actionText,
})

const tile = css({
  ...forcedIcons,
  position: 'relative',
  height: '400px',
  boxSizing: 'border-box',
  overflow: 'hidden',
  borderRadius: density.radiusCard,
  background: color.neutralTint,
  [PHONE]: { height: '340px' },
  // A narrow phone runs each device picture across the page's 16px gutters, edge to edge.
  [NARROW]: { margin: '0 -16px', borderRadius: 0 },
})

const desktopWindow = css({
  position: 'absolute',
  left: '40px',
  top: '48px',
  width: 'max(100%, 480px)',
  // One grid sizes each column to its widest cell, so the headings line up with every row.
  display: 'grid',
  gridTemplateColumns: 'auto auto auto 1fr',
  columnGap: '12px',
  '& > *': { gridColumn: '1 / -1' },
  [PHONE]: { left: '16px', right: '16px', top: '32px', width: 'auto' },
  // On a narrow phone the table keeps all four columns at full size by giving up spacing, not scale.
  [NARROW]: { left: '12px', right: '12px', columnGap: '6px' },
})

// The title starts on the same left edge as the rows under it.
const queueBar = css({ justifyContent: 'start', [NARROW]: { padding: '8px' } })

const queueRow = css({
  display: 'grid',
  gridTemplateColumns: 'subgrid',
  alignItems: 'center',
  minHeight: '72px',
  padding: '0 16px',
  borderBottom: `1px solid ${color.border}`,
  [NARROW]: { padding: '0 8px' },
})

const queueHead = css({ minHeight: '36px', fontSize: typeScale.xs, color: color.textSecondary })

// A narrow phone steps the lot, its action and its quantity down one type size.
const queueLot = css({ [NARROW]: { fontSize: typeScale.sm } })

// The reason badge keeps its icon and words whole there, and gives up some of its own padding instead.
const queueReason = css({ [NARROW]: { '& > span': { gap: '4px', padding: '0 6px' } } })

// The extra margin keeps the action 8px clear of the quantity beside it.
const queueAction = css({
  [NARROW]: { marginRight: '2px', padding: '5px 4px', fontSize: typeScale.xs },
})

const queueQuantity = css({
  fontSize: typeScale.md,
  color: color.text,
  fontVariantNumeric: 'tabular-nums',
  [NARROW]: { fontSize: typeScale.sm },
})

const scannerBody = css({
  position: 'absolute',
  left: '50%',
  top: '40px',
  // Wide enough for the offline note to stay on one line, with room for a wider system font.
  width: '256px',
  boxSizing: 'border-box',
  transform: 'translateX(-50%)',
  padding: '28px 12px 120px',
  borderRadius: '28px',
  background: color.headerBg,
  border: `5px solid ${color.borderStrong}`,
  boxShadow: elevation.lg,
  [PHONE]: { top: '28px' },
})

// The side scan trigger of a rugged handheld.
const scanKey = css({
  position: 'absolute',
  right: '-11px',
  top: '72px',
  width: '6px',
  height: '56px',
  borderRadius: '0 3px 3px 0',
  background: color.warning,
})

const scannerScreen = css({
  display: 'grid',
  gap: '10px',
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

const blocked = css({ background: color.neutralTint, color: color.textSecondary })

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
