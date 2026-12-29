import { undoToastBar } from './visual-studio-styles.ts'
import { type RemixNode } from 'remix/component'
import { type EnterpriseOne } from '@tamesystems/rondo-host'
import {
  createMetadataCacheStore,
  createStudioJdeMetadataFacade,
  type CanvasDataScenario,
  type CanvasInlineRenameTarget,
  type StackCard,
  type StackPatch,
  type StackSelection,
  type StackSpec,
  type StudioJdeMetadataFacade,
} from '@tamesystems/rondo-stacks'
import { Button } from '@tamesystems/rondo-ui'
import { captureDocumentRevision, isSameDocumentRevision } from './document-revision.ts'
import { canUndo } from './history.ts'
import {
  initialStudioOverlay,
  openAddBlockOverlay,
  openAddOrchOverlay,
  openAiPromptOverlay,
  openPatchPreviewOverlay,
  STUDIO_OVERLAY_NONE,
  type StudioInitialPanel,
} from './studio-overlay.ts'
import {
  addStudioCard,
  buildQuickButtonPatch,
  buildQuickColumnPatch,
  buildQuickFieldPatch,
  closeOverlayIfKind,
  computePreviewRowCount,
  stepLivePreviewRow,
  type CanvasStageOptions,
  type StudioState,
  type StudioWorkspaceBuilderArgs,
  type VisualStudioProps,
} from './visual-studio-state.ts'
import { findParentCardForDrawer, renderStudioWorkspace } from './visual-studio-canvas.tsx'
import { startCanvasDragSession } from './visual-studio-drag-menus.tsx'

export function commitCanvasInlineRename(
  target: CanvasInlineRenameTarget,
  rawValue: string,
  applyPatch: (patch: StackPatch, nextSelection?: StackSelection) => void,
  onRender: () => void,
): void {
  const trimmed = rawValue.trim()
  if (trimmed === '') {
    onRender()
    return
  }
  if (target.kind === 'block') {
    applyPatch({
      op: 'updateBlock',
      cardId: target.cardId,
      blockId: target.blockId,
      patch: { [target.field]: trimmed },
    })
    return
  }
  if (target.kind === 'action') {
    applyPatch({
      op: 'updateActionButton',
      cardId: target.cardId,
      blockId: target.blockId,
      buttonId: target.buttonId,
      patch: { label: trimmed },
    })
    return
  }
  applyPatch({
    op: 'updateFormField',
    cardId: target.cardId,
    formId: target.formId,
    fieldId: target.fieldId,
    patch: { label: trimmed },
  })
}

function toggleStudioFocusMode(st: StudioState, onRender: () => void): void {
  if (st.focusMode) {
    st.focusMode = false
    st.outlineOpen = st.savedRailsBeforeFocus?.outline ?? false
    st.inspectorOpen = st.savedRailsBeforeFocus?.inspector ?? true
    st.savedRailsBeforeFocus = undefined
  } else {
    st.savedRailsBeforeFocus = { outline: st.outlineOpen, inspector: st.inspectorOpen }
    st.focusMode = true
    st.outlineOpen = false
    st.inspectorOpen = false
  }
  onRender()
}

function commitStudioInlineEdit(
  st: StudioState,
  viewSpec: StackSpec,
  activeCard: StackCard | undefined,
  target: 'stackTitle' | 'cardDesc',
  rawValue: string,
  applyPatch: (patch: StackPatch, nextSelection?: StackSelection) => void,
  onRender: () => void,
): void {
  st.inlineEditTarget = undefined
  const trimmed = rawValue.trim()
  if (target === 'stackTitle' && trimmed !== '' && trimmed !== viewSpec.meta.title) {
    applyPatch({ op: 'setMeta', title: trimmed })
    return
  }
  const unchangedDesc = target === 'cardDesc' && trimmed === (activeCard?.description ?? '').trim()
  if (target === 'cardDesc' && activeCard !== undefined && !unchangedDesc) {
    applyPatch({
      op: 'updateCard',
      cardId: activeCard.id,
      description: trimmed,
    })
    return
  }
  onRender()
}

function isPendingSandboxRequestCurrent(
  st: StudioState,
  activeCardId: string | undefined,
  expectedSeq?: number,
): boolean {
  const pending = st.pendingSandboxRequest
  return (
    st.previewScenario === 'sandbox' &&
    pending !== undefined &&
    activeCardId !== undefined &&
    pending.cardId === activeCardId &&
    (expectedSeq === undefined || pending.seq === expectedSeq) &&
    isSameDocumentRevision(pending.token, st.trackedSpecId, st.documentRevision)
  )
}

