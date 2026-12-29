import { type CanvasViewportMode } from './visual-studio-styles.ts'
import { type RemixNode } from 'remix/component'
import {
  type AiCopilotProvider,
  type DiscoveredOrchestration,
  type EnterpriseOne,
} from '@tamesystems/rondo-host'
import {
  applyStackPatch,
  lintStackScripts,
  walkBlockTree,
  type CanvasDataScenario,
  type CanvasGhostDiffStatus,
  type CanvasInlineRenameTarget,
  type LintFinding,
  type StackCard,
  type StackDragTarget,
  type StackPatch,
  type StackSelection,
  type StackSpec,
  type StudioJdeMetadataFacade,
} from '@tamesystems/rondo-stacks'
import { type IconName } from '@tamesystems/rondo-ui'
import { BLOCK_CATALOG } from './block-catalog.ts'
import {
  advanceDocumentRevision,
  createScopedAsyncGuard,
  type DocumentRevisionToken,
  type ScopedAsyncGuard,
} from './document-revision.ts'
import {
  canRedo,
  canUndo,
  createHistory,
  jumpToFutureHistory,
  jumpToPastHistory,
  pushHistory,
  redoHistory,
  replaceHistoryPresent,
  undoHistory,
} from './history.ts'
import type { AddBlockTarget, StackLifecycleActions } from './InspectorParts.tsx'
import {
  allocateUniqueColumnKey,
  allocateUniqueId,
  allocateUniqueStateKey,
  buildDuplicateSelectionPatch,
  collectAllCardFieldIds,
  collectAllStateKeys,
  collectCardButtonIdSet,
  collectTableColumnKeys,
  createStarterBlock,
  reconcileSelectionAfterSpecChange,
  selectionForFinding,
  stepUpSelection,
} from './studio-helpers.ts'
import {
  hasStudioOverlay,
  initialStudioOverlay,
  STUDIO_OVERLAY_NONE,
  type StudioActiveOverlay,
  type StudioInitialPanel,
} from './studio-overlay.ts'
import type { SimulatorCallTrace } from '../RunSimulatorBar.tsx'
import {
  type VisualStudioMenuAction,
  type VisualStudioMoveMenuAnchor,
} from './visual-studio-move-menu.tsx'
import { type VisualStudioMoveCandidate } from './visual-studio-moves.ts'

export interface VisualStudioProps {
  readonly spec: StackSpec
  readonly enterpriseOne: EnterpriseOne
  readonly offline?: boolean | undefined
  /** Whether Studio holds its own AIS connection; without it the session chip says sample data. */
  readonly directAisConnected?: boolean | undefined
  readonly initialSelection?: StackSelection | undefined
  readonly initialCardId?: string | undefined
  readonly initialViewport?: CanvasViewportMode | undefined
  readonly initialPanel?: StudioInitialPanel | undefined
  readonly initialFocusMode?: boolean | undefined
  readonly lastFailedTrace?: SimulatorCallTrace | undefined
  readonly allowedProviders?: readonly AiCopilotProvider[] | undefined
  readonly discoveredOrchestrations?: readonly DiscoveredOrchestration[] | undefined
  /** Host-verified read-only orchestration names permitted to execute live in Preview / Sandbox Live. */
  readonly verifiedReadOnlyOrchestrations?: ReadonlySet<string> | undefined
  readonly onOpenInOrchestrator?: ((orchName: string) => void) | undefined
  readonly onChange: (spec: StackSpec) => void
  readonly stackActions?: StackLifecycleActions | undefined
}

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false
  }
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
}

