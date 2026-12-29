import {
  CHIP_NAME_CHARS,
  studioChromeHeader,
  envModePill,
  envModeReadOnly,
  envModeAuthoring,
  studioTopBar,
  studioTopLeft,
  studioTopRight,
  docTitleGroup,
  badgeNoShrink,
  monoHeaderId,
  mutedTiny,
  studioSubBar,
  subBarTabsWrap,
  subBarTools,
  undoRedoGroup,
  subDivider,
  subFootprintChip,
  footprintChipGroup,
  subFootprintWrite,
  monoTiny,
  monoWhole,
  subToolBtn,
  breadcrumbBar,
  crumbBackBtn,
  crumbWrap,
  crumbLink,
  mutedSmall,
  docTitle,
  actionMenu,
  headerActions,
} from './orchestrator-studio-styles.ts'
import { on, ref, type Handle, type RemixNode } from 'remix/component'
import { type StackSpec } from '@tamesystems/rondo-stacks/core'
import {
  Button,
  Icon,
  observeResize,
  plural,
  requestRender,
  SegmentedControl,
  StatusBadge,
  TextInput,
  ToggleButton,
  type IconName,
} from '@tamesystems/rondo-ui'
import { summarizeOrchestrationNarrative, type JdeObjectTouchpoint } from './explorer.ts'
import { lintOrchestrationDocument } from './graph-ir.ts'
import { traceOrchestrationImpact } from './impact.ts'
import { documentPermissions } from './LifecycleModal.tsx'
import {
  GIT_REVIEW_BUNDLE_DESCRIPTOR,
  STUDIO_ZIP_TRANSFER_DESCRIPTOR,
} from './native-zip-transfer.ts'
import { riskPreflightCopy } from './OrchestratorPanels.tsx'
import { studioModalOf, type StudioTab } from './studio-chrome-fsm.ts'
import { type StudioReadClient } from './studio-client.ts'
import { type StudioWriteClient } from './studio-write-client.ts'
import { formatLifecycleLabel } from './udo-catalog.ts'
import {
  buildWorkbenchGitBundle,
  canRedoWorkbenchDoc,
  canUndoWorkbenchDoc,
  diffWorkbenchDocEntries,
  redoWorkbenchDoc,
  resetWorkbenchDraft,
  undoWorkbenchDoc,
  viewOrchestrationDraft,
  workbenchDocumentIdentity,
  type WorkbenchDoc,
} from './workbench-doc.ts'
import {
  activeConnectionSecrets,
  CATALOG_BREAKPOINT,
  FOOTPRINT_CHIP_LIMIT,
  hasInspector,
  isBlankNewUdo,
  isCompactChrome,
  isDenseChrome,
  type DocumentActionOptions,
  type OrchestratorStudioProps,
  type StudioWorkbenchState,
} from './studio-workbench-types.ts'
import {
  buildDraftScopeForUdo,
  captureDocumentTicket,
  casDraft,
  commitOrchestrationWirePatches,
  currentDeploymentGraph,
  deriveGraphUsesDependencies,
  dispatchChrome,
  exportBundle,
  resolveEffectiveRiskAssessment,
} from './studio-workbench-core.ts'
import {
  canCreateService,
  canSaveNew,
  documentFootprint,
  inspectJdeTouchpoint,
  navigateBackBreadcrumb,
  saveNewService,
} from './studio-catalog.tsx'

function renderBreadcrumbTrail(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  onRender: () => void,
): RemixNode {
  if (st.navTrail.length === 0) {
    return null
  }
  return (
    <nav mix={breadcrumbBar} aria-label="UDO navigation history">
      <button
        type="button"
        mix={[
          crumbBackBtn,
          on('click', () => navigateBackBreadcrumb(st, client, st.navTrail.length - 1, onRender)),
        ]}
      >
        ← Back
      </button>
      {st.navTrail.map((crumb, idx) => (
        <span key={`${crumb.omwObjectName}-${idx}`} mix={crumbWrap}>
          <button
            type="button"
            mix={[crumbLink, on('click', () => navigateBackBreadcrumb(st, client, idx, onRender))]}
          >
            {crumb.name}
          </button>
          <span mix={mutedTiny} aria-hidden="true">
            ›
          </span>
        </span>
      ))}
    </nav>
  )
}

