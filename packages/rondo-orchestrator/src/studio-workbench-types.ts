import { type EnterpriseOne, type LatestTracker, type ResourceCache } from '@tamesystems/rondo-host'
import { type CasKv, type StackSpec } from '@tamesystems/rondo-stacks/core'
import { type Tone } from '@tamesystems/rondo-ui'
import {
  connectionSecretKey,
  retainValidConnectionSecrets,
  type ConnectionSecretReplacement,
} from './connection-editor-model.ts'
import {
  type OrchestratorGitBundle,
  type ScopedDraftCasCorruptEntry,
  type ScopedDraftCasStore,
} from './draft-workspace.ts'
import * as SM from './step-mappings-model.ts'
import {
  type DebugSessionSnapshot,
  type FailedRunRecord,
  type OrchestrationDebugController,
} from './debugger-scheduler.ts'
import { StepInputsCache } from './step-inputs-cache.ts'
import { type UnconfirmedLiveOutcomeRecord } from './live-dispatch.ts'
import * as runs from './run-record.ts'
import { type ScriptRuntimeAvailability } from './end-extra-sections.tsx'
import {
  type CatalogLifecycleFilter,
  type CatalogReverseDependencyIndex,
  type DeploymentGraphSnapshot,
} from './explorer.ts'
import type { CanvasWorkObserver } from './canvas-work.ts'
import { type Slot } from './flow-tree.ts'
import { type OrchestrationDocument } from './graph-ir.ts'
import * as lifecycle from './lifecycle-permissions.ts'
import {
  type ContractInputMode,
  type InspectorOpenSections,
  type JdeSchemaPeekState,
  type SourceViewFormat,
} from './OrchestratorPanels.tsx'
import { type SchedulerViewInput } from './scheduler-view-model.ts'
import { type OrchestrationAnalysisCache } from './orchestration-analysis.ts'
import { type StudioChromeSnapshot, type StudioTab } from './studio-chrome-fsm.ts'
import {
  type StudioReadCoverage,
  type StudioReadClient,
  type StudioReadSession,
  type StudioSingleUdoResponse,
} from './studio-client.ts'
import { type StudioWriteClient, type StudioWritePolicy } from './studio-write-client.ts'
import {
  type LiveExecutionAdmission,
  type OrchestrationTestCase,
  type SanitizedGoldenFixture,
  type TestCaseRunResult,
} from './test-suites.ts'
import {
  type StudioComponentId,
  type StudioVersionInfo,
  type UdoActionSecurity,
  type UdoCatalogItem,
  type UdoDependencyRef,
} from './udo-catalog.ts'
import { currentWireSnapshot, type WorkbenchDoc } from './workbench-doc.ts'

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

export type ExportOutcome = void | boolean | GoldenFixtureResult

export interface GoldenFixtureResult {
  readonly ok: boolean
  readonly detail?: string | undefined
}

export interface PendingLiveAction {
  readonly action: 'single' | 'suite' | 'debug'
  readonly isCurrent: () => boolean
  readonly review: Extract<LiveExecutionAdmission, { status: 'needs-confirmation' }>
}

export interface TestSuiteRunRecord {
  readonly results: readonly TestCaseRunResult[]
  readonly run: runs.RunRecordStamp
}

