import { on, ref, type RemixNode } from 'remix/component'
import { Button, color, plural, StatusBadge, ToggleButton, type Tone } from '@tamesystems/rondo-ui'

import { selectCanvasStep } from './canvas-command.ts'
import type { StepBranchTarget } from './draft-workspace.ts'
import type { VariableConsumerRef } from './explorer.ts'
import { renderFoldedPills, renderTerminalNode } from './flow-canvas-chrome.tsx'
import { flowSceneOfLayout, formatPoints } from './flow-canvas-reflow.ts'
import {
  branchLabel,
  branchPill,
  cardActionBtn,
  cardInlineActions,
  cardInspectBtn,
  cardMiniBtn,
  cardMiniDangerBtn,
  codeChip,
  dragGripPill,
  edgeInteractiveWrap,
  edgePlusActive,
  edgePlusBtn,
  edgeWrap,
  emptyFlow,
  emptyFlowPrompt,
  laneDropHint,
  metaLine,
  metaMuted,
  readOnlyMark,
  sampleDescCell,
  sampleMetaCell,
  stageActionMenu,
  stageActionMenuHeading,
  stageActionMenuItem,
  stageCardLayout,
  stageCardMenuOpen,
  stageTerminalEnd,
  stageTerminalStart,
  stageWorld,
  stepBadgeGroup,
  stepCard,
  stepCardBody,
  stepCardDimmed,
  stepCardDraggable,
  stepCardLineageHit,
  stepCardPaused,
  stepCardSearchMatch,
  stepCardSelected,
  stepCardTraced,
  stepDesc,
  stepMetaRow,
  stepTitle,
  stepTopBar,
} from './flow-canvas-styles.ts'
import {
  attentionLabel,
  buildStageTreeInfo,
  flagAttr,
  laneLabelKey,
  slotKeyFor,
  stageBoxStyle,
  stageRefKey,
  stepKindBadge,
  terminalTrim,
  type CardPill,
  type FlowTree,
  type StageCardMeta,
  type StepRenderContext,
} from './flow-canvas-types.ts'
import type { LayoutResult, NodeBox } from './flow-layout.ts'
import { nodeRefEquals, type Lane, type NodeRef, type Slot } from './flow-tree.ts'
import type { FlowStepTiming } from './golden-trace.ts'
import {
  getStepKindSpec,
  type OrchestrationDocument,
  type OrchestrationStepNode,
  type OrchestrationStepType,
} from './graph-ir.ts'
import { InsertPalette } from './insert-palette.tsx'
import type { StepKey } from './step-index.ts'

function renderFlowEdge(
  target: StepBranchTarget,
  index: number,
  lane: Lane | undefined,
  beforeKey: StepKey | null,
  canInsert: boolean,
  ctx: StepRenderContext,
): RemixNode {
  const key = slotKeyFor(target, index)
  const open = ctx.ui.openInsertKey === key
  const slot: Slot | undefined = lane !== undefined ? { lane, before: beforeKey } : undefined
  const canOpen = ctx.dispatchAction !== undefined && slot !== undefined && canInsert
  const close = () => {
    ctx.ui.openInsertKey = undefined
    ctx.onRender()
    ctx.ui.canvasEl?.querySelector<HTMLButtonElement>(`button[data-insert-slot="${key}"]`)?.focus()
  }
  const pick = (stepKind: OrchestrationStepType, whileLoop: boolean) => {
    ctx.ui.openInsertKey = undefined
    if (slot && whileLoop && ctx.onInsertWhileLoop) {
      ctx.onInsertWhileLoop(slot)
    } else if (slot) {
      ctx.dispatchAction?.({ kind: 'insert', at: slot, stepKind })
    }
    ctx.onRender()
  }
  return (
    <div mix={edgeInteractiveWrap}>
      <div mix={edgeWrap}>
        {canOpen ? (
          <button
            type="button"
            tabIndex={-1}
            data-insert-slot={key}
            aria-label="Add a step here"
            aria-expanded={open}
            title="Add a step here"
            mix={[
              edgePlusBtn,
              ...(open ? [edgePlusActive] : []),
              on('click', (ev) => {
                ev.stopPropagation()
                ctx.ui.openInsertKey = open ? undefined : key
                ctx.onRender()
              }),
            ]}
          >
            +
          </button>
        ) : null}
      </div>
      {open && canOpen ? (
        <InsertPalette
          key={key}
          id={key.replaceAll(':', '-')}
          inline={(ctx.ui.stageWidth ?? 0) > 0 && (ctx.ui.stageWidth ?? 0) < 480}
          onClose={close}
          onSelect={pick}
        />
      ) : null}
    </div>
  )
}

