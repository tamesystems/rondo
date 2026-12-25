import { css, on, ref, type Handle, type RemixNode } from 'remix/component'

import {
  getBlockChildLists,
  type StackAction,
  type StackBlock,
  type StackCard,
  type StackSelection,
  type StackSpec,
} from '@tamesystems/rondo-stacks'
import {
  Button,
  color,
  elevation,
  Icon,
  muted,
  observeResize,
  requestRender,
  StatusBadge,
  type IconName,
  typeScale,
  density,
} from '@tamesystems/rondo-ui'

import { blockCatalogLabel } from './block-catalog.ts'

export interface FlowEdge {
  readonly kind: 'card' | 'drawer' | 'query' | 'mutation' | 'e1App' | 'plc' | 'print'
  readonly triggerLabel: string
  readonly targetLabel: string
  readonly targetCardId?: string | undefined
  readonly writes?: string | undefined
  readonly selection: StackSelection
}

/** JD Edwards program and read-back table a write binding is known to touch. */
export function writeObjects(spec: StackSpec, key: string): string {
  const binding = spec.orchestrations[key]
  if (binding?.mode !== 'mutation') {
    return ''
  }
  const readBack = spec.orchestrations[binding.reconcileBinding?.bindingKey ?? '']
  const objects = [binding.formService?.formName.split('_')[0], readBack?.dataService?.targetName]
  return objects.filter((name) => name !== undefined).join(' · ')
}

export interface FlowCardNode {
  readonly index: number
  readonly card: StackCard
  readonly isInitial: boolean
  readonly isDrawerTarget: boolean
  readonly hasGuard: boolean
  readonly autoLoadLabels: readonly string[]
  readonly blockSummary: readonly string[]
  readonly edges: readonly FlowEdge[]
}

function pushSingleStepEdge(
  spec: StackSpec,
  step: StackAction,
  triggerLabel: string,
  selection: StackSelection,
  out: FlowEdge[],
): void {
  if (step.type === 'navigate') {
    const dest = spec.cards.find((c) => c.id === step.cardId)
    out.push({
      kind: step.presentation === 'drawer' ? 'drawer' : 'card',
      triggerLabel,
      targetLabel: dest?.title ?? step.cardId,
      targetCardId: step.cardId,
      selection,
    })
    return
  }
  if (step.type === 'callOrchestration') {
    const binding = spec.orchestrations[step.binding]
    out.push({
      kind: binding?.mode === 'mutation' ? 'mutation' : 'query',
      triggerLabel,
      targetLabel: binding?.label ?? step.binding,
      writes: writeObjects(spec, step.binding),
      selection,
    })
    collectEdgesFromActions({
      spec,
      actions: step.onSuccess,
      triggerLabel: `${triggerLabel} (on success)`,
      selection,
      out,
    })
    return
  }
  if (step.type === 'openE1App') {
    out.push({ kind: 'e1App', triggerLabel, targetLabel: `E1 ${step.appId}`, selection })
  }
  pushWriteStepEdge(spec, step, triggerLabel, selection, out)
}

/** JD Edwards objects the steps of a transaction are known to write, each named once. */
function transactionWrites(spec: StackSpec, transactionId: string): string {
  const objects = (spec.transactions?.[transactionId]?.steps ?? []).flatMap((step) =>
    'binding' in step ? writeObjects(spec, step.binding).split(' · ') : [],
  )
  return [...new Set(objects)].filter((name) => name !== '').join(' · ')
}

/** Edges for writes that are not a single orchestration call: transactions, PLC tags, ZPL labels. */
function pushWriteStepEdge(
  spec: StackSpec,
  step: StackAction,
  triggerLabel: string,
  selection: StackSelection,
  out: FlowEdge[],
): void {
  if (step.type === 'runTransaction') {
    out.push({
      kind: 'mutation',
      triggerLabel,
      targetLabel: spec.transactions?.[step.transactionId]?.label ?? step.transactionId,
      writes: transactionWrites(spec, step.transactionId),
      selection,
    })
    collectEdgesFromActions({
      spec,
      actions: step.onSuccess,
      triggerLabel: `${triggerLabel} (on success)`,
      selection,
      out,
    })
  } else if (step.type === 'writeTag') {
    const targetLabel = spec.tags?.[step.tag]?.label ?? step.tag
    out.push({ kind: 'plc', triggerLabel, targetLabel, selection })
  } else if (step.type === 'printLabel' && step.format === 'zpl') {
    out.push({ kind: 'print', triggerLabel, targetLabel: step.label, selection })
  }
}

