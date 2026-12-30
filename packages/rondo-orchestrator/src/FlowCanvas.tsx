import { on, ref, type Handle } from 'remix/component'
import {
  d,
  observeResize,
  requestRender,
  startDeclarativeDrag,
  visuallyHidden,
} from '@tamesystems/rondo-ui'

import {
  CANVAS_SELECTION_NONE,
  selectCanvasStep,
  selectedStepKeyOf,
  type CanvasSelection,
} from './canvas-command.ts'
import { renderCanvasHeader } from './flow-canvas-chrome.tsx'
import { handleFlowCanvasKeyDown } from './flow-canvas-keyboard.ts'
import {
  createFlowDragSampler,
  createFlowReflow,
  endStepDrag,
  reportStaleMove,
  resolveDragHostEl,
  syncDragSessionForRender,
  type FlowDragSamplerOptions,
  type FlowReflowController,
} from './flow-canvas-reflow.ts'
import { renderFlowStage, withEmptyFlowGap } from './flow-canvas-stage.tsx'
import { canvasRoot, canvasStage, stageContent, stageSpacer } from './flow-canvas-styles.ts'
import {
  buildKeyedStepNodes,
  buildLineageLookup,
  canvasAttentionLines,
  createCanvasInteractionState,
  findStepMatches,
  flowCardMetrics,
  flowTreeStructureKey,
  focusFlowNode,
  nodeRefForSelection,
  readOnlyStepKeys,
  stageSpacerSize,
  stepKindBadge,
  type CanvasInteractionState,
  type FlowCanvasProps,
  type FlowTree,
  type StepRenderContext,
} from './flow-canvas-types.ts'
import { settleZoomAnchor, zoomOnWheel } from './flow-canvas-zoom.ts'
import {
  arrangementForWidth,
  flowCardWidth,
  flowDragCardWidth,
  layoutFlow,
  type LayoutResult,
} from './flow-layout.ts'
import {
  buildFlowTree,
  declareMoves,
  flowTreeNodeOrder,
  nodeRefEquals,
  type FlowTreeMoveCandidate,
  type NodeRef,
} from './flow-tree.ts'
import type { FlowStepTiming } from './golden-trace.ts'
import type { OrchestrationDocument, OrchestrationStepNode } from './graph-ir.ts'
import type { StepKey } from './step-index.ts'
import { stepNodeKeyMap } from './workbench-doc.ts'

export type { FlowCanvasProps, FlowDragSamplerOptions, FlowStepTiming }
export { canvasAttentionLines, createFlowDragSampler, readOnlyStepKeys, stepKindBadge }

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
  readonly reflow: FlowReflowController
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

/** Interactive Remix 3 visual orchestration flow canvas powered by `@statelyai/graph`, XState v6, and D2 Declarative Dragging. */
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
    const { doc, selection: propSelection } = props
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
    queueTask(() => settleZoomAnchor(ui))
    return (
      <div
        mix={[
          canvasRoot,
          ref((node: HTMLDivElement) => {
            ui.canvasEl = node
          }),
          on('keydown', (event) => {
            const target = event.target instanceof Element ? event.target : null
            const nodeTarget =
              target instanceof Element ? target.closest<HTMLElement>('[data-flow-node]') : null
            handleFlowCanvasKeyDown({
              event,
              target,
              nodeTarget,
              tree: baseTree,
              ctx,
              props,
              nodesByKey,
            })
          }),
        ]}
      >
        {renderCanvasHeader({
          props,
          ui,
          searchMatches,
          layout,
          selection,
          keyOf,
          onRender,
        })}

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
            on('wheel', (event) => zoomOnWheel(ui, event, onRender)),
          ]}
        >
          <div
            style={{
              ...stageSpacerSize(layout.size, layout.boxes[0]?.height),
              '--flow-zoom': String(ui.zoom / 100),
            }}
            mix={stageSpacer}
          >
            <div
              data-flow-stage-host="true"
              style={ui.zoom === 100 ? undefined : { transform: `scale(${ui.zoom / 100})` }}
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
        </div>
        <div aria-live="polite" data-flow-announcement="true" mix={visuallyHidden}>
          {ui.announcement ?? ''}
        </div>
      </div>
    )
  }
}
