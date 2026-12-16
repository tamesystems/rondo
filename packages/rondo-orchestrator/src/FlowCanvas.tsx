import { css, on, ref, type Handle, type RemixNode } from 'remix/component'

import {
  Button,
  color,
  createDomSampler,
  d,
  elevation,
  font,
  Icon,
  requestRender,
  SegmentedControl,
  startDeclarativeDrag,
  StatusBadge,
  ToggleButton,
  type Candidate,
  type IconName,
  type Tone,
  typeScale,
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
  buildFlowTree,
  declareMoves,
  type FlowTreeBranch,
  type FlowTreeRow,
  type Lane,
  type Slot,
} from './flow-tree.ts'
import { arrangementForWidth, layoutFlow, type LayoutResult, type NodeBox } from './flow-layout.ts'

type FlowTree = ReturnType<typeof buildFlowTree>
import type { StepIndex, StepKey } from './step-index.ts'

export type { FlowStepTiming }

export interface FlowCanvasProps {
  readonly doc: OrchestrationDocument
  readonly analysis: OrchestrationGraphAnalysis
  readonly selection?: CanvasSelection | undefined
  readonly stepIndex?: StepIndex | undefined
  readonly activeTraceStepIds?: ReadonlySet<string> | undefined
  readonly stepTimings?: ReadonlyMap<string, FlowStepTiming> | undefined
  readonly highlightedVariable?: string | undefined
  readonly breakpoints?: ReadonlySet<string> | undefined
  readonly pausedStepId?: string | undefined
  readonly showEditControls?: boolean | undefined
  readonly showDebugControls?: boolean | undefined
  readonly captureDocumentTicket?: (() => WorkbenchAsyncTicket) | undefined
  readonly dispatch?: ((command: CanvasCommand) => void) | undefined
  readonly onSelectVariable?: ((variableName: string | undefined) => void) | undefined
  readonly onClearDryRunTrace?: (() => void) | undefined
  readonly onOpenStepUdo?: ((step: OrchestrationStepNode) => void) | undefined
  readonly onToggleBreakpoint?: ((stepId: string) => void) | undefined
  readonly workObserver?: CanvasWorkObserver | undefined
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
      ? 'Sub-Orchestration'
      : rawName.replaceAll(/([a-z])([A-Z])/g, '$1 $2')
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

interface CanvasInteractionState {
  openInsertKey?: string | undefined
  previewDoc?: OrchestrationDocument | undefined
  activeDragKey?: string | undefined
  stageHostEl?: HTMLElement | undefined
  stageScrollEl?: HTMLElement | undefined
  stageWidth?: number | undefined
  cardHeight?: number | undefined
  ownerSignal?: AbortSignal | undefined
  traceRibbonOpen: boolean
  zoom: 85 | 100 | 115
}

const DEFAULT_CARD_HEIGHT = 56

const QUICK_INSERT_TYPES: readonly {
  readonly type: OrchestrationStepType
  readonly label: string
}[] = [
  { type: 'DataRequest', label: 'Data' },
  { type: 'FormRequest', label: 'Form' },
  { type: 'Rule', label: 'Rule' },
  { type: 'LogicExtension', label: 'Logic Ext' },
  { type: 'Custom', label: 'Groovy' },
  { type: 'Connector', label: 'Connector' },
  { type: 'Notification', label: 'Notify' },
  { type: 'Report', label: 'Report' },
  { type: 'Message', label: 'Message' },
  { type: 'Orchestration', label: 'Sub-Orch' },
  { type: 'Pause', label: 'Pause' },
]

function slotKeyFor(target: StepBranchTarget, index: number): string {
  return target.kind === 'root' ? `root:${index}` : `${target.ruleStepId}:${target.branch}:${index}`
}

interface StepRenderContext {
  readonly selection: CanvasSelection
  readonly selectedStepKey: StepKey | undefined
  readonly keyOf: (step: OrchestrationStepNode) => StepKey | undefined
  readonly activeTraceStepIds?: ReadonlySet<string> | undefined
  readonly stepTimings?: ReadonlyMap<string, FlowStepTiming> | undefined
  readonly highlightedVariable?: string | undefined
  readonly highlightedConsumersByStep: ReadonlyMap<string, readonly VariableConsumerRef[]>
  readonly breakpoints?: ReadonlySet<string> | undefined
  readonly pausedStepId?: string | undefined
  readonly showEditControls: boolean
  readonly showDebugControls: boolean
  readonly ui: CanvasInteractionState
  readonly renderStats: { cards: number }
  readonly onRender: () => void
  readonly select: (selection: CanvasSelection) => void
  readonly dispatchAction?: ((action: CanvasCommandAction) => void) | undefined
  readonly onOpenStepUdo?: ((step: OrchestrationStepNode) => void) | undefined
  readonly onToggleBreakpoint?: ((stepId: string) => void) | undefined
  readonly onBeginStepDrag?:
    | ((stepId: string, stepKey: StepKey, event: PointerEvent, sourceEl: HTMLElement) => void)
    | undefined
}

function renderFlowEdge(
  traced: boolean,
  target: StepBranchTarget,
  index: number,
  lane: Lane | undefined,
  beforeKey: StepKey | null,
  canInsert: boolean,
  ctx: StepRenderContext,
  showConnector = true,
): RemixNode {
  const stroke = traced ? color.success : color.borderStrong
  const key = slotKeyFor(target, index)
  const isPickerOpen = ctx.ui.openInsertKey === key
  const insertAction =
    ctx.dispatchAction !== undefined && lane !== undefined && canInsert
      ? (stepKind: OrchestrationStepType) => {
          ctx.dispatchAction?.({
            kind: 'insert',
            at: { lane, before: beforeKey },
            stepKind,
          })
        }
      : undefined
  return (
    <div mix={edgeInteractiveWrap}>
      <div mix={edgeWrap}>
        {showConnector ? (
          <svg width="16" height="22" viewBox="0 0 16 22" fill="none" aria-hidden="true">
            <line x1="8" y1="0" x2="8" y2="15" stroke={stroke} strokeWidth="1.5" />
            <path
              d="M4.5 13.5L8 18.5L11.5 13.5"
              stroke={stroke}
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        ) : null}
        {insertAction ? (
          <button
            type="button"
            aria-label={`Insert step at ${key}`}
            aria-expanded={isPickerOpen}
            title="Insert step here"
            mix={[
              isPickerOpen ? edgePlusActive : edgePlusBtn,
              on('click', (ev) => {
                ev.stopPropagation()
                ctx.ui.openInsertKey = isPickerOpen ? undefined : key
                ctx.onRender()
              }),
            ]}
          >
            +
          </button>
        ) : null}
      </div>
      {isPickerOpen && insertAction ? (
        <div mix={inlineInsertBar} role="group" aria-label="Choose step type to insert">
          {QUICK_INSERT_TYPES.map((item) => (
            <button
              key={item.type}
              type="button"
              mix={[
                inlineInsertOption,
                on('click', (ev) => {
                  ev.stopPropagation()
                  ctx.ui.openInsertKey = undefined
                  insertAction(item.type)
                  ctx.onRender()
                }),
              ]}
            >
              + {item.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}

function renderRuleForkSvg(): RemixNode {
  return (
    <div mix={forkWrap} aria-hidden="true">
      <svg width="100%" height="22" viewBox="0 0 400 22" preserveAspectRatio="none" fill="none">
        <line
          x1="200"
          y1="0"
          x2="200"
          y2="10"
          stroke={color.borderStrong}
          strokeWidth="1.5"
          vectorEffect="non-scaling-stroke"
        />
        <line
          x1="100"
          y1="10"
          x2="300"
          y2="10"
          stroke={color.borderStrong}
          strokeWidth="1.5"
          vectorEffect="non-scaling-stroke"
        />
        <line
          x1="100"
          y1="10"
          x2="100"
          y2="22"
          stroke={color.success}
          strokeWidth="1.5"
          vectorEffect="non-scaling-stroke"
        />
        <line
          x1="300"
          y1="10"
          x2="300"
          y2="22"
          stroke={color.warning}
          strokeWidth="1.5"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
    </div>
  )
}

function downMoveBefore(
  keys: readonly (StepKey | undefined)[],
  index: number,
): StepKey | null | undefined {
  if (index + 1 >= keys.length) {
    return undefined
  }
  if (index + 2 >= keys.length) {
    return null
  }
  return keys[index + 2]
}

function renderStepEditButtons(
  step: OrchestrationStepNode,
  index: number,
  keys: readonly (StepKey | undefined)[],
  lane: Lane | undefined,
  key: StepKey | undefined,
  ctx: StepRenderContext,
): RemixNode {
  if (!ctx.showEditControls) {
    return null
  }
  const total = keys.length
  const upBefore = index > 0 ? keys[index - 1] : undefined
  const downBefore = downMoveBefore(keys, index)
  const canMove = ctx.dispatchAction !== undefined && lane !== undefined && key !== undefined
  return (
    <>
      {ctx.onBeginStepDrag ? (
        <span mix={dragGripPill} title="Drag step to reorder" aria-hidden="true">
          ⋮⋮ Drag
        </span>
      ) : null}
      {canMove ? (
        <>
          <button
            type="button"
            disabled={index === 0 || upBefore === undefined}
            aria-label={`Move ${step.name} up`}
            mix={[
              cardMiniBtn,
              on('click', (ev) => {
                ev.stopPropagation()
                if (key !== undefined && lane !== undefined && upBefore !== undefined) {
                  ctx.dispatchAction?.({
                    kind: 'move',
                    key,
                    to: { lane, before: upBefore },
                  })
                }
              }),
            ]}
          >
            ↑
          </button>
          <button
            type="button"
            disabled={index >= total - 1 || downBefore === undefined}
            aria-label={`Move ${step.name} down`}
            mix={[
              cardMiniBtn,
              on('click', (ev) => {
                ev.stopPropagation()
                if (key !== undefined && lane !== undefined && downBefore !== undefined) {
                  ctx.dispatchAction?.({
                    kind: 'move',
                    key,
                    to: { lane, before: downBefore },
                  })
                }
              }),
            ]}
          >
            ↓
          </button>
        </>
      ) : null}
      {ctx.dispatchAction !== undefined && key !== undefined ? (
        <button
          type="button"
          aria-label={`Delete ${step.name}`}
          mix={[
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
      stopPropagation
      pressed={hasBp}
      onToggle={() => ctx.onToggleBreakpoint?.(stepId)}
    >
      {hasBp ? '● BP' : '○ BP'}
    </ToggleButton>
  )
}

function renderStepInlineControls(
  step: OrchestrationStepNode,
  index: number,
  keys: readonly (StepKey | undefined)[],
  lane: Lane | undefined,
  key: StepKey | undefined,
  ctx: StepRenderContext,
): RemixNode {
  const debugNode = renderStepDebugButton(key, ctx)
  const showOpen = ctx.onOpenStepUdo !== undefined && Boolean(step.udoName) && !ctx.showEditControls
  if (debugNode === null && !ctx.showEditControls && !showOpen) {
    return null
  }
  return (
    <div mix={cardInlineActions}>
      {debugNode}
      {renderStepEditButtons(step, index, keys, lane, key, ctx)}
      {showOpen ? (
        <button
          type="button"
          mix={[
            cardInspectBtn,
            on('click', (ev) => {
              ev.stopPropagation()
              ctx.onOpenStepUdo?.(step)
            }),
          ]}
        >
          Open UDO →
        </button>
      ) : null}
    </div>
  )
}

function renderRuleMergeSvg(): RemixNode {
  return (
    <div mix={forkWrap} aria-hidden="true">
      <svg width="100%" height="20" viewBox="0 0 400 20" preserveAspectRatio="none" fill="none">
        <line
          x1="100"
          y1="0"
          x2="100"
          y2="10"
          stroke={color.success}
          strokeWidth="1.5"
          vectorEffect="non-scaling-stroke"
        />
        <line
          x1="300"
          y1="0"
          x2="300"
          y2="10"
          stroke={color.warning}
          strokeWidth="1.5"
          vectorEffect="non-scaling-stroke"
        />
        <line
          x1="100"
          y1="10"
          x2="300"
          y2="10"
          stroke={color.borderStrong}
          strokeWidth="1.5"
          vectorEffect="non-scaling-stroke"
        />
        <line
          x1="200"
          y1="10"
          x2="200"
          y2="20"
          stroke={color.borderStrong}
          strokeWidth="1.5"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
    </div>
  )
}

function renderRuleBranches(
  step: OrchestrationStepNode,
  ruleKey: StepKey | undefined,
  ctx: StepRenderContext,
): RemixNode {
  if (step.type !== 'Rule') {
    return null
  }
  const trueLane: Lane | undefined =
    ruleKey === undefined ? undefined : { kind: 'branch', parent: ruleKey, arm: 'true' }
  const falseLane: Lane | undefined =
    ruleKey === undefined ? undefined : { kind: 'branch', parent: ruleKey, arm: 'false' }
  const canAdd = ctx.showEditControls && ctx.dispatchAction !== undefined && ruleKey !== undefined
  return (
    <div mix={branchSection}>
      {renderRuleForkSvg()}
      <div mix={branchGrid}>
        <div mix={[branchLane, branchTrue]}>
          <div mix={branchHeaderRow}>
            <div mix={branchLabelTrue}>TRUE ({step.trueActions.length})</div>
            {canAdd && trueLane !== undefined ? (
              <Button
                size="sm"
                variant="ghost"
                onPress={() =>
                  ctx.dispatchAction?.({
                    kind: 'insert',
                    at: { lane: trueLane, before: null },
                    stepKind: 'FormRequest',
                  })
                }
              >
                + Step
              </Button>
            ) : null}
          </div>
          {step.trueActions.length === 0 ? (
            <div mix={emptyBranch}>Pass through</div>
          ) : (
            renderStepSequence(
              step.trueActions,
              { kind: 'ruleBranch', ruleStepId: step.id, branch: 'true' },
              trueLane,
              ctx,
            )
          )}
        </div>
        <div mix={[branchLane, branchFalse]}>
          <div mix={branchHeaderRow}>
            <div mix={branchLabelFalse}>FALSE ({step.falseActions.length})</div>
            {canAdd && falseLane !== undefined ? (
              <Button
                size="sm"
                variant="ghost"
                onPress={() =>
                  ctx.dispatchAction?.({
                    kind: 'insert',
                    at: { lane: falseLane, before: null },
                    stepKind: 'Notification',
                  })
                }
              >
                + Step
              </Button>
            ) : null}
          </div>
          {step.falseActions.length === 0 ? (
            <div mix={emptyBranch}>Pass through</div>
          ) : (
            renderStepSequence(
              step.falseActions,
              { kind: 'ruleBranch', ruleStepId: step.id, branch: 'false' },
              falseLane,
              ctx,
            )
          )}
        </div>
      </div>
      {renderRuleMergeSvg()}
    </div>
  )
}

function timingToneFor(timing: FlowStepTiming): Tone {
  if (timing.status === 'error') {
    return 'danger'
  }
  return timing.bottleneck ? 'warning' : 'success'
}

function renderTimingBadge(timing: FlowStepTiming | undefined): RemixNode {
  if (!timing) {
    return null
  }
  const label = timing.bottleneck ? `${timing.durationMs}ms · Slow` : `${timing.durationMs}ms`
  return (
    <StatusBadge
      tone={timingToneFor(timing)}
      icon={timing.status === 'error' ? 'xCircle' : 'clock'}
      label={label}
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
  return (
    <div mix={stepBadgeGroup}>
      <StatusBadge tone={badge.tone} icon={badge.icon} label={badge.label} />
      {isPaused ? <StatusBadge tone="info" icon="play" label="Paused Here" /> : null}
      {step.iterateOver ? (
        <StatusBadge tone="info" icon="rotate" label={`Iterate: ${step.iterateOver}`} />
      ) : null}
      {(step.retryCount ?? 0) > 0 ? (
        <StatusBadge tone="warning" icon="rotate" label={`Retry ×${step.retryCount}`} />
      ) : null}
      {step.errorHandler ? (
        <StatusBadge tone="danger" icon="alert" label={`On Error → ${step.errorHandler}`} />
      ) : null}
      {step.continueOnError ? (
        <StatusBadge tone="warning" icon="alert" label="Continue on Error" />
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
  readonly isDragging: boolean
}) {
  return [
    stepCard,
    ...(flags.isSelected ? [stepCardSelected] : []),
    ...(flags.isTraced ? [stepCardTraced] : []),
    ...(flags.isPaused ? [stepCardPaused] : []),
    ...(flags.isLineageHit ? [stepCardLineageHit] : []),
    ...(flags.isDimmedByLineage ? [stepCardDimmed] : []),
    ...(flags.isDragging ? [stepCardDragging] : []),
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

function renderStepCard(
  step: OrchestrationStepNode,
  index: number,
  keys: readonly (StepKey | undefined)[],
  lane: Lane | undefined,
  key: StepKey | undefined,
  ctx: StepRenderContext,
): RemixNode {
  ctx.renderStats.cards += 1
  const isSelected = key !== undefined && ctx.selectedStepKey === key
  const isTraced = ctx.activeTraceStepIds?.has(step.id) === true
  const isPaused = key !== undefined && ctx.pausedStepId === key
  const isDragging = ctx.ui.activeDragKey === step.id
  const timing = ctx.stepTimings?.get(step.id)
  const lineageRefs = ctx.highlightedConsumersByStep.get(step.id) ?? []
  const isLineageHit = lineageRefs.length > 0
  const isDimmedByLineage = ctx.highlightedVariable !== undefined && !isLineageHit
  const selectStep = () => {
    if (key !== undefined) {
      ctx.select(selectCanvasStep(key))
    }
  }
  return (
    <div key={step.id} mix={stepWrapper}>
      <article
        data-step-id={step.id}
        data-drag-id={step.id}
        data-dragging={isDragging ? 'true' : undefined}
        aria-label={step.name}
        mix={[
          ...stepCardMixStyles({
            isSelected,
            isTraced,
            isPaused,
            isLineageHit,
            isDimmedByLineage,
            isDragging,
          }),
          ...(ctx.onBeginStepDrag ? [stepCardDraggable] : []),
          on('pointerdown', (ev) => {
            if (!ctx.onBeginStepDrag || key === undefined || isDragBlockingChild(ev.target)) {
              return
            }
            ctx.onBeginStepDrag(step.id, key, ev, ev.currentTarget)
          }),
          on('click', (ev) => {
            if (!isInteractiveChild(ev.target)) {
              selectStep()
            }
          }),
        ]}
      >
        <div mix={stepTopBar}>
          {renderStepBadges(step, isPaused, isTraced, timing, lineageRefs)}
          {renderStepInlineControls(step, index, keys, lane, key, ctx)}
        </div>
        <ToggleButton
          variant="card"
          dataDragBody
          draggable={ctx.onBeginStepDrag !== undefined}
          pressed={isSelected}
          onToggle={selectStep}
        >
          <span mix={stepTitle}>{step.name}</span>
          {step.description ? <span mix={stepDesc}>{step.description}</span> : null}
        </ToggleButton>
        <div mix={stepMetaRow}>
          {step.udoName ? <code mix={codeChip}>{step.udoName}</code> : <span />}
          <span mix={metaMuted}>
            {step.transformations.length} mapping{step.transformations.length === 1 ? '' : 's'}
          </span>
        </div>
      </article>
      {renderRuleBranches(step, key, ctx)}
    </div>
  )
}

function renderStepSequence(
  steps: readonly OrchestrationStepNode[],
  target: StepBranchTarget,
  lane: Lane | undefined,
  ctx: StepRenderContext,
): RemixNode {
  const keys = steps.map((step) => ctx.keyOf(step))
  return (
    <div mix={sequenceCol}>
      {steps.map((step, idx) => (
        <div key={step.id} mix={sequenceItem}>
          {idx > 0
            ? renderFlowEdge(
                ctx.activeTraceStepIds?.has(step.id) === true,
                target,
                idx,
                lane,
                keys[idx] ?? null,
                keys[idx] !== undefined,
                ctx,
              )
            : null}
          {renderStepCard(step, idx, keys, lane, keys[idx], ctx)}
        </div>
      ))}
    </div>
  )
}

function buildLineageLookup(
  doc: OrchestrationDocument,
  highlightedVariable: string | undefined,
): ReadonlyMap<string, readonly VariableConsumerRef[]> {
  if (!highlightedVariable) {
    return new Map()
  }
  const lineage = traceVariableLineage(doc)
  const entry = lineage.find((item) => item.variableName === highlightedVariable)
  if (!entry) {
    return new Map()
  }
  const byStep = new Map<string, VariableConsumerRef[]>()
  for (const ref of entry.consumers) {
    const list = byStep.get(ref.stepId) ?? []
    list.push(ref)
    byStep.set(ref.stepId, list)
  }
  return byStep
}

function renderVariableLineageRibbon(
  doc: OrchestrationDocument,
  highlightedVariable: string | undefined,
  expanded: boolean,
  onSelectVariable?: (variableName: string | undefined) => void,
): RemixNode {
  if (doc.inputs.length === 0 || (!expanded && highlightedVariable === undefined)) {
    return null
  }
  const lineage = traceVariableLineage(doc)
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

function renderAnalysisStrip(options: {
  readonly inputCount: number
  readonly traceRibbonOpen: boolean
  readonly onToggleTraceRibbon: () => void
  readonly analysis: OrchestrationGraphAnalysis
  readonly highlightedVariable: string | undefined
  readonly hasDryRunTrace: boolean
  readonly zoom: 85 | 100 | 115
  readonly onChangeZoom: (next: 85 | 100 | 115) => void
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
      <div mix={analysisLeft}>
        {!analysis.isAcyclic ? (
          <StatusBadge tone="danger" icon="xCircle" label={`${analysis.cycleCount} Cycle(s)`} />
        ) : null}
        <span
          mix={statChip}
          title={
            analysis.executionScenarioCount.kind === 'exact'
              ? `Steps: ${analysis.graph.nodes.length} · Edges: ${analysis.graph.edges.length} · Possible paths: ${formatScenarioTotal(analysis.executionScenarioCount.total)}`
              : `Steps: ${analysis.graph.nodes.length} · Edges: ${analysis.graph.edges.length} · Loops not counted`
          }
        >
          <strong>{analysis.graph.nodes.length}</strong> steps ·{' '}
          {analysis.executionScenarioCount.kind === 'exact' ? (
            <>
              <strong>{formatScenarioTotal(analysis.executionScenarioCount.total)}</strong> paths
            </>
          ) : (
            <>loops not counted</>
          )}
        </span>
        {analysis.unreachableStepIds.length > 0 ? (
          <StatusBadge
            tone="warning"
            icon="alert"
            label={`${analysis.unreachableStepIds.length} Unreachable Step(s)`}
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
      </div>
      <div mix={analysisRight}>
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
      </div>
    </div>
  )
}

function renderCompleteTerminal(doc: OrchestrationDocument, ctx: StepRenderContext): RemixNode {
  const effectiveOutputs = extractEffectiveOrchestrationOutputs(doc)
  const names = effectiveOutputs
    .slice(0, 3)
    .map((o) => o.name)
    .join(', ')
  const extra = effectiveOutputs.length > 3 ? ` +${effectiveOutputs.length - 3}` : ''
  const selected = ctx.selection.kind === 'end'
  return (
    <button
      type="button"
      aria-current={selected ? 'true' : undefined}
      mix={[
        terminalNode,
        ...(selected ? [terminalNodeSelected] : []),
        on('click', () => ctx.select(CANVAS_SELECTION_END)),
      ]}
    >
      <Icon name="check" size={13} color={color.success} />
      <strong>Complete</strong>
      <span mix={metaMuted}>
        {effectiveOutputs.length} output{effectiveOutputs.length === 1 ? '' : 's'}
      </span>
      {effectiveOutputs.length > 0 ? (
        <span mix={outputSummary}>
          {names}
          {extra}
        </span>
      ) : null}
    </button>
  )
}

interface StageCardMeta {
  readonly lane: Lane
  readonly laneKeys: readonly StepKey[]
  readonly index: number
}

function flowTreeFromDocument(
  doc: OrchestrationDocument,
  keyOf: (step: OrchestrationStepNode) => StepKey | undefined,
): FlowTree {
  const rootField: FlowTree['rootField'] = Array.isArray(doc.rawSnapshot['orchestrationSteps'])
    ? 'orchestrationSteps'
    : 'steps'
  const branchFrom = (steps: readonly OrchestrationStepNode[]): FlowTreeBranch => {
    const rows = steps.flatMap((step) => {
      const key = keyOf(step)
      return key === undefined ? [] : [rowFrom(step, key)]
    })
    return { state: rows.length > 0 ? 'list' : 'absent', rows }
  }
  const rowFrom = (step: OrchestrationStepNode, key: StepKey): FlowTreeRow => ({
    key,
    name: step.name,
    isRule: step.type === 'Rule',
    trueBranch: branchFrom(step.trueActions),
    falseBranch: branchFrom(step.falseActions),
  })
  return { rootField, rows: branchFrom(doc.steps).rows }
}

function buildStageTreeInfo(tree: FlowTree) {
  const meta = new Map<StepKey, StageCardMeta>()
  const rowsByKey = new Map<StepKey, FlowTreeRow>()
  const visit = (rows: readonly FlowTreeRow[], lane: Lane): void => {
    const laneKeys = rows.map((row) => row.key)
    for (const [index, row] of rows.entries()) {
      meta.set(row.key, { lane, laneKeys, index })
      rowsByKey.set(row.key, row)
      visit(row.trueBranch.rows, { kind: 'branch', parent: row.key, arm: 'true' })
      visit(row.falseBranch.rows, { kind: 'branch', parent: row.key, arm: 'false' })
    }
  }
  visit(tree.rows, { kind: 'root' })
  return { meta, rowsByKey }
}

function stageRefKey(ref: NodeBox['ref']): string {
  return ref.kind === 'step' ? ref.key : ref.kind
}

function stageBoxStyle(box: NodeBox) {
  return {
    position: 'absolute' as const,
    left: `${box.x}px`,
    top: `${box.y}px`,
    width: `${box.width}px`,
    height: `${box.height}px`,
  }
}

function renderStageStepCard(
  step: OrchestrationStepNode,
  key: StepKey,
  box: NodeBox,
  meta: StageCardMeta,
  ctx: StepRenderContext,
): RemixNode {
  ctx.renderStats.cards += 1
  const isSelected = ctx.selectedStepKey === key
  const isTraced = ctx.activeTraceStepIds?.has(step.id) === true
  const isPaused = ctx.pausedStepId === step.id
  const isDragging = ctx.ui.activeDragKey === step.id
  const timing = ctx.stepTimings?.get(step.id)
  const lineageRefs = ctx.highlightedConsumersByStep.get(step.id) ?? []
  const isLineageHit = lineageRefs.length > 0
  const isDimmedByLineage = ctx.highlightedVariable !== undefined && !isLineageHit
  const dragEnabled = ctx.onBeginStepDrag !== undefined
  const selectStep = (): void => ctx.select(selectCanvasStep(key))
  return (
    <article
      key={key}
      data-step-id={step.id}
      data-step-key={key}
      data-drag-id={step.id}
      aria-label={step.name}
      style={stageBoxStyle(box)}
      mix={[
        stageCardLayout,
        ...stepCardMixStyles({
          isSelected,
          isTraced,
          isPaused,
          isLineageHit,
          isDimmedByLineage,
          isDragging,
        }),
        ...(dragEnabled ? [stepCardDraggable] : []),
        on('pointerdown', (ev) => {
          if (!ctx.onBeginStepDrag || isDragBlockingChild(ev.target)) {
            return
          }
          ctx.onBeginStepDrag(step.id, key, ev, ev.currentTarget)
        }),
        on('click', (ev) => {
          if (!isInteractiveChild(ev.target)) {
            selectStep()
          }
        }),
      ]}
    >
      <div mix={stepTopBar}>
        {renderStepBadges(step, isPaused, isTraced, timing, lineageRefs)}
        {renderStepInlineControls(step, meta.index, meta.laneKeys, meta.lane, key, ctx)}
      </div>
      <ToggleButton
        variant="card"
        dataDragBody
        draggable={dragEnabled}
        pressed={isSelected}
        onToggle={selectStep}
      >
        <span mix={stepTitle}>{step.name}</span>
        {step.description ? <span mix={stepDesc}>{step.description}</span> : null}
      </ToggleButton>
      <div mix={stepMetaRow}>
        {step.udoName ? <code mix={codeChip}>{step.udoName}</code> : <span />}
        <span mix={metaMuted}>
          {step.transformations.length} mapping{step.transformations.length === 1 ? '' : 's'}
        </span>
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
  const selected = ctx.selection.kind === 'start'
  return (
    <div key={kind} data-node={kind} style={stageBoxStyle(box)} mix={stageTerminalBox}>
      {kind === 'end' ? (
        renderCompleteTerminal(doc, ctx)
      ) : (
        <button
          type="button"
          aria-current={selected ? 'true' : undefined}
          mix={[
            terminalNode,
            ...(selected ? [terminalNodeSelected] : []),
            on('click', () => ctx.select(CANVAS_SELECTION_START)),
          ]}
        >
          <Icon name="play" size={13} color={color.brand} />
          <strong>Start</strong>
          <span mix={metaMuted}>
            {doc.inputs.length} input{doc.inputs.length === 1 ? '' : 's'}
          </span>
        </button>
      )}
    </div>
  )
}

function renderStageLaneLabel(
  laneBox: LayoutResult['lanes'][number],
  rowsByKey: ReturnType<typeof buildStageTreeInfo>['rowsByKey'],
): RemixNode {
  if (laneBox.lane.kind !== 'branch') {
    return null
  }
  const { parent, arm } = laneBox.lane
  const branch =
    arm === 'true' ? rowsByKey.get(parent)?.trueBranch : rowsByKey.get(parent)?.falseBranch
  return (
    <span
      key={`lane:${parent}:${arm}`}
      data-lane-label={arm}
      style={{ position: 'absolute', left: `${laneBox.x + 6}px`, top: `${laneBox.y + 4}px` }}
      mix={arm === 'true' ? branchLabelTrue : branchLabelFalse}
    >
      {`${arm === 'true' ? 'TRUE' : 'FALSE'} (${branch?.rows.length ?? 0})`}
    </span>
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
  const startBox = boxesByRef.get('start')
  const endBox = boxesByRef.get('end')
  const centerX = (startBox?.width ?? 220) / 2
  const slots = [
    ...tree.rows.map((row, index) => ({
      key: `root:${index}`,
      before: row.key as StepKey | null,
      box: boxesByRef.get(row.key),
    })),
    { key: `root:${tree.rows.length}`, before: null as StepKey | null, box: endBox },
  ]
  return slots.map((slot) => {
    const y = Math.max(0, (slot.box?.y ?? 0) - 14)
    return (
      <div key={slot.key} style={{ position: 'absolute', left: `${centerX - 9}px`, top: `${y}px` }}>
        {renderFlowEdge(
          false,
          { kind: 'root' },
          Number(slot.key.slice('root:'.length)),
          { kind: 'root' },
          slot.before,
          true,
          ctx,
          false,
        )}
      </div>
    )
  })
}

function measureSampleCard(node: HTMLDivElement, ctx: StepRenderContext): void {
  const height = ctx.ui.cardHeight === undefined ? node.getBoundingClientRect().height : 0
  if (height > 0) {
    ctx.ui.cardHeight = height
    ctx.onRender()
  }
}

function renderFlowStage(
  doc: OrchestrationDocument,
  layout: LayoutResult,
  tree: FlowTree,
  ctx: StepRenderContext,
): RemixNode {
  const treeInfo = buildStageTreeInfo(tree)
  const boxesByRef = new Map(layout.boxes.map((box) => [stageRefKey(box.ref), box]))
  const nodesByKey = buildKeyedStepNodes(doc, ctx.keyOf)
  const sample = (
    <div
      data-flow-card-sample="true"
      aria-hidden="true"
      style={{ position: 'absolute', left: -10000, width: 220, visibility: 'hidden' }}
      mix={[stageCardLayout, stepCard, ref((node: HTMLDivElement) => measureSampleCard(node, ctx))]}
    >
      <StatusBadge tone="neutral" icon="list" label="Step" />
      <ToggleButton variant="card" pressed={false} onToggle={() => undefined}>
        <span mix={stepTitle}>Sample step title</span>
        <span mix={stepDesc}>Sample description</span>
      </ToggleButton>
      <div mix={stepMetaRow}>
        <code mix={codeChip}>UDO_SAMPLE</code>
        <span mix={metaMuted}>0 mappings</span>
      </div>
    </div>
  )
  return (
    <>
      {sample}
      <div
        data-flow-stage-world="true"
        style={{ width: `${layout.size.width}px`, height: `${layout.size.height}px` }}
        mix={stageWorld}
      >
        <svg
          aria-hidden="true"
          width={layout.size.width}
          height={layout.size.height}
          viewBox={`0 0 ${layout.size.width} ${layout.size.height}`}
          style={{ position: 'absolute', inset: '0', overflow: 'visible', pointerEvents: 'none' }}
        >
          {layout.edges.map((edge, index) => (
            <polyline
              key={index}
              points={edge.points.map((point) => `${point.x},${point.y}`).join(' ')}
              fill="none"
              stroke={color.borderStrong}
              stroke-width="1.5"
              vector-effect="non-scaling-stroke"
            />
          ))}
        </svg>
        {layout.lanes.map((laneBox) => renderStageLaneLabel(laneBox, treeInfo.rowsByKey))}
        {renderStageInsertSlots(tree, boxesByRef, ctx)}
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
      </div>
    </>
  )
}

function zoomStyleFor(zoom: 85 | 100 | 115) {
  if (zoom === 85) {
    return stageZoom85
  }
  return zoom === 115 ? stageZoom115 : stageZoom100
}

function renderStageTree(
  doc: OrchestrationDocument,
  hasDryRunTrace: boolean,
  ctx: StepRenderContext,
): RemixNode {
  const startSelected = ctx.selection.kind === 'start'
  const rootKeys = doc.steps.map((step) => ctx.keyOf(step))
  const rootLane: Lane = { kind: 'root' }
  return (
    <>
      <button
        type="button"
        aria-current={startSelected ? 'true' : undefined}
        mix={[
          terminalNode,
          ...(startSelected ? [terminalNodeSelected] : []),
          on('click', () => ctx.select(CANVAS_SELECTION_START)),
        ]}
      >
        <Icon name="play" size={13} color={color.brand} />
        <strong>Start</strong>
        <span mix={metaMuted}>
          {doc.inputs.length} input{doc.inputs.length === 1 ? '' : 's'}
        </span>
      </button>

      {renderFlowEdge(
        hasDryRunTrace,
        { kind: 'root' },
        0,
        rootLane,
        rootKeys[0] ?? null,
        doc.steps.length === 0 || rootKeys[0] !== undefined,
        ctx,
      )}

      {doc.steps.length === 0 ? (
        <div mix={emptyFlow}>No steps defined in this component metadata.</div>
      ) : (
        renderStepSequence(doc.steps, { kind: 'root' }, rootLane, ctx)
      )}

      {renderFlowEdge(
        hasDryRunTrace,
        { kind: 'root' },
        doc.steps.length,
        rootLane,
        null,
        true,
        ctx,
      )}
      {renderCompleteTerminal(doc, ctx)}
    </>
  )
}

function isStepRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function buildStepKeyMap(
  doc: OrchestrationDocument,
  stepIndex: StepIndex | undefined,
): ReadonlyMap<OrchestrationStepNode, StepKey> {
  const out = new Map<OrchestrationStepNode, StepKey>()
  if (stepIndex === undefined) {
    return out
  }
  const byPath = new Map<string, StepKey>()
  for (const entry of stepIndex.entries) {
    byPath.set(JSON.stringify(entry.path), entry.key)
  }
  const snapshot = doc.rawSnapshot
  const rootField = Array.isArray(snapshot['orchestrationSteps']) ? 'orchestrationSteps' : 'steps'
  const visit = (
    rawRows: unknown,
    parsedSteps: readonly OrchestrationStepNode[],
    prefix: readonly (string | number)[],
  ): void => {
    if (!Array.isArray(rawRows)) {
      return
    }
    const rows = rawRows as readonly unknown[]
    let parsedIndex = 0
    for (let rawIndex = 0; rawIndex < rows.length; rawIndex += 1) {
      const row: unknown = rows[rawIndex]
      if (!isStepRecord(row)) {
        continue
      }
      const node = parsedSteps[parsedIndex]
      parsedIndex += 1
      if (node === undefined) {
        continue
      }
      const path = [...prefix, rawIndex]
      const key = byPath.get(JSON.stringify(path))
      if (key !== undefined) {
        out.set(node, key)
      }
      visit(row['trueActions'], node.trueActions, [...path, 'trueActions'])
      visit(row['falseActions'], node.falseActions, [...path, 'falseActions'])
    }
  }
  visit(snapshot[rootField], doc.steps, [rootField])
  return out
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

function previewFromFlowTree(
  doc: OrchestrationDocument,
  rows: readonly FlowTreeRow[],
  nodesByKey: ReadonlyMap<StepKey, OrchestrationStepNode>,
): OrchestrationDocument {
  const rebuildBranch = (
    branch: FlowTreeBranch,
    existing: readonly OrchestrationStepNode[],
  ): readonly OrchestrationStepNode[] => {
    if (branch.state === 'malformed') {
      return existing
    }
    const next = branch.rows.flatMap((row) => rebuildRow(row) ?? [])
    return next.length === existing.length && next.every((node, index) => node === existing[index])
      ? existing
      : next
  }
  const rebuildRow = (row: FlowTreeRow): OrchestrationStepNode | undefined => {
    const node = nodesByKey.get(row.key)
    if (node === undefined) {
      return undefined
    }
    const trueActions = rebuildBranch(row.trueBranch, node.trueActions)
    const falseActions = rebuildBranch(row.falseBranch, node.falseActions)
    return trueActions === node.trueActions && falseActions === node.falseActions
      ? node
      : { ...node, trueActions, falseActions }
  }
  return { ...doc, steps: rows.flatMap((row) => rebuildRow(row) ?? []) }
}

function buildDragCandidates(
  doc: OrchestrationDocument,
  declared: ReturnType<typeof declareMoves>,
  keyOf: (step: OrchestrationStepNode) => StepKey | undefined,
): readonly Candidate<Slot, OrchestrationDocument>[] {
  const nodesByKey = buildKeyedStepNodes(doc, keyOf)
  return declared.map((candidate) => ({
    id: candidate.id,
    label: candidate.label,
    move: candidate.move,
    state: () =>
      candidate.move === null ? doc : previewFromFlowTree(doc, candidate.state().rows, nodesByKey),
  }))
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

function createCanvasStepContext(options: {
  readonly props: FlowCanvasProps
  readonly selection: CanvasSelection
  readonly keyOf: (step: OrchestrationStepNode) => StepKey | undefined
  readonly targetDoc: OrchestrationDocument
  readonly interactive: boolean
  readonly hasDryRunTrace: boolean
  readonly ui: CanvasInteractionState
  readonly renderStats: { cards: number }
  readonly onRender: () => void
}): StepRenderContext {
  const {
    props,
    selection,
    keyOf,
    targetDoc,
    interactive,
    hasDryRunTrace,
    ui,
    renderStats,
    onRender,
  } = options
  const dispatchAction = createDispatchAction(props, interactive)
  const onBeginStepDrag: StepRenderContext['onBeginStepDrag'] =
    interactive &&
    props.dispatch !== undefined &&
    props.captureDocumentTicket !== undefined &&
    props.stepIndex !== undefined
      ? (stepId, stepKey, event, sourceEl) => {
          const hostEl = ui.stageHostEl
          const dispatch = props.dispatch
          const captureTicket = props.captureDocumentTicket
          const stepIndex = props.stepIndex
          const docAtGrab = props.doc
          if (
            !hostEl ||
            dispatch === undefined ||
            captureTicket === undefined ||
            stepIndex === undefined
          ) {
            return
          }
          const declared = declareMoves(buildFlowTree(docAtGrab.rawSnapshot, stepIndex), stepKey)
          if (declared.length <= 1) {
            return
          }
          const dragTicket = captureTicket()
          const candidates = buildDragCandidates(docAtGrab, declared, keyOf)
          const scrollEl = ui.stageScrollEl
          startDeclarativeDrag({
            event,
            sourceEl,
            hostEl,
            dragKey: stepId,
            signal: ui.ownerSignal,
            sampler: createDomSampler<Slot, OrchestrationDocument>({
              hostEl,
              dragKey: stepId,
              zoom: () => ui.zoom / 100,
              observer:
                props.workObserver === undefined
                  ? undefined
                  : {
                      measurementRender: () => {
                        props.workObserver?.measurementRender?.()
                      },
                    },
              renderCandidate: (candDoc: OrchestrationDocument) => {
                const candidateStats = { cards: 0 }
                const candidateTree = renderStageTree(
                  candDoc,
                  hasDryRunTrace,
                  createCanvasStepContext({
                    props,
                    selection,
                    keyOf,
                    targetDoc: candDoc,
                    interactive: false,
                    hasDryRunTrace,
                    ui,
                    renderStats: candidateStats,
                    onRender,
                  }),
                )
                props.workObserver?.stageRendered?.('speculative', candidateStats.cards)
                return <div mix={stageContent}>{candidateTree}</div>
              },
            }),
            dragSpec: d.closest(candidates, { stickiness: 6 }).withFloating().whenOutside('origin'),
            zoom: () => ui.zoom / 100,
            getScroll:
              scrollEl === undefined
                ? undefined
                : () => ({ x: scrollEl.scrollLeft, y: scrollEl.scrollTop }),
            stageEl: scrollEl ?? hostEl,
            scrollEl,
            onPreview: (nextDoc, activeKey) => {
              ui.previewDoc = nextDoc
              ui.activeDragKey = activeKey
              onRender()
            },
            onCommit: (_finalDoc, move) => {
              ui.previewDoc = undefined
              ui.activeDragKey = undefined
              dispatch({ ticket: dragTicket, action: { kind: 'move', key: stepKey, to: move } })
              onRender()
            },
            onCancel: () => {
              ui.previewDoc = undefined
              ui.activeDragKey = undefined
              onRender()
            },
          })
        }
      : undefined
  const sameSelection = (next: CanvasSelection): boolean =>
    next.kind === selection.kind &&
    (next.kind !== 'step' || (selection.kind === 'step' && next.key === selection.key))
  const select = (next: CanvasSelection): void => {
    if (sameSelection(next)) {
      return
    }
    dispatchAction?.({ kind: 'select', to: next })
  }
  return {
    selection,
    selectedStepKey: selectedStepKeyOf(selection),
    keyOf,
    activeTraceStepIds: props.activeTraceStepIds,
    stepTimings: props.stepTimings,
    highlightedVariable: props.highlightedVariable,
    highlightedConsumersByStep: buildLineageLookup(targetDoc, props.highlightedVariable),
    breakpoints: props.breakpoints,
    pausedStepId: props.pausedStepId,
    showEditControls: props.showEditControls === true,
    showDebugControls: props.showDebugControls === true,
    ui,
    renderStats,
    onRender,
    select,
    dispatchAction,
    onOpenStepUdo: props.onOpenStepUdo,
    onToggleBreakpoint: props.onToggleBreakpoint,
    onBeginStepDrag,
  }
}

/** Interactive Remix 3 visual orchestration flow canvas powered by `@statelyai/graph`, XState v6, and D2 Declarative Dragging. */
export function FlowCanvas(handle: Handle<FlowCanvasProps>) {
  const ui: CanvasInteractionState = {
    traceRibbonOpen: false,
    zoom: 100,
    ownerSignal: handle.signal,
  }
  const onRender = () => requestRender(handle)

  return () => {
    const props = handle.props
    const {
      doc: propDoc,
      analysis,
      selection: propSelection,
      activeTraceStepIds,
      highlightedVariable,
      onSelectVariable,
      onClearDryRunTrace,
    } = props
    const selection: CanvasSelection = propSelection ?? CANVAS_SELECTION_NONE
    const doc = ui.previewDoc ?? propDoc
    const keyMap = buildStepKeyMap(propDoc, props.stepIndex)
    const keysByStepId = new Map([...keyMap].map(([step, key]) => [step.id, key]))
    const keyOf = (step: OrchestrationStepNode): StepKey | undefined =>
      keyMap.get(step) ?? keysByStepId.get(step.id)
    const hasDryRunTrace = (activeTraceStepIds?.size ?? 0) > 0
    const renderStats = { cards: 0 }
    const ctx = createCanvasStepContext({
      props,
      selection,
      keyOf,
      targetDoc: doc,
      interactive: true,
      hasDryRunTrace,
      ui,
      renderStats,
      onRender,
    })

    const stageZoomStyle = zoomStyleFor(ui.zoom)
    const stageWidth = ui.stageWidth ?? 0
    const stageTree = flowTreeFromDocument(doc, keyOf)
    const layout = layoutFlow({
      tree: stageTree,
      metrics: {
        rowGap: 10,
        laneGap: 16,
        branchGap: 8,
        horizontalPadding: 10,
        cardHeight: ui.cardHeight ?? DEFAULT_CARD_HEIGHT,
      },
      width: stageWidth,
      arrangement: arrangementForWidth(stageWidth),
    })
    const renderedStage = renderFlowStage(doc, layout, stageTree, ctx)
    const stagePhase = ui.previewDoc === undefined ? 'stage' : 'drag-preview'
    props.workObserver?.stageRendered?.(stagePhase, renderStats.cards)
    return (
      <div mix={canvasRoot}>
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
            hasDryRunTrace,
            zoom: ui.zoom,
            onChangeZoom: (next) => {
              ui.zoom = next
              onRender()
            },
            onSelectVariable,
            onClearDryRunTrace,
          })}
          {renderVariableLineageRibbon(
            doc,
            highlightedVariable,
            ui.traceRibbonOpen,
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
              if (typeof ResizeObserver === 'function') {
                const observer = new ResizeObserver(measure)
                observer.observe(node)
                signal.addEventListener('abort', () => observer.disconnect())
              }
            }),
          ]}
        >
          <div
            data-flow-stage-host="true"
            mix={[
              stageContent,
              stageZoomStyle,
              ref((node: HTMLDivElement) => {
                ui.stageHostEl = node
              }),
            ]}
          >
            {renderedStage}
          </div>
        </div>
      </div>
    )
  }
}

const canvasRoot = css({ display: 'grid', gap: '6px', minWidth: 0 })
const canvasHeaderBox = css({
  display: 'grid',
  borderRadius: '8px',
  border: `1px solid ${color.border}`,
  background: color.surface,
  overflow: 'hidden',
})
const analysisStrip = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  padding: '5px 10px',
  background: color.surfaceSubtle,
})
const analysisLeft = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '8px',
})
const analysisRight = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '6px',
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
const statChip = css({
  fontSize: typeScale.xxs,
  color: color.textSecondary,
  fontVariantNumeric: 'tabular-nums',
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
const terminalNode = css({
  appearance: 'none',
  display: 'inline-flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '6px',
  padding: '5px 14px',
  borderRadius: '999px',
  border: `1px solid ${color.borderStrong}`,
  background: color.surface,
  boxShadow: elevation.xs,
  fontSize: typeScale.xs,
  color: color.text,
  fontFamily: 'inherit',
  cursor: 'pointer',
  '&:hover': { borderColor: color.brand },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '2px' },
})
const terminalNodeSelected = css({
  borderColor: color.brand,
  boxShadow: `0 0 0 2px ${color.brandTint}`,
})
const outputSummary = css({
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
  color: color.textSecondary,
})
const edgeWrap = css({
  display: 'flex',
  justifyContent: 'center',
  alignItems: 'center',
  height: '22px',
})
const forkWrap = css({
  width: '100%',
  height: '22px',
  display: 'flex',
})
const sequenceCol = css({
  display: 'grid',
  gap: '0px',
  width: '100%',
  maxWidth: '580px',
})
const sequenceItem = css({ display: 'grid', gap: '0px', justifyItems: 'center', width: '100%' })
const stepWrapper = css({ display: 'grid', gap: '0px', width: '100%' })
const branchSection = css({ display: 'grid', gap: '0px', width: '100%' })
const stepTopBar = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '6px',
  minWidth: 0,
})
const stepBadgeGroup = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '5px',
  minWidth: 0,
})
const cardInlineActions = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  flexShrink: 0,
})
const cardInspectBtn = css({
  appearance: 'none',
  padding: '2px 7px',
  borderRadius: '5px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
  color: color.textSecondary,
  fontSize: typeScale.xxs,
  fontWeight: 600,
  whiteSpace: 'nowrap',
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:hover': { borderColor: color.brand, color: color.brand, background: color.brandTint },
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
  '&:active': { cursor: 'grabbing' },
})
const cardMiniDangerBtn = css({
  appearance: 'none',
  padding: '2px 6px',
  borderRadius: '4px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
  color: color.danger,
  fontSize: typeScale.xxs,
  fontWeight: 600,
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:hover': { borderColor: color.danger, background: color.dangerRow },
})
const branchHeaderRow = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '6px',
})
const stepCard = css({
  boxSizing: 'border-box',
  textAlign: 'left',
  width: '100%',
  maxWidth: '100%',
  minWidth: 0,
  overflow: 'hidden',
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: '5px',
  padding: '10px 12px',
  borderRadius: '8px',
  border: `1px solid ${color.borderStrong}`,
  background: color.surface,
  boxShadow: elevation.xs,
  cursor: 'pointer',
  fontFamily: 'inherit',
  transition: 'border-color 120ms ease, box-shadow 120ms ease, opacity 120ms ease',
  '&:hover': { borderColor: color.brand },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
const stepCardSelected = css({
  borderColor: color.brand,
  boxShadow: `0 0 0 2px ${color.brandTint}`,
})
const stepCardTraced = css({
  borderColor: color.success,
  boxShadow: `0 0 0 1px ${color.success}`,
})
const stepCardPaused = css({
  borderColor: color.brand,
  boxShadow: `0 0 0 2px color-mix(in srgb, ${color.brand} 25%, transparent)`,
})
const stepCardLineageHit = css({
  borderColor: color.brand,
  background: color.brandTint,
})
const stepCardDimmed = css({
  opacity: 0.42,
})
const stepCardDragging = css({
  opacity: 0.25,
  borderStyle: 'dashed',
  borderColor: color.brand,
})
const stepTitle = css({ fontSize: typeScale.sm, fontWeight: 600, color: color.text })
const stepDesc = css({ fontSize: typeScale.xs, color: color.textSecondary, lineHeight: 1.35 })
const stepMetaRow = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})
const codeChip = css({
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
  padding: '1px 6px',
  borderRadius: '4px',
  background: color.surfaceSubtle,
  color: color.textSecondary,
})
const metaMuted = css({ fontSize: typeScale.xs, color: color.textSecondary })
const branchGrid = css({
  display: 'grid',
  gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
  gap: '10px',
  '@media (max-width: 680px)': {
    gridTemplateColumns: '1fr',
  },
})
const branchLane = css({
  display: 'grid',
  gap: '6px',
  padding: '8px',
  borderRadius: '8px',
  border: `1px solid ${color.border}`,
  background: color.surface,
  alignContent: 'start',
  minWidth: 0,
})
const branchTrue = css({ borderColor: color.success })
const branchFalse = css({ borderColor: color.warning })
const branchLabelTrue = css({
  fontSize: typeScale.xxs,
  fontWeight: 700,
  letterSpacing: '0.03em',
  color: color.success,
})
const branchLabelFalse = css({
  fontSize: typeScale.xxs,
  fontWeight: 700,
  letterSpacing: '0.03em',
  color: color.warning,
})
const emptyBranch = css({ fontSize: typeScale.xs, color: color.textSecondary, fontStyle: 'italic' })
const emptyFlow = css({
  padding: '16px',
  fontSize: typeScale.sm,
  color: color.textSecondary,
  textAlign: 'center',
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
})
const stageCardLayout = css({
  '& div': { flexWrap: 'nowrap', minWidth: 0, overflow: 'hidden' },
  '& span, & code': { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
})
const stageTerminalBox = css({
  display: 'flex',
  alignItems: 'center',
  '& > button': { width: '100%', minHeight: '40px', justifyContent: 'flex-start' },
})
const stageZoom85 = css({ transform: 'scale(0.85)', transformOrigin: 'top center' })
const stageZoom100 = css({ transform: 'none', transformOrigin: 'top center' })
const stageZoom115 = css({ transform: 'scale(1.15)', transformOrigin: 'top center' })
const edgeInteractiveWrap = css({
  display: 'grid',
  justifyItems: 'center',
  gap: '4px',
  width: '100%',
  padding: '1px 0',
  borderRadius: '6px',
})
const edgePlusBtn = css({
  appearance: 'none',
  width: '18px',
  height: '18px',
  marginLeft: '4px',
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
  '&:hover': {
    opacity: 1,
    borderColor: color.brand,
    color: color.brand,
    background: color.brandTint,
  },
  '&:focus-visible': { opacity: 1, outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
const edgePlusActive = css({
  appearance: 'none',
  width: '18px',
  height: '18px',
  marginLeft: '4px',
  borderRadius: '999px',
  border: `1px solid ${color.brand}`,
  background: color.brand,
  color: color.surface,
  fontSize: typeScale.xs,
  lineHeight: 1,
  fontWeight: 700,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
  fontFamily: 'inherit',
})
const inlineInsertBar = css({
  display: 'flex',
  flexWrap: 'wrap',
  justifyContent: 'center',
  gap: '4px',
  padding: '5px 8px',
  borderRadius: '8px',
  border: `1px solid ${color.brand}`,
  background: color.surface,
  boxShadow: elevation.sm,
})
const inlineInsertOption = css({
  appearance: 'none',
  padding: '3px 7px',
  borderRadius: '5px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
  color: color.text,
  fontSize: typeScale.xxs,
  fontWeight: 600,
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:hover': { borderColor: color.brand, color: color.brand, background: color.brandTint },
})