function collectEdgesFromActions(options: {
  readonly spec: StackSpec
  readonly actions: readonly StackAction[] | undefined
  readonly triggerLabel: string
  readonly selection: StackSelection
  readonly out: FlowEdge[]
}): void {
  for (const step of options.actions ?? []) {
    pushSingleStepEdge(options.spec, step, options.triggerLabel, options.selection, options.out)
  }
}

function collectTableEdges(
  spec: StackSpec,
  cardId: string,
  block: Extract<StackBlock, { kind: 'table' }>,
  out: FlowEdge[],
): void {
  const tableSel: StackSelection = { kind: 'block', cardId, blockId: block.id }
  if (block.rowActions && block.rowActions.length > 0) {
    collectEdgesFromActions({
      spec,
      actions: block.rowActions,
      triggerLabel: block.rowActionLabel ?? 'Row click',
      selection: tableSel,
      out,
    })
  }
  for (const btn of block.rowButtons ?? []) {
    collectEdgesFromActions({
      spec,
      actions: btn.actions,
      triggerLabel: `${btn.label} (row)`,
      selection: tableSel,
      out,
    })
  }
  if (block.bulkAction) {
    const bulkBinding = spec.orchestrations[block.bulkAction.binding]
    out.push({
      kind: bulkBinding?.mode === 'mutation' ? 'mutation' : 'query',
      triggerLabel: `${block.bulkAction.label} (bulk)`,
      targetLabel: bulkBinding?.label ?? block.bulkAction.binding,
      writes: writeObjects(spec, block.bulkAction.binding),
      selection: tableSel,
    })
  }
}

function collectButtonListEdges(
  spec: StackSpec,
  cardId: string,
  blockId: string,
  buttons: readonly {
    readonly id: string
    readonly label: string
    readonly actions: readonly StackAction[]
  }[],
  out: FlowEdge[],
): void {
  for (const btn of buttons) {
    collectEdgesFromActions({
      spec,
      actions: btn.actions,
      triggerLabel: btn.label,
      selection: { kind: 'action', cardId, blockId, buttonId: btn.id },
      out,
    })
  }
}

function collectCardBlockEdges(
  spec: StackSpec,
  cardId: string,
  blocks: readonly StackBlock[],
  out: FlowEdge[],
  summary: string[],
): void {
  for (const block of blocks) {
    if (block.kind !== 'section') {
      summary.push(blockCatalogLabel(block.kind, 'short'))
    }
    if (block.kind === 'form') {
      collectButtonListEdges(spec, cardId, block.id, block.actions, out)
    } else if (block.kind === 'actions') {
      collectButtonListEdges(spec, cardId, block.id, block.buttons, out)
    } else if (block.kind === 'table') {
      collectTableEdges(spec, cardId, block, out)
    } else {
      for (const child of getBlockChildLists(block)) {
        collectCardBlockEdges(spec, cardId, child.blocks, out, summary)
      }
    }
  }
}

/** Pure workflow graph extractor for the Studio Interactive Card Flow Map. */
export function extractCardFlowGraph(spec: StackSpec): readonly FlowCardNode[] {
  const drawerTargets = new Set<string>()
  const rawNodes = spec.cards.map((card, index) => {
    const edges: FlowEdge[] = []
    const summary: string[] = []
    collectCardBlockEdges(spec, card.id, card.blocks, edges, summary)
    for (const edge of edges) {
      if (edge.kind === 'drawer' && edge.targetCardId) {
        drawerTargets.add(edge.targetCardId)
      }
    }
    const autoLoadLabels = (card.onEnter ?? [])
      .filter((s): s is Extract<StackAction, { type: 'callOrchestration' }> => {
        return s.type === 'callOrchestration'
      })
      .map((s) => spec.orchestrations[s.binding]?.label ?? s.binding)

    return {
      index,
      card,
      isInitial: card.id === spec.initialCard,
      hasGuard: card.guard !== undefined,
      autoLoadLabels,
      blockSummary: [...new Set(summary)],
      edges,
    }
  })

  return rawNodes.map((node) => ({
    ...node,
    isDrawerTarget: drawerTargets.has(node.card.id),
  }))
}