export interface CanvasStageOptions {
  readonly spec: StackSpec
  readonly activeCard: StackCard
  readonly enterpriseOne: EnterpriseOne
  readonly verifiedReadOnlyOrchestrations?: ReadonlySet<string> | undefined
  readonly selection: StackSelection
  readonly activeDragId?: string | undefined
  readonly previewState?: Readonly<Record<string, unknown>> | undefined
  readonly previewScenario?: CanvasDataScenario | undefined
  readonly previewScenarioBusy?: boolean | undefined
  readonly previewScenarioError?: string | undefined
  readonly previewRowIndex?: number | undefined
  readonly previewRowCount?: number | undefined
  readonly dockedPreviewOpen?: boolean | undefined
  readonly drawerContextOpen?: boolean | undefined
  readonly parentCardForDrawer?: StackCard | undefined
  readonly onChangeScenario?: ((next: CanvasDataScenario) => void) | undefined
  readonly onToggleDockedPreview?: (() => void) | undefined
  readonly onToggleDrawerContext?: (() => void) | undefined
  readonly onCanvasHostRef: (el: HTMLElement) => void
  readonly moveSelectedAnchor: { current: HTMLButtonElement | undefined }
  readonly onSelect: (next: StackSelection) => void
  readonly onDragPointerDown: (
    target: StackDragTarget,
    event: PointerEvent,
    sourceEl: HTMLElement,
  ) => void
  readonly onOpenMoveMenu?: ((target: StackDragTarget, anchor: HTMLElement) => void) | undefined
  readonly onCanvasProbeRenderReady?:
    | ((render: ((candidateSpec: StackSpec) => RemixNode) | undefined) => void)
    | undefined
  readonly onQuickAddField: (card: StackCard, formId: string) => void
  readonly onQuickAddButton: (card: StackCard, blockId: string) => void
  readonly onQuickAddColumn: (card: StackCard, tableId: string) => void
  readonly onMoveBlock?: ((cardId: string, blockId: string, direction: -1 | 1) => void) | undefined
  readonly onDuplicateBlock?: ((cardId: string, blockId: string) => void) | undefined
  readonly onDeleteBlock?: ((cardId: string, blockId: string) => void) | undefined
  readonly onOpenAddBlock: (target: AddBlockTarget | undefined) => void
  readonly onStepPreviewRow?: ((delta: -1 | 1) => void) | undefined
  readonly onClearPreviewData?: (() => void) | undefined
  readonly ghostDiff?: Readonly<Record<string, CanvasGhostDiffStatus>> | undefined
  readonly onApplyGhostPreview?: (() => void) | undefined
  readonly onExitGhostPreview?: (() => void) | undefined
  readonly canvasViewport?: CanvasViewportMode | undefined
  readonly measuredFrameWidth?: number | undefined
  readonly controlWidth: number
  readonly onControlWidth: (width: number) => void
  readonly onChangeViewport?: ((next: CanvasViewportMode) => void) | undefined
  readonly onFrameWidth: (width: number) => void
  readonly focusMode?: boolean | undefined
  readonly onToggleFocusMode?: (() => void) | undefined
  readonly inlineEditTarget?: 'stackTitle' | 'cardDesc' | undefined
  readonly onStartInlineEdit?: ((target: 'stackTitle' | 'cardDesc' | undefined) => void) | undefined
  readonly onCommitInlineEdit?:
    | ((target: 'stackTitle' | 'cardDesc', value: string) => void)
    | undefined
  readonly canvasInlineRenameKey?: string | undefined
  readonly onStartCanvasRename?: ((key: string) => void) | undefined
  readonly onCommitCanvasRename?:
    | ((target: CanvasInlineRenameTarget, nextValue: string) => void)
    | undefined
  readonly onCancelCanvasRename?: (() => void) | undefined
  readonly createReadOnlyPreviewHost: (
    e1: EnterpriseOne,
    spec: StackSpec,
    verifiedReadOnlyOrchestrations?: ReadonlySet<string>,
  ) => EnterpriseOne
  readonly renderTogglePillButton: (options: {
    readonly active: boolean
    readonly icon: IconName
    readonly label: string
    readonly ariaLabel: string
    readonly iconOnly?: boolean
    readonly onPress: () => void
  }) => RemixNode
}

export interface ShortcutHandlers {
  readonly onEscape: () => void
  readonly onCommandPalette: () => void
  readonly onToggleInspector: () => void
  readonly onOpenCopilot: () => void
  readonly onCopyBlock: () => void
  readonly onPasteBlock: () => void
  readonly onMoveKeyDown?: ((event: KeyboardEvent) => boolean) | undefined
  readonly onUndo: () => void
  readonly onRedo: () => void
  readonly onDuplicate: () => void
  readonly onDelete: () => void
}