function renderStepEditButtons(
  step: OrchestrationStepNode,
  index: number,
  keys: readonly (StepKey | undefined)[],
  lane: Lane | undefined,
  key: StepKey | undefined,
  readOnly: boolean,
  ctx: StepRenderContext,
): RemixNode {
  if (!ctx.showEditControls || readOnly) {
    return null
  }
  const moveTargets: readonly (readonly [string, string, StepKey | null | undefined])[] = [
    ['up', '↑', index > 0 ? keys[index - 1] : undefined],
    ['down', '↓', index + 1 >= keys.length ? undefined : (keys[index + 2] ?? null)],
  ]
  const canMove = ctx.dispatchAction !== undefined && lane !== undefined && key !== undefined
  return (
    <>
      {ctx.onBeginStepDrag ? (
        <span mix={dragGripPill} title="Drag step to reorder" aria-hidden="true">
          ⋮⋮ Drag
        </span>
      ) : null}
      {canMove
        ? moveTargets.map(([dir, glyph, before]) => (
            <button
              key={dir}
              type="button"
              tabIndex={-1}
              disabled={before === undefined}
              aria-label={`Move ${step.name} ${dir}`}
              mix={[
                cardMiniBtn,
                on('click', (ev) => {
                  ev.stopPropagation()
                  if (before !== undefined) {
                    ctx.dispatchAction?.({ kind: 'move', key, to: { lane, before } })
                  }
                }),
              ]}
            >
              {glyph}
            </button>
          ))
        : null}
      {ctx.dispatchAction !== undefined && key !== undefined ? (
        <button
          type="button"
          tabIndex={-1}
          aria-label={`Delete ${step.name}`}
          mix={[
            cardMiniBtn,
            cardMiniDangerBtn,
            on('click', (ev) => {
              ev.stopPropagation()
              ctx.dispatchAction?.({ kind: 'delete', key })
            }),
          ]}
        >
          Delete
        </button>
      ) : null}
    </>
  )
}

function renderStepDebugButton(stepId: string | undefined, ctx: StepRenderContext): RemixNode {
  const hasBp = stepId !== undefined && ctx.breakpoints?.has(stepId) === true
  if (stepId === undefined || (!ctx.showDebugControls && !hasBp) || !ctx.onToggleBreakpoint) {
    return null
  }
  return (
    <ToggleButton
      variant="chip"
      size="xs"
      tone="danger"
      tabIndex={-1}
      stopPropagation
      pressed={hasBp}
      onToggle={() => ctx.onToggleBreakpoint?.(stepId)}
    >
      {hasBp ? '● BP' : '○ BP'}
    </ToggleButton>
  )
}

