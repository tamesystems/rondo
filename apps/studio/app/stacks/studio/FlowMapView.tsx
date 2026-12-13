import { css, on, type RemixNode } from 'remix/component'

import type {
  StackAction,
  StackBlock,
  StackCard,
  StackSelection,
  StackSpec,
} from '@tamesystems/rondo-stacks'
import { Button, color, Icon, muted, StatusBadge, type IconName } from '@tamesystems/rondo-ui'

export interface FlowEdge {
  readonly kind: 'card' | 'drawer' | 'query' | 'mutation' | 'e1App'
  readonly triggerLabel: string
  readonly targetLabel: string
  readonly targetCardId?: string | undefined
  readonly selection: StackSelection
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

const BLOCK_CHIP_LABELS: Record<StackBlock['kind'], string> = {
  section: 'Section',
  split: 'Split',
  form: 'Form',
  table: 'Table',
  facts: 'Facts',
  metrics: 'Metrics',
  banner: 'Banner',
  actions: 'Actions',
  rawResponse: 'Reply',
  fileUpload: 'Upload',
  chart: 'Chart',
  attachments: 'Attachments',
  decisionBar: 'Approval',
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
      summary.push(BLOCK_CHIP_LABELS[block.kind])
    }
    if (block.kind === 'form') {
      collectButtonListEdges(spec, cardId, block.id, block.actions, out)
    } else if (block.kind === 'actions') {
      collectButtonListEdges(spec, cardId, block.id, block.buttons, out)
    } else if (block.kind === 'table') {
      collectTableEdges(spec, cardId, block, out)
    } else if (block.kind === 'section') {
      collectCardBlockEdges(spec, cardId, block.blocks, out, summary)
    } else if (block.kind === 'split') {
      collectCardBlockEdges(spec, cardId, block.left, out, summary)
      collectCardBlockEdges(spec, cardId, block.right, out, summary)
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
}

export interface FlowMapViewProps {
  readonly spec: StackSpec
  readonly activeCardId: string
  readonly selection: StackSelection
  readonly onSelectCard: (cardId: string) => void
  readonly onOpenCardCanvas: (cardId: string) => void
  readonly onSelectEdge: (cardId: string, selection: StackSelection) => void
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
                  </span>
                </button>
              )
            })}
          </div>
        )}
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

/** Interactive HyperCard-style card flow map showing cards, auto-load lookups, guards, and transitions. */
export function renderFlowMapView(props: FlowMapViewProps): RemixNode {
  const nodes = extractCardFlowGraph(props.spec)
  const navMode =
    props.spec.meta.navigation === 'stepper' ? 'Guided wizard stepper' : 'Horizontal tabs'
  return (
    <div mix={flowStage} role="region" aria-label="Workflow flow map">
      <div mix={flowFrame}>
        <div mix={flowHeader}>
          <div mix={flowHeadingGroup}>
            <div mix={flowTitleRow}>
              <Icon name="flow" size={16} color={color.brand} />
              <h2 mix={flowTitle}>Workflow Flow Map</h2>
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
const flowTitle = css({ margin: 0, fontSize: '18px', fontWeight: 600, color: color.text })
const navPill = css({
  fontSize: '11px',
  fontWeight: 600,
  color: color.textSecondary,
  background: color.surface,
  border: `1px solid ${color.border}`,
  borderRadius: '999px',
  padding: '2px 8px',
})
const flowSubtitle = css({ margin: 0, fontSize: '13px', lineHeight: 1.45 })
const flowActions = css({ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 })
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
  boxShadow: '0 1px 2px rgba(20, 20, 20, 0.05)',
  cursor: 'pointer',
  transition: 'border-color 120ms ease, box-shadow 120ms ease',
  '&:hover': {
    borderColor: color.brand,
    boxShadow: '0 2px 8px rgba(0, 114, 206, 0.1)',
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
  color: '#FFFFFF',
  fontSize: '11px',
  fontWeight: 700,
  flexShrink: 0,
})
const nodeTitle = css({ fontSize: '15px', fontWeight: 600, color: color.text })
const badgeRow = css({ display: 'flex', flexWrap: 'wrap', gap: '4px' })
const nodeDesc = css({ margin: 0, fontSize: '12px', lineHeight: 1.45 })
const metaStrip = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  padding: '5px 8px',
  borderRadius: '5px',
  background: color.brandTint,
  color: color.brandHover,
  fontSize: '11px',
  fontWeight: 600,
})
const chipRow = css({ display: 'flex', flexWrap: 'wrap', gap: '5px' })
const blockChip = css({
  fontSize: '11px',
  fontWeight: 500,
  color: color.textSecondary,
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
  borderRadius: '4px',
  padding: '1px 6px',
})
const edgeSection = css({
  display: 'grid',
  gap: '6px',
  paddingTop: '8px',
  borderTop: `1px solid ${color.border}`,
})
const edgeHeading = css({
  fontSize: '11px',
  fontWeight: 600,
  textTransform: 'uppercase',
  letterSpacing: '0.03em',
  color: color.textSecondary,
})
const emptyEdgeNote = css({ margin: 0, fontSize: '12px' })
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
  fontSize: '12px',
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
