import {
  CAFEONE_WIDTH,
  type CanvasViewportMode,
  workspaceGrid,
  workspaceCanvasOnly,
  workspaceOutlineOnly,
  workspaceWithOutline,
  outlineScrim,
  outlineHost,
  canvasStage,
  canvasFrame,
  headerTargetBtn,
  headerTargetSelected,
  cardHeaderText,
  cardHeading,
  cardDesc,
  cardSelectedPill,
  addBlockBar,
  pickerGroups,
  pickerGroup,
  pickerGroupLabel,
  pickerGrid,
  pickerGridFive,
  pickerOption,
  pickerOptionCard,
  pickerOptionDisabled,
  pickerReason,
  pickerRefRow,
  pickerRefLabel,
  pickerOptTop,
  pickerIconWrap,
  pickerOptTitle,
  pickerOptDesc,
  livePreviewStrip,
  livePreviewLabel,
  livePreviewControls,
  rowStepper,
  rowStepBtn,
  rowStepText,
  canvasControlStrip,
  viewportControls,
  frameWarning,
  frameReadoutPill,
  frameReadoutOff,
  canvasWorkSplit,
  canvasWorkSplitOpen,
  scenarioLabel,
  dockedPreviewPane,
  dockedPreviewPill,
  dockedPreviewHeader,
  dockedPreviewTitle,
  drawerContextShell,
  drawerContextBanner,
  inlineTitleInput,
  inlineDescInput,
  VIEWPORT_FRAME_STYLE,
  VIEWPORT_TRUE_SIZE_STYLE,
} from './visual-studio-styles.ts'
import { css, on, ref, type Handle, type RemixNode } from 'remix/component'
import { type EnterpriseOne } from '@tamesystems/rondo-host'
import {
  createReadOnlyHostMembrane,
  StackRenderer,
  type CanvasDataScenario,
  type StackBlock,
  type StackCanvasEditor,
  type StackCard,
  type StackSelection,
  type StackSpec,
} from '@tamesystems/rondo-stacks'
import {
  Banner,
  Button,
  color,
  Icon,
  ModalDialog,
  observeResize,
  requestRender,
  SegmentedControl,
  Select,
  TextInput,
} from '@tamesystems/rondo-ui'
import {
  BLOCK_CATEGORIES,
  BLOCK_PICKER_OPTIONS,
  blockStarterAvailability,
  type BlockPickerOption,
} from './block-catalog.ts'
import { BlockMiniPreview, blockMiniTrigger } from './BlockMiniPreview.tsx'
import { extractCardFlowGraph, renderFlowMapView } from './FlowMapView.tsx'
import type { AddBlockTarget } from './InspectorParts.tsx'
import { allocateUniqueId, resolveStudioScenarioEffectMode } from './studio-helpers.ts'
import { StudioInspector } from './StudioInspector.tsx'
import { StudioOutlineRail } from './StudioOutlineRail.tsx'
import { dragTargetFromSelection } from './visual-studio-moves.ts'
import { renderVisualStudioCanvasSurface } from './visual-studio-surface.tsx'
import {
  isEditableTarget,
  type CanvasStageOptions,
  type ShortcutHandlers,
  type StudioWorkspaceProps,
} from './visual-studio-state.ts'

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

