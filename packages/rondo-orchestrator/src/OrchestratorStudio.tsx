import { css, on, ref, type Handle, type RemixNode } from 'remix/component'

import {
  assert,
  assertNever,
  createLatestTracker,
  createResourceCache,
  errorMessage,
  type EnterpriseOne,
  type LatestTracker,
  type ResourceCache,
} from '@tamesystems/rondo-host'
import {
  extractClaimedWriteIntent,
  inspectStudioBlankCreationClaim,
  resolveStudioDurableJournalStore,
  runStudioDurableIntent,
  studioBlankCreationScopeKey,
  createKeyValueCasKv,
  type CasKv,
  type StackSpec,
} from '@tamesystems/rondo-stacks/core'
import {
  Banner,
  Button,
  color,
  DetailDrawer,
  elevation,
  font,
  Icon,
  ModalDialog,
  observeResize,
  plural,
  requestRender,
  SegmentedControl,
  segmentedPanelId,
  segmentedTabId,
  Select,
  StatusBadge,
  TextInput,
  ToggleButton,
  zIndex,
  type IconName,
  type Tone,
  typeScale,
  density,
} from '@tamesystems/rondo-ui'

import { AiArchitectModal } from './AiArchitectModal.tsx'
import { ComponentEditorPanel } from './ComponentEditorPanel.tsx'
import {
  connectionSecretKey,
  isConnectionSecretTargetValid,
  retainValidConnectionSecrets,
  type ConnectionSecretReplacement,
} from './connection-editor-model.ts'
import {
  buildDraftScopeKey,
  buildScopedDraftStorageKey,
  createScopedDraftCasStore,
  type DraftScope,
  type OrchestratorGitBundle,
  type ScopedDraftCasCorruptEntry,
  type ScopedDraftCasStore,
  type StoredPatchDraft,
} from './draft-workspace.ts'
import type { FlowStepTiming } from './golden-trace.ts'
import type { StepKey } from './step-index.ts'
import * as SM from './step-mappings-model.ts'
import type { WirePatch } from './graph-ir.ts'
import {
  createLocalDebugController,
  createOfflineFailedRuns,
  type DebugDocumentView,
  type DebugSessionSnapshot,
  type FailedRunRecord,
  type OrchestrationDebugController,
} from './debugger-scheduler.ts'
import { extractKeptAsSavedEntries } from './graph-ir.ts'
import { OutgoingWireDiffDrawer } from './OutgoingWireDiffDrawer.tsx'
import {
  computeStepUnmappedCounts,
  prefetchOrchestrationStepInputs,
  StepInputsCache,
} from './step-inputs-cache.ts'
import {
  blockLiveRun,
  executeConfirmedLiveAction,
  reconcileUnconfirmedLiveOutcome,
  requestLiveExecution,
  downloadJson,
  handleExportGoldenFixture,
  type UnconfirmedLiveOutcomeRecord,
} from './live-dispatch.ts'
import * as runs from './run-record.ts'
import {
  parseScriptRuntimeAvailability,
  type ScriptRuntimeAvailability,
} from './end-extra-sections.tsx'
import { deploymentScopeKey } from './effects.ts'
import {
  buildCatalogReverseDependencyIndex,
  buildDeploymentGraphSnapshot,
  extractJdeFootprint,
  filterCatalogFaceted,
  resolveDeploymentGraphAsync,
  searchAcrossStudioCatalogWithCoverage,
  summarizeOrchestrationNarrative,
  type CatalogLifecycleFilter,
  type CatalogReverseDependencyIndex,
  type DeploymentGraphSnapshot,
  type ExecutionRiskAssessment,
  type JdeObjectTouchpoint,
  type ResolvedComponentLookup,
} from './explorer.ts'
import type { CanvasWorkObserver } from './canvas-work.ts'
import { canvasAttentionLines, FlowCanvas, readOnlyStepKeys } from './FlowCanvas.tsx'
import { buildFlowTree, flowTreeLane, type Slot } from './flow-tree.ts'
import { analyzeFullStackGraph } from './fullstack-graph.ts'
import {
  STEP_KIND_TABLE,
  getStepKindSpec,
  lintOrchestrationDocument,
  type OrchestrationDocument,
  type OrchestrationStepNode,
  type OrchestrationStepType,
} from './graph-ir.ts'
import {
  buildSampleContractPayload,
  traceOrchestrationImpact,
  type ContractDryRunResult,
  type StackOrchestrationUsage,
} from './impact.ts'
import { buildImpactMap } from './impact-map.ts'
import { impactItemCount, renderImpactMap } from './ImpactMapView.tsx'
import * as lifecycle from './lifecycle-permissions.ts'
import {
  documentPermissions,
  lifecycleDraftFingerprint,
  LifecycleModal,
  type LifecycleWriteAction,
} from './LifecycleModal.tsx'
import {
  GIT_REVIEW_BUNDLE_DESCRIPTOR,
  STUDIO_ZIP_TRANSFER_DESCRIPTOR,
} from './native-zip-transfer.ts'
import {
  renderDebuggerControlsBar,
  renderExecutiveNarrativeCard,
  renderOperationsTab,
  renderTestSuitesCard,
} from './OperationsAndDebugPanels.tsx'
import {
  DEFAULT_INSPECTOR_OPEN_SECTIONS,
  LOCAL_DRAFT_HINT,
  noticeStrip,
  permissionNotice,
  renderComponentIdentity,
  renderContractTesterTab,
  riskPreflightCopy,
  renderDependenciesAndImpactTab,
  renderDiffAndSourceTab,
  renderExecutionPathsCard,
  renderInspector,
  type ContractInputMode,
  type InspectorKind,
  type InspectorOpenSections,
  type JdeSchemaPeekState,
  type SourceViewFormat,
} from './OrchestratorPanels.tsx'
import { buildSchedulerViewState, type SchedulerViewInput } from './scheduler-view-model.ts'
import { createOfflineStudioClient } from './sample-studio.ts'
import {
  createOrchestrationAnalysisCache,
  DIAGRAM_ONLY_ANALYSIS_OPTIONS,
  orchestrationAnalysisCacheKey,
  TEST_TAB_SCENARIO_OPTIONS,
  type OrchestrationAnalysisCache,
} from './orchestration-analysis.ts'
import {
  analyzeDependencyGraph,
  diffOrchestrationGraphs,
  type AnalyzeOrchestrationGraphOptions,
  type OrchestrationGraphAnalysis,
} from './stately-graph.ts'
import {
  createStudioChromeState,
  studioModalOf,
  transitionStudioChrome,
  type StudioChromeEvent,
  type StudioChromeSnapshot,
  type StudioTab,
} from './studio-chrome-fsm.ts'
import {
  buildJasLaunchUrl,
  readStudioComponentTree,
  readStudioDependencies,
  type StudioReadCoverage,
  type StudioReadCoverageResult,
  type StudioReadClient,
  type StudioReadSession,
  type StudioSingleUdoResponse,
} from './studio-client.ts'
import {
  createOfflineStudioWriteClient,
  isWriteAllowedEnvironment,
  StudioConflictError,
  type StudioWriteResult,
  type StudioWriteClient,
  type StudioWritePolicy,
} from './studio-write-client.ts'
import { buildToolsLauncherMenu } from './tools-launcher.ts'
import {
  executionOrigin,
  generateDefaultTestSuite,
  liveEnvironmentBlock,
  runTestSuiteDryRun,
  type ExecutionPreflightDecision,
  type ExecutionTargetBinding,
  type LiveExecutionAdmission,
  type LiveExecutionRequest,
  type LiveExecutionTicket,
  type OrchestrationTestCase,
  type SanitizedGoldenFixture,
  type TestCaseRunResult,
} from './test-suites.ts'
import {
  findComponentDescriptor,
  formatLifecycleLabel,
  matchComponentByUdo,
  STUDIO_COMPONENTS,
  type StudioComponentId,
  type StudioVersionInfo,
  type UdoActionSecurity,
  type UdoCatalogItem,
  type UdoDependencyRef,
} from './udo-catalog.ts'
import type { JetCapabilityInput } from './widget-editor-model.ts'
import {
  activeWorkbenchPatches,
  applyCanvasCommand,
  applyWorkbenchLifecycleUpdate,
  applyWorkbenchSaveReply,
  buildWorkbenchGitBundle,
  CANVAS_SELECTION_NONE,
  canRedoWorkbenchDoc,
  canUndoWorkbenchDoc,
  commitTicketedComponentEdit,
  commitTicketedOrchestrationEdit,
  commitTicketedStepInspectorEdit,
  isWorkbenchEditTicketCurrent,
  currentWireSnapshot,
  diffWorkbenchDocEntries,
  openWorkbenchDoc,
  pushWorkbenchPatches,
  rebaseWorkbenchConflict,
  redoWorkbenchDoc,
  resetWorkbenchDraft,
  selectCanvasStep,
  selectedStepKeyOf,
  toLifecycleEnvelope,
  undoWorkbenchDoc,
  viewEditableComponentDraft,
  viewOrchestrationBaseline,
  viewOrchestrationDraft,
  workbenchDocumentIdentity,
  stepNodeKeyMap,
  type CanvasCommand,
  type CanvasCommandAction,
  type CanvasSelection,
  type ComponentWorkbenchDoc,
  type EditableComponentCodecDocument,
  type OrchestrationWorkbenchDoc,
  type WorkbenchAsyncTicket,
  type WorkbenchDoc,
  type WorkbenchEditRejection,
} from './workbench-doc.ts'
import { readWorkflowEditorModel } from './workflow-editor-model.ts'

export interface OrchestratorStudioProps {
  readonly writePolicy?: StudioWritePolicy | undefined
  /** Whether the Orchestrator view is currently visible (when mounted in a keep-alive container). */
  readonly active?: boolean | undefined
  readonly studioDebugSession?: StudioReadSession | undefined
  readonly studioClient?: StudioReadClient | undefined
  readonly studioWriteClient?: StudioWriteClient | undefined
  readonly draftCasKv?: CasKv | undefined
  readonly targetEnvClients?: Readonly<Record<string, StudioReadClient>> | undefined
  readonly enterpriseOne?: EnterpriseOne | undefined
  readonly stacks?: readonly StackSpec[] | undefined
  readonly focusOrchestrationName?: string | undefined
  /** The tab to open on. Later Orchestrations open on Flow. */
  readonly initialTab?: StudioTab | undefined
  readonly returnStackTitle?: string | undefined
  readonly onReturnToStack?: (() => void) | undefined
  readonly onOpenStack?: ((stackId: string) => void) | undefined
  readonly onCreateStackFromOrchestration?: ((doc: OrchestrationDocument) => void) | undefined
  readonly onExportGitBundle?:
    | ((bundle: OrchestratorGitBundle) => ExportOutcome | Promise<ExportOutcome>)
    | undefined
  readonly onCaptureGoldenFixture?:
    | ((fixture: SanitizedGoldenFixture, file: GoldenFixtureFile) => boolean | GoldenFixtureResult)
    | undefined
  readonly workObserver?: CanvasWorkObserver | undefined
}

export interface GoldenFixtureFile {
  readonly filename: string
  readonly bytes: Uint8Array
}

type ExportOutcome = void | boolean | GoldenFixtureResult

export interface GoldenFixtureResult {
  readonly ok: boolean
  readonly detail?: string | undefined
}

interface PendingLiveAction {
  readonly action: 'single' | 'suite' | 'debug'
  readonly isCurrent: () => boolean
  readonly review: Extract<LiveExecutionAdmission, { status: 'needs-confirmation' }>
}

interface TestSuiteRunRecord {
  readonly results: readonly TestCaseRunResult[]
  readonly run: runs.RunRecordStamp
}

interface StudioWorkbenchState extends ConnectionScope {
  componentId: StudioComponentId
  chrome: StudioChromeSnapshot
  sourceFormat: SourceViewFormat
  contractInputMode: ContractInputMode
  narrativeExpanded: boolean
  catalogCollapsed: boolean
  inspectorCollapsed: boolean
  inspectorWide: boolean
  viewportWidth: number
  inspectorOpenSections: InspectorOpenSections
  wireMapperOpen: boolean
  wireDiffDrawerOpen: boolean
  inspectorFilter: string
  failedRuns: readonly FailedRunRecord[]
  showAllTestInputs: boolean
  draftUserId: string
  connectionSecrets: Map<string, ConnectionSecretReplacement>
  connectionSecretsDocLoadId: number
  workObserver?: CanvasWorkObserver | undefined
}

interface ConnectionScope {
  globalSearchMode: boolean
  globalSearchIncompleteFamilies: readonly StudioComponentId[]
  reverseDepIndex?: CatalogReverseDependencyIndex | undefined
  reverseDepIndexLoading?: boolean | undefined
  search: string
  lifecycleFilter: CatalogLifecycleFilter
  productFilter: string
  expandedMappingIndex?: number | undefined
  expandedInputIndex?: number | undefined
  expandedFileIndex?: number | undefined
  exampleRequestOpen?: boolean | undefined
  endOutputFilter?: 'all' | 'returned' | undefined
  exampleResponseOpen?: boolean | undefined
  expandedEndGridKey?: string | undefined
  scriptRuntimeAvailability?: ScriptRuntimeAvailability | undefined
  highlightedVariable?: string | undefined
  schemaPeek?: JdeSchemaPeekState | undefined
  stepLiveSync?: SM.StepLiveSyncState | undefined
  navTrail: UdoCatalogItem[]
  currentCatalogItem?: UdoCatalogItem | undefined
  newServiceDraftId?: string | undefined
  catalogCoverage: Map<StudioComponentId, StudioReadCoverage>
  dependencyCoverage?: StudioReadCoverage | undefined
  creating?: boolean
  loadingCatalog: boolean
  loadingItem: boolean
  udoLoad: LatestTracker
  catalogLoad: LatestTracker
  riskLoad: LatestTracker
  familySyncLoad: LatestTracker
  navSearchLoad: LatestTracker
  schemaPeekLoad: LatestTracker
  stepLiveSyncLoad: LatestTracker
  schedulerLoad: LatestTracker
  schedulerRead?: SchedulerRead | undefined
  debuggerLoad: LatestTracker
  sessionId: number
  docLoadId: number
  readonly isAlive: () => boolean
  cache: ResourceCache
  analysisCache: OrchestrationAnalysisCache
  stepInputsCache: StepInputsCache
  stepInputsErrorShown?: string | undefined
  error?: string | undefined
  notice?: { readonly tone: Tone; readonly headline: string; readonly detail: string } | undefined
  versionInfo?: StudioVersionInfo | undefined
  securityState: 'checking' | 'ready' | 'failed'
  securityType?: UdoCatalogItem['udoType']
  security?: UdoActionSecurity | undefined
  monitorUrl?: string | undefined
  e1LaunchBaseUrl?: string | undefined
  toolCheckReason?: string | undefined
  toolCapabilities?: readonly string[] | undefined
  lifecycleTab?: 'studioZip' | undefined
  items: readonly UdoCatalogItem[]
  selectedOmwId?: string | undefined
  doc?: WorkbenchDoc | undefined
  readonly draftStore: ScopedDraftCasStore
  draftRevision: string | null
  corruptDraftReason?: string | undefined
  catalogDraftScopeKeys: Set<string>
  unreadableDrafts: readonly ScopedDraftCasCorruptEntry[]
  deploymentGraphGeneration: number
  deploymentGraph?: DeploymentGraphSnapshot | undefined
  deploymentGraphFingerprint?: string | undefined
  riskLoading: boolean
  pendingLiveAction?: PendingLiveAction | undefined
  readonly liveConnection: () => EnterpriseOne | undefined
  readonly writePolicy: () => StudioWritePolicy | undefined
  lastLiveRun?: SanitizedGoldenFixture | undefined
  dependencies: readonly UdoDependencyRef[]
  payloadText: string
  payloadParseError?: string | undefined
  ruleOverrides: Record<string, boolean>
  localRun?: ReturnType<typeof runs.executeLocalDryRun> | undefined
  debugRunStamp?: runs.RunRecordStamp | undefined
  liveResult?:
    | { readonly tone: Tone; readonly summary: string; readonly detail: string }
    | undefined
  readonly unconfirmedLiveOutcomes: Map<string, UnconfirmedLiveOutcomeRecord>
  liveBusy: boolean
  debugMode: DebugSessionSnapshot['mode']
  readonly debugSession: () => StudioReadSession | undefined
  debugBusy: boolean
  debugCurrent?: (() => boolean) | undefined
  debugController?: OrchestrationDebugController | undefined
  debugSnapshot?: DebugSessionSnapshot | undefined
  testCases: readonly OrchestrationTestCase[]
  testSuiteRun?: TestSuiteRunRecord | undefined
  /** Where the insert tray adds a step when `+` opened it on a Flow node. */
  insertAt?: Slot | undefined
  opsSamplePreview: boolean
  loadedClient?: StudioReadClient | undefined
  appliedFocusOrchestration?: string | undefined
}

function findStepBySelection(
  doc: OrchestrationWorkbenchDoc,
  draft: OrchestrationDocument,
): OrchestrationStepNode | undefined {
  const key = selectedStepKeyOf(doc.selection)
  if (key === undefined) {
    return undefined
  }
  for (const [step, stepKey] of stepNodeKeyMap(draft, doc.stepIndex)) {
    if (stepKey === key) {
      return step
    }
  }
  return undefined
}

export type LintIssueJumpResult =
  | { readonly kind: 'step'; readonly key: StepKey }
  | {
      readonly kind: 'missing'
      readonly notice: { readonly tone: Tone; readonly headline: string; readonly detail: string }
    }

/** Resolves a lint issue path through parsed step rows to the StepKey at any Rule branch depth. */
export function resolveLintIssueJump(
  doc: OrchestrationWorkbenchDoc,
  draft: OrchestrationDocument,
  path: string,
): LintIssueJumpResult {
  const segments = path.split('.')
  const root = /^steps\[(\d+)\]$/.exec(segments[0] ?? '')
  let step: OrchestrationStepNode | undefined =
    root === null ? undefined : draft.steps[Number(root[1])]
  for (const segment of segments.slice(1)) {
    if (step === undefined) {
      return {
        kind: 'missing',
        notice: {
          tone: 'warning',
          headline: 'Step no longer exists',
          detail:
            'The lint issue points to a step that is no longer in this document, so no step was selected.',
        },
      }
    }
    const branch = /^(trueActions|falseActions)\[(\d+)\]$/.exec(segment)
    if (branch === null) {
      step = undefined
      continue
    }
    const children = branch[1] === 'trueActions' ? step.trueActions : step.falseActions
    step = children[Number(branch[2])]
  }
  const key = step === undefined ? undefined : stepNodeKeyMap(draft, doc.stepIndex).get(step)
  if (key === undefined) {
    return {
      kind: 'missing',
      notice: {
        tone: 'warning',
        headline: 'Step no longer exists',
        detail:
          'The lint issue points to a step that is no longer in this document, so no step was selected.',
      },
    }
  }
  return { kind: 'step', key }
}

function dispatchChrome(st: StudioWorkbenchState, event: StudioChromeEvent): void {
  st.chrome = transitionStudioChrome(st.chrome, event)
  if (studioModalOf(st.chrome) !== 'lifecycleModal') {
    st.lifecycleTab = undefined
  }
  if (!st.chrome.context.addStepOpen) {
    st.insertAt = undefined
  }
}

function getCachedOrchestrationAnalysis(
  st: StudioWorkbenchState,
  doc: WorkbenchDoc,
  draft: OrchestrationDocument,
  options?: AnalyzeOrchestrationGraphOptions,
): OrchestrationGraphAnalysis {
  const key = orchestrationAnalysisCacheKey(
    {
      sessionId: st.sessionId,
      docLoadId: st.docLoadId,
      family: doc.family,
      omwObjectName: doc.server.omwObjectName,
      baseFingerprint: doc.baseFingerprint,
      revision: doc.revision,
    },
    options,
  )
  const beforeSize = st.analysisCache.size
  const analysis = st.analysisCache.getOrAnalyze(key, draft, options)
  if (st.analysisCache.size > beforeSize) {
    st.workObserver?.analysisRequested?.()
  }
  return analysis
}