function renderStepActionMenu(
  step: OrchestrationStepNode,
  key: StepKey,
  ctx: StepRenderContext,
): RemixNode {
  if (ctx.beginActionMenu === undefined) {
    return null
  }
  const open = ctx.ui.openMenu?.key === key ? ctx.ui.openMenu : undefined
  return (
    <>
      <button
        type="button"
        tabIndex={-1}
        aria-label={`Actions for ${step.name}`}
        aria-haspopup="menu"
        aria-expanded={open !== undefined}
        mix={[
          cardActionBtn,
          on('click', (ev) => {
            ev.stopPropagation()
            ctx.beginActionMenu?.(key)
          }),
          on('keydown', (ev) => {
            if (ev.key === 'Enter' || ev.key === ' ') {
              ev.preventDefault()
              ev.stopPropagation()
              ctx.beginActionMenu?.(key)
            }
          }),
        ]}
      >
        ⋯
      </button>
      {open !== undefined ? (
        <div role="menu" aria-label={`Move to for ${step.name}`} mix={stageActionMenu}>
          <div role="presentation" mix={stageActionMenuHeading}>
            Move to…
          </div>
          {open.candidates
            .filter((candidate) => candidate.move !== null)
            .map((candidate, candidateIndex) => (
              <button
                key={candidate.id}
                type="button"
                role="menuitem"
                tabIndex={-1}
                data-menu-candidate={candidate.id}
                mix={[
                  stageActionMenuItem,
                  on('click', (ev) => {
                    ev.stopPropagation()
                    ctx.chooseActionMenu?.(candidate)
                  }),
                  ...(candidateIndex === 0
                    ? [
                        ref((node: HTMLButtonElement) => {
                          if (ctx.ui.focusMenuFirst && open.key === key) {
                            ctx.ui.focusMenuFirst = false
                            node.focus()
                          }
                        }),
                      ]
                    : []),
                ]}
              >
                {candidate.label}
              </button>
            ))}
        </div>
      ) : null}
    </>
  )
}

function renderStepInlineControls(
  step: OrchestrationStepNode,
  index: number,
  keys: readonly (StepKey | undefined)[],
  lane: Lane | undefined,
  key: StepKey | undefined,
  readOnly: boolean,
  ctx: StepRenderContext,
): RemixNode {
  const debugNode = renderStepDebugButton(key, ctx)
  const showEditControls = ctx.showEditControls && !readOnly
  const showOpen = ctx.onOpenStepUdo !== undefined && Boolean(step.udoName) && !showEditControls
  const actionMenu =
    key !== undefined && ctx.beginActionMenu !== undefined && !readOnly
      ? renderStepActionMenu(step, key, ctx)
      : null
  if (debugNode === null && !showEditControls && !showOpen && actionMenu === null) {
    return null
  }
  return (
    <div mix={cardInlineActions}>
      {debugNode}
      {renderStepEditButtons(step, index, keys, lane, key, readOnly, ctx)}
      {actionMenu}
      {showOpen ? (
        <button
          type="button"
          tabIndex={-1}
          data-reveal-on-active="true"
          mix={[
            cardInspectBtn,
            on('click', (ev) => {
              ev.stopPropagation()
              ctx.onOpenStepUdo?.(step)
            }),
          ]}
        >
          Open component
        </button>
      ) : null}
    </div>
  )
}

function renderTimingBadge(timing: FlowStepTiming | undefined): RemixNode {
  if (!timing) {
    return null
  }
  let tone: Tone = 'success'
  if (timing.status === 'error') {
    tone = 'danger'
  } else if (timing.bottleneck) {
    tone = 'warning'
  }
  return (
    <StatusBadge
      tone={tone}
      icon={timing.status === 'error' ? 'xCircle' : 'clock'}
      label={timing.bottleneck ? `${timing.durationMs}ms · Slow` : `${timing.durationMs}ms`}
    />
  )
}

