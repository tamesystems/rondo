import {
  assert,
  assertNever,
  createLatestTracker,
  createResourceCache,
  errorMessage,
  type EnterpriseOne,
} from '@tamesystems/rondo-host'
import {
  createKeyValueCasKv,
  extractClaimedWriteIntent,
  inspectStudioBlankCreationClaim,
  resolveStudioDurableJournalStore,
  type CasKv,
} from '@tamesystems/rondo-stacks/core'
import { type Tone } from '@tamesystems/rondo-ui'
import {
  buildDraftScopeKey,
  buildScopedDraftStorageKey,
  createScopedDraftCasStore,
  type DraftScope,
  type OrchestratorGitBundle,
  type StoredPatchDraft,
} from './draft-workspace.ts'
import type { FlowStepTiming } from './golden-trace.ts'
import type { StepKey } from './step-index.ts'
import type { WirePatch } from './graph-ir.ts'
import {
  createLocalDebugController,
  createOfflineFailedRuns,
  type DebugDocumentView,
} from './debugger-scheduler.ts'
import { StepInputsCache } from './step-inputs-cache.ts'
import { blockLiveRun, downloadJson, hydrateUnconfirmedLiveOutcomes } from './live-dispatch.ts'
import * as runs from './run-record.ts'
import {
  parseScriptRuntimeAvailability,
  type ScriptRuntimeAvailability,
} from './end-extra-sections.tsx'
import { deploymentScopeKey } from './effects.ts'
import {
  buildDeploymentGraphSnapshot,
  resolveDeploymentGraphAsync,
  searchAcrossStudioCatalogWithCoverage,
  type DeploymentGraphSnapshot,
  type ExecutionRiskAssessment,
} from './explorer.ts'
import { buildFlowTree, flowTreeLane, type Slot } from './flow-tree.ts'
import {
  type OrchestrationDocument,
  type OrchestrationStepNode,
  type OrchestrationStepType,
} from './graph-ir.ts'
import { buildSampleContractPayload, type ContractDryRunResult } from './impact.ts'
import { DEFAULT_INSPECTOR_OPEN_SECTIONS } from './OrchestratorPanels.tsx'
import {
  createOrchestrationAnalysisCache,
  orchestrationAnalysisCacheKey,
} from './orchestration-analysis.ts'
import {
  type AnalyzeOrchestrationGraphOptions,
  type OrchestrationGraphAnalysis,
} from './stately-graph.ts'
import {
  createStudioChromeState,
  studioModalOf,
  transitionStudioChrome,
  type StudioChromeEvent,
} from './studio-chrome-fsm.ts'
import {
  buildJasLaunchUrl,
  readStudioComponentTree,
  readStudioDependencies,
  type StudioReadCoverageResult,
  type StudioReadClient,
  type StudioSingleUdoResponse,
} from './studio-client.ts'
import { type StudioWriteClient } from './studio-write-client.ts'
import {
  executionOrigin,
  generateDefaultTestSuite,
  type ExecutionTargetBinding,
  type LiveExecutionRequest,
  type LiveExecutionTicket,
  type TestCaseRunResult,
} from './test-suites.ts'
import {
  findComponentDescriptor,
  type StudioComponentId,
  type UdoActionSecurity,
  type UdoCatalogItem,
  type UdoDependencyRef,
} from './udo-catalog.ts'
import {
  activeWorkbenchPatches,
  applyCanvasCommand,
  commitTicketedComponentEdit,
  commitTicketedOrchestrationEdit,
  isWorkbenchEditTicketCurrent,
  assertEditableDocPatches,
  diffWorkbenchDocEntries,
  openWorkbenchDoc,
  pushWorkbenchPatches,
  selectedStepKeyOf,
  viewOrchestrationBaseline,
  viewOrchestrationDraft,
  stepNodeKeyMap,
  type CanvasCommand,
  type CanvasCommandAction,
  type CanvasSelection,
  type EditableComponentCodecDocument,
  type OrchestrationWorkbenchDoc,
  type WorkbenchAsyncTicket,
  type WorkbenchDoc,
  type WorkbenchEditRejection,
} from './workbench-doc.ts'
import {
  CATALOG_BREAKPOINT,
  createNewServiceDraftId,
  INSPECTOR_BREAKPOINT,
  isBlankNewUdo,
  isNarrow,
  PENDING_BLANK_DETAIL,
  PENDING_BLANK_HEADLINE,
  readPersistedNewServiceDraftId,
  writePersistedNewServiceDraftId,
  type ConnectionScope,
  type GoldenFixtureResult,
  type OrchestratorStudioProps,
  type PendingLiveAction,
  type StudioWorkbenchState,
} from './studio-workbench-types.ts'