const EDGE_BADGE_MAP: Record<
  FlowEdge['kind'],
  {
    readonly tone: 'info' | 'warning' | 'neutral' | 'success'
    readonly icon: IconName
    readonly label: string
  }
> = {
  card: { tone: 'info', icon: 'layout', label: 'Card' },
  drawer: { tone: 'info', icon: 'panelRight', label: 'Drawer' },
  query: { tone: 'neutral', icon: 'search', label: 'Read' },
  mutation: { tone: 'warning', icon: 'alert', label: 'Write' },
  e1App: { tone: 'success', icon: 'external', label: 'E1 App' },
  plc: { tone: 'warning', icon: 'alert', label: 'PLC write' },
  print: { tone: 'neutral', icon: 'file', label: 'ZPL' },
}

export interface FlowMapViewProps {
  readonly spec: StackSpec
  readonly activeCardId: string
  readonly selection: StackSelection
  readonly onSelectCard: (cardId: string) => void
  readonly onOpenCardCanvas: (cardId: string) => void
  readonly onSelectEdge: (cardId: string, selection: StackSelection) => void
  readonly onConnectCards?:
    | ((fromCardId: string, toCardId: string, presentation: 'card' | 'drawer') => void)
    | undefined
  readonly onAddCard: () => void
  readonly onClose: () => void
}

function renderCardNode(node: FlowCardNode, selected: boolean, props: FlowMapViewProps): RemixNode {
  const { card } = node
  return (
    <article
      key={card.id}
      aria-label={`Flow card ${card.title}`}
      mix={[
        nodeCard,
        selected ? nodeCardSelected : undefined,
        on('click', () => props.onSelectCard(card.id)),
        on('dblclick', () => props.onOpenCardCanvas(card.id)),
      ]}
    >
      <div mix={nodeTop}>
        <div mix={nodeTitleWrap}>
          <span mix={nodeStepNum}>{node.index + 1}</span>
          <strong mix={nodeTitle}>{card.title}</strong>
        </div>
        <div mix={badgeRow}>
          {node.isInitial ? <StatusBadge tone="info" icon="star" label="Start" /> : null}
          {node.isDrawerTarget ? (
            <StatusBadge tone="neutral" icon="panelRight" label="Drawer" />
          ) : null}
          {node.hasGuard ? <StatusBadge tone="warning" icon="alert" label="Guarded" /> : null}
        </div>
      </div>

      {card.description ? <p mix={[muted, nodeDesc]}>{card.description}</p> : null}

      {node.autoLoadLabels.length > 0 ? (
        <div mix={metaStrip}>
          <Icon name="rotate" size={12} color={color.brand} />
          <span>{`On open: ${node.autoLoadLabels.join(', ')}`}</span>
        </div>
      ) : null}

      {node.blockSummary.length > 0 ? (
        <div mix={chipRow}>
          {node.blockSummary.map((label) => (
            <span key={label} mix={blockChip}>
              {label}
            </span>
          ))}
        </div>
      ) : null}

      <div mix={edgeSection}>
        <span mix={edgeHeading}>{`Connections & JDE calls (${node.edges.length})`}</span>
        {node.edges.length === 0 ? (
          <p mix={[muted, emptyEdgeNote]}>No button or row actions wired yet.</p>
        ) : (
          <div mix={edgeList}>
            {node.edges.map((edge, idx) => {
              const badge = EDGE_BADGE_MAP[edge.kind]
              return (
                <button
                  key={`${edge.triggerLabel}-${edge.targetLabel}-${idx}`}
                  type="button"
                  mix={[
                    edgeRowBtn,
                    on('click', (event) => {
                      event.stopPropagation()
                      props.onSelectEdge(card.id, edge.selection)
                    }),
                  ]}
                >
                  <span mix={edgeTrigger}>{edge.triggerLabel}</span>
                  <span mix={edgeArrowWrap}>
                    <Icon name="arrowRight" size={12} color={color.textSecondary} />
                    <span mix={edgeTarget}>{edge.targetLabel}</span>
                    <StatusBadge tone={badge.tone} icon={badge.icon} label={badge.label} />
                    {edge.writes ? <span mix={blockChip}>{`Writes ${edge.writes}`}</span> : null}
                  </span>
                </button>
              )
            })}
          </div>
        )}
        {props.onConnectCards && props.spec.cards.length > 1 ? (
          <div mix={connectRow}>
            {props.spec.cards
              .filter((other) => other.id !== card.id)
              .slice(0, 3)
              .map((other) => (
                <button
                  key={other.id}
                  type="button"
                  mix={[
                    connectChip,
                    on('click', (event) => {
                      event.stopPropagation()
                      props.onConnectCards?.(card.id, other.id, 'drawer')
                    }),
                  ]}
                >
                  {`+ Drawer → ${other.title}`}
                </button>
              ))}
          </div>
        ) : null}
      </div>

      <div mix={nodeFooter}>
        <Button
          size="sm"
          variant="secondary"
          onPress={() => {
            props.onOpenCardCanvas(card.id)
          }}
        >
          Edit on canvas →
        </Button>
      </div>
    </article>
  )
}

