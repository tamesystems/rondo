import { css, on, ref, type Handle, type RemixNode } from 'remix/component'

import { assert } from '@tamesystems/rondo-host'

import {
  color,
  createRetargetableTween,
  createStackingSampler,
  d,
  elevation,
  font,
  Icon,
  observeResize,
  requestRender,
  SegmentedControl,
  startDeclarativeDrag,
  StatusBadge,
  TextInput,
  ToggleButton,
  Button,
  density,
  plural,
  tone as tones,
  type IconName,
  type RetargetableTween,
  type Sampler,
  type Tone,
  typeScale,
  visuallyHidden,
  zIndex,
} from '@tamesystems/rondo-ui'

import type { CanvasWorkObserver } from './canvas-work.ts'
import type { StepBranchTarget } from './draft-workspace.ts'
import { traceVariableLineage, type VariableConsumerRef } from './explorer.ts'
import type { FlowStepTiming } from './golden-trace.ts'
import {
  extractEffectiveOrchestrationOutputs,
  getStepKindSpec,
  type OrchestrationDocument,
  type OrchestrationStepNode,
  type OrchestrationStepType,
} from './graph-ir.ts'
import { buildEndOutputsTree } from './end-inspector-model.ts'
import { formatScenarioTotal, type OrchestrationGraphAnalysis } from './stately-graph.ts'
import {
  CANVAS_SELECTION_END,
  CANVAS_SELECTION_NONE,
  CANVAS_SELECTION_START,
  selectCanvasStep,
  selectedStepKeyOf,
  type CanvasCommand,
  type CanvasCommandAction,
  type CanvasSelection,
  type WorkbenchAsyncTicket,
} from './canvas-command.ts'
import {
  adjacentFlowTreeNode,
  buildFlowTree,
  declareMoves,
  flowTreeLaneMoveTarget,
  flowTreeLeftTarget,
  flowTreeNodeOrder,
  flowTreeRightTarget,
  flowTreeSlotAfter,
  nodeRefEquals,
  type FlowTreeMoveCandidate,
  type FlowTreeRow,
  type Lane,
  type NodeRef,
  type Slot,
} from './flow-tree.ts'
import {
  arrangementForWidth,
  flowCardWidth,
  flowDragCardWidth,
  flowLandings,
  layoutFlow,
  type Arrangement,
  type CardMetrics,
  type LayoutResult,
  type NodeBox,
  type Point,
} from './flow-layout.ts'

type FlowTree = ReturnType<typeof buildFlowTree>
import { stepNodeKeyMap } from './workbench-doc.ts'
import { InsertPalette } from './insert-palette.tsx'
import type { StepIndex, StepKey } from './step-index.ts'

export type { FlowStepTiming }

export interface FlowCanvasProps {
  readonly doc: OrchestrationDocument
  readonly analysis: OrchestrationGraphAnalysis
  readonly selection?: CanvasSelection | undefined
  readonly stepIndex: StepIndex
  readonly activeTraceStepKeys?: ReadonlySet<StepKey> | undefined
  readonly stepTimings?: ReadonlyMap<StepKey, FlowStepTiming> | undefined
  /** Required inputs with no source and no default, per step. */
  readonly stepUnmappedCounts?: ReadonlyMap<StepKey, number> | undefined
  readonly highlightedVariable?: string | undefined
  readonly breakpoints?: ReadonlySet<string> | undefined
  readonly pausedStepKey?: StepKey | undefined
  readonly showEditControls?: boolean | undefined
  readonly showDebugControls?: boolean | undefined
  readonly captureDocumentTicket?: (() => WorkbenchAsyncTicket) | undefined
  readonly dispatch?: ((command: CanvasCommand) => void) | undefined
  readonly onSelectVariable?: ((variableName: string | undefined) => void) | undefined
  readonly onClearDryRunTrace?: (() => void) | undefined
  readonly onOpenStepUdo?: ((step: OrchestrationStepNode) => void) | undefined
  readonly onToggleBreakpoint?: ((stepId: string) => void) | undefined
  readonly onFocusInspectorFilter?: (() => void) | undefined
  /** Opens the insert palette for the slot after the focused node. */
  readonly onOpenInsertPalette?: ((at: Slot) => void) | undefined
  readonly onInsertWhileLoop?: ((at: Slot) => void) | undefined
  readonly workObserver?: CanvasWorkObserver | undefined
  /** A one-line notice shown in the toolbar row, between the step count and the zoom control. */
  readonly toolbarNotice?: RemixNode | undefined
}

export function stepKindBadge(step: OrchestrationStepNode): {
  readonly tone: Tone
  readonly icon: IconName
  readonly label: string
} {
  const spec = getStepKindSpec(step.type)
  const rawName = spec?.irType ?? step.type
  const label =
    rawName === 'Orchestration'
      ? 'Nested service'
      : rawName.replaceAll(/(?<=[a-z])[A-Z]/g, (letter) => ` ${letter.toLowerCase()}`)
  if (rawName === 'Rule') {
    return { tone: 'neutral', icon: 'sliders', label }
  }
  if (rawName === 'FormRequest' || rawName === 'Connector' || rawName === 'Custom') {
    return { tone: 'info', icon: 'code', label }
  }
  if (rawName === 'Notification' || rawName === 'Message') {
    return { tone: 'success', icon: 'mail', label }
  }
  return { tone: 'neutral', icon: 'list', label }
}

interface OpenMoveMenu {
  readonly key: StepKey
  readonly ticket: WorkbenchAsyncTicket
  readonly candidates: readonly FlowTreeMoveCandidate[]
}

interface CanvasInteractionState {
  openInsertKey?: string | undefined
  dragSession?:
    | {
        readonly docKey: string
        readonly treeKey: string
        readonly dispose: () => void
        readonly reportStale: () => void
      }
    | undefined
  focusDirtyDuringDrag?: boolean | undefined
  /** The step whose press ended without a drag; pointer capture sends its click to the stage. */
  capturedClick?: StepKey | undefined
  stageHostEl?: HTMLElement | undefined
  stageScrollEl?: HTMLElement | undefined
  canvasEl?: HTMLElement | undefined
  sampleEl?: HTMLDivElement | undefined
  sampleKey?: string | undefined
  stageWidth?: number | undefined
  cardHeight?: number | undefined
  ownerSignal?: AbortSignal | undefined
  traceRibbonOpen: boolean
  zoom: 85 | 100 | 115
  searchQuery: string
  searchCurrent?: StepKey | undefined
  focusDoc?: string | undefined
  focusedNode?: NodeRef | undefined
  rememberedRule?: StepKey | undefined
  openMenu?: OpenMoveMenu | undefined
  focusMenuFirst: boolean
  autoFocusStart: boolean
  announcement?: string | undefined
}

function nodeRefForSelection(selection: CanvasSelection): NodeRef {
  if (selection.kind === 'step') {
    return { kind: 'step', key: selection.key }
  }
  return selection.kind === 'end' ? { kind: 'end' } : { kind: 'start' }
}

function nodeElement(root: HTMLElement | undefined, ref: NodeRef): HTMLElement | undefined {
  if (root === undefined) {
    return undefined
  }
  const elements = [...root.querySelectorAll<HTMLElement>('[data-flow-node]')]
  return elements.find((element) => {
    if (element.getAttribute('data-flow-node') !== ref.kind) {
      return false
    }
    return ref.kind !== 'step' || element.getAttribute('data-flow-node-key') === ref.key
  })
}

function nodeRefFromElement(element: Element): NodeRef | undefined {
  const kind = element.getAttribute('data-flow-node')
  if (kind === 'start' || kind === 'end') {
    return { kind }
  }
  if (kind === 'step') {
    const key = element.getAttribute('data-flow-node-key')
    if (key !== null) {
      return { kind: 'step', key: key as StepKey }
    }
  }
  return undefined
}

function focusFlowNode(ui: CanvasInteractionState, ref: NodeRef): void {
  nodeElement(ui.canvasEl, ref)?.focus()
}

