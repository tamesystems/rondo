import { css, on, ref, type Handle, type RemixNode } from 'remix/component'

import {
  CAPABILITIES_SERVICE,
  DATA_SERVICE,
  DATA_SERVICE_NEXT,
  DISCOVER_SERVICE,
  fetchJargonLabels,
  FORM_SERVICE,
  JARGON_SERVICE,
  MEDIA_OBJECT_DOWNLOAD_SERVICE,
  MEDIA_OBJECT_LIST_SERVICE,
  MEDIA_OBJECT_TEXT_SERVICE,
  NOTIFICATIONS_SERVICE,
  REPORT_DOWNLOAD_SERVICE,
  REPORT_STATUS_SERVICE,
  WATCHLIST_SERVICE,
  WIDGET_DISCOVERY_SERVICE,
  WIDGET_EXECUTE_SERVICE,
  type EnterpriseOne,
  type OrchestrationClient,
} from '@tamesystems/rondo-host'
import {
  applyGeneratedCardToSpec,
  applyStackPatch,
  buildStackCatalogPrompt,
  createMetadataCacheStore,
  createStudioJdeMetadataFacade,
  detectReplyShape,
  evaluateExpr,
  findBlockInTree,
  generateCardFromOrchestration,
  invokeQuery,
  lintStackScripts,
  lintStackSpec,
  readPath,
  StackRenderer,
  walkBlockTree,
  type CanvasDataScenario,
  type CanvasGhostDiffStatus,
  type CanvasInlineRenameTarget,
  type EvalContext,
  type InvokeQueryResult,
  type LintFinding,
  type StackAction,
  type StackBlock,
  type StackCanvasEditor,
  type StackCard,
  type StackDragTarget,
  type StackPatch,
  type StackSelection,
  type StackSpec,
  type StudioJdeMetadataFacade,
} from '@tamesystems/rondo-stacks'
import {
  Banner,
  Button,
  color,
  elevation,
  font,
  Icon,
  ModalDialog,
  muted,
  observeResize,
  requestRender,
  SegmentedControl,
  Select,
  TextInput,
  tokens,
  visuallyHidden,
  type IconName,
  zIndex,
  typeScale,
} from '@tamesystems/rondo-ui'

import {
  AddOrchestrationModal,
  applyDetectedOrchestrationToSpec,
} from './AddOrchestrationModal.tsx'
import { AiCopilotDrawer } from './AiCopilotDrawer.tsx'
import {
  BLOCK_CATALOG,
  BLOCK_CATEGORIES,
  BLOCK_PICKER_OPTIONS,
  blockStarterAvailability,
  type BlockPickerOption,
} from './block-catalog.ts'
import { BlockMiniPreview, blockMiniTrigger } from './BlockMiniPreview.tsx'
import { CommandPaletteModal, type PaletteCommand } from './CommandPaletteModal.tsx'
import { createDomSampler, d, startDeclarativeDrag, type Candidate } from './declarative-drag.ts'
import {
  advanceDocumentRevision,
  captureDocumentRevision,
  createScopedAsyncGuard,
  isSameDocumentRevision,
  type DocumentRevisionToken,
  type ScopedAsyncGuard,
  type ScopedAsyncToken,
} from './document-revision.ts'
import { DriftCheckModal } from './DriftCheckModal.tsx'
import { extractCardFlowGraph, renderFlowMapView } from './FlowMapView.tsx'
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
import { PatchPreviewModal } from './PatchPreviewModal.tsx'
import { SnapshotsModal } from './SnapshotsModal.tsx'
import {
  allocateUniqueColumnKey,
  allocateUniqueId,
  allocateUniqueStateKey,
  applyAutoFixAllFindings,
  buildDeleteSelectionPatch,
  buildDuplicateSelectionPatch,
  buildPasteBlockPatch,
  buildQuickFixForFinding,
  collectAllCardFieldIds,
  collectAllStateKeys,
  collectBlockIds,
  collectCardButtonIdSet,
  collectTableColumnKeys,
  createStarterBlock,
  reconcileSelectionAfterSpecChange,
  resolveStudioScenarioEffectMode,
  selectionForFinding,
  stepUpSelection,
} from './studio-helpers.ts'
import {
  hasStudioOverlay,
  initialStudioOverlay,
  openAddBlockOverlay,
  openAddOrchOverlay,
  openAiPromptOverlay,
  openPatchPreviewOverlay,
  STUDIO_OVERLAY_NONE,
  toggleSimpleStudioOverlay,
  type StudioActiveOverlay,
  type StudioInitialPanel,
} from './studio-overlay.ts'
import { StudioInspector } from './StudioInspector.tsx'
import { StudioOutlineRail } from './StudioOutlineRail.tsx'
import { renderCardPills, StudioTopBar } from './StudioTopBar.tsx'
import type { SimulatorCallTrace } from '../RunSimulatorBar.tsx'
import { PublishPlayerModal } from '../PublishPlayerModal.tsx'
import {
  menuActionItemId,
  renderVisualStudioMoveMenu,
  type VisualStudioMenuAction,
  type VisualStudioMoveMenuAnchor,
} from './visual-studio-move-menu.tsx'
import {
  buildVisualStudioMovePlan,
  chooseNeighbourCandidate,
  commitVisualStudioMove,
  dragTargetFromKey,
  dragTargetFromSelection,
  selectionFromDragTarget,
  type VisualStudioMoveCandidate,
  type VisualStudioMoveCommand,
} from './visual-studio-moves.ts'
import { renderVisualStudioCanvasSurface } from './visual-studio-surface.tsx'

export type { StudioInitialPanel } from './studio-overlay.ts'

interface VisualStudioProps {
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
  readonly onOpenInOrchestrator?: ((orchName: string) => void) | undefined
  readonly onChange: (spec: StackSpec) => void
  readonly stackActions?: StackLifecycleActions | undefined
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false
  }
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
}

interface BlockPickerOptionCardProps {
  readonly option: BlockPickerOption
  readonly spec: StackSpec
  readonly onPick: (kind: StackBlock['kind'], references: Readonly<Record<string, string>>) => void
}

function BlockPickerOptionCard(handle: Handle<BlockPickerOptionCardProps>) {
  let selected: Readonly<Record<string, string>> = {}
  return () => {
    const { option, spec, onPick } = handle.props
    const availability = blockStarterAvailability(option.kind, spec)
    const disabled = !availability.available
    const choices = disabled ? [] : availability.choices
    const references: Record<string, string> = {}
    for (const choice of choices) {
      references[choice.field] = selected[choice.field] ?? choice.options[0]?.value ?? ''
    }
    const button = (
      <button
        type="button"
        data-block-picker-option={option.kind}
        disabled={disabled}
        aria-disabled={disabled ? 'true' : undefined}
        mix={
          disabled
            ? [pickerOption, pickerOptionDisabled]
            : [pickerOption, blockMiniTrigger, on('click', () => onPick(option.kind, references))]
        }
      >
        <BlockMiniPreview kind={option.kind} />
        <span mix={pickerOptTop}>
          <span mix={pickerIconWrap}>
            <Icon name={option.icon} size={14} color={color.brand} />
          </span>
          <span mix={pickerOptTitle}>{option.label}</span>
        </span>
        <span mix={pickerOptDesc}>{option.description}</span>
        {disabled ? (
          <span mix={pickerReason} data-block-picker-reason>
            {availability.reason}
          </span>
        ) : null}
      </button>
    )
    if (choices.length === 0) {
      return button
    }
    return (
      <div data-block-picker-option={option.kind} mix={pickerOptionCard}>
        {button}
        {choices.map((choice) => (
          <label key={choice.field} mix={pickerRefRow}>
            <span mix={pickerRefLabel}>{choice.label}</span>
            <Select
              ariaLabel={`${option.label}: ${choice.label}`}
              value={references[choice.field] ?? ''}
              options={choice.options}
              size="xs"
              onChange={(value) => {
                selected = { ...selected, [choice.field]: value }
                requestRender(handle)
              }}
            />
          </label>
        ))}
      </div>
    )
  }
}

function renderBlockPicker(
  target: AddBlockTarget,
  spec: StackSpec,
  onPick: (kind: StackBlock['kind'], references: Readonly<Record<string, string>>) => void,
  onClose: () => void,
): RemixNode {
  const heading = target.label ? `Add a block to ${target.label}` : 'Add a block'
  const regionLabel = target.label ? `Add a block to ${target.label}` : 'Add a block to this card'
  return (
    <ModalDialog
      title={heading}
      subtitle="Choose a visual block to insert into this card."
      size="xl"
      onCancel={onClose}
      footer={
        <Button size="sm" variant="secondary" onPress={onClose}>
          Close
        </Button>
      }
    >
      <div role="region" aria-label={regionLabel} mix={pickerGroups}>
        {BLOCK_CATEGORIES.map((category) => {
          const templates = BLOCK_PICKER_OPTIONS.filter((tpl) => tpl.category === category)
          return (
            <div key={category} mix={pickerGroup}>
              <span mix={pickerGroupLabel}>{category}</span>
              <div mix={templates.length === 5 ? pickerGridFive : pickerGrid}>
                {templates.map((tpl) => (
                  <BlockPickerOptionCard key={tpl.kind} option={tpl} spec={spec} onPick={onPick} />
                ))}
              </div>
            </div>
          )
        })}
      </div>
    </ModalDialog>
  )
}

function renderAiPromptModal(
  spec: StackSpec,
  copied: boolean,
  onCopy: () => void,
  onClose: () => void,
): RemixNode {
  const prompt = buildStackCatalogPrompt({ currentSpec: spec })
  return (
    <ModalDialog
      title="AI catalog prompt"
      onCancel={onClose}
      footer={
        <>
          <Button size="sm" variant="secondary" onPress={onClose}>
            Close
          </Button>
          <Button size="sm" variant="primary" onPress={onCopy}>
            {copied ? 'Copied prompt' : 'Copy prompt'}
          </Button>
        </>
      }
    >
      <p mix={[muted, modalHint]}>
        Paste this prompt into an AI assistant to generate a ready-to-import app definition for your
        JD Edwards orchestrations.
      </p>
      <pre mix={promptPre}>{prompt}</pre>
    </ModalDialog>
  )
}

interface CanvasStageOptions {
  readonly spec: StackSpec
  readonly activeCard: StackCard
  readonly enterpriseOne: EnterpriseOne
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
}

function renderLivePreviewBanner(options: {
  readonly previewState: Readonly<Record<string, unknown>> | undefined
  readonly busy?: boolean | undefined
  readonly rowIndex: number
  readonly rowCount: number
  readonly onStepRow?: ((delta: -1 | 1) => void) | undefined
  readonly onClear?: (() => void) | undefined
}): RemixNode {
  const hasLiveData =
    options.previewState !== undefined && Object.keys(options.previewState).length > 0
  if ((!hasLiveData && options.busy !== true) || !options.onClear) {
    return null
  }
  return (
    <div mix={livePreviewStrip}>
      <span mix={livePreviewLabel}>
        <Icon name="activity" size={13} color={color.brand} />
        {options.busy === true && !hasLiveData
          ? 'Loading live JD Edwards data…'
          : 'Previewing live JD Edwards data'}
      </span>
      <div mix={livePreviewControls}>
        {hasLiveData && options.rowCount > 1 && options.onStepRow ? (
          <div mix={rowStepper} role="group" aria-label="Preview row switcher">
            <button
              type="button"
              aria-label="Previous live preview row"
              mix={[rowStepBtn, on('click', () => options.onStepRow?.(-1))]}
            >
              <Icon name="chevronLeft" size={12} />
            </button>
            <span mix={rowStepText}>{`Row ${options.rowIndex + 1} / ${options.rowCount}`}</span>
            <button
              type="button"
              aria-label="Next live preview row"
              mix={[rowStepBtn, on('click', () => options.onStepRow?.(1))]}
            >
              <Icon name="chevronRight" size={12} />
            </button>
          </div>
        ) : null}
        <Button size="sm" variant="ghost" onPress={options.onClear}>
          Reset to sample data
        </Button>
      </div>
    </div>
  )
}

function renderSandboxErrorBanner(options: {
  readonly error: string | undefined
  readonly busy?: boolean | undefined
  readonly previewState: Readonly<Record<string, unknown>> | undefined
  readonly onReset: (() => void) | undefined
}): RemixNode {
  if (!options.error) {
    return null
  }
  const hasLiveBanner =
    options.busy === true ||
    (options.previewState !== undefined && Object.keys(options.previewState).length > 0)
  return (
    <div data-studio-sandbox-error="true">
      <Banner
        tone="danger"
        headline="Sandbox live query could not load data"
        guidance={options.error}
        action={
          !hasLiveBanner && options.onReset ? (
            <Button size="sm" variant="ghost" onPress={options.onReset}>
              Reset to sample data
            </Button>
          ) : undefined
        }
      />
    </div>
  )
}

function renderInlineHeaderInput(
  initialValue: string,
  ariaLabel: string,
  styleMix: ReturnType<typeof css>,
  onCommit: (value: string) => void,
  onCancel: () => void,
): RemixNode {
  let committed = false
  const finish = (value: string) => {
    if (committed) {
      return
    }
    committed = true
    onCommit(value)
  }
  return (
    <span mix={styleMix}>
      <TextInput
        type="text"
        size="xs"
        ariaLabel={ariaLabel}
        value={initialValue}
        onInputRef={(el) => {
          queueMicrotask(() => {
            el.focus()
            el.select()
          })
        }}
        onBlur={(event) => finish((event.currentTarget as HTMLInputElement).value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            event.stopPropagation()
            finish((event.currentTarget as HTMLInputElement).value)
          } else if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            committed = true
            onCancel()
          }
        }}
      />
    </span>
  )
}

function renderStackTitleHeader(
  spec: StackSpec,
  hideDuplicateDesc: boolean,
  stackSelected: boolean,
  editing: boolean,
  onSelect: (next: StackSelection) => void,
  onStartInlineEdit?: (target: 'stackTitle' | 'cardDesc' | undefined) => void,
  onCommitInlineEdit?: (target: 'stackTitle' | 'cardDesc', value: string) => void,
): RemixNode {
  if (editing && onCommitInlineEdit && onStartInlineEdit) {
    return (
      <div mix={[headerTargetBtn, headerTargetSelected]}>
        {renderInlineHeaderInput(
          spec.meta.title,
          'Edit app title inline',
          inlineTitleInput,
          (val) => onCommitInlineEdit('stackTitle', val),
          () => onStartInlineEdit(undefined),
        )}
      </div>
    )
  }
  return (
    <button
      type="button"
      title="Double-click to rename app inline"
      aria-label={`Select app ${spec.meta.title}`}
      mix={[
        headerTargetBtn,
        stackSelected ? headerTargetSelected : undefined,
        on('click', () => onSelect({ kind: 'stack' })),
        on('dblclick', (event) => {
          event.stopPropagation()
          onSelect({ kind: 'stack' })
          onStartInlineEdit?.('stackTitle')
        }),
      ]}
    >
      <div mix={cardHeaderText}>
        <h2 mix={cardHeading}>{spec.meta.title}</h2>
        {spec.meta.description && !hideDuplicateDesc ? (
          <p mix={cardDesc}>{spec.meta.description}</p>
        ) : null}
      </div>
      {stackSelected ? <span mix={cardSelectedPill}>App</span> : null}
    </button>
  )
}

