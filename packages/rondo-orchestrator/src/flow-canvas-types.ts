import { assert } from '@tamesystems/rondo-host'
import { plural, type IconName, type Tone } from '@tamesystems/rondo-ui'
import type { RemixNode } from 'remix/component'

import type { CanvasWorkObserver } from './canvas-work.ts'
import type { StepBranchTarget } from './draft-workspace.ts'
import { buildEndOutputsTree } from './end-inspector-model.ts'
import { traceVariableLineage, type VariableConsumerRef } from './explorer.ts'
import type {
  CanvasCommand,
  CanvasCommandAction,
  CanvasSelection,
  WorkbenchAsyncTicket,
} from './canvas-command.ts'
import type { CardMetrics, NodeBox, Point, Size } from './flow-layout.ts'
import {
  buildFlowTree,
  flowTreeNodeOrder,
  type FlowTreeMoveCandidate,
  type FlowTreeRow,
  type Lane,
  type NodeRef,
  type Slot,
} from './flow-tree.ts'
import type { FlowStepTiming } from './golden-trace.ts'
import {
  getStepKindSpec,
  type OrchestrationDocument,
  type OrchestrationStepNode,
} from './graph-ir.ts'
import type { OrchestrationGraphAnalysis } from './stately-graph.ts'
import type { StepIndex, StepKey } from './step-index.ts'
import { stepNodeKeyMap } from './workbench-doc.ts'

export type FlowTree = ReturnType<typeof buildFlowTree>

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

export interface OpenMoveMenu {
  readonly key: StepKey
  readonly ticket: WorkbenchAsyncTicket
  readonly candidates: readonly FlowTreeMoveCandidate[]
}

export interface CanvasInteractionState {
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
  /** Whole percent from 40 to 150. */
  zoom: number
  /** The flow point a zoom change keeps at a window point, until the new zoom is drawn. */
  zoomAnchor?: { readonly world: Point; readonly client: Point } | undefined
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

export function createCanvasInteractionState(signal: AbortSignal): CanvasInteractionState {
  return {
    traceRibbonOpen: false,
    zoom: 100,
    searchQuery: '',
    ownerSignal: signal,
    focusMenuFirst: false,
    autoFocusStart: false,
  }
}

export interface StepRenderContext {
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

export interface CardPill {
  readonly label: string
  readonly tone?: Tone | undefined
  /** Says more than the label; defaults to the label. */
  readonly title?: string
}

export interface StageCardMeta {
  readonly lane: Lane
  readonly laneKeys: readonly StepKey[]
  readonly index: number
  readonly readOnly: boolean
}

export const DEFAULT_CARD_HEIGHT = 56

export const flagAttr = (on: boolean): 'true' | undefined => (on ? 'true' : undefined)

export const attentionLabel = (count: number): string =>
  count === 1 ? '1 needs attention' : `${count} need attention`

export const missingOutputsLabel = (missing: number): string =>
  `${plural(missing, 'output')} missing`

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

export function nodeRefForSelection(selection: CanvasSelection): NodeRef {
  if (selection.kind === 'step') {
    return { kind: 'step', key: selection.key }
  }
  return selection.kind === 'end' ? { kind: 'end' } : { kind: 'start' }
}

export function nodeElement(root: HTMLElement | undefined, ref: NodeRef): HTMLElement | undefined {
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

export function nodeRefFromElement(element: Element): NodeRef | undefined {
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

export function focusFlowNode(ui: CanvasInteractionState, ref: NodeRef): void {
  nodeElement(ui.canvasEl, ref)?.focus()
}

export function menuItemElements(menu: Element | null): HTMLButtonElement[] {
  return menu === null ? [] : [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
}

export function flowCardMetrics(cardHeight: number | undefined): CardMetrics {
  return {
    rowGap: 10,
    laneGap: 16,
    branchGap: 8,
    horizontalPadding: 10,
    laneLabelHeight: 16,
    cardHeight: cardHeight ?? DEFAULT_CARD_HEIGHT,
  }
}

export function slotKeyFor(target: StepBranchTarget, index: number): string {
  return target.kind === 'root' ? `root:${index}` : `${target.ruleStepId}:${target.branch}:${index}`
}

export function buildLineageLookup(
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

export function findStepMatches(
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

export function buildStageTreeInfo(tree: FlowTree) {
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

export function buildKeyedStepNodes(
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

export function stageRefKey(ref: NodeBox['ref']): string {
  return ref.kind === 'step' ? ref.key : ref.kind
}

export function laneLabelKey(lane: Lane): string {
  assert(lane.kind === 'branch', 'Flow lane label must belong to a branch lane')
  return `lane:${lane.parent}:${lane.arm}`
}

export function stageBoxStyle(box: Pick<NodeBox, 'x' | 'y' | 'width' | 'height'>) {
  return {
    position: 'absolute' as const,
    left: `${box.x}px`,
    top: `${box.y}px`,
    width: `${box.width}px`,
    height: `${box.height}px`,
  }
}

/** Start draws shorter than its layout box; the stage starts this much higher to close the gap. */
export const terminalTrim = (startHeight = 40): number => Math.max(0, Math.round(startHeight - 40))

/** The unscaled flow size, which the stage spacer multiplies by the zoom to reserve scroll room. */
export const stageSpacerSize = (size: Size, startHeight: number | undefined) => ({
  '--flow-width': `${size.width}px`,
  '--flow-height': `${size.height - terminalTrim(startHeight)}px`,
})

export function flowTreeStructureKey(tree: FlowTree): string {
  const enc = (rows: readonly FlowTreeRow[]): string =>
    rows.map((r) => `${r.key}(${enc(r.trueBranch.rows)}|${enc(r.falseBranch.rows)})`).join(',')
  return `${tree.rootField}:${enc(tree.rows)}`
}