interface TabDescriptor {
  readonly id: StudioTab
  readonly label: string
  readonly count?: string | undefined
  readonly title?: string | undefined
  readonly alert?: boolean | undefined
}

function formatDiffTabBadge(diffsCount: number, lintCount: number): string | undefined {
  if (diffsCount > 0) {
    return String(diffsCount)
  }
  return lintCount > 0 ? plural(lintCount, 'warning') : undefined
}

function buildTabLabels(
  st: StudioWorkbenchState,
  doc: WorkbenchDoc,
  stacks: readonly StackSpec[],
): readonly TabDescriptor[] {
  const orchDraft = doc.family === 'orchestration' ? viewOrchestrationDraft(doc) : undefined
  const snapshot = currentDeploymentGraph(st, doc)
  const effectiveDeps = deriveGraphUsesDependencies(snapshot, st.dependencies)
  const usagesCount = orchDraft ? traceOrchestrationImpact(orchDraft, stacks).length : 0
  const diffsCount = diffWorkbenchDocEntries(doc).length
  const lintCount = orchDraft ? lintOrchestrationDocument(orchDraft, effectiveDeps).length : 0
  const impactTotal = documentFootprint(doc, effectiveDeps, snapshot).length
  const impactTitle = `${plural(impactTotal, 'JD Edwards object')} used, ${plural(effectiveDeps.length, { one: 'dependency', other: 'dependencies' })}, ${plural(usagesCount, 'Rondo app usage')}`
  const diffBadge = formatDiffTabBadge(diffsCount, lintCount)
  const isComponentDoc = doc.family !== 'orchestration'
  return [
    { id: 'flow', label: isComponentDoc ? 'Editor' : 'Flow' },
    {
      id: 'impact',
      label: 'Impact',
      count: impactTotal > 0 ? String(impactTotal) : undefined,
      title: impactTitle,
    },
    { id: 'test', label: 'Test' },
    {
      id: 'diff',
      label: 'Diff & Source',
      count: diffBadge,
    },
    { id: 'ops', label: 'Ops' },
  ]
}

function renderUndoRedoButtons(
  st: StudioWorkbenchState,
  doc: WorkbenchDoc,
  onRender: () => void,
): RemixNode {
  const canUndo = canUndoWorkbenchDoc(doc)
  const canRedo = canRedoWorkbenchDoc(doc)
  return (
    <>
      <button
        type="button"
        aria-label="Undo"
        disabled={!canUndo}
        title={canUndo ? 'Undo last local draft change' : 'Nothing to undo'}
        mix={[
          subToolBtn,
          on('click', () => {
            st.doc = undoWorkbenchDoc(doc)
            onRender()
          }),
        ]}
      >
        <Icon name="undo" size={12} />
        <span hidden={isDenseChrome(st.viewportWidth)}>Undo</span>
      </button>
      <button
        type="button"
        aria-label="Redo"
        disabled={!canRedo}
        title={canRedo ? 'Redo local draft change' : 'Nothing to redo'}
        mix={[
          subToolBtn,
          on('click', () => {
            st.doc = redoWorkbenchDoc(doc)
            onRender()
          }),
        ]}
      >
        <Icon name="redo" size={12} />
        <span hidden={isDenseChrome(st.viewportWidth)}>Redo</span>
      </button>
    </>
  )
}

function MoreActions(handle: Handle<{ children: RemixNode }>) {
  let open = false
  function setOpen(next: boolean) {
    open = next
    void handle.update()
  }
  return () => (
    <div
      mix={[
        on('focusout', (event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            setOpen(false)
          }
        }),
        on('keydown', (event) => {
          if (open && event.key === 'Escape') {
            event.stopPropagation()
            event.currentTarget.querySelector('button')?.focus()
            setOpen(false)
          }
        }),
      ]}
    >
      <Button variant="secondary" size="sm" ariaExpanded={open} onPress={() => setOpen(!open)}>
        More <Icon name="chevronDown" size={12} />
      </Button>
      {open ? (
        <div mix={[actionMenu, on('click', () => setOpen(false))]}>{handle.props.children}</div>
      ) : null}
    </div>
  )
}

