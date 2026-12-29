import {
  impactStack,
  toolbarNoticeBox,
  toolbarNoticeText,
  toolbarNoticeAction,
  subToolBtn,
  inlineDrawerStrip,
  mutedSmall,
  centerStack,
  flowStack,
  readOnlyJsonPre,
} from './orchestrator-studio-styles.ts'
import { on, type RemixNode } from 'remix/component'
import { errorMessage } from '@tamesystems/rondo-host'
import { Banner, Button, segmentedTabId } from '@tamesystems/rondo-ui'
import { resolveLintIssueJump } from './orchestrator-studio-helpers.ts'
import { ComponentEditorPanel } from './ComponentEditorPanel.tsx'
import {
  connectionSecretKey,
  isConnectionSecretTargetValid,
  type ConnectionSecretReplacement,
} from './connection-editor-model.ts'
import type { StepKey } from './step-index.ts'
import * as SM from './step-mappings-model.ts'
import type { WirePatch } from './graph-ir.ts'
import {
  createLocalDebugController,
  type DebugSessionSnapshot,
  type FailedRunRecord,
  type OrchestrationDebugController,
} from './debugger-scheduler.ts'
import { extractKeptAsSavedEntries } from './graph-ir.ts'
import { computeStepUnmappedCounts, prefetchOrchestrationStepInputs } from './step-inputs-cache.ts'
import { requestLiveExecution, handleExportGoldenFixture } from './live-dispatch.ts'
import * as runs from './run-record.ts'
import { deploymentScopeKey } from './effects.ts'
import {
  extractJdeFootprint,
  summarizeOrchestrationNarrative,
  type DeploymentGraphSnapshot,
  type ResolvedComponentLookup,
} from './explorer.ts'
import { createUnderstandEngine } from './understand-engine.ts'
import { canvasAttentionLines, FlowCanvas } from './FlowCanvas.tsx'
import { analyzeFullStackGraph } from './fullstack-graph.ts'
import {
  STEP_KIND_TABLE,
  lintOrchestrationDocument,
  type OrchestrationDocument,
} from './graph-ir.ts'
import {
  buildSampleContractPayload,
  traceOrchestrationImpact,
  type StackOrchestrationUsage,
} from './impact.ts'
import { buildImpactMap } from './impact-map.ts'
import { impactItemCount, renderImpactMap } from './ImpactMapView.tsx'
import { documentPermissions } from './LifecycleModal.tsx'
import {
  renderDebuggerControlsBar,
  renderExecutiveNarrativeCard,
  renderOperationsTab,
  renderTestSuitesCard,
} from './OperationsAndDebugPanels.tsx'
import {
  LOCAL_DRAFT_HINT,
  noticeStrip,
  permissionNotice,
  renderComponentIdentity,
  renderContractTesterTab,
  renderDependenciesAndImpactTab,
  renderDiffAndSourceTab,
  renderExecutionPathsCard,
} from './OrchestratorPanels.tsx'
import { buildSchedulerViewState } from './scheduler-view-model.ts'
import { createOfflineStudioClient } from './sample-studio.ts'
import {
  DIAGRAM_ONLY_ANALYSIS_OPTIONS,
  TEST_TAB_SCENARIO_OPTIONS,
} from './orchestration-analysis.ts'
import { analyzeDependencyGraph, diffOrchestrationGraphs } from './stately-graph.ts'
import { type StudioReadClient } from './studio-client.ts'
import { type StudioWriteClient } from './studio-write-client.ts'
import { buildToolsLauncherMenu } from './tools-launcher.ts'
import { liveEnvironmentBlock, runTestSuiteDryRun } from './test-suites.ts'
import {
  findComponentDescriptor,
  matchComponentByUdo,
  type UdoDependencyRef,
} from './udo-catalog.ts'
import type { JetCapabilityInput } from './widget-editor-model.ts'
import {
  commitTicketedComponentEdit,
  isWorkbenchEditTicketCurrent,
  currentWireSnapshot,
  diffWorkbenchDocEntries,
  selectCanvasStep,
  selectedStepKeyOf,
  toLifecycleEnvelope,
  viewEditableComponentDraft,
  viewOrchestrationBaseline,
  viewOrchestrationDraft,
  workbenchDocumentIdentity,
  stepNodeKeyMap,
  type ComponentWorkbenchDoc,
  type OrchestrationWorkbenchDoc,
  type WorkbenchDoc,
} from './workbench-doc.ts'
import {
  activeConnectionSecrets,
  makeComponentSearch,
  type OrchestratorStudioProps,
  type SchedulerRead,
  type StudioWorkbenchState,
} from './studio-workbench-types.ts'
import {
  captureDocumentTicket,
  catalogReader,
  commitComponentEdit,
  commitComponentWirePatches,
  commitOrchestrationWirePatches,
  currentDebugView,
  currentDeploymentGraph,
  deriveGraphUsesDependencies,
  dispatchCanvasAction,
  dispatchCanvasCommand,
  dispatchChrome,
  editContextOf,
  findStepBySelection,
  flowRunPresentation,
  getCachedOrchestrationAnalysis,
  insertDraftStep,
  isDocumentTicketCurrent,
  LIVE_HOST,
  parseJsonPayloadObject,
  rejectedDropNotice,
  resolveEffectiveRiskAssessment,
  runLocalContractDryRun,
  testRunPresentation,
} from './studio-workbench-core.ts'
import {
  documentFootprint,
  drillIntoUdoItem,
  inspectJdeTouchpoint,
  openStepReferencedUdo,
} from './studio-catalog.tsx'

const INSERTABLE_STEP_TYPES = STEP_KIND_TABLE.filter((kind) => kind.insertable).map(
  (kind) => kind.irType,
)