function renderCardDescriptionHeader(
  activeCard: StackCard,
  cardSelected: boolean,
  editing: boolean,
  onSelect: (next: StackSelection) => void,
  onStartInlineEdit?: (target: 'stackTitle' | 'cardDesc' | undefined) => void,
  onCommitInlineEdit?: (target: 'stackTitle' | 'cardDesc', value: string) => void,
): RemixNode {
  if (editing && onCommitInlineEdit && onStartInlineEdit) {
    return (
      <div mix={[headerTargetBtn, headerTargetSelected]}>
        {renderInlineHeaderInput(
          activeCard.description ?? '',
          'Edit card description inline',
          inlineDescInput,
          (val) => onCommitInlineEdit('cardDesc', val),
          () => onStartInlineEdit(undefined),
        )}
      </div>
    )
  }
  if (!activeCard.description && !cardSelected) {
    return null
  }
  return (
    <button
      type="button"
      title="Double-click to edit card description inline"
      aria-label={`Select card ${activeCard.title}`}
      mix={[
        headerTargetBtn,
        cardSelected ? headerTargetSelected : undefined,
        on('click', () => onSelect({ kind: 'card', cardId: activeCard.id })),
        on('dblclick', (event) => {
          event.stopPropagation()
          onSelect({ kind: 'card', cardId: activeCard.id })
          onStartInlineEdit?.('cardDesc')
        }),
      ]}
    >
      <p mix={cardDesc}>
        {activeCard.description || `${activeCard.title} — double-click to edit description.`}
      </p>
      {cardSelected ? <span mix={cardSelectedPill}>Card</span> : null}
    </button>
  )
}

function renderCanvasHeaders(
  spec: StackSpec,
  activeCard: StackCard,
  selection: StackSelection,
  onSelect: (next: StackSelection) => void,
  inlineEditTarget?: 'stackTitle' | 'cardDesc',
  onStartInlineEdit?: (target: 'stackTitle' | 'cardDesc' | undefined) => void,
  onCommitInlineEdit?: (target: 'stackTitle' | 'cardDesc', value: string) => void,
): RemixNode {
  const stackSelected = selection.kind === 'stack'
  const cardSelected = selection.kind === 'card' && selection.cardId === activeCard.id
  const hideDuplicateDesc =
    Boolean(activeCard.description?.trim()) &&
    (spec.cards.length === 1 || activeCard.description?.trim() === spec.meta.description?.trim())
  return (
    <>
      {renderStackTitleHeader(
        spec,
        hideDuplicateDesc,
        stackSelected,
        inlineEditTarget === 'stackTitle',
        onSelect,
        onStartInlineEdit,
        onCommitInlineEdit,
      )}
      {renderCardDescriptionHeader(
        activeCard,
        cardSelected,
        inlineEditTarget === 'cardDesc',
        onSelect,
        onStartInlineEdit,
        onCommitInlineEdit,
      )}
    </>
  )
}

export type CanvasViewportMode = 'full' | 'e1' | 'cafeone' | 'handheld' | 'hmi' | 'print'

const VIEWPORT_OPTIONS: readonly { readonly value: CanvasViewportMode; readonly label: string }[] =
  [
    { value: 'full', label: 'Classic' },
    { value: 'e1', label: 'E1 1000' },
    { value: 'cafeone', label: 'CaféOne' },
    { value: 'handheld', label: 'Handheld' },
    { value: 'hmi', label: 'HMI' },
    { value: 'print', label: 'Print' },
  ]

function resolveDesignRendererViewport(mode: CanvasViewportMode): 'desktop' | 'handheld' | 'hmi' {
  if (mode === 'handheld') {
    return 'handheld'
  }
  if (mode === 'hmi') {
    return 'hmi'
  }
  return 'desktop'
}

const CAFEONE_WIDTH = 640
const VIEWPORT_TARGET_WIDTH: Readonly<
  Partial<Record<CanvasViewportMode, { readonly width: number; readonly label: string }>>
> = {
  cafeone: { width: CAFEONE_WIDTH, label: 'CaféOne' },
  e1: { width: 1000, label: 'E1' },
  handheld: { width: 384, label: 'Handheld' },
}

function formatFrameReadout(
  viewport: CanvasViewportMode,
  measuredWidth?: number,
): string | undefined {
  const target = VIEWPORT_TARGET_WIDTH[viewport]
  if (!target) {
    return undefined
  }
  if (
    measuredWidth !== undefined &&
    measuredWidth > 0 &&
    Math.abs(measuredWidth - target.width) > 4
  ) {
    return `${measuredWidth} / ${target.width}px`
  }
  return `${target.width}px ${target.label}`
}

function renderFrameReadout(viewport: CanvasViewportMode, measuredWidth?: number): RemixNode {
  const readout = formatFrameReadout(viewport, measuredWidth)
  const target = VIEWPORT_TARGET_WIDTH[viewport]
  const offTarget = readout?.includes(' / ')
    ? `Frame is not at the ${target?.width}px ${target?.label} target`
    : undefined
  return readout ? (
    <span mix={[frameReadoutPill, offTarget ? frameReadoutOff : undefined]} title={offTarget}>
      {offTarget ? <Icon name="alert" size={12} /> : null}
      {readout}
    </span>
  ) : null
}

const SCENARIO_OPTIONS: readonly { readonly value: CanvasDataScenario; readonly label: string }[] =
  [
    { value: 'sample', label: 'Sample' },
    { value: 'sandbox', label: 'Sandbox live' },
    { value: 'empty', label: 'Empty' },
    { value: 'dense', label: '25 rows' },
    { value: 'error', label: 'Error' },
    { value: 'unknown', label: 'Unconfirmed' },
  ]

const READ_ONLY_PREVIEW_SERVICES: ReadonlySet<string> = new Set([
  DISCOVER_SERVICE,
  CAPABILITIES_SERVICE,
  JARGON_SERVICE,
  MEDIA_OBJECT_LIST_SERVICE,
  MEDIA_OBJECT_TEXT_SERVICE,
  MEDIA_OBJECT_DOWNLOAD_SERVICE,
  REPORT_STATUS_SERVICE,
  REPORT_DOWNLOAD_SERVICE,
  WATCHLIST_SERVICE,
  NOTIFICATIONS_SERVICE,
  WIDGET_DISCOVERY_SERVICE,
  WIDGET_EXECUTE_SERVICE,
  DATA_SERVICE_NEXT,
  '/udc.ais',
])

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isReadOnlyPreviewServiceCall(service: string, payload: unknown): boolean {
  if (service === FORM_SERVICE) {
    return isPlainRecord(payload) && payload['formServiceAction'] === 'R'
  }
  if (service === DATA_SERVICE) {
    return isPlainRecord(payload) && payload['dataServiceType'] === 'BROWSE'
  }
  return READ_ONLY_PREVIEW_SERVICES.has(service)
}

function previewBlockedReply(target: string): Record<string, unknown> {
  return {
    jde__status: 'ERROR',
    simulated: true,
    message: `Blocked (simulated): docked preview blocked live call to ${target} (read-only safety guard).`,
  }
}

function previewQueryOrchestrationNames(spec: StackSpec): ReadonlySet<string> {
  const bindings = Object.values(spec.orchestrations)
  const mutationNames = new Set(
    bindings.filter((binding) => binding.mode === 'mutation').map((binding) => binding.name),
  )
  return new Set(
    bindings
      .filter((binding) => binding.mode === 'query' && !mutationNames.has(binding.name))
      .map((binding) => binding.name),
  )
}

function createReadOnlyPreviewClient(
  base: OrchestrationClient,
  queryNames: ReadonlySet<string>,
): OrchestrationClient {
  const baseCallService = base.callAISService?.bind(base)
  const baseDiscover = base.discover?.bind(base)
  const baseCapabilities = base.capabilities?.bind(base)
  return {
    ...(base.supportsDispatchBarrier !== undefined
      ? { supportsDispatchBarrier: base.supportsDispatchBarrier }
      : {}),
    invoke(orchestration, payload, options) {
      if (options?.mode === 'mutation' || !queryNames.has(orchestration)) {
        return Promise.resolve(previewBlockedReply(orchestration))
      }
      return base.invoke(orchestration, payload, options)
    },
    ...(baseCallService !== undefined
      ? {
          callAISService(service, payload, options) {
            const sendsFiles = options?.files !== undefined && options.files.length > 0
            if (
              options?.mode === 'mutation' ||
              sendsFiles ||
              !isReadOnlyPreviewServiceCall(service, payload)
            ) {
              return Promise.resolve(previewBlockedReply(service))
            }
            return baseCallService(service, payload, options)
          },
        }
      : {}),
    ...(baseDiscover !== undefined ? { discover: () => baseDiscover() } : {}),
    ...(baseCapabilities !== undefined ? { capabilities: () => baseCapabilities() } : {}),
  }
}

export function createReadOnlyPreviewHost(base: EnterpriseOne, spec: StackSpec): EnterpriseOne {
  const readOnlyClient = createReadOnlyPreviewClient(
    base.client,
    previewQueryOrchestrationNames(spec),
  )
  const readCafeOne = base.readCafeOneInterconnect?.bind(base)
  const subscribeCafeOne = base.subscribeCafeOneInterconnect?.bind(base)
  return {
    client: readOnlyClient,
    user: base.user,
    ...(base.targetIdentity !== undefined ? { targetIdentity: base.targetIdentity } : {}),
    ...(readCafeOne !== undefined
      ? {
          readCafeOneInterconnect: (keyOrId: string, byDescription?: boolean) =>
            readCafeOne(keyOrId, byDescription),
        }
      : {}),
    ...(subscribeCafeOne !== undefined
      ? {
          subscribeCafeOneInterconnect: (
            listener: (params: Readonly<Record<string, string>>) => void,
          ) => subscribeCafeOne(listener),
        }
      : {}),
  }
}

interface SandboxPreviewResult {
  readonly entries: Record<string, unknown>
  readonly error: string | undefined
}

type SandboxCallStep = Extract<StackAction, { type: 'callOrchestration' }>

function resolveSandboxInputs(
  inputs: SandboxCallStep['inputs'],
  evalCtx: EvalContext,
): Record<string, unknown> {
  const resolved: Record<string, unknown> = {}
  for (const [key, expr] of Object.entries(inputs)) {
    resolved[key] = evaluateExpr(expr, evalCtx)
  }
  return resolved
}

function resolveSandboxRepeatingRows(
  step: SandboxCallStep,
  evalCtx: EvalContext,
): readonly Readonly<Record<string, unknown>>[] | undefined {
  const rowsPath = step.repeatingRowsPath?.trim()
  if (!rowsPath) {
    return undefined
  }
  const raw = readPath(evalCtx.state, rowsPath)
  const rows = Array.isArray(raw) ? raw.filter(isPlainRecord) : []
  const mappings = step.repeatingInputs
  if (mappings === undefined || Object.keys(mappings).length === 0) {
    return rows
  }
  return rows.map((row) => resolveSandboxInputs(mappings, { ...evalCtx, item: row }))
}

function sandboxQueryErrorMessage(
  bindingLabel: string,
  result: InvokeQueryResult,
): string | undefined {
  if (result.kind === 'thrown') {
    return `${bindingLabel}: ${result.thrown.message}`
  }
  if (isPlainRecord(result.reply) && result.reply['simulated'] === true) {
    const rawMsg = result.reply['message']
    return typeof rawMsg === 'string' && rawMsg.trim() !== ''
      ? rawMsg
      : `Blocked (simulated): sandbox preview blocked live call to ${bindingLabel} (read-only safety guard).`
  }
  if (result.outcome.status !== 'success') {
    return `${bindingLabel}: ${result.outcome.message}`
  }
  return undefined
}

function extractSandboxQueryValue(
  result: Extract<InvokeQueryResult, { kind: 'replied' }>,
): unknown {
  if (Array.isArray(result.extracted)) {
    return result.extracted
  }
  return detectReplyShape(result.reply).sampleRows
}

async function executeSandboxQueryStep(
  spec: StackSpec,
  step: SandboxCallStep,
  readOnlyHost: EnterpriseOne,
  entries: Record<string, unknown>,
): Promise<string | undefined> {
  const binding = spec.orchestrations[step.binding]
  if (!binding || binding.mode !== 'query') {
    return undefined
  }
  const evalCtx: EvalContext = {
    state: { ...spec.initialState, ...entries },
    user: readOnlyHost.user,
    ...(spec.derived ? { derivedDefs: spec.derived } : {}),
  }
  const resolvedInputs = resolveSandboxInputs(step.inputs, evalCtx)
  const repeatingRows =
    binding.inputFormat === 'repeating' ? resolveSandboxRepeatingRows(step, evalCtx) : undefined
  const result = await invokeQuery(
    readOnlyHost,
    binding,
    resolvedInputs,
    repeatingRows !== undefined ? { repeatingRows } : undefined,
  )
  const errorMessage = sandboxQueryErrorMessage(binding.label || binding.name, result)
  if (errorMessage !== undefined) {
    return errorMessage
  }
  if (result.kind === 'replied') {
    entries[step.targetStateKey ?? step.binding] = extractSandboxQueryValue(result)
  }
  return undefined
}

async function runCardReadOnlySandboxPreview(
  spec: StackSpec,
  card: StackCard,
  enterpriseOne: EnterpriseOne,
): Promise<SandboxPreviewResult> {
  const readOnlyHost = createReadOnlyPreviewHost(enterpriseOne, spec)
  const entries: Record<string, unknown> = {}
  const errors: string[] = []
  const queryCalls = (card.onEnter ?? []).filter(
    (step): step is SandboxCallStep => step.type === 'callOrchestration',
  )
  for (const step of queryCalls) {
    const stepError = await executeSandboxQueryStep(spec, step, readOnlyHost, entries)
    if (stepError !== undefined) {
      errors.push(stepError)
    }
  }
  return {
    entries,
    error: errors.length > 0 ? errors.join(' ') : undefined,
  }
}

function findParentCardForDrawer(spec: StackSpec, drawerCardId: string): StackCard | undefined {
  const graph = extractCardFlowGraph(spec)
  const parent = graph.find(
    (node) =>
      node.card.id !== drawerCardId &&
      node.edges.some((edge) => edge.kind === 'drawer' && edge.targetCardId === drawerCardId),
  )
  return parent?.card
}

function renderTogglePillButton(options: {
  readonly active: boolean
  readonly icon: IconName
  readonly label: string
  readonly ariaLabel: string
  readonly iconOnly?: boolean
  readonly onPress: () => void
}): RemixNode {
  return (
    <button
      type="button"
      title={options.iconOnly ? options.label : undefined}
      aria-pressed={options.active}
      aria-label={options.ariaLabel}
      mix={[options.active ? togglePillActive : togglePill, on('click', options.onPress)]}
    >
      <Icon name={options.icon} size={12} />
      {options.iconOnly ? null : <span>{options.label}</span>}
    </button>
  )
}

function renderFocusTogglePill(
  focusMode: boolean | undefined,
  onToggle: (() => void) | undefined,
): RemixNode {
  if (!onToggle) {
    return null
  }
  const active = focusMode === true
  return renderTogglePillButton({
    active,
    icon: active ? 'minimize' : 'maximize',
    label: active ? 'Exit focus' : 'Focus',
    ariaLabel: active ? 'Exit focus true-size mode' : 'Focus true-size canvas mode',
    onPress: onToggle,
  })
}