function renderDocumentActions(options: DocumentActionOptions, more: RemixNode): RemixNode {
  const { st, client, doc, onRender } = options
  const id = workbenchDocumentIdentity(doc)
  const diffs = diffWorkbenchDocEntries(doc)
  const creating = id.omwObjectName === '' && doc.family === 'orchestration'
  const canStore =
    !creating && (diffs.length > 0 || st.corruptDraftReason !== undefined) && doc.editable
  const scope = buildDraftScopeForUdo(st, client, doc.family, id.omwObjectName)
  return (
    <div mix={headerActions}>
      {doc.conflict ? <StatusBadge tone="danger" icon="alert" label="Baseline conflict" /> : null}
      {diffs.length > 0 ? (
        <Button
          size="sm"
          variant="primary"
          onPress={() => {
            st.wireDiffDrawerOpen = true
            onRender()
          }}
        >
          {`Review changes (${diffs.length})`}
        </Button>
      ) : null}
      {creating ? (
        <>
          <span style={{ maxWidth: '16em' }}>
            <TextInput
              id="orch-new-name"
              ariaLabel="Service name"
              placeholder="Service name"
              size="sm"
              value={id.name}
              onChange={(value) => {
                commitOrchestrationWirePatches(st, captureDocumentTicket(st), [
                  { op: 'set', path: ['name'], value },
                ])
                onRender()
              }}
            />
          </span>
          <Button
            size="sm"
            variant="primary"
            disabled={!canSaveNew(options)}
            onPress={() => void saveNewService(options)}
          >
            {`Save to ${options.writeClient.environment}`}
          </Button>
        </>
      ) : null}
      {canStore ? (
        <>
          <Button
            size="sm"
            variant="secondary"
            onPress={() => {
              void casDraft(st, scope, { doc }, onRender, () => {
                st.notice = {
                  tone: 'success',
                  headline: `Saved local draft for ${id.name}`,
                  detail:
                    'Stored in scoped browser workspace storage without modifying JD Edwards.',
                }
              })
            }}
          >
            Save draft
          </Button>
        </>
      ) : null}
      <Button
        size="sm"
        variant="secondary"
        title={`Import or export a ${STUDIO_ZIP_TRANSFER_DESCRIPTOR.label}`}
        onPress={() => {
          dispatchChrome(st, { type: 'OPEN_LIFECYCLE_MODAL' })
          onRender()
        }}
      >
        Lifecycle and publishing
      </Button>
      <MoreActions key={st.docLoadId}>
        {more}
        {renderStackAndExportActions(options)}
        {canStore ? (
          <Button
            size="sm"
            variant="ghost"
            onPress={() => {
              void casDraft(st, scope, 'del', onRender, () => {
                st.connectionSecrets.clear()
                st.doc = resetWorkbenchDraft(st.doc ?? doc)
                st.notice = undefined
              })
            }}
          >
            Reset draft
          </Button>
        ) : null}
      </MoreActions>
    </div>
  )
}