function captureDocumentTicket(st: StudioWorkbenchState): WorkbenchAsyncTicket {
  return {
    sessionId: st.sessionId,
    docLoadId: st.docLoadId,
    family: st.doc?.family,
    omwObjectName: st.doc?.server.omwObjectName,
    revision: st.doc?.revision ?? 0,
    baseFingerprint: st.doc?.baseFingerprint,
  }
}

function isSessionTicketCurrent(st: StudioWorkbenchState, ticket: WorkbenchAsyncTicket): boolean {
  return st.isAlive() && st.sessionId === ticket.sessionId
}

function isDocumentTicketCurrent(st: StudioWorkbenchState, ticket: WorkbenchAsyncTicket): boolean {
  return (
    isSessionTicketCurrent(st, ticket) &&
    st.docLoadId === ticket.docLoadId &&
    st.doc?.family === ticket.family &&
    st.doc?.server.omwObjectName === ticket.omwObjectName
  )
}

type StudioEditOutcome =
  | { readonly status: 'applied' | 'unchanged' }
  | { readonly status: 'rejected'; readonly reason: WorkbenchEditRejection }

function rejectedDropNotice(reason: WorkbenchEditRejection): {
  readonly tone: Tone
  readonly headline: string
  readonly detail: string
} {
  if (reason === 'stale') {
    return {
      tone: 'warning',
      headline: 'Move cancelled',
      detail: 'The flow changed while you were dragging. The step stayed where it was.',
    }
  }
  if (reason === 'conflict') {
    return {
      tone: 'warning',
      headline: 'Move not applied',
      detail: 'This draft has a baseline conflict. Resolve it before editing the flow.',
    }
  }
  return {
    tone: 'warning',
    headline: 'Move not applied',
    detail: 'That drop target is not valid for this step. The flow is unchanged.',
  }
}

function editContextOf(st: StudioWorkbenchState): {
  readonly sessionId: number
  readonly docLoadId: number
} {
  return { sessionId: st.sessionId, docLoadId: st.docLoadId }
}

function localInputs(st: StudioWorkbenchState) {
  const parsed = parseJsonPayloadObject(st.payloadText)
  return parsed.ok ? { payload: parsed.value, ruleOverrides: st.ruleOverrides } : undefined
}

interface FlowRunPresentation {
  readonly debugCurrent: boolean
  readonly traceOutOfDate: boolean
  readonly activeTraceStepKeys?: ReadonlySet<StepKey> | undefined
  readonly stepTimings?: ReadonlyMap<StepKey, FlowStepTiming> | undefined
}

function flowRunPresentation(
  st: StudioWorkbenchState,
  doc: OrchestrationWorkbenchDoc,
): FlowRunPresentation {
  const context = editContextOf(st)
  const inputs = localInputs(st)
  const trace = runs.checkRunRecordFreshness(doc, st.localRun?.stamp, inputs, context)
  const debug = runs.checkRunRecordFreshness(doc, st.debugRunStamp, inputs, context)
  const active = trace === 'current' ? st.localRun : undefined
  return {
    debugCurrent: debug === 'current',
    traceOutOfDate: trace === 'out-of-date' || debug === 'out-of-date',
    activeTraceStepKeys: active && new Set(active.stepKeys),
    stepTimings: active?.stepTimings,
  }
}

interface TestRunPresentation {
  readonly dryRunOutOfDate: boolean
  readonly dryRun?: ContractDryRunResult | undefined
  readonly results: readonly TestCaseRunResult[]
  readonly resultsOutOfDate: boolean
}

function testRunPresentation(
  st: StudioWorkbenchState,
  doc: OrchestrationWorkbenchDoc,
): TestRunPresentation {
  const run = st.testSuiteRun
  const freshness = runs.checkRunRecordFreshness(doc, run?.run, st.testCases, st)
  const dry = runs.checkRunRecordFreshness(doc, st.localRun?.stamp, localInputs(st), st)
  const results = freshness === 'different-document' ? [] : (run?.results ?? [])
  return {
    dryRun: dry === 'different-document' ? undefined : st.localRun?.result,
    dryRunOutOfDate: dry === 'out-of-date',
    results,
    resultsOutOfDate: results.length > 0 && freshness === 'out-of-date',
  }
}

function currentDebugView(st: StudioWorkbenchState): DebugDocumentView {
  if (st.doc?.family !== 'orchestration') {
    throw new Error('Expected orchestration document')
  }
  return { doc: viewOrchestrationDraft(st.doc), stepIndex: st.doc.stepIndex }
}

function commitOrchestrationEdit(
  st: StudioWorkbenchState,
  ticket: WorkbenchAsyncTicket,
  updater: (current: OrchestrationDocument) => OrchestrationDocument,
  nextSelection?: CanvasSelection,
): StudioEditOutcome {
  const doc = st.doc
  if (doc?.family !== 'orchestration') {
    return { status: 'rejected', reason: 'missing' }
  }
  const result = commitTicketedOrchestrationEdit(
    doc,
    ticket,
    editContextOf(st),
    updater,
    nextSelection,
  )
  st.doc = result.doc
  if (result.kind === 'rejected') {
    return { status: 'rejected', reason: result.reason }
  }
  return { status: result.kind }
}

function commitOrchestrationWirePatches(
  st: StudioWorkbenchState,
  ticket: WorkbenchAsyncTicket,
  patches: readonly WirePatch[],
): void {
  const doc = st.doc
  if (
    doc?.family !== 'orchestration' ||
    doc.conflict !== undefined ||
    patches.length === 0 ||
    !isWorkbenchEditTicketCurrent(doc, ticket, editContextOf(st))
  ) {
    return
  }
  st.doc = pushWorkbenchPatches(doc, patches)
}

/** Applies ticket-checked surgical `WirePatch[]` edits to an open editable component document. */
export function commitComponentWirePatches(
  st: { doc?: WorkbenchDoc | undefined; readonly sessionId: number; readonly docLoadId: number },
  ticket: WorkbenchAsyncTicket,
  patches: readonly WirePatch[],
): boolean {
  const doc = st.doc
  if (
    !doc ||
    doc.family === 'orchestration' ||
    !doc.editable ||
    doc.conflict !== undefined ||
    patches.length === 0 ||
    !isWorkbenchEditTicketCurrent(doc, ticket, st)
  ) {
    return false
  }
  st.doc = pushWorkbenchPatches(doc, patches)
  return true
}

function dispatchCanvasCommand(
  st: StudioWorkbenchState,
  command: CanvasCommand,
): StudioEditOutcome {
  const doc = st.doc
  if (doc?.family !== 'orchestration') {
    return { status: 'rejected', reason: 'missing' }
  }
  const result = applyCanvasCommand(doc, command, editContextOf(st))
  st.doc = result.doc
  if (result.kind === 'rejected') {
    return { status: 'rejected', reason: result.reason }
  }
  return { status: result.kind }
}

function dispatchCanvasAction(
  st: StudioWorkbenchState,
  action: CanvasCommandAction,
): StudioEditOutcome {
  return dispatchCanvasCommand(st, { ticket: captureDocumentTicket(st), action })
}

function commitComponentEdit(
  st: StudioWorkbenchState,
  ticket: WorkbenchAsyncTicket,
  nextComponent: EditableComponentCodecDocument,
): StudioEditOutcome {
  if (!st.doc) {
    return { status: 'rejected', reason: 'missing' }
  }
  const result = commitTicketedComponentEdit(st.doc, ticket, editContextOf(st), nextComponent)
  st.doc = result.doc
  if (result.kind === 'rejected') {
    return { status: 'rejected', reason: result.reason }
  }
  return { status: result.kind }
}

const END_OF_FLOW: Slot = { lane: { kind: 'root' }, before: null }

/**
 * The slot the insert tray adds to: the one `+` asked for while it still exists, else the end.
 * It is kept after an insert, so several steps added in a row stay in order at that place.
 */
function insertSlotOf(st: StudioWorkbenchState): Slot {
  const at = st.insertAt
  if (at === undefined || st.doc?.family !== 'orchestration') {
    return END_OF_FLOW
  }
  const tree = buildFlowTree(viewOrchestrationDraft(st.doc).rawSnapshot, st.doc.stepIndex)
  const keys = flowTreeLane(tree, at.lane)
  const stillThere = keys !== undefined && (at.before === null || keys.includes(at.before))
  return stillThere ? at : END_OF_FLOW
}

function insertDraftStep(st: StudioWorkbenchState, stepType: OrchestrationStepType): void {
  dispatchCanvasAction(st, { kind: 'insert', at: insertSlotOf(st), stepKind: stepType })
}

function udoKey(udoType: string, omwObjectName: string): string {
  return `udo:${udoType}:${omwObjectName}`
}

function depsKey(udoType: string, omwObjectName: string): string {
  return `deps:${udoType}:${omwObjectName}`
}

function treeKey(componentId: StudioComponentId): string {
  return `tree:${componentId}`
}

function fetchSingleUdoCached(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  udoType: UdoCatalogItem['udoType'],
  omwObjectName: string,
): Promise<StudioSingleUdoResponse> {
  return st.cache.load(udoKey(udoType, omwObjectName), () =>
    client.getSingleUdo(udoType, omwObjectName),
  )
}

type DependencyRead = StudioReadCoverageResult<UdoDependencyRef>
function fetchDependenciesCached(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  udoType: UdoCatalogItem['udoType'],
  omwObjectName: string,
): Promise<DependencyRead> {
  return st.cache.load(depsKey(udoType, omwObjectName), () =>
    readStudioDependencies(client, udoType, omwObjectName),
  )
}

function prefetchCatalogItem(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  item: UdoCatalogItem,
): void {
  if (client.mode !== 'live') {
    return
  }
  st.cache.prefetch(udoKey(item.udoType, item.omwObjectName), () =>
    client.getSingleUdo(item.udoType, item.omwObjectName),
  )
}

const DEFAULT_DRAFT_CAS_KV = createKeyValueCasKv({
  storage: () => (typeof localStorage !== 'undefined' ? localStorage : undefined),
  locks: () => (typeof navigator !== 'undefined' ? (navigator.locks ?? undefined) : undefined),
})
type DraftCasOp =
  | 'del'
  | { readonly doc: WorkbenchDoc; readonly tail?: string }
  | { readonly lifecycle: UdoCatalogItem['lifecycle']; readonly newFingerprint: string }
const DRAFT_TONE = { conflict: 'warning', ambiguous: 'danger' } as const
async function execDraftCas(st: StudioWorkbenchState, scope: DraftScope, op: DraftCasOp) {
  const cas = { ifMatch: st.draftRevision }
  const s = st.draftStore
  try {
    if (op === 'del') {
      const r = await s.delete(scope, cas)
      return r.ok ? { ok: true as const, revision: null } : r
    }
    if ('doc' in op) {
      const { baseFingerprint } = op.doc
      const { snapshot: baselineSnapshot, lifecycle } = op.doc.server
      const patches = activeWorkbenchPatches(op.doc)
      return await s.save({ scope, baselineSnapshot, baseFingerprint, patches, lifecycle }, cas)
    }
    const u = { lifecycle: op.lifecycle, serverSourceFingerprint: op.newFingerprint }
    return await s.preserveAcrossLifecycle(scope, u, cas)
  } catch (err: unknown) {
    return { ok: false as const, reason: 'ambiguous' as const, message: errorMessage(err) }
  }
}
async function casDraft(
  st: StudioWorkbenchState,
  scope: DraftScope,
  op: DraftCasOp,
  onRender: () => void,
  onOk?: () => void,
) {
  const ticket = captureDocumentTicket(st)
  const out = await execDraftCas(st, scope, op)
  if (isDocumentTicketCurrent(st, ticket) && out) {
    if (out.ok) {
      st.draftRevision = out.revision
      st.corruptDraftReason = undefined
      st.catalogDraftScopeKeys[out.revision ? 'add' : 'delete'](buildDraftScopeKey(scope))
      const storageKey = buildScopedDraftStorageKey(scope)
      st.unreadableDrafts = st.unreadableDrafts.filter((entry) => entry.key !== storageKey)
      onOk?.()
    } else {
      const base = op === 'del' ? 'Could not reset local draft' : 'Could not store local draft'
      const tail = typeof op === 'object' && 'doc' in op ? (op.tail ?? '') : ''
      const headline = out.reason === 'conflict' ? 'Local draft conflict' : base
      st.notice = { tone: DRAFT_TONE[out.reason], headline, detail: `${out.message}${tail}` }
    }
    onRender()
  }
}

function buildDraftScopeForUdo(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  componentId: StudioComponentId,
  omwObjectName: string,
): DraftScope {
  return {
    serverOrigin: client.endpoint || client.mode,
    environment: client.environment,
    user: st.draftUserId || 'local',
    componentId,
    omwObjectName,
  }
}

function invalidateDeploymentGraph(st: ConnectionScope): void {
  st.deploymentGraphGeneration += 1
  st.deploymentGraph = undefined
  st.deploymentGraphFingerprint = undefined
  st.riskLoad.cancel()
  st.riskLoading = false
}

function currentDeploymentGraph(st: ConnectionScope, doc: WorkbenchDoc): DeploymentGraphSnapshot {
  const connectionOrigin = executionOrigin(st.loadedClient?.endpoint, globalThis.location?.origin)
  const environment = st.loadedClient?.environment ?? ''
  const { udoType, omwObjectName, fingerprint, snapshot, name } = doc.server
  const key = deploymentScopeKey(connectionOrigin, environment, udoType, omwObjectName)
  const graph = st.deploymentGraph
  if (
    graph?.scopeKey === key &&
    graph.generation === st.deploymentGraphGeneration &&
    st.deploymentGraphFingerprint === fingerprint
  ) {
    return graph
  }
  st.deploymentGraph = buildDeploymentGraphSnapshot({
    scope: { connectionOrigin, environment, udoType, omwObjectName },
    generation: st.deploymentGraphGeneration,
    rootView: snapshot,
    componentId: doc.family,
    label: name,
    resolveNode: () => null,
  })
  st.deploymentGraphFingerprint = fingerprint
  return st.deploymentGraph
}

function resolveEffectiveRiskAssessment(
  st: StudioWorkbenchState,
  doc: WorkbenchDoc,
): ExecutionRiskAssessment {
  const assessment = currentDeploymentGraph(st, doc).risk
  if (st.riskLoading && !assessment.requiresConfirmation) {
    return {
      ...assessment,
      riskProfile: 'mutates-jde',
      riskLevel: 'unknown-unverified',
      requiresConfirmation: true,
      hasUnresolvedDependencies: true,
      riskReason: 'Checking linked components before running live.',
    }
  }
  return assessment
}

function hydrateExecutionRiskInBackground(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  doc: WorkbenchDoc,
  ticket: WorkbenchAsyncTicket,
  onRender: () => void,
): void {
  const { scope, generation, edges } = currentDeploymentGraph(st, doc)
  if (edges.length === 0) {
    return
  }
  const riskSeq = st.riskLoad.begin()
  st.riskLoading = true
  const isCurrent = () =>
    st.riskLoad.isCurrent(riskSeq) &&
    isDocumentTicketCurrent(st, ticket) &&
    st.deploymentGraphGeneration === generation &&
    st.deploymentGraphFingerprint === doc.server.fingerprint
  const cachingClient: StudioReadClient = {
    ...client,
    getSingleUdo: (type, id) => fetchSingleUdoCached(st, client, type, id),
  }
  const deployed =
    doc.family === 'orchestration' ? viewOrchestrationBaseline(doc) : doc.server.snapshot
  void resolveDeploymentGraphAsync(deployed, {
    client: cachingClient,
    scope,
    generation,
    componentId: doc.family,
  })
    .then((snapshot) => {
      if (isCurrent()) {
        st.deploymentGraph = snapshot
        st.riskLoading = false
        onRender()
      }
    })
    .catch(() => {
      if (isCurrent()) {
        st.riskLoading = false
        st.error = 'Could not load dependencies. Reopen the UDO and try again.'
        onRender()
      }
    })
}

function applyLoadedSingleUdo(
  st: StudioWorkbenchState,
  item: UdoCatalogItem,
  single: StudioSingleUdoResponse,
  deps: readonly UdoDependencyRef[],
  savedDraft: StoredPatchDraft | undefined,
): WorkbenchDoc {
  const opened = openWorkbenchDoc({
    family: item.componentId,
    single,
    savedDraft,
  })
  if (st.pendingLiveAction) {
    dispatchChrome(st, { type: 'CLOSE_MODAL' })
    blockLiveRun(st)
  }
  st.doc = opened
  st.dependencies = deps
  st.payloadParseError = undefined
  st.ruleOverrides = {}
  st.lastLiveRun = undefined
  st.pendingLiveAction = undefined
  st.debugMode = 'local'
  st.debugCurrent = undefined
  st.debugBusy = false
  st.liveBusy = false
  st.testSuiteRun = undefined
  if (opened.family === 'orchestration') {
    const draft = viewOrchestrationDraft(opened)
    const keyMap = stepNodeKeyMap(draft, opened.stepIndex)
    st.payloadText = JSON.stringify(buildSampleContractPayload(draft), null, 2)
    st.debugController = createLocalDebugController(() => currentDebugView(st))
    st.debugSnapshot = st.debugController.getSnapshot()
    st.testCases = generateDefaultTestSuite(draft, (step) => keyMap.get(step) as StepKey)
  } else {
    st.payloadText = '{}'
    st.debugController = undefined
    st.debugSnapshot = undefined
    st.testCases = []
  }
  return opened
}

function hydrateDependenciesInBackground(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  item: UdoCatalogItem,
  seq: number,
  ticket: WorkbenchAsyncTicket,
  onRender: () => void,
): void {
  const cachedDeps = st.cache.get<DependencyRead>(depsKey(item.udoType, item.omwObjectName))
  st.dependencyCoverage = cachedDeps?.coverage
  if (cachedDeps !== undefined) {
    st.dependencies = cachedDeps.items
    return
  }
  void fetchDependenciesCached(st, client, item.udoType, item.omwObjectName)
    .then((deps) => {
      if (!st.udoLoad.isCurrent(seq) || !isDocumentTicketCurrent(st, ticket)) {
        return
      }
      st.dependencies = deps.items
      st.dependencyCoverage = deps.coverage
      onRender()
    })
    .catch(() => {
      if (st.udoLoad.isCurrent(seq) && isDocumentTicketCurrent(st, ticket)) {
        st.error = 'Could not load dependencies. Reopen the UDO and try again.'
        onRender()
      }
    })
}

async function finishLoadedSingleUdo(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  item: UdoCatalogItem,
  single: StudioSingleUdoResponse,
  seq: number,
  isCurrent: () => boolean,
  onRender: () => void,
): Promise<void> {
  const scope = buildDraftScopeForUdo(st, client, item.componentId, single.omwObjectName)
  const onErr = (err: unknown) => ({ status: 'err' as const, detail: errorMessage(err) })
  const res = await st.draftStore.inspect(scope).catch(onErr)
  if (!isCurrent()) {
    return
  }
  st.catalogDraftScopeKeys[res.status === 'ok' ? 'add' : 'delete'](buildDraftScopeKey(scope))
  if (res.status === 'ok') {
    st.draftRevision = res.revision
  } else if (res.status === 'corrupt') {
    st.draftRevision = res.revision
    st.corruptDraftReason = res.reason
    const detail = `${res.reason} Use Save draft to overwrite it or Reset draft to clear it.`
    st.notice = { tone: 'warning', headline: 'Saved local draft could not be loaded', detail }
  } else if (res.status === 'err') {
    st.notice = { tone: 'warning', headline: 'Could not read local draft', detail: res.detail }
  } else if (res.status !== 'absent') {
    assertNever(res)
  }
  const savedDraft = res.status === 'ok' ? res.draft : undefined
  const cachedDeps =
    st.cache.get<DependencyRead>(depsKey(item.udoType, item.omwObjectName))?.items ?? []
  const opened = applyLoadedSingleUdo(st, item, single, cachedDeps, savedDraft)
  const ticket = captureDocumentTicket(st)
  st.loadingItem = false
  hydrateExecutionRiskInBackground(st, client, opened, ticket, onRender)
  hydrateDependenciesInBackground(st, client, item, seq, ticket, onRender)
  onRender()
}