export function transitionStudioScenario(
  st: StudioState,
  viewSpec: StackSpec,
  activeCard: StackCard | undefined,
  enterpriseOne: EnterpriseOne,
  next: CanvasDataScenario,
  onRender: () => void,
  runCardReadOnlySandboxPreview: StudioWorkspaceBuilderArgs['runCardReadOnlySandboxPreview'],
  verifiedReadOnlyOrchestrations?: ReadonlySet<string>,
): void {
  st.previewScenario = next
  const reqSeq = ++st.previewScenarioSeq
  st.pendingSandboxRequest = undefined
  st.previewScenarioError = undefined
  st.previewState = undefined
  st.previewRowIndex = 0
  if (next === 'sandbox' && activeCard !== undefined) {
    const revToken = captureDocumentRevision(st.trackedSpecId, st.documentRevision)
    const targetCardId = activeCard.id
    st.pendingSandboxRequest = { token: revToken, cardId: targetCardId, seq: reqSeq }
    onRender()
    void runCardReadOnlySandboxPreview(
      viewSpec,
      activeCard,
      enterpriseOne,
      verifiedReadOnlyOrchestrations,
    ).then((result) => {
      if (!isPendingSandboxRequestCurrent(st, st.activeCardId, reqSeq)) {
        return
      }
      st.pendingSandboxRequest = undefined
      st.previewState = Object.keys(result.entries).length > 0 ? result.entries : undefined
      st.previewScenarioError = result.error
      st.previewRowIndex = 0
      onRender()
    })
    return
  }
  onRender()
}

export function connectFlowCardsPatch(
  viewSpec: StackSpec,
  fromCardId: string,
  toCardId: string,
  presentation: 'card' | 'drawer',
): StackPatch {
  const target = viewSpec.cards.find((c) => c.id === toCardId)
  const label = target ? `Open ${target.title}` : `Open ${toCardId}`
  return {
    op: 'addCardAction',
    cardId: fromCardId,
    button: {
      id: `btn-nav-${toCardId}-${Date.now().toString(36)}`,
      label,
      variant: 'secondary',
      actions: [{ type: 'navigate', cardId: toCardId, presentation }],
    },
  }
}

function buildScenarioAndFlowHandlers(args: StudioWorkspaceBuilderArgs) {
  const { st, viewSpec, activeCard, enterpriseOne, verifiedReadOnlyOrchestrations, onRender } = args
  return {
    onChangeScenario: (next: CanvasDataScenario) =>
      transitionStudioScenario(
        st,
        viewSpec,
        activeCard,
        enterpriseOne,
        next,
        onRender,
        args.runCardReadOnlySandboxPreview,
        verifiedReadOnlyOrchestrations,
      ),
    onToggleDockedPreview: () => {
      st.dockedPreviewOpen = !st.dockedPreviewOpen
      if (st.dockedPreviewOpen && st.inspectorOpen) {
        st.inspectorOpen = false
      }
      onRender()
    },
    onToggleDrawerContext: () => {
      st.drawerContextOpen = !st.drawerContextOpen
      onRender()
    },
  }
}

function buildGhostPreviewProps(
  st: StudioState,
  commitSpec: (next: StackSpec) => void,
  onRender: () => void,
) {
  const ghost = st.copilotGhostPreview
  if (!ghost || !isSameDocumentRevision(ghost.token, st.trackedSpecId, st.documentRevision)) {
    return {}
  }
  return {
    ghostDiff: ghost.diff,
    onApplyGhostPreview: () => {
      st.copilotGhostPreview = undefined
      commitSpec(ghost.spec)
    },
    onExitGhostPreview: () => {
      st.copilotGhostPreview = undefined
      onRender()
    },
  }
}