function renderStackAndExportActions(options: DocumentActionOptions): RemixNode {
  const { st, doc, props, onRender } = options
  return (
    <>
      <Button
        size="sm"
        variant="secondary"
        title={GIT_REVIEW_BUNDLE_DESCRIPTOR.description}
        onPress={() => {
          try {
            const bundle = buildWorkbenchGitBundle(doc, st.dependencies, {
              pendingConnectionSecrets: activeConnectionSecrets(st),
            })
            const detail =
              doc.family === 'orchestration'
                ? 'Includes lossless metadata, Mermaid flowchart, XState v6 JSON, dependencies, and lint report.'
                : 'Includes native metadata, manifest, dependencies, and wire diffs.'
            const label = `${GIT_REVIEW_BUNDLE_DESCRIPTOR.label} (${Object.keys(bundle.files).length} files)`
            void exportBundle(st, props, bundle, label, detail, onRender)
          } catch (caught: unknown) {
            st.notice = {
              tone: 'warning',
              headline: 'Export blocked',
              detail: caught instanceof Error ? caught.message : String(caught),
            }
            onRender()
          }
        }}
      >
        <Icon name="download" size={14} />
        {`Export ${GIT_REVIEW_BUNDLE_DESCRIPTOR.label}`}
      </Button>
      {props.onReturnToStack && props.returnStackTitle ? (
        <Button size="sm" variant="secondary" onPress={props.onReturnToStack}>
          <Icon name="arrowLeft" size={14} />
          {`Back to ${props.returnStackTitle}`}
        </Button>
      ) : null}
      {props.onCreateStackFromOrchestration && doc.family === 'orchestration' ? (
        <Button
          size="sm"
          variant="primary"
          onPress={() => props.onCreateStackFromOrchestration?.(viewOrchestrationDraft(doc))}
        >
          <Icon name="plus" size={14} />
          Create stack app
        </Button>
      ) : null}
    </>
  )
}

function touchpointVerbShort(access: JdeObjectTouchpoint['access']): string {
  if (access === 'write') {
    return 'Writes'
  }
  return access === 'external' ? 'Calls' : 'Reads'
}

function renderSubDivider(show: boolean): RemixNode {
  return show ? <span mix={subDivider} aria-hidden="true" /> : null
}

function renderFlowAuthoringTools(
  st: StudioWorkbenchState,
  doc: WorkbenchDoc,
  leadingDivider: boolean,
  onRender: () => void,
): RemixNode {
  if (doc.family !== 'orchestration') {
    return null
  }
  const { debuggerOpen, addStepOpen } = st.chrome.context
  const dbgActive = debuggerOpen || st.debugSnapshot?.status === 'paused'
  return (
    <>
      {renderSubDivider(leadingDivider)}
      <ToggleButton
        variant="toolbar"
        size="sm"
        icon="play"
        pressed={dbgActive}
        onToggle={() => {
          dispatchChrome(st, { type: 'TOGGLE_DEBUGGER' })
          onRender()
        }}
      >
        {debuggerOpen ? 'Hide Debugger' : 'Debugger'}
      </ToggleButton>
      {!isDenseChrome(st.viewportWidth) ? renderSecondaryFlowTools(st, onRender) : null}
      <ToggleButton
        variant="toolbar"
        size="sm"
        icon="plus"
        pressed={addStepOpen}
        title={
          doc.server.lifecycle === 'shared' ? 'Adds to a local draft — Reserve to save' : undefined
        }
        onToggle={() => {
          dispatchChrome(st, { type: 'TOGGLE_ADD_STEP' })
          onRender()
        }}
      >
        Add Step
      </ToggleButton>
    </>
  )
}

function renderSecondaryFlowTools(st: StudioWorkbenchState, onRender: () => void): RemixNode {
  const { editStepsOpen } = st.chrome.context
  const aiOpen = studioModalOf(st.chrome) === 'aiArchitectModal'
  return (
    <>
      <ToggleButton
        variant="toolbar"
        size="sm"
        pressed={editStepsOpen}
        onToggle={() => {
          dispatchChrome(st, { type: 'TOGGLE_EDIT_STEPS' })
          onRender()
        }}
      >
        {editStepsOpen ? 'Done' : 'Reorder'}
      </ToggleButton>
      <ToggleButton
        variant="toolbar"
        size="sm"
        pressed={aiOpen}
        onToggle={() => {
          dispatchChrome(st, { type: aiOpen ? 'CLOSE_MODAL' : 'OPEN_AI_ARCHITECT' })
          onRender()
        }}
      >
        Draft from description
      </ToggleButton>
    </>
  )
}