export function buildQuickFieldPatch(
  spec: StackSpec,
  card: StackCard,
  formId: string,
): {
  readonly patch: StackPatch
  readonly next: StackSelection
} {
  const existing = collectAllCardFieldIds(card)
  const label = `Field ${existing.length + 1}`
  const fieldId = allocateUniqueId('field', label, new Set(existing))
  const stateKey = allocateUniqueStateKey(fieldId, collectAllStateKeys(spec))
  return {
    patch: {
      op: 'addFormField',
      cardId: card.id,
      formId,
      field: {
        id: fieldId,
        label,
        stateKey,
        kind: 'text',
        placeholder: 'Enter value…',
      },
    },
    next: { kind: 'field', cardId: card.id, formId, fieldId },
  }
}

export function buildQuickButtonPatch(
  card: StackCard,
  blockId: string,
): {
  readonly patch: StackPatch
  readonly next: StackSelection
} {
  const existing = collectCardButtonIdSet(card)
  const label = `Button ${existing.size + 1}`
  const buttonId = allocateUniqueId('btn', label, existing)
  return {
    patch: {
      op: 'addCardAction',
      cardId: card.id,
      blockId,
      button: {
        id: buttonId,
        label,
        variant: 'secondary',
        actions: [],
      },
    },
    next: { kind: 'action', cardId: card.id, blockId, buttonId },
  }
}

export function buildQuickColumnPatch(
  card: StackCard,
  tableId: string,
): {
  readonly patch: StackPatch
  readonly next: StackSelection
} {
  const existing = collectTableColumnKeys(card, tableId)
  const label = `Column ${existing.length + 1}`
  const colKey = allocateUniqueColumnKey(label, new Set(existing))
  return {
    patch: {
      op: 'addTableColumn',
      cardId: card.id,
      tableId,
      column: { key: colKey, label },
    },
    next: { kind: 'column', cardId: card.id, tableId, columnKey: colKey },
  }
}

export function buildNewCardPatch(spec: StackSpec): {
  readonly patch: StackPatch
  readonly cardId: string
} {
  const title = `Card ${spec.cards.length + 1}`
  const cardId = allocateUniqueId('card', title, new Set(spec.cards.map((c) => c.id)))
  return {
    cardId,
    patch: {
      op: 'addCard',
      card: { id: cardId, title, blocks: [createStarterBlock('form', [])] },
    },
  }
}

export interface StudioWorkspaceProps {
  readonly spec: StackSpec
  readonly activeCard: StackCard | undefined
  readonly enterpriseOne: EnterpriseOne
  readonly verifiedReadOnlyOrchestrations?: ReadonlySet<string> | undefined
  readonly metadataFacade: StudioJdeMetadataFacade
  readonly selection: StackSelection
  readonly previewState?: Readonly<Record<string, unknown>> | undefined
  readonly onConnectCards: (
    fromCardId: string,
    toCardId: string,
    presentation: 'card' | 'drawer',
  ) => void
  readonly onOpenInOrchestrator?: ((orchName: string) => void) | undefined
  readonly outlineOpen: boolean
  readonly inspectorOpen: boolean
  readonly flowMapOpen: boolean
  readonly canvasStage: CanvasStageOptions | undefined
  readonly onSelect: (next: StackSelection) => void
  readonly onSelectCard: (cardId: string) => void
  readonly onOpenCardCanvas: (cardId: string) => void
  readonly onCloseFlowMap: () => void
  readonly onAddCard: () => void
  readonly onCloseOutline: () => void
  readonly onPatch: (patch: StackPatch, nextSelection?: StackSelection) => void
  readonly onOpenAddBlock: (target: AddBlockTarget | undefined) => void
  readonly onDuplicateSelection: (selection: StackSelection) => void
  readonly onPreviewData: (entries: Readonly<Record<string, unknown>>) => void
  readonly onOpenAddOrchestration: () => void
  readonly onOpenAddDataService: () => void
  readonly onOpenAiPrompt: () => void
  readonly onOpenPatchPreview: () => void
  readonly onOpenCopilot: () => void
  readonly onOpenSnapshots: () => void
  readonly onOpenPublish: () => void
  readonly onOpenDriftCheck: () => void
  readonly stackActions?: StackLifecycleActions | undefined
}

export interface StudioMoveMenuState {
  readonly ticket: DocumentRevisionToken
  readonly dragKey: string | undefined
  readonly selection: StackSelection
  readonly candidates: readonly VisualStudioMoveCandidate[]
  readonly actions: readonly VisualStudioMenuAction[]
  readonly anchor: VisualStudioMoveMenuAnchor
  readonly label: string
  focusedItemId: string | undefined
  focusPending: boolean
}

