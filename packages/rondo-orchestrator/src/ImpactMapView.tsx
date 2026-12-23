import { css, type RemixNode } from 'remix/component'

import {
  color,
  elevation,
  Icon,
  ToggleButton,
  tokens,
  typeScale,
  visuallyHidden,
} from '@tamesystems/rondo-ui'

import { stepKindBadge } from './FlowCanvas.tsx'
import type {
  ImpactCaller,
  ImpactMap,
  ImpactObjectNode,
  ImpactState,
  ImpactStepNode,
} from './impact-map.ts'
import type { StepKey } from './step-index.ts'

// "What breaks if I change this?": callers on the left, steps in the middle, JD Edwards objects on
// the right. Wide panes draw a wired map; narrow panes list only what the change reaches.

export interface ImpactMapViewProps {
  readonly map: ImpactMap
  readonly onSelectStep: (key: StepKey) => void
}

const NODE_HEIGHT = 64
const STEP_PITCH = 104
const OBJECT_PITCH = 80
const STAGE_PAD = 24
const COLUMN = {
  callers: { left: 2, width: 21 },
  steps: { left: 32, width: 29 },
  objects: { left: 72, width: 26 },
} as const
const INDENT = 2
const MAX_INDENT = 3

interface PlacedStep {
  readonly node: ImpactStepNode
  readonly y: number
  readonly left: number
}

interface PlacedObject {
  readonly id: string
  readonly kind: string
  readonly name: string
  readonly state: ImpactObjectNode['state'] | 'unknown'
  readonly stepKeys: readonly StepKey[]
  readonly y: number
}

interface MapLayout {
  readonly steps: readonly PlacedStep[]
  readonly objects: readonly PlacedObject[]
  readonly focusY: number
  readonly height: number
}

function objectKind(object: ImpactObjectNode): string {
  const noun = { table: 'Table', application: 'Form', view: 'View', report: 'Report' } as const
  if (object.kind === 'connector') {
    return 'Connector'
  }
  if (object.kind === 'bsfn') {
    return object.evidence === 'observed' ? 'Business function' : 'Business function · inferred'
  }
  return object.kind === 'table'
    ? `${noun.table} · ${object.access === 'read' ? 'read' : 'write'}`
    : noun[object.kind]
}

function layoutMap(map: ImpactMap): MapLayout {
  const steps = map.steps.map((node, index) => ({
    node,
    y: STAGE_PAD + index * STEP_PITCH,
    left: COLUMN.steps.left + Math.min(node.depth, MAX_INDENT) * INDENT,
  }))
  const objects: PlacedObject[] = []
  let focusY = STAGE_PAD
  let nextY = STAGE_PAD
  for (const placed of steps) {
    const key = placed.node.key
    if (key === map.focus.key) {
      focusY = placed.y
    }
    const own = [
      ...map.objects
        .filter((object) => object.stepKeys[0] === key)
        .map((object) => ({
          id: `${object.kind}:${object.objectId}`,
          kind: objectKind(object),
          name: object.objectId,
          state: object.state,
          stepKeys: object.stepKeys,
        })),
      ...map.trailStops
        .filter((stop) => stop.stepKey === key)
        .map((stop) => ({
          id: `stop:${key}`,
          kind: 'Trail stops here',
          name: stop.label,
          state: 'unknown' as const,
          stepKeys: [key],
        })),
    ]
    if (own.length > 0) {
      nextY = Math.max(nextY, placed.y)
    }
    for (const object of own) {
      objects.push({ ...object, y: nextY })
      nextY += OBJECT_PITCH
    }
  }
  const lastObject = objects.at(-1)?.y ?? 0
  const lastStep = steps.at(-1)?.y ?? 0
  const lastCaller = STAGE_PAD + map.callers.length * OBJECT_PITCH
  const height = Math.max(lastObject, lastStep, lastCaller) + NODE_HEIGHT + STAGE_PAD
  return { steps, objects, focusY, height }
}

function curve(x1: number, y1: number, x2: number, y2: number): string {
  const mid = (x1 + x2) / 2
  return `M ${x1} ${y1} C ${mid} ${y1} ${mid} ${y2} ${x2} ${y2}`
}

interface Edge {
  readonly id: string
  readonly path: string
  readonly tone: 'hot' | 'calm' | 'unknown'
}