function renderWalkthroughToggle(
  st: StudioWorkbenchState,
  stepCount: number,
  onRender: () => void,
): RemixNode {
  if (stepCount === 0) {
    return null
  }
  return (
    <ToggleButton
      variant="toolbar"
      size="sm"
      pressed={st.narrativeExpanded}
      onToggle={(next) => {
        st.narrativeExpanded = next
        onRender()
      }}
    >
      {st.narrativeExpanded ? 'Hide walkthrough' : `Walkthrough (${stepCount})`}
    </ToggleButton>
  )
}

interface FlowTools {
  readonly tools: RemixNode
  readonly more: RemixNode
}

function renderCompactFlowTools(
  st: StudioWorkbenchState,
  doc: WorkbenchDoc,
  walkthrough: RemixNode,
  onRender: () => void,
): FlowTools {
  const isFlow = doc.family === 'orchestration'
  return {
    tools: (
      <>
        {isFlow ? (
          <div mix={subBarTools}>{renderFlowAuthoringTools(st, doc, false, onRender)}</div>
        ) : null}
        {doc.editable ? (
          <span mix={undoRedoGroup}>{renderUndoRedoButtons(st, doc, onRender)}</span>
        ) : null}
      </>
    ),
    more: isFlow ? (
      <>
        {walkthrough}
        {renderSecondaryFlowTools(st, onRender)}
      </>
    ) : null,
  }
}

function renderFlowContextTools(options: {
  readonly st: StudioWorkbenchState
  readonly client: StudioReadClient
  readonly doc: WorkbenchDoc | undefined
  readonly props: OrchestratorStudioProps
  readonly onRender: () => void
}): FlowTools {
  const { st, client, doc, props, onRender } = options
  if (!doc || st.chrome.context.activeTab !== 'flow') {
    return { tools: null, more: null }
  }
  const orchDraft = doc.family === 'orchestration' ? viewOrchestrationDraft(doc) : undefined
  const snapshot = currentDeploymentGraph(st, doc)
  const effectiveDeps = deriveGraphUsesDependencies(snapshot, st.dependencies)
  const narrativeSteps = orchDraft
    ? summarizeOrchestrationNarrative(
        orchDraft,
        effectiveDeps,
        traceOrchestrationImpact(orchDraft, props.stacks ?? []),
        doc.family,
        snapshot,
      ).plainSteps.length
    : 0
  const walkthrough = renderWalkthroughToggle(st, narrativeSteps, onRender)
  const compact = renderCompactFlowTools(st, doc, walkthrough, onRender)
  if (isCompactChrome(st.viewportWidth)) {
    return compact
  }
  const footprint = documentFootprint(doc, effectiveDeps, snapshot)
  return renderWideFlowTools({
    st,
    client,
    doc,
    footprint,
    walkthrough,
    tucked: compact.more,
    onRender,
  })
}

/** How many chips the row has room for: names are counted in characters, so long ones fold into +N sooner. */
function footprintChipLimit(
  footprint: readonly JdeObjectTouchpoint[],
  dense: boolean,
  roomy: boolean,
): number {
  const budget = (dense ? 30 : 48) * (roomy ? 2 : 1)
  let used = 0
  let limit = 0
  for (const tp of footprint.slice(0, dense ? 2 : FOOTPRINT_CHIP_LIMIT)) {
    used += touchpointVerbShort(tp.access).length
    used += roomy ? tp.objectId.length : Math.min(tp.objectId.length, CHIP_NAME_CHARS)
    if (limit > 0 && used > budget) {
      break
    }
    limit += 1
  }
  return limit
}

interface FootprintChipsProps {
  readonly footprint: readonly JdeObjectTouchpoint[]
  /** How many chips the character budget allows, before the row is measured. */
  readonly limit: number
  readonly roomy: boolean
  readonly onInspect: (tp: JdeObjectTouchpoint) => void
  readonly onOpenImpact: () => void
}