function renderStepBadges(
  step: OrchestrationStepNode,
  isPaused: boolean,
  isTraced: boolean,
  timing: FlowStepTiming | undefined,
  lineageRefs: readonly VariableConsumerRef[],
): RemixNode {
  const badge = stepKindBadge(step)
  const isWhile = step.type === 'Rule' && step.extra['whileLoop'] === true
  return (
    <div mix={stepBadgeGroup}>
      <StatusBadge tone={badge.tone} icon={badge.icon} label={badge.label} />
      {isWhile ? <StatusBadge tone="info" icon="rotate" label="While" /> : null}
      {isPaused ? <StatusBadge tone="info" icon="play" label="Paused here" /> : null}
      {(step.retryCount ?? 0) > 0 ? (
        <StatusBadge tone="warning" icon="rotate" label={`Retry ×${step.retryCount}`} />
      ) : null}
      {renderTimingBadge(timing)}
      {isTraced && !timing ? <StatusBadge tone="success" icon="check" label="Traced" /> : null}
      {lineageRefs.length > 0 ? (
        <StatusBadge
          tone="info"
          icon="arrowRight"
          label={`Reads ${lineageRefs.map((r) => r.targetInput).join(', ')}`}
        />
      ) : null}
    </div>
  )
}

function stepCardMixStyles(flags: {
  readonly isSelected: boolean
  readonly isTraced: boolean
  readonly isPaused: boolean
  readonly isLineageHit: boolean
  readonly isDimmedByLineage: boolean
  readonly isSearchMatch: boolean
}) {
  return [
    stepCard,
    ...(flags.isSelected ? [stepCardSelected] : []),
    ...(flags.isTraced ? [stepCardTraced] : []),
    ...(flags.isPaused ? [stepCardPaused] : []),
    ...(flags.isLineageHit ? [stepCardLineageHit] : []),
    ...(flags.isDimmedByLineage ? [stepCardDimmed] : []),
    ...(flags.isSearchMatch ? [stepCardSearchMatch] : []),
  ]
}

function isInteractiveChild(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) {
    return false
  }
  return target.closest('button, input, select, textarea, a') !== null
}

function isDragBlockingChild(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) {
    return false
  }
  const control = target.closest('button, input, select, textarea, a')
  return control !== null && !control.hasAttribute('data-drag-body')
}

function stepCardPills(step: OrchestrationStepNode, unmapped: number): readonly CardPill[] {
  const mappings = step.transformations.length
  const needsComponent = !step.udoName && getStepKindSpec(step.type)?.componentId !== undefined
  const handler = `Runs ${step.errorHandler} on failure`
  const all: readonly (CardPill | false)[] = [
    needsComponent && { label: 'Choose a component', tone: 'warning' },
    unmapped > 0 && { label: attentionLabel(unmapped), tone: 'danger' },
    mappings > 0 && { label: plural(mappings, 'mapping') },
    Boolean(step.iterateOver) && { label: 'Repeats per row' },
    step.continueOnError === true && { label: 'Continues on error', tone: 'warning' },
    Boolean(step.errorHandler) && { label: 'Has failure handler', tone: 'info', title: handler },
    step.extra['fireAndForget'] === true && { label: "Doesn't wait" },
  ]
  return all.filter((pill) => pill !== false)
}

function renderStageStepMetaRow(
  step: OrchestrationStepNode,
  isReadOnly: boolean,
  readOnlyMarking: string,
  unmapped: number,
  width: number,
): RemixNode {
  if (isReadOnly) {
    return (
      <span mix={readOnlyMark} title={readOnlyMarking}>
        {readOnlyMarking}
      </span>
    )
  }
  // Card padding and border take 26px; the component name may use the whole line.
  const chip = step.udoName ? Math.min(step.udoName.length * 7 + 12, width - 26) + 8 : 0
  return (
    <span mix={metaLine}>
      {step.udoName ? (
        <code mix={codeChip} title={step.udoName}>
          {step.udoName}
        </code>
      ) : null}
      {renderFoldedPills(stepCardPills(step, unmapped), width - 26, chip)}
    </span>
  )
}

function renderStepCardText(step: OrchestrationStepNode): RemixNode {
  return (
    <span mix={stepCardBody}>
      <span mix={stepTitle} title={step.name}>
        {step.name}
      </span>
      {step.description ? (
        <span data-step-desc="true" mix={stepDesc} title={step.description}>
          {step.description}
        </span>
      ) : null}
    </span>
  )
}