async function loadSelectedUdo(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  item: UdoCatalogItem,
  onRender: () => void,
): Promise<void> {
  invalidateDeploymentGraph(st)
  const seq = st.udoLoad.begin()
  st.docLoadId += 1
  const loadSessionId = st.sessionId
  const loadDocId = st.docLoadId
  if (st.securityType !== item.udoType) {
    checkActionSecurity(st, client, item.udoType, onRender)
  }
  st.selectedOmwId = item.omwObjectName
  st.currentCatalogItem = item
  st.expandedInputIndex = undefined
  st.expandedFileIndex = undefined
  st.exampleRequestOpen = false
  st.endOutputFilter = 'all'
  st.exampleResponseOpen = false
  st.expandedEndGridKey = undefined
  st.error = undefined
  st.notice = undefined
  st.draftRevision = null
  st.corruptDraftReason = undefined
  st.liveResult = undefined
  st.localRun = undefined
  st.debugRunStamp = undefined
  st.wireDiffDrawerOpen = false
  st.highlightedVariable = undefined
  st.schemaPeek = undefined
  st.stepLiveSync = undefined
  st.stepLiveSyncLoad.cancel()
  if (isBlankNewUdo(item)) {
    st.navTrail = []
    st.loadingItem = false
    st.dependencyCoverage = undefined
    st.newServiceDraftId =
      readPersistedNewServiceDraftId(client, client.environment) ?? createNewServiceDraftId()
    writePersistedNewServiceDraftId(client, client.environment, st.newServiceDraftId)
    st.catalogCollapsed ||= isNarrow(st)
    dispatchChrome(st, { type: 'RESET_FOR_UDO' })
    applyLoadedSingleUdo(st, item, item as UdoCatalogItem & StudioSingleUdoResponse, [], undefined)
    const ticket = captureDocumentTicket(st)
    void syncUnresolvedNewServiceClaim(st, client, client.environment, ticket, onRender)
    onRender()
    return
  }
  st.newServiceDraftId = undefined
  const isLoadCurrent = () =>
    st.isAlive() &&
    st.udoLoad.isCurrent(seq) &&
    st.sessionId === loadSessionId &&
    st.docLoadId === loadDocId
  const cachedSingle = st.cache.get<StudioSingleUdoResponse>(
    udoKey(item.udoType, item.omwObjectName),
  )
  if (cachedSingle !== undefined) {
    await finishLoadedSingleUdo(st, client, item, cachedSingle, seq, isLoadCurrent, onRender)
    return
  }
  st.loadingItem = true
  onRender()
  try {
    const single = await fetchSingleUdoCached(st, client, item.udoType, item.omwObjectName)
    if (!isLoadCurrent()) {
      return
    }
    await finishLoadedSingleUdo(st, client, item, single, seq, isLoadCurrent, onRender)
  } catch (caught: unknown) {
    if (!isLoadCurrent()) {
      return
    }
    st.error = caught instanceof Error ? caught.message : String(caught)
    st.loadingItem = false
  } finally {
    if (isLoadCurrent()) {
      st.loadingItem = false
      onRender()
    }
  }
}

function checkActionSecurity(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  udoType: UdoCatalogItem['udoType'],
  onRender: () => void,
) {
  st.securityType = udoType
  st.securityState = 'checking'
  st.security = undefined
  const session = st.sessionId
  const settle = (security?: UdoActionSecurity) => {
    if (!st.isAlive() || st.sessionId !== session || st.securityType !== udoType) {
      return
    }
    st.security = security?.udoType === udoType ? security : undefined
    st.securityState = st.security ? 'ready' : 'failed'
    onRender()
  }
  void st.cache
    .load(`meta:security:${udoType}`, () => client.getActionSecurity(udoType))
    .then(settle, () => settle())
}

function hydrateStudioMetadataInBackground(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  seq: number,
  sessionId: number,
  onRender: () => void,
): void {
  const isCurrent = () =>
    st.isAlive() && st.catalogLoad.isCurrent(seq) && st.sessionId === sessionId
  void st.draftStore.list().then(
    ({ drafts, corrupt }) => {
      if (isCurrent()) {
        st.catalogDraftScopeKeys = new Set(drafts.map((r) => buildDraftScopeKey(r.draft.scope)))
        st.unreadableDrafts = corrupt
        onRender()
      }
    },
    (err: unknown) => {
      if (isCurrent()) {
        const detail = errorMessage(err)
        st.notice ??= { tone: 'warning', headline: 'Could not read local drafts', detail }
        onRender()
      }
    },
  )
  void st.cache
    .load('meta:version', () => client.getStudioVersion())
    .then((versionInfo) => {
      if (isCurrent()) {
        st.versionInfo = versionInfo
        onRender()
      }
    })
    .catch(() => undefined)
  if (client.mode !== 'live') {
    return
  }
  void st.cache
    .load('meta:launchUrls', async () => ({
      home: await client.getJasMonitorUrl('e1Home').catch(() => undefined),
      monitor: await client.getJasMonitorUrl('monitor').catch(() => undefined),
    }))
    .then((urls) => {
      if (isCurrent()) {
        const base = buildJasLaunchUrl(urls.home ?? '', 'e1Home') ?? urls.monitor ?? ''
        st.e1LaunchBaseUrl = buildJasLaunchUrl(base, 'e1Home')
        st.monitorUrl = buildJasLaunchUrl(base, 'monitor')
        onRender()
      }
    })
}

function catalogReader(st: StudioWorkbenchState, client: StudioReadClient, render?: () => void) {
  function listComponentTree(family: StudioComponentId) {
    return st.cache.load(treeKey(family), async () => {
      const { items, coverage } = await readStudioComponentTree(client, family)
      if (st.isAlive()) {
        st.catalogCoverage.set(family, coverage)
        render?.()
      }
      return items
    })
  }
  async function listComponentTreeWithCoverage(family: StudioComponentId) {
    const items = await listComponentTree(family)
    const coverage = st.catalogCoverage.get(family)
    assert(coverage !== undefined, `Catalog read of ${family} has no coverage`)
    return { items, coverage }
  }
  return { ...client, listComponentTree, listComponentTreeWithCoverage }
}

async function loadComponentCatalog(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  componentId: StudioComponentId,
  onRender: () => void,
): Promise<void> {
  const seq = st.catalogLoad.begin()
  const sessionId = st.sessionId
  const isCurrent = () =>
    st.isAlive() && st.catalogLoad.isCurrent(seq) && st.sessionId === sessionId
  const desc = findComponentDescriptor(componentId)
  st.componentId = componentId
  st.error = undefined
  checkActionSecurity(st, client, desc.udoType, onRender)
  hydrateStudioMetadataInBackground(st, client, seq, sessionId, onRender)

  const cachedItems = st.globalSearchMode
    ? undefined
    : st.cache.get<readonly UdoCatalogItem[]>(treeKey(componentId))
  if (cachedItems?.[0]) {
    st.items = cachedItems
    st.loadingCatalog = false
    onRender()
    await loadSelectedUdo(st, client, cachedItems[0], onRender)
    return
  }

  st.loadingCatalog = true
  onRender()
  try {
    const reader = catalogReader(st, client)
    let items: readonly UdoCatalogItem[]
    if (st.globalSearchMode) {
      const searchResult = await searchAcrossStudioCatalogWithCoverage(reader, st.search)
      if (!isCurrent()) {
        return
      }
      st.globalSearchIncompleteFamilies = searchResult.incompleteFamilies
      items = searchResult.items
    } else {
      st.globalSearchIncompleteFamilies = []
      items = await reader.listComponentTree(componentId)
    }
    if (!isCurrent()) {
      return
    }
    st.items = items
    st.loadingCatalog = false
    onRender()
    if (items[0] !== undefined) {
      await loadSelectedUdo(st, client, items[0], onRender)
    } else {
      st.docLoadId += 1
      st.selectedOmwId = undefined
      st.doc = undefined
      st.draftRevision = null
      st.corruptDraftReason = undefined
      invalidateDeploymentGraph(st)
      st.lastLiveRun = undefined
      st.dependencies = []
      st.dependencyCoverage = undefined
    }
  } catch (caught: unknown) {
    if (isCurrent()) {
      st.error = caught instanceof Error ? caught.message : String(caught)
    }
  } finally {
    if (isCurrent()) {
      st.loadingCatalog = false
      onRender()
    }
  }
}

function parseJsonPayloadObject(
  rawText: string,
):
  | { readonly ok: true; readonly value: Record<string, unknown> }
  | { readonly ok: false; readonly error: string } {
  try {
    const parsed: unknown = JSON.parse(rawText || '{}')
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: 'Payload must be a JSON object.' }
    }
    return { ok: true, value: parsed as Record<string, unknown> }
  } catch (caught: unknown) {
    return { ok: false, error: caught instanceof Error ? caught.message : String(caught) }
  }
}

function runLocalContractDryRun(st: StudioWorkbenchState): void {
  if (st.doc?.family !== 'orchestration') {
    return
  }
  const doc = st.doc
  const parsed = parseJsonPayloadObject(st.payloadText)
  if (!parsed.ok) {
    st.payloadParseError = parsed.error
    return
  }
  st.payloadParseError = undefined
  const inputs = { payload: parsed.value, ruleOverrides: st.ruleOverrides }
  st.localRun = runs.executeLocalDryRun(doc, captureDocumentTicket(st), inputs, 'dry-run')
}

function studioCatalogIdentity(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  original: OrchestrationDocument,
) {
  const normName = original.name.trim().toLowerCase()
  const candidates = st.items.filter(
    (item) => item.componentId === 'orchestration' && item.name.trim().toLowerCase() === normName,
  )
  const selected = candidates.find((item) => item.omwObjectName === original.omwObjectName)
  const verifiedOmwIdentity =
    client.mode === 'live' &&
    st.doc?.family === 'orchestration' &&
    selected?.name === original.name &&
    selected.udoType === 'ORCH' &&
    st.currentCatalogItem?.omwObjectName === original.omwObjectName &&
    st.selectedOmwId === original.omwObjectName
  return {
    ambiguousName:
      selected?.isDuplicate === true ||
      candidates.some((item) => item.omwObjectName !== original.omwObjectName),
    verifiedOmwIdentity,
  }
}

function studioLiveTarget(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  workbenchDoc: OrchestrationWorkbenchDoc,
  original: OrchestrationDocument,
  enterpriseOne: EnterpriseOne,
  confirmedByOperator: boolean,
): ExecutionTargetBinding {
  return {
    omwObjectName: original.omwObjectName,
    orchestrationName: original.name,
    environment: enterpriseOne.user.environment ?? '',
    catalogEnvironment: client.environment,
    hostOrigin: executionOrigin(enterpriseOne.targetIdentity),
    catalogOrigin: executionOrigin(client.endpoint, globalThis.location?.origin),
    ...studioCatalogIdentity(st, client, original),
    metadataStale:
      st.loadingItem ||
      st.loadingCatalog ||
      st.riskLoading ||
      st.error !== undefined ||
      !st.cache.has(udoKey('ORCH', original.omwObjectName)),
    hasUnsavedDraftEdits: diffWorkbenchDocEntries(workbenchDoc).length > 0,
    confirmedDeployedVersionDespiteDraft: confirmedByOperator,
    confirmedByOperator,
  }
}

function currentLiveRequest(
  st: StudioWorkbenchState,
  action: PendingLiveAction['action'],
  confirmed: boolean,
): LiveExecutionRequest | undefined {
  const enterpriseOne = st.liveConnection()
  const client = st.loadedClient
  if (!enterpriseOne || !client || st.doc?.family !== 'orchestration') {
    return undefined
  }
  const doc = viewOrchestrationBaseline(st.doc)
  const target = studioLiveTarget(st, client, st.doc, doc, enterpriseOne, confirmed)
  const snapshot = currentDeploymentGraph(st, st.doc)
  const common = {
    doc,
    target,
    policy: st.writePolicy(),
    resolvedComponents: snapshot.resolvedByScopeKey,
    deploymentScope: snapshot.scope,
  }
  if (action === 'suite') {
    return { ...common, cases: st.testCases }
  }
  const parsed = parseJsonPayloadObject(st.payloadText)
  return parsed.ok ? { ...common, payload: parsed.value } : undefined
}

export interface StudioDispatch {
  readonly doc: OrchestrationDocument
  readonly isDocumentCurrent: () => boolean
  readonly run: runs.RunRecordStamp
  readonly st: StudioWorkbenchState
  readonly enterpriseOne: EnterpriseOne
  readonly ticket: LiveExecutionTicket
  readonly isTicketStillValid: () => boolean
}

export const LIVE_HOST = {
  captureDocumentTicket,
  isDocumentTicketCurrent,
  currentLiveRequest,
  parseJsonPayloadObject,
  dispatchChrome,
}

function downloadBundleJson(bundle: OrchestratorGitBundle): GoldenFixtureResult {
  try {
    downloadJson({
      filename: `${bundle.omwObjectName.toLowerCase()}.git-bundle.json`,
      bytes: new TextEncoder().encode(JSON.stringify(bundle, null, 2)),
    })
    return { ok: true }
  } catch {
    return { ok: false, detail: 'Allow browser downloads and try exporting again.' }
  }
}

async function exportBundle(
  st: StudioWorkbenchState,
  props: OrchestratorStudioProps,
  bundle: OrchestratorGitBundle,
  label: string,
  detail: string,
  onRender: () => void,
): Promise<void> {
  const ticket = captureDocumentTicket(st)
  let result: GoldenFixtureResult
  try {
    const outcome = await (props.onExportGitBundle ?? downloadBundleJson)(bundle)
    result = typeof outcome === 'boolean' ? { ok: outcome } : (outcome ?? { ok: true })
  } catch {
    result = { ok: false }
  }
  if (!isDocumentTicketCurrent(st, ticket)) {
    return
  }
  const action = props.onExportGitBundle ? 'Exported' : 'Started download of'
  st.notice = {
    tone: result.ok ? 'info' : 'warning',
    headline: result.ok ? `${action} ${label}` : `Could not export ${label}`,
    detail: result.ok ? detail : (result.detail ?? 'Check the export destination and try again.'),
  }
  onRender()
}

function buildPreservedDraftBundle(draft: StoredPatchDraft): OrchestratorGitBundle {
  const slug =
    draft.scope.omwObjectName
      .toLowerCase()
      .replaceAll(/[^a-z0-9_-]+/g, '-')
      .replaceAll(/^-+|-+$/g, '') || 'orchestration'
  return {
    schemaVersion: 1,
    omwObjectName: draft.scope.omwObjectName,
    name: draft.scope.omwObjectName,
    sourceFingerprint: draft.baseFingerprint,
    files: {
      [`orchestrations/${slug}/saved-draft.json`]: JSON.stringify(draft, null, 2),
    },
  }
}

function deriveGraphUsesDependencies(
  snapshot: DeploymentGraphSnapshot,
  reported: readonly UdoDependencyRef[],
): readonly UdoDependencyRef[] {
  const dependencies = [...reported]
  const seen = new Set(
    reported.filter((d) => d.direction === 'uses').map((d) => udoKey(d.udoType, d.omwObjectName)),
  )
  for (const { udoType, omwObjectName, componentId } of snapshot.edges) {
    const key = udoKey(udoType, omwObjectName)
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    dependencies.push({
      omwObjectName,
      name: omwObjectName,
      udoType,
      udoSubtype: componentId && findComponentDescriptor(componentId).udoSubtype,
      direction: 'uses',
    })
  }
  return dependencies
}

function formatCatalogItemName(name: string): string {
  return name.startsWith('JDE_ORCH_') ? name.slice('JDE_ORCH_'.length) : name
}

function isSelectedItem(st: StudioWorkbenchState, item: UdoCatalogItem): boolean {
  return st.selectedOmwId === item.omwObjectName && st.currentCatalogItem?.udoType === item.udoType
}

function renderCatalogItemsList(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  filteredItems: readonly UdoCatalogItem[],
  onRender: () => void,
): RemixNode {
  if (st.loadingCatalog) {
    return <div mix={mutedSmall}>Loading the catalog…</div>
  }
  if (filteredItems.length === 0) {
    if ([...st.catalogCoverage.values()].some((read) => read.diagnostic)) {
      return <div mix={mutedSmall}>Incomplete coverage</div>
    }
    return <div mix={mutedSmall}>No matching UDO definitions found.</div>
  }
  const draftFlags = new Set<string>()
  for (const item of filteredItems) {
    const scope = buildDraftScopeForUdo(st, client, item.componentId, item.omwObjectName)
    if (st.catalogDraftScopeKeys.has(buildDraftScopeKey(scope))) {
      draftFlags.add(udoKey(item.udoType, item.omwObjectName))
    }
  }
  const allUniformShared = filteredItems.every(
    (item) =>
      item.lifecycle === 'shared' && !draftFlags.has(udoKey(item.udoType, item.omwObjectName)),
  )
  return filteredItems.map((item) => {
    const key = udoKey(item.udoType, item.omwObjectName)
    const hasDraft = draftFlags.has(key)
    const showBadge = hasDraft || !allUniformShared || item.lifecycle !== 'shared'
    return (
      <button
        key={key}
        type="button"
        mix={[
          catalogItemBtn,
          ...(isSelectedItem(st, item) ? [catalogItemActive] : []),
          on('pointerenter', () => {
            prefetchCatalogItem(st, client, item)
          }),
          on('focus', () => {
            prefetchCatalogItem(st, client, item)
          }),
          on('click', () => {
            if (typeof window !== 'undefined' && window.innerWidth < CATALOG_BREAKPOINT) {
              st.catalogCollapsed = true
            }
            void loadSelectedUdo(st, client, item, onRender)
          }),
        ]}
      >
        <div mix={catalogItemName} title={item.name}>
          {formatCatalogItemName(item.name)}
        </div>
        <div mix={catalogItemFooter}>
          {item.category ? (
            <span mix={catalogItemSub} title={item.category}>
              {item.category}
            </span>
          ) : null}
          <code mix={catalogItemId}>{item.omwObjectName}</code>
          {showBadge ? (
            <span mix={catalogBadgeWrap}>
              <StatusBadge
                tone={item.lifecycle === 'shared' && !hasDraft ? 'success' : 'warning'}
                icon={item.lifecycle === 'shared' && !hasDraft ? 'checkCircle' : 'clock'}
                label={hasDraft ? 'Draft' : formatLifecycleLabel(item.lifecycle)}
              />
            </span>
          ) : null}
        </div>
      </button>
    )
  })
}

function syncCatalogFamilyAfterNavigation(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  targetComponentId: StudioComponentId,
  onRender: () => void,
): void {
  if (st.globalSearchMode) {
    return
  }
  const seq = st.familySyncLoad.begin()
  const ticket = captureDocumentTicket(st)
  void catalogReader(st, client)
    .listComponentTree(targetComponentId)
    .then((items) => {
      if (
        isSessionTicketCurrent(st, ticket) &&
        st.familySyncLoad.isCurrent(seq) &&
        st.componentId === targetComponentId
      ) {
        st.items = items
        onRender()
      }
    })
    .catch((error: unknown) => {
      if (isSessionTicketCurrent(st, ticket)) {
        st.error = errorMessage(error)
        onRender()
      }
    })
}