/** Advance per character, erring wide, of the diagram's semibold 13px titles and 12px labels. */
const TITLE_CHAR_PX = 7.4
const LABEL_CHAR_PX = 6.9
/** The width the diagram has inside a full-width flow frame, used until its panel is measured. */
const DIAGRAM_BASE_W = 900
/** Side padding of the diagram's panel. */
const PANEL_PAD_X = 12
const LANE_H = 22

/** Breaks a title into lines of at most `maxChars` characters, never inside a word. */
function wrapWords(text: string, maxChars: number): string[] {
  const lines: string[] = []
  for (const word of text.split(/\s+/)) {
    const last = lines.at(-1)
    if (last !== undefined && last.length + 1 + word.length <= maxChars) {
      lines[lines.length - 1] = `${last} ${word}`
    } else {
      lines.push(word)
    }
  }
  return lines
}

interface CardTransition {
  readonly from: number
  readonly to: number
  readonly label: string
  readonly isDrawer: boolean
}

function collectCardTransitions(nodes: readonly FlowCardNode[]): CardTransition[] {
  const indexById = new Map(nodes.map((n, i) => [n.card.id, i]))
  return nodes.flatMap((node) =>
    node.edges.flatMap((edge) => {
      const to = indexById.get(edge.targetCardId ?? '')
      return to === undefined || to === node.index
        ? []
        : [{ from: node.index, to, label: edge.triggerLabel, isDrawer: edge.kind === 'drawer' }]
    }),
  )
}

/**
 * Gives each connector a lane above (forward) or below (backward) the cards, shortest first, so
 * no two in a lane share a stretch of the row. Its label sits in the gap beside the card it
 * leaves, where no other connector rises or falls.
 */
function placeTransitions(
  transitions: readonly CardTransition[],
  centre: (index: number) => number,
  svgW: number,
) {
  const lanes = { forward: [] as [number, number][][], back: [] as [number, number][][] }
  const reach = (tr: CardTransition) => Math.abs(tr.to - tr.from)
  const sorted = [...transitions].sort((a, b) => reach(a) - reach(b))
  const placed = sorted.map((tr) => {
    const [x1, x2] = [centre(tr.from), centre(tr.to)]
    const half = (tr.label.length * LABEL_CHAR_PX) / 2
    const gapMid = (x1 + centre(tr.from + Math.sign(tr.to - tr.from))) / 2
    const x = Math.min(svgW - 8 - half, Math.max(8 + half, gapMid))
    const left = Math.min(x - half, Math.min(x1, x2) + 20)
    const right = Math.max(x + half, Math.max(x1, x2) - 20)
    const side = tr.to > tr.from ? lanes.forward : lanes.back
    let lane = side.findIndex((spans) => spans.every(([l, r]) => right + 10 < l || left - 10 > r))
    if (lane === -1) {
      lane = side.push([]) - 1
    }
    side[lane]?.push([left, right])
    return { ...tr, x, lane }
  })
  return { placed, forwardLanes: lanes.forward.length, backLanes: lanes.back.length }
}