const cardRunState = (ctx: StepRenderContext, key: StepKey) => ({
  isTraced: ctx.activeTraceStepKeys?.has(key) === true,
  timing: ctx.stepTimings?.get(key),
})

function renderStageStepCard(
  step: OrchestrationStepNode,
  key: StepKey,
  box: NodeBox,
  meta: StageCardMeta,
  ctx: StepRenderContext,
): RemixNode {
  ctx.renderStats.cards += 1
  const isSelected = ctx.selectedStepKey === key
  const { isTraced, timing } = cardRunState(ctx, key)
  const isPaused = ctx.pausedStepKey === key
  const lineageRefs = ctx.highlightedConsumersByStep.get(key) ?? []
  const isLineageHit = lineageRefs.length > 0
  const isDimmedByLineage = ctx.highlightedVariable !== undefined && !isLineageHit
  const isReadOnly = meta.readOnly
  const isSearchMatch = ctx.searchMatches.has(key)
  const readOnlyMarking = 'Read-only: stored under a non-Rule step'
  const dragEnabled = ctx.onBeginStepDrag !== undefined && !isReadOnly
  const selectStep = (): void => ctx.select(selectCanvasStep(key))
  const nodeRef: NodeRef = { kind: 'step', key }
  const isFocused = nodeRefEquals(ctx.focusedNode, nodeRef)
  return (
    <article
      key={key}
      data-step-id={step.id}
      data-step-key={key}
      data-drag-id={dragEnabled ? key : undefined}
      data-selected={flagAttr(isSelected)}
      data-search-match={flagAttr(isSearchMatch)}
      data-flow-node="step"
      data-flow-node-key={key}
      aria-label={isReadOnly ? `${step.name}, ${readOnlyMarking}` : step.name}
      tabIndex={isFocused ? 0 : -1}
      style={stageBoxStyle(box)}
      mix={[
        stageCardLayout,
        ...stepCardMixStyles({
          isSelected,
          isTraced,
          isPaused,
          isLineageHit,
          isDimmedByLineage,
          isSearchMatch,
        }),
        ...(dragEnabled ? [stepCardDraggable] : []),
        ...(ctx.ui.openMenu?.key === key ? [stageCardMenuOpen] : []),
        on('focus', () => {
          if (!nodeRefEquals(ctx.ui.focusedNode, nodeRef)) {
            ctx.ui.focusedNode = nodeRef
            if (ctx.ui.dragSession === undefined) {
              ctx.onRender()
            } else {
              ctx.ui.focusDirtyDuringDrag = true
            }
          }
        }),
        on('dragstart', (ev) => {
          if (dragEnabled) {
            ev.preventDefault()
          }
        }),
        on('pointerdown', (ev) => {
          if (isReadOnly || !ctx.onBeginStepDrag || isDragBlockingChild(ev.target)) {
            return
          }
          ctx.onBeginStepDrag(key, ev, ev.currentTarget)
        }),
        on('click', (ev) => {
          ctx.ui.focusedNode = nodeRef
          if (!isInteractiveChild(ev.target)) {
            selectStep()
          }
        }),
      ]}
    >
      <div mix={stepTopBar}>
        {renderStepBadges(step, isPaused, isTraced, timing, lineageRefs)}
        {renderStepInlineControls(step, meta.index, meta.laneKeys, meta.lane, key, isReadOnly, ctx)}
      </div>
      <ToggleButton
        variant="bare"
        dataDragBody
        tabIndex={-1}
        draggable={dragEnabled}
        pressed={isSelected}
        onToggle={selectStep}
      >
        {renderStepCardText(step)}
      </ToggleButton>
      <div mix={stepMetaRow}>
        {renderStageStepMetaRow(
          step,
          isReadOnly,
          readOnlyMarking,
          ctx.stepUnmappedCounts?.get(key) ?? 0,
          box.width,
        )}
      </div>
    </article>
  )
}

