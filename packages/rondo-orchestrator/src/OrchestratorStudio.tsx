import { css, on, type Handle, type RemixNode } from 'remix/component'

import {
  createLatestTracker,
  createResourceCache,
  type EnterpriseOne,
  type LatestTracker,
  type ResourceCache,
} from '@tamesystems/rondo-host'
import { type JdeOutcomeStatus, type StackSpec } from '@tamesystems/rondo-stacks/core'
import {
  Banner,
  Button,
  color,
  elevation,
  font,
  Icon,
  ModalDialog,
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
import { parseComponentDocument, serializeComponentDocument } from './component-codecs.ts'
import {
  ComponentEditorPanel,
  isEditableComponentCodecDocument,
  type EditableComponentCodecDocument,
} from './ComponentEditorPanel.tsx'
import {
  buildOrchestratorGitBundle,
  createDraftHistory,
  deleteScopedDraft,
  hydrateScopedComponentDraft,
  hydrateScopedOrchestrationDraft,
  insertStepAtIndex,
  loadScopedDraft,
  moveStepInDoc,
  preserveDraftAcrossLifecycle,
  pushDraftRevision,
  redoDraft,
  removeOrchestrationInput,
  removeStepFromDoc,
  removeStepTransformation,
  saveScopedComponentDraft,
  saveScopedOrchestrationDraft,
  selectAdjacentStepId,
  undoDraft,
  updateStepInDoc,
  upsertOrchestrationInput,
  upsertStepTransformation,
  type DraftHistory,
  type DraftScope,
  type OrchestratorGitBundle,
  type StepBranchTarget,
} from './draft-workspace.ts'
import {
  createLocalDebugController,
  createOfflineFailedRuns,
  createOfflineSchedulerJobs,
  toggleSchedulerJobStatus,
  type DebugSessionSnapshot,
  type FailedRunRecord,
  type OrchestrationDebugController,
  type SchedulerJobHealth,
} from './debugger-scheduler.ts'
import {
  buildFlowStepTimingsMap,
  captureGoldenTrace,
  type GoldenExecutionTrace,
} from './golden-trace.ts'
import {
  classifyExecutionRisk,
  extractJdeFootprint,
  filterCatalogFaceted,
  resolveExecutionRiskAsync,
  searchAcrossStudioCatalog,
  summarizeOrchestrationNarrative,
  type CatalogLifecycleFilter,
  type ExecutionRiskAssessment,
  type ExecutionRiskLevel,
  type JdeObjectTouchpoint,
} from './explorer.ts'
import { FlowCanvas } from './FlowCanvas.tsx'
import { analyzeFullStackGraph } from './fullstack-graph.ts'
import {
  STEP_KIND_TABLE,
  diffOrchestrationDocuments,
  lintOrchestrationDocument,
  parseOrchestrationMetadata,
  serializeOrchestrationMetadata,
  walkOrchestrationSteps,
  type OrchestrationDocument,
  type OrchestrationStepNode,
  type OrchestrationStepType,
} from './graph-ir.ts'
import {
  buildSampleContractPayload,
  traceOrchestrationImpact,
  validateAndSimulateContract,
  type ContractDryRunResult,
} from './impact.ts'
import { LifecycleModal, type LifecycleWriteAction } from './LifecycleModal.tsx'
import {
  renderDebuggerControlsBar,
  renderExecutiveNarrativeCard,
  renderOperationsTab,
  renderTestSuitesCard,
} from './OperationsAndDebugPanels.tsx'
import {
  renderContractTesterTab,
  renderDependenciesAndImpactTab,
  renderDiffAndSourceTab,
  renderExecutionPathsCard,
  renderStepInspector,
  type ContractInputMode,
  type InspectorTab,
  type JdeSchemaPeekState,
  type SourceViewFormat,
} from './OrchestratorPanels.tsx'
import { createOfflineStudioClient } from './sample-studio.ts'
import {
  analyzeDependencyGraph,
  analyzeOrchestrationGraph,
  diffOrchestrationGraphs,
} from './stately-graph.ts'
import {
  createStudioChromeState,
  studioModalOf,
  transitionStudioChrome,
  type StudioChromeEvent,
  type StudioChromeSnapshot,
  type StudioTab,
} from './studio-chrome-fsm.ts'
import type { StudioReadClient, StudioSingleUdoResponse } from './studio-client.ts'
import { createOfflineStudioWriteClient, type StudioWriteClient } from './studio-write-client.ts'
import {
  buildSanitizedGoldenFixture,
  admitLiveExecution,
  executeLiveOrchestration,
  executionOrigin,
  generateDefaultTestSuite,
  runTestSuiteDryRun,
  runOrchestrationTestSuite,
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

export interface OrchestratorStudioProps {
  /** Whether the Orchestrator view is currently visible (when mounted in a keep-alive container). */
  readonly active?: boolean | undefined
  readonly studioClient?: StudioReadClient | undefined
  readonly studioWriteClient?: StudioWriteClient | undefined
  readonly enterpriseOne?: EnterpriseOne | undefined
  readonly stacks?: readonly StackSpec[] | undefined
  readonly focusOrchestrationName?: string | undefined
  readonly returnStackTitle?: string | undefined
  readonly onReturnToStack?: (() => void) | undefined
  readonly onOpenStack?: ((stackId: string) => void) | undefined
  readonly onCreateStackFromOrchestration?: ((doc: OrchestrationDocument) => void) | undefined
  readonly onExportGitBundle?: ((bundle: OrchestratorGitBundle) => void) | undefined
  readonly onCaptureGoldenFixture?:
    | ((fixture: SanitizedGoldenFixture, file: GoldenFixtureFile) => boolean | GoldenFixtureResult)
    | undefined
}

interface GoldenFixtureFile {
  readonly filename: string
  readonly bytes: Uint8Array
}

interface GoldenFixtureResult {
  readonly ok: boolean
  readonly detail?: string | undefined
}

interface PendingLiveAction {
  readonly action: 'single' | 'suite'
  readonly review: Extract<LiveExecutionAdmission, { status: 'needs-confirmation' }>
}

interface StudioWorkbenchState {
  componentId: StudioComponentId
  globalSearchMode: boolean
  search: string
  lifecycleFilter: CatalogLifecycleFilter
  productFilter: string
  chrome: StudioChromeSnapshot
  sourceFormat: SourceViewFormat
  contractInputMode: ContractInputMode
  narrativeExpanded: boolean
  catalogCollapsed: boolean
  inspectorCollapsed: boolean
  inspectorTab: InspectorTab
  inspectorAdvancedOpen: boolean
  wireMapperOpen: boolean
  expandedMappingIndex?: number | undefined
  highlightedVariable?: string | undefined
  schemaPeek?: JdeSchemaPeekState | undefined
  navTrail: UdoCatalogItem[]
  currentCatalogItem?: UdoCatalogItem | undefined
  loadingCatalog: boolean
  loadingItem: boolean
  loadingDeps: boolean
  udoLoad: LatestTracker
  catalogLoad: LatestTracker
  riskLoad: LatestTracker
  cache: ResourceCache
  error?: string | undefined
  notice?: { readonly tone: Tone; readonly headline: string; readonly detail: string } | undefined
  versionInfo?: StudioVersionInfo | undefined
  security?: UdoActionSecurity | undefined
  monitorUrl?: string | undefined
  statefulUrl?: string | undefined
  workflowUrl?: string | undefined
  items: readonly UdoCatalogItem[]
  selectedOmwId?: string | undefined
  originalDoc?: OrchestrationDocument | undefined
  draftHistory?: DraftHistory<OrchestrationDocument> | undefined
  componentDoc?: EditableComponentCodecDocument | undefined
  componentMetaData?: Record<string, unknown> | undefined
  resolvedDependencyMeta: Map<string, Readonly<Record<string, unknown>>>
  riskAssessment?: ExecutionRiskAssessment | undefined
  riskLoading: boolean
  pendingLiveAction?: PendingLiveAction | undefined
  readonly liveConnection: () => EnterpriseOne | undefined
  lastLiveRun?: SanitizedGoldenFixture | undefined
  dependencies: readonly UdoDependencyRef[]
  selectedStepId?: string | undefined
  payloadText: string
  payloadParseError?: string | undefined
  ruleOverrides: Record<string, boolean>
  dryRun?: ContractDryRunResult | undefined
  goldenTrace?: GoldenExecutionTrace | undefined
  liveResult?:
    | { readonly tone: Tone; readonly summary: string; readonly detail: string }
    | undefined
  liveBusy: boolean
  debugController?: OrchestrationDebugController | undefined
  debugSnapshot?: DebugSessionSnapshot | undefined
  testCases: readonly OrchestrationTestCase[]
  testResults: readonly TestCaseRunResult[]
  schedulerJobs: readonly SchedulerJobHealth[]
  failedRuns: readonly FailedRunRecord[]
  opsSamplePreview: boolean
  showAllTestInputs: boolean
  loadedClient?: StudioReadClient | undefined
  appliedFocusOrchestration?: string | undefined
  draftUserId: string
}

function outcomeTone(status: JdeOutcomeStatus): Tone {
  switch (status) {
    case 'success':
      return 'success'
    case 'unknown':
      return 'warning'
    case 'failure':
      return 'danger'
  }
}

function findStepById(
  steps: readonly OrchestrationStepNode[],
  id: string | undefined,
): OrchestrationStepNode | undefined {
  if (id === undefined) {
    return undefined
  }
  let found: OrchestrationStepNode | undefined
  walkOrchestrationSteps(steps, (step) => {
    if (step.id === id) {
      found = step
    }
  })
  return found
}

function dispatchChrome(st: StudioWorkbenchState, event: StudioChromeEvent): void {
  st.chrome = transitionStudioChrome(st.chrome, event)
}

function commitDraftEdit(st: StudioWorkbenchState, next: OrchestrationDocument): void {
  if (!st.draftHistory) {
    st.draftHistory = createDraftHistory(next)
    return
  }
  st.draftHistory = pushDraftRevision(st.draftHistory, next)
}

function createNewStepNode(stepType: OrchestrationStepType, count: number): OrchestrationStepNode {
  const seq = count + 1
  return {
    id: `draft_step_${seq}_${Date.now().toString(36)}`,
    name: `New ${stepType} Step ${seq}`,
    type: stepType,
    description: 'Added in local Orchestrator Studio draft.',
    transformations: [],
    trueActions: [],
    falseActions: [],
    extra: {},
  }
}

function insertDraftStep(
  st: StudioWorkbenchState,
  stepType: OrchestrationStepType,
  target: StepBranchTarget = { kind: 'root' },
  index?: number,
): void {
  const draft = st.draftHistory?.present
  if (!draft) {
    return
  }
  let count = 0
  walkOrchestrationSteps(draft.steps, () => {
    count += 1
  })
  const nextStep = createNewStepNode(stepType, count)
  commitDraftEdit(st, insertStepAtIndex(draft, nextStep, target, index))
  st.selectedStepId = nextStep.id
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

function fetchDependenciesCached(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  udoType: UdoCatalogItem['udoType'],
  omwObjectName: string,
): Promise<readonly UdoDependencyRef[]> {
  return st.cache.load(depsKey(udoType, omwObjectName), () =>
    client.getDependencies(udoType, omwObjectName),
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

function parseEditableComponentDoc(
  componentId: StudioComponentId,
  metaData: Readonly<Record<string, unknown>>,
  name: string,
): EditableComponentCodecDocument | undefined {
  if (componentId === 'orchestration') {
    return undefined
  }
  const parsed = parseComponentDocument(componentId, metaData, name)
  return isEditableComponentCodecDocument(parsed) ? parsed : undefined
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

function isReadOnlyNonOrchFamily(st: StudioWorkbenchState): boolean {
  return st.componentId !== 'orchestration' && st.componentDoc === undefined
}

function getOutgoingComponentMetaData(
  st: StudioWorkbenchState,
  draft: OrchestrationDocument,
): Record<string, unknown> | undefined {
  if (st.componentId === 'orchestration') {
    return undefined
  }
  if (st.componentDoc !== undefined) {
    return serializeComponentDocument(st.componentDoc)
  }
  return st.componentMetaData ?? { ...draft.rawSnapshot }
}

function resolveEffectiveRiskAssessment(
  st: StudioWorkbenchState,
  doc: OrchestrationDocument,
): ExecutionRiskAssessment {
  const assessment = classifyExecutionRisk(doc, {
    componentId: st.componentId,
    resolvedComponents: st.resolvedDependencyMeta,
  })
  if (st.riskLoading && !assessment.requiresConfirmation) {
    return {
      ...assessment,
      riskProfile: 'mutates-jde',
      riskLevel: 'unknown-unverified',
      requiresConfirmation: true,
      hasUnresolvedDependencies: true,
      riskReason: 'Resolving linked UDO dependencies before execution safety can be verified.',
    }
  }
  return assessment
}

function hydrateExecutionRiskInBackground(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  doc: OrchestrationDocument,
  componentId: StudioComponentId,
  onRender: () => void,
): void {
  const initial = classifyExecutionRisk(doc, {
    componentId,
    resolvedComponents: st.resolvedDependencyMeta,
  })
  st.riskAssessment = initial
  if (componentId !== 'orchestration' || initial.unresolvedRefs.length === 0) {
    st.riskLoad.cancel()
    st.riskLoading = false
    return
  }
  const riskSeq = st.riskLoad.begin()
  st.riskLoading = true
  const cachingClient: StudioReadClient = {
    ...client,
    async getSingleUdo(udoType, omwObjectName) {
      const single = await fetchSingleUdoCached(st, client, udoType, omwObjectName)
      if (st.riskLoad.isCurrent(riskSeq)) {
        st.resolvedDependencyMeta.set(omwObjectName, single.metaData)
      }
      return single
    },
  }
  void resolveExecutionRiskAsync(doc, {
    client: cachingClient,
    componentId,
    initialResolved: st.resolvedDependencyMeta,
  })
    .then((assessment) => {
      if (!st.riskLoad.isCurrent(riskSeq)) {
        return
      }
      st.riskAssessment = assessment
      st.riskLoading = false
      onRender()
    })
    .catch(() => {
      if (st.riskLoad.isCurrent(riskSeq)) {
        st.riskLoading = false
        onRender()
      }
    })
}

function applyLoadedSingleUdo(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  item: UdoCatalogItem,
  single: StudioSingleUdoResponse,
  deps: readonly UdoDependencyRef[],
): void {
  const baseline = parseOrchestrationMetadata(single.metaData, {
    omwObjectName: single.omwObjectName,
    name: single.name,
    description: single.description,
    productCode: single.productCode,
    category: single.category,
    lifecycle: single.lifecycle,
  })
  const scope = buildDraftScopeForUdo(st, client, item.componentId, single.omwObjectName)
  const savedDraft = loadScopedDraft(scope)
  let active = baseline
  if (item.componentId === 'orchestration') {
    st.componentDoc = undefined
    st.componentMetaData = undefined
    if (savedDraft?.kind === 'orchestration') {
      const hydrated = hydrateScopedOrchestrationDraft(savedDraft, baseline)
      active = hydrated
    }
  } else if (savedDraft?.kind === 'component') {
    const hydrated = hydrateScopedComponentDraft(savedDraft, {
      sourceFingerprint: baseline.sourceFingerprint,
      lifecycle: baseline.lifecycle,
      rawSnapshot: baseline.rawSnapshot,
    })
    st.componentMetaData = hydrated.editedMetaData
    st.componentDoc = parseEditableComponentDoc(
      item.componentId,
      hydrated.editedMetaData,
      hydrated.name,
    )
    active = {
      ...baseline,
      name: hydrated.name,
      lifecycle: hydrated.lifecycle,
      rawSnapshot: hydrated.editedMetaData,
    }
  } else {
    st.componentMetaData = { ...baseline.rawSnapshot }
    st.componentDoc = parseEditableComponentDoc(item.componentId, single.metaData, single.name)
  }
  if (st.pendingLiveAction) {
    dispatchChrome(st, { type: 'CLOSE_MODAL' })
    blockLiveRun(st)
  }
  st.originalDoc = baseline
  st.draftHistory = createDraftHistory(active)
  st.dependencies = deps
  st.selectedStepId = item.componentId === 'orchestration' ? active.steps[0]?.id : undefined
  st.payloadText = JSON.stringify(buildSampleContractPayload(active), null, 2)
  st.payloadParseError = undefined
  st.ruleOverrides = {}
  st.lastLiveRun = undefined
  st.pendingLiveAction = undefined
  st.debugController = createLocalDebugController(active)
  st.debugSnapshot = st.debugController.getSnapshot()
  st.testCases = generateDefaultTestSuite(active)
  st.testResults = []
}

function hydrateDependenciesInBackground(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  item: UdoCatalogItem,
  seq: number,
  onRender: () => void,
): void {
  const cachedDeps = st.cache.get<readonly UdoDependencyRef[]>(
    depsKey(item.udoType, item.omwObjectName),
  )
  if (cachedDeps !== undefined) {
    st.dependencies = cachedDeps
    st.loadingDeps = false
    return
  }
  st.loadingDeps = true
  void fetchDependenciesCached(st, client, item.udoType, item.omwObjectName)
    .then((deps) => {
      if (!st.udoLoad.isCurrent(seq)) {
        return
      }
      st.dependencies = deps
      st.loadingDeps = false
      onRender()
    })
    .catch(() => {
      if (st.udoLoad.isCurrent(seq)) {
        st.loadingDeps = false
      }
    })
}

function finishLoadedSingleUdo(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  item: UdoCatalogItem,
  single: StudioSingleUdoResponse,
  seq: number,
  onRender: () => void,
): void {
  const cachedDeps =
    st.cache.get<readonly UdoDependencyRef[]>(depsKey(item.udoType, item.omwObjectName)) ?? []
  applyLoadedSingleUdo(st, client, item, single, cachedDeps)
  st.loadingItem = false
  if (st.originalDoc) {
    hydrateExecutionRiskInBackground(st, client, st.originalDoc, item.componentId, onRender)
  }
  hydrateDependenciesInBackground(st, client, item, seq, onRender)
}

async function loadSelectedUdo(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  item: UdoCatalogItem,
  onRender: () => void,
): Promise<void> {
  const seq = st.udoLoad.begin()
  st.selectedOmwId = item.omwObjectName
  st.currentCatalogItem = item
  st.error = undefined
  st.notice = undefined
  st.liveResult = undefined
  st.dryRun = undefined
  st.highlightedVariable = undefined
  st.schemaPeek = undefined
  const cachedSingle = st.cache.get<StudioSingleUdoResponse>(
    udoKey(item.udoType, item.omwObjectName),
  )
  if (cachedSingle !== undefined) {
    finishLoadedSingleUdo(st, client, item, cachedSingle, seq, onRender)
    onRender()
    return
  }
  st.loadingItem = true
  onRender()
  try {
    const single = await fetchSingleUdoCached(st, client, item.udoType, item.omwObjectName)
    if (!st.udoLoad.isCurrent(seq)) {
      return
    }
    finishLoadedSingleUdo(st, client, item, single, seq, onRender)
  } catch (caught: unknown) {
    if (!st.udoLoad.isCurrent(seq)) {
      return
    }
    st.error = caught instanceof Error ? caught.message : String(caught)
    st.loadingItem = false
  } finally {
    if (st.udoLoad.isCurrent(seq)) {
      st.loadingItem = false
      onRender()
    }
  }
}

function hydrateStudioMetadataInBackground(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  udoType: UdoCatalogItem['udoType'],
  seq: number,
  onRender: () => void,
): void {
  void st.cache
    .load('meta:version', () => client.getStudioVersion())
    .then((versionInfo) => {
      if (st.catalogLoad.isCurrent(seq)) {
        st.versionInfo = versionInfo
        onRender()
      }
    })
    .catch(() => undefined)
  void st.cache
    .load(`meta:security:${udoType}`, () => client.getActionSecurity(udoType))
    .then((security) => {
      if (st.catalogLoad.isCurrent(seq)) {
        st.security = security
        onRender()
      }
    })
    .catch(() => undefined)
  void st.cache
    .load('meta:launchUrls', async () => ({
      monitor: await client.getJasMonitorUrl('monitor').catch(() => undefined),
      stateful: await client.getJasMonitorUrl('stateful').catch(() => undefined),
      workflow: await client.getJasMonitorUrl('workflow').catch(() => undefined),
    }))
    .then((urls) => {
      if (st.catalogLoad.isCurrent(seq)) {
        st.monitorUrl = urls.monitor
        st.statefulUrl = urls.stateful
        st.workflowUrl = urls.workflow
        onRender()
      }
    })
    .catch(() => undefined)
}

async function loadComponentCatalog(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  componentId: StudioComponentId,
  onRender: () => void,
): Promise<void> {
  const seq = st.catalogLoad.begin()
  const desc = findComponentDescriptor(componentId)
  st.componentId = componentId
  st.error = undefined
  hydrateStudioMetadataInBackground(st, client, desc.udoType, seq, onRender)

  const cachedItems = st.globalSearchMode
    ? undefined
    : st.cache.get<readonly UdoCatalogItem[]>(treeKey(componentId))
  if (cachedItems !== undefined) {
    st.items = cachedItems
    st.loadingCatalog = false
    onRender()
    if (cachedItems[0] !== undefined) {
      await loadSelectedUdo(st, client, cachedItems[0], onRender)
    }
    return
  }

  st.loadingCatalog = true
  onRender()
  try {
    const items = st.globalSearchMode
      ? await searchAcrossStudioCatalog(client, st.search)
      : await st.cache.load(treeKey(componentId), () => client.listComponentTree(componentId))
    if (!st.catalogLoad.isCurrent(seq)) {
      return
    }
    st.items = items
    st.loadingCatalog = false
    onRender()
    if (items[0] !== undefined) {
      await loadSelectedUdo(st, client, items[0], onRender)
    } else {
      st.selectedOmwId = undefined
      st.originalDoc = undefined
      st.draftHistory = undefined
      st.componentDoc = undefined
      st.componentMetaData = undefined
      st.riskAssessment = undefined
      st.riskLoading = false
      st.lastLiveRun = undefined
      st.dependencies = []
    }
  } catch (caught: unknown) {
    if (st.catalogLoad.isCurrent(seq)) {
      st.error = caught instanceof Error ? caught.message : String(caught)
    }
  } finally {
    if (st.catalogLoad.isCurrent(seq)) {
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
  const draft = st.draftHistory?.present
  if (!draft) {
    return
  }
  const parsed = parseJsonPayloadObject(st.payloadText)
  if (!parsed.ok) {
    st.payloadParseError = parsed.error
    return
  }
  st.payloadParseError = undefined
  st.dryRun = validateAndSimulateContract(draft, parsed.value, st.ruleOverrides)
  st.goldenTrace = captureGoldenTrace(draft, parsed.value, {
    ruleOverrides: st.ruleOverrides,
  })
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
    st.componentId === 'orchestration' &&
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
  original: OrchestrationDocument,
  draft: OrchestrationDocument,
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
    hasUnsavedDraftEdits: diffOrchestrationDocuments(original, draft).length > 0,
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
  const { originalDoc: doc, loadedClient: client } = st
  const draft = st.draftHistory?.present
  if (!enterpriseOne || !doc || !draft || !client) {
    return undefined
  }
  const target = studioLiveTarget(st, client, doc, draft, enterpriseOne, confirmed)
  const common = { doc, target, resolvedComponents: st.resolvedDependencyMeta }
  if (action === 'suite') {
    return { ...common, cases: st.testCases }
  }
  const parsed = parseJsonPayloadObject(st.payloadText)
  return parsed.ok ? { ...common, payload: parsed.value } : undefined
}

function hasNonEmptyRawResponse(raw: unknown): boolean {
  if (raw === undefined || raw === null) {
    return false
  }
  if (typeof raw === 'string') {
    return raw.trim() !== ''
  }
  if (Array.isArray(raw)) {
    return raw.length > 0
  }
  if (typeof raw === 'object') {
    return Object.keys(raw).length > 0
  }
  return true
}

function downloadGoldenFixtureJson(
  fixture: SanitizedGoldenFixture,
  file: GoldenFixtureFile,
): GoldenFixtureResult {
  const url = URL.createObjectURL(
    new Blob([new Uint8Array(file.bytes)], { type: 'application/json' }),
  )
  const link = document.createElement('a')
  try {
    link.href = url
    link.download = file.filename
    document.body.append(link)
    link.click()
    return {
      ok: true,
      detail: `Started the download of ${file.filename} from the recorded ${fixture.environment} response.`,
    }
  } finally {
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1_000)
  }
}

function exportGoldenFixture(
  fixture: SanitizedGoldenFixture,
  props: OrchestratorStudioProps,
): GoldenFixtureResult {
  const save = props.onCaptureGoldenFixture ?? downloadGoldenFixtureJson
  try {
    const result = save(fixture, {
      filename: `${fixture.omwObjectName.toLowerCase()}.golden-fixture.json`,
      bytes: new TextEncoder().encode(`${JSON.stringify(fixture, null, 2)}\n`),
    })
    return typeof result === 'boolean' ? { ok: result } : result
  } catch {
    return { ok: false }
  }
}

function blockLiveRun(
  st: StudioWorkbenchState,
  detail = 'The reviewed run changed. Review the deployed orchestration, connection and inputs again.',
): void {
  st.notice = { tone: 'danger', headline: 'Live execution blocked by safety preflight', detail }
}

interface StudioDispatch {
  readonly doc: OrchestrationDocument
  readonly st: StudioWorkbenchState
  readonly enterpriseOne: EnterpriseOne
  readonly ticket: LiveExecutionTicket
  readonly isTicketStillValid: () => boolean
}

async function runLiveOrchestrationCall(
  dispatch: StudioDispatch,
  payload: Readonly<Record<string, unknown>>,
): Promise<void> {
  const { st, enterpriseOne, ticket, isTicketStillValid } = dispatch
  const result = await executeLiveOrchestration(enterpriseOne, ticket, payload, {
    isTicketStillValid,
  })
  if (result.status === 'blocked') {
    blockLiveRun(st, result.reason)
    return
  }
  if (st.originalDoc !== dispatch.doc || st.liveConnection() !== enterpriseOne) {
    return
  }
  const { outcome } = result
  if (hasNonEmptyRawResponse(result.response)) {
    st.lastLiveRun = buildSanitizedGoldenFixture({
      doc: dispatch.doc,
      environment: ticket.environment,
      payload,
      rawResponse: result.response,
      riskAssessment: ticket.riskAssessment,
    })
  }
  st.liveResult = {
    tone: outcomeTone(outcome.status),
    summary: `AIS returned ${outcome.status.toUpperCase()} for ${ticket.invokeName}`,
    detail: outcome.message || outcome.rawBody.slice(0, 280),
  }
}

async function runConfirmedLiveSuite(
  dispatch: StudioDispatch,
  cases: readonly OrchestrationTestCase[],
): Promise<void> {
  const { st, doc, enterpriseOne, ticket, isTicketStillValid } = dispatch
  const report = await runOrchestrationTestSuite({
    mode: 'live',
    doc,
    cases,
    enterpriseOne,
    ticket,
    isTicketStillValid,
  })
  if (st.originalDoc !== doc || st.liveConnection() !== enterpriseOne) {
    return
  }
  st.testResults = report.results
  const recorded = report.results.findLast(
    (r) => !r.skipped && !r.blocked && hasNonEmptyRawResponse(r.rawResponse),
  )
  const matchedCase = cases.find((tc) => tc.id === recorded?.caseId)
  if (recorded && matchedCase) {
    st.lastLiveRun = buildSanitizedGoldenFixture({
      doc,
      environment: ticket.environment,
      payload: matchedCase.payload,
      rawResponse: recorded.rawResponse,
      riskAssessment: ticket.riskAssessment,
    })
  }
  if (report.blocked) {
    blockLiveRun(st, report.blockReason)
  } else if (report.haltedOnUncertainOutcome) {
    st.notice = {
      tone: 'warning',
      headline: `EnterpriseOne did not confirm the last run of ${ticket.invokeName}`,
      detail: 'Check the result in EnterpriseOne before running any remaining cases.',
    }
  }
}

async function executeConfirmedLiveAction(
  st: StudioWorkbenchState,
  action: PendingLiveAction['action'],
  onRender: () => void,
  pending?: PendingLiveAction,
): Promise<void> {
  if (st.liveBusy) {
    return
  }
  const enterpriseOne = st.liveConnection()
  const confirmedByOperator = pending !== undefined
  const request = currentLiveRequest(st, action, confirmedByOperator)
  if (!enterpriseOne || !request) {
    blockLiveRun(st)
    onRender()
    return
  }
  st.liveBusy = true
  st.liveResult = undefined
  st.notice = undefined
  onRender()
  try {
    const admission = await admitLiveExecution({ enterpriseOne }, request)
    if (admission.status === 'blocked') {
      blockLiveRun(st, admission.reasons.join(' '))
      return
    }
    const isTicketStillValid = () => {
      const current = currentLiveRequest(st, action, confirmedByOperator)
      return (
        current?.doc === request.doc &&
        st.liveConnection() === enterpriseOne &&
        admission.matches(enterpriseOne, current)
      )
    }
    if (!isTicketStillValid() || (pending && !pending.review.matches(enterpriseOne, request))) {
      blockLiveRun(st)
      return
    }
    if (admission.status !== 'admitted') {
      if (confirmedByOperator) {
        blockLiveRun(st)
        return
      }
      st.pendingLiveAction = { action, review: admission }
      dispatchChrome(st, { type: 'OPEN_LIVE_RUN_CONFIRM' })
      return
    }
    const dispatch = {
      st,
      doc: request.doc,
      enterpriseOne,
      ticket: admission.ticket,
      isTicketStillValid,
    }
    st.lastLiveRun = undefined
    if ('cases' in request) {
      await runConfirmedLiveSuite(dispatch, request.cases)
    } else {
      await runLiveOrchestrationCall(dispatch, request.payload)
    }
  } catch {
    st.notice = {
      tone: 'danger',
      headline: 'Live run unconfirmed',
      detail: 'Check the result in EnterpriseOne before trying again.',
    }
  } finally {
    st.liveBusy = false
    onRender()
  }
}

function requestLiveExecution(
  st: StudioWorkbenchState,
  action: PendingLiveAction['action'],
  onRender: () => void,
): void {
  if (st.pendingLiveAction) {
    return
  }
  if (action === 'single') {
    const parsed = parseJsonPayloadObject(st.payloadText)
    st.payloadParseError = parsed.ok ? undefined : parsed.error
    if (!parsed.ok) {
      onRender()
      return
    }
  }
  void executeConfirmedLiveAction(st, action, onRender)
}

function handleExportGoldenFixture(
  st: StudioWorkbenchState,
  original: OrchestrationDocument,
  props: OrchestratorStudioProps,
  onRender: () => void,
): void {
  const liveRun = st.lastLiveRun
  if (
    liveRun === undefined ||
    liveRun.omwObjectName !== original.omwObjectName ||
    liveRun.orchestration !== original.name
  ) {
    st.notice = {
      tone: 'warning',
      headline: 'No recorded live response to export',
      detail:
        'Run a live test first to record real response evidence before exporting a golden fixture.',
    }
    onRender()
    return
  }
  const result = exportGoldenFixture(liveRun, props)
  if (result?.ok === true) {
    st.notice = {
      tone: 'success',
      headline: `Exported sanitized golden fixture for ${original.name}`,
      detail:
        result.detail ??
        `Recorded from the live ${liveRun.environment} response at ${liveRun.capturedAt}.`,
    }
  } else {
    st.notice = {
      tone: 'warning',
      headline: `Could not export golden fixture for ${original.name}`,
      detail: result?.detail ?? 'Check that your browser allows downloads and try exporting again.',
    }
  }
  onRender()
}

function downloadBundleJson(bundle: OrchestratorGitBundle): void {
  try {
    const bytes = new TextEncoder().encode(JSON.stringify(bundle, null, 2))
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/json' }))
    const link = document.createElement('a')
    link.href = url
    link.download = `${bundle.omwObjectName.toLowerCase()}.git-bundle.json`
    document.body.append(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1_000)
  } catch {
    // Non-DOM or download blocked
  }
}

function deriveGraphUsesDependencies(
  draft: OrchestrationDocument,
  reported: readonly UdoDependencyRef[],
): readonly UdoDependencyRef[] {
  const hasReportedUses = reported.some((d) => d.direction === 'uses')
  if (hasReportedUses) {
    return reported
  }
  const seen = new Set<string>()
  const derived: UdoDependencyRef[] = []
  walkOrchestrationSteps(draft.steps, (step) => {
    const omwId = step.udoName?.trim()
    if (!omwId || seen.has(omwId)) {
      return
    }
    seen.add(omwId)
    derived.push({
      omwObjectName: omwId,
      name: step.name || omwId,
      udoType: step.type === 'Rule' ? 'RULE' : 'SREQ',
      udoSubtype: step.type,
      direction: 'uses',
      lifecycle: 'shared',
    })
  })
  return derived.length > 0 ? [...derived, ...reported] : reported
}

function formatCatalogItemName(name: string): string {
  const display = name.startsWith('JDE_ORCH_') ? name.slice('JDE_ORCH_'.length) : name
  if (display.length <= 24) {
    return display
  }
  return `${display.slice(0, 11)}…${display.slice(-11)}`
}

function renderCatalogItemsList(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  filteredItems: readonly UdoCatalogItem[],
  onRender: () => void,
): RemixNode {
  if (st.loadingCatalog) {
    return <div mix={mutedSmall}>Loading Studio UDO catalog…</div>
  }
  if (filteredItems.length === 0) {
    return <div mix={mutedSmall}>No matching UDO definitions found.</div>
  }
  const draftFlags = new Set<string>()
  for (const item of filteredItems) {
    const scope = buildDraftScopeForUdo(st, client, item.componentId, item.omwObjectName)
    if (loadScopedDraft(scope) !== undefined) {
      draftFlags.add(item.omwObjectName)
    }
  }
  const allUniformShared = filteredItems.every(
    (item) => item.lifecycle === 'shared' && !draftFlags.has(item.omwObjectName),
  )
  return filteredItems.map((item) => {
    const hasDraft = draftFlags.has(item.omwObjectName)
    const showBadge = hasDraft || !allUniformShared || item.lifecycle !== 'shared'
    return (
      <button
        key={item.omwObjectName}
        type="button"
        mix={[
          catalogItemBtn,
          ...(st.selectedOmwId === item.omwObjectName ? [catalogItemActive] : []),
          on('pointerenter', () => {
            prefetchCatalogItem(st, client, item)
          }),
          on('focus', () => {
            prefetchCatalogItem(st, client, item)
          }),
          on('click', () => {
            if (typeof window !== 'undefined' && window.innerWidth < 900) {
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
          <span
            mix={catalogItemSub}
            title={`${item.category ? `${item.category} · ` : ''}${item.omwObjectName}`}
          >
            {item.category ? <span>{item.category} · </span> : null}
            <code mix={monoSmall}>{item.omwObjectName}</code>
          </span>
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
  void client
    .listComponentTree(targetComponentId)
    .then((items) => {
      if (st.componentId === targetComponentId) {
        st.items = items
        onRender()
      }
    })
    .catch(() => {
      // Keep existing catalog items if family refresh fails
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
  const matchedDep = st.dependencies.find(
    (d) => d.name === targetName || d.omwObjectName === targetName,
  )
  if (matchedDep) {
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
      return
    }
  }
  void searchAcrossStudioCatalog(client, targetName).then((found) => {
    const exact =
      found.find((i) => i.name === targetName || i.omwObjectName === targetName) ?? found[0]
    if (exact) {
      drillIntoUdoItem(st, client, exact, onRender)
    } else {
      st.notice = {
        tone: 'info',
        headline: `UDO "${targetName}" not found in loaded catalog`,
        detail: 'Switch to All types or connect to a live JDE Studio server.',
      }
      onRender()
    }
  })
}

async function inspectJdeTouchpoint(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  tp: JdeObjectTouchpoint,
  onRender: () => void,
): Promise<void> {
  dispatchChrome(st, { type: 'SELECT_TAB', tab: 'impact' })
  st.schemaPeek = { objectId: tp.objectId, kind: tp.kind, loading: true }
  onRender()
  try {
    if (tp.kind === 'table' || tp.kind === 'view') {
      const columns = await st.cache.load(`schema:table:${tp.objectId}`, () =>
        client.getTableOrViewSchema(tp.objectId),
      )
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
        error: `${tp.objectId} is a ${tp.kind} touchpoint referenced by: ${tp.sources.join(', ')}.`,
      }
    }
  } catch (caught: unknown) {
    st.schemaPeek = {
      objectId: tp.objectId,
      kind: tp.kind,
      loading: false,
      error: caught instanceof Error ? caught.message : String(caught),
    }
  } finally {
    onRender()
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
        options={[
          { value: 'all', label: `All System Codes (${productCodes.length})` },
          ...productCodes.map((code) => ({ value: code, label: `Sys ${code}` })),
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
          pressed={st.productFilter === code}
          onToggle={() => {
            st.productFilter = code
            onRender()
          }}
        >
          Sys {code}
        </ToggleButton>
      ))}
    </div>
  )
}

function renderCatalogSidebar(options: {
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
          <span mix={railSectionTitle}>UDO CATALOG</span>
          <span mix={railStatusMeta}>
            {client.mode === 'live' ? `Live · ${client.environment}` : 'Sandbox'}
            {shortTools ? ` · ${shortTools}` : ''}
          </span>
        </div>
        <div mix={familyPickerRow}>
          <Select
            id="orch-component-type"
            ariaLabel="UDO Component Family (19)"
            size="sm"
            value={st.componentId}
            options={STUDIO_COMPONENTS.map((c) => ({ value: c.id, label: c.label }))}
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
            All types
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

function renderFlowDebuggerPanel(
  st: StudioWorkbenchState,
  draft: OrchestrationDocument,
  dbg: OrchestrationDebugController,
  dbgSnap: DebugSessionSnapshot,
  onRender: () => void,
): RemixNode {
  if (!st.chrome.context.debuggerOpen && dbgSnap.status !== 'paused') {
    return null
  }
  return renderDebuggerControlsBar({
    snapshot: dbgSnap,
    onStartDebug: () => {
      const parsed = parseJsonPayloadObject(st.payloadText)
      const payload = parsed.ok ? parsed.value : buildSampleContractPayload(draft)
      void dbg.start(payload, st.ruleOverrides).then((next) => {
        st.debugSnapshot = next
        onRender()
      })
    },
    onStepNext: () => {
      void dbg.stepNext().then((next) => {
        st.debugSnapshot = next
        onRender()
      })
    },
    onContinue: () => {
      void dbg.continueToBreakpoint().then((next) => {
        st.debugSnapshot = next
        onRender()
      })
    },
    onStop: () => {
      void dbg.stop().then((next) => {
        st.debugSnapshot = next
        onRender()
      })
    },
  })
}

function renderReadOnlyNonOrchInspection(
  st: StudioWorkbenchState,
  draft: OrchestrationDocument,
): RemixNode {
  const desc = findComponentDescriptor(st.componentId)
  const rawMeta = getOutgoingComponentMetaData(st, draft) ?? draft.rawSnapshot
  return (
    <div mix={centerStack}>
      <Banner
        tone="info"
        headline={`${desc.label} is open in read-only inspection mode`}
        guidance="Visual editing, local draft saves, and Studio writes are disabled for this UDO family to preserve its native EnterpriseOne metadata."
      />
      <pre mix={readOnlyJsonPre}>{JSON.stringify(rawMeta, null, 2)}</pre>
    </div>
  )
}

function renderFlowOrComponentTab(options: {
  readonly st: StudioWorkbenchState
  readonly client: StudioReadClient
  readonly draft: OrchestrationDocument
  readonly props: OrchestratorStudioProps
  readonly onRender: () => void
}): RemixNode {
  const { st, client, draft, props, onRender } = options
  const effectiveDeps = deriveGraphUsesDependencies(draft, st.dependencies)
  const narrative = summarizeOrchestrationNarrative(
    draft,
    effectiveDeps,
    traceOrchestrationImpact(draft, props.stacks ?? []),
    st.componentId,
    st.resolvedDependencyMeta,
  )
  const footprint = extractJdeFootprint(draft, effectiveDeps)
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
  if (st.componentDoc !== undefined) {
    return (
      <div mix={centerStack}>
        {summaryDrawer}
        <ComponentEditorPanel
          key={draft.omwObjectName}
          doc={st.componentDoc}
          studioClient={client}
          onChange={(nextComponent) => {
            st.componentDoc = nextComponent
            const mergedMeta = serializeComponentDocument(nextComponent)
            st.componentMetaData = mergedMeta
            commitDraftEdit(st, {
              ...draft,
              name: nextComponent.name,
              description: nextComponent.description,
              rawSnapshot: mergedMeta,
            })
            onRender()
          }}
        />
      </div>
    )
  }
  if (isReadOnlyNonOrchFamily(st)) {
    return (
      <div mix={centerStack}>
        {summaryDrawer}
        {renderReadOnlyNonOrchInspection(st, draft)}
      </div>
    )
  }
  const analysis = analyzeOrchestrationGraph(draft)
  const tracedIds = st.dryRun ? new Set(st.dryRun.trace.map((t) => t.stepId)) : undefined
  const dbg = st.debugController ?? createLocalDebugController(draft)
  st.debugController = dbg
  const dbgSnap = st.debugSnapshot ?? dbg.getSnapshot()
  return (
    <div mix={centerStack}>
      {summaryDrawer}
      {renderAddStepTray(st, onRender)}
      {renderFlowDebuggerPanel(st, draft, dbg, dbgSnap, onRender)}
      <FlowCanvas
        doc={draft}
        analysis={analysis}
        selectedStepId={st.selectedStepId}
        activeTraceStepIds={tracedIds}
        stepTimings={st.goldenTrace ? buildFlowStepTimingsMap(st.goldenTrace) : undefined}
        highlightedVariable={st.highlightedVariable}
        breakpoints={new Set(dbgSnap.breakpoints)}
        pausedStepId={dbgSnap.status === 'paused' ? dbgSnap.currentStepId : undefined}
        showEditControls={st.chrome.context.editStepsOpen}
        showDebugControls={st.chrome.context.debuggerOpen || dbgSnap.status === 'paused'}
        onSelectStep={(stepId) => {
          st.selectedStepId = stepId
          st.inspectorTab = 'step'
          st.expandedMappingIndex = undefined
          onRender()
        }}
        onSelectVariable={(variableName) => {
          st.highlightedVariable = variableName
          onRender()
        }}
        onClearDryRunTrace={() => {
          st.dryRun = undefined
          st.goldenTrace = undefined
          onRender()
        }}
        onOpenStepUdo={(step) => {
          openStepReferencedUdo(st, client, step, draft.productCode, onRender)
        }}
        onToggleBreakpoint={(stepId) => {
          st.debugSnapshot = dbg.toggleBreakpoint(stepId)
          onRender()
        }}
        onMoveStep={(stepId, dir) => {
          commitDraftEdit(st, moveStepInDoc(draft, stepId, dir))
          onRender()
        }}
        onDeleteStep={(stepId) => {
          commitDraftEdit(st, removeStepFromDoc(draft, stepId))
          if (st.selectedStepId === stepId) {
            st.selectedStepId = undefined
          }
          onRender()
        }}
        onInsertStepAt={(target, index, stepType) => {
          insertDraftStep(st, stepType, target, index)
          onRender()
        }}
        onCommitReorderedDoc={(nextDoc) => {
          commitDraftEdit(st, nextDoc)
          onRender()
        }}
        onAddBranchStep={(ruleStepId, branch, stepType) => {
          insertDraftStep(st, stepType, { kind: 'ruleBranch', ruleStepId, branch })
          onRender()
        }}
      />
    </div>
  )
}

function renderImpactStudioTab(options: {
  readonly st: StudioWorkbenchState
  readonly client: StudioReadClient
  readonly draft: OrchestrationDocument
  readonly props: OrchestratorStudioProps
  readonly onRender: () => void
}): RemixNode {
  const { st, client, draft, props, onRender } = options
  const effectiveDeps = deriveGraphUsesDependencies(draft, st.dependencies)
  const depAnalysis = analyzeDependencyGraph(draft.omwObjectName, draft.name, effectiveDeps)
  const allStacks = props.stacks ?? []
  const usages = traceOrchestrationImpact(draft, allStacks)
  const footprint = extractJdeFootprint(draft, effectiveDeps)
  const usedStackIds = new Set(usages.map((u) => u.stackId))
  const fullStackReports = allStacks
    .filter((stack) => usedStackIds.has(stack.meta.id))
    .map((stack) => analyzeFullStackGraph(stack, [draft]))
  return renderDependenciesAndImpactTab({
    dependencies: effectiveDeps,
    depAnalysis,
    usages,
    footprint,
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
      const desc = matchComponentByUdo(dep.udoType, dep.udoSubtype)
      if (!desc) {
        return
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
          productCode: draft.productCode,
          group: 'Shared',
          lifecycle: dep.lifecycle ?? 'shared',
        },
        onRender,
      )
    },
  })
}

function loadFailedRunIntoDebugger(
  st: StudioWorkbenchState,
  draft: OrchestrationDocument,
  run: FailedRunRecord,
  onRender: () => void,
): void {
  st.payloadText = JSON.stringify(run.payload, null, 2)
  st.payloadParseError = undefined
  dispatchChrome(st, { type: 'DEBUG_FAILED_RUN' })
  st.goldenTrace = captureGoldenTrace(draft, run.payload, {
    failedStepId: run.failedStepId,
  })
  const dbg = createLocalDebugController(draft)
  if (run.failedStepId) {
    dbg.toggleBreakpoint(run.failedStepId)
  }
  st.debugController = dbg
  void dbg.start(run.payload, st.ruleOverrides).then(async (first) => {
    st.debugSnapshot =
      run.failedStepId && first.currentStepId !== run.failedStepId
        ? await dbg.continueToBreakpoint()
        : first
    st.notice = {
      tone: 'warning',
      headline: `Loaded failed run ${run.runId} into Step Debugger`,
      detail: `${run.failedStepName}: ${run.errorMessage}`,
    }
    onRender()
  })
  onRender()
}

function renderOpsStudioTab(options: {
  readonly st: StudioWorkbenchState
  readonly client: StudioReadClient
  readonly draft: OrchestrationDocument
  readonly props: OrchestratorStudioProps
  readonly onRender: () => void
}): RemixNode {
  const { st, client, draft, props, onRender } = options
  const isLive = client.mode === 'live'
  const showingSample = !isLive || st.opsSamplePreview
  const envName = (client.environment || props.enterpriseOne?.user.environment || 'JDV920')
    .trim()
    .toUpperCase()
  const readOnlyEnv =
    isLive && !props.studioWriteClient?.canWriteInEnvironment ? envName : undefined
  return renderOperationsTab({
    jobs: showingSample ? st.schedulerJobs : [],
    failedRuns: showingSample ? st.failedRuns : [],
    isLiveMode: isLive,
    isSampleData: showingSample,
    environmentName: envName,
    readOnlyEnv,
    monitorUrl: st.monitorUrl,
    statefulUrl: st.statefulUrl,
    workflowUrl: st.workflowUrl,
    onLoadSampleOps: () => {
      st.opsSamplePreview = true
      onRender()
    },
    onClearSampleOps: () => {
      st.opsSamplePreview = false
      onRender()
    },
    onToggleJobPause: (jobName) => {
      st.schedulerJobs = toggleSchedulerJobStatus(st.schedulerJobs, jobName)
      onRender()
    },
    onDebugFailedRun: (run) => loadFailedRunIntoDebugger(st, draft, run, onRender),
  })
}

function renderTestStudioTab(options: {
  readonly st: StudioWorkbenchState
  readonly client: StudioReadClient
  readonly draft: OrchestrationDocument
  readonly original: OrchestrationDocument
  readonly analysis: ReturnType<typeof analyzeOrchestrationGraph>
  readonly props: OrchestratorStudioProps
  readonly onRender: () => void
}): RemixNode {
  const { st, client, draft, original, analysis, props, onRender } = options
  const riskAssessment = resolveEffectiveRiskAssessment(st, original)
  const isMutating = riskAssessment.requiresConfirmation
  const envName = (props.enterpriseOne?.user.environment || client.environment || 'AIS')
    .trim()
    .toUpperCase()
  const hasRecordedLiveRun =
    st.lastLiveRun?.omwObjectName === original.omwObjectName &&
    st.lastLiveRun.orchestration === original.name
  const canRunLive =
    props.enterpriseOne !== undefined &&
    client.mode === 'live' &&
    st.componentId === 'orchestration'
  return (
    <div mix={centerStack}>
      {renderContractTesterTab({
        doc: draft,
        analysis,
        payloadText: st.payloadText,
        inputMode: st.contractInputMode,
        parseError: st.payloadParseError,
        ruleOverrides: st.ruleOverrides,
        dryRun: st.dryRun,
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
        onToggleRuleOverride: (stepId, next) => {
          st.ruleOverrides = { ...st.ruleOverrides, [stepId]: next }
          runLocalContractDryRun(st)
          onRender()
        },
        onRunDryRun: () => {
          runLocalContractDryRun(st)
          onRender()
        },
        onRunLive: () => requestLiveExecution(st, 'single', onRender),
      })}
      {renderTestSuitesCard({
        cases: st.testCases,
        results: st.testResults,
        canRunLive,
        liveBusy: st.liveBusy,
        riskAssessment,
        hasRecordedLiveRun,
        onRunDrySuite: () => {
          st.testResults = runTestSuiteDryRun(draft, st.testCases)
          onRender()
        },
        onRunLiveSuite: () => requestLiveExecution(st, 'suite', onRender),
        onCaptureGolden: () => {
          handleExportGoldenFixture(st, original, props, onRender)
        },
      })}
      {renderExecutionPathsCard(analysis)}
    </div>
  )
}

function renderActiveStudioTab(options: {
  readonly st: StudioWorkbenchState
  readonly client: StudioReadClient
  readonly draft: OrchestrationDocument
  readonly original: OrchestrationDocument
  readonly props: OrchestratorStudioProps
  readonly onRender: () => void
}): RemixNode {
  const { st, client, draft, original, props, onRender } = options
  const activeTab = st.chrome.context.activeTab
  if (activeTab === 'flow') {
    return renderFlowOrComponentTab({ st, client, draft, props, onRender })
  }
  if (activeTab === 'ops') {
    return renderOpsStudioTab({ st, client, draft, props, onRender })
  }
  const analysis = analyzeOrchestrationGraph(draft)
  if (activeTab === 'impact') {
    return renderImpactStudioTab({ st, client, draft, props, onRender })
  }
  if (activeTab === 'test') {
    return renderTestStudioTab({ st, client, draft, original, analysis, props, onRender })
  }
  return renderDiffAndSourceTab({
    doc: draft,
    analysis,
    diffs: diffOrchestrationDocuments(original, draft),
    graphDiff: diffOrchestrationGraphs(original, draft),
    lintIssues: lintOrchestrationDocument(
      draft,
      deriveGraphUsesDependencies(draft, st.dependencies),
    ),
    sourceFormat: st.sourceFormat,
    metadataOverride: getOutgoingComponentMetaData(st, draft),
    onChangeSourceFormat: (fmt) => {
      st.sourceFormat = fmt
      onRender()
    },
    onJumpToStepPath: (path) => {
      const m = /^steps\[(\d+)\]/.exec(path)
      const stepIndex = m ? Number(m[1]) : -1
      const targetStep = stepIndex >= 0 ? draft.steps[stepIndex] : undefined
      if (targetStep) {
        st.selectedStepId = targetStep.id
        st.inspectorTab = 'step'
      }
      dispatchChrome(st, { type: 'SELECT_TAB', tab: 'flow' })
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
  readonly alert?: boolean | undefined
}

function formatImpactCount(depCount: number, usagesCount: number): string | undefined {
  if (usagesCount > 0) {
    return `${depCount}·${usagesCount}S`
  }
  return depCount > 0 ? String(depCount) : undefined
}

function formatDiffTabBadge(diffsCount: number, lintCount: number): string | undefined {
  if (diffsCount > 0) {
    return String(diffsCount)
  }
  return lintCount > 0 ? `${lintCount} lint` : undefined
}

function buildTabLabels(
  st: StudioWorkbenchState,
  draft: OrchestrationDocument,
  original: OrchestrationDocument,
  stacks: readonly StackSpec[],
): readonly TabDescriptor[] {
  const effectiveDeps = deriveGraphUsesDependencies(draft, st.dependencies)
  const usagesCount = traceOrchestrationImpact(draft, stacks).length
  const diffsCount = diffOrchestrationDocuments(original, draft).length
  const lintCount = lintOrchestrationDocument(draft, effectiveDeps).length
  const impactCount = formatImpactCount(effectiveDeps.length, usagesCount)
  const diffBadge = formatDiffTabBadge(diffsCount, lintCount)
  const isComponentDoc = st.componentId !== 'orchestration' || st.componentDoc !== undefined
  return [
    { id: 'flow', label: isComponentDoc ? 'Editor' : 'Flow' },
    { id: 'impact', label: 'Impact', count: impactCount },
    { id: 'test', label: 'Test' },
    {
      id: 'diff',
      label: 'Diff & Source',
      count: diffBadge,
    },
    { id: 'ops', label: 'Ops' },
  ]
}

function resyncDerivedComponentDoc(st: StudioWorkbenchState): void {
  const present = st.draftHistory?.present
  if (st.componentId === 'orchestration' || present === undefined) {
    st.componentDoc = undefined
    st.componentMetaData = undefined
    return
  }
  st.componentMetaData = { ...present.rawSnapshot }
  st.componentDoc = parseEditableComponentDoc(st.componentId, present.rawSnapshot, present.name)
}

function renderUndoRedoButtons(
  st: StudioWorkbenchState,
  history: DraftHistory<OrchestrationDocument>,
  onRender: () => void,
): RemixNode {
  return (
    <>
      <button
        type="button"
        disabled={history.past.length === 0}
        title={history.past.length === 0 ? 'Nothing to undo' : 'Undo last local draft change'}
        mix={[
          subToolBtn,
          on('click', () => {
            st.draftHistory = undoDraft(history)
            resyncDerivedComponentDoc(st)
            onRender()
          }),
        ]}
      >
        <Icon name="undo" size={12} />
        Undo
      </button>
      <button
        type="button"
        disabled={history.future.length === 0}
        title={history.future.length === 0 ? 'Nothing to redo' : 'Redo local draft change'}
        mix={[
          subToolBtn,
          on('click', () => {
            st.draftHistory = redoDraft(history)
            resyncDerivedComponentDoc(st)
            onRender()
          }),
        ]}
      >
        <Icon name="redo" size={12} />
        Redo
      </button>
    </>
  )
}

function renderDocumentActions(options: {
  readonly st: StudioWorkbenchState
  readonly client: StudioReadClient
  readonly history: DraftHistory<OrchestrationDocument>
  readonly original: OrchestrationDocument
  readonly props: OrchestratorStudioProps
  readonly onRender: () => void
}): RemixNode {
  const { st, client, history, original, props, onRender } = options
  const draft = history.present
  const diffs = diffOrchestrationDocuments(original, draft)
  const readOnlyFamily = isReadOnlyNonOrchFamily(st)
  const scope = buildDraftScopeForUdo(st, client, st.componentId, original.omwObjectName)
  return (
    <div mix={headerActions}>
      {diffs.length > 0 && !readOnlyFamily ? (
        <>
          <StatusBadge tone="warning" icon="alert" label={`${diffs.length} Local Change(s)`} />
          <Button
            size="sm"
            variant="secondary"
            onPress={() => {
              if (st.componentId === 'orchestration') {
                saveScopedOrchestrationDraft(scope, draft)
              } else {
                const editedMetaData = getOutgoingComponentMetaData(st, draft) ?? draft.rawSnapshot
                saveScopedComponentDraft({
                  scope,
                  name: draft.name,
                  rawSnapshot: original.rawSnapshot,
                  editedMetaData,
                  sourceFingerprint: original.sourceFingerprint,
                  lifecycle: draft.lifecycle,
                })
              }
              st.notice = {
                tone: 'success',
                headline: `Saved local draft for ${draft.name}`,
                detail: 'Stored in scoped browser workspace storage without modifying JD Edwards.',
              }
              onRender()
            }}
          >
            Save Draft
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onPress={() => {
              deleteScopedDraft(scope)
              st.draftHistory = createDraftHistory(original)
              resyncDerivedComponentDoc(st)
              st.notice = undefined
              onRender()
            }}
          >
            Reset Draft
          </Button>
        </>
      ) : null}
      <Button
        size="sm"
        variant="secondary"
        onPress={() => {
          dispatchChrome(st, { type: 'OPEN_LIFECYCLE_MODAL' })
          onRender()
        }}
      >
        Lifecycle & OMW
      </Button>
      <Button
        size="sm"
        variant="secondary"
        onPress={() => {
          const bundle = buildOrchestratorGitBundle(draft, original, st.dependencies)
          if (props.onExportGitBundle) {
            props.onExportGitBundle(bundle)
          } else {
            downloadBundleJson(bundle)
          }
          st.notice = {
            tone: 'info',
            headline: `Exported Git review bundle (${Object.keys(bundle.files).length} files)`,
            detail: `Includes lossless metadata, Mermaid flowchart, XState v6 JSON, dependencies, and lint report.`,
          }
          onRender()
        }}
      >
        <Icon name="download" size={14} />
        Export Git Bundle
      </Button>
      {props.onReturnToStack && props.returnStackTitle ? (
        <Button size="sm" variant="secondary" onPress={props.onReturnToStack}>
          <Icon name="arrowLeft" size={14} />
          {`Back to ${props.returnStackTitle}`}
        </Button>
      ) : null}
      {props.onCreateStackFromOrchestration &&
      st.componentId === 'orchestration' &&
      st.componentDoc === undefined ? (
        <Button
          size="sm"
          variant="primary"
          onPress={() => props.onCreateStackFromOrchestration?.(draft)}
        >
          <Icon name="plus" size={14} />
          Create Stack App
        </Button>
      ) : null}
    </div>
  )
}

function touchpointVerbShort(access: JdeObjectTouchpoint['access']): string {
  if (access === 'write') {
    return 'Writes'
  }
  return access === 'external' ? 'Calls' : 'Reads'
}

function riskChipSpec(level: ExecutionRiskLevel) {
  if (level === 'mutates-jde') {
    return { tone: 'warning' as const, icon: 'alert' as const, label: 'Mutates JDE' }
  }
  if (level === 'external-io') {
    return { tone: 'danger' as const, icon: 'external' as const, label: 'External I/O' }
  }
  if (level === 'unknown-unverified') {
    return { tone: 'warning' as const, icon: 'alert' as const, label: 'Unverified Risk' }
  }
  return { tone: 'success' as const, icon: 'checkCircle' as const, label: 'Read-Only' }
}

type SubDividerMode = 'always' | 'wide-only' | 'none'

function resolveSubDividerMode(hasAlwaysVisible: boolean, hasChips: boolean): SubDividerMode {
  if (hasAlwaysVisible) {
    return 'always'
  }
  return hasChips ? 'wide-only' : 'none'
}

function renderSubDivider(mode: SubDividerMode): RemixNode {
  if (mode === 'always') {
    return <span mix={subDivider} aria-hidden="true" />
  }
  if (mode === 'wide-only') {
    return <span mix={[subDivider, subDividerWideOnly]} aria-hidden="true" />
  }
  return null
}

function renderFlowAuthoringTools(
  st: StudioWorkbenchState,
  leadingDivider: SubDividerMode,
  onRender: () => void,
): RemixNode {
  if (st.componentId !== 'orchestration' || st.componentDoc !== undefined) {
    return null
  }
  const { debuggerOpen, editStepsOpen, addStepOpen } = st.chrome.context
  const aiOpen = studioModalOf(st.chrome) === 'aiArchitectModal'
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
        AI Architect
      </ToggleButton>
      <ToggleButton
        variant="toolbar"
        size="sm"
        icon="plus"
        pressed={addStepOpen}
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

function renderFlowContextTools(options: {
  readonly st: StudioWorkbenchState
  readonly client: StudioReadClient
  readonly history: DraftHistory<OrchestrationDocument>
  readonly draft: OrchestrationDocument
  readonly props: OrchestratorStudioProps
  readonly onRender: () => void
}): RemixNode {
  const { st, client, history, draft, props, onRender } = options
  if (st.chrome.context.activeTab !== 'flow') {
    return null
  }
  const undoRedo = renderUndoRedoButtons(st, history, onRender)
  const footprint = extractJdeFootprint(draft, st.dependencies)
  const narrative = summarizeOrchestrationNarrative(
    draft,
    st.dependencies,
    traceOrchestrationImpact(draft, props.stacks ?? []),
    st.componentDoc?.kind,
  )
  const showWalkthrough = narrative.plainSteps.length > 0
  const showAuthoringTools = st.componentId === 'orchestration' && st.componentDoc === undefined
  const hasChips = footprint.length > 0
  const authoringDivider = resolveSubDividerMode(showWalkthrough, hasChips)
  const undoRedoDivider = resolveSubDividerMode(showWalkthrough || showAuthoringTools, hasChips)
  return (
    <div mix={subBarTools}>
      {footprint.slice(0, 4).map((tp) => (
        <button
          key={`${tp.kind}:${tp.objectId}`}
          type="button"
          title={`Inspect ${tp.objectId} schema & impact`}
          mix={[
            subFootprintChip,
            ...(tp.access === 'write' ? [subFootprintWrite] : []),
            on('click', () => void inspectJdeTouchpoint(st, client, tp, onRender)),
          ]}
        >
          <span>{touchpointVerbShort(tp.access)}</span>
          <code mix={monoTiny}>{tp.objectId}</code>
        </button>
      ))}
      {showWalkthrough ? (
        <ToggleButton
          variant="toolbar"
          size="sm"
          pressed={st.narrativeExpanded}
          onToggle={(next) => {
            st.narrativeExpanded = next
            onRender()
          }}
        >
          {st.narrativeExpanded
            ? 'Hide walkthrough'
            : `Walkthrough (${narrative.plainSteps.length})`}
        </ToggleButton>
      ) : null}
      {renderFlowAuthoringTools(st, authoringDivider, onRender)}
      <span mix={undoRedoGroup}>
        {renderSubDivider(undoRedoDivider)}
        {undoRedo}
      </span>
    </div>
  )
}

function renderStudioTitleMeta(
  st: StudioWorkbenchState,
  draft: OrchestrationDocument | undefined,
): RemixNode {
  if (!draft) {
    return <span mix={mutedSmall}>Select a UDO from the catalog</span>
  }
  const assessment = resolveEffectiveRiskAssessment(st, draft)
  const risk = riskChipSpec(assessment.riskLevel)
  return (
    <div mix={docTitleGroup}>
      <h2 mix={docTitle} title={draft.description || draft.name}>
        {draft.name}
      </h2>
      <code mix={monoHeaderId}>{draft.omwObjectName}</code>
      <span mix={badgeNoShrink}>
        <StatusBadge tone={risk.tone} icon={risk.icon} label={risk.label} />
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
  readonly onToggle: () => void
}): RemixNode {
  const label = options.collapsed ? options.showLabel : options.hideLabel
  return (
    <Button
      variant={options.collapsed ? 'ghost' : 'secondary'}
      size="sm"
      title={label}
      ariaLabel={label}
      ariaExpanded={!options.collapsed}
      ariaControls={options.controlsId}
      onPress={options.onToggle}
    >
      {options.iconName ? <Icon name={options.iconName} size={13} /> : null}
      <span mix={paneToggleLabel}>{label}</span>
    </Button>
  )
}

function renderEnvironmentModePill(
  client: StudioReadClient,
  writeClient: StudioWriteClient,
  hostEnvironment: string | undefined,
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
        title="Offline Sandbox catalog — local drafting and dry-run simulation only."
      >
        Offline Sandbox
      </span>
    )
  }
  const env = (client.environment || writeClient.environment || 'JDV920').trim().toUpperCase()
  const canAuthor = writeClient.canWriteInEnvironment
  return (
    <span
      data-env-mode={canAuthor ? 'authoring' : 'read-only'}
      mix={[envModePill, canAuthor ? envModeAuthoring : envModeReadOnly]}
      title={
        canAuthor
          ? `${env} allows guarded local drafting and DV write operations.`
          : `${env} server is read-only; edits stay local in your browser workspace.`
      }
    >
      {canAuthor ? `Authoring ${env}` : `Local draft · ${env} read-only`}
    </span>
  )
}

function renderUnifiedStudioChrome(options: {
  readonly st: StudioWorkbenchState
  readonly client: StudioReadClient
  readonly writeClient: StudioWriteClient
  readonly history: DraftHistory<OrchestrationDocument> | undefined
  readonly original: OrchestrationDocument | undefined
  readonly props: OrchestratorStudioProps
  readonly onRender: () => void
}): RemixNode {
  const { st, client, writeClient, history, original, props, onRender } = options
  const draft = history?.present
  const stacks = props.stacks ?? []
  const hasDoc = history !== undefined && draft !== undefined && original !== undefined
  const tabs = hasDoc ? buildTabLabels(st, draft, original, stacks) : []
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
            onToggle: () => {
              st.catalogCollapsed = !st.catalogCollapsed
              onRender()
            },
          })}
          {st.navTrail.length > 0 && draft ? renderBreadcrumbTrail(st, client, onRender) : null}
          {renderStudioTitleMeta(st, draft)}
          {renderEnvironmentModePill(client, writeClient, props.enterpriseOne?.user.environment)}
        </div>
        <div mix={studioTopRight}>
          {hasDoc
            ? renderDocumentActions({ st, client, history, original, props, onRender })
            : null}
          {st.chrome.context.activeTab === 'flow'
            ? renderPaneToggleButton({
                collapsed: st.inspectorCollapsed,
                showLabel: 'Show Inspector',
                hideLabel: 'Hide Inspector',
                iconName: 'panelRight',
                onToggle: () => {
                  st.inspectorCollapsed = !st.inspectorCollapsed
                  onRender()
                },
              })
            : null}
        </div>
      </div>

      {hasDoc ? (
        <div mix={studioSubBar}>
          <div mix={subBarTabsWrap}>{renderStudioTabStrip(st, tabs, onRender)}</div>
          {renderFlowContextTools({ st, client, history, draft, props, onRender })}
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
        commitDraftEdit(st, result.orchestration)
        st.selectedStepId = result.orchestration.steps[0]?.id
        st.componentDoc = undefined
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

function applyLifecycleMetadataToHistory(
  history: DraftHistory<OrchestrationDocument> | undefined,
  lifecycle: OrchestrationDocument['lifecycle'],
  sourceFingerprint: string,
): DraftHistory<OrchestrationDocument> | undefined {
  if (!history) {
    return undefined
  }
  const patchDoc = (doc: OrchestrationDocument): OrchestrationDocument => ({
    ...doc,
    lifecycle,
    sourceFingerprint,
  })
  return {
    past: history.past.map(patchDoc),
    present: patchDoc(history.present),
    future: history.future.map(patchDoc),
  }
}

function handleLifecycleWriteApplied(options: {
  readonly st: StudioWorkbenchState
  readonly client: StudioReadClient
  readonly draft: OrchestrationDocument
  readonly original: OrchestrationDocument
  readonly desc: ReturnType<typeof findComponentDescriptor>
  readonly result: {
    readonly omwObjectName: string
    readonly lifecycle: OrchestrationDocument['lifecycle']
    readonly newFingerprint: string
  }
  readonly action: LifecycleWriteAction
  readonly onRender: () => void
}): void {
  const { st, client, draft, original, desc, result, action, onRender } = options
  const scope = buildDraftScopeForUdo(st, client, st.componentId, original.omwObjectName)
  st.cache.invalidate(treeKey(st.componentId))
  if (
    action === 'saveAs' ||
    (result.omwObjectName && result.omwObjectName !== original.omwObjectName)
  ) {
    syncCatalogFamilyAfterNavigation(st, client, st.componentId, onRender)
    onRender()
    return
  }
  st.cache.invalidate(udoKey(desc.udoType, original.omwObjectName))
  st.cache.invalidate(depsKey(desc.udoType, original.omwObjectName))
  if (action === 'reserve' || action === 'unreserve' || action === 'publish') {
    preserveDraftAcrossLifecycle(scope, {
      lifecycle: result.lifecycle,
      serverSourceFingerprint: result.newFingerprint,
    })
    st.originalDoc = {
      ...original,
      lifecycle: result.lifecycle,
      sourceFingerprint: result.newFingerprint,
    }
    st.draftHistory = applyLifecycleMetadataToHistory(
      st.draftHistory,
      result.lifecycle,
      result.newFingerprint,
    )
    syncCatalogFamilyAfterNavigation(st, client, st.componentId, onRender)
    onRender()
    return
  }
  deleteScopedDraft(scope)
  const savedMeta =
    st.componentId === 'orchestration'
      ? serializeOrchestrationMetadata(draft)
      : (getOutgoingComponentMetaData(st, draft) ?? draft.rawSnapshot)
  const updated: OrchestrationDocument = {
    ...draft,
    lifecycle: result.lifecycle,
    sourceFingerprint: result.newFingerprint,
    rawSnapshot: savedMeta,
  }
  st.originalDoc = updated
  st.draftHistory = createDraftHistory(updated)
  resyncDerivedComponentDoc(st)
  syncCatalogFamilyAfterNavigation(st, client, st.componentId, onRender)
  onRender()
}

function renderLifecycleOverlay(options: {
  readonly st: StudioWorkbenchState
  readonly draft: OrchestrationDocument | undefined
  readonly original: OrchestrationDocument | undefined
  readonly client: StudioReadClient
  readonly defaultWriteClient: StudioWriteClient
  readonly props: OrchestratorStudioProps
  readonly onRender: () => void
}): RemixNode {
  const { st, draft, original, client, defaultWriteClient, props, onRender } = options
  if (studioModalOf(st.chrome) !== 'lifecycleModal' || !draft || !original) {
    return null
  }
  const desc = findComponentDescriptor(st.componentId)
  return (
    <LifecycleModal
      udoType={desc.udoType}
      udoSubtype={desc.udoSubtype}
      componentId={st.componentId}
      outgoingMetaData={getOutgoingComponentMetaData(st, draft)}
      isReadOnlyFamily={isReadOnlyNonOrchFamily(st)}
      draft={draft}
      original={original}
      dependencies={st.dependencies}
      usages={traceOrchestrationImpact(draft, props.stacks ?? [])}
      readClient={client}
      writeClient={props.studioWriteClient ?? defaultWriteClient}
      onAppliedWrite={(result, action) =>
        handleLifecycleWriteApplied({ st, client, draft, original, desc, result, action, onRender })
      }
      onClose={() => {
        dispatchChrome(st, { type: 'CLOSE_MODAL' })
        onRender()
      }}
    />
  )
}

function renderInspectorAside(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  draft: OrchestrationDocument | undefined,
  selectedStep: OrchestrationStepNode | undefined,
  onRender: () => void,
): RemixNode {
  if (st.inspectorCollapsed) {
    return null
  }
  return (
    <aside
      mix={[inspectorPane, ...(st.loadingItem ? [paneLoadingDim] : [])]}
      aria-label="Step and Orchestration Inspector"
      aria-busy={st.loadingItem ? 'true' : undefined}
    >
      {draft
        ? renderStepInspector({
            doc: draft,
            componentId: st.componentDoc?.kind ?? st.componentId,
            step: selectedStep,
            readOnly: isReadOnlyNonOrchFamily(st),
            security: st.security,
            monitorUrl: st.monitorUrl,
            activeTab: st.inspectorTab,
            advancedOpen: st.inspectorAdvancedOpen,
            wireMapperOpen: st.wireMapperOpen,
            samplePayload: (() => {
              const p = parseJsonPayloadObject(st.payloadText)
              return p.ok ? p.value : buildSampleContractPayload(draft)
            })(),
            expandedMappingIndex: st.expandedMappingIndex,
            onChangeTab: (tab) => {
              st.inspectorTab = tab
              onRender()
            },
            onToggleAdvanced: () => {
              st.inspectorAdvancedOpen = !st.inspectorAdvancedOpen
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
            onOpenStepUdo: (step) => {
              openStepReferencedUdo(st, client, step, draft.productCode, onRender)
            },
            onUpdateStep: (stepId, updater) => {
              commitDraftEdit(st, updateStepInDoc(draft, stepId, updater))
              onRender()
            },
            onUpsertTransformation: (stepId, index, tr) => {
              const current = st.draftHistory?.present ?? draft
              commitDraftEdit(st, upsertStepTransformation(current, stepId, index, tr))
              onRender()
            },
            onRemoveTransformation: (stepId, index) => {
              commitDraftEdit(st, removeStepTransformation(draft, stepId, index))
              st.expandedMappingIndex = undefined
              onRender()
            },
            onAddInput: (input) => {
              commitDraftEdit(st, upsertOrchestrationInput(draft, input))
              onRender()
            },
            onRemoveInput: (name) => {
              commitDraftEdit(st, removeOrchestrationInput(draft, name))
              onRender()
            },
          })
        : null}
    </aside>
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
  st: StudioWorkbenchState,
  onRender: () => void,
): void {
  if (typeof window === 'undefined') {
    return
  }
  let wasWide = window.innerWidth >= 1180
  let wasCatalogWide = window.innerWidth >= 900
  const onResize = () => {
    const isWide = window.innerWidth >= 1180
    const isCatalogWide = window.innerWidth >= 900
    const nextInspector = nextPaneCollapsedForBreakpoint(wasWide, isWide, st.inspectorCollapsed)
    const nextCatalog = nextPaneCollapsedForBreakpoint(
      wasCatalogWide,
      isCatalogWide,
      st.catalogCollapsed,
    )
    const changed = nextInspector !== st.inspectorCollapsed || nextCatalog !== st.catalogCollapsed
    st.inspectorCollapsed = nextInspector
    st.catalogCollapsed = nextCatalog
    wasWide = isWide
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
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
}

function canNavigateFlowSteps(st: StudioWorkbenchState): boolean {
  return (
    st.draftHistory?.present !== undefined &&
    st.componentId === 'orchestration' &&
    st.chrome.context.activeTab === 'flow' &&
    studioModalOf(st.chrome) === 'idle'
  )
}

function arrowDeltaForKey(key: string): -1 | 0 | 1 {
  if (key === 'ArrowDown') {
    return 1
  }
  return key === 'ArrowUp' ? -1 : 0
}

function handleStudioStepArrowKey(
  event: KeyboardEvent,
  st: StudioWorkbenchState,
  onRender: () => void,
): boolean {
  const delta = arrowDeltaForKey(event.key)
  if (delta === 0 || event.metaKey || event.ctrlKey || event.altKey || !canNavigateFlowSteps(st)) {
    return false
  }
  const draft = st.draftHistory?.present
  if (!draft) {
    return false
  }
  const nextId = selectAdjacentStepId(draft, st.selectedStepId, delta)
  if (nextId !== undefined && nextId !== st.selectedStepId) {
    event.preventDefault()
    st.selectedStepId = nextId
    st.inspectorTab = 'step'
    st.expandedMappingIndex = undefined
    onRender()
  }
  return true
}

function resolveNextHistory(
  history: DraftHistory<OrchestrationDocument>,
  event: KeyboardEvent,
): DraftHistory<OrchestrationDocument> | undefined {
  const key = event.key.toLowerCase()
  if (key === 'z' && !event.shiftKey && history.past.length > 0) {
    return undoDraft(history)
  }
  if (((key === 'z' && event.shiftKey) || key === 'y') && history.future.length > 0) {
    return redoDraft(history)
  }
  return undefined
}

function handleStudioUndoRedoKey(
  event: KeyboardEvent,
  st: StudioWorkbenchState,
  onRender: () => void,
): void {
  if (isEditableTarget(event.target) || handleStudioStepArrowKey(event, st, onRender)) {
    return
  }
  const history = st.draftHistory
  if (!history || (!event.metaKey && !event.ctrlKey)) {
    return
  }
  const nextHistory = resolveNextHistory(history, event)
  if (nextHistory) {
    event.preventDefault()
    st.draftHistory = nextHistory
    resyncDerivedComponentDoc(st)
    onRender()
  }
}

function bindStudioKeyboardShortcuts(
  signal: AbortSignal,
  st: StudioWorkbenchState,
  isActive: () => boolean,
  onRender: () => void,
): void {
  if (typeof window === 'undefined') {
    return
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (!isActive()) {
      return
    }
    if (event.key === 'Escape') {
      const prev = st.chrome
      dispatchChrome(st, { type: 'ESCAPE' })
      if (prev !== st.chrome) {
        onRender()
      } else if (st.highlightedVariable !== undefined) {
        st.highlightedVariable = undefined
        onRender()
      }
      return
    }
    handleStudioUndoRedoKey(event, st, onRender)
  }
  window.addEventListener('keydown', onKeyDown)
  signal.addEventListener('abort', () => window.removeEventListener('keydown', onKeyDown), {
    once: true,
  })
}

function resetStateForClientSwitch(st: StudioWorkbenchState, client: StudioReadClient): void {
  st.loadedClient = client
  st.udoLoad.cancel()
  st.catalogLoad.cancel()
  st.riskLoad.cancel()
  st.loadingDeps = false
  st.riskLoading = false
  st.cache.clear()
  st.resolvedDependencyMeta.clear()
  st.items = []
  st.navTrail = []
  st.originalDoc = undefined
  st.draftHistory = undefined
  st.componentDoc = undefined
  st.componentMetaData = undefined
  st.riskAssessment = undefined
  st.pendingLiveAction = undefined
  st.lastLiveRun = undefined
  st.error = undefined
}

function syncClientCatalog(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  queueTask: (fn: () => void) => void,
  onRender: () => void,
): void {
  if (st.loadedClient === client) {
    return
  }
  resetStateForClientSwitch(st, client)
  st.appliedFocusOrchestration = undefined
  queueTask(() => {
    void loadComponentCatalog(st, client, st.componentId, onRender)
  })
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

function renderCenterStatusBanners(
  st: StudioWorkbenchState,
  hasDraft: boolean,
  onRender: () => void,
): RemixNode {
  return (
    <>
      {st.loadingItem && hasDraft ? (
        <div mix={switchingBanner} role="status" aria-live="polite">
          Loading {st.currentCatalogItem?.name ?? 'orchestration'}…
        </div>
      ) : null}
      {st.error ? (
        <Banner tone="danger" headline="Studio request failed" guidance={st.error} />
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
  readonly history: DraftHistory<OrchestrationDocument> | undefined
  readonly draft: OrchestrationDocument | undefined
  readonly original: OrchestrationDocument | undefined
  readonly props: OrchestratorStudioProps
  readonly onRender: () => void
}): RemixNode {
  const { st, client, history, draft, original, props, onRender } = options
  return (
    <main mix={centerPane} aria-busy={st.loadingItem ? 'true' : undefined}>
      {renderCenterStatusBanners(st, draft !== undefined, onRender)}
      {history && draft && original ? (
        <div
          role="tabpanel"
          id={segmentedPanelId('orch-studio', st.chrome.context.activeTab)}
          aria-labelledby={segmentedTabId('orch-studio', st.chrome.context.activeTab)}
          mix={st.loadingItem ? [centerStack, paneLoadingDim] : centerStack}
        >
          {renderActiveStudioTab({ st, client, draft, original, props, onRender })}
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
          <strong>Run Local Dry-Run</strong> to validate inputs without modifying EnterpriseOne.
        </p>
      )}
    </div>
  )
}

function renderLiveRunConfirmModal(options: {
  readonly st: StudioWorkbenchState
  readonly draft: OrchestrationDocument | undefined
  readonly original: OrchestrationDocument | undefined
  readonly client: StudioReadClient
  readonly enterpriseOne: EnterpriseOne | undefined
  readonly onRender: () => void
}): RemixNode {
  const { st, draft, original, client, enterpriseOne, onRender } = options
  if (studioModalOf(st.chrome) !== 'liveRunConfirmModal' || !draft || !original || !enterpriseOne) {
    return null
  }
  const pending = st.pendingLiveAction
  if (!pending) {
    return null
  }
  const isSuite = pending.action === 'suite'
  const envLabel = (enterpriseOne.user.environment || client.environment || 'AIS')
    .trim()
    .toUpperCase()
  const preflight = pending.review.decision
  const title = isSuite
    ? `Run Live Suite (${st.testCases.length} cases) for "${original.name}" on ${envLabel}?`
    : `Run "${original.name}" live on ${envLabel}?`
  const closeModal = () => {
    st.pendingLiveAction = undefined
    dispatchChrome(st, { type: 'CLOSE_MODAL' })
    onRender()
  }
  return (
    <ModalDialog
      title={title}
      subtitle={`Deployed OMW ID: ${original.omwObjectName} · Risk: ${preflight.riskAssessment.riskLevel}`}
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
              void executeConfirmedLiveAction(st, pending.action, onRender, pending)
            }}
          >
            {isSuite ? 'Run Live Suite Now' : 'Run Live Now'}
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
  const defaultClient = createOfflineStudioClient()
  const defaultWriteClient = createOfflineStudioWriteClient()
  const isCompactViewport = typeof window !== 'undefined' && window.innerWidth < 1180
  const isNarrowViewport = typeof window !== 'undefined' && window.innerWidth < 900
  const st: StudioWorkbenchState = {
    componentId: 'orchestration',
    globalSearchMode: false,
    search: '',
    lifecycleFilter: 'all',
    productFilter: 'all',
    chrome: createStudioChromeState(),
    sourceFormat: 'metadata',
    contractInputMode: 'form',
    narrativeExpanded: false,
    catalogCollapsed: isNarrowViewport,
    inspectorCollapsed: isCompactViewport,
    inspectorTab: 'step',
    inspectorAdvancedOpen: false,
    wireMapperOpen: false,
    navTrail: [],
    loadingCatalog: false,
    loadingItem: false,
    loadingDeps: false,
    udoLoad: createLatestTracker(),
    catalogLoad: createLatestTracker(),
    riskLoad: createLatestTracker(),
    cache: createResourceCache({ maxEntries: 120, maxPrefetchInFlight: 2 }),
    resolvedDependencyMeta: new Map(),
    riskLoading: false,
    items: [],
    dependencies: [],
    payloadText: '{}',
    ruleOverrides: {},
    liveBusy: false,
    liveConnection: () =>
      handle.signal.aborted || handle.props.active === false
        ? undefined
        : handle.props.enterpriseOne,
    testCases: [],
    testResults: [],
    schedulerJobs: createOfflineSchedulerJobs(),
    failedRuns: createOfflineFailedRuns(),
    opsSamplePreview: false,
    showAllTestInputs: false,
    draftUserId: handle.props.enterpriseOne?.user.userId || 'local',
  }
  const onRender = () => requestRender(handle)
  handle.queueTask(() => {
    bindResponsiveInspector(handle.signal, st, onRender)
    bindStudioKeyboardShortcuts(handle.signal, st, () => handle.props.active !== false, onRender)
  })

  return () => {
    const props = handle.props
    st.draftUserId = props.enterpriseOne?.user.userId || 'local'
    const client = props.studioClient ?? defaultClient
    const writeClient = props.studioWriteClient ?? defaultWriteClient
    syncClientCatalog(st, client, (fn) => handle.queueTask(fn), onRender)
    syncFocusedOrchestration(
      st,
      client,
      props.focusOrchestrationName,
      (fn) => handle.queueTask(fn),
      onRender,
    )
    const history = st.draftHistory
    const draft = history?.present
    const original = st.originalDoc
    const selectedStep = draft ? findStepById(draft.steps, st.selectedStepId) : undefined
    const hideInspectorForTab = st.chrome.context.activeTab !== 'flow'
    const inspectorHidden = st.inspectorCollapsed || hideInspectorForTab
    const gridStyle = resolveWorkbenchGridStyle(st.catalogCollapsed, inspectorHidden)

    return (
      <section mix={orchStudioShell} aria-label="JDE Orchestrator Studio">
        {renderUnifiedStudioChrome({ st, client, writeClient, history, original, props, onRender })}

        <div mix={gridStyle}>
          {!st.catalogCollapsed ? renderCatalogSidebar({ st, client, onRender }) : null}

          {renderCenterMainPane({ st, client, history, draft, original, props, onRender })}

          {!hideInspectorForTab
            ? renderInspectorAside(st, client, draft, selectedStep, onRender)
            : null}
        </div>

        {renderLifecycleOverlay({
          st,
          draft,
          original,
          client,
          defaultWriteClient,
          props,
          onRender,
        })}
        {renderAiArchitectOverlay(st, client, onRender)}
        {renderLiveRunConfirmModal({
          st,
          draft,
          original,
          client,
          enterpriseOne: props.enterpriseOne,
          onRender,
        })}
      </section>
    )
  }
}

function resolveWorkbenchGridStyle(catalogCollapsed: boolean, inspectorCollapsed: boolean) {
  if (catalogCollapsed && inspectorCollapsed) {
    return workbenchCenterOnly
  }
  if (catalogCollapsed) {
    return workbenchNoCatalog
  }
  return inspectorCollapsed ? workbenchNoInspector : workbenchGrid
}

const orchStudioShell = css({
  display: 'flex',
  flexDirection: 'column',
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
  gap: '6px 10px',
  padding: '5px 10px',
  borderBottom: `1px solid ${color.border}`,
  minWidth: 0,
  '@media (max-width: 1200px)': {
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
  '@media (max-width: 1200px)': {
    flex: '1 1 100%',
  },
  '@media (max-width: 640px)': {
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
  '@media (max-width: 1200px)': {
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
  '@media (max-width: 640px)': {
    flexWrap: 'wrap',
    overflow: 'visible',
  },
})
const badgeNoShrink = css({
  display: 'inline-flex',
  flexShrink: 0,
})
const paneToggleLabel = css({
  '@media (max-width: 900px)': { display: 'none' },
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
  gap: '6px 8px',
  padding: '4px 10px',
  background: color.surface,
  minWidth: 0,
  overflowX: 'auto',
  scrollbarWidth: 'none',
  '&::-webkit-scrollbar': { display: 'none' },
  '@media (max-width: 1200px)': {
    flexWrap: 'wrap',
    overflowX: 'visible',
  },
})
const subBarTabsWrap = css({
  minWidth: 0,
  maxWidth: '100%',
  overflowX: 'auto',
  scrollbarWidth: 'none',
  '&::-webkit-scrollbar': { display: 'none' },
})
const subBarTools = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '5px',
  padding: '2px 0',
  '@media (max-width: 900px)': {
    flexWrap: 'nowrap',
    overflowX: 'auto',
    minWidth: 0,
    width: '100%',
    scrollbarWidth: 'none',
    '&::-webkit-scrollbar': { display: 'none' },
  },
})
const undoRedoGroup = css({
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
const subDividerWideOnly = css({
  '@media (max-width: 1220px)': { display: 'none' },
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
  '&:hover': { borderColor: color.brand, color: color.brand },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
  '@media (max-width: 1220px)': { display: 'none' },
})
const subFootprintWrite = css({
  borderColor: color.warning,
  color: color.warning,
})
const monoTiny = css({
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
  color: color.text,
})
const subToolBtn = css({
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
})
const workbenchGrid = css({
  position: 'relative',
  display: 'grid',
  gridTemplateColumns: '248px minmax(0, 1fr) 296px',
  height: 'calc(100dvh - 118px)',
  minHeight: '520px',
  minWidth: 0,
  '@media (max-width: 1200px)': {
    gridTemplateColumns: '228px minmax(0, 1fr)',
  },
  '@media (max-width: 900px)': {
    gridTemplateColumns: 'minmax(0, 1fr)',
  },
})
const workbenchNoCatalog = css({
  position: 'relative',
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) 296px',
  height: 'calc(100dvh - 118px)',
  minHeight: '520px',
  minWidth: 0,
  '@media (max-width: 1200px)': {
    gridTemplateColumns: 'minmax(0, 1fr)',
  },
})
const workbenchNoInspector = css({
  position: 'relative',
  display: 'grid',
  gridTemplateColumns: '248px minmax(0, 1fr)',
  height: 'calc(100dvh - 118px)',
  minHeight: '520px',
  minWidth: 0,
  '@media (max-width: 1200px)': {
    gridTemplateColumns: '228px minmax(0, 1fr)',
  },
  '@media (max-width: 900px)': {
    gridTemplateColumns: 'minmax(0, 1fr)',
  },
})
const workbenchCenterOnly = css({
  position: 'relative',
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  height: 'calc(100dvh - 118px)',
  minHeight: '520px',
  minWidth: 0,
})
const facetRow = css({ display: 'flex', flexWrap: 'wrap', gap: '3px' })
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
  '@media (max-width: 900px)': {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    width: 'min(264px, 82vw)',
    zIndex: zIndex.floating,
    boxShadow: elevation.lg,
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
  fontSize: typeScale.xxs,
  fontWeight: 700,
  letterSpacing: '0.05em',
  color: color.textSecondary,
})
const railStatusMeta = css({
  fontSize: typeScale.xxs,
  color: color.textSecondary,
  whiteSpace: 'nowrap',
})
const familyPickerRow = css({
  display: 'flex',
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
  color: color.text,
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
})
const catalogBadgeWrap = css({ flexShrink: 0 })
const catalogItemSub = css({
  fontSize: typeScale.xxs,
  color: color.textSecondary,
  minWidth: 0,
  flex: 1,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
})
const monoSmall = css({ fontFamily: font.mono, fontSize: typeScale.xxs })
const mutedSmall = css({ fontSize: typeScale.xs, color: color.textSecondary })
const centerPane = css({
  display: 'grid',
  gap: '10px',
  alignContent: 'start',
  padding: '12px 16px',
  background: color.surfaceSubtle,
  overflowY: 'auto',
  minWidth: 0,
  minHeight: 0,
})
const centerStack = css({ display: 'grid', gap: '10px', minWidth: 0, alignContent: 'start' })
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
  display: 'grid',
  alignContent: 'start',
  gap: '10px',
  padding: '10px 12px',
  background: color.surface,
  borderLeft: `1px solid ${color.border}`,
  overflowY: 'auto',
  minWidth: 0,
  minHeight: 0,
  '@media (max-width: 1200px)': {
    position: 'absolute',
    top: 0,
    bottom: 0,
    right: 0,
    width: 'min(320px, 86vw)',
    zIndex: zIndex.floating,
    boxShadow: elevation.lg,
  },
})
const docTitle = css({
  margin: 0,
  fontSize: density.bodyFontSize,
  fontWeight: 700,
  color: color.text,
  whiteSpace: 'nowrap',
  flexShrink: 1,
  minWidth: '12ch',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  '@media (max-width: 640px)': {
    minWidth: 0,
    maxWidth: '100%',
  },
})
const headerActions = css({
  display: 'flex',
  flexWrap: 'nowrap',
  alignItems: 'center',
  gap: '5px',
  '@media (max-width: 900px)': {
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