/** The sub-bar's object chips: one more folds into +N while the row cuts short an ID that fits its chip. */
function FootprintChips(handle: Handle<FootprintChipsProps>) {
  let group: HTMLElement | undefined
  let folded = 0
  let objects = ''
  const foldWhileCut = () => {
    const cut = [...(group?.querySelectorAll('code') ?? [])].some((code) => {
      const clamp = Number.parseFloat(getComputedStyle(code).maxWidth)
      return code.scrollWidth > code.clientWidth && !(code.scrollWidth > clamp)
    })
    if (cut) {
      folded += 1
      requestRender(handle)
    }
  }
  const attach = ref((el: HTMLElement, signal: AbortSignal) => {
    group = el
    const header = el.closest('header')
    let width = header?.clientWidth
    // A header of another width starts over from the budgeted chips.
    observeResize(header ?? el, signal, () => {
      if (header?.clientWidth !== width) {
        width = header?.clientWidth
        folded = 0
        requestRender(handle)
      }
    })
  })
  return () => {
    const { footprint, limit, roomy, onInspect, onOpenImpact } = handle.props
    const ids = footprint.map((tp) => tp.objectId).join()
    if (ids !== objects) {
      objects = ids
      folded = 0
    }
    const shown = Math.max(0, limit - folded)
    const hidden = footprint.length - shown
    handle.queueTask(foldWhileCut)
    return (
      <span mix={[footprintChipGroup, attach]}>
        {footprint.slice(0, shown).map((tp) => (
          <button
            key={`${tp.kind}:${tp.objectId}`}
            type="button"
            title={`Inspect ${tp.objectId} schema & impact`}
            mix={[
              subFootprintChip,
              ...(tp.access === 'write' ? [subFootprintWrite] : []),
              on('click', () => onInspect(tp)),
            ]}
          >
            <span>{touchpointVerbShort(tp.access)}</span>
            <code mix={roomy ? [monoTiny, monoWhole] : monoTiny}>{tp.objectId}</code>
          </button>
        ))}
        {hidden > 0 ? (
          <button
            type="button"
            title={`Open Impact to see ${plural(hidden, 'more object')}`}
            mix={[subFootprintChip, on('click', onOpenImpact)]}
          >
            {`+${hidden}`}
          </button>
        ) : null}
      </span>
    )
  }
}

/** Writes lead, and at most three objects show; the rest are one click away on the Impact tab. */
function renderWideFlowTools(options: {
  readonly st: StudioWorkbenchState
  readonly client: StudioReadClient
  readonly doc: WorkbenchDoc
  readonly footprint: readonly JdeObjectTouchpoint[]
  readonly walkthrough: RemixNode
  readonly tucked: RemixNode
  readonly onRender: () => void
}): FlowTools {
  const { st, client, doc, walkthrough, onRender } = options
  const footprint = options.footprint.toSorted(
    (a, b) => Number(b.access === 'write') - Number(a.access === 'write'),
  )
  const dense = isDenseChrome(st.viewportWidth)
  // A component editor's row has no authoring tools, so at full width its names show whole.
  const roomy = !dense && doc.family !== 'orchestration'
  const authoringDivider = footprint.length > 0 || (walkthrough !== null && !dense)
  const tools = (
    <div mix={subBarTools}>
      <FootprintChips
        footprint={footprint}
        limit={footprintChipLimit(footprint, dense, roomy)}
        roomy={roomy}
        onInspect={(tp) => void inspectJdeTouchpoint(st, client, tp, onRender)}
        onOpenImpact={() => {
          dispatchChrome(st, { type: 'SELECT_TAB', tab: 'impact' })
          onRender()
        }}
      />
      {dense ? null : walkthrough}
      {renderFlowAuthoringTools(st, doc, authoringDivider, onRender)}
      {doc.editable ? (
        <span mix={undoRedoGroup}>
          {renderSubDivider(authoringDivider || doc.family === 'orchestration')}
          {renderUndoRedoButtons(st, doc, onRender)}
        </span>
      ) : null}
    </div>
  )
  return { tools, more: dense ? options.tucked : null }
}