function renderStageTerminal(
  kind: 'start' | 'end',
  box: NodeBox,
  doc: OrchestrationDocument,
  ctx: StepRenderContext,
): RemixNode {
  return (
    <div
      key={kind}
      data-node={kind}
      style={stageBoxStyle(box)}
      mix={kind === 'start' ? stageTerminalStart : stageTerminalEnd}
    >
      {renderTerminalNode(kind, doc, ctx)}
    </div>
  )
}

function renderStageInsertSlots(
  tree: FlowTree,
  boxesByRef: ReadonlyMap<string, NodeBox>,
  ctx: StepRenderContext,
): RemixNode {
  if (ctx.dispatchAction === undefined) {
    return null
  }
  const rootLane: Lane = { kind: 'root' }
  if (tree.rows.length === 0 && ctx.ui.openInsertKey !== slotKeyFor({ kind: 'root' }, 0)) {
    return null
  }
  const centerX = (boxesByRef.get('start')?.width ?? 220) / 2
  const beforeKeys: (StepKey | null)[] = [...tree.rows.map((row) => row.key), null]
  return beforeKeys.map((before, index) => {
    const key = `root:${index}`
    const box = boxesByRef.get(before ?? 'end')
    const prevRow = index > 0 ? tree.rows[index - 1] : undefined
    const prevHasBranches =
      prevRow !== undefined &&
      (prevRow.isRule ||
        prevRow.trueBranch.state === 'list' ||
        prevRow.falseBranch.state === 'list')
    const y = Math.max(0, (box?.y ?? 0) - (prevHasBranches ? 21 : 17))
    return (
      <div
        key={key}
        data-flow-insert-slot="true"
        style={{ position: 'absolute', left: `${centerX - 9}px`, top: `${y}px` }}
      >
        {renderFlowEdge({ kind: 'root' }, index, rootLane, before, true, ctx)}
      </div>
    )
  })
}

const EMPTY_FLOW_GAP = 72

/** With no steps, End moves down to leave room for the empty-flow line between the terminals. */
export function withEmptyFlowGap(layout: LayoutResult, tree: FlowTree): LayoutResult {
  if (tree.rows.length > 0) {
    return layout
  }
  return {
    ...layout,
    size: { ...layout.size, height: layout.size.height + EMPTY_FLOW_GAP },
    boxes: layout.boxes.map((box) =>
      box.ref.kind === 'end' ? { ...box, y: box.y + EMPTY_FLOW_GAP } : box,
    ),
    edges: layout.edges.map((edge) => ({
      points: edge.points.map((point, index) =>
        index === edge.points.length - 1 ? { ...point, y: point.y + EMPTY_FLOW_GAP } : point,
      ),
    })),
  }
}

function renderEmptyFlow(
  tree: FlowTree,
  boxesByRef: ReadonlyMap<string, NodeBox>,
  ctx: StepRenderContext,
): RemixNode {
  const start = boxesByRef.get('start')
  const end = boxesByRef.get('end')
  if (tree.rows.length > 0 || start === undefined || end === undefined) {
    return null
  }
  const openPalette = (): void => {
    ctx.ui.openInsertKey = slotKeyFor({ kind: 'root' }, 0)
    ctx.onRender()
  }
  return (
    <div
      style={{
        position: 'absolute',
        left: '0',
        top: `${start.y + start.height}px`,
        width: `${start.width}px`,
        height: `${Math.max(40, end.y - (start.y + start.height))}px`,
      }}
      mix={emptyFlow}
    >
      <span mix={emptyFlowPrompt}>
        <span mix={metaMuted}>No steps yet</span>
        {ctx.dispatchAction === undefined ? null : (
          <Button variant="primary" size="sm" onPress={openPalette}>
            Add the first step
          </Button>
        )}
      </span>
    </div>
  )
}