function drillIntoUdoItem(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  target: UdoCatalogItem,
  onRender: () => void,
): void {
  if (st.currentCatalogItem && st.currentCatalogItem.omwObjectName !== target.omwObjectName) {
    st.navTrail = [...st.navTrail.slice(-11), st.currentCatalogItem]
  }
  const familyChanged = st.componentId !== target.componentId
  st.componentId = target.componentId
  dispatchChrome(st, { type: 'RESET_FOR_UDO' })
  if (familyChanged) {
    syncCatalogFamilyAfterNavigation(st, client, target.componentId, onRender)
  }
  void loadSelectedUdo(st, client, target, onRender)
}

function navigateBackBreadcrumb(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  index: number,
  onRender: () => void,
): void {
  const target = st.navTrail[index]
  if (!target) {
    return
  }
  st.navTrail = st.navTrail.slice(0, index)
  const familyChanged = st.componentId !== target.componentId
  st.componentId = target.componentId
  dispatchChrome(st, { type: 'RESET_FOR_UDO' })
  if (familyChanged) {
    syncCatalogFamilyAfterNavigation(st, client, target.componentId, onRender)
  }
  void loadSelectedUdo(st, client, target, onRender)
}

function openStepReferencedUdo(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  step: OrchestrationStepNode,
  productCode: string,
  onRender: () => void,
): void {
  const targetName = step.udoName?.trim()
  if (!targetName) {
    return
  }
  const spec = getStepKindSpec(step.type)
  const fallback = spec?.wireType === 'ServiceRequest' ? 'SREQ' : undefined
  const expected = spec?.componentId ? findComponentDescriptor(spec.componentId).udoType : fallback
  const reference = `${expected ?? 'UDO'} "${targetName}"`
  const navSeq = st.navSearchLoad.begin()
  const navTicket = captureDocumentTicket(st)
  function open(matchedDep: UdoDependencyRef | UdoCatalogItem) {
    if ('componentId' in matchedDep) {
      drillIntoUdoItem(st, client, matchedDep, onRender)
      return
    }
    const desc = matchComponentByUdo(matchedDep.udoType, matchedDep.udoSubtype)
    if (desc) {
      drillIntoUdoItem(
        st,
        client,
        {
          componentId: desc.id,
          udoType: desc.udoType,
          udoSubtype: desc.udoSubtype,
          omwObjectName: matchedDep.omwObjectName,
          name: matchedDep.name,
          description: matchedDep.description ?? '',
          productCode,
          group: 'Shared',
          lifecycle: matchedDep.lifecycle ?? 'shared',
        },
        onRender,
      )
    } else {
      warn(`${reference} not found`)
    }
  }
  const typed = (item: { udoType: string }) => !expected || item.udoType === expected
  const dependencies = st.dependencies.filter(typed)
  const dependency = dependencies.find((d) => d.omwObjectName === targetName)
  if (dependency && matchComponentByUdo(dependency.udoType, dependency.udoSubtype)) {
    return open(dependency)
  }
  const families = STUDIO_COMPONENTS.filter(typed).map((component) => component.id)
  function warn(headline: string) {
    st.notice = { tone: 'warning', headline, detail: 'Check the target UDO name and try again.' }
    onRender()
  }
  void searchAcrossStudioCatalogWithCoverage(catalogReader(st, client), targetName, families).then(
    ({ items, incompleteFamilies }) => {
      if (!isDocumentTicketCurrent(st, navTicket) || !st.navSearchLoad.isCurrent(navSeq)) {
        return
      }
      const found = items.filter(typed)
      const byId = found.find((item) => item.omwObjectName === targetName)
      // An object name is unique within one type, so an unreadable family cannot change that match.
      if (incompleteFamilies.length > 0 && !(expected && byId)) {
        return warn(`Could not look up ${reference}`)
      }
      const exact = byId ?? dependency
      if (exact) {
        return open(exact)
      }
      const named = [...dependencies, ...found].filter((item) => item.name === targetName)
      const unique = new Map(named.map((item) => [`${item.udoType}:${item.omwObjectName}`, item]))
      const [match] = unique.values()
      if (unique.size === 1 && match) {
        open(match)
      } else {
        warn(unique.size ? `${reference} is ambiguous` : `${reference} not found`)
      }
    },
  )
}

/** The JD Edwards objects a document touches. A workflow changes its own process, which no table or form names. */
function documentFootprint(
  doc: WorkbenchDoc,
  dependencies: readonly UdoDependencyRef[],
  deployment: Parameters<typeof extractJdeFootprint>[2],
): readonly JdeObjectTouchpoint[] {
  const envelope = toLifecycleEnvelope(doc)
  const footprint = extractJdeFootprint(envelope, dependencies, deployment)
  const process =
    doc.family === 'workflow' ? readWorkflowEditorModel(envelope.rawSnapshot).processName : ''
  const own = { kind: 'workflow', access: 'write', evidence: 'observed' } as const
  return process.trim() === ''
    ? footprint
    : [{ ...own, objectId: process.trim(), sources: [envelope.name] }, ...footprint]
}

function describeTouchpoint({ kind, objectId }: JdeObjectTouchpoint): string {
  return kind === 'bsfn'
    ? `Business function ${objectId} is`
    : `${objectId} is a ${kind} touchpoint`
}

async function inspectJdeTouchpoint(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  tp: JdeObjectTouchpoint,
  onRender: () => void,
): Promise<void> {
  const peekSeq = st.schemaPeekLoad.begin()
  const peekTicket = captureDocumentTicket(st)
  const isPeekCurrent = () =>
    isDocumentTicketCurrent(st, peekTicket) && st.schemaPeekLoad.isCurrent(peekSeq)
  dispatchChrome(st, { type: 'SELECT_TAB', tab: 'impact' })
  st.schemaPeek = { objectId: tp.objectId, kind: tp.kind, loading: true }
  onRender()
  try {
    if (tp.kind === 'table' || tp.kind === 'view') {
      const columns = await st.cache.load(`schema:table:${tp.objectId}`, () =>
        client.getTableOrViewSchema(tp.objectId),
      )
      if (!isPeekCurrent()) {
        return
      }
      st.schemaPeek = {
        objectId: tp.objectId,
        kind: tp.kind,
        loading: false,
        columns,
        error:
          columns.length === 0
            ? `No column schema returned for ${tp.objectId} in the current Studio session.`
            : undefined,
      }
    } else if (tp.kind === 'application') {
      const forms = await st.cache.load(`schema:app:${tp.objectId}`, () =>
        client.getApplicationForms(tp.objectId),
      )
      if (!isPeekCurrent()) {
        return
      }
      st.schemaPeek = {
        objectId: tp.objectId,
        kind: tp.kind,
        loading: false,
        forms,
        error:
          forms.length === 0
            ? `No form metadata returned for ${tp.objectId} in the current Studio session.`
            : undefined,
      }
    } else {
      st.schemaPeek = {
        objectId: tp.objectId,
        kind: tp.kind,
        loading: false,
        error: `${describeTouchpoint(tp)} referenced by: ${tp.sources.join(', ')}.`,
      }
    }
  } catch (caught: unknown) {
    if (!isPeekCurrent()) {
      return
    }
    st.schemaPeek = {
      objectId: tp.objectId,
      kind: tp.kind,
      loading: false,
      error: caught instanceof Error ? caught.message : String(caught),
    }
  } finally {
    if (isPeekCurrent()) {
      onRender()
    }
  }
}

function formatShortToolsVersion(raw: string | undefined): string | undefined {
  if (!raw) {
    return undefined
  }
  return raw.replace(/\s*\([^)]*\)\s*$/, '').trim() || raw
}

function renderCatalogFacets(
  st: StudioWorkbenchState,
  faceted: ReturnType<typeof filterCatalogFaceted>,
  onRender: () => void,
): RemixNode {
  const lifecycleTabs = (
    [
      ['all', `All (${faceted.lifecycleCounts.all})`, faceted.lifecycleCounts.all],
      ['shared', `Shared (${faceted.lifecycleCounts.shared})`, faceted.lifecycleCounts.shared],
      [
        'reserved',
        `Reserved (${faceted.lifecycleCounts.reserved})`,
        faceted.lifecycleCounts.reserved,
      ],
      ['draft', `Draft (${faceted.lifecycleCounts.draft})`, faceted.lifecycleCounts.draft],
    ] as const
  ).filter(([key, , count]) => {
    if (key === 'all' || st.lifecycleFilter === key) {
      return true
    }
    if (key === 'shared' && count === faceted.lifecycleCounts.all) {
      return false
    }
    return count > 0
  })
  return (
    <>
      {lifecycleTabs.length > 1 ? (
        <div mix={facetRow} role="group" aria-label="Filter by lifecycle">
          {lifecycleTabs.map(([key, label]) => (
            <ToggleButton
              key={key}
              variant="chip"
              size="xs"
              pressed={st.lifecycleFilter === key}
              onToggle={() => {
                st.lifecycleFilter = key
                onRender()
              }}
            >
              {label}
            </ToggleButton>
          ))}
        </div>
      ) : null}
      {renderProductCodeFilter(st, faceted.productCodes, onRender)}
    </>
  )
}

const SYSTEM_CODE_NAMES: Readonly<Record<string, string>> = {
  '00': 'Foundation',
  '01': 'Address Book',
  '03B': 'Accounts Receivable',
  '04': 'Accounts Payable',
  '09': 'General Accounting',
  '31': 'Shop Floor Management',
  '41': 'Inventory Management',
  '42': 'Sales Order Management',
  '43': 'Procurement',
  '55': 'Custom Objects',
}

function systemCodeTitle(code: string): string {
  const name = SYSTEM_CODE_NAMES[code]
  return name ? `System ${code} — ${name}` : `System ${code}`
}

/** "41 Inventory": the code with its short system name, so a chip reads without its tooltip. */
function systemCodeChipLabel(code: string): string {
  const name = SYSTEM_CODE_NAMES[code]
  return name ? `${code} ${name.replace(/ Management$/, '')}` : `Sys ${code}`
}

function renderProductCodeFilter(
  st: StudioWorkbenchState,
  productCodes: readonly string[],
  onRender: () => void,
): RemixNode {
  if (productCodes.length <= 1) {
    return null
  }
  if (productCodes.length > 4) {
    return (
      <Select
        ariaLabel="Filter by JDE product code"
        size="xs"
        value={st.productFilter}
        title={st.productFilter === 'all' ? undefined : systemCodeTitle(st.productFilter)}
        options={[
          { value: 'all', label: `All system codes (${productCodes.length})` },
          ...productCodes.map((code) => ({
            value: code,
            label: SYSTEM_CODE_NAMES[code]
              ? `Sys ${code} — ${SYSTEM_CODE_NAMES[code]}`
              : `Sys ${code}`,
          })),
        ]}
        onChange={(nextVal) => {
          st.productFilter = nextVal
          onRender()
        }}
      />
    )
  }
  return (
    <div mix={facetRow} role="group" aria-label="Filter by JDE product code">
      <ToggleButton
        variant="chip"
        size="xs"
        pressed={st.productFilter === 'all'}
        onToggle={() => {
          st.productFilter = 'all'
          onRender()
        }}
      >
        All Sys
      </ToggleButton>
      {productCodes.map((code) => (
        <ToggleButton
          key={code}
          variant="chip"
          size="xs"
          title={systemCodeTitle(code)}
          pressed={st.productFilter === code}
          onToggle={() => {
            st.productFilter = code
            onRender()
          }}
        >
          {systemCodeChipLabel(code)}
        </ToggleButton>
      ))}
    </div>
  )
}

const NEW_SERVICE: UdoCatalogItem & StudioSingleUdoResponse = {
  metaData: { name: '', orchestrationSteps: [] },
  rawEnvelope: {},
  componentId: 'orchestration',
  udoType: 'ORCH',
  omwObjectName: '',
  lifecycle: 'personal',
  name: '',
  description: '',
  productCode: '55',
  group: '',
}

const NON_CREATABLE_FAMILIES: ReadonlySet<StudioComponentId> = new Set([
  'jet_development',
  'workflow',
])

function isBlankNewUdo(item: UdoCatalogItem | undefined): boolean {
  return (
    item === NEW_SERVICE ||
    (item !== undefined && item.omwObjectName === '' && item.lifecycle === 'personal')
  )
}

function starterMetaForFamily(componentId: StudioComponentId): Record<string, unknown> {
  if (componentId === 'data_request') {
    return { name: '', targetName: '', targetType: 'table', actionType: 'select' }
  }
  if (componentId === 'form_request') {
    return { name: '', application: '', formName: '', version: 'ZJDE0001', formActions: [] }
  }
  if (componentId === 'rule') {
    return { name: '', conditions: [] }
  }
  return { name: '' }
}

function createBlankNewUdo(
  componentId: StudioComponentId,
): UdoCatalogItem & StudioSingleUdoResponse {
  if (componentId === 'orchestration') {
    return NEW_SERVICE
  }
  const descriptor = STUDIO_COMPONENTS.find((c) => c.id === componentId)
  const udoType = descriptor?.udoType ?? 'SREQ'
  const udoSubtype = descriptor?.udoSubtype
  return {
    metaData: starterMetaForFamily(componentId),
    rawEnvelope: {},
    componentId,
    udoType,
    ...(udoSubtype !== undefined ? { udoSubtype } : {}),
    omwObjectName: '',
    lifecycle: 'personal',
    name: '',
    description: '',
    productCode: '55',
    group: '',
  }
}

function canCreateService(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  writer: StudioWriteClient,
) {
  if (NON_CREATABLE_FAMILIES.has(st.componentId)) {
    return false
  }
  const expectedType = STUDIO_COMPONENTS.find((c) => c.id === st.componentId)?.udoType ?? 'ORCH'
  return (
    client.mode === 'live' &&
    writer.canWriteInEnvironment &&
    isWriteAllowedEnvironment(client.environment) &&
    client.environment.trim().toUpperCase() === writer.environment.trim().toUpperCase() &&
    st.securityState === 'ready' &&
    st.security?.udoType === expectedType &&
    st.security.objectTypeEnabled &&
    st.security.createAuthority
  )
}

function canSaveNew({ st, client, writeClient, doc }: DocumentActionOptions) {
  return (
    !st.creating &&
    isBlankNewUdo(st.currentCatalogItem) &&
    st.doc === doc &&
    doc.server.omwObjectName === '' &&
    workbenchDocumentIdentity(doc).name.trim() !== '' &&
    canCreateService(st, client, writeClient)
  )
}

let newServiceDraftSeq = 0
const NEW_SERVICE_DRAFT_PREFIX = 'e1.studio.new-service-draft.v1::'
const PENDING_BLANK_DETAIL =
  'An earlier new service creation is still unconfirmed. Reconcile it in Lifecycle and publishing before saving a new service.'
const PENDING_BLANK_HEADLINE =
  'Save not confirmed. Check JD Edwards and review Lifecycle and publishing.'

function createNewServiceDraftId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  newServiceDraftSeq += 1
  return `${Date.now().toString(36)}-${newServiceDraftSeq.toString(36)}`
}

function blankDraftKey(client: StudioReadClient, environment: string): string {
  const parts = [
    client.endpoint.trim().toLowerCase().replace(/\/+$/, ''),
    environment.trim().toUpperCase(),
    client.username.trim().toUpperCase(),
  ]
  return NEW_SERVICE_DRAFT_PREFIX + JSON.stringify(parts)
}

function readPersistedNewServiceDraftId(client: StudioReadClient, environment: string) {
  if (typeof localStorage === 'undefined' || typeof localStorage.getItem !== 'function') {
    return undefined
  }
  return localStorage.getItem(blankDraftKey(client, environment))?.trim() || undefined
}

function writePersistedNewServiceDraftId(
  client: StudioReadClient,
  environment: string,
  draftId: string | undefined,
): void {
  if (typeof localStorage === 'undefined' || typeof localStorage.setItem !== 'function') {
    return
  }
  const key = blankDraftKey(client, environment)
  if (draftId) {
    localStorage.setItem(key, draftId)
  } else {
    localStorage.removeItem(key)
  }
}

async function findUnresolvedNewServiceTargetId(
  client: StudioReadClient,
  environment: string,
): Promise<string | undefined> {
  const store = resolveStudioDurableJournalStore()
  if (store === undefined) {
    return undefined
  }
  const match = await inspectStudioBlankCreationClaim(store, {
    endpoint: client.endpoint,
    environment,
    username: client.username,
    udoType: 'ORCH',
  })
  if (!match) {
    return undefined
  }
  if (match.status === 'quarantined') {
    return 'new:'
  }
  const intent = extractClaimedWriteIntent(match.payload)
  return intent?.kind === 'studioLifecycleWrite' ? intent.omwObjectName : undefined
}

function adoptPendingBlankClaim(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  environment: string,
  targetId: string,
): void {
  const draftId = targetId.slice('new:'.length)
  if (draftId !== '') {
    st.newServiceDraftId = draftId
    writePersistedNewServiceDraftId(client, environment, st.newServiceDraftId)
  }
  st.notice = { tone: 'warning', headline: PENDING_BLANK_HEADLINE, detail: PENDING_BLANK_DETAIL }
}

async function syncUnresolvedNewServiceClaim(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  environment: string,
  ticket: WorkbenchAsyncTicket,
  onRender: () => void,
): Promise<void> {
  try {
    const unresolved = await findUnresolvedNewServiceTargetId(client, environment)
    if (unresolved !== undefined && isDocumentTicketCurrent(st, ticket)) {
      adoptPendingBlankClaim(st, client, environment, unresolved)
      onRender()
    }
  } catch (caught: unknown) {
    if (isDocumentTicketCurrent(st, ticket)) {
      st.notice = {
        tone: 'warning',
        headline: 'Could not check pending new service claims',
        detail: errorMessage(caught),
      }
      onRender()
    }
  }
}

function newServiceClaimTargetId(
  st: StudioWorkbenchState,
  client?: StudioReadClient,
  environment?: string,
): string {
  st.newServiceDraftId ??=
    (client && environment ? readPersistedNewServiceDraftId(client, environment) : undefined) ??
    createNewServiceDraftId()
  if (client && environment) {
    writePersistedNewServiceDraftId(client, environment, st.newServiceDraftId)
  }
  return `new:${st.newServiceDraftId}`
}

function buildNewServiceSaveArgs(
  doc: WorkbenchDoc,
  name: string,
  snapshot: Readonly<Record<string, unknown>>,
): readonly unknown[] {
  const udoType = doc.server.udoType
  if (doc.family === 'orchestration') {
    return [udoType, { ...viewOrchestrationDraft(doc), name, rawSnapshot: snapshot }]
  }
  const draft = {
    omwObjectName: '',
    name,
    description: workbenchDocumentIdentity(doc).description,
    productCode: doc.server.productCode || '55',
    lifecycle: 'personal' as const,
    inputs: [],
    outputs: [],
    steps: [],
    sourceFingerprint: doc.baseFingerprint,
    rawSnapshot: snapshot,
  }
  return [udoType, draft, { metaData: snapshot }]
}