function renderStudioTitleMeta(st: StudioWorkbenchState, doc: WorkbenchDoc | undefined): RemixNode {
  if (!doc) {
    return <span mix={mutedSmall}>Select a component from the catalog</span>
  }
  const id = workbenchDocumentIdentity(doc)
  const assessment = resolveEffectiveRiskAssessment(st, doc)
  const risk =
    doc.family === 'jet_development'
      ? { tone: 'info' as const, icon: 'lock' as const, badgeLabel: 'Inspection only' }
      : riskPreflightCopy(assessment.riskLevel)
  // An editable component whose effect is read-only must not look like a read-only editor.
  const readsData =
    doc.family !== 'orchestration' && doc.editable && assessment.riskLevel === 'read-only'
  return (
    <div mix={docTitleGroup}>
      <h2 mix={docTitle} title={id.description || id.name}>
        {isBlankNewUdo(st.currentCatalogItem) && !id.name ? 'New service' : id.name}
      </h2>
      <code mix={monoHeaderId}>{id.omwObjectName}</code>
      <span mix={badgeNoShrink}>
        <StatusBadge
          tone={risk.tone}
          icon={risk.icon}
          label={readsData ? 'Reads data' : risk.badgeLabel}
        />
      </span>
    </div>
  )
}

function renderStudioTabStrip(
  st: StudioWorkbenchState,
  tabs: readonly TabDescriptor[],
  onRender: () => void,
): RemixNode {
  return (
    <SegmentedControl
      role="tablist"
      idPrefix="orch-studio"
      ariaLabel="Orchestrator Studio views"
      size="sm"
      value={st.chrome.context.activeTab}
      options={tabs.map((tab) => ({
        value: tab.id,
        label: tab.label,
        badge: tab.count,
        title: tab.title,
        badgeAlert: tab.alert,
      }))}
      onChange={(nextTab) => {
        dispatchChrome(st, { type: 'SELECT_TAB', tab: nextTab })
        onRender()
      }}
    />
  )
}

function renderPaneToggleButton(options: {
  readonly collapsed: boolean
  readonly showLabel: string
  readonly hideLabel: string
  readonly controlsId?: string | undefined
  readonly iconName?: IconName | undefined
  readonly iconOnly: boolean
  readonly onToggle: () => void
}): RemixNode {
  const label = options.collapsed ? options.showLabel : options.hideLabel
  return (
    <Button
      variant="secondary"
      size="sm"
      title={label}
      ariaLabel={label}
      ariaExpanded={!options.collapsed}
      ariaControls={options.controlsId}
      onPress={options.onToggle}
    >
      {options.iconName ? <Icon name={options.iconName} size={13} /> : null}
      <span hidden={options.iconOnly}>{label}</span>
    </Button>
  )
}

/** One pill for what the operator can do here: the mode, the environment, and the object's lifecycle. */
function lifecyclePillLabel(env: string, doc: WorkbenchDoc | undefined, canSave: boolean): string {
  if (!doc?.server.omwObjectName.trim()) {
    return `Editing · ${env} · New service`
  }
  const { lifecycle } = doc.server
  const state = lifecycle === 'reserved' ? 'Reserved by you' : formatLifecycleLabel(lifecycle)
  return `${canSave ? 'Editing' : 'Viewing'} · ${env} · ${state}`
}