function renderAddStepTray(st: StudioWorkbenchState, onRender: () => void): RemixNode {
  if (!st.chrome.context.addStepOpen) {
    return null
  }
  return (
    <div mix={inlineDrawerStrip}>
      <span mix={mutedSmall}>Insert step:</span>
      {INSERTABLE_STEP_TYPES.map((stepType) => (
        <Button
          key={stepType}
          size="sm"
          variant="secondary"
          onPress={() => {
            insertDraftStep(st, stepType)
            onRender()
          }}
        >
          + {stepType}
        </Button>
      ))}
    </div>
  )
}

function runTicketedDebugCommand(
  st: StudioWorkbenchState,
  task: () => Promise<DebugSessionSnapshot>,
  onRender: () => void,
): void {
  if (st.debugBusy || st.liveBusy) {
    return
  }
  const seq = st.debuggerLoad.begin()
  const ticket = captureDocumentTicket(st)
  const controller = st.debugController
  st.debugBusy = true
  onRender()
  const commit = (next: DebugSessionSnapshot | undefined) => {
    if (isDocumentTicketCurrent(st, ticket) && st.debuggerLoad.isCurrent(seq)) {
      st.debugBusy = false
      st.debugSnapshot = next
      onRender()
    }
  }
  void task().then(commit, (error: unknown) => {
    const snap = controller?.getSnapshot()
    commit(snap && { ...snap, status: 'error', errorMessage: errorMessage(error) })
  })
}

function presentedDebugSnapshot(
  st: StudioWorkbenchState,
  dbg: OrchestrationDebugController,
  current: boolean,
): DebugSessionSnapshot {
  if (st.debugMode === 'local') {
    const snap = dbg.getSnapshot()
    return current
      ? snap
      : { ...snap, status: 'idle', currentStepName: undefined, watchVariables: {} }
  }
  const snap = st.debugSnapshot ?? dbg.getSnapshot()
  if (st.debugCurrent && !st.debugCurrent()) {
    return {
      ...snap,
      mode: 'live',
      status: 'error',
      variableGroups: [],
      watchVariables: {},
      lastStepOutput: undefined,
      errorMessage:
        'The draft, inputs or connection changed. Check JD Edwards before starting another live debug session.',
    }
  }
  return { ...snap, mode: 'live' }
}

function renderFlowDebuggerPanel(
  st: StudioWorkbenchState,
  doc: OrchestrationWorkbenchDoc,
  dbg: OrchestrationDebugController,
  dbgSnap: DebugSessionSnapshot,
  onRender: () => void,
): RemixNode {
  if (!st.chrome.context.debuggerOpen && dbgSnap.status !== 'paused' && !dbgSnap.errorMessage) {
    return null
  }
  return renderDebuggerControlsBar({
    snapshot: dbgSnap,
    busy: st.liveBusy || st.debugBusy || !!st.pendingLiveAction,
    liveAvailable: !!st.debugSession(),
    onModeChange: (mode) => {
      st.debuggerLoad.cancel()
      st.debugMode = mode
      st.debugRunStamp = undefined
      st.debugCurrent = undefined
      st.debugController = createLocalDebugController(() => currentDebugView(st))
      st.debugSnapshot = st.debugController.getSnapshot()
      onRender()
    },
    onStartDebug: () => {
      const parsed = parseJsonPayloadObject(st.payloadText)
      if (!parsed.ok) {
        st.notice = { tone: 'warning', headline: 'Check the input JSON', detail: parsed.error }
        onRender()
        return
      }
      if (st.debugMode === 'live') {
        requestLiveExecution(LIVE_HOST, st, 'debug', onRender)
        return
      }
      const payload = parsed.value
      const inputs = { payload, ruleOverrides: st.ruleOverrides }
      st.debugRunStamp = runs.stampRun(doc, captureDocumentTicket(st), inputs)
      runTicketedDebugCommand(st, () => dbg.start(payload, st.ruleOverrides), onRender)
    },
    onStepNext: () => {
      runTicketedDebugCommand(st, () => dbg.stepNext(), onRender)
    },
    onContinue: () => {
      runTicketedDebugCommand(st, () => dbg.continueToBreakpoint(), onRender)
    },
    onStop: () => {
      runTicketedDebugCommand(st, () => dbg.stop(), onRender)
    },
  })
}

function renderReadOnlyNonOrchInspection(doc: WorkbenchDoc): RemixNode {
  const desc = findComponentDescriptor(doc.family)
  return (
    <div mix={centerStack}>
      <Banner
        tone="info"
        headline={`${desc.label} is for inspection only`}
        guidance="You can view the saved definition here. Editing and saving are unavailable for this component."
      />
      <pre mix={readOnlyJsonPre}>{JSON.stringify(doc.server.snapshot, null, 2)}</pre>
    </div>
  )
}

function studioJetCapability(st: StudioWorkbenchState): JetCapabilityInput {
  const status = st.scriptRuntimeAvailability?.status
  if (status === 'loading') {
    return { capabilityStatus: 'loading' }
  }
  if (status === 'known') {
    return { capabilityStatus: 'known', capabilities: st.toolCapabilities }
  }
  return { capabilityStatus: 'unavailable' }
}

export function stageConnectionSecret(
  st: StudioWorkbenchState,
  replacement: ConnectionSecretReplacement,
): void {
  if (st.doc?.family !== 'connection') {
    return
  }
  if (st.connectionSecretsDocLoadId !== st.docLoadId) {
    st.connectionSecrets.clear()
    st.connectionSecretsDocLoadId = st.docLoadId
  }
  const key = connectionSecretKey(replacement.target)
  if (!isConnectionSecretTargetValid(currentWireSnapshot(st.doc), replacement.target)) {
    st.connectionSecrets.delete(key)
    return
  }
  st.connectionSecrets.set(key, replacement)
}