async function saveNewService(options: DocumentActionOptions) {
  const { st, client, writeClient: writer, onRender, doc } = options
  if (!canSaveNew(options)) {
    return
  }
  const name = workbenchDocumentIdentity(doc).name.trim()
  const ticket = captureDocumentTicket(st)
  const snapshot = { ...currentWireSnapshot(doc), name }
  const udoType = doc.server.udoType
  const saveArgs = buildNewServiceSaveArgs(doc, name, snapshot)
  const kind = 'studioLifecycleWrite'
  const environment = writer.environment
  const { endpoint, username } = client
  st.creating = true
  onRender()
  try {
    const existingUnresolved = await findUnresolvedNewServiceTargetId(client, environment)
    if (existingUnresolved !== undefined) {
      if (isDocumentTicketCurrent(st, ticket)) {
        adoptPendingBlankClaim(st, client, environment, existingUnresolved)
      }
      return
    }
    const targetId = newServiceClaimTargetId(st, client, environment)
    // One stable blank-creation scope per connection/family; draft identity stays in the intent payload.
    const out = await runStudioDurableIntent({
      scopeKey: studioBlankCreationScopeKey({ endpoint, environment, username, udoType }),
      releaseOnTerminal: true,
      admit: () => isDocumentTicketCurrent(st, ticket) && canCreateService(st, client, writer),
      intent: {
        kind,
        action: 'save',
        environment,
        udoType,
        omwObjectName: targetId,
        draftFingerprint: lifecycleDraftFingerprint(doc),
      },
      transports: {
        studioLifecycle: {
          client: writer,
          args: saveArgs,
          isNotSent: (e) => e instanceof StudioConflictError,
        },
      },
    })
    if (!isDocumentTicketCurrent(st, ticket) || st.doc?.family !== doc.family) {
      return
    }
    assert(out.kind === kind, 'Expected a lifecycle save result')
    const result = out.result as StudioWriteResult
    const { omwObjectName, lifecycle } = result
    assert(omwObjectName.trim() !== '', 'JD Edwards did not return an object ID.')
    st.doc = applyWorkbenchSaveReply(
      { ...st.doc, server: { ...st.doc.server, omwObjectName } },
      {
        snapshot,
        lifecycle,
        fingerprint: result.newFingerprint,
        baseFingerprint: doc.baseFingerprint,
        submittedPatches: activeWorkbenchPatches(doc),
      },
    )
    const baseItem = st.currentCatalogItem ?? createBlankNewUdo(doc.family)
    st.currentCatalogItem = { ...baseItem, name, lifecycle, omwObjectName }
    st.newServiceDraftId = undefined
    writePersistedNewServiceDraftId(client, environment, undefined)
    st.selectedOmwId = omwObjectName
    st.notice = { tone: 'success', headline: 'Service saved to JD Edwards', detail: result.message }
    invalidateDeploymentGraph(st)
    st.cache.invalidate(treeKey(doc.family))
    syncCatalogFamilyAfterNavigation(st, client, doc.family, onRender)
  } catch (error) {
    if (isDocumentTicketCurrent(st, ticket)) {
      st.notice = {
        tone: 'warning',
        headline: 'Save not confirmed. Check JD Edwards and review Lifecycle and publishing.',
        detail: errorMessage(error),
      }
    }
  } finally {
    st.creating = false
    if (st.isAlive()) {
      onRender()
    }
  }
}

function renderCatalogSidebar(options: {
  readonly writeClient: StudioWriteClient
  readonly st: StudioWorkbenchState
  readonly client: StudioReadClient
  readonly onRender: () => void
}): RemixNode {
  const { st, client, onRender } = options
  const faceted = filterCatalogFaceted(st.items, {
    search: st.search,
    lifecycle: st.lifecycleFilter,
    productCode: st.productFilter,
  })
  const shortTools = formatShortToolsVersion(st.versionInfo?.version)
  return (
    <aside id="orch-catalog-sidebar" mix={sidebar} aria-label="JDE UDO Catalog">
      <div mix={sidebarTopControls}>
        <div mix={sidebarHeader}>
          {isNarrow(st) ? null : <span mix={railSectionTitle}>Catalog</span>}
          {canCreateService(st, client, options.writeClient) ? (
            <Button
              size="sm"
              disabled={st.loadingCatalog || st.creating || isBlankNewUdo(st.currentCatalogItem)}
              onPress={() =>
                void loadSelectedUdo(st, client, createBlankNewUdo(st.componentId), onRender)
              }
            >
              + New
            </Button>
          ) : null}
          <span mix={railStatusMeta}>
            {client.mode === 'live' ? `Live · ${client.environment}` : 'Sandbox'}
            {shortTools ? ` · ${shortTools}` : ''}
          </span>
        </div>
        <div mix={familyPickerRow}>
          <Select
            id="orch-component-type"
            ariaLabel="Component family"
            size="sm"
            value={st.componentId}
            options={STUDIO_COMPONENTS.map((c) => ({
              value: c.id,
              label: c.id === 'jet_development' ? `${c.label} (inspection only)` : c.label,
            }))}
            onChange={(nextVal) => {
              st.globalSearchMode = false
              st.lifecycleFilter = 'all'
              st.productFilter = 'all'
              st.navTrail = []
              void loadComponentCatalog(st, client, nextVal as StudioComponentId, onRender)
            }}
          />
          <ToggleButton
            variant="toolbar"
            size="sm"
            pressed={st.globalSearchMode}
            title={
              st.globalSearchMode
                ? 'Showing all component types'
                : 'Search across all component types'
            }
            onToggle={(next) => {
              st.globalSearchMode = next
              st.lifecycleFilter = 'all'
              st.productFilter = 'all'
              void loadComponentCatalog(st, client, st.componentId, onRender)
            }}
          >
            {`All ${STUDIO_COMPONENTS.length} component types`}
          </ToggleButton>
        </div>
        <div mix={catalogFilterGroup}>
          <label for="orch-catalog-search" mix={catalogFilterLabel}>
            {`Filter catalog (${faceted.items.length}/${faceted.totalCount})`}
          </label>
          <TextInput
            id="orch-catalog-search"
            type="search"
            size="xs"
            leadingIcon="search"
            value={st.search}
            onChange={(nextVal) => {
              st.search = nextVal
              onRender()
            }}
          />
        </div>
        {renderCatalogFacets(st, faceted, onRender)}
        {st.globalSearchMode && st.globalSearchIncompleteFamilies.length > 0 ? (
          <Banner
            tone="warning"
            headline="Partial catalog coverage"
            guidance={`Could not read all component families: ${st.globalSearchIncompleteFamilies.join(', ')}.`}
          />
        ) : null}
      </div>
      <div mix={catalogList}>{renderCatalogItemsList(st, client, faceted.items, onRender)}</div>
    </aside>
  )
}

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

function activeConnectionSecrets(st: StudioWorkbenchState): readonly ConnectionSecretReplacement[] {
  if (st.doc?.family !== 'connection' || st.connectionSecretsDocLoadId !== st.docLoadId) {
    st.connectionSecrets.clear()
    st.connectionSecretsDocLoadId = st.docLoadId
    return []
  }
  if (st.connectionSecrets.size > 0) {
    const validKeys = new Set(
      retainValidConnectionSecrets(currentWireSnapshot(st.doc), [
        ...st.connectionSecrets.values(),
      ]).map((r) => connectionSecretKey(r.target)),
    )
    for (const key of st.connectionSecrets.keys()) {
      if (!validKeys.has(key)) {
        st.connectionSecrets.delete(key)
      }
    }
  }
  return [...st.connectionSecrets.values()]
}