function measureSampleCard(node: HTMLDivElement, sampleKey: string, ctx: StepRenderContext): void {
  // The sample is drawn at the canvas zoom, and the layout is in unscaled pixels.
  const height = node.getBoundingClientRect().height / (ctx.ui.zoom / 100)
  if (height > 0) {
    ctx.ui.sampleKey = sampleKey
    if (ctx.ui.cardHeight === undefined || Math.abs(height - ctx.ui.cardHeight) > 0.5) {
      ctx.ui.cardHeight = height
      ctx.onRender()
    }
  }
}

function syncSampleHeight(
  nodesByKey: ReadonlyMap<StepKey, OrchestrationStepNode>,
  cardWidth: number,
  ctx: StepRenderContext,
  queueTask: (fn: () => void) => void,
) {
  const steps = [...nodesByKey.values()]
  // The longest descriptions decide whether the sample, and so every card, needs a second line.
  const descriptions = [...new Set(steps.flatMap((step) => step.description || []))]
    .toSorted((left, right) => right.length - left.length)
    .slice(0, 3)
  // The widest component names and pills decide whether the sample's meta line, and so every card's, wraps.
  const metaRows = [...nodesByKey]
    .map(([key, step]) => {
      const unmapped = ctx.stepUnmappedCounts?.get(key) ?? 0
      const pills = stepCardPills(step, unmapped).map((pill) => pill.label)
      return { step, unmapped, text: `${step.udoName ?? ''}${pills.join()}` }
    })
    .toSorted((left, right) => right.text.length - left.text.length)
    .slice(0, 3)
  const metaKey = metaRows.map((row) => row.text).join()
  const sampleKey = `${descriptions.join('\n')}|${metaKey}|${Math.round(cardWidth)}`
  if (ctx.ui.sampleEl && ctx.ui.sampleKey !== sampleKey && ctx.ui.dragSession === undefined) {
    queueTask(() => {
      if (ctx.ui.sampleEl && ctx.ui.dragSession === undefined) {
        measureSampleCard(ctx.ui.sampleEl, sampleKey, ctx)
      }
    })
  }
  const metaSample = metaRows.map(({ step, unmapped }) => (
    <span key={step.id} mix={sampleMetaCell}>
      {renderStageStepMetaRow(step, false, '', unmapped, cardWidth)}
    </span>
  ))
  return { descriptions, metaSample, sampleKey }
}

const renderSampleDescription = (text: string): RemixNode => (
  <span key={text} data-step-desc="true" mix={[stepDesc, sampleDescCell]}>
    {text}
  </span>
)

/** Shown beside an empty lane's pill while a card is dragged. */
const renderLaneDropHint = (arm: 'true' | 'false'): RemixNode => (
  <span mix={laneDropHint}>
    {arm === 'true' ? 'Drop here · True branch is empty' : 'Drop here · False branch is empty'}
  </span>
)