function renderCardTransitionSvg(
  nodes: readonly FlowCardNode[],
  frameW: number,
  fitPanel: ReturnType<typeof ref>,
): RemixNode {
  if (nodes.length < 2) {
    return null
  }
  const titles = nodes.map((node) => wrapWords(`${node.index + 1}. ${node.card.title}`, 42))
  const longestLine = Math.max(...titles.flat().map((line) => line.length))
  const nodeW = Math.min(340, Math.max(220, Math.ceil(longestLine * TITLE_CHAR_PX) + 28))
  const nodeH = 28 + 16 * Math.max(...titles.map((lines) => lines.length))
  const padX = 24
  // Spread the cards over the frame, so a short flow is not a small island in a wide panel.
  const spare = frameW - padX * 2 - nodes.length * nodeW
  const colW = nodeW + Math.min(160, Math.max(50, Math.floor(spare / (nodes.length - 1))))
  const rowW = nodes.length * colW - (colW - nodeW)
  const transitions = collectCardTransitions(nodes)
  const longestLabel = Math.max(0, ...transitions.map((tr) => tr.label.length * LABEL_CHAR_PX))
  const svgW = Math.max(rowW + padX * 2, Math.ceil(longestLabel) + 16)
  const nodeX = (index: number) => (svgW - rowW) / 2 + index * colW
  const { placed, forwardLanes, backLanes } = placeTransitions(
    transitions,
    (index) => nodeX(index) + nodeW / 2,
    svgW,
  )
  const above = forwardLanes > 0 ? LANE_H * forwardLanes + 18 : 12
  const below = backLanes > 0 ? LANE_H * backLanes + 22 : 12
  const svgH = Math.max(160, above + nodeH + below)
  const topY = above + (svgH - above - nodeH - below) / 2
  return (
    <div mix={[svgMapWrap, fitPanel]}>
      <svg
        role="img"
        aria-label="Card workflow transitions diagram"
        viewBox={`0 0 ${svgW} ${svgH}`}
        style={{ minWidth: `${svgW}px`, height: `${svgH}px` }}
        mix={svgMapEl}
      >
        <defs>
          <marker
            id="rondo-flow-arrow"
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 0 1 L 10 5 L 0 9 z" fill={color.brand} />
          </marker>
        </defs>
        {placed.map((tr, idx) => {
          const x1 = nodeX(tr.from) + nodeW / 2
          const x2 = nodeX(tr.to) + nodeW / 2
          const forward = tr.to > tr.from
          const yAnchor = forward ? topY : topY + nodeH
          // Out of the card, along its lane, into the target: square, with 8px rounded corners.
          const out = forward ? -1 : 1
          const runY = yAnchor + out * (20 + LANE_H * tr.lane)
          const d = `M ${x1} ${yAnchor} V ${runY - out * 8} Q ${x1} ${runY} ${x1 - out * 8} ${runY} H ${x2 + out * 8} Q ${x2} ${runY} ${x2} ${runY - out * 8} V ${yAnchor}`
          return (
            <g key={`${tr.from}-${tr.to}-${idx}`} style={{ color: color.brand }}>
              <title>{tr.label}</title>
              <path
                d={d}
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-dasharray={tr.isDrawer ? '4 3' : undefined}
                marker-end="url(#rondo-flow-arrow)"
              />
              <text
                x={tr.x}
                y={runY + (forward ? -5 : 15)}
                text-anchor="middle"
                fill="currentColor"
                stroke={color.surface}
                stroke-width="3"
                paint-order="stroke"
                font-size="12"
                font-weight="600"
              >
                {tr.label}
              </text>
            </g>
          )
        })}
        {nodes.map((node) => {
          const x = nodeX(node.index)
          const lines = titles[node.index] ?? []
          return (
            <g key={node.card.id}>
              <title>{node.card.title}</title>
              <rect
                x={x}
                y={topY}
                width={nodeW}
                height={nodeH}
                rx="8"
                fill={color.surface}
                stroke={color.brand}
                stroke-width={node.isInitial ? '2' : '1.2'}
              />
              <text
                x={x + nodeW / 2}
                y={topY + nodeH / 2 + 4 - 8 * (lines.length - 1)}
                text-anchor="middle"
                fill={color.text}
                font-size="13"
                font-weight="600"
              >
                {lines.length === 1
                  ? lines[0]
                  : lines.map((line, row) => (
                      <tspan key={line} x={x + nodeW / 2} dy={row === 0 ? 0 : 16}>
                        {row < lines.length - 1 ? `${line} ` : line}
                      </tspan>
                    ))}
              </text>
            </g>
          )
        })}
      </svg>
    </div>
  )
}