function buildCanvasStageOptions(
  args: StudioWorkspaceBuilderArgs,
  activeCard: StackCard,
): CanvasStageOptions {
  const {
    st,
    spec,
    viewSpec,
    enterpriseOne,
    setSelection,
    commitSpec,
    applyPatch,
    duplicateSelection,
    openOverlay,
    onRender,
  } = args
  const applyQuick = (q: ReturnType<typeof buildQuickFieldPatch>) => applyPatch(q.patch, q.next)
  return {
    spec: viewSpec,
    activeCard,
    enterpriseOne,
    verifiedReadOnlyOrchestrations: args.verifiedReadOnlyOrchestrations,
    selection: st.selection,
    activeDragId: st.activeDragId,
    previewState: st.previewState,
    previewScenario: st.previewScenario,
    previewScenarioBusy: isPendingSandboxRequestCurrent(st, activeCard.id),
    previewScenarioError: st.previewScenarioError,
    dockedPreviewOpen: st.dockedPreviewOpen,
    drawerContextOpen: st.drawerContextOpen,
    parentCardForDrawer: findParentCardForDrawer(viewSpec, activeCard.id),
    ...buildScenarioAndFlowHandlers(args),
    previewRowIndex: st.previewRowIndex,
    previewRowCount: computePreviewRowCount(st.previewState),
    ...buildGhostPreviewProps(st, commitSpec, onRender),
    focusMode: st.focusMode,
    canvasViewport: st.canvasViewport,
    measuredFrameWidth: st.measuredFrameWidth,
    onChangeViewport: (next) => {
      st.canvasViewport = next
      onRender()
    },
    onFrameWidth: (width) => {
      if (st.measuredFrameWidth !== width) {
        st.measuredFrameWidth = width
        onRender()
      }
    },
    controlWidth: st.controlWidth,
    onControlWidth: (width) => {
      if (st.controlWidth !== width) {
        st.controlWidth = width
        onRender()
      }
    },
    onToggleFocusMode: () => toggleStudioFocusMode(st, onRender),
    onCanvasHostRef: (el) => {
      st.canvasHostEl = el
    },
    moveSelectedAnchor: st.moveSelectedAnchor,
    onSelect: setSelection,
    onDragPointerDown: (target, event, sourceEl) =>
      startCanvasDragSession({
        st,
        baseSpec: st.history.present ?? spec,
        target,
        event,
        sourceEl,
        onCommit: (next) => commitSpec(next),
        onRender,
      }),
    onOpenMoveMenu: args.onOpenMoveMenu,
    onCanvasProbeRenderReady: (render) => {
      st.canvasProbeRender = render ?? undefined
    },
    onQuickAddField: (card, formId) => applyQuick(buildQuickFieldPatch(spec, card, formId)),
    onQuickAddButton: (card, blockId) => applyQuick(buildQuickButtonPatch(card, blockId)),
    onQuickAddColumn: (card, tableId) => applyQuick(buildQuickColumnPatch(card, tableId)),
    onMoveBlock: (c, b, d) => applyPatch({ op: 'moveBlock', cardId: c, blockId: b, direction: d }),
    onDuplicateBlock: (cardId, blockId) => duplicateSelection({ kind: 'block', cardId, blockId }),
    onDeleteBlock: (cardId, blockId) => {
      if (applyPatch({ op: 'removeBlock', cardId, blockId }, { kind: 'card', cardId })) {
        st.undoToast = { kind: 'undo', message: 'Removed block', revision: st.documentRevision }
        onRender()
      }
    },
    onOpenAddBlock: (target) =>
      openOverlay(target ? openAddBlockOverlay(target) : STUDIO_OVERLAY_NONE),
    onStepPreviewRow: (delta) => {
      stepLivePreviewRow(st, viewSpec, delta)
      onRender()
    },
    onClearPreviewData: () =>
      transitionStudioScenario(
        st,
        viewSpec,
        activeCard,
        enterpriseOne,
        'sample',
        onRender,
        args.runCardReadOnlySandboxPreview,
      ),
    inlineEditTarget: st.inlineEditTarget,
    onStartInlineEdit: (target) => {
      st.inlineEditTarget = target
      onRender()
    },
    onCommitInlineEdit: (target, rawValue) =>
      commitStudioInlineEdit(st, viewSpec, activeCard, target, rawValue, applyPatch, onRender),
    canvasInlineRenameKey: st.canvasInlineRenameKey,
    onStartCanvasRename: (key) => {
      st.canvasInlineRenameKey = key
      onRender()
    },
    onCancelCanvasRename: () => {
      st.canvasInlineRenameKey = undefined
      onRender()
    },
    onCommitCanvasRename: (target, rawValue) => {
      st.canvasInlineRenameKey = undefined
      commitCanvasInlineRename(target, rawValue, applyPatch, onRender)
    },
    createReadOnlyPreviewHost: args.createReadOnlyPreviewHost,
    renderTogglePillButton: args.renderTogglePillButton,
  }
}