export function renderFlowStage(
  doc: OrchestrationDocument,
  layout: LayoutResult,
  tree: FlowTree,
  nodesByKey: ReadonlyMap<StepKey, OrchestrationStepNode>,
  ctx: StepRenderContext,
  queueTask: (fn: () => void) => void,
): RemixNode {
  const treeInfo = buildStageTreeInfo(tree)
  const scene = flowSceneOfLayout(layout, tree)
  const boxesByRef = new Map(layout.boxes.map((box) => [stageRefKey(box.ref), box]))
  const cardWidth = boxesByRef.get('start')?.width ?? 220
  const { descriptions, metaSample, sampleKey } = syncSampleHeight(
    nodesByKey,
    cardWidth,
    ctx,
    queueTask,
  )
  const sample = (
    <div
      data-flow-card-sample="true"
      aria-hidden="true"
      style={{ position: 'absolute', left: -10000, width: cardWidth, visibility: 'hidden' }}
      mix={[
        stageCardLayout,
        stepCard,
        ref((node: HTMLDivElement) => {
          ctx.ui.sampleEl = node
          measureSampleCard(node, sampleKey, ctx)
        }),
      ]}
    >
      <div mix={stepTopBar}>
        <div mix={stepBadgeGroup}>
          <StatusBadge tone="neutral" icon="list" label="Business function" />
        </div>
        <div mix={cardInlineActions}>
          <span mix={cardActionBtn}>⋯</span>
          <span mix={cardInspectBtn}>Open component</span>
        </div>
      </div>
      <ToggleButton variant="bare" tabIndex={-1} pressed={false} onToggle={() => undefined}>
        <span mix={stepCardBody}>
          <span mix={stepTitle}>Sample step title</span>
          {descriptions.map(renderSampleDescription)}
        </span>
      </ToggleButton>
      <div mix={stepMetaRow}>
        {metaSample}
        <span mix={[metaLine, sampleMetaCell]}>
          {renderFoldedPills(
            [{ label: 'Choose a component', tone: 'warning' }],
            Math.max(0, cardWidth - 26),
          )}
        </span>
      </div>
    </div>
  )
  return (
    <>
      {sample}
      <div
        data-flow-stage-world="true"
        style={{
          width: `${layout.size.width}px`,
          height: `${layout.size.height}px`,
          marginTop: `${-terminalTrim(boxesByRef.get('start')?.height)}px`,
        }}
        mix={stageWorld}
      >
        <svg
          aria-hidden="true"
          data-flow-connectors="true"
          width={layout.size.width}
          height={layout.size.height}
          viewBox={`0 0 ${layout.size.width} ${layout.size.height}`}
          style={{ position: 'absolute', inset: '0', overflow: 'visible', pointerEvents: 'none' }}
        >
          {scene.edges.map((edge, index) => (
            <polyline
              key={`${edge.from}->${edge.to}:${index}`}
              data-edge-from={edge.from}
              data-edge-to={edge.to}
              points={formatPoints(edge.points)}
              fill="none"
              stroke={color.borderStrong}
              stroke-width="1.5"
              vector-effect="non-scaling-stroke"
            />
          ))}
        </svg>
        {layout.labels.map((labelBox) => {
          if (labelBox.lane.kind !== 'branch') {
            return null
          }
          const { arm } = labelBox.lane
          const key = laneLabelKey(labelBox.lane)
          const labelText = scene.labelTexts.get(key) ?? `${arm === 'true' ? 'True' : 'False'} (0)`
          return (
            <span
              key={key}
              data-lane-label={arm}
              data-lane-key={key}
              style={{
                ...stageBoxStyle(labelBox),
                color: arm === 'true' ? color.success : color.warning,
              }}
              mix={branchLabel}
            >
              <span
                data-branch-pill="true"
                data-lane-empty={flagAttr(labelText.endsWith('(0)'))}
                mix={branchPill}
              >
                {labelText}
              </span>
              {renderLaneDropHint(arm)}
            </span>
          )
        })}
        <div style={{ position: 'absolute', inset: '0' }}>
          <div
            data-flow-stage-list="true"
            style={{ position: 'relative', width: '100%', height: '100%' }}
          >
            {layout.order.map((ref) => {
              const box = boxesByRef.get(stageRefKey(ref))
              if (box === undefined) {
                return null
              }
              if (ref.kind !== 'step') {
                return renderStageTerminal(ref.kind, box, doc, ctx)
              }
              const step = nodesByKey.get(ref.key)
              const meta = treeInfo.meta.get(ref.key)
              if (step === undefined || meta === undefined) {
                return null
              }
              return renderStageStepCard(step, ref.key, box, meta, ctx)
            })}
          </div>
        </div>
        {renderEmptyFlow(tree, boxesByRef, ctx)}
        {renderStageInsertSlots(tree, boxesByRef, ctx)}
      </div>
    </>
  )
}