/** The card transitions diagram, laid out for the width its panel really has. */
function FlowDiagram(handle: Handle<{ readonly nodes: readonly FlowCardNode[] }>) {
  let frameW = DIAGRAM_BASE_W
  const fitPanel = ref((panel, signal) => {
    const measure = () => {
      // A pixel under the panel's own width, so a fractional width never rounds up into a scrollbar.
      const width = panel.clientWidth - PANEL_PAD_X * 2 - 1
      if (width > 0 && width !== frameW && !signal.aborted) {
        frameW = width
        requestRender(handle)
      }
    }
    observeResize(panel, signal, measure)
    measure()
  })
  return () => renderCardTransitionSvg(handle.props.nodes, frameW, fitPanel)
}

/** Interactive HyperCard-style card flow map showing cards, auto-load lookups, guards, and transitions. */
export function renderFlowMapView(props: FlowMapViewProps): RemixNode {
  const nodes = extractCardFlowGraph(props.spec)
  const navMode = `Navigation: ${props.spec.meta.navigation ?? 'tabs'}`
  return (
    <div mix={flowStage} role="region" aria-label="Workflow flow map">
      <div mix={flowFrame}>
        <div mix={flowHeader}>
          <div mix={flowHeadingGroup}>
            <div mix={flowTitleRow}>
              <Icon name="flow" size={16} color={color.brand} />
              <h2 mix={flowTitle}>Card flow</h2>
              <span mix={navPill}>{navMode}</span>
            </div>
            <p mix={[muted, flowSubtitle]}>
              Click any card or connection to inspect it, or double-click a card to jump back to the
              live canvas.
            </p>
          </div>
          <div mix={flowActions}>
            <Button size="sm" variant="secondary" onPress={props.onAddCard}>
              + Add card
            </Button>
            <Button size="sm" variant="secondary" onPress={props.onClose}>
              Back to canvas
            </Button>
          </div>
        </div>

        <FlowDiagram nodes={nodes} />

        <div mix={flowGrid}>
          {nodes.map((node) => {
            const isSelected =
              props.selection.kind === 'card'
                ? props.selection.cardId === node.card.id
                : props.activeCardId === node.card.id
            return renderCardNode(node, isSelected, props)
          })}
        </div>
      </div>
    </div>
  )
}