function edgeTone(state: ImpactState | 'unknown'): Edge['tone'] {
  if (state === 'affected') {
    return 'hot'
  }
  return state === 'unknown' || state === 'unsure' ? 'unknown' : 'calm'
}

function stepEdges(layout: MapLayout): readonly Edge[] {
  const edges: Edge[] = []
  for (const [index, placed] of layout.steps.entries()) {
    if (index === 0) {
      continue
    }
    // A branch step hangs from its rule; a root step follows the root step before it.
    const parent = layout.steps
      .slice(0, index)
      .findLast(({ node }) => node.depth <= placed.node.depth - (placed.node.arm ? 1 : 0))
    if (parent === undefined) {
      continue
    }
    const x = parent.left + INDENT / 2
    const fromY = parent.y + NODE_HEIGHT
    const path =
      placed.left > parent.left
        ? `M ${x} ${fromY} V ${placed.y + NODE_HEIGHT / 2} H ${placed.left}`
        : `M ${x} ${fromY} V ${placed.y}`
    edges.push({ id: `step:${placed.node.key}`, path, tone: edgeTone(placed.node.state) })
  }
  return edges
}

function objectEdges(layout: MapLayout): readonly Edge[] {
  const right = COLUMN.steps.left + COLUMN.steps.width
  return layout.objects.flatMap((object) =>
    object.stepKeys.flatMap((key) => {
      const step = layout.steps.find((placed) => placed.node.key === key)
      if (step === undefined) {
        return []
      }
      const isReached = step.node.state !== 'calm' || object.state === 'unknown'
      return [
        {
          id: `object:${object.id}:${key}`,
          path: curve(
            right,
            step.y + NODE_HEIGHT / 2,
            COLUMN.objects.left,
            object.y + NODE_HEIGHT / 2,
          ),
          tone: isReached ? edgeTone(object.state) : 'calm',
        },
      ]
    }),
  )
}

function callerEdges(map: ImpactMap, layout: MapLayout): readonly Edge[] {
  const from = COLUMN.callers.left + COLUMN.callers.width
  const to = COLUMN.steps.left - 1.5
  return map.callers.map((caller, index) => ({
    id: caller.id,
    path: curve(
      from,
      STAGE_PAD + index * OBJECT_PITCH + NODE_HEIGHT / 2,
      to,
      layout.focusY + NODE_HEIGHT / 2,
    ),
    tone: 'hot',
  }))
}

const EDGE_ORDER: Readonly<Record<Edge['tone'], number>> = { calm: 0, unknown: 1, hot: 2 }

function renderEdges(map: ImpactMap, layout: MapLayout): RemixNode {
  const edges = [...callerEdges(map, layout), ...stepEdges(layout), ...objectEdges(layout)].sort(
    (a, b) => EDGE_ORDER[a.tone] - EDGE_ORDER[b.tone],
  )
  return (
    <svg
      aria-hidden="true"
      viewBox={`0 0 100 ${layout.height}`}
      preserveAspectRatio="none"
      fill="none"
      stroke-width="2"
      mix={edgeLayer}
    >
      {edges.map((edge) => (
        <path
          key={edge.id}
          d={edge.path}
          vector-effect="non-scaling-stroke"
          stroke={edge.tone === 'hot' ? color.warning : color.borderStrong}
          stroke-dasharray={edge.tone === 'unknown' ? '4 4' : undefined}
        />
      ))}
    </svg>
  )
}

function stateStyle(state: ImpactState | 'unknown') {
  if (state === 'changed') {
    return nodeChanged
  }
  if (state === 'affected') {
    return nodeAffected
  }
  return state === 'calm' ? undefined : nodeUnknown
}

function renderNodeBody(kind: string, name: string, state: ImpactState | 'unknown'): RemixNode {
  return (
    <span mix={nodeBody}>
      <span mix={nodeKind}>{state === 'unsure' ? `${kind} · can’t tell` : kind}</span>
      <strong mix={nodeName} title={name}>
        {name}
      </strong>
      {state === 'affected' ? (
        <span mix={nodeFlag}>
          <Icon name="alert" size={14} color={color.warning} />
          <span mix={visuallyHidden}>Affected</span>
        </span>
      ) : null}
    </span>
  )
}

function stepKind(node: ImpactStepNode): string {
  const kind = stepKindBadge(node.step).label
  if (node.arm === null) {
    return kind
  }
  return `${kind} · if ${node.arm === 'true' ? 'yes' : 'no'}`
}