function renderEditableComponentEditor(options: {
  readonly st: StudioWorkbenchState
  readonly client: StudioReadClient
  readonly writeClient: StudioWriteClient
  readonly doc: ComponentWorkbenchDoc
  readonly onRender: () => void
}): RemixNode {
  const { st, client, writeClient, doc, onRender } = options
  const workflowItems =
    doc.family === 'workflow'
      ? st.items.filter((item) => item.componentId === 'workflow')
      : undefined
  return (
    <div mix={centerStack}>
      <ComponentEditorPanel
        key={doc.server.omwObjectName}
        doc={viewEditableComponentDraft(doc)}
        studioClient={client}
        studioWriteClient={writeClient}
        omwObjectName={doc.server.omwObjectName}
        serverSnapshot={doc.server.snapshot}
        sourceFingerprint={doc.server.fingerprint}
        hasUnsavedChanges={doc.cursor > 0}
        lifecycle={doc.server.lifecycle}
        jetCapability={studioJetCapability(st)}
        workflowItems={workflowItems}
        pendingConnectionSecrets={
          doc.family === 'connection' ? activeConnectionSecrets(st) : undefined
        }
        onStageConnectionSecret={
          doc.family === 'connection'
            ? (replacement) => {
                stageConnectionSecret(st, replacement)
                onRender()
              }
            : undefined
        }
        onChange={(nextComponent) => {
          commitComponentEdit(st, captureDocumentTicket(st), nextComponent)
          onRender()
        }}
        onPatchWire={(patches) => {
          if (commitComponentWirePatches(st, captureDocumentTicket(st), patches)) {
            onRender()
          }
        }}
        environment={client.environment}
        scriptRuntimeAvailability={st.scriptRuntimeAvailability}
        onSearchComponents={makeComponentSearch(catalogReader(st, client, onRender))}
        onOpenComponent={(item) => drillIntoUdoItem(st, client, item, onRender)}
        captureEditTicket={() => captureDocumentTicket(st)}
        isEditTicketCurrent={(ticket) =>
          isWorkbenchEditTicketCurrent(st.doc, ticket, editContextOf(st))
        }
        commitComponentEditWithTicket={(nextComponent, ticket) => {
          if (!st.doc) {
            return 'rejected'
          }
          const outcome = commitTicketedComponentEdit(
            st.doc,
            ticket,
            editContextOf(st),
            nextComponent,
          )
          st.doc = outcome.doc
          if (outcome.kind === 'rejected') {
            return 'rejected'
          }
          onRender()
          return outcome.kind === 'applied' ? 'applied' : 'unchanged'
        }}
      />
    </div>
  )
}

/** With the inspector closed its notice moves to the canvas: the Reserve cue into the toolbar row, any other above it. */
function canvasNotices(
  permissions: ReturnType<typeof documentPermissions>,
  doc: OrchestrationDocument,
  onReserve: () => void,
): { readonly above: RemixNode; readonly toolbar: RemixNode } {
  if (permissions.status !== 'shared') {
    const notice = permissionNotice(permissions, { doc, onReserve })
    return { above: notice ? <div mix={noticeStrip}>{notice}</div> : null, toolbar: null }
  }
  const toolbar = permissions.actions.reserve.allowed ? (
    <span role="status" mix={toolbarNoticeBox}>
      <span mix={toolbarNoticeText}>
        <strong>Reserve this orchestration to make changes</strong>
        <span>{LOCAL_DRAFT_HINT}</span>
      </span>
      <button type="button" mix={[subToolBtn, toolbarNoticeAction, on('click', onReserve)]}>
        Reserve
      </button>
    </span>
  ) : (
    <span role="status" mix={toolbarNoticeBox}>
      <strong>You can view this orchestration but not change it</strong>
    </span>
  )
  return { above: null, toolbar }
}