export interface PendingSandboxRequest {
  readonly token: DocumentRevisionToken
  readonly cardId: string
  readonly seq: number
}

export type StudioStatusToast =
  | { readonly kind: 'notice'; readonly message: string }
  | { readonly kind: 'undo'; readonly message: string; readonly revision: number }

export interface StudioState {
  history: ReturnType<typeof createHistory<StackSpec | undefined>>
  trackedSpecId: string
  documentRevision: number
  previewScenarioSeq: number
  activeCardId: string
  selection: StackSelection
  previewState: Readonly<Record<string, unknown>> | undefined
  previewScenario: CanvasDataScenario
  pendingSandboxRequest: PendingSandboxRequest | undefined
  previewScenarioError: string | undefined
  dockedPreviewOpen: boolean
  drawerContextOpen: boolean
  previewRowIndex: number
  dragPreviewSpec: StackSpec | undefined
  copilotGhostPreview:
    | {
        readonly spec: StackSpec
        readonly diff: Readonly<Record<string, CanvasGhostDiffStatus>>
        readonly token: DocumentRevisionToken
      }
    | undefined
  activeDragId: string | undefined
  disposeActiveDrag: (() => void) | undefined
  generateCardGuard: ScopedAsyncGuard
  dragGuard: ScopedAsyncGuard
  scriptLintGuard: ScopedAsyncGuard
  canvasHostEl: HTMLElement | undefined
  moveSelectedAnchor: { current: HTMLButtonElement | undefined }
  canvasProbeRender: ((candidateSpec: StackSpec) => RemixNode) | undefined
  moveMenu: StudioMoveMenuState | undefined
  moveAnnouncement: string | undefined
  ownerSignal?: AbortSignal | undefined
  outlineOpen: boolean
  inspectorOpen: boolean
  focusMode: boolean
  savedRailsBeforeFocus: { readonly outline: boolean; readonly inspector: boolean } | undefined
  flowMapOpen: boolean
  canvasViewport: CanvasViewportMode
  measuredFrameWidth: number | undefined
  controlWidth: number
  inlineEditTarget: 'stackTitle' | 'cardDesc' | undefined
  canvasInlineRenameKey: string | undefined
  activeOverlay: StudioActiveOverlay
  undoToast: StudioStatusToast | undefined
  patchError: string | undefined
  scriptSig: string
  scriptFindings: readonly LintFinding[]
}

export function studioScope(st: StudioState, ownerKey: string) {
  return { documentId: st.trackedSpecId, revision: st.documentRevision, ownerKey }
}

export function clearActiveDrag(st: StudioState): void {
  st.dragGuard.invalidate()
  st.dragPreviewSpec = st.activeDragId = undefined
  st.disposeActiveDrag?.()
  st.disposeActiveDrag = undefined
}

export function resetStudioOverlays(st: StudioState): void {
  st.patchError = undefined
  st.flowMapOpen = false
  st.activeOverlay = STUDIO_OVERLAY_NONE
  st.copilotGhostPreview = undefined
  st.undoToast = undefined
  st.previewState = undefined
  st.previewScenario = 'sample'
  st.pendingSandboxRequest = undefined
  st.previewScenarioError = undefined
  st.dockedPreviewOpen = false
  st.drawerContextOpen = false
  st.previewRowIndex = 0
  st.moveMenu = undefined
  st.moveAnnouncement = undefined
  st.scriptSig = ''
  st.scriptFindings = []
  clearActiveDrag(st)
}

export function selectInitialStudioCard(st: StudioState, spec: StackSpec): void {
  const initialCard = spec.cards.find((c) => c.id === spec.initialCard) ?? spec.cards[0]
  st.activeCardId = initialCard?.id ?? ''
  st.selection = initialCard ? { kind: 'card', cardId: initialCard.id } : { kind: 'stack' }
}