function menuItemElements(menu: Element | null): HTMLButtonElement[] {
  return menu === null ? [] : [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
}

const DEFAULT_CARD_HEIGHT = 56

function flowCardMetrics(cardHeight: number | undefined): CardMetrics {
  return {
    rowGap: 10,
    laneGap: 16,
    branchGap: 8,
    horizontalPadding: 10,
    laneLabelHeight: 16,
    cardHeight: cardHeight ?? DEFAULT_CARD_HEIGHT,
  }
}

function slotKeyFor(target: StepBranchTarget, index: number): string {
  return target.kind === 'root' ? `root:${index}` : `${target.ruleStepId}:${target.branch}:${index}`
}

interface StepRenderContext {
  readonly selection: CanvasSelection
  readonly selectedStepKey: StepKey | undefined
  readonly keyOf: (step: OrchestrationStepNode) => StepKey | undefined
  readonly activeTraceStepKeys?: ReadonlySet<StepKey> | undefined
  readonly stepTimings?: ReadonlyMap<StepKey, FlowStepTiming> | undefined
  readonly stepUnmappedCounts?: ReadonlyMap<StepKey, number> | undefined
  readonly searchMatches: ReadonlySet<StepKey>
  readonly highlightedVariable?: string | undefined
  readonly highlightedConsumersByStep: ReadonlyMap<StepKey, readonly VariableConsumerRef[]>
  readonly breakpoints?: ReadonlySet<string> | undefined
  readonly pausedStepKey?: StepKey | undefined
  readonly showEditControls: boolean
  readonly showDebugControls: boolean
  readonly ui: CanvasInteractionState
  readonly renderStats: { cards: number }
  readonly onRender: () => void
  readonly select: (selection: CanvasSelection) => void
  readonly dispatchAction?: ((action: CanvasCommandAction) => void) | undefined
  readonly onInsertWhileLoop?: ((at: Slot) => void) | undefined
  readonly onOpenStepUdo?: ((step: OrchestrationStepNode) => void) | undefined
  readonly onToggleBreakpoint?: ((stepId: string) => void) | undefined
  readonly onBeginStepDrag?:
    | ((stepKey: StepKey, event: PointerEvent, sourceEl: HTMLElement) => void)
    | undefined
  readonly focusedNode: NodeRef
  readonly beginActionMenu?: ((key: StepKey) => void) | undefined
  readonly chooseActionMenu?: ((candidate: FlowTreeMoveCandidate) => void) | undefined
}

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

function buildLineageLookup(
  doc: OrchestrationDocument,
  highlightedVariable: string | undefined,
  stepKeyOf: (step: OrchestrationStepNode) => StepKey | undefined,
): ReadonlyMap<StepKey, readonly VariableConsumerRef[]> {
  if (!highlightedVariable) {
    return new Map()
  }
  const lineage = traceVariableLineage(doc, stepKeyOf)
  const entry = lineage.find((item) => item.variableName === highlightedVariable)
  if (!entry) {
    return new Map()
  }
  const byStep = new Map<StepKey, VariableConsumerRef[]>()
  for (const ref of entry.consumers) {
    const list = byStep.get(ref.stepKey) ?? []
    list.push(ref)
    byStep.set(ref.stepKey, list)
  }
  return byStep
}

function renderVariableLineageRibbon(
  doc: OrchestrationDocument,
  highlightedVariable: string | undefined,
  expanded: boolean,
  stepKeyOf: (step: OrchestrationStepNode) => StepKey | undefined,
  onSelectVariable?: (variableName: string | undefined) => void,
): RemixNode {
  if (doc.inputs.length === 0 || (!expanded && highlightedVariable === undefined)) {
    return null
  }
  const lineage = traceVariableLineage(doc, stepKeyOf)
  const countByVar = new Map(lineage.map((l) => [l.variableName, l.consumers.length]))
  return (
    <div mix={lineageRibbon} aria-label="Trace orchestration inputs across steps">
      <span mix={lineageLabel}>Trace input:</span>
      {doc.inputs.map((inp) => {
        const active = highlightedVariable === inp.name
        const count = countByVar.get(inp.name) ?? 0
        return (
          <ToggleButton
            key={inp.name}
            variant="chip"
            size="xs"
            pressed={active}
            onToggle={() => onSelectVariable?.(active ? undefined : inp.name)}
          >
            <span>
              {inp.name}
              {inp.required ? '*' : ''}
            </span>
            <span mix={varChipCount}>{count}</span>
          </ToggleButton>
        )
      })}
    </div>
  )
}

const exactPaths = (total: bigint) =>
  `${formatScenarioTotal(total)} ${total === 1n ? 'path' : 'paths'}`

function renderAnalysisStrip(options: {
  readonly inputCount: number
  readonly traceRibbonOpen: boolean
  readonly onToggleTraceRibbon: () => void
  readonly analysis: OrchestrationGraphAnalysis
  readonly highlightedVariable: string | undefined
  readonly hasDryRunTrace: boolean
  readonly zoom: 85 | 100 | 115
  readonly search: RemixNode
  readonly notice: RemixNode
  readonly onChangeZoom: (next: 85 | 100 | 115) => void
  readonly onFitZoom: () => void
  readonly onSelectVariable?: ((variableName: string | undefined) => void) | undefined
  readonly onClearDryRunTrace?: (() => void) | undefined
}): RemixNode {
  const {
    inputCount,
    traceRibbonOpen,
    onToggleTraceRibbon,
    analysis,
    highlightedVariable,
    hasDryRunTrace,
    zoom,
    onChangeZoom,
    onSelectVariable,
    onClearDryRunTrace,
  } = options
  const traceExpanded = traceRibbonOpen || highlightedVariable !== undefined
  return (
    <div mix={analysisStrip}>
      <div mix={analysisRow}>
        {!analysis.isAcyclic ? (
          <StatusBadge tone="danger" icon="xCircle" label={plural(analysis.cycleCount, 'cycle')} />
        ) : null}
        <span
          mix={statChip}
          title={
            analysis.executionScenarioCount.kind === 'exact'
              ? `Steps: ${Math.max(0, analysis.graph.nodes.length - 2)} · Edges: ${analysis.graph.edges.length} · Possible paths: ${formatScenarioTotal(analysis.executionScenarioCount.total)}`
              : `Steps: ${Math.max(0, analysis.graph.nodes.length - 2)} · Edges: ${analysis.graph.edges.length} · Loops not counted`
          }
        >
          <strong>{plural(Math.max(0, analysis.graph.nodes.length - 2), 'step')}</strong> ·{' '}
          {analysis.executionScenarioCount.kind === 'exact' ? (
            <strong>{exactPaths(analysis.executionScenarioCount.total)}</strong>
          ) : (
            <>loops not counted</>
          )}
        </span>
        {analysis.unreachableStepIds.length > 0 ? (
          <StatusBadge
            tone="warning"
            icon="alert"
            label={plural(analysis.unreachableStepIds.length, 'unreachable step')}
          />
        ) : null}
        {inputCount > 0 ? (
          <button
            type="button"
            aria-expanded={traceExpanded}
            mix={[
              traceInputsBtn,
              ...(traceExpanded ? [varChipActive] : []),
              on('click', onToggleTraceRibbon),
            ]}
          >
            <span>{`Inputs (${inputCount})`}</span>
            <Icon name={traceExpanded ? 'chevronDown' : 'chevronRight'} size={12} />
          </button>
        ) : null}
        {options.search}
      </div>
      {options.notice}
      <div mix={[analysisRow, noShrink, zoomTargets]}>
        {hasDryRunTrace && onClearDryRunTrace ? (
          <button type="button" mix={[varChipClear, on('click', onClearDryRunTrace)]}>
            Dry-Run Traced · Clear ×
          </button>
        ) : null}
        {highlightedVariable ? (
          <button
            type="button"
            mix={[varChipClear, on('click', () => onSelectVariable?.(undefined))]}
          >
            Tracing {highlightedVariable} · Clear ×
          </button>
        ) : null}
        <SegmentedControl<'85' | '100' | '115'>
          ariaLabel="Flow canvas zoom"
          size="xs"
          value={String(zoom) as '85' | '100' | '115'}
          options={[
            { value: '85', label: '85%' },
            { value: '100', label: '100%' },
            { value: '115', label: '115%' },
          ]}
          onChange={(next) => onChangeZoom(Number(next) as 85 | 100 | 115)}
        />
        <button
          type="button"
          title="Fit the flow to the canvas width"
          mix={[cardMiniBtn, on('click', options.onFitZoom)]}
        >
          Fit
        </button>
      </div>
    </div>
  )
}

function findStepMatches(
  tree: FlowTree,
  nodesByKey: ReadonlyMap<StepKey, OrchestrationStepNode>,
  query: string,
): readonly StepKey[] {
  const needle = query.trim().toLowerCase()
  if (needle === '') {
    return []
  }
  return flowTreeNodeOrder(tree).flatMap((node) => {
    const step = node.kind === 'step' ? nodesByKey.get(node.key) : undefined
    if (node.kind !== 'step' || step === undefined) {
      return []
    }
    const fields = [step.name, step.udoName ?? '', step.type, stepKindBadge(step).label]
    return fields.some((field) => field.toLowerCase().includes(needle)) ? [node.key] : []
  })
}

function renderStepSearch(
  ui: CanvasInteractionState,
  matches: readonly StepKey[],
  onRender: () => void,
): RemixNode {
  const position = ui.searchCurrent === undefined ? -1 : matches.indexOf(ui.searchCurrent)
  const jump = (delta: 1 | -1): void => {
    const from = position === -1 && delta === -1 ? 0 : position
    const key = matches[(from + delta + matches.length) % matches.length]
    if (key === undefined) {
      return
    }
    const node: NodeRef = { kind: 'step', key }
    ui.searchCurrent = key
    ui.focusedNode = node
    onRender()
    const card = nodeElement(ui.canvasEl, node)
    card?.focus({ preventScroll: true })
    card?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
  const nav = ui.searchQuery.trim() === '' ? [] : (['Previous match', 'Next match'] as const)
  return (
    <span mix={searchGroup}>
      <span mix={searchField}>
        <TextInput
          type="search"
          size="xs"
          ariaLabel="Find a step"
          placeholder="Find a step"
          value={ui.searchQuery}
          onChange={(next) => {
            ui.searchQuery = next
            ui.searchCurrent = undefined
            onRender()
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              event.stopPropagation()
              jump(event.shiftKey ? -1 : 1)
            }
          }}
        />
      </span>
      {ui.searchQuery.trim() === '' ? null : (
        <span mix={statChip} data-step-search-count="true" aria-live="polite">
          {`${position + 1}/${matches.length}`}
        </span>
      )}
      {nav.map((label) => (
        <button
          key={label}
          type="button"
          aria-label={label}
          title={label}
          disabled={matches.length === 0}
          mix={[cardMiniBtn, on('click', () => jump(label === 'Next match' ? 1 : -1))]}
        >
          {label === 'Next match' ? '↓' : '↑'}
        </button>
      ))}
    </span>
  )
}

function startPills(doc: OrchestrationDocument): readonly string[] {
  const r = doc.rawSnapshot
  const required = doc.inputs.filter((input) => input.required === true).length
  const arrays = doc.inputs.filter(
    (i) => Array.isArray(i.extra['array']) && i.extra['array'].length,
  ).length
  const schedule = r['scheduleUDOName']
  return [
    ...(doc.inputs.length > 0 ? [plural(doc.inputs.length, 'input')] : []),
    ...(required > 0 ? [plural(required, { one: 'required', other: 'required' })] : []),
    ...(arrays > 0 ? [plural(arrays, 'array')] : []),
    ...(doc.stateful === true ? ['Stateful'] : []),
    ...(typeof schedule === 'string' && schedule !== '' ? ['Scheduled'] : []),
    ...(r['monitorOnStart'] === true ? ['Monitored'] : []),
  ]
}

function endPills(doc: OrchestrationDocument): readonly string[] {
  const outputs = extractEffectiveOrchestrationOutputs(doc).length
  const hasScr =
    typeof doc.rawSnapshot['groovyOutputScript'] === 'string' &&
    doc.rawSnapshot['groovyOutputScript'].trim() !== ''
  return [...(outputs > 0 ? [plural(outputs, 'output')] : []), ...(hasScr ? ['Output script'] : [])]
}

interface CardPill {
  readonly label: string
  readonly tone?: Tone | undefined
  /** Says more than the label; defaults to the label. */
  readonly title?: string
}

/** A fold pill counts what it hides, so it stays short enough to never clip. */
const foldLabel = (hidden: readonly unknown[]): string => `+${hidden.length} more`

/** A toned pill is tinted and carries an icon, so its status never rests on colour alone. */
function renderPill(pill: CardPill, fold: boolean): RemixNode {
  const tint = pill.tone && { background: tones[pill.tone].bg, color: tones[pill.tone].fg }
  return (
    <span
      key={pill.label}
      {...(fold ? { 'data-pill-more': 'true' } : { 'data-pill-no-clip': 'true' })}
      title={pill.title ?? pill.label}
      aria-label={fold ? pill.title : undefined}
      style={tint}
      mix={[summaryPill, pillKeep]}
    >
      {pill.tone ? (
        <Icon
          name={pill.tone === 'info' ? 'info' : 'alert'}
          size={12}
          color={tones[pill.tone].icon}
        />
      ) : null}
      {pill.label}
    </span>
  )
}

/** Shown pills never truncate: those past the estimated line fold into one pill that counts them. */
function renderFoldedPills(pills: readonly CardPill[], width: number, lead = 0): RemixNode {
  let used = lead
  let shown = 0
  for (const [index, pill] of pills.entries()) {
    const size = pill.label.length * 6.5 + (pill.tone ? 44 : 24)
    const reserve = index + 1 < pills.length ? 80 : 0
    if (shown > 0 && used + size + reserve > width) {
      break
    }
    // Pills that do not fit beside the component name wrap onto their own line.
    used = shown === 0 && used + size + reserve > width ? size : used + size
    shown += 1
  }
  const folded = pills.slice(shown)
  // The fold pill takes the strongest tone it hides.
  const tone = (['danger', 'warning'] as const).find((t) => folded.some((p) => p.tone === t))
  const title = folded.map((pill) => pill.label).join(', ')
  return (
    <>
      {pills.slice(0, shown).map((pill) => renderPill(pill, false))}
      {folded.length > 0 ? renderPill({ label: foldLabel(folded), tone, title }, true) : null}
    </>
  )
}

const missingOutputsLabel = (missing: number): string => `${plural(missing, 'output')} missing`

function renderTerminalPills(pills: readonly string[], missing: number, emptyLine: string) {
  // A 220px stadium holds one pill beside the title, and the missing badge takes that whole place.
  const tight = missing > 0 ? 0 : 1
  return (
    <>
      {missing > 0 ? (
        <span mix={shrinkBadge}>
          <StatusBadge tone="danger" icon="alert" label={missingOutputsLabel(missing)} />
        </span>
      ) : null}
      {pills.map((pill, idx) => (
        <span
          key={pill}
          data-pill-no-clip="true"
          mix={[
            summaryPill,
            noShrink,
            ...(idx >= 2 ? [pillHideNarrow] : []),
            ...(idx >= tight ? [pillHideTight] : []),
          ]}
        >
          {pill}
        </span>
      ))}
      {pills.length > 2 ? (
        <span mix={[summaryPill, noShrink, pillMoreNarrow]} aria-hidden="true">
          {foldLabel(pills.slice(2))}
        </span>
      ) : null}
      {pills.length > tight && missing === 0 ? (
        <span mix={[summaryPill, noShrink, pillMoreTight]} aria-hidden="true">
          {foldLabel(pills.slice(tight))}
        </span>
      ) : null}
      {pills.length === 0 && missing === 0 ? <span mix={metaMuted}>{emptyLine}</span> : null}
    </>
  )
}

function renderTerminalNode(
  kind: 'start' | 'end',
  doc: OrchestrationDocument,
  ctx: StepRenderContext,
): RemixNode {
  const isStart = kind === 'start'
  const title = isStart ? 'Start' : 'End'
  const pills = isStart ? startPills(doc) : endPills(doc)
  const missing = isStart ? 0 : buildEndOutputsTree(doc).missingCount
  const emptyLine = isStart ? 'Takes no inputs' : 'No outputs selected'
  const all = [...(missing > 0 ? [missingOutputsLabel(missing)] : []), ...pills]
  const label = [title, ...(all.length > 0 ? all : [emptyLine])].join(', ')
  const selected = ctx.selection.kind === kind
  const nodeRef: NodeRef = { kind }
  return (
    <article
      data-flow-node={kind}
      aria-label={label}
      tabIndex={nodeRefEquals(ctx.focusedNode, nodeRef) ? 0 : -1}
      mix={[
        terminalNode,
        ...(selected ? [terminalNodeSelected] : []),
        ref((node: HTMLElement) => {
          if (isStart && ctx.ui.autoFocusStart) {
            ctx.ui.autoFocusStart = false
            node.focus()
          }
        }),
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
        // A click lands on the toggle; keep keyboard focus on the node so arrows keep working.
        on('click', (ev) => ev.currentTarget.focus()),
      ]}
    >
      <ToggleButton
        variant="bare"
        tabIndex={-1}
        pressed={selected}
        ariaLabel={label}
        onToggle={() => ctx.select(isStart ? CANVAS_SELECTION_START : CANVAS_SELECTION_END)}
      >
        <span mix={terminalBody}>
          <span mix={terminalGlyph}>
            <Icon name={isStart ? 'play' : 'checkCircle'} size={13} color={color.brand} />
          </span>
          <span mix={terminalTitle}>{title}</span>
          {renderTerminalPills(pills, missing, emptyLine)}
        </span>
      </ToggleButton>
    </article>
  )
}

interface StageCardMeta {
  readonly lane: Lane
  readonly laneKeys: readonly StepKey[]
  readonly index: number
  readonly readOnly: boolean
}

/** Child rows stored under a non-Rule step are drawn read-only, including their descendants. */
export function readOnlyStepKeys(tree: FlowTree): ReadonlySet<StepKey> {
  const keys = new Set<StepKey>()
  const visit = (rows: readonly FlowTreeRow[], readOnly: boolean): void => {
    for (const row of rows) {
      if (readOnly) {
        keys.add(row.key)
      }
      const childReadOnly = readOnly || !row.isRule
      visit(row.trueBranch.rows, childReadOnly)
      visit(row.falseBranch.rows, childReadOnly)
    }
  }
  visit(tree.rows, false)
  return keys
}

function buildStageTreeInfo(tree: FlowTree) {
  const meta = new Map<StepKey, StageCardMeta>()
  const rowsByKey = new Map<StepKey, FlowTreeRow>()
  const visit = (rows: readonly FlowTreeRow[], lane: Lane, readOnly: boolean): void => {
    const laneKeys = rows.map((row) => row.key)
    for (const [index, row] of rows.entries()) {
      meta.set(row.key, { lane, laneKeys, index, readOnly })
      rowsByKey.set(row.key, row)
      const childReadOnly = readOnly || !row.isRule
      visit(row.trueBranch.rows, { kind: 'branch', parent: row.key, arm: 'true' }, childReadOnly)
      visit(row.falseBranch.rows, { kind: 'branch', parent: row.key, arm: 'false' }, childReadOnly)
    }
  }
  visit(tree.rows, { kind: 'root' }, false)
  return { meta, rowsByKey }
}

function stageRefKey(ref: NodeBox['ref']): string {
  return ref.kind === 'step' ? ref.key : ref.kind
}

function laneLabelKey(lane: Lane): string {
  assert(lane.kind === 'branch', 'Flow lane label must belong to a branch lane')
  return `lane:${lane.parent}:${lane.arm}`
}

function stageBoxStyle(box: Pick<NodeBox, 'x' | 'y' | 'width' | 'height'>) {
  return {
    position: 'absolute' as const,
    left: `${box.x}px`,
    top: `${box.y}px`,
    width: `${box.width}px`,
    height: `${box.height}px`,
  }
}

type FlowSceneBox = Pick<NodeBox, 'x' | 'y' | 'width' | 'height'>
interface FlowSceneEdge {
  readonly from: string
  readonly to: string
  readonly points: readonly Point[]
}
interface FlowScene {
  readonly boxes: ReadonlyMap<string, FlowSceneBox>
  readonly labelTexts: ReadonlyMap<string, string>
  readonly edges: readonly FlowSceneEdge[]
  readonly order: readonly string[]
  readonly size: { readonly width: number; readonly height: number }
  readonly signature: string
}

interface StageElements {
  readonly world: HTMLElement
  readonly list: HTMLElement
  readonly svg: SVGSVGElement
  readonly polylines: SVGPolylineElement[]
  readonly detached: SVGPolylineElement[]
  readonly elements: ReadonlyMap<string, HTMLElement>
}

function branchLabelTextsOfTree(tree: FlowTree): ReadonlyMap<string, string> {
  const texts = new Map<string, string>()
  const visit = (rows: readonly FlowTreeRow[]): void => {
    for (const row of rows) {
      if (row.isRule || row.trueBranch.state === 'list' || row.falseBranch.state === 'list') {
        texts.set(`lane:${row.key}:true`, `True (${row.trueBranch.rows.length})`)
        texts.set(`lane:${row.key}:false`, `False (${row.falseBranch.rows.length})`)
      }
      visit(row.trueBranch.rows)
      visit(row.falseBranch.rows)
    }
  }
  visit(tree.rows)
  return texts
}

function flowSceneOfLayout(layout: LayoutResult, tree: FlowTree): FlowScene {
  const boxes = new Map<string, FlowSceneBox>()
  const labelTexts = branchLabelTextsOfTree(tree)
  const bottoms = new Map<string, string>()
  const tops = new Map<string, string>()
  for (const box of layout.boxes) {
    const key = stageRefKey(box.ref)
    boxes.set(key, { x: box.x, y: box.y, width: box.width, height: box.height })
    bottoms.set(`${box.x + box.width / 2}|${box.y + box.height}`, key)
    tops.set(`${box.x + box.width / 2}|${box.y}`, key)
  }
  for (const label of layout.labels) {
    boxes.set(laneLabelKey(label.lane), {
      x: label.x,
      y: label.y,
      width: label.width,
      height: label.height,
    })
  }
  const edges = layout.edges.map((edge) => {
    const start = edge.points[0]
    const end = edge.points[edge.points.length - 1]
    assert(start !== undefined && end !== undefined, 'Flow layout edge must have endpoints')
    const from = bottoms.get(`${start.x}|${start.y}`)
    const to = tops.get(`${end.x}|${end.y}`)
    assert(from !== undefined && to !== undefined, 'Flow layout edge must attach to boxes')
    return { from, to, points: edge.points }
  })
  const order = layout.order.map(stageRefKey)
  const size = { width: layout.size.width, height: layout.size.height }
  const boxesSignature = [...boxes]
    .map(([key, box]) => `${key}:${box.x},${box.y},${box.width},${box.height}`)
    .join(';')
  const labelsSignature = [...labelTexts].map(([key, text]) => `${key}=${text}`).join(';')
  const edgesSignature = edges
    .map((edge) => `${edge.from}>${edge.to}:${edge.points.map((p) => `${p.x},${p.y}`).join(' ')}`)
    .join(';')
  const signature = `${boxesSignature}|${labelsSignature}|${edgesSignature}|${order.join(';')}|${size.width},${size.height}`
  return { boxes, labelTexts, edges, order, size, signature }
}

function interpolateFlowScene(
  from: FlowScene,
  to: FlowScene,
  progress: number,
  movingKey: string,
): FlowScene {
  const boxes = new Map<string, FlowSceneBox>()
  for (const [key, toBox] of to.boxes) {
    const fromBox = from.boxes.get(key)
    if (fromBox === undefined || key === movingKey) {
      boxes.set(key, toBox)
      continue
    }
    boxes.set(key, {
      x: fromBox.x + (toBox.x - fromBox.x) * progress,
      y: fromBox.y + (toBox.y - fromBox.y) * progress,
      width: fromBox.width + (toBox.width - fromBox.width) * progress,
      height: fromBox.height + (toBox.height - fromBox.height) * progress,
    })
  }
  return {
    boxes,
    labelTexts: to.labelTexts,
    edges: to.edges,
    order: to.order,
    size: to.size,
    signature: '',
  }
}

function findStageElements(hostEl: HTMLElement): StageElements {
  const world = hostEl.querySelector<HTMLElement>('[data-flow-stage-world="true"]')
  assert(world !== null, 'Flow stage world must be rendered before reflow')
  const list = world.querySelector<HTMLElement>('[data-flow-stage-list="true"]')
  assert(list !== null, 'Flow stage list must be rendered before reflow')
  const svg = world.querySelector<SVGSVGElement>('[data-flow-connectors="true"]')
  assert(svg !== null, 'Flow connector SVG must be rendered before reflow')
  const elements = new Map<string, HTMLElement>()
  for (const element of list.querySelectorAll<HTMLElement>('[data-step-key]')) {
    const key = element.getAttribute('data-step-key')
    if (key !== null) {
      elements.set(key, element)
    }
  }
  for (const element of list.querySelectorAll<HTMLElement>('[data-node]')) {
    const key = element.getAttribute('data-node')
    if (key !== null) {
      elements.set(key, element)
    }
  }
  for (const element of world.querySelectorAll<HTMLElement>('[data-lane-key]')) {
    const key = element.getAttribute('data-lane-key')
    if (key !== null) {
      elements.set(key, element)
    }
  }
  return {
    world,
    list,
    svg,
    polylines: [...svg.querySelectorAll<SVGPolylineElement>('polyline')],
    detached: [],
    elements,
  }
}

function sceneEdgePoints(
  edge: FlowSceneEdge,
  fromBox: FlowSceneBox,
  toBox: FlowSceneBox,
): readonly Point[] {
  const start: Point = { x: fromBox.x + fromBox.width / 2, y: fromBox.y + fromBox.height }
  const end: Point = { x: toBox.x + toBox.width / 2, y: toBox.y }
  const [p0, p1, p2, p3, , p5] = edge.points
  if (edge.points.length === 4 && p0 && p1 && p3) {
    const busY = p1.y - p0.y <= 12 ? start.y + (p1.y - p0.y) : end.y + (p1.y - p3.y)
    return [start, { x: start.x, y: busY }, { x: end.x, y: busY }, end]
  }
  if (edge.points.length === 6 && p0 && p1 && p2 && p3 && p5) {
    const leaveY = start.y + (p1.y - p0.y)
    const enterY = end.y + (p3.y - p5.y)
    return [
      start,
      { x: start.x, y: leaveY },
      { x: p2.x, y: leaveY },
      { x: p2.x, y: enterY },
      { x: end.x, y: enterY },
      end,
    ]
  }
  return [start, end]
}

function syncStagePolylines(stage: StageElements, count: number): void {
  const stroke = stage.polylines[0]?.getAttribute('stroke') ?? color.borderStrong
  while (stage.polylines.length < count) {
    const next =
      stage.detached.pop() ?? document.createElementNS('http://www.w3.org/2000/svg', 'polyline')
    next.setAttribute('fill', 'none')
    next.setAttribute('stroke', stroke)
    next.setAttribute('stroke-width', '1.5')
    next.setAttribute('vector-effect', 'non-scaling-stroke')
    stage.svg.appendChild(next)
    stage.polylines.push(next)
  }
  while (stage.polylines.length > count) {
    const removed = stage.polylines.pop()
    if (removed !== undefined) {
      removed.remove()
      stage.detached.push(removed)
    }
  }
}

function syncBranchLabelTexts(stage: StageElements, labelTexts: ReadonlyMap<string, string>): void {
  for (const [key, text] of labelTexts) {
    const pill = stage.elements.get(key)?.querySelector<HTMLElement>('[data-branch-pill="true"]')
    const textNode = pill?.firstChild
    if (textNode && textNode.nodeType === 3 && textNode.nodeValue !== text) {
      textNode.nodeValue = text
    }
    if (text.endsWith('(0)')) {
      pill?.setAttribute('data-lane-empty', 'true')
    } else {
      pill?.removeAttribute('data-lane-empty')
    }
  }
}

const LANE_LABEL_CLEARANCE = 6

/**
 * Lifts a lane label the floating drag card covers to just above the card, so neither hides the other.
 * What counts is the pill, not the lane-wide box it sits in. An empty lane's pill and drop hint stay
 * where they are, under the Rule card: lifted, they would cross its bottom border.
 */
function liftLaneLabels(world: HTMLElement, done: AbortSignal): void {
  const card = done.aborted
    ? undefined
    : document.querySelector('[data-drag-floating="true"]')?.getBoundingClientRect()
  for (const label of world.querySelectorAll<HTMLElement>('[data-lane-label]')) {
    label.style.translate = ''
    const pill = label.querySelector<HTMLElement>('[data-branch-pill]:not([data-lane-empty])')
    if (card === undefined || pill === null) {
      continue
    }
    const box = pill.getBoundingClientRect()
    const floor = card.top - LANE_LABEL_CLEARANCE
    if (
      floor < box.bottom &&
      card.bottom > box.top &&
      card.left < box.right &&
      card.right > box.left
    ) {
      const scale = box.height / pill.offsetHeight
      label.style.translate = `0 ${(floor - box.bottom) / scale}px`
    }
  }
}

function formatPoints(points: readonly Point[]): string {
  return points.map((point) => `${point.x},${point.y}`).join(' ')
}

function applyFlowScene(stage: StageElements, scene: FlowScene, orderKey: { value: string }): void {
  const nextOrderKey = scene.order.join('\u001f')
  if (orderKey.value !== nextOrderKey) {
    orderKey.value = nextOrderKey
    // Only cards out of place move: detaching a pressed card makes the browser drop its click.
    for (const [index, key] of scene.order.entries()) {
      const element = stage.elements.get(key)
      assert(element !== undefined, `Flow stage element must exist for ${key}`)
      if (stage.list.children[index] !== element) {
        stage.list.insertBefore(element, stage.list.children[index] ?? null)
      }
    }
  }
  for (const [key, box] of scene.boxes) {
    const element = stage.elements.get(key)
    assert(element !== undefined, `Flow stage element must exist for ${key}`)
    element.style.left = `${box.x}px`
    element.style.top = `${box.y}px`
    element.style.width = `${box.width}px`
    element.style.height = `${box.height}px`
  }
  syncBranchLabelTexts(stage, scene.labelTexts)
  stage.world.style.width = `${scene.size.width}px`
  stage.world.style.height = `${scene.size.height}px`
  stage.svg.setAttribute('width', String(scene.size.width))
  stage.svg.setAttribute('height', String(scene.size.height))
  stage.svg.setAttribute('viewBox', `0 0 ${scene.size.width} ${scene.size.height}`)
  syncStagePolylines(stage, scene.edges.length)
  for (const [index, edge] of scene.edges.entries()) {
    const fromBox = scene.boxes.get(edge.from)
    const toBox = scene.boxes.get(edge.to)
    const polyline = stage.polylines[index]
    assert(fromBox !== undefined && toBox !== undefined, 'Flow edge endpoint box must exist')
    assert(polyline !== undefined, `Flow connector polyline ${index} must exist`)
    polyline.setAttribute('data-edge-from', edge.from)
    polyline.setAttribute('data-edge-to', edge.to)
    polyline.setAttribute('points', formatPoints(sceneEdgePoints(edge, fromBox, toBox)))
  }
}

function createFlowReflow() {
  interface FlowReflowSession {
    readonly docKey: string
    readonly treeKey: string
    readonly stage: StageElements
    readonly baseScene: FlowScene
    readonly originScene: FlowScene
    readonly tween: RetargetableTween<FlowScene>
    readonly draggingEl: HTMLElement
    /** Ends the lane label lift when the drag stops. */
    readonly lift: AbortController
    readonly orderKey: { value: string }
    readonly lastScene: () => FlowScene
    showing: boolean
    restoring: boolean
  }
  let session: FlowReflowSession | undefined
  let dirty = false
  const clearDraggingMark = (current: FlowReflowSession | undefined): void => {
    current?.draggingEl.removeAttribute('data-dragging')
    current?.stage.world.removeAttribute('data-flow-dragging')
    if (current !== undefined) {
      current.showing = false
      current.lift.abort()
      liftLaneLabels(current.stage.world, current.lift.signal)
    }
  }
  const finishWith = (pick: (current: FlowReflowSession) => FlowScene): void => {
    if (session === undefined) {
      return
    }
    clearDraggingMark(session)
    session.tween.snap(pick(session))
    session = undefined
  }
  return {
    isActive: () => session !== undefined,
    matchesIdentity: (docKey: string, treeKey: string) =>
      session !== undefined && session.docKey === docKey && session.treeKey === treeKey,
    begin(
      hostEl: HTMLElement,
      originLayout: LayoutResult,
      baseLayout: LayoutResult,
      movingKey: string,
      tree: FlowTree,
      docKey: string,
    ) {
      session?.tween.cancel()
      clearDraggingMark(session)
      dirty = true
      const stage = findStageElements(hostEl)
      const draggingEl = stage.elements.get(movingKey)
      assert(draggingEl !== undefined, `Flow stage element must exist for ${movingKey}`)
      const originScene = flowSceneOfLayout(originLayout, tree)
      const baseScene = flowSceneOfLayout(baseLayout, tree)
      const orderKey = { value: baseScene.order.join('\u001f') }
      let lastScene = baseScene
      const tween = createRetargetableTween<FlowScene>({
        initial: baseScene,
        same: (left, right) => left.signature === right.signature,
        interpolate: (from, to, progress) => interpolateFlowScene(from, to, progress, movingKey),
        apply: (scene, done) => {
          lastScene = scene
          applyFlowScene(stage, scene, orderKey)
          if (done && session?.restoring === true) {
            session = undefined
            dirty = false
          }
        },
      })
      tween.snap(baseScene)
      session = {
        docKey,
        treeKey: flowTreeStructureKey(tree),
        stage,
        baseScene,
        originScene,
        tween,
        draggingEl,
        lift: new AbortController(),
        orderKey,
        lastScene: () => lastScene,
        showing: false,
        restoring: false,
      }
    },
    /** Called once the drag listens for the pointer, so each move is seen after the drag has moved its card. */
    followDrag() {
      if (session !== undefined) {
        const { stage, lift } = session
        const follow = (): void => liftLaneLabels(stage.world, lift.signal)
        window.addEventListener('pointermove', follow, { signal: lift.signal })
      }
    },
    show(layout: LayoutResult, tree: FlowTree) {
      if (session === undefined) {
        return
      }
      session.restoring = false
      session.showing = true
      session.draggingEl.setAttribute('data-dragging', 'true')
      session.stage.world.setAttribute('data-flow-dragging', 'true')
      session.tween.retarget(flowSceneOfLayout(layout, tree))
    },
    reapply() {
      if (session === undefined) {
        return
      }
      session.orderKey.value = ''
      applyFlowScene(session.stage, session.lastScene(), session.orderKey)
      if (session.showing) {
        session.draggingEl.setAttribute('data-dragging', 'true')
        session.stage.world.setAttribute('data-flow-dragging', 'true')
      }
    },
    restoreBase() {
      if (session === undefined) {
        return
      }
      clearDraggingMark(session)
      session.restoring = true
      session.tween.retarget(session.originScene)
    },
    snapOrigin: () => finishWith((current) => current.originScene),
    commitBase: () => finishWith((current) => current.baseScene),
    settle(hostEl: HTMLElement, layout: LayoutResult, tree: FlowTree) {
      if (dirty && session === undefined && hostEl.isConnected) {
        dirty = false
        applyFlowScene(findStageElements(hostEl), flowSceneOfLayout(layout, tree), { value: '' })
      }
    },
    abort() {
      if (session === undefined) {
        return
      }
      clearDraggingMark(session)
      session.tween.cancel()
      session = undefined
    },
  }
}

const flagAttr = (on: boolean): 'true' | undefined => (on ? 'true' : undefined)

const attentionLabel = (count: number): string =>
  count === 1 ? '1 needs attention' : `${count} need attention`

/** What the canvas marks on step cards and on End, in the cards' own words, one line each. */
export function canvasAttentionLines(
  doc: OrchestrationDocument,
  stepIndex: StepIndex,
  stepUnmappedCounts: ReadonlyMap<StepKey, number>,
): readonly string[] {
  const steps = [...stepNodeKeyMap(doc, stepIndex)].flatMap(([step, key]) => {
    const count = stepUnmappedCounts.get(key) ?? 0
    return count > 0 ? [`${step.name}: ${attentionLabel(count)}`] : []
  })
  const missing = buildEndOutputsTree(doc).missingCount
  return missing > 0 ? [...steps, `End: ${missingOutputsLabel(missing)}`] : steps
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
function withEmptyFlowGap(layout: LayoutResult, tree: FlowTree): LayoutResult {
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
  const height = node.getBoundingClientRect().height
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

function renderFlowStage(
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
  const termTrim = Math.max(0, Math.round((boxesByRef.get('start')?.height ?? 40) - 40))
  return (
    <>
      {sample}
      <div
        data-flow-stage-world="true"
        style={{
          width: `${layout.size.width}px`,
          height: `${layout.size.height}px`,
          marginTop: `${-termTrim}px`,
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

function buildKeyedStepNodes(
  doc: OrchestrationDocument,
  keyOf: (step: OrchestrationStepNode) => StepKey | undefined,
): ReadonlyMap<StepKey, OrchestrationStepNode> {
  const byKey = new Map<StepKey, OrchestrationStepNode>()
  const visit = (steps: readonly OrchestrationStepNode[]): void => {
    for (const step of steps) {
      const key = keyOf(step)
      if (key !== undefined) {
        byKey.set(key, step)
      }
      visit(step.trueActions)
      visit(step.falseActions)
    }
  }
  visit(doc.steps)
  return byKey
}

export interface FlowDragSamplerOptions {
  readonly hostEl: HTMLElement
  readonly dragKey: string
  readonly zoom: number | (() => number) | undefined
  readonly tree: FlowTree
  readonly key: StepKey
  readonly metrics: CardMetrics
  readonly cardWidth: number
  readonly arrangement: Arrangement
  readonly onPrepare?: (() => void) | undefined
}

/** Flow drag sampler: one layout pass gives every landing; no candidate is rendered. */
export function createFlowDragSampler(options: FlowDragSamplerOptions): Sampler<Slot, FlowTree> {
  return createStackingSampler<Slot, FlowTree>({
    hostEl: options.hostEl,
    dragKey: options.dragKey,
    zoom: options.zoom,
    prepare: ({ candidates, grab }) => {
      options.onPrepare?.()
      const result = flowLandings({
        tree: options.tree,
        key: options.key,
        candidates,
        metrics: options.metrics,
        cardWidth: options.cardWidth,
        arrangement: options.arrangement,
      })
      const landings = new Map<string, Point>()
      for (const [id, point] of result.positions) {
        landings.set(id, { x: point.x + grab.x, y: point.y + grab.y })
      }
      return landings
    },
  })
}

function createDispatchAction(
  props: FlowCanvasProps,
  interactive: boolean,
): StepRenderContext['dispatchAction'] {
  if (!interactive || props.dispatch === undefined || props.captureDocumentTicket === undefined) {
    return undefined
  }
  return (action) => {
    const ticket = props.captureDocumentTicket?.()
    if (ticket === undefined) {
      return
    }
    props.dispatch?.({ ticket, action })
  }
}

function createActionMenuController(options: {
  readonly props: FlowCanvasProps
  readonly interactive: boolean
  readonly targetDoc: OrchestrationDocument
  readonly ui: CanvasInteractionState
  readonly onRender: () => void
}): {
  readonly beginActionMenu?: ((key: StepKey) => void) | undefined
  readonly chooseActionMenu?: ((candidate: FlowTreeMoveCandidate) => void) | undefined
} {
  const { props, interactive, targetDoc, ui, onRender } = options
  if (!interactive || props.dispatch === undefined || props.captureDocumentTicket === undefined) {
    return { beginActionMenu: undefined, chooseActionMenu: undefined }
  }
  const beginActionMenu = (key: StepKey): void => {
    if (ui.openMenu?.key === key) {
      ui.openMenu = undefined
      ui.focusMenuFirst = false
      onRender()
      return
    }
    const tree = buildFlowTree(targetDoc.rawSnapshot, props.stepIndex)
    if (readOnlyStepKeys(tree).has(key)) {
      return
    }
    const declared = declareMoves(tree, key)
    if (declared.length <= 1) {
      return
    }
    const ticket = props.captureDocumentTicket?.()
    if (ticket === undefined) {
      return
    }
    ui.openMenu = { key, ticket, candidates: declared }
    ui.focusMenuFirst = true
    onRender()
  }
  const chooseActionMenu = (candidate: FlowTreeMoveCandidate): void => {
    const menu = ui.openMenu
    if (menu === undefined) {
      return
    }
    const chosen = menu.candidates.find((item) => item.id === candidate.id) ?? candidate
    ui.openMenu = undefined
    ui.focusMenuFirst = false
    ui.rememberedRule = undefined
    const nodeRef: NodeRef = { kind: 'step', key: menu.key }
    ui.focusedNode = nodeRef
    focusFlowNode(ui, nodeRef)
    if (chosen.move !== null) {
      props.dispatch?.({
        ticket: menu.ticket,
        action: { kind: 'move', key: menu.key, to: chosen.move },
      })
    }
    onRender()
  }
  return { beginActionMenu, chooseActionMenu }
}

function resolveDragHostEl(hostEl: HTMLElement): HTMLElement {
  const worldEl = hostEl.querySelector<HTMLElement>('[data-flow-stage-world="true"]')
  const rect = worldEl?.getBoundingClientRect()
  return worldEl && rect && rect.width > 0 && rect.height > 0 ? worldEl : hostEl
}

function flowTreeStructureKey(tree: FlowTree): string {
  const enc = (rows: readonly FlowTreeRow[]): string =>
    rows.map((r) => `${r.key}(${enc(r.trueBranch.rows)}|${enc(r.falseBranch.rows)})`).join(',')
  return `${tree.rootField}:${enc(tree.rows)}`
}

const reportStaleMove = (
  previewed: boolean,
  dispatch: (command: CanvasCommand) => void,
  ticket: WorkbenchAsyncTicket,
  key: StepKey,
): void => {
  if (previewed) {
    dispatch({
      ticket,
      action: { kind: 'move', key, to: { lane: { kind: 'root' }, before: null } },
    })
  }
}

function endStepDrag(
  ui: CanvasInteractionState,
  reflow: ReturnType<typeof createFlowReflow>,
  onRender: () => void,
  mode: 'cancel' | 'end',
): void {
  if (mode === 'cancel') {
    ui.dragSession = undefined
    reflow.restoreBase()
  } else if (ui.dragSession !== undefined) {
    ui.dragSession = undefined
    reflow.snapOrigin()
  }
  if (ui.focusDirtyDuringDrag) {
    ui.focusDirtyDuringDrag = false
    onRender()
  }
}

function createCanvasStepContext(options: {
  readonly props: FlowCanvasProps
  readonly selection: CanvasSelection
  readonly keyOf: (step: OrchestrationStepNode) => StepKey | undefined
  readonly targetDoc: OrchestrationDocument
  readonly interactive: boolean
  readonly ui: CanvasInteractionState
  readonly renderStats: { cards: number }
  readonly onRender: () => void
  readonly baseLayout: LayoutResult
  readonly searchMatches: readonly StepKey[]
  readonly reflow: ReturnType<typeof createFlowReflow>
}): StepRenderContext {
  const {
    props,
    selection,
    keyOf,
    targetDoc,
    interactive,
    ui,
    renderStats,
    onRender,
    baseLayout,
    reflow,
  } = options
  const dispatchAction = createDispatchAction(props, interactive)
  const onBeginStepDrag: StepRenderContext['onBeginStepDrag'] =
    interactive && props.dispatch !== undefined && props.captureDocumentTicket !== undefined
      ? (stepKey, event, sourceEl) => {
          const { dispatch, captureDocumentTicket: captureTicket, doc: docAtGrab } = props
          const hostEl = ui.stageHostEl
          if (event.button !== 0 || !hostEl || !dispatch || !captureTicket) {
            return
          }
          const tree = buildFlowTree(docAtGrab.rawSnapshot, props.stepIndex)
          const declared = declareMoves(tree, stepKey)
          if (declared.length <= 1) {
            return
          }
          const dragTicket = captureTicket()
          const stageWidth = ui.stageWidth ?? 0
          const scrollEl = ui.stageScrollEl
          const metrics = flowCardMetrics(ui.cardHeight)
          const arrangement = arrangementForWidth(stageWidth)
          const cardWidth = flowDragCardWidth({
            tree,
            candidates: declared,
            metrics,
            width: stageWidth,
            arrangement,
          })
          const layoutInput = { metrics, arrangement, cardWidth }
          const docKey = `${docAtGrab.omwObjectName}\u0000${docAtGrab.sourceFingerprint}`
          const dragBase = layoutFlow({ tree, ...layoutInput })
          reflow.begin(hostEl, baseLayout, dragBase, stepKey, tree, docKey)
          const dragHostEl = resolveDragHostEl(hostEl)
          ui.focusDirtyDuringDrag = false
          let previewed = false
          const disposeDrag = startDeclarativeDrag({
            event,
            sourceEl,
            hostEl: dragHostEl,
            dragKey: stepKey,
            signal: ui.ownerSignal,
            sampler: createFlowDragSampler({
              hostEl: dragHostEl,
              dragKey: stepKey,
              zoom: () => ui.zoom / 100,
              tree,
              key: stepKey,
              metrics,
              cardWidth,
              arrangement,
              onPrepare: () => props.workObserver?.landingPrepared?.(),
            }),
            dragSpec: d.closest(declared, { stickiness: 6 }).withFloating().whenOutside('origin'),
            zoom: () => ui.zoom / 100,
            stageEl: scrollEl ?? hostEl,
            scrollEl,
            flip: false,
            onPreview: (preview) => {
              previewed = true
              props.workObserver?.layoutComputed?.()
              reflow.show(layoutFlow({ tree: preview, ...layoutInput }), preview)
            },
            onCommit: (_preview, move) => {
              ui.dragSession = undefined
              ui.focusDirtyDuringDrag = false
              reflow.commitBase()
              dispatch({ ticket: dragTicket, action: { kind: 'move', key: stepKey, to: move } })
            },
            onCancel: () => endStepDrag(ui, reflow, onRender, 'cancel'),
            onEnd: () => {
              ui.capturedClick = previewed ? undefined : stepKey
              endStepDrag(ui, reflow, onRender, 'end')
            },
          })
          reflow.followDrag()
          ui.dragSession = {
            docKey,
            treeKey: flowTreeStructureKey(tree),
            dispose: disposeDrag,
            reportStale: () => reportStaleMove(previewed, dispatch, dragTicket, stepKey),
          }
        }
      : undefined
  const select = (next: CanvasSelection): void => {
    if (
      next.kind === selection.kind &&
      (next.kind !== 'step' || (selection.kind === 'step' && next.key === selection.key))
    ) {
      return
    }
    dispatchAction?.({ kind: 'select', to: next })
  }
  const { beginActionMenu, chooseActionMenu } = createActionMenuController({
    props,
    interactive,
    targetDoc,
    ui,
    onRender,
  })
  return {
    selection,
    selectedStepKey: selectedStepKeyOf(selection),
    keyOf,
    activeTraceStepKeys: props.activeTraceStepKeys,
    stepTimings: props.stepTimings,
    stepUnmappedCounts: props.stepUnmappedCounts,
    searchMatches: new Set(options.searchMatches),
    highlightedVariable: props.highlightedVariable,
    highlightedConsumersByStep: buildLineageLookup(targetDoc, props.highlightedVariable, keyOf),
    breakpoints: props.breakpoints,
    pausedStepKey: props.pausedStepKey,
    showEditControls: props.showEditControls === true,
    showDebugControls: props.showDebugControls === true,
    ui,
    renderStats,
    onRender,
    select,
    dispatchAction,
    onInsertWhileLoop: props.onInsertWhileLoop,
    onOpenStepUdo: props.onOpenStepUdo,
    onToggleBreakpoint: props.onToggleBreakpoint,
    onBeginStepDrag,
    focusedNode: ui.focusedNode ?? nodeRefForSelection(selection),
    beginActionMenu,
    chooseActionMenu,
  }
}

interface FlowKeyContext {
  readonly event: KeyboardEvent
  readonly target: Element | null
  readonly tree: FlowTree
  readonly ctx: StepRenderContext
  readonly props: FlowCanvasProps
  readonly nodesByKey: ReadonlyMap<StepKey, OrchestrationStepNode>
}

function closeFlowMenu(ctx: StepRenderContext): void {
  const { ui } = ctx
  ui.openMenu = undefined
  ui.focusMenuFirst = false
  ui.rememberedRule = undefined
  ctx.onRender()
  if (ui.focusedNode !== undefined) {
    focusFlowNode(ui, ui.focusedNode)
  }
}

function nextMenuItemIndex(key: string, currentIndex: number, count: number): number {
  if (key === 'Home') {
    return 0
  }
  if (key === 'End') {
    return count - 1
  }
  if (key === 'ArrowDown') {
    return (Math.max(-1, currentIndex) + 1) % count
  }
  return currentIndex <= 0 ? count - 1 : currentIndex - 1
}

function handleMenuItemNavigationKey(
  event: KeyboardEvent,
  items: readonly HTMLButtonElement[],
  activeItem: HTMLButtonElement | null,
): boolean {
  if (
    event.key !== 'ArrowDown' &&
    event.key !== 'ArrowUp' &&
    event.key !== 'Home' &&
    event.key !== 'End'
  ) {
    return false
  }
  event.preventDefault()
  event.stopPropagation()
  if (items.length === 0) {
    return true
  }
  const currentIndex = activeItem === null ? -1 : items.indexOf(activeItem)
  items[nextMenuItemIndex(event.key, currentIndex, items.length)]?.focus()
  return true
}

function handleMenuItemChoiceKey(
  event: KeyboardEvent,
  activeItem: HTMLButtonElement | null,
  ctx: StepRenderContext,
): boolean {
  if ((event.key !== 'Enter' && event.key !== ' ') || activeItem === null) {
    return false
  }
  event.preventDefault()
  event.stopPropagation()
  const id = activeItem.getAttribute('data-menu-candidate')
  const candidate = ctx.ui.openMenu?.candidates.find((item) => item.id === id)
  if (candidate !== undefined) {
    ctx.chooseActionMenu?.(candidate)
  }
  return true
}

function handleFlowMenuKey(context: FlowKeyContext): boolean {
  const { event, target, ctx } = context
  const menuEl = target?.closest<HTMLElement>('[role="menu"]') ?? null
  if (menuEl !== null) {
    const items = menuItemElements(menuEl)
    const activeItem = target?.closest<HTMLButtonElement>('[role="menuitem"]') ?? null
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closeFlowMenu(ctx)
      return true
    }
    if (handleMenuItemNavigationKey(event, items, activeItem)) {
      return true
    }
    return handleMenuItemChoiceKey(event, activeItem, ctx)
  }
  if (ctx.ui.openMenu === undefined || event.key !== 'Escape') {
    return false
  }
  event.preventDefault()
  event.stopPropagation()
  closeFlowMenu(ctx)
  return true
}

function focusInspectorFilter(props: FlowCanvasProps): boolean {
  if (props.onFocusInspectorFilter !== undefined) {
    props.onFocusInspectorFilter()
    return true
  }
  const filter = document.querySelector<HTMLElement>('[data-inspector-filter="true"]')
  if (filter === null) {
    return false
  }
  filter.focus()
  return true
}

function moveFlowFocus(
  ui: CanvasInteractionState,
  ctx: StepRenderContext,
  current: NodeRef,
  next: NodeRef,
): void {
  if (nodeRefEquals(next, current)) {
    return
  }
  ui.focusedNode = next
  ctx.onRender()
  focusFlowNode(ui, next)
}

function handleFlowFocusKey(context: FlowKeyContext, currentRef: NodeRef): boolean {
  const { event, tree, ctx } = context
  const { ui } = ctx
  if (event.altKey || event.ctrlKey || event.metaKey) {
    return false
  }
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    const next = adjacentFlowTreeNode(tree, currentRef, event.key === 'ArrowDown' ? 1 : -1)
    moveFlowFocus(ui, ctx, currentRef, next)
    return true
  }
  if (event.key === 'ArrowRight') {
    event.preventDefault()
    const result = flowTreeRightTarget(tree, currentRef, ui.rememberedRule)
    ui.rememberedRule = result.rememberedRule
    moveFlowFocus(ui, ctx, currentRef, result.target)
    return true
  }
  if (event.key === 'ArrowLeft') {
    event.preventDefault()
    moveFlowFocus(ui, ctx, currentRef, flowTreeLeftTarget(tree, currentRef))
    return true
  }
  if (event.key === 'Home' || event.key === 'End') {
    event.preventDefault()
    moveFlowFocus(ui, ctx, currentRef, { kind: event.key === 'Home' ? 'start' : 'end' })
    return true
  }
  return false
}

function handleFlowFilterKey(context: FlowKeyContext): boolean {
  const { event, props } = context
  if (event.altKey || event.ctrlKey || event.metaKey) {
    return false
  }
  if (event.key === 'Tab') {
    if (!focusInspectorFilter(props)) {
      return false
    }
    event.preventDefault()
    event.stopPropagation()
    return true
  }
  if (event.key === '/') {
    event.preventDefault()
    event.stopPropagation()
    focusInspectorFilter(props)
    return true
  }
  return false
}

function handleFlowModifierKey(context: FlowKeyContext, currentRef: NodeRef): boolean {
  const { event, ctx } = context
  if (event.shiftKey && event.key === 'F10') {
    event.preventDefault()
    event.stopPropagation()
    if (currentRef.kind === 'step') {
      ctx.beginActionMenu?.(currentRef.key)
    }
    return true
  }
  if (handleFlowFilterKey(context)) {
    return true
  }
  return handleFlowInsertKey(context, currentRef)
}

function handleFlowInsertKey(context: FlowKeyContext, currentRef: NodeRef): boolean {
  const { event, props } = context
  if (event.key !== '+' && event.key !== 'Insert') {
    return false
  }
  // Ctrl and Cmd with + zoom the browser; that stays the browser's.
  if (event.altKey || event.ctrlKey || event.metaKey) {
    return false
  }
  if (currentRef.kind === 'step' && readOnlyStepKeys(context.tree).has(currentRef.key)) {
    return true
  }
  const at = flowTreeSlotAfter(context.tree, currentRef)
  if (at !== undefined) {
    event.preventDefault()
    event.stopPropagation()
    props.onOpenInsertPalette?.(at)
  }
  return true
}

function handleFlowAltArrowKey(context: FlowKeyContext, currentRef: NodeRef): boolean {
  const { event, tree, ctx } = context
  if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) {
    return false
  }
  if (currentRef.kind === 'step' && readOnlyStepKeys(tree).has(currentRef.key)) {
    return true
  }
  event.preventDefault()
  const { ui } = ctx
  if (currentRef.kind !== 'step' || ctx.dispatchAction === undefined) {
    return true
  }
  const delta = event.key === 'ArrowUp' ? -1 : 1
  const move = flowTreeLaneMoveTarget(tree, currentRef.key, delta)
  if (move === undefined) {
    ui.announcement =
      delta === -1 ? 'Already at the start of this lane.' : 'Already at the end of this lane.'
    ctx.onRender()
    return true
  }
  ui.announcement = undefined
  ui.focusedNode = currentRef
  ctx.dispatchAction({ kind: 'move', key: currentRef.key, to: move })
  ctx.onRender()
  return true
}

function handleFlowActivateKey(context: FlowKeyContext, currentRef: NodeRef): boolean {
  const { event, ctx } = context
  if (event.key !== 'Enter' && event.key !== ' ') {
    return false
  }
  event.preventDefault()
  event.stopPropagation()
  let nextSelection: CanvasSelection
  if (currentRef.kind === 'step') {
    nextSelection = selectCanvasStep(currentRef.key)
  } else if (currentRef.kind === 'start') {
    nextSelection = CANVAS_SELECTION_START
  } else {
    nextSelection = CANVAS_SELECTION_END
  }
  ctx.select(nextSelection)
  return true
}

function handleFlowDeleteKey(context: FlowKeyContext, currentRef: NodeRef): boolean {
  const { event, tree, ctx, nodesByKey } = context
  if (event.key !== 'Delete') {
    return false
  }
  if (currentRef.kind !== 'step' || ctx.dispatchAction === undefined) {
    return true
  }
  if (readOnlyStepKeys(tree).has(currentRef.key)) {
    return true
  }
  event.preventDefault()
  event.stopPropagation()
  const rowName = nodesByKey.get(currentRef.key)?.name ?? 'this step'
  if (!window.confirm(`Delete ${rowName}?`)) {
    return true
  }
  const previous = adjacentFlowTreeNode(tree, currentRef, -1)
  ctx.ui.focusedNode = previous
  ctx.dispatchAction({ kind: 'delete', key: currentRef.key })
  ctx.onRender()
  focusFlowNode(ctx.ui, previous)
  return true
}

function handleFlowEditKey(context: FlowKeyContext, currentRef: NodeRef): void {
  const { event, ctx } = context
  if (handleFlowAltArrowKey(context, currentRef)) {
    return
  }
  if (event.key === 'Escape') {
    if (ctx.ui.dragSession !== undefined) {
      return
    }
    if (ctx.selection.kind !== 'none') {
      // One Escape undoes one thing: keep it from also closing a tray or drawer in the host.
      event.preventDefault()
      event.stopPropagation()
      ctx.select(CANVAS_SELECTION_NONE)
    }
    return
  }
  if (event.altKey || event.ctrlKey || event.metaKey) {
    return
  }
  if (handleFlowActivateKey(context, currentRef)) {
    return
  }
  handleFlowDeleteKey(context, currentRef)
}

function isEditableFlowKeyTarget(target: Element | null): boolean {
  if (target === null) {
    return false
  }
  return (
    target.closest('input, textarea, select') !== null ||
    (target instanceof HTMLElement && target.isContentEditable)
  )
}

const ZOOM_LEVELS = [85, 100, 115] as const

function handleFlowZoomKey(context: FlowKeyContext): boolean {
  const { event, ctx } = context
  const { ui } = ctx
  // Ctrl and Cmd with these keys zoom the browser; that stays the browser's.
  if (event.altKey || event.ctrlKey || event.metaKey || !['-', '=', '0'].includes(event.key)) {
    return false
  }
  event.preventDefault()
  event.stopPropagation()
  const step = event.key === '-' ? -1 : 1
  const next = ZOOM_LEVELS[ZOOM_LEVELS.indexOf(ui.zoom) + step] ?? ui.zoom
  ui.zoom = event.key === '0' ? 100 : next
  ui.announcement = `Zoom ${ui.zoom}%`
  ctx.onRender()
  return true
}

function handleFlowCanvasKeyDown(context: FlowKeyContext): void {
  const { event, target, ctx } = context
  if (isEditableFlowKeyTarget(target)) {
    return
  }
  if (event.key !== 'ArrowRight') {
    ctx.ui.rememberedRule = undefined
  }
  if (handleFlowMenuKey(context) || handleFlowZoomKey(context)) {
    return
  }
  const nodeTarget =
    target instanceof HTMLElement && target.hasAttribute('data-flow-node') ? target : null
  if (nodeTarget === null) {
    return
  }
  const currentRef = nodeRefFromElement(nodeTarget)
  if (currentRef === undefined) {
    return
  }
  if (handleFlowFocusKey(context, currentRef) || handleFlowModifierKey(context, currentRef)) {
    return
  }
  handleFlowEditKey(context, currentRef)
}

function initializeCanvasFocus(
  ui: CanvasInteractionState,
  docName: string,
  selection: CanvasSelection,
  tree: FlowTree,
): void {
  const nodeOrder = flowTreeNodeOrder(tree)
  if (ui.focusDoc !== docName) {
    ui.focusDoc = docName
    ui.focusedNode = nodeRefForSelection(selection)
    ui.rememberedRule = undefined
    ui.openMenu = undefined
    ui.focusMenuFirst = false
    ui.searchQuery = ''
    ui.searchCurrent = undefined
    ui.autoFocusStart = selection.kind === 'start'
  }
  const focusedBeforeRender = ui.focusedNode
  if (
    focusedBeforeRender === undefined ||
    !nodeOrder.some((node) => nodeRefEquals(node, focusedBeforeRender))
  ) {
    ui.focusedNode = nodeRefForSelection(selection)
  }
}

/** Interactive Remix 3 visual orchestration flow canvas powered by `@statelyai/graph`, XState v6, and D2 Declarative Dragging. */
function createCanvasInteractionState(signal: AbortSignal): CanvasInteractionState {
  return {
    traceRibbonOpen: false,
    zoom: 100,
    searchQuery: '',
    ownerSignal: signal,
    focusMenuFirst: false,
    autoFocusStart: false,
  }
}

function syncDragSessionForRender(
  ui: CanvasInteractionState,
  docKey: string,
  treeKey: string,
  reflow: ReturnType<typeof createFlowReflow>,
  queueTask: (fn: () => void) => void,
): void {
  if (
    ui.dragSession !== undefined &&
    (ui.dragSession.docKey !== docKey || ui.dragSession.treeKey !== treeKey)
  ) {
    const session = ui.dragSession
    ui.dragSession = undefined
    ui.focusDirtyDuringDrag = false
    reflow.abort()
    session.dispose()
    if (session.docKey === docKey) {
      queueTask(session.reportStale)
    }
    return
  }
  if (reflow.isActive() && !reflow.matchesIdentity(docKey, treeKey)) {
    reflow.abort()
    return
  }
  if (ui.dragSession !== undefined || reflow.isActive()) {
    queueTask(() => reflow.reapply())
  }
}

/** Pointer capture sends the click of a press on a card to the stage; the stage selects that card. */
function capturedClickHandlers(ui: CanvasInteractionState, ctx: StepRenderContext) {
  return [
    on<HTMLDivElement, 'pointerdown'>('pointerdown', () => {
      ui.capturedClick = undefined
    }),
    on<HTMLDivElement, 'click'>('click', (event) => {
      const key = ui.capturedClick
      ui.capturedClick = undefined
      if (key !== undefined && event.target === event.currentTarget) {
        ctx.select(selectCanvasStep(key))
      }
    }),
  ]
}

const stageZoomStyle = (zoom: 85 | 100 | 115) =>
  zoom === 100 ? undefined : { transform: `scale(${zoom / 100})` }

export function FlowCanvas(handle: Handle<FlowCanvasProps>) {
  const ui = createCanvasInteractionState(handle.signal)
  const onRender = () => requestRender(handle)
  const reflow = createFlowReflow()
  const queueTask = (fn: () => void) => handle.queueTask(fn)
  handle.signal.addEventListener('abort', () => {
    ui.dragSession = undefined
    ui.focusDirtyDuringDrag = false
    reflow.abort()
  })

  return () => {
    const props = handle.props
    const {
      doc,
      analysis,
      selection: propSelection,
      activeTraceStepKeys,
      highlightedVariable,
      onSelectVariable,
      onClearDryRunTrace,
    } = props
    const selection: CanvasSelection = propSelection ?? CANVAS_SELECTION_NONE
    const docKey = `${doc.omwObjectName}\u0000${doc.sourceFingerprint}`
    const baseTree = buildFlowTree(doc.rawSnapshot, props.stepIndex)
    syncDragSessionForRender(ui, docKey, flowTreeStructureKey(baseTree), reflow, queueTask)
    const keyMap = stepNodeKeyMap(doc, props.stepIndex)
    const keyOf = (step: OrchestrationStepNode): StepKey | undefined => keyMap.get(step)
    const nodesByKey = buildKeyedStepNodes(doc, keyOf)
    const renderStats = { cards: 0 }
    const stageWidth = ui.stageWidth ?? 0
    initializeCanvasFocus(ui, doc.omwObjectName, selection, baseTree)
    const metrics = flowCardMetrics(ui.cardHeight)
    const arrangement = arrangementForWidth(stageWidth)
    const cardWidth = flowCardWidth({ tree: baseTree, metrics, width: stageWidth, arrangement })
    const layout = withEmptyFlowGap(
      layoutFlow({ tree: baseTree, metrics, cardWidth, arrangement }),
      baseTree,
    )
    if (ui.stageHostEl !== undefined && ui.dragSession === undefined) {
      const hostEl = ui.stageHostEl
      queueTask(() => reflow.settle(hostEl, layout, baseTree))
    }
    props.workObserver?.layoutComputed?.()
    const searchMatches = findStepMatches(baseTree, nodesByKey, ui.searchQuery)
    const ctx = createCanvasStepContext({
      props,
      selection,
      keyOf,
      targetDoc: doc,
      interactive: true,
      ui,
      renderStats,
      onRender,
      baseLayout: layout,
      searchMatches,
      reflow,
    })
    const renderedStage = renderFlowStage(doc, layout, baseTree, nodesByKey, ctx, queueTask)
    props.workObserver?.stageRendered?.('stage', renderStats.cards)
    return (
      <div
        mix={[
          canvasRoot,
          ref((node: HTMLDivElement) => {
            ui.canvasEl = node
          }),
          on('keydown', (event) => {
            handleFlowCanvasKeyDown({
              event,
              target: event.target instanceof Element ? event.target : null,
              tree: baseTree,
              ctx,
              props,
              nodesByKey,
            })
          }),
        ]}
      >
        <div mix={canvasHeaderBox}>
          {renderAnalysisStrip({
            inputCount: doc.inputs.length,
            traceRibbonOpen: ui.traceRibbonOpen,
            onToggleTraceRibbon: () => {
              ui.traceRibbonOpen = !ui.traceRibbonOpen
              onRender()
            },
            analysis,
            highlightedVariable,
            hasDryRunTrace: (activeTraceStepKeys?.size ?? 0) > 0,
            zoom: ui.zoom,
            search: renderStepSearch(ui, searchMatches, onRender),
            notice: props.toolbarNotice,
            onChangeZoom: (next) => {
              ui.zoom = next
              onRender()
            },
            // The stage pads 10px each side; a flow wider than that needs the smallest zoom.
            onFitZoom: () => {
              ui.zoom = layout.size.width <= stageWidth - 20 ? 100 : 85
              onRender()
            },
            onSelectVariable,
            onClearDryRunTrace,
          })}
          {renderVariableLineageRibbon(
            doc,
            highlightedVariable,
            ui.traceRibbonOpen,
            keyOf,
            onSelectVariable,
          )}
        </div>

        <div
          data-flow-stage-scroll="true"
          mix={[
            canvasStage,
            ref((node: HTMLDivElement, signal: AbortSignal) => {
              ui.stageScrollEl = node
              const measure = (): void => {
                const width = node.clientWidth || node.getBoundingClientRect().width
                if (width > 0 && width !== ui.stageWidth) {
                  ui.stageWidth = width
                  onRender()
                }
              }
              measure()
              observeResize(node, signal, measure)
            }),
            ...capturedClickHandlers(ui, ctx),
          ]}
        >
          <div
            data-flow-stage-host="true"
            style={stageZoomStyle(ui.zoom)}
            mix={[
              stageContent,
              ref((node: HTMLDivElement) => {
                ui.stageHostEl = node
              }),
            ]}
          >
            {renderedStage}
          </div>
        </div>
        <div aria-live="polite" data-flow-announcement="true" mix={visuallyHidden}>
          {ui.announcement ?? ''}
        </div>
      </div>
    )
  }
}

// The dotted stage takes whatever height the pane leaves under a short flow.
const canvasRoot = css({
  display: 'grid',
  gridTemplateRows: 'auto minmax(0, 1fr)',
  flex: '1 0 auto',
  gap: '6px',
  minWidth: 0,
})
// The toolbar wraps on the width of its own column, which a docked inspector can make narrow.
const NARROW_CANVAS = '@container (max-width: 559px)'
const canvasHeaderBox = css({
  containerType: 'inline-size',
  display: 'grid',
  borderRadius: '8px',
  border: `1px solid ${color.border}`,
  background: color.surface,
  overflow: 'hidden',
})
const analysisStrip = css({
  display: 'flex',
  flexWrap: 'nowrap',
  [NARROW_CANVAS]: { flexWrap: 'wrap' },
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '2px 8px',
  minHeight: '26px',
  padding: '0 10px',
  background: color.surfaceSubtle,
})
const analysisRow = css({
  display: 'flex',
  alignItems: 'center',
  gap: '2px 8px',
  minWidth: 0,
  [NARROW_CANVAS]: { flexWrap: 'wrap' },
})
// Zoom and Fit are 24px targets (WCAG 2.2 Target Size Minimum). The zoom group gives up its padding, so
// with its border it is 26px and the toolbar row stays as tall as it was.
const zoomTargets = css({
  '& button': { minHeight: '24px' },
  '& [role="group"]': { padding: '0 !important' },
})
const lineageRibbon = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '5px',
  padding: '5px 10px',
  background: color.surface,
  borderTop: `1px solid ${color.border}`,
})
const lineageLabel = css({ fontSize: typeScale.xxs, fontWeight: 600, color: color.textSecondary })
const traceInputsBtn = css({
  appearance: 'none',
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  padding: '2px 8px',
  borderRadius: '999px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
  color: color.text,
  fontSize: typeScale.xs,
  fontWeight: 500,
  fontFamily: 'inherit',
  whiteSpace: 'nowrap',
  cursor: 'pointer',
  '&:hover': { borderColor: color.brand, color: color.brand },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
const varChipActive = css({
  borderColor: color.brand,
  background: color.brandTint,
  color: color.brand,
  fontWeight: 600,
})
const varChipClear = css({
  appearance: 'none',
  padding: '2px 8px',
  borderRadius: '999px',
  border: `1px solid ${color.brand}`,
  background: color.brandTint,
  color: color.brand,
  fontSize: typeScale.xxs,
  fontWeight: 600,
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:hover': { background: color.surface },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
const varChipCount = css({
  fontFamily: 'inherit',
  fontSize: typeScale.xxs,
  fontVariantNumeric: 'tabular-nums',
  padding: '0 4px',
  borderRadius: '999px',
  background: color.surface,
  color: color.textSecondary,
})
const searchGroup = css({ display: 'flex', alignItems: 'center', gap: '4px', flex: '1 1 96px' })
const searchField = css({ display: 'flex', flex: '1 1 96px', maxWidth: '150px', minWidth: '96px' })
const statChip = css({
  fontSize: typeScale.xxs,
  color: color.textSecondary,
  fontVariantNumeric: 'tabular-nums',
  whiteSpace: 'nowrap',
})
const canvasStage = css({
  display: 'grid',
  justifyItems: 'center',
  alignContent: 'start',
  gap: '0px',
  padding: '14px 10px 20px',
  borderRadius: '8px',
  backgroundColor: color.surfaceSubtle,
  backgroundImage: `radial-gradient(color-mix(in srgb, ${color.borderStrong} 42%, transparent) 1px, transparent 1px)`,
  backgroundSize: '20px 20px',
  overflowX: 'auto',
})
const truncate = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' } as const
const pillKeep = css({ display: 'inline-flex', flex: '0 0 auto' })
const metaLine = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '4px 8px',
  minWidth: 0,
})
// Takes only the room its neighbours leave, so they keep their full labels.
const shrinkBadge = css({
  flex: '1 1 0',
  maxWidth: 'max-content',
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  justifyItems: 'start',
  minWidth: 0,
  '& > span': { minWidth: 0 },
  '& svg': { flexShrink: 0 },
})
const noShrink = css({ flex: '0 0 auto' })
const pillHideNarrow = css({ '@container (max-width: 480px)': { display: 'none' } })
const pillHideTight = css({ '@container (max-width: 300px)': { display: 'none' } })
const pillMoreNarrow = css({
  display: 'none',
  '@container (min-width: 301px) and (max-width: 480px)': { display: 'inline-flex' },
})
const pillMoreTight = css({
  display: 'none',
  '@container (max-width: 300px)': { display: 'inline-flex' },
})
const terminalNode = css({
  containerType: 'inline-size',
  boxSizing: 'border-box',
  width: '100%',
  maxWidth: '580px',
  minHeight: '40px',
  borderRadius: density.radiusPill,
  border: `1px solid ${color.borderStrong}`,
  background: color.surface,
  boxShadow: elevation.xs,
  color: color.text,
  cursor: 'pointer',
  '&:hover': { borderColor: color.brand },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '2px' },
  '@media (forced-colors: active)': { border: '1px solid CanvasText' },
})
const stepCardBody = css({
  display: 'grid',
  gap: '2px',
  textAlign: 'start',
  minWidth: 0,
  width: '100%',
})
const emptyFlowPrompt = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '8px',
  padding: '4px 12px',
  borderRadius: density.radiusCard,
  background: color.surfaceSubtle,
})
const terminalNodeSelected = css({
  borderColor: color.brand,
  boxShadow: `0 0 0 2px ${color.brandTint}`,
  '@media (forced-colors: active)': { outline: '2px solid Highlight', outlineOffset: '2px' },
})
const terminalBody = css({
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  minHeight: '40px',
  padding: '0 16px 0 8px',
  overflow: 'hidden',
  whiteSpace: 'nowrap',
})
const terminalGlyph = css({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  flex: '0 0 auto',
  width: '24px',
  height: '24px',
  borderRadius: density.radiusPill,
  background: color.brandTint,
})
const terminalTitle = css({ fontSize: typeScale.sm, fontWeight: 600, color: color.text })
const summaryPill = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  height: '20px',
  padding: '0 8px',
  borderRadius: density.radiusPill,
  background: color.surfaceSubtle,
  color: color.textSecondary,
  fontSize: typeScale.xxs,
  fontWeight: 600,
  fontVariantNumeric: 'tabular-nums',
  whiteSpace: 'nowrap',
  '@media (forced-colors: active)': { border: '1px solid CanvasText', background: 'none' },
})
const edgeWrap = css({
  display: 'flex',
  justifyContent: 'center',
  alignItems: 'center',
  height: '22px',
})
const stepTopBar = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '6px',
  minWidth: 0,
})
const stepBadgeGroup = css({
  display: 'flex',
  flexWrap: 'nowrap',
  alignItems: 'center',
  gap: '5px',
  minWidth: 0,
  '& > span': { minWidth: 0 },
})
const cardInlineActions = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  flexShrink: 0,
})
const cardInspectBtn = css({
  appearance: 'none',
  padding: '2px 4px',
  borderRadius: '4px',
  border: 'none',
  background: 'transparent',
  color: color.brand,
  fontSize: typeScale.xs,
  fontWeight: 600,
  whiteSpace: 'nowrap',
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:hover': { color: color.brandHover, textDecoration: 'underline' },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
  '@container (max-width: 300px)': { display: 'none' },
})
const cardActionBtn = css({
  appearance: 'none',
  order: 1,
  width: '24px',
  height: '24px',
  padding: 0,
  borderRadius: '6px',
  border: 'none',
  background: 'transparent',
  color: color.textSecondary,
  fontSize: typeScale.sm,
  fontWeight: 700,
  lineHeight: 1,
  textAlign: 'center',
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:hover, &[aria-expanded="true"]': { background: color.brandTint, color: color.brand },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
const cardMiniBtn = css({
  appearance: 'none',
  padding: '2px 6px',
  borderRadius: '4px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
  color: color.textSecondary,
  fontSize: typeScale.xxs,
  fontWeight: 600,
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:disabled': { opacity: 0.4, cursor: 'default' },
  '&:hover:not(:disabled)': { borderColor: color.brand, color: color.brand },
})
const stageCardMenuOpen = css({
  overflow: 'visible',
  zIndex: zIndex.dropdown,
})
const stageActionMenu = css({
  position: 'absolute',
  top: '100%',
  right: 0,
  display: 'grid',
  gap: '1px',
  minWidth: '180px',
  maxHeight: '260px',
  overflowY: 'auto',
  padding: '4px',
  borderRadius: '6px',
  border: `1px solid ${color.borderStrong}`,
  background: color.surface,
  boxShadow: elevation.sm,
  zIndex: zIndex.dropdown,
})
const stageActionMenuHeading = css({
  padding: '2px 5px',
  fontSize: typeScale.xxs,
  fontWeight: 700,
  color: color.textSecondary,
})
const stageActionMenuItem = css({
  appearance: 'none',
  padding: '3px 6px',
  borderRadius: '4px',
  border: 'none',
  background: 'transparent',
  color: color.text,
  fontSize: typeScale.xs,
  textAlign: 'left',
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:hover': { background: color.brandTint, color: color.brand },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
const dragGripPill = css({
  display: 'inline-flex',
  alignItems: 'center',
  padding: '2px 6px',
  borderRadius: '4px',
  border: `1px dashed ${color.borderStrong}`,
  background: color.surfaceSubtle,
  color: color.textSecondary,
  fontSize: typeScale.xxs,
  fontWeight: 600,
  letterSpacing: '0.02em',
  cursor: 'grab',
  userSelect: 'none',
  '&:active': { cursor: 'grabbing' },
})
const stepCardDraggable = css({
  cursor: 'grab',
  userSelect: 'none',
  '&:active': { cursor: 'grabbing' },
})
const cardMiniDangerBtn = css({
  color: color.danger,
  '&:hover': { borderColor: color.danger, background: color.dangerRow },
})
const stepCard = css({
  containerType: 'inline-size',
  boxSizing: 'border-box',
  textAlign: 'left',
  width: '100%',
  maxWidth: '100%',
  minWidth: 0,
  overflow: 'hidden',
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  alignContent: 'start',
  gap: '5px',
  padding: '8px 12px',
  borderRadius: '8px',
  border: `1px solid ${color.borderStrong}`,
  background: color.surface,
  boxShadow: elevation.xs,
  cursor: 'pointer',
  fontFamily: 'inherit',
  transition: 'border-color 120ms ease, box-shadow 120ms ease, opacity 120ms ease',
  '&:hover': { borderColor: color.brand },
  '&[data-dragging="true"]': {
    borderStyle: 'dashed',
    borderColor: color.brand,
    background: color.brandTint,
    boxShadow: 'none',
    '& > *': { opacity: 0.25 },
  },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '2px' },
})
const stepCardSelected = css({ borderColor: color.brand })
// The second border pixel comes out of the padding, so a match never shifts the card's content.
const stepCardSearchMatch = css({
  border: `2px solid ${color.brand}`,
  padding: '7px 11px',
  background: color.brandTint,
})
const stepCardTraced = css({ borderColor: color.success, boxShadow: `0 0 0 1px ${color.success}` })
const stepCardPaused = css({
  borderColor: color.brand,
  boxShadow: `0 0 0 2px color-mix(in srgb, ${color.brand} 25%, transparent)`,
})
const stepCardLineageHit = css({ borderColor: color.brand, background: color.brandTint })
const stepCardDimmed = css({ opacity: 0.42 })
const stepTitle = css({
  whiteSpace: 'nowrap',
  ...truncate,
  fontSize: typeScale.sm,
  fontWeight: 600,
  color: color.text,
})
const stepDesc = css({
  display: '-webkit-box',
  WebkitBoxOrient: 'vertical',
  WebkitLineClamp: 2,
  overflow: 'hidden',
  overflowWrap: 'anywhere',
  fontSize: typeScale.xs,
  color: color.textSecondary,
  lineHeight: 1.35,
})
const sampleDescCell = css({ gridArea: '2 / 1' })
const sampleMetaCell = css({ gridArea: '1 / 1', minWidth: 0 })
const stepMetaRow = css({ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: '4px' })
const codeChip = css({
  ...truncate,
  flex: '0 1 auto',
  whiteSpace: 'nowrap',
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
  padding: '1px 6px',
  borderRadius: '4px',
  background: color.surfaceSubtle,
  color: color.textSecondary,
})
const metaMuted = css({ fontSize: typeScale.xs, color: color.textSecondary })
const readOnlyMark = css({
  ...truncate,
  fontSize: typeScale.xxs,
  fontWeight: 600,
  color: color.textSecondary,
})
const branchLabel = css({
  display: 'flex',
  alignItems: 'center',
  paddingLeft: '6px',
  boxSizing: 'border-box',
  fontSize: typeScale.xxs,
  fontWeight: 600,
})
const branchPill = css({
  padding: '0 7px',
  lineHeight: '14px',
  borderRadius: density.radiusPill,
  border: '1px solid currentColor',
  background: color.surface,
  whiteSpace: 'nowrap',
  '&[data-lane-empty]': {
    borderStyle: 'dashed',
    background: 'transparent',
    opacity: 0.8,
  },
})
const laneDropHint = css({
  display: 'none',
  ...truncate,
  marginLeft: '6px',
  color: color.textSecondary,
  whiteSpace: 'nowrap',
  '[data-flow-dragging="true"] [data-lane-empty] + &': { display: 'block' },
})
const stageContent = css({
  display: 'grid',
  justifyItems: 'center',
  width: '100%',
  transformOrigin: 'top center',
})
const stageWorld = css({
  position: 'relative',
  margin: '0 auto',
  '&[data-flow-dragging="true"] [data-flow-insert-slot="true"]': {
    opacity: 0,
    visibility: 'hidden',
    pointerEvents: 'none',
  },
  // The floating drag card must not hide which lane it is over.
  '&[data-flow-dragging="true"] [data-lane-label]': { zIndex: zIndex.popover + 1 },
})
const shown = { opacity: 1, maxWidth: 'none' } as const
const stageCardLayout = css({
  '& div': { flexWrap: 'nowrap', minWidth: 0, overflow: 'hidden' },
  '& span, & code': { whiteSpace: 'nowrap' },
  '& [data-step-desc]': { whiteSpace: 'normal' },
  // A hidden control holds no room, so the badges beside it keep their full labels until it shows.
  '& [data-reveal-on-active]': { opacity: 0, maxWidth: 0, overflow: 'hidden' },
  '&:hover [data-reveal-on-active], &:focus-within [data-reveal-on-active]': shown,
  '&[data-selected] [data-reveal-on-active]': shown,
  '@media (hover: none)': { '& [data-reveal-on-active]': shown },
})
const emptyFlow = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '12px',
})
const stageTerminalStart = css({
  display: 'flex',
  alignItems: 'flex-end',
  justifyContent: 'center',
})
const stageTerminalEnd = css({
  display: 'flex',
  alignItems: 'flex-start',
  justifyContent: 'center',
})
const edgeInteractiveWrap = css({
  position: 'relative',
  display: 'grid',
  justifyItems: 'center',
  gap: '4px',
  width: '100%',
  padding: '1px 0',
  borderRadius: '6px',
})
const edgePlusBtn = css({
  position: 'relative',
  appearance: 'none',
  width: '18px',
  height: '18px',
  borderRadius: '999px',
  border: `1px solid ${color.borderStrong}`,
  background: color.surface,
  color: color.textSecondary,
  fontSize: typeScale.xs,
  lineHeight: 1,
  fontWeight: 700,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
  fontFamily: 'inherit',
  opacity: 0.72,
  '&::before': { content: '""', position: 'absolute', inset: '-4px' },
  '&:hover': {
    opacity: 1,
    borderColor: color.brand,
    color: color.brand,
    background: color.brandTint,
  },
  '&:focus-visible': { opacity: 1, outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
const edgePlusActive = css({
  opacity: 1,
  borderColor: color.brand,
  background: color.brand,
  color: color.surface,
  '&:hover': { borderColor: color.brand, background: color.brand, color: color.surface },
})