export function renderBlockPicker(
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

export function renderLivePreviewBanner(options: {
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

export function renderSandboxErrorBanner(options: {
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

export function renderCanvasHeaders(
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

export type { CanvasViewportMode }

export const VIEWPORT_OPTIONS: readonly {
  readonly value: CanvasViewportMode
  readonly label: string
}[] = [
  { value: 'full', label: 'Classic' },
  { value: 'e1', label: 'E1 1000' },
  { value: 'cafeone', label: 'CaféOne' },
  { value: 'handheld', label: 'Handheld' },
  { value: 'hmi', label: 'HMI' },
  { value: 'print', label: 'Print' },
]

export function resolveDesignRendererViewport(
  mode: CanvasViewportMode,
): 'desktop' | 'handheld' | 'hmi' {
  if (mode === 'handheld') {
    return 'handheld'
  }
  if (mode === 'hmi') {
    return 'hmi'
  }
  return 'desktop'
}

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

export function renderFrameReadout(
  viewport: CanvasViewportMode,
  measuredWidth?: number,
): RemixNode {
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

export const SCENARIO_OPTIONS: readonly {
  readonly value: CanvasDataScenario
  readonly label: string
}[] = [
  { value: 'sample', label: 'Sample' },
  { value: 'sandbox', label: 'Sandbox live' },
  { value: 'empty', label: 'Empty' },
  { value: 'dense', label: '25 rows' },
  { value: 'error', label: 'Error' },
  { value: 'unknown', label: 'Unconfirmed' },
]

export function findParentCardForDrawer(
  spec: StackSpec,
  drawerCardId: string,
): StackCard | undefined {
  const graph = extractCardFlowGraph(spec)
  const parent = graph.find(
    (node) =>
      node.card.id !== drawerCardId &&
      node.edges.some((edge) => edge.kind === 'drawer' && edge.targetCardId === drawerCardId),
  )
  return parent?.card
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

function renderFocusTogglePill(
  renderTogglePillButton: CanvasStageOptions['renderTogglePillButton'],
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
  renderTogglePillButton: CanvasStageOptions['renderTogglePillButton'],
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
  readonly moveSelectedAnchor: { current: HTMLButtonElement | undefined }
  readonly moveSelectedDisabled?: boolean | undefined
  readonly renderTogglePillButton: CanvasStageOptions['renderTogglePillButton']
}): RemixNode {
  const { viewport, scenario, measuredFrameWidth, controlWidth } = options
  const narrowCafeOne =
    viewport === 'cafeone' && measuredFrameWidth !== undefined && measuredFrameWidth < CAFEONE_WIDTH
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
        {renderFocusTogglePill(
          options.renderTogglePillButton,
          options.focusMode,
          options.onToggleFocusMode,
        )}
      </div>
      <div mix={viewportControls}>
        {options.onMoveSelected ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={options.moveSelectedDisabled === true}
            ariaLabel="Move selected item to…"
            buttonRef={(el) => {
              options.moveSelectedAnchor.current = el
            }}
            onPress={() => {
              if (options.moveSelectedAnchor.current !== undefined) {
                options.onMoveSelected?.(options.moveSelectedAnchor.current)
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
          options.renderTogglePillButton,
          options.parentCardTitle,
          options.drawerContextOpen,
          options.onToggleDrawerContext,
        )}
        {options.onToggleDockedPreview
          ? options.renderTogglePillButton({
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

export function stackNeedsAisDataService(spec: StackSpec): boolean {
  return Object.values(spec.orchestrations).some((binding) => binding.dataService !== undefined)
}

export function stripDataServiceAutoLoads(spec: StackSpec): StackSpec {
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
  createReadOnlyPreviewHost: CanvasStageOptions['createReadOnlyPreviewHost'],
  verifiedReadOnlyOrchestrations?: ReadonlySet<string>,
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
        enterpriseOne={createReadOnlyPreviewHost(
          enterpriseOne,
          previewSpec,
          verifiedReadOnlyOrchestrations,
        )}
        effectMode="preview"
        viewport={resolveDesignRendererViewport(viewport)}
      />
    </aside>
  )
}

export function renderGhostDiffBanner(opts: CanvasStageOptions): RemixNode {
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

export function renderCanvasStage(opts: CanvasStageOptions): RemixNode {
  const { spec, activeCard, selection } = opts
  const viewport = opts.canvasViewport ?? 'full'
  const scenario = opts.previewScenario ?? 'sample'
  const effectMode = resolveStudioScenarioEffectMode(scenario)
  const rendererViewport = resolveDesignRendererViewport(viewport)
  const editor = createCanvasEditorProps(opts, activeCard)
  const renderSurface = (candidateSpec: StackSpec) =>
    renderVisualStudioCanvasSurface({
      spec: candidateSpec,
      enterpriseOne: createReadOnlyHostMembrane(opts.enterpriseOne, {
        reason:
          'Studio Design canvas runs in a ReadOnlyHost membrane and cannot dispatch live writes.',
      }).enterpriseOne,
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
        moveSelectedAnchor: opts.moveSelectedAnchor,
        moveSelectedDisabled: moveSelected.disabled,
        renderTogglePillButton: opts.renderTogglePillButton,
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
        {renderDockedPreviewPane(
          opts.dockedPreviewOpen,
          spec,
          opts.enterpriseOne,
          viewport,
          opts.createReadOnlyPreviewHost,
          opts.verifiedReadOnlyOrchestrations,
        )}
      </div>
    </div>
  )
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

export function attachShortcuts(signal: AbortSignal, handlers: ShortcutHandlers): void {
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

export function renderStudioWorkspace(opts: StudioWorkspaceProps): RemixNode {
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