export interface StudioWorkbenchState extends ConnectionScope {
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

export interface ConnectionScope {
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

export const NEW_SERVICE: UdoCatalogItem & StudioSingleUdoResponse = {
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

export const NON_CREATABLE_FAMILIES: ReadonlySet<StudioComponentId> = new Set([
  'jet_development',
  'workflow',
])

export function isBlankNewUdo(item: UdoCatalogItem | undefined): boolean {
  return (
    item === NEW_SERVICE ||
    (item !== undefined && item.omwObjectName === '' && item.lifecycle === 'personal')
  )
}

let newServiceDraftSeq = 0
const NEW_SERVICE_DRAFT_PREFIX = 'e1.studio.new-service-draft.v1::'
export const PENDING_BLANK_DETAIL =
  'An earlier new service creation is still unconfirmed. Reconcile it in Lifecycle and publishing before saving a new service.'
export const PENDING_BLANK_HEADLINE =
  'Save not confirmed. Check JD Edwards and review Lifecycle and publishing.'

export function createNewServiceDraftId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  newServiceDraftSeq += 1
  return `${Date.now().toString(36)}-${newServiceDraftSeq.toString(36)}`
}

export function blankDraftKey(client: StudioReadClient, environment: string): string {
  const parts = [
    client.endpoint.trim().toLowerCase().replace(/\/+$/, ''),
    environment.trim().toUpperCase(),
    client.username.trim().toUpperCase(),
  ]
  return NEW_SERVICE_DRAFT_PREFIX + JSON.stringify(parts)
}

export function readPersistedNewServiceDraftId(client: StudioReadClient, environment: string) {
  if (typeof localStorage === 'undefined' || typeof localStorage.getItem !== 'function') {
    return undefined
  }
  return localStorage.getItem(blankDraftKey(client, environment))?.trim() || undefined
}

export function writePersistedNewServiceDraftId(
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

export function newServiceClaimTargetId(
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

export function activeConnectionSecrets(
  st: StudioWorkbenchState,
): readonly ConnectionSecretReplacement[] {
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

export type SchedulerRead = Pick<SchedulerViewInput, 'loadState' | 'data' | 'checkedAt'> & {
  readonly connection: EnterpriseOne | undefined
  readonly detail?: string
}

export interface DocumentActionOptions {
  readonly writeClient: StudioWriteClient
  readonly st: StudioWorkbenchState
  readonly client: StudioReadClient
  readonly doc: WorkbenchDoc
  readonly props: OrchestratorStudioProps
  readonly onRender: () => void
}

export function makeComponentSearch(client: StudioReadClient) {
  return async (family: StudioComponentId, q: string) => {
    const all = await client.listComponentTree(family)
    return lifecycle.filterAuthoringPickerItems(all, q)
  }
}

export function isNarrow(st: StudioWorkbenchState): boolean {
  return st.viewportWidth < INSPECTOR_BREAKPOINT
}

/** Only the Flow tab of an orchestration has an inspector; a component editor shows Identity in a strip. */
export function hasInspector(st: StudioWorkbenchState): boolean {
  return (
    st.chrome.context.activeTab === 'flow' &&
    (st.doc?.family ?? 'orchestration') === 'orchestration'
  )
}

export function hasOpenDrawer(st: StudioWorkbenchState): boolean {
  const inspectorOpen = !st.inspectorCollapsed && hasInspector(st)
  return st.wireDiffDrawerOpen || (isNarrow(st) && (!st.catalogCollapsed || inspectorOpen))
}

export function isCompactChrome(width: number): boolean {
  return width <= 720
}

/** At Classic Page widths the header keeps one row: secondary tools move to More and pane toggles drop their text. */
export function isDenseChrome(width: number): boolean {
  return width <= 1200
}

export const FOOTPRINT_CHIP_LIMIT = 3
export const CATALOG_BREAKPOINT = 1360
export const INSPECTOR_BREAKPOINT = 900
export const CATALOG_RAIL_WIDTH = 248
export const INSPECTOR_WIDE_WIDTH = 640
export const MIN_CANVAS_WIDTH = 320

export function canWidenInspector(viewportWidth: number, catalogCollapsed: boolean): boolean {
  const catalogInFlow = !catalogCollapsed && viewportWidth >= CATALOG_BREAKPOINT
  return (
    viewportWidth - INSPECTOR_WIDE_WIDTH - (catalogInFlow ? CATALOG_RAIL_WIDTH : 0) >=
    MIN_CANVAS_WIDTH
  )
}