function stageConnectionSecret(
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
function studioCanvasAttention(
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

function mergeEstateReverseCallers(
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

function scanEstateReverseCallers(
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
  void buildCatalogReverseDependencyIndex(catalogReader(st, client))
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

function estateScanButtonLabel(st: StudioWorkbenchState): string {
  if (st.reverseDepIndexLoading) {
    return 'Scanning estate callers…'
  }
  return st.reverseDepIndex ? 'Refresh estate callers' : 'Scan estate callers'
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
  return (
    <div mix={inlineDrawerStrip}>
      <Button
        size="sm"
        variant="secondary"
        disabled={st.reverseDepIndexLoading === true}
        onPress={() => scanEstateReverseCallers(st, client, onRender)}
      >
        {estateScanButtonLabel(st)}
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

type SchedulerRead = Pick<SchedulerViewInput, 'loadState' | 'data' | 'checkedAt'> & {
  readonly connection: EnterpriseOne | undefined
  readonly detail?: string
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

function syncScheduler(st: StudioWorkbenchState, active: boolean, render: () => void) {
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

function renderActiveStudioTab(options: {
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

interface DocumentActionOptions {
  readonly writeClient: StudioWriteClient
  readonly st: StudioWorkbenchState
  readonly client: StudioReadClient
  readonly doc: WorkbenchDoc
  readonly props: OrchestratorStudioProps
  readonly onRender: () => void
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

function renderUnifiedStudioChrome(options: {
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

function renderAiArchitectOverlay(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  onRender: () => void,
): RemixNode {
  if (studioModalOf(st.chrome) !== 'aiArchitectModal') {
    return null
  }
  return (
    <AiArchitectModal
      studioClient={client}
      onApplyBlueprint={(result) => {
        if (st.doc?.family === 'orchestration') {
          commitOrchestrationEdit(st, captureDocumentTicket(st), (current) => ({
            ...result.orchestration,
            omwObjectName: current.omwObjectName,
            lifecycle: current.lifecycle,
            sourceFingerprint: current.sourceFingerprint,
            rawSnapshot: current.rawSnapshot,
            ...(current.viewContext !== undefined ? { viewContext: current.viewContext } : {}),
          }))
        }
        dispatchChrome(st, { type: 'APPLY_AI_BLUEPRINT' })
        st.notice = {
          tone: 'success',
          headline: `Applied AI blueprint "${result.orchestration.name}"`,
          detail: result.summary,
        }
        onRender()
      }}
      onClose={() => {
        dispatchChrome(st, { type: 'CLOSE_MODAL' })
        onRender()
      }}
    />
  )
}

function applySaveReplyToStudio(options: {
  readonly st: StudioWorkbenchState
  readonly scope: DraftScope
  readonly currentDoc: WorkbenchDoc
  readonly ticket: WorkbenchAsyncTicket
  readonly submittedSnapshot: Readonly<Record<string, unknown>>
  readonly submittedPatches: readonly WirePatch[]
  readonly result: {
    readonly lifecycle: WorkbenchDoc['server']['lifecycle']
    readonly newFingerprint: string
  }
  readonly onRender: () => void
}): void {
  const { st, scope, currentDoc, ticket, submittedSnapshot, submittedPatches, result, onRender } =
    options
  const nextDoc = applyWorkbenchSaveReply(currentDoc, {
    snapshot: submittedSnapshot,
    fingerprint: result.newFingerprint,
    lifecycle: result.lifecycle,
    submittedPatches,
    baseFingerprint: ticket.baseFingerprint ?? currentDoc.baseFingerprint,
  })
  st.doc = nextDoc
  if (nextDoc.conflict !== undefined) {
    st.notice = {
      tone: 'warning',
      headline: 'Save completed but your local history changed while it was in flight',
      detail:
        'Your local edits were kept against the original baseline; review Diff & Source and reset the draft before saving again.',
    }
    return
  }
  if (nextDoc.editable && nextDoc.patches.length > 0) {
    st.notice = {
      tone: 'warning',
      headline: 'Additional edits were made while Save to Studio was in flight',
      detail:
        'Your newer local edits were kept on top of the saved snapshot; review Diff & Source before saving again.',
    }
    if (st.draftRevision !== null) {
      const tail = ' Your newer local edits remain in this open draft.'
      void casDraft(st, scope, { doc: nextDoc, tail }, onRender)
    }
    return
  }
  void casDraft(st, scope, 'del', onRender)
}

function invalidateSavedUdoCaches(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  udoType: UdoCatalogItem['udoType'],
  server: WorkbenchDoc['server'],
): void {
  const omwId = server.omwObjectName
  st.cache.invalidate(udoKey(udoType, omwId))
  st.cache.invalidate(depsKey(udoType, omwId))
  st.stepInputsCache.invalidate(client, omwId)
  if (server.name !== omwId) {
    st.cache.invalidate(udoKey(udoType, server.name))
    st.stepInputsCache.invalidate(client, server.name)
  }
}

function handleLifecycleWriteApplied(options: {
  readonly st: StudioWorkbenchState
  readonly client: StudioReadClient
  readonly ticket: WorkbenchAsyncTicket
  readonly submittedSnapshot: Readonly<Record<string, unknown>>
  readonly submittedPatches: readonly WirePatch[]
  readonly result: {
    readonly omwObjectName: string
    readonly lifecycle: WorkbenchDoc['server']['lifecycle']
    readonly newFingerprint: string
  }
  readonly action: LifecycleWriteAction
  readonly onRender: () => void
}): void {
  const { st, client, ticket, submittedSnapshot, submittedPatches, result, action, onRender } =
    options
  if (!isDocumentTicketCurrent(st, ticket) || !st.doc) {
    return
  }
  const currentDoc = st.doc
  const desc = findComponentDescriptor(currentDoc.family)
  const scope = buildDraftScopeForUdo(
    st,
    client,
    currentDoc.family,
    currentDoc.server.omwObjectName,
  )
  invalidateDeploymentGraph(st)
  st.cache.invalidate(treeKey(currentDoc.family))
  if (
    action === 'saveAs' ||
    (result.omwObjectName && result.omwObjectName !== currentDoc.server.omwObjectName)
  ) {
    st.cache.invalidate(udoKey(desc.udoType, result.omwObjectName))
    st.cache.invalidate(depsKey(desc.udoType, result.omwObjectName))
  } else {
    invalidateSavedUdoCaches(st, client, desc.udoType, currentDoc.server)
    if (action === 'reserve' || action === 'unreserve' || action === 'publish') {
      void casDraft(st, scope, result, onRender)
      st.doc = applyWorkbenchLifecycleUpdate(currentDoc, {
        lifecycle: result.lifecycle,
        serverFingerprint: result.newFingerprint,
      })
    } else {
      applySaveReplyToStudio({
        st,
        scope,
        currentDoc,
        ticket,
        submittedSnapshot,
        submittedPatches,
        result,
        onRender,
      })
    }
  }
  hydrateExecutionRiskInBackground(
    st,
    client,
    st.doc ?? currentDoc,
    captureDocumentTicket(st),
    onRender,
  )
  syncCatalogFamilyAfterNavigation(st, client, currentDoc.family, onRender)
  onRender()
}

function renderLifecycleOverlay(options: {
  readonly st: StudioWorkbenchState
  readonly doc: WorkbenchDoc | undefined
  readonly client: StudioReadClient
  readonly writeClient: StudioWriteClient
  readonly props: OrchestratorStudioProps
  readonly onRender: () => void
}): RemixNode {
  const { st, doc, client, writeClient, props, onRender } = options
  if (studioModalOf(st.chrome) !== 'lifecycleModal' || !doc) {
    return null
  }
  const usages =
    doc.family === 'orchestration'
      ? traceOrchestrationImpact(viewOrchestrationDraft(doc), props.stacks ?? [])
      : []
  return (
    <LifecycleModal
      initialTab={st.lifecycleTab}
      onDisconnectError={() => {
        if (st.isAlive()) {
          st.notice = {
            tone: 'warning',
            headline: 'Could not disconnect the comparison session',
            detail: 'Sign out of the comparison server in EnterpriseOne.',
          }
          onRender()
        }
      }}
      key={`${doc.family}:${doc.server.omwObjectName || st.newServiceDraftId || ''}:${st.docLoadId}`}
      doc={doc}
      claimTargetId={
        doc.server.omwObjectName === ''
          ? newServiceClaimTargetId(st, client, writeClient.environment)
          : undefined
      }
      onClaimResolved={(verdict) => {
        if (st.currentCatalogItem === NEW_SERVICE) {
          const nextDraftId = verdict === 'confirmed' ? undefined : createNewServiceDraftId()
          st.newServiceDraftId = nextDraftId
          writePersistedNewServiceDraftId(client, writeClient.environment, nextDraftId)
          if (verdict === 'confirmed') {
            st.docLoadId += 1
            st.currentCatalogItem = st.selectedOmwId = st.doc = undefined
            dispatchChrome(st, { type: 'CLOSE_MODAL' })
            st.notice = {
              tone: 'info',
              headline: 'New service confirmed in JD Edwards',
              detail: 'Select the saved service from the catalog to continue editing.',
            }
            invalidateDeploymentGraph(st)
            st.cache.invalidate(treeKey('orchestration'))
            syncCatalogFamilyAfterNavigation(st, client, 'orchestration', onRender)
          } else {
            st.notice = undefined
          }
          onRender()
        }
      }}
      catalogItems={st.cache.get<readonly UdoCatalogItem[]>(treeKey(doc.family))}
      dependencies={st.dependencies}
      usages={usages}
      canvasAttention={studioCanvasAttention(st, client, doc)}
      readClient={client}
      writeClient={writeClient}
      pendingConnectionSecrets={
        doc.family === 'connection' ? activeConnectionSecrets(st) : undefined
      }
      securityState={st.securityState}
      security={st.security}
      targetEnvClients={props.targetEnvClients}
      captureTicket={() => captureDocumentTicket(st)}
      isDocumentTicketCurrent={(ticket) => isDocumentTicketCurrent(st, ticket)}
      onAppliedWrite={(result, action, ticket, submittedSnapshot, submittedPatches) => {
        if (!writeClient.canWriteInEnvironment) {
          return
        }
        if (action === 'save') {
          st.connectionSecrets.clear()
        }
        handleLifecycleWriteApplied({
          st,
          client,
          ticket,
          submittedSnapshot,
          submittedPatches,
          result,
          action,
          onRender,
        })
      }}
      onClose={() => {
        dispatchChrome(st, { type: 'CLOSE_MODAL' })
        onRender()
      }}
    />
  )
}

function renderInspectorFilterField(st: StudioWorkbenchState, onRender: () => void): RemixNode {
  return (
    <TextInput
      id="orch-inspector-filter"
      type="search"
      size="sm"
      leadingIcon="search"
      ariaLabel="Find an option"
      placeholder="Find an option"
      value={st.inspectorFilter}
      onChange={(next) => {
        st.inspectorFilter = next
        onRender()
      }}
      onInputRef={(el) => {
        el.setAttribute('data-inspector-filter', 'true')
      }}
    />
  )
}

function makeComponentSearch(client: StudioReadClient) {
  return async (family: StudioComponentId, q: string) => {
    const all = await client.listComponentTree(family)
    return lifecycle.filterAuthoringPickerItems(all, q)
  }
}

function startWireBindings(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  render: () => void,
  selectedStep?: OrchestrationStepNode,
  readOnly = false,
) {
  syncStepLiveMetadata(st, client, render)
  const searchComponents = makeComponentSearch(catalogReader(st, client, render))
  const fam = selectedStep ? getStepKindSpec(selectedStep.type)?.componentId : undefined
  const cached = fam ? (st.cache.get<readonly UdoCatalogItem[]>(treeKey(fam)) ?? []) : []
  const descriptions = lifecycle.buildComponentDescriptionIndex([...st.dependencies, ...cached])
  return {
    expandedFileIndex: st.expandedFileIndex,
    onExpandedFileChange: (idx: number | undefined) => {
      st.expandedFileIndex = idx
      render()
    },
    endOutputFilter: st.endOutputFilter,
    onEndOutputFilterChange: (f: 'all' | 'returned') => ((st.endOutputFilter = f), render()),
    exampleResponseOpen: st.exampleResponseOpen,
    onToggleExampleResponse: () => ((st.exampleResponseOpen = !st.exampleResponseOpen), render()),
    expandedEndGridKey: st.expandedEndGridKey,
    onExpandedEndGridChange: (k: string | undefined) => ((st.expandedEndGridKey = k), render()),
    scriptRuntimeAvailability: st.scriptRuntimeAvailability,
    stepLiveSync: st.stepLiveSync,
    onRetryStepLiveSync: () => retryStepLiveSync(st, client, render),
    wireMapperDocked: st.viewportWidth >= CATALOG_BREAKPOINT,
    onAddUnmappedInputs: (add: ReturnType<typeof SM.computeUnmappedInputsToAdd>) => {
      const cur = st.doc
      const key = cur?.family === 'orchestration' ? selectedStepKeyOf(cur.selection) : undefined
      if (readOnly || !key || cur?.family !== 'orchestration' || !add.transformations.length) {
        return
      }
      commitOrchestrationEdit(st, captureDocumentTicket(st), (c) => {
        const hit = [...stepNodeKeyMap(c, cur.stepIndex)].find(([, k]) => k === key)?.[0]
        if (hit) {
          const byT = new Map(add.transformations.map((t) => [t.target, t]))
          const kept = hit.transformations.map((t) => byT.get(t.target) ?? t)
          const rest = add.transformations.filter((t) => !kept.some((x) => x.target === t.target))
          Object.assign(hit, { transformations: [...kept, ...rest] })
        }
        return hit ? { ...c, inputs: [...c.inputs, ...add.inputs] } : c
      })
      render()
    },
    onPatchWire: (patches: readonly WirePatch[]) => {
      commitOrchestrationWirePatches(st, captureDocumentTicket(st), patches)
      render()
    },
    environment: client.environment,
    componentDescriptions: descriptions,
    onSearchComponents: searchComponents,
    onSearchSchedules: (q: string) => searchComponents('schedule', q),
    onOpenSchedule: (item: UdoCatalogItem) => drillIntoUdoItem(st, client, item, render),
  }
}

function selectedStepSyncTarget(st: StudioWorkbenchState) {
  const doc = st.doc?.family === 'orchestration' ? st.doc : undefined
  const step = doc ? findStepBySelection(doc, viewOrchestrationDraft(doc)) : undefined
  if (!doc || !step) {
    return undefined
  }
  const objectId = step.udoName?.trim() ?? ''
  const key = { objectId, stepId: step.id, documentRevision: doc.revision }
  return { doc, step, key, keyStr: SM.stepLiveSyncKey(key) }
}

function syncStepLiveMetadata(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  onRender: () => void,
  force = false,
): void {
  const target = selectedStepSyncTarget(st)
  if (!target) {
    st.stepLiveSyncLoad.cancel()
    st.stepLiveSync = undefined
    return
  }
  const { doc, step, key, keyStr } = target
  if (!force && st.stepLiveSync && SM.stepLiveSyncKey(st.stepLiveSync.key) === keyStr) {
    return
  }
  const [seq, ticket] = [st.stepLiveSyncLoad.begin(), captureDocumentTicket(st)]
  st.stepLiveSync = { key, status: 'checking', stepInputs: [], availableOutputs: [] }
  const snap = viewOrchestrationDraft(doc).rawSnapshot
  void SM.loadStepLiveSync(client, step, snap, key).then((next) => {
    const ok = isDocumentTicketCurrent(st, ticket) && st.stepLiveSyncLoad.isCurrent(seq)
    if (ok && selectedStepSyncTarget(st)?.keyStr === keyStr) {
      st.stepLiveSync = next
      onRender()
    }
  })
}

function retryStepLiveSync(st: StudioWorkbenchState, client: StudioReadClient, render: () => void) {
  syncStepLiveMetadata(st, client, render, true)
  render()
}

function inspectorPayload(text: string, draft: OrchestrationDocument) {
  const parsed = parseJsonPayloadObject(text)
  return parsed.ok ? parsed.value : buildSampleContractPayload(draft)
}

function isNarrow(st: StudioWorkbenchState): boolean {
  return st.viewportWidth < INSPECTOR_BREAKPOINT
}

/** Below the inspector breakpoint a side pane is a modal drawer, not a docked column. */
function renderSidePane(
  st: StudioWorkbenchState,
  title: string,
  pane: RemixNode,
  onClose: () => void,
): RemixNode {
  return isNarrow(st) ? (
    <DetailDrawer title={title} onClose={onClose}>
      {pane}
    </DetailDrawer>
  ) : (
    pane
  )
}

/** The inspector drawer is titled with the selected node. */
function inspectorTitle(doc: WorkbenchDoc | undefined): string {
  if (doc?.family !== 'orchestration' || doc.selection.kind === 'none') {
    return 'Inspector'
  }
  const step = findStepBySelection(doc, viewOrchestrationDraft(doc))
  return step?.name ?? (doc.selection.kind === 'start' ? 'Start' : 'End')
}

/** Between the drawer and docked breakpoints the catalog floats over the canvas, so a scrim dims the canvas behind it. */
function renderCatalogPane(catalog: Parameters<typeof renderCatalogSidebar>[0]): RemixNode {
  const { st, onRender } = catalog
  if (st.catalogCollapsed) {
    return null
  }
  const close = () => {
    st.catalogCollapsed = true
    onRender()
  }
  return (
    <>
      {isNarrow(st) ? null : <div role="presentation" mix={[catalogScrim, on('click', close)]} />}
      {renderSidePane(st, 'Catalog', renderCatalogSidebar(catalog), close)}
    </>
  )
}

/** Only the Flow tab of an orchestration has an inspector; a component editor shows Identity in a strip. */
function hasInspector(st: StudioWorkbenchState): boolean {
  return (
    st.chrome.context.activeTab === 'flow' &&
    (st.doc?.family ?? 'orchestration') === 'orchestration'
  )
}

function hasOpenDrawer(st: StudioWorkbenchState): boolean {
  const inspectorOpen = !st.inspectorCollapsed && hasInspector(st)
  return st.wireDiffDrawerOpen || (isNarrow(st) && (!st.catalogCollapsed || inspectorOpen))
}

function renderWireDiffDrawer(st: StudioWorkbenchState, onRender: () => void): RemixNode {
  const { doc } = st
  if (!doc) {
    return null
  }
  const close = () => {
    st.wireDiffDrawerOpen = false
    onRender()
  }
  return (
    <OutgoingWireDiffDrawer
      doc={doc}
      open={st.wireDiffDrawerOpen}
      onClose={close}
      onProceedToSave={() => {
        dispatchChrome(st, { type: 'OPEN_LIFECYCLE_MODAL' })
        close()
      }}
      onOpenDiffAndSource={() => {
        dispatchChrome(st, { type: 'SELECT_TAB', tab: 'diff' })
        close()
      }}
    />
  )
}

function renderInspectorAside(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  doc: WorkbenchDoc | undefined,
  writeClient: StudioWriteClient,
  onRender: () => void,
): RemixNode {
  const canWiden = canWidenInspector(st.viewportWidth, st.catalogCollapsed)
  const shell = {
    securityState: st.securityState,
    security: st.security,
    filterQuery: st.inspectorFilter,
    filterField: renderInspectorFilterField(st, onRender),
    openSections: st.inspectorOpenSections,
    inspectorWide: st.inspectorWide && canWiden,
    inDrawer: isNarrow(st),
    canWidenInspector: canWiden,
    onToggleInspectorWidth: () => {
      st.inspectorWide = !st.inspectorWide
      onRender()
    },
    onToggleSection: (kind: InspectorKind, id: string) => {
      const open = st.inspectorOpenSections[kind]
      const next = open.includes(id) ? open.filter((x) => x !== id) : [...open, id]
      st.inspectorOpenSections = { ...st.inspectorOpenSections, [kind]: next }
      onRender()
    },
    onClearFilter: () => {
      st.inspectorFilter = ''
      onRender()
    },
  }
  let content: RemixNode = shell.filterField
  if (doc) {
    const permissions = documentPermissions({ doc, writeClient, ...shell })
    if (doc.family === 'orchestration') {
      const draft = viewOrchestrationDraft(doc)
      const selectedStep = findStepBySelection(doc, draft)
      const selectedKey = selectedStepKeyOf(doc.selection)
      const readOnly =
        selectedKey !== undefined &&
        readOnlyStepKeys(buildFlowTree(draft.rawSnapshot, doc.stepIndex)).has(selectedKey)
      const editStep = (updater: (step: OrchestrationStepNode) => OrchestrationStepNode): void => {
        if (!readOnly && st.doc?.family === 'orchestration' && selectedKey !== undefined) {
          const result = commitTicketedStepInspectorEdit(
            st.doc,
            captureDocumentTicket(st),
            editContextOf(st),
            selectedKey,
            updater,
          )
          st.doc = result.doc
        }
        onRender()
      }
      content = renderInspector({
        ...shell,
        doc: draft,
        componentId: doc.family,
        selection: doc.selection,
        step: selectedStep,
        readOnly,
        permissions,
        monitorUrl: st.monitorUrl,
        wireMapperOpen: st.wireMapperOpen,
        samplePayload: inspectorPayload(st.payloadText, draft),
        expandedMappingIndex: st.expandedMappingIndex,
        expandedInputIndex: st.expandedInputIndex,
        exampleRequestOpen: st.exampleRequestOpen,
        ...startWireBindings(st, client, onRender, selectedStep, readOnly),
        onClose: () => {
          dispatchCanvasAction(st, { kind: 'select', to: CANVAS_SELECTION_NONE })
          onRender()
        },
        onReserve: () => {
          dispatchChrome(st, { type: 'OPEN_LIFECYCLE_MODAL' })
          onRender()
        },
        onToggleWireMapper: () => {
          st.wireMapperOpen = !st.wireMapperOpen
          onRender()
        },
        onToggleMappingRow: (idx) => {
          st.expandedMappingIndex = idx
          onRender()
        },
        onExpandedInputChange: (idx) => {
          st.expandedInputIndex = idx
          onRender()
        },
        onToggleExampleRequest: () => {
          st.exampleRequestOpen = !st.exampleRequestOpen
          onRender()
        },
        onOpenStepUdo: (step) =>
          openStepReferencedUdo(st, client, step, draft.productCode, onRender),
        onUpdateStep: (updater) => editStep(updater),
        onUpsertTransformation: (index, tr) =>
          editStep((step) => ({
            ...step,
            transformations:
              index === undefined || index < 0 || index >= step.transformations.length
                ? [...step.transformations, tr]
                : step.transformations.map((existing, i) => (i === index ? tr : existing)),
          })),
        onRemoveTransformation: (index) => {
          st.expandedMappingIndex = undefined
          editStep((step) => ({
            ...step,
            transformations: step.transformations.filter((_, i) => i !== index),
          }))
        },
        onUpdateInputs: (fn) => {
          commitOrchestrationEdit(st, captureDocumentTicket(st), (c) => ({
            ...c,
            inputs: fn(c.inputs),
          }))
          onRender()
        },
        onSelectStep: (id) => {
          const key = [...stepNodeKeyMap(draft, doc.stepIndex)].find(([s]) => s.id === id)?.[1]
          if (key) {
            dispatchCanvasAction(st, { kind: 'select', to: selectCanvasStep(key) })
          }
          onRender()
        },
      })
    }
  }
  return (
    <aside
      mix={[inspectorPane, ...(st.loadingItem ? [paneLoadingDim] : [])]}
      aria-label="Step and Orchestration Inspector"
      aria-busy={st.loadingItem ? 'true' : undefined}
    >
      {content}
    </aside>
  )
}

function isCompactChrome(width: number): boolean {
  return width <= 720
}

/** At Classic Page widths the header keeps one row: secondary tools move to More and pane toggles drop their text. */
function isDenseChrome(width: number): boolean {
  return width <= 1200
}

const FOOTPRINT_CHIP_LIMIT = 3
const CHIP_NAME_CHARS = 16
const CATALOG_BREAKPOINT = 1360
const INSPECTOR_BREAKPOINT = 900
const CATALOG_RAIL_WIDTH = 248
const INSPECTOR_WIDE_WIDTH = 640
const MIN_CANVAS_WIDTH = 320

function canWidenInspector(viewportWidth: number, catalogCollapsed: boolean): boolean {
  const catalogInFlow = !catalogCollapsed && viewportWidth >= CATALOG_BREAKPOINT
  return (
    viewportWidth - INSPECTOR_WIDE_WIDTH - (catalogInFlow ? CATALOG_RAIL_WIDTH : 0) >=
    MIN_CANVAS_WIDTH
  )
}

function nextPaneCollapsedForBreakpoint(
  wasWide: boolean,
  isWide: boolean,
  collapsed: boolean,
): boolean {
  if (wasWide && !isWide) {
    return true
  }
  if (!wasWide && isWide) {
    return false
  }
  return collapsed
}

function bindResponsiveInspector(
  signal: AbortSignal,
  getState: () => StudioWorkbenchState | undefined,
  onRender: () => void,
): void {
  if (typeof window === 'undefined') {
    return
  }
  let wasInspectorWide = window.innerWidth >= INSPECTOR_BREAKPOINT
  let wasCatalogWide = window.innerWidth >= CATALOG_BREAKPOINT
  const onResize = () => {
    const st = getState()
    if (!st) {
      return
    }
    const width = window.innerWidth
    const prevCanWiden = canWidenInspector(st.viewportWidth, st.catalogCollapsed)
    const isInspectorWide = width >= INSPECTOR_BREAKPOINT
    const isCatalogWide = width >= CATALOG_BREAKPOINT
    const nextInspector = nextPaneCollapsedForBreakpoint(
      wasInspectorWide,
      isInspectorWide,
      st.inspectorCollapsed,
    )
    const nextCatalog = nextPaneCollapsedForBreakpoint(
      wasCatalogWide,
      isCatalogWide,
      st.catalogCollapsed,
    )
    const compactChanged =
      isCompactChrome(width) !== isCompactChrome(st.viewportWidth) ||
      isDenseChrome(width) !== isDenseChrome(st.viewportWidth)
    st.viewportWidth = width
    const nextCanWiden = canWidenInspector(width, nextCatalog)
    const changed =
      compactChanged ||
      nextInspector !== st.inspectorCollapsed ||
      nextCatalog !== st.catalogCollapsed ||
      nextCanWiden !== prevCanWiden ||
      isInspectorWide !== wasInspectorWide ||
      (st.wireMapperOpen && isCatalogWide !== wasCatalogWide)
    st.inspectorCollapsed = nextInspector
    st.catalogCollapsed = nextCatalog
    wasInspectorWide = isInspectorWide
    wasCatalogWide = isCatalogWide
    if (changed) {
      onRender()
    }
  }
  window.addEventListener('resize', onResize)
  signal.addEventListener('abort', () => window.removeEventListener('resize', onResize), {
    once: true,
  })
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false
  }
  const tag = target.tagName
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable ||
    target.closest('[contenteditable="true"], [contenteditable=""]') !== null
  )
}

function activeEventElement(event: KeyboardEvent): Element | null {
  if (event.target instanceof Element) {
    return event.target
  }
  return typeof document !== 'undefined' ? document.activeElement : null
}

function findSelectedFlowNode(root: ParentNode, selection: CanvasSelection): HTMLElement | null {
  if (selection.kind === 'none') {
    return null
  }
  if (selection.kind === 'start' || selection.kind === 'end') {
    return root.querySelector<HTMLElement>(`[data-flow-node="${selection.kind}"]`)
  }
  for (const el of root.querySelectorAll<HTMLElement>('[data-flow-node="step"]')) {
    if (el.getAttribute('data-flow-node-key') === selection.key) {
      return el
    }
  }
  return null
}

function handleInspectorEscape(
  event: KeyboardEvent,
  st: StudioWorkbenchState,
  root: ParentNode,
  onRender: () => void,
): boolean {
  const activeEl = activeEventElement(event)
  if (
    activeEl?.closest('aside[aria-label="Step and Orchestration Inspector"]') === null ||
    !activeEl
  ) {
    return false
  }
  if (st.inspectorFilter !== '') {
    event.preventDefault()
    st.inspectorFilter = ''
    onRender()
    return true
  }
  if (st.doc?.family === 'orchestration' && st.doc.selection.kind !== 'none') {
    const selectedNode = findSelectedFlowNode(root, st.doc.selection)
    if (selectedNode) {
      event.preventDefault()
      selectedNode.focus()
      return true
    }
  }
  return false
}

function handleStudioEscapeKey(
  event: KeyboardEvent,
  st: StudioWorkbenchState,
  root: ParentNode,
  onRender: () => void,
): void {
  const prev = st.chrome
  dispatchChrome(st, { type: 'ESCAPE' })
  if (prev !== st.chrome) {
    onRender()
    return
  }
  if (handleInspectorEscape(event, st, root, onRender)) {
    return
  }
  if (st.highlightedVariable !== undefined) {
    st.highlightedVariable = undefined
    onRender()
  } else if (st.doc?.family === 'orchestration' && st.doc.selection.kind !== 'none') {
    dispatchCanvasAction(st, { kind: 'select', to: CANVAS_SELECTION_NONE })
    onRender()
  }
}

function handleStudioSlashKey(
  event: KeyboardEvent,
  st: StudioWorkbenchState,
  root: ParentNode,
): boolean {
  if (
    event.key !== '/' ||
    event.defaultPrevented ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    studioModalOf(st.chrome) !== 'idle' ||
    isEditableTarget(activeEventElement(event))
  ) {
    return false
  }
  const filter = root.querySelector<HTMLElement>('[data-inspector-filter="true"]')
  if (filter) {
    event.preventDefault()
    filter.focus()
  }
  return true
}

function resolveNextDocForUndoRedo(
  doc: WorkbenchDoc,
  event: KeyboardEvent,
): WorkbenchDoc | undefined {
  const key = event.key.toLowerCase()
  if (key === 'z' && !event.shiftKey && canUndoWorkbenchDoc(doc)) {
    return undoWorkbenchDoc(doc)
  }
  if (((key === 'z' && event.shiftKey) || key === 'y') && canRedoWorkbenchDoc(doc)) {
    return redoWorkbenchDoc(doc)
  }
  return undefined
}

function handleStudioUndoRedoKey(
  event: KeyboardEvent,
  st: StudioWorkbenchState,
  onRender: () => void,
): void {
  if (isEditableTarget(event.target)) {
    return
  }
  const doc = st.doc
  if (!doc || (!event.metaKey && !event.ctrlKey)) {
    return
  }
  const nextDoc = resolveNextDocForUndoRedo(doc, event)
  if (nextDoc) {
    event.preventDefault()
    st.doc = nextDoc
    onRender()
  }
}

function bindStudioKeyboardShortcuts(
  signal: AbortSignal,
  getState: () => StudioWorkbenchState | undefined,
  getRootEl: () => HTMLElement | undefined,
  isActive: () => boolean,
  onRender: () => void,
): void {
  if (typeof window === 'undefined') {
    return
  }
  const onKeyDown = (event: KeyboardEvent) => {
    const st = getState()
    if (!isActive() || !st) {
      return
    }
    const root: ParentNode = getRootEl() ?? document
    if (event.key === 'Escape') {
      // An open drawer owns Escape; the studio must not also clear the selection behind it.
      if (hasOpenDrawer(st)) {
        return
      }
      handleStudioEscapeKey(event, st, root, onRender)
      return
    }
    if (handleStudioSlashKey(event, st, root)) {
      return
    }
    handleStudioUndoRedoKey(event, st, onRender)
  }
  window.addEventListener('keydown', onKeyDown)
  signal.addEventListener('abort', () => window.removeEventListener('keydown', onKeyDown), {
    once: true,
  })
}

function loadStudioCapabilities(
  st: StudioWorkbenchState,
  sessionId: number,
  e1: EnterpriseOne | undefined,
  onRender: () => void,
): void {
  if (e1 === undefined || e1.client.capabilities === undefined) {
    st.scriptRuntimeAvailability = { status: 'unavailable' }
    return
  }
  st.toolCheckReason = 'Checking server support…'
  st.toolCapabilities = []
  st.scriptRuntimeAvailability = { status: 'loading' }
  const set = (next: ScriptRuntimeAvailability, capabilities: readonly string[] = []) => {
    if (st.isAlive() && st.sessionId === sessionId) {
      st.toolCheckReason =
        next.status === 'known' ? undefined : 'Studio could not check support for this tool.'
      st.toolCapabilities = capabilities
      st.scriptRuntimeAvailability = next
      onRender()
    }
  }
  const client = e1.client
  void Promise.resolve()
    .then(() => client.capabilities?.())
    .then(
      (caps) => set(parseScriptRuntimeAvailability(caps), caps?.capabilities),
      (err: unknown) =>
        set({ status: 'unavailable', reason: err instanceof Error ? err.message : String(err) }),
    )
}

function createConnectionScope(
  loadedClient: StudioReadClient,
  sessionId: number,
  docLoadId: number,
  isAlive: () => boolean,
  liveConnection: () => EnterpriseOne | undefined,
  writePolicy: ConnectionScope['writePolicy'],
  debugSession: ConnectionScope['debugSession'],
  draftCasKv: CasKv | undefined,
): ConnectionScope {
  return {
    loadedClient,
    sessionId,
    docLoadId,
    isAlive,
    liveConnection,
    writePolicy,
    debugSession,
    draftStore: createScopedDraftCasStore(draftCasKv ?? DEFAULT_DRAFT_CAS_KV),
    debugMode: 'local',
    debugBusy: false,
    securityState: 'checking',
    udoLoad: createLatestTracker(),
    catalogLoad: createLatestTracker(),
    catalogCoverage: new Map(),
    riskLoad: createLatestTracker(),
    familySyncLoad: createLatestTracker(),
    navSearchLoad: createLatestTracker(),
    schemaPeekLoad: createLatestTracker(),
    stepLiveSyncLoad: createLatestTracker(),
    schedulerLoad: createLatestTracker(),
    debuggerLoad: createLatestTracker(),
    cache: createResourceCache({ maxEntries: 120, maxPrefetchInFlight: 2 }),
    analysisCache: createOrchestrationAnalysisCache(),
    stepInputsCache: new StepInputsCache(),
    draftRevision: null,
    catalogDraftScopeKeys: new Set(),
    unreadableDrafts: [],
    deploymentGraphGeneration: 1,
    globalSearchMode: false,
    globalSearchIncompleteFamilies: [],
    search: '',
    lifecycleFilter: 'all',
    productFilter: 'all',
    loadingCatalog: false,
    loadingItem: false,
    riskLoading: false,
    liveBusy: false,
    unconfirmedLiveOutcomes: new Map(),
    opsSamplePreview: false,
    items: [],
    navTrail: [],
    dependencies: [],
    payloadText: '{}',
    ruleOverrides: {},
    testCases: [],
  }
}

function preserveUiStateForScope(
  prev: StudioWorkbenchState | undefined,
  props: OrchestratorStudioProps,
): Omit<StudioWorkbenchState, keyof ConnectionScope> {
  const draftUserId = props.enterpriseOne?.user.userId || 'local'
  if (prev !== undefined) {
    return {
      componentId: prev.componentId,
      chrome: transitionStudioChrome(prev.chrome, { type: 'CLOSE_MODAL' }),
      sourceFormat: prev.sourceFormat,
      contractInputMode: prev.contractInputMode,
      narrativeExpanded: prev.narrativeExpanded,
      catalogCollapsed: prev.catalogCollapsed,
      inspectorCollapsed: prev.inspectorCollapsed,
      inspectorWide: prev.inspectorWide,
      viewportWidth: prev.viewportWidth,
      inspectorOpenSections: prev.inspectorOpenSections,
      wireMapperOpen: prev.wireMapperOpen,
      wireDiffDrawerOpen: false,
      inspectorFilter: prev.inspectorFilter,
      showAllTestInputs: prev.showAllTestInputs,
      failedRuns: prev.failedRuns,
      draftUserId,
      connectionSecrets: new Map(),
      connectionSecretsDocLoadId: 0,
      workObserver: props.workObserver,
    }
  }
  const hasWin = typeof window !== 'undefined'
  const viewportWidth = hasWin ? window.innerWidth : 1440
  return {
    componentId: 'orchestration',
    chrome: createStudioChromeState(props.initialTab),
    sourceFormat: 'metadata',
    contractInputMode: 'form',
    narrativeExpanded: false,
    catalogCollapsed: hasWin && viewportWidth < CATALOG_BREAKPOINT,
    inspectorCollapsed: hasWin && viewportWidth < INSPECTOR_BREAKPOINT,
    inspectorWide: false,
    viewportWidth,
    inspectorOpenSections: DEFAULT_INSPECTOR_OPEN_SECTIONS,
    wireMapperOpen: false,
    wireDiffDrawerOpen: false,
    inspectorFilter: '',
    showAllTestInputs: false,
    failedRuns: createOfflineFailedRuns(),
    draftUserId,
    connectionSecrets: new Map(),
    connectionSecretsDocLoadId: 0,
    workObserver: props.workObserver,
  }
}

function replaceConnectionScope(
  prev: StudioWorkbenchState | undefined,
  scope: ConnectionScope,
  props: OrchestratorStudioProps,
): StudioWorkbenchState {
  if (prev !== undefined) {
    prev.udoLoad.cancel()
    prev.catalogLoad.cancel()
    invalidateDeploymentGraph(prev)
    scope.deploymentGraphGeneration = prev.deploymentGraphGeneration
    prev.familySyncLoad.cancel()
    prev.navSearchLoad.cancel()
    prev.schemaPeekLoad.cancel()
    prev.stepLiveSyncLoad.cancel()
    prev.debuggerLoad.cancel()
    prev.stepInputsCache.clear()
  }
  return { ...preserveUiStateForScope(prev, props), ...scope }
}

function resolveStudioWriteClient(
  client: StudioReadClient,
  configured: StudioWriteClient | undefined,
  getOfflineFallback: () => StudioWriteClient,
): StudioWriteClient {
  if (configured !== undefined) {
    return configured
  }
  return client.mode === 'live'
    ? createReadOnlyLiveWriteClient(client.environment)
    : getOfflineFallback()
}

function createReadOnlyLiveWriteClient(environment: string): StudioWriteClient {
  const env = environment.trim() || 'EnterpriseOne'
  const deny = (): Promise<never> =>
    Promise.reject(
      new Error(
        `Studio writes are disabled for ${env}: no live Studio write client is configured.`,
      ),
    )
  return {
    environment: env,
    canWriteInEnvironment: false,
    reserveUdo: deny,
    unreserveUdo: deny,
    saveUdo: deny,
    saveAsUdo: deny,
    requestPublish: deny,
    getNotes: deny,
    updateNote: deny,
    deleteNote: deny,
    exportUdoZip: deny,
    stageImportFile: deny,
    commitStagedImport: deny,
    dispatchWorkflowAction: deny,
  }
}

function syncFocusedOrchestration(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  focusName: string | undefined,
  queueTask: (fn: () => void) => void,
  onRender: () => void,
): void {
  const trimmed = focusName?.trim()
  if (!trimmed) {
    st.appliedFocusOrchestration = undefined
    return
  }
  if (st.appliedFocusOrchestration === trimmed || st.items.length === 0) {
    return
  }
  st.appliedFocusOrchestration = trimmed
  const lower = trimmed.toLowerCase()
  const match = st.items.find(
    (item) =>
      item.name === trimmed ||
      item.omwObjectName === trimmed ||
      item.name.toLowerCase() === lower ||
      item.omwObjectName.toLowerCase() === lower,
  )
  if (match !== undefined && match.omwObjectName !== st.selectedOmwId) {
    queueTask(() => {
      void loadSelectedUdo(st, client, match, onRender)
    })
  } else if (match === undefined) {
    st.search = trimmed
  }
}

function conflictHeadlineFor(reason: NonNullable<WorkbenchDoc['conflict']>['reason']): string {
  switch (reason) {
    case 'draft-baseline-mismatch':
      return 'Local draft was saved against an older EnterpriseOne snapshot'
    case 'draft-structure-unverified':
      return 'Saved local draft cannot be applied safely to the latest server snapshot'
    case 'lifecycle-server-changed':
      return 'Server snapshot changed while your draft was open'
    case 'patch-replay-failed':
      return 'Saved local draft could not be replayed onto the latest server snapshot'
    case 'save-history-diverged':
      return 'Save completed but local history changed during the save'
  }
}

function conflictRequiresExplicitReset(
  reason: NonNullable<WorkbenchDoc['conflict']>['reason'],
): boolean {
  return (
    reason === 'draft-structure-unverified' ||
    reason === 'patch-replay-failed' ||
    reason === 'save-history-diverged'
  )
}

function conflictGuidanceFor(conflict: NonNullable<WorkbenchDoc['conflict']>): string {
  if (conflict.reason === 'draft-structure-unverified') {
    return `${conflict.detail ?? 'Saved local draft could not be verified against the latest server snapshot.'} The saved draft was kept for export or reset and was not applied.`
  }
  if (conflict.reason === 'patch-replay-failed') {
    return `Saved draft baseline ${conflict.baseFingerprint} could not apply onto server snapshot ${conflict.serverFingerprint}${conflict.detail ? ` (${conflict.detail})` : ''}. The saved draft was kept for export or reset.`
  }
  if (conflict.reason === 'save-history-diverged') {
    return `Save completed on the server at snapshot ${conflict.serverFingerprint}, but your local history no longer matched the submitted edits. Your local baseline ${conflict.baseFingerprint} is preserved for review; reset the draft to load the saved server snapshot.`
  }
  return `Draft baseline ${conflict.baseFingerprint} differs from server snapshot ${conflict.serverFingerprint}. Review Diff & Source before saving, or reset to the server snapshot.`
}

function renderBaselineConflictBanner(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  doc: WorkbenchDoc | undefined,
  props: OrchestratorStudioProps,
  onRender: () => void,
): RemixNode {
  if (!doc?.conflict) {
    return null
  }
  const conflict = doc.conflict
  const scope = buildDraftScopeForUdo(st, client, doc.family, doc.server.omwObjectName)
  const guidance = conflictGuidanceFor(conflict)
  const preservedDraft = conflict.preservedDraft
  return (
    <Banner
      tone="warning"
      headline={conflictHeadlineFor(conflict.reason)}
      guidance={guidance}
      action={
        <div mix={headerActions}>
          {preservedDraft !== undefined ? (
            <Button
              size="sm"
              variant="secondary"
              onPress={() => {
                const bundle = buildPreservedDraftBundle(preservedDraft)
                const label = `saved draft for ${bundle.omwObjectName}`
                const detail = 'The saved draft was not applied to the latest server snapshot.'
                void exportBundle(st, props, bundle, label, detail, onRender)
              }}
            >
              Export saved draft
            </Button>
          ) : null}
          {!conflictRequiresExplicitReset(conflict.reason) ? (
            <Button
              size="sm"
              variant="secondary"
              onPress={() => {
                const rebased = rebaseWorkbenchConflict(doc)
                if (st.draftRevision !== null) {
                  void casDraft(st, scope, { doc: rebased }, onRender, () => {
                    st.doc = rebased
                  })
                  return
                }
                st.doc = rebased
                onRender()
              }}
            >
              Keep edits on latest baseline
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            onPress={() => {
              void casDraft(st, scope, 'del', onRender, () => {
                st.connectionSecrets.clear()
                st.doc = resetWorkbenchDraft(st.doc ?? doc)
              })
            }}
          >
            Reset draft to server
          </Button>
        </div>
      }
    />
  )
}

function describeUnreadableDrafts(entries: readonly ScopedDraftCasCorruptEntry[]): string {
  const lines = entries.map((entry) => `${entry.key.split('::').at(-1)}: ${entry.reason}`)
  return `These drafts were not loaded and remain in browser storage. ${lines.join(' ')}`
}

function renderCenterStatusBanners(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  doc: WorkbenchDoc | undefined,
  props: OrchestratorStudioProps,
  onRender: () => void,
): RemixNode {
  return (
    <>
      {st.loadingItem && doc !== undefined ? (
        <div mix={switchingBanner} role="status" aria-live="polite">
          Loading {st.currentCatalogItem?.name ?? 'orchestration'}…
        </div>
      ) : null}
      {[...st.catalogCoverage.values(), st.dependencyCoverage].map((read) =>
        read?.diagnostic ? (
          <Banner
            tone="warning"
            headline="Incomplete coverage — trail stops here"
            guidance={`${read.scope}: ${read.diagnostic}${read.skippedCount ? ` Skipped entries: ${read.skippedCount}.` : ''}`}
          />
        ) : null,
      )}
      {st.error ? (
        <Banner tone="danger" headline="Studio request failed" guidance={st.error} />
      ) : null}
      {renderBaselineConflictBanner(st, client, doc, props, onRender)}
      {[...st.unconfirmedLiveOutcomes.values()].map((entry) => (
        <Banner
          key={entry.scopeKey}
          tone="warning"
          headline={entry.headline}
          guidance={entry.detail}
          action={
            <Button
              size="sm"
              variant="secondary"
              onPress={() => void reconcileUnconfirmedLiveOutcome(st, entry.scopeKey, onRender)}
            >
              Mark reconciled
            </Button>
          }
        />
      ))}
      {st.unreadableDrafts.length > 0 ? (
        <Banner
          tone="warning"
          headline="Some saved local drafts could not be read"
          guidance={describeUnreadableDrafts(st.unreadableDrafts)}
          action={
            <Button
              size="sm"
              variant="ghost"
              onPress={() => {
                st.unreadableDrafts = []
                onRender()
              }}
            >
              Dismiss
            </Button>
          }
        />
      ) : null}
      {st.notice ? (
        <Banner
          tone={st.notice.tone}
          headline={st.notice.headline}
          guidance={st.notice.detail}
          action={
            <Button
              size="sm"
              variant="ghost"
              onPress={() => {
                st.notice = undefined
                onRender()
              }}
            >
              Dismiss
            </Button>
          }
        />
      ) : null}
    </>
  )
}

function renderCenterMainPane(options: {
  readonly st: StudioWorkbenchState
  readonly client: StudioReadClient
  readonly writeClient: StudioWriteClient
  readonly doc: WorkbenchDoc | undefined
  readonly props: OrchestratorStudioProps
  readonly onRender: () => void
}): RemixNode {
  const { st, client, writeClient, doc, props, onRender } = options
  return (
    <main mix={centerPane} aria-busy={st.loadingItem ? 'true' : undefined}>
      {renderCenterStatusBanners(st, client, doc, props, onRender)}
      {doc ? (
        <div
          role="tabpanel"
          id={segmentedPanelId('orch-studio', st.chrome.context.activeTab)}
          aria-labelledby={segmentedTabId('orch-studio', st.chrome.context.activeTab)}
          mix={st.loadingItem ? [centerTabPanel, paneLoadingDim] : centerTabPanel}
        >
          {renderActiveStudioTab({ st, client, writeClient, doc, props, onRender })}
        </div>
      ) : (
        <div mix={emptyCenter}>
          {st.loadingItem
            ? 'Loading UDO definition…'
            : 'Select a UDO from the left catalog to inspect its flow, dependencies, and Stack impact.'}
        </div>
      )}
    </main>
  )
}

function renderLiveRunConfirmBody(
  preflight: ExecutionPreflightDecision,
  isSuite: boolean,
  envLabel: string,
): RemixNode {
  const risk = preflight.riskAssessment
  return (
    <div mix={centerStack}>
      <p mix={mutedTiny}>{risk.riskReason}</p>
      {risk.unresolvedRefs.length > 0 ? (
        <Banner
          tone="warning"
          headline="Unresolved linked UDO dependencies"
          guidance={`Could not verify read-only status for: ${risk.unresolvedRefs.join(', ')}.`}
        />
      ) : null}
      {preflight.warnings.map((warning, idx) => (
        <Banner
          key={`warn-${idx}`}
          tone="warning"
          headline="Deployed EnterpriseOne definition will run"
          guidance={warning}
        />
      ))}
      {isSuite ? (
        <p mix={mutedTiny}>
          {
            'Live tests skip local rule overrides and duplicate inputs. The suite stops if a run fails or EnterpriseOne does not confirm it.'
          }
        </p>
      ) : (
        <p mix={mutedTiny}>
          Verify your input values before executing against <strong>{envLabel}</strong>. Use{' '}
          <strong>Start dry run</strong> to validate inputs without modifying EnterpriseOne.
        </p>
      )}
    </div>
  )
}

function renderLiveRunConfirmModal(options: {
  readonly st: StudioWorkbenchState
  readonly doc: WorkbenchDoc | undefined
  readonly client: StudioReadClient
  readonly enterpriseOne: EnterpriseOne | undefined
  readonly onRender: () => void
}): RemixNode {
  const { st, doc, client, enterpriseOne, onRender } = options
  if (
    studioModalOf(st.chrome) !== 'liveRunConfirmModal' ||
    doc?.family !== 'orchestration' ||
    !enterpriseOne
  ) {
    return null
  }
  const pending = st.pendingLiveAction
  if (!pending) {
    return null
  }
  const original = viewOrchestrationBaseline(doc)
  const isSuite = pending.action === 'suite'
  const envLabel = (enterpriseOne.user.environment || client.environment || 'AIS')
    .trim()
    .toUpperCase()
  const preflight = pending.review.decision
  const verb = pending.action === 'debug' ? 'Debug' : 'Run'
  const title = isSuite
    ? `Run live tests (${st.testCases.length} cases) for "${original.name}" on ${envLabel}?`
    : `${verb} "${original.name}" live on ${envLabel}?`
  const closeModal = () => {
    st.pendingLiveAction = undefined
    dispatchChrome(st, { type: 'CLOSE_MODAL' })
    onRender()
  }
  return (
    <ModalDialog
      title={title}
      subtitle={`Deployed OMW ID: ${original.omwObjectName} · Risk: ${riskPreflightCopy(preflight.riskAssessment.riskLevel).badgeLabel}`}
      onCancel={closeModal}
      footer={
        <>
          <Button size="sm" variant="secondary" onPress={closeModal}>
            Cancel
          </Button>
          <Button
            size="sm"
            variant="danger"
            onPress={() => {
              if (st.pendingLiveAction !== pending) {
                blockLiveRun(st)
                onRender()
                return
              }
              closeModal()
              void executeConfirmedLiveAction(LIVE_HOST, st, pending.action, onRender, pending)
            }}
          >
            {isSuite ? 'Run live tests now' : 'Run live now'}
          </Button>
        </>
      }
    >
      {renderLiveRunConfirmBody(preflight, isSuite, envLabel)}
    </ModalDialog>
  )
}

/** Independent JD Edwards EnterpriseOne Orchestrator Studio Workbench built with Remix 3. */
export function OrchestratorStudio(handle: Handle<OrchestratorStudioProps>) {
  let defaultClient: StudioReadClient | undefined
  let offlineWriteClient: StudioWriteClient | undefined
  let activeDraftCasKv: CasKv | undefined
  let activeSessionId = 0
  let activeState: StudioWorkbenchState | undefined
  let studioRootEl: HTMLElement | undefined
  const liveConnection = () =>
    handle.signal.aborted || handle.props.active === false ? undefined : handle.props.enterpriseOne
  const onRender = () => requestRender(handle)
  handle.queueTask(() => {
    bindResponsiveInspector(handle.signal, () => activeState, onRender)
    bindStudioKeyboardShortcuts(
      handle.signal,
      () => activeState,
      () => studioRootEl,
      () => handle.props.active !== false,
      onRender,
    )
  })

  const getOfflineWriteClient = () => (offlineWriteClient ??= createOfflineStudioWriteClient())
  const ensureClientScope = (
    client: StudioReadClient,
    props: OrchestratorStudioProps,
  ): StudioWorkbenchState => {
    if (activeState?.loadedClient === client && activeDraftCasKv === props.draftCasKv) {
      activeState.draftUserId = props.enterpriseOne?.user.userId || 'local'
      activeState.workObserver = props.workObserver
      return activeState
    }
    activeDraftCasKv = props.draftCasKv
    const sessionId = (activeSessionId += 1)
    const next = replaceConnectionScope(
      activeState,
      createConnectionScope(
        client,
        sessionId,
        (activeState?.docLoadId ?? 0) + 1,
        () => !handle.signal.aborted && activeSessionId === sessionId,
        liveConnection,
        () => handle.props.writePolicy,
        () =>
          client.mode === 'live' && liveConnection() ? handle.props.studioDebugSession : undefined,
        props.draftCasKv,
      ),
      props,
    )
    activeState = next
    const capsSource = props.enterpriseOne
    handle.queueTask(() => {
      if (next.isAlive() && next.sessionId === sessionId) {
        void loadComponentCatalog(next, client, next.componentId, onRender)
        loadStudioCapabilities(next, sessionId, capsSource, onRender)
      }
    })
    return next
  }

  return () => {
    const props = handle.props
    const client = props.studioClient ?? (defaultClient ??= createOfflineStudioClient())
    const writeClient = resolveStudioWriteClient(
      client,
      props.studioWriteClient,
      getOfflineWriteClient,
    )
    const st = ensureClientScope(client, props)
    syncFocusedOrchestration(
      st,
      client,
      props.focusOrchestrationName,
      (fn) => handle.queueTask(fn),
      onRender,
    )
    const doc = st.doc
    syncScheduler(st, props.active !== false, onRender)
    const hideInspectorForTab = !hasInspector(st)
    const inspectorHidden = st.inspectorCollapsed || hideInspectorForTab
    const effectiveInspectorWide =
      st.inspectorWide && canWidenInspector(st.viewportWidth, st.catalogCollapsed)
    const wireDocked =
      st.wireMapperOpen &&
      st.viewportWidth >= CATALOG_BREAKPOINT &&
      doc?.family === 'orchestration' &&
      selectedStepKeyOf(doc.selection) !== undefined
    const catalog = { st, client, writeClient, onRender }
    const gridStyle = resolveWorkbenchGridStyle(
      st.catalogCollapsed,
      inspectorHidden,
      effectiveInspectorWide,
      wireDocked,
    )

    return (
      <section
        mix={[
          orchStudioShell,
          ref((el: HTMLElement) => {
            studioRootEl = el
          }),
        ]}
        aria-label="JDE Orchestrator Studio"
      >
        {renderUnifiedStudioChrome({ st, client, writeClient, doc, props, onRender })}

        <div mix={gridStyle}>
          {renderCatalogPane(catalog)}

          {renderCenterMainPane({ st, client, writeClient, doc, props, onRender })}

          {!hideInspectorForTab && !st.inspectorCollapsed
            ? renderSidePane(
                st,
                inspectorTitle(doc),
                renderInspectorAside(st, client, doc, writeClient, onRender),
                () => {
                  st.inspectorCollapsed = true
                  onRender()
                },
              )
            : null}
        </div>

        {renderLifecycleOverlay({
          st,
          doc,
          client,
          writeClient,
          props,
          onRender,
        })}
        {renderAiArchitectOverlay(st, client, onRender)}
        {renderWireDiffDrawer(st, onRender)}
        {renderLiveRunConfirmModal({
          st,
          doc,
          client,
          enterpriseOne: props.enterpriseOne,
          onRender,
        })}
      </section>
    )
  }
}

function resolveWorkbenchGridStyle(
  catalogCollapsed: boolean,
  inspectorCollapsed: boolean,
  inspectorWide: boolean,
  wireDocked: boolean,
) {
  if (catalogCollapsed && inspectorCollapsed) {
    return workbenchCenterOnly
  }
  if (!inspectorCollapsed && wireDocked) {
    return catalogCollapsed ? workbenchNoCatalogWire : workbenchGridWire
  }
  if (catalogCollapsed) {
    return inspectorWide ? workbenchNoCatalogWide : workbenchNoCatalog
  }
  if (inspectorCollapsed) {
    return workbenchNoInspector
  }
  return inspectorWide ? workbenchGridWide : workbenchGrid
}

const impactStack = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: '10px',
  minWidth: 0,
})
const orchStudioShell = css({
  display: 'flex',
  flexDirection: 'column',
  flex: '1 1 auto',
  minHeight: 0,
  background: color.surface,
  border: `1px solid ${color.border}`,
  borderRadius: '8px',
  overflow: 'hidden',
  minWidth: 0,
  maxWidth: '100%',
})
const studioChromeHeader = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  minWidth: 0,
  background: color.surface,
  borderBottom: `1px solid ${color.border}`,
})
const envModePill = css({
  display: 'inline-flex',
  alignItems: 'center',
  padding: '2px 8px',
  borderRadius: '999px',
  fontSize: typeScale.xs,
  fontWeight: 600,
  whiteSpace: 'nowrap',
  flexShrink: 0,
})
const envModeReadOnly = css({
  background: color.neutralTint,
  color: color.textSecondary,
  border: `1px solid ${color.border}`,
})
const envModeAuthoring = css({
  background: color.brandTint,
  color: color.brandHover,
  border: `1px solid ${color.brand}`,
})
const studioTopBar = css({
  display: 'flex',
  flexWrap: 'nowrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '4px 8px',
  padding: '3px 10px',
  borderBottom: `1px solid ${color.border}`,
  minWidth: 0,
  '@media (max-width: 999px)': {
    flexWrap: 'wrap',
  },
})
const studioTopLeft = css({
  display: 'flex',
  flexWrap: 'nowrap',
  alignItems: 'center',
  gap: '6px',
  flex: '1 1 260px',
  minWidth: 0,
  overflow: 'hidden',
  '@media (max-width: 999px)': {
    flex: '1 1 100%',
  },
  '@media (max-width: 559px)': {
    flexWrap: 'wrap',
    overflow: 'visible',
  },
})
const studioTopRight = css({
  display: 'flex',
  flexWrap: 'nowrap',
  alignItems: 'center',
  gap: '5px',
  flexShrink: 0,
  minWidth: 0,
  '@media (max-width: 999px)': {
    flexWrap: 'wrap',
    flexShrink: 1,
    width: '100%',
  },
})
const docTitleGroup = css({
  display: 'flex',
  flexWrap: 'nowrap',
  alignItems: 'center',
  gap: '7px',
  minWidth: 0,
  overflow: 'hidden',
  '@media (max-width: 559px)': {
    flexWrap: 'wrap',
    overflow: 'visible',
  },
})
const badgeNoShrink = css({
  display: 'inline-flex',
  flexShrink: 0,
})
const monoHeaderId = css({
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
  padding: '1px 6px',
  borderRadius: '4px',
  background: color.surfaceSubtle,
  color: color.textSecondary,
  '@media (max-width: 1500px)': { display: 'none' },
})
const mutedTiny = css({ fontSize: typeScale.xxs, color: color.textSecondary })
const studioSubBar = css({
  display: 'flex',
  flexWrap: 'nowrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '4px 8px',
  padding: '2px 10px',
  background: color.surface,
  minWidth: 0,
  overflowX: 'auto',
  scrollbarWidth: 'none',
  '&::-webkit-scrollbar': { display: 'none' },
  '@media (max-width: 999px)': {
    flexWrap: 'wrap',
    overflowX: 'visible',
  },
  '@media (max-width: 720px)': { gap: '4px' },
})
// Phones scroll these rows sideways; the right-edge fade shows there is more, and the padding lets the last control scroll clear of it.
const narrowScrollCue = {
  flexWrap: 'nowrap',
  overflowX: 'auto',
  maxWidth: '100%',
  paddingRight: '24px',
  scrollbarWidth: 'none',
  maskImage: 'linear-gradient(to right, black calc(100% - 24px), transparent)',
  '& > *': { flexShrink: 0 },
} as const
const subBarTabsWrap = css({
  flexShrink: 0,
  minWidth: 0,
  maxWidth: '100%',
  overflowX: 'auto',
  scrollbarWidth: 'none',
  '&::-webkit-scrollbar': { display: 'none' },
  '@media (max-width: 720px)': { flex: '1 1 0' },
  '@media (max-width: 639px)': narrowScrollCue,
})
const subBarTools = css({
  '@media (max-width: 720px)': { flexWrap: 'nowrap', flexShrink: 0 },
  '@media (max-width: 599px)': { order: 1, flexBasis: '100%' },
  display: 'flex',
  flexWrap: 'nowrap',
  alignItems: 'center',
  gap: '4px',
  padding: '1px 0',
  minWidth: 0,
  maxWidth: '100%',
})
const undoRedoGroup = css({
  '@media (max-width: 720px)': { marginLeft: 'auto', gap: '3px' },
  display: 'inline-flex',
  alignItems: 'center',
  gap: '5px',
  flexShrink: 0,
})
const subDivider = css({
  width: '1px',
  height: '16px',
  background: color.border,
  margin: '0 2px',
})
const subFootprintChip = css({
  appearance: 'none',
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  padding: '2px 7px',
  borderRadius: '999px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
  color: color.textSecondary,
  fontSize: typeScale.xxs,
  fontWeight: 600,
  cursor: 'pointer',
  fontFamily: 'inherit',
  // Chips give way first, so a crowded row shortens a name instead of pushing Undo and Redo out of view.
  minWidth: 0,
  '&:hover': { borderColor: color.brand, color: color.brand },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
// The chips lay out as the toolbar row's own items.
const footprintChipGroup = css({ display: 'contents' })
const subFootprintWrite = css({
  borderColor: color.warning,
  color: color.warning,
})
const monoTiny = css({
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
  color: color.text,
  maxWidth: `${CHIP_NAME_CHARS}ch`,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
})
const monoWhole = css({ maxWidth: 'none' })
const toolbarNoticeBox = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '8px',
  flex: '1 1 0',
  minWidth: 0,
  // Clear of Find a step and the zoom control. Two 14px lines and 1px above and below are all the row
  // can take while the first node still starts within 32% of a 1000×760 window.
  padding: '1px 8px',
  fontSize: typeScale.xs,
  lineHeight: '14px',
  color: color.brand,
})
const toolbarNoticeText = css({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '0 8px',
  minWidth: 0,
  '& > span': { color: color.textSecondary },
})
const toolbarNoticeAction = css({
  flex: '0 0 auto',
  padding: '2px 8px',
  borderColor: color.brand,
  color: color.brand,
})
const subToolBtn = css({
  '@media (max-width: 720px)': { padding: '5px' },
  appearance: 'none',
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  padding: '4px 8px',
  borderRadius: '5px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
  color: color.text,
  fontSize: typeScale.xs,
  fontWeight: 600,
  whiteSpace: 'nowrap',
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:hover': { borderColor: color.brand, color: color.brand, background: color.surface },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
  '&:disabled, &:disabled:hover': {
    borderColor: color.border,
    background: color.surfaceSubtle,
    color: color.textSecondary,
    cursor: 'not-allowed',
  },
})
const workbenchBase = {
  position: 'relative',
  display: 'grid',
  gridTemplateRows: 'minmax(0, 1fr)',
  flex: '1 1 auto',
  minHeight: 0,
  minWidth: 0,
} as const
const workbenchGrid = css({
  ...workbenchBase,
  gridTemplateColumns: '248px minmax(0, 1fr) 400px',
  '@media (max-width: 1359px)': { gridTemplateColumns: 'minmax(0, 1fr) 400px' },
  '@media (max-width: 899px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
})
const workbenchGridWide = css({
  ...workbenchBase,
  gridTemplateColumns: '248px minmax(0, 1fr) 640px',
  '@media (max-width: 1359px)': { gridTemplateColumns: 'minmax(0, 1fr) 640px' },
  '@media (max-width: 899px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
})
const workbenchGridWire = css({
  ...workbenchBase,
  gridTemplateColumns: '248px minmax(0, 1fr) min(820px, calc(100% - 568px))',
  '@media (max-width: 1359px)': { gridTemplateColumns: 'minmax(0, 1fr) 400px' },
  '@media (max-width: 899px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
})
const workbenchNoCatalog = css({
  ...workbenchBase,
  gridTemplateColumns: 'minmax(0, 1fr) 400px',
  '@media (max-width: 899px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
})
const workbenchNoCatalogWide = css({
  ...workbenchBase,
  gridTemplateColumns: 'minmax(0, 1fr) 640px',
  '@media (max-width: 899px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
})
const workbenchNoCatalogWire = css({
  ...workbenchBase,
  gridTemplateColumns: 'minmax(0, 1fr) min(820px, calc(100% - 320px))',
  '@media (max-width: 899px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
})
const workbenchNoInspector = css({
  ...workbenchBase,
  gridTemplateColumns: '248px minmax(0, 1fr)',
  '@media (max-width: 1359px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
})
const workbenchCenterOnly = css({
  ...workbenchBase,
  gridTemplateColumns: 'minmax(0, 1fr)',
})
// Each filter chip is a 24px target (WCAG 2.2 Target Size Minimum).
const facetRow = css({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '3px',
  '& button': { minHeight: '24px' },
})
const breadcrumbBar = css({
  display: 'inline-flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '5px',
  padding: '2px 7px',
  borderRadius: '5px',
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
  fontSize: typeScale.xs,
})
const crumbBackBtn = css({
  appearance: 'none',
  border: 'none',
  background: 'transparent',
  padding: '0 2px',
  color: color.text,
  fontWeight: 600,
  fontSize: typeScale.xs,
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:hover': { color: color.brand },
})
const crumbWrap = css({ display: 'inline-flex', alignItems: 'center', gap: '5px' })
const crumbLink = css({
  appearance: 'none',
  border: 'none',
  background: 'transparent',
  padding: 0,
  color: color.brand,
  fontWeight: 600,
  fontSize: typeScale.xs,
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:hover': { textDecoration: 'underline' },
})
const inlineDrawerStrip = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '6px',
  padding: '7px 10px',
  borderRadius: '7px',
  background: color.surface,
  border: `1px solid ${color.border}`,
})
const sidebar = css({
  display: 'flex',
  flexDirection: 'column',
  background: color.surface,
  borderRight: `1px solid ${color.border}`,
  minWidth: 0,
  minHeight: 0,
  overflow: 'hidden',
  '@media (max-width: 1359px)': {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    width: 'min(264px, 82vw)',
    zIndex: zIndex.drawer,
    boxShadow: elevation.lg,
  },
  '@media (max-width: 899px)': {
    position: 'static',
    width: 'auto',
    borderRight: 'none',
    boxShadow: 'none',
  },
})
const catalogScrim = css({
  display: 'none',
  '@media (min-width: 900px) and (max-width: 1359px)': {
    display: 'block',
    position: 'absolute',
    inset: 0,
    zIndex: zIndex.drawer,
    background: color.scrim,
  },
})
const sidebarTopControls = css({
  display: 'grid',
  gap: '7px',
  padding: '10px',
  borderBottom: `1px solid ${color.border}`,
  flexShrink: 0,
})
const sidebarHeader = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '6px',
})
const railSectionTitle = css({
  fontSize: typeScale.xs,
  fontWeight: 600,
  color: color.textSecondary,
})
const railStatusMeta = css({
  '@media (max-width: 899px)': { order: -1 },
  fontSize: typeScale.xxs,
  color: color.textSecondary,
  whiteSpace: 'nowrap',
})
const familyPickerRow = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '5px',
  minWidth: 0,
})
const catalogFilterGroup = css({
  display: 'grid',
  gap: '4px',
})
const catalogFilterLabel = css({
  fontSize: typeScale.xs,
  fontWeight: 500,
  color: color.textSecondary,
})
const catalogList = css({
  display: 'flex',
  flexDirection: 'column',
  gap: '4px',
  padding: '8px',
  overflowY: 'auto',
  flex: 1,
  minHeight: 0,
  minWidth: 0,
})
const catalogItemBtn = css({
  appearance: 'none',
  flexShrink: 0,
  textAlign: 'left',
  display: 'grid',
  gap: '3px',
  width: '100%',
  minWidth: 0,
  overflow: 'hidden',
  padding: '7px 8px',
  borderRadius: '6px',
  border: '1px solid transparent',
  background: 'transparent',
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:hover': { background: color.surfaceSubtle, borderColor: color.border },
})
const catalogItemActive = css({
  borderColor: color.brand,
  background: color.brandTint,
  '&:hover': { borderColor: color.brand, background: color.brandTint },
})
const catalogItemFooter = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '3px 6px',
  minWidth: 0,
})
const catalogItemName = css({
  fontSize: typeScale.xs,
  fontWeight: 600,
  lineHeight: '15px',
  color: color.text,
  minWidth: 0,
  overflow: 'hidden',
  display: '-webkit-box',
  WebkitBoxOrient: 'vertical',
  WebkitLineClamp: 2,
  overflowWrap: 'anywhere',
})
const catalogBadgeWrap = css({ flexShrink: 0, marginLeft: 'auto' })
const catalogItemId = css({
  flexShrink: 0,
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
  color: color.textSecondary,
})
const catalogItemSub = css({
  fontSize: typeScale.xxs,
  color: color.textSecondary,
  minWidth: 0,
  flex: '1 1 100%',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
})
const mutedSmall = css({ fontSize: typeScale.xs, color: color.textSecondary })
const centerPane = css({
  display: 'flex',
  flexDirection: 'column',
  gap: '10px',
  padding: '12px 16px',
  background: color.surfaceSubtle,
  overflowY: 'auto',
  scrollbarGutter: 'stable',
  minWidth: 0,
  minHeight: 0,
})
const centerStack = css({ display: 'grid', gap: '10px', minWidth: 0, alignContent: 'start' })
// The open tab and the Flow tab pass the pane's spare height down to the canvas, their last child.
// Their rows keep the pane's 10px rhythm: a component's Identity strip, its Reserve banner, its editor.
const fillColumn = {
  display: 'flex',
  flexDirection: 'column',
  flex: '1 0 auto',
  gap: '10px',
  minWidth: 0,
}
const centerTabPanel = css(fillColumn)
const flowStack = css(fillColumn)
const switchingBanner = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  padding: '5px 10px',
  borderRadius: '6px',
  border: `1px solid ${color.brand}`,
  background: color.brandTint,
  color: color.brandHover,
  fontSize: typeScale.xs,
  fontWeight: 600,
})
const paneLoadingDim = css({
  opacity: 0.55,
  pointerEvents: 'none',
  transition: 'opacity 120ms ease',
})
const inspectorPane = css({
  containerType: 'inline-size',
  display: 'grid',
  alignContent: 'start',
  gap: '8px',
  padding: '0 12px 12px',
  background: color.surface,
  borderLeft: `1px solid ${color.border}`,
  overflowY: 'auto',
  // Only tables scroll sideways: a child wider than the pane is clipped, never given a scrollbar.
  overflowX: 'hidden',
  minWidth: 0,
  minHeight: 0,
  // Inside a drawer the drawer body is the only scroller.
  '@media (max-width: 899px)': { borderLeft: 'none', overflow: 'visible' },
})
const docTitle = css({
  margin: 0,
  fontSize: density.bodyFontSize,
  fontWeight: 700,
  color: color.text,
  whiteSpace: 'nowrap',
  flexShrink: 0,
  maxWidth: '32ch',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  '@media (max-width: 720px)': { flexShrink: 1 },
})
const actionMenu = css({
  position: 'absolute',
  top: '100%',
  right: 0,
  zIndex: zIndex.dropdown,
  display: 'grid',
  gap: '4px',
  padding: '6px',
  borderRadius: density.radiusCard,
  background: color.surface,
  boxShadow: elevation.lg,
})
const headerActions = css({
  position: 'relative',
  minWidth: 0,
  maxWidth: '100%',
  display: 'flex',
  flexWrap: 'nowrap',
  alignItems: 'center',
  gap: '5px',
  '@media (max-width: 999px)': {
    flexWrap: 'wrap',
  },
})
const emptyCenter = css({
  padding: '28px',
  borderRadius: '8px',
  border: `1px dashed ${color.borderStrong}`,
  textAlign: 'center',
  color: color.textSecondary,
  fontSize: typeScale.sm,
})
const readOnlyJsonPre = css({
  margin: 0,
  padding: '12px',
  borderRadius: '8px',
  background: color.surface,
  border: `1px solid ${color.border}`,
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
  lineHeight: 1.5,
  overflowX: 'auto',
  maxHeight: '420px',
  color: color.text,
})