const flowStage = css({
  minWidth: 0,
  minHeight: 0,
  overflowY: 'auto',
  background: color.page,
  padding: '20px 24px 32px',
})
const flowFrame = css({
  maxWidth: '940px',
  margin: '0 auto',
  display: 'grid',
  gap: '16px',
})
const connectRow = css({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '4px',
  paddingTop: '6px',
})
const connectChip = css({
  appearance: 'none',
  margin: 0,
  padding: '2px 8px',
  borderRadius: '999px',
  border: '1px solid transparent',
  background: 'transparent',
  color: color.brandHover,
  fontFamily: 'inherit',
  fontSize: typeScale.xxs,
  fontWeight: 600,
  cursor: 'pointer',
  '&:hover': { background: color.brandTint },
})
const flowHeader = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'flex-start',
  justifyContent: 'space-between',
  gap: '12px',
})
const flowHeadingGroup = css({ display: 'grid', gap: '4px' })
const flowTitleRow = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '8px',
})
const flowTitle = css({ margin: 0, fontSize: typeScale.lg, fontWeight: 600, color: color.text })
const navPill = css({
  fontSize: typeScale.xxs,
  fontWeight: 600,
  color: color.textSecondary,
  background: color.surface,
  border: `1px solid ${color.border}`,
  borderRadius: '999px',
  padding: '2px 8px',
})
const flowSubtitle = css({ margin: 0, fontSize: typeScale.sm, lineHeight: 1.45 })
const flowActions = css({ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 })
const svgMapWrap = css({
  overflowX: 'auto',
  padding: `8px ${PANEL_PAD_X}px`,
  borderRadius: '8px',
  border: `1px solid ${color.border}`,
  background: color.surface,
})
const svgMapEl = css({ display: 'block', width: '100%' })
const flowGrid = css({
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
  gap: '14px',
  alignItems: 'start',
})
const nodeCard = css({
  display: 'grid',
  gap: '10px',
  padding: '14px 16px',
  borderRadius: '8px',
  background: color.surface,
  border: `1px solid ${color.border}`,
  boxShadow: elevation.xs,
  cursor: 'pointer',
  transition: 'border-color 120ms ease, box-shadow 120ms ease',
  '&:hover': {
    borderColor: color.brand,
    boxShadow: `0 2px 8px color-mix(in srgb, ${color.brand} 12%, transparent)`,
  },
})
const nodeCardSelected = css({
  borderColor: color.brand,
  boxShadow: `0 0 0 2px ${color.brandTint}`,
})
const nodeTop = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})
const nodeTitleWrap = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '8px',
  minWidth: 0,
})
const nodeStepNum = css({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '22px',
  height: '22px',
  borderRadius: '999px',
  background: color.action,
  color: color.actionText,
  fontSize: typeScale.xxs,
  fontWeight: 700,
  flexShrink: 0,
})
const nodeTitle = css({ fontSize: density.bodyFontSize, fontWeight: 600, color: color.text })
const badgeRow = css({ display: 'flex', flexWrap: 'wrap', gap: '4px' })
const nodeDesc = css({ margin: 0, fontSize: typeScale.xs, lineHeight: 1.45, textWrap: 'pretty' })
const metaStrip = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  padding: '5px 8px',
  borderRadius: '5px',
  background: color.brandTint,
  color: color.brandHover,
  fontSize: typeScale.xxs,
  fontWeight: 600,
})
const chipRow = css({ display: 'flex', flexWrap: 'wrap', gap: '5px' })
const blockChip = css({
  fontSize: typeScale.xxs,
  fontWeight: 500,
  color: color.textSecondary,
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
  borderRadius: '4px',
  padding: '1px 6px',
  whiteSpace: 'nowrap',
})
const edgeSection = css({
  display: 'grid',
  gap: '6px',
  paddingTop: '8px',
  borderTop: `1px solid ${color.border}`,
})
const edgeHeading = css({
  fontSize: typeScale.xxs,
  fontWeight: 600,
  textTransform: 'uppercase',
  letterSpacing: '0.03em',
  color: color.textSecondary,
})
const emptyEdgeNote = css({ margin: 0, fontSize: typeScale.xs })
const edgeList = css({ display: 'grid', gap: '5px' })
const edgeRowBtn = css({
  appearance: 'none',
  margin: 0,
  width: '100%',
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '6px',
  padding: '6px 8px',
  borderRadius: '5px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
  fontFamily: 'inherit',
  fontSize: typeScale.xs,
  color: color.text,
  textAlign: 'left',
  cursor: 'pointer',
  transition: 'border-color 120ms ease, background-color 120ms ease',
  '&:hover': { borderColor: color.brand, background: color.brandTint },
  '&:focus-visible': { outline: `2px solid ${color.focus}` },
})
const edgeTrigger = css({ fontWeight: 600, color: color.text })
const edgeArrowWrap = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '5px',
  minWidth: 0,
})
const edgeTarget = css({
  color: color.textSecondary,
  fontWeight: 500,
})
const nodeFooter = css({
  display: 'flex',
  justifyContent: 'flex-end',
  paddingTop: '4px',
})