export function applyStudioHistoryTransition(
  st: StudioState,
  nextHistory: ReturnType<typeof createHistory<StackSpec | undefined>>,
  onChange?: (spec: StackSpec) => void,
  onRender?: () => void,
  nextSelection?: StackSelection,
): void {
  st.history = nextHistory
  st.patchError = st.copilotGhostPreview = st.undoToast = undefined
  st.documentRevision = advanceDocumentRevision(st.documentRevision)
  clearActiveDrag(st)
  const present = nextHistory.present
  if (present !== undefined) {
    st.selection = reconcileSelectionAfterSpecChange(present, nextSelection ?? st.selection)
    if ('cardId' in st.selection) {
      st.activeCardId = st.selection.cardId
    } else if (!present.cards.some((c) => c.id === st.activeCardId)) {
      st.activeCardId =
        (present.cards.find((c) => c.id === present.initialCard) ?? present.cards[0])?.id ?? ''
    }
    onChange?.(present)
  }
  onRender?.()
}

export function syncStudioState(st: StudioState, spec: StackSpec): void {
  if (st.trackedSpecId !== spec.meta.id || st.history.present === undefined) {
    st.trackedSpecId = spec.meta.id
    st.documentRevision = advanceDocumentRevision(st.documentRevision)
    st.previewScenarioSeq += 1
    st.history = createHistory<StackSpec | undefined>(spec)
    selectInitialStudioCard(st, spec)
    resetStudioOverlays(st)
    return
  }
  if (st.history.present !== spec) {
    applyStudioHistoryTransition(st, replaceHistoryPresent(st.history, spec))
  } else if (!spec.cards.some((c) => c.id === st.activeCardId)) {
    selectInitialStudioCard(st, spec)
  }
}

export function createInitialStudioState(props?: Partial<VisualStudioProps>): StudioState {
  const focusMode = props?.initialFocusMode === true
  const initialPanel = props?.initialPanel
  const defaultOutline =
    initialPanel === 'outline'
      ? true
      : !focusMode && (typeof window !== 'undefined' ? window.innerWidth >= 1240 : false)
  return {
    history: createHistory<StackSpec | undefined>(undefined),
    trackedSpecId: '',
    documentRevision: 0,
    previewScenarioSeq: 0,
    activeCardId: props?.initialCardId ?? '',
    selection: { kind: 'stack' },
    previewState: undefined,
    previewScenario: 'sample',
    pendingSandboxRequest: undefined,
    previewScenarioError: undefined,
    dockedPreviewOpen: false,
    drawerContextOpen: false,
    previewRowIndex: 0,
    dragPreviewSpec: undefined,
    copilotGhostPreview: undefined,
    activeDragId: undefined,
    disposeActiveDrag: undefined,
    generateCardGuard: createScopedAsyncGuard(),
    dragGuard: createScopedAsyncGuard(),
    scriptLintGuard: createScopedAsyncGuard(),
    canvasHostEl: undefined,
    moveSelectedAnchor: { current: undefined },
    canvasProbeRender: undefined,
    moveMenu: undefined,
    moveAnnouncement: undefined,
    outlineOpen: defaultOutline,
    inspectorOpen: !focusMode && (typeof window === 'undefined' || window.innerWidth > 1000),
    focusMode,
    savedRailsBeforeFocus: undefined,
    flowMapOpen: initialPanel === 'flowMap',
    canvasViewport: props?.initialViewport ?? 'full',
    measuredFrameWidth: undefined,
    controlWidth: Infinity,
    inlineEditTarget: undefined,
    canvasInlineRenameKey: undefined,
    activeOverlay: initialStudioOverlay(initialPanel),
    undoToast: undefined,
    patchError: undefined,
    scriptSig: '',
    scriptFindings: [],
  }
}

export function dismissStudioPopovers(st: StudioState, onRender: () => void): void {
  if (st.activeOverlay.kind === 'preflight' || st.activeOverlay.kind === 'history') {
    st.activeOverlay = STUDIO_OVERLAY_NONE
    onRender()
  }
}

export function dismissStudioMoveMenu(st: StudioState, onRender: () => void): void {
  if (st.moveMenu !== undefined) {
    st.moveMenu = undefined
    onRender()
  }
}

export function hasOpenStudioOverlay(st: StudioState): boolean {
  return hasStudioOverlay(st.activeOverlay)
}

export function closeStudioOverlay(st: StudioState): void {
  st.activeOverlay = STUDIO_OVERLAY_NONE
  st.copilotGhostPreview = undefined
}