function renderEnvironmentModePill(
  client: StudioReadClient,
  writeClient: StudioWriteClient,
  hostEnvironment: string | undefined,
  canMutate: boolean,
  doc: WorkbenchDoc | undefined,
  access: ReturnType<typeof documentPermissions> | undefined,
): RemixNode {
  if (client.mode === 'offline') {
    const hostEnv = (hostEnvironment ?? '').trim().toUpperCase()
    const isProtectedHost = /^(J?P[DYS]|PROD|UA)/i.test(hostEnv)
    if (isProtectedHost) {
      return (
        <span
          data-env-mode="read-only"
          mix={[envModePill, envModeReadOnly]}
          title={`${hostEnv} server is read-only; edits stay local in your browser workspace.`}
        >
          {`Local draft · ${hostEnv} read-only`}
        </span>
      )
    }
    return (
      <span
        data-env-mode="sandbox"
        mix={[envModePill, envModeReadOnly]}
        title="Sample catalog — local drafting and dry-run simulation only."
      >
        Sandbox · sample data
      </span>
    )
  }
  const env = client.environment.trim().toUpperCase()
  if (!env || env !== writeClient.environment.trim().toUpperCase()) {
    return (
      <span data-env-mode="read-only" mix={[envModePill, envModeReadOnly]}>
        Environment unconfirmed · Read-only
      </span>
    )
  }
  const canAuthor = writeClient.canWriteInEnvironment && canMutate
  const canSave = access?.actions.save.allowed === true
  const label = canAuthor ? lifecyclePillLabel(env, doc, canSave) : `Local draft · ${env} read-only`
  return (
    <span
      data-env-mode={canAuthor ? 'authoring' : 'read-only'}
      mix={[envModePill, label.startsWith('Editing') ? envModeAuthoring : envModeReadOnly]}
      title={
        canAuthor
          ? `${env} allows guarded local drafting and DV write operations.`
          : `Changes stay in your browser until you can write to ${env}.`
      }
    >
      {label}
    </span>
  )
}

export function renderUnifiedStudioChrome(options: {
  readonly st: StudioWorkbenchState
  readonly client: StudioReadClient
  readonly writeClient: StudioWriteClient
  readonly doc: WorkbenchDoc | undefined
  readonly props: OrchestratorStudioProps
  readonly onRender: () => void
}): RemixNode {
  const { st, client, writeClient, doc, props, onRender } = options
  const stacks = props.stacks ?? []
  const { securityState, security } = st
  const access = doc && documentPermissions({ doc, writeClient, securityState, security })
  const hostEnv = props.enterpriseOne?.user.environment
  const canMutate = isBlankNewUdo(st.currentCatalogItem)
    ? canCreateService(st, client, writeClient)
    : !!access && Object.values(access.actions).some((action) => action.allowed)
  const { tools, more } = renderFlowContextTools(options)
  const tabs = doc ? buildTabLabels(st, doc, stacks) : []
  return (
    <header mix={studioChromeHeader}>
      <div mix={studioTopBar}>
        <div mix={studioTopLeft}>
          {renderPaneToggleButton({
            collapsed: st.catalogCollapsed,
            showLabel: 'Show Catalog',
            hideLabel: 'Hide Catalog',
            controlsId: 'orch-catalog-sidebar',
            iconName: 'panelLeft',
            iconOnly: isDenseChrome(st.viewportWidth),
            onToggle: () => {
              st.catalogCollapsed = !st.catalogCollapsed
              if (!st.catalogCollapsed && st.viewportWidth < CATALOG_BREAKPOINT) {
                st.inspectorCollapsed = true
              }
              onRender()
            },
          })}
          {st.navTrail.length > 0 && doc ? renderBreadcrumbTrail(st, client, onRender) : null}
          {renderStudioTitleMeta(st, doc)}
          {renderEnvironmentModePill(client, writeClient, hostEnv, canMutate, doc, access)}
        </div>
        <div mix={studioTopRight}>
          {doc
            ? renderDocumentActions({ st, client, writeClient, doc, props, onRender }, more)
            : null}
          {hasInspector(st)
            ? renderPaneToggleButton({
                collapsed: st.inspectorCollapsed,
                showLabel: 'Show Inspector',
                hideLabel: 'Hide Inspector',
                iconName: 'panelRight',
                iconOnly: isDenseChrome(st.viewportWidth),
                onToggle: () => {
                  st.inspectorCollapsed = !st.inspectorCollapsed
                  onRender()
                },
              })
            : null}
        </div>
      </div>

      {doc ? (
        <div mix={studioSubBar}>
          <div mix={subBarTabsWrap}>{renderStudioTabStrip(st, tabs, onRender)}</div>
          {tools}
        </div>
      ) : null}
    </header>
  )
}