function renderDrawerTogglePill(
  parentCardTitle: string | undefined,
  drawerContextOpen: boolean | undefined,
  onToggle: (() => void) | undefined,
): RemixNode {
  if (!parentCardTitle || !onToggle) {
    return null
  }
  const active = drawerContextOpen === true
  return renderTogglePillButton({
    active,
    icon: 'panelRight',
    label: active ? 'Standalone' : `Drawer over "${parentCardTitle}"`,
    ariaLabel: 'Toggle in-context drawer editing over parent card',
    onPress: onToggle,
  })
}

function observeWidth(onWidth: (width: number) => void) {
  return ref((node: HTMLDivElement, signal) => {
    const measure = () => {
      const width = Math.floor(node.getBoundingClientRect().width)
      if (width > 0 && !signal.aborted) {
        onWidth(width)
      }
    }
    observeResize(node, signal, measure)
    measure()
  })
}

function focusChoiceControl(root: HTMLElement | undefined): void {
  const select = root?.querySelector<HTMLSelectElement>('select')
  if (select) {
    select.focus()
    return
  }
  const buttons = root ? Array.from(root.querySelectorAll<HTMLButtonElement>('button')) : []
  const active = buttons.find((button) => button.getAttribute('aria-pressed') === 'true')
  ;(active ?? buttons[0])?.focus()
}

function ResponsiveCanvasChoice<T extends string>(
  handle: Handle<{
    readonly compact: boolean
    readonly ariaLabel: string
    readonly value: T
    readonly options: readonly { readonly value: T; readonly label: string }[]
    readonly onChange: (next: T) => void
  }>,
) {
  let host: HTMLSpanElement | undefined
  let lastCompact: boolean | undefined
  return () => {
    const { compact, ariaLabel, value, options, onChange } = handle.props
    if (lastCompact !== undefined && lastCompact !== compact) {
      const active = typeof document !== 'undefined' ? document.activeElement : null
      if (host !== undefined && active !== null && host.contains(active)) {
        handle.queueTask(() => focusChoiceControl(host))
      }
    }
    lastCompact = compact
    const control = !compact ? (
      <SegmentedControl<T>
        ariaLabel={ariaLabel}
        size="xs"
        value={value}
        options={options}
        onChange={onChange}
      />
    ) : (
      <Select
        ariaLabel={ariaLabel}
        size="xs"
        width="auto"
        value={value}
        options={options}
        onChange={(next) => {
          const selected = options.find((option) => option.value === next)
          if (selected) {
            onChange(selected.value)
          }
        }}
      />
    )
    return (
      <span
        style={{ display: 'inline-flex', alignItems: 'center' }}
        mix={ref((node: HTMLSpanElement) => {
          host = node
        })}
      >
        {control}
      </span>
    )
  }
}

function renderCanvasChoice<T extends string>(
  compact: boolean,
  ariaLabel: string,
  value: T,
  options: readonly { readonly value: T; readonly label: string }[],
  onChange: ((next: T) => void) | undefined,
): RemixNode {
  return onChange ? (
    <ResponsiveCanvasChoice<T>
      compact={compact}
      ariaLabel={ariaLabel}
      value={value}
      options={options}
      onChange={onChange}
    />
  ) : null
}

function renderCanvasControlStrip(options: {
  readonly viewport: CanvasViewportMode
  readonly measuredFrameWidth?: number | undefined
  readonly controlWidth: number
  readonly onControlWidth: (width: number) => void
  readonly scenario: CanvasDataScenario
  readonly busy?: boolean | undefined
  readonly focusMode?: boolean | undefined
  readonly dockedPreviewOpen?: boolean | undefined
  readonly drawerContextOpen?: boolean | undefined
  readonly parentCardTitle?: string | undefined
  readonly onChangeViewport?: ((next: CanvasViewportMode) => void) | undefined
  readonly onToggleFocusMode?: (() => void) | undefined
  readonly onChangeScenario?: ((next: CanvasDataScenario) => void) | undefined
  readonly onToggleDockedPreview?: (() => void) | undefined
  readonly onToggleDrawerContext?: (() => void) | undefined
  readonly onMoveSelected?: ((anchor: HTMLElement) => void) | undefined
  readonly moveSelectedDisabled?: boolean | undefined
}): RemixNode {
  const { viewport, scenario, measuredFrameWidth, controlWidth } = options
  const narrowCafeOne =
    viewport === 'cafeone' && measuredFrameWidth !== undefined && measuredFrameWidth < CAFEONE_WIDTH
  let moveAnchorEl: HTMLButtonElement | undefined
  return (
    <div
      mix={[canvasControlStrip, observeWidth(options.onControlWidth)]}
      data-studio-scenario-bar="true"
    >
      <div mix={viewportControls}>
        {renderCanvasChoice(
          controlWidth < 900,
          'EnterpriseOne canvas viewport width',
          viewport,
          VIEWPORT_OPTIONS,
          options.onChangeViewport,
        )}
        {narrowCafeOne ? null : renderFrameReadout(viewport, measuredFrameWidth)}
        {renderFocusTogglePill(options.focusMode, options.onToggleFocusMode)}
      </div>
      <div mix={viewportControls}>
        {options.onMoveSelected ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={options.moveSelectedDisabled === true}
            ariaLabel="Move selected item to…"
            buttonRef={(el) => {
              moveAnchorEl = el
            }}
            onPress={() => {
              if (moveAnchorEl !== undefined) {
                options.onMoveSelected?.(moveAnchorEl)
              }
            }}
          >
            Move to…
          </Button>
        ) : null}
        <span mix={scenarioLabel}>{options.busy ? 'Loading…' : 'Data'}</span>
        {renderCanvasChoice(
          controlWidth < 1220,
          'Canvas preview data scenario',
          scenario,
          SCENARIO_OPTIONS,
          options.onChangeScenario,
        )}
        {renderDrawerTogglePill(
          options.parentCardTitle,
          options.drawerContextOpen,
          options.onToggleDrawerContext,
        )}
        {options.onToggleDockedPreview
          ? renderTogglePillButton({
              active: options.dockedPreviewOpen === true,
              icon: 'play',
              label: 'Live preview',
              iconOnly: controlWidth < 580,
              ariaLabel: 'Toggle docked live preview pane',
              onPress: options.onToggleDockedPreview,
            })
          : null}
      </div>
      {narrowCafeOne ? (
        <span role="status" mix={frameWarning}>
          <Icon name="alert" size={14} />
          {`CaféOne is narrower than ${CAFEONE_WIDTH}px (${measuredFrameWidth}px). Use Focus mode or hide a panel.`}
          {options.focusMode !== true && options.onToggleFocusMode ? (
            <Button size="sm" variant="ghost" onPress={options.onToggleFocusMode}>
              Fit
            </Button>
          ) : null}
        </span>
      ) : null}
    </div>
  )
}

function renderDrawerContextHeader(
  parent: StackCard | undefined,
  open: boolean | undefined,
): RemixNode {
  if (!open || !parent) {
    return null
  }
  return (
    <div mix={drawerContextBanner}>
      <Icon name="panelRight" size={13} color={color.brand} />
      <span>{`Editing drawer overlay over parent card "${parent.title}" (520px width)`}</span>
    </div>
  )
}

function stackNeedsAisDataService(spec: StackSpec): boolean {
  return Object.values(spec.orchestrations).some((binding) => binding.dataService !== undefined)
}

function stripDataServiceAutoLoads(spec: StackSpec): StackSpec {
  const dataServiceKeys = new Set(
    Object.entries(spec.orchestrations)
      .filter(([, binding]) => binding.dataService !== undefined)
      .map(([key]) => key),
  )
  if (dataServiceKeys.size === 0) {
    return spec
  }
  const filteredResources = spec.resources
    ? Object.fromEntries(
        Object.entries(spec.resources).filter(
          ([, res]) => !(res.binding !== undefined && dataServiceKeys.has(res.binding)),
        ),
      )
    : undefined
  return {
    ...spec,
    ...(filteredResources ? { resources: filteredResources } : {}),
    cards: spec.cards.map((card) => ({
      ...card,
      onEnter: card.onEnter?.filter(
        (step) => !(step.type === 'callOrchestration' && dataServiceKeys.has(step.binding)),
      ),
    })),
  }
}

function renderDockedPreviewPane(
  open: boolean | undefined,
  spec: StackSpec,
  enterpriseOne: EnterpriseOne,
  viewport: CanvasViewportMode,
): RemixNode {
  if (!open) {
    return null
  }
  const missingDataService =
    stackNeedsAisDataService(spec) && enterpriseOne.client.callAISService === undefined
  const previewSpec = missingDataService ? stripDataServiceAutoLoads(spec) : spec
  return (
    <aside
      mix={dockedPreviewPane}
      data-studio-docked-preview="true"
      aria-label="Docked live preview"
    >
      <div mix={dockedPreviewHeader}>
        <strong mix={dockedPreviewTitle}>Live Preview</strong>
        <span mix={dockedPreviewPill}>
          {missingDataService
            ? 'Connect AIS for live rows · writes blocked'
            : 'Read-only · writes blocked'}
        </span>
      </div>
      {missingDataService ? (
        <Banner
          tone="info"
          headline="Connect AIS to load live Data Service rows"
          guidance="Interactive controls and form logic run live below. Connect an AIS server from the top bar to populate JDE Data Service tables."
        />
      ) : null}
      <StackRenderer
        spec={previewSpec}
        enterpriseOne={createReadOnlyPreviewHost(enterpriseOne, previewSpec)}
        effectMode="preview"
        viewport={resolveDesignRendererViewport(viewport)}
      />
    </aside>
  )
}