export function findStepBySelection(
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

export function dispatchChrome(st: StudioWorkbenchState, event: StudioChromeEvent): void {
  st.chrome = transitionStudioChrome(st.chrome, event)
  if (studioModalOf(st.chrome) !== 'lifecycleModal') {
    st.lifecycleTab = undefined
  }
  if (!st.chrome.context.addStepOpen) {
    st.insertAt = undefined
  }
}

export function getCachedOrchestrationAnalysis(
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

export function captureDocumentTicket(st: StudioWorkbenchState): WorkbenchAsyncTicket {
  return {
    sessionId: st.sessionId,
    docLoadId: st.docLoadId,
    family: st.doc?.family,
    omwObjectName: st.doc?.server.omwObjectName,
    revision: st.doc?.revision ?? 0,
    baseFingerprint: st.doc?.baseFingerprint,
  }
}

export function isSessionTicketCurrent(
  st: StudioWorkbenchState,
  ticket: WorkbenchAsyncTicket,
): boolean {
  return st.isAlive() && st.sessionId === ticket.sessionId
}

export function isDocumentTicketCurrent(
  st: StudioWorkbenchState,
  ticket: WorkbenchAsyncTicket,
): boolean {
  return (
    isSessionTicketCurrent(st, ticket) &&
    st.docLoadId === ticket.docLoadId &&
    st.doc?.family === ticket.family &&
    st.doc?.server.omwObjectName === ticket.omwObjectName
  )
}

export type StudioEditOutcome =
  | { readonly status: 'applied' | 'unchanged' }
  | { readonly status: 'rejected'; readonly reason: WorkbenchEditRejection }

export function rejectedDropNotice(reason: WorkbenchEditRejection): {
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

export function editContextOf(st: StudioWorkbenchState): {
  readonly sessionId: number
  readonly docLoadId: number
} {
  return { sessionId: st.sessionId, docLoadId: st.docLoadId }
}

export function localInputs(st: StudioWorkbenchState) {
  const parsed = parseJsonPayloadObject(st.payloadText)
  return parsed.ok ? { payload: parsed.value, ruleOverrides: st.ruleOverrides } : undefined
}

export interface FlowRunPresentation {
  readonly debugCurrent: boolean
  readonly traceOutOfDate: boolean
  readonly activeTraceStepKeys?: ReadonlySet<StepKey> | undefined
  readonly stepTimings?: ReadonlyMap<StepKey, FlowStepTiming> | undefined
}

export function flowRunPresentation(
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

export interface TestRunPresentation {
  readonly dryRunOutOfDate: boolean
  readonly dryRun?: ContractDryRunResult | undefined
  readonly results: readonly TestCaseRunResult[]
  readonly resultsOutOfDate: boolean
}

export function testRunPresentation(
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

export function currentDebugView(st: StudioWorkbenchState): DebugDocumentView {
  if (st.doc?.family !== 'orchestration') {
    throw new Error('Expected orchestration document')
  }
  return { doc: viewOrchestrationDraft(st.doc), stepIndex: st.doc.stepIndex }
}

export function commitOrchestrationEdit(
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

export function commitOrchestrationWirePatches(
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

export function dispatchCanvasCommand(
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

export function dispatchCanvasAction(
  st: StudioWorkbenchState,
  action: CanvasCommandAction,
): StudioEditOutcome {
  return dispatchCanvasCommand(st, { ticket: captureDocumentTicket(st), action })
}

export function commitComponentEdit(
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
export function insertSlotOf(st: StudioWorkbenchState): Slot {
  const at = st.insertAt
  if (at === undefined || st.doc?.family !== 'orchestration') {
    return END_OF_FLOW
  }
  const tree = buildFlowTree(viewOrchestrationDraft(st.doc).rawSnapshot, st.doc.stepIndex)
  const keys = flowTreeLane(tree, at.lane)
  const stillThere = keys !== undefined && (at.before === null || keys.includes(at.before))
  return stillThere ? at : END_OF_FLOW
}

export function insertDraftStep(st: StudioWorkbenchState, stepType: OrchestrationStepType): void {
  dispatchCanvasAction(st, { kind: 'insert', at: insertSlotOf(st), stepKind: stepType })
}

export function udoKey(udoType: string, omwObjectName: string): string {
  return `udo:${udoType}:${omwObjectName}`
}

export function depsKey(udoType: string, omwObjectName: string): string {
  return `deps:${udoType}:${omwObjectName}`
}

export function treeKey(componentId: StudioComponentId): string {
  return `tree:${componentId}`
}

export function fetchSingleUdoCached(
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
export function fetchDependenciesCached(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  udoType: UdoCatalogItem['udoType'],
  omwObjectName: string,
): Promise<DependencyRead> {
  return st.cache.load(depsKey(udoType, omwObjectName), () =>
    readStudioDependencies(client, udoType, omwObjectName),
  )
}

export function prefetchCatalogItem(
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

export const DEFAULT_DRAFT_CAS_KV = createKeyValueCasKv({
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
export async function casDraft(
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

export function buildDraftScopeForUdo(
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

export function invalidateDeploymentGraph(st: ConnectionScope): void {
  st.deploymentGraphGeneration += 1
  st.deploymentGraph = undefined
  st.deploymentGraphFingerprint = undefined
  st.riskLoad.cancel()
  st.riskLoading = false
}

export function currentDeploymentGraph(
  st: ConnectionScope,
  doc: WorkbenchDoc,
): DeploymentGraphSnapshot {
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

export function resolveEffectiveRiskAssessment(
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

export function hydrateExecutionRiskInBackground(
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

const liveToolsVersion = (st: StudioWorkbenchState, client: StudioReadClient) =>
  client.mode === 'live' ? st.versionInfo?.version : undefined

export function applyLoadedSingleUdo(
  st: StudioWorkbenchState,
  item: UdoCatalogItem,
  single: StudioSingleUdoResponse,
  deps: readonly UdoDependencyRef[],
  savedDraft: StoredPatchDraft | undefined,
  toolsVersion?: string,
): WorkbenchDoc {
  const opened = openWorkbenchDoc({ family: item.componentId, single, savedDraft, toolsVersion })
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

export function hydrateDependenciesInBackground(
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
  const opened = applyLoadedSingleUdo(
    st,
    item,
    single,
    cachedDeps,
    savedDraft,
    liveToolsVersion(st, client),
  )
  const ticket = captureDocumentTicket(st)
  st.loadingItem = false
  hydrateExecutionRiskInBackground(st, client, opened, ticket, onRender)
  hydrateDependenciesInBackground(st, client, item, seq, ticket, onRender)
  onRender()
}

export async function loadSelectedUdo(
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
    applyLoadedSingleUdo(
      st,
      item,
      item as UdoCatalogItem & StudioSingleUdoResponse,
      [],
      undefined,
      liveToolsVersion(st, client),
    )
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

export function checkActionSecurity(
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

export function hydrateStudioMetadataInBackground(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  seq: number,
  sessionId: number,
  onRender: () => void,
): void {
  const isCurrent = () =>
    st.isAlive() && st.catalogLoad.isCurrent(seq) && st.sessionId === sessionId
  void hydrateUnconfirmedLiveOutcomes(st, client, sessionId, onRender)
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
      if (!isCurrent()) {
        return
      }
      st.versionInfo = versionInfo
      if (client.mode === 'live' && st.doc?.editable) {
        st.doc = { ...st.doc, toolsVersion: versionInfo.version }
        try {
          assertEditableDocPatches(st.doc)
        } catch (err: unknown) {
          // Invalidate any in-flight Save document ticket captured before toolsVersion arrived.
          st.docLoadId += 1
          st.notice = {
            tone: 'warning',
            headline: 'Draft edits require verified Tools evidence before save',
            detail: errorMessage(err),
          }
        }
      }
      onRender()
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

export function catalogReader(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  render?: () => void,
) {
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

export async function loadComponentCatalog(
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

export function parseJsonPayloadObject(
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

export function runLocalContractDryRun(st: StudioWorkbenchState): void {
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

export function studioCatalogIdentity(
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

export function studioLiveTarget(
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

export function currentLiveRequest(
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

export function downloadBundleJson(bundle: OrchestratorGitBundle): GoldenFixtureResult {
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

export async function exportBundle(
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

export function buildPreservedDraftBundle(draft: StoredPatchDraft): OrchestratorGitBundle {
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

export function deriveGraphUsesDependencies(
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

export function loadStudioCapabilities(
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

export function createConnectionScope(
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

export function preserveUiStateForScope(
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

export function replaceConnectionScope(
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

export function resolveStudioWriteClient(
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

export function createReadOnlyLiveWriteClient(environment: string): StudioWriteClient {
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

export function syncFocusedOrchestration(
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

export async function findUnresolvedNewServiceTargetId(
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

export function adoptPendingBlankClaim(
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

export async function syncUnresolvedNewServiceClaim(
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