export function renderConnectedWorkspace(args: StudioWorkspaceBuilderArgs) {
  const { st, spec, viewSpec, activeCard, setSelection, applyPatch, openOverlay, onRender } = args
  const selectCard = (cardId: string, closeFlowMap = false) => {
    st.activeCardId = cardId
    st.flowMapOpen = closeFlowMap ? false : st.flowMapOpen
    closeOverlayIfKind(st, 'addBlock')
    setSelection({ kind: 'card', cardId })
  }
  const closePanel = (panel: 'flowMapOpen' | 'outlineOpen') => () => {
    st[panel] = false
    onRender()
  }
  return renderStudioWorkspace({
    ...args,
    spec: viewSpec,
    selection: st.selection,
    previewState: st.previewState,
    onConnectCards: (from, to, pres) => applyPatch(connectFlowCardsPatch(viewSpec, from, to, pres)),
    outlineOpen: st.outlineOpen,
    inspectorOpen: st.inspectorOpen,
    flowMapOpen: st.flowMapOpen,
    canvasStage: activeCard ? buildCanvasStageOptions(args, activeCard) : undefined,
    onSelect: setSelection,
    onSelectCard: selectCard,
    onOpenCardCanvas: (cardId) => selectCard(cardId, true),
    onCloseFlowMap: closePanel('flowMapOpen'),
    onAddCard: () => addStudioCard(st, spec, applyPatch),
    onCloseOutline: closePanel('outlineOpen'),
    onPatch: applyPatch,
    onOpenAddBlock: (t) => openOverlay(t ? openAddBlockOverlay(t) : STUDIO_OVERLAY_NONE),
    onDuplicateSelection: args.duplicateSelection,
    onPreviewData: (entries) => {
      st.previewState = { ...st.previewState, ...entries }
      st.previewScenarioError = undefined
      st.previewRowIndex = 0
      onRender()
    },
    onOpenAddOrchestration: () => openOverlay(openAddOrchOverlay('orchestration')),
    onOpenAddDataService: () => openOverlay(openAddOrchOverlay('dataService')),
    onOpenAiPrompt: () => openOverlay(openAiPromptOverlay()),
    onOpenPatchPreview: () => openOverlay(openPatchPreviewOverlay()),
    onOpenCopilot: () => openOverlay({ kind: 'copilot' }),
    onOpenSnapshots: () => openOverlay({ kind: 'snapshots' }),
    onOpenPublish: () => openOverlay({ kind: 'publish' }),
    onOpenDriftCheck: () => openOverlay({ kind: 'drift' }),
  })
}

export function bindResponsiveOutline(
  signal: AbortSignal,
  st: StudioState,
  onRender: () => void,
): void {
  if (typeof window === 'undefined') {
    return
  }
  let wasWide = window.innerWidth >= 1240
  const onResize = () => {
    const isWide = window.innerWidth >= 1240
    if (wasWide && !isWide && st.outlineOpen) {
      st.outlineOpen = false
      onRender()
    }
    wasWide = isWide
  }
  window.addEventListener('resize', onResize)
  signal.addEventListener('abort', () => window.removeEventListener('resize', onResize), {
    once: true,
  })
}

export function applyInitialStudioPanel(st: StudioState, panel: StudioInitialPanel): void {
  if (panel === 'outline') {
    st.outlineOpen = true
    return
  }
  if (panel === 'flowMap') {
    st.flowMapOpen = true
    return
  }
  st.activeOverlay = initialStudioOverlay(panel)
}

export function renderUndoToast(
  st: StudioState,
  stepHistory: (dir: 'undo' | 'redo') => void,
  onRender: () => void,
): RemixNode {
  if (st.undoToast === undefined) {
    return null
  }
  const toast = st.undoToast
  const undoBtn =
    toast.kind === 'undo' && toast.revision === st.documentRevision && canUndo(st.history) ? (
      <Button size="sm" variant="secondary" onPress={() => stepHistory('undo')}>
        Undo
      </Button>
    ) : null
  return (
    <div role="status" mix={undoToastBar} data-studio-undo-toast="true">
      <span>{toast.message}</span>
      {undoBtn}
      <Button
        size="sm"
        variant="ghost"
        onPress={() => {
          st.undoToast = undefined
          onRender()
        }}
      >
        Dismiss
      </Button>
    </div>
  )
}

/** Live split-canvas visual builder for E1 Stacks (Outline + Live Canvas + Contextual Inspector). */
export function resolveStudioViewSpec(st: StudioState, spec: StackSpec): StackSpec {
  const validGhost =
    st.copilotGhostPreview !== undefined &&
    isSameDocumentRevision(st.copilotGhostPreview.token, st.trackedSpecId, st.documentRevision)
      ? st.copilotGhostPreview.spec
      : undefined
  return st.dragPreviewSpec ?? validGhost ?? spec
}

export function createMetadataFacadeHolder() {
  const cache = createMetadataCacheStore()
  let lastE1: EnterpriseOne | undefined
  let lastOffline: boolean | undefined
  let facade: StudioJdeMetadataFacade | undefined
  return (enterpriseOne: EnterpriseOne, offline: boolean | undefined): StudioJdeMetadataFacade => {
    if (facade === undefined || lastE1 !== enterpriseOne || lastOffline !== offline) {
      lastE1 = enterpriseOne
      lastOffline = offline
      facade = createStudioJdeMetadataFacade({ enterpriseOne, offline, cache })
    }
    return facade
  }
}

/** "Live" needs a session that is not the offline mock and an AIS connection Studio holds itself. */
export function isAisSessionLive(props: VisualStudioProps): boolean {
  return props.offline === false && props.directAisConnected === true
}