export function handleStudioEscape(st: StudioState): void {
  if (st.moveMenu !== undefined) {
    st.moveMenu = undefined
    return
  }
  if (st.inlineEditTarget !== undefined || st.canvasInlineRenameKey !== undefined) {
    st.inlineEditTarget = undefined
    st.canvasInlineRenameKey = undefined
    return
  }
  if (hasOpenStudioOverlay(st)) {
    closeStudioOverlay(st)
    return
  }
  if (st.flowMapOpen) {
    st.flowMapOpen = false
    return
  }
  st.selection = stepUpSelection(st.selection)
}

export function toggleStudioOutline(st: StudioState, onRender?: () => void): void {
  st.outlineOpen = !st.outlineOpen
  st.focusMode &&= !st.outlineOpen
  onRender?.()
}
export function toggleStudioInspector(st: StudioState, onRender: () => void): void {
  st.inspectorOpen = !st.inspectorOpen
  st.focusMode &&= !st.inspectorOpen
  onRender()
}
export function addStudioCard(
  st: StudioState,
  spec: StackSpec,
  applyPatch: (patch: StackPatch, nextSelection?: StackSelection) => void,
): void {
  const { patch, cardId } = buildNewCardPatch(spec)
  st.activeCardId = cardId
  applyPatch(patch, { kind: 'card', cardId })
}

export function stepStudioHistory(
  st: StudioState,
  direction: 'undo' | 'redo',
  onChange: (spec: StackSpec) => void,
  onRender: () => void,
): void {
  const allowed = direction === 'undo' ? canUndo(st.history) : canRedo(st.history)
  if (!allowed) {
    return
  }
  const next = direction === 'undo' ? undoHistory(st.history) : redoHistory(st.history)
  applyStudioHistoryTransition(st, next, onChange, onRender)
}

export function jumpToPreflightFinding(
  st: StudioState,
  viewSpec: StackSpec,
  finding: Parameters<typeof selectionForFinding>[1],
  setSelection: (next: StackSelection) => void,
): void {
  const target = selectionForFinding(viewSpec, finding)
  st.activeCardId = target.cardId ?? st.activeCardId
  closeStudioOverlay(st)
  setSelection(target.selection)
}

export const PATCH_LABELS: Record<StackPatch['op'], string> = {
  setMeta: 'Updated app settings',
  addCard: 'Added card',
  updateCard: 'Updated card',
  removeCard: 'Removed card',
  reorderCard: 'Reordered cards',
  addBlock: 'Added block',
  updateBlock: 'Updated block',
  removeBlock: 'Removed block',
  moveBlock: 'Moved block',
  reorderBlock: 'Reordered blocks',
  moveBlockToContainer: 'Moved block into section',
  addFormField: 'Added form field',
  updateFormField: 'Updated form field',
  removeFormField: 'Removed form field',
  moveFormField: 'Moved form field',
  reorderFormField: 'Reordered form fields',
  transferFormField: 'Moved field to another form',
  addTableColumn: 'Added table column',
  addTableColumns: 'Added table columns',
  updateTableColumn: 'Updated table column',
  removeTableColumn: 'Removed table column',
  moveTableColumn: 'Moved table column',
  reorderTableColumn: 'Reordered table columns',
  addCardAction: 'Added action button',
  updateActionButton: 'Updated action button',
  removeActionButton: 'Removed action button',
  setOrchestration: 'Updated JDE binding',
  removeOrchestration: 'Removed JDE binding',
  setScript: 'Updated script',
  removeScript: 'Removed script',
  setInitialValue: 'Updated initial state',
  setUrlParams: 'Updated URL parameters',
  setCafeOneParams: 'Updated CafeOne interconnects',
  setTag: 'Updated PLC tag declaration',
  removeTag: 'Removed PLC tag declaration',
  setResource: 'Updated reactive resource',
  removeResource: 'Removed reactive resource',
  setSignal: 'Updated live signal',
  removeSignal: 'Removed live signal',
  setTransaction: 'Updated durable transaction',
  removeTransaction: 'Removed durable transaction',
  setApprovalPolicy: 'Updated approval policy',
  removeApprovalPolicy: 'Removed approval policy',
  setDerived: 'Updated derived calculation',
  removeDerived: 'Removed derived calculation',
}