function renderFlowOrComponentTab(options: {
  readonly st: StudioWorkbenchState
  readonly client: StudioReadClient
  readonly writeClient: StudioWriteClient
  readonly doc: WorkbenchDoc
  readonly props: OrchestratorStudioProps
  readonly onRender: () => void
}): RemixNode {
  const { st, client, writeClient, doc, props, onRender } = options
  const { securityState, security } = st
  const permissions = documentPermissions({ doc, writeClient, securityState, security })
  const onReserve = () => (dispatchChrome(st, { type: 'OPEN_LIFECYCLE_MODAL' }), onRender())
  if (doc.family !== 'orchestration') {
    const access = { permissions, securityState, security }
    return (
      <>
        {renderComponentIdentity(doc, access, st.monitorUrl, onReserve)}
        {doc.editable
          ? renderEditableComponentEditor({ st, client, writeClient, doc, onRender })
          : renderReadOnlyNonOrchInspection(doc)}
      </>
    )
  }
  const draft = viewOrchestrationDraft(doc)
  const notices = st.inspectorCollapsed ? canvasNotices(permissions, draft, onReserve) : undefined
  const snapshot = currentDeploymentGraph(st, doc)
  const effectiveDeps = deriveGraphUsesDependencies(snapshot, st.dependencies)
  const narrative = summarizeOrchestrationNarrative(
    draft,
    effectiveDeps,
    traceOrchestrationImpact(draft, props.stacks ?? []),
    doc.family,
    snapshot,
  )
  const footprint = extractJdeFootprint(draft, effectiveDeps, snapshot)
  const summaryDrawer = st.narrativeExpanded
    ? renderExecutiveNarrativeCard(narrative, {
        footprint,
        expanded: true,
        hideRiskBadge: true,
        hideInlineToggle: true,
        onToggleExpanded: () => {
          st.narrativeExpanded = false
          onRender()
        },
        onInspectTouchpoint: (tp) => {
          void inspectJdeTouchpoint(st, client, tp, onRender)
        },
      })
    : null
  const analysis = getCachedOrchestrationAnalysis(st, doc, draft, DIAGRAM_ONLY_ANALYSIS_OPTIONS)
  const runPresentation = flowRunPresentation(st, doc)
  const dbg = st.debugController ?? createLocalDebugController(() => currentDebugView(st))
  st.debugController = dbg
  const dbgSnap = presentedDebugSnapshot(st, dbg, runPresentation.debugCurrent)
  prefetchOrchestrationStepInputs(client, draft, st.stepInputsCache, st.isAlive, onRender)
  return (
    <div mix={flowStack}>
      {notices?.above}
      {summaryDrawer}
      {runPresentation.traceOutOfDate ? (
        <Banner
          tone="warning"
          headline="Run is out of date"
          guidance="The draft or inputs changed. Start a new run to refresh the trace or debugger."
        />
      ) : null}
      {renderStepInputsFailure(st, client, draft, doc, onRender)}
      {renderAddStepTray(st, onRender)}
      {renderFlowDebuggerPanel(st, doc, dbg, dbgSnap, onRender)}
      <FlowCanvas
        doc={draft}
        analysis={analysis}
        toolbarNotice={notices?.toolbar}
        workObserver={props.workObserver}
        selection={doc.selection}
        stepIndex={doc.stepIndex}
        stepUnmappedCounts={computeStepAttentionCounts(st, client, doc)}
        activeTraceStepKeys={runPresentation.activeTraceStepKeys}
        stepTimings={runPresentation.stepTimings}
        highlightedVariable={st.highlightedVariable}
        breakpoints={new Set<string>(dbgSnap.breakpoints)}
        pausedStepKey={dbgSnap.status === 'paused' ? dbgSnap.currentStepKey : undefined}
        showEditControls={st.chrome.context.editStepsOpen}
        showDebugControls={st.chrome.context.debuggerOpen || dbgSnap.status === 'paused'}
        captureDocumentTicket={() => captureDocumentTicket(st)}
        onFocusInspectorFilter={() => {
          document.querySelector<HTMLInputElement>('[data-inspector-filter="true"]')?.focus()
        }}
        onOpenInsertPalette={(at) => {
          st.insertAt = at
          if (!st.chrome.context.addStepOpen) {
            dispatchChrome(st, { type: 'TOGGLE_ADD_STEP' })
          }
          onRender()
        }}
        onInsertWhileLoop={(at) => {
          const out = dispatchCanvasAction(st, { kind: 'insert', at, stepKind: 'Rule' })
          if (out.status === 'rejected') {
            st.notice = rejectedDropNotice(out.reason)
          } else if (st.doc?.family === 'orchestration') {
            const k = selectedStepKeyOf(st.doc.selection)
            const path = k && st.doc.stepIndex.byKey.get(k)?.path
            if (path) {
              const p: WirePatch = { op: 'set', path: [...path, 'whileLoop'], value: true }
              commitOrchestrationWirePatches(st, captureDocumentTicket(st), [p])
            }
          }
          onRender()
        }}
        dispatch={(command) => {
          const outcome = dispatchCanvasCommand(st, command)
          if (command.action.kind === 'select') {
            st.expandedMappingIndex = undefined
          } else if (outcome.status === 'rejected') {
            st.notice = rejectedDropNotice(outcome.reason)
          }
          onRender()
        }}
        onSelectVariable={(variableName) => {
          st.highlightedVariable = variableName
          onRender()
        }}
        onClearDryRunTrace={() => {
          st.localRun = undefined
          onRender()
        }}
        onOpenStepUdo={(step) => {
          openStepReferencedUdo(st, client, step, draft.productCode, onRender)
        }}
        onToggleBreakpoint={(key) => {
          if (!st.debugBusy && !st.liveBusy) {
            st.debugSnapshot = dbg.toggleBreakpoint(key as StepKey)
          }
          onRender()
        }}
      />
    </div>
  )
}

/** A card counts what its inspector counts: unmapped required inputs plus mappings whose source is gone. */
function computeStepAttentionCounts(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  doc: OrchestrationWorkbenchDoc,
) {
  const draft = viewOrchestrationDraft(doc)
  const inputsOf = (udo: string) => st.stepInputsCache.inputsFor(client, udo)
  const counts = new Map(computeStepUnmappedCounts(draft, doc.stepIndex, inputsOf))
  const sync = st.stepLiveSync?.key.documentRevision === doc.revision ? st.stepLiveSync : undefined
  for (const [step, key] of stepNodeKeyMap(draft, doc.stepIndex)) {
    const values = SM.collectStepAvailableValues(draft, step, sync?.availableOutputs)
    const live = step.udoName ? inputsOf(step.udoName) : undefined
    const rows = SM.mergeStepMappingRows(step.transformations, live, values)
    const missing = rows.filter((row) => row.status === 'missing-source').length
    counts.set(key, (counts.get(key) ?? 0) + missing)
  }
  return counts
}

/** The marks the open orchestration's canvas shows now; a component has no canvas and no marks. */
export function studioCanvasAttention(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  doc: WorkbenchDoc,
): readonly string[] {
  if (doc.family !== 'orchestration') {
    return []
  }
  const counts = computeStepAttentionCounts(st, client, doc)
  return canvasAttentionLines(viewOrchestrationDraft(doc), doc.stepIndex, counts)
}

export function mergeEstateReverseCallers(
  st: StudioWorkbenchState,
  id: ReturnType<typeof workbenchDocumentIdentity>,
  deps: readonly UdoDependencyRef[],
): readonly UdoDependencyRef[] {
  const index = st.reverseDepIndex
  if (index === undefined) {
    return deps
  }
  const callers = index.getCallersOf({ udoType: id.udoType, omwObjectName: id.omwObjectName })
  if (callers.length === 0) {
    return deps
  }
  const seen = new Set(
    deps.filter((d) => d.direction === 'usedBy').map((d) => `${d.udoType}:${d.omwObjectName}`),
  )
  const merged = [...deps]
  for (const caller of callers) {
    const key = `${caller.udoType}:${caller.omwObjectName}`
    if (!seen.has(key)) {
      seen.add(key)
      merged.push({
        direction: 'usedBy',
        omwObjectName: caller.omwObjectName,
        name: caller.name,
        udoType: caller.udoType,
      })
    }
  }
  return merged
}

