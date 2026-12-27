import { css, on, type Handle, type RemixNode } from 'remix/component'

import {
  button,
  Button,
  color,
  elevation,
  Icon,
  ToggleButton,
  tokens,
  typeScale,
} from '@tamesystems/rondo-ui'

import { stepKindBadge } from './FlowCanvas.tsx'
import {
  formatImpactManualChecklistMarkdown,
  type ImpactCaller,
  type ImpactMap,
  type ImpactObjectNode,
  type ImpactState,
  type ImpactStepNode,
} from './impact-map.ts'
import type { StepKey } from './step-index.ts'

// "What breaks if I change this?": callers on the left, steps in the middle, JD Edwards objects on
// the right. Wide panes draw a wired map; narrow panes list only what the change reaches.

const WHOLE_QUESTION = 'What this orchestration touches'
const OUTSIDE_CALLERS = 'Outside callers'
const STEP_QUESTION = 'What breaks if I change this?'

export interface ImpactMapViewProps {
  readonly map: ImpactMap
  readonly onSelectStep: (key: StepKey) => void
  readonly activeObjectId?: string | undefined
  readonly onInspectObject?: ((object: ImpactObjectNode) => void) | undefined
  readonly onOpenCaller?: ((caller: ImpactCaller) => void) | undefined
  readonly canOpenCaller?: ((caller: ImpactCaller) => boolean) | undefined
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
  readonly access?: ImpactObjectNode['access']
  readonly stepKeys: readonly StepKey[]
  readonly object?: ImpactObjectNode | undefined
  readonly y: number
}

interface MapLayout {
  readonly steps: readonly PlacedStep[]
  readonly objects: readonly PlacedObject[]
  readonly focusY: number
  readonly height: number
}

function objectKind(object: ImpactObjectNode): string {
  const noun = {
    table: 'Table',
    application: 'Form',
    view: 'View',
    report: 'Report',
    workflow: 'Workflow process',
  } as const
  if (object.kind === 'connector') {
    return 'Connector'
  }
  if (object.kind === 'bsfn') {
    return object.evidence === 'observed' ? 'Business function' : 'Business function · inferred'
  }
  return `${noun[object.kind]} · ${object.access === 'read' ? 'reads' : 'writes'}`
}