export function describeTitleRenamePatch(
  patch: StackPatch,
  baseSpec: StackSpec,
): string | undefined {
  if (patch.op === 'updateCard' && patch.title?.trim()) {
    const prevTitle = baseSpec.cards.find((c) => c.id === patch.cardId)?.title
    const nextTitle = patch.title.trim()
    return prevTitle && prevTitle !== nextTitle
      ? `Renamed card · "${prevTitle}" → "${nextTitle}"`
      : `Renamed card · "${nextTitle}"`
  }
  if (patch.op === 'setMeta' && patch.title?.trim()) {
    const prevTitle = baseSpec.meta.title
    const nextTitle = patch.title.trim()
    return prevTitle !== nextTitle
      ? `Renamed Stack · "${prevTitle}" → "${nextTitle}"`
      : `Renamed Stack · "${nextTitle}"`
  }
  return undefined
}

export function describePatchLabel(patch: StackPatch, baseSpec: StackSpec): string {
  const rename = describeTitleRenamePatch(patch, baseSpec)
  if (rename) {
    return rename
  }
  if (patch.op === 'addBlock') {
    return `Added block · ${BLOCK_CATALOG[patch.block.kind].label}`
  }
  if (patch.op === 'addFormField') {
    return `Added field · "${patch.field.label}"`
  }
  if (patch.op === 'addTableColumn') {
    return `Added column · "${patch.column.label}"`
  }
  if (patch.op === 'addCard') {
    return `Added card · "${patch.card.title}"`
  }
  return PATCH_LABELS[patch.op]
}

export function jumpStudioHistory(
  st: StudioState,
  target: { readonly kind: 'past' | 'future'; readonly index: number },
  onChange: (spec: StackSpec) => void,
  onRender: () => void,
): void {
  const next =
    target.kind === 'past'
      ? jumpToPastHistory(st.history, target.index)
      : jumpToFutureHistory(st.history, target.index)
  closeStudioOverlay(st)
  applyStudioHistoryTransition(st, next, onChange, onRender)
}

export function patchCoalesceKey(patch: StackPatch): string | undefined {
  if (patch.op === 'updateCard') {
    const keys = Object.keys(patch).sort().join(',')
    return `updateCard:${patch.cardId}:${keys}`
  }
  if (patch.op === 'setMeta') {
    return `setMeta:${Object.keys(patch).sort().join(',')}`
  }
  if (patch.op === 'updateBlock') {
    return `updateBlock:${patch.cardId}:${patch.blockId}`
  }
  if (patch.op === 'updateFormField') {
    return `updateFormField:${patch.cardId}:${patch.formId}:${patch.fieldId}`
  }
  if (patch.op === 'updateTableColumn') {
    return `updateTableColumn:${patch.cardId}:${patch.tableId ?? ''}:${patch.columnKey}`
  }
  return undefined
}

export function commitStudioSpec(
  st: StudioState,
  nextSpec: StackSpec,
  onChange: (spec: StackSpec) => void,
  onRender: () => void,
  nextSelection?: StackSelection,
  label?: string,
  coalesceKey?: string,
): void {
  const next = pushHistory(st.history, nextSpec, label, coalesceKey)
  applyStudioHistoryTransition(st, next, onChange, onRender, nextSelection)
}

export function applyStudioPatch(
  st: StudioState,
  baseSpec: StackSpec,
  patch: StackPatch,
  onChange: (spec: StackSpec) => void,
  onRender: () => void,
  nextSelection?: StackSelection,
): boolean {
  const res = applyStackPatch(baseSpec, patch)
  if (!res.ok) {
    st.patchError = res.errors.join(' ')
    onRender()
    return false
  }
  commitStudioSpec(
    st,
    res.spec,
    onChange,
    onRender,
    nextSelection,
    describePatchLabel(patch, baseSpec),
    patchCoalesceKey(patch),
  )
  return true
}

export function openStudioOverlay(
  st: StudioState,
  overlay: StudioActiveOverlay,
  onRender: () => void,
): void {
  if (overlay.kind !== 'copilot') {
    st.copilotGhostPreview = undefined
  }
  st.activeOverlay = overlay
  onRender()
}

export function closeOverlayIfKind(
  st: StudioState,
  kind: StudioActiveOverlay['kind'],
  onRender?: () => void,
): void {
  if (st.activeOverlay.kind === kind) {
    st.activeOverlay = STUDIO_OVERLAY_NONE
    onRender?.()
  }
}