export function scanEstateReverseCallers(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  onRender: () => void,
): void {
  if (st.reverseDepIndexLoading) {
    return
  }
  const sessionId = st.sessionId
  st.reverseDepIndexLoading = true
  onRender()
  const eng = createUnderstandEngine(catalogReader(st, client), { environment: client.environment })
  void eng
    .scanReverseDependencyIndex()
    .then((index) => {
      if (st.sessionId === sessionId && st.isAlive()) {
        st.reverseDepIndex = index
      }
    })
    .finally(() => {
      if (st.sessionId === sessionId && st.isAlive()) {
        st.reverseDepIndexLoading = false
        onRender()
      }
    })
}

function renderEstateCallerStrip(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  onRender: () => void,
): RemixNode {
  const idx = st.reverseDepIndex
  const isPartial =
    idx !== undefined &&
    (idx.incompleteFamilies.length > 0 || idx.incompleteDependencies.length > 0)
  let scanLabel = st.reverseDepIndex ? 'Refresh estate callers' : 'Scan estate callers'
  if (st.reverseDepIndexLoading) {
    scanLabel = 'Scanning estate callers…'
  }
  return (
    <div mix={inlineDrawerStrip}>
      <Button
        size="sm"
        variant="secondary"
        disabled={st.reverseDepIndexLoading === true}
        onPress={() => scanEstateReverseCallers(st, client, onRender)}
      >
        {scanLabel}
      </Button>
      {isPartial ? (
        <span mix={mutedSmall}>
          {`Partial estate scan: ${idx.incompleteFamilies.length} incomplete family(ies), ${idx.incompleteDependencies.length} unreadable UDO(s).`}
        </span>
      ) : null}
    </div>
  )
}

function renderImpactStudioTab(options: {
  readonly st: StudioWorkbenchState
  readonly client: StudioReadClient
  readonly doc: WorkbenchDoc
  readonly props: OrchestratorStudioProps
  readonly onRender: () => void
}): RemixNode {
  const { st, client, doc, props, onRender } = options
  const id = workbenchDocumentIdentity(doc)
  const orchDraft = doc.family === 'orchestration' ? viewOrchestrationDraft(doc) : undefined
  const snapshot = currentDeploymentGraph(st, doc)
  const graphDeps = deriveGraphUsesDependencies(snapshot, st.dependencies)
  const effectiveDeps = mergeEstateReverseCallers(st, id, graphDeps)
  const depAnalysis = analyzeDependencyGraph(id.omwObjectName, id.name, effectiveDeps)
  const allStacks = props.stacks ?? []
  const usages = orchDraft ? traceOrchestrationImpact(orchDraft, allStacks) : []
  const footprint = documentFootprint(doc, effectiveDeps, snapshot)
  const usedStackIds = new Set(usages.map((u) => u.stackId))
  const fullStackReports = orchDraft
    ? allStacks
        .filter((stack) => usedStackIds.has(stack.meta.id))
        .map((stack) => analyzeFullStackGraph(stack, [orchDraft]))
    : []
  const openDependency = (dep: (typeof effectiveDeps)[number]) => {
    const desc = matchComponentByUdo(dep.udoType, dep.udoSubtype)
    if (!desc) {
      return false
    }
    drillIntoUdoItem(
      st,
      client,
      {
        componentId: desc.id,
        udoType: desc.udoType,
        udoSubtype: desc.udoSubtype,
        omwObjectName: dep.omwObjectName,
        name: dep.name,
        description: dep.description ?? '',
        productCode: id.productCode,
        group: 'Shared',
        lifecycle: dep.lifecycle ?? 'shared',
      },
      onRender,
    )
    return true
  }
  const callerDep = (callerId: string) => {
    if (!callerId.startsWith('udo:')) {
      return undefined
    }
    const omwName = callerId.slice('udo:'.length)
    return effectiveDeps.find(
      (dep) =>
        dep.direction === 'usedBy' &&
        dep.omwObjectName === omwName &&
        matchComponentByUdo(dep.udoType, dep.udoSubtype) !== undefined,
    )
  }
  const map = studioImpactMap(st, doc, effectiveDeps, usages)
  const details = renderDependenciesAndImpactTab({
    dependencies: effectiveDeps,
    depAnalysis,
    usages,
    footprint,
    graphItemCount: map && impactItemCount(map),
    fullStackReports,
    schemaPeek: st.schemaPeek,
    onOpenStack: props.onOpenStack,
    onInspectTouchpoint: (tp) => {
      void inspectJdeTouchpoint(st, client, tp, onRender)
    },
    onCloseSchemaPeek: () => {
      st.schemaPeek = undefined
      onRender()
    },
    onSelectDependency: (dep) => {
      openDependency(dep)
    },
  })
  return (
    <div mix={impactStack}>
      {renderEstateCallerStrip(st, client, onRender)}
      {map
        ? renderImpactMap({
            map,
            activeObjectId: st.schemaPeek?.objectId,
            onSelectStep: (key) => {
              dispatchCanvasAction(st, { kind: 'select', to: selectCanvasStep(key) })
              onRender()
            },
            onInspectObject: (object) => {
              if (object.kind === 'connector') {
                const dep = effectiveDeps.find(
                  (candidate) =>
                    candidate.omwObjectName === object.objectId ||
                    candidate.name === object.objectId,
                )
                if (dep && openDependency(dep)) {
                  return
                }
              }
              void inspectJdeTouchpoint(st, client, object, onRender)
            },
            canOpenCaller: (caller) => {
              if (caller.id.startsWith('stack:')) {
                return props.onOpenStack !== undefined
              }
              return callerDep(caller.id) !== undefined
            },
            onOpenCaller: (caller) => {
              if (caller.id.startsWith('stack:')) {
                props.onOpenStack?.(caller.id.slice('stack:'.length))
                return
              }
              const dep = callerDep(caller.id)
              if (dep) {
                openDependency(dep)
              }
            },
          })
        : null}
      {details}
    </div>
  )
}