/** Callers are reached by any change to a step; with no step chosen they are only listed. */
function callerState(map: ImpactMap): ImpactState {
  return map.focus === null ? 'calm' : 'affected'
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
    if (key === map.focus?.key) {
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
          access: object.access,
          stepKeys: object.stepKeys,
          object,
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
    tone: edgeTone(callerState(map)),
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

function renderNodeBody(
  kind: string,
  name: string,
  state: ImpactState | 'unknown',
  access?: ImpactObjectNode['access'],
): RemixNode {
  return (
    <span mix={nodeBody}>
      <span mix={nodeKind}>
        {access === 'write' ? (
          <span mix={writeMark}>
            <Icon name="alert" size={12} color={color.warning} />
          </span>
        ) : null}
        <span mix={kindText}>{state === 'unsure' ? `${kind} · can’t tell` : kind}</span>
      </span>
      <strong mix={nodeName} title={name}>
        {name}
      </strong>
      {state === 'affected' ? (
        <span mix={[iconLabel, nodeFlag]}>
          <Icon name="alert" size={12} color={color.warning} />
          <span>Affected</span>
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

function renderCallerNode(
  caller: ImpactCaller,
  state: ImpactState,
  onOpenCaller: ImpactMapViewProps['onOpenCaller'],
  canOpenCaller: ImpactMapViewProps['canOpenCaller'],
): { readonly interactive: boolean; readonly body: RemixNode } {
  const content = renderNodeBody(caller.kind, caller.name, state)
  if (!onOpenCaller || (canOpenCaller !== undefined && !canOpenCaller(caller))) {
    return { interactive: false, body: content }
  }
  const label = `Open ${caller.name} (${caller.kind})`
  return {
    interactive: true,
    body: (
      <button
        type="button"
        aria-label={label}
        title={label}
        mix={[cardAction, on('click', () => onOpenCaller(caller))]}
      >
        {content}
      </button>
    ),
  }
}

function renderObjectNode(
  object: ImpactObjectNode,
  activeObjectId: string | undefined,
  onInspectObject: ImpactMapViewProps['onInspectObject'],
): { readonly interactive: boolean; readonly active: boolean; readonly body: RemixNode } {
  const kind = objectKind(object)
  const content = renderNodeBody(kind, object.objectId, object.state, object.access)
  if (!onInspectObject) {
    return { interactive: false, active: false, body: content }
  }
  const active = activeObjectId === object.objectId
  const verb = object.kind === 'connector' ? 'Open' : 'Inspect'
  const label = `${verb} ${object.objectId} (${kind})`
  return {
    interactive: true,
    active,
    body: (
      <ToggleButton
        variant="bare"
        pressed={active}
        ariaLabel={label}
        title={label}
        onToggle={() => onInspectObject(object)}
      >
        {content}
      </ToggleButton>
    ),
  }
}

function renderOutsideCallers(): RemixNode {
  return renderNodeBody('Trail stops here', OUTSIDE_CALLERS, 'unknown')
}

function renderWideMap(props: ImpactMapViewProps): RemixNode {
  const { map, onSelectStep, activeObjectId, onInspectObject, onOpenCaller, canOpenCaller } = props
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
        {map.callers.map((caller, index) => {
          const rendered = renderCallerNode(caller, callerState(map), onOpenCaller, canOpenCaller)
          return (
            <li
              key={caller.id}
              data-interactive={rendered.interactive ? 'true' : undefined}
              mix={[
                nodeBox,
                mapNode,
                stateStyle(callerState(map)),
                rendered.interactive ? nodeInteractive : undefined,
              ]}
              style={boxStyle('callers', STAGE_PAD + index * OBJECT_PITCH)}
            >
              {rendered.body}
            </li>
          )
        })}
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
        {layout.objects.map((placed) => {
          const rendered = placed.object
            ? renderObjectNode(placed.object, activeObjectId, onInspectObject)
            : {
                interactive: false,
                active: false,
                body: renderNodeBody(placed.kind, placed.name, placed.state, placed.access),
              }
          return (
            <li
              key={placed.id}
              data-access={placed.access}
              data-interactive={rendered.interactive ? 'true' : undefined}
              mix={[
                nodeBox,
                mapNode,
                stateStyle(placed.state),
                rendered.interactive ? nodeInteractive : undefined,
                rendered.active ? nodeActive : undefined,
              ]}
              style={boxStyle('objects', placed.y)}
            >
              {rendered.body}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

function renderNarrowMap(props: ImpactMapViewProps): RemixNode {
  const { map, onSelectStep, activeObjectId, onInspectObject, onOpenCaller, canOpenCaller } = props
  const whole = map.focus === null
  const reached = map.objects.filter((object) => whole || object.state !== 'calm')
  const stops = map.trailStops.filter((stop) =>
    map.steps.some((node) => node.key === stop.stepKey && (whole || node.state !== 'calm')),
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
      <ul aria-label={whole ? 'Touched objects and callers' : 'Also affected'} mix={narrowList}>
        {map.callers.map((caller) => {
          const rendered = renderCallerNode(caller, callerState(map), onOpenCaller, canOpenCaller)
          return (
            <li
              key={caller.id}
              data-interactive={rendered.interactive ? 'true' : undefined}
              mix={[
                nodeBox,
                narrowNode,
                stateStyle(callerState(map)),
                rendered.interactive ? nodeInteractive : undefined,
              ]}
            >
              {rendered.body}
            </li>
          )
        })}
        {reached.map((object) => {
          const rendered = renderObjectNode(object, activeObjectId, onInspectObject)
          return (
            <li
              key={`${object.kind}:${object.objectId}`}
              data-access={object.access}
              data-interactive={rendered.interactive ? 'true' : undefined}
              mix={[
                nodeBox,
                narrowNode,
                stateStyle(object.state),
                rendered.interactive ? nodeInteractive : undefined,
                rendered.active ? nodeActive : undefined,
              ]}
            >
              {rendered.body}
            </li>
          )
        })}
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

/** The steps, callers and JD Edwards objects the header counts, as one total. */
export const impactItemCount = (map: ImpactMap): number =>
  map.steps.length + map.callers.length + map.objects.length

/** Every object is counted, so the total matches the nodes drawn; a change reaches some of them. */
function summaryOf(map: ImpactMap): string {
  const objects = countLabel(map.objects.length, 'JD Edwards object')
  const callers = countLabel(map.callers.length, 'caller')
  if (map.focus === null) {
    const reads = map.objects.filter((object) => object.access === 'read').length
    const access = `Writes ${map.objects.length - reads} · Reads ${reads}`
    return [countLabel(map.steps.length, 'step'), objects, access, callers].join(' · ')
  }
  const steps = map.steps.filter((node) => node.state === 'affected').length
  const reached = map.objects.filter((node) => node.state === 'affected').length
  return [countLabel(steps, 'later step'), `${reached} of ${objects}`, callers].join(' · ')
}

const IMPACT_LABEL: Readonly<Record<ImpactState | 'unknown', string>> = {
  changed: 'Changed',
  affected: 'Affected',
  unknown: 'Can’t trace',
  unsure: 'Can’t tell',
  calm: 'Not affected',
}

/** Nothing is changed or affected until a step is chosen, so only the dashed marking is explained. */
function renderLegend(map: ImpactMap): RemixNode {
  const states =
    map.focus === null ? (['unknown'] as const) : (['changed', 'affected', 'unknown'] as const)
  return (
    <ul aria-label="Legend" mix={headRow}>
      {states.map((state) => (
        <li key={state} mix={iconLabel}>
          <span mix={[nodeBox, legendSwatch, stateStyle(state)]} />
          {IMPACT_LABEL[state]}
        </li>
      ))}
      <li mix={iconLabel}>
        <span data-access="write" mix={[nodeBox, legendSwatch]} />
        Writes
      </li>
      <li mix={iconLabel}>
        <span mix={[nodeBox, legendSwatch]} />
        Reads
      </li>
    </ul>
  )
}

/** The map as audit rows, in the words the map shows. Cells that open a formula are made inert. */
function auditCsv(map: ImpactMap): string {
  const impact = (state: ImpactState | 'unknown') =>
    map.focus === null && state === 'calm' ? '' : IMPACT_LABEL[state]
  const stepsOf = (keys: readonly StepKey[]) =>
    map.steps.filter((node) => keys.includes(node.key)).map((node) => node.step.name)
  const object = (
    kind: string,
    name: string,
    state: ImpactState | 'unknown',
    keys: readonly StepKey[],
  ) => ['JD Edwards object', kind, name, impact(state), stepsOf(keys).join('; ')]
  const rows = [
    [map.focus === null ? WHOLE_QUESTION : STEP_QUESTION, map.focus?.step.name ?? map.name],
    ['Section', 'Kind', 'Name', 'Impact', 'Steps'],
    ...map.callers.map((caller) => ['Used by', caller.kind, caller.name, impact(callerState(map))]),
    ['Used by', 'Trail stops here', OUTSIDE_CALLERS, impact('unknown')],
    ...map.steps.map((node) => ['Step', stepKind(node), node.step.name, impact(node.state)]),
    ...map.objects.map((o) => object(objectKind(o), o.objectId, o.state, o.stepKeys)),
    ...map.trailStops.map((s) => object('Trail stops here', s.label, 'unknown', [s.stepKey])),
  ]
  const cell = (text = '') =>
    `"${(/^[=+\-@]/.test(text) ? `'${text}` : text).replaceAll('"', '""')}"`
  return rows
    .map((row) => Array.from({ length: 5 }, (_, column) => cell(row[column])).join(','))
    .join('\r\n')
}

function ImpactExport(
  handle: Handle<{ readonly csv: string; readonly checklistMd: string; readonly fileName: string }>,
) {
  let status = ''
  const copy = async () => {
    // Pages served without HTTPS have no clipboard.
    const clipboard: Clipboard | undefined = navigator.clipboard
    const copied = clipboard?.writeText(handle.props.csv).then(
      () => true,
      () => false,
    )
    status = (await copied) ? 'Copied' : 'The browser blocked copying. Download the CSV instead.'
    if (!handle.signal.aborted) {
      void handle.update()
    }
  }
  return () => (
    <div mix={[headRow, pushedRight]}>
      <span role="status" mix={statusText}>
        {status}
      </span>
      <Button size="sm" variant="secondary" onPress={() => void copy()}>
        Copy impact list
      </Button>
      <a
        mix={[button.secondary, button.small]}
        download={handle.props.fileName}
        href={`data:text/csv;charset=utf-8,${encodeURIComponent(handle.props.csv)}`}
      >
        Download CSV
      </a>
      <a
        mix={[button.secondary, button.small]}
        download={handle.props.fileName.replace(/\.csv$/, '-checklist.md')}
        href={`data:text/markdown;charset=utf-8,${encodeURIComponent(handle.props.checklistMd)}`}
        title="Download manual impact checklist"
      >
        Checklist
      </a>
    </div>
  )
}

/** Shows what the orchestration touches or, once a step is selected, what a change to it reaches. */
export function renderImpactMap(props: ImpactMapViewProps): RemixNode {
  const { map } = props
  return (
    <section aria-labelledby="impact-map-question" mix={mapCard}>
      <div mix={mapHead}>
        <div mix={headRow}>
          <h2 id="impact-map-question" mix={question}>
            {map.focus === null ? WHOLE_QUESTION : STEP_QUESTION}
          </h2>
          {renderLegend(map)}
        </div>
        <p aria-live="polite" mix={summary}>
          <strong mix={summaryName}>{map.focus?.step.name ?? map.name}</strong>
          <span>{summaryOf(map)}</span>
        </p>
        <ImpactExport
          csv={auditCsv(map)}
          checklistMd={formatImpactManualChecklistMarkdown(map)}
          fileName={`${map.name}-impact.csv`}
        />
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
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  alignItems: 'center',
  gap: '2px 8px',
  padding: '12px',
  [WIDE]: { gridTemplateColumns: 'minmax(0, 1fr) auto' },
  borderBottom: `1px solid ${color.border}`,
  background: color.surface,
})

const question = css({
  margin: 0,
  color: color.text,
  fontSize: tokens['font.size.body.lg'],
  fontWeight: 600,
  lineHeight: 1.25,
})

const headRow = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '4px 8px',
  listStyle: 'none',
  margin: 0,
  padding: 0,
  fontSize: typeScale.xs,
  color: color.textSecondary,
})
const statusText = css({
  '&:empty': { display: 'none' },
})
const pushedRight = css({
  justifyContent: 'flex-end',
  gap: '4px',
  [WIDE]: { gridColumn: 2, gridRow: '1 / span 2', flexWrap: 'nowrap' },
})
const iconLabel = css({ display: 'flex', alignItems: 'center', gap: '4px' })
// A short bar in the node's own border, the edge it explains: a square reads as an unchecked checkbox.
const legendSwatch = css({ flex: '0 0 auto', width: '20px', height: '6px', borderRadius: '3px' })

const summary = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'baseline',
  gap: '2px 8px',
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
  '&[data-access="write"]': { borderLeft: `3px solid ${color.warning}` },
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

const nodeInteractive = css({
  transition: 'border-color 120ms ease, box-shadow 120ms ease',
  '&:hover': {
    borderColor: color.action,
    boxShadow: elevation.sm,
  },
  '&:hover strong': {
    color: color.action,
  },
  '& strong::after': {
    content: '" ↗"',
    fontSize: typeScale.xs,
    fontWeight: 500,
    color: color.textSecondary,
  },
  '&:hover strong::after': {
    color: color.action,
  },
})

const nodeActive = css({
  borderColor: color.action,
  outline: `2px solid ${color.action}`,
  boxShadow: elevation.md,
})

const cardAction = css({
  appearance: 'none',
  display: 'block',
  width: '100%',
  height: '100%',
  border: 'none',
  borderRadius: 'inherit',
  background: 'transparent',
  padding: 0,
  color: 'inherit',
  fontFamily: 'inherit',
  textAlign: 'start',
  cursor: 'pointer',
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '-2px' },
})

const nodeBody = css({
  boxSizing: 'border-box',
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) auto',
  alignContent: 'center',
  gap: '2px 8px',
  height: '100%',
  minHeight: '54px',
  padding: '0 14px',
})

const nodeKind = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  minWidth: 0,
  fontSize: typeScale.xs,
  color: color.textSecondary,
})

const writeMark = css({ display: 'inline-flex', flex: '0 0 auto' })
const kindText = css({ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' })

const nodeName = css({
  gridColumn: '1 / -1',
  gridRow: 2,
  fontSize: typeScale.md,
  fontWeight: 600,
  lineHeight: 1.3,
  color: color.text,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
})

const nodeFlag = css({ gridColumn: 2, gridRow: 1, fontSize: typeScale.xs, fontWeight: 600 })