export function computePreviewRowCount(
  previewState: Readonly<Record<string, unknown>> | undefined,
): number {
  if (!previewState) {
    return 0
  }
  for (const val of Object.values(previewState)) {
    if (Array.isArray(val) && val.length > 0) {
      return val.length
    }
  }
  return 0
}

export function stepLivePreviewRow(st: StudioState, spec: StackSpec, delta: -1 | 1): void {
  if (!st.previewState) {
    return
  }
  const count = computePreviewRowCount(st.previewState)
  if (count <= 1) {
    return
  }
  const nextIndex = (st.previewRowIndex + delta + count) % count
  st.previewRowIndex = nextIndex
  const nextPreview: Record<string, unknown> = { ...st.previewState }
  for (const card of spec.cards) {
    walkBlockTree(card.blocks, (block) => {
      if (block.kind === 'table' && block.selectStateKey) {
        const rows = nextPreview[block.rowsPath]
        if (Array.isArray(rows) && rows[nextIndex] !== undefined) {
          nextPreview[block.selectStateKey] = rows[nextIndex]
        }
      }
    })
  }
  st.previewState = nextPreview
}

export function runDuplicateAction(
  st: StudioState,
  baseSpec: StackSpec,
  targetSelection: StackSelection,
  applyPatch: (patch: StackPatch, nextSelection?: StackSelection) => void,
): void {
  const plan = buildDuplicateSelectionPatch(baseSpec, targetSelection)
  if (!plan) {
    return
  }
  if (plan.nextCardId) {
    st.activeCardId = plan.nextCardId
  }
  applyPatch(plan.patch, plan.nextSelection)
}

export function syncScriptLint(
  st: StudioState,
  viewSpec: StackSpec,
  queueTask: (fn: () => void) => void,
  onRender: () => void,
): void {
  const nextScriptSig = JSON.stringify(viewSpec.scripts ?? {})
  const nextKey = `${st.trackedSpecId}\0${nextScriptSig}`
  if (nextKey === st.scriptSig) {
    return
  }
  st.scriptSig = nextKey
  st.scriptFindings = []
  st.scriptLintGuard.invalidate()
  if (Object.keys(viewSpec.scripts ?? {}).length === 0) {
    return
  }
  const token = st.scriptLintGuard.begin(studioScope(st, nextScriptSig))
  queueTask(() => {
    void lintStackScripts(viewSpec).then((results) => {
      if (
        !st.ownerSignal?.aborted &&
        st.scriptLintGuard.isCurrent(token, studioScope(st, nextScriptSig))
      ) {
        st.scriptFindings = results
        onRender()
      }
    })
  })
}

export interface StudioWorkspaceBuilderArgs {
  readonly st: StudioState
  readonly spec: StackSpec
  readonly viewSpec: StackSpec
  readonly activeCard: StackCard | undefined
  readonly enterpriseOne: EnterpriseOne
  readonly verifiedReadOnlyOrchestrations?: ReadonlySet<string> | undefined
  readonly metadataFacade: StudioJdeMetadataFacade
  readonly onOpenInOrchestrator?: ((orchName: string) => void) | undefined
  readonly stackActions: VisualStudioProps['stackActions']
  readonly setSelection: (next: StackSelection) => void
  readonly commitSpec: (nextSpec: StackSpec, nextSelection?: StackSelection) => void
  readonly applyPatch: (patch: StackPatch, nextSelection?: StackSelection) => boolean
  readonly duplicateSelection: (target: StackSelection) => void
  readonly openOverlay: (overlay: StudioActiveOverlay) => void
  readonly onOpenMoveMenu: (target: StackDragTarget, anchor: HTMLElement) => void
  readonly onRender: () => void
  readonly createReadOnlyPreviewHost: CanvasStageOptions['createReadOnlyPreviewHost']
  readonly renderTogglePillButton: CanvasStageOptions['renderTogglePillButton']
  readonly runCardReadOnlySandboxPreview: (
    spec: StackSpec,
    card: StackCard,
    enterpriseOne: EnterpriseOne,
    verifiedReadOnlyOrchestrations?: ReadonlySet<string>,
  ) => Promise<{ readonly entries: Record<string, unknown>; readonly error?: string | undefined }>
}