/** Linked component metadata by object name, then by component name. Direct calls win a shared name. */
function resolvedComponentsByName(snapshot: DeploymentGraphSnapshot): ResolvedComponentLookup {
  const { connectionOrigin, environment } = snapshot.scope
  const root = snapshot.nodes.get(snapshot.scopeKey)
  const direct = (root?.edges ?? []).map((edge) =>
    deploymentScopeKey(connectionOrigin, environment, edge.udoType, edge.omwObjectName),
  )
  const byName = new Map<string, Readonly<Record<string, unknown>>>()
  for (const field of ['object', 'component'] as const) {
    for (const key of new Set([...direct, ...snapshot.resolvedByScopeKey.keys()])) {
      const view = snapshot.resolvedByScopeKey.get(key)
      const name = field === 'object' ? snapshot.nodes.get(key)?.omwObjectName : view?.['name']
      if (view && typeof name === 'string' && !byName.has(name)) {
        byName.set(name, view)
      }
    }
  }
  return byName
}

/** One map feeds the Impact tab's picture and its count chip, so the two cannot disagree. */
function studioImpactMap(
  st: StudioWorkbenchState,
  doc: WorkbenchDoc,
  dependencies: readonly UdoDependencyRef[],
  usages: readonly StackOrchestrationUsage[],
) {
  const snapshot = currentDeploymentGraph(st, doc)
  const coverage = [
    ...st.catalogCoverage.values(),
    ...(st.dependencyCoverage ? [st.dependencyCoverage] : []),
  ]
  const commonEvidence = {
    coverage,
    unresolvedRefs: snapshot.risk.unresolvedRefs,
    hasCycle: snapshot.risk.hasCycle,
    incompleteFamilies: st.reverseDepIndex?.incompleteFamilies,
    resolvedComponents: resolvedComponentsByName(snapshot),
  }
  if (doc.family !== 'orchestration') {
    return buildImpactMap({
      doc: toLifecycleEnvelope(doc),
      dependencies,
      usages,
      componentId: doc.family,
      stepKeyOf: () => undefined,
      ...commonEvidence,
    })
  }
  const draft = viewOrchestrationDraft(doc)
  const keyMap = stepNodeKeyMap(draft, doc.stepIndex)
  return buildImpactMap({
    doc: draft,
    dependencies,
    usages,
    stepKeyOf: (step) => keyMap.get(step),
    focusKey: selectedStepKeyOf(doc.selection),
    ...commonEvidence,
  })
}

function loadFailedRunIntoDebugger(
  st: StudioWorkbenchState,
  doc: WorkbenchDoc,
  run: FailedRunRecord,
  onRender: () => void,
): void {
  const target = run.omwObjectName ?? run.orchestrationName
  const opened = run.omwObjectName === undefined ? doc.server.name : doc.server.omwObjectName
  if (doc.family !== 'orchestration' || target !== opened) {
    const detail = `Open ${run.orchestrationName} to replay this run.`
    st.notice = { tone: 'warning', headline: 'Replay needs a different service', detail }
    onRender()
    return
  }
  const seq = st.debuggerLoad.begin()
  const ticket = captureDocumentTicket(st)
  st.payloadText = JSON.stringify(run.payload, null, 2)
  st.payloadParseError = undefined
  st.ruleOverrides = {}
  const inputs = { payload: run.payload, ruleOverrides: st.ruleOverrides }
  const local = runs.executeLocalDryRun(doc, ticket, inputs, 'failed-run-replay', run.failedStepId)
  st.localRun = local
  st.debugMode = 'local'
  st.debugCurrent = undefined
  st.debugBusy = false
  st.debugRunStamp = local.stamp
  dispatchChrome(st, { type: 'DEBUG_FAILED_RUN' })
  const failedKey = local.stepKeys.find((key) => local.stepTimings.get(key)?.status === 'error')
  const dbg = createLocalDebugController(() => currentDebugView(st))
  if (failedKey !== undefined) {
    dbg.toggleBreakpoint(failedKey)
  }
  st.debugController = dbg
  void dbg.start(inputs.payload, inputs.ruleOverrides, local.result).then(async (first) => {
    const snap =
      failedKey !== undefined && first.currentStepKey !== failedKey
        ? await dbg.continueToBreakpoint()
        : first
    if (!isDocumentTicketCurrent(st, ticket) || !st.debuggerLoad.isCurrent(seq)) {
      return
    }
    st.debugSnapshot = snap
    st.notice = {
      tone: 'warning',
      headline: `Loaded failed run ${run.runId} into the step debugger`,
      detail: `${run.failedStepName}: ${run.errorMessage}`,
    }
    onRender()
  })
  onRender()
}

async function refreshScheduler(st: StudioWorkbenchState, render: () => void) {
  const seq = st.schedulerLoad.begin()
  const client = st.opsSamplePreview ? createOfflineStudioClient() : st.loadedClient
  const connection = st.liveConnection()
  if (typeof client?.getSchedulerData !== 'function') {
    const detail = 'This connection does not provide scheduler data.'
    st.schedulerRead = { loadState: 'failed', connection, detail }
    return
  }
  st.schedulerRead = { loadState: 'checking', connection }
  let next: SchedulerRead
  try {
    const data = await client.getSchedulerData()
    next = { loadState: 'loaded', data, connection, checkedAt: new Date().toLocaleTimeString() }
  } catch (error) {
    const detail = typeof error === 'string' ? error : errorMessage(error)
    next = { loadState: 'failed', detail, connection }
  }
  if (st.isAlive() && st.schedulerLoad.isCurrent(seq) && connection === st.liveConnection()) {
    st.schedulerRead = next
    render()
  }
}