function renderStepButton(
  node: ImpactStepNode,
  onSelectStep: ImpactMapViewProps['onSelectStep'],
): RemixNode {
  return (
    <ToggleButton
      variant="bare"
      pressed={node.state === 'changed'}
      onToggle={() => onSelectStep(node.key)}
    >
      {renderNodeBody(stepKind(node), node.step.name, node.state)}
    </ToggleButton>
  )
}

const boxStyle = (column: keyof typeof COLUMN, y: number, left: number = COLUMN[column].left) => ({
  top: `${y}px`,
  left: `${left}%`,
  width: `${COLUMN[column].left + COLUMN[column].width - left}%`,
})

function renderCallerNode(caller: ImpactCaller): RemixNode {
  return renderNodeBody(caller.kind, caller.name, 'affected')
}

function renderOutsideCallers(): RemixNode {
  return renderNodeBody('Trail stops here', 'Callers outside Rondo', 'unknown')
}

function renderWideMap(props: ImpactMapViewProps): RemixNode {
  const { map, onSelectStep } = props
  const layout = layoutMap(map)
  const groupHeight = (layout.steps.at(-1)?.y ?? 0) + NODE_HEIGHT - STAGE_PAD + 24
  return (
    <div mix={wideMap} style={{ height: `${layout.height}px` }}>
      <span
        mix={stepGroup}
        style={{
          top: `${STAGE_PAD - 12}px`,
          height: `${groupHeight}px`,
          left: `${COLUMN.steps.left - 1.5}%`,
          width: `${COLUMN.steps.width + 3}%`,
        }}
      />
      {renderEdges(map, layout)}
      <ul aria-label="Used by" mix={plainList}>
        {map.callers.map((caller, index) => (
          <li
            key={caller.id}
            mix={[nodeBox, mapNode, nodeAffected]}
            style={boxStyle('callers', STAGE_PAD + index * OBJECT_PITCH)}
          >
            {renderCallerNode(caller)}
          </li>
        ))}
        <li
          mix={[nodeBox, mapNode, nodeUnknown]}
          style={boxStyle('callers', STAGE_PAD + map.callers.length * OBJECT_PITCH)}
        >
          {renderOutsideCallers()}
        </li>
      </ul>
      <ul aria-label="Steps" mix={plainList}>
        {layout.steps.map(({ node, y, left }) => (
          <li
            key={node.key}
            data-impact-state={node.state}
            mix={[nodeBox, mapNode, stateStyle(node.state)]}
            style={boxStyle('steps', y, left)}
          >
            {renderStepButton(node, onSelectStep)}
          </li>
        ))}
      </ul>
      <ul aria-label="JD Edwards objects" mix={plainList}>
        {layout.objects.map((object) => (
          <li
            key={object.id}
            mix={[nodeBox, mapNode, stateStyle(object.state)]}
            style={boxStyle('objects', object.y)}
          >
            {renderNodeBody(object.kind, object.name, object.state)}
          </li>
        ))}
      </ul>
    </div>
  )
}

function renderNarrowMap({ map, onSelectStep }: ImpactMapViewProps): RemixNode {
  const reached = map.objects.filter((object) => object.state !== 'calm')
  const stops = map.trailStops.filter((stop) =>
    map.steps.some((node) => node.key === stop.stepKey && node.state !== 'calm'),
  )
  return (
    <div mix={narrowMap}>
      <ul aria-label="Steps" mix={narrowList}>
        {map.steps.map((node) => (
          <li
            key={node.key}
            mix={[nodeBox, narrowNode, stateStyle(node.state)]}
            style={{ marginLeft: `${Math.min(node.depth, MAX_INDENT) * 16}px` }}
          >
            {renderStepButton(node, onSelectStep)}
          </li>
        ))}
      </ul>
      <ul aria-label="Also affected" mix={narrowList}>
        {map.callers.map((caller) => (
          <li key={caller.id} mix={[nodeBox, narrowNode, nodeAffected]}>
            {renderCallerNode(caller)}
          </li>
        ))}
        {reached.map((object) => (
          <li
            key={`${object.kind}:${object.objectId}`}
            mix={[nodeBox, narrowNode, stateStyle(object.state)]}
          >
            {renderNodeBody(objectKind(object), object.objectId, object.state)}
          </li>
        ))}
        {stops.map((stop) => (
          <li key={stop.stepKey} mix={[nodeBox, narrowNode, nodeUnknown]}>
            {renderNodeBody('Trail stops here', stop.label, 'unknown')}
          </li>
        ))}
        <li mix={[nodeBox, narrowNode, nodeUnknown]}>{renderOutsideCallers()}</li>
      </ul>
    </div>
  )
}