function renderGhostDiffBanner(opts: CanvasStageOptions): RemixNode {
  if (!opts.ghostDiff || !opts.onExitGhostPreview) {
    return null
  }
  return (
    <Banner
      tone="info"
      headline="Previewing AI Co-Pilot proposal on canvas"
      guidance="Highlighted blocks show additions and edits. Accept or uncheck individual operations in the Co-Pilot drawer."
      action={
        <>
          {opts.onApplyGhostPreview ? (
            <Button size="sm" variant="primary" onPress={opts.onApplyGhostPreview}>
              Apply proposal
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" onPress={opts.onExitGhostPreview}>
            Exit preview
          </Button>
        </>
      }
    />
  )
}

function resolveCanvasFrameMix(
  opts: CanvasStageOptions,
  viewport: CanvasViewportMode,
  inDrawerCtx: boolean,
) {
  const frameStyle = VIEWPORT_FRAME_STYLE[viewport]
  const trueSizeStyle = opts.focusMode ? VIEWPORT_TRUE_SIZE_STYLE[viewport] : undefined
  return [
    canvasFrame,
    frameStyle,
    trueSizeStyle,
    inDrawerCtx ? drawerContextShell : undefined,
    observeWidth(opts.onFrameWidth),
  ]
}

function createCanvasEditorProps(
  opts: CanvasStageOptions,
  activeCard: StackCard,
): StackCanvasEditor {
  const scenario = opts.previewScenario ?? 'sample'
  return {
    activeCardId: activeCard.id,
    activeDragId: opts.activeDragId,
    previewState: opts.previewState,
    previewScenario: scenario,
    ghostDiff: opts.ghostDiff,
    selection: opts.selection,
    inlineRenameKey: opts.canvasInlineRenameKey,
    onSelectCard: (cardId) => opts.onSelect({ kind: 'card', cardId }),
    onSelectBlock: (cardId, blockId) => opts.onSelect({ kind: 'block', cardId, blockId }),
    onSelectField: (cardId, formId, fieldId) =>
      opts.onSelect({ kind: 'field', cardId, formId, fieldId }),
    onSelectColumn: (cardId, tableId, columnKey) =>
      opts.onSelect({ kind: 'column', cardId, tableId, columnKey }),
    onSelectAction: (cardId, blockId, buttonId) =>
      opts.onSelect({ kind: 'action', cardId, blockId, buttonId }),
    onStartInlineRename: opts.onStartCanvasRename,
    onCommitInlineRename: opts.onCommitCanvasRename,
    onCancelInlineRename: opts.onCancelCanvasRename,
    onQuickAddField: (_cardId, formId) => opts.onQuickAddField(activeCard, formId),
    onQuickAddButton: (_cardId, blockId) => opts.onQuickAddButton(activeCard, blockId),
    onQuickAddColumn: (_cardId, tableId) => opts.onQuickAddColumn(activeCard, tableId),
    onQuickAddBlock: (cardId, parentBlockId, pane, label) =>
      opts.onOpenAddBlock({ cardId, parentBlockId, pane, label }),
    onInsertBlockAt: (cardId, index) =>
      opts.onOpenAddBlock({
        cardId,
        index,
        label: `Insert at position ${index + 1}`,
      }),
    onMoveBlock: opts.onMoveBlock,
    onDuplicateBlock: opts.onDuplicateBlock,
    onDeleteBlock: opts.onDeleteBlock,
    onDragPointerDown: opts.onDragPointerDown,
    onOpenMoveMenu: opts.onOpenMoveMenu,
  }
}

function resolveCanvasMoveSelected(
  opts: CanvasStageOptions,
  selection: StackSelection,
): {
  readonly onMoveSelected: ((anchor: HTMLElement) => void) | undefined
  readonly disabled: boolean
} {
  const target = dragTargetFromSelection(selection)
  if (target === undefined || opts.onOpenMoveMenu === undefined) {
    return { onMoveSelected: undefined, disabled: true }
  }
  return {
    onMoveSelected: (anchor) => opts.onOpenMoveMenu?.(target, anchor),
    disabled: false,
  }
}

function renderCanvasStage(opts: CanvasStageOptions): RemixNode {
  const { spec, activeCard, selection } = opts
  const viewport = opts.canvasViewport ?? 'full'
  const scenario = opts.previewScenario ?? 'sample'
  const effectMode = resolveStudioScenarioEffectMode(scenario)
  const rendererViewport = resolveDesignRendererViewport(viewport)
  const editor = createCanvasEditorProps(opts, activeCard)
  const renderSurface = (candidateSpec: StackSpec) =>
    renderVisualStudioCanvasSurface({
      spec: candidateSpec,
      enterpriseOne: opts.enterpriseOne,
      effectMode,
      viewport: rendererViewport,
      editor,
    })
  opts.onCanvasProbeRenderReady?.(renderSurface)
  const inDrawerCtx = opts.drawerContextOpen === true && opts.parentCardForDrawer !== undefined
  const isSplitPreview = opts.dockedPreviewOpen === true
  const moveSelected = resolveCanvasMoveSelected(opts, selection)
  return (
    <div mix={canvasStage} data-studio-focus-mode={opts.focusMode ? 'true' : undefined}>
      {renderCanvasControlStrip({
        viewport,
        measuredFrameWidth: opts.measuredFrameWidth,
        controlWidth: opts.controlWidth,
        onControlWidth: opts.onControlWidth,
        scenario,
        busy: opts.previewScenarioBusy,
        focusMode: opts.focusMode,
        dockedPreviewOpen: opts.dockedPreviewOpen,
        drawerContextOpen: opts.drawerContextOpen,
        parentCardTitle: opts.parentCardForDrawer?.title,
        onChangeViewport: opts.onChangeViewport,
        onToggleFocusMode: opts.onToggleFocusMode,
        onChangeScenario: opts.onChangeScenario,
        onToggleDockedPreview: opts.onToggleDockedPreview,
        onToggleDrawerContext: opts.onToggleDrawerContext,
        onMoveSelected: moveSelected.onMoveSelected,
        moveSelectedDisabled: moveSelected.disabled,
      })}
      <div mix={[canvasWorkSplit, isSplitPreview ? canvasWorkSplitOpen : undefined]}>
        <div
          mix={resolveCanvasFrameMix(opts, viewport, inDrawerCtx)}
          data-studio-drawer-context={inDrawerCtx ? 'true' : undefined}
        >
          {renderDrawerContextHeader(opts.parentCardForDrawer, opts.drawerContextOpen)}
          {renderGhostDiffBanner(opts)}
          {renderLivePreviewBanner({
            previewState: opts.previewState,
            busy: opts.previewScenarioBusy,
            rowIndex: opts.previewRowIndex ?? 0,
            rowCount: opts.previewRowCount ?? 0,
            onStepRow: opts.onStepPreviewRow,
            onClear: opts.onClearPreviewData,
          })}
          {renderSandboxErrorBanner({
            error: opts.previewScenarioError,
            busy: opts.previewScenarioBusy,
            previewState: opts.previewState,
            onReset: opts.onClearPreviewData,
          })}
          {renderCanvasHeaders(
            spec,
            activeCard,
            selection,
            opts.onSelect,
            opts.inlineEditTarget,
            opts.onStartInlineEdit,
            opts.onCommitInlineEdit,
          )}

          <div mix={ref((node: HTMLDivElement) => opts.onCanvasHostRef(node))}>
            {renderSurface(spec)}
          </div>

          <div mix={addBlockBar}>
            <Button
              size="sm"
              variant="secondary"
              onPress={() => opts.onOpenAddBlock({ cardId: activeCard.id })}
            >
              + Add block
            </Button>
          </div>
        </div>
        {renderDockedPreviewPane(opts.dockedPreviewOpen, spec, opts.enterpriseOne, viewport)}
      </div>
    </div>
  )
}

interface ShortcutHandlers {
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

function dispatchModShortcut(event: KeyboardEvent, handlers: ShortcutHandlers): void {
  const lower = event.key.toLowerCase()
  const map: Record<string, () => void> = {
    '\\': handlers.onToggleInspector,
    i: handlers.onOpenCopilot,
    c: handlers.onCopyBlock,
    v: handlers.onPasteBlock,
    y: handlers.onRedo,
    d: handlers.onDuplicate,
    z: () => (event.shiftKey ? handlers.onRedo() : handlers.onUndo()),
  }
  const fn = map[lower]
  if (fn !== undefined) {
    event.preventDefault()
    fn()
  }
}

function handleCanvasKeyShortcut(event: KeyboardEvent, handlers: ShortcutHandlers): void {
  if (event.metaKey || event.ctrlKey) {
    dispatchModShortcut(event, handlers)
    return
  }
  if (event.key === 'Delete' || event.key === 'Backspace') {
    event.preventDefault()
    handlers.onDelete()
  }
}

function attachShortcuts(signal: AbortSignal, handlers: ShortcutHandlers): void {
  const onKeyDown = (event: KeyboardEvent) => {
    if (!isEditableTarget(event.target) && handlers.onMoveKeyDown?.(event) === true) {
      return
    }
    if (event.key === 'Escape') {
      handlers.onEscape()
      return
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault()
      handlers.onCommandPalette()
      return
    }
    if (isEditableTarget(event.target)) {
      return
    }
    handleCanvasKeyShortcut(event, handlers)
  }
  window.addEventListener('keydown', onKeyDown)
  signal.addEventListener('abort', () => window.removeEventListener('keydown', onKeyDown))
}

function buildQuickFieldPatch(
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

function buildQuickButtonPatch(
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

function buildQuickColumnPatch(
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

function buildNewCardPatch(spec: StackSpec): {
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

interface StudioWorkspaceProps {
  readonly spec: StackSpec
  readonly activeCard: StackCard | undefined
  readonly enterpriseOne: EnterpriseOne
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

function renderWorkspaceCenter(opts: StudioWorkspaceProps): RemixNode {
  const { spec, activeCard, selection } = opts
  if (opts.flowMapOpen) {
    return renderFlowMapView({
      spec,
      activeCardId: activeCard?.id ?? '',
      selection,
      onSelectCard: opts.onSelectCard,
      onOpenCardCanvas: opts.onOpenCardCanvas,
      onSelectEdge: (cardId, nextSelection) => {
        opts.onSelectCard(cardId)
        opts.onSelect(nextSelection)
      },
      onConnectCards: opts.onConnectCards,
      onAddCard: opts.onAddCard,
      onClose: opts.onCloseFlowMap,
    })
  }
  return opts.canvasStage === undefined ? null : renderCanvasStage(opts.canvasStage)
}

function resolveWorkspaceGridMix(outlineOpen: boolean, inspectorOpen: boolean) {
  if (!inspectorOpen) {
    return outlineOpen ? workspaceOutlineOnly : workspaceCanvasOnly
  }
  return outlineOpen ? workspaceWithOutline : undefined
}

function renderStudioWorkspace(opts: StudioWorkspaceProps): RemixNode {
  const { spec, activeCard, selection } = opts
  return (
    <div mix={[workspaceGrid, resolveWorkspaceGridMix(opts.outlineOpen, opts.inspectorOpen)]}>
      {opts.outlineOpen && activeCard !== undefined ? (
        <>
          <div aria-hidden="true" mix={[outlineScrim, on('click', () => opts.onCloseOutline())]} />
          <div mix={outlineHost}>
            <StudioOutlineRail
              spec={spec}
              activeCard={activeCard}
              selection={selection}
              onSelect={opts.onSelect}
              onSelectCard={opts.onSelectCard}
              onAddOrchestration={opts.onOpenAddOrchestration}
              onAddDataService={opts.onOpenAddDataService}
              onAddScript={() => {
                const existing = Object.keys(spec.scripts ?? {})
                const label = `Helper ${existing.length + 1}`
                const scriptId = allocateUniqueId('script', label, new Set(existing))
                opts.onPatch(
                  {
                    op: 'setScript',
                    scriptId,
                    script: { label, mutates: false, code: "setState('summary', 'Ready')" },
                  },
                  { kind: 'script', scriptId },
                )
              }}
              onOpenAiPrompt={opts.onOpenAiPrompt}
              onOpenPatchPreview={opts.onOpenPatchPreview}
              onOpenCopilot={opts.onOpenCopilot}
              onOpenSnapshots={opts.onOpenSnapshots}
              onOpenPublish={opts.onOpenPublish}
              onOpenDriftCheck={opts.onOpenDriftCheck}
            />
          </div>
        </>
      ) : null}

      {renderWorkspaceCenter(opts)}

      {opts.inspectorOpen ? (
        <StudioInspector
          spec={spec}
          activeCardId={activeCard?.id ?? ''}
          selection={selection}
          enterpriseOne={opts.enterpriseOne}
          metadataFacade={opts.metadataFacade}
          previewState={opts.previewState}
          onPatch={(patch) => opts.onPatch(patch)}
          onSelect={opts.onSelect}
          onOpenAddBlock={(target) => opts.onOpenAddBlock(target)}
          onDuplicateSelection={opts.onDuplicateSelection}
          onPreviewData={opts.onPreviewData}
          onOpenInOrchestrator={opts.onOpenInOrchestrator}
          stackActions={opts.stackActions}
        />
      ) : null}
    </div>
  )
}

interface StudioMoveMenuState {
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

interface PendingSandboxRequest {
  readonly token: DocumentRevisionToken
  readonly cardId: string
  readonly seq: number
}

type StudioStatusToast =
  | { readonly kind: 'notice'; readonly message: string }
  | { readonly kind: 'undo'; readonly message: string; readonly revision: number }

interface StudioState {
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

function studioScope(st: StudioState, ownerKey: string) {
  return { documentId: st.trackedSpecId, revision: st.documentRevision, ownerKey }
}

function clearActiveDrag(st: StudioState): void {
  st.dragGuard.invalidate()
  st.dragPreviewSpec = st.activeDragId = undefined
  st.disposeActiveDrag?.()
  st.disposeActiveDrag = undefined
}

function resetStudioOverlays(st: StudioState): void {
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

function selectInitialStudioCard(st: StudioState, spec: StackSpec): void {
  const initialCard = spec.cards.find((c) => c.id === spec.initialCard) ?? spec.cards[0]
  st.activeCardId = initialCard?.id ?? ''
  st.selection = initialCard ? { kind: 'card', cardId: initialCard.id } : { kind: 'stack' }
}

function applyStudioHistoryTransition(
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

function syncStudioState(st: StudioState, spec: StackSpec): void {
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

function createInitialStudioState(props?: Partial<VisualStudioProps>): StudioState {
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

function launchD2Drag(options: {
  readonly st: StudioState
  readonly spec: StackSpec
  readonly target: StackDragTarget
  readonly event: PointerEvent
  readonly sourceEl: HTMLElement
  readonly hostEl: HTMLElement
  readonly renderCandidate: (candidateSpec: StackSpec) => RemixNode
  readonly onCommit: (next: StackSpec) => void
  readonly onRender: () => void
}): void {
  const plan = buildVisualStudioMovePlan(options.spec, options.target)
  if (plan.candidates.length <= 1) {
    return
  }
  const candidates: readonly Candidate<VisualStudioMoveCommand, StackSpec>[] = plan.candidates.map(
    (candidate) => ({
      id: candidate.id,
      label: candidate.label,
      move: candidate.command,
      state: () => candidate.state,
    }),
  )
  clearActiveDrag(options.st)
  const dragToken = options.st.dragGuard.begin(studioScope(options.st, plan.dragKey))
  const isCurrent = () =>
    options.st.dragGuard.isCurrent(dragToken, studioScope(options.st, plan.dragKey))
  const dragSpec = d.closest(candidates, { stickiness: 6 }).withFloating().whenOutside('origin')
  options.st.disposeActiveDrag = startDeclarativeDrag({
    event: options.event,
    sourceEl: options.sourceEl,
    hostEl: options.hostEl,
    dragKey: plan.dragKey,
    signal: options.st.ownerSignal,
    sampler: createDomSampler({
      hostEl: options.hostEl,
      dragKey: plan.dragKey,
      renderCandidate: options.renderCandidate,
    }),
    dragSpec,
    validateCommit: isCurrent,
    onPreview: (nextSpec, activeKey) => {
      if (!isCurrent()) {
        return
      }
      options.st.dragPreviewSpec = nextSpec
      options.st.activeDragId = activeKey
      options.onRender()
    },
    onCommit: (finalSpec) => {
      if (!isCurrent()) {
        return
      }
      clearActiveDrag(options.st)
      if (finalSpec !== options.spec) {
        options.onCommit(finalSpec)
      } else {
        options.onRender()
      }
    },
    onCancel: () => {
      if (!isCurrent()) {
        return
      }
      clearActiveDrag(options.st)
      options.onRender()
    },
  })
}

function startCanvasDragSession(options: {
  readonly st: StudioState
  readonly baseSpec: StackSpec
  readonly target: StackDragTarget
  readonly event: PointerEvent
  readonly sourceEl: HTMLElement
  readonly onCommit: (next: StackSpec) => void
  readonly onRender: () => void
}): void {
  if (!options.st.canvasHostEl || !options.st.canvasProbeRender) {
    return
  }
  const renderCandidate = options.st.canvasProbeRender
  launchD2Drag({
    st: options.st,
    spec: options.baseSpec,
    target: options.target,
    event: options.event,
    sourceEl: options.sourceEl,
    hostEl: options.st.canvasHostEl,
    renderCandidate,
    onCommit: options.onCommit,
    onRender: options.onRender,
  })
}

function startCardDragSession(options: {
  readonly st: StudioState
  readonly baseSpec: StackSpec
  readonly cardId: string
  readonly event: PointerEvent
  readonly sourceEl: HTMLElement
  readonly hostEl: HTMLElement
  readonly onCommit: (next: StackSpec) => void
  readonly onRender: () => void
}): void {
  launchD2Drag({
    st: options.st,
    spec: options.baseSpec,
    target: { kind: 'card', cardId: options.cardId },
    event: options.event,
    sourceEl: options.sourceEl,
    hostEl: options.hostEl,
    renderCandidate: (candidate) =>
      renderCardPills(candidate.cards, options.st.activeCardId || options.cardId, () => {}, {
        activeDragId: options.st.activeDragId,
        onDragCardPointerDown: candidate.cards.length > 1 ? () => undefined : undefined,
      }),
    onCommit: options.onCommit,
    onRender: options.onRender,
  })
}

function anchorRectOf(element: HTMLElement | undefined): VisualStudioMoveMenuAnchor {
  if (element === undefined) {
    return { left: 16, top: 56, width: 0, height: 0 }
  }
  const rect = element.getBoundingClientRect()
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
}

function moveMenuLabel(target: StackDragTarget): string {
  switch (target.kind) {
    case 'card':
      return 'Move card to…'
    case 'block':
      return 'Move block to…'
    case 'field':
      return 'Move field to…'
    case 'column':
      return 'Move column to…'
  }
}

function openStudioMoveMenu(options: {
  readonly st: StudioState
  readonly spec: StackSpec
  readonly target: StackDragTarget
  readonly anchor: VisualStudioMoveMenuAnchor
  readonly onRender: () => void
}): void {
  const plan = buildVisualStudioMovePlan(options.spec, options.target)
  if (plan.draggable.length === 0) {
    return
  }
  options.st.moveMenu = {
    ticket: captureDocumentRevision(options.st.trackedSpecId, options.st.documentRevision),
    dragKey: plan.dragKey,
    selection: selectionFromDragTarget(options.target),
    candidates: plan.draggable,
    actions: [],
    anchor: options.anchor,
    label: moveMenuLabel(options.target),
    focusedItemId: plan.draggable[0]?.id,
    focusPending: true,
  }
  options.onRender()
}

function contextMenuLabel(selection: StackSelection): string {
  switch (selection.kind) {
    case 'card':
      return 'Card actions'
    case 'block':
      return 'Block actions'
    case 'field':
      return 'Field actions'
    case 'column':
      return 'Column actions'
    case 'action':
      return 'Button actions'
    case 'orchestration':
    case 'script':
    case 'stack':
      return 'Item actions'
  }
}

function buildContextMenuActions(
  spec: StackSpec,
  selection: StackSelection,
): readonly VisualStudioMenuAction[] {
  const actions: VisualStudioMenuAction[] = []
  if (buildDuplicateSelectionPatch(spec, selection) !== undefined) {
    actions.push({ id: 'duplicate', label: 'Duplicate', shortcut: '⌘D' })
  }
  if (buildDeleteSelectionPatch(selection) !== undefined) {
    actions.push({ id: 'delete', label: 'Delete', shortcut: '⌫', destructive: true })
  }
  return actions
}

function deleteToastMessage(selection: StackSelection): string {
  switch (selection.kind) {
    case 'block':
      return 'Removed block'
    case 'field':
      return 'Removed field'
    case 'action':
      return 'Removed button'
    case 'column':
      return 'Removed column'
    case 'card':
    case 'orchestration':
    case 'script':
    case 'stack':
      return 'Removed item'
  }
}

function parseActionContextTarget(raw: string | undefined): StackSelection | undefined {
  if (raw === undefined) {
    return undefined
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (
      parsed['kind'] === 'action' &&
      typeof parsed['cardId'] === 'string' &&
      typeof parsed['blockId'] === 'string' &&
      typeof parsed['buttonId'] === 'string'
    ) {
      return {
        kind: 'action',
        cardId: parsed['cardId'],
        blockId: parsed['blockId'],
        buttonId: parsed['buttonId'],
      }
    }
  } catch {
    return undefined
  }
  return undefined
}

function focusDragItem(dragKey: string): void {
  queueMicrotask(() => {
    const items = Array.from(document.querySelectorAll<HTMLElement>('[data-drag-id]'))
    items.find((el) => el.dataset['dragId'] === dragKey)?.focus()
  })
}

function closeStudioMoveMenu(st: StudioState, onRender: () => void): void {
  if (st.moveMenu === undefined) {
    return
  }
  const returnDragKey = st.moveMenu.dragKey
  st.moveMenu = undefined
  onRender()
  if (returnDragKey !== undefined) {
    focusDragItem(returnDragKey)
  }
}

function commitMoveMenuAction(options: {
  readonly st: StudioState
  readonly currentSpec: StackSpec
  readonly menu: StudioMoveMenuState
  readonly action: VisualStudioMenuAction
  readonly applyPatch: (patch: StackPatch, nextSelection?: StackSelection) => boolean
  readonly duplicateSelection: (target: StackSelection) => void
  readonly onRender: () => void
}): void {
  const { st, menu, action, applyPatch, duplicateSelection, onRender } = options
  if (!isSameDocumentRevision(menu.ticket, st.trackedSpecId, st.documentRevision)) {
    st.moveMenu = undefined
    st.moveAnnouncement = 'This stack changed before the action. Try again.'
    onRender()
    return
  }
  st.moveMenu = undefined
  if (action.id === 'duplicate') {
    duplicateSelection(menu.selection)
    st.moveAnnouncement = 'Duplicated item'
    onRender()
    return
  }
  const deletePlan = buildDeleteSelectionPatch(menu.selection)
  if (deletePlan && applyPatch(deletePlan.patch, deletePlan.nextSelection)) {
    const message = deleteToastMessage(menu.selection)
    st.undoToast = { kind: 'undo', message, revision: st.documentRevision }
    st.moveAnnouncement = message
    onRender()
  }
}

function commitMoveCandidate(options: {
  readonly st: StudioState
  readonly currentSpec: StackSpec
  readonly ticket: DocumentRevisionToken
  readonly dragKey: string
  readonly candidate: VisualStudioMoveCandidate
  readonly onChange: (next: StackSpec) => void
  readonly onRender: () => void
}): void {
  const hadMenu = options.st.moveMenu !== undefined
  const result = commitVisualStudioMove({
    ticket: options.ticket,
    currentDocumentId: options.st.trackedSpecId,
    currentRevision: options.st.documentRevision,
    currentSpec: options.currentSpec,
    candidate: options.candidate,
    commit: (next, command) => {
      options.st.moveMenu = undefined
      options.st.moveAnnouncement = `Moved to ${options.candidate.label}`
      commitStudioSpec(
        options.st,
        next,
        options.onChange,
        options.onRender,
        undefined,
        describePatchLabel(command, options.currentSpec),
      )
      focusDragItem(options.dragKey)
    },
  })
  if (result !== 'applied') {
    options.st.moveMenu = undefined
    options.st.moveAnnouncement =
      result === 'rejected'
        ? 'This stack changed before the move. Choose the move again.'
        : 'That move would not change the stack.'
    options.onRender()
    if (hadMenu) {
      focusDragItem(options.dragKey)
    }
  }
}

function resolveMoveTargetForEvent(options: {
  readonly event: KeyboardEvent
  readonly spec: StackSpec
  readonly st: StudioState
}): { readonly target: StackDragTarget; readonly element: HTMLElement | undefined } | undefined {
  const eventTarget =
    options.event.target instanceof HTMLElement
      ? options.event.target.closest<HTMLElement>('[data-drag-id]')
      : null
  const activeTarget =
    typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
      ? document.activeElement.closest<HTMLElement>('[data-drag-id]')
      : null
  const itemElement = eventTarget ?? activeTarget
  if (itemElement !== null) {
    const dragKey = itemElement.dataset['dragId']
    if (dragKey !== undefined) {
      const target = dragTargetFromKey(options.spec, dragKey)
      if (target !== undefined) {
        return { target, element: itemElement }
      }
    }
  }
  const selectionTarget = dragTargetFromSelection(options.st.selection)
  if (selectionTarget === undefined) {
    return undefined
  }
  const dragKey = buildVisualStudioMovePlan(options.spec, selectionTarget).dragKey
  const element = document.querySelector<HTMLElement>(`[data-drag-id="${dragKey}"]`) ?? undefined
  return { target: selectionTarget, element }
}

interface MoveKeyOptions {
  readonly event: KeyboardEvent
  readonly st: StudioState
  readonly spec: StackSpec
  readonly onChange: (next: StackSpec) => void
  readonly applyPatch: (patch: StackPatch, nextSelection?: StackSelection) => boolean
  readonly duplicateSelection: (target: StackSelection) => void
  readonly onRender: () => void
}

function handleMoveMenuShortcut(options: MoveKeyOptions): boolean {
  const { event, st, spec, onRender } = options
  if (st.moveMenu !== undefined) {
    return false
  }
  const { target, element } = resolveMoveTargetForEvent(options) ?? {
    target: undefined,
    element: undefined,
  }
  if (target === undefined) {
    return false
  }
  event.preventDefault()
  openStudioMoveMenu({
    st,
    spec,
    target,
    anchor: anchorRectOf(element),
    onRender,
  })
  return true
}

function handleNeighbourMoveKey(options: MoveKeyOptions): boolean {
  const { event, st, spec, onChange, onRender } = options
  if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) {
    return false
  }
  const resolved = resolveMoveTargetForEvent(options)
  if (resolved === undefined) {
    return false
  }
  event.preventDefault()
  const plan = buildVisualStudioMovePlan(spec, resolved.target)
  const direction = event.key === 'ArrowUp' ? -1 : 1
  const choice = chooseNeighbourCandidate(plan, plan.origin?.id, direction)
  if (choice.candidate === undefined) {
    st.moveAnnouncement =
      choice.edge === 'top'
        ? 'Already at the start (top edge) of this lane.'
        : 'Already at the end (bottom edge) of this lane.'
    onRender()
    return true
  }
  commitMoveCandidate({
    st,
    currentSpec: spec,
    ticket: captureDocumentRevision(st.trackedSpecId, st.documentRevision),
    dragKey: plan.dragKey,
    candidate: choice.candidate,
    onChange,
    onRender,
  })
  return true
}

function handleStudioMoveKeyDown(options: MoveKeyOptions): boolean {
  if (options.st.moveMenu !== undefined) {
    return handleOpenMoveMenuKeyDown(options)
  }
  const isMoveMenuKey =
    (options.event.key === 'F10' && options.event.shiftKey) || options.event.key === 'ContextMenu'
  return isMoveMenuKey ? handleMoveMenuShortcut(options) : handleNeighbourMoveKey(options)
}

function moveMenuNextIndex(key: string, currentIndex: number, length: number): number | undefined {
  if (length === 0) {
    return undefined
  }
  if (key === 'Home') {
    return 0
  }
  if (key === 'End') {
    return length - 1
  }
  const base = currentIndex < 0 ? 0 : currentIndex
  if (key === 'ArrowDown') {
    return (base + 1) % length
  }
  return (base - 1 + length) % length
}

function moveMenuItemIds(menu: StudioMoveMenuState): readonly string[] {
  return [
    ...menu.candidates.map((item) => item.id),
    ...menu.actions.map((action) => menuActionItemId(action.id)),
  ]
}

function focusMoveMenuItem(id: string): void {
  const items = Array.from(
    document.querySelectorAll<HTMLElement>(
      '[data-visual-studio-move-menu="true"] [role="menuitem"]',
    ),
  )
  items.find((item) => item.dataset['menuItemId'] === id)?.focus()
}

function chooseMoveMenuKeyItem(options: MoveKeyOptions, menu: StudioMoveMenuState): void {
  const targetItem =
    options.event.target instanceof HTMLElement
      ? options.event.target.closest<HTMLElement>('[role="menuitem"]')
      : null
  const targetItemId = targetItem?.dataset['menuItemId'] ?? menu.focusedItemId
  const action = menu.actions.find((item) => menuActionItemId(item.id) === targetItemId)
  if (action !== undefined) {
    commitMoveMenuAction({
      st: options.st,
      currentSpec: options.spec,
      menu,
      action,
      applyPatch: options.applyPatch,
      duplicateSelection: options.duplicateSelection,
      onRender: options.onRender,
    })
    return
  }
  const candidate = menu.candidates.find((item) => item.id === targetItemId) ?? menu.candidates[0]
  if (candidate === undefined || menu.dragKey === undefined) {
    return
  }
  commitMoveCandidate({
    st: options.st,
    currentSpec: options.spec,
    ticket: menu.ticket,
    dragKey: menu.dragKey,
    candidate,
    onChange: options.onChange,
    onRender: options.onRender,
  })
}

function handleOpenMoveMenuKeyDown(options: MoveKeyOptions): boolean {
  const { event, st, onRender } = options
  const menu = st.moveMenu
  if (menu === undefined) {
    return false
  }
  if (event.key === 'Escape') {
    event.preventDefault()
    closeStudioMoveMenu(st, onRender)
    return true
  }
  const navigationKeys = new Set(['ArrowDown', 'ArrowUp', 'Home', 'End'])
  if (navigationKeys.has(event.key)) {
    event.preventDefault()
    const itemIds = moveMenuItemIds(menu)
    const nextIndex = moveMenuNextIndex(
      event.key,
      itemIds.findIndex((id) => id === menu.focusedItemId),
      itemIds.length,
    )
    const nextId = nextIndex === undefined ? undefined : itemIds[nextIndex]
    if (nextId !== undefined) {
      menu.focusedItemId = nextId
      menu.focusPending = false
      focusMoveMenuItem(nextId)
    }
    return true
  }
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    chooseMoveMenuKeyItem(options, menu)
    return true
  }
  return false
}

function renderStudioMoveOverlay(options: {
  readonly st: StudioState
  readonly spec: StackSpec
  readonly onChange: (next: StackSpec) => void
  readonly applyPatch: (patch: StackPatch, nextSelection?: StackSelection) => boolean
  readonly duplicateSelection: (target: StackSelection) => void
  readonly onRender: () => void
}): RemixNode {
  const menu = options.st.moveMenu
  return (
    <>
      {menu !== undefined
        ? renderVisualStudioMoveMenu({
            label: menu.label,
            candidates: menu.candidates,
            actions: menu.actions,
            anchor: menu.anchor,
            focusedItemId: menu.focusedItemId,
            focusPending: menu.focusPending,
            onFocused: () => {
              if (options.st.moveMenu !== undefined) {
                options.st.moveMenu.focusPending = false
              }
            },
            onChoose: (candidate) => {
              if (menu.dragKey === undefined) {
                return
              }
              commitMoveCandidate({
                st: options.st,
                currentSpec: options.st.history.present ?? options.spec,
                ticket: menu.ticket,
                dragKey: menu.dragKey,
                candidate,
                onChange: options.onChange,
                onRender: options.onRender,
              })
            },
            onChooseAction: (action) =>
              commitMoveMenuAction({
                st: options.st,
                currentSpec: options.st.history.present ?? options.spec,
                menu,
                action,
                applyPatch: options.applyPatch,
                duplicateSelection: options.duplicateSelection,
                onRender: options.onRender,
              }),
          })
        : null}
      <div role="status" aria-live="polite" mix={visuallyHidden}>
        {options.st.moveAnnouncement ?? ''}
      </div>
    </>
  )
}

function createStudioMoveKeyHandler(options: {
  readonly st: StudioState
  readonly getSpec: () => StackSpec
  readonly onChange: (next: StackSpec) => void
  readonly applyPatch: (patch: StackPatch, nextSelection?: StackSelection) => boolean
  readonly duplicateSelection: (target: StackSelection) => void
  readonly onRender: () => void
}): (event: KeyboardEvent) => boolean {
  return (event) => {
    if (hasOpenStudioOverlay(options.st) || options.st.flowMapOpen) {
      return false
    }
    return handleStudioMoveKeyDown({
      event,
      st: options.st,
      spec: options.getSpec(),
      onChange: options.onChange,
      applyPatch: options.applyPatch,
      duplicateSelection: options.duplicateSelection,
      onRender: options.onRender,
    })
  }
}

function openStudioMoveMenuAtAnchor(
  st: StudioState,
  spec: StackSpec,
  target: StackDragTarget,
  anchor: HTMLElement,
  onRender: () => void,
): void {
  openStudioMoveMenu({ st, spec, target, anchor: anchorRectOf(anchor), onRender })
}

function resolveContextMenuTarget(
  eventTarget: EventTarget | null,
  currentSpec: StackSpec,
):
  | {
      readonly element: HTMLElement
      readonly selection: StackSelection
      readonly dragTarget: StackDragTarget | undefined
    }
  | undefined {
  const el =
    eventTarget instanceof HTMLElement
      ? eventTarget.closest<HTMLElement>('[data-drag-id], [data-studio-context]')
      : null
  if (el === null) {
    return undefined
  }
  const dragKey = el.dataset['dragId']
  const dragTarget = dragKey !== undefined ? dragTargetFromKey(currentSpec, dragKey) : undefined
  const selection =
    dragTarget !== undefined
      ? selectionFromDragTarget(dragTarget)
      : parseActionContextTarget(el.dataset['studioContext'])
  return selection === undefined ? undefined : { element: el, selection, dragTarget }
}

function contextMenuAnchorOf(event: MouseEvent, element: HTMLElement): VisualStudioMoveMenuAnchor {
  return event.clientX > 0 || event.clientY > 0
    ? { left: event.clientX, top: event.clientY, width: 0, height: 0 }
    : anchorRectOf(element)
}

function firstMenuItemId(
  candidates: readonly VisualStudioMoveCandidate[],
  actions: readonly VisualStudioMenuAction[],
): string | undefined {
  if (candidates[0] !== undefined) {
    return candidates[0].id
  }
  return actions[0] === undefined ? undefined : menuActionItemId(actions[0].id)
}

function handleStudioContextMenu(options: {
  readonly event: MouseEvent
  readonly st: StudioState
  readonly spec: StackSpec
  readonly onRender: () => void
}): void {
  const { event, st, spec, onRender } = options
  if (hasOpenStudioOverlay(st) || st.flowMapOpen) {
    return
  }
  const currentSpec = st.history.present ?? spec
  const resolved = resolveContextMenuTarget(event.target, currentSpec)
  if (resolved === undefined) {
    return
  }
  const plan =
    resolved.dragTarget !== undefined
      ? buildVisualStudioMovePlan(currentSpec, resolved.dragTarget)
      : undefined
  const candidates = plan?.draggable ?? []
  const actions = buildContextMenuActions(currentSpec, resolved.selection)
  if (candidates.length === 0 && actions.length === 0) {
    return
  }
  event.preventDefault()
  st.moveMenu = {
    ticket: captureDocumentRevision(st.trackedSpecId, st.documentRevision),
    dragKey: plan?.dragKey,
    selection: resolved.selection,
    candidates,
    actions,
    anchor: contextMenuAnchorOf(event, resolved.element),
    label: contextMenuLabel(resolved.selection),
    focusedItemId: firstMenuItemId(candidates, actions),
    focusPending: true,
  }
  onRender()
}

function dismissStudioPopovers(st: StudioState, onRender: () => void): void {
  if (st.activeOverlay.kind === 'preflight' || st.activeOverlay.kind === 'history') {
    st.activeOverlay = STUDIO_OVERLAY_NONE
    onRender()
  }
}

function dismissStudioMoveMenu(st: StudioState, onRender: () => void): void {
  if (st.moveMenu !== undefined) {
    st.moveMenu = undefined
    onRender()
  }
}

function hasOpenStudioOverlay(st: StudioState): boolean {
  return hasStudioOverlay(st.activeOverlay)
}

function closeStudioOverlay(st: StudioState): void {
  st.activeOverlay = STUDIO_OVERLAY_NONE
  st.copilotGhostPreview = undefined
}

function handleStudioEscape(st: StudioState): void {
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

function toggleStudioOutline(st: StudioState, onRender?: () => void): void {
  st.outlineOpen = !st.outlineOpen
  st.focusMode &&= !st.outlineOpen
  onRender?.()
}
function toggleStudioInspector(st: StudioState, onRender: () => void): void {
  st.inspectorOpen = !st.inspectorOpen
  st.focusMode &&= !st.inspectorOpen
  onRender()
}
function addStudioCard(
  st: StudioState,
  spec: StackSpec,
  applyPatch: (patch: StackPatch, nextSelection?: StackSelection) => void,
): void {
  const { patch, cardId } = buildNewCardPatch(spec)
  st.activeCardId = cardId
  applyPatch(patch, { kind: 'card', cardId })
}

const PALETTE_STATE_MUTATORS: Record<
  Exclude<NonNullable<PaletteCommand['actionId']>, 'addCard' | 'addBlock'>,
  (st: StudioState) => void
> = {
  flowMap: (st) => {
    st.flowMapOpen = !st.flowMapOpen
  },
  outline: (st) => toggleStudioOutline(st),
  preflight: (st) => {
    st.activeOverlay = { kind: 'preflight' }
  },
  snapshots: (st) => {
    st.activeOverlay = { kind: 'snapshots' }
  },
  publish: (st) => {
    st.activeOverlay = { kind: 'publish' }
  },
  addDataService: (st) => {
    st.activeOverlay = openAddOrchOverlay('dataService')
  },
  addOrchestration: (st) => {
    st.activeOverlay = openAddOrchOverlay('orchestration')
  },
  driftCheck: (st) => {
    st.activeOverlay = { kind: 'drift' }
  },
  viewportCafeOne: (st) => {
    st.flowMapOpen = false
    st.canvasViewport = 'cafeone'
  },
  viewportPrint: (st) => {
    st.flowMapOpen = false
    st.canvasViewport = 'print'
  },
  impact: (st) => {
    st.flowMapOpen = true
  },
}

function runPaletteAction(options: {
  readonly actionId: NonNullable<PaletteCommand['actionId']>
  readonly st: StudioState
  readonly spec: StackSpec
  readonly applyPatch: (patch: StackPatch, nextSelection?: StackSelection) => void
  readonly onRender: () => void
}): void {
  const { actionId, st, spec, applyPatch, onRender } = options
  if (actionId === 'addBlock') {
    const cardId = st.activeCardId || spec.initialCard
    st.activeOverlay = openAddBlockOverlay({ cardId })
    onRender()
    return
  }
  if (actionId === 'addCard') {
    addStudioCard(st, spec, applyPatch)
    return
  }
  PALETTE_STATE_MUTATORS[actionId](st)
  onRender()
}

function renderAiStudioOverlays(
  st: StudioState,
  spec: StackSpec,
  lastFailedTrace: SimulatorCallTrace | undefined,
  onCommitSpec: (next: StackSpec) => void,
  onRender: () => void,
): RemixNode {
  const overlay = st.activeOverlay
  if (overlay.kind === 'aiPrompt') {
    return renderAiPromptModal(
      spec,
      overlay.copied,
      () => {
        void navigator.clipboard
          ?.writeText(buildStackCatalogPrompt({ currentSpec: spec }))
          .catch(() => undefined)
        st.activeOverlay = { kind: 'aiPrompt', copied: true }
        onRender()
      },
      () => {
        closeStudioOverlay(st)
        onRender()
      },
    )
  }
  if (overlay.kind === 'patchPreview') {
    return (
      <PatchPreviewModal
        currentSpec={spec}
        initialJson={overlay.initialJson}
        onApply={(nextSpec) => {
          closeStudioOverlay(st)
          onCommitSpec(nextSpec)
        }}
        onClose={() => {
          closeStudioOverlay(st)
          onRender()
        }}
      />
    )
  }
  if (overlay.kind === 'copilot') {
    return (
      <AiCopilotDrawer
        spec={spec}
        selection={st.selection}
        lastFailedTrace={lastFailedTrace}
        ghostPreviewActive={
          st.copilotGhostPreview !== undefined &&
          isSameDocumentRevision(
            st.copilotGhostPreview.token,
            st.trackedSpecId,
            st.documentRevision,
          )
        }
        onPreviewGhostDiff={(nextSpec, diff) => {
          st.copilotGhostPreview = {
            spec: nextSpec,
            diff,
            token: captureDocumentRevision(st.trackedSpecId, st.documentRevision),
          }
          onRender()
        }}
        onClearGhostDiff={() => {
          if (st.copilotGhostPreview !== undefined) {
            st.copilotGhostPreview = undefined
            onRender()
          }
        }}
        onApplySpec={(nextSpec) => {
          st.copilotGhostPreview = undefined
          onCommitSpec(nextSpec)
        }}
        onInspectInPatchModal={(rawJson) => {
          st.copilotGhostPreview = undefined
          st.activeOverlay = openPatchPreviewOverlay(rawJson)
          onRender()
        }}
        onClose={() => {
          closeStudioOverlay(st)
          onRender()
        }}
      />
    )
  }
  return null
}

function renderBlockPickerOverlay(options: {
  readonly st: StudioState
  readonly spec: StackSpec
  readonly onPatch: (patch: StackPatch, nextSelection?: StackSelection) => void
  readonly onRender: () => void
}): RemixNode {
  const { st, spec, onPatch, onRender } = options
  if (st.activeOverlay.kind !== 'addBlock') {
    return null
  }
  const target = st.activeOverlay.target
  return renderBlockPicker(
    target,
    spec,
    (kind, references) => {
      const targetCard = spec.cards.find((c) => c.id === target.cardId) ?? spec.cards[0]
      if (!targetCard) {
        closeStudioOverlay(st)
        onRender()
        return
      }
      const block = createStarterBlock(kind, collectBlockIds(targetCard.blocks), references)
      closeStudioOverlay(st)
      st.flowMapOpen = false
      onPatch(
        {
          op: 'addBlock',
          cardId: targetCard.id,
          parentBlockId: target.parentBlockId,
          pane: target.pane,
          index: target.index,
          block,
        },
        { kind: 'block', cardId: targetCard.id, blockId: block.id },
      )
    },
    () => {
      closeStudioOverlay(st)
      onRender()
    },
  )
}

function beginGenerateCard(st: StudioState, onRender: () => void): ScopedAsyncToken {
  const token = st.generateCardGuard.begin(studioScope(st, 'generateCard'))
  closeStudioOverlay(st)
  onRender()
  return token
}

function isGenerateCardCurrent(st: StudioState, token: ScopedAsyncToken, onRender: () => void) {
  if (st.ownerSignal?.aborted) {
    return false
  }
  const ok = st.generateCardGuard.isCurrent(token, studioScope(st, 'generateCard'))
  if (!ok) {
    st.undoToast = { kind: 'notice', message: 'Skipped generated card; stack changed.' }
    onRender()
  }
  return ok
}

function commitGeneratedOrchestrationCard(options: {
  readonly st: StudioState
  readonly spec: StackSpec
  readonly enterpriseOne: EnterpriseOne
  readonly orch: Parameters<typeof generateCardFromOrchestration>[0]['orchestration']
  readonly mode: Parameters<typeof generateCardFromOrchestration>[0]['mode']
  readonly target: Parameters<typeof generateCardFromOrchestration>[0]['target']
  readonly onCommitSpec: (nextSpec: StackSpec, nextSelection?: StackSelection) => void
  readonly onRender: () => void
}): void {
  const { st, spec, orch, mode, target } = options
  const token = beginGenerateCard(st, options.onRender)
  const client = options.enterpriseOne.client
  const loadJargon =
    client.callAISService !== undefined && orch.inputs.length > 0
      ? fetchJargonLabels(
          client,
          orch.inputs.map((inp) => inp.name),
        ).catch(() => undefined)
      : Promise.resolve(undefined)
  void loadJargon.then((jargonLabels) => {
    if (!isGenerateCardCurrent(st, token, options.onRender)) {
      return
    }
    const cardId = allocateUniqueId('', orch.name, new Set(spec.cards.map((c) => c.id)))
    const bindingKey = allocateUniqueStateKey(orch.name, new Set(Object.keys(spec.orchestrations)))
    const generated = generateCardFromOrchestration({
      orchestration: orch,
      mode,
      target,
      jargonLabels,
      cardId,
      bindingKey,
    })
    const nextSpec = applyGeneratedCardToSpec(spec, generated)
    options.onCommitSpec(nextSpec, { kind: 'card', cardId: generated.card.id })
  })
}

function renderStudioOverlays(options: {
  readonly st: StudioState
  readonly spec: StackSpec
  readonly enterpriseOne: EnterpriseOne
  readonly metadataFacade: StudioJdeMetadataFacade
  readonly lastFailedTrace?: SimulatorCallTrace | undefined
  readonly onOpenInOrchestrator?: ((orchName: string) => void) | undefined
  readonly onSelect: (next: StackSelection) => void
  readonly onPatch: (patch: StackPatch, nextSelection?: StackSelection) => void
  readonly onCommitSpec: (nextSpec: StackSpec, nextSelection?: StackSelection) => void
  readonly onRender: () => void
}): RemixNode {
  const { st, spec, onOpenInOrchestrator } = options
  const overlay = st.activeOverlay
  const firstOrchestration = Object.values(spec.orchestrations)[0]?.name
  return (
    <>
      {renderBlockPickerOverlay(options)}
      {st.patchError ? (
        <div mix={noticeStrip}>
          <Banner tone="danger" headline="Could not apply edit" guidance={st.patchError} />
        </div>
      ) : null}
      {overlay.kind === 'addOrch' ? (
        <AddOrchestrationModal
          client={options.enterpriseOne.client}
          metadataFacade={options.metadataFacade}
          existingKeys={Object.keys(spec.orchestrations)}
          initialSourceKind={overlay.sourceKind}
          onAdd={(key, binding, detected) => {
            closeStudioOverlay(st)
            if (detected !== undefined) {
              const targetCardId = 'cardId' in st.selection ? st.selection.cardId : spec.initialCard
              const wired = applyDetectedOrchestrationToSpec(
                spec,
                targetCardId,
                key,
                binding,
                detected,
              )
              options.onCommitSpec(wired.spec)
              options.onSelect(
                wired.blockId !== ''
                  ? { kind: 'block', cardId: targetCardId, blockId: wired.blockId }
                  : { kind: 'orchestration', key },
              )
              return
            }
            options.onPatch(
              { op: 'setOrchestration', key, binding },
              { kind: 'orchestration', key },
            )
          }}
          onGenerateCard={(orch, mode, target) =>
            commitGeneratedOrchestrationCard({
              st,
              spec,
              enterpriseOne: options.enterpriseOne,
              orch,
              mode,
              target,
              onCommitSpec: options.onCommitSpec,
              onRender: options.onRender,
            })
          }
          onClose={() => {
            closeStudioOverlay(st)
            options.onRender()
          }}
        />
      ) : null}
      {renderAiStudioOverlays(
        st,
        spec,
        options.lastFailedTrace,
        options.onCommitSpec,
        options.onRender,
      )}
      {overlay.kind === 'snapshots' ? (
        <SnapshotsModal
          spec={spec}
          onRestore={(restored) => {
            closeStudioOverlay(st)
            options.onCommitSpec(restored)
          }}
          onClose={() => {
            closeStudioOverlay(st)
            options.onRender()
          }}
        />
      ) : null}
      {overlay.kind === 'publish' ? (
        <PublishPlayerModal
          spec={spec}
          enterpriseOne={options.enterpriseOne}
          onClose={() => {
            closeStudioOverlay(st)
            options.onRender()
          }}
        />
      ) : null}
      {overlay.kind === 'drift' ? (
        <DriftCheckModal
          spec={spec}
          enterpriseOne={options.enterpriseOne}
          onApplyPatch={(patch) => options.onPatch(patch)}
          onClose={() => {
            closeStudioOverlay(st)
            options.onRender()
          }}
        />
      ) : null}
      {overlay.kind === 'commandPalette' ? (
        <CommandPaletteModal
          spec={spec}
          onSelectTarget={(next) => {
            st.flowMapOpen = false
            options.onSelect(next)
          }}
          onRunAction={(actionId) =>
            runPaletteAction({
              actionId,
              st,
              spec,
              applyPatch: options.onPatch,
              onRender: options.onRender,
            })
          }
          onOpenImpact={
            onOpenInOrchestrator && firstOrchestration !== undefined
              ? () => onOpenInOrchestrator(firstOrchestration)
              : undefined
          }
          onClose={() => {
            if (st.activeOverlay.kind === 'commandPalette') {
              closeStudioOverlay(st)
            }
            options.onRender()
          }}
        />
      ) : null}
    </>
  )
}

function stepStudioHistory(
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

function jumpToPreflightFinding(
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

const PATCH_LABELS: Record<StackPatch['op'], string> = {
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
}

function describeTitleRenamePatch(patch: StackPatch, baseSpec: StackSpec): string | undefined {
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

function describePatchLabel(patch: StackPatch, baseSpec: StackSpec): string {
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

function jumpStudioHistory(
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

function patchCoalesceKey(patch: StackPatch): string | undefined {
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

function commitStudioSpec(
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

function applyStudioPatch(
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

function openStudioOverlay(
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

function closeOverlayIfKind(
  st: StudioState,
  kind: StudioActiveOverlay['kind'],
  onRender?: () => void,
): void {
  if (st.activeOverlay.kind === kind) {
    st.activeOverlay = STUDIO_OVERLAY_NONE
    onRender?.()
  }
}

function renderStudioTopBar(options: {
  readonly st: StudioState
  readonly spec: StackSpec
  readonly viewSpec: StackSpec
  readonly activeCard: StackCard | undefined
  readonly findings: ReturnType<typeof lintStackSpec>
  readonly setSelection: (next: StackSelection) => void
  readonly commitSpec: (next: StackSpec) => void
  readonly applyPatch: (patch: StackPatch, nextSelection?: StackSelection) => void
  readonly stepHistory: (dir: 'undo' | 'redo') => void
  readonly onJumpHistory: (target: {
    readonly kind: 'past' | 'future'
    readonly index: number
  }) => void
  readonly onOpenSnapshots: () => void
  readonly onAddJdeData: () => void
  readonly session: { readonly user: EnterpriseOne['user']; readonly aisConnected: boolean }
  readonly onRender: () => void
}): RemixNode {
  const {
    st,
    spec,
    viewSpec,
    activeCard,
    findings,
    setSelection,
    commitSpec,
    applyPatch,
    stepHistory,
    onJumpHistory,
    onOpenSnapshots,
    onAddJdeData,
    onRender,
  } = options
  const editCount = st.history.past.length
  const draftStatusLabel =
    editCount === 0
      ? 'Draft · saved in this browser'
      : `Draft · ${editCount} ${editCount === 1 ? 'edit' : 'edits'}`
  const draftStatusTooltip =
    editCount === 0
      ? 'Drafts are saved automatically in this browser only. Export a Classic Page ZIP or publish to share in EnterpriseOne.'
      : `${editCount} ${editCount === 1 ? 'change' : 'changes'} saved in this browser only (not yet exported or published to EnterpriseOne).`
  return (
    <StudioTopBar
      spec={viewSpec}
      cards={viewSpec.cards}
      activeCardId={activeCard?.id ?? ''}
      activeDragId={st.activeDragId}
      outlineOpen={st.outlineOpen}
      inspectorOpen={st.inspectorOpen}
      flowMapOpen={st.flowMapOpen}
      draftStatusLabel={draftStatusLabel}
      draftStatusTooltip={draftStatusTooltip}
      connection={options.session.user}
      aisConnected={options.session.aisConnected}
      focusMode={st.focusMode}
      canUndo={canUndo(st.history)}
      canRedo={canRedo(st.history)}
      historyPastLabels={st.history.pastLabels}
      historyPastTimestamps={st.history.pastTimestamps}
      historyPresentLabel={st.history.presentLabel}
      historyPresentTimestamp={st.history.presentTimestamp}
      historyFutureLabels={st.history.futureLabels}
      historyOpen={st.activeOverlay.kind === 'history'}
      findings={findings}
      preflightOpen={st.activeOverlay.kind === 'preflight'}
      onOpenSnapshots={onOpenSnapshots}
      onToggleOutline={() => toggleStudioOutline(st, onRender)}
      onToggleInspector={() => toggleStudioInspector(st, onRender)}
      onToggleFlowMap={() => {
        st.flowMapOpen = !st.flowMapOpen
        closeOverlayIfKind(st, 'addBlock')
        onRender()
      }}
      onOpenCommandPalette={() => {
        st.activeOverlay = { kind: 'commandPalette' }
        onRender()
      }}
      onSelectCard={(cardId) => {
        st.activeCardId = cardId
        closeOverlayIfKind(st, 'addBlock')
        st.flowMapOpen = false
        setSelection({ kind: 'card', cardId })
      }}
      onDragCardPointerDown={(cardId, event, sourceEl, hostEl) =>
        startCardDragSession({
          st,
          baseSpec: st.history.present ?? spec,
          cardId,
          event,
          sourceEl,
          hostEl,
          onCommit: (next) => commitSpec(next),
          onRender,
        })
      }
      onAddCard={() => addStudioCard(st, spec, applyPatch)}
      onAddJdeData={onAddJdeData}
      onUndo={() => stepHistory('undo')}
      onRedo={() => stepHistory('redo')}
      onToggleHistory={() => {
        st.activeOverlay = toggleSimpleStudioOverlay(st.activeOverlay, 'history')
        onRender()
      }}
      onCloseHistory={() => closeOverlayIfKind(st, 'history', onRender)}
      onJumpHistory={onJumpHistory}
      onTogglePreflight={() => {
        st.activeOverlay = toggleSimpleStudioOverlay(st.activeOverlay, 'preflight')
        onRender()
      }}
      onJumpFinding={(finding) => jumpToPreflightFinding(st, viewSpec, finding, setSelection)}
      onQuickFixFinding={(finding) => {
        const fix = buildQuickFixForFinding(viewSpec, finding)
        if (fix) {
          applyPatch(fix.patch, fix.nextSelection)
        }
      }}
      onAutoFixAll={() => {
        const result = applyAutoFixAllFindings(viewSpec, findings)
        if (result.fixedCount > 0) {
          commitSpec(result.spec)
        }
      }}
      onClosePreflight={() => closeOverlayIfKind(st, 'preflight', onRender)}
    />
  )
}

function computePreviewRowCount(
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

function stepLivePreviewRow(st: StudioState, spec: StackSpec, delta: -1 | 1): void {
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

function runDuplicateAction(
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

function syncScriptLint(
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

let copiedBlockClipboard: StackBlock | undefined

function bindStudioShortcuts(options: {
  readonly signal: AbortSignal
  readonly st: StudioState
  readonly getSpec: () => StackSpec
  readonly stepHistory: (dir: 'undo' | 'redo') => void
  readonly duplicateSelection: (target: StackSelection) => void
  readonly applyPatch: (patch: StackPatch, nextSelection?: StackSelection) => void
  readonly onMoveKeyDown: (event: KeyboardEvent) => boolean
  readonly onRender: () => void
}): void {
  const { signal, st, getSpec, stepHistory, duplicateSelection, applyPatch, onRender } = options
  attachShortcuts(signal, {
    onMoveKeyDown: options.onMoveKeyDown,
    onEscape: () => {
      handleStudioEscape(st)
      onRender()
    },
    onCommandPalette: () => {
      st.activeOverlay = toggleSimpleStudioOverlay(st.activeOverlay, 'commandPalette')
      onRender()
    },
    onToggleInspector: () => toggleStudioInspector(st, onRender),
    onOpenCopilot: () => {
      st.activeOverlay = { kind: 'copilot' }
      onRender()
    },
    onCopyBlock: () => {
      const sel = st.selection
      if (sel.kind !== 'block') {
        return
      }
      const card = getSpec().cards.find((c) => c.id === sel.cardId)
      const found = card ? findBlockInTree(card.blocks, sel.blockId) : undefined
      if (found) {
        copiedBlockClipboard = structuredClone(found)
        st.undoToast = { kind: 'notice', message: `Copied ${found.kind} block` }
        onRender()
      }
    },
    onPasteBlock: () => {
      if (!copiedBlockClipboard || hasOpenStudioOverlay(st)) {
        return
      }
      const plan = buildPasteBlockPatch(getSpec(), st.activeCardId, copiedBlockClipboard)
      if (plan) {
        applyPatch(plan.patch, plan.nextSelection)
      }
    },
    onUndo: () => stepHistory('undo'),
    onRedo: () => stepHistory('redo'),
    onDuplicate: () => {
      if (!hasOpenStudioOverlay(st)) {
        duplicateSelection(st.selection)
      }
    },
    onDelete: () => {
      const plan = hasOpenStudioOverlay(st) ? undefined : buildDeleteSelectionPatch(st.selection)
      if (plan) {
        applyPatch(plan.patch, plan.nextSelection)
      }
    },
  })
}

interface StudioWorkspaceBuilderArgs {
  readonly st: StudioState
  readonly spec: StackSpec
  readonly viewSpec: StackSpec
  readonly activeCard: StackCard | undefined
  readonly enterpriseOne: EnterpriseOne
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
}

function commitCanvasInlineRename(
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

function transitionStudioScenario(
  st: StudioState,
  viewSpec: StackSpec,
  activeCard: StackCard | undefined,
  enterpriseOne: EnterpriseOne,
  next: CanvasDataScenario,
  onRender: () => void,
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
    void runCardReadOnlySandboxPreview(viewSpec, activeCard, enterpriseOne).then((result) => {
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

function connectFlowCardsPatch(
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
  const { st, viewSpec, activeCard, enterpriseOne, onRender } = args
  return {
    onChangeScenario: (next: CanvasDataScenario) =>
      transitionStudioScenario(st, viewSpec, activeCard, enterpriseOne, next, onRender),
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
      transitionStudioScenario(st, viewSpec, activeCard, enterpriseOne, 'sample', onRender),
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
  }
}

function renderConnectedWorkspace(args: StudioWorkspaceBuilderArgs) {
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

function bindResponsiveOutline(signal: AbortSignal, st: StudioState, onRender: () => void): void {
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

function applyInitialStudioPanel(st: StudioState, panel: StudioInitialPanel): void {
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

function renderUndoToast(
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
function resolveStudioViewSpec(st: StudioState, spec: StackSpec): StackSpec {
  const validGhost =
    st.copilotGhostPreview !== undefined &&
    isSameDocumentRevision(st.copilotGhostPreview.token, st.trackedSpecId, st.documentRevision)
      ? st.copilotGhostPreview.spec
      : undefined
  return st.dragPreviewSpec ?? validGhost ?? spec
}

function createMetadataFacadeHolder() {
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
function isAisSessionLive(props: VisualStudioProps): boolean {
  return props.offline === false && props.directAisConnected === true
}

export function VisualStudio(handle: Handle<VisualStudioProps>) {
  const st = createInitialStudioState(handle.props)
  st.ownerSignal = handle.signal
  const getMetadataFacade = createMetadataFacadeHolder()
  let lastInitialSel: StackSelection | undefined
  let appliedInitialCard = false
  let appliedInitialPanel = false
  const onRender = () => requestRender(handle)
  const onChange = (next: StackSpec) => handle.props.onChange(next)
  const stepHistory = (dir: 'undo' | 'redo') => stepStudioHistory(st, dir, onChange, onRender)
  const onJumpHistory = (target: { readonly kind: 'past' | 'future'; readonly index: number }) =>
    jumpStudioHistory(st, target, onChange, onRender)
  const commitSpec = (nextSpec: StackSpec, nextSelection?: StackSelection) =>
    commitStudioSpec(st, nextSpec, onChange, onRender, nextSelection)
  const applyPatch = (patch: StackPatch, nextSelection?: StackSelection) =>
    applyStudioPatch(
      st,
      st.history.present ?? handle.props.spec,
      patch,
      onChange,
      onRender,
      nextSelection,
    )
  const duplicateSelection = (target: StackSelection) =>
    runDuplicateAction(st, st.history.present ?? handle.props.spec, target, applyPatch)

  handle.queueTask(() => {
    bindStudioShortcuts({
      signal: handle.signal,
      st,
      getSpec: () => st.history.present ?? handle.props.spec,
      stepHistory,
      duplicateSelection,
      applyPatch,
      onMoveKeyDown: createStudioMoveKeyHandler({
        st,
        getSpec: () => st.history.present ?? handle.props.spec,
        onChange,
        applyPatch,
        duplicateSelection,
        onRender,
      }),
      onRender,
    })
    bindResponsiveOutline(handle.signal, st, onRender)
  })

  return () => {
    const {
      spec,
      enterpriseOne,
      offline,
      initialSelection,
      initialCardId,
      initialPanel,
      stackActions,
    } = handle.props
    const activeMetadataFacade = getMetadataFacade(enterpriseOne, offline)
    syncStudioState(st, spec)
    if (!appliedInitialCard && initialCardId && spec.cards.some((c) => c.id === initialCardId)) {
      appliedInitialCard = true
      st.activeCardId = initialCardId
      st.selection = { kind: 'card', cardId: initialCardId }
    }
    if (!appliedInitialPanel && initialPanel !== undefined) {
      appliedInitialPanel = true
      applyInitialStudioPanel(st, initialPanel)
    }
    if (initialSelection !== undefined && initialSelection !== lastInitialSel) {
      lastInitialSel = initialSelection
      if ('cardId' in initialSelection) {
        st.activeCardId = initialSelection.cardId
      }
      st.selection = initialSelection
    }
    const viewSpec = resolveStudioViewSpec(st, spec)
    const activeCard = viewSpec.cards.find((c) => c.id === st.activeCardId) ?? viewSpec.cards[0]
    syncScriptLint(st, viewSpec, (fn) => handle.queueTask(fn), onRender)
    const findings = [...lintStackSpec(viewSpec), ...st.scriptFindings]
    const setSelection = (next: StackSelection) => {
      if ('cardId' in next) {
        st.activeCardId = next.cardId
      }
      st.inspectorOpen ||= next.kind === 'stack' || (!st.focusMode && next.kind !== 'card')
      st.selection = next
      onRender()
    }
    const openOverlay = (overlay: StudioActiveOverlay) => openStudioOverlay(st, overlay, onRender)

    return (
      <section
        aria-label="Visual Studio"
        mix={[
          studioShell,
          on('pointerdown', () => dismissStudioMoveMenu(st, onRender)),
          on('click', () => dismissStudioPopovers(st, onRender)),
          on('contextmenu', (event) => handleStudioContextMenu({ event, st, spec, onRender })),
        ]}
      >
        {renderStudioTopBar({
          st,
          spec,
          viewSpec,
          activeCard,
          findings,
          setSelection,
          commitSpec,
          applyPatch,
          stepHistory,
          onJumpHistory,
          onOpenSnapshots: () => openOverlay({ kind: 'snapshots' }),
          onAddJdeData: () => openOverlay(openAddOrchOverlay('dataService')),
          session: { user: enterpriseOne.user, aisConnected: isAisSessionLive(handle.props) },
          onRender,
        })}
        {renderStudioOverlays({
          st,
          spec,
          enterpriseOne,
          metadataFacade: activeMetadataFacade,
          lastFailedTrace: handle.props.lastFailedTrace,
          onOpenInOrchestrator: handle.props.onOpenInOrchestrator,
          onSelect: setSelection,
          onPatch: applyPatch,
          onCommitSpec: commitSpec,
          onRender,
        })}
        {renderConnectedWorkspace({
          st,
          spec,
          viewSpec,
          activeCard,
          enterpriseOne,
          metadataFacade: activeMetadataFacade,
          onOpenInOrchestrator: handle.props.onOpenInOrchestrator,
          stackActions,
          setSelection,
          commitSpec,
          applyPatch,
          duplicateSelection,
          openOverlay,
          onOpenMoveMenu: (target, anchor) =>
            openStudioMoveMenuAtAnchor(st, st.history.present ?? spec, target, anchor, onRender),
          onRender,
        })}
        {renderStudioMoveOverlay({ st, spec, onChange, applyPatch, duplicateSelection, onRender })}
        {renderUndoToast(st, stepHistory, onRender)}
      </section>
    )
  }
}

const studioShell = css({
  display: 'flex',
  flexDirection: 'column',
  flex: '1 1 auto',
  background: color.surface,
  border: `1px solid ${color.border}`,
  borderRadius: '8px',
  overflow: 'hidden',
  minWidth: 0,
  // Focus mode shows the true-size frame edge to edge: the shell drops its side borders and
  // spans the viewport, so a 1000px E1 frame fits a 1000px window whatever padding the page adds.
  '&:has([data-studio-focus-mode="true"])': {
    width: '100vw',
    marginInline: 'calc(50% - 50vw)',
    borderInlineWidth: 0,
    borderRadius: 0,
  },
})

const noticeStrip = css({
  padding: '8px 12px',
  borderBottom: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
})

const workspaceGrid = css({
  position: 'relative',
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) 304px',
  flex: '1 1 0px',
  minHeight: '360px',
  minWidth: 0,
  '@media (min-width: 1240px)': {
    gridTemplateColumns: 'minmax(0, 1fr) 340px',
  },
})

const workspaceCanvasOnly = css({
  gridTemplateColumns: 'minmax(0, 1fr)',
  '@media (min-width: 1240px)': {
    gridTemplateColumns: 'minmax(0, 1fr)',
  },
})

/** From 1400px the outline rail is wide enough for a nested block name such as `Branch / Plant Filter (MCU)`. */
const ROOMY_OUTLINE = '@media (min-width: 1400px)'

const workspaceOutlineOnly = css({
  gridTemplateColumns: 'minmax(0, 1fr)',
  '@media (min-width: 960px)': {
    gridTemplateColumns: '200px minmax(0, 1fr)',
  },
  '@media (min-width: 1240px)': {
    gridTemplateColumns: '228px minmax(0, 1fr)',
  },
  [ROOMY_OUTLINE]: { gridTemplateColumns: '264px minmax(0, 1fr)' },
})

const workspaceWithOutline = css({
  '@media (min-width: 960px)': {
    gridTemplateColumns: '188px minmax(0, 1fr) 280px',
  },
  '@media (min-width: 1240px)': {
    gridTemplateColumns: '228px minmax(0, 1fr) 340px',
  },
  [ROOMY_OUTLINE]: { gridTemplateColumns: '264px minmax(0, 1fr) 340px' },
})

const outlineScrim = css({
  display: 'none',
  '@media (max-width: 959px)': {
    display: 'block',
    position: 'absolute',
    inset: 0,
    background: tokens['core.disabled.2'],
    zIndex: zIndex.stickyActive,
  },
})

const outlineHost = css({
  display: 'grid',
  minWidth: 0,
  minHeight: 0,
  '@media (max-width: 959px)': {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    width: '248px',
    zIndex: zIndex.floating,
    boxShadow: elevation.lg,
  },
})

const canvasStage = css({
  background: color.surfaceSubtle,
  padding: '12px 16px',
  overflowY: 'auto',
  overflowX: 'auto',
  minWidth: 0,
  '@media (min-width: 1240px)': {
    padding: '18px 24px',
  },
  // Focus mode hides the stage scrollbar: its gutter would take 15px from a true-size 1000px frame.
  '&[data-studio-focus-mode="true"]': { padding: 0, scrollbarWidth: 'none' },
})

const canvasFrame = css({
  display: 'grid',
  gap: '12px',
  width: '100%',
  maxWidth: '920px',
  margin: '0 auto',
  minWidth: 0,
  boxSizing: 'border-box',
})

const headerTargetBtn = css({
  appearance: 'none',
  margin: '0 -8px',
  background: 'transparent',
  textAlign: 'left',
  fontFamily: 'inherit',
  display: 'flex',
  alignItems: 'flex-start',
  justifyContent: 'space-between',
  gap: '12px',
  padding: '6px 8px',
  borderRadius: '6px',
  cursor: 'pointer',
  border: '2px solid transparent',
  transition: 'border-color 120ms ease, background-color 120ms ease',
  '&:hover': { borderColor: color.brandTint, background: color.surface },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '2px' },
  '@media (forced-colors: active)': {
    borderColor: 'Canvas',
    '&:hover': { borderColor: 'CanvasText' },
    '&:focus-visible': { outline: '2px solid Highlight' },
  },
})

const headerTargetSelected = css({
  borderColor: color.brandHover,
  background: color.surface,
  '&:hover': { borderColor: color.brandHover, background: color.surface },
  '@media (forced-colors: active)': {
    borderColor: 'Highlight',
    '&:hover': { borderColor: 'Highlight' },
  },
})

const cardHeaderText = css({ display: 'grid', gap: '2px', minWidth: 0 })

const cardHeading = css({
  margin: 0,
  fontSize: typeScale.lg,
  fontWeight: 600,
  color: color.text,
  lineHeight: 1.3,
})

const cardDesc = css({
  margin: 0,
  fontSize: typeScale.sm,
  color: color.textSecondary,
  lineHeight: 1.45,
})

const cardSelectedPill = css({
  flexShrink: 0,
  padding: '2px 8px',
  borderRadius: '999px',
  background: color.brandHover,
  color: color.actionText,
  fontSize: typeScale.xxs,
  fontWeight: 600,
  '@media (forced-colors: active)': {
    forcedColorAdjust: 'none',
    border: '1px solid Highlight',
    background: 'Highlight',
    color: 'HighlightText',
  },
})

const addBlockBar = css({
  display: 'flex',
  justifyContent: 'center',
  paddingTop: '10px',
  borderTop: `1px dashed ${color.border}`,
})

const pickerGroups = css({ display: 'grid', gap: '12px' })
const pickerGroup = css({
  display: 'grid',
  gap: '6px',
  border: '1px solid transparent',
  '@media (forced-colors: active)': { borderColor: 'CanvasText' },
})
const pickerGroupLabel = css({
  fontSize: typeScale.xxs,
  fontWeight: 600,
  letterSpacing: '0.04em',
  textTransform: 'uppercase',
  color: color.textSecondary,
})

const pickerGrid = css({
  display: 'grid',
  gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
  gap: '8px',
  '@media (max-width: 780px)': {
    gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
  },
})

const pickerGridFive = css({
  display: 'grid',
  gridTemplateColumns: 'repeat(5, minmax(0, 1fr))',
  gap: '8px',
  '@media (max-width: 780px)': {
    gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
  },
})

const pickerOption = css({
  all: 'unset',
  boxSizing: 'border-box',
  display: 'grid',
  width: '100%',
  alignContent: 'start',
  gap: '6px',
  padding: '8px 9px 10px',
  background: color.surface,
  border: `1px solid ${color.border}`,
  borderRadius: '7px',
  cursor: 'pointer',
  transition: 'border-color 120ms ease, background-color 120ms ease',
  '&:hover': { borderColor: color.brand, background: color.brandTint },
  '&:focus-visible': { outline: `2px solid ${color.focus}` },
})

const pickerOptionCard = css({
  display: 'grid',
  gap: '6px',
  alignContent: 'start',
})

const pickerOptionDisabled = css({
  cursor: 'not-allowed',
  opacity: 0.72,
  '&:hover': { borderColor: color.border, background: color.surface },
})

const pickerReason = css({
  fontSize: typeScale.xs,
  color: color.textSecondary,
  lineHeight: 1.35,
})

const pickerRefRow = css({
  display: 'grid',
  gap: '2px',
})

const pickerRefLabel = css({
  fontSize: typeScale.xs,
  color: color.textSecondary,
})

const pickerOptTop = css({
  display: 'flex',
  alignItems: 'center',
  gap: '7px',
})

const pickerIconWrap = css({
  width: '24px',
  height: '24px',
  borderRadius: '5px',
  background: color.brandTint,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  flexShrink: 0,
})

const pickerOptTitle = css({ fontSize: typeScale.sm, fontWeight: 600, color: color.text })
const pickerOptDesc = css({ fontSize: typeScale.xs, color: color.textSecondary, lineHeight: 1.35 })

const modalHint = css({ margin: '0 0 10px', fontSize: typeScale.sm, lineHeight: 1.45 })

const promptPre = css({
  margin: 0,
  maxHeight: '320px',
  overflow: 'auto',
  padding: '12px',
  borderRadius: '6px',
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
  fontFamily: font.mono,
  fontSize: typeScale.xs,
  lineHeight: 1.5,
  whiteSpace: 'pre-wrap',
})
const livePreviewStrip = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  padding: '6px 10px',
  borderRadius: '6px',
  background: color.brandTint,
  border: `1px solid ${color.brand}`,
})
const livePreviewLabel = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  fontSize: typeScale.xs,
  fontWeight: 600,
  color: color.brandHover,
})
const livePreviewControls = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '8px',
})
const rowStepper = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  padding: '2px 4px',
  borderRadius: '5px',
  background: color.surface,
  border: `1px solid ${color.border}`,
})
const rowStepBtn = css({
  appearance: 'none',
  margin: 0,
  padding: 0,
  width: '20px',
  height: '20px',
  borderRadius: '4px',
  border: 'none',
  background: 'transparent',
  color: color.text,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
  '&:hover': { background: color.surfaceSubtle },
  '&:focus-visible': { outline: `2px solid ${color.focus}` },
})
const rowStepText = css({
  fontSize: typeScale.xxs,
  fontWeight: 600,
  color: color.textSecondary,
  fontVariantNumeric: 'tabular-nums',
  padding: '0 2px',
})
const canvasControlStrip = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '6px 8px',
  marginBottom: '8px',
  padding: '4px 8px',
  borderRadius: '6px',
  background: color.surface,
  border: `1px solid ${color.border}`,
})
const viewportControls = css({
  display: 'inline-flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '6px',
})
const frameWarning = css({
  display: 'flex',
  alignItems: 'center',
  gap: '4px',
  fontSize: typeScale.xs,
  background: color.warningTint,
  color: color.warning,
  padding: '2px 6px',
  borderRadius: '4px',
})
const frameReadoutPill = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  fontSize: typeScale.xxs,
  fontWeight: 600,
  color: color.brandHover,
  background: color.brandTint,
  borderRadius: '999px',
  padding: '2px 7px',
  whiteSpace: 'nowrap',
})
const frameReadoutOff = css({ color: color.warning, background: color.warningTint })
const togglePill = css({
  appearance: 'none',
  margin: 0,
  display: 'inline-flex',
  alignItems: 'center',
  gap: '5px',
  height: '24px',
  padding: '0 8px',
  borderRadius: '5px',
  border: '1px solid transparent',
  background: 'transparent',
  color: color.textSecondary,
  fontFamily: 'inherit',
  fontSize: typeScale.xs,
  fontWeight: 600,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  '&:hover': { background: color.surfaceSubtle, color: color.text },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
const togglePillActive = css({
  appearance: 'none',
  margin: 0,
  display: 'inline-flex',
  alignItems: 'center',
  gap: '5px',
  height: '24px',
  padding: '0 8px',
  borderRadius: '5px',
  border: `1px solid ${color.brand}`,
  background: color.brandTint,
  color: color.brandHover,
  fontFamily: 'inherit',
  fontSize: typeScale.xs,
  fontWeight: 600,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
  '@media (forced-colors: active)': {
    outline: '2px solid Highlight',
    outlineOffset: '-1px',
    borderColor: 'Highlight',
  },
})
const canvasWorkSplit = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: '12px',
  alignItems: 'start',
  minWidth: 0,
})
const canvasWorkSplitOpen = css({
  gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
  '@media (max-width: 820px)': {
    gridTemplateColumns: 'minmax(0, 1fr)',
  },
})
const scenarioLabel = css({
  fontSize: typeScale.xxs,
  fontWeight: 600,
  color: color.textSecondary,
  whiteSpace: 'nowrap',
})
const dockedPreviewPane = css({
  padding: '12px',
  borderRadius: '8px',
  border: `1px solid ${color.brand}`,
  background: color.surface,
  display: 'grid',
  gap: '10px',
  minWidth: 0,
  alignContent: 'start',
  position: 'sticky',
  top: 0,
  maxHeight: 'calc(100vh - 180px)',
  overflowY: 'auto',
})
const dockedPreviewPill = css({
  fontSize: typeScale.xxs,
  fontWeight: 600,
  color: color.brandHover,
  background: color.brandTint,
  borderRadius: '999px',
  padding: '2px 7px',
  whiteSpace: 'nowrap',
})
const dockedPreviewHeader = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  paddingBottom: '8px',
  borderBottom: `1px solid ${color.border}`,
  fontSize: typeScale.xs,
})
const dockedPreviewTitle = css({
  fontSize: typeScale.xs,
  fontWeight: 600,
  color: color.brandHover,
})
const drawerContextShell = css({
  maxWidth: '540px',
  marginLeft: 'auto',
  marginRight: 0,
  padding: '16px',
  borderRadius: '10px',
  border: `2px solid ${color.brand}`,
  background: color.surface,
  boxShadow: elevation.lg,
})
const drawerContextBanner = css({
  display: 'flex',
  alignItems: 'center',
  gap: '6px',
  padding: '6px 10px',
  borderRadius: '6px',
  background: color.brandTint,
  color: color.brandHover,
  fontSize: typeScale.xs,
  fontWeight: 600,
})
const canvasFrameE1 = css({
  maxWidth: '1000px',
  margin: '0 auto',
  padding: '16px',
  borderRadius: '8px',
  border: `1px dashed ${color.borderStrong}`,
  background: color.page,
})
const canvasFrameCafeOne = css({
  maxWidth: `${CAFEONE_WIDTH}px`,
  margin: '0 auto',
  padding: '14px',
  borderRadius: '8px',
  border: `1px dashed ${color.brand}`,
  background: color.page,
})
const inlineTitleInput = css({
  width: '100%',
  fontFamily: 'inherit',
  fontSize: typeScale.lg,
  fontWeight: 600,
  color: color.text,
  background: color.surface,
  border: `1px solid ${color.brand}`,
  borderRadius: '4px',
  padding: '3px 8px',
  outline: 'none',
})
const inlineDescInput = css({
  width: '100%',
  fontFamily: 'inherit',
  fontSize: typeScale.sm,
  color: color.text,
  background: color.surface,
  border: `1px solid ${color.brand}`,
  borderRadius: '4px',
  padding: '4px 8px',
  outline: 'none',
})
const canvasFramePrint = css({
  maxWidth: '794px',
  margin: '0 auto',
  padding: '28px 32px',
  borderRadius: '4px',
  border: `1px solid ${color.borderStrong}`,
  background: color.surface,
  boxShadow: elevation.md,
})
const canvasFrameHandheld = css({
  maxWidth: '384px',
  margin: '0 auto',
  padding: '12px',
  borderRadius: '16px',
  border: `2px solid ${color.borderStrong}`,
  background: color.surface,
  boxShadow: elevation.lg,
})
const canvasFrameHmi = css({
  maxWidth: '1280px',
  margin: '0 auto',
  padding: '14px 16px',
  borderRadius: '10px',
  border: `2px solid ${color.headerBorder}`,
  background: color.surface,
})
const undoToastBar = css({
  position: 'fixed',
  bottom: '16px',
  left: '50%',
  transform: 'translateX(-50%)',
  zIndex: zIndex.fixed,
  display: 'inline-flex',
  alignItems: 'center',
  gap: '10px',
  padding: '8px 14px',
  borderRadius: '8px',
  border: `1px solid ${color.borderStrong}`,
  background: color.surface,
  color: color.text,
  fontSize: typeScale.sm,
  fontWeight: 600,
  boxShadow: elevation.lg,
})
const canvasFrameTrueE1 = css({
  width: '1000px',
  flex: '0 0 1000px',
  maxWidth: '1000px',
  boxSizing: 'border-box',
})
const canvasFrameTrueCafeOne = css({ width: `${CAFEONE_WIDTH}px`, maxWidth: `${CAFEONE_WIDTH}px` })
const canvasFrameTrueHandheld = css({ width: '384px', maxWidth: '384px' })
const canvasFrameTrueHmi = css({ width: '1280px', maxWidth: '1280px' })
const canvasFrameTruePrint = css({ width: '794px', maxWidth: '794px' })

const VIEWPORT_FRAME_STYLE: Record<CanvasViewportMode, ReturnType<typeof css> | undefined> = {
  full: undefined,
  e1: canvasFrameE1,
  cafeone: canvasFrameCafeOne,
  handheld: canvasFrameHandheld,
  hmi: canvasFrameHmi,
  print: canvasFramePrint,
}

const VIEWPORT_TRUE_SIZE_STYLE: Record<CanvasViewportMode, ReturnType<typeof css> | undefined> = {
  full: undefined,
  e1: canvasFrameTrueE1,
  cafeone: canvasFrameTrueCafeOne,
  handheld: canvasFrameTrueHandheld,
  hmi: canvasFrameTrueHmi,
  print: canvasFrameTruePrint,
}