export function syncScheduler(st: StudioWorkbenchState, active: boolean, render: () => void) {
  if (!active || !st.doc || st.chrome.context.activeTab !== 'ops') {
    if (st.schedulerRead) {
      st.schedulerLoad.cancel()
      st.schedulerRead = undefined
    }
  } else if (!st.schedulerRead || st.schedulerRead.connection !== st.liveConnection()) {
    void refreshScheduler(st, render)
  }
}

function renderOpsStudioTab(options: {
  readonly st: StudioWorkbenchState
  readonly client: StudioReadClient
  readonly doc: WorkbenchDoc
  readonly props: OrchestratorStudioProps
  readonly onRender: () => void
}): RemixNode {
  const { st, client, doc, props, onRender } = options
  const isLive = client.mode === 'live'
  const envName = client.environment || props.enterpriseOne?.user.environment || 'This environment'
  const readOnlyEnv =
    isLive && !props.studioWriteClient?.canWriteInEnvironment ? envName : undefined
  const read = st.schedulerRead
  if (!read) {
    return null
  }
  const scheduler = buildSchedulerViewState({
    ...read,
    clientMode: client.mode,
    samplePreview: st.opsSamplePreview,
    capabilityAvailable: typeof client.getSchedulerData === 'function',
    readOnlyEnv,
  })
  const refresh = () => {
    void refreshScheduler(st, onRender)
    onRender()
  }
  return renderOperationsTab({
    scheduler,
    checking: read.loadState === 'checking',
    detail: read.detail,
    failedRuns: scheduler.isSampleData ? st.failedRuns : [],
    isLiveMode: isLive,
    readOnlyEnv,
    tools: buildToolsLauncherMenu({
      mode: client.mode,
      e1LaunchBaseUrl: st.e1LaunchBaseUrl,
      capabilities: isLive ? st.toolCapabilities : undefined,
    }).map((item) => {
      const gated = ['workflow', 'stateful', 'scheduler'].includes(item.id)
      return isLive && gated && st.toolCheckReason
        ? { ...item, unavailableReason: st.toolCheckReason }
        : item
    }),
    onLaunch: (action) => {
      if (action === 'scheduler') {
        document.getElementById(segmentedTabId('orch-studio', 'ops'))?.focus()
        return
      }
      st.lifecycleTab = 'studioZip'
      dispatchChrome(st, { type: 'OPEN_LIFECYCLE_MODAL' })
      onRender()
    },
    onRefresh: refresh,
    onTogglePreview: () => {
      st.opsSamplePreview = !st.opsSamplePreview
      refresh()
    },
    onToggleJobPause: (index) => {
      const data = read.data
      if (data?.provenance !== 'sample' || !scheduler.jobs[index]?.canPause) {
        return
      }
      const status = data.services[index]?.status === 'paused' ? 'scheduled' : 'paused'
      const services = data.services.map((job, i) =>
        i === index ? ({ ...job, status } as const) : job,
      )
      st.schedulerRead = { ...read, data: { ...data, services } }
      onRender()
    },
    onDebugFailedRun: (run) => loadFailedRunIntoDebugger(st, doc, run, onRender),
  })
}

function renderTestStudioTab(options: {
  readonly st: StudioWorkbenchState
  readonly client: StudioReadClient
  readonly doc: WorkbenchDoc
  readonly props: OrchestratorStudioProps
  readonly onRender: () => void
}): RemixNode {
  const { st, client, doc, props, onRender } = options
  if (doc.family !== 'orchestration') {
    const desc = findComponentDescriptor(doc.family)
    return (
      <div mix={centerStack}>
        <Banner
          tone="info"
          headline={`Direct live test runs are available for orchestrations`}
          guidance={`Open a parent orchestration that calls this ${desc.label} to run contract dry-runs, test suites, or guarded live executions.`}
        />
      </div>
    )
  }
  const original = viewOrchestrationBaseline(doc)
  const draft = viewOrchestrationDraft(doc)
  const analysis = getCachedOrchestrationAnalysis(st, doc, draft, TEST_TAB_SCENARIO_OPTIONS)
  const riskAssessment = resolveEffectiveRiskAssessment(st, doc)
  const isMutating = riskAssessment.requiresConfirmation
  const envName = (props.enterpriseOne?.user.environment || client.environment || 'AIS')
    .trim()
    .toUpperCase()
  const hasRecordedLiveRun =
    st.lastLiveRun?.omwObjectName === original.omwObjectName &&
    st.lastLiveRun.orchestration === original.name
  const connected = props.enterpriseOne !== undefined && client.mode === 'live'
  const block = connected
    ? liveEnvironmentBlock(riskAssessment, client.environment, props.writePolicy)
    : undefined
  const canRunLive = connected && !block
  const keyMap = stepNodeKeyMap(draft, doc.stepIndex)
  const testRun = testRunPresentation(st, doc)
  return (
    <div mix={centerStack}>
      {block ? <Banner tone="warning" headline="Live execution blocked" guidance={block} /> : null}
      {renderContractTesterTab({
        doc: draft,
        analysis,
        payloadText: st.payloadText,
        inputMode: st.contractInputMode,
        parseError: st.payloadParseError,
        ruleOverrides: st.ruleOverrides,
        ruleKeyOf: (step) => keyMap.get(step),
        dryRun: testRun.dryRun,
        dryRunOutOfDate: testRun.dryRunOutOfDate,
        liveResult: st.liveResult,
        liveBusy: st.liveBusy,
        canRunLive,
        isMutating,
        riskAssessment,
        riskLoading: st.riskLoading,
        environmentName: envName,
        showAllInputs: st.showAllTestInputs,
        onToggleShowAllInputs: () => {
          st.showAllTestInputs = !st.showAllTestInputs
          onRender()
        },
        onChangeInputMode: (mode) => {
          st.contractInputMode = mode
          onRender()
        },
        onPayloadChange: (text) => {
          st.payloadText = text
          onRender()
        },
        onResetPayload: () => {
          st.payloadText = JSON.stringify(buildSampleContractPayload(draft), null, 2)
          st.payloadParseError = undefined
          onRender()
        },
        onToggleRuleOverride: (key, next) => {
          st.ruleOverrides = { ...st.ruleOverrides, [key]: next }
          onRender()
        },
        onRunDryRun: () => {
          runLocalContractDryRun(st)
          onRender()
        },
        onRunLive: () => requestLiveExecution(LIVE_HOST, st, 'single', onRender),
      })}
      {renderTestSuitesCard({
        cases: st.testCases,
        results: testRun.results,
        resultsOutOfDate: testRun.resultsOutOfDate,
        canRunLive,
        liveBusy: st.liveBusy,
        riskAssessment,
        hasRecordedLiveRun,
        onRunDrySuite: () => {
          const run = runs.stampRun(doc, captureDocumentTicket(st), st.testCases)
          const results = runTestSuiteDryRun(draft, st.testCases, (step) => keyMap.get(step))
          st.testSuiteRun = { results, run }
          onRender()
        },
        onRunLiveSuite: () => requestLiveExecution(LIVE_HOST, st, 'suite', onRender),
        onCaptureGolden: () => {
          handleExportGoldenFixture(st, original, props, onRender)
        },
      })}
      {renderExecutionPathsCard(analysis)}
    </div>
  )
}