function countLabel(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`
}

function summaryOf(map: ImpactMap): string {
  const steps = map.steps.filter((node) => node.state === 'affected').length
  const objects = map.objects.filter((node) => node.state === 'affected').length
  return [
    countLabel(steps, 'later step'),
    countLabel(objects, 'JD Edwards object'),
    countLabel(map.callers.length, 'caller'),
  ].join(' · ')
}

/** Shows what a change to the selected step reaches. Selecting another step asks again. */
export function renderImpactMap(props: ImpactMapViewProps): RemixNode {
  return (
    <section aria-labelledby="impact-map-question" mix={mapCard}>
      <div mix={mapHead}>
        <h2 id="impact-map-question" mix={question}>
          What breaks if I change this?
        </h2>
        <p aria-live="polite" mix={summary}>
          <strong mix={summaryName}>{props.map.focus.step.name}</strong>
          <span>{summaryOf(props.map)}</span>
        </p>
      </div>
      {renderWideMap(props)}
      {renderNarrowMap(props)}
    </section>
  )
}

const WIDE = '@container (min-width: 760px)'

const mapCard = css({
  containerType: 'inline-size',
  border: `1px solid ${color.border}`,
  borderRadius: '8px',
  background: color.page,
  overflow: 'hidden',
  minWidth: 0,
})

const mapHead = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '12px 16px',
  padding: '16px',
  borderBottom: `1px solid ${color.border}`,
  background: color.surface,
})

const question = css({
  margin: 0,
  padding: '10px 16px',
  borderRadius: '10px',
  background: color.action,
  color: color.actionText,
  fontSize: tokens['font.size.body.lg'],
  fontWeight: 600,
  lineHeight: 1.25,
})

const summary = css({
  display: 'grid',
  gap: '2px',
  margin: 0,
  fontSize: typeScale.sm,
  color: color.textSecondary,
})

const summaryName = css({ fontSize: typeScale.md, fontWeight: 600, color: color.text })

const wideMap = css({
  display: 'none',
  position: 'relative',
  [WIDE]: { display: 'block' },
})

const narrowMap = css({
  display: 'grid',
  gap: '20px',
  padding: '16px',
  [WIDE]: { display: 'none' },
})

const plainList = css({ listStyle: 'none', margin: 0, padding: 0 })

const narrowList = css({
  display: 'grid',
  gap: '8px',
  listStyle: 'none',
  margin: 0,
  padding: 0,
})

const edgeLayer = css({
  position: 'absolute',
  inset: 0,
  width: '100%',
  height: '100%',
  pointerEvents: 'none',
})

const stepGroup = css({
  position: 'absolute',
  boxSizing: 'border-box',
  border: `1px solid ${color.border}`,
  borderRadius: '12px',
  background: color.surface,
})

const nodeBox = css({
  boxSizing: 'border-box',
  background: color.surface,
  border: `1px solid ${color.borderStrong}`,
  borderRadius: '8px',
})

const mapNode = css({ position: 'absolute', height: `${NODE_HEIGHT}px` })

const narrowNode = css({ position: 'relative', minHeight: '56px' })

const nodeAffected = css({ borderColor: color.warning, background: color.warningTint })

const nodeChanged = css({
  borderColor: color.action,
  outline: `2px solid ${color.action}`,
  boxShadow: elevation.md,
})

const nodeUnknown = css({ borderStyle: 'dashed', background: color.page })

const nodeBody = css({
  position: 'relative',
  boxSizing: 'border-box',
  display: 'grid',
  alignContent: 'center',
  gap: '2px',
  height: '100%',
  minHeight: '54px',
  padding: '0 14px',
})

const nodeKind = css({
  fontSize: typeScale.xs,
  color: color.textSecondary,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
})

const nodeName = css({
  fontSize: typeScale.md,
  fontWeight: 600,
  lineHeight: 1.3,
  color: color.text,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
})

const nodeFlag = css({ position: 'absolute', top: '8px', right: '10px', display: 'flex' })