function renderStepInputsFailure(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  draft: OrchestrationDocument,
  doc: OrchestrationWorkbenchDoc,
  onRender: () => void,
): RemixNode {
  // The inspector reports the selected step's failure itself.
  const selected = findStepBySelection(doc, draft)?.udoName
  for (const [step] of stepNodeKeyMap(draft, doc.stepIndex)) {
    const { udoName } = step
    const error = udoName !== selected && udoName && st.stepInputsCache.errorFor(client, udoName)
    if (error) {
      const open = st.stepInputsErrorShown === udoName
      return (
        <Banner
          tone="warning"
          headline="Unmapped counts are incomplete"
          guidance={`Couldn't load inputs for ${step.name} from JD Edwards. Unmapped counts may be missing.`}
          note={open ? error : undefined}
          action={
            <Button
              size="sm"
              variant="ghost"
              ariaExpanded={open}
              onPress={() => {
                st.stepInputsErrorShown = open ? undefined : udoName
                onRender()
              }}
            >
              {open ? 'Hide error details' : 'Show error details'}
            </Button>
          }
        />
      )
    }
  }
  return null
}

export function renderActiveStudioTab(options: {
  readonly st: StudioWorkbenchState
  readonly client: StudioReadClient
  readonly writeClient: StudioWriteClient
  readonly doc: WorkbenchDoc
  readonly props: OrchestratorStudioProps
  readonly onRender: () => void
}): RemixNode {
  const { st, client, writeClient, doc, props, onRender } = options
  const activeTab = st.chrome.context.activeTab
  if (activeTab === 'flow') {
    return renderFlowOrComponentTab({ st, client, writeClient, doc, props, onRender })
  }
  if (activeTab === 'ops') {
    return renderOpsStudioTab({ st, client, doc, props, onRender })
  }
  if (activeTab === 'impact') {
    return renderImpactStudioTab({ st, client, doc, props, onRender })
  }
  if (activeTab === 'test') {
    return renderTestStudioTab({ st, client, doc, props, onRender })
  }
  const diffs = diffWorkbenchDocEntries(doc)
  if (doc.family === 'orchestration') {
    const baseline = viewOrchestrationBaseline(doc)
    const draft = viewOrchestrationDraft(doc)
    const analysis = getCachedOrchestrationAnalysis(st, doc, draft, DIAGRAM_ONLY_ANALYSIS_OPTIONS)
    return renderDiffAndSourceTab({
      doc: draft,
      sourceFingerprint: doc.baseFingerprint,
      analysis,
      diffs,
      graphDiff: diffOrchestrationGraphs(baseline, draft),
      lintIssues: lintOrchestrationDocument(
        draft,
        deriveGraphUsesDependencies(currentDeploymentGraph(st, doc), st.dependencies),
      ),
      sourceFormat: st.sourceFormat,
      metadataOverride: currentWireSnapshot(doc),
      onChangeSourceFormat: (fmt) => {
        st.sourceFormat = fmt
        onRender()
      },
      onJumpToStepPath: (path) => {
        const jump = resolveLintIssueJump(doc, draft, path)
        if (jump.kind === 'missing') {
          st.notice = jump.notice
        } else {
          dispatchCanvasAction(st, { kind: 'select', to: selectCanvasStep(jump.key) })
        }
        dispatchChrome(st, { type: 'SELECT_TAB', tab: 'flow' })
        onRender()
      },
    })
  }
  return renderDiffAndSourceTab({
    sourceFingerprint: doc.baseFingerprint,
    diffs,
    lintIssues: [],
    sourceFormat: 'metadata',
    metadataOverride: currentWireSnapshot(doc),
    keptAsSavedEntries: extractKeptAsSavedEntries(doc.family, currentWireSnapshot(doc)),
    onChangeSourceFormat: (fmt) => {
      st.sourceFormat = fmt
      onRender()
    },
  })
}
